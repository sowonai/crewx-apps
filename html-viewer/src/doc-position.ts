import type { Rect } from './annotation-geometry';
import type { AnchorReading, Measurement, UncertainReason, ViewWindow } from './annotation-placement';

/**
 * App consumer of the HTML Viewer measurement producer.
 * Everything received here is ADVISORY display data. Exact keys, source, identity, epoch, sequence and ranges are checked so
 * stale or accidental messages are dropped; nothing here authenticates a document, grants capture or calls the Host.
 */
export const MEASUREMENT_NAMESPACE = 'crewx:html-viewer-measurement';
export const MEASUREMENT_VERSION = 1;
/** Older than this, the last valid sample is not trusted for placement. */
export const SAMPLE_FRESH_MS = 500;
const PROBE_TIMEOUT_MS = 3_000, FREEZE_TIMEOUT_MS = 3_000, READY_TIMEOUT_MS = 3_000, WATCH_TIMEOUT_MS = 3_000;
// The producer stays silent when it cannot read its page at that moment (a frame with no size yet) and does not try again by
// itself. It answers a repeated init of the same connection, so init is repeated until ready or the ready window ends.
export const INIT_RESEND_MS = 250;
/** The layout-changed reply is followed by a fresh sample; one retry against it, never a guess. */
const RESAMPLE_WAIT_MS = 1_000;
const MAX_ANCHORS = 200, MAX_MESSAGE_BYTES = 65_536, MAX_VIEWPORT = 32_768, MAX_COORDINATE = 1_000_000;
const ID = /^[A-Za-z0-9_-]{1,64}$/, DOCUMENT_ID = /^doc_[0-9a-f]{32}$/, EPOCH = /^[0-9a-f]{32}$/;
const PLACEMENT_REASONS: readonly string[] = ['unsupported-target', 'layout-changed', 'detached', 'limit', 'unavailable'];
const MESSAGE_TYPES: readonly string[] = ['ready', 'probe-result', 'watch-result', 'sample', 'frozen'];

export interface DocumentViewport { readonly width: number; readonly height: number; readonly scrollX: number; readonly scrollY: number;
  readonly scrollWidth: number; readonly scrollHeight: number }
export interface DocumentAnchor extends AnchorReading { readonly anchorId: string }
export interface DocumentSample { readonly seq: number; readonly layoutEpoch: number; readonly viewport: DocumentViewport; readonly anchors: readonly DocumentAnchor[] }
export type ProbeOutcome = { readonly status: 'placed'; readonly anchorId: string; /** Document CSS px. */ readonly rect: Rect;
  readonly layoutEpoch: number; readonly view: ViewWindow; readonly gen: number }
  | { readonly status: 'uncertain'; readonly reason: UncertainReason | 'no-bridge' | 'timeout' };
export type FreezeOutcome = { readonly valid: true; readonly freezeId: string; readonly sample: DocumentSample; readonly view: ViewWindow;
    /** Resolves once with the reason when the freeze stops being valid (change, expiry, load or thaw). */
    readonly invalidated: Promise<string>; thaw(): void }
  | { readonly valid: false; readonly reason: string };
/**
 * `accepted` replaces the watched set. `unknown` lists the anchors this connection no longer holds (released by an earlier watch,
 * or from an earlier load). They were not sent, so their placements are unmeasured and must be chosen again; nothing else is blocked.
 * `rejected` names the reason, and nothing was replaced.
 */
export type WatchOutcome = { readonly status: 'accepted'; readonly unknown: readonly string[] }
  | { readonly status: 'rejected'; readonly reason: 'limit' | 'unavailable' | 'timeout' | 'no-bridge' };
