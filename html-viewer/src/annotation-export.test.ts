import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { annotationExportIdentity, ANNOTATION_EXPORT_LIMITS, exportAnnotation, type AnnotationExportOptions, type AnnotationExportResult } from './annotation-export';
import { noteCardHeight, NOTE_PRESENTATION, noteCardLayout } from './annotation-presentation';
import { applyAnnotation, createAnnotationModel, type AnnotationAction, type AnnotationModel, type CapturedFrame, type CaptureMetadata, type Placement } from './annotation-model';
import type { AnchorReading, Measurement, ViewWindow } from './annotation-placement';

// Browser resource/Canvas adapters only. These are NOT rendered PNG/pixel/visual evidence.
let decodedSize: { width: number; height: number };
let ctx: CanvasRenderingContext2D;
let decode: ReturnType<typeof vi.fn>;
let fonts: { ready: Promise<unknown>; load: ReturnType<typeof vi.fn>; check: ReturnType<typeof vi.fn> };
let created: HTMLCanvasElement[];
let revoke: ReturnType<typeof vi.fn>;
let saved: { alpha: number; font: string }[];
let marks: { kind: string; alpha: number; width: number }[];
let texts: string[];
const stubPng = () => new Blob(['encoder stub, not a real PNG'], { type: 'image/png' });
const metadata = (overrides: Partial<CaptureMetadata> = {}): CaptureMetadata => ({ sourceId: 'synthetic-capture', documentId: 'fixture-id',
  documentName: '검사 < > &.html', documentVersion: 'fixture-v1', ...overrides });
const fresh = (): AnnotationModel => createAnnotationModel(metadata());
// The view is the frame's document window: 600×400 CSS px at scroll (100, 200), captured at 2× pixels.
const VIEW: ViewWindow = { x: 100, y: 200, width: 600, height: 400 };
function frame(overrides: Partial<CapturedFrame> = {}): CapturedFrame {
  return { image: new Blob(['synthetic image decoder input']), effectiveRect: { x: 0, y: 0, width: 600, height: 400 },
    logicalSize: { width: 600, height: 400 }, pixelSize: { width: 1200, height: 800 }, dpr: 2,
    capturedAt: '2026-10-24T00:00:00.000Z', ...overrides };
}
const place = (rect: { x: number; y: number; width: number; height: number }, overrides: Partial<Placement> = {}): Placement =>
  ({ gen: 1, layoutEpoch: 0, anchorId: `anc-${rect.x}-${rect.y}`, rect, ...overrides });
/** The measurement frozen with a capture: anchors are reported in viewport CSS px, as the producer reports them. */
function measured(anchors: { id: string; rect: { x: number; y: number; width: number; height: number } }[] = [], overrides: Partial<Measurement> = {}): Measurement {
  const map = new Map<string, AnchorReading>();
  for (const anchor of anchors) map.set(anchor.id, { rect: { x: anchor.rect.x - VIEW.x, y: anchor.rect.y - VIEW.y, width: anchor.rect.width, height: anchor.rect.height }, status: 'placed', reason: null });
  return { gen: 1, layoutEpoch: 0, view: VIEW, anchors: map, fresh: true, ...overrides };
}
function run(model: AnnotationModel, options: Partial<AnnotationExportOptions> & { readonly frame?: CapturedFrame; readonly measurement?: Measurement; readonly view?: ViewWindow } = {}): Promise<AnnotationExportResult> {
  // The default box is the frame's own rectangle, so a frame that differs from it is an explicit case in the tests below.
  const { frame: captured = frame(), measurement: reading = measured(), view = VIEW, requested = { x: 0, y: 0, width: 600, height: 400 }, ...limits } = options;
  return exportAnnotation(model, captured, { view, measurement: reading, requested, ...limits });
}
function steps(model: AnnotationModel, ...actions: AnnotationAction[]): AnnotationModel {
  return actions.reduce((current, action) => {
    const next = applyAnnotation(current, action); expect(next.reason).toBeNull(); return next.model;
  }, model);
}
/** A note whose pin is at (x, y), placed at its own anchor rectangle. */
function addNote(model: AnnotationModel, x: number, y: number, text = 'literal < > & 한글', placement = place({ x, y, width: 10, height: 10 })): AnnotationModel {
  return steps(model, { type: 'note.begin', position: { x, y }, place: placement }, { type: 'note.text', text }, { type: 'gesture.commit' });
}
function addStroke(model: AnnotationModel, points: { x: number; y: number }[], placement = place({ x: points[0].x, y: points[0].y, width: 1, height: 1 })): AnnotationModel {
  const [first, ...rest] = points;
  let current = steps(model, { type: 'stroke.begin', kind: 'pen', point: first, style: { color: '#dc2626', width: 4 } });
  for (const point of rest) current = steps(current, { type: 'stroke.point', point });
  return steps(current, { type: 'gesture.commit', place: placement });
}
function failure(result: AnnotationExportResult, code: string) {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error('Expected failure');
  expect(result.error.code).toBe(code); expect(result.error.recoverable).toBe(true);
  expect(result).not.toHaveProperty('value');
  return result.error;
}
function value(result: AnnotationExportResult) {
  if (!result.ok) throw new Error(`Expected success, got ${result.error.code}: ${result.error.message}`);
  return result.value;
}

