import { App } from '@modelcontextprotocol/ext-apps';
import { EmptyResultSchema, ResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { annotationHostMessage, annotationSupport, captureRequiresActivation, notifyAnnotationDirty, createAnnotationHost, AnnotationHostError, APPEND_PNG_LIMIT } from './annotation-host';
import { annotationStatus, type CaptureMetadata } from './annotation-model';
import type { AnnotationExportError } from './annotation-export';
import { createDocumentBridge, measurementFromSample, type DocumentBridge } from './doc-position';
import type { LocateResult } from './annotation-ui';
import type { Point, Rect } from './annotation-geometry';
import { COMPOSE_TIMEOUT_MS, createAnnotationSessionController, type AnnotationComposeResult, type AnnotationComposition,
  type AnnotationFrameLease, type AnnotationSessionIdentity, type AnnotationTransfer } from './annotation-session';
import { CAPTURE_FEEDBACK_TOOL, ViewCallRefusal, captureFeedbackInput, captureRefusal, exportRefusal, failureResult, feedbackResult,
  type CaptureFeedbackInput } from './view-call-result';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  applyHostContext,
  callLocalAction,
  findActionToolName,
  hasAppScope,
  interpolate,
  isRecord,
  readProjection,
  scopeFromToolInput,
  type AppProjection,
  type AppScope,
  type JsonObject,
  type Locale,
} from './app-shared';
import {
  assetMime,
  buildDocumentView,
  collectAssetReferences,
  collectMediaCandidates,
  dataUrlOf,
  decodeBase64,
  type DocumentMedia,
  MAX_ASSET_BYTES,
  MAX_DOCUMENT_BYTES,
  type LoadedAsset,
  readWholeWithProof,
  ReadFailure,
  type ChunkAnswer,
  type DocumentView,
} from './document-client';
import { AssetCache } from './asset-cache';
import {
  OPEN_FILE_TOOL, folderOfPath, missingReason, needsNoPlaces, openFile, openFileInput, openFileResult, reasonOfCode, reasonOfListCode,
  type OpenFileOutcome, type OpenFileReason, type OpenFileScreen,
} from './open-file';
import { createMediaScreen, type MediaRecord, type SignedMedia, MEDIA_ROOTS } from './media-screen';
import { joinWorkspacePath, type MediaContext } from './media-references';
import {
  beginView,
  commitView,
  parseReadProof,
  readMetaFor,
  releaseView,
  READ_PROOF_META,
  ViewBindingError,
  type BoundView,
  type ReadProof,
  type ViewAttempt,
} from './view-binding';
import {
  searchHtmlViewerDocuments,
  withListScrollPreserved,
  type HtmlViewerDocument,
  type HtmlViewerTextPart,
} from './html-viewer-list';
import {
  CHANGES_BATCH,
  changesFromResult,
  counterpartOf,
  documentAtPath,
  documentOfPath,
  changesOfCatalog,
  groupPlaces,
  needsCheck,
  placeAge,
  placeCatalogFromResult,
  placeOfPath,
  placeText,
  placesFromResult,
  resolutionFromResult,
  searchWords,
  placeTime,
  shortPlaceName,
  unknownChanges,
  type PlaceCatalog,
  type PlaceCheck,
  type PlaceChanges,
  type PlaceCopyKey,
  type PlaceResolution,
  type PlaceRow,
  type PlaceSummary,
} from './places';
import {
  classifyDocumentNavigation,
  DocumentLinkHistory,
  HTML_VIEWER_NAVIGATION_NAMESPACE,
  HTML_VIEWER_NAVIGATION_VERSION,
  isDocumentLinkMessage,
  shouldFollowDocumentLinks,
} from './document-navigation';
import { buildFeedbackSummary } from './mark-summary';
import { closedPayload, createFeedbackSummaryPublisher, summaryPayload, type FeedbackContextPayload } from './feedback-summary-publisher';

// These stable action ids are intercepted by the permissioned Host for document listing and reads.
const ACTION_IDS = ['select', 'selectUnnamed', 'clear', 'listDocuments', 'readDocument', 'readAsset', 'readAssets', 'setOpenNotes'] as const;
// What the Host answers when this App may not run its program on this PC. Only this exact code lets a confirmed discard go on.
const PC_RUN_REFUSED_CODE = 'CAPABILITY_DENIED';
// How a Host refuses to run the App's program: permission not given, a phone, or a remote screen without consent.
const DENIED_CODES = new Set(['CAPABILITY_DENIED', 'APP_PERMISSION_DENIED', 'APP_PERMISSION_HOST_REQUIRED', 'PLACE_DENIED']);
// A candidate that does not load in this time is refused. The bridge's own ready window bounds the wait after its attach.
const CANDIDATE_LOAD_MS = 15_000;
const CANDIDATE_POLL_MS = 50;
// Read-only content actions can be briefly busy while the Host finishes another action. Each read gets its own bounded retry window.
const READ_RETRY_WINDOW_MS = 20_000;
const READ_RETRY_INITIAL_MS = 250;
const READ_RETRY_MAX_MS = 2_000;
const ASSET_BATCH_CONTENT_LIMIT = 1024 * 1024;
const ASSET_BATCH_ITEMS_LIMIT = 32;
const TRANSIENT_READ_FAILURES = new Set(['CONTENT_BUSY', 'ACTION_PENDING', 'ACTION_IN_FLIGHT', 'PENDING', 'READ_TIMEOUT']);

type SelectionIntent =
  | { kind: 'selection' }
  | { kind: 'link'; fragment: string }
  // The same file at another place: the reading position is restored, and the notes of the document left are set aside.
  | { kind: 'switch'; scroll: { x: number; y: number } | null; notice: string | null }
  | { kind: 'history'; fragment: string; index: number };
type PendingSelection = { request: number; documentId: string | null; documentName: string | null; revision: number; intent: SelectionIntent };
type AssetBatchItemInput = { reference: string; offset: number; version?: string; knownVersion?: string };
type AssetBatchItemResult = {
  reference: string;
  status: 'chunk' | 'unchanged' | 'error';
  version?: string;
  size?: number;
  offset?: number;
  end?: number;
  done?: boolean;
  errorCode?: string;
};
type AssetBatchAnswer = {
  documentVersion: string;
  items: AssetBatchItemResult[];
  pending: AssetBatchItemInput[];
  bodies: Map<string, Uint8Array>;
};

/**
 * Waits for `start` to call `done`, or for the signal to abort, whichever comes first, and resolves with what `done` was given
 * (false on abort). `start` returns its cleanup, which runs once on either end, so no timer or listener outlives the wait, even when
 * `start` settles it synchronously.
 */
function waitUntil(signal: AbortSignal, start: (done: (ok: boolean) => void) => () => void): Promise<boolean> {
  return new Promise<boolean>(resolve => {
    let settled = false;
    let cleanup: (() => void) | null = null;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      cleanup?.();
      resolve(ok);
    };
    const onAbort = (): void => finish(false);
    if (signal.aborted) { finish(false); return; }
    signal.addEventListener('abort', onAbort, { once: true });
    cleanup = start(finish);
    if (settled) cleanup();
  });
}

/** A capture cannot start from the current document position. The key names the reason in the locale table. */
class PlacementRefusal extends Error {
  constructor(readonly key: 'captureNoPosition' | 'captureStalePlace') { super(key); }
}

const translations: Record<Locale, {
  select: string;
  empty: string;
  browse: string;
  documents: string;
  noDocumentsHelp: string;
  clear: string;
  collapse: string;
  refresh: string;
  refreshList: string;
  refreshFailed: string;
  retry: string;
  documentMode: string;
  feedbackMode: string;
  feedbackUnavailable: string;
  architecture: string;
  wireframe: string;
  loading: string;
  failed: string;
  listFailed: string;
  documentPermissionDenied: string;
  documentHostRequired: string;
  search: string;
  clearSearch: string;
  noDocuments: string;
  noResults: string;
  trySearch: string;
  notesHandoffFailed: string;
  transferUnconfirmed: string;
  transferTooLarge: string;
  transferCheckFirst: string;
  discardUnsupported: string;
  discardPending: string;
  changeCancelled: string;
  changeUnconfirmed: string;
  captureUnconfirmed: string;
  retryTransfer: string;
  transferPending: string;
  selectionChanged: string;
  drawingChangedWhileOpening: string;
  scopeChangedTransfer: string;
  scopeChanged: string;
  acceptSelection: string;
  findFile: string;
  collapseBar: string;
  expandBar: string;
  stickyNotesCount: string;
  stickyNoteOne: string;
  stickyNote: string;
  more: string;
  opinions: string;
  addToChat: string;
  adding: string;
  hideMarks: string;
  showMarks: string;
  finderKeys: string;
  hideOpinions: string;
  showOpinions: string;
  appendUnavailable: string;
  captureUnavailable: string;
  lockUnavailable: string;
  drawHelp: string;
  captureNoPosition: string;
  captureStalePlace: string;
  reloadedKeepOpinions: string;
  captureAreaChanged: string;
  documentMissing: string;
  documentLost: string;
  selectionRefused: string;
  clearRefused: string;
  documentChanged: string;
  documentTooLarge: string;
  documentNotText: string;
  configInvalid: string;
  assetsUnavailable: string;
  rootsNeedAttention: string;
  bindingUnavailable: string;
  viewNotBound: string;
  viewBindFailed: string;
  candidateFailed: string;
  documentReloaded: string;
  back: string;
  forward: string;
  unlistedLink: string;
  iframesHidden: string;
  closeNotice: string;
  linkFailed: string;
  linkStale: string;
  linkEarlier: string;
  linkEarlierRead: string;
  'link-not-found': string;
  'link-outside-folders': string;
  'link-work-folder-gone': string;
  'link-permission': string;
  'link-too-large': string;
  'link-unreadable': string;
  'link-list-failed': string;
  linkUnknown: string;
  externalLink: string;
  copyLink: string;
  linkCopied: string;
  placeDenied: string;
  placeNoGit: string;
  placeCheckFailed: string;
  placeNotFound: string;
}> = {
  en: {
    select: 'Select a document',
    empty: 'Browse the workspace documents to start reading.',
    browse: 'Browse documents',
    documents: 'Documents',
    noDocumentsHelp: 'Approved workspace documents will appear here.',
    clear: 'Clear selection',
    collapse: 'Close documents',
    refresh: 'Refresh document',
    refreshList: 'Refresh list',
    refreshFailed: 'The document could not be refreshed. Your previous view is still here.',
    retry: 'Retry',
    documentMode: 'View document',
    feedbackMode: 'Sticky note feedback',
    feedbackUnavailable: 'Open a document to add sticky-note feedback.',
    architecture: 'Architecture',
    wireframe: 'Wireframe',
    loading: 'Loading…',
    failed: 'The document could not be opened.',
    listFailed: 'The document list could not be loaded.',
    documentPermissionDenied: 'HTML document access is disabled. Enable it in CrewX Host App permissions, then refresh the list.',
    documentHostRequired: 'HTML documents can only be read in an authenticated CrewX Host. Open this App there to continue.',
    search: 'Search by filename or title',
    clearSearch: 'Clear search',
    closeNotice: 'Close notice',
    noDocuments: 'No documents',
    noResults: 'No search results',
    trySearch: 'Try another filename or title.',
    notesHandoffFailed: 'Could not make the finished notes available to the agent. The notes are still on screen.',
    transferUnconfirmed: 'Could not confirm the transfer. Your sticky notes are kept.',
    transferTooLarge: 'The combined PNG for the chat is over 10 MiB. Your original work is kept.',
    transferCheckFirst: 'Check the result of the previous transfer first. Your work is kept.',
    discardUnsupported: 'This environment cannot confirm discarding sticky notes. Your work is kept.',
    discardPending: 'Could not confirm whether the discard finished. Your work is kept while waiting for the result.',
    changeCancelled: 'The document change was cancelled. Your work is kept.',
    changeUnconfirmed: 'Could not confirm the document change. Your work is kept.',
    captureUnconfirmed: 'Could not confirm the document capture. Please press the button again.',
    retryTransfer: 'Check transfer result again',
    transferPending: 'Please check whether the previous transfer finished. You can check again with the same request.',
    selectionChanged: 'The document selection changed. Your sticky notes are being kept. Confirm, then open the new document.',
    drawingChangedWhileOpening: 'Your sticky notes changed while the document was opening. Your work is kept. Please check again.',
    scopeChangedTransfer: 'The work scope changed, so the transfer was stopped. Your original sticky notes are kept.',
    scopeChanged: 'The work scope changed. Your original sticky notes are kept and the request to the previous chat is stopped.',
    acceptSelection: 'Confirm discard and open new document',
    findFile: 'Find file',
    collapseBar: 'Collapse toolbar',
    expandBar: 'Expand toolbar',
    stickyNotesCount: '{n} sticky notes',
    stickyNoteOne: '1 sticky note',
    stickyNote: 'Sticky note',
    more: 'More',
    opinions: 'Opinions',
    addToChat: 'Add to chat',
    adding: 'Adding…',
    hideMarks: 'Hide marks',
    showMarks: 'Show marks',
    finderKeys: '↑↓ move · Enter open · Esc close',
    hideOpinions: 'Hide opinions',
    showOpinions: 'Show opinions',
    appendUnavailable: 'Your sticky notes cannot be added to the chat now. They are kept.',
    captureUnavailable: 'This environment cannot capture the screen, so Add to chat is unavailable. Your sticky notes are kept.',
    lockUnavailable: 'The document area could not be locked. Try again once the document is visible.',
    drawHelp: 'Draw directly over the document. Nothing is captured until you press Add to chat.',
    captureNoPosition: 'The document position is not measured yet, so feedback cannot be added. Reading and the list still work.',
    captureStalePlace: 'The document moved while the capture was prepared. Press Add to chat again.',
    reloadedKeepOpinions: 'The document reloaded. Your opinions stay in the list; choose their places again before they show on the page.',
    captureAreaChanged: 'The current window cannot fit all your sticky notes. Restore the window size, then press Add to chat again.',
    documentMissing: 'This document is no longer in the approved list. Choose another document.',
    documentLost: 'This document can no longer be found. Its work folder may have been cleaned up, or the file deleted.',
    selectionRefused: 'The document selection was rejected.',
    clearRefused: 'The document selection could not be cleared.',
    documentChanged: 'The document changed while it was being read. Refresh to read it again.',
    documentTooLarge: 'This document is larger than 5 MiB, so it cannot be shown.',
    documentNotText: 'This file is not UTF-8 text, so it cannot be shown.',
    configInvalid: 'The document roots file needs a fix: apps/html-viewer/document-roots.json.',
    assetsUnavailable: '{{count}} linked file(s) could not be read, so the view may differ from the file.',
    rootsNeedAttention: 'Some document folders are not listed: {{roots}}.',
    bindingUnavailable: 'CrewX must be updated to add this document’s view and opinions to the chat. Your opinions are kept.',
    viewNotBound: 'The document view is not connected to the chat yet. Your sticky notes are kept. Press Retry to connect it again.',
    viewBindFailed: 'The document could not be connected to this chat view. Your sticky notes are kept. Press Retry.',
    candidateFailed: 'The document did not finish loading in the viewer. Your sticky notes are kept. Press Retry.',
    documentReloaded: 'The document reloaded on its own. Your sticky notes are kept. Press Retry to connect it again.',
    back: 'Back',
    forward: 'Forward',
    unlistedLink: 'This document is not in the list: {{name}}',
    iframesHidden: 'Other screens embedded in this document ({{count}}) are not shown here. Open each file on its own.',
    linkFailed: '{{name}} was not opened. {{why}}',
    linkStale: '{{name}} could not be read again. {{why}}',
    linkEarlier: 'Below is the earlier document.',
    linkEarlierRead: 'Below is what was read before.',
    'link-not-found': 'There is no document at that path.',
    'link-outside-folders': 'It is outside the folders this viewer reads.',
    'link-work-folder-gone': 'The work folder was cleaned up.',
    'link-permission': 'There is no permission to read it.',
    'link-too-large': 'It is larger than 5 MB.',
    'link-unreadable': 'The file could not be read.',
    'link-list-failed': 'The document list could not be checked.',
    linkUnknown: 'It cannot be opened right now.',
    externalLink: 'External link: {{url}}',
    copyLink: 'Copy link',
    linkCopied: 'Link copied: {{url}}',
    placeDenied: placeText('en', 'denied'),
    placeNoGit: placeText('en', 'noGit'),
    placeCheckFailed: placeText('en', 'checkFailed'),
    placeNotFound: placeText('en', 'notFound'),
  },
  ko: {
    select: '문서를 선택하세요',
    empty: '워크스페이스 문서를 찾아 바로 읽어보세요.',
    browse: '문서 찾아보기',
    documents: '문서',
    noDocumentsHelp: '열람 가능한 워크스페이스 문서가 여기에 표시됩니다.',
    clear: '선택 해제',
    collapse: '문서 목록 닫기',
    refresh: '문서 새로고침',
    refreshList: '목록 새로고침',
    refreshFailed: '문서를 새로고침하지 못했어요. 이전 화면을 유지하고 있어요.',
    retry: '다시 시도',
    documentMode: '문서 보기',
    feedbackMode: '포스트잇 피드백',
    feedbackUnavailable: '문서를 열면 포스트잇 피드백을 시작할 수 있어요.',
    architecture: 'Architecture',
    wireframe: 'Wireframe',
    loading: '불러오는 중…',
    failed: '문서를 열 수 없습니다.',
    listFailed: '문서 목록을 불러올 수 없습니다.',
    documentPermissionDenied: 'HTML 문서 접근 권한이 꺼져 있어요. CrewX Host의 App 권한 설정에서 허용한 뒤 목록을 새로고침하세요.',
    documentHostRequired: 'HTML 문서는 인증된 CrewX Host에서만 열 수 있어요. Host에서 이 앱을 열어 주세요.',
    search: '파일명 또는 제목 검색',
    clearSearch: '검색어 지우기',
    closeNotice: '안내 닫기',
    noDocuments: '문서 없음',
    noResults: '검색 결과가 없어',
    trySearch: '다른 파일명이나 제목으로 찾아봐.',
    notesHandoffFailed: '완료한 포스트잇을 에이전트가 읽을 수 있게 넘기지 못했어요. 화면의 포스트잇은 유지됩니다.',
    transferUnconfirmed: '가져오기를 확인하지 못했어요. 포스트잇은 유지됩니다.',
    transferTooLarge: '대화에 가져올 합성 PNG가 10 MiB를 초과했어요. 원본 작성물은 그대로 유지됩니다.',
    transferCheckFirst: '이전 가져오기 결과를 먼저 확인해 주세요. 작성물은 유지됩니다.',
    discardUnsupported: '이 환경에는 포스트잇 폐기 확인 기능이 없어요. 작성물은 유지됩니다.',
    discardPending: '폐기 확인의 완료 여부를 확인하지 못했어요. 작성물을 유지하며 결과를 기다립니다.',
    changeCancelled: '문서 변경을 취소했어요. 작성물은 유지됩니다.',
    changeUnconfirmed: '문서 변경을 확인하지 못했어요. 작성물은 유지됩니다.',
    captureUnconfirmed: '문서 캡처를 확인하지 못했어요. 다시 눌러 주세요.',
    retryTransfer: '가져오기 결과 다시 확인',
    transferPending: '이전 가져오기 완료 여부를 확인해 주세요. 같은 요청으로 다시 확인할 수 있어요.',
    selectionChanged: '문서 선택이 바뀌었어요. 포스트잇을 유지하고 있습니다. 확인 후 새 문서를 열어 주세요.',
    drawingChangedWhileOpening: '열람 중 포스트잇이 바뀌었어요. 작성물을 유지합니다. 다시 확인해 주세요.',
    scopeChangedTransfer: '작업 범위가 바뀌어 가져오기를 중단했어요. 원본 포스트잇은 유지됩니다.',
    scopeChanged: '작업 범위가 바뀌었어요. 원본 포스트잇을 유지하며 이전 대화로의 요청을 중단합니다.',
    acceptSelection: '포스트잇 폐기 확인 후 새 문서 열기',
    findFile: '파일 찾기',
    collapseBar: '도구 막대 접기',
    expandBar: '도구 막대 펼치기',
    stickyNotesCount: '포스트잇 {n}개',
    stickyNoteOne: '포스트잇 1개',
    stickyNote: '포스트잇',
    more: '더보기',
    opinions: '의견 목록',
    addToChat: '대화에 추가',
    adding: '추가하는 중…',
    hideMarks: '표시 숨기기',
    showMarks: '표시 보이기',
    finderKeys: '↑↓ 이동 · Enter 열기 · Esc 닫기',
    hideOpinions: '의견 숨기기',
    showOpinions: '의견 보기',
    appendUnavailable: '지금은 대화에 가져올 수 없어요. 포스트잇은 그대로 남아 있어요.',
    captureUnavailable: '이 환경에서는 화면을 캡처할 수 없어 대화에 가져오기를 사용할 수 없어요. 포스트잇은 그대로 남아 있어요.',
    lockUnavailable: '문서 영역을 고정하지 못했어요. 문서가 보인 뒤 다시 눌러 주세요.',
    drawHelp: '문서 위에 바로 그립니다. 대화에 가져오기를 누르기 전에는 캡처하지 않아요.',
    captureNoPosition: '문서 위치를 아직 확인하지 못해 피드백을 추가할 수 없어요. 읽기와 목록은 계속 쓸 수 있어요.',
    captureStalePlace: '캡처를 준비하는 동안 문서 위치가 바뀌었어요. 대화에 가져오기를 다시 눌러 주세요.',
    reloadedKeepOpinions: '문서를 다시 불러왔어요. 의견은 목록에 남아 있고, 페이지에 다시 보이려면 위치를 다시 지정해야 해요.',
    captureAreaChanged: '현재 창에 포스트잇을 모두 담을 수 없어요. 창 크기를 되돌린 뒤 대화에 가져오기를 다시 눌러 주세요.',
    documentMissing: '이 문서는 더 이상 승인된 목록에 없어요. 다른 문서를 선택해 주세요.',
    documentLost: '이 문서를 더 찾을 수 없어요. 작업 폴더가 정리됐거나 문서가 지워졌을 수 있어요.',
    selectionRefused: '문서를 선택하지 못했어요.',
    clearRefused: '선택을 해제하지 못했어요.',
    documentChanged: '문서를 읽는 동안 내용이 바뀌었어요. 새로고침으로 다시 읽어 주세요.',
    documentTooLarge: '이 문서는 5 MiB보다 커서 표시할 수 없어요.',
    documentNotText: 'UTF-8 텍스트 파일이 아니라서 표시할 수 없어요.',
    configInvalid: '문서 목록 설정 파일을 확인해 주세요: apps/html-viewer/document-roots.json',
    assetsUnavailable: '연결된 파일 {{count}}개를 읽지 못해 원래 모습과 다를 수 있어요.',
    rootsNeedAttention: '일부 문서 폴더를 목록에 넣지 못했어요: {{roots}}.',
    bindingUnavailable: '이 문서의 화면과 의견을 대화에 가져오려면 CrewX 업데이트가 필요해요. 작성한 의견은 유지돼요.',
    viewNotBound: '문서 화면을 아직 대화와 연결하지 못했어요. 포스트잇은 유지돼요. 다시 시도를 눌러 주세요.',
    viewBindFailed: '문서를 이 대화 화면과 연결하지 못했어요. 포스트잇은 유지돼요. 다시 시도를 눌러 주세요.',
    candidateFailed: '문서를 화면에 띄우지 못했어요. 포스트잇은 유지돼요. 다시 시도를 눌러 주세요.',
    documentReloaded: '문서가 스스로 다시 열렸어요. 포스트잇은 유지돼요. 다시 시도를 눌러 다시 연결해 주세요.',
    back: '뒤로',
    forward: '앞으로',
    unlistedLink: '목록에 없는 문서라 열 수 없어요: {{name}}',
    iframesHidden: '이 문서에 끼워 넣은 다른 화면 {{count}}개는 여기서 보이지 않아요. 각 파일을 따로 열어 주세요.',
    linkFailed: '{{name}} 파일은 열지 않았어요. {{why}}',
    linkStale: '{{name}} 파일을 다시 읽지 못했어요. {{why}}',
    linkEarlier: '아래는 이전 문서예요.',
    linkEarlierRead: '아래는 전에 읽은 내용이에요.',
    'link-not-found': '그 경로에 문서가 없어요.',
    'link-outside-folders': '이 뷰어가 읽는 폴더 밖이에요.',
    'link-work-folder-gone': '작업 폴더가 정리됐어요.',
    'link-permission': '읽을 권한이 없어요.',
    'link-too-large': '5MB보다 커요.',
    'link-unreadable': '파일을 읽지 못했어요.',
    'link-list-failed': '문서 목록을 확인하지 못했어요.',
    linkUnknown: '지금은 열 수 없어요.',
    externalLink: '외부 링크: {{url}}',
    copyLink: '링크 복사',
    linkCopied: '링크를 복사했어요: {{url}}',
    placeDenied: placeText('ko', 'denied'),
    placeNoGit: placeText('ko', 'noGit'),
    placeCheckFailed: placeText('ko', 'checkFailed'),
    placeNotFound: placeText('ko', 'notFound'),
  },
};

// The Host permits one App action in flight. Start immediately when idle (so a click is dispatched synchronously), then queue
// later actions behind the same tail. A token keeps an earlier completion from releasing the queue while a later action waits.
let appCalls: Promise<unknown> = Promise.resolve();
let appCallsBusy = false;
let appCallSequence = 0;
function queuedAppCall<T>(run: () => Promise<T>): Promise<T> {
  const sequence = ++appCallSequence;
  const next = appCallsBusy ? appCalls.then(run, run) : (() => {
    appCallsBusy = true;
    try { return Promise.resolve(run()); }
    catch (cause) { return Promise.reject(cause); }
  })();
  appCallsBusy = true;
  const tracked = next.finally(() => { if (sequence === appCallSequence) appCallsBusy = false; });
  appCalls = tracked.catch(() => undefined);
  return tracked;
}

/** A change check as it was sent: what it was asked against, and its turn among all checks. */
type SentCheck = PlaceCheck & { readonly order: number };

