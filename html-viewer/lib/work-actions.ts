// What the work folder actions of server.ts answer. Original documents are not served here: the Host does that.

import { lstat, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { ActionFailure } from './action-failure';
import {
  collect,
  readApprovedAssets,
  readApprovedDocument,
  readApprovedDocumentText,
  readCatalogFile,
  readTitle,
  type AssetBatchContent,
  type Catalog,
  type CatalogDocument,
  type ContentChunk,
} from './document-catalog';
import { createGitRunner, GitError, type GitRunner } from './git';
import {
  folderUpdatedAt,
  listWorktrees,
  originalSide,
  readFolderChanges,
  readOriginalHeads,
  type OriginalHeads,
  type OriginalSide,
  type WorkFolder,
  type WorkFolders,
} from './work-folders';
import { folderStamper } from './folder-stamp';

export const MAX_CHANGES_OF = 8;
const MAX_INPUT_TEXT = 1024;
const SHARED_ASSET = /\.(?:css|js)$/iu;
const DOCUMENT_ID = /^doc_[0-9a-f]{32}$/u;

export interface WorkContext {
  /** The original workspace. */
  readonly workspaceRoot: string;
  /** An agent gets no page titles: a title is document text, which the Host gives an agent only with its own permission. */
  readonly agent?: boolean;
  /** Tests name their own git and budget. */
  readonly git?: { readonly candidates?: readonly string[]; readonly budgetMs?: number };
}

interface Session {
  readonly git: GitRunner;
  readonly workspace: string;
  readonly agent: boolean;
}

interface ChangeState {
  readonly status: 'ok' | 'unknown';
  readonly changed: ReadonlySet<string>;
  readonly originalChanged: ReadonlySet<string>;
  readonly sharedChanged: boolean | null;
}

const UNKNOWN: ChangeState = { status: 'unknown', changed: new Set(), originalChanged: new Set(), sharedChanged: null };

const refused = (code: string, detail: string | null = null): ActionFailure => new ActionFailure(code, detail, 'rejected');
const key = (relativePath: string): string => relativePath.normalize('NFC');

async function open(context: WorkContext): Promise<Session> {
  let workspace: string;
  try {
    workspace = await realpath(context.workspaceRoot);
  } catch {
    throw new ActionFailure('WORKSPACE_UNAVAILABLE', 'the workspace root cannot be read', 'failed');
  }
  return { git: createGitRunner(context.git), workspace, agent: context.agent === true };
}

/** git's own failures become the codes the screen explains. */
async function worktrees(session: Session): Promise<WorkFolders> {
  try {
    return await listWorktrees(session.git, session.workspace);
  } catch (error) {
    if (!(error instanceof GitError)) throw error;
    throw new ActionFailure(error.reason === 'unavailable' ? 'GIT_UNAVAILABLE' : 'PLACE_CHECK_FAILED', null, 'failed');
  }
}

/** A folder input is a path `listWorkFolders` returned. Nothing is resolved from it: it only picks one of git's folders. */
function folderInput(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_INPUT_TEXT || value.includes('\0')) {
    throw refused('INPUT_INVALID', 'place');
  }
  if (path.posix.isAbsolute(value) || path.win32.isAbsolute(value) || value.split(/[\\/]/u).includes('..')) {
    throw refused('FOLDER_INVALID', 'a folder is a path the folder list returned, never absolute and never with ..');
  }
  return value;
}

function namedFolder(listed: WorkFolders, value: unknown): WorkFolder {
  const wanted = key(folderInput(value));
  const found = listed.folders.filter((folder) => key(folder.folder) === wanted);
  if (found.length !== 1) throw refused('PLACE_NOT_FOUND', 'no registered worktree inside the workspace has this path');
  return found[0]!;
}

const originalCatalog = (session: Session): Promise<Catalog> =>
  collect({ workspace: session.workspace, content: session.workspace, tag: null });
const folderCatalog = (session: Session, folder: WorkFolder): Promise<Catalog> =>
  collect({ workspace: session.workspace, content: folder.content, tag: folder.tag });

/** The original's heads, asked for once and only if a change check really runs. */
function originalHeads(session: Session): () => Promise<OriginalHeads> {
  let heads: Promise<OriginalHeads> | undefined;
  return () => (heads ??= readOriginalHeads(session.git, session.workspace));
}

/** The directories of one folder's catalog, relative to its content folder, as git is asked about them. */
async function directoriesOf(folder: WorkFolder, catalog: Catalog): Promise<string[]> {
  const content = await realpath(folder.content);
  return catalog.allowedDirectories.map((directory) => path.relative(content, directory).split(path.sep).join('/'));
}

