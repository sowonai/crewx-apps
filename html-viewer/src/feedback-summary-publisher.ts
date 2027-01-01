import { FEEDBACK_SUMMARY_MAX_BYTES, FEEDBACK_SUMMARY_SCHEMA, type FeedbackSummary } from './mark-summary';

/**
 * Publishes the bounded feedback summary through the App's existing model context, one replacement at a time. It owns timing only:
 * the caller supplies the payload to build, the write to make and whether the Host can take it. It reads no document state and writes
 * none, so an editor draft, a mark or a view is never changed by a publish or by a failure of one.
 */

/** Mark edits, deletes, undo, redo and meaningful placement changes wait this long, so a burst of edits is one publish. */
export const MARK_COALESCE_MS = 750;
/** Scroll and resize publish at most once per interval. */
export const VIEW_INTERVAL_MS = 2_000;
/** No event reports a measurement going stale, so the publisher re-checks this long after the last reading it published. */
export const FRESHNESS_MS = 520;
/** The first wait after a failed publish. Each further failure doubles it, up to the last. */
export const RETRY_FIRST_MS = 2_000;
export const RETRY_LAST_MS = 30_000;

/** The summary with the unfinished-input flag. The flag is counted in the byte bound. */
export type FeedbackSummaryPayload = FeedbackSummary & { readonly unfinishedInput: boolean };
/** No document view is open, so the envelope names no document, no counts and no placement. The Host reads it as closed. */
export interface FeedbackClosedPayload { readonly schema: typeof FEEDBACK_SUMMARY_SCHEMA; readonly open: false; readonly measured: false; readonly asOf: string }
export type FeedbackContextPayload = FeedbackSummaryPayload | FeedbackClosedPayload;

/** Adds the unfinished-input flag and refuses a payload over the byte bound, so an oversized summary is never written. */
export function summaryPayload(summary: FeedbackSummary, unfinishedInput: boolean): FeedbackSummaryPayload {
  const payload: FeedbackSummaryPayload = Object.freeze({ ...summary, unfinishedInput });
  if (new TextEncoder().encode(JSON.stringify(payload)).byteLength > FEEDBACK_SUMMARY_MAX_BYTES) throw new RangeError('FEEDBACK_SUMMARY_TOO_LARGE');
  return payload;
}
export function closedPayload(asOf: string): FeedbackClosedPayload {
  return Object.freeze({ schema: FEEDBACK_SUMMARY_SCHEMA, open: false, measured: false, asOf });
}

export interface FeedbackPublisherOptions {
  /** The payload for the state at `asOf`. Called only when a publish is about to be made. */
  readonly build: (asOf: string) => FeedbackContextPayload;
  /** Writes one replacement. Resolves on the Host's answer and rejects on failure. */
  readonly send: (payload: FeedbackContextPayload) => Promise<unknown> | unknown;
  /** True only while the App is connected and the Host accepts model context. False defers every publish until `kick`. */
  readonly available: () => boolean;
  readonly now?: () => number;
  readonly setTimer?: (callback: () => void, ms: number) => unknown;
  readonly clearTimer?: (timer: unknown) => void;
}

export interface FeedbackSummaryPublisher {
  /** A mark was edited, deleted, undone, redone or moved, or a draft changed. Coalesced for MARK_COALESCE_MS. */
  markChanged(): void;
  /** The view was measured again, scrolled, resized, or lost freshness. Placement-only changes publish at most every VIEW_INTERVAL_MS. */
  viewChanged(): void;
  /** The state must reach the Host now: the first ready, a document replacement, a close. */
  flushNow(): void;
  /** The Host or its capability returned: publish the current state, without waiting out a failure backoff. */
  kick(): void;
  /** Ends the publisher. Queued and timed work is cancelled. A summary the Host still holds is cleared by one closed write. */
  dispose(): void;
}

/** What a request asks for, weakest first. A stronger request replaces a weaker one; the timing of the pending work follows it. */
type Want = 'none' | 'view' | 'mark' | 'now';
const RANK: Record<Want, number> = { none: 0, view: 1, mark: 2, now: 3 };

/** The payload without `asOf`: a heartbeat that only moves the timestamp is not a change. */
function signatureOf(payload: FeedbackContextPayload): string {
  const { asOf: _asOf, ...semantic } = payload;
  return JSON.stringify(semantic);
}
function holdsOpenSummary(payload: FeedbackContextPayload | null): boolean {
  return payload !== null && 'counts' in payload;
}
/** A change that moves marks only, with the same document, revision, view state and counts. Only these may wait for VIEW_INTERVAL_MS. */
function placementOnly(next: FeedbackContextPayload, sent: FeedbackContextPayload | null): boolean {
  if (!sent || !('counts' in next) || !('counts' in sent)) return false;
  return next.documentId === sent.documentId && next.documentName === sent.documentName && next.modelRevision === sent.modelRevision
    && next.open === sent.open && next.measured === sent.measured && next.unfinishedInput === sent.unfinishedInput
    && JSON.stringify(next.counts) === JSON.stringify(sent.counts);
}

