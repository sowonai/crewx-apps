#!/usr/bin/env node

import { createHash, randomBytes } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  AppError,
  fail,
  normalizeDailyEntry,
  normalizeTheme,
  normalizeWeeklyEntry,
  parseMarkdown,
  replaceThemeLine,
  serializeMarkdown,
  validateTitle,
} from './timetable-doc.mjs';
const EMPTY_VERSION = createHash('sha256').update(Buffer.alloc(0)).digest('hex');
const DOCUMENT_ID_PATTERN = /^tt_[a-f0-9]{32}$/;
const ROW_ID_PATTERN = /^row_(0|[1-9][0-9]*)$/;
const VERSION_PATTERN = /^[a-f0-9]{64}$/;

const MAX_LOCK_MS = 12_000;
const STALE_LOCK_MS = 30_000;


function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function assertDocumentId(id) {
  if (typeof id !== 'string' || !DOCUMENT_ID_PATTERN.test(id)) fail('INVALID_DOCUMENT_ID');
  return id;
}

function assertVersion(version) {
  if (typeof version !== 'string' || !VERSION_PATTERN.test(version)) fail('INPUT_INVALID');
  return version;
}

function isMissing(error) {
  return error?.code === 'ENOENT';
}

function isInside(base, target) {
  return target === base || target.startsWith(base + path.sep);
}

async function assertRealDirectory(directory, parent, required = true) {
  const resolved = path.resolve(directory);
  if (!isInside(parent, resolved)) fail('PATH_UNSAFE', 'failed');
  try {
    const stats = await fs.lstat(resolved);
    if (stats.isSymbolicLink() || !stats.isDirectory()) fail('PATH_UNSAFE', 'failed');
    const actual = await fs.realpath(resolved);
    if (actual !== resolved) fail('PATH_UNSAFE', 'failed');
    return resolved;
  } catch (error) {
    if (isMissing(error) && !required) return null;
    throw error;
  }
}

