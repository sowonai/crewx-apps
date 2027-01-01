// Work folders ("places"): the shapes of the listDocuments worktree answers, their order and search, and the screen's words.
// Nothing here calls the Host or touches the DOM. An answer that does not carry what was asked is null, never a partial guess.

import type { HtmlViewerDocument } from './html-viewer-list';

/** The Host takes at most this many places in one `changesOf`. */
export const CHANGES_BATCH = 8;

export interface PlaceSummary {
  /** The folder's path from the workspace: the value the App's actions take, and what search matches. */
  readonly name: string;
  readonly branch: string | null;
  /** Epoch milliseconds. */
  readonly updatedAt: number;
  /** Moves when something cheap to see changed in the folder. Absent when not asked or not worked out. */
  readonly stamp?: string;
}

export interface PlaceChangedDocument {
  readonly id: string;
  readonly fileName: string;
  readonly title: string;
  readonly directory: string;
  /** Null when the check could not tell. */
  readonly originalNewer: boolean | null;
}

export interface PlaceChanges {
  readonly status: 'ok' | 'unknown';
  readonly documents: readonly PlaceChangedDocument[];
  readonly sharedChanged: boolean | null;
  /** Epoch milliseconds, newer than the listing's when the check saw a later edit. Absent from a server that does not send it. */
  readonly updatedAt?: number;
}

export interface PlaceDocument extends HtmlViewerDocument {
  /** The path inside the folder, which `openWorkDocument` takes. */
  readonly path: string;
  /** Null when the check could not tell. */
  readonly changed: boolean | null;
  /** The original changed this file after the folder started, whether or not the folder did. Null when unknown. */
  readonly originalNewer: boolean | null;
}

export interface PlaceCatalog {
  readonly name: string;
  /** `pending` is a list asked without the change check. */
  readonly status: 'ok' | 'unknown' | 'pending';
  readonly sharedChanged: boolean | null;
  readonly documents: readonly PlaceDocument[];
}

export type PlaceResolution =
  | { readonly gone: false; readonly place: string; readonly catalog: PlaceCatalog | null }
  | { readonly gone: true; readonly originalPath: string };

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const flag = (value: unknown): boolean | null => (typeof value === 'boolean' ? value : null);
const answerOf = (value: unknown): Json => (isRecord(value) && isRecord(value.result) ? value.result : {});

/** The folders of a `listWorkFolders` answer, or null when it is not such an answer. */
export function placesFromResult(value: unknown): PlaceSummary[] | null {
  const answer = answerOf(value);
  if (!Array.isArray(answer.folders)) return null;
  return answer.folders.flatMap((place): PlaceSummary[] => (isRecord(place) && typeof place.place === 'string' && place.place !== ''
    ? [{
      name: place.place,
      branch: typeof place.branch === 'string' ? place.branch : null,
      updatedAt: typeof place.updatedAt === 'number' && Number.isFinite(place.updatedAt) ? place.updatedAt : 0,
      ...(typeof place.stamp === 'string' && place.stamp !== '' ? { stamp: place.stamp } : {}),
    }]
    : []));
}

/** The changes of exactly the folders asked. A folder the answer leaves out reads as unknown, never as "nothing changed". */
export function changesFromResult(value: unknown, asked: readonly string[]): Map<string, PlaceChanges> {
  const answer = answerOf(value);
  const answered = new Map<string, PlaceChanges>();
  for (const place of Array.isArray(answer.folders) ? answer.folders : []) {
    if (!isRecord(place) || typeof place.place !== 'string' || !Array.isArray(place.documents)) continue;
    const documents = place.documents.flatMap((document): PlaceChangedDocument[] => (
      isRecord(document) && typeof document.id === 'string'
        ? [{
          id: document.id,
          fileName: typeof document.name === 'string' ? document.name : '',
          title: typeof document.title === 'string' ? document.title : '',
          directory: typeof document.location === 'string' ? document.location : '',
          originalNewer: flag(document.originalNewer),
        }]
        : []));
    answered.set(place.place, {
      status: place.status === 'ok' ? 'ok' : 'unknown', documents, sharedChanged: flag(place.sharedChanged),
      ...(typeof place.updatedAt === 'number' && Number.isFinite(place.updatedAt) ? { updatedAt: place.updatedAt } : {}),
    });
  }
  return new Map(asked.map((name) => [name, answered.get(name) ?? unknownChanges()]));
}

/** How long a result stands for what the stamp cannot see: deeper css and js, and uncommitted edits in the original. */
export const CHECK_TTL_MS = 10 * 60_000;

/** What a result was checked against: the folder's stamp and the time, both as of the request. */
export interface PlaceCheck {
  readonly stamp: string | undefined;
  readonly at: number;
}

