import { tIn } from './copy.mjs';

const MAX_ROWS = 1_048_576;
const MAX_COLUMNS = 16_384;
const DEFAULT_HEADER_WIDTH = 30;
const DEFAULT_HEADER_HEIGHT = 28;
const EMPTY_CONTEXT = { content: [] };

function positiveSize(value) {
  const size = Number(value);
  return Number.isFinite(size) && size > 0 ? size : 0;
}

function boundedInteger(value, fallback, maximum) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(maximum, Math.max(0, Math.trunc(number)));
}

export function columnLabel(column) {
  let value = Math.max(1, Math.trunc(Number(column) || 1));
  let label = '';
  while (value > 0) {
    value -= 1;
    label = String.fromCharCode(65 + (value % 26)) + label;
    value = Math.floor(value / 26);
  }
  return label;
}

export function cellLabel(row, column) {
  return `${columnLabel(column)}${Math.max(1, Math.trunc(Number(row) || 1))}`;
}

function rangeLabel(rowStart, columnStart, rowEnd, columnEnd) {
  const start = cellLabel(rowStart, columnStart);
  const end = cellLabel(rowEnd, columnEnd);
  return start === end ? start : `${start}:${end}`;
}

function lastVisibleIndex({ start, maximum, available, sizeAt }) {
  if (available <= 0) return start - 1;

  let occupied = 0;
  let lastVisible = start - 1;
  for (let index = start; index <= maximum; index += 1) {
    if (occupied >= available) break;
    const size = positiveSize(sizeAt(index));
    if (size === 0) continue;
    lastVisible = index;
    occupied += size;
  }
  return lastVisible;
}

function frozenExtent(model, sheet, count, sizeAt) {
  let extent = 0;
  for (let index = 1; index <= count; index += 1) extent += positiveSize(sizeAt.call(model, sheet, index));
  return extent;
}

/**
 * Finds the bounding A1 range that has at least one visible pixel in the grid.
 * IronCalc view coordinates and row/column dimensions are 1-based.
 */
export function computeVisibleRange({
  model,
  selectedView = model?.getSelectedView?.(),
  width,
  height,
  headerWidth = DEFAULT_HEADER_WIDTH,
  headerHeight = DEFAULT_HEADER_HEIGHT,
  maxRows = MAX_ROWS,
  maxColumns = MAX_COLUMNS,
}) {
  if (!model || !selectedView) return null;
  const sheet = selectedView.sheet ?? model.getSelectedSheet();
  const rowLimit = Math.max(1, Math.trunc(maxRows));
  const columnLimit = Math.max(1, Math.trunc(maxColumns));
  const frozenRows = boundedInteger(model.getFrozenRowsCount(sheet), 0, rowLimit);
  const frozenColumns = boundedInteger(model.getFrozenColumnsCount(sheet), 0, columnLimit);
  const topRow = Math.min(rowLimit, Math.max(1, Math.trunc(Number(selectedView.top_row) || 1)));
  const leftColumn = Math.min(columnLimit, Math.max(1, Math.trunc(Number(selectedView.left_column) || 1)));
  const rowStart = Math.max(frozenRows + 1, topRow);
  const columnStart = Math.max(frozenColumns + 1, leftColumn);
  const frozenHeight = frozenExtent(model, sheet, frozenRows, model.getRowHeight);
  const frozenWidth = frozenExtent(model, sheet, frozenColumns, model.getColumnWidth);
  const availableHeight = Math.max(0, positiveSize(height) - positiveSize(headerHeight) - frozenHeight);
  const availableWidth = Math.max(0, positiveSize(width) - positiveSize(headerWidth) - frozenWidth);
  const scrollRowEnd = lastVisibleIndex({
    start: rowStart,
    maximum: rowLimit,
    available: availableHeight,
    sizeAt: (row) => model.getRowHeight(sheet, row),
  });
  const scrollColumnEnd = lastVisibleIndex({
    start: columnStart,
    maximum: columnLimit,
    available: availableWidth,
    sizeAt: (column) => model.getColumnWidth(sheet, column),
  });
  const rowEnd = Math.max(frozenRows, scrollRowEnd);
  const columnEnd = Math.max(frozenColumns, scrollColumnEnd);
  const visibleRowStart = frozenRows > 0 ? 1 : rowStart;
  const visibleColumnStart = frozenColumns > 0 ? 1 : columnStart;

  if (rowEnd < visibleRowStart || columnEnd < visibleColumnStart) return null;
  return {
    rowStart: visibleRowStart,
    rowEnd,
    columnStart: visibleColumnStart,
    columnEnd,
    a1: rangeLabel(visibleRowStart, visibleColumnStart, rowEnd, columnEnd),
    frozen: { rows: frozenRows, columns: frozenColumns },
  };
}

function cleanLabel(value, fallback) {
  const label = String(value ?? '').replace(/[\u0000-\u001f\u007f]/gu, ' ').replace(/\s+/gu, ' ').trim();
  return (label || fallback).slice(0, 180);
}