/** Change check for one folder. A failure or timeout is `unknown`, never "nothing changed". */
async function changesOfFolder(
  session: Session,
  original: OriginalSide,
  folder: WorkFolder,
  prefix: string,
  directories: readonly string[],
): Promise<ChangeState> {
  try {
    const { changed, originalChanged } = await readFolderChanges(session.git, original, folder, prefix, directories);
    return { status: 'ok', changed, originalChanged, sharedChanged: [...changed].some((file) => SHARED_ASSET.test(file)) };
  } catch (error) {
    if (!(error instanceof GitError)) throw error;
    return UNKNOWN;
  }
}

/** The documents whose original was changed after the fork point and now holds other bytes. Both come from catalogs. */
async function originalNewer(
  original: () => Promise<Catalog>,
  documents: readonly CatalogDocument[],
  originalChanged: ReadonlySet<string>,
): Promise<ReadonlySet<string>> {
  const candidates = documents.filter((document) => originalChanged.has(key(document.relativePath)));
  const newer = new Set<string>();
  if (candidates.length === 0) return newer;
  const originals = new Map((await original()).documents.map((document) => [key(document.relativePath), document]));
  for (const document of candidates) {
    const counterpart = originals.get(key(document.relativePath));
    if (counterpart && await differentBytes(counterpart, document)) newer.add(document.id);
  }
  return newer;
}

async function differentBytes(left: CatalogDocument, right: CatalogDocument): Promise<boolean> {
  if (left.bytes !== right.bytes) return true;
  try {
    const [a, b] = await Promise.all([readCatalogFile(left.file), readCatalogFile(right.file)]);
    return a.length !== b.length || a.some((byte, index) => byte !== b[index]);
  } catch {
    return true;
  }
}

const once = <T>(make: () => Promise<T>): (() => Promise<T>) => {
  let value: Promise<T> | undefined;
  return () => (value ??= make());
};

/** The Host's rule for a name it gives away: a plain basename, not a path, URL or markup. */
function displayName(name: string): string | null {
  if (name.length === 0 || name.length > 2048 || name === '.' || name === '..'
    || /[\\/\u0000-\u001f\u007f]/u.test(name) || !name.trim()
    || /^[a-z][a-z0-9+.-]*:/iu.test(name)
    || /<\/?[a-z][^>]*>/iu.test(name)) return null;
  return name;
}

async function documentRow(session: Session, document: CatalogDocument) {
  return {
    id: document.id,
    name: session.agent ? displayName(document.name) : document.name,
    ...(session.agent ? {} : { title: await readTitle(document.file, document.name) }),
    location: document.location,
    // A name an agent may not be given is not handed over inside a path either.
    ...(session.agent && displayName(document.name) === null ? {} : { relativeName: document.relativePath }),
  };
}

const identity = (folder: WorkFolder) => ({ place: folder.folder, branch: folder.branch, detached: folder.detached });

