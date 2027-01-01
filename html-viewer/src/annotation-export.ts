import { validSize, type Point, type Rect, type Size } from './annotation-geometry';
import { noteVerdict, type Measurement, type ViewWindow } from './annotation-placement';
import { DOCUMENT_BOUND, type AnnotationModel, type CapturedFrame, type CaptureMetadata, type StickyNote } from './annotation-model';
import { noteCardLayout, noteLeader, notePaperOrigin, NOTE_PRESENTATION, placeCard, type NoteCardLayout } from './annotation-presentation';

/** App allocation safeguards, NOT Host attachment capabilities. No automatic downscaling. */
export const ANNOTATION_EXPORT_LIMITS = Object.freeze({ maxPixels: 16_000_000, maxBytes: 16 * 1024 * 1024, maxDimension: 8_192 });
export interface AnnotationExportOptions {
  /** Caller may override each safeguard after establishing its own memory/attachment budget. */
  readonly maxPixels?: number;
  readonly maxBytes?: number;
  readonly maxDimension?: number;
  /** Use the editor's document (and therefore its font set); defaults to global document. */
  readonly document?: Document;
  /** The document window the captured frame shows, in document CSS px. Its size must equal the frame's logical size. */
  readonly view: ViewWindow;
  /** The measurement frozen with that capture. Only marks it verifies as placed can enter the image. */
  readonly measurement: Measurement;
  /** The App-viewport box the Host was asked to capture. The frame must start and end at this box within the sub-pixel tolerance. */
  readonly requested: Rect;
}
export type AnnotationExportErrorCode = 'SNAPSHOT_INVALID' | 'SOURCE_INVALID' | 'PENDING_GESTURE' | 'LIMIT_INVALID'
  | 'PIXEL_LIMIT' | 'DIMENSION_LIMIT' | 'BYTE_LIMIT' | 'DECODE_FAILED' | 'FONT_FAILED'
  | 'CANVAS_FAILED' | 'TAINTED_CANVAS' | 'ENCODE_FAILED' | 'CAPTURE_AREA';
export interface AnnotationExportIdentity {
  readonly sourceId: string;
  /** Opaque module-local MODEL identity, stable for repeated exports; not a document version. */
  readonly revision: string;
}
export interface AnnotationExportError extends AnnotationExportIdentity {
  readonly code: AnnotationExportErrorCode;
  readonly message: string;
  readonly recoverable: true;
  readonly limit?: number;
  readonly actual?: number;
  readonly resolutionChoice?: 'caller-must-explicitly-recapture-or-adjust-resolution';
}
/** One item of a payload, at the revision that payload carried. A delivery is recorded per item, never per session. */
export interface AnnotationDeliveryItem { readonly markId: string; readonly kind: 'image' | 'text'; readonly rev: number }
/** Why a mark is not in the image. Text still lists every note in full. */
export type AnnotationExclusion = 'offscreen' | 'partial' | 'uncertain';
export interface AnnotationExport extends AnnotationExportIdentity {
  readonly png: Blob;
  readonly text: string;
  readonly metadata: CaptureMetadata;
  /** The Host's capture time for this frame. MODEL does not keep one. */
  readonly capturedAt: string;
  readonly fileName: string | null;
  readonly notes: readonly { readonly markId: string; readonly rev: number; readonly number: number; readonly text: string;
    readonly shown: boolean; readonly exclusion: 'offscreen' | 'uncertain' | null }[];
  readonly drawings: readonly { readonly markId: string; readonly rev: number; readonly shown: boolean; readonly exclusion: AnnotationExclusion | null }[];
  /**
   * The geometry the PNG drew for each note in the image, in view CSS px (the screen overlay's frame). Frozen with the export, so
   * a later edit or resize cannot change what this payload says it shows.
   */
  readonly cards: readonly AnnotationExportCard[];
  /** Whitespace-only descriptions are omitted. All other descriptions remain verbatim. */
  readonly description: string | null;
  readonly view: ViewWindow;
  readonly items: readonly AnnotationDeliveryItem[];
  readonly width: number;
  readonly height: number;
  readonly pixels: number;
  readonly bytes: number;
}
/** One note card in the image: its box and pin in view CSS px, and the lines it shows. */
export interface AnnotationExportCard {
  readonly markId: string;
  readonly rect: Rect;
  readonly pin: Point;
  readonly lines: readonly string[];
  readonly truncated: boolean;
}
export type AnnotationExportResult = { readonly ok: true; readonly value: AnnotationExport }
  | { readonly ok: false; readonly error: AnnotationExportError };

