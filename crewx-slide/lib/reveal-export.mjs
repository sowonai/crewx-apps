import { spawn } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { join, dirname, parse, relative, isAbsolute, win32 } from "node:path";
import { id, fail } from "./model.mjs";

export const fileManager = (platform = process.platform) =>
  platform === "darwin"
    ? "Finder"
    : platform === "win32"
      ? "Explorer"
      : "File Manager";

/** Fixed executable/argv; no shell or PATH lookup. Linux is explicitly unsupported. */
export function revealCommand(
  file,
  platform = process.platform,
  env = process.env,
) {
  if (platform === "darwin")
    return { executable: "/usr/bin/open", args: ["-R", file], platform };
  if (platform === "win32") {
    const root = env.SystemRoot ?? env.WINDIR ?? win32.join("C:", "Windows");
    if (
      !/^[A-Za-z]:\\[^\r\n"<>|?*]+$/.test(root) ||
      root.split("\\").some((p) => p === ".." || p === ".")
    )
      fail("FILE_MANAGER_UNAVAILABLE");
    return {
      executable: win32.join(root, "explorer.exe"),
      args: ["/select,", file],
      platform,
    };
  }
  fail("FILE_MANAGER_UNSUPPORTED");
}

/** A read-only lookup: even nonexistent ids cannot create data directories. */
export async function exportFile(store, deckId, exportId) {
  id(deckId);
  if (
    typeof exportId !== "string" ||
    !/^deck-r[1-9][0-9]*-[a-f0-9]{12}$/.test(exportId) ||
    exportId.length > 64
  )
    fail("EXPORT_ID_INVALID");
  const dir = join(store.root, "decks", deckId, "exports");
  try {
    // Check every existing ancestor, including exports and workspace root.
    for (let p = dir; ; p = dirname(p)) {
      const st = await lstat(p);
      if (st.isSymbolicLink() || !st.isDirectory()) fail("PATH_INVALID");
      if (p === parse(p).root) break;
    }
    const file = await store.safeFile(dir, exportId + ".pptx");
    const st = await lstat(file);
    if (!st.isFile() || st.isSymbolicLink()) fail("EXPORT_TARGET_INVALID");
    const canonicalDir = await realpath(dir),
      canonicalFile = await realpath(file);
    const rel = relative(canonicalDir, canonicalFile);
    if (isAbsolute(rel) || rel !== exportId + ".pptx") fail("PATH_INVALID");
    return canonicalFile;
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR")
      fail("EXPORT_NOT_FOUND");
    throw error;
  }
}

/** Explorer stays alive: spawn acceptance plus a bounded early-error window is success.
 * Early Explorer exits accept only 0/1 without a signal; macOS open must exit zero
 * without a signal. Injection is module-only QA. */
export function requestReveal(command, launch = spawn, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    let child,
      timer,
      settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code) {
        const e = new Error(code);
        e.code = code;
        e.domain = true;
        reject(e);
      } else resolve();
    };
    try {
      child = launch(command.executable, command.args, {
        shell: false,
        stdio: "ignore",
        windowsHide: false,
      });
      child.once("error", (e) =>
        finish(
          e.code === "ENOENT"
            ? "FILE_MANAGER_UNAVAILABLE"
            : "FILE_MANAGER_FAILED",
        ),
      );
      child.once("close", (code, signal) =>
        finish(
          !signal &&
            (code === 0 || (command.platform === "win32" && code === 1))
            ? null
            : "FILE_MANAGER_FAILED",
        ),
      );
      timer = setTimeout(() => {
        child.kill();
        finish("FILE_MANAGER_TIMEOUT");
      }, timeoutMs);
      child.once("spawn", () => {
        if (command.platform === "win32") {
          clearTimeout(timer);
          timer = setTimeout(() => {
            child.unref();
            finish();
          }, 250);
        }
      });
    } catch {
      finish("FILE_MANAGER_FAILED");
    }
  });
}

export async function revealExport(
  store,
  deckId,
  exportId,
  request = requestReveal,
) {
  const file = await exportFile(store, deckId, exportId);
  await request(revealCommand(file));
  return {
    opened: true,
    fileManager: fileManager(),
    location: `apps/crewx-slide/data/decks/${deckId}/exports/${exportId}.pptx`,
  };
}
