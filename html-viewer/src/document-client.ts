// The screen's own reader for workspace documents. It takes the bytes the App's content actions give, checks that they
// all belong to one file version, and builds the one HTML the document frame shows. It never touches a file or a URL.

import { MEASUREMENT_SCRIPT_ATTRIBUTE, measurementScriptBody, randomDocumentEpoch } from './measurement-script';
import { mediaScriptBody } from './media-script';
import { MEDIA_SCRIPT_ATTRIBUTE } from './media-protocol';
import {
  candidateFor,
  cssUrlValues,
  directoryOf,
  joinWorkspacePath,
  relativeReference,
  rewriteCssUrls,
  rewriteSrcset,
  scriptImageLiterals,
  srcsetUrls,
  type MediaCandidate,
  type MediaContext,
} from './media-references';

export const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
export const MAX_ASSET_BYTES = 4 * 1024 * 1024;

// The frame runs with scripts and no origin of its own. The policy below is the App's own; the Host policy the frame inherits
// is stricter for styles (inline only, no data:), so a stylesheet is written inline rather than as a data: copy. Nothing
// reaches the network, a parent, or a form target.
export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src data: 'unsafe-inline'",
  "style-src data: 'unsafe-inline'",
  "img-src data:",
  'font-src data:',
  'media-src data:',
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

// The policy for a document that shows signed images: the sandbox origin of each signed URL is added to img-src, and nothing else.
// An origin that is not an http(s) origin is refused, so no value can add a source or a directive.
export function contentSecurityPolicyFor(imageOrigins: readonly string[]): string {
  const origins = [...new Set(imageOrigins)].filter((origin) => /^https?:\/\/[^\s;,'"\\/]+$/u.test(origin));
  if (origins.length === 0) return CONTENT_SECURITY_POLICY;
  return CONTENT_SECURITY_POLICY.replace('img-src data:', `img-src data: ${origins.join(' ')}`);
}

// Only these references are read from the workspace. Every other kind is left out, and counted as unavailable.
const ASSET_MIME: Readonly<Record<string, string>> = {
  css: 'text/css',
  js: 'text/javascript',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};
const ASSET_ELEMENTS = 'link[rel~="stylesheet"][href], link[rel~="icon"][href], script[src], img[src]';
const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
// The type attribute, read as the browser reads it (see scriptTypeEssence), must be one of these for the frame to run the script
// as classic. Any other type is refused: a module, an import map, and a parameter such as charset, which browsers do not run.
const CLASSIC_SCRIPT_TYPES: ReadonlySet<string> = new Set(['', 'text/javascript', 'application/javascript']);
// These describe how the original was loaded. The inline copy has nothing to load, so none of them is kept.
const LOAD_ONLY_SCRIPT_ATTRIBUTES: ReadonlySet<string> = new Set([
  'src', 'async', 'defer', 'nomodule', 'integrity', 'crossorigin', 'referrerpolicy', 'nonce', 'charset',
]);

export interface ChunkAnswer {
  version: string;
  size: number;
  offset: number;
  end: number;
  done: boolean;
  bytes: Uint8Array;
  /** The Host's read proof, present only on a document read that completed at the Host. Undefined on every other answer. */
  proof?: unknown;
}

/** One complete read: the bytes, the version every chunk named, and the read proof the last chunk carried (if any). */
export interface WholeRead {
  bytes: Uint8Array;
  version: string;
  proof: unknown;
}

/** A read that did not succeed. `code` is the App's error code, or PENDING when the App has not answered yet. */
export class ReadFailure extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = 'ReadFailure';
    this.code = code;
  }
}

export interface DocumentView {
  srcdoc: string;
  /** Relative references that could not be read, so the frame shows the document without them. */
  unavailable: number;
  /** `<iframe>` elements of the document. The frame's policy blocks what they would show. */
  iframes: number;
  /** The fresh epoch this view's measurement producer was built with. The frame accepts a producer reply with this epoch only. */
  documentEpoch: string;
}