const revisions = new WeakMap<AnnotationModel, string>();
let nextRevision = 1;
export function annotationExportIdentity(model: AnnotationModel): AnnotationExportIdentity {
  let revision = revisions.get(model);
  if (!revision) { revision = `snapshot-${nextRevision++}`; revisions.set(model, revision); }
  return Object.freeze({ sourceId: model.source.metadata.sourceId, revision });
}
class ExportFailure extends Error {
  constructor(readonly code: AnnotationExportErrorCode, message: string, readonly limit?: number, readonly actual?: number) { super(message); }
}
function bounded<T>(work: Promise<T>, code: AnnotationExportErrorCode): Promise<T> {
  // Finite waits also recover when browser font/decode/encoder promises never settle.
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new ExportFailure(code, 'Browser resource preparation timed out; draft is preserved.')), 10_000);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
function securityError(error: unknown): boolean { return typeof error === 'object' && error !== null && 'name' in error && error.name === 'SecurityError'; }

/** A note card in the image: its layout and its box in document px. The screen card uses the same layout and clamp. */
interface PaintedCard { readonly note: StickyNote; readonly layout: NoteCardLayout; readonly box: Rect }
/** Leaders sit under the cards and the cards under the pins, so every numbered target stays readable in the PNG. */
function paintNotes(ctx: CanvasRenderingContext2D, cards: readonly PaintedCard[]): void {
  cards.forEach(({ note, box }) => paintLeader(ctx, note.position, box));
  cards.forEach(({ note, layout, box }) => paintCard(ctx, note, layout, box));
  cards.forEach(({ note }) => paintPin(ctx, note));
}
function paintLeader(ctx: CanvasRenderingContext2D, anchor: Point, box: Rect): void {
  const leader = noteLeader(anchor, box);
  if (!leader) return;
  ctx.save();
  try {
    ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(leader.from.x, leader.from.y); ctx.lineTo(leader.to.x, leader.to.y);
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 4; ctx.setLineDash([]); ctx.stroke();
    ctx.strokeStyle = NOTE_PRESENTATION.leader; ctx.lineWidth = NOTE_PRESENTATION.leaderWidth; ctx.setLineDash([4, 3]); ctx.stroke();
  } finally { ctx.restore(); }
}
/** The same footprint as the screen card: the border, then the header band, then the lines of the shared layout. No controls. */
function paintCard(ctx: CanvasRenderingContext2D, note: StickyNote, layout: NoteCardLayout, box: Rect): void {
  const style = NOTE_PRESENTATION, border = style.border;
  const inner = { x: box.x + border, y: box.y + border, width: box.width - 2 * border, height: box.height - 2 * border };
  ctx.save();
  try {
    ctx.beginPath(); ctx.rect(box.x, box.y, box.width, box.height); ctx.clip();
    ctx.fillStyle = style.edge; ctx.fillRect(box.x, box.y, box.width, box.height);
    ctx.fillStyle = style.background; ctx.fillRect(inner.x, inner.y, inner.width, inner.height);
    ctx.fillStyle = style.headerBackground; ctx.fillRect(inner.x, inner.y, inner.width, style.header);
    ctx.fillStyle = style.ink; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    // The number only: the screen's move, fold and menu controls are not copied into the export.
    ctx.font = `600 13px ${style.fontFamily}`;
    ctx.fillText(`#${note.number}`, inner.x + style.padding, inner.y + style.header / 2);
    ctx.font = `${style.fontSize}px ${style.fontFamily}`;
    layout.lines.forEach((line, index) => ctx.fillText(line, inner.x + style.padding,
      inner.y + style.header + style.padding + index * style.lineHeight + style.lineHeight / 2));
  } finally { ctx.restore(); }
}
/** The numbered pin of the screen, at the same size: a filled disc with a 1 px white ring, drawn on the target. */
function paintPin(ctx: CanvasRenderingContext2D, note: StickyNote): void {
  const style = NOTE_PRESENTATION, radius = style.pin / 2;
  ctx.save();
  try {
    ctx.beginPath(); ctx.arc(note.position.x, note.position.y, radius, 0, Math.PI * 2);
    ctx.fillStyle = style.pinBackground; ctx.fill();
    ctx.beginPath(); ctx.arc(note.position.x, note.position.y, radius - 0.5, 0, Math.PI * 2);
    ctx.lineWidth = 1; ctx.strokeStyle = '#ffffff'; ctx.stroke();
    ctx.fillStyle = style.ink; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `600 12px ${style.fontFamily}`;
    ctx.fillText(String(note.number), note.position.x, note.position.y);
  } finally { ctx.restore(); }
}
/** Tolerance for the Host's sub-pixel rectangle. Anything further away is a different viewport, not rounding. */
const FRAME_TOLERANCE = 1;
/** The card box for an in-view note, in document px: the same layout and clamp as the screen card, inside the captured view. */
function viewCard(note: StickyNote, layout: NoteCardLayout, view: ViewWindow): Rect {
  const origin = notePaperOrigin(note.position, DOCUMENT_BOUND, note.paper);
  const local = placeCard({ x: origin.x - view.x, y: origin.y - view.y }, { width: NOTE_PRESENTATION.width, height: layout.height },
    { width: view.width, height: view.height }, NOTE_PRESENTATION.margin);
  return { x: local.x + view.x, y: local.y + view.y, width: local.width, height: local.height };
}
/** Refuses a frame's own metadata before any decode, font or canvas work. The Host validates these too; the export does not rely on it. */
function frameMetadataFailure(frame: CapturedFrame): void {
  if (typeof frame.capturedAt !== 'string' || frame.capturedAt.length > 64 || !Number.isFinite(Date.parse(frame.capturedAt))) {
    throw new ExportFailure('SOURCE_INVALID', 'Frame capture time must be a parseable string of at most 64 characters.');
  }
  if (!Number.isFinite(frame.dpr) || frame.dpr <= 0) throw new ExportFailure('SOURCE_INVALID', 'Frame DPR must be a positive finite number.');
  const pixelSize = frame.pixelSize;
  if (!pixelSize || !validSize(pixelSize) || !Number.isInteger(pixelSize.width) || !Number.isInteger(pixelSize.height)) {
    throw new ExportFailure('SOURCE_INVALID', 'Frame pixel size must be whole pixels.');
  }
}
const finiteRect = (rect: Rect | null | undefined): rect is Rect => !!rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite);
function viewFailure(view: ViewWindow, frame: CapturedFrame): void {
  const finite = [view.x, view.y, view.width, view.height].every(Number.isFinite);
  if (!finite || !validSize({ width: view.width, height: view.height }) || Math.abs(view.x) > 1_000_000 || Math.abs(view.y) > 1_000_000) {
    throw new ExportFailure('SOURCE_INVALID', 'The document view must be finite and at most 32,768 px on a side.');
  }
  const logical: Size = frame.logicalSize;
  if (!logical || Math.abs(logical.width - view.width) > FRAME_TOLERANCE || Math.abs(logical.height - view.height) > FRAME_TOLERANCE) {
    throw new ExportFailure('CAPTURE_AREA', 'The captured area no longer matches the document view. Your marks are kept; restore the window size, then try again.');
  }
}
/** The view and the measurement it was read from must describe the same window; a mismatch would paint and verify different areas. */
function inputsFailure(view: ViewWindow, measured: ViewWindow): void {
  if (!finiteRect(view) || !finiteRect(measured) || view.x !== measured.x || view.y !== measured.y
    || view.width !== measured.width || view.height !== measured.height) {
    throw new ExportFailure('SOURCE_INVALID', 'The export view and its measurement must describe the same document window.');
  }
}
/**
 * The Host's rectangle may differ from the requested box by sub-pixel rounding only. A same-size capture from another place is a
 * different area, and every mark would be painted offset from its landmark. It is refused before any decode or composition.
 */
