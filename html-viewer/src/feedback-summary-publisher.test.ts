import { describe, expect, it } from 'vitest';
import {
  closedPayload, createFeedbackSummaryPublisher, FRESHNESS_MS, MARK_COALESCE_MS, RETRY_FIRST_MS, RETRY_LAST_MS, summaryPayload, VIEW_INTERVAL_MS,
  type FeedbackContextPayload, type FeedbackSummaryPayload,
} from './feedback-summary-publisher';
import { FEEDBACK_SUMMARY_MAX_BYTES, FEEDBACK_SUMMARY_SCHEMA, type FeedbackSummary } from './mark-summary';

// A deterministic clock: timers fire in due order, and time moves only when the test advances it.
function clock() {
  let time = 0, serial = 0;
  const timers = new Map<number, { due: number; run: () => void }>();
  const flush = async (): Promise<void> => { for (let turn = 0; turn < 8; turn += 1) await Promise.resolve(); };
  return {
    now: () => time,
    setTimer(run: () => void, ms: number): unknown { serial += 1; timers.set(serial, { due: time + ms, run }); return serial; },
    clearTimer(id: unknown): void { timers.delete(id as number); },
    pending: () => timers.size,
    async advance(ms: number): Promise<void> {
      // Settled writes run before any timer is due, as they would in a real event loop.
      await flush();
      const end = time + ms;
      for (;;) {
        let next: [number, { due: number; run: () => void }] | undefined;
        for (const entry of timers) if (entry[1].due <= end && (!next || entry[1].due < next[1].due)) next = entry;
        if (!next) break;
        timers.delete(next[0]);
        time = Math.max(time, next[1].due);
        next[1].run();
        await flush();
      }
      time = end;
      await flush();
    },
    flush,
  };
}

// The state the publisher reads. The payload is built from it at send time, as the App builds it.
interface State { documentId: string | null; revision: number; drawings: number; scrollY: number; unfinished: boolean; lastReadingAt: number | null }
function freshState(overrides: Partial<State> = {}): State {
  return { documentId: 'doc_a', revision: 1, drawings: 0, scrollY: 0, unfinished: false, lastReadingAt: 0, ...overrides };
}
function payloadFor(state: State, asOf: string, now: number): FeedbackContextPayload {
  if (state.documentId === null) return closedPayload(asOf);
  const measured = state.lastReadingAt !== null && now - state.lastReadingAt <= 500;
  const summary: FeedbackSummary = {
    schema: FEEDBACK_SUMMARY_SCHEMA, documentId: state.documentId, documentName: 'report.html', truncated: false,
    modelRevision: `snapshot-${state.revision}`, asOf, open: true, measured,
    counts: { drawings: state.drawings, notes: 0, byKind: { pen: state.drawings, highlighter: 0, arrow: 0, rectangle: 0 }, descriptionPresent: false },
    placement: { visible: measured ? state.drawings : 0, partial: 0, offscreen: 0, uncertain: measured ? 0 : state.drawings, total: state.drawings },
    regions: measured && state.drawings > 0 ? [{ region: state.scrollY === 0 ? 'top-left' : 'middle-center', drawings: state.drawings, notes: 0 }] : [],
  };
  return summaryPayload(summary, state.unfinished);
}

// The Host. Each write is recorded with its time; a test decides when, and whether, it settles.
function host(now: () => number, mode: 'accept' | 'hold' = 'accept') {
  const writes: Array<{ payload: FeedbackContextPayload; at: number; settle(ok: boolean): void }> = [];
  let available = true;
  const send = (payload: FeedbackContextPayload): Promise<void> => new Promise<void>((resolve, reject) => {
    writes.push({ payload, at: now(), settle: (ok) => (ok ? resolve() : reject(new Error('HOST_REFUSED'))) });
    if (mode === 'accept') writes.at(-1)!.settle(true);
  });
  return { writes, send, setAvailable(next: boolean) { available = next; }, available: () => available };
}
const counts = (payload: FeedbackContextPayload): number => ('counts' in payload ? payload.counts.drawings : -1);

function setup(options: { mode?: 'accept' | 'hold'; state?: Partial<State> } = {}) {
  const timer = clock();
  const state = freshState(options.state);
  const link = host(timer.now, options.mode);
  const publisher = createFeedbackSummaryPublisher({
    now: timer.now, setTimer: timer.setTimer, clearTimer: timer.clearTimer,
    build: (asOf) => payloadFor(state, asOf, timer.now()),
    send: link.send,
    available: link.available,
  });
  return { timer, state, link, publisher };
}