/**
 * The media plan of one document build. `table` maps each resolved workspace path the document uses for an image to the URL the
 * frame shows: a signed route URL, or a data: copy of a file that could not be signed. A candidate with no entry is unavailable.
 * `imageOrigins` are the origins the frame's image policy names: the screen's own origin, which is always named when there is a plan,
 * and the origin of each signed URL. A document without a context keeps the
 * base64 path for every asset, byte for byte as before.
 */
export interface DocumentMedia {
  readonly context: MediaContext;
  readonly table: ReadonlyMap<string, string>;
  readonly imageOrigins: readonly string[];
}

/** The loaded bytes of one asset, or null for a reference that could not be read. */
export type LoadedAsset = { mime: string; bytes: Uint8Array } | null;

/**
 * Reads every chunk of one file. The first chunk fixes the version and the size; each later chunk must carry the same
 * version and continue where the last one ended. Returns null when `isCurrent` turns false, so a late read is dropped.
 */
export async function readWhole(
  readChunk: (offset: number, version: string) => Promise<ChunkAnswer>,
  options: { maxBytes: number; isCurrent: () => boolean },
): Promise<Uint8Array | null> {
  return (await readWholeWithProof(readChunk, options))?.bytes ?? null;
}

/**
 * Reads every chunk of one file, as `readWhole` does, and also returns the version and the proof of the last chunk. The proof
 * is never mixed into the bytes: a proof on any chunk before the last one is refused.
 */
export async function readWholeWithProof(
  readChunk: (offset: number, version: string) => Promise<ChunkAnswer>,
  options: { maxBytes: number; isCurrent: () => boolean },
): Promise<WholeRead | null> {
  const parts: Uint8Array[] = [];
  let offset = 0;
  let version = '';
  let size = -1;
  let proof: unknown;
  for (;;) {
    // A stale read stops before its next call, so it never competes with the read that replaced it.
    if (!options.isCurrent()) return null;
    const chunk = await readChunk(offset, version);
    if (!options.isCurrent()) return null;
    if (size < 0) {
      if (chunk.size > options.maxBytes) throw new ReadFailure('CONTENT_TOO_LARGE');
      size = chunk.size;
      version = chunk.version;
    } else if (chunk.version !== version || chunk.size !== size) {
      throw new ReadFailure('CONTENT_CHANGED');
    }
    if (chunk.offset !== offset || chunk.end < offset || chunk.bytes.length !== chunk.end - chunk.offset
      || (chunk.end === offset && !chunk.done) || chunk.done !== (chunk.end === size)) {
      throw new ReadFailure('CONTENT_INCOMPLETE');
    }
    if (chunk.proof !== undefined && !chunk.done) throw new ReadFailure('UI_VIEW_READ_INVALID');
    parts.push(chunk.bytes);
    offset = chunk.end;
    proof = chunk.proof;
    if (chunk.done) break;
  }
  return { bytes: concat(parts, size), version, proof };
}

/**
 * Builds the frame's document from the bytes of an HTML file. Each relative script is replaced by an inline copy of the text
 * that `loadAsset` returns: a classic script that blocks stays where it stood, and one that defers or runs async moves to
 * the end of the body, in document order, so it runs after the body's own scripts and before DOMContentLoaded. A relative
 * stylesheet is replaced in place by an inline `<style>` with the same text, media and title, because the inherited Host
 * policy does not allow data: styles. Icons and images are replaced by data: copies. A script that cannot run is removed
 * and counted once. `loadAsset` returns null for a reference that cannot be read. A PENDING or CONTENT_CHANGED failure is
 * rethrown.
 *
 * With `media`, an image the plan covers (see DocumentMedia) takes its table URL instead of a data: copy, wherever the document
 * names it: a static src, icon, srcset, style attribute, inline or linked stylesheet url(). The injected media script carries the
 * table, so a source that a script sets later resolves the same way. A covered image with no table entry is absent: an img loses its
 * src, a srcset drops the candidate, and a url() takes the empty data: URL.
 *
 * The measurement producer is added to the parsed head after every read has succeeded, so the bytes that were read are
 * the bytes shown. This DOM adapter re-serialises the document: it is not the byte-preserving legacy injector.
 */
