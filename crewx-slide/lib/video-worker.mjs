import { spawn } from "node:child_process";
import { rm, stat } from "node:fs/promises";
import { join, resolve, isAbsolute } from "node:path";
import { performance } from "node:perf_hooks";
import { Store } from "./store.mjs";
import { renderPNG } from "./preview.mjs";
import { fail } from "./model.mjs";
import {
  VIDEO_DEADLINE_MS,
  VIDEO_MAX_OUTPUT_BYTES,
  ensureWorkerStillCurrent,
  probeFFmpeg,
  readAttemptSnapshot,
  workerFinish,
  workerPublish,
  workerReadCurrent,
  workerUpdate,
} from "./video-jobs.mjs";
import {
  createFramePlan,
  frameTimeMs,
  VIDEO_FPS,
  VIDEO_HEIGHT,
  VIDEO_WIDTH,
} from "./video-renderer.mjs";

const exportIdPattern = /^video-r([1-9][0-9]*)-([a-f0-9]{12})$/;
const knownErrors = new Set([
  "VIDEO_CANCELED",
  "VIDEO_DEADLINE",
  "VIDEO_JOB_REPLACED",
  "VIDEO_RENDERER_CHANGED",
  "VIDEO_RENDERER_UNAVAILABLE",
  "VIDEO_SNAPSHOT_INVALID",
  "VIDEO_LIMIT_SLIDES",
  "VIDEO_LIMIT_DURATION",
  "VIDEO_OUTPUT_INVALID",
  "VIDEO_OUTPUT_EXISTS",
  "VIDEO_WORKER_LOST",
  "FFMPEG_UNAVAILABLE",
  "FFMPEG_NO_H264",
  "ASSET_CHANGED",
  "ASSET_NOT_FOUND",
  "PATH_INVALID",
]);
const HEARTBEAT_GRACE_MS = 45_000;
const finalWorkerErrors = new Set([
  "VIDEO_CANCELED",
  "VIDEO_DEADLINE",
  "VIDEO_JOB_REPLACED",
  "VIDEO_WORKER_LOST",
]);

function asVideoError(error) {
  if (knownErrors.has(error?.code)) return error.code;
  if (error?.message === "VIDEO_RENDERER_CHANGED") return "VIDEO_RENDERER_CHANGED";
  return "VIDEO_ENCODE_FAILED";
}

function cliArguments(argv) {
  const [deckId, exportId, generationText, nonce] = argv;
  if (
    !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(deckId ?? "") ||
    !exportIdPattern.test(exportId ?? "") ||
    !/^[1-9][0-9]{0,8}$/u.test(generationText ?? "") ||
    !/^[0-9a-f-]{36}$/u.test(nonce ?? "")
  )
    fail("VIDEO_WORKER_INPUT_INVALID");
  return { deckId, exportId, generation: Number(generationText), nonce };
}

function writeFrame(input, bytes, child) {
  if (child.stdin.destroyed || child.stdin.writableEnded)
    return Promise.reject(Object.assign(new Error("FFMPEG_CLOSED"), { code: "FFMPEG_CLOSED" }));
  if (input.aborted) return Promise.reject(input.aborted);
  try {
    if (child.stdin.write(bytes)) return Promise.resolve();
  } catch (error) {
    return Promise.reject(error);
  }
  return new Promise((resolveWrite, rejectWrite) => {
    const onDrain = () => finish();
    const onError = (error) => finish(error);
    const onClose = () => finish(Object.assign(new Error("FFMPEG_CLOSED"), { code: "FFMPEG_CLOSED" }));
    const finish = (error = null) => {
      child.stdin.removeListener("drain", onDrain);
      child.stdin.removeListener("error", onError);
      child.stdin.removeListener("close", onClose);
      if (error) rejectWrite(error);
      else resolveWrite();
    };
    child.stdin.once("drain", onDrain);
    child.stdin.once("error", onError);
    child.stdin.once("close", onClose);
  });
}