describe('the current summary reaches the Host', () => {
  it('publishes the initial state at once when the Host can take it, even with zero marks', async () => {
    const { timer, link, publisher } = setup();
    publisher.flushNow();
    await timer.advance(0);
    expect(link.writes).toHaveLength(1);
    expect(counts(link.writes[0].payload)).toBe(0);
    expect(link.writes[0].payload).toMatchObject({ schema: FEEDBACK_SUMMARY_SCHEMA, open: true, measured: true });
  });

  it('publishes nothing while the Host cannot take model context, and the current state once it can', async () => {
    const { timer, state, link, publisher } = setup();
    link.setAvailable(false);
    publisher.flushNow(); publisher.markChanged(); publisher.viewChanged();
    await timer.advance(5_000);
    expect(link.writes).toHaveLength(0);
    expect(timer.pending()).toBe(0);
    state.drawings = 2;
    link.setAvailable(true);
    publisher.kick();
    await timer.advance(MARK_COALESCE_MS);
    expect(link.writes).toHaveLength(1);
    expect(counts(link.writes[0].payload)).toBe(2);
  });

  it('coalesces a burst of mark edits into one publish, 750 ms after the first edit', async () => {
    const { timer, state, link, publisher } = setup();
    publisher.flushNow(); await timer.advance(0);
    for (let edit = 1; edit <= 5; edit += 1) {
      state.drawings = edit; publisher.markChanged();
      await timer.advance(100);
    }
    expect(link.writes).toHaveLength(1);
    await timer.advance(MARK_COALESCE_MS - 500 - 1);
    expect(link.writes).toHaveLength(1);
    await timer.advance(1);
    expect(link.writes).toHaveLength(2);
    expect(counts(link.writes[1].payload)).toBe(5);
  });

  it('keeps one write in flight, and sends only the newest state after it settles', async () => {
    const { timer, state, link, publisher } = setup({ mode: 'hold' });
    state.drawings = 1; publisher.markChanged(); await timer.advance(MARK_COALESCE_MS);
    expect(link.writes).toHaveLength(1);
    state.drawings = 2; publisher.markChanged(); await timer.advance(100);
    state.drawings = 3; publisher.markChanged(); await timer.advance(10_000);
    expect(link.writes).toHaveLength(1);
    link.writes[0].settle(true); await timer.advance(0);
    expect(link.writes).toHaveLength(2);
    expect(counts(link.writes[1].payload)).toBe(3);
    link.writes[1].settle(true); await timer.advance(10_000);
    expect(link.writes).toHaveLength(2);
  });

  it('a document replacement is sent after the old write settles, and the old counts are never sent after it', async () => {
    const { timer, state, link, publisher } = setup({ mode: 'hold', state: { documentId: 'doc_a', drawings: 3 } });
    publisher.flushNow(); await timer.advance(0);
    expect(link.writes).toHaveLength(1);
    state.documentId = 'doc_b'; state.drawings = 0; publisher.flushNow();
    await timer.advance(60_000);
    expect(link.writes).toHaveLength(1);
    link.writes[0].settle(true); await timer.advance(0);
    expect(link.writes).toHaveLength(2);
    expect(link.writes[1].payload).toMatchObject({ documentId: 'doc_b' });
    expect(counts(link.writes[1].payload)).toBe(0);
    link.writes[1].settle(true); await timer.advance(10_000);
    expect(link.writes.filter(write => 'documentId' in write.payload && write.payload.documentId === 'doc_a')).toHaveLength(1);
  });

  it('a late success of an earlier write does not mark a newer state as sent', async () => {
    const { timer, state, link, publisher } = setup({ mode: 'hold' });
    state.drawings = 1; publisher.markChanged(); await timer.advance(MARK_COALESCE_MS);
    state.drawings = 2; publisher.markChanged(); await timer.advance(MARK_COALESCE_MS * 4);
    link.writes[0].settle(true); await timer.advance(0);
    expect(link.writes).toHaveLength(2);
    expect(counts(link.writes[1].payload)).toBe(2);
  });

  it('a timestamp-only heartbeat and an unchanged state publish nothing, however often they arrive', async () => {
    const { timer, state, link, publisher } = setup();
    publisher.flushNow(); await timer.advance(0);
    for (let beat = 0; beat < 120; beat += 1) {
      state.lastReadingAt = timer.now();
      publisher.markChanged(); publisher.viewChanged();
      await timer.advance(500);
    }
    expect(link.writes).toHaveLength(1);
  });

  it('placement-only changes from scrolling publish at most once every 2 seconds', async () => {
    const { timer, state, link, publisher } = setup();
    publisher.flushNow(); await timer.advance(0);
    state.drawings = 1; state.lastReadingAt = timer.now(); publisher.markChanged(); await timer.advance(MARK_COALESCE_MS);
    const before = link.writes.length;
    for (let step = 0; step < 100; step += 1) {
      state.scrollY = (step % 2) * 40;
      state.lastReadingAt = timer.now();
      publisher.viewChanged();
      await timer.advance(100);
    }
    const scrolled = link.writes.slice(before);
    expect(scrolled.length).toBeGreaterThanOrEqual(4);
    expect(scrolled.length).toBeLessThanOrEqual(6);
    for (let index = 1; index < scrolled.length; index += 1) {
      expect(scrolled[index].at - scrolled[index - 1].at).toBeGreaterThanOrEqual(VIEW_INTERVAL_MS);
    }
  });

  it('a mark edit that arrives while a scroll publish is waiting still waits its full coalescing interval', async () => {
    // Every reading is fresh here, so the only timing under test is the publisher's.
    const { timer, state, link, publisher } = setup({ state: { drawings: 1, lastReadingAt: Number.POSITIVE_INFINITY } });
    publisher.flushNow(); await timer.advance(0);
    // The scroll moves the one drawing to another region: a placement-only change, which waits for the two-second interval.
    state.scrollY = 40; publisher.viewChanged();
    await timer.advance(1_500);
    state.drawings = 2; publisher.markChanged();
    await timer.advance(10_000);
    expect(link.writes).toHaveLength(2);
    expect(link.writes[1].at).toBe(1_500 + MARK_COALESCE_MS);
    expect(counts(link.writes[1].payload)).toBe(2);
  });

  it('a freshness loss publishes unknown placement without another reading, and a recovery publishes measured again', async () => {
    const { timer, state, link, publisher } = setup();
    // The producer's readings: one every 200 ms while the view is sampled, and each reading is a view change.
    const sampling = { on: true };
    const sample = (): void => {
      if (sampling.on) { state.lastReadingAt = timer.now(); publisher.viewChanged(); }
      timer.setTimer(sample, 200);
    };
    timer.setTimer(sample, 200);
    publisher.flushNow(); await timer.advance(0);
    state.drawings = 1; publisher.markChanged();
    await timer.advance(MARK_COALESCE_MS + 200);
    expect(link.writes.at(-1)!.payload).toMatchObject({ measured: true });
    expect(counts(link.writes.at(-1)!.payload)).toBe(1);
    // The sampling stops. No event reports it; the freshness re-check publishes the loss once the reading is older than 500 ms.
    sampling.on = false;
    const writesBeforeLoss = link.writes.length;
    await timer.advance(FRESHNESS_MS + MARK_COALESCE_MS + 200);
    expect(link.writes.length).toBe(writesBeforeLoss + 1);
    expect(link.writes.at(-1)!.payload).toMatchObject({ measured: false });
    expect(counts(link.writes.at(-1)!.payload)).toBe(1);
    sampling.on = true;
    await timer.advance(MARK_COALESCE_MS + 200);
    expect(link.writes.at(-1)!.payload).toMatchObject({ measured: true });
  });
});

