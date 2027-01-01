// The injected media script: the document frame's side of the media contract in media-protocol.ts. It runs first in the head of the
// frame's srcdoc. It rewrites image references from a table the screen built when the document opened, synchronously and before the
// browser fetches, and it asks the screen for any image the table does not hold. It sends nothing except sign requests, and it reads
// nothing from the document except the src and srcset of images and sources.

import {
  MEDIA_MESSAGE_NAMESPACE,
  MEDIA_MESSAGE_VERSION,
  MEDIA_PATH_MAX_LENGTH,
  MEDIA_ROUTE_PREFIX,
  MEDIA_SIGN_BATCH,
  MEDIA_URL_MAX_LENGTH,
  isMediaRouteUrl,
} from './media-protocol';

export interface MediaScriptConfig {
  documentId: string;
  documentEpoch: string;
  /** The document's workspace folder: POSIX, no leading or trailing slash, for example docs/wireframe. */
  directory: string;
  /** Resolved workspace path of an image -> the URL the frame shows for it: a signed route URL, or a data: copy. */
  table: Readonly<Record<string, string>>;
}

const DOCUMENT_ID = /^doc_[0-9a-f]{32}$/u;
const EPOCH = /^[0-9a-f]{32}$/u;
const DATA_IMAGE_URL = /^data:image\/(?:png|jpeg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/]*={0,2}$/u;
const PATH_CONTROL = /[\u0000-\u001f\u007f-\u009f\\]/u;
const SCRIPT_ESCAPES = new RegExp('[<>&' + String.fromCharCode(0x2028, 0x2029) + ']', 'gu');

/**
 * The text of the media script for one document: `(()=>{const CONFIG=<json>;<client>})();`. The config is JSON with every character
 * that could end or open markup escaped, so the script never closes early inside srcdoc. The caller sets MEDIA_SCRIPT_ATTRIBUTE on
 * the element it puts this text into.
 */
