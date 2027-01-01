import { describe, expect, it } from 'vitest';
import type { Drawing, Placement, StickyNote } from './annotation-model';
import { currentAnchorOffset, drawingVerdict, noteVerdict, type AnchorReading, type Measurement } from './annotation-placement';
import { clampCardOrigin } from './annotation-presentation';

const place = (overrides: Partial<Placement> = {}): Placement => ({ gen: 1, layoutEpoch: 3, anchorId: 'a1',
  rect: { x: 100, y: 500, width: 200, height: 40 }, ...overrides });
const note = (overrides: Partial<StickyNote> = {}): StickyNote => ({ id: 'n1', rev: 1, number: 1, text: 't',
  position: { x: 120, y: 520 }, place: place(), ...overrides });
const stroke = (points: { x: number; y: number }[], width = 4): Drawing => ({ id: 'd1', rev: 2, place: place({ anchorId: 'a2' }),
  kind: 'pen', color: '#000000', width, points: Object.freeze(points) });
/** A reading for the note's anchor at a given scroll position: the anchor's viewport rect is its document rect minus the scroll. */
function measurement(scrollY: number, anchors: Record<string, AnchorReading> = { a1: { rect: { x: 100, y: 500 - scrollY, width: 200, height: 40 }, status: 'placed', reason: null } },
  overrides: Partial<Measurement> = {}): Measurement {
  return { gen: 1, layoutEpoch: 3, view: { x: 0, y: scrollY, width: 800, height: 600 }, anchors: new Map(Object.entries(anchors)), fresh: true, ...overrides };
}

