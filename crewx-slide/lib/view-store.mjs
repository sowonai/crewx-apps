import { mkdir, readFile, rm, lstat } from "node:fs/promises";
import { join } from "node:path";
import { hash } from "./store.mjs";
import { fail, validateDeck, readSlide } from "./model.mjs";
import { buildLayoutSnapshot, getLayoutDetail } from "./layout-text.mjs";
import { buildTreePayload } from "./slide-tree.mjs";
import { buildLayoutPayload } from "./layout-payload.mjs";
import { renderPNG } from "./preview.mjs";
export const VIEW_TTL = 30 * 60 * 1000;
const MAX = 256 * 1024;
export const viewPage = (bytes, offset = 0) => {
  if (offset > bytes.length) fail("OFFSET_INVALID");
  const end = Math.min(bytes.length, offset + 96 * 1024);
  return {
    chunks:
      bytes
        .subarray(offset, end)
        .toString("base64url")
        .match(/.{1,4096}/g) ?? [],
    offset,
    nextOffset: end,
    hasMore: end < bytes.length,
    size: bytes.length,
    contentTruncated: end < bytes.length,
  };
};
const signature = (v) => {
  if (typeof v !== "string" || v.length > 256) fail("VIEW_INVALID");
  const m = /^([a-zA-Z0-9_-]{1,128}):([1-9][0-9]*)$/.exec(v);
  if (!m || !Number.isSafeInteger(Number(m[2]))) fail("VIEW_INVALID");
  return { session: m[1], version: Number(m[2]) };
};
/** Instance/thread-scoped ephemeral current view. Actor only controls publishing, not scope. */
export class ViewStore {
  constructor(store, context) {
    if (typeof context.instanceId !== "string" || !context.instanceId)
      fail("VIEW_SCOPE");
    this.store = store;
    this.context = context;
    this.scope = hash(
      JSON.stringify([context.instanceId, context.threadId ?? null]),
    );
    this.dir = join(store.root, "views", this.scope);
  }
  async lock(fn) {
    await this.store.init();
    for (const d of [join(this.store.root, "views"), this.dir]) {
      await mkdir(d, { recursive: true });
      if ((await lstat(d)).isSymbolicLink()) fail("PATH_INVALID");
    }
    const lock = join(this.dir, ".lock");
    let acquired = false;
    for (let n = 0; n < 150; n++) {
      try {
        await mkdir(lock);
        acquired = true;
        break;
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
        await new Promise((r) => setTimeout(r, 20));
      }
    }
    if (!acquired) fail("BUSY");
    try {
      return await fn();
    } finally {
      await rm(lock, { recursive: true, force: true });
    }
  }
  async get(file) {
    try {
      return JSON.parse(
        await readFile(await this.store.safeFile(this.dir, file), "utf8"),
      );
    } catch (e) {
      if (e.code === "ENOENT") return null;
      throw e;
    }
  }
  async clearImages() {
    const dir = join(this.dir, "previews");
    try {
      if ((await lstat(dir)).isSymbolicLink()) fail("PATH_INVALID");
      await rm(dir, { recursive: true, force: true });
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  async head(includeExpired = false) {
    const h = await this.get("head.json");
    if (h && Date.now() - h.updated > VIEW_TTL) {
      await this.clearImages();
      await rm(await this.store.safeFile(this.dir, "snapshot.json"), {
        force: true,
      });
      h.ready = false;
      await this.saveHead(h);
      return includeExpired ? h : null;
    }
    return h;
  }
  async saveHead(h) {
    await this.store.atomic(this.dir, "head.json", JSON.stringify(h));
  }
  async publish(i) {
    if (this.context.actor !== "user") fail("PERSON_ONLY");
    const sig = signature(i.snapshotVersion);
    if (
      !Number.isSafeInteger(i.total) ||
      i.total < 1 ||
      i.total > 86 ||
      !Number.isSafeInteger(i.index) ||
      i.index < 0 ||
      i.index + i.chunks.length > i.total
    )
      fail("VIEW_TOO_LARGE");
    return this.lock(async () => {
      let h = await this.head(true);
      if (i.index === 0 && h?.snapshotVersion !== i.snapshotVersion) {
        if (
          h &&
          (h.retired.includes(sig.session) ||
            (h.session === sig.session && sig.version <= h.version))
        )
          fail("VIEW_CHANGED");
        const retired = h?.retired ?? [];
        if (h && h.session !== sig.session) retired.push(h.session);
        if (retired.length > 128) fail("VIEW_SESSION_LIMIT");
        h = {
          ...sig,
          snapshotVersion: i.snapshotVersion,
          total: i.total,
          chunks: [],
          retired,
          updated: Date.now(),
          ready: false,
        };
        await this.clearImages();
        await this.saveHead(h);
      }
      if (!h || h.snapshotVersion !== i.snapshotVersion) fail("VIEW_CHANGED");
      if (h.total !== i.total || i.index > h.chunks.length) fail("VIEW_ORDER");
      if (i.index < h.chunks.length) {
        if (i.chunks.some((c, n) => h.chunks[i.index + n] !== c))
          fail("VIEW_CHANGED");
        if (h.ready || h.chunks.length < h.total) {
          h.updated = Date.now();
          await this.saveHead(h);
          return {
            source: "view",
            snapshotVersion: h.snapshotVersion,
            ready: h.ready,
            nextIndex: h.chunks.length,
          };
        }
      } else {
        h.chunks.push(...i.chunks);
      }
      h.updated = Date.now();
      await this.saveHead(h);
      if (h.chunks.length === h.total) {
        const encoded = h.chunks.join(""),
          bytes = Buffer.from(encoded, "base64url");
        if (bytes.length > MAX) fail("VIEW_TOO_LARGE");
        if (bytes.toString("base64url") !== encoded) fail("CHUNKS_INVALID");
        const candidate = JSON.parse(bytes);
        await this.validate(candidate, h);
        await this.store.atomic(
          this.dir,
          "snapshot.json",
          JSON.stringify(candidate),
        );
        h.ready = true;
        await this.saveHead(h);
      }
      return {
        source: "view",
        snapshotVersion: h.snapshotVersion,
        ready: h.ready,
        nextIndex: h.chunks.length,
      };
    });
  }
  async validate(v, h) {
    if (!v || Object.keys(v).some((k) => !["metadata", "deck"].includes(k)))
      fail("VIEW_INVALID");
    const m = v.metadata;
    const fields = [
      "source",
      "deckId",
      "slideId",
      "currentSlide",
      "slideIndex",
      "slideCount",
      "committedVersion",
      "committedRevision",
      "committedSlideRevision",
      "localRevision",
      "viewSession",
      "viewVersion",
      "snapshotVersion",
      "selectedIds",
      "dirty",
      "saveState",
      "gesturing",
      "editing",
      "presenting",
    ];
    if (
      !m ||
      Object.keys(m).some((k) => !fields.includes(k)) ||
      fields.some((k) => !(k in m)) ||
      m.source !== "view" ||
      m.snapshotVersion !== h.snapshotVersion ||
      m.viewSession !== h.session ||
      m.viewVersion !== h.version
    )
      fail("VIEW_INVALID");
    if (
      !["dirty", "gesturing", "editing", "presenting"].every(
        (k) => typeof m[k] === "boolean",
      ) ||
      !Number.isSafeInteger(m.localRevision) ||
      m.localRevision < 0 ||
      ![
        "saved",
        "dirty",
        "saving",
        "pending",
        "failed",
        "conflict",
        "home",
      ].includes(m.saveState) ||
      !Array.isArray(m.selectedIds) ||
      m.selectedIds.length > 128
    )
      fail("VIEW_INVALID");
    if (v.deck === null) {
      if (
        m.deckId !== null ||
        m.slideId !== null ||
        m.currentSlide !== null ||
        m.slideCount !== 0 ||
        m.slideIndex !== null ||
        m.selectedIds.length ||
        m.dirty ||
        m.saveState !== "home"
      )
        fail("VIEW_INVALID");
      return;
    }
    validateDeck(v.deck);
    const d = v.deck,
      s = d.slides[0];
    if (
      d.slides.length !== 1 ||
      d.id !== m.deckId ||
      s.id !== m.slideId ||
      m.currentSlide !== s.id ||
      m.committedRevision !== d.revision ||
      m.committedSlideRevision !== s.revision ||
      !Number.isInteger(m.slideIndex) ||
      m.slideIndex < 1 ||
      !Number.isInteger(m.slideCount) ||
      m.slideIndex > m.slideCount ||
      m.slideCount > 200 ||
      !m.selectedIds.every((id) => s.elements.some((e) => e.id === id)) ||
      typeof m.committedVersion !== "string" ||
      !/^[a-f0-9]{64}$/.test(m.committedVersion)
    )
      fail("VIEW_INVALID");
    // Verify an existing deck without creating an arbitrary deck directory.
    try {
      if (
        !(
          await lstat(join(this.store.root, "decks", d.id, "deck.json"))
        ).isFile()
      )
        fail("VIEW_INVALID");
    } catch (e) {
      if (e.code === "ENOENT") fail("VIEW_INVALID");
      throw e;
    }
    const registered = (await this.store.load(d.id)).deck.assets;
    for (const a of d.assets) {
      if (!registered.some((r) => JSON.stringify(r) === JSON.stringify(a)))
        fail("ASSET_INVALID");
    }
    if (d.assets.some((a) => !s.elements.some((e) => e.assetId === a.id)))
      fail("ASSET_INVALID");
  }
  /** Read-only hint from this instance's latest complete, unexpired publication. */
  async onScreen(deckId) {
    const h = await this.get("head.json");
    if (!h?.ready || Date.now() - h.updated > VIEW_TTL) return "unknown";
    const v = await this.get("snapshot.json");
    if (!v || v.metadata?.snapshotVersion !== h.snapshotVersion)
      return "unknown";
    return v.deck?.id === deckId ? "yes" : "no";
  }
  async current(snapshotVersion) {
    signature(snapshotVersion);
    const h = await this.head();
    if (!h) fail("VIEW_UNAVAILABLE");
    if (h.snapshotVersion !== snapshotVersion) fail("VIEW_CHANGED");
    if (!h.ready) fail("VIEW_UNAVAILABLE");
    const v = await this.get("snapshot.json");
    if (!v?.deck) fail("VIEW_UNAVAILABLE");
    if (v.metadata.snapshotVersion !== snapshotVersion) fail("VIEW_CHANGED");
    return v;
  }
  async read(i) {
    return this.lock(async () => {
      const v = await this.current(i.snapshotVersion),
        s = v.deck.slides[0],
        m = {
          ...v.metadata,
          durationMs: s.durationMs ?? 3000,
          motion: s.motion ?? "none",
        },
        selected = i.selectedIds ?? m.selectedIds;
      if (!selected.every((id) => s.elements.some((e) => e.id === id)))
        fail("ELEMENT_NOT_FOUND");
      const format = i.format ?? "layout",
        readKey = hash(JSON.stringify([i.snapshotVersion, format, selected]));
      if ((i.readKey && i.readKey !== readKey) || (i.offset && !i.readKey))
        fail("READ_SCOPE_CHANGED");
      const full = readSlide(v.deck, s, selected),
        snap = buildLayoutSnapshot(full);
      let value;
      if (format === "layout" || format === "map") {
        const p =
          format === "map"
            ? buildLayoutPayload(snap, { ...m, selectedIds: selected })
            : buildTreePayload(full, {
                ...m,
                viewState: "ready",
                selectedIds: selected,
                name: s.name,
              });
        value = { text: p.text, metadata: p.metadata };
      } else if (format === "detail") {
        const included = new Set(
          selected.flatMap((id) => [
            id,
            ...getLayoutDetail(snap, id).descendants,
          ]),
        );
        const related = full.elements.filter(
          (e) =>
            !included.has(e.id) &&
            (included.has(e.from) ||
              included.has(e.to) ||
              [...included].some(
                (id) =>
                  full.elements.find((x) => x.id === id)?.parentId === e.id,
              )),
        );
        value = {
          metadata: { ...m, selectedIds: selected },
          scope: selected.length ? "selection" : "slide",
          detail: {
            ...full,
            elements: selected.length
              ? full.elements.filter((e) => included.has(e.id))
              : full.elements,
          },
          context: related,
        };
      } else fail("FORMAT_INVALID");
      return {
        source: "view",
        snapshotVersion: i.snapshotVersion,
        deckId: m.deckId,
        slideId: m.slideId,
        dirty: m.dirty,
        readKey,
        ...viewPage(Buffer.from(JSON.stringify(value)), i.offset),
      };
    });
  }
  async render(i) {
    return this.lock(async () => {
      const v = await this.current(i.snapshotVersion),
        m = v.metadata;
      const glyphs = v.deck.slides[0].elements.reduce(
        (n, e) =>
          n +
          String(e.content ?? "").length +
          (e.rows?.flat().join("").length ?? 0),
        0,
      );
      if (glyphs > 12000) fail("VIEW_RENDER_LIMIT");
      const out = renderPNG(
        v.deck,
        v.deck.slides[0],
        await this.store.assetData(v.deck),
        960,
      );
      await this.current(i.snapshotVersion);
      const previewId =
          "p" +
          hash(JSON.stringify([i.snapshotVersion, out.metadata.hash])).slice(
            0,
            32,
          ),
        dir = join(this.dir, "previews");
      await mkdir(dir, { recursive: true });
      if ((await lstat(dir)).isSymbolicLink()) fail("PATH_INVALID");
      const metadata = {
        ...out.metadata,
        source: "view",
        snapshotVersion: i.snapshotVersion,
        dirty: m.dirty,
      };
      await this.store.atomic(dir, previewId + ".png", out.bytes);
      await this.store.atomic(
        dir,
        previewId + ".json",
        JSON.stringify(metadata),
      );
      return {
        ...metadata,
        previewId,
        location: `apps/crewx-slide/data/views/${this.scope}/previews/${previewId}.png`,
        size: out.bytes.length,
        warnings: out.warnings,
      };
    });
  }
  async image(i) {
    return this.lock(async () => {
      await this.current(i.snapshotVersion);
      const dir = join(this.dir, "previews");
      try {
        if ((await lstat(dir)).isSymbolicLink()) fail("PATH_INVALID");
        const meta = JSON.parse(
          await readFile(
            await this.store.safeFile(dir, i.previewId + ".json"),
            "utf8",
          ),
        );
        if (meta.snapshotVersion !== i.snapshotVersion) fail("VIEW_CHANGED");
        const bytes = await readFile(
          await this.store.safeFile(dir, i.previewId + ".png"),
        );
        if (hash(bytes) !== meta.hash) fail("PREVIEW_CHANGED");
        return { metadata: meta, ...viewPage(bytes, i.offset) };
      } catch (e) {
        if (e.code === "ENOENT") fail("PREVIEW_NOT_FOUND");
        throw e;
      }
    });
  }
}
