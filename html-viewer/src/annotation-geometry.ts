import type { Drawing } from './annotation-model';

/** All editor points are original-capture logical units, never device pixels. */
export interface Point { readonly x: number; readonly y: number }
export interface Size { readonly width: number; readonly height: number }
export interface Rect extends Point, Size {}
/** rect and pan are CSS pixels. fitScale * zoom is CSS pixels per logical unit. */
export interface ViewTransform {
  readonly rect: { readonly left: number; readonly top: number };
  readonly fitScale: number;
  readonly zoom: number;
  readonly pan: Point;
}

export const GEOMETRY_LIMITS = Object.freeze({ dimension: 32_768, offset: 1_000_000, scaleMin: 0.001, scaleMax: 100 });
export function finiteIn(value: number, min: number, max: number): boolean {
  return Number.isFinite(value) && value >= min && value <= max;
}
export function validSize(size: Size): boolean {
  return finiteIn(size.width, 1, GEOMETRY_LIMITS.dimension) && finiteIn(size.height, 1, GEOMETRY_LIMITS.dimension);
}
export function pointInImage(point: Point, size: Size): boolean {
  return finiteIn(point.x, 0, size.width) && finiteIn(point.y, 0, size.height);
}
function checkPoint(point: Point): void {
  if (!finiteIn(point.x, -GEOMETRY_LIMITS.offset, GEOMETRY_LIMITS.offset)
    || !finiteIn(point.y, -GEOMETRY_LIMITS.offset, GEOMETRY_LIMITS.offset)) throw new RangeError('POINT_OUT_OF_RANGE');
}
function scaleOf(view: ViewTransform): number {
  checkPoint({ x: view.rect.left, y: view.rect.top });
  checkPoint(view.pan);
  if (![view.fitScale, view.zoom].every((value) => finiteIn(value, GEOMETRY_LIMITS.scaleMin, GEOMETRY_LIMITS.scaleMax))) {
    throw new RangeError('SCALE_OUT_OF_RANGE');
  }
  return view.fitScale * view.zoom;
}
/** Inverse of logicalToClient. Do not multiply PointerEvent.clientX/Y by DPR. */
export function clientToLogical(client: Point, view: ViewTransform): Point {
  checkPoint(client);
  const scale = scaleOf(view);
  const point = { x: (client.x - view.rect.left - view.pan.x) / scale, y: (client.y - view.rect.top - view.pan.y) / scale };
  checkPoint(point);
  return Object.freeze(point);
}
export function logicalToClient(point: Point, view: ViewTransform): Point {
  checkPoint(point);
  const scale = scaleOf(view);
  const client = { x: view.rect.left + view.pan.x + point.x * scale, y: view.rect.top + view.pan.y + point.y * scale };
  checkPoint(client);
  return Object.freeze(client);
}
/** Use actual capture sizes (including pixel rounding), not another view/DPR transform. */
export function logicalToPixels(point: Point, logical: Size, pixels: Size): Point {
  if (!validSize(logical) || !validSize(pixels) || !pointInImage(point, logical)) throw new RangeError('PIXEL_MAPPING_INVALID');
  return Object.freeze({ x: point.x * pixels.width / logical.width, y: point.y * pixels.height / logical.height });
}
export function pixelsToLogical(point: Point, logical: Size, pixels: Size): Point {
  if (!validSize(logical) || !validSize(pixels) || !pointInImage(point, pixels)) throw new RangeError('PIXEL_MAPPING_INVALID');
  return Object.freeze({ x: point.x * logical.width / pixels.width, y: point.y * logical.height / pixels.height });
}