// A folder entered this long after its stamp was read is checked before a document is chosen.
const STAMP_FRESH_MS = 60_000;
// How long a lifted finger or pen keeps the rows in place while its click has not come.
const TOUCH_CLICK_WAIT_MS = 500;
// How often a waiting folder check looks whether the person's own action has ended.
const PERSON_WAIT_MS = 50;

// Waits before each repeat of a failed note hand-over. Every agent action moves the instance revision, so a hand-over can lose
// to an agent's read. The first repeats are short so a finished note is readable again within two seconds.
const NOTES_RETRY_DELAYS_MS = [200, 800, 2_500];

// The bytes the first batch read, keyed by the workspace path each reference names from the document's folder.
function assetsByPath(assets: ReadonlyMap<string, { mime: string; bytes: Uint8Array } | null>, directory: string): Map<string, { mime: string; bytes: Uint8Array }> {
  const byPath = new Map<string, { mime: string; bytes: Uint8Array }>();
  for (const [reference, asset] of assets) {
    const path = asset === null ? null : joinWorkspacePath(directory, reference);
    if (asset !== null && path !== null) byPath.set(path, asset);
  }
  return byPath;
}

function isTransientReadFailure(cause: unknown): boolean {
  return cause instanceof ReadFailure && TRANSIENT_READ_FAILURES.has(cause.code);
}

function isRequestTimeout(cause: unknown): boolean {
  return isRecord(cause) && cause.code === -32001;
}

function waitForReadRetry(delayMs: number, isCurrent: () => boolean): Promise<boolean> {
  const startedAt = Date.now();
  return new Promise(resolve => {
    const check = (): void => {
      if (!isCurrent()) { resolve(false); return; }
      const remaining = delayMs - (Date.now() - startedAt);
      if (remaining <= 0) { resolve(true); return; }
      setTimeout(check, Math.min(remaining, CANDIDATE_POLL_MS));
    };
    check();
  });
}

function waitForReadAnswer<T>(answer: Promise<T>, timeoutMs: number, isCurrent: () => boolean): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  return new Promise<T>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let settled = false;
    const finish = (complete: () => void): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      complete();
    };
    const poll = (): void => {
      if (!isCurrent()) { finish(() => reject(new ReadFailure('SUPERSEDED'))); return; }
      const remaining = deadline - Date.now();
      if (remaining <= 0) { finish(() => reject(new ReadFailure('READ_TIMEOUT'))); return; }
      timer = setTimeout(poll, Math.min(remaining, CANDIDATE_POLL_MS));
    };
    timer = setTimeout(poll, Math.min(timeoutMs, CANDIDATE_POLL_MS));
    answer.then(
      value => finish(() => resolve(value)),
      cause => finish(() => reject(cause)),
    );
  });
}

async function retryRead<T>(read: () => Promise<T>, isCurrent: () => boolean): Promise<T> {
  const deadline = Date.now() + READ_RETRY_WINDOW_MS;
  let retry = 0;
  for (;;) {
    if (!isCurrent()) throw new ReadFailure('SUPERSEDED');
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new ReadFailure('READ_TIMEOUT');
    try {
      return await waitForReadAnswer(read(), remaining, isCurrent);
    } catch (cause) {
      if (!isCurrent()) throw new ReadFailure('SUPERSEDED');
      if (!isTransientReadFailure(cause) && !isRequestTimeout(cause)) throw cause;
      const timeLeft = deadline - Date.now();
      if (timeLeft <= 0) throw cause;
      const backoff = Math.min(READ_RETRY_INITIAL_MS * (2 ** retry), READ_RETRY_MAX_MS);
      retry += 1;
      const waitMs = Math.min(backoff, timeLeft);
      if (!await waitForReadRetry(waitMs, isCurrent)) throw new ReadFailure('SUPERSEDED');
      if (waitMs < backoff || Date.now() >= deadline) throw cause;
    }
  }
}

// The App's list answer. Its keys avoid the names the App refuses for results, so `name` and `location` carry the file
// name and the folder. A document that does not match the shape is left out, as before.
function listFromResult(value: unknown): { documents: HtmlViewerDocument[]; roots: Array<{ root: string; status: string }> } {
  const answer = isRecord(value) && isRecord(value.result) ? value.result : {};
  const roots = Array.isArray(answer.roots)
    ? answer.roots.flatMap((root) => (isRecord(root) && typeof root.root === 'string' && typeof root.status === 'string'
      ? [{ root: root.root, status: root.status }] : []))
    : [];
  if (!Array.isArray(answer.documents)) return { documents: [], roots };
  const documents = answer.documents.flatMap((candidate): HtmlViewerDocument[] => {
    if (!isRecord(candidate)
      || typeof candidate.id !== 'string'
      || typeof candidate.title !== 'string'
      || (candidate.group !== 'architecture' && candidate.group !== 'wireframe')) {
      return [];
    }
    return [{
      id: candidate.id, title: candidate.title, group: candidate.group,
      ...(typeof candidate.name === 'string' ? { fileName: candidate.name } : {}),
      ...(typeof candidate.location === 'string' ? { relativeDirectory: candidate.location } : {}),
    }];
  });
  return { documents, roots };
}

// The App's stable error code may be in the text body or the structured _meta envelope.
function errorCodeOf(result: CallToolResult): string {
  const meta = isRecord(result._meta) ? result._meta : {};
  const metaCode = meta.errorCode;
  if (typeof metaCode === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/u.test(metaCode)) return metaCode;
  const block = result.content?.find((candidate) => candidate.type === 'text');
  return block?.type === 'text' && /^[A-Z][A-Z0-9_]{0,63}$/u.test(block.text) ? block.text : 'FAILED';
}

function requireReadSuccess(result: CallToolResult): CallToolResult {
  if (result.isError === true) throw new ReadFailure(errorCodeOf(result));
  return result;
}

// Reads one chunk the App sent as content: a header with the version and the range, and a body that holds base64.
function chunkFromResult(result: CallToolResult): ChunkAnswer {
  requireReadSuccess(result);
  const meta = isRecord(result._meta) ? result._meta : {};
  const content = isRecord(meta['crewx/content']) ? meta['crewx/content'] : {};
  const out = isRecord(content.out) ? content.out : {};
  const answer = isRecord(result.structuredContent) ? result.structuredContent.result : undefined;
  if (typeof out.text !== 'string' || !isRecord(answer)) throw new ReadFailure('BAD_RESPONSE');
  let base64: unknown;
  try {
    base64 = (JSON.parse(out.text) as JsonObject).base64;
  } catch {
    throw new ReadFailure('BAD_RESPONSE');
  }
  const { version, size, offset, end, done } = answer;
  if (typeof base64 !== 'string' || typeof version !== 'string' || typeof done !== 'boolean'
    || !Number.isSafeInteger(size) || !Number.isSafeInteger(offset) || !Number.isSafeInteger(end)) {
    throw new ReadFailure('BAD_RESPONSE');
  }
  // The proof is the Host's answer to a bound read, and it is checked where the attempt is known. It is never read from elsewhere.
  return {
    version, size: size as number, offset: offset as number, end: end as number, done,
    bytes: decodeBase64(base64),
    ...(Object.hasOwn(meta, READ_PROOF_META) ? { proof: meta[READ_PROOF_META] } : {}),
  };
}

function assetBatchFromResult(result: CallToolResult): AssetBatchAnswer {
  requireReadSuccess(result);
  const meta = isRecord(result._meta) ? result._meta : {};
  const content = isRecord(meta['crewx/content']) ? meta['crewx/content'] : {};
  const out = isRecord(content.out) ? content.out : {};
  const answer = isRecord(result.structuredContent) ? result.structuredContent.result : undefined;
  if (typeof out.text !== 'string' || new TextEncoder().encode(out.text).byteLength > ASSET_BATCH_CONTENT_LIMIT || !isRecord(answer)
    || typeof answer.documentVersion !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(answer.documentVersion)
    || !Array.isArray(answer.items) || !Array.isArray(answer.pending)) throw new ReadFailure('BAD_RESPONSE');

  let body: unknown;
  try { body = JSON.parse(out.text); } catch { throw new ReadFailure('BAD_RESPONSE'); }
  if (!isRecord(body) || !Array.isArray(body.assets)) throw new ReadFailure('BAD_RESPONSE');
  const bodies = new Map<string, Uint8Array>();
  for (const value of body.assets) {
    if (!isRecord(value) || typeof value.reference !== 'string' || typeof value.base64 !== 'string' || bodies.has(value.reference)) {
      throw new ReadFailure('BAD_RESPONSE');
    }
    try { bodies.set(value.reference, decodeBase64(value.base64)); } catch { throw new ReadFailure('BAD_RESPONSE'); }
  }

  const items = answer.items.map((value): AssetBatchItemResult => {
    if (!isRecord(value) || typeof value.reference !== 'string'
      || (value.status !== 'chunk' && value.status !== 'unchanged' && value.status !== 'error')) throw new ReadFailure('BAD_RESPONSE');
    if (value.status === 'error') {
      if (typeof value.errorCode !== 'string' || !/^[A-Z][A-Z0-9_]{0,63}$/u.test(value.errorCode)) throw new ReadFailure('BAD_RESPONSE');
      return { reference: value.reference, status: 'error', errorCode: value.errorCode };
    }
    if (typeof value.version !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(value.version)
      || !Number.isSafeInteger(value.size) || (value.size as number) < 0 || (value.size as number) > MAX_ASSET_BYTES) {
      throw new ReadFailure('BAD_RESPONSE');
    }
    if (value.status === 'unchanged') {
      return { reference: value.reference, status: 'unchanged', version: value.version, size: value.size as number };
    }
    if (!Number.isSafeInteger(value.offset) || !Number.isSafeInteger(value.end) || typeof value.done !== 'boolean') {
      throw new ReadFailure('BAD_RESPONSE');
    }
    return {
      reference: value.reference, status: 'chunk', version: value.version, size: value.size as number,
      offset: value.offset as number, end: value.end as number, done: value.done,
    };
  });

  const pending = answer.pending.map((value): AssetBatchItemInput => {
    if (!isRecord(value) || typeof value.reference !== 'string' || !Number.isSafeInteger(value.offset)
      || (value.offset as number) < 0 || (value.offset as number) > MAX_ASSET_BYTES
      || (value.version !== undefined && (typeof value.version !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(value.version)))
      || (value.knownVersion !== undefined && (typeof value.knownVersion !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(value.knownVersion)))) {
      throw new ReadFailure('BAD_RESPONSE');
    }
    return {
      reference: value.reference,
      offset: value.offset as number,
      ...(value.version === undefined ? {} : { version: value.version as string }),
      ...(value.knownVersion === undefined ? {} : { knownVersion: value.knownVersion as string }),
    };
  });
  return { documentVersion: answer.documentVersion, items, pending, bodies };
}

function concatAssetChunks(parts: Uint8Array[], size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    if (offset + part.byteLength > size) throw new ReadFailure('CONTENT_INCOMPLETE');
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  if (offset !== size) throw new ReadFailure('CONTENT_INCOMPLETE');
  return bytes;
}

const CONFIGURATION_CODE = /^(CONFIG_|ROOT_)/u;

// The list keeps its place on a failure and says why, in the screen's words for the code.
function listFailureKey(cause: unknown): 'configInvalid' | 'listFailed' | 'documentPermissionDenied' | 'documentHostRequired' {
  if (!(cause instanceof ReadFailure)) return 'listFailed';
  if (CONFIGURATION_CODE.test(cause.code)) return 'configInvalid';
  if (cause.code === 'APP_PERMISSION_HOST_REQUIRED') return 'documentHostRequired';
  if (cause.code === 'CAPABILITY_DENIED' || cause.code === 'APP_PERMISSION_DENIED') return 'documentPermissionDenied';
  return 'listFailed';
}

function openFailureKey(cause: unknown, preserveView: boolean): 'documentMissing' | 'documentLost' | 'documentChanged' | 'documentTooLarge' | 'documentNotText' | 'configInvalid' | 'refreshFailed' | 'failed' | 'viewBindFailed' | 'candidateFailed' | 'drawingChangedWhileOpening'
  | 'placeDenied' | 'placeNoGit' | 'placeCheckFailed' | 'placeNotFound' {
  // A refused binding on a capable Host is shown with its retry. No capture is offered until a commit has succeeded.
  if (cause instanceof ViewBindingError) return 'viewBindFailed';
  if (cause instanceof ReadFailure) {
    // With nothing on screen the id is all that is known: a removed work folder and a deleted file answer the same.
    if (cause.code === 'DOCUMENT_NOT_FOUND') return preserveView ? 'documentMissing' : 'documentLost';
    if (cause.code === 'CONTENT_CHANGED') return 'documentChanged';
    if (cause.code === 'CONTENT_TOO_LARGE') return 'documentTooLarge';
    if (cause.code === 'DOCUMENT_NOT_UTF8') return 'documentNotText';
    if (CONFIGURATION_CODE.test(cause.code)) return 'configInvalid';
    if (cause.code === 'CANDIDATE_FAILED') return 'candidateFailed';
    if (cause.code === 'DRAFTS_CHANGED') return 'drawingChangedWhileOpening';
    if (DENIED_CODES.has(cause.code)) return 'placeDenied';
    if (cause.code === 'GIT_UNAVAILABLE') return 'placeNoGit';
    if (cause.code === 'PLACE_CHECK_FAILED') return 'placeCheckFailed';
    if (cause.code === 'PLACE_NOT_FOUND') return 'placeNotFound';
  }
  return preserveView ? 'refreshFailed' : 'failed';
}

// Public metadata is a basename, never a document access credential.
function documentNameFromList(documentId: string, documents: HtmlViewerDocument[]): string | null {
  return safeDocumentName(documents.find((candidate) => candidate.id === documentId)?.fileName);
}

function safeDocumentName(name: unknown): string | null {
  if (typeof name !== 'string' || name.length === 0 || name.length > 2048
    || name === '.' || name === '..'
    || /[\\/\u0000-\u001f\u007f]/.test(name) || !name.trim()
    || /^[a-z][a-z0-9+.-]*:/i.test(name)
    || /<\/?[a-z][^>]*>/i.test(name)) return null;
  return name;
}

function selectedIdFromState(value: unknown): string | null {
  if (!isRecord(value) || typeof value.documentId !== 'string') return null;
  return value.documentId;
}

function actionIsPending(result: CallToolResult): boolean {
  return result.isError === true
    && result.content?.some((block) => block.type === 'text' && block.text === 'ACTION_PENDING') === true;
}

// The Host's answer when the person, not a fault, ended the native confirmation. It carries no error code.
function actionWasCancelled(result: CallToolResult): boolean {
  return result.isError === true
    && result.content?.some((block) => block.type === 'text' && block.text === 'The action was cancelled before approval.') === true;
}

