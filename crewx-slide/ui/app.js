import {
  buildViewLayout,
  sharedViewContent,
  sharedContentText,
  viewVersions,
  layoutContextQueue,
} from "./layout-context.mjs";
import { createViewSession } from "./view-session.mjs";
import { viewSync } from "./view-sync.mjs";
import { exportRevealAction } from "./export-result.mjs";
import {
  nodeTarget,
  transformElement,
  deleteElement,
} from "../lib/transforms.mjs";
import { createDeck } from "../lib/templates.mjs";
import { format as formatCopy, readLocale, hasCopy } from "./copy.mjs";
import { mergeDecks, sameContent, changedSlides } from "./merge.mjs";
import { createApplyGate, externalChange } from "./live-apply.mjs";
import { serialCalls } from "./pending.mjs";
import { createToasts } from "./toast.mjs";
import { windowTitle, saveStatus } from "./chrome.mjs";
import { icon } from "./icons.mjs";
import { MENUS } from "./menus.mjs";
import { lineType } from "./shape-catalog.mjs";
import { menuHTML, popoverHTML } from "./menu-html.mjs";
import { FIT_MAX, chooseLevel, moreEntries } from "./toolbar-fit.mjs";
import {
  createVideoTimeline,
  formatVideoTime,
  timingConflictLabels,
  videoErrorMessage,
  videoFrameAt,
  videoFrameForSlide,
  videoJobView,
  VIDEO_MOTIONS,
  motionLabel,
} from "./video-preview.mjs";
import { exportWithSavedVersion } from "./video-actions.mjs";
import { createWheelNav } from "./wheel-nav.mjs";
import {
  isDrawingTool,
  toolKind,
  hintText,
  toSlide,
  isClick,
  dragBounds,
  clickBounds,
  centerBounds,
  drawnElement,
  tableElement,
  tableLabel,
  endpointsOf,
  moveEndpoint,
  TABLE_PICKER,
} from "./draw-tools.mjs";
import { App } from "@modelcontextprotocol/ext-apps";
import {
  ErrorCode,
  ListToolsResultSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  clone,
  readSlide,
  compactRead,
  renderSVG,
  textStyle,
  validateDeck,
} from "../lib/model.mjs";
const app = new App({ name: "Slides", version: "1.0.0" }),
  $ = (id) => document.getElementById(id),
  escape = (v) =>
    String(v).replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
// The window copy follows the host locale (ui/copy.mjs): "ko" reads Korean, anything else English.
// It is set when the App connects and again whenever the host context changes.
let locale = "en";
const t = (key, vars) => formatCopy(locale, key, vars);
// An error the window shows: the copy table's wording for its code, else the error's own message.
const appError = (code, message) => Object.assign(Error(message), { code });
const errorMessage = (e) =>
  e?.code && hasCopy(`errors.${e.code}`)
    ? t(`errors.${e.code}`)
    : (e?.message ?? String(e));
let lastCell = null,
  lastDrawnSlide = null,
  lastRailWidth = null;
let toolName = null,
  formatOpen = false,
  shareText = "",
  shareKind = "",
  shownTitle = null,
  deck = null,
  baseDeck = null,
  version = null,
  selected = 0,
  selection = null,
  dirty = false,
  busy = false,
  saveState = "saved",
  localRevision = 0,
  assets = {},
  past = [],
  future = [],
  editing = null,
  gesture = null,
  presenting = false,
  menuTrigger = null,
  popover = null,
  tool = "select",
  lastLine = "line",
  drawing = null,
  fitLevel = 0,
  snapshot = null,
  viewActive = false,
  readData = null,
  callQueue = Promise.resolve(),
  videoOpen = false,
  videoTimeline = null,
  videoFrame = 0,
  videoJob = null,
  videoPollTimer = null,
  videoPollInFlight = false,
  videoDeckGeneration = 0,
  videoAnimation = null,
  videoPlaybackStart = null,
  videoStarting = false,
  videoStatusError = "",
  videoActionError = "";
const toastRegions = { info: $("toast-info"), persistent: $("toast-alert") },
  toastNodes = new Map();
function toastNode(toast) {
  const node = document.createElement("div");
  node.className = "toast";
  node.tabIndex = 0;
  node.dataset.kind = toast.kind;
  const text = document.createElement("span");
  text.className = "toast-text";
  text.textContent = toast.text;
  node.append(text);
  if (toast.action) {
    const action = document.createElement("button");
    action.type = "button";
    action.className = "toast-action";
    action.textContent = toast.action.label;
    action.onclick = () => {
      toasts.dismiss(toast.id);
      toast.action.run();
    };
    node.append(action);
  }
  const close = document.createElement("button");
  close.type = "button";
  close.className = "toast-close";
  close.setAttribute("aria-label", t("common.close"));
  close.textContent = "×";
  close.onclick = () => toasts.dismiss(toast.id);
  node.append(close);
  node.addEventListener("mouseenter", () => toasts.pause(toast.id));
  node.addEventListener("mouseleave", () => {
    if (!node.contains(document.activeElement)) toasts.resume(toast.id);
  });
  node.addEventListener("focusin", () => toasts.pause(toast.id));
  node.addEventListener("focusout", (ev) => {
    if (!node.contains(ev.relatedTarget) && !node.matches(":hover"))
      toasts.resume(toast.id);
  });
  node.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape") return;
    ev.preventDefault();
    ev.stopPropagation();
    toasts.dismiss(toast.id);
    if (!$("workspace").hidden) $("canvas").focus({ preventScroll: true });
  });
  return node;
}
function renderToasts(list) {
  const live = new Set(list.map((t) => t.id));
  for (const [id, node] of toastNodes)
    if (!live.has(id)) {
      node.remove();
      toastNodes.delete(id);
    }
  // list is newest first; flex order puts the newest on top.
  list.forEach((t, i) => {
    let node = toastNodes.get(t.id);
    if (!node) {
      node = toastNode(t);
      toastNodes.set(t.id, node);
      toastRegions[t.kind].append(node);
    }
    node.style.order = String(i);
  });
}
const toasts = createToasts({ onChange: renderToasts });
// Every message is a floating toast: info clears itself, errors stay until closed.
function say(text, error = false) {
  toasts.dismissKey("compare");
  if (!text) return toasts.clearInfo();
  toasts.add({ text, kind: error ? "persistent" : "info" });
}
const compareAction = () => ({
  label: t("toast.compare"),
  run: () => guarded(reload),
});
function setShare(text, kind) {
  shareText = text;
  shareKind = kind;
  const node = $("share-status");
  node.textContent = text;
  node.dataset.kind = kind;
  if (kind === "failed")
    toasts.add({
      text: t("share.failed"),
      kind: "persistent",
      key: "share",
    });
  else toasts.dismissKey("share");
  renderSave();
}
let fitSig = "",
  fitQueued = false;
function renderSave() {
  const info = saveStatus({
    connected: !!toolName,
    deck,
    saveState,
    shareText,
    locale,
  });
  const save = $("save-button");
  save.dataset.kind = deck ? saveState : "none";
  save.dataset.icon = info.icon;
  save.dataset.share = shareKind === "failed" ? "failed" : "";
  $("save-label").textContent = info.label;
  $("save-count").textContent = info.count;
  save.title = info.title;
  save.setAttribute(
    "aria-label",
    info.ariaLabel ?? (info.label || t("save.save")),
  );
  // The save button changes width with its words: fit the toolbar again when they change.
  const sig = `${info.label}|${info.count}|${deck ? 1 : 0}`;
  if (sig !== fitSig) {
    fitSig = sig;
    scheduleFit();
  }
}
// ----- The toolbar fits its row: what does not fit leaves, 더보기 lists it (toolbar-fit.mjs) -----
function applyFit(level) {
  fitLevel = level;
  const bar = $("toolbar");
  bar.dataset.fit = String(level);
  for (const el of bar.querySelectorAll("[data-hide-at]"))
    el.classList.toggle("fit-hide", level >= Number(el.dataset.hideAt));
  for (const el of bar.querySelectorAll("[data-show-at]"))
    el.classList.toggle("fit-hide", level < Number(el.dataset.showAt));
}
function toolbarOverflows() {
  const bar = $("toolbar"),
    box = bar.getBoundingClientRect(),
    limit = box.right - parseFloat(getComputedStyle(bar).paddingRight);
  let right = 0;
  for (const el of bar.children) {
    const r = el.getBoundingClientRect();
    if (r.width > 0) right = Math.max(right, r.right);
  }
  return right > limit + 0.5;
}
function fitToolbar() {
  fitQueued = false;
  if ($("workspace").hidden || $("toolbar").hidden || !$("toolbar").clientWidth)
    return;
  const level = chooseLevel((l) => {
    applyFit(l);
    return toolbarOverflows();
  }, FIT_MAX);
  applyFit(level);
  // A menu or popover opened from something that just left the row would point at nothing.
  if (menuTrigger?.closest(".fit-hide") || popover?.anchor.closest(".fit-hide"))
    closeMenu();
}
function scheduleFit() {
  if (fitQueued) return;
  fitQueued = true;
  // A timer, not a frame callback: a page in the background still gets it.
  setTimeout(fitToolbar, 0);
}
new ResizeObserver(fitToolbar).observe($("toolbar"));
document.fonts?.ready.then(scheduleFit);
// ----- Tool mode -----
function renderTools() {
  const drawingTool = isDrawingTool(tool),
    kind = toolKind(tool),
    main = document.querySelector("[data-line-main]"),
    lt = lineType(lastLine);
  if (main.dataset.tool !== lt.id || main.dataset.locale !== locale) {
    main.dataset.tool = lt.id;
    main.dataset.locale = locale;
    main.innerHTML = icon(lt.icon);
    main.setAttribute("aria-label", t(lt.copy));
    main.title = t(lt.copy);
  }
  for (const b of document.querySelectorAll("#toolbar [data-tool]"))
    b.setAttribute("aria-pressed", String(b.dataset.tool === tool));
  for (const b of document.querySelectorAll("#toolbar [data-tool-group]"))
    b.setAttribute("aria-pressed", String(b.dataset.toolGroup === kind));
  $("canvas").classList.toggle("tool-active", drawingTool);
  const hint = $("tool-hint"),
    text = drawingTool ? hintText(tool, locale) : "";
  hint.hidden = !drawingTool;
  if (hint.textContent !== text) hint.textContent = text;
}
function setTool(next, { focus = false } = {}) {
  cancelDraw();
  if (next !== tool) {
    tool = next;
    if (next === "line" || next === "arrow") lastLine = next;
  }
  renderTools();
  if (focus && isDrawingTool(next)) $("canvas").focus({ preventScroll: true });
}
const svgNS = "http://www.w3.org/2000/svg";
let rubber = null;
function cancelDraw() {
  if (!drawing) return;
  try {
    $("canvas").releasePointerCapture(drawing.pointerId);
  } catch {}
  drawing = null;
  rubber?.remove();
  rubber = null;
  liveApply.idle();
}
function updateRubber() {
  if (!drawing || !deck) return;
  if (!rubber) {
    rubber = document.createElementNS(svgNS, "svg");
    rubber.setAttribute("class", "rubber");
    rubber.setAttribute("aria-hidden", "true");
    rubber.setAttribute("viewBox", `0 0 ${deck.canvas.width} ${deck.canvas.height}`);
    rubber.setAttribute("preserveAspectRatio", "none");
    $("canvas").append(rubber);
  }
  const g = drawing.geometry();
  rubber.replaceChildren();
  let shape;
  if (toolKind(drawing.tool) === "line") {
    const [a, b] = endpointsOf({ ...g, bounds: g.bounds });
    shape = document.createElementNS(svgNS, "line");
    shape.setAttribute("x1", a.x);
    shape.setAttribute("y1", a.y);
    shape.setAttribute("x2", b.x);
    shape.setAttribute("y2", b.y);
  } else {
    shape = document.createElementNS(svgNS, "rect");
    for (const [k, v] of [["x", g.bounds.x], ["y", g.bounds.y], ["width", g.bounds.w], ["height", g.bounds.h]])
      shape.setAttribute(k, v);
  }
  rubber.append(shape);
}
function startDraw(ev, canvas) {
  const rect = canvas.getBoundingClientRect(),
    client = { x: ev.clientX, y: ev.clientY },
    p = toSlide(client, rect, deck.canvas);
  drawing = {
    tool,
    pointerId: ev.pointerId,
    rect,
    start: client,
    p0: p,
    p1: p,
    dragged: false,
    geometry() {
      return this.dragged
        ? dragBounds(this.tool, this.p0, this.p1, deck.canvas)
        : clickBounds(this.tool, this.p0, deck.canvas);
    },
  };
  canvas.setPointerCapture(ev.pointerId);
  canvas.focus({ preventScroll: true });
  ev.preventDefault();
}
function moveDraw(ev) {
  if (ev.pointerId !== drawing.pointerId) return;
  // The button was let go where this frame could not see it (outside the App): end, create nothing.
  if (ev.buttons === 0) return cancelDraw();
  const client = { x: ev.clientX, y: ev.clientY };
  drawing.p1 = toSlide(client, drawing.rect, deck.canvas);
  if (!drawing.dragged && !isClick(drawing.start, client)) drawing.dragged = true;
  if (drawing.dragged) updateRubber();
}
function finishDraw(ev) {
  if (!drawing || ev.pointerId !== drawing.pointerId) return;
  const d = drawing;
  if (d.dragged)
    d.p1 = toSlide({ x: ev.clientX, y: ev.clientY }, d.rect, deck.canvas);
  const geo = d.geometry();
  cancelDraw();
  createDrawn(d.tool, geo);
}
function createDrawn(which, geo) {
  if (busy || transportBusy || !deck) return;
  const id = uid("e");
  mutate(() => {
    const zOrder = Math.max(0, ...current().elements.map((e) => e.zOrder)) + 1;
    current().elements.push(
      drawnElement({ tool: which, ...geo, id, zOrder, locale }),
    );
    selection = id;
  });
  setTool("select");
  if (toolKind(which) === "text") beginEdit(element());
}
// A line or arrow is thin: give it an invisible, wider target in the editor canvas only.
function addLineHits() {
  for (const g of $("canvas").querySelectorAll(
    'g[data-type="line"],g[data-type="connector"]',
  )) {
    const path = g.querySelector("path");
    if (!path) continue;
    const hit = path.cloneNode(false);
    hit.setAttribute("class", "line-hit");
    hit.setAttribute("fill", "none");
    hit.setAttribute("stroke", "transparent");
    hit.setAttribute("stroke-width", "14");
    hit.setAttribute("pointer-events", "stroke");
    g.append(hit);
  }
}
function setFormatOpen(open, focusToggle = false) {
  formatOpen = !!open && !!deck;
  $("format").hidden = !formatOpen;
  $("workspace").dataset.format = formatOpen ? "open" : "closed";
  $("format-toggle").setAttribute("aria-pressed", String(formatOpen));
  if (focusToggle) $("format-toggle").focus();
}
const nextViewVersion = viewVersions(createViewSession());
let latestView = null,
  lastSharedText = "";
