/** Pure current-view policy and a serial latest-value transport queue. */
import { splitLayoutContent } from "../lib/layout-payload.mjs";
import { buildTreePayload } from "../lib/slide-tree.mjs";
import { readSlide } from "../lib/model.mjs";
import { buildLayoutSnapshot, getLayoutDetail } from "../lib/layout-text.mjs";

const size = (v) => new TextEncoder().encode(JSON.stringify(v)).length;
/** The caller marks a deck active only after a successful load/display. */
export function buildViewLayout(state) {
  const {
    deck,
    active,
    slideIndex = 0,
    selectedIds = [],
    committedVersion = null,
    localRevision = 0,
    viewSession,
    viewVersion,
    dirty = false,
    saveState = "saved",
    editing = false,
    gesturing = false,
    presenting = false,
  } = state;
  const slide = active ? deck?.slides[slideIndex] : null;
  const metadata = {
    source: "view",
    deckId: slide ? deck.id : null,
    slideId: slide?.id ?? null,
    currentSlide: slide?.id ?? null,
    slideIndex: slide ? slideIndex + 1 : null,
    slideCount: slide ? deck.slides.length : 0,
    committedVersion: slide ? committedVersion : null,
    committedRevision: slide ? deck.revision : null,
    committedSlideRevision: slide?.revision ?? null,
    localRevision: slide ? localRevision + (gesturing ? 1 : 0) : 0,
    viewSession,
    viewVersion,
    snapshotVersion: `${viewSession}:${viewVersion}`,
    selectedIds: slide ? selectedIds : [],
    dirty: slide ? dirty || gesturing : false,
    saveState: slide
      ? gesturing && saveState === "saved"
        ? "dirty"
        : saveState
      : "home",
    gesturing: !!slide && gesturing,
    editing: slide ? editing : false,
    presenting: !!slide && presenting,
  };
  if (!slide) {
    const payload = buildTreePayload(null, metadata, { maxBytes: 29000 });
    return {
      ...payload,
      metadata,
      selectionDetail: null,
      snapshot: null,
    };
  }
  const full = readSlide(deck, slide, selectedIds);
  const snapshot = buildLayoutSnapshot(full);
  const payload = buildTreePayload(
    full,
    { ...metadata, name: slide.name },
    { maxBytes: 29000 },
  );
  const elements = [],
    omittedIds = [],
    seen = new Set();
  for (const id of selectedIds) {
    const d = getLayoutDetail(snapshot, id);
    for (const actual of [id, ...d.descendants]) {
      if (seen.has(actual)) continue;
      seen.add(actual);
      const e = getLayoutDetail(snapshot, actual).original;
      if (size([...elements, e]) <= 4500) elements.push(e);
      else omittedIds.push(actual);
    }
  }
  const selectionDetail = selectedIds.length
    ? {
        source: "view",
        snapshotVersion: metadata.snapshotVersion,
        scope: "selection",
        selectedIds,
        elements,
        omittedIds,
        complete: !omittedIds.length,
        saveableAsDeck: false,
      }
    : null;
  if (selectionDetail && omittedIds.length)
    selectionDetail.selectedBounds = selectedIds.map((id) => {
      const d = getLayoutDetail(snapshot, id);
      return { id, bounds: d.bounds, style: d.original.style };
    });
  return {
    ...payload,
    metadata: {
      ...metadata,
      ...(payload.incomplete ? { incomplete: true } : {}),
    },
    selectionDetail,
    snapshot,
  };
}
/** Version advances only when semantic view input changes (selection/edit/home included). */
export function viewVersions(session) {
  let fingerprint,
    version = 0;
  return (state) => {
    const next = JSON.stringify(state);
    if (next !== fingerprint) {
      fingerprint = next;
      version++;
    }
    return { viewSession: session, viewVersion: version };
  };
}
/** Failed sends never populate success cache. Retains newest pending value; serial sends prevent reversal. */
export function layoutContextQueue({
  send,
  status = () => {},
  delay = 250,
  retryDelay = 1000,
  maxRetries = 2,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let pending = null,
    inFlight = null,
    timer = null,
    lastSuccess = null,
    latest = null,
    retries = 0,
    disposed = false;
  function arm(ms) {
    if (timer !== null) clearTimer(timer);
    timer = setTimer(() => {
      timer = null;
      void pump();
    }, ms);
  }
  async function pump() {
    if (disposed || inFlight || !pending) return;
    const item = pending;
    pending = null;
    if (item.key === lastSuccess && !item.force) {
      status("shared");
      return;
    }
    inFlight = item;
    status("sharing");
    try {
      await send(item.value);
      lastSuccess = item.key;
      retries = 0;
      status("shared");
    } catch (error) {
      pending ??= item;
      status("failed", error);
      if (retries++ < maxRetries) arm(retryDelay);
    } finally {
      inFlight = null;
      if (pending && timer === null && retries <= maxRetries) void pump();
    }
  }
  return {
    enqueue(value, { immediate = false } = {}) {
      if (disposed) return;
      const key = JSON.stringify(value);
      latest = { key, value };
      if (!inFlight && key === lastSuccess) {
        pending = null;
        if (timer !== null) clearTimer(timer);
        timer = null;
        return;
      }
      if (pending?.key === key) return;
      if (inFlight?.key === key) {
        pending = null;
        if (timer !== null) clearTimer(timer);
        timer = null;
        return;
      }
      pending = { key, value };
      retries = 0;
      status("pending");
      arm(immediate ? 0 : delay);
    },
    retry() {
      if (latest) {
        pending = { ...latest, force: true };
        retries = 0;
        arm(0);
      }
    },
    dispose() {
      disposed = true;
      if (timer !== null) clearTimer(timer);
      pending = null;
    },
    inspect() {
      return {
        pending: pending?.key ?? null,
        inFlight: inFlight?.key ?? null,
        lastSuccess,
        retries,
      };
    },
  };
}

/** One shared byte sequence, used by both transport and its read-only panel. */
export function sharedViewContent(view, publication) {
  const ready =
    !!view.metadata.currentSlide &&
    publication.state === "ready" &&
    publication.snapshotVersion === view.metadata.snapshotVersion;
  const h = JSON.parse(view.sections.header);
  h.view = !view.metadata.currentSlide
    ? "home"
    : ready
      ? "ready"
      : publication.state === "failed"
        ? "unavailable"
        : "pending";
  return splitLayoutContent(JSON.stringify(h) + "\n" + view.sections.tree);
}
export const sharedContentText = (content) =>
  content.map((c) => c.text).join("\n");