function startFfmpeg(executable, output, framesTotal, control, launch = spawn) {
  const args = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "image2pipe",
    "-vcodec",
    "png",
    "-framerate",
    String(VIDEO_FPS),
    "-i",
    "pipe:0",
    "-map",
    "0:v:0",
    "-an",
    "-frames:v",
    String(framesTotal),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "18",
    "-pix_fmt",
    "yuv420p",
    "-r",
    String(VIDEO_FPS),
    "-map_metadata",
    "-1",
    "-metadata",
    "creation_time=1970-01-01T00:00:00Z",
    "-movflags",
    "+faststart",
    "-f",
    "mp4",
    output,
  ];
  const child = launch(executable, args, {
    shell: false,
    windowsHide: true,
    stdio: ["pipe", "ignore", "pipe"],
  });
  child.stdin.on("error", (error) => {
    control.aborted ??= error;
    stopOwnedChild(child);
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    if (stderr.length < 64 * 1024)
      stderr += chunk.toString("utf8").slice(0, 64 * 1024 - stderr.length);
  });
  const closed = new Promise((resolveClose) => {
    child.once("error", (error) => resolveClose({ error }));
    child.once("close", (code, signal) => resolveClose({ code, signal }));
  });
  return { child, closed, getStderr: () => stderr };
}

function stopOwnedChild(child, hardAfterMs = 1500) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.stdin?.end();
  } catch {}
  try {
    child.kill("SIGTERM");
  } catch {}
  const killTimer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {}
    }
  }, hardAfterMs);
  killTimer.unref?.();
  child.once("close", () => clearTimeout(killTimer));
}

async function updateProgress(
  store,
  input,
  framesDone,
  maxFrameRenderMs,
  phase = "rendering",
  control = {},
) {
  const now = Date.now();
  return heartbeatUpdate(
    store,
    input,
    (current) => {
      if (current.cancelRequestedAt || current.state === "canceling") fail("VIDEO_CANCELED");
      if (now - current.startedAt > VIDEO_DEADLINE_MS) fail("VIDEO_DEADLINE");
      return {
        state: "running",
        phase,
        framesDone,
        heartbeatAt: now,
        maxFrameRenderMs: Math.max(current.maxFrameRenderMs ?? 0, maxFrameRenderMs),
      };
    },
    control,
  );
}

async function heartbeatUpdate(store, input, update, control) {
  const now = Date.now();
  try {
    const updated = await workerUpdate(
      store,
      input.deckId,
      input.exportId,
      input.generation,
      input.nonce,
      update,
    );
    control.lastHeartbeatAt = Date.now();
    return updated;
  } catch (error) {
    if (finalWorkerErrors.has(error?.code)) throw error;
    const lastGood = control.lastHeartbeatAt ?? now;
    if (Date.now() - lastGood >= HEARTBEAT_GRACE_MS)
      fail("VIDEO_WORKER_LOST");
    // Lock contention and transient filesystem failures do not discard a
    // healthy encode. The monitor keeps checking cancellation and generation.
    return null;
  }
}

async function renderFrames(store, input, snapshot, child, control) {
  let framesDone = 0,
    maxFrameRenderMs = 0,
    lastProgress = 0;
  await updateProgress(store, input, 0, 0, "rendering", control);
  const byId = new Map(snapshot.deck.slides.map((slide) => [slide.id, slide]));
  for (const item of snapshot.plan.items) {
    const slide = byId.get(item.slideId);
    if (!slide) fail("VIDEO_SNAPSHOT_INVALID");
    let holdFrame = null,
      staticFrame = null;
    for (let localIndex = 0; localIndex < item.frames; localIndex++) {
      if (control.aborted) throw control.aborted;
      const timeMs = frameTimeMs(localIndex, VIDEO_FPS),
        isStatic = (slide.motion ?? "none") === "none",
        isHold = isStatic || timeMs >= 500;
      let frame = isStatic ? staticFrame : isHold ? holdFrame : null;
      if (!frame) {
        const renderTime = isHold ? 500 : timeMs,
          start = performance.now();
        frame = renderPNG(
          snapshot.deck,
          slide,
          snapshot.assets,
          VIDEO_WIDTH,
          {
            tMs: renderTime,
            viewport: { width: VIDEO_WIDTH, height: VIDEO_HEIGHT },
          },
        ).bytes;
        maxFrameRenderMs = Math.max(maxFrameRenderMs, performance.now() - start);
        if (isStatic) staticFrame = frame;
        else if (isHold) holdFrame = frame;
      }
      await writeFrame(control, frame, child);
      framesDone++;
      if (framesDone - lastProgress >= VIDEO_FPS || framesDone === item.endFrame) {
        await updateProgress(store, input, framesDone, maxFrameRenderMs, "rendering", control);
        lastProgress = framesDone;
      }
    }
  }
  return { framesDone, maxFrameRenderMs };
}