export async function buildDocumentView(
  bytes: Uint8Array,
  loadAsset: (reference: string) => Promise<LoadedAsset>,
  documentId: string,
  media?: DocumentMedia,
): Promise<DocumentView> {
  const doc = parseAuthorDocument(bytes);
  let unavailable = 0;
  // Counted as written: frames a script adds later are not seen.
  const iframes = Array.from(doc.querySelectorAll('iframe')).filter((frame) => frame.closest('noscript') === null).length;
  if (media !== undefined) {
    // Inline text and attributes first, so a stylesheet inlined below is rewritten once, against its own folder.
    for (const style of Array.from(doc.querySelectorAll<HTMLStyleElement>('style'))) {
      const text = style.textContent ?? '';
      const next = rewriteCssUrls(text, (value) => cssUrlFor(media, media.context.directory, value));
      if (next !== text) style.textContent = next;
    }
    for (const element of Array.from(doc.querySelectorAll<HTMLElement>('[style]'))) {
      const value = element.getAttribute('style') ?? '';
      const next = rewriteCssUrls(value, (url) => cssUrlFor(media, media.context.directory, url));
      if (next !== value) element.setAttribute('style', next);
    }
    for (const element of Array.from(doc.querySelectorAll<HTMLElement>('img[srcset], source[srcset]'))) {
      const value = element.getAttribute('srcset') ?? '';
      const next = rewriteSrcset(value, (url) => srcsetUrlFor(media, media.context.directory, url));
      if (next === value) continue;
      if (next.trim() === '') element.removeAttribute('srcset');
      else element.setAttribute('srcset', next);
    }
  }
  const afterParse: HTMLScriptElement[] = [];
  for (const element of Array.from(doc.querySelectorAll<HTMLElement>(ASSET_ELEMENTS))) {
    if (element.localName === 'script') {
      const copy = await inlineScript(doc, element, loadAsset);
      if (copy === 'untouched') continue;
      if (copy === 'dropped') {
        element.remove();
      } else if (copy === null) {
        element.remove();
        unavailable += 1;
      } else if (element.hasAttribute('defer') || element.hasAttribute('async')) {
        element.remove();
        afterParse.push(copy);
      } else {
        element.replaceWith(copy);
      }
      continue;
    }
    const attribute = element.localName === 'link' ? 'href' : 'src';
    const reference = relativeReference(element.getAttribute(attribute));
    if (reference === 'keep') continue;
    if (media !== undefined && typeof reference === 'string') {
      const candidate = candidateFor(media.context, media.context.directory, reference);
      if (candidate !== null) {
        const url = media.table.get(candidate.path);
        if (url === undefined) {
          element.removeAttribute(attribute);
          unavailable += 1;
        } else {
          element.setAttribute(attribute, url);
          element.removeAttribute('integrity');
          element.removeAttribute('crossorigin');
        }
        continue;
      }
    }
    const asset = reference === null ? null : await loadAsset(reference);
    if (asset !== null && isStylesheetLink(element) && asset.mime === 'text/css') {
      const css = decodeStylesheet(asset.bytes);
      if (css === null) {
        element.removeAttribute(attribute);
        unavailable += 1;
      } else {
        const folder = media === undefined || typeof reference !== 'string' ? null : joinWorkspacePath(media.context.directory, reference);
        const text = media === undefined || folder === null ? css
          : rewriteCssUrls(css, (value) => cssUrlFor(media, directoryOf(folder), value));
        element.replaceWith(inlineStylesheet(doc, element, text));
      }
      continue;
    }
    if (asset === null) {
      element.removeAttribute(attribute);
      unavailable += 1;
      continue;
    }
    element.setAttribute(attribute, `data:${asset.mime};base64,${toBase64(asset.bytes)}`);
    element.removeAttribute('integrity');
    element.removeAttribute('crossorigin');
  }
  doc.body.append(...afterParse);
  // The producer goes first in the head, then the media script, then the policy in front of both: the policy applies to every
  // script the document runs, and the media script runs before any author script.
  const documentEpoch = randomDocumentEpoch();
  const producer = doc.createElement('script');
  producer.setAttribute(...MEASUREMENT_SCRIPT_ATTRIBUTE);
  producer.textContent = measurementScriptBody(documentId, documentEpoch);
  doc.head.prepend(producer);
  if (media !== undefined) {
    const injected = doc.createElement('script');
    injected.setAttribute(...MEDIA_SCRIPT_ATTRIBUTE);
    injected.textContent = mediaScriptBody({
      documentId,
      documentEpoch,
      directory: media.context.directory,
      table: Object.fromEntries(media.table),
    });
    doc.head.prepend(injected);
  }
  const policy = doc.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content = contentSecurityPolicyFor(media?.imageOrigins ?? []);
  doc.head.prepend(policy);
  return { srcdoc: `<!doctype html>\n${doc.documentElement.outerHTML}`, unavailable, iframes, documentEpoch };
}

