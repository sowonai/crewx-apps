import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnnotationModel, CapturedFrame, CaptureMetadata } from './annotation-model';
import type { Measurement, ViewWindow } from './annotation-placement';
import { annotationExportIdentity, exportAnnotation, type AnnotationDeliveryItem, type AnnotationExport } from './annotation-export';
import { createAnnotationSessionController, type AnnotationAppendAck, type AnnotationAppendInput, type AnnotationFrameLease, type AnnotationSessionController,
  type AnnotationSessionIdentity } from './annotation-session';
import type { LocateResult } from './annotation-ui';

// The exporter is replaced: these tests are about identity, delivery and ownership, not pixels. The real editor and MODEL run.
vi.mock('./annotation-export', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./annotation-export')>();
  return { ...actual, exportAnnotation: vi.fn(async (model: import('./annotation-model').AnnotationModel, _frame: CapturedFrame,
    options: { view: ViewWindow; measurement: Measurement }) => {
    const identity = actual.annotationExportIdentity(model);
    const items: AnnotationDeliveryItem[] = model.content.notes.flatMap(note => [
      { markId: note.id, kind: 'text' as const, rev: note.rev }, { markId: note.id, kind: 'image' as const, rev: note.rev }]);
    model.content.drawings.forEach(drawing => items.push({ markId: drawing.id, kind: 'image', rev: drawing.rev }));
    const value: AnnotationExport = { ...identity, png: new Blob(['fake png'], { type: 'image/png' }), text: `revision ${identity.revision}`,
      metadata: model.source.metadata, capturedAt: '2026-10-24T00:00:00.000Z', fileName: null, notes: [], drawings: [], cards: [], description: null,
      view: options.view, items, width: 1, height: 1, pixels: 1, bytes: 9 };
    return { ok: true as const, value };
  }) };
});
const exporter = vi.mocked(exportAnnotation);

const controllers: AnnotationSessionController[] = [];
afterEach(async () => {
  await Promise.all(controllers.splice(0).map(controller => controller.destroy()));
  document.body.replaceChildren(); vi.clearAllMocks();
});
const VIEW: ViewWindow = { x: 0, y: 100, width: 800, height: 600 };
// The note's anchor is measured at (40, 40) in the viewport: document (40, 140), exactly where the note was placed.
const measurement = (): Measurement => ({ gen: 1, layoutEpoch: 0, view: VIEW, fresh: true,
  anchors: new Map([['anc-note', { rect: { x: 40, y: 40, width: 10, height: 10 }, status: 'placed' as const, reason: null }]]) });
