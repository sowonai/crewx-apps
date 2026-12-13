import { App } from '@modelcontextprotocol/ext-apps';
import { ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js';
import React, { createElement, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { IronCalc, init as initIronCalc, Model } from '@ironcalc/workbook';
import '@ironcalc/workbook/style.css';
import { createSaveSnapshot, createSerialActionQueue, encodeBase64Url, selectAutoOpenWorkbook, shouldDeferWorkbookOpen } from './action-helpers.mjs';
import { createViewContextPayload, createViewContextReporter } from './view-context.mjs';
import { createShareController } from './share-controller.mjs';
import { createDraftReporter } from './draft-report.mjs';
import { ERROR_CODES, message, readLocale, say, tIn } from './copy.mjs';

const $ = (id) => document.getElementById(id);
const app = new App({ name: 'Spreadsheet', version: '0.2.0' });
const draftReporter = createDraftReporter((notification) => app.notification(notification));
const ui = {
  home: $('home'), loading: $('loading'), viewer: $('viewer'),
  drop: $('drop-zone'), file: $('file-input'), pick: $('file-pick'),
  workspace: $('workspace-files'), previous: $('previous-workbooks'),
  notice: $('notice'), selectedName: $('selected-name'), report: $('import-report'),
  reportToggle: $('report-toggle'), reportBadge: $('report-badge'), reportPopover: $('import-report-popover'),
  reportClose: $('close-import-report'),
  share: $('share-workbook'), shareDialog: $('share-dialog'), shareOptions: $('share-sheet-options'),
  shareCancel: $('share-cancel'), shareSelected: $('share-selected'),
  save: $('save-workbook'), dirty: $('dirty-state'),
  unsavedDialog: $('unsaved-dialog'), saveAndContinue: $('save-and-continue'),
  discardChanges: $('discard-changes'), keepEditing: $('keep-editing'),
  conflictDialog: $('conflict-dialog'), reloadWorkbook: $('reload-workbook'), conflictKeepEditing: $('conflict-keep-editing'),
  grid: $('ironcalc-root'), back: $('back-to-picker'), status: $('status'), footer: $('footer'),
};

let actionToolName = '';
let currentWorkbookId = '';
let currentModel = null;
let activeLoadId = '';
let wasmReady = false;
let wasmPromise = null;
let latestState = {};
let screenReady = false;
let reactRoot = null;
let stopViewContextTracking = null;
let lastViewContextStatus = '';
let hostTools = new Set();
let pendingShareNames = [];
let openedSha256 = '';
let isDirty = false;
let isSaving = false;
let pendingNavigation = null;
let queuedWorkbook = null;
let dirtyCheckTimer = null;
let dirtyCheckVersion = 0;
// English is the default; the host locale switches the screen to Korean when it starts with "ko".
let locale = 'en';
// What is on screen is kept as data (message keys and the lists) so a change of host locale draws it again.
let noticeEntry = null;
let noticeKind = 'info';
let statusEntry = null;
let statusKind = 'info';
let loadingEntry = message('importing');
let workspaceItems = null;
let previousItems = null;
let shownReport = null;
let selectedNameIsFallback = false;
const t = (key, vars) => tIn(locale, key, vars);
const SAVE_ACTION_OPTIONS = { timeout: 20 * 60 * 1000, resetTimeoutOnProgress: true };
const callServerTool = createSerialActionQueue((actionId, input, options) => app.callServerTool({
  name: actionToolName,
  arguments: { actionId, input },
}, options));

// `entry` is a message ({ key, vars }) or null to clear the notice.
function showNotice(entry, kind = 'info') {
  noticeEntry = entry || null;
  noticeKind = kind;
  ui.notice.textContent = say(locale, noticeEntry);
  ui.notice.dataset.kind = kind;
  ui.notice.hidden = !noticeEntry;
}

function messageFor(code) {
  return ERROR_CODES.includes(code) ? message(code) : message('importFailedWithCode', { code: code || 'UNKNOWN_ERROR' });
}

function errorCode(result) {
  const text = result?.content?.find((item) => item.type === 'text')?.text ?? '';
  return text.split(':', 1)[0] || result?.structuredContent?.error?.code || 'ACTION_FAILED';
}

async function runAction(actionId, input = {}, options = undefined) {
  if (!actionToolName) throw new Error('ACTIONS_UNAVAILABLE');
  const result = await callServerTool(actionId, input, options);
  if (result.isError) {
    const code = errorCode(result);
    if (code === 'ACTION_PENDING') return { pending: true };
    throw Object.assign(new Error(code), { code });
  }
  return result.structuredContent?.result ?? result.structuredContent ?? {};
}

function hostErrorCode(result) {
  const text = result?.content?.find((item) => item.type === 'text')?.text ?? '';
  return result?.structuredContent?.error?.code || text.split(':', 1)[0] || 'IO_ERROR';
}

async function callHostTool(name, args, options) {
  const result = await app.callServerTool({ name, arguments: args }, options);
  if (result.isError) throw Object.assign(new Error(name), { code: hostErrorCode(result) });
  const structured = result.structuredContent ?? {};
  return structured.result ?? structured;
}

function openSharePicker(sheets, defaults) {
  pendingShareNames = [...defaults];
  ui.shareOptions.replaceChildren();
  const checked = new Set(defaults);
  for (const sheet of sheets) {
    const label = document.createElement('label');
    label.className = 'share-sheet-option';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = sheet.name;
    input.checked = checked.has(sheet.name);
    const name = document.createElement('span');
    name.textContent = sheet.name;
    label.append(input, name);
    ui.shareOptions.append(label);
  }
  ui.shareDialog.showModal();
}

// The share flow lives in ui/share-controller.mjs. This screen supplies the Host bridge and what the person sees.
const shareController = createShareController({
  callHost: callHostTool,
  getModel: () => currentModel,
  getWorkbookId: () => currentWorkbookId,
  openPicker: openSharePicker,
  notify: showNotice,
  setStatus,
  setBusy: (busy) => {
    ui.share.disabled = busy;
    ui.shareSelected.disabled = busy;
  },
});

function bindShareControls() {
  ui.share.addEventListener('click', () => { void shareController.start(); });
  ui.shareCancel.addEventListener('click', () => ui.shareDialog.close());
  ui.shareSelected.addEventListener('click', () => {
    pendingShareNames = [...ui.shareOptions.querySelectorAll('input[type="checkbox"]:checked')].map((input) => input.value);
    ui.shareDialog.close();
    void shareController.finish(pendingShareNames);
  });
  ui.shareDialog.addEventListener('cancel', () => { pendingShareNames = []; });
}

async function initWasm() {
  if (wasmReady) return;
  if (wasmPromise) return wasmPromise;
  wasmPromise = (async () => {
    const encoded = $('ironcalc-wasm-gzip').textContent.trim();
    const compressed = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
    if (typeof DecompressionStream !== 'function') throw new Error('WASM_DECOMPRESSION_UNAVAILABLE');
    const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip'));
    const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    await initIronCalc({ module_or_path: bytes });
    wasmReady = true;
  })();
  try { await wasmPromise; } finally { wasmPromise = null; }
}

function renderReport(report) {
  closeImportReport();
  shownReport = { report };
  drawReport();
}

function drawReport() {
  const { report } = shownReport;
  const droppedCount = (report?.dropped ?? []).reduce((sum, item) => sum + (Number(item.count) || 0), 0);
  ui.reportBadge.textContent = t('reportBadge', { count: droppedCount });
  ui.reportBadge.hidden = droppedCount === 0;
  ui.reportToggle.setAttribute('aria-label', droppedCount ? t('reportToggleLabelWithDropped', { count: droppedCount }) : t('reportToggleLabel'));
  if (!report) {
    ui.report.innerHTML = `<p class="muted">${escapeHtml(t('reportUnavailable'))}</p>`;
    return;
  }
  const preserved = report.preserved ?? {};
  const sheets = (report.sheets ?? []).map((sheet) => `<li><strong>${escapeHtml(sheet.name)}</strong><span>${escapeHtml(t('reportSheetFormulas', { dimension: sheet.dimension, count: Number(sheet.formulaCells) || 0 }))}</span></li>`).join('');
  const dropped = (report.dropped ?? []).map((item) => {
    const anchorText = (item.items ?? []).filter((location) => location.sheet && location.cell)
      .map((location) => `${location.sheet}!${location.cell}`).join(', ');
    const reason = droppedReason(item);
    return `<li><strong>${escapeHtml(t('reportDroppedItem', { label: droppedLabel(item.type), count: Number(item.count) || 0 }))}</strong><span>${escapeHtml(anchorText ? t('reportDroppedWhere', { reason, where: anchorText }) : reason)}</span></li>`;
  }).join('');
  const changed = Number(report.recalc?.changedCells) || 0;
  const examples = (report.recalc?.examples ?? []).map((item) => `<li><code>${escapeHtml(item.cell)}</code>: ${escapeHtml(displayValue(item.before))} → ${escapeHtml(displayValue(item.after))}</li>`).join('');
  ui.report.innerHTML = `
    <div class="report-columns">
      <section><h3>${escapeHtml(t('reportImported'))}</h3><p>${escapeHtml(t('reportSummary', { sheets: (report.sheets ?? []).length, formulas: totalFormulas(report) }))}</p>
        <ul class="compact">${sheets || `<li>${escapeHtml(t('reportNoSheets'))}</li>`}</ul>
        <p class="muted">${escapeHtml(t('reportPreserved', {
    merged: Number(preserved.mergedRanges) || 0,
    frozen: Number(preserved.frozenPaneSheets) || 0,
    conditional: Number(preserved.conditionalFormattingRules) || 0,
    formats: Number(preserved.customNumberFormats) || 0,
  }))}</p>
      </section>
      <section><h3>${escapeHtml(t('reportRecalculated'))}</h3><p>${escapeHtml(t('reportRecalcChanged', { count: changed }))}</p>
        ${examples ? `<ul class="compact">${examples}</ul>` : `<p class="muted">${escapeHtml(t('reportNoRecalcChanges'))}</p>`}
      </section>
      <section><h3>${escapeHtml(t('reportNotImported'))}</h3><p>${escapeHtml(t('reportNotImportedCount', { count: droppedCount }))}</p>
        ${dropped ? `<ul class="compact">${dropped}</ul>` : `<p class="muted">${escapeHtml(t('reportNoDropped'))}</p>`}
      </section>
    </div>`;
}

function totalFormulas(report) {
  return (report.sheets ?? []).reduce((sum, sheet) => sum + (Number(sheet.formulaCells) || 0), 0);
}

const DROPPED_TYPES = { chart: 'Chart', pivotTable: 'PivotTable', image: 'Image', externalLink: 'ExternalLink' };

function droppedLabel(type) {
  return DROPPED_TYPES[type] ? t(`dropped${DROPPED_TYPES[type]}`) : type;
}

// The server describes why an item was left out in English; a known kind reads in the screen's language instead.
function droppedReason(item) {
  return DROPPED_TYPES[item.type] ? t(`droppedReason${DROPPED_TYPES[item.type]}`) : item.reason;
}

function displayValue(value) {
  if (value === null || value === undefined) return t('emptyValue');
  if (typeof value === 'string') return value;
  return String(value);
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/gu, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function showPicker() {
  closeImportReport();
  detachViewContextTracking();
  void viewContextReporter.close();
  lastViewContextStatus = '';
  currentWorkbookId = '';
  currentModel = null;
  openedSha256 = '';
  updateDirtyState(false);
  activeLoadId = '';
  selectedNameIsFallback = false;
  document.title = '';
  ui.home.hidden = false;
  ui.loading.hidden = true;
  ui.viewer.hidden = true;
  ui.footer.hidden = true;
  if (reactRoot) reactRoot.render(null);
  showNotice(null);
}

function showLoading(entry) {
  closeImportReport();
  ui.home.hidden = true;
  ui.viewer.hidden = true;
  ui.loading.hidden = false;
  ui.footer.hidden = true;
  loadingEntry = entry;
  $('loading-label').textContent = say(locale, entry);
  showNotice(null);
}

async function refreshLists() {
  try {
    const workspaceResult = await runAction('list_xlsx');
    const workbookResult = await runAction('list_workbooks');
    drawWorkspaceFiles(workspaceResult.items ?? []);
    drawPreviousWorkbooks(workbookResult.items ?? []);
  } catch (error) {
    showNotice(messageFor(error.code ?? error.message), 'error');
    // Without this the two lists keep their "loading" text after a failure.
    ui.workspace.innerHTML = `<p class="empty-list">${escapeHtml(t('listLoadFailed'))}</p>`;
    ui.previous.innerHTML = `<p class="empty-list">${escapeHtml(t('listLoadFailed'))}</p>`;
  }
}

function drawWorkspaceFiles(items) {
  workspaceItems = items;
  if (!items.length) {
    ui.workspace.innerHTML = `<p class="empty-list">${escapeHtml(t('noWorkspaceFiles'))}</p>`;
    return;
  }
  ui.workspace.innerHTML = items.map((item) => `<button type="button" class="file-row" data-ref="${escapeHtml(item.ref)}">
    <span class="file-mark" aria-hidden="true">XLSX</span><span class="file-info"><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(item.ref)} · ${formatBytes(item.bytes)}</small></span><span class="chevron" aria-hidden="true">›</span>
  </button>`).join('');
  for (const button of ui.workspace.querySelectorAll('[data-ref]')) button.addEventListener('click', () => importWorkspace(button.dataset.ref));
}

function drawPreviousWorkbooks(items) {
  previousItems = items;
  if (!items.length) {
    ui.previous.innerHTML = `<p class="empty-list">${escapeHtml(t('noPreviousWorkbooks'))}</p>`;
    return;
  }
  ui.previous.innerHTML = items.map((item) => `<button type="button" class="file-row" data-workbook="${escapeHtml(item.workbookId)}" data-name="${escapeHtml(item.name)}">
    <span class="file-mark saved" aria-hidden="true">IC</span><span class="file-info"><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(item.source)} · ${formatDate(item.importedAt)} · ${escapeHtml(t('previousSheetCount', { count: Number(item.sheetCount) || 0 }))}</small></span><span class="chevron" aria-hidden="true">›</span>
  </button>`).join('');
  for (const button of ui.previous.querySelectorAll('[data-workbook]')) button.addEventListener('click', () => openWorkbook(button.dataset.workbook, button.dataset.name));
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  return `${(value / (1024 * 1024) >= 1 ? value / (1024 * 1024) : value / 1024).toFixed(1)} ${value / (1024 * 1024) >= 1 ? 'MiB' : 'KiB'}`;
}

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat(locale === 'ko' ? 'ko-KR' : 'en-US', { dateStyle: 'medium' }).format(date);
}

// `entry` is a message ({ key, vars }) or null to clear the status line.
function setStatus(entry, kind = 'info') {
  statusEntry = entry || null;
  statusKind = kind;
  ui.status.textContent = say(locale, statusEntry);
  ui.status.dataset.kind = kind;
  ui.status.hidden = !statusEntry;
}

function updateDirtyState(dirty) {
  isDirty = Boolean(dirty);
  ui.dirty.hidden = !isDirty;
  ui.save.disabled = !isDirty || isSaving;
  // The Host asks the person before it closes a window that reports unsaved work.
  draftReporter.report(isDirty);
}

async function bytesSha256(bytes) {
  if (!globalThis.crypto?.subtle) throw Object.assign(new Error('SAVE_CRYPTO_UNAVAILABLE'), { code: 'SAVE_CRYPTO_UNAVAILABLE' });
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function scheduleDirtyCheck() {
  if (!currentModel || isSaving) return;
  updateDirtyState(true);
  clearTimeout(dirtyCheckTimer);
  const version = ++dirtyCheckVersion;
  dirtyCheckTimer = setTimeout(async () => {
    if (version !== dirtyCheckVersion || !currentModel) return;
    try {
      const digest = await bytesSha256(currentModel.toBytes());
      if (version === dirtyCheckVersion) updateDirtyState(digest !== openedSha256);
    } catch (error) {
      showNotice(messageFor(error.code ?? error.message), 'error');
    }
  }, 180);
}

function requestNavigation(action) {
  if (isSaving) return;
  if (!isDirty) {
    void action();
    return;
  }
  pendingNavigation = action;
  ui.unsavedDialog.showModal();
}

function continueNavigation() {
  const action = pendingNavigation;
  pendingNavigation = null;
  if (action) void action();
}

async function reloadCurrentWorkbook() {
  const workbookId = currentWorkbookId;
  const name = ui.selectedName.textContent;
  ui.conflictDialog.close();
  updateDirtyState(false);
  openedSha256 = '';
  currentModel = null;
  currentWorkbookId = '';
  activeLoadId = '';
  await openWorkbook(workbookId, name);
  flushQueuedWorkbook();
}

function flushQueuedWorkbook() {
  const queued = queuedWorkbook;
  queuedWorkbook = null;
  if (queued) requestNavigation(() => openWorkbook(queued.workbookId, queued.name, queued.report));
}

async function saveWorkbook() {
  if (!currentModel || !currentWorkbookId || isSaving) return false;
  const saveTarget = createSaveSnapshot({ model: currentModel, workbookId: currentWorkbookId, expectedSha256: openedSha256 });
  isSaving = true;
  ui.grid.inert = true;
  ui.save.disabled = true;
  ui.back.disabled = true;
  ui.share.disabled = true;
  setStatus(message('savePreparing'));
  let saveId = '';
  let conflict = false;
  try {
    const bytes = saveTarget.model.toBytes();
    const digest = await bytesSha256(bytes);
    if (digest === saveTarget.expectedSha256) {
      updateDirtyState(false);
      return true;
    }
    const session = await runAction('save_begin', {
      workbookId: saveTarget.workbookId,
      expectedSha256: saveTarget.expectedSha256,
      bytes: bytes.byteLength,
      sha256: digest,
    }, SAVE_ACTION_OPTIONS);
    saveId = session.saveId;
    const segmentBytes = Math.floor(session.segmentChars * 3 / 4);
    const requestBytes = segmentBytes * session.maxSegments;
    for (let offset = 0; offset < bytes.length;) {
      const end = Math.min(bytes.length, offset + requestBytes);
      const chunks = [];
      for (let start = offset; start < end; start += segmentBytes) {
        chunks.push(encodeBase64Url(bytes.subarray(start, Math.min(end, start + segmentBytes))));
      }
      const next = await runAction('save_chunk', { workbookId: saveTarget.workbookId, saveId, offset, chunks }, SAVE_ACTION_OPTIONS);
      if (next.pending) throw Object.assign(new Error('SAVE_PENDING'), { code: 'SAVE_PENDING' });
      if (!Number.isSafeInteger(next.nextOffset) || next.nextOffset <= offset || next.nextOffset > bytes.length) throw Object.assign(new Error('SAVE_SEQUENCE_INVALID'), { code: 'SAVE_SEQUENCE_INVALID' });
      offset = next.nextOffset;
      setStatus(message('saveProgress', { percent: Math.min(100, Math.round((offset / bytes.length) * 100)) }));
    }
    const result = await runAction('save_commit', { workbookId: saveTarget.workbookId, saveId }, SAVE_ACTION_OPTIONS);
    if (result.pending) throw Object.assign(new Error('SAVE_PENDING'), { code: 'SAVE_PENDING' });
    saveId = '';
    if (currentModel === saveTarget.model && currentWorkbookId === saveTarget.workbookId) {
      openedSha256 = result.sha256;
      updateDirtyState(false);
    }
    setStatus(message('saveSaved'));
    return true;
  } catch (error) {
    const code = error?.code ?? error?.message ?? '';
    if (saveId) {
      try { await runAction('save_cancel', { workbookId: saveTarget.workbookId, saveId }, SAVE_ACTION_OPTIONS); } catch { /* interrupted sessions do not change workbook.ic */ }
    }
    if (code === 'SAVE_CONFLICT') {
      conflict = true;
      pendingNavigation = null;
      ui.conflictDialog.showModal();
    } else {
      showNotice(messageFor(code), 'error');
      setStatus(message('saveFailed'), 'error');
    }
    return false;
  } finally {
    isSaving = false;
    ui.grid.inert = false;
    ui.back.disabled = false;
    ui.share.disabled = shareController.isBusy();
    ui.save.disabled = !isDirty;
    if (!conflict) flushQueuedWorkbook();
  }
}

function bindSaveControls() {
  ui.save.addEventListener('click', () => { void saveWorkbook(); });
  ui.back.addEventListener('click', () => requestNavigation(async () => { showPicker(); await refreshLists(); }));
  const maybeChanged = () => scheduleDirtyCheck();
  for (const type of ['keyup', 'input', 'paste', 'cut', 'pointerup']) ui.grid.addEventListener(type, maybeChanged, true);
  window.addEventListener('beforeunload', (event) => {
    if (!isDirty) return;
    event.preventDefault();
    event.returnValue = '';
  });
  ui.saveAndContinue.addEventListener('click', async () => {
    const action = pendingNavigation;
    pendingNavigation = null;
    ui.unsavedDialog.close();
    if (await saveWorkbook() && action) await action();
  });
  ui.discardChanges.addEventListener('click', () => {
    ui.unsavedDialog.close();
    updateDirtyState(false);
    continueNavigation();
  });
  ui.keepEditing.addEventListener('click', () => {
    pendingNavigation = null;
    ui.unsavedDialog.close();
  });
  ui.unsavedDialog.addEventListener('cancel', () => { pendingNavigation = null; });
  ui.reloadWorkbook.addEventListener('click', () => { void reloadCurrentWorkbook(); });
  ui.conflictKeepEditing.addEventListener('click', () => {
    ui.conflictDialog.close();
    flushQueuedWorkbook();
  });
}

function setImportReportOpen(open, { restoreFocus = false } = {}) {
  ui.reportPopover.hidden = !open;
  ui.reportToggle.setAttribute('aria-expanded', String(open));
  if (!open && restoreFocus && !ui.viewer.hidden) {
    requestAnimationFrame(() => {
      if (ui.reportPopover.hidden && !ui.viewer.hidden) ui.reportToggle.focus({ preventScroll: true });
    });
  }
}

function closeImportReport(options) {
  if (!ui.reportPopover || ui.reportPopover.hidden) return;
  setImportReportOpen(false, options);
}

function bindImportReportControls() {
  ui.reportToggle.addEventListener('click', () => {
    setImportReportOpen(ui.reportPopover.hidden);
  });
  ui.reportClose.addEventListener('click', () => closeImportReport({ restoreFocus: true }));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !ui.reportPopover.hidden) {
      event.preventDefault();
      event.stopPropagation();
      closeImportReport({ restoreFocus: true });
    }
  });
  document.addEventListener('click', (event) => {
    if (ui.reportPopover.hidden || ui.reportPopover.contains(event.target) || ui.reportToggle.contains(event.target)) return;
    closeImportReport({ restoreFocus: true });
  }, true);
}

