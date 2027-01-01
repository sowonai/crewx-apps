import { describe, expect, it } from 'vitest';
import { ANNOTATION_LIMITS, applyAnnotation, annotationStatus, attachVerifiedDrawingPlacement, createAnnotationModel, DOCUMENT_BOUND, placementValid, retainedUsage, type AnnotationAction,
  type AnnotationModel, type CaptureMetadata, type Placement } from './annotation-model';

const metadata = (overrides: Partial<CaptureMetadata> = {}): CaptureMetadata => ({
  sourceId: 'source-1', documentId: 'doc-1', documentName: 'arch.html', documentVersion: null, ...overrides,
});
const place = (overrides: Partial<Placement> = {}): Placement => ({
  gen: 1, layoutEpoch: 0, anchorId: 'anc-1', rect: { x: 100, y: 500, width: 200, height: 40 }, ...overrides,
});
const style = { color: '#dc2626', width: 5 };
function run(model: AnnotationModel, action: AnnotationAction): AnnotationModel {
  const result = applyAnnotation(model, action);
  expect(result.reason, JSON.stringify(action)).toBeNull();
  return result.model;
}
function addNote(model: AnnotationModel, position = { x: 120, y: 520 }, text = 'hello'): AnnotationModel {
  return run(run(run(model, { type: 'note.begin', position, place: place() }), { type: 'note.text', text }), { type: 'gesture.commit' });
}
function addStroke(model: AnnotationModel, points = [{ x: 10, y: 10 }, { x: 60, y: 40 }]): AnnotationModel {
  return run(run(run(model, { type: 'stroke.begin', kind: 'pen', point: points[0], style }), { type: 'stroke.point', point: points[1] }),
    { type: 'gesture.commit', place: place({ anchorId: 'anc-stroke' }) });
}
function addLocalStroke(model: AnnotationModel): AnnotationModel {
  return run(run(run(model, { type: 'stroke.begin', kind: 'pen', point: { x: 10, y: 10 }, style }), { type: 'stroke.point', point: { x: 60, y: 40 } }),
    { type: 'gesture.commit', place: place({ anchorId: 'local-d1', rect: { x: 10, y: 10, width: 50, height: 30 }, verified: false }) });
}

