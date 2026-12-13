import { GENERIC_READ_REASON, isDisplaySafeText } from './display-text.mjs';
import { photoSourceFields } from './source-link.mjs';

const AGE_GROUPS = new Set(['10대 미만', '10대', '20대', '30대', '40대', '50대', '60대', '70대 이상']);
const COST_CATEGORIES = new Set(['숙소', '식비', '이동', '체험·입장', '쇼핑·기타', '항공']);
const KIND_LIMIT = 12;

// English explanations for the failures whose diagnostic quotes stored Korean tokens. A stored token is
// described by its English display name (or generically) here, never quoted.
const SAFE_REASONS = Object.freeze({
  cost: 'Cost must be written as a total amount, a per-person amount, free, or not entered.',
  travelLine: 'The travel line is not in the expected format. It needs a mode and optional minutes.',
  segments: 'Each segment must be a mode and its minutes, joined with →.',
  unavailableNeedsReason: 'An unavailable option needs an unavailable reason line.',
  stayRange: 'Stay must be 0–1440 minutes and applies only to stops other than home and flight stops.',
  timeShift: 'Time difference must be written as hours, optional minutes, and a note.',
  needsKind: 'A stop needs a kind line.',
  flightNeedsArrival: 'A flight stop needs an arrival line.',
  flightOnlyLines: 'The arrival and time difference lines can only be used on flight stops.',
  noStayOnHomeOrFlight: 'A home or flight stop cannot have a stay line.',
  budgetBasis: '"budget_basis" must be set to the total or per-person value.',
  budgetFlight: '"budget_flight" must be set to the included or excluded value.',
  dateHeading: 'A date section heading must give a date and its weekday in the document format.',
  stopId: 'A stop id must be 6 lowercase letters or digits.',
  highlightLine: 'The highlight line must be written as "yes".',
  ownerLine: 'The owner line needs a name.',
  martLine: 'The mart line must be written as "yes".',
  linkLine: 'The linked-stop line must hold a stop id.',
  sourceLine: 'A photo source line must name a photo on the same stop, once.',
  sourceFormat: 'A photo source line must be file, then a link in brackets and parentheses, then a note.',
  paidBy: 'The paid-by line needs a name of 1–20 characters, with no control characters, HTML, file path or web address.',
  splitAmong: 'The split line needs 1–20 names, each different, separated by commas. Each name is 1–20 characters.',
});

// English display names for the stored line labels a diagnostic can name.
const LINE_NAMES = Object.freeze({
  '종류': 'kind',
  '머무름': 'stay',
  '비용': 'cost',
  '위치': 'location',
  '메모': 'note',
  '도착': 'arrival',
  '시차': 'time difference',
  '교통편 후보': 'transit options',
  '구간': 'segments',
  '좋은 점': 'pros',
  '불편한 점': 'cons',
  '이유': 'reason',
  '못 타는 이유': 'unavailable reason',
  '식별': 'id',
  '하이라이트': 'highlight',
  '담당': 'owner',
  '마트': 'mart',
  '일정': 'linked stop',
  '낸 사람': 'paid by',
});

// Stable identifier of a stop (write `  - 식별: a1b2c3`). Assigned when a checklist item links to the stop.
export const STOP_ID_PATTERN = /^[a-z0-9]{6}$/;
export const PHOTO_FILE_PATTERN = /^[A-Za-z0-9가-힣_][A-Za-z0-9가-힣._ -]{0,100}\.(?:jpg|jpeg|png|webp)$/;
export const CHECKLIST_GROUP_LIMIT = 10;
export const CHECKLIST_ITEM_LIMIT = 100;
// The person who already paid a stop's or booking's cost (`  - 낸 사람: <이름>`): 1–20 characters, no control characters.
export const PAID_BY_LIMIT = 20;
export const PAID_BY_CONTROL = /[\u0000-\u001f\u007f]/;
// Who shares a cost (`  - 나눌 사람: <이름>[, <이름>…]`): up to 20 names. A name matches a traveler when the spaces are ignored.
export const SPLIT_LIMIT = 20;
export function nameKey(name) {
  return String(name).replace(/\s+/g, '');
}

function duplicateLineReason(key, scope = '') {
  const name = Object.hasOwn(LINE_NAMES, key) ? `The ${LINE_NAMES[key]} line` : 'A line';
  return `${name}${scope ? ` ${scope}` : ''} can only appear once.`;
}

// `reason` is the parser's diagnostic and may quote stored Korean tokens or document text. `displayReason`
// is the English explanation shown to the user; anything that is not display-safe becomes the generic one.
export class DocumentError extends Error {
  constructor(line, reason, code = 'DOCUMENT_UNREADABLE', displayReason = reason) {
    super(reason);
    this.name = 'DocumentError';
    this.line = line;
    this.reason = reason;
    this.code = code;
    this.displayReason = isDisplaySafeText(displayReason) ? displayReason.trim() : GENERIC_READ_REASON;
  }
}

function fail(lineIndex, reason, displayReason) {
  throw new DocumentError(lineIndex + 1, reason, 'DOCUMENT_UNREADABLE', displayReason);
}

function splitRawLines(source) {
  const lines = [];
  let start = 0;
  for (let index = 0; index < source.length; index++) {
    if (source[index] === '\n') {
      lines.push(source.slice(start, index + 1));
      start = index + 1;
    } else if (source[index] === '\r' && source[index + 1] !== '\n') {
      lines.push(source.slice(start, index + 1));
      start = index + 1;
    }
  }
  if (start < source.length) lines.push(source.slice(start));
  return lines;
}

export function lineText(raw) {
  return raw.replace(/(?:\r\n|\n|\r)$/, '');
}

function lineEnding(lines) {
  return lines.find(raw => /(?:\r\n|\n|\r)$/.test(raw))?.match(/(?:\r\n|\n|\r)$/)?.[0] || '\n';
}

function replaceRawLine(raw, value) {
  const ending = raw.match(/(?:\r\n|\n|\r)$/)?.[0] || '';
  return value + ending;
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day;
}