describe('placement is derived from live evidence and never stored', () => {
  it('a note is placed while its anchor is measured where it was verified and its pin is in view', () => {
    expect(noteVerdict(note(), measurement(0))).toEqual({ state: 'placed', reason: null, visible: 'full' });
    expect(noteVerdict(note(), measurement(400))).toEqual({ state: 'placed', reason: null, visible: 'full' });
  });
  it('a note whose pin is above or below the view is offscreen, not uncertain', () => {
    expect(noteVerdict(note(), measurement(600)).state).toBe('offscreen');
  });
  it('a refresh (new generation) makes the note uncertain without touching it', () => {
    expect(noteVerdict(note(), measurement(0, undefined, { gen: 2 }))).toMatchObject({ state: 'uncertain', reason: 'reloaded' });
  });
  it('a layout change makes the note uncertain, and so does a stale or missing reading', () => {
    expect(noteVerdict(note(), measurement(0, undefined, { layoutEpoch: 4 }))).toMatchObject({ state: 'uncertain', reason: 'layout-changed' });
    expect(noteVerdict(note(), measurement(0, undefined, { fresh: false }))).toMatchObject({ state: 'uncertain', reason: 'unmeasured' });
    expect(noteVerdict(note(), measurement(0, {}))).toMatchObject({ state: 'uncertain', reason: 'unmeasured' });
    expect(noteVerdict(note(), null)).toMatchObject({ state: 'uncertain', reason: 'unmeasured' });
  });
  it('a node that moved in the document is uncertain, even without a layout epoch change', () => {
    const moved = measurement(0, { a1: { rect: { x: 100, y: 540, width: 200, height: 40 }, status: 'placed', reason: null } });
    expect(noteVerdict(note(), moved)).toMatchObject({ state: 'uncertain', reason: 'moved' });
    // A sub-pixel difference is rounding, not movement.
    const rounded = measurement(0, { a1: { rect: { x: 100.4, y: 499.6, width: 200, height: 40 }, status: 'placed', reason: null } });
    expect(noteVerdict(note(), rounded).state).toBe('placed');
  });
  it('the producer reporting a target uncertain carries its own reason through', () => {
    const fixed = measurement(0, { a1: { rect: null, status: 'uncertain', reason: 'unsupported-target' } });
    expect(noteVerdict(note(), fixed)).toMatchObject({ state: 'uncertain', reason: 'unsupported-target' });
  });
  it('a drawing is fully visible, partly visible, or offscreen, and uncertain with the same evidence rules', () => {
    // A drawing is placed on its own anchor, which is read at the same rectangle as the note's anchor in this fixture.
    const both = (scrollY: number, overrides: Partial<Measurement> = {}) => measurement(scrollY, { a1: { rect: { x: 100, y: 500 - scrollY, width: 200, height: 40 }, status: 'placed', reason: null },
      a2: { rect: { x: 100, y: 500 - scrollY, width: 200, height: 40 }, status: 'placed', reason: null } }, overrides);
    const inside = stroke([{ x: 100, y: 100 }, { x: 200, y: 150 }]);
    expect(drawingVerdict(inside, both(0))).toEqual({ state: 'placed', reason: null, visible: 'full' });
    const partly = stroke([{ x: 100, y: 580 }, { x: 200, y: 700 }]);
    expect(drawingVerdict(partly, both(0)).visible).toBe('partial');
    const far = stroke([{ x: 100, y: 2000 }, { x: 200, y: 2100 }]);
    expect(drawingVerdict(far, both(0))).toMatchObject({ state: 'offscreen', visible: 'none' });
    expect(drawingVerdict(inside, both(0, { layoutEpoch: 9 }))).toMatchObject({ state: 'uncertain', reason: 'layout-changed' });
  });
  it('a drawing whose anchor moved without any DOM change is uncertain, and one with no reading for its anchor is unmeasured', () => {
    const inside = stroke([{ x: 100, y: 100 }, { x: 200, y: 150 }]);
    // The target moved 60 px (for example by a delayed CSS animation) while the drawing's region stayed where it was.
    const moved = measurement(0, { a2: { rect: { x: 100, y: 560, width: 200, height: 40 }, status: 'placed', reason: null } });
    expect(drawingVerdict(inside, moved)).toMatchObject({ state: 'uncertain', reason: 'moved' });
    expect(drawingVerdict(inside, measurement(0, {}))).toMatchObject({ state: 'uncertain', reason: 'unmeasured' });
    expect(drawingVerdict(inside, measurement(0, {}, { released: new Set(['a2']) }))).toMatchObject({ state: 'uncertain', reason: 'released' });
  });
  it('uses a fresh same-anchor reading for editor display without upgrading its strict placement verdict', () => {
    const drawing = stroke([{ x: 100, y: 500 }, { x: 180, y: 520 }]);
    const moved = measurement(0, { a2: { rect: { x: 130, y: 560, width: 200, height: 40 }, status: 'uncertain', reason: 'layout-changed' } }, { layoutEpoch: 4 });
    expect(currentAnchorOffset(drawing.place, moved)).toEqual({ x: 30, y: 60 });
    expect(drawingVerdict(drawing, moved)).toMatchObject({ state: 'uncertain', reason: 'layout-changed' });
    expect(currentAnchorOffset(drawing.place, { ...moved, fresh: false })).toBeNull();
    expect(currentAnchorOffset(drawing.place, { ...moved, anchors: new Map() })).toBeNull();
    expect(currentAnchorOffset(drawing.place, null)).toBeNull();
  });
  it('the drawing extent includes half its stroke width, so an edge touching the view is partly visible', () => {
    const edge = stroke([{ x: 100, y: 0 }, { x: 200, y: 0 }], 10);
    const onAnchor = measurement(0, { a2: { rect: { x: 100, y: 500, width: 200, height: 40 }, status: 'placed', reason: null } });
    expect(drawingVerdict(edge, onAnchor).visible).toBe('partial');
  });
});

describe('a card keeps readable inside its view with one shared clamp', () => {
  it('keeps a card that would leave the view inside it, and leaves a card that fits unchanged', () => {
    expect(clampCardOrigin({ x: 700, y: 550 }, { width: 220, height: 200 }, { width: 800, height: 600 }, 4)).toEqual({ x: 576, y: 396 });
    expect(clampCardOrigin({ x: 40, y: 60 }, { width: 220, height: 200 }, { width: 800, height: 600 }, 4)).toEqual({ x: 40, y: 60 });
    expect(clampCardOrigin({ x: -30, y: -30 }, { width: 180, height: 214 }, { width: 800, height: 600 }, 0)).toEqual({ x: 0, y: 0 });
  });
});
