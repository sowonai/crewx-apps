// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  highlightHtmlViewerText,
  htmlViewerListChrome,
  searchHtmlViewerDocuments,
  withListScrollPreserved,
  type HtmlViewerDocument,
} from './html-viewer-list';

describe('HTML Viewer list collapse', () => {
  it('shows the hint for a visible document beside an expanded list in a narrow panel', () => {
    expect(htmlViewerListChrome({
      collapsed: false,
      viewportWidth: 1200,
      panelWidth: 800,
      documentVisible: true,
    })).toEqual({
      listHidden: false,
      listBesideDocument: true,
      hintVisible: true,
      toggleExpanded: true,
      toggleLabel: 'collapse',
      emptyLabel: 'empty',
    });
  });

  it('hides the hint when the viewer panel is at least 960px wide', () => {
    expect(htmlViewerListChrome({
      collapsed: false,
      viewportWidth: 1200,
      panelWidth: 960,
      documentVisible: true,
    }).hintVisible).toBe(false);
  });

  it('hides the list and hint while collapsed and changes the labels', () => {
    expect(htmlViewerListChrome({
      collapsed: true,
      viewportWidth: 1200,
      panelWidth: 800,
      documentVisible: true,
    })).toEqual({
      listHidden: true,
      listBesideDocument: true,
      hintVisible: false,
      toggleExpanded: false,
      toggleLabel: 'expand',
      emptyLabel: 'emptyCollapsed',
    });
  });

  it('hides the hint when the list stacks above the document at 700px and below', () => {
    for (const viewportWidth of [700, 360]) {
      expect(htmlViewerListChrome({
        collapsed: false,
        viewportWidth,
        panelWidth: 300,
        documentVisible: true,
      }).hintVisible).toBe(false);
    }
  });

  it('hides the hint when the document frame is not visible', () => {
    expect(htmlViewerListChrome({
      collapsed: false,
      viewportWidth: 1200,
      panelWidth: 800,
      documentVisible: false,
    }).hintVisible).toBe(false);
  });

  it('restores the list scroll offset after rebuilding its contents', () => {
    const list = { scrollTop: 40 };

    withListScrollPreserved(list, () => { list.scrollTop = 0; });

    expect(list.scrollTop).toBe(40);
    expect(list).not.toHaveProperty('scrollLeft');
  });

  it('restores both scroll axes after rebuilding a horizontal list', () => {
    const list = { scrollTop: 40, scrollLeft: 125 };
    withListScrollPreserved(list, () => {
      list.scrollTop = 0;
      list.scrollLeft = 0;
    });
    expect(list).toEqual({ scrollTop: 40, scrollLeft: 125 });
  });

  it('restores both scroll axes and propagates a rebuild failure', () => {
    const list = { scrollTop: 40, scrollLeft: 125 };
    const failure = new Error('rebuild failed');
    expect(() => withListScrollPreserved(list, () => {
      list.scrollTop = 0;
      list.scrollLeft = 0;
      throw failure;
    })).toThrow(failure);
    expect(list).toEqual({ scrollTop: 40, scrollLeft: 125 });
  });

  it('includes the approved labels in the built HTML Viewer bundle', () => {
    const bundle = readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');

    for (const copy of [
      'id="list-toggle"',
      '문서 목록 닫기',
      '문서 찾아보기',
      'Documents',
      'Browse documents',
    ]) {
      expect(bundle).toContain(copy);
    }
  });
});