/**
 * The media candidates of one document, in first-seen order and each path once: every image the document names that the App may
 * sign in this scope. `assets` holds the bytes already read for the document's stylesheets and scripts, keyed by the reference the
 * document writes; a stylesheet's url() values resolve against its own folder, and script literals and data-* values against the
 * document's folder, as a script's own string uses the document base. A candidate is `referenced` when markup or CSS names it; a
 * script literal or a data-* value alone is not (see MediaCandidate).
 */
export function collectMediaCandidates(bytes: Uint8Array, media: MediaContext, assets: ReadonlyMap<string, LoadedAsset>): MediaCandidate[] {
  const doc = parseAuthorDocument(bytes);
  const found = new Map<string, MediaCandidate>();
  // A path the document refers to in markup or CSS stays a referenced candidate, even when a script also names it.
  const add = (value: string | null | 'keep', base: string, referenced: boolean): void => {
    if (typeof value !== 'string') return;
    const candidate = candidateFor(media, base, value, referenced);
    if (candidate === null) return;
    const previous = found.get(candidate.path);
    if (previous === undefined || (referenced && !previous.referenced)) found.set(candidate.path, candidate);
  };
  const addCss = (css: string, base: string): void => {
    for (const value of cssUrlValues(css)) add(relativeReference(value), base, true);
  };
  for (const element of Array.from(doc.querySelectorAll<HTMLElement>('img[src], link[rel~="icon"][href]'))) {
    add(relativeReference(element.getAttribute(element.localName === 'link' ? 'href' : 'src')), media.directory, true);
  }
  for (const element of Array.from(doc.querySelectorAll<HTMLElement>('img[srcset], source[srcset]'))) {
    for (const url of srcsetUrls(element.getAttribute('srcset') ?? '')) add(relativeReference(url), media.directory, true);
  }
  for (const style of Array.from(doc.querySelectorAll<HTMLStyleElement>('style'))) addCss(style.textContent ?? '', media.directory);
  for (const element of Array.from(doc.querySelectorAll<HTMLElement>('[style]'))) addCss(element.getAttribute('style') ?? '', media.directory);
  for (const link of Array.from(doc.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"][href]'))) {
    const reference = relativeReference(link.getAttribute('href'));
    const folder = typeof reference === 'string' ? joinWorkspacePath(media.directory, reference) : null;
    const asset = typeof reference === 'string' ? assets.get(reference) : undefined;
    if (folder === null || !asset || asset.mime !== 'text/css') continue;
    const css = decodeStylesheet(asset.bytes);
    if (css !== null) addCss(css, directoryOf(folder));
  }
  for (const script of Array.from(doc.querySelectorAll<HTMLScriptElement>('script'))) {
    let text: string | null = script.textContent ?? '';
    if (script.hasAttribute('src')) {
      const reference = relativeReference(script.getAttribute('src'));
      const asset = typeof reference === 'string' ? assets.get(reference) : undefined;
      text = asset && asset.mime === 'text/javascript' ? decodeScript(asset.bytes) : null;
    }
    for (const literal of scriptImageLiterals(text ?? '')) add(relativeReference(literal), media.directory, false);
  }
  for (const element of Array.from(doc.querySelectorAll<HTMLElement>('*'))) {
    for (const attribute of Array.from(element.attributes)) {
      if (attribute.name.startsWith('data-')) add(relativeReference(attribute.value), media.directory, false);
    }
  }
  return [...found.values()];
}

/** Collects the unique approved asset references that buildDocumentView may ask its loader for, in DOM order. */
export function collectAssetReferences(bytes: Uint8Array, media?: MediaContext): string[] {
  const doc = parseAuthorDocument(bytes);
  const references: string[] = [];
  const seen = new Set<string>();
  for (const element of Array.from(doc.querySelectorAll<HTMLElement>(ASSET_ELEMENTS))) {
    let reference: string | null | 'keep';
    if (element.localName === 'script') {
      if (element.namespaceURI !== HTML_NAMESPACE || element.closest('noscript') !== null
        || !CLASSIC_SCRIPT_TYPES.has(scriptTypeEssence(element.getAttribute('type') ?? ''))
        || element.hasAttribute('nomodule')) continue;
      reference = relativeReference(element.getAttribute('src'));
      if (typeof reference !== 'string' || assetMime(reference) !== 'text/javascript') continue;
    } else {
      const attribute = element.localName === 'link' ? 'href' : 'src';
      reference = relativeReference(element.getAttribute(attribute));
      if (typeof reference !== 'string' || assetMime(reference) === null) continue;
      // A raster the media plan covers is signed, not read: only its fallback is read, after the signing. An svg is read with the
      // others, so its bytes are at hand if the Host cannot sign it: then the copy is shown, as before (see readDocumentView).
      if (media !== undefined && candidateFor(media, media.directory, reference)?.kind === 'image') continue;
    }
    if (!seen.has(reference)) {
      seen.add(reference);
      references.push(reference);
    }
  }
  return references;
}

/** The data: URL of an image the frame shows in place of a file that could not be signed. */
export function dataUrlOf(mime: string, bytes: Uint8Array): string {
  return `data:${mime};base64,${toBase64(bytes)}`;
}

function parseAuthorDocument(bytes: Uint8Array): Document {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ReadFailure('DOCUMENT_NOT_UTF8');
  }
  return new DOMParser().parseFromString(text, 'text/html');
}