const sharing = layoutContextQueue({
  send: async (value) => {
    const result = await app.updateModelContext(value);
    if (result?.isError || result?.success === false)
      throw appError("HOST_REFUSED", "The host rejected the screen-share request");
    lastSharedText = sharedContentText(value.content);
    if ($("agent-dialog").open) $("agent-text").textContent = lastSharedText;
  },
  status: (state, error) => {
    setShare(t(`share.${state}`), state);
    if (error) $("share-status").title = errorMessage(error);
  },
});
const current = () => deck?.slides[selected];
const element = () => current()?.elements.find((e) => e.id === selection);
const uid = (prefix) => prefix + crypto.randomUUID().replaceAll("-", "");
function chunks(bytes) {
  let b = "";
  for (const n of bytes) b += String.fromCharCode(n);
  return (
    btoa(b)
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "")
      .match(/.{1,4096}/g) ?? []
  );
}
function bytesOf(parts) {
  const b = atob(parts.join("").replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}
const encode = (v) => new TextEncoder().encode(JSON.stringify(v));
const digest = async (b) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
// Background reads that must not lock the editor or show as "working": the shared view, the video
// status poll, and the template list a host language change reloads.
const QUIET_ACTIONS = ["publish_view", "video_status", "templates"];
let transportBusy = false,
  waitingState;
const calls = serialCalls({
  send: (params) => app.callServerTool(params),
  active: (value, params) => {
    if (QUIET_ACTIONS.includes(params?.arguments?.actionId)) return;
    transportBusy = value;
    if (!value && waitingState !== undefined) {
      saveState = waitingState;
      waitingState = undefined;
    }
    sync();
  },
  pending: (reason, params) => {
    if (QUIET_ACTIONS.includes(params?.arguments?.actionId)) return;
    waitingState ??= saveState;
    saveState = "pending";
    say(t(reason === "unknown" ? "status.pendingUnknown" : "status.pendingWaiting"));
    sync();
  },
  external: (result) => {
    if (externalChange(result, viewActive, baseDeck))
      liveApply.notify(result.structuredContent.state);
  },
});
const liveApply = createApplyGate({
  isIdle: () =>
    !busy && !transportBusy && !editing && !gesture && !drawing && !presenting,
  apply: applyRemote,
  failed: () => {
    toasts.add({
      text: t("remote.failed"),
      kind: "persistent",
      key: "compare",
      action: compareAction(),
    });
  },
});
async function applyRemote(notice) {
  if (
    !viewActive ||
    !deck ||
    notice.deckId !== deck.id ||
    notice.revision <= baseDeck.revision
  )
    return;
  const deckId = deck.id;
  busy = true;
  sync();
  try {
    const loaded = await readPages("load", { deckId });
    const remote = validateDeck(
      JSON.parse(new TextDecoder().decode(loaded.bytes)),
    );
    if (remote.revision <= baseDeck.revision) return;
    const previous = clone(deck),
      original = baseDeck,
      slideId = current().id;
    const wasDirty = dirty;
    const merged = wasDirty
      ? mergeDecks(original, deck, remote)
      : {
          deck: remote,
          conflicts: [],
          changedSlides: changedSlides(original, remote),
        };
    const next = validateDeck(merged.deck);
    let nextAssets = assets;
    if (JSON.stringify(next.assets) !== JSON.stringify(deck.assets)) {
      nextAssets = {};
      for (const a of next.assets) {
        const old = deck.assets.find((x) => x.id === a.id && x.hash === a.hash);
        if (old && assets[a.id]) nextAssets[a.id] = assets[a.id];
        else {
          const image = await readPages("read_asset", {
            deckId,
            assetId: a.id,
          });
          nextAssets[a.id] =
            `data:${a.mime};base64,` +
            chunks(image.bytes)
              .join("")
              .replaceAll("-", "+")
              .replaceAll("_", "/");
        }
      }
    }
    // Commit only after all reads and validation succeeded.
    if (videoOpen) pauseVideoPreview();
    setTool("select");
    past.push(previous);
    if (past.length > 100) past.shift();
    future = [];
    deck = next;
    baseDeck = clone(remote);
    version = loaded.version;
    assets = nextAssets;
    const index = deck.slides.findIndex((s) => s.id === slideId);
    selected = index >= 0 ? index : Math.min(selected, deck.slides.length - 1);
    if (!current().elements.some((e) => e.id === selection)) selection = null;
    dirty = !sameContent(deck, remote);
    saveState = dirty ? "dirty" : "saved";
    localRevision++;
    draw();
    const message = ["changed", "added", "removed"]
      .flatMap((kind) => {
        const slides = merged.changedSlides.filter((s) => s.kind === kind);
        if (!slides.length) return [];
        const shown = slides.slice(0, 3).map((s) => s.index);
        return [
          t(`remote.${kind}`, {
            n: slides.length,
            list: shown.join(t("remote.listJoin")),
            more:
              slides.length > 3
                ? t("remote.more", { n: slides.length - 3 })
                : "",
          }),
        ];
      })
      .join(" ");
    const conflictNote = merged.conflicts.length
      ? (() => {
          const timing = timingConflictLabels(merged.conflicts, next, locale),
            otherCount = merged.conflicts.filter(
              (conflict) => !["durationMs", "motion"].includes(conflict.field),
            ).length;
          if (!timing.length)
            return t("remote.keptMine", { n: merged.conflicts.length });
          return (
            t("remote.timingConflict", { items: timing.join(", ") }) +
            (otherCount ? t("remote.otherKept", { n: otherCount }) : "")
          );
        })()
      : wasDirty
        ? t("remote.merged")
        : "";
    const notice = t("remote.notice", {
      message: message || t("remote.fallback"),
    }) + conflictNote;
    if (merged.conflicts.length)
      toasts.add({
        text: notice,
        kind: "persistent",
        key: "compare",
        action: compareAction(),
      });
    else say(notice);
    pulseChanges(
      previous.slides.find((s) => s.id === current().id),
      current(),
    );
  } finally {
    busy = false;
    sync();
  }
}
function pulseChanges(before, after) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const old = new Map((before?.elements ?? []).map((e) => [e.id, e]));
  const changed = after.elements.filter((e) => !sameContent(e, old.get(e.id)));
  const svg = $("canvas").querySelector("svg");
  if (!svg || !changed.length) return;
  const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
  g.classList.add("agent-pulse");
  g.setAttribute("pointer-events", "none");
  for (const e of changed) {
    const r = document.createElementNS(g.namespaceURI, "rect");
    for (const k of ["x", "y", "width", "height"])
      r.setAttribute(k, e.bounds[{ width: "w", height: "h" }[k] ?? k]);
    r.setAttribute("fill", "none");
    r.setAttribute("stroke", "#16806a");
    r.setAttribute("stroke-width", "3");
    r.setAttribute("vector-effect", "non-scaling-stroke");
    if (e.rotation)
      r.setAttribute(
        "transform",
        `rotate(${e.rotation} ${e.bounds.x + e.bounds.w / 2} ${e.bounds.y + e.bounds.h / 2})`,
      );
    g.append(r);
  }
  svg.append(g);
  setTimeout(() => g.remove(), 1500);
}
async function run(actionId, input = {}) {
  if (!toolName) throw appError("CONNECT_WAIT", "Waiting for the CrewX connection.");
  return calls.call({ name: toolName, arguments: { actionId, input } });
}
const activeVideoStates = new Set(["queued", "running", "canceling"]);
function isVideoJobActive() {
  return activeVideoStates.has(videoJob?.state);
}
function drawVideoFrame() {
  if (!videoOpen || !deck) return;
  videoTimeline = createVideoTimeline(deck.slides);
  videoFrame = Math.max(0, Math.min(videoTimeline.framesTotal, videoFrame));
  const position = videoFrameAt(videoTimeline, videoFrame),
    slide = deck.slides[position.slideIndex];
  $("video-preview").innerHTML = renderSVG(deck, slide, assets, {
    tMs: position.localTimeMs,
    viewport: { width: 1280, height: 720 },
  });
  $("video-preview").setAttribute(
    "aria-label",
    t("video.previewSlide", { n: position.slideIndex + 1, name: slide.name }),
  );
  const slider = $("video-scrubber");
  slider.max = String(Math.max(1, videoTimeline.framesTotal));
  slider.value = String(position.frameIndex);
  slider.setAttribute(
    "aria-valuetext",
    t("video.valueText", {
      time: formatVideoTime(position.elapsedMs),
      total: formatVideoTime(videoTimeline.totalMs),
      n: position.slideIndex + 1,
    }),
  );
  $("video-time").textContent = `${formatVideoTime(position.elapsedMs)} / ${formatVideoTime(videoTimeline.totalMs)}`;
  $("video-slide-position").textContent = t("video.slidePosition", {
    n: position.slideIndex + 1,
    total: deck.slides.length,
  });
  $("video-slide-heading").textContent = t("video.slideHeading", {
    n: position.slideIndex + 1,
    name: slide.name,
  });
  $("video-total-duration").textContent = t("video.total", {
    time: formatVideoTime(videoTimeline.totalMs),
  });
  const durationInput = $("video-duration"),
    motionSelect = $("video-motion");
  if (document.activeElement !== durationInput)
    durationInput.value = String((slide.durationMs ?? 3000) / 1000);
  if (document.activeElement !== motionSelect)
    motionSelect.value = slide.motion ?? "none";
  $("video-ticks").innerHTML = videoTimeline.items
    .slice(0, -1)
    .map(
      (item, index) =>
        `<span title="${escape(t("video.boundary", { a: index + 1, b: index + 2 }))}" style="left:${(item.endFrame / videoTimeline.framesTotal) * 100}%"></span>`,
    )
    .join("");
  const overLimit = deck.slides.length > 20 || videoTimeline.totalMs > 60000;
  $("video-limit-note").hidden = !overLimit;
  $("video-limit-note").textContent = overLimit ? t("video.limit") : "";
}
function updateVideoJobCard() {
  const view = videoJobView(videoJob, version, dirty, locale);
  $("video-job-status").textContent = view.message;
  $("video-progress-row").hidden = !view.active;
  $("video-progress").value = view.progress;
  $("video-cancel").hidden = !["queued", "running", "canceling"].includes(view.state);
  $("video-cancel").textContent = t(
    view.state === "canceling" ? "video.canceling" : "common.cancel",
  );
  $("video-result").hidden = !view.done;
  $("video-export").textContent = t(
    view.retryable && view.state !== "none"
      ? "video.exportAgain"
      : "video.export",
  );
  $("video-unavailable").hidden = !videoStatusError && !videoActionError;
  $("video-unavailable").textContent = videoStatusError || videoActionError;
  if (view.done) {
    $("video-result-file").textContent = view.filename;
    $("video-result-spec").textContent = t("video.spec", {
      time: formatVideoTime(videoJob.totalMs),
      size: videoJob.size
        ? `${(videoJob.size / (1024 * 1024)).toFixed(1)} MB · `
        : "",
      width: videoJob.width ?? 1280,
      height: videoJob.height ?? 720,
      fps: videoJob.fps ?? 30,
    });
    $("video-result-revision").textContent = t("video.revision", {
      n: videoJob.revision,
    });
    $("video-result-stale").dataset.stale = String(view.stale);
    $("video-result-stale").textContent = view.stale
      ? t(dirty ? "video.staleDirty" : "video.staleChanged")
      : t("video.current");
  }
  syncVideoControls();
}
function updateVideoPanel() {
  if (!videoOpen || !deck) return;
  drawVideoFrame();
  updateVideoJobCard();
}
function syncVideoControls() {
  const locked = busy || transportBusy,
    has = !!deck,
    jobView = videoJobView(videoJob, version, dirty, locale);
  $("video-button").setAttribute("aria-pressed", String(videoOpen));
  $("video-button").disabled = locked || !toolName || !has;
  $("video-play").disabled = locked || !has;
  $("video-scrubber").disabled = locked || !has || !videoTimeline;
  $("video-duration").disabled = locked || !has;
  $("video-motion").disabled = locked || !has;
  $("video-refresh").disabled = locked || !has || videoPollInFlight;
  $("video-export").disabled =
    locked || !has || videoStarting || jobView.active;
  $("video-cancel").disabled = locked || jobView.state === "canceling";
  $("video-reveal").disabled = locked || !jobView.done;
}
function scheduleVideoStatus(delay = 1000) {
  clearTimeout(videoPollTimer);
  videoPollTimer = null;
  if (!videoOpen || document.hidden || !deck || !isVideoJobActive()) return;
  videoPollTimer = setTimeout(() => {
    videoPollTimer = null;
    void refreshVideoStatus();
  }, delay);
}
function stopVideoStatusPolling() {
  clearTimeout(videoPollTimer);
  videoPollTimer = null;
}
async function refreshVideoStatus({ force = false } = {}) {
  if (!deck || videoPollInFlight) return;
  if (
    !force &&
    (busy || transportBusy || editing || gesture || drawing || document.hidden)
  ) {
    scheduleVideoStatus();
    return;
  }
  const requestDeckId = deck.id,
    requestGeneration = videoDeckGeneration,
    isCurrentRequest = () =>
      deck?.id === requestDeckId && videoDeckGeneration === requestGeneration;
  videoPollInFlight = true;
  syncVideoControls();
  try {
    const result = await run("video_status", { deckId: requestDeckId });
    if (!isCurrentRequest()) return;
    videoJob = result;
    videoStatusError = "";
    updateVideoJobCard();
    scheduleVideoStatus();
  } catch (error) {
    if (!isCurrentRequest()) return;
    videoStatusError = t(
      error?.code === "METHOD_NOT_FOUND" || error?.code === "INPUT_INVALID"
        ? "video.unavailable"
        : "video.statusFailed",
    );
    updateVideoJobCard();
    if (videoOpen && isVideoJobActive()) scheduleVideoStatus(2000);
    else stopVideoStatusPolling();
  } finally {
    if (isCurrentRequest()) {
      videoPollInFlight = false;
      syncVideoControls();
    }
  }
}
function pauseVideoPreview() {
  if (videoAnimation !== null) cancelAnimationFrame(videoAnimation);
  videoAnimation = null;
  videoPlaybackStart = null;
  $("video-play").textContent = t("video.play");
  $("video-play").setAttribute("aria-label", t("video.playAria"));
}
function playVideoPreview() {
  if (!videoOpen || document.hidden || !deck) return;
  if (!videoTimeline) drawVideoFrame();
  if (videoFrame >= videoTimeline.framesTotal) {
    videoFrame = 0;
    drawVideoFrame();
  }
  videoPlaybackStart = { frame: videoFrame, startedAt: performance.now() };
  $("video-play").textContent = t("video.pause");
  $("video-play").setAttribute("aria-label", t("video.pauseAria"));
  const tick = (now) => {
    if (!videoOpen || document.hidden || !videoPlaybackStart) {
      pauseVideoPreview();
      return;
    }
    const target =
      videoPlaybackStart.frame +
      Math.floor(((now - videoPlaybackStart.startedAt) * videoTimeline.fps) / 1000);
    if (target >= videoTimeline.framesTotal) {
      videoFrame = videoTimeline.framesTotal;
      drawVideoFrame();
      pauseVideoPreview();
      return;
    }
    if (target !== videoFrame) {
      videoFrame = target;
      drawVideoFrame();
    }
    videoAnimation = requestAnimationFrame(tick);
  };
  videoAnimation = requestAnimationFrame(tick);
}
function toggleVideoPlayback() {
  if (videoAnimation !== null) pauseVideoPreview();
  else playVideoPreview();
}
function seekVideoFrame(frame) {
  pauseVideoPreview();
  videoFrame = Math.max(0, Math.min(videoTimeline?.framesTotal ?? 0, Number(frame) || 0));
  drawVideoFrame();
}
function setVideoPanel(open, { focus = true } = {}) {
  if (!deck || open === videoOpen) return;
  closeMenu();
  if (open) {
    finishEdit();
    setFormatOpen(false);
    videoOpen = true;
    videoTimeline = createVideoTimeline(deck.slides);
    videoFrame = videoFrameForSlide(videoTimeline, selected).frameIndex;
    document.querySelector(".editor").hidden = true;
    $("video-panel").hidden = false;
    updateVideoPanel();
    void refreshVideoStatus({ force: true });
    scheduleVideoStatus();
    return;
  }
  pauseVideoPreview();
  stopVideoStatusPolling();
  videoOpen = false;
  $("video-panel").hidden = true;
  document.querySelector(".editor").hidden = false;
  $("video-button").setAttribute("aria-pressed", "false");
  draw();
  if (focus) $("video-button").focus();
}
function videoCallMessage(error) {
  if (/^(VIDEO_|FFMPEG_)/u.test(error?.code ?? ""))
    return videoErrorMessage(error.code, locale);
  if (["METHOD_NOT_FOUND", "INPUT_INVALID"].includes(error?.code))
    return t("video.unavailable");
  return t("video.callFailed");
}
function isVideoExportError(error) {
  return (
    /^(VIDEO_|FFMPEG_)/u.test(error?.code ?? "") ||
    [
      "ASSET_NOT_FOUND",
      "ASSET_CHANGED",
      "TIMING_INVALID",
      "METHOD_NOT_FOUND",
      "INPUT_INVALID",
    ].includes(error?.code)
  );
}
async function startVideoExport() {
  if (!deck || !version) return;
  videoActionError = "";
  videoStatusError = "";
  videoStarting = true;
  updateVideoJobCard();
  let failedStage = "save";
  try {
    videoJob = await exportWithSavedVersion({
      deckId: deck.id,
      dirty,
      save: async () => {
        failedStage = "save";
        await flush();
      },
      currentVersion: () => version,
      start: ({ deckId, expectedVersion }) => {
        failedStage = "export";
        return run("export_video", { deckId, expectedVersion });
      },
    });
    updateVideoJobCard();
    if (isVideoJobActive()) scheduleVideoStatus();
    else stopVideoStatusPolling();
  } catch (error) {
    if (failedStage !== "export" || !isVideoExportError(error)) throw error;
    videoActionError = videoCallMessage(error);
    updateVideoJobCard();
    say(videoActionError, true);
  } finally {
    videoStarting = false;
    updateVideoJobCard();
  }
}
function requestVideoExport() {
  if (!deck || busy || transportBusy || isVideoJobActive()) return;
  if (!dirty) return guarded(startVideoExport);
  result(
    t("video.unsavedTitle"),
    t("video.unsavedMessage"),
    "",
    [
      {
        label: t("video.saveAndExport"),
        run: async () => {
          $("result-dialog").close();
          await startVideoExport();
        },
      },
      {
        label: t("video.keepEditing"),
        run: async () => $("result-dialog").close(),
      },
    ],
  );
}
async function cancelVideoExport() {
  if (!deck || !videoJob?.exportId || !isVideoJobActive()) return;
  const requestDeckId = deck.id,
    requestGeneration = videoDeckGeneration,
    exportId = videoJob.exportId,
    isCurrentRequest = () =>
      deck?.id === requestDeckId && videoDeckGeneration === requestGeneration;
  videoActionError = "";
  try {
    const result = await run("cancel_video", { deckId: requestDeckId, exportId });
    if (!isCurrentRequest()) return;
    videoJob = result;
    updateVideoJobCard();
    scheduleVideoStatus();
  } catch (error) {
    if (!isCurrentRequest()) return;
    videoActionError = videoCallMessage(error);
    updateVideoJobCard();
    say(videoActionError, true);
  }
}
async function revealVideoExport() {
  if (!deck || !videoJob?.exportId || videoJob.state !== "done") return;
  videoActionError = "";
  try {
    const result = await run("reveal_video", {
      deckId: deck.id,
      exportId: videoJob.exportId,
    });
    videoRevealKey =
      result.fileManager === "Explorer"
        ? "video.revealExplorer"
        : "video.revealFinder";
    $("video-reveal").textContent = t(videoRevealKey);
    updateVideoJobCard();
    say(
      t("video.revealed", {
        manager: result.fileManager || t("video.fileManager"),
      }),
    );
  } catch {
    videoActionError = t("video.revealFailed");
    updateVideoJobCard();
    say(videoActionError, true);
  }
}
function updateActiveVideoTiming(field, rawValue) {
  if (!deck || !videoOpen) return;
  const timeline = videoTimeline ?? createVideoTimeline(deck.slides),
    position = videoFrameAt(timeline, videoFrame),
    slide = deck.slides[position.slideIndex];
  let value;
  if (field === "durationMs") {
    const seconds = Number(rawValue);
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 30) {
      $("video-duration").setAttribute("aria-invalid", "true");
      $("video-timing-error").hidden = false;
      $("video-timing-error").textContent = t("video.timingError");
      return;
    }
    $("video-duration").removeAttribute("aria-invalid");
    $("video-timing-error").hidden = true;
    $("video-timing-error").textContent = "";
    value = seconds * 1000;
    if ((slide.durationMs ?? 3000) === value) return;
  } else {
    value = String(rawValue);
    if (!VIDEO_MOTIONS.includes(value)) {
      $("video-motion").value = slide.motion ?? "none";
      return;
    }
    if ((slide.motion ?? "none") === value) return;
  }
  pauseVideoPreview();
  mutate(() => {
    const target = deck.slides[position.slideIndex];
    if (field === "durationMs") {
      if (value === 3000) delete target.durationMs;
      else target.durationMs = value;
    } else if (value === "none") delete target.motion;
    else target.motion = value;
    videoTimeline = createVideoTimeline(deck.slides);
    const item = videoTimeline.items[position.slideIndex];
    videoFrame = Math.min(item.endFrame - 1, item.startFrame + position.localFrame);
  });
}
let publishedView = { state: "pending", snapshotVersion: null };
const viewPublisher = viewSync({
  publish: async (value) => {
    const parts = chunks(encode(value));
    if (parts.length > 86)
      throw appError(
        "SHARE_LIMIT",
        "The current slide exceeds the temporary screen-share limit. The text is still available.",
      );
    for (let index = 0; index < parts.length; index += 8) {
      const r = await run("publish_view", {
        snapshotVersion: value.metadata.snapshotVersion,
        index,
        total: parts.length,
        chunks: parts.slice(index, index + 8),
      });
      if (index + 8 >= parts.length && !r.ready)
        throw appError(
          "PUBLISH_INCOMPLETE",
          "Publishing the current screen did not finish.",
        );
    }
  },
  status: (state) => {
    publishedView = state;
    if (latestView) shareCurrentText(latestView);
    updateSnapshot();
  },
});
function shareCurrentText(view, immediate = false) {
  sharing.enqueue(
    { content: sharedViewContent(view, publishedView) },
    { immediate },
  );
}

