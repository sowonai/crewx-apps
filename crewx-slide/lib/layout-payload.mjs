/** Browser/Node pure projections; no I/O, image generation or Mermaid runtime. */
import { renderLayoutText, getLayoutDetail } from "./layout-text.mjs";
const utf8 = (v) => new TextEncoder().encode(v).length;
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
export const CONTEXT_BUDGET = Object.freeze({
  maxBytes: 30000,
  maxString: 1800,
  maxBlocks: 180,
});
function letter(n) {
  let out = "";
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}
/** Preserve every byte of whitespace; split at row/section boundaries when possible. */
export function splitLayoutContent(text, maxString = 1800) {
  if (!Number.isInteger(maxString) || maxString < 2 || maxString > 1800)
    throw Error("BLOCK_LIMIT_INVALID");
  const parts = [];
  let part = "";
  for (const row of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    if (part.length + row.length > maxString && part) {
      parts.push(part);
      part = "";
    }
    let rest = row;
    while (rest.length > maxString) {
      let at = maxString;
      if (/[\uD800-\uDBFF]/.test(rest[at - 1])) at--;
      parts.push(rest.slice(0, at));
      rest = rest.slice(at);
    }
    part += rest;
  }
  if (part) parts.push(part);
  return parts.map((text) => ({ type: "text", text }));
}
/** Resolve snapshot-scoped display aliases to stable original refs and actual IDs. */
export function layoutAliases(snapshot, selectedIds = []) {
  const primary = snapshot.nodes.filter(
    (n) =>
      n.kind === "card" ||
      n.type === "group" ||
      n.type === "image" ||
      n.type === "table" ||
      (n.type === "shape" && !n.backgroundFor && !n.original.decorative) ||
      n.geometry ||
      (!n.original.parentId && n.type === "text"),
  );
  const ids = new Set([
    ...primary.map((n) => n.id),
    ...selectedIds,
    ...snapshot.relations.explicit
      .filter((r) => r.kind === "connection" && r.confirmed)
      .flatMap((r) => [r.from, r.to]),
  ]);
  const aliases = {},
    refs = {};
  [...ids].sort(cmp).forEach((id, i) => {
    if (!Object.hasOwn(snapshot.byId, id)) throw Error("ELEMENT_NOT_FOUND");
    aliases[id] = letter(i);
    refs[letter(i)] = { id, ref: snapshot.byId[id] };
  });
  return { aliases, refs };
}
// Numeric Mermaid entities prevent user data from introducing directives, markup or grammar.
export function escapeMermaidLabel(text) {
  return [...String(text)]
    .map((c) =>
      c === "\n"
        ? "<br/>"
        : /^[\p{L}\p{N} .,·_-]$/u.test(c)
          ? c
          : `#${c.codePointAt(0)};`,
    )
    .join("");
}
function nodeTexts(snapshot, id) {
  const n = snapshot.nodes.find((n) => n.id === id),
    detail = getLayoutDetail(snapshot, id);
  const ids = new Set([id, ...detail.descendants]);
  const inferred = snapshot.relations.inferred
    .filter(
      (r) =>
        r.kind === "spatial-containment" &&
        r.confirmed &&
        r.candidates[0] === id,
    )
    .map((r) => r.elementId);
  const ordered = (ns) =>
    ns.sort(
      (a, b) =>
        a.bounds.y - b.bounds.y || a.bounds.x - b.bounds.x || cmp(a.id, b.id),
    );
  const texts = ordered(
    snapshot.nodes.filter((n) => ids.has(n.id) && n.type === "text"),
  ).map((n) => n.original.content);
  if (!texts.length && n.original.content) texts.push(n.original.content);
  if (inferred.length)
    texts.push(
      "[inferred by visual containment]",
      ...ordered(snapshot.nodes.filter((n) => inferred.includes(n.id))).map(
        (n) => n.original.content,
      ),
    );
  return texts.length ? texts.join("\n") : id;
}
/** One flowchart per connected component. Geometry is never generated from Mermaid. */
export function renderLayoutMermaid(snapshot, aliases) {
  const lookup = new Map(snapshot.nodes.map((n) => [n.id, n]));
  const eligible = (id) => {
    const n = lookup.get(id);
    return (
      n &&
      !["image", "line", "connector"].includes(n.type) &&
      !n.original.decorative
    );
  };
  const edges = snapshot.relations.explicit
    .filter(
      (r) =>
        r.kind === "connection" &&
        r.confirmed &&
        eligible(r.from) &&
        eligible(r.to),
    )
    .sort((a, b) => cmp(a.elementId, b.elementId));
  const pending = new Set(edges.flatMap((e) => [e.from, e.to])),
    diagrams = [];
  while (pending.size) {
    const ids = new Set([[...pending].sort(cmp)[0]]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const e of edges)
        if (ids.has(e.from) || ids.has(e.to))
          for (const id of [e.from, e.to])
            if (!ids.has(id)) {
              ids.add(id);
              grew = true;
            }
    }
    for (const id of ids) pending.delete(id);
    const rows = [
      "flowchart TB",
      ...[...ids]
        .sort(cmp)
        .map(
          (id) =>
            `    ${aliases[id]}["${escapeMermaidLabel(nodeTexts(snapshot, id))}"]`,
        ),
      ...edges
        .filter((e) => ids.has(e.from))
        .map((e) => `    ${aliases[e.from]} --> ${aliases[e.to]}`),
    ];
    diagrams.push({ ids: [...ids].sort(cmp), text: rows.join("\n") });
  }
  return diagrams;
}
function displayRef(snapshot, aliases, node) {
  if (aliases[node.id]) return aliases[node.id];
  if (node.backgroundFor && aliases[node.backgroundFor])
    return `${aliases[node.backgroundFor]}(background)`;
  let parent = node.original.parentId;
  while (parent) {
    if (aliases[parent]) return `${aliases[parent]}(descendant)`;
    parent = snapshot.nodes.find((n) => n.id === parent)?.original.parentId;
  }
  return snapshot.byId[node.id];
}
function styles(snapshot, aliases) {
  const groups = new Map();
  for (const n of snapshot.nodes) {
    const s = n.original.style;
    const values =
      n.type === "text"
        ? [
            s.color && `text ${s.color}`,
            s.fontSize && `font ${s.fontSize}px/${s.fontWeight ?? 400}`,
          ]
        : n.type === "shape"
          ? [
              s.fill && `fill ${s.fill}`,
              s.stroke && s.stroke !== "none" && `stroke ${s.stroke}`,
            ]
          : n.geometry
            ? [s.stroke && `stroke ${s.stroke}`]
            : [];
    for (const value of values.filter(Boolean)) {
      if (!groups.has(value)) groups.set(value, new Set());
      groups.get(value).add(displayRef(snapshot, aliases, n));
    }
  }
  return [...groups]
    .map(([s, refs]) => `${[...refs].join(",")} ${s}`)
    .join("; ");
}
/** Report actual grid losses separately from complete diagram body relocation. */
function gridLosses(snapshot, map, diagrams) {
  const relocated = new Set();
  for (const d of diagrams)
    for (const id of d.ids) {
      relocated.add(id);
      for (const child of getLayoutDetail(snapshot, id).descendants)
        relocated.add(child);
      for (const r of snapshot.relations.inferred)
        if (
          r.kind === "spatial-containment" &&
          r.confirmed &&
          r.candidates[0] === id
        )
          relocated.add(r.elementId);
    }
  const reasons = new Map([
      ["text-or-ref-approximation", "narrow cell/row truncated"],
      ["grid-overpaint", "grid overlap"],
      ["not-visible-in-grid", "not visible in map"],
      ["viewport-clipping", "clipped at viewport edge"],
      ["unsupported-element", "unsupported element"],
    ]),
    losses = new Map();
  for (const diagnostic of map.diagnostics) {
    const reason = reasons.get(diagnostic.kind);
    if (!reason) continue;
    for (const id of diagnostic.elementIds ?? []) {
      const n = snapshot.nodes.find((n) => n.id === id);
      if (!n || (relocated.has(id) && n.type === "text")) continue;
      if (!losses.has(id)) losses.set(id, new Set());
      losses.get(id).add(reason);
    }
  }
  return [...losses].sort(([a], [b]) => cmp(a, b));
}
function lossSummary(snapshot, aliases, losses, limit = 700, legend = "") {
  const rows = [];
  let used = 0;
  for (const [id, reasons] of losses) {
    const ref = aliases[id] ?? snapshot.byId[id];
    const mapped =
      aliases[id] && legend.includes(`${ref}=${JSON.stringify(id)}`);
    const row = `${ref}${mapped ? "" : `(id=${JSON.stringify(id)})`}:${[...reasons].join("/")}`;
    if (rows.length >= 12 || used + row.length > limit) break;
    rows.push(row);
    used += row.length + 2;
  }
  return `Text/element losses ${losses.length}: ${rows.join("; ") || "none"}${losses.length > rows.length ? `; ${losses.length - rows.length} hidden` : ""}. Text/coordinate detail needed for these refs. R refs are original snapshot refs.`;
}
/** Metadata must explicitly declare saved or view. Alias scope is metadata.snapshotVersion. */
export function buildLayoutPayload(snapshot, metadata, options = {}) {
  if (
    !["saved", "view"].includes(metadata?.source) ||
    !metadata.snapshotVersion ||
    !metadata.deckId ||
    !metadata.slideId
  )
    throw Error("LAYOUT_METADATA_REQUIRED");
  if (metadata.source === "saved" && metadata.dirty)
    throw Error("SAVED_CANNOT_BE_DIRTY");
  const budget = { ...CONTEXT_BUDGET, ...options };
  if (
    budget.maxBytes < 2048 ||
    budget.maxBytes > 32768 ||
    budget.maxBlocks > 200 ||
    budget.maxBlocks < 1
  )
    throw Error("BUDGET_INVALID");
  const selectedIds = metadata.selectedIds ?? [],
    { aliases, refs } = layoutAliases(snapshot, selectedIds);
  const diagrams = renderLayoutMermaid(snapshot, aliases);
  const map = renderLayoutText(snapshot, {
    contentMode: diagrams.length ? "diagram-labels" : "full",
    displayRefs: aliases,
  });
  const mapText = map.lines.join("\n");
  const omissions = [];
  const headerData = {
    ...metadata,
    currentSlide: metadata.slideId,
    aliasScope: metadata.snapshotVersion,
    aliasRule: "snapshot-scoped; edit by actual id",
    grid: `${map.grid.columns}x${map.grid.rows}`,
  };
  let legend = Object.entries(refs)
    .map(([a, r]) => `${a}=${JSON.stringify(r.id)}`)
    .join(", ");
  let mermaid = diagrams
    .map(
      (d, i) =>
        `Diagram ${i + 1} (explicit from/to; coordinates per map)\n\`\`\`mermaid\n${d.text}\n\`\`\``,
    )
    .join("\n");
  let style = styles(snapshot, aliases);
  const losses = gridLosses(snapshot, map, diagrams);
  let lossLimit = 700;
  const limitations =
    "Approximations: coordinate quantization, fonts/corners/small gaps/arrowheads (separate from text loss). Image descriptions only; no OCR or guessed relations. Explicit parent vs visual-containment inference is distinguished in detail.";
  const notice = () =>
    `${diagrams.length ? "Diagram body positions are omitted from the map; body text not folded for the transfer budget moves intact into Mermaid, originals in detail. " : ""}${limitations}\n${lossSummary(snapshot, aliases, losses, lossLimit, legend)}\nincomplete=${losses.length > 0 || omissions.length > 0}; folded: ${omissions.join("; ") || "none"}; detail needed: ${map.detailRequired || omissions.length > 0}`;
  const sections = () => ({
    header: JSON.stringify({
      ...headerData,
      incomplete: losses.length > 0 || omissions.length > 0,
    }),
    map: `Text map\n${mapText}`,
    mermaid,
    legend: `ref: ${legend}\nstyle: ${style}`,
    notice: notice(),
  });
  const pack = () => {
    const s = sections();
    const text = Object.values(s).filter(Boolean).join("\n");
    const content = splitLayoutContent(text, budget.maxString);
    return {
      sections: s,
      text,
      content,
      bytes: utf8(JSON.stringify({ content })),
    };
  };
  let out = pack();
  const fits = () =>
    out.bytes <= budget.maxBytes && out.content.length <= budget.maxBlocks;
  if (!fits()) {
    lossLimit = 200;
    style = "request detail for exact styles";
    omissions.push("common styles");
    out = pack();
  }
  if (!fits() && mermaid) {
    mermaid = diagrams
      .map(
        (d, i) =>
          `Diagram ${i + 1}\n\`\`\`mermaid\nflowchart TB\n${d.ids.map((id) => `    ${aliases[id]}["${aliases[id]}"]`).join("\n")}\n${snapshot.relations.explicit
            .filter(
              (e) =>
                e.kind === "connection" &&
                e.confirmed &&
                d.ids.includes(e.from) &&
                d.ids.includes(e.to),
            )
            .map((e) => `    ${aliases[e.from]} --> ${aliases[e.to]}`)
            .join("\n")}\n\`\`\``,
      )
      .join("\n");
    omissions.push(
      `Mermaid body ${diagrams.flatMap((d) => d.ids).length} nodes: ${diagrams
        .flatMap((d) => d.ids)
        .slice(0, 12)
        .map((id) => aliases[id])
        .join(
          ",",
        )}; ${Math.max(0, diagrams.flatMap((d) => d.ids).length - 12)} more; detail needed`,
    );
    out = pack();
  }
  if (!fits()) {
    mermaid = "";
    omissions.push("Mermaid dropped: relation detail needed");
    out = pack();
  }
  if (!fits()) {
    const entries = Object.entries(refs);
    let retained = [];
    for (const [a, r] of entries) {
      legend = [...retained, `${a}=${JSON.stringify(r.id)}`].join(", ");
      out = pack();
      if (!fits()) break;
      retained.push(`${a}=${JSON.stringify(r.id)}`);
    }
    legend = retained.join(", ");
    omissions.push(
      `Partial ref legend (${retained.length}/${entries.length}); actual ids in detail`,
    );
    out = pack();
    while (!fits() && retained.length) {
      retained.pop();
      legend = retained.join(", ");
      out = pack();
    }
  }
  // Folding a huge diagram body can free enough room for the original ref/color legend.
  // Do not keep a style omission that is no longer required by the final budget.
  const styleOmission = omissions.indexOf("common styles");
  if (fits() && styleOmission >= 0) {
    const folded = style;
    style = styles(snapshot, aliases);
    omissions.splice(styleOmission, 1);
    out = pack();
    if (!fits()) {
      style = folded;
      omissions.splice(styleOmission, 0, "common styles");
      out = pack();
    }
  }
  if (!fits()) throw Error("LAYOUT_BUDGET_UNREPRESENTABLE");
  return {
    ...out,
    metadata: {
      ...metadata,
      incomplete: losses.length > 0 || omissions.length > 0,
    },
    gridLosses: losses.map(([id, reasons]) => ({
      id,
      ref: aliases[id] ?? snapshot.byId[id],
      reasons: [...reasons],
    })),
    refs,
    aliases,
    omissions,
    detailRequired: map.detailRequired || omissions.length > 0,
  };
}
