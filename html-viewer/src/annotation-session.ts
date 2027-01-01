import { annotationExportIdentity, exportAnnotation, type AnnotationDeliveryItem, type AnnotationExport, type AnnotationExportError,
  type AnnotationExportOptions } from './annotation-export';
import { createAnnotationModel, type AnnotationModel, type CapturedFrame, type CaptureMetadata, type CaptureSource } from './annotation-model';
import type { Measurement, ViewWindow } from './annotation-placement';
import { mountAnnotationEditor, type AnnotationEditor, type DeliveryRecord, type EditorSnapshot } from './annotation-ui';
import type { AnnotationLocale } from './annotation-copy';
import type { LocateResult } from './annotation-ui';
import type { Point, Rect } from './annotation-geometry';

/**
 * A frame borrowed for one transfer, bound to that transfer's identity, with the document view and the measurement that were
 * frozen with it. The session refuses a lease for any other identity. It releases the lease exactly once.
 */
export interface AnnotationFrameLease { readonly identity: AnnotationSessionIdentity; readonly frame: CapturedFrame;
  readonly view: ViewWindow; readonly measurement: Measurement;
  /** The App-viewport box that was requested from the Host for this frame. The export checks the frame against it. */
  readonly requested: Rect; release(): void }

/**
 * App-local identities. contextId belongs to the caller; sessionId distinguishes recaptures/reloads. `payload` names one Host
 * append request: it is set only on the identity of a request, so an ACK marks exactly the items that request carried.
 */
export interface AnnotationSessionIdentity {
  readonly contextId: string;
  readonly sessionId: string;
  readonly sourceId: string;
  /** Includes raw drafts and in-progress edits, even when the MODEL rejects input. */
  readonly revision: number;
  readonly modelRevision: string;
  readonly payload?: string;
}
export interface AnnotationSessionSnapshot extends EditorSnapshot {
  readonly identity: AnnotationSessionIdentity;
  readonly busy: boolean;
  /** Per-item delivery records, pruned to the current items and retained history. */
  readonly delivery: ReadonlyMap<string, DeliveryRecord>;
}
export interface AnnotationAppendInput {
  readonly identity: AnnotationSessionIdentity;
  readonly snapshot: EditorSnapshot;
  /** PNG and full plain text from exactly snapshot.model. Null only while retrying an unresolved append of this identity. */
  readonly attachment: AnnotationExport | null;
  readonly signal: AbortSignal;
}
/** Return true only after actual Host ACK validation, echoing this request's identity. Void is not ACK. */
export type AnnotationAppendAck = { readonly acknowledged: true; readonly identity: AnnotationSessionIdentity }
  | { readonly acknowledged: false } | false | void;
export interface AnnotationSessionOptions {
  readonly append?: (input: AnnotationAppendInput) => Promise<AnnotationAppendAck>;
  /** Supplies the frame for one transfer. Required when `append` is set; a missing hook is refused at construction. */
  readonly capture?: (identity: AnnotationSessionIdentity, signal: AbortSignal) => Promise<AnnotationFrameLease>;
  /** True while an earlier append of this identity has an unresolved outcome: it retries the same request, with no new capture. */
  readonly awaitingAppend?: (identity: AnnotationSessionIdentity) => boolean;
  /** Null/omitted enables append when supplied; a reason disables the Add to chat control. */
  readonly transferBlockedReason?: string | null;
  readonly exportOptions?: Partial<Pick<AnnotationExportOptions, 'maxBytes' | 'maxPixels' | 'maxDimension'>>;
  /** Language of the editor's own labels and messages. English when omitted. */
  readonly locale?: AnnotationLocale;
  /** Verifies a point and its bounds against the document. Without it, no new mark can be placed; reading still works. */
  readonly locate?: (point: Point, bounds: Rect) => Promise<LocateResult>;
  readonly onChange?: (snapshot: AnnotationSessionSnapshot | null) => void;
}
export type AnnotationTransferResult =
  | { readonly status: 'acknowledged' | 'unacknowledged' | 'stale' | 'cancelled' | 'not-exportable' | 'no-session' | 'busy';
      readonly identity: AnnotationSessionIdentity | null }
  | { readonly status: 'capture-failed'; readonly identity: AnnotationSessionIdentity; readonly error: unknown }
  | { readonly status: 'export-failed'; readonly identity: AnnotationSessionIdentity; readonly error: AnnotationExportError }
  | { readonly status: 'append-failed'; readonly identity: AnnotationSessionIdentity; readonly error: unknown };