function dateList(start, end) {
  if (!validDate(start) || !validDate(end) || start > end) return [];
  const result = [];
  for (let cursor = new Date(`${start}T00:00:00Z`), last = new Date(`${end}T00:00:00Z`); cursor <= last; cursor = new Date(cursor.getTime() + 86400000)) {
    result.push(cursor.toISOString().slice(0, 10));
    if (result.length > 366) return [];
  }
  return result;
}

function weekDay(date) {
  return ['일', '월', '화', '수', '목', '금', '토'][new Date(`${date}T00:00:00Z`).getUTCDay()];
}

function dateFromHeading(text, year) {
  const match = /^## (\d{1,2})\/(\d{1,2}) \((.)\)$/.exec(text);
  if (!match) return null;
  const date = `${year}-${String(Number(match[1])).padStart(2, '0')}-${String(Number(match[2])).padStart(2, '0')}`;
  if (!validDate(date) || weekDay(date) !== match[3]) return { invalid: true };
  return date;
}

function assertCell(value, lineIndex, label, max = 4096) {
  if (value.includes('\n') || value.includes('\r') || value.includes('|')) fail(lineIndex, `${label} cannot contain line breaks or the | character.`);
  if (value.length > max) fail(lineIndex, `${label} must be ${max} characters or fewer.`);
  if (/<[a-z!/][^>]*>/i.test(value)) fail(lineIndex, `${label} cannot contain HTML tags.`);
  if (/(?:^|[\s(])(?:\/|~\/|\.\.?\/|[A-Za-z]:[\\/])/.test(value)) fail(lineIndex, `${label} cannot contain a file path.`);
  return value;
}

function assertPublicCell(value, lineIndex, label, max) {
  const text = assertCell(value, lineIndex, label, max);
  if (/https?:\/\/|(?:^|[\s(])(?:\/|~\/|\.\.?\/|[A-Za-z]:[\\/])/.test(text)) {
    fail(lineIndex, `${label} cannot contain a web address or file path.`);
  }
  return text;
}

function parseClock(value, lineIndex, label, allowNextDay = true) {
  const match = /^(다음날 )?(\d{2}):(\d{2})$/.exec(value);
  if (!match || (!allowNextDay && match[1]) || Number(match[2]) > 23 || Number(match[3]) > 59) {
    fail(lineIndex, `${label} must be in HH:MM format.`);
  }
  return Number(match[2]) * 60 + Number(match[3]) + (match[1] ? 1440 : 0);
}

function parseCostText(value, lineIndex, categoryHint = '이동') {
  const free = /^무료 · (.+)$/.exec(value);
  if (free) {
    if (!COST_CATEGORIES.has(free[1])) fail(lineIndex, 'The cost category is not valid.');
    return { amount: 0, basis: 'total', category: free[1] };
  }
  const missing = /^미입력 · (.+)$/.exec(value);
  if (missing) {
    if (!COST_CATEGORIES.has(missing[1])) fail(lineIndex, 'The cost category is not valid.');
    return { amount: null, basis: 'total', category: missing[1] };
  }
  const amount = /^(전체|1인) ([0-9,]+)원(?: · (.+))?$/.exec(value);
  if (!amount) fail(lineIndex, 'Cost must be written as "전체 N원", "1인 N원", "무료", or "미입력".', SAFE_REASONS.cost);
  const integer = Number(amount[2].replaceAll(',', ''));
  const category = amount[3] || categoryHint;
  if (!Number.isSafeInteger(integer) || integer < 0 || !COST_CATEGORIES.has(category)) fail(lineIndex, 'The cost amount or category is not valid.');
  return { amount: integer, basis: amount[1] === '1인' ? 'person' : 'total', category };
}

function formatCost(cost, includeCategory = true) {
  if (!cost) return '';
  const category = includeCategory ? ` · ${cost.category}` : '';
  if (cost.amount == null) return `미입력${category}`;
  if (cost.amount === 0) return `무료${category}`;
  return `${cost.basis === 'person' ? '1인' : '전체'} ${cost.amount.toLocaleString('en-US')}원${category}`;
}

// Read leniently: a payer on a stop with no amount, or on a free or not-entered cost, is kept and shown, but adds nothing to
// the totals (plan.mjs summary). Only the write rule in engine.mjs refuses to record one without an amount.
function parsePaidBy(value, lineIndex) {
  const name = assertPublicCell(value.trim(), lineIndex, 'Paid by', PAID_BY_LIMIT);
  if (!name || PAID_BY_CONTROL.test(name)) fail(lineIndex, 'The paid-by line needs a name of 1–20 characters.', SAFE_REASONS.paidBy);
  return name;
}

// The people who share a cost: 1–20 names separated by commas. Names are checked like the payer; a name that is not a traveler
// is read here and ignored by the settlement, so a file never fails to open because of one.
function parseSplitAmong(value, lineIndex) {
  const names = value.split(',').map(name => name.trim());
  if (names.length > SPLIT_LIMIT) fail(lineIndex, 'Up to 20 names can share one cost.', SAFE_REASONS.splitAmong);
  const keys = new Set();
  for (const name of names) {
    if (!name || name.length > PAID_BY_LIMIT || PAID_BY_CONTROL.test(name)) fail(lineIndex, 'A name in the split line must be 1–20 characters.', SAFE_REASONS.splitAmong);
    assertPublicCell(name, lineIndex, 'Split name', PAID_BY_LIMIT);
    if (keys.has(nameKey(name))) fail(lineIndex, 'A name can only appear once in the split line.', SAFE_REASONS.splitAmong);
    keys.add(nameKey(name));
  }
  return names;
}

// The sent-transfer line of the settlement section: `- 보냄 · <보내는 사람> → <받는 사람> · <N,NNN>원`.
const SENT_LINE_PATTERN = /^- 보냄 · (.+?) → (.+?) · ([0-9][0-9,]*)원$/;
export function parseSentLine(text) {
  const match = SENT_LINE_PATTERN.exec(text);
  if (!match) return null;
  const amount = Number(match[3].replaceAll(',', ''));
  if (!Number.isSafeInteger(amount) || amount < 1) return null;
  return { from: match[1].trim(), to: match[2].trim(), amount };
}

export function sentLineText({ from, to, amount }) {
  return `- 보냄 · ${from} → ${to} · ${amount.toLocaleString('en-US')}원`;
}

// The settlement section is read for its sent-transfer lines only. Any other line in it is kept as written and ignored.
function parseSettlementSection(lines, section) {
  const sent = [];
  if (!section) return sent;
  for (let index = section.start + 1; index < section.end; index++) {
    const transfer = parseSentLine(lineText(lines[index]));
    if (transfer) sent.push(transfer);
  }
  return sent;
}

function parseLeg(text, lineIndex) {
  const line = text.replace(/^[-] /, '');
  // The review mark is split off first so a line with the mark and no cost does not read the mark as a cost.
  // A line that is only "이동 · 확인 필요" has no mode left after the split, so it keeps its old reading (mode 확인 필요).
  const stripped = line.replace(/ · 확인 필요$/, '');
  const body = /^이동 · .+/.test(stripped) ? stripped : line;
  const match = /^이동 · (.+?)(?: (\d+)분)?(?: · (.+?))?$/.exec(body);
  if (!match) fail(lineIndex, 'The travel line is not in the expected format ("이동 · mode N분").', SAFE_REASONS.travelLine);
  const mode = assertCell(match[1].trim(), lineIndex, 'Travel mode', 40);
  const minutes = match[2] == null ? 0 : Number(match[2]);
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 2879) fail(lineIndex, 'Travel time must be 0–2879 minutes.');
  // A travel line may write a free or not-entered cost without the category (pick_transit does). Stop and option costs may not.
  const costText = /^(?:무료|미입력)$/.test(match[3] ?? '') ? `${match[3]} · 이동` : match[3];
  const cost = costText ? parseCostText(costText, lineIndex, '이동') : null;
  return {
    mode,
    minutes,
    cost,
    check: / · 확인 필요$/.test(line),
    costCategoryExplicit: !!match[3]?.includes(' · '),
  };
}

function parseSegmentList(text, lineIndex) {
  if (!text) return [];
  return text.split(' → ').map(segment => {
    const match = /^(.+?) (\d+)분$/.exec(segment.trim());
    if (!match) fail(lineIndex, 'Segments must be written as "mode N분" joined with →.', SAFE_REASONS.segments);
    return { mode: assertCell(match[1], lineIndex, 'Segment mode', 40), minutes: Number(match[2]) };
  });
}

function parseOptionLines(lines, optionHeaderIndex, endIndex) {
  const result = [];
  let selectedCount = 0;
  let index = optionHeaderIndex + 1;
  while (index < endIndex) {
    const text = lineText(lines[index]);
    const optionMatch = /^    - \[(x| |-)?\] ([a-z][a-z0-9_]{0,23}) · (.+?) · (\d+)분 · (.+)$/.exec(text);
    if (!optionMatch) {
      if (/^  - /.test(text)) break;
      if (/^    - \[/.test(text)) fail(index, 'The transit option line is not in the expected format.');
      index++;
      continue;
    }
    const state = optionMatch[1] || ' ';
    const id = optionMatch[2];
    const mode = assertCell(optionMatch[3], index, 'Transit option mode', 40);
    const minutes = Number(optionMatch[4]);
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 2879) fail(index, 'Transit option time must be 0–2879 minutes.');
    const cost = parseCostText(optionMatch[5], index, '이동');
    const option = {
      id,
      mode,
      minutes,
      cost,
      segments: [],
      pros: [],
      cons: [],
      why: '',
      unavailable: '',
      picked: state === 'x',
      lineIndex: index,
      state,
      attrLines: {},
    };
    if (option.picked) selectedCount++;
    index++;
    while (index < endIndex) {
      const child = lineText(lines[index]);
      if (/^    - \[/.test(child) || /^  - /.test(child) || /^- /.test(child)) break;
      const attr = /^      - ([^:]+):(?:\s+)?(.*)$/.exec(child);
      if (attr) {
        const key = attr[1];
        if (Object.hasOwn(option.attrLines, key)) fail(index, `The "${key}" line of a transit option can only appear once.`, duplicateLineReason(key, 'of a transit option'));
        option.attrLines[key] = index;
        if (key === '구간') option.segments = parseSegmentList(attr[2], index);
        if (key === '좋은 점') option.pros = attr[2] ? attr[2].split(/,\s*/).map(item => assertCell(item, index, 'Pros', 120)) : [];
        if (key === '불편한 점') option.cons = attr[2] ? attr[2].split(/,\s*/).map(item => assertCell(item, index, 'Cons', 120)) : [];
        if (key === '이유') option.why = assertCell(attr[2], index, 'Transit option reason', 200);
        if (key === '못 타는 이유') option.unavailable = assertCell(attr[2], index, 'Unavailable reason', 200);
      }
      index++;
    }
    if (state === '-' && !option.unavailable) fail(option.lineIndex, 'An unavailable option needs an unavailable reason ("못 타는 이유").', SAFE_REASONS.unavailableNeedsReason);
    if (state === 'x' && option.unavailable) fail(option.lineIndex, 'An unavailable option cannot be selected.');
    result.push(option);
  }
  if (result.length && selectedCount !== 1) fail(optionHeaderIndex, 'Transit options must have exactly one selected item.');
  return result;
}

function parsePhoto(value, lineIndex, tripId) {
  const match = /^\.\/([^/\\]+)\/([^/\\]+\.(?:jpg|jpeg|png|webp))(?: — (.*?))?(?: \((\d{1,2}\/\d{1,2})\))?$/.exec(value);
  if (!match || match[1] !== tripId || match[2] === '.' || match[2] === '..' || match[2].includes('..')) {
    fail(lineIndex, 'Photos must be written as ./<tripId>/<file>.jpg, .jpeg, .png or .webp.');
  }
  return { file: match[2], caption: assertCell(match[3] || '', lineIndex, 'Photo caption', 200), date: match[4] || '', lineIndex, source: null };
}

// A photo's own source: the line names the photo file on the same stop, so credit follows that photo, not the whole stop.
function parsePhotoSource(value, lineIndex) {
  const match = /^([^·]+?) · \[([^\]]+)\]\((https:\/\/[^\s()]+)\) — (.+?)(?: \((\d{1,2}\/\d{1,2}) 확인\))?$/.exec(value);
  if (!match || !/\.(?:jpg|jpeg|png|webp)$/.test(match[1].trim())) fail(lineIndex, 'A photo source line must be file, then a link in brackets and parentheses, then a note.', SAFE_REASONS.sourceFormat);
  let site;
  try {
    const parsed = new URL(match[3]);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) fail(lineIndex, 'A photo source link must be a safe HTTPS address.', 'A photo source link must be a safe HTTPS address.');
    site = parsed.hostname;
  } catch (error) {
    if (error instanceof DocumentError) throw error;
    fail(lineIndex, 'The photo source link is not valid.', 'The photo source link is not valid.');
  }
  return {
    file: match[1].trim(),
    title: assertCell(match[2], lineIndex, 'Photo source title', 120),
    site,
    href: match[3],
    summary: assertCell(match[4], lineIndex, 'Photo source note', 200),
    checked: match[5] || '',
    lineIndex,
  };
}

