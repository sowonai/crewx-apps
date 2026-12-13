// Pure: the browser bundle imports this file too, so it must not use Node built-in modules.
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const DAY_LABELS = ['월', '화', '수', '목', '금', '토', '일'];
const DAY_LABEL_TO_KEY = Object.fromEntries(DAY_LABELS.map((label, index) => [label, DAYS[index]]));

const DAILY_HEADER = ['시작', '끝', '일정'];
const WEEKLY_HEADER = ['요일', '시작', '끝', '수업', '장소'];
const LEGACY_HEADER = ['ID', '요일', '시작', '종료', '일정', '분류', '장소'];
const THEME_NAMES = new Map([
  ['simple', '깔끔'], ['berry', '딸기우유'], ['bear', '곰돌이'], ['night', '밤하늘'],
  ['unicorn', '솜사탕'], ['chick', '병아리'], ['pinkcat', '핑크냥'], ['blossom', '벚꽃'],
  ['ocean', '고래 바다'], ['cheese', '치즈냥'], ['bunny', '토끼'], ['dino', '공룡'],
]);
const THEME_IDS_BY_NAME = new Map([...THEME_NAMES].map(([id, name]) => [name, id]));

export class AppError extends Error {
  constructor(code, outcome = 'rejected') {
    super(code);
    this.name = 'AppError';
    this.code = code;
    this.outcome = outcome;
  }
}

export function fail(code, outcome = 'rejected') {
  throw new AppError(code, outcome);
}

function assertText(value, maxLength, code = 'INPUT_INVALID', allowEmpty = false) {
  if (typeof value !== 'string') fail(code);
  const normalized = value.trim();
  if ((!allowEmpty && normalized.length === 0) || normalized.length > maxLength || /[|\r\n]/u.test(normalized)) {
    fail(code);
  }
  return normalized;
}

function parseTime(value, isEnd) {
  if (typeof value !== 'string') fail('INVALID_TIME');
  if (isEnd && value === '24:00') return 24 * 60;
  if (!/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/u.test(value)) fail('INVALID_TIME');
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

function normalizeDays(days) {
  if (!Array.isArray(days) || days.length < 1 || days.length > DAYS.length) fail('INVALID_DAYS');
  if (days.some((day) => !DAYS.includes(day)) || new Set(days).size !== days.length) fail('INVALID_DAYS');
  return DAYS.filter((day) => days.includes(day));
}

function parseDaysFromMarkdown(value) {
  if (typeof value !== 'string' || !value.trim()) fail('INVALID_DAYS');
  const labels = value.trim().split(/[,\s]+/u);
  const parsed = labels.map((label) => DAY_LABEL_TO_KEY[label]);
  if (parsed.some((day) => !day) || new Set(parsed).size !== parsed.length) fail('INVALID_DAYS');
  const normalized = normalizeDays(parsed);
  if (normalized.some((day, index) => day !== parsed[index])) fail('INVALID_DAYS');
  return normalized;
}

export function validateTitle(title) {
  return assertText(title, 120, 'INVALID_TITLE');
}

export function normalizeTheme(value, allowEmpty = true) {
  if (value === undefined && allowEmpty) return '';
  if (typeof value !== 'string') fail('INVALID_THEME');
  const trimmed = value.trim();
  if (!trimmed && allowEmpty) return '';
  if (THEME_NAMES.has(trimmed)) return trimmed;
  const id = THEME_IDS_BY_NAME.get(trimmed);
  if (id) return id;
  fail('INVALID_THEME');
}

export function normalizeDailyEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('INPUT_INVALID');
  const start = assertText(raw.start, 5, 'INVALID_TIME');
  const end = assertText(raw.end, 5, 'INVALID_TIME');
  const startMinutes = parseTime(start, false);
  const endMinutes = parseTime(end, true);
  const endAbsolute = endMinutes <= startMinutes ? endMinutes + 24 * 60 : endMinutes;
  if (endAbsolute <= startMinutes || endAbsolute - startMinutes >= 24 * 60) fail('INVALID_TIME');
  return {
    start,
    end,
    title: assertText(raw.title, 120, 'INVALID_ENTRY'),
  };
}

