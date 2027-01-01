import { drawingIntersectsSweep, finiteIn, GEOMETRY_LIMITS, hitDrawing, pointInImage, type Point, type Rect, type Size } from './annotation-geometry';
import { clampPaperOrigin, notePaperOrigin } from './annotation-presentation';

/** Fixed document-coordinate bound (CSS px, origin at the document's top-left). Marks never leave it; this is not a canvas. */
export const DOCUMENT_BOUND: Size = Object.freeze({ width: 8_192, height: 32_768 });

/** App-local contracts only. These are not Host RPC schemas or public App state. MODEL never holds pixels. */
export interface CaptureMetadata {
  readonly sourceId: string;
  readonly documentId: string;
  readonly documentName: string | null;
  readonly documentVersion: string | null;
}
/** One late Host capture owned by a single transfer. The caller releases it after export; it is never stored in MODEL. */
export interface CapturedFrame {
  /** Decoded pixels (ImageBitmap, HTMLImageElement or image Blob). Borrowed: the export never closes or revokes it. */
  readonly image: object;
  /** Captured area in App-viewport CSS px. Its origin is the iframe box that the document view was measured in. */
  readonly effectiveRect: Rect;
  /** Logical size of the captured image. Equals effectiveRect's size. */
  readonly logicalSize: Size;
  readonly pixelSize: Size;
  /** Reference only: never used for coordinates or allocation. */
  readonly dpr: number;
  readonly capturedAt: string;
}
export interface CaptureSource { readonly metadata: CaptureMetadata }

/**
 * Where a mark was verified, or where locally kept ink was drawn when a probe failed. `gen` and `layoutEpoch` bind that point to a
 * view generation. Placement is evidence only: whether a verified mark is still placed is derived from live measurement.
 */
export interface Placement {
  readonly gen: number;
  readonly layoutEpoch: number;
  readonly anchorId: string;
  /** Anchor rectangle in document CSS px; for unverified local ink this is only the drawing bounds. */
  readonly rect: Rect;
  /** False only for ink kept after a failed probe. Such coordinates are display continuity, never placement evidence. */
  readonly verified?: boolean;
}

export interface DrawingStyle { readonly color: string; readonly width: number }
export interface Stroke extends DrawingStyle {
  readonly id: string;
  readonly rev: number;
  readonly place: Placement;
  readonly kind: 'pen' | 'highlighter';
  readonly points: readonly Point[];
}
export interface Shape extends DrawingStyle {
  readonly id: string;
  readonly rev: number;
  readonly place: Placement;
  readonly kind: 'arrow' | 'rectangle';
  readonly start: Point;
  readonly end: Point;
}
export type Drawing = Stroke | Shape;
export interface StickyNote {
  readonly id: string;
  readonly rev: number;
  readonly number: number;
  readonly text: string;
  /** Target: the document point the pin marks. Paper drags never change it; only an explicit reattach does. */
  readonly position: Point;
  readonly place: Placement;
  /** Paper top-left in document px. Absent means the default offset from the target. */
  readonly paper?: Point;
}
export interface AnnotationContent {
  readonly drawings: readonly Drawing[];
  readonly notes: readonly StickyNote[];
  readonly description: string;
}
export type PendingGesture =
  | { readonly kind: 'stroke'; readonly drawing: Omit<Stroke, 'id' | 'rev' | 'place'> }
  | { readonly kind: 'shape'; readonly drawing: Omit<Shape, 'id' | 'rev' | 'place'> }
  | { readonly kind: 'eraser'; readonly last: Point; readonly radius: number; readonly ids: readonly string[] }
  | { readonly kind: 'note'; readonly noteId: string | null; readonly text: string; readonly position: Point; readonly place: Placement | null }
  | { readonly kind: 'paper'; readonly noteId: string; readonly paper: Point };
export type HistoryKind = 'stroke' | 'shape' | 'note.add' | 'note.edit' | 'note.reattach' | 'note.paper' | 'note.delete'
  | 'drawing.relocate' | 'drawing.delete' | 'eraser' | 'clear' | 'description';
