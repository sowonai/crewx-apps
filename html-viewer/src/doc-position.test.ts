import { describe, expect, it, vi } from 'vitest';
import { createDocumentBridge, measurementFromSample, MEASUREMENT_NAMESPACE, SAMPLE_FRESH_MS } from './doc-position';

// The producer's wire contract, driven through a fake App window and a fake frame. These tests prove the consumer's validation
// and sequencing only. They are not evidence that a real document places marks; the browser run covers that separately.
const DOC = `doc_${'a'.repeat(32)}`, EPOCH = 'b'.repeat(32);
function harness() {
  const listeners: ((event: { source: unknown; data: unknown }) => void)[] = [];
  const target = { addEventListener: (_: string, handler: never) => { listeners.push(handler); }, removeEventListener: vi.fn() };
  const sent: Record<string, unknown>[] = [];
  const contentWindow = { postMessage: vi.fn((message: Record<string, unknown>) => { sent.push(message); }) };
  const frame = { contentWindow } as unknown as HTMLIFrameElement;
  let now = 0, counter = 1;
  const timers: { at: number; run: () => void; cancelled: boolean }[] = [];
  const bridge = createDocumentBridge({
    target: target as unknown as Window,
    now: () => now,
    setTimer: (run, ms) => { const timer = { at: now + ms, run, cancelled: false }; timers.push(timer); return timer; },
    // Like clearTimeout, clearing nothing is harmless.
    clearTimer: (timer) => { if (timer) (timer as { cancelled: boolean }).cancelled = true; },
    randomHex: (bytes) => (counter++).toString(16).padStart(bytes * 2, '0'),
  });
  const deliver = (data: unknown, source: unknown = contentWindow): void => { for (const listener of listeners) listener({ source, data }); };
  const advance = (ms: number): void => {
    now += ms;
    // As with real timers, one cleared by an earlier callback of the same turn does not run.
    for (const timer of timers.filter(t => !t.cancelled && t.at <= now)) { if (timer.cancelled) continue; timer.cancelled = true; timer.run(); }
  };
  const last = (type: string): Record<string, unknown> => [...sent].reverse().find(message => message.type === type)!;
  return { bridge, frame, sent, deliver, advance, last, contentWindow };
}
const viewport = (scrollY = 0) => ({ width: 800, height: 600, scrollX: 0, scrollY, scrollWidth: 800, scrollHeight: 4000 });
const sample = (seq: number, overrides: Record<string, unknown> = {}) => ({ seq, layoutEpoch: 0, viewport: viewport(), anchors: [], ...overrides });
function connect(h: ReturnType<typeof harness>, scrollY = 0) {
  h.bridge.attach(h.frame, DOC, EPOCH);
  const init = h.sent[0];
  h.deliver({ namespace: MEASUREMENT_NAMESPACE, version: 1, type: 'ready', documentId: DOC, sessionId: init.sessionId, generation: init.generation,
    documentEpoch: EPOCH, requestId: init.requestId, sample: sample(1, { viewport: viewport(scrollY) }) });
  return init;
}
const envelope = (init: Record<string, unknown>) => ({ namespace: MEASUREMENT_NAMESPACE, version: 1, documentId: DOC,
  sessionId: init.sessionId, generation: init.generation, documentEpoch: EPOCH });

