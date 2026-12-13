import { App } from '@modelcontextprotocol/ext-apps';
import { ListToolsResultSchema } from '@modelcontextprotocol/core';
import { listFiles, onDocumentChanged, readFile, setCurrentDocument, share, writeFile } from '@crewx/sdk/app-ui';
import {
  checklistProgress,
  costValue,
  coverEntry,
  dayIssues,
  doorToDoorDetails,
  formatTime,
  partySize,
  photoEntries,
  rosterOf,
  summary,
  transitWindow,
  warnings,
} from '../lib/plan.mjs';
import { nameKey } from '../lib/document.mjs';
import {
  EDIT_KEPT_MESSAGE,
  ERROR_MESSAGES,
  FIXED_ERROR_MESSAGES,
  STARTUP_MESSAGES,
  actionMessage,
  budgetSegments,
  checklistInput,
  SETTLE_REASONS,
  classifyActionResult,
  compareTrips,
  createPhotoReads,
  displayOrder,
  documentChangeDecision,
  esc,
  expenseDraft,
  flatOption,
  googleMapsUrl,
  groupCheckLabel,
  groupCheckState,
  groupRenameProblem,
  hasTypedText,
  hasUnsavedEdit,
  localActionResponse,
  moveGroup,
  moveItem,
  neighbourFacts,
  optionCostRecord,
  packingGroups,
  parseWon,
  pendingFocus,
  photoCredit,
  readErrorBannerMarkup,
  readErrorEmptyStateMarkup,
  renameGroup,
  setGroupChecked,
  settleMessage,
  startupFailureMessage,
  stepGroup,
  stepItem,
  toggleSplitList,
  usablePhoto,
} from './logic.mjs';
import { decodeSourceLink } from '../lib/source-link.mjs';
import { viewScreenState } from '../lib/screen-state.mjs';
import { handleAction } from '../lib/engine.mjs';
import { createKitStore } from '../lib/kit-store.mjs';
import {
  AGE_VALUES,
  BASIS_VALUES,
  CATEGORY_VALUES,
  FLIGHT_VALUES,
  SETTLE_COPY,
  STORED,
  VIEW_COPY,
  labelFor,
  modeColor,
  modeGlyph,
  optionsMarkup,
} from '../lib/contract.mjs';
import { SHARE_WEEKDAYS, shareLabel, shareShortWon, shareText, shareTime } from '../lib/share-copy.mjs';
import {
  MAX_ZOOM,
  MIN_ZOOM,
  daySegments,
  fitView,
  hasPoint,
  latLngOf,
  parseLatLng,
  sketchProjection,
  tileKeysForView,
  worldPoint,
} from './map-math.mjs';