export type BridgeStatus = 'idle' | 'connecting' | 'ready' | 'unavailable';
export interface DocumentBridge {
  readonly status: BridgeStatus;
  /**
   * Starts a new connection for one iframe load: new generation, new session, then init after load. The document identity and
   * the epoch are the ones the App built for this exact srcdoc; a ready reply with any other epoch is never accepted.
   */
  attach(frame: HTMLIFrameElement, documentId: string, documentEpoch: string): void;
  /** Ends the connection: late replies from it are dropped, pending requests settle as uncertain. */
  detach(): void;
  measurement(): Measurement | null;
  /** Anchors released by the last accepted watch: marks on them are placed again by choice, never waited for. */
  released(): ReadonlySet<string>;
  latestView(): ViewWindow | null;
  /** The newest sequence number accepted on this connection; -1 before the first sample. */
  sequence(): number;
  /** The next accepted full sample, or null after the timeout. Used to read a placement only from a sample newer than a watch. */
  nextSample(afterSeq: number, timeoutMs?: number): Promise<DocumentSample | null>;
  /** Replaces the watched anchor set with the anchors this connection still holds. A no-op when unchanged. */
  watch(anchorIds: readonly string[]): Promise<WatchOutcome>;
  probe(point: { x: number; y: number }, bounds: Rect): Promise<ProbeOutcome>;
  freeze(): Promise<FreezeOutcome>;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}
export interface DocumentBridgeOptions {
  /** The App window: messages arrive here, and the frame's contentWindow is the only accepted source. */
  readonly target: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  readonly now?: () => number;
  readonly setTimer?: (callback: () => void, ms: number) => unknown;
  readonly clearTimer?: (timer: unknown) => void;
  readonly randomHex?: (bytes: number) => string;
}

const hasExactKeys = (value: object, keys: readonly string[]): boolean => {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(value, key));
};
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const finite = (value: unknown, limit = MAX_COORDINATE): value is number => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit;
const id = (value: unknown): value is string => typeof value === 'string' && ID.test(value);
function rectOf(value: unknown): Rect | null | undefined {
  if (value === null) return null;
  if (!isRecord(value) || !hasExactKeys(value, ['x', 'y', 'width', 'height'])) return undefined;
  if (!finite(value.x) || !finite(value.y) || !finite(value.width) || !finite(value.height) || value.width < 0 || value.height < 0) return undefined;
  return Object.freeze({ x: value.x, y: value.y, width: value.width, height: value.height });
}
function viewportOf(value: unknown): DocumentViewport | null {
  if (!isRecord(value) || !hasExactKeys(value, ['width', 'height', 'scrollX', 'scrollY', 'scrollWidth', 'scrollHeight'])) return null;
  const { width, height, scrollX, scrollY, scrollWidth, scrollHeight } = value;
  // An invalid viewport is never clamped into a placed sample; the whole message is dropped.
  if (!finite(width, MAX_VIEWPORT) || !finite(height, MAX_VIEWPORT) || (width as number) < 1 || (height as number) < 1) return null;
  if (!finite(scrollX) || !finite(scrollY) || !finite(scrollWidth) || !finite(scrollHeight)) return null;
  return Object.freeze({ width: width as number, height: height as number, scrollX: scrollX as number, scrollY: scrollY as number,
    scrollWidth: scrollWidth as number, scrollHeight: scrollHeight as number });
}
/** One anchor entry, with the placed/uncertain reason rules of the protocol. Undefined means the whole sample is refused. */
function anchorOf(value: unknown): DocumentAnchor | undefined {
  if (!isRecord(value) || !hasExactKeys(value, ['anchorId', 'rect', 'status', 'reason'])) return undefined;
  const rect = rectOf(value.rect);
  if (rect === undefined || !id(value.anchorId)) return undefined;
  const status = value.status, reason = value.reason;
  if (status === 'placed' || status === 'offscreen') {
    if (rect === null || reason !== null) return undefined;
  } else if (status === 'uncertain') {
    if (typeof reason !== 'string' || !PLACEMENT_REASONS.includes(reason)) return undefined;
  } else return undefined;
  return Object.freeze({ anchorId: value.anchorId, rect, status: status as AnchorReading['status'], reason: (reason ?? null) as UncertainReason | null });
}
/** A full sample: the only shape a basis, a placement or a freeze may use. */
function sampleOf(value: unknown): DocumentSample | null {
  if (!isRecord(value) || !hasExactKeys(value, ['seq', 'layoutEpoch', 'viewport', 'anchors'])) return null;
  if (!count(value.seq) || !count(value.layoutEpoch) || !Array.isArray(value.anchors) || value.anchors.length > MAX_ANCHORS) return null;
  const viewport = viewportOf(value.viewport);
  if (!viewport) return null;
  const anchors = value.anchors.map(anchorOf);
  if (anchors.some((anchor): anchor is undefined => anchor === undefined)) return null;
  const parsed = anchors as DocumentAnchor[];
  if (new Set(parsed.map(anchor => anchor.anchorId)).size !== parsed.length) return null;
  return Object.freeze({ seq: value.seq, layoutEpoch: value.layoutEpoch, viewport, anchors: Object.freeze(parsed) });
}
function viewOf(viewport: DocumentViewport): ViewWindow {
  return Object.freeze({ x: viewport.scrollX, y: viewport.scrollY, width: viewport.width, height: viewport.height });
}
/** The measurement of one frozen sample. A freeze is the only evidence an Add to chat export may use. */
export function measurementFromSample(sample: DocumentSample, gen: number, released: ReadonlySet<string> = new Set()): Measurement {
  const anchors = new Map<string, AnchorReading>();
  for (const anchor of sample.anchors) anchors.set(anchor.anchorId, Object.freeze({ rect: anchor.rect, status: anchor.status, reason: anchor.reason }));
  return Object.freeze({ gen, layoutEpoch: sample.layoutEpoch, view: viewOf(sample.viewport), anchors, fresh: true, released: new Set(released) });
}
interface Pending { readonly kind: 'probe' | 'freeze' | 'watch'; readonly requestId: string; readonly freezeId?: string; readonly basisSeq?: number;
  resolve(message: Record<string, unknown>): void; timer: unknown }

