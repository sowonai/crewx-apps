/** Lossless, deterministic Node/browser view projection. No AI, image or I/O. */
import { splitLayoutContent, CONTEXT_BUDGET } from "./layout-payload.mjs";
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const round = (n) => Math.round(n * 10) / 10;
const q = JSON.stringify;
const OVERLAP_EPSILON = 1e-6;
const styleKeys = {
  fontFamily: "font",
  fontSize: "size",
  fontWeight: "weight",
  italic: "italic",
  align: "align",
  color: "color",
  lineHeight: "lh",
  fill: "fill",
  stroke: "stroke",
  strokeWidth: "sw",
  radius: "r",
};
const canonical = (s) =>
  Object.fromEntries(
    Object.keys(styleKeys)
      .filter((k) => Object.hasOwn(s, k))
      .map((k) => [k, s[k]]),
  );
const styleText = (s, type = "") => {
  const tokens = [];
  if (Object.hasOwn(s, "fontSize") || Object.hasOwn(s, "fontWeight"))
    tokens.push(`${s.fontSize ?? 28}/${s.fontWeight ?? 400}`);
  if (Object.hasOwn(s, "color")) tokens.push(s.color);
  for (const [k, v] of Object.entries(canonical(s))) {
    if (["fontSize", "fontWeight", "color"].includes(k)) continue;
    if (k === "fontFamily") tokens.push("font " + q(v));
    else if (k === "align") tokens.push(v);
    else if (k === "italic") tokens.push(v ? "i" : "i0");
    else if (k === "lineHeight") tokens.push("lh" + v);
    else if (k === "radius") tokens.push("r" + v);
    else if (k === "strokeWidth")
      tokens.push((["line", "connector"].includes(type) ? "" : "w") + v);
    else tokens.push(styleKeys[k] + " " + v);
  }
  return "{" + tokens.join(" ") + "}";
};
const geom = (b) => `${round(b.x)},${round(b.y)} ${round(b.w)}x${round(b.h)}`;
const area = (ns) => {
  const x = Math.min(...ns.map((e) => e.bounds.x)),
    y = Math.min(...ns.map((e) => e.bounds.y));
  return {
    x,
    y,
    w: Math.max(...ns.map((e) => e.bounds.x + e.bounds.w)) - x,
    h: Math.max(...ns.map((e) => e.bounds.y + e.bounds.h)) - y,
  };
};
const reading = (a, b) =>
  a.bounds.y - b.bounds.y || a.bounds.x - b.bounds.x || cmp(a.id, b.id);