const root = document.querySelector('#app');
// The size notice is sent by the edit screen only, from main(): a view host ignores it, and the view sends nothing but its read.
const app = new App({ name: 'travel-map', version: '2.0.0' }, {}, { autoResize: false });
const state = {
  trips: [], selectedId: null, trip: null, readOnly: false, errorCode: null, readError: null,
};
const ui = {
  view: 'highlights',
  returnView: null,
  highlightReturn: null,
  selectedKey: null,
  selectedDate: null,
  mapDay: null,
  locate: null,
  // The stop whose typed location was refused: its entry shows the reason and keeps the text.
  locationRefused: null,
  map: { sig: '', zoom: 11, cx: 0, cy: 0, mode: 'tiles', refused: false },
  drag: null,
  prepFilter: 'all',
  drafts: {},
  menuOpen: false,
  createOpen: false,
  createCompanions: [],
  createFields: {},
  planDialog: null,
  planForm: {},
  budgetOpen: false,
  removeConfirm: null,
  changes: null,
  saving: false,
  saveStatus: 'saved',
  flash: '',
  lastTripId: null,
  actionToolName: null,
  // File mode: the trip work runs in this window on the host's files. heldHint is the last document hint that came while a
  // save was running (the save's own write comes back as one). rememberTaken: the trip the instance remembers was taken.
  fileMode: false,
  heldHint: null,
  rememberTaken: false,
  // Fixed edit mode (hostContext mode "edit", D8): the one trip file this window opens and changes, or null. The screen then
  // makes no action-tool call and shows no trip switch, new trip, share or file path.
  fixedRef: null,
  // Markdown share v2 (contract §5, §6): viewOnly is the App-screen view of one shared trip; shareTool is the Host share switch.
  viewOnly: false,
  viewFailed: false,
  locale: 'en',
  shareTool: false,
  sharing: false,
  shareLine: '',
  shareTimer: 0,
  localCall: false,
  hostActionId: null,
  appliedFocusRequest: null,
  modelContext: '',
  toastTimer: 0,
  pendingScroll: {},
  focusId: null,
  prepOpen: null,
  newGroupOpen: false,
  // The group whose name is being edited ({ from }), the drag in progress, the order shown while a reorder saves, and the
  // sentence a screen reader hears after a keyboard move.
  groupEdit: null,
  reorder: null,
  pendingChecklist: null,
  liveText: '',
  // The field whose Enter ended an IME composition: the browser's change for that Enter is not a save.
  composeEnter: null,
  redrawing: false,
  // Settlement: the line whose ⋯ panel is open, the line whose removal waits for a second press, a hint next to a field, and
  // whether the message preview is open.
  settleOpen: null,
  settleArmed: null,
  settleHint: null,
  settlePreview: false,
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DEFAULT_COMPANION = () => ({ name: '', age: STORED.age.unknown, note: '' });
const compactNumber = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const narrowQuery = window.matchMedia('(max-width: 760px)');
const WRITE_ACTIONS = ['create_trip', 'update_trip', 'add_stops', 'set_checklist', 'edit_stop', 'move_stop', 'remove_stop', 'pick_transit', 'set_budget', 'attach_photo', 'remove_photo', 'add_expenses', 'remove_expense', 'confirm_transfer'];
// A write builder returns SKIP when the change is already saved or no longer applies: nothing is sent.
const SKIP = Symbol('skip');
// File mode needs all three of the host's file tools. The photo bytes and attach stay with the action tool (the desktop).
const FILE_TOOLS = ['crewx_files_list', 'crewx_files_read', 'crewx_files_write'];
// Actions that run on the server even in file mode: the photo bytes, and the window's own trip choice (select_trip).
const SERVER_ACTIONS = ['read_photo', 'attach_photo', 'select_trip'];
// Controls the fixed edit mode does not offer: the trip list, a new trip, and the share sheet. A click on one is ignored.
const FIXED_HIDDEN_ACTIONS = ['trip-menu', 'switch-trip', 'open-create', 'create-trip', 'share-trip'];
// The error copy of this window: the fixed edit mode has its own (no chat, no trip list, no "agent").
const errorMessages = () => (ui.fixedRef ? FIXED_ERROR_MESSAGES : ERROR_MESSAGES);
let fileStore = null;
let currentDocumentRef;
let lastDocumentNotification;
const TILE_URL = (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;

// The view's failure line and the share lines, in the locale hostContext gives (VIEW_COPY in lib/contract.mjs).
const copy = key => VIEW_COPY[ui.locale][key];
// The shared screen is Korean (lib/share-copy.mjs). The App window keeps its English labels; only the view is translated.
const viewText = (key, values) => shareText(key, values);
const label = (group, value) => (ui.viewOnly ? shareLabel(group, value) : labelFor(group, value));
const timeText = minutes => (ui.viewOnly ? shareTime(minutes) : formatTime(minutes));
const checkedLine = checked => `${viewText('checked', { date: checked || viewText('dateNotRecorded') })} · ${viewText('originalInFile')}`;
// The share sheet already tells the person how a share ended, so these codes add no App line.
const SHEET_ANSWERED = ['SHARE_CANCELLED', 'FILE_NOT_FOUND', 'TOO_LARGE', 'SHARE_NOT_LOGGED_IN', 'SHARE_LIMIT', 'SHARE_UNAVAILABLE'];
const SHARE_ICON = '<svg class="icon" aria-hidden="true"><use href="#i-share"/></svg>';

function plural(count, one, many) {
  return `${count} ${Number(count) === 1 ? one : many}`;
}

function won(value) {
  return `₩${Math.round(Number(value) || 0).toLocaleString('en-US')}`;
}

function shortWon(value) {
  const amount = Math.round(Number(value) || 0);
  if (amount < 10000) return won(amount);
  // The shared screen counts in ten-thousands, not in the English K/M shorthand.
  if (ui.viewOnly) return shareShortWon(amount);
  return `₩${compactNumber.format(amount)}`;
}

function dateParts(date) {
  const value = new Date(`${date}T00:00:00Z`);
  return {
    month: value.getUTCMonth() + 1,
    day: value.getUTCDate(),
    weekday: (ui.viewOnly ? SHARE_WEEKDAYS : WEEKDAYS)[value.getUTCDay()],
    weekdayIndex: value.getUTCDay(),
  };
}

function shortDate(date) {
  if (!date) return ui.viewOnly ? viewText('datesNotSet') : 'Dates not set';
  const parts = dateParts(date);
  return `${parts.month}/${parts.day} (${parts.weekday})`;
}

function mapDayOptions() {
  const days = state.trip?.days || [];
  return [['all', ui.viewOnly ? viewText('mapAllDays') : 'All days'], ...days.map(day => [day.date, shortDate(day.date)])];
}

function itemForKey(key) {
  if (!state.trip || !key) return null;
  for (const day of state.trip.days || []) {
    const stop = (day.stops || []).find(item => item.key === key);
    if (stop) return { stop, day };
  }
  const extra = (state.trip.extras || []).find(item => item.key === key);
  return extra ? { stop: extra, day: null } : null;
}

function allStops(trip = state.trip) {
  return [
    ...(trip?.days || []).flatMap(day => (day.stops || []).map(stop => ({ ...stop, date: day.date }))),
    ...(trip?.extras || []).map(stop => ({ ...stop, date: 'extras' })),
  ];
}

function itemForDate(date) {
  return (state.trip?.days || []).find(day => day.date === date) || null;
}

function isNarrow() {
  return narrowQuery.matches;
}

function documentRefForId(id) {
  if (typeof id !== 'string' || !id || id.trim() !== id || id === '.' || id === '..' || /[\\/\u0000-\u001f\u007f]/u.test(id)) return null;
  return `${id}.md`;
}

function syncCurrentDocument() {
  if (ui.viewOnly || currentDocumentRef === undefined) return;
  const dirty = currentDocumentRef !== null && hasUnsavedEdit(ui);
  const params = currentDocumentRef === null ? { ref: null } : { ref: currentDocumentRef, ...(dirty ? { dirty: true } : {}) };
  const signature = JSON.stringify(params);
  if (signature === lastDocumentNotification) return;
  lastDocumentNotification = signature;
  try {
    Promise.resolve(setCurrentDocument(app, currentDocumentRef, dirty ? { dirty: true } : {})).catch(() => {});
  } catch { /* A host without document notifications keeps the App usable. */ }
}

function applyCurrentDocumentFromState() {
  currentDocumentRef = ui.createOpen ? null : documentRefForId(state.trip?.id);
  syncCurrentDocument();
}

// Keep the selection of the schedule, and fall back to the first stop when nothing is selected or it was removed.
function ensureSelection(trip) {
  if (!trip) {
    ui.selectedKey = null;
    ui.selectedDate = null;
    ui.mapDay = null;
    ui.returnView = null;
    ui.highlightReturn = null;
    return;
  }
  if (ui.lastTripId !== trip.id) {
    ui.lastTripId = trip.id;
    ui.selectedKey = null;
    ui.selectedDate = null;
    ui.mapDay = null;
    ui.locate = null;
    ui.changes = null;
    ui.view = 'highlights';
    ui.returnView = null;
    ui.highlightReturn = null;
    ui.settleOpen = null;
    ui.settleArmed = null;
    ui.settleHint = null;
  }
  if (!itemForKey(ui.selectedKey)) {
    const first = allStops(trip)[0];
    ui.selectedKey = first?.key || null;
  }
  const found = itemForKey(ui.selectedKey);
  ui.selectedDate = found?.day?.date || (found ? 'extras' : null);
  if (!ui.mapDay) ui.mapDay = found?.day?.date || 'all';
}

function costForStop(stop, trip = state.trip) {
  if (!stop?.cost) return { label: '', className: '' };
  if (stop.cost.amount == null) return { label: ui.viewOnly ? viewText('notEntered') : 'Not entered', className: 'missing' };
  if (stop.cost.amount === 0) return { label: ui.viewOnly ? viewText('free') : 'Free', className: 'free' };
  const total = costValue(stop.cost, trip);
  return {
    label: `${won(total)}${stop.cost.basis === 'person' ? (ui.viewOnly ? ` · ${viewText('perPersonPrefix')}${won(stop.cost.amount)}` : ` · ${won(stop.cost.amount)}/person`) : ''}`,
    className: '',
  };
}

function stopCostLabel(stop, trip = state.trip) {
  if (stop.kind === STORED.kind.flight && trip?.budget?.flight === false) return { label: ui.viewOnly ? viewText('outsideBudget') : 'Outside budget', className: 'outside' };
  const cost = costForStop(stop, trip);
  if (!cost.label && stop.kind === STORED.kind.flight && trip?.budget?.flight) return { label: ui.viewOnly ? viewText('notEntered') : 'Not entered', className: 'missing' };
  return cost;
}

function getStatusMarkup() {
  if (ui.saving) return '<span class="saved busy" role="status">Saving…</span>';
  if (ui.saveStatus === 'fail') return '<span class="saved fail" role="status">Save failed</span>';
  if (ui.saveStatus === 'saved') return '<span class="saved" role="status">Saved</span>';
  return '<span class="saved warn" role="status">Needs review</span>';
}

// ---------- trip header, mode bar and alerts ----------

function tripMenuMarkup() {
  if (!ui.menuOpen || ui.fixedRef) return '';
  const trips = state.trips.map(item => {
    const updated = item.updatedAt ? new Date(item.updatedAt).toLocaleDateString('en-US') : 'No edit time';
    return `<button type="button" class="trip-choice${item.id === state.selectedId ? ' current' : ''}" data-action="switch-trip" data-trip-id="${esc(item.id)}">
      <span class="trip-choice-main"><strong>${esc(item.title)}</strong><small>${esc(item.dates || item.id)} · Last edited ${esc(updated)}</small></span>
      ${item.id === state.selectedId ? '<span aria-hidden="true">✓</span>' : ''}
    </button>`;
  }).join('');
  return `<div class="trip-menu" data-action="close-menu" aria-label="Trips"><div class="trip-menu-card" role="menu">
    ${trips || '<p class="hint">No saved trips yet.</p>'}
    <button type="button" class="btn primary" style="width:100%;margin-top:5px" data-action="open-create">＋ New trip</button>
  </div></div>`;
}

function headMarkup() {
  const trip = state.trip;
  if (!trip) {
    const title = state.errorCode === 'DOCUMENT_UNREADABLE' ? 'Please check the trip document' : 'Travel Planner';
    // The fixed edit mode opens one trip file: it has no trip list and no new trip, so the title is plain text.
    if (ui.fixedRef) {
      return `<header class="app-head"><div class="head-top"><div class="head-title"><span class="trip-title">${esc(title)}</span></div><div class="head-side">${getStatusMarkup()}<button type="button" class="btn small" data-action="reload">↻ Refresh</button></div></div></header>`;
    }
    return `<header class="app-head"><div class="head-top"><div class="head-title">
        <button type="button" class="trip-switch" data-action="trip-menu"><span>${esc(title)}</span><span aria-hidden="true">▾</span></button>
        <div class="trip-meta">Open a trip file to see its highlights, schedule, map and packing list together.</div>
      </div><div class="head-side">${getStatusMarkup()}<button type="button" class="btn small" data-action="reload">↻ Refresh</button><button type="button" class="btn small primary" data-action="open-create">＋ New trip</button></div></div></header>`;
  }
  const dates = trip.draft
    ? (ui.viewOnly ? viewText('draftDates') : 'Dates not set · Draft')
    : `${trip.start || ''} ~ ${trip.end || ''}`;
  const companions = partySize(trip);
  const stats = summary(trip);
  const budget = stats.budget;
  const over = budget != null && stats.balance < 0;
  const budgetView = budgetSegments(stats);
  const budgetText = budget == null
    ? (ui.viewOnly
      ? `<strong>${viewText('budgetNotSet')}</strong> · ${viewText('spent', { amount: won(stats.total) })}`
      : `<strong>Budget not set</strong> · ${won(stats.total)} spent`)
    : `<strong>${won(stats.total)}</strong> / ${won(budget)}`;
  const balanceText = budget == null
    ? (ui.viewOnly ? viewText('missingCount', { n: stats.missing }) : `${stats.missing} not entered`)
    : over
      ? (ui.viewOnly ? viewText('over', { amount: won(Math.abs(stats.balance)) }) : `${won(Math.abs(stats.balance))} over`)
      : (ui.viewOnly ? viewText('left', { amount: won(stats.balance) }) : `${won(stats.balance)} left`);
  // The bar is always drawn: one segment per category with money, then the left part, and a red marker where the budget ends
  // when the money is over it. The legend under it names every drawn part with its amount and share. A left chip is dropped
  // when there is nothing left (over budget), since the red "over" text says it.
  const bar = budgetView.segments.map(segment => segment.kind === 'remaining'
    ? `<i class="budget-seg remaining" data-category="remaining" style="width:${segment.widthPercent}%" title="${esc(ui.viewOnly ? viewText('leftTitle', { amount: won(segment.amount) }) : `Left ${won(segment.amount)}`)}"></i>`
    : `<i class="budget-seg ${esc(segment.id)}" data-category="${esc(segment.id)}" style="width:${segment.widthPercent}%" title="${esc(`${label('category', segment.category)} ${won(segment.amount)} (${segment.percent}%)`)}"></i>`).join('');
  const marker = budgetView.budgetMarker == null ? '' : `<i class="budget-marker" style="left:${budgetView.budgetMarker}%" title="${esc(ui.viewOnly ? viewText('budgetTitle', { amount: won(budget) }) : `Budget ${won(budget)}`)}"></i>`;
  const chips = budgetView.chips.filter(chip => chip.kind !== 'remaining' || chip.amount > 0);
  const legend = chips.map(chip => chip.kind === 'remaining'
    ? `<span class="budget-chip remaining"><i aria-hidden="true"></i>${esc(ui.viewOnly ? viewText('leftChip', { amount: shortWon(chip.amount) }) : `Left ${shortWon(chip.amount)}`)}</span>`
    : `<span class="budget-chip ${esc(chip.id)}"><i aria-hidden="true"></i>${esc(label('category', chip.category))} ${shortWon(chip.amount)} ${chip.percent}%</span>`).join('');
  // The view's budget is a plain block of text and a bar, not a control.
  const budgetTag = ui.viewOnly ? 'div' : 'button';
  const budgetAttrs = ui.viewOnly ? '' : ` type="button" data-action="open-budget" ${state.readOnly ? 'disabled' : ''} aria-label="Edit budget"`;
  const meta = ui.viewOnly
    ? [dates, companions ? viewText('travelers', { n: companions }) : '', trip.with || '', trip.place || '', trip.from ? viewText('fromPlace', { place: trip.from }) : ''].filter(Boolean).map(esc).join(' · ')
    : `${esc(dates)}${companions ? ` · ${plural(companions, 'traveler', 'travelers')}` : ''}${trip.with ? ` · ${esc(trip.with)}` : ''} · ${esc(trip.place || '')}${trip.from ? ` · From ${esc(trip.from)}` : ''}`;
  const categoryList = chips.map(chip => `${esc(chip.kind === 'remaining' ? viewText('leftCategory') : label('category', chip.category))} ${shortWon(chip.amount)}${chip.kind === 'remaining' ? '' : ` ${chip.percent}%`}`).join(', ');
  return `<header class="app-head"><div class="head-top"><div class="head-title">
      ${ui.viewOnly || ui.fixedRef ? `<span class="trip-title">${esc(trip.title)}</span>` : `<button type="button" class="trip-switch" data-action="trip-menu"><span class="trip-title">${esc(trip.title)}</span><span aria-hidden="true">▾</span></button>`}
      <div class="trip-meta">${meta}</div>
    </div>${ui.viewOnly ? '' : `<div class="head-side">${getStatusMarkup()}${ui.fixedRef ? '' : `<span class="file chip mono">docs/trips/${esc(trip.id)}.md</span><button type="button" class="btn small" data-action="share-trip" ${ui.sharing ? 'disabled' : ''}>${SHARE_ICON}${esc(copy('share'))}</button>`}<button type="button" class="btn small" data-action="reload" aria-label="Reload trip">↻</button>${ui.fixedRef ? '' : '<button type="button" class="btn small primary newtrip" data-action="open-create">＋ New trip</button>'}</div>`}</div>
    <${budgetTag} class="budget"${budgetAttrs}>
      <svg class="icon" aria-hidden="true"><use href="#i-bag"/></svg>
      <span class="budget-sum">${budgetText}</span><span class="budget-bar" aria-hidden="true">${bar}${marker}</span><span class="extra${over ? ' over' : ''}">${esc(balanceText)}</span>
      <span class="budget-legend" aria-hidden="true">${legend}</span>
    </${budgetTag}>
    <span class="sr">${chips.length ? (ui.viewOnly ? esc(viewText('costByCategory', { list: categoryList })) : `Cost by category: ${categoryList}`) : ''}</span>
  </header>`;
}

function modeBarMarkup() {
  const trip = state.trip;
  if (!trip) return '';
  const stops = allStops(trip);
  const located = stops.filter(hasPoint).length;
  const progress = checklistProgress(trip);
  const photos = photoEntries(trip).length;
  const mode = (id, icon, name, count) => `<button type="button" data-action="set-view" data-view="${id}" aria-pressed="${ui.view === id}"><svg class="icon" aria-hidden="true"><use href="#i-${icon}"/></svg>${name}${count != null ? `<span class="count">${esc(count)}</span>` : ''}</button>`;
  const text = key => (ui.viewOnly ? viewText(key) : { highlights: 'Highlights', schedule: 'Schedule', map: 'Map', packing: 'Packing', viewGroup: 'View', viewsGroup: 'Views' }[key]);
  return `<nav class="mode-bar" aria-label="${esc(text('viewGroup'))}">
      <div class="modes" role="group" aria-label="${esc(text('viewsGroup'))}">${mode('highlights', 'image', text('highlights'), photos ? (ui.viewOnly ? viewText('photosCount', { n: photos }) : `${photos} photos`) : null)}${mode('schedule', 'list', text('schedule'), stops.length)}${mode('map', 'map', text('map'), `${located}/${stops.length}`)}</div>
      <div class="tool-group">
        <button type="button" class="prep-btn" data-action="set-view" data-view="prep" aria-pressed="${ui.view === 'prep'}"><svg class="icon" aria-hidden="true"><use href="#i-bag"/></svg>${esc(text('packing'))}<span class="count">${progress.total ? `${progress.done}/${progress.total}` : '0'}</span></button>
        ${ui.viewOnly ? '' : `<button type="button" class="prep-btn" data-action="set-view" data-view="settle" aria-pressed="${ui.view === 'settle'}">Settle<span class="count">${costRows(trip).length}</span></button>`}
      </div>
    </nav>`;
}

function changeFor(key) {
  if (!ui.changes) return '';
  if (ui.changes.added.some(item => item.key === key)) return 'change-new';
  if (ui.changes.moved.some(item => item.key === key)) return 'change-time';
  return '';
}

function changeBadge(stop) {
  if (!ui.changes) return '';
  if (ui.changes.added.some(item => item.key === stop.key)) return '<span class="chip new">New stop</span>';
  const moved = ui.changes.moved.find(item => item.key === stop.key);
  if (moved) return `<span class="chip blue">${esc(timeText(moved.previousStart))} → ${esc(timeText(stop.start))}</span>`;
  return '';
}

function alertMarkup() {
  if (ui.viewOnly) return '';
  if (ui.changes?.count) {
    // The fixed edit mode has no agent: the change may come from another window or device.
    const changed = ui.fixedRef ? `${plural(ui.changes.count, 'place', 'places')} changed outside this window` : `The agent changed ${plural(ui.changes.count, 'place', 'places')}`;
    return `<div class="banner change"><div><strong>${changed} · 🔒 ${ui.changes.preservedLocks} kept as is</strong><span>Time changes, new stops and removed stops are marked in the schedule.</span></div><button type="button" class="close" data-action="close-changes" aria-label="Dismiss change highlights">Close</button></div>`;
  }
  if (state.errorCode === 'DOCUMENT_UNREADABLE') return readErrorBannerMarkup(state.readError, Boolean(ui.fixedRef));
  if (state.trip?.format > 1 || state.errorCode === 'FORMAT_NEWER') {
    const fix = ui.fixedRef ? 'It is read-only in this window.' : 'Update the app to edit it. It is read-only for now.';
    return `<div class="banner warn"><div><strong>This document uses a newer format (${Number(state.trip?.format || 2)})</strong><span>${fix}</span></div></div>`;
  }
  if (ui.flash) {
    return `<div class="banner ${ui.saveStatus === 'fail' ? 'error' : 'warn'}"><div><strong>${ui.saveStatus === 'fail' ? 'Save failed' : 'Please check'}</strong><span>${esc(ui.flash)}</span></div><button type="button" class="close" data-action="close-flash" aria-label="Dismiss notice">Close</button></div>`;
  }
  if (state.errorCode && state.errorCode !== 'DOCUMENT_UNREADABLE') {
    const message = actionMessage({ structuredContent: { errorCode: state.errorCode } }, null, errorMessages());
    const fallback = ui.fixedRef ? 'Reload the page to try again.' : 'Check the document in the chat.';
    return `<div class="banner error"><div><strong>Could not load the trip</strong><span>${esc(message || fallback)}</span></div></div>`;
  }
  return '';
}

// ---------- schedule ----------

function renderCost(stop) {
  const cost = stopCostLabel(stop);
  return cost.label ? `<span class="cost ${esc(cost.className)}">${esc(cost.label)}</span>` : '';
}

// Who already paid this stop or booking. Shown in every view, with or without an amount.
function paidChip(stop) {
  if (!stop.paidBy) return '';
  const name = `<span class="paid-name">${esc(stop.paidBy)}</span>`;
  return `<span class="chip green paid">${ui.viewOnly ? viewText('paidByChip', { name }) : `Paid · ${name}`}</span>`;
}

function badgesMarkup(stop) {
  const parts = [];
  if (stop.photos?.length) parts.push(`<span class="chip">${esc(ui.viewOnly ? viewText('photosChip', { n: stop.photos.length }) : `Photos ${stop.photos.length}`)}</span>`);
  if (stop.webs?.length) parts.push(`<span class="chip">${esc(ui.viewOnly ? viewText('webChip', { n: stop.webs.length }) : `Web ${stop.webs.length}`)}</span>`);
  if (stop.options?.length) parts.push(`<span class="chip">${esc(ui.viewOnly ? viewText('transitChip', { n: stop.options.length }) : `Transit ${stop.options.length}`)}</span>`);
  return parts.join('');
}

function legRow(stop, date) {
  const leg = stop.leg;
  if (!leg && !stop.options?.length) return '';
  const mode = label('mode', leg?.mode) || (ui.viewOnly ? viewText('travelWord') : 'Check transit');
  const options = Number(stop.options?.length || 0);
  const issue = dayIssues(itemForDate(date)?.stops || [])[stop.key];
  const color = modeColor(mode);
  const aria = options
    ? (ui.viewOnly ? viewText('compareAria', { n: options }) : `Compare ${plural(options, 'transit option', 'transit options')}`)
    : (ui.viewOnly ? viewText('travelTimeAria') : 'Travel time');
  return `<li class="leg-line"><button type="button" class="leg${options ? ' has-options' : ''}" style="--leg-color:${color}" ${options ? `data-action="select-stop" data-key="${esc(stop.key)}" data-date="${esc(date)}"` : 'disabled'} aria-label="${esc(aria)}">
      <span class="leg-chip">${esc(mode)}</span>${leg?.minutes ? `<b>${esc(ui.viewOnly ? viewText('minutes', { n: leg.minutes }) : `${leg.minutes} min`)}</b>` : ''}${leg?.cost ? `<span class="muted">${esc(formatLegCost(leg.cost))}</span>` : ''}${leg?.check ? `<em>${esc(ui.viewOnly ? viewText('needsCheck') : 'Needs check')}</em>` : ''}${options ? `<span class="compare">${esc(ui.viewOnly ? viewText('compareOptions', { n: options }) : `Compare ${plural(options, 'option', 'options')}`)}</span>` : ''}${issue?.wait ? `<span class="issue">${esc(ui.viewOnly ? viewText('minutesSpare', { n: issue.wait }) : `${issue.wait} min spare`)}</span>` : ''}${issue?.short ? `<span class="issue short">${esc(ui.viewOnly ? viewText('minutesShort', { n: issue.short }) : `${issue.short} min short`)}</span>` : ''}
    </button></li>`;
}

function formatLegCost(cost) {
  if (cost.amount == null) return ui.viewOnly ? viewText('costNotEntered') : 'Cost not entered';
  if (cost.amount === 0) return ui.viewOnly ? viewText('free') : 'Free';
  return `${cost.basis === 'person' ? (ui.viewOnly ? viewText('perPersonPrefix') : 'per person ') : ''}${won(cost.amount)}`;
}

function stopRow(stop, date, extra = false) {
  const selected = ui.selectedKey === stop.key;
  const time = extra ? `<span class="t">${esc(ui.viewOnly ? viewText('booked') : 'Booked')}</span>` : `<span class="t${stop.kind === STORED.kind.home ? ' home' : ''}">${esc(timeText(stop.start))}</span>`;
  const issue = date ? dayIssues(itemForDate(date)?.stops || [])[stop.key] : null;
  const overlap = issue?.short ? `<span class="chip orange">${esc(ui.viewOnly ? viewText('minutesShort', { n: issue.short }) : `${issue.short} min short`)}</span>` : '';
  const note = stop.note ? `<span class="note">${esc(stop.note)}</span>` : '';
  const kind = stop.kind ? `<span class="chip">${esc(label('kind', stop.kind))}</span>` : '';
  const inline = selected && isNarrow() ? `<div class="inline-detail">${detailMarkup(stop, date, extra)}</div>` : '';
  const ariaLabel = `${stop.name}${stop.lock ? (ui.viewOnly ? ` (${viewText('locked')})` : ' (locked)') : ''} ${label('kind', stop.kind || '')}`.trim();
  return `<li class="stop-item${selected ? ' selected' : ''} ${changeFor(stop.key)}" data-stop-key="${esc(stop.key)}">
    <button type="button" class="stop" data-action="select-stop" data-key="${esc(stop.key)}" data-date="${esc(date || '')}" aria-current="${selected}" aria-label="${esc(ariaLabel)}">
      ${time}
      <span class="stop-main"><span class="n">${stop.lock ? `<span class="lock" aria-label="${esc(ui.viewOnly ? viewText('locked') : 'Locked')}">🔒</span> ` : ''}${esc(stop.name)} ${kind}${changeBadge(stop)}</span>${note}<span class="stop-meta">${badgesMarkup(stop)}${overlap}${renderCost(stop)}${paidChip(stop)}</span></span>
      <span class="side"><span class="num ${hasPoint(stop) ? '' : 'off'}" title="${hasPoint(stop) ? (ui.viewOnly ? viewText('shownOnMap') : 'Shown on the map') : (ui.viewOnly ? viewText('noLocationYet') : 'No location yet')}">${extra ? '＋' : (stop.index ?? '')}</span></span>
    </button>${inline}
  </li>`;
}

function stopRowsForDay(day) {
  const dayRows = day.stops.map((stop, index) => `${legRow(stop, day.date)}${stopRow({ ...stop, index: index + 1 }, day.date)}`);
  const removed = (ui.changes?.removed || []).filter(item => item.date === day.date);
  const ghosts = removed.map(item => `<li class="ghost-row"><span>${esc(timeText(item.start))}</span> · ${esc(item.name)} <span class="chip">Removed</span></li>`).join('');
  return `${dayRows.join('')}${ghosts}`;
}

function dayMarkup(day, dayIndex) {
  const stats = summary(state.trip);
  const dayStats = stats.byDay[day.date] || { total: 0, missing: 0 };
  const label = dateParts(day.date);
  const weekdayClass = label.weekdayIndex === 0 ? 'sun' : label.weekdayIndex === 6 ? 'sat' : '';
  const legTotal = day.stops.reduce((total, stop) => total + (Number(stop.leg?.minutes) || 0), 0);
  const body = day.stops.length
    ? stopRowsForDay(day)
    : `<li class="hint">${esc(ui.viewOnly ? viewText('noStops') : `No stops yet.${ui.fixedRef ? ' Use Add stop to add one.' : ' Ask in the chat to draft this day, or add a stop with Add stop.'}`)}</li>`;
  const dayAria = ui.viewOnly
    ? viewText('dayAria', { date: shortDate(day.date), n: dayIndex + 1 })
    : `${shortDate(day.date)}, day ${dayIndex + 1}`;
  const totals = ui.viewOnly
    ? viewText(dayStats.missing ? 'travelDayTotalMissing' : 'travelDayTotal', { minutes: legTotal, amount: won(dayStats.total), missing: dayStats.missing })
    : `Travel ${legTotal} min · Day total ${won(dayStats.total)}${dayStats.missing ? ` · ${dayStats.missing} not entered` : ''}`;
  return `<section class="day d${(dayIndex % 2) + 1}" aria-label="${esc(dayAria)}">
      <header class="day-head d${(dayIndex % 2) + 1}"><span class="day-no"><small>${esc(ui.viewOnly ? viewText('dayBadge') : 'DAY')}</small><b>${dayIndex + 1}</b></span>
        <span class="day-title"><strong>${esc(`${label.month}/${label.day}`)} <span class="weekday ${weekdayClass}">(${label.weekday})</span></strong><small>${esc(totals)}</small></span>
      </header><ol class="stops">${body}</ol>
    </section>`;
}

function extrasMarkup() {
  const extras = state.trip?.extras || [];
  if (!extras.length) return '';
  const removed = (ui.changes?.removed || []).filter(item => item.date === 'extras');
  return `<section class="day extras-section"><header class="day-head extras"><span class="day-no"><small>＋</small><b>&nbsp;</b></span><span class="day-title"><strong>${esc(ui.viewOnly ? viewText('lodgingBookings') : 'Lodging & bookings')}</strong><small>${esc(ui.viewOnly ? viewText('bookingsCount', { n: extras.length }) : plural(extras.length, 'booking', 'bookings'))}</small></span></header>
    <ol class="stops">${extras.map(stop => stopRow(stop, null, true)).join('')}${removed.map(item => `<li class="ghost-row">${esc(item.name)} <span class="chip">${esc(ui.viewOnly ? viewText('removed') : 'Removed')}</span></li>`).join('')}</ol></section>`;
}

function photoStripMarkup(stop) {
  const photos = stop.photos || [];
  if (!photos.length || ui.viewOnly) return '';
  return `<div class="d-photo">${photos.map((photo, index) => `<figure class="photo-item"><div class="pic" data-photo-stop="${esc(stop.key)}" data-photo-index="${index}" aria-label="${esc(photo.caption || 'Photo')}"></div>
      <figcaption>${esc(photo.caption || stop.name)} · ${esc(photoCredit(photo, Boolean(ui.fixedRef)))}${photo.sourceChecked ? ` · checked ${esc(photo.sourceChecked)}` : ''}${photo.sourceLinkEncoded ? ` <button type="button" class="link-button" data-action="open-source" data-key="${esc(stop.key)}" data-index="${index}">Original</button>` : ''}</figcaption></figure>`).join('')}</div>`;
}

function prepLinkedItems(stop) {
  const items = state.trip?.checklist || [];
  return items.map((item, index) => ({ item, index })).filter(({ item }) => item.stopKey === stop.key);
}

function detailMarkup(stop, date, extra = false) {
  const day = itemForDate(date);
  const disabled = state.readOnly ? 'disabled' : '';
  const linked = extra ? [] : prepLinkedItems(stop);
  const linkedDone = linked.filter(({ item }) => item.checked).length;
  const place = hasPoint(stop)
    ? `<div class="row"><button type="button" class="btn small" data-action="go-map" data-key="${esc(stop.key)}" data-date="${esc(date || 'all')}">${esc(ui.viewOnly ? viewText('showOnMap') : 'Show on map')}</button>${googleButton(stop)}</div>`
    : `<div class="row"><span class="muted">${esc(ui.viewOnly ? viewText('noLocationYet') : 'No location yet.')}</span>${!canLocate() ? '' : `<button type="button" class="btn small" data-action="start-locate" data-key="${esc(stop.key)}">${esc(ui.viewOnly ? viewText('showOnMap') : 'Set on map')}</button>`}${googleButton(stop)}</div>`;
  const options = stop.options?.length && day ? transitMarkup(stop, day) : '';
  const prep = linked.length ? `<section class="d-card"><header><strong>${esc(ui.viewOnly ? viewText('packingForStop') : 'Packing for this stop')}</strong><small>${linkedDone}/${linked.length}</small></header>
      <ul class="items">${linked.map(({ item, index }) => `<li class="item${item.checked ? ' done' : ''}">${ui.viewOnly ? `<span class="cb" role="img" aria-label="${esc(item.checked ? viewText('packed') : viewText('notPacked'))}">${item.checked ? '✓' : ''}</span>` : `<button type="button" class="cb" role="checkbox" aria-checked="${item.checked}" aria-label="${esc(item.text)}" data-action="toggle-check" data-index="${index}" ${disabled}>${item.checked ? '✓' : ''}</button>`}<span class="tx">${esc(item.text)}</span>${item.mart ? `<span class="chip orange">${esc(ui.viewOnly ? viewText('mart') : 'Mart')}</span>` : ''}</li>`).join('')}</ul>
      <div class="foot"><button type="button" class="btn small" data-action="set-view" data-view="prep">${esc(ui.viewOnly ? viewText('openPacking') : 'Open packing list')}</button></div></section>` : '';
  const webs = (stop.webs || []).length ? `<section class="d-card"><header><strong>${esc(ui.viewOnly ? viewText('webSources') : 'Web sources')}</strong><small>${stop.webs.length}</small></header><div class="web-list">${stop.webs.map(web => `<article class="web-card"><strong>${esc(web.title)}</strong><span class="site">${esc(web.site || (ui.viewOnly ? viewText('site') : 'Site'))}</span><p>${esc(web.summary || '')}</p><small>${esc(ui.viewOnly ? checkedLine(web.checked) : `Checked ${web.checked || 'date not recorded'} · The original address is in the trip file.`)}</small></article>`).join('')}</div></section>` : '';
  const editor = extra || ui.viewOnly ? '' : editorMarkup(stop, date);
  // A booking has no editor of its own, so its payer is edited here, next to the amount it pays for.
  const bookingPayer = !ui.viewOnly && stop.cost?.amount > 0 ? paidByRow(stop) : '';
  const extraEditor = extra ? `<section class="d-card"><header><strong>${esc(ui.viewOnly ? viewText('bookingCard') : 'Booking')}</strong></header><div class="row">${stop.lock ? `<span class="chip orange">${esc(ui.viewOnly ? viewText('bookingLocked') : '🔒 Booking locked')}</span>` : `<span class="chip">${esc(ui.viewOnly ? viewText('bookedChip') : 'Booked')}</span>`}</div>${cost(stop)}${bookingPayer}${bookingPayer ? splitRow(stop) : ''}</section>` : '';
  return `<div class="detail">
      ${photoStripMarkup(stop)}
      <section class="d-main">
        <div class="when">${day ? `${esc(shortDate(day.date))} · ${esc(timeText(stop.start))}` : esc(ui.viewOnly ? viewText('whenLodging') : 'Lodging & bookings')}${stop.lock ? esc(ui.viewOnly ? viewText('lockedSuffix') : ' · 🔒 Locked') : ''} ${stop.kind ? `<span class="chip">${esc(label('kind', stop.kind))}</span>` : ''}</div>
        <h3>${esc(stop.name)}</h3>
        ${stop.note ? `<p>${esc(stop.note)}</p>` : ''}
        ${extra ? '' : `<div class="d-facts">${neighbourFacts(stop, day, ui.viewOnly ? 'ko' : 'en')}</div>`}
      </section>
      ${extraEditor}
      <div class="d-cards">${options}${prep}${webs}
        <section class="d-card"><header><strong>${esc(ui.viewOnly ? viewText('place') : 'Place')}</strong>${hasPoint(stop) ? `<small class="loc-ok">${esc(ui.viewOnly ? viewText('onTheMap') : 'On the map')}</small>` : `<small class="loc-no">${esc(ui.viewOnly ? viewText('noLocation') : 'No location')}</small>`}</header>${place}${locationEntryMarkup(stop)}</section>
        ${editor}
      </div>
    </div>`;
}

// The location typed or pasted into the stop's detail: "lat, lng" in decimal, or a link that holds such a pair. It is the same for a
// stop with no location and for one that has one, and it works with the map tiles blocked. A value that is not a place is refused here.
function locationEntryMarkup(stop) {
  if (state.readOnly || ui.viewOnly) return '';
  const refused = ui.locationRefused === stop.key;
  const current = hasPoint(stop) ? `${stop.lat}, ${stop.lng}` : '';
  return `<div class="loc-block"><div class="edit-row loc-entry"><label class="edit-field">Latitude, longitude <input class="loc-input" type="text" value="${esc(current)}" placeholder="37.5665, 126.9780" aria-invalid="${refused}" data-location data-key="${esc(stop.key)}" data-focus-id="${esc(locationFocusId(stop.key))}" data-draft="${esc(`location:${state.trip?.id}:${stop.key}`)}"></label><button type="button" class="btn small" data-action="save-location" data-key="${esc(stop.key)}">Save</button></div>${refused ? '<p class="loc-error" role="alert">Enter decimal coordinates: latitude −90 to 90, longitude −180 to 180.</p>' : ''}</div>`;
}

function locationFocusId(key) {
  return `location-${key}`;
}

function cost(stop) {
  const label = stopCostLabel(stop);
  const chip = paidChip(stop);
  if (!label.label && !chip) return '';
  return `<p class="cost-line">${label.label ? `<span class="cost ${esc(label.className)}">${esc(label.label)}</span>` : ''}${chip}</p>`;
}

// Shown for every stop: the Google Maps search works with a name, so a stop without coordinates has the link too.
function googleButton(stop) {
  // In the view the outside link is plain text: the frame cannot open a page.
  if (ui.viewOnly) return `<span class="muted">${esc(viewText('googleMaps', { name: stop.name }))}</span>`;
  return `<button type="button" class="btn small gmaps" data-action="open-google-maps" data-key="${esc(stop.key)}"><b>G</b>Open in Google Maps</button>`;
}

function transitMarkup(stop, day) {
  const details = doorToDoorDetails(state.trip, day.date);
  const options = (stop.options || []).map(option => flatOption(option));
  const title = stop.kind === STORED.kind.home
    ? (ui.viewOnly ? viewText('transitToHome') : 'Transit to home')
    : (ui.viewOnly ? viewText('transitToAirport') : 'Transit to the airport');
  const summaryCard = details ? routeSummaryMarkup(details) : '';
  return `<section class="d-card transit-card"><header><strong>${esc(title)}</strong><small>${esc(ui.viewOnly ? viewText('optionsCount', { n: options.length }) : plural(options.length, 'option', 'options'))}</small></header>
    ${summaryCard}<div class="option-list">${options.map(option => optionMarkup(option, stop, day)).join('')}</div></section>`;
}

function optionWindow(stop, day, option) {
  const result = transitWindow(day, stop, option);
  if (!result) return '';
  if (result.direction === 'outbound') {
    return ui.viewOnly
      ? viewText('optionOutbound', { departure: timeText(result.departure), arrival: timeText(result.arrival) })
      : `${timeText(result.departure)} leave home → ${timeText(result.arrival)} arrive at the airport`;
  }
  return ui.viewOnly
    ? viewText('optionReturn', { departure: timeText(result.departure), arrival: timeText(result.arrival) })
    : `${timeText(result.departure)} leave the airport → ${timeText(result.arrival)} arrive home`;
}

function optionCost(option, trip) {
  if (option.costAmount == null) return ui.viewOnly ? viewText('transitCostNotEntered') : 'Transit cost not entered';
  if (option.costAmount === 0) return ui.viewOnly ? viewText('free') : 'Free';
  const cost = optionCostRecord(option);
  const amount = costValue(cost, trip);
  if (ui.viewOnly) {
    return `${viewText('peopleTotal', { n: partySize(trip), amount: won(amount) })}${cost.basis === 'person' ? viewText('perPersonAmount', { amount: won(option.costAmount) }) : ''}`;
  }
  return `${plural(partySize(trip), 'person', 'people')} total ${won(amount)}${cost.basis === 'person' ? ` · ${won(option.costAmount)} per person` : ''}`;
}

function optionMarkup(rawOption, stop, day) {
  const option = flatOption(rawOption);
  const color = modeColor(option.mode);
  const disabled = Boolean(option.unavailable) || state.readOnly;
  const segments = option.segments.map(segment => `<i title="${esc(`${segment.mode} ${segment.minutes} min`)}" style="flex:${Math.max(1, segment.minutes)};--segment-color:${modeColor(segment.mode)}"></i>`).join('');
  const optionAria = ui.viewOnly
    ? `${option.mode} ${viewText('minutes', { n: option.minutes })}${option.picked ? `, ${viewText('selectedAria')}` : ''}`
    : `${option.mode} ${option.minutes} min${option.picked ? ', selected' : ''}`;
  return `<article class="option-card${option.picked ? ' picked' : ''}${option.unavailable ? ' unavailable' : ''}" aria-label="${esc(optionAria)}">
      ${option.unavailable ? `<div class="unavailable-reason">${esc(ui.viewOnly ? `${viewText('unavailable')} · ${option.unavailable}` : `Unavailable · ${option.unavailable}`)}</div>` : ''}
      <div class="option-top"><span class="option-icon" style="--mode-color:${color}" aria-hidden="true">${modeGlyph(option.mode)}</span>
        <span class="option-heading"><strong>${esc(option.mode)}</strong><span class="option-time">${esc(optionWindow(stop, day, option) || option.why || (ui.viewOnly ? viewText('checkTravelTime') : 'Check travel time'))}</span></span>
        ${option.picked ? `<span class="option-picked">${esc(ui.viewOnly ? viewText('selectedOption') : '✓ Selected')}</span>` : option.unavailable || ui.viewOnly ? '' : `<button type="button" class="option-pick" data-action="pick-transit" data-key="${esc(stop.key)}" data-option-id="${esc(option.id)}" ${disabled ? 'disabled' : ''}>Choose this</button>`}
      </div>
      <div class="option-time-total">${Number(option.minutes)}<small>${esc(ui.viewOnly ? viewText('totalTravelTime') : 'min · total travel time')}</small></div>
      <div class="option-cost">${esc(optionCost(option, state.trip))}</div>
      ${option.why ? `<p class="option-why">${esc(option.why)}</p>` : ''}
      ${segments ? `<div class="option-segments" role="img" aria-label="${esc(ui.viewOnly ? option.segments.map(segment => `${segment.mode} ${viewText('minutes', { n: segment.minutes })}`).join(', ') : option.segments.map(segment => `${segment.mode} ${segment.minutes} min`).join(', '))}">${segments}</div>` : ''}
      ${option.pros.length || option.cons.length ? `<div class="tags">${option.pros.map(item => `<span class="tag">${esc(item)}</span>`).join('')}${option.cons.map(item => `<span class="tag bad">${esc(item)}</span>`).join('')}</div>` : ''}
    </article>`;
}

function routeSummaryMarkup(details) {
  const bar = details.segments.map(segment => `<i class="${esc(segment.kind)}" style="width:${segment.percent}%" title="${esc(`${segment.minutes} min`)}"></i>`).join('');
  if (ui.viewOnly) {
    return `<div class="route-sum">
      <div class="route-top"><div><small>${esc(viewText(details.direction === 'outbound' ? 'homeDoorToLodging' : 'airportToHomeDoor'))}</small><b class="route-big">${esc(viewText('hoursMinutes', { h: Math.floor(details.minutes / 60), m: details.minutes % 60 }))}</b></div><div class="route-cost"><small>${esc(viewText('transitCost', { n: partySize(state.trip) }))}</small>${won(details.transportCost)}</div></div>
      <div class="route-bar" aria-hidden="true">${bar}</div>
      <div class="route-legend"><span><i class="dot"></i>${esc(viewText('routeTravel', { n: details.transportMinutes }))}</span><span><i class="dot wait"></i>${esc(viewText('routeWaiting', { n: details.waitingMinutes }))}</span><span><i class="dot flight"></i>${esc(viewText('routeFlight', { n: details.flightMinutes }))}</span></div>
    </div>`;
  }
  return `<div class="route-sum">
      <div class="route-top"><div><small>${esc(details.direction === 'outbound' ? 'Home door → lodging' : 'Airport → home door')}</small><b class="route-big">${Math.floor(details.minutes / 60)} h ${details.minutes % 60} min</b></div><div class="route-cost"><small>Transit cost · ${plural(partySize(state.trip), 'person', 'people')}</small>${won(details.transportCost)}</div></div>
      <div class="route-bar" aria-hidden="true">${bar}</div>
      <div class="route-legend"><span><i class="dot"></i>Travel ${details.transportMinutes} min</span><span><i class="dot wait"></i>Waiting ${details.waitingMinutes} min</span><span><i class="dot flight"></i>Flight ${details.flightMinutes} min</span></div>
    </div>`;
}

// Who paid an amount. Saved on Enter or when the field loses focus (onChange); the travelers' names are offered as suggestions.
function paidByRow(stop) {
  const disabled = state.readOnly ? 'disabled' : '';
  const names = (state.trip?.companions || []).map(person => person.name).filter(Boolean);
  return `<div class="edit-row"><label class="edit-field paid-field"><span class="paid-label">Paid by</span><input class="paid-input" type="text" maxlength="20" list="paid-names" value="${esc(stop.paidBy || '')}" placeholder="Not paid yet" data-paid-by data-key="${esc(stop.key)}" data-focus-id="${esc(`paid-${stop.key}`)}" data-draft="${esc(`paid:${state.trip?.id}:${stop.key}`)}" ${disabled}></label><datalist id="paid-names">${names.map(name => `<option value="${esc(name)}"></option>`).join('')}</datalist></div>`;
}

// Who shares a cost, under the payer line. Only a cost above zero has someone to share it; everyone is on by default.
function splitRow(stop) {
  const roster = rosterOf(state.trip);
  if (ui.viewOnly || !roster.length || !(costValue(stop.cost, state.trip) > 0)) return '';
  const shares = stop.splitAmong ?? roster;
  const disabled = state.readOnly ? 'disabled' : '';
  return `<div class="edit-row settle-split"><span class="paid-label">Split among</span><div class="chips" role="group" aria-label="Split among">${roster.map(name => `<button type="button" class="settle-chip" data-action="split-toggle" data-key="${esc(stop.key)}" data-p="${esc(name)}" data-focus-id="${esc(`split-${stop.key}-${name}`)}" aria-pressed="${shares.includes(name)}" ${disabled}>${esc(name)}</button>`).join('')}</div></div>`;
}

function editorMarkup(stop, date) {
  const disabled = state.readOnly ? 'disabled' : '';
  const cost = stop.cost;
  const costState = !cost ? 'none' : cost.amount == null ? 'missing' : cost.amount === 0 ? 'free' : 'amount';
  const currentAmount = cost?.amount ?? '';
  const currentBasis = cost?.basis === 'person' ? STORED.basis.person : STORED.basis.total;
  const currentCategory = cost?.category || STORED.category.other;
  const hasConfirm = ui.removeConfirm === stop.key;
  const day = itemForDate(date);
  const index = (day?.stops || []).findIndex(item => item.key === stop.key);
  const count = day?.stops?.length || 0;
  const timeEditable = stop.start < 1440 && stop.kind !== STORED.kind.flight;
  const stayEditable = ![STORED.kind.home, STORED.kind.flight].includes(stop.kind);
  return `<section class="d-card editor" aria-label="${esc(`Edit ${stop.name}`)}"><header><strong>Edit this stop</strong></header>
      <div class="edit-box">
      <div class="edit-row">
        ${timeEditable ? `<label class="edit-field">Time <input type="time" step="300" value="${esc(timeText(stop.start))}" data-edit="start" data-key="${esc(stop.key)}" data-date="${esc(date)}" ${disabled}></label>` : `<span class="edit-field">Time <b>${esc(timeText(stop.start))}</b></span>`}
        <label class="lock-toggle"><input type="checkbox" data-edit="lock" data-key="${esc(stop.key)}" ${stop.lock ? 'checked' : ''} ${disabled}> 🔒 Lock time</label>
        ${stayEditable ? `<label class="edit-field">Stay <input type="number" min="0" max="1440" step="5" value="${Number(stop.duration || 0)}" data-edit="duration" data-key="${esc(stop.key)}" ${disabled}> min</label>` : ''}
      </div>
      <div class="edit-row">
        <label class="edit-field">Cost <select data-cost-part="state" data-key="${esc(stop.key)}" ${disabled}>
          <option value="none" ${costState === 'none' ? 'selected' : ''}>None</option><option value="missing" ${costState === 'missing' ? 'selected' : ''}>Not entered</option><option value="free" ${costState === 'free' ? 'selected' : ''}>Free</option><option value="amount" ${costState === 'amount' ? 'selected' : ''}>Amount</option>
        </select></label>
        ${costState === 'amount' ? `<label class="edit-field">Amount <input type="number" min="0" max="100000000" step="1000" value="${esc(currentAmount)}" data-cost-part="amount" data-key="${esc(stop.key)}" ${disabled}></label>
        <label class="edit-field"><select aria-label="Cost basis" data-cost-part="basis" data-key="${esc(stop.key)}" ${disabled}>${optionsMarkup('basis', BASIS_VALUES, currentBasis)}</select></label>` : ''}
        <label class="edit-field">Category <select data-cost-part="category" data-key="${esc(stop.key)}" ${disabled}>${optionsMarkup('category', CATEGORY_VALUES, currentCategory)}</select></label>
      </div>
      ${costState === 'amount' ? paidByRow(stop) + splitRow(stop) : ''}
      <div class="edit-row"><label class="edit-field" style="flex:1;min-width:0">Note <input class="note-input" type="text" maxlength="200" value="${esc(stop.note || '')}" data-edit="note" data-key="${esc(stop.key)}" ${disabled}></label></div>
      <div class="edit-actions">
        <button type="button" class="btn small" data-action="move-stop" data-key="${esc(stop.key)}" data-date="${esc(date)}" data-index="${Math.max(0, index - 1)}" ${disabled || index <= 0 ? 'disabled' : ''}>↑ Up</button>
        <button type="button" class="btn small" data-action="move-stop" data-key="${esc(stop.key)}" data-date="${esc(date)}" data-index="${Math.min(count - 1, index + 1)}" ${disabled || index < 0 || index >= count - 1 ? 'disabled' : ''}>↓ Down</button>
        ${hasConfirm
          ? `<button type="button" class="btn danger small" data-action="remove-stop" data-key="${esc(stop.key)}" ${disabled}>Confirm remove</button><button type="button" class="btn quiet small" data-action="cancel-remove">Cancel</button>`
          : `<button type="button" class="btn danger small" data-action="confirm-remove" data-key="${esc(stop.key)}" ${disabled}>Remove</button>`}
      </div>
      ${state.readOnly ? '<span class="muted">This document is read-only.</span>' : ''}
      </div></section>`;
}

function scheduleMarkup() {
  const trip = state.trip;
  const days = trip.days || [];
  const canReturnToHighlights = ui.returnView === 'highlights' && ui.highlightReturn?.tripId === trip.id;
  const back = canReturnToHighlights ? '<div class="back-bar"><button type="button" class="btn small" data-action="back-view">← Back</button></div>' : '';
  const list = `<div class="sched-list" data-scroll="schedule-list">${back}${days.length ? days.map(dayMarkup).join('') : `<div class="empty-inline"><h2>${esc(ui.viewOnly ? viewText('datesNotSet') : 'Dates not set')}</h2>${ui.viewOnly ? '' : '<p>Save your ideas in Notes first. Open Trip details to confirm dates, then add stops.</p>'}</div>`}${extrasMarkup()}${planningMarkup()}</div>`;
  if (isNarrow()) return `<div class="sched narrow" data-scroll="schedule-scroll">${list}</div>`;
  const selected = itemForKey(ui.selectedKey);
  const side = selected
    ? `<div class="sched-side" data-scroll="schedule-side">${detailMarkup(selected.stop, selected.day?.date || 'extras', !selected.day)}</div>`
    : `<div class="sched-side"><div class="empty-inline"><h2>${esc(ui.viewOnly ? viewText('pickStop') : 'Pick a stop')}</h2><p>${esc(ui.viewOnly ? viewText('pickStopHint') : 'Select a stop to see its photo, times, packing list and place.')}</p></div></div>`;
  return `<div class="sched">${list}${side}</div>`;
}

function planningMarkup() {
  const trip = state.trip;
  if (ui.viewOnly) {
    return `<section class="planning-card" aria-label="${esc(viewText('notes'))}"><h3>${esc(viewText('notes'))}</h3>${trip.notes?.length ? `<ul>${trip.notes.map(note => `<li>${esc(note)}</li>`).join('')}</ul>` : `<p class="muted">${esc(viewText('noNotes'))}</p>`}</section>`;
  }
  const disabled = state.readOnly || ui.saving ? 'disabled' : '';
  return `<section class="planning-card" aria-label="Plan details">
    <div class="planning-actions"><button class="btn small" data-action="open-plan" data-panel="details" ${disabled}>Trip details</button><button class="btn small" data-action="open-plan" data-panel="notes" ${disabled}>Notes</button><button class="btn small primary" data-action="open-plan" data-panel="stop" ${disabled} ${trip.draft ? 'disabled' : ''}>＋ Add stop</button></div>
    <h3>Notes</h3>${trip.notes?.length ? `<ul>${trip.notes.map(note => `<li>${esc(note)}</li>`).join('')}</ul>` : '<p class="muted">Keep pickup order, meals and unknown times here.</p>'}
  </section>`;
}

// ---------- map ----------

// The stops the map shows: one day, or every day plus the bookings when all days are shown. Bookings have no travel
// line, so they are never joined to a day's stops. Numbers match the order of the schedule, including unlocated stops.
function mapModel() {
  const dayKey = ui.mapDay === 'all' ? null : ui.mapDay;
  const days = (state.trip?.days || []).filter(day => !dayKey || day.date === dayKey);
  const extras = dayKey ? [] : (state.trip?.extras || []);
  const points = [
    ...days.flatMap(day => day.stops.map((stop, index) => ({ stop, date: day.date, ordinal: index + 1 }))).filter(item => hasPoint(item.stop)),
    ...extras.filter(hasPoint).map(stop => ({ stop, date: 'extras', ordinal: null })),
  ];
  const segments = days.flatMap(day => daySegments(day.stops, ui.viewOnly ? n => viewText('minutes', { n }) : undefined, ui.viewOnly ? viewText('travelWord') : 'Travel'));
  return { dayKey, days, extras, points, segments };
}

// "Set on map" and "Move pin" place a pin by clicking the tiles. The sketch has no tiles to click, so no such button is drawn.
function canLocate() {
  return !state.readOnly && !ui.viewOnly && ui.map.mode !== 'sketch';
}

// The one notice of the sketch (copy unchanged). It is part of the map markup, in the note row, and only while the map is a sketch.
const SKETCH_NOTICE = 'Map tiles unavailable (refused or offline) — showing a sketch. Pins, lines and times are unchanged.';

function mapMarkup() {
  const trip = state.trip;
  const { dayKey } = mapModel();
  const sketch = ui.map.mode === 'sketch';
  const located = allStops(trip).filter(hasPoint).length;
  const total = allStops(trip).length;
  const dayChips = mapDayOptions().map(([value, label]) => `<button type="button" data-action="map-day" data-day="${esc(value)}" aria-pressed="${(ui.mapDay || 'all') === value}">${esc(label)}</button>`).join('');
  const banner = ui.locate ? locateBannerMarkup() : '';
  const empty = !located && !ui.locate ? `<div class="map-empty"><div><h3>${esc(ui.viewOnly ? viewText('noStopsOnMap') : 'No stops on the map yet')}</h3>${emptyMapHint(sketch)}</div></div>` : '';
  const note = ui.viewOnly
    ? viewText(dayKey ? 'straightLines' : 'pickDayTimes')
    : dayKey ? 'Straight lines between stops · times from your plan, not road routing' : 'Pick a day to see travel times · straight lines, not road routing';
  // The notice is not drawn over the locate banner, which already says the same.
  const notice = sketch && !ui.viewOnly && !ui.locate ? `<span class="tile-warn" role="status">${esc(SKETCH_NOTICE)}</span>` : '';
  const routes = (dayKey ? trip.days.filter(day => day.date === dayKey) : trip.days).map(day => routeDayMarkup(day)).join('');
  const selected = itemForKey(ui.selectedKey);
  const selectedWhen = selected ? (ui.viewOnly
    ? (selected.day ? viewText('selectedStop', { date: shortDate(selected.day.date), time: timeText(selected.stop.start) }) : viewText('selectedLodging'))
    : `Selected · ${selected.day ? shortDate(selected.day.date) : 'Lodging'} ${selected.day ? timeText(selected.stop.start) : ''}`) : '';
  const selectedCard = selected ? `<div class="sel-card"><span class="k">${esc(selectedWhen)}</span><h4>${esc(selected.stop.name)}</h4>${selected.stop.note ? `<p>${esc(selected.stop.note)}</p>` : ''}<div class="route-actions">${googleButton(selected.stop)}${!canLocate() ? '' :`<button type="button" class="btn small${hasPoint(selected.stop) ? '' : ' primary'}" data-action="start-locate" data-key="${esc(selected.stop.key)}">${hasPoint(selected.stop) ? 'Move pin' : 'Set on map'}</button>`}</div></div>` : '';
  return `<div class="map-view" data-scroll="map-side">
      <div class="mapview">
        <div class="map-frame${ui.locate ? ' locating' : ''}${sketch ? ' no-tiles' : ''}" data-map-frame>
          <div class="map-world"><div class="map-tiles"></div><svg class="map-lines" aria-hidden="true"></svg><div class="map-labels"></div><div class="map-pins"></div></div>
          <div class="map-ctl"><button type="button" data-action="map-zoom" data-zoom="1" aria-label="${esc(ui.viewOnly ? viewText('zoomIn') : 'Zoom in')}">+</button><button type="button" data-action="map-zoom" data-zoom="-1" aria-label="${esc(ui.viewOnly ? viewText('zoomOut') : 'Zoom out')}">−</button><button type="button" data-action="map-fit" aria-label="${esc(ui.viewOnly ? viewText('fitStops') : 'Fit all stops')}"><svg class="icon" aria-hidden="true"><use href="#i-fit"/></svg></button></div>
          <div class="map-days" role="group" aria-label="${esc(ui.viewOnly ? viewText('dayGroup') : 'Day')}">${dayChips}</div>
          ${banner}${empty}
          <div class="map-foot"><span class="map-note">${esc(note)}</span>${notice}</div>
          ${ui.viewOnly || sketch ? '' : '<span class="map-attr">© OpenStreetMap contributors</span>'}
        </div>
        <aside class="route" aria-label="${esc(ui.viewOnly ? viewText('stopsAndTravel') : 'Stops and travel')}">
          <div class="route-head"><strong>${esc(ui.viewOnly ? viewText('stopsOnMap') : 'Stops on map')}</strong><small>${esc(ui.viewOnly ? viewText('located', { n: located, total }) : `${located}/${total} located`)}</small></div>
          ${selectedCard}${routes}
        </aside>
      </div>
    </div>`;
}

// The hint of an empty map. With the tiles blocked "Set on map" is not drawn: the fixed window points to the location entry of a
// stop's detail, and the desktop window shows no hint, as before.
function emptyMapHint(sketch) {
  if (ui.viewOnly || (sketch && !ui.fixedRef)) return '';
  if (sketch) return '<p class="muted">Open a stop and enter its location under Place.</p>';
  if (ui.fixedRef) return '<p class="muted">Pick “Set on map” beside a stop.</p>';
  return '<p class="muted">Pick “Set on map” beside a stop, or ask in the chat to place stops from a map or search.</p>';
}

function locateBannerMarkup() {
  const stop = itemForKey(ui.locate.key)?.stop;
  const name = stop?.name || 'this stop';
  if (ui.map.mode === 'sketch') {
    const help = ui.fixedRef ? '' : ' Ask in the chat to set its coordinates.';
    return `<div class="map-banner">Map tiles are unavailable, so a pin cannot be placed by clicking.${help}<button type="button" class="btn small" data-action="cancel-locate">Close</button></div>`;
  }
  if (ui.locate.point) {
    return `<div class="map-banner">Place “${esc(name)}” here?<button type="button" class="btn small primary" data-action="save-locate">Save</button><button type="button" class="btn small" data-action="redo-locate">Pick again</button><button type="button" class="btn small" data-action="cancel-locate">Cancel</button></div>`;
  }
  return `<div class="map-banner">Click the map to place “${esc(name)}”<button type="button" class="btn small" data-action="cancel-locate">Cancel</button></div>`;
}

function routeDayMarkup(day) {
  const located = day.stops.filter(hasPoint).length;
  const legMinutes = day.stops.reduce((total, stop) => total + (Number(stop.leg?.minutes) || 0), 0);
  const items = day.stops.map((stop, index) => {
    const mode = label('mode', stop.leg?.mode) || (ui.viewOnly ? viewText('travelWord') : 'Travel');
    const leg = stop.leg && index > 0 ? `<div class="rleg${hasPoint(stop) ? '' : ' gap'}">${esc(mode)}${stop.leg.minutes ? esc(ui.viewOnly ? ` ${viewText('minutes', { n: stop.leg.minutes })}` : ` ${stop.leg.minutes} min`) : ''}</div>` : '';
    const point = hasPoint(stop);
    const current = ui.selectedKey === stop.key;
    return `${leg}<div class="ritem${current ? ' current' : ''}"><button type="button" class="ritem-main" data-action="select-stop" data-key="${esc(stop.key)}" data-date="${esc(day.date)}" aria-current="${current}"><span class="num ${point ? '' : 'off'}">${index + 1}</span><span class="rtext"><span class="rn">${stop.lock ? '🔒 ' : ''}${esc(stop.name)}</span><span class="rt">${esc(timeText(stop.start))}${point ? '' : esc(ui.viewOnly ? viewText('noLocationSuffix') : ' · No location')}</span></span></button>${point || !canLocate() ? '' :`<button type="button" class="btn small" data-action="start-locate" data-key="${esc(stop.key)}">Set on map</button>`}</div>`;
  }).join('');
  const routeSummary = ui.viewOnly
    ? viewText('travelOnMap', { minutes: legMinutes, n: located, total: day.stops.length })
    : `Travel ${legMinutes} min · ${located}/${day.stops.length} on map`;
  return `<section class="route-day"><h3>${esc(shortDate(day.date))}<small>${esc(routeSummary)}</small></h3><div class="rlist">${items || `<p class="muted">${esc(ui.viewOnly ? viewText('noStops') : 'No stops yet.')}</p>`}</div></section>`;
}

// Tiles are fetched by the screen with fetch() and shown from blob: URLs. Outside addresses are never image sources.
const tileCache = new Map();

// The tile service answers a refused request with HTTP 200 and a picture that says "Access blocked". That picture is
// recognised by its size and digest and counted as a failed tile, so the sketch is shown. Nothing here changes the request.
const BLOCKED_TILE = { size: 6987, sha256: 'b02c44252dac5a5e820ecef1e9bf9200e9407c042df668a466a1aa81a9ecca7a' };

async function isBlockedTile(blob) {
  if (blob.size !== BLOCKED_TILE.size) return false;
  if (!globalThis.crypto?.subtle) return true;
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('') === BLOCKED_TILE.sha256;
}

function loadTile(z, x, y) {
  const key = `${z}/${x}/${y}`;
  if (tileCache.has(key)) return tileCache.get(key);
  const entry = { status: 'loading', url: null };
  tileCache.set(key, entry);
  if (tileCache.size > 400) tileCache.delete(tileCache.keys().next().value);
  fetch(TILE_URL(z, x, y), { mode: 'cors', credentials: 'omit' })
    .then(response => {
      if (!response.ok) throw new Error(`tile ${response.status}`);
      return response.blob();
    })
    .then(async blob => {
      if (await isBlockedTile(blob)) throw new Error('tile service refused this app');
      entry.url = URL.createObjectURL(blob);
      entry.status = 'ok';
    })
    .catch(() => {
      entry.status = 'fail';
    })
    .finally(() => paintMapSoon());
  return entry;
}

// Once every tile of a view failed, this window asks for no new tile until Refresh: a zoom or a day change then stays in the
// sketch. A tile that is already in the cache is still used, and so is a tile still on its way.
function tileFor(z, x, y) {
  if (ui.map.refused && !tileCache.has(`${z}/${x}/${y}`)) return { status: 'fail', url: null };
  return loadTile(z, x, y);
}

// Refresh asks for the tiles once more: the failed ones are forgotten, and so is the refusal of this window.
function forgetTileFailures() {
  ui.map.refused = false;
  for (const [key, entry] of tileCache) if (entry.status === 'fail') tileCache.delete(key);
}

let paintTimer = 0;
function paintMapSoon() {
  clearTimeout(paintTimer);
  paintTimer = setTimeout(paintMap, 30);
}

function mapFrame() {
  return root.querySelector('[data-map-frame]');
}

function ensureMapView(frame, points) {
  const sig = `${ui.mapDay}|${points.map(item => `${item.stop.lat},${item.stop.lng}`).join('|')}|${frame.clientWidth}x${frame.clientHeight}`;
  if (ui.map.sig === sig) return;
  const view = fitView(points.map(item => [item.stop.lat, item.stop.lng]), frame.clientWidth, frame.clientHeight);
  Object.assign(ui.map, { zoom: view.zoom, cx: view.cx, cy: view.cy, sig });
}

function paintMap() {
  const frame = mapFrame();
  if (!frame || !frame.clientWidth || !frame.clientHeight || !state.trip) return;
  const { dayKey, points, segments } = mapModel();
  ensureMapView(frame, points);
  const width = frame.clientWidth;
  const height = frame.clientHeight;
  const { zoom, cx, cy } = ui.map;
  // The view asks for no tiles: the points and lines are drawn as a sketch on a plain background.
  const keys = ui.viewOnly ? null : tileKeysForView(cx, cy, zoom, width, height);
  const tiles = keys ? keys.map(item => ({ ...item, entry: tileFor(item.z, item.x, item.y) })) : null;
  let mode = ui.map.mode;
  if (!tiles) mode = 'sketch';
  else {
    const statuses = tiles.map(item => item.entry.status);
    if (statuses.length && statuses.every(status => status === 'fail')) {
      mode = 'sketch';
      ui.map.refused = true;
    } else if (statuses.some(status => status === 'ok')) mode = 'tiles';
  }
  // The controls and the notice depend on the mode, so a change of mode is drawn by one redraw; that redraw paints again.
  if (mode !== ui.map.mode) {
    ui.map.mode = mode;
    render();
    return;
  }
  frame.classList.toggle('no-tiles', mode === 'sketch');
  // The sketch keeps its stops above the note row and the notice, so neither covers a pin or a leg label.
  const foot = frame.querySelector('.map-foot');
  const bottom = mode === 'sketch' && foot && frame.querySelector('.tile-warn') ? Math.max(34, foot.offsetHeight + 24) : 34;
  const sketch = mode === 'sketch'
    ? new Map(sketchProjection(points.map(item => ({ key: item.stop.key, lat: item.stop.lat, lng: item.stop.lng })), width, height, 34, bottom).map(item => [item.key, item]))
    : null;
  const left = cx - width / 2;
  const top = cy - height / 2;
  const place = (lat, lng, key) => {
    if (sketch) {
      const spot = sketch.get(key);
      return spot ? { x: spot.x, y: spot.y } : { x: width / 2, y: height / 2 };
    }
    const [wx, wy] = worldPoint(lat, lng, zoom);
    return { x: wx - left, y: wy - top };
  };
  frame.querySelector('.map-tiles').innerHTML = tiles && ui.map.mode === 'tiles'
    ? tiles.filter(item => item.entry.status === 'ok').map(item => `<img alt="" draggable="false" src="${esc(item.entry.url)}" style="left:${Math.round(item.left)}px;top:${Math.round(item.top)}px">`).join('')
    : '';
  const seen = new Map();
  const placed = points.map(item => {
    const spot = place(item.stop.lat, item.stop.lng, item.stop.key);
    const coordinate = `${item.stop.lat},${item.stop.lng}`;
    const count = seen.get(coordinate) || 0;
    seen.set(coordinate, count + 1);
    return { ...item, x: spot.x + count * 26, y: spot.y };
  });
  const byKey = new Map(placed.map(item => [item.stop.key, item]));
  const lines = [];
  const labels = [];
  for (const segment of segments) {
    const from = byKey.get(segment.from);
    const to = byKey.get(segment.to);
    if (!from || !to) continue;
    lines.push(`<line x1="${from.x}" y1="${from.y}" x2="${to.x}" y2="${to.y}" class="route-line${segment.dashed ? ' dashed' : ''}"/>`);
    if (dayKey && segment.label) labels.push(`<span class="leg-label" style="left:${(from.x + to.x) / 2}px;top:${(from.y + to.y) / 2}px">${esc(segment.label.text)}</span>`);
  }
  const svg = frame.querySelector('.map-lines');
  svg.setAttribute('width', width);
  svg.setAttribute('height', height);
  svg.innerHTML = lines.join('');
  frame.querySelector('.map-labels').innerHTML = labels.join('');
  const pins = placed.map(item => {
    const selected = ui.selectedKey === item.stop.key;
    const badge = item.ordinal == null ? '★' : item.ordinal;
    const name = item.ordinal == null ? item.stop.name : `${item.ordinal}. ${item.stop.name}`;
    return `<button type="button" class="pin${selected ? ' sel' : ''}${item.stop.lock ? ' locked' : ''}${item.ordinal == null ? ' extra' : ''}" style="left:${Math.round(item.x)}px;top:${Math.round(item.y)}px" data-action="select-stop" data-key="${esc(item.stop.key)}" data-date="${esc(item.date)}" aria-label="${esc(`${name}${item.stop.lock ? (ui.viewOnly ? ` (${viewText('locked')})` : ' (locked)') : ''}`)}"><span class="head">${esc(badge)}</span><span class="tip"></span>${selected ? `<span class="lbl">${esc(item.stop.name)}</span>` : ''}</button>`;
  });
  if (ui.locate?.point && !sketch) {
    const spot = place(ui.locate.point[0], ui.locate.point[1], '__pending');
    pins.push(`<span class="pin pending" style="left:${Math.round(spot.x)}px;top:${Math.round(spot.y)}px"><span class="head">?</span><span class="tip"></span></span>`);
  }
  frame.querySelector('.map-pins').innerHTML = pins.join('');
}

function mapPointerDown(event) {
  const frame = event.target.closest?.('[data-map-frame]');
  if (!frame || event.target.closest('button,.map-days,.map-ctl,.map-banner,.pin')) return;
  ui.drag = { x: event.clientX, y: event.clientY, moved: false, frame };
  frame.setPointerCapture?.(event.pointerId);
}

function mapPointerMove(event) {
  const drag = ui.drag;
  if (!drag) return;
  const dx = event.clientX - drag.x;
  const dy = event.clientY - drag.y;
  if (Math.abs(dx) + Math.abs(dy) > 4) {
    drag.moved = true;
    drag.frame.classList.add('dragging');
    drag.frame.querySelector('.map-world').style.transform = `translate(${dx}px,${dy}px)`;
  }
}

function mapPointerUp(event) {
  const drag = ui.drag;
  if (!drag) return;
  ui.drag = null;
  drag.frame.classList.remove('dragging');
  drag.frame.querySelector('.map-world').style.transform = '';
  if (drag.moved) {
    ui.map.cx -= event.clientX - drag.x;
    ui.map.cy -= event.clientY - drag.y;
    paintMap();
    return;
  }
  if (ui.locate && !ui.locate.point && ui.map.mode === 'tiles') {
    const rect = drag.frame.getBoundingClientRect();
    const left = ui.map.cx - drag.frame.clientWidth / 2;
    const top = ui.map.cy - drag.frame.clientHeight / 2;
    ui.locate.point = latLngOf(left + event.clientX - rect.left, top + event.clientY - rect.top, ui.map.zoom).map(value => Number(value.toFixed(6)));
    render();
  }
}

function zoomMap(delta) {
  const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, ui.map.zoom + delta));
  if (next === ui.map.zoom) return;
  const factor = 2 ** (next - ui.map.zoom);
  ui.map.cx *= factor;
  ui.map.cy *= factor;
  ui.map.zoom = next;
  paintMap();
}

