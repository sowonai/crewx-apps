import { safeReadReason } from './display-text.mjs';
import { parseDocument, applyLineChanges, setFrontmatterFields, formatLegLine, formatScheduleLine, lineText, linesToText, rebuildDay, checklistLines, CHECKLIST_GROUP_LIMIT, CHECKLIST_ITEM_LIMIT, PAID_BY_CONTROL, PAID_BY_LIMIT, SPLIT_LIMIT, nameKey, parseSentLine, sentLineText } from './document.mjs';
import { doorToDoor, moveStops, summary, partySize, checklistProgress, photoEntries, rosterOf, settlement } from './plan.mjs';
import { isSafeSourceLink, photoSource } from './source-link.mjs';
import { screenTrip } from './screen-state.mjs';
import { base64urlToText, bytesToBase64, randomBytes, randomHex, textByteLength } from './bytes.mjs';
import { normalizeVersion, validPhotoFile, validTripId } from './store.mjs';

const STATE_KEYS = ['trips', 'selectedId', 'trip', 'readOnly', 'errorCode', 'readError'];
import { EngineError, ERROR_CODES, detailFor } from './errors.mjs';
import { CATEGORY_VALUES, LABELS, STORED } from './contract.mjs';
export { EngineError } from './errors.mjs';

// Photo limits for the trip state's focus: each preview is at most MAX_PHOTO_BASE64 characters, at most MAX_FOCUS_PHOTOS
// photos, and MAX_FOCUS_BASE64_TOTAL characters together.
const MAX_PHOTO_BASE64 = 6000;
const MAX_FOCUS_PHOTOS = 3;
const MAX_FOCUS_BASE64_TOTAL = 18000;

export const EMPTY_STATE = Object.freeze({
  trips: [],
  selectedId: null,
  trip: null,
  readOnly: false,
  errorCode: null,
  readError: null,
});

export function normalizeState(state) {
  const result = { ...EMPTY_STATE };
  if (state && typeof state === 'object' && !Array.isArray(state)) {
    for (const key of STATE_KEYS) {
      if (Object.hasOwn(state, key)) result[key] = state[key];
    }
  }
  if (!Array.isArray(result.trips)) result.trips = [];
  if (result.trip !== null && (!result.trip || typeof result.trip !== 'object')) result.trip = null;
  if (typeof result.readOnly !== 'boolean') result.readOnly = false;
  if (result.errorCode !== null && typeof result.errorCode !== 'string') result.errorCode = null;
  if (result.readError !== null && typeof result.readError !== 'object') result.readError = null;
  // A card saved by an older build can carry a raw parser reason; it is re-checked every time state passes through.
  if (result.readError !== null) result.readError = readErrorFor({ line: result.readError.line, displayReason: result.readError.reason });
  return result;
}

function recordFor(parsed, key) {
  for (let dayIndex = 0; dayIndex < parsed.model.days.length; dayIndex++) {
    const record = parsed.model.days[dayIndex].records.find(item => item.stop.key === key);
    if (record) return { record, dayIndex, isExtra: false };
  }
  const extra = parsed.model.extras.find(item => item.stop.key === key);
  if (extra) return { record: extra, dayIndex: -1, isExtra: true };
  return null;
}