function currentViewContextPayload() {
  const viewport = ui.grid.querySelector('.ic-worksheet-wrapper');
  if (!viewport) return null;
  const rect = viewport.getBoundingClientRect();
  return createViewContextPayload({
    workbookId: currentWorkbookId,
    workbookName: ui.selectedName.textContent,
    locale,
    model: currentModel,
    width: viewport.clientWidth || rect.width,
    height: viewport.clientHeight || rect.height,
  });
}

const VIEW_CONTEXT_STATUS_KEYS = {
  pending: 'contextPending',
  shared: 'contextShared',
  cleared: 'contextCleared',
  unsupported: 'contextUnsupported',
  error: 'contextError',
};

function updateViewContextStatus(status) {
  if (status === lastViewContextStatus || !currentModel || ui.footer.hidden) return;
  lastViewContextStatus = status;
  const key = VIEW_CONTEXT_STATUS_KEYS[status];
  if (key) setStatus(message('workbookStatusWithContext', { status: message('workbookStatus'), context: message(key) }), status === 'error' ? 'error' : 'info');
}

const viewContextReporter = createViewContextReporter({
  app,
  getPayload: currentViewContextPayload,
  onStatus: updateViewContextStatus,
});

function detachViewContextTracking() {
  stopViewContextTracking?.();
  stopViewContextTracking = null;
}