function fitMap() {
  ui.map.sig = '';
  paintMap();
}

// ---------- preparation list ----------

// The line under an item's text: only what the item has. A link to a removed stop says so.
function linkedStopName(item) {
  const stop = allStops(state.trip).find(entry => entry.key === item.stopKey);
  return stop?.name || item.stopName || '';
}

function prepMeta(item) {
  const parts = [];
  if (item.mart) parts.push(`<span class="mart-tag">${esc(ui.viewOnly ? viewText('mart') : 'Mart')}</span>`);
  if (item.owner) parts.push(`<span>${esc(item.owner)}</span>`);
  if (item.linkLost) parts.push(`<span class="lost">${esc(ui.viewOnly ? viewText('linkedStopRemoved') : 'Linked stop removed')}</span>`);
  else if (linkedStopName(item)) parts.push(`<span>${esc(linkedStopName(item))}</span>`);
  return parts.length ? `<span class="meta">${parts.join('<span class="sep" aria-hidden="true">·</span>')}</span>` : '';
}

// Name, Mart, Owner, Linked stop and Remove: the controls that used to sit on every row. Only the open row shows them.
function prepEditor(item) {
  const index = item.index;
  return `<div class="edit">
      <label class="edit-row"><span class="edit-k">Name</span><input class="name-input" type="text" maxlength="200" value="${esc(item.text)}" aria-label="Name of ${esc(item.text)}" data-name-index="${index}" data-focus-id="name-${index}" data-draft="name:${index}"></label>
      <div class="edit-row"><button type="button" class="chip-toggle${item.mart ? ' on' : ''}" data-action="toggle-mart" data-index="${index}" data-focus-id="mart-${index}" aria-pressed="${item.mart}">Mart</button></div>
      <label class="edit-row"><span class="edit-k">Owner</span><input class="owner-input" type="text" maxlength="20" list="owner-names" value="${esc(item.owner || '')}" placeholder="Owner" aria-label="Owner of ${esc(item.text)}" data-owner-index="${index}" data-focus-id="owner-${index}" data-draft="owner:${index}"></label>
      <label class="edit-row"><span class="edit-k">Linked stop</span><select class="link-select" aria-label="Linked stop for ${esc(item.text)}" data-link-index="${index}" data-focus-id="link-${index}"><option value="">No stop</option>${stopOptions(item.stopKey)}</select></label>
      <div class="edit-row"><button type="button" class="btn small danger" data-action="remove-item" data-index="${index}" data-focus-id="del-${index}" aria-label="Remove ${esc(item.text)}">Remove</button></div>
    </div>`;
}

