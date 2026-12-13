// Reading the workspace for the backend (peek, load) and the CLI: the two definition files and the list of relation maps.
// Same safety rules as the maps in server.ts: the real path must sit inside the folder, a symbolic link is refused, and a
// size limit applies to the definition files. Only `node:` modules, no PATH or HOME, so it runs inside the App's backend.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { isValidMapId } from './map-format.mjs';
import { MAP_DIRECTORY } from './ontology.mjs';
import { formatDefinitionReadReason } from '../ui/copy.js';

export const MAX_DEFINITION_BYTES = 256 * 1024;
const DEFINITION_NAMES = { relations: 'relations.md', targets: 'targets.md' };

const sha16 = (...parts) => {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(part);
  return hash.digest('hex').slice(0, 16);
};

function isInside(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function lstatOrNull(path) {
  try { return lstatSync(path); } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
    throw error;
  }
}

function dataDirectory(root) {
  const workspace = realpathSync(root);
  const expected = join(workspace, MAP_DIRECTORY);
  if (!lstatOrNull(expected)) return null;
  const directory = realpathSync(expected);
  return isInside(workspace, directory) ? directory : null;
}

// A file that cannot be read: `error` is the English sentence (the CLI `lint` line and the tool result) and `reason` is the same thing
// as a code with its values, which the screen shows in the host language (copy.js `formatDefinitionReadReason`).
function unreadable(reason) {
  return { text: null, error: formatDefinitionReadReason('en', reason), reason, bytes: Buffer.alloc(0) };
}

function readOneDefinition(directory, name) {
  const file = join(directory, name);
  const stat = lstatOrNull(file);
  if (!stat) return { text: null, error: null, reason: null, bytes: Buffer.alloc(0) };
  if (stat.isSymbolicLink()) return unreadable({ code: 'symlink' });
  if (!stat.isFile()) return unreadable({ code: 'notFile' });
  if (stat.size > MAX_DEFINITION_BYTES) return unreadable({ code: 'tooLarge', kib: MAX_DEFINITION_BYTES / 1024 });
  try {
    const bytes = readFileSync(file);
    return { text: bytes.toString('utf8'), error: null, reason: null, bytes };
  } catch (error) {
    return unreadable({ code: 'unreadable', errno: error?.code ?? 'ERROR' });
  }
}

// → { relations: { text, error, reason }, targets: { text, error, reason }, present, version }
// `text` is null when the file is not there or could not be read (then `error` says why in English and `reason` is the same as a
// code with its values, or both are null for "not there").
// `present` is false only when there is nothing at all, which the backend reports as `ontology: null`.
// `version` is the SHA-256 (first 16 hex digits) of the bytes of relations.md followed by the bytes of targets.md.
export function readDefinitionFiles(root) {
  const empty = { text: null, error: null, reason: null };
  const nothing = { relations: empty, targets: empty, present: false, version: null };
  const data = dataDirectory(root);
  if (!data) return nothing;
  const directory = join(data, 'ontology');
  const folder = lstatOrNull(directory);
  if (!folder) return nothing;
  if (folder.isSymbolicLink() || !folder.isDirectory() || dirname(realpathSync(directory)) !== data) {
    const reason = { code: 'folder' };
    const error = formatDefinitionReadReason('en', reason);
    return { relations: { text: null, error, reason }, targets: { text: null, error, reason }, present: true, version: sha16('') };
  }
  const relations = readOneDefinition(directory, DEFINITION_NAMES.relations);
  const targets = readOneDefinition(directory, DEFINITION_NAMES.targets);
  const present = [relations, targets].some((item) => item.text !== null || item.error !== null);
  return {
    relations: { text: relations.text, error: relations.error, reason: relations.reason },
    targets: { text: targets.text, error: targets.error, reason: targets.reason },
    present,
    version: present ? sha16(relations.bytes, targets.bytes) : null,
  };
}

// The relation maps the App lists: direct `*.md` children, valid map IDs, no symbolic links, real path inside the folder.
function mapEntries(root) {
  const directory = dataDirectory(root);
  if (!directory) return [];
  const entries = [];
  for (const name of readdirSync(directory)) {
    if (!name.endsWith('.md')) continue;
    const mapId = name.slice(0, -3);
    if (!isValidMapId(mapId)) continue;
    const file = join(directory, name);
    try {
      if (lstatSync(file).isSymbolicLink()) continue;
      const realFile = realpathSync(file);
      if (!isInside(directory, realFile) || dirname(realFile) !== directory) continue;
      const stat = statSync(realFile);
      entries.push({ mapId, file: realFile, size: stat.size, mtimeMs: stat.mtimeMs });
    } catch {
      // A map that cannot be read should not hide the others.
    }
  }
  return entries;
}

// → [{ mapId, text, size, mtimeMs }], newest first, the order `load` lists them in.
export function listMapFiles(root) {
  const result = [];
  for (const entry of mapEntries(root)) {
    try {
      result.push({ mapId: entry.mapId, text: readFileSync(entry.file, 'utf8'), size: entry.size, mtimeMs: entry.mtimeMs });
    } catch {
      // See above.
    }
  }
  return result.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

// A hash of the names, sizes and modification times of the maps, without reading them.
export function mapListVersion(root) {
  const lines = mapEntries(root).map(({ mapId, size, mtimeMs }) => `${mapId}\u0000${size}\u0000${mtimeMs}`).sort();
  return sha16(lines.join('\n'));
}