// A covered image the table holds is shown at its table URL. One the table does not hold is absent: a url() gets the empty data: URL,
// and a srcset drops the candidate. Neither keeps a relative URL, which would ask the App's own origin for a file that is not there.
const ABSENT: unique symbol = Symbol('absent image');
const ABSENT_IMAGE_URL = 'data:,';

/** The table value of a url() or srcset URL written in `base`: the URL, ABSENT for a covered image the table lacks, null when not covered. */
function mediaValueFor(media: DocumentMedia, base: string, value: string): string | typeof ABSENT | null {
  const reference = relativeReference(value);
  if (typeof reference !== 'string') return null;
  const candidate = candidateFor(media.context, base, reference);
  if (candidate === null) return null;
  return media.table.get(candidate.path) ?? ABSENT;
}

/** The replacement for a url() value: the table URL or the empty data: URL. Null keeps the value as written. */
function cssUrlFor(media: DocumentMedia, base: string, value: string): string | null {
  const next = mediaValueFor(media, base, value);
  return next === ABSENT ? ABSENT_IMAGE_URL : next;
}

/** The replacement for a srcset URL: the table URL, or '' to drop an absent image. Null keeps the candidate as written. */
function srcsetUrlFor(media: DocumentMedia, base: string, value: string): string | null {
  const next = mediaValueFor(media, base, value);
  return next === ABSENT ? '' : next;
}

/**
 * The inline copy of one author script, or null when the frame cannot run it (the caller removes the element and counts it).
 * 'dropped' is a classic nomodule script: it is not read and not counted, since browsers that run modules skip it anyway.
 * 'untouched' is a script in a non-HTML tree or inside noscript, which the frame never runs; it is neither read nor counted.
 * The copy's text is the asset's own text, so no source is rewritten.
 */