function prepRow(item, showGrip) {
  const open = ui.prepOpen === item.index && !state.readOnly;
  const readOnlyAttr = state.readOnly ? 'disabled' : '';
  // The text and its line are a second tap target for the same check. A read-only list has none.
  const textAction = state.readOnly ? '' : ` data-action="toggle-check" data-index="${item.index}"`;
  const grip = showGrip ? `<button type="button" class="grip" data-reorder="item" data-index="${item.index}" data-focus-id="handle-${item.index}" aria-label="Reorder ${esc(item.text)}" ${ui.saving ? 'disabled' : ''}><svg class="icon" aria-hidden="true"><use href="#i-grip"/></svg></button>` : '';
  return `<li class="item${item.checked ? ' done' : ''}${open ? ' open' : ''}" data-row-index="${item.index}">
      <div class="item-main">
        <button type="button" class="cb" role="checkbox" aria-checked="${item.checked}" aria-label="${esc(item.text)}" data-action="toggle-check" data-index="${item.index}" data-focus-id="check-${item.index}" ${readOnlyAttr}><span class="mark" aria-hidden="true">${item.checked ? '✓' : ''}</span></button>
        <span class="tx"${textAction}><span class="name">${esc(item.text)}</span>${prepMeta(item)}</span>
        ${grip}
        <button type="button" class="more" data-action="toggle-more" data-index="${item.index}" data-focus-id="more-${item.index}" aria-expanded="${open}" aria-label="Options for ${esc(item.text)}" ${readOnlyAttr}>⋯</button>
      </div>
      ${open ? prepEditor(item) : ''}
    </li>`;
}

// Ends the open editor. Owner text typed but not saved goes with it, so the next editor never shows it.
function closePrepEditor() {
  ui.prepOpen = null;
  for (const key of Object.keys(ui.drafts)) if (key.startsWith('owner:') || key.startsWith('name:')) delete ui.drafts[key];
}

function stopOptions(selectedKey) {
  return allStops(state.trip).map(stop => `<option value="${esc(stop.key)}"${stop.key === selectedKey ? ' selected' : ''}>${esc(stop.date === 'extras' ? 'Booking' : shortDate(stop.date))} ${esc(stop.date === 'extras' ? '' : timeText(stop.start))} ${esc(stop.name)}</option>`).join('');
}

function owners() {
  return [...new Set((state.trip?.checklist || []).map(item => item.owner).filter(Boolean))];
}

// The view's packing row: the same text, mart, owner and linked stop, with no control to change any of them.
function prepViewRow(item) {
  return `<li class="item${item.checked ? ' done' : ''}">
      <div class="item-main">
        <span class="cb" role="img" aria-label="${esc(item.checked ? viewText('packed') : viewText('notPacked'))}"><span class="mark" aria-hidden="true">${item.checked ? '✓' : ''}</span></span>
        <span class="tx"><span class="name">${esc(item.text)}</span>${prepMeta(item)}</span>
      </div>
    </li>`;
}

function prepMarkup() {
  const trip = state.trip;
  // While a reorder saves, the order the person just made stays on screen.
  const checklist = ui.pendingChecklist || trip.checklist || [];
  const readOnlyAttr = state.readOnly ? 'disabled' : '';
  const progress = checklistProgress(trip);
  const filter = ui.prepFilter;
  const editable = !state.readOnly && !ui.viewOnly;
  // Grips appear only when the whole list is shown: a filter hides items, and a drop position among them would be unclear.
  const reorderable = editable && filter === 'all';
  const visible = item => filter === 'all'
    || (filter === 'left' && !item.checked)
    || (filter === 'mart' && item.mart)
    || (filter.startsWith('owner:') && item.owner === filter.slice(6));
  const filters = [
    ['all', ui.viewOnly ? viewText('all') : 'All'],
    ['left', ui.viewOnly ? viewText('leftFilter', { n: progress.total - progress.done }) : `Left ${progress.total - progress.done}`],
    ['mart', ui.viewOnly ? viewText('martFilter', { n: checklist.filter(item => item.mart && !item.checked).length }) : `Mart ${checklist.filter(item => item.mart && !item.checked).length}`],
    ...owners().map(name => [`owner:${name}`, name]),
  ].map(([value, text]) => `<button type="button" data-action="prep-filter" data-filter="${esc(value)}" aria-pressed="${filter === value}">${esc(text)}</button>`).join('');
  const groupList = packingGroups(checklist);
  // A rename whose group has gone (an agent renamed or removed it) closes quietly.
  if (ui.groupEdit && !groupList.some(group => group.name === ui.groupEdit.from)) closeGroupRename();
  const groups = groupList.map((group, groupIndex) => {
    const shown = group.items.filter(visible);
    if (filter !== 'all' && !shown.length) return '';
    const groupLabel = group.name || (ui.viewOnly ? viewText('other') : 'Other');
    const check = groupCheckState(checklist, group.name);
    const bulkText = groupCheckLabel(check, filter !== 'all');
    const bulk = ui.viewOnly ? '' : `<button type="button" class="group-check" data-action="toggle-group" data-group="${esc(group.name)}" data-focus-id="group-${groupIndex}" aria-label="${esc(bulkText)} in ${esc(groupLabel)}" ${readOnlyAttr}>${esc(bulkText)}</button>`;
    const renaming = ui.groupEdit?.from === group.name;
    const title = renaming
      ? `<input class="group-name-input" type="text" maxlength="20" value="${esc(group.name)}" placeholder="Group name" aria-label="Name of group ${esc(groupLabel)}" data-group-input data-group-from="${esc(group.name)}" data-draft="rename-group" data-focus-id="rename-group">`
      : `<strong title="${esc(groupLabel)}">${esc(groupLabel)}</strong>`;
    const rename = editable && !renaming ? `<button type="button" class="group-rename" data-action="rename-group" data-group="${esc(group.name)}" data-focus-id="rename-${groupIndex}" aria-label="Rename ${esc(groupLabel)}" ${ui.saving ? 'disabled' : ''}><svg class="icon" aria-hidden="true"><use href="#i-pencil"/></svg></button>` : '';
    const grip = reorderable ? `<button type="button" class="grip" data-reorder="group" data-group="${esc(group.name)}" data-focus-id="group-grip-${groupIndex}" aria-label="Reorder group ${esc(groupLabel)}" ${ui.saving ? 'disabled' : ''}><svg class="icon" aria-hidden="true"><use href="#i-grip"/></svg></button>` : '';
    const add = state.readOnly || ui.viewOnly ? '' : `<div class="add-row"><input type="text" maxlength="200" placeholder="+ Add to ${esc(groupLabel)} and press Enter" aria-label="Add to ${esc(groupLabel)}" data-add-group="${esc(group.name)}" data-focus-id="${esc(`add-${group.name || 'none'}`)}" data-draft="add:${esc(group.name)}"></div>`;
    return `<section class="group" data-group-name="${esc(group.name)}" aria-label="${esc(groupLabel)}"><header class="group-head">${title}<small>${check.done}/${check.total}</small>${rename}${bulk}${grip}</header>
      <ul class="items">${shown.map(item => (ui.viewOnly ? prepViewRow(item) : prepRow(item, reorderable))).join('')}</ul>${add}</section>`;
  }).join('');
  // The new-group form opens from its dashed row. With no group yet, it is the only way to start, so it stays open.
  const newOpen = ui.newGroupOpen || !groupList.length;
  const newGroup = state.readOnly || ui.viewOnly ? '' : newOpen
    ? `<section class="group new" aria-label="New group"><header class="group-head"><strong>New group</strong>${groupList.length ? '<button type="button" class="group-cancel" data-action="close-new-group" data-focus-id="new-cancel">Cancel</button>' : ''}</header>
      <div class="new-form"><input type="text" maxlength="20" placeholder="Group name, for example Cold weather" aria-label="New group name" data-draft="new-group" data-focus-id="new-group"><input type="text" maxlength="200" placeholder="First item, then press Enter" aria-label="First item of the new group" data-new-group-item data-focus-id="new-group-item" data-draft="new-group-item"></div></section>`
    : '<section class="group new"><button type="button" class="new-toggle" data-action="open-new-group" data-focus-id="new-toggle" aria-expanded="false">+ New group</button></section>';
  const empty = ui.viewOnly ? (!checklist.length ? `<p class="hint">${esc(viewText('noPacking'))}</p>` : '') : !checklist.length ? `<div class="empty"><div class="card"><div class="em">🎒</div><h3>Start the packing list</h3><p class="muted">Add one item at a time with Enter. Check items off as you pack; each change is saved at once.</p></div></div>` : '';
  return `<div class="scroll" data-scroll="prep"><div class="prep">
    <div class="prep-top"><div class="progress-card"><div class="big">${progress.done}<small>${esc(ui.viewOnly ? viewText('packedProgressTail', { total: progress.total }) : ` / ${progress.total} packed`)}</small></div><div class="pbar"><i style="width:${progress.total ? progress.done / progress.total * 100 : 0}%"></i></div></div>
      <div class="filters" aria-label="${esc(ui.viewOnly ? viewText('filter') : 'Filter')}">${filters}</div></div>
    ${editable && filter !== 'all' ? '<p class="muted small">Clear the filter to reorder.</p>' : ''}
    ${ui.liveText ? `<p class="visually-hidden" role="status">${esc(ui.liveText)}</p>` : ''}
    ${empty}
    <div class="plist">${groups}${newGroup}</div>
    ${ui.viewOnly ? '' : `<datalist id="owner-names">${owners().map(name => `<option value="${esc(name)}"></option>`).join('')}</datalist>
    <p class="muted small">Owner names are whatever you type. A linked stop follows its own id, so renames and reorders keep the link.</p>`}
  </div></div>`;
}

// ---------- packing list: names and order ----------

const DRAG_START_PX = 4;
const SCROLL_EDGE_PX = 48;

function groupRenameMessage(problem, name) {
  if (problem === 'empty') return 'Group name cannot be empty.';
  if (problem === 'too-long') return 'Group names can be up to 20 characters.';
  if (problem === 'limit') return 'Up to 10 checklist groups are supported.';
  return `A group named “${name}” already exists.`;
}

function closeGroupRename() {
  ui.groupEdit = null;
  delete ui.drafts['rename-group'];
}

function focusNode(selector) {
  root.querySelector(selector)?.focus({ preventScroll: true });
}

// Enter or leaving the field saves the item's name. An empty name brings the old one back. An unchanged name writes nothing.
async function commitItemName(field) {
  const index = Number(field.dataset.nameIndex);
  const item = (state.trip.checklist || [])[index];
  if (!item) return;
  const text = field.value.trim();
  if (text === item.text) {
    delete ui.drafts[`name:${index}`];
    return;
  }
  if (!text) {
    ui.drafts[`name:${index}`] = item.text;
    field.value = item.text;
    showToast('An item needs a name, so the old name is back.');
    return;
  }
  // The builder reads the list at its turn: a second commit of the same text (Enter, then leaving the field) writes nothing.
  const result = await run('set_checklist', () => {
    const latest = (state.trip.checklist || [])[index];
    if (!latest || latest.text === text) return SKIP;
    return { items: checklistInput(listWithChange(index, { text })) };
  });
  if (result && classifyActionResult(result).ok) delete ui.drafts[`name:${index}`];
}

// Enter or leaving the field renames the group. Esc and an unchanged name close it without a write.
async function commitGroupRename(field) {
  const from = field.dataset.groupFrom;
  const to = field.value.trim();
  if (to === from) {
    closeGroupRename();
    render();
    return;
  }
  const problem = groupRenameProblem(state.trip.checklist || [], from, to);
  if (problem) {
    showToast(groupRenameMessage(problem, to));
    return;
  }
  closeGroupRename();
  let clash = null;
  const result = await run('set_checklist', () => {
    const current = state.trip.checklist || [];
    if (!current.some(item => (item.group || '') === from)) return SKIP;
    clash = groupRenameProblem(current, from, to);
    if (clash) return SKIP;
    return { items: checklistInput(renameGroup(current, from, to)) };
  });
  if (clash) {
    showToast(groupRenameMessage(clash, to));
    return;
  }
  if (!result || !classifyActionResult(result).ok) return;
  // The "+ Add to" text typed in the old group's field goes with the group, and no other group's field gets it.
  if (Object.hasOwn(ui.drafts, `add:${from}`)) {
    ui.drafts[`add:${to}`] = ui.drafts[`add:${from}`];
    delete ui.drafts[`add:${from}`];
  }
  render();
  focusNode(`[data-focus-id="rename-${packingGroups(state.trip.checklist || []).findIndex(group => group.name === to)}"]`);
}

// One save for a reorder. The new order stays on screen while the save runs, so the row does not jump back.
// A list that changed since the drag began writes nothing and says so.
async function reorderWrite(build, startVersion, afterSave) {
  let conflict = false;
  const result = await run('set_checklist', () => {
    if (state.trip.version !== startVersion) {
      conflict = true;
      return SKIP;
    }
    const current = state.trip.checklist || [];
    const next = build(current);
    if (JSON.stringify(checklistInput(next)) === JSON.stringify(checklistInput(displayOrder(current)))) return SKIP;
    closePrepEditor();
    ui.pendingChecklist = next;
    return { items: checklistInput(next) };
  });
  ui.pendingChecklist = null;
  if (conflict) {
    showToast('The list changed while you were dragging. Nothing was moved.');
    return;
  }
  render();
  if (result && classifyActionResult(result).ok) afterSave();
}

function placeItem(group, position) {
  const place = packingGroups(state.trip.checklist || []).find(entry => entry.name === group);
  const item = place?.items[position];
  if (!item) return;
  ui.liveText = `Moved ${item.text} to ${position + 1} of ${place.items.length} in ${place.name || 'Other'}`;
  render();
  focusNode(`[data-focus-id="handle-${item.index}"]`);
}

function placeGroup(position) {
  const groups = packingGroups(state.trip.checklist || []);
  const place = groups[position];
  if (!place) return;
  ui.liveText = `Moved group ${place.name || 'Other'} to ${position + 1} of ${groups.length}`;
  render();
  focusNode(`[data-focus-id="group-grip-${position}"]`);
}

// Arrow keys move the focused grip one step. A step past the edge of its group or of the list writes nothing.
async function reorderKey(event) {
  const handle = event.target;
  const delta = event.key === 'ArrowUp' ? -1 : 1;
  if (handle.disabled || ui.reorder || ui.saving || state.readOnly || ui.viewOnly) return;
  const current = state.trip.checklist || [];
  const version = state.trip.version;
  if (handle.dataset.reorder === 'item') {
    const index = Number(handle.dataset.index);
    const step = stepItem(current, index, delta);
    if (!step) return;
    await reorderWrite(list => moveItem(list, index, step.group, step.position), version, () => placeItem(step.group, step.position));
    return;
  }
  const name = handle.dataset.group;
  const to = stepGroup(current, name, delta);
  if (to === null) return;
  await reorderWrite(list => moveGroup(list, name, to), version, () => placeGroup(to));
}

// A grip starts a drag with the primary mouse button or a touch. Nothing moves until the pointer has gone 4 px.
function reorderDown(event) {
  const handle = event.target?.closest?.('[data-reorder]');
  if (!handle || handle.disabled || ui.reorder || ui.saving || state.readOnly || ui.viewOnly) return;
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  event.preventDefault();
  handle.focus({ preventScroll: true });
  handle.setPointerCapture?.(event.pointerId);
  const kind = handle.dataset.reorder;
  ui.reorder = {
    kind,
    handle,
    row: handle.closest(kind === 'item' ? '.item' : '.group'),
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    pointerY: event.clientY,
    index: Number(handle.dataset.index),
    group: handle.dataset.group,
    startVersion: state.trip.version,
    scroller: root.querySelector('[data-scroll="prep"]'),
    startScroll: 0,
    scrollDelta: 0,
    slots: [],
    target: null,
    dragging: false,
    frame: 0,
  };
}

function reorderMove(event) {
  const drag = ui.reorder;
  if (!drag || event.pointerId !== drag.pointerId) return;
  drag.pointerY = event.clientY;
  if (!drag.dragging) {
    if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_START_PX) return;
    startDragging(drag);
  }
  placeDragged(drag);
}

function startDragging(drag) {
  drag.dragging = true;
  drag.startScroll = drag.scroller?.scrollTop ?? 0;
  drag.row.classList.add('lifting');
  root.querySelector('.plist')?.classList.add('reordering');
  drag.slots = drag.kind === 'item' ? itemSlots(drag.index) : groupSlots(drag.row);
  scrollWhileDragging(drag);
}

// Rows of every group except the dragged one, in screen order, with the rectangle they had when the drag began.
function itemSlots(index) {
  const slots = [];
  for (const section of root.querySelectorAll('.plist > .group:not(.new)')) {
    const sectionTop = section.getBoundingClientRect().top;
    const rows = [...section.querySelectorAll('.item[data-row-index]')].filter(row => Number(row.dataset.rowIndex) !== index);
    rows.forEach((el, position) => {
      const box = el.getBoundingClientRect();
      slots.push({ el, group: section.dataset.groupName, position, first: position === 0, sectionTop, mid: (box.top + box.bottom) / 2 });
    });
  }
  return slots;
}

function groupSlots(section) {
  return [...root.querySelectorAll('.plist > .group:not(.new)')].filter(node => node !== section).map(el => {
    const box = el.getBoundingClientRect();
    return { el, mid: (box.top + box.bottom) / 2 };
  });
}

// The drop place for an item: the group and the position among its items without the dragged one. The pointer is compared
// with each row's middle. A group's header sits above its first row, so the gap above the header is the end of the group before it.
function itemTarget(drag) {
  const slots = drag.slots;
  if (!slots.length) return null;
  const y = drag.pointerY;
  const at = value => value - drag.scrollDelta;
  const before = slot => ({ group: slot.group, position: slot.position, el: slot.el, edge: 'before' });
  const after = slot => ({ group: slot.group, position: slot.position + 1, el: slot.el, edge: 'after' });
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (slot.first && y < at(slot.sectionTop)) return i ? after(slots[i - 1]) : before(slot);
    if (y < at(slot.mid)) return before(slot);
  }
  return after(slots.at(-1));
}

// The drop place for a group: its index among the other groups.
function groupTarget(drag) {
  const slots = drag.slots;
  if (!slots.length) return null;
  const at = slots.findIndex(slot => slot.mid - drag.scrollDelta > drag.pointerY);
  if (at >= 0) return { index: at, el: slots[at].el, edge: 'before' };
  return { index: slots.length, el: slots.at(-1).el, edge: 'after' };
}

function placeDragged(drag) {
  drag.row.style.transform = `translateY(${drag.pointerY - drag.startY + drag.scrollDelta}px)`;
  drag.target = drag.kind === 'item' ? itemTarget(drag) : groupTarget(drag);
  for (const node of root.querySelectorAll('.drop-before, .drop-after')) node.classList.remove('drop-before', 'drop-after');
  if (drag.target) drag.target.el.classList.add(drag.target.edge === 'before' ? 'drop-before' : 'drop-after');
}