export function normalizeWeeklyEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('INPUT_INVALID');
  const days = normalizeDays(raw.days);
  const start = assertText(raw.start, 5, 'INVALID_TIME');
  const end = assertText(raw.end, 5, 'INVALID_TIME');
  if (parseTime(start, false) >= parseTime(end, true)) fail('INVALID_TIME');
  return {
    days,
    start,
    end,
    title: assertText(raw.title, 120, 'INVALID_ENTRY'),
    location: assertText(raw.location ?? '', 80, 'INVALID_ENTRY', true),
  };
}

function dailySegments(entry) {
  const start = parseTime(entry.start, false);
  const end = parseTime(entry.end, true);
  const absoluteEnd = end <= start ? end + 24 * 60 : end;
  if (absoluteEnd <= 24 * 60) return [[start, absoluteEnd]];
  return [[start, 24 * 60], [0, absoluteEnd - 24 * 60]];
}

function segmentsOverlap(left, right) {
  return left.some(([leftStart, leftEnd]) =>
    right.some(([rightStart, rightEnd]) => leftStart < rightEnd && rightStart < leftEnd));
}

function validateEntries(type, entries) {
  if (!Array.isArray(entries)) fail('PARSE_ERROR', 'failed');
  const normalized = entries.map((entry) => type === 'daily'
    ? normalizeDailyEntry(entry)
    : normalizeWeeklyEntry(entry));

  if (type === 'daily') {
    for (let left = 0; left < normalized.length; left += 1) {
      for (let right = left + 1; right < normalized.length; right += 1) {
        if (segmentsOverlap(dailySegments(normalized[left]), dailySegments(normalized[right]))) fail('OVERLAP');
      }
    }
    return normalized;
  }

  for (const day of DAYS) {
    const matching = normalized.filter((entry) => entry.days.includes(day));
    for (let left = 0; left < matching.length; left += 1) {
      const leftStart = parseTime(matching[left].start, false);
      const leftEnd = parseTime(matching[left].end, true);
      for (let right = left + 1; right < matching.length; right += 1) {
        const rightStart = parseTime(matching[right].start, false);
        const rightEnd = parseTime(matching[right].end, true);
        if (leftStart < rightEnd && rightStart < leftEnd) fail('OVERLAP');
      }
    }
  }
  return normalized;
}

function splitMarkdownRow(line, expectedCells) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) fail('PARSE_ERROR', 'failed');
  const cells = trimmed.slice(1, -1).split('|').map((cell) => cell.trim());
  if (cells.length !== expectedCells) fail('PARSE_ERROR', 'failed');
  return cells;
}

function isSeparatorRow(cells) {
  return cells.every((cell) => /^:?-{3,}:?$/u.test(cell));
}

export function parseMarkdown(markdown) {
  if (typeof markdown !== 'string' || markdown.length > 48_000 || markdown.includes('\0')) fail('PARSE_ERROR', 'failed');
  const normalized = markdown.replace(/\r\n/gu, '\n');
  if (normalized.includes('\r')) fail('PARSE_ERROR', 'failed');
  const lines = normalized.split('\n');
  if (lines[0]?.startsWith('\uFEFF') || !lines[0]?.startsWith('# ')) fail('PARSE_ERROR', 'failed');
  const title = validateTitle(lines[0].slice(2));

  let index = 1;
  while (index < lines.length && lines[index].trim() === '') index += 1;
  let theme = '';
  if (lines[index]?.trim().startsWith('테마:')) {
    theme = normalizeTheme(lines[index].trim().slice('테마:'.length), false);
    index += 1;
    while (index < lines.length && lines[index].trim() === '') index += 1;
  }
  if (index + 1 >= lines.length) fail('PARSE_ERROR', 'failed');
  const rawHeader = lines[index].trim();
  if (rawHeader.startsWith('|') && rawHeader.endsWith('|')) {
    const possibleLegacy = rawHeader.slice(1, -1).split('|').map((cell) => cell.trim());
    if (possibleLegacy.length === LEGACY_HEADER.length && possibleLegacy.every((cell, i) => cell === LEGACY_HEADER[i])) {
      fail('LEGACY_FORMAT', 'failed');
    }
  }

  const headerLine = lines[index];
  if (!headerLine.trim().startsWith('|') || !headerLine.trim().endsWith('|')) fail('PARSE_ERROR', 'failed');
  const headerCount = headerLine.trim().slice(1, -1).split('|').length;
  const header = splitMarkdownRow(headerLine, headerCount);
  const type = header.length === DAILY_HEADER.length && header.every((cell, i) => cell === DAILY_HEADER[i])
    ? 'daily'
    : header.length === WEEKLY_HEADER.length && header.every((cell, i) => cell === WEEKLY_HEADER[i])
      ? 'weekly'
      : null;
  if (!type) fail('PARSE_ERROR', 'failed');
  index += 1;

  const separators = splitMarkdownRow(lines[index], header.length);
  if (!isSeparatorRow(separators)) fail('PARSE_ERROR', 'failed');
  index += 1;

  const entries = [];
  let sawTrailingBlank = false;
  for (; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === '') {
      sawTrailingBlank = true;
      continue;
    }
    if (sawTrailingBlank) fail('PARSE_ERROR', 'failed');
    const cells = splitMarkdownRow(line, header.length);
    if (type === 'daily') {
      entries.push(normalizeDailyEntry({ start: cells[0], end: cells[1], title: cells[2] }));
    } else {
      entries.push(normalizeWeeklyEntry({
        days: parseDaysFromMarkdown(cells[0]),
        start: cells[1],
        end: cells[2],
        title: cells[3],
        location: cells[4],
      }));
    }
  }
  return { title, type, theme, entries: validateEntries(type, entries) };
}