describe('HTML Viewer document search', () => {
  const documents: readonly HtmlViewerDocument[] = Object.freeze([
    Object.freeze({
      id: 'opaque-1', title: '대화 화면', group: 'wireframe',
      fileName: 'DEMO001.html', relativeDirectory: 'docs/wireframe',
    } as const),
    Object.freeze({
      id: 'opaque-2', title: 'Core Architecture', group: 'architecture',
      fileName: 'core-diagram.html', relativeDirectory: 'docs/architecture',
    } as const),
    Object.freeze({ id: 'legacy/hidden.html', title: '이전 문서', group: 'wireframe' } as const),
  ]);
  const ids = (query: string) => searchHtmlViewerDocuments(documents, query).items.map((item) => item.document.id);

  it('finds filename-only matches, including the extension', () => {
    expect(ids('DEMO001')).toEqual(['opaque-1']);
    expect(ids('.html')).toEqual(['opaque-1', 'opaque-2']);
  });

  it('finds title-only matches and legacy documents without filename metadata', () => {
    const result = searchHtmlViewerDocuments(documents, '이전');
    expect(ids('Architecture')).toEqual(['opaque-2']);
    expect(result.items[0].document).toBe(documents[2]);
    expect(result.items[0].fileNameParts).toEqual([]);
    expect(result.items[0].duplicateFileName).toBe(false);
  });

  it('requires every term while allowing filename/title matches in different fields', () => {
    expect(ids('demo001 화면')).toEqual(['opaque-1']);
    expect(ids('core Architecture')).toEqual(['opaque-2']);
    expect(ids('demo001 Architecture')).toEqual([]);
    expect(ids('demo001 missing')).toEqual([]);
  });

  it('ignores case and surrounding whitespace, splitting on all whitespace', () => {
    expect(ids('  CORE\tarchitecture\n  ')).toEqual(['opaque-2']);
    expect(ids('  DEMO001\u00a0화면  ')).toEqual(['opaque-1']);
  });

  it('matches NFC queries against NFD filenames and titles and vice versa', () => {
    const koreanDocuments: HtmlViewerDocument[] = [
      { id: 'nfd', title: '화면'.normalize('NFD'), group: 'wireframe', fileName: '한글.html'.normalize('NFD') },
      { id: 'nfc', title: '화면', group: 'wireframe', fileName: '한글.html' },
    ];
    for (const query of ['한글 화면', '한글 화면'.normalize('NFD')]) {
      expect(searchHtmlViewerDocuments(koreanDocuments, query).items.map((item) => item.document.id))
        .toEqual(['nfd', 'nfc']);
    }
  });

  it('excludes ids, directories and body even if the document has extra fields', () => {
    const withBody = documents.map((document) => ({ ...document, body: 'secret-body' }));
    for (const query of ['opaque', 'hidden.html', 'docs', 'secret-body']) {
      expect(searchHtmlViewerDocuments(withBody, query).items).toEqual([]);
    }
  });

  it('keeps the original interleaved group order and references without mutating inputs', () => {
    const reversed = Object.freeze([...documents].reverse());
    const result = searchHtmlViewerDocuments(reversed, '.html');
    expect(result.items.map((item) => item.document)).toEqual([documents[1], documents[0]]);
    expect(result.items[0].document).toBe(documents[1]);
    expect(result).toMatchObject({ totalCount: 3, matchingCount: 2 });
    expect(reversed).toEqual([documents[2], documents[1], documents[0]]);
  });

  it.each(['', ' \t\n\u00a0 '])('returns every document for an empty query %j', (query) => {
    const result = searchHtmlViewerDocuments(documents, query);
    expect(result.items.map((item) => item.document)).toEqual(documents);
    expect(result).toMatchObject({ totalCount: 3, matchingCount: 3 });
    expect(result.items.flatMap((item) => [...item.fileNameParts, ...item.titleParts]).every((part) => !part.matched))
      .toBe(true);
  });

  it('handles empty document collections and zero results with accurate counts', () => {
    expect(searchHtmlViewerDocuments([], 'html')).toEqual({ items: [], totalCount: 0, matchingCount: 0 });
    expect(searchHtmlViewerDocuments(documents, 'missing')).toEqual({ items: [], totalCount: 3, matchingCount: 0 });
  });

  it('retains duplicate filename flags and directories when only one result remains', () => {
    const duplicateDocuments: HtmlViewerDocument[] = [
      { id: 'a', title: 'First', group: 'architecture', fileName: 'index.html', relativeDirectory: 'docs/one' },
      { id: 'b', title: 'Second', group: 'wireframe', fileName: 'index.html', relativeDirectory: 'docs/two' },
      { id: 'c', title: 'Third', group: 'wireframe', fileName: 'other.html' },
    ];
    expect(searchHtmlViewerDocuments(duplicateDocuments, '').items.map((item) => item.duplicateFileName))
      .toEqual([true, true, false]);
    const result = searchHtmlViewerDocuments(duplicateDocuments, 'First');
    expect(result.matchingCount).toBe(1);
    expect(result.items[0].duplicateFileName).toBe(true);
    expect(result.items[0].document.relativeDirectory).toBe('docs/one');
  });

  it('normalizes duplicate filename keys and never treats absent filenames as duplicates', () => {
    const names: HtmlViewerDocument[] = [' 한글.HTML ', '한글.html'.normalize('NFD'), undefined, '', undefined]
      .map((fileName, index) => ({ id: String(index), title: 'Same', group: 'wireframe', fileName }));
    expect(searchHtmlViewerDocuments(names, '').items.map((item) => item.duplicateFileName))
      .toEqual([true, true, false, false, false]);
  });

  it('does not infer filenames from URL-shaped titles or opaque ids', () => {
    const result = searchHtmlViewerDocuments([
      { id: 'opaque/guess.html', title: 'https://example.test/title.html', group: 'wireframe' },
    ], 'title.html');
    expect(result.items[0].fileNameParts).toEqual([]);
    expect(result.items[0].document).not.toHaveProperty('fileName');
    expect(searchHtmlViewerDocuments([result.items[0].document], 'guess.html').items).toEqual([]);
  });

  it('returns highlights for each field when AND terms span filename and title', () => {
    const item = searchHtmlViewerDocuments(documents, 'DEMO 화면').items[0];
    expect(item.fileNameParts.filter((part) => part.matched).map((part) => part.text)).toEqual(['DEMO']);
    expect(item.titleParts.filter((part) => part.matched).map((part) => part.text)).toEqual(['화면']);
  });
});