// While the pointer rests near the top or bottom of the list, the list scrolls and the dragged row follows it.
function scrollWhileDragging(drag) {
  const scroller = drag.scroller;
  if (!scroller || ui.reorder !== drag) return;
  const box = scroller.getBoundingClientRect();
  let step = 0;
  if (drag.pointerY < box.top + SCROLL_EDGE_PX) step = -Math.min(24, Math.ceil((box.top + SCROLL_EDGE_PX - drag.pointerY) / 3));
  else if (drag.pointerY > box.bottom - SCROLL_EDGE_PX) step = Math.min(24, Math.ceil((drag.pointerY - (box.bottom - SCROLL_EDGE_PX)) / 3));
  if (step) {
    const before = scroller.scrollTop;
    scroller.scrollTop = before + step;
    if (scroller.scrollTop !== before) {
      drag.scrollDelta = scroller.scrollTop - drag.startScroll;
      placeDragged(drag);
    }
  }
  drag.frame = requestAnimationFrame(() => scrollWhileDragging(drag));
}

function insideList(x, y) {
  const list = root.querySelector('.plist')?.getBoundingClientRect();
  const scroller = root.querySelector('[data-scroll="prep"]')?.getBoundingClientRect();
  if (!list || !scroller) return false;
  const inside = box => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
  return inside(list) && inside(scroller);
}

// Ends a drag and removes everything it drew. Nothing is written here.
function endReorder(drag) {
  cancelAnimationFrame(drag.frame);
  drag.row.classList.remove('lifting');
  drag.row.style.transform = '';
  root.querySelector('.plist')?.classList.remove('reordering');
  for (const node of root.querySelectorAll('.drop-before, .drop-after')) node.classList.remove('drop-before', 'drop-after');
  if (drag.handle.hasPointerCapture?.(drag.pointerId)) drag.handle.releasePointerCapture(drag.pointerId);
  ui.reorder = null;
}

// Letting go saves the drop. Letting go outside the list, or where nothing changes, writes nothing.
function reorderUp(event) {
  const drag = ui.reorder;
  if (!drag || event.pointerId !== drag.pointerId) return;
  const target = drag.target;
  const drop = drag.dragging && target && insideList(event.clientX, event.clientY);
  endReorder(drag);
  if (!drop) return;
  const version = drag.startVersion;
  if (drag.kind === 'item') {
    reorderWrite(list => moveItem(list, drag.index, target.group, target.position), version, () => placeItem(target.group, target.position))
      .catch(error => showToast(actionMessage(null, error)));
  } else {
    reorderWrite(list => moveGroup(list, drag.group, target.index), version, () => placeGroup(target.index))
      .catch(error => showToast(actionMessage(null, error)));
  }
}

function reorderCancel(event) {
  const drag = ui.reorder;
  if (drag && event.pointerId === drag.pointerId) endReorder(drag);
}

// ---------- highlights ----------

function coverPhotoMarkup(cover) {
  if (!cover) return '';
  return `<div class="cover"><div class="pic" data-photo-stop="${esc(cover.key)}" data-photo-index="${cover.index}" aria-label="${esc(cover.caption || 'Cover photo')}"></div>
    <span class="credit">${esc(photoCredit(cover, Boolean(ui.fixedRef)))}</span></div>`;
}

function highlightsMarkup() {
  const trip = state.trip;
  const cover = ui.viewOnly ? null : coverEntry(trip);
  const photos = photoEntries(trip);
  const progress = checklistProgress(trip);
  const located = allStops(trip).filter(hasPoint).length;
  const kicker = trip.draft || !trip.start
    ? (ui.viewOnly ? viewText('draftDates') : 'Draft · dates not set')
    : `${shortDate(trip.start)} – ${shortDate(trip.end)}`;
  const hero = cover
    ? `<div class="hero">${coverPhotoMarkup(cover)}<div class="hero-text"><span class="kick">${esc(kicker)}</span><h2>${esc(trip.title)}</h2><p>${esc(trip.place || '')}${trip.with ? ` · ${esc(trip.with)}` : ''}</p></div></div>`
    : `<div class="hero plain"><div class="hero-text"><span class="kick">${esc(kicker)}</span><h2>${esc(trip.title)}</h2><p>${esc(trip.place || '')}${trip.with ? ` · ${esc(trip.with)}` : ''}</p></div></div>`;
  const stats = `<div class="hero-stats"><button type="button" class="stat" data-action="set-view" data-view="map">🗺 ${esc(ui.viewOnly ? viewText('onMapStat', { n: located, total: allStops(trip).length }) : `${located}/${allStops(trip).length} on map`)}</button><button type="button" class="stat" data-action="set-view" data-view="prep">🎒 ${esc(ui.viewOnly ? viewText('packedStat', { done: progress.done, total: progress.total }) : `${progress.done}/${progress.total} packed`)}</button><button type="button" class="stat" data-action="set-view" data-view="schedule">📅 ${esc(ui.viewOnly ? viewText('daysStat', { n: trip.days.length }) : plural(trip.days.length, 'day', 'days'))}</button>${trip.budget?.amount != null ? `<span class="stat static">${esc(ui.viewOnly ? viewText('left', { amount: won(Math.max(0, summary(trip).balance ?? 0)) }) : `${won(Math.max(0, summary(trip).balance ?? 0))} left`)}</span>` : ''}</div>`;
  const cards = (trip.days || []).map((day, dayIndex) => {
    const stops = day.stops;
    if (!stops.length) return `<div class="story-day">${esc(shortDate(day.date))}</div><p class="hint">${esc(ui.viewOnly ? viewText('noStops') : 'No stops yet.')}</p>`;
    return `<div class="story-day">${esc(shortDate(day.date))}</div>${stops.map(stop => storyCard(stop, day.date)).join('')}`;
  }).join('');
  const bookings = (trip.extras || []).length ? `<div class="story-day">${esc(ui.viewOnly ? viewText('lodgingBookings') : 'Lodging & bookings')}</div>${trip.extras.map(stop => storyCard(stop, null)).join('')}` : '';
  // The fixed edit mode has no chat for the photos: they are added from the desktop app (C20), so the hint does not send the person there.
  const noPhotos = !photos.length && !ui.viewOnly
    ? `<div class="empty-note"><strong>No photos yet.</strong><span>${ui.fixedRef ? 'Photos are added from the CrewX desktop app on the computer this trip is connected to.' : 'Ask in the chat: “Find photos of the campsite and add highlights.” Photos are added through the chat; uploading from this screen is not supported yet.'}</span></div>`
    : '';
  return `<div class="scroll" data-scroll="highlights"><div class="hl">${hero}${stats}${noPhotos}
    <div class="story-head"><h3>${esc(ui.viewOnly ? viewText('preview') : 'Preview')}</h3><span class="muted">${esc(ui.viewOnly ? viewText('previewHint', { n: photos.length }) : `${photos.length} photo${photos.length === 1 ? '' : 's'} · tap a card to open that stop`)}</span></div>
    <div class="story">${cards}${bookings}</div></div></div>`;
}

function storyCard(stop, date) {
  const photo = (stop.photos || [])[0];
  const pick = `data-action="open-stop" data-key="${esc(stop.key)}" data-date="${esc(date || 'extras')}"`;
  const time = date ? timeText(stop.start) : (ui.viewOnly ? viewText('booked') : 'Booked');
  const visual = photo && !ui.viewOnly
    ? `<div class="art" data-photo-stop="${esc(stop.key)}" data-photo-index="0"></div>`
    : `<div class="art plain-art"><span>${esc(label('kind', stop.kind || '') || (ui.viewOnly ? viewText('stopWord') : 'Stop'))}</span></div>`;
  return `<article class="hcard" ${pick} tabindex="0" role="button" aria-label="${esc(`${stop.name} · ${time}`)}">
      ${visual}
      <span class="body"><span class="time">${esc(time)}</span><h4>${stop.lock ? '🔒 ' : ''}${esc(stop.name)}</h4>${photo?.caption ? `<p>${esc(photo.caption)}</p>` : stop.note ? `<p>${esc(stop.note)}</p>` : ''}
        ${photo?.sourceTitle ? `<p class="credit-line">${esc(ui.viewOnly ? viewText('photoCredit', { credit: photoCredit(photo, false, 'ko') }) : `Photo: ${photoCredit(photo)}`)}</p>` : ''}
        <span class="foot"><span class="chip">${esc(label('kind', stop.kind || ''))}</span>${photo ? `<span class="chip">${esc(ui.viewOnly ? viewText('photosChip', { n: stop.photos.length }) : `Photos ${stop.photos.length}`)}</span>` : ''}${hasPoint(stop) ? `<button type="button" class="chip blue" data-action="go-map" data-key="${esc(stop.key)}" data-date="${esc(date || 'all')}">${esc(ui.viewOnly ? viewText('mapChip') : 'Map')}</button>` : ''}</span></span>
    </article>`;
}

function viewMarkup() {
  if (state.errorCode === 'DOCUMENT_UNREADABLE') return readErrorEmptyStateMarkup(state.readError, Boolean(ui.fixedRef));
  // The fixed edit mode opens one trip file: when that file is not there, the screen says so (the flash line gives the reason).
  if (!state.trip && ui.fixedRef) return `<section class="empty"><div class="card"><div class="em">⌖</div><h3>This trip is not available</h3></div></section>`;
  if (!state.trip) return `<section class="empty"><div class="card"><div class="em">⌖</div><h3>No saved trips yet</h3><p>Create a new trip, or ask in the chat, for example “Plan a Chiang Mai trip for 10/2–10/5”.</p><button type="button" class="btn primary" data-action="open-create">＋ New trip</button></div></section>`;
  if (ui.view === 'schedule') return scheduleMarkup();
  if (ui.view === 'map') return mapMarkup();
  if (ui.view === 'prep') return prepMarkup();
  if (ui.view === 'settle' && !ui.viewOnly) return settleMarkup();
  return highlightsMarkup();
}

function modelContextText() {
  const trip = state.trip;
  if (!trip) return state.errorCode === 'DOCUMENT_UNREADABLE' ? 'Could not read the trip document. Fix the line marked as a format error.' : 'No trip is open.';
  const selected = itemForKey(ui.selectedKey);
  const stop = selected?.stop;
  const stats = summary(trip);
  const progress = checklistProgress(trip);
  const overlaps = (trip.days || []).flatMap(day => {
    const issues = dayIssues(day.stops);
    return day.stops.filter(item => issues[item.key]?.short).map(item => `${day.date} ${item.name} ${issues[item.key].short} min short`);
  });
  const selectedOption = stop?.options?.find(option => option.picked);
  const balance = stats.budget == null ? 'Budget not set' : stats.balance < 0 ? `${won(Math.abs(stats.balance))} over` : `${won(stats.balance)} left`;
  // Payers are named only when there are some, so a trip with none reads as it did before.
  const paidText = stats.payers.length ? ` · paid ${won(stats.paidTotal)} (${stats.payers.map(payer => payer.name).join(', ')}) · unpaid ${won(stats.unpaidTotal)}` : '';
  const viewName = { highlights: 'Highlights', schedule: 'Schedule', map: `Map (${ui.mapDay === 'all' || !ui.mapDay ? 'all days' : ui.mapDay})`, prep: 'Packing list', settle: 'Settlement' }[ui.view] || 'Highlights';
  return [
    `Trip id ${trip.id} · ${trip.title} · version ${trip.version}`,
    `Dates ${trip.draft ? 'undated draft' : `${trip.start} to ${trip.end}`} · ${partySize(trip)} people · ${allStops(trip).length} stops/bookings · ${(trip.notes || []).length} notes`,
    'Call read_plan for actual keys, costs, notes and checklist. Copy keys; do not use a time or index. edit_stop can use exact stopName.',
    `Screen view ${viewName}`,
    `Selected ${selected?.day ? 'stop' : 'booking'} ${stop ? `key=${stop.key} · ${selected?.day ? `${selected.day.date} ${timeText(stop.start)} · ` : ''}${stop.name}${stop.lock ? ' · 🔒' : ''}` : 'none'}`,
    ui.locate ? `Placing a pin for key=${ui.locate.key}${ui.locate.point ? ` at ${ui.locate.point.join(', ')}` : ''}` : 'Not placing a pin',
    `Map: ${allStops(trip).filter(hasPoint).length}/${allStops(trip).length} stops located`,
    `Packing list ${progress.done}/${progress.total} packed`,
    `Photos ${photoEntries(trip).length}`,
    `Overlaps and warnings ${[...overlaps, ...warnings(trip)].join(' / ') || 'none'}`,
    `Budget plan ${won(stats.total)} / ${stats.budget == null ? 'Budget not set' : won(stats.budget)} · ${balance} · ${stats.missing} not entered${paidText}`,
    trip.agentSummary?.settlement ?? '',
    `Selected transit ${selectedOption ? `${selectedOption.mode} ${selectedOption.minutes} min` : 'none'}`,
  ].join('\n');
}

// The line under the screen is for the person: the view, the selected stop and the packing progress.
// The full text with the real trip id and version goes to the agent only, through updateModelContext.
function contextLineText() {
  if (!state.trip) return modelContextText();
  const selected = itemForKey(ui.selectedKey);
  const mapName = ui.mapDay && ui.mapDay !== 'all' ? `Map for ${shortDate(ui.mapDay)}` : 'Map for all days';
  const viewName = { highlights: 'Highlights', schedule: 'Schedule', map: mapName, prep: 'Packing list', settle: 'Settlement' }[ui.view] || 'Highlights';
  const selectedName = selected ? `${selected.stop.name}${selected.day ? ` · ${shortDate(selected.day.date)} ${timeText(selected.stop.start)}` : ''}` : 'none';
  const progress = checklistProgress(state.trip);
  return [`View ${viewName}`, `Selected ${selectedName}`, `Packing ${progress.done}/${progress.total}`].join(' · ');
}

function updateModelContext() {
  // The view sends no model context: the chat is not part of a shared view.
  if (ui.viewOnly) return;
  const text = modelContextText();
  const context = document.querySelector('[data-model-context]');
  if (context) context.textContent = contextLineText();
  if (!app.getHostCapabilities()?.updateModelContext?.text || text === ui.modelContext) return;
  ui.modelContext = text;
  app.updateModelContext({ content: [{ type: 'text', text }] }).catch(error => console.warn('model context update failed', error));
}

function createDialogMarkup() {
  if (!ui.createOpen) return '';
  const companionRows = ui.createCompanions.map((companion, index) => `<div class="companion-row">
      <input type="text" maxlength="40" data-create-companion="name" data-index="${index}" value="${esc(companion.name)}" aria-label="Traveler ${index + 1} name">
      <select data-create-companion="age" data-index="${index}" aria-label="Traveler ${index + 1} age group">${optionsMarkup('age', AGE_VALUES, companion.age)}</select>
      <button type="button" class="btn small danger" data-action="remove-companion" data-index="${index}" aria-label="Remove traveler ${index + 1}">×</button>
      <input type="text" maxlength="200" data-create-companion="note" data-index="${index}" value="${esc(companion.note)}" placeholder="Notes such as walking or meals (optional)" style="grid-column:1/-1">
    </div>`).join('');
  return `<div class="overlay" data-action="outside-create"><section class="dialog" role="dialog" aria-modal="true" aria-labelledby="create-title">
      <header class="dialog-head"><h2 id="create-title">New trip</h2><button type="button" class="btn quiet small" data-action="close-create" aria-label="Close">Close</button></header>
      <div class="dialog-body">
        <div class="field-grid"><div class="field"><label>Trip title (required)</label><input data-create="title" maxlength="80" placeholder="Family camping trip"></div><div class="field"><label>Place (required)</label><input data-create="place" maxlength="30" placeholder="Pocheon"></div>
          <div class="field"><label>Start date (optional)</label><input type="date" data-create="start"></div><div class="field"><label>Last day (optional)</label><input type="date" data-create="end"></div>
          <div class="field"><label>Departing from</label><input data-create="from" maxlength="40" placeholder="Seoul, Mapo-gu"></div><div class="field"><label>Traveling with</label><input data-create="with" maxlength="40" placeholder="Family"></div>
          <div class="field"><label>Travel style</label><input data-create="style" maxlength="40" placeholder="Optional"></div><div class="field"><label>Length of stay</label><input data-create="stay" maxlength="40" placeholder="Optional"></div>
          <div class="field"><label>Budget amount</label><input type="number" min="0" max="100000000" step="10000" data-create="budget" placeholder="Leave blank if not set"></div><div class="field"><label>Budget basis</label><select data-create="budgetBasis">${optionsMarkup('basis', BASIS_VALUES, STORED.basis.total)}</select></div>
          <div class="field"><label>Flights</label><select data-create="budgetFlight">${optionsMarkup('flight', FLIGHT_VALUES, STORED.flight.excluded)}</select></div><div class="field"><label>Lodging name (optional)</label><input data-create="lodgingName" maxlength="80" placeholder="Lodging booking"></div>
          <div class="field"><label>Lodging cost (optional)</label><input type="number" min="0" max="100000000" data-create="lodgingAmount" placeholder="KRW"></div>
        </div>
        <div class="field"><label for="create-party">Number of people (optional)</label><input id="create-party" type="number" min="1" max="100" data-create="partySize" placeholder="e.g. 3"></div><p class="muted">Leave both dates blank to save a draft. Names and ages are optional.</p>
        <div class="section-label">Named travelers (optional)</div>${companionRows}
        <button type="button" class="btn small" data-action="add-companion">＋ Add traveler</button>
      </div><footer class="dialog-foot"><button type="button" class="btn" data-action="close-create">Cancel</button><button type="button" class="btn primary" data-action="create-trip">Create trip</button></footer>
    </section></div>`;
}

// Who paid and who sends what is on the Settle view; the budget only links to it.
function budgetSettleMarkup() {
  return `<section class="settle-link" aria-labelledby="budget-settle-title"><div class="section-label" id="budget-settle-title">Settlement</div>
    <p class="muted">Who paid what, and who sends money to whom, is on the Settle view.</p>
    <button type="button" class="btn small primary" data-action="open-settle">View settlement</button></section>`;
}

function budgetDialogMarkup() {
  if (!ui.budgetOpen || !state.trip) return '';
  return `<div class="overlay" data-action="outside-budget"><section class="dialog" role="dialog" aria-modal="true" aria-labelledby="budget-title">
    <header class="dialog-head"><h2 id="budget-title">Edit budget</h2><button type="button" class="btn quiet small" data-action="close-budget">Close</button></header>
    <div class="dialog-body"><div class="field-grid"><div class="field"><label>Budget amount</label><input type="number" min="0" max="100000000" step="10000" data-budget="amount" value="${state.trip.budget?.amount ?? ''}" placeholder="Not set"></div>
      <div class="field"><label>Basis</label><select data-budget="basis">${optionsMarkup('basis', BASIS_VALUES, state.trip.budget?.basis === 'person' ? STORED.basis.person : STORED.basis.total)}</select></div>
      <div class="field"><label>Flights</label><select data-budget="flight">${optionsMarkup('flight', FLIGHT_VALUES, state.trip.budget?.flight === false ? STORED.flight.excluded : STORED.flight.included)}</select></div></div>
      ${budgetSettleMarkup()}
    </div><footer class="dialog-foot"><button type="button" class="btn" data-action="close-budget">Cancel</button><button type="button" class="btn primary" data-action="save-budget" ${state.readOnly ? 'disabled' : ''}>Save</button></footer>
  </section></div>`;
}

function planningDialogMarkup() {
  if (!ui.planDialog) return '';
  const mode = ui.planDialog;
  const titles = { details: 'Trip details', notes: 'Plan notes', stop: 'Add stop' };
  const field = (key, label, type = 'text', extra = '') => `<div class="field"><label for="plan-${key}">${label}</label><input id="plan-${key}" type="${type}" data-plan="${key}" ${extra}></div>`;
  let body;
  if (mode === 'details') body = `<div class="field-grid">${field('title', 'Trip title', 'text', 'maxlength="80" required')}${field('place', 'Place', 'text', 'maxlength="30" required')}${field('start', 'Start date', 'date')}${field('end', 'Last day', 'date')}${field('partySize', 'Number of people', 'number', 'min="1" max="100" required')}</div><p class="muted">Leave both dates blank for an existing draft. Dates cannot remove days with saved stops.</p>`;
  else if (mode === 'notes') body = '<div class="field"><label for="plan-notes">One note per line</label><textarea id="plan-notes" data-plan="notes" rows="8" placeholder="Pickup order, meals, unknown times…"></textarea></div><p class="muted">Up to 30 notes, 200 characters each. Empty text clears the notes.</p>';
  else body = `<div class="field-grid"><div class="field"><label for="plan-date">Date</label><select id="plan-date" data-plan="date">${state.trip.days.map(day => `<option value="${day.date}">${day.date}</option>`).join('')}</select></div>${field('time', 'Time (required)', 'time', 'required')}${field('name', 'Stop name (required)', 'text', 'maxlength="120" required')}${field('duration', 'Stay in minutes', 'number', 'min="0" max="1440"')}<div class="field"><label for="plan-kind">Kind</label><select id="plan-kind" data-plan="kind">${optionsMarkup('kind', Object.values(STORED.kind).filter(kind => ![STORED.kind.flight, STORED.kind.home].includes(kind)), STORED.kind.other)}</select></div>${field('note', 'Note (optional)', 'text', 'maxlength="200"')}</div><p class="muted">Unknown time? Save a note first. No travel time or fares are estimated automatically.</p>`;
  return `<div class="overlay"><form class="dialog" data-plan-form role="dialog" aria-modal="true" aria-labelledby="plan-heading"><header class="dialog-head"><h2 id="plan-heading">${titles[mode]}</h2><button type="button" class="btn quiet" data-action="close-plan">Close</button></header><div class="dialog-body">${body}${ui.flash ? `<p class="form-error" role="alert">${esc(ui.flash)}</p>` : ''}</div><footer class="dialog-foot"><button type="button" class="btn" data-action="close-plan">Cancel</button><button type="button" class="btn primary" data-action="save-plan" ${ui.saving ? 'disabled' : ''}>${ui.saving ? 'Saving…' : 'Save'}</button></footer></form></div>`;
}

// ---------- settlement: who paid, who shares, who sends what ----------

const SETTLE_TONES = ['p0', 'p1', 'p2'];
const toneFor = index => SETTLE_TONES[index % SETTLE_TONES.length];
const sameName = (a, b) => nameKey(a ?? '') === nameKey(b ?? '');

// Every cost above zero, bookings first, then the stops, in the file order.
function costRows(trip = state.trip) {
  const rows = [];
  for (const stop of trip?.extras || []) if (costValue(stop.cost, trip) > 0) rows.push({ stop, date: null });
  for (const day of trip?.days || []) for (const stop of day.stops || []) if (costValue(stop.cost, trip) > 0) rows.push({ stop, date: day.date });
  return rows;
}

function settleRowsFor(name) {
  return costRows().filter(({ stop }) => stop.paidBy && sameName(stop.paidBy, name));
}

function settleHintFor(id) {
  return ui.settleHint?.id === id ? `<p class="settle-hint${ui.settleHint.ok ? ' ok' : ''}" role="status">${esc(ui.settleHint.text)}</p>` : '';
}

function settleSummaryMarkup(money, stats) {
  const budgetLine = stats.budget == null ? '' : stats.balance < 0
    ? `<p class="settle-budget over">Over budget by ${won(-stats.balance)}</p>`
    : `<p class="settle-budget">${won(stats.balance)} left in the budget</p>`;
  if (!money.available) {
    return `<section class="settle-card" aria-labelledby="settle-sum-title"><h3 id="settle-sum-title">Summary</h3><p class="settle-help">${esc(SETTLE_REASONS[money.reason])}</p>${budgetLine}</section>`;
  }
  const bar = money.total ? `<div class="settle-bar" role="img" aria-label="${esc(`Paid: ${money.people.map(person => `${person.name} ${won(person.paid)}`).join(', ')}`)}">${money.people.map((person, index) => (person.paid > 0 ? `<i class="${toneFor(index)}" style="width:${(person.paid / money.total * 100).toFixed(2)}%"></i>` : '')).join('')}</div>
    <ul class="settle-legend">${money.people.map((person, index) => `<li class="${toneFor(index)}"><span>${esc(person.name)}</span><b>${won(person.paid)}</b></li>`).join('')}</ul>` : '';
  return `<section class="settle-card settle-sum" aria-labelledby="settle-sum-title"><h3 id="settle-sum-title">Summary</h3>
    <div class="settle-sum-grid"><div><span class="k">Total to split</span><b class="big">${won(money.total)}</b><small>${plural(costRows().length, 'item', 'items')}</small></div>
    <div><span class="k">${money.even ? 'Each' : 'Average each'}</span><b class="big">${won(money.average)}</b><small>${plural(money.people.length, 'person', 'people')}${money.even ? '' : ' · some costs are shared by fewer people'}</small></div></div>
    ${bar}${budgetLine}
    ${money.extraWon.length ? `<p class="settle-note">Won that cannot be split evenly went to ${esc(money.extraWon.join(', '))}.</p>` : ''}</section>`;
}

