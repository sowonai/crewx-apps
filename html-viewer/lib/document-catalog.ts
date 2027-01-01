import { createHash } from 'node:crypto';
import { constants, type Dirent } from 'node:fs';
import { open, readFile, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { ActionFailure } from './action-failure';

export type DocumentGroup = 'architecture' | 'wireframe';
export type RootSpec = { readonly path: string; readonly group: DocumentGroup };
type RootStatus = 'ok' | 'missing' | 'not-directory' | 'outside-workspace' | 'duplicate' | 'unreadable';
export interface DocumentRootStatus { root: string; group: DocumentGroup; status: RootStatus }
export interface CatalogIssue { code: string; root: string; name: string | null }
/**
 * Where one catalog is read. `document-roots.json` always comes from `workspace`, the original, so a branch cannot widen what
 * is readable. The files come from `content`: the workspace itself, or the same folder inside one worktree.
 */
export interface CatalogPlace {
  readonly workspace: string;
  readonly content: string;
  /** The 12 hex characters of a work folder, or null for the original. */
  readonly tag: string | null;
}
export interface CatalogDocument {
  id: string;
  /** The 20 hex characters taken from the original's id: equal for the same path in every folder. */
  originalKey: string;
  name: string;
  group: DocumentGroup;
  location: string;
  bytes: number;
  file: string;
  relativePath: string;
}
export interface Catalog {
  config: 'file' | 'missing';
  roots: DocumentRootStatus[];
  documents: CatalogDocument[];
  issues: CatalogIssue[];
  allowedDirectories: string[];
}
export interface ContentChunk { body: string; result: { version: string; size: number; offset: number; end: number; done: boolean } }
export interface AssetBatchItemInput { reference: string; offset: number; version?: string; knownVersion?: string }
export interface AssetBatchContent {
  body: string;
  result: {
    documentVersion: string;
    items: Array<{
      reference: string;
      status: 'chunk' | 'unchanged' | 'error';
      version?: string;
      size?: number;
      offset?: number;
      end?: number;
      done?: boolean;
      errorCode?: string;
    }>;
    pending: AssetBatchItemInput[];
  };
}

// The file is read on every call, so an edit applies to the next call with no rebuild and no restart.
export const DOCUMENT_ROOTS_FILE = path.posix.join('apps', 'html-viewer', 'document-roots.json');
// Always listed, whatever the file says.
const BASE_ROOT: RootSpec = { path: 'docs/wireframe', group: 'wireframe' };
// Used only while the file is absent: the list the App showed before the file existed.
const DEFAULT_ROOTS: readonly RootSpec[] = [{ path: 'docs/architecture', group: 'architecture' }];
export const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
/** One agent reply stays comfortably below the App result limit, while `version` still pins the complete bounded file. */
export const MAX_AGENT_DOCUMENT_TEXT_BYTES = 128 * 1024;
export const MAX_ASSET_BYTES = 4 * 1024 * 1024;
// Thirty-two references bounds filesystem work per call while leaving room above the 16-asset target mockup.
export const MAX_ASSET_BATCH_ITEMS = 32;
export const ASSET_CONTENT_BUDGET_BYTES = 1024 * 1024;
// Raw bytes per chunk. Base64 turns 384 KiB into a 512 KiB body, well inside the 1 MiB content budget.
export const CHUNK_BYTES = 384 * 1024;
const TITLE_SCAN_BYTES = 64 * 1024;
const TITLE_MAX_CHARS = 200;
const REFERENCE_MAX_CHARS = 512;
const VERSION_PATTERN = /^sha256:[0-9a-f]{64}$/u;
const HTML_NAME = /\.html$/iu;
const SCHEME = /^[a-z][a-z0-9+.-]*:/iu;
// Only these asset kinds may leave a document root. Anything else, such as a script or a key file, is refused.
const ASSET_MIME: Readonly<Record<string, string>> = {
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

/**
 * Reads the configured roots. A missing file keeps the old architecture list. A malformed file is refused as a whole:
 * the App never guesses a wider or narrower list, and the code names what to fix.
 */
export function parseDocumentRoots(text: string): RootSpec[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw refused('CONFIG_JSON_INVALID', 'document-roots.json is not valid JSON');
  }
  if (!isRecord(value) || Object.keys(value).length !== 1 || !Array.isArray(value.additionalRoots)) {
    throw refused('CONFIG_SHAPE_INVALID', 'document-roots.json must hold only additionalRoots, an array');
  }
  return value.additionalRoots.map((entry: unknown, index: number): RootSpec => {
    if (!isRecord(entry) || Object.keys(entry).length !== 2 || !('path' in entry) || !('group' in entry)) {
      throw refused('CONFIG_SHAPE_INVALID', `additionalRoots[${index}] must hold exactly path and group`);
    }
    if (entry.group !== 'architecture' && entry.group !== 'wireframe') {
      throw refused('ROOT_GROUP_INVALID', `additionalRoots[${index}].group must be architecture or wireframe`);
    }
    return { path: checkRootPath(entry.path, index), group: entry.group };
  });
}

function checkRootPath(value: unknown, index: number): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512 || /[\\\u0000-\u001f]/u.test(value)
    || value.startsWith('/') || value.endsWith('/') || value.includes(':')
    || value.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw refused('ROOT_PATH_INVALID', `additionalRoots[${index}].path must be a workspace-relative folder with no .. part`);
  }
  return value;
}

