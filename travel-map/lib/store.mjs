// The store contract between the engine core (lib/engine.mjs) and whatever keeps the trip files: the file kit's adapter in
// lib/kit-store.mjs (server.ts and the screen), or an in-memory fake in the tests. Pure: no node: imports.
//
//   store.list()                            -> [{ id, text, updatedAt }]   only ids that pass validTripId
//   store.read(id)                          -> { text, version, updatedAt }
//   store.write(id, text, expectedVersion)  -> { version }
//       expectedVersion null: create the file; DOCUMENT_CHANGED if the id exists in any form.
//       otherwise: compare-and-swap; TRIP_NOT_FOUND if missing, DOCUMENT_CHANGED if the version is not the current one.
//   store.photo(id, file, { maxBytes })     -> { bytes: Uint8Array, mime }   optional; absent on hosts without photo files
//
// Errors are StorageError (lib/errors.mjs) with a code from ERROR_CODES. A version is `sha256:` plus 64 lowercase hex over
// the file's raw bytes. Stores always emit that form; the engine also accepts a bare 64-hex value on input.

const HEX_64 = /^[a-f0-9]{64}$/;
const VERSION_PREFIX = 'sha256:';

export function normalizeVersion(value) {
  if (typeof value !== 'string') return null;
  if (HEX_64.test(value)) return `${VERSION_PREFIX}${value}`;
  if (value.startsWith(VERSION_PREFIX) && HEX_64.test(value.slice(VERSION_PREFIX.length))) return value;
  return null;
}

export function validTripId(id) {
  return typeof id === 'string' && /^(?:\d{4}-\d{2}-\d{2}|draft)-[a-z0-9가-힣-]{1,40}(?:-\d+)?$/.test(id)
    && !id.includes('..') && !id.endsWith('-');
}

export const MAX_PHOTO_BYTES = 600 * 1024;

const PHOTO_EXTENSION_TYPES = Object.freeze({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' });
const PNG_SIGNATURE = Object.freeze([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Photo bytes are identified by their first bytes, never by the file name alone.
export function photoKind(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) return 'image/png';
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

// A photo file name as a trip document writes it: one name inside the trip folder, no separators or dot segments.
export function validPhotoFile(file) {
  return typeof file === 'string' && file.length <= 120 && !file.includes('..')
    && /^[A-Za-z0-9가-힣_][A-Za-z0-9가-힣._ -]{0,100}\.(?:jpg|jpeg|png|webp)$/.test(file);
}

// True when the file name's extension names the image type that the bytes really are.
export function photoMatchesName(file, mime) {
  return PHOTO_EXTENSION_TYPES[file.split('.').pop().toLowerCase()] === mime;
}