function settleUnsettledMarkup(money, roster) {
  if (!money.available || !money.unsettled.length) return '';
  const total = money.unsettled.reduce((sum, row) => sum + row.amount, 0);
  return `<section class="settle-card settle-warn" aria-labelledby="settle-unpaid-title"><header><h3 id="settle-unpaid-title">Who paid this?</h3><small>${plural(money.unsettled.length, 'item', 'items')} · ${won(total)}</small></header>
    <p class="settle-help">These do not count in the total until a traveler is picked.</p>
    <ul class="settle-list">${money.unsettled.map(row => {
      const paidBy = itemForKey(row.key)?.stop?.paidBy || '';
      const note = row.reason === 'PAYER_NOT_IN_PARTY' ? `<p class="settle-meta">${esc(paidBy)} · name not in the traveler list</p>` : '<p class="settle-meta">Nobody picked yet</p>';
      return `<li class="settle-unsettled"><div class="settle-row-top"><span class="nm">${esc(row.name)}</span><b>${won(row.amount)}</b></div>${note}
        <div class="chips" role="group" aria-label="${esc(`Who paid ${row.name}`)}">${roster.map(name => `<button type="button" class="settle-chip" data-action="settle-payer" data-key="${esc(row.key)}" data-p="${esc(name)}" data-focus-id="${esc(`settle-payer-${row.key}-${name}`)}" aria-pressed="${sameName(paidBy, name)}">${esc(name)}</button>`).join('')}</div>${settleHintFor(`edit-${row.key}`)}</li>`;
    }).join('')}</ul></section>`;
}

function settleTransferMarkup(money) {
  const sentCount = money.transfers.filter(transfer => transfer.sent).length;
  const allSent = money.transfers.length > 0 && sentCount === money.transfers.length;
  const head = `<header><h3 id="settle-send-title">Who sends what</h3><small>${money.transfers.length ? `${sentCount}/${money.transfers.length} sent` : ''}</small>${money.transfers.length && money.available ? '<button type="button" class="btn small" data-action="settle-copy">Copy message</button>' : ''}</header>`;
  let body;
  if (!money.available) body = `<p class="settle-help">${esc(SETTLE_REASONS[money.reason])}</p>`;
  else if (!costRows().length) body = `<p class="settle-help">No expenses to split yet. Add one under a traveler below${ui.fixedRef ? '.' : ', or ask in the chat.'}</p>`;
  else if (!money.transfers.length) body = '<p class="settle-help">Nobody needs to send money. Everyone paid the same amount.</p>';
  else {
    body = `${allSent ? '<p class="settle-done">Settled — every transfer is confirmed.</p>' : '<p class="settle-help">Check a transfer once you have sent it. A change of amount clears the check.</p>'}
      <ul class="settle-list">${money.transfers.map(transfer => `<li class="settle-transfer${transfer.sent ? ' sent' : ''}">
        <label class="settle-check"><input type="checkbox" data-settle-sent data-from="${esc(transfer.from)}" data-to="${esc(transfer.to)}" data-amount="${transfer.amount}" data-focus-id="${esc(`settle-sent-${transfer.from}-${transfer.to}`)}" ${transfer.sent ? 'checked' : ''} ${state.readOnly ? 'disabled' : ''} aria-label="${esc(`From ${transfer.from} to ${transfer.to}, ${won(transfer.amount)}, mark as sent`)}"></label>
        <span class="who">${esc(transfer.from)} → ${esc(transfer.to)}${transfer.sent ? ' <small>sent</small>' : ''}</span><b class="amt">${won(transfer.amount)}</b></li>`).join('')}</ul>`;
  }
  const preview = money.available && money.transfers.length ? `<details class="settle-msg" ${ui.settlePreview ? 'open' : ''}><summary>Message preview</summary><pre>${esc(settleMessage({ title: state.trip.title, settlement: money, locale: ui.locale }))}</pre></details>` : '';
  return `<section class="settle-card${allSent ? ' done' : ''}" aria-labelledby="settle-send-title">${head}${body}${settleHintFor('copy')}${preview}</section>`;
}

// One line of a person's card. The ⋯ opens the editor under it (one at a time).
function settleExpMarkup(stop, date) {
  const open = ui.settleOpen === stop.key;
  const booking = !date;
  const share = stop.splitAmong;
  const meta = [
    booking ? 'Booking' : `Stop · ${shortDate(date)}`,
    labelFor('category', stop.cost?.category),
    stop.cost?.basis === 'person' ? 'per person' : '',
    share && share.length ? (share.length === 1 ? `${share[0]} only` : `Shared with ${share.join(', ')}`) : '',
  ].filter(Boolean);
  return `<li class="settle-exp${open ? ' open' : ''}"><div class="settle-exp-line"><div class="settle-exp-main">
      <span class="nm">${esc(booking ? stop.name : `Stop: ${stop.name}`)}</span><div class="settle-meta">${meta.map(text => `<span class="chip">${esc(text)}</span>`).join('')}</div></div>
      <b class="amt">${won(costValue(stop.cost, state.trip))}</b>
      <button type="button" class="more" data-action="settle-more" data-key="${esc(stop.key)}" aria-expanded="${open}" aria-label="${esc(`${stop.name} details`)}" data-focus-id="more-${esc(stop.key)}">⋯</button></div>
    ${open ? settleEditMarkup(stop, date) : ''}</li>`;
}

function settleEditMarkup(stop, date) {
  const booking = !date;
  const disabled = state.readOnly ? 'disabled' : '';
  const roster = rosterOf(state.trip);
  const cost = stop.cost;
  const shares = stop.splitAmong ?? roster;
  const armed = ui.settleArmed === stop.key;
  const blocked = booking && stop.lock
    ? `<p class="settle-help">This booking is locked (🔒), so it stays. ${ui.fixedRef ? 'Unlock it in the CrewX desktop app on the computer this trip is connected to.' : 'Ask in the chat to unlock it first.'}</p>`
    : booking && stop.photos?.length ? `<p class="settle-help">This booking has a photo. ${ui.fixedRef ? 'Remove the photo in the CrewX desktop app on the computer this trip is connected to.' : 'Remove the photo in the chat first.'}</p>` : '';
  const remove = state.readOnly ? '' : blocked || `<div class="settle-field settle-full"><button type="button" class="btn small danger${armed ? ' armed' : ''}" data-action="settle-remove" data-key="${esc(stop.key)}" data-focus-id="${esc(`settle-remove-${stop.key}`)}">${armed ? (booking ? 'Really remove?' : 'Really clear the cost?') : (booking ? 'Remove' : 'Clear cost')}</button></div>`;
  const name = booking
    ? `<label class="settle-field settle-full"><span class="lab">Name</span><input type="text" maxlength="120" value="${esc(stop.name)}" data-settle-field="name" data-key="${esc(stop.key)}" data-focus-id="settle-name-${esc(stop.key)}" data-draft="settle-name:${esc(stop.key)}" ${disabled}></label>`
    : `<div class="settle-field settle-full"><span class="lab">Stop</span><b>${esc(stop.name)}</b><small class="muted">Rename a stop in the schedule.</small></div>`;
  const amount = cost.basis === 'person'
    ? `<div class="settle-field settle-full"><span class="lab">Amount</span><b>${won(costValue(cost, state.trip))}</b><small class="muted">${won(cost.amount)} per person × ${partySize(state.trip)} people. Change it in the schedule.</small></div>`
    : `<label class="settle-field"><span class="lab">Amount (₩)</span><input type="text" inputmode="numeric" value="${Number(cost.amount).toLocaleString('en-US')}" data-settle-field="amount" data-key="${esc(stop.key)}" data-focus-id="settle-amount-${esc(stop.key)}" data-draft="settle-amount:${esc(stop.key)}" ${disabled}></label>`;
  const category = `<label class="settle-field"><span class="lab">Kind</span><select data-settle-field="category" data-key="${esc(stop.key)}" data-focus-id="settle-kind-${esc(stop.key)}" ${disabled}>${optionsMarkup('category', CATEGORY_VALUES, cost.category)}</select></label>`;
  const payers = `<div class="settle-field settle-full"><span class="lab">Paid by</span><div class="chips" role="group" aria-label="Paid by">${roster.map(person => `<button type="button" class="settle-chip" data-action="settle-payer" data-key="${esc(stop.key)}" data-p="${esc(person)}" data-focus-id="${esc(`settle-payer-${stop.key}-${person}`)}" aria-pressed="${sameName(stop.paidBy, person)}" ${disabled}>${esc(person)}</button>`).join('')}</div></div>`;
  const split = `<div class="settle-field settle-full"><span class="lab">Split among <small class="muted">· everyone by default</small></span><div class="chips" role="group" aria-label="Split among">${roster.map(person => `<button type="button" class="settle-chip" data-action="settle-share" data-key="${esc(stop.key)}" data-p="${esc(person)}" data-focus-id="${esc(`settle-share-${stop.key}-${person}`)}" aria-pressed="${shares.includes(person)}" ${disabled}>${esc(person)}</button>`).join('')}</div></div>`;
  return `<div class="settle-panel" tabindex="-1" role="group" aria-label="${esc(`Edit ${stop.name}`)}">${name}${amount}${payers}${split}${category}${remove}${settleHintFor(`edit-${stop.key}`)}</div>`;
}

// No <form>: the App runs in a sandbox without allow-forms, so a form's submit never fires there. Add is a button and Enter in
// either field is handled by the keydown listener (see submitSettleAdd).
function settleAddMarkup(person) {
  const disabled = state.readOnly ? 'disabled' : '';
  const draft = `settle-add:${person}`;
  return `<div class="settle-add" data-settle-add="${esc(person)}"><div class="settle-add-row">
      <input type="text" maxlength="120" placeholder="Add a cost ${esc(person)} paid" aria-label="${esc(`${person}'s cost`)}" data-draft="${esc(draft)}:name" data-focus-id="settle-add-${esc(person)}-name" ${disabled}>
      <input type="text" inputmode="numeric" placeholder="₩ amount" aria-label="${esc(`${person}'s amount in won`)}" data-draft="${esc(draft)}:amount" data-focus-id="settle-add-${esc(person)}-amount" ${disabled}>
      <button type="button" class="btn small" data-action="settle-add" data-person="${esc(person)}" data-focus-id="settle-add-${esc(person)}-button" ${disabled}>Add</button></div>${settleHintFor(`add-${person}`)}</div>`;
}

function settlePersonMarkup(person, index, money) {
  const stat = money.available ? money.people.find(item => sameName(item.name, person)) : null;
  const rows = settleRowsFor(person);
  const paid = stat ? stat.paid : rows.reduce((sum, { stop }) => sum + costValue(stop.cost, state.trip), 0);
  const calc = stat ? `<div class="settle-calc"><span>Share ${won(stat.share)}</span>${stat.balance > 0 ? `<span class="recv">Gets back ${won(stat.balance)}</span>` : stat.balance < 0 ? `<span class="send">Sends ${won(-stat.balance)}</span>` : '<span class="even">Even</span>'}</div>` : '';
  return `<section class="settle-card settle-person ${toneFor(index)}" aria-labelledby="settle-person-${index}">
    <header class="settle-person-head"><span class="av ${toneFor(index)}" aria-hidden="true">${esc(person.slice(0, 1))}</span><h3 id="settle-person-${index}">${esc(person)}</h3><span class="settle-paid">Paid ${won(paid)}</span></header>
    ${calc}
    ${rows.length ? `<ul class="settle-exp-list">${rows.map(({ stop, date }) => settleExpMarkup(stop, date)).join('')}</ul>` : '<p class="settle-none">Nothing paid yet.</p>'}
    ${ui.viewOnly ? '' : settleAddMarkup(person)}</section>`;
}

function settleMarkup() {
  const trip = state.trip;
  const money = trip.settlement;
  const roster = rosterOf(trip);
  return `<div class="scroll settle-scroll" data-scroll="settle"><div class="settle">
    <h2 id="settle-title" class="settle-title" tabindex="-1">Settlement</h2>
    ${settleSummaryMarkup(money, summary(trip))}
    ${settleUnsettledMarkup(money, roster)}
    ${settleTransferMarkup(money)}
    <div class="settle-sec"><h3>By person</h3><small class="muted">⋯ opens a line to edit it</small></div>
    ${roster.length ? roster.map((person, index) => settlePersonMarkup(person, index, money)).join('') : '<p class="settle-none">Name the travelers under Trip details first.</p>'}
  </div></div>`;
}

function tabIcons() {
  return `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><symbol id="i-map" viewBox="0 0 24 24"><path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3zM9 3v15m6-12v15"/></symbol><symbol id="i-list" viewBox="0 0 24 24"><path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/></symbol><symbol id="i-share" viewBox="0 0 24 24"><path d="M12 15V3M7 8l5-5 5 5"/><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></symbol><symbol id="i-bag" viewBox="0 0 24 24"><path d="M6 8h12l-1 13H7zM9 8V6a3 3 0 0 1 6 0v2"/></symbol><symbol id="i-image" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/></symbol><symbol id="i-fit" viewBox="0 0 24 24"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></symbol><symbol id="i-grip" viewBox="0 0 24 24"><path d="M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01"/></symbol><symbol id="i-pencil" viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/></symbol></svg>`;
}

// Keeps the caret, the scroll position and typed-but-unsaved text across a redraw.
function captureView() {
  const focused = document.activeElement;
  const focusId = focused?.dataset?.focusId || ui.focusId || null;
  const caret = focused && focused.dataset?.focusId === focusId && typeof focused.selectionStart === 'number' ? focused.selectionStart : null;
  const scroll = {};
  for (const node of root.querySelectorAll('[data-scroll]')) scroll[node.dataset.scroll] = node.scrollTop;
  const drafts = {};
  for (const node of root.querySelectorAll('[data-draft]')) drafts[node.dataset.draft] = node.value;
  return { focusId, caret, scroll, drafts };
}

function restoreView(snapshot) {
  for (const node of root.querySelectorAll('[data-scroll]')) {
    if (Object.hasOwn(snapshot.scroll, node.dataset.scroll)) node.scrollTop = snapshot.scroll[node.dataset.scroll];
  }
  for (const node of root.querySelectorAll('[data-draft]')) {
    const key = node.dataset.draft;
    if (Object.hasOwn(ui.drafts, key)) node.value = ui.drafts[key];
  }
  if (snapshot.focusId) {
    const node = root.querySelector(`[data-focus-id="${CSS.escape(snapshot.focusId)}"]`);
    if (node) {
      node.focus();
      if (snapshot.caret != null && typeof node.setSelectionRange === 'function') node.setSelectionRange(snapshot.caret, snapshot.caret);
    }
  }
}

// The view draws nothing while its trip is read, and only one line when the trip cannot be opened.
function viewPlaceholderMarkup() {
  if (!ui.viewFailed) return '<main class="app" aria-busy="true"></main>';
  return `<main class="app" aria-label="${esc(viewText('appName'))}"><section class="empty"><div class="card"><p role="status">${esc(viewText('viewFailed'))}</p></div></section></main>`;
}

function render() {
  // A drag cannot survive a redraw: its row is about to be replaced, so it ends without a write.
  if (ui.reorder) endReorder(ui.reorder);
  if (ui.viewOnly && !state.trip) {
    root.innerHTML = viewPlaceholderMarkup();
    return;
  }
  ensureSelection(state.trip);
  const snapshot = root.innerHTML ? captureView() : { focusId: null, caret: null, scroll: {}, drafts: {} };
  const contextText = contextLineText();
  const trip = state.trip;
  const body = `${tabIcons()}<main class="app" aria-label="${esc(ui.viewOnly ? viewText('appName') : 'Travel Planner')}">
      ${headMarkup()}
      ${trip ? modeBarMarkup() : ''}
      <section class="view${ui.view === 'map' ? ' is-map' : ''}" data-view="${esc(ui.view)}">${alertMarkup()}${viewMarkup()}</section>
      ${ui.viewOnly ? '' : `<footer class="ctx-line"><span data-model-context>${esc(contextText)}</span></footer>`}
    </main>${tripMenuMarkup()}${createDialogMarkup()}${budgetDialogMarkup()}${planningDialogMarkup()}${ui.shareLine ? `<div class="toast" role="status">${esc(ui.shareLine)}</div>` : ''}`;
  // Replacing the screen can blur a focused field, and that blur commits a changed field. A redraw must not save.
  ui.redrawing = true;
  root.innerHTML = body;
  ui.redrawing = false;
  // The reason belongs to the stop whose entry is on screen. A redraw without that entry (another stop, another view) drops it.
  if (ui.locationRefused && !root.querySelector(`[data-location][data-key="${CSS.escape(ui.locationRefused)}"]`)) ui.locationRefused = null;
  restoreView(snapshot);
  if (state.trip) {
    // A view reads no photos: the frame has no outside traffic, and the photos are not markdown.
    if (!ui.viewOnly) hydratePhotos();
    // The map is painted in this same task: a redraw never leaves the frame empty for the 30 ms of a debounced paint.
    if (ui.view === 'map') paintMap();
  }
  updateModelContext();
  syncCurrentDocument();
}

// ---------- photos (read on demand, never stored in the state) ----------

const photoReads = createPhotoReads();
const MAX_BATCH_PHOTOS = 10;
const PHOTO_LAZY_MARGIN = '200px';
const pendingPhotoBatch = new Map();
let photoBatchTimer = null;
const photoObservers = new Map();

function photoKey(stopKey, index) {
  return `${state.trip.id}|${state.trip.version}|${stopKey}|${index}`;
}

function photoObserverRoot(node) {
  let current = node.parentElement;
  while (current) {
    if (current.dataset.scroll) return current;
    current = current.parentElement;
  }
  return null;
}

function ensurePhotoObserver(root) {
  if (photoObservers.has(root)) return photoObservers.get(root);
  if (typeof IntersectionObserver === 'undefined') return null;
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const node = entry.target;
      observer.unobserve(node);
      const stopKey = node.dataset.photoStop;
      const index = Number(node.dataset.photoIndex);
      requestPhoto(stopKey, index);
      repaintPhoto(stopKey, index);
    }
  }, { root: root ?? undefined, rootMargin: PHOTO_LAZY_MARGIN });
  photoObservers.set(root, observer);
  return observer;
}

function schedulePhotoBatch() {
  if (photoBatchTimer) return;
  photoBatchTimer = Promise.resolve().then(flushPhotoBatch);
}

function requestPhotoBatch(stopKey, index) {
  if (!state.trip) return { status: 'loading' };
  if (!ui.actionToolName) return { status: ui.fileMode ? 'none' : 'loading' };
  const key = photoKey(stopKey, index);
  if (!photoReads.startRead(key)) return photoReads.lookup(key);
  pendingPhotoBatch.set(key, { stopKey, index });
  schedulePhotoBatch();
  return photoReads.lookup(key);
}

function requestPhoto(stopKey, index) {
  return requestPhotoBatch(stopKey, index);
}

async function flushPhotoBatch() {
  photoBatchTimer = null;
  if (pendingPhotoBatch.size === 0 || !state.trip) return;
  const items = Array.from(pendingPhotoBatch.values());
  pendingPhotoBatch.clear();
  for (let i = 0; i < items.length; i += MAX_BATCH_PHOTOS) {
    const chunk = items.slice(i, i + MAX_BATCH_PHOTOS);
    enqueue(async () => {
      let outcomes = [];
      try {
        const response = await callAction('read_photos', { tripId: state.trip.id, items: chunk }).catch(error => ({ isError: true, error }));
        if (response?.isError) {
          const text = response.content?.[0]?.text || 'PHOTO_UNAVAILABLE';
          outcomes = chunk.map(item => ({ key: item.key, index: item.index, error: text }));
        } else {
          const results = response?.structuredContent?.result?.items || [];
          outcomes = results.map(item => {
            const key = photoKey(item.key, item.index);
            if (item.image && usablePhoto(item.image)) {
              return { key, image: item.image, caption: item.caption, ok: true };
            }
            return { key, error: item.error || 'PHOTO_UNAVAILABLE', ok: false };
          });
        }
      } catch {
        outcomes = chunk.map(item => ({ key: photoKey(item.key, item.index), error: 'PHOTO_UNAVAILABLE', ok: false }));
      }
      for (const outcome of outcomes) {
        if (outcome.ok) {
          photoReads.finishRead(outcome.key, { image: outcome.image, caption: outcome.caption });
        } else {
          photoReads.finishRead(outcome.key, { error: outcome.error });
        }
      }
      for (const item of chunk) {
        repaintPhoto(item.stopKey, item.index);
      }
    });
  }
}

function repaintPhoto(stopKey, index) {
  for (const node of root.querySelectorAll(`[data-photo-stop="${CSS.escape(stopKey)}"][data-photo-index="${index}"]`)) paintPhoto(node);
}

// Photo failures name the cause the person can act on: a missing file, a wrong type, or a file over 600 KB.
function photoErrorText(code) {
  if (/PHOTO_NOT_FOUND/.test(code || '')) return 'Photo file is missing from the trip folder.';
  if (/PHOTO_FORMAT_INVALID/.test(code || '')) return 'This file is not a real jpg, png or webp image.';
  if (/PHOTO_TOO_LARGE/.test(code || '')) return 'This photo is over 600 KB. Resize it and attach it again.';
  return 'Could not load this photo.';
}

function photoMarkup(entry, stopKey, index) {
  // The fixed edit mode has no photo bytes: each photo line keeps a neutral box where its photo would be (C20).
  if (entry.status === 'none') return ui.fixedRef ? '<div class="photo-none">Photo not shown here</div>' : '';
  if (entry.status === 'ready') return `<img src="${esc(entry.image)}" alt="${esc(entry.caption || 'Photo')}" draggable="false">`;
  if (entry.status === 'error') {
    return `<div class="photo-fail">${esc(photoErrorText(entry.error))} <button type="button" class="link-button" data-action="retry-photo" data-key="${esc(stopKey)}" data-index="${index}">Try again</button></div>`;
  }
  return '<div class="photo-wait" aria-label="Loading photo"><span class="spinner"></span></div>';
}

function paintPhoto(node) {
  const stopKey = node.dataset.photoStop;
  const index = Number(node.dataset.photoIndex);
  const key = photoKey(stopKey, index);
  const existing = photoReads.lookup(key);
  if (existing) {
    if (existing.status === 'ready' && node.querySelector('img')) return;
    node.innerHTML = photoMarkup(existing, stopKey, index);
    return;
  }
  // If the host cannot supply photo bytes at all, ask once for the 'none' placeholder.
  if (ui.fixedRef || (ui.fileMode && !ui.actionToolName)) {
    node.innerHTML = photoMarkup(requestPhoto(stopKey, index), stopKey, index);
    return;
  }
  // Lazy-load photos that are not yet requested. On browsers without IntersectionObserver,
  // request them immediately so tests and older environments keep working.
  const observerRoot = photoObserverRoot(node);
  const observer = ensurePhotoObserver(observerRoot);
  if (!observer) {
    requestPhoto(stopKey, index);
    node.innerHTML = photoMarkup(photoReads.lookup(key) || { status: 'loading' }, stopKey, index);
    return;
  }
  node.innerHTML = photoMarkup({ status: 'loading' }, stopKey, index);
  observer.observe(node);
}

function hydratePhotos() {
  for (const observer of photoObservers.values()) observer.disconnect();
  for (const node of root.querySelectorAll('[data-photo-stop]')) paintPhoto(node);
}

// ---------- actions ----------

// The runner takes one action at a time per open App. Every call goes through this queue, so writes and photo reads
// never overlap and never receive ACTION_IN_FLIGHT.
let queueTail = Promise.resolve();
function enqueue(task) {
  const next = queueTail.then(task);
  queueTail = next.catch(() => {});
  return next;
}

async function callAction(actionId, input = {}) {
  if (ui.viewOnly) throw new Error('The shared view makes no action calls.');
  // File mode: the engine runs here over the host's files. The photo actions stay with the action tool on the desktop.
  if (ui.fileMode && !SERVER_ACTIONS.includes(actionId)) return localActionResponse(await handleAction(actionId, input, state, fileStore));
  if (!ui.actionToolName) throw new Error('Could not find the Travel Planner action tool.');
  return app.callServerTool({ name: ui.actionToolName, arguments: { actionId, input } });
}