function attachViewContextTracking() {
  detachViewContextTracking();
  const schedule = () => viewContextReporter.schedule();
  const eventTypes = ['pointerdown', 'pointermove', 'pointerup', 'click', 'keydown', 'keyup', 'wheel'];
  for (const type of eventTypes) ui.grid.addEventListener(type, schedule);
  ui.grid.addEventListener('scroll', schedule, true);
  window.addEventListener('resize', schedule);

  let observer = null;
  if (typeof ResizeObserver === 'function') {
    observer = new ResizeObserver(schedule);
    observer.observe(ui.grid);
    if (ui.grid.parentElement) observer.observe(ui.grid.parentElement);
  }
  stopViewContextTracking = () => {
    for (const type of eventTypes) ui.grid.removeEventListener(type, schedule);
    ui.grid.removeEventListener('scroll', schedule, true);
    window.removeEventListener('resize', schedule);
    observer?.disconnect();
  };
}

async function importWorkspace(ref) {
  if (isDirty) {
    requestNavigation(() => importWorkspace(ref));
    return;
  }
  showLoading(message('loadingWorkspaceFile'));
  setStatus(message('originalReadOnly'));
  try {
    const result = await runAction('import_xlsx', { ref });
    if (result.pending) {
      setStatus(message('importContinues'));
      return;
    }
    await openWorkbook(result.workbookId, result.name, result.report);
  } catch (error) {
    showPicker();
    showNotice(messageFor(error.code ?? error.message), 'error');
    setStatus(message('noWorkbookCreated'));
  }
}