/** One chunk of one listed document. A stale, removed or foreign id is refused, and nothing is read for it. */
export async function readApprovedDocument(catalog: Catalog, input: unknown): Promise<ContentChunk> {
  const request = readContentRequest(input, false);
  const entry = catalog.documents.find((candidate) => candidate.id === request.documentId);
  if (!entry) throw refused('DOCUMENT_NOT_FOUND', 'the document is not in the current roots');
  return chunkOf(entry.file, request);
}

/** A bounded plain-text view of one listed document for an agent action. */
export async function readApprovedDocumentText(catalog: Catalog, documentId: unknown): Promise<{
  documentVersion: string;
  size: number;
  text: string;
  truncated: boolean;
}> {
  if (typeof documentId !== 'string' || documentId.length < 1 || documentId.length > 64) {
    throw refused('INPUT_INVALID', 'documentId');
  }
  const entry = catalog.documents.find((candidate) => candidate.id === documentId);
  if (!entry) throw refused('DOCUMENT_NOT_FOUND', 'the document is not in the current roots');
  const bytes = await readBounded(entry.file, MAX_DOCUMENT_BYTES);
  const end = safeUtf8End(bytes, MAX_AGENT_DOCUMENT_TEXT_BYTES);
  return {
    documentVersion: versionOf(bytes),
    size: bytes.length,
    text: new TextDecoder().decode(bytes.subarray(0, end)),
    truncated: end < bytes.length,
  };
}

/** Compare two already catalogued files without following a path that changed after catalog validation. */
export async function readCatalogFile(file: string): Promise<Uint8Array> {
  return readBounded(file, MAX_DOCUMENT_BYTES);
}

function safeUtf8End(bytes: Uint8Array, limit: number): number {
  let end = Math.min(bytes.length, limit);
  if (end === bytes.length || end === 0) return end;
  let lead = end - 1;
  while (lead >= 0 && (bytes[lead]! & 0xc0) === 0x80) lead -= 1;
  if (lead < 0) return end;
  const first = bytes[lead]!;
  const width = first < 0x80 ? 1 : first >= 0xf0 ? 4 : first >= 0xe0 ? 3 : first >= 0xc2 ? 2 : 1;
  return lead + width > end ? lead : end;
}

/**
 * Reads approved references for one listed, unchanged document. Successful chunks share one serialized JSON content body;
 * result metadata holds no base64. The existing asset resolver owns all path and type checks for both read actions.
 */
