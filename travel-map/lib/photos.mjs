// Photo bytes of a trip folder: <workspace>/docs/trips/<tripId>/<file>. Node-only and read-only. The server keeps this
// Photos are binary and stay a desktop read; the trip documents go through the file
// kit (lib/kit-store.mjs). The reader is the `photo` of the store in lib/store.mjs.
import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { StorageError } from './errors.mjs';
import { MAX_PHOTO_BYTES, photoKind, photoMatchesName, validPhotoFile, validTripId } from './store.mjs';

export function createPhotoReader(root) {
  return (id, file, options) => readTripPhoto(root, id, file, options);
}

function inside(parent, target) {
  const relative = path.relative(parent, target);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

// The real folder of the trips, or null when the workspace has none yet.
async function tripsDirectory(root) {
  let rootReal;
  try {
    rootReal = await realpath(root);
  } catch {
    throw new StorageError('VALUE_INVALID', '워크스페이스를 읽을 수 없습니다.');
  }
  let directory;
  try {
    directory = await realpath(path.join(rootReal, 'docs', 'trips'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new StorageError('VALUE_INVALID', '여행 문서 폴더를 읽을 수 없습니다.');
  }
  if (!inside(rootReal, directory)) throw new StorageError('VALUE_INVALID', '여행 문서 폴더가 워크스페이스 밖을 가리킵니다.');
  return directory;
}

// Reads one photo of a trip folder. Throws StorageError with PHOTO_* codes. Symbolic links and folders escaping the
// trip folder are refused before any byte is read.
export async function readTripPhoto(root, id, file, { maxBytes = MAX_PHOTO_BYTES } = {}) {
  if (!validTripId(id)) throw new StorageError('TRIP_ID_INVALID');
  if (!validPhotoFile(file)) throw new StorageError('VALUE_INVALID', 'The photo file name must be one jpg, jpeg, png or webp name with no folder part.');
  const directory = await tripsDirectory(root);
  if (!directory) throw new StorageError('PHOTO_NOT_FOUND');
  let realTripDirectory;
  try {
    realTripDirectory = await realpath(path.join(directory, id));
  } catch {
    throw new StorageError('PHOTO_NOT_FOUND');
  }
  if (!inside(directory, realTripDirectory)) throw new StorageError('VALUE_INVALID', 'The trip folder points outside the workspace.');
  const target = path.join(realTripDirectory, file);
  let info;
  try {
    info = await lstat(target);
  } catch {
    throw new StorageError('PHOTO_NOT_FOUND');
  }
  if (info.isSymbolicLink() || !info.isFile()) throw new StorageError('VALUE_INVALID', 'The photo must be a regular file inside the trip folder.');
  if (info.size > maxBytes) throw new StorageError('PHOTO_TOO_LARGE');
  const bytes = await readFile(target);
  const kind = photoKind(bytes);
  if (!kind || !photoMatchesName(file, kind)) throw new StorageError('PHOTO_FORMAT_INVALID');
  return { bytes, mime: kind };
}