async function uploadFile(file) {
  if (!file) return;
  if (isDirty) {
    requestNavigation(() => uploadFile(file));
    return;
  }
  if (!/\.xlsx$/iu.test(file.name) || /\.(?:xls|xlsm)$/iu.test(file.name)) {
    showNotice(messageFor('XLSX_EXTENSION_UNSUPPORTED'), 'error');
    return;
  }
  if (file.size > 20 * 1024 * 1024) {
    showNotice(messageFor('FILE_TOO_LARGE'), 'error');
    return;
  }
  let uploadId = '';
  showLoading(message('loadingLocalFile'));
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const session = await runAction('upload_begin', { bytes: bytes.byteLength, hash, name: file.name });
    uploadId = session.uploadId;
    const segmentBytes = Math.floor(session.segmentChars * 3 / 4);
    const requestBytes = segmentBytes * session.maxSegments;
    for (let offset = 0; offset < bytes.length;) {
      const end = Math.min(bytes.length, offset + requestBytes);
      const chunks = [];
      for (let start = offset; start < end; start += segmentBytes) {
        const segment = bytes.subarray(start, Math.min(end, start + segmentBytes));
        chunks.push(encodeBase64Url(segment));
      }
      const next = await runAction('upload_chunk', { uploadId, offset, chunks });
      if (next.pending) {
        setStatus(message('uploadContinues'));
        return;
      }
      setStatus(message('uploadProgress', { percent: Math.min(100, Math.round((next.nextOffset / bytes.length) * 100)) }));
      offset = next.nextOffset;
    }
    const result = await runAction('upload_commit', { uploadId });
    uploadId = '';
    if (result.pending) {
      setStatus(message('importContinues'));
      return;
    }
    await openWorkbook(result.workbookId, result.name, result.report);
  } catch (error) {
    if (uploadId) {
      try { await runAction('upload_cancel', { uploadId }); } catch { /* the server also cleans the upload after commit */ }
    }
    showPicker();
    showNotice(messageFor(error.code ?? error.message), 'error');
    setStatus(message('noWorkbookCreated'));
  } finally {
    ui.file.value = '';
  }
}