export async function readApprovedAssets(catalog: Catalog, input: unknown): Promise<AssetBatchContent> {
  const request = readAssetBatchRequest(input);
  const entry = catalog.documents.find((candidate) => candidate.id === request.documentId);
  if (!entry) throw refused('DOCUMENT_NOT_FOUND', 'the document is not in the current roots');
  const documentBytes = await readBounded(entry.file, MAX_DOCUMENT_BYTES);
  const documentVersion = versionOf(documentBytes);
  if (documentVersion !== request.version) {
    throw refused('CONTENT_CHANGED', 'the document changed after it was read; read it again from the start');
  }

  const resultItems: AssetBatchContent['result']['items'] = [];
  const bodyAssets: Array<{ reference: string; base64: string }> = [];
  const pending: AssetBatchItemInput[] = [];
  for (let index = 0; index < request.items.length; index += 1) {
    const item = request.items[index]!;
    let file: string;
    let bytes: Uint8Array;
    try {
      file = await approvedAssetFile(catalog, entry, item.reference);
      bytes = await readBounded(file, MAX_ASSET_BYTES);
    } catch (error) {
      if (!(error instanceof ActionFailure)) throw error;
      resultItems.push({ reference: item.reference, status: 'error', errorCode: error.code });
      continue;
    }

    const version = versionOf(bytes);
    if (item.knownVersion === version) {
      resultItems.push({ reference: item.reference, status: 'unchanged', version, size: bytes.length });
      continue;
    }
    if (item.version !== undefined && item.version !== version) {
      resultItems.push({ reference: item.reference, status: 'error', errorCode: 'CONTENT_CHANGED' });
      continue;
    }
    if (item.offset > bytes.length) throw refused('INPUT_INVALID', 'offset is past the end of the asset');

    // Measure an empty entry as UTF-8 to account for JSON escaping and non-ASCII references. Base64 is ASCII, so its
    // character count is its byte count and the largest full-byte range can be computed before encoding it.
    const candidateBase = [...bodyAssets, { reference: item.reference, base64: '' }];
    const envelopeBytes = Buffer.byteLength(JSON.stringify({ assets: candidateBase }), 'utf8');
    const base64Budget = ASSET_CONTENT_BUDGET_BYTES - envelopeBytes;
    const remainingBytes = bytes.length - item.offset;
    const chunkLength = remainingBytes === 0 ? 0 : Math.min(remainingBytes, Math.floor(base64Budget / 4) * 3);
    if (envelopeBytes > ASSET_CONTENT_BUDGET_BYTES || (remainingBytes > 0 && chunkLength === 0)) {
      pending.push(...request.items.slice(index));
      break;
    }
    const end = item.offset + chunkLength;
    const base64 = Buffer.from(bytes.subarray(item.offset, end)).toString('base64');
    bodyAssets.push({ reference: item.reference, base64 });
    const serialized = JSON.stringify({ assets: bodyAssets });
    if (Buffer.byteLength(serialized, 'utf8') > ASSET_CONTENT_BUDGET_BYTES) {
      throw new ActionFailure('CONTENT_BUDGET_EXCEEDED', null, 'failed');
    }
    resultItems.push({ reference: item.reference, status: 'chunk', version, size: bytes.length,
      offset: item.offset, end, done: end === bytes.length });
  }

  return {
    body: JSON.stringify({ assets: bodyAssets }),
    result: { documentVersion, items: resultItems, pending },
  };
}

async function approvedAssetFile(catalog: Catalog, entry: CatalogDocument, reference: string): Promise<string> {
  if (reference.length === 0 || reference.length > REFERENCE_MAX_CHARS || /[\\\u0000]/u.test(reference)
    || reference.startsWith('/') || SCHEME.test(reference)) {
    throw refused('REFERENCE_INVALID', 'a reference must be a relative path');
  }
  // The root test comes before the existence test, so a refusal never says whether a file outside the roots exists.
  const lexical = path.resolve(path.dirname(entry.file), reference);
  const file = await realpath(lexical).catch(() => null);
  if (!catalog.allowedDirectories.some((directory) => isInside(directory, file ?? lexical))) {
    throw refused('ASSET_OUTSIDE_ROOTS', 'the reference leaves the configured document roots');
  }
  if (file === null) throw refused('ASSET_NOT_FOUND', 'the reference does not name a file');
  const info = await regularFileInfo(file);
  if (!info || !(path.extname(file).toLowerCase() in ASSET_MIME)) {
    throw refused('ASSET_TYPE_UNSUPPORTED', 'only css, js, svg, png, jpg, gif and webp assets are shown');
  }
  return file;
}

// Stable for a file under one workspace: the id follows the file's real place, so two roots that reach it give one id.
// The workspace path is part of the hash, so an id from one workspace is unknown in another. A work folder id keeps 20
// characters of the original id and puts the folder's 12 in front, so no id names a document of two places.
function documentIds(place: CatalogPlace, relativePath: string): { id: string; originalKey: string } {
  const digest = createHash('sha256').update(`${place.workspace}\0${relativePath}`).digest('hex');
  const originalKey = digest.slice(0, 20);
  return { id: `doc_${place.tag === null ? digest.slice(0, 32) : `${place.tag}${originalKey}`}`, originalKey };
}

interface ListedRoot { spec: RootSpec; status: DocumentRootStatus; directory: string | null }

