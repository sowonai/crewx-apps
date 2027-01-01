import { describe, expect, it } from 'vitest';
import {
  changesFromResult, counterpartOf, documentOfPath, groupPlaces, placeCatalogFromResult, placeOfPath, placesFromResult,
  CHECK_TTL_MS, needsCheck, placeTime,
  resolutionFromResult, shortPlaceName, type PlaceChanges, type PlaceSummary,
} from './places';

const answer = (result: unknown) => ({ result });
const place = (name: string, updatedAt = 1): PlaceSummary => ({ name, branch: null, updatedAt });
const changed = (fileName: string, title = ''): PlaceChanges => ({ status: 'ok', sharedChanged: false,
  documents: [{ id: `doc_${fileName}`, fileName, title, directory: 'docs/wireframe', originalNewer: null }] });

describe('work folder answers', () => {
  it('reads an answer without folders as no answer, not as none', () => {
    expect(placesFromResult(answer({ documents: [] }))).toBeNull();
    expect(placesFromResult(answer({ folders: [] }))).toEqual([]);
  });

  it('keeps unknown apart from unchanged', () => {
    const changes = changesFromResult(answer({ folders: [{ place: 'a', status: 'unknown', documents: [], sharedChanged: null }] }), ['a', 'b']);
    expect(changes.get('a')).toMatchObject({ status: 'unknown', sharedChanged: null });
    expect(changes.get('b')).toMatchObject({ status: 'unknown', sharedChanged: null });
    expect(groupPlaces([place('a'), place('b')], changes, '').quiet).toEqual([]);
  });

  it('takes a list or a resolution only when it is about what was asked', () => {
    expect(placeCatalogFromResult(answer({ documents: [] }), 'a')).toBeNull();
    expect(placeCatalogFromResult(answer({ place: 'b', documents: [] }), 'a')).toBeNull();
    expect(placeCatalogFromResult(answer({ place: 'a', status: 'ok', documents: [] }), 'a')).toMatchObject({ name: 'a' });
    expect(resolutionFromResult(answer({ documents: [] }), 'doc_1')).toBeNull();
    expect(resolutionFromResult(answer({ documentId: 'doc_1', gone: true, originalRelativeName: 'docs/x.html' }), 'doc_1'))
      .toEqual({ gone: true, originalPath: 'docs/x.html' });
  });
});

describe('work folder search and order', () => {
  const places = [place('WI-20300101-OLD', 1), place('WI-20300101-NEW', 2), place('nested/quiet', 3)];
  const changes = new Map<string, PlaceChanges>([
    ['WI-20300101-OLD', changed('cron.html', '예약 화면')], ['WI-20300101-NEW', changed('chat.html')],
    ['nested/quiet', { status: 'ok', sharedChanged: false, documents: [] }],
  ]);
  const names = (query: string) => groupPlaces(places, changes, query).changed.map((row) => row.place.name);

  it('orders changed folders newest first and folds the rest', () => {
    expect(names('')).toEqual(['WI-20300101-NEW', 'WI-20300101-OLD']);
    expect(groupPlaces(places, changes, '').quiet.map((row) => row.place.name)).toEqual(['nested/quiet']);
  });

  it('finds by task, file name, title and pasted path, also when the name is decomposed Korean', () => {
    expect(names('old')).toEqual(['WI-20300101-OLD']);
    expect(names('cron.html')).toEqual(['WI-20300101-OLD']);
    expect(names('예약'.normalize('NFD'))).toEqual(['WI-20300101-OLD']);
    const path = '/Users/x/repo/worktree/WI-20300101-OLD/docs/wireframe/cron.html';
    expect(names(path)).toEqual(['WI-20300101-OLD']);
    const found = placeOfPath(path, places)!;
    expect(documentOfPath(found.path, [{ id: 'd', title: '', group: 'wireframe' as const, fileName: 'cron.html', relativeDirectory: 'docs/wireframe' }])?.id).toBe('d');
  });

  it('matches the same folder and file name only', () => {
    const source = { id: 'a', title: '', group: 'wireframe' as const, fileName: 'x.html', relativeDirectory: 'docs/a' };
    expect(counterpartOf(source, [{ ...source, id: 'b', relativeDirectory: 'docs/b' }])).toBeNull();
    expect(counterpartOf(source, [{ ...source, id: 'c' }])?.id).toBe('c');
  });

  it('does not match every folder on the `worktree/` they all start with', () => {
    const nested = [place('worktree/WI-20300101-CRON')];
    expect(groupPlaces(nested, new Map(), 'worktree').checking).toEqual([]);
    expect(groupPlaces(nested, new Map(), 'cron').checking).toHaveLength(1);
  });

  it('leaves the date prefix of a work item out of the short name', () => {
    expect(shortPlaceName('WI-20300101-CRON')).toBe('CRON');
    expect(shortPlaceName('nested/quiet')).toBe('quiet');
  });
});

describe('what is checked again', () => {
  const ok = changed('a.html');
  const check = { stamp: 's', at: 1_000_000 };

  it('asks again without a good result, with a moved or missing stamp, after ten minutes, or when the clock went back', () => {
    expect(needsCheck(ok, check, 's', check.at)).toBe(false);
    expect(needsCheck(ok, check, 's', check.at + CHECK_TTL_MS - 1)).toBe(false);
    expect(needsCheck(ok, check, 's', check.at + CHECK_TTL_MS)).toBe(true);
    expect(needsCheck(ok, check, 's', check.at - 1)).toBe(true);
    expect(needsCheck(ok, check, 't', check.at)).toBe(true);
    expect(needsCheck(ok, check, undefined, check.at)).toBe(true);
    expect(needsCheck(ok, { stamp: undefined, at: check.at }, undefined, check.at)).toBe(true);
    expect(needsCheck(undefined, check, 's', check.at)).toBe(true);
    expect(needsCheck({ status: 'unknown', documents: [], sharedChanged: null }, check, 's', check.at)).toBe(true);
  });

  it('dates a folder by the later of the listing and its check', () => {
    expect(placeTime(place('a', 9), { ...ok, updatedAt: 5 })).toBe(9);
    expect(placeTime(place('a', 5), { ...ok, updatedAt: 9 })).toBe(9);
    expect(placeTime(place('a', 5), ok)).toBe(5);
  });
});
