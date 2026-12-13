import { App } from '@modelcontextprotocol/ext-apps';
import { ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { readFile, share } from '@crewx/sdk/app-ui';
import { autoLayout, clampPosition, isValidMapId, newId, parseMapDocument, replaceDocument } from '../lib/map-format.mjs';
import { cardSubtitle, descriptionLimit, effectiveNode, groupByKind, joinRelationLabel, linksFromEdges, linksOfTarget, splitRelationLabel, targetIndex } from '../lib/ontology.mjs';
import { CARD_HEIGHT, CARD_WIDTH_WIDE as CARD_WIDTH, estimatePillSize } from '../lib/relation-geometry.mjs';
import { createRouteJob, keepRoutes, routeKey, routeSignature } from '../lib/relation-route.mjs';
import { createArrangeJob } from '../lib/relation-arrange.mjs';
import { formatCopy, formatDefinitionReadReason, localize } from './copy.js';
import { captureMapView, createMapTrail, detailMapOptions, detailNavigationReason, obsoleteDetailTarget, actionToolArguments, centerOriginView, createAutoSaveController, createCallQueue, createHistory, createListPreference, createPeekGate, createWindowSizeWatch, decidePeek, escapeAction, findActionToolName, fitScale, hasUnsavedWork, historyShortcut, isPendingResult, kindTone, LINKABLE_KEYS, mapListToggleView, panelVisible, panForBoardTop, revealPan, saveFailureTransition, saveStatusCopyKey, settleMapList, splitLinkable, toggleMapList, validateTitleInput, viewportCenterPosition, wheelZoomFactor, zoomView } from './logic.mjs';

// The size notices are sent by the edit screen only (bootstrap): a view host does not get them.
const app = new App({ name: 'Relation Map', version: '1.0.0' }, {}, { autoResize: false });
const OFFSET = 100_000;
// The share sheet's own answers: the App shows nothing for them (Buy Car, contract §3-2).
const SHEET_ANSWERED = ['SHARE_CANCELLED', 'FILE_NOT_FOUND', 'TOO_LARGE', 'SHARE_NOT_LOGGED_IN', 'SHARE_LIMIT', 'SHARE_UNAVAILABLE'];
const CONNECT_LIMIT_MS = 8000;
const cardSizes = new Map();
let pendingPlacement = null;
const cardSize = (id) => cardSizes.get(id) ?? { w: CARD_WIDTH, h: CARD_HEIGHT };
const KINDS = ['person', 'org', 'project', 'decision', 'other'];
const root = document.getElementById('app');
const history = createHistory(80);
const mapTrail = createMapTrail(20);
let detailNavigation = null;
let viewGeneration = 0;
let restoringView = false;
// Whether the map list is folded: `localStorage` when the frame allows it, this session's memory when it does not.
const listPreference = createListPreference({ getStorage: () => window.localStorage });
const narrowQuery = typeof window.matchMedia === 'function' ? window.matchMedia('(max-width:760px)') : null;
const windowWatch = createWindowSizeWatch();
const state = {
  locale: 'en', maps: [], entities: [], mapId: null, version: null, sourceText: '', sourceDraft: '',
  model: emptyModel(), selected: null, locked: false, sourceOpen: false, sourceDirty: false,
  sourceChanged: false, drawerOpen: false, listCollapsed: listPreference.get(), helpOpen: false, moreOpen: false, connectMode: false, connectStart: null, showKindMenu: false,
  importQuery: '', newMapOpen: false, newMapError: '', newMapTitle: '', titleEditing: false,
  status: 'loading', notice: null, conflict: false, largeBlocked: false, discardArmed: false,
  busy: false, dirty: false, saveText: null, saveFailure: false, importBusy: false, arranging: false,
  scale: 1, panX: 0, panY: 0, viewTouched: false, drag: null, pendingPointer: null, inlineEditing: false,
  ontology: null, targetsById: new Map(), links: [], listVersion: null, ontologyVersion: null, conflictSource: 'map',
  // The shared view (hostContext dev.crewx.mode "view", contract §6) and the share button's state. Read from the state, so a function
  // lifted out of this file reads them as off.
  viewMode: false, viewFailureShown: false, shareTool: false, sharing: false,
};
const autosave = createAutoSaveController({ delay: 600, onSave: saveCurrent });
const queue = createCallQueue();
const peekGate = createPeekGate({ intervalMs: 5_000 });
let actionToolName = null;
let pendingActionId = null;
let actionAwaiting = false;
let pendingActionMode = 'normal';
let toolsReady = false;
let panelShown = false;
let panelMessage = '';
let panelMessageError = false;
let sourceParseError = null;
let dragFrame = null;
let perfSamples = [];
let lastMetrics = { frames: 0, averageMs: 0, maxMs: 0 };
const routeMetrics = { routing: null, arrange: null };
const metrics = { get dragFrames() { return lastMetrics.frames; }, get averageFrameMs() { return lastMetrics.averageMs; }, get maxFrameMs() { return lastMetrics.maxMs; }, get routing() { return routeMetrics.routing; }, get arrange() { return routeMetrics.arrange; }, samples: perfSamples };
Object.defineProperty(window, '__relationMapMetrics', { value: metrics, configurable: false });

function emptyModel() {
  return { title: '', direction: 'LR', nodes: [], edges: [], positions: {}, details: {}, keptComments: [], keptClassDefs: [] };
}

function t(key, vars = {}) {
  return formatCopy(state.locale, key, vars);
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function icon(name) {
  const paths = {
    person: '<circle cx="12" cy="8" r="3.4"/><path d="M5 20c.8-3.4 3.1-5.2 7-5.2s6.2 1.8 7 5.2"/>',
    org: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 8h2m2 0h2M9 12h2m2 0h2M10 21v-4h4v4"/>',
    project: '<path d="M4 6.5h6l2 2h8v10.7a1.8 1.8 0 0 1-1.8 1.8H5.8A1.8 1.8 0 0 1 4 19.2z"/><path d="M4 6.5V5.8A1.8 1.8 0 0 1 5.8 4h4.5l2 2"/>',
    decision: '<path d="M12 3 21 8v8l-9 5-9-5V8z"/><path d="m8.5 12 2.2 2.2 4.8-4.8"/>',
    other: '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 12h7M12 8.5v7"/>',
    file: '<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    connect: '<path d="M5 19 19 5M10 5h9v9"/>',
    arrange: '<rect x="3" y="3" width="6" height="6" rx="1"/><rect x="15" y="3" width="6" height="6" rx="1"/><rect x="9" y="15" width="6" height="6" rx="1"/><path d="M6 9v3h12V9M12 12v3"/>',
    more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
    map: '<path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3z"/><path d="M9 3v15m6-12v15"/>',
    share: '<path d="M12 3.5v11.5M7.5 8 12 3.5 16.5 8"/><path d="M5.5 12.5V19a1.5 1.5 0 0 0 1.5 1.5h10A1.5 1.5 0 0 0 18.5 19v-6.5"/>',
  };
  return `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] ?? paths.other}</svg>`;
}

function kindLabel(kind) {
  const key = ({ person: 'kindPerson', org: 'kindOrg', project: 'kindProject', decision: 'kindDecision', other: 'kindOther' })[kind];
  return key ? t(key) : kind;
}

// The kinds file and the targets file. Without a kinds file the relation name is one free field, as it always was.
function relationKinds() { return state.ontology?.kinds ?? []; }
function kindNameList() { return relationKinds().map((kind) => kind.name); }
function usesRelationKinds() { return relationKinds().length > 0; }
function targetOf(id) { return state.targetsById.get(id) ?? null; }
// What a card shows: the definition's name and kind win over the map's own copy. The model (what gets saved) is left as it is.
function viewOf(node) {
  const target = targetOf(node.id);
  return { target, ...effectiveNode(node, target), subtitle: cardSubtitle(node, target) };
}
function relationParts(label) { return usesRelationKinds() ? splitRelationLabel(label, kindNameList()) : { kind: null, text: label }; }
function kindOptions(selected) {
  return relationKinds().map((kind) => `<option value="${esc(kind.name)}" title="${esc(kind.meaning)}" ${kind.name === selected ? 'selected' : ''}>${esc(kind.name)}</option>`).join('');
}
function kindHint(name) {
  const direction = relationKinds().find((kind) => kind.name === name)?.direction;
  return direction ? t('kindDirection', { direction }) : '';
}

function cloneModel(model = state.model) {
  return structuredClone(model);
}

function snapshot() {
  return cloneModel();
}

function applySnapshot(model) {
  state.model = cloneModel(model);
  state.selected = null;
  state.dirty = true;
  state.status = 'saved';
  refreshSourceDraftAfterDrawingChange();
  scheduleSave();
  renderAll();
}

function rememberEdit() {
  history.record(snapshot());
  state.dirty = true;
  state.status = 'saved';
  state.saveFailure = false;
  refreshSourceDraftAfterDrawingChange();
}

function refreshSourceDraftAfterDrawingChange() {
  if (!state.sourceOpen) return;
  const nextText = currentDocumentText();
  if (state.sourceDirty) {
    state.sourceChanged = true;
    return;
  }
  state.sourceDraft = nextText;
  const textarea = document.getElementById('source-text');
  if (textarea && document.activeElement !== textarea) textarea.value = nextText;
}

function currentDocumentText() {
  if (!state.mapId) return '';
  return replaceDocument(state.sourceText, { ...state.model, title: state.model.title });
}

function scheduleSave() {
  if (!state.mapId || state.locked || state.conflict || state.largeBlocked) return;
  state.dirty = true;
  state.saveFailure = false;
  state.status = 'saved';
  autosave.schedule();
  updateStatusOnly();
}

function setStatus(status) {
  state.status = status;
  updateStatusOnly();
}

function updateStatusOnly() {
  const element = document.getElementById('save-status');
  if (!element) return;
  const label = t(saveStatusCopyKey(state));
  const bad = state.conflict || state.saveFailure || state.status === 'failed';
  element.innerHTML = `<span class="status-mark" aria-hidden="true">${bad ? '!' : state.status === 'saved' && !state.dirty ? '✓' : '·'}</span><span class="status-label" aria-hidden="true">${esc(label)}</span>`;
  element.setAttribute('aria-label', label);
  element.setAttribute('title', label);
  element.className = `status ${state.status === 'saving' || state.status === 'pending' ? 'busy' : state.conflict || state.saveFailure || state.status === 'failed' ? 'bad' : ''}`;
  const retry = document.getElementById('retry-save');
  if (retry) retry.classList.toggle('hidden', state.status !== 'failed');
  const menuStatus = document.getElementById('menu-save-status');
  if (menuStatus) menuStatus.textContent = label;
}

function setPanelMessage(message, isError = false) {
  panelMessage = message;
  panelMessageError = isError;
  const element = document.getElementById('panel-message');
  if (element) {
    element.textContent = message;
    element.className = `panel-message ${isError ? 'error' : ''}`;
  }
}

function setNotice(message, tone = 'info') {
  state.notice = message ? { message, tone } : null;
  renderNotice();
}

// The line is drawn again only when what it says changes. A person who types in a field and then presses a button of this line
// blurs the field first, that commits and redraws everything, and a button replaced between the press and the release gets no click.
function renderNotice() {
  const host = document.getElementById('notice');
  if (!host) return;
  let className = 'banner';
  let html = '';
  if (state.conflict) {
    className = 'banner visible';
    const fromDefinition = state.conflictSource === 'definition';
    html = `<div class="banner-copy"><strong>${esc(t(fromDefinition ? 'definitionChangedTitle' : 'conflictTitle'))}</strong><span>${esc(t(fromDefinition ? 'definitionChangedBody' : 'conflictBody'))}</span></div><button data-action="reload-conflict">${esc(t('reloadMine'))}</button><button data-action="overwrite">${esc(t('overwrite'))}</button>`;
  } else if (state.largeBlocked) {
    className = 'banner visible error';
    html = `<div class="banner-copy"><strong>${esc(t('largeTitle'))}</strong></div>`;
  } else if (state.notice) {
    className = `banner visible ${state.notice.tone === 'error' ? 'error' : state.notice.tone === 'info' ? 'info' : ''}`;
    html = `<div class="banner-copy">${esc(state.notice.message)}</div><button aria-label="${esc(t('cancel'))}" data-action="dismiss-notice">×</button>`;
  }
  host.className = className;
  if (host.dataset.drawn === html) return;
  host.dataset.drawn = html;
  if (html) host.innerHTML = html; else host.replaceChildren();
}

function renderTopbar() {
  const host = document.getElementById('topbar');
  if (state.viewMode) {
    host.innerHTML = `<div class="title-area"><h1 class="title-view">${esc(state.model.title || state.mapId || t('appTitle'))}</h1></div>`;
    return;
  }
  const hasMap = Boolean(state.mapId);
  const listView = mapListView();
  const title = state.model.title || state.mapId || t('appTitle');
  const titleContent = state.titleEditing && hasMap
    ? `<input id="map-title-input" class="inline-input" aria-label="${esc(t('name'))}" value="${esc(title)}" maxlength="80">`
    : `<button class="title-edit" data-action="edit-title" aria-label="${esc(title + ' · ' + t('clickToRename'))}" title="${esc(title + ' · ' + t('clickToRename'))}" ${!hasMap || state.locked ? 'disabled' : ''}>${esc(title)}</button>`;
  host.innerHTML = `<button class="icon-button" data-action="toggle-list" aria-label="${esc(t(listView.labelKey))}" title="${esc(t(listView.labelKey))}" aria-expanded="${listView.expanded}" aria-controls="map-list">☰</button>
    ${mapTrail.length ? `<button class="icon-button" data-action="back-map" aria-label="${esc(t('backMap'))}" title="${esc(t('backMap'))}">←</button>` : ''}
    <div class="title-area">${titleContent}</div>
    <span id="save-status" class="status" role="status" aria-live="polite"></span>
    <button id="retry-save" class="icon-button ${state.status === 'failed' ? '' : 'hidden'}" data-action="retry-save" aria-label="${esc(t('retry'))}" title="${esc(t('retry'))}">↻</button>
    <nav id="edit-controls" class="top-actions" aria-label="${esc(t('mapActions'))}"></nav>`;
  renderEditControls();
  updateStatusOnly();
}

// Every copy of an action uses the same delegated handler; compact menu entries only change where the action is shown.
function renderEditControls() {
  const host = document.getElementById('edit-controls');
  if (!host || state.viewMode) return;
  const hasMap = Boolean(state.mapId);
  const disabled = !hasMap || state.locked || !toolsReady;
  const button = (action, label, symbol, classes = '', off = disabled, attributes = '') =>
    `<button class="toolbar-button ${classes}" data-action="${action}" aria-label="${esc(label)}" title="${esc(label)}" ${off ? 'disabled' : ''} ${attributes}>${symbol}<span class="button-label">${esc(label)}</span></button>`;
  const documentButton = (classes) => button('open-document', t('openDocument'), icon('file'), classes, !hasMap || !toolsReady);
  // Only when the host lists the share tool. While a sheet is open the button stays focusable (aria-disabled), so a press can say why.
  const shareButton = (classes) => (state.shareTool
    ? button('share-map', t('share'), icon('share'), `${classes} ${state.sharing ? 'busy' : ''}`, !hasMap || !toolsReady, state.sharing ? 'aria-disabled="true"' : '')
    : '');
  const connectButton = (classes) => button('connect-mode', t('connect'), icon('connect'), `${classes} ${state.connectMode ? 'selected' : ''}`, disabled, `aria-pressed="${state.connectMode}"`);
  const arrangeButton = (classes) => button('arrange', t('arrange'), icon('arrange'), classes, disabled || !state.model.nodes.length || state.arranging);
  const kindMenu = state.showKindMenu ? `<div class="kind-menu" id="kind-menu" role="menu" aria-label="${esc(t('kindMenu'))}">${KINDS.map((kind) => `<button role="menuitem" data-action="add-kind" data-kind="${kind}"><span class="kind-icon ${kind}">${icon(kind)}</span>${esc(kindLabel(kind))}</button>`).join('')}</div>` : '';
  // The share button goes before Open document: the header groups its buttons from the right, so only what stands left of a new button moves.
  host.innerHTML = `${shareButton('document-action')}${documentButton('document-action')}<span class="tool-sep document-action" aria-hidden="true"></span>
    <div class="tool-group add-group">${button('show-kinds', t('addTarget'), icon('plus'), 'primary', disabled, `aria-haspopup="menu" aria-controls="kind-menu" aria-expanded="${state.showKindMenu}"`)}${kindMenu}</div>
    ${connectButton('secondary-action')}${arrangeButton('secondary-action')}<span class="tool-sep" aria-hidden="true"></span>
    <div class="more-wrap"><button class="icon-button" data-action="toggle-more" aria-label="${esc(t('more'))}" title="${esc(t('more'))}" aria-expanded="${state.moreOpen}" aria-controls="more-menu" aria-haspopup="menu">${icon('more')}</button>
      <div id="more-menu" class="more-menu" ${state.moreOpen ? '' : 'hidden'}>
        <div role="menu" aria-label="${esc(t('more'))}">
          ${documentButton('compact-action')}${shareButton('compact-action')}${connectButton('compact-action')}${arrangeButton('compact-action')}
          ${button('toggle-source', t(state.sourceOpen ? 'closeOriginal' : 'original'), '{ }', '', !hasMap, `aria-pressed="${state.sourceOpen}"`)}
          ${button('new-map', t('newMap'), icon('plus'), '', !toolsReady)}
          ${button('reload', t(state.discardArmed ? 'discardReload' : 'reload'), '↻', '', !hasMap || !toolsReady)}
          ${button('toggle-help', t('help'), '?', '', false, `aria-haspopup="dialog" aria-expanded="${state.helpOpen}"`)}
        </div>
        <div class="menu-info"><strong>${esc(t('mapInfo'))}</strong><div>${hasMap ? `${esc(state.mapId)}.md` : esc(t('appSubtitle'))}</div><div>${state.model.nodes.length} ${esc(t('targets'))} · ${state.model.edges.length} ${esc(t('relations'))}</div><div id="menu-save-status">${esc(t(saveStatusCopyKey(state)))}</div></div>
      </div>
    </div>${state.helpOpen ? helpPopoverHtml() : ''}`;
  host.querySelectorAll('[role="menu"] button').forEach((item) => item.setAttribute('role', 'menuitem'));
}

function closeMore({ focus = false } = {}) {
  state.moreOpen = false;
  document.getElementById('more-menu')?.setAttribute('hidden', '');
  const toggle = document.querySelector('[data-action="toggle-more"]');
  toggle?.setAttribute('aria-expanded', 'false');
  if (focus) toggle?.focus();
}

function closeKinds({ focus = false } = {}) {
  state.showKindMenu = false;
  document.getElementById('kind-menu')?.remove();
  const toggle = document.querySelector('[data-action="show-kinds"]');
  toggle?.setAttribute('aria-expanded', 'false');
  if (focus) toggle?.focus();
}

function renderNewMapRow() {
  const host = document.getElementById('new-map-row');
  host.className = `new-map-inline ${state.newMapOpen ? 'visible' : ''}`;
  if (!state.newMapOpen) { host.replaceChildren(); return; }
  host.innerHTML = `<label for="new-map-title">${esc(t('newMapTitle'))}</label><input id="new-map-title" maxlength="80" placeholder="${esc(t('newMapPlaceholder'))}" value="${esc(state.newMapTitle)}" autocomplete="off"><span class="inline-error">${esc(state.newMapError)}</span><button class="primary" data-action="create-map" ${toolsReady ? '' : 'disabled'}>${esc(t('createMap'))}</button><button class="secondary" data-action="cancel-new-map">${esc(t('cancel'))}</button>`;
}

function renderMapList() {
  const host = document.getElementById('map-list');
  if (!host) return;
  // The view has no list of maps: its drawer is hidden (`#app.view`) and stays empty.
  if (state.viewMode) { host.replaceChildren(); return; }
  host.classList.toggle('open', state.drawerOpen);
  document.getElementById('workspace').classList.toggle('list-collapsed', state.listCollapsed);
  const mapRows = state.maps.map((map) => `<button class="map-item ${map.mapId === state.mapId ? 'active' : ''}" data-action="open-map" data-map-id="${esc(map.mapId)}" aria-current="${map.mapId === state.mapId ? 'page' : 'false'}"><span class="map-item-icon">${icon('map')}</span><span class="map-item-label"><span class="map-item-name">${esc(map.title || map.mapId)}</span><span class="map-item-meta">${map.readError ? `<span class="map-error-dot">● </span>${esc(t('loadErrorTitle'))}` : `${map.nodeCount} ${esc(t('targets'))} · ${map.edgeCount} ${esc(t('relations'))}`}</span></span></button>`).join('');
  const currentIds = new Set(state.model.nodes.map((node) => node.id));
  const query = state.importQuery.trim().toLocaleLowerCase();
  const importRows = state.entities.filter((entity) => !currentIds.has(entity.id) && !entity.mapIds.includes(state.mapId) && `${entity.name} ${entity.kind}`.toLocaleLowerCase().includes(query))
    .map((entity) => `<button class="import-item" data-action="import-target" data-entity-id="${esc(entity.id)}" ${state.importBusy || !toolsReady ? 'disabled' : ''}><span class="kind-icon ${esc(entity.kind)}">${icon(entity.kind)}</span><span class="map-item-label"><span class="import-name">${esc(entity.name)}</span><span class="import-meta">${esc(kindLabel(entity.kind))} · ${esc(t('mapCount', { count: entity.mapIds.length }))}</span></span><span class="import-add">＋</span></button>`).join('');
  host.innerHTML = `<div class="section-heading">${esc(t('myMaps'))}</div><div class="map-items">${mapRows || `<div class="panel-empty" style="padding:8px">${esc(t('emptyTitle'))}</div>`}</div><button class="text-button" data-action="new-map" ${!toolsReady ? 'disabled' : ''}>＋ ${esc(t('newMap'))}</button><div class="list-divider"></div><div class="section-heading">${esc(t('importFromMaps'))}</div><input class="import-search" id="import-search" value="${esc(state.importQuery)}" placeholder="${esc(t('searchTargets'))}" aria-label="${esc(t('searchTargets'))}"><div class="import-items">${importRows || `<div class="panel-empty" style="padding:8px">${esc(t('noOtherTargets'))}</div>`}</div>`;
  document.getElementById('drawer-shade').classList.toggle('visible', state.drawerOpen);
  syncListToggle();
}

function isNarrow() { return Boolean(narrowQuery?.matches); }
function mapListView() { return mapListToggleView({ narrow: isNarrow(), collapsed: state.listCollapsed, drawerOpen: state.drawerOpen }); }

// The ☰ button is changed in place. Drawing the top bar again would replace the button and drop the keyboard focus from it.
function syncListToggle() {
  const button = document.querySelector('#topbar [data-action="toggle-list"]');
  if (!button) return;
  const view = mapListView();
  button.setAttribute('aria-expanded', String(view.expanded));
  button.setAttribute('aria-label', t(view.labelKey));
  button.setAttribute('title', t(view.labelKey));
}

// One button, one handler: it folds the list on a wide screen and opens the drawer on a narrow one.
function toggleList() {
  const next = toggleMapList({ narrow: isNarrow(), collapsed: state.listCollapsed, drawerOpen: state.drawerOpen });
  state.drawerOpen = next.drawerOpen;
  if (next.collapsed !== state.listCollapsed) { state.listCollapsed = next.collapsed; listPreference.set(next.collapsed); }
  holdBoardTop(renderMapList);
  drawWorldPosition();
}

// The zoom group alone: pan, zoom and Fit all stay in the view; undo, redo and the editing controls do not exist there.
function zoomControlsHtml() {
  return `<div class="tool-group zoom-controls"><button class="icon-button" data-action="zoom-out" aria-label="${esc(t('zoomOut'))}" title="${esc(t('zoomOut'))}">−</button><button class="zoom-readout" data-action="zoom-reset" aria-label="${esc(t('zoomReset'))}" title="${esc(t('zoomReset'))}">${Math.round(state.scale * 100)}%</button><button class="icon-button" data-action="zoom-in" aria-label="${esc(t('zoomIn'))}" title="${esc(t('zoomIn'))}">＋</button><button class="toolbar-button compact" data-action="fit" aria-label="${esc(t('fit'))}" title="${esc(t('fit'))}">${esc(t('fit'))}</button></div>`;
}

function renderToolbar() {
  const host = document.getElementById('board-toolbar');
  if (!host) return;
  if (state.viewMode) { host.innerHTML = state.model.nodes.length ? zoomControlsHtml() : ''; return; }
  const disabled = !state.mapId || state.locked || !toolsReady;
  host.innerHTML = `<div class="tool-group"><button class="icon-button" data-action="undo" aria-label="${esc(t('undo') + ' (Ctrl/Cmd+Z)')}" title="${esc(t('undo') + ' (Ctrl/Cmd+Z)')}" ${!history.canUndo || disabled ? 'disabled' : ''}>↶</button><button class="icon-button" data-action="redo" aria-label="${esc(t('redo') + ' (Ctrl/Cmd+Shift+Z · Ctrl+Y)')}" title="${esc(t('redo') + ' (Ctrl/Cmd+Shift+Z · Ctrl+Y)')}" ${!history.canRedo || disabled ? 'disabled' : ''}>↷</button></div><span class="tool-sep" aria-hidden="true"></span>${zoomControlsHtml()}`;
  renderEditControls();
}

// The short guide opens from Help in More; the empty right panel remains closed.
function helpPopoverHtml() {
  return `<div class="help-popover" id="help-popover" role="dialog" aria-label="${esc(t('help'))}"><div class="panel-empty"><strong>${esc(t('noSelectionTitle'))}</strong><p><span class="guide-mark">＋</span>${esc(t('guideAdd'))}</p><p><span class="guide-mark">↗</span>${esc(t('guideConnect'))}</p><p><span class="guide-mark">✎</span>${esc(t('guideEdit'))}</p><div class="field-hint">${esc(t('moveHint'))}</div></div></div>`;
}

function openHelp() {
  state.helpOpen = true;
  state.showKindMenu = false;
  renderToolbar();
}

// Closing changes the DOM in place: a press on a toolbar button that closes the popover must not replace that button before its click.
function closeHelp() {
  if (!state.helpOpen) return;
  state.helpOpen = false;
  document.getElementById('help-popover')?.remove();
  document.querySelector('[data-action="toggle-help"]')?.setAttribute('aria-expanded', 'false');
}

function renderEmptyState() {
  const host = document.getElementById('empty-state');
  if (state.viewMode) {
    // A receiver is told the map is empty and nothing more: no add, no AI, no editing.
    if (state.model.nodes.length) host.replaceChildren();
    else host.innerHTML = `<div class="empty-board"><div class="empty-card"><p>${esc(t('viewEmpty'))}</p></div></div>`;
    return;
  }
  if (!state.mapId) {
    host.innerHTML = `<div class="empty-board"><div class="empty-card"><h2>${esc(t('emptyTitle'))}</h2><p>${esc(t('emptyBody'))}</p><input id="empty-map-title" maxlength="80" placeholder="${esc(t('newMapPlaceholder'))}" aria-label="${esc(t('newMapTitle'))}"><button class="primary" data-action="create-from-empty" ${toolsReady ? '' : 'disabled'}>${esc(t('createMap'))}</button><div class="panel-message error">${esc(state.newMapError)}</div></div></div>`;
    return;
  }
  if (state.locked) {
    const error = state.model.readError ?? state.activeReadError;
    host.innerHTML = `<div class="empty-board"><div class="empty-card"><h2>${esc(t('loadErrorTitle'))}</h2><p>${esc(error ? t('sourceInvalid', { line: error.line, reason: error.reason }) : t('errorInvalid'))}</p><button class="secondary" data-action="fix-original">${esc(t('fixOriginal'))}</button></div></div>`;
    return;
  }
  if (!state.model.nodes.length) {
    host.innerHTML = `<div class="empty-board"><div class="empty-card"><h2>${esc(t('startTitle'))}</h2><p>${esc(t('startBody'))}</p><button class="primary" data-action="show-kinds">＋ ${esc(t('addTarget'))}</button></div></div>`;
    return;
  }
  host.replaceChildren();
}

function getPosition(nodeId) {
  return state.model.positions[nodeId] ?? { x: 240, y: 180 };
}

function edgeScreenPoints(edge) {
  const from = getPosition(edge.from);
  const to = getPosition(edge.to);
  const fromNode = state.model.nodes.find((node) => node.id === edge.from);
  const toNode = state.model.nodes.find((node) => node.id === edge.to);
  const fromSize = cardSize(edge.from), toSize = cardSize(edge.to);
  const fromRight = from.x <= to.x;
  const startX = (from.x + OFFSET + (fromRight ? fromSize.w : 0)) * state.scale + state.panX;
  const endX = (to.x + OFFSET + (fromRight ? 0 : toSize.w)) * state.scale + state.panX;
  const startY = (from.y + OFFSET + fromSize.h / 2) * state.scale + state.panY;
  const endY = (to.y + OFFSET + toSize.h / 2) * state.scale + state.panY;
  if (!fromNode || !toNode) return null;
  return { startX, startY, endX, endY };
}

// ---- relation lines
// The lines are drawn from lib/relation-route.mjs, which needs only the card positions. They are not stored in the map file: whenever the
// positions, a relation name or the card width change, the signature below changes and the lines are laid again, in slices so that the
// screen stays usable. Until the new lines are ready a line is drawn as the plain curve from card side to card side, never from an old path.
const routing = { signature: null, routes: new Map(), drawn: null, job: null, token: 0, cache: [], startedAt: 0, timer: null };

function routeInput() {
  const cards = state.model.nodes.map((node) => ({ id: node.id, ...getPosition(node.id), ...cardSize(node.id) }));
  const edges = state.model.edges.map((edge) => ({ from: edge.from, to: edge.to, label: edge.label }));
  const pills = state.model.edges.map((edge) => estimatePillSize(edge.label, relationParts(edge.label)));
  return { cards, edges, direction: state.model.direction, pills };
}

function setRouteProgress(text) {
  const chip = document.getElementById('route-progress');
  if (!chip) return;
  chip.textContent = text;
  chip.hidden = !text;
}

// Called from renderBoard: compares what the lines depend on with what they were laid for, and starts laying them again when it changed.
function syncRoutes() {
  if (state.locked || !state.mapId || !state.model.nodes.length) {
    routing.token++; routing.signature = null; routing.routes = new Map(); routing.drawn = null; routing.job = null;
    if (!state.arranging) setRouteProgress('');
    return;
  }
  const input = routeInput();
  const signature = routeSignature(input);
  if (signature === routing.signature) return;
  routing.signature = signature;
  const token = ++routing.token;
  const cached = routing.cache.find((entry) => entry.signature === signature);
  if (cached) {
    routing.routes = cached.routes; routing.drawn = { ...input, routes: cached.routes }; routing.job = null;
    if (!state.arranging) setRouteProgress('');
    return;
  }
  // Lines that still hold (nothing they stand on moved) stay on screen while the rest is laid; the others show as curves.
  routing.routes = keepRoutes(routing.drawn, input);
  routing.drawn = { ...input, routes: routing.routes };
  routing.job = createRouteJob(input);
  routing.startedAt = performance.now();
  pumpRoutes(token, input, signature);
}

function pumpRoutes(token, input, signature) {
  clearTimeout(routing.timer);
  routing.timer = setTimeout(() => {
    if (token !== routing.token || !routing.job) return;
    const done = routing.job.step(10);
    const elapsed = performance.now() - routing.startedAt;
    if (!done) {
      if (elapsed > 1000 && !state.arranging) setRouteProgress(t('routing'));
      pumpRoutes(token, input, signature);
      return;
    }
    const result = routing.job.result();
    routing.job = null;
    const map = new Map();
    input.edges.forEach((edge, index) => { if (result.routes[index]) map.set(routeKey(edge), result.routes[index]); });
    routing.routes = map;
    routing.drawn = { ...input, routes: map };
    routing.cache.push({ signature, routes: map });
    if (routing.cache.length > 6) routing.cache.shift();
    routeMetrics.routing = { ms: Math.round(elapsed), edges: input.edges.length, ...result.stats };
    if (!state.arranging) setRouteProgress('');
    renderEdges();
    placeLabels();
  }, 0);
}

// The finished line of an edge, or null: not laid yet, could not be laid, or an end of it is being dragged right now.
function routeFor(edge) {
  const dragged = state.drag?.type === 'node' ? state.drag.id : null;
  if (dragged && (edge.from === dragged || edge.to === dragged)) return null;
  const route = routing.routes.get(routeKey(edge));
  return route?.ok ? route : null;
}

// Where the pill of an edge is drawn (card coordinates): the spot the router found, or the middle between the two cards.
function labelCenter(edge) {
  const route = routeFor(edge);
  if (route?.label) return { x: route.label.x, y: route.label.y };
  const from = getPosition(edge.from);
  const to = getPosition(edge.to);
  const a = cardSize(edge.from), b = cardSize(edge.to);
  return { x: (from.x + a.w / 2 + to.x + b.w / 2) / 2, y: (from.y + a.h / 2 + to.y + b.h / 2) / 2 };
}

function placeLabels() {
  const buttons = document.querySelectorAll('#edge-labels .edge-label');
  if (buttons.length !== state.model.edges.length) { renderBoard(); return; }
  state.model.edges.forEach((edge, index) => {
    const center = labelCenter(edge);
    buttons[index].style.left = `${OFFSET + center.x}px`;
    buttons[index].style.top = `${OFFSET + center.y}px`;
  });
}

// A polyline in screen pixels with rounded corners (radius 8, as the workflow graph in crewx-ui draws its lines).
function polylinePath(points) {
  const screen = points.map((point) => ({ x: (point.x + OFFSET) * state.scale + state.panX, y: (point.y + OFFSET) * state.scale + state.panY }));
  if (screen.length < 3) return screen.map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x} ${point.y}`).join(' ');
  let d = `M ${screen[0].x} ${screen[0].y}`;
  for (let i = 1; i < screen.length - 1; i++) {
    const before = screen[i - 1], corner = screen[i], after = screen[i + 1];
    const lengthIn = Math.hypot(corner.x - before.x, corner.y - before.y);
    const lengthOut = Math.hypot(after.x - corner.x, after.y - corner.y);
    const radius = Math.min(8, lengthIn / 2, lengthOut / 2);
    if (radius < 1) { d += ` L ${corner.x} ${corner.y}`; continue; }
    d += ` L ${corner.x - ((corner.x - before.x) / lengthIn) * radius} ${corner.y - ((corner.y - before.y) / lengthIn) * radius} Q ${corner.x} ${corner.y} ${corner.x + ((after.x - corner.x) / lengthOut) * radius} ${corner.y + ((after.y - corner.y) / lengthOut) * radius}`;
  }
  const last = screen[screen.length - 1];
  return `${d} L ${last.x} ${last.y}`;
}

function renderEdges() {
  const svg = document.getElementById('edges');
  const viewport = document.getElementById('board-viewport');
  if (!svg || !viewport) return;
  const rect = viewport.getBoundingClientRect();
  svg.setAttribute('viewBox', `0 0 ${Math.max(1, rect.width)} ${Math.max(1, rect.height)}`);
  svg.setAttribute('width', String(Math.max(1, rect.width)));
  svg.setAttribute('height', String(Math.max(1, rect.height)));
  const selectedEdgeIndex = state.selected?.type === 'edge' ? state.model.edges.findIndex((edge) => edgeKey(edge) === state.selected.key) : -1;
  const edgeMarkup = state.model.edges.map((edge, index) => {
    const route = routeFor(edge);
    let d;
    if (route) d = polylinePath(route.points);
    else {
      const points = edgeScreenPoints(edge);
      if (!points) return '';
      const { startX, startY, endX, endY } = points;
      const distance = Math.max(44, Math.abs(endX - startX) * 0.48);
      const direction = endX >= startX ? 1 : -1;
      d = `M ${startX} ${startY} C ${startX + direction * distance} ${startY}, ${endX - direction * distance} ${endY}, ${endX} ${endY}`;
    }
    return `<path class="edge-hit" d="${d}" data-edge-index="${index}"/><path class="edge-path ${index === selectedEdgeIndex ? 'selected' : ''}" d="${d}" data-edge-index="${index}"/>`;
  }).join('');
  let linkMarkup = '';
  if (state.pendingPointer?.type === 'link' && state.pendingPointer.screen) {
    const origin = state.pendingPointer.startScreen;
    const end = state.pendingPointer.screen;
    const distance = Math.max(30, Math.abs(end.x - origin.x) * 0.5);
    const direction = end.x >= origin.x ? 1 : -1;
    linkMarkup = `<path class="edge-path" stroke-dasharray="5 5" d="M ${origin.x} ${origin.y} C ${origin.x + direction * distance} ${origin.y}, ${end.x - direction * distance} ${end.y}, ${end.x} ${end.y}"/>`;
  }
  svg.innerHTML = `${edgeMarkup}${linkMarkup}`;
  const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
  defs.innerHTML = '<marker id="relation-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto" markerUnits="strokeWidth"><path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke"/></marker>';
  svg.prepend(defs);
  for (const path of svg.querySelectorAll('.edge-path')) path.setAttribute('marker-end', 'url(#relation-arrow)');
}

function edgeKey(edge) {
  return `${edge.from}\u0000${edge.to}\u0000${edge.label}`;
}

// A note's link markup, for the view: the words only. A view opens no link (no openLink, no other document).
function noteText(note) {
  return String(note ?? '').replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1');
}

function richNote(note) {
  if (state.viewMode) return esc(noteText(note));
  const text = String(note ?? '');
  const pattern = /\[([^\]]+)\]\(([^)]+)\)/g;
  let result = '';
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    result += esc(text.slice(cursor, index));
    result += `<a href="#" data-note-link="${encodeURIComponent(match[2])}" aria-label="${esc(match[1])}">${esc(match[1])}</a>`;
    cursor = index + match[0].length;
  }
  return result + esc(text.slice(cursor));
}

function renderBoard() {
  const world = document.getElementById('world');
  world.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.scale})`;
  const nodesHost = document.getElementById('nodes');
  nodesHost.innerHTML = state.model.nodes.map((node) => {
    const position = getPosition(node.id);
    const selected = state.selected?.type === 'node' && state.selected.id === node.id;
    const connecting = state.connectStart === node.id;
    const view = viewOf(node);
    const card = `<article class="card ${selected ? 'selected' : ''} ${connecting ? 'connect-source' : ''}" data-node-id="${esc(node.id)}" tabindex="0" role="button" aria-label="${esc(`${view.name}, ${kindLabel(view.kind)}`)}" aria-pressed="${selected}" style="left:${position.x + OFFSET}px;top:${position.y + OFFSET}px"><div class="card-top"><span class="kind-icon ${esc(view.kind)}">${icon(view.kind)}</span><span class="kind-label">${esc(kindLabel(view.kind))}</span>${!state.viewMode && state.model.details[node.id] ? `<button class="detail-badge" data-action="open-detail-map" data-target-id="${esc(node.id)}" aria-label="${esc(t('openDetailMap'))}" title="${esc(t('openDetailMap'))}">${icon('map')}</button>` : ''}</div><div class="card-name"${state.viewMode ? '' : ' data-action="inline-name"'}>${esc(view.name)}</div><div class="card-note">${view.subtitle ? richNote(view.subtitle) : state.viewMode ? '' : esc(t('emptyNote'))}</div>${state.viewMode ? '' : `<button class="port in" data-port="in" aria-label="${esc(t('connect'))} ${esc(view.name)}"></button><button class="port out" data-port="out" aria-label="${esc(t('connect'))} ${esc(view.name)}"></button>`}</article>`;
    return card;
  }).join('');
  // offset dimensions are in world pixels, independent of the current pan/zoom. Never measure transformed client rectangles.
  cardSizes.clear();
  for (const card of nodesHost.querySelectorAll('.card')) cardSizes.set(card.dataset.nodeId, { w: card.offsetWidth, h: card.offsetHeight });
  if (pendingPlacement) {
    state.model.positions = autoLayout(state.model.nodes, state.model.edges, pendingPlacement, cardSizes);
    pendingPlacement = null;
    for (const card of nodesHost.querySelectorAll('.card')) {
      const point = getPosition(card.dataset.nodeId);
      card.style.left = `${point.x + OFFSET}px`; card.style.top = `${point.y + OFFSET}px`;
    }
  }
  syncRoutes();
  const labelHost = document.getElementById('edge-labels');
  labelHost.innerHTML = state.model.edges.map((edge, index) => {
    const center = labelCenter(edge);
    const left = OFFSET + center.x;
    const top = OFFSET + center.y;
    const selected = state.selected?.type === 'edge' && state.selected.key === edgeKey(edge);
    const parts = relationParts(edge.label);
    const pill = parts.kind === null
      ? esc(edge.label || '↔')
      : `<span class="pill-kind tone${kindTone(parts.kind, kindNameList())}">${esc(parts.kind)}</span>${parts.text ? `<span class="pill-text">${esc(parts.text)}</span>` : ''}`;
    return `<button class="edge-label ${parts.kind === null ? '' : 'typed'} ${selected ? 'selected' : ''}" data-edge-index="${index}" style="left:${left}px;top:${top}px"${state.viewMode ? '' : ` title="${esc(t('clickToRename'))}"`}>${pill}</button>`;
  }).join('');
  renderEdges();
  renderEmptyState();
}

function selectNode(id, { keepCards = false } = {}) {
  if (state.selected?.type === 'node' && state.selected.id === id) return;
  state.selected = { type: 'node', id };
  state.connectStart = null;
  refreshModelContext();
  if (keepCards) {
    for (const card of document.querySelectorAll('.card')) {
      const selected = card.dataset.nodeId === id;
      card.classList.toggle('selected', selected);
      card.setAttribute('aria-pressed', String(selected));
    }
    renderPanel();
    renderEdges();
  } else renderAll();
}

function selectEdge(edge) {
  if (state.selected?.type === 'edge' && state.selected.key === edgeKey(edge)) return;
  state.selected = { type: 'edge', key: edgeKey(edge) };
  state.connectStart = null;
  refreshModelContext();
  renderAll();
}

function selectedNode() {
  if (state.selected?.type !== 'node') return null;
  return state.model.nodes.find((node) => node.id === state.selected.id) ?? null;
}

function selectedEdge() {
  if (state.selected?.type !== 'edge') return null;
  return state.model.edges.find((edge) => edgeKey(edge) === state.selected.key) ?? null;
}

function relationOptions(selectedValue = '') {
  return state.model.nodes.map((node) => `<option value="${esc(node.id)}" ${node.id === selectedValue ? 'selected' : ''}>${esc(viewOf(node).name)}</option>`).join('');
}

function panelKind() { return selectedNode() ? 'node' : selectedEdge() ? 'edge' : null; }

// The panel's column exists only while the panel is shown: a card, a relation line or the original is picked, and a map is open.
// Opening it for a card may push that card out of the narrowed board, so the board moves just far enough to show it again. The zoom
// and every other card stay where they are (no automatic fit).
function syncPanelLayout() {
  const shown = panelVisible({ mapId: state.mapId, sourceOpen: state.sourceOpen, selectedKind: panelKind() });
  if (shown === panelShown) return;
  holdBoardTop(() => {
    panelShown = shown;
    document.querySelector('.main')?.classList.toggle('has-panel', shown);
  });
  if (shown && panelKind() === 'node' && !restoringView) revealSelectedCard();
  drawWorldPosition();
}

// Keep the cards at the same screen row if a work-surface change moves the board top.
// The compact header and bottom view toolbar do not wrap as the panel or list changes width.
function holdBoardTop(change) {
  const viewport = document.getElementById('board-viewport');
  const topBefore = viewport.getBoundingClientRect().top;
  change();
  state.panY = panForBoardTop(state.panY, topBefore, viewport.getBoundingClientRect().top);
}

function drawWorldPosition() {
  document.getElementById('world').style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.scale})`;
  renderEdges();
}

function revealSelectedCard() {
  const node = selectedNode();
  if (!node) return;
  const rect = document.getElementById('board-viewport').getBoundingClientRect();
  const position = getPosition(node.id);
  const size = cardSize(node.id);
  const next = revealPan(state, { x: position.x + OFFSET, y: position.y + OFFSET, width: size.w, height: size.h }, { width: rect.width, height: rect.height });
  state.panX = next.panX;
  state.panY = next.panY;
}

function panelHead(titleHtml) {
  return `<div class="panel-head">${titleHtml}<button class="icon-button panel-close" data-action="close-panel" aria-label="${esc(t('closePanel'))}" title="${esc(t('closePanel'))}">×</button></div>`;
}

// The same function the top bar's `원본` button runs, so closing the original from the panel can never differ from closing it there.
function toggleSource() {
  state.sourceOpen = !state.sourceOpen;
  state.sourceDirty = false;
  state.sourceDraft = state.sourceText;
  sourceParseError = state.activeReadError ?? null;
  renderAll();
}

function releaseSelection() {
  const was = state.selected;
  if (!was) return;
  state.selected = null;
  refreshModelContext();
  renderAll();
  const back = was.type === 'node'
    ? document.querySelector(`[data-node-id="${CSS.escape(was.id)}"]`)
    : document.querySelector(`.edge-label[data-edge-index="${state.model.edges.findIndex((edge) => edgeKey(edge) === was.key)}"]`);
  back?.focus({ preventScroll: true });
}

// ×: the original closes as `원본` closes it; a card or a relation line is let go.
function closePanel() {
  if (state.sourceOpen) {
    toggleSource();
    document.querySelector('#topbar [data-action="toggle-source"]')?.focus({ preventScroll: true });
    return;
  }
  releaseSelection();
}

// A line is drawn again on selection, so its focus is put back on it.
function pickViewItem(item) {
  if (item.classList.contains('card')) {
    selectNode(item.dataset.nodeId, { keepCards: true });
    return;
  }
  const index = Number(item.dataset.edgeIndex);
  const edge = state.model.edges[index];
  if (!edge) return;
  selectEdge(edge);
  document.querySelector(`.edge-label[data-edge-index="${index}"]`)?.focus({ preventScroll: true });
}

// The view's side panel: the same column and close button, text only. Its lines are the ones in this map (the view has no others).
function viewLinesHtml(id) {
  const items = connectionItems(id);
  const nameOf = (other) => viewOf(state.model.nodes.find((node) => node.id === other) ?? { id: other, name: other, kind: 'other', note: '' }).name;
  const rows = items.map((item) => {
    const text = item.kind === null ? item.label : item.text;
    return `<div class="conn-row current"><span class="conn-dir">${item.dir === 'out' ? '→' : '←'}</span><span class="conn-main">${text ? `<span class="conn-text">${esc(text)}</span>` : ''}<span class="conn-other">${esc(nameOf(item.otherId))}</span></span></div>`;
  }).join('');
  return `<div class="panel-divider"></div><div class="section-label" id="connections-label">${esc(t('viewLines'))} · ${items.length}</div>${items.length
    ? `<div class="connections" aria-labelledby="connections-label">${rows}</div>`
    : `<div class="field-hint">${esc(t('noConnections'))}</div>`}`;
}

// The body of a card's panel in the view (its head is the same head the edit panel draws, see nodePanelHtml).
function viewNodeBody(node) {
  const view = viewOf(node);
  const note = noteText(view.subtitle);
  return `<dl class="def-table"><div class="def-row"><dt>${esc(t('kind'))}</dt><dd>${esc(kindLabel(view.kind))}</dd></div>${note ? `<div class="def-row"><dt>${esc(t('note'))}</dt><dd>${esc(note)}</dd></div>` : ''}</dl>${viewLinesHtml(node.id)}`;
}

function viewEdgeBody(edge) {
  const nameOf = (id) => viewOf(state.model.nodes.find((node) => node.id === id) ?? { id, name: id, kind: 'other', note: '' }).name;
  return `<dl class="def-table"><div class="def-row"><dt>${esc(t('from'))}</dt><dd>${esc(nameOf(edge.from))}</dd></div><div class="def-row"><dt>${esc(t('to'))}</dt><dd>${esc(nameOf(edge.to))}</dd></div></dl>`;
}

function renderPanel() {
  syncPanelLayout();
  const host = document.getElementById('sidepanel');
  if (!panelShown) { host.replaceChildren(); return; }
  if (state.sourceOpen && state.mapId) {
    if (!state.sourceDraft && !state.sourceDirty) state.sourceDraft = state.sourceText;
    const sourceError = sourceParseError ?? (state.model.readError ? state.model.readError : null);
    host.innerHTML = `<div class="source-pane">${panelHead(`<h3>${esc(t('sourceTitle'))}</h3>`)}<p>${esc(t('sourceDescription'))}</p>${state.sourceChanged ? `<div class="banner visible info" style="display:flex;padding:8px 10px;border:1px solid #ddd5ff;border-radius:8px">${esc(t('sourceChanged'))}<button class="text-button" data-action="refresh-source">${esc(t('refreshSource'))}</button></div>` : ''}<textarea class="source-area" id="source-text" spellcheck="false" aria-label="${esc(t('sourceTitle'))}">${esc(state.sourceDraft || state.sourceText)}</textarea><div class="source-error" id="source-error">${sourceError ? esc(t('sourceInvalid', { line: sourceError.line, reason: sourceError.reason })) : ''}</div><div class="source-footer"><button class="secondary" data-action="refresh-source">${esc(t('refreshSource'))}</button><button class="primary" data-action="apply-source" ${!toolsReady ? 'disabled' : ''}>${esc(t('applySource'))}</button></div></div>`;
    return;
  }
  const node = selectedNode();
  const edge = selectedEdge();
  if (!node && !edge) { host.replaceChildren(); return; }
  if (node) {
    host.innerHTML = nodePanelHtml(node);
    return;
  }
  host.innerHTML = edgePanelHtml(edge);
}

// A relation line's panel. The view draws the same head with the line's name, and its two ends and its name as text.
function edgePanelHtml(edge) {
  const head = panelHead(`<div class="panel-title">${esc(state.viewMode ? edge.label || '↔' : t('editRelation'))}</div>`);
  if (state.viewMode) return `${head}${viewEdgeBody(edge)}`;
  const fromName = viewOf(state.model.nodes.find((item) => item.id === edge.from) ?? { id: edge.from, name: edge.from, kind: 'other', note: '' }).name;
  const toName = viewOf(state.model.nodes.find((item) => item.id === edge.to) ?? { id: edge.to, name: edge.to, kind: 'other', note: '' }).name;
  const parts = relationParts(edge.label);
  const labelFields = usesRelationKinds()
    ? `<div class="field"><label for="edge-kind">${esc(t('relationKind'))}</label><select id="edge-kind"><option value="">${esc(t('noKind'))}</option>${kindOptions(parts.kind)}</select><div class="field-hint" id="edge-kind-hint">${esc(kindHint(parts.kind))}</div></div><div class="field"><label for="edge-text">${esc(t('relationText'))}</label><input id="edge-text" maxlength="${descriptionLimit(parts.kind)}" value="${esc(parts.text)}"><div class="field-hint" id="edge-text-hint">${esc(t('charsLeft', { count: descriptionLimit(parts.kind) - [...parts.text].length }))}</div></div>`
    : `<div class="field"><label for="edge-label">${esc(t('relationName'))}</label><input id="edge-label" maxlength="40" value="${esc(edge.label)}"></div>`;
  return `${head}<div class="field"><label for="edge-from">${esc(t('from'))}</label><select id="edge-from">${relationOptions(edge.from)}</select></div><div class="field"><label for="edge-to">${esc(t('to'))}</label><select id="edge-to">${relationOptions(edge.to)}</select></div>${labelFields}<div class="field"><label for="edge-note">${esc(t('note'))}</label><textarea id="edge-note" maxlength="280">${esc(edge.note)}</textarea></div><button class="secondary" data-action="reverse-edge">⇄ ${esc(t('reverse'))}</button><div id="panel-message" class="panel-message ${panelMessageError ? 'error' : ''}">${esc(panelMessage || `${fromName} → ${toName}`)}</div><div class="panel-divider"></div><button class="danger-button" data-action="remove-edge">${esc(t('deleteRelation'))}</button>`;
}

// A column value of the definition table. In `근거` and `파일` a path to a document can be pressed (the note links use the same handler).
function definitionValueHtml(key, value) {
  if (!LINKABLE_KEYS.includes(key)) return esc(value);
  return splitLinkable(value).map((part) => {
    if (!part.target) return esc(part.text);
    const raw = part.target.startsWith('https://') ? part.target : `/${part.target}`;
    return `<a href="#" data-note-link="${encodeURIComponent(raw)}" aria-label="${esc(part.text)}">${esc(part.text)}</a>`;
  }).join('');
}

function definitionTableHtml(target) {
  const known = new Set((state.ontology?.attributes ?? []).map((attribute) => attribute.key));
  const rows = [[t('name'), target.name, false], [t('kind'), target.kind, false], ...target.attrs.map((attribute) => [attribute.key, attribute.value, known.size > 0 && !known.has(attribute.key), attribute.key])];
  return `<dl class="def-table">${rows.map(([label, value, unknown, key]) => `<div class="def-row ${unknown ? 'unknown' : ''}"><dt>${esc(label)}</dt><dd ${unknown ? `title="${esc(t('unknownColumn'))}"` : ''}>${definitionValueHtml(key ?? '', value)}</dd></div>`).join('')}</dl>`;
}

// Every relation of one target over all maps. The other maps come from `links` (as the file was when loaded); this map comes from
// the drawing, so an edit that is not saved yet is in it. A line of another map opens that map and selects this target.
function connectionItems(id) {
  const names = kindNameList();
  const live = state.mapId ? linksFromEdges(state.mapId, state.model.edges, names) : [];
  const others = state.links.filter((link) => link.mapId !== state.mapId);
  return linksOfTarget([...live, ...others], id).map((item) => ({ ...item, current: item.mapId === state.mapId }));
}

function connectionsHtml(node) {
  const items = connectionItems(node.id);
  const names = kindNameList();
  const mapTitle = (mapId) => state.maps.find((map) => map.mapId === mapId)?.title || mapId;
  const nameOf = (id) => {
    const inMap = state.model.nodes.find((item) => item.id === id);
    return (inMap ? viewOf(inMap).name : state.entities.find((entity) => entity.id === id)?.name) ?? id;
  };
  const row = (item) => {
    const text = item.kind === null ? item.label : item.text;
    const main = `<span class="conn-dir">${item.dir === 'out' ? '→' : '←'}</span><span class="conn-main">${text ? `<span class="conn-text">${esc(text)}</span>` : ''}<span class="conn-other">${esc(nameOf(item.otherId))}</span></span><span class="conn-map">${esc(item.current ? t('thisMap') : mapTitle(item.mapId))}</span>`;
    return item.current
      ? `<div class="conn-row current">${main}</div>`
      : `<button class="conn-row" data-action="open-link-map" data-map-id="${esc(item.mapId)}" data-target-id="${esc(node.id)}" title="${esc(t('openThatMap'))}">${main}</button>`;
  };
  const groups = groupByKind(items, names);
  const body = items.length === 0
    ? `<div class="field-hint">${esc(t('noConnections'))}</div>`
    : groups.map((group) => `<div class="conn-group">${names.length === 0 ? '' : `<div class="conn-kind">${group.kind === null ? esc(t('noKindGroup')) : `<span class="pill-kind tone${kindTone(group.kind, names)}">${esc(group.kind)}</span>`}<span class="conn-count">${group.items.length}</span></div>`}${group.items.map(row).join('')}</div>`).join('');
  return `<div class="panel-divider"></div><div class="section-label" id="connections-label">${esc(t('connections'))} · ${items.length}</div><div class="connections" aria-labelledby="connections-label">${body}</div>`;
}

function nodePanelHtml(node) {
  const view = viewOf(node);
  const head = panelHead(`<div class="panel-title">${esc(state.viewMode ? view.name : t('editTarget'))}</div>`);
  if (state.viewMode) return `${head}${viewNodeBody(node)}`;
  const target = view.target;
  const hasDefinitions = Boolean(state.ontology) && state.ontology.targets.length > 0;
  const shared = state.entities.find((entity) => entity.id === node.id)?.mapIds.filter((mapId) => mapId !== state.mapId).length ?? 0;
  const kindOption = KINDS.includes(node.kind) ? '' : `<option value="${esc(node.kind)}" selected>${esc(node.kind)}</option>`;
  const openDefinition = `<button class="text-button" data-action="open-definitions" ${toolsReady ? '' : 'disabled'}>${esc(t('openDefinition'))}</button>`;
  const identity = target
    ? `<div class="def-head"><span class="def-badge">${esc(t('definition'))}</span>${openDefinition}</div>${definitionTableHtml(target)}<div class="field-hint">${esc(t('definitionLocked'))}</div>`
    : `<div class="field"><label for="node-name">${esc(t('name'))}</label><input id="node-name" maxlength="80" value="${esc(node.name)}"></div><div class="field"><label for="node-kind">${esc(t('kind'))}</label><select id="node-kind">${kindOption}${KINDS.map((kind) => `<option value="${kind}" ${kind === node.kind ? 'selected' : ''}>${esc(kindLabel(kind))}</option>`).join('')}</select></div>${hasDefinitions ? `<div class="def-missing"><span class="def-badge none">${esc(t('noDefinition'))}</span>${openDefinition}<div class="field-hint">${esc(t('noDefinitionHint'))}</div></div>` : ''}`;
  const noteLabel = hasDefinitions ? t('mapNote') : t('note');
  const noteHint = hasDefinitions ? t('mapNoteHint') : t('shortNote');
  const relationFields = usesRelationKinds()
    ? `<div class="field"><label for="relation-kind">${esc(t('relationKind'))}</label><select id="relation-kind"><option value="">${esc(t('noKind'))}</option>${kindOptions(null)}</select></div><div class="field"><label for="relation-name">${esc(t('relationText'))}</label><input id="relation-name" maxlength="40" placeholder="${esc(t('relationNamePlaceholder'))}"></div>`
    : `<div class="field"><label for="relation-name">${esc(t('relationName'))}</label><input id="relation-name" maxlength="40" placeholder="${esc(t('relationNamePlaceholder'))}"></div>`;
  return `${head}${identity}${detailMapFieldHtml(node)}<div class="field"><label for="node-note">${esc(noteLabel)}</label><textarea id="node-note" maxlength="280" placeholder="${esc(t('emptyNote'))}">${esc(node.note)}</textarea><div class="field-hint">${esc(noteHint)}</div></div>${shared ? `<div class="shared-copy">${esc(t('alsoInMaps', { count: shared }))}</div>` : ''}<div class="section-label">${esc(t('addRelation'))}</div><div class="field"><label for="relation-target">${esc(t('to'))}</label><select id="relation-target"><option value="">${esc(t('selectTarget'))}</option>${relationOptions()}</select></div>${relationFields}<button class="primary" data-action="add-relation" ${state.model.nodes.length < 2 || state.locked ? 'disabled' : ''}>＋ ${esc(t('addRelation'))}</button><div id="panel-message" class="panel-message ${panelMessageError ? 'error' : ''}">${esc(panelMessage)}</div><div class="panel-divider"></div><button class="danger-button" data-action="remove-node">${esc(t('removeTarget'))}</button>${connectionsHtml(node)}`;
}

function detailMapFieldHtml(node) {
  const selected = state.model.details[node.id] ?? '';
  const options = detailMapOptions(state.maps, state.mapId, selected);
  return `<div class="field"><label for="node-detail-map">${esc(t('detailMap'))}</label><select id="node-detail-map"><option value="">${esc(t('noDetailMap'))}</option>${options.map((map) => `<option value="${esc(map.mapId)}" ${map.mapId === selected ? 'selected' : ''}>${esc(map.unlisted ? t('unlistedDetailMap', { mapId: map.mapId }) : `${map.title} · ${map.mapId}.md`)}</option>`).join('')}</select>${selected ? `<button class="secondary detail-open" data-action="open-detail-map" data-target-id="${esc(node.id)}">${esc(t('openDetailMap'))}</button>` : ''}</div>`;
}

function commitDetailMap(mapId) {
  const node = selectedNode();
  if (!node || state.locked || (state.model.details[node.id] ?? '') === mapId) return;
  rememberEdit();
  if (mapId) state.model.details[node.id] = mapId;
  else delete state.model.details[node.id];
  scheduleSave();
  renderAll();
}

function renderAll() {
  if (state.viewFailureShown) { drawViewFailure(); return; }
  syncPanelLayout();
  renderTopbar();
  decorateTopbarControls();
  renderNewMapRow();
  renderNotice();
  renderMapList();
  renderToolbar();
  renderBoard();
  renderPanel();
}

function decorateTopbarControls() {
  for (const button of document.querySelectorAll('#topbar [data-action]')) {
    const action = button.dataset.action;
    const label = action === 'open-document' ? t('openDocument')
      : action === 'toggle-source' ? t(state.sourceOpen ? 'closeOriginal' : 'original')
      : action === 'new-map' ? t('newMap')
      : action === 'reload' ? t(state.discardArmed ? 'discardReload' : 'reload')
      : action === 'retry-save' ? t('retry')
      : button.getAttribute('aria-label') || '';
    if (!label) continue;
    button.setAttribute('aria-label', label);
    button.setAttribute('title', label);
  }
}

function refreshModelContext() {
  if (state.viewMode || !state.mapId || typeof app.updateModelContext !== 'function') return;
  const selected = selectedNode();
  const selectedView = selected ? viewOf(selected) : null;
  const selectedText = selected ? ` Selected: ${selectedView.name} (${selected.id}, ${kindLabel(selectedView.kind)}).` : '';
  void app.updateModelContext({ content: [{ type: 'text', text: `Relation Map: ${state.mapId}.md in docs/relation-maps, ${state.model.nodes.length} targets, ${state.model.edges.length} relations.${selectedText}` }] }).catch(() => {});
}

function chunksFor(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  const encoded = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const chunks = encoded.match(/.{1,4096}/g) ?? [];
  return { bytes: bytes.length, chunks };
}

async function callAction(actionId, input = {}, mode = 'normal') {
  // The view calls no App tool: its one document comes from startView (crewx_files_read).
  if (state.viewMode) return null;
  if (!toolsReady || !actionToolName) {
    setNotice(t('errorGeneric'), 'error');
    return null;
  }
  // One call at a time: CrewX answers a second one while the first runs with ACTION_IN_FLIGHT, and `openLink` is refused meanwhile.
  return queue.run(async () => {
    pendingActionId = actionId;
    pendingActionMode = mode;
    try {
      const result = await app.callServerTool({ name: actionToolName, arguments: actionToolArguments(actionId, input) });
      return routeResult(result, actionId, mode);
    } catch (error) {
      return routeResult({ isError: true, error: { code: error?.code }, content: [{ type: 'text', text: String(error?.message ?? '') }] }, actionId, mode);
    }
  });
}

function routeResult(result, actionId, mode = 'normal') {
  const pending = isPendingResult(result);
  if (pendingActionId === actionId) actionAwaiting = pending;
  const data = handleResult(result, actionId, mode);
  if (!pending && pendingActionId === actionId) pendingActionId = null;
  return data;
}

function resultData(result) {
  const structured = result?.structuredContent;
  if (structured && typeof structured === 'object') {
    if (structured.result && typeof structured.result === 'object') return structured.result;
    if (structured.output && typeof structured.output === 'object') return structured.output;
    return structured;
  }
  for (const part of result?.content ?? []) {
    if (part.type !== 'text') continue;
    try { const parsed = JSON.parse(part.text); return parsed.result ?? parsed; } catch { /* A plain-text tool result is handled below. */ }
  }
  return {};
}

function resultErrorCode(result) {
  const structured = result?.structuredContent;
  const structuredCode = structured?.error?.code ?? structured?.code ?? structured?.rejected?.code;
  if (typeof structuredCode === 'string') return structuredCode;
  const text = (result?.content ?? []).filter((part) => part.type === 'text').map((part) => part.text).join('\n');
  try {
    const parsed = JSON.parse(text);
    const code = parsed?.error?.code ?? parsed?.code ?? parsed?.rejected?.code ?? parsed?.result?.error?.code;
    if (typeof code === 'string') return code;
  } catch { /* The bridge may surface a short code as plain text. */ }
  return text.match(/\b(MAP_[A-Z_]+|TITLE_INVALID|CHUNKS_INVALID|DOCUMENT_CHANGED)\b/)?.[1] ?? '';
}

function displayError(code) {
  return ({
    MAP_ID_INVALID: 'errorMapId', MAP_NOT_FOUND: 'errorMapNotFound', TITLE_INVALID: 'errorTitle',
    CHUNKS_INVALID: 'errorChunks', DOCUMENT_CHANGED: 'errorChanged', MAP_INVALID: 'errorInvalid', MAP_TOO_LARGE: 'errorTooLarge',
  })[code] ? t(({ MAP_ID_INVALID: 'errorMapId', MAP_NOT_FOUND: 'errorMapNotFound', TITLE_INVALID: 'errorTitle', CHUNKS_INVALID: 'errorChunks', DOCUMENT_CHANGED: 'errorChanged', MAP_INVALID: 'errorInvalid', MAP_TOO_LARGE: 'errorTooLarge' })[code]) : t('errorGeneric');
}

// What every load carries besides the open map: the list, the targets, the definitions, the relations of all maps and the versions.
function applyShared(data) {
  if (Array.isArray(data.maps)) state.maps = data.maps;
  if (Array.isArray(data.entities)) state.entities = data.entities;
  if ('ontology' in data) {
    state.ontology = data.ontology ?? null;
    state.targetsById = targetIndex(state.ontology?.targets);
    state.ontologyVersion = state.ontology?.version ?? null;
  }
  if (Array.isArray(data.links)) state.links = data.links;
  if (typeof data.listVersion === 'string') state.listVersion = data.listVersion;
}

function ontologyNotice() {
  const problems = state.ontology?.problems ?? [];
  const failed = problems.find((item) => item.code === 'ONTOLOGY_READ_ERROR');
  if (failed) return { message: t('ontologyReadError', { name: String(failed.source).split('/').pop(), reason: formatDefinitionReadReason(state.locale, failed.reason) || failed.message }), tone: 'error' };
  if (problems.some((item) => item.code === 'RESULT_CUT')) return { message: t('ontologyCut'), tone: 'info' };
  return null;
}

function showOntologyNotice() {
  const note = ontologyNotice();
  if (note) setNotice(note.message, note.tone);
}

// `keepView`: a reload nobody asked for. The open map, the selection, the pan and the zoom stay as they are.
function acceptLoaded(data, { keepView = false, restoreView = null } = {}) {
  const kept = restoreView ?? (keepView ? captureMapView(state) : null);
  const generation = ++viewGeneration;
  if (data.mapId !== state.mapId && !restoreView && !detailNavigation) mapTrail.clear();
  applyShared(data);
  peekGate.mark();
  state.mapId = data.mapId ?? null;
  state.version = data.version ?? null;
  state.sourceText = data.text ?? '';
  state.sourceDraft = state.sourceText;
  state.sourceDirty = false;
  state.sourceChanged = false;
  sourceParseError = null;
  state.conflict = false;
  state.largeBlocked = false;
  state.locked = false;
  state.dirty = false;
  state.saveFailure = false;
  state.viewTouched = false;
  state.discardArmed = false;
  state.status = 'saved';
  autosave.reset();
  history.clear();
  state.selected = null;
  state.inlineEditing = false;
  state.titleEditing = false;
  state.connectMode = false;
  state.connectStart = null;
  state.conflictSource = 'map';
  if (state.mapId) {
    const parsed = parseMapDocument(state.sourceText);
    state.model = {
      title: parsed.title || state.maps.find((map) => map.mapId === state.mapId)?.title || state.mapId,
      direction: parsed.direction, nodes: parsed.nodes, edges: parsed.edges,
      positions: autoLayout(parsed.nodes, parsed.edges, parsed.positions),
      details: parsed.details, keptComments: parsed.keptComments, keptClassDefs: parsed.keptClassDefs,
      readError: parsed.readError,
    };
    pendingPlacement = parsed.positions;
    state.activeReadError = parsed.readError;
    state.locked = Boolean(parsed.readError);
  } else {
    pendingPlacement = null;
    state.model = emptyModel();
    state.activeReadError = null;
    state.locked = false;
  }
  panelMessage = '';
  if (kept) {
    Object.assign(state, { scale: kept.scale, panX: kept.panX, panY: kept.panY, viewTouched: kept.viewTouched });
    const stillThere = kept.selected?.type === 'node' ? state.model.nodes.some((node) => node.id === kept.selected.id)
      : kept.selected?.type === 'edge' ? state.model.edges.some((edge) => edgeKey(edge) === kept.selected.key) : false;
    if (stillThere) state.selected = kept.selected;
  } else {
    setTimeout(() => { if (generation === viewGeneration) fitBoard({ automatic: true }); }, 60);
  }
  refreshModelContext();
  restoringView = Boolean(kept);
  try { renderAll(); } finally { restoringView = false; }
  if (kept) {
    Object.assign(state, { scale: kept.scale, panX: kept.panX, panY: kept.panY, viewTouched: kept.viewTouched });
    windowWatch.changed(window.innerWidth, window.innerHeight);
    drawWorldPosition();
    renderToolbar();
  }
}

function updateMapMetadata(data) {
  applyShared(data);
}

function handleResult(result, actionId = '', mode = 'normal') {
  if (mode === 'detail') return finishDetailNavigation(result);
  if (isPendingResult(result)) {
    if (actionId === 'save') setStatus('pending');
    return null;
  }
  // A quiet call (peek, and the load that follows it) shows no error and applies nothing: the caller decides.
  if (mode === 'quiet') return result?.isError ? null : resultData(result);
  if (result?.isError) {
    const code = resultErrorCode(result);
    const saveFailure = saveFailureTransition(code);
    if (saveFailure.kind === 'conflict') {
      const input = state.saveText ?? (mode === 'source-apply' ? state.sourceDraft : currentDocumentText());
      state.saveText = input;
      state.conflict = true;
      state.dirty = true;
      state.status = 'failed';
      autosave.pause();
      renderNotice();
      updateStatusOnly();
      return null;
    }
    if (saveFailure.kind === 'too-large') {
      state.largeBlocked = true;
      state.dirty = true;
      autosave.pause();
      state.status = 'failed';
      renderNotice();
      renderTopbar();
      return null;
    }
    if (actionId === 'save') {
      state.saveFailure = true;
      state.status = 'failed';
      autosave.pause();
      updateStatusOnly();
      setNotice(displayError(code), 'error');
      return null;
    }
    if (mode === 'import') {
      state.importBusy = false;
      setNotice(displayError(code), 'error');
      renderMapList();
      return null;
    }
    if (actionId === 'create') {
      state.newMapError = displayError(code);
      renderNewMapRow();
      renderEmptyState();
    }
    setNotice(displayError(code), 'error');
    if (actionId === 'load' || actionId === 'create') state.status = 'saved';
    updateStatusOnly();
    return null;
  }
  const data = resultData(result);
  if (actionId === 'load' || actionId === 'create') {
    if (mode === 'get-version') {
      updateMapMetadata(data);
      return data;
    }
    if (mode === 'import') {
      const parsed = parseMapDocument(data.text ?? '');
      const imported = parsed.nodes.find((node) => node.id === state.importingEntityId);
      if (!imported || parsed.readError) {
        state.importBusy = false;
        setNotice(t('errorGeneric'), 'error');
        renderMapList();
        return null;
      }
      if (!state.model.nodes.some((node) => node.id === imported.id)) {
        rememberEdit();
        // The copy in this map follows the definition when there is one.
        const { name, kind } = effectiveNode(imported, targetOf(imported.id));
        state.model.nodes.push({ id: imported.id, name, kind, note: imported.note || '' });
        state.model.positions[imported.id] = centerPosition();
        state.selected = { type: 'node', id: imported.id };
        scheduleSave();
      }
      state.importBusy = false;
      applyShared(data);
      refreshSourceDraftAfterDrawingChange();
      renderAll();
      return data;
    }
    if (actionId === 'create') {
      state.newMapOpen = false;
      state.newMapTitle = '';
      state.newMapError = '';
    }
    if (actionId === 'create' || mode === 'list') mapTrail.clear();
    acceptLoaded(data);
    state.notice = null;
    showOntologyNotice();
    return data;
  }
  if (actionId === 'save') {
    if (data.version) state.version = data.version;
    const savedText = state.saveText ?? currentDocumentText();
    state.sourceText = savedText;
    if (state.sourceOpen && !state.sourceDirty) state.sourceDraft = savedText;
    state.saveText = null;
    state.dirty = false;
    state.saveFailure = false;
    state.conflict = false;
    state.largeBlocked = false;
    state.status = 'saved';
    updateStatusOnly();
    state.maps = state.maps.map((map) => map.mapId === state.mapId ? { ...map, title: state.model.title, nodeCount: state.model.nodes.length, edgeCount: state.model.edges.length, readError: null } : map);
    if (!state.maps.some((map) => map.mapId === state.mapId)) state.maps.unshift({ mapId: state.mapId, title: state.model.title, nodeCount: state.model.nodes.length, edgeCount: state.model.edges.length, readError: null });
    renderTopbar();
    renderMapList();
    return data;
  }
  return data;
}

async function saveCurrent() {
  if (!state.mapId || state.locked || state.conflict || state.largeBlocked || !state.version || !toolsReady) return;
  const text = currentDocumentText();
  const { bytes, chunks } = chunksFor(text);
  if (bytes > 48_000 || chunks.length > 16 || chunks.some((chunk) => chunk.length > 4096)) {
    handleResult({ isError: true, content: [{ type: 'text', text: 'MAP_TOO_LARGE' }] }, 'save');
    return;
  }
  state.saveText = text;
  state.status = 'saving';
  updateStatusOnly();
  await callAction('save', { mapId: state.mapId, chunks, expectedVersion: state.version });
}

async function saveTextImmediately(text, mode = 'source-apply') {
  if (!state.mapId || !toolsReady) return;
  const { bytes, chunks } = chunksFor(text);
  if (bytes > 48_000 || chunks.length > 16) {
    state.largeBlocked = true;
    autosave.pause();
    renderAll();
    return;
  }
  state.saveText = text;
  state.status = 'saving';
  renderAll();
  await callAction('save', { mapId: state.mapId, chunks, expectedVersion: state.version }, mode);
}

function centerPosition() {
  const rect = document.getElementById('board-viewport').getBoundingClientRect();
  let candidate = clampPosition(viewportCenterPosition(rect.width, rect.height, state, CARD_WIDTH, CARD_HEIGHT, OFFSET));
  for (let attempts = 0; attempts < 30; attempts++) {
    const overlap = state.model.nodes.some((node) => {
      const pos = getPosition(node.id), size = cardSize(node.id);
      return candidate.x < pos.x + size.w + 24 && pos.x < candidate.x + CARD_WIDTH + 24 && candidate.y < pos.y + size.h + 24 && pos.y < candidate.y + CARD_HEIGHT + 24;
    });
    if (!overlap) break;
    candidate = clampPosition({ x: candidate.x + CARD_WIDTH + 40, y: candidate.y + CARD_HEIGHT + 40 });
  }
  return candidate;
}

function fitBoard({ automatic = false } = {}) {
  if (automatic && state.viewTouched) return;
  const viewport = document.getElementById('board-viewport');
  if (!viewport) return;
  const rect = viewport.getBoundingClientRect();
  if (!state.model.nodes.length) {
    Object.assign(state, centerOriginView(rect.width, rect.height, OFFSET));
    renderBoard();
    renderToolbar();
    return;
  }
  const positions = state.model.nodes.map((node) => ({ ...getPosition(node.id), ...cardSize(node.id) }));
  const minX = Math.min(...positions.map((pos) => pos.x));
  const minY = Math.min(...positions.map((pos) => pos.y));
  const maxX = Math.max(...positions.map((pos) => pos.x + pos.w));
  const maxY = Math.max(...positions.map((pos) => pos.y + pos.h));
  const width = Math.max(260, maxX - minX);
  const height = Math.max(180, maxY - minY);
  const availableHeight = Math.max(1, rect.height - 60);
  state.scale = fitScale(width, height, rect.width, availableHeight);
  state.panX = (rect.width - width * state.scale) / 2 - (minX + OFFSET) * state.scale;
  state.panY = (availableHeight - height * state.scale) / 2 - (minY + OFFSET) * state.scale;
  renderBoard();
  renderToolbar();
}

// `정리`: layered placement (lib/relation-arrange.mjs) in slices, then renderBoard lays the lines. One undo step brings the old positions back.
// The screen keeps answering while it works; the chip says so from the first moment.
async function runArrange() {
  if (state.arranging || state.locked || !state.mapId || !state.model.nodes.length) return;
  const model = state.model;
  const mapId = state.mapId;
  state.arranging = true;
  renderToolbar();
  setRouteProgress(t('arranging'));
  const startedAt = performance.now();
  try {
    await new Promise((resolve) => setTimeout(resolve, 30)); // let the chip paint before the first slice
    const input = routeInput();
    const job = createArrangeJob({ nodes: model.nodes, edges: input.edges, direction: model.direction, pills: input.pills, cards: input.cards, card: { w: CARD_WIDTH, h: CARD_HEIGHT } });
    while (!job.step(10)) await new Promise((resolve) => setTimeout(resolve, 0));
    const result = job.result();
    if (state.model !== model || state.mapId !== mapId || state.locked) return; // another map or a source edit arrived meanwhile
    rememberEdit();
    state.model.positions = result.positions;
    routeMetrics.arrange = { layoutMs: Math.round(performance.now() - startedAt), tries: result.tries, crossings: result.crossings };
    scheduleSave();
    renderBoard();
    renderToolbar();
    fitBoard();
  } finally {
    state.arranging = false;
    setRouteProgress(routing.job ? t('routing') : '');
    renderToolbar();
  }
}

function addNode(kind, desiredName = '') {
  if (state.locked || !state.mapId) return;
  rememberEdit();
  const allIds = [...state.entities.map((entity) => entity.id), ...state.model.nodes.map((node) => node.id), ...(state.ontology?.targets ?? []).map((target) => target.id)];
  const id = newId(allIds, Math.floor(Math.random() * (36 ** 4)));
  const name = desiredName.trim() || `${kindLabel(kind)} ${state.model.nodes.length + 1}`;
  const node = { id, name: name.slice(0, 80), kind, note: '' };
  state.model.nodes.push(node);
  state.model.positions[id] = centerPosition();
  state.selected = { type: 'node', id };
  state.showKindMenu = false;
  state.connectMode = false;
  scheduleSave();
  renderAll();
  const input = document.getElementById('node-name');
  input?.focus();
  input?.select();
  refreshModelContext();
}

function addEdge(from, to, label = '') {
  if (from === to) { setPanelMessage(t('sameTarget'), true); return false; }
  if (!state.model.nodes.some((node) => node.id === from) || !state.model.nodes.some((node) => node.id === to)) return false;
  const normalizedLabel = label.replace(/[\r\n]+/g, ' ').trim().slice(0, 40);
  const duplicate = state.model.edges.find((edge) => edge.from === from && edge.to === to && edge.label === normalizedLabel);
  if (duplicate) {
    selectEdge(duplicate);
    setPanelMessage(t('duplicateRelation'), true);
    return false;
  }
  rememberEdit();
  const edge = { from, to, label: normalizedLabel, note: '' };
  state.model.edges.push(edge);
  state.selected = { type: 'edge', key: edgeKey(edge) };
  state.connectMode = false;
  state.connectStart = null;
  scheduleSave();
  renderAll();
  document.getElementById(usesRelationKinds() ? 'edge-kind' : 'edge-label')?.focus();
  setPanelMessage(t('relationAdded'));
  return true;
}

function removeNode(id) {
  rememberEdit();
  state.model.nodes = state.model.nodes.filter((node) => node.id !== id);
  state.model.edges = state.model.edges.filter((edge) => edge.from !== id && edge.to !== id);
  delete state.model.positions[id];
  delete state.model.details[id];
  state.selected = null;
  scheduleSave();
  renderAll();
}

function removeEdge(edge) {
  rememberEdit();
  state.model.edges = state.model.edges.filter((item) => item !== edge);
  state.selected = null;
  scheduleSave();
  renderAll();
}

function commitNodeField(field, value) {
  const node = selectedNode();
  if (!node) return;
  const normalized = String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
  if (field === 'name' && (!normalized || [...normalized].length > 80)) { setPanelMessage(t('nameInvalid'), true); return; }
  if (field === 'note' && [...normalized].length > 280) { setPanelMessage(t('noteInvalid'), true); return; }
  if (node[field] === normalized) return;
  rememberEdit();
  node[field] = normalized;
  scheduleSave();
  renderAll();
  if (field === 'name') refreshModelContext();
}

function commitEdgeField(field, value) {
  const edge = selectedEdge();
  if (!edge) return;
  const normalized = String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
  if (field === 'label' && [...normalized].length > 40) { setPanelMessage(t('relationInvalid'), true); return; }
  if (field === 'note' && [...normalized].length > 280) { setPanelMessage(t('noteInvalid'), true); return; }
  if (edge[field] === normalized) return;
  rememberEdit();
  edge[field] = normalized;
  state.selected = { type: 'edge', key: edgeKey(edge) };
  scheduleSave();
  renderAll();
}

function doUndo(redo = false) {
  if (state.viewMode || state.locked || !state.mapId) return;
  const next = redo ? history.redo(state.model) : history.undo(state.model);
  if (!next) return;
  state.model = next;
  state.selected = null;
  state.dirty = true;
  refreshSourceDraftAfterDrawingChange();
  scheduleSave();
  renderAll();
}

function handleConnectClick(id) {
  if (!state.connectStart) {
    state.connectStart = id;
    renderBoard();
    return;
  }
  const start = state.connectStart;
  if (start === id) { setNotice(t('sameTarget'), 'error'); state.connectStart = null; renderBoard(); return; }
  addEdge(start, id, '');
}

function startTitleEdit() {
  state.titleEditing = true;
  renderTopbar();
  const input = document.getElementById('map-title-input');
  input?.focus();
  input?.select();
}

function commitTitleEdit() {
  const input = document.getElementById('map-title-input');
  if (!input) return;
  const validation = validateTitleInput(input.value);
  if (!validation.valid) { setNotice(t(validation.reason === 'unsafe' ? 'titleUnsafe' : 'titleInvalid'), 'error'); input.focus(); return; }
  if (validation.title !== state.model.title) {
    rememberEdit();
    state.model.title = validation.title;
    scheduleSave();
  }
  state.titleEditing = false;
  renderAll();
}

async function createMapFrom(title) {
  const validation = validateTitleInput(title);
  if (!validation.valid) {
    state.newMapError = t(validation.reason === 'unsafe' ? 'titleUnsafe' : 'titleInvalid');
    renderNewMapRow();
    return;
  }
  state.newMapTitle = validation.title;
  state.newMapError = '';
  state.status = 'loading';
  updateStatusOnly();
  await callAction('create', { title: validation.title });
}

async function reloadCurrent() {
  if (!state.mapId) return;
  if (state.dirty && !state.discardArmed) {
    state.discardArmed = true;
    renderTopbar();
    return;
  }
  state.discardArmed = false;
  await callAction('load', { mapId: state.mapId });
}

// ---- changes made outside the App ------------------------------------------------------------------------------------------
// The App asks `peek` for three versions when the window gets the focus, the page becomes visible or the pointer enters the board:
// never on a timer, and at most once every five seconds. A change with no unsaved work reloads quietly (same map, selection, pan
// and zoom); with unsaved work it raises the conflict line and lets the person choose.

function keepFocus(draw) {
  const active = document.activeElement;
  const id = active?.id;
  const range = typeof active?.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd] : null;
  draw();
  const again = id ? document.getElementById(id) : null;
  if (again && again !== document.activeElement) {
    again.focus();
    if (range) try { again.setSelectionRange(...range); } catch { /* Not a text field. */ }
  }
}

function currentUnsavedFlags() {
  const uncommittedField = [...root.querySelectorAll('#sidepanel input, #sidepanel textarea, #sidepanel select')].some((field) => {
    if (field.id === 'source-text') return false;
    const initial = field.tagName === 'SELECT' ? [...field.options].find((option) => option.defaultSelected)?.value ?? field.options[0]?.value : field.defaultValue;
    return field.value !== initial;
  });
  return {
    dirty: state.dirty, autosaveDirty: autosave.dirty, autosaving: autosave.saving || state.status === 'saving' || state.status === 'pending', sourceDirty: state.sourceDirty,
    saveFailure: state.saveFailure || state.status === 'failed', conflict: state.conflict, largeBlocked: state.largeBlocked,
    titleEditing: state.titleEditing, inlineEditing: state.inlineEditing || Boolean(root.querySelector('.card .inline-input, .relation-inline')),
    dragging: Boolean(state.drag || state.pendingPointer), uncommittedField,
  };
}

function currentUnsaved() {
  return hasUnsavedWork(currentUnsavedFlags());
}

function navigationBlockReason() {
  return detailNavigationReason({ ...currentUnsavedFlags(), actionPending: actionAwaiting || Boolean(pendingActionId && pendingActionId !== 'peek') });
}

function rejectDetailNavigation() {
  const reason = detailNavigation ? 'detailNavigating' : navigationBlockReason();
  if (!reason) return false;
  setNotice(t(reason), 'error');
  return true;
}

async function navigateDetail(id = null, back = false) {
  // The view never opens another map: a detail link of the shared map is not followed (contract §6, 곁 파일).
  if (state.viewMode || rejectDetailNavigation()) return;
  const entry = back ? mapTrail.last : captureMapView(state);
  const mapId = back ? entry?.mapId : state.model.details[id];
  if (!mapId) return;
  if (mapId === state.mapId) { setNotice(t('detailSelfLink'), 'info'); return; }
  detailNavigation = { mapId, back, entry };
  await callAction('load', { mapId }, 'detail');
  // Tool unavailable: no call was accepted and no pending result will arrive.
  if (!toolsReady || !actionToolName) detailNavigation = null;
}

function finishDetailNavigation(result) {
  if (!detailNavigation || isPendingResult(result)) return null;
  const navigation = detailNavigation;
  if (result?.isError) {
    const code = resultErrorCode(result);
    if (navigation.back && obsoleteDetailTarget(code)) mapTrail.pop();
    detailNavigation = null;
    setNotice(displayError(code), 'error');
    renderTopbar();
    return null;
  }
  const data = resultData(result);
  // A late result must never replace a draft started while the load was outstanding.
  if (currentUnsaved() || data.mapId !== navigation.mapId) {
    detailNavigation = null;
    setNotice(t('detailBlockedDraft'), 'error');
    return null;
  }
  if (navigation.back) mapTrail.pop();
  else mapTrail.push(navigation.entry);
  state.sourceOpen = false;
  state.notice = null;
  acceptLoaded(data, { restoreView: navigation.back ? navigation.entry : null });
  detailNavigation = null;
  showOntologyNotice();
  return data;
}

function enterConflict(source = 'map') {
  if (!state.saveText) { try { state.saveText = currentDocumentText(); } catch { /* The drawing cannot be written; the conflict line still appears. */ } }
  state.conflictSource = source;
  state.conflict = true;
  state.dirty = true;
  state.status = 'failed';
  autosave.pause();
  renderNotice();
  updateStatusOnly();
}

async function silentReload(gone = false) {
  const data = await callAction('load', gone || !state.mapId ? {} : { mapId: state.mapId }, 'quiet');
  if (!data) return;
  // The person may have started editing while the file was being read.
  if (currentUnsaved()) { enterConflict(data.version !== state.version ? 'map' : 'definition'); return; }
  keepFocus(() => acceptLoaded(data, { keepView: data.mapId === state.mapId }));
  showOntologyNotice();
}

async function refreshLists() {
  const data = await callAction('load', state.mapId ? { mapId: state.mapId } : {}, 'quiet');
  if (!data) return;
  applyShared(data);
  keepFocus(() => {
    renderMapList();
    if (!document.activeElement?.closest?.('#sidepanel')) renderPanel();
  });
}

async function applyPeek(peeked) {
  const decision = decidePeek({
    peek: peeked,
    known: { mapId: state.mapId, mapVersion: state.version, ontologyVersion: state.ontologyVersion, listVersion: state.listVersion },
    unsaved: currentUnsaved(),
  });
  if (decision === 'conflict') enterConflict(state.mapId && peeked.mapVersion !== state.version ? 'map' : 'definition');
  else if (decision === 'reload') await silentReload(Boolean(state.mapId) && peeked.mapVersion === null);
  else if (decision === 'list') await refreshLists();
}

async function maybePeek() {
  if (state.viewMode || detailNavigation || !toolsReady || state.status === 'loading' || state.conflict || document.visibilityState === 'hidden') return;
  if (!peekGate.take(queue.busy)) return;
  const peeked = await callAction('peek', state.mapId ? { mapId: state.mapId } : {}, 'quiet');
  if (peeked && !detailNavigation) await applyPeek(peeked);
}

async function overwriteAfterConflict() {
  if (!state.mapId || !state.saveText || !toolsReady) return;
  const mapId = state.mapId;
  const localText = state.saveText;
  state.status = 'loading';
  renderTopbar();
  const loaded = await callAction('load', { mapId }, 'get-version');
  if (!loaded?.version) return;
  state.version = loaded.version;
  state.conflict = false;
  state.sourceText = localText;
  state.saveText = localText;
  await saveTextImmediately(localText, 'overwrite');
}

function applySource() {
  const area = document.getElementById('source-text');
  if (area) state.sourceDraft = area.value;
  const parsed = parseMapDocument(state.sourceDraft);
  if (parsed.readError) {
    sourceParseError = parsed.readError;
    const error = document.getElementById('source-error');
    if (error) error.textContent = t('sourceInvalid', { line: parsed.readError.line, reason: parsed.readError.reason });
    state.locked = true;
    return;
  }
  sourceParseError = null;
  pendingPlacement = parsed.positions;
  state.model = { ...emptyModel(), title: parsed.title || state.model.title, direction: parsed.direction, nodes: parsed.nodes, edges: parsed.edges, positions: autoLayout(parsed.nodes, parsed.edges, parsed.positions), details: parsed.details, keptComments: parsed.keptComments, keptClassDefs: parsed.keptClassDefs };
  state.sourceText = state.sourceDraft;
  state.locked = false;
  state.activeReadError = null;
  state.sourceDirty = false;
  state.sourceChanged = false;
  state.dirty = true;
  state.selected = null;
  history.clear();
  renderAll();
  saveTextImmediately(replaceDocument(state.sourceDraft, state.model), 'source-apply');
  const generation = ++viewGeneration;
  setTimeout(() => { if (generation === viewGeneration) fitBoard(); }, 30);
}

function refreshSource() {
  state.sourceDraft = currentDocumentText();
  state.sourceDirty = false;
  state.sourceChanged = false;
  sourceParseError = null;
  renderPanel();
  document.getElementById('source-text')?.focus();
}

function resolveNoteLink(raw) {
  let target;
  try { target = decodeURIComponent(raw); } catch { target = raw; }
  if (/^https:\/\//i.test(target)) return target;
  if (/^(?:javascript|data|file):/i.test(target) || target.startsWith('//')) return null;
  const parts = ['docs', 'relation-maps'];
  const input = target.startsWith('/') ? target.slice(1).split('/') : [...parts, ...target.split('/')];
  const result = [];
  for (const part of input) {
    if (!part || part === '.') continue;
    if (part === '..') { if (!result.length) return null; result.pop(); }
    else result.push(part);
  }
  return result.join('/');
}

// `openLink` is refused while an action is running and says so by resolving with `isError`, not by throwing (screen.md).
async function openLink(url) {
  if (state.viewMode) return false;
  for (let attempt = 0; attempt < 2; attempt++) {
    await queue.idle();
    try {
      const result = await app.openLink({ url });
      if (!result?.isError) return true;
    } catch { /* The same notice as a refusal. */ }
  }
  setNotice(t('documentOpenFailed'), 'error');
  return false;
}

// Another map, with the target the person was looking at selected. Edits waiting for the autosave are saved first.
async function openMap(mapId, { select = null } = {}) {
  await autosave.flushNow();
  const data = await callAction('load', { mapId }, 'list');
  if (data && select && state.model.nodes.some((node) => node.id === select)) selectNode(select);
}

function drawTransient() {
  dragFrame = null;
  const started = performance.now();
  if (state.drag?.type === 'node') {
    const card = document.querySelector(`[data-node-id="${CSS.escape(state.drag.id)}"]`);
    const position = getPosition(state.drag.id);
    if (card) { card.style.left = `${position.x + OFFSET}px`; card.style.top = `${position.y + OFFSET}px`; }
  }
  if (state.pendingPointer?.type === 'link') renderEdges();
  else renderEdges();
  const elapsed = performance.now() - started;
  perfSamples.push(elapsed);
  if (perfSamples.length > 300) perfSamples.shift();
  lastMetrics.frames = perfSamples.length;
  lastMetrics.averageMs = Number((perfSamples.reduce((sum, value) => sum + value, 0) / perfSamples.length).toFixed(3));
  lastMetrics.maxMs = Number(Math.max(...perfSamples).toFixed(3));
}

function scheduleTransientDraw() {
  if (dragFrame === null) dragFrame = requestAnimationFrame(drawTransient);
}

function pointerDown(event) {
  if (detailNavigation || event.target.closest?.('[data-action="open-detail-map"]')) return;
  const viewport = document.getElementById('board-viewport');
  const target = event.target;
  const port = target.closest?.('.port');
  const card = target.closest?.('.card');
  const label = target.closest?.('.edge-label');
  if (port && !state.locked) {
    const node = card;
    if (!node) return;
    const id = node.dataset.nodeId;
    const pos = getPosition(id);
    const size = cardSize(id);
    const screenPoint = { x: (pos.x + OFFSET + (port.dataset.port === 'out' ? size.w : 0)) * state.scale + state.panX, y: (pos.y + OFFSET + size.h / 2) * state.scale + state.panY };
    state.pendingPointer = { type: 'link', pointerId: event.pointerId, from: id, startScreen: screenPoint, screen: screenPoint };
    viewport.setPointerCapture(event.pointerId);
    event.preventDefault();
    renderEdges();
    return;
  }
  if (target.closest?.('a')) return;
  if (label || target.closest?.('.edge-path') || target.closest?.('.edge-hit')) {
    const index = Number((label ?? target.closest('[data-edge-index]'))?.dataset.edgeIndex);
    const edge = state.model.edges[index];
    if (edge) { selectEdge(edge); event.stopPropagation(); }
    return;
  }
  if (card) {
    const id = card.dataset.nodeId;
    if (state.connectMode) return;
    if (!state.locked && !state.viewMode) {
      selectNode(id, { keepCards: true });
      const start = getPosition(id);
      state.drag = { type: 'node', id, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, initialX: start.x, initialY: start.y, moved: false };
      // Capture only after a real drag: early capture retargets click/double-click to the viewport.
      event.preventDefault();
    } else selectNode(id);
    return;
  }
  if (target !== viewport || state.locked) return;
  state.drag = { type: 'pan', pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, initialX: state.panX, initialY: state.panY, moved: false };
  viewport.classList.add('panning');
  viewport.setPointerCapture(event.pointerId);
  event.preventDefault();
}

function pointerMove(event) {
  if (state.drag && state.drag.pointerId === event.pointerId) {
    const dx = event.clientX - state.drag.startX;
    const dy = event.clientY - state.drag.startY;
    if (Math.abs(dx) + Math.abs(dy) > 3 && !state.drag.moved) {
      state.drag.moved = true;
      document.getElementById('board-viewport').setPointerCapture(event.pointerId);
    }
    if (state.drag.type === 'node' && state.drag.moved) {
      const next = clampPosition({ x: state.drag.initialX + dx / state.scale, y: state.drag.initialY + dy / state.scale });
      state.model.positions[state.drag.id] = next;
    } else if (state.drag.type === 'pan') {
      if (state.drag.moved) state.viewTouched = true;
      state.panX = state.drag.initialX + dx;
      state.panY = state.drag.initialY + dy;
      document.getElementById('world').style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.scale})`;
      document.getElementById('edge-labels').style.transform = `translate(0,0)`;
    }
    scheduleTransientDraw();
  }
  if (state.pendingPointer?.type === 'link' && state.pendingPointer.pointerId === event.pointerId) {
    const rect = document.getElementById('board-viewport').getBoundingClientRect();
    state.pendingPointer.screen = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    scheduleTransientDraw();
  }
}

