import { createFramePlan, frameTimeMs } from "../lib/video-renderer.mjs";
import { format, hasCopy } from "./copy.mjs";

export const VIDEO_MOTIONS = ["none", "fade", "slide-left", "zoom-in"];
/** The label of a start effect, in the host locale. */
export const motionLabel = (motion, locale = "en") =>
  format(locale, `video.motions.${motion}`);

export function createVideoTimeline(slides) {
  const plan = createFramePlan(slides);
  return {
    ...plan,
    items: plan.items.map((item, index) => ({ ...item, slideIndex: index })),
  };
}

/** Map a 30 fps playhead to the same local timestamp used by the export worker. */
export function videoFrameAt(timeline, requestedFrame) {
  const frameIndex = Math.max(
    0,
    Math.min(timeline.framesTotal, Math.floor(Number(requestedFrame) || 0)),
  );
  const item =
    timeline.items.find((entry) => frameIndex < entry.endFrame) ??
    timeline.items.at(-1);
  const sampleFrame = Math.max(
    item.startFrame,
    Math.min(item.endFrame - 1, frameIndex),
  );
  const localFrame = sampleFrame - item.startFrame;
  return {
    frameIndex,
    sampleFrame,
    slideIndex: item.slideIndex,
    slideId: item.slideId,
    localFrame,
    localTimeMs: frameTimeMs(localFrame, timeline.fps),
    elapsedMs:
      frameIndex >= timeline.framesTotal
        ? timeline.totalMs
        : frameTimeMs(frameIndex, timeline.fps),
  };
}

export function videoFrameForSlide(timeline, slideIndex) {
  return videoFrameAt(timeline, timeline.items[slideIndex]?.startFrame ?? 0);
}

export function formatVideoTime(milliseconds) {
  const tenths = Math.floor(Math.max(0, milliseconds) / 100);
  const seconds = Math.floor(tenths / 10);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}.${tenths % 10}`;
}

export function videoErrorMessage(code, locale = "en") {
  return format(
    locale,
    hasCopy(`video.errors.${code}`) && code !== "generic"
      ? `video.errors.${code}`
      : "video.errors.generic",
  );
}

export function videoJobView(job, currentVersion, dirty, locale = "en") {
  const t = (key, vars) => format(locale, key, vars);
  const state = job?.state ?? "none";
  const active = ["queued", "running", "canceling"].includes(state);
  const done = state === "done" && typeof job?.location === "string";
  const progress =
    Number.isFinite(job?.framesTotal) && job.framesTotal > 0
      ? Math.max(0, Math.min(1, (job.framesDone ?? 0) / job.framesTotal))
      : 0;
  let message = t("video.job.none");
  if (state === "queued" || job?.phase === "preparing")
    message = t("video.job.preparing");
  else if (state === "canceling") message = t("video.job.canceling");
  else if (state === "running" && job.phase === "rendering")
    message = t("video.job.rendering", {
      done: job.framesDone ?? 0,
      total: job.framesTotal ?? 0,
    });
  else if (state === "running" && job.phase === "encoding")
    message = t("video.job.encoding");
  else if (done) message = t("video.job.done");
  else if (state === "canceled") message = t("video.job.canceled");
  else if (state === "failed")
    message = videoErrorMessage(job.errorCode, locale);
  return {
    state,
    active,
    done,
    retryable: state === "none" || state === "failed" || state === "canceled",
    progress,
    message,
    stale:
      !!job &&
      (dirty || job.version !== currentVersion || job.upToDate === false),
    filename: done ? job.location.split(/[\\/]/u).at(-1) : "",
  };
}

export function timingConflictLabels(conflicts, deck, locale = "en") {
  const labels = new Set();
  for (const conflict of conflicts) {
    const field =
      conflict.field === "durationMs"
        ? "duration"
        : conflict.field === "motion"
          ? "motion"
          : null;
    if (!field) continue;
    const index = deck.slides.findIndex(
      (slide) => slide.id === conflict.slideId,
    );
    labels.add(
      format(locale, "video.timing.label", {
        where:
          index < 0
            ? format(locale, "video.timing.slide")
            : format(locale, "video.timing.slideN", { n: index + 1 }),
        field: format(locale, `video.timing.${field}`),
      }),
    );
  }
  return [...labels];
}
