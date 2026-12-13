export const LIMITS = {
  slides: 100,
  elements: 500,
  deckBytes: 8 * 1024 * 1024,
  assetBytes: 10 * 1024 * 1024,
  uploadBytes: 20 * 1024 * 1024,
};
export const clone = (v) => structuredClone(v);
export function canonicalizeDeck(d) {
  const out = clone(d);
  for (const slide of out.slides ?? []) {
    if (slide.durationMs === 3000) delete slide.durationMs;
    if (slide.motion === "none") delete slide.motion;
  }
  return out;
}
export function fail(code) {
  const e = new Error(code);
  e.code = code;
  e.domain = true;
  throw e;
}
export function id(v) {
  if (typeof v !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(v))
    fail("ID_INVALID");
  return v;
}
export const esc = (v) =>
  String(v).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export const textStyle = {
  fontFamily: "Malgun Gothic",
  fontSize: 28,
  fontWeight: 400,
  align: "left",
  color: "#172b4d",
  lineHeight: 1.3,
};
const types = ["text", "shape", "line", "connector", "image", "table", "group"];
const finite = (v, min = -100000, max = 100000) =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
function keys(v, allowed) {
  if (
    !v ||
    typeof v !== "object" ||
    Array.isArray(v) ||
    Object.keys(v).some((k) => !allowed.includes(k))
  )
    fail("MODEL_INVALID");
}
export function validateDeck(d) {
  keys(d, [
    "formatVersion",
    "id",
    "revision",
    "canvas",
    "metadata",
    "slides",
    "assets",
    "importReport",
  ]);
  id(d.id);
  if (
    d.formatVersion !== 1 ||
    !Number.isSafeInteger(d.revision) ||
    d.revision < 1
  )
    fail("MODEL_INVALID");
  keys(d.canvas, ["width", "height", "unit"]);
  if (
    d.canvas.unit !== "px" ||
    !finite(d.canvas.width, 100, 10000) ||
    !finite(d.canvas.height, 100, 10000)
  )
    fail("MODEL_INVALID");
  keys(d.metadata, [
    "name",
    "description",
    "customer",
    "template",
    "createdAt",
    "updatedAt",
  ]);
  for (const v of Object.values(d.metadata))
    if (typeof v !== "string" || v.length > 20000) fail("MODEL_INVALID");
  if (
    !d.metadata.name?.trim() ||
    !Array.isArray(d.slides) ||
    !d.slides.length ||
    d.slides.length > LIMITS.slides ||
    !Array.isArray(d.assets) ||
    d.assets.length > 200
  )
    fail("MODEL_INVALID");
  const assetIds = new Set();
  for (const a of d.assets) {
    keys(a, ["id", "mime", "size", "hash", "description", "extension"]);
    id(a.id);
    if (
      assetIds.has(a.id) ||
      !["image/png", "image/jpeg", "image/webp"].includes(a.mime) ||
      !["png", "jpg", "webp"].includes(a.extension) ||
      !finite(a.size, 1, LIMITS.assetBytes) ||
      !/^[a-f0-9]{64}$/.test(a.hash) ||
      typeof a.description !== "string" ||
      a.description.length > 4000
    )
      fail("ASSET_INVALID");
    assetIds.add(a.id);
  }
  const slides = new Set();
  for (const s of d.slides) {
    keys(s, [
      "id",
      "revision",
      "name",
      "background",
      "elements",
      "durationMs",
      "motion",
    ]);
    id(s.id);
    if (
      slides.has(s.id) ||
      !Number.isSafeInteger(s.revision) ||
      s.revision < 1 ||
      typeof s.name !== "string" ||
      s.name.length > 1000 ||
      !color(s.background) ||
      !Array.isArray(s.elements) ||
      s.elements.length > LIMITS.elements
    )
      fail("MODEL_INVALID");
    if (
      (s.durationMs !== undefined &&
        (!Number.isSafeInteger(s.durationMs) ||
          s.durationMs < 1000 ||
          s.durationMs > 30000)) ||
      (s.motion !== undefined &&
        !["none", "fade", "slide-left", "zoom-in"].includes(s.motion))
    )
      fail("TIMING_INVALID");
    slides.add(s.id);
    const ids = new Set();
    for (const e of s.elements) {
      keys(e, [
        "id",
        "type",
        "content",
        "bounds",
        "rotation",
        "zOrder",
        "style",
        "parentId",
        "from",
        "to",
        "assetId",
        "rows",
        "shape",
        "decorative",
      ]);
      id(e.id);
      if (
        ids.has(e.id) ||
        !types.includes(e.type) ||
        typeof e.content !== "string" ||
        e.content.length > 100000 ||
        !finite(e.rotation, -360, 360) ||
        !Number.isInteger(e.zOrder) ||
        !finite(e.zOrder, 0, 10000)
      )
        fail("ELEMENT_INVALID");
      ids.add(e.id);
      keys(e.bounds, ["x", "y", "w", "h"]);
      if (
        !finite(e.bounds.x) ||
        !finite(e.bounds.y) ||
        !finite(e.bounds.w, 0, 100000) ||
        !finite(e.bounds.h, 0, 100000)
      )
        fail("BOUNDS_INVALID");
      keys(e.style, [
        "fontFamily",
        "fontSize",
        "fontWeight",
        "align",
        "color",
        "lineHeight",
        "fill",
        "stroke",
        "strokeWidth",
        "radius",
        "italic",
      ]);
      for (const [k, v] of Object.entries(e.style)) {
        if (["color", "fill", "stroke"].includes(k) && !color(v))
          fail("STYLE_INVALID");
        if (
          k === "fontFamily" &&
          (typeof v !== "string" || !/^[\p{L}\p{N} ,_-]{1,100}$/u.test(v))
        )
          fail("STYLE_INVALID");
        if (
          [
            "fontSize",
            "strokeWidth",
            "radius",
            "lineHeight",
            "fontWeight",
          ].includes(k) &&
          !finite(v, 0, 1000)
        )
          fail("STYLE_INVALID");
        if (k === "align" && !["left", "center", "right"].includes(v))
          fail("STYLE_INVALID");
        if (k === "italic" && typeof v !== "boolean") fail("STYLE_INVALID");
      }
      if (e.shape && !["rect", "ellipse", "roundRect"].includes(e.shape))
        fail("SHAPE_INVALID");
      if (e.type === "image" && !assetIds.has(e.assetId)) fail("ASSET_INVALID");
      if (
        e.type === "table" &&
        (!Array.isArray(e.rows) ||
          e.rows.length < 1 ||
          e.rows.length > 100 ||
          e.rows.some(
            (row) =>
              !Array.isArray(row) ||
              row.length < 1 ||
              row.length > 30 ||
              row.some((c) => typeof c !== "string" || c.length > 20000),
          ))
      )
        fail("TABLE_INVALID");
    }
    for (const e of s.elements) {
      for (const k of ["parentId", "from", "to"])
        if (e[k] && (!ids.has(e[k]) || e[k] === e.id)) fail("RELATION_INVALID");
      let p = e,
        seen = new Set([e.id]);
      while (p.parentId) {
        if (seen.has(p.parentId)) fail("RELATION_INVALID");
        seen.add(p.parentId);
        p = s.elements.find((x) => x.id === p.parentId);
      }
    }
  }
  if (d.importReport !== undefined) {
    if (!Array.isArray(d.importReport) || d.importReport.length > 2000)
      fail("MODEL_INVALID");
    for (const r of d.importReport) {
      keys(r, ["slideId", "kind", "message", "bounds"]);
      if (
        typeof r.message !== "string" ||
        r.message.length > 4000 ||
        typeof r.kind !== "string"
      )
        fail("MODEL_INVALID");
      if (r.slideId) id(r.slideId);
    }
  }
  if (new TextEncoder().encode(JSON.stringify(d)).length > LIMITS.deckBytes)
    fail("DECK_TOO_LARGE");
  return d;
}
export function color(c) {
  return typeof c === "string" && /^(#[a-fA-F0-9]{6}|none)$/.test(c);
}
export function wrap(e) {
  const s = { ...textStyle, ...e.style },
    width = e.bounds.w,
    rows = [];
  for (const line of e.content.split("\n")) {
    let row = "",
      used = 0;
    for (const c of line) {
      const cw = s.fontSize * (c.charCodeAt(0) > 255 ? 1 : 0.56);
      if (used + cw > width && row) {
        rows.push(row);
        row = "";
        used = 0;
      }
      row += c;
      used += cw;
    }
    rows.push(row);
  }
  return rows;
}
export function diagnostics(s, canvas) {
  const out = [];
  for (const e of s.elements) {
    if (e.decorative || e.type === "group") continue;
    const b = e.bounds,
      rad = (Math.abs(e.rotation) * Math.PI) / 180,
      w = Math.abs(b.w * Math.cos(rad)) + Math.abs(b.h * Math.sin(rad)),
      h = Math.abs(b.h * Math.cos(rad)) + Math.abs(b.w * Math.sin(rad));
    if (
      b.x + b.w / 2 - w / 2 < 0 ||
      b.y + b.h / 2 - h / 2 < 0 ||
      b.x + b.w / 2 + w / 2 > canvas.width ||
      b.y + b.h / 2 + h / 2 > canvas.height
    )
      out.push({
        kind: "outside",
        elementIds: [e.id],
        message: "outside the slide bounds",
      });
    if (
      e.type === "text" &&
      wrap(e).length * (e.style.fontSize ?? 28) * (e.style.lineHeight ?? 1.3) >
        b.h + 1
    )
      out.push({
        kind: "text-overflow",
        elementIds: [e.id],
        message: "text overflow expected (approximate font width)",
      });
  }
  const shapes = s.elements.filter((e) => e.type === "shape" && !e.decorative);
  for (let i = 0; i < shapes.length; i++)
    for (let j = i + 1; j < shapes.length; j++) {
      const a = shapes[i],
        b = shapes[j];
      if (a.parentId === b.id || b.parentId === a.id) continue;
      if (
        a.bounds.x < b.bounds.x + b.bounds.w &&
        a.bounds.x + a.bounds.w > b.bounds.x &&
        a.bounds.y < b.bounds.y + b.bounds.h &&
        a.bounds.y + a.bounds.h > b.bounds.y
      )
        out.push({
          kind: "overlap",
          elementIds: [a.id, b.id],
          message: "shapes overlap",
        });
    }
  return out;
}
export function readSlide(d, s, selected = []) {
  return {
    deckId: d.id,
    deckRevision: d.revision,
    slideId: s.id,
    revision: s.revision,
    ...(s.durationMs === undefined ? {} : { durationMs: s.durationMs }),
    ...(s.motion === undefined ? {} : { motion: s.motion }),
    canvas: clone(d.canvas),
    selectedElementIds: selected.filter((x) =>
      s.elements.some((e) => e.id === x),
    ),
    contentTruncated: false,
    background: s.background,
    elements: clone(s.elements),
    assets: d.assets
      .filter((a) => s.elements.some((e) => e.assetId === a.id))
      .map((a) => ({ id: a.id, description: a.description, mime: a.mime })),
    diagnostics: diagnostics(s, d.canvas),
  };
}
export function compactRead(r) {
  const defaults = {
    content: "",
    rotation: 0,
    styleByType: {
      text: textStyle,
      shape: { fill: "#f5f7ff", stroke: "#d6ddf8", strokeWidth: 2 },
      line: { stroke: "#4f5fd0", strokeWidth: 2 },
      connector: { stroke: "#4f5fd0", strokeWidth: 2 },
    },
  };
  const { elements, ...header } = r;
  return [
    JSON.stringify({
      ...header,
      format: "crewx-slide-jsonl-v1",
      boundsOrder: ["x", "y", "w", "h"],
      boundsUnit: "px",
      rotationUnit: "deg",
      defaults,
    }),
    ...elements.map((e) => {
      const v = clone(e);
      v.bounds = ["x", "y", "w", "h"].map((k) => e.bounds[k]);
      if (v.content === "") delete v.content;
      if (v.rotation === 0) delete v.rotation;
      v.style = Object.fromEntries(
        Object.entries(e.style).filter(
          ([k, val]) => defaults.styleByType[e.type]?.[k] !== val,
        ),
      );
      const missing = Object.keys(defaults.styleByType[e.type] ?? {}).filter(
        (k) => !(k in e.style),
      );
      if (missing.length) v.styleAbsent = missing;
      if (!Object.keys(v.style).length) delete v.style;
      return JSON.stringify(v);
    }),
  ].join("\n");
}
export function restoreRead(text) {
  const [h, ...lines] = text.split("\n").map(JSON.parse);
  const { format, boundsOrder, boundsUnit, rotationUnit, defaults, ...r } = h;
  r.elements = lines.map((e) => {
    const { styleAbsent, ...v } = e;
    v.content ??= defaults.content;
    v.rotation ??= defaults.rotation;
    v.bounds = Object.fromEntries(boundsOrder.map((k, i) => [k, e.bounds[i]]));
    v.style = { ...(defaults.styleByType[e.type] ?? {}), ...e.style };
    for (const k of styleAbsent ?? []) delete v.style[k];
    return v;
  });
  return r;
}
export function slideFrameState(slide, tMs) {
  const motion = ["fade", "slide-left", "zoom-in"].includes(slide?.motion)
      ? slide.motion
      : "none",
    durationMs =
      Number.isSafeInteger(slide?.durationMs) &&
      slide.durationMs >= 1000 &&
      slide.durationMs <= 30000
        ? slide.durationMs
        : 3000,
    time = Number.isFinite(tMs) ? Math.max(0, tMs) : 0,
    linearProgress = motion === "none" ? 1 : Math.min(1, time / 500),
    progress = 1 - Math.pow(1 - linearProgress, 3);
  return {
    motion,
    durationMs,
    elapsedMs: time,
    linearProgress,
    progress,
    opacity: motion === "none" ? 1 : progress,
    offsetXRatio: motion === "slide-left" ? 0.15 * (1 - progress) : 0,
    scale: motion === "zoom-in" ? 0.85 + 0.15 * progress : 1,
  };
}
const svgNumber = (n) => (Object.is(n, -0) ? "0" : Number(n.toFixed(6)).toString());
function orderedElements(d, s, assetData) {
  return [...s.elements]
    .sort((a, b) => a.zOrder - b.zOrder)
    .map((e) => elementSVG(e, assetData))
    .join("");
}
export function renderSVG(d, s, assetData = {}, options = undefined) {
  const background =
      '<rect width="100%" height="100%" fill="' + s.background + '"/>',
    elements = orderedElements(d, s, assetData);
  if (options === undefined || options?.tMs === undefined)
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${d.canvas.width}" height="${d.canvas.height}" viewBox="0 0 ${d.canvas.width} ${d.canvas.height}">${background}${elements}</svg>`;

  const state = slideFrameState(s, options.tMs);
  let scene = background + elements;
  if (state.motion !== "none") {
    const transform =
      state.motion === "slide-left"
        ? "translate(" +
          svgNumber(state.offsetXRatio * d.canvas.width) +
          " 0)"
        : state.motion === "zoom-in"
          ? "translate(" +
            svgNumber(d.canvas.width / 2) +
            " " +
            svgNumber(d.canvas.height / 2) +
            ") scale(" +
            svgNumber(state.scale) +
            ") translate(" +
            svgNumber(-d.canvas.width / 2) +
            " " +
            svgNumber(-d.canvas.height / 2) +
            ")"
          : "none",
      group =
        '<g data-slide-motion="' +
        state.motion +
        '" opacity="' +
        svgNumber(state.opacity) +
        '"' +
        (transform === "none" ? "" : ' transform="' + transform + '"') +
        ">" +
        elements +
        "</g>";
    scene = background + group;
  }
  const viewport = options.viewport;
  if (
    viewport &&
    Number.isSafeInteger(viewport.width) &&
    Number.isSafeInteger(viewport.height) &&
    viewport.width > 0 &&
    viewport.height > 0
  )
    return (
      '<svg xmlns="http://www.w3.org/2000/svg" width="' +
      viewport.width +
      '" height="' +
      viewport.height +
      '" viewBox="0 0 ' +
      viewport.width +
      " " +
      viewport.height +
      '"><rect width="100%" height="100%" fill="#000000"/><svg x="0" y="0" width="100%" height="100%" viewBox="0 0 ' +
      d.canvas.width +
      " " +
      d.canvas.height +
      '" preserveAspectRatio="xMidYMid meet">' +
      scene +
      "</svg></svg>"
    );
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
    d.canvas.width +
    '" height="' +
    d.canvas.height +
    '" viewBox="0 0 ' +
    d.canvas.width +
    " " +
    d.canvas.height +
    '">' +
    scene +
    "</svg>"
  );
}
export function elementSVG(e, assets = {}) {
  const b = e.bounds,
    s = { ...textStyle, ...e.style };
  let body = "";
  const box = `x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}"`;
  if (e.type === "shape")
    body =
      e.shape === "ellipse"
        ? `<ellipse cx="${b.x + b.w / 2}" cy="${b.y + b.h / 2}" rx="${b.w / 2}" ry="${b.h / 2}" fill="${s.fill ?? "none"}" stroke="${s.stroke ?? "none"}" stroke-width="${s.strokeWidth ?? 1}"/>`
        : `<rect ${box} rx="${s.radius ?? 0}" fill="${s.fill ?? "none"}" stroke="${s.stroke ?? "none"}" stroke-width="${s.strokeWidth ?? 1}"/>`;
  if (e.type === "text")
    body =
      `<rect ${box} fill="transparent"/>` +
      wrap(e)
        .map(
          (v, i) =>
            `<text x="${b.x + (s.align === "center" ? b.w / 2 : s.align === "right" ? b.w : 0)}" y="${b.y + s.fontSize + i * s.fontSize * s.lineHeight}" font-family="${esc(s.fontFamily)}" font-size="${s.fontSize}" font-weight="${s.fontWeight}" font-style="${s.italic ? "italic" : "normal"}" text-anchor="${s.align === "center" ? "middle" : s.align === "right" ? "end" : "start"}" fill="${s.color}" pointer-events="none">${esc(v)}</text>`,
        )
        .join("");
  if (["line", "connector"].includes(e.type))
    body =
      `<path d="M${b.x} ${b.y} l${b.w} ${b.h}" fill="none" stroke="${s.stroke ?? "#172b4d"}" stroke-width="${s.strokeWidth ?? 2}"/>` +
      (e.type === "connector"
        ? `<path d="M-10 -6 L0 0 L-10 6 Z" transform="translate(${b.x + b.w} ${b.y + b.h}) rotate(${(Math.atan2(b.h, b.w) * 180) / Math.PI})" fill="${s.stroke ?? "#172b4d"}"/>`
        : "");
  if (e.type === "image") {
    const src = assets[e.assetId];
    body =
      src && /^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/=]+$/.test(src)
        ? `<image ${box} href="${src}" preserveAspectRatio="none"/>`
        : `<rect ${box} fill="#e8ebff"/><text x="${b.x + 8}" y="${b.y + 22}" font-size="16">${esc(e.content ?? "")}</text>`;
  }
  if (e.type === "table") {
    const rows = e.rows,
      cols = Math.max(...rows.map((r) => r.length)),
      cw = b.w / cols,
      ch = b.h / rows.length;
    body = rows
      .map((r, i) =>
        Array.from(
          { length: cols },
          (_, j) =>
            `<rect x="${b.x + j * cw}" y="${b.y + i * ch}" width="${cw}" height="${ch}" fill="${s.fill ?? "#ffffff"}" stroke="${s.stroke ?? "#94a3b8"}"/><text data-row="${i}" data-col="${j}" x="${b.x + j * cw + 7}" y="${b.y + i * ch + Math.min(s.fontSize, ch - 4)}" font-family="${esc(s.fontFamily)}" font-size="${s.fontSize}" fill="${s.color}">${esc(r[j] ?? "")}</text>`,
        ).join(""),
      )
      .join("");
  }
  return `<g data-element="${e.id}" data-type="${e.type}" transform="rotate(${e.rotation} ${b.x + b.w / 2} ${b.y + b.h / 2})">${body}</g>`;
}
