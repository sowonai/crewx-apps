import { spawn } from "node:child_process";
import { constants as fsConstants, createReadStream } from "node:fs";
import {
  access,
  link,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { basename, dirname, join, resolve, sep, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { fail, id, validateDeck, canonicalizeDeck } from "./model.mjs";
import { hash } from "./store.mjs";
import {
  VIDEO_FPS,
  VIDEO_HEIGHT,
  VIDEO_MAX_SLIDES,
  VIDEO_MAX_TOTAL_MS,
  VIDEO_WIDTH,
  createFramePlan,
} from "./video-renderer.mjs";

export const VIDEO_HEARTBEAT_MS = 1000;
export const VIDEO_STALE_MS = 60000;
export const VIDEO_DEADLINE_MS = 10 * 60 * 1000;
export const VIDEO_LOCK_LEASE_MS = 30000;
export const VIDEO_LOCK_RENEW_MS = 1000;
export const VIDEO_MAX_ASSET_BYTES = 100 * 1024 * 1024;
export const VIDEO_MAX_OUTPUT_BYTES = 512 * 1024 * 1024;
const JOB_ID = (exportId) => `job-${exportId}`;
const exportIdPattern = /^video-r([1-9][0-9]*)-([a-f0-9]{12})$/;
const validDeckId = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const activeStates = new Set(["queued", "running", "canceling"]);
const terminalStates = new Set(["done", "failed", "canceled"]);
const ownDir = dirname(fileURLToPath(import.meta.url));

export function rendererDirectory() {
  return basename(ownDir) === "dist" ? ownDir : resolve(ownDir, "../dist");
}

export function workerEntry() {
  return join(rendererDirectory(), "video-worker.mjs");
}

export function ffmpegCandidates(platform = process.platform) {
  if (platform === "darwin")
    return [
      "/opt/homebrew/bin/ffmpeg",
      "/usr/local/bin/ffmpeg",
      "/usr/bin/ffmpeg",
    ];
  if (platform === "linux")
    return ["/usr/bin/ffmpeg", "/usr/local/bin/ffmpeg"];
  if (platform === "win32")
    return [
      win32.join("C:", "Program Files", "ffmpeg", "bin", "ffmpeg.exe"),
      win32.join("C:", "ffmpeg", "bin", "ffmpeg.exe"),
    ];
  return [];
}

function probeProcess(executable, args, timeoutMs = 2500) {
  return new Promise((resolveProbe) => {
    let child,
      settled = false,
      output = "";
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveProbe(result);
    };
    const timer = setTimeout(() => {
      try {
        child?.kill("SIGKILL");
      } catch {}
      finish({ error: "timeout", output });
    }, timeoutMs);
    try {
      child = spawn(executable, args, {
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const collect = (chunk) => {
        if (output.length < 96 * 1024)
          output += chunk.toString("utf8").slice(0, 96 * 1024 - output.length);
      };
      child.stdout?.on("data", collect);
      child.stderr?.on("data", collect);
      child.once("error", (error) => finish({ error: error.code ?? "error", output }));
      child.once("close", (code, signal) =>
        finish({ code, signal, output }),
      );
    } catch (error) {
      finish({ error: error.code ?? "error", output });
    }
  });
}

/** Uses only fixed absolute OS candidates and an executable-only bounded probe. */
export async function probeFFmpeg(
  platform = process.platform,
  candidates = ffmpegCandidates(platform),
) {
  let executable = null;
  for (const candidate of candidates) {
    try {
      const resolved = await realpath(candidate),
        file = await stat(resolved);
      if (!file.isFile()) continue;
      if (platform !== "win32") await access(resolved, fsConstants.X_OK);
      executable = resolved;
      break;
    } catch {}
  }
  if (!executable) fail("FFMPEG_UNAVAILABLE");
  const result = await probeProcess(executable, ["-hide_banner", "-encoders"]);
  if (result.error || result.signal || result.code !== 0) fail("FFMPEG_UNAVAILABLE");
  if (!/\blibx264\b/u.test(result.output)) fail("FFMPEG_NO_H264");
  return executable;
}

function paths(store, deckId, exportId) {
  const deckDir = join(store.root, "decks", deckId),
    jobsDir = join(deckDir, "video-jobs");
  return {
    deckDir,
    jobsDir,
    lockDir: join(jobsDir, ".lock"),
    jobFile: join(jobsDir, exportId + ".json"),
    latestFile: join(jobsDir, "latest.json"),
    attemptsDir: join(jobsDir, "attempts", exportId),
    exportDir: join(deckDir, "exports", "video"),
    finalFile: join(deckDir, "exports", "video", exportId + ".mp4"),
    sidecarFile: join(deckDir, "exports", "video", exportId + ".json"),
  };
}

function safeName(name) {
  if (typeof name !== "string" || !/^[A-Za-z0-9_.-]{1,160}$/u.test(name))
    fail("PATH_INVALID");
  return name;
}

async function assertDir(directory) {
  let st;
  try {
    st = await lstat(directory);
  } catch (error) {
    if (error.code === "ENOENT") fail("VIDEO_NOT_FOUND");
    throw error;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) fail("PATH_INVALID");
  return directory;
}

async function assertNoSymlinkAncestors(directory) {
  let current = resolve(directory);
  for (;;) {
    const st = await lstat(current);
    if (st.isSymbolicLink()) fail("PATH_INVALID");
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

async function ensureSubdir(base, ...parts) {
  let current = base;
  await assertDir(current);
  for (const part of parts) {
    if (part === "." || part === ".." || part.includes(sep)) fail("PATH_INVALID");
    current = join(current, part);
    try {
      await mkdir(current);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    await assertDir(current);
  }
  return current;
}

async function existingSubdir(base, ...parts) {
  let current = base;
  await assertDir(current);
  for (const part of parts) {
    if (part === "." || part === ".." || part.includes(sep)) fail("PATH_INVALID");
    current = join(current, part);
    await assertDir(current);
  }
  return current;
}

async function assertFile(directory, filename, { allowMissing = false } = {}) {
  const file = join(directory, safeName(filename));
  try {
    const st = await lstat(file);
    if (st.isSymbolicLink() || !st.isFile()) fail("PATH_INVALID");
  } catch (error) {
    if (error.code === "ENOENT" && allowMissing) return file;
    if (error.code === "ENOENT") fail("VIDEO_NOT_FOUND");
    throw error;
  }
  return file;
}

async function atomicWrite(directory, filename, bytes, { noClobber = false } = {}) {
  const target = await assertFile(directory, filename, { allowMissing: true }),
    temp = join(directory, `.tmp-${randomUUID()}`);
  try {
    await writeFile(temp, bytes, { flag: "wx" });
    if (noClobber) {
      await link(temp, target);
      await unlink(temp);
    } else await rename(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
  return target;
}

async function writeJson(directory, filename, value, options) {
  return atomicWrite(directory, filename, JSON.stringify(value), options);
}

async function readJsonFile(directory, filename, { allowMissing = false } = {}) {
  const path = await assertFile(directory, filename, { allowMissing });
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT" && allowMissing) return null;
    if (error instanceof SyntaxError) fail("VIDEO_METADATA_INVALID");
    throw error;
  }
}

async function hashFile(file) {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest("hex");
}

async function hasFtyp(file) {
  let bytes = Buffer.alloc(0);
  for await (const chunk of createReadStream(file, { start: 0, end: 11 }))
    bytes = Buffer.concat([bytes, chunk]);
  return bytes.length >= 8 && bytes.toString("ascii", 4, 8) === "ftyp";
}

async function readLockOwner(directory) {
  try {
    return JSON.parse(await readFile(join(directory, "owner.json"), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}

function lockLeaseName(token) {
  return `lease-${token}.json`;
}

async function lockOwnerMatches(lockDir, token) {
  return (await readLockOwner(lockDir))?.token === token;
}

async function lockLeaseIsStale(lockDir, owner, staleMs) {
  const st = await lstat(lockDir).catch(() => null);
  if (!st) return false;
  if (st.isSymbolicLink() || !st.isDirectory()) fail("PATH_INVALID");
  if (!owner) return Date.now() - st.mtimeMs > staleMs;
  if (typeof owner.token !== "string") return false;
  try {
    const lease = JSON.parse(
      await readFile(join(lockDir, lockLeaseName(owner.token)), "utf8"),
    );
    return (
      lease?.token === owner.token &&
      Number.isSafeInteger(lease.heartbeatAt) &&
      Date.now() - lease.heartbeatAt > staleMs
    );
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError)
      return Date.now() - (owner.createdAt ?? st.mtimeMs) > staleMs;
    throw error;
  }
}

async function reclaimExpiredLock(lockDir, staleMs) {
  const owner = await readLockOwner(lockDir);
  if (!(await lockLeaseIsStale(lockDir, owner, staleMs))) return false;
  // Recheck after a short grace so a just-renewed lease is not reclaimed from a
  // stale read. The rename is the ownership transition; cleanup only touches
  // the uniquely renamed old directory, never the successor's lock path.
  await new Promise((resolveWait) => setTimeout(resolveWait, 25));
  const latestOwner = await readLockOwner(lockDir);
  if (
    (latestOwner?.token ?? null) !== (owner?.token ?? null) ||
    !(await lockLeaseIsStale(lockDir, latestOwner, staleMs))
  )
    return false;
  const tombstone = `${lockDir}.expired-${randomUUID()}`;
  try {
    await rename(lockDir, tombstone);
  } catch (error) {
    if (["ENOENT", "EEXIST", "ENOTEMPTY"].includes(error.code)) return false;
    throw error;
  }
  const movedOwner = await readLockOwner(tombstone);
  const movedIsStale = await lockLeaseIsStale(tombstone, movedOwner, staleMs);
  if (
    (movedOwner?.token ?? null) !== (owner?.token ?? null) ||
    !movedIsStale
  ) {
    // A concurrent clean release/reacquire changed the directory between the
    // lease check and rename. Restore it when the lock path is still vacant.
    try {
      await rename(tombstone, lockDir);
    } catch {
      // Keep the moved directory intact if another owner has already acquired
      // the path. Never delete a directory whose owner is not ours.
    }
    return false;
  }
  await rm(tombstone, { recursive: true, force: true });
  return true;
}

async function releaseOwnedLock(lockDir, token) {
  if (!(await lockOwnerMatches(lockDir, token))) return false;
  const tombstone = `${lockDir}.released-${randomUUID()}`;
  try {
    await rename(lockDir, tombstone);
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
  const owner = await readLockOwner(tombstone);
  if (owner?.token !== token) {
    try {
      await rename(tombstone, lockDir);
    } catch {
      // Preserve an unexpected directory rather than touching a successor.
    }
    return false;
  }
  await rm(tombstone, { recursive: true, force: true });
  return true;
}

export async function withLock(lockDir, owner, operation, options = {}) {
  const token = randomUUID(),
    timeoutMs = options.timeoutMs ?? 5000,
    staleMs = options.staleMs ?? VIDEO_LOCK_LEASE_MS,
    renewMs = options.renewMs ?? VIDEO_LOCK_RENEW_MS,
    deadline = Date.now() + timeoutMs;
  let acquired = false,
    fence = Date.now();
  while (!acquired) {
    try {
      await mkdir(lockDir);
      acquired = true;
      const createdAt = Date.now(),
        ownerRecord = {
          ...owner,
          token,
          pid: process.pid,
          createdAt,
          fence,
        };
      // noClobber prevents an initializer delayed after stale-lock recovery
      // from replacing the successor's owner record.
      await atomicWrite(
        lockDir,
        "owner.json",
        JSON.stringify(ownerRecord),
        { noClobber: true },
      );
      await atomicWrite(
        lockDir,
        lockLeaseName(token),
        JSON.stringify({ token, heartbeatAt: createdAt }),
        { noClobber: true },
      );
    } catch (error) {
      if (acquired) {
        await releaseOwnedLock(lockDir, token).catch(() => {});
        if (error.code === "EEXIST") fail("VIDEO_LOCK_LOST");
        throw error;
      }
      if (error.code !== "EEXIST") throw error;
      const st = await lstat(lockDir).catch(() => null);
      if (st && (st.isSymbolicLink() || !st.isDirectory())) fail("PATH_INVALID");
      await reclaimExpiredLock(lockDir, staleMs).catch((reclaimError) => {
        if (reclaimError.code !== "VIDEO_NOT_FOUND") throw reclaimError;
        return false;
      });
      if (Date.now() >= deadline) fail("VIDEO_BUSY");
      await new Promise((resolveWait) => setTimeout(resolveWait, 25));
    }
  }

  let renewing = false;
  const leaseTimer = setInterval(async () => {
    if (renewing) return;
    renewing = true;
    try {
      if (!(await lockOwnerMatches(lockDir, token))) return;
      await atomicWrite(
        lockDir,
        lockLeaseName(token),
        JSON.stringify({ token, heartbeatAt: Date.now() }),
      );
    } catch {
      // The guarded operation will observe a lost lease at its next durable
      // write. A transient refresh error alone never changes job state.
    } finally {
      renewing = false;
    }
  }, renewMs);
  leaseTimer.unref?.();
  const guard = {
    token,
    fence,
    assertOwned: async () => {
      if (!(await lockOwnerMatches(lockDir, token))) fail("VIDEO_LOCK_LOST");
    },
  };
  try {
    return await operation(guard);
  } finally {
    clearInterval(leaseTimer);
    await releaseOwnedLock(lockDir, token);
  }
}

async function existingDeckDirectory(store, deckId) {
  id(deckId);
  const root = store.root;
  try {
    await assertNoSymlinkAncestors(root);
    await assertDir(root);
    await assertDir(join(root, "decks"));
    return await assertDir(join(root, "decks", deckId));
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "VIDEO_NOT_FOUND")
      fail("DECK_NOT_FOUND");
    throw error;
  }
}

async function preparePaths(store, deckId, create) {
  const deckDir = create
      ? await store.dir(deckId)
      : await existingDeckDirectory(store, deckId),
    p = paths(store, deckId, "video-r1-000000000000");
  if (create) {
    await ensureSubdir(deckDir, "video-jobs");
    await ensureSubdir(deckDir, "exports", "video");
  } else {
    await existingSubdir(deckDir, "video-jobs").catch((error) => {
      if (error.code === "VIDEO_NOT_FOUND") fail("VIDEO_NOT_FOUND");
      throw error;
    });
    await existingSubdir(deckDir, "exports", "video").catch((error) => {
      if (error.code === "VIDEO_NOT_FOUND") return;
      throw error;
    });
  }
  return { ...p, deckDir, jobsDir: join(deckDir, "video-jobs"), exportDir: join(deckDir, "exports", "video") };
}

async function loadJob(pathsForJob, exportId, allowMissing = false) {
  return readJsonFile(pathsForJob.jobsDir, exportId + ".json", { allowMissing });
}

async function quarantineJobMetadata(jobsDir, filename) {
  const quarantineDir = await ensureSubdir(jobsDir, "quarantine"),
    source = await assertFile(jobsDir, filename),
    targetName = `${filename}.${Date.now()}-${randomUUID()}.invalid`;
  await rename(source, join(quarantineDir, targetName));
}

async function allJobs(jobsDir, { quarantineInvalid = false, skipInvalid = false } = {}) {
  let names;
  try {
    names = await readdir(jobsDir);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const out = [];
  for (const name of names.filter((x) => exportIdPattern.test(x.replace(/\.json$/u, "")) && x.endsWith(".json"))) {
    const exportId = name.slice(0, -5);
    let job;
    try {
      job = await readJsonFile(jobsDir, name);
      if (job?.exportId !== exportId || !validDeckId.test(job.deckId ?? ""))
        fail("VIDEO_METADATA_INVALID");
    } catch (error) {
      if (!["VIDEO_METADATA_INVALID", "VIDEO_NOT_FOUND"].includes(error.code))
        throw error;
      if (quarantineInvalid && error.code === "VIDEO_METADATA_INVALID")
        await quarantineJobMetadata(jobsDir, name);
      if (skipInvalid || quarantineInvalid) continue;
      throw error;
    }
    out.push(job);
  }
  return out;
}

function frameInfo(deck) {
  if (deck.slides.length > VIDEO_MAX_SLIDES) fail("VIDEO_LIMIT_SLIDES");
  let plan;
  try {
    plan = createFramePlan(deck.slides, VIDEO_FPS);
  } catch (error) {
    fail(error.message === "TIMING_INVALID" ? "TIMING_INVALID" : "VIDEO_PLAN_INVALID");
  }
  if (plan.totalMs > VIDEO_MAX_TOTAL_MS) fail("VIDEO_LIMIT_DURATION");
  return plan;
}

async function verifyOutput(store, deckId, job, pathsForJob) {
  if (job.state !== "done") return null;
  const file = await assertFile(pathsForJob.exportDir, job.exportId + ".mp4"),
    sidecar = await readJsonFile(pathsForJob.exportDir, job.exportId + ".json"),
    st = await stat(file);
  if (
    sidecar.exportId !== job.exportId ||
    sidecar.deckId !== deckId ||
    sidecar.version !== job.version ||
    sidecar.revision !== job.revision ||
    sidecar.rendererVersion !== job.rendererVersion ||
    sidecar.width !== VIDEO_WIDTH ||
    sidecar.height !== VIDEO_HEIGHT ||
    sidecar.fps !== VIDEO_FPS ||
    sidecar.framesTotal !== job.framesTotal ||
    sidecar.totalMs !== job.totalMs ||
    sidecar.size !== st.size ||
    !Number.isSafeInteger(st.size) ||
    st.size < 12 ||
    st.size > VIDEO_MAX_OUTPUT_BYTES
  )
    fail("VIDEO_OUTPUT_INVALID");
  if (!(await hasFtyp(file)) || (await hashFile(file)) !== sidecar.hash)
    fail("VIDEO_OUTPUT_INVALID");
  return {
    location: `apps/crewx-slide/data/decks/${deckId}/exports/video/${job.exportId}.mp4`,
    size: st.size,
    hash: sidecar.hash,
  };
}

const recoverableOutputErrors = new Set([
  "VIDEO_NOT_FOUND",
  "VIDEO_METADATA_INVALID",
  "VIDEO_OUTPUT_INVALID",
]);

async function inspectOutput(store, deckId, job, pathsForJob) {
  try {
    return { output: await verifyOutput(store, deckId, job, pathsForJob) };
  } catch (error) {
    if (!recoverableOutputErrors.has(error.code)) throw error;
    return { output: null, errorCode: error.code };
  }
}

function publicJob(job, output = null) {
  const result = {
    deckId: job.deckId,
    jobId: job.jobId,
    exportId: job.exportId,
    state: job.state,
    phase: job.phase ?? null,
    revision: job.revision,
    version: job.version,
    framesDone: job.framesDone ?? 0,
    framesTotal: job.framesTotal,
    totalMs: job.totalMs,
    width: VIDEO_WIDTH,
    height: VIDEO_HEIGHT,
    fps: VIDEO_FPS,
    startedAt: job.startedAt,
    updatedAt: job.updatedAt,
    elapsedMs: Math.max(0, (job.finishedAt ?? Date.now()) - job.startedAt),
    maxFrameRenderMs: job.maxFrameRenderMs ?? 0,
  };
  if (job.errorCode) result.errorCode = job.errorCode;
  if (job.state === "done" && output) {
    result.location = output.location;
    result.size = output.size;
  }
  return result;
}

export async function rendererVersion(directory = rendererDirectory()) {
  const manifestFile = join(directory, "video-worker.json"),
    workerFile = join(directory, "video-worker.mjs");
  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestFile, "utf8"));
    const bytes = await readFile(workerFile),
      actual = createHash("sha256").update(bytes).digest("hex");
    if (actual !== manifest.rendererVersion) fail("VIDEO_RENDERER_UNAVAILABLE");
  } catch {
    fail("VIDEO_RENDERER_UNAVAILABLE");
  }
  if (!/^[a-f0-9]{64}$/u.test(manifest.rendererVersion ?? ""))
    fail("VIDEO_RENDERER_UNAVAILABLE");
  return manifest.rendererVersion;
}

function computedExportId(version, revision, renderer) {
  const digest = createHash("sha256")
    .update(`${version}:${renderer}`)
    .digest("hex")
    .slice(0, 12);
  return `video-r${revision}-${digest}`;
}

function workspaceJobLock(store) {
  return join(store.root, "video-jobs", ".lock");
}

async function activeWorkspaceJobs(store) {
  const deckRoot = join(store.root, "decks");
  let deckNames;
  try {
    await assertDir(deckRoot);
    deckNames = await readdir(deckRoot);
  } catch (error) {
    if (error.code === "VIDEO_NOT_FOUND") return [];
    throw error;
  }
  const active = [];
  for (const deckId of deckNames.filter((x) => validDeckId.test(x))) {
    const jobsDir = join(deckRoot, deckId, "video-jobs");
    try {
      await assertDir(join(deckRoot, deckId));
      await assertDir(jobsDir);
      for (const job of await allJobs(jobsDir, { skipInvalid: true }))
        if (activeStates.has(job.state) && Date.now() - job.heartbeatAt <= VIDEO_STALE_MS)
          active.push(job);
    } catch (error) {
      if (error.code === "VIDEO_NOT_FOUND") continue;
      throw error;
    }
  }
  return active;
}

async function snapshotAssets(store, deckDir, attemptDir, deck) {
  const referenced = new Set(deck.slides.flatMap((slide) => slide.elements.map((element) => element.assetId).filter(Boolean)));
  const assets = deck.assets.filter((entry) => referenced.has(entry.id));
  if (assets.reduce((total, asset) => total + asset.size, 0) > VIDEO_MAX_ASSET_BYTES)
    fail("VIDEO_LIMIT_ASSETS");
  if (!assets.length) return;
  const assetsDir = await ensureSubdir(deckDir, "assets").catch((error) => {
    if (error.code === "VIDEO_NOT_FOUND") fail("ASSET_NOT_FOUND");
    throw error;
  });
  const dest = await ensureSubdir(attemptDir, "assets");
  for (const asset of assets) {
    const filename = `${asset.id}.${asset.extension}`;
    const source = await assertFile(assetsDir, filename).catch((error) => {
      if (error.code === "VIDEO_NOT_FOUND") fail("ASSET_NOT_FOUND");
      throw error;
    });
    const
      bytes = await readFile(source);
    if (hash(bytes) !== asset.hash || bytes.length !== asset.size) fail("ASSET_CHANGED");
    await atomicWrite(dest, filename, bytes, { noClobber: true });
  }
}

async function captureSnapshot(store, deckId, expectedVersion, attemptDir) {
  return store.lock(deckId, async (deckDir) => {
    const current = await store.load(deckId);
    if (current.version !== expectedVersion) fail("DOCUMENT_CHANGED");
    validateDeck(current.deck);
    const plan = frameInfo(current.deck);
    await snapshotAssets(store, deckDir, attemptDir, current.deck);
    const snapshot = {
      deck: canonicalizeDeck(current.deck),
      deckId,
      version: current.version,
      revision: current.deck.revision,
    };
    await atomicWrite(attemptDir, "snapshot.json", JSON.stringify(snapshot));
    return { ...current, plan };
  });
}

async function saveJob(pathsForJob, job, guard) {
  await guard.assertOwned();
  await writeJson(pathsForJob.jobsDir, job.exportId + ".json", job);
  await guard.assertOwned();
}

async function markLost(pathsForJob, job, code, guard, now = Date.now()) {
  const canceled = Boolean(job.cancelRequestedAt) || job.state === "canceling";
  const next = {
    ...job,
    generation: job.generation + 1,
    state: canceled ? "canceled" : "failed",
    phase: null,
    errorCode: canceled ? null : code,
    finishedAt: now,
    updatedAt: now,
  };
  await saveJob(pathsForJob, next, guard);
  await cleanupAttempt(pathsForJob, job).catch(() => {});
  return next;
}

async function cleanupAttempt(pathsForJob, job) {
  if (
    typeof job.attemptName !== "string" ||
    !/^g[1-9][0-9]*-[0-9a-f-]{36}$/u.test(job.attemptName)
  )
    return;
  const root = await existingSubdir(pathsForJob.jobsDir, "attempts", job.exportId).catch((error) => {
    if (error.code === "VIDEO_NOT_FOUND") return null;
    throw error;
  });
  if (!root) return;
  const attempt = join(root, job.attemptName);
  await assertDir(attempt).catch((error) => {
    if (error.code === "VIDEO_NOT_FOUND") return null;
    throw error;
  });
  await rm(attempt, { recursive: true, force: true });
}

async function revealComplete(store, deckId, exportId) {
  if (typeof exportId !== "string" || !exportIdPattern.test(exportId))
    fail("EXPORT_ID_INVALID");
  const pathsForJob = await preparePaths(store, deckId, false),
    job = await loadJob(pathsForJob, exportId);
  if (!job || job.deckId !== deckId) fail("VIDEO_NOT_FOUND");
  const output = await verifyOutput(store, deckId, job, pathsForJob);
  if (!output) fail("VIDEO_NOT_READY");
  return { job, output };
}

export class VideoJobs {
  constructor(store, options = {}) {
    this.store = store;
    this.probe = options.probe ?? probeFFmpeg;
    this.launch = options.launch ?? spawn;
    this.now = options.now ?? Date.now;
    this.workerPath = options.workerPath ?? workerEntry();
    this.staleMs = options.staleMs ?? VIDEO_STALE_MS;
    this.deadlineMs = options.deadlineMs ?? VIDEO_DEADLINE_MS;
    this.lockOptions = {
      ...(options.lockStaleMs === undefined ? {} : { staleMs: options.lockStaleMs }),
      ...(options.lockRenewMs === undefined ? {} : { renewMs: options.lockRenewMs }),
      ...(options.lockTimeoutMs === undefined ? {} : { timeoutMs: options.lockTimeoutMs }),
    };
  }

  async start(deckId, expectedVersion) {
    id(deckId);
    await existingDeckDirectory(this.store, deckId);
    const deckDir = await this.store.dir(deckId);
    await ensureSubdir(deckDir, "exports", "video");
    const jobsDir = await ensureSubdir(deckDir, "video-jobs"),
      renderer = await rendererVersion(),
      wsJobsDir = await ensureSubdir(this.store.root, "video-jobs");
    return withLock(join(wsJobsDir, ".lock"), { kind: "workspace-start" }, async (workspaceGuard) =>
      withLock(join(jobsDir, ".lock"), { kind: "deck-start", deckId }, async (guard) => {
        let jobs = await allJobs(jobsDir, { quarantineInvalid: true }),
          previous = jobs.find((job) => job.version === expectedVersion && job.rendererVersion === renderer);
        if (previous && activeStates.has(previous.state)) {
          const elapsed = this.now() - previous.startedAt,
            stale = this.now() - previous.heartbeatAt > this.staleMs;
          if (elapsed > this.deadlineMs)
            previous = await markLost(paths(this.store, deckId, previous.exportId), previous, "VIDEO_DEADLINE", guard, this.now());
          else if (stale)
            previous = await markLost(paths(this.store, deckId, previous.exportId), previous, "VIDEO_WORKER_LOST", guard, this.now());
          else return publicJob(previous);
        }
        if (previous?.state === "done") {
          const checked = await inspectOutput(
            this.store,
            deckId,
            previous,
            paths(this.store, deckId, previous.exportId),
          );
          if (checked.output) return publicJob(previous, checked.output);
          previous = {
            ...previous,
            state: "failed",
            phase: null,
            errorCode: "VIDEO_OUTPUT_INVALID",
            finishedAt: this.now(),
            updatedAt: this.now(),
          };
          await saveJob(paths(this.store, deckId, previous.exportId), previous, guard);
        }

        jobs = await allJobs(jobsDir, { quarantineInvalid: true });
        for (let job of jobs.filter((entry) => activeStates.has(entry.state))) {
          if (this.now() - job.startedAt > this.deadlineMs)
            job = await markLost(paths(this.store, deckId, job.exportId), job, "VIDEO_DEADLINE", guard, this.now());
          else if (this.now() - job.heartbeatAt > this.staleMs)
            job = await markLost(paths(this.store, deckId, job.exportId), job, "VIDEO_WORKER_LOST", guard, this.now());
          else fail("VIDEO_JOB_ACTIVE");
        }

        if ((await activeWorkspaceJobs(this.store)).length >= 2)
          fail("VIDEO_WORKSPACE_BUSY");

        const current = await this.store.load(deckId);
        if (current.version !== expectedVersion) fail("DOCUMENT_CHANGED");
        const plan = frameInfo(current.deck),
          exportId = computedExportId(current.version, current.deck.revision, renderer),
          existing = jobs.find((entry) => entry.exportId === exportId);
        if (existing?.state === "done") {
          const checked = await inspectOutput(
            this.store,
            deckId,
            existing,
            paths(this.store, deckId, exportId),
          );
          if (checked.output) return publicJob(existing, checked.output);
          await saveJob(
            paths(this.store, deckId, exportId),
            {
              ...existing,
              state: "failed",
              phase: null,
              errorCode: "VIDEO_OUTPUT_INVALID",
              finishedAt: this.now(),
              updatedAt: this.now(),
            },
            guard,
          );
        }

        const executable = await this.probe(),
          generation = (existing?.generation ?? 0) + 1,
          nonce = randomUUID(),
          attemptName = `g${generation}-${nonce}`,
          attemptDir = await ensureSubdir(jobsDir, "attempts", exportId, attemptName),
          captured = await captureSnapshot(this.store, deckId, expectedVersion, attemptDir).catch(async (error) => {
            await cleanupAttempt(paths(this.store, deckId, exportId), { exportId, attemptName }).catch(() => {});
            throw error;
          }),
          now = this.now(),
          startedAt = now,
          job = {
            deckId,
            jobId: JOB_ID(exportId),
            exportId,
            version: captured.version,
            revision: captured.deck.revision,
            rendererVersion: renderer,
            generation,
            nonce,
            attemptName,
            ffmpegPath: executable,
            state: "queued",
            phase: "preparing",
            framesDone: 0,
            framesTotal: plan.framesTotal,
            totalMs: plan.totalMs,
            startedAt,
            heartbeatAt: now,
            updatedAt: now,
            maxFrameRenderMs: 0,
          };
        let workerSpawned = false,
          worker;
        try {
          await saveJob(paths(this.store, deckId, exportId), job, guard);
          await guard.assertOwned();
          await writeJson(jobsDir, "latest.json", { exportId });
          await guard.assertOwned();
          await workspaceGuard.assertOwned();
          worker = this.launch(process.execPath, [
            this.workerPath,
            deckId,
            exportId,
            String(generation),
            nonce,
          ], {
            cwd: resolve(this.store.root, "../../.."),
            detached: true,
            shell: false,
            windowsHide: true,
            stdio: "ignore",
            env: {
              CREWX_WORKSPACE_ROOT: resolve(this.store.root, "../../.."),
              ...(process.env.ELECTRON_RUN_AS_NODE
                ? { ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE }
                : process.versions.electron
                  ? { ELECTRON_RUN_AS_NODE: "1" }
                  : {}),
            },
          });
          await new Promise((resolveSpawn, rejectSpawn) => {
            const timer = setTimeout(() => {
              try { worker.kill("SIGTERM"); } catch {}
              rejectSpawn(Object.assign(new Error("WORKER_START_TIMEOUT"), { code: "WORKER_START_TIMEOUT" }));
            }, 3000);
            worker.once("spawn", () => {
              clearTimeout(timer);
              worker.unref();
              workerSpawned = true;
              resolveSpawn();
            });
            worker.once("error", (error) => { clearTimeout(timer); rejectSpawn(error); });
          });
        } catch (error) {
          if (!workerSpawned) {
            const currentJob = await loadJob(paths(this.store, deckId, exportId), exportId, true).catch(() => null);
            if (
              currentJob?.generation === generation &&
              currentJob.nonce === nonce &&
              activeStates.has(currentJob.state)
            ) {
              await saveJob(paths(this.store, deckId, exportId), {
                ...currentJob,
                state: "failed",
                phase: null,
                generation: generation + 1,
                errorCode: "VIDEO_WORKER_START_FAILED",
                finishedAt: this.now(),
                updatedAt: this.now(),
              }, guard).catch(() => {});
            }
            await cleanupAttempt(paths(this.store, deckId, exportId), { exportId, attemptName }).catch(() => {});
          }
          if (error.code === "WORKER_START_TIMEOUT") fail("VIDEO_WORKER_START_FAILED");
          throw error;
        }
        return publicJob(job);
      }, this.lockOptions),
      this.lockOptions,
    );
  }

  async status(deckId, exportId = undefined) {
    id(deckId);
    if (exportId !== undefined && (typeof exportId !== "string" || !exportIdPattern.test(exportId)))
      fail("EXPORT_ID_INVALID");
    const deckDir = await existingDeckDirectory(this.store, deckId),
      jobsDir = join(deckDir, "video-jobs");
    try {
      await assertDir(jobsDir);
    } catch (error) {
      if (error.code === "VIDEO_NOT_FOUND")
        return { deckId, state: "none", phase: null, framesDone: 0, framesTotal: 0, elapsedMs: 0, updatedAt: null, upToDate: false };
      throw error;
    }
    let current = await withLock(join(jobsDir, ".lock"), { kind: "status", deckId }, async (guard) => {
      const latest = exportId ? { exportId } : await readJsonFile(jobsDir, "latest.json", { allowMissing: true });
      if (!latest?.exportId) return { deckId, state: "none", phase: null, framesDone: 0, framesTotal: 0, elapsedMs: 0, updatedAt: null, upToDate: false };
      if (!exportIdPattern.test(latest.exportId)) fail("VIDEO_METADATA_INVALID");
      let job;
      try {
        job = await loadJob(paths(this.store, deckId, latest.exportId), latest.exportId, true);
      } catch (error) {
        if (error.code !== "VIDEO_METADATA_INVALID") throw error;
        await quarantineJobMetadata(jobsDir, `${latest.exportId}.json`);
        return {
          deckId,
          jobId: JOB_ID(latest.exportId),
          exportId: latest.exportId,
          state: "failed",
          phase: null,
          framesDone: 0,
          framesTotal: 0,
          elapsedMs: 0,
          updatedAt: this.now(),
          upToDate: false,
          errorCode: "VIDEO_METADATA_INVALID",
        };
      }
      if (!job || job.deckId !== deckId) fail("VIDEO_NOT_FOUND");
      let current = job;
      if (activeStates.has(job.state)) {
        if (this.now() - job.startedAt > this.deadlineMs)
          current = await markLost(paths(this.store, deckId, job.exportId), job, "VIDEO_DEADLINE", guard, this.now());
        else if (this.now() - job.heartbeatAt > this.staleMs)
          current = await markLost(paths(this.store, deckId, job.exportId), job, "VIDEO_WORKER_LOST", guard, this.now());
      }
      return current;
    }, this.lockOptions);

    if (current.state === "none" || current.errorCode === "VIDEO_METADATA_INVALID")
      return current;
    let output = null,
      outputError = null;
    if (current.state === "done") {
      const checked = await inspectOutput(
        this.store,
        deckId,
        current,
        paths(this.store, deckId, current.exportId),
      );
      output = checked.output;
      outputError = checked.errorCode;
    }
    if (outputError) {
      current = await withLock(
        join(jobsDir, ".lock"),
        { kind: "status-output-repair", deckId, exportId: current.exportId },
        async (guard) => {
          const latest = await loadJob(
            paths(this.store, deckId, current.exportId),
            current.exportId,
            true,
          );
          if (
            !latest ||
            latest.state !== "done" ||
            latest.generation !== current.generation ||
            latest.nonce !== current.nonce
          )
            return latest ?? current;
          const failed = {
            ...latest,
            state: "failed",
            phase: null,
            errorCode: "VIDEO_OUTPUT_INVALID",
            finishedAt: this.now(),
            updatedAt: this.now(),
          };
          await saveJob(paths(this.store, deckId, current.exportId), failed, guard);
          return failed;
        },
        this.lockOptions,
      );
      output = null;
    }
    const result = publicJob(current, output);
    try {
      result.upToDate = (await this.store.load(deckId)).version === current.version;
    } catch {
      result.upToDate = false;
    }
    return result;
  }

  async cancel(deckId, exportId) {
    id(deckId);
    if (typeof exportId !== "string" || !exportIdPattern.test(exportId)) fail("EXPORT_ID_INVALID");
    const deckDir = await existingDeckDirectory(this.store, deckId),
      jobsDir = await existingSubdir(deckDir, "video-jobs");
    return withLock(join(jobsDir, ".lock"), { kind: "cancel", deckId, exportId }, async (guard) => {
      let job = await loadJob(paths(this.store, deckId, exportId), exportId, true);
      if (!job || job.deckId !== deckId) fail("VIDEO_NOT_FOUND");
      if (job.state === "done") return publicJob(job, await verifyOutput(this.store, deckId, job, paths(this.store, deckId, exportId)));
      if (job.state === "canceled" || job.state === "failed") return publicJob(job);
      const now = this.now(),
        next = { ...job, state: "canceling", cancelRequestedAt: job.cancelRequestedAt ?? now, updatedAt: now };
      await saveJob(paths(this.store, deckId, exportId), next, guard);
      if (
        now - job.startedAt > this.deadlineMs ||
        now - job.heartbeatAt > this.staleMs
      )
        job = await markLost(
          paths(this.store, deckId, exportId),
          next,
          job.cancelRequestedAt ? "VIDEO_WORKER_LOST" : "VIDEO_DEADLINE",
          guard,
          now,
        );
      else job = next;
      return publicJob(job);
    }, this.lockOptions);
  }

  async reveal(deckId, exportId, requestReveal) {
    const { job, output } = await revealComplete(this.store, deckId, exportId),
      file = join(this.store.root, "decks", deckId, "exports", "video", exportId + ".mp4");
    const { revealCommand, requestReveal: defaultRequest } = await import("./reveal-export.mjs");
    await (requestReveal ?? defaultRequest)(revealCommand(file));
    return {
      deckId,
      exportId,
      opened: true,
      fileManager: process.platform === "darwin" ? "Finder" : process.platform === "win32" ? "Explorer" : "File Manager",
      location: output.location,
      size: output.size,
      revision: job.revision,
      version: job.version,
    };
  }
}

export async function workerReadCurrent(store, deckId, exportId) {
  const p = paths(store, deckId, exportId);
  await existingDeckDirectory(store, deckId);
  await existingSubdir(p.deckDir, "video-jobs");
  return loadJob(p, exportId);
}

export async function workerUpdate(store, deckId, exportId, generation, nonce, update) {
  const p = await preparePaths(store, deckId, true);
  return withLock(p.lockDir, { kind: "worker", deckId, exportId, generation, nonce }, async (guard) => {
    const current = await loadJob(p, exportId);
    if (
      current.generation !== generation ||
      current.nonce !== nonce ||
      !activeStates.has(current.state)
    )
      fail("VIDEO_JOB_REPLACED");
    const next = await update(current);
    await saveJob(p, { ...current, ...next, updatedAt: Date.now() }, guard);
    return { ...current, ...next };
  });
}

async function quarantineOutputArtifact(p, filename) {
  const source = await assertFile(p.exportDir, filename, { allowMissing: true });
  let info;
  try {
    info = await lstat(source);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (info.isSymbolicLink() || !info.isFile()) fail("PATH_INVALID");
  const quarantine = await ensureSubdir(p.exportDir, "quarantine"),
    target = join(
      quarantine,
      `${filename}.${Date.now()}-${randomUUID()}.invalid`,
    );
  await rename(source, target);
  return target;
}

async function assertPublishAttempt(p, exportId, generation, nonce, guard) {
  await guard.assertOwned();
  const current = await loadJob(p, exportId);
  if (
    current.generation !== generation ||
    current.nonce !== nonce ||
    !activeStates.has(current.state) ||
    current.cancelRequestedAt ||
    current.state === "canceling"
  )
    fail(current.cancelRequestedAt || current.state === "canceling" ? "VIDEO_CANCELED" : "VIDEO_JOB_REPLACED");
}

export async function workerPublish(store, deckId, exportId, generation, nonce, attemptDir, details, checkRenderer) {
  const p = await preparePaths(store, deckId, true);
  return withLock(p.lockDir, { kind: "publish", deckId, exportId, generation, nonce }, async (guard) => {
    const current = await loadJob(p, exportId);
    if (
      current.generation !== generation ||
      current.nonce !== nonce ||
      !activeStates.has(current.state)
    )
      fail("VIDEO_JOB_REPLACED");
    if (current.cancelRequestedAt || current.state === "canceling") fail("VIDEO_CANCELED");
    if (Date.now() - current.startedAt > VIDEO_DEADLINE_MS) fail("VIDEO_DEADLINE");
    if ((await checkRenderer()) !== current.rendererVersion) fail("VIDEO_RENDERER_CHANGED");
    const part = await assertFile(attemptDir, "encoded.mp4.part"),
      partStat = await stat(part),
      outputHash = await hashFile(part),
      size = partStat.size,
      finalName = current.exportId + ".mp4",
      metaName = current.exportId + ".json";
    if (size < 12 || size > VIDEO_MAX_OUTPUT_BYTES || !(await hasFtyp(part)))
      fail("VIDEO_OUTPUT_INVALID");
    const metadata = {
      deckId,
      exportId,
      version: current.version,
      revision: current.revision,
      rendererVersion: current.rendererVersion,
      width: VIDEO_WIDTH,
      height: VIDEO_HEIGHT,
      fps: VIDEO_FPS,
      totalMs: current.totalMs,
      framesTotal: current.framesTotal,
      size,
      hash: outputHash,
      completedAt: Date.now(),
    };
    let publishedHash = outputHash,
      publishedSize = size,
      adoptedExisting = false;
    const existingOutput = await inspectOutput(
      store,
      deckId,
      { ...current, state: "done" },
      p,
    );
    if (existingOutput.output) {
      publishedHash = existingOutput.output.hash;
      publishedSize = existingOutput.output.size;
      adoptedExisting = true;
    } else {
      // The export id is deterministic for one saved version and renderer.
      // Invalid or orphaned artifacts are moved aside atomically; a valid
      // MP4 is adopted above and is never replaced by a new encode.
      await assertPublishAttempt(p, exportId, generation, nonce, guard);
      await quarantineOutputArtifact(p, finalName);
      await quarantineOutputArtifact(p, metaName);
      try {
        const final = await assertFile(p.exportDir, finalName, { allowMissing: true });
        await link(part, final);
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        const raced = await inspectOutput(
          store,
          deckId,
          { ...current, state: "done" },
          p,
        );
        if (!raced.output) fail("VIDEO_OUTPUT_EXISTS");
        publishedHash = raced.output.hash;
        publishedSize = raced.output.size;
        adoptedExisting = true;
      }
      if (!adoptedExisting) {
        await atomicWrite(p.exportDir, metaName, JSON.stringify(metadata), { noClobber: true });
      }
    }
    await assertPublishAttempt(p, exportId, generation, nonce, guard);
    const outputFile = await assertFile(p.exportDir, finalName),
      outputStat = await stat(outputFile),
      sidecar = await readJsonFile(p.exportDir, metaName);
    if ((await hashFile(outputFile)) !== sidecar.hash || sidecar.size !== outputStat.size) fail("VIDEO_OUTPUT_INVALID");
    const done = {
      ...current,
      state: "done",
      phase: null,
      framesDone: current.framesTotal,
      updatedAt: Date.now(),
      finishedAt: Date.now(),
      outputHash: publishedHash,
      outputSize: publishedSize,
      errorCode: null,
    };
    await saveJob(p, done, guard);
    return done;
  });
}

export async function workerFinish(
  store,
  deckId,
  exportId,
  generation,
  nonce,
  state,
  errorCode = null,
  diagnostic = {},
) {
  const p = await preparePaths(store, deckId, true),
    staleJob = { exportId, attemptName: `g${generation}-${nonce}` };
  let saved;
  try {
    saved = await withLock(p.lockDir, { kind: "worker-finish", deckId, exportId, generation, nonce }, async (guard) => {
      const current = await loadJob(p, exportId);
      if (current.generation !== generation || current.nonce !== nonce || !activeStates.has(current.state))
        fail("VIDEO_JOB_REPLACED");
      const now = Date.now(),
        nextState = state === "canceled" || current.cancelRequestedAt || current.state === "canceling" ? "canceled" : "failed",
        next = {
          ...current,
          state: nextState,
          phase: null,
          errorCode: nextState === "failed" ? errorCode : null,
          ...(nextState === "failed" && /^[a-z][a-z0-9_-]{0,31}$/u.test(diagnostic.stage ?? "")
            ? { diagnosticStage: diagnostic.stage }
            : {}),
          ...(nextState === "failed" && /^[A-Z0-9_]{1,32}$/u.test(diagnostic.kind ?? "")
            ? { diagnosticKind: diagnostic.kind }
            : {}),
          updatedAt: now,
          finishedAt: now,
        };
      await saveJob(p, next, guard);
      return next;
    });
  } finally {
    await cleanupAttempt(p, staleJob).catch(() => {});
  }
  return saved;
}

export async function readAttemptSnapshot(store, deckId, exportId, generation, nonce) {
  const p = await preparePaths(store, deckId, false),
    attemptDir = await existingSubdir(p.jobsDir, "attempts", exportId, `g${generation}-${nonce}`),
    snapshot = await readJsonFile(attemptDir, "snapshot.json");
  if (snapshot.deckId !== deckId || snapshot.deck.id !== deckId) fail("VIDEO_SNAPSHOT_INVALID");
  const assets = {};
  const referenced = snapshot.deck.assets.filter((asset) =>
    snapshot.deck.slides.some((slide) => slide.elements.some((element) => element.assetId === asset.id)),
  );
  const assetsDir = referenced.length
    ? await existingSubdir(attemptDir, "assets")
    : null;
  for (const asset of referenced) {
    const bytes = await readFile(await assertFile(assetsDir, `${asset.id}.${asset.extension}`));
    if (hash(bytes) !== asset.hash || bytes.length !== asset.size) fail("ASSET_CHANGED");
    assets[asset.id] = `data:${asset.mime};base64,${bytes.toString("base64")}`;
  }
  validateDeck(snapshot.deck);
  return { ...snapshot, assets, attemptDir };
}

export async function ensureWorkerStillCurrent() {
  return rendererVersion();
}

export async function revealVideoFile(store, deckId, exportId) {
  return revealComplete(store, deckId, exportId);
}

export function videoLocation(deckId, exportId) {
  return `apps/crewx-slide/data/decks/${deckId}/exports/video/${exportId}.mp4`;
}