export function mediaScriptBody(config: MediaScriptConfig): string {
  if (!DOCUMENT_ID.test(config.documentId) || !EPOCH.test(config.documentEpoch)) throw new Error('The media identity is not valid.');
  if (!isWorkspacePath(config.directory)) throw new Error('The media folder is not valid.');
  const table = Object.entries(config.table).map(([path, url]) => {
    if (!isWorkspacePath(path) || !(isMediaRouteUrl(url) || DATA_IMAGE_URL.test(url))) throw new Error('The media table is not valid.');
    return [path, url] as const;
  });
  const payload = {
    documentId: config.documentId,
    documentEpoch: config.documentEpoch,
    directory: config.directory,
    table: Object.fromEntries(table),
    protocol: {
      namespace: MEDIA_MESSAGE_NAMESPACE,
      version: MEDIA_MESSAGE_VERSION,
      routePrefix: MEDIA_ROUTE_PREFIX,
      batch: MEDIA_SIGN_BATCH,
      pathMax: MEDIA_PATH_MAX_LENGTH,
      urlMax: MEDIA_URL_MAX_LENGTH,
    },
  };
  const json = JSON.stringify(payload).replace(SCRIPT_ESCAPES, character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return `(()=>{const CONFIG=${json};${MEDIA_CLIENT_SOURCE}})();`;
}

/** A workspace path as the table keys and the folder must be: no leading or trailing slash, no empty, '.' or '..' segment, no control or backslash. */
function isWorkspacePath(path: string): boolean {
  return path.length > 0 && path.length <= MEDIA_PATH_MAX_LENGTH && !PATH_CONTROL.test(path) && !path.startsWith('/') && !path.endsWith('/')
    && path.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..');
}

// The client runs inside the frame, so it cannot import anything. Its checks mirror media-protocol.ts; the screen repeats them.
const MEDIA_CLIENT_SOURCE = String.raw`
const P = CONFIG.protocol;
const DOCUMENT_ID = CONFIG.documentId;
const EPOCH = CONFIG.documentEpoch;
const DIRECTORY = CONFIG.directory;
const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const IMAGE_PATH = /\.(?:png|jpe?g|gif|webp|svg)$/i;
const PATH_CONTROL = /[\u0000-\u001f\u007f-\u009f\\]/;
const URL_CONTROL = /[\u0000- \u007f-\u009f\\]/;
const TABLE = new Map(Object.entries(CONFIG.table));
const ROUTE_PATHS = new Map();
const WAITING = new Map();
const HELD = new WeakMap();
const RETRIED = new WeakSet();
const SHADOW_ROOTS = new Set();
const SIGN_QUEUE = new Set();
let flushScheduled = false;

const NO_PATHS = new Set();
const nativeSetAttribute = Element.prototype.setAttribute;
const nativeRemoveAttribute = Element.prototype.removeAttribute;
const nativeAttachShadow = Element.prototype.attachShadow;
const nativeSrc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
const nativeImageSrcset = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'srcset');
const nativeSourceSrcset = Object.getOwnPropertyDescriptor(HTMLSourceElement.prototype, 'srcset');

function isHtml(element, name) {
  return element !== null && typeof element === 'object' && element.namespaceURI === HTML_NAMESPACE && element.localName === name;
}

function mediaAttribute(element, attribute) {
  if (attribute === 'src') return isHtml(element, 'img');
  if (attribute === 'srcset') return isHtml(element, 'img') || isHtml(element, 'source');
  return false;
}

function pathShape(path) {
  return typeof path === 'string' && path.length > 0 && path.length <= P.pathMax && !PATH_CONTROL.test(path);
}

function routeUrl(url) {
  if (typeof url !== 'string' || url.length === 0 || url.length > P.urlMax || URL_CONTROL.test(url)) return false;
  if (url.indexOf(P.routePrefix) === 0) return true;
  try {
    const parsed = new URL(url);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.pathname.indexOf(P.routePrefix) === 0;
  } catch (error) {
    return false;
  }
}

// A src or srcset value as the document wrote it, resolved against the document's folder. Null for anything that is not a
// relative reference inside the workspace.
function resolvePath(value) {
  if (typeof value !== 'string') return null;
  let reference = value.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '');
  if (reference === '' || reference.charAt(0) === '#' || reference.charAt(0) === '/') return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(reference)) return null;
  const cut = reference.search(/[?#]/);
  if (cut >= 0) reference = reference.slice(0, cut);
  try {
    reference = decodeURI(reference);
  } catch (error) {
    // A reference that is not valid percent-encoding is used as written.
  }
  if (reference === '' || PATH_CONTROL.test(reference)) return null;
  const segments = [];
  for (const segment of (DIRECTORY + '/' + reference).split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments.length === 0 ? null : segments.join('/');
}

function imagePath(value) {
  const path = resolvePath(value);
  return path !== null && IMAGE_PATH.test(path) ? path : null;
}

function parseSrcset(value) {
  const candidates = [];
  for (const piece of value.split(',')) {
    const text = piece.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '');
    if (text === '') continue;
    const space = text.search(/[\t\n\f\r ]/);
    const url = space < 0 ? text : text.slice(0, space);
    const descriptor = space < 0 ? '' : text.slice(space).replace(/^[\t\n\f\r ]+/, '');
    candidates.push({ url, descriptor, path: imagePath(url) });
  }
  return candidates;
}

function release(element, attribute) {
  const held = HELD.get(element);
  if (held && held[attribute]) {
    held[attribute].cancelled = true;
    held[attribute] = null;
  }
}

function isHeld(element, attribute) {
  const held = HELD.get(element);
  return held !== undefined && held[attribute] != null;
}

// Keeps a write until every path it needs is in the table or refused by the screen. The attribute keeps its value meanwhile.
function hold(element, attribute, raw, paths) {
  const item = { element, attribute, raw, paths: new Set(paths), refused: new Set(), cancelled: false, done: false };
  let held = HELD.get(element);
  if (!held) {
    held = {};
    HELD.set(element, held);
  }
  held[attribute] = item;
  for (const path of item.paths) {
    let waiting = WAITING.get(path);
    if (!waiting) {
      waiting = new Set();
      WAITING.set(path, waiting);
    }
    waiting.add(item);
    queueSign(path);
  }
}

function redo(item) {
  item.done = true;
  const held = HELD.get(item.element);
  if (held && held[item.attribute] === item) held[item.attribute] = null;
  writeValue(item.element, item.attribute, item.raw, true, item.refused);
}

// Writes a src or srcset value: the table's URL where the table has one, the value as written where it is not an image in the
// workspace, and a held write where the table lacks it. A path the screen refused (in refused) is absent: a src is removed, and a
// srcset drops that candidate. force is set by a page write; a scan of the document passes false and leaves an attribute that
// already reads right alone.
function writeValue(element, attribute, raw, force, refused) {
  release(element, attribute);
  const gone = refused || NO_PATHS;
  let next;
  if (attribute === 'src') {
    const path = imagePath(raw);
    if (path === null) {
      next = raw;
    } else if (TABLE.has(path)) {
      next = TABLE.get(path);
    } else if (gone.has(path)) {
      absent(element, attribute);
      return;
    } else {
      hold(element, attribute, raw, [path]);
      return;
    }
  } else {
    const candidates = parseSrcset(raw);
    if (!candidates.some(candidate => candidate.path !== null)) {
      next = raw;
    } else {
      const missing = [];
      const parts = [];
      for (const candidate of candidates) {
        let url = candidate.url;
        if (candidate.path !== null) {
          if (gone.has(candidate.path)) continue;
          if (TABLE.has(candidate.path)) url = TABLE.get(candidate.path);
          else missing.push(candidate.path);
        }
        parts.push(candidate.descriptor === '' ? url : url + ' ' + candidate.descriptor);
      }
      if (missing.length > 0) {
        hold(element, attribute, raw, missing);
        return;
      }
      if (parts.length === 0) {
        absent(element, attribute);
        return;
      }
      next = parts.join(', ');
    }
  }
  if (!force && element.getAttribute(attribute) === next) return;
  RETRIED.delete(element);
  nativeSetAttribute.call(element, attribute, next);
}

// An image the screen refused has no source: the attribute is removed, so the element shows nothing in its place.
function absent(element, attribute) {
  RETRIED.delete(element);
  nativeRemoveAttribute.call(element, attribute);
}

function scanElement(element) {
  if (isHtml(element, 'img') && element.hasAttribute('src') && !isHeld(element, 'src')) {
    writeValue(element, 'src', element.getAttribute('src'), false);
  }
  if (mediaAttribute(element, 'srcset') && element.hasAttribute('srcset') && !isHeld(element, 'srcset')) {
    writeValue(element, 'srcset', element.getAttribute('srcset'), false);
  }
}

function scanTree(node) {
  if (node === null || typeof node !== 'object' || node.nodeType !== 1) return;
  scanElement(node);
  for (const element of node.querySelectorAll('img, source')) scanElement(element);
}

function observe(root) {
  const observer = new MutationObserver(records => {
    try {
      for (const record of records) {
        for (const node of record.addedNodes) scanTree(node);
      }
    } catch (error) {
      // A node that cannot be read is left as it is.
    }
  });
  observer.observe(root, { childList: true, subtree: true });
  root.addEventListener('error', onError, true);
}

// One retry per image source: a failed route URL asks the screen once for a fresh one. The page writing the source again starts over.
function onError(event) {
  try {
    const element = event.target;
    if (!isHtml(element, 'img')) return;
    const current = element.getAttribute('src');
    const path = current === null ? undefined : ROUTE_PATHS.get(current);
    if (path === undefined || TABLE.get(path) !== current || RETRIED.has(element)) return;
    // A failure of an earlier source, such as one blocked before the rewrite, is not this source's failure.
    const attempted = element.currentSrc;
    if (typeof attempted === 'string' && attempted !== '' && attempted !== new URL(current, document.baseURI).href) return;
    RETRIED.add(element);
    queueSign(path);
  } catch (error) {
    // An error event that cannot be read is ignored: the frame keeps the URL it has.
  }
}

function eachMediaElement(action) {
  for (const root of [document, ...SHADOW_ROOTS]) {
    for (const element of root.querySelectorAll('img, source')) action(element);
  }
}

function replaceSrcsetUrl(value, previous, next) {
  return value.split(',').map(piece => {
    const lead = piece.match(/^[\t\n\f\r ]*/)[0];
    const rest = piece.slice(lead.length);
    const space = rest.search(/[\t\n\f\r ]/);
    const url = space < 0 ? rest : rest.slice(0, space);
    return url === previous ? lead + next + rest.slice(url.length) : piece;
  }).join(',');
}

// A renewed URL replaces the one an image holds, so an image keeps working when its old URL expires.
function renew(previous, next) {
  eachMediaElement(element => {
    if (isHtml(element, 'img') && element.getAttribute('src') === previous) nativeSetAttribute.call(element, 'src', next);
    const srcset = element.getAttribute('srcset');
    if (srcset !== null && mediaAttribute(element, 'srcset')) {
      const replaced = replaceSrcsetUrl(srcset, previous, next);
      if (replaced !== srcset) nativeSetAttribute.call(element, 'srcset', replaced);
    }
  });
}

// The screen refused a path: each held write that waits for it goes on without it, and that image is absent in the write.
function refuse(path) {
  const waiting = WAITING.get(path);
  if (waiting === undefined) return;
  WAITING.delete(path);
  for (const item of waiting) {
    if (item.cancelled || item.done) continue;
    item.paths.delete(path);
    item.refused.add(path);
    if (item.paths.size === 0) redo(item);
  }
}

function applyEntries(entries) {
  for (const entry of entries) {
    if (entry.url === null) {
      refuse(entry.path);
      continue;
    }
    const previous = TABLE.get(entry.path);
    TABLE.set(entry.path, entry.url);
    if (routeUrl(entry.url)) ROUTE_PATHS.set(entry.url, entry.path);
    const waiting = WAITING.get(entry.path);
    if (waiting !== undefined) {
      WAITING.delete(entry.path);
      for (const item of waiting) {
        if (item.cancelled || item.done) continue;
        item.paths.delete(entry.path);
        if (item.paths.size === 0) redo(item);
      }
    }
    if (previous !== undefined && previous !== entry.url) renew(previous, entry.url);
  }
}

function exactKeys(value, keys) {
  const actual = Object.keys(value).sort();
  return actual.length === keys.length && actual.every((key, index) => key === keys[index]);
}

// The same checks as readMediaEntriesMessage in media-protocol.ts. Anything else is dropped.
function readEntries(data) {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
  if (!exactKeys(data, ['documentEpoch', 'documentId', 'entries', 'namespace', 'type', 'version'])) return null;
  if (data.namespace !== P.namespace || data.version !== P.version || data.type !== 'entries') return null;
  if (data.documentId !== DOCUMENT_ID || data.documentEpoch !== EPOCH) return null;
  const list = data.entries;
  if (!Array.isArray(list) || list.length > P.batch) return null;
  const entries = [];
  for (const entry of list) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry) || !exactKeys(entry, ['path', 'url'])) return null;
    if (!pathShape(entry.path) || (entry.url !== null && !routeUrl(entry.url))) return null;
    entries.push({ path: entry.path, url: entry.url });
  }
  return entries;
}

function queueSign(path) {
  SIGN_QUEUE.add(path);
  if (!flushScheduled) {
    flushScheduled = true;
    setTimeout(flushSign, 0);
  }
}

// One macrotask's paths go out as one message per batch. Nothing else is sent to the screen.
function flushSign() {
  flushScheduled = false;
  const paths = Array.from(SIGN_QUEUE);
  SIGN_QUEUE.clear();
  for (let start = 0; start < paths.length; start += P.batch) {
    try {
      window.parent.postMessage({
        namespace: P.namespace, version: P.version, type: 'sign', documentId: DOCUMENT_ID, documentEpoch: EPOCH,
        paths: paths.slice(start, start + P.batch),
      }, '*');
    } catch (error) {
      // The screen may be gone; the images then keep what they show.
    }
  }
}

function wrapSetter(prototype, attribute, descriptor, tag) {
  if (!descriptor || typeof descriptor.set !== 'function') return;
  Object.defineProperty(prototype, attribute, {
    configurable: true,
    enumerable: descriptor.enumerable,
    get: descriptor.get,
    set: function (value) {
      if (isHtml(this, tag)) writeValue(this, attribute, String(value), true);
      else descriptor.set.call(this, value);
    },
  });
}

wrapSetter(HTMLImageElement.prototype, 'src', nativeSrc, 'img');
wrapSetter(HTMLImageElement.prototype, 'srcset', nativeImageSrcset, 'img');
wrapSetter(HTMLSourceElement.prototype, 'srcset', nativeSourceSrcset, 'source');

Element.prototype.setAttribute = function setAttribute(name, value) {
  if (arguments.length >= 2) {
    const attribute = String(name).toLowerCase();
    if (mediaAttribute(this, attribute)) {
      writeValue(this, attribute, String(value), true);
      return undefined;
    }
  }
  return nativeSetAttribute.apply(this, arguments);
};

Element.prototype.attachShadow = function attachShadow() {
  const root = nativeAttachShadow.apply(this, arguments);
  SHADOW_ROOTS.add(root);
  observe(root);
  return root;
};

for (const [path, url] of TABLE) {
  if (routeUrl(url)) ROUTE_PATHS.set(url, path);
}
observe(document);

window.addEventListener('message', event => {
  try {
    if (event.source !== window.parent) return;
    const entries = readEntries(event.data);
    if (entries !== null) applyEntries(entries);
  } catch (error) {
    // A message that cannot be applied is dropped.
  }
});
`;
