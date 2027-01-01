export const HTML_VIEWER_LIST_BREAKPOINT_PX = 700;
export const HTML_VIEWER_HINT_MIN_PANEL_PX = 960;

export interface HtmlViewerListModel {
  collapsed: boolean;
  viewportWidth: number;
  panelWidth: number;
  documentVisible: boolean;
}

export function htmlViewerListChrome(model: HtmlViewerListModel): {
  listHidden: boolean;
  listBesideDocument: boolean;
  hintVisible: boolean;
  toggleExpanded: boolean;
  toggleLabel: 'collapse' | 'expand';
  emptyLabel: 'empty' | 'emptyCollapsed';
} {
  const listBesideDocument = model.viewportWidth > HTML_VIEWER_LIST_BREAKPOINT_PX;

  return {
    listHidden: model.collapsed,
    listBesideDocument,
    hintVisible: model.documentVisible
      && !model.collapsed
      && listBesideDocument
      && model.panelWidth < HTML_VIEWER_HINT_MIN_PANEL_PX,
    toggleExpanded: !model.collapsed,
    toggleLabel: model.collapsed ? 'expand' : 'collapse',
    emptyLabel: model.collapsed ? 'emptyCollapsed' : 'empty',
  };
}

export function withListScrollPreserved(
  list: { scrollTop: number; scrollLeft?: number },
  rebuild: () => void,
): void {
  const scrollTop = list.scrollTop;
  const scrollLeft = list.scrollLeft;
  try {
    rebuild();
  } finally {
    list.scrollTop = scrollTop;
    if (scrollLeft !== undefined) list.scrollLeft = scrollLeft;
  }
}

/** Only server-supplied metadata is used; ids and titles never imply a file name. */
export interface HtmlViewerDocument {
  id: string;
  title: string;
  group: 'architecture' | 'wireframe';
  fileName?: string;
  relativeDirectory?: string;
}

/** Original UTF-16 offsets and plain text, suitable for text nodes and <mark>. */
export interface HtmlViewerTextPart {
  text: string;
  start: number;
  end: number;
  matched: boolean;
}

export interface HtmlViewerSearchItem<T extends HtmlViewerDocument = HtmlViewerDocument> {
  document: T;
  fileNameParts: HtmlViewerTextPart[];
  titleParts: HtmlViewerTextPart[];
  /** Computed from all input documents, even when filtering hides the other file. */
  duplicateFileName: boolean;
}

export interface HtmlViewerSearchResult<T extends HtmlViewerDocument = HtmlViewerDocument> {
  items: HtmlViewerSearchItem<T>[];
  totalCount: number;
  matchingCount: number;
}

const normalizeSearchText = (text: string): string => text.normalize('NFC').toLowerCase();
const searchTerms = (query: string): string[] => {
  const normalized = normalizeSearchText(query).trim();
  return normalized ? [...new Set(normalized.split(/\s+/u))] : [];
};

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function highlightTerms(text: string, terms: readonly string[]): HtmlViewerTextPart[] {
  if (!text) return [];
  if (!terms.length) return [{ text, start: 0, end: text.length, matched: false }];

  // A composed glyph (including NFD Hangul) or a lowercase expansion must stay
  // whole in the original text. Map each folded UTF-16 unit back to that glyph.
  const origins: { start: number; end: number }[] = [];
  for (const { segment, index } of graphemes.segment(text)) {
    const origin = { start: index, end: index + segment.length };
    const length = normalizeSearchText(segment).length;
    for (let unit = 0; unit < length; unit++) origins.push(origin);
  }
  // Lowercase the whole string: Greek final sigma depends on surrounding text.
  // Default Unicode casing changes that character's value, not its mapped length.
  const folded = normalizeSearchText(text);
  const matched = new Array<boolean>(text.length).fill(false);
  for (const term of terms) {
    let from = 0;
    for (let index = folded.indexOf(term, from); index !== -1; index = folded.indexOf(term, from)) {
      const start = origins[index].start;
      const end = origins[index + term.length - 1].end;
      matched.fill(true, start, end);
      from = index + 1;
    }
  }

  const parts: HtmlViewerTextPart[] = [];
  let start = 0;
  for (let end = 1; end <= text.length; end++) {
    if (end === text.length || matched[end] !== matched[start]) {
      parts.push({ text: text.slice(start, end), start, end, matched: matched[start] });
      start = end;
    }
  }
  return parts;
}

/** All query terms are highlighted; no HTML is generated or interpreted. */
export function highlightHtmlViewerText(text: string, query: string): HtmlViewerTextPart[] {
  return highlightTerms(text, searchTerms(query));
}

/**
 * AND-search only fileName/title, preserving input order and document references.
 * Duplicate names use the same NFC/case/trim rules over the complete input list.
 * Missing fileName produces no filename parts and remains searchable by title.
 */
export function searchHtmlViewerDocuments<T extends HtmlViewerDocument>(
  documents: readonly T[],
  query: string,
): HtmlViewerSearchResult<T> {
  const terms = searchTerms(query);
  const fileNameCounts = new Map<string, number>();
  for (const document of documents) {
    const key = normalizeSearchText(document.fileName ?? '').trim();
    if (key) fileNameCounts.set(key, (fileNameCounts.get(key) ?? 0) + 1);
  }

  const items: HtmlViewerSearchItem<T>[] = [];
  for (const document of documents) {
    const fileName = normalizeSearchText(document.fileName ?? '').trim();
    const title = normalizeSearchText(document.title).trim();
    if (!terms.every((term) => fileName.includes(term) || title.includes(term))) continue;
    items.push({
      document,
      fileNameParts: highlightTerms(document.fileName ?? '', terms),
      titleParts: highlightTerms(document.title, terms),
      duplicateFileName: (fileNameCounts.get(fileName) ?? 0) > 1,
    });
  }
  return { items, totalCount: documents.length, matchingCount: items.length };
}