/** The folders the roots name in one place, and its shared asset folder. No file is listed. */
async function resolveRoots(place: CatalogPlace, workspaceDirectory: string, specs: readonly RootSpec[]) {
  const roots: DocumentRootStatus[] = [];
  const seen = new Set<string>();
  const listed: ListedRoot[] = [];
  // Every root is resolved before any file is listed. The listed set then does not depend on the order of the roots.
  for (const spec of [BASE_ROOT, ...specs]) {
    const found = await locate(workspaceDirectory, spec.path);
    // In a work folder a branch can replace a folder with a link and so widen what is allowed: only the folder itself counts.
    const located = 'directory' in found && place.tag !== null && !samePath(found.directory, path.join(workspaceDirectory, spec.path))
      ? { status: 'outside-workspace' as const }
      : found;
    if ('status' in located) {
      if (located.status === 'missing') continue;
      const status: DocumentRootStatus = { root: spec.path, group: spec.group, status: located.status };
      roots.push(status);
      listed.push({ spec, status, directory: null });
    } else if (seen.has(located.directory)) {
      const status: DocumentRootStatus = { root: spec.path, group: spec.group, status: 'duplicate' };
      roots.push(status);
      listed.push({ spec, status, directory: null });
    } else {
      const status: DocumentRootStatus = { root: spec.path, group: spec.group, status: 'ok' };
      roots.push(status);
      seen.add(located.directory);
      listed.push({ spec, status, directory: located.directory });
    }
  }
  const allowedDirectories = listed.flatMap((item) => (item.directory === null ? [] : [item.directory]));
  // Images and styles shared through `public/assets` may be referred to, as the Host allows for the original.
  const found = await locate(workspaceDirectory, 'public/assets');
  const shared = 'directory' in found && (place.tag === null || samePath(found.directory, path.join(workspaceDirectory, 'public', 'assets')))
    ? found.directory : null;
  return { roots, listed, allowedDirectories, shared };
}

/** Every folder a document of this place may come from or refer into, for a caller that lists no file. */
export async function approvedDirectories(place: CatalogPlace, specs: readonly RootSpec[]): Promise<string[]> {
  const { allowedDirectories, shared } = await resolveRoots(place, await workspaceRealPath(place.content), specs);
  return shared === null ? allowedDirectories : [...allowedDirectories, shared];
}