function initializeHtmlViewer(): void {
  const main = document.querySelector<HTMLElement>('main')!;
  const list = document.querySelector<HTMLElement>('#document-list')!;
  const count = document.querySelector<HTMLElement>('#count')!;
  const searchInput = document.querySelector<HTMLInputElement>('#document-search')!;
  const searchLabel = document.querySelector<HTMLElement>('#search-label')!;
  const searchClear = document.querySelector<HTMLButtonElement>('#search-clear')!;
  const listStatus = document.querySelector<HTMLElement>('#list-status')!;
  const listStatusTitle = document.querySelector<HTMLElement>('#list-status-title')!;
  const listStatusHelp = document.querySelector<HTMLElement>('#list-status-help')!;
  const noResultsClear = document.querySelector<HTMLButtonElement>('#no-results-clear')!;
  const error = document.querySelector<HTMLElement>('#error')!;
  const errorMessage = document.querySelector<HTMLElement>('#error-message')!;
  const viewerPanel = document.querySelector<HTMLElement>('#viewer-panel')!;
  const embedNotice = document.querySelector<HTMLElement>('#embed-notice')!;
  const embedNoticeMessage = document.querySelector<HTMLElement>('#embed-notice-message')!;
  const embedNoticeClose = document.querySelector<HTMLButtonElement>('#embed-notice-close')!;
  // The embedded screens of the shown document, and the notice about them the person closed.
  let embedded: { documentId: string; count: number } | null = null;
  let dismissedEmbed: string | null = null;
  const retryOpen = document.querySelector<HTMLButtonElement>('#retry-open')!;
  const copyLink = document.querySelector<HTMLButtonElement>('#copy-link')!;
  const selectedTitle = document.querySelector<HTMLElement>('#selected-title')!;
  const listToggle = document.querySelector<HTMLButtonElement>('#list-toggle')!;
  const barNote = document.querySelector<HTMLButtonElement>('#bar-note')!;
  const barNoteLabel = document.querySelector<HTMLElement>('#bar-note-label')!;
  const barBadge = document.querySelector<HTMLElement>('#bar-badge')!;
  const barMore = document.querySelector<HTMLButtonElement>('#bar-more')!;
  const barMenu = document.querySelector<HTMLElement>('#bar-menu')!;
  const menuOpinions = document.querySelector<HTMLButtonElement>('#menu-opinions')!;
  const menuOpinionsLabel = document.querySelector<HTMLElement>('#menu-opinions-label')!;
  const menuOpinionsCount = document.querySelector<HTMLElement>('#menu-opinions-count')!;
  const menuTransfer = document.querySelector<HTMLButtonElement>('#menu-transfer')!;
  const menuTransferLabel = document.querySelector<HTMLElement>('#menu-transfer-label')!;
  const menuTransferReason = document.querySelector<HTMLElement>('#menu-transfer-reason')!;
  const menuMarks = document.querySelector<HTMLButtonElement>('#menu-marks')!;
  const menuMarksLabel = document.querySelector<HTMLElement>('#menu-marks-label')!;
  const menuRefresh = document.querySelector<HTMLButtonElement>('#menu-refresh')!;
  const listKeys = document.querySelector<HTMLElement>('#list-keys')!;
  const historyBack = document.querySelector<HTMLButtonElement>('#history-back')!;
  const historyForward = document.querySelector<HTMLButtonElement>('#history-forward')!;
  const refreshButton = document.querySelector<HTMLButtonElement>('#refresh')!;
  const barToggle = document.querySelector<HTMLButtonElement>('#bar-toggle')!;
  const barMiniBadge = document.querySelector<HTMLElement>('#bar-mini-badge')!;
  const topBar = document.querySelector<HTMLElement>('#top-bar')!;
  const barTip = document.querySelector<HTMLElement>('#bar-tip')!;
  const panel = document.querySelector<HTMLElement>('#viewer-side')!;
  const panelTitle = document.querySelector<HTMLElement>('#panel-title')!;
  const panelClose = document.querySelector<HTMLButtonElement>('#panel-close')!;
  const listRefresh = document.querySelector<HTMLButtonElement>('#list-refresh')!;
  const backdrop = document.querySelector<HTMLElement>('#panel-backdrop')!;
  const browse = document.querySelector<HTMLButtonElement>('#browse-documents')!;
  const emptyTitle = document.querySelector<HTMLElement>('#empty-title')!;
  const emptyHelp = document.querySelector<HTMLElement>('#empty-help')!;
  const clearButton = document.querySelector<HTMLButtonElement>('#clear')!;
  const empty = document.querySelector<HTMLElement>('#empty')!;
  // The one displayed frame. A promoted candidate replaces it, so every reader of the frame goes through this variable.
  let frame = document.querySelector<HTMLIFrameElement>('#viewer-frame')!;
  const annotationMount = document.querySelector<HTMLElement>('#annotation-layout')!;
  const retryTransfer = document.querySelector<HTMLButtonElement>('#retry-transfer')!;
  const acceptSelection = document.querySelector<HTMLButtonElement>('#accept-selection')!;
  const app = new App({ name: 'CrewX HTML Viewer', version: '1.0.0' });
  // Signed image URLs come from the Host through this App's own connection. Only the Host decides what is signed.
  // The SDK types App.request by its known method names. The media method is the Host's own name, so the call is typed here instead.
  const requestUntyped = app.request as unknown as (request: { method: string; params: Record<string, unknown> }, schema: typeof ResultSchema) => Promise<unknown>;
  const media = createMediaScreen({
    getHostCapabilities: () => app.getHostCapabilities(),
    request: (method, params) => requestUntyped.call(app, { method, params }, ResultSchema),
  }, MEDIA_ROOTS, document.baseURI);
  // The media record of each view an open built, and the records of the displayed frame and of the candidate in flight.
  const mediaRecords = new WeakMap<DocumentView, MediaRecord>();
  let activeMedia: MediaRecord | null = null;
  let candidateMedia: MediaRecord | null = null;
  // Listens before connect, so a document's hello cannot arrive unheard.
  let locale: Locale = 'en';
  let scope: AppScope = { workspace: '', threadId: '', instanceId: '' };
  let projection: AppProjection | null = null;
  let documents: HtmlViewerDocument[] = [];
  const assetCache = new AssetCache();
  let documentsLoaded = false;
  // The notice the list itself shows (a failed read or a folder left out). Only this notice is cleared by a list read.
  let listNotice: string | null = null;
  let selectedId: string | null = null;
  // The Host's latest selection can differ from the document still shown while a dirty selection is deferred.
  let hostSelectedDocumentId: string | null = null;
  let loadedDocumentId: string | null = null;
  const navigationHistory = new DocumentLinkHistory();
  let linkCopyAddress: string | null = null;
  // Read only while loadedDocumentId is set; it is written once, when that document's open commits.
  let loadedDocumentName: string | null = null;
  let loadedDocumentVersion: string | null = null;
  // The srcdoc the frame holds, with the fresh epoch its producer was built with. Its load attaches the bridge to exactly this pair.
  let frameDocument: { documentId: string; documentEpoch: string } | null = null;
  let collapsed = true;
  let openPending = false;
  // The open (its number) during which its document was selected again as a newer revision: what it read may be old.
  let editedDuringOpen = 0;
  let openFailed = false;
  // The reason of the failed open, in the words the alert and the empty state both show.
  // An answer link being opened, and what the last open, selection and list read failed with, for its answer.
  let openingFile = false;
  let openErrorCode = '';
  let listErrorCode: string | null = null;
  // The folders the original list reads from.
  let rootNames: readonly string[] = [];
  let keptNotes = false;
  let openFailureText: keyof typeof translations.en = 'failed';
  let disposed = false;
  let query = '';
  let activeDocumentIndex = -1;
  let collapsedScroll = { scrollTop: 0, scrollLeft: 0 };
  let opening = 0;
  let listing = 0;
  let connected = false;
  let loadingHostState = false;
  let actionToolName: string | null = null;
  let openNotesRevision = Date.now() * 1_000;
  let handedOffNotesSignature = '';
  // Whether the Host's record may hold note text from this window.
  let handedOverNotes = false;
  let openNotesHandoff: Promise<void> = Promise.resolve();
  // Ends the wait before a repeat at once when a newer hand-over arrives.
  let wakeNotesRetry: (() => void) | null = null;
  let actionPending = false;
  let acting = 0;
  let pendingSelection: PendingSelection | null = null;
  // Frees the call queue from a selection call this screen no longer waits for (the Host answered it through a notification).
  let releaseSelectionCall: (() => void) | null = null;
  const text = (key: keyof typeof translations.en): string => translations[locale][key];
  const barPlace = document.querySelector<HTMLElement>('#bar-place')!;
  const placeMain = document.querySelector<HTMLButtonElement>('#place-main')!;
  const placeMainLabel = document.querySelector<HTMLElement>('#place-main-label')!;
  const placeFolder = document.querySelector<HTMLButtonElement>('#place-folder')!;
  const placeName = document.querySelector<HTMLElement>('#place-name')!;
  const words = (key: PlaceCopyKey, values?: Record<string, string | number>): string => placeText(locale, key, values);
  // Work folders. `denied` is a Host that does not run the App's program here, `noGit` a PC without git, `failed` a check that
  // could not be made. None of them changes anything about the original documents.
  let placesState: 'idle' | 'ok' | 'failed' | 'denied' | 'noGit' = 'idle';
  let places: PlaceSummary[] = [];
  const placeChanges = new Map<string, PlaceChanges>();
  const placeCatalogs = new Map<string, PlaceCatalog>();
  // Folders whose list was taken without the change check, and the newest list or check of each folder.
  const uncheckedPlaces = new Set<string>();
  const catalogSerials = new Map<string, number>();
  // Documents with notes whose work folder was removed. The notes stay in memory but no longer count as unsaved.
  const lostNotes = new Set<string>();
  const notesAreLost = (documentId: string): boolean => lostNotes.has(documentId);
  let placesLoad: Promise<void> | null = null;
  // Whether the names load in flight asks for stamps, and when the stamps on screen were asked for.
  let placesLoadStamped = false;
  let stampsReadAt = 0;
  // Results are kept for as long as this screen lives. Each remembers what it was checked against, and `order` says which of two
  // checks of one folder was sent later.
  const placeChecked = new Map<string, SentCheck>();
  const catalogOrder = new Map<string, number>();
  let checkOrder = 0;
  // Folders waiting to be checked (true: the refresh button asked, whatever is remembered), and the stamps of those being asked.
  const wantedChecks = new Map<string, boolean>();
  const askingChecks = new Map<string, string | undefined>();
  let checkingEpoch = -1;
  // While a row is held the list is not rebuilt, so that the press ends on the row it began on.
  let press: { id: number | undefined; mouse: boolean; lifted: boolean; timer?: ReturnType<typeof setTimeout> } | null = null;
  let listStale = false;
  let listShown = '';
  // The place each worktree document id came from. It is never pruned: the bar must name the place of what is on screen.
  const documentPlaces = new Map<string, string>();
  // The work folder the bar offers beside the original, and the folder whose documents the list shows (null: the original).
  let barFolder: string | null = null;
  let listPlace: string | null = null;
  let sideMode: 'docs' | 'places' = 'docs';
  let placeQuery = '';
  const unfolded = { docs: false, places: false };
  let placeEpoch = 0;
  let placeBusy = false;
  const rowActions = new WeakMap<Element, () => void>();
  const placeOf = (documentId: string | null): string | null => (documentId === null ? null : documentPlaces.get(documentId) ?? null);
  // The listing a document belongs to: its own work folder's, or the original. Links and names resolve inside it.
  const listingOf = (documentId: string | null): HtmlViewerDocument[] => {
    const name = placeOf(documentId);
    return name === null ? documents : [...(placeCatalogs.get(name)?.documents ?? [])];
  };
  const entryOf = (documentId: string): HtmlViewerDocument | undefined => listingOf(documentId).find((entry) => entry.id === documentId);

  function resetPlaces(): void {
    placeEpoch += 1; placeBusy = false;
    stampsReadAt = 0; placeChecked.clear(); catalogOrder.clear(); wantedChecks.clear(); askingChecks.clear(); endPress();
    placesState = 'idle'; places = []; placeChanges.clear(); placeCatalogs.clear(); documentPlaces.clear();
    uncheckedPlaces.clear(); catalogSerials.clear(); lostNotes.clear(); placesLoad = null;
    barFolder = null; listPlace = null; sideMode = 'docs'; placeQuery = ''; unfolded.docs = false; unfolded.places = false;
  }

  // Every question to the App is serialized with the other App reads. `listDocuments` is the Host's original list; the other
  // two are answered by the App's own program. `send` is asked when the question's turn comes, and may hold it back.
  function askList(
    actionId: 'listDocuments' | 'listWorkFolders' | 'listWorkDocuments', input: JsonObject, send: () => boolean = () => true,
  ): Promise<unknown> {
    const epoch = placeEpoch;
    const isCurrent = (): boolean => !disposed && epoch === placeEpoch;
    return queuedAppCall(() => retryRead(() => {
      if (!actionToolName) return Promise.reject(new ReadFailure('BAD_RESPONSE'));
      if (!send()) return Promise.reject(new ReadFailure('DEFERRED'));
      return callLocalAction(app, actionToolName, actionId, input).then(requireReadSuccess);
    }, isCurrent)).then((result) => result.structuredContent);
  }

  // The startup list asks no stamps: the first document waits for it. A list that needs stamps does not share such a load.
  function loadPlaces(stamped = false): Promise<void> {
    if (placesLoad && (placesLoadStamped || !stamped)) return placesLoad;
    const load: Promise<void> = readPlaces(stamped).finally(() => { if (placesLoad === load) placesLoad = null; });
    placesLoad = load;
    placesLoadStamped = stamped;
    return load;
  }

  async function readPlaces(stamped: boolean): Promise<void> {
    const epoch = placeEpoch;
    let askedAt = 0;
    try {
      const answer = await askList('listWorkFolders', stamped ? { stamps: true } : {}, () => { askedAt = Date.now(); return true; });
      if (disposed || epoch !== placeEpoch) return;
      const found = placesFromResult(answer);
      places = found ?? [];
      placesState = found === null ? 'failed' : 'ok';
      if (stamped) stampsReadAt = askedAt;
      if (found) dropUnlisted();
    } catch (cause) {
      if (disposed || epoch !== placeEpoch) return;
      // A failed check is not "no work folders": the control stays, says why and offers to try again.
      const code = cause instanceof ReadFailure ? cause.code : '';
      places = [];
      placesState = DENIED_CODES.has(code) ? 'denied' : code === 'GIT_UNAVAILABLE' ? 'noGit' : 'failed';
    }
    renderAnswers();
  }

  const isListed = (name: string): boolean => places.some((place) => place.name === name);
  const stampOf = (name: string): string | undefined => places.find((place) => place.name === name)?.stamp;
  const folderNeedsCheck = (name: string): boolean => needsCheck(placeChanges.get(name), placeChecked.get(name), stampOf(name), Date.now());

  function dropUnlisted(): void {
    for (const known of [placeChanges, placeChecked, wantedChecks]) {
      for (const name of [...known.keys()]) if (!isListed(name)) known.delete(name);
    }
  }

  // Taken when a check is sent, so that a file edited while it runs moves the next stamp away from the remembered one.
  const sentCheck = (name: string): SentCheck => ({ stamp: stampOf(name), at: Date.now(), order: ++checkOrder });

  // Keeps an answer of any check, also one that arrives after the picker was closed or opened again, unless its folder is no
  // longer listed. The queue sends one call at a time, so answers arrive in the order their checks were sent.
  function recordCheck(name: string, changes: PlaceChanges, sent: SentCheck): void {
    if (placesState === 'ok' && !isListed(name)) return;
    placeChecked.set(name, sent);
    placeChanges.set(name, changes);
    for (const changed of changes.documents) documentPlaces.set(changed.id, name);
  }

  // A failed check replaces what was known, in the picker and in the folder's own list: an old count is never shown as current.
  function recordFailedCheck(name: string, sent: SentCheck, answer: PlaceChanges = unknownChanges()): void {
    const updatedAt = answer.updatedAt ?? placeChanges.get(name)?.updatedAt;
    recordCheck(name, { ...answer, ...(updatedAt === undefined ? {} : { updatedAt }) }, sent);
    const listed = placeCatalogs.get(name);
    if (!listed) return;
    catalogOrder.set(name, sent.order);
    placeCatalogs.set(name, { ...listed, status: 'unknown', sharedChanged: null,
      documents: listed.documents.map((entry) => ({ ...entry, changed: null, originalNewer: null })) });
  }

  // The names are on screen already. The changed documents are asked in groups, one group at a time, and no group starts while
  // the person's own action runs: a document being opened waits for the group in flight at most. One run serves every opening.
  async function runChecks(): Promise<void> {
    const epoch = placeEpoch;
    if (checkingEpoch === epoch) return;
    checkingEpoch = epoch;
    const current = (): boolean => !disposed && epoch === placeEpoch;
    while (current() && wantedChecks.size > 0) {
      if (!idleForPlaces()) {
        await new Promise<void>((resolve) => { setTimeout(resolve, PERSON_WAIT_MS); });
        continue;
      }
      // A folder that was checked since it was queued, on entering it for one, is not asked again.
      for (const [name, forced] of wantedChecks) if (!forced && !folderNeedsCheck(name)) wantedChecks.delete(name);
      const newest = (place: PlaceSummary): number => placeTime(place, placeChanges.get(place.name));
      const names = places.filter((place) => wantedChecks.has(place.name)).sort((left, right) => newest(right) - newest(left))
        .slice(0, CHANGES_BATCH).map((place) => place.name);
      if (names.length === 0) { wantedChecks.clear(); break; }
      const forced = new Map(names.map((name) => [name, wantedChecks.get(name)!]));
      let sent: Map<string, SentCheck> | null = null;
      let answered: Map<string, PlaceChanges>;
      try {
        const answer = await askList('listWorkFolders', { changesOf: names }, () => {
          if (!idleForPlaces()) return false;
          sent ??= new Map(names.map((name) => [name, sentCheck(name)]));
          for (const name of names) { wantedChecks.delete(name); askingChecks.set(name, sent.get(name)!.stamp); }
          return true;
        });
        answered = changesFromResult(answer, names);
      } catch (cause) {
        if (!current()) break;
        if (cause instanceof ReadFailure && cause.code === 'DEFERRED') {
          for (const name of names) { wantedChecks.set(name, forced.get(name)!); askingChecks.delete(name); }
          continue;
        }
        answered = new Map(names.map((name) => [name, unknownChanges()]));
      }
      if (!current()) break;
      // A group that could not even be sent has no record yet: its folders read as unknown and are asked at the next opening.
      // One that was sent has left the queue already, and may have been queued again by the refresh button meanwhile.
      let records = sent as Map<string, SentCheck> | null;
      if (!records) {
        for (const name of names) wantedChecks.delete(name);
        records = new Map(names.map((name) => [name, sentCheck(name)]));
      }
      for (const [name, changes] of answered) {
        askingChecks.delete(name);
        if (changes.status === 'ok') recordCheck(name, changes, records.get(name)!);
        else recordFailedCheck(name, records.get(name)!, changes);
      }
      renderAnswers();
    }
    if (checkingEpoch === epoch) checkingEpoch = -1;
  }

  const bumpCatalog = (name: string): number => {
    const serial = (catalogSerials.get(name) ?? 0) + 1;
    catalogSerials.set(name, serial);
    return serial;
  };

  function storeCatalog(catalog: PlaceCatalog): PlaceCatalog {
    bumpCatalog(catalog.name);
    placeCatalogs.set(catalog.name, catalog);
    for (const entry of catalog.documents) documentPlaces.set(entry.id, catalog.name);
    return catalog;
  }

  // A list taken without the change check keeps the marks the screen already has, until the check answers. Whichever checked
  // the folder last wins: the visited list or the picker.
  function keepMarks(catalog: PlaceCatalog): PlaceCatalog {
    if (catalog.status !== 'pending') return catalog;
    uncheckedPlaces.add(catalog.name);
    const listed = placeCatalogs.get(catalog.name);
    const visited = listed && listed.status !== 'pending' ? listed : null;
    const visitedOrder = visited ? catalogOrder.get(catalog.name) ?? 0 : -1;
    const counted = placeChanges.get(catalog.name);
    const countedOrder = counted ? placeChecked.get(catalog.name)?.order ?? 0 : -1;
    if (visited && visitedOrder >= countedOrder) {
      if (visited.status !== 'ok') return catalog;
      const before = new Map(visited.documents.map((entry) => [entry.id, entry]));
      return { ...catalog, status: 'ok', sharedChanged: visited.sharedChanged, documents: catalog.documents.map((entry) => ({
        ...entry, changed: before.get(entry.id)?.changed ?? null, originalNewer: before.get(entry.id)?.originalNewer ?? null })) };
    }
    if (counted?.status !== 'ok') return catalog;
    catalogOrder.set(catalog.name, countedOrder);
    const changed = new Map(counted.documents.map((entry) => [entry.id, entry]));
    return { ...catalog, status: 'ok', sharedChanged: counted.sharedChanged, documents: catalog.documents.map((entry) => ({
      ...entry, changed: changed.has(entry.id), originalNewer: changed.get(entry.id)?.originalNewer ?? null })) };
  }

  // A checked list is a check of the folder like the picker's: the picker takes its result.
  function storeChecked(catalog: PlaceCatalog, sent: SentCheck): PlaceCatalog {
    recordCheck(catalog.name, changesOfCatalog(catalog, placeChanges.get(catalog.name)), sent);
    catalogOrder.set(catalog.name, sent.order);
    return storeCatalog(catalog);
  }

  async function fetchCatalog(name: string, checked: boolean): Promise<PlaceCatalog> {
    const epoch = placeEpoch;
    let sent: SentCheck | null = null;
    let catalog: PlaceCatalog | null;
    try {
      catalog = placeCatalogFromResult(await askList('listWorkDocuments', checked ? { place: name } : { place: name, changes: false },
        () => { if (checked) sent ??= sentCheck(name); return true; }), name);
      if (disposed || epoch !== placeEpoch) throw new ReadFailure('SUPERSEDED');
      // Only an answer about the folder asked is used. The original is never shown as the folder.
      if (!catalog) throw new ReadFailure('BAD_RESPONSE');
    } catch (cause) {
      if (sent && !disposed && epoch === placeEpoch) recordFailedCheck(name, sent);
      throw cause;
    }
    if (!sent) return storeCatalog(keepMarks(catalog));
    uncheckedPlaces.delete(name);
    return storeChecked(catalog, sent);
  }

  // The marks of a folder whose list was taken without them: asked once, after the document is on screen. This check shares the
  // queue with document reads and note handoffs because the Host permits one App action in flight per instance.
  function checkPlace(name: string | null): void {
    if (name === null || !actionToolName || !uncheckedPlaces.delete(name)) return;
    const epoch = placeEpoch, serial = bumpCatalog(name), toolName = actionToolName;
    const isCurrent = (): boolean => !disposed && epoch === placeEpoch && serial === catalogSerials.get(name);
    let sent: SentCheck | null = null;
    void queuedAppCall(() => retryRead(() => {
      sent ??= sentCheck(name);
      return callLocalAction(app, toolName, 'listWorkDocuments', { place: name }).then(requireReadSuccess);
    }, isCurrent))
      .then((result) => {
        const catalog = placeCatalogFromResult(result.structuredContent, name);
        if (!catalog) throw new ReadFailure('BAD_RESPONSE');
        if (disposed || epoch !== placeEpoch) return;
        if (isCurrent()) { storeChecked(catalog, sent!); render(); }
      })
      .catch(() => {
        if (sent && isCurrent()) { recordFailedCheck(name, sent); render(); }
      });
  }

  async function resolvePlace(documentId: string, documents = false): Promise<PlaceResolution> {
    const resolution = resolutionFromResult(
      await askList('listWorkDocuments', documents ? { documentId, documents } : { documentId }), documentId);
    if (!resolution) throw new ReadFailure('BAD_RESPONSE');
    return resolution;
  }

  // Before a document is read: an id the original list does not hold may belong to a work folder. Only an id the App names
  // as a folder's is kept from the Host. For any other the Host's read has the last word (an original added since the list
  // was read opens as before, and a folder id is unknown to it); `why` is shown should the Host not know it either.
  // `reuse` takes the list on screen, which the person has just chosen from, instead of asking for it again.
  async function locatePlace(documentId: string, reuse: boolean): Promise<{ why: string | null; reused: boolean }> {
    const found = (why: string | null = null, reused = false) => ({ why, reused });
    if (documents.some((entry) => entry.id === documentId)) return found();
    const name = placeOf(documentId);
    let catalog: PlaceCatalog;
    if (name === null) {
      let resolution: PlaceResolution;
      try {
        resolution = await resolvePlace(documentId, true);
      } catch (cause) {
        const code = cause instanceof ReadFailure ? cause.code : '';
        if (code === 'SUPERSEDED') throw cause;
        return found(code === 'DOCUMENT_NOT_FOUND' || code === 'GIT_UNAVAILABLE' ? code
          : DENIED_CODES.has(code) ? 'PLACE_DENIED' : 'PLACE_CHECK_FAILED');
      }
      if (resolution.gone) throw new ReadFailure('PLACE_GONE');
      catalog = resolution.catalog ? storeCatalog(keepMarks(resolution.catalog)) : await fetchCatalog(resolution.place, false);
    } else {
      const listed = placeCatalogs.get(name);
      if (reuse && listed?.documents.some((entry) => entry.id === documentId)) {
        barFolder = name;
        return found(null, true);
      }
      try {
        catalog = await fetchCatalog(name, false);
      } catch (cause) {
        if (cause instanceof ReadFailure && cause.code === 'PLACE_NOT_FOUND') throw new ReadFailure('PLACE_GONE');
        throw cause;
      }
    }
    if (!catalog.documents.some((entry) => entry.id === documentId)) throw new ReadFailure('DOCUMENT_NOT_FOUND');
    barFolder = catalog.name;
    return found();
  }

  async function reloadOriginals(): Promise<void> {
    const list = listFromResult(await askList('listDocuments', {}));
    documents = list.documents;
    rootNames = list.roots.map((root) => root.root);
    documentsLoaded = true;
    listErrorCode = null;
  }

  // Counts the notes of a removed folder's documents once, and stops treating them as unsaved: nothing can reach them now.
  function loseNotes(name: string): number {
    let count = 0;
    for (const [documentId, place] of documentPlaces) {
      if (place !== name || lostNotes.has(documentId)) continue;
      const notes = documentId === sessionDocumentId ? session.snapshot()?.model.content.notes.length ?? 0
        : session.parkedNotes(documentId);
      if (!notes) continue;
      count += notes;
      lostNotes.add(documentId);
    }
    if (count) reportDirty();
    return count;
  }
  const withLostNotes = (message: string, count: number): string => (count ? `${message} ${words('lostNotes', { n: count })}` : message);

  function reportDirty(snapshot = session.snapshot()): void {
    const shown = !!snapshot?.dirty && !(sessionDocumentId !== null && lostNotes.has(sessionDocumentId));
    const dirty = shown || session.parkedDirty(notesAreLost);
    if (lastDirty !== dirty && !(lastDirty === undefined && !snapshot)) {
      lastDirty = dirty;
      void notifyAnnotationDirty(app, dirty).catch(() => {
        if (lastDirty === dirty) lastDirty = undefined;
      });
    }
  }

  function forgetPlace(name: string): void {
    bumpCatalog(name); uncheckedPlaces.delete(name);
    places = places.filter((place) => place.name !== name);
    placeChanges.delete(name); placeChecked.delete(name); wantedChecks.delete(name);
    placeCatalogs.delete(name);
    if (barFolder === name) barFolder = null;
    if (listPlace === name) listPlace = null;
  }

  const readingPosition = (): { x: number; y: number } | null => {
    const view = bridge.measurement()?.view;
    return view ? { x: view.x, y: view.y } : null;
  };

  function selectAt(documentId: string, intent: SelectionIntent, signal?: AbortSignal): Promise<void> {
    const documentName = documentNameFromList(documentId, listingOf(documentId));
    const name = placeOf(documentId);
    if (name === null) return changeSelection(documentName === null ? 'selectUnnamed' : 'select', documentId, documentName, intent, undefined, signal);
    const entry = placeCatalogs.get(name)?.documents.find((candidate) => candidate.id === documentId);
    // The Host's `select` knows only the original: a folder document is opened by the App's own action.
    if (!entry) {
      // Entering the folder may show its one changed document instead, which a link must never do.
      if (!openingFile) return enterPlace(name, () => documentId);
      openErrorCode = 'DOCUMENT_NOT_FOUND';
      return Promise.resolve();
    }
    return changeSelection('openWorkDocument', documentId, documentName, intent, { place: name, relativeName: entry.path }, signal);
  }

  // The work folder of the displayed document is gone: say so, and show the same path in the original when it has one.
  async function leaveGonePlace(documentId: string): Promise<void> {
    const epoch = placeEpoch;
    const name = placeOf(documentId);
    const scroll = loadedDocumentId === documentId ? readingPosition() : null;
    try {
      // The caller has established that the folder is gone. An id the original never had is then simply not found.
      const resolution = await resolvePlace(documentId).catch((cause: unknown): PlaceResolution => {
        if (name !== null && cause instanceof ReadFailure && cause.code === 'DOCUMENT_NOT_FOUND') return { gone: true, originalPath: '' };
        throw cause;
      });
      await reloadOriginals();
      if (disposed || epoch !== placeEpoch || selectedId !== documentId) return;
      if (name !== null) forgetPlace(name);
      const lost = name === null ? 0 : loseNotes(name);
      const originalId = resolution.gone ? documentAtPath(resolution.originalPath, documents)?.id ?? null : null;
      if (originalId !== null) {
        await selectAt(originalId, { kind: 'switch', scroll, notice: withLostNotes(words('cleaned'), lost) });
        return;
      }
      if (sessionDocumentId !== null) {
        if (session.snapshot()?.dirty) { session.park(sessionDocumentId); sessionDocumentId = null; bridge.detach(); }
        else releaseSession();
      }
      unloadFrame(); loadedDocumentId = null; frameLoaded = false;
      openFailed = false;
      setError(withLostNotes(words('cleanedNoOriginal'), lost), true);
    } catch (cause) {
      if (disposed || epoch !== placeEpoch) return;
      setError(text(openFailureKey(cause, frameHasDocument())));
      retryOpen.hidden = false; retryOpen.textContent = text('retry');
    }
    render();
  }

  function placeFailure(cause: unknown, name: string): void {
    if (cause instanceof ReadFailure && (cause.code === 'PLACE_NOT_FOUND' || cause.code === 'PLACE_GONE')) {
      forgetPlace(name);
      showLinkNotice(withLostNotes(words('notFound'), loseNotes(name)));
    } else showLinkNotice(text(openFailureKey(cause, true)));
    render();
  }

  const idleForPlaces = (): boolean => !disposed && !placeBusy && !openPending && !actionPending && !capturePending && !confirmation
    && !scopeMismatch && !!actionToolName && !!projection;

  // Entering a folder from the picker: one changed document opens at once; otherwise its list is shown.
  async function enterPlace(name: string, choose: (catalog: PlaceCatalog) => string | null = () => null): Promise<void> {
    if (!idleForPlaces()) return;
    const epoch = placeEpoch;
    placeBusy = true; setError(null); render();
    let catalog: PlaceCatalog;
    try {
      // A names answer on its way says whether the folder moved.
      if (placesLoad) await placesLoad;
      // A folder that may have changed, or whose stamp is old, is checked first: the check then decides what opens, and is the
      // one check of this entry. An old count of one would open that document by itself and hide a newer one.
      const age = Date.now() - stampsReadAt;
      catalog = await fetchCatalog(name, folderNeedsCheck(name) || age < 0 || age > STAMP_FRESH_MS);
    } catch (cause) {
      if (!disposed && epoch === placeEpoch) { placeBusy = false; setPanelOpen(false); placeFailure(cause, name); }
      return;
    }
    if (disposed || epoch !== placeEpoch) return;
    placeBusy = false;
    barFolder = name; listPlace = name;
    const changed = catalog.documents.filter((entry) => entry.changed === true);
    const target = choose(catalog) ?? (changed.length === 1 ? changed[0]!.id : null);
    unfolded.docs = changed.length === 0;
    showSide('docs');
    // A document the picker named may have been deleted or renamed since. Selecting it would enter the folder again, for ever.
    if (target !== null && !catalog.documents.some((entry) => entry.id === target)) {
      showLinkNotice(words('documentGone'));
      render();
    } else if (target !== null) await selectDocument(target);
    checkPlace(name);
  }

  // `원본 | <task>`: the same relative path at the other place, at the same reading position.
  async function switchPlace(target: string | null): Promise<void> {
    if (!idleForPlaces()) return;
    const source = loadedDocumentId === null ? undefined : entryOf(loadedDocumentId);
    if (!source) {
      if (target !== null) { await enterPlace(target); return; }
      barFolder = null; listPlace = null; showSide('docs'); setPanelOpen(true);
      return;
    }
    const epoch = placeEpoch, from = loadedDocumentId, scroll = readingPosition();
    placeBusy = true; setError(null); render();
    let match: HtmlViewerDocument | null;
    try {
      if (target === null) {
        // Leaving a folder that was cleaned up meanwhile says so, the same as reading its document again.
        const gone = await resolvePlace(source.id).then((resolution) => resolution.gone, async (cause: unknown) => {
          if (!(cause instanceof ReadFailure) || cause.code !== 'DOCUMENT_NOT_FOUND') throw cause;
          // Either the file or the whole folder is gone. Only a folder that is no longer listed was cleaned up.
          const listed = placesFromResult(await askList('listWorkFolders', {}));
          return listed !== null && !listed.some((place) => place.name === placeOf(source.id));
        });
        if (gone) {
          if (!disposed && epoch === placeEpoch) { placeBusy = false; if (loadedDocumentId === from) await leaveGonePlace(source.id); }
          return;
        }
        await reloadOriginals(); match = counterpartOf(source, documents);
      }
      else match = counterpartOf(source, (await fetchCatalog(target, false)).documents);
    } catch (cause) {
      if (!disposed && epoch === placeEpoch) { placeBusy = false; placeFailure(cause, target ?? ''); }
      return;
    }
    if (disposed || epoch !== placeEpoch) return;
    placeBusy = false;
    if (loadedDocumentId !== from) { render(); return; }
    if (!match) { setError(words(target === null ? 'notInOriginal' : 'notInFolder'), true); render(); checkPlace(target); return; }
    await selectAt(match.id, { kind: 'switch', scroll, notice: null });
  }

  function restoreReadingPosition(documentId: string, scroll: { x: number; y: number } | null): void {
    if (!scroll || !Number.isFinite(scroll.x) || !Number.isFinite(scroll.y)
      || !frameDocument || frameDocument.documentId !== documentId || loadedDocumentId !== documentId) return;
    frame.contentWindow?.postMessage({
      namespace: HTML_VIEWER_NAVIGATION_NAMESPACE, version: HTML_VIEWER_NAVIGATION_VERSION, type: 'set-scroll',
      documentId, documentEpoch: frameDocument.documentEpoch, x: Math.max(0, scroll.x), y: Math.max(0, scroll.y),
    }, '*');
  }

  // The panel shows either the documents of one place or the work folders. Each keeps its own search words.
  function showSide(mode: 'docs' | 'places'): void {
    if (sideMode !== mode) {
      sideMode = mode;
      searchInput.value = mode === 'places' ? placeQuery : query;
      activeDocumentIndex = 0;
    }
    render();
  }

  function openPicker(search = ''): void {
    if (placeQuery !== search) placeQuery = search;
    searchInput.value = sideMode === 'places' ? placeQuery : searchInput.value;
    showSide('places');
    if (sideMode === 'places') searchInput.value = placeQuery;
    setPanelOpen(true);
    applyActiveDocument(true);
    void refreshPlaces();
  }

  // Opening the picker shows what is known and asks again only about folders that may have changed. Its refresh button
  // (`all`) asks about every folder.
  async function refreshPlaces(all = false): Promise<void> {
    const epoch = placeEpoch;
    await loadPlaces(true);
    if (disposed || epoch !== placeEpoch) return;
    if (placesState === 'ok') {
      // Folders that are no longer listed were cleaned up: the bar stops naming them.
      const listed = new Set(places.map((place) => place.name));
      const shown = placeOf(loadedDocumentId);
      if (barFolder !== null && !listed.has(barFolder)) barFolder = null;
      if (listPlace !== null && !listed.has(listPlace)) listPlace = null;
      if (shown !== null && !listed.has(shown) && loadedDocumentId !== null) await leaveGonePlace(loadedDocumentId);
      const lost = [...new Set(documentPlaces.values())].filter((name) => !listed.has(name))
        .reduce((count, name) => count + loseNotes(name), 0);
      if (lost) showLinkNotice(withLostNotes(words('folderGone'), lost));
    }
    renderAnswers();
    if (placesState !== 'ok' || disposed || epoch !== placeEpoch) return;
    for (const { name } of places) {
      // Already being asked about the same stamp.
      if (!all && askingChecks.has(name) && askingChecks.get(name) === stampOf(name)) continue;
      if (all) wantedChecks.set(name, true);
      else if (!wantedChecks.has(name) && folderNeedsCheck(name)) wantedChecks.set(name, false);
    }
    await runChecks();
  }

  function togglePicker(): void {
    if (!collapsed && sideMode === 'places') setPanelOpen(false);
    else openPicker();
  }

  async function refreshPlaceList(): Promise<void> {
    const name = listPlace;
    if (name === null) return;
    try {
      await fetchCatalog(name, true);
      setError(null);
    } catch (cause) {
      placeFailure(cause, name);
    }
    render();
  }

  // ---- the work folder parts of the panel
  const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: Array<Node | string>): HTMLElementTagNameMap[K] => {
    const node = document.createElement(tag);
    node.className = className;
    node.append(...children);
    return node;
  };
  function option(className: string, label: string, action: () => void, ...children: Array<Node | string>): HTMLButtonElement {
    const button = element('button', className, ...children);
    button.type = 'button';
    button.setAttribute('role', 'option');
    button.setAttribute('aria-selected', 'false');
    button.setAttribute('aria-label', label);
    button.title = label;
    button.disabled = openPending || actionPending || capturePending || !!confirmation || scopeMismatch || !actionToolName || placeBusy;
    rowActions.set(button, action);
    return button;
  }
  const chevron = (): Node => {
    const box = document.createElement('span');
    box.innerHTML = '<svg aria-hidden="true" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m2 4 4 4 4-4"/></svg>';
    return box.firstChild!;
  };
  const heading = (label: string, total: number): HTMLElement => element('div', 'group-title is-place', element('b', '', label), String(total));
  const note = (label: string): HTMLElement => element('p', 'list-note', label);
  function door(label: string, action: () => void): void {
    const button = option('list-more is-door', label, action, label);
    button.append(chevron());
    list.append(button);
  }
  // A folded group. A search shows it open.
  function foldable(key: 'docs' | 'places', label: string, total: number, searching: boolean, rows: () => HTMLElement[]): HTMLElement[] {
    if (searching) return [heading(label, total), ...rows()];
    const title = `${label} ${total}`;
    const button = option('list-more', title, () => { unfolded[key] = !unfolded[key]; render(); }, title);
    button.disabled = false;
    button.setAttribute('aria-expanded', String(unfolded[key]));
    button.append(chevron());
    return unfolded[key] ? [button, ...rows()] : [button];
  }

  function placeRow(row: PlaceRow, search: string): HTMLButtonElement {
    const { place, changes, hits } = row;
    const path = placeOfPath(search, places);
    const changed = changes?.status === 'ok' ? changes.documents : [];
    const lead = hits[0] ?? changed[0];
    const age = placeAge(locale, placeTime(place, changes), Date.now());
    const older = changed.some((entry) => entry.originalNewer === true);
    const first = element('span', 'row-line', element('span', 'document-filename grow', shortPlaceName(place.name)), element('small', 'end', age));
    let summary = '';
    if (!changes) summary = words('checking');
    else if (changes.status !== 'ok') summary = words('unknown');
    else if (lead) {
      const count = changed.length > 1
        ? `${hits.length ? words('documentHits', { n: changed.length, m: hits.length }) : words('documentCount', { n: changed.length })} · ` : '';
      summary = `${count}${lead.title || lead.fileName}`;
    } else if (changes.sharedChanged) summary = words('sharedChanged');
    const second = element('span', 'row-line', element('span', 'document-title grow', summary));
    if (older) second.append(element('span', 'old-tag end', words('originalNewer')));
    const label = [place.name, summary, age, older ? words('originalNewer') : ''].filter(Boolean).join(' · ');
    const button = option('document-button place-row', label, () => {
      void enterPlace(place.name, (catalog) => {
        if (path) return documentOfPath(path.path, catalog.documents)?.id ?? null;
        return hits.length === 1 ? hits[0]!.id : null;
      });
    }, first, ...(summary || older ? [second] : []));
    button.dataset.place = place.name;
    button.setAttribute('aria-current', String(place.name === placeOf(loadedDocumentId)));
    return button;
  }

  function renderPicker(): { shown: number; total: number } {
    const searching = searchWords(placeQuery).length > 0;
    const groups = groupPlaces(places, placeChanges, placeQuery);
    const rows = (entries: PlaceRow[]) => (): HTMLElement[] => entries.map((entry) => placeRow(entry, placeQuery));
    if (searchWords(placeQuery).every((word) => `${words('original')} original`.toLowerCase().includes(word))) {
      const original = option('document-button place-row', `${words('original')} · ${words('originalHelp')}`, () => { void enterOriginal(); },
        element('span', 'row-line', element('b', 'grow', words('original')), element('small', 'end', words('originalHelp'))));
      original.setAttribute('aria-current', String(placeOf(loadedDocumentId) === null));
      list.append(original);
    }
    if (placesState !== 'ok' && placesState !== 'idle') {
      list.append(note(words(placesState === 'denied' ? 'denied' : placesState === 'noGit' ? 'noGit' : 'checkFailed')));
      door(words('retry'), () => { void refreshPlaces(); });
    }
    if (groups.changed.length) list.append(heading(words('changedGroup'), groups.changed.length), ...rows(groups.changed)());
    if (groups.checking.length) list.append(heading(words('checkingGroup'), groups.checking.length), ...rows(groups.checking)());
    if (groups.quiet.length) list.append(...foldable('places', words('quietGroup'), groups.quiet.length, searching, rows(groups.quiet)));
    const shown = groups.changed.length + groups.checking.length + groups.quiet.length;
    if (searching && !shown) list.append(note(`${words('noPlaces')} ${words('noPlacesHelp')}`));
    return { shown, total: places.length };
  }

  async function enterOriginal(): Promise<void> {
    if (!idleForPlaces()) return;
    if (placeOf(loadedDocumentId) !== null) {
      barFolder = null; listPlace = null; showSide('docs');
      await switchPlace(null);
      barFolder = null; render();
      return;
    }
    barFolder = null; listPlace = null; showSide('docs');
  }

  function documentButton(entry: HtmlViewerDocument, parts: { file: HtmlViewerTextPart[]; title: HtmlViewerTextPart[] }, duplicate: boolean,
    older = false): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'document-button';
    button.setAttribute('role', 'option');
    button.setAttribute('aria-selected', 'false');
    button.disabled = openPending || actionPending || capturePending || !!confirmation || scopeMismatch || !actionToolName || placeBusy;
    if (entry.fileName) button.append(textLine('document-filename', parts.file));
    const title = textLine('document-title', parts.title);
    const tag = older ? words('originalNewer') : '';
    if (tag) {
      title.classList.add('grow');
      button.append(element('span', 'row-line', title, element('span', 'old-tag end', tag)));
    } else button.append(title);
    const directory = duplicate ? entry.relativeDirectory : undefined;
    if (directory) {
      const line = element('span', 'document-directory', directory);
      line.title = directory;
      button.append(line);
    }
    const fullName = [entry.fileName, entry.title, directory, tag].filter(Boolean).join(' — ');
    button.title = fullName;
    button.setAttribute('aria-label', fullName);
    button.setAttribute('aria-current', entry.id === selectedId ? 'true' : 'false');
    button.dataset.documentId = entry.id;
    return button;
  }

  function renderPlaceDocuments(catalog: PlaceCatalog): { shown: number; total: number } {
    const result = searchHtmlViewerDocuments(catalog.documents, query);
    const searching = query.trim().length > 0;
    const rows = (items: typeof result.items) => (): HTMLElement[] => items.map((item) => documentButton(
      item.document, { file: item.fileNameParts, title: item.titleParts }, item.duplicateFileName,
      item.document.originalNewer === true));
    const own = result.items.filter((item) => item.document.changed === true);
    const rest = result.items.filter((item) => item.document.changed !== true);
    const anyChanged = catalog.documents.some((entry) => entry.changed === true);
    if (catalog.sharedChanged) list.append(note(words('sharedChanged')));
    if (searching && !result.matchingCount) list.append(note(words('noMatch')));
    else if (catalog.status !== 'ok') {
      list.append(note(words(catalog.status === 'pending' ? 'checking' : 'changesUnknown')), heading(words('folderGroup'), result.items.length), ...rows(result.items)());
    } else {
      if (own.length) list.append(heading(words('ownGroup'), own.length), ...rows(own)());
      else if (!searching && !anyChanged) list.append(note(words('noneChanged')));
      if (rest.length) list.append(...foldable('docs', words(anyChanged ? 'restGroup' : 'folderGroup'), rest.length, searching, rows(rest)));
    }
    return { shown: result.matchingCount, total: result.totalCount };
  }

  // A search of the documents may be for one that is in a work folder: a pasted path, or a name a checked folder changed.
  // It adds one row that goes there; folders are never mixed into the list.
  function renderDoors(found: number): void {
    if (!query.trim() || placesState !== 'ok') return;
    const path = placeOfPath(query, places);
    if (path) {
      list.append(note(words('fromPath')));
      door(words('openIn', { name: shortPlaceName(path.place.name) }), () => {
        void enterPlace(path.place.name, (catalog) => documentOfPath(path.path, catalog.documents)?.id ?? null);
      });
      return;
    }
    const elsewhere = groupPlaces(places, placeChanges, query).changed
      .filter((row) => row.place.name !== listPlace && row.changes && row.changes.documents.length > 0).length;
    if (!elsewhere) return;
    if (!found) list.append(note(words(listPlace === null ? 'notInOriginal' : 'notInFolder')));
    const search = query;
    door(words('alsoIn', { n: elsewhere }), () => openPicker(search));
  }

  function renderPlaceBar(): void {
    const shown = placeOf(loadedDocumentId);
    const folder = shown ?? barFolder;
    const visible = folder !== null || (placesState !== 'idle' && placesState !== 'ok') || (placesState === 'ok' && places.length > 0);
    barPlace.hidden = !visible;
    barPlace.setAttribute('aria-label', words('barGroup'));
    barPlace.classList.toggle('is-single', folder === null);
    main.classList.toggle('has-places', visible);
    main.classList.toggle('has-folder', visible && folder !== null);
    topBar.classList.toggle('in-folder', shown !== null);
    placeMainLabel.textContent = words('original');
    placeFolder.hidden = folder === null;
    placeName.textContent = folder === null ? '' : shortPlaceName(folder);
    const mainLabel = words(shown === null ? 'viewingOriginal' : 'seeOriginal');
    const folderLabel = folder === null ? '' : words(shown === null ? 'seeFolder' : 'viewingFolder', { name: folder });
    placeMain.title = mainLabel; placeMain.setAttribute('aria-label', mainLabel);
    placeFolder.title = folderLabel; placeFolder.setAttribute('aria-label', folderLabel);
    // A hidden control marks nothing as current.
    if (visible) placeMain.setAttribute('aria-current', String(shown === null));
    else placeMain.removeAttribute('aria-current');
    if (folder !== null) placeFolder.setAttribute('aria-current', String(shown !== null));
    else placeFolder.removeAttribute('aria-current');
    const pickerOpen = !collapsed && sideMode === 'places';
    for (const [button, current] of [[placeMain, shown === null], [placeFolder, shown !== null]] as const) {
      if (current) button.setAttribute('aria-expanded', String(pickerOpen));
      else button.removeAttribute('aria-expanded');
      button.disabled = openPending || actionPending || capturePending || !!confirmation || scopeMismatch || placeBusy;
    }
  }
  const hostErrorText = (cause: AnnotationHostError): string => annotationHostMessage(cause.code, locale);
  const events = new AbortController();
  let generation = 0, captureGeneration = 0, capturePending = false, frameLoaded = false;
  // The Host binding of the screen. `boundAttempt` is the latest load this screen began; `activeView` is its committed view, the only
  // identity a capture may name. `loadSerial` counts loads, so each load begins a new generation at the Host.
  let loadSerial = 0;
  let boundAttempt: ViewAttempt | null = null;
  let activeView: BoundView | null = null;
  // The one candidate frame being prepared, and the open that owns it. It replaces the displayed frame only after it is ready.
  // `cancel` ends the wait the candidate is in, so a discarded candidate keeps no timer or listener.
  let candidate: { element: HTMLIFrameElement; request: number; cancel(): void } | null = null;
  // Whether the bridge is attached to the candidate (or to the frame promoted from it), so the detach must run.
  let candidateBridged = false;
  // The one capture request that currently hides the overlays. It exists only while that request is pending.
  let captureChromeOwner: object | null = null;
  // A read-only composition (an agent's captureFeedback) names itself just before it starts. The capture it requests takes that
  // origin at once, and only the composition that set it may clear it, so a late settlement cannot touch a newer request's origin.
  let captureOrigin: { readonly operation: number } | null = null;
  let readOnlyOperation = 0;
  // The origin of the capture in flight. It is read only while that capture is pending.
  let captureReadOnly = false;
  // The one capture request that currently hides the overlays. It exists only while that request is pending.
  // The feedback session belongs to one opened document. A refresh keeps it; a replacement ends it.
  let sessionDocumentId: string | null = null;
  let drawSerial = 0;
  let scopeMismatch = false;
  let hostContext: unknown;
  let support = { capture: false, append: false, binding: false };
  let deferredSelection: CallToolResult | null = null;
  let replacementIdentity: string | null = null;
  let confirmation: { revision: number; identity: string; resolve(value: boolean): void; external: CallToolResult | null } | null = null;
  let lastDirty: boolean | undefined;
  let observedTransfer: AnnotationTransfer | null = null;
  // The payload token names one Host request. Ownership checks compare the document identity; the Host keys each request itself.
  const identityKey = (id: AnnotationSessionIdentity): string => JSON.stringify([id.contextId, id.sessionId, id.sourceId, id.revision, id.modelRevision]);
  // The session identity is bound to the App scope only: a refresh keeps the same feedback session.
  const contextKey = (): string => JSON.stringify([scope.workspace, scope.threadId, scope.instanceId]);
  const host = createAnnotationHost(app, {
    current: id => !disposed && !scopeMismatch && support.append && session.snapshot()?.identity.contextId === contextKey()
      && identityKey(session.snapshot()!.identity) === identityKey(id),
    onError: cause => { setError(hostErrorText(cause)); showTransferRetry(); },
  });
  const session = createAnnotationSessionController(annotationMount, {
    exportOptions: { maxBytes: APPEND_PNG_LIMIT },
    capture: (identity, signal) => captureForTransfer(identity, signal),
    // An unresolved append of this identity retries its exact request; no new capture is made for it.
    awaitingAppend: identity => host.unresolved(identity),
    transferBlockedReason: text('appendUnavailable'),
    locale,
    locate: (point, bounds) => locatePlacement(point, bounds),
    append: async input => {
      try { return await host.append(input); }
      catch (cause) {
        if (!disposed) { setError(cause instanceof AnnotationHostError ? hostErrorText(cause) : text('transferUnconfirmed')); showTransferRetry(); }
        throw cause;
      }
    },
    onChange: snapshot => {
      if (disposed) return;
      publisher.markChanged();
      handoffOpenNotes(snapshot);
      // session.transfer() returns the live operation (a cancelled one is detached), so each new operation is observed once.
      if (snapshot?.busy) {
        const operation = session.transfer();
        if (operation !== observedTransfer) {
          observedTransfer = operation;
          void operation.result.then(result => {
            const latest = session.snapshot();
            if (disposed || !latest || !result.identity || identityKey(result.identity) !== identityKey(latest.identity)) return;
            if (result.status === 'export-failed') setError(exportFailureText(result.error));
            else if (result.status === 'capture-failed') setError(captureFailureText(result.error));
            else if (result.status === 'append-failed' && result.error instanceof AnnotationHostError) setError(hostErrorText(result.error));
            // A verified acknowledgement supersedes an earlier refusal or timeout notice. Nothing unresolved can remain after it.
            else if (result.status === 'acknowledged') setError(null);
          });
          void operation.settled.then(() => { if (observedTransfer === operation) observedTransfer = null; });
        }
      }
      reportDirty(snapshot);
      // Opinion counts follow the live session without any capture, and a new mark asks the bridge to measure its pin.
      render(); scheduleObservation();
    },
  });
  function handoffOpenNotes(snapshot: ReturnType<typeof session.snapshot>): void {
    const documentId = snapshot?.model.source.metadata.documentId;
    if (!snapshot || documentId === undefined || documentId === null || documentId !== loadedDocumentId
      || documentId !== selectedId || documentId !== hostSelectedDocumentId || deferredSelection !== null
      || loadedDocumentVersion === null || actionToolName === null || !scope.instanceId) return;
    const notes = snapshot.model.content.notes.map(({ id, number, text: noteText }) => ({ id, number, text: noteText }));
    const signature = JSON.stringify(['ready', scope.instanceId, documentId, loadedDocumentName, loadedDocumentVersion, placeOf(documentId), notes]);
    if (signature === handedOffNotesSignature) return;
    void queueOpenNotes({
      documentId, documentName: loadedDocumentName ?? '', place: placeOf(documentId) ?? '', documentVersion: loadedDocumentVersion,
      status: 'ready', notes,
    }, signature, true);
  }
  // A switch or confirmed discard invalidates the agent-facing record, while the editor may keep parked notes for this window.
  function invalidateOpenNotes(documentId: string): Promise<boolean> {
    if (loadedDocumentId !== documentId || loadedDocumentVersion === null || actionToolName === null || !scope.instanceId) {
      return Promise.resolve(true);
    }
    const signature = JSON.stringify(['discarded', scope.instanceId, documentId, loadedDocumentName, loadedDocumentVersion, placeOf(documentId)]);
    return queueOpenNotes({
      documentId, documentName: loadedDocumentName ?? '', place: placeOf(documentId) ?? '', documentVersion: loadedDocumentVersion,
      status: 'discarded', notes: [],
    }, signature, false);
  }
  function queueOpenNotes(
    value: { documentId: string; documentName: string; place: string; documentVersion: string; status: 'ready' | 'discarded'; notes: Array<{ id: string; number: number; text: string }> },
    signature: string,
    requireLoaded: boolean,
  ): Promise<boolean> {
    if (signature === handedOffNotesSignature) return openNotesHandoff.then(() => true);
    handedOffNotesSignature = signature;
    wakeNotesRetry?.();
    const nextRevision = (): number => {
      openNotesRevision = Math.max(Date.now() * 1_000, openNotesRevision + 1);
      return openNotesRevision;
    };
    const toolName = actionToolName;
    // Calls stay serial, and the latest snapshot subsumes any older one waiting in this queue.
    const superseded = (): boolean => disposed || handedOffNotesSignature !== signature
      || (requireLoaded && (loadedDocumentId !== value.documentId || selectedId !== value.documentId
        || hostSelectedDocumentId !== value.documentId || deferredSelection !== null));
    const send = async (input: JsonObject): Promise<'stored' | 'outdated' | 'notAllowed'> => {
      const result = await queuedAppCall(() => callLocalAction(app, toolName!, 'setOpenNotes', input));
      if (result.isError) {
        if (result._meta?.errorCode === PC_RUN_REFUSED_CODE) return 'notAllowed';
        throw new Error('OPEN_NOTES_HANDOFF_FAILED');
      }
      const envelope = result.structuredContent;
      const projected = isRecord(envelope) && isRecord(envelope.result) ? envelope.result : envelope;
      return isRecord(projected) && projected.accepted === false ? 'outdated' : 'stored';
    };
    // Without the PC permission nothing can be stored or read. A discard then has nothing left to do here: the Host drops the
    // record when the document changes. Finished notes that did not arrive are still a failure. An empty record loses nothing,
    // unless an earlier record may still hold text: then it is sent again at the next occasion, without a message.
    const notAllowed = (): boolean => {
      if (value.status === 'ready') {
        if (value.notes.length > 0) throw new Error('OPEN_NOTES_HANDOFF_FAILED');
        if (handedOverNotes && handedOffNotesSignature === signature) handedOffNotesSignature = '';
        return false;
      }
      if (handedOffNotesSignature === signature) handedOffNotesSignature = '';
      return true;
    };
    // The first revisions are taken now, in the order the hand-overs were asked for. A repeat takes new ones.
    let revisions: [number, number] | null = [nextRevision(), nextRevision()];
    // A discard is not repeated: a document switch waits for it, and the Host already refuses reads of the document left.
    const delays = value.status === 'ready' ? NOTES_RETRY_DELAYS_MS : [];
    const queued = openNotesHandoff.then(async () => {
      if (toolName === null) return false;
      for (let attempt = 0; !superseded(); attempt += 1) {
        const [pendingRevision, finalRevision]: [number, number] = revisions ?? [nextRevision(), nextRevision()];
        revisions = null;
        try {
          // Only notes are announced as pending first. The App refuses that for a document the Host has left, and a discard
          // must still go through then.
          if (value.status === 'ready') {
            const pendingInput = { ...value, status: 'pending', notes: [], noteRevision: pendingRevision } as unknown as JsonObject;
            const marked = await send(pendingInput);
            if (marked !== 'stored') return marked === 'notAllowed' && notAllowed();
          }
          // A newer edit or selection may have arrived while the pending marker was stored. Its own handoff follows in the queue.
          if (superseded()) return false;
          // Set before the answer: a record whose answer is lost may still have been stored.
          if (value.notes.length > 0) handedOverNotes = true;
          const stored = await send({ ...value, noteRevision: finalRevision } as unknown as JsonObject);
          if (stored === 'stored' && value.notes.length === 0) handedOverNotes = false;
          return stored === 'notAllowed' ? notAllowed() : stored === 'stored';
        } catch (cause) {
          const delay = delays[attempt];
          if (delay === undefined) throw cause;
          if (superseded()) return false;
          await new Promise<void>(resolve => {
            const timer = setTimeout(resolve, delay);
            wakeNotesRetry = () => { clearTimeout(timer); resolve(); };
          });
          wakeNotesRetry = null;
        }
      }
      return false;
    }).catch(() => {
      if (!disposed && handedOffNotesSignature === signature) {
        handedOffNotesSignature = '';
        setError(text('notesHandoffFailed'));
        render();
      }
      return false;
    });
    openNotesHandoff = queued.then(() => undefined);
    return queued;
  }
  // Replacing a document ends its session: the marks and drafts go with it, after the caller confirmed.
  function releaseSession(): void {
    dropSession();
    bridge.detach();
  }
  // Ends the session of the document it replaces, and leaves the bridge alone: a promotion calls this while the bridge already
  // belongs to the candidate that is about to show.
  function dropSession(): void {
    session.discard();
    sessionDocumentId = null; watchedKey = ''; blockedState = undefined;
    publisher.flushNow();
  }
  // The bridge serves one connection per iframe load. Its readings only place marks on screen; nothing here grants capture.
  const bridge: DocumentBridge = createDocumentBridge({ target: window });
  let observing = 0, watchedKey = '', blockedState: boolean | undefined, placementInFlight = false;
  // Observation and placement can both replace the producer's watched set. Serialize them, and pause observations from the
  // moment a probe starts until its anchor has been accepted and sampled so an older model snapshot cannot release that anchor.
  let watchQueue: Promise<void> = Promise.resolve();
  function watchInOrder(anchorIds: string[]): ReturnType<typeof bridge.watch> {
    const request = watchQueue.then(() => bridge.watch(anchorIds));
    watchQueue = request.then(() => undefined, () => undefined);
    return request;
  }
  function pushObservation(): void {
    observing = 0;
    // A bridge change after teardown has no screen to report to: the session it would update is already destroyed.
    if (disposed) return;
    session.observe(bridge.latestView(), bridge.measurement());
    syncWatch();
    const blocked = bridge.status !== 'ready';
    if (blocked !== blockedState) { blockedState = blocked; refreshTransfer(); if (!blocked) publisher.kick(); }
    // Every reading is a view change: scroll, resize, a new connection or a lost one. The publisher decides when it is sent.
    publisher.viewChanged();
  }
  function scheduleObservation(): void { if (!observing) observing = requestAnimationFrame(pushObservation); }
  // A new mark's placement is the bridge's verified probe. Its anchor is watched, and the placement is returned only after a sample
  // newer than the watch: the first reading of the mark is never taken from before the watch took effect.
  async function locatePlacement(point: Point, bounds: Rect): Promise<LocateResult> {
    placementInFlight = true;
    let placed = false;
    try {
      // A watch replacement sent before this probe may still release its result. Let it settle before the producer creates a new
      // anchor; while placementInFlight is true, pushObservation cannot start another replacement from the old model.
      await watchQueue;
      const outcome = await bridge.probe(point, bounds);
      if (outcome.status !== 'placed') return { ok: false, reason: outcome.reason };
      const gen = outcome.gen;
      // Every verified anchor the document still holds stays watched. Provisional ink is intentionally not a producer anchor.
      const kept = markAnchors(gen);
      const anchorIds = [...new Set([...kept, outcome.anchorId])].sort();
      const before = bridge.sequence();
      const watch = await watchInOrder(anchorIds);
      if (watch.status === 'rejected') {
        if (watch.reason === 'unavailable') watchedKey = '';
        return { ok: false, reason: watch.reason };
      }
      // The probe's anchor can only be trusted after the replacement is accepted and a newer sample names it.
      watchedKey = anchorIds.join(',');
      if (watch.unknown.includes(outcome.anchorId)) return { ok: false, reason: 'unavailable' };
      if (!(await bridge.nextSample(before))) return { ok: false, reason: 'timeout' };
      placed = true;
      return { ok: true, view: outcome.view, place: { gen, layoutEpoch: outcome.layoutEpoch, anchorId: outcome.anchorId, rect: outcome.rect } };
    } finally {
      placementInFlight = false;
      // On failure the candidate anchor is not in the model; restore the exact watched set for completed marks.
      if (!placed) syncWatch();
    }
  }
  // The anchors of this load's marks, notes and drawings alike: each is watched, so a mark on a target that moves is seen moving.
  function markAnchors(gen: number): string[] {
    const content = session.snapshot()?.model.content;
    if (!content) return [];
    return [...content.notes.filter(note => note.place.verified !== false && note.place.gen === gen).map(note => note.place.anchorId),
      ...content.drawings.filter(drawing => drawing.place.verified !== false && drawing.place.gen === gen).map(drawing => drawing.place.anchorId)];
  }
  // Watches the anchors of this load's marks so their pins and regions are measured. A note still being written keeps its verified anchor,
  // so the watch is not released before Done. Anchors from an earlier load are not watched.
  function syncWatch(): void {
    if (placementInFlight) return;
    const snapshot = session.snapshot(), gen = bridge.measurement()?.gen;
    if (!snapshot || gen === undefined) return;
    const pending = snapshot.model.pending, reserved = pending?.kind === 'note' && pending.place?.gen === gen ? [pending.place.anchorId] : [];
    const ids = [...new Set([...markAnchors(gen), ...reserved])].sort();
    const key = ids.join(',');
    if (key === watchedKey) return;
    watchedKey = key;
    void watchInOrder(ids).then(outcome => {
      // The bridge no longer trusts its record of held anchors. Re-sync the same set so the held subset is watched again.
      if (outcome.status === 'rejected' && outcome.reason === 'unavailable' && watchedKey === key) watchedKey = '';
    });
  }
  bridge.subscribe(scheduleObservation);
  // The feedback summary reaches the Host through the App's own model context: counts and bounded placement, never text, pixels or
  // points. The publisher owns the timing; each trigger in this screen only says that the state may have changed. It makes no capture
  // call, so a missing or refused write never blocks drawing, drafts or Add to chat.
  const publisher = createFeedbackSummaryPublisher({
    build: asOf => feedbackContextPayload(asOf),
    send: payload => app.updateModelContext({ structuredContent: media.redact({ ...payload }, activeMedia) }),
    available: () => connected && !disposed && !!app.getHostCapabilities?.()?.updateModelContext,
  });
  // The summary of the document this screen holds. A view that is not open or not measured leaves its marks uncertain, not zero.
  function feedbackContextPayload(asOf: string): FeedbackContextPayload {
    const snapshot = session.snapshot();
    if (!snapshot || sessionDocumentId === null) return closedPayload(asOf);
    // An unfinished note, description or gesture is a flag only: its text is never published.
    const unfinishedInput = snapshot.noteDraft !== null || snapshot.descriptionDraft !== snapshot.model.content.description || snapshot.model.pending !== null;
    try {
      return summaryPayload(buildFeedbackSummary({ model: snapshot.model, measurement: bridge.measurement(),
        open: frameDocument !== null && frameHasDocument(), modelRevision: snapshot.identity.modelRevision, asOf }), unfinishedInput);
    } catch {
      return closedPayload(asOf);
    }
  }
  // Every removal of the document also ends its map session, so a late map reply cannot reach the next document.
  function unloadFrame(): void {
    discardCandidate(false);
    if (activeMedia !== null) {
      media.dispose(activeMedia);
      activeMedia = null;
    }
    releaseBinding();
    frameDocument = null;
    frame.removeAttribute('src');
    frame.removeAttribute('srcdoc');
    publisher.viewChanged();
  }
  // The Host's view of this screen ends now: no capture may name it again, and the attempt is released. A refused or late release
  // changes nothing on screen, so its failure is ignored.
  function releaseBinding(): void {
    const attempt = boundAttempt;
    boundAttempt = null;
    activeView = null;
    invalidateCapture();
    if (attempt) void releaseView(app, attempt).catch(() => undefined);
  }
  // Removes the candidate the open owned, and stops the bridge if it was attached to it. `restore` re-attaches the displayed frame
  // so a refused or failed open leaves the visible document measured again, under a new generation, instead of unmeasured. Its
  // positions are gone with the old connection, so the marks wait to be placed again rather than showing stale places.
  function discardCandidate(restore: boolean): void {
    if (candidateMedia !== null) {
      media.dispose(candidateMedia);
      candidateMedia = null;
    }
    const stale = candidate;
    candidate = null;
    if (!stale) return;
    stale.cancel();
    stale.element.remove();
    if (!candidateBridged) return;
    candidateBridged = false;
    bridge.detach();
    if (restore && frameDocument !== null && frameHasDocument()) bridge.attach(frame, frameDocument.documentId, frameDocument.documentEpoch);
  }
  // A candidate is a second frame in the place of the displayed one. It is laid out at the same size but never shown, focused or
  // clicked. It loads the srcdoc the App built, and only its own load lets the bridge attach. Readiness is the bridge's ready with
  // the epoch this srcdoc was built with, so a message that merely names the document is not enough.
  // It resolves with the candidate when it is ready; it returns null when its open was superseded or the candidate was discarded
  // (its owner has cleaned up); and it throws CANDIDATE_FAILED when the current open's candidate did not load or answer in time.
  async function showCandidate(request: number, documentId: string, view: DocumentView, isCurrent: () => boolean): Promise<HTMLIFrameElement | null> {
    discardCandidate(false);
    const element = document.createElement('iframe');
    element.setAttribute('sandbox', 'allow-scripts');
    element.className = 'viewer-candidate';
    element.setAttribute('inert', '');
    element.setAttribute('aria-hidden', 'true');
    element.title = entryOf(documentId)?.title ?? text('select');
    element.srcdoc = view.srcdoc;
    candidateMedia = mediaRecords.get(view) ?? null;
    if (candidateMedia !== null) candidateMedia.element = element;
    const cancelled = new AbortController();
    candidate = { element, request, cancel: () => cancelled.abort() };
    frame.before(element);
    // A candidate that is no longer the one this open owns was discarded, so nothing of it is left to clean up.
    const owned = (): boolean => candidate?.element === element;
    const loaded = await waitUntil(cancelled.signal, done => {
      const onLoad = (): void => done(true);
      const timer = window.setTimeout(() => done(false), CANDIDATE_LOAD_MS);
      element.addEventListener('load', onLoad, { once: true });
      return () => { window.clearTimeout(timer); element.removeEventListener('load', onLoad); };
    });
    if (!owned()) return null;
    if (!isCurrent()) { discardCandidate(false); return null; }
    if (!loaded) failCandidate();
    candidateBridged = true;
    bridge.attach(element, documentId, view.documentEpoch);
    // The bridge's answer for this frame: ready with its epoch, or a refusal. Its own ready window bounds the wait.
    const ready = await waitUntil(cancelled.signal, done => {
      const check = (): void => {
        if (!isCurrent()) done(false);
        else if (bridge.status === 'ready') done(true);
        else if (bridge.status === 'unavailable' || bridge.status === 'idle') done(false);
      };
      const timer = window.setInterval(check, CANDIDATE_POLL_MS);
      const unsubscribe = bridge.subscribe(check);
      check();
      return () => { window.clearInterval(timer); unsubscribe(); };
    });
    if (!owned()) return null;
    if (!isCurrent()) { discardCandidate(false); return null; }
    if (!ready) failCandidate();
    return element;
  }
  // The current open's candidate failed. Only the candidate goes: the displayed document keeps its place, its opinions and its
  // title, and its measurement is restored. The open reports the failure with an explicit Retry.
  function failCandidate(): never {
    discardCandidate(true);
    throw new ReadFailure('CANDIDATE_FAILED');
  }
  // The candidate becomes the one displayed frame. Only now does the previous document leave the page, and only now does the
  // document it replaces lose its session. A failed or superseded open therefore keeps what the person sees and has written.
  function promoteCandidate(element: HTMLIFrameElement, documentId: string, view: DocumentView, park: boolean): void {
    if (sessionDocumentId !== documentId) {
      if (park && sessionDocumentId !== null && session.snapshot()?.dirty) { session.park(sessionDocumentId); sessionDocumentId = null; watchedKey = ''; blockedState = undefined; }
      else dropSession();
    }
    replacementIdentity = null; deferredSelection = null;
    generation++;
    invalidateCapture();
    const previous = frame;
    frame = element;
    // The promoted view's media record now belongs to the displayed frame; the record it replaces stops renewing and forgets its URLs.
    const promoted = mediaRecords.get(view) ?? null;
    if (activeMedia !== null) media.dispose(activeMedia);
    if (candidateMedia !== null && candidateMedia !== promoted) media.dispose(candidateMedia);
    activeMedia = promoted;
    candidateMedia = null;
    if (activeMedia !== null) {
      activeMedia.element = element;
      media.schedule(activeMedia);
    }
    previous.remove();
    candidate = null;
    element.id = 'viewer-frame';
    element.classList.remove('viewer-candidate');
    element.removeAttribute('inert');
    element.removeAttribute('aria-hidden');
    frameDocument = { documentId, documentEpoch: view.documentEpoch };
    frameLoaded = true;
    // The candidate's own load was the one this promotion waited for. Any later load of the shown frame is a reload by its document.
    element.addEventListener('load', () => displayedFrameReloaded(element));
    watchedKey = '';
    ensureSession(documentId);
  }
  // The shown frame loads again only when its document navigates or reloads by itself. Its producer, measurement and view then belong
  // to a page this screen did not approve, so they end here: the opinions stay, and Retry shows the document again. A load while an
  // open is in flight is that open's business, since the open replaces or keeps the frame when it settles.
  function displayedFrameReloaded(element: HTMLIFrameElement): void {
    if (disposed || openPending || element !== frame || frameDocument === null || !frameHasDocument()) return;
    bridge.detach();
    releaseBinding();
    frameLoaded = false;
    refreshTransfer();
    offerViewRetry(text('documentReloaded'));
    render();
    publisher.viewChanged();
  }
  // A view that is not connected keeps its document, its opinions and an explicit Retry that connects it again.
  function offerViewRetry(message: string): void {
    setError(message);
    retryOpen.hidden = false;
    retryOpen.textContent = text('retry');
  }
  // The frame shows a document exactly when it holds the srcdoc the App built for it.
  function frameHasDocument(): boolean {
    return frame.hasAttribute('srcdoc');
  }
  function allowReplacement(): boolean {
    const snapshot = session.snapshot();
    return !snapshot?.dirty || replacementIdentity === identityKey(snapshot.identity);
  }
  async function finishConfirmation(result: CallToolResult): Promise<boolean> {
    const pending = confirmation, next = readProjection(result);
    const expected = pending?.external ? readProjection(pending.external) : projection;
    if (!pending || !next || pending.external !== deferredSelection || result.isError || next.state.error || next.instanceId !== scope.instanceId
      || (projection && next.revision < projection.revision)
      || (expected && next.revision < expected.revision)
      || next.state.documentId !== expected?.state.documentId
      || next.state.documentName !== expected?.state.documentName) return false;
    if (pending.external) deferredSelection = result;
    else projection = next;
    const valid = session.snapshot() && identityKey(session.snapshot()!.identity) === pending.identity;
    const documentId = valid ? loadedDocumentId : null;
    const invalidated = documentId === null || await invalidateOpenNotes(documentId);
    if (confirmation !== pending) return true;
    confirmation = null;
    if (!invalidated) {
      replacementIdentity = null;
      pending.resolve(false);
      setError(text('notesHandoffFailed')); render();
      return true;
    }
    replacementIdentity = valid ? pending.identity : null;
    pending.resolve(!!valid); render(); return true;
  }
  // Of the ways a question can fail, only a missing permission is named as the reason a link did not open.
  function noteRefusedQuestion(code: unknown): void {
    if (typeof code === 'string' && reasonOfCode(code) === 'permission') openErrorCode = code;
  }
  async function confirmReplacement(): Promise<boolean> {
    if (!session.snapshot()?.dirty) { replacementIdentity = null; return true; }
    if (confirmation || !projection || !actionToolName || scopeMismatch || host.unresolved() || session.snapshot()?.busy) {
      setError(text('transferCheckFirst')); return false;
    }
    const button = projection.buttons.find(button => button.id === 'confirmDiscard' && button.enabled && button.confirmation === 'native');
    if (!button) { setError(text('discardUnsupported')); return false; }
    return new Promise<boolean>(resolve => {
      const pending = { revision: projection!.revision, identity: identityKey(session.snapshot()!.identity), resolve, external: deferredSelection };
      confirmation = pending; render();
      void queuedAppCall(() => callLocalAction(app, actionToolName!, 'confirmDiscard', {})).then(async result => {
        if (disposed || confirmation !== pending) return;
        if (actionIsPending(result)) { setError(text('discardPending')); render(); return; }
        if (!await finishConfirmation(result)) {
          // Only the person's "no" keeps the notes by choice. Anything else is a question that was not answered.
          if (actionWasCancelled(result)) { keptNotes = true; setError(text('changeCancelled')); }
          else { noteRefusedQuestion(result._meta?.errorCode); setError(text('changeUnconfirmed')); }
          confirmation = null; resolve(false); render();
        }
      }).catch(cause => {
        if (confirmation !== pending) return;
        if (isRecord(cause) && cause.code === -32001) { setError(text('discardPending')); render(); return; }
        noteRefusedQuestion(isRecord(cause) ? cause.code : undefined);
        confirmation = null; resolve(false); setError(text('changeUnconfirmed')); render();
      });
    });
  }
  // A refresh reloads the same document and keeps every opinion and draft: nothing is replaced, so nothing needs confirming. Retry of
  // another document replaces the drafts of the shown one, so it asks again unless the confirmation still covers those drafts. A
  // failed open clears that confirmation, so Retry never refuses for lack of consent without asking the person.
  async function refreshDocument(): Promise<void> {
    if (capturePending || confirmation || scopeMismatch) return;
    const replacing = selectedId !== null && sessionDocumentId !== selectedId && !!session.snapshot()?.dirty;
    if (replacing && !allowReplacement() && !(await confirmReplacement())) return;
    assetCache.clear();
    await openSelected();
  }
  // The editor follows the host theme: applied when the context changes and when an editor is created.
  function applyEditorTheme(): void {
    const theme = isRecord(hostContext) ? hostContext.theme : null;
    if (session.element && (theme === 'light' || theme === 'dark')) session.element.dataset.theme = theme;
  }
  // The session is created when a document is opened. Its marks and drafts then live as long as this screen shows the document.
  function ensureSession(documentId: string): void {
    if (session.snapshot() && sessionDocumentId === documentId) return;
    // Notes set aside for this document at its place come back with it.
    lostNotes.delete(documentId);
    if (session.unpark(documentId)) {
      applyEditorTheme();
      sessionDocumentId = documentId;
      refreshTransfer(); render(); session.reflow();
      publisher.flushNow();
      return;
    }
    const metadata: CaptureMetadata = { sourceId: `doc-${++drawSerial}`, documentId,
      documentName: documentNameFromList(documentId, listingOf(documentId)), documentVersion: null };
    session.commitReplacement(session.prepare(metadata, contextKey()));
    // A feedback editor created after the host context arrived must follow the host theme too.
    applyEditorTheme();
    sessionDocumentId = documentId;
    refreshTransfer(); render(); session.reflow();
    publisher.flushNow();
  }
  // Add to chat needs the append transport on top of a capture. A read-only capture needs the capture alone.
  function transferBlock(): string | null {
    // The Host knows only original documents. A folder document's notes are never sent, so no original goes in its place.
    if (placeOf(loadedDocumentId) !== null) return words('notSendable');
    if (!support.append) return text('appendUnavailable');
    return captureBlock();
  }
  function captureBlock(): string | null {
    if (placeOf(loadedDocumentId) !== null) return words('notSendable');
    // An older Host has no binding at all, so an update is the only fix. A binding without a capture transport cannot capture here.
    if (!support.binding) return text('bindingUnavailable');
    if (!support.capture) return text('captureUnavailable');
    if (scopeMismatch) return text('scopeChangedTransfer');
    if (activeView === null) return text('viewNotBound');
    return bridge.status === 'ready' ? null : text('captureNoPosition');
  }
  // A block that appears while a capture is in flight (support lost, second load, scope) makes that capture obsolete now. A lost
  // append transport ends a person's transfer capture only: a read-only capture never appends, so it keeps running.
  function refreshTransfer(): void {
    const reason = transferBlock();
    session.setTransferAvailability(reason);
    if (captureBlock() !== null || (reason !== null && !(capturePending && captureReadOnly))) invalidateCapture();
  }
  // Add to chat captures the document view at the person's explicit request. The overlays leave the paint first; then the
  // document is frozen, the frozen view must match the reading taken just before (a heartbeat alone is not a change), and the
  // iframe box is captured. The freeze is thawed as soon as the capture settles. Nothing is exported from an unverified view.
  function captureForTransfer(identity: AnnotationSessionIdentity, signal: AbortSignal): Promise<AnnotationFrameLease> {
    // The origin belongs to the one capture its composition requests. A person's Add to chat never has one.
    const readOnly = captureOrigin !== null;
    captureOrigin = null;
    // Only the committed view of the displayed frame can be captured: a candidate, a superseded load or an unbound view has none.
    const bound = activeView;
    if (!support.capture || !bound || !frameLoaded || loadedDocumentId !== bound.documentId) {
      return Promise.reject(new AnnotationHostError('UI_CAPTURE_UNSUPPORTED'));
    }
    // An earlier delivery that is still unresolved blocks every new Add to chat capture, before any chrome is hidden or any request is
    // sent. The same identity never gets here: its retry reuses the exact request and payload. A read-only capture appends nothing.
    if (!readOnly && host.unresolved()) return Promise.reject(new AnnotationHostError('UI_DRAFT_BUSY'));
    const snapshot = session.snapshot();
    if (!snapshot || identityKey(snapshot.identity) !== identityKey(identity)) return Promise.reject(new AnnotationHostError('UI_CAPTURE_STALE'));
    if (bridge.status !== 'ready') return Promise.reject(new PlacementRefusal('captureNoPosition'));
    const stamp = contextKey(), request = ++captureGeneration;
    let owner: object | null = null, thaw: (() => void) | null = null;
    const current = (): boolean => {
      const latest = session.snapshot();
      return !disposed && !scopeMismatch && support.capture && (readOnly || support.append) && stamp === contextKey() && request === captureGeneration
        && activeView === bound && loadedDocumentId === bound.documentId && frameLoaded && !!latest && identityKey(latest.identity) === identityKey(identity);
    };
    const settle = (): void => {
      // The overlays return as soon as the request settles, before the export and append run. Only the owner releases them.
      if (owner) releaseCaptureChrome(owner);
      // A superseded or cancelled capture changes nothing else: only the current request clears the pending state and focus.
      if (disposed || request !== captureGeneration) return;
      capturePending = false; render();
      if (!signal.aborted) restoreFocusAfterCapture();
    };
    try {
      owner = holdCaptureChrome(); capturePending = true; captureReadOnly = readOnly; render();
      const work = (async (): Promise<AnnotationFrameLease> => {
        await flushPaint();
        const before = bridge.measurement();
        if (!current() || !before || !before.fresh) throw new PlacementRefusal(before ? 'captureStalePlace' : 'captureNoPosition');
        const outcome = await bridge.freeze();
        if (!outcome.valid) throw new PlacementRefusal(outcome.reason === 'unmeasured' ? 'captureNoPosition' : 'captureStalePlace');
        thaw = outcome.thaw;
        // The frozen sample must show the same view and layout the press was measured in. Only a real change refuses.
        const frozen = measurementFromSample(outcome.sample, before.gen, bridge.released());
        const same = frozen.layoutEpoch === before.layoutEpoch && frozen.view.x === before.view.x && frozen.view.y === before.view.y
          && frozen.view.width === before.view.width && frozen.view.height === before.view.height;
        if (!same) throw new PlacementRefusal('captureStalePlace');
        // The frame box must still be the box the view was measured in, or the capture would show a different area.
        const box = frame.getBoundingClientRect();
        if (Math.abs(box.width - outcome.view.width) > 1 || Math.abs(box.height - outcome.view.height) > 1 || !current()) {
          throw new PlacementRefusal('captureStalePlace');
        }
        const rect = { x: box.left, y: box.top, width: box.width, height: box.height };
        // The capture is requested within a second of the freeze. A change or a cancelled transfer ends the wait at once.
        const aborted = new Promise<never>((_, reject) => { signal.addEventListener('abort', () => reject(new AnnotationHostError('UI_CAPTURE_STALE')), { once: true }); });
        const invalidated = new Promise<never>((_, reject) => { void outcome.invalidated.then(() => reject(new PlacementRefusal('captureStalePlace'))); });
        const owned = await Promise.race([host.capture(bound, rect, current), invalidated, aborted]);
        return { identity, frame: owned.frame, view: outcome.view, measurement: frozen, requested: rect, release: owned.release };
      })();
      return work.finally(() => { thaw?.(); settle(); });
    } catch (error) {
      settle();
      return Promise.reject(error);
    }
  }
  // Two animation frames let the hidden overlays leave the paint. The 250 ms fallback bounds the wait when frames are throttled.
  // The first frame is requested synchronously, so an unavailable frame API fails the capture at once instead of hanging.
  function flushPaint(): Promise<void> {
    let done!: () => void;
    const frames = new Promise<void>(resolve => { done = resolve; });
    requestAnimationFrame(() => requestAnimationFrame(() => done()));
    let timer = 0;
    const fallback = new Promise<void>(resolve => { timer = window.setTimeout(resolve, 250); });
    return Promise.race([frames, fallback]).finally(() => window.clearTimeout(timer));
  }
  function holdCaptureChrome(): object {
    const owner = {};
    captureChromeOwner = owner; main.dataset.capturing = 'true';
    return owner;
  }
  function releaseCaptureChrome(owner: object): void {
    if (captureChromeOwner !== owner) return;
    captureChromeOwner = null; delete main.dataset.capturing;
  }
  // Hidden controls drop focus to the body. The drawing surface stays visible while drawing, so focus returns there.
  // With tools hidden, the always-visible tool restore control takes the focus instead, so the person can bring them back.
  function restoreFocusAfterCapture(): void {
    if (document.activeElement && document.activeElement !== document.body) return;
    session.focusStage();
  }
  function captureFailureText(cause: unknown): string {
    if (cause instanceof PlacementRefusal) return text(cause.key);
    return cause instanceof AnnotationHostError ? hostErrorText(cause) : text('captureUnconfirmed');
  }
  function exportFailureText(error: AnnotationExportError): string {
    if (error.code === 'BYTE_LIMIT') return text('transferTooLarge');
    return error.code === 'CAPTURE_AREA' ? text('captureAreaChanged') : error.message;
  }

  // The agent's read-only capture of the one loaded view. It is answered with one PNG and the full text of the same revision. It sends
  // nothing to the chat, acknowledges nothing and changes no state. It holds the same busy lock as Add to chat, and the overlays and the
  // lease return when its capture settles. A refusal changes nothing, so the view stays open with its marks and drafts.
  async function captureFeedbackForAgent(input: CaptureFeedbackInput, extra: { readonly signal: AbortSignal }): Promise<CallToolResult> {
    try {
      const { bound, composition } = startAgentComposition(input);
      // The Host ended the call (deadline, teardown or a closed transport): the composition ends, and its late result is not returned.
      const cancel = (): void => composition.cancel();
      if (extra.signal.aborted) cancel();
      else extra.signal.addEventListener('abort', cancel, { once: true });
      try {
        // The answer leaves the screen, so no signed URL may be in it: each one is replaced by its workspace path.
        return media.redact(await agentAnswer(await composition.result, input, bound), activeMedia);
      } finally {
        extra.signal.removeEventListener('abort', cancel);
      }
    } catch (cause) {
      return failureResult(refusalFor(cause));
    }
  }
  // The checks that decide before anything is captured. Each refusal names its stable code; none of them touches the marks or drafts.
  function startAgentComposition(input: CaptureFeedbackInput): { bound: BoundView; composition: AnnotationComposition } {
    if (disposed || scopeMismatch) throw new ViewCallRefusal('VIEW_NOT_OPEN');
    // An older Host or App without the binding or the capture transport is unsupported; the session stays intact.
    // A folder document has no Host view. Nothing is captured in its place.
    if (placeOf(loadedDocumentId) !== null) throw new ViewCallRefusal('VIEW_TOOL_UNAVAILABLE', 'UI_CAPTURE_UNSUPPORTED');
    if (!support.binding || !support.capture) throw new ViewCallRefusal('VIEW_TOOL_UNAVAILABLE', 'UI_CAPTURE_UNSUPPORTED');
    // A browser tab captures only through the person's own prompt. An agent request has no gesture, so no chooser is opened.
    if (captureRequiresActivation(app.getHostCapabilities?.())) throw new ViewCallRefusal('CAPTURE_ACTIVATION_REQUIRED', 'UI_CAPTURE_USER_ACTIVATION_REQUIRED');
    const snapshot = session.snapshot(), bound = activeView;
    if (!snapshot || !bound || sessionDocumentId === null || !frameLoaded || loadedDocumentId !== bound.documentId
      || sessionDocumentId !== bound.documentId) throw new ViewCallRefusal('VIEW_NOT_OPEN');
    if (openPending) throw new ViewCallRefusal('STALE');
    if (snapshot.model.source.metadata.documentId !== input.documentId) throw new ViewCallRefusal('SOURCE_MISMATCH');
    if (snapshot.identity.modelRevision !== input.expectedAnnotationRevision) throw new ViewCallRefusal('STALE');
    // A transfer, a composition or a capture in flight, or an open discard prompt, holds the view: the person's action comes first.
    if (snapshot.busy || capturePending || confirmation) throw new ViewCallRefusal('BUSY');
    // Unfinished input (a note being written, a description not applied, a gesture) is neither committed nor discarded here.
    if (snapshot.noteDraft?.trim() || snapshot.model.pending || snapshot.descriptionDraft !== snapshot.model.content.description) {
      throw new ViewCallRefusal('BUSY');
    }
    if (!annotationStatus(snapshot.model).canDeliver) throw new ViewCallRefusal('NO_FEEDBACK');
    // The origin is set for exactly the capture this composition requests. It is cleared by the capture, or after the first microtask
    // when the composition refused, and only by the operation that set it.
    const operation = ++readOnlyOperation;
    captureOrigin = { operation };
    const composition = session.composeFeedback({ documentId: input.documentId, modelRevision: input.expectedAnnotationRevision,
      timeoutMs: COMPOSE_TIMEOUT_MS });
    queueMicrotask(() => { if (captureOrigin?.operation === operation) captureOrigin = null; });
    return { bound, composition };
  }
  async function agentAnswer(outcome: AnnotationComposeResult, input: CaptureFeedbackInput, bound: BoundView): Promise<CallToolResult> {
    switch (outcome.status) {
      case 'composed': return feedbackResult(outcome.export, input, bound.documentVersion);
      case 'capture-failed': throw refusalFor(outcome.error);
      case 'export-failed': throw exportRefusal(outcome.error);
      case 'failed': throw refusalFor(outcome.error);
      case 'stale': throw new ViewCallRefusal('STALE');
      case 'source-mismatch': throw new ViewCallRefusal('SOURCE_MISMATCH');
      // A draft or a gesture still in progress is reported as busy: the composition does not commit it.
      case 'busy': case 'not-exportable': throw new ViewCallRefusal('BUSY');
      case 'no-session': throw new ViewCallRefusal('VIEW_NOT_OPEN');
      case 'capture-unavailable': throw new ViewCallRefusal('VIEW_TOOL_UNAVAILABLE', 'UI_CAPTURE_UNSUPPORTED');
      case 'timeout': case 'cancelled': throw new ViewCallRefusal('VIEW_CALL_TIMEOUT');
    }
  }
  // Every failure of the agent's capture ends in one stable refusal. An unknown failure is a failed capture, never a thrown error.
  function refusalFor(cause: unknown): ViewCallRefusal {
    if (cause instanceof ViewCallRefusal) return cause;
    if (cause instanceof AnnotationHostError) return captureRefusal(cause.code);
    if (cause instanceof PlacementRefusal) return new ViewCallRefusal(cause.key === 'captureNoPosition' ? 'NOT_VISIBLE' : 'STALE');
    return captureRefusal('UI_CAPTURE_FAILED');
  }
  // Every newer state (selection, open, scope, teardown, support or a second load) makes the pending capture obsolete. Its
  // overlays return at once, and its transfer is cancelled, so busy clears without waiting for a Host reply. Its late
  // settlement cannot unhide or refocus anything, and a reply that still arrives is released without export or append.
  function invalidateCapture(): void {
    const pending = capturePending;
    captureGeneration++; capturePending = false;
    if (captureChromeOwner) releaseCaptureChrome(captureChromeOwner);
    if (pending) observedTransfer?.cancel();
  }
  // The strip is in the way of nothing: the document and the feedback layer start below it.
  function renderEmbedNotice(): void {
    const key = embedded ? `${embedded.documentId}:${embedded.count}` : null;
    const shown = embedded !== null && embedded.documentId === loadedDocumentId && frameHasDocument() && key !== dismissedEmbed;
    embedNotice.hidden = !shown;
    viewerPanel.classList.toggle('has-embed-notice', shown);
    if (!shown) return;
    embedNoticeMessage.textContent = interpolate(text('iframesHidden'), { count: embedded!.count });
    embedNoticeClose.setAttribute('aria-label', text('closeNotice'));
    embedNoticeClose.title = text('closeNotice');
    spaceForEmbedNotice();
  }

  function spaceForEmbedNotice(): void {
    if (!embedNotice.hidden) viewerPanel.style.setProperty('--embed-notice-space', `${embedNotice.offsetTop + embedNotice.offsetHeight + 6}px`);
  }

  function setError(message: string | null, notice = false): void {
    error.classList.toggle('is-notice', notice);
    error.hidden = message === null;
    errorMessage.textContent = message ?? '';
    retryTransfer.hidden = true; retryTransfer.textContent = '';
    retryOpen.hidden = true;
    retryOpen.textContent = '';
    copyLink.hidden = true;
    copyLink.textContent = '';
    linkCopyAddress = null;
  }

  function showLinkNotice(message: string, copyAddress: string | null = null): void {
    setError(message);
    linkCopyAddress = copyAddress;
    copyLink.hidden = copyAddress === null;
    copyLink.textContent = copyAddress === null ? '' : text('copyLink');
  }

  function showTransferRetry(): void {
    retryTransfer.hidden = !host.unresolved();
    retryTransfer.textContent = retryTransfer.hidden ? '' : text('retryTransfer');
  }

  function applyListChrome(): void {
    main.classList.toggle('list-collapsed', collapsed);
    panel.hidden = collapsed;
    backdrop.hidden = collapsed;
    listToggle.setAttribute('aria-expanded', String(!collapsed));
    const shownName = selectedId === null ? '' : (selectedTitle.textContent ?? '').trim();
    const hasName = shownName !== '' && shownName !== text('select');
    barNoteLabel.textContent = text('stickyNote');
    listKeys.textContent = sideMode === 'places' ? words('help') : text('finderKeys');
    // The file name is not printed in the bar: it is the accessible name and the tooltip (the window title already shows it).
    const accessibleName = hasName ? `${text('findFile')} · ${shownName}` : text('findFile');
    listToggle.setAttribute('aria-label', accessibleName);
    listToggle.removeAttribute('title');
    barTip.textContent = hasName ? shownName : '';
    if (!hasName) hideBarTip();
    panelTitle.textContent = sideMode === 'places' ? words('picker')
      : listPlace === null ? text('documents') : shortPlaceName(listPlace);
    panelTitle.title = listPlace ?? '';
    panel.classList.toggle('is-places', sideMode === 'places');
    panelClose.setAttribute('aria-label', text('collapse'));
    panelClose.title = text('collapse');
    listRefresh.setAttribute('aria-label', text('refreshList'));
    listRefresh.title = text('refreshList');
  }

  function setPanelOpen(open: boolean): void {
    if (open === !collapsed) return;
    if (!collapsed) collapsedScroll = { scrollTop: list.scrollTop, scrollLeft: list.scrollLeft };
    collapsed = !open;
    applyListChrome();
    if (open) {
      list.scrollTop = collapsedScroll.scrollTop;
      list.scrollLeft = collapsedScroll.scrollLeft;
      activeDocumentIndex = 0;
      applyActiveDocument(true);
      searchInput.focus();
    } else {
      const opener = sideMode === 'places' && !barPlace.hidden
        ? (placeOf(loadedDocumentId) === null ? placeMain : placeFolder) : listToggle;
      if (sideMode === 'places') { sideMode = 'docs'; searchInput.value = query; render(); }
      opener.focus();
    }
  }

  // Tooltip with the current file name, just under the bar. Hover (mouse) and keyboard focus show it; Esc hides it.
  let tipPinned = false;
  function showBarTip(): void {
    if (barCollapsed || !(barTip.textContent ?? '')) return;
    barTip.hidden = false;
    const barBox = listToggle.getBoundingClientRect();
    const panelBox = panel.parentElement!.getBoundingClientRect();
    const left = Math.max(8, Math.min(barBox.left - panelBox.left, panelBox.width - barTip.offsetWidth - 8));
    barTip.style.left = `${left}px`;
  }
  function hideBarTip(): void { tipPinned = false; barTip.hidden = true; }

  // Collapse state is remembered per App instance in localStorage (the viewer has no persisted view state). Default is expanded.
  let barCollapsed = false;
  const collapseKey = (): string => `crewx.html-viewer.bar-collapsed:${scope.instanceId}`;
  function readCollapsed(): boolean {
    if (!scope.instanceId) return false;
    try { return window.localStorage.getItem(collapseKey()) === '1'; } catch { return false; }
  }
  function writeCollapsed(value: boolean): void {
    if (!scope.instanceId) return;
    try { if (value) window.localStorage.setItem(collapseKey(), '1'); else window.localStorage.removeItem(collapseKey()); } catch { /* storage unavailable: state stays in memory */ }
  }
  function setBarCollapsed(value: boolean, persist: boolean): void {
    barCollapsed = value;
    if (value) { setBarMenuOpen(false); hideBarTip(); }
    topBar.classList.toggle('is-collapsed', value);
    barToggle.setAttribute('aria-expanded', String(!value));
    if (persist) writeCollapsed(value);
    renderBarToggle();
  }
  function renderBarToggle(): void {
    const noteCount = session.snapshot()?.model.content.notes.length ?? 0;
    const count = noteCount === 1 ? text('stickyNoteOne') : noteCount > 1 ? text('stickyNotesCount').replace('{n}', String(noteCount)) : '';
    const label = barCollapsed ? `${text('expandBar')}${count ? ` · ${count}` : ''}` : text('collapseBar');
    barToggle.setAttribute('aria-label', label);
    barToggle.title = barCollapsed ? text('expandBar') : text('collapseBar');
    barMiniBadge.hidden = noteCount === 0;
    barMiniBadge.textContent = noteCount > 99 ? '99+' : String(noteCount);
  }

  function setBarMenuOpen(open: boolean): void {
    barMenu.hidden = !open;
    barMore.setAttribute('aria-expanded', String(open));
    if (open) {
      const first = menuOpinions.disabled ? menuTransfer.disabled ? menuMarks.disabled ? null : menuMarks : menuTransfer : menuOpinions;
      first?.focus({ preventScroll: true });
    }
  }

  // The shell title names only the committed document; an empty title lets the Host show the App name.
  function setShellTitle(name: string | null): void {
    const title = name ?? '';
    if (document.title !== title) document.title = title;
  }
  // The committed state names the document: an explicit null or an unsafe name shows none, and never falls back to the
  // listing. Only a legacy id-only state, which has no name key, takes the approved listing's basename.
  function committedDocumentName(documentId: string): string | null {
    const state = projection?.state;
    if (!state || state.documentId !== documentId) return null;
    if (state.documentName === undefined) return documentNameFromList(documentId, listingOf(documentId));
    return safeDocumentName(state.documentName);
  }

  function render(): void {
    if (disposed) return;
    renderEmbedNotice();
    document.documentElement.lang = locale;
    const picking = sideMode === 'places';
    const catalog = picking || listPlace === null ? null : placeCatalogs.get(listPlace) ?? null;
    const result = searchHtmlViewerDocuments(catalog ? catalog.documents : documents, query);
    const searching = (picking ? placeQuery : query).trim().length > 0;
    const quantity = locale === 'ko' ? '개' : ' documents';
    count.textContent = searching
      ? `${result.matchingCount} / ${result.totalCount}${quantity}`
      : `${result.totalCount}${locale === 'ko' ? '개' : ''}`;
    count.setAttribute('aria-label', `${result.matchingCount} / ${result.totalCount}${quantity}`);
    const searchCopy = picking ? words('search') : text('search');
    searchInput.placeholder = searchCopy;
    searchLabel.textContent = searchCopy;
    searchInput.setAttribute('aria-label', searchCopy);
    searchClear.setAttribute('aria-label', text('clearSearch'));
    searchClear.title = text('clearSearch');
    searchClear.hidden = (picking ? placeQuery : query).length === 0;
    listStatus.hidden = picking || catalog !== null || !documentsLoaded || result.matchingCount > 0
      || (searching && placeOfPath(query, places) !== null);
    const noResults = documents.length > 0 && result.matchingCount === 0;
    listStatusTitle.textContent = text(noResults ? 'noResults' : 'noDocuments');
    listStatusHelp.textContent = text('trySearch');
    listStatusHelp.hidden = !noResults;
    noResultsClear.textContent = text('clearSearch');
    noResultsClear.hidden = !noResults;
    // A selection the roots no longer list keeps the name of the document on screen, and never a different document's name.
    // The heading names the document on screen. A selection still opening keeps the displayed name until it is promoted.
    selectedTitle.textContent = (loadedDocumentId !== null
      ? documentNameFromList(loadedDocumentId, listingOf(loadedDocumentId)) ?? entryOf(loadedDocumentId)?.title ?? loadedDocumentName
      : (selectedId === null ? null : documentNameFromList(selectedId, listingOf(selectedId)) ?? entryOf(selectedId)?.title))
      ?? text('select');
    const shownPlace = placeOf(loadedDocumentId);
    if (shownPlace !== null) selectedTitle.textContent = `${selectedTitle.textContent} · ${shortPlaceName(shownPlace)}`;
    selectedTitle.title = selectedTitle.textContent;
    // A pending or failed selection keeps the previous name until its open commits or unloads the frame.
    setShellTitle(loadedDocumentId === null || loadedDocumentName === null ? null
      : shownPlace === null ? loadedDocumentName : `${loadedDocumentName} · ${shortPlaceName(shownPlace)}`);
    clearButton.setAttribute('aria-label', text('clear'));
    clearButton.title = text('clear');
    clearButton.textContent = text('clear');
    clearButton.disabled = selectedId === null || openPending || actionPending || capturePending || !!confirmation || scopeMismatch || !actionToolName;
    refreshButton.disabled = selectedId === null || openPending || actionPending || capturePending || !!confirmation || scopeMismatch || !hasAppScope(scope);
    refreshButton.setAttribute('aria-label', text(openPending ? 'loading' : 'refresh'));
    refreshButton.title = text(openPending ? 'loading' : 'refresh');
    historyBack.disabled = !navigationHistory.canGoBack;
    historyForward.disabled = !navigationHistory.canGoForward;
    historyBack.setAttribute('aria-label', text('back'));
    historyBack.title = text('back');
    historyForward.setAttribute('aria-label', text('forward'));
    historyForward.title = text('forward');
    // The top bar carries the note and menu controls for the open feedback session.
    const live = session.snapshot();
    const noteCount = live?.model.content.notes.length ?? 0;
    barNote.disabled = !live;
    barNote.setAttribute('aria-pressed', String(!!live?.placing));
    barNote.setAttribute('aria-label', noteCount > 0 ? `${text('stickyNote')} · ${noteCount}` : text('stickyNote'));
    barNote.title = `${text('stickyNote')} (N)`;
    barBadge.hidden = noteCount === 0;
    barBadge.textContent = String(noteCount);
    renderBarToggle();
    barMore.disabled = !live;
    barMore.setAttribute('aria-label', text('more'));
    barMore.title = text('more');
    menuOpinionsLabel.textContent = text('opinions');
    menuOpinionsCount.textContent = String(noteCount);
    menuOpinions.disabled = !live;
    menuTransferLabel.textContent = live?.transferring ? text('adding') : text('addToChat');
    menuTransfer.disabled = !live || !live.canExport || live.transferring || !!live.transferBlockedReason;
    menuTransfer.title = live?.transferBlockedReason ?? text('addToChat');
    menuTransfer.setAttribute('aria-label', live?.transferBlockedReason ? `${text('addToChat')} — ${live.transferBlockedReason}` : text('addToChat'));
    // Said on screen as well: a tooltip does not show on touch.
    menuTransferReason.textContent = live?.transferBlockedReason ?? '';
    menuTransferReason.hidden = !live?.transferBlockedReason;
    menuMarksLabel.textContent = text(live?.marksVisible === false ? 'showMarks' : 'hideMarks');
    menuMarks.disabled = !live;
    menuRefresh.querySelector('span')!.textContent = text('refresh');
    menuRefresh.setAttribute('aria-label', text('refresh'));
    menuRefresh.title = text('refresh');
    // The finder is a combobox/listbox: focus stays in the input and the active row is announced.
    searchInput.setAttribute('role', 'combobox');
    searchInput.setAttribute('aria-controls', 'document-list');
    searchInput.setAttribute('aria-expanded', String(!collapsed));
    searchInput.setAttribute('aria-autocomplete', 'list');
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', text('documents'));
    copyLink.setAttribute('aria-label', text('copyLink'));
    copyLink.title = text('copyLink');
    // The input modes and the mark visibility live in the editor's own toolbar. Here only the editor mount remains.
    annotationMount.hidden = !session.snapshot();
    acceptSelection.textContent = text('acceptSelection');
    acceptSelection.hidden = !deferredSelection;
    if (host.unresolved() && !session.snapshot()?.busy && !confirmation) {
      error.hidden = false;
      if (!errorMessage.textContent) errorMessage.textContent = text('transferPending');
      showTransferRetry(); retryTransfer.disabled = scopeMismatch || !support.append || host.pending();
    }
    const hasDocument = frameHasDocument();
    empty.hidden = hasDocument;
    frame.hidden = !hasDocument;
    frame.setAttribute('aria-busy', String(openPending));
    emptyTitle.textContent = text(openPending ? 'loading' : openFailed ? openFailureText : documentsLoaded && documents.length === 0 ? 'noDocuments' : 'select');
    emptyHelp.textContent = text(documentsLoaded && documents.length === 0 ? 'noDocumentsHelp' : 'empty');
    emptyHelp.hidden = openPending;
    browse.textContent = text('browse');
    browse.hidden = openPending;
    frame.title = loadedDocumentId === null ? selectedTitle.textContent
      : entryOf(loadedDocumentId)?.title ?? loadedDocumentName ?? selectedTitle.textContent;

    if (press) listStale = true;
    else withListScrollPreserved(list, () => {
      listStale = false;
      listShown = listSignature();
      const active = documentRows()[activeDocumentIndex];
      const activeKey = active?.dataset.place ?? active?.dataset.documentId;
      list.replaceChildren();
      if (picking) {
        const { shown, total } = renderPicker();
        // Folders that were never checked are not zero folders.
        const counted = placesState === 'ok';
        count.textContent = !counted ? '' : searching ? `${shown} / ${total}${quantity}` : `${total}${locale === 'ko' ? '개' : ''}`;
        count.setAttribute('aria-label', counted ? `${shown} / ${total}${quantity}` : '');
      } else if (listPlace !== null) {
        if (catalog) renderPlaceDocuments(catalog);
        renderDoors(result.matchingCount);
      } else {
        for (const group of ['architecture', 'wireframe'] as const) {
          const groupDocuments = result.items.filter((item) => item.document.group === group);
          if (groupDocuments.length === 0) continue;
          const groupTitle = document.createElement('div');
          groupTitle.className = 'group-title';
          groupTitle.textContent = text(group);
          list.append(groupTitle);
          for (const item of groupDocuments) {
            list.append(documentButton(item.document, { file: item.fileNameParts, title: item.titleParts }, item.duplicateFileName));
          }
        }
        renderDoors(result.matchingCount);
      }
      documentRows().forEach((row, index) => { row.id = `document-option-${index}`; });
      // Rows move while the folders are being checked: the active row follows what it names.
      if (activeKey !== undefined) {
        const next = documentRows().findIndex((row) => (row.dataset.place ?? row.dataset.documentId) === activeKey);
        if (next >= 0) activeDocumentIndex = next;
      }
    });
    applyActiveDocument(false);
    applyListChrome();
    renderPlaceBar();
  }

  // What a folder answer can change on screen: the picker's rows, the door to other folders and the place bar.
  function listSignature(): string {
    const now = Date.now();
    const searched = sideMode === 'places' ? placeQuery : query;
    const groups = groupPlaces(places, placeChanges, searched);
    const rows = (entries: readonly PlaceRow[]) => entries.map(({ place, changes, hits }) => [
      place.name, placeAge(locale, placeTime(place, changes), now), changes?.status, changes?.sharedChanged,
      changes?.documents.map((entry) => [entry.id, entry.title, entry.fileName, entry.originalNewer]), hits.map((entry) => entry.id),
    ]);
    return JSON.stringify([sideMode, placesState, places.length, barFolder, listPlace,
      rows(groups.changed), rows(groups.checking), rows(groups.quiet)]);
  }

  // After an answer of the App's program: nothing is redrawn when nothing on screen would differ.
  function renderAnswers(): void {
    if (listSignature() !== listShown) render();
  }

  function endPress(): void {
    clearTimeout(press?.timer);
    press = null;
  }

  // The press is over: what arrived meanwhile is drawn.
  function releaseRow(): void {
    endPress();
    if (listStale) render();
  }

  function textLine(className: string, parts: HtmlViewerTextPart[]): HTMLElement {
    const line = document.createElement('span');
    line.className = className;
    line.title = parts.map((part) => part.text).join('');
    for (const part of parts) {
      if (part.matched) {
        const mark = document.createElement('mark');
        mark.textContent = part.text;
        line.append(mark);
      } else line.append(document.createTextNode(part.text));
    }
    return line;
  }

  function documentRows(): HTMLButtonElement[] {
    return Array.from(list.querySelectorAll<HTMLButtonElement>('[role="option"]'));
  }

  /** The active finder row. Focus stays in the input; the row is announced through aria-activedescendant. */
  function applyActiveDocument(scroll = true): void {
    const rows = documentRows();
    if (rows.length === 0) {
      activeDocumentIndex = -1;
      searchInput.removeAttribute('aria-activedescendant');
      return;
    }
    activeDocumentIndex = Math.max(0, Math.min(activeDocumentIndex < 0 ? 0 : activeDocumentIndex, rows.length - 1));
    rows.forEach((row, index) => {
      const active = index === activeDocumentIndex;
      row.classList.toggle('is-active', active);
      row.setAttribute('aria-selected', String(active));
    });
    searchInput.setAttribute('aria-activedescendant', rows[activeDocumentIndex].id);
    if (scroll && typeof rows[activeDocumentIndex].scrollIntoView === 'function') rows[activeDocumentIndex].scrollIntoView({ block: 'nearest' });
  }

  function moveActiveDocument(delta: number): void {
    const rows = documentRows();
    if (rows.length === 0) return;
    const next = Math.max(0, Math.min((activeDocumentIndex < 0 ? 0 : activeDocumentIndex) + delta, rows.length - 1));
    activeDocumentIndex = next;
    applyActiveDocument(true);
  }

  function openActiveDocument(): void {
    const row = documentRows()[activeDocumentIndex];
    if (!row || row.disabled) return;
    if (row.dataset.documentId) void selectDocument(row.dataset.documentId);
    else rowActions.get(row)?.();
  }

  function updateSearch(): void {
    activeDocumentIndex = 0;
    if (sideMode === 'places') placeQuery = searchInput.value;
    else query = searchInput.value;
    render();
    applyActiveDocument(true);
  }

  function clearSearch(): void {
    searchInput.value = '';
    updateSearch();
    searchInput.focus();
  }

  function ingest(
    result: CallToolResult, authorizedReplacement = false, resetNavigationHistory = true, discardDirtyReplacement = false,
  ): AppProjection | null {
    const next = readProjection(result);
    const deferred = deferredSelection ? readProjection(deferredSelection) : null;
    if (disposed || !next || (deferred && next.revision < deferred.revision) || !hasAppScope(scope) || next.instanceId !== scope.instanceId
      || (projection && next.revision < projection.revision)) return null;
    // A promise response and its Host echo describe the same committed selection.
    // Replaying it must not clear a later open error or invalidate a pending action.
    if (projection && next.revision === projection.revision
      && next.state.documentId === projection.state.documentId
      && next.state.documentName === projection.state.documentName
      && next.state.error === projection.state.error && next.status === projection.status) return null;
    const nextSelectedId = selectedIdFromState(next.state);
    const returningToShownDocument = loadedDocumentId !== null && sessionDocumentId === loadedDocumentId
      && hostSelectedDocumentId !== loadedDocumentId && nextSelectedId === loadedDocumentId;
    hostSelectedDocumentId = nextSelectedId;
    const changing = nextSelectedId !== selectedId || next.state.documentName !== projection?.state.documentName;
    if (changing && session.snapshot()?.dirty && !discardDirtyReplacement && (!authorizedReplacement || !allowReplacement())) {
      deferredSelection = result; opening++; openPending = false; invalidateCapture(); discardCandidate(true);
      acting++; dropPendingSelection(); actionPending = false; replacementIdentity = null;
      confirmation?.resolve(false); confirmation = null;
      setError(text('selectionChanged')); render(); return null;
    }
    const projectionBefore = projection;
    projection = next;
    if (resetNavigationHistory && nextSelectedId !== selectedId) {
      navigationHistory.reset(nextSelectedId === null ? null : { documentId: nextSelectedId, fragment: '' });
    }
    if (nextSelectedId !== selectedId || next.state.documentName !== projectionBefore?.state.documentName) {
      // A selection change (including an external clear) invalidates every older open.
      opening += 1;
      openPending = false;
      openFailed = false;
      invalidateCapture();
      // The superseded open's candidate goes; the displayed document keeps its place and its measurement.
      discardCandidate(true);
      // The displayed document and its session stay until a replacement is promoted, or a clear ends them below.
    }
    selectedId = nextSelectedId;
    if (returningToShownDocument) {
      deferredSelection = null;
      // The Host discarded its previous record while another document was selected. Re-send the current editor snapshot once.
      handedOffNotesSignature = '';
    }
    if (changing && selectedId === null) { releaseSession(); frameLoaded = false; loadedDocumentId = null; unloadFrame(); deferredSelection = null; replacementIdentity = null; }
    setError(typeof next.state.error === 'string' ? next.state.error : null);
    if (returningToShownDocument) handoffOpenNotes(session.snapshot());
    render();
    return next;
  }

  // A list read replaces only the list's own notice. An open, drawing or transfer notice that is showing stays until its owner clears it.
  function setListNotice(message: string | null): void {
    if (message !== null || (listNotice !== null && errorMessage.textContent === listNotice)) setError(message);
    listNotice = message;
  }

  // The stored selection opens after the list is known, but only when nothing is shown and no drawing session exists: the first
  // load, or a retry after a failed list. A list read never replaces the document on screen, its drawing or its dirty state.
  async function loadDocuments(): Promise<void> {
    if (disposed || !hasAppScope(scope)) return;
    const request = ++listing;
    const selectionGeneration = opening;
    listErrorCode = null;
    try {
      if (!actionToolName) throw new Error('The local App action tool is unavailable');
      const result = await queuedAppCall(() => retryRead(
        () => callLocalAction(app, actionToolName!, 'listDocuments', {}).then(requireReadSuccess),
        () => !disposed && request === listing && selectionGeneration === opening,
      ));
      if (disposed || request !== listing) return;
      if (selectionGeneration !== opening) { await loadDocuments(); return; }
      const list = listFromResult(result.structuredContent);
      documents = list.documents;
      rootNames = list.roots.map((root) => root.root);
      documentsLoaded = true;
      // A folder that is not listed is named, so a wrong roots file is visible and not a silently shorter list.
      const problems = list.roots.filter((root) => root.status !== 'ok');
      setListNotice(problems.length > 0
        ? interpolate(text('rootsNeedAttention'), { roots: problems.map((root) => `${root.root} (${root.status})`).join(', ') })
        : null);
      render();
      // A waiting link is opened first: the stored selection is read only if the link fails, and the folder list after it.
      if (selectedId !== null && loadedDocumentId === null && !openPending && !openingFile && !session.snapshot()) await openSelected();
      if (!disposed && request === listing && placesState === 'idle' && !openingFile) await loadPlaces();
    } catch (cause) {
      if (disposed || request !== listing) return;
      if (selectionGeneration !== opening) { await loadDocuments(); return; }
      documentsLoaded = false;
      listErrorCode = cause instanceof ReadFailure ? cause.code : 'FAILED';
      setListNotice(text(listFailureKey(cause)));
      render();
    }
  }

  // The person asks for the list again, for example after a roots edit or a failed read. Nothing else is read or discarded.
  function refreshDocumentList(): void {
    if (disposed || !hasAppScope(scope)) return;
    if (!actionToolName) { startHostStateLoad(); return; }
    void loadDocuments();
  }

  function startHostStateLoad(): void {
    if (disposed || !connected || !hasAppScope(scope) || loadingHostState) return;
    const loadScope = scope;
    loadingHostState = true;
    void (async () => {
      try {
        const toolName = await findActionToolName(app, ACTION_IDS);
        if (disposed || loadScope !== scope) return;
        actionToolName = toolName;
        if (!actionToolName) throw new Error('The local App action tool is unavailable');
        await loadDocuments();
      } catch {
        if (disposed || loadScope !== scope) return;
        listErrorCode = 'FAILED';
        setListNotice(text('listFailed'));
        render();
      } finally {
        if (loadScope === scope) loadingHostState = false;
      }
    })();
  }

  // The selected document was edited. Notes on the screen are not replaced without the person asking.
  function readEditedAgain(): void {
    if (disposed || selectedId === null) return;
    if (selectedId === loadedDocumentId && session.snapshot()?.dirty) {
      setError(words('fileChanged'), true);
      retryOpen.hidden = false; retryOpen.textContent = words('refreshNow');
    } else void openSelected();
  }

  // The document is read whole, every chunk against one version, and shown only after the last chunk and every reference of it
  // arrived. A load begins its Host attempt first. The displayed document stays on screen until a candidate frame has loaded and
  // answered ready for this load's epoch; then the candidate is promoted, and its view is committed. A late read or answer is
  // dropped by isCurrent, so an older load never takes over.
  async function openSelected(options: { discardOnReplace?: boolean; park?: boolean; reuse?: boolean } = {}): Promise<boolean> {
    if (disposed || openPending || actionPending || capturePending || !!confirmation || scopeMismatch || !hasAppScope(scope) || selectedId === null) return false;
    const documentId = selectedId;
    const preserveView = frameHasDocument();
    const request = ++opening;
    const isCurrent = (): boolean => !disposed && request === opening && selectedId === documentId;
    openPending = true;
    openFailed = false;
    openErrorCode = '';
    setError(null);
    // The previous load's view ends before the Host hears of this one: its candidate goes, its capture stops and its attempt is released.
    discardCandidate(false);
    releaseBinding();
    render();
    const loadGeneration = ++loadSerial;
    let attempt: ViewAttempt | null = null;
    let unplaced: string | null = null;
    let reused = false;
    try {
      ({ why: unplaced, reused } = await locatePlace(documentId, !!options.reuse));
      if (!isCurrent()) return false;
      // A folder document has no Host view: an earlier original's binding is released, so nothing can capture it instead.
      if (placeOf(documentId) !== null) releaseBinding();
      else if (support.binding) {
        attempt = await beginView(app, documentId, loadGeneration);
        // A begin answered after its open was superseded still holds an attempt at the Host: release it, and bind nothing here.
        if (!isCurrent()) { void releaseView(app, attempt).catch(() => undefined); return false; }
        boundAttempt = attempt;
      }
      const read = await queuedAppCall(() => readDocumentView(documentId, attempt, isCurrent));
      if (!read || !isCurrent()) return false;
      const element = await showCandidate(request, documentId, read.view, isCurrent);
      if (!element || !isCurrent()) return false;
      openPending = false;
      // The replaced document's drafts end only now. A confirmation covers the drafts it was given for: drafts that changed since are
      // refused here, and Retry asks again, so newer input is never replaced by an old consent.
      if (session.snapshot() && sessionDocumentId !== documentId && !options.discardOnReplace && !allowReplacement()) {
        throw new ReadFailure('DRAFTS_CHANGED');
      }
      promoteCandidate(element, documentId, read.view, !!options.park);
      embedded = read.view.iframes > 0 ? { documentId, count: read.view.iframes } : null;
      listPlace = placeOf(documentId);
      barFolder = listPlace ?? barFolder;
      loadedDocumentId = documentId;
      loadedDocumentName = committedDocumentName(documentId);
      loadedDocumentVersion = read.version;
      // Both notices stay: a reload with opinions does not hide the count of linked files that could not be read.
      const opinions = session.snapshot()?.model.content;
      const notices = [
        read.view.unavailable > 0 ? interpolate(text('assetsUnavailable'), { count: read.view.unavailable }) : null,
        opinions && (opinions.notes.length || opinions.drawings.length) ? text('reloadedKeepOpinions') : null,
      ].filter((notice): notice is string => notice !== null);
      setError(notices.length > 0 ? notices.join(' ') : null);
      refreshTransfer(); render(); scheduleObservation();
      handoffOpenNotes(session.snapshot());
      if (attempt !== null && read.proof !== null) {
        // The view is committed only after the frame it describes is the displayed one. A failed commit keeps the document and its
        // marks on screen, withholds capture, and offers an explicit retry; the old handle is never restored.
        try {
          const bound = await commitView(app, attempt, read.proof, read.view.documentEpoch);
          if (isCurrent() && boundAttempt === attempt) activeView = bound;
        } catch {
          if (!isCurrent() || boundAttempt !== attempt) return false;
          activeView = null;
          offerViewRetry(text('viewBindFailed'));
        }
        refreshTransfer(); render(); scheduleObservation();
      }
      return true;
    } catch (cause) {
      // A superseded open removes only what it owns. A newer open has already released the attempt this one began.
      if (!isCurrent()) {
        if (candidate?.request === request) discardCandidate(false);
        return false;
      }
      if (candidate?.request === request) discardCandidate(true);
      releaseBinding();
      openPending = false;
      // The list on screen was behind: the folder is asked again, which says whether the document or the folder is gone.
      if (reused && cause instanceof ReadFailure && cause.code === 'DOCUMENT_NOT_FOUND') {
        return openSelected({ ...options, reuse: false });
      }
      if (cause instanceof ReadFailure && cause.code === 'PLACE_GONE') {
        render();
        editedDuringOpen = 0;
        openErrorCode = 'PLACE_GONE';
        // For a link the original is never shown in the folder's place.
        if (!openingFile) void leaveGonePlace(documentId);
        return false;
      }
      showOpenFailure(unplaced !== null && (cause instanceof ViewBindingError
        || (cause instanceof ReadFailure && cause.code === 'DOCUMENT_NOT_FOUND')) ? new ReadFailure(unplaced) : cause);
      return false;
    } finally {
      const place = placeOf(documentId);
      if (place !== null) {
        checkPlace(place);
        if (!disposed && placesState !== 'ok') void loadPlaces();
      }
      // Read once more, after the caller has finished with this open (reading position, notices), which is two microtasks on.
      if (editedDuringOpen === request && request === opening) queueMicrotask(() => queueMicrotask(readEditedAgain));
    }

    function showOpenFailure(cause: unknown): void {
      // A failed open withdraws the confirmation it was given: a Retry asks the person again before it replaces any drafts.
      replacementIdentity = null;
      if (!preserveView) {
        loadedDocumentId = null;
        unloadFrame();
      }
      openFailed = true;
      openErrorCode = cause instanceof ViewBindingError ? (cause.code === 'UI_VIEW_UNSUPPORTED' ? cause.code : 'VIEW_BIND') : cause instanceof ReadFailure ? cause.code : 'FAILED';
      openFailureText = openFailureKey(cause, preserveView);
      setError(text(openFailureText));
      retryOpen.hidden = false;
      retryOpen.textContent = text('retry');
      render();
    }
  }

  // Each call is one App action, serialized with the map bridge. A bound document read names its attempt in request metadata, and
  // the proof on its last chunk is checked against that attempt, the document and the version the reads named. The proof is kept
  // apart from the bytes, and asset reads never carry it.
  async function readDocumentView(documentId: string, attempt: ViewAttempt | null, isCurrent: () => boolean): Promise<{ view: DocumentView; proof: ReadProof | null; version: string } | null> {
    if (!actionToolName) throw new Error('The local App action tool is unavailable');
    const toolName = actionToolName;
    const readChunk = (actionId: 'readDocument' | 'readAsset' | 'readWorkDocument', input: JsonObject, meta: JsonObject): Promise<ChunkAnswer> => retryRead(
      () => {
        // A read superseded while it waited is never sent.
        if (!isCurrent()) return Promise.reject(new ReadFailure('SUPERSEDED'));
        return app.callServerTool({
          name: toolName,
          arguments: { actionId, input },
          _meta: { 'crewx/content': { out: {} }, ...meta },
        }).then(chunkFromResult);
      },
      isCurrent,
    );
    const read = await readWholeWithProof(
      (offset, version) => readChunk(placeOf(documentId) === null ? 'readDocument' : 'readWorkDocument',
        { documentId, offset, version }, readMetaFor(attempt)),
      { maxBytes: MAX_DOCUMENT_BYTES, isCurrent },
    );
    if (read === null) return null;
    const proof = attempt === null ? null : parseReadProof(read.proof, {
      attemptId: attempt.attemptId, loadGeneration: attempt.loadGeneration, documentId, documentVersion: read.version,
    });
    const entry = entryOf(documentId);
    // A work folder's images are never signed: signing resolves against the original workspace and would show an old picture.
    // They are read from the folder with readAssets and put into the frame as data: copies.
    const inPlace = placeOf(documentId) !== null;
    const context = inPlace ? null : media.contextFor(entry?.relativeDirectory);
    const local: MediaContext | null = inPlace && entry?.relativeDirectory
      ? { directory: entry.relativeDirectory, roots: [...MEDIA_ROOTS, entry.relativeDirectory, 'public/assets'], kinds: new Set(['image', 'image-svg']) }
      : null;
    const references = collectAssetReferences(read.bytes, local ?? context ?? undefined);
    // The images the document names itself (its elements, inline styles and scripts, data-* values) are known before any asset is read,
    // so they are signed while the assets are read. A signature costs about as much as a read, so signing after the read added that
    // time to every open. Candidates that come from a linked stylesheet or script are known only once those files are read, so they
    // are signed after the read, as before.
    const early = context === null ? [] : collectMediaCandidates(read.bytes, context, new Map());
    const earlySigning = early.length > 0 ? media.sign(early, isCurrent) : null;
    const assets = await readAssetBatches(documentId, read.version, references, isCurrent);
    if (assets === null) return null;
    // A covered document's images are signed, not read. An image the Host does not sign is read as a data: copy, as before.
    let plan: DocumentMedia | undefined;
    let signedFiles = new Map<string, SignedMedia>();
    if (context !== null) {
      const earlySigned = earlySigning === null ? new Map<string, SignedMedia>() : await earlySigning;
      if (earlySigned === null) return null;
      const candidates = collectMediaCandidates(read.bytes, context, assets);
      const earlyPaths = new Set(early.map((candidate) => candidate.path));
      const late = candidates.filter((candidate) => !earlyPaths.has(candidate.path));
      const lateSigned = late.length === 0 ? new Map<string, SignedMedia>() : await media.sign(late, isCurrent);
      if (lateSigned === null) return null;
      const signed = new Map<string, SignedMedia>([...earlySigned, ...lateSigned]);
      signedFiles = signed;
      const table = new Map<string, string>();
      for (const [path, signedFile] of signed) table.set(path, signedFile.url);
      // A candidate the Host did not sign gets a copy only when the document itself names it (a script literal or a data-* value gets
      // none, so it stays absent). A refused raster is read now, after the signing: one more batch, and only when a raster is refused.
      // A refused svg is absent once signing has worked for this document. Where it has not (a remote screen, which the Host refuses in
      // full), its copy is the bytes the first batch already read, so the svg shows as it did on the base64 path.
      const refused = candidates.filter((candidate) => !signed.has(candidate.path) && candidate.referenced);
      const refusedRasters = refused.filter((candidate) => candidate.kind === 'image');
      const fallback = await readAssetBatches(documentId, read.version, [...new Set(refusedRasters.map((candidate) => candidate.reference))], isCurrent);
      if (fallback === null) return null;
      for (const candidate of refusedRasters) {
        const asset = fallback.get(candidate.reference);
        if (asset && asset.mime.startsWith('image/')) table.set(candidate.path, dataUrlOf(asset.mime, asset.bytes));
      }
      if (signed.size === 0) {
        const byPath = assetsByPath(assets, context.directory);
        for (const candidate of refused) {
          if (candidate.kind !== 'image-svg') continue;
          const asset = byPath.get(candidate.path);
          if (asset && asset.mime === 'image/svg+xml') table.set(candidate.path, dataUrlOf(asset.mime, asset.bytes));
        }
      }
      // The origin of the screen is named even with nothing signed, so an image a script creates later is not blocked by the policy.
      plan = { context, table, imageOrigins: media.imageOrigins(signed.values()) };
    }
    if (local !== null) {
      const candidates = collectMediaCandidates(read.bytes, local, assets);
      const unread = [...new Set(candidates.map((candidate) => candidate.reference))].filter((reference) => !assets.has(reference));
      const images: Map<string, LoadedAsset> | null = await readAssetBatches(documentId, read.version, unread, isCurrent);
      if (images === null) return null;
      const table = new Map<string, string>();
      for (const candidate of candidates) {
        const asset = assets.get(candidate.reference) ?? images.get(candidate.reference);
        if (asset && asset.mime.startsWith('image/')) table.set(candidate.path, dataUrlOf(asset.mime, asset.bytes));
      }
      plan = { context: local, table, imageOrigins: [] };
    }
    const view = await buildDocumentView(read.bytes, async (reference) => assets.get(reference) ?? null, documentId, plan);
    if (!isCurrent()) return null;
    if (context !== null) mediaRecords.set(view, media.open({ documentId, documentEpoch: view.documentEpoch }, context, signedFiles));
    return { view, proof, version: read.version };
  }

  async function readAssetBatches(
    documentId: string,
    documentVersion: string,
    references: string[],
    isCurrent: () => boolean,
  ): Promise<Map<string, { mime: string; bytes: Uint8Array } | null> | null> {
    if (!actionToolName) throw new ReadFailure('BAD_RESPONSE');
    const cachedAtStart = new Map<string, { version: string; bytes: Uint8Array }>();
    const order = new Map(references.map((reference, index) => [reference, index]));
    const completed = new Map<string, { mime: string; bytes: Uint8Array } | null>();
    const accumulators = new Map<string, { version: string; size: number; nextOffset: number; parts: Uint8Array[] }>();
    let queued = references.map((reference): AssetBatchItemInput => {
      const cached = assetCache.get(documentId, reference);
      if (cached) cachedAtStart.set(reference, cached);
      return { reference, offset: 0, ...(cached ? { knownVersion: cached.version } : {}) };
    });

    while (queued.length > 0) {
      if (!isCurrent()) return null;
      const requestItems = queued.slice(0, ASSET_BATCH_ITEMS_LIMIT);
      const remainingItems = queued.slice(ASSET_BATCH_ITEMS_LIMIT);
      const requestByReference = new Map(requestItems.map((item) => [item.reference, item]));
      const answer = await retryRead(() => {
        if (!isCurrent()) return Promise.reject(new ReadFailure('SUPERSEDED'));
        return app.callServerTool({
          name: actionToolName!,
          arguments: {
            actionId: placeOf(documentId) === null ? 'readAssets' : 'readWorkAssets',
            input: { documentId, version: documentVersion, items: requestItems } as unknown as JsonObject,
          },
          _meta: { 'crewx/content': { out: {} } },
        }).then(assetBatchFromResult);
      }, isCurrent);
      if (!isCurrent()) return null;
      if (answer.documentVersion !== documentVersion) throw new ReadFailure('CONTENT_CHANGED');

      const accounted = new Set<string>();
      const chunkReferences = new Set<string>();
      const next = new Map<string, AssetBatchItemInput>();
      for (const item of answer.items) {
        const requested = requestByReference.get(item.reference);
        if (!requested || accounted.has(item.reference)) throw new ReadFailure('BAD_RESPONSE');
        accounted.add(item.reference);
        if (item.status === 'error') {
          if (answer.bodies.has(item.reference)) throw new ReadFailure('BAD_RESPONSE');
          if (item.errorCode === 'CONTENT_CHANGED') throw new ReadFailure('CONTENT_CHANGED');
          completed.set(item.reference, null);
          continue;
        }
        if (item.status === 'unchanged') {
          if (answer.bodies.has(item.reference) || requested.offset !== 0 || requested.knownVersion !== item.version) {
            throw new ReadFailure('BAD_RESPONSE');
          }
          const cached = cachedAtStart.get(item.reference);
          if (!cached || cached.version !== item.version || cached.bytes.byteLength !== item.size) throw new ReadFailure('BAD_RESPONSE');
          const mime = assetMime(item.reference);
          if (mime === null) throw new ReadFailure('BAD_RESPONSE');
          completed.set(item.reference, { mime, bytes: cached.bytes });
          continue;
        }

        const body = answer.bodies.get(item.reference);
        if (!body || item.offset !== requested.offset || item.end === undefined || item.size === undefined
          || item.version === undefined || item.done === undefined || item.end < item.offset
          || body.byteLength !== item.end - item.offset || item.size > MAX_ASSET_BYTES
          || item.end > item.size || (item.done !== (item.end === item.size)) || (item.end === item.offset && !item.done)
          || (requested.version !== undefined && requested.version !== item.version)) throw new ReadFailure('CONTENT_INCOMPLETE');
        chunkReferences.add(item.reference);

        let accumulated = accumulators.get(item.reference);
        if (!accumulated) {
          if (requested.offset !== 0) throw new ReadFailure('CONTENT_INCOMPLETE');
          accumulated = { version: item.version, size: item.size, nextOffset: 0, parts: [] };
          accumulators.set(item.reference, accumulated);
        }
        if (accumulated.version !== item.version || accumulated.size !== item.size || accumulated.nextOffset !== item.offset) {
          throw new ReadFailure('CONTENT_CHANGED');
        }
        accumulated.parts.push(body);
        accumulated.nextOffset = item.end;
        if (item.done) {
          const bytes = concatAssetChunks(accumulated.parts, accumulated.size);
          accumulators.delete(item.reference);
          assetCache.set(documentId, item.reference, item.version, bytes);
          const mime = assetMime(item.reference);
          if (mime === null) throw new ReadFailure('BAD_RESPONSE');
          completed.set(item.reference, { mime, bytes });
        } else {
          next.set(item.reference, { reference: item.reference, offset: item.end, version: item.version });
        }
      }

      for (const reference of answer.bodies.keys()) {
        if (!chunkReferences.has(reference)) throw new ReadFailure('BAD_RESPONSE');
      }
      for (const item of answer.pending) {
        const requested = requestByReference.get(item.reference);
        if (!requested || accounted.has(item.reference)
          || item.offset !== requested.offset || item.version !== requested.version || item.knownVersion !== requested.knownVersion) {
          throw new ReadFailure('BAD_RESPONSE');
        }
        accounted.add(item.reference);
        next.set(item.reference, item);
      }
      if (requestItems.some((item) => !accounted.has(item.reference))) throw new ReadFailure('BAD_RESPONSE');
      if (answer.items.length === 0 && answer.pending.length > 0) throw new ReadFailure('CONTENT_INCOMPLETE');
      for (const item of remainingItems) next.set(item.reference, item);
      queued = [...next.values()].sort((left, right) => (order.get(left.reference) ?? 0) - (order.get(right.reference) ?? 0));
    }
    if (completed.size !== references.length) throw new ReadFailure('CONTENT_INCOMPLETE');
    return completed;
  }

  function applyFrameFragment(documentId: string, fragment: string): boolean {
    if (typeof fragment !== 'string' || fragment.length > 1024 || (fragment !== '' && !fragment.startsWith('#'))
      || !frameDocument || frameDocument.documentId !== documentId || loadedDocumentId !== documentId || !frameHasDocument()) return false;
    // A document opened without a fragment already has the right URL state. Sending an empty hash to an srcdoc can
    // resolve against the viewer host's inherited base URL and reload the frame, so only real fragments reach it.
    if (fragment === '') return true;
    frame.contentWindow?.postMessage({
      namespace: HTML_VIEWER_NAVIGATION_NAMESPACE,
      version: HTML_VIEWER_NAVIGATION_VERSION,
      type: 'set-fragment',
      documentId,
      documentEpoch: frameDocument.documentEpoch,
      fragment,
    }, '*');
    return frame.contentWindow !== null;
  }

  async function openExternalLink(address: string): Promise<void> {
    try {
      await app.request({ method: 'ui/open-link', params: { url: address } }, EmptyResultSchema);
      setError(null);
      return;
    } catch { /* The host may not support this optional request. */ }
    showLinkNotice(interpolate(text('externalLink'), { url: address }), address);
    render();
  }

  async function handleFrameLink(event: MessageEvent): Promise<void> {
    if (!isDocumentLinkMessage(event.data) || event.source !== frame.contentWindow) return;
    const message = event.data;
    if (disposed || !frameDocument || frameDocument.documentId !== message.documentId
      || frameDocument.documentEpoch !== message.documentEpoch || loadedDocumentId !== message.documentId
      || selectedId !== loadedDocumentId || !frameHasDocument() || bridge.status !== 'ready'
      || openPending || actionPending || capturePending || !!confirmation || scopeMismatch || !hasAppScope(scope)) return;

    const activeEditor = session.snapshot() ? annotationMount.querySelector<HTMLElement>('.annotation-editor') : null;
    const activeTool = activeEditor?.dataset.tool ?? (activeEditor ? 'unknown' : undefined);
    if (!shouldFollowDocumentLinks(activeTool)) return;

    const listing = listingOf(loadedDocumentId);
    const decision = classifyDocumentNavigation({ kind: 'link', href: message.href }, loadedDocumentId, listing);
    if (decision.kind === 'fragment') {
      applyFrameFragment(message.documentId, decision.fragment);
      return;
    }
    if (decision.kind === 'unlisted') {
      showLinkNotice(interpolate(text('unlistedLink'), { name: decision.fileName }));
      render();
      return;
    }
    if (decision.kind === 'external') {
      await openExternalLink(decision.address);
      return;
    }
    if (decision.kind !== 'document') return;

    // The classifier returns an id only from this server-supplied list. Keep that guard at the call boundary too.
    const approved = listing.find(candidateDocument => candidateDocument.id === decision.documentId);
    if (!approved) {
      showLinkNotice(interpolate(text('unlistedLink'), { name: decision.fileName }));
      render();
      return;
    }
    await selectAt(approved.id, { kind: 'link', fragment: decision.fragment });
  }

  function moveDocumentHistory(direction: 'back' | 'forward'): void {
    if (disposed || openPending || actionPending || capturePending || !!confirmation || scopeMismatch) return;
    const target = direction === 'back' ? navigationHistory.backTarget() : navigationHistory.forwardTarget();
    if (!target) return;
    if (target.entry.documentId === loadedDocumentId) {
      if (applyFrameFragment(target.entry.documentId, target.entry.fragment)) {
        navigationHistory.commit(target.index);
        setError(null);
        render();
      }
      return;
    }
    const approved = entryOf(target.entry.documentId);
    if (!approved) {
      showLinkNotice(text('documentMissing'));
      render();
      return;
    }
    void selectAt(approved.id, { kind: 'history', fragment: target.entry.fragment, index: target.index });
  }

  async function copyExternalLink(): Promise<void> {
    const address = linkCopyAddress;
    if (!address) return;
    try {
      let copied = false;
      if (navigator.clipboard?.writeText) {
        try { await navigator.clipboard.writeText(address); copied = true; } catch { /* Try the local selection fallback. */ }
      }
      if (!copied) {
        const temporary = document.createElement('textarea');
        temporary.value = address;
        temporary.setAttribute('readonly', '');
        temporary.style.position = 'fixed';
        temporary.style.opacity = '0';
        document.body.append(temporary);
        temporary.select();
        let fallbackCopied = false;
        try { fallbackCopied = document.execCommand('copy'); } finally { temporary.remove(); }
        if (!fallbackCopied) throw new Error('CLIPBOARD_UNAVAILABLE');
      }
      showLinkNotice(interpolate(text('linkCopied'), { url: address }));
    } catch {
      showLinkNotice(interpolate(text('externalLink'), { url: address }), address);
    }
    render();
  }

  async function selectDocument(documentId: string, signal?: AbortSignal): Promise<void> {
    if (disposed || openPending || actionPending || !projection || !hasAppScope(scope)) return;
    if (scopeMismatch || capturePending || confirmation) return;
    // The document on screen is already open. Choosing it replaces nothing, so nothing is asked and its notes and drafts stay.
    if (documentId === loadedDocumentId) {
      if (signal?.aborted) return;
      setPanelOpen(false);
      // A switch made elsewhere or one that failed leaves the Host's selection on another document: it comes back to this one.
      if (selectedId === documentId && hostSelectedDocumentId === documentId && !deferredSelection) await refreshDocument();
      else await selectAt(documentId, { kind: 'switch', scroll: readingPosition(), notice: null }, signal);
      return;
    }
    if (session.snapshot()?.dirty && !(await confirmReplacement())) return;
    if (signal?.aborted) return;
    await selectAt(documentId, { kind: 'selection' }, signal);
  }

  async function clearSelection(): Promise<void> {
    if (disposed || openPending || actionPending || !projection || !hasAppScope(scope) || selectedId === null) return;
    if (scopeMismatch || capturePending || confirmation) return;
    if (session.snapshot()?.dirty && !(await confirmReplacement())) return;
    await changeSelection('clear', null, null, { kind: 'selection' });
  }

  function dropPendingSelection(): void {
    pendingSelection = null;
    releaseSelectionCall?.();
    releaseSelectionCall = null;
  }

  async function changeSelection(
    actionId: typeof ACTION_IDS[number] | 'openWorkDocument', documentId: string | null, documentName: string | null,
    intent: SelectionIntent = { kind: 'selection' }, input: JsonObject = { documentId, documentName }, signal?: AbortSignal,
  ): Promise<void> {
    const pending: PendingSelection = { request: ++acting, documentId, documentName, revision: projection!.revision, intent };
    pendingSelection = pending;
    const isCurrent = (): boolean => !disposed && pendingSelection === pending && pending.request === acting;
    actionPending = true;
    setError(null);
    render();
    try {
      if (!actionToolName) throw new Error('The local App action tool is unavailable');
      // The initial folder permission/list call starts after the original list is rendered. Wait for that exact startup call so
      // the person's first click does not collide with it at the Host; later selection delivery keeps its existing ordering.
      const startupPlaces = placesLoad;
      if (startupPlaces) await startupPlaces;
      if (!isCurrent()) return;
      // The same queue as list, read and note calls: the Host refuses a second action while one is in flight.
      // A selection replaced while it waited is never sent.
      const result = await queuedAppCall(() => {
        if (!isCurrent()) return Promise.resolve(null);
        // The window that asked may have closed while this waited.
        if (signal?.aborted) { dropPendingSelection(); actionPending = false; render(); return Promise.resolve(null); }
        const released = new Promise<null>(resolve => { releaseSelectionCall = () => resolve(null); });
        return Promise.race([callLocalAction(app, actionToolName!, actionId, input), released]);
      });
      if (result === null || !isCurrent() || actionIsPending(result)) return;
      if (!matchesPendingSelection(result, true)) {
        dropPendingSelection();
        actionPending = false;
        refusedSelection(actionId, result.isError ? errorCodeOf(result) : '', documentId);
        return;
      }
      await completeSelection(result);
    } catch (cause) {
      if (!isCurrent()) return;
      if (isRecord(cause) && cause.code === -32001) return;
      dropPendingSelection();
      actionPending = false;
      openErrorCode = 'FAILED';
      setError(text('failed'));
      render();
    }
  }

  // Says why a selection did not happen. For a work folder document: the folder or the file is gone, or the check is off.
  function refusedSelection(actionId: string, code: string, documentId: string | null): void {
    const name = actionId === 'openWorkDocument' ? placeOf(documentId) : null;
    openErrorCode = code || 'FAILED';
    if (name !== null && code === 'PLACE_NOT_FOUND') {
      if (loadedDocumentId !== null && placeOf(loadedDocumentId) === name && !openingFile) { void leaveGonePlace(loadedDocumentId); return; }
      forgetPlace(name);
      showLinkNotice(withLostNotes(words('folderGone'), loseNotes(name)));
    } else if (name !== null && code === 'DOCUMENT_NOT_FOUND') showLinkNotice(words('documentGone'));
    else if (DENIED_CODES.has(code)) showLinkNotice(words('denied'));
    else if (name !== null && code === 'GIT_UNAVAILABLE') showLinkNotice(words('noGit'));
    else if (name !== null && code === 'PLACE_CHECK_FAILED') showLinkNotice(words('checkFailed'));
    else setError(text(actionId === 'clear' ? 'clearRefused' : 'selectionRefused'));
    render();
  }

  function matchesPendingSelection(result: CallToolResult, fromPromise = false): boolean {
    const next = readProjection(result);
    return pendingSelection !== null && next !== null && !result.isError && !next.state.error
      && next.instanceId === scope.instanceId
      && next.state.documentId === pendingSelection.documentId
      && next.state.documentName === pendingSelection.documentName
      && (next.revision > pendingSelection.revision || (fromPromise && next.revision === pendingSelection.revision))
      && (!projection || next.revision >= projection.revision);
  }

  async function completeSelection(result: CallToolResult): Promise<void> {
    const pending = pendingSelection!;
    const replacedDocumentId = loadedDocumentId;
    // Claim completion before opening, so either delivery order starts one read.
    dropPendingSelection();
    actionPending = false;
    ingest(result, true, false, pending.intent.kind !== 'selection');
    if (replacedDocumentId !== null && replacedDocumentId !== pending.documentId) {
      actionPending = true;
      render();
      const invalidated = await invalidateOpenNotes(replacedDocumentId);
      if (disposed || selectedId !== pending.documentId) return;
      actionPending = false;
      if (!invalidated) setError(text('notesHandoffFailed'));
    }
    if (pending.documentId === null && selectedId === null) {
      navigationHistory.reset(null);
      releaseSession(); unloadFrame(); loadedDocumentId = null; frameLoaded = false; replacementIdentity = null;
    }
    render();
    if (pending.documentId === null || !await openSelected({ discardOnReplace: pending.intent.kind !== 'selection', park: pending.intent.kind === 'switch', reuse: true })
      || disposed || pending.request !== acting || selectedId !== pending.documentId || loadedDocumentId !== pending.documentId) return;

    if (pending.intent.kind === 'selection') navigationHistory.reset({ documentId: pending.documentId, fragment: '' });
    else if (pending.intent.kind === 'switch') {
      navigationHistory.reset({ documentId: pending.documentId, fragment: '' });
      restoreReadingPosition(pending.documentId, pending.intent.scroll);
      if (pending.intent.notice) setError(pending.intent.notice, true);
    } else {
      if (pending.intent.kind === 'link') navigationHistory.push({ documentId: pending.documentId, fragment: pending.intent.fragment });
      else navigationHistory.commit(pending.intent.index);
      applyFrameFragment(pending.documentId, pending.intent.fragment);
    }
    render();
    if (pending.intent.kind === 'selection') setPanelOpen(false);
  }

  embedNoticeClose.addEventListener('click', () => {
    if (embedded) dismissedEmbed = `${embedded.documentId}:${embedded.count}`;
    renderEmbedNotice();
  }, { signal: events.signal });
  if (typeof window.ResizeObserver === 'function') {
    const embedResize = new window.ResizeObserver(spaceForEmbedNotice);
    embedResize.observe(embedNotice);
    events.signal.addEventListener('abort', () => embedResize.disconnect(), { once: true });
  }

  list.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[role="option"]') : null;
    if (!button || !list.contains(button)) return;
    endPress();
    if (!button.disabled) {
      if (button.dataset.documentId) void selectDocument(button.dataset.documentId);
      else rowActions.get(button)?.();
    }
    releaseRow();
  }, { signal: events.signal });
  // A second finger makes no click, so it neither takes over the held press nor ends it.
  list.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.isPrimary === false
      || !(event.target instanceof Element) || !event.target.closest('[role="option"]')) return;
    endPress();
    press = { id: event.pointerId, mouse: event.pointerType !== 'touch' && event.pointerType !== 'pen', lifted: false };
  }, { signal: events.signal });
  // A mouse click follows pointerup at once, so the release waits a task for it. A finger or a pen leaves the page
  // (pointerout, pointerleave) before its click, which comes in a later task: the rows stay until that click, or give up.
  window.addEventListener('pointerup', (event) => {
    if (!press || event.pointerId !== press.id) return;
    press.lifted = true;
    clearTimeout(press.timer);
    press.timer = setTimeout(releaseRow, press.mouse ? 0 : TOUCH_CLICK_WAIT_MS);
  }, { signal: events.signal });
  window.addEventListener('pointercancel', (event) => { if (event.pointerId === press?.id) releaseRow(); }, { signal: events.signal });
  window.addEventListener('blur', releaseRow, { signal: events.signal });
  document.documentElement.addEventListener('pointerleave', () => { if (press?.mouse) releaseRow(); }, { signal: events.signal });
  // A move with no button down: the release happened where this page did not see it. A lifted pen still hovers, so not then.
  window.addEventListener('pointermove', (event) => {
    if (press && !press.lifted && event.pointerId === press.id && event.buttons === 0) releaseRow();
  }, { signal: events.signal });
  list.addEventListener('pointermove', (event) => {
    const row = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[role="option"]') : null;
    if (!row || !list.contains(row)) return;
    const index = documentRows().indexOf(row);
    if (index >= 0 && index !== activeDocumentIndex) { activeDocumentIndex = index; applyActiveDocument(false); }
  }, { signal: events.signal });
  listToggle.addEventListener('click', () => {
    if (sideMode === 'places') { showSide('docs'); setPanelOpen(true); }
    else setPanelOpen(collapsed);
  }, { signal: events.signal });
  placeMain.addEventListener('click', () => { if (placeOf(loadedDocumentId) === null) togglePicker(); else void switchPlace(null); }, { signal: events.signal });
  placeFolder.addEventListener('click', () => { if (placeOf(loadedDocumentId) !== null) togglePicker(); else if (barFolder !== null) void switchPlace(barFolder); }, { signal: events.signal });
  barToggle.addEventListener('click', () => setBarCollapsed(!barCollapsed, true), { signal: events.signal });
  listToggle.addEventListener('pointerenter', (event) => { if (event.pointerType === 'mouse') showBarTip(); }, { signal: events.signal });
  listToggle.addEventListener('pointerleave', () => { if (!tipPinned && document.activeElement !== listToggle) hideBarTip(); }, { signal: events.signal });
  listToggle.addEventListener('focus', () => { if (listToggle.matches(':focus-visible')) showBarTip(); }, { signal: events.signal });
  listToggle.addEventListener('blur', () => { if (!tipPinned) hideBarTip(); }, { signal: events.signal });
  listToggle.addEventListener('click', () => hideBarTip(), { signal: events.signal });
  // Esc closes the tooltip first. While collapsed, Esc that cancels note placement returns focus to the toggle.
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!barTip.hidden) { event.preventDefault(); event.stopPropagation(); hideBarTip(); return; }
    if (barCollapsed && document.querySelector('.annotation-editor[data-placing="on"]')) queueMicrotask(() => barToggle.focus({ preventScroll: true }));
  }, { signal: events.signal, capture: true });
  barNote.addEventListener('click', (event) => {
    if (!session.snapshot()) return;
    // Mouse enters place mode and waits for a click; Enter/Space places at the centre right away.
    if (event.detail === 0) session.placeNoteAtCenter(); else session.startNotePlacement();
  }, { signal: events.signal });
  barMore.addEventListener('click', () => setBarMenuOpen(barMenu.hidden), { signal: events.signal });
  menuOpinions.addEventListener('click', () => { setBarMenuOpen(false); session.toggleOpinions(); }, { signal: events.signal });
  menuTransfer.addEventListener('click', () => { setBarMenuOpen(false); session.addToChat(); }, { signal: events.signal });
  menuMarks.addEventListener('click', () => { setBarMenuOpen(false); session.toggleMarksVisible(); render(); }, { signal: events.signal });
  menuRefresh.addEventListener('click', () => { setBarMenuOpen(false); void refreshDocument(); }, { signal: events.signal });
  document.addEventListener('pointerdown', (event) => {
    if (barMenu.hidden) return;
    if (!(event.target instanceof Node) || barMenu.contains(event.target) || barMore.contains(event.target)) return;
    setBarMenuOpen(false);
  }, { signal: events.signal });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !barMenu.hidden) {
      event.preventDefault(); event.stopPropagation(); setBarMenuOpen(false); barMore.focus({ preventScroll: true });
    }
  }, { signal: events.signal });
  historyBack.addEventListener('click', () => moveDocumentHistory('back'), { signal: events.signal });
  historyForward.addEventListener('click', () => moveDocumentHistory('forward'), { signal: events.signal });
  copyLink.addEventListener('click', () => { void copyExternalLink(); }, { signal: events.signal });
  window.addEventListener('message', event => { void handleFrameLink(event); }, { signal: events.signal });
  window.addEventListener('message', event => { void media.receive(event, mediaRecordFor(event.source)); }, { signal: events.signal });
  // The record of the frame a message came from: the displayed frame, or the candidate of the open in flight. Any other source has none.
  function mediaRecordFor(source: MessageEventSource | null): MediaRecord | null {
    if (activeMedia !== null && source !== null && source === frame.contentWindow) return activeMedia;
    if (candidateMedia !== null && source !== null && candidate !== null && source === candidate.element.contentWindow) return candidateMedia;
    return null;
  }
  panelClose.addEventListener('click', () => setPanelOpen(false), { signal: events.signal });
  backdrop.addEventListener('click', () => setPanelOpen(false), { signal: events.signal });
  browse.addEventListener('click', () => { showSide('docs'); setPanelOpen(true); }, { signal: events.signal });
  refreshButton.addEventListener('click', () => { void refreshDocument(); }, { signal: events.signal });
  listRefresh.addEventListener('click', () => {
    if (sideMode === 'places') void refreshPlaces(true);
    else if (listPlace !== null) void refreshPlaceList();
    else refreshDocumentList();
  }, { signal: events.signal });
  retryOpen.addEventListener('click', () => { void refreshDocument(); }, { signal: events.signal });
  retryTransfer.addEventListener('click', () => {
    if (scopeMismatch || !support.append) return;
    retryTransfer.disabled = true;
    void host.retry().then(ack => { if (ack && !disposed) { session.acknowledge(ack.identity); setError(null); } })
      .catch(() => {}).finally(() => { if (!disposed) { retryTransfer.disabled = false; showTransferRetry(); } });
  }, { signal: events.signal });
  acceptSelection.addEventListener('click', () => {
    const pending = deferredSelection;
    if (!pending || capturePending || openPending || actionPending) return;
    void confirmReplacement().then(confirmed => {
      if (!confirmed || !deferredSelection || disposed) return;
      if (ingest(deferredSelection, true)) {
        if (selectedId !== null) void openSelected();
        else { releaseSession(); unloadFrame(); loadedDocumentId = null; frameLoaded = false; deferredSelection = null; render(); }
      }
    });
  }, { signal: events.signal });
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      setPanelOpen(false);
    }
  }, { signal: events.signal });
  searchInput.addEventListener('input', updateSearch, { signal: events.signal });
  searchInput.addEventListener('search', updateSearch, { signal: events.signal });
  searchInput.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      moveActiveDocument(event.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (documentRows().length > 0) openActiveDocument();
      return;
    }
    if (event.key === 'Escape') {
      // First Escape clears text; Escape on an empty query closes the finder (the panel handler below).
      if (searchInput.value.length > 0) {
        event.preventDefault();
        event.stopPropagation();
        clearSearch();
      }
    }
  }, { signal: events.signal });
  searchClear.addEventListener('click', clearSearch, { signal: events.signal });
  noResultsClear.addEventListener('click', clearSearch, { signal: events.signal });
  window.addEventListener('resize', applyListChrome, { signal: events.signal });
  clearButton.addEventListener('click', () => { void clearSelection(); }, { signal: events.signal });
  app.ontoolinput = (params) => {
    if (disposed) return;
    const nextScope = scopeFromToolInput(params.arguments);
    if (scopeMismatch && nextScope.workspace === scope.workspace && nextScope.threadId === scope.threadId && nextScope.instanceId === scope.instanceId) {
      scopeMismatch = false; refreshTransfer(); setError(null); showTransferRetry();
      if (support.binding && loadedDocumentId !== null && placeOf(loadedDocumentId) === null && activeView === null) offerViewRetry(text('viewNotBound'));
      render();
    }
    if (nextScope.workspace !== scope.workspace || nextScope.threadId !== scope.threadId || nextScope.instanceId !== scope.instanceId) {
      if (session.snapshot()?.dirty || session.parkedDirty(notesAreLost) || host.unresolved() || session.snapshot()?.busy) {
        scopeMismatch = true; invalidateCapture(); discardCandidate(true); releaseBinding();
        opening++; openPending = false; acting++; dropPendingSelection(); actionPending = false;
        confirmation?.resolve(false); confirmation = null;
        session.setTransferAvailability(text('scopeChangedTransfer'));
        setError(text('scopeChanged')); render(); return;
      }
      releaseSession(); session.discardParked(); resetPlaces(); invalidateCapture(); frameLoaded = false; generation++;
      scope = nextScope;
      setBarCollapsed(readCollapsed(), false);
      opening += 1;
      listing += 1;
      acting += 1;
      dropPendingSelection();
      openPending = false;
      actionPending = false;
      loadingHostState = false;
      projection = null;
      selectedId = null;
      loadedDocumentId = null;
      documents = [];
      documentsLoaded = false;
      actionToolName = null;
      unloadFrame();
      render();
    }
    startHostStateLoad();
  };
  app.ontoolresult = (result) => {
    if (disposed) return;
    if (confirmation) {
      // Generic projections have no confirm request correlation. Only the call's settled Promise authorizes discard.
      const next = readProjection(result), expected = confirmation.external ? readProjection(confirmation.external) : projection;
      if (!next || (next.state.documentId === expected?.state.documentId && next.state.documentName === expected?.state.documentName)) return;
    }
    if (matchesPendingSelection(result)) {
      void completeSelection(result);
      return;
    }
    const previousSelection = selectedId;
    const previousLoadedDocument = loadedDocumentId;
    const previousName = projection?.state.documentName;
    const before = projection;
    const next = ingest(result);
    if (next) {
      acting += 1;
      dropPendingSelection();
      actionPending = false;
      render();
    }
    if (next && previousLoadedDocument !== null && previousLoadedDocument !== selectedId) {
      // A task may switch the document without going through this screen's click handler. Queue the tombstone before the new read.
      void invalidateOpenNotes(previousLoadedDocument);
    }
    if (next && (previousSelection !== selectedId || previousName !== next.state.documentName) && selectedId !== null && documentsLoaded) void openSelected();
    // The same document selected again was edited: it is read again. A Host echo of the same revision never gets here.
    else if (next && before && next.revision > before.revision && next.status === before.status && !next.state.error
      && selectedId !== null) {
      if (openPending) editedDuringOpen = opening;
      else if (selectedId === loadedDocumentId) readEditedAgain();
    }
  };
  app.onhostcontextchanged = (context) => {
    if (disposed) return;
    const previousCrewx = isRecord(hostContext) && isRecord(hostContext.crewx) ? hostContext.crewx : {};
    const nextCrewx = isRecord(context.crewx) ? context.crewx : {};
    const effectiveContext = { ...(isRecord(hostContext) ? hostContext : {}), ...context,
      crewx: { ...previousCrewx, ...nextCrewx, annotation: {
        ...(isRecord(previousCrewx.annotation) ? previousCrewx.annotation : {}),
        ...(isRecord(nextCrewx.annotation) ? nextCrewx.annotation : {}),
      } } };
    hostContext = effectiveContext;
    support = annotationSupport(app.getHostCapabilities?.());
    // The locale comes first: the blocked reason below and the editor labels are composed in it.
    applyHostContext(effectiveContext, (nextLocale) => { locale = nextLocale; });
    session.setLocale(locale);
    refreshTransfer();
    applyEditorTheme();
    render();
    // A changed host context may have changed the model-context capability, so the current summary may be sent now.
    publisher.kick();
  };
  app.onerror = () => {
    if (disposed) return;
    setError(text('failed'));
    render();
  };
  app.onteardown = async () => {
    disposed = true;
    wakeNotesRetry?.();
    publisher.dispose();
    invalidateCapture();
    discardCandidate(false);
    releaseBinding();
    opening += 1;
    listing += 1;
    acting += 1;
    dropPendingSelection();
    confirmation?.resolve(false); confirmation = null;
    events.abort();
    host.destroy();
    bridge.dispose();
    await session.destroy();
    return {};
  };

  // An answer link a person pressed: show that exact path, through the same selection (and its discard question) a click uses.
  const openFileScreen: OpenFileScreen = {
    listed: () => !disposed && !!actionToolName && !!projection && documentsLoaded && hasAppScope(scope),
    listFailure: () => (listErrorCode === null ? null : reasonOfListCode(listErrorCode)),
    retryList: () => { listErrorCode = null; refreshDocumentList(); },
    blocked: () => disposed || capturePending || !!confirmation || scopeMismatch,
    working: () => openPending || actionPending || placeBusy || !!placesLoad,
    async find(relativeName) {
      // A path below a work folder is that folder's document or nothing: the original is never shown in its place.
      // `enterPlace` is not used here, because it opens the only changed document when the named one is not there.
      const original = needsNoPlaces(relativeName, places) ? documentAtPath(relativeName, documents) : null;
      if (original) return { id: original.id };
      if (placesState === 'idle' || placesState === 'failed') await loadPlaces();
      let folder = folderOfPath(relativeName, places);
      // A folder made after the list was read is looked for once more.
      if (!folder && relativeName.startsWith('worktree/')) { await loadPlaces(true); folder = folderOfPath(relativeName, places); }
      if (folder) {
        try {
          const catalog = await fetchCatalog(folder.name, false);
          const matches = catalog.documents.filter((entry) => entry.path.normalize('NFC') === folder.path);
          return matches.length === 1 ? { id: matches[0]!.id } : { reason: missingReason(folder.path, rootNames) };
        } catch (cause) {
          return { reason: reasonOfCode(cause instanceof ReadFailure ? cause.code : 'PLACE_CHECK_FAILED') ?? 'list-failed' };
        }
      }
      if (relativeName.startsWith('worktree/')) {
        // Without the folder list nobody knows whether the folder is gone.
        return { reason: placesState === 'denied' ? 'permission' : placesState === 'ok' ? 'work-folder-gone' : 'list-failed' };
      }
      const found = documentAtPath(relativeName, documents);
      if (found) return { id: found.id };
      try {
        await reloadOriginals();
      } catch (cause) {
        return { reason: reasonOfListCode(cause instanceof ReadFailure ? cause.code : 'FAILED') };
      }
      render();
      const added = documentAtPath(relativeName, documents);
      return added ? { id: added.id } : { reason: missingReason(relativeName, rootNames) };
    },
    shown: () => (openFailed || selectedId !== loadedDocumentId || hostSelectedDocumentId !== loadedDocumentId ? null : loadedDocumentId),
    // Nothing counts as selected while the Host is on another document than the screen: the link then selects again.
    selected: () => (selectedId === hostSelectedDocumentId ? selectedId : null),
    dirty: () => !!session.snapshot()?.dirty,
    async reload() {
      const documentId = loadedDocumentId;
      const scroll = documentId !== null && documentId === selectedId ? readingPosition() : null;
      assetCache.clear();
      openErrorCode = '';
      if (!await openSelected()) return false;
      if (documentId !== null && documentId === loadedDocumentId) restoreReadingPosition(documentId, scroll);
      return true;
    },
    async select(documentId, signal) {
      openErrorCode = '';
      keptNotes = false;
      await selectDocument(documentId, signal);
      return keptNotes ? 'kept' : 'sent';
    },
    failure: (): OpenFileReason | undefined => (openErrorCode ? reasonOfCode(openErrorCode) : undefined),
    wait: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  };

  // The link did not open and nothing is on screen: the document that was selected before is shown, as without a link.
  async function openPreviousDocument(documentId: string | null, signal: AbortSignal): Promise<void> {
    if (disposed || loadedDocumentId !== null || documentId === null || !documentsLoaded) return;
    if (selectedId === documentId) { await openSelected(); return; }
    if (signal.aborted) return;
    try {
      await locatePlace(documentId, false);
    } catch {
      return;
    }
    await selectDocument(documentId, signal);
  }

  // A read that failed leaves the Host's selection on the asked document while the earlier one stays on screen: the agent would
  // be told the wrong document, and its notes refused. The selection goes back to what is shown. Nothing is replaced, so no
  // discard question is asked.
  async function selectShownAgain(signal: AbortSignal): Promise<void> {
    const shown = loadedDocumentId;
    if (disposed || signal.aborted || shown === null || selectedId === shown || openPending || actionPending || !projection) return;
    // `switch`, not `selection`: the same document comes back with its notes and reading position, not as a replacement.
    await selectAt(shown, { kind: 'switch', scroll: readingPosition(), notice: null }, signal);
  }

  // Said above whatever is on screen, so the earlier document does not pass for the one asked for.
  function sayNotOpened(relativeName: string, reason: OpenFileReason | undefined): void {
    // Whether the document on screen is the one asked for, so that it is only old.
    const place = placeOf(loadedDocumentId);
    const inPlace = place === null ? relativeName : relativeName.startsWith(`${place}/`) ? relativeName.slice(place.length + 1) : null;
    const stale = loadedDocumentId !== null && inPlace !== null
      && documentAtPath(inPlace, listingOf(loadedDocumentId))?.id === loadedDocumentId;
    const said = interpolate(text(stale ? 'linkStale' : 'linkFailed'), { name: relativeName, why: text(reason ? `link-${reason}` : 'linkUnknown') });
    showLinkNotice(loadedDocumentId === null ? said : `${said} ${text(stale ? 'linkEarlierRead' : 'linkEarlier')}`);
    render();
  }

  app.registerTool(OPEN_FILE_TOOL, {
    description: 'Show the workspace document at this workspace-relative path.',
    inputSchema: openFileInput,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async (input, extra) => {
    if (openingFile) return openFileResult({ status: 'busy' });
    openingFile = true;
    const previous = selectedId;
    let outcome: OpenFileOutcome;
    try {
      outcome = await openFile(openFileScreen, input.relativeName, extra.signal);
    } catch {
      outcome = { status: 'cannot-open' };
    }
    try {
      if (outcome.status !== 'opened') await openPreviousDocument(previous ?? selectedId, extra.signal);
      if (outcome.status === 'cannot-open') await selectShownAgain(extra.signal);
      if (outcome.status === 'cannot-open' && !disposed && !extra.signal.aborted) sayNotOpened(input.relativeName, outcome.reason);
    } finally {
      openingFile = false;
      if (!disposed && documentsLoaded && placesState === 'idle') void loadPlaces();
    }
    return openFileResult(outcome);
  });

  // Registered once, before connect, so the first handshake advertises the tool. It is never removed, enabled or disabled after connect:
  // the list-changed notice of such a change is not awaited, and it could reject after teardown. A disposed screen refuses calls instead.
  app.registerTool(CAPTURE_FEEDBACK_TOOL, {
    description: 'Capture the loaded document view with its sticky notes as one PNG and the full text. Read-only: sends nothing to the chat.',
    inputSchema: captureFeedbackInput,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, (input, extra) => captureFeedbackForAgent(input, extra));
  render();
  void app.connect()
    .then(() => {
      if (disposed) return;
      connected = true;
      // The first ready publishes the current summary even when no mark exists yet.
      publisher.flushNow();
      const context = app.getHostContext();
      app.onhostcontextchanged?.(context ?? {});
      startHostStateLoad();
    })
    .catch(() => {
      if (disposed) return;
      setError(text('failed'));
      render();
    });
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initializeHtmlViewer, { once: true });
  else initializeHtmlViewer();
}