function safeText(value, max, required = false) {
  if (typeof value !== 'string' || value.length > max || value.includes('\n') || value.includes('\r') || value.includes('|')) return false;
  if (required && !value.trim()) return false;
  if (/<[a-z!/][^>]*>/i.test(value) || /https?:\/\/|(?:^|[\s(])(?:\/|~\/|\.\.?\/|[A-Za-z]:[\\/])/.test(value)) return false;
  return true;
}

// A companion age from a tool call: the English code from the tool description ('twenties') or the stored Korean label
// ('20대', still accepted for older callers). Returns the stored label, or undefined for anything else.
function storedAgeOf(age) {
  if (typeof age === 'string' && Object.hasOwn(LABELS.age, age)) return STORED.age[age];
  return Object.values(STORED.age).includes(age) ? age : undefined;
}

function timeValue(value) {
  const match = /^(\d{2}):(\d{2})$/.exec(value || '');
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function dateIsValid(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function validateObject(input, allowed, required = []) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new EngineError('VALUE_INVALID');
  if (Object.keys(input).some(key => !allowed.includes(key))) throw new EngineError('VALUE_INVALID');
  if (required.some(key => !Object.hasOwn(input, key))) throw new EngineError('VALUE_INVALID');
}

function validateTripInput(input) {
  if (typeof input.tripId !== 'string' || !validTripId(input.tripId)) throw new EngineError('TRIP_ID_INVALID');
}

// A version from an agent or an older window may be the bare 64 hex digits; both forms name the same file bytes.
function validateVersion(input) {
  if (normalizeVersion(input.expectedVersion) === null) throw new EngineError('VALUE_INVALID');
}

function ensureMutable(parsed) {
  if (parsed.trip.format > 1) throw new EngineError('FORMAT_NEWER');
}

function findLoadFocus(parsed, focusKey) {
  if (!focusKey) return null;
  const found = recordFor(parsed, focusKey);
  return found ? found.record : null;
}

// A small preview of one photo for the focus. Anything the store cannot give back (no photo files, a missing or unreadable
// photo) is null, so the screen shows an empty slot.
async function photoDataUri(store, id, file) {
  if (!store.photo) return null;
  try {
    const { bytes, mime } = await store.photo(id, file, { maxBytes: Math.floor(MAX_PHOTO_BASE64 * 3 / 4) });
    const base64 = bytesToBase64(bytes);
    if (base64.length > MAX_PHOTO_BASE64) return null;
    return `data:${mime};base64,${base64}`;
  } catch {
    return null;
  }
}

async function focusedPhotos(store, id, key, record) {
  const result = [];
  let total = 0;
  for (const [index, item] of record.photos.entries()) {
    let photo = null;
    if (index < MAX_FOCUS_PHOTOS) {
      const value = await photoDataUri(store, id, item.file);
      if (value) {
        const base64Length = value.length - value.indexOf(',') - 1;
        if (base64Length <= MAX_PHOTO_BASE64 && total + base64Length <= MAX_FOCUS_BASE64_TOTAL) {
          photo = value;
          total += base64Length;
        }
      }
    }
    result.push({ photo, caption: item.caption, date: item.date });
  }
  return { key, photos: result };
}

function dateLabel(start, end) {
  return start && end ? `${start} ~ ${end}` : 'Dates not set';
}

// The parser's diagnostic (`error.reason`) can quote stored Korean tokens, so it stays on the error object and only
// its English display explanation is put into state. Anything that is not display-safe becomes the generic message.
function readErrorFor(error) {
  return { line: Number(error?.line) || 1, reason: safeReadReason(error?.displayReason) };
}

function parseForList(item) {
  try {
    const parsed = parseDocument(item.text, item.id);
    return { id: item.id, title: parsed.trip.title, dates: dateLabel(parsed.trip.start, parsed.trip.end), updatedAt: item.updatedAt };
  } catch {
    return { id: item.id, title: item.id, dates: item.id.slice(0, 10), updatedAt: item.updatedAt };
  }
}

// Each explicit load focus gets a new `focusRequest` token, so the screen applies that request once. A write's reload passes
// back the token the screen already has, so a redraw after a write does not ask for the same focus again.
export async function loadState(input = {}, previous = EMPTY_STATE, store, { focusRequest = randomHex(8) } = {}) {
  validateObject(input, ['tripId', 'focus']);
  if (input.tripId !== undefined && (typeof input.tripId !== 'string' || input.tripId.length > 60)) throw new EngineError('TRIP_ID_INVALID');
  if (input.focus !== undefined && (typeof input.focus !== 'string' || input.focus.length > 60)) throw new EngineError('VALUE_INVALID');
  if (input.tripId !== undefined && !validTripId(input.tripId)) throw new EngineError('TRIP_ID_INVALID');

  const files = await store.list();
  const trips = files.map(parseForList).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  const ids = new Set(trips.map(item => item.id));
  const state = normalizeState(previous);
  const selectedId = input.tripId ?? (ids.has(state.selectedId) ? state.selectedId : trips[0]?.id ?? null);
  if (!selectedId) {
    return { trips, selectedId: null, trip: null, readOnly: false, errorCode: null, readError: null };
  }
  if (!ids.has(selectedId)) throw new EngineError('TRIP_NOT_FOUND');

  let file;
  try {
    file = await store.read(selectedId);
  } catch (error) {
    if (error.code === 'TRIP_NOT_FOUND' || error.code === 'TRIP_ID_INVALID' || error.code === 'FILE_NOT_FOUND') throw new EngineError(error.code);
    throw new EngineError('DOCUMENT_UNREADABLE');
  }
  try {
    const parsed = parseDocument(file.text, selectedId);
    parsed.trip.version = file.version;
    parsed.trip.focus = null;
    if (input.focus) {
      const record = findLoadFocus(parsed, input.focus);
      if (record) parsed.trip.focus = { ...(await focusedPhotos(store, selectedId, input.focus, record)), request: focusRequest };
    }
    const trip = screenTrip(parsed.trip, input.focus);
    return {
      trips,
      selectedId,
      trip,
      readOnly: trip.format > 1,
      errorCode: null,
      readError: null,
    };
  } catch (error) {
    if (error?.code !== 'DOCUMENT_UNREADABLE') throw error;
    return {
      trips,
      selectedId,
      trip: null,
      readOnly: false,
      errorCode: 'DOCUMENT_UNREADABLE',
      readError: readErrorFor(error),
    };
  }
}

async function loadAction(input, state, store) {
  const next = await loadState(input, state, store);
  return { state: next };
}

function compactStop(stop, date) {
  if (!stop) return null;
  return { key: stop.key, id: stop.id, date, time: date ? displayTime(stop.start) : null, name: stop.name, kind: stop.kind, note: stop.note, duration: date ? stop.duration : null, lock: stop.lock, cost: stop.cost, paidBy: stop.paidBy ?? null, splitAmong: stop.splitAmong ?? null, leg: stop.leg, lat: stop.lat, lng: stop.lng, highlight: stop.highlight, photos: stop.photos.map((photo, index) => ({ index, image: photo.image, caption: photo.caption, ...photoSource(photo) })), webs: stop.webs.map(({ title, site, summary, checked }) => ({ title, site, summary, checked })), transitOptions: stop.options.map(option => ({ optionId: option.id, mode: option.mode, minutes: option.minutes, costAmount: option.costAmount, costBasis: option.costBasis, picked: option.picked, unavailable: option.unavailable })) };
}

async function readPlan(input, state, store) {
  validateObject(input, ['tripId', 'date', 'offset', 'limit']);
  if (input.date !== undefined && !dateIsValid(input.date)) throw new EngineError('VALUE_INVALID');
  const offset = input.offset ?? 0, limit = input.limit ?? 30;
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 50) throw new EngineError('VALUE_INVALID');
  const next = await loadState(input.tripId === undefined ? {} : { tripId: input.tripId }, state, store);
  if (!next.trip) throw new EngineError(next.errorCode || 'TRIP_NOT_FOUND');
  const trip = next.trip;
  if (input.date && !trip.days.some(day => day.date === input.date)) throw new EngineError('VALUE_INVALID');
  const days = trip.days.filter(day => !input.date || day.date === input.date);
  const entries = [
    ...trip.extras.map(stop => ({ type: 'extra', value: compactStop(stop, null) })),
    ...days.flatMap(day => day.stops.map(stop => ({ type: 'stop', value: compactStop(stop, day.date) }))),
    ...trip.companions.map(value => ({ type: 'companion', value })),
    ...(trip.notes || []).map(value => ({ type: 'note', value })),
    ...(trip.checklist || []).map(value => ({ type: 'checklist', value })),
  ];
  if (offset > entries.length) throw new EngineError('VALUE_INVALID');
  const page = []; let bytes = 0;
  for (const entry of entries.slice(offset, offset + limit)) {
    const size = textByteLength(JSON.stringify(entry));
    if (bytes + size > 14000 && page.length) break;
    if (size > 14000) throw new EngineError('PLAN_TOO_LARGE');
    page.push(entry); bytes += size;
  }
  const stopEntries = page.filter(entry => entry.type === 'stop').map(entry => entry.value);
  const nextOffset = offset + page.length < entries.length ? offset + page.length : null;
  // Payments count the whole trip, so every page of a read gives the same figures.
  const money = summary(trip);
  // The settlement is the whole trip's, on every page, and comes first. Payments follow, unchanged.
  const plan = { settlement: trip.settlement, payments: { paidTotal: money.paidTotal, unpaidTotal: money.unpaidTotal, perPerson: money.perPerson, payers: money.payers },
    tripId: trip.id, version: trip.version, title: trip.title, place: trip.place, from: trip.from,
    dates: { start: trip.start, end: trip.end }, draft: trip.draft || false, partySize: partySize(trip), budget: trip.budget,
    companions: page.filter(entry => entry.type === 'companion').map(entry => entry.value),
    notes: page.filter(entry => entry.type === 'note').map(entry => entry.value),
    checklist: page.filter(entry => entry.type === 'checklist').map(entry => entry.value),
    days: days.map(day => ({ date: day.date, stops: stopEntries.filter(stop => stop.date === day.date) })),
    extras: page.filter(entry => entry.type === 'extra').map(entry => entry.value),
    counts: { stops: days.reduce((n, day) => n + day.stops.length, 0), extras: trip.extras.length, companions: trip.companions.length, notes: (trip.notes || []).length, checklist: (trip.checklist || []).length, checklistDone: checklistProgress(trip).done, located: [...trip.extras, ...days.flatMap(day => day.stops)].filter(stop => stop.lat != null).length, photos: photoEntries({ days, extras: trip.extras }).length },
    pagination: { offset, returned: page.length, total: entries.length, nextOffset, complete: offset === 0 && nextOffset === null, date: input.date ?? null },
    nextRead: nextOffset === null ? null : { tripId: trip.id, ...(input.date ? { date: input.date } : {}), offset: nextOffset, limit },
    instruction: 'Arrays contain this page only. Follow nextRead until null. After any write, read_plan again for the new version and keys. set_budget changes a limit, not expenses.' };
  return { state: next, result: { plan } };
}

// Reads the trip, applies the edit to its text, and writes the result back only if the file still has the version the
// caller read. The store checks that version again when it writes, so a concurrent change is refused, never overwritten.
async function writeAction(input, state, edit, store) {
  validateTripInput(input);
  validateVersion(input);
  const expectedVersion = normalizeVersion(input.expectedVersion);
  let file;
  try {
    file = await store.read(input.tripId);
  } catch (error) {
    throw new EngineError(error.code || 'DOCUMENT_UNREADABLE');
  }
  if (file.version !== expectedVersion) throw new EngineError('DOCUMENT_CHANGED');
  let parsed;
  try {
    parsed = parseDocument(file.text, input.tripId);
  } catch {
    throw new EngineError('DOCUMENT_UNREADABLE');
  }
  ensureMutable(parsed);
  const nextText = await edit(parsed, file.text);
  // Validate the complete replacement before committing any bytes.
  parseDocument(nextText, input.tripId);
  if (nextText !== file.text) {
    try {
      await store.write(input.tripId, nextText, file.version);
    } catch (error) {
      throw new EngineError(error.code || 'DOCUMENT_UNREADABLE');
    }
  }
  const focused = state?.trip?.id === input.tripId ? state.trip.focus : null;
  const next = await loadState({ tripId: input.tripId, ...(focused?.key ? { focus: focused.key } : {}) }, state, store, { focusRequest: focused?.request });
  return { state: next };
}

function addReplacement(changes, index, value) {
  changes.replacements.set(index, value);
}

function addDeletion(changes, index) {
  if (index != null) changes.deletions.add(index);
}

function addInsertion(changes, index, value) {
  if (!changes.insertions.has(index)) changes.insertions.set(index, []);
  changes.insertions.get(index).push(value);
}

function newLineChanges() {
  return { replacements: new Map(), deletions: new Set(), insertions: new Map() };
}

function setAttribute(lines, record, key, value, changes) {
  const current = record.attrLines[key];
  if (value == null) {
    if (current != null) addDeletion(changes, current);
    return;
  }
  const line = `  - ${key}: ${value}`;
  if (current != null) addReplacement(changes, current, line);
  else addInsertion(changes, record.contentEnd, line);
}

function scheduleWith(stop, record, changes) {
  addReplacement(changes, record.scheduleLine, formatScheduleLine(stop));
}

function renderCostAttribute(input, current) {
  if (input.costState === 'none') return null;
  const category = input.costCategory ?? current?.category ?? '쇼핑·기타';
  if (input.costState === 'missing') return `미입력 · ${category}`;
  if (input.costState === 'free') return `무료 · ${category}`;
  if (input.costState === 'amount') {
    if (!Number.isInteger(input.costAmount) || input.costAmount < 0 || input.costAmount > 100000000) throw new EngineError('VALUE_INVALID');
    if (input.costAmount === 0) return `무료 · ${category}`;
    const basis = input.costBasis ?? (current?.basis === 'person' ? '1인' : '전체');
    return `${basis} ${input.costAmount.toLocaleString('en-US')}원 · ${category}`;
  }
  throw new EngineError('VALUE_INVALID');
}

// The 낸 사람 line stands where it is and is replaced there. A new one goes right after the cost line, or after the stop's
// last line when the cost line is written in the same call (its insertion comes first, so the order holds).
function setPaidBy(record, name, changes) {
  const current = record.attrLines['낸 사람'];
  if (name == null) {
    if (current != null) addDeletion(changes, current);
    return;
  }
  const line = `  - 낸 사람: ${name}`;
  if (current != null) addReplacement(changes, current, line);
  else if (record.attrLines['비용'] != null) addInsertion(changes, record.attrLines['비용'] + 1, line);
  else addInsertion(changes, record.contentEnd, line);
}

// A payer's name from a tool call: trimmed, then the document's text rules for the line (lib/document.mjs). Empty after trimming
// is allowed and means "clear it".
function paidByText(value) {
  if (typeof value !== 'string') throw new EngineError('VALUE_INVALID');
  const name = value.trim();
  if (name && (!safeText(name, PAID_BY_LIMIT, true) || PAID_BY_CONTROL.test(name))) throw new EngineError('VALUE_INVALID');
  return name;
}

// The 나눌 사람 line goes right after the payer's line, or after the cost line when there is no payer line. The payer's line
// is written first in the same call, so both new lines land at the same place in the order they were added.
function setSplitAmong(record, names, changes) {
  const current = record.attrLines['나눌 사람'];
  if (names == null) {
    if (current != null) addDeletion(changes, current);
    return;
  }
  const line = `  - 나눌 사람: ${names.join(', ')}`;
  if (current != null) addReplacement(changes, current, line);
  else if (record.attrLines['낸 사람'] != null) addInsertion(changes, record.attrLines['낸 사람'] + 1, line);
  else if (record.attrLines['비용'] != null) addInsertion(changes, record.attrLines['비용'] + 1, line);
  else addInsertion(changes, record.contentEnd, line);
}

// The people who share a cost, from a tool call. Each name must be a traveler (spaces ignored), written as the traveler list
// spells it. A name that is not a traveler is refused, so a typo cannot quietly leave someone out of the split.
function splitAmongValue(value, roster) {
  if (!Array.isArray(value) || value.length > SPLIT_LIMIT) throw new EngineError('VALUE_INVALID');
  const chosen = new Set();
  for (const item of value) {
    if (typeof item !== 'string') throw new EngineError('VALUE_INVALID');
    const name = item.trim();
    if (!name || name.length > PAID_BY_LIMIT || PAID_BY_CONTROL.test(name) || name.includes(',')) throw new EngineError('VALUE_INVALID');
    const traveler = roster.find(person => nameKey(person) === nameKey(name));
    if (!traveler || chosen.has(traveler)) throw new EngineError('VALUE_INVALID');
    chosen.add(traveler);
  }
  // The traveler list order, so the same people always write the same line.
  return roster.filter(person => chosen.has(person));
}

// A category from a tool call: its English key (food, other…, as the description lists them) or the stored token (식비…).
function categoryOf(value) {
  if (typeof value !== 'string') return undefined;
  if (Object.hasOwn(STORED.category, value)) return STORED.category[value];
  return CATEGORY_VALUES.includes(value) ? value : undefined;
}

// Traveler names written in one string, separated by commas (the same separator as the file line). Empty means nobody.
function splitNames(text) {
  if (typeof text !== 'string') throw new EngineError('VALUE_INVALID');
  return text.trim() === '' ? [] : text.split(',');
}

// Adds lines before the line at `index`. A file whose last line has no line break gets one first, so the new lines start on their own line.
function insertLines(parsed, changes, index, values) {
  const lines = parsed.model.lines;
  const last = lines.at(-1);
  if (index >= lines.length && last !== undefined && !/(?:\r\n|\n|\r)$/.test(last)) addReplacement(changes, lines.length - 1, lineText(last) + parsed.model.eol);
  for (const value of values) addInsertion(changes, index, value);
}

function validCoordinates(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

// Six decimals at most, without trailing zeros: 37.4602 stays 37.4602.
function formatCoordinate(value) {
  return String(Number(value.toFixed(6)));
}

function formatCoordinates(lat, lng) {
  return `${formatCoordinate(lat)}, ${formatCoordinate(lng)}`;
}

// The new name of a stop or booking: trimmed, then the same text rules as a name in the document. A booking name cannot
// hold " · " (the mark before its description), and no name may start with 🔒 (the mark that locks a stop).
function newNameText(value, isBooking) {
  if (typeof value !== 'string') throw new EngineError('VALUE_INVALID');
  const name = value.trim();
  if (!safeText(name, 120, true) || name.startsWith('🔒') || (isBooking && name.includes(' · '))) throw new EngineError('VALUE_INVALID');
  return name;
}

// A travel mode from a tool call. It sits between "이동 · " and the minutes or cost, so it cannot hold those marks, an arrow,
// digits followed by 분, or the review mark.
function legModeText(value) {
  if (typeof value !== 'string') throw new EngineError('VALUE_INVALID');
  const mode = value.trim();
  if (!safeText(mode, 12, true) || /[·→]/.test(mode) || /\d+분|확인 필요/.test(mode)) throw new EngineError('VALUE_INVALID');
  return mode;
}

function legMinutesValue(value) {
  if (!Number.isInteger(value) || value < 0 || value > 1440) throw new EngineError('VALUE_INVALID');
  return value;
}

// A booking line is "- [🔒 ]name · description". The lock mark and the name are rebuilt; the description stays as written.
function bookingLine(raw, { lock, name }) {
  const match = /^- (?:🔒 )?(.+?) · (.+)$/.exec(lineText(raw));
  return `- ${lock ? '🔒 ' : ''}${name} · ${match[2]}`;
}

// The travel line that leads into a stop. A line that exists keeps its cost and category, only the fields sent change, and the
// review mark goes, because a person wrote the value. A stop with no line gets one only when both fields are sent, and the first
// stop of a day gets none: nothing comes before it. Bookings and stops with transit options have no line to write.
function writeLeg(parsed, found, input, changes) {
  const { record, isExtra } = found;
  if (isExtra || record.optionDetails?.length) throw new EngineError('VALUE_INVALID');
  const mode = input.legMode === undefined ? undefined : legModeText(input.legMode);
  const minutes = input.legMinutes === undefined ? undefined : legMinutesValue(input.legMinutes);
  if (record.legLineIndex != null) {
    const leg = { ...record.leg, check: false };
    if (mode !== undefined) leg.mode = mode;
    if (minutes !== undefined) leg.minutes = minutes;
    addReplacement(changes, record.legLineIndex, formatLegLine(leg, record.legCategoryExplicit));
    return;
  }
  if (mode === undefined || minutes === undefined) throw new EngineError('VALUE_INVALID');
  if (parsed.model.days[found.dayIndex].records[0] === record) throw new EngineError('VALUE_INVALID');
  addInsertion(changes, record.scheduleLine, formatLegLine({ mode, minutes, cost: null, check: false }));
}

function editStop(parsed, input) {
  validateObject(input, [
    'tripId', 'expectedVersion', 'key', 'startMinute', 'lock', 'duration',
    'costState', 'costAmount', 'costBasis', 'costCategory', 'paidBy', 'note', 'stopName', 'date', 'lat', 'lng', 'clearLocation',
    'newName', 'legMode', 'legMinutes', 'splitAmong',
  ], ['tripId', 'expectedVersion']);
  if ((input.key !== undefined) === (input.stopName !== undefined)) throw new EngineError('VALUE_INVALID');
  if (input.key !== undefined && (typeof input.key !== 'string' || !input.key || input.key.length > 60)) throw new EngineError('STOP_UNKNOWN');
  if (input.stopName !== undefined && !safeText(input.stopName, 120, true)) throw new EngineError('VALUE_INVALID');
  if (input.date !== undefined && (!dateIsValid(input.date) || input.key !== undefined)) throw new EngineError('VALUE_INVALID');
  if (input.startMinute !== undefined && (!Number.isInteger(input.startMinute) || input.startMinute < 0 || input.startMinute > 2879)) throw new EngineError('VALUE_INVALID');
  if (input.lock !== undefined && typeof input.lock !== 'boolean') throw new EngineError('VALUE_INVALID');
  if (input.duration !== undefined && (!Number.isInteger(input.duration) || input.duration < 0 || input.duration > 1440)) throw new EngineError('VALUE_INVALID');
  if (input.note !== undefined && !safeText(input.note, 200)) throw new EngineError('VALUE_INVALID');
  if (input.costBasis !== undefined && !['전체', '1인'].includes(input.costBasis)) throw new EngineError('VALUE_INVALID');
  if (input.costCategory !== undefined && !['숙소', '식비', '이동', '체험·입장', '쇼핑·기타', '항공'].includes(input.costCategory)) throw new EngineError('VALUE_INVALID');
  if (input.costState !== undefined && !['amount', 'free', 'missing', 'none'].includes(input.costState)) throw new EngineError('VALUE_INVALID');
  if (input.costState === undefined && ['costAmount', 'costBasis', 'costCategory'].some(key => input[key] !== undefined)) throw new EngineError('VALUE_INVALID');
  if (input.costState !== 'amount' && (input.costAmount !== undefined || input.costBasis !== undefined)) throw new EngineError('VALUE_INVALID');
  if (input.costState === 'amount' && input.costAmount === undefined) throw new EngineError('VALUE_INVALID');
  if ((input.lat !== undefined) !== (input.lng !== undefined) || (input.lat !== undefined && !validCoordinates(input.lat, input.lng))) throw new EngineError('VALUE_INVALID');
  if (input.clearLocation !== undefined && typeof input.clearLocation !== 'boolean') throw new EngineError('VALUE_INVALID');
  if (input.clearLocation === true && input.lat !== undefined) throw new EngineError('VALUE_INVALID');
  const paidBy = input.paidBy === undefined ? undefined : paidByText(input.paidBy);
  const roster = rosterOf(parsed.trip);
  const split = input.splitAmong === undefined ? undefined : splitAmongValue(input.splitAmong, roster);
  let found;
  if (input.key !== undefined) found = recordFor(parsed, input.key);
  else {
    const candidates = [...parsed.model.days.flatMap(day => day.records.filter(record => record.stop.name === input.stopName && (!input.date || day.day.date === input.date))), ...(!input.date ? parsed.model.extras.filter(record => record.stop.name === input.stopName) : [])];
    if (candidates.length > 1) throw new EngineError('STOP_AMBIGUOUS');
    if (candidates.length) found = recordFor(parsed, candidates[0].stop.key);
  }
  if (!found) throw new EngineError('STOP_UNKNOWN');
  const { record, isExtra } = found;
  if (isExtra && (input.startMinute !== undefined || input.duration !== undefined)) throw new EngineError('VALUE_INVALID');
  if (input.duration !== undefined && ['집', '항공'].includes(record.stop.kind)) throw new EngineError('VALUE_INVALID');
  // A new name changes only this stop's own line. Its links (checklist, photos, cost, travel line) follow the stop, not the name.
  const renamed = input.newName === undefined ? undefined : newNameText(input.newName, isExtra);
  const renames = renamed !== undefined && renamed !== record.stop.name;
  const changes = newLineChanges();
  const nextStop = { ...record.stop, ...(renames ? { name: renamed } : {}) };
  if (input.startMinute !== undefined) nextStop.start = input.startMinute;
  if (input.lock !== undefined) nextStop.lock = input.lock;
  if (!isExtra && (input.startMinute !== undefined || input.lock !== undefined || renames)) scheduleWith(nextStop, record, changes);
  if (isExtra && (input.lock !== undefined || renames)) addReplacement(changes, record.scheduleLine, bookingLine(parsed.model.lines[record.scheduleLine], { lock: nextStop.lock, name: nextStop.name }));
  if (input.duration !== undefined) {
    nextStop.duration = input.duration;
    setAttribute(parsed.model.lines, record, '머무름', `${input.duration}분`, changes);
  }
  if (input.note !== undefined) {
    nextStop.note = input.note;
    setAttribute(parsed.model.lines, record, '메모', input.note || null, changes);
  }
  if (input.costState !== undefined) {
    const costText = renderCostAttribute(input, record.stop.cost);
    setAttribute(parsed.model.lines, record, '비용', costText, changes);
  }
  // Only a cost above zero can have a payer. A cost that stops being one (none, not entered, free, 0 won) drops its payer too.
  const costAboveZero = (input.costState === undefined ? record.stop.cost?.amount : input.costState === 'amount' ? input.costAmount : 0) > 0;
  if (paidBy) {
    if (!costAboveZero) throw new EngineError('VALUE_INVALID');
    setPaidBy(record, paidBy, changes);
  } else if (paidBy === '' || (paidBy === undefined && input.costState !== undefined && !costAboveZero)) {
    setPaidBy(record, null, changes);
  }
  // Sharing needs a cost above zero. The line stays only for a partial list; the whole traveler list and an empty list both drop it.
  if (split?.length && !costAboveZero) throw new EngineError('VALUE_INVALID');
  if (split !== undefined) setSplitAmong(record, split.length && split.length < roster.length ? split : null, changes);
  else if (input.costState !== undefined && !costAboveZero) setSplitAmong(record, null, changes);
  if (input.lat !== undefined) setAttribute(parsed.model.lines, record, '위치', formatCoordinates(input.lat, input.lng), changes);
  if (input.clearLocation === true) setAttribute(parsed.model.lines, record, '위치', null, changes);
  if (input.legMode !== undefined || input.legMinutes !== undefined) writeLeg(parsed, found, input, changes);
  return applyLineChanges(parsed.model.lines, changes);
}

function moveStop(parsed, input) {
  validateObject(input, ['tripId', 'expectedVersion', 'key', 'toIndex'], ['tripId', 'expectedVersion', 'key', 'toIndex']);
  if (typeof input.key !== 'string' || !Number.isInteger(input.toIndex) || input.toIndex < 0 || input.toIndex > 30) throw new EngineError('VALUE_INVALID');
  const found = recordFor(parsed, input.key);
  if (!found) throw new EngineError('STOP_UNKNOWN');
  if (found.isExtra) throw new EngineError('VALUE_INVALID');
  const dayModel = parsed.model.days[found.dayIndex];
  const fromIndex = dayModel.day.stops.findIndex(stop => stop.key === input.key);
  const moved = moveStops(dayModel.day.stops, fromIndex, input.toIndex);
  if (moved.error) throw new EngineError(moved.error);
  if (moved.stops.map(stop => stop.key).join('|') === dayModel.day.stops.map(stop => stop.key).join('|')) return parsed.model.lines;
  return rebuildDay(parsed.model.lines, parsed.model, found.dayIndex, moved.stops);
}

function markLeg(raw) {
  const value = raw.replace(/ · 확인 필요$/, '');
  return `${value} · 확인 필요`;
}

// The review line for a stop whose travel line is missing. remove_stop and add_stops write the same line.
const UNKNOWN_LEG_LINE = '- 이동 · 이동 0분 · 확인 필요';

function removeStop(parsed, input) {
  validateObject(input, ['tripId', 'expectedVersion', 'key'], ['tripId', 'expectedVersion', 'key']);
  if (typeof input.key !== 'string') throw new EngineError('STOP_UNKNOWN');
  const found = recordFor(parsed, input.key);
  if (!found) throw new EngineError('STOP_UNKNOWN');
  if (found.isExtra) throw new EngineError('VALUE_INVALID');
  const day = parsed.model.days[found.dayIndex];
  const index = day.records.findIndex(record => record.stop.key === input.key);
  const record = day.records[index];
  const nextRecord = day.records[index + 1];
  const changes = newLineChanges();
  for (let line = record.spanStart; line < record.contentEnd; line++) addDeletion(changes, line);
  if (nextRecord) {
    if (nextRecord.legLineIndex != null) {
      addReplacement(changes, nextRecord.legLineIndex, markLeg(lineText(parsed.model.lines[nextRecord.legLineIndex])));
    } else {
      addInsertion(changes, nextRecord.scheduleLine, UNKNOWN_LEG_LINE);
    }
  }
  return applyLineChanges(parsed.model.lines, changes);
}

function updateOptionLine(raw, status) {
  return lineText(raw).replace(/^    - \[(?:x| |-)\]/, `    - [${status}]`);
}

function pickTransit(parsed, input) {
  validateObject(input, ['tripId', 'expectedVersion', 'key', 'optionId'], ['tripId', 'expectedVersion', 'key', 'optionId']);
  if (typeof input.key !== 'string' || typeof input.optionId !== 'string' || !/^[a-z][a-z0-9_]{0,23}$/.test(input.optionId)) throw new EngineError('OPTION_UNKNOWN');
  const found = recordFor(parsed, input.key);
  if (!found) throw new EngineError('STOP_UNKNOWN');
  const { record, dayIndex, isExtra } = found;
  if (isExtra) throw new EngineError('OPTION_UNKNOWN');
  const target = record.stop;
  const detail = record.optionDetails?.find(option => option.id === input.optionId);
  if (!detail) throw new EngineError('OPTION_UNKNOWN');
  if (detail.state === '-') throw new EngineError('OPTION_UNAVAILABLE');
  const day = parsed.model.days[dayIndex].day.stops;
  const targetIndex = day.findIndex(stop => stop.key === input.key);
  if (targetIndex <= 0) throw new EngineError('OPTION_UNKNOWN');
  const previous = day[targetIndex - 1];
  const isHomeArrival = target.kind === '집';
  if (isHomeArrival && previous.kind !== '공항') throw new EngineError('OPTION_UNKNOWN');
  if (!isHomeArrival && (target.kind !== '공항' || previous.kind !== '집')) throw new EngineError('OPTION_UNKNOWN');

  const desiredHomeTime = isHomeArrival
    ? previous.start + previous.duration + detail.minutes
    : target.start - detail.minutes;
  const home = isHomeArrival ? target : previous;
  if (home.lock && desiredHomeTime !== home.start) throw new EngineError('LOCK_CONFLICT');
  if (!Number.isInteger(desiredHomeTime) || desiredHomeTime < 0 || desiredHomeTime > 2879) throw new EngineError('VALUE_INVALID');

  const changes = newLineChanges();
  for (const option of record.optionDetails) {
    const status = option.state === '-' ? '-' : option.id === detail.id ? 'x' : ' ';
    addReplacement(changes, option.lineIndex, updateOptionLine(parsed.model.lines[option.lineIndex], status));
  }
  const leg = { mode: detail.mode, minutes: detail.minutes, cost: detail.cost, check: false };
  if (record.legLineIndex == null) throw new EngineError('VALUE_INVALID');
  addReplacement(changes, record.legLineIndex, formatLegLine(leg, record.legCategoryExplicit));
  if (desiredHomeTime !== home.start) {
    const homeFound = recordFor(parsed, home.key);
    addReplacement(changes, homeFound.record.scheduleLine, formatScheduleLine({ ...home, start: desiredHomeTime }));
  }
  return applyLineChanges(parsed.model.lines, changes);
}

function setBudget(parsed, input) {
  validateObject(input, ['tripId', 'expectedVersion', 'amount', 'basis', 'flight'], ['tripId', 'expectedVersion', 'basis', 'flight']);
  if (input.amount !== undefined && (!Number.isInteger(input.amount) || input.amount < 0 || input.amount > 100000000)) throw new EngineError('VALUE_INVALID');
  if (!['전체', '1인'].includes(input.basis) || !['포함', '제외'].includes(input.flight)) throw new EngineError('VALUE_INVALID');
  const lines = setFrontmatterFields(parsed.model.lines, parsed.model, {
    budget: input.amount === undefined ? '' : String(input.amount),
    budget_basis: input.basis,
    budget_flight: input.flight,
  });
  return lines;
}

function validateDates(start, end) {
  if (start === undefined && end === undefined) return [];
  if (!dateIsValid(start) || !dateIsValid(end) || start > end) throw new EngineError('VALUE_INVALID');
  const count = Math.round((new Date(`${end}T00:00:00Z`) - new Date(`${start}T00:00:00Z`)) / 86400000) + 1;
  if (count < 1 || count > 31) throw new EngineError('VALUE_INVALID');
  return dateDays(start, count);
}

function replaceSection(parsed, heading, content) {
  const section = parsed.model.sections.find(item => item.heading === heading);
  const lines = [...parsed.model.lines];
  const block = [heading, '', ...content, ''].map(line => line + parsed.model.eol);
  if (section) lines.splice(section.start, section.end - section.start, ...block);
  else lines.push(parsed.model.eol, ...block);
  return linesToText(lines);
}

function updateTrip(parsed, input) {
  const fields = ['title', 'place', 'from', 'with', 'style', 'stay', 'partySize', 'companions', 'notes', 'start', 'end'];
  validateObject(input, ['tripId', 'expectedVersion', ...fields], ['tripId', 'expectedVersion']);
  const merged = { title: parsed.trip.title, place: parsed.trip.place, from: parsed.trip.from, with: parsed.trip.with, style: parsed.trip.style, stay: parsed.trip.stay, companions: parsed.trip.companions, partySize: parsed.trip.partySize, budgetBasis: '전체', budgetFlight: '제외', ...(parsed.trip.draft ? {} : { start: parsed.trip.start, end: parsed.trip.end }), ...Object.fromEntries(fields.filter(key => input[key] !== undefined && key !== 'notes').map(key => [key, input[key]])) };
  // Dates are a pair when supplied; never fill in a missing date by guessing.
  if ((input.start === undefined) !== (input.end === undefined)) throw new EngineError('VALUE_INVALID');
  if (input.companions !== undefined && input.partySize === undefined && !parsed.model.fields.has('party_size')) merged.partySize = Math.max(1, input.companions.length);
  createTripInput(merged);
  if (input.notes !== undefined && (!Array.isArray(input.notes) || input.notes.length > 30 || input.notes.some(note => !safeText(note, 200, true)))) throw new EngineError('VALUE_INVALID');
  let text = linesToText(parsed.model.lines);
  let current = parsed;
  if (input.start !== undefined) {
    const dates = validateDates(input.start, input.end);
    const dropped = parsed.model.days.filter(day => !dates.includes(day.day.date));
    if (dropped.some(day => day.records.length || parsed.model.lines.slice(day.section.start + 1, day.section.end).some(line => lineText(line).trim()))) throw new EngineError('DATES_HAVE_STOPS');
    const oldByDate = new Map(parsed.model.days.map(day => [day.day.date, parsed.model.lines.slice(day.section.start, day.section.end)]));
    const changes = newLineChanges();
    for (const day of parsed.model.days) for (let i = day.section.start; i < day.section.end; i++) changes.deletions.add(i);
    const at = parsed.model.days[0]?.section.start ?? parsed.model.lines.length;
    changes.insertions.set(at, dates.flatMap(date => oldByDate.has(date) ? oldByDate.get(date).map(lineText) : [headingFor(date), '']));
    let lines = applyLineChanges(parsed.model.lines, changes);
    // Frontmatter indexes are unchanged because date sections follow it.
    lines = setFrontmatterFields(lines, parsed.model, { dates: `${input.start} ~ ${input.end}`, trip_id: input.tripId });
    text = linesToText(lines); current = parseDocument(text, input.tripId);
  }
  const front = {};
  for (const key of ['title', 'place', 'from', 'with', 'style', 'stay']) if (input[key] !== undefined) front[key] = input[key];
  if (input.partySize !== undefined || input.companions !== undefined) front.party_size = String(Math.max(merged.partySize, parsed.trip.companions.length));
  if (input.title !== undefined) {
    const changes = newLineChanges();
    const h1 = current.model.lines.findIndex(line => lineText(line) === `# ${current.trip.title}`);
    changes.replacements.set(h1, `# ${input.title}`);
    current.model.lines = applyLineChanges(current.model.lines, changes);
  }
  text = linesToText(setFrontmatterFields(current.model.lines, current.model, front));
  current = parseDocument(text, input.tripId);
  if (input.companions !== undefined) {
    if (input.companions.some(person => person.age !== undefined && storedAgeOf(person.age) === undefined)) throw new EngineError('VALUE_INVALID');
    text = replaceSection(current, '## 함께 가는 사람', input.companions.map(person => `- ${person.name} · ${storedAgeOf(person.age) ?? STORED.age.unknown}${person.note ? ` — ${person.note}` : ''}`));
    current = parseDocument(text, input.tripId);
  }
  if (input.notes !== undefined) text = replaceSection(current, '## 계획 메모', input.notes.map(note => `- ${note}`));
  if (input.partySize !== undefined || input.companions !== undefined) {
    current = parseDocument(text, input.tripId);
    text = linesToText(setFrontmatterFields(current.model.lines, current.model, { party_size: String(merged.partySize) }));
  }
  return text;
}

// Each new stop goes before the first stop of its day that starts later, so a stop at the same time goes after it. A stop
// that starts after every stop of the day goes at the end, as before, in the order given. Stops that land between two stops
// are put in time order. Existing stops, travel lines and source blocks stay byte-for-byte, except the travel line of the
// stop that now follows new stops: it no longer comes from the stop before it, so it gets the review mark.
function addStops(parsed, input) {
  validateObject(input, ['tripId', 'expectedVersion', 'stops'], ['tripId', 'expectedVersion', 'stops']);
  if (parsed.trip.draft) throw new EngineError('TRIP_UNDATED');
  if (!Array.isArray(input.stops) || input.stops.length < 1 || input.stops.length > 30) throw new EngineError('VALUE_INVALID');
  const places = new Map();
  for (const stop of input.stops) {
    validateObject(stop, ['date', 'time', 'name', 'duration', 'kind', 'note', 'lock', 'lat', 'lng', 'legMode', 'legMinutes'], ['date', 'time', 'name']);
    const day = parsed.model.days.find(item => item.day.date === stop.date);
    const kind = stop.kind ?? '기타';
    if (!day || timeValue(stop.time) === null || !safeText(stop.name, 120, true) || !safeText(kind, 12, true) || kind === '항공') throw new EngineError('VALUE_INVALID');
    if (stop.duration !== undefined && (!Number.isInteger(stop.duration) || stop.duration < 0 || stop.duration > 1440 || kind === '집')) throw new EngineError('VALUE_INVALID');
    if (stop.note !== undefined && !safeText(stop.note, 200)) throw new EngineError('VALUE_INVALID');
    if (stop.lock !== undefined && typeof stop.lock !== 'boolean') throw new EngineError('VALUE_INVALID');
    if ((stop.lat !== undefined) !== (stop.lng !== undefined) || (stop.lat !== undefined && !validCoordinates(stop.lat, stop.lng))) throw new EngineError('VALUE_INVALID');
    if ((stop.legMode === undefined) !== (stop.legMinutes === undefined)) throw new EngineError('VALUE_INVALID');
    const start = timeValue(stop.time);
    // -1 means the end of the day. Records are the day's stops in file order.
    const gap = day.records.findIndex(record => record.stop.start > start);
    if (!places.has(day)) places.set(day, new Map());
    const gaps = places.get(day);
    if (!gaps.has(gap)) gaps.set(gap, []);
    gaps.get(gap).push({
      ...stop,
      kind,
      start,
      legMode: stop.legMode === undefined ? undefined : legModeText(stop.legMode),
      legMinutes: stop.legMinutes === undefined ? undefined : legMinutesValue(stop.legMinutes),
    });
  }
  const changes = newLineChanges();
  for (const [day, gaps] of places) {
    const count = [...gaps.values()].reduce((total, stops) => total + stops.length, 0);
    if (day.records.length + count > 30) throw new EngineError('VALUE_INVALID');
    for (const gap of [...gaps.keys()].sort((a, b) => a - b)) {
      const target = gap < 0 ? null : day.records[gap];
      const stops = target ? gaps.get(gap).sort((a, b) => a.start - b.start) : gaps.get(gap);
      // A travel line can only lead into a stop that has something before it: a stop of the day, or a new stop placed earlier.
      const hasBefore = gap > 0 || (gap < 0 && day.records.length > 0);
      if (!hasBefore && stops[0].legMode !== undefined) throw new EngineError('VALUE_INVALID');
      const at = target ? target.spanStart : day.tailStart;
      for (const stop of stops) {
        const lines = [
          ...(stop.legMode !== undefined ? [formatLegLine({ mode: stop.legMode, minutes: stop.legMinutes, cost: null, check: false })] : []),
          formatScheduleLine(stop),
          `  - 종류: ${stop.kind}`,
          ...(stop.kind !== '집' ? [`  - 머무름: ${stop.duration ?? 0}분`] : []),
          ...(stop.lat !== undefined ? [`  - 위치: ${formatCoordinates(stop.lat, stop.lng)}`] : []),
          ...(stop.note ? [`  - 메모: ${stop.note}`] : []),
        ];
        for (const line of lines) addInsertion(changes, at, line);
      }
      if (target?.legLineIndex != null) addReplacement(changes, target.legLineIndex, markLeg(lineText(parsed.model.lines[target.legLineIndex])));
      else if (target) addInsertion(changes, target.scheduleLine, UNKNOWN_LEG_LINE);
    }
  }
  return linesToText(applyLineChanges(parsed.model.lines, changes));
}

// A cost with no stop: a booking line with its amount, who paid and who shares it. Written at the end of the bookings section
// (or as a new section before the first date). Every item is checked first, so a bad item writes nothing.
function addExpenses(parsed, input) {
  validateObject(input, ['tripId', 'expectedVersion', 'items'], ['tripId', 'expectedVersion', 'items']);
  if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > 20) throw new EngineError('VALUE_INVALID');
  const roster = rosterOf(parsed.trip);
  const taken = new Set(parsed.model.extras.map(record => record.stop.name));
  const block = [];
  for (const item of input.items) {
    validateObject(item, ['name', 'amount', 'paidBy', 'splitAmong', 'category', 'note'], ['name', 'amount']);
    const name = newNameText(item.name, true);
    if (!Number.isInteger(item.amount) || item.amount < 1 || item.amount > 100000000) throw new EngineError('VALUE_INVALID');
    const category = item.category === undefined ? STORED.category.other : categoryOf(item.category);
    if (!category) throw new EngineError('VALUE_INVALID');
    if (item.note !== undefined && !safeText(item.note, 200)) throw new EngineError('VALUE_INVALID');
    // The description is the note; without one it is the fixed word 지출 (a booking line always has a description).
    const description = item.note?.trim() || '지출';
    const paidBy = item.paidBy === undefined ? '' : paidByText(item.paidBy);
    const split = item.splitAmong === undefined ? null : splitAmongValue(splitNames(item.splitAmong), roster);
    if (taken.has(name)) throw new EngineError('VALUE_INVALID');
    taken.add(name);
    const splitLine = split?.length && split.length < roster.length ? split : null;
    block.push(
      `- ${name} · ${description}`,
      `  - 비용: 전체 ${item.amount.toLocaleString('en-US')}원 · ${category}`,
      ...(paidBy ? [`  - 낸 사람: ${paidBy}`] : []),
      ...(splitLine ? [`  - 나눌 사람: ${splitLine.join(', ')}`] : []),
    );
  }
  const changes = newLineChanges();
  const lines = parsed.model.lines;
  const section = parsed.model.sections.find(item => item.heading === '## 숙소·예약');
  if (section) {
    // After the last non-blank line of the section, so the blank line that closes it stays last.
    let last = section.start;
    for (let index = section.start + 1; index < section.end; index++) if (lineText(lines[index]).trim()) last = index;
    insertLines(parsed, changes, last + 1, block);
  } else {
    insertLines(parsed, changes, parsed.model.days[0]?.section.start ?? lines.length, ['## 숙소·예약', '', ...block, '']);
  }
  return applyLineChanges(lines, changes);
}

// A booking with no stop. Only a booking that is not locked and has no photo can go. Keys after it move up by one.
function removeExpense(parsed, input) {
  validateObject(input, ['tripId', 'expectedVersion', 'key'], ['tripId', 'expectedVersion', 'key']);
  if (typeof input.key !== 'string' || !/^x\d+$/.test(input.key)) throw new EngineError('STOP_UNKNOWN');
  const record = parsed.model.extras.find(item => item.stop.key === input.key);
  if (!record) throw new EngineError('STOP_UNKNOWN');
  if (record.stop.lock || record.photos.length) throw new EngineError('VALUE_INVALID');
  // The booking's own lines up to its last non-blank line: the blank lines after it stay.
  let end = record.contentStart;
  for (let index = record.contentStart; index < record.contentEnd; index++) if (lineText(parsed.model.lines[index]).trim()) end = index;
  const changes = newLineChanges();
  for (let index = record.contentStart; index <= end; index++) addDeletion(changes, index);
  return applyLineChanges(parsed.model.lines, changes);
}

// Confirms or clears one transfer of the current settlement. Only a transfer now due can be confirmed. The `## 정산` section
// keeps any line it does not own, and drops sent lines that no longer match a transfer due now.
function confirmTransfer(parsed, input) {
  validateObject(input, ['tripId', 'expectedVersion', 'from', 'to', 'amount', 'sent'], ['tripId', 'expectedVersion', 'from', 'to', 'amount', 'sent']);
  if (typeof input.from !== 'string' || typeof input.to !== 'string' || !Number.isInteger(input.amount) || typeof input.sent !== 'boolean') throw new EngineError('VALUE_INVALID');
  const from = input.from.trim();
  const to = input.to.trim();
  // A name with an arrow cannot be written in the line, so the transfer could never be confirmed.
  if (!from || !to || from.includes('→') || to.includes('→')) throw new EngineError('VALUE_INVALID');
  const due = settlement(parsed.trip);
  const target = due.available ? due.transfers.find(item => item.from === from && item.to === to && item.amount === input.amount) : null;
  if (!target) throw new EngineError('VALUE_INVALID');
  const same = (line, item) => line.from === item.from && line.to === item.to && line.amount === item.amount;
  const isDue = line => due.transfers.some(item => same(line, item));
  const lines = parsed.model.lines;
  const section = parsed.model.sections.find(item => item.heading === '## 정산');
  const changes = newLineChanges();
  if (!section) {
    if (!input.sent) return lines;
    // A new section goes before the notes, or after the last date. Without dates, at the end.
    const notes = parsed.model.sections.find(item => item.heading === '## 메모');
    const lastDate = parsed.model.days.at(-1)?.section;
    insertLines(parsed, changes, notes ? notes.start : lastDate ? lastDate.end : lines.length, ['## 정산', '', sentLineText(target), '']);
    return applyLineChanges(lines, changes);
  }
  let matched = false;
  let removed = false;
  let remaining = 0;
  let anchor = -1;
  for (let index = section.start + 1; index < section.end; index++) {
    const text = lineText(lines[index]);
    const line = parseSentLine(text);
    if (!line) {
      if (text.trim()) { remaining++; anchor = index; }
      continue;
    }
    if (same(line, target)) {
      if (input.sent) { matched = true; remaining++; anchor = index; } else { addDeletion(changes, index); removed = true; }
    } else if (isDue(line)) {
      remaining++;
      anchor = index;
    } else {
      addDeletion(changes, index);
      removed = true;
    }
  }
  if (input.sent && !matched) {
    // After the last kept line; in a section with nothing else in it, the line follows a blank line under the heading.
    if (anchor >= 0) addInsertion(changes, anchor + 1, sentLineText(target));
    else insertLines(parsed, changes, section.start + 1, ['', sentLineText(target)]);
  }
  if (!input.sent && removed && remaining === 0) {
    // The section is empty now: its heading goes with it.
    for (let index = section.start; index < section.end; index++) addDeletion(changes, index);
  }
  return applyLineChanges(lines, changes);
}

// Six random lowercase letters or digits, never used by another stop of the same trip.
const STOP_ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
function newStopId(used) {
  for (;;) {
    const id = Array.from(randomBytes(6), byte => STOP_ID_ALPHABET[byte % STOP_ID_ALPHABET.length]).join('');
    if (!used.has(id)) return id;
  }
}

function stopIdsIn(parsed) {
  return new Set([...parsed.model.days.flatMap(day => day.records.map(record => record.stop.id)), ...parsed.model.extras.map(record => record.stop.id)].filter(Boolean));
}

// Full replacement of the preparation list. A linked stop gets its stable 식별 line first (inserted in the same write),
// so each item's 일정 line points at that stop's id, not at a position that a later reorder would change.
// read_plan entries can be sent back as they are: a null optional field means "not set", and the read-only fields
// (stopName, linkLost) are ignored. The link itself is only ever changed by stopKey.
const CHECKLIST_READ_ONLY = ['stopName', 'linkLost'];
function checklistInputItem(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
  return Object.fromEntries(Object.entries(item).filter(([key, value]) => value !== null && !CHECKLIST_READ_ONLY.includes(key)));
}

function setChecklist(parsed, rawInput) {
  const input = { ...rawInput, items: Array.isArray(rawInput?.items) ? rawInput.items.map(checklistInputItem) : rawInput?.items };
  validateObject(input, ['tripId', 'expectedVersion', 'items'], ['tripId', 'expectedVersion', 'items']);
  if (!Array.isArray(input.items) || input.items.length > CHECKLIST_ITEM_LIMIT) throw new EngineError('VALUE_INVALID');
  const groups = new Set();
  for (const item of input.items) {
    validateObject(item, ['text', 'checked', 'group', 'owner', 'mart', 'stopKey'], ['text']);
    if (!safeText(item.text, 200, true) || (item.checked !== undefined && typeof item.checked !== 'boolean')) throw new EngineError('VALUE_INVALID');
    if (item.group !== undefined) {
      if (!safeText(item.group, 20, true)) throw new EngineError('VALUE_INVALID');
      groups.add(item.group.trim());
    }
    if (item.owner !== undefined && !safeText(item.owner, 20, true)) throw new EngineError('VALUE_INVALID');
    if (item.mart !== undefined && typeof item.mart !== 'boolean') throw new EngineError('VALUE_INVALID');
    if (item.stopKey !== undefined && (typeof item.stopKey !== 'string' || !item.stopKey || item.stopKey.length > 60)) throw new EngineError('VALUE_INVALID');
  }
  if (groups.size > CHECKLIST_GROUP_LIMIT) throw new EngineError('VALUE_INVALID');

  const used = stopIdsIn(parsed);
  const insertions = newLineChanges();
  const linkIds = new Map();
  for (const item of input.items) {
    if (item.stopKey === undefined || linkIds.has(item.stopKey)) continue;
    const found = recordFor(parsed, item.stopKey);
    if (!found) throw new EngineError('STOP_UNKNOWN');
    let id = found.record.stop.id;
    if (!id) {
      id = newStopId(used);
      used.add(id);
      addInsertion(insertions, found.record.contentEnd, `  - 식별: ${id}`);
    }
    linkIds.set(item.stopKey, id);
  }
  const linked = insertions.insertions.size > 0;
  const current = linked ? parseDocument(linesToText(applyLineChanges(parsed.model.lines, insertions)), parsed.trip.id) : parsed;
  const body = checklistLines(input.items.map(item => ({
    text: item.text,
    checked: item.checked === true,
    group: item.group?.trim() || '',
    owner: item.owner || '',
    mart: item.mart === true,
    stopId: item.stopKey === undefined ? '' : linkIds.get(item.stopKey),
  })));
  return replaceSection(current, '## 준비물 체크리스트', body);
}

// The stop a photo or removal names: the same rules as edit_stop (one key, or an exact stopName with optional date).
function findStopTarget(parsed, input) {
  if ((input.key !== undefined) === (input.stopName !== undefined)) throw new EngineError('VALUE_INVALID');
  if (input.date !== undefined && (!dateIsValid(input.date) || input.key !== undefined)) throw new EngineError('VALUE_INVALID');
  if (input.key !== undefined) {
    const found = typeof input.key === 'string' && input.key && input.key.length <= 60 ? recordFor(parsed, input.key) : null;
    if (!found) throw new EngineError('STOP_UNKNOWN');
    return found;
  }
  if (!safeText(input.stopName, 120, true)) throw new EngineError('VALUE_INVALID');
  const candidates = [
    ...parsed.model.days.flatMap(day => day.records.filter(record => record.stop.name === input.stopName && (!input.date || day.day.date === input.date))),
    ...(!input.date ? parsed.model.extras.filter(record => record.stop.name === input.stopName) : []),
  ];
  if (candidates.length > 1) throw new EngineError('STOP_AMBIGUOUS');
  if (!candidates.length) throw new EngineError('STOP_UNKNOWN');
  return recordFor(parsed, candidates[0].stop.key);
}

// The source link comes base64url-encoded, so a web address is never sent as a plain text value. It must be an HTTPS
// address with no user name or password, and it is decoded and checked here.
function sourceLineFor(image, input) {
  const hasSource = input.sourceLinkEncoded !== undefined;
  if (!hasSource) {
    if (input.sourceTitle !== undefined || input.sourceNote !== undefined || input.sourceChecked !== undefined) throw new EngineError('VALUE_INVALID');
    return null;
  }
  if (typeof input.sourceLinkEncoded !== 'string' || !/^[A-Za-z0-9_-]{1,700}$/.test(input.sourceLinkEncoded)) throw new EngineError('VALUE_INVALID');
  const link = base64urlToText(input.sourceLinkEncoded);
  if (!isSafeSourceLink(link)) {
    throw new EngineError('VALUE_INVALID', 'The source link must be the full https address, base64url-encoded: no user name, spaces, brackets or parentheses, 512 characters at most.');
  }
  if (typeof input.sourceTitle !== 'string' || !safeText(input.sourceTitle, 120, true) || /[[\]()]/.test(input.sourceTitle)) throw new EngineError('VALUE_INVALID', 'sourceTitle is required (1–120 characters, no brackets or parentheses).');
  if (typeof input.sourceNote !== 'string' || !safeText(input.sourceNote, 200, true)) throw new EngineError('VALUE_INVALID', 'sourceNote is required (author and licence, up to 200 characters).');
  if (input.sourceChecked !== undefined && !/^\d{1,2}\/\d{1,2}$/.test(input.sourceChecked)) throw new EngineError('VALUE_INVALID', 'sourceChecked must be M/D, for example 10/17.');
  return `  - 출처: ${image} · [${input.sourceTitle}](${link}) — ${input.sourceNote}${input.sourceChecked ? ` (${input.sourceChecked} 확인)` : ''}`;
}

function attachedPhotoFiles(parsed) {
  return new Set([...parsed.model.days.flatMap(day => day.records), ...parsed.model.extras].flatMap(record => record.photos.map(photo => photo.file)));
}

// One photo of a trip through the store, with its PHOTO_* code. A store without photo files cannot check a photo at all.
async function readPhotoFile(store, id, file) {
  if (!store.photo) throw new EngineError('PHOTO_NOT_FOUND', 'This host cannot read photo files, so the photo was not checked. Attach it from the desktop App.');
  try {
    return await store.photo(id, file);
  } catch (error) {
    throw new EngineError(error.code || 'VALUE_INVALID');
  }
}

// Adds one photo line to the stop. The file must already be in the trip folder and be a real image of its extension.
async function attachPhoto(parsed, input, store) {
  validateObject(input, ['tripId', 'expectedVersion', 'key', 'stopName', 'date', 'image', 'caption', 'highlight', 'sourceLinkEncoded', 'sourceTitle', 'sourceNote', 'sourceChecked'], ['tripId', 'expectedVersion', 'image']);
  if (!validPhotoFile(input.image)) throw new EngineError('VALUE_INVALID');
  if (input.caption !== undefined && (typeof input.caption !== 'string' || !safeText(input.caption, 120))) throw new EngineError('VALUE_INVALID');
  if (input.highlight !== undefined && typeof input.highlight !== 'boolean') throw new EngineError('VALUE_INVALID');
  const found = findStopTarget(parsed, input);
  if (attachedPhotoFiles(parsed).has(input.image)) throw new EngineError('VALUE_INVALID', 'This photo file is already attached to the trip, so nothing was written. Call read_plan to see the photos. Use remove_photo first to replace one.');
  await readPhotoFile(store, parsed.trip.id, input.image);
  const caption = input.caption?.trim() ? input.caption.trim() : '';
  const changes = newLineChanges();
  addInsertion(changes, found.record.contentEnd, `  - 사진: ./${parsed.trip.id}/${input.image}${caption ? ` — ${caption}` : ''}`);
  const sourceLine = sourceLineFor(input.image, input);
  if (sourceLine) addInsertion(changes, found.record.contentEnd, sourceLine);
  if (input.highlight === true && !found.record.stop.highlight) addInsertion(changes, found.record.contentEnd, '  - 하이라이트: 예');
  if (input.highlight === false && found.record.attrLines['하이라이트'] != null) addDeletion(changes, found.record.attrLines['하이라이트']);
  return applyLineChanges(parsed.model.lines, changes);
}

// Removes one photo line by its position in read_plan. Web source lines of the stop stay as they are.
function removePhoto(parsed, input) {
  validateObject(input, ['tripId', 'expectedVersion', 'key', 'index'], ['tripId', 'expectedVersion', 'key', 'index']);
  if (typeof input.key !== 'string' || !input.key || input.key.length > 60) throw new EngineError('STOP_UNKNOWN');
  if (!Number.isInteger(input.index) || input.index < 0) throw new EngineError('VALUE_INVALID');
  const found = recordFor(parsed, input.key);
  if (!found) throw new EngineError('STOP_UNKNOWN');
  const photo = found.record.photos[input.index];
  if (!photo) throw new EngineError('VALUE_INVALID');
  const changes = newLineChanges();
  addDeletion(changes, photo.lineIndex);
  if (photo.source) addDeletion(changes, photo.source.lineIndex);
  return applyLineChanges(parsed.model.lines, changes);
}

// Reads one photo as a data URI for the screen. The image is never written into the state.
async function readPhotoAction(input, state, store) {
  validateObject(input, ['tripId', 'key', 'index'], ['tripId', 'key', 'index']);
  validateTripInput(input);
  if (typeof input.key !== 'string' || !input.key || input.key.length > 60) throw new EngineError('STOP_UNKNOWN');
  if (!Number.isInteger(input.index) || input.index < 0) throw new EngineError('VALUE_INVALID');
  let file;
  try {
    file = await store.read(input.tripId);
  } catch (error) {
    throw new EngineError(error.code || 'DOCUMENT_UNREADABLE');
  }
  let parsed;
  try {
    parsed = parseDocument(file.text, input.tripId);
  } catch {
    throw new EngineError('DOCUMENT_UNREADABLE');
  }
  const found = recordFor(parsed, input.key);
  if (!found) throw new EngineError('STOP_UNKNOWN');
  const photo = found.record.photos[input.index];
  if (!photo) throw new EngineError('VALUE_INVALID');
  const picture = await readPhotoFile(store, input.tripId, photo.file);
  return {
    state,
    result: {
      image: `data:${picture.mime};base64,${bytesToBase64(picture.bytes)}`,
      caption: photo.caption,
      key: input.key,
      index: input.index,
      total: found.record.photos.length,
    },
  };
}

const MAX_BATCH_PHOTOS = 10;

// Reads up to MAX_BATCH_PHOTOS photos in one action call. Each item that cannot be read
// (missing file, wrong format, too large) returns { error } instead of { image }, so one
// bad photo does not stop the batch. The trip file is read once and parsed once.
async function readPhotosAction(input, state, store) {
  validateObject(input, ['tripId', 'items'], ['tripId', 'items']);
  validateTripInput(input);
  if (!Array.isArray(input.items) || input.items.length === 0 || input.items.length > MAX_BATCH_PHOTOS) {
    throw new EngineError('VALUE_INVALID');
  }
  let file;
  try {
    file = await store.read(input.tripId);
  } catch (error) {
    throw new EngineError(error.code || 'DOCUMENT_UNREADABLE');
  }
  let parsed;
  try {
    parsed = parseDocument(file.text, input.tripId);
  } catch {
    throw new EngineError('DOCUMENT_UNREADABLE');
  }
  const records = new Map();
  for (const item of input.items) {
    if (!item || typeof item.key !== 'string' || !item.key || item.key.length > 60
      || !Number.isInteger(item.index) || item.index < 0) {
      throw new EngineError('VALUE_INVALID');
    }
    if (!records.has(item.key)) {
      const found = recordFor(parsed, item.key);
      if (!found) throw new EngineError('STOP_UNKNOWN');
      records.set(item.key, found.record);
    }
  }
  const results = await Promise.all(input.items.map(async (item) => {
    const record = records.get(item.key);
    const photo = record.photos[item.index];
    if (!photo) return { key: item.key, index: item.index, error: 'PHOTO_UNAVAILABLE' };
    try {
      const picture = await readPhotoFile(store, input.tripId, photo.file);
      return {
        key: item.key,
        index: item.index,
        image: `data:${picture.mime};base64,${bytesToBase64(picture.bytes)}`,
        caption: photo.caption,
        total: record.photos.length,
      };
    } catch (error) {
      return { key: item.key, index: item.index, error: error?.code || 'PHOTO_UNAVAILABLE' };
    }
  }));
  return { state, result: { items: results } };
}

function createTripInput(input) {
  validateObject(input, [
    'title', 'place', 'start', 'end', 'from', 'with', 'style', 'stay', 'companions',
    'budget', 'budgetBasis', 'budgetFlight', 'goDep', 'goArr', 'backDep', 'backArr',
    'lodgingName', 'lodgingAmount', 'partySize',
  ], ['title', 'place']);
  if (!safeText(input.title, 80, true) || !safeText(input.place, 30, true)) throw new EngineError('VALUE_INVALID');
  if (input.from !== undefined && !safeText(input.from, 40)) throw new EngineError('VALUE_INVALID');
  for (const key of ['with', 'style', 'stay']) if (!safeText(input[key], 40)) throw new EngineError('VALUE_INVALID');
  validateDates(input.start, input.end);
  if (input.partySize !== undefined && (!Number.isInteger(input.partySize) || input.partySize < Math.max(1, input.companions.length) || input.partySize > 100)) throw new EngineError('VALUE_INVALID');
  if (!Array.isArray(input.companions) || input.companions.length > 20) throw new EngineError('VALUE_INVALID');
  for (const companion of input.companions) {
    validateObject(companion, ['name', 'age', 'note'], ['name']);
    if (!safeText(companion.name, 40, true) || (companion.age !== undefined && storedAgeOf(companion.age) === undefined)) throw new EngineError('VALUE_INVALID');
    if (companion.note !== undefined && !safeText(companion.note, 200)) throw new EngineError('VALUE_INVALID');
  }
  if (input.budget !== undefined && (!Number.isInteger(input.budget) || input.budget < 0 || input.budget > 100000000)) throw new EngineError('VALUE_INVALID');
  if (!['전체', '1인'].includes(input.budgetBasis) || !['포함', '제외'].includes(input.budgetFlight)) throw new EngineError('VALUE_INVALID');
  if (input.lodgingName !== undefined && !safeText(input.lodgingName, 80, true)) throw new EngineError('VALUE_INVALID');
  if (input.lodgingAmount !== undefined && (!Number.isInteger(input.lodgingAmount) || input.lodgingAmount < 0 || input.lodgingAmount > 100000000)) throw new EngineError('VALUE_INVALID');
  if (input.lodgingAmount !== undefined && input.lodgingName === undefined) throw new EngineError('VALUE_INVALID');
  const timeKeys = ['goDep', 'goArr', 'backDep', 'backArr'];
  for (const key of timeKeys) {
    if (input[key] !== undefined && (typeof input[key] !== 'string' || input[key].length > 5 || timeValue(input[key]) == null)) throw new EngineError('VALUE_INVALID');
  }
  if (!input.start && ['goDep', 'goArr', 'backDep', 'backArr'].some(key => input[key] !== undefined)) throw new EngineError('TRIP_UNDATED');
  if ((input.goDep === undefined) !== (input.goArr === undefined) || (input.backDep === undefined) !== (input.backArr === undefined)) throw new EngineError('VALUE_INVALID');
}

function slugFor(place) {
  const slug = place.toLowerCase().normalize('NFC')
    .replace(/[^a-z0-9가-힣]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)
    .replace(/-$/g, '');
  return slug || 'trip';
}

function dateDays(start, count) {
  const result = [];
  const date = new Date(`${start}T00:00:00Z`);
  for (let index = 0; index < count; index++) {
    const current = new Date(date.getTime() + index * 86400000);
    result.push(current.toISOString().slice(0, 10));
  }
  return result;
}

function headingFor(date) {
  const value = new Date(`${date}T00:00:00Z`);
  const week = ['일', '월', '화', '수', '목', '금', '토'][value.getUTCDay()];
  return `## ${value.getUTCMonth() + 1}/${value.getUTCDate()} (${week})`;
}

function displayTime(minutes) {
  const time = minutes % 1440;
  const clock = `${String(Math.floor(time / 60)).padStart(2, '0')}:${String(time % 60).padStart(2, '0')}`;
  return `${minutes >= 1440 ? '다음날 ' : ''}${clock}`;
}

function arrivalTime(departure, arrival) {
  const nextDay = arrival < departure ? arrival + 1440 : arrival;
  return displayTime(nextDay);
}

function createDocument(input, id, days) {
  const lines = [
    '---',
    'type: trip',
    'crewx_app: travel-map',
    'crewx_app_name: Travel Planner',
    'crewx_app_format: 1',
    `title: ${input.title}`,
    `place: ${input.place}`,
    `from: ${input.from || ''}`,
    `trip_id: ${id}`,
    `dates: ${input.start ? `${input.start} ~ ${input.end}` : '미정'}`,
    `party_size: ${input.partySize ?? Math.max(1, input.companions.length)}`,
    `budget: ${input.budget === undefined ? '' : input.budget}`,
    `budget_basis: ${input.budgetBasis}`,
    `budget_flight: ${input.budgetFlight}`,
    `with: ${input.with}`,
    `style: ${input.style}`,
    `stay: ${input.stay}`,
    '---',
    '',
    `# ${input.title}`,
    '',
    '> Created with Travel Planner (CrewX App). Open it in CrewX to view and edit it alongside maps and photos.',
    '',
    '## 함께 가는 사람',
    '',
  ];
  for (const companion of input.companions) {
    lines.push(`- ${companion.name} · ${storedAgeOf(companion.age) ?? STORED.age.unknown}${companion.note ? ` — ${companion.note}` : ''}`);
  }
  lines.push('');
  if (input.lodgingName) {
    const nights = Math.max(0, days.length - 1);
    const start = new Date(`${input.start}T00:00:00Z`);
    const end = new Date(`${input.end}T00:00:00Z`);
    const label = date => `${date.getUTCMonth() + 1}/${date.getUTCDate()}`;
    lines.push('## 숙소·예약', '', `- 🔒 ${input.lodgingName} · ${input.start ? `${nights}박 · ${label(start)}–${label(end)}` : '날짜 미정'}`);
    if (input.lodgingAmount !== undefined) lines.push(`  - 비용: ${input.lodgingAmount === 0 ? '무료' : `전체 ${input.lodgingAmount.toLocaleString('en-US')}원`} · 숙소`);
    lines.push('');
  }
  const go = input.goDep === undefined ? null : { departure: timeValue(input.goDep), arrival: timeValue(input.goArr), name: `${input.from || 'Origin'} → ${input.place} flight` };
  const back = input.backDep === undefined ? null : { departure: timeValue(input.backDep), arrival: timeValue(input.backArr), name: `${input.place} → ${input.from || 'Destination'} flight` };
  for (const [index, date] of days.entries()) {
    lines.push(headingFor(date), '');
    const flights = [];
    if (index === 0 && go) flights.push(go);
    if (index === days.length - 1 && back) flights.push(back);
    flights.sort((a, b) => a.departure - b.departure);
    for (const flight of flights) {
      lines.push(
        `- ${displayTime(flight.departure)} 🔒 ${flight.name}`,
        '  - 종류: 항공',
        `  - 도착: ${arrivalTime(flight.departure, flight.arrival)}`,
      );
      if (flight === go && days.length === 1 && back && back.departure === flight.departure) {
        // Both legs remain valid entries; the second is emitted below after the current one.
      }
    }
    lines.push('');
  }
  lines.push('## 메모', '', '');
  return lines.join('\n').replaceAll('\n', '\n');
}

// True when no trip file has this id. A file that exists in any form (unreadable, linked) takes the id. A file the host does
// not give this window (the fixed edit mode) is not a free id either: the create stops there, with the host's FILE_NOT_FOUND.
async function tripIdIsFree(store, id) {
  try {
    await store.read(id);
    return false;
  } catch (error) {
    if (error.code === 'TRIP_NOT_FOUND') return true;
    if (error.code === 'FILE_NOT_FOUND') throw new EngineError('FILE_NOT_FOUND');
    if (error.code === 'TRIP_ID_INVALID' || error.code === 'DOCUMENT_UNREADABLE') return false;
    throw new EngineError('VALUE_INVALID');
  }
}

// The base id, or the first free numbered variant of it. A create that loses a race to the same id moves on to the next one.
async function createTrip(input, store) {
  input = { with: '', style: '', stay: '', companions: [], budgetBasis: '전체', budgetFlight: '제외', ...input };
  createTripInput(input);
  const days = validateDates(input.start, input.end);
  const base = `${input.start || 'draft'}-${slugFor(input.place)}`;
  for (let suffix = 1; suffix < 10000; suffix++) {
    const id = suffix === 1 ? base : `${base}-${suffix}`;
    if (!validTripId(id)) throw new EngineError('VALUE_INVALID');
    if (!await tripIdIsFree(store, id)) continue;
    const text = createDocument(input, id, days);
    try {
      await store.write(id, text, null);
      return id;
    } catch (error) {
      if (error.code === 'DOCUMENT_CHANGED') continue;
      throw new EngineError(error.code || 'VALUE_INVALID');
    }
  }
  throw new EngineError('VALUE_INVALID');
}

// The trip the window shows, remembered on the instance so a reopened window shows it again. The instance keeps this id and
// nothing else: no document is read or written, and the id is only a hint (a trip that no longer exists is not opened).
function selectAction(input) {
  validateObject(input, ['tripId'], ['tripId']);
  if (!validTripId(input.tripId)) throw new EngineError('TRIP_ID_INVALID');
  return { state: { selectedId: input.tripId } };
}

async function createAction(input, state, store) {
  validateObject(input, [
    'title', 'place', 'start', 'end', 'from', 'with', 'style', 'stay', 'companions',
    'budget', 'budgetBasis', 'budgetFlight', 'goDep', 'goArr', 'backDep', 'backArr',
    'lodgingName', 'lodgingAmount', 'partySize',
  ], ['title', 'place']);
  const id = await createTrip(input, store);
  return { state: await loadState({ tripId: id }, state, store) };
}

// Runs one App action against `store` (see lib/store.mjs). The result is { state }, { state, result } for a read that
// returns data, or { outcome: 'rejected', errorCode, detail, state } when nothing was written.
export async function handleAction(actionId, input, incomingState, store) {
  if (!store || typeof store.read !== 'function' || typeof store.write !== 'function' || typeof store.list !== 'function') {
    throw new TypeError('handleAction needs a trip store');
  }
  const state = normalizeState(incomingState);
  const payload = input ?? {};
  const write = edit => writeAction(payload, state, edit, store);
  try {
    if (actionId === 'read_plan') return await readPlan(payload, state, store);
    if (actionId === 'load') return await loadAction(payload, state, store);
    if (actionId === 'read_photo') return await readPhotoAction(payload, state, store);
    if (actionId === 'read_photos') return await readPhotosAction(payload, state, store);
    if (actionId === 'select_trip') return selectAction(payload);
    if (actionId === 'create_trip') return await createAction(payload, state, store);
    if (actionId === 'update_trip') return await write(parsed => updateTrip(parsed, payload));
    if (actionId === 'add_stops') return await write(parsed => addStops(parsed, payload));
    if (actionId === 'set_checklist') return await write(parsed => setChecklist(parsed, payload));
    if (actionId === 'edit_stop') {
      validateObject(payload, ['tripId', 'expectedVersion', 'key', 'startMinute', 'lock', 'duration', 'costState', 'costAmount', 'costBasis', 'costCategory', 'paidBy', 'note', 'stopName', 'date', 'lat', 'lng', 'clearLocation', 'newName', 'legMode', 'legMinutes', 'splitAmong'], ['tripId', 'expectedVersion']);
      return await write(parsed => linesToText(editStop(parsed, payload)));
    }
    if (actionId === 'move_stop') {
      validateObject(payload, ['tripId', 'expectedVersion', 'key', 'toIndex'], ['tripId', 'expectedVersion', 'key', 'toIndex']);
      return await write(parsed => linesToText(moveStop(parsed, payload)));
    }
    if (actionId === 'remove_stop') {
      validateObject(payload, ['tripId', 'expectedVersion', 'key'], ['tripId', 'expectedVersion', 'key']);
      return await write(parsed => linesToText(removeStop(parsed, payload)));
    }
    if (actionId === 'pick_transit') {
      validateObject(payload, ['tripId', 'expectedVersion', 'key', 'optionId'], ['tripId', 'expectedVersion', 'key', 'optionId']);
      return await write(parsed => linesToText(pickTransit(parsed, payload)));
    }
    if (actionId === 'attach_photo') return await write(async parsed => linesToText(await attachPhoto(parsed, payload, store)));
    if (actionId === 'remove_photo') return await write(parsed => linesToText(removePhoto(parsed, payload)));
    if (actionId === 'set_budget') {
      validateObject(payload, ['tripId', 'expectedVersion', 'amount', 'basis', 'flight'], ['tripId', 'expectedVersion', 'basis', 'flight']);
      return await write(parsed => linesToText(setBudget(parsed, payload)));
    }
    if (actionId === 'add_expenses') return await write(parsed => linesToText(addExpenses(parsed, payload)));
    if (actionId === 'remove_expense') {
      validateObject(payload, ['tripId', 'expectedVersion', 'key'], ['tripId', 'expectedVersion', 'key']);
      // State only, like remove_stop. A result key must be listed in the action's resultProjection, and the host refuses it otherwise
      // (EXEC_OUTPUT_INVALID) although the file was already written. The key shift is in the tool description and SKILL.md example 29.
      return await write(parsed => linesToText(removeExpense(parsed, payload)));
    }
    if (actionId === 'confirm_transfer') return await write(parsed => linesToText(confirmTransfer(parsed, payload)));
    throw new EngineError('VALUE_INVALID');
  } catch (error) {
    const code = error instanceof EngineError || error?.name === 'StorageError'
      ? error.code
      : 'VALUE_INVALID';
    return { outcome: 'rejected', errorCode: ERROR_CODES.has(code) ? code : 'VALUE_INVALID', detail: error.detail || detailFor(code), state };
  }
}

export const engineInternals = Object.freeze({
  readErrorFor,
  recordFor,
  summary,
  doorToDoor,
});
