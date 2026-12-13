import { parseMarkdown } from '../lib/timetable-doc.mjs';
import { colorForTitleIn, formatClock, modDay, rangeFromEntry, renderDialMarkup } from './daily.js';
import { WEEK_DAYS, WEEK_LABELS, WEEK_NAMES, parseWeekTime, weekDaysLabel, weekRangeFromEntry, weekViewDays } from './weekly.js';
import { CHAR_VB, faceIcon, mix, themeById } from './themes.js';

const esc = (value) => String(value).replace(/[&<>"']/gu, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);

const weekDayIndex = (entry) => Math.min(...(entry.days ?? []).map((day) => WEEK_DAYS.indexOf(day)));
const weekStartMinutes = (entry) => parseWeekTime(entry.start) ?? 0;

export function timetableFromMarkdown(markdown) {
  const { title, type, theme, entries } = parseMarkdown(markdown);
  return { title, type, theme, entries: entries.map((entry, index) => ({ id: `row_${index}`, ...entry })) };
}

export function nowBubbleMarkup(entries, theme) {
  const now = new Date();
  const minute = now.getHours() * 60 + now.getMinutes();
  const current = entries.find((entry) => {
    const range = rangeFromEntry(entry);
    return range && modDay(minute - range.start) < range.length;
  });
  const description = current ? `Now: <b>${esc(current.title)}</b>` : 'Now: free time';
  return `${faceIcon(theme)}<span class="now-time">${formatClock(minute)}</span><span>${description}</span>`;
}

export function viewMarkup(timetable) {
  const theme = themeById(timetable.theme);
  const heading = `<h1 class="view-title">${esc(timetable.title)}</h1>`;
  return heading + (timetable.type === 'weekly' ? weeklyBody(timetable.entries, theme) : dailyBody(timetable.entries, theme));
}

function dailyBody(entries, theme) {
  const dial = renderDialMarkup(entries, '', null, '', theme)
    .replace(/ tabindex="0" role="button"/gu, '')
    .replace(/<text class="dial-empty"[^>]*>[^<]*<\/text>/gu, '');
  const rows = entries.length
    ? [...entries].sort((left, right) => (rangeFromEntry(left)?.start ?? 0) - (rangeFromEntry(right)?.start ?? 0))
      .map((entry) => `<li class="entry-row"><div class="entry-select entry-line read-only"><span class="entry-dot" style="--dot:${colorForTitleIn(entry.title, entries, theme)}"></span><span class="entry-time">${esc(entry.start)} – ${esc(entry.end)}</span><strong class="entry-name">${esc(entry.title)}</strong></div></li>`)
      .join('')
    : '<li class="empty-list">No activities yet.</li>';
  return `<div class="calendar-pane">
    <div class="type-strip"><span>Daily timetable <small>· ${esc(theme.name)} theme</small></span></div>
    <div class="calendar-layout">
      <section class="calendar-main" aria-label="Daily circular timetable">
        <div class="dial-wrap"><svg class="dial" viewBox="${theme.vb || CHAR_VB}" role="img" aria-label="24-hour circular timetable">${dial}</svg><div class="now-bubble" id="now-bubble">${nowBubbleMarkup(entries, theme)}</div></div>
      </section>
      <aside class="side" aria-label="Activity list"><ul class="entry-list">${rows}</ul></aside>
    </div>
  </div>`;
}

function weeklyBody(entries, theme) {
  const days = weekViewDays(entries, false);
  const timeLabels = Array.from({ length: 24 }, (_, hour) => `<span style="top:${hour * 56}px">${String(hour).padStart(2, '0')}:00</span>`).join('');
  const heads = days.map((day) => {
    const index = WEEK_DAYS.indexOf(day);
    return `<div class="week-head-day${index > 4 ? ' weekend' : ''}">${WEEK_LABELS[index]}</div>`;
  }).join('');
  const columns = days.map((day) => {
    const events = entries.filter((entry) => entry.days?.includes(day))
      .sort((left, right) => weekStartMinutes(left) - weekStartMinutes(right))
      .map((entry) => weekEventMarkup(entry, entries, theme)).join('');
    return `<div class="day-column" data-day="${day}" aria-label="${WEEK_NAMES[WEEK_DAYS.indexOf(day)]}">${events}</div>`;
  }).join('');
  const rows = entries.length
    ? [...entries].sort((left, right) => weekDayIndex(left) - weekDayIndex(right) || weekStartMinutes(left) - weekStartMinutes(right))
      .map((entry) => `<li class="entry-row"><div class="entry-select week-entry-select read-only"><span class="swatch" style="background:${colorForTitleIn(entry.title, entries, theme)}"></span><span class="entry-summary"><strong>${esc(entry.title)}</strong><span>${esc(weekDaysLabel(entry.days ?? []))} · ${esc(entry.start)}–${esc(entry.end)}</span>${entry.location ? `<span>${esc(entry.location)}</span>` : ''}</span></div></li>`)
      .join('')
    : '<li class="empty-list">No classes yet.</li>';
  return `<div class="calendar-pane weekly-pane">
    <div class="type-strip"><span>Weekly timetable <small>· ${esc(theme.name)} theme</small></span></div>
    <div class="calendar-layout">
      <section class="calendar-main weekly-main" aria-label="Weekly timetable">
        <div class="week-scroll" role="region" tabindex="0" aria-label="Weekly timetable; scroll left, right, up, or down">
          <div class="week-board" style="--day-count:${days.length}">
            <div class="week-head" style="--day-count:${days.length}"><div class="week-head-time" aria-hidden="true">${faceIcon(theme)}</div>${heads}</div>
            <div class="week-grid-row">
              <div class="time-rail" aria-hidden="true">${timeLabels}</div>
              <div class="week-grid" style="--day-count:${days.length}">${columns}</div>
            </div>
          </div>
        </div>
      </section>
      <aside class="side weekly-side" aria-label="Class list">
        <div class="side-head"><strong>Classes</strong></div>
        <ul class="entry-list week-entry-list">${rows}</ul>
      </aside>
    </div>
  </div>`;
}

function weekEventMarkup(entry, entries, theme) {
  const range = weekRangeFromEntry(entry);
  if (!range) return '';
  const color = colorForTitleIn(entry.title, entries, theme);
  const tint = mix(color, theme.c.face, .42);
  const top = range.start / 60 * 56;
  const height = (range.end - range.start) / 60 * 56;
  return `<div class="week-event read-only" style="top:${top}px;height:${height}px;--event-color:${color};--event-tint:${tint}"><div class="week-event-action"><strong>${esc(entry.title)}</strong><span>${esc(`${entry.start}–${entry.end}`)}</span>${entry.location ? `<span class="week-location">${esc(entry.location)}</span>` : ''}</div></div>`;
}