function publishCurrentView(view, immediate = false, force = false) {
  const m = view.metadata;
  const metadata = Object.fromEntries(
    [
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
    ].map((k) => [k, m[k]]),
  );
  const slide = m.currentSlide ? current() : null;
  const one = slide
    ? {
        ...deck,
        slides: [slide],
        assets: deck.assets.filter((a) =>
          slide.elements.some((e) => e.assetId === a.id),
        ),
      }
    : null;
  viewPublisher.enqueue({ metadata, deck: one }, { immediate, force });
}
async function readPages(action, input) {
  let offset = 0,
    parts = [],
    first;
  for (let count = 0; count < 150; count++) {
    const r = await run(action, {
      ...input,
      ...(offset
        ? {
            offset,
            ...(first.version ? { version: first.version } : {}),
            ...(first.readKey ? { readKey: first.readKey } : {}),
          }
        : {}),
    });
    first ??= r;
    parts.push(bytesOf(r.chunks));
    if (!r.hasMore) {
      const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) {
        bytes.set(p, at);
        at += p.length;
      }
      return { ...first, bytes };
    }
    if (r.nextOffset <= offset) throw appError("PAGE_ERROR", "Invalid page response");
    offset = r.nextOffset;
  }
  throw appError("TOO_BIG", "The deck is too large.");
}
async function upload(bytes, purpose, extra = {}) {
  const { uploadId } = await run("upload_begin", {
    purpose,
    bytes: bytes.length,
    hash: await digest(bytes),
    ...extra,
  });
  try {
    const c = chunks(bytes);
    for (let i = 0; i < c.length; i += 8)
      await run("upload_chunk", {
        uploadId,
        index: i,
        chunks: c.slice(i, i + 8),
      });
    return await run("upload_commit", { uploadId });
  } catch (e) {
    if (e.code !== "ACTION_PENDING")
      await run("upload_cancel", { uploadId }).catch(() => {});
    throw e;
  }
}
async function guarded(fn) {
  if (busy || transportBusy) return;
  finishEdit();
  busy = true;
  sync();
  try {
    await fn();
  } catch (e) {
    if (e.code === "DOCUMENT_CHANGED" || e.code === "REVISION_CHANGED") {
      saveState = "conflict";
      say(t("status.reload"), true);
    } else if (e.code === "ACTION_PENDING") {
      saveState = "pending";
      say(t("status.stillWorking"));
    } else if (e.code === "ACTION_CANCELLED") {
      say(t("status.cancelled"));
    } else {
      say(errorMessage(e), true);
      if (saveState === "saving") saveState = "failed";
    }
  } finally {
    busy = false;
    sync();
  }
}
async function flush() {
  finishEdit();
  if (!deck || !dirty) return;
  saveState = "saving";
  sync();
  const result = await upload(encode(deck), "save", {
    deckId: deck.id,
    expectedVersion: version,
  });
  const loaded = await readPages("load", {
    deckId: deck.id,
    version: result.version,
  });
  deck = validateDeck(JSON.parse(new TextDecoder().decode(loaded.bytes)));
  baseDeck = clone(deck);
  version = loaded.version;
  dirty = false;
  saveState = "saved";
  draw();
}
async function loadDeck(deckId, slideIndex = selected) {
  videoDeckGeneration++;
  videoPollInFlight = false;
  pauseVideoPreview();
  stopVideoStatusPolling();
  videoOpen = false;
  videoTimeline = null;
  videoJob = null;
  videoStatusError = "";
  videoActionError = "";
  $("video-duration").removeAttribute("aria-invalid");
  $("video-timing-error").hidden = true;
  $("video-timing-error").textContent = "";
  $("video-panel").hidden = true;
  document.querySelector(".editor").hidden = false;
  const loaded = await readPages("load", { deckId });
  const next = validateDeck(JSON.parse(new TextDecoder().decode(loaded.bytes)));
  const nextAssets = {};
  for (const a of next.assets) {
    const image = await readPages("read_asset", { deckId, assetId: a.id });
    nextAssets[a.id] =
      `data:${a.mime};base64,` +
      chunks(image.bytes).join("").replaceAll("-", "+").replaceAll("_", "/");
  }
  setTool("select");
  deck = next;
  baseDeck = clone(next);
  version = loaded.version;
  assets = nextAssets;
  selected = Math.min(slideIndex, deck.slides.length - 1);
  selection = null;
  dirty = false;
  saveState = "saved";
  past = [];
  future = [];
  snapshot = null;
  localRevision = 0;
  viewActive = true;
  $("home").hidden = true;
  $("workspace").hidden = false;
  setFormatOpen(false);
  say("");
  draw();
  void refreshVideoStatus({ force: true });
}
function changed(before) {
  past.push(before);
  if (past.length > 100) past.shift();
  future = [];
  dirty = true;
  saveState = "dirty";
  localRevision++;
  draw();
}
function mutate(fn) {
  if (busy || transportBusy || !deck) return;
  finishEdit();
  const before = clone(deck);
  fn();
  changed(before);
}
function history(redo) {
  if (busy || transportBusy) return;
  finishEdit();
  const src = redo ? future : past,
    dst = redo ? past : future;
  if (!src.length) return;
  dst.push(clone(deck));
  deck = src.pop();
  // Undo restores visible content, while committed revision/CAS remain the latest loaded save.
  deck.revision = baseDeck.revision;
  for (const s of deck.slides) s.revision = baseDeck.slides.find(x => x.id === s.id)?.revision ?? s.revision;
  selected = Math.min(selected, deck.slides.length - 1);
  selection = null;
  dirty = true;
  saveState = "dirty";
  localRevision++;
  draw();
}
function sync() {
  liveApply.idle();
  const has = !!deck,
    locked = busy || transportBusy;
  document
    .querySelectorAll(
      "#format input,#format select,#format button:not([data-close-format]),#agent-picker,#snapshot-button,#result-actions button,[data-slide],[data-load]",
    )
    .forEach((b) => (b.disabled = locked));
  $("refresh-list").disabled = locked || !toolName;
  $("import-home").disabled = locked || !toolName;
  // The window frame shows the open deck's name; the home screen keeps the App name alone.
  const title = windowTitle(deck, viewActive);
  if (title !== shownTitle) document.title = shownTitle = title;
  $("status").textContent = toolName ? "" : t("home.connecting");
  document
    .querySelectorAll("#toolbar button,[data-create]")
    .forEach(
      (b) =>
        (b.disabled =
          locked || !toolName || (!deck && !b.hasAttribute("data-create"))),
    );
  // Specific rules come after the generic toolbar rule so they win.
  $("home-button").disabled = locked || !toolName;
  $("save-button").disabled = locked || !has || !dirty;
  $("present-button").disabled = locked || !has;
  $("export-button").disabled = locked || !has;
  $("format-toggle").disabled = !has;
  document
    .querySelectorAll("[data-command=undo]")
    .forEach((b) => (b.disabled = locked || !past.length));
  document
    .querySelectorAll("[data-command=redo]")
    .forEach((b) => (b.disabled = locked || !future.length));
  document
    .querySelectorAll(
      "#format input,#format select,#format button:not([data-close-format])",
    )
    .forEach((b) => (b.disabled = busy));
  renderTools();
  renderSave();
  context();
  updateSnapshot();
  syncVideoControls();
}
function currentView() {
  const state = {
    deck: viewActive ? deck : null,
    active: viewActive,
    slideIndex: selected,
    selectedIds: selection ? [selection] : [],
    committedVersion: version,
    localRevision,
    dirty,
    saveState,
    editing: !!editing,
    gesturing: !!gesture?.moved,
    presenting,
  };
  // Only the displayed slide participates; changing another saved deck is not current view.
  const fingerprint = {
    ...state,
    deck: state.deck
      ? {
          id: deck.id,
          revision: deck.revision,
          canvas: deck.canvas,
          assets: deck.assets,
          slides: [current()],
        }
      : null,
  };
  const versions = nextViewVersion(fingerprint);
  latestView = buildViewLayout({ ...state, ...versions });
  return latestView;
}
function context(immediate = false) {
  if (!app.getHostCapabilities()?.updateModelContext) {
    if (toolName) {
      try {
        publishCurrentView(currentView(), immediate);
      } catch {}
    }
    setShare(t("share.unsupported"), "unsupported");
    return;
  }
  try {
    const view = currentView();
    if (toolName) publishCurrentView(view, immediate);
    shareCurrentText(view, immediate);
    if ($("agent-dialog").open) refreshRead(view);
  } catch (e) {
    setShare(t("share.failedWith", { reason: errorMessage(e) }), "failed");
    // Clear a stale slide with an explicit unavailable current-view record.
    sharing.enqueue(
      {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              source: "view",
              currentSlide: null,
              unavailable: true,
              reason: e.message,
            }),
          },
        ],
      },
      { immediate: true },
    );
  }
}
function selectionSVG() {
  const e = element();
  if (!e) return "";
  const b = e.bounds,
    canvas = deck.canvas,
    size = (5 * canvas.width) / Math.max(1, $("canvas").clientWidth);
  if (e.type === "line" || e.type === "connector") {
    // A line is dragged by its two ends (the box of a turned line would not match what is drawn).
    const [a, z] = endpointsOf(e);
    return `<g class="selection"><line x1="${a.x}" y1="${a.y}" x2="${z.x}" y2="${z.y}" stroke="#0b57d0" stroke-width="1" vector-effect="non-scaling-stroke" pointer-events="none"/>${[
      ["p0", a],
      ["p1", z],
    ]
      .map(
        ([h, q]) =>
          `<circle data-handle="${h}" cx="${q.x}" cy="${q.y}" r="${size}" fill="white" stroke="#0b57d0" stroke-width="1.5" vector-effect="non-scaling-stroke" style="cursor:move"/>`,
      )
      .join("")}</g>`;
  }
  return `<g class="selection"><rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="none" stroke="#0b57d0" stroke-width="2" vector-effect="non-scaling-stroke"/>${[
    "nw",
    "n",
    "ne",
    "e",
    "se",
    "s",
    "sw",
    "w",
  ]
    .map((h, i) => {
      const x = [
          b.x,
          b.x + b.w / 2,
          b.x + b.w,
          b.x + b.w,
          b.x + b.w,
          b.x + b.w / 2,
          b.x,
          b.x,
        ][i],
        y = [
          b.y,
          b.y,
          b.y,
          b.y + b.h / 2,
          b.y + b.h,
          b.y + b.h,
          b.y + b.h,
          b.y + b.h / 2,
        ][i];
      return `<rect data-handle="${h}" x="${x - size}" y="${y - size}" width="${size * 2}" height="${size * 2}" fill="white" stroke="#0b57d0" vector-effect="non-scaling-stroke" style="cursor:${h}-resize"/>`;
    })
    .join("")}</g>`;
}
function draw() {
  if (!deck) {
    sync();
    return;
  }
  const s = current();
  $("canvas").setAttribute(
    "aria-label",
    t("workspace.canvasNamed", {
      n: selected + 1,
      total: deck.slides.length,
      name: s.name,
    }),
  );
  $("canvas").style.aspectRatio = `${deck.canvas.width}/${deck.canvas.height}`;
  $("canvas").innerHTML = renderSVG(deck, s, assets).replace(
    "</svg>",
    selectionSVG() + "</svg>",
  );
  addLineHits();
  if (editing) $("canvas").append(editing.input);
  const oldList = $("slide-list"),
    scrollTop = oldList?.scrollTop ?? 0,
    scrollLeft = oldList?.scrollLeft ?? 0;
  $("rail").innerHTML =
    `<div id="slide-list" tabindex="0" aria-label="${escape(t("workspace.railScroll"))}">` +
    deck.slides
      .map(
        (s, i) =>
          `<div class="film-item"><span class="film-num" aria-hidden="true">${i + 1}</span><button class="thumb" data-slide="${i}" aria-label="${escape(t("workspace.thumbLabel", { n: i + 1, name: s.name }))}" title="${escape(t("workspace.thumbTitle", { n: i + 1, name: s.name }))}" aria-current="${i === selected}">${renderSVG(deck, s, assets)}</button></div>`,
      )
      .join("") +
    "</div>";
  const list = $("slide-list");
  list.scrollTop = scrollTop;
  list.scrollLeft = scrollLeft;
  if (
    lastDrawnSlide !== current().id + deck.id ||
    lastRailWidth !== list.clientWidth
  ) {
    const button = list
      .querySelector(`[data-slide="${selected}"]`)
      .closest(".film-item");
    if (innerWidth > 760) {
      if (button.offsetTop < list.scrollTop) list.scrollTop = button.offsetTop;
      else if (
        button.offsetTop + button.offsetHeight >
        list.scrollTop + list.clientHeight
      )
        list.scrollTop =
          button.offsetTop + button.offsetHeight - list.clientHeight;
    } else {
      if (button.offsetLeft < list.scrollLeft)
        list.scrollLeft = button.offsetLeft;
      else if (
        button.offsetLeft + button.offsetWidth >
        list.scrollLeft + list.clientWidth
      )
        list.scrollLeft =
          button.offsetLeft + button.offsetWidth - list.clientWidth;
    }
    lastDrawnSlide = current().id + deck.id;
    lastRailWidth = list.clientWidth;
  }
  fitCanvas();
  format();
  if (presenting) drawPresent();
  sync();
  updateVideoPanel();
}
function fitCanvas() {
  if (!deck || $("workspace").hidden) return;
  const canvas = $("canvas"),
    stage = $("stage"),
    css = getComputedStyle(stage);
  const width = Math.max(
    0,
    stage.clientWidth -
      parseFloat(css.paddingLeft) -
      parseFloat(css.paddingRight),
  );
  const height = Math.max(
    0,
    stage.clientHeight -
      parseFloat(css.paddingTop) -
      parseFloat(css.paddingBottom),
  );
  canvas.style.width =
    innerWidth > 760
      ? `${Math.min(width, (height * deck.canvas.width) / deck.canvas.height)}px`
      : "100%";
  if (editing)
    editing.input.style.fontSize = `${(element().style.fontSize * canvas.clientWidth) / deck.canvas.width}px`;
}
new ResizeObserver(fitCanvas).observe($("stage"));
const formatHead = (title) =>
  `<div class="format-head"><h2>${escape(title)}</h2><button type="button" data-close-format aria-label="${escape(t("format.closeAria"))}" title="${escape(t("common.close"))}">×</button></div>`;