function rawCall(actionId, input = {}) {
  return enqueue(() => callAction(actionId, input));
}

function extractState(result) {
  return result?.structuredContent?.state
    || result?.structuredContent?.result?.state
    || result?.result?.structuredContent?.state
    || null;
}

function extractResult(params) {
  return params?.result || params?.toolResult || params;
}

function recordState(nextState, actionId) {
  if (!nextState || typeof nextState !== 'object') return;
  const oldTrip = state.trip;
  const oldId = state.selectedId;
  if (nextState.selectedId && oldTrip && oldId === nextState.selectedId && nextState.trip && actionId === 'load') {
    ui.changes = compareTrips(oldTrip, nextState.trip);
  } else if (nextState.selectedId !== oldId || actionId === 'create_trip') {
    ui.changes = null;
    closePrepEditor();
    closeGroupRename();
  }
  Object.assign(state, nextState);
  ensureSelection(state.trip);
  if (ui.locate && !itemForKey(ui.locate.key)) ui.locate = null;
  // An agent's load with a focus (a stop key) opens the schedule on that stop, so "show me this stop" works from the chat.
  // The request travels in the state, so it applies whether or not the host also sends the tool input.
  const pending = pendingFocus(state.trip, ui.appliedFocusRequest);
  if (pending) {
    ui.appliedFocusRequest = pending.request;
    const found = itemForKey(pending.key);
    if (found) {
      ui.selectedKey = pending.key;
      ui.selectedDate = found.day?.date || 'extras';
      if (found.day) ui.mapDay = found.day.date;
      ui.view = 'schedule';
      ui.returnView = null;
      ui.highlightReturn = null;
      ui.removeConfirm = null;
    }
  }
  render();
}

// A host state can arrive before the tool list has answered, and the list decides the mode. Such a state waits for it.
let modeKnown = false;
let waitingHostState = null;

function onHostToolResult(params) {
  if (ui.localCall) return;
  const result = extractResult(params);
  const nextState = extractState(result);
  if (!nextState) return;
  if (modeKnown) applyHostState(nextState, result);
  else waitingHostState = { nextState, result };
}

function applyHostState(nextState, result) {
  if (ui.fileMode) {
    // File mode: the trip is read from the files, never from the instance state. The instance holds the remembered trip id
    // (select_trip) and, after a server write, the trip that write read; only the remembered id is taken from it.
    takeRememberedTrip(nextState.selectedId);
    // File mode (D9): the host refreshes this window after a change on its instance, and the change may be in a document this
    // window has not read yet. List and read the documents again; the parse cache is keyed by version, so unchanged files
    // are not read. An unsaved edit stays as it is.
    enqueue(() => (hasUnsavedEdit(ui) ? null : reloadAfterUncertainResult()));
  } else {
    recordState(nextState, ui.hostActionId || 'load');
    if (classifyActionResult(result).ok) applyCurrentDocumentFromState();
  }
  ui.hostActionId = null;
}

app.ontoolresult = onHostToolResult;
app.ontoolinput = params => {
  const args = params?.arguments || {};
  ui.hostActionId = typeof args.actionId === 'string' ? args.actionId : null;
};

// File mode, once per window: the trip the instance remembered is the trip a reopened window shows. The first host state
// decides it. A window without the action tool cannot remember a trip, so it opens the most recent one, as a reopened host
// without the tool always does.
function takeRememberedTrip(tripId) {
  if (ui.rememberTaken) return;
  ui.rememberTaken = true;
  if (!ui.actionToolName || typeof tripId !== 'string' || tripId === state.selectedId) return;
  // The startup load has not drawn a trip yet: it opens the remembered one. Otherwise the window moves to it.
  if (state.trip) enqueue(() => openTrip(tripId));
  else state.selectedId = tripId;
}

async function openTrip(tripId) {
  try {
    const result = await callAction('load', { tripId });
    const nextState = extractState(result);
    if (nextState) recordState(nextState, 'load');
    if (nextState && classifyActionResult(result).ok) applyCurrentDocumentFromState();
  } catch (error) {
    console.warn('travel-map open failed', error);
  }
}

// File mode with the action tool: the instance keeps the trip on screen, so a reopened window shows it again. Called after
// the person opens or creates a trip. The call writes no trip document.
function rememberSelection() {
  if (!ui.fileMode || !ui.actionToolName || !state.selectedId) return;
  enqueue(() => callAction('select_trip', { tripId: state.selectedId }).catch(() => {}));
}

function stateWithWriteVersion(actionId, input) {
  // create_trip makes a new trip: it names no trip and no version, whichever trip the window shows.
  if (!WRITE_ACTIONS.includes(actionId) || actionId === 'create_trip' || !state.trip) return input;
  return { ...input, tripId: state.trip.id, expectedVersion: state.trip.version };
}

async function reloadAfterUncertainResult(message) {
  try {
    const result = await callAction('load', { ...(state.selectedId ? { tripId: state.selectedId } : {}) });
    const nextState = extractState(result);
    if (nextState) recordState(nextState, 'load');
    if (nextState && classifyActionResult(result).ok) applyCurrentDocumentFromState();
  } catch (error) {
    console.warn('travel-map reload failed', error);
  }
  if (message) {
    ui.flash = message;
    ui.saveStatus = 'fail';
    render();
  }
}

// File mode (contract D1). The host's hint that a document changed: the open trip's own version is this window's write, so
// nothing changes; another version is read again, unless the person has an unsaved edit, which stays and is announced.
// The host does not replay a hint missed while the window was away, so coming back to view reads the trip again too.
function watchDocuments() {
  onDocumentChanged(app, change => {
    // A save is running: its own write comes back as a hint. The latest hint waits for the end of the save.
    if (ui.saving) {
      ui.heldHint = change;
      return;
    }
    settleDocumentHint(change);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !hasUnsavedEdit(ui)) enqueue(() => reloadAfterUncertainResult());
  });
}

// One document hint against the open trip as it is now. A hint for the version the window already holds is its own save:
// nothing is read.
function settleDocumentHint(change) {
  const decision = documentChangeDecision(change, openDocument());
  if (decision === 'reload') enqueue(() => reloadAfterUncertainResult());
  else if (decision === 'keep-edit') showToast(EDIT_KEPT_MESSAGE, ui.saveStatus);
}

function openDocument() {
  return { openRef: state.trip ? `${state.trip.id}.md` : null, openVersion: state.trip?.version ?? null, unsaved: hasUnsavedEdit(ui) };
}

// Runs after a save whose hint was held: the hint is compared with the version the save left, as any other hint is.
function afterSave() {
  const change = ui.heldHint;
  ui.heldHint = null;
  if (change) settleDocumentHint(change);
}

// Writes run one at a time, in the order they were started. A builder function is called when its turn comes, so it
// reads the items and the version the previous write saved. Two quick edits can then no longer share one version.
// clearDrafts names the fields to empty once the save works; a refused save keeps what the person typed.
function run(actionId, rawInput = {}, { clearDrafts = [] } = {}) {
  return enqueue(() => runNow(actionId, rawInput, clearDrafts)).then(result => {
    if (ui.heldHint) afterSave();
    return result;
  });
}

async function runNow(actionId, rawInput, clearDrafts) {
  const built = typeof rawInput === 'function' ? rawInput() : rawInput;
  if (built === SKIP) return null;
  const input = stateWithWriteVersion(actionId, built);
  const isWrite = WRITE_ACTIONS.includes(actionId);
  ui.flash = '';
  ui.removeConfirm = null;
  if (isWrite) {
    ui.saving = true;
    ui.saveStatus = 'saving';
  }
  ui.localCall = true;
  render();
  let result;
  let thrown = null;
  try {
    result = await callAction(actionId, input);
  } catch (error) {
    thrown = error;
  }
  ui.localCall = false;

  const classification = classifyActionResult(result, thrown);
  const nextState = result ? extractState(result) : null;
  ui.saving = false;
  if (nextState) recordState(nextState, actionId);

  if (classification.ok) {
    if (isWrite) ui.saveStatus = 'saved';
    for (const key of clearDrafts) delete ui.drafts[key];
    if (actionId === 'create_trip') {
      ui.createOpen = false;
      ui.createCompanions = [];
      ui.createFields = {};
      ui.view = 'highlights';
      ui.flash = '';
    } else if (isWrite) {
      ui.flash = '';
      ui.changes = null;
    }
    render();
    applyCurrentDocumentFromState();
    return result;
  }

  // A save refused because the trip changed keeps the text the person typed: the notice says it is kept.
  const message = classification.errorCode === 'DOCUMENT_CHANGED' && hasTypedText(ui)
    ? EDIT_KEPT_MESSAGE
    : actionMessage(result, thrown, errorMessages());
  const mustReload = Boolean(thrown)
    || ['DOCUMENT_CHANGED', 'DOCUMENT_UNREADABLE', 'TRIP_NOT_FOUND', 'STOP_UNKNOWN', 'OPTION_UNKNOWN', 'FORMAT_NEWER'].includes(classification.errorCode);
  if (mustReload) await reloadAfterUncertainResult(message);
  else {
    if (isWrite) ui.saveStatus = 'fail';
    ui.flash = message || 'Could not save. Please check the latest document.';
    render();
  }
  return result;
}

function showToast(message, saveStatus = 'fail') {
  ui.flash = message;
  ui.saveStatus = saveStatus;
  render();
  clearTimeout(ui.toastTimer);
  ui.toastTimer = setTimeout(() => { ui.flash = ''; render(); }, 5500);
}

// Opens an outside link in the host's browser. Only a press of a button sends it, and the host may refuse it.
async function openExternalLink(url) {
  if (ui.viewOnly) return;
  try {
    const result = await app.openLink({ url });
    if (result?.isError) showToast('The link was refused. Try again from a button click.');
  } catch (error) {
    showToast(actionMessage(null, error) || 'Could not open the link.');
  }
}

function showShareLine(message) {
  ui.shareLine = message;
  clearTimeout(ui.shareTimer);
  ui.shareTimer = setTimeout(() => { ui.shareLine = ''; render(); }, 5500);
}

// Opens the Host share sheet for this trip's file. The button is off while the sheet is open. On success, and on the codes
// the sheet already shows, the App adds nothing. SHARE_BUSY and any other failure get one App line each.
async function shareTrip() {
  if (ui.sharing || ui.viewOnly || ui.fixedRef || !state.trip) return;
  // The button always shows. A host that did not list crewx_docs_share cannot open the sheet, so say so instead of failing silently.
  if (!ui.shareTool) { showShareLine(copy('shareOff')); render(); return; }
  ui.sharing = true;
  render();
  try {
    await share(app, { ref: `${state.trip.id}.md` });
  } catch (error) {
    const code = error?.code;
    if (SHEET_ANSWERED.includes(code)) return;
    console.warn('travel-map share failed', code || 'failed');
    showShareLine(copy(code === 'SHARE_BUSY' ? 'shareBusy' : 'shareFailed'));
  } finally {
    ui.sharing = false;
    render();
  }
}

function selectStop(key, date, { view = null } = {}) {
  ui.selectedKey = key;
  ui.selectedDate = date || null;
  ui.removeConfirm = null;
  const found = itemForKey(key);
  if (found?.day) ui.mapDay = found.day.date;
  if (view) {
    const returningToHighlights = ui.view === 'highlights';
    const highlights = returningToHighlights ? root.querySelector('[data-scroll="highlights"]') : null;
    ui.returnView = returningToHighlights ? 'highlights' : null;
    ui.highlightReturn = returningToHighlights
      ? { tripId: state.trip?.id, scrollTop: highlights?.scrollTop || 0, focusKey: key }
      : null;
    ui.view = view;
  }
}

function createInput() {
  const get = name => root.querySelector(`[data-create="${name}"]`)?.value.trim() ?? '';
  const companions = [...root.querySelectorAll('.companion-row')].map(row => ({
    name: row.querySelector('[data-create-companion="name"]')?.value.trim() || '',
    age: row.querySelector('[data-create-companion="age"]')?.value || STORED.age.unknown,
    note: row.querySelector('[data-create-companion="note"]')?.value.trim() || '',
  })).map(item => ({ ...item, ...(item.note ? {} : { note: undefined }) }));
  const input = {
    title: get('title'), place: get('place'),
    with: get('with'), style: get('style'), stay: get('stay'), companions,
    budgetBasis: get('budgetBasis') || STORED.basis.total, budgetFlight: get('budgetFlight') || STORED.flight.excluded,
  };
  for (const key of ['start', 'end', 'from', 'lodgingName']) if (get(key)) input[key] = get(key);
  for (const key of ['budget', 'lodgingAmount', 'partySize']) {
    const value = get(key);
    if (value !== '') input[key] = Number(value);
  }
  if (!input.title || !input.place || companions.some(item => !item.name)) {
    showToast('Enter a title and place. Give each added traveler a name, or remove the row.');
    return null;
  }
  if (Boolean(input.start) !== Boolean(input.end)) { showToast('Enter both dates, or leave both blank for a draft.'); return null; }
  if (input.lodgingAmount !== undefined && !input.lodgingName) {
    showToast('To enter a lodging cost, also enter the lodging name.');
    return null;
  }
  return input;
}

function budgetInput() {
  const amountText = root.querySelector('[data-budget="amount"]')?.value.trim() ?? '';
  const input = {
    basis: root.querySelector('[data-budget="basis"]')?.value || STORED.basis.total,
    flight: root.querySelector('[data-budget="flight"]')?.value || STORED.flight.excluded,
  };
  if (amountText !== '') input.amount = Number(amountText);
  if (amountText !== '' && (!Number.isInteger(input.amount) || input.amount < 0 || input.amount > 100000000)) {
    showToast('Please enter a budget of ₩0 or more.');
    return null;
  }
  return input;
}

function costEditInput(key) {
  const field = part => root.querySelector(`[data-cost-part="${part}"][data-key="${CSS.escape(key)}"]`);
  const costState = field('state')?.value || 'none';
  const input = { key, costState };
  const category = field('category')?.value;
  if (category) input.costCategory = category;
  if (costState === 'amount') {
    const value = field('amount')?.value;
    if (value === '' || !Number.isInteger(Number(value)) || Number(value) < 0 || Number(value) > 100000000) {
      showToast('Please check the cost amount.');
      return null;
    }
    input.costAmount = Number(value);
    input.costBasis = field('basis')?.value || STORED.basis.total;
  }
  return input;
}

// The payer is checked again when its write's turn comes, so an Enter and the blur after it save once, and a name that is
// already saved is not sent. A saved or unchanged name drops its draft, so a later change from the agent shows.
async function savePaidBy(field) {
  const key = field.dataset.key;
  const paidBy = field.value.trim();
  let unchanged = false;
  const result = await run('edit_stop', () => {
    unchanged = (itemForKey(key)?.stop?.paidBy ?? '') === paidBy;
    return unchanged ? SKIP : { key, paidBy };
  });
  if (unchanged || (result && classifyActionResult(result).ok)) delete ui.drafts[field.dataset.draft];
}

function listWithChange(index, patch) {
  return checklistInput((state.trip.checklist || []).map((item, position) => (position === index ? { ...item, ...patch } : item)));
}

function removeListItem(index) {
  return checklistInput((state.trip.checklist || []).filter((_, position) => position !== index));
}

function addListItem(text, group) {
  const list = checklistInput(state.trip.checklist || []);
  const item = { text, checked: false };
  if (group) item.group = group;
  // A new item joins the end of its group, so the group's items stay together in the file.
  const lastOfGroup = list.map(entry => entry.group || '').lastIndexOf(group || '');
  if (lastOfGroup >= 0) list.splice(lastOfGroup + 1, 0, item);
  else list.push(item);
  return list;
}

function openPlan(mode) {
  const trip = state.trip;
  if (!trip || state.readOnly) return;
  ui.planDialog = mode;
  ui.flash = '';
  ui.planForm = mode === 'details' ? { title: trip.title, place: trip.place, start: trip.start || '', end: trip.end || '', partySize: partySize(trip) }
    : mode === 'notes' ? { notes: (trip.notes || []).join('\n') }
    : { date: trip.days[0]?.date || '', time: '', name: '', duration: 0, kind: STORED.kind.other, note: '' };
  render();
  root.querySelector('[data-plan]')?.focus();
}

async function savePlan() {
  if (ui.saving) return;
  const form = root.querySelector('[data-plan-form]');
  if (form && !form.reportValidity()) return;
  const mode = ui.planDialog;
  const values = { ...ui.planForm };
  let action;
  let input;
  if (mode === 'details') {
    if (Boolean(values.start) !== Boolean(values.end) || (!values.start && !state.trip.draft)) { showToast('Enter both dates, or keep both blank for a draft.'); return; }
    action = 'update_trip';
    input = { title: values.title, place: values.place, partySize: Number(values.partySize), ...(values.start ? { start: values.start, end: values.end } : {}) };
  } else if (mode === 'notes') {
    const lines = String(values.notes).split('\n').map(line => line.trim()).filter(Boolean);
    if (lines.length > 30 || lines.some(line => line.length > 200)) { showToast('Use up to 30 lines of 200 characters each.'); return; }
    action = 'update_trip';
    input = { notes: lines };
  } else {
    action = 'add_stops';
    input = { stops: [{ date: values.date, time: values.time, name: values.name, kind: values.kind, duration: Number(values.duration || 0), ...(values.note ? { note: values.note } : {}) }] };
  }
  const result = await run(action, input);
  if (result && classifyActionResult(result).ok) { ui.planDialog = null; render(); }
}

async function saveLocate() {
  const locate = ui.locate;
  if (!locate?.point) return;
  const [lat, lng] = locate.point;
  const stop = itemForKey(locate.key)?.stop;
  if (!stop) { ui.locate = null; render(); return; }
  const result = await run('edit_stop', { key: locate.key, lat, lng });
  if (result && classifyActionResult(result).ok) ui.locate = null;
  render();
}

// Saves the location typed or pasted into a stop's entry: the same edit_stop write as Set on map, with the same save, version check
// and refusal. A value that is not a place is refused in place: nothing is written, and the text stays with the reason.
async function saveTypedLocation(key) {
  const field = root.querySelector(`[data-location][data-key="${CSS.escape(key)}"]`);
  const point = parseLatLng(field?.value);
  if (!point) {
    ui.locationRefused = key;
    render();
    return;
  }
  const [lat, lng] = point;
  ui.locationRefused = null;
  const draft = `location:${state.trip?.id}:${key}`;
  let unchanged = false;
  await run('edit_stop', () => {
    const stop = stopOf(key);
    unchanged = !stop || (stop.lat === lat && stop.lng === lng);
    return unchanged ? SKIP : { key, lat, lng };
  }, { clearDrafts: [draft] });
  if (unchanged) {
    delete ui.drafts[draft];
    render();
  }
}

// Closes the locate banner. A locate that started from a stop's detail, on a map whose tiles are blocked, has nothing to click: the
// person goes back to that stop's detail, with its location entry focused. Any other locate just closes.
function closeLocate() {
  const locate = ui.locate;
  ui.locate = null;
  if (locate?.from === 'schedule' && ui.map.mode === 'sketch') {
    ui.view = 'schedule';
    ui.focusId = locationFocusId(locate.key);
  }
}

// Settlement writes. Each builder runs at the write's turn and skips a change that is already saved.
// The stop or booking a key names, read at the write's turn (a builder runs then).
function stopOf(key) {
  return itemForKey(key)?.stop ?? null;
}

async function settlePayer(key, name) {
  ui.settleHint = null;
  await run('edit_stop', () => {
    const current = stopOf(key);
    return !current || sameName(current.paidBy, name) ? SKIP : { key, paidBy: name };
  });
}

// One name toggled in a split. A split that would leave nobody gets a hint (next to the editor) or a toast (in the schedule).
async function toggleSplit(key, name, hintId = null) {
  const roster = rosterOf(state.trip);
  const next = toggleSplitList(stopOf(key)?.splitAmong ?? null, roster, name);
  if (!next) {
    if (hintId) { ui.settleHint = { id: hintId, text: 'Keep at least one person on the split.' }; render(); }
    else showToast('Keep at least one person on the split.');
    return;
  }
  ui.settleHint = null;
  await run('edit_stop', () => {
    const latest = toggleSplitList(stopOf(key)?.splitAmong ?? null, roster, name);
    return latest ? { key, splitAmong: latest } : SKIP;
  });
}

// The first press asks again; the second removes. A booking is removed; a stop's cost is cleared (the stop stays).
async function settleRemove(key) {
  const found = itemForKey(key);
  if (!found) return;
  if (ui.settleArmed !== key) {
    ui.settleArmed = key;
    ui.settleHint = null;
    render();
    root.querySelector(`[data-action="settle-remove"][data-key="${CSS.escape(key)}"]`)?.focus();
    return;
  }
  ui.settleArmed = null;
  ui.settleOpen = null;
  if (found.day) await run('edit_stop', { key, costState: 'none' });
  else await run('remove_expense', { key });
}

// A key that opens the editor puts the focus on its first field. A press with a pointer or a finger does not: the focus goes to the
// panel, so a phone keyboard does not come up over the screen. The panel scrolls into view either way.
function focusSettlePanel(byKeyboard) {
  const panel = root.querySelector('.settle-panel');
  if (!panel) return;
  if (byKeyboard) {
    root.querySelector('.settle-panel [data-settle-field], .settle-panel [data-action]')?.focus();
    return;
  }
  panel.focus({ preventScroll: true });
  panel.scrollIntoView({ block: 'nearest' });
}

function settleClose() {
  const key = ui.settleOpen;
  ui.settleOpen = null;
  ui.settleArmed = null;
  render();
  if (key) root.querySelector(`[data-action="settle-more"][data-key="${CSS.escape(key)}"]`)?.focus();
}

// Copies the plain-text message. A blocked clipboard opens the preview so the text can be selected by hand.
async function copySettleMessage() {
  const trip = state.trip;
  const text = settleMessage({ title: trip.title, settlement: trip.settlement, locale: ui.locale });
  try {
    await navigator.clipboard.writeText(text);
    ui.settlePreview = false;
    ui.settleHint = { id: 'copy', text: SETTLE_COPY[ui.locale === 'ko' ? 'ko' : 'en'].copied, ok: true };
  } catch {
    ui.settlePreview = true;
    ui.settleHint = { id: 'copy', text: SETTLE_COPY[ui.locale === 'ko' ? 'ko' : 'en'].blocked };
  }
  render();
}

// The add row of a person: a name and a whole won amount. A problem is shown next to the field and the amount is cleared.
async function submitSettleAdd(person) {
  const row = root.querySelector(`[data-settle-add="${CSS.escape(person)}"]`);
  if (!row) return;
  const [nameInput, amountInput] = row.querySelectorAll('input');
  const draft = expenseDraft(nameInput.value, amountInput.value);
  if (draft.problem) {
    ui.settleHint = { id: `add-${person}`, text: draft.problem === 'name' ? 'Write what was paid for.' : 'Enter the amount in won, 1 or more.' };
    if (draft.problem === 'amount') ui.drafts[`settle-add:${person}:amount`] = '';
    render();
    // The redraw replaces the fields, so the focus goes to the new ones.
    const [freshName, freshAmount] = root.querySelector(`[data-settle-add="${CSS.escape(person)}"]`)?.querySelectorAll('input') ?? [];
    (draft.problem === 'name' ? freshName : freshAmount)?.focus();
    return;
  }
  ui.settleHint = null;
  const result = await run('add_expenses', { items: [{ name: draft.name, amount: draft.amount, paidBy: person, category: STORED.category.food }] });
  if (result && classifyActionResult(result).ok) {
    delete ui.drafts[`settle-add:${person}:name`];
    delete ui.drafts[`settle-add:${person}:amount`];
    // The redraw after the save still showed the typed text; the cleared drafts only apply from the next redraw, so clear the fields now.
    root.querySelectorAll(`[data-settle-add="${CSS.escape(person)}"] input`).forEach(input => { input.value = ''; });
  }
}