describe('failures are retried without losing the state or flooding the Host', () => {
  it('a refused write keeps the state and is retried after 2 s, 4 s and so on, up to 30 s', async () => {
    const timer = clock();
    const state = freshState({ drawings: 1 });
    const writes: number[] = [];
    const publisher = createFeedbackSummaryPublisher({
      now: timer.now, setTimer: timer.setTimer, clearTimer: timer.clearTimer,
      build: (asOf) => payloadFor(state, asOf, timer.now()),
      send: async () => { writes.push(timer.now()); throw new Error('HOST_REFUSED'); },
      available: () => true,
    });
    publisher.flushNow();
    await timer.advance(120_000);
    const gaps = writes.slice(1).map((at, index) => at - writes[index]);
    expect(writes[0]).toBe(0);
    expect(gaps[0]).toBe(RETRY_FIRST_MS);
    expect(gaps[1]).toBe(RETRY_FIRST_MS * 2);
    expect(gaps[2]).toBe(RETRY_FIRST_MS * 4);
    expect(Math.max(...gaps)).toBe(RETRY_LAST_MS);
    expect(writes.length).toBeLessThan(12);
  });

  it('a reconnect or a capability refresh retries at once, without waiting out the backoff', async () => {
    const { timer, link, publisher } = setup({ mode: 'hold' });
    publisher.flushNow(); await timer.advance(0);
    link.writes[0].settle(false);
    await timer.advance(0);
    expect(link.writes).toHaveLength(1);
    publisher.kick();
    await timer.advance(MARK_COALESCE_MS);
    expect(link.writes).toHaveLength(2);
  });

  it('a retry sends the state as it is now, never the payload that was refused', async () => {
    const { timer, state, link, publisher } = setup({ mode: 'hold' });
    state.drawings = 1; publisher.flushNow(); await timer.advance(0);
    link.writes[0].settle(false); await timer.advance(0);
    state.drawings = 2; publisher.markChanged();
    await timer.advance(RETRY_FIRST_MS);
    expect(link.writes).toHaveLength(2);
    expect(counts(link.writes[1].payload)).toBe(2);
  });

  it('a Host call that throws synchronously is a refused write, and nothing escapes', async () => {
    const timer = clock();
    let calls = 0;
    const publisher = createFeedbackSummaryPublisher({
      now: timer.now, setTimer: timer.setTimer, clearTimer: timer.clearTimer,
      build: (asOf) => payloadFor(freshState(), asOf, timer.now()),
      send: () => { calls += 1; throw new TypeError('updateModelContext is not a function'); },
      available: () => true,
    });
    publisher.flushNow();
    await expect(timer.advance(10_000)).resolves.toBeUndefined();
    expect(calls).toBeGreaterThan(1);
    expect(calls).toBeLessThan(8);
  });
});

