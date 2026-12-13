const clone = (value) => structuredClone(value);

// Reuse the map history only outside native text editors. Physical codes work with Korean layouts.
export function historyShortcut(event) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey || !(event.ctrlKey || event.metaKey)) return null;
  if (event.target?.isContentEditable || event.target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"])')) return null;
  const key = event.code || String(event.key ?? '').toLowerCase();
  if (key === 'KeyZ' || key === 'z') return event.shiftKey ? 'redo' : 'undo';
  if ((key === 'KeyY' || key === 'y') && event.ctrlKey && !event.metaKey && !event.shiftKey) return 'redo';
  return null;
}

export function createHistory(limit = 80) {
  const undoStack = [];
  const redoStack = [];
  return {
    record(snapshot) {
      undoStack.push(clone(snapshot));
      if (undoStack.length > limit) undoStack.shift();
      redoStack.length = 0;
    },
    undo(current) {
      if (!undoStack.length) return null;
      redoStack.push(clone(current));
      return clone(undoStack.pop());
    },
    redo(current) {
      if (!redoStack.length) return null;
      undoStack.push(clone(current));
      return clone(redoStack.pop());
    },
    clear() { undoStack.length = 0; redoStack.length = 0; },
    get canUndo() { return undoStack.length > 0; },
    get canRedo() { return redoStack.length > 0; },
    get undoCount() { return undoStack.length; },
    get redoCount() { return redoStack.length; },
  };
}