describe('HTML Viewer safe search highlights', () => {
  it('maps NFC matches back to complete original NFD Hangul syllables', () => {
    const syllable = '한'.normalize('NFD');
    const text = `앞 ${syllable}글 뒤`;
    expect(highlightHtmlViewerText(text, '한')).toEqual([
      { text: '앞 ', start: 0, end: 2, matched: false },
      { text: syllable, start: 2, end: 5, matched: true },
      { text: '글 뒤', start: 5, end: 8, matched: false },
    ]);
    expect(highlightHtmlViewerText('앞 한글 뒤', '한'.normalize('NFD')).filter((part) => part.matched))
      .toEqual([{ text: '한', start: 2, end: 3, matched: true }]);
  });

  it('maps lowercase expansion to the original letter without shifting later matches', () => {
    const text = '🧭 AİB tail';
    expect(highlightHtmlViewerText(text, 'i tail')).toEqual([
      { text: '🧭 A', start: 0, end: 4, matched: false },
      { text: 'İ', start: 4, end: 5, matched: true },
      { text: 'B ', start: 5, end: 7, matched: false },
      { text: 'tail', start: 7, end: 11, matched: true },
    ]);
    expect(highlightHtmlViewerText(text, '\u0307').filter((part) => part.matched))
      .toEqual([{ text: 'İ', start: 4, end: 5, matched: true }]);
    const result = searchHtmlViewerDocuments([{ id: 'i', title: text, group: 'wireframe' }], 'İ tail');
    expect(result.matchingCount).toBe(1);
    expect(result.items[0].titleParts.map((part) => part.text).join('')).toBe(text);
  });

  it('preserves contextual lowercase matches such as Greek final sigma', () => {
    expect(highlightHtmlViewerText('ΟΣ END', 'ος end')).toEqual([
      { text: 'ΟΣ', start: 0, end: 2, matched: true },
      { text: ' ', start: 2, end: 3, matched: false },
      { text: 'END', start: 3, end: 6, matched: true },
    ]);
  });

  it('keeps composed accents and surrogate pairs whole with original offsets', () => {
    expect(highlightHtmlViewerText('e\u0301😀Z', 'é 😀')).toEqual([
      { text: 'e\u0301😀', start: 0, end: 4, matched: true },
      { text: 'Z', start: 4, end: 5, matched: false },
    ]);
  });

  it('merges overlapping and adjacent matches and finds every occurrence', () => {
    expect(highlightHtmlViewerText('ababa + AB', 'aba ba ab')).toEqual([
      { text: 'ababa', start: 0, end: 5, matched: true },
      { text: ' + ', start: 5, end: 8, matched: false },
      { text: 'AB', start: 8, end: 10, matched: true },
    ]);
  });

  it('returns literal HTML-like text and treats regex metacharacters literally', () => {
    const text = '<img src=x onerror=alert(1)> & [.*]';
    const parts = highlightHtmlViewerText(text, 'onerror [.*]');
    expect(parts.map((part) => part.text).join('')).toBe(text);
    expect(parts.filter((part) => part.matched).map((part) => part.text)).toEqual(['onerror', '[.*]']);
    for (const part of parts) {
      expect(part.text).toBe(text.slice(part.start, part.end));
      expect(Object.keys(part).sort()).toEqual(['end', 'matched', 'start', 'text']);
    }
  });

  it.each(['', ' \t ', 'missing'])('preserves leading/trailing source whitespace for query %j', (query) => {
    expect(highlightHtmlViewerText('  Title  ', query))
      .toEqual([{ text: '  Title  ', start: 0, end: 9, matched: false }]);
  });

  it('returns no parts for absent text', () => {
    expect(highlightHtmlViewerText('', 'query')).toEqual([]);
  });
});