beforeEach(() => {
  decodedSize = { width: 1200, height: 800 }; created = []; saved = []; marks = []; texts = [];
  decode = vi.fn(function (this: HTMLImageElement) {
    Object.defineProperties(this, { naturalWidth: { configurable: true, value: decodedSize.width }, naturalHeight: { configurable: true, value: decodedSize.height } });
    return Promise.resolve();
  });
  Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: decode });
  revoke = vi.fn();
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: vi.fn(() => 'blob:synthetic-temporary'), revokeObjectURL: revoke }));
  fonts = { ready: Promise.resolve(), load: vi.fn(() => Promise.resolve([])), check: vi.fn(() => true) };
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
  ctx = {
    globalAlpha: 1, lineWidth: 1, font: '', setLineDash: vi.fn(),
    save: vi.fn(() => saved.push({ alpha: ctx.globalAlpha, font: ctx.font })),
    restore: vi.fn(() => { const state = saved.pop()!; ctx.globalAlpha = state.alpha; ctx.font = state.font; }),
    drawImage: vi.fn(), setTransform: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), rect: vi.fn(), arc: vi.fn(), clip: vi.fn(),
    fillRect: vi.fn(), fillText: vi.fn((text: string) => texts.push(text)), measureText: vi.fn(text => ({ width: Array.from(text).length * 10 } as TextMetrics)),
    stroke: vi.fn(() => marks.push({ kind: 'stroke', alpha: ctx.globalAlpha, width: ctx.lineWidth })),
    fill: vi.fn(() => marks.push({ kind: 'fill', alpha: ctx.globalAlpha, width: ctx.lineWidth })),
  } as unknown as CanvasRenderingContext2D;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    created.push(this); return ctx;
  } as unknown as typeof HTMLCanvasElement.prototype.getContext);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, callback: BlobCallback) { callback(stubPng()); });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('view export: only what the frozen measurement verifies enters the image', () => {
  it('never paints or delivers stored drawings, even fully visible ones', async () => {
    const model = addStroke(fresh(), [{ x: 200, y: 260 }, { x: 260, y: 300 }]);
    const result = value(await run(model, { measurement: measured([{ id: 'anc-200-260', rect: { x: 200, y: 260, width: 1, height: 1 } }]) }));
    expect(ctx.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, -200, -400);
    expect(marks.filter(mark => mark.kind === 'stroke')).toHaveLength(0);
    expect(result.drawings).toEqual([]);
    expect(result.items).toEqual([]);
    expect(result.text).not.toContain('Drawings in the image');
    expect(result.view).toEqual(VIEW);
  });
  it('exports notes from a document that also holds old ink, listing and numbering notes only', async () => {
    let model = addStroke(fresh(), [{ x: 200, y: 260 }, { x: 260, y: 300 }]);
    model = addNote(model, 300, 300, 'in view');
    model = addNote(model, 10, 10, 'elsewhere');
    const result = value(await run(model, { measurement: measured([{ id: 'anc-300-300', rect: { x: 300, y: 300, width: 10, height: 10 } }]) }));
    expect(result.drawings).toEqual([]);
    expect(result.notes.map(note => [note.number, note.shown])).toEqual([[1, true], [2, false]]);
    expect(result.items).toEqual([
      { markId: 'n1', kind: 'text', rev: model.content.notes[0].rev }, { markId: 'n1', kind: 'image', rev: model.content.notes[0].rev },
      { markId: 'n2', kind: 'text', rev: model.content.notes[1].rev },
    ]);
    expect(result.text).not.toContain('Drawings in the image');
  });
  it('shows a note whose pin is in view with its clamped card, and lists offscreen or uncertain notes as text only', async () => {
    let model = addNote(fresh(), 300, 300, 'in view');
    model = addNote(model, 10, 10, 'offscreen');
    model = addNote(model, 500, 500, 'uncertain', place({ x: 500, y: 500, width: 10, height: 10 }, { anchorId: 'anc-uncertain' }));
    // The offscreen note's anchor is measured (outside the view); the uncertain note's anchor is not measured at all.
    const reading = measured([{ id: 'anc-300-300', rect: { x: 300, y: 300, width: 10, height: 10 } }, { id: 'anc-10-10', rect: { x: 10, y: 10, width: 10, height: 10 } }]);
    const result = value(await run(model, { measurement: reading }));
    expect(result.notes.map(note => [note.number, note.shown, note.exclusion])).toEqual([[1, true, null], [2, false, 'offscreen'], [3, false, 'uncertain']]);
    expect(texts).toContain('#1');
    expect(result.text).toContain('Opinions in the image\n#1\nin view');
    expect(result.text).toContain('Not shown in image: outside this view\n#2\noffscreen');
    expect(result.text).toContain('Not shown in image: placement uncertain\n#3\nuncertain');
  });
  it('delivers every note text, but only the shown pins and drawings as image items, each at its own revision', async () => {
    let model = addNote(fresh(), 300, 300, 'in view');
    model = addNote(model, 10, 10, 'elsewhere');
    const result = value(await run(model, { measurement: measured([{ id: 'anc-300-300', rect: { x: 300, y: 300, width: 10, height: 10 } }]) }));
    const shownRev = model.content.notes[0].rev, otherRev = model.content.notes[1].rev;
    expect(result.items).toEqual([
      { markId: 'n1', kind: 'text', rev: shownRev }, { markId: 'n1', kind: 'image', rev: shownRev },
      { markId: 'n2', kind: 'text', rev: otherRev },
    ]);
  });
  it('states the view and the drawings that are not in the image, without claiming more', async () => {
    const result = value(await run(fresh()));
    expect(result.text).toContain('view: {"x":100,"y":200,"width":600,"height":400}');
    expect(result.text).not.toContain('Drawings in the image');
    expect(result.text).not.toContain('Opinions in the image');
  });
  it('refuses a captured frame whose size is not the view it was measured at, before any decode', async () => {
    const error = failure(await run(addStroke(fresh(), [{ x: 200, y: 260 }, { x: 260, y: 300 }]), { frame: frame({ logicalSize: { width: 500, height: 400 }, effectiveRect: { x: 0, y: 0, width: 500, height: 400 }, pixelSize: { width: 1000, height: 800 } }) }), 'CAPTURE_AREA');
    expect(error.message).toContain('no longer matches the document view');
    expect(decode).not.toHaveBeenCalled();
  });
  it('accepts a logical size within one CSS px and rejects a larger disagreement', async () => {
    value(await run(fresh(), { frame: frame({ logicalSize: { width: 600.9, height: 399.2 }, effectiveRect: { x: 0, y: 0, width: 600.9, height: 399.2 } }) }));
    failure(await run(fresh(), { frame: frame({ logicalSize: { width: 602, height: 400 }, effectiveRect: { x: 0, y: 0, width: 602, height: 400 } }) }), 'CAPTURE_AREA');
  });
  it('refuses a pending note without touching the draft or the canvas', async () => {
    const pending = steps(fresh(), { type: 'note.begin', position: { x: 200, y: 260 }, place: place({ x: 200, y: 260, width: 1, height: 1 }) });
    failure(await run(pending), 'PENDING_GESTURE');
    expect(created).toHaveLength(0);
  });
  it('refuses unusable frame metadata before decode or canvas work', async () => {
    failure(await run(fresh(), { frame: frame({ capturedAt: 'not-a-time' }) }), 'SOURCE_INVALID');
    failure(await run(fresh(), { frame: frame({ dpr: 0 }) }), 'SOURCE_INVALID');
    failure(await run(fresh(), { frame: frame({ pixelSize: { width: 1200.5, height: 800 } }) }), 'SOURCE_INVALID');
    expect(decode).not.toHaveBeenCalled();
    expect(created).toHaveLength(0);
  });
  it('reports a decoded size that differs from the frame and releases only its temporary handles', async () => {
    decodedSize = { width: 1000, height: 800 };
    const error = failure(await run(fresh()), 'DECODE_FAILED');
    expect(error.message).toContain('Decoded pixels do not match');
    expect(revoke).toHaveBeenCalledWith('blob:synthetic-temporary');
  });
  it('keeps the explicit budgets: refuses pixel, dimension and byte overruns and invalid limits before decode', async () => {
    failure(await run(fresh(), { maxPixels: 100 }), 'PIXEL_LIMIT');
    failure(await run(fresh(), { maxDimension: 100 }), 'DIMENSION_LIMIT');
    failure(await run(fresh(), { maxBytes: 0 }), 'LIMIT_INVALID');
    expect(ANNOTATION_EXPORT_LIMITS.maxPixels).toBe(16_000_000);
    expect(decode).not.toHaveBeenCalled();
    // The byte budget is known only after encoding, so this one may decode first; it must still refuse.
    failure(await run(fresh(), { maxBytes: 4 }), 'BYTE_LIMIT');
  });
  it('refuses an unverified basename before any canvas work', async () => {
    const model = createAnnotationModel(metadata({ documentName: '../bad.html' }));
    failure(await run(model), 'SOURCE_INVALID');
    expect(created).toHaveLength(0);
  });
  it('the PNG card is the shared layout: its footprint, its lines and its clamp, with the whole note kept in the text', async () => {
    const model = addNote(fresh(), 560, 560, 'a note that is long enough to wrap onto more than one line of the card, the end');
    const result = value(await run(model, { measurement: measured([{ id: 'anc-560-560', rect: { x: 560, y: 560, width: 10, height: 10 } }]) }));
    const layout = noteCardLayout(model.content.notes[0].text);
    expect(result.cards).toHaveLength(1);
    const [card] = result.cards;
    expect(card).toMatchObject({ markId: 'n1', lines: [...layout.lines], truncated: layout.truncated });
    expect(card.rect.width).toBe(NOTE_PRESENTATION.width);
    expect(card.rect.height).toBe(noteCardHeight(layout.lines.length));
    // Clamped inside the view by the shared margin, so a card at the bottom right is still readable.
    expect(card.rect.x).toBeGreaterThanOrEqual(NOTE_PRESENTATION.margin);
    expect(card.rect.x + card.rect.width).toBeLessThanOrEqual(VIEW.width - NOTE_PRESENTATION.margin);
    expect(card.rect.y + card.rect.height).toBeLessThanOrEqual(VIEW.height - NOTE_PRESENTATION.margin);
    // The painted border and the header/body fills are exactly that footprint, in document px.
    expect(ctx.fillRect).toHaveBeenCalledWith(card.rect.x + VIEW.x, card.rect.y + VIEW.y, card.rect.width, card.rect.height);
    for (const line of layout.lines) expect(texts).toContain(line);
    expect(result.text).toContain(`Opinions in the image\n#1\na note that is long enough to wrap onto more than one line of the card, the end`);
  });
  it('a note outside the view has no card in the image', async () => {
    const result = value(await run(addNote(fresh(), 10, 10, 'elsewhere')));
    expect(result.cards).toEqual([]);
  });
  it('keeps the immutable identity of one model across repeated exports', async () => {
    const model = addNote(fresh(), 300, 300);
    expect(annotationExportIdentity(model)).toEqual(annotationExportIdentity(model));
    expect(value(await run(model)).revision).toBe(annotationExportIdentity(model).revision);
  });
});