function parseWeb(value, lineIndex) {
  const match = /^\[([^\]]+)\]\((https:\/\/[^\s)]+)\) — (.*?)(?: \((\d{1,2}\/\d{1,2}) 확인\))?$/.exec(value);
  if (!match) fail(lineIndex, 'A web source needs an HTTPS link and a summary.');
  let site;
  try {
    const parsed = new URL(match[2]);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) fail(lineIndex, 'A web source link must be a safe HTTPS address.');
    site = parsed.hostname;
  } catch (error) {
    if (error instanceof DocumentError) throw error;
    fail(lineIndex, 'The web source link is not valid.');
  }
  return {
    title: assertCell(match[1], lineIndex, 'Web title', 120),
    site,
    summary: assertCell(match[3], lineIndex, 'Web summary', 500),
    checked: match[4] || '',
  };
}

function parseStopAttributes(lines, record, tripId, isExtra = false) {
  const stop = {
    key: '',
    name: record.name,
    kind: '',
    start: record.start ?? 0,
    duration: 0,
    lock: record.lock,
    cost: null,
    note: '',
    lat: null,
    lng: null,
    leg: record.leg || null,
    options: [],
    flight: null,
    webs: [],
    photoCount: 0,
    photos: [],
    id: null,
    highlight: false,
    paidBy: null,
    // null when the line is absent: everyone in the traveler list shares the cost.
    splitAmong: null,
  };
  const attrLines = {};
  const photos = [];
  const sources = [];
  const seen = new Set();
  let arrival = null;
  let tzMinutes = 0;
  let tzNote = '';
  let optionHeader = null;
  for (let index = record.contentStart; index < record.contentEnd; index++) {
    const text = lineText(lines[index]);
    const attr = /^  - ([^:]+):(?:\s+)?(.*)$/.exec(text);
    if (!attr) continue;
    const key = attr[1];
    const value = attr[2];
    // 출처 is left out: a stop may have one source line per photo, and each one is checked against its own photo below.
    if (['종류', '머무름', '비용', '낸 사람', '나눌 사람', '위치', '메모', '도착', '시차', '교통편 후보', '식별', '하이라이트'].includes(key)) {
      if (seen.has(key)) fail(index, `The "${key}" line can only appear once.`, duplicateLineReason(key));
      seen.add(key);
      attrLines[key] = index;
    }
    if (key === '종류') {
      assertCell(value, index, 'Kind', KIND_LIMIT);
      stop.kind = value;
    } else if (key === '머무름') {
      const stay = /^(\d+)분$/.exec(value);
      if (!stay || Number(stay[1]) > 1440 || ['집', '항공'].includes(stop.kind)) fail(index, 'Stay must be 0–1440 minutes and applies only to stops other than "집" and "항공".', SAFE_REASONS.stayRange);
      stop.duration = Number(stay[1]);
    } else if (key === '비용') {
      stop.cost = parseCostText(value, index, isExtra ? '숙소' : '쇼핑·기타');
    } else if (key === '낸 사람') {
      stop.paidBy = parsePaidBy(value, index);
    } else if (key === '나눌 사람') {
      stop.splitAmong = parseSplitAmong(value, index);
    } else if (key === '위치') {
      const coord = /^(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)$/.exec(value);
      if (!coord) fail(index, 'Location must be written as "latitude, longitude".');
      const lat = Number(coord[1]);
      const lng = Number(coord[2]);
      if (lat < -90 || lat > 90 || lng < -180 || lng > 180) fail(index, 'Latitude or longitude is out of range.');
      stop.lat = lat;
      stop.lng = lng;
    } else if (key === '메모') {
      stop.note = assertCell(value, index, 'Note', 200);
    } else if (key === '도착') {
      arrival = parseClock(value, index, 'Arrival time');
    } else if (key === '시차') {
      const shift = /^([+-]?\d+)시간(?:\s+(\d+)분)? · (.*)$/.exec(value);
      if (!shift) fail(index, 'Time difference must be written as "±N시간[ M분] · note".', SAFE_REASONS.timeShift);
      tzMinutes = Number(shift[1]) * 60 + Math.sign(Number(shift[1]) || 1) * Number(shift[2] || 0);
      tzNote = assertCell(shift[3], index, 'Time difference note', 160);
    } else if (key === '교통편 후보') {
      optionHeader = index;
    } else if (key === '식별') {
      if (!STOP_ID_PATTERN.test(value)) fail(index, 'The id line must be 6 lowercase letters or digits.', SAFE_REASONS.stopId);
      stop.id = value;
    } else if (key === '하이라이트') {
      if (value !== '예') fail(index, 'The highlight line must be written as "yes".', SAFE_REASONS.highlightLine);
      stop.highlight = true;
    } else if (key === '출처') {
      sources.push(parsePhotoSource(value, index));
    } else if (key === '사진') {
      photos.push(parsePhoto(value, index, tripId));
    } else if (key === '웹') {
      stop.webs.push(parseWeb(value, index));
    }
  }
  if (!stop.kind && !isExtra) fail(record.lineIndex, 'A stop needs a "종류" line.', SAFE_REASONS.needsKind);
  if (stop.kind === '항공') {
    if (arrival == null) fail(record.lineIndex, 'A flight stop needs a "도착" line.', SAFE_REASONS.flightNeedsArrival);
    let elapsed = arrival - stop.start;
    if (elapsed < 0) elapsed += 1440;
    stop.duration = elapsed;
    stop.flight = { arrive: arrival, tzMinutes, tzNote };
  } else if (arrival != null || seen.has('시차')) {
    fail(record.lineIndex, 'The "도착" and "시차" lines can only be used on flight stops.', SAFE_REASONS.flightOnlyLines);
  }
  if (['집', '항공'].includes(stop.kind) && seen.has('머무름')) fail(attrLines['머무름'], 'A "집" or "항공" stop cannot have a "머무름" line.', SAFE_REASONS.noStayOnHomeOrFlight);
  if (optionHeader != null) stop.options = parseOptionLines(lines, optionHeader, record.contentEnd);
  for (const source of sources) {
    const photo = photos.find(item => item.file === source.file);
    if (!photo || photo.source) fail(source.lineIndex, SAFE_REASONS.sourceLine, SAFE_REASONS.sourceLine);
    photo.source = source;
  }
  stop.photoCount = photos.length;
  // Flat fields only: a nested source object would be one level too deep for the runner (see lib/source-link.mjs).
  stop.photos = photos.map(({ file, caption, date, source }) => ({ image: file, caption, date, ...photoSourceFields(source) }));
  return { stop, attrLines, photos, optionHeader };
}

