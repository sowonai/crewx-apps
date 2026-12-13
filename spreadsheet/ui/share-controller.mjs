import { createShareDocument, defaultShareSelection, shouldShowSheetPicker, visibleSheets } from './share.mjs';
import { message } from './copy.mjs';

// The share copy is written with crewx_files_write, then the Host share sheet opens with crewx_docs_share.
// Every Host refusal and every wait is reported to the person; only SHARE_CANCELLED (the person closed the sheet)
// stays silent. The Share controls are re-enabled whatever the outcome.
export const SHARE_FILE_TIMEOUT_MS = 60_000;
// The Host answers crewx_docs_share only when the sheet closes, so its wait is long.
export const SHARE_SHEET_TIMEOUT_MS = 20 * 60 * 1000;

const SHARE_FILE = 'share.md';
const SHARE_STATE_FILE = 'share-state.md';
const SILENT_CODES = new Set(['SHARE_CANCELLED']);
// The App failed to build or read the share copy: an error with no code that the Host did not send.
const BUILD_FAILED = 'SHARE_BUILD_FAILED';
// JSON-RPC RequestTimeout, which the MCP SDK raises when a Host call gets no answer in time.
const RPC_REQUEST_TIMEOUT = -32001;

// Codes that have their own sentence in copy.mjs. Any other code shows the generic sentence with the code in it.
const MESSAGE_KEY_BY_CODE = Object.freeze({
  SHARE_NO_SHEETS: 'SHARE_NO_SHEETS',
  SHARE_SHEET_INVALID: 'SHARE_SHEET_INVALID',
  SHARE_TOO_LARGE: 'SHARE_TOO_LARGE',
  TOO_LARGE: 'SHARE_TOO_LARGE',
  SHARE_BUSY: 'SHARE_BUSY',
  SHARE_NOT_READY: 'SHARE_NOT_READY',
  SHARE_TIMEOUT: 'SHARE_TIMEOUT',
  SHARE_FILE_NOT_WRITTEN: 'SHARE_FILE_NOT_WRITTEN',
  FILE_NOT_FOUND: 'SHARE_FILE_NOT_FOUND',
  DOCUMENT_CHANGED: 'SHARE_DOCUMENT_CHANGED',
  INVALID_REF: 'SHARE_INVALID_REF',
  IO_ERROR: 'SHARE_IO_ERROR',
  FILES_UNAVAILABLE: 'SHARE_FILES_UNAVAILABLE',
  READ_ONLY: 'SHARE_READ_ONLY',
  MCP_APP_UPDATE_READ_ONLY: 'SHARE_UPDATE_READ_ONLY',
  SHARE_LIMIT: 'SHARE_LIMIT',
  SHARE_UNAVAILABLE: 'SHARE_UNAVAILABLE',
  SHARE_NOT_LOGGED_IN: 'SHARE_NOT_LOGGED_IN',
  SHARE_BUILD_FAILED: 'SHARE_BUILD_FAILED',
});

/**
 * The code a failed share step reports: the Host's string code, the SDK's request timeout, or another JSON-RPC number.
 * An error with none of these is the App's own failure (for example a model it cannot read), so it is reported as
 * SHARE_BUILD_FAILED and never as an unknown code.
 */
export function shareErrorCode(error) {
  if (typeof error?.code === 'string' && error.code) return error.code;
  if (error?.code === RPC_REQUEST_TIMEOUT) return 'SHARE_TIMEOUT';
  if (typeof error?.code === 'number') return String(error.code);
  return BUILD_FAILED;
}

/** The sentence shown for a failed share step. Every failure gets one. */
export function shareFailureMessage(error) {
  const code = shareErrorCode(error);
  const key = MESSAGE_KEY_BY_CODE[code];
  return key ? message(key) : message('shareFailedWithCode', { code });
}

// Settles with the call's answer, or rejects with SHARE_TIMEOUT when no answer arrives in time. The Host call keeps
// running on its own; the screen just stops waiting for it.
function bounded(pending, ms) {
  let timer = null;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('SHARE_TIMEOUT'), { code: 'SHARE_TIMEOUT' })), ms);
  });
  return Promise.race([pending, deadline]).finally(() => clearTimeout(timer));
}

/**
 * The share flow, kept free of the DOM so a test can drive it with a fake Host.
 * - callHost(name, args, options): one Host tool call; it rejects with `{ code }` when the Host refuses.
 * - getModel(), getWorkbookId(): the open workbook, read when each step starts.
 * - openPicker(sheets, defaults): shows the sheet picker when the workbook has two or more visible sheets.
 * - notify(entry, kind), setStatus(entry), setBusy(busy): what the person sees.
 * - reportError(error): receives an App failure (one with no code) for the developer; the person sees its sentence only.
 */
