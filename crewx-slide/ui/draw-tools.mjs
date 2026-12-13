// Pure rules of the drawing tools: what a drag or a click on the slide becomes. No DOM here, so the
// numbers can be tested. Sizes are slide pixels of the document (960 x 540 for a normal deck).
//
// A tool is one of the strings: "select", "text", "shape:<id>" (id from the shape catalog),
// "line", "arrow". `draw-tools` never changes the document itself; it returns bounds, rotation and
// a ready element for the caller to push inside one undo step.

import { textStyle } from "../lib/model.mjs";
import { shapeItem } from "./shape-catalog.mjs";
import { format } from "./copy.mjs";

/** A press that moves less than this many screen pixels is a plain click. */
export const DRAG_THRESHOLD = 4;

export const DEFAULT_SIZE = {
  text: { w: 384, h: 70 },
  shape: { w: 140, h: 140 },
  line: { w: 140, h: 140 },
};
export const MIN_SIZE = {
  text: { w: 48, h: 28 },
  shape: { w: 8, h: 8 },
  line: 8,
};
export const TABLE_PICKER = { cols: 5, rows: 5 };

const round2 = (n) => Math.round(n * 100) / 100;
const round4 = (n) => Math.round(n * 10000) / 10000;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export const isTool = (t) =>
  t === "select" ||
  t === "text" ||
  t === "line" ||
  t === "arrow" ||
  (typeof t === "string" && t.startsWith("shape:") && !!shapeItem(t.slice(6)));
export const isDrawingTool = (t) => isTool(t) && t !== "select";
/** select | text | shape | line (an arrow is a line with a head). */
export const toolKind = (t) =>
  t.startsWith("shape:") ? "shape" : t === "arrow" ? "line" : t;

export function toolName(t, locale = "en") {
  if (["select", "text", "line", "arrow"].includes(t))
    return format(locale, `draw.${t}`);
  const item = shapeItem(t.slice(6));
  return format(locale, item ? item.copy : "draw.shape");
}
/** The short chip shown while a drawing tool is active: the tool first, then how to use it. */
export const hintText = (t, locale = "en") =>
  format(locale, "draw.hint", { tool: toolName(t, locale) });

/** Client pixel -> slide pixel, using the on-screen rectangle of the slide. */
export const toSlide = (client, rect, canvas) => ({
  x: ((client.x - rect.left) * canvas.width) / rect.width,
  y: ((client.y - rect.top) * canvas.height) / rect.height,
});
export const clampPoint = (p, canvas) => ({
  x: clamp(p.x, 0, canvas.width),
  y: clamp(p.y, 0, canvas.height),
});
export const isClick = (start, end) =>
  Math.hypot(end.x - start.x, end.y - start.y) < DRAG_THRESHOLD;

const normaliseDegrees = (d) => {
  let r = d;
  while (r <= -180) r += 360;
  while (r > 180) r -= 360;
  return r;
};

/**
 * A line or arrow from p0 to p1 in the model's own terms: a box `w` long and 1 high centred on the
 * middle of the two points, turned by `rotation` degrees. The renderer draws the path from the
 * box's top-left to its bottom-right corner, so the drawn segment is the box turned about its
 * centre; the box has no flipped form, direction lives in the rotation.
 */
export function lineFromPoints(p0, p1) {
  let dx = p1.x - p0.x,
    dy = p1.y - p0.y,
    length = Math.hypot(dx, dy);
  if (length < MIN_SIZE.line) {
    // Too short to see: keep the direction (45 degrees when there is none) and stretch.
    const ux = length > 0 ? dx / length : Math.SQRT1_2,
      uy = length > 0 ? dy / length : Math.SQRT1_2;
    dx = ux * MIN_SIZE.line;
    dy = uy * MIN_SIZE.line;
    p1 = { x: p0.x + dx, y: p0.y + dy };
    length = MIN_SIZE.line;
  }
  const mid = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
  return {
    bounds: {
      x: round2(mid.x - length / 2),
      y: round2(mid.y - 0.5),
      w: round2(length),
      h: 1,
    },
    rotation: round2(normaliseDegrees((Math.atan2(dy, dx) * 180) / Math.PI)),
  };
}

/** Bounds (and for lines the rotation) of a finished drag from press point p0 to release point p1. */
export function dragBounds(tool, p0raw, p1raw, canvas) {
  const kind = toolKind(tool),
    p0 = clampPoint(p0raw, canvas),
    p1 = clampPoint(p1raw, canvas);
  if (kind === "line") return lineFromPoints(p0, p1);
  const min = MIN_SIZE[kind],
    sx = p1.x >= p0.x ? 1 : -1,
    sy = p1.y >= p0.y ? 1 : -1;
  const w = Math.min(canvas.width, Math.max(Math.abs(p1.x - p0.x), min.w)),
    h = Math.min(canvas.height, Math.max(Math.abs(p1.y - p0.y), min.h));
  // The box stays anchored at the press point and grows toward the pointer, then is kept inside.
  const x = clamp(sx > 0 ? p0.x : p0.x - w, 0, canvas.width - w),
    y = clamp(sy > 0 ? p0.y : p0.y - h, 0, canvas.height - h);
  return { bounds: { x: round2(x), y: round2(y), w: round2(w), h: round2(h) } };
}