function parseDay(lines, section, date, dayNumber, tripId) {
  const records = [];
  let pendingLeg = null;
  let previousRecord = null;
  let index = section.start + 1;
  while (index < section.end) {
    const text = lineText(lines[index]);
    if (!text.startsWith('- ')) {
      index++;
      continue;
    }
    if (previousRecord && !pendingLeg) previousRecord.contentEnd = index;
    if (text.startsWith('- 이동 ·')) {
      if ((!previousRecord && records.length > 0) || pendingLeg) fail(index, 'Only one travel line can sit between stops.');
      pendingLeg = { lineIndex: index, leg: parseLeg(text, index) };
      index++;
      continue;
    }
    const schedule = /^- (다음날 )?(\d{2}):(\d{2}) (🔒 )?(.+)$/.exec(text);
    if (!schedule) fail(index, 'A stop line must be written as "HH:MM [🔒 ]name".');
    const start = parseClock(`${schedule[1] || ''}${schedule[2]}:${schedule[3]}`, index, 'Stop time');
    const name = assertCell(schedule[5], index, 'Stop name', 120);
    const record = {
      lineIndex: index,
      contentStart: index,
      contentEnd: section.end,
      spanStart: pendingLeg?.lineIndex ?? index,
      scheduleLine: index,
      connector: pendingLeg ? lines.slice(pendingLeg.lineIndex, index) : [],
      legLineIndex: pendingLeg?.lineIndex ?? null,
      legCategoryExplicit: pendingLeg?.leg?.costCategoryExplicit ?? false,
      leg: pendingLeg?.leg ? {
        mode: pendingLeg.leg.mode,
        minutes: pendingLeg.leg.minutes,
        cost: pendingLeg.leg.cost,
        check: pendingLeg.leg.check,
      } : null,
      start,
      lock: !!schedule[4],
      name,
      originalDay: date,
    };
    records.push(record);
    previousRecord = record;
    pendingLeg = null;
    index++;
  }
  if (pendingLeg) fail(pendingLeg.lineIndex, 'A travel line is left after the last stop.');
  let tailStart = section.end;
  while (tailStart > section.start + 1 && !lineText(lines[tailStart - 1]).trim()) tailStart--;
  if (previousRecord) previousRecord.contentEnd = tailStart;
  for (let index = 0; index < records.length; index++) {
    const record = records[index];
    const parsed = parseStopAttributes(lines, record, tripId);
    record.stop = parsed.stop;
    record.attrLines = parsed.attrLines;
    record.photos = parsed.photos;
    record.optionHeader = parsed.optionHeader;
    record.optionDetails = parsed.stop.options;
    record.stop.options = parsed.stop.options.map(({ lineIndex: _lineIndex, state: _state, attrLines: _attrLines, ...option }) => option);
    record.stop.key = `d${dayNumber}-${index + 1}`;
  }
  if (!records.length) {
    const nonBlank = lines.slice(section.start + 1, section.end).findIndex(line => lineText(line).trim());
    if (nonBlank >= 0) fail(section.start + nonBlank + 1, 'A date section needs at least one stop line.');
  }
  const stops = records.map(record => record.stop);
  for (let i = 0; i < stops.length; i++) {
    const stop = stops[i];
    if (stop.options.length) {
      if (!['집', '공항'].includes(stop.kind)) fail(records[i].lineIndex, 'Transit options can only be placed between a home stop and an airport stop.');
      const adjacent = stop.kind === '집' ? stops[i - 1] : stops[i - 1];
      if (!adjacent || (stop.kind === '집' ? adjacent.kind !== '공항' : adjacent.kind !== '집')) {
        fail(records[i].lineIndex, 'Transit options must sit between a home stop and an airport stop.');
      }
      const picked = stop.options.find(option => option.picked);
      if (picked && (!stop.leg || picked.mode !== stop.leg.mode || picked.minutes !== stop.leg.minutes || JSON.stringify(picked.cost) !== JSON.stringify(stop.leg.cost))) {
        fail(records[i].lineIndex, 'The selected transit option must match the travel line right before it.');
      }
    }
  }
  return {
    day: { date, stops },
    section,
    records,
    prefixEnd: records[0]?.spanStart ?? section.end,
    tailStart,
  };
}

