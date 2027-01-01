import { describe, expect, it, vi } from 'vitest';
import {
  folderOfPath, missingReason, needsNoPlaces, openFile, openFileResult, reasonOfCode, reasonOfListCode, type OpenFileScreen,
} from './open-file';

function screen(over: Partial<OpenFileScreen> = {}) {
  let shown: string | null = 'a';
  return {
    listed: () => true, listFailure: () => null, retryList: vi.fn(), blocked: () => false, working: () => false,
    find: vi.fn(async (name: string) => (name === 'docs/a.html' ? { id: 'a' } : name === 'docs/b.html' ? { id: 'b' } : { reason: 'not-found' as const })),
    shown: () => shown, selected: () => shown, dirty: () => false,
    reload: vi.fn(async () => true),
    select: vi.fn(async (id: string) => { shown = id; return 'sent' as const; }),
    failure: () => undefined, wait: async () => {},
    ...over,
  } satisfies OpenFileScreen;
}
const signal = new AbortController().signal;

describe('openFile', () => {
  it('reads the shown document again without selecting', async () => {
    const view = screen();
    expect(await openFile(view, 'docs/a.html', signal)).toEqual({ status: 'opened' });
    expect(view.reload).toHaveBeenCalledOnce();
    expect(view.select).not.toHaveBeenCalled();
  });
  it('selects another document and answers after it is shown', async () => {
    const view = screen();
    expect(await openFile(view, 'docs/b.html', signal)).toEqual({ status: 'opened' });
    expect(view.select).toHaveBeenCalledWith('b', signal);
  });
  it('is cancelled only when the person kept the notes', async () => {
    expect(await openFile(screen({ dirty: () => true, select: vi.fn(async () => 'kept' as const) }), 'docs/b.html', signal))
      .toEqual({ status: 'cancelled' });
    expect(await openFile(screen({ dirty: () => true, select: vi.fn(async () => 'sent' as const), failure: () => 'too-large' }), 'docs/b.html', signal))
      .toEqual({ status: 'cannot-open', reason: 'too-large' });
  });
  it.each(['.secret/a.html', 'docs/.hidden.html', 'worktree/.name/docs/a.html', '.claude/worktrees/x/docs/a.html'])(
    'refuses the hidden path %s before looking for it', async (name) => {
      const view = screen({ find: vi.fn(async () => ({ id: 'b' })) });
      expect(await openFile(view, name, signal)).toEqual({ status: 'cannot-open', reason: 'outside-folders' });
      expect(view.find).not.toHaveBeenCalled();
      expect(view.select).not.toHaveBeenCalled();
    });
  it('gives the reason it did not find or read the document', async () => {
    const view = screen();
    expect(await openFile(view, 'docs/c.html', signal)).toEqual({ status: 'cannot-open', reason: 'not-found' });
    expect(view.select).not.toHaveBeenCalled();
    expect(await openFile(screen({ reload: vi.fn(async () => false), failure: () => 'unreadable' }), 'docs/a.html', signal))
      .toEqual({ status: 'cannot-open', reason: 'unreadable' });
  });
  it('is busy while a dialog is open', async () => {
    expect(await openFile(screen({ blocked: () => true }), 'docs/b.html', signal)).toEqual({ status: 'busy' });
  });
  it('says why the list is missing and reads it again', async () => {
    const view = screen({ listed: () => false, listFailure: () => 'permission' });
    expect(await openFile(view, 'docs/b.html', signal)).toEqual({ status: 'cannot-open', reason: 'permission' });
    expect(view.retryList).toHaveBeenCalledOnce();
    expect(await openFile(screen({ listed: () => false }), 'docs/b.html', signal)).toEqual({ status: 'cannot-open', reason: 'list-failed' });
  });
  it('selects nothing once the window is closed or left', async () => {
    const closing = new AbortController();
    const view = screen({ find: vi.fn(async () => { closing.abort(); return { id: 'b' }; }) });
    expect(await openFile(view, 'docs/b.html', closing.signal)).toEqual({ status: 'cannot-open' });
    expect(view.select).not.toHaveBeenCalled();
  });
});

describe('reasons', () => {
  it('maps the codes of reads and lists', () => {
    expect(['CAPABILITY_DENIED', 'PLACE_DENIED', 'PLACE_NOT_FOUND', 'PLACE_GONE', 'GIT_UNAVAILABLE', 'PLACE_CHECK_FAILED', 'CONFIG_INVALID',
      'CONTENT_TOO_LARGE', 'DOCUMENT_NOT_FOUND', 'DOCUMENT_NOT_UTF8', 'FAILED', 'DRAFTS_CHANGED'].map(reasonOfCode)).toEqual([
      'permission', 'permission', 'work-folder-gone', 'work-folder-gone', 'list-failed', 'list-failed', 'list-failed',
      'too-large', 'not-found', 'unreadable', 'unreadable', undefined]);
    expect(reasonOfListCode('APP_PERMISSION_DENIED')).toBe('permission');
    expect(reasonOfListCode('FAILED')).toBe('list-failed');
  });
  it('tells a missing file from a folder that is not read', () => {
    expect(missingReason('docs/wireframe/a.html', ['docs/wireframe'])).toBe('not-found');
    expect(missingReason('docs/wireframe/old/a.html', ['docs/wireframe'])).toBe('outside-folders');
    expect(missingReason('a.html', ['docs/wireframe'])).toBe('outside-folders');
  });
  it('carries the reason in the answer', () => {
    expect(openFileResult({ status: 'cannot-open', reason: 'too-large' }).structuredContent).toEqual({ status: 'cannot-open', reason: 'too-large' });
    expect(openFileResult({ status: 'opened' }).structuredContent).toEqual({ status: 'opened' });
  });
});

describe('folderOfPath', () => {
  const places = [{ name: 'worktree/cart' }, { name: 'worktree/cart-v2' }];
  it('takes only the exact folder name', () => {
    expect(folderOfPath('worktree/cart-v2/docs/wireframe/a.html', places))
      .toEqual({ name: 'worktree/cart-v2', path: 'docs/wireframe/a.html' });
    expect(folderOfPath('worktree/cart-v3/docs/wireframe/a.html', places)).toBeNull();
    expect(folderOfPath('docs/wireframe/a.html', places)).toBeNull();
  });
});

describe('needsNoPlaces', () => {
  it('lets an original through and never a work folder path', () => {
    expect(needsNoPlaces('docs/a.html', [])).toBe(true);
    expect(needsNoPlaces('worktree/cart-v2/docs/a.html', [])).toBe(false);
    expect(needsNoPlaces('docs/branch/docs/a.html', [{ name: 'docs/branch' }])).toBe(false);
  });
});
