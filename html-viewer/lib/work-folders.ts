// The git worktrees inside a workspace that HTML Viewer can enter, and what each one changed. Nothing is remembered between
// actions: each App process asks git again, so a removed folder is never answered from an earlier listing.

import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { GitError, type GitConfig, type GitOutput, type GitRunner } from './git';

const TAG_DOMAIN = 'crewx-html-viewer-place';

export interface WorkFolder {
  /** The worktree's path from the workspace, with `/`. It is the only value that names the folder. */
  readonly folder: string;
  readonly tag: string;
  readonly branch: string | null;
  readonly detached: boolean;
  /** The HEAD id the worktree list printed, `''` when it printed none. */
  readonly head: string;
  /** Real path of the worktree itself. */
  readonly root: string;
  /** Real path of the folder in the worktree that corresponds to the workspace. */
  readonly content: string;
  /** False without the folder's own `.git`: git is then never started in it, because it would read the folder itself. */
  readonly linked: boolean;
}

export interface WorkFolders {
  readonly folders: readonly WorkFolder[];
  /** The workspace path inside its repository, `''` or `a/b/`. */
  readonly prefix: string;
}

export interface FolderChanges {
  /** Changed, still existing files, relative to the content folder (NFC). */
  readonly changed: ReadonlySet<string>;
  /** Paths the original checkout changed after the fork point, whether or not the worktree changed them. */
  readonly originalChanged: ReadonlySet<string>;
}

export interface OriginalHeads {
  readonly head: string;
  readonly upstream: string | null;
}

/** The path as the disk spells it (letter case, Unicode form), which is how git reports worktrees. */
export function realPathOrNull(value: string): string | null {
  try {
    return realpathSync.native(value);
  } catch {
    return null;
  }
}

function isDirectory(value: string): boolean {
  try {
    return statSync(value).isDirectory();
  } catch {
    return false;
  }
}

function strictlyInside(root: string, candidate: string): boolean {
  return candidate.startsWith(root.endsWith(path.sep) ? root : `${root}${path.sep}`);
}

function posixRelative(from: string, to: string): string {
  return path.relative(from, to).split(path.sep).join('/');
}

function readText(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    return `!${(error as NodeJS.ErrnoException).code ?? 'unreadable'}`;
  }
}

export function folderTag(workspaceRoot: string, folder: string): string {
  return createHash('sha256').update(`${TAG_DOMAIN}\0${workspaceRoot}\0${folder}`).digest('hex').slice(0, 12);
}

/** A `.git` that names anything but this repository's entry for this folder makes the folder a stranger. */
function registryLink(worktreeRoot: string, commonDir: string): 'linked' | 'missing' | 'stranger' {
  const text = readText(path.join(worktreeRoot, '.git'));
  // Missing stays listed (git keeps a locked entry); the change check reports it as unknown without running git there.
  if (text === '!ENOENT') return 'missing';
  const link = /^gitdir: (.+?)\r?\n?$/u.exec(text);
  if (!link) return 'stranger';
  const entry = realPathOrNull(path.resolve(worktreeRoot, link[1]!));
  if (!entry || path.dirname(entry) !== realPathOrNull(path.join(commonDir, 'worktrees'))) return 'stranger';
  return realPathOrNull(path.dirname(path.resolve(entry, readText(path.join(entry, 'gitdir')).trim()))) === worktreeRoot
    ? 'linked' : 'stranger';
}

interface ListedWorktree {
  path: string;
  branch: string | null;
  detached: boolean;
  head: string;
  unusable: boolean;
}