function bands(nodes, axis) {
  const size = axis === "x" ? "w" : "h";
  const ordered = [...nodes].sort(
    (a, b) => a.bounds[axis] - b.bounds[axis] || reading(a, b),
  );
  let end = -Infinity;
  const out = [];
  for (const e of ordered) {
    const start = e.bounds[axis];
    if (!out.length || start >= end - OVERLAP_EPSILON) {
      out.push([]);
      end = -Infinity;
    }
    out.at(-1).push(e);
    end = Math.max(end, start + e.bounds[size]);
  }
  return out;
}
function intersects(a, b) {
  const rect = (e) => {
    const r = (e.rotation * Math.PI) / 180,
      b = e.bounds,
      w = Math.abs(b.w * Math.cos(r)) + Math.abs(b.h * Math.sin(r)),
      h = Math.abs(b.h * Math.cos(r)) + Math.abs(b.w * Math.sin(r));
    return { x: b.x + (b.w - w) / 2, y: b.y + (b.h - h) / 2, w, h };
  };
  const A = rect(a),
    B = rect(b);
  return (
    A.x < B.x + B.w - OVERLAP_EPSILON &&
    A.x + A.w > B.x + OVERLAP_EPSILON &&
    A.y < B.y + B.h - OVERLAP_EPSILON &&
    A.y + A.h > B.y + OVERLAP_EPSILON
  );
}
/** Input is readSlide(). Header carries action inputs; full body is reversible. */
export function buildSlideTree(
  full,
  {
    header = {},
    selectedIds = full.selectedElementIds ?? [],
    contentLimit = Infinity,
  } = {},
) {
  const els = full.elements,
    byId = new Map(els.map((e) => [e.id, e])),
    children = new Map(),
    selected = new Set(selectedIds),
    lines = [],
    emitted = [];
  for (const e of els)
    if (e.parentId) {
      if (!children.has(e.parentId)) children.set(e.parentId, []);
      children.get(e.parentId).push(e);
    }
  const bases = {};
  const normalized = (e) =>
    canonical(
      Object.fromEntries(
        Object.entries(e.style).filter(
          ([k, v]) => v !== fixedDefaults(e.type)[k],
        ),
      ),
    );
  for (const type of [...new Set(els.map((e) => e.type))].sort()) {
    const list = els.filter((e) => e.type === type);
    const common = Object.fromEntries(
      Object.entries(normalized(list[0])).filter(
        ([k, v]) =>
          !["fontSize", "fontWeight"].includes(k) &&
          list.length >= 2 &&
          list.every((e) => normalized(e)[k] === v),
      ),
    );
    // A type-wide repeated bundle needs one declaration and no per-element refs.
    if (Object.keys(common).length) bases[type] = common;
  }
  const delta = (e) =>
    Object.fromEntries(
      Object.entries(normalized(e)).filter(
        ([k, v]) => bases[e.type]?.[k] !== v,
      ),
    );
  // Reusable bundles are selected by savings, then numbered at first output use.
  // Keep size/weight atomic: their slash shorthand restores both defaults.
  const rest = new Map(els.map((e) => [e.id, { ...delta(e) }])),
    bundles = new Map(els.map((e) => [e.id, []]));
  const cost = (text) =>
    text === "{}"
      ? 0
      : (
          text.match(/#[a-fA-F0-9]+|[a-zA-Z]+|[-+]?\d+(?:\.\d+)?|[^\s]/g) ?? []
        ).reduce(
          (n, t) => n + (t.startsWith("#") ? 4 : t.length > 8 ? 2 : 1),
          0,
        );
  while (true) {
    const candidates = new Map();
    for (const v of rest.values()) {
      const text = Object.fromEntries(
        Object.entries(v).filter(([k]) =>
          [
            "fontFamily",
            "fontSize",
            "fontWeight",
            "italic",
            "align",
            "color",
            "lineHeight",
          ].includes(k),
        ),
      );
      const paint = Object.fromEntries(
        Object.entries(v).filter(
          ([k]) =>
            ![
              "fontFamily",
              "fontSize",
              "fontWeight",
              "italic",
              "align",
              "color",
              "lineHeight",
            ].includes(k),
        ),
      );
      const singles = Object.entries(v)
        .filter(([k]) => !["fontSize", "fontWeight"].includes(k))
        .map(([k, x]) => ({ [k]: x }));
      for (const b of [v, text, paint, ...singles])
        if (Object.keys(b).length)
          candidates.set(q(canonical(b)), canonical(b));
    }
    let best = null;
    for (const [key, b] of candidates) {
      const ids = els
        .filter((e) =>
          Object.entries(b).every(([k, v]) => rest.get(e.id)[k] === v),
        )
        .map((e) => e.id);
      const gain =
        ids.reduce(
          (n, id) =>
            n +
            cost(styleText(rest.get(id))) -
            cost(
              styleText(
                Object.fromEntries(
                  Object.entries(rest.get(id)).filter(
                    ([k]) => !Object.hasOwn(b, k),
                  ),
                ),
              ),
            ) -
            2,
          0,
        ) -
        cost(styleText(b)) -
        3;
      if (
        ids.length >= 2 &&
        gain > 0 &&
        (!best || gain > best.gain || (gain === best.gain && key < best.key))
      )
        best = { key, b, ids, gain };
    }
    if (!best) break;
    for (const id of best.ids) {
      bundles.get(id).push(best.key);
      for (const k of Object.keys(best.b)) delete rest.get(id)[k];
    }
  }
  const classes = new Map(),
    definitions = [];
  const sty = (e) => {
    let text = "";
    for (const key of bundles.get(e.id)) {
      if (!classes.has(key)) {
        const name = "c" + (classes.size + 1);
        classes.set(key, name);
        definitions.push("." + name + styleText(JSON.parse(key)));
      }
      text += " ." + classes.get(key);
    }
    if (Object.keys(rest.get(e.id)).length)
      text += " " + styleText(rest.get(e.id), e.type);
    return text;
  };
  const tie = new Map();
  for (const e of els) {
    const peers = els.filter((x) => x.zOrder === e.zOrder);
    if (peers.some((x) => x !== e && intersects(e, x)))
      tie.set(e.id, peers.indexOf(e));
  }
  const attrs = (e, parent) => {
    const b = { ...e.bounds };
    if (parent) {
      b.x = round(e.bounds.x) - round(parent.bounds.x);
      b.y = round(e.bounds.y) - round(parent.bounds.y);
    }
    const position = parent
      ? `${b.x < 0 ? "" : "+"}${round(b.x)},${b.y < 0 ? "" : "+"}${round(b.y)} ${round(b.w)}x${round(b.h)}`
      : geom(b);
    emitted.push(e);
    let text = `#${e.id} [${position}]${"\0" + e.id + "\0"}${sty(e)}`;
    if (Object.hasOwn(e, "from") || Object.hasOwn(e, "to"))
      text = text.replace(" [", ` ${e.from ?? "-"}->${e.to ?? "-"} [`);
    if (e.rotation) text += ` rotate:${e.rotation}`;
    if (Object.hasOwn(e, "shape")) text += " shape:" + q(e.shape);
    if (Object.hasOwn(e, "decorative"))
      text += e.decorative ? " deco" : " deco0";
    // Nesting supplies parent only for genuine parent links, never XY wrappers.
    if (e.parentId && !parent) text += ` parent:${q(e.parentId)}`;
    for (const k of ["assetId"])
      if (Object.hasOwn(e, k)) text += ` ${k}:${q(e[k])}`;
    if (e.assetId) {
      const asset = full.assets.find((a) => a.id === e.assetId);
      if (asset) text += ` asset:${q(asset)}`;
    }
    if (e.content) {
      const content =
        e.content.length > contentLimit
          ? e.content.slice(0, contentLimit) +
            `...(+${e.content.length - contentLimit} chars; read_view detail #${e.id})`
          : e.content;
      text += " " + q(content);
    }
    if (e.rows) text += " rows:" + q(e.rows);
    return text;
  };
  function emit(e, indent, parent) {
    const kids = children.get(e.id) ?? [];
    const bg =
      e.type === "group"
        ? [...kids]
            .sort((a, b) => a.zOrder - b.zOrder || reading(a, b))
            .find(
              (c) =>
                c.type === "shape" &&
                !children.get(c.id)?.length &&
                !c.content &&
                !c.rows &&
                c.rotation === 0 &&
                Object.keys(c.bounds).every(
                  (k) => c.bounds[k] === e.bounds[k],
                ) &&
                !c.from &&
                !c.to &&
                !c.assetId,
            )
        : null;
    const kind =
      e.type === "group" ? "box" : e.type === "connector" ? "link" : e.type;
    let line =
      indent + (selected.has(e.id) ? "*" : "") + kind + " " + attrs(e, parent);
    if (bg) {
      const bgText = attrs(bg, e).replace(/ \[\+0,\+0 [^\]]*\]/, "");
      line += ` bg(${selected.has(bg.id) ? "*" : ""}${bgText})`;
    }
    lines.push(line);
    if (kids.length)
      cut(
        kids.filter((c) => c !== bg),
        indent + "  ",
        e,
        false,
        null,
        true,
      );
  }
  function cut(
    nodes,
    indent,
    parent,
    preferX = false,
    containerKind = null,
    boxRoot = false,
  ) {
    if (!nodes.length) return;
    if (nodes.length === 1) {
      emit(nodes[0], indent, parent);
      return;
    }
    // Prefer genuine horizontal bands; if no y gap exists, take a vertical gap.
    // This gives revenue label/bar/amount rows, without template/id heuristics.
    let parts = bands(nodes, preferX ? "x" : "y"),
      kind = preferX ? "row" : "stack",
      axis = preferX ? "x" : "y";
    // A vertical gutter spanning adjacent horizontal bands belongs to a column
    // block. Keep full-width headings/footers outside it. No ids/template rules.
    const aligned = (part) => {
      const centers = part.map((e) => e.bounds.y + e.bounds.h / 2);
      return (
        Math.max(...centers) - Math.min(...centers) <=
        Math.max(...part.map((e) => e.bounds.h)) * 0.15
      );
    };
    if (
      !preferX &&
      parts.length > 1 &&
      parts.filter((p) => !aligned(p)).length >= 2
    ) {
      let block = null;
      for (let start = 0; start < parts.length; start++)
        for (let end = parts.length; end > start + 1; end--) {
          const combined = parts.slice(start, end).flat();
          if (
            bands(combined, "x").length > 1 &&
            (!block || end - start > block.end - block.start)
          )
            block = { start, end, combined };
        }
      if (block) {
        for (const p of parts.slice(0, block.start))
          cut(p, indent, parent, false, containerKind, boxRoot);
        cut(block.combined, indent, parent, true, containerKind, boxRoot);
        for (const p of parts.slice(block.end))
          cut(p, indent, parent, false, containerKind, boxRoot);
        return;
      }
    }
    if (parts.length === 1) {
      parts = bands(nodes, preferX ? "y" : "x");
      kind = preferX ? "stack" : "row";
      axis = preferX ? "y" : "x";
    }
    if (preferX && parts.length > 2) {
      const score = (ns) =>
        bands(ns, "y").reduce(
          (n, p) => n + (p.length >= 2 && aligned(p) ? p.length : 0),
          0,
        );
      let best = 1,
        bestScore = -1;
      for (let i = 1; i < parts.length; i++) {
        const n =
          score(parts.slice(0, i).flat()) + score(parts.slice(i).flat());
        if (n > bestScore) {
          best = i;
          bestScore = n;
        }
      }
      parts = [parts.slice(0, best).flat(), parts.slice(best).flat()];
    }
    if (parts.length === 1) {
      lines.push(indent + `overlap [${geom(area(nodes))}]`);
      for (const e of [...nodes].sort(
        (a, b) =>
          a.zOrder - b.zOrder ||
          (tie.has(a.id) && tie.has(b.id)
            ? tie.get(a.id) - tie.get(b.id)
            : reading(a, b)),
      ))
        emit(e, indent + "  ", parent);
      return;
    }
    const boxes = parts.map(area),
      first = boxes[0],
      same = boxes.every((b) => b.w === first.w && b.h === first.h),
      gaps = boxes
        .slice(1)
        .map(
          (b, i) =>
            b[axis] - boxes[i][axis] - boxes[i][axis === "x" ? "w" : "h"],
        );
    const repeated = same && gaps.every((g) => g === gaps[0]);
    // An orthogonal cut is structure, even without equal-sized children.
    // The first cut inside a real box merely wraps its own children.
    const show =
      !boxRoot &&
      ((containerKind && kind !== containerKind) ||
        (kind === "row" && !containerKind) ||
        same);
    if (show)
      lines.push(
        indent +
          `${kind} [${geom(area(nodes))}]${same ? " " + parts.length + "x " + round(first.w) + "x" + round(first.h) : ""}${repeated ? " gap " + round(gaps[0]) : ""}`,
      );
    const childIndent = indent + (show ? "  " : ""),
      childKind = show ? kind : containerKind;
    for (let i = 0; i < parts.length; ) {
      // Preserve consecutive repeated siblings within a heterogeneous cut.
      // Raw sizes/gaps, never rounded display values, decide equality.
      let end = i + 1;
      if (!repeated && i + 2 < parts.length) {
        const gap = gaps[i];
        while (
          end < parts.length &&
          boxes[end].w === boxes[i].w &&
          boxes[end].h === boxes[i].h &&
          gaps[end - 1] === gap
        )
          end++;
      }
      if (end - i >= 3) {
        cut(
          parts.slice(i, end).flat(),
          childIndent,
          parent,
          axis === "x",
          childKind,
        );
        i = end;
      } else {
        cut(parts[i], childIndent, parent, false, childKind);
        i++;
      }
    }
  }
  const top = els.filter((e) => !e.parentId || !byId.has(e.parentId));
  const placed = top.filter(
    (e) => !["line", "connector"].includes(e.type) && !e.decorative,
  );
  cut(placed, "", null);
  for (const e of top.filter((e) => !placed.includes(e)).sort(reading))
    emit(e, "", null);
  // Spatial output order implies paint order. Only components with inversions
  // need explicit paint ranks; every overlapping pair in them is pinned.
  const paint = [...els].sort(
    (a, b) => a.zOrder - b.zOrder || els.indexOf(a) - els.indexOf(b),
  );
  const ranks = new Map(paint.map((e, i) => [e.id, i]));
  const outputRanks = new Map(emitted.map((e, i) => [e.id, i]));
  const remaining = new Set(els),
    explicit = new Set();
  while (remaining.size) {
    const component = [remaining.values().next().value];
    remaining.delete(component[0]);
    for (let i = 0; i < component.length; i++)
      for (const e of remaining)
        if (intersects(component[i], e)) {
          component.push(e);
          remaining.delete(e);
        }
    if (
      component.some((a) =>
        component.some(
          (b) =>
            a !== b &&
            intersects(a, b) &&
            Math.sign(ranks.get(a.id) - ranks.get(b.id)) !==
              Math.sign(outputRanks.get(a.id) - outputRanks.get(b.id)),
        ),
      )
    )
      for (const e of component) explicit.add(e.id);
  }
  for (let i = 0; i < lines.length; i++)
    lines[i] = lines[i].replace(/\0([\w-]+)\0/g, (_, id) =>
      explicit.has(id) ? " z" + ranks.get(id) : "",
    );

  const slide = `slide #${full.slideId} ${q(header.name ?? "")} ${header.slideIndex ?? 1}/${header.slideCount ?? 1} ${full.canvas.width}x${full.canvas.height}px bg ${full.background}`;
  const defaults = Object.entries(bases)
    .map(([t, s]) => `${t}${styleText(s, t)}`)
    .join(" ");
  const warnings = [...(full.diagnostics ?? [])]
    .sort((a, b) => cmp(q(a), q(b)))
    .map(
      (w) =>
        `warn ${w.elementIds.map((id) => "#" + id).join(",")} ${w.kind} ${q(w.message)}`,
    );
  return [
    slide,
    defaults ? "defaults " + defaults : "",
    definitions.length ? "css " + definitions.join(" ") : "",
    ...lines,
    ...warnings,
  ]
    .filter(Boolean)
    .join("\n");
}
export function treeHeader(m, incomplete = false) {
  return {
    source: m.source,
    deckId: m.deckId,
    slideId: m.slideId,
    expectedVersion: m.committedVersion ?? null,
    expectedRevision: m.committedSlideRevision ?? null,
    snapshotVersion: m.snapshotVersion,
    durationMs: m.durationMs ?? 3000,
    motion: m.motion ?? "none",
    dirty: !!m.dirty,
    selectedIds: m.selectedIds ?? [],
    ...(m.saveState && m.saveState !== "saved" && m.saveState !== "dirty"
      ? { saveState: m.saveState }
      : {}),
    ...(m.editing ? { editing: true } : {}),
    ...(m.gesturing ? { gesturing: true } : {}),
    ...(m.presenting ? { presenting: true } : {}),
    ...(incomplete ? { incomplete: true } : {}),
  };
}
/** Full build is reversible. Budgeted context folds only content; never geometry. */
export function buildTreePayload(
  full,
  m,
  { maxBytes = CONTEXT_BUDGET.maxBytes } = {},
) {
  let limit = Infinity,
    incomplete = false,
    body,
    text,
    content;
  const header = () => q(wireHeader(m, incomplete));
  const fits = () =>
    new TextEncoder().encode(q({ content })).length <= maxBytes &&
    content.length <= CONTEXT_BUDGET.maxBlocks;
  do {
    body = full
      ? buildSlideTree(full, {
          header: m,
          selectedIds: m.selectedIds,
          contentLimit: limit,
        })
      : "home · no slide";
    text = header() + "\n" + body;
    content = splitLayoutContent(text);
    if (fits()) break;
    if (limit === 0) throw Error("CONTEXT_BUDGET");
    limit =
      limit === Infinity
        ? Math.min(
            2048,
            Math.max(0, ...full.elements.map((e) => e.content.length)),
          )
        : Math.floor(limit / 2);
    incomplete = true;
  } while (true);
  return {
    text,
    content,
    metadata: treeHeader(m, incomplete),
    sections: { header: header(), tree: body },
    incomplete,
  };
}

