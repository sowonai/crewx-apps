/** Pure, coordinate-preserving slide reader. See LAYOUT-TEXT-CONTRACT.md. */
import { clone, textStyle, wrap } from "./model.mjs";

const EPS = 1e-7;
const segmenter = new Intl.Segmenter("und", { granularity: "grapheme" });
const graphemes = (s) =>
  [...segmenter.segment(String(s))].map((v) => v.segment);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const point = (x, y) => ({ x, y });
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const overlap = (a, b) =>
  Math.min(a.x + a.w, b.x + b.w) > Math.max(a.x, b.x) + EPS &&
  Math.min(a.y + a.h, b.y + b.h) > Math.max(a.y, b.y) + EPS;
const contains = (a, b, tol = 0) =>
  b.x >= a.x - tol &&
  b.y >= a.y - tol &&
  b.x + b.w <= a.x + a.w + tol &&
  b.y + b.h <= a.y + a.h + tol;
const sameBounds = (a, b) =>
  ["x", "y", "w", "h"].every((k) => Math.abs(a[k] - b[k]) <= 2);
const diag = (kind, elementIds, extra = {}) => ({ kind, elementIds, ...extra });
const visibleShape = (e) =>
  !!(
    (e.style.fill && e.style.fill !== "none") ||
    (e.style.stroke &&
      e.style.stroke !== "none" &&
      (e.style.strokeWidth ?? 1) > 0)
  );
