import { drawingBounds, finiteIn, GEOMETRY_LIMITS, type Point, type Rect } from './annotation-geometry';
import type { Drawing, Placement, StickyNote } from './annotation-model';

/**
 * Derived placement. Nothing here is stored: a mark's `place` is evidence from the time it was verified, and whether it is still
 * placed is decided from the live measurement each time it is exported. Display continuity is tracked separately by the editor.
 */
export type PlacementState = 'placed' | 'offscreen' | 'uncertain';
export type UncertainReason = 'unmeasured' | 'released' | 'reloaded' | 'layout-changed' | 'moved' | 'unsupported-target' | 'detached' | 'limit' | 'unavailable';
/** A document-coordinate window: the visible viewport at the time of a measurement. */
export interface ViewWindow { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
export interface AnchorReading { readonly rect: Rect | null; readonly status: PlacementState; readonly reason: UncertainReason | null }
/** The advisory bridge reading the App relies on. `fresh` is false when the last valid sample is older than 500 ms. */
export interface Measurement {
  /** App document-load generation. A refresh or a new source increments it. */
  readonly gen: number;
  readonly layoutEpoch: number;
  readonly view: ViewWindow;
  /** Viewport-relative anchor readings from the latest sample, keyed by anchorId. */
  readonly anchors: ReadonlyMap<string, AnchorReading>;
  /** Anchors the producer released (an earlier watch omitted them): a mark on one needs a new place, not a wait. */
  readonly released?: ReadonlySet<string>;
  readonly fresh: boolean;
}
export interface Verdict {
  readonly state: PlacementState;
  readonly reason: UncertainReason | null;
  /** Drawings: how much of the mark's bounds is inside the view. Notes: 'full' when the pin is in view. */
  readonly visible: 'full' | 'partial' | 'none';
}
const UNCERTAIN = (reason: UncertainReason): Verdict => Object.freeze({ state: 'uncertain', reason, visible: 'none' });
/** Tolerance for comparing a re-measured anchor with its verified rect (CSS px). */
const RECT_TOLERANCE = 1;

/** Common preconditions for any mark: a fresh measurement from this generation, with the same layout the mark was verified in. */
function baseline(place: { gen: number; layoutEpoch: number; verified?: boolean }, measurement: Measurement | null): UncertainReason | null {
  if (!measurement) return 'unmeasured';
  if (place.gen !== measurement.gen) return 'reloaded';
  if (place.layoutEpoch !== measurement.layoutEpoch) return 'layout-changed';
  if (place.verified === false || !measurement.fresh) return 'unmeasured';
  return null;
}
function inView(point: Point, view: ViewWindow): boolean {
  return point.x >= view.x && point.x <= view.x + view.width && point.y >= view.y && point.y <= view.y + view.height;
}
/**
 * The element a mark was verified on must still be measured where it was verified. A mark on an element that moved, detached,
 * became unsupported or was released is uncertain: its target is not known to be where it was drawn.
 */
function anchorReason(place: { readonly anchorId: string; readonly rect: Rect }, measurement: Measurement): UncertainReason | null {
  const reading = measurement.anchors.get(place.anchorId);
  if (!reading) return measurement.released?.has(place.anchorId) ? 'released' : 'unmeasured';
  if (reading.status === 'uncertain') return reading.reason ?? 'unavailable';
  if (!reading.rect) return 'detached';
  const { view } = measurement, verified = place.rect;
  const docX = reading.rect.x + view.x, docY = reading.rect.y + view.y;
  if (Math.abs(docX - verified.x) > RECT_TOLERANCE || Math.abs(docY - verified.y) > RECT_TOLERANCE
    || Math.abs(reading.rect.width - verified.width) > RECT_TOLERANCE || Math.abs(reading.rect.height - verified.height) > RECT_TOLERANCE) {
    return 'moved';
  }
  return null;
}
/** A note's pin is placed when its anchor is still measured where it was verified; the pin itself is in or out of the view. */
export function noteVerdict(note: Pick<StickyNote, 'position' | 'place'>, measurement: Measurement | null): Verdict {
  const reason = baseline(note.place, measurement);
  if (reason || !measurement) return UNCERTAIN(reason ?? 'unmeasured');
  const anchored = anchorReason(note.place, measurement);
  if (anchored) return UNCERTAIN(anchored);
  const { view } = measurement;
  return inView(note.position, view)
    ? Object.freeze({ state: 'placed', reason: null, visible: 'full' })
    : Object.freeze({ state: 'offscreen', reason: null, visible: 'none' });
}
/** A drawing is placed by its verified region; it is visible in full, partly, or not at all in the view. */
export function drawingVerdict(drawing: Drawing, measurement: Measurement | null): Verdict {
  const reason = baseline(drawing.place, measurement);
  if (reason || !measurement) return UNCERTAIN(reason ?? 'unmeasured');
  // A drawing is only as current as its anchor: a target that moves without any DOM change (an animation, say) is uncertain.
  const anchored = anchorReason(drawing.place, measurement);
  if (anchored) return UNCERTAIN(anchored);
  const bounds = drawingBounds(drawing);
  const { view } = measurement;
  const left = Math.max(bounds.x, view.x), top = Math.max(bounds.y, view.y);
  const right = Math.min(bounds.x + bounds.width, view.x + view.width), bottom = Math.min(bounds.y + bounds.height, view.y + view.height);
  if (right < left || bottom < top) return Object.freeze({ state: 'offscreen', reason: null, visible: 'none' });
  const full = bounds.x >= view.x && bounds.y >= view.y && bounds.x + bounds.width <= view.x + view.width && bounds.y + bounds.height <= view.y + view.height;
  return Object.freeze({ state: 'placed', reason: null, visible: full ? 'full' : 'partial' });
}
/**
 * Keeps the last document-coordinate rendering through a short measurement gap. This is display continuity only: callers that
 * capture or summarize placement must continue to use noteVerdict/drawingVerdict, which remain uncertain until evidence returns.
 */
/**
 * A fresh reading for the same verified anchor can move the editor's visual with its target. This offset is display-only: it
 * never changes `place` or relaxes the strict verdict used by feedback summaries and image export. Null means keep the editor's
 * previous display offset.
 */
export function currentAnchorOffset(place: Placement, measurement: Measurement | null): { readonly x: number; readonly y: number } | null {
  if (!measurement || !measurement.fresh || place.verified === false || place.gen !== measurement.gen) return null;
  const reading = measurement.anchors.get(place.anchorId);
  // The producer keeps a fresh rect for layout-changed anchors but labels it uncertain for delivery. That rect can move the local
  // display with the same anchor; it still cannot make the strict placement verdict or export certain.
  if (!reading?.rect || (reading.status === 'uncertain' && reading.reason !== 'layout-changed')) return null;
  const x = reading.rect.x + measurement.view.x - place.rect.x;
  const y = reading.rect.y + measurement.view.y - place.rect.y;
  if (!finiteIn(x, -GEOMETRY_LIMITS.offset, GEOMETRY_LIMITS.offset) || !finiteIn(y, -GEOMETRY_LIMITS.offset, GEOMETRY_LIMITS.offset)) return null;
  return Object.freeze({ x, y });
}
/** The UI and the list say the same thing for every reason; the copy keys are chosen here. */
export const UNCERTAIN_REASONS: readonly UncertainReason[] = Object.freeze(['unmeasured', 'released', 'reloaded', 'layout-changed', 'moved', 'unsupported-target', 'detached', 'limit', 'unavailable']);
