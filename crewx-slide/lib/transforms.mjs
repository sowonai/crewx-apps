// Canonical model transforms shared by pointer/keyboard editing and tests.
// Groups contain absolute bounds. A node background promotes only to its immediate
// group (never the enclosing layer); text/table selection remains individual.
const round = (n) => Math.round(n * 10000) / 10000;
export function nodeTarget(slide, elementId) {
  const e = slide.elements.find((e) => e.id === elementId);
  const parent = slide.elements.find((p) => p.id === e?.parentId);
  return e?.type === "shape" &&
    parent?.type === "group" &&
    slide.elements.some(
      (c) => c.parentId === parent.id && ["text", "table"].includes(c.type),
    )
    ? parent.id
    : elementId;
}
export function descendants(slide, elementId) {
  const ids = new Set([elementId]);
  for (let changed = true; changed; ) {
    changed = false;
    for (const e of slide.elements)
      if (ids.has(e.parentId) && !ids.has(e.id)) {
        ids.add(e.id);
        changed = true;
      }
  }
  return ids;
}
export function lineEndpoints(e) {
  const b = e.bounds,
    cx = b.x + b.w / 2,
    cy = b.y + b.h / 2,
    a = (e.rotation * Math.PI) / 180;
  const dx = (b.w * Math.cos(a) - b.h * Math.sin(a)) / 2;
  const dy = (b.w * Math.sin(a) + b.h * Math.cos(a)) / 2;
  return [
    { x: cx - dx, y: cy - dy },
    { x: cx + dx, y: cy + dy },
  ];
}
function mapPoint(p, old, next) {
  return {
    x: next.x + (p.x - old.x) * (old.w ? next.w / old.w : 1),
    y: next.y + (p.y - old.y) * (old.h ? next.h / old.h : 1),
  };
}
function setEndpoints(e, a, b) {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  e.bounds = {
    x: round((a.x + b.x - length) / 2),
    y: round((a.y + b.y) / 2),
    w: round(length),
    h: 0,
  };
  e.rotation = round((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI);
}
export function followConnectors(slide, before) {
  const oldMap = new Map(before.elements.map((e) => [e.id, e]));
  const nextMap = new Map(slide.elements.map((e) => [e.id, e]));
  for (const e of slide.elements.filter((e) => e.type === "connector")) {
    const old = oldMap.get(e.id);
    if (!old) continue;
    const ends = lineEndpoints(old);
    let moved = false;
    for (const [i, key] of ["from", "to"].entries()) {
      const source = oldMap.get(old[key]),
        target = nextMap.get(e[key]);
      if (
        source &&
        target &&
        JSON.stringify(source.bounds) !== JSON.stringify(target.bounds)
      ) {
        ends[i] = mapPoint(ends[i], source.bounds, target.bounds);
        moved = true;
      }
    }
    if (moved) setEndpoints(e, ...ends);
  }
}
/** Replace one group's bounds and recursively affine-map its descendants.
 * Repeated gesture frames always derive from before, avoiding cumulative drift.
 * Font size follows uniform scale; translation leaves text/style unchanged.
 */
export function transformElement(
  slide,
  elementId,
  bounds,
  before = structuredClone(slide),
) {
  const old = before.elements.find((e) => e.id === elementId);
  if (!old) return;
  if (
    Object.values(bounds).some((n) => !Number.isFinite(n)) ||
    bounds.w < 0 ||
    bounds.h < 0
  )
    throw Error("BOUNDS_INVALID");
  const ids = descendants(before, elementId);
  const scale = Math.min(
    old.bounds.w ? bounds.w / old.bounds.w : 1,
    old.bounds.h ? bounds.h / old.bounds.h : 1,
  );
  for (const e of slide.elements.filter((e) => ids.has(e.id))) {
    const source = before.elements.find((o) => o.id === e.id);
    const p = mapPoint(source.bounds, old.bounds, bounds);
    e.bounds =
      e.id === elementId
        ? { ...bounds }
        : {
            x: p.x,
            y: p.y,
            w: source.bounds.w * (old.bounds.w ? bounds.w / old.bounds.w : 1),
            h: source.bounds.h * (old.bounds.h ? bounds.h / old.bounds.h : 1),
          };
    e.bounds = Object.fromEntries(
      Object.entries(e.bounds).map(([k, v]) => [k, round(v)]),
    );
    if (
      e.id !== elementId &&
      ["text", "table"].includes(e.type) &&
      source.style.fontSize
    )
      e.style.fontSize = round(source.style.fontSize * scale);
  }
  refreshAncestors(slide, old.parentId);
  followConnectors(slide, before);
}
function refreshAncestors(slide, parentId) {
  // Nested layer bounds follow the real union of their child nodes. They are
  // not moved as a side effect of selecting a node's background.

  while (parentId) {
    const parent = slide.elements.find((e) => e.id === parentId);
    if (!parent || parent.type !== "group") break;
    const children = slide.elements.filter((e) => e.parentId === parentId);
    if (!children.length) {
      const nextParent = parent.parentId;
      slide.elements = slide.elements.filter(
        (e) => e.id !== parentId && e.from !== parentId && e.to !== parentId,
      );
      parentId = nextParent;
      continue;
    }
    const left = Math.min(...children.map((e) => e.bounds.x)),
      top = Math.min(...children.map((e) => e.bounds.y));
    parent.bounds = {
      x: left,
      y: top,
      w: Math.max(...children.map((e) => e.bounds.x + e.bounds.w)) - left,
      h: Math.max(...children.map((e) => e.bounds.y + e.bounds.h)) - top,
    };
    parentId = parent.parentId;
  }
}
export function deleteElement(slide, elementId) {
  const before = structuredClone(slide);
  const parentId = slide.elements.find((e) => e.id === elementId)?.parentId;
  const ids = descendants(slide, elementId);
  slide.elements = slide.elements.filter(
    (e) => !ids.has(e.id) && !ids.has(e.from) && !ids.has(e.to),
  );
  refreshAncestors(slide, parentId);
  followConnectors(slide, before);
}