function captureBoxFailure(requested: Rect, frame: CapturedFrame): void {
  if (!finiteRect(requested) || !finiteRect(frame.effectiveRect)) {
    throw new ExportFailure('SOURCE_INVALID', 'The requested capture box and the captured rectangle must be finite.');
  }
  const box = frame.effectiveRect;
  if (Math.abs(box.x - requested.x) > FRAME_TOLERANCE || Math.abs(box.y - requested.y) > FRAME_TOLERANCE
    || Math.abs((box.x + box.width) - (requested.x + requested.width)) > FRAME_TOLERANCE
    || Math.abs((box.y + box.height) - (requested.y + requested.height)) > FRAME_TOLERANCE) {
    throw new ExportFailure('CAPTURE_AREA', 'The captured area is not the requested document area. Your marks are kept; restore the window position, then try again.');
  }
}

function feedback(model: AnnotationModel, id: AnnotationExportIdentity, capturedAt: string, view: ViewWindow,
  notes: AnnotationExport['notes']) {
  const metadata = model.source.metadata;
  const fileName = metadata.documentName;
  // The caller supplies a verified basename; refuse paths/control characters instead of inventing a name.
  if (fileName !== null && (!fileName.trim() || /[/\\\u0000-\u001f\u007f]/.test(fileName) || fileName === '.' || fileName === '..')) {
    throw new ExportFailure('SOURCE_INVALID', 'Capture fileName must be a verified basename or null.');
  }
  const sorted = [...notes].sort((a, b) => a.number - b.number);
  const description = model.content.description.trim() ? model.content.description : null;
  const shownNotes = sorted.filter(note => note.shown), offscreen = sorted.filter(note => note.exclusion === 'offscreen');
  const uncertain = sorted.filter(note => note.exclusion === 'uncertain');
  const section = (title: string, list: typeof sorted): string[] => list.length
    ? [`\n${title}`, ...list.map(note => `#${note.number}\n${note.text}`)] : [];
  // Drawings are no longer part of the product's feedback: stored drawings are never painted or listed.
  // JSON quoting keeps opaque metadata on single plain-text lines. Unknown values remain null.
  const text = [
    `sourceId: ${JSON.stringify(id.sourceId)}`, `revision: ${JSON.stringify(id.revision)}`,
    `fileName: ${JSON.stringify(fileName)}`, `documentId: ${JSON.stringify(metadata.documentId)}`,
    `capturedAt: ${JSON.stringify(capturedAt)}`, `documentVersion: ${JSON.stringify(metadata.documentVersion)}`,
    `view: ${JSON.stringify({ x: view.x, y: view.y, width: view.width, height: view.height })}`,
    ...(shownNotes.length ? section('Opinions in the image', shownNotes) : []),
    ...section('Not shown in image: outside this view', offscreen),
    ...section('Not shown in image: placement uncertain', uncertain),
    ...(description === null ? [] : [`\nOverall description\n${description}`]),
  ].join('\n');
  return { metadata, capturedAt, fileName, text, description };
}

