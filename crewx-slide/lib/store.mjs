import {
  mkdir,
  readFile,
  writeFile,
  rename,
  rm,
  readdir,
  lstat,
  realpath,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import {
  id,
  validateDeck,
  clone,
  canonicalizeDeck,
  fail,
} from "./model.mjs";
import { createDeck } from "./templates.mjs";
export const hash = (b) => createHash("sha256").update(b).digest("hex");
const dateTime = (value) => {
  if (typeof value !== "string" || !value.trim()) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
};
export class Store {
  constructor(workspace) {
    this.root = join(resolve(workspace), "apps/crewx-slide/data");
  }
  async init() {
    await mkdir(this.root, { recursive: true });
    const parts = this.root.split("/");
    let p = "/";
    for (const part of parts.filter(Boolean)) {
      p = join(p, part);
      if ((await lstat(p)).isSymbolicLink()) fail("PATH_INVALID");
    }
  }
  async dir(deckId) {
    id(deckId);
    await this.init();
    const p = join(this.root, "decks", deckId);
    await mkdir(p, { recursive: true });
    if (
      (await lstat(join(this.root, "decks"))).isSymbolicLink() ||
      (await lstat(p)).isSymbolicLink()
    )
      fail("PATH_INVALID");
    return p;
  }
  async safeFile(dir, file) {
    const p = join(dir, file);
    try {
      if ((await lstat(p)).isSymbolicLink()) fail("PATH_INVALID");
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    return p;
  }
  async lock(deckId, fn) {
    const dir = await this.dir(deckId),
      lock = join(dir, ".lock");
    let acquired = false;
    for (let i = 0; i < 150; i++) {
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
      return await fn(dir);
    } finally {
      await rm(lock, { recursive: true, force: true });
    }
  }
  async load(deckId) {
    const dir = await this.dir(deckId),
      file = await this.safeFile(dir, "deck.json");
    let bytes;
    try {
      bytes = await readFile(file);
    } catch (e) {
      if (e.code === "ENOENT") fail("DECK_NOT_FOUND");
      throw e;
    }
    const deck = canonicalizeDeck(validateDeck(JSON.parse(bytes)));
    if (deck.id !== deckId) fail("MODEL_INVALID");
    return { deck, version: hash(bytes) };
  }
  async atomic(dir, file, bytes) {
    const target = await this.safeFile(dir, file),
      temp = join(dir, ".tmp-" + randomUUID());
    try {
      await writeFile(temp, bytes, { flag: "wx" });
      await rename(temp, target);
    } finally {
      await rm(temp, { force: true });
    }
  }
  async create(input) {
    const deckId = "d" + randomUUID().replaceAll("-", "");
    const deck = createDeck({ ...input, id: deckId });
    return this.createFrom(deck);
  }
  async createFrom(deck) {
    validateDeck(deck);
    deck = canonicalizeDeck(deck);
    return this.lock(deck.id, async (dir) => {
      try {
        await readFile(join(dir, "deck.json"));
        fail("DECK_EXISTS");
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
      const bytes = JSON.stringify(deck, null, 2);
      await this.atomic(dir, "deck.json", bytes);
      return { deck, version: hash(bytes) };
    });
  }
  async list() {
    await this.init();
    await mkdir(join(this.root, "decks"), { recursive: true });
    const entries = await readdir(join(this.root, "decks"));
    const out = [];
    for (const entry of entries) {
      if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(entry)) continue;
      try {
        const { deck, version } = await this.load(entry);
        const item = {
          id: deck.id,
          name: deck.metadata.name,
          revision: deck.revision,
          slides: deck.slides.length,
          version,
          createdAt: deck.metadata.createdAt ?? null,
          updatedAt: deck.metadata.updatedAt ?? null,
        },
          modifiedAt = dateTime(item.updatedAt) ?? dateTime(item.createdAt);
        out.push({ item, modifiedAt });
      } catch {}
    }
    out.sort((a, b) => {
      if (a.modifiedAt === null && b.modifiedAt !== null) return 1;
      if (a.modifiedAt !== null && b.modifiedAt === null) return -1;
      if (a.modifiedAt !== b.modifiedAt) return b.modifiedAt - a.modifiedAt;
      return a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0;
    });
    return out.slice(0, 200).map(({ item }) => item);
  }
  async save(deckId, candidate, expectedVersion) {
    validateDeck(candidate);
    if (candidate.id !== deckId) fail("MODEL_INVALID");
    return this.lock(deckId, async (dir) => {
      const old = await this.load(deckId);
      if (old.version !== expectedVersion) fail("DOCUMENT_CHANGED");
      return this.saveLocked(dir, old, candidate);
    });
  }
  async saveLocked(dir, old, candidate) {
    const next = canonicalizeDeck(candidate);
    next.revision = old.deck.revision + 1;
    for (const s of next.slides) {
      const prev = old.deck.slides.find((p) => p.id === s.id);
      s.revision = prev
        ? prev.revision +
          (JSON.stringify({ ...s, revision: 0 }) !==
          JSON.stringify({ ...prev, revision: 0 })
            ? 1
            : 0)
        : 1;
    }
    next.metadata.updatedAt = new Date().toISOString();
    validateDeck(next);
    const bytes = JSON.stringify(next, null, 2);
    await this.atomic(dir, "deck.json", bytes);
    return { deck: next, version: hash(bytes) };
  }
  async setSlideTiming(
    deckId,
    slideId,
    expectedVersion,
    expectedRevision,
    timing,
  ) {
    id(slideId);
    if (
      !timing ||
      typeof timing !== "object" ||
      Array.isArray(timing) ||
      !Object.keys(timing).length ||
      Object.keys(timing).some((k) => !["durationMs", "motion"].includes(k))
    )
      fail("TIMING_INVALID");
    if (
      Object.hasOwn(timing, "durationMs") &&
      (!Number.isSafeInteger(timing.durationMs) ||
        timing.durationMs < 1000 ||
        timing.durationMs > 30000)
    )
      fail("TIMING_INVALID");
    if (
      Object.hasOwn(timing, "motion") &&
      !["none", "fade", "slide-left", "zoom-in"].includes(timing.motion)
    )
      fail("TIMING_INVALID");
    return this.lock(deckId, async (dir) => {
      const old = await this.load(deckId);
      if (old.version !== expectedVersion) fail("DOCUMENT_CHANGED");
      const slide = old.deck.slides.find((s) => s.id === slideId);
      if (!slide) fail("SLIDE_NOT_FOUND");
      if (slide.revision !== expectedRevision) fail("REVISION_CHANGED");
      const next = clone(old.deck),
        target = next.slides.find((s) => s.id === slideId);
      Object.assign(target, timing);
      const canonical = canonicalizeDeck(next);
      if (JSON.stringify(canonical) === JSON.stringify(old.deck)) return old;
      return this.saveLocked(dir, old, canonical);
    });
  }
  async patch(deckId, slideId, expectedVersion, expectedRevision, ops) {
    const { deck } = await this.load(deckId);
    const s = deck.slides.find((s) => s.id === slideId);
    if (!s) fail("SLIDE_NOT_FOUND");
    if (s.revision !== expectedRevision) fail("REVISION_CHANGED");
    if (!Array.isArray(ops) || !ops.length || ops.length > 100)
      fail("PATCH_INVALID");
    for (const op of ops) {
      const e = s.elements.find((e) => e.id === op.id);
      if (!e) fail("ELEMENT_NOT_FOUND");
      if (
        !op.changes ||
        Object.keys(op.changes).some(
          (k) =>
            !["content", "bounds", "style", "rotation", "rows"].includes(k),
        )
      )
        fail("PATCH_INVALID");
      Object.assign(e, op.changes);
    }
    return this.save(deckId, deck, expectedVersion);
  }
  async assetData(deck) {
    const out = {};
    const dir = await this.dir(deck.id);
    for (const a of deck.assets) {
      const assets = join(dir, "assets");
      if ((await lstat(assets)).isSymbolicLink()) fail("PATH_INVALID");
      const bytes = await readFile(
        await this.safeFile(assets, a.id + "." + a.extension),
      );
      if (hash(bytes) !== a.hash) fail("ASSET_CHANGED");
      out[a.id] = `data:${a.mime};base64,${bytes.toString("base64")}`;
    }
    return out;
  }
}
