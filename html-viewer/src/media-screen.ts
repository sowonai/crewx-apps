// The screen's side of the media protocol. It signs the workspace paths a document uses, answers the frame's requests for paths it
// does not hold, and renews the URLs before they expire. Signed URLs are held in memory and in the frame's table only. Nothing here
// writes them to App state, model context, logs or notifications, and `redact` removes them from any value that leaves the screen.

import { createMedia, type AppUiMediaHost } from '@crewx/sdk/app-ui';
import { MEDIA_SIGN_BATCH, mediaEntriesMessage, readMediaSignMessage, type MediaEntry } from './media-protocol';
import { joinWorkspacePath, mediaKindOf, type MediaCandidate, type MediaContext, type MediaKind } from './media-references';

/** A renewal starts this long before a URL expires, as the SDK renews the images it binds. */
const RENEW_BEFORE_MS = 10 * 60 * 1000;
/** A refused renewal is not tried again sooner than this, so a short-lived refusal does not loop. */
const RENEW_RETRY_MS = 60 * 1000;
const ROUTE_URL = /(?:https?:\/\/[^\s"'<>\\]*)?\/__crewx\/mcp-app-sandbox\/media\/v1\/[^\s"'<>\\]*/gu;
const MEDIA_ROUTE_MARK = '/__crewx/mcp-app-sandbox/media/';

/**
 * The roots whose images the App may sign. A test checks that this list is the manifest's `_meta["dev.crewx"].media.roots`, so the
 * declared scope and the code cannot drift. A document outside these roots keeps the base64 path.
 */
export const MEDIA_ROOTS: readonly string[] = ['docs/wireframe', 'docs/architecture', 'docs/prototypes'];

/** One signed file the frame holds. `expiresAt` is epoch seconds, as the Host reports it. */
export interface SignedMedia {
  readonly url: string;
  readonly expiresAt: number;
  readonly kind: MediaKind;
  /** The earliest time, in ms, for another renewal of this file. Set after a refused renewal. */
  retryAt: number;
}

/** The media state of one document frame: its identity, its scope, and what it holds. */
export interface MediaRecord {
  readonly documentId: string;
  readonly documentEpoch: string;
  readonly context: MediaContext;
  readonly signed: Map<string, SignedMedia>;
  element: HTMLIFrameElement | null;
  timer: ReturnType<typeof setTimeout> | undefined;
  disposed: boolean;
}

export interface MediaScreen {
  /** The media scope of a document in this directory, or null when the document keeps the base64 path. */
  contextFor(directory: string | undefined): MediaContext | null;
  /** Signs the candidates in batches of at most MEDIA_SIGN_BATCH. Null when `current` turns false; a refused file is simply absent. */
  sign(candidates: readonly MediaCandidate[], current: () => boolean): Promise<Map<string, SignedMedia> | null>;
  /** The record of a view that was just built. Its frame is set later, when the frame is shown. */
  open(identity: { documentId: string; documentEpoch: string }, context: MediaContext, signed: Map<string, SignedMedia>): MediaRecord;
  /**
   * Answers a sign request from the frame that owns `record`. A path the screen will not sign is refused at once (see receive); anything
   * the protocol does not accept is ignored.
   */
  receive(event: MessageEvent, record: MediaRecord | null): Promise<void>;
  /** Starts the renewals of a record. Renewals push new URLs to its frame until the record is disposed. */
  schedule(record: MediaRecord): void;
  /** Stops renewals and forgets the URLs the record held. */
  dispose(record: MediaRecord): void;
  /**
   * The origins the frame's image policy names for a document: the screen's own origin, which is the sandbox origin the media route
   * is served from, and the origin of each signed URL. The screen's origin is named even when nothing is signed yet, so an image a
   * script creates later is not blocked.
   */
  imageOrigins(signed: Iterable<SignedMedia>): string[];
  /** A copy of `value` with every signed URL replaced by its workspace path, and any other route URL replaced by a marker. */
  redact<T>(value: T, record: MediaRecord | null): T;
}

export function createMediaScreen(host: AppUiMediaHost, roots: readonly string[], base: string): MediaScreen {
  const media = createMedia(host);
  const screenOrigin = httpOriginOf(base);

  async function sign(candidates: readonly MediaCandidate[], current: () => boolean): Promise<Map<string, SignedMedia> | null> {
    const signed = new Map<string, SignedMedia>();
    for (let start = 0; start < candidates.length; start += MEDIA_SIGN_BATCH) {
      if (!current()) return null;
      const batch = candidates.slice(start, start + MEDIA_SIGN_BATCH);
      const outcomes = await media.sign(batch.map((candidate) => ({ path: candidate.path, kind: candidate.kind })));
      if (!current()) return null;
      batch.forEach((candidate, index) => {
        const outcome = outcomes[index];
        if (outcome?.ok === true && outcome.path === candidate.path) {
          // A fresh URL is not renewed sooner than RENEW_RETRY_MS, even when the Host gives it a short life.
          signed.set(candidate.path, { url: outcome.url, expiresAt: outcome.expiresAt, kind: candidate.kind, retryAt: Date.now() + RENEW_RETRY_MS });
        }
      });
    }
    return signed;
  }

  function schedule(record: MediaRecord): void {
    if (record.timer !== undefined) {
      clearTimeout(record.timer);
      record.timer = undefined;
    }
    if (record.disposed) return;
    let wakeAt: number | undefined;
    for (const entry of record.signed.values()) {
      const due = Math.max(entry.retryAt, entry.expiresAt * 1000 - RENEW_BEFORE_MS);
      wakeAt = wakeAt === undefined ? due : Math.min(wakeAt, due);
    }
    if (wakeAt === undefined) return;
    record.timer = setTimeout(() => {
      record.timer = undefined;
      void renew(record);
    }, Math.max(0, wakeAt - Date.now()));
  }

  async function renew(record: MediaRecord): Promise<void> {
    if (record.disposed) return;
    const now = Date.now();
    const due: MediaCandidate[] = [];
    for (const [path, entry] of record.signed) {
      if (entry.retryAt <= now && entry.expiresAt * 1000 - RENEW_BEFORE_MS <= now) due.push({ path, kind: entry.kind, reference: '', referenced: false });
    }
    if (due.length > 0) {
      const signed = await sign(due, () => !record.disposed);
      if (signed === null || record.disposed) return;
      const entries: MediaEntry[] = [];
      for (const candidate of due) {
        const next = signed.get(candidate.path);
        const previous = record.signed.get(candidate.path);
        if (next !== undefined) {
          record.signed.set(candidate.path, next);
          entries.push({ path: candidate.path, url: next.url });
        } else if (previous !== undefined) {
          previous.retryAt = Date.now() + RENEW_RETRY_MS;
        }
      }
      if (entries.length > 0) record.element?.contentWindow?.postMessage(mediaEntriesMessage(record, entries), '*');
    }
    schedule(record);
  }

  return {
    contextFor(directory) {
      if (directory === undefined || joinWorkspacePath('', directory) !== directory) return null;
      if (!roots.some((root) => directory === root || directory.startsWith(`${root}/`))) return null;
      if (!media.supports('image')) return null;
      const kinds = new Set<MediaKind>(['image']);
      if (media.supports('image-svg')) kinds.add('image-svg');
      return { directory, roots, kinds };
    },
    sign,
    open(identity, context, signed) {
      return { documentId: identity.documentId, documentEpoch: identity.documentEpoch, context, signed, element: null, timer: undefined, disposed: false };
    },
    async receive(event, record) {
      if (record === null || record.disposed || record.element === null) return;
      if (event.source !== record.element.contentWindow) return;
      const paths = readMediaSignMessage(event.data, { documentId: record.documentId, documentEpoch: record.documentEpoch });
      if (paths === null) return;
      const candidates: MediaCandidate[] = [];
      // A path the screen will not sign is refused at once, with no Host call: a kind the Host does not advertise for this mount (image-svg
      // in a mount made while the kind was off), or a path outside the declared roots. The frame waits for an answer to each path it asks
      // for, so a path left unanswered would keep its image on the raw path. A path that is not normalised is not one the frame sends, so it
      // is dropped without an answer.
      const refused: MediaEntry[] = [];
      for (const path of paths) {
        if (joinWorkspacePath('', path) !== path) continue;
        const kind = mediaKindOf(path);
        if (kind === null || !record.context.kinds.has(kind) || !record.context.roots.some((root) => path.startsWith(`${root}/`))) {
          refused.push({ path, url: null });
          continue;
        }
        candidates.push({ path, kind, reference: '', referenced: false });
      }
      const entries: MediaEntry[] = [...refused];
      if (candidates.length > 0) {
        const signed = await sign(candidates, () => !record.disposed);
        if (signed === null || record.disposed) return;
        for (const [path, entry] of signed) {
          record.signed.set(path, entry);
          entries.push({ path, url: entry.url });
        }
        // A path the Host refused is answered with a null URL, so the frame shows that image as absent. This is done only once signing
        // has worked for this document. Where it has not (a remote screen, which the Host refuses in full), no answer is sent, and the
        // frame keeps waiting as it did before.
        if (record.signed.size > 0) {
          for (const candidate of candidates) {
            if (!signed.has(candidate.path)) entries.push({ path: candidate.path, url: null });
          }
        }
      }
      const element = record.element;
      if (entries.length > 0 && element !== null) element.contentWindow?.postMessage(mediaEntriesMessage(record, entries), '*');
      schedule(record);
    },
    schedule,
    dispose(record) {
      record.disposed = true;
      if (record.timer !== undefined) clearTimeout(record.timer);
      record.timer = undefined;
      record.element = null;
      record.signed.clear();
    },
    imageOrigins(signed) {
      const origins = new Set<string>();
      if (screenOrigin !== null) origins.add(screenOrigin);
      for (const entry of signed) {
        try {
          const origin = new URL(entry.url, base).origin;
          if (origin !== 'null') origins.add(origin);
        } catch {
          // A URL that does not parse is not in the policy. It fails to load, as an unsigned file does.
        }
      }
      return [...origins];
    },
    redact(value, record) {
      return redactValue(value, record) as typeof value;
    },
  };
}

/** The origin of an http(s) URL, or null for any other URL, so only a web origin is ever named in the frame's image policy. */
function httpOriginOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.origin : null;
  } catch {
    return null;
  }
}

function redactValue(value: unknown, record: MediaRecord | null): unknown {
  if (typeof value === 'string') {
    // One search over the text first: a large image payload that holds no route path is returned as it is, without a copy.
    if (!value.includes(MEDIA_ROUTE_MARK)) return value;
    let text = value;
    if (record !== null) {
      for (const [path, entry] of record.signed) text = text.split(entry.url).join(path);
    }
    return text.replace(ROUTE_URL, '[media]');
  }
  if (Array.isArray(value)) return value.map((item) => redactValue(item, record));
  // Only plain objects are copied. Binary data such as a PNG is returned as it is, so no byte is changed.
  if (typeof value === 'object' && value !== null && isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactValue(item, record)]));
  }
  return value;
}

function isPlainObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}