function parseCompanions(lines, section) {
  const companions = [];
  if (!section) return companions;
  for (let index = section.start + 1; index < section.end; index++) {
    const text = lineText(lines[index]);
    if (!text.trim()) continue;
    const match = /^- (.+?) · (10대 미만|10대|20대|30대|40대|50대|60대|70대 이상|미정)(?: — (.*))?$/.exec(text);
    if (!match) fail(index, 'A traveler must be written as "- name · age group[ — note]".');
    const name = assertPublicCell(match[1], index, 'Traveler name', 40);
    const note = assertPublicCell(match[3] || '', index, 'Traveler note', 200);
    companions.push({ name, age: match[2], note });
    if (companions.length > 20) fail(index, 'Up to 20 travelers can be listed.');
  }
  return companions;
}

function parseExtras(lines, section, tripId) {
  const extras = [];
  const records = [];
  if (!section) return { extras, records };
  let index = section.start + 1;
  while (index < section.end) {
    const text = lineText(lines[index]);
    if (!text.trim()) { index++; continue; }
    const match = /^- (🔒 )?(.+?) · (.+)$/.exec(text);
    if (!match) fail(index, 'A lodging or booking line must be written as "- [🔒 ]name · description".');
    const name = assertCell(match[2], index, 'Booking name', 120);
    const detail = assertCell(match[3], index, 'Booking description', 200);
    const next = (() => {
      let cursor = index + 1;
      while (cursor < section.end && !lineText(lines[cursor]).startsWith('- ')) cursor++;
      return cursor;
    })();
    const record = {
      lineIndex: index,
      scheduleLine: index,
      contentStart: index,
      contentEnd: next,
      spanStart: index,
      start: 0,
      lock: !!match[1],
      name,
      leg: null,
    };
    const parsed = parseStopAttributes(lines, record, tripId, true);
    const stop = parsed.stop;
    stop.key = `x${extras.length + 1}`;
    stop.kind = stop.kind || '숙소';
    stop.note = stop.note || detail;
    records.push({ ...record, stop, attrLines: parsed.attrLines, photos: parsed.photos, optionHeader: parsed.optionHeader, optionDetails: parsed.stop.options });
    extras.push(stop);
    index = next;
  }
  return { extras, records };
}