/**
 * Independent local composition only. Never reads screen transforms or writes Host/state/receipts.
 * Pass one completed MODEL from editor.snapshot() after canExport, and the late CapturedFrame of this transfer with the view and
 * measurement that were frozen with it. Captures all input synchronously before awaits. The caller owns the returned Blob and
 * releases its frame after this resolves. Only marks verified as placed and fully inside the view are painted; every other mark
 * is listed by its reason, and every note's text stays in the payload.
 */
export async function exportAnnotation(model: AnnotationModel, frame: CapturedFrame, options: AnnotationExportOptions): Promise<AnnotationExportResult> {
  let id: AnnotationExportIdentity = { sourceId: '', revision: '' };
  let canvas: HTMLCanvasElement | undefined;
  let temporaryImage: HTMLImageElement | undefined;
  let temporaryUrl: string | undefined;
  let urlApi: typeof URL | undefined;
  let phase: AnnotationExportErrorCode = 'SNAPSHOT_INVALID';
  try {
    if (!model || !Object.isFrozen(model) || !Object.isFrozen(model.source) || !Object.isFrozen(model.source.metadata)
      || !Object.isFrozen(model.content) || !Object.isFrozen(model.content.drawings)
      || !Object.isFrozen(model.content.notes)) throw new ExportFailure(phase, 'Expected an immutable MODEL snapshot.');
    if (!frame || typeof frame !== 'object' || !frame.image || typeof frame.image !== 'object') throw new ExportFailure('SOURCE_INVALID', 'Expected a captured frame.');
    const image = frame.image;
    id = annotationExportIdentity(model);
    if (model.pending) throw new ExportFailure('PENDING_GESTURE', 'Finish or cancel the pending note/gesture before exporting.');
    frameMetadataFailure(frame);
    viewFailure(options.view, frame);
    inputsFailure(options.view, options.measurement.view);
    captureBoxFailure(options.requested, frame);
    const view = options.view, measurement = options.measurement;
    // Stored drawings remain in MODEL but never enter the product's feedback image or text.
    const drawingState: { markId: string; rev: number; shown: boolean; exclusion: AnnotationExclusion | null }[] = [];
    const noteState = model.content.notes.map(note => {
      const verdict = noteVerdict(note, measurement);
      const shown = verdict.state === 'placed';
      return { markId: note.id, rev: note.rev, number: note.number, text: note.text, shown, note,
        exclusion: (shown ? null : verdict.state === 'uncertain' ? 'uncertain' : 'offscreen') as 'offscreen' | 'uncertain' | null };
    });
    const limits = { ...ANNOTATION_EXPORT_LIMITS,
      maxPixels: options.maxPixels ?? ANNOTATION_EXPORT_LIMITS.maxPixels,
      maxBytes: options.maxBytes ?? ANNOTATION_EXPORT_LIMITS.maxBytes,
      maxDimension: options.maxDimension ?? ANNOTATION_EXPORT_LIMITS.maxDimension };
    if (Object.values(limits).some(n => !Number.isSafeInteger(n) || n <= 0)) throw new ExportFailure('LIMIT_INVALID', 'Export limits must be positive safe integers.');
    const { width, height } = frame.pixelSize, pixels = width * height;
    if (Math.max(width, height) > limits.maxDimension) throw new ExportFailure('DIMENSION_LIMIT', 'Capture dimension exceeds the caller budget.', limits.maxDimension, Math.max(width, height));
    if (pixels > limits.maxPixels) throw new ExportFailure('PIXEL_LIMIT', 'Capture pixel area exceeds the caller budget.', limits.maxPixels, pixels);
    const sx = width / view.width, sy = height / view.height;
    const doc = options.document ?? globalThis.document, win = doc?.defaultView;
    if (!win) throw new ExportFailure('CANVAS_FAILED', 'A browser document is required.');
    urlApi = win.URL;
    phase = 'DECODE_FAILED';
    let drawable: CanvasImageSource;
    let decodedSize: Size;
    if (typeof win.ImageBitmap === 'function' && image instanceof win.ImageBitmap) {
      drawable = image; decodedSize = { width: image.width, height: image.height };
    } else {
      temporaryImage = doc.createElement('img');
      if (image instanceof win.Blob) {
        temporaryUrl = urlApi.createObjectURL(image); temporaryImage.src = temporaryUrl;
      } else if (image instanceof win.HTMLImageElement && /^(data:|blob:)/.test(image.src)) {
        // A private decoder freezes the src before any await, without mutating a borrowed HTML image.
        temporaryImage.src = image.src;
      } else throw new ExportFailure('SOURCE_INVALID', 'Expected a stable local image, image Blob or ImageBitmap; live canvas/remote images are unsupported.');
      await bounded(temporaryImage.decode(), phase);
      drawable = temporaryImage; decodedSize = { width: temporaryImage.naturalWidth, height: temporaryImage.naturalHeight };
    }
    if (decodedSize.width !== width || decodedSize.height !== height) throw new ExportFailure('DECODE_FAILED', 'Decoded pixels do not match the captured frame.');
    const shownNotes = noteState.filter(note => note.shown);
    phase = 'FONT_FAILED';
    if (model.content.notes.length) {
      if (!doc.fonts) throw new ExportFailure(phase, 'Browser font readiness is unavailable.');
      const sample = `한글 English ${model.content.notes.map(note => note.text).join(' ')}`;
      await bounded(Promise.all([doc.fonts.ready, doc.fonts.load(`${NOTE_PRESENTATION.fontSize}px ${NOTE_PRESENTATION.fontFamily}`, sample),
        doc.fonts.load(`12px ${NOTE_PRESENTATION.fontFamily}`, sample)]), phase);
      if (!doc.fonts.check(`${NOTE_PRESENTATION.fontSize}px ${NOTE_PRESENTATION.fontFamily}`, sample)) throw new ExportFailure(phase, 'Annotation fonts are not ready.');
    }
    const notesOut = noteState.map(({ markId, rev, number, text, shown, exclusion }) => Object.freeze({ markId, rev, number, text, shown, exclusion }));
    const drawingsOut = drawingState.map(({ markId, rev, shown, exclusion }) => Object.freeze({ markId, rev, shown, exclusion }));
    const fullFeedback = feedback(model, id, frame.capturedAt, view, notesOut);
    phase = 'CANVAS_FAILED';
    canvas = doc.createElement('canvas'); canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new ExportFailure(phase, 'Canvas 2D context is unavailable.');
    ctx.drawImage(drawable, 0, 0, width, height);
    // Document CSS px map to frame pixels through the view origin and the exact pixel ratio, never through DPR.
    ctx.setTransform(sx, 0, 0, sy, -view.x * sx, -view.y * sy);
    // Layout is read once, from the frozen MODEL and view, and the same cards are returned as geometry for this payload.
    const cards: PaintedCard[] = shownNotes.map(({ note }) => { const layout = noteCardLayout(note.text); return { note, layout, box: viewCard(note, layout, view) }; });
    paintNotes(ctx, cards);
    const cardsOut: readonly AnnotationExportCard[] = Object.freeze(cards.map(({ note, layout, box }) => Object.freeze({
      markId: note.id, rect: Object.freeze({ x: box.x - view.x, y: box.y - view.y, width: box.width, height: box.height }),
      pin: Object.freeze({ x: note.position.x - view.x, y: note.position.y - view.y }), lines: Object.freeze([...layout.lines]), truncated: layout.truncated,
    })));
    const items: AnnotationDeliveryItem[] = [
      // Every note's text is in the payload, so every note is a text delivery. Only in-view pins are image deliveries.
      ...noteState.flatMap(n => [
        Object.freeze({ markId: n.markId, kind: 'text' as const, rev: n.rev }),
        ...(n.shown ? [Object.freeze({ markId: n.markId, kind: 'image' as const, rev: n.rev })] : []),
      ]),
    ];
    phase = 'ENCODE_FAILED';
    const png = await bounded(new Promise<Blob>((resolve, reject) => {
      canvas!.toBlob(blob => blob ? resolve(blob) : reject(new ExportFailure('ENCODE_FAILED', 'Canvas PNG encoder returned no Blob.')), 'image/png');
    }), phase);
    if (png.type !== 'image/png' || png.size === 0) throw new ExportFailure(phase, 'Canvas PNG encoder returned an invalid Blob.');
    if (png.size > limits.maxBytes) throw new ExportFailure('BYTE_LIMIT', 'PNG bytes exceed the caller budget.', limits.maxBytes, png.size);
    return Object.freeze({ ok: true, value: Object.freeze({ ...id, metadata: fullFeedback.metadata, capturedAt: fullFeedback.capturedAt,
      fileName: fullFeedback.fileName, text: fullFeedback.text, description: fullFeedback.description, notes: notesOut, drawings: drawingsOut,
      cards: cardsOut, view: Object.freeze({ ...view }), items: Object.freeze(items), png, width, height, pixels, bytes: png.size }) });
  } catch (cause) {
    const error = cause instanceof ExportFailure ? cause : new ExportFailure(securityError(cause) ? 'TAINTED_CANVAS' : phase, 'Export resource failed; draft is preserved.');
    const limited = ['PIXEL_LIMIT', 'DIMENSION_LIMIT', 'BYTE_LIMIT'].includes(error.code);
    return Object.freeze({ ok: false, error: Object.freeze({ ...id, code: error.code, message: error.message, recoverable: true,
      ...(error.limit === undefined ? {} : { limit: error.limit, actual: error.actual }),
      ...(limited ? { resolutionChoice: 'caller-must-explicitly-recapture-or-adjust-resolution' as const } : {}) }) });
  } finally {
    // Only locally created resources are released. Never close/revoke the borrowed capture.
    if (temporaryImage) temporaryImage.removeAttribute('src');
    if (temporaryUrl) urlApi!.revokeObjectURL(temporaryUrl);
    if (canvas) { canvas.width = 0; canvas.height = 0; }
  }
}