export function createAutoSaveController({ delay = 600, onSave, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let timer = null;
  let dirty = false;
  let saving = false;
  let paused = false;

  const arm = () => {
    if (timer !== null) clearTimer(timer);
    timer = setTimer(() => {
      timer = null;
      void flush();
    }, delay);
  };

  async function flush() {
    if (paused || saving || !dirty) return;
    dirty = false;
    saving = true;
    try {
      await onSave();
    } finally {
      saving = false;
      if (dirty && !paused) arm();
    }
  }

  return {
    schedule() {
      dirty = true;
      if (!paused && !saving) arm();
    },
    async flushNow() {
      if (timer !== null) { clearTimer(timer); timer = null; }
      await flush();
    },
    pause() {
      paused = true;
      if (timer !== null) { clearTimer(timer); timer = null; }
    },
    resume() {
      paused = false;
      if (dirty && !saving) arm();
    },
    reset() {
      if (timer !== null) clearTimer(timer);
      timer = null;
      dirty = false;
      paused = false;
    },
    get dirty() { return dirty; },
    get saving() { return saving; },
    get paused() { return paused; },
  };
}

export function validateTitleInput(raw) {
  if (typeof raw !== 'string') return { valid: false, reason: 'length' };
  const title = raw.trim();
  if ([...title].length < 1 || [...title].length > 80 || /[\r\n]/.test(title)) return { valid: false, reason: 'length' };
  if (/^(?:[\\/]|~[\\/]|[A-Za-z]:[\\/]|https?:\/\/)/i.test(title) || /<[^>]*>/.test(title)) {
    return { valid: false, reason: 'unsafe' };
  }
  return { valid: true, title };
}

export function isPendingResult(result) {
  if (!result?.isError) return false;
  const text = result.content?.find((part) => part.type === 'text')?.text ?? '';
  return text === 'ACTION_PENDING' || result.error?.code === -32001 || result.code === -32001;
}

export function saveFailureTransition(code) {
  if (code === 'DOCUMENT_CHANGED') return { kind: 'conflict', pauseAutosave: true, preserveLocal: true };
  if (code === 'MAP_TOO_LARGE') return { kind: 'too-large', pauseAutosave: true, preserveLocal: true };
  return { kind: 'retryable', pauseAutosave: true, preserveLocal: true };
}

export function saveStatusCopyKey({ status, conflict = false, saveFailure = false } = {}) {
  if (conflict || saveFailure || status === 'failed') return 'statusNotSaved';
  if (status === 'saving') return 'saving';
  if (status === 'pending') return 'stillSaving';
  if (status === 'loading') return 'loading';
  return 'saved';
}

export function centerOriginView(width, height, offset = 100_000) {
  return { scale: 1, panX: width / 2 - offset, panY: height / 2 - offset };
}

export function viewportCenterPosition(width, height, view, cardWidth, cardHeight, offset = 100_000) {
  return {
    x: Math.round((width / 2 - view.panX) / view.scale - offset - cardWidth / 2),
    y: Math.round((height / 2 - view.panY) / view.scale - offset - cardHeight / 2),
  };
}

// The world layer scales from its top-left corner, so a zoom must move the pan too, or the cards slide off screen.
export function zoomView(view, factor, anchorX, anchorY, minScale = 0.25, maxScale = 1.8) {
  const scale = Math.max(minScale, Math.min(maxScale, view.scale * factor));
  return {
    scale,
    panX: anchorX - ((anchorX - view.panX) / view.scale) * scale,
    panY: anchorY - ((anchorY - view.panY) / view.scale) * scale,
  };
}

// A mouse wheel, a Magic Mouse swipe and a two-finger trackpad drag all arrive as wheel events; a trackpad pinch arrives with ctrlKey.
// Zoom by how far the wheel moved, so many small trackpad events zoom smoothly and one wheel notch matches a button press.
export function wheelZoomFactor({ deltaY = 0, deltaMode = 0, ctrlKey = false } = {}, pageHeight = 800) {
  const pixels = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * pageHeight : deltaY;
  const limit = ctrlKey ? 10 : 100;
  const step = Math.max(-limit, Math.min(limit, pixels));
  return Math.exp(-step * (ctrlKey ? 0.01 : 0.0015));
}

export function fitScale(contentWidth, contentHeight, viewportWidth, viewportHeight, minScale = 0.25) {
  const width = Math.max(260, contentWidth);
  const height = Math.max(180, contentHeight);
  return Math.max(minScale, Math.min(1, (viewportWidth - 100) / width, (viewportHeight - 100) / height));
}

export function findActionToolName(tools) {
  return tools.find((tool) => tool.inputSchema?.properties?.actionId)?.name ?? null;
}

export function actionToolArguments(actionId, input) {
  return { actionId, input };
}

// ---- calls go one at a time ----------------------------------------------------------------------------------------------
// CrewX runs one action per open App at a time and answers a second one with ACTION_IN_FLIGHT (backends.md, reference.md), and
// `app.openLink` is refused while an action runs (screen.md). Every call goes through this line.
export function createCallQueue() {
  let tail = Promise.resolve();
  let pending = 0;
  return {
    run(task) {
      pending += 1;
      const result = tail.then(() => task());
      tail = result.then(() => undefined, () => undefined).then(() => { pending -= 1; });
      return result;
    },
    // Resolves when everything queued so far has finished.
    idle() { return tail; },
    get busy() { return pending > 0; },
  };
}

// ---- looking for changes made outside the App -----------------------------------------------------------------------------
// A peek is asked for by an event (window focus, the page becoming visible, the pointer entering the board), never by a timer,
// and at most once in `intervalMs`. A peek is not sent while another call is going, and that does not use up the window.
export function createPeekGate({ intervalMs = 5_000, now = () => Date.now() } = {}) {
  let last = -Infinity;
  return {
    take(busy = false) {
      if (busy) return false;
      const at = now();
      if (at - last < intervalMs) return false;
      last = at;
      return true;
    },
    // A load or a peek that just happened counts as looking.
    mark() { last = now(); },
    reset() { last = -Infinity; },
  };
}

// What to do with the answer of `peek`. `known` is what the screen loaded; `unsaved` is whether the person has work that is
// not in the file. A changed map or a changed definition file is a reload (or, with unsaved work, the conflict line); a changed
// list of maps alone only refreshes the list.
export function decidePeek({ peek, known, unsaved }) {
  if (!peek || typeof peek !== 'object' || typeof peek.listVersion !== 'string') return 'none';
  const mapChanged = known.mapId !== null && peek.mapVersion !== known.mapVersion;
  const definitionChanged = (peek.ontologyVersion ?? null) !== (known.ontologyVersion ?? null);
  if (mapChanged || definitionChanged) return unsaved ? 'conflict' : 'reload';
  if (known.listVersion !== null && peek.listVersion !== known.listVersion) return 'list';
  return 'none';
}

// Unsaved work: an edit that is not in the file yet (waiting for the autosave, being saved, or refused), a title or the original
// being edited, a drag in progress, or a field with text typed into it that was not committed.
export function hasUnsavedWork(flags) {
  return Boolean(
    flags.dirty || flags.autosaveDirty || flags.autosaving || flags.sourceDirty || flags.saveFailure || flags.conflict
    || flags.largeBlocked || flags.titleEditing || flags.inlineEditing || flags.dragging || flags.uncommittedField,
  );
}

// ---- the definition table -------------------------------------------------------------------------------------------------
// In the linkable columns (LINKABLE_KEYS, the evidence and file columns) a path to a document can be pressed. A token is a path when
// it has a "/" and ends in a file extension (docs/loan-rules.md, with an optional #anchor), or an https address. Everything else
// stays text. The Korean column keys live with the other definition-file vocabulary in lib/ontology.mjs.
export { LINKABLE_KEYS } from '../lib/ontology.mjs';
export function splitLinkable(value) {
  const parts = [];
  let text = '';
  for (const piece of String(value ?? '').split(/(\s+)/)) {
    const bare = piece.replace(/[,;)]+$/, '');
    const tail = piece.slice(bare.length);
    const isUrl = /^https:\/\/[^\s<>"]+$/i.test(bare);
    const isPath = /^[^\s:\\]+\/[^\s:\\]*\.[A-Za-z0-9]{1,6}(?:#\S*)?$/.test(bare) && !bare.startsWith('/') && !bare.startsWith('~') && !bare.split('/').includes('..');
    if (isUrl || isPath) {
      if (text) parts.push({ text });
      parts.push({ text: bare, target: bare });
      text = tail;
    } else {
      text += piece;
    }
  }
  if (text) parts.push({ text });
  return parts;
}

// A kind keeps one of eight colours by its place in the kinds file.
export function kindTone(kind, kindNames) {
  const at = (kindNames ?? []).indexOf(kind);
  return at < 0 ? 0 : at % 8;
}

// ---- the two side panels --------------------------------------------------------------------------------------------------------
// The right panel is there only for something the person picked: a card, a relation line, or the original. With no map open it is
// hidden too, because the board's empty state already says what to do. `selectedKind` is 'node', 'edge' or null for what is really
// on the drawing, not for an id that is no longer there.
export function panelVisible({ mapId = null, sourceOpen = false, selectedKind = null } = {}) {
  if (!mapId) return false;
  return Boolean(sourceOpen) || selectedKind === 'node' || selectedKind === 'edge';
}

// One button, two jobs. On a wide screen it folds the map list; on a narrow one it opens or closes the drawer. The flag it does
// not own never changes, so the two cannot mix.
export function toggleMapList({ narrow = false, collapsed = false, drawerOpen = false } = {}) {
  return narrow ? { collapsed, drawerOpen: !drawerOpen } : { collapsed: !collapsed, drawerOpen };
}

// What the button says about itself, from the same two flags: `aria-expanded` must match what is on the screen.
export function mapListToggleView({ narrow = false, collapsed = false, drawerOpen = false } = {}) {
  if (narrow) return { expanded: Boolean(drawerOpen), labelKey: 'openList' };
  return { expanded: !collapsed, labelKey: collapsed ? 'expandList' : 'collapseList' };
}

// The window crossed the narrow line. A drawer left open must not follow it into the other layout (a shade left over on a wide
// screen, or a drawer already open when the window shrinks). The fold is kept: it only means something on a wide screen.
export function settleMapList({ collapsed = false } = {}) {
  return { collapsed, drawerOpen: false };
}

export const LIST_COLLAPSED_KEY = 'relation-map.listCollapsed';

// Whether the map list is folded, kept in `localStorage` when the screen's frame allows it and in memory when it does not.
// Even reading `window.localStorage` can throw in a sandboxed frame, so the storage comes from a function that runs inside the
// try. The last value written in this session wins; the stored one only decides where the next session starts. `kind` says where
// the value really lives: 'localStorage' only after the storage took a write or gave a value, otherwise 'memory'.
export function createListPreference({ getStorage, key = LIST_COLLAPSED_KEY } = {}) {
  let memory = null;
  let kind = 'memory';
  const storage = () => { try { return getStorage?.() ?? null; } catch { return null; } };
  return {
    get() {
      if (memory !== null) return memory;
      try {
        const raw = storage()?.getItem(key);
        if (raw === '1' || raw === '0') { kind = 'localStorage'; return raw === '1'; }
      } catch { /* The frame refuses reads: start from the default. */ }
      return false;
    },
    set(collapsed) {
      memory = Boolean(collapsed);
      try {
        const target = storage();
        if (!target) { kind = 'memory'; return; }
        target.setItem(key, memory ? '1' : '0');
        kind = 'localStorage';
      } catch { kind = 'memory'; }
    },
    get kind() { return kind; },
  };
}

// The smallest move of the board that brings a card fully into view after the board got narrower (a panel opened). `box` is the
// card in world coordinates, `view` holds the pan and the scale, `size` is the board now. A card that is already in view stays
// where it is, the zoom never changes, and a card bigger than the board lines up with its top-left corner.
export function revealPan(view, box, size, margin = 16) {
  const axis = (pan, start, length, room) => {
    const from = start * view.scale + pan;
    const to = from + length * view.scale;
    if (from >= 0 && to <= room) return pan;
    if (to - from > room - 2 * margin) return pan + (margin - from);
    return to > room ? pan - (to - (room - margin)) : pan + (margin - from);
  };
  return { panX: axis(view.panX, box.x, box.width, size.width), panY: axis(view.panY, box.y, box.height, size.height) };
}

// The toolbar above the board wraps to a second line when the board gets narrow, and that moves the board's top edge. Moving the pan
// by the same amount keeps every card where it was on the screen; closing the panel moves it back, so the pan ends where it began.
export function panForBoardTop(panY, topBefore, topAfter) {
  return panY + (topBefore - topAfter);
}

// The board changes size when a panel opens or the map list folds, and that is no reason to fit the drawing again. A new size of
// the window (the frame the screen lives in) is. The first look always counts, as the first fit always did.
export function createWindowSizeWatch() {
  let last = null;
  return {
    changed(width, height) {
      const same = last !== null && last.width === width && last.height === height;
      last = { width, height };
      return !same;
    },
  };
}

// What Esc does, in order: the kind menu, then the help popover, then the selection. A field, a name being edited (it has already
// handled the key), the connect mode or an empty selection leave Esc alone.
export function escapeAction({ kindMenuOpen = false, helpOpen = false, editing = false, defaultPrevented = false, connectMode = false, hasSelection = false } = {}) {
  if (kindMenuOpen) return 'kind-menu';
  if (helpOpen && !defaultPrevented) return 'help';
  if (editing || defaultPrevented || connectMode || !hasSelection) return null;
  return 'selection';
}

// Navigation uses the same unsaved predicate as external reloads, without flushing or discarding work.
export function detailNavigationReason(flags) {
  if (flags.conflict) return 'detailBlockedConflict';
  if (flags.largeBlocked) return 'detailBlockedLarge';
  if (flags.saveFailure) return 'detailBlockedFailed';
  if (flags.actionPending || flags.autosaving || flags.autosaveDirty || flags.dirty) return 'detailBlockedSaving';
  if (hasUnsavedWork(flags)) return 'detailBlockedDraft';
  return null;
}

export function detailMapOptions(maps, currentMapId, selectedMapId) {
  const options = maps.filter((map) => map.mapId !== currentMapId).map((map) => ({ mapId: map.mapId, title: map.title || map.mapId }));
  if (selectedMapId && !options.some((map) => map.mapId === selectedMapId)) options.unshift({ mapId: selectedMapId, title: selectedMapId, unlisted: true });
  return options;
}

export function captureMapView(state) {
  return { mapId: state.mapId, scale: state.scale, panX: state.panX, panY: state.panY, viewTouched: state.viewTouched, selected: clone(state.selected) };
}

export function createMapTrail(limit = 20) {
  const entries = [];
  return {
    push(view) { entries.push(clone(view)); if (entries.length > limit) entries.shift(); },
    pop() { return entries.pop(); },
    clear() { entries.length = 0; },
    get last() { return entries.length ? clone(entries[entries.length - 1]) : null; },
    get length() { return entries.length; },
  };
}

export function obsoleteDetailTarget(code) {
  return code === 'MAP_NOT_FOUND' || code === 'MAP_ID_INVALID';
}