/** Folder names first, without counts. With `changesOf`, the changed documents of those folders. */
export async function listWorkFolders(context: WorkContext, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const wanted = input['changesOf'];
  if (wanted !== undefined && (!Array.isArray(wanted) || wanted.length < 1 || wanted.length > MAX_CHANGES_OF)) {
    throw refused('INPUT_INVALID', 'changesOf');
  }
  const session = await open(context);
  const listed = await worktrees(session);
  if (wanted === undefined) {
    const stamp = input['stamps'] === true ? await folderStamper(session.git, session.workspace) : null;
    const folders = await Promise.all(listed.folders.map(async (folder) => {
      const value = stamp === null ? null : await stamp(folder);
      return { ...identity(folder), updatedAt: folderUpdatedAt(folder), ...(value === null ? {} : { stamp: value }) };
    }));
    return { folders: folders.sort((left, right) => right.updatedAt - left.updatedAt || left.place.localeCompare(right.place)) };
  }
  // A folder that was removed since the names were listed is answered as unknown, alone. Anything that is there and is not
  // a listed folder is refused as before.
  const selected = await Promise.all(wanted.map(async (value) => {
    const name = folderInput(value);
    const found = listed.folders.some((folder) => key(folder.folder) === key(name));
    return found || !(await isGoneWithoutFollowingLinks(session.workspace, name)) ? namedFolder(listed, name) : name;
  }));
  const original = once(() => originalCatalog(session));
  const unread = (place: string) => ({ place, status: 'unknown', documents: [], sharedChanged: null });
  // Removed while it was being checked: the other folders of the group keep their answers.
  const unlessGone = async <T>(folder: WorkFolder, read: () => Promise<T>): Promise<T | null> => {
    try {
      return await read();
    } catch (error) {
      if (!(await isGoneWithoutFollowingLinks(session.workspace, folder.folder))) throw error;
      return null;
    }
  };
  // Every catalog first: the original is then asked once, about all their directories.
  const read = await Promise.all(selected.map(async (folder) => (typeof folder === 'string' ? null : unlessGone(folder, async () => {
    const catalog = await folderCatalog(session, folder);
    return { catalog, directories: await directoriesOf(folder, catalog) };
  }))));
  const side = originalSide(session.git, session.workspace, originalHeads(session), listed.prefix,
    [...new Set(read.flatMap((entry) => entry?.directories ?? []))].sort());
  const check = async (folder: WorkFolder, { catalog, directories }: { catalog: Catalog; directories: string[] }) => {
    const state = await changesOfFolder(session, side, folder, listed.prefix, directories);
    const changed = catalog.documents.filter((document) => state.changed.has(key(document.relativePath)));
    const newer = await originalNewer(original, changed, state.originalChanged);
    let updatedAt = folderUpdatedAt(folder);
    const documents = [];
    for (const document of changed) {
      // An uncommitted file moves neither the index nor HEAD.
      updatedAt = Math.max(updatedAt, await stat(document.file).then((info) => Math.floor(info.mtimeMs), () => 0));
      documents.push({ ...await documentRow(session, document), originalNewer: newer.has(document.id) });
    }
    return { place: folder.folder, status: state.status, documents, sharedChanged: state.sharedChanged, updatedAt };
  };
  const folders = await Promise.all(selected.map(async (folder, index) => {
    if (typeof folder === 'string') return unread(folder);
    const entry = read[index];
    const answer = entry ? await unlessGone(folder, () => check(folder, entry)) : null;
    return answer ?? unread(folder.folder);
  }));
  return { folders };
}

/** Only report a missing path after checking each workspace component without following a symlink. */
async function isGoneWithoutFollowingLinks(workspace: string, relativeName: string): Promise<boolean> {
  const components = relativeName.split(/[\\/]/u).filter((component) => component !== '' && component !== '.');
  let current = workspace;
  for (const [index, component] of components.entries()) {
    current = path.join(current, component);
    try {
      const info = await lstat(current);
      // An unlisted input must not reveal whether a target beyond a symlink exists, even if that target is inside the workspace.
      if (info.isSymbolicLink() || (index < components.length - 1 && !info.isDirectory())) return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT';
    }
  }
  return false;
}

/**
 * `{place}`: the documents of that folder. `changes: false` leaves the change check out, which may be slow, so that the screen
 * can show a document first and ask for the marks afterwards. `{documentId}`: which folder a saved selection belongs to, and
 * with `documents: true` that folder's documents, unchecked, in the same answer.
 */
export async function listWorkDocuments(context: WorkContext, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { place: wanted, documentId } = input;
  if ((wanted === undefined) === (documentId === undefined)) throw refused('INPUT_INVALID', 'exactly one of place and documentId');
  const session = await open(context);
  if (documentId !== undefined) return resolveDocument(session, documentId, input['documents'] === true);
  const listed = await worktrees(session);
  const folder = namedFolder(listed, wanted);
  const catalog = await folderCatalog(session, folder);
  if (input['changes'] === false) return folderDocuments(session, folder, catalog, null);
  const directories = await directoriesOf(folder, catalog);
  const side = originalSide(session.git, session.workspace, originalHeads(session), listed.prefix, directories);
  const state = await changesOfFolder(session, side, folder, listed.prefix, directories);
  return folderDocuments(session, folder, catalog, state);
}

/** `state` is null when the change check was not asked for. */
async function folderDocuments(
  session: Session, folder: WorkFolder, catalog: Catalog, state: ChangeState | null,
): Promise<Record<string, unknown>> {
  const newer = await originalNewer(once(() => originalCatalog(session)), catalog.documents, state?.originalChanged ?? new Set());
  const known = state?.status === 'ok';
  const documents = [];
  for (const document of catalog.documents) {
    documents.push({
      ...await documentRow(session, document),
      group: document.group,
      bytes: document.bytes,
      changed: known ? state!.changed.has(key(document.relativePath)) : null,
      originalNewer: known ? newer.has(document.id) : null,
    });
  }
  return {
    ...identity(folder),
    status: state?.status ?? 'pending',
    sharedChanged: state?.sharedChanged ?? null,
    documents,
    config: catalog.config,
    roots: catalog.roots,
    // The same rule as a document row: a name an agent may not be given is not handed over here either.
    issues: session.agent
      ? catalog.issues.map((issue) => ({
        ...issue,
        code: ['LINK_BROKEN', 'LINK_OUTSIDE_WORKSPACE', 'LINK_OUTSIDE_ROOTS', 'NOT_A_FILE'].includes(issue.code)
          ? 'LINK_UNAVAILABLE' : issue.code,
        name: issue.name === null ? null : displayName(issue.name),
      }))
      : catalog.issues,
  };
}