/** Whether a folder has to be checked again. A clock that went backwards counts as too old. */
export function needsCheck(changes: PlaceChanges | undefined, check: PlaceCheck | undefined, stamp: string | undefined, now: number): boolean {
  if (!changes || !check || changes.status !== 'ok' || stamp === undefined || check.stamp !== stamp) return true;
  const age = now - check.at;
  return age < 0 || age >= CHECK_TTL_MS;
}

/** The picker's result of a folder, taken from its own document list. `updatedAt` is not in that answer: the last one stays. */
export function changesOfCatalog(catalog: PlaceCatalog, before: PlaceChanges | undefined): PlaceChanges {
  const known = catalog.status === 'ok';
  return {
    status: known ? 'ok' : 'unknown',
    documents: known ? catalog.documents.filter((document) => document.changed === true).map((document) => ({
      id: document.id, fileName: document.fileName ?? '', title: document.title, directory: document.relativeDirectory ?? '',
      originalNewer: document.originalNewer,
    })) : [],
    sharedChanged: known ? catalog.sharedChanged : null,
    ...(before?.updatedAt === undefined ? {} : { updatedAt: before.updatedAt }),
  };
}

export function unknownChanges(): PlaceChanges {
  return { status: 'unknown', documents: [], sharedChanged: null };
}

/** The documents of one folder, only when the answer names the folder that was asked. */
export function placeCatalogFromResult(value: unknown, asked: string): PlaceCatalog | null {
  const answer = answerOf(value);
  if (answer.place !== asked || !Array.isArray(answer.documents)) return null;
  const documents = answer.documents.flatMap((document): PlaceDocument[] => {
    if (!isRecord(document) || typeof document.id !== 'string' || typeof document.title !== 'string'
      || typeof document.relativeName !== 'string' || (document.group !== 'architecture' && document.group !== 'wireframe')) return [];
    return [{
      id: document.id, title: document.title, group: document.group, path: document.relativeName,
      ...(typeof document.name === 'string' ? { fileName: document.name } : {}),
      ...(typeof document.location === 'string' ? { relativeDirectory: document.location } : {}),
      changed: flag(document.changed), originalNewer: flag(document.originalNewer),
    }];
  });
  const status = answer.status === 'ok' || answer.status === 'pending' ? answer.status : 'unknown';
  return { name: asked, status, sharedChanged: flag(answer.sharedChanged), documents };
}

/** The answer about one document id, only when it is about that id. */
export function resolutionFromResult(value: unknown, asked: string): PlaceResolution | null {
  const answer = answerOf(value);
  if (answer.documentId !== asked || typeof answer.gone !== 'boolean') return null;
  if (answer.gone) return typeof answer.originalRelativeName === 'string' ? { gone: true, originalPath: answer.originalRelativeName } : null;
  return typeof answer.place === 'string'
    ? { gone: false, place: answer.place, catalog: placeCatalogFromResult(value, answer.place) } : null;
}

/** The original document at a path, which is what a removed folder's document was a copy of. */
export function documentAtPath<T extends HtmlViewerDocument>(path: string, documents: readonly T[]): T | null {
  const wanted = path.normalize('NFC');
  const matches = documents.filter((document) => !!document.fileName
    && `${document.relativeDirectory ? `${document.relativeDirectory}/` : ''}${document.fileName}`.normalize('NFC') === wanted);
  return matches.length === 1 ? matches[0]! : null;
}

/** The same file at the other place: the same folder and file name. */
export function counterpartOf<T extends HtmlViewerDocument>(source: HtmlViewerDocument, documents: readonly T[]): T | null {
  const key = (document: HtmlViewerDocument): string => `${document.relativeDirectory ?? ''}/${document.fileName ?? ''}`.normalize('NFC');
  if (!source.fileName) return null;
  const matches = documents.filter((document) => key(document) === key(source));
  return matches.length === 1 ? matches[0]! : null;
}

const fold = (text: string): string => text.normalize('NFC').toLowerCase();
export const searchWords = (query: string): string[] => fold(query).split(/\s+/u).filter(Boolean);
const holds = (text: string, words: readonly string[]): boolean => {
  const folded = fold(text);
  return words.every((word) => folded.includes(word));
};

/** A pasted path into a work folder: the place whose name is a run of its segments (the longest one), and the path itself. */
export function placeOfPath(query: string, places: readonly PlaceSummary[]): { place: PlaceSummary; path: string } | null {
  const path = fold(query.trim()).replace(/\\/gu, '/');
  if (!path.includes('/')) return null;
  const framed = `/${path.replace(/^\/+|\/+$/gu, '')}/`;
  const found = places.filter((place) => framed.includes(`/${fold(place.name)}/`))
    .sort((left, right) => right.name.length - left.name.length)[0];
  return found ? { place: found, path } : null;
}

