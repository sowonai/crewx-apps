// The trip store over the App file kit: the store contract of lib/store.mjs, on top of the three file calls an App has.
// The server passes `appFiles(this)` (list, read, write). The screen passes the same three calls built on
// the app-ui helpers (listFiles, readFile, writeFile). Both give { items, next }, { ref, text, version } and
// { ref, version }, and throw an error with the file tool's code. Pure: no node: imports.
import { StorageError } from './errors.mjs';
import { validTripId } from './store.mjs';

// The file tools' codes as the engine's stable codes. A code not listed here is a file the engine cannot read.
const ENGINE_CODE_OF = Object.freeze({
  DOCUMENT_CHANGED: 'DOCUMENT_CHANGED',
  FILE_NOT_FOUND: 'TRIP_NOT_FOUND',
  INVALID_REF: 'TRIP_ID_INVALID',
  FILE_BUSY: 'FILE_BUSY',
});

// TOO_LARGE is the kit's one size code. A text too long to write is a value the person can shorten (VALUE_INVALID); a
// document too long to read is one the screen cannot show (DOCUMENT_UNREADABLE).
// `fixed` is the fixed edit mode, where the window opens one document only. There the host's FILE_NOT_FOUND means a file this
// window is not given (or one that is gone), so it keeps its own code: it is not a trip missing from a list (TRIP_NOT_FOUND).
export function engineCodeOf(code, { writing = false, fixed = false } = {}) {
  if (code === 'TOO_LARGE') return writing ? 'VALUE_INVALID' : 'DOCUMENT_UNREADABLE';
  if (fixed && code === 'FILE_NOT_FOUND') return 'FILE_NOT_FOUND';
  return Object.hasOwn(ENGINE_CODE_OF, code) ? ENGINE_CODE_OF[code] : 'DOCUMENT_UNREADABLE';
}

// A trip id is a ref with no folder part, the `.md` extension, and a name that passes validTripId.
function tripIdOf(ref) {
  if (typeof ref !== 'string' || ref.includes('/') || !ref.endsWith('.md')) return null;
  const id = ref.slice(0, -3);
  return validTripId(id) ? id : null;
}

function refOf(id) {
  if (!validTripId(id)) throw new StorageError('TRIP_ID_INVALID');
  return `${id}.md`;
}

async function guard(call, { writing = false, fixed = false } = {}) {
  try {
    return await call();
  } catch (error) {
    throw new StorageError(engineCodeOf(error?.code, { writing, fixed }));
  }
}

// `files` is { list({ after }), read(ref), write(ref, text, expectedVersion) }. `photo` is optional: the server's photo
// reader, absent on the screen, where photos come from the action tool. `fixed` is the fixed edit mode (see engineCodeOf).
export function createKitStore(files, { photo, fixed = false } = {}) {
  // The text of each file by version: a file whose version the listing shows unchanged is not read again.
  const texts = new Map();

  async function textOf(item) {
    const known = texts.get(item.ref);
    if (known?.version === item.version) return known.text;
    const file = await guard(() => files.read(item.ref), { fixed });
    texts.set(item.ref, { version: file.version, text: file.text });
    return file.text;
  }

  const store = {
    async list() {
      const found = [];
      let after;
      for (;;) {
        const page = await guard(() => files.list(after === undefined ? {} : { after }), { fixed });
        for (const item of page.items) {
          const id = tripIdOf(item.ref);
          if (id === null) continue;
          // One file that cannot be read does not fail the list. A file that vanished since the listing is left out. Any
          // other failure keeps the trip by its id with no text, and opening it gives DOCUMENT_UNREADABLE. textOf caches
          // only a read that worked, so a failed file is read again next time.
          try {
            found.push({ id, text: await textOf(item), updatedAt: item.modifiedAt });
          } catch (error) {
            if (error.code === 'TRIP_NOT_FOUND' || error.code === 'FILE_NOT_FOUND') continue;
            found.push({ id, text: '', updatedAt: item.modifiedAt });
          }
        }
        if (page.next === null || page.next === undefined) return found;
        after = page.next;
      }
    },
    async read(id) {
      const ref = refOf(id);
      const file = await guard(() => files.read(ref), { fixed });
      texts.set(ref, { version: file.version, text: file.text });
      return { text: file.text, version: file.version };
    },
    async write(id, text, expectedVersion) {
      const ref = refOf(id);
      const written = await guard(() => files.write(ref, text, expectedVersion), { writing: true, fixed });
      texts.set(ref, { version: written.version, text });
      return { version: written.version };
    },
  };
  if (photo) store.photo = photo;
  return store;
}