export function createShareController({
  callHost,
  getModel,
  getWorkbookId,
  openPicker,
  notify,
  setStatus,
  setBusy,
  reportError = (error) => console.error(error),
  fileTimeoutMs = SHARE_FILE_TIMEOUT_MS,
  sheetTimeoutMs = SHARE_SHEET_TIMEOUT_MS,
}) {
  let sharing = false;

  const hostCall = (name, args, ms, options = {}) => bounded(
    new Promise((resolve) => resolve(callHost(name, args, { timeout: ms, ...options }))),
    ms,
  );

  async function findFile(ref) {
    const prefix = ref.slice(0, ref.lastIndexOf('/') + 1);
    let after;
    do {
      const page = await hostCall('crewx_files_list', { prefix, ...(after ? { after } : {}) }, fileTimeoutMs);
      const item = page?.items?.find((candidate) => candidate.ref === ref);
      if (item) return item;
      after = page?.next ?? null;
    } while (after);
    return null;
  }

  async function readFile(ref) {
    const item = await findFile(ref);
    return item ? hostCall('crewx_files_read', { ref }, fileTimeoutMs) : null;
  }

  async function writeFile(ref, text) {
    const current = await findFile(ref);
    const written = await hostCall('crewx_files_write', { ref, text, expectedVersion: current?.version ?? null }, fileTimeoutMs);
    // A write that answers without a version did not store the file, so the share must not go on.
    if (typeof written?.version !== 'string') throw Object.assign(new Error('crewx_files_write'), { code: 'SHARE_FILE_NOT_WRITTEN' });
    return written;
  }

  async function readPublicSheets(workbookId) {
    const file = await readFile(`${workbookId}/${SHARE_STATE_FILE}`);
    if (!file) return null;
    try {
      const saved = JSON.parse(file.text);
      return saved?.version === 1 && Array.isArray(saved.sheets) ? saved.sheets.filter((name) => typeof name === 'string') : [];
    } catch {
      return [];
    }
  }

  // Works out the default selection. Returns null after it has told the person why it could not.
  async function prepare() {
    if (sharing) {
      notify(message('SHARE_BUSY'), 'error');
      return null;
    }
    const model = getModel();
    const workbookId = getWorkbookId();
    if (!model || !workbookId) {
      notify(message('SHARE_NOT_READY'), 'error');
      return null;
    }
    sharing = true;
    setBusy(true);
    try {
      const sheets = visibleSheets(model);
      if (!sheets.length) {
        notify(message('SHARE_NO_SHEETS'), 'error');
        return null;
      }
      const publicSheets = await readPublicSheets(workbookId);
      const activeSheet = model.getSelectedView?.()?.sheet ?? model.getSelectedSheet?.() ?? 0;
      return { sheets, defaults: defaultShareSelection(sheets, activeSheet, publicSheets) };
    } catch (error) {
      if (shareErrorCode(error) === BUILD_FAILED) reportError(error);
      notify(shareFailureMessage(error), 'error');
      return null;
    } finally {
      sharing = false;
      setBusy(false);
    }
  }

  /** The Share button: show the picker when there is a choice to make, otherwise share the one visible sheet. */
  async function start() {
    const prepared = await prepare();
    if (!prepared) return;
    if (shouldShowSheetPicker(prepared.sheets)) {
      openPicker(prepared.sheets, prepared.defaults);
      return;
    }
    await finish(prepared.defaults);
  }

  /** Writes the share copy of the chosen sheets, opens the Host share sheet on it, then remembers the selection. */
  async function finish(sheetNames) {
    if (sharing) {
      notify(message('SHARE_BUSY'), 'error');
      return;
    }
    const model = getModel();
    const workbookId = getWorkbookId();
    if (!model || !workbookId) {
      notify(message('SHARE_NOT_READY'), 'error');
      return;
    }
    if (!Array.isArray(sheetNames) || !sheetNames.length) {
      notify(message('SHARE_NO_SHEETS'), 'error');
      return;
    }
    sharing = true;
    setBusy(true);
    setStatus(message('sharePreparing'));
    try {
      const shareDocument = createShareDocument(model, sheetNames);
      const ref = `${workbookId}/${SHARE_FILE}`;
      await writeFile(ref, shareDocument.text);
      setStatus(message('shareOpening'));
      await hostCall('crewx_docs_share', { ref }, sheetTimeoutMs, { resetTimeoutOnProgress: true, onprogress: () => {} });
      try {
        await writeFile(`${workbookId}/${SHARE_STATE_FILE}`, `${JSON.stringify({ version: 1, sheets: shareDocument.sheetNames })}\n`);
      } catch {
        notify(message('shareStateFailed'), 'error');
      }
    } catch (error) {
      if (SILENT_CODES.has(shareErrorCode(error))) return;
      // A coded refusal from the App's own checks (too large, no sheets) keeps its code; an error with no code is the App
      // failing to build the copy, reported for the developer and shown as SHARE_BUILD_FAILED.
      if (shareErrorCode(error) === BUILD_FAILED) reportError(error);
      notify(shareFailureMessage(error), 'error');
    } finally {
      sharing = false;
      setBusy(false);
      setStatus(null);
    }
  }

  return { start, finish, isBusy: () => sharing };
}