function format() {
  const e = element();
  if (!e) {
    $("format").innerHTML =
      formatHead(t("format.heading")) +
      `<p class="muted">${escape(t("format.empty1"))}<br>${escape(t("format.empty2"))}</p>`;
    return;
  }
  const s = { ...textStyle, ...e.style },
    color = (label, key, value) =>
      `<label>${label}<input type="color" data-style="${key}" value="${value === "none" ? "#ffffff" : value}"></label>`,
    number = (label, key, value, min = 0, max = 120) =>
      `<label>${label}<input type="number" data-style="${key}" value="${value}" min="${min}" max="${max}"></label>`;
  let fields = "";
  if (["text", "table"].includes(e.type))
    fields = `<label class="span">${t("format.font")}<select data-style="fontFamily">${["Malgun Gothic", "Apple SD Gothic Neo", "Arial"].map((f) => `<option ${s.fontFamily === f ? "selected" : ""}>${f}</option>`).join("")}</select></label>${number(t("format.fontSize"), "fontSize", s.fontSize, 8)}<button data-bold aria-pressed="${s.fontWeight >= 600}">${t("format.bold")}</button><label>${t("format.align")}<select data-style="align">${["left", "center", "right"]
      .map(
        (v) =>
          `<option value="${v}" ${s.align === v ? "selected" : ""}>${t(`format.${v}`)}</option>`,
      )
      .join("")}</select></label>${color(t("format.textColor"), "color", s.color)}`;
  if (["shape", "table"].includes(e.type))
    fields += color(t("format.fill"), "fill", s.fill ?? "#ffffff");
  if (["shape", "line", "connector", "table"].includes(e.type))
    fields +=
      color(t("format.stroke"), "stroke", s.stroke ?? "#172b4d") +
      number(t("format.strokeWidth"), "strokeWidth", s.strokeWidth ?? 2, 0, 12);
  $("format").innerHTML =
    formatHead(t("format.title", { type: t(`format.type.${e.type}`) })) +
    `<div class="fields">${fields}${e.type === "group" ? `<p class="muted span">${escape(t("format.groupRotation"))}</p>` : `<label>${t("format.rotation")}<input type="number" data-rotation value="${e.rotation}" min="-360" max="360"></label>`}<button data-command="forward">${t("format.forward")}</button><button data-command="backward">${t("format.backward")}</button></div><p class="file-note">${escape(t(e.type === "table" ? "format.tableNote" : "format.textNote"))}</p>`;
}
function finishEdit() {
  if (!editing) return;
  const old = editing;
  editing = null;
  old.input.remove();
  if (JSON.stringify(old.before) !== JSON.stringify(deck)) changed(old.before);
  $("canvas").focus({ preventScroll: true });
  liveApply.idle();
}
function beginEdit(e, row, col) {
  if (busy || transportBusy || !["text", "table"].includes(e.type)) return;
  finishEdit();
  selection = e.id;
  draw();
  let b = { ...e.bounds };
  const cell =
    e.type === "table" && Number.isInteger(row) && Number.isInteger(col);
  if (e.type === "table" && !cell) return;
  if (cell) {
    b.w /= Math.max(...e.rows.map((r) => r.length));
    b.h /= e.rows.length;
    b.x += b.w * col;
    b.y += b.h * row;
  }
  const s = { ...textStyle, ...e.style },
    input = document.createElement("textarea");
  input.className = "inline-editor";
  input.setAttribute(
    "aria-label",
    t(cell ? "workspace.editCell" : "workspace.editText"),
  );
  input.value = cell ? e.rows[row][col] : e.content;
  input.style.cssText = `left:${(b.x / deck.canvas.width) * 100}%;top:${(b.y / deck.canvas.height) * 100}%;width:${(b.w / deck.canvas.width) * 100}%;height:${(b.h / deck.canvas.height) * 100}%;font-size:${(s.fontSize * $("canvas").clientWidth) / deck.canvas.width}px;font-family:${s.fontFamily};font-weight:${s.fontWeight};text-align:${s.align};line-height:${s.lineHeight};color:${s.color}`;
  editing = { before: clone(deck), input };
  $("canvas").append(input);
  input.focus();
  input.select();
  input.addEventListener("input", () => {
    if (cell) e.rows[row][col] = input.value;
    else e.content = input.value;
    dirty = true;
    saveState = "dirty";
    localRevision++;
    sync();
  });
  input.addEventListener("keydown", (ev) => {
    ev.stopPropagation();
    if (
      ev.key === "Escape" ||
      (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey))
    ) {
      ev.preventDefault();
      finishEdit();
    }
  });
  input.addEventListener("blur", finishEdit);
}
function insertImage(assetId) {
  mutate(() => {
    const e = {
      id: uid("e"),
      type: "image",
      content: t("workspace.imageName"),
      bounds: {
        x: deck.canvas.width * 0.25,
        y: deck.canvas.height * 0.35,
        w: deck.canvas.width * 0.4,
        h: 140,
      },
      rotation: 0,
      zOrder: Math.max(0, ...current().elements.map((e) => e.zOrder)) + 1,
      style: {},
      assetId,
    };
    current().elements.push(e);
    selection = e.id;
  });
}
function insertTable(cols, rows) {
  mutate(() => {
    const e = tableElement({
      id: uid("e"),
      zOrder: Math.max(0, ...current().elements.map((e) => e.zOrder)) + 1,
      cols,
      rows,
      canvas: deck.canvas,
      locale,
    });
    current().elements.push(e);
    selection = e.id;
  });
}
// ----- Menus, flyouts and pickers: one menu and one side popover open at a time -----
const menuEntries = (name) =>
  name === "more" ? moreEntries(fitLevel) : MENUS[name];