export interface AnnotationTransfer {
  /** Cancel resolves result immediately; it does NOT assert that borrowed resources are released. */
  readonly result: Promise<AnnotationTransferResult>;
  /** Resolves only after exporter AND append callback have actually settled, including late responses. */
  readonly settled: Promise<void>;
  cancel(): void;
}
/** Default bound for one composition. It stays under the 20-second view-call deadline, so the caller can still answer. */
export const COMPOSE_TIMEOUT_MS = 15_000;
/** Why a composition ended without an export. Each one leaves marks, drafts, delivery records and history as they were. */
export type AnnotationComposeRefusal = 'no-session' | 'capture-unavailable' | 'busy' | 'not-exportable' | 'source-mismatch' | 'stale'
  | 'timeout' | 'cancelled';
export type AnnotationComposeResult =
  | { readonly status: 'composed'; readonly identity: AnnotationSessionIdentity; readonly export: AnnotationExport }
  | { readonly status: 'capture-failed'; readonly identity: AnnotationSessionIdentity; readonly error: unknown }
  | { readonly status: 'export-failed'; readonly identity: AnnotationSessionIdentity; readonly error: AnnotationExportError }
  | { readonly status: 'failed'; readonly identity: AnnotationSessionIdentity; readonly error: unknown }
  | { readonly status: AnnotationComposeRefusal; readonly identity: AnnotationSessionIdentity | null };
export interface AnnotationComposeRequest {
  /** The document the caller means. Another current document is refused as `source-mismatch`, and nothing is captured. */
  readonly documentId: string;
  /** The `AnnotationSessionIdentity.modelRevision` the caller means. Any other current revision is refused as `stale`. */
  readonly modelRevision: string;
  /** Ends the composition as `timeout` and aborts its capture. Defaults to `COMPOSE_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
}
export interface AnnotationComposition {
  /** Settles once, with the composed export or with the explicit refusal or failure. */
  readonly result: Promise<AnnotationComposeResult>;
  /** Resolves only after the capture and the exporter have settled, including a late lease release. */
  readonly settled: Promise<void>;
  /** Ends the composition as `cancelled` at once. The busy lock clears now; the capture still drains in the background. */
  cancel(): void;
}
export interface RetiredAnnotationSession {
  readonly identity: AnnotationSessionIdentity;
  readonly source: CaptureSource;
  /** Only after this resolves may the caller release the retired borrowed capture. */
  readonly settled: Promise<void>;
}
/** Opaque preparation token. Preparation neither opens a document nor replaces the active editor. */
export interface PreparedAnnotationSession { readonly identity: AnnotationSessionIdentity }
export interface AnnotationSessionController {
  readonly element: HTMLElement | null;
  snapshot(): AnnotationSessionSnapshot | null;
  prepare(metadata: CaptureMetadata, contextId: string): PreparedAnnotationSession;
  cancelPreparation(prepared: PreparedAnnotationSession): void;
  /** Explicit caller confirmation, AFTER successful document open; stale preparations are rejected. */
  commitReplacement(prepared: PreparedAnnotationSession): RetiredAnnotationSession | null;
  /** Hides the floating toolbar without changing the model. */
  setChromeVisible(visible: boolean): void;
  /** Hides or shows the drawn marks only. Their content and placement are unchanged. */
  setMarksVisible(visible: boolean): void;
  /** Moves keyboard focus into the active editor's drawing stage. */
  focusStage(): void;
  /** Enters the editor's note place mode, or places a note at the view centre when activated from the keyboard. */
  startNotePlacement(): void;
  placeNoteAtCenter(): void;
  /** Opens or closes the opinions list in the active editor. */
  toggleOpinions(): void;
  /** Starts an Add to chat transfer with the current work. */
  addToChat(): void;
  /** Flips note visibility in the active editor and returns the new state (or the stored state when no editor is active). */
  toggleMarksVisible(): boolean;
  reflow(): void;
  /** Shows the document window and measurement; marks are placed from them. Null means no reading is available. */
  observe(view: ViewWindow | null, measurement: Measurement | null): void;
  /** Records that a Host ACK delivered the payload of `identity`. Marks only that payload's items, at their payload revisions. */
  acknowledge(identity: AnnotationSessionIdentity): boolean;
  /**
   * Duplicate clicks share one live operation. A cancelled operation is detached at once, so busy clears; its own Host work
   * still settles later, and `settled` resolves only after that work (including a late lease release) has finished.
   * A composition in flight makes this return `busy` at once, and leaves that composition running.
   */
  transfer(): AnnotationTransfer;
  /**
   * Read-only composition of the revision named by `request`: the same capture and exporter as a transfer, and the export is
   * returned. It never appends, acknowledges, marks delivery, resets dirty state, or changes the model, drafts, history or tool.
   * It takes the transfer's busy lock, so the two refuse each other with `busy` and neither damages the other.
   */
  composeFeedback(request: AnnotationComposeRequest): AnnotationComposition;
  /** Caller capability changes preserve the active editor, drafts, history and semantic identity. */
  setTransferAvailability(blockedReason: string | null): void;
  /** Host language changes re-label the active editor in place and apply to later editors. */
  setLocale(locale: AnnotationLocale): void;
  discard(): RetiredAnnotationSession | null;
  /** Sets the active session aside, with its notes, drafts and history, under `key`. Its pending work is cancelled. */
  park(key: string): void;
  /** Brings back the session parked under `key` as the active one. False when none is parked there. */
  unpark(key: string): boolean;
  /** Whether any parked session holds work. `ignore` leaves out sessions that can no longer be opened. */
  parkedDirty(ignore?: (key: string) => boolean): boolean;
  /** The sticky notes of the session parked under `key`. */
  parkedNotes(key: string): number;
  /** Destroys every parked session. */
  discardParked(): void;
  /** Cancels all outstanding operations, destroys owned editors, and drains real work before resolving. */
  destroy(): Promise<void>;
}