describe('capture box and view inputs: the frame must be the requested area, and the view must be the measured one', () => {
  it('refuses a same-size capture shifted from the requested box before any decode or composition', async () => {
    const shifted = frame({ effectiveRect: { x: 5, y: 0, width: 600, height: 400 } });
    failure(await run(fresh(), { frame: shifted }), 'CAPTURE_AREA');
    expect(decode).not.toHaveBeenCalled();
    expect(created).toHaveLength(0);
  });
  it('refuses a shifted far edge as well as a shifted origin, and accepts sub-pixel rounding within one CSS px', async () => {
    const requested = { x: 40, y: 80, width: 600, height: 400 };
    value(await run(fresh(), { requested, frame: frame({ effectiveRect: { x: 40.6, y: 79.4, width: 600, height: 400 } }) }));
    failure(await run(fresh(), { requested, frame: frame({ effectiveRect: { x: 41.6, y: 80, width: 600, height: 400 } }) }), 'CAPTURE_AREA');
    // The far edge moved by 1.5 CSS px while the origin matches: refused, even though the logical size is the view's own.
    failure(await run(fresh(), { requested, frame: frame({ effectiveRect: { x: 40, y: 80, width: 600, height: 401.5 } }) }), 'CAPTURE_AREA');
    expect(decode).toHaveBeenCalledTimes(1);
  });
  it('refuses a non-finite requested box or captured rectangle as SOURCE_INVALID', async () => {
    failure(await run(fresh(), { requested: { x: Number.NaN, y: 0, width: 600, height: 400 } }), 'SOURCE_INVALID');
    failure(await run(fresh(), { frame: frame({ effectiveRect: { x: 0, y: 0, width: Number.POSITIVE_INFINITY, height: 400 } }) }), 'SOURCE_INVALID');
  });
  it('refuses a view that differs from the measurement it was read from, as SOURCE_INVALID, before any work', async () => {
    const other = { x: 100, y: 201, width: 600, height: 400 };
    failure(await run(fresh(), { view: VIEW, measurement: measured([], { view: other }) }), 'SOURCE_INVALID');
    failure(await run(fresh(), { view: VIEW, measurement: measured([], { view: { ...VIEW, width: Number.NaN } }) }), 'SOURCE_INVALID');
    expect(decode).not.toHaveBeenCalled();
  });
});