export interface HistoryEntry { readonly kind: HistoryKind; readonly before: AnnotationContent; readonly after: AnnotationContent }
export interface AnnotationModel {
  readonly source: CaptureSource;
  readonly content: AnnotationContent;
  readonly pending: PendingGesture | null;
  readonly past: readonly HistoryEntry[];
  readonly future: readonly HistoryEntry[];
  /** High-water marks belong to this source, outside undoable content. Never decrement. */
  readonly nextNoteNumber: number;
  readonly nextDrawingNumber: number;
  /** Next revision stamped on a mark created or changed by a commit. Never reused, so a late ACK can only name one version. */
  readonly nextRev: number;
}
export const ANNOTATION_LIMITS = Object.freeze({
  drawings: 100, notes: 100, pointsPerStroke: 2_048, retainedPoints: 100_000,
  retainedDrawings: 1_000, retainedNotes: 1_000, history: 100,
  noteCharacters: 200, descriptionCharacters: 4_000,
});
export type RejectionCode = 'INVALID_INPUT' | 'PENDING_GESTURE' | 'NO_GESTURE' | 'NOTE_NOT_FOUND' | 'DRAWING_NOT_FOUND'
  | 'TEXT_LIMIT' | 'POINT_LIMIT' | 'DRAWING_LIMIT' | 'NOTE_LIMIT' | 'RETAINED_LIMIT' | 'NUMBER_LIMIT'
  | 'PLACEMENT_REQUIRED' | 'OUT_OF_BOUND';
export interface ModelResult { readonly model: AnnotationModel; readonly changed: boolean; readonly reason: { readonly code: RejectionCode; readonly message: string } | null }
export type AnnotationAction =
  | { readonly type: 'stroke.begin'; readonly kind: Stroke['kind']; readonly point: Point; readonly style: DrawingStyle }
  | { readonly type: 'stroke.point'; readonly point: Point }
  | { readonly type: 'shape.begin'; readonly kind: Shape['kind']; readonly point: Point; readonly style: DrawingStyle }
  | { readonly type: 'shape.end'; readonly point: Point }
  | { readonly type: 'eraser.begin'; readonly point: Point; readonly radius: number; readonly displayOffsets?: Readonly<Record<string, Point>> }
  | { readonly type: 'eraser.to'; readonly point: Point; readonly displayOffsets?: Readonly<Record<string, Point>> }
  | { readonly type: 'note.begin'; readonly position: Point; readonly noteId?: string; readonly place?: Placement }
  | { readonly type: 'note.text'; readonly text: string }
  | { readonly type: 'note.reattach'; readonly noteId: string; readonly position: Point; readonly place: Placement; readonly paper?: Point }
  | { readonly type: 'note.paper.begin'; readonly noteId: string }
  | { readonly type: 'note.paper.position'; readonly paper: Point }
  | { readonly type: 'note.paper'; readonly noteId: string; readonly paper: Point }
  | { readonly type: 'note.delete'; readonly noteId: string }
  | { readonly type: 'drawing.relocate'; readonly drawingId: string; readonly dx: number; readonly dy: number; readonly place: Placement }
  | { readonly type: 'drawing.delete'; readonly drawingId: string }
  | { readonly type: 'description'; readonly text: string }
  | { readonly type: 'gesture.commit'; readonly place?: Placement }
  | { readonly type: 'gesture.cancel' | 'clear' | 'undo' | 'redo' };