/** `git worktree list --porcelain -z`: NUL ends a line, an empty one ends a block. */
export function parseWorktreeList(stdout: string): ListedWorktree[] {
  return stdout.split(/\0\0+/u).flatMap((block): ListedWorktree[] => {
    const [first, ...lines] = block.split('\0').filter(Boolean);
    if (!first?.startsWith('worktree ')) return [];
    const worktree: ListedWorktree = { path: first.slice('worktree '.length), branch: null, detached: false, head: '', unusable: false };
    for (const line of lines) {
      if (line.startsWith('branch ')) worktree.branch = line.slice('branch '.length).replace(/^refs\/heads\//u, '');
      else if (line === 'detached') worktree.detached = true;
      else if (line.startsWith('HEAD ')) worktree.head = line.slice('HEAD '.length);
      else if (line === 'bare' || line === 'prunable' || line.startsWith('prunable ')) worktree.unusable = true;
    }
    return [worktree];
  });
}

/**
 * Registered worktrees strictly inside the workspace. `workspaceRoot` must be a real path. No repository is an empty list;
 * a missing git or a git that fails or hangs throws, so a failed check never reads as "no work folders".
 */
export async function listWorktrees(git: GitRunner, workspaceRoot: string): Promise<WorkFolders> {
  const none: WorkFolders = { folders: [], prefix: '' };
  const top: GitOutput = await git.run(workspaceRoot, ['rev-parse', '--show-toplevel', '--git-common-dir']);
  if (top.code !== 0) {
    if (/not a git repository|must be run in a work tree/iu.test(top.stderr)) return none;
    throw new GitError('failed');
  }
  const [topLine, commonLine] = top.stdout.split(/\r?\n/u);
  const topLevel = realPathOrNull(topLine!);
  const commonDir = realPathOrNull(path.resolve(workspaceRoot, commonLine!));
  if (!topLevel || !commonDir) return none;
  const subfolder = posixRelative(topLevel, workspaceRoot);
  const listed = parseWorktreeList(await git.text(workspaceRoot, ['worktree', 'list', '--porcelain', '-z']));

  const folders: WorkFolder[] = [];
  for (const worktree of listed) {
    if (worktree.unusable) continue;
    const root = realPathOrNull(worktree.path);
    if (!root || !strictlyInside(workspaceRoot, root)) continue;
    const link = registryLink(root, commonDir);
    if (link === 'stranger') continue;
    const expected = path.resolve(root, subfolder);
    const content = realPathOrNull(expected);
    // The subfolder itself and nothing it links to. NFC only levels how the two checkouts spell the same name.
    if (!content || content.normalize('NFC') !== expected.normalize('NFC') || !isDirectory(content)) continue;
    const folder = posixRelative(workspaceRoot, root);
    folders.push({ folder, tag: folderTag(workspaceRoot, folder), branch: worktree.branch, detached: worktree.detached,
      head: worktree.head, root, content, linked: link === 'linked' });
  }
  return { folders, prefix: subfolder === '' ? '' : `${subfolder}/` };
}

/** Last activity of a worktree from its git bookkeeping files (epoch ms). No diff work. */
export function folderUpdatedAt(folder: WorkFolder): number {
  const modified = (file: string): number => {
    try {
      return Math.floor(statSync(file).mtimeMs);
    } catch {
      return 0;
    }
  };
  const link = /^gitdir: (.+?)\r?\n?$/u.exec(readText(path.join(folder.root, '.git')));
  if (link) {
    const gitDirectory = path.resolve(folder.root, link[1]!);
    const latest = Math.max(...['index', 'HEAD', 'logs/HEAD'].map((name) => modified(path.join(gitDirectory, name))));
    if (latest > 0) return latest;
  }
  return modified(folder.root);
}

/** `--name-status -z` records: the new path of a rename or copy, no deleted files. */
function diffPaths(output: string): string[] {
  const fields = output.split('\0');
  const paths: string[] = [];
  for (let index = 0; index < fields.length;) {
    const status = fields[index++]!;
    if (status === '') continue;
    if (status.startsWith('R') || status.startsWith('C')) index += 1;
    const file = fields[index++];
    if (file !== undefined && !status.startsWith('D')) paths.push(file);
  }
  return paths;
}

/** `status --porcelain -z` records: `XY path`, followed by the old path for a rename or copy. */
function statusPaths(output: string): string[] {
  const fields = output.split('\0');
  const paths: string[] = [];
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index]!;
    if (field.length < 4) continue;
    const status = field.slice(0, 2);
    if (/[RC]/u.test(status)) index += 1;
    // A file deleted from the work tree is gone even when the index still has it.
    if (status[1] !== 'D' && status !== 'D ') paths.push(field.slice(3));
  }
  return paths;
}

async function committedPaths(git: GitRunner, cwd: string, from: string, to: string, pathspecs: readonly string[]): Promise<string[]> {
  return diffPaths(await git.text(cwd, [
    'diff-tree', '-r', '-z', '-M', '--name-status', '--no-ext-diff', '--no-textconv', from, to, '--', ...pathspecs,
  ]));
}

/**
 * `status` hashes work tree files through the filter a `.gitattributes` selects, and that file belongs to the branch. Every
 * filter any config defines is switched off for the call. Names that cannot be read stop `status` from running.
 */
async function withoutFilters(git: GitRunner, cwd: string): Promise<GitConfig> {
  const listed = await git.run(cwd, ['config', '-z', '--name-only', '--get-regexp', '^filter\\.']);
  if (listed.code === 1) return [];
  if (listed.code !== 0 || !(await git.takesConfig())) throw new GitError('failed');
  const drivers = new Set(listed.stdout.split('\0')
    .filter((name) => name.lastIndexOf('.') > 'filter.'.length)
    .map((name) => name.slice(0, name.lastIndexOf('.'))));
  return [...drivers].flatMap((driver) => [
    [`${driver}.clean`, ''], [`${driver}.process`, ''], [`${driver}.required`, 'false'],
  ] as const);
}

async function uncommittedPaths(git: GitRunner, cwd: string, pathspecs: readonly string[]): Promise<string[]> {
  return statusPaths(await git.text(cwd, [
    'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=all', '--renames', '--', ...pathspecs,
  ], await withoutFilters(git, cwd)));
}

async function mergeBase(git: GitRunner, cwd: string, left: string, right: string): Promise<string | null> {
  const result = await git.run(cwd, ['merge-base', left, right]);
  if (result.code === 1) return null;
  if (result.code !== 0) throw new GitError('failed');
  return result.stdout.trim();
}

