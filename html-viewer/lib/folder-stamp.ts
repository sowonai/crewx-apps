// A short hash of everything cheap that can change what a work folder's check answers. The screen asks for it with the folder
// names and checks again only the folders whose stamp moved. It reads file times and sizes, never contents, and starts no git
// process per folder.

import { createHash } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { approvedDirectories, readRootSettings } from './document-catalog';
import type { GitRunner } from './git';
import { readOriginalHeads, type WorkFolder } from './work-folders';

const WATCHED = /\.(?:html|css|js)$/iu;

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? 'unreadable';

/** Name, size and times of the direct files of one directory. A link is followed to its target. */
function filesOf(directory: string): unknown[] {
  return readdirSync(directory).filter((name) => WATCHED.test(name)).sort().map((name) => {
    try {
      const info = statSync(path.join(directory, name));
      return [name, info.size, info.mtimeMs, info.ctimeMs];
    } catch (error) {
      // A broken or looping link is a state of its own. Anything else leaves the folder without a stamp.
      const code = codeOf(error);
      if (code !== 'ENOENT' && code !== 'ELOOP') throw error;
      return [name, code];
    }
  });
}

/**
 * The stamp of one folder, or null when it cannot be worked out: the screen then treats the folder as changed. The original's
 * part is read once for all folders, and when it cannot be read no folder has a stamp.
 */
export async function folderStamper(git: GitRunner, workspaceRoot: string): Promise<(folder: WorkFolder) => Promise<string | null>> {
  let original: { heads: Awaited<ReturnType<typeof readOriginalHeads>>; roots: Awaited<ReturnType<typeof readRootSettings>> };
  try {
    original = { heads: await readOriginalHeads(git, workspaceRoot), roots: await readRootSettings(workspaceRoot) };
  } catch {
    return async () => null;
  }
  const { heads, roots } = original;
  return async (folder) => {
    try {
      const content = await realpath(folder.content);
      const directories = await approvedDirectories({ workspace: workspaceRoot, content, tag: folder.tag }, roots.specs);
      const state = [folder.head, heads.head, heads.upstream, roots.text,
        directories.map((directory) => [path.relative(content, directory), filesOf(directory)])];
      return createHash('sha256').update(JSON.stringify(state)).digest('hex').slice(0, 16);
    } catch {
      return null;
    }
  };
}