const rejectionMessages: Record<RejectionCode, string> = {
  INVALID_INPUT: 'Input is outside the supported finite range.', PENDING_GESTURE: 'Finish or cancel the pending gesture first.',
  NO_GESTURE: 'There is no matching pending gesture.', NOTE_NOT_FOUND: 'The note does not exist in this document view.',
  DRAWING_NOT_FOUND: 'The drawing does not exist in this document view.',
  TEXT_LIMIT: 'Text exceeds the character limit; the previous draft is preserved.',
  POINT_LIMIT: 'The stroke point limit was reached; the pending stroke is preserved.',
  DRAWING_LIMIT: 'The drawing limit was reached; existing work is preserved.', NOTE_LIMIT: 'The note limit was reached; the pending note is preserved.',
  RETAINED_LIMIT: 'The retained annotation budget was reached; existing work is preserved.', NUMBER_LIMIT: 'The source numbering limit was reached.',
  PLACEMENT_REQUIRED: 'This mark needs a verified location before it can be kept.',
  OUT_OF_BOUND: 'Outside the annotation area (8192 × 32768 px); nothing was changed.',
};
function result(model: AnnotationModel, changed = false, code?: RejectionCode): ModelResult {
  return Object.freeze({ model, changed, reason: code ? Object.freeze({ code, message: rejectionMessages[code] }) : null });
}
const pointCopy = (point: Point): Point => Object.freeze({ x: point.x, y: point.y });
const rectCopy = (rect: Rect): Rect => Object.freeze({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
function textFits(text: string, max: number): boolean {
  // Bound allocation before counting Unicode code points (emoji count as one).
  return typeof text === 'string' && text.length <= max * 2 && Array.from(text).length <= max;
}
function styleValid(style: DrawingStyle): boolean { return /^#[a-f\d]{6}$/i.test(style.color) && finiteIn(style.width, 0.5, 64); }
/** A placement is accepted only as complete, finite evidence. Anything else cannot make a mark placed. */
export function placementValid(place: Placement | null | undefined): place is Placement {
  return !!place && Number.isSafeInteger(place.gen) && place.gen >= 0 && Number.isSafeInteger(place.layoutEpoch) && place.layoutEpoch >= 0
    && /^[A-Za-z0-9_-]{1,64}$/.test(place.anchorId) && !!place.rect
    && finiteIn(place.rect.x, -GEOMETRY_LIMITS.offset, GEOMETRY_LIMITS.offset) && finiteIn(place.rect.y, -GEOMETRY_LIMITS.offset, GEOMETRY_LIMITS.offset)
    && finiteIn(place.rect.width, 0, GEOMETRY_LIMITS.offset) && finiteIn(place.rect.height, 0, GEOMETRY_LIMITS.offset);
}
function freezeContent(content: AnnotationContent): AnnotationContent {
  return Object.freeze({ drawings: Object.freeze(content.drawings), notes: Object.freeze(content.notes), description: content.description });
}
function replace(model: AnnotationModel, patch: Partial<AnnotationModel>): AnnotationModel { return Object.freeze({ ...model, ...patch }); }
function pendingResult(model: AnnotationModel, pending: PendingGesture): ModelResult {
  return result(replace(model, { pending: Object.freeze(pending) }), true);
}

/** Creates a NEW document-view source. Keep the latest returned model for an existing source. */
export function createAnnotationModel(m: CaptureMetadata): AnnotationModel {
  if (!m) throw new RangeError('CAPTURE_METADATA_INVALID');
  if (!textFits(m.sourceId, 2_048) || !m.sourceId.trim()
    || !textFits(m.documentId, 2_048) || !m.documentId.trim()
    || (m.documentName !== null && !textFits(m.documentName, 2_048))
    || (m.documentVersion !== null && !textFits(m.documentVersion, 2_048))) {
    throw new RangeError('CAPTURE_METADATA_INVALID');
  }
  const source = Object.freeze({ metadata: Object.freeze({
    sourceId: m.sourceId, documentId: m.documentId, documentName: m.documentName, documentVersion: m.documentVersion,
  }) });
  return Object.freeze({ source, content: freezeContent({ drawings: [], notes: [], description: '' }), pending: null,
    past: Object.freeze([]), future: Object.freeze([]), nextNoteNumber: 1, nextDrawingNumber: 1, nextRev: 1 });
}

/** Counts unique immutable objects across snapshots; shared strokes are not charged repeatedly. */
export function retainedUsage(model: AnnotationModel): { readonly drawings: number; readonly notes: number; readonly points: number } {
  const contents = new Set<AnnotationContent>([model.content]);
  for (const entry of [...model.past, ...model.future]) { contents.add(entry.before); contents.add(entry.after); }
  const drawings = new Set<Drawing>(), notes = new Set<StickyNote>();
  for (const content of contents) { content.drawings.forEach((drawing) => drawings.add(drawing)); content.notes.forEach((note) => notes.add(note)); }
  let points = 0;
  drawings.forEach((drawing) => { points += 'points' in drawing ? drawing.points.length : 2; });
  return Object.freeze({ drawings: drawings.size, notes: notes.size, points });
}
function commit(model: AnnotationModel, content: AnnotationContent, kind: HistoryKind, counters: Partial<AnnotationModel> = {}): ModelResult {
  const after = freezeContent(content);
  const entry = Object.freeze({ kind, before: model.content, after });
  // Undo is bounded, not final: a new edit evicts the oldest undo entries, so a long session is never locked out of editing.
  // Retained budgets evict the same way. Only the current work alone exceeding a budget refuses the edit.
  const build = (past: readonly HistoryEntry[]): AnnotationModel =>
    // Marks created or changed here were stamped with model.nextRev; the counter moves past it so no later commit reuses it.
    replace(model, { ...counters, content: after, pending: null, future: Object.freeze([]), nextRev: model.nextRev + 1, past: Object.freeze(past) });
  let past: readonly HistoryEntry[] = Object.freeze([...model.past, entry].slice(-ANNOTATION_LIMITS.history));
  let candidate = build(past);
  while (!retainedFits(candidate) && past.length > 0) { past = Object.freeze(past.slice(1)); candidate = build(past); }
  return retainedFits(candidate) ? result(candidate, true) : result(model, false, 'RETAINED_LIMIT');
}
function retainedFits(model: AnnotationModel): boolean {
  const usage = retainedUsage(model);
  return usage.points <= ANNOTATION_LIMITS.retainedPoints && usage.drawings <= ANNOTATION_LIMITS.retainedDrawings && usage.notes <= ANNOTATION_LIMITS.retainedNotes;
}
function sweepIds(model: AnnotationModel, from: Point, to: Point, radius: number, prior: readonly string[], displayOffsets?: Readonly<Record<string, Point>>): readonly string[] {
  const ids = new Set(prior);
  model.content.drawings.forEach((drawing) => {
    const offset = displayOffsets?.[drawing.id];
    const validOffset = offset && finiteIn(offset.x, -GEOMETRY_LIMITS.offset, GEOMETRY_LIMITS.offset)
      && finiteIn(offset.y, -GEOMETRY_LIMITS.offset, GEOMETRY_LIMITS.offset) ? offset : undefined;
    if (!ids.has(drawing.id) && drawingIntersectsSweep(drawing, from, to, radius, validOffset)) ids.add(drawing.id);
  });
  return Object.freeze([...ids]);
}
function samePoint(a: Point, b: Point): boolean { return a.x === b.x && a.y === b.y; }
function drawingPoints(drawing: Drawing): readonly Point[] { return 'points' in drawing ? drawing.points : [drawing.start, drawing.end]; }
function inBound(point: Point): boolean { return pointInImage(point, DOCUMENT_BOUND); }
/** Reattach/relocate keep the paper where it was drawn, so a target that moves does not drag its card with it. */
function reattached(note: StickyNote, position: Point, place: Placement, rev: number, paper?: Point): StickyNote {
  return Object.freeze({ ...note, position: pointCopy(position), place: Object.freeze({ ...place, rect: rectCopy(place.rect) }),
    paper: pointCopy(clampPaperOrigin(paper ?? notePaperOrigin(note.position, DOCUMENT_BOUND, note.paper), DOCUMENT_BOUND)), rev });
}
function commitGesture(model: AnnotationModel, place: Placement | undefined): ModelResult {
  const p = model.pending, c = model.content;
  if (!p) return result(model, false, 'NO_GESTURE');
  if (p.kind === 'eraser') {
    if (!p.ids.length) return result(replace(model, { pending: null }), true);
    return commit(model, { ...c, drawings: c.drawings.filter((drawing) => !p.ids.includes(drawing.id)) }, 'eraser');
  }
  if (p.kind === 'paper') {
    const existing = c.notes.find((note) => note.id === p.noteId);
    if (!existing) return result(model, false, 'NOTE_NOT_FOUND');
    const paper = clampPaperOrigin(p.paper, DOCUMENT_BOUND);
    if (samePoint(notePaperOrigin(existing.position, DOCUMENT_BOUND, existing.paper), paper)) return result(replace(model, { pending: null }), true);
    const note = Object.freeze({ ...existing, paper: pointCopy(paper), rev: model.nextRev });
    return commit(model, { ...c, notes: c.notes.map((old) => old.id === existing.id ? note : old) }, 'note.paper');
  }
  if (p.kind === 'note') {
    const existing = c.notes.find((note) => note.id === p.noteId);
    if (!existing && !p.text.trim()) return result(replace(model, { pending: null }), true);
    if (existing) {
      const text = p.text.trim() ? p.text : existing.text;
      if (text === existing.text) return result(replace(model, { pending: null }), true);
      // Text edits keep the target, its verified placement and the paper.
      const note = Object.freeze({ ...existing, text, rev: model.nextRev });
      return commit(model, { ...c, notes: c.notes.map((old) => old.id === existing.id ? note : old) }, 'note.edit');
    }
    const placed = p.place ?? place;
    if (!placementValid(placed)) return result(model, false, 'PLACEMENT_REQUIRED');
    if (c.notes.length >= ANNOTATION_LIMITS.notes) return result(model, false, 'NOTE_LIMIT');
    if (model.nextNoteNumber >= Number.MAX_SAFE_INTEGER) return result(model, false, 'NUMBER_LIMIT');
    const note = Object.freeze({ id: `n${model.nextNoteNumber}`, rev: model.nextRev, number: model.nextNoteNumber, text: p.text,
      position: pointCopy(p.position), place: Object.freeze({ ...placed, rect: rectCopy(placed.rect) }) });
    return commit(model, { ...c, notes: [...c.notes, note] }, 'note.add', { nextNoteNumber: model.nextNoteNumber + 1 });
  }
  if (!placementValid(place)) return result(model, false, 'PLACEMENT_REQUIRED');
  if (c.drawings.length >= ANNOTATION_LIMITS.drawings) return result(model, false, 'DRAWING_LIMIT');
  if (model.nextDrawingNumber >= Number.MAX_SAFE_INTEGER) return result(model, false, 'NUMBER_LIMIT');
  const drawing = Object.freeze({ ...p.drawing, id: `d${model.nextDrawingNumber}`, rev: model.nextRev,
    place: Object.freeze({ ...place, rect: rectCopy(place.rect) }) }) as Drawing;
  return commit(model, { ...c, drawings: [...c.drawings, drawing] }, p.kind, { nextDrawingNumber: model.nextDrawingNumber + 1 });
}

/** Pure reducer: use result.model; rejection leaves the previous model and pending draft intact. */
export function applyAnnotation(model: AnnotationModel, action: AnnotationAction): ModelResult {
  const p = model.pending, c = model.content;
  const validPoint = (point: Point): boolean => inBound(point);
  switch (action.type) {
    case 'gesture.cancel': return p ? result(replace(model, { pending: null }), true) : result(model);
    case 'gesture.commit': return commitGesture(model, action.place);
    case 'stroke.point': {
      if (p?.kind !== 'stroke') return result(model, false, 'NO_GESTURE');
      if (!validPoint(action.point)) return result(model, false, 'OUT_OF_BOUND');
      if (samePoint(action.point, p.drawing.points[p.drawing.points.length - 1])) return result(model);
      if (p.drawing.points.length >= ANNOTATION_LIMITS.pointsPerStroke) return result(model, false, 'POINT_LIMIT');
      return pendingResult(model, { ...p, drawing: Object.freeze({ ...p.drawing, points: Object.freeze([...p.drawing.points, pointCopy(action.point)]) }) });
    }
    case 'shape.end':
      if (p?.kind !== 'shape') return result(model, false, 'NO_GESTURE');
      if (!validPoint(action.point)) return result(model, false, 'OUT_OF_BOUND');
      return pendingResult(model, { ...p, drawing: Object.freeze({ ...p.drawing, end: pointCopy(action.point) }) });
    case 'eraser.to':
      if (p?.kind !== 'eraser') return result(model, false, 'NO_GESTURE');
      if (!validPoint(action.point)) return result(model, false, 'OUT_OF_BOUND');
      return pendingResult(model, { ...p, last: pointCopy(action.point), ids: sweepIds(model, p.last, action.point, p.radius, p.ids, action.displayOffsets) });
    case 'note.text':
      if (p?.kind !== 'note') return result(model, false, 'NO_GESTURE');
      if (!textFits(action.text, ANNOTATION_LIMITS.noteCharacters)) return result(model, false, 'TEXT_LIMIT');
      return pendingResult(model, { ...p, text: action.text });
    case 'note.paper.position':
      if (p?.kind !== 'paper') return result(model, false, 'NO_GESTURE');
      if (!Number.isFinite(action.paper.x) || !Number.isFinite(action.paper.y)) return result(model, false, 'INVALID_INPUT');
      // The paper may be dragged past the bound edge; the clamp keeps it inside, as the drawn box does.
      return pendingResult(model, { ...p, paper: pointCopy(clampPaperOrigin(action.paper, DOCUMENT_BOUND)) });
  }
  if (p) return result(model, false, 'PENDING_GESTURE');
  switch (action.type) {
    case 'stroke.begin':
    case 'shape.begin': {
      if (!validPoint(action.point)) return result(model, false, 'OUT_OF_BOUND');
      if (!styleValid(action.style)) return result(model, false, 'INVALID_INPUT');
      if (c.drawings.length >= ANNOTATION_LIMITS.drawings) return result(model, false, 'DRAWING_LIMIT');
      const style = { color: action.style.color, width: action.style.width };
      if (action.type === 'stroke.begin') {
        if (action.kind !== 'pen' && action.kind !== 'highlighter') return result(model, false, 'INVALID_INPUT');
        return pendingResult(model, { kind: 'stroke', drawing: Object.freeze({ ...style, kind: action.kind, points: Object.freeze([pointCopy(action.point)]) }) });
      }
      if (action.kind !== 'arrow' && action.kind !== 'rectangle') return result(model, false, 'INVALID_INPUT');
      return pendingResult(model, { kind: 'shape', drawing: Object.freeze({ ...style, kind: action.kind, start: pointCopy(action.point), end: pointCopy(action.point) }) });
    }
    case 'eraser.begin':
      if (!validPoint(action.point) || !finiteIn(action.radius, 0, 128)) return result(model, false, 'INVALID_INPUT');
      return pendingResult(model, { kind: 'eraser', last: pointCopy(action.point), radius: action.radius,
        ids: sweepIds(model, action.point, action.point, action.radius, [], action.displayOffsets) });
    case 'note.begin': {
      if (!validPoint(action.position)) return result(model, false, 'OUT_OF_BOUND');
      const note = action.noteId === undefined ? undefined : c.notes.find((note) => note.id === action.noteId);
      if (action.noteId !== undefined && !note) return result(model, false, 'NOTE_NOT_FOUND');
      if (!note && !placementValid(action.place)) return result(model, false, 'PLACEMENT_REQUIRED');
      if (!note && c.notes.length >= ANNOTATION_LIMITS.notes) return result(model, false, 'NOTE_LIMIT');
      return pendingResult(model, { kind: 'note', noteId: note?.id ?? null, text: note?.text ?? '',
        position: pointCopy(note?.position ?? action.position), place: note ? null : action.place ?? null });
    }
    case 'note.reattach': {
      const note = c.notes.find((note) => note.id === action.noteId);
      if (!note) return result(model, false, 'NOTE_NOT_FOUND');
      if (!validPoint(action.position)) return result(model, false, 'OUT_OF_BOUND');
      if (!placementValid(action.place)) return result(model, false, 'PLACEMENT_REQUIRED');
      if (action.paper && (!finiteIn(action.paper.x, -GEOMETRY_LIMITS.offset, GEOMETRY_LIMITS.offset)
        || !finiteIn(action.paper.y, -GEOMETRY_LIMITS.offset, GEOMETRY_LIMITS.offset))) return result(model, false, 'INVALID_INPUT');
      const moved = reattached(note, action.position, action.place, model.nextRev, action.paper);
      return commit(model, { ...c, notes: c.notes.map((old) => old.id === note.id ? moved : old) }, 'note.reattach');
    }
    case 'note.paper.begin': {
      const note = c.notes.find((note) => note.id === action.noteId);
      if (!note) return result(model, false, 'NOTE_NOT_FOUND');
      return pendingResult(model, { kind: 'paper', noteId: note.id, paper: pointCopy(notePaperOrigin(note.position, DOCUMENT_BOUND, note.paper)) });
    }
    case 'note.paper': {
      const note = c.notes.find((note) => note.id === action.noteId);
      if (!note) return result(model, false, 'NOTE_NOT_FOUND');
      if (!Number.isFinite(action.paper.x) || !Number.isFinite(action.paper.y)) return result(model, false, 'INVALID_INPUT');
      const paper = clampPaperOrigin(action.paper, DOCUMENT_BOUND);
      if (samePoint(notePaperOrigin(note.position, DOCUMENT_BOUND, note.paper), paper)) return result(model);
      const moved = Object.freeze({ ...note, paper: pointCopy(paper), rev: model.nextRev });
      return commit(model, { ...c, notes: c.notes.map((old) => old.id === note.id ? moved : old) }, 'note.paper');
    }
    case 'note.delete': {
      const note = c.notes.find((note) => note.id === action.noteId);
      if (!note) return result(model, false, 'NOTE_NOT_FOUND');
      return commit(model, { ...c, notes: c.notes.filter((old) => old.id !== note.id) }, 'note.delete');
    }
    case 'drawing.delete': {
      const drawing = c.drawings.find((candidate) => candidate.id === action.drawingId);
      if (!drawing) return result(model, false, 'DRAWING_NOT_FOUND');
      return commit(model, { ...c, drawings: c.drawings.filter((old) => old.id !== drawing.id) }, 'drawing.delete');
    }
    case 'drawing.relocate': {
      const drawing = c.drawings.find((candidate) => candidate.id === action.drawingId);
      if (!drawing) return result(model, false, 'DRAWING_NOT_FOUND');
      if (!finiteIn(action.dx, -GEOMETRY_LIMITS.offset, GEOMETRY_LIMITS.offset) || !finiteIn(action.dy, -GEOMETRY_LIMITS.offset, GEOMETRY_LIMITS.offset)) return result(model, false, 'INVALID_INPUT');
      if (!placementValid(action.place)) return result(model, false, 'PLACEMENT_REQUIRED');
      // One offset for the whole drawing. Every point must stay inside the bound, or nothing moves.
      const shift = (point: Point): Point => ({ x: point.x + action.dx, y: point.y + action.dy });
      if (!drawingPoints(drawing).every(point => inBound(shift(point)))) return result(model, false, 'OUT_OF_BOUND');
      const place = Object.freeze({ ...action.place, rect: rectCopy(action.place.rect) });
      const moved: Drawing = 'points' in drawing
        ? Object.freeze({ ...drawing, points: Object.freeze(drawing.points.map(point => pointCopy(shift(point)))), rev: model.nextRev, place })
        : Object.freeze({ ...drawing, start: pointCopy(shift(drawing.start)), end: pointCopy(shift(drawing.end)), rev: model.nextRev, place });
      return commit(model, { ...c, drawings: c.drawings.map(old => old.id === drawing.id ? moved : old) }, 'drawing.relocate');
    }
    case 'description':
      if (!textFits(action.text, ANNOTATION_LIMITS.descriptionCharacters)) return result(model, false, 'TEXT_LIMIT');
      return action.text === c.description ? result(model) : commit(model, { ...c, description: action.text }, 'description');
    case 'clear':
      return c.drawings.length || c.notes.length ? commit(model, { drawings: [], notes: [], description: c.description }, 'clear') : result(model);
    case 'undo': {
      const entry = model.past[model.past.length - 1];
      return entry ? result(replace(model, { content: entry.before, past: Object.freeze(model.past.slice(0, -1)), future: Object.freeze([...model.future, entry]) }), true) : result(model);
    }
    case 'redo': {
      const entry = model.future[model.future.length - 1];
      return entry ? result(replace(model, { content: entry.after, future: Object.freeze(model.future.slice(0, -1)), past: Object.freeze([...model.past, entry]) }), true) : result(model);
    }
  }
}

/**
 * Adds successful location evidence to one already-kept local drawing. This is metadata, not another user edit: it does not
 * create history or change the drawing revision. The caller binds the result to the drawing, source and input-time view.
 * Matching retained snapshots are updated too, so undo/redo after a completed check restores the same verified drawing.
 */
export function attachVerifiedDrawingPlacement(model: AnnotationModel, drawingId: string, expectedRev: number, place: Placement): ModelResult {
  if (!/^d[1-9]\d{0,15}$/.test(drawingId) || !Number.isSafeInteger(expectedRev) || expectedRev < 1
    || !placementValid(place) || place.verified === false) return result(model, false, 'INVALID_INPUT');
  const current = model.content.drawings.find(drawing => drawing.id === drawingId);
  if (!current || current.rev !== expectedRev || current.place.verified !== false
    || current.place.gen !== place.gen || current.place.layoutEpoch !== place.layoutEpoch) return result(model);

  const verifiedPlace = Object.freeze({ ...place, verified: true, rect: rectCopy(place.rect) });
  const verifiedDrawing = Object.freeze({ ...current, place: verifiedPlace }) as Drawing;
  const updateContent = (content: AnnotationContent): AnnotationContent => {
    let changed = false;
    const drawings = content.drawings.map(drawing => {
      if (drawing.id !== drawingId || drawing.rev !== expectedRev || drawing.place.verified !== false) return drawing;
      changed = true;
      return verifiedDrawing;
    });
    return changed ? freezeContent({ ...content, drawings }) : content;
  };
  const content = updateContent(model.content);
  const updateHistory = (entries: readonly HistoryEntry[]): readonly HistoryEntry[] => {
    let changed = false;
    const updated = entries.map(entry => {
      const before = updateContent(entry.before), after = updateContent(entry.after);
      if (before === entry.before && after === entry.after) return entry;
      changed = true;
      return Object.freeze({ ...entry, before, after });
    });
    return changed ? Object.freeze(updated) : entries;
  };
  return result(replace(model, { content, past: updateHistory(model.past), future: updateHistory(model.future) }), true);
}

/** Summary only. A mark, a note draft or a description draft counts as content: nothing is exempt because it was delivered. */
export function annotationStatus(model: AnnotationModel): { readonly dirty: boolean; readonly canDeliver: boolean; readonly blockedBy: 'pending-note' | 'pending-gesture' | 'empty' | null } {
  const { content: c, pending: p } = model;
  // Drawings are no longer part of the product's feedback: stored drawings stay in MODEL but never count as content.
  const completed = !!(c.notes.length || c.description.trim());
  const pendingWork = p?.kind === 'note' ? !!p.text.trim() : p?.kind === 'eraser' ? !!p.ids.length : !!p;
  return Object.freeze({ dirty: completed || pendingWork, canDeliver: completed && !p,
    blockedBy: p ? p.kind === 'note' ? 'pending-note' : 'pending-gesture' : completed ? null : 'empty' });
}
/** Topmost first, in document coordinates. Notes use an anchor marker; drawings use their stroke tolerance. */
export function hitTestAnnotations(model: AnnotationModel, point: Point, tolerance = 4): readonly string[] {
  if (!inBound(point) || !finiteIn(tolerance, 0, 128)) throw new RangeError('HIT_INPUT_INVALID');
  const notes = [...model.content.notes].reverse().filter((note) => Math.hypot(point.x - note.position.x, point.y - note.position.y) <= 12 + tolerance);
  const drawings = [...model.content.drawings].reverse().filter((drawing) => hitDrawing(drawing, point, tolerance));
  return Object.freeze([...notes.map((note) => note.id), ...drawings.map((drawing) => drawing.id)]);
}