export function createDocumentBridge(options: DocumentBridgeOptions): DocumentBridge {
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimer ?? ((callback: () => void, ms: number) => setTimeout(callback, ms));
  const clearTimer = options.clearTimer ?? ((timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const randomHex = options.randomHex ?? ((bytes: number) => {
    const values = new Uint8Array(bytes); crypto.getRandomValues(values);
    return Array.from(values, value => value.toString(16).padStart(2, '0')).join('');
  });
  let status: BridgeStatus = 'idle', generation = 0, frame: HTMLIFrameElement | null = null, documentId: string | null = null;
  let sessionId: string | null = null, documentEpoch: string | null = null, initRequest: string | null = null;
  // The epoch the App built into this srcdoc. Only a ready reply that carries it is the document this connection was attached to.
  let expectedEpoch: string | null = null;
  let lastSeq = -1, latest: DocumentSample | null = null, latestAt = -Infinity, watched: string[] = [];
  let watchSent: string | null = null;
  // Anchors this connection holds in the producer: probed ones, and those of the last accepted watch. A watch never names others,
  // so a released anchor (restored by undo, say) cannot make every later watch fail.
  let retained = new Set<string>();
  let released = new Set<string>();
  const basis = new Map<number, DocumentSample>();
  const pending = new Map<string, Pending>();
  const listeners = new Set<() => void>();
  let initTimer: unknown = null;
  let readyTimer: unknown = null, active: { freezeId: string; requestId: string; basisSeq: number; invalidate(reason: string): void; thaw(): void } | null = null;
  let disposed = false;
  const notify = (): void => { for (const listener of [...listeners]) listener(); };
  const identity = (): Record<string, unknown> => ({ namespace: MEASUREMENT_NAMESPACE, version: MEASUREMENT_VERSION,
    documentId, sessionId, generation, documentEpoch });
  const post = (message: Record<string, unknown>): void => {
    const target = frame?.contentWindow;
    if (!target) return;
    // The document is an opaque origin; the source check on receipt is the real guard. Only the exact message object is sent.
    target.postMessage(message, '*');
  };
  function clearPending(reason: string): void {
    for (const [key, entry] of pending) { clearTimer(entry.timer); pending.delete(key); entry.resolve({ __settled: reason }); }
  }
  function stopInit(): void { clearTimer(initTimer); initTimer = null; }
  function settleReadyTimeout(): void {
    if (status !== 'connecting') return;
    stopInit();
    status = 'unavailable'; readyTimer = null; notify();
  }
  function setStatus(next: BridgeStatus): void { status = next; notify(); }
  /** Accepts one full sample. The sequence must be strictly newer than every earlier sequence-bearing message of this connection. */
  function accept(sample: DocumentSample): boolean {
    if (sample.seq <= lastSeq) return false;
    lastSeq = sample.seq;
    // Only the latest reading is trusted for placement. Basis samples are kept for the producer's 16-sample window.
    latest = sample; latestAt = now();
    basis.set(sample.seq, sample);
    for (const seq of [...basis.keys()].sort((a, b) => a - b).slice(0, Math.max(0, basis.size - 16))) basis.delete(seq);
    notify();
    return true;
  }
  function onMessage(event: { readonly source: unknown; readonly data: unknown }): void {
    if (disposed || !frame || event.source !== frame.contentWindow || !sessionId) return;
    const message = event.data;
    if (!isRecord(message) || message.namespace !== MEASUREMENT_NAMESPACE || message.version !== MEASUREMENT_VERSION) return;
    if (typeof message.type !== 'string' || !MESSAGE_TYPES.includes(message.type)) return;
    if (!sizeOk(message)) return;
    if (message.documentId !== documentId || message.sessionId !== sessionId || message.generation !== generation) return;
    if (message.type === 'ready') return onReady(message);
    if (message.documentEpoch !== documentEpoch || typeof documentEpoch !== 'string') return;
    switch (message.type) {
      case 'sample': return onSample(message);
      case 'probe-result': return onProbeResult(message);
      case 'watch-result': return onWatchResult(message);
      case 'frozen': return onFrozen(message);
    }
  }
  function sizeOk(message: Record<string, unknown>): boolean {
    try { return JSON.stringify(message).length <= MAX_MESSAGE_BYTES; } catch { return false; }
  }
  function onReady(message: Record<string, unknown>): void {
    if (status !== 'connecting' || !hasExactKeys(message, ['namespace', 'version', 'type', 'documentId', 'sessionId', 'generation', 'documentEpoch', 'requestId', 'sample'])) return;
    if (message.requestId !== initRequest || typeof message.documentEpoch !== 'string' || !EPOCH.test(message.documentEpoch)
      || message.documentEpoch !== expectedEpoch) return;
    const sample = sampleOf(message.sample);
    if (!sample || !accept(sample)) return;
    documentEpoch = message.documentEpoch;
    clearTimer(readyTimer); readyTimer = null;
    stopInit();
    setStatus('ready');
    if (watched.length) void watch(watched);
  }
  function onSample(message: Record<string, unknown>): void {
    if (status !== 'ready' || !hasExactKeys(message, ['namespace', 'version', 'type', 'documentId', 'sessionId', 'generation', 'documentEpoch', 'seq', 'layoutEpoch', 'viewport', 'anchors'])) return;
    const sample = sampleOf({ seq: message.seq, layoutEpoch: message.layoutEpoch, viewport: message.viewport, anchors: message.anchors });
    if (sample) accept(sample);
  }
  function onProbeResult(message: Record<string, unknown>): void {
    if (!hasExactKeys(message, ['namespace', 'version', 'type', 'documentId', 'sessionId', 'generation', 'documentEpoch', 'requestId', 'seq', 'anchorId', 'rect', 'status', 'reason'])) return;
    const entry = typeof message.requestId === 'string' ? pending.get(message.requestId) : undefined;
    if (!entry || entry.kind !== 'probe' || !count(message.seq) || message.seq <= lastSeq) return;
    lastSeq = message.seq;
    const rect = rectOf(message.rect);
    const valid = message.status === 'placed' ? (id(message.anchorId) && !!rect && message.reason === null)
      : message.status === 'uncertain' ? (message.anchorId === null && rect === null && typeof message.reason === 'string' && PLACEMENT_REASONS.includes(message.reason))
        : false;
    if (!valid) { settle(entry, { __probe: 'uncertain', reason: 'unavailable' }); return; }
    if (message.status === 'placed') {
      const basisSample = basis.get(entry.basisSeq!);
      // The producer retains a probed anchor until a watch replacement omits it.
      retained.add(message.anchorId as string);
      settle(entry, { __probe: 'placed', anchorId: message.anchorId, rect, basisSample });
    } else {
      settle(entry, { __probe: 'uncertain', reason: message.reason, requestId: message.requestId });
    }
  }
  function onWatchResult(message: Record<string, unknown>): void {
    if (!hasExactKeys(message, ['namespace', 'version', 'type', 'documentId', 'sessionId', 'generation', 'documentEpoch', 'requestId', 'status', 'reason'])) return;
    const entry = typeof message.requestId === 'string' ? pending.get(message.requestId) : undefined;
    if (!entry || entry.kind !== 'watch') return;
    settle(entry, { __watch: message.status === 'accepted', reason: message.reason });
  }
  function onFrozen(message: Record<string, unknown>): void {
    if (!hasExactKeys(message, ['namespace', 'version', 'type', 'documentId', 'sessionId', 'generation', 'documentEpoch', 'requestId', 'freezeId', 'sample', 'valid', 'reason', 'expiresInMs'])) return;
    if (typeof message.requestId !== 'string' || typeof message.freezeId !== 'string') return;
    const entry = pending.get(message.requestId);
    if (entry && entry.kind === 'freeze' && entry.freezeId === message.freezeId) {
      if (message.valid === true) {
        const sample = sampleOf(message.sample);
        if (!sample || message.reason !== null || !count(message.expiresInMs) || message.expiresInMs > 65_000 || !accept(sample)) {
          // The document holds the freeze although the App cannot use it: release it, then report the freeze as refused.
          thawNow(message.freezeId);
          settle(entry, { __frozen: false, reason: 'unavailable' }); return;
        }
        settle(entry, { __frozen: true, sample, freezeId: message.freezeId });
      } else {
        settle(entry, { __frozen: false, reason: typeof message.reason === 'string' ? message.reason : 'unavailable' });
      }
      return;
    }
    // A valid freeze whose request is no longer waiting (it timed out) must not keep the document locked. A reply that names a
    // different freeze than its waiting request is ignored: its own timeout releases the App's freeze.
    if (message.valid === true && !entry && !(active && active.freezeId === message.freezeId)) { thawNow(message.freezeId); return; }
    // A second frozen message for an active freeze means it stopped being valid.
    if (active && active.freezeId === message.freezeId && message.valid === false) {
      if (message.sample !== null) {
        const sample = sampleOf(message.sample);
        if (sample) accept(sample);
      }
      active.invalidate(typeof message.reason === 'string' ? message.reason : 'unavailable');
    }
  }
  function settle(entry: Pending, value: Record<string, unknown>): void {
    clearTimer(entry.timer); pending.delete(entry.requestId); entry.resolve(value);
  }
  /** Releases a freeze of the current connection. The producer ignores a thaw whose identity or freeze ID does not match. */
  function thawNow(freezeId: string): void {
    post({ ...identity(), type: 'thaw', freezeId });
  }
  function request(entry: Omit<Pending, 'timer'> & { timer?: unknown }, ms: number, message: Record<string, unknown>): void {
    const full: Pending = { ...entry, timer: null };
    full.timer = setTimer(() => {
      pending.delete(entry.requestId);
      // The document may hold a freeze that this consumer will never use: thaw it now, in order after the freeze itself.
      if (entry.kind === 'freeze' && entry.freezeId) thawNow(entry.freezeId);
      entry.resolve({ __timeout: true });
    }, ms);
    pending.set(entry.requestId, full);
    post({ ...identity(), ...message });
  }
  function probe(point: { x: number; y: number }, bounds: Rect): Promise<ProbeOutcome> {
    return runProbe(point, bounds, true);
  }
  function runProbe(point: { x: number; y: number }, bounds: Rect, allowRetry: boolean): Promise<ProbeOutcome> {
    if (status !== 'ready' || !latest) return Promise.resolve({ status: 'uncertain', reason: 'no-bridge' });
    if (!latestFresh()) return Promise.resolve({ status: 'uncertain', reason: 'unmeasured' as UncertainReason });
    const requestId = randomHex(8), basisSeq = latest.seq;
    return new Promise<ProbeOutcome>(resolve => {
      request({ kind: 'probe', requestId, basisSeq, resolve: (value) => {
        if (value.__timeout) return resolve({ status: 'uncertain', reason: 'timeout' });
        if (value.__settled) return resolve({ status: 'uncertain', reason: 'unmeasured' });
        if (value.__probe === 'placed') {
          const sample = value.basisSample as DocumentSample | undefined;
          if (!sample) return resolve({ status: 'uncertain', reason: 'unmeasured' });
          const view = viewOf(sample.viewport), rect = value.rect as Rect;
          // The placed rectangle is viewport-relative; the document position adds the scroll it was measured at.
          const docRect = Object.freeze({ x: rect.x + view.x, y: rect.y + view.y, width: rect.width, height: rect.height });
          return resolve({ status: 'placed', anchorId: value.anchorId as string, rect: docRect, layoutEpoch: sample.layoutEpoch, view, gen: generation });
        }
        if (value.__probe === 'uncertain' && value.reason === 'layout-changed' && allowRetry) {
          // The producer sent a fresh standalone sample after the basis went stale. Wait for it, then probe once more.
          const seenAt = lastSeq;
          const retry = (): void => { void runProbe(point, bounds, false).then(resolve); };
          const wait = setTimer(() => { unsubscribe(); retry(); }, RESAMPLE_WAIT_MS);
          const unsubscribe = subscribe(() => {
            if (lastSeq <= seenAt) return;
            clearTimer(wait); unsubscribe();
            retry();
          });
          return;
        }
        resolve({ status: 'uncertain', reason: (value.reason as UncertainReason) ?? 'unavailable' });
      }, timer: null }, PROBE_TIMEOUT_MS, { type: 'probe', requestId, basisSeq, point: { x: point.x, y: point.y }, bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } });
    });
  }
  function latestFresh(): boolean { return !!latest && now() - latestAt <= SAMPLE_FRESH_MS; }
  function freeze(): Promise<FreezeOutcome> {
    if (status !== 'ready' || !latest || !latestFresh()) return Promise.resolve({ valid: false, reason: 'unmeasured' });
    if (active) return Promise.resolve({ valid: false, reason: 'busy' });
    const requestId = randomHex(8), freezeId = randomHex(8), basisSeq = latest.seq;
    return new Promise<FreezeOutcome>(resolve => {
      request({ kind: 'freeze', requestId, freezeId, basisSeq, resolve: (value) => {
        if (value.__timeout || value.__settled) return resolve({ valid: false, reason: value.__timeout ? 'timeout' : 'unavailable' });
        if (value.__frozen !== true) return resolve({ valid: false, reason: (value.reason as string) ?? 'unavailable' });
        const sample = value.sample as DocumentSample;
        let finished = false, thawed = false, invalidate!: (reason: string) => void;
        const invalidated = new Promise<string>(done => { invalidate = (reason: string) => { if (!finished) { finished = true; done(reason); } }; });
        const handle = {
          thaw() { if (thawed) return; thawed = true; if (active?.freezeId === freezeId) active = null; post({ ...identity(), type: 'thaw', freezeId }); },
        };
        active = { freezeId, requestId, basisSeq, invalidate, thaw: handle.thaw };
        resolve({ valid: true, freezeId, sample, view: viewOf(sample.viewport), invalidated, thaw: handle.thaw });
      }, timer: null }, FREEZE_TIMEOUT_MS, { type: 'freeze', requestId, freezeId, basisSeq });
    });
  }
  function watch(anchorIds: readonly string[]): Promise<WatchOutcome> {
    // A watch is a set: order does not matter. The desired set is kept, so a later connection can restore it.
    const wanted = [...new Set(anchorIds)].filter(anchorId => id(anchorId)).sort();
    watched = wanted;
    // Refused rather than silently truncated: a watch that cannot hold every anchor would leave some placements unmeasured.
    if (wanted.length > MAX_ANCHORS) return Promise.resolve({ status: 'rejected', reason: 'limit' });
    const next = wanted.filter(anchorId => retained.has(anchorId));
    const unknown = wanted.filter(anchorId => !retained.has(anchorId));
    const key = next.join(',');
    if (status !== 'ready') return Promise.resolve({ status: 'rejected', reason: 'no-bridge' });
    if (watchSent === key) { released = new Set(unknown); return Promise.resolve({ status: 'accepted', unknown }); }
    const requestId = randomHex(8);
    return new Promise<WatchOutcome>(resolve => {
      request({ kind: 'watch', requestId, resolve: (value) => {
        if (value.__timeout) return resolve({ status: 'rejected', reason: 'timeout' });
        if (value.__settled) return resolve({ status: 'rejected', reason: 'no-bridge' });
        if (value.__watch === true) {
          // The producer now holds exactly the sent set; everything else was released.
          retained = new Set(next); released = new Set(unknown); watchSent = key;
          return resolve({ status: 'accepted', unknown });
        }
        // An unknown anchor makes the producer refuse the whole replacement, so nothing changed. Our record is then not
        // trusted: every anchor is treated as unknown until a probe or an accepted watch restores it.
        const reason = value.reason === 'limit' ? 'limit' : 'unavailable';
        if (reason === 'unavailable') { retained = new Set(); watchSent = null; }
        resolve({ status: 'rejected', reason });
      }, timer: null }, WATCH_TIMEOUT_MS, { type: 'watch', requestId, anchorIds: next });
    });
  }
  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }
  const handler = (event: Event): void => onMessage(event as MessageEvent);
  options.target.addEventListener('message', handler);
  return {
    get status() { return status; },
    attach(next, nextDocumentId, nextDocumentEpoch) {
      if (disposed) return;
      // A new load: drop the old connection entirely, so its late replies match nothing.
      detachInternal();
      // Without a valid identity the producer would ignore init, so the connection is reported unavailable at once.
      if (!DOCUMENT_ID.test(nextDocumentId) || !EPOCH.test(nextDocumentEpoch)) { setStatus('unavailable'); return; }
      frame = next; documentId = nextDocumentId; expectedEpoch = nextDocumentEpoch; generation += 1;
      sessionId = randomHex(16); documentEpoch = null; initRequest = randomHex(8);
      lastSeq = -1; latest = null; latestAt = -Infinity; watched = []; watchSent = null; basis.clear(); retained = new Set(); released = new Set();
      setStatus('connecting');
      const requestId = initRequest;
      readyTimer = setTimer(settleReadyTimeout, READY_TIMEOUT_MS);
      const init = { namespace: MEASUREMENT_NAMESPACE, version: MEASUREMENT_VERSION, type: 'init', documentId, sessionId, generation, requestId };
      const announce = (): void => {
        post(init);
        initTimer = setTimer(announce, INIT_RESEND_MS);
      };
      announce();
    },
    detach() { detachInternal(); },
    measurement() {
      if (status !== 'ready' || !latest) return null;
      const anchors = new Map<string, AnchorReading>();
      for (const anchor of latest.anchors) anchors.set(anchor.anchorId, Object.freeze({ rect: anchor.rect, status: anchor.status, reason: anchor.reason }));
      return Object.freeze({ gen: generation, layoutEpoch: latest.layoutEpoch, view: viewOf(latest.viewport), anchors, fresh: latestFresh(), released: new Set(released) });
    },
    latestView() { return latest ? viewOf(latest.viewport) : null; },
    released() { return new Set(released); },
    sequence() { return lastSeq; },
    nextSample(afterSeq, timeoutMs = 1_000) {
      if (status !== 'ready') return Promise.resolve(null);
      if (latest && latest.seq > afterSeq) return Promise.resolve(latest);
      return new Promise<DocumentSample | null>(resolve => {
        const wait = setTimer(() => { unsubscribe(); resolve(null); }, timeoutMs);
        const unsubscribe = subscribe(() => {
          if (!latest || latest.seq <= afterSeq) return;
          clearTimer(wait); unsubscribe(); resolve(latest);
        });
      });
    },
    watch,
    probe,
    freeze,
    subscribe,
    dispose() {
      disposed = true; detachInternal(); listeners.clear();
      options.target.removeEventListener('message', handler);
    },
  };
  function detachInternal(): void {
    clearTimer(readyTimer); readyTimer = null;
    stopInit();
    // A freeze this connection still holds (active, or requested and not yet answered) is released while its identity is current.
    for (const entry of pending.values()) if (entry.kind === 'freeze' && entry.freezeId) thawNow(entry.freezeId);
    if (active) { const current = active; active = null; current.invalidate('detached'); current.thaw(); }
    clearPending('detached');
    frame = null; sessionId = null; documentEpoch = null; expectedEpoch = null; initRequest = null; documentId = null;
    if (status !== 'idle') setStatus('idle');
  }
}