/** The roots file as it is now: its text (null while it is absent) and what it lists. A broken file is refused. */
export async function readRootSettings(
  workspace: string,
): Promise<{ text: string | null; config: 'file' | 'missing'; specs: readonly RootSpec[] }> {
  let text: string;
  try {
    text = await readFile(path.join(workspace, DOCUMENT_ROOTS_FILE), 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { text: null, config: 'missing', specs: DEFAULT_ROOTS };
    throw new ActionFailure('CONFIG_UNREADABLE', 'document-roots.json could not be read', 'failed');
  }
  return { text, config: 'file', specs: parseDocumentRoots(text) };
}

/** Lists the direct .html children of every root, plus the root status and the reasons a file was not listed. */
export async function collect(place: CatalogPlace): Promise<Catalog> {
  const workspaceDirectory = await workspaceRealPath(place.content);
  const { config, specs } = await readRootSettings(place.workspace);
  const { roots, listed, allowedDirectories, shared } = await resolveRoots(place, workspaceDirectory, specs);
  const issues: CatalogIssue[] = [];
  const documents = new Map<string, CatalogDocument>();
  for (const item of listed) {
    if (item.directory === null) continue;
    let dirents: Dirent[];
    try {
      dirents = await readdir(item.directory, { withFileTypes: true });
    } catch {
      item.status.status = 'unreadable';
      continue;
    }
    for (const dirent of dirents.sort((left, right) => compare(left.name, right.name))) {
      if (!HTML_NAME.test(dirent.name)) continue;
      const found = await regularFile(workspaceDirectory, path.join(item.directory, dirent.name));
      if (typeof found === 'string') {
        issues.push({ code: found, root: item.spec.path, name: dirent.name });
        continue;
      }
      // A document is a direct child of a listed root, the same scope as the listing. A link may reach a file that no
      // listed root holds, such as a folder the roots file leaves out, or a file deeper inside a listed root. Neither is listed.
      // The test uses the real folder of the target, so the result never depends on the order of the roots.
      if (!allowedDirectories.includes(path.dirname(found.file))) {
        issues.push({ code: 'LINK_OUTSIDE_ROOTS', root: item.spec.path, name: dirent.name });
        continue;
      }
      const relativePath = path.relative(workspaceDirectory, found.file).split(path.sep).join('/');
      const { id, originalKey } = documentIds(place, relativePath);
      if (documents.has(id)) {
        issues.push({ code: 'DOCUMENT_DUPLICATE', root: item.spec.path, name: dirent.name });
        continue;
      }
      documents.set(id, {
        id,
        originalKey,
        name: dirent.name,
        group: item.spec.group,
        location: path.posix.dirname(relativePath),
        bytes: found.bytes,
        file: found.file,
        relativePath,
      });
    }
  }
  // Added after the listing: a link into the shared folder is not a listed document.
  if (shared !== null) allowedDirectories.push(shared);
  return {
    config,
    roots,
    documents: [...documents.values()].sort((left, right) => compare(left.relativePath, right.relativePath)),
    issues,
    allowedDirectories,
  };
}

async function workspaceRealPath(workspace: string): Promise<string> {
  if (!path.isAbsolute(workspace)) throw new ActionFailure('WORKSPACE_UNAVAILABLE', 'the workspace root is not absolute', 'failed');
  try {
    return await realpath(workspace);
  } catch {
    throw new ActionFailure('WORKSPACE_UNAVAILABLE', 'the workspace root cannot be read', 'failed');
  }
}

// A root is a real folder inside the workspace. A link that leaves it, or a file in place of it, is reported, not followed.
async function locate(workspaceDirectory: string, relativePath: string): Promise<{ directory: string } | { status: RootStatus }> {
  let directory: string;
  try {
    directory = await realpath(path.join(workspaceDirectory, relativePath));
  } catch (error) {
    return { status: errorCode(error) === 'ENOENT' ? 'missing' : 'unreadable' };
  }
  if (!isInside(workspaceDirectory, directory)) return { status: 'outside-workspace' };
  const info = await stat(directory).catch(() => null);
  if (!info?.isDirectory()) return { status: 'not-directory' };
  return { directory };
}

async function regularFile(workspaceDirectory: string, candidate: string): Promise<{ file: string; bytes: number } | string> {
  let file: string;
  try {
    file = await realpath(candidate);
  } catch {
    return 'LINK_BROKEN';
  }
  if (!isInside(workspaceDirectory, file)) return 'LINK_OUTSIDE_WORKSPACE';
  const info = await regularFileInfo(file);
  return info ? { file, bytes: info.size } : 'NOT_A_FILE';
}

async function regularFileInfo(file: string): Promise<{ size: number } | null> {
  const info = await stat(file).catch(() => null);
  return info?.isFile() ? { size: info.size } : null;
}

async function chunkOf(file: string, request: ContentRequest): Promise<ContentChunk> {
  const bytes = await readBounded(file, request.reference === undefined ? MAX_DOCUMENT_BYTES : MAX_ASSET_BYTES);
  const version = versionOf(bytes);
  if (request.version !== '' && request.version !== version) {
    throw refused('CONTENT_CHANGED', 'the file changed after the first chunk; read it again from the start');
  }
  if (request.offset > bytes.length || (request.offset > 0 && request.version === '')) {
    throw refused('INPUT_INVALID', 'offset needs the version the first chunk gave');
  }
  const end = Math.min(bytes.length, request.offset + CHUNK_BYTES);
  return {
    body: JSON.stringify({ base64: Buffer.from(bytes.subarray(request.offset, end)).toString('base64') }),
    result: { version, size: bytes.length, offset: request.offset, end, done: end === bytes.length },
  };
}

function versionOf(bytes: Uint8Array): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

async function readBounded(file: string, limit: number): Promise<Uint8Array> {
  const handle = await openVerified(file);
  try {
    const info = await handle.stat();
    if (info.size > limit) throw refused('CONTENT_TOO_LARGE', `the file is larger than ${limit} bytes`);
    const bytes = new Uint8Array(await handle.readFile());
    if (bytes.length > limit) throw refused('CONTENT_TOO_LARGE', `the file is larger than ${limit} bytes`);
    return bytes;
  } catch (error) {
    if (error instanceof ActionFailure) throw error;
    throw new ActionFailure('CONTENT_UNREADABLE', null, 'failed');
  } finally {
    await handle.close();
  }
}

/** Open once, reject symlinks and verify that the handle is still the catalogued path before reading from it. */
async function openVerified(file: string) {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    if (!samePath(await realpath(file), file)) throw new Error('catalogued path changed');
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const opened = await handle.stat();
    if (!opened.isFile() || !samePath(await realpath(file), file)) throw new Error('catalogued path changed');
    const current = await stat(file);
    if (!current.isFile() || current.dev !== opened.dev || current.ino !== opened.ino) {
      throw new Error('catalogued path changed');
    }
    return handle;
  } catch {
    if (handle) await handle.close().catch(() => undefined);
    throw new ActionFailure('CONTENT_UNREADABLE', null, 'failed');
  }
}