describe('document-coordinate MODEL', () => {
  it('creates a source without any viewport geometry, with the revision counter at 1', () => {
    const model = createAnnotationModel(metadata());
    expect(model.source.metadata).not.toHaveProperty('logicalSize');
    expect(model.nextRev).toBe(1);
    expect(DOCUMENT_BOUND).toEqual({ width: 8192, height: 32768 });
  });
  it('refuses unusable metadata before any state exists', () => {
    expect(() => createAnnotationModel(metadata({ sourceId: '   ' }))).toThrow(RangeError);
    expect(() => createAnnotationModel(metadata({ documentId: '' }))).toThrow(RangeError);
  });
  it('refuses a new note or stroke that has no verified placement', () => {
    const begun = applyAnnotation(createAnnotationModel(metadata()), { type: 'note.begin', position: { x: 1, y: 1 } });
    expect(begun.reason?.code).toBe('PLACEMENT_REQUIRED');
    const drawn = run(createAnnotationModel(metadata()), { type: 'stroke.begin', kind: 'pen', point: { x: 1, y: 1 }, style });
    expect(applyAnnotation(drawn, { type: 'gesture.commit' }).reason?.code).toBe('PLACEMENT_REQUIRED');
    // The refused gesture is still pending, so nothing is lost and the caller can supply a placement.
    expect(applyAnnotation(drawn, { type: 'gesture.commit' }).model.pending).not.toBeNull();
  });
  it('stamps every committed mark with its placement and a revision that never repeats', () => {
    const model = addStroke(addNote(createAnnotationModel(metadata())));
    expect(model.content.notes[0]).toMatchObject({ id: 'n1', rev: 1, place: place() });
    expect(model.content.drawings[0]).toMatchObject({ id: 'd1', place: place({ anchorId: 'anc-stroke' }) });
    expect(model.content.drawings[0].rev).toBeGreaterThan(model.content.notes[0].rev);
    expect(model.nextRev).toBe(model.content.drawings[0].rev + 1);
  });
  it('attaches verified placement to one local drawing without adding an edit or revision, and keeps it through undo/redo', () => {
    const local = addLocalStroke(addNote(createAnnotationModel(metadata())));
    const drawing = local.content.drawings[0], nextPlace = place({ anchorId: 'anc-verified', rect: drawing.place.rect });
    const checked = attachVerifiedDrawingPlacement(local, drawing.id, drawing.rev, nextPlace);
    expect(checked.reason).toBeNull();
    expect(checked.changed).toBe(true);
    expect(checked.model.past).toHaveLength(local.past.length);
    expect(checked.model.nextRev).toBe(local.nextRev);
    expect(retainedUsage(checked.model)).toEqual(retainedUsage(local));
    expect(checked.model.content.drawings[0]).toMatchObject({ id: drawing.id, rev: drawing.rev, place: { ...nextPlace, verified: true } });
    expect(checked.model.content.notes).toBe(local.content.notes);
    const undone = run(checked.model, { type: 'undo' });
    const redone = run(undone, { type: 'redo' });
    expect(redone.content.drawings[0].place).toMatchObject({ anchorId: 'anc-verified', verified: true });
  });
  it('ignores stale placement evidence after a drawing was changed or removed', () => {
    const local = addLocalStroke(createAnnotationModel(metadata())), drawing = local.content.drawings[0];
    const relocated = run(local, { type: 'drawing.relocate', drawingId: drawing.id, dx: 5, dy: 5, place: place({ anchorId: 'anc-relocated' }) });
    const stale = attachVerifiedDrawingPlacement(relocated, drawing.id, drawing.rev, place({ anchorId: 'anc-late' }));
    expect(stale.changed).toBe(false);
    expect(stale.model).toBe(relocated);
    const deleted = run(local, { type: 'drawing.delete', drawingId: drawing.id });
    const late = attachVerifiedDrawingPlacement(deleted, drawing.id, drawing.rev, place({ anchorId: 'anc-late' }));
    expect(late.changed).toBe(false);
    expect(late.model).toBe(deleted);
  });
  it('keeps the same revision after undo and redo, so an old ACK matches only the object it named', () => {
    const noted = addNote(createAnnotationModel(metadata()));
    const edited = run(run(noted, { type: 'note.begin', position: noted.content.notes[0].position, noteId: 'n1' }), { type: 'note.text', text: 'edited' });
    const committed = run(edited, { type: 'gesture.commit' });
    expect(committed.content.notes[0].rev).toBeGreaterThan(noted.content.notes[0].rev);
    const undone = run(committed, { type: 'undo' });
    expect(undone.content.notes[0].rev).toBe(noted.content.notes[0].rev);
    const redone = run(undone, { type: 'redo' });
    expect(redone.content.notes[0].rev).toBe(committed.content.notes[0].rev);
  });
  it('refuses a point outside the fixed bound and keeps the draft', () => {
    const result = applyAnnotation(createAnnotationModel(metadata()), { type: 'stroke.begin', kind: 'pen', point: { x: 8193, y: 1 }, style });
    expect(result.reason?.code).toBe('OUT_OF_BOUND');
    expect(result.model.pending).toBeNull();
    expect(applyAnnotation(createAnnotationModel(metadata()), { type: 'note.begin', position: { x: 1, y: 32769 }, place: place() }).reason?.code).toBe('OUT_OF_BOUND');
  });
  it('edits note text without moving the verified target or its placement', () => {
    const noted = addNote(createAnnotationModel(metadata()));
    const before = noted.content.notes[0];
    const edited = run(run(run(noted, { type: 'note.begin', position: { x: 0, y: 0 }, noteId: 'n1' }), { type: 'note.text', text: 'changed' }),
      { type: 'gesture.commit' });
    expect(edited.content.notes[0]).toMatchObject({ text: 'changed', position: before.position, place: before.place });
    expect(edited.content.notes[0].rev).toBeGreaterThan(before.rev);
  });
  it('reattaches a note to a chosen point with a new placement, keeps its id and text, and undo restores the old state', () => {
    const noted = addNote(createAnnotationModel(metadata()));
    const next = place({ anchorId: 'anc-new', gen: 2, rect: { x: 300, y: 900, width: 80, height: 20 } });
    const moved = run(noted, { type: 'note.reattach', noteId: 'n1', position: { x: 310, y: 905 }, place: next });
    expect(moved.content.notes[0]).toMatchObject({ id: 'n1', number: 1, text: 'hello', position: { x: 310, y: 905 }, place: next });
    expect(moved.past.length).toBe(noted.past.length + 1);
    const undone = run(moved, { type: 'undo' });
    expect(undone.content.notes[0]).toMatchObject({ position: { x: 120, y: 520 }, place: place() });
  });
  it('moves a whole drawing by one offset, refuses an offset that leaves the bound, and undoes it', () => {
    const drawn = addStroke(createAnnotationModel(metadata()));
    const moved = run(drawn, { type: 'drawing.relocate', drawingId: 'd1', dx: 100, dy: 50, place: place({ anchorId: 'anc-moved' }) });
    expect(moved.content.drawings[0]).toMatchObject({ points: [{ x: 110, y: 60 }, { x: 160, y: 90 }] });
    const refused = applyAnnotation(drawn, { type: 'drawing.relocate', drawingId: 'd1', dx: 9000, dy: 0, place: place() });
    expect(refused.reason?.code).toBe('OUT_OF_BOUND');
    const undone = run(moved, { type: 'undo' }).content.drawings[0];
    expect('points' in undone && undone.points[0]).toEqual({ x: 10, y: 10 });
  });
  it('deletes a drawing as an undoable step', () => {
    const drawn = addStroke(createAnnotationModel(metadata()));
    const deleted = run(drawn, { type: 'drawing.delete', drawingId: 'd1' });
    expect(deleted.content.drawings).toHaveLength(0);
    expect(run(deleted, { type: 'undo' }).content.drawings).toHaveLength(1);
    expect(applyAnnotation(deleted, { type: 'drawing.delete', drawingId: 'd1' }).reason?.code).toBe('DRAWING_NOT_FOUND');
  });
  it('reports content as dirty for any mark or draft, with no exemption for an earlier delivery', () => {
    const empty = createAnnotationModel(metadata());
    expect(annotationStatus(empty)).toMatchObject({ dirty: false, canDeliver: false, blockedBy: 'empty' });
    expect(annotationStatus(addNote(empty)).dirty).toBe(true);
    expect(annotationStatus(addNote(empty)).canDeliver).toBe(true);
  });
  it('accepts only complete, finite placement evidence', () => {
    expect(placementValid(place())).toBe(true);
    expect(placementValid(place({ gen: -1 }))).toBe(false);
    expect(placementValid(place({ anchorId: 'bad id' }))).toBe(false);
    expect(placementValid(place({ layoutEpoch: 1.5 }))).toBe(false);
    expect(placementValid(place({ rect: { x: 0, y: 0, width: Number.NaN, height: 1 } }))).toBe(false);
    expect(placementValid(null)).toBe(false);
  });
});