function decodeBase64url(value) {
  const padded = value.replace(/-/gu, '+').replace(/_/gu, '/') + '='.repeat((4 - value.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function openWorkbook(workbookId, name = '', report = null) {
  if (!workbookId || (currentWorkbookId === workbookId && currentModel) || activeLoadId === workbookId) return;
  if (shouldDeferWorkbookOpen({ isSaving, currentWorkbookId, nextWorkbookId: workbookId })) {
    queuedWorkbook = { workbookId, name, report };
    return;
  }
  if (currentWorkbookId && currentWorkbookId !== workbookId && isDirty) {
    requestNavigation(() => openWorkbook(workbookId, name, report));
    return;
  }
  detachViewContextTracking();
  void viewContextReporter.close();
  lastViewContextStatus = '';
  activeLoadId = workbookId;
  showLoading(message('loadingWorkbook'));
  try {
    await initWasm();
    const pages = [];
    let offset = 0;
    let firstPage = null;
    let version = '';
    do {
      const page = await runAction('read_workbook', { workbookId, offset });
      if (!firstPage) {
        firstPage = page;
        version = page.version;
      } else if (page.version !== version) {
        throw Object.assign(new Error('SAVE_CONFLICT'), { code: 'SAVE_CONFLICT' });
      }
      pages.push(decodeBase64url(page.chunk));
      offset = page.nextOffset;
      if (!page.hasMore) break;
      if (pages.length > 4096) throw new Error('WORKBOOK_TOO_LARGE');
    } while (true);
    if (activeLoadId !== workbookId) return;
    const totalLength = pages.reduce((sum, chunk) => sum + chunk.length, 0);
    const bytes = new Uint8Array(totalLength);
    let cursor = 0;
    for (const page of pages) { bytes.set(page, cursor); cursor += page.length; }
    const model = Model.fromBytes(bytes, 'en');
    currentWorkbookId = workbookId;
    currentModel = model;
    const shaMatch = typeof version === 'string' ? version.match(/^sha256-([a-f0-9]{64})$/u) : null;
    if (!shaMatch) throw Object.assign(new Error('WORKBOOK_BYTES_INVALID'), { code: 'WORKBOOK_BYTES_INVALID' });
    openedSha256 = shaMatch[1];
    updateDirtyState(false);
    const actualReport = report ?? firstPage?.report;
    const openedName = name || latestState.workbookName;
    selectedNameIsFallback = !openedName;
    ui.selectedName.textContent = openedName || t('importedWorkbook');
    document.title = ui.selectedName.textContent;
    renderReport(actualReport);
    ui.home.hidden = true;
    ui.loading.hidden = true;
    ui.viewer.hidden = false;
    ui.footer.hidden = false;
    setStatus(message('workbookStatus'));
    if (!reactRoot) reactRoot = createRoot(ui.grid);
    reactRoot.render(createElement(IronCalc, { key: workbookId, model, canEdit: true }));
    attachViewContextTracking();
    viewContextReporter.open();
  } catch (error) {
    if (activeLoadId !== workbookId) return;
    showPicker();
    showNotice(messageFor(error.code ?? error.message), 'error');
  }
}

function applyStaticCopy() {
  document.documentElement.lang = locale;
  for (const element of document.querySelectorAll('[data-i18n]')) element.textContent = t(element.dataset.i18n);
  for (const element of document.querySelectorAll('[data-i18n-aria-label]')) element.setAttribute('aria-label', t(element.dataset.i18nAriaLabel));
}

// The host locale decides the language: a locale that starts with "ko" reads Korean, anything else English. What is
// already on screen is drawn again, and the text the model was given about the screen is sent again in that language.
function applyLocale(hostLocale) {
  const next = readLocale(hostLocale);
  if (next === locale) return;
  locale = next;
  applyStaticCopy();
  showNotice(noticeEntry, noticeKind);
  setStatus(statusEntry, statusKind);
  $('loading-label').textContent = say(locale, loadingEntry);
  if (workspaceItems) drawWorkspaceFiles(workspaceItems);
  if (previousItems) drawPreviousWorkbooks(previousItems);
  if (shownReport) drawReport();
  if (selectedNameIsFallback) {
    ui.selectedName.textContent = t('importedWorkbook');
    document.title = ui.selectedName.textContent;
  }
  viewContextReporter.schedule();
}

function handleHostResult(notification) {
  const structured = notification?.structuredContent;
  const state = structured?.state;
  const previousState = latestState;
  if (state && typeof state === 'object') {
    latestState = state;
  }
  const result = structured?.result;
  const workbook = selectAutoOpenWorkbook({
    previousState,
    nextState: state,
    result,
    screenReady,
  });
  if (workbook) openWorkbook(workbook.workbookId, workbook.name, workbook.report);
}

async function start() {
  app.ontoolresult = handleHostResult;
  app.onhostcontextchanged = () => applyLocale(app.getHostContext()?.locale);
  await app.connect();
  // Say "no unsaved work" once, so the Host knows this window can be closed without a question.
  draftReporter.report(isDirty);
  applyLocale(app.getHostContext()?.locale);
  const response = await app.request({ method: 'tools/list', params: {} }, ListToolsResultSchema);
  actionToolName = response.tools.find((tool) => tool.inputSchema?.properties?.actionId)?.name ?? '';
  if (!actionToolName) throw new Error('ACTIONS_UNAVAILABLE');
  hostTools = new Set(response.tools.map((tool) => tool.name));
  ui.share.hidden = !['crewx_files_list', 'crewx_files_read', 'crewx_files_write', 'crewx_docs_share'].every((name) => hostTools.has(name));
  ui.pick.addEventListener('click', () => ui.file.click());
  ui.file.addEventListener('change', () => uploadFile(ui.file.files?.[0]));
  ui.drop.addEventListener('click', (event) => { if (!event.target.closest('button')) ui.file.click(); });
  ui.drop.addEventListener('keydown', (event) => {
    if (event.target === ui.drop && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); ui.file.click(); }
  });
  ui.drop.addEventListener('dragover', (event) => { event.preventDefault(); ui.drop.classList.add('dragover'); });
  ui.drop.addEventListener('dragleave', () => ui.drop.classList.remove('dragover'));
  ui.drop.addEventListener('drop', (event) => {
    event.preventDefault();
    ui.drop.classList.remove('dragover');
    uploadFile(event.dataTransfer?.files?.[0]);
  });
  bindSaveControls();
  bindShareControls();
  bindImportReportControls();
  await refreshLists();
  screenReady = true;
  if (latestState.status === 'ready' && latestState.workbookId) await openWorkbook(latestState.workbookId, latestState.workbookName, null);
  else showPicker();
}

start().catch((error) => {
  showNotice(messageFor(error.code ?? error.message), 'error');
  ui.home.hidden = false;
  ui.loading.hidden = true;
  ui.viewer.hidden = true;
});