function pointerUp(event) {
  const drag = state.drag;
  if (drag?.pointerId === event.pointerId) {
    state.drag = null;
    document.getElementById('board-viewport').classList.remove('panning');
    if (drag.type === 'node' && drag.moved) {
      history.record({ ...snapshot(), positions: { ...snapshot().positions, [drag.id]: { x: drag.initialX, y: drag.initialY } } });
      state.dirty = true;
      refreshSourceDraftAfterDrawingChange();
      scheduleSave();
      renderAll();
    } else if (drag.type === 'pan' && drag.moved) renderToolbar();
  }
  const pending = state.pendingPointer;
  if (pending?.type === 'link' && pending.pointerId === event.pointerId) {
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest?.('.card');
    state.pendingPointer = null;
    renderEdges();
    if (target) addEdge(pending.from, target.dataset.nodeId, '');
  }
}

function wheel(event) {
  event.preventDefault();
  const rect = document.getElementById('board-viewport').getBoundingClientRect();
  const factor = wheelZoomFactor(event, rect.height);
  if (factor === 1) return;
  zoomAt(factor, event.clientX - rect.left, event.clientY - rect.top);
}

// Zooming moves only the view, so skip rebuilding the cards: a trackpad sends dozens of wheel events a second.
function zoomAt(factor, anchorX, anchorY) {
  state.viewTouched = true;
  Object.assign(state, zoomView(state, factor, anchorX, anchorY));
  document.getElementById('world').style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.scale})`;
  renderEdges();
  const readout = document.querySelector('#board-toolbar .zoom-readout');
  if (readout) readout.textContent = `${Math.round(state.scale * 100)}%`;
}

function inlineEdit(target, type, modelIndex) {
  if (state.viewMode || state.locked || !target) return;
  if (type === 'node' && state.model.nodes[modelIndex] && targetOf(state.model.nodes[modelIndex].id)) { setNotice(t('nameFromDefinition'), 'info'); return; }
  const original = type === 'node' ? state.model.nodes[modelIndex]?.name : state.model.edges[modelIndex]?.label;
  if (original === undefined) return;
  state.inlineEditing = true;
  const input = document.createElement('input');
  input.className = `inline-input ${type === 'edge' ? 'relation-inline' : ''}`;
  input.maxLength = type === 'node' ? 80 : 40;
  input.value = original;
  input.setAttribute('aria-label', type === 'node' ? t('name') : t('relationName'));
  target.replaceChildren(input);
  if (type === 'node') {
    const card = target.closest('.card');
    if (card) cardSizes.set(card.dataset.nodeId, { w: card.offsetWidth, h: card.offsetHeight });
    syncRoutes(); renderEdges(); placeLabels();
  }
  input.focus();
  input.select();
  let committed = false;
  const finish = (accept) => {
    if (committed) return;
    committed = true;
    state.inlineEditing = false;
    const value = accept ? input.value.replace(/[\r\n]+/g, ' ').trim() : original;
    if (accept && value) {
      if (type === 'node') {
        const node = state.model.nodes[modelIndex];
        if (node.name !== value) { rememberEdit(); node.name = value; scheduleSave(); refreshModelContext(); }
      } else {
        const edge = state.model.edges[modelIndex];
        if (edge.label !== value) { rememberEdit(); edge.label = value.slice(0, 40); state.selected = { type: 'edge', key: edgeKey(edge) }; scheduleSave(); }
      }
    }
    renderAll();
  };
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); finish(true); }
    if (event.key === 'Escape') { event.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true), { once: true });
}

async function importTarget(id) {
  const entity = state.entities.find((item) => item.id === id);
  if (!entity || !state.mapId) return;
  const sourceMapId = entity.mapIds.find((mapId) => mapId !== state.mapId);
  if (!sourceMapId) return;
  state.importBusy = true;
  state.importingEntityId = id;
  renderMapList();
  await callAction('load', { mapId: sourceMapId }, 'import');
}

function handleClick(event) {
  const actionButton = event.target.closest?.('[data-action]');
  if (actionButton) {
    const action = actionButton.dataset.action;
    if (actionButton.disabled) return;
    if (action === 'toggle-more') { closeHelp(); closeKinds(); state.moreOpen = !state.moreOpen; renderEditControls(); if (state.moreOpen) [...document.querySelectorAll('#more-menu [role="menuitem"]:not(:disabled)')].find((item) => item.offsetParent !== null)?.focus(); return; }
    if (actionButton.closest('.more-menu')) closeMore({ focus: true });
    if (action === 'open-detail-map') { event.preventDefault(); event.stopPropagation(); void navigateDetail(actionButton.dataset.targetId); return; }
    if (action === 'back-map') { void navigateDetail(null, true); return; }
    if (action === 'toggle-list') { toggleList(); return; }
    if (action === 'close-panel') { closePanel(); return; }
    if (action === 'toggle-help') { if (state.helpOpen) closeHelp(); else openHelp(); return; }
    if (action === 'dismiss-notice') { setNotice(''); return; }
    if (action === 'new-map') { state.newMapOpen = !state.newMapOpen; state.newMapError = ''; renderNewMapRow(); document.getElementById('new-map-title')?.focus(); return; }
    if (action === 'cancel-new-map') { state.newMapOpen = false; state.newMapError = ''; renderNewMapRow(); return; }
    if (action === 'create-map') { void createMapFrom(document.getElementById('new-map-title')?.value ?? ''); return; }
    if (action === 'create-from-empty') { void createMapFrom(document.getElementById('empty-map-title')?.value ?? ''); return; }
    if (action === 'edit-title') { if (state.mapId && !state.locked) startTitleEdit(); return; }
    if (action === 'open-map') { const mapId = actionButton.dataset.mapId; if (mapId) void openMap(mapId); state.drawerOpen = false; return; }
    if (action === 'open-link-map') { const mapId = actionButton.dataset.mapId; if (mapId) void openMap(mapId, { select: actionButton.dataset.targetId }); return; }
    if (action === 'open-definitions') { void openLink('docs/relation-maps/ontology/targets.md'); return; }
    if (action === 'show-kinds') { closeHelp(); closeMore(); state.showKindMenu = !state.showKindMenu; renderEditControls(); if (state.showKindMenu) document.querySelector('#kind-menu button')?.focus(); return; }
    if (action === 'add-kind') { addNode(actionButton.dataset.kind || 'other'); return; }
    if (action === 'connect-mode') { state.connectMode = !state.connectMode; state.connectStart = null; renderToolbar(); renderBoard(); return; }
    if (action === 'undo') { doUndo(false); return; }
    if (action === 'redo') { doUndo(true); return; }
    if (action === 'arrange') { void runArrange(); return; }
    if (action === 'zoom-out' || action === 'zoom-in') { const rect = document.getElementById('board-viewport').getBoundingClientRect(); zoomAt(action === 'zoom-in' ? 1.15 : .87, rect.width / 2, rect.height / 2); return; }
    if (action === 'zoom-reset') { const rect = document.getElementById('board-viewport').getBoundingClientRect(); zoomAt(1 / state.scale, rect.width / 2, rect.height / 2); return; }
    if (action === 'fit') { fitBoard(); return; }
    if (action === 'toggle-source') { toggleSource(); return; }
    if (action === 'refresh-source') { refreshSource(); return; }
    if (action === 'apply-source') { applySource(); return; }
    if (action === 'open-document') { if (state.mapId) void openLink(`docs/relation-maps/${state.mapId}.md`); return; }
    if (action === 'share-map') { void shareMap(); return; }
    if (action === 'reload') { void reloadCurrent(); return; }
    if (action === 'reload-conflict') { if (state.mapId) void callAction('load', { mapId: state.mapId }); return; }
    if (action === 'overwrite') { void overwriteAfterConflict(); return; }
    if (action === 'retry-save') { state.saveFailure = false; state.largeBlocked = false; autosave.resume(); autosave.schedule(); setNotice(''); state.status = 'saved'; updateStatusOnly(); return; }
    if (action === 'fix-original') { state.sourceOpen = true; state.sourceDraft = state.sourceText; state.sourceDirty = false; sourceParseError = state.activeReadError; renderAll(); return; }
    if (action === 'remove-node') { const node = selectedNode(); if (node) removeNode(node.id); return; }
    if (action === 'remove-edge') { const edge = selectedEdge(); if (edge) removeEdge(edge); return; }
    if (action === 'reverse-edge') { const edge = selectedEdge(); if (edge) { rememberEdit(); [edge.from, edge.to] = [edge.to, edge.from]; state.selected = { type: 'edge', key: edgeKey(edge) }; scheduleSave(); renderAll(); } return; }
    if (action === 'add-relation') {
      const node = selectedNode();
      const target = document.getElementById('relation-target')?.value;
      const name = document.getElementById('relation-name')?.value ?? '';
      const label = joinRelationLabel(document.getElementById('relation-kind')?.value || null, name.replace(/[\r\n]+/g, ' ').trim());
      if (!node || !target) { setPanelMessage(t('selectTarget'), true); return; }
      if ([...label].length > 40) { setPanelMessage(t('kindTooLong'), true); return; }
      if (addEdge(node.id, target, label)) setPanelMessage(t('relationAdded'));
      return;
    }
    if (action === 'import-target') { void importTarget(actionButton.dataset.entityId); return; }
  }
  const link = event.target.closest?.('[data-note-link]');
  if (link) {
    event.preventDefault();
    const target = resolveNoteLink(link.dataset.noteLink);
    if (target) void openLink(target); else setNotice(t('documentOpenFailed'), 'error');
    return;
  }
  const port = event.target.closest?.('.port');
  const card = event.target.closest?.('.card');
  if (card && !port && !event.target.closest('a')) {
    const id = card.dataset.nodeId;
    if (state.connectMode) { handleConnectClick(id); return; }
    if (id && (state.selected?.id !== id || state.selected?.type !== 'node')) selectNode(id);
  }
}

function handleInput(event) {
  const target = event.target;
  if (target.id === 'new-map-title') {
    state.newMapTitle = target.value;
    const validation = validateTitleInput(target.value);
    state.newMapError = target.value && !validation.valid ? t(validation.reason === 'unsafe' ? 'titleUnsafe' : 'titleInvalid') : '';
    const error = document.querySelector('#new-map-row .inline-error');
    if (error) error.textContent = state.newMapError;
  }
  if (target.id === 'import-search') {
    state.importQuery = target.value;
    const cursor = target.selectionStart;
    renderMapList();
    const search = document.getElementById('import-search');
    search?.focus();
    search?.setSelectionRange(cursor, cursor);
  }
  if (target.id === 'source-text') {
    state.sourceDraft = target.value;
    state.sourceDirty = state.sourceDraft !== state.sourceText;
    const banner = document.querySelector('.source-pane .banner');
    if (!state.sourceChanged && banner) banner.remove();
  }
  if (target.id === 'empty-map-title') state.newMapTitle = target.value;
  if (target.id === 'edge-text') {
    const hint = document.getElementById('edge-text-hint');
    if (hint) hint.textContent = t('charsLeft', { count: target.maxLength - [...target.value].length });
  }
}

// The relation name is the chosen kind and the description together; both fields write the one label.
function commitEdgeParts(sourceId) {
  const edge = selectedEdge();
  if (!edge) return;
  const kind = document.getElementById('edge-kind')?.value || null;
  const text = String(document.getElementById('edge-text')?.value ?? '').replace(/[\r\n]+/g, ' ').trim();
  const label = joinRelationLabel(kind, text);
  if ([...label].length > 40) { setPanelMessage(t('kindTooLong'), true); renderPanel(); return; }
  commitEdgeField('label', label);
  if (sourceId === 'edge-kind') document.getElementById('edge-text')?.focus();
}

function handleChange(event) {
  const target = event.target;
  if (target.id === 'node-detail-map') commitDetailMap(target.value);
  if (target.id === 'node-name') commitNodeField('name', target.value);
  if (target.id === 'node-kind') commitNodeField('kind', target.value);
  if (target.id === 'node-note') commitNodeField('note', target.value);
  if (target.id === 'edge-label') commitEdgeField('label', target.value);
  if (target.id === 'edge-kind' || target.id === 'edge-text') commitEdgeParts(target.id);
  if (target.id === 'edge-note') commitEdgeField('note', target.value);
  if (target.id === 'edge-from' || target.id === 'edge-to') {
    const edge = selectedEdge();
    if (!edge) return;
    const nextFrom = target.id === 'edge-from' ? target.value : edge.from;
    const nextTo = target.id === 'edge-to' ? target.value : edge.to;
    if (nextFrom === nextTo) { setPanelMessage(t('sameTarget'), true); renderPanel(); return; }
    rememberEdit();
    edge.from = nextFrom;
    edge.to = nextTo;
    state.selected = { type: 'edge', key: edgeKey(edge) };
    scheduleSave();
    renderAll();
  }
}

// Esc is read on the whole document, not on the App's root: after a click on a card the cards are drawn again and nothing inside the
// root has the focus, so a handler on the root would never see the key.
// The kind menu first, then the help popover, then the selection. A field, a name being edited, the connect mode or no selection leave Esc alone.
function handleEscape(event) {
  if (!event.defaultPrevented && state.moreOpen) { event.preventDefault(); closeMore({ focus: true }); return; }
  const escape = escapeAction({
    kindMenuOpen: state.showKindMenu, helpOpen: state.helpOpen, editing: Boolean(event.target.matches?.('input,textarea,select,[contenteditable="true"]')),
    defaultPrevented: event.defaultPrevented, connectMode: state.connectMode, hasSelection: panelKind() !== null,
  });
  if (escape === 'kind-menu') { event.preventDefault(); closeKinds({ focus: true }); return; }
  if (escape === 'help') { event.preventDefault(); closeHelp(); document.querySelector('[data-action="toggle-more"]')?.focus(); return; }
  if (escape === 'selection') { event.preventDefault(); releaseSelection(); }
}

function handleKeydown(event) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  // Nothing from the keyboard edits a view: no undo, no moves, no renames, no delete. Enter or Space picks a card or line.
  if (state.viewMode) {
    const item = event.target.closest?.('.card, .edge-label');
    if (item && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); pickViewItem(item); }
    return;
  }
  const shortcut = historyShortcut(event);
  if (shortcut) { event.preventDefault(); doUndo(shortcut === 'redo'); return; }
  const menu = event.target.closest?.('[role="menu"]');
  if (menu && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    const items = [...menu.querySelectorAll('[role="menuitem"]:not(:disabled)')].filter((item) => item.offsetParent !== null);
    if (!items.length) return;
    const index = items.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
    event.preventDefault(); items[next].focus(); return;
  }
  if (event.target.id === 'map-title-input') {
    if (event.key === 'Enter') { event.preventDefault(); commitTitleEdit(); }
    if (event.key === 'Escape') { event.preventDefault(); state.titleEditing = false; renderTopbar(); document.querySelector('[data-action="edit-title"]')?.focus(); }
    return;
  }
  if (event.target.id === 'new-map-title' && event.key === 'Enter') { event.preventDefault(); void createMapFrom(event.target.value); return; }
  if (event.target.id === 'empty-map-title' && event.key === 'Enter') { event.preventDefault(); void createMapFrom(event.target.value); return; }
  if (event.target.closest?.('.title-edit') && event.key === 'Enter') { event.preventDefault(); startTitleEdit(); return; }
  const editing = event.target.matches?.('input,textarea,select,[contenteditable="true"]');
  const edgeLabel = event.target.closest?.('.edge-label');
  if (edgeLabel && !editing && (event.key === 'Delete' || event.key === 'Backspace') && !state.locked) {
    event.preventDefault();
    const edge = state.model.edges[Number(edgeLabel.dataset.edgeIndex)];
    if (edge) removeEdge(edge);
    return;
  }
  if (event.target.closest?.('[data-action="open-detail-map"]')) return;
  const card = event.target.closest?.('.card');
  if (!card || editing || state.locked) return;
  const nodeId = card.dataset.nodeId;
  if (event.key === 'Enter') {
    event.preventDefault();
    const name = card.querySelector('.card-name');
    inlineEdit(name, 'node', state.model.nodes.findIndex((node) => node.id === nodeId));
    return;
  }
  const delta = event.shiftKey ? 1 : 10;
  const vector = ({ ArrowLeft: [-delta, 0], ArrowRight: [delta, 0], ArrowUp: [0, -delta], ArrowDown: [0, delta] })[event.key];
  if (vector) {
    event.preventDefault();
    rememberEdit();
    const position = getPosition(nodeId);
    state.model.positions[nodeId] = clampPosition({ x: position.x + vector[0], y: position.y + vector[1] });
    scheduleSave();
    renderBoard();
    renderToolbar();
    document.querySelector(`[data-node-id="${CSS.escape(nodeId)}"]`)?.focus();
    return;
  }
  if (event.key === 'Delete' || event.key === 'Backspace') {
    event.preventDefault();
    removeNode(nodeId);
  }
}

function handleDoubleClick(event) {
  if (state.viewMode) return;
  if (event.target.closest?.('[data-action="open-detail-map"], a, input, textarea, select, .port')) return;
  const card = event.target.closest?.('.card');
  if (card && state.model.details[card.dataset.nodeId]) {
    event.preventDefault(); event.stopPropagation(); void navigateDetail(card.dataset.nodeId); return;
  }
  const name = event.target.closest?.('.card-name');
  if (name) {
    const id = name.closest('.card')?.dataset.nodeId;
    inlineEdit(name, 'node', state.model.nodes.findIndex((node) => node.id === id));
    event.stopPropagation();
    return;
  }
  const label = event.target.closest?.('.edge-label');
  if (label) {
    inlineEdit(label, 'edge', Number(label.dataset.edgeIndex));
    event.stopPropagation();
    return;
  }
  if (event.target.closest?.('.title-edit') && state.mapId) startTitleEdit();
}

async function bootstrap() {
  const locale = app.getHostContext?.()?.locale ?? navigator.language ?? 'en';
  state.locale = localize(locale);
  app.onhostcontextchanged = (context) => {
    state.locale = localize(context?.locale ?? app.getHostContext?.()?.locale ?? 'en');
    document.documentElement.lang = state.locale;
    renderAll();
  };
  app.ontoolresult = (result) => {
    const actionId = result?.actionId
      ?? result?.toolInfo?.input?.actionId
      ?? result?.toolInfo?.arguments?.actionId
      ?? result?.input?.actionId
      ?? pendingActionId;
    if (actionId) routeResult(result, actionId, actionId === pendingActionId ? pendingActionMode : 'external');
  };
  // Until the handshake answers nothing is drawn: one line says the App is connecting (Buy Car's connect line).
  root.hidden = true;
  showConnectLine();
  const limit = setTimeout(showConnectLimit, CONNECT_LIMIT_MS);
  try {
    await app.connect();
  } catch {
    clearTimeout(limit);
    hideConnectLine();
    showEditFailure();
    return;
  }
  clearTimeout(limit);
  hideConnectLine();
  state.locale = localize(app.getHostContext?.()?.locale ?? navigator.language ?? 'en');
  document.documentElement.lang = state.locale;
  const dev = app.getHostContext?.()?.['dev.crewx'];
  if (dev?.mode === 'view') {
    await startView(dev);
    return;
  }
  // The edit screen sends the size notices it always sent (connect used to send them); a view sends none.
  app.setupSizeChangedNotifications?.();
  root.hidden = false;
  renderAll();
  try {
    const list = await app.request({ method: 'tools/list', params: {} }, ListToolsResultSchema);
    actionToolName = findActionToolName(list?.tools ?? []);
    state.shareTool = (list?.tools ?? []).some((tool) => tool.name === 'crewx_docs_share');
    toolsReady = Boolean(actionToolName);
    if (!toolsReady) {
      showEditFailure();
      return;
    }
    await callAction('load', {});
  } catch {
    showEditFailure();
  }
}

function showEditFailure() {
  state.status = 'failed';
  root.hidden = false;
  setNotice(t('errorGeneric'), 'error');
  renderAll();
}

// ---- the connect line (Buy Car follow-up 2): the App's loading text from the start, the failure text after 8 s, gone when the handshake ends
function showConnectLine() {
  const line = document.createElement('p');
  line.id = 'connect-line';
  line.className = 'connect-line';
  line.setAttribute('role', 'status');
  line.textContent = t('loading');
  document.body.append(line);
}

function showConnectLimit() {
  const line = document.getElementById('connect-line');
  if (!line) return;
  line.setAttribute('role', 'alert');
  line.textContent = t('connectFailed');
}

function hideConnectLine() {
  document.getElementById('connect-line')?.remove();
}

// ---- the view (contract §6): the one shared document, read right after the handshake ----------------------------------------
// The ref is `<mapId>.md`. Only that one file is ever read: no definition file, no other map, no list (contract §6, 곁 파일).
function viewMapId(dev) {
  if (typeof dev.ref !== 'string') return null;
  const ref = dev.ref.normalize('NFC');
  if (!ref.endsWith('.md')) return null;
  const mapId = ref.slice(0, -3);
  return isValidMapId(mapId) ? mapId : null;
}

async function startView(dev) {
  state.viewMode = true;
  const mapId = viewMapId(dev);
  let file = null;
  if (mapId) {
    try {
      file = await readFile(app, { ref: `${mapId}.md` });
    } catch {
      file = null;
    }
  }
  if (typeof file?.text !== 'string' || parseMapDocument(file.text).readError) {
    showViewFailure();
    return;
  }
  root.hidden = false;
  root.classList.add('view');
  // The shared map with no definitions (`ontology: null`): the same layout and routes the edit screen gives this text.
  acceptLoaded({ mapId, version: file.version ?? null, text: file.text, maps: [], entities: [], ontology: null, links: [] });
}

// One line and nothing else: no header, no title, no board, no zoom (Buy Car V6).
function showViewFailure() {
  state.viewFailureShown = true;
  root.hidden = false;
  drawViewFailure();
}

function drawViewFailure() {
  root.innerHTML = `<p class="view-failed" role="alert">${esc(t('viewFailed'))}</p>`;
}

// ---- sharing the document (edit mode, contract §3-2) -----------------------------------------------------------------------------
// The sheet takes the file as it is saved: a change not saved yet, a failed save, an open source draft or an action on its way
// each ask for a save first, and no share call is made.
function savedForShare() {
  return !currentUnsaved() && !queue.busy && !actionAwaiting && !pendingActionId && !detailNavigation;
}

function syncShareButtons() {
  for (const button of document.querySelectorAll('[data-action="share-map"]')) {
    button.classList.toggle('busy', state.sharing);
    if (state.sharing) button.setAttribute('aria-disabled', 'true');
    else button.removeAttribute('aria-disabled');
  }
}

async function shareMap() {
  if (state.viewMode || !state.shareTool || !state.mapId) return;
  if (state.sharing) {
    setNotice(t('shareBusy'), 'info');
    return;
  }
  if (state.activeReadError) {
    setNotice(t('shareReadError'), 'error');
    return;
  }
  // A conflict or a too-large map already shows its own line; the press adds none.
  if (state.conflict || state.largeBlocked) return;
  if (!savedForShare()) {
    setNotice(t('shareSaveFirst'), 'info');
    return;
  }
  state.sharing = true;
  syncShareButtons();
  try {
    await share(app, { ref: `${state.mapId.normalize('NFC')}.md` });
  } catch (error) {
    const code = error?.code;
    if (!SHEET_ANSWERED.includes(code)) setNotice(t(code === 'SHARE_BUSY' ? 'shareBusy' : 'shareFailed'), 'error');
  } finally {
    state.sharing = false;
    syncShareButtons();
  }
}

document.addEventListener('pointerdown', (event) => {
  const navigation = event.target.closest?.('[data-action="open-detail-map"], [data-action="back-map"]');
  const card = event.target.closest?.('.card');
  const linkedCard = card && state.model.details[card.dataset.nodeId] && !event.target.closest?.('a, button, input, textarea, select');
  // Keep the first press of a possible double-click from blurring or replacing a draft before safety is checked.
  if (((navigation || linkedCard) && rejectDetailNavigation()) || (detailNavigation && root.contains(event.target))) {
    event.preventDefault(); event.stopImmediatePropagation();
  }
}, true);
root.addEventListener('click', (event) => { if (detailNavigation) { event.preventDefault(); event.stopImmediatePropagation(); } }, true);
document.addEventListener('keydown', (event) => {
  if (detailNavigation && !['Tab', 'Shift'].includes(event.key)) { event.preventDefault(); event.stopImmediatePropagation(); }
}, true);
root.addEventListener('click', handleClick);
root.addEventListener('dblclick', handleDoubleClick);
root.addEventListener('input', handleInput);
root.addEventListener('change', handleChange);
// Rendering replaces focused cards; shortcuts must also work when focus falls back to body.
document.addEventListener('keydown', handleKeydown);
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') handleEscape(event); });
const viewport = document.getElementById('board-viewport');
window.addEventListener('focus', () => { void maybePeek(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void maybePeek(); });
viewport.addEventListener('pointerenter', () => { void maybePeek(); });
viewport.addEventListener('pointerdown', pointerDown);
viewport.addEventListener('pointermove', pointerMove);
viewport.addEventListener('pointerup', pointerUp);
viewport.addEventListener('pointercancel', pointerUp);
viewport.addEventListener('wheel', wheel, { passive: false });
document.getElementById('drawer-shade').addEventListener('click', () => { state.drawerOpen = false; renderMapList(); });
// A press anywhere outside the help popover and its button closes it, and so does leaving the window.
document.addEventListener('pointerdown', (event) => {
  if (state.helpOpen && !event.target.closest?.('.help-popover, [data-action="toggle-help"]')) closeHelp();
  if (state.moreOpen && !event.target.closest?.('.more-wrap')) closeMore();
  if (state.showKindMenu && !event.target.closest?.('.kind-menu, [data-action="show-kinds"]')) closeKinds();
}, true);
window.addEventListener('blur', closeHelp);
window.addEventListener('blur', () => { closeMore(); closeKinds(); });
// Crossing the narrow line: a drawer left open does not follow the window into the other layout.
narrowQuery?.addEventListener?.('change', () => { state.drawerOpen = settleMapList({ collapsed: state.listCollapsed }).drawerOpen; renderMapList(); if (state.mapId) renderBoard(); });
let resizeFrame = null;
if (typeof ResizeObserver !== 'undefined') {
  const resizeObserver = new ResizeObserver(() => {
    renderEdges();
    // A panel opening or the map list folding resizes the board as well, and the map must not jump for that. Only a new size of the window fits again.
    const windowChanged = windowWatch.changed(window.innerWidth, window.innerHeight);
    if (!windowChanged || state.viewTouched || resizeFrame !== null) return;
    const generation = viewGeneration;
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = null;
      if (generation !== viewGeneration) return;
      fitBoard({ automatic: true });
    });
  });
  resizeObserver.observe(viewport);
}
window.addEventListener('resize', () => { renderEdges(); });
bootstrap();
