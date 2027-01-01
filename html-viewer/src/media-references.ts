// Pure helpers for the image references a document asks for, and for the signed-URL scope they may use. Nothing here touches the
// DOM except the reference reader, which takes a value; nothing here signs, reads or sends anything.

/** The image types the App may show through a signed URL or a data: copy. */
export const MEDIA_IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg']);
/** The App's kinds for images. image-svg stays off until the Host advertises it; the document then keeps the base64 path. */
export type MediaKind = 'image' | 'image-svg';

/**
 * The media scope of one document: its workspace folder, the declared roots (workspace-relative folders from the manifest), and the
 * kinds the Host can serve right now. A document with no context keeps the base64 path for every asset.
 */
export interface MediaContext {
  readonly directory: string;
  readonly roots: readonly string[];
  readonly kinds: ReadonlySet<MediaKind>;
}

/**
 * An image reference that resolves to a workspace path the App may sign. `reference` is the same file relative to the document.
 * `referenced` is true when the document itself refers to the image in markup or CSS (img src or srcset, icon, a url() in a
 * stylesheet). It is false when only a script's string literal or a data-* value names it: the document does not load such an image,
 * so a refused one is left absent, with no base64 copy and no extra read.
 */
export interface MediaCandidate {
  readonly path: string;
  readonly kind: MediaKind;
  readonly reference: string;
  readonly referenced: boolean;
}

const SCHEME = /^[a-z][a-z0-9+.-]*:/iu;

/**
 * The reference a document asks for, as the App reads it: the path without its query or fragment, percent-decoded. 'keep' for a
 * reference that names this document or inline data; null for a reference the frame cannot read (absolute, scheme-relative,
 * root-relative, blob:, or empty).
 */
export function relativeReference(value: string | null): string | null | 'keep' {
  if (value === null || value.trim() === '') return null;
  const trimmed = value.trim();
  if (trimmed.startsWith('data:')) return 'keep';
  // An anchor-only reference names this document, so it needs no copy and is not counted as unavailable.
  if (trimmed.startsWith('#')) return 'keep';
  if (trimmed.startsWith('blob:')) return null;
  // Absolute, scheme-relative and root-relative references reach outside the workspace: the frame cannot load them.
  if (SCHEME.test(trimmed) || trimmed.startsWith('//') || trimmed.startsWith('/')) return null;
  const withoutQuery = trimmed.split(/[?#]/u, 1)[0] ?? '';
  try {
    return decodeURI(withoutQuery);
  } catch {
    return withoutQuery;
  }
}

/** The image kind of a workspace path or reference, or null when its extension is not an image type the App signs. */
export function mediaKindOf(reference: string): MediaKind | null {
  const name = reference.split('/').pop() ?? '';
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return null;
  const extension = name.slice(dot + 1).toLowerCase();
  if (!MEDIA_IMAGE_EXTENSIONS.has(extension)) return null;
  return extension === 'svg' ? 'image-svg' : 'image';
}

/**
 * Joins a reference onto a workspace folder and normalises it. Null when the reference is not a relative path, contains a control
 * character or backslash, or climbs above the workspace root. A result is a POSIX path with no '.' or '..' segment.
 */
export function joinWorkspacePath(base: string, reference: string): string | null {
  if (/[\\\u0000-\u001f\u007f]/u.test(reference) || reference.startsWith('/')) return null;
  const segments: string[] = base.split('/').filter((segment) => segment !== '' && segment !== '.');
  for (const segment of reference.split('/')) {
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

/** The folder of a workspace path. A path with no folder gives ''. */
export function directoryOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? '' : path.slice(0, slash);
}

/** A workspace path written relative to a folder, with '..' segments where it leaves that folder. Used as the fallback reference. */
export function referenceFrom(directory: string, path: string): string {
  const base = directory.split('/').filter((segment) => segment !== '');
  const target = path.split('/');
  let common = 0;
  while (common < base.length && common < target.length - 1 && base[common] === target[common]) common += 1;
  const up = base.slice(common).map(() => '..');
  return [...up, ...target.slice(common)].join('/');
}

/** True when a workspace path is one of the roots or inside one. */
export function isInsideRoots(path: string, roots: readonly string[]): boolean {
  return roots.some((root) => path === root || path.startsWith(`${root}/`));
}

/**
 * The media candidate for a reference that a file in `baseDirectory` makes, or null when it is not an image the App may sign in this
 * document: not an image type, a kind the Host does not serve, or a path outside the declared roots.
 */
export function candidateFor(
  context: MediaContext,
  baseDirectory: string,
  reference: string,
  referenced = true,
): MediaCandidate | null {
  const path = joinWorkspacePath(baseDirectory, reference);
  if (path === null) return null;
  const kind = mediaKindOf(path);
  if (kind === null || !context.kinds.has(kind) || !isInsideRoots(path, context.roots)) return null;
  return { path, kind, reference: referenceFrom(context.directory, path), referenced };
}

/** The unquoted values of the url() functions in a stylesheet or a style attribute, in order. */
export function cssUrlValues(css: string): string[] {
  const values: string[] = [];
  for (const match of css.matchAll(CSS_URL)) values.push(match[1] ?? match[2] ?? match[3] ?? '');
  return values;
}

/** Rewrites each url() value that `replacement` returns a string for; the other url() functions are kept exactly as written. */
export function rewriteCssUrls(css: string, replacement: (value: string) => string | null): string {
  return css.replace(CSS_URL, (whole, double: string | undefined, single: string | undefined, bare: string | undefined) => {
    const next = replacement(double ?? single ?? bare ?? '');
    return next === null ? whole : `url("${next.replace(/["\\]/gu, '\\$&')}")`;
  });
}

/** The candidate URLs of a srcset value, in order. */
export function srcsetUrls(value: string): string[] {
  return value.split(',').flatMap((part) => {
    const url = part.trim().split(/\s+/u, 1)[0];
    return url ? [url] : [];
  });
}

/**
 * Rewrites the URL of each srcset candidate that `replacement` returns a string for, keeping each descriptor as written. A candidate
 * whose replacement is '' is dropped: an image the Host did not sign and that has no copy is absent, not left as a relative URL.
 */
export function rewriteSrcset(value: string, replacement: (url: string) => string | null): string {
  const kept: string[] = [];
  for (const part of value.split(',')) {
    const match = /^(\s*)(\S+)([\s\S]*)$/u.exec(part);
    if (match === null) {
      kept.push(part);
      continue;
    }
    const next = replacement(match[2]!);
    if (next === null) kept.push(part);
    else if (next !== '') kept.push(`${match[1]}${next}${match[3]}`);
  }
  return kept.join(',');
}

/** The quoted string literals in script text that end in an image extension, in order. Query and fragment parts are not stripped. */
export function scriptImageLiterals(script: string): string[] {
  const values: string[] = [];
  for (const match of script.matchAll(SCRIPT_STRING)) {
    const value = match[2] ?? '';
    if (value.length === 0 || value.length > 1024 || mediaKindOf(value.split(/[?#]/u, 1)[0] ?? '') === null) continue;
    values.push(value);
  }
  return values;
}

const CSS_URL = /url\(\s*(?:"([^"\n]*)"|'([^'\n]*)'|([^)\s"']*))\s*\)/giu;
const SCRIPT_STRING = /(["'])((?:(?!\1)[^\\\r\n]|\\.){1,1024})\1/gu;