async function getPaths(workspaceRoot, createTimetables = false) {
  if (typeof workspaceRoot !== 'string' || !path.isAbsolute(workspaceRoot)) fail('WORKSPACE_UNAVAILABLE', 'failed');
  let workspace;
  try {
    workspace = await fs.realpath(workspaceRoot);
  } catch {
    fail('WORKSPACE_UNAVAILABLE', 'failed');
  }
  const docs = await assertRealDirectory(path.join(workspace, 'docs'), workspace);
  const directory = path.join(docs, 'timetables');
  if (createTimetables) {
    try {
      await fs.mkdir(directory, { mode: 0o700 });
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
  }
  const timetables = await assertRealDirectory(directory, docs, false);
  return { workspace, timetables };
}

async function readDocument(paths, id) {
  assertDocumentId(id);
  if (!paths.timetables) fail('DOCUMENT_NOT_FOUND');
  const target = path.join(paths.timetables, id + '.md');
  if (!isInside(paths.timetables, target)) fail('PATH_UNSAFE', 'failed');
  let handle;
  try {
    const before = await fs.lstat(target);
    if (before.isSymbolicLink() || !before.isFile()) fail('PATH_UNSAFE', 'failed');
    handle = await fs.open(target, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
    const stats = await handle.stat();
    if (!stats.isFile()) fail('PATH_UNSAFE', 'failed');
    const actual = await fs.realpath(target);
    if (actual !== target) fail('PATH_UNSAFE', 'failed');
    const bytes = await handle.readFile();
    const markdown = bytes.toString('utf8');
    if (!Buffer.from(markdown, 'utf8').equals(bytes)) fail('PARSE_ERROR', 'failed');
    return { id, bytes, markdown, version: sha256(bytes), dev: stats.dev, ino: stats.ino };
  } catch (error) {
    if (isMissing(error)) fail('DOCUMENT_NOT_FOUND');
    if (error?.code === 'ELOOP') fail('PATH_UNSAFE', 'failed');
    throw error;
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function listDocuments(paths) {
  if (!paths.timetables) return [];
  const dirents = await fs.readdir(paths.timetables, { withFileTypes: true });
  const ids = dirents
    .filter((entry) => entry.name.endsWith('.md'))
    .map((entry) => entry.name.slice(0, -3))
    .filter((id) => DOCUMENT_ID_PATTERN.test(id))
    .sort((a, b) => a.localeCompare(b));
  const result = [];
  for (const id of ids) {
    const file = await readDocument(paths, id);
    const parsed = parseMarkdown(file.markdown);
    result.push({ id, title: parsed.title, type: parsed.type, theme: parsed.theme, version: file.version, entries: parsed.entries });
  }
  return result;
}

function emptyProjection() {
  return { documents: [], selectedId: '', title: '', type: '', theme: '', version: EMPTY_VERSION, entries: [] };
}

function makeProjection(documents, selected) {
  if (!selected) return emptyProjection();
  return {
    documents: documents.map(({ id, title, type, theme }) => ({ id, title, type, theme })),
    selectedId: selected.id,
    title: selected.title,
    type: selected.type,
    theme: selected.theme ?? '',
    version: selected.version,
    entries: selected.entries.map((entry, index) => selected.type === 'daily'
      ? { id: 'row_' + index, start: entry.start, end: entry.end, title: entry.title }
      : {
        id: 'row_' + index,
        days: [...entry.days],
        start: entry.start,
        end: entry.end,
        title: entry.title,
        location: entry.location,
      }),
  };
}

function projectSelection(documents, preferredId, fallbackId) {
  if (preferredId !== undefined && preferredId !== null) {
    const preferred = documents.find((document) => document.id === preferredId);
    if (preferred) return preferred;
  }
  if (fallbackId) {
    const fallback = documents.find((document) => document.id === fallbackId);
    if (fallback) return fallback;
  }
  return documents[0] ?? null;
}

async function getCurrentDocument(paths, id, expectedVersion) {
  assertDocumentId(id);
  assertVersion(expectedVersion);
  const current = await readDocument(paths, id);
  if (current.version !== expectedVersion) fail('DOCUMENT_CHANGED');
  const parsed = parseMarkdown(current.markdown);
  return { ...current, ...parsed };
}

async function acquireWriteLock(paths) {
  const directory = paths.timetables;
  if (!directory) fail('DOCUMENT_NOT_FOUND');
  const lockPath = path.join(directory, '.write.lock');
  const started = Date.now();
  while (Date.now() - started < MAX_LOCK_MS) {
    try {
      const handle = await fs.open(lockPath, 'wx', 0o600);
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, createdAt: Date.now() }));
        await handle.sync();
        const openedStat = await handle.stat();
        return async () => {
          await handle.close().catch(() => {});
          try {
            const current = await fs.lstat(lockPath);
            if (!current.isSymbolicLink() && current.dev === openedStat.dev && current.ino === openedStat.ino) {
              await fs.unlink(lockPath);
            }
          } catch (error) {
            if (!isMissing(error)) throw error;
          }
        };
      } catch (error) {
        await handle.close().catch(() => {});
        await fs.unlink(lockPath).catch(() => {});
        throw error;
      }
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      let stats;
      try {
        stats = await fs.lstat(lockPath);
      } catch (statError) {
        if (isMissing(statError)) continue;
        throw statError;
      }
      if (stats.isSymbolicLink() || !stats.isFile()) fail('PATH_UNSAFE', 'failed');
      if (Date.now() - stats.mtimeMs > STALE_LOCK_MS) {
        await fs.unlink(lockPath).catch((unlinkError) => {
          if (!isMissing(unlinkError)) throw unlinkError;
        });
        continue;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  fail('LOCK_TIMEOUT', 'failed');
}

async function syncDirectory(directory) {
  let handle;
  try {
    handle = await fs.open(directory, fsConstants.O_RDONLY);
    await handle.sync();
  } catch {
    // Some platforms do not allow fsync on directories; the file itself is synced.
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function writeAtomically(paths, id, markdown, expectedVersion, createOnly = false) {
  assertDocumentId(id);
  if (!paths.timetables) fail('PATH_UNSAFE', 'failed');
  const target = path.join(paths.timetables, id + '.md');
  const temp = path.join(paths.timetables, '.tmp-' + randomBytes(12).toString('hex'));
  if (!isInside(paths.timetables, target) || !isInside(paths.timetables, temp)) fail('PATH_UNSAFE', 'failed');
  let handle;
  try {
    handle = await fs.open(temp, 'wx', 0o600);
    await handle.writeFile(markdown, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;
    if (createOnly) {
      await fs.link(temp, target);
      await fs.unlink(temp);
    } else {
      const latest = await readDocument(paths, id);
      if (latest.version !== expectedVersion) fail('DOCUMENT_CHANGED');
      await fs.rename(temp, target);
    }
    await syncDirectory(paths.timetables);
  } catch (error) {
    if (error?.code === 'EEXIST' && createOnly) fail('DOCUMENT_EXISTS');
    if (isMissing(error) && !createOnly) fail('DOCUMENT_NOT_FOUND');
    throw error;
  } finally {
    await handle?.close().catch(() => {});
    await fs.unlink(temp).catch(() => {});
  }
}

function newDocumentId() {
  return 'tt_' + randomBytes(16).toString('hex');
}

async function refreshedState(paths, selectedId) {
  const documents = await listDocuments(paths);
  const selected = projectSelection(documents, selectedId, null);
  return makeProjection(documents, selected);
}

async function runLoad(request, workspaceRoot) {
  const input = request.input ?? {};
  const currentState = request.state ?? {};
  const paths = await getPaths(workspaceRoot, false);
  const documents = await listDocuments(paths);
  let preferredId;
  if (input.documentId !== undefined) {
    preferredId = assertDocumentId(input.documentId);
    if (!documents.some((document) => document.id === preferredId)) fail('DOCUMENT_NOT_FOUND');
  }
  const currentId = typeof currentState.selectedId === 'string' && DOCUMENT_ID_PATTERN.test(currentState.selectedId)
    ? currentState.selectedId
    : null;
  const selected = projectSelection(documents, preferredId, currentId);
  return { state: makeProjection(documents, selected) };
}

function validateRowId(id, entryCount, allowNew = false) {
  if (allowNew && id === undefined) return entryCount;
  if (typeof id !== 'string' || !ROW_ID_PATTERN.test(id)) fail('INVALID_ENTRY_ID');
  const index = Number(id.slice(4));
  if (!Number.isSafeInteger(index)) fail('INVALID_ENTRY_ID');
  if (index >= entryCount) fail('ENTRY_NOT_FOUND');
  return index;
}

function normalizeApiEntry(type, input) {
  if (type === 'daily') {
    if (input.days !== undefined || (input.location !== undefined && input.location !== '')) fail('INPUT_INVALID');
    return normalizeDailyEntry(input);
  }
  if (input.days === undefined) fail('INVALID_DAYS');
  return normalizeWeeklyEntry(input);
}

async function runWriteAction(request, workspaceRoot) {
  const actionId = request.actionId;
  const input = request.input ?? {};
  const paths = await getPaths(workspaceRoot, actionId === 'create_timetable');
  if (actionId !== 'create_timetable' && !paths.timetables) fail('DOCUMENT_NOT_FOUND');
  const release = await acquireWriteLock(paths);
  try {
    const documents = await listDocuments(paths);
    if (actionId === 'create_timetable') {
      const title = validateTitle(input.title);
      if (input.type !== 'daily' && input.type !== 'weekly') fail('INVALID_TYPE');
      const theme = input.type === 'daily' ? 'pinkcat' : 'simple';
      const markdown = serializeMarkdown(title, input.type, [], theme);
      let id;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        id = newDocumentId();
        try {
          await writeAtomically(paths, id, markdown, undefined, true);
          break;
        } catch (error) {
          if (error?.code !== 'DOCUMENT_EXISTS' || attempt === 4) throw error;
        }
      }
      return { state: await refreshedState(paths, id) };
    }

    const id = assertDocumentId(input.documentId);
    const current = await getCurrentDocument(paths, id, input.expectedVersion);

    if (actionId === 'rename_timetable') {
      const title = validateTitle(input.title);
      const markdown = serializeMarkdown(title, current.type, current.entries, current.theme);
      await writeAtomically(paths, id, markdown, input.expectedVersion);
      return { state: await refreshedState(paths, id) };
    }

    if (actionId === 'delete_timetable') {
      const fresh = await readDocument(paths, id);
      if (fresh.version !== input.expectedVersion) fail('DOCUMENT_CHANGED');
      const target = path.join(paths.timetables, id + '.md');
      await fs.unlink(target);
      await syncDirectory(paths.timetables);
      return { state: await refreshedState(paths, null) };
    }

    if (actionId === 'upsert_entry') {
      const entries = [...current.entries];
      const index = validateRowId(input.id, entries.length, true);
      const replacement = normalizeApiEntry(current.type, input);
      if (index < entries.length) entries[index] = replacement;
      else entries.push(replacement);
      const markdown = serializeMarkdown(current.title, current.type, entries, current.theme);
      await writeAtomically(paths, id, markdown, input.expectedVersion);
      return { state: await refreshedState(paths, id) };
    }

    if (actionId === 'delete_entry') {
      const index = validateRowId(input.entryId, current.entries.length);
      const entries = current.entries.filter((_, entryIndex) => entryIndex !== index);
      await writeAtomically(paths, id, serializeMarkdown(current.title, current.type, entries, current.theme), input.expectedVersion);
      return { state: await refreshedState(paths, id) };
    }

    if (actionId === 'replace_markdown') {
      if (typeof input.markdown !== 'string') fail('INPUT_INVALID');
      const parsed = parseMarkdown(input.markdown);
      const markdown = serializeMarkdown(parsed.title, parsed.type, parsed.entries, parsed.theme);
      await writeAtomically(paths, id, markdown, input.expectedVersion);
      return { state: await refreshedState(paths, id) };
    }

    if (actionId === 'set_theme') {
      const theme = normalizeTheme(input.theme, false);
      await writeAtomically(paths, id, replaceThemeLine(current.markdown, theme), input.expectedVersion);
      return { state: await refreshedState(paths, id) };
    }

    fail('UNKNOWN_ACTION', 'failed');
  } finally {
    await release().catch(() => {});
  }
}

export async function processRequest(request, workspaceRoot = process.env.CREWX_WORKSPACE_ROOT) {
  const originalState = request && request.state && typeof request.state === 'object' && !Array.isArray(request.state)
    ? request.state
    : emptyProjection();
  try {
    if (!request || request.schemaVersion !== 1 || typeof request.actionId !== 'string') fail('INPUT_INVALID');
    if (request.actionId === 'load') return await runLoad(request, workspaceRoot);
    if (!['create_timetable', 'rename_timetable', 'delete_timetable', 'upsert_entry', 'delete_entry', 'replace_markdown', 'set_theme'].includes(request.actionId)) {
      fail('UNKNOWN_ACTION', 'failed');
    }
    return await runWriteAction(request, workspaceRoot);
  } catch (error) {
    if (error instanceof AppError) {
      return { outcome: error.outcome, errorCode: error.code, state: originalState };
    }
    return { outcome: 'failed', errorCode: 'FILESYSTEM_ERROR', state: originalState };
  }
}

export { EMPTY_VERSION, DOCUMENT_ID_PATTERN, ROW_ID_PATTERN };