export function createFeedbackSummaryPublisher(options: FeedbackPublisherOptions): FeedbackSummaryPublisher {
  // Read the clock at each call, not once here: a test (or a host) may replace the global clock after this publisher is built.
  const now = options.now ?? ((): number => Date.now());
  const setTimer = options.setTimer ?? ((callback: () => void, ms: number): unknown => setTimeout(callback, ms));
  const clearTimer = options.clearTimer ?? ((timer: unknown): void => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const iso = (time: number): string => new Date(time).toISOString();

  let disposed = false;
  let timer: unknown = null, timerDue = Infinity, freshnessTimer: unknown = null;
  let want: Want = 'none';
  // When the current obligation began. A mark waits from its first edit, and a view change from its first reading.
  let markAt = 0, viewAt = 0;
  // Exactly one write is in flight at a time. `sent` is the last payload the Host accepted, and only it sets `sentSignature`.
  let inFlight: { readonly payload: FeedbackContextPayload; readonly signature: string; readonly close: boolean } | null = null;
  let sent: FeedbackContextPayload | null = null, sentSignature: string | null = null;
  let lastStartAt = -Infinity;
  let failures = 0, retryAt = 0;
  let closePending = false;

  function cancelTimers(): void {
    if (timer !== null) clearTimer(timer);
    if (freshnessTimer !== null) clearTimer(freshnessTimer);
    timer = null; timerDue = Infinity; freshnessTimer = null;
  }
  function arm(due: number): void {
    if (disposed || (timer !== null && timerDue <= due)) return;
    if (timer !== null) clearTimer(timer);
    timerDue = due;
    timer = setTimer(fire, Math.max(0, due - now()));
  }
  function dueFor(kind: Want, time: number): number {
    if (kind === 'now') return time;
    if (kind === 'mark') return Math.max(markAt + MARK_COALESCE_MS, retryAt);
    return Math.max(viewAt, lastStartAt + VIEW_INTERVAL_MS, retryAt);
  }
  function request(kind: Want): void {
    if (disposed || !options.available()) return;
    const time = now();
    if (kind === 'mark' && want !== 'mark' && want !== 'now') markAt = time;
    if (kind === 'view' && want === 'none') viewAt = time;
    if (RANK[kind] > RANK[want]) want = kind;
    arm(dueFor(want, time));
  }
  function backoff(count: number): number {
    return Math.min(RETRY_LAST_MS, RETRY_FIRST_MS * 2 ** (count - 1));
  }

  function publish(payload: FeedbackContextPayload, close: boolean): void {
    const flight = { payload, signature: signatureOf(payload), close };
    inFlight = flight;
    if (!close) lastStartAt = now();
    let call: Promise<unknown>;
    try { call = Promise.resolve(options.send(payload)); } catch (error) { call = Promise.reject(error); }
    call.then(() => settle(flight, true), () => settle(flight, false));
  }
  function settle(flight: NonNullable<typeof inFlight>, ok: boolean): void {
    if (inFlight === flight) inFlight = null;
    if (ok) {
      sent = flight.payload; sentSignature = flight.signature;
      failures = 0; retryAt = 0;
    } else if (!disposed) {
      // A failure keeps the state and retries the current summary later. It never retries this payload, which may be stale by then.
      failures += 1;
      retryAt = now() + backoff(failures);
      request('mark');
    }
    if (disposed) {
      if (closePending) { closePending = false; publish(closedPayload(iso(now())), true); }
      return;
    }
    if (want !== 'none') arm(dueFor(want, now()));
  }
  function fire(): void {
    timer = null; timerDue = Infinity;
    if (disposed || want === 'none' || inFlight) return;
    if (!options.available()) { want = 'none'; return; }
    // A timer can fire before the pending request is due, when a stronger or earlier timer was armed for another request.
    const time = now(), due = dueFor(want, time);
    if (due > time) { arm(due); return; }
    want = 'none';
    let payload: FeedbackContextPayload;
    try { payload = options.build(iso(time)); } catch { failures += 1; retryAt = time + backoff(failures); request('mark'); return; }
    if (signatureOf(payload) === sentSignature) return;
    publish(payload, false);
  }
  function armFreshness(payload: FeedbackContextPayload): void {
    if (freshnessTimer !== null) clearTimer(freshnessTimer);
    freshnessTimer = null;
    if (disposed || !('counts' in payload) || !payload.measured) return;
    freshnessTimer = setTimer(() => { freshnessTimer = null; publisher.viewChanged(); }, FRESHNESS_MS);
  }

  const publisher: FeedbackSummaryPublisher = {
    markChanged() { request('mark'); },
    viewChanged() {
      if (disposed || !options.available()) return;
      let payload: FeedbackContextPayload;
      try { payload = options.build(iso(now())); } catch { return; }
      armFreshness(payload);
      if (signatureOf(payload) === sentSignature) return;
      request(placementOnly(payload, sent) ? 'view' : 'mark');
    },
    flushNow() { request('now'); },
    kick() {
      if (disposed) return;
      failures = 0; retryAt = 0;
      request('mark');
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelTimers();
      want = 'none';
      // A summary the Host may still hold is cleared once, after any write in flight settles. Nothing else is sent after this.
      closePending = holdsOpenSummary(sent) || (inFlight !== null && holdsOpenSummary(inFlight.payload));
      if (!inFlight && closePending) { closePending = false; publish(closedPayload(iso(now())), true); }
    },
  };
  return publisher;
}
