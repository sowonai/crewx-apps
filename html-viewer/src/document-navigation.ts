import type { HtmlViewerDocument } from './html-viewer-list';

export const HTML_VIEWER_NAVIGATION_NAMESPACE = 'crewx:html-viewer-navigation';
export const HTML_VIEWER_NAVIGATION_VERSION = 1;
export const MAX_DOCUMENT_LINK_LENGTH = 2048;
export const MAX_DOCUMENT_FRAGMENT_LENGTH = 1024;

const DOCUMENT_ID = /^doc_[0-9a-f]{32}$/u;
const DOCUMENT_EPOCH = /^[0-9a-f]{32}$/u;
const VIRTUAL_ORIGIN = 'https://crewx.invalid';
const EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:', 'sms:', 'ftp:']);

export type DocumentNavigationRequest = { readonly kind: 'form' } | { readonly kind: 'link'; readonly href: unknown };

export type DocumentNavigationDecision =
  | { readonly kind: 'form' }
  | { readonly kind: 'fragment'; readonly fragment: string }
  | { readonly kind: 'document'; readonly documentId: string; readonly fileName: string; readonly fragment: string }
  | { readonly kind: 'external'; readonly address: string }
  | { readonly kind: 'unlisted'; readonly fileName: string }
  | { readonly kind: 'invalid' };

export interface DocumentHistoryEntry {
  readonly documentId: string;
  readonly fragment: string;
}

export interface DocumentHistoryTarget {
  readonly entry: DocumentHistoryEntry;
  readonly index: number;
}

/** Resolves an untrusted frame request only through the current server-approved document list. */
export function classifyDocumentNavigation(
  request: DocumentNavigationRequest,
  currentDocumentId: string | null,
  documents: readonly HtmlViewerDocument[],
): DocumentNavigationDecision {
  if (request.kind === 'form') return { kind: 'form' };
  if (typeof request.href !== 'string' || request.href.length > MAX_DOCUMENT_LINK_LENGTH) return { kind: 'invalid' };

  const href = request.href.trim();
  if (href.startsWith('#')) return { kind: 'fragment', fragment: href };

  const current = documents.find(document => document.id === currentDocumentId);
  const currentPath = current ? catalogPath(current) : null;
  if (!currentPath) return { kind: 'unlisted', fileName: displayFileName(href) };

  let destination: URL;
  try {
    destination = new URL(href, `${VIRTUAL_ORIGIN}/${currentPath.split('/').map(encodeURIComponent).join('/')}`);
  } catch {
    return { kind: 'unlisted', fileName: displayFileName(href) };
  }

  if (destination.origin !== VIRTUAL_ORIGIN) {
    return EXTERNAL_PROTOCOLS.has(destination.protocol.toLowerCase())
      ? { kind: 'external', address: destination.href }
      : { kind: 'unlisted', fileName: displayFileName(destination.pathname) };
  }

  const pathname = decodePath(destination.pathname);
  if (pathname === null) return { kind: 'unlisted', fileName: displayFileName(destination.pathname) };
  const normalizedPath = normalizeCatalogPath(pathname);
  if (normalizedPath === null) return { kind: 'unlisted', fileName: displayFileName(pathname) };
  if (!/\.html?$/iu.test(normalizedPath)) return { kind: 'unlisted', fileName: lastSegment(normalizedPath) };
  if (normalizedPath === currentPath) return { kind: 'fragment', fragment: destination.hash };

  const matches = documents.filter(document => catalogPath(document) === normalizedPath);
  if (matches.length !== 1) return { kind: 'unlisted', fileName: lastSegment(normalizedPath) };
  return {
    kind: 'document',
    documentId: matches[0].id,
    fileName: matches[0].fileName ?? lastSegment(normalizedPath),
    fragment: destination.hash,
  };
}

/** A missing editor means the viewer has no feedback session and is in its normal read mode. */
export function shouldFollowDocumentLinks(tool: string | undefined): boolean {
  return tool === undefined || tool === 'read';
}

