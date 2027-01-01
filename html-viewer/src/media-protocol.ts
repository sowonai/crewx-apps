// The message contract between the screen and the injected media script that runs inside the document frame. Both sides check every
// message against these rules, and the script is built with the same constants, so the two cannot drift apart.
//
// Frame to screen: { namespace, version, type: 'sign', documentId, documentEpoch, paths } asks for signed URLs of workspace paths.
// Screen to frame: { namespace, version, type: 'entries', documentId, documentEpoch, entries } gives signed URLs for workspace paths.
// The same message renews entries the frame already holds, so the frame replaces the URL it had. An entry whose url is null is a
// refusal: the Host did not sign the path, so the frame shows that image as absent (see the media script).
// Messages carry paths and URLs only. Nothing else about the document crosses this boundary.

export const MEDIA_MESSAGE_NAMESPACE = 'crewx:html-viewer-media';
export const MEDIA_MESSAGE_VERSION = 1;
/** The sandbox route that serves signed media. It mirrors APP_MEDIA_ROUTE_PREFIX in @crewx/sdk/app-media (a test checks this). */
export const MEDIA_ROUTE_PREFIX = '/__crewx/mcp-app-sandbox/media/v1/';
/** The most paths one sign call carries, and the most entries one message holds. Matches CREWX_MEDIA_SIGN_MAX_REQUESTS. */
export const MEDIA_SIGN_BATCH = 64;
export const MEDIA_PATH_MAX_LENGTH = 1024;
export const MEDIA_URL_MAX_LENGTH = 2048;
/** The attribute the injected script element carries, as the measurement producer does. */
export const MEDIA_SCRIPT_ATTRIBUTE = ['data-crewx-html-viewer-media', 'v1'] as const;

export interface MediaSignMessage {
  readonly namespace: typeof MEDIA_MESSAGE_NAMESPACE;
  readonly version: typeof MEDIA_MESSAGE_VERSION;
  readonly type: 'sign';
  readonly documentId: string;
  readonly documentEpoch: string;
  readonly paths: readonly string[];
}

export interface MediaEntry {
  readonly path: string;
  /** The signed route URL, or null for a path the Host refused. */
  readonly url: string | null;
}

export interface MediaEntriesMessage {
  readonly namespace: typeof MEDIA_MESSAGE_NAMESPACE;
  readonly version: typeof MEDIA_MESSAGE_VERSION;
  readonly type: 'entries';
  readonly documentId: string;
  readonly documentEpoch: string;
  readonly entries: readonly MediaEntry[];
}

const DOCUMENT_ID = /^doc_[0-9a-f]{32}$/u;
const EPOCH = /^[0-9a-f]{32}$/u;

/**
 * True for a URL on the sandbox media route: a path that starts with the route prefix, or an http(s) URL whose path does. Spaces,
 * control characters and backslashes are never in such a URL. A data: URL is not a route URL; the script takes those on their own.
 */
export function isMediaRouteUrl(url: unknown): url is string {
  if (typeof url !== 'string' || url.length === 0 || url.length > MEDIA_URL_MAX_LENGTH) return false;
  if (/[\u0000- \u007f-\u009f\\]/u.test(url)) return false;
  if (url.startsWith(MEDIA_ROUTE_PREFIX)) return true;
  try {
    const parsed = new URL(url);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.pathname.startsWith(MEDIA_ROUTE_PREFIX);
  } catch {
    return false;
  }
}

/** True for the workspace path the frame may ask for: a non-empty string of bounded length. Roots and kinds are checked by the screen. */
export function isMediaPathShape(path: unknown): path is string {
  return typeof path === 'string' && path.length > 0 && path.length <= MEDIA_PATH_MAX_LENGTH && !/[\u0000-\u001f\u007f-\u009f\\]/u.test(path);
}

/** Validates a message from the frame that asks for signed URLs. Returns the paths, or null for any message it does not accept. */
export function readMediaSignMessage(
  data: unknown,
  expected: { documentId: string; documentEpoch: string },
): readonly string[] | null {
  if (!isRecord(data) || !hasExactKeys(data, ['documentEpoch', 'documentId', 'namespace', 'paths', 'type', 'version'])) return null;
  if (data.namespace !== MEDIA_MESSAGE_NAMESPACE || data.version !== MEDIA_MESSAGE_VERSION || data.type !== 'sign') return null;
  if (data.documentId !== expected.documentId || data.documentEpoch !== expected.documentEpoch) return null;
  const paths = data.paths;
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > MEDIA_SIGN_BATCH || !paths.every(isMediaPathShape)) return null;
  return paths;
}

/** Validates a message from the screen that gives entries to the frame. Returns the entries, or null for any message it does not accept. */
export function readMediaEntriesMessage(
  data: unknown,
  expected: { documentId: string; documentEpoch: string },
): readonly MediaEntry[] | null {
  if (!isRecord(data) || !hasExactKeys(data, ['documentEpoch', 'documentId', 'entries', 'namespace', 'type', 'version'])) return null;
  if (data.namespace !== MEDIA_MESSAGE_NAMESPACE || data.version !== MEDIA_MESSAGE_VERSION || data.type !== 'entries') return null;
  if (data.documentId !== expected.documentId || data.documentEpoch !== expected.documentEpoch) return null;
  const entries = data.entries;
  if (!Array.isArray(entries) || entries.length > MEDIA_SIGN_BATCH) return null;
  const parsed: MediaEntry[] = [];
  for (const entry of entries) {
    if (!isRecord(entry) || !hasExactKeys(entry, ['path', 'url']) || !isMediaPathShape(entry.path)) return null;
    // Only signed route URLs and refusals travel in messages. A data: fallback is part of the table the frame was built with.
    if (entry.url !== null && !isMediaRouteUrl(entry.url)) return null;
    parsed.push({ path: entry.path, url: entry.url });
  }
  return parsed;
}

/** The screen's sign message. The caller builds it; the frame's script validates it. */
export function mediaEntriesMessage(
  identity: { documentId: string; documentEpoch: string },
  entries: readonly MediaEntry[],
): MediaEntriesMessage {
  if (!DOCUMENT_ID.test(identity.documentId) || !EPOCH.test(identity.documentEpoch)) throw new Error('The media identity is not valid.');
  return {
    namespace: MEDIA_MESSAGE_NAMESPACE,
    version: MEDIA_MESSAGE_VERSION,
    type: 'entries',
    documentId: identity.documentId,
    documentEpoch: identity.documentEpoch,
    entries: entries.map((entry) => ({ path: entry.path, url: entry.url })),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  return actual.length === keys.length && actual.every((key, index) => key === keys[index]);
}
