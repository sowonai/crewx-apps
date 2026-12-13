export const VIDEO_WIDTH = 1280;
export const VIDEO_HEIGHT = 720;
export const VIDEO_FPS = 30;
export const VIDEO_MAX_SLIDES = 20;
export const VIDEO_MAX_TOTAL_MS = 60000;

/** Round cumulative boundaries so individual slide rounding cannot drift. */
export function createFramePlan(slides, fps = VIDEO_FPS) {
  if (!Array.isArray(slides) || !slides.length || !Number.isSafeInteger(fps) || fps < 1)
    throw new Error("VIDEO_PLAN_INVALID");
  let elapsedMs = 0;
  let lastFrame = 0;
  const items = slides.map((slide) => {
    const durationMs = slide.durationMs ?? 3000;
    if (!Number.isSafeInteger(durationMs) || durationMs < 1000 || durationMs > 30000)
      throw new Error("TIMING_INVALID");
    elapsedMs += durationMs;
    const endFrame = Math.round((elapsedMs * fps) / 1000);
    const item = {
      slideId: slide.id,
      startFrame: lastFrame,
      endFrame,
      frames: endFrame - lastFrame,
      durationMs,
    };
    lastFrame = endFrame;
    return item;
  });
  return { fps, totalMs: elapsedMs, framesTotal: lastFrame, items };
}

export const frameTimeMs = (index, fps = VIDEO_FPS) => (index * 1000) / fps;