/** A message from the sandbox is accepted only as a bounded, exact navigation envelope. */
export function isDocumentLinkMessage(value: unknown): value is {
  namespace: typeof HTML_VIEWER_NAVIGATION_NAMESPACE;
  version: typeof HTML_VIEWER_NAVIGATION_VERSION;
  type: 'link';
  documentId: string;
  documentEpoch: string;
  href: string;
} {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value).sort();
  return keys.length === 6
    && keys.join(',') === 'documentEpoch,documentId,href,namespace,type,version'
    && value.namespace === HTML_VIEWER_NAVIGATION_NAMESPACE
    && value.version === HTML_VIEWER_NAVIGATION_VERSION
    && value.type === 'link'
    && typeof value.documentId === 'string' && DOCUMENT_ID.test(value.documentId)
    && typeof value.documentEpoch === 'string' && DOCUMENT_EPOCH.test(value.documentEpoch)
    && typeof value.href === 'string' && value.href.length <= MAX_DOCUMENT_LINK_LENGTH;
}

/** A memory-only trail. Back/forward targets are committed after the viewer finishes opening them. */
export class DocumentLinkHistory {
  private entries: DocumentHistoryEntry[] = [];
  private cursor = -1;

  get canGoBack(): boolean { return this.cursor > 0; }
  get canGoForward(): boolean { return this.cursor >= 0 && this.cursor < this.entries.length - 1; }
  get current(): DocumentHistoryEntry | null { return this.entries[this.cursor] ?? null; }

  reset(entry: DocumentHistoryEntry | null): void {
    this.entries = entry ? [copyEntry(entry)] : [];
    this.cursor = entry ? 0 : -1;
  }

  push(entry: DocumentHistoryEntry): void {
    if (this.cursor < this.entries.length - 1) this.entries.splice(this.cursor + 1);
    this.entries.push(copyEntry(entry));
    this.cursor = this.entries.length - 1;
  }

  backTarget(): DocumentHistoryTarget | null {
    return this.targetAt(this.cursor - 1);
  }

  forwardTarget(): DocumentHistoryTarget | null {
    return this.targetAt(this.cursor + 1);
  }

  commit(index: number): boolean {
    if (!Number.isInteger(index) || index < 0 || index >= this.entries.length) return false;
    this.cursor = index;
    return true;
  }

  private targetAt(index: number): DocumentHistoryTarget | null {
    const entry = this.entries[index];
    return entry ? { entry: copyEntry(entry), index } : null;
  }
}

function catalogPath(document: HtmlViewerDocument): string | null {
  const fileName = document.fileName?.trim();
  if (!fileName || fileName.includes('/') || fileName.includes('\\')) return null;
  const directory = document.relativeDirectory?.trim() ?? '';
  const path = normalizeCatalogPath(directory ? `${directory}/${fileName}` : fileName);
  return path;
}

function normalizeCatalogPath(value: string): string | null {
  const normalized = value.replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '').normalize('NFC');
  if (!normalized) return null;
  const segments = normalized.split('/');
  if (segments.some(segment => !segment || segment === '.' || segment === '..' || segment.includes('\\'))) return null;
  return segments.join('/');
}

function decodePath(value: string): string | null {
  const segments = value.split('/');
  const decoded: string[] = [];
  try {
    for (const segment of segments) {
      const part = decodeURIComponent(segment).normalize('NFC');
      if (part.includes('/') || part.includes('\\')) return null;
      decoded.push(part);
    }
  } catch {
    return null;
  }
  return decoded.join('/');
}

function displayFileName(value: string): string {
  let name = value.split(/[?#]/u, 1)[0] ?? value;
  name = name.split('/').pop() ?? name;
  try { name = decodeURIComponent(name); } catch { /* Keep the safe encoded text. */ }
  return name.slice(0, 160) || 'link';
}

function lastSegment(path: string): string {
  return path.split('/').pop() ?? path;
}

function copyEntry(entry: DocumentHistoryEntry): DocumentHistoryEntry {
  return { documentId: entry.documentId, fragment: entry.fragment };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