function daysToLabel(days) {
  return days.map((day) => DAY_LABELS[DAYS.indexOf(day)]).join(' ');
}

export function serializeMarkdown(title, type, entries, theme = '') {
  const safeTitle = validateTitle(title);
  if (type !== 'daily' && type !== 'weekly') fail('INVALID_TYPE');
  const safeTheme = normalizeTheme(theme);
  const safeEntries = validateEntries(type, entries);
  const header = type === 'daily'
    ? '| 시작 | 끝 | 일정 |'
    : '| 요일 | 시작 | 끝 | 수업 | 장소 |';
  const separators = type === 'daily'
    ? '| --- | --- | --- |'
    : '| --- | --- | --- | --- | --- |';
  const rows = type === 'daily'
    ? safeEntries.map((entry) => '| ' + entry.start + ' | ' + entry.end + ' | ' + entry.title + ' |')
    : safeEntries.map((entry) => '| ' + daysToLabel(entry.days) + ' | ' + entry.start + ' | ' + entry.end
      + ' | ' + entry.title + ' | ' + entry.location + ' |');
  return ['# ' + safeTitle, ...(safeTheme ? ['', '테마: ' + THEME_NAMES.get(safeTheme), ''] : ['']), header, separators, ...rows, ''].join('\n');
}

export function replaceThemeLine(markdown, theme) {
  const themeId = normalizeTheme(theme, false);
  const themeName = THEME_NAMES.get(themeId);
  const rawLines = [];
  let cursor = 0;
  while (cursor < markdown.length) {
    const newlineAt = markdown.indexOf('\n', cursor);
    if (newlineAt < 0) {
      rawLines.push({ text: markdown.slice(cursor), start: cursor, newline: '' });
      cursor = markdown.length;
    } else {
      const textEnd = newlineAt > cursor && markdown[newlineAt - 1] === '\r' ? newlineAt - 1 : newlineAt;
      rawLines.push({ text: markdown.slice(cursor, textEnd), start: cursor, newline: markdown.slice(textEnd, newlineAt + 1) });
      cursor = newlineAt + 1;
    }
  }
  let index = 1;
  while (index < rawLines.length && rawLines[index].text.trim() === '') index += 1;
  if (rawLines[index]?.text.trim().startsWith('테마:')) index += 1;
  while (index < rawLines.length && rawLines[index].text.trim() === '') index += 1;
  const tableStart = rawLines[index]?.start;
  if (tableStart === undefined) fail('PARSE_ERROR', 'failed');
  const firstLine = rawLines[0];
  const newline = firstLine.newline || '\n';
  return `${firstLine.text}${newline}${newline}테마: ${themeName}${newline}${newline}${markdown.slice(tableStart)}`;
}
