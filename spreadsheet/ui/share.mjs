export const MAX_SHARE_BYTES = 262_144;

// The browser engine's last row (Excel's limit): it rejects row 1048577 with "Invalid row".
const LAST_ROW = 1_048_576;

const alignments = new Set(['left', 'center', 'right']);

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

export function visibleSheets(model) {
  return (model?.getWorksheetsProperties?.() ?? [])
    .map((sheet, index) => ({ name: sheet.name, index, state: sheet.state }))
    .filter((sheet) => sheet.state === 'visible');
}

export function shouldShowSheetPicker(sheets) {
  return sheets.filter((sheet) => sheet.state === 'visible').length > 1;
}

export function defaultShareSelection(sheets, activeIndex, publicNames = null) {
  const visible = sheets.filter((sheet) => sheet.state === 'visible');
  if (visible.length === 1) return [visible[0].name];
  if (Array.isArray(publicNames)) {
    const publicSet = new Set(publicNames);
    return visible.filter((sheet) => publicSet.has(sheet.name)).map((sheet) => sheet.name);
  }
  const active = visible.find((sheet) => sheet.index === activeIndex);
  return [active?.name ?? visible[0]?.name].filter(Boolean);
}

function escapeHeading(value) {
  return String(value ?? 'Sheet')
    .replace(/[\\`*_{}\[\]()#+.!<>]/gu, '\\$&')
    .replace(/[\r\n]+/gu, ' ');
}

export function escapeTableCell(value) {
  return String(value ?? '')
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/\\/gu, '\\\\')
    .replace(/\|/gu, '\\|')
    .replace(/`/gu, '\\`')
    .replace(/\r\n|\r|\n/gu, '&#10;');
}

// The browser engine keeps a hidden row at zero height and a hidden column at zero width, and gives the size back when
// the row or column is shown again. The grid draws neither, so neither is shared. The browser build has no hidden flag.
const rowShown = (model, sheet, row) => model.getRowHeight(sheet, row) > 0;
const columnShown = (model, sheet, column) => model.getColumnWidth(sheet, column) > 0;

function shareTooLarge() {
  return Object.assign(new Error('Share document is over 262,144 bytes (256 KiB). Choose fewer sheets and try again.'), { code: 'SHARE_TOO_LARGE' });
}

// The shown rows and columns of one sheet's table: the box from the first to the last shown cell that displays text,
// with every shown row and column inside it (empty ones included, as the grid draws them). A cell that only carries a
// style displays nothing, so it never extends the box and empty trailing rows and columns are trimmed.
// The browser engine has no list of used cells: each row is asked which columns hold a cell (getColumnsWithData), and
// the displayed text of those cells alone is read.
function sheetBox(model, sheet) {
  const shownColumns = new Map();
  const isShownColumn = (column) => {
    if (!shownColumns.has(column)) shownColumns.set(column, columnShown(model, sheet, column));
    return shownColumns.get(column);
  };
  let textCells = 0;
  let firstRow = Infinity;
  let lastRow = 0;
  let firstColumn = Infinity;
  let lastColumn = 0;
  for (let row = 1; row <= LAST_ROW; row += 1) {
    const columns = model.getColumnsWithData(sheet, row);
    if (columns.length === 0 || !rowShown(model, sheet, row)) continue;
    for (const column of columns) {
      if (!isShownColumn(column) || model.getFormattedCellValue(sheet, row, column) === '') continue;
      textCells += 1;
      // Every such cell is a place in the table, and the table takes at least three bytes per place. So this many
      // cells cannot fit, and the sheet is refused before the rest of it is read.
      if (textCells * 3 > MAX_SHARE_BYTES) throw shareTooLarge();
      firstRow = Math.min(firstRow, row);
      lastRow = Math.max(lastRow, row);
      firstColumn = Math.min(firstColumn, column);
      lastColumn = Math.max(lastColumn, column);
    }
  }
  if (textCells === 0) return { rows: [], columns: [] };
  const rows = [];
  for (let row = firstRow; row <= lastRow; row += 1) {
    if (rowShown(model, sheet, row)) rows.push(row);
  }
  const columns = [];
  for (let column = firstColumn; column <= lastColumn; column += 1) {
    if (isShownColumn(column)) columns.push(column);
  }
  return { rows, columns };
}

// The browser engine answers getCellStyle with { style, icon, data_bar, rating }. The cell's format, its alignment
// included, is under `style`.
function styleAlignment(model, sheetIndex, row, column) {
  const horizontal = model.getCellStyle(sheetIndex, row, column).style.alignment?.horizontal;
  return alignments.has(horizontal) ? horizontal : undefined;
}

function displayedFormat(model, sheetIndex, name, rows, columns) {
  return {
    name,
    boldHeader: true,
    columns: columns.map((column) => {
      const width = Number(model.getColumnWidth(sheetIndex, column));
      const alignment = rows.length ? styleAlignment(model, sheetIndex, rows[0], column) : undefined;
      return {
        label: columnLabel(column),
        ...(Number.isFinite(width) && width > 0 && width <= 1000 ? { width: Math.round(width * 100) / 100 } : {}),
        ...(alignment ? { alignment } : {}),
        numberFormatAsDisplayed: true,
      };
    }),
  };
}

function assertSafeFormat(format) {
  return {
    version: 1,
    sheets: format.sheets.map((sheet) => ({
      name: sheet.name,
      boldHeader: sheet.boldHeader === true,
      columns: sheet.columns.map((column) => ({
        label: column.label,
        ...(Number.isFinite(column.width) ? { width: column.width } : {}),
        ...(alignments.has(column.alignment) ? { alignment: column.alignment } : {}),
        numberFormatAsDisplayed: column.numberFormatAsDisplayed === true,
      })),
    })),
  };
}

export function createShareDocument(model, selectedNames) {
  if (!model || !Array.isArray(selectedNames) || !selectedNames.length) {
    throw Object.assign(new Error('Choose at least one visible sheet.'), { code: 'SHARE_NO_SHEETS' });
  }
  const properties = model.getWorksheetsProperties();
  const selected = [...new Set(selectedNames)].map((name) => {
    const index = properties.findIndex((sheet) => sheet.name === name && sheet.state === 'visible');
    if (index < 0) throw Object.assign(new Error('Only visible sheets can be shared.'), { code: 'SHARE_SHEET_INVALID' });
    return { name, index };
  });
  const format = { version: 1, sheets: [] };
  const documents = [];
  const counts = [];
  for (const sheet of selected) {
    const { rows, columns } = sheetBox(model, sheet.index);
    // Every table cell takes at least three bytes, so a table this large cannot fit. Refused before its text is read.
    if (rows.length * columns.length * 3 > MAX_SHARE_BYTES) throw shareTooLarge();
    format.sheets.push(displayedFormat(model, sheet.index, sheet.name, rows, columns));
    counts.push(`${rows.length} × ${columns.length}`);
    const header = columns.length ? columns.map(columnLabel) : ['(empty)'];
    const lines = [`## ${escapeHeading(sheet.name)}`, '', `| ${header.join(' | ')} |`, `| ${header.map(() => '---').join(' | ')} |`];
    for (const row of rows) {
      const cells = columns.map((column) => escapeTableCell(model.getFormattedCellValue(sheet.index, row, column)));
      lines.push(`| ${cells.join(' | ')} |`);
    }
    if (!rows.length) lines.push('|  |');
    documents.push(lines.join('\n'));
  }
  const summary = `${selected.length} sheet${selected.length === 1 ? '' : 's'} · ${counts.join(' · ')}`;
  const safeFormat = assertSafeFormat(format);
  const text = `${summary}\n\n${documents.join('\n\n')}\n\n\`\`\`json\n${JSON.stringify(safeFormat)}\n\`\`\``;
  const bytes = new TextEncoder().encode(text).byteLength;
  if (bytes > MAX_SHARE_BYTES) throw shareTooLarge();
  return { text, bytes, sheetNames: selected.map((sheet) => sheet.name) };
}