async function monitorWorker(store, input, control, childRef) {
  let busy = false;
  control.lastHeartbeatAt ??= Date.now();
  const timer = setInterval(async () => {
    if (busy || control.aborted) return;
    busy = true;
    try {
      const job = await workerReadCurrent(store, input.deckId, input.exportId);
      if (
        job.generation !== input.generation ||
        job.nonce !== input.nonce ||
        !["queued", "running", "canceling"].includes(job.state)
      )
        throw Object.assign(new Error("JOB_REPLACED"), { code: "VIDEO_JOB_REPLACED" });
      if (job.cancelRequestedAt || job.state === "canceling")
        throw Object.assign(new Error("CANCELED"), { code: "VIDEO_CANCELED" });
      if (Date.now() - job.startedAt > VIDEO_DEADLINE_MS)
        throw Object.assign(new Error("DEADLINE"), { code: "VIDEO_DEADLINE" });
      await workerUpdate(
        store,
        input.deckId,
        input.exportId,
        input.generation,
        input.nonce,
        (current) => {
          if (current.cancelRequestedAt || current.state === "canceling")
            fail("VIDEO_CANCELED");
          const now = Date.now();
          if (now - current.startedAt > VIDEO_DEADLINE_MS) fail("VIDEO_DEADLINE");
          return { heartbeatAt: now, state: "running" };
        },
      );
      control.lastHeartbeatAt = Date.now();
    } catch (error) {
      if (finalWorkerErrors.has(error?.code)) {
        control.aborted = error;
        stopOwnedChild(childRef.child);
      } else if (Date.now() - control.lastHeartbeatAt >= HEARTBEAT_GRACE_MS) {
        control.aborted = Object.assign(new Error("WORKER_HEARTBEAT_LOST"), {
          code: "VIDEO_WORKER_LOST",
        });
        stopOwnedChild(childRef.child);
      }
    } finally {
      busy = false;
    }
  }, 1000);
  timer.unref?.();
  return () => clearInterval(timer);
}