interface Session {
  readonly contextId: string;
  readonly sessionId: string;
  readonly editor: AnnotationEditor;
  latest: EditorSnapshot;
  revision: number;
  /** Delivery records per mark id. Each one stores the revision that was delivered, never a session-wide flag. */
  readonly delivery: Map<string, DeliveryRecord>;
  operation: AnnotationTransfer | null;
  /** The read-only composition holding the busy lock, if any. A transfer and a composition never hold it together. */
  composition: LiveComposition | null;
  /** The last document reading (window and layout). `readingSerial` moves each time it changes, so an open composition sees it. */
  reading: string;
  readingSerial: number;
}
/** The internal end of a composition. `end` settles its result once, detaches it, and aborts its capture. */
interface LiveComposition { readonly settled: Promise<void>; end(status: 'cancelled' | 'stale' | 'timeout'): void }
/** The capture and export of one request. Only `ready` may be appended or composed. */
type CapturedExport = { readonly status: 'ready'; readonly attachment: AnnotationExport }
  | { readonly status: 'capture-failed'; readonly error: unknown } | { readonly status: 'export-failed'; readonly error: AnnotationExportError }
  | { readonly status: 'stale' };
/** The part of a transfer or composition that a destroy or a replacement must cancel and drain. */
type Cancellable = Pick<AnnotationTransfer, 'settled' | 'cancel'>;
interface Preparation { readonly model: AnnotationModel; readonly base: Session | null; readonly contextId: string; readonly sessionId: string }
/** One Host append request, from the export that built it until its ACK or a known outcome. Its items are immutable. */
interface Payload { readonly identity: AnnotationSessionIdentity; readonly items: readonly AnnotationDeliveryItem[]; readonly signature: string }
/** Bounded memory: the coverage signatures a Host has acknowledged. Old entries drop out first. */
const ACKED_KEEP = 32;
let nextSession = 1;
const matches = (a: AnnotationSessionIdentity, b: AnnotationSessionIdentity): boolean =>
  a.sessionId === b.sessionId && a.contextId === b.contextId && a.sourceId === b.sourceId
  && a.revision === b.revision && a.modelRevision === b.modelRevision;
/** Same document feedback session, possibly an older revision: the only identity an ACK for a previous payload may match. */
const sameSession = (a: AnnotationSessionIdentity, b: AnnotationSessionIdentity): boolean =>
  a.sessionId === b.sessionId && a.contextId === b.contextId && a.sourceId === b.sourceId;
