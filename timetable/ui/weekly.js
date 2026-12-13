export const WEEK_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const WEEK_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const WEEK_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const WEEK_SNAP_MINUTES = 15;
export const WEEK_DAY_MINUTES = 24 * 60;
export const WEEK_MIN_ENTRY_MINUTES = 15;

const DAY_LABELS = Object.fromEntries(WEEK_DAYS.map((day, index) => [day, WEEK_LABELS[index]]));

export function parseWeekTime(value, isEnd = false) {
  if (isEnd && value === '24:00') return WEEK_DAY_MINUTES;
  if (typeof value !== 'string' || !/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/u.test(value)) return null;
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

export function formatWeekTime(minutes, isEnd = false) {
  if (isEnd && minutes === WEEK_DAY_MINUTES) return '24:00';
  const normalized = Math.max(0, Math.min(WEEK_DAY_MINUTES - 1, Math.round(minutes)));
  return `${String(Math.floor(normalized / 60)).padStart(2, '0')}:${String(normalized % 60).padStart(2, '0')}`;
}

export function snapWeekMinute(minutes) {
  return Math.max(0, Math.min(WEEK_DAY_MINUTES, Math.round(minutes / WEEK_SNAP_MINUTES) * WEEK_SNAP_MINUTES));
}

export function weekRangeFromEntry(entry) {
  const start = parseWeekTime(entry?.start);
  const end = parseWeekTime(entry?.end, true);
  if (start === null || end === null || end <= start) return null;
  return { start, end };
}

export function weekViewDays(entries, showWeekends = false) {
  const hasWeekend = entries.some((entry) => entry.days?.some((day) => day === 'sat' || day === 'sun'));
  return hasWeekend || showWeekends ? WEEK_DAYS : WEEK_DAYS.slice(0, 5);
}

export function shiftWeekDays(days, fromDay, toDay) {
  const from = WEEK_DAYS.indexOf(fromDay);
  const to = WEEK_DAYS.indexOf(toDay);
  if (from < 0 || to < 0) return null;
  const offset = to - from;
  const shifted = days.map((day) => {
    const index = WEEK_DAYS.indexOf(day);
    return index < 0 ? -1 : index + offset;
  });
  if (shifted.some((index) => index < 0 || index >= WEEK_DAYS.length)) return null;
  return [...new Set(shifted)].sort((left, right) => left - right).map((index) => WEEK_DAYS[index]);
}

export function moveWeekEntry(entry, fromDay, toDay, proposedStart) {
  const range = weekRangeFromEntry(entry);
  const days = shiftWeekDays(entry.days ?? [], fromDay, toDay);
  if (!range || !days) return null;
  const start = Math.max(0, Math.min(WEEK_DAY_MINUTES - (range.end - range.start), snapWeekMinute(proposedStart)));
  return { ...entry, days, start, end: start + range.end - range.start };
}

export function resizeWeekEntry(entry, edge, proposedMinute) {
  const range = weekRangeFromEntry(entry);
  if (!range) return null;
  const minute = snapWeekMinute(proposedMinute);
  const start = edge === 'start'
    ? Math.max(0, Math.min(range.end - WEEK_MIN_ENTRY_MINUTES, minute))
    : range.start;
  const end = edge === 'end'
    ? Math.min(WEEK_DAY_MINUTES, Math.max(range.start + WEEK_MIN_ENTRY_MINUTES, minute))
    : range.end;
  return { ...entry, start, end };
}

export function weeklyCandidateIssue(candidate, entries, exceptId = '') {
  if (!candidate || !Array.isArray(candidate.days) || candidate.days.length < 1
    || candidate.days.some((day) => !WEEK_DAYS.includes(day))
    || new Set(candidate.days).size !== candidate.days.length) return 'INVALID_DAYS';
  const days = [...candidate.days].sort((left, right) => WEEK_DAYS.indexOf(left) - WEEK_DAYS.indexOf(right));
  if (!Number.isInteger(candidate.start) || !Number.isInteger(candidate.end)
    || candidate.start < 0 || candidate.end > WEEK_DAY_MINUTES || candidate.start >= candidate.end
    || candidate.start % WEEK_SNAP_MINUTES !== 0 || candidate.end % WEEK_SNAP_MINUTES !== 0
    || candidate.end - candidate.start < WEEK_MIN_ENTRY_MINUTES) return 'INVALID_TIME';
  const title = String(candidate.title ?? '').trim();
  const location = String(candidate.location ?? '').trim();
  if (!title || title.length > 120 || /[|\r\n]/u.test(title)
    || location.length > 80 || /[|\r\n]/u.test(location)) return 'INVALID_ENTRY';

  for (const entry of entries) {
    if (entry.id === exceptId || !entry.days?.some((day) => days.includes(day))) continue;
    const range = weekRangeFromEntry(entry);
    if (range && candidate.start < range.end && range.start < candidate.end) return 'OVERLAP';
  }
  return '';
}

export function weekDaysLabel(days) {
  return [...days].sort((left, right) => WEEK_DAYS.indexOf(left) - WEEK_DAYS.indexOf(right))
    .map((day) => DAY_LABELS[day] ?? day).join(' · ');
}

export function weekDurationLabel(start, end) {
  const length = end - start;
  const hours = Math.floor(length / 60);
  const minutes = length % 60;
  if (hours && minutes) return `${hours} h ${minutes} min`;
  if (hours) return `${hours} h`;
  return `${minutes} min`;
}