function closePopover(focusAnchor = false) {
  if (!popover) return;
  const p = popover;
  popover = null;
  p.anchor.setAttribute("aria-expanded", "false");
  $("popover").hidden = true;
  $("popover").replaceChildren();
  if (focusAnchor) p.anchor.focus();
}
function closeMenu() {
  closePopover();
  if (menuTrigger) menuTrigger.setAttribute("aria-expanded", "false");
  $("menu").hidden = true;
  menuTrigger = null;
}
function openMenu(b) {
  if (menuTrigger === b) {
    closeMenu();
    return;
  }
  closeMenu();
  menuTrigger = b;
  b.setAttribute("aria-expanded", "true");
  $("menu").innerHTML = menuHTML(menuEntries(b.dataset.menu), locale);
  $("menu").hidden = false;
  const r = b.getBoundingClientRect();
  $("menu").style.left =
    Math.max(8, Math.min(r.left, innerWidth - $("menu").offsetWidth - 8)) +
    "px";
  $("menu").style.top =
    Math.min(
      r.bottom + 4,
      Math.max(8, innerHeight - $("menu").offsetHeight - 8),
    ) + "px";
  $("menu").querySelector("button:not(:disabled)")?.focus();
}
function setTableHover(c, r) {
  for (const cell of $("popover").querySelectorAll(".tp-cell"))
    cell.classList.toggle(
      "on",
      Number(cell.dataset.c) <= c && Number(cell.dataset.r) <= r,
    );
  const label = $("popover").querySelector(".tp-label");
  if (label) label.textContent = tableLabel(c, r, locale);
}
function openPopover(kind, anchor, { fromMenu = false, focus = true } = {}) {
  if (popover?.anchor === anchor && popover.kind === kind) {
    closePopover(true);
    return;
  }
  closePopover();
  if (!fromMenu) closeMenu();
  popover = { kind, anchor, fromMenu };
  anchor.setAttribute("aria-expanded", "true");
  const pop = $("popover");
  pop.dataset.kind = kind;
  pop.innerHTML = popoverHTML(kind, { lastLine, locale });
  pop.setAttribute(
    "aria-label",
    t({ shapes: "shapes.group", lines: "shapes.line", table: "shapes.tableSize" }[kind]),
  );
  pop.hidden = false;
  const a = anchor.getBoundingClientRect(),
    w = pop.offsetWidth,
    h = pop.offsetHeight;
  let left, top;
  if (fromMenu) {
    // Beside the menu when there is room; otherwise below (or above) the row, never over it.
    const m = $("menu").getBoundingClientRect(),
      room = 8;
    if (m.right + 2 + w <= innerWidth - room) {
      left = m.right + 2;
      top = a.top - 8;
    } else if (m.left - w - 2 >= room) {
      left = m.left - w - 2;
      top = a.top - 8;
    } else {
      left = m.left + 16;
      top =
        a.bottom + 2 + h <= innerHeight - room
          ? a.bottom + 2
          : Math.max(room, a.top - h - 2);
    }
  } else {
    left = a.left;
    top = a.bottom + 4;
  }
  pop.style.left = Math.max(8, Math.min(left, innerWidth - w - 8)) + "px";
  pop.style.top = Math.max(8, Math.min(top, innerHeight - h - 8)) + "px";
  if (kind === "table") setTableHover(1, 1);
  if (focus) pop.querySelector("button")?.focus();
}
function openSub(row, focus = true) {
  // Hovering already opened it: pressing the row keeps it open and moves into it.
  if (popover?.anchor === row) {
    if (focus) $("popover").querySelector("button")?.focus();
    return;
  }
  openPopover(row.dataset.sub, row, { fromMenu: true, focus });
}
function updateSnapshot() {
  if (!deck || !$("agent-dialog").open) return;
  if (!snapshot) {
    $("image-status").textContent = t(
      publishedView.state === "failed" ? "agent.imageFailed" : "agent.imageNone",
    );
    $("agent-image").hidden = true;
    $("preview-path").hidden = true;
    return;
  }
  const stale =
    snapshot.deckId !== deck.id ||
    snapshot.slideId !== current().id ||
    snapshot.snapshotVersion !== currentView().metadata.snapshotVersion;
  $("image-status").textContent = t("agent.imageStatus", {
    version: snapshot.snapshotVersion.split(":").at(-1),
    state: t(stale ? "agent.imageStale" : "agent.imageCurrent"),
  });
  $("image-status").dataset.stale = String(stale);
  $("preview-path").hidden = false;
  $("preview-path").textContent = snapshot.location;
  $("agent-image").src = snapshot.src;
  $("agent-image").hidden = false;
}
function refreshRead(view = currentView()) {
  if (!view.metadata.currentSlide) return;
  readData = view;
  $("agent-title").textContent = t("agent.shownTitle");
  $("agent-text").textContent = lastSharedText;
  $("agent-json").textContent = JSON.stringify(
    {
      metadata: view.metadata,
      ...(view.selectionDetail ?? {
        source: "view",
        snapshotVersion: view.metadata.snapshotVersion,
        scope: "slide",
        saveableAsDeck: false,
        detail: readSlide(deck, current(), []),
      }),
    },
    null,
    2,
  );
}
async function openRead() {
  if (!viewActive || !current()) return;
  refreshRead();
  $("agent-picker").innerHTML = deck.slides
    .map(
      (s, i) =>
        `<option value="${i}" ${i === selected ? "selected" : ""}>${escape(t("agent.pickOption", { n: i + 1, name: s.name }))}</option>`,
    )
    .join("");
  if (!$("agent-dialog").open) $("agent-dialog").showModal();
  context();
  sharing.retry();
  updateSnapshot();
}
async function takeSnapshot() {
  const view = currentView();
  publishCurrentView(view, true, true);
  await viewPublisher.ensure(view.metadata.snapshotVersion);
  const r = await run("render_view", {
    snapshotVersion: view.metadata.snapshotVersion,
  });
  const image = await readPages("read_view_image", {
    snapshotVersion: r.snapshotVersion,
    previewId: r.previewId,
  });
  snapshot = {
    ...r,
    src:
      "data:image/png;base64," +
      chunks(image.bytes).join("").replaceAll("-", "+").replaceAll("_", "/"),
  };
  await openRead();
  updateSnapshot();
}