interface ContentRequest {
  documentId: string;
  offset: number;
  version: string;
  reference?: string;
}

interface AssetBatchRequest {
  documentId: string;
  version: string;
  items: AssetBatchItemInput[];
}

function readAssetBatchRequest(input: unknown): AssetBatchRequest {
  if (!isRecord(input) || Object.keys(input).some((key) => !['documentId', 'version', 'items'].includes(key))
    || typeof input.documentId !== 'string' || input.documentId.length < 1 || input.documentId.length > 64
    || typeof input.version !== 'string' || !VERSION_PATTERN.test(input.version)
    || !Array.isArray(input.items) || input.items.length > MAX_ASSET_BATCH_ITEMS) {
    throw refused('INPUT_INVALID', 'documentId, version and a bounded items array are required');
  }
  const items = input.items.map((value, index): AssetBatchItemInput => {
    if (!isRecord(value) || Object.keys(value).some((key) => !['reference', 'offset', 'version', 'knownVersion'].includes(key))
      || typeof value.reference !== 'string' || value.reference.length < 1 || value.reference.length > REFERENCE_MAX_CHARS
      || !Number.isSafeInteger(value.offset) || (value.offset as number) < 0 || (value.offset as number) > MAX_ASSET_BYTES
      || (value.version !== undefined && (typeof value.version !== 'string' || !VERSION_PATTERN.test(value.version)))
      || (value.knownVersion !== undefined && (typeof value.knownVersion !== 'string' || !VERSION_PATTERN.test(value.knownVersion)))
      || (value.version !== undefined && value.knownVersion !== undefined)
      || (value.offset !== 0 && value.version === undefined)
      || (value.knownVersion !== undefined && value.offset !== 0)) {
      throw refused('INPUT_INVALID', `items[${index}]`);
    }
    return {
      reference: value.reference,
      offset: value.offset as number,
      ...(value.version === undefined ? {} : { version: value.version as string }),
      ...(value.knownVersion === undefined ? {} : { knownVersion: value.knownVersion as string }),
    };
  });
  return { documentId: input.documentId, version: input.version, items };
}

function readContentRequest(input: unknown, withReference: boolean): ContentRequest {
  if (!isRecord(input)) throw refused('INPUT_INVALID');
  const { documentId: id, offset, version } = input;
  if (typeof id !== 'string' || id.length < 1 || id.length > 64) throw refused('INPUT_INVALID', 'documentId');
  if (!Number.isSafeInteger(offset) || (offset as number) < 0 || (offset as number) > MAX_DOCUMENT_BYTES) {
    throw refused('INPUT_INVALID', 'offset');
  }
  if (typeof version !== 'string' || (version !== '' && !VERSION_PATTERN.test(version))) throw refused('INPUT_INVALID', 'version');
  if (!withReference) return { documentId: id, offset: offset as number, version };
  if (typeof input.reference !== 'string') throw refused('INPUT_INVALID', 'reference');
  return { documentId: id, offset: offset as number, version, reference: input.reference };
}

export async function readTitle(file: string, name: string): Promise<string> {
  const handle = await openVerified(file);
  let head: string;
  try {
    const buffer = new Uint8Array(TITLE_SCAN_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, TITLE_SCAN_BYTES, 0);
    head = new TextDecoder().decode(buffer.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
  const match = /<title[^>]*>([\s\S]*?)<\/title>/iu.exec(head);
  const title = match ? collapse(match[1] ?? '') : '';
  return [...(title || name.replace(HTML_NAME, ''))].slice(0, TITLE_MAX_CHARS).join('');
}

function collapse(text: string): string {
  return text
    .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'").replaceAll('&#x27;', "'").replaceAll('&nbsp;', ' ').replaceAll('&amp;', '&')
    .replace(/\s+/gu, ' ')
    .trim();
}

function isInside(parent: string, child: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : `${parent}${path.sep}`);
}

function samePath(left: string, right: string): boolean {
  return left.normalize('NFC') === right.normalize('NFC');
}

function compare(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function errorCode(error: unknown): string | null {
  return isRecord(error) && typeof error.code === 'string' ? error.code : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function refused(code: string, detail: string | null = null): ActionFailure {
  return new ActionFailure(code, detail, 'rejected');
}