export async function runVideoWorker(argv = process.argv.slice(2), dependencies = {}) {
  const probe = dependencies.probe ?? probeFFmpeg,
    launch = dependencies.launch ?? spawn,
    checkRenderer = dependencies.ensureWorkerStillCurrent ?? ensureWorkerStillCurrent;
  const input = cliArguments(argv),
    workspace = process.env.CREWX_WORKSPACE_ROOT;
  if (typeof workspace !== "string" || !isAbsolute(workspace))
    fail("VIDEO_WORKER_INPUT_INVALID");
  const store = new Store(workspace),
    initial = await workerReadCurrent(store, input.deckId, input.exportId);
  if (
    initial.generation !== input.generation ||
    initial.nonce !== input.nonce ||
    !["queued", "running", "canceling"].includes(initial.state)
  )
    return;
  let control = { aborted: null },
    childRef = { child: null },
    stopMonitor = () => {},
    failureStage = "validating",
    attemptDir = join(
      store.root,
      "decks",
      input.deckId,
      "video-jobs",
      "attempts",
      input.exportId,
      initial.attemptName,
    );
  try {
    if (initial.cancelRequestedAt || initial.state === "canceling") fail("VIDEO_CANCELED");
    if (Date.now() - initial.startedAt > VIDEO_DEADLINE_MS) fail("VIDEO_DEADLINE");
    failureStage = "renderer_check";
    if ((await checkRenderer()) !== initial.rendererVersion)
      fail("VIDEO_RENDERER_CHANGED");
    failureStage = "ffmpeg_probe";
    const executable = await probe();
    if (executable !== initial.ffmpegPath) fail("FFMPEG_UNAVAILABLE");
    failureStage = "snapshot";
    const snapshot = await readAttemptSnapshot(
      store,
      input.deckId,
      input.exportId,
      input.generation,
      input.nonce,
    );
    snapshot.plan = createFramePlan(snapshot.deck.slides, VIDEO_FPS);
    await heartbeatUpdate(
      store,
      input,
      (current) => {
        if (current.cancelRequestedAt || current.state === "canceling") fail("VIDEO_CANCELED");
        if (Date.now() - current.startedAt > VIDEO_DEADLINE_MS) fail("VIDEO_DEADLINE");
        return { state: "running", phase: "preparing", heartbeatAt: Date.now(), workerPid: process.pid };
      },
      control,
    );
    failureStage = "rendering";
    const output = join(attemptDir, "encoded.mp4.part"),
      ffmpeg = startFfmpeg(
        executable,
        output,
        snapshot.plan.framesTotal,
        control,
        launch,
      );
    childRef.child = ffmpeg.child;
    stopMonitor = await monitorWorker(store, input, control, childRef);
    const rendered = await renderFrames(store, input, snapshot, ffmpeg.child, control);
    if (control.aborted) throw control.aborted;
    ffmpeg.child.stdin.end();
    failureStage = "encoding";
    await updateProgress(store, input, rendered.framesDone, rendered.maxFrameRenderMs, "encoding", control);
    const result = await ffmpeg.closed;
    childRef.child = null;
    if (result.error || result.signal || result.code !== 0) {
      // Stderr is deliberately bounded and never returned because it may contain local paths.
      void ffmpeg.getStderr();
      fail("VIDEO_ENCODE_FAILED");
    }
    const outputStat = await stat(output);
    if (!outputStat.isFile() || outputStat.size < 12 || outputStat.size > VIDEO_MAX_OUTPUT_BYTES)
      fail("VIDEO_OUTPUT_INVALID");
    await heartbeatUpdate(
      store,
      input,
      (current) => {
        if (current.cancelRequestedAt || current.state === "canceling") fail("VIDEO_CANCELED");
        if (Date.now() - current.startedAt > VIDEO_DEADLINE_MS) fail("VIDEO_DEADLINE");
        return { state: "running", phase: "encoding", framesDone: rendered.framesDone, heartbeatAt: Date.now() };
      },
      control,
    );
    failureStage = "publishing";
    await workerPublish(
      store,
      input.deckId,
      input.exportId,
      input.generation,
      input.nonce,
      attemptDir,
      rendered,
      checkRenderer,
    );
    await rm(attemptDir, { recursive: true, force: true });
  } catch (error) {
    if (childRef.child) stopOwnedChild(childRef.child);
    const cause = control.aborted ?? error,
      code = asVideoError(cause),
      state = code === "VIDEO_CANCELED" ? "canceled" : "failed";
    await workerFinish(
      store,
      input.deckId,
      input.exportId,
      input.generation,
      input.nonce,
      state,
      code,
      {
        stage: failureStage,
        kind: /^[A-Z0-9_]{1,32}$/u.test(cause?.code ?? "")
          ? cause.code
          : /^[A-Z][A-Za-z0-9]{0,31}$/u.test(cause?.name ?? "")
            ? cause.name.toUpperCase()
            : "UNKNOWN",
      },
    ).catch(() => {});
  } finally {
    stopMonitor();
  }
}

const invokedDirectly = process.argv[1]?.split(/[\\/]/u).at(-1) === "video-worker.mjs";
if (invokedDirectly) {
  runVideoWorker().catch(() => {
    process.exitCode = 1;
  });
}