function result(title, message, path = "", actions = []) {
  $("result-title").textContent = title;
  $("result-message").textContent = message;
  $("result-path").textContent = path;
  $("result-action-status").textContent = "";
  $("result-actions").replaceChildren();
  for (const a of actions) {
    const b = document.createElement("button");
    b.textContent = a.label;
    b.addEventListener("click", () => guarded(a.run));
    $("result-actions").append(b);
  }
  $("result-dialog").showModal();
}
async function reload() {
  if (!dirty) {
    await loadDeck(deck.id);
    return;
  }
  const remote = await readPages("load", { deckId: deck.id });
  const saved = JSON.parse(new TextDecoder().decode(remote.bytes));
  result(
    t("result.compareTitle"),
    t("result.compareMessage"),
    t("result.comparePath", {
      mine: current().elements.find((e) => e.type === "text")?.content ?? "",
      saved:
        saved.slides
          .find((s) => s.id === current().id)
          ?.elements.find((e) => e.type === "text")?.content ?? "",
      slides: t("home.slides", { n: saved.slides.length }),
    }),
    [
      {
        label: t("result.keepMine"),
        run: async () => {
          $("result-dialog").close();
        },
      },
      {
        label: t("result.reopen"),
        run: async () => {
          const r = await run("confirm_reload");
          if (r.confirmed) {
            $("result-dialog").close();
            await loadDeck(deck.id);
          }
        },
      },
    ],
  );
}
function drawPresent() {
  context();
  const s = current();
  $("present-stage").innerHTML = renderSVG(deck, s, assets);
  $("page-number").textContent = `${selected + 1} / ${deck.slides.length}`;
  $("previous").disabled = selected === 0;
  $("next").disabled = selected === deck.slides.length - 1;
}
function presentation(start) {
  if (busy || transportBusy) return;
  finishEdit();
  if (start && videoOpen) setVideoPanel(false, { focus: false });
  if (start) setTool("select");
  presenting = start;
  $("present").hidden = !start;
  $("workspace").hidden = start;
  $("home").hidden = true;
  $("toolbar").hidden = start;
  if (start) {
    drawPresent();
    $("end-present").focus();
  } else {
    draw();
    $("present-button").focus();
  }
}
function listDate(item) {
  for (const value of [item.updatedAt, item.createdAt]) {
    const timestamp =
      typeof value === "number"
        ? value
        : typeof value === "string"
          ? Date.parse(value)
          : NaN;
    if (Number.isFinite(timestamp))
      return new Intl.DateTimeFormat(locale === "ko" ? "ko-KR" : "en-US", {
        year: "numeric",
        month: "numeric",
        day: "numeric",
      }).format(new Date(timestamp));
  }
  return "";
}
// The recent list is drawn from this copy of the last answer, so a host language change can redraw it.
let libraryItems = [];
function renderLibrary() {
  const items = libraryItems;
  $("deck-count").textContent = t("home.deckCount", { n: items.length });
  $("library").innerHTML = items.length
    ? items
        .map((d) => {
          const name =
              typeof d.name === "string" && d.name.trim()
                ? d.name
                : t("home.untitled"),
            id = typeof d.id === "string" ? d.id : "",
            slides = t("home.slides", {
              n: Number.isFinite(d.slides) ? d.slides : 0,
            }),
            date = listDate(d),
            meta = date ? t("home.cardMeta", { slides, date }) : slides,
            accessibleName = t("home.cardLabel", { name, meta });
          return `<button type="button" class="deck-card" data-load="${escape(id)}" aria-label="${escape(accessibleName)}" title="${escape(name)}"><span class="deck-cover" aria-hidden="true"><span class="deck-cover-title">${escape(name)}</span></span><span class="deck-card-body"><span class="deck-card-title" title="${escape(name)}">${escape(name)}</span><span class="deck-card-footer"><span class="deck-card-meta">${escape(meta)}</span><span class="deck-card-open" aria-hidden="true">${escape(t("home.open"))}</span></span></span></button>`;
        })
        .join("")
    : `<p class="library-empty muted">${escape(t("home.empty"))}</p>`;
}
async function list() {
  const r = await run("list");
  libraryItems = Array.isArray(r.items) ? r.items : [];
  renderLibrary();
}
async function command(c) {
  if (busy || transportBusy) return;
  closeMenu();
  if (c.startsWith("tool:")) return setTool(c.slice(5), { focus: true });
  if (c === "video") return setVideoPanel(!videoOpen);
  // Any other command leaves tool mode, like clicking 선택.
  if (isDrawingTool(tool)) setTool("select");
  if (c.startsWith("table:")) {
    const [cols, rows] = c.slice(6).split("x").map(Number);
    return insertTable(cols, rows);
  }
  if (
    ["save", "reload", "read", "snapshot", "export", "home", "help"].includes(c)
  )
    return guarded(async () => {
      if (c === "save") {
        await flush();
        say(t("workspace.saved"));
      }
      if (c === "reload") await reload();
      if (c === "read") await openRead();
      if (c === "snapshot") await takeSnapshot();
      if (c === "export") {
        await flush();
        const r = await run("export_pptx", {
          deckId: deck.id,
          expectedVersion: version,
        });
        say("");
        // The first export warning is always the font note (lib/pptx-export.mjs): the screen words it
        // itself; the rest (what an earlier import reported) is shown as the server worded it.
        result(
          t("result.exportDone"),
          [t("result.fontNote"), ...r.warnings.slice(1)].join("\n"),
          r.location,
          [
            exportRevealAction(
              r,
              run,
              (message) => {
                $("result-action-status").textContent = message;
              },
              () => locale,
            ),
          ],
        );
      }
      if (c === "home") {
        await flush();
        if (videoOpen) setVideoPanel(false, { focus: false });
        $("workspace").hidden = true;
        $("home").hidden = false;
        setFormatOpen(false);
        viewActive = false;
        selection = null;
        context(true);
        await list();
      }
      if (c === "help") result(t("help.title"), t("help.body"));
    });
  if (c === "format") return setFormatOpen(!formatOpen);
  if (c === "undo" || c === "redo") return history(c === "redo");
  if (c === "image") return $("image-file").click();
  if (c === "import") return $("pptx-file").click();
  if (c === "present") return presentation(true);
  if (c === "fit") return $("canvas").focus();
  if (c === "background")
    return result(t("background.title"), t("background.message"), "", [
      {
        label: t("background.white"),
        run: async () => {
          busy = false;
          mutate(() => (current().background = "#ffffff"));
          $("result-dialog").close();
        },
      },
      {
        label: t("background.blue"),
        run: async () => {
          busy = false;
          mutate(() => (current().background = "#f0f3ff"));
          $("result-dialog").close();
        },
      },
      {
        label: t("background.cream"),
        run: async () => {
          busy = false;
          mutate(() => (current().background = "#fffaf0"));
          $("result-dialog").close();
        },
      },
    ]);
  if (c === "add-slide")
    return mutate(() => {
      const slide = {
        id: uid("s"),
        revision: 1,
        name: t("workspace.newSlide"),
        background: "#ffffff",
        elements: [],
      };
      deck.slides.splice(selected + 1, 0, slide);
      selected++;
      selection = null;
    });
  if (c === "duplicate-slide")
    return mutate(() => {
      const s = clone(current());
      s.id = uid("s");
      s.name += t("workspace.copySuffix");
      s.revision = 1;
      deck.slides.splice(selected + 1, 0, s);
      selected++;
      selection = null;
    });
  if (c === "delete-slide" && deck.slides.length > 1)
    return mutate(() => {
      deck.slides.splice(selected, 1);
      selected = Math.min(selected, deck.slides.length - 1);
      selection = null;
    });
  if (c === "move-up" && selected > 0)
    return mutate(() => {
      [deck.slides[selected - 1], deck.slides[selected]] = [
        deck.slides[selected],
        deck.slides[selected - 1],
      ];
      selected--;
    });
  if (c === "move-down" && selected < deck.slides.length - 1)
    return mutate(() => {
      [deck.slides[selected + 1], deck.slides[selected]] = [
        deck.slides[selected],
        deck.slides[selected + 1],
      ];
      selected++;
    });
  if (["forward", "backward"].includes(c) && element())
    return mutate(() => {
      const ordered = [...current().elements].sort(
          (a, b) => a.zOrder - b.zOrder,
        ),
        i = ordered.findIndex((e) => e.id === selection),
        j = c === "forward" ? i + 1 : i - 1;
      if (j >= 0 && j < ordered.length) {
        [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
        ordered.forEach((e, n) => (e.zOrder = n));
      }
    });
}
$("format-toggle").onclick = () => setFormatOpen(!formatOpen);
$("video-button").onclick = () => setVideoPanel(!videoOpen);
$("video-close").onclick = () => setVideoPanel(false);
$("video-play").onclick = toggleVideoPlayback;
$("video-scrubber").addEventListener("input", (event) =>
  seekVideoFrame(event.currentTarget.value),
);
$("video-duration").addEventListener("change", (event) =>
  updateActiveVideoTiming("durationMs", event.currentTarget.value),
);
$("video-motion").addEventListener("change", (event) =>
  updateActiveVideoTiming("motion", event.currentTarget.value),
);
$("video-export").onclick = requestVideoExport;
$("video-cancel").onclick = () => guarded(cancelVideoExport);
$("video-reveal").onclick = () => guarded(revealVideoExport);
$("video-refresh").onclick = () => void refreshVideoStatus({ force: true });
$("format").addEventListener("keydown", (ev) => {
  if (ev.key !== "Escape") return;
  ev.preventDefault();
  ev.stopPropagation();
  setFormatOpen(false, true);
});
$("save-button").onclick = () => command("save");
$("export-button").onclick = () => command("export");
$("present-button").onclick = () => presentation(true);
$("home-button").onclick = () => command("home");
$("refresh-list").onclick = () => guarded(list);
$("import-home").onclick = () => $("pptx-file").click();
// The templates band folds away; its button names the next step in the host language.
let templatesFolded = false;
function renderTemplateToggle() {
  const button = $("template-toggle"),
    label = t(templatesFolded ? "home.templatesShow" : "home.templatesHide");
  button.textContent = label;
  button.setAttribute("aria-label", label);
}
$("template-toggle").onclick = () => {
  const button = $("template-toggle"),
    expanded = button.getAttribute("aria-expanded") === "true";
  button.setAttribute("aria-expanded", String(!expanded));
  templatesFolded = expanded;
  renderTemplateToggle();
  $("templates").hidden = expanded;
};
$("end-present").onclick = () => presentation(false);
$("previous").onclick = () => {
  selected = Math.max(0, selected - 1);
  drawPresent();
};
$("next").onclick = () => {
  selected = Math.min(deck.slides.length - 1, selected + 1);
  drawPresent();
};
$("agent-refresh").onclick = () => {
  publishCurrentView(currentView(), true, true);
  return openRead();
};
window.addEventListener("pagehide", () => {
  pauseVideoPreview();
  stopVideoStatusPolling();
  viewPublisher.dispose();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    pauseVideoPreview();
    stopVideoStatusPolling();
  } else if (videoOpen) {
    if (isVideoJobActive()) void refreshVideoStatus({ force: true });
  }
});
$("snapshot-button").onclick = () => guarded(takeSnapshot);
$("agent-picker").onchange = () =>
  guarded(async () => {
    selected = Number($("agent-picker").value);
    selection = null;
    draw();
    await openRead();
  });