describe('document measurement consumer', () => {
  it('repeats the same init until ready, so a producer that stayed silent once still connects', () => {
    const h = harness();
    h.bridge.attach(h.frame, DOC, EPOCH);
    const init = h.sent[0];
    h.advance(250); h.advance(250);
    expect(h.sent).toEqual([init, init, init]);
    h.deliver({ namespace: MEASUREMENT_NAMESPACE, version: 1, type: 'ready', documentId: DOC, sessionId: init.sessionId,
      generation: init.generation, documentEpoch: EPOCH, requestId: init.requestId, sample: sample(1) });
    expect(h.bridge.status).toBe('ready');
    h.advance(1_000);
    expect(h.sent).toHaveLength(3);
  });
  it('stops repeating init when the ready window ends or the frame is detached', () => {
    const h = harness();
    h.bridge.attach(h.frame, DOC, EPOCH);
    for (let step = 0; step < 16; step += 1) h.advance(250);
    expect(h.bridge.status).toBe('unavailable');
    const sent = h.sent.length;
    h.advance(1_000);
    expect(h.sent).toHaveLength(sent);
    h.bridge.attach(h.frame, DOC, EPOCH);
    h.bridge.detach();
    h.advance(1_000);
    expect(h.sent).toHaveLength(sent + 1);
  });
  it('sends init with exact keys after attach, and waits for a ready reply', () => {
    const h = harness();
    h.bridge.attach(h.frame, DOC, EPOCH);
    expect(h.bridge.status).toBe('connecting');
    expect(Object.keys(h.sent[0]).sort()).toEqual(['documentId', 'generation', 'namespace', 'requestId', 'sessionId', 'type', 'version']);
    expect(h.sent[0]).toMatchObject({ type: 'init', documentId: DOC, generation: 1 });
  });
  it('becomes ready from a ready reply that echoes the connection, and reports a fresh measurement', () => {
    const h = harness(); const init = connect(h, 40);
    expect(h.bridge.status).toBe('ready');
    const measurement = h.bridge.measurement()!;
    expect(measurement).toMatchObject({ gen: 1, layoutEpoch: 0, fresh: true, view: { x: 0, y: 40, width: 800, height: 600 } });
    expect(init.sessionId).toBeTruthy();
  });
  it('drops messages from any source other than the frame window', () => {
    const h = harness(); const init = h.sent[0] ?? (h.bridge.attach(h.frame, DOC, EPOCH), h.sent[0]);
    h.deliver({ namespace: MEASUREMENT_NAMESPACE, version: 1, type: 'ready', documentId: DOC, sessionId: init.sessionId, generation: init.generation,
      documentEpoch: EPOCH, requestId: init.requestId, sample: sample(1) }, { postMessage: () => undefined });
    expect(h.bridge.status).toBe('connecting');
  });
  it('refuses replies with extra or missing keys, a wrong epoch or a wrong namespace', () => {
    const h = harness();
    h.bridge.attach(h.frame, DOC, EPOCH); const init = h.sent[0];
    const ready = { namespace: MEASUREMENT_NAMESPACE, version: 1, type: 'ready', documentId: DOC, sessionId: init.sessionId, generation: init.generation,
      documentEpoch: EPOCH, requestId: init.requestId, sample: sample(1) };
    h.deliver({ ...ready, extra: true }); expect(h.bridge.status).toBe('connecting');
    h.deliver({ ...ready, documentEpoch: 'not-an-epoch' }); expect(h.bridge.status).toBe('connecting');
    h.deliver({ ...ready, namespace: 'other' }); expect(h.bridge.status).toBe('connecting');
    h.deliver({ ...ready, requestId: 'someone-else' }); expect(h.bridge.status).toBe('connecting');
    h.deliver(ready); expect(h.bridge.status).toBe('ready');
  });
  it('accepts samples only in strictly increasing sequence and refuses an invalid viewport as a whole', () => {
    const h = harness(); const init = connect(h);
    h.deliver({ ...envelope(init), type: 'sample', ...sample(1) }); // same seq as ready: refused
    expect(h.bridge.measurement()!.fresh).toBe(true);
    h.deliver({ ...envelope(init), type: 'sample', ...sample(2, { viewport: viewport(120) }) });
    expect(h.bridge.latestView()!.y).toBe(120);
    h.deliver({ ...envelope(init), type: 'sample', ...sample(3, { viewport: { ...viewport(999), width: 0 } }) });
    expect(h.bridge.latestView()!.y).toBe(120);
  });
  it('refuses a sample with a duplicate anchor id or an unknown reason', () => {
    const h = harness(); const init = connect(h);
    const anchor = { anchorId: 'x1', rect: { x: 1, y: 1, width: 2, height: 2 }, status: 'placed', reason: null };
    h.deliver({ ...envelope(init), type: 'sample', ...sample(2, { anchors: [anchor, anchor] }) });
    expect(h.bridge.measurement()!.anchors.size).toBe(0);
    h.deliver({ ...envelope(init), type: 'sample', ...sample(3, { anchors: [{ ...anchor, status: 'uncertain', reason: 'bogus' }] }) });
    expect(h.bridge.measurement()!.anchors.size).toBe(0);
  });
  it('turns the reading stale after 500 ms without a new valid sample', () => {
    const h = harness(); connect(h);
    h.advance(SAMPLE_FRESH_MS + 1);
    expect(h.bridge.measurement()!.fresh).toBe(false);
  });
  it('places a probe in document coordinates from the scroll of its basis sample', async () => {
    const h = harness(); const init = connect(h, 100);
    const outcome = h.bridge.probe({ x: 50, y: 60 }, { x: 40, y: 50, width: 20, height: 20 });
    const probe = h.last('probe');
    expect(probe).toMatchObject({ basisSeq: 1, point: { x: 50, y: 60 } });
    h.deliver({ ...envelope(init), type: 'probe-result', requestId: probe.requestId, seq: 2, anchorId: 'anc-1',
      rect: { x: 10, y: 20, width: 30, height: 40 }, status: 'placed', reason: null });
    expect(await outcome).toMatchObject({ status: 'placed', anchorId: 'anc-1', rect: { x: 10, y: 120, width: 30, height: 40 }, gen: 1 });
  });
  it('reports an unsupported target as uncertain, never as a placement', async () => {
    const h = harness(); const init = connect(h);
    const outcome = h.bridge.probe({ x: 5, y: 5 }, { x: 0, y: 0, width: 10, height: 10 });
    h.deliver({ ...envelope(init), type: 'probe-result', requestId: h.last('probe').requestId, seq: 2, anchorId: null, rect: null,
      status: 'uncertain', reason: 'unsupported-target' });
    expect(await outcome).toEqual({ status: 'uncertain', reason: 'unsupported-target' });
  });
  it('retries once after a layout-changed reply, using the fresh sample it is sent, and never guesses', async () => {
    const h = harness(); const init = connect(h);
    const outcome = h.bridge.probe({ x: 5, y: 5 }, { x: 0, y: 0, width: 10, height: 10 });
    h.deliver({ ...envelope(init), type: 'probe-result', requestId: h.last('probe').requestId, seq: 2, anchorId: null, rect: null,
      status: 'uncertain', reason: 'layout-changed' });
    h.deliver({ ...envelope(init), type: 'sample', ...sample(3) });
    const retry = h.last('probe');
    expect(retry.basisSeq).toBe(3);
    h.deliver({ ...envelope(init), type: 'probe-result', requestId: retry.requestId, seq: 4, anchorId: 'anc-2', rect: { x: 1, y: 1, width: 1, height: 1 },
      status: 'placed', reason: null });
    expect(await outcome).toMatchObject({ status: 'placed', anchorId: 'anc-2' });
  });
  it('times a probe out as uncertain', async () => {
    const h = harness(); connect(h);
    const outcome = h.bridge.probe({ x: 5, y: 5 }, { x: 0, y: 0, width: 10, height: 10 });
    h.advance(3_000);
    expect(await outcome).toEqual({ status: 'uncertain', reason: 'timeout' });
  });
  it('refuses a probe with no bridge or with a stale reading, without sending anything', async () => {
    const h = harness();
    expect(await h.bridge.probe({ x: 1, y: 1 }, { x: 0, y: 0, width: 1, height: 1 })).toEqual({ status: 'uncertain', reason: 'no-bridge' });
    connect(h); h.advance(SAMPLE_FRESH_MS + 1);
    const before = h.sent.length;
    expect(await h.bridge.probe({ x: 1, y: 1 }, { x: 0, y: 0, width: 1, height: 1 })).toEqual({ status: 'uncertain', reason: 'unmeasured' });
    expect(h.sent.length).toBe(before);
  });
  it('freezes a valid sample, invalidates it on a second frozen reply, and thaws the same freeze once', async () => {
    const h = harness(); const init = connect(h, 10);
    const outcome = h.bridge.freeze();
    const freeze = h.last('freeze');
    expect(freeze).toMatchObject({ basisSeq: 1 });
    h.deliver({ ...envelope(init), type: 'frozen', requestId: freeze.requestId, freezeId: freeze.freezeId, sample: sample(2, { viewport: viewport(10) }),
      valid: true, reason: null, expiresInMs: 65_000 });
    const frozen = await outcome;
    if (!frozen.valid) throw new Error('expected a valid freeze');
    expect(frozen.view).toEqual({ x: 0, y: 10, width: 800, height: 600 });
    h.deliver({ ...envelope(init), type: 'frozen', requestId: freeze.requestId, freezeId: freeze.freezeId, sample: sample(3, { viewport: viewport(90) }),
      valid: false, reason: 'unavailable', expiresInMs: 0 });
    expect(await frozen.invalidated).toBe('unavailable');
    frozen.thaw(); frozen.thaw();
    expect(h.sent.filter(message => message.type === 'thaw')).toHaveLength(1);
  });
  it('refuses a second freeze while one is active and reports an invalid freeze reply as not valid', async () => {
    const h = harness(); const init = connect(h);
    const first = h.bridge.freeze();
    const freeze = h.last('freeze');
    h.deliver({ ...envelope(init), type: 'frozen', requestId: freeze.requestId, freezeId: freeze.freezeId, sample: sample(2), valid: true, reason: null, expiresInMs: 65_000 });
    expect((await first).valid).toBe(true);
    expect(await h.bridge.freeze()).toEqual({ valid: false, reason: 'busy' });
  });
  // A probe places an anchor, and the producer keeps it until a watch replacement omits it.
  async function placeAnchor(h: ReturnType<typeof harness>, init: Record<string, unknown>, anchorId: string, seq: number): Promise<void> {
    const outcome = h.bridge.probe({ x: 5, y: 5 }, { x: 0, y: 0, width: 10, height: 10 });
    h.deliver({ ...envelope(init), type: 'probe-result', requestId: h.last('probe').requestId, seq, anchorId, rect: { x: 1, y: 1, width: 5, height: 5 },
      status: 'placed', reason: null });
    expect(await outcome).toMatchObject({ status: 'placed', anchorId });
  }
  it('watches only the anchors this connection holds, does not repeat an unchanged watch, and reports a released anchor as unknown', async () => {
    const h = harness(); const init = connect(h);
    await placeAnchor(h, init, 'anc-1', 2);
    const first = h.bridge.watch(['anc-1']);
    h.deliver({ ...envelope(init), type: 'watch-result', requestId: h.last('watch').requestId, status: 'accepted', reason: null });
    expect(await first).toEqual({ status: 'accepted', unknown: [] });
    const before = h.sent.length;
    expect(await h.bridge.watch(['anc-1'])).toEqual({ status: 'accepted', unknown: [] });
    expect(h.sent.length).toBe(before);
    // An accepted replacement without anc-1 releases it at the producer.
    const released = h.bridge.watch([]);
    h.deliver({ ...envelope(init), type: 'watch-result', requestId: h.last('watch').requestId, status: 'accepted', reason: null });
    await released;
    // Undo brings anc-1 back. The producer no longer holds it, so the watch names it as unknown instead of sending it.
    const sentBefore = h.sent.length;
    expect(await h.bridge.watch(['anc-1'])).toEqual({ status: 'accepted', unknown: ['anc-1'] });
    expect(h.sent.length).toBe(sentBefore);
    // The reading says so: the mark is released, not waiting for a sample.
    expect(h.bridge.released()).toEqual(new Set(['anc-1']));
  });
  it('refuses more than 200 anchors with the limit reason, and sends nothing for it', async () => {
    const h = harness(); connect(h);
    const before = h.sent.length;
    expect(await h.bridge.watch(Array.from({ length: 201 }, (_, index) => `anc-${index}`))).toEqual({ status: 'rejected', reason: 'limit' });
    expect(h.sent.length).toBe(before);
  });
  it('surfaces a refused watch with its reason, and an unavailable refusal stops trusting the held record', async () => {
    const h = harness(); const init = connect(h);
    await placeAnchor(h, init, 'anc-1', 2);
    const refused = h.bridge.watch(['anc-1']);
    h.deliver({ ...envelope(init), type: 'watch-result', requestId: h.last('watch').requestId, status: 'rejected', reason: 'unavailable' });
    expect(await refused).toEqual({ status: 'rejected', reason: 'unavailable' });
    // The held record is reset: anc-1 is no longer sent, so a later watch cannot be poisoned by it.
    const next = h.bridge.watch(['anc-1']);
    expect(h.last('watch').anchorIds).toEqual([]);
    h.deliver({ ...envelope(init), type: 'watch-result', requestId: h.last('watch').requestId, status: 'accepted', reason: null });
    expect(await next).toEqual({ status: 'accepted', unknown: ['anc-1'] });
  });
  it('reports a watch that never answers as timed out, not as accepted', async () => {
    const h = harness(); connect(h);
    const outcome = h.bridge.watch(['anc-9']);
    h.advance(3_000);
    expect(await outcome).toEqual({ status: 'rejected', reason: 'timeout' });
  });
  it('thaws a freeze the App abandons on timeout, so the document is not held until its expiry', async () => {
    const h = harness(); connect(h);
    const outcome = h.bridge.freeze();
    const freeze = h.last('freeze');
    h.advance(3_000);
    expect(await outcome).toEqual({ valid: false, reason: 'timeout' });
    expect(h.sent.filter(message => message.type === 'thaw')).toEqual([expect.objectContaining({ freezeId: freeze.freezeId })]);
  });
  it('thaws a valid freeze that answers after its request timed out, and never thaws a freeze it did not request', async () => {
    const h = harness(); const init = connect(h);
    const outcome = h.bridge.freeze();
    const freeze = h.last('freeze');
    h.advance(3_000);
    await outcome;
    h.deliver({ ...envelope(init), type: 'frozen', requestId: freeze.requestId, freezeId: freeze.freezeId, sample: sample(2), valid: true, reason: null, expiresInMs: 65_000 });
    expect(h.sent.filter(message => message.type === 'thaw').map(message => message.freezeId)).toEqual([freeze.freezeId, freeze.freezeId]);
    // A reply that names some other freeze while our request waits is ignored; only our own timeout releases our freeze.
    // The timeout left the reading stale: a fresh sample is needed before a new freeze is requested.
    h.deliver({ ...envelope(init), type: 'sample', ...sample(3) });
    const other = h.bridge.freeze();
    const waiting = h.last('freeze');
    h.deliver({ ...envelope(init), type: 'frozen', requestId: waiting.requestId, freezeId: 'not-ours', sample: sample(4), valid: true, reason: null, expiresInMs: 65_000 });
    expect(h.sent.filter(message => message.type === 'thaw').map(message => message.freezeId)).toEqual([freeze.freezeId, freeze.freezeId]);
    h.advance(3_000);
    expect(await other).toEqual({ valid: false, reason: 'timeout' });
    expect(h.sent.filter(message => message.type === 'thaw').map(message => message.freezeId).pop()).toBe(waiting.freezeId);
  });
  it('thaws and refuses a valid freeze whose sample or lifetime the App cannot use', async () => {
    const h = harness(); const init = connect(h);
    const outcome = h.bridge.freeze();
    const freeze = h.last('freeze');
    h.deliver({ ...envelope(init), type: 'frozen', requestId: freeze.requestId, freezeId: freeze.freezeId, sample: sample(2), valid: true, reason: null, expiresInMs: 70_000 });
    expect(await outcome).toEqual({ valid: false, reason: 'unavailable' });
    expect(h.sent.filter(message => message.type === 'thaw').map(message => message.freezeId)).toEqual([freeze.freezeId]);
  });
  it('thaws an active freeze when the connection ends', async () => {
    const h = harness(); const init = connect(h);
    const active = h.bridge.freeze();
    const first = h.last('freeze');
    h.deliver({ ...envelope(init), type: 'frozen', requestId: first.requestId, freezeId: first.freezeId, sample: sample(2), valid: true, reason: null, expiresInMs: 65_000 });
    const frozen = await active;
    if (!frozen.valid) throw new Error('expected a valid freeze');
    h.bridge.detach();
    expect(await frozen.invalidated).toBe('detached');
    expect(h.sent.filter(message => message.type === 'thaw').map(message => message.freezeId)).toEqual([first.freezeId]);
  });
  it('thaws a freeze still waiting for its reply when the connection ends, and settles that request as detached', async () => {
    const h = harness(); connect(h);
    const waiting = h.bridge.freeze();
    const pendingFreeze = h.last('freeze');
    h.bridge.detach();
    expect(await waiting).toEqual({ valid: false, reason: 'unavailable' });
    expect(h.sent.filter(message => message.type === 'thaw').map(message => message.freezeId)).toEqual([pendingFreeze.freezeId]);
  });
  it('refuses a placed reply whose basis sample left the 16-sample window, instead of placing it', async () => {
    const h = harness(); const init = connect(h);
    const outcome = h.bridge.probe({ x: 5, y: 5 }, { x: 0, y: 0, width: 10, height: 10 });
    const probe = h.last('probe');
    for (let seq = 2; seq <= 18; seq += 1) h.deliver({ ...envelope(init), type: 'sample', ...sample(seq) });
    h.deliver({ ...envelope(init), type: 'probe-result', requestId: probe.requestId, seq: 19, anchorId: 'anc-1', rect: { x: 1, y: 1, width: 5, height: 5 },
      status: 'placed', reason: null });
    expect(await outcome).toEqual({ status: 'uncertain', reason: 'unmeasured' });
  });
  it('drops every late reply after detach, and a new load cannot accept the old connection', () => {
    const h = harness(); const init = connect(h);
    h.bridge.detach();
    expect(h.bridge.status).toBe('idle');
    h.deliver({ ...envelope(init), type: 'sample', ...sample(5) });
    expect(h.bridge.measurement()).toBeNull();
    h.bridge.attach(h.frame, DOC, EPOCH);
    const second = h.sent[h.sent.length - 1];
    expect(second.generation).toBe(2);
    h.deliver({ ...envelope(init), type: 'sample', ...sample(6) });
    expect(h.bridge.status).toBe('connecting');
  });
  it('accepts only the epoch it was attached with: a ready reply from another epoch of the same document is refused', () => {
    const h = harness(); h.bridge.attach(h.frame, DOC, EPOCH); const init = h.sent[0];
    const ready = { namespace: MEASUREMENT_NAMESPACE, version: 1, type: 'ready', documentId: DOC, sessionId: init.sessionId, generation: init.generation,
      requestId: init.requestId, sample: sample(1) };
    h.deliver({ ...ready, documentEpoch: 'c'.repeat(32) }); expect(h.bridge.status).toBe('connecting');
    h.deliver({ ...ready, documentEpoch: EPOCH }); expect(h.bridge.status).toBe('ready');
  });
  it('refuses an attach whose epoch is not a 128-bit lowercase hex value, and sends nothing', () => {
    const h = harness(); h.bridge.attach(h.frame, DOC, 'C'.repeat(32));
    expect(h.bridge.status).toBe('unavailable');
    expect(h.sent.length).toBe(0);
  });
  it('is unavailable when no ready reply arrives in time, and sends nothing for an invalid document id', () => {
    const h = harness(); h.bridge.attach(h.frame, DOC, EPOCH);
    h.advance(3_000);
    expect(h.bridge.status).toBe('unavailable');
    const other = harness(); const before = other.sent.length;
    other.bridge.attach(other.frame, 'not-a-document', EPOCH);
    expect(other.bridge.status).toBe('unavailable');
    expect(other.sent.length).toBe(before);
  });
  it('builds a measurement from one frozen sample', () => {
    const frozen = measurementFromSample({ seq: 9, layoutEpoch: 2, viewport: { ...viewport(30), width: 800 }, anchors: [
      { anchorId: 'x', rect: { x: 1, y: 2, width: 3, height: 4 }, status: 'placed', reason: null }] }, 7);
    expect(frozen).toMatchObject({ gen: 7, layoutEpoch: 2, view: { x: 0, y: 30, width: 800, height: 600 }, fresh: true });
    expect(frozen.anchors.get('x')).toMatchObject({ status: 'placed' });
  });
});