async function inlineScript(
  doc: Document,
  element: HTMLElement,
  loadAsset: (reference: string) => Promise<LoadedAsset>,
): Promise<HTMLScriptElement | 'untouched' | 'dropped' | null> {
  if (element.namespaceURI !== HTML_NAMESPACE || element.closest('noscript') !== null) return 'untouched';
  if (!CLASSIC_SCRIPT_TYPES.has(scriptTypeEssence(element.getAttribute('type') ?? ''))) return null;
  if (element.hasAttribute('nomodule')) return 'dropped';
  const reference = relativeReference(element.getAttribute('src'));
  // A data: or anchor-only source is not a file in the workspace, so a script never runs from either.
  if (reference === null || reference === 'keep' || assetMime(reference) !== 'text/javascript') return null;
  const asset = await loadAsset(reference);
  if (asset === null || asset.mime !== 'text/javascript') return null;
  const source = decodeScript(asset.bytes);
  if (source === null) return null;
  const copy = doc.createElement('script');
  for (const attribute of Array.from(element.attributes)) {
    if (!LOAD_ONLY_SCRIPT_ATTRIBUTES.has(attribute.name)) copy.setAttribute(attribute.name, attribute.value);
  }
  copy.textContent = source;
  return survivesParser(doc, copy, source) ? copy : null;
}

/**
 * The type attribute as the browser reads it for a classic script: ASCII whitespace at both ends is removed and ASCII letters are
 * lower-cased. Nothing else changes, so a parameter such as charset, or a non-ASCII space, stays and the type is refused.
 */
function scriptTypeEssence(value: string): string {
  return value.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/gu, '').replace(/[A-Z]+/gu, letters => letters.toLowerCase());
}

/** The script text as the frame runs it: UTF-8 without a byte-order mark, line ends as LF. Null for bytes that are not UTF-8 or hold a NUL. */
function decodeScript(bytes: Uint8Array): string | null {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  const source = text.replace(/\r\n?/gu, '\n');
  return source.includes('\u0000') ? null : source;
}

/**
 * Whether the parser reads the copy back as exactly one script with exactly this text. A closing script tag in the source, or
 * an unbalanced comment that swallows the closing tag, changes that, so the script is refused rather than rewritten. The
 * markup is parsed in a detached element, where nothing runs.
 */
function survivesParser(doc: Document, copy: HTMLScriptElement, source: string): boolean {
  const probe = doc.createElement('div');
  probe.innerHTML = copy.outerHTML;
  const only = probe.firstElementChild;
  return probe.childNodes.length === 1 && only?.localName === 'script' && only.textContent === source;
}

function isStylesheetLink(element: Element): boolean {
  return element.localName === 'link' && (element.getAttribute('rel') ?? '').toLowerCase().split(/\s+/u).includes('stylesheet');
}

/** The stylesheet text as UTF-8, without a byte-order mark; null when the bytes are not UTF-8, so the frame does not guess a charset. */
function decodeStylesheet(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * The inline copy of one stylesheet, in the link's place. An alternate stylesheet is off until something enables it, so it
 * stays off here too (media "not all"). Inside a raw-text style element only "</style" ends the element, so that text is
 * written with a backslash. The backslash changes nothing inside a string, and a comment is never applied.
 */
function inlineStylesheet(doc: Document, link: Element, css: string): HTMLStyleElement {
  const style = doc.createElement('style');
  if (/(?:^|\s)alternate(?:\s|$)/iu.test(link.getAttribute('rel') ?? '')) style.media = 'not all';
  else if (link.hasAttribute('media')) style.setAttribute('media', link.getAttribute('media') ?? '');
  if (link.hasAttribute('title')) style.setAttribute('title', link.getAttribute('title') ?? '');
  style.textContent = css.replace(/<\/style/giu, '<\\/style');
  return style;
}

/** The MIME type of a reference the App may read, or null when its kind is not shown. */
export function assetMime(reference: string): string | null {
  const extension = reference.split('.').pop()?.toLowerCase() ?? '';
  return ASSET_MIME[extension] ?? null;
}

export function decodeBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

function concat(parts: Uint8Array[], size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}