/** The document a pasted path names, among the documents of its place. */
export function documentOfPath<T extends HtmlViewerDocument>(path: string, documents: readonly T[]): T | null {
  const framed = `/${path}`;
  return documents.find((document) => !!document.fileName
    && framed.endsWith(fold(`/${document.relativeDirectory ? `${document.relativeDirectory}/` : ''}${document.fileName}`))) ?? null;
}

export interface PlaceRow {
  readonly place: PlaceSummary;
  /** Null while the check has not answered. */
  readonly changes: PlaceChanges | null;
  /** The changed documents the search words matched, when they did not match the task name. */
  readonly hits: readonly PlaceChangedDocument[];
}

export interface PlaceGroups {
  /** Changed documents or shared files, and the places that could not be checked: newest first. */
  readonly changed: PlaceRow[];
  readonly checking: PlaceRow[];
  /** Checked, and nothing changed. */
  readonly quiet: PlaceRow[];
}

/** When the folder was last edited: the later of what the listing and its change check saw. */
export function placeTime(place: PlaceSummary, changes: PlaceChanges | null | undefined): number {
  return Math.max(place.updatedAt, changes?.updatedAt ?? 0);
}

/** Matches the task name, then the changed documents' names and titles. */
export function groupPlaces(
  places: readonly PlaceSummary[], changes: ReadonlyMap<string, PlaceChanges>, query: string,
): PlaceGroups {
  const path = placeOfPath(query, places);
  const words = path ? [] : searchWords(query);
  const groups: PlaceGroups = { changed: [], checking: [], quiet: [] };
  const newest = (place: PlaceSummary): number => placeTime(place, changes.get(place.name));
  for (const place of [...places].sort((left, right) => newest(right) - newest(left) || left.name.localeCompare(right.name))) {
    if (path && place.name !== path.place.name) continue;
    const found = changes.get(place.name) ?? null;
    let hits: readonly PlaceChangedDocument[] = [];
    const task = place.name.replace(/^worktree\//u, '');
    if (words.length && !holds(task, words)) {
      hits = (found?.documents ?? []).filter((document) => holds(`${task} ${document.directory}/${document.fileName} ${document.title}`, words));
      if (!hits.length) continue;
    }
    const row: PlaceRow = { place, changes: found, hits };
    if (!found) groups.checking.push(row);
    else if (found.status !== 'ok' || found.documents.length > 0 || found.sharedChanged !== false) groups.changed.push(row);
    else groups.quiet.push(row);
  }
  return groups;
}

export type PlaceLocale = 'en' | 'ko';

const COPY = {
  en: {
    original: 'Original', originalHelp: 'Merged documents', picker: 'Choose a work folder',
    search: 'Find by task, document or path', help: 'AI makes one folder for each task. Documents not yet merged are here.',
    changedGroup: 'Tasks with changed documents', checkingGroup: 'Checking', quietGroup: 'Tasks without changed documents',
    checking: 'Checking…', unknown: 'Could not check', sharedChanged: 'Shared styles changed', originalNewer: 'Original is newer',
    documentCount: '{n} documents', documentHits: '{m} of {n} documents', justNow: 'just now', hoursAgo: '{n}h ago', daysAgo: '{n}d ago',
    noPlaces: 'No matching work folder', noPlacesHelp: 'Search by task name or document name.',
    ownGroup: 'Documents changed in this task', restGroup: 'Unchanged documents', folderGroup: 'Documents in this folder',
    noneChanged: 'No documents were changed in this task.', changesUnknown: 'Could not check which documents changed.',
    fromPath: 'This document is in a work folder.', openIn: 'Open in {name}', alsoIn: 'Also in {n} work folders',
    notInOriginal: 'Not in the original', notInFolder: 'Not in this work folder',
    checkFailed: 'Could not check the work folders. Try again.', notFound: 'That work folder is not there.',
    cleaned: 'The work folder was cleaned up. Showing the same document from the original.',
    cleanedNoOriginal: 'The work folder was cleaned up. The original does not have this document.',
    fileChanged: 'The file has changed', refreshNow: 'Refresh',
    viewingOriginal: 'Viewing: original · choose a work folder', seeOriginal: 'See the same document in the original',
    viewingFolder: 'Viewing: {name} · choose another work folder', seeFolder: 'See the same document in {name}', barGroup: 'Where you are viewing',
    retry: 'Retry',
    noMatch: 'No document in this folder matches.',
    documentGone: 'That document is no longer in the work folder. It may have been deleted or renamed.',
    folderGone: 'The work folder was cleaned up.',
    lostNotes: 'Sticky notes on its documents that can no longer be opened: {n}.',
    denied: 'Work folders need permission to run this App’s program on the PC. On a phone or a remote screen, consent is needed too. Original documents open as usual.',
    noGit: 'git was not found on this PC, so work folders cannot be shown. Original documents open as usual.',
    notSendable: 'Notes on a work folder document cannot be added to the chat now. They are kept.',
  },
  ko: {
    original: '원본', originalHelp: '반영이 끝난 문서', picker: '작업 폴더 고르기',
    search: '작업 이름·문서·경로로 찾기', help: 'AI가 일을 맡을 때마다 따로 만드는 폴더예요. 반영하기 전 문서가 여기 있어요.',
    changedGroup: '문서를 고친 작업', checkingGroup: '확인 중', quietGroup: '문서를 고치지 않은 작업',
    checking: '확인 중…', unknown: '확인 못 함', sharedChanged: '공용 스타일이 바뀜', originalNewer: '원본이 더 최신',
    documentCount: '문서 {n}개', documentHits: '문서 {n}개 중 {m}개', justNow: '방금', hoursAgo: '{n}시간 전', daysAgo: '{n}일 전',
    noPlaces: '맞는 작업 폴더가 없어요', noPlacesHelp: '작업 이름이나 문서 이름으로 찾아보세요.',
    ownGroup: '이 작업에서 고친 문서', restGroup: '고치지 않은 문서', folderGroup: '이 폴더의 문서',
    noneChanged: '이 작업에서 고친 문서가 없어요.', changesUnknown: '고친 문서를 확인 못 함',
    fromPath: '작업 폴더에 있는 문서예요.', openIn: '{name}에서 열기', alsoIn: '작업 폴더 {n}개에도 있어요',
    notInOriginal: '원본에는 없어요', notInFolder: '이 작업 폴더에는 없어요',
    checkFailed: '작업 폴더를 확인하지 못했어요. 다시 시도해 주세요.', notFound: '그 작업 폴더가 없어요.',
    cleaned: '작업 폴더가 정리됐어요. 원본의 같은 문서를 보여줘요.',
    cleanedNoOriginal: '작업 폴더가 정리됐어요. 원본에는 이 문서가 없어요.',
    fileChanged: '파일이 바뀌었어요', refreshNow: '새로고침',
    viewingOriginal: '보는 곳: 원본 · 작업 폴더 고르기', seeOriginal: '원본에서 같은 문서 보기',
    viewingFolder: '보는 곳: {name} · 다른 작업 폴더 고르기', seeFolder: '{name}에서 같은 문서 보기', barGroup: '보는 곳',
    retry: '다시 시도',
    noMatch: '이 폴더에 맞는 문서가 없어요.',
    documentGone: '그 문서가 작업 폴더에 더 없어요. 지워졌거나 이름이 바뀌었을 수 있어요.',
    folderGone: '작업 폴더가 정리됐어요.',
    lostNotes: '그 폴더 문서에 붙인 포스트잇 {n}개는 더 열 수 없어요.',
    denied: '작업 폴더를 보려면 이 PC에서 앱 프로그램 실행을 허용해야 해요. 휴대폰이나 원격 화면에서는 동의도 필요해요. 원본 문서는 그대로 볼 수 있어요.',
    noGit: '이 PC에서 git을 찾지 못해 작업 폴더를 볼 수 없어요. 원본 문서는 그대로 볼 수 있어요.',
    notSendable: '작업 폴더 문서의 포스트잇은 지금 대화에 가져올 수 없어요. 그대로 남아 있어요.',
  },
} as const;

export type PlaceCopyKey = keyof typeof COPY.en;

export function placeText(locale: PlaceLocale, key: PlaceCopyKey, values: Record<string, string | number> = {}): string {
  return Object.entries(values).reduce<string>((text, [name, value]) => text.split(`{${name}}`).join(String(value)), COPY[locale][key]);
}

/** The last part of a place name, which is what the person calls the task; a date prefix of a work item is left out. */
export function shortPlaceName(name: string): string {
  const last = name.split('/').pop() ?? name;
  return last.replace(/^WI-(?:CTO-)?\d{8}-/u, '') || last;
}

export function placeAge(locale: PlaceLocale, updatedAt: number, now: number): string {
  if (!updatedAt) return '';
  const hours = Math.floor(Math.max(0, now - updatedAt) / 3_600_000);
  if (hours < 1) return placeText(locale, 'justNow');
  return hours < 24 ? placeText(locale, 'hoursAgo', { n: hours }) : placeText(locale, 'daysAgo', { n: Math.floor(hours / 24) });
}