// A name, amount or kind typed or picked in an open editor. Blank names and bad amounts are refused here, next to the field.
async function commitSettleField(field) {
  const key = field.dataset.key;
  if (!itemForKey(key)) return;
  ui.settleHint = null;
  if (field.dataset.settleField === 'name') {
    const name = field.value.trim();
    if (!name) {
      ui.settleHint = { id: `edit-${key}`, text: 'Write a name for this booking.' };
      delete ui.drafts[`settle-name:${key}`];
      render();
      return;
    }
    await run('edit_stop', () => (stopOf(key)?.name === name ? SKIP : { key, newName: name }));
    delete ui.drafts[`settle-name:${key}`];
    return;
  }
  if (field.dataset.settleField === 'amount') {
    const amount = parseWon(field.value);
    if (amount == null) {
      ui.settleHint = { id: `edit-${key}`, text: 'Enter the amount in won, 1 or more.' };
      delete ui.drafts[`settle-amount:${key}`];
      render();
      return;
    }
    await run('edit_stop', () => {
      const current = stopOf(key);
      return !current || (current.cost?.amount === amount && current.cost?.basis !== 'person') ? SKIP : { key, costState: 'amount', costAmount: amount, costBasis: STORED.basis.total };
    });
    delete ui.drafts[`settle-amount:${key}`];
    return;
  }
  if (field.dataset.settleField === 'category') {
    const category = field.value;
    await run('edit_stop', () => {
      const current = stopOf(key);
      if (!current?.cost || current.cost.category === category) return SKIP;
      return { key, costState: 'amount', costAmount: current.cost.amount, costBasis: current.cost.basis === 'person' ? STORED.basis.person : STORED.basis.total, costCategory: category };
    });
    return;
  }
}

// A transfer checked as sent (or unchecked). The App refuses it if the transfer has changed since the screen drew it.
async function commitSettleSent(field) {
  ui.settleHint = null;
  await run('confirm_transfer', { from: field.dataset.from, to: field.dataset.to, amount: Number(field.dataset.amount), sent: field.checked });
}

async function onClick(event) {
  const control = event.target?.closest?.('[data-action]');
  if (!control) return;
  const action = control.dataset.action;
  if (ui.fixedRef && FIXED_HIDDEN_ACTIONS.includes(action)) return;
  if (ui.saving && !['close-menu', 'trip-menu', 'set-view', 'map-day', 'map-zoom', 'map-fit', 'select-stop', 'go-map', 'open-stop', 'prep-filter', 'toggle-more', 'open-new-group', 'close-new-group', 'start-locate', 'cancel-locate', 'redo-locate', 'open-google-maps', 'open-source', 'retry-photo', 'open-settle', 'settle-more', 'settle-copy'].includes(action)) return;
  if (action === 'open-plan') { openPlan(control.dataset.panel); return; }
  if (action === 'close-plan') { ui.planDialog = null; render(); return; }
  if (action === 'save-plan') { await savePlan(); return; }
  if (action === 'share-trip') { await shareTrip(); return; }
  if (action === 'close-menu') {
    if (event.target === control) { ui.menuOpen = false; render(); }
    return;
  }
  if (action === 'outside-create') {
    if (event.target === control) { ui.createOpen = false; applyCurrentDocumentFromState(); render(); }
    return;
  }
  if (action === 'outside-budget') {
    if (event.target === control) { ui.budgetOpen = false; render(); }
    return;
  }
  if (action === 'trip-menu') { ui.menuOpen = !ui.menuOpen; render(); return; }
  if (action === 'open-create') {
    ui.menuOpen = false;
    ui.createOpen = true;
    currentDocumentRef = null;
    render();
    return;
  }
  if (action === 'close-create') { ui.createOpen = false; applyCurrentDocumentFromState(); render(); return; }
  if (action === 'add-companion') {
    if (ui.createCompanions.length < 20) ui.createCompanions.push({ ...DEFAULT_COMPANION(), name: '' });
    render();
    return;
  }
  if (action === 'remove-companion') {
    ui.createCompanions.splice(Number(control.dataset.index), 1);
    render();
    return;
  }
  if (action === 'create-trip') {
    const input = createInput();
    if (input) {
      const result = await run('create_trip', input);
      if (classifyActionResult(result).ok) rememberSelection();
    }
    return;
  }
  if (action === 'reload') {
    ui.menuOpen = false;
    // Refresh is the person asking again: photos that failed are read once more.
    photoReads.forgetFailures();
    forgetTileFailures();
    await run('load', state.selectedId ? { tripId: state.selectedId } : {});
    return;
  }
  if (action === 'switch-trip') {
    ui.menuOpen = false;
    ui.selectedKey = null;
    ui.changes = null;
    ui.returnView = null;
    ui.highlightReturn = null;
    const result = await run('load', { tripId: control.dataset.tripId });
    if (classifyActionResult(result).ok) rememberSelection();
    return;
  }
  if (action === 'open-budget') { ui.budgetOpen = true; render(); return; }
  if (action === 'close-budget') { ui.budgetOpen = false; render(); return; }
  if (action === 'save-budget') {
    const input = budgetInput();
    if (input) { ui.budgetOpen = false; await run('set_budget', input); }
    return;
  }
  if (action === 'set-view') {
    if (ui.viewOnly && control.dataset.view === 'settle') return;
    ui.view = control.dataset.view;
    if (ui.view !== 'schedule') {
      ui.returnView = null;
      ui.highlightReturn = null;
    }
    ui.locate = null;
    ui.settleOpen = null;
    ui.settleArmed = null;
    render();
    return;
  }
  if (action === 'open-settle') {
    ui.budgetOpen = false;
    ui.view = 'settle';
    ui.returnView = null;
    ui.highlightReturn = null;
    ui.settleOpen = null;
    render();
    root.querySelector('#settle-title')?.focus();
    return;
  }
  if (action === 'settle-more') {
    const key = control.dataset.key;
    ui.settleArmed = null;
    ui.settleHint = null;
    ui.settleOpen = ui.settleOpen === key ? null : key;
    render();
    if (ui.settleOpen) focusSettlePanel(event.detail === 0);
    return;
  }
  if (action === 'settle-payer') { await settlePayer(control.dataset.key, control.dataset.p); return; }
  if (action === 'settle-share') { await toggleSplit(control.dataset.key, control.dataset.p, `edit-${control.dataset.key}`); return; }
  if (action === 'split-toggle') { await toggleSplit(control.dataset.key, control.dataset.p); return; }
  if (action === 'settle-remove') { await settleRemove(control.dataset.key); return; }
  if (action === 'settle-copy') { await copySettleMessage(); return; }
  if (action === 'settle-add') { await submitSettleAdd(control.dataset.person); return; }
  if (action === 'back-view') {
    const previous = ui.highlightReturn;
    if (ui.returnView !== 'highlights' || previous?.tripId !== state.trip?.id) {
      ui.returnView = null;
      ui.highlightReturn = null;
      render();
      return;
    }
    ui.view = 'highlights';
    ui.returnView = null;
    ui.highlightReturn = null;
    render();
    const highlights = root.querySelector('[data-scroll="highlights"]');
    if (highlights) highlights.scrollTop = previous.scrollTop;
    const card = root.querySelector(`[data-action="open-stop"][data-key="${CSS.escape(previous.focusKey)}"]`);
    card?.focus({ preventScroll: true });
    return;
  }
  if (action === 'map-day') { ui.mapDay = control.dataset.day; ui.map.sig = ''; render(); return; }
  if (action === 'map-zoom') { zoomMap(Number(control.dataset.zoom)); return; }
  if (action === 'map-fit') { fitMap(); return; }
  if (action === 'select-stop') {
    selectStop(control.dataset.key, control.dataset.date || null);
    render();
    return;
  }
  if (action === 'open-stop') {
    selectStop(control.dataset.key, control.dataset.date || null, { view: 'schedule' });
    render();
    scrollSelectedIntoView();
    return;
  }
  if (action === 'go-map') {
    const found = itemForKey(control.dataset.key);
    ui.selectedKey = control.dataset.key;
    ui.mapDay = found?.day?.date || 'all';
    ui.view = 'map';
    ui.map.sig = '';
    render();
    return;
  }
  if (action === 'start-locate') {
    ui.locate = { key: control.dataset.key, point: null, from: ui.view };
    ui.selectedKey = control.dataset.key;
    ui.view = 'map';
    const found = itemForKey(control.dataset.key);
    if (found?.day) ui.mapDay = found.day.date;
    ui.map.sig = '';
    render();
    return;
  }
  if (action === 'cancel-locate') { closeLocate(); render(); return; }
  if (action === 'redo-locate') { if (ui.locate) ui.locate.point = null; render(); return; }
  if (action === 'save-locate') { await saveLocate(); return; }
  if (action === 'save-location') { await saveTypedLocation(control.dataset.key); return; }
  if (action === 'open-source') {
    const photo = itemForKey(control.dataset.key)?.stop?.photos?.[Number(control.dataset.index)];
    const link = decodeSourceLink(photo?.sourceLinkEncoded);
    if (link) await openExternalLink(link);
    else showToast('This photo source link cannot be opened.');
    return;
  }
  if (action === 'retry-photo') {
    const stopKey = control.dataset.key;
    const index = Number(control.dataset.index);
    photoReads.retry(photoKey(stopKey, index));
    repaintPhoto(stopKey, index);
    return;
  }
  if (action === 'open-google-maps') {
    const stop = itemForKey(control.dataset.key)?.stop;
    if (stop) await openExternalLink(googleMapsUrl(stop));
    return;
  }
  if (action === 'prep-filter') { closePrepEditor(); ui.prepFilter = control.dataset.filter; render(); return; }
  if (action === 'toggle-more') {
    const index = Number(control.dataset.index);
    const wasOpen = ui.prepOpen === index;
    closePrepEditor();
    if (!wasOpen) ui.prepOpen = index;
    render();
    if (!wasOpen) root.querySelector('.item.open')?.scrollIntoView({ block: 'nearest' });
    return;
  }
  // One write for the whole group. The press decides between check and uncheck against the list at the write's turn.
  if (action === 'toggle-group') {
    const groupName = control.dataset.group;
    if (!groupCheckState(state.trip.checklist || [], groupName).total) return;
    await run('set_checklist', () => {
      const current = state.trip.checklist || [];
      const latest = groupCheckState(current, groupName);
      return { items: checklistInput(setGroupChecked(current, groupName, !latest.allChecked)) };
    });
    return;
  }
  if (action === 'rename-group') {
    ui.groupEdit = { from: control.dataset.group };
    ui.drafts['rename-group'] = control.dataset.group;
    render();
    const field = root.querySelector('[data-focus-id="rename-group"]');
    field?.focus();
    field?.select();
    return;
  }
  if (action === 'open-new-group') {
    ui.newGroupOpen = true;
    render();
    root.querySelector('[data-focus-id="new-group"]')?.focus();
    return;
  }
  if (action === 'close-new-group') {
    ui.newGroupOpen = false;
    render();
    root.querySelector('[data-focus-id="new-toggle"]')?.focus();
    return;
  }
  if (action === 'toggle-check') {
    const index = Number(control.dataset.index);
    await run('set_checklist', () => ({ items: listWithChange(index, { checked: !state.trip.checklist[index].checked }) }));
    return;
  }
  if (action === 'toggle-mart') {
    const index = Number(control.dataset.index);
    await run('set_checklist', () => ({ items: listWithChange(index, { mart: !state.trip.checklist[index].mart }) }));
    return;
  }
  if (action === 'remove-item') {
    const position = Number(control.dataset.index);
    closePrepEditor();
    await run('set_checklist', () => {
      const removed = state.trip.checklist[position];
      ui.focusId = `add-${removed?.group || 'none'}`;
      return { items: removeListItem(position) };
    });
    return;
  }
  if (action === 'pick-transit') {
    await run('pick_transit', { key: control.dataset.key, optionId: control.dataset.optionId });
    return;
  }
  if (action === 'move-stop') {
    await run('move_stop', { key: control.dataset.key, toIndex: Number(control.dataset.index) });
    return;
  }
  if (action === 'confirm-remove') { ui.removeConfirm = control.dataset.key; render(); return; }
  if (action === 'cancel-remove') { ui.removeConfirm = null; render(); return; }
  if (action === 'remove-stop') { await run('remove_stop', { key: control.dataset.key }); return; }
  if (action === 'close-changes') { ui.changes = null; render(); return; }
  if (action === 'close-flash') { ui.flash = ''; render(); return; }
}

function scrollSelectedIntoView() {
  const stop = root.querySelector('.stop-item.selected > .stop');
  const scroller = isNarrow()
    ? root.querySelector('.sched.narrow[data-scroll="schedule-scroll"]')
    : root.querySelector('.sched-list[data-scroll="schedule-list"]');
  if (!stop || !scroller) return;
  const stickyHeight = stop.closest('.day')?.querySelector('.day-head')?.getBoundingClientRect().height || 0;
  const stopTop = stop.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  scroller.scrollTop = Math.max(0, scroller.scrollTop + stopTop - stickyHeight - 8);
}

async function onChange(event) {
  if (ui.redrawing) return;
  const field = event.target;
  if (!(field instanceof HTMLElement)) return;
  if (ui.composeEnter === field) {
    ui.composeEnter = null;
    return;
  }
  if (field.dataset.settleSent !== undefined) {
    await commitSettleSent(field);
    return;
  }
  if (field.dataset.settleField !== undefined) {
    if (field.isConnected) await commitSettleField(field);
    return;
  }
  if (field.dataset.linkIndex !== undefined) {
    const position = Number(field.dataset.linkIndex);
    const stopKey = field.value || null;
    await run('set_checklist', () => ({ items: listWithChange(position, { stopKey }) }));
    return;
  }
  // A field a redraw has taken out of the screen is not a change of the person's: its text was already handled.
  if (field.dataset.groupFrom !== undefined) {
    if (field.isConnected) await commitGroupRename(field);
    return;
  }
  if (field.dataset.nameIndex !== undefined) {
    if (field.isConnected) await commitItemName(field);
    return;
  }
  if (field.dataset.ownerIndex !== undefined) {
    const index = Number(field.dataset.ownerIndex);
    const owner = field.value.trim();
    if (owner === (state.trip.checklist[index].owner || '')) return;
    const result = await run('set_checklist', () => ({ items: listWithChange(index, { owner: owner || null }) }));
    if (result && classifyActionResult(result).ok) delete ui.drafts[`owner:${index}`];
    return;
  }
  if (field.dataset.paidBy !== undefined) {
    if (field.isConnected) await savePaidBy(field);
    return;
  }
  const key = field.dataset.key;
  if (field.dataset.edit === 'lock') {
    await run('edit_stop', { key, lock: field.checked });
    return;
  }
  if (field.dataset.edit === 'start') {
    const [hours, minutes] = field.value.split(':').map(Number);
    if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return;
    await run('edit_stop', { key, startMinute: hours * 60 + minutes });
    return;
  }
  if (field.dataset.edit === 'duration') {
    const duration = Number(field.value);
    if (Number.isInteger(duration) && duration >= 0 && duration <= 1440) await run('edit_stop', { key, duration });
    else showToast('Stay must be between 0 and 1440 minutes.');
    return;
  }
  if (field.dataset.edit === 'note') {
    await run('edit_stop', { key, note: field.value.trim() });
    return;
  }
  if (field.dataset.costPart) {
    const input = costEditInput(key);
    if (input) await run('edit_stop', input);
    return;
  }
  if (field.dataset.createCompanion) {
    const index = Number(field.dataset.index);
    if (ui.createCompanions[index]) ui.createCompanions[index][field.dataset.createCompanion] = field.value;
  }
}

async function onAddKeydown(event) {
  const input = event.target;
  if (event.key !== 'Enter' || event.isComposing) return;
  if (input.dataset.addGroup !== undefined) {
    event.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    const group = input.dataset.addGroup;
    // The text stays in the field until the save works, so a refused save keeps it.
    await run('set_checklist', () => ({ items: addListItem(text, group) }), { clearDrafts: [`add:${group}`] });
    return;
  }
  if (input.dataset.newGroupItem !== undefined) {
    event.preventDefault();
    const group = root.querySelector('[data-draft="new-group"]')?.value.trim() || '';
    const text = input.value.trim();
    if (!group || !text) { showToast('Give the new group a name and add its first item.'); return; }
    await run('set_checklist', () => ({ items: addListItem(text, group) }), { clearDrafts: ['new-group', 'new-group-item'] });
  }
}

function captureDraft(event) {
  const field = event.target;
  if (field.dataset?.draft) ui.drafts[field.dataset.draft] = field.value;
  if (field.dataset?.create) ui.createFields[field.dataset.create] = field.value;
  if (field.dataset?.plan) ui.planForm[field.dataset.plan] = field.value;
  // The reason is about the text that was refused: a new text is judged only when it is saved.
  if (field.matches?.('[data-location]') && ui.locationRefused) {
    ui.locationRefused = null;
    field.setAttribute('aria-invalid', 'false');
    field.closest('.loc-block')?.querySelector('.loc-error')?.remove();
  }
  syncCurrentDocument();
}

root.addEventListener('submit', event => {
  if (event.target.matches('[data-plan-form]')) { event.preventDefault(); savePlan().catch(error => showToast(actionMessage(null, error))); }
});
root.addEventListener('input', captureDraft);
root.addEventListener('click', event => { onClick(event).catch(error => showToast(actionMessage(null, error))); });
root.addEventListener('change', event => { onChange(event).catch(error => showToast(actionMessage(null, error))); });
root.addEventListener('keydown', event => {
  if (event.key === 'Escape' && ui.reorder) {
    endReorder(ui.reorder);
    return;
  }
  if (event.key === 'Enter' && event.isComposing) {
    // Enter during a composition only confirms the text. The change the browser fires for it is cleared right after this key.
    ui.composeEnter = event.target;
    setTimeout(() => { ui.composeEnter = null; }, 0);
    return;
  }
  if (event.key === 'Enter' && !event.isComposing && event.target.matches?.('[data-location]')) {
    event.preventDefault();
    saveTypedLocation(event.target.dataset.key).catch(error => showToast(actionMessage(null, error)));
    return;
  }
  const addRow = event.target.closest?.('[data-settle-add]');
  if (event.key === 'Enter' && !event.isComposing && addRow && event.target.matches('input')) {
    event.preventDefault();
    submitSettleAdd(addRow.dataset.settleAdd).catch(error => showToast(actionMessage(null, error)));
    return;
  }
  // Enter saves an owner, an item name or a payer at once. A field redrawn with its typed text does not count as changed for the browser,
  // so its change event alone would not fire. Enter during an IME composition belongs to the composition.
  if (event.key === 'Enter' && !event.isComposing && (event.target.dataset?.ownerIndex !== undefined || event.target.dataset?.nameIndex !== undefined || event.target.dataset?.paidBy !== undefined || event.target.dataset?.settleField === 'name' || event.target.dataset?.settleField === 'amount')) {
    event.preventDefault();
    onChange(event).catch(error => showToast(actionMessage(null, error)));
    return;
  }
  if (event.target.matches?.('[data-group-input]') && !event.isComposing) {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitGroupRename(event.target).catch(error => showToast(actionMessage(null, error)));
      return;
    }
    if (event.key === 'Escape') {
      const from = ui.groupEdit?.from ?? '';
      closeGroupRename();
      render();
      root.querySelector(`[data-action="rename-group"][data-group="${CSS.escape(from)}"]`)?.focus();
      return;
    }
  }
  if (event.target.matches?.('[data-reorder]') && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    event.preventDefault();
    reorderKey(event).catch(error => showToast(actionMessage(null, error)));
    return;
  }
  if (event.target.matches?.('[data-add-group], [data-new-group-item]')) {
    onAddKeydown(event).catch(error => showToast(actionMessage(null, error)));
    return;
  }
  if (event.key === 'Enter' && ui.planDialog && event.target.matches('[data-plan]:not(textarea)')) {
    event.preventDefault();
    savePlan().catch(error => showToast(actionMessage(null, error)));
    return;
  }
  if ((event.key === 'Enter' || event.key === ' ') && event.target.matches?.('[data-action="open-stop"]')) {
    event.preventDefault();
    event.target.click();
    return;
  }
  // Esc during an IME composition cancels the composition only.
  if (event.key === 'Escape' && !event.isComposing) {
    if (ui.locate) closeLocate();
    else if (ui.planDialog) ui.planDialog = null;
    else if (ui.createOpen) { ui.createOpen = false; applyCurrentDocumentFromState(); }
    else if (ui.budgetOpen) ui.budgetOpen = false;
    else if (ui.menuOpen) ui.menuOpen = false;
    else if (ui.changes) ui.changes = null;
    else if (ui.prepOpen !== null) closePrepEditor();
    else if (ui.settleOpen) { settleClose(); return; }
    else return;
    render();
  }
});
root.addEventListener('focusin', event => { if (event.target?.dataset?.focusId) ui.focusId = event.target.dataset.focusId; });
root.addEventListener('pointerdown', mapPointerDown);
root.addEventListener('pointermove', mapPointerMove);
root.addEventListener('pointerup', mapPointerUp);
root.addEventListener('pointercancel', () => { ui.drag = null; paintMap(); });
root.addEventListener('pointerdown', reorderDown);
root.addEventListener('pointermove', reorderMove);
root.addEventListener('pointerup', reorderUp);
root.addEventListener('pointercancel', reorderCancel);
narrowQuery.addEventListener('change', () => render());
window.addEventListener('resize', () => { if (ui.view === 'map') { ui.map.sig = ''; paintMapSoon(); } });

// The view reads its one trip file before anything else: that read is the host's ready signal (contract §5, §6).
async function openView(ref) {
  try {
    if (typeof ref !== 'string' || !ref.endsWith('.md') || ref.length <= 3) throw new Error('the host gave no trip file');
    const file = await readFile(app, { ref });
    Object.assign(state, viewScreenState(file.text, ref.slice(0, -3), file.version));
    // A shared trip page is Korean, including its tab title and the language a reader hears.
    if (state.trip?.title) document.title = state.trip.title;
    document.documentElement.lang = 'ko';
  } catch (error) {
    console.warn('travel-map view failed', error?.code || 'failed');
    ui.viewFailed = true;
  }
  render();
}

async function main() {
  try {
    await app.connect();
    const context = app.getHostContext() || {};
    ui.locale = String(context.locale || '').toLowerCase().startsWith('ko') ? 'ko' : 'en';
    const dev = context['dev.crewx'];
    if (dev?.mode === 'view') {
      ui.viewOnly = true;
      await openView(dev.ref);
      return;
    }
    // A ref the host gives opens that one trip (D8); without one, the screen opens its own trip list. Mode "edit" with a ref is
    // the fixed edit mode: this window opens and changes that one trip file, and calls no action tool, even one the host lists.
    const givenRef = typeof dev?.ref === 'string' && dev.ref.length > 3 && dev.ref.endsWith('.md') ? dev.ref : null;
    const fixed = dev?.mode === 'edit' && givenRef !== null;
    app.setupSizeChangedNotifications();
    const tools = await app.request({ method: 'tools/list', params: {} }, ListToolsResultSchema);
    const listed = tools.tools || [];
    const actionTool = listed.find(tool => tool.inputSchema?.properties?.actionId);
    // File mode when the host lists all three file tools: the trip work then runs here, on the files. An older host has no
    // file tools, and every action goes through the action tool as before. One of the two must be there. The fixed edit mode
    // has no action tool to fall back on, so it needs the file tools.
    const fileMode = FILE_TOOLS.every(name => listed.some(tool => tool.name === name));
    if (fixed && !fileMode) throw new Error(STARTUP_MESSAGES.fileToolsMissing);
    if (!fileMode && !actionTool) throw new Error(STARTUP_MESSAGES.toolMissing);
    ui.fileMode = fileMode;
    ui.actionToolName = fixed ? null : (actionTool?.name ?? null);
    ui.fixedRef = fixed ? givenRef : null;
    ui.shareTool = listed.some(tool => tool.name === 'crewx_docs_share');
    if (fileMode) {
      fileStore = createKitStore({
        list: input => listFiles(app, input),
        read: ref => readFile(app, { ref }),
        write: (ref, text, expectedVersion) => writeFile(app, { ref, text, expectedVersion }),
      }, { fixed });
      watchDocuments();
    }
    modeKnown = true;
    if (waitingHostState) {
      const early = waitingHostState;
      waitingHostState = null;
      applyHostState(early.nextState, early.result);
    }
    const initial = await rawCall('load', givenRef ? { tripId: givenRef.slice(0, -3) } : {});
    const initialState = extractState(initial);
    if (initialState) {
      recordState(initialState, 'load');
      if (classifyActionResult(initial).ok) applyCurrentDocumentFromState();
    }
    else if (classifyActionResult(initial).ok) throw new Error(STARTUP_MESSAGES.noState);
    else {
      // The fixed edit mode has no trip list, so a trip file the host does not list is "not available", not "not in the list".
      ui.flash = ui.fixedRef && classifyActionResult(initial).errorCode === 'TRIP_NOT_FOUND' ? FIXED_ERROR_MESSAGES.FILE_NOT_FOUND : actionMessage(initial, null, errorMessages());
      ui.saveStatus = 'fail';
      render();
    }
  } catch (error) {
    console.warn('travel-map connection failed', error);
    ui.flash = startupFailureMessage(error);
    ui.saveStatus = 'fail';
    render();
  }
}

main();