const metadata = (documentId = 'doc-1'): CaptureMetadata => ({ sourceId: `src-${documentId}`, documentId, documentName: 'a.html', documentVersion: null });
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (cause: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const flush = async (): Promise<void> => { for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
/** Pointer events for the stage, as jsdom needs them: PointerEvent is missing, and pointer capture is stubbed. */
function pointer(target: Element, type: string, x: number, y: number): void {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  target.dispatchEvent(event);
}
/** Adds a sticky note through the editor, as a person does: select Sticky note, press the stage, write the text, press Done. */
async function addNoteThroughEditor(controller: AnnotationSessionController, text: string, locate: () => Promise<LocateResult>): Promise<void> {
  const root = controller.element!;
  controller.startNotePlacement();
  const stage = root.querySelector<HTMLElement>('.ae-stage')!;
  stage.setPointerCapture = () => undefined; stage.hasPointerCapture = () => false; stage.releasePointerCapture = () => undefined;
  pointer(stage, 'pointerdown', 40, 40);
  await flush();
  const textarea = root.querySelector<HTMLTextAreaElement>('.ae-editor textarea')!;
  textarea.value = text; textarea.dispatchEvent(new Event('input', { bubbles: true }));
  Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(b => b.getAttribute('aria-label') === 'Done')!.click();
  void locate;
}
function mountSession(options: Partial<Parameters<typeof createAnnotationSessionController>[1]> = {}) {
  const container = document.createElement('div'); document.body.append(container);
  const locate = vi.fn(async (): Promise<LocateResult> => ({ ok: true, view: VIEW,
    place: { gen: 1, layoutEpoch: 0, anchorId: 'anc-note', rect: { x: 40, y: 140, width: 10, height: 10 } } }));
  const capture = vi.fn(async (identity: AnnotationSessionIdentity, signal: AbortSignal): Promise<AnnotationFrameLease> => {
    void signal;
    return { identity, frame: { image: new Blob(['x']), effectiveRect: { x: 0, y: 0, width: 800, height: 600 }, logicalSize: { width: 800, height: 600 },
      pixelSize: { width: 800, height: 600 }, dpr: 1, capturedAt: '2026-10-24T00:00:00.000Z' }, view: VIEW, measurement: measurement(),
      requested: { x: 0, y: 0, width: 800, height: 600 }, release: vi.fn() };
  });
  const append = vi.fn(async (input: AnnotationAppendInput) => ({ acknowledged: true as const, identity: input.identity }));
  const controller = createAnnotationSessionController(container, { capture, append, locate, ...options });
  controllers.push(controller);
  controller.commitReplacement(controller.prepare(metadata(), 'context-1'));
  controller.observe(VIEW, measurement());
  return { controller, capture, append, locate, container };
}

describe('feedback session: identity, per-item delivery and ownership', () => {
  it('a placed note is kept after Add to chat, and the session stays dirty because nothing was discarded', async () => {
    const { controller, append } = mountSession();
    await addNoteThroughEditor(controller, 'kept', async () => ({ ok: true, view: VIEW, place: { gen: 1, layoutEpoch: 0, anchorId: 'a', rect: { x: 40, y: 140, width: 10, height: 10 } } }));
    await flush();
    expect(controller.snapshot()!.model.content.notes).toHaveLength(1);
    const result = await controller.transfer().result;
    expect(result.status).toBe('acknowledged');
    expect(append).toHaveBeenCalledTimes(1);
    const after = controller.snapshot()!;
    expect(after.model.content.notes.map(note => note.text)).toEqual(['kept']);
    expect(after.dirty).toBe(true);
  });
  it('an acknowledged item is marked delivered at its revision, and an edit made after the capture is not marked delivered', async () => {
    const gate = deferred<{ acknowledged: true; identity: AnnotationSessionIdentity }>();
    let sentIdentity: AnnotationSessionIdentity | null = null;
    const { controller } = mountSession({ append: vi.fn(async (input: AnnotationAppendInput) => { sentIdentity = input.identity; return gate.promise; }) });
    await addNoteThroughEditor(controller, 'first', async () => ({ ok: true, view: VIEW, place: { gen: 1, layoutEpoch: 0, anchorId: 'a', rect: { x: 40, y: 140, width: 10, height: 10 } } }));
    await flush();
    const noteRev = controller.snapshot()!.model.content.notes[0].rev;
    const transfer = controller.transfer();
    await flush();
    expect(sentIdentity).not.toBeNull();
    // The person edits the note while the Host is still deciding on the payload that was sent.
    const root = controller.element!;
    root.querySelector<HTMLButtonElement>('.ae-note-body')!.click();
    await flush();
    const textarea = root.querySelector<HTMLTextAreaElement>('.ae-editor textarea')!;
    textarea.value = 'second'; textarea.dispatchEvent(new Event('input', { bubbles: true }));
    Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(b => b.getAttribute('aria-label') === 'Done')!.click();
    await flush();
    // The Host acknowledges the earlier payload, by its own identity.
    gate.resolve({ acknowledged: true, identity: sentIdentity! });
    await transfer.result;
    await flush();
    expect(controller.snapshot()!.delivery.get('n1')).toEqual({ image: noteRev, text: noteRev });
    expect(controller.snapshot()!.model.content.notes[0].rev).not.toBe(noteRev);
    expect(controller.snapshot()!.model.content.notes[0].text).toBe('second');
  });
  it('the same coverage at the same revisions is not appended again, although the Host is asked for a fresh frame', async () => {
    const { controller, capture, append } = mountSession();
    await addNoteThroughEditor(controller, 'once', async () => ({ ok: true, view: VIEW, place: { gen: 1, layoutEpoch: 0, anchorId: 'a', rect: { x: 40, y: 140, width: 10, height: 10 } } }));
    await flush();
    await controller.transfer().result;
    expect(append).toHaveBeenCalledTimes(1);
    // The payload is identical in view, items and exclusions: the chat already holds it, so nothing is appended again.
    expect((await controller.transfer().result).status).toBe('acknowledged');
    expect(capture).toHaveBeenCalledTimes(2);
    expect(append).toHaveBeenCalledTimes(1);
  });
  it('the same model read from another view is a new payload and is appended: an earlier ACK never covers it', async () => {
    const { controller, capture, append } = mountSession();
    await addNoteThroughEditor(controller, 'view A', async () => ({ ok: true, view: VIEW, place: { gen: 1, layoutEpoch: 0, anchorId: 'a', rect: { x: 40, y: 140, width: 10, height: 10 } } }));
    await flush();
    await controller.transfer().result;
    // The person scrolled: the same MODEL revision is read from another window. Its coverage can differ, so it is delivered.
    const otherView: ViewWindow = { x: 0, y: 300, width: 800, height: 600 };
    capture.mockImplementationOnce(async (identity: AnnotationSessionIdentity, signal: AbortSignal) => {
      void signal;
      return { identity, frame: { image: new Blob(['x']), effectiveRect: { x: 0, y: 300, width: 800, height: 600 }, logicalSize: { width: 800, height: 600 },
        pixelSize: { width: 800, height: 600 }, dpr: 1, capturedAt: '2026-10-24T00:00:01.000Z' }, view: otherView,
        measurement: { ...measurement(), view: otherView }, requested: { x: 0, y: 300, width: 800, height: 600 }, release: vi.fn() };
    });
    expect((await controller.transfer().result).status).toBe('acknowledged');
    expect(append).toHaveBeenCalledTimes(2);
    expect(append.mock.calls[1][0].attachment?.view).toEqual(otherView);
  });
  it('a late ACK for a request the session already settled marks nothing again', async () => {
    const { controller, append } = mountSession();
    await addNoteThroughEditor(controller, 'settled', async () => ({ ok: true, view: VIEW, place: { gen: 1, layoutEpoch: 0, anchorId: 'a', rect: { x: 40, y: 140, width: 10, height: 10 } } }));
    await flush();
    await controller.transfer().result;
    const acknowledged = append.mock.results[0] && (await append.mock.results[0].value).identity;
    const before = controller.snapshot()!.delivery;
    expect(controller.acknowledge(acknowledged)).toBe(false);
    expect(controller.snapshot()!.delivery).toEqual(before);
  });
  it('the exporter receives the frozen view and measurement from the lease of this transfer', async () => {
    const { controller } = mountSession();
    await addNoteThroughEditor(controller, 'frozen view', async () => ({ ok: true, view: VIEW, place: { gen: 1, layoutEpoch: 0, anchorId: 'a', rect: { x: 40, y: 140, width: 10, height: 10 } } }));
    await flush();
    await controller.transfer().result;
    expect(exporter).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ view: VIEW, measurement: measurement() }));
  });
  it('a retry of an unresolved append keeps its identity and captures nothing new', async () => {
    // The first append is refused without an ACK, so the Host holds it as unresolved and the next transfer must retry it.
    let unresolved = false;
    const appendSpy = vi.fn(async () => { unresolved = true; return false as const; });
    const { controller, capture } = mountSession({ awaitingAppend: () => unresolved, append: appendSpy });
    await addNoteThroughEditor(controller, 'retry', async () => ({ ok: true, view: VIEW, place: { gen: 1, layoutEpoch: 0, anchorId: 'a', rect: { x: 40, y: 140, width: 10, height: 10 } } }));
    await flush();
    const first = await controller.transfer().result;
    expect(first.status).toBe('unacknowledged');
    expect(capture).toHaveBeenCalledTimes(1);
    await controller.transfer().result;
    expect(capture).toHaveBeenCalledTimes(1);
    expect(appendSpy).toHaveBeenCalledTimes(2);
  });
  it('replacement drops the session, its marks and drafts, only when the caller has decided', async () => {
    const { controller } = mountSession();
    await addNoteThroughEditor(controller, 'gone', async () => ({ ok: true, view: VIEW, place: { gen: 1, layoutEpoch: 0, anchorId: 'a', rect: { x: 40, y: 140, width: 10, height: 10 } } }));
    await flush();
    expect(controller.snapshot()!.dirty).toBe(true);
    controller.discard();
    expect(controller.snapshot()).toBeNull();
  });
  it('an ACK for another session identity is refused and marks nothing', async () => {
    const { controller } = mountSession();
    const stranger = { ...controller.snapshot()?.identity ?? { contextId: 'x', sessionId: 'y', sourceId: 'z', revision: 0, modelRevision: 'none' }, sessionId: 'other' };
    expect(controller.acknowledge(stranger as AnnotationSessionIdentity)).toBe(false);
  });
  it('the export identity names a model revision, not the session, so a later model has a new one', async () => {
    const { controller } = mountSession();
    const before = annotationExportIdentity(controller.snapshot()!.model).revision;
    await addNoteThroughEditor(controller, 'new', async () => ({ ok: true, view: VIEW, place: { gen: 1, layoutEpoch: 0, anchorId: 'a', rect: { x: 40, y: 140, width: 10, height: 10 } } }));
    await flush();
    expect(annotationExportIdentity(controller.snapshot()!.model).revision).not.toBe(before);
  });
  it('releases every lease exactly once: on success, on an export failure, on a foreign identity, and on a late lease after cancel or destroy', async () => {
    const { controller, capture } = mountSession();
    const releases: ReturnType<typeof vi.fn>[] = [];
    const lease = (identity: AnnotationSessionIdentity) => { const release = vi.fn(); releases.push(release); return { identity, frame: { image: new Blob(['x']), effectiveRect: { x: 0, y: 100, width: 800, height: 600 }, logicalSize: { width: 800, height: 600 }, pixelSize: { width: 800, height: 600 }, dpr: 1, capturedAt: '2026-10-24T00:00:00.000Z' }, view: VIEW, measurement: measurement(), requested: { x: 0, y: 100, width: 800, height: 600 }, release }; };
    await addNoteThroughEditor(controller, 'release', async () => ({ ok: true, view: VIEW, place: { gen: 1, layoutEpoch: 0, anchorId: 'anc-note', rect: { x: 40, y: 140, width: 10, height: 10 } } }));
    await flush();
    capture.mockImplementationOnce(async (identity: AnnotationSessionIdentity) => lease(identity));
    await controller.transfer().result;
    expect(releases[0]).toHaveBeenCalledTimes(1);
    // An export failure still releases the lease, and the marks stay.
    vi.mocked(exportAnnotation).mockResolvedValueOnce({ ok: false, error: { sourceId: 's', revision: 'r', code: 'ENCODE_FAILED', message: 'x', recoverable: true } } as never);
    capture.mockImplementationOnce(async (identity: AnnotationSessionIdentity) => lease(identity));
    expect((await controller.transfer().result).status).toBe('export-failed');
    expect(releases[1]).toHaveBeenCalledTimes(1);
    // A lease for another identity is released once and never exported.
    capture.mockImplementationOnce(async (identity: AnnotationSessionIdentity) => ({ ...lease(identity), identity: { ...identity, sessionId: 'foreign' } }));
    const exporterCalls = vi.mocked(exportAnnotation).mock.calls.length;
    expect((await controller.transfer().result).status).toBe('stale');
    expect(releases[2]).toHaveBeenCalledTimes(1);
    expect(vi.mocked(exportAnnotation).mock.calls.length).toBe(exporterCalls);
    // A late lease after the transfer was cancelled is released once, with no export.
    const late = deferred<AnnotationFrameLease>();
    capture.mockImplementationOnce(() => late.promise);
    const cancelled = controller.transfer();
    // The capture must be requested before the cancel, or its queued implementation would leak into a later test.
    await flush();
    cancelled.cancel();
    late.resolve(lease(controller.snapshot()!.identity));
    await cancelled.settled;
    expect(releases[3]).toHaveBeenCalledTimes(1);
    expect(vi.mocked(exportAnnotation).mock.calls.length).toBe(exporterCalls);
  });
  it('a raw note draft written while the export is pending stops the append, and so does losing the transfer capability', async () => {
    const { controller, capture, append } = mountSession();
    await addNoteThroughEditor(controller, 'pending', async () => ({ ok: true, view: VIEW, place: { gen: 1, layoutEpoch: 0, anchorId: 'anc-note', rect: { x: 40, y: 140, width: 10, height: 10 } } }));
    await flush();
    const gate = deferred<{ ok: true; value: AnnotationExport }>();
    vi.mocked(exportAnnotation).mockImplementationOnce(async () => gate.promise as never);
    const run = controller.transfer();
    await flush();
    expect(capture).toHaveBeenCalled();
    // A new raw keystroke while the exporter works: the attachment no longer describes what the editor holds.
    const root = controller.element!;
    controller.startNotePlacement();
    const textarea = root.querySelector<HTMLTextAreaElement>('.ae-editor textarea');
    if (textarea) { textarea.value = 'typing'; textarea.dispatchEvent(new Event('input', { bubbles: true })); }
    gate.resolve({ ok: true, value: { sourceId: 's', revision: 'r', items: [], drawings: [], notes: [], description: null } as unknown as AnnotationExport });
    expect((await run.result).status).toBe('stale');
    expect(append).not.toHaveBeenCalled();
    // Losing the capability during the export is the same: no append.
    const gate2 = deferred<{ ok: true; value: AnnotationExport }>();
    vi.mocked(exportAnnotation).mockImplementationOnce(async () => gate2.promise as never);
    const second = controller.transfer();
    await flush();
    controller.setTransferAvailability('no append here');
    gate2.resolve({ ok: true, value: { sourceId: 's', revision: 'r', items: [], drawings: [], notes: [], description: null } as unknown as AnnotationExport });
    expect((await second.result).status).toBe('stale');
    expect(append).not.toHaveBeenCalled();
  });
  it('a duplicate click shares one live operation: one capture and one append', async () => {
    const { controller, capture, append } = mountSession();
    await addNoteThroughEditor(controller, 'double', async () => ({ ok: true, view: VIEW, place: { gen: 1, layoutEpoch: 0, anchorId: 'anc-note', rect: { x: 40, y: 140, width: 10, height: 10 } } }));
    await flush();
    const first = controller.transfer();
    const second = controller.transfer();
    expect(second).toBe(first);
    await first.result;
    expect(capture).toHaveBeenCalledTimes(1);
    expect(append).toHaveBeenCalledTimes(1);
  });
  it('an ACK that does not echo this request is not Added: the transfer is unacknowledged and nothing is marked', async () => {
    const append = vi.fn(async (input: AnnotationAppendInput) => ({ acknowledged: true as const, identity: { ...input.identity, payload: 'someone-else' } }));
    const { controller } = mountSession({ append });
    await addNoteThroughEditor(controller, 'mismatch', async () => ({ ok: true, view: VIEW, place: { gen: 1, layoutEpoch: 0, anchorId: 'anc-note', rect: { x: 40, y: 140, width: 10, height: 10 } } }));
    await flush();
    expect((await controller.transfer().result).status).toBe('unacknowledged');
    expect(controller.snapshot()!.delivery.size).toBe(0);
  });
  it('a refused append with no unresolved Host delivery is not Added, and its retry captures and appends again', async () => {
    let refuse = true;
    const append = vi.fn(async (input: AnnotationAppendInput) => {
      if (refuse) throw new Error('refused');
      return { acknowledged: true as const, identity: input.identity };
    });
    const { controller, capture } = mountSession({ append, awaitingAppend: () => false });
    await addNoteThroughEditor(controller, 'refused', async () => ({ ok: true, view: VIEW, place: { gen: 1, layoutEpoch: 0, anchorId: 'anc-note', rect: { x: 40, y: 140, width: 10, height: 10 } } }));
    await flush();
    expect((await controller.transfer().result).status).toBe('append-failed');
    expect(controller.snapshot()!.model.content.notes).toHaveLength(1);
    refuse = false;
    expect((await controller.transfer().result).status).toBe('acknowledged');
    expect(capture).toHaveBeenCalledTimes(2);
  });
  it('a capture refused for its box keeps every mark and a retry captures again', async () => {
    const { controller, capture, append } = mountSession();
    await addNoteThroughEditor(controller, 'box', async () => ({ ok: true, view: VIEW, place: { gen: 1, layoutEpoch: 0, anchorId: 'anc-note', rect: { x: 40, y: 140, width: 10, height: 10 } } }));
    await flush();
    vi.mocked(exportAnnotation).mockResolvedValueOnce({ ok: false, error: { sourceId: 's', revision: 'r', code: 'CAPTURE_AREA', message: 'box', recoverable: true } } as never);
    expect((await controller.transfer().result).status).toBe('export-failed');
    expect(controller.snapshot()!.model.content.notes).toHaveLength(1);
    expect(append).not.toHaveBeenCalled();
    expect((await controller.transfer().result).status).toBe('acknowledged');
    expect(capture).toHaveBeenCalledTimes(2);
  });
  it('a capture failure clears the busy state at once, so a retry can start', async () => {
    const { controller, capture, append } = mountSession();
    await addNoteThroughEditor(controller, 'failure', async () => ({ ok: true, view: VIEW, place: { gen: 1, layoutEpoch: 0, anchorId: 'anc-note', rect: { x: 40, y: 140, width: 10, height: 10 } } }));
    await flush();
    capture.mockRejectedValueOnce(new Error('capture refused'));
    expect((await controller.transfer().result).status).toBe('capture-failed');
    expect(controller.snapshot()!.busy).toBe(false);
    expect((await controller.transfer().result).status).toBe('acknowledged');
    expect(append).toHaveBeenCalledTimes(1);
  });
  it('cancelling during the capture releases the busy state at once; cancelling during an append waits for it to drain', async () => {
    const { controller, capture, append } = mountSession();
    await addNoteThroughEditor(controller, 'cancel', async () => ({ ok: true, view: VIEW, place: { gen: 1, layoutEpoch: 0, anchorId: 'anc-note', rect: { x: 40, y: 140, width: 10, height: 10 } } }));
    await flush();
    const pendingCapture = deferred<AnnotationFrameLease>();
    capture.mockImplementationOnce(() => pendingCapture.promise);
    const captured = controller.transfer();
    expect(controller.snapshot()!.busy).toBe(true);
    // Let the capture request start, so the cancel lands while that request is in flight.
    await flush();
    expect(capture).toHaveBeenCalledTimes(1);
    captured.cancel();
    expect(controller.snapshot()!.busy).toBe(false);
    expect((await captured.result).status).toBe('cancelled');
    // The Host's capture settles late (here as a refusal): the cancelled operation drains, so destroy() can resolve.
    pendingCapture.reject(new Error('late capture refusal'));
    await captured.settled;
    const drain = deferred<AnnotationAppendAck>();
    append.mockImplementationOnce(() => drain.promise as never);
    const appending = controller.transfer();
    await flush();
    appending.cancel();
    expect(controller.snapshot()!.busy).toBe(true);
    drain.resolve({ acknowledged: true as const, identity: (append.mock.calls[0] as unknown as [AnnotationAppendInput])[0].identity });
    await appending.settled;
    expect(controller.snapshot()!.busy).toBe(false);
  });
  it('an append needs a capture hook: the session refuses to be built without one', () => {
    const container = document.createElement('div');
    expect(() => createAnnotationSessionController(container, { append: async () => false })).toThrow('ANNOTATION_CAPTURE_REQUIRED');
  });

  it('a new session does not inherit an older append that is still draining: its late ACK marks nothing in the new session', async () => {
    const { controller, append } = mountSession();
    const drain = deferred<AnnotationAppendAck>();
    append.mockImplementationOnce(() => drain.promise as never);
    await addNoteThroughEditor(controller, 'old session', async () => ({ ok: true, view: VIEW, place: { gen: 1, layoutEpoch: 0, anchorId: 'anc-note', rect: { x: 40, y: 140, width: 10, height: 10 } } }));
    await flush();
    const draining = controller.transfer();
    await flush();
    expect(append).toHaveBeenCalledTimes(1);
    // Replacing the session retires the old one: its operation is cancelled and drains on its own.
    controller.commitReplacement(controller.prepare({ sourceId: 'doc-next', documentId: 'fixture-next', documentName: 'next.html', documentVersion: null, logicalSize: { width: 800, height: 600 }, viewportOrigin: { x: 0, y: 0 } } as never, 'context-1'));
    expect(controller.snapshot()!.delivery.size).toBe(0);
    drain.resolve({ acknowledged: true, identity: (append.mock.calls[0] as unknown as [AnnotationAppendInput])[0].identity });
    await draining.settled;
    expect(controller.snapshot()!.delivery.size).toBe(0);
  });
});