function freeze(v) {
  if (v && typeof v === "object") {
    Object.values(v).forEach(freeze);
    Object.freeze(v);
  }
  return v;
}
function alias(id) {
  let hash = 2166136261;
  for (const c of new TextEncoder().encode(id))
    hash = Math.imul(hash ^ c, 16777619) >>> 0;
  return "R" + hash.toString(36).padStart(7, "0");
}
/** Terminal display cells, independent of JavaScript string length. */
export function displayWidth(text) {
  return graphemes(text).reduce((n, g) => n + glyphWidth(g), 0);
}
function glyphWidth(g) {
  if (/^[\p{Mark}\p{Cf}\p{Cc}]*$/u.test(g)) return 0;
  const c = g.codePointAt(0);
  return /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(g) ||
    /\uFE0F/u.test(g) ||
    (c >= 0x1100 &&
      (c <= 0x115f ||
        c === 0x2329 ||
        c === 0x232a ||
        (c >= 0x2e80 && c <= 0xa4cf && c !== 0x303f) ||
        (c >= 0xac00 && c <= 0xd7a3) ||
        (c >= 0xf900 && c <= 0xfaff) ||
        (c >= 0xfe10 && c <= 0xfe19) ||
        (c >= 0xfe30 && c <= 0xfe6f) ||
        (c >= 0xff00 && c <= 0xff60) ||
        (c >= 0xffe0 && c <= 0xffe6) ||
        (c >= 0x20000 && c <= 0x3fffd)))
    ? 2
    : 1;
}
function rotate(p, e) {
  const b = e.bounds,
    cx = b.x + b.w / 2,
    cy = b.y + b.h / 2,
    r = ((e.rotation || 0) * Math.PI) / 180;
  return point(
    cx + (p.x - cx) * Math.cos(r) - (p.y - cy) * Math.sin(r),
    cy + (p.x - cx) * Math.sin(r) + (p.y - cy) * Math.cos(r),
  );
}
function path(e) {
  const b = e.bounds,
    start = rotate(point(b.x, b.y), e),
    end = rotate(point(b.x + b.w, b.y + b.h), e);
  const length = distance(start, end),
    arrow = [];
  if (e.type === "connector" && length > EPS) {
    const dx = (end.x - start.x) / length,
      dy = (end.y - start.y) / length;
    arrow.push(
      end,
      point(end.x - 10 * dx + 6 * dy, end.y - 10 * dy - 6 * dx),
      point(end.x - 10 * dx - 6 * dy, end.y - 10 * dy + 6 * dx),
    );
  }
  return {
    start,
    end,
    length,
    arrow,
    directionDegrees:
      (Math.atan2(end.y - start.y, end.x - start.x) * 180) / Math.PI,
  };
}
function outline(e) {
  const b = e.bounds,
    out = [];
  if (e.shape === "ellipse") {
    for (let i = 0; i < 64; i++) {
      const t = (i * Math.PI) / 32;
      out.push(
        point(
          b.x + b.w / 2 + (b.w / 2) * Math.cos(t),
          b.y + b.h / 2 + (b.h / 2) * Math.sin(t),
        ),
      );
    }
  } else {
    const r = Math.min(e.style.radius || 0, b.w / 2, b.h / 2);
    if (!r)
      out.push(
        point(b.x, b.y),
        point(b.x + b.w, b.y),
        point(b.x + b.w, b.y + b.h),
        point(b.x, b.y + b.h),
      );
    else
      for (const [cx, cy, t0] of [
        [b.x + b.w - r, b.y + r, -Math.PI / 2],
        [b.x + b.w - r, b.y + b.h - r, 0],
        [b.x + r, b.y + b.h - r, Math.PI / 2],
        [b.x + r, b.y + r, Math.PI],
      ]) {
        for (let j = 0; j <= 8; j++) {
          const t = t0 + (j * Math.PI) / 16;
          out.push(point(cx + r * Math.cos(t), cy + r * Math.sin(t)));
        }
      }
  }
  return out.map((p) => rotate(p, e));
}
function inside(p, polygon) {
  let yes = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i],
      b = polygon[j];
    if (
      a.y > p.y !== b.y > p.y &&
      p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x
    )
      yes = !yes;
  }
  return yes;
}
const cross = (a, b) => a.x * b.y - a.y * b.x;
function intersection(a, b) {
  const r = point(a.end.x - a.start.x, a.end.y - a.start.y),
    s = point(b.end.x - b.start.x, b.end.y - b.start.y),
    q = point(b.start.x - a.start.x, b.start.y - a.start.y),
    den = cross(r, s);
  if (Math.abs(den) < EPS) {
    if (Math.abs(cross(q, r)) > EPS) return null;
    const rr = r.x * r.x + r.y * r.y;
    if (rr < EPS) return null;
    const t0 = (q.x * r.x + q.y * r.y) / rr,
      t1 = t0 + (s.x * r.x + s.y * r.y) / rr;
    const lo = Math.max(0, Math.min(t0, t1)),
      hi = Math.min(1, Math.max(t0, t1));
    return hi + EPS < lo
      ? null
      : {
          kind: hi - lo > EPS ? "coincident" : "contact",
          point: point(a.start.x + lo * r.x, a.start.y + lo * r.y),
        };
  }
  const t = cross(q, s) / den,
    u = cross(q, r) / den;
  if (t < -EPS || t > 1 + EPS || u < -EPS || u > 1 + EPS) return null;
  return {
    kind:
      t < EPS || t > 1 - EPS || u < EPS || u > 1 - EPS ? "contact" : "crossing",
    point: point(a.start.x + t * r.x, a.start.y + t * r.y),
  };
}
function descendants(id, nodes) {
  const found = [];
  const visit = (ref) => {
    for (const n of nodes)
      if (n.original.parentId === ref) {
        found.push(n);
        visit(n.id);
      }
  };
  visit(id);
  return found;
}
function bands(nodes, axis) {
  const sorted = [...nodes].sort(
      (a, b) =>
        a.bounds[axis] +
          a.bounds[axis === "y" ? "h" : "w"] / 2 -
          (b.bounds[axis] + b.bounds[axis === "y" ? "h" : "w"] / 2) ||
        cmp(a.id, b.id),
    ),
    out = [];
  for (const n of sorted) {
    const center = n.bounds[axis] + n.bounds[axis === "y" ? "h" : "w"] / 2;
    let band = out.find((r) => Math.abs(r.center - center) <= 4);
    if (!band) {
      band = { synthetic: true, editable: false, center, elementIds: [] };
      out.push(band);
    }
    band.elementIds.push(n.id);
  }
  for (const band of out) {
    const members = band.elementIds
      .map((id) => nodes.find((n) => n.id === id))
      .sort(
        (a, b) =>
          a.bounds[axis === "y" ? "x" : "y"] -
            b.bounds[axis === "y" ? "x" : "y"] || cmp(a.id, b.id),
      );
    band.elementIds = members.map((n) => n.id);
    band.gaps = members.slice(1).map((n, i) => ({
      from: members[i].id,
      to: n.id,
      px:
        n.bounds[axis === "y" ? "x" : "y"] -
        (members[i].bounds[axis === "y" ? "x" : "y"] +
          members[i].bounds[axis === "y" ? "w" : "h"]),
    }));
    band.sameSize = members.every(
      (n) =>
        Math.abs(n.bounds.w - members[0].bounds.w) <= 2 &&
        Math.abs(n.bounds.h - members[0].bounds.h) <= 2,
    );
    band.evenGaps =
      band.gaps.length > 1 &&
      band.gaps.every((g) => Math.abs(g.px - band.gaps[0].px) <= 2);
  }
  return out;
}
/** Consume a full, validated readSlide result; retain every original element. */
export function buildLayoutSnapshot(readSlideResult) {
  const source = clone(readSlideResult);
  if (
    !source?.canvas ||
    !Array.isArray(source.elements) ||
    source.contentTruncated
  )
    throw new Error("FULL_READ_REQUIRED");
  if (!(source.canvas.width > 0 && source.canvas.height > 0))
    throw new Error("CANVAS_INVALID");
  const refs = {},
    byId = {},
    nodes = [],
    diagnostics = clone(source.diagnostics || []),
    explicit = [],
    inferred = [];
  for (const e of [...source.elements].sort((a, b) => cmp(a.id, b.id))) {
    const ref = alias(e.id);
    if (Object.hasOwn(refs, ref)) throw new Error("REF_COLLISION");
    refs[ref] = e.id;
    byId[e.id] = ref;
    const n = {
      id: e.id,
      ref,
      type: e.type,
      bounds: clone(e.bounds),
      original: e,
      paintOrder: source.elements.findIndex((v) => v.id === e.id),
      children: [],
      kind: e.type,
      lines: e.type === "text" ? wrap(e) : [],
      geometry: ["line", "connector"].includes(e.type) ? path(e) : null,
    };
    nodes.push(n);
    if (e.parentId)
      explicit.push({ kind: "parent", from: e.parentId, to: e.id });
    if (e.from || e.to)
      explicit.push({
        kind: "connection",
        elementId: e.id,
        from: e.from ?? null,
        to: e.to ?? null,
        confirmed: !!(e.from && e.to),
      });
    if (e.rotation)
      diagnostics.push(
        diag(
          e.type === "text" ? "rotated-text-approximation" : "rotated-geometry",
          [e.id],
          { degrees: e.rotation },
        ),
      );
    if (n.geometry?.length <= EPS)
      diagnostics.push(diag("zero-length", [e.id], { visible: false }));
    if (e.type === "image")
      diagnostics.push(
        diag("image-inspection-required", [e.id], {
          internalRelationsInferred: false,
        }),
      );
  }
  const lookup = (id) => nodes.find((n) => n.id === id);
  for (const n of nodes)
    n.children = nodes
      .filter((v) => v.original.parentId === n.id)
      .map((v) => v.id);
  for (const n of nodes.filter((n) => n.type === "group")) {
    const ds = descendants(n.id, nodes),
      bg = ds.filter(
        (v) =>
          v.type === "shape" &&
          !v.original.decorative &&
          visibleShape(v.original) &&
          v.original.shape !== "ellipse" &&
          sameBounds(n.bounds, v.bounds),
      );
    if (
      bg.length === 1 &&
      ds.some((v) => v.type === "text") &&
      !ds.some((v) =>
        ["group", "line", "connector", "table", "image"].includes(v.type),
      ) &&
      ds.filter((v) => v.type === "shape" && !v.original.decorative).length ===
        1
    ) {
      n.kind = "card";
      n.backgroundId = bg[0].id;
      bg[0].backgroundFor = n.id;
    } else
      diagnostics.push(
        diag("group-not-card", [n.id], {
          reason: "No unambiguous single card background/text structure",
        }),
      );
  }
  const surfaces = nodes.filter(
    (n) =>
      n.kind === "card" ||
      (n.type === "shape" &&
        !n.backgroundFor &&
        !n.original.decorative &&
        visibleShape(n.original)),
  );
  for (const n of nodes.filter(
    (n) => n.type === "text" && !n.original.parentId,
  )) {
    const owners = surfaces.filter((v) => contains(v.bounds, n.bounds));
    if (owners.length) {
      const uncertain =
        owners.length !== 1 ||
        n.original.rotation ||
        owners.some(
          (v) =>
            v.original.rotation ||
            surfaces.some((s) => s.id !== v.id && overlap(s.bounds, v.bounds)),
        );
      inferred.push({
        kind: "spatial-containment",
        elementId: n.id,
        candidates: owners.map((v) => v.id),
        confirmed: !uncertain,
        synthetic: true,
      });
      if (uncertain)
        diagnostics.push(
          diag("ambiguous-containment", [n.id, ...owners.map((v) => v.id)]),
        );
    }
    const partialOwners = surfaces.filter(
      (v) => overlap(v.bounds, n.bounds) && !contains(v.bounds, n.bounds),
    );
    if (partialOwners.length)
      diagnostics.push(
        diag(
          "ambiguous-spatial-overlap",
          [n.id, ...partialOwners.map((v) => v.id)],
          { sourceBoundsOnly: true, parentUnchanged: true },
        ),
      );
    const below = surfaces.filter(
      (v) =>
        n.bounds.y >= v.bounds.y + v.bounds.h &&
        Math.abs(n.bounds.x + n.bounds.w / 2 - (v.bounds.x + v.bounds.w / 2)) <=
          Math.max(4, v.bounds.w * 0.1),
    );
    if (below.length) {
      below.sort((a, b) => b.bounds.y + b.bounds.h - (a.bounds.y + a.bounds.h));
      inferred.push({
        kind: "below",
        from: below[0].id,
        to: n.id,
        gap: n.bounds.y - (below[0].bounds.y + below[0].bounds.h),
        synthetic: true,
        confirmed: false,
      });
    }
  }
  for (let i = 0; i < surfaces.length; i++)
    for (let j = i + 1; j < surfaces.length; j++) {
      const a = surfaces[i],
        b = surfaces[j];
      if (overlap(a.bounds, b.bounds))
        diagnostics.push(
          diag("source-overlap", [a.id, b.id], {
            rotated: !!(a.original.rotation || b.original.rotation),
          }),
        );
      if (a.bounds.x + a.bounds.w <= b.bounds.x)
        inferred.push({
          kind: "left-of",
          from: a.id,
          to: b.id,
          gap: b.bounds.x - a.bounds.x - a.bounds.w,
          synthetic: true,
        });
      else if (b.bounds.x + b.bounds.w <= a.bounds.x)
        inferred.push({
          kind: "left-of",
          from: b.id,
          to: a.id,
          gap: a.bounds.x - b.bounds.x - b.bounds.w,
          synthetic: true,
        });
      if (a.bounds.y + a.bounds.h <= b.bounds.y)
        inferred.push({
          kind: "above",
          from: a.id,
          to: b.id,
          gap: b.bounds.y - a.bounds.y - a.bounds.h,
          synthetic: true,
        });
      else if (b.bounds.y + b.bounds.h <= a.bounds.y)
        inferred.push({
          kind: "above",
          from: b.id,
          to: a.id,
          gap: a.bounds.y - b.bounds.y - b.bounds.h,
          synthetic: true,
        });
      const alignments = ["x", "y"].filter(
        (k) => Math.abs(a.bounds[k] - b.bounds[k]) <= 2,
      );
      if (alignments.length)
        inferred.push({
          kind: "alignment",
          elementIds: [a.id, b.id],
          axes: alignments,
          synthetic: true,
        });
    }
  const lineNodes = nodes.filter((n) => n.geometry?.length > EPS),
    contacts = [];
  for (let i = 0; i < lineNodes.length; i++)
    for (let j = i + 1; j < lineNodes.length; j++) {
      const a = lineNodes[i],
        b = lineNodes[j],
        hit = intersection(a.geometry, b.geometry);
      if (hit) {
        const c = {
          ...hit,
          elementIds: [a.id, b.id],
          semanticConnection: "unconfirmed",
        };
        contacts.push(c);
        diagnostics.push(
          diag("visual-" + hit.kind, c.elementIds, {
            point: hit.point,
            semanticConnection: "unconfirmed",
          }),
        );
      }
    }
  for (const n of lineNodes)
    for (const shape of nodes.filter(
      (v) =>
        v.type === "shape" &&
        ((v.original.style.fill && v.original.style.fill !== "none") ||
          (v.original.style.stroke && v.original.style.stroke !== "none")),
    )) {
      const poly = outline(shape.original),
        hits = [];
      for (let i = 0; i < poly.length; i++) {
        const hit = intersection(n.geometry, {
          start: poly[i],
          end: poly[(i + 1) % poly.length],
        });
        if (hit && !hits.some((h) => distance(h.point, hit.point) < EPS))
          hits.push(hit);
      }
      for (const hit of hits) {
        const nodeId = shape.backgroundFor ?? shape.id;
        const semanticConnection =
          n.original.from === nodeId || n.original.to === nodeId
            ? "declared"
            : "unconfirmed";
        const c = {
          ...hit,
          elementIds: [n.id, shape.id],
          nodeId,
          semanticConnection,
        };
        contacts.push(c);
        diagnostics.push(
          diag("source-shape-contact", c.elementIds, {
            point: hit.point,
            nodeId,
            semanticConnection,
          }),
        );
      }
    }
  for (const n of lineNodes)
    if (n.original.from && n.original.to) {
      const a = lookup(n.original.from),
        b = lookup(n.original.to);
      const near = (p, bounds) =>
        contains(
          {
            x: bounds.x - 12,
            y: bounds.y - 12,
            w: bounds.w + 24,
            h: bounds.h + 24,
          },
          { x: p.x, y: p.y, w: 0, h: 0 },
        );
      if (
        a &&
        b &&
        (!near(n.geometry.start, a.bounds) || !near(n.geometry.end, b.bounds))
      )
        diagnostics.push(
          diag("relation-path-mismatch", [n.id, a.id, b.id], {
            reason:
              "Visual endpoints do not directly meet the declared nodes; path may use other line segments",
          }),
        );
    }
  const header = Object.fromEntries(
    Object.entries(source).filter(([k]) => k !== "elements"),
  );
  return freeze({
    version: "crewx-layout-v1",
    header,
    nodes,
    refs,
    byId,
    relations: { explicit, inferred, contacts },
    structure: {
      cards: surfaces.filter((n) => n.kind === "card").map((n) => n.id),
      rows: bands(surfaces, "y"),
      columns: bands(surfaces, "x"),
    },
    diagnostics,
    tolerances: { alignmentPx: 2, bandCenterPx: 4, sameSizePx: 2 },
  });
}
/** Detached detail, including all original properties and hierarchy. */
export function getLayoutDetail(snapshot, ref) {
  const id = Object.hasOwn(snapshot.refs, ref) ? snapshot.refs[ref] : ref;
  const n = snapshot.nodes.find((v) => v.id === id);
  if (!n) throw new Error("REF_NOT_FOUND");
  return clone({
    ...n,
    descendants: descendants(id, snapshot.nodes).map((v) => v.id),
    relations: {
      explicit: snapshot.relations.explicit.filter(
        (r) => r.elementId === id || r.from === id || r.to === id,
      ),
      contacts: snapshot.relations.contacts.filter(
        (r) => r.elementIds.includes(id) || r.nodeId === id,
      ),
      inferred: snapshot.relations.inferred.filter(
        (r) =>
          r.elementId === id ||
          r.from === id ||
          r.to === id ||
          r.candidates?.includes(id),
      ),
    },
    diagnostics: snapshot.diagnostics.filter((d) => d.elementIds?.includes(id)),
  });
}
export function renderLayoutTree(snapshot) {
  const visit = (n, depth) => [
    `${"  ".repeat(depth)}${n.ref}=${n.id} (${n.kind}) [${["x", "y", "w", "h"].map((k) => n.bounds[k]).join(",")}]${n.original.content ? " " + n.original.content.replaceAll("\n", " / ") : ""}`,
    ...n.children.flatMap((id) =>
      visit(
        snapshot.nodes.find((v) => v.id === id),
        depth + 1,
      ),
    ),
  ];
  return snapshot.nodes
    .filter((n) => !n.original.parentId)
    .flatMap((n) => visit(n, 0))
    .join("\n");
}
// Liang-Barsky clipping: paths never get rerouted to fit a grid.
function clip(a, b, v) {
  const dx = b.x - a.x,
    dy = b.y - a.y,
    ps = [-dx, dx, -dy, dy],
    qs = [a.x - v.x, v.x + v.w - a.x, a.y - v.y, v.y + v.h - a.y];
  let lo = 0,
    hi = 1;
  for (let i = 0; i < 4; i++) {
    if (Math.abs(ps[i]) < EPS) {
      if (qs[i] < 0) return null;
    } else {
      const t = qs[i] / ps[i];
      if (ps[i] < 0) lo = Math.max(lo, t);
      else hi = Math.min(hi, t);
      if (lo > hi) return null;
    }
  }
  return [
    point(a.x + lo * dx, a.y + lo * dy),
    point(a.x + hi * dx, a.y + hi * dy),
  ];
}
const codepoints = (s) => [...s].length;
/** Project the same immutable snapshot to a fixed, uniformly scaled grid. */
export function renderLayoutText(snapshot, options = {}) {
  const v = options.viewport
    ? clone(options.viewport)
    : {
        x: 0,
        y: 0,
        w: snapshot.header.canvas.width,
        h: snapshot.header.canvas.height,
      };
  const columns = options.columns ?? 96,
    cellAspect = options.cellAspect ?? 0.5;
  if (
    !Number.isInteger(columns) ||
    columns < 8 ||
    columns > 384 ||
    ![v.x, v.y, v.w, v.h, cellAspect].every(Number.isFinite) ||
    v.w <= 0 ||
    v.h <= 0 ||
    cellAspect <= 0
  )
    throw new Error("GRID_INVALID");
  const rows = Math.max(1, Math.round(((columns * v.h) / v.w) * cellAspect));
  if (rows > 216 || (options.rows !== undefined && options.rows !== rows))
    throw new Error("GRID_ASPECT_MISMATCH");
  if (
    options.contentMode &&
    !["full", "diagram-labels"].includes(options.contentMode)
  )
    throw new Error("CONTENT_MODE_INVALID");
  if (
    options.maxChars !== undefined &&
    (!Number.isInteger(options.maxChars) || options.maxChars < 0)
  )
    throw new Error("BUDGET_INVALID");
  const dx = v.w / columns,
    dy = dx / cellAspect,
    diagnostics = clone(snapshot.diagnostics),
    cells = Array.from({ length: rows }, () =>
      Array.from({ length: columns }, () => ({
        glyph: " ",
        visibleRefs: [],
        paints: [],
        continuation: false,
      })),
    ),
    partial = new Set(),
    omitted = new Set(),
    hidden = new Set(),
    textRows = new Map();
  const xcell = (x) => Math.round((x - v.x) / dx),
    ycell = (y) => Math.round((y - v.y) / dy);
  const idRefs = (n) => (n.backgroundFor ? [n.id, n.backgroundFor] : [n.id]);
  const clearGlyph = (x, y) => {
    const c = cells[y]?.[x];
    if (!c) return;
    const nx = c.continuation
      ? x - 1
      : c.glyph !== " " && glyphWidth(c.glyph) === 2
        ? x + 1
        : -1;
    if (nx >= 0 && nx < columns) {
      const other = cells[y][nx];
      for (const id of other.visibleRefs) hidden.add(id);
      other.glyph = " ";
      other.continuation = false;
      other.visibleRefs = [];
    }
    c.glyph = " ";
    c.continuation = false;
  };
  const put = (x, y, g, ids, kind = "outline", replace = false) => {
    const c = cells[y]?.[x];
    if (!c) return false;
    if (
      !replace &&
      (c.continuation ||
        (c.glyph !== " " &&
          c.visibleRefs.some(
            (id) => snapshot.nodes.find((n) => n.id === id)?.type === "text",
          )))
    )
      replace = true;
    for (const id of ids) {
      if (!c.paints.some((p) => p.elementId === id && p.kind === kind))
        c.paints.push({
          elementId: id,
          ref: snapshot.byId[id],
          kind,
          ...(snapshot.nodes.find((n) => n.id === id)?.geometry
            ? {
                directionDegrees: snapshot.nodes.find((n) => n.id === id)
                  .geometry.directionDegrees,
              }
            : {}),
        });
    }
    if (replace) {
      if (c.glyph !== " " && kind !== "ref")
        for (const id of c.visibleRefs)
          if (
            !ids.includes(id) &&
            snapshot.nodes.find((n) => n.id === id)?.type !== "group"
          )
            hidden.add(id);
      clearGlyph(x, y);
      c.visibleRefs = [];
    } else if (
      c.glyph !== " " &&
      c.glyph !== g &&
      ["line", "outline"].includes(kind) &&
      c.paints.some((p) => ["line", "outline"].includes(p.kind))
    )
      g = "+";
    c.glyph = g;
    c.continuation = false;
    c.visibleRefs = [...new Set([...c.visibleRefs, ...ids])];
    return true;
  };
  const stroke = (a, b, ids, kind = "outline", glyph) => {
    const clipped = clip(a, b, v);
    if (!clipped) return;
    const [p, q] = clipped,
      x0 = (p.x - v.x) / dx,
      y0 = (p.y - v.y) / dy,
      x1 = (q.x - v.x) / dx,
      y1 = (q.y - v.y) / dy;
    const steps = Math.max(
      1,
      Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * 2),
    );
    const char =
      glyph ??
      (Math.abs(q.y - p.y) < EPS
        ? "-"
        : Math.abs(q.x - p.x) < EPS
          ? "|"
          : (q.x - p.x) * (q.y - p.y) > 0
            ? "\\"
            : "/");
    for (let i = 0; i <= steps; i++)
      put(
        Math.round(x0 + ((x1 - x0) * i) / steps),
        Math.round(y0 + ((y1 - y0) * i) / steps),
        char,
        ids,
        kind,
      );
  };
  const polygon = (poly, ids, opaque, kind = "outline") => {
    if (opaque)
      for (let y = 0; y < rows; y++)
        for (let x = 0; x < columns; x++)
          if (inside(point(v.x + x * dx, v.y + y * dy), poly))
            put(x, y, " ", ids, "fill", true);
    for (let i = 0; i < poly.length; i++)
      stroke(poly[i], poly[(i + 1) % poly.length], ids, kind);
  };
  const collisionPairs = new Set();
  const recordTextCollision = (x, y, n) => {
    const c = cells[y]?.[x];
    if (!c) return;
    for (const id of c.visibleRefs) {
      const other = snapshot.nodes.find((q) => q.id === id);
      if (other?.type === "text" && id !== n.id)
        collisionPairs.add([id, n.id].sort(cmp).join("|"));
    }
  };
  const write = (
    n,
    content,
    anchor,
    top,
    maxWidth,
    kind = "text",
    align = "left",
  ) => {
    const glyphs = graphemes(content),
      width = glyphs.reduce((s, g) => s + glyphWidth(g), 0);
    let shown = "",
      used = 0;
    const limit = Math.max(0, maxWidth);
    for (const g of glyphs) {
      const w = glyphWidth(g);
      if (!w) continue;
      if (used + w > limit) break;
      shown += g;
      used += w;
    }
    const clipped = used < width;
    if (clipped) {
      while (shown && displayWidth(shown) + 1 > limit)
        shown = graphemes(shown).slice(0, -1).join("");
      if (limit) shown += "…";
      partial.add(n.id);
    }
    let x =
      align === "center"
        ? anchor - Math.floor(displayWidth(shown) / 2)
        : align === "right"
          ? anchor - displayWidth(shown)
          : anchor;
    let visible = 0;
    for (const g of graphemes(shown)) {
      const w = glyphWidth(g);
      if (!w) continue;
      if (x >= 0 && x + w <= columns && top >= 0 && top < rows) {
        for (let k = 0; k < w; k++) recordTextCollision(x + k, top, n);
        put(x, top, g, [n.id], kind, true);
        visible += w;
        if (w === 2) {
          put(x + 1, top, "", [n.id], kind, true);
          cells[top][x + 1].continuation = true;
        }
      } else partial.add(n.id);
      x += w;
    }
    if (content && visible === 0) omitted.add(n.id);
    return clipped;
  };
  const diagramIds = new Set(
    snapshot.relations.explicit
      .filter((r) => r.kind === "connection" && r.confirmed)
      .flatMap((r) => [r.from, r.to]),
  );
  const labelNodes = new Set(
    snapshot.nodes
      .filter(
        (n) => n.kind === "card" || n.type === "shape" || n.type === "text",
      )
      .map((n) => n.id),
  );
  const eligibleDiagramIds = new Set(
    [...diagramIds].filter((id) => labelNodes.has(id)),
  );
  if (options.contentMode === "diagram-labels")
    for (const id of diagramIds)
      if (!eligibleDiagramIds.has(id))
        diagnostics.push(
          diag("diagram-labels-unavailable", [id], {
            reason:
              "Composite group/image is not collapsed into a single card; full spatial content retained",
          }),
        );
  const owner = (n) => {
    if (eligibleDiagramIds.has(n.id)) return n.id;
    let id = n.original.parentId;
    while (id) {
      if (eligibleDiagramIds.has(id)) return id;
      id = snapshot.nodes.find((p) => p.id === id)?.original.parentId;
    }
    const rel = snapshot.relations.inferred.find(
      (r) =>
        r.kind === "spatial-containment" && r.elementId === n.id && r.confirmed,
    );
    return rel && eligibleDiagramIds.has(rel.candidates[0])
      ? rel.candidates[0]
      : null;
  };
  const labelled = new Set();
  // Match elementSVG: zOrder followed by original array paint order. Ties are diagnosed.
  const ordered = [...snapshot.nodes].sort(
    (a, b) =>
      a.original.zOrder - b.original.zOrder || a.paintOrder - b.paintOrder,
  );
  const zorders = new Map();
  for (const n of ordered) {
    const same = zorders.get(n.original.zOrder);
    if (same) diagnostics.push(diag("ambiguous-z-order", [same, n.id]));
    else zorders.set(n.original.zOrder, n.id);
  }
  for (const n of ordered) {
    const e = n.original,
      b = n.bounds,
      ids = idRefs(n),
      s = { ...textStyle, ...e.style };
    if (n.type === "group") continue;
    if (!contains(v, b)) diagnostics.push(diag("viewport-clipping", [n.id]));
    if (
      xcell(b.x) < 0 ||
      ycell(b.y) < 0 ||
      xcell(b.x + b.w) >= columns ||
      ycell(b.y + b.h) >= rows
    )
      diagnostics.push(
        diag("grid-edge-quantization", [n.id], {
          nextRead:
            "Pad the viewport to include boundary cells; exact bounds are preserved",
        }),
      );
    if (n.geometry) {
      const p = n.geometry;
      if (p.length <= EPS) continue;
      if (
        e.style.stroke === "none" ||
        (n.type === "line" && e.style.strokeWidth === 0)
      ) {
        omitted.add(n.id);
        diagnostics.push(diag("invisible-line", [n.id]));
        continue;
      }
      if ((e.style.strokeWidth ?? 2) > Math.min(dx, dy))
        diagnostics.push(
          diag("stroke-width-approximation", [n.id], {
            strokeWidthPx: e.style.strokeWidth,
            gridUsesCenterPath: true,
          }),
        );
      stroke(p.start, p.end, ids, "line");
      if (p.arrow.length) {
        // Directional glyph represents the actual SVG triangular arrow footprint.
        const vx = p.end.x - p.start.x,
          vy = p.end.y - p.start.y;
        const glyph =
          Math.abs(vy) >= Math.abs(vx)
            ? vy >= 0
              ? "v"
              : "^"
            : vx >= 0
              ? ">"
              : "<";
        const footprint = new Set(
          p.arrow.map((q) => xcell(q.x) + "," + ycell(q.y)),
        );
        if (footprint.size < 3 || dx > 6 || dy > 6)
          diagnostics.push(
            diag("arrowhead-approximation", [n.id], {
              exactTriangle: p.arrow,
              enlarge: {
                columns: Math.min(384, columns * 2),
                viewport: { x: p.end.x - 24, y: p.end.y - 24, w: 48, h: 48 },
              },
            }),
          );
        if (footprint.size >= 3 && dx <= 6 && dy <= 6)
          polygon(p.arrow, ids, true, "arrow-outline");
        put(xcell(p.end.x), ycell(p.end.y), glyph, ids, "arrow", true);
        for (const other of snapshot.nodes.filter(
          (q) => q.kind === "card" || q.type === "shape",
        )) {
          const gap = other.bounds.y - p.end.y;
          if (
            vy > 0 &&
            gap > 0 &&
            gap < dy &&
            p.end.x >= other.bounds.x &&
            p.end.x <= other.bounds.x + other.bounds.w
          )
            diagnostics.push(
              diag("gap-quantization", [n.id, other.id], {
                gapPx: gap,
                cellHeightPx: dy,
              }),
            );
        }
      }
      continue;
    }
    if (n.type === "shape" || n.type === "image") {
      const visible = n.type === "image" || visibleShape(e);
      if (!visible) {
        omitted.add(n.id);
        diagnostics.push(diag("invisible-shape", [n.id]));
        continue;
      }
      const opaque = n.type === "image" || (s.fill && s.fill !== "none");
      const roundedApprox =
        e.shape !== "ellipse" &&
        (s.radius || 0) > 0 &&
        (s.radius < dx || s.radius < dy);
      const poly = outline(
        n.type === "image"
          ? { ...e, shape: "rect", style: { ...e.style, radius: 0 } }
          : roundedApprox
            ? { ...e, style: { ...e.style, radius: 0 } }
            : e,
      );
      if (n.original.shape === "ellipse")
        diagnostics.push(
          diag("ellipse-contour-approximation", [n.id], { segments: 64 }),
        );
      if (roundedApprox)
        diagnostics.push(
          diag("rounded-corner-quantization", [n.id], { radiusPx: s.radius }),
        );
      polygon(poly, ids, opaque);
      if (roundedApprox || (!e.rotation && e.shape !== "ellipse"))
        for (const p of poly) put(xcell(p.x), ycell(p.y), "+", ids);
      if (e.decorative && (b.h < dy || b.w < dx))
        for (const row of cells)
          for (const c of row)
            if (c.visibleRefs.includes(n.id)) {
              c.glyph = "=";
              c.continuation = false;
            }
      if (b.w < dx || b.h < dy)
        diagnostics.push(
          diag("small-element-quantization", [n.id], { bounds: b }),
        );
      if (
        n.backgroundFor ||
        (!e.decorative && n.type === "shape") ||
        n.type === "image"
      ) {
        const ref =
          options.displayRefs?.[n.backgroundFor ?? n.id] ??
          snapshot.byId[n.backgroundFor ?? n.id];
        write(
          n,
          ref,
          xcell(b.x) + 1,
          ycell(b.y),
          Math.max(0, xcell(b.x + b.w) - xcell(b.x) - 2),
          "ref",
        );
      }
      if (n.type === "image") {
        const alt =
          e.content ||
          snapshot.header.assets?.find((a) => a.id === e.assetId)
            ?.description ||
          "no description";
        write(
          n,
          `[image ${options.displayRefs?.[n.id] ?? n.ref}: ${alt}]`,
          xcell(b.x) + 1,
          ycell(b.y) + 1,
          Math.max(0, Math.floor(b.w / dx) - 2),
          "image",
        );
      }
      continue;
    }
    if (n.type === "table") {
      const nr = e.rows.length,
        nc = Math.max(...e.rows.map((r) => r.length)),
        cw = b.w / nc,
        ch = b.h / nr;
      polygon(
        outline({ ...e, shape: "rect", style: { ...e.style, radius: 0 } }),
        ids,
        (s.fill ?? "#ffffff") !== "none",
      );
      for (let i = 1; i < nr; i++)
        stroke(
          rotate(point(b.x, b.y + i * ch), e),
          rotate(point(b.x + b.w, b.y + i * ch), e),
          ids,
        );
      for (let j = 1; j < nc; j++)
        stroke(
          rotate(point(b.x + j * cw, b.y), e),
          rotate(point(b.x + j * cw, b.y + b.h), e),
          ids,
        );
      for (let i = 0; i < nr; i++)
        for (let j = 0; j < nc; j++) {
          const p = rotate(
            point(
              b.x + j * cw + 7,
              b.y + i * ch + Math.min(s.fontSize, ch - 4) - s.fontSize / 2,
            ),
            e,
          );
          write(
            n,
            e.rows[i][j] ?? "",
            xcell(p.x),
            ycell(p.y),
            Math.max(0, Math.floor((cw - 14) / dx)),
          );
        }
      diagnostics.push(
        diag("table-grid-approximation", [n.id], {
          rows: nr,
          columns: nc,
          allCellsInDetail: true,
        }),
      );
      if (e.rotation)
        diagnostics.push(diag("rotated-table-text-approximation", [n.id]));
      continue;
    }
    if (n.type === "text") {
      const own = owner(n),
        isLabel = options.contentMode === "diagram-labels" && own;
      if (options._omitText || (isLabel && labelled.has(own))) {
        omitted.add(n.id);
        continue;
      }
      if (isLabel) labelled.add(own);
      const lines = isLabel ? n.lines.slice(0, 1) : n.lines;
      const px =
        b.x + (s.align === "center" ? b.w / 2 : s.align === "right" ? b.w : 0);
      for (let i = 0; i < lines.length; i++) {
        const py = b.y + s.fontSize / 2 + i * s.fontSize * s.lineHeight,
          p = rotate(point(px, py), e),
          y = ycell(p.y);
        if (textRows.has(n.id + ":" + y)) partial.add(n.id);
        textRows.set(n.id + ":" + y, true);
        write(
          n,
          lines[i],
          xcell(p.x),
          y,
          Math.floor(b.w / dx),
          "text",
          s.align,
        );
      }
      if (isLabel)
        diagnostics.push(
          diag("diagram-body-spatial-omission", [own], {
            fullContentInDetail: true,
          }),
        );
      continue;
    }
    omitted.add(n.id);
    diagnostics.push(diag("unsupported-element", [n.id], { type: n.type }));
  }
  for (const pair of collisionPairs) {
    const [a, b] = pair.split("|"),
      na = snapshot.nodes.find((n) => n.id === a),
      nb = snapshot.nodes.find((n) => n.id === b);
    diagnostics.push(
      diag(
        overlap(na.bounds, nb.bounds)
          ? "source-text-overlap"
          : "text-quantization-collision",
        [a, b],
      ),
    );
  }
  const linePairs = new Set(),
    cellLinePairs = new Map();
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < columns; x++) {
      const c = cells[y][x],
        ids = [
          ...new Set(
            c.paints
              .filter((p) => p.kind === "line" || p.kind === "arrow")
              .map((p) => p.elementId),
          ),
        ];
      for (let i = 0; i < ids.length; i++)
        for (let j = i + 1; j < ids.length; j++) {
          const key = [ids[i], ids[j]].sort(cmp).join("|");
          linePairs.add(key);
          if (!cellLinePairs.has(key)) cellLinePairs.set(key, []);
          cellLinePairs.get(key).push({ x, y });
        }
    }
  for (const pair of linePairs) {
    const ids = pair.split("|"),
      hit = snapshot.relations.contacts.find(
        (c) => c.elementIds.includes(ids[0]) && c.elementIds.includes(ids[1]),
      );
    const collided = cellLinePairs
      .get(pair)
      .filter(
        (c) =>
          !hit ||
          (hit.kind !== "coincident" &&
            (Math.abs(v.x + c.x * dx - hit.point.x) > dx ||
              Math.abs(v.y + c.y * dy - hit.point.y) > dy)),
      );
    if (collided.length)
      diagnostics.push(
        diag("line-quantization-collision", ids, {
          cells: collided,
          semanticConnection: "unconfirmed",
        }),
      );
  }
  for (const id of hidden)
    diagnostics.push(
      diag("grid-overpaint", [id], {
        paintHistoryInCells: true,
        sourceOcclusionNotAssumed: true,
      }),
    );
  // Source occlusion is tested in continuous geometry, separate from cell overpaint.
  for (let i = 0; i < ordered.length; i++) {
    const n = ordered[i];
    if (!n.geometry || n.geometry.length <= EPS) continue;
    for (const q of ordered
      .slice(i + 1)
      .filter(
        (q) =>
          q.type === "image" ||
          q.type === "table" ||
          (q.type === "shape" &&
            q.original.style.fill &&
            q.original.style.fill !== "none"),
      )) {
      const shape = ["image", "table"].includes(q.type)
        ? {
            ...q.original,
            shape: "rect",
            style: { ...q.original.style, radius: 0 },
          }
        : q.original;
      const poly = outline(shape),
        cuts = [0, 1];
      const g = n.geometry,
        vx = g.end.x - g.start.x,
        vy = g.end.y - g.start.y;
      for (let j = 0; j < poly.length; j++) {
        const hit = intersection(g, {
          start: poly[j],
          end: poly[(j + 1) % poly.length],
        });
        if (hit)
          cuts.push(
            Math.abs(vx) >= Math.abs(vy)
              ? (hit.point.x - g.start.x) / vx
              : (hit.point.y - g.start.y) / vy,
          );
      }
      cuts.sort((a, b) => a - b);
      const intervals = [];
      for (let j = 1; j < cuts.length; j++) {
        const lo = Math.max(0, cuts[j - 1]),
          hi = Math.min(1, cuts[j]),
          mid = (lo + hi) / 2;
        if (
          hi - lo > EPS &&
          inside(point(g.start.x + vx * mid, g.start.y + vy * mid), poly)
        )
          intervals.push({ from: lo, to: hi });
      }
      if (intervals.length)
        diagnostics.push(
          diag("source-occlusion", [n.id, q.id], {
            intervals,
            contourSampled:
              q.original.shape === "ellipse" || !!q.original.style.radius,
            paintHistoryInCells: true,
          }),
        );
    }
  }
  for (const id of partial)
    diagnostics.push(
      diag("text-or-ref-approximation", [id], { fullContentInDetail: true }),
    );
  for (const n of ordered.filter((n) => n.geometry?.arrow.length)) {
    const p = n.geometry.end,
      c = cells[ycell(p.y)]?.[xcell(p.x)];
    if (
      !c ||
      !c.visibleRefs.includes(n.id) ||
      !["v", "^", "<", ">"].includes(c.glyph)
    )
      diagnostics.push(
        diag("arrowhead-hidden-or-ambiguous", [n.id], {
          end: p,
          nextRead:
            "Increase columns or use an endpoint viewport; do not reroute",
        }),
      );
  }
  const visibleIds = new Set(cells.flat().flatMap((c) => c.visibleRefs));
  const nonVisual = snapshot.nodes
    .filter(
      (n) =>
        (n.type === "group" && n.kind !== "card") || n.geometry?.length <= EPS,
    )
    .map((n) => n.id);
  for (const n of snapshot.nodes)
    if (!visibleIds.has(n.id) && !nonVisual.includes(n.id)) {
      omitted.add(n.id);
      diagnostics.push(
        diag("not-visible-in-grid", [n.id], { fullContentInDetail: true }),
      );
    }
  for (const id of visibleIds) omitted.delete(id);
  const counts = {
    total: snapshot.nodes.length,
    represented: visibleIds.size,
    omitted: omitted.size,
    partial: partial.size,
    nonVisual: nonVisual.length,
    cards: snapshot.structure.cards.length,
  };
  const lines = cells.map((row) =>
    row.map((c) => (c.continuation ? "" : c.glyph || " ")).join(""),
  );
  // A wide glyph can never outlive only half of its two cells.
  if (lines.some((line) => displayWidth(line) !== columns))
    throw new Error("GRID_WIDTH_INVARIANT");
  const grid = {
    columns,
    rows,
    cellAspect,
    cellWidthPx: dx,
    cellHeightPx: dy,
    viewport: v,
    uniformScale: true,
    rounding: "nearest cell",
    verticalExtentPx: rows * dy,
  };
  const header = `${snapshot.header.slideId} · r${snapshot.header.revision} · deck r${snapshot.header.deckRevision} · selected ${(snapshot.header.selectedElementIds || []).map((id) => snapshot.byId[id] ?? id).join(",") || "none"} · ${columns}×${rows} cells (cell ${cellAspect}:1)${options._omitText ? " · budget: text omitted" : ""}`;
  const renderedRefs = snapshot.nodes.filter(
    (n) =>
      n.kind === "card" ||
      (n.type === "shape" && !n.backgroundFor && !n.original.decorative) ||
      n.type === "image" ||
      n.geometry?.length > EPS,
  );
  const refLegend = renderedRefs.map((n) => `${n.ref}=${n.id}`).join(", ");
  const styleGroups = new Map();
  for (const n of snapshot.nodes.filter(
    (n) => n.type === "text" || n.type === "shape" || n.geometry?.length > EPS,
  )) {
    const s = n.original.style,
      label =
        n.type === "text"
          ? `${s.fontSize ?? 28}px/${s.fontWeight ?? 400} ${s.color ?? textStyle.color}${s.italic ? " italic" : ""}`
          : n.type === "shape"
            ? `fill ${s.fill ?? "none"} stroke ${s.stroke ?? "none"}`
            : `stroke ${s.stroke ?? "#172b4d"}`;
    const ids = styleGroups.get(label) ?? [];
    ids.push(n.backgroundFor ?? n.id);
    styleGroups.set(label, ids);
  }
  const styles = [...styleGroups]
    .map(([s, ids]) => `${[...new Set(ids)].join(",")}: ${s}`)
    .join("; ");
  const detailRequired =
    diagnostics.length > 0 || counts.omitted > 0 || counts.partial > 0;
  const framed = options.frame !== false;
  const body = framed
    ? [
        "+" + "-".repeat(columns) + "+",
        ...lines.map((s) => "|" + s + "|"),
        "+" + "-".repeat(columns) + "+",
      ].join("\n")
    : lines
        .map((s) => (options.trimRight ? s.replace(/ +$/u, "") : s))
        .join("\n");
  let text = [
    header,
    body,
    `ref: ${refLegend}`,
    `style: ${styles}`,
    `elements ${counts.total} / in map ${counts.represented} / omitted ${counts.omitted} / partial ${counts.partial} / non-visual ${counts.nonVisual}. approx: glyph width, font, corners${diagnostics.length ? `; ${diagnostics.length} diagnostics, detail/zoom needed` : ""}.`,
  ].join("\n");
  const nextRead = {
    detail: "getLayoutDetail(snapshot, actualIdOrRef)",
    enlarge: { columns: Math.min(384, columns * 2) },
    crop: 'renderLayoutText(snapshot, {viewport: detail.bounds, columns:96, contentMode:"full"})',
  };
  if (options.maxChars !== undefined && codepoints(text) > options.maxChars) {
    if (!options._omitText) {
      const result = renderLayoutText(snapshot, {
        ...options,
        _omitText: true,
      });
      result.diagnostics.push(
        diag(
          "budget-text-omission",
          snapshot.nodes.filter((n) => n.type === "text").map((n) => n.id),
          { maxChars: options.maxChars, fullContentInDetail: true },
        ),
      );
      result.detailRequired = true;
      return result;
    }
    diagnostics.push(
      diag(
        "budget-unrepresentable",
        snapshot.nodes.map((n) => n.id),
        {
          maxChars: options.maxChars,
          requiredChars: codepoints(text),
          fullMapInLines: true,
        },
      ),
    );
    text = null;
  }
  return {
    text,
    lines,
    grid,
    cells,
    refs: clone(snapshot.refs),
    diagnostics,
    counts,
    detailRequired: detailRequired || text === null,
    nextRead,
  };
}
