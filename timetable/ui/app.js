import { App } from '@modelcontextprotocol/ext-apps';
import { ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { readFile, share } from '@crewx/sdk/app-ui';
import {
  failureCode,
  isUncertainCode,
  responseFailed,
  resultText,
} from './response.js';
import {
  DAY_MINUTES,
  MIN_ENTRY_MINUTES,
  adjustRange,
  apiTimes,
  colorForTitleIn,
  dialPointer,
  durationText,
  formatEnd,
  gapAround,
  isOccupiedAt,
  modDay,
  parseClock,
  rangeFromEntry,
  renderDialMarkup,
  shortestDelta,
  snapMinute,
  validateRange,
} from './daily.js';
import {
  CHAR_VB,
  THEMES,
  applyTheme,
  bgOf,
  colorMapFor,
  faceIcon,
  mix,
  themeById,
  dialSvg,
} from './themes.js';
import {
  WEEK_DAY_MINUTES,
  WEEK_DAYS,
  WEEK_LABELS,
  WEEK_NAMES,
  formatWeekTime,
  moveWeekEntry,
  parseWeekTime,
  resizeWeekEntry,
  snapWeekMinute,
  weeklyCandidateIssue as weekCandidateIssue,
  weekDaysLabel,
  weekDurationLabel,
  weekRangeFromEntry,
  weekViewDays,
} from './weekly.js';
import { nowBubbleMarkup, timetableFromMarkdown, viewMarkup } from './view.js';

const app = new App({ name: 'Timetable', version: '1.0.0' }, {}, { autoResize: false });
const $ = (selector, root = document) => root.querySelector(selector);
const escapeHtml = (value) => String(value).replace(/[&<>"']/gu, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);

// Texts the screen compares against or repeats across states, kept as constants so the
// comparison and every assignment can never drift apart.
const LOADING_STATUS = 'Loading timetable…';
const LOAD_FAILED_STATUS = 'Load failed';
const WEEK_DRAFT_STATUS = 'Class draft · needs saving';
const PENDING_WEEK_NOTICE = 'Please save or cancel the current class draft first.';
const EDITING_STATUS = 'Editing · saves on Enter or when you leave the field';
const CONFIRMED_STATUS = 'Saved · just confirmed';
const CONFIRMED_NOTICE = 'Confirmed the changes in the timetable.';
const NAME_RULE_TEXT = 'The name can be up to 120 characters and cannot contain line breaks or the | character.';
const PENDING_DRAFT_TEXT = 'Please save or cancel the current draft first.';
const AUTOSAVE_NOTE = 'Saves automatically on Enter or when you leave the field.';
const WEEK_EDIT_NOTE = 'Saves when you tap a day chip, or press Enter or leave the field after typing.';
const SHARE_BUSY_TEXT = 'Another share window is open';
const SHARE_FAILED_TEXT = 'Could not share this timetable';
const VIEW_FAILED_TEXT = "This timetable can't be opened";
// The share sheet already tells the person how these ended, so the App adds no line for them.
const SHEET_ANSWERED = ['SHARE_CANCELLED', 'FILE_NOT_FOUND', 'TOO_LARGE', 'SHARE_NOT_LOGGED_IN', 'SHARE_LIMIT', 'SHARE_UNAVAILABLE'];

const emptyProjection = () => ({
  documents: [], selectedId: '', title: '', type: '',
  theme: '', version: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  entries: [],
});

let projection = emptyProjection();
let actionToolName = '';
let connected = false;
let transportConnected = false;
let busyAction = '';
let statusText = LOADING_STATUS;
let statusKind = 'loading';
let errorText = '';
let noticeText = '';
let creationOpen = false;
let creationType = '';
let creationTitle = '';
let creationAttempt = null;
let menuOpen = false;
let renaming = false;
let renameTitle = '';
let selectedEntryId = '';
let quickDraft = null;
let editDraft = null;
let pointerDrag = null;
let editorError = '';
let editRecovery = '';
let editFailedSignature = '';
let weekDraft = null;
let weekEditDraft = null;
let weekPointerDrag = null;
let weekEditorError = '';
let weekEditRecovery = '';
let weekEditFailedSignature = '';
let weekEditorRejected = false;
let weekShowWeekends = false;
let selectedWeekDay = 'mon';
let lastModelContext = '';
let themePickerOpen = false;
let themePreviewId = null;
let themeSaveInFlight = false;
let queuedThemeId = '';
let themeRollbackId = '';
let viewing = false;
let shareAvailable = false;
let sharing = false;

const THEME_PICKER_SAMPLE = [
  ['22:00', '07:00', 'Sleep'], ['07:00', '08:00', 'Breakfast'], ['09:00', '10:30', 'Homework'],
  ['10:30', '12:00', 'Reading'], ['12:00', '13:00', 'Lunch'], ['13:00', '15:30', 'Playground'],
  ['16:00', '17:00', 'Taekwondo'], ['18:00', '19:00', 'Dinner'], ['19:00', '20:30', 'Free time'],
  ['20:30', '21:30', 'Wash up'],
].map(([start, end, name], index) => {
  const toMinutes = (value) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
  return { id: `picker-${index}`, s: toMinutes(start), e: toMinutes(end), name };
});

function activeDocument() {
  return projection.documents.find((document) => document.id === projection.selectedId) ?? null;
}

function activeThemeId() {
  return themePreviewId ?? projection.theme ?? '';
}

function activeTheme() {
  return themeById(activeThemeId());
}

function documentThemeId(document) {
  return document.id === projection.selectedId ? activeThemeId() : document.theme ?? '';
}

function colorForEntry(title) {
  return colorForTitleIn(title, projection.entries, activeTheme());
}

function nowBubbleContent() {
  return nowBubbleMarkup(projection.entries, activeTheme());
}

function themeButtonMarkup() {
  return `<button class="theme-picker-button" id="theme-picker-button" type="button" aria-expanded="${themePickerOpen}" aria-controls="theme-picker" aria-label="Change theme, current theme ${escapeHtml(activeTheme().name)}">${faceIcon(activeTheme())}<span>Change theme</span><span class="theme-picker-caret" aria-hidden="true">▾</span></button>`;
}

function themePickerMarkup() {
  if (!themePickerOpen) return '';
  return `<div class="picker" id="theme-picker" role="dialog" aria-label="Choose a theme">
    <div class="picker-head"><strong>Which theme would you like?</strong><button type="button" class="picker-x" data-action="theme-picker-close" aria-label="Close">×</button></div>
    <div class="picker-grid">${THEMES.map((theme) => `<button type="button" class="pick" data-theme-id="${theme.id}" aria-pressed="${theme.id === activeThemeId()}" style="--pick-bg:${theme.c.bg};--pick-ink:${theme.c.ink};--pick-accent:${theme.c.accent};background-image:${bgOf(theme).replace(/"/gu, '&quot;')}"><svg viewBox="${theme.vb || CHAR_VB}" aria-hidden="true">${dialSvg(theme, THEME_PICKER_SAMPLE, { mini: true, uid: `picker-${theme.id}` })}</svg><span class="pick-name">${escapeHtml(theme.name)}</span></button>`).join('')}</div>
    <p class="picker-foot">Applies to this timetable only · Saved as soon as you tap</p>
  </div>`;
}

function readProjection(candidate) {
  if (!candidate || !Array.isArray(candidate.documents) || !Array.isArray(candidate.entries)) return null;
  if (typeof candidate.selectedId !== 'string' || typeof candidate.title !== 'string'
    || typeof candidate.type !== 'string' || typeof candidate.version !== 'string') return null;
  if (!['', 'daily', 'weekly'].includes(candidate.type)) return null;
  const entries = candidate.entries.filter((entry) => entry && typeof entry.id === 'string'
    && typeof entry.start === 'string' && typeof entry.end === 'string'
    && typeof entry.title === 'string');
  if (entries.length !== candidate.entries.length) return null;
  if (candidate.type === 'weekly' && entries.some((entry) => !Array.isArray(entry.days)
    || !entry.days.length || entry.days.some((day) => !WEEK_DAYS.includes(day))
    || new Set(entry.days).size !== entry.days.length
    || (entry.location !== undefined && typeof entry.location !== 'string'))) return null;
  return {
    documents: candidate.documents.filter((document) => document
      && typeof document.id === 'string' && typeof document.title === 'string'
      && (document.type === 'daily' || document.type === 'weekly'))
      .map((document) => ({ ...document, theme: typeof document.theme === 'string' ? document.theme : '' })),
    selectedId: candidate.selectedId,
    title: candidate.title,
    type: candidate.type,
    theme: typeof candidate.theme === 'string' ? candidate.theme : '',
    version: candidate.version,
    entries,
  };
}

function setProjection(candidate, source = 'result') {
  const next = readProjection(candidate);
  if (!next) return false;
  const previousId = projection.selectedId;
  projection = next;
  if (previousId !== next.selectedId) {
    selectedEntryId = '';
    if (editDraft?.documentId !== next.selectedId) editorError = '';
    menuOpen = false;
    renaming = false;
    quickDraft = null;
    weekDraft = null;
    weekEditDraft = null;
    editRecovery = '';
    weekEditRecovery = '';
    editFailedSignature = '';
    weekEditFailedSignature = '';
    weekPointerDrag = null;
    weekEditorError = '';
    weekEditorRejected = false;
    weekShowWeekends = false;
    selectedWeekDay = 'mon';
    themePickerOpen = false;
    themePreviewId = null;
    themeSaveInFlight = false;
    queuedThemeId = '';
    themeRollbackId = '';
  }
  if (selectedEntryId && !next.entries.some((entry) => entry.id === selectedEntryId)
    && editDraft?.id !== selectedEntryId) selectedEntryId = '';
  if (source === 'agent' && editDraft?.documentId === next.selectedId) {
    editorError = 'DOCUMENT_CHANGED';
    editRecovery = 'check';
  }
  if (source === 'agent' && weekEditDraft?.documentId === next.selectedId) {
    weekEditorError = 'DOCUMENT_CHANGED';
    weekEditRecovery = 'check';
    weekEditorRejected = true;
  }
  return true;
}

function currentStateFromResult(result) {
  const candidate = result?.structuredContent?.state
    ?? result?.structuredContent?.result?.state
    ?? result?.state;
  return readProjection(candidate);
}

function explainCode(code) {
  const messages = {
    DOCUMENT_CHANGED: 'The document was changed somewhere else. The latest content was loaded. Please check your draft.',
    DOCUMENT_NOT_FOUND: 'This timetable could not be found. Refresh to check the list.',
    ENTRY_NOT_FOUND: 'The selected item is no longer in the latest document. Please check the latest list.',
    OVERLAP: 'It overlaps another item, so it was not saved. Please adjust the time.',
    INVALID_TIME: 'Please check the time. A daily activity must be at least 10 minutes and cannot fill the whole day.',
    INVALID_TITLE: 'Please check the timetable name.',
    INVALID_ENTRY: 'The name can be up to 120 characters and cannot contain line breaks or the | character.',
    INVALID_TYPE: 'Please check the timetable type.',
    INVALID_THEME: 'Please check the theme.',
    INVALID_DAYS: 'Please check the days.',
    PARSE_ERROR: 'The timetable table could not be read. The original was left unchanged.',
    LEGACY_FORMAT: 'This document uses an older table format and cannot be edited. The original was left unchanged.',
    LOCK_TIMEOUT: 'Another save was still running, so this one could not be saved. Please refresh in a moment.',
    FILESYSTEM_ERROR: 'The file could not be read or saved. The original was left unchanged.',
    INPUT_INVALID: 'Please check the request.',
    DRAFT_PENDING: PENDING_DRAFT_TEXT,
  };
  return messages[code] ?? (code ? `Could not save (${code}). Your current draft is still here.` : 'The request could not be completed. Your draft is still here.');
}

function explainWeekCode(code) {
  const messages = {
    INVALID_TIME: 'Enter the start and end in 15-minute steps, and set the end after the start.',
    INVALID_DAYS: 'Select at least one day for the class.',
    INVALID_ENTRY: 'A class name is required, and the location can be up to 80 characters. Line breaks and the | character are not allowed.',
    OVERLAP: 'It overlaps another class on a selected day. Move the time or change the days.',
  };
  return messages[code] ?? explainCode(code);
}

function editorMessage(value) {
  if (!value) return '';
  return /^[A-Z][A-Z0-9_]*$/u.test(value) ? explainCode(value) : value;
}

function setFeedback({ status, kind = 'idle', error = '', notice = '' }) {
  if (status !== undefined) statusText = status;
  statusKind = kind;
  errorText = error;
  noticeText = notice;
  render();
}

function showPendingWeekDraft() {
  const message = PENDING_WEEK_NOTICE;
  statusText = WEEK_DRAFT_STATUS;
  statusKind = 'editing';
  noticeText = message;
  const status = $('#status');
  if (status) {
    status.textContent = statusText;
    status.dataset.kind = statusKind;
  }
  const notice = $('#notice');
  if (notice) {
    notice.textContent = message;
    notice.hidden = false;
  }
}

function clearPendingWeekNotice() {
  if (noticeText !== PENDING_WEEK_NOTICE) return;
  noticeText = '';
  const notice = $('#notice');
  if (notice) {
    notice.textContent = '';
    notice.hidden = true;
  }
}

function showWeekTimeIssue() {
  const message = explainWeekCode('INVALID_TIME');
  statusText = 'Please check the time';
  statusKind = 'failed';
  errorText = message;
  const status = $('#status');
  if (status) {
    status.textContent = statusText;
    status.dataset.kind = statusKind;
  }
  const error = $('#error');
  if (error) {
    error.textContent = message;
    error.hidden = false;
  }
  [$('#week-edit-start'), $('#week-edit-end')]
    .find((input) => input && parseWeekTime(input.value.trim(), input.id === 'week-edit-end') === null)?.focus();
}

function renderTabs() {
  const tabs = $('#tabs');
  if (!tabs) return;
  const selected = activeDocument();
  const content = projection.documents.map((document) => {
    const active = document.id === projection.selectedId;
    if (active && renaming) {
      return `<div class="tab-wrap active tab-renaming">
        <input class="tab-rename-input" id="rename-title" value="${escapeHtml(renameTitle)}" maxlength="120" aria-label="Timetable name">
        <button class="tab-rename-save" type="button" data-action="rename-save" aria-label="Save name">Save</button>
        <button class="tab-rename-cancel" type="button" data-action="rename-cancel" aria-label="Cancel rename">Cancel</button>
      </div>`;
    }
    return `<div class="tab-wrap${active ? ' active' : ''}">
      <button class="tab" type="button" data-document-id="${escapeHtml(document.id)}" aria-current="${active ? 'page' : 'false'}"><span class="tab-icon">${faceIcon(themeById(documentThemeId(document)))}</span><span class="tab-title">${escapeHtml(document.title)}</span></button>
      ${active ? `<div class="tab-actions">
        <button class="tab-menu-button" id="tab-menu-button" type="button" aria-label="${escapeHtml(document.title)} menu" aria-expanded="${menuOpen}">⋯</button>
        ${menuOpen ? `<div class="tab-menu" role="menu">
          <button type="button" role="menuitem" data-action="rename-open">Rename</button>
          <button class="danger" type="button" role="menuitem" data-action="delete-document">Delete timetable</button>
        </div>` : ''}
      </div>` : ''}
    </div>`;
  }).join('');
  const addButton = projection.documents.length
    ? '<button class="add-tab" id="add-document" type="button" aria-label="New timetable" title="New timetable">+ New</button>'
    : '';
  tabs.innerHTML = content + addButton;
  const renameInput = $('#rename-title');
  if (renameInput && document.activeElement !== renameInput) {
    renameInput.focus();
    renameInput.select();
  }
  const menu = $('.tab-menu', tabs);
  const menuButton = $('#tab-menu-button', tabs);
  if (menu && menuButton) {
    const buttonRect = menuButton.getBoundingClientRect();
    const tabsRect = tabs.getBoundingClientRect();
    const left = Math.max(8, Math.min(buttonRect.left - tabsRect.left, tabs.clientWidth - menu.offsetWidth - 8));
    menu.style.left = `${left}px`;
    menu.style.top = `${Math.max(32, buttonRect.bottom - tabsRect.top + 4)}px`;
  }
  if (selected && selected.id !== projection.selectedId) menuOpen = false;
}

function typeCard(type) {
  const daily = type === 'daily';
  const illustration = daily
    ? `<svg viewBox="0 0 180 84" aria-hidden="true"><circle cx="45" cy="42" r="29" fill="var(--soft)" stroke="var(--line)"/><path d="M45 42V14A28 28 0 0 1 69 56Z" fill="var(--accent)"/><path d="M45 42 69 56A28 28 0 0 1 31 66Z" fill="var(--soft)"/><circle cx="45" cy="42" r="7" fill="var(--solid)" stroke="var(--line)"/><path d="M91 22h57M91 42h43M91 62h50" stroke="var(--line)" stroke-width="5" stroke-linecap="round"/><circle cx="100" cy="22" r="4" fill="var(--accent)"/><circle cx="121" cy="42" r="4" fill="var(--accent)"/></svg>`
    : `<svg viewBox="0 0 180 84" aria-hidden="true"><rect x="18" y="12" width="144" height="60" rx="8" fill="var(--soft)" stroke="var(--line)"/><path d="M47 13v58M75 13v58M103 13v58M131 13v58M18 32h144M18 52h144" stroke="var(--line)"/><rect x="52" y="18" width="18" height="26" rx="4" fill="var(--accent)"/><rect x="80" y="37" width="18" height="28" rx="4" fill="var(--muted)"/><rect x="136" y="18" width="18" height="27" rx="4" fill="var(--accent)"/></svg>`;
  return `<button class="type-card" type="button" data-create-type="${type}" aria-pressed="${creationType === type}">
    ${illustration}<strong>${daily ? 'Daily timetable' : 'Weekly timetable'}</strong>
  </button>`;
}

function renderCreateFlow() {
  if (!creationType) {
    return `<div class="create-flow">
      <h2 class="create-heading">What kind of timetable would you like to make?</h2>
      <div class="type-cards">${typeCard('daily')}${typeCard('weekly')}</div>
      <button class="wizard-back" type="button" data-action="creation-cancel">Cancel</button>
    </div>`;
  }
  const typeName = creationType === 'daily' ? 'daily' : 'weekly';
  return `<div class="create-flow">
    <h2 class="create-heading">Create a ${typeName} timetable</h2>
    <div class="name-step">
      <label class="field" for="create-title">Timetable name
        <input id="create-title" maxlength="120" value="${escapeHtml(creationTitle)}" placeholder="e.g. Summer break plan" autocomplete="off">
      </label>
      <button class="primary" id="create-save" type="button" ${busyAction ? 'disabled' : ''}>Create</button>
      <button class="secondary name-cancel" type="button" data-action="creation-back">Cancel</button>
      <button class="wizard-back" type="button" data-action="creation-back">← Back to timetable types</button>
    </div>
  </div>`;
}

function editorMatchesProjection() {
  if (!editDraft || editDraft.documentId !== projection.selectedId) return true;
  const current = projection.entries.find((entry) => entry.id === editDraft.id);
  if (!current) return false;
  const original = editDraft.original;
  return current.start === original.start && current.end === original.end && current.title === original.title;
}

function rangeFromDraft() {
  if (!editDraft) return null;
  return { id: editDraft.id, start: editDraft.start, length: editDraft.length };
}

function rangeIssue(range, exceptId = '') {
  return validateRange(range, projection.entries, exceptId);
}

function quickRangeIssue() {
  return quickDraft ? rangeIssue(quickDraft, '') : '';
}

function renderQuickCard() {
  if (!quickDraft) return '';
  const times = apiTimes(quickDraft);
  const issue = quickRangeIssue();
  const message = issue ? explainCode(issue) : '';
  return `<div class="quick-card" id="quick-card" role="group" aria-label="New activity" style="left:${quickDraft.left ?? 8}px;top:${quickDraft.top ?? 8}px">
    <div class="quick-time">${times.start} – ${times.end} · ${durationText(quickDraft.length)}</div>
    <label class="visually-hidden" for="quick-title">Activity name</label>
    <input id="quick-title" maxlength="120" autocomplete="off" placeholder="Activity name" value=""${escapeHtml(quickDraft.title)}" aria-describedby="quick-note" ${busyAction ? 'disabled' : ''}>
    <p class="editor-note" id="quick-note" role="status">${escapeHtml(message)}</p>
    <div class="quick-actions">
      <button class="quick-cancel" type="button" data-action="quick-cancel">Cancel</button>
      <button class="quick-save" type="button" data-action="quick-save" ${busyAction || issue ? 'disabled' : ''}>Save</button>
    </div>
  </div>`;
}

function renderEntryList() {
  if (!projection.entries.length) {
    return '<li class="empty-list">No activities yet.<br>Tap an empty time on the circle<br>or use the button above to add one.</li>';
  }
  const sorted = [...projection.entries].sort((left, right) => {
    const l = rangeFromEntry(left)?.start ?? 0;
    const r = rangeFromEntry(right)?.start ?? 0;
    return l - r;
  });
  return sorted.map((entry) => {
    const range = rangeFromEntry(entry);
    const draftActive = editDraft?.id === entry.id && editDraft.documentId === projection.selectedId;
    const shownRange = draftActive ? rangeFromDraft() : range;
    const times = apiTimes(shownRange);
    const selected = selectedEntryId === entry.id;
    return `<li class="entry-row${selected ? ' selected' : ''}">
      <button class="entry-select entry-line" type="button" data-entry-id="${escapeHtml(entry.id)}" aria-expanded="${selected}">
        <span class="entry-dot" style="--dot:${colorForEntry(entry.title)}"></span>
        <span class="entry-time">${times.start} – ${times.end}</span>
        <strong class="entry-name">${escapeHtml(entry.title)}</strong>
      </button>
      ${selected ? renderEditor() : ''}${draftActive && !editorMatchesProjection() && !selected ? '<span class="entry-stale">Differs from the latest document</span>' : ''}
    </li>`;
  }).join('');
}

function renderEditor() {
  if (!editDraft || editDraft.documentId !== projection.selectedId || selectedEntryId !== editDraft.id) return '';
  const range = rangeFromDraft();
  const times = apiTimes(range);
  const timeIssue = rangeIssue(range, editDraft.id);
  const titleIssue = quickTitleIssue(editDraft.title);
  const issue = editorError || titleIssue || timeIssue;
  const stale = !editorMatchesProjection();
  const noteText = editorError ? editorMessage(editorError)
    : stale ? explainCode('DOCUMENT_CHANGED')
      : titleIssue || (timeIssue ? explainCode(timeIssue)
        : isEditDirty() ? durationText(range.length) : AUTOSAVE_NOTE);
  return `<div class="editor" id="entry-editor">
    <label class="field" for="edit-title">Name
      <input id="edit-title" maxlength="120" value="${escapeHtml(editDraft.title)}" autocomplete="off" ${busyAction ? 'disabled' : ''}>
    </label>
    <div class="time-pair">
      ${['start', 'end'].map((edge) => `<label class="field" for="edit-${edge}">${edge === 'start' ? 'Start' : 'End'}
        <span class="time-adjust">
          <button type="button" data-adjust-edge="${edge}" data-delta="-10" aria-label="Move ${edge === 'start' ? 'start' : 'end'} 10 minutes earlier" ${busyAction ? 'disabled' : ''}>−</button>
          <input id="edit-${edge}" inputmode="numeric" maxlength="5" value="${edge === 'start' ? times.start : times.end}" aria-label="${edge === 'start' ? 'Start' : 'End'} time" ${busyAction ? 'disabled' : ''}>
          <button type="button" data-adjust-edge="${edge}" data-delta="10" aria-label="Move ${edge === 'start' ? 'start' : 'end'} 10 minutes later" ${busyAction ? 'disabled' : ''}>+</button>
        </span>
      </label>`).join('')}
    </div>
    <p class="editor-note" id="editor-note" role="status">${escapeHtml(noteText)}</p>
    <div class="editor-actions">
      ${editRecovery === 'retry' ? '<button class="save-entry" type="button" data-action="entry-retry" ' + (busyAction ? 'disabled' : '') + '>Try again</button>' : ''}
      ${editRecovery === 'check' ? '<button class="save-entry" type="button" data-action="entry-check" ' + (busyAction ? 'disabled' : '') + '>Check whether it saved</button>' : ''}
      ${editRecovery === 'rebase' ? '<button class="save-entry" type="button" data-action="entry-rebase" ' + (busyAction ? 'disabled' : '') + '>Apply draft to latest activity</button>' : ''}
      <button class="cancel-edit" type="button" data-action="entry-cancel" ${busyAction ? 'disabled' : ''}>Cancel</button>
      <button class="delete-entry" type="button" data-action="entry-delete" ${busyAction ? 'disabled' : ''}>Delete</button>
    </div>
  </div>`;
}

function renderDailyPanel() {
  const theme = activeTheme();
  const dialPreview = quickDraft ?? (editDraft?.documentId === projection.selectedId && selectedEntryId === editDraft.id ? rangeFromDraft() : null);
  const previewIssue = quickDraft ? quickRangeIssue() : editDraft ? rangeIssue(rangeFromDraft(), editDraft.id) : '';
  return `<div class="calendar-pane">
    <div class="type-strip"><span>Daily timetable <small>· ${escapeHtml(theme.name)} theme</small></span>${themeButtonMarkup()}</div>
    ${themePickerMarkup()}
    <div class="calendar-layout">
      <section class="calendar-main" id="calendar-main" aria-label="Daily circular timetable">
        <div class="dial-wrap"><svg class="dial" id="dial" viewBox="${theme.vb || CHAR_VB}" role="group" aria-label="24-hour circular timetable. Tap or drag an empty spot to add an activity.">${renderDialMarkup(projection.entries, selectedEntryId, dialPreview, previewIssue, theme)}</svg><div class="now-bubble" id="now-bubble">${nowBubbleContent()}</div></div>
        ${renderQuickCard()}
      </section>
      <aside class="side" aria-label="Activity list and adjustments">
        <div class="side-head"><button class="add-entry" id="add-entry" type="button" ${busyAction ? 'disabled' : ''}>+ Add activity</button></div>
        <ul class="entry-list" id="entry-list">${renderEntryList()}</ul>
      </aside>
    </div>
  </div>`;
}

function weekCandidateFromEntry(entry) {
  const range = weekRangeFromEntry(entry);
  if (!range) return null;
  return {
    id: entry.id,
    days: [...entry.days],
    start: range.start,
    end: range.end,
    title: entry.title,
    location: entry.location ?? '',
  };
}

function visibleWeekDays() {
  const entries = [...projection.entries];
  if (weekDraft?.documentId === projection.selectedId) entries.push({ days: weekDraft.days });
  if (weekEditDraft?.documentId === projection.selectedId && !weekEditorRejected) entries.push({ days: weekEditDraft.days });
  return weekViewDays(entries, weekShowWeekends);
}

function weekHasWeekend(entries = projection.entries) {
  return entries.some((entry) => entry.days?.some((day) => day === 'sat' || day === 'sun'));
}

function weekEditorCandidate() {
  if (!weekEditDraft) return null;
  return {
    id: weekEditDraft.id,
    days: [...weekEditDraft.days],
    start: weekEditDraft.start,
    end: weekEditDraft.end,
    title: weekEditDraft.title,
    location: weekEditDraft.location,
  };
}

function weekDraftIssue(candidate, exceptId = '') {
  if (!candidate) return 'INVALID_TIME';
  return weekCandidateIssue({ ...candidate, title: candidate.title || 'Class' }, projection.entries, exceptId);
}

function weeklyEditorMatchesProjection() {
  if (!weekEditDraft || weekEditDraft.documentId !== projection.selectedId) return true;
  const current = projection.entries.find((entry) => entry.id === weekEditDraft.id);
  const original = weekEditDraft.original;
  return Boolean(current && current.start === original.start && current.end === original.end
    && current.title === original.title && (current.location ?? '') === (original.location ?? '')
    && Array.isArray(current.days) && current.days.length === original.days.length
    && current.days.every((day, index) => day === original.days[index]));
}

function weeklyEditorDirty() {
  if (!weekEditDraft) return false;
  if (weekEditorError) return true;
  const originalRange = weekRangeFromEntry(weekEditDraft.original);
  return !originalRange || weekEditDraft.start !== originalRange.start || weekEditDraft.end !== originalRange.end
    || weekEditDraft.title !== weekEditDraft.original.title
    || weekEditDraft.location !== (weekEditDraft.original.location ?? '')
    || weekEditDraft.days.length !== weekEditDraft.original.days.length
    || weekEditDraft.days.some((day, index) => day !== weekEditDraft.original.days[index]);
}

function weekRangeText(candidate) {
  return `${weekDaysLabel(candidate.days)} · ${formatWeekTime(candidate.start)}–${formatWeekTime(candidate.end, true)} · ${weekDurationLabel(candidate.start, candidate.end)}`;
}

function weekOccurrenceMarkup(entry, day, colorEntries = projection.entries) {
  const range = weekRangeFromEntry(entry);
  if (!range || !entry.days?.includes(day)) return '';
  const color = colorForTitleIn(entry.title, colorEntries, activeTheme());
  const tint = mix(color, activeTheme().c.face, .42);
  const selected = entry.id === selectedEntryId;
  const invalid = entry.id === weekEditDraft?.id && !weekEditorRejected && weekDraftIssue(weekEditorCandidate(), entry.id);
  const top = range.start / 60 * 56;
  const height = (range.end - range.start) / 60 * 56;
  const time = `${entry.start}–${entry.end}`;
  const selectedHandles = selected && selectedWeekDay === day && !busyAction;
  return `<div class="week-event${selected ? ' selected' : ''}${invalid ? ' invalid' : ''}" data-entry-day="${day}" style="top:${top}px;height:${height}px;--event-color:${color};--event-tint:${tint}">
    <button class="week-event-action" type="button" data-entry-id="${escapeHtml(entry.id)}" data-day="${day}" aria-pressed="${selected && selectedWeekDay === day}" aria-label="${escapeHtml(`${weekDaysLabel(entry.days)} ${entry.title}, ${time}${entry.location ? `, ${entry.location}` : ''}`)}">
      <strong>${escapeHtml(entry.title)}</strong><span>${escapeHtml(time)}</span>${entry.location ? `<span class="week-location">${escapeHtml(entry.location)}</span>` : ''}
    </button>
    ${selectedHandles ? `<button class="resize-handle top" type="button" data-week-edge="start" data-entry-id="${escapeHtml(entry.id)}" data-day="${day}" aria-label="${escapeHtml(`Adjust start time of ${entry.title}`)}"></button>
      <button class="resize-handle bottom" type="button" data-week-edge="end" data-entry-id="${escapeHtml(entry.id)}" data-day="${day}" aria-label="${escapeHtml(`Adjust end time of ${entry.title}`)}"></button>` : ''}
  </div>`;
}

function renderWeekGhost(day, candidate, issue, title = 'New class') {
  if (!candidate?.days?.includes(day)) return '';
  const top = candidate.start / 60 * 56;
  const height = (candidate.end - candidate.start) / 60 * 56;
  return `<div class="week-ghost${issue ? ' invalid' : ''}" data-week-ghost="${day}" style="top:${top}px;height:${height}px"><strong>${escapeHtml(title || 'New class')}</strong><span>${formatWeekTime(candidate.start)}–${formatWeekTime(candidate.end, true)}</span></div>`;
}

function renderWeekEditor() {
  if (weekDraft && weekDraft.documentId === projection.selectedId) {
    const issue = weekDraftIssue(weekDraft);
    const message = issue ? explainWeekCode(issue) : weekRangeText(weekDraft);
    return `<section class="week-composer" aria-label="New class">
      <div class="editor-title">New class</div>
      <p class="week-draft-time">${escapeHtml(weekRangeText(weekDraft))}</p>
      <label class="field visually-hidden" for="week-title">Class name</label>
      <input id="week-title" maxlength="120" autocomplete="off" placeholder="Class name" value=""${escapeHtml(weekDraft.title)}" aria-describedby="week-edit-note" ${busyAction ? 'disabled' : ''}>
      <p class="editor-note" id="week-edit-note" role="status" aria-live="polite">${escapeHtml(message)}</p>
      <div class="editor-actions">
        <button class="save-entry" type="button" data-action="week-save-new" ${busyAction || issue || !weekDraft.title.trim() ? 'disabled' : ''}>Save</button>
        <button class="cancel-edit" type="button" data-action="week-cancel">Cancel</button>
      </div>
    </section>`;
  }
  if (!weekEditDraft || weekEditDraft.documentId !== projection.selectedId || selectedEntryId !== weekEditDraft.id) return '';
  const candidate = weekEditorCandidate();
  const stale = !weeklyEditorMatchesProjection();
  const issue = weekEditorError || (stale ? 'DOCUMENT_CHANGED' : weekDraftIssue(candidate, weekEditDraft.id));
  const note = issue ? (weekEditorError ? explainWeekCode(weekEditorError) : explainWeekCode(issue))
    : weeklyEditorDirty() ? weekRangeText(candidate) : WEEK_EDIT_NOTE;
  return `<section class="week-editor" aria-label="Edit class">
    <div class="editor-title">Edit class</div>
    <label class="field" for="week-edit-title">Class name
      <input id="week-edit-title" maxlength="120" autocomplete="off" value="${escapeHtml(candidate.title)}" aria-describedby="week-edit-note" ${busyAction ? 'disabled' : ''}>
    </label>
    <fieldset class="day-editor week-day-editor">
      <legend class="day-label">Days</legend>
      <div class="day-options">
        ${WEEK_DAYS.map((day, index) => `<button class="week-day-option${candidate.days.includes(day) ? ' active' : ''}" type="button" data-week-day="${day}" aria-pressed="${candidate.days.includes(day)}" aria-label="${WEEK_NAMES[index]}, ${candidate.days.includes(day) ? 'selected' : 'not selected'}" ${busyAction ? 'disabled' : ''}>${WEEK_LABELS[index]}</button>`).join('')}
      </div>
    </fieldset>
    <div class="time-pair">
      <label class="field" for="week-edit-start">Start
        <input id="week-edit-start" inputmode="numeric" maxlength="5" value="${formatWeekTime(candidate.start)}" aria-describedby="week-edit-note" ${busyAction ? 'disabled' : ''}>
      </label>
      <label class="field" for="week-edit-end">End
        <input id="week-edit-end" inputmode="numeric" maxlength="5" value="${formatWeekTime(candidate.end, true)}" aria-describedby="week-edit-note" ${busyAction ? 'disabled' : ''}>
      </label>
    </div>
    <label class="field" for="week-edit-location">Location <span class="optional-label">optional</span>
      <input id="week-edit-location" maxlength="80" autocomplete="off" value="${escapeHtml(candidate.location)}" aria-describedby="week-edit-note" ${busyAction ? 'disabled' : ''}>
    </label>
    <p class="editor-note${issue ? ' week-note-error' : ''}" id="week-edit-note" role="status" aria-live="polite">${escapeHtml(note)}</p>
    <div class="editor-actions">
      ${weekEditRecovery === 'retry' ? '<button class="save-entry" type="button" data-action="week-retry-edit" ' + (busyAction ? 'disabled' : '') + '>Try again</button>' : ''}
      ${weekEditRecovery === 'check' ? '<button class="save-entry" type="button" data-action="week-check-edit" ' + (busyAction ? 'disabled' : '') + '>Check whether it saved</button>' : ''}
      ${weekEditRecovery === 'rebase' ? '<button class="save-entry" type="button" data-action="week-rebase-edit" ' + (busyAction ? 'disabled' : '') + '>Apply draft to latest class</button>' : ''}
      <button class="cancel-edit" type="button" data-action="week-cancel">Cancel</button>
      <button class="delete-entry" type="button" data-action="week-delete" ${busyAction ? 'disabled' : ''}>Delete</button>
    </div>
  </section>`;
}

function renderWeekEntryList() {
  if (!projection.entries.length) return '<li class="empty-list">No classes yet.<br>Tap an empty spot on the timetable<br>or choose + Add class.</li>';
  const sorted = [...projection.entries].sort((left, right) => {
    const leftDay = Math.min(...(left.days ?? []).map((day) => WEEK_DAYS.indexOf(day)));
    const rightDay = Math.min(...(right.days ?? []).map((day) => WEEK_DAYS.indexOf(day)));
    return leftDay - rightDay || (parseWeekTime(left.start) ?? 0) - (parseWeekTime(right.start) ?? 0);
  });
  return sorted.map((entry) => `<li class="entry-row${selectedEntryId === entry.id ? ' selected' : ''}">
    <button class="entry-select week-entry-select" type="button" data-week-entry-id="${escapeHtml(entry.id)}" aria-expanded="${selectedEntryId === entry.id}">
      <span class="swatch" style="background:${colorForEntry(entry.title)}"></span>
      <span class="entry-summary"><strong>${escapeHtml(entry.title)}</strong><span>${escapeHtml(weekDaysLabel(entry.days ?? []))} · ${escapeHtml(entry.start)}–${escapeHtml(entry.end)}</span>${entry.location ? `<span>${escapeHtml(entry.location)}</span>` : ''}</span>
    </button>
  </li>`).join('');
}

function renderWeeklyPanel() {
  const panel = $('#panel');
  const theme = activeTheme();
  const days = visibleWeekDays();
  const draftCandidate = weekDraft?.documentId === projection.selectedId ? weekDraft : null;
  const draftIssue = draftCandidate ? weekDraftIssue(draftCandidate) : '';
  const editedCandidate = weekEditDraft?.documentId === projection.selectedId && !weekEditorRejected
    ? weekEditorCandidate() : null;
  const displayedEntries = projection.entries.map((entry) => entry.id === editedCandidate?.id
    ? { ...entry, days: editedCandidate.days, start: formatWeekTime(editedCandidate.start), end: formatWeekTime(editedCandidate.end, true), title: editedCandidate.title, location: editedCandidate.location }
    : entry);
  const hasWeekend = weekHasWeekend([...projection.entries, ...(draftCandidate ? [draftCandidate] : []), ...(editedCandidate ? [editedCandidate] : [])]);
  const timeLabels = Array.from({ length: 24 }, (_, hour) => `<span style="top:${hour * 56}px">${String(hour).padStart(2, '0')}:00</span>`).join('');
  const columns = days.map((day) => {
    const index = WEEK_DAYS.indexOf(day);
    const entries = displayedEntries.filter((entry) => entry.days?.includes(day))
      .sort((left, right) => (parseWeekTime(left.start) ?? 0) - (parseWeekTime(right.start) ?? 0));
    const activeGhost = draftCandidate && !weekEditDraft ? renderWeekGhost(day, draftCandidate, draftIssue, draftCandidate.title) : '';
    return `<div class="day-column" data-day="${day}" aria-label="${WEEK_NAMES[index]}">
      <button class="week-add-zone" type="button" data-week-add-zone="${day}" aria-label="Add a class at an empty time on ${WEEK_NAMES[index]}"></button>
      ${entries.map((entry) => weekOccurrenceMarkup(entry, day, displayedEntries)).join('')}
      ${activeGhost}
    </div>`;
  }).join('');
  const weekEditor = renderWeekEditor();
  const toolbarNote = draftCandidate ? (draftIssue ? explainWeekCode(draftIssue) : 'Enter a name to save the new class.')
    : weekPointerDrag?.issue ? explainWeekCode(weekPointerDrag.issue) : 'Tap an empty cell to add a 1-hour class, or drag to choose the length.';
  panel.innerHTML = `<div class="calendar-pane weekly-pane" aria-label="Weekly timetable">
    <div class="type-strip"><span>Weekly timetable <small>· ${escapeHtml(theme.name)} theme</small></span>${themeButtonMarkup()}</div>
    ${themePickerMarkup()}
    <div class="calendar-layout">
      <section class="calendar-main weekly-main" aria-label="Weekly timetable grid and controls">
        <div class="week-tools">
          <button class="week-add-button" id="week-add-course" type="button" ${busyAction ? 'disabled' : ''}>+ Add class</button>
          ${hasWeekend ? '<span class="weekend-hint">Showing weekend classes</span>' : `<button class="weekend-toggle" id="weekend-toggle" type="button" aria-pressed="${weekShowWeekends}">${weekShowWeekends ? '− Hide weekend' : '+ Show Sat–Sun'}</button>`}
        </div>
        <div class="week-scroll" id="week-scroll" role="region" tabindex="0" aria-label="Weekly timetable; scroll left, right, up, or down">
          <div class="week-board" style="--day-count:${days.length}">
            <div class="week-head" style="--day-count:${days.length}"><div class="week-head-time" aria-hidden="true">${faceIcon(theme)}</div>${days.map((day, index) => `<div class="week-head-day${index > 4 ? ' weekend' : ''}">${WEEK_LABELS[index]}</div>`).join('')}</div>
            <div class="week-grid-row">
              <div class="time-rail" aria-hidden="true">${timeLabels}</div>
              <div class="week-grid" id="week-grid" style="--day-count:${days.length}" aria-label="Class timetable from ${WEEK_NAMES[0]} to ${WEEK_NAMES[days.length - 1]}">${columns}</div>
            </div>
          </div>
        </div>
        <p class="week-live-note${draftIssue ? ' error' : ''}" id="week-live-note" role="status" aria-live="polite">${escapeHtml(toolbarNote)}</p>
      </section>
      <aside class="side weekly-side" aria-label="Class list and adjustments">
        <div class="side-head"><strong>Classes</strong></div>
        <ul class="entry-list week-entry-list" id="week-entry-list">${renderWeekEntryList()}</ul>
        ${weekEditor}
      </aside>
    </div>
  </div>`;
}

function renderPanel() {
  const panel = $('#panel');
  if (!panel) return;
  if (!connected && statusKind === 'connection-error') {
    panel.innerHTML = '<div class="empty"><button class="primary" type="button" data-action="connect-retry">Reconnect</button></div>';
    return;
  }
  if (!connected) {
    panel.innerHTML = '<div class="empty loading-empty" role="status">Loading timetable…</div>';
    return;
  }
  if (creationOpen) {
    panel.innerHTML = renderCreateFlow();
    const input = $('#create-title');
    if (input && document.activeElement !== input) input.focus();
    return;
  }
  if (!projection.documents.length && statusText === LOAD_FAILED_STATUS) {
    panel.innerHTML = `<div class="empty load-failure"><p>${escapeHtml(errorText || 'Could not load the timetable.')}</p><button class="secondary" type="button" data-action="load-retry">Reload</button></div>`;
    return;
  }
  if (!projection.documents.length) {
    panel.innerHTML = '<div class="empty"><button class="primary" id="begin-create" type="button">+ New timetable</button></div>';
    return;
  }
  const selected = activeDocument();
  if (!selected) {
    panel.innerHTML = '<div class="empty"><p>Could not load the timetable. Please refresh.</p></div>';
    return;
  }
  if (selected.type === 'weekly') {
    renderWeeklyPanel();
    return;
  }
  panel.innerHTML = renderDailyPanel();
}

function render() {
  applyTheme($('#app-root'), activeTheme());
  renderTabs();
  renderPanel();
  const status = $('#status');
  if (status) {
    status.textContent = statusText;
    status.dataset.kind = statusKind;
  }
  const error = $('#error');
  if (error) {
    error.textContent = errorText;
    error.hidden = !errorText;
  }
  const notice = $('#notice');
  if (notice) {
    notice.textContent = noticeText;
    notice.hidden = !noticeText;
  }
  const refresh = $('#refresh');
  if (refresh) refresh.hidden = false;
  const shareButton = $('#share-timetable');
  if (shareButton) {
    shareButton.hidden = !shareAvailable || !activeDocument();
    shareButton.disabled = sharing;
  }
  updateModelContext();
}

function contextText() {
  const current = activeDocument();
  if (!current) {
    if (!projection.documents.length) return 'Timetable screen: empty. No timetable has been created yet.';
    return `Timetable screen: waiting for a document to be selected. ${projection.documents.length} ${projection.documents.length === 1 ? 'document is' : 'documents are'} available.`;
  }
  const kind = current.type === 'daily' ? 'Daily timetable' : 'Weekly timetable';
  const entries = projection.entries.map((entry) => {
    const days = entry.days?.length ? ` ${entry.days.join(',')}` : '';
    const place = entry.location ? ` @ ${entry.location}` : '';
    return `- ${entry.title}: ${days} ${entry.start}–${entry.end}${place}`.trim();
  });
  return [`Current timetable: ${current.title}`, `Type: ${kind}`, `Theme: ${activeTheme().name}`, `Entries: ${projection.entries.length}`, ...entries].join('\n');
}

function updateModelContext() {
  if (!connected || !app.getHostCapabilities()?.updateModelContext) return;
  const value = contextText();
  if (value === lastModelContext) return;
  lastModelContext = value;
  app.updateModelContext({ content: [{ type: 'text', text: value }] }).catch(() => {});
}

let ownActionDepth = 0;

function handleToolResult(result) {
  if (viewing) return;
  const next = currentStateFromResult(result);
  if (next && setProjection(next, ownActionDepth ? 'person' : 'agent')) {
    if (!ownActionDepth) {
      statusText = 'Latest timetable applied';
      statusKind = 'saved';
      noticeText = 'The changes were applied to the screen.';
    }
    render();
  }
}

async function refreshAfterUncertain() {
  if (!actionToolName) return false;
  try {
    const result = await app.callServerTool({
      name: actionToolName,
      arguments: { actionId: 'load', input: {} },
    });
    const next = currentStateFromResult(result);
    if (result.isError || !next) return false;
    setProjection(next, 'person');
    return true;
  } catch {
    return false;
  }
}

async function runAction(actionId, input, options = {}) {
  if (!actionToolName) {
    errorText = 'Not connected to the timetable actions. Please reconnect in a moment.';
    statusText = 'Not connected';
    statusKind = 'failed';
    render();
    return { ok: false, code: 'NO_ACTION_TOOL' };
  }
  if (busyAction && !options.allowBusy) return { ok: false, code: 'ACTION_IN_FLIGHT' };
  busyAction = actionId;
  statusText = actionId === 'load' ? LOADING_STATUS : 'Saving…';
  statusKind = actionId === 'load' ? 'loading' : 'saving';
  errorText = '';
  noticeText = '';
  render();
  ownActionDepth += 1;
  let result;
  let thrown;
  try {
    result = await app.callServerTool({
      name: actionToolName,
      arguments: { actionId, input },
    });
    const next = currentStateFromResult(result);
    if (next) setProjection(next, 'person');
    if (responseFailed(result)) {
      const code = failureCode(result);
      const uncertain = isUncertainCode(code, null);
      let reloaded = false;
      if (uncertain && actionId !== 'load') reloaded = await refreshAfterUncertain();
      busyAction = '';
      if (uncertain && actionId !== 'load') {
        statusText = reloaded ? 'Checked whether it saved' : 'Could not check whether it saved';
        statusKind = reloaded ? 'needs-review' : 'unknown';
        errorText = reloaded
          ? explainCode(code)
          : 'The save result is uncertain and the refresh failed too. The same action was not sent again.';
      } else {
        statusText = actionId === 'load' ? LOAD_FAILED_STATUS : 'Save failed';
        statusKind = 'failed';
        errorText = explainCode(code || resultText(result));
      }
      render();
      return { ok: false, code, uncertain, reloaded, result };
    }
    if (!next) {
      busyAction = '';
      statusText = 'Could not read the response';
      statusKind = 'unknown';
      errorText = 'The timetable server response had no screen state. Refresh to check the actual file.';
      render();
      return { ok: false, code: 'STATE_MISSING', result };
    }
    busyAction = '';
    statusText = actionId === 'load' ? 'Timetable loaded' : 'Saved · just now';
    statusKind = 'saved';
    noticeText = actionId === 'load' ? '' : 'Changes saved.';
    errorText = '';
    render();
    return { ok: true, result };
  } catch (error) {
    thrown = error;
    const code = failureCode(null, thrown);
    const uncertain = isUncertainCode(code, thrown);
    let reloaded = false;
    if (uncertain && actionId !== 'load') reloaded = await refreshAfterUncertain();
    busyAction = '';
    if (uncertain && actionId !== 'load') {
      statusText = reloaded ? 'Checked whether it saved' : 'Could not check whether it saved';
      statusKind = reloaded ? 'needs-review' : 'unknown';
      errorText = reloaded
        ? explainCode(code || '-32001')
        : 'The response timed out, so it could not be confirmed whether it saved. The same action was not sent again.';
    } else {
      statusText = actionId === 'load' ? LOAD_FAILED_STATUS : 'Save failed';
      statusKind = 'failed';
      errorText = actionId === 'load'
        ? 'Could not load the timetable. The original file was not changed.'
        : explainCode(code);
    }
    render();
    return { ok: false, code, uncertain, reloaded, error };
  } finally {
    ownActionDepth = Math.max(0, ownActionDepth - 1);
  }
}

async function chooseActionTool() {
  const response = await app.request({ method: 'tools/list', params: {} }, ListToolsResultSchema);
  const tool = response.tools?.find((candidate) => candidate.inputSchema?.properties?.actionId);
  if (!tool?.name) throw new Error('Could not find the timetable action tool.');
  actionToolName = tool.name;
  shareAvailable = response.tools.some((candidate) => candidate.name === 'crewx_docs_share');
}

async function connectApp() {
  try {
    if (!transportConnected) {
      await app.connect();
      transportConnected = true;
      const dev = app.getHostContext()?.['dev.crewx'];
      if (dev?.mode === 'view') {
        await startView(dev);
        return;
      }
      app.setupSizeChangedNotifications();
    }
    statusText = 'Connecting to the timetable…';
    statusKind = 'loading';
    errorText = '';
    render();
    await chooseActionTool();
    connected = true;
    await runAction('load', {});
  } catch (error) {
    connected = false;
    statusText = 'Connection failed';
    statusKind = 'connection-error';
    errorText = error?.message || 'Could not connect to the timetable app.';
    render();
  }
}

async function startView(dev) {
  viewing = true;
  const ref = typeof dev.ref === 'string' && dev.ref.endsWith('.md') && dev.ref.length > 3 ? dev.ref : '';
  let markdown = null;
  if (ref) {
    try {
      markdown = (await readFile(app, { ref })).text;
    } catch (error) {
      console.warn('[timetable] view read failed', error?.code ?? 'failed');
    }
  }
  try {
    if (markdown === null) throw new Error('the host sent no timetable file');
    projection = { ...emptyProjection(), ...timetableFromMarkdown(markdown) };
    removeEditChrome();
    applyTheme($('#app-root'), activeTheme());
    $('#panel').innerHTML = viewMarkup(projection);
  } catch (error) {
    console.warn('[timetable] view failed', error?.code ?? 'failed');
    removeEditChrome();
    $('#panel').innerHTML = '';
    $('#error').textContent = VIEW_FAILED_TEXT;
    $('#error').hidden = false;
  }
}

function removeEditChrome() {
  document.querySelector('.topline')?.remove();
  $('#notice')?.remove();
}

async function shareTimetable() {
  const selected = activeDocument();
  if (!selected || sharing) return;
  sharing = true;
  errorText = '';
  render();
  try {
    await share(app, { ref: `${selected.id}.md` });
  } catch (error) {
    const code = error?.code;
    if (!SHEET_ANSWERED.includes(code)) {
      errorText = code === 'SHARE_BUSY' ? SHARE_BUSY_TEXT : SHARE_FAILED_TEXT;
    }
  } finally {
    sharing = false;
    render();
  }
}

function creationTitleValid() {
  const title = creationTitle.trim();
  if (!title) return 'Please enter a timetable name.';
  if (title.length > 120 || /[|\r\n]/u.test(title)) return NAME_RULE_TEXT;
  return '';
}

async function saveCreation() {
  const validation = creationTitleValid();
  if (validation) {
    errorText = validation;
    statusText = 'Please check the name';
    statusKind = 'failed';
    render();
    $('#create-title')?.focus();
    return;
  }
  if (!creationType) return;
  const attempt = {
    title: creationTitle.trim(),
    type: creationType,
    previousIds: new Set(projection.documents.map((document) => document.id)),
  };
  creationAttempt = attempt;
  const result = await runAction('create_timetable', { title: attempt.title, type: attempt.type });
  if (result.ok) {
    creationOpen = false;
    creationType = '';
    creationTitle = '';
    creationAttempt = null;
    selectedEntryId = '';
    render();
    return;
  }
  if (result.uncertain && result.reloaded) {
    const created = projection.documents.find((document) => !attempt.previousIds.has(document.id)
      && document.title === attempt.title && document.type === attempt.type);
    if (created) {
      await runAction('load', { documentId: created.id });
      creationOpen = false;
      creationType = '';
      creationTitle = '';
      creationAttempt = null;
      statusText = 'Saved · creation confirmed';
      statusKind = 'saved';
      errorText = '';
      noticeText = 'Confirmed that the new timetable is in the actual list.';
    } else {
      errorText = 'The create response was slow. A refresh did not find the new document. Check the list, then try again yourself.';
    }
    render();
  }
}

function openCreation() {
  if (weekDraft || weeklyEditorDirty()) {
    showPendingWeekDraft();
    return;
  }
  creationOpen = true;
  creationType = '';
  creationTitle = '';
  errorText = '';
  noticeText = '';
  menuOpen = false;
  render();
}

function cancelCreation() {
  creationOpen = false;
  creationType = '';
  creationTitle = '';
  creationAttempt = null;
  errorText = '';
  render();
}

async function selectDocument(id) {
  if (busyAction || id === projection.selectedId) return;
  if (weekDraft || weeklyEditorDirty()) {
    showPendingWeekDraft();
    return;
  }
  menuOpen = false;
  renaming = false;
  await runAction('load', { documentId: id });
}

function beginRename() {
  const document = activeDocument();
  if (!document) return;
  renameTitle = document.title;
  renaming = true;
  menuOpen = false;
  errorText = '';
  render();
}

async function saveRename() {
  const document = activeDocument();
  const title = renameTitle.trim();
  if (!document || !title) {
    errorText = 'Please enter a timetable name.';
    statusText = 'Please check the name';
    statusKind = 'failed';
    render();
    $('#rename-title')?.focus();
    return;
  }
  if (title.length > 120 || /[|\r\n]/u.test(title)) {
    errorText = NAME_RULE_TEXT;
    statusText = 'Please check the name';
    statusKind = 'failed';
    render();
    $('#rename-title')?.focus();
    return;
  }
  const result = await runAction('rename_timetable', {
    documentId: document.id,
    expectedVersion: projection.version,
    title,
  });
  if (result.ok) {
    renaming = false;
    renameTitle = '';
    render();
  }
}

async function deleteDocument() {
  const document = activeDocument();
  if (!document) return;
  menuOpen = false;
  render();
  await runAction('delete_timetable', {
    documentId: document.id,
    expectedVersion: projection.version,
  });
}

function beginEdit(entry) {
  const range = rangeFromEntry(entry);
  if (!range) return;
  selectedEntryId = entry.id;
  editDraft = {
    documentId: projection.selectedId,
    id: entry.id,
    original: { id: entry.id, start: entry.start, end: entry.end, title: entry.title },
    title: entry.title,
    start: range.start,
    length: range.length,
    baseVersion: projection.version,
  };
  editorError = '';
  editRecovery = '';
  editFailedSignature = '';
}

function isEditDirty() {
  if (!editDraft) return false;
  const originalRange = rangeFromEntry(editDraft.original);
  return editDraft.title !== editDraft.original.title || !originalRange
    || editDraft.start !== originalRange.start || editDraft.length !== originalRange.length;
}

function showEditIssue(codeOrText, { preserveInputs = false } = {}) {
  editorError = explainCode(codeOrText);
  editRecovery = codeOrText === 'DOCUMENT_CHANGED' ? 'check' : '';
  statusText = 'Please check the time';
  statusKind = 'failed';
  errorText = '';
  if (preserveInputs) {
    const note = $('#editor-note');
    if (note) note.textContent = editorError;
    updateDialOnly();
    setStatusInline(statusText, statusKind);
    return;
  }
  render();
}

function updateDialOnly() {
  const dial = $('#dial');
  if (!dial) return;
  const theme = activeTheme();
  dial.setAttribute('viewBox', theme.vb || CHAR_VB);
  const preview = quickDraft ?? (pointerDrag?.kind === 'new' ? pointerDrag.preview : null)
    ?? (editDraft?.documentId === projection.selectedId
      && selectedEntryId === editDraft.id ? rangeFromDraft() : null);
  const issue = quickDraft ? quickRangeIssue() : pointerDrag?.kind === 'new' ? rangeIssue(pointerDrag.preview, '')
    : editDraft ? rangeIssue(rangeFromDraft(), editDraft.id) : '';
  dial.innerHTML = renderDialMarkup(projection.entries, selectedEntryId, preview, issue, theme);
}

function updateEditorReadout() {
  const range = rangeFromDraft();
  if (!range) return;
  const times = apiTimes(range);
  const startInput = $('#edit-start');
  const endInput = $('#edit-end');
  if (startInput && document.activeElement !== startInput) startInput.value = times.start;
  if (endInput && document.activeElement !== endInput) endInput.value = times.end;
  const note = $('#editor-note');
  const timeIssue = rangeIssue(range, editDraft.id);
  const titleIssue = quickTitleIssue(editDraft.title);
  const issue = editorError || titleIssue || timeIssue;
  if (note) note.textContent = editorError ? editorMessage(editorError)
    : titleIssue || (timeIssue ? explainCode(timeIssue)
      : isEditDirty() ? durationText(range.length) : AUTOSAVE_NOTE);
}

function setQuickPosition() {
  if (!quickDraft) return;
  const main = $('#calendar-main');
  const quick = $('#quick-card');
  if (!main || !quick) return;
  const maxLeft = Math.max(8, main.clientWidth - quick.offsetWidth - 10);
  const maxTop = Math.max(8, main.clientHeight - quick.offsetHeight - 10);
  quickDraft.left = Math.max(8, Math.min(maxLeft, main.clientWidth - quick.offsetWidth - 12));
  quickDraft.top = Math.max(8, Math.min(maxTop, 12));
  quick.style.left = `${quickDraft.left}px`;
  quick.style.top = `${quickDraft.top}px`;
}

function openQuick(start, length) {
  quickDraft = {
    documentId: projection.selectedId,
    start: modDay(start),
    length,
    title: '',
    left: 10,
    top: 10,
  };
  selectedEntryId = '';
  editDraft = null;
  editorError = '';
  editRecovery = '';
  editFailedSignature = '';
  render();
  setQuickPosition();
  $('#quick-title')?.focus();
}

function cancelQuick() {
  quickDraft = null;
  render();
}

function quickTitleIssue(title) {
  const value = title.trim();
  if (!value) return 'Please enter an activity name.';
  if (value.length > 120 || /[|\r\n]/u.test(value)) return NAME_RULE_TEXT;
  return '';
}

async function saveQuick() {
  if (!quickDraft || quickDraft.documentId !== projection.selectedId) return;
  const titleIssue = quickTitleIssue(quickDraft.title);
  const rangeIssueCode = quickRangeIssue();
  if (titleIssue || rangeIssueCode) {
    const message = titleIssue || explainCode(rangeIssueCode);
    errorText = message;
    statusText = 'Please check the activity';
    statusKind = 'failed';
    render();
    $('#quick-title')?.focus();
    return;
  }
  const times = apiTimes(quickDraft);
  const result = await runAction('upsert_entry', {
    documentId: projection.selectedId,
    expectedVersion: projection.version,
    start: times.start,
    end: times.end,
    title: quickDraft.title.trim(),
  });
  if (result.ok) {
    const savedEntry = projection.entries.find((entry) => entry.title === quickDraft.title.trim()
      && entry.start === times.start && entry.end === times.end);
    selectedEntryId = savedEntry?.id ?? '';
    quickDraft = null;
    editorError = '';
    render();
  }
}

function candidateFromTimeInputs() {
  if (!editDraft) return null;
  const start = parseClock($('#edit-start')?.value.trim());
  const rawEnd = parseClock($('#edit-end')?.value.trim(), true);
  if (start === null || rawEnd === null) return { error: 'INVALID_TIME' };
  const end = rawEnd <= start ? rawEnd + DAY_MINUTES : rawEnd;
  return { ...rangeFromDraft(), start, length: end - start };
}

function syncEditTitle() {
  if (editDraft) editDraft.title = $('#edit-title')?.value ?? editDraft.title;
}

function syncDailyEditorInputs() {
  if (!editDraft) return false;
  const previous = rangeFromDraft();
  syncEditTitle();
  const candidate = candidateFromTimeInputs();
  if (!candidate || candidate.error) {
    showEditIssue('INVALID_TIME', { preserveInputs: true });
    return false;
  }
  if (candidate.start === previous.start && candidate.length === previous.length) return true;
  return applyEditRange(candidate, { rerender: false, preserveInputs: true });
}

function applyEditRange(candidate, { rerender = true, preserveInputs = false } = {}) {
  if (!editDraft || !candidate) return false;
  const issue = rangeIssue(candidate, editDraft.id);
  if (issue) {
    showEditIssue(issue, { preserveInputs });
    return false;
  }
  editDraft.start = modDay(candidate.start);
  editDraft.length = candidate.length;
  editorError = '';
  editRecovery = '';
  statusText = EDITING_STATUS;
  statusKind = 'editing';
  errorText = '';
  if (rerender) render();
  else {
    updateDialOnly();
    updateEditorReadout();
  }
  return true;
}

function dailyEditSignature(range, title) {
  if (!range) return '';
  const times = apiTimes(range);
  return JSON.stringify([title.trim(), times.start, times.end]);
}

async function saveEdit({ manualRetry = false } = {}) {
  if (!editDraft || editDraft.documentId !== projection.selectedId || busyAction) return;
  if (!syncDailyEditorInputs()) return;
  if (!editorMatchesProjection()) {
    showEditIssue('DOCUMENT_CHANGED');
    return;
  }
  const nameIssue = quickTitleIssue(editDraft.title);
  const candidate = rangeFromDraft();
  const timeIssue = rangeIssue(candidate, editDraft.id);
  if (nameIssue || timeIssue) {
    editorError = nameIssue || explainCode(timeIssue);
    statusText = 'Please check the activity';
    statusKind = 'failed';
    errorText = '';
    render();
    $('#edit-title')?.focus();
    return;
  }
  if (!isEditDirty()) return;
  const signature = dailyEditSignature(candidate, editDraft.title);
  if (!manualRetry && signature && signature === editFailedSignature) return;
  const times = apiTimes(candidate);
  const result = await runAction('upsert_entry', {
    documentId: projection.selectedId,
    expectedVersion: projection.version,
    id: editDraft.id,
    start: times.start,
    end: times.end,
    title: editDraft.title.trim(),
  });
  if (result.ok) {
    editFailedSignature = '';
    rebaseDailyEditDraft();
    render();
    return;
  }
  const code = result.code || (result.uncertain ? '-32001' : 'FILESYSTEM_ERROR');
  editFailedSignature = signature;
  if (result.uncertain && dailyEntryMatches(
    projection.entries.find((entry) => entry.id === editDraft.id), candidate, editDraft.title,
  )) {
    rebaseDailyEditDraft();
    statusText = CONFIRMED_STATUS;
    statusKind = 'saved';
    errorText = '';
    noticeText = CONFIRMED_NOTICE;
  } else {
    editorError = code;
    editRecovery = result.uncertain || code === 'DOCUMENT_CHANGED' || code === 'OVERLAP'
      ? 'check'
      : ['FILESYSTEM_ERROR', 'LOCK_TIMEOUT', 'EXECUTION_FAILED', 'REQUEST_FAILED'].includes(code) ? 'retry' : '';
  }
  render();
}

function dailyEntryMatches(entry, range, title) {
  if (!entry || !range) return false;
  const times = apiTimes(range);
  return entry.start === times.start && entry.end === times.end && entry.title === title.trim();
}

function dailyEntryMatchesOriginal(entry, original) {
  return Boolean(entry && original && entry.start === original.start
    && entry.end === original.end && entry.title === original.title);
}

function rebaseDailyEditDraft() {
  if (!editDraft) return false;
  const saved = projection.entries.find((entry) => entry.id === editDraft.id);
  const range = saved && rangeFromEntry(saved);
  if (!saved || !range) return false;
  editDraft.original = { id: saved.id, start: saved.start, end: saved.end, title: saved.title };
  editDraft.title = saved.title;
  editDraft.start = range.start;
  editDraft.length = range.length;
  editDraft.baseVersion = projection.version;
  selectedEntryId = saved.id;
  editorError = '';
  editRecovery = '';
  editFailedSignature = '';
  return true;
}

async function checkDailyEditOutcome() {
  if (!editDraft || busyAction) return;
  const id = editDraft.id;
  const candidate = rangeFromDraft();
  const title = editDraft.title;
  const original = { ...editDraft.original };
  const result = await runAction('load', {});
  if (!result.ok || !editDraft || editDraft.id !== id) return;
  const current = projection.entries.find((entry) => entry.id === id);
  if (dailyEntryMatches(current, candidate, title)) {
    rebaseDailyEditDraft();
    statusText = CONFIRMED_STATUS;
    statusKind = 'saved';
    errorText = '';
    noticeText = CONFIRMED_NOTICE;
  } else if (dailyEntryMatchesOriginal(current, original)) {
    editorError = '';
    editRecovery = 'retry';
    statusText = 'The change was not saved · you can try again';
    statusKind = 'failed';
    errorText = '';
  } else {
    editorError = current ? 'DOCUMENT_CHANGED' : 'ENTRY_NOT_FOUND';
    editRecovery = current ? 'rebase' : '';
    statusText = 'It differs from the latest content, so it was not saved';
    statusKind = 'failed';
    errorText = current
      ? 'Your draft was kept. To overwrite the latest content, choose “Apply draft to latest activity”.'
      : 'Your draft was kept. That activity was deleted from the latest timetable, so please select again.';
  }
  render();
}

async function applyDailyDraftToLatest() {
  if (!editDraft || busyAction) return;
  const current = projection.entries.find((entry) => entry.id === editDraft.id);
  if (!current) return;
  editDraft.original = { id: current.id, start: current.start, end: current.end, title: current.title };
  editDraft.baseVersion = projection.version;
  editorError = '';
  editRecovery = '';
  editFailedSignature = '';
  await saveEdit({ manualRetry: true });
}

async function deleteEntry() {
  if (!editDraft || editDraft.documentId !== projection.selectedId) return;
  syncEditTitle();
  if (!editorMatchesProjection()) {
    showEditIssue('DOCUMENT_CHANGED');
    return;
  }
  const result = await runAction('delete_entry', {
    documentId: projection.selectedId,
    expectedVersion: projection.version,
    entryId: editDraft.id,
  });
  if (result.ok) {
    selectedEntryId = '';
    editDraft = null;
    editorError = '';
    editRecovery = '';
    editFailedSignature = '';
    render();
  }
}

function cancelEdit() {
  editDraft = null;
  selectedEntryId = '';
  editorError = '';
  editRecovery = '';
  editFailedSignature = '';
  render();
}

function openWeekDraft(day, start, end) {
  if (busyAction || projection.type !== 'weekly') return;
  if (weekEditDraft && weeklyEditorDirty()) {
    showPendingWeekDraft();
    return;
  }
  if (weekDraft) {
    showPendingWeekDraft();
    return;
  }
  weekEditDraft = null;
  weekEditorError = '';
  weekEditRecovery = '';
  weekEditFailedSignature = '';
  weekEditorRejected = false;
  clearPendingWeekNotice();
  selectedEntryId = '';
  selectedWeekDay = day;
  const snappedStart = Math.max(0, Math.min(WEEK_DAY_MINUTES - 15, snapWeekMinute(start)));
  const snappedEnd = Math.max(snappedStart + 15, Math.min(WEEK_DAY_MINUTES, snapWeekMinute(end)));
  weekDraft = {
    documentId: projection.selectedId,
    days: [day],
    start: snappedStart,
    end: snappedEnd,
    title: '',
  };
  statusText = WEEK_DRAFT_STATUS;
  statusKind = 'editing';
  render();
  $('#week-title')?.focus();
}

function findNextWeekSlot() {
  const days = WEEK_DAYS.slice(0, 5);
  for (const day of days) {
    for (let start = 8 * 60; start <= 21 * 60; start += 15) {
      const candidate = { days: [day], start, end: start + 60, title: 'New class', location: '' };
      if (!weeklyCandidateIssue(candidate, projection.entries)) return candidate;
    }
  }
  return null;
}

function openWeekDraftAtNextSlot() {
  const slot = findNextWeekSlot();
  if (!slot) {
    errorText = 'There is no free 1-hour slot on weekdays. Drag a shorter free time on the grid instead.';
    statusText = 'No free time';
    statusKind = 'failed';
    render();
    return;
  }
  openWeekDraft(slot.days[0], slot.start, slot.end);
}

function beginWeekEdit(entry, day = entry.days?.[0] ?? 'mon') {
  if (!entry || !Array.isArray(entry.days)) return;
  if (weekDraft) {
    showPendingWeekDraft();
    return;
  }
  if (weekEditDraft && weeklyEditorDirty()) {
    showPendingWeekDraft();
    return;
  }
  const candidate = weekCandidateFromEntry(entry);
  if (!candidate) return;
  selectedEntryId = entry.id;
  selectedWeekDay = day;
  weekEditDraft = {
    documentId: projection.selectedId,
    id: entry.id,
    original: { ...entry, days: [...entry.days], location: entry.location ?? '' },
    days: [...candidate.days],
    start: candidate.start,
    end: candidate.end,
    title: candidate.title,
    location: candidate.location,
    baseVersion: projection.version,
  };
  weekEditorError = '';
  weekEditRecovery = '';
  weekEditFailedSignature = '';
  weekEditorRejected = false;
  clearPendingWeekNotice();
}

function updateWeekEditorReadout() {
  if (!weekEditDraft) return;
  const candidate = weekEditorCandidate();
  const stale = !weeklyEditorMatchesProjection();
  const startRaw = $('#week-edit-start')?.value.trim();
  const endRaw = $('#week-edit-end')?.value.trim();
  const rawTimeInvalid = (startRaw !== undefined && parseWeekTime(startRaw) === null)
    || (endRaw !== undefined && parseWeekTime(endRaw, true) === null);
  const issue = weekEditorError || (stale ? 'DOCUMENT_CHANGED' : rawTimeInvalid ? 'INVALID_TIME' : weekDraftIssue(candidate, weekEditDraft.id));
  const note = $('#week-edit-note');
  if (note) {
    note.textContent = issue ? explainWeekCode(issue)
      : weeklyEditorDirty() ? weekRangeText(candidate) : WEEK_EDIT_NOTE;
    note.classList.toggle('week-note-error', Boolean(issue));
  }
}

function syncWeeklyEditorInputs() {
  if (!weekEditDraft) return false;
  const title = $('#week-edit-title')?.value ?? weekEditDraft.title;
  const location = $('#week-edit-location')?.value ?? weekEditDraft.location;
  const start = parseWeekTime($('#week-edit-start')?.value.trim());
  const end = parseWeekTime($('#week-edit-end')?.value.trim(), true);
  if (start === null || end === null) {
    weekEditorError = 'INVALID_TIME';
    updateWeekEditorReadout();
    return false;
  }
  const changed = title !== weekEditDraft.title || location !== weekEditDraft.location
    || start !== weekEditDraft.start || end !== weekEditDraft.end;
  weekEditDraft.title = title;
  weekEditDraft.location = location;
  weekEditDraft.start = start;
  weekEditDraft.end = end;
  if (changed) {
    weekEditorError = '';
    weekEditRecovery = '';
    weekEditorRejected = false;
  }
  return true;
}

function updateWeekDraftReadout() {
  if (!weekDraft) return;
  const issue = weekDraftIssue(weekDraft);
  const note = $('#week-edit-note');
  if (note) {
    note.textContent = issue ? explainWeekCode(issue) : weekRangeText(weekDraft);
    note.classList.toggle('week-note-error', Boolean(issue));
  }
  const saveButton = $('[data-action="week-save-new"]');
  if (saveButton) saveButton.disabled = Boolean(busyAction || issue || !weekDraft.title.trim());
  if (weekDraft.title.trim() && !issue) setStatusInline(WEEK_DRAFT_STATUS, 'editing');
}

function setWeekEditorCandidate(candidate, { renderBoard = true } = {}) {
  if (!weekEditDraft || !candidate) return false;
  weekEditDraft.days = [...candidate.days];
  weekEditDraft.start = candidate.start;
  weekEditDraft.end = candidate.end;
  weekEditDraft.title = candidate.title;
  weekEditDraft.location = candidate.location;
  weekEditorError = '';
  weekEditRecovery = '';
  weekEditorRejected = false;
  statusText = EDITING_STATUS;
  statusKind = 'editing';
  errorText = '';
  if (renderBoard) render();
  else updateWeekEditorReadout();
  return true;
}

function weeklyWriteInput(candidate, id = undefined) {
  return {
    documentId: projection.selectedId,
    expectedVersion: projection.version,
    ...(id ? { id } : {}),
    days: [...candidate.days],
    start: formatWeekTime(candidate.start),
    end: formatWeekTime(candidate.end, true),
    title: candidate.title.trim(),
    location: candidate.location.trim(),
  };
}

function weeklyEntryMatchesCandidate(entry, candidate) {
  if (!entry || !candidate) return false;
  const days = [...candidate.days].sort((left, right) => WEEK_DAYS.indexOf(left) - WEEK_DAYS.indexOf(right));
  return entry.start === formatWeekTime(candidate.start)
    && entry.end === formatWeekTime(candidate.end, true)
    && entry.title === candidate.title.trim()
    && (entry.location ?? '') === candidate.location.trim()
    && entry.days.length === days.length
    && entry.days.every((day, index) => day === days[index]);
}

function weeklyEntryMatchesOriginal(entry, original) {
  return Boolean(entry && original && entry.start === original.start && entry.end === original.end
    && entry.title === original.title && (entry.location ?? '') === (original.location ?? '')
    && entry.days.length === original.days.length
    && entry.days.every((day, index) => day === original.days[index]));
}

function weeklyEditSignature(candidate) {
  if (!candidate) return '';
  const days = [...candidate.days].sort((left, right) => WEEK_DAYS.indexOf(left) - WEEK_DAYS.indexOf(right));
  return JSON.stringify([
    candidate.title.trim(), candidate.location.trim(), days,
    formatWeekTime(candidate.start), formatWeekTime(candidate.end, true),
  ]);
}

function rebaseWeekEditDraft() {
  if (!weekEditDraft) return false;
  const saved = projection.entries.find((entry) => entry.id === weekEditDraft.id);
  const candidate = saved && weekCandidateFromEntry(saved);
  if (!saved || !candidate) return false;
  weekEditDraft.original = { ...saved, days: [...saved.days], location: saved.location ?? '' };
  weekEditDraft.days = [...candidate.days];
  weekEditDraft.start = candidate.start;
  weekEditDraft.end = candidate.end;
  weekEditDraft.title = candidate.title;
  weekEditDraft.location = candidate.location;
  weekEditDraft.baseVersion = projection.version;
  selectedEntryId = saved.id;
  if (!weekEditDraft.days.includes(selectedWeekDay)) selectedWeekDay = weekEditDraft.days[0];
  weekEditorError = '';
  weekEditRecovery = '';
  weekEditFailedSignature = '';
  weekEditorRejected = false;
  return true;
}

async function checkWeekEditOutcome() {
  if (!weekEditDraft || busyAction) return;
  const id = weekEditDraft.id;
  const candidate = weekEditorCandidate();
  const original = { ...weekEditDraft.original, days: [...weekEditDraft.original.days] };
  const result = await runAction('load', {});
  if (!result.ok || !weekEditDraft || weekEditDraft.id !== id) return;
  const current = projection.entries.find((entry) => entry.id === id);
  if (weeklyEntryMatchesCandidate(current, candidate)) {
    rebaseWeekEditDraft();
    statusText = CONFIRMED_STATUS;
    statusKind = 'saved';
    errorText = '';
    noticeText = CONFIRMED_NOTICE;
  } else if (weeklyEntryMatchesOriginal(current, original)) {
    weekEditorError = '';
    weekEditRecovery = 'retry';
    weekEditorRejected = false;
    statusText = 'The change was not saved · you can try again';
    statusKind = 'failed';
    errorText = '';
  } else {
    weekEditorError = current ? 'DOCUMENT_CHANGED' : 'ENTRY_NOT_FOUND';
    weekEditRecovery = current ? 'rebase' : '';
    weekEditorRejected = true;
    statusText = 'It differs from the latest content, so it was not saved';
    statusKind = 'failed';
    errorText = current
      ? 'Your draft was kept. To overwrite the latest content, choose “Apply draft to latest class”.'
      : 'Your draft was kept. That class was deleted from the latest timetable, so please select again.';
  }
  render();
}

async function applyWeekDraftToLatest() {
  if (!weekEditDraft || busyAction) return;
  const current = projection.entries.find((entry) => entry.id === weekEditDraft.id);
  if (!current) return;
  weekEditDraft.original = { ...current, days: [...current.days], location: current.location ?? '' };
  weekEditDraft.baseVersion = projection.version;
  weekEditorError = '';
  weekEditRecovery = '';
  weekEditFailedSignature = '';
  weekEditorRejected = false;
  await saveWeekEdit({ manualRetry: true });
}

async function saveWeekDraft() {
  if (!weekDraft || weekDraft.documentId !== projection.selectedId) return;
  const candidate = { ...weekDraft, title: weekDraft.title.trim(), location: '' };
  const issue = weeklyCandidateIssue(candidate, projection.entries);
  if (issue) {
    weekEditorError = issue;
    errorText = explainWeekCode(issue);
    statusText = 'Please check the class';
    statusKind = 'failed';
    render();
    $('#week-title')?.focus();
    return;
  }
  const result = await runAction('upsert_entry', weeklyWriteInput(candidate));
  if (result.ok) {
    const saved = projection.entries.find((entry) => entry.title === candidate.title
      && entry.start === formatWeekTime(candidate.start)
      && entry.end === formatWeekTime(candidate.end, true)
      && entry.days.length === candidate.days.length
      && entry.days.every((day, index) => day === candidate.days[index]));
    selectedEntryId = saved?.id ?? '';
    selectedWeekDay = candidate.days[0];
    weekDraft = null;
    weekEditorError = '';
    weekEditorRejected = false;
    render();
  } else {
    weekEditorError = result.code || (result.uncertain ? '-32001' : 'FILESYSTEM_ERROR');
    render();
    $('#week-title')?.focus();
  }
}

async function saveWeekEdit({ manualRetry = false } = {}) {
  if (!weekEditDraft || weekEditDraft.documentId !== projection.selectedId || busyAction) return;
  if (!syncWeeklyEditorInputs()) {
    showWeekTimeIssue();
    return;
  }
  if (!weeklyEditorMatchesProjection()) {
    weekEditorError = 'DOCUMENT_CHANGED';
    weekEditRecovery = 'check';
    weekEditorRejected = true;
    render();
    return;
  }
  const candidate = weekEditorCandidate();
  const issue = weeklyCandidateIssue(candidate, projection.entries, weekEditDraft.id);
  if (issue) {
    weekEditorError = issue;
    weekEditorRejected = false;
    errorText = explainWeekCode(issue);
    statusText = 'Please check the class';
    statusKind = 'failed';
    render();
    $('#week-edit-title')?.focus();
    return;
  }
  if (!weeklyEditorDirty()) return;
  const signature = weeklyEditSignature(candidate);
  if (!manualRetry && signature && signature === weekEditFailedSignature) return;
  const result = await runAction('upsert_entry', weeklyWriteInput(candidate, weekEditDraft.id));
  if (result.ok) {
    weekEditFailedSignature = '';
    rebaseWeekEditDraft();
    render();
    return;
  }
  const code = result.code || (result.uncertain ? '-32001' : 'FILESYSTEM_ERROR');
  weekEditFailedSignature = signature;
  if (result.uncertain && weeklyEntryMatchesCandidate(
    projection.entries.find((entry) => entry.id === weekEditDraft.id), candidate,
  )) {
    rebaseWeekEditDraft();
    statusText = CONFIRMED_STATUS;
    statusKind = 'saved';
    errorText = '';
    noticeText = CONFIRMED_NOTICE;
  } else {
    weekEditorError = code;
    weekEditRecovery = result.uncertain || code === 'DOCUMENT_CHANGED' || code === 'OVERLAP'
      ? 'check'
      : ['FILESYSTEM_ERROR', 'LOCK_TIMEOUT', 'EXECUTION_FAILED', 'REQUEST_FAILED'].includes(code) ? 'retry' : '';
    weekEditorRejected = true;
  }
  render();
}

async function deleteWeekEntry() {
  if (!weekEditDraft || weekEditDraft.documentId !== projection.selectedId) return;
  if (!weeklyEditorMatchesProjection()) {
    weekEditorError = 'DOCUMENT_CHANGED';
    weekEditorRejected = true;
    render();
    return;
  }
  const id = weekEditDraft.id;
  const result = await runAction('delete_entry', {
    documentId: projection.selectedId,
    expectedVersion: projection.version,
    entryId: id,
  });
  if (result.ok) {
    selectedEntryId = '';
    weekEditDraft = null;
    weekEditorError = '';
    weekEditRecovery = '';
    weekEditFailedSignature = '';
    weekEditorRejected = false;
    render();
  } else {
    weekEditorError = result.code || (result.uncertain ? '-32001' : 'FILESYSTEM_ERROR');
    weekEditorRejected = true;
    render();
  }
}

function cancelWeekDraft() {
  weekDraft = null;
  weekEditDraft = null;
  selectedEntryId = '';
  weekEditorError = '';
  weekEditRecovery = '';
  weekEditFailedSignature = '';
  weekEditorRejected = false;
  errorText = '';
  clearPendingWeekNotice();
  render();
}

async function adjustDraftEdge(edge, delta) {
  if (!editDraft || busyAction || !syncDailyEditorInputs()) return;
  const range = rangeFromDraft();
  const adjusted = adjustRange(range, edge, delta, projection.entries, editDraft.id);
  if (adjusted.start === range.start && adjusted.length === range.length) return;
  if (applyEditRange(adjusted)) await saveEdit();
}

function openAddAtNextGap() {
  if (!activeDocument() || projection.type !== 'daily') return;
  const now = new Date();
  let start = (now.getHours() + 1) * 60;
  let found = null;
  for (let index = 0; index < 48; index += 1) {
    const candidate = modDay(start + index * 30);
    if (isOccupiedAt(candidate, projection.entries)) continue;
    const gap = gapAround(candidate, projection.entries);
    if (gap.after >= MIN_ENTRY_MINUTES) {
      found = { start: candidate, length: Math.min(60, gap.after) };
      break;
    }
  }
  if (!found) {
    errorText = 'There is no free time. Adjust an existing activity first.';
    statusText = 'No free time to add';
    statusKind = 'failed';
    render();
    return;
  }
  openQuick(found.start, found.length);
}

function startPointerDrag(event) {
  if (event.button !== 0 || busyAction || projection.type !== 'daily') return;
  const svg = $('#dial');
  if (!svg) return;
  const pointer = dialPointer(svg, event);
  const handle = event.target.closest('.dial-handle');
  if (handle && editDraft && editDraft.id === selectedEntryId) {
    const edge = handle.dataset.edge;
    pointerDrag = {
      kind: 'edge', edge, base: rangeFromDraft(),
      baseMinute: edge === 'start' ? editDraft.start : modDay(editDraft.start + editDraft.length),
      moved: false,
    };
    svg.setPointerCapture(event.pointerId);
    event.preventDefault();
    return;
  }
  const sector = event.target.closest('.dial-sector');
  if (sector) {
    const entry = projection.entries.find((candidate) => candidate.id === sector.dataset.entryId);
    if (entry) {
      if (editDraft && editDraft.id !== entry.id && isEditDirty()) {
        editorError = PENDING_DRAFT_TEXT;
        render();
        return;
      }
      if (!editDraft || editDraft.id !== entry.id) beginEdit(entry);
      else selectedEntryId = entry.id;
      quickDraft = null;
      render();
      return;
    }
  }
  if (pointer.radius > 197 || pointer.radius < 42) return;
  const minute = snapMinute(pointer.minute);
  if (isOccupiedAt(minute, projection.entries)) {
    errorText = 'There is already an activity at that time. Please choose an empty spot.';
    statusText = 'Already occupied';
    statusKind = 'failed';
    render();
    return;
  }
  pointerDrag = {
    kind: 'new',
    start: minute,
    initialMinute: pointer.minute,
    gap: gapAround(minute, projection.entries),
    moved: false,
    preview: null,
  };
  svg.setPointerCapture(event.pointerId);
  event.preventDefault();
}

function movePointerDrag(event) {
  if (!pointerDrag) return;
  const pointer = dialPointer($('#dial'), event);
  if (pointerDrag.kind === 'edge') {
    const current = snapMinute(pointer.minute);
    const delta = shortestDelta(pointerDrag.baseMinute, current);
    const range = adjustRange(pointerDrag.base, pointerDrag.edge, delta, projection.entries, editDraft?.id);
    pointerDrag.moved = Math.abs(delta) >= MIN_ENTRY_MINUTES;
    if (editDraft) {
      editDraft.start = range.start;
      editDraft.length = range.length;
      editorError = rangeIssue(range, editDraft.id) ? explainCode(rangeIssue(range, editDraft.id)) : '';
      editRecovery = '';
    }
    updateDialOnly();
    updateEditorReadout();
    return;
  }
  const delta = shortestDelta(pointerDrag.start, snapMinute(pointer.minute));
  if (Math.abs(shortestDelta(pointerDrag.initialMinute, pointer.minute)) >= 8) pointerDrag.moved = true;
  if (!pointerDrag.moved) return;
  let start = pointerDrag.start;
  let length = Math.abs(delta);
  if (delta >= 0) length = Math.min(length, pointerDrag.gap.after);
  else {
    const extension = Math.min(length, pointerDrag.gap.before);
    start = modDay(pointerDrag.start - extension);
    length = extension;
  }
  pointerDrag.preview = { documentId: projection.selectedId, start, length, title: '' };
  updateDialOnly();
}

async function finishPointerDrag(event) {
  if (!pointerDrag) return;
  const finished = pointerDrag;
  pointerDrag = null;
  if (finished.kind === 'edge') {
    if (editDraft) {
      const issue = rangeIssue(rangeFromDraft(), editDraft.id);
      editorError = issue ? explainCode(issue) : '';
      statusText = issue ? 'Please check the time' : 'Editing · saving';
      statusKind = issue ? 'failed' : 'editing';
    }
    render();
    if (finished.moved && !rangeIssue(rangeFromDraft(), editDraft?.id)) await saveEdit();
    return;
  }
  if (finished.moved && finished.preview) {
    if (finished.preview.length < MIN_ENTRY_MINUTES) {
      errorText = explainCode('INVALID_TIME');
      statusText = 'Please check the time';
      statusKind = 'failed';
      render();
      return;
    }
    openQuick(finished.preview.start, finished.preview.length);
    return;
  }
  const rounded = Math.floor(finished.start / 30) * 30;
  const start = isOccupiedAt(rounded, projection.entries) ? finished.start : rounded;
  const gap = gapAround(start, projection.entries);
  const length = Math.min(60, gap.after);
  if (length < MIN_ENTRY_MINUTES) {
    errorText = explainCode('INVALID_TIME');
    statusText = 'This range is too short';
    statusKind = 'failed';
    render();
    return;
  }
  openQuick(start, length);
}

function cancelPointerDrag() {
  if (!pointerDrag) return;
  const cancelled = pointerDrag;
  pointerDrag = null;
  if (cancelled.kind === 'edge' && editDraft && cancelled.base) {
    editDraft.start = cancelled.base.start;
    editDraft.length = cancelled.base.length;
    editorError = '';
    editRecovery = '';
  }
  render();
}

function weekPositionFromEvent(event) {
  const grid = $('#week-grid');
  if (!grid) return null;
  const rect = grid.getBoundingClientRect();
  const days = visibleWeekDays();
  if (!rect.width || !rect.height || !days.length) return null;
  const columnWidth = rect.width / days.length;
  const columnIndex = Math.max(0, Math.min(days.length - 1, Math.floor((event.clientX - rect.left) / columnWidth)));
  const rawMinute = Math.max(0, Math.min(WEEK_DAY_MINUTES, (event.clientY - rect.top) / rect.height * WEEK_DAY_MINUTES));
  return { day: days[columnIndex], minute: snapWeekMinute(rawMinute), rawMinute };
}

function weekPointerCandidate(drag, position) {
  if (drag.kind === 'new') {
    if (!drag.moved) {
      const start = Math.max(0, Math.min(WEEK_DAY_MINUTES - 60, drag.start));
      return { days: [drag.day], start, end: start + 60, title: '', location: '' };
    }
    const endPoint = position?.minute ?? drag.start;
    const start = Math.min(drag.start, endPoint);
    let end = Math.max(drag.start, endPoint);
    if (end - start < 15) end = Math.min(WEEK_DAY_MINUTES, start + 15);
    return { days: [drag.day], start, end, title: '', location: '' };
  }
  if (drag.kind === 'resize') return resizeWeekEntry(drag.entry, drag.edge, position?.minute ?? drag.originMinute);
  if (drag.kind === 'move') {
    const target = position ?? { day: drag.day, minute: drag.originMinute };
    const range = weekRangeFromEntry(drag.entry);
    const start = snapWeekMinute(target.minute - drag.minuteOffset);
    return range ? (moveWeekEntry(drag.entry, drag.day, target.day, start)
      ?? { days: [], start, end: start + range.end - range.start, title: drag.entry.title, location: drag.entry.location ?? '' }) : null;
  }
  return null;
}

function updateWeekDragVisual(drag, candidate) {
  const grid = $('#week-grid');
  if (!grid || !candidate) return;
  grid.querySelectorAll('.week-ghost[data-drag-ghost="true"]').forEach((ghost) => ghost.remove());
  const issue = weekDraftIssue(candidate, drag.entry?.id ?? '');
  drag.preview = candidate;
  drag.issue = issue;
  const title = drag.entry?.title || 'New class';
  for (const day of candidate.days ?? []) {
    const column = grid.querySelector(`[data-day="${day}"]`);
    if (!column) continue;
    const ghost = document.createElement('div');
    ghost.className = `week-ghost${issue ? ' invalid' : ''}`;
    ghost.dataset.dragGhost = 'true';
    ghost.setAttribute('aria-hidden', 'true');
    ghost.style.top = `${candidate.start / 60 * 56}px`;
    ghost.style.height = `${(candidate.end - candidate.start) / 60 * 56}px`;
    ghost.innerHTML = `<strong>${escapeHtml(title)}</strong><span>${formatWeekTime(candidate.start)}–${formatWeekTime(candidate.end, true)}</span>`;
    column.append(ghost);
  }
  const note = $('#week-live-note');
  if (note) {
    note.textContent = issue ? explainWeekCode(issue) : drag.kind === 'new'
      ? `${weekDaysLabel(candidate.days)} · ${weekRangeText(candidate)}`
      : `Move preview · ${weekRangeText(candidate)}`;
    note.classList.toggle('error', Boolean(issue));
  }
}

function startWeekPointerDrag(event) {
  if (event.button !== 0 || busyAction || projection.type !== 'weekly') return;
  const grid = event.target.closest('#week-grid');
  const position = weekPositionFromEvent(event);
  if (!grid || !position) return;
  if (weekDraft || (weekEditDraft && weeklyEditorDirty())) {
    showPendingWeekDraft();
    return;
  }
  const handle = event.target.closest('[data-week-edge]');
  const eventButton = event.target.closest('.week-event-action');
  if (handle || eventButton) {
    const id = (handle ?? eventButton).dataset.entryId;
    const entry = projection.entries.find((candidate) => candidate.id === id);
    if (!entry) return;
    const range = weekRangeFromEntry(entry);
    if (!range) return;
    const sourceDay = (handle ?? eventButton).dataset.day;
    weekPointerDrag = handle
      ? { kind: 'resize', pointerId: event.pointerId, entry, day: sourceDay, edge: handle.dataset.weekEdge, originMinute: position.minute, moved: false }
      : { kind: 'move', pointerId: event.pointerId, entry, day: sourceDay, originMinute: position.minute, minuteOffset: position.minute - range.start, moved: false };
    selectedEntryId = entry.id;
    selectedWeekDay = sourceDay;
    grid.setPointerCapture(event.pointerId);
    event.preventDefault();
    return;
  }
  const addZone = event.target.closest('.week-add-zone');
  if (!addZone) return;
  const day = addZone.dataset.weekAddZone;
  const start = Math.min(WEEK_DAY_MINUTES - 60, position.minute);
  weekPointerDrag = {
    kind: 'new', pointerId: event.pointerId, day, start,
    originMinute: position.minute, originX: event.clientX, originY: event.clientY,
    moved: false,
  };
  grid.setPointerCapture(event.pointerId);
  event.preventDefault();
}

function moveWeekPointerDrag(event) {
  const drag = weekPointerDrag;
  if (!drag || drag.pointerId !== event.pointerId) return;
  const position = weekPositionFromEvent(event);
  if (!position) return;
  const candidate = weekPointerCandidate(drag, position);
  if (!candidate) return;
  if (drag.kind === 'new') {
    drag.moved = drag.moved || Math.hypot(event.clientX - drag.originX, event.clientY - drag.originY) >= 5;
  } else {
    drag.moved = drag.moved || candidate.start !== parseWeekTime(drag.entry.start)
      || candidate.end !== parseWeekTime(drag.entry.end, true)
      || candidate.days.length !== drag.entry.days.length
      || candidate.days.some((day, index) => day !== drag.entry.days[index]);
  }
  updateWeekDragVisual(drag, weekPointerCandidate(drag, position));
}

async function finishWeekPointerDrag(event) {
  const drag = weekPointerDrag;
  if (!drag || drag.pointerId !== event.pointerId) return;
  weekPointerDrag = null;
  const position = weekPositionFromEvent(event);
  const candidate = weekPointerCandidate(drag, position);
  if (drag.kind === 'new') {
    if (!drag.moved) {
      candidate.start = Math.min(WEEK_DAY_MINUTES - 60, drag.start);
      candidate.end = candidate.start + 60;
    }
    openWeekDraft(drag.day, candidate.start, candidate.end);
    return;
  }
  if (!drag.moved) {
    beginWeekEdit(drag.entry, drag.day);
    render();
    $('#week-edit-title')?.focus();
    return;
  }
  beginWeekEdit(drag.entry, drag.day);
  if (!weekEditDraft) return;
  setWeekEditorCandidate({ ...candidate, title: drag.entry.title, location: drag.entry.location ?? '' }, { renderBoard: false });
  selectedWeekDay = candidate.days?.includes(position?.day) ? position.day : candidate.days?.[0] ?? drag.day;
  render();
  const issue = weeklyCandidateIssue(weekEditorCandidate(), projection.entries, weekEditDraft.id);
  if (issue) {
    weekEditorError = issue;
    weekEditorRejected = false;
    render();
    return;
  }
  await saveWeekEdit();
}

function beginWeekKeyboardAction(entry, day, direction) {
  beginWeekEdit(entry, day);
  if (!weekEditDraft) return;
  const current = weekEditorCandidate();
  let candidate;
  if (direction === 'left' || direction === 'right') {
    const nextDay = WEEK_DAYS[Math.max(0, Math.min(WEEK_DAYS.length - 1, WEEK_DAYS.indexOf(day) + (direction === 'left' ? -1 : 1)))];
    candidate = moveWeekEntry(entry, day, nextDay, current.start);
  } else {
    const delta = direction === 'up' ? -15 : 15;
    const start = Math.max(0, Math.min(WEEK_DAY_MINUTES - (current.end - current.start), current.start + delta));
    candidate = { ...current, start, end: start + current.end - current.start };
  }
  if (!candidate) {
    weekEditorError = 'INVALID_DAYS';
    render();
    return;
  }
  setWeekEditorCandidate({ ...candidate, title: entry.title, location: entry.location ?? '' });
  if (!candidate.days.includes(selectedWeekDay)) selectedWeekDay = candidate.days[0] ?? day;
  const issue = weeklyCandidateIssue(weekEditorCandidate(), projection.entries, entry.id);
  if (issue) {
    weekEditorError = issue;
    weekEditorRejected = false;
    render();
    return;
  }
  saveWeekEdit();
}

function setStatusInline(text, kind) {
  statusText = text;
  statusKind = kind;
  const status = $('#status');
  if (status) {
    status.textContent = text;
    status.dataset.kind = kind;
  }
}

function closeThemePicker(restoreFocus = true) {
  if (!themePickerOpen) return;
  themePickerOpen = false;
  render();
  if (restoreFocus) $('#theme-picker-button')?.focus();
}

async function chooseTheme(themeId) {
  if (!THEMES.some((theme) => theme.id === themeId) || !projection.selectedId) return;
  if (busyAction && busyAction !== 'set_theme') return;
  if (!themeSaveInFlight) {
    if (projection.theme === themeId) {
      themePreviewId = null;
      render();
      return;
    }
    themeRollbackId = projection.theme;
    themeSaveInFlight = true;
  }
  themePreviewId = themeId;
  queuedThemeId = themeId;
  render();
  if (queuedThemeId && busyAction === 'set_theme' && themeSaveInFlight) return;

  while (queuedThemeId) {
    const nextThemeId = queuedThemeId;
    queuedThemeId = '';
    const result = await runAction('set_theme', {
      documentId: projection.selectedId,
      expectedVersion: projection.version,
      theme: nextThemeId,
    });
    if (!result.ok) {
      queuedThemeId = '';
      themePreviewId = themeRollbackId;
      themeSaveInFlight = false;
      render();
      return;
    }
    themeRollbackId = nextThemeId;
  }
  themeSaveInFlight = false;
  themePreviewId = null;
  themeRollbackId = '';
  render();
}

$('#refresh')?.addEventListener('click', async () => {
  if (busyAction) return;
  await runAction('load', {});
});

$('#share-timetable')?.addEventListener('click', shareTimetable);

$('#tabs')?.addEventListener('click', async (event) => {
  const documentButton = event.target.closest('[data-document-id]');
  if (documentButton) {
    await selectDocument(documentButton.dataset.documentId);
    return;
  }
  if (event.target.closest('#add-document')) {
    openCreation();
    return;
  }
  if (event.target.closest('#tab-menu-button')) {
    menuOpen = !menuOpen;
    renderTabs();
    return;
  }
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (action === 'rename-open') beginRename();
  if (action === 'rename-save') await saveRename();
  if (action === 'rename-cancel') {
    renaming = false;
    renameTitle = '';
    errorText = '';
    render();
  }
  if (action === 'delete-document') await deleteDocument();
});

$('#tabs')?.addEventListener('input', (event) => {
  if (event.target.id === 'rename-title') renameTitle = event.target.value;
});

$('#tabs')?.addEventListener('keydown', async (event) => {
  if (event.target.id !== 'rename-title') return;
  if (event.key === 'Enter') {
    event.preventDefault();
    await saveRename();
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    renaming = false;
    renameTitle = '';
    errorText = '';
    render();
  }
});

$('#panel')?.addEventListener('click', async (event) => {
  if (event.target.closest('[data-action="theme-picker-close"]')) {
    closeThemePicker();
    return;
  }
  if (event.target.closest('#theme-picker-button')) {
    themePickerOpen = !themePickerOpen;
    render();
    if (themePickerOpen) $('#theme-picker-button')?.focus();
    return;
  }
  const selectedTheme = event.target.closest('[data-theme-id]');
  if (selectedTheme) {
    await chooseTheme(selectedTheme.dataset.themeId);
    return;
  }
  if (busyAction) return;
  if (event.target.closest('.week-event-action, .week-add-zone, .resize-handle')) return;
  const typeButton = event.target.closest('[data-create-type]');
  if (typeButton) {
    creationType = typeButton.dataset.createType;
    errorText = '';
    render();
    return;
  }
  if (event.target.closest('#begin-create')) {
    openCreation();
    return;
  }
  if (event.target.closest('#create-save')) {
    await saveCreation();
    return;
  }
  if (event.target.closest('#add-entry')) {
    openAddAtNextGap();
    return;
  }
  if (event.target.closest('#week-add-course')) {
    openWeekDraftAtNextSlot();
    return;
  }
  if (event.target.closest('#weekend-toggle')) {
    weekShowWeekends = !weekShowWeekends;
    render();
    return;
  }
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (action === 'creation-cancel') cancelCreation();
  if (action === 'creation-back') {
    if (creationType) {
      creationType = '';
      creationTitle = '';
      errorText = '';
      render();
    } else cancelCreation();
  }
  if (action === 'connect-retry') await connectApp();
  if (action === 'load-retry') await runAction('load', {});
  if (action === 'quick-cancel') cancelQuick();
  if (action === 'quick-save') await saveQuick();
  if (action === 'entry-retry') {
    editorError = '';
    editRecovery = '';
    await saveEdit({ manualRetry: true });
  }
  if (action === 'entry-check') await checkDailyEditOutcome();
  if (action === 'entry-rebase') await applyDailyDraftToLatest();
  if (action === 'entry-cancel') cancelEdit();
  if (action === 'entry-delete') await deleteEntry();
  if (action === 'week-save-new') await saveWeekDraft();
  if (action === 'week-retry-edit') {
    weekEditorError = '';
    weekEditRecovery = '';
    weekEditorRejected = false;
    await saveWeekEdit({ manualRetry: true });
  }
  if (action === 'week-check-edit') await checkWeekEditOutcome();
  if (action === 'week-rebase-edit') await applyWeekDraftToLatest();
  if (action === 'week-cancel') cancelWeekDraft();
  if (action === 'week-delete') await deleteWeekEntry();
  const dayButton = event.target.closest('[data-week-day]');
  if (dayButton && weekEditDraft) {
    if (!syncWeeklyEditorInputs()) {
      showWeekTimeIssue();
      return;
    }
    const day = dayButton.dataset.weekDay;
    if (weekEditDraft.days.includes(day)) weekEditDraft.days = weekEditDraft.days.filter((current) => current !== day);
    else weekEditDraft.days = [...weekEditDraft.days, day].sort((left, right) => WEEK_DAYS.indexOf(left) - WEEK_DAYS.indexOf(right));
    if (!weekEditDraft.days.includes(selectedWeekDay)) selectedWeekDay = weekEditDraft.days[0] ?? day;
    weekEditorError = '';
    weekEditRecovery = '';
    weekEditorRejected = false;
    clearPendingWeekNotice();
    statusText = EDITING_STATUS;
    statusKind = 'editing';
    render();
    await saveWeekEdit();
    document.querySelector(`[data-week-day="${day}"]`)?.focus();
    return;
  }
  const weekEntryButton = event.target.closest('[data-week-entry-id]');
  if (weekEntryButton) {
    const entry = projection.entries.find((candidate) => candidate.id === weekEntryButton.dataset.weekEntryId);
    if (!entry) return;
    if (selectedEntryId === entry.id && weekEditDraft) {
      if (weeklyEditorDirty()) return;
      selectedEntryId = '';
      weekEditDraft = null;
      weekEditorError = '';
    } else beginWeekEdit(entry);
    render();
    const focusDay = selectedWeekDay;
    [...document.querySelectorAll('.week-event-action')]
      .find((button) => button.dataset.entryId === entry.id && button.dataset.day === focusDay)?.focus();
    return;
  }
  const entryButton = event.target.closest('[data-entry-id]');
  if (entryButton && !event.target.closest('.dial')) {
    const entry = projection.entries.find((candidate) => candidate.id === entryButton.dataset.entryId);
    if (!entry) return;
    if (editDraft && editDraft.id !== entry.id && isEditDirty()) {
      editorError = PENDING_DRAFT_TEXT;
      render();
      return;
    }
    if (selectedEntryId === entry.id) {
      if (isEditDirty()) return;
      selectedEntryId = '';
      editDraft = null;
      editorError = '';
    } else beginEdit(entry);
    quickDraft = null;
    render();
  }
  const adjustment = event.target.closest('[data-adjust-edge]');
  if (adjustment) {
    const range = rangeFromDraft();
    if (!range) return;
    const delta = Number(adjustment.dataset.delta);
    await adjustDraftEdge(adjustment.dataset.adjustEdge, delta);
  }
});

$('#panel')?.addEventListener('input', (event) => {
  if (event.target.id === 'create-title') {
    creationTitle = event.target.value;
    errorText = '';
    return;
  }
  if (event.target.id === 'quick-title' && quickDraft) {
    quickDraft.title = event.target.value;
    const saveButton = $('[data-action="quick-save"]');
    if (saveButton) saveButton.disabled = Boolean(busyAction || quickRangeIssue());
    return;
  }
  if (event.target.id === 'week-title' && weekDraft) {
    weekDraft.title = event.target.value;
    weekEditorError = '';
    clearPendingWeekNotice();
    updateWeekDraftReadout();
    return;
  }
  if (weekEditDraft && ['week-edit-title', 'week-edit-location', 'week-edit-start', 'week-edit-end'].includes(event.target.id)) {
    clearPendingWeekNotice();
    if (event.target.id === 'week-edit-title') weekEditDraft.title = event.target.value;
    if (event.target.id === 'week-edit-location') weekEditDraft.location = event.target.value;
    if (event.target.id === 'week-edit-start') {
      const start = parseWeekTime(event.target.value.trim());
      if (start === null) weekEditorError = 'INVALID_TIME';
      else {
        weekEditDraft.start = start;
        weekEditorError = '';
      }
    }
      if (event.target.id === 'week-edit-end') {
      const end = parseWeekTime(event.target.value.trim(), true);
      if (end === null) weekEditorError = 'INVALID_TIME';
      else {
        weekEditDraft.end = end;
        weekEditorError = '';
      }
      }
      weekEditorRejected = false;
      weekEditRecovery = '';
      updateWeekEditorReadout();
      if (!weekEditorError && weeklyEditorDirty()) setStatusInline(EDITING_STATUS, 'editing');
    return;
  }
  if (event.target.id === 'edit-title' && editDraft) {
      editDraft.title = event.target.value;
      editorError = '';
      editRecovery = '';
      updateEditorReadout();
      setStatusInline(EDITING_STATUS, 'editing');
  }
});

$('#panel')?.addEventListener('change', (event) => {
  if (event.target.id !== 'edit-start' && event.target.id !== 'edit-end') return;
  if (!editDraft) return;
  syncEditTitle();
  const candidate = candidateFromTimeInputs();
  if (!candidate || candidate.error) {
    showEditIssue('INVALID_TIME', { preserveInputs: true });
    return;
  }
  applyEditRange(candidate, { preserveInputs: true });
});

$('#panel')?.addEventListener('focusout', async (event) => {
  if (['edit-title', 'edit-start', 'edit-end'].includes(event.target.id)) {
    if (event.relatedTarget?.closest?.('#entry-editor')) return;
    await saveEdit();
    return;
  }
  if (['week-edit-title', 'week-edit-location', 'week-edit-start', 'week-edit-end'].includes(event.target.id)) {
    if (event.relatedTarget?.closest?.('.week-editor')) return;
    await saveWeekEdit();
  }
});

$('#panel')?.addEventListener('keydown', async (event) => {
  const addZone = event.target.closest('.week-add-zone');
  if (addZone && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault();
    openWeekDraft(addZone.dataset.weekAddZone, 9 * 60, 10 * 60);
    return;
  }
  if (event.target.id === 'week-title') {
    if (event.key === 'Enter') {
      event.preventDefault();
      weekDraft.title = event.target.value;
      await saveWeekDraft();
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelWeekDraft();
    }
    return;
  }
  if (weekEditDraft && ['week-edit-title', 'week-edit-location', 'week-edit-start', 'week-edit-end'].includes(event.target.id)) {
    if (event.key === 'Enter') {
      event.preventDefault();
      await saveWeekEdit();
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelWeekDraft();
    }
    return;
  }
  const weekEventButton = event.target.closest('.week-event-action');
  if (weekEventButton && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault();
    const entry = projection.entries.find((candidate) => candidate.id === weekEventButton.dataset.entryId);
    if (!entry) return;
    beginWeekEdit(entry, weekEventButton.dataset.day);
    render();
    [...document.querySelectorAll('.week-event-action')]
      .find((button) => button.dataset.entryId === entry.id && button.dataset.day === weekEventButton.dataset.day)?.focus();
    return;
  }
  if (weekEventButton && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
    event.preventDefault();
    const entry = projection.entries.find((candidate) => candidate.id === weekEventButton.dataset.entryId);
    if (entry) beginWeekKeyboardAction(entry, weekEventButton.dataset.day, ({
      ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
    })[event.key]);
    return;
  }
  const resizeButton = event.target.closest('[data-week-edge]');
  if (resizeButton && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    event.preventDefault();
    const entry = projection.entries.find((candidate) => candidate.id === resizeButton.dataset.entryId);
    if (!entry) return;
    beginWeekEdit(entry, resizeButton.dataset.day);
    if (!weekEditDraft) return;
    const minute = resizeButton.dataset.weekEdge === 'start' ? weekEditDraft.start : weekEditDraft.end;
    const candidate = resizeWeekEntry(entry, resizeButton.dataset.weekEdge, minute + (event.key === 'ArrowUp' ? -15 : 15));
    setWeekEditorCandidate({ ...candidate, title: entry.title, location: entry.location ?? '' });
    const issue = weeklyCandidateIssue(weekEditorCandidate(), projection.entries, entry.id);
    if (issue) {
      weekEditorError = issue;
      weekEditorRejected = false;
      render();
    } else void saveWeekEdit();
    return;
  }
  if (event.target.id === 'create-title') {
    if (event.key === 'Enter') {
      event.preventDefault();
      await saveCreation();
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      if (creationType) {
        creationType = '';
        creationTitle = '';
        render();
      } else cancelCreation();
    }
    return;
  }
  if (event.target.id === 'quick-title') {
    if (event.key === 'Enter') {
      event.preventDefault();
      quickDraft.title = event.target.value;
      await saveQuick();
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelQuick();
    }
    return;
  }
  if (event.target.id === 'edit-title') {
    if (event.key === 'Enter') {
      event.preventDefault();
      await saveEdit();
    }
    if (event.key === 'Escape' && editDraft) {
      event.preventDefault();
      editDraft.title = editDraft.original.title;
      editorError = '';
      render();
      $('#edit-title')?.focus();
    }
    return;
  }
  if (event.target.id === 'edit-start' || event.target.id === 'edit-end') {
    if (event.key === 'Enter') {
      event.preventDefault();
      await saveEdit();
    }
    if (event.key === 'Escape' && editDraft) {
      event.preventDefault();
      const original = rangeFromEntry(editDraft.original);
      editDraft.start = original.start;
      editDraft.length = original.length;
      editorError = '';
      editRecovery = '';
      render();
    }
    return;
  }
  if (event.target.closest('.dial-sector') && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault();
    const id = event.target.closest('.dial-sector').dataset.entryId;
    const entry = projection.entries.find((candidate) => candidate.id === id);
    if (entry && (!editDraft || !isEditDirty())) {
      beginEdit(entry);
      render();
    }
  }
});

$('#panel')?.addEventListener('pointerdown', (event) => {
  if (event.target.closest('#dial')) startPointerDrag(event);
  else if (event.target.closest('#week-grid')) startWeekPointerDrag(event);
});
$('#panel')?.addEventListener('pointermove', (event) => {
  movePointerDrag(event);
  moveWeekPointerDrag(event);
});
$('#panel')?.addEventListener('pointerup', (event) => {
  void finishPointerDrag(event);
  void finishWeekPointerDrag(event);
});
$('#panel')?.addEventListener('pointercancel', (event) => {
  cancelPointerDrag();
  if (weekPointerDrag?.pointerId === event.pointerId) {
    weekPointerDrag = null;
    render();
  }
});

document.addEventListener('pointerdown', (event) => {
  if (menuOpen && !event.target.closest('#tabs .tab-menu') && !event.target.closest('#tab-menu-button')) {
    menuOpen = false;
    renderTabs();
  }
});

document.addEventListener('click', (event) => {
  if (themePickerOpen && !event.target.closest('#theme-picker') && !event.target.closest('#theme-picker-button')) {
    closeThemePicker();
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && themePickerOpen) {
    event.preventDefault();
    closeThemePicker();
  }
});

app.ontoolresult = handleToolResult;
connectApp();
window.setInterval(() => {
  const bubble = $('#now-bubble');
  if (bubble) bubble.innerHTML = nowBubbleContent();
}, 60_000);