describe('read-only composition: same capture and export, no delivery, one busy lock', () => {
  const frameLease = (identity: AnnotationSessionIdentity, release = vi.fn()): AnnotationFrameLease => ({ identity,
    frame: { image: new Blob(['x']), effectiveRect: { x: 0, y: 0, width: 800, height: 600 }, logicalSize: { width: 800, height: 600 },
      pixelSize: { width: 800, height: 600 }, dpr: 1, capturedAt: '2026-10-24T00:00:00.000Z' },
    view: VIEW, measurement: measurement(), requested: { x: 0, y: 0, width: 800, height: 600 }, release });
  const askFor = (controller: AnnotationSessionController, documentId = 'doc-1') =>
    ({ documentId, modelRevision: controller.snapshot()!.identity.modelRevision });
  const addNote = async (controller: AnnotationSessionController, text: string): Promise<void> =>
    addNoteThroughEditor(controller, text, async () => ({ ok: true, view: VIEW, place: { gen: 1, layoutEpoch: 0, anchorId: 'a', rect: { x: 40, y: 140, width: 10, height: 10 } } }));
  /** Everything a composition must leave alone: the model object, revisions, delivery and dirty records, drafts, history and the tool. */
  function observable(controller: AnnotationSessionController) {
    const snap = controller.snapshot()!;
    return { model: snap.model, identity: snap.identity, delivery: [...snap.delivery], dirty: snap.dirty, canExport: snap.canExport,
      noteDraft: snap.noteDraft, descriptionDraft: snap.descriptionDraft, past: snap.model.past.length, future: snap.model.future.length,
      tool: controller.element!.dataset.tool };
  }
  /** A person edits the existing note's text through the editor, as in the transfer tests. This changes the model. */
  async function editNoteBody(controller: AnnotationSessionController, text: string): Promise<void> {
    const root = controller.element!;
    root.querySelector<HTMLButtonElement>('.ae-note-body')!.click();
    await flush();
    const textarea = root.querySelector<HTMLTextAreaElement>('.ae-editor textarea')!;
    textarea.value = text; textarea.dispatchEvent(new Event('input', { bubbles: true }));
    Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(b => b.getAttribute('aria-label') === 'Done')!.click();
    await flush();
  }

  it('returns the real export of the current revision and changes nothing, even when append is available', async () => {
    const { controller, capture, append } = mountSession();
    await addNote(controller, 'compose me'); await flush();
    const before = observable(controller), identity = controller.snapshot()!.identity;
    const result = await controller.composeFeedback(askFor(controller)).result;
    if (result.status !== 'composed') throw new Error(`expected a composed export, got ${result.status}`);
    expect(result.identity).toEqual(identity);
    expect(result.export.png).toBeInstanceOf(Blob);
    expect(result.export.text).toBe(`revision ${identity.modelRevision}`);
    // The export names the same revision and source as the identity the caller will compare.
    expect(result.export.revision).toBe(identity.modelRevision);
    expect(result.export.sourceId).toBe(identity.sourceId);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(append).not.toHaveBeenCalled();
    const after = observable(controller);
    expect(after).toEqual(before);
    expect(after.model).toBe(before.model);
    expect(after.dirty).toBe(true);
  });
  it('composes with no append capability, while the transfer stays unavailable', async () => {
    const { controller, capture } = mountSession({ append: undefined });
    await addNote(controller, 'no composer'); await flush();
    expect(controller.snapshot()!.canExport).toBe(false);
    expect((await controller.transfer().result).status).toBe('not-exportable');
    const before = observable(controller);
    expect((await controller.composeFeedback(askFor(controller)).result).status).toBe('composed');
    expect(capture).toHaveBeenCalledTimes(1);
    expect(observable(controller)).toEqual(before);
  });
  it('without a capture hook it fails explicitly and keeps every mark', async () => {
    const { controller } = mountSession({ capture: undefined, append: undefined });
    await addNote(controller, 'keep'); await flush();
    const before = observable(controller);
    expect(await controller.composeFeedback(askFor(controller)).result).toEqual({ status: 'capture-unavailable', identity: before.identity });
    expect(observable(controller)).toEqual(before);
    expect(controller.snapshot()!.model.content.notes).toHaveLength(1);
  });
  it('refuses another document or an older revision before any capture, and composes the current one', async () => {
    const { controller, capture } = mountSession();
    await addNote(controller, 'first'); await flush();
    const older = controller.snapshot()!.identity.modelRevision;
    await editNoteBody(controller, 'second');
    expect(controller.snapshot()!.identity.modelRevision).not.toBe(older);
    const before = observable(controller);
    expect((await controller.composeFeedback({ documentId: 'doc-1', modelRevision: older }).result).status).toBe('stale');
    expect((await controller.composeFeedback(askFor(controller, 'doc-other')).result).status).toBe('source-mismatch');
    expect(capture).not.toHaveBeenCalled();
    expect(observable(controller)).toEqual(before);
    expect((await controller.composeFeedback(askFor(controller)).result).status).toBe('composed');
  });
  it('reports a capture or export failure explicitly, keeps every mark, releases the lease, and a retry composes', async () => {
    const { controller, capture, append } = mountSession();
    await addNote(controller, 'kept'); await flush();
    const release = vi.fn();
    capture.mockImplementationOnce(async (identity: AnnotationSessionIdentity) => frameLease(identity, release));
    vi.mocked(exportAnnotation).mockResolvedValueOnce({ ok: false, error: { sourceId: 's', revision: 'r', code: 'ENCODE_FAILED', message: 'x', recoverable: true } } as never);
    const before = observable(controller);
    expect(await controller.composeFeedback(askFor(controller)).result).toMatchObject({ status: 'export-failed', error: { code: 'ENCODE_FAILED' } });
    expect(release).toHaveBeenCalledTimes(1);
    expect(observable(controller)).toEqual(before);
    capture.mockRejectedValueOnce(new Error('capture refused'));
    expect(await controller.composeFeedback(askFor(controller)).result).toMatchObject({ status: 'capture-failed' });
    expect(controller.snapshot()!.busy).toBe(false);
    expect(observable(controller)).toEqual(before);
    expect(controller.snapshot()!.model.content.notes).toHaveLength(1);
    expect(controller.snapshot()!.delivery.size).toBe(0);
    expect((await controller.composeFeedback(askFor(controller)).result).status).toBe('composed');
    expect(append).not.toHaveBeenCalled();
  });
  it('a timeout that is not a positive number is refused as a programming error before anything is captured', async () => {
    const { controller, capture } = mountSession();
    await addNote(controller, 'timeout'); await flush();
    expect(() => controller.composeFeedback({ ...askFor(controller), timeoutMs: 0 })).toThrow('ANNOTATION_COMPOSE_TIMEOUT_INVALID');
    expect(() => controller.composeFeedback({ ...askFor(controller), timeoutMs: Number.NaN })).toThrow('ANNOTATION_COMPOSE_TIMEOUT_INVALID');
    expect(capture).not.toHaveBeenCalled();
  });
  it('an exporter that throws ends as failed, releases the lease once, clears the lock, and a retry composes', async () => {
    const { controller, capture } = mountSession();
    await addNote(controller, 'throws'); await flush();
    const release = vi.fn();
    capture.mockImplementationOnce(async (identity: AnnotationSessionIdentity) => frameLease(identity, release));
    vi.mocked(exportAnnotation).mockRejectedValueOnce(new Error('exporter broke'));
    expect(await controller.composeFeedback(askFor(controller)).result).toMatchObject({ status: 'failed', error: expect.any(Error) });
    expect(release).toHaveBeenCalledTimes(1);
    expect(controller.snapshot()!.busy).toBe(false);
    expect((await controller.composeFeedback(askFor(controller)).result).status).toBe('composed');
  });
  it('ends at its timeout, aborts the capture, frees the lock at once, and releases a late lease without export', async () => {
    const { controller, capture } = mountSession();
    await addNote(controller, 'slow'); await flush();
    // An object keeps the values the capture writes, so TypeScript does not narrow them to null.
    const seen: { signal?: AbortSignal; identity?: AnnotationSessionIdentity } = {};
    const late = deferred<AnnotationFrameLease>(), release = vi.fn();
    capture.mockImplementationOnce((identity: AnnotationSessionIdentity, signal: AbortSignal) => { seen.identity = identity; seen.signal = signal; return late.promise; });
    const exportsBefore = exporter.mock.calls.length, before = observable(controller);
    const composition = controller.composeFeedback({ ...askFor(controller), timeoutMs: 5 });
    expect(await composition.result).toMatchObject({ status: 'timeout' });
    expect(seen.signal!.aborted).toBe(true);
    expect(controller.snapshot()!.busy).toBe(false);
    expect(observable(controller)).toEqual(before);
    late.resolve(frameLease(seen.identity!, release));
    await composition.settled;
    expect(release).toHaveBeenCalledTimes(1);
    expect(exporter.mock.calls.length).toBe(exportsBefore);
    expect((await controller.composeFeedback(askFor(controller)).result).status).toBe('composed');
  });
  it('an open composition ends as cancelled when the session is destroyed, and its lease is still released once', async () => {
    const { controller, capture } = mountSession();
    await addNote(controller, 'destroyed'); await flush();
    const seen: { identity?: AnnotationSessionIdentity } = {};
    const pending = deferred<AnnotationFrameLease>(), release = vi.fn();
    capture.mockImplementationOnce((identity: AnnotationSessionIdentity) => { seen.identity = identity; return pending.promise; });
    const composition = controller.composeFeedback(askFor(controller));
    await flush();
    const destroying = controller.destroy();
    expect(await composition.result).toMatchObject({ status: 'cancelled' });
    pending.resolve(frameLease(seen.identity!, release));
    await destroying;
    await composition.settled;
    expect(release).toHaveBeenCalledTimes(1);
  });
  // `keepsState`: the change moves no model, draft or delivery record, so the session must read exactly as before the request.
  it.each<[string, (controller: AnnotationSessionController) => void | Promise<void>, boolean]>([
    ['the model is edited', controller => editNoteBody(controller, 'edited while captured'), false],
    ['the window scrolls', controller => controller.observe({ ...VIEW, y: 300 }, { ...measurement(), view: { ...VIEW, y: 300 } }), true],
    ['the layout changes', controller => controller.observe(VIEW, { ...measurement(), layoutEpoch: 1 }), true],
    ['the document is replaced', controller => { controller.commitReplacement(controller.prepare(metadata('doc-2'), 'context-1')); }, false],
  ])('a composition is stale when %s while its capture is pending, and its lease is released once without export', async (_change, change, keepsState) => {
    const { controller, capture } = mountSession();
    await addNote(controller, 'pending'); await flush();
    const seen: { identity?: AnnotationSessionIdentity } = {};
    const pending = deferred<AnnotationFrameLease>(), release = vi.fn();
    capture.mockImplementationOnce((identity: AnnotationSessionIdentity) => { seen.identity = identity; return pending.promise; });
    const exportsBefore = exporter.mock.calls.length, before = observable(controller);
    const composition = controller.composeFeedback(askFor(controller));
    await flush();
    await change(controller);
    pending.resolve(frameLease(seen.identity!, release));
    expect((await composition.result).status).toBe('stale');
    await composition.settled;
    expect(release).toHaveBeenCalledTimes(1);
    expect(exporter.mock.calls.length).toBe(exportsBefore);
    if (keepsState) expect(observable(controller)).toEqual(before);
  });
  it('a reading that leaves the window and layout where they were does not make the composition stale', async () => {
    const { controller, capture } = mountSession();
    await addNote(controller, 'heartbeat'); await flush();
    const seen: { identity?: AnnotationSessionIdentity } = {};
    const pending = deferred<AnnotationFrameLease>();
    capture.mockImplementationOnce((identity: AnnotationSessionIdentity) => { seen.identity = identity; return pending.promise; });
    const composition = controller.composeFeedback(askFor(controller));
    await flush();
    controller.observe({ ...VIEW }, measurement());
    pending.resolve(frameLease(seen.identity!));
    expect((await composition.result).status).toBe('composed');
  });
  it('a transfer asked while a composition runs is busy, and the composition finishes undamaged', async () => {
    const { controller, capture, append } = mountSession();
    await addNote(controller, 'lock'); await flush();
    const seen: { identity?: AnnotationSessionIdentity } = {};
    const pending = deferred<AnnotationFrameLease>();
    capture.mockImplementationOnce((identity: AnnotationSessionIdentity) => { seen.identity = identity; return pending.promise; });
    const composition = controller.composeFeedback(askFor(controller));
    await flush();
    expect(controller.snapshot()!.busy).toBe(true);
    const refused = controller.transfer();
    expect(await refused.result).toMatchObject({ status: 'busy' });
    expect(append).not.toHaveBeenCalled();
    expect(capture).toHaveBeenCalledTimes(1);
    pending.resolve(frameLease(seen.identity!));
    expect((await composition.result).status).toBe('composed');
    expect(controller.snapshot()!.busy).toBe(false);
    // The lock is released: the transfer can run now, and it is acknowledged.
    expect((await controller.transfer().result).status).toBe('acknowledged');
    expect(append).toHaveBeenCalledTimes(1);
  });
  it('a composition asked while a transfer runs is busy, and the transfer is acknowledged undamaged', async () => {
    const { controller, capture, append } = mountSession();
    await addNote(controller, 'first'); await flush();
    const seen: { identity?: AnnotationSessionIdentity } = {};
    const pending = deferred<AnnotationFrameLease>();
    capture.mockImplementationOnce((identity: AnnotationSessionIdentity) => { seen.identity = identity; return pending.promise; });
    const transfer = controller.transfer();
    await flush();
    const refused = controller.composeFeedback(askFor(controller));
    expect(await refused.result).toMatchObject({ status: 'busy' });
    expect(capture).toHaveBeenCalledTimes(1);
    pending.resolve(frameLease(seen.identity!));
    expect((await transfer.result).status).toBe('acknowledged');
    expect(append).toHaveBeenCalledTimes(1);
    // The lock is released: a composition can run now.
    expect((await controller.composeFeedback(askFor(controller)).result).status).toBe('composed');
  });
  it('a composition between an uncertain append and its retry leaves the retry on the same payload, captures nothing for it', async () => {
    // The first append has no ACK, so the Host holds it as unresolved. The second one is acknowledged.
    let unresolved = false;
    const appendSpy = vi.fn(async (input: AnnotationAppendInput) => {
      if (!unresolved) { unresolved = true; return false as const; }
      unresolved = false;
      return { acknowledged: true as const, identity: input.identity };
    });
    const { controller, capture } = mountSession({ append: appendSpy, awaitingAppend: () => unresolved });
    await addNote(controller, 'uncertain'); await flush();
    expect((await controller.transfer().result).status).toBe('unacknowledged');
    const payload = appendSpy.mock.calls[0][0].identity.payload;
    expect((await controller.composeFeedback(askFor(controller)).result).status).toBe('composed');
    expect(capture).toHaveBeenCalledTimes(2);
    expect((await controller.transfer().result).status).toBe('acknowledged');
    // The retry is the same request: it names the same payload, carries no new attachment, and captures nothing new.
    expect(capture).toHaveBeenCalledTimes(2);
    expect(appendSpy.mock.calls[1][0].identity.payload).toBe(payload);
    expect(appendSpy.mock.calls[1][0].attachment).toBeNull();
    expect(controller.snapshot()!.delivery.get('n1')).toBeDefined();
  });
  it('a draft in progress refuses the composition as not-exportable, and the draft is kept', async () => {
    const { controller, capture } = mountSession();
    await addNote(controller, 'saved'); await flush();
    const root = controller.element!;
    controller.startNotePlacement();
    const stage = root.querySelector<HTMLElement>('.ae-stage')!;
    stage.setPointerCapture = () => undefined; stage.hasPointerCapture = () => false; stage.releasePointerCapture = () => undefined;
    pointer(stage, 'pointerdown', 40, 40);
    await flush();
    const textarea = root.querySelector<HTMLTextAreaElement>('.ae-editor textarea')!;
    textarea.value = 'typing'; textarea.dispatchEvent(new Event('input', { bubbles: true }));
    const before = observable(controller);
    expect((await controller.composeFeedback(askFor(controller)).result).status).toBe('not-exportable');
    expect(capture).not.toHaveBeenCalled();
    expect(controller.snapshot()!.noteDraft).toBe('typing');
    expect(observable(controller)).toEqual(before);
  });
  it('returns the inclusion and exclusion metadata of the exporter unchanged, with each note and drawing numbered and reasoned', async () => {
    const { controller } = mountSession();
    await addNote(controller, 'metadata'); await flush();
    const notes = [{ markId: 'n1', rev: 1, number: 1, text: 'In view', shown: true, exclusion: null },
      { markId: 'n2', rev: 1, number: 2, text: 'Far below the view', shown: false, exclusion: 'offscreen' as const }];
    const drawings = [{ markId: 'd1', rev: 1, shown: false, exclusion: 'partial' as const }];
    exporter.mockImplementationOnce(async (model: AnnotationModel) => ({ ok: true as const, value: { ...annotationExportIdentity(model),
      png: new Blob(['png'], { type: 'image/png' }), text: 'full text with #2 Far below the view', metadata: model.source.metadata,
      capturedAt: '2026-10-24T00:00:00.000Z', fileName: null, notes, drawings, cards: [], description: null, view: VIEW, items: [],
      width: 1, height: 1, pixels: 1, bytes: 3 } as AnnotationExport }));
    const result = await controller.composeFeedback(askFor(controller)).result;
    if (result.status !== 'composed') throw new Error(`expected a composed export, got ${result.status}`);
    expect(result.export.notes).toEqual(notes);
    expect(result.export.drawings).toEqual(drawings);
    expect(result.export.text).toBe('full text with #2 Far below the view');
  });
  it('exports the frozen model with the window and measurement of this capture', async () => {
    const { controller } = mountSession();
    await addNote(controller, 'frozen'); await flush();
    const model = controller.snapshot()!.model;
    await controller.composeFeedback(askFor(controller)).result;
    expect(exporter.mock.calls[0][0]).toBe(model);
    expect(exporter).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ view: VIEW, measurement: measurement() }));
  });
  it('undo and redo states are three distinct revisions, and each composed export names its own', async () => {
    const { controller } = mountSession();
    await addNote(controller, 'undo me'); await flush();
    const root = controller.element!;
    const revisions = [controller.snapshot()!.identity.modelRevision];
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true })); await flush();
    revisions.push(controller.snapshot()!.identity.modelRevision);
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })); await flush();
    revisions.push(controller.snapshot()!.identity.modelRevision);
    expect(new Set(revisions).size).toBe(3);
    const result = await controller.composeFeedback(askFor(controller)).result;
    if (result.status !== 'composed') throw new Error(`expected a composed export, got ${result.status}`);
    expect(result.identity.modelRevision).toBe(revisions[2]);
    expect(result.export.revision).toBe(revisions[2]);
  });
});