document.addEventListener("click", (ev) => {
  const b = ev.target.closest("button");
  if (!b || b.disabled) return;
  if (b.dataset.close) {
    $(b.dataset.close).close();
    $("canvas").focus();
    return;
  }
  if (b.hasAttribute("data-close-format")) {
    setFormatOpen(false, true);
    return;
  }
  if (b.dataset.menu) {
    finishEdit();
    openMenu(b);
    return;
  }
  if (b.dataset.tool) {
    finishEdit();
    closeMenu();
    // Pressing the active tool again puts it down.
    setTool(
      b.dataset.tool === tool && tool !== "select" ? "select" : b.dataset.tool,
      { focus: true },
    );
    return;
  }
  if (b.dataset.popover) {
    finishEdit();
    openPopover(b.dataset.popover, b);
    return;
  }
  if (b.dataset.sub) {
    openSub(b);
    return;
  }
  if (b.dataset.pick) {
    command(b.dataset.pick);
    return;
  }
  if (b.classList.contains("tp-cell")) {
    command(`table:${b.dataset.c}x${b.dataset.r}`);
    return;
  }
  if (b.dataset.command) {
    command(b.dataset.command);
    return;
  }
  if (b.dataset.slide !== undefined) {
    finishEdit();
    setTool("select");
    selected = Number(b.dataset.slide);
    selection = null;
    draw();
    return;
  }
  if (b.dataset.load) guarded(() => loadDeck(b.dataset.load));
  if (b.hasAttribute("data-bold"))
    mutate(
      () =>
        (element().style.fontWeight =
          element().style.fontWeight >= 600 ? 400 : 700),
    );
  if (b.dataset.create)
    guarded(async () => {
      await flush();
      const r = await run("create", {
        chunks: chunks(
          encode({ template: b.dataset.create, sample: true, locale }),
        ),
      });
      await loadDeck(r.deckId, 0);
      say(t("home.created"));
    });
});
document.addEventListener("change", (ev) => {
  if (busy || transportBusy) return;
  if (ev.target.dataset.style)
    mutate(() => {
      const k = ev.target.dataset.style;
      element().style[k] =
        ev.target.type === "number" ? Number(ev.target.value) : ev.target.value;
    });
  if (ev.target.hasAttribute("data-rotation"))
    mutate(() => (element().rotation = Number(ev.target.value)));
});
// An import report entry keeps the server's English message; the screen words each known kind itself.
const reportMessage = (entry) =>
  hasCopy(`import.report.${entry.kind}`)
    ? t(`import.report.${entry.kind}`)
    : entry.message;
$("pptx-file").onchange = () =>
  guarded(async () => {
    const file = $("pptx-file").files[0];
    if (!file) return;
    try {
      if (!/\.pptx$/i.test(file.name))
        throw appError("PICK_PPTX", "Choose a .pptx file. The old .ppt format is not supported.");
      if (file.size > 20 * 1024 * 1024)
        throw appError("PICK_SMALLER_FILE", "Choose a file of 20 MB or less.");
      await flush();
      const r = await upload(new Uint8Array(await file.arrayBuffer()), "pptx", {
        name: file.name.slice(0, 200),
        locale,
      });
      result(
        t("result.importTitle"),
        r.importReport.length
          ? r.importReport
              .map((x) => `${x.slideId ?? ""}: ${reportMessage(x)}`)
              .join("\n")
          : t("result.importClean"),
        r.originalLocation,
        [
          {
            label: t("result.importOpen"),
            run: async () => {
              $("result-dialog").close();
              selected = 0;
              await loadDeck(r.deckId);
            },
          },
        ],
      );
    } finally {
      $("pptx-file").value = "";
    }
  });
$("image-file").onchange = () =>
  guarded(async () => {
    const file = $("image-file").files[0];
    if (!file) return;
    try {
      if (!["image/png", "image/jpeg", "image/webp"].includes(file.type))
        throw appError("PICK_IMAGE", "Choose a PNG, JPEG or WebP image.");
      await flush();
      const r = await upload(
        new Uint8Array(await file.arrayBuffer()),
        "image",
        {
          deckId: deck.id,
          expectedVersion: version,
          mime: file.type,
          name: file.name.slice(0, 200),
          locale,
        },
      );
      await loadDeck(deck.id);
      const locked = busy;
      busy = false;
      insertImage(r.asset.id);
      busy = locked;
    } finally {
      $("image-file").value = "";
    }
  });
document.addEventListener("pointerdown", (ev) => {
  if (busy || transportBusy || presenting || ev.button !== 0) return;
  const canvas = ev.target.closest("#canvas");
  if (!canvas || ev.target.closest("textarea")) return;
  finishEdit();
  // With a drawing tool on, a press always draws, even over an existing element.
  if (isDrawingTool(tool)) return startDraw(ev, canvas);
  const target = ev.target.closest("[data-element]"),
    handle = ev.target.closest("[data-handle]");
  if (!target && !handle) {
    selection = null;
    draw();
    return;
  }
  selection = handle
    ? selection
    : nodeTarget(current(), target.dataset.element);
  lastCell = {
    row: Number(ev.target.dataset.row),
    col: Number(ev.target.dataset.col),
  };
  const e = element();
  if (!e) return;
  const r = canvas.getBoundingClientRect();
  gesture = {
    before: clone(deck),
    id: e.id,
    startX: ev.clientX,
    startY: ev.clientY,
    sx: deck.canvas.width / r.width,
    sy: deck.canvas.height / r.height,
    handle: handle?.dataset.handle,
    rect: r,
    moved: false,
  };
  canvas.setPointerCapture(ev.pointerId);
  canvas.focus({ preventScroll: true });
  canvas.querySelector(".selection")?.remove();
  canvas.querySelector("svg").insertAdjacentHTML("beforeend", selectionSVG());
  format();
  sync();
  ev.preventDefault();
});
document.addEventListener("pointermove", (ev) => {
  if (drawing) return moveDraw(ev);
  if (!gesture || busy || transportBusy) return;
  const g = gesture,
    e = element(),
    old = g.before.slides[selected].elements.find((e) => e.id === g.id).bounds,
    dx = (ev.clientX - g.startX) * g.sx,
    dy = (ev.clientY - g.startY) * g.sy;
  if (Math.abs(dx) + Math.abs(dy) < 2 && !g.moved) return;
  if (g.handle === "p0" || g.handle === "p1") {
    // Dragging an end of a line: that end follows the pointer, the other stays.
    const before = g.before.slides[selected].elements.find((e) => e.id === g.id),
      m = moveEndpoint(
        before,
        g.handle === "p0" ? 0 : 1,
        toSlide({ x: ev.clientX, y: ev.clientY }, g.rect, deck.canvas),
        deck.canvas,
      );
    e.rotation = m.rotation;
    transformElement(current(), g.id, m.bounds, g.before.slides[selected]);
    g.moved = true;
    draw();
    return;
  }
  const b = { ...old };
  if (!g.handle) {
    b.x += dx;
    b.y += dy;
  } else {
    if (g.handle.includes("e")) b.w = Math.max(24, old.w + dx);
    if (g.handle.includes("s")) b.h = Math.max(20, old.h + dy);
    if (g.handle.includes("w")) {
      b.w = Math.max(24, old.w - dx);
      b.x = old.x + old.w - b.w;
    }
    if (g.handle.includes("n")) {
      b.h = Math.max(20, old.h - dy);
      b.y = old.y + old.h - b.h;
    }
  }
  transformElement(current(), g.id, b, g.before.slides[selected]);
  g.moved = true;
  draw();
});
function endGesture() {
  if (!gesture) return;
  const g = gesture;
  gesture = null;
  if (g.moved) changed(g.before);
  liveApply.idle();
}
document.addEventListener("pointerup", (ev) =>
  drawing ? finishDraw(ev) : endGesture(),
);
document.addEventListener("pointercancel", () => {
  cancelDraw();
  endGesture();
});
// A draw that lost the pointer (capture taken away, window left) ends without creating anything.
$("canvas").addEventListener("lostpointercapture", (ev) => {
  if (drawing && ev.pointerId === drawing.pointerId) cancelDraw();
});
window.addEventListener("blur", cancelDraw);
document.addEventListener("dblclick", (ev) => {
  if (ev.target.closest("#canvas")) {
    const e = current().elements.find(
      (e) =>
        e.id ===
        (ev.target.closest("[data-element]")?.dataset.element ?? selection),
    );
    if (e)
      beginEdit(
        e,
        Number(ev.target.dataset.row ?? lastCell?.row),
        Number(ev.target.dataset.col ?? lastCell?.col),
      );
  }
});
document.addEventListener("keydown", (ev) => {
  if (ev.target.matches("input,textarea,select") || ev.target.isContentEditable)
    return;
  if (menuTrigger) {
    const buttons = [...$("menu").querySelectorAll("button:not(:disabled)")],
      i = buttons.indexOf(document.activeElement);
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(ev.key)) {
      ev.preventDefault();
      buttons[
        ev.key === "Home"
          ? 0
          : ev.key === "End"
            ? buttons.length - 1
            : (i + (ev.key === "ArrowDown" ? 1 : -1) + buttons.length) %
              buttons.length
      ]?.focus();
      return;
    }
    if (ev.key === "ArrowRight" && document.activeElement?.dataset.sub) {
      ev.preventDefault();
      openSub(document.activeElement);
      return;
    }
    if (ev.key === "Escape") {
      ev.preventDefault();
      const b = menuTrigger;
      closeMenu();
      b.focus();
      return;
    }
  }
  if (presenting) {
    if (["ArrowRight", " ", "ArrowLeft", "Escape"].includes(ev.key)) {
      ev.preventDefault();
      if (ev.key === "Escape") presentation(false);
      else {
        selected = Math.max(
          0,
          Math.min(
            deck.slides.length - 1,
            selected + (ev.key === "ArrowLeft" ? -1 : 1),
          ),
        );
        drawPresent();
      }
    }
    return;
  }
  if (
    $("agent-dialog").open ||
    $("result-dialog").open ||
    busy ||
    transportBusy
  )
    return;
  // Esc puts a drawing tool down wherever the focus is in the editor.
  if (ev.key === "Escape" && isDrawingTool(tool)) {
    ev.preventDefault();
    setTool("select");
    return;
  }
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "s") {
    ev.preventDefault();
    command("save");
    return;
  }
  // Native buttons keep their keyboard behavior outside the visible canvas.
  if ($("workspace").hidden || !ev.target.closest("#canvas")) return;
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "z") {
    ev.preventDefault();
    history(ev.shiftKey);
    return;
  }
  if (isDrawingTool(tool)) {
    // With a tool on, Enter draws its default element in the middle of the slide (no pointer needed).
    if (ev.key === "Enter") {
      ev.preventDefault();
      createDrawn(tool, centerBounds(tool, deck.canvas));
    }
    return;
  }
  if (ev.key === "Enter" && element()) {
    ev.preventDefault();
    beginEdit(element());
  }
  if (ev.key === "Delete" && element()) {
    ev.preventDefault();
    mutate(() => {
      deleteElement(current(), selection);
      selection = null;
    });
  }
  if (
    ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(ev.key) &&
    element()
  ) {
    ev.preventDefault();
    mutate(() => {
      const b = { ...element().bounds },
        step = ev.shiftKey ? 10 : 1;
      if (ev.key === "ArrowLeft") b.x -= step;
      if (ev.key === "ArrowRight") b.x += step;
      if (ev.key === "ArrowUp") b.y -= step;
      if (ev.key === "ArrowDown") b.y += step;
      transformElement(current(), selection, b);
    });
  }
});
document.addEventListener("pointerdown", (ev) => {
  if (
    (menuTrigger || popover) &&
    !ev.target.closest("#menu,#popover,[data-menu],[data-popover]")
  )
    closeMenu();
});
$("menu").addEventListener("mouseover", (ev) => {
  const row = ev.target.closest("button");
  if (!row || row.disabled) return;
  if (row.dataset.sub) {
    if (popover?.anchor !== row) openSub(row, false);
  } else if (popover) closePopover();
});
$("popover").addEventListener("mouseover", (ev) => {
  const cell = ev.target.closest(".tp-cell");
  if (cell) setTableHover(Number(cell.dataset.c), Number(cell.dataset.r));
});
$("popover").addEventListener("focusin", (ev) => {
  const cell = ev.target.closest?.(".tp-cell");
  if (cell) setTableHover(Number(cell.dataset.c), Number(cell.dataset.r));
});
// Leaving the popover with Tab (or any focus move outside it and its menu) closes both.
$("popover").addEventListener("focusout", (ev) => {
  const to = ev.relatedTarget;
  if (!popover || !to) return;
  if ($("popover").contains(to) || to === popover.anchor || $("menu").contains(to))
    return;
  closeMenu();
});
// Arrow keys move over the cells; Enter/Space press the focused cell (a button); Esc closes.
$("popover").addEventListener("keydown", (ev) => {
  if (!popover) return;
  const cells = [...$("popover").querySelectorAll("button")],
    i = cells.indexOf(document.activeElement),
    cols =
      popover.kind === "table"
        ? TABLE_PICKER.cols
        : popover.kind === "lines"
          ? 1
          : Math.min(9, cells.length);
  if (ev.key === "Escape") {
    ev.preventDefault();
    ev.stopPropagation();
    closePopover(true);
    return;
  }
  let next = null;
  if (ev.key === "ArrowRight" && i % cols < cols - 1 && i + 1 < cells.length)
    next = i + 1;
  else if (ev.key === "ArrowLeft") {
    if (i % cols > 0) next = i - 1;
    else if (popover.fromMenu) {
      ev.preventDefault();
      ev.stopPropagation();
      closePopover(true);
      return;
    }
  } else if (ev.key === "ArrowDown" && i + cols < cells.length) next = i + cols;
  else if (ev.key === "ArrowUp" && i - cols >= 0) next = i - cols;
  else if (ev.key === "Home") next = 0;
  else if (ev.key === "End") next = cells.length - 1;
  if (
    next !== null ||
    ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"].includes(ev.key)
  ) {
    ev.preventDefault();
    ev.stopPropagation();
    if (next !== null) cells[next].focus();
  }
});
// ----- Mouse wheel changes the slide (editor stage and presentation) -----
const stageWheel = createWheelNav(),
  presentWheel = createWheelNav();