function parseListSection(lines, section, checklist) {
  if (!section) return [];
  const values = [];
  for (let index = section.start + 1; index < section.end; index++) {
    const text = lineText(lines[index]);
    if (!text.trim()) continue;
    const match = (checklist ? /^- \[( |x)\] (.+)$/ : /^- (.+)$/).exec(text);
    if (!match) fail(index, 'A plan note or checklist item has an invalid format.');
    const value = assertPublicCell(match[checklist ? 2 : 1], index, 'Plan item', 200);
    values.push(checklist ? { text: value, checked: match[1] === 'x' } : value);
    if (values.length > 30) fail(index, 'Up to 30 plan notes or checklist items are supported.');
  }
  return values;
}

// Checklist: `### group` headings (an empty `###` returns to ungrouped items), `- [ ] item`, and two-space detail lines
// for the owner (담당), the mart flag (마트) and the linked stop (일정). Plain lists read exactly as before.
const CHECKLIST_DETAIL_KEYS = ['담당', '마트', '일정'];
const STOP_ID_KEY = '식별';

function parseChecklistSection(lines, section) {
  if (!section) return [];
  const items = [];
  const groups = new Set();
  let group = '';
  let current = null;
  for (let index = section.start + 1; index < section.end; index++) {
    const text = lineText(lines[index]);
    if (!text.trim()) continue;
    const heading = /^###(?: (.*))?$/.exec(text);
    if (heading) {
      group = (heading[1] || '').trim();
      if (group) {
        if (group.length > 20) fail(index, 'A checklist group name must be 20 characters or fewer.', 'A checklist group name must be 20 characters or fewer.');
        assertPublicCell(group, index, 'Checklist group', 20);
        groups.add(group);
      }
      if (groups.size > CHECKLIST_GROUP_LIMIT) fail(index, `Up to ${CHECKLIST_GROUP_LIMIT} checklist groups are supported.`, `Up to ${CHECKLIST_GROUP_LIMIT} checklist groups are supported.`);
      current = null;
      continue;
    }
    const item = /^- \[( |x)\] (.+)$/.exec(text);
    if (item) {
      current = { text: assertPublicCell(item[2], index, 'Plan item', 200), checked: item[1] === 'x', group, owner: '', mart: false, stopId: '', seen: new Set() };
      items.push(current);
      if (items.length > CHECKLIST_ITEM_LIMIT) fail(index, `Up to ${CHECKLIST_ITEM_LIMIT} checklist items are supported.`, `Up to ${CHECKLIST_ITEM_LIMIT} checklist items are supported.`);
      continue;
    }
    const detail = /^  - ([^:]+): ?(.*)$/.exec(text);
    if (detail && current && CHECKLIST_DETAIL_KEYS.includes(detail[1])) {
      const key = detail[1];
      const attribute = LINE_NAMES[key] ?? key;
      const value = detail[2];
      if (current.seen.has(key)) fail(index, `The "${attribute}" line of a checklist item can only appear once.`, duplicateLineReason(key, 'of a checklist item'));
      current.seen.add(key);
      if (key === '담당') {
        if (!value.trim()) fail(index, 'The owner line needs a name.', SAFE_REASONS.ownerLine);
        current.owner = assertPublicCell(value.trim(), index, 'Owner', 20);
      } else if (key === '마트') {
        if (value !== '예') fail(index, 'The mart line must be written as "yes".', SAFE_REASONS.martLine);
        current.mart = true;
      } else {
        if (!STOP_ID_PATTERN.test(value)) fail(index, 'The linked-stop line must hold a stop id.', SAFE_REASONS.linkLine);
        current.stopId = value;
      }
      continue;
    }
    fail(index, 'A plan note or checklist item has an invalid format.');
  }
  return items.map(({ seen: _seen, ...item }) => item);
}