async function folderOfId(session: Session, documentId: unknown): Promise<WorkFolder | null> {
  if (typeof documentId !== 'string' || !DOCUMENT_ID.test(documentId)) throw refused('INPUT_INVALID', 'documentId');
  const tag = documentId.slice(4, 16);
  const tagged = (await worktrees(session)).folders.filter((folder) => folder.tag === tag);
  return tagged.length === 1 ? tagged[0]! : null;
}

async function resolveDocument(session: Session, documentId: unknown, withDocuments: boolean): Promise<Record<string, unknown>> {
  const folder = await folderOfId(session, documentId);
  const id = documentId as string;
  if (folder) {
    const catalog = await folderCatalog(session, folder);
    const found = catalog.documents.find((document) => document.id === id);
    if (!found) throw refused('DOCUMENT_NOT_FOUND', 'the work folder no longer lists this document');
    return {
      ...(withDocuments ? await folderDocuments(session, folder, catalog, null) : {}),
      documentId: id, gone: false, place: folder.folder, relativeName: found.relativePath,
    };
  }
  // The folder is not registered now. An original path whose id ends the same way is the document it was a copy of.
  const matches = (await originalCatalog(session)).documents.filter((document) => document.originalKey === id.slice(16));
  if (matches.length !== 1) throw refused('DOCUMENT_NOT_FOUND', 'no work folder and no original document has this id');
  return { documentId: id, gone: true, place: null, originalRelativeName: matches[0]!.relativePath };
}

/** Selects one document of one folder, for a person and for an agent. */
export async function openWorkDocument(context: WorkContext, input: Record<string, unknown>): Promise<{
  documentId: string;
  documentName: string | null;
  place: string;
}> {
  const file = input['relativeName'];
  if (typeof file !== 'string' || file.length === 0 || file.length > MAX_INPUT_TEXT || file.includes('\0')) {
    throw refused('INPUT_INVALID', 'relativeName');
  }
  if (path.posix.isAbsolute(file) || path.win32.isAbsolute(file) || file.split(/[\\/]/u).includes('..')) {
    throw refused('REFERENCE_INVALID', 'relativeName is relative to the work folder and has no ..');
  }
  const session = await open(context);
  const folder = namedFolder(await worktrees(session), input['place']);
  // Only a listed document: the path picks one of them and is never opened itself.
  const found = (await folderCatalog(session, folder)).documents.find((document) => key(document.relativePath) === key(file));
  if (!found) throw refused('DOCUMENT_NOT_FOUND', 'the work folder does not list this path under an approved root');
  return { documentId: found.id, documentName: displayName(found.name), place: folder.folder };
}

/** The catalog of the folder a document id names. The original's ids are refused: the Host reads those. */
async function catalogOfId(context: WorkContext, documentId: unknown): Promise<Catalog> {
  const session = await open(context);
  const folder = await folderOfId(session, documentId);
  if (!folder) throw refused('DOCUMENT_NOT_FOUND', 'no registered work folder has this document');
  return folderCatalog(session, folder);
}

export async function readWorkDocument(context: WorkContext, input: Record<string, unknown>): Promise<ContentChunk> {
  return readApprovedDocument(await catalogOfId(context, input['documentId']), input);
}

/** Reads one listed work folder document as a single bounded plain-text answer for an agent. */
export async function readWorkDocumentText(context: WorkContext, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const session = await open(context);
  const folder = await folderOfId(session, input['documentId']);
  if (!folder) {
    const resolved = await resolveDocument(session, input['documentId'], false);
    if (resolved['gone'] === true) throw refused('PLACE_NOT_FOUND', 'the work folder that held this document is gone');
    throw refused('DOCUMENT_NOT_FOUND', 'no registered work folder has this document');
  }
  const catalog = await folderCatalog(session, folder);
  const document = catalog.documents.find((candidate) => candidate.id === input['documentId']);
  if (!document) throw refused('DOCUMENT_NOT_FOUND', 'the document is not in the current roots');
  return {
    documentId: document.id,
    documentName: displayName(document.name),
    place: folder.folder,
    ...await readApprovedDocumentText(catalog, document.id),
  };
}

export async function readWorkAssets(context: WorkContext, input: Record<string, unknown>): Promise<AssetBatchContent> {
  return readApprovedAssets(await catalogOfId(context, input['documentId']), input);
}