describe('bounded history, caps, numbering and raw drafts', () => {
  it('never reuses a note number after delete, undo or clear', () => {
    let model = addNote(createAnnotationModel(metadata()), { x: 120, y: 520 }, 'first');
    model = run(model, { type: 'note.delete', noteId: model.content.notes[0].id });
    model = run(model, { type: 'undo' });
    model = addNote(model, { x: 300, y: 520 }, 'second');
    expect(model.content.notes.map(note => note.number)).toEqual([1, 2]);
    model = run(model, { type: 'clear' });
    model = addNote(model, { x: 300, y: 520 }, 'third');
    expect(model.content.notes.map(note => note.number)).toEqual([3]);
  });
  it('keeps an eraser sweep undoable, and erases only the drawing the sweep touched', () => {
    let model = addStroke(createAnnotationModel(metadata()), [{ x: 10, y: 10 }, { x: 60, y: 40 }]);
    const drawn = model.content.drawings[0].id;
    model = addStroke(model, [{ x: 500, y: 500 }, { x: 540, y: 520 }]);
    model = run(model, { type: 'eraser.begin', point: { x: 12, y: 11 }, radius: 4 });
    model = run(model, { type: 'eraser.to', point: { x: 58, y: 38 } });
    model = run(model, { type: 'gesture.commit' });
    expect(model.content.drawings.map(drawing => drawing.id)).not.toContain(drawn);
    expect(model.content.drawings).toHaveLength(1);
    model = run(model, { type: 'undo' });
    expect(model.content.drawings.map(drawing => drawing.id)).toContain(drawn);
    expect(model.content.drawings).toHaveLength(2);
  });
  it('drags a paper only inside the bound, never moves the pinned target, and cancels a drag without a change', () => {
    const noted = addNote(createAnnotationModel(metadata()), { x: 120, y: 520 }, 'paper');
    const id = noted.content.notes[0].id;
    let model = run(noted, { type: 'note.paper.begin', noteId: id });
    model = run(model, { type: 'note.paper.position', paper: { x: 9_000, y: -50 } });
    model = run(model, { type: 'gesture.commit' });
    const moved = model.content.notes[0];
    expect(moved.position).toEqual({ x: 120, y: 520 });
    expect(moved.paper!.x).toBeGreaterThanOrEqual(0);
    expect(moved.paper!.x).toBeLessThanOrEqual(DOCUMENT_BOUND.width);
    expect(moved.paper!.y).toBeGreaterThanOrEqual(0);
    const cancelled = run(run(noted, { type: 'note.paper.begin', noteId: id }), { type: 'gesture.cancel' });
    expect(cancelled.content).toEqual(noted.content);
    expect(cancelled.past).toHaveLength(noted.past.length);
  });
  it('a blank new note that is cancelled leaves no number, no history and no draft', () => {
    let model = run(createAnnotationModel(metadata()), { type: 'note.begin', position: { x: 120, y: 520 }, place: place() });
    model = run(model, { type: 'gesture.cancel' });
    expect(model.pending).toBeNull();
    expect(model.past).toHaveLength(0);
    expect(model.nextNoteNumber).toBe(1);
  });
  it('stops at the item caps with the reason, keeping the pending draft and the existing work', () => {
    let model = createAnnotationModel(metadata());
    for (let index = 0; index < ANNOTATION_LIMITS.notes; index += 1) model = addNote(model, { x: 120, y: 520 }, `note ${index}`);
    const refusedNote = applyAnnotation(model, { type: 'note.begin', position: { x: 120, y: 520 }, place: place() });
    expect(refusedNote.reason?.code).toBe('NOTE_LIMIT');
    expect(refusedNote.model.content.notes).toHaveLength(ANNOTATION_LIMITS.notes);
    let drawings = createAnnotationModel(metadata());
    for (let index = 0; index < ANNOTATION_LIMITS.drawings; index += 1) drawings = addStroke(drawings, [{ x: 10, y: 10 }, { x: 20, y: 20 }]);
    expect(applyAnnotation(drawings, { type: 'stroke.begin', kind: 'pen', point: { x: 1, y: 1 }, style }).reason?.code).toBe('DRAWING_LIMIT');
    let stroke = run(createAnnotationModel(metadata()), { type: 'stroke.begin', kind: 'pen', point: { x: 1, y: 1 }, style });
    for (let index = 1; index < ANNOTATION_LIMITS.pointsPerStroke; index += 1) stroke = run(stroke, { type: 'stroke.point', point: { x: 1 + index, y: 1 } });
    const refusedPoint = applyAnnotation(stroke, { type: 'stroke.point', point: { x: 5_000, y: 5 } });
    expect(refusedPoint.reason?.code).toBe('POINT_LIMIT');
    expect(refusedPoint.model.pending).toEqual(stroke.pending);
    const draft = run(run(createAnnotationModel(metadata()), { type: 'note.begin', position: { x: 120, y: 520 }, place: place() }),
      { type: 'note.text', text: 'short draft' });
    const tooLong = applyAnnotation(draft, { type: 'note.text', text: 'x'.repeat(ANNOTATION_LIMITS.noteCharacters + 1) });
    expect(tooLong.reason?.code).toBe('TEXT_LIMIT');
    expect(tooLong.model.pending).toMatchObject({ kind: 'note', text: 'short draft' });
  });
  it('refuses every other change while a raw note draft is open, so the draft is never discarded', () => {
    let model = addNote(createAnnotationModel(metadata()), { x: 120, y: 520 }, 'kept');
    model = run(model, { type: 'note.begin', position: { x: 300, y: 520 }, place: place({ anchorId: 'anc-2' }) });
    model = run(model, { type: 'note.text', text: 'raw draft' });
    for (const action of [{ type: 'note.delete', noteId: model.content.notes[0].id }, { type: 'description', text: 'overall' },
      { type: 'clear' }, { type: 'undo' }, { type: 'redo' }] as const) {
      const refused = applyAnnotation(model, action);
      expect(refused.reason?.code, action.type).toBe('PENDING_GESTURE');
      expect(refused.model.pending, action.type).toMatchObject({ kind: 'note', text: 'raw draft' });
      expect(refused.model.content, action.type).toEqual(model.content);
    }
    model = run(model, { type: 'gesture.commit' });
    expect(model.pending).toBeNull();
    expect(model.content.notes.map(note => note.text)).toEqual(['kept', 'raw draft']);
  });
  it('keeps every edit undoable past the history limit: the oldest undo entry is evicted, and a new edit is never locked out', () => {
    let model = createAnnotationModel(metadata());
    // 160 committed edits (a stroke, then its deletion) exceed the 100-entry undo history.
    for (let cycle = 0; cycle < 80; cycle += 1) {
      model = addStroke(model, [{ x: 10 + cycle, y: 10 }, { x: 60, y: 40 }]);
      model = run(model, { type: 'drawing.delete', drawingId: model.content.drawings[0].id });
    }
    expect(model.past).toHaveLength(ANNOTATION_LIMITS.history);
    expect(model.content.drawings).toHaveLength(0);
    const edited = addStroke(model, [{ x: 5, y: 5 }, { x: 6, y: 6 }]);
    expect(edited.content.drawings).toHaveLength(1);
    expect(edited.past).toHaveLength(ANNOTATION_LIMITS.history);
    // Undo reaches the newest 100 states and stops there, and a branch after undo keeps numbering and discards the redo stack.
    let undone = edited;
    for (let step = 0; step < ANNOTATION_LIMITS.history; step += 1) undone = run(undone, { type: 'undo' });
    expect(undone.past).toHaveLength(0);
    expect(run(undone, { type: 'undo' }).past).toHaveLength(0);
    const branched = addStroke(undone, [{ x: 7, y: 7 }, { x: 8, y: 8 }]);
    expect(branched.future).toHaveLength(0);
    expect(branched.nextDrawingNumber).toBeGreaterThan(edited.nextDrawingNumber - 1);
  });
});