export function parseDocument(source, tripId) {
  const lines = splitRawLines(source);
  const contents = lines.map(lineText);
  const eol = lineEnding(lines);
  if (contents[0] !== '---') fail(0, 'The first line of the document must be the frontmatter start "---".');
  const closeIndex = contents.indexOf('---', 1);
  if (closeIndex < 0) fail(0, 'The frontmatter end "---" was not found.');
  const fields = new Map();
  const fieldLines = new Map();
  for (let index = 1; index < closeIndex; index++) {
    const text = contents[index];
    const match = /^([A-Za-z_][A-Za-z0-9_]*):(?:[ \t]+)?(.*)$/.exec(text);
    if (!match) fail(index, 'Frontmatter lines must be written as "key: value".');
    if (fields.has(match[1])) fail(index, `The frontmatter key "${match[1]}" is duplicated.`);
    fields.set(match[1], match[2]);
    fieldLines.set(match[1], index);
  }
  if (fields.get('type') !== 'trip') fail(fieldLines.get('type') ?? 0, '"type: trip" is required.');
  if (fields.has('crewx_app') && fields.get('crewx_app') !== 'travel-map') fail(fieldLines.get('crewx_app'), '"crewx_app" must be "travel-map".');
  const title = fields.get('title');
  const place = fields.get('place');
  const dateRangeValue = fields.get('dates');
  const range = /^(\d{4}-\d{2}-\d{2}) ~ (\d{4}-\d{2}-\d{2})$/.exec(dateRangeValue || '');
  if (!title) fail(fieldLines.get('title') ?? 0, '"title" is required.');
  if (!place) fail(fieldLines.get('place') ?? 0, '"place" is required.');
  assertPublicCell(title, fieldLines.get('title'), 'title', 80);
  assertPublicCell(place, fieldLines.get('place'), 'place', 30);
  if (fields.has('from')) assertPublicCell(fields.get('from'), fieldLines.get('from'), 'from', 40);
  for (const key of ['with', 'style', 'stay']) {
    if (fields.has(key)) assertPublicCell(fields.get(key), fieldLines.get(key), key, 40);
  }
  const draft = dateRangeValue === '미정';
  if (!draft && (!range || !dateList(range[1], range[2]).length)) fail(fieldLines.get('dates') ?? 0, '"dates" must be real dates written as "YYYY-MM-DD ~ YYYY-MM-DD".');
  const start = draft ? null : range[1];
  const end = draft ? null : range[2];
  if (!tripId || (!(fields.get('trip_id') === tripId || /^draft-[a-z0-9가-힣-]+$/.test(tripId)) && !new RegExp(`^${start}-[a-z0-9가-힣-]{1,40}(?:-\\d+)?$`, 'i').test(tripId))) {
    fail(fieldLines.get('dates') ?? 0, 'The file name does not match the start date.');
  }
  const budgetRaw = fields.get('budget') ?? '';
  if (budgetRaw && (!/^\d+$/.test(budgetRaw) || !Number.isSafeInteger(Number(budgetRaw)))) fail(fieldLines.get('budget'), '"budget" must be an integer of 0 or more, or empty.');
  const basisText = fields.get('budget_basis') || '전체';
  const flightText = fields.get('budget_flight') || '제외';
  if (!['전체', '1인'].includes(basisText)) fail(fieldLines.get('budget_basis') ?? 0, '"budget_basis" must be "전체" or "1인".', SAFE_REASONS.budgetBasis);
  if (!['포함', '제외'].includes(flightText)) fail(fieldLines.get('budget_flight') ?? 0, '"budget_flight" must be "포함" or "제외".', SAFE_REASONS.budgetFlight);
  const formatRaw = fields.get('crewx_app_format') || '1';
  if (!/^\d+$/.test(formatRaw) || !Number.isSafeInteger(Number(formatRaw))) fail(fieldLines.get('crewx_app_format') ?? 0, '"crewx_app_format" must be an integer.');

  const firstHeadingIndex = contents.findIndex((text, index) => index > closeIndex && /^# /.test(text));
  if (firstHeadingIndex < 0) fail(closeIndex + 1, 'The document body needs a "# title" line.');
  const h1 = contents[firstHeadingIndex].slice(2);
  if (h1 !== title) fail(firstHeadingIndex, 'The first "# title" must match the frontmatter title.');

  const sections = [];
  for (let index = closeIndex + 1; index < contents.length; index++) {
    if (/^## /.test(contents[index])) {
      if (sections.length) sections.at(-1).end = index;
      sections.push({ start: index, end: contents.length, heading: contents[index] });
    }
  }
  const peopleSection = sections.find(section => section.heading === '## 함께 가는 사람');
  const extrasSection = sections.find(section => section.heading === '## 숙소·예약');
  const expectedDates = dateList(start, end);
  const dateSections = [];
  for (const section of sections) {
    if (!/^## \d{1,2}\/\d{1,2} \(/.test(section.heading)) continue;
    const match = /^## (\d{1,2})\/(\d{1,2}) \((.)\)$/.exec(section.heading);
    if (!match) fail(section.start, 'A date section must be written as "## M/D (요일)", for example "## 10/3 (토)".', SAFE_REASONS.dateHeading);
    const candidates = expectedDates.filter(date => {
      const [, month, day] = date.split('-');
      return Number(month) === Number(match[1]) && Number(day) === Number(match[2]);
    });
    const parsedDate = candidates.find(date => weekDay(date) === match[3]);
    if (!parsedDate) fail(section.start, 'A date section must match a real date and weekday within the trip dates.');
    dateSections.push({ ...section, date: parsedDate });
  }
  if (dateSections.length !== expectedDates.length || dateSections.some((section, index) => section.date !== expectedDates[index])) {
    const bad = dateSections.find((section, index) => section.date !== expectedDates[index]);
    fail(bad?.start ?? sections.at(-1)?.end ?? closeIndex + 1, 'Every date in "dates" needs its own date section, in order.');
  }

  const companions = parseCompanions(lines, peopleSection);
  const partyRaw = fields.get('party_size');
  if (partyRaw && (!/^\d+$/.test(partyRaw) || Number(partyRaw) < Math.max(1, companions.length) || Number(partyRaw) > 100)) fail(fieldLines.get('party_size'), 'Party size must be 1–100 and include every named traveler.');
  const notes = parseListSection(lines, sections.find(section => section.heading === '## 계획 메모'), false);
  const checklistItems = parseChecklistSection(lines, sections.find(section => section.heading === '## 준비물 체크리스트'));
  const parsedExtras = parseExtras(lines, extrasSection, tripId);
  const sentTransfers = parseSettlementSection(lines, sections.find(section => section.heading === '## 정산'));
  const dayModels = dateSections.map((section, index) => parseDay(lines, section, section.date, index + 1, tripId));
  // A stop id is a link target, so two stops with one id would make a checklist link ambiguous.
  const stopById = new Map();
  for (const record of [...dayModels.flatMap(model => model.records), ...parsedExtras.records]) {
    const stop = record.stop;
    if (!stop.id) continue;
    if (stopById.has(stop.id)) fail(record.attrLines[STOP_ID_KEY] ?? record.lineIndex, `Stop id ${stop.id} is used twice.`, 'A stop id is used by more than one stop.');
    stopById.set(stop.id, stop);
  }
  const checklist = checklistItems.map(({ text, checked, group, owner, mart, stopId }) => {
    const linked = stopId ? stopById.get(stopId) : null;
    return {
      text,
      checked,
      group: group || null,
      owner: owner || null,
      mart,
      stopKey: linked?.key ?? null,
      stopName: linked?.name ?? null,
      linkLost: Boolean(stopId) && !linked,
    };
  });
  const trip = {
    id: tripId,
    title,
    place,
    from: fields.get('from') || '',
    start,
    end,
    with: fields.get('with') || '',
    style: fields.get('style') || '',
    stay: fields.get('stay') || '',
    format: Number(formatRaw),
    version: null,
    budget: {
      amount: budgetRaw === '' ? null : Number(budgetRaw),
      basis: basisText === '1인' ? 'person' : 'total',
      flight: flightText === '포함',
    },
    companions,
    partySize: partyRaw ? Number(partyRaw) : Math.max(1, companions.length),
    draft, notes, checklist,
    extras: parsedExtras.extras,
    days: dayModels.map(model => model.day),
    // The transfers the person confirmed as sent (the `## 정산` section). They count only while they match a transfer now due.
    sentTransfers,
    focus: null,
  };
  return {
    trip,
    model: {
      lines,
      eol,
      closeIndex,
      fields,
      fieldLines,
      sections,
      peopleSection,
      extrasSection,
      extras: parsedExtras.records,
      days: dayModels,
    },
  };
}

export function linesToText(lines) {
  return lines.join('');
}

export function replaceLine(lines, index, value) {
  lines[index] = replaceRawLine(lines[index], value);
}

export function formatScheduleLine(stop) {
  const lock = stop.lock ? '🔒 ' : '';
  const time = `${Math.floor(stop.start / 60) % 24}`.padStart(2, '0') + `:${String(stop.start % 60).padStart(2, '0')}`;
  const nextDay = stop.start >= 1440 ? '다음날 ' : '';
  return `- ${nextDay}${time} ${lock}${stop.name}`;
}

export function formatLegLine(leg, includeCostCategory = true) {
  if (!leg) return '';
  const time = leg.minutes ? ` ${leg.minutes}분` : '';
  const cost = leg.cost ? ` · ${formatCost(leg.cost, includeCostCategory)}` : '';
  return `- 이동 · ${leg.mode}${time}${cost}${leg.check ? ' · 확인 필요' : ''}`;
}

export function applyLineChanges(lines, changes = {}) {
  const output = [...lines];
  const replacements = changes.replacements || new Map();
  const deletions = new Set(changes.deletions || []);
  const insertions = changes.insertions || new Map();
  const indices = new Set([...replacements.keys(), ...deletions, ...insertions.keys()]);
  for (const index of [...indices].sort((a, b) => b - a)) {
    if (deletions.has(index)) output.splice(index, 1);
    else if (replacements.has(index)) output[index] = replaceRawLine(output[index], replacements.get(index));
    if (insertions.has(index)) {
      const inserted = insertions.get(index).map(text => `${text}${output[index - (deletions.has(index) ? 0 : 0)]?.match(/(?:\r\n|\n|\r)$/)?.[0] || '\n'}`);
      output.splice(index, 0, ...inserted);
    }
  }
  return output;
}

export function setFrontmatterFields(lines, model, values) {
  const replacements = new Map();
  const insertions = new Map();
  const missing = [];
  for (const [key, value] of Object.entries(values)) {
    const lineIndex = model.fieldLines.get(key);
    if (lineIndex != null) replacements.set(lineIndex, `${key}: ${value}`);
    else missing.push(`${key}: ${value}`);
  }
  if (missing.length) insertions.set(model.closeIndex, missing);
  return applyLineChanges(lines, { replacements, insertions });
}

export function sectionBlockLines(lines, record, { includeConnector = true } = {}) {
  return [
    ...(includeConnector ? record.connector : []),
    ...lines.slice(record.contentStart, record.contentEnd),
  ];
}

export function rebuildDay(lines, model, dayIndex, reorderedStops) {
  const dayModel = model.days[dayIndex];
  const recordsByKey = new Map(dayModel.records.map(record => [record.stop.key, record]));
  const before = lines.slice(0, dayModel.section.start + 1);
  const tail = lines.slice(dayModel.tailStart, dayModel.section.end);
  const after = lines.slice(dayModel.section.end);
  const prefix = lines.slice(dayModel.section.start + 1, dayModel.prefixEnd);
  const output = [...before, ...prefix];
  for (let index = 0; index < reorderedStops.length; index++) {
    const stop = reorderedStops[index];
    const record = recordsByKey.get(stop.key);
    let connector = [];
    if (index > 0 || stop.leg) {
      const legText = formatLegLine(stop.leg, record.legCategoryExplicit);
      if (record.legLineIndex != null) {
        connector = record.connector.map((raw, childIndex) => childIndex === 0 ? replaceRawLine(raw, legText) : raw);
      } else if (legText) {
        connector = [`${legText}${dayModel.eol || lineEnding(lines)}`];
      }
    }
    const block = lines.slice(record.contentStart, record.contentEnd).map((raw, childIndex) => {
      if (childIndex === 0) return replaceRawLine(raw, formatScheduleLine(stop));
      return raw;
    });
    output.push(...connector, ...block);
  }
  output.push(...tail, ...after);
  return output;
}

// Checklist section body for a full replacement. A group change writes its heading; an ungrouped item after a
// group writes the empty `###` heading, so the parser returns to ungrouped items without reordering anything.
export function checklistLines(items) {
  const lines = [];
  let lastGroup = '';
  for (const item of items) {
    const group = item.group || '';
    if (group !== lastGroup) {
      if (lines.length) lines.push('');
      lines.push(group ? `### ${group}` : '###');
      lastGroup = group;
    }
    lines.push(`- [${item.checked ? 'x' : ' '}] ${item.text}`);
    if (item.owner) lines.push(`  - 담당: ${item.owner}`);
    if (item.mart) lines.push('  - 마트: 예');
    if (item.stopId) lines.push(`  - 일정: ${item.stopId}`);
  }
  return lines;
}