const wheelInput = (ev) => ({
  deltaX: ev.deltaX,
  deltaY: ev.deltaY,
  deltaMode: ev.deltaMode,
  now: ev.timeStamp,
  ctrlKey: ev.ctrlKey,
  metaKey: ev.metaKey,
  shiftKey: ev.shiftKey,
  altKey: ev.altKey,
});
const plainVerticalWheel = (ev) =>
  !(ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) &&
  Math.abs(ev.deltaX) <= Math.abs(ev.deltaY);
function stepSlide(dir) {
  const next = Math.max(0, Math.min(deck.slides.length - 1, selected + dir));
  if (next === selected) return;
  finishEdit();
  setTool("select");
  selected = next;
  selection = null;
  draw();
}
$("stage").addEventListener(
  "wheel",
  (ev) => {
    if (!deck || $("workspace").hidden || presenting || !plainVerticalWheel(ev))
      return;
    // Below 760 px the page itself scrolls: that wins.
    if (innerWidth <= 760) return;
    if (
      editing ||
      gesture ||
      drawing ||
      menuTrigger ||
      popover ||
      busy ||
      transportBusy ||
      $("agent-dialog").open ||
      $("result-dialog").open
    )
      return;
    // Also stops the tail of a flick from scrolling the page that hosts this App.
    ev.preventDefault();
    const dir = stageWheel.feed(wheelInput(ev));
    if (dir) stepSlide(dir);
  },
  { passive: false },
);
$("present").addEventListener(
  "wheel",
  (ev) => {
    if (!presenting || !deck || !plainVerticalWheel(ev)) return;
    ev.preventDefault();
    const dir = presentWheel.feed(wheelInput(ev));
    if (!dir) return;
    selected = Math.max(0, Math.min(deck.slides.length - 1, selected + dir));
    drawPresent();
  },
  { passive: false },
);
window.addEventListener("resize", () => {
  closeMenu();
  if (deck && !editing) draw();
});
app.ontoolresult = (result) => calls.notify(result);
// ----- The host's back button (dev.crewx/back): one step inside the App, then CrewX decides -----
// The first step that applies is what the screen's own control does: the 닫기 of a dialog, Esc on a popover or menu, the 서식 toggle,
// 발표 종료, the 내 자료 button. Only what the person can see counts (the workspace is hidden while presenting and on the home screen).
function backStep() {
  const dialog = [$("result-dialog"), $("agent-dialog")].find((d) => d.open);
  if (dialog) {
    dialog.close();
    if (!$("workspace").hidden) $("canvas").focus();
    return true;
  }
  if (presenting) {
    presentation(false);
    return true;
  }
  if ($("workspace").hidden) return false; // the home screen: the host goes back
  if (popover) {
    closePopover(true);
    return true;
  }
  if (menuTrigger) {
    const trigger = menuTrigger;
    closeMenu();
    trigger.focus();
    return true;
  }
  if (formatOpen) {
    setFormatOpen(false, true);
    return true;
  }
  command("home"); // saves first, like the button; the answer must not wait for the save
  return true;
}
// The SDK refuses to register a method it does not know, so the fallback answers it; any other request gets the same
// "Method not found" the SDK sends when it has no handler. A message without an id is a notification and never reaches here.
app.fallbackRequestHandler = async (request) => {
  if (request.method !== "dev.crewx/back")
    throw Object.assign(Error("Method not found"), {
      code: ErrorCode.MethodNotFound,
    });
  return { handled: backStep() };
};
// The start-effect list names each effect in the host language.
function renderMotionOptions() {
  const select = $("video-motion"),
    keep = select.value;
  select.innerHTML = VIDEO_MOTIONS.map(
    (value) =>
      `<option value="${value}">${escape(motionLabel(value, locale))}</option>`,
  ).join("");
  if (VIDEO_MOTIONS.includes(keep)) select.value = keep;
}
// The templates gallery: the names, reasons and slide order come from the `templates` action in the
// host language, and each preview is the first slide of the same sample deck `create` will make.
let templateItems = [];
function renderTemplates() {
  $("templates").innerHTML = templateItems
    .map((template) => {
      const sample = createDeck({
          id: "gallery" + template.id,
          template: template.id,
          sample: true,
          locale,
        }),
        detail = t("home.templateDetail", {
          reason: template.reason,
          slides: t("home.slides", { n: sample.slides.length }),
          order: template.order.join(t("home.orderJoin")),
        }),
        label = t("home.templateLabel", { name: template.name, detail });
      return `<button type="button" class="template" data-create="${escape(template.id)}" disabled aria-label="${escape(label)}" title="${escape(detail)}"><span class="template-preview" aria-hidden="true">${renderSVG(sample, sample.slides[0])}</span><span class="template-name">${escape(template.name)}</span></button>`;
    })
    .join("");
  sync();
}
async function loadTemplates() {
  const forLocale = locale,
    r = await run("templates", { locale });
  if (forLocale !== locale) return; // the language changed while this was in flight: that change reloads
  templateItems = r.items;
  renderTemplates();
}
// Static HTML carries the English text and a data-copy* key; this rewrites it from the table.
const COPY_ATTRIBUTES = [
  ["aria-label", "copyAriaLabel"],
  ["title", "copyTitle"],
  ["alt", "copyAlt"],
];
function applyStaticCopy() {
  for (const node of document.querySelectorAll("[data-copy]"))
    node.textContent = t(node.dataset.copy);
  for (const [attribute, key] of COPY_ATTRIBUTES)
    for (const node of document.querySelectorAll(`[data-copy-${attribute}]`))
      node.setAttribute(attribute, t(node.dataset[key]));
}
let videoRevealKey = "video.revealFinder";
// Everything the window says follows the host language, now and whenever the host changes it.
function applyLocale(next) {
  locale = next;
  document.documentElement.lang = next;
  applyStaticCopy();
  renderMotionOptions();
  renderTemplateToggle();
  $("video-reveal").textContent = t(videoRevealKey);
  const playing = videoAnimation !== null;
  $("video-play").textContent = t(playing ? "video.pause" : "video.play");
  $("video-play").setAttribute(
    "aria-label",
    t(playing ? "video.pauseAria" : "video.playAria"),
  );
  closeMenu();
  renderTemplates();
  renderLibrary();
  if (toolName)
    loadTemplates().catch((e) => say(errorMessage(e), true));
  if (deck) draw();
  else sync();
  updateSnapshot();
  if ($("agent-dialog").open) refreshRead();
  if (presenting) drawPresent();
}
app.onhostcontextchanged = (context) => {
  if (
    context &&
    Object.hasOwn(context, "locale") &&
    readLocale(context.locale) !== locale
  )
    applyLocale(readLocale(context.locale));
};
async function main() {
  await app.connect();
  applyLocale(readLocale(app.getHostContext()?.locale));
  context(true);
  const { tools } = await app.request(
    { method: "tools/list", params: {} },
    ListToolsResultSchema,
  );
  toolName = tools.find((t) => t.inputSchema?.properties?.actionId)?.name;
  if (!toolName)
    throw appError("TOOL_MISSING", "The CrewX App tool was not found.");
  await loadTemplates();
  await list();
  sync();
}
main().catch((e) => say(errorMessage(e), true));
