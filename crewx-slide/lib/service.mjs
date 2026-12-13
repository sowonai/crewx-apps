import {
  mkdir,
  readFile,
  writeFile,
  rm,
  lstat,
  readdir,
} from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Store, hash } from "./store.mjs";
import { id, fail, readSlide, compactRead, LIMITS } from "./model.mjs";
import { buildTreePayload } from "./slide-tree.mjs";
import { buildLayoutSnapshot, getLayoutDetail } from "./layout-text.mjs";
import { buildLayoutPayload } from "./layout-payload.mjs";
import { templateCatalog, LOCALES } from "./templates.mjs";
import { importPptx } from "./pptx-import.mjs";
import { exportPptx } from "./pptx-export.mjs";
import { renderPNG } from "./preview.mjs";
import { Resvg } from "@resvg/resvg-js";
import { fileManager, revealExport } from "./reveal-export.mjs";
import { ViewStore } from "./view-store.mjs";
import { VideoJobs } from "./video-jobs.mjs";
export const ACTIONS = {
  publish_view: {
    snapshotVersion: "string",
    index: "number",
    total: "number",
    chunks: "chunks",
  },
  read_view: {
    snapshotVersion: "string",
    format: "format",
    selectedIds: "ids",
    offset: "number",
    readKey: "string",
  },
  render_view: { snapshotVersion: "string" },
  read_view_image: {
    snapshotVersion: "string",
    previewId: "id",
    offset: "number",
  },
  templates: { locale: "locale" },
  list: {},
  create: { chunks: "chunks" },
  load: { deckId: "id", version: "string", offset: "number" },
  read_layout: {
    format: "format",
    deckId: "id",
    slideId: "id",
    version: "string",
    offset: "number",
    selectedIds: "ids",
    readKey: "string",
  },
  read_slide: {
    deckId: "id",
    slideId: "id",
    version: "string",
    offset: "number",
    selectedIds: "ids",
    format: "format",
    readKey: "string",
  },
  patch_slide: {
    deckId: "id",
    slideId: "id",
    expectedVersion: "string",
    expectedRevision: "number",
    chunks: "chunks",
  },
  set_slide_timing: {
    deckId: "id",
    slideId: "id",
    expectedVersion: "string",
    expectedRevision: "number",
    durationMs: "duration",
    motion: "motion",
  },
  upload_begin: {
    purpose: "string",
    locale: "locale",
    deckId: "id",
    expectedVersion: "string",
    bytes: "number",
    hash: "string",
    mime: "string",
    name: "string",
  },
  upload_chunk: { uploadId: "id", index: "number", chunks: "chunks" },
  upload_commit: { uploadId: "id" },
  upload_cancel: { uploadId: "id" },
  read_asset: { deckId: "id", assetId: "id", offset: "number" },
  export_pptx: { deckId: "id", expectedVersion: "string" },
  reveal_export: { deckId: "id", exportId: "string" },
  export_video: { deckId: "id", expectedVersion: "string" },
  video_status: { deckId: "id", exportId: "exportId" },
  cancel_video: { deckId: "id", exportId: "exportId" },
  reveal_video: { deckId: "id", exportId: "exportId" },
  render_slide: { deckId: "id", slideId: "id", expectedVersion: "string" },
  read_preview: { deckId: "id", previewId: "id", offset: "number" },
};
const required = {
  publish_view: ["snapshotVersion", "index", "total", "chunks"],
  read_view: ["snapshotVersion"],
  render_view: ["snapshotVersion"],
  read_view_image: ["snapshotVersion", "previewId"],
  create: ["chunks"],
  load: ["deckId"],
  read_layout: ["deckId", "slideId"],
  read_slide: ["deckId", "slideId"],
  patch_slide: [
    "deckId",
    "slideId",
    "expectedVersion",
    "expectedRevision",
    "chunks",
  ],
  set_slide_timing: ["deckId", "slideId", "expectedVersion", "expectedRevision"],
  upload_begin: ["purpose", "bytes", "hash"],
  upload_chunk: ["uploadId", "index", "chunks"],
  upload_commit: ["uploadId"],
  upload_cancel: ["uploadId"],
  read_asset: ["deckId", "assetId"],
  export_pptx: ["deckId", "expectedVersion"],
  reveal_export: ["deckId", "exportId"],
  export_video: ["deckId", "expectedVersion"],
  video_status: ["deckId"],
  cancel_video: ["deckId", "exportId"],
  reveal_video: ["deckId", "exportId"],
  render_slide: ["deckId", "slideId", "expectedVersion"],
  read_preview: ["deckId", "previewId"],
};
/** @returns {{type: 'object', properties: Record<string, any>, required: string[], additionalProperties: false}} */
export function schema(action) {
  const props = Object.fromEntries(
    Object.entries(ACTIONS[action]).map(([k, v]) => [
      k,
      v === "format"
        ? {
            type: "string",
            enum:
              action === "read_layout"
                ? ["layout", "map"]
                : action === "read_view"
                  ? ["layout", "map", "detail"]
                  : ["layout", "map", "detail", "legacy"],
          }
        : v === "locale"
          ? { type: "string", enum: LOCALES }
          : v === "duration"
          ? { type: "integer", minimum: 1000, maximum: 30000 }
          : v === "motion"
            ? { type: "string", enum: ["none", "fade", "slide-left", "zoom-in"] }
            : v === "exportId"
              ? { type: "string", maxLength: 64 }
              : v === "chunks"
          ? {
              type: "array",
              maxItems: 8,
              items: { type: "string", maxLength: 4096 },
            }
          : v === "ids"
            ? {
                type: "array",
                maxItems: 128,
                items: { type: "string", maxLength: 64 },
              }
            : {
                type: v === "number" ? "integer" : "string",
                ...(v === "number"
                  ? { minimum: 0 }
                  : {
                      maxLength: v === "id" || k === "exportId" ? 64 : 256,
                    }),
              },
    ]),
  );
  return {
    type: "object",
    properties: props,
    required: required[action] ?? [],
    additionalProperties: false,
  };
}
function validate(action, input) {
  if (!ACTIONS[action]) fail("INPUT_INVALID");
  if (
    !input ||
    Array.isArray(input) ||
    typeof input !== "object" ||
    Object.keys(input).some((k) => !(k in ACTIONS[action])) ||
    (required[action] ?? []).some((k) => !(k in input))
  )
    fail("INPUT_INVALID");
  for (const [k, v] of Object.entries(input)) {
    const t = ACTIONS[action][k];
    if (t === "format" && !schema(action).properties[k].enum.includes(v))
      fail("FORMAT_INVALID");
    if (t === "id") id(v);
    if (t === "locale" && !LOCALES.includes(v)) fail("LOCALE_INVALID");
    if (t === "duration" && (!Number.isSafeInteger(v) || v < 1000 || v > 30000))
      fail("TIMING_INVALID");
    if (t === "motion" && !["none", "fade", "slide-left", "zoom-in"].includes(v))
      fail("TIMING_INVALID");
    if (t === "exportId" && (typeof v !== "string" || !/^video-r[1-9][0-9]*-[a-f0-9]{12}$/u.test(v)))
      fail("EXPORT_ID_INVALID");
    if (t === "string" && (typeof v !== "string" || v.length > 256))
      fail("INPUT_INVALID");
    if (t === "number" && (!Number.isSafeInteger(v) || v < 0))
      fail("INPUT_INVALID");
    if (
      t === "chunks" &&
      (!Array.isArray(v) ||
        v.length > 8 ||
        !v.length ||
        v.some(
          (c) =>
            typeof c !== "string" ||
            !c.length ||
            c.length > 4096 ||
            !/^[A-Za-z0-9_-]+$/.test(c),
        ))
    )
      fail("CHUNKS_INVALID");
    if (
      t === "ids" &&
      (!Array.isArray(v) ||
        v.length > 128 ||
        v.some((x) => {
          try {
            id(x);
            return false;
          } catch {
            return true;
          }
        }))
    )
      fail("INPUT_INVALID");
  }
  if (action === "set_slide_timing" && !Object.hasOwn(input, "durationMs") && !Object.hasOwn(input, "motion"))
    fail("INPUT_INVALID");
}
const decode = (chunks) => {
  const encoded = chunks.join(""),
    bytes = Buffer.from(encoded, "base64url");
  if (bytes.toString("base64url") !== encoded) fail("CHUNKS_INVALID");
  return bytes;
};
function page(bytes, offset = 0) {
  if (offset > bytes.length) fail("OFFSET_INVALID");
  const end = Math.min(offset + 96 * 1024, bytes.length),
    encoded = bytes.subarray(offset, end).toString("base64url");
  return {
    chunks: encoded.match(/.{1,4096}/g) ?? [],
    offset,
    nextOffset: end,
    hasMore: end < bytes.length,
    size: bytes.length,
    contentTruncated: end < bytes.length,
  };
}
export class Service {
  constructor(workspace, context) {
    this.store = new Store(workspace);
    this.context = context;
    this.scope = hash(
      JSON.stringify([context.instanceId, context.threadId, context.actor]),
    );
  }
  async version(deckId, expected) {
    const r = await this.store.load(deckId);
    if (expected && r.version !== expected) fail("DOCUMENT_CHANGED");
    return r;
  }
  summary(r) {
    return {
      deckId: r.deck.id,
      revision: r.deck.revision,
      version: r.version,
      name: r.deck.metadata.name,
      slideIds: r.deck.slides.map((s) => s.id),
    };
  }
  async outputDir(deckId, name) {
    const d = await this.store.dir(deckId),
      p = join(d, name);
    await mkdir(p, { recursive: true });
    if ((await lstat(p)).isSymbolicLink()) fail("PATH_INVALID");
    return p;
  }
  async uploadDir(uploadId) {
    id(uploadId);
    await this.store.init();
    const base = join(this.store.root, "uploads");
    await mkdir(base, { recursive: true });
    if ((await lstat(base)).isSymbolicLink()) fail("PATH_INVALID");
    const dir = join(base, uploadId);
    try {
      if ((await lstat(dir)).isSymbolicLink()) fail("PATH_INVALID");
    } catch (e) {
      if (e.code === "ENOENT") fail("UPLOAD_NOT_FOUND");
      throw e;
    }
    return dir;
  }
  async withUpload(uploadId, fn) {
    const dir = await this.uploadDir(uploadId),
      lock = join(dir, ".lock");
    try {
      await mkdir(lock);
    } catch (e) {
      if (e.code === "EEXIST") fail("BUSY");
      throw e;
    }
    try {
      const m = JSON.parse(
        await readFile(await this.store.safeFile(dir, "meta.json"), "utf8"),
      );
      if (m.scope !== this.scope) fail("UPLOAD_SCOPE");
      if (Date.now() - m.created > 60 * 60 * 1000) fail("UPLOAD_EXPIRED");
      return await fn(m, dir);
    } finally {
      await rm(lock, { recursive: true, force: true });
    }
  }
  async run(action, input = {}) {
    validate(action, input);
    const s = this.store,
      i = input;
    if (
      ["publish_view", "read_view", "render_view", "read_view_image"].includes(
        action,
      )
    ) {
      const views = new ViewStore(s, this.context);
      return views[
        {
          publish_view: "publish",
          read_view: "read",
          render_view: "render",
          read_view_image: "image",
        }[action]
      ](i);
    }
    if (action === "templates")
      return { items: templateCatalog(i.locale ?? "en") };
    if (action === "list") return { items: await s.list() };
    if (action === "create") {
      const data = JSON.parse(decode(i.chunks));
      if (
        Object.keys(data).some(
          (k) =>
            ![
              "name",
              "description",
              "customer",
              "template",
              "sample",
              "locale",
            ].includes(k),
        )
      )
        fail("INPUT_INVALID");
      return this.summary(await s.create(data));
    }
    if (action === "load") {
      const r = await this.version(i.deckId, i.version);
      if (i.offset && !i.version) fail("VERSION_REQUIRED");
      return {
        ...this.summary(r),
        ...page(Buffer.from(JSON.stringify(r.deck)), i.offset),
      };
    }
    if (action === "read_slide" || action === "read_layout") {
      const r = await this.version(i.deckId, i.version);
      if (i.offset && !i.version) fail("VERSION_REQUIRED");
      const slide = r.deck.slides.find((x) => x.id === i.slideId);
      if (!slide) fail("SLIDE_NOT_FOUND");
      const format =
        action === "read_layout"
          ? (i.format ?? "layout")
          : (i.format ?? "legacy");
      const selectedIds = [...new Set(i.selectedIds ?? [])].sort();
      if (
        format !== "legacy" &&
        selectedIds.some((id) => !slide.elements.some((e) => e.id === id))
      )
        fail("ELEMENT_NOT_FOUND");
      const readKey = hash(
        JSON.stringify([r.version, slide.id, format, selectedIds]),
      );
      if (
        (i.readKey && i.readKey !== readKey) ||
        (i.offset && format !== "legacy" && !i.readKey)
      )
        fail("READ_SCOPE_CHANGED");
      const full = readSlide(r.deck, slide, selectedIds);
      const metadata = {
        source: "saved",
        deckId: i.deckId,
        slideId: i.slideId,
        slideIndex: r.deck.slides.indexOf(slide) + 1,
        slideCount: r.deck.slides.length,
        snapshotVersion:
          format === "map"
            ? hash(JSON.stringify([r.version, slide.id, "layout", selectedIds]))
            : readKey,
        committedVersion: r.version,
        committedRevision: r.deck.revision,
        committedSlideRevision: slide.revision,
        durationMs: slide.durationMs ?? 3000,
        motion: slide.motion ?? "none",
        selectedIds,
        dirty: false,
        saveState: "saved",
        contentHash: r.version,
      };
      let value;
      if (format === "legacy") value = { text: compactRead(full), full };
      else if (format === "layout" || format === "map") {
        const p =
          format === "map"
            ? buildLayoutPayload(buildLayoutSnapshot(full), metadata)
            : buildTreePayload(full, { ...metadata, name: slide.name });
        value = { text: p.text, metadata: p.metadata };
      } else {
        const snapshot = buildLayoutSnapshot(full);
        const included = new Set(
          selectedIds.flatMap((id) => [
            id,
            ...getLayoutDetail(snapshot, id).descendants,
          ]),
        );
        const contextIds = new Set();
        if (selectedIds.length)
          for (const e of full.elements) {
            if (included.has(e.id)) {
              let parentId = e.parentId;
              while (parentId) {
                if (!included.has(parentId)) contextIds.add(parentId);
                parentId = full.elements.find(
                  (parent) => parent.id === parentId,
                )?.parentId;
              }
            }
            if (included.has(e.from) || included.has(e.to)) {
              if (!included.has(e.id)) contextIds.add(e.id);
              for (const id of [e.from, e.to])
                if (id && !included.has(id)) contextIds.add(id);
            }
          }
        value = {
          metadata,
          scope: {
            kind: selectedIds.length ? "selection" : "slide",
            completeSlide: !selectedIds.length,
            selectedIds,
            includedIds: selectedIds.length
              ? [...included].sort()
              : full.elements.map((e) => e.id),
            contextIds: [...contextIds].sort(),
            saveableAsDeck: false,
          },
          detail: {
            ...full,
            elements: selectedIds.length
              ? full.elements.filter((e) => included.has(e.id))
              : full.elements,
          },
          context: full.elements.filter((e) => contextIds.has(e.id)),
        };
      }
      return {
        deckId: i.deckId,
        slideId: i.slideId,
        revision: slide.revision,
        deckRevision: r.deck.revision,
        version: r.version,
        source: "saved",
        format,
        readKey,
        contentHash: r.version,
        ...page(Buffer.from(JSON.stringify(value)), i.offset),
      };
    }
    if (action === "patch_slide") {
      const ops = JSON.parse(decode(i.chunks));
      const result = this.summary(
        await s.patch(
          i.deckId,
          i.slideId,
          i.expectedVersion,
          i.expectedRevision,
          ops,
        ),
      );
      let onScreen = "unknown";
      if (this.context.instanceId)
        onScreen = await new ViewStore(s, this.context)
          .onScreen(i.deckId)
          .catch(() => "unknown");
      return {
        ...result,
        onScreen,
        ...(onScreen === "no"
          ? {
              warning:
                "This deck is not the one open on screen, so the change will not appear there right away.",
            }
          : {}),
      };
    }
    if (action === "set_slide_timing") {
      const timing = {};
      if (Object.hasOwn(i, "durationMs")) timing.durationMs = i.durationMs;
      if (Object.hasOwn(i, "motion")) timing.motion = i.motion;
      const saved = await s.setSlideTiming(
          i.deckId,
          i.slideId,
          i.expectedVersion,
          i.expectedRevision,
          timing,
        ),
        slide = saved.deck.slides.find((entry) => entry.id === i.slideId);
      let onScreen = "unknown";
      if (this.context.instanceId)
        onScreen = await new ViewStore(s, this.context)
          .onScreen(i.deckId)
          .catch(() => "unknown");
      return {
        ...this.summary(saved),
        slideId: i.slideId,
        durationMs: slide.durationMs ?? 3000,
        motion: slide.motion ?? "none",
        onScreen,
        ...(onScreen === "no"
          ? {
              warning:
                "This deck is not the one open on screen, so the change will not appear there right away.",
            }
          : {}),
      };
    }
    if (action === "upload_begin") {
      if (
        !["save", "pptx", "image"].includes(i.purpose) ||
        i.bytes < 1 ||
        i.bytes > LIMITS.uploadBytes ||
        !/^[a-f0-9]{64}$/.test(i.hash)
      )
        fail("UPLOAD_INVALID");
      if (i.purpose !== "pptx") {
        id(i.deckId);
        if (!i.expectedVersion) fail("VERSION_REQUIRED");
        await this.version(i.deckId, i.expectedVersion);
      }
      if (i.purpose === "save" && i.bytes > LIMITS.deckBytes)
        fail("DECK_TOO_LARGE");
      if (
        i.purpose === "image" &&
        (!["image/png", "image/jpeg", "image/webp"].includes(i.mime) ||
          i.bytes > LIMITS.assetBytes)
      )
        fail("ASSET_INVALID");
      const uploadId = "u" + randomUUID().replaceAll("-", "");
      await s.init();
      const base = join(s.root, "uploads");
      await mkdir(base, { recursive: true });
      if ((await lstat(base)).isSymbolicLink()) fail("PATH_INVALID");
      const dir = join(base, uploadId);
      await mkdir(dir);
      const meta = {
        ...i,
        scope: this.scope,
        created: Date.now(),
        count: 0,
        encodedSize: 0,
      };
      await writeFile(join(dir, "meta.json"), JSON.stringify(meta), {
        flag: "wx",
      });
      return { uploadId };
    }
    if (action === "upload_chunk")
      return this.withUpload(i.uploadId, async (m, dir) => {
        if (m.result) fail("UPLOAD_COMPLETE");
        if (m.cancelled) fail("UPLOAD_CANCELLED");
        if (i.index > m.count) fail("UPLOAD_ORDER");
        if (i.index < m.count) {
          for (let n = 0; n < i.chunks.length; n++)
            if (
              (await readFile(join(dir, "c" + (i.index + n)), "utf8")) !==
              i.chunks[n]
            )
              fail("UPLOAD_RETRY_MISMATCH");
          return { uploadId: i.uploadId, nextIndex: m.count };
        }
        const add = i.chunks.reduce((n, c) => n + c.length, 0);
        if (m.encodedSize + add > Math.ceil((m.bytes * 4) / 3))
          fail("UPLOAD_SIZE");
        for (let n = 0; n < i.chunks.length; n++)
          await s.atomic(dir, "c" + (i.index + n), i.chunks[n]);
        m.count += i.chunks.length;
        m.encodedSize += add;
        await s.atomic(dir, "meta.json", JSON.stringify(m));
        return { uploadId: i.uploadId, nextIndex: m.count };
      });
    if (action === "upload_cancel")
      return this.withUpload(i.uploadId, async (m, dir) => {
        if (m.result) fail("UPLOAD_COMPLETE");
        m.cancelled = true;
        await s.atomic(dir, "meta.json", JSON.stringify(m));
        return { cancelled: true };
      });
    if (action === "upload_commit")
      return this.withUpload(i.uploadId, async (m, dir) => {
        if (m.result) return m.result;
        if (m.cancelled) fail("UPLOAD_CANCELLED");
        const chunks = [];
        for (let n = 0; n < m.count; n++)
          chunks.push(await readFile(join(dir, "c" + n), "utf8"));
        const bytes = decode(chunks);
        if (bytes.length !== m.bytes || hash(bytes) !== m.hash)
          fail("UPLOAD_HASH");
        let result;
        if (m.purpose === "save")
          result = this.summary(
            await s.save(m.deckId, JSON.parse(bytes), m.expectedVersion),
          );
        if (m.purpose === "pptx") {
          const imported = importPptx(bytes, {
              name: m.name?.replace(/\.pptx$/i, "") || undefined,
              locale: m.locale ?? "en",
            }),
            d = imported.deck;
          const assets = await this.outputDir(d.id, "assets");
          for (const a of d.assets)
            await s.atomic(
              assets,
              a.id + "." + a.extension,
              imported.assetBytes[a.id],
            );
          const originals = await this.outputDir(d.id, "originals");
          await s.atomic(originals, "source.pptx", bytes);
          result = {
            ...this.summary(await s.createFrom(d)),
            importReport: d.importReport.slice(0, 200),
            reportHasMore: d.importReport.length > 200,
            originalLocation: `apps/crewx-slide/data/decks/${d.id}/originals/source.pptx`,
          };
        }
        if (m.purpose === "image") {
          const r = await this.version(m.deckId, m.expectedVersion);
          const png = bytes[0] === 137 && bytes[1] === 80,
            jpg = bytes[0] === 255 && bytes[1] === 216,
            webp =
              bytes.subarray(0, 4).toString() === "RIFF" &&
              bytes.subarray(8, 12).toString() === "WEBP";
          if (
            (m.mime === "image/png" && !png) ||
            (m.mime === "image/jpeg" && !jpg) ||
            (m.mime === "image/webp" && !webp)
          )
            fail("IMAGE_INVALID");
          const assetId = "a" + hash(bytes).slice(0, 24),
            extension = png ? "png" : jpg ? "jpg" : "webp",
            asset = {
              id: assetId,
              mime: m.mime,
              extension,
              size: bytes.length,
              hash: hash(bytes),
              description:
                m.name ??
                (m.locale === "ko" ? "사용자가 넣은 그림" : "User-added image"),
            };
          const assets = await this.outputDir(m.deckId, "assets");
          await s.atomic(assets, assetId + "." + extension, bytes);
          if (!r.deck.assets.some((a) => a.id === assetId))
            r.deck.assets.push(asset);
          result = {
            ...this.summary(await s.save(m.deckId, r.deck, m.expectedVersion)),
            asset,
          };
        }
        m.result = result;
        await s.atomic(dir, "meta.json", JSON.stringify(m));
        return result;
      });
    if (action === "read_asset") {
      const r = await s.load(i.deckId),
        a = r.deck.assets.find((a) => a.id === i.assetId);
      if (!a) fail("ASSET_NOT_FOUND");
      const bytes = await readFile(
        await s.safeFile(
          await this.outputDir(i.deckId, "assets"),
          a.id + "." + a.extension,
        ),
      );
      if (hash(bytes) !== a.hash) fail("ASSET_CHANGED");
      return { asset: a, ...page(bytes, i.offset) };
    }
    if (action === "reveal_export")
      return revealExport(s, i.deckId, i.exportId);
    if (action === "export_video")
      return new VideoJobs(s).start(i.deckId, i.expectedVersion);
    if (action === "video_status")
      return new VideoJobs(s).status(i.deckId, i.exportId);
    if (action === "cancel_video")
      return new VideoJobs(s).cancel(i.deckId, i.exportId);
    if (action === "reveal_video")
      return new VideoJobs(s).reveal(i.deckId, i.exportId);
    if (action === "export_pptx") {
      const r = await this.version(i.deckId, i.expectedVersion),
        out = await exportPptx(r.deck, await s.assetData(r.deck)),
        dir = await this.outputDir(i.deckId, "exports"),
        file = `deck-r${r.deck.revision}-${r.version.slice(0, 12)}.pptx`;
      await s.atomic(dir, file, out.bytes);
      return {
        deckId: i.deckId,
        revision: r.deck.revision,
        version: r.version,
        location: `apps/crewx-slide/data/decks/${i.deckId}/exports/${file}`,
        exportId: file.slice(0, -5),
        fileManager: fileManager(),
        size: out.bytes.length,
        warnings: out.warnings.slice(0, 200),
      };
    }
    if (action === "render_slide") {
      const r = await this.version(i.deckId, i.expectedVersion),
        slide = r.deck.slides.find((x) => x.id === i.slideId);
      if (!slide) fail("SLIDE_NOT_FOUND");
      const out = renderPNG(r.deck, slide, await s.assetData(r.deck)),
        previewId = `p${hash(JSON.stringify(out.metadata)).slice(0, 32)}`,
        dir = await this.outputDir(i.deckId, "previews");
      await s.atomic(dir, previewId + ".png", out.bytes);
      await s.atomic(
        dir,
        previewId + ".json",
        JSON.stringify({ ...out.metadata, source: "saved" }),
      );
      return {
        previewId,
        source: "saved",
        ...out.metadata,
        location: `apps/crewx-slide/data/decks/${i.deckId}/previews/${previewId}.png`,
        size: out.bytes.length,
        warnings: out.warnings,
      };
    }
    if (action === "read_preview") {
      const dir = await this.outputDir(i.deckId, "previews"),
        meta = JSON.parse(
          await readFile(await s.safeFile(dir, i.previewId + ".json"), "utf8"),
        ),
        bytes = await readFile(await s.safeFile(dir, i.previewId + ".png"));
      if (hash(bytes) !== meta.hash) fail("PREVIEW_CHANGED");
      return { metadata: meta, ...page(bytes, i.offset) };
    }
    fail("INPUT_INVALID");
  }
}
