import { C, DAY, colorMapFor, dialSvg, themeById } from './themes.js';

export const DAY_MINUTES = 24 * 60;
export const MIN_ENTRY_MINUTES = 10;

const CX = 240;
const CY = 240;
const OUTER = 188;
const INNER = 34;
const PALETTE = [
  '#5a5a8e', '#8ecfdd', '#f3a23f', '#a6b3e7', '#f6c945', '#dcbff0',
  '#9fd6ae', '#f29b8a', '#7fb1e6', '#e9b3cf', '#c9d67a',
];

export const modDay = (value) => ((value % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;

export function parseClock(value, allowEndOfDay = false) {
  if (allowEndOfDay && value === '24:00') return DAY_MINUTES;
  if (typeof value !== 'string' || !/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/u.test(value)) return null;
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

export function formatClock(value) {
  const minutes = modDay(value);
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

export function formatEnd(value) {
  return value === DAY_MINUTES ? '24:00' : formatClock(value);
}

export function rangeFromEntry(entry) {
  const start = parseClock(entry.start);
  const rawEnd = parseClock(entry.end, true);
  if (start === null || rawEnd === null) return null;
  const absoluteEnd = rawEnd <= start ? rawEnd + DAY_MINUTES : rawEnd;
  return { id: entry.id, title: entry.title, start, length: absoluteEnd - start };
}

export function apiTimes(range) {
  const absoluteEnd = range.start + range.length;
  return {
    start: formatClock(range.start),
    end: absoluteEnd <= DAY_MINUTES ? formatEnd(absoluteEnd) : formatClock(absoluteEnd),
  };
}

export function durationText(minutes) {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (hours && remainder) return `${hours} h ${remainder} min`;
  if (hours) return `${hours} h`;
  return `${remainder} min`;
}

export function colorForTitle(title) {
  return colorForTitleIn(title, [], 'simple');
}

export function colorForTitleIn(title, entries = [], theme = 'simple') {
  const items = entries.map((entry) => ({ name: entry.title, id: entry.id }));
  if (!items.some((entry) => entry.name === title)) items.push({ name: title, id: 'color-preview' });
  return colorMapFor(items, typeof theme === 'string' ? themeById(theme) : theme).get(title);
}

function luminance(hex) {
  const value = Number.parseInt(hex.slice(1), 16);
  const red = value >> 16;
  const green = (value >> 8) & 255;
  const blue = value & 255;
  return (red * 299 + green * 587 + blue * 114) / 1000;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/gu, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

function angle(minutes) {
  return minutes / DAY_MINUTES * Math.PI * 2 - Math.PI / 2;
}

function point(radius, minutes) {
  const radians = angle(minutes);
  return [CX + radius * Math.cos(radians), CY + radius * Math.sin(radians)];
}

function sectorPath(start, length) {
  const outer = OUTER - 9;
  if (length >= DAY_MINUTES) return '';
  const [x1, y1] = point(outer, start);
  const [x2, y2] = point(outer, start + length);
  const [x3, y3] = point(INNER, start + length);
  const [x4, y4] = point(INNER, start);
  const largeArc = length > DAY_MINUTES / 2 ? 1 : 0;
  return `M${x4.toFixed(1)} ${y4.toFixed(1)} L${x1.toFixed(1)} ${y1.toFixed(1)} A${outer} ${outer} 0 ${largeArc} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} L${x3.toFixed(1)} ${y3.toFixed(1)} A${INNER} ${INNER} 0 ${largeArc} 0 ${x4.toFixed(1)} ${y4.toFixed(1)}Z`;
}

function arcPath(start, length, radius) {
  const [x1, y1] = point(radius, start);
  const [x2, y2] = point(radius, start + length);
  const largeArc = length > DAY_MINUTES / 2 ? 1 : 0;
  return `M${x1.toFixed(1)} ${y1.toFixed(1)} A${radius} ${radius} 0 ${largeArc} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

function visibleLabel(title, length) {
  if (length < 45) return '';
  const max = length >= 210 ? 9 : length >= 120 ? 7 : 4;
  const letters = [...title];
  return letters.length > max ? `${letters.slice(0, max - 1).join('')}…` : title;
}

export function renderDialMarkup(entries, selectedId, preview, issue = '', themeId = 'simple') {
  const theme = typeof themeId === 'string' ? themeById(themeId) : themeId;
  const items = entries.map((entry) => {
    const range = rangeFromEntry(entry);
    if (!range) return null;
    return { id: entry.id, s: range.start, e: modDay(range.start + range.length), name: entry.title };
  }).filter(Boolean);
  const draft = preview ? {
    id: 'draft', name: preview.title ?? '', s: modDay(preview.start),
    e: modDay(preview.start + preview.length),
  } : null;
  return dialSvg(theme, items, { selectedId, draft })
    .replace(/class="wedge([^"]*)"/gu, (_match, classes) => {
      const mapped = classes.replace(/\bsel\b/gu, 'selected').replace(/\bdim\b/gu, 'muted');
      return `class="dial-sector${mapped}"`;
    })
    .replace(/data-id="([^"]*)"/gu, 'data-entry-id="$1"')
    .replace(/class="handle"/gu, 'class="dial-handle"')
    .replace(/data-edge="s"/gu, 'data-edge="start"')
    .replace(/data-edge="e"/gu, 'data-edge="end"')
    .replace(/class="wlabel"/gu, 'class="dial-sector-label"')
    .replace(/class="hr mj"/gu, 'class="dial-hour major"')
    .replace(/class="hr"/gu, 'class="dial-hour"')
    .replace(/<line class="hand"/gu, '<line class="dial-now"')
    .replace(/<g class="hand"/gu, '<g class="dial-hand"')
    .replace(/class="ghost"/gu, `class="dial-preview${issue ? ' invalid' : ''}"`)
    .replace(/class="empty-hint"/gu, 'class="dial-empty"');
}

export function dialPointer(svg, event) {
  const pointInSvg = svg.createSVGPoint?.();
  let svgX;
  let svgY;
  if (pointInSvg && svg.getScreenCTM?.()) {
    pointInSvg.x = event.clientX;
    pointInSvg.y = event.clientY;
    const point = pointInSvg.matrixTransform(svg.getScreenCTM().inverse());
    svgX = point.x;
    svgY = point.y;
  } else {
    const rect = svg.getBoundingClientRect();
    const viewBox = svg.viewBox?.baseVal;
    svgX = (viewBox?.x ?? 0) + (event.clientX - rect.left) / rect.width * (viewBox?.width ?? 480);
    svgY = (viewBox?.y ?? 0) + (event.clientY - rect.top) / rect.height * (viewBox?.height ?? 480);
  }
  const x = svgX - C;
  const y = svgY - C;
  let radians = Math.atan2(y, x) + Math.PI / 2;
  if (radians < 0) radians += Math.PI * 2;
  return { minute: radians / (Math.PI * 2) * DAY_MINUTES, radius: Math.hypot(x, y) };
}

export function snapMinute(value) {
  return modDay(Math.round(value / MIN_ENTRY_MINUTES) * MIN_ENTRY_MINUTES);
}

export function shortestDelta(from, to) {
  const delta = modDay(to - from);
  return delta > DAY_MINUTES / 2 ? delta - DAY_MINUTES : delta;
}

export function isOccupiedAt(minute, entries, exceptId) {
  const point = modDay(minute);
  return entries.some((entry) => {
    if (entry.id === exceptId) return false;
    const range = rangeFromEntry(entry);
    return range && modDay(point - range.start) < range.length;
  });
}

export function gapAround(minute, entries, exceptId) {
  let before = DAY_MINUTES;
  let after = DAY_MINUTES;
  const point = modDay(minute);
  for (const entry of entries) {
    if (entry.id === exceptId) continue;
    const range = rangeFromEntry(entry);
    if (!range) continue;
    const end = modDay(range.start + range.length);
    before = Math.min(before, modDay(point - end));
    after = Math.min(after, modDay(range.start - point));
  }
  return { before, after };
}

function segments(range) {
  const end = range.start + range.length;
  return end <= DAY_MINUTES
    ? [[range.start, end]]
    : [[range.start, DAY_MINUTES], [0, end - DAY_MINUTES]];
}

export function validateRange(range, entries, exceptId) {
  if (!Number.isFinite(range.start) || !Number.isFinite(range.length)
    || range.length < MIN_ENTRY_MINUTES || range.length >= DAY_MINUTES) {
    return 'INVALID_TIME';
  }
  const candidateParts = segments({ ...range, start: modDay(range.start) });
  for (const entry of entries) {
    if (entry.id === exceptId) continue;
    const existing = rangeFromEntry(entry);
    if (!existing) continue;
    if (candidateParts.some(([leftStart, leftEnd]) => segments(existing)
      .some(([rightStart, rightEnd]) => leftStart < rightEnd && rightStart < leftEnd))) {
      return 'OVERLAP';
    }
  }
  return '';
}

export function adjustRange(range, edge, delta, entries, exceptId) {
  const { before, after } = edge === 'start'
    ? gapAround(range.start, entries, exceptId)
    : gapAround(range.start + range.length, entries, exceptId);
  let min;
  let max;
  if (edge === 'start') {
    min = -Math.min(before, DAY_MINUTES - MIN_ENTRY_MINUTES - range.length);
    max = range.length - MIN_ENTRY_MINUTES;
  } else {
    min = -(range.length - MIN_ENTRY_MINUTES);
    max = Math.min(after, DAY_MINUTES - MIN_ENTRY_MINUTES - range.length);
  }
  const safeDelta = Math.max(min, Math.min(max, delta));
  if (edge === 'start') {
    return { ...range, start: modDay(range.start + safeDelta), length: range.length - safeDelta };
  }
  return { ...range, length: range.length + safeDelta };
}