/** A plain click: default size with its top-left at the click, moved just enough to stay inside. */
export function clickBounds(tool, point, canvas) {
  const kind = toolKind(tool),
    size = DEFAULT_SIZE[kind],
    p = clampPoint(point, canvas),
    x = clamp(p.x, 0, canvas.width - size.w),
    y = clamp(p.y, 0, canvas.height - size.h);
  if (kind === "line")
    return lineFromPoints({ x, y }, { x: x + size.w, y: y + size.h });
  return { bounds: { x: round2(x), y: round2(y), w: size.w, h: size.h } };
}

/** Enter with a tool active and no pointer: the default element, centred on the slide. */
export function centerBounds(tool, canvas) {
  const size = DEFAULT_SIZE[toolKind(tool)];
  return clickBounds(
    tool,
    {
      x: (canvas.width - size.w) / 2,
      y: (canvas.height - size.h) / 2,
    },
    canvas,
  );
}

/** The element a tool creates. `id` and `zOrder` come from the caller (they depend on the slide). */
export function drawnElement({
  tool,
  bounds,
  rotation = 0,
  id,
  zOrder,
  locale = "en",
}) {
  const kind = toolKind(tool);
  if (kind === "text")
    return {
      id,
      type: "text",
      content: format(locale, "draw.newText"),
      bounds,
      rotation: 0,
      zOrder,
      style: { ...textStyle },
    };
  if (kind === "shape") {
    const item = shapeItem(tool.slice(6));
    return {
      id,
      type: "shape",
      content: "",
      bounds,
      rotation: 0,
      zOrder,
      style: {
        fill: "#e8ebff",
        stroke: "#4f5fd0",
        strokeWidth: 2,
        radius: item.radius,
      },
      shape: item.shape,
    };
  }
  return {
    id,
    type: tool === "arrow" ? "connector" : "line",
    content: "",
    bounds,
    rotation,
    zOrder,
    style: { stroke: "#4f5fd0", strokeWidth: 3 },
  };
}

/** Rows of a new table: the first row names the columns, the others ask to be filled in. */
export function tableRows(cols, rows, locale = "en") {
  return Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) =>
      r === 0
        ? format(locale, "draw.tableHeader", { n: c + 1 })
        : format(locale, "draw.tableCell"),
    ),
  );
}
export const tableLabel = (cols, rows, locale = "en") =>
  format(locale, "shapes.tableCell", { cols, rows });

/** A table of `cols` x `rows`, centred across the slide with its top at 30 % of the height. */
export function tableElement({
  id,
  zOrder,
  cols,
  rows,
  canvas,
  locale = "en",
}) {
  const w = Math.min(864, 144 * cols),
    h = Math.min(432, 44 * rows);
  return {
    id,
    type: "table",
    content: "",
    bounds: {
      x: round2((canvas.width - w) / 2),
      y: round2(canvas.height * 0.3),
      w,
      h,
    },
    rotation: 0,
    zOrder,
    style: {
      ...textStyle,
      fontSize: 20,
      fill: "#e8ebff",
      stroke: "#94a3b8",
      strokeWidth: 1,
    },
    rows: tableRows(cols, rows, locale),
  };
}

/** The two drawn end points of a line or arrow (the box turned about its centre). */
export function endpointsOf(e) {
  const b = e.bounds,
    cx = b.x + b.w / 2,
    cy = b.y + b.h / 2,
    a = (e.rotation * Math.PI) / 180,
    dx = (b.w * Math.cos(a) - b.h * Math.sin(a)) / 2,
    dy = (b.w * Math.sin(a) + b.h * Math.cos(a)) / 2;
  return [
    { x: cx - dx, y: cy - dy },
    { x: cx + dx, y: cy + dy },
  ];
}

/** Move one end of a line (0 = start, 1 = end) to `point`; the other end stays exactly where it is. */
export function moveEndpoint(e, which, point, canvas) {
  const ends = endpointsOf(e),
    fixed = ends[which === 0 ? 1 : 0];
  let p = clampPoint(point, canvas);
  if (Math.hypot(p.x - fixed.x, p.y - fixed.y) < MIN_SIZE.line) {
    // Dragged onto the other end: keep the old direction at the minimum length.
    const old = ends[which],
      ox = old.x - fixed.x,
      oy = old.y - fixed.y,
      ol = Math.hypot(ox, oy) || 1;
    p = {
      x: fixed.x + (ox / ol) * MIN_SIZE.line,
      y: fixed.y + (oy / ol) * MIN_SIZE.line,
    };
  }
  const a = which === 0 ? p : fixed,
    b = which === 0 ? fixed : p;
  // The same exact form the document's own connectors use: no height, direction in the rotation.
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  return {
    bounds: {
      x: round4((a.x + b.x - len) / 2),
      y: round4((a.y + b.y) / 2),
      w: round4(len),
      h: 0,
    },
    rotation: round4(
      normaliseDegrees((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI),
    ),
  };
}