describe('dispose stops the publisher and clears what the Host holds', () => {
  it('dispose cancels a queued publish and its timer at once, so nothing is sent afterwards', async () => {
    const { timer, state, link, publisher } = setup();
    state.drawings = 1; publisher.markChanged();
    publisher.dispose();
    expect(timer.pending()).toBe(0);
    await timer.advance(10_000);
    expect(link.writes).toHaveLength(0);
    expect(timer.pending()).toBe(0);
  });

  it('dispose sends one closed envelope when the Host holds an open summary, then nothing', async () => {
    const { timer, state, link, publisher } = setup();
    publisher.flushNow(); await timer.advance(0);
    publisher.dispose();
    expect(link.writes).toHaveLength(2);
    expect(link.writes[1].payload).toEqual(expect.objectContaining({ schema: FEEDBACK_SUMMARY_SCHEMA, open: false, measured: false }));
    expect('counts' in link.writes[1].payload).toBe(false);
    state.drawings = 4; publisher.markChanged(); publisher.flushNow(); publisher.viewChanged(); publisher.kick();
    await timer.advance(60_000);
    expect(link.writes).toHaveLength(2);
  });

  it('dispose during a write in flight clears the summary once that write settles', async () => {
    const { timer, link, publisher } = setup({ mode: 'hold' });
    publisher.flushNow(); await timer.advance(0);
    publisher.dispose();
    expect(link.writes).toHaveLength(1);
    link.writes[0].settle(true); await timer.advance(0);
    expect(link.writes).toHaveLength(2);
    expect('counts' in link.writes[1].payload).toBe(false);
    await timer.advance(60_000);
    expect(link.writes).toHaveLength(2);
  });

  it('dispose sends nothing when the Host never held a summary', async () => {
    const { timer, link, publisher } = setup({ mode: 'hold' });
    publisher.dispose();
    await timer.advance(60_000);
    expect(link.writes).toHaveLength(0);
  });
});

describe('the payload is bounded and its bound counts the unfinished-input flag', () => {
  const longest = (): FeedbackSummary => ({
    schema: FEEDBACK_SUMMARY_SCHEMA, documentId: '\uD800'.repeat(64), documentName: '\uD800'.repeat(96), truncated: true,
    modelRevision: 'snapshot-'.padEnd(64, '9'), asOf: '2026-10-24T23:59:59.999Z', open: true, measured: true,
    counts: { drawings: 100, notes: 100, byKind: { pen: 100, highlighter: 100, arrow: 100, rectangle: 100 }, descriptionPresent: true },
    placement: { visible: 100, partial: 100, offscreen: 100, uncertain: 100, total: 200 },
    regions: ['top-left', 'top-center', 'top-right', 'middle-left', 'middle-center', 'middle-right', 'bottom-left', 'bottom-center', 'bottom-right']
      .map(region => ({ region: region as FeedbackSummary['regions'][number]['region'], drawings: 11, notes: 11 })),
  });
  const bytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).byteLength;

  it('the longest summary with the unfinished-input flag fits in 2048 bytes', () => {
    const payload = summaryPayload(longest(), true) as FeedbackSummaryPayload;
    expect(payload.unfinishedInput).toBe(true);
    expect(bytes(payload)).toBeLessThanOrEqual(FEEDBACK_SUMMARY_MAX_BYTES);
  });

  it('a summary that would exceed the bound is refused rather than written', () => {
    const oversized = { ...longest(), regions: Array.from({ length: 20 }, () => ({ region: 'top-left' as const, drawings: 1, notes: 1 })) };
    expect(() => summaryPayload(oversized as FeedbackSummary, false)).toThrow(RangeError);
  });

  it('the closed envelope names no document, no counts and no placement', () => {
    const closed = closedPayload('2026-10-24T00:00:00.000Z');
    expect(Object.keys(closed).sort()).toEqual(['asOf', 'measured', 'open', 'schema']);
  });
});
