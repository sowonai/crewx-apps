import { unzipSync } from "fflate";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { posix } from "node:path";
import { randomUUID } from "node:crypto";
import { validateDeck, textStyle, fail, LIMITS } from "./model.mjs";
import { hash } from "./store.mjs";
import { emuToPx } from "./pptx-export.mjs";
const arr = (x) => (Array.isArray(x) ? x : x ? [x] : []);
function zipGuard(bytes) {
  if (bytes.length > LIMITS.uploadBytes) fail("FILE_TOO_LARGE");
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) fail("LEGACY_OR_ENCRYPTED_PPT");
  if (bytes.readUInt32LE(0) !== 0x04034b50) fail("ZIP_INVALID");
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--)
    if (bytes.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  if (end < 0) fail("ZIP_INVALID");
  const count = bytes.readUInt16LE(end + 10),
    start = bytes.readUInt32LE(end + 16);
  if (count > 3000 || !count || start >= end) fail("ZIP_LIMIT");
  let at = start,
    total = 0;
  const names = new Set();
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || bytes.readUInt32LE(at) !== 0x02014b50)
      fail("ZIP_INVALID");
    const flags = bytes.readUInt16LE(at + 8),
      method = bytes.readUInt16LE(at + 10),
      packed = bytes.readUInt32LE(at + 20),
      size = bytes.readUInt32LE(at + 24),
      nl = bytes.readUInt16LE(at + 28),
      ex = bytes.readUInt16LE(at + 30),
      co = bytes.readUInt16LE(at + 32),
      local = bytes.readUInt32LE(at + 42);
    const name = bytes.subarray(at + 46, at + 46 + nl).toString("utf8");
    if (flags & 1) fail("ZIP_ENCRYPTED");
    if (
      ![0, 8].includes(method) ||
      local + 30 > start ||
      bytes.readUInt32LE(local) !== 0x04034b50
    )
      fail("ZIP_INVALID");
    if (bytes.readUInt16LE(local + 6) & 1) fail("ZIP_ENCRYPTED");
    if (
      name.startsWith("/") ||
      name.includes("\\") ||
      name.split("/").includes("..") ||
      name.includes("\0") ||
      names.has(name)
    )
      fail("ZIP_PATH_INVALID");
    names.add(name);
    total += size;
    if (
      size > 30 * 1024 * 1024 ||
      total > 100 * 1024 * 1024 ||
      size > Math.max(1024 * 1024, packed * 1000)
    )
      fail("ZIP_LIMIT");
    at += 46 + nl + ex + co;
  }
  if (at > end) fail("ZIP_INVALID");
  return total;
}
export function safeUnzip(bytes) {
  try {
    if (bytes.length < 22) fail("ZIP_INVALID");
    const limit = zipGuard(bytes);
    const files = unzipSync(bytes);
    const sum = Object.values(files).reduce((n, b) => n + b.length, 0);
    if (sum !== limit) fail("ZIP_INVALID");
    return files;
  } catch (e) {
    if (e.code) throw e;
    fail("ZIP_INVALID");
  }
}
function xml(bytes) {
  if (!bytes) fail("PPTX_PART_MISSING");
  const text = Buffer.from(bytes).toString("utf8");
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) fail("XML_ENTITY_FORBIDDEN");
  if (XMLValidator.validate(text) !== true) fail("XML_INVALID");
  const parser = new XMLParser({
    preserveOrder: true,
    ignoreAttributes: false,
    parseTagValue: false,
    trimValues: false,
  });
  function conv(entries) {
    return entries
      .filter((e) => !("#text" in e) && !Object.keys(e)[0].startsWith("?"))
      .map((e) => {
        const name = Object.keys(e).find((k) => k !== ":@"),
          children = conv(e[name] ?? []);
        return {
          name,
          attrs: Object.fromEntries(
            Object.entries(e[":@"] ?? {}).map(([k, v]) => [
              k.replace(/^@_/, ""),
              String(v),
            ]),
          ),
          children,
          text: (e[name] ?? [])
            .filter((v) => "#text" in v)
            .map((v) => v["#text"])
            .join(""),
        };
      });
  }
  return conv(parser.parse(text))[0];
}
const child = (n, name) => n?.children.find((c) => c.name === name);
const children = (n, name) => n?.children.filter((c) => c.name === name) ?? [];
function descendants(n, name) {
  return n
    ? [
        ...(n.name === name ? [n] : []),
        ...n.children.flatMap((c) => descendants(c, name)),
      ]
    : [];
}
const attr = (n, key, def = 0) => n?.attrs[key] ?? def;
function rels(files, part) {
  const file = posix.join(
    posix.dirname(part),
    "_rels",
    posix.basename(part) + ".rels",
  );
  if (!files[file]) return {};
  const r = xml(files[file]),
    out = {};
  for (const c of r.children) {
    if (attr(c, "TargetMode", "") === "External") {
      out[attr(c, "Id")] = { external: true };
      continue;
    }
    const target = String(attr(c, "Target", ""));
    const path = target.startsWith("/")
      ? target.slice(1)
      : posix.normalize(posix.join(posix.dirname(part), target));
    if (path.startsWith("../") || path.includes("\\"))
      fail("RELATION_PATH_INVALID");
    out[attr(c, "Id")] = { path, type: String(attr(c, "Type", "")) };
  }
  return out;
}
function clr(n, theme, def = "#172b4d") {
  if (!n) return def;
  if (child(n, "a:noFill")) return "none";
  const solid = child(n, "a:solidFill") ?? n;
  const srgb = child(solid, "a:srgbClr");
  const scheme = child(solid, "a:schemeClr");
  const sys = child(solid, "a:sysClr");
  return srgb
    ? "#" + attr(srgb, "val")
    : scheme
      ? (theme[attr(scheme, "val")] ?? def)
      : sys
        ? "#" + attr(sys, "lastClr", "172b4d")
        : def;
}
function transform(n, parent) {
  const xf =
    child(child(n, "p:spPr"), "a:xfrm") ??
    child(child(n, "p:grpSpPr"), "a:xfrm") ??
    child(n, "p:xfrm");
  const off = child(xf, "a:off"),
    ext = child(xf, "a:ext");
  const b = {
    x: emuToPx(attr(off, "x")),
    y: emuToPx(attr(off, "y")),
    w: emuToPx(attr(ext, "cx")),
    h: emuToPx(attr(ext, "cy")),
  };
  return {
    bounds: {
      x: parent.x + b.x * parent.sx,
      y: parent.y + b.y * parent.sy,
      w: b.w * parent.sx,
      h: b.h * parent.sy,
    },
    rotation: Number(attr(xf, "rot")) / 60000,
    xf,
  };
}
function textOf(n) {
  return children(n, "a:p")
    .map((p) =>
      p.children
        .map((c) =>
          c.name === "a:br"
            ? "\n"
            : descendants(c, "a:t")
                .map((t) => t.text)
                .join(""),
        )
        .join(""),
    )
    .join("\n");
}
// Default names the import gives a deck, its slides and its images follow `locale` ("ko" or "en",
// default "en"); they are the person's to rename. importReport messages are English only: they
// are returned to agents, and the screen shows its own wording for each report code.
export function importPptx(
  bytes,
  { name, deckId = "d" + randomUUID().replaceAll("-", ""), locale = "en" } = {},
) {
  const text = (ko, en) => (locale === "ko" ? ko : en);
  name ??= text("가져온 자료", "Imported deck");
  const files = safeUnzip(bytes);
  for (const [path, b] of Object.entries(files))
    if (path.endsWith(".xml") || path.endsWith(".rels")) xml(b);
  const presentation = xml(files["ppt/presentation.xml"]),
    pr = rels(files, "ppt/presentation.xml"),
    size = child(presentation, "p:sldSz");
  const canvas = {
    width: emuToPx(attr(size, "cx")),
    height: emuToPx(attr(size, "cy")),
    unit: "px",
  };
  const slideIds = children(child(presentation, "p:sldIdLst"), "p:sldId");
  if (!slideIds.length || slideIds.length > LIMITS.slides) fail("SLIDE_LIMIT");
  const theme = {};
  if (files["ppt/theme/theme1.xml"])
    for (const c of descendants(
      xml(files["ppt/theme/theme1.xml"]),
      "a:clrScheme",
    )[0]?.children ?? [])
      theme[c.name.replace("a:", "")] = clr(c, {}, "#172b4d");
  theme.tx1 = theme.dk1 ?? "#172b4d";
  theme.bg1 = theme.lt1 ?? "#ffffff";
  theme.tx2 = theme.dk2 ?? "#172b4d";
  theme.bg2 = theme.lt2 ?? "#ffffff";
  const assets = [],
    assetBytes = {},
    importReport = [],
    slides = [];
  slideIds.forEach((ref, i) => {
    const part = pr[attr(ref, "r:id")]?.path;
    if (!part) fail("PPTX_PART_MISSING");
    const root = xml(files[part]),
      relationships = rels(files, part),
      slideId = "s" + (i + 1),
      s = {
        id: slideId,
        revision: 1,
        name: text(`${i + 1}장`, `Slide ${i + 1}`),
        background: clr(
          child(child(child(root, "p:cSld"), "p:bg"), "p:bgPr"),
          theme,
          "#ffffff",
        ),
        elements: [],
      };
    const warn = (kind, message, bounds) =>
      importReport.push({
        slideId,
        kind,
        message,
        ...(bounds ? { bounds } : {}),
      });
    let serial = 0;
    const layoutPath = Object.values(relationships).find((r) =>
      r.type?.endsWith("/slideLayout"),
    )?.path;
    const layout =
      layoutPath && files[layoutPath] ? xml(files[layoutPath]) : null;
    let defaultRun = descendants(layout, "a:defRPr")[0];
    if (layout) {
      const placeholders = descendants(layout, "p:sp");
      if (placeholders.some((p) => !descendants(p, "p:ph").length))
        warn(
          "layout-decoration",
          "Decorative elements of the layout or master are not fully reproduced.",
        );
    }
    function walk(tree, parent = { x: 0, y: 0, sx: 1, sy: 1 }, parentId) {
      for (const n of tree?.children ?? []) {
        if (
          !["p:sp", "p:pic", "p:cxnSp", "p:graphicFrame", "p:grpSp"].includes(
            n.name,
          )
        )
          continue;
        const tr = transform(n, parent),
          b = tr.bounds,
          nv = descendants(n, "p:cNvPr")[0],
          rawName = String(attr(nv, "name", "")),
          elementId =
            /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(rawName) &&
            !s.elements.some((e) => e.id === rawName)
              ? rawName
              : "e" + ++serial;
        const base = {
          id: elementId,
          content: "",
          bounds: b,
          rotation: tr.rotation,
          zOrder: s.elements.length,
          style: {},
          ...(parentId ? { parentId } : {}),
        };
        if (n.name === "p:grpSp") {
          s.elements.push({ ...base, type: "group" });
          const co = child(tr.xf, "a:chOff"),
            ce = child(tr.xf, "a:chExt");
          const cw = emuToPx(attr(ce, "cx")),
            ch = emuToPx(attr(ce, "cy"));
          walk(
            n,
            {
              x: b.x - emuToPx(attr(co, "x")) * (cw ? b.w / cw : 1),
              y: b.y - emuToPx(attr(co, "y")) * (ch ? b.h / ch : 1),
              sx: cw ? b.w / cw : 1,
              sy: ch ? b.h / ch : 1,
            },
            elementId,
          );
          if (tr.rotation)
            warn(
              "group-rotation",
              "Inner coordinates of a rotated group are approximate.",
              b,
            );
          continue;
        }
        if (n.name === "p:pic") {
          const blip = descendants(n, "a:blip")[0],
            r = relationships[attr(blip, "r:embed", "")];
          if (!r || r.external) {
            warn(
              "external-image",
              "External or missing images were not imported.",
              b,
            );
            continue;
          }
          const data = files[r.path];
          if (!data) fail("ASSET_NOT_FOUND");
          let mime, extension;
          if (data[0] === 137 && data[1] === 80) {
            mime = "image/png";
            extension = "png";
          } else if (data[0] === 255 && data[1] === 216) {
            mime = "image/jpeg";
            extension = "jpg";
          } else if (Buffer.from(data).subarray(0, 4).toString() === "RIFF") {
            mime = "image/webp";
            extension = "webp";
          } else {
            warn(
              "unsupported-image",
              "This image format is not supported. It stays in the original PPTX.",
              b,
            );
            continue;
          }
          if (data.length > LIMITS.assetBytes) fail("ASSET_TOO_LARGE");
          const assetId = "a" + hash(data).slice(0, 24);
          if (!assets.some((a) => a.id === assetId)) {
            assets.push({
              id: assetId,
              mime,
              extension,
              size: data.length,
              hash: hash(data),
              description: String(
                attr(nv, "descr", text("가져온 그림", "Imported image")),
              ).slice(0, 4000),
            });
            assetBytes[assetId] = Buffer.from(data);
          }
          s.elements.push({
            ...base,
            type: "image",
            assetId,
            content: String(attr(nv, "descr", text("그림", "Image"))),
          });
          if (descendants(n, "a:srcRect").length)
            warn(
              "image-crop",
              "Image cropping was imported as the default area.",
              b,
            );
          continue;
        }
        if (n.name === "p:graphicFrame") {
          const tbl = descendants(n, "a:tbl")[0];
          if (tbl) {
            const rows = children(tbl, "a:tr").map((r) =>
              children(r, "a:tc").map((c) => textOf(child(c, "a:txBody"))),
            );
            s.elements.push({
              ...base,
              type: "table",
              rows,
              style: {
                ...textStyle,
                fontSize: 20,
                fill: "#e8ebff",
                stroke: "#94a3b8",
                strokeWidth: 1,
              },
            });
            warn(
              "table-style",
              "The basic table structure was imported. Check merged cells and per-cell formatting.",
              b,
            );
          } else
            warn(
              descendants(n, "c:chart").length ? "chart" : "smartart",
              "Charts and SmartArt were not converted to editable elements. Check the original PPTX.",
              b,
            );
          continue;
        }
        const sp = child(n, "p:spPr"),
          geom = child(sp, "a:prstGeom"),
          shape = String(attr(geom, "prst", "rect")),
          body = child(n, "p:txBody"),
          content = textOf(body);
        const run =
            descendants(body, "a:rPr")[0] ??
            descendants(body, "a:defRPr")[0] ??
            defaultRun,
          ppr = descendants(body, "a:pPr")[0];
        if (n.name === "p:cxnSp" || shape === "line") {
          const ids = descendants(n, "a:stCxn"),
            ends = descendants(n, "a:endCxn");
          s.elements.push({
            ...base,
            type: "line",
            style: {
              stroke: clr(child(sp, "a:ln"), theme),
              strokeWidth: emuToPx(attr(child(sp, "a:ln"), "w", 19050)),
            },
          });
          if (
            descendants(sp, "a:headEnd").some(
              (x) => attr(x, "type", "none") !== "none",
            ) ||
            descendants(sp, "a:tailEnd").some(
              (x) => attr(x, "type", "none") !== "none",
            )
          )
            warn(
              "line-arrow",
              "The arrowhead shape of the original line was not kept.",
              b,
            );
          if (ids.length || ends.length)
            warn(
              "connector-relation",
              "The end-point links of the original connector need checking.",
              b,
            );
          continue;
        }
        const placeholder = descendants(n, "p:ph")[0];
        if (!b.w && !b.h && placeholder && layout) {
          const idx = attr(placeholder, "idx", "0"),
            p = descendants(layout, "p:sp").find(
              (x) =>
                String(attr(descendants(x, "p:ph")[0], "idx", "0")) ===
                String(idx),
            );
          if (p) base.bounds = transform(p, parent).bounds;
        }
        if (content) {
          s.elements.push({
            ...base,
            type: "text",
            content,
            style: {
              ...textStyle,
              fontFamily:
                String(attr(child(run, "a:latin"), "typeface", "Malgun Gothic"))
                  .replace(/[^\p{L}\p{N} ,_-]/gu, "")
                  .slice(0, 100) || "Malgun Gothic",
              fontSize: Number(attr(run, "sz", 2100)) / 100 / 0.75,
              fontWeight: attr(run, "b", "0") === "1" ? 700 : 400,
              italic: attr(run, "i", "0") === "1",
              align:
                { l: "left", ctr: "center", r: "right" }[
                  attr(ppr, "algn", "l")
                ] ?? "left",
              color: clr(run, theme),
            },
          });
          if (descendants(body, "a:rPr").length > 1)
            warn(
              "rich-text",
              "Mixed formatting in one text box is imported with the first format.",
              base.bounds,
            );
          if (child(sp, "a:solidFill"))
            warn(
              "text-fill",
              "Check the background formatting of the text box.",
              base.bounds,
            );
        } else if (["rect", "ellipse", "roundRect"].includes(shape))
          s.elements.push({
            ...base,
            type: "shape",
            shape,
            style: {
              fill: clr(sp, theme, "none"),
              stroke: clr(child(sp, "a:ln"), theme, "none"),
              strokeWidth: emuToPx(attr(child(sp, "a:ln"), "w", 19050)),
              radius: shape === "roundRect" ? 10 : 0,
            },
          });
        else
          warn(
            "shape",
            "Unsupported shape " + shape + " (kept in the original)",
            b,
          );
        if (child(sp, "a:custGeom") || child(sp, "a:effectLst"))
          warn(
            "shape-effect",
            "Custom shapes and effects are only partly reproduced.",
            b,
          );
      }
    }
    walk(child(child(root, "p:cSld"), "p:spTree"));
    if (
      descendants(root, "p:timing").length ||
      descendants(root, "p:transition").length
    )
      warn("animation", "Animations and transitions were not imported.");
    if (s.elements.length > LIMITS.elements) fail("ELEMENT_LIMIT");
    slides.push(s);
  });
  const now = new Date().toISOString();
  const deck = validateDeck({
    formatVersion: 1,
    id: deckId,
    revision: 1,
    canvas,
    metadata: {
      name,
      description: text("PPTX에서 가져온 자료", "Imported from PPTX"),
      customer: "",
      template: "import",
      createdAt: now,
      updatedAt: now,
    },
    slides,
    assets,
    importReport,
  });
  return { deck, assetBytes, original: Buffer.from(bytes) };
}