/** Compact transport header; metadata retains public action field names. */
export function wireHeader(m, incomplete = false) {
  const h = treeHeader(m, incomplete);
  return {
    source: h.source,
    deckId: h.deckId,
    slideId: h.slideId,
    expectedVersion: h.expectedVersion,
    expectedRevision: h.expectedRevision,
    snapshotVersion: h.snapshotVersion,
    durationMs: h.durationMs,
    motion: h.motion,
    dirty: h.dirty,
    selectedIds: h.selectedIds,
    view:
      m.source === "view"
        ? m.slideId
          ? (m.viewState ?? "pending")
          : "home"
        : "unavailable",
    ...(h.saveState ? { saveState: h.saveState } : {}),
    ...(h.editing ? { editing: true } : {}),
    ...(h.gesturing ? { gesturing: true } : {}),
    ...(h.presenting ? { presenting: true } : {}),
    ...(incomplete ? { incomplete: true } : {}),
  };
}

export function fixedDefaults(type) {
  const text = {
    fontFamily: "Malgun Gothic",
    fontSize: 28,
    fontWeight: 400,
    align: "left",
    color: "#172b4d",
    lineHeight: 1.3,
    italic: false,
  };
  return {
    ...text,
    ...(type === "shape"
      ? { fill: "none", stroke: "none", strokeWidth: 1, radius: 0 }
      : ["line", "connector"].includes(type)
        ? { stroke: "#172b4d", strokeWidth: 2 }
        : type === "table"
          ? { fill: "#ffffff", stroke: "#94a3b8", strokeWidth: 1 }
          : {}),
  };
}