export async function readOriginalHeads(git: GitRunner, workspaceRoot: string): Promise<OriginalHeads> {
  const head = (await git.text(workspaceRoot, ['rev-parse', '--verify', 'HEAD'])).trim();
  const upstream = await git.run(workspaceRoot, ['rev-parse', '--verify', '--quiet', '@{upstream}']);
  return { head, upstream: upstream.code === 0 ? upstream.stdout.trim() : null };
}

/** What the original checkout did, asked once per action for every folder of it. */
export interface OriginalSide {
  readonly heads: () => Promise<OriginalHeads>;
  /** Where the original's own history leaves the fork commit. */
  base(fork: string): Promise<string>;
  /** Paths the original committed after `base`, inside any directory of the action. */
  committed(base: string): Promise<readonly string[]>;
  /** The original's uncommitted paths, inside any directory of the action. */
  uncommitted(): Promise<readonly string[]>;
}

const pathspecsOf = (prefix: string, directories: readonly string[]): string[] =>
  directories.map((directory) => `:(top,literal)${prefix}${directory}`);

/** `directories` is the union of the directories of every folder this action checks. */
export function originalSide(
  git: GitRunner,
  workspaceRoot: string,
  heads: () => Promise<OriginalHeads>,
  prefix: string,
  directories: readonly string[],
): OriginalSide {
  const pathspecs = pathspecsOf(prefix, directories);
  const bases = new Map<string, Promise<string>>();
  const committed = new Map<string, Promise<string[]>>();
  let uncommitted: Promise<string[]> | undefined;
  const remembered = <T>(map: Map<string, Promise<T>>, key: string, make: () => Promise<T>): Promise<T> => {
    let value = map.get(key);
    if (!value) map.set(key, value = make());
    return value;
  };
  return {
    heads,
    base: (fork) => remembered(bases, fork, async () => {
      const base = await mergeBase(git, workspaceRoot, fork, (await heads()).head);
      if (base === null) throw new GitError('failed');
      return base;
    }),
    committed: (base) => remembered(committed, base, async () =>
      committedPaths(git, workspaceRoot, base, (await heads()).head, pathspecs)),
    uncommitted: () => (uncommitted ??= uncommittedPaths(git, workspaceRoot, pathspecs)),
  };
}

/**
 * What one worktree changed since it forked: committed, staged, unstaged and untracked, limited to `directories`
 * (relative to the content folder). The result only ever narrows a scanned catalog; its paths are never opened.
 */
export async function readFolderChanges(
  git: GitRunner,
  original: OriginalSide,
  folder: WorkFolder,
  prefix: string,
  directories: readonly string[],
): Promise<FolderChanges> {
  if (directories.length === 0) return { changed: new Set(), originalChanged: new Set() };
  if (!folder.linked) throw new GitError('failed');
  const heads = await original.heads();
  const cwd = folder.root;
  // Without its own `.git`, git climbs to the parent repository and would report that one's state.
  const [topLine, folderHead] = (await git.text(cwd, ['rev-parse', '--show-toplevel', 'HEAD'])).split(/\r?\n/u);
  if (!folderHead || realPathOrNull(topLine!) !== cwd) throw new GitError('failed');
  interface Fork { readonly commit: string; readonly distance: number; readonly fromHead: boolean }
  let fork = null as Fork | null;
  for (const candidate of new Set([heads.head, heads.upstream])) {
    if (candidate === null) continue;
    const commit = await mergeBase(git, cwd, folderHead, candidate);
    if (commit === null || commit === fork?.commit) continue;
    const distance = Number((await git.text(cwd, ['rev-list', '--count', `${commit}..${folderHead}`])).trim());
    if (!Number.isSafeInteger(distance)) throw new GitError('failed');
    if (fork === null || distance < fork.distance) fork = { commit, distance, fromHead: candidate === heads.head };
  }
  if (fork === null) throw new GitError('failed');

  const pathspecs = pathspecsOf(prefix, directories);
  const inContent = (paths: readonly string[]): string[] => paths
    .filter((file) => file.startsWith(prefix))
    .map((file) => file.slice(prefix.length).normalize('NFC'));
  const changed = new Set(inContent([
    ...await committedPaths(git, cwd, fork.commit, folderHead, pathspecs),
    ...await uncommittedPaths(git, cwd, pathspecs),
  ]));
  // Only what the original did itself after the fork: a checkout that is merely behind has changed nothing. A fork taken
  // from the original's HEAD is already in its history, so it is its own base.
  const originalBase = fork.fromHead ? fork.commit : await original.base(fork.commit);
  // The original was asked about the directories of every folder of the action: only this folder's own count.
  const own = directories.map((directory) => directory.normalize('NFC'));
  const originalChanged = new Set(inContent([
    ...await original.committed(originalBase),
    ...await original.uncommitted(),
  ]).filter((file) => own.some((directory) => directory === '' || file === directory || file.startsWith(`${directory}/`))));
  return { changed, originalChanged };
}