function pointDistanceSquared(point: Point, a: Point, b: Point): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const denominator = dx * dx + dy * dy;
  const t = denominator === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / denominator));
  const x = point.x - a.x - t * dx, y = point.y - a.y - t * dy;
  return x * x + y * y;
}
function cross(a: Point, b: Point, p: Point): number { return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x); }
function segmentsHit(a: Point, b: Point, c: Point, d: Point, radius: number): boolean {
  // Cheap axis bounds avoid allocating/visiting full distance geometry for most segments.
  if (Math.max(a.x, b.x) + radius < Math.min(c.x, d.x) || Math.min(a.x, b.x) - radius > Math.max(c.x, d.x)
    || Math.max(a.y, b.y) + radius < Math.min(c.y, d.y) || Math.min(a.y, b.y) - radius > Math.max(c.y, d.y)) return false;
  const squaredRadius = radius * radius;
  if (c.x === d.x && c.y === d.y) return pointDistanceSquared(c, a, b) <= squaredRadius;
  const c1 = cross(a, b, c), c2 = cross(a, b, d), c3 = cross(c, d, a), c4 = cross(c, d, b);
  // Strict crossings; collinear/degenerate cases are handled by endpoint distances.
  if (((c1 < 0 && c2 > 0) || (c1 > 0 && c2 < 0)) && ((c3 < 0 && c4 > 0) || (c3 > 0 && c4 < 0))) return true;
  return Math.min(pointDistanceSquared(a, c, d), pointDistanceSquared(b, c, d), pointDistanceSquared(c, a, b), pointDistanceSquared(d, a, b)) <= squaredRadius;
}
/** Renderer and hit-test must use these same arrow wings. */
export function arrowWings(start: Point, end: Point, width: number): readonly [Point, Point] {
  checkPoint(start); checkPoint(end);
  if (!finiteIn(width, 0.5, 64)) throw new RangeError('WIDTH_OUT_OF_RANGE');
  const angle = Math.atan2(end.y - start.y, end.x - start.x);
  const length = Math.min(Math.hypot(end.x - start.x, end.y - start.y), Math.max(10, width * 3));
  return Object.freeze([Object.freeze({ x: end.x - length * Math.cos(angle - Math.PI / 6), y: end.y - length * Math.sin(angle - Math.PI / 6) }),
    Object.freeze({ x: end.x - length * Math.cos(angle + Math.PI / 6), y: end.y - length * Math.sin(angle + Math.PI / 6) })]);
}
/** Swept eraser path, so sparse pointer events still erase crossed marks. */
export function drawingIntersectsSweep(drawing: Drawing, from: Point, to: Point, radius: number, offset: Point = { x: 0, y: 0 }): boolean {
  checkPoint(from); checkPoint(to); checkPoint(offset);
  if (!finiteIn(radius, 0, 128)) throw new RangeError('HIT_RADIUS_OUT_OF_RANGE');
  const shifted = (point: Point): Point => ({ x: point.x + offset.x, y: point.y + offset.y });
  const intersects = (a: Point, b: Point): boolean => segmentsHit(shifted(a), shifted(b), from, to, radius + drawing.width / 2);
  if ('points' in drawing) {
    if (drawing.points.length === 1) return intersects(drawing.points[0], drawing.points[0]);
    for (let i = 1; i < drawing.points.length; i++) if (intersects(drawing.points[i - 1], drawing.points[i])) return true;
    return false;
  }
  const { start, end } = drawing;
  if (drawing.kind === 'arrow') {
    const [a, b] = arrowWings(start, end, drawing.width);
    return intersects(start, end) || intersects(end, a) || intersects(end, b);
  }
  const a = { x: end.x, y: start.y }, b = { x: start.x, y: end.y };
  return intersects(start, a) || intersects(a, end) || intersects(end, b) || intersects(b, start);
}
/**
 * Document-coordinate bounds of a drawing, including half its stroke width. Arrow heads are included through their wings.
 * Used for placement and for export inclusion, so both read the same extent.
 */
export function drawingBounds(drawing: Drawing): Rect {
  const points: Point[] = 'points' in drawing ? [...drawing.points] : drawing.kind === 'arrow'
    ? [drawing.start, drawing.end, ...arrowWings(drawing.start, drawing.end, drawing.width)]
    : [drawing.start, drawing.end];
  const half = drawing.width / 2;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const point of points) {
    minX = Math.min(minX, point.x); minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x); maxY = Math.max(maxY, point.y);
  }
  return Object.freeze({ x: minX - half, y: minY - half, width: maxX - minX + drawing.width, height: maxY - minY + drawing.width });
}
export function hitDrawing(drawing: Drawing, point: Point, tolerance = 4): boolean {
  return drawingIntersectsSweep(drawing, point, point, tolerance);
}
