import { describe, expect, it } from 'vitest';
import { classifyDocumentNavigation, DocumentLinkHistory, isDocumentLinkMessage, shouldFollowDocumentLinks } from './document-navigation';
import type { HtmlViewerDocument } from './html-viewer-list';

const documents: HtmlViewerDocument[] = [
  { id: 'doc_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', title: 'Index', group: 'wireframe', relativeDirectory: 'docs/wireframe', fileName: 'index.html' },
  { id: 'doc_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', title: 'Agent', group: 'wireframe', relativeDirectory: 'docs/wireframe', fileName: 'DEMO-EDITOR.html' },
  { id: 'doc_cccccccccccccccccccccccccccccccc', title: 'Route', group: 'wireframe', relativeDirectory: 'docs/wireframe', fileName: 'DEMO-ROUTE.html' },
  { id: 'doc_dddddddddddddddddddddddddddddddd', title: 'Korean file', group: 'wireframe', relativeDirectory: 'docs/wireframe', fileName: '한글 문서.html' },
];
const currentId = documents[0].id;

describe('classifyDocumentNavigation', () => {
  it('keeps same-document fragments in the current document', () => {
    expect(classifyDocumentNavigation({ kind: 'link', href: '#tab' }, currentId, documents)).toEqual({ kind: 'fragment', fragment: '#tab' });
    expect(classifyDocumentNavigation({ kind: 'link', href: '#' }, currentId, documents)).toEqual({ kind: 'fragment', fragment: '#' });
    expect(classifyDocumentNavigation({ kind: 'link', href: './index.html?tab=1#edit' }, currentId, documents))
      .toEqual({ kind: 'fragment', fragment: '#edit' });
  });

  it('resolves relative and root-relative paths against the catalog location, ignoring query for the listed id', () => {
    expect(classifyDocumentNavigation({ kind: 'link', href: 'DEMO-EDITOR.html' }, currentId, documents))
      .toEqual({ kind: 'document', documentId: documents[1].id, fileName: 'DEMO-EDITOR.html', fragment: '' });
    expect(classifyDocumentNavigation({ kind: 'link', href: './DEMO-EDITOR.html?tab=1#edit' }, currentId, documents))
      .toEqual({ kind: 'document', documentId: documents[1].id, fileName: 'DEMO-EDITOR.html', fragment: '#edit' });
    expect(classifyDocumentNavigation({ kind: 'link', href: '../wireframe/DEMO-ROUTE.html#routes' }, currentId, documents))
      .toEqual({ kind: 'document', documentId: documents[2].id, fileName: 'DEMO-ROUTE.html', fragment: '#routes' });
    expect(classifyDocumentNavigation({ kind: 'link', href: '/docs/wireframe/DEMO-EDITOR.html' }, currentId, documents).kind).toBe('document');
  });

  it('matches encoded names and Korean file names after URL resolution', () => {
    expect(classifyDocumentNavigation({ kind: 'link', href: '한글%20문서.html?tab=1' }, currentId, documents))
      .toEqual({ kind: 'document', documentId: documents[3].id, fileName: '한글 문서.html', fragment: '' });
    expect(classifyDocumentNavigation({ kind: 'link', href: '한글 문서.html#소개' }, currentId, documents).kind).toBe('document');
  });

  it('reports unlisted and non-HTML paths without resolving a document id', () => {
    expect(classifyDocumentNavigation({ kind: 'link', href: 'missing.html' }, currentId, documents))
      .toEqual({ kind: 'unlisted', fileName: 'missing.html' });
    expect(classifyDocumentNavigation({ kind: 'link', href: '../assets/logo.svg' }, currentId, documents))
      .toEqual({ kind: 'unlisted', fileName: 'logo.svg' });
    expect(classifyDocumentNavigation({ kind: 'link', href: 'javascript:alert(1)' }, currentId, documents).kind).toBe('unlisted');
  });

  it('keeps allowed external schemes outside the document catalog and identifies forms', () => {
    expect(classifyDocumentNavigation({ kind: 'link', href: 'https://example.com/docs?q=1#top' }, currentId, documents))
      .toEqual({ kind: 'external', address: 'https://example.com/docs?q=1#top' });
    expect(classifyDocumentNavigation({ kind: 'link', href: 'mailto:team@example.com' }, currentId, documents).kind).toBe('external');
    expect(classifyDocumentNavigation({ kind: 'form' }, currentId, documents)).toEqual({ kind: 'form' });
  });

  it('rejects malformed or oversized frame input and requires an exact epoch envelope', () => {
    expect(classifyDocumentNavigation({ kind: 'link', href: 'x'.repeat(2049) }, currentId, documents)).toEqual({ kind: 'invalid' });
    const message = {
      namespace: 'crewx:html-viewer-navigation', version: 1, type: 'link',
      documentId: currentId, documentEpoch: '1'.repeat(32), href: '../wireframe/DEMO-EDITOR.html',
    };
    expect(isDocumentLinkMessage(message)).toBe(true);
    expect(isDocumentLinkMessage({ ...message, documentEpoch: 'stale' })).toBe(false);
    expect(isDocumentLinkMessage({ ...message, extra: 'field' })).toBe(false);
    expect(isDocumentLinkMessage({ ...message, href: 'x'.repeat(2049) })).toBe(false);
  });

  it('routes only Read-mode clicks', () => {
    expect(shouldFollowDocumentLinks('read')).toBe(true);
    expect(shouldFollowDocumentLinks(undefined)).toBe(true);
    expect(shouldFollowDocumentLinks('pen')).toBe(false);
    expect(shouldFollowDocumentLinks('note')).toBe(false);
  });
});

describe('DocumentLinkHistory', () => {
  const index = { documentId: documents[0].id, fragment: '' };
  const agent = { documentId: documents[1].id, fragment: '#edit' };
  const route = { documentId: documents[2].id, fragment: '#routes' };

  it('pushes, traverses, resets and truncates forward history', () => {
    const history = new DocumentLinkHistory();
    expect(history.canGoBack).toBe(false);
    expect(history.canGoForward).toBe(false);
    history.reset(index);
    history.push(agent);
    history.push(route);
    expect(history.canGoBack).toBe(true);
    expect(history.canGoForward).toBe(false);
    expect(history.backTarget()).toEqual({ entry: agent, index: 1 });
    expect(history.commit(1)).toBe(true);
    expect(history.forwardTarget()).toEqual({ entry: route, index: 2 });
    history.push({ documentId: documents[3].id, fragment: '' });
    expect(history.canGoForward).toBe(false);
    expect(history.backTarget()?.entry).toEqual(agent);
    history.reset(index);
    expect(history.current).toEqual(index);
    expect(history.canGoBack).toBe(false);
    expect(history.canGoForward).toBe(false);
    history.reset(null);
    expect(history.current).toBeNull();
  });

  it('commits only an in-range history index', () => {
    const history = new DocumentLinkHistory();
    history.reset(index);
    expect(history.commit(-1)).toBe(false);
    expect(history.commit(1)).toBe(false);
    expect(history.commit(0)).toBe(true);
  });
});