/**
 * What an attachment would put in the chat: its view, every item at its revision, every mark's shown or excluded state, and the
 * description. Two payloads with the same signature carry the same content, so the second one is not appended again. A mark that
 * became visible, or any edit, changes the signature and is delivered.
 */
const deliverySignature = (attachment: AnnotationExport): string => JSON.stringify([
  [attachment.view.x, attachment.view.y, attachment.view.width, attachment.view.height],
  attachment.items.map(item => [item.markId, item.kind, item.rev]),
  attachment.drawings.map(drawing => [drawing.markId, drawing.rev, drawing.shown, drawing.exclusion]),
  attachment.notes.map(note => [note.markId, note.rev, note.shown, note.exclusion]),
  attachment.description,
]);

/** One busy lock per session: a transfer and a composition both hold it, so neither starts while the other is live. */
const isBusy = (session: Session): boolean => !!session.operation || !!session.composition;
/** What the reading says about the window and layout. Heartbeats leave it unchanged; a scroll or a re-layout changes it. */
const readingKey = (view: ViewWindow | null, measurement: Measurement | null): string => JSON.stringify([view?.x ?? null, view?.y ?? null,
  view?.width ?? null, view?.height ?? null, measurement?.layoutEpoch ?? null]);

/** Uses only the supplied capture and app-owned mount. Never inspects parent DOM, iframe, App state or Host. */
export function createAnnotationSessionController(container: HTMLElement, options: AnnotationSessionOptions): AnnotationSessionController {
  // Append without a capture hook could never produce a frame; refuse it here, not as a late append failure.
  if (options.append && !options.capture) throw new TypeError('ANNOTATION_CAPTURE_REQUIRED');
  let active: Session | null = null, destroyed = false;
  let transferBlockedReason = options.transferBlockedReason?.trim() || null;
  let locale: AnnotationLocale = options.locale ?? 'en';
  let chromeVisible = true, marksVisible = true;
  const preparations = new Map<PreparedAnnotationSession, Preparation>();
  const parked = new Map<string, Session>();
  const dropParked = (): void => { for (const session of parked.values()) session.editor.destroy(); parked.clear(); };
  const outstanding = new Set<Cancellable>();
  // Requests keyed by their payload token: a late ACK names its own request and can never mark another request's items.
  const payloads = new Map<string, Payload>();
  let payloadSerial = 0;
  const ackedSignatures = new Set<string>();
  const identity = (session: Session): AnnotationSessionIdentity => Object.freeze({
    contextId: session.contextId, sessionId: session.sessionId, sourceId: session.latest.model.source.metadata.sourceId,
    revision: session.revision, modelRevision: annotationExportIdentity(session.latest.model).revision,
  });
  function prune(session: Session): void {
    const { model } = session.latest, reachable = new Set<string>();
    const add = (content: { readonly drawings: readonly { readonly id: string }[]; readonly notes: readonly { readonly id: string }[] }): void => {
      content.drawings.forEach(drawing => reachable.add(drawing.id)); content.notes.forEach(note => reachable.add(note.id));
    };
    add(model.content);
    for (const entry of [...model.past, ...model.future]) { add(entry.before); add(entry.after); }
    for (const id of [...session.delivery.keys()]) if (!reachable.has(id)) session.delivery.delete(id);
  }
  function update(session: Session, next: EditorSnapshot): void {
    const prev = session.latest;
    if (prev.model !== next.model || prev.noteDraft !== next.noteDraft || prev.descriptionDraft !== next.descriptionDraft
      || prev.canExport !== next.canExport) session.revision++;
    if (prev.model !== next.model) prune(session);
    session.latest = next;
  }
  function snapshot(): AnnotationSessionSnapshot | null {
    if (!active) return null;
    update(active, active.editor.snapshot());
    return Object.freeze({ ...active.latest, identity: identity(active), busy: isBusy(active),
      // Any content or draft is dirty, and an ACK never changes that: confirmation before replacement still names it.
      canExport: active.latest.canExport && !isBusy(active) && !!options.append && !transferBlockedReason,
      delivery: new Map(active.delivery) });
  }
  // Observers are notifications, not part of an editor mutation/ACK transaction.
  function notify(): void {
    active?.editor.setTransferState({ busy: isBusy(active), blockedReason: transferBlockedReason });
    const current = snapshot();
    // A failed Host dirty notifier cannot undo local edits or interrupt resource draining.
    try { options.onChange?.(current); } catch { /* Caller owns notification retry/reporting. */ }
  }
  function ensureAlive(): void { if (destroyed) throw new Error('ANNOTATION_SESSION_DESTROYED'); }
  // `endAs` is the status an open composition settles with: a replaced or discarded document is stale, a destroyed session is cancelled.
  function retire(endAs: 'stale' | 'cancelled'): RetiredAnnotationSession | null {
    if (!active) return null;
    const old = active; snapshot(); active = null;
    // Read the operations before cancelling them: a cancelled capture-phase operation is detached from the session.
    const pending = old.operation, composing = old.composition;
    pending?.cancel(); composing?.end(endAs); old.editor.destroy();
    payloads.clear(); ackedSignatures.clear();
    return Object.freeze({ identity: identity(old), source: old.latest.model.source,
      settled: Promise.all([pending?.settled, composing?.settled]).then(() => undefined) });
  }
  /** Records one verified ACK. Only the items of the request it names are marked, each at the revision that request carried. */
  function acknowledge(ack: AnnotationSessionIdentity): boolean {
    if (!active || destroyed || !ack.payload || !sameSession(ack, identity(active))) return false;
    const payload = payloads.get(ack.payload);
    if (!payload || !matches(payload.identity, ack)) return false;
    for (const item of payload.items) {
      const record = active.delivery.get(item.markId) ?? { image: null, text: null };
      active.delivery.set(item.markId, item.kind === 'image' ? { ...record, image: item.rev } : { ...record, text: item.rev });
    }
    payloads.delete(ack.payload);
    ackedSignatures.add(payload.signature);
    if (ackedSignatures.size > ACKED_KEEP) ackedSignatures.delete(ackedSignatures.values().next().value as string);
    active.editor.setDelivery(new Map(active.delivery));
    notify(); return true;
  }
  function idleTransfer(status: 'no-session' | 'not-exportable' | 'busy' | 'acknowledged', id: AnnotationSessionIdentity | null): AnnotationTransfer {
    return Object.freeze({ result: Promise.resolve({ status, identity: id }), settled: Promise.resolve(), cancel() {} });
  }
  function idleComposition(status: AnnotationComposeRefusal, id: AnnotationSessionIdentity | null): AnnotationComposition {
    return Object.freeze({ result: Promise.resolve<AnnotationComposeResult>({ status, identity: id }), settled: Promise.resolve(), cancel() {} });
  }
  // Known not added: nothing reached the Host (capture or export failed, or the lock was busy), or the append was refused and the Host
  // holds no unresolved delivery for it. A delivery the Host still holds as unresolved may have reached the chat, so it is not claimed.
  function knownNotAdded(result: AnnotationTransferResult): boolean {
    if (result.status === 'capture-failed' || result.status === 'export-failed' || result.status === 'busy') return true;
    return result.status === 'append-failed' && options.awaitingAppend?.(result.identity) === false;
  }
  /**
   * The capture and export that a transfer and a composition share. The lease is borrowed for this request only: it must name `id`,
   * it is released exactly once, and nothing is exported from it unless `current` still holds when it arrives and when export ends.
   */
  async function captureAndExport(id: AnnotationSessionIdentity, model: AnnotationModel, signal: AbortSignal,
    current: () => boolean): Promise<CapturedExport> {
    let lease: AnnotationFrameLease;
    try { lease = await options.capture!(id, signal); }
    catch (error) { return { status: 'capture-failed', error }; }
    // Every path releases this lease exactly once. A late lease is dropped before any export work.
    let released = false;
    const release = (): void => { if (!released) { released = true; lease.release(); } };
    if (signal.aborted || !matches(lease.identity, id) || !current()) { release(); return { status: 'stale' }; }
    let exported: Awaited<ReturnType<typeof exportAnnotation>>;
    try {
      exported = await exportAnnotation(model, lease.frame, { document: container.ownerDocument, ...options.exportOptions,
        view: lease.view, measurement: lease.measurement, requested: lease.requested });
    }
    finally { release(); }
    if (signal.aborted || !current()) return { status: 'stale' };
    if (!exported.ok) return { status: 'export-failed', error: exported.error };
    return { status: 'ready', attachment: exported.value };
  }
  function transfer(): AnnotationTransfer {
    const current = snapshot(), session = active;
    if (!session || destroyed) return idleTransfer('no-session', null);
    if (session.operation) return session.operation;
    // A composition holds the same lock: this transfer is refused as busy, and the composition keeps running untouched.
    if (session.composition) return idleTransfer('busy', current?.identity ?? null);
    if (!current?.canExport) return idleTransfer('not-exportable', current?.identity ?? null);
    // An unresolved append of this exact identity is retried as its own request: the same payload, and nothing captured again.
    const unresolved = [...payloads.values()].find(payload => matches(payload.identity, current.identity)
      && options.awaitingAppend?.(payload.identity) === true);
    const id: AnnotationSessionIdentity = unresolved ? unresolved.identity
      : Object.freeze({ ...current.identity, payload: `payload-${++payloadSerial}` });
    const sent = session.latest, abort = new AbortController();
    let cancelled = false, appending = false, resolveResult!: (result: AnnotationTransferResult) => void, resolveSettled!: () => void;
    const result = new Promise<AnnotationTransferResult>(resolve => { resolveResult = resolve; });
    const settled = new Promise<void>(resolve => { resolveSettled = resolve; });
    const operation: AnnotationTransfer = Object.freeze({ result, settled, cancel() {
      if (cancelled) return;
      cancelled = true; abort.abort(); resolveResult({ status: 'cancelled', identity: id });
      // A capture-phase cancel detaches at once: busy clears and a new transfer may start without waiting for a Host reply.
      // Its work still settles in the background, and a lease that arrives later is released there. An append already in
      // flight stays attached, so its unresolved delivery keeps its single-flight retry semantics.
      if (!appending && session.operation === operation) session.operation = null;
      if (!destroyed && active === session) notify();
    } });
    session.operation = operation; outstanding.add(operation);
    const isCurrent = (): boolean => {
      const latest = snapshot();
      // A lost capability or a caller block stops the transfer even while the operation itself is busy.
      return !destroyed && active === session && !!latest && session.latest.canExport && !transferBlockedReason && !!options.append
        && matches(id, latest.identity);
    };
    // Schedule after operation registration so duplicate/reentrant calls see the same in-flight work.
    void Promise.resolve().then(async () => {
      try {
        if (cancelled) return;
        let attachment: AnnotationExport | null = null;
        // An unresolved append is retried as the same request: nothing is captured or exported again.
        if (!unresolved) {
          const captured = await captureAndExport(id, sent.model, abort.signal, isCurrent);
          if (captured.status !== 'ready') { if (!cancelled) resolveResult({ ...captured, identity: id }); return; }
          attachment = captured.attachment;
          const signature = deliverySignature(attachment);
          // The same coverage at the same revisions is already in the chat: nothing new to append.
          if (ackedSignatures.has(signature)) { resolveResult({ status: 'acknowledged', identity: id }); return; }
          // Registered before the append, so its ACK, even a late one, can mark exactly the items this request carried.
          payloads.set(id.payload!, { identity: id, items: attachment.items, signature });
        }
        if (cancelled) return;
        if (!isCurrent()) { resolveResult({ status: 'stale', identity: id }); return; }
        appending = true;
        const ack = await options.append!(Object.freeze({ identity: id, snapshot: sent, attachment, signal: abort.signal }));
        if (cancelled) return;
        // A verified ACK names this payload, so it is recorded even if the person has edited since: the items it carried keep
        // their own revisions, and the newer edits stay undelivered. Only a payload that was not acknowledged reports stale.
        const accepted = ack && ack.acknowledged === true && ack.identity.payload === id.payload && matches(id, ack.identity)
          && acknowledge(ack.identity);
        resolveResult({ status: accepted ? 'acknowledged' : isCurrent() ? 'unacknowledged' : 'stale', identity: id });
      } catch (error) {
        if (!cancelled) resolveResult({ status: 'append-failed', identity: id, error });
      } finally {
        // A request whose outcome is known and not unresolved is forgotten. An unresolved one keeps its payload for the exact retry.
        if (id.payload && !options.awaitingAppend?.(id)) payloads.delete(id.payload);
        // A cancelled operation was already detached; it must not clear a newer operation that replaced it.
        if (session.operation === operation) session.operation = null;
        outstanding.delete(operation); resolveSettled();
        if (!destroyed && active === session) notify();
      }
    });
    notify(); return operation;
  }
  /**
   * Read-only composition. A request for another document or revision is refused before anything is captured. Otherwise the
   * current revision is captured and exported once, under the busy lock, and the export is returned. A document replacement, a
   * model edit, a window or layout change, a timeout or a cancel ends it without a result that could be mistaken for current.
   */
  function composeFeedback(request: AnnotationComposeRequest): AnnotationComposition {
    const timeoutMs = request.timeoutMs ?? COMPOSE_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError('ANNOTATION_COMPOSE_TIMEOUT_INVALID');
    const current = snapshot(), session = active;
    if (!current || !session || destroyed) return idleComposition('no-session', null);
    if (!options.capture) return idleComposition('capture-unavailable', current.identity);
    if (isBusy(session)) return idleComposition('busy', current.identity);
    // The editor's own readiness. A draft or a pending gesture is not in MODEL, so it is not composed; the transfer's append check does not apply.
    if (!session.latest.canExport) return idleComposition('not-exportable', current.identity);
    if (session.latest.model.source.metadata.documentId !== request.documentId) return idleComposition('source-mismatch', current.identity);
    if (current.identity.modelRevision !== request.modelRevision) return idleComposition('stale', current.identity);
    const id = current.identity, sent = session.latest, abort = new AbortController(), reading = session.readingSerial;
    let resolveResult!: (result: AnnotationComposeResult) => void, resolveSettled!: () => void, ended = false;
    const result = new Promise<AnnotationComposeResult>(resolve => { resolveResult = resolve; });
    const settled = new Promise<void>(resolve => { resolveSettled = resolve; });
    const timer = setTimeout(() => end('timeout'), timeoutMs);
    // The first end settles the result and aborts the capture. The lock clears now, while a late lease is still released by the
    // capture's own path with no export, so the next operation never waits on this capture.
    const end = (status: 'cancelled' | 'stale' | 'timeout'): void => {
      if (ended) return;
      ended = true; clearTimeout(timer); abort.abort();
      resolveResult({ status, identity: id });
      if (session.composition === live) session.composition = null;
      if (!destroyed && active === session) notify();
    };
    const live: LiveComposition = Object.freeze({ settled, end });
    const handle: AnnotationComposition = Object.freeze({ result, settled, cancel: () => end('cancelled') });
    session.composition = live; outstanding.add(handle);
    notify();
    // Any change to the document, the revision, the window or the layout since the request started makes the result stale.
    const isCurrent = (): boolean => {
      const latest = snapshot();
      return !destroyed && active === session && !!latest && session.latest.canExport && matches(id, latest.identity)
        && session.readingSerial === reading;
    };
    void Promise.resolve().then(async () => {
      try {
        const captured = await captureAndExport(id, sent.model, abort.signal, isCurrent);
        // Once the end settled the result, a late capture or export outcome is dropped; its lease was already released.
        if (ended) return;
        if (captured.status === 'ready') resolveResult({ status: 'composed', identity: id, export: captured.attachment });
        else resolveResult({ ...captured, identity: id });
      } catch (error) {
        if (!ended) resolveResult({ status: 'failed', identity: id, error });
      } finally {
        clearTimeout(timer);
        if (session.composition === live) session.composition = null;
        outstanding.delete(handle); resolveSettled();
        if (!destroyed && active === session) notify();
      }
    });
    return handle;
  }
  return {
    get element() { return active?.editor.element ?? null; }, snapshot,
    prepare(metadata, contextId) {
      ensureAlive();
      if (!contextId.trim()) throw new TypeError('ANNOTATION_CONTEXT_REQUIRED');
      const model = createAnnotationModel(metadata), sessionId = `annotation-session-${nextSession++}`;
      const token = Object.freeze({ identity: Object.freeze({ contextId, sessionId, sourceId: model.source.metadata.sourceId,
        revision: 0, modelRevision: annotationExportIdentity(model).revision }) });
      preparations.set(token, { model, base: active, contextId, sessionId }); return token;
    },
    cancelPreparation(prepared) { preparations.delete(prepared); },
    commitReplacement(prepared) {
      ensureAlive();
      const p = preparations.get(prepared);
      if (!p || p.base !== active) throw new Error('ANNOTATION_PREPARATION_STALE');
      // Construct on detached, owned DOM first. MODEL/image mount failures preserve the old session.
      const staging = container.ownerDocument.createElement('div');
      let session: Session | undefined;
      const editor = mountAnnotationEditor(staging, { model: p.model, locale, locate: options.locate,
        onTransfer: options.append ? async () => {
          if (!session || active !== session || destroyed) return { acknowledged: false };
          const result = await transfer().result;
          return { acknowledged: result.status === 'acknowledged', notAdded: knownNotAdded(result) };
        } : undefined,
        onChange(next) {
          if (!session) return;
          update(session, next); if (active === session && !destroyed) notify();
        },
      });
      editor.setChromeVisible(chromeVisible); editor.setMarksVisible(marksVisible);
      session = { contextId: p.contextId, sessionId: p.sessionId, editor, latest: editor.snapshot(), revision: 0,
        delivery: new Map(), operation: null, composition: null, reading: readingKey(null, null), readingSerial: 0 };
      const retired = retire('stale'); active = session; preparations.clear();
      container.append(editor.element); editor.reflow(); notify(); return retired;
    },
    setChromeVisible(next) { ensureAlive(); chromeVisible = next; active?.editor.setChromeVisible(next); },
    setMarksVisible(next) { ensureAlive(); marksVisible = next; active?.editor.setMarksVisible(next); },
    focusStage() { ensureAlive(); active?.editor.focusStage(); },
    startNotePlacement() { ensureAlive(); active?.editor.startNotePlacement(); },
    placeNoteAtCenter() { ensureAlive(); active?.editor.placeNoteAtCenter(); },
    toggleOpinions() { ensureAlive(); active?.editor.toggleOpinions(); },
    addToChat() { ensureAlive(); active?.editor.addToChat(); },
    toggleMarksVisible() {
      ensureAlive();
      if (active) marksVisible = active.editor.toggleMarks();
      return marksVisible;
    },
    reflow() { active?.editor.reflow(); },
    observe(view, measurement) {
      const reading = readingKey(view, measurement);
      if (active && reading !== active.reading) { active.reading = reading; active.readingSerial++; }
      active?.editor.observe(view, measurement);
    },
    acknowledge: (ack) => acknowledge(ack), transfer, composeFeedback,
    setTransferAvailability(reason) { ensureAlive(); transferBlockedReason = reason?.trim() || null; notify(); },
    setLocale(next) { ensureAlive(); locale = next; active?.editor.setLocale(next); },
    park(key) {
      ensureAlive();
      if (!active) return;
      const old = active; snapshot(); active = null;
      const pending = old.operation; pending?.cancel(); old.composition?.end('stale');
      old.operation = null; old.composition = null;
      old.editor.element.remove(); parked.get(key)?.editor.destroy(); parked.set(key, old);
      preparations.clear(); payloads.clear(); ackedSignatures.clear(); notify();
    },
    unpark(key) {
      ensureAlive();
      const session = parked.get(key);
      if (!session) return false;
      parked.delete(key); retire('stale'); preparations.clear(); active = session;
      session.editor.setLocale(locale); session.editor.setChromeVisible(chromeVisible); session.editor.setMarksVisible(marksVisible);
      container.append(session.editor.element); session.editor.reflow(); notify(); return true;
    },
    parkedDirty: (ignore) => [...parked].some(([key, session]) => !ignore?.(key) && session.editor.snapshot().dirty),
    parkedNotes: (key) => parked.get(key)?.editor.snapshot().model.content.notes.length ?? 0,
    discardParked: dropParked,
    discard() { preparations.clear(); const retired = retire('stale'); if (!destroyed) notify(); return retired; },
    destroy() {
      destroyed = true; preparations.clear(); retire('cancelled'); dropParked();
      const pending = [...outstanding]; pending.forEach(operation => operation.cancel());
      return Promise.all(pending.map(operation => operation.settled)).then(() => undefined);
    },
  };
}
