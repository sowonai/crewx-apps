const alignments = new Set(['left', 'center', 'right']);

function splitTableRow(line) {
  const text = String(line ?? '').trim();
  const cells = [];
  let cell = '';
  for (let index = text.startsWith('|') ? 1 : 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '\\' && index + 1 < text.length) {
      cell += char + text[index + 1];
      index += 1;
    } else if (char === '|') {
      cells.push(cell.trim());
      cell = '';
    } else {
      cell += char;
    }
  }
  if (cell || text.endsWith('|')) cells.push(cell.trim());
  if (text.endsWith('|')) cells.pop();
  return cells;
}

function decodeTableCell(value) {
  return String(value ?? '')
    .replace(/\\([\\|`])/gu, '$1')
    .replace(/&#10;/giu, '\n')
    .replace(/&lt;/giu, '<')
    .replace(/&gt;/giu, '>')
    .replace(/&amp;/giu, '&');
}

function decodeHeading(value) {
  return String(value ?? '').replace(/\\([\\`*_{}\[\]()#+.!<>-])/gu, '$1');
}

function sanitizeFormats(value) {
  if (!value || typeof value !== 'object' || value.version !== 1 || !Array.isArray(value.sheets)) return null;
  const sheets = [];
  for (const sheet of value.sheets) {
    if (!sheet || typeof sheet.name !== 'string' || !Array.isArray(sheet.columns)) continue;
    const columns = sheet.columns.slice(0, 16_384).map((column) => {
      const item = { label: String(column?.label ?? '').slice(0, 3), numberFormatAsDisplayed: column?.numberFormatAsDisplayed === true };
      const width = Number(column?.width);
      if (Number.isFinite(width) && width > 0 && width <= 1000) item.width = width;
      if (alignments.has(column?.alignment)) item.alignment = column.alignment;
      return item;
    });
    sheets.push({ name: sheet.name, boldHeader: sheet.boldHeader === true, columns });
  }
  return { version: 1, sheets };
}

export function parseShareDocument(text) {
  const source = String(text ?? '').replace(/\r\n?/gu, '\n');
  const formatMatch = source.match(/(?:^|\n)```json\n([\s\S]*?)\n```\s*$/u);
  let format = null;
  let body = source;
  if (formatMatch) {
    try { format = sanitizeFormats(JSON.parse(formatMatch[1])); } catch { format = null; }
    body = source.slice(0, formatMatch.index).trimEnd();
  }
  const lines = body.split('\n');
  const summary = lines.shift() ?? '';
  const sheets = [];
  let current = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.startsWith('## ')) {
      current = { name: decodeHeading(line.slice(3)), headers: [], rows: [] };
      sheets.push(current);
      continue;
    }
    if (!current || !line.startsWith('|')) continue;
    const header = splitTableRow(line);
    const separator = splitTableRow(lines[index + 1] ?? '');
    if (!header.length || !separator.length || !separator.every((cell) => /^:?-{3,}:?$/u.test(cell))) continue;
    current.headers = header.map(decodeTableCell);
    index += 1;
    while (index + 1 < lines.length && lines[index + 1].startsWith('|')) {
      const row = splitTableRow(lines[index + 1]);
      if (row.length === current.headers.length) current.rows.push(row.map(decodeTableCell));
      index += 1;
    }
  }
  return { summary, sheets, format };
}

export function renderShareDocument(root, text, labels = {}) {
  const parsed = parseShareDocument(text);
  root.replaceChildren();
  const summary = document.createElement('p');
  summary.className = 'summary';
  summary.textContent = parsed.summary || labels.loading || 'Shared spreadsheet';
  root.append(summary);
  const formats = new Map((parsed.format?.sheets ?? []).map((sheet) => [sheet.name, sheet]));
  for (const sheet of parsed.sheets) {
    const section = document.createElement('section');
    section.className = 'sheet';
    const heading = document.createElement('h2');
    heading.textContent = sheet.name;
    section.append(heading);
    const scroll = document.createElement('div');
    scroll.className = 'table-scroll';
    const table = document.createElement('table');
    const format = formats.get(sheet.name);
    if (format) {
      const colgroup = document.createElement('colgroup');
      for (const column of format.columns) {
        const col = document.createElement('col');
        if (column.width) col.style.width = `${column.width}px`;
        colgroup.append(col);
      }
      table.append(colgroup);
    }
    const header = document.createElement('thead');
    const headerRow = document.createElement('tr');
    sheet.headers.forEach((value, index) => {
      const cell = document.createElement('th');
      cell.textContent = value;
      if (format?.boldHeader) cell.style.fontWeight = '700';
      if (format?.columns[index]?.alignment) cell.style.textAlign = format.columns[index].alignment;
      headerRow.append(cell);
    });
    header.append(headerRow);
    table.append(header);
    const body = document.createElement('tbody');
    for (const row of sheet.rows) {
      const rowElement = document.createElement('tr');
      row.forEach((value, index) => {
        const cell = document.createElement('td');
        cell.textContent = value;
        if (format?.columns[index]?.alignment) cell.style.textAlign = format.columns[index].alignment;
        rowElement.append(cell);
      });
      body.append(rowElement);
    }
    table.append(body);
    scroll.append(table);
    section.append(scroll);
    root.append(section);
  }
  if (!parsed.sheets.length) {
    const empty = document.createElement('p');
    empty.textContent = labels.empty || 'No tables were found in this document.';
    root.append(empty);
  }
  return parsed;
}