function a1Selection(selectedView) {
  const row = Math.max(1, Math.trunc(Number(selectedView.row) || 1));
  const column = Math.max(1, Math.trunc(Number(selectedView.column) || 1));
  const range = Array.isArray(selectedView.range) && selectedView.range.length === 4
    ? selectedView.range.map((value) => Math.max(1, Math.trunc(Number(value) || 1)))
    : [row, column, row, column];
  const rowStart = Math.min(range[0], range[2]);
  const columnStart = Math.min(range[1], range[3]);
  const rowEnd = Math.max(range[0], range[2]);
  const columnEnd = Math.max(range[1], range[3]);
  return {
    activeCell: cellLabel(row, column),
    selection: rangeLabel(rowStart, columnStart, rowEnd, columnEnd),
  };
}

export function createViewContextPayload({
  workbookId,
  workbookName,
  model,
  width,
  height,
  locale = 'en',
}) {
  if (!model || !workbookId) return null;
  const view = model.getSelectedView();
  const selectedSheet = model.getSelectedSheet();
  const sheet = cleanLabel(model.getWorksheetsProperties()?.[selectedSheet]?.name, tIn(locale, 'contextSheetFallback', { index: selectedSheet + 1 }));
  const visible = computeVisibleRange({ model, selectedView: view, width, height });
  if (!visible) return null;
  const { activeCell, selection } = a1Selection(view);
  const frozen = visible.frozen;
  const frozenNotes = [];
  if (frozen.rows > 0) frozenNotes.push(tIn(locale, 'contextFrozenRows', { count: frozen.rows }));
  if (frozen.columns > 0) frozenNotes.push(tIn(locale, 'contextFrozenColumns', { label: columnLabel(frozen.columns) }));
  const document = cleanLabel(workbookName, tIn(locale, 'importedWorkbook'));
  const shortId = `${String(workbookId).slice(0, 4)}…`;
  const lines = [
    tIn(locale, 'contextHeader', { document, id: shortId }),
    tIn(locale, 'contextSheet', { sheet }),
    tIn(locale, 'contextSelection', { cell: activeCell, range: selection }),
    frozenNotes.length
      ? tIn(locale, 'contextVisibleWithNotes', { range: visible.a1, notes: frozenNotes.join(', ') })
      : tIn(locale, 'contextVisible', { range: visible.a1 }),
    tIn(locale, 'contextReadHint'),
  ];
  const text = lines.join('\n').slice(0, 2_048);
  return {
    content: [{ type: 'text', text }],
    structuredContent: {
      workbookId: String(workbookId),
      sheet,
      activeCell,
      selection,
      visibleRange: visible.a1,
      frozen,
    },
  };
}

/** Debounces model-context updates and serializes host calls. */
export function createViewContextReporter({
  app,
  getPayload,
  onStatus = () => {},
  debounceMs = 250,
}) {
  let active = false;
  let timer = null;
  let queue = Promise.resolve();
  let lastRequestedSignature = null;
  let lastDeliveredSignature = null;

  function isSupported() {
    try {
      return Boolean(app?.getHostCapabilities?.()?.updateModelContext) && typeof app?.updateModelContext === 'function';
    } catch {
      return false;
    }
  }

  function enqueue(payload) {
    if (!isSupported()) {
      onStatus('unsupported');
      return queue;
    }
    const signature = JSON.stringify(payload);
    if (signature === lastRequestedSignature) {
      if (signature === lastDeliveredSignature) onStatus(payload.content.length ? 'shared' : 'cleared');
      return queue;
    }
    lastRequestedSignature = signature;
    const run = queue.then(async () => {
      const answer = await app.updateModelContext(payload);
      if (answer?.isError) throw new Error('MODEL_CONTEXT_FAILED');
      lastDeliveredSignature = signature;
      onStatus(payload.content.length ? 'shared' : 'cleared');
    });
    queue = run.catch((error) => {
      if (lastRequestedSignature === signature) lastRequestedSignature = lastDeliveredSignature;
      onStatus('error', error);
    });
    return queue;
  }

  function sendCurrent() {
    timer = null;
    if (!active) return queue;
    if (!isSupported()) {
      onStatus('unsupported');
      return queue;
    }
    try {
      const payload = getPayload();
      if (!payload) return queue;
      return enqueue(payload);
    } catch (error) {
      onStatus('error', error);
      return enqueue(EMPTY_CONTEXT);
    }
  }

  function schedule() {
    if (!active) return;
    if (!isSupported()) {
      onStatus('unsupported');
      return;
    }
    onStatus('pending');
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(sendCurrent, Math.max(0, debounceMs));
  }

  function open() {
    active = true;
    schedule();
  }

  function close() {
    active = false;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const emptySignature = JSON.stringify(EMPTY_CONTEXT);
    const hasContext = [lastRequestedSignature, lastDeliveredSignature]
      .some((signature) => signature && signature !== emptySignature);
    if (hasContext) return enqueue(EMPTY_CONTEXT);
    return queue;
  }

  async function flush() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    await sendCurrent();
    await queue;
  }

  return { open, schedule, close, flush, drain: () => queue };
}
