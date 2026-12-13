import { BUDGET_CATEGORY_KEYS, LABELS, SETTLE_COPY, STORED, labelFor, modeColor } from '../lib/contract.mjs';
import { shareLabel, shareText, shareTime } from '../lib/share-copy.mjs';
import { safeReadReason } from '../lib/display-text.mjs';
import { formatTime } from '../lib/plan.mjs';
import { hasPoint } from './map-math.mjs';

export const ERROR_MESSAGES = Object.freeze({
  DOCUMENT_CHANGED: 'The agent edited the document, so it was reloaded. Your last change was not saved.',
  OPTION_UNAVAILABLE: 'This transit option cannot be taken at this time. Please pick another one.',
  FORMAT_NEWER: 'This document uses a newer format. Update the app to edit it. It is read-only for now.',
  DOCUMENT_UNREADABLE: 'The trip document could not be read. Ask in the chat to fix the lines with the wrong format.',
  TRIP_NOT_FOUND: 'The trip document was not found. Please reload the list.',
  STOP_UNKNOWN: 'The schedule changed. The latest document was reloaded.',
  OPTION_UNKNOWN: 'The transit options changed. The latest document was reloaded.',
  LOCK_CONFLICT: 'It overlaps a locked stop, so it was not saved. Unlock or move one of them.',
  TRIP_ID_INVALID: 'The trip document name could not be verified.',
  STOP_AMBIGUOUS: 'More than one stop has this name. Reload and select the exact stop.',
  TRIP_UNDATED: 'Set both trip dates in Trip details before adding stops.',
  DATES_HAVE_STOPS: 'These dates would remove days with saved stops. Keep those days or resolve their stops first.',
  PLAN_TOO_LARGE: 'Read one date or a smaller page of this plan.',
  VALUE_INVALID: 'Please check what you entered.',
  FILE_BUSY: 'Another save is still running, so nothing was saved. Your edit is kept. Try again in a moment.',
  FILE_NOT_FOUND: 'The trip file is not available in this window. Reload the page to try again.',
});

// The fixed edit mode (the web or phone host, which has no chat, no trip list and no trip file the person can open). Only the codes
// whose desktop copy sends the person to the chat or the trip file, names a trip list, asks for an app update, or says the app
// changed the trip differ. A change may come from another window or device.
export const FIXED_ERROR_MESSAGES = Object.freeze({
  ...ERROR_MESSAGES,
  DOCUMENT_CHANGED: 'This trip changed outside this window, so it was reloaded. Your last change was not saved.',
  FORMAT_NEWER: 'This document uses a newer format. It is read-only in this window.',
  DOCUMENT_UNREADABLE: 'The trip document could not be read. Fix the lines with the wrong format in the CrewX desktop app on the computer this trip is connected to, then reload the page.',
  TRIP_NOT_FOUND: 'This trip was not found. Reload the page to try again.',
  FILE_NOT_FOUND: 'This trip is not available in this window. Reload the page to try again.',
});

export const EDIT_KEPT_MESSAGE = 'This trip changed outside this window. Your unsaved edit is kept; saving checks the latest version.';

const ERROR_CODES = new Set(Object.keys(ERROR_MESSAGES));

// The only connection-start failures the screen raises itself. A raw `error.message` from the host or the network is a
// diagnostic, not product copy, so every other failure shows the fixed fallback instead of its own text.
export const STARTUP_MESSAGES = Object.freeze({
  toolMissing: 'Could not find the CrewX Travel Planner action tool.',
  fileToolsMissing: 'Could not find the file tools.',
  noState: 'Did not receive the trip state.',
});
const STARTUP_FALLBACK = 'Please refresh in a moment.';

export function startupFailureMessage(error) {
  const detail = Object.values(STARTUP_MESSAGES).includes(error?.message) ? error.message : STARTUP_FALLBACK;
  return `Could not start the CrewX connection. ${detail}`;
}

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

// The explanation shown for a document read error. Only English-safe text is rendered; a stored raw parser reason
// (for example one saved by an older build) is replaced by the generic message.
export function readErrorReason(readError) {
  return safeReadReason(readError?.reason);
}

function readErrorLine(readError) {
  return Number(readError?.line) || 1;
}

// Banner above the screen while the trip document cannot be read. The fixed edit mode has no chat: the desktop app fixes the lines.
export function readErrorBannerMarkup(readError, fixed = false) {
  const fix = fixed ? 'Fix the line with the wrong format in the CrewX desktop app on the computer this trip is connected to, then reload the page.' : 'Ask in the chat to fix the line with the wrong format.';
  return `<div class="banner error"><div><strong>Could not read line ${readErrorLine(readError)}</strong><span>${esc(readErrorReason(readError))} ${fix}</span></div></div>`;
}

// The schedule pane's replacement for an unreadable trip document.
export function readErrorEmptyStateMarkup(readError, fixed = false) {
  const fix = fixed ? 'Fix it in the CrewX desktop app on the computer this trip is connected to, then reload the page.' : 'Ask in the chat to fix it.';
  return `<section class="empty-state"><div class="empty-card"><span class="empty-icon" style="background:#fdeeec;color:#b8392f">!</span><h2>Please check the document format</h2><p>Line ${readErrorLine(readError)} · ${esc(readErrorReason(readError))}<br>Editing is blocked while there is a read error. ${fix}</p></div></section>`;
}

// `category` is the stored token; the screen renders its English label.
const BUDGET_CATEGORIES = BUDGET_CATEGORY_KEYS.map(id => ({ category: STORED.category[id], id }));

export function budgetSegments(summaryInfo) {
  const amounts = new Map(BUDGET_CATEGORIES.map(({ category }) => [category, 0]));
  for (const [category, rawAmount] of Object.entries(summaryInfo?.byCategory || {})) {
    const amount = Number(rawAmount);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const target = amounts.has(category) ? category : STORED.category.other;
    amounts.set(target, amounts.get(target) + amount);
  }

  const total = Math.max(0, Number(summaryInfo?.total) || 0);
  const categoryTotal = [...amounts.values()].reduce((sum, amount) => sum + amount, 0);
  const budgetValue = summaryInfo?.budget == null ? null : Number(summaryInfo.budget);
  const budget = budgetValue != null && Number.isFinite(budgetValue) && budgetValue >= 0
    ? budgetValue
    : null;
  const over = budget != null && total > budget;
  const scale = over || budget == null ? total : budget;
  const visible = BUDGET_CATEGORIES
    .map(item => ({ ...item, amount: amounts.get(item.category) }))
    .filter(item => item.amount > 0);

  // summary() keeps total and byCategory in sync. Fall back to categorized
  // amounts only for an incomplete summary so displayed shares still add to 100%.
  const shareBase = total > 0 && Math.abs(categoryTotal - total) < 1e-7 ? total : categoryTotal;
  const shares = visible.map(item => shareBase > 0 ? (item.amount / shareBase) * 100 : 0);
  const wholeShares = shares.map(value => Math.floor(value));
  let pointsLeft = 100 - wholeShares.reduce((sum, value) => sum + value, 0);
  const shareOrder = shares.map((value, index) => ({ index, remainder: value - wholeShares[index] }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (let index = 0; pointsLeft > 0 && shareOrder.length; index++, pointsLeft--) {
    wholeShares[shareOrder[index % shareOrder.length].index]++;
  }
  if (pointsLeft < 0) {
    const reverseOrder = [...shareOrder].reverse();
    for (let index = 0; pointsLeft < 0 && reverseOrder.length; index++, pointsLeft++) {
      const target = reverseOrder[index % reverseOrder.length].index;
      if (wholeShares[target] > 0) wholeShares[target]--;
    }
  }

  const segments = visible.map((item, index) => ({
    kind: 'category',
    category: item.category,
    id: item.id,
    amount: item.amount,
    widthPercent: scale > 0 ? (item.amount / scale) * 100 : 0,
    percent: wholeShares[index] || 0,
  }));
  if (budget != null && budget > total && scale > 0) {
    segments.push({
      kind: 'remaining',
      amount: budget - total,
      widthPercent: ((budget - total) / scale) * 100,
    });
  }

  const chips = visible.map((item, index) => ({
    kind: 'category',
    category: item.category,
    id: item.id,
    amount: item.amount,
    percent: wholeShares[index] || 0,
  }));
  if (budget != null) chips.push({ kind: 'remaining', amount: Math.max(0, budget - total) });

  return {
    segments,
    chips,
    over,
    budgetMarker: over && total > 0 ? (budget / total) * 100 : null,
  };
}

// The Google Maps search for a stop: its coordinates when it has both, otherwise its name. This is a place search only, with no
// route and no travel time. The name is the only text in the link, so it is encoded (any language, any symbol).
export function googleMapsUrl(stop) {
  const query = hasPoint(stop) ? `${stop.lat},${stop.lng}` : encodeURIComponent(stop.name);
  return `https://www.google.com/maps/search/?api=1&query=${query}`;
}

export function classifyActionResult(result, thrown = null) {
  if (thrown) return { ok: false, kind: 'exception', errorCode: null };
  const structured = result?.structuredContent || {};
  const errorCode = ERROR_CODES.has(structured.errorCode) ? structured.errorCode : null;
  const rejected = Boolean(result?.isError)
    || errorCode !== null
    || ['rejected', 'error'].includes(structured.outcome);
  if (!rejected) return { ok: true, kind: 'success', errorCode: null };

  let textCode = null;
  if (result?.isError) {
    const text = result.content?.find(item => item.type === 'text')?.text || '';
    textCode = [...ERROR_CODES].find(code => text.trim() === code) || null;
  }
  return { ok: false, kind: 'rejected', errorCode: errorCode || textCode };
}

// `messages` is the copy table of the window: the desktop table, or FIXED_ERROR_MESSAGES in the fixed edit mode.
export function actionMessage(result, thrown = null, messages = ERROR_MESSAGES) {
  const classification = classifyActionResult(result, thrown);
  if (classification.ok) return null;
  if (classification.errorCode) return messages[classification.errorCode];
  return classification.kind === 'exception'
    ? 'Could not connect to CrewX. Reloading the latest document.'
    : 'Could not save. Please check the latest document.';
}

// A file-mode answer from the engine, in the shape the host gives for a server action, so the classifier and the state
// reader above take both the same way. A rejection carries its code and detail and no state, as a rejected server call does.
export function localActionResponse(response) {
  if (response && 'outcome' in response) {
    return {
      isError: true,
      content: [{ type: 'text', text: response.errorCode }],
      structuredContent: { outcome: 'rejected', errorCode: response.errorCode, detail: response.detail },
    };
  }
  const structuredContent = {};
  if (response && 'state' in response) structuredContent.state = response.state;
  if (response && 'result' in response) structuredContent.result = response.result;
  return { structuredContent };
}

// What the screen does with one host hint that a document changed (contract D1). The hint is only a hint. The version of
// the open trip that the window already holds is this window's own write, so nothing changes. Any other hint reloads the
// trips, unless the person has an unsaved edit: then the edit stays and the screen says so.
export function documentChangeDecision({ ref, version }, { openRef, openVersion, unsaved }) {
  if (ref === openRef && version === openVersion) return 'ignore';
  return unsaved ? 'keep-edit' : 'reload';
}

// Text typed in a field and not saved yet. An empty draft is a field the person emptied, or an add that was saved: no text.
export function hasTypedText(ui) {
  return Object.values(ui.drafts).some(value => value !== '');
}

// An edit that is not saved yet: typed text, a dialog or a form open, or a save still running.
export function hasUnsavedEdit(ui) {
  return Boolean(ui.saving || ui.planDialog || ui.createOpen || ui.budgetOpen || ui.newGroupOpen || ui.groupEdit
    || ui.prepOpen || hasTypedText(ui));
}

function projectItems(trip) {
  const items = [];
  for (const day of trip?.days || []) {
    for (const stop of day.stops || []) items.push({ ...stop, date: day.date, area: 'day' });
  }
  for (const stop of trip?.extras || []) items.push({ ...stop, date: 'extras', area: 'extras' });
  return items;
}

function itemId(item) {
  return `${item.date}\u0000${item.name}`;
}

export function compareTrips(previous, next) {
  if (!previous || !next) return null;
  const before = projectItems(previous);
  const after = projectItems(next);
  const beforeById = new Map(before.map(item => [itemId(item), item]));
  const afterById = new Map(after.map(item => [itemId(item), item]));
  const added = [];
  const moved = [];
  const removed = [];
  let preservedLocks = 0;

  for (const item of after) {
    const old = beforeById.get(itemId(item));
    if (!old) added.push(item);
    else {
      if (old.start !== item.start) moved.push({ ...item, previousStart: old.start });
      if (old.lock && item.lock) preservedLocks++;
    }
  }
  for (const item of before) if (!afterById.has(itemId(item))) removed.push(item);
  const count = added.length + moved.length + removed.length;
  return count ? { added, moved, removed, count, preservedLocks } : null;
}

export function flatOption(option) {
  const segments = [];
  const pros = [];
  const cons = [];
  for (let index = 0; index < Number(option?.segmentCount || 0); index++) {
    segments.push({ mode: option[`segment${index}Mode`] || LABELS.mode.transit, minutes: Number(option[`segment${index}Minutes`] || 0) });
  }
  for (let index = 0; index < Number(option?.prosCount || 0); index++) pros.push(option[`pro${index}`] || '');
  for (let index = 0; index < Number(option?.consCount || 0); index++) cons.push(option[`con${index}`] || '');
  return { ...option, segments, pros: pros.filter(Boolean), cons: cons.filter(Boolean) };
}

export function optionCostRecord(option) {
  return {
    amount: option?.costAmount ?? null,
    basis: [STORED.basis.person, 'person'].includes(option?.costBasis) ? 'person' : 'total',
  };
}

export function compactContext(text) {
  return String(text || '').split('\n').map(line => line.trim()).filter(Boolean).join(' · ');
}

export function usablePhoto(photo) {
  return typeof photo === 'string'
    && /^data:image\/(jpeg|png|webp);base64,/.test(photo)
    && !photo.toLowerCase().includes('truncated');
}

// The credit line of one photo: its author and licence first, so a narrow card shows them before the title and site.
// A photo with no source of its own says where it is kept; its source is never made up. The fixed edit mode says "trip folder",
// not "trip file": a phone or web person cannot open the file.
export function photoCredit(photo, fixed = false, locale = 'en') {
  if (!photo?.sourceTitle && !photo?.sourceNote) {
    if (locale === 'ko') return shareText(fixed ? 'photoFromFolder' : 'photoFromFile');
    return fixed ? 'Photo from the trip folder' : 'Photo from the trip file';
  }
  return [photo.sourceNote, photo.sourceTitle, photo.sourceSite].filter(Boolean).join(' · ');
}

// The travel chip of a stop: the mode and minutes stored on the stop itself, which is the leg into that stop.
function travelChip(stop, locale = 'en') {
  const leg = stop.leg;
  if (!leg) return '';
  const mode = locale === 'ko' ? shareLabel('mode', leg.mode) : labelFor('mode', leg.mode);
  const minutes = locale === 'ko' ? ` ${shareText('minutes', { n: leg.minutes })}` : ` ${leg.minutes} min`;
  return `<span class="car" style="--leg-color:${modeColor(mode)}">${esc(mode)}${leg.minutes ? minutes : ''}</span>`;
}

// The Stays, Before and Next rows of a stop's detail. A leg is stored on the stop it arrives at, so the Before row shows
// this stop's own leg (from the Before stop to here) and the Next row shows the next stop's leg (from here to it).
export function neighbourFacts(stop, day, locale = 'en') {
  const stops = day?.stops || [];
  const index = stops.findIndex(item => item.key === stop.key);
  const previous = index > 0 ? stops[index - 1] : null;
  const next = index >= 0 && index < stops.length - 1 ? stops[index + 1] : null;
  const rows = [];
  const korean = locale === 'ko';
  const staysValue = korean ? shareText('staysValue', { n: stop.duration }) : `${stop.duration} min`;
  if (next) {
    const gap = next.start - stop.start - stop.duration - (Number(next.leg?.minutes) || 0);
    const spare = gap > 0 ? ` · ${korean ? shareText('spareBeforeLeaving', { n: gap }) : `${gap} min spare before leaving`}` : '';
    const short = gap < 0 ? ` · <span class="short">${korean ? shareText('shortBy', { n: -gap }) : `${-gap} min short`}</span>` : '';
    rows.push(`<div><span class="k">${esc(korean ? shareText('stays') : 'Stays')}</span><span class="v"><b>${esc(staysValue)}</b>${spare}${short}</span></div>`);
  } else if (stop.duration) {
    rows.push(`<div><span class="k">${esc(korean ? shareText('stays') : 'Stays')}</span><span class="v"><b>${esc(staysValue)}</b></span></div>`);
  }
  if (previous) rows.push(`<button type="button" data-action="select-stop" data-key="${esc(previous.key)}" data-date="${esc(day.date)}"><span class="k">${esc(korean ? shareText('before') : 'Before')}</span><span class="v">${travelChip(stop, locale)}${esc(korean ? shareTime(previous.start) : formatTime(previous.start))} ${esc(previous.name)}</span></button>`);
  if (next) rows.push(`<button type="button" data-action="select-stop" data-key="${esc(next.key)}" data-date="${esc(day.date)}"><span class="k">${esc(korean ? shareText('next') : 'Next')}</span><span class="v">${travelChip(next, locale)}${esc(korean ? shareTime(next.start) : formatTime(next.start))} ${esc(next.name)}</span></button>`);
  return rows.join('');
}

// The focus request the screen has not applied yet. The engine stamps every explicit load focus with its own token, and
// the screen applies each token once. A redraw, a write or a Refresh carries an old token or none, so it never reopens
// the schedule over a mode the person chose since.
export function pendingFocus(trip, appliedRequest) {
  const focus = trip?.focus;
  if (!focus?.request || focus.request === appliedRequest) return null;
  return { key: focus.key, request: focus.request };
}

// Photo reads on the screen. A photo is read once per trip version. A read that failed stays failed for that version,
// so a redraw never asks for the same photo again. The person asks again with "Try again" or Refresh. A new trip
// version is a new key, so its photos are read once each.
export function createPhotoReads({ readyLimit = 80, failureLimit = 200 } = {}) {
  const ready = new Map();
  const failed = new Map();
  const reading = new Set();
  const trim = (map, limit) => {
    while (map.size > limit) map.delete(map.keys().next().value);
  };
  const lookup = key => {
    if (failed.has(key)) return { status: 'error', error: failed.get(key) };
    if (ready.has(key)) return { status: 'ready', ...ready.get(key) };
    if (reading.has(key)) return { status: 'loading' };
    return null;
  };
  return {
    lookup,
    // True when the caller should start a read now. False when the photo is ready, failed or already being read.
    startRead(key) {
      if (lookup(key)) return false;
      reading.add(key);
      return true;
    },
    finishRead(key, { image, caption, error } = {}) {
      reading.delete(key);
      if (image) {
        ready.set(key, { image, caption: caption || '' });
        trim(ready, readyLimit);
      } else {
        failed.set(key, error || 'PHOTO_UNAVAILABLE');
        trim(failed, failureLimit);
      }
    },
    retry(key) {
      failed.delete(key);
    },
    forgetFailures() {
      failed.clear();
    },
  };
}

// ---------- packing list ----------

// Groups appear in the order their first item appears in the file. Items without a group form the '' group, shown as "Other".
export function packingGroups(checklist) {
  const order = [];
  for (const item of checklist) {
    const name = item.group || '';
    if (!order.includes(name)) order.push(name);
  }
  return order.map(name => ({
    name,
    items: checklist.map((item, index) => ({ ...item, index })).filter(item => (item.group || '') === name),
  }));
}

// A group's bulk check covers every item of the group, including the ones a filter hides.
export function groupCheckState(checklist, groupName) {
  const members = checklist.filter(item => (item.group || '') === groupName);
  const done = members.filter(item => item.checked).length;
  return { total: members.length, done, allChecked: members.length > 0 && done === members.length };
}

// The whole list with every item of the group set to `checked`. Other items and all of their fields stay as they are.
export function setGroupChecked(checklist, groupName, checked) {
  return checklist.map(item => ((item.group || '') === groupName ? { ...item, checked } : item));
}

// The bulk button's text. A filter is on: the count says how many items the press changes, not how many are shown.
export function groupCheckLabel({ total, allChecked }, filtered) {
  const verb = allChecked ? 'Uncheck all' : 'Check all';
  return filtered ? `${verb} ${total}` : verb;
}

// The same limits the engine enforces (lib/document.mjs): 20 characters per group name, 10 named groups.
const GROUP_NAME_LIMIT = 20;
const GROUP_LIMIT = 10;

// The write shape of set_checklist. Read-only fields (stopName, linkLost) and empty values are left out.
export function checklistInput(list) {
  return list.map(item => {
    const entry = { text: item.text, checked: item.checked === true };
    if (item.group) entry.group = item.group;
    if (item.owner) entry.owner = item.owner;
    if (item.mart) entry.mart = true;
    if (item.stopKey) entry.stopKey = item.stopKey;
    return entry;
  });
}

// The item with its group set to `name`, or with no group field when `name` is '' (the ungrouped list).
function withGroup(item, name) {
  const { group, ...rest } = item;
  return name ? { ...rest, group: name } : rest;
}

// Groups in their order, each group's items in theirs, every group kept together. Copies in read_plan shape, without the index.
function flatten(groups) {
  return groups.flatMap(group => group.items.map(({ index, ...item }) => withGroup(item, group.name)));
}

// The list as the screen shows it. Saving this order makes every group contiguous in the file.
export function displayOrder(checklist) {
  return flatten(packingGroups(checklist));
}

// Moves one item to `toPosition` inside group `toGroup` ('' = the ungrouped list). The position counts the group's items
// without the moved one. A group that loses its last item disappears, because groups are read from the items.
export function moveItem(checklist, fromIndex, toGroup, toPosition) {
  const source = checklist[fromIndex];
  if (!source) return displayOrder(checklist);
  const groups = packingGroups(checklist).map(group => ({ name: group.name, items: group.items.filter(item => item.index !== fromIndex) }));
  let target = groups.find(group => group.name === toGroup);
  if (!target) {
    target = { name: toGroup, items: [] };
    groups.push(target);
  }
  target.items.splice(Math.min(Math.max(toPosition, 0), target.items.length), 0, { ...source });
  return flatten(groups.filter(group => group.items.length));
}

// Moves a whole group so that it sits at `toIndex` among the groups (0 is the first).
export function moveGroup(checklist, groupName, toIndex) {
  const groups = packingGroups(checklist);
  const from = groups.findIndex(group => group.name === groupName);
  if (from < 0) return displayOrder(checklist);
  const [moved] = groups.splice(from, 1);
  groups.splice(Math.min(Math.max(toIndex, 0), groups.length), 0, moved);
  return flatten(groups);
}

// Renames a group in place: every item of the group gets the new name, including items a filter hides. Nothing moves.
export function renameGroup(checklist, from, to) {
  return checklist.map(item => ((item.group || '') === from ? withGroup(item, to) : { ...item }));
}

// Why `to` cannot be the name of group `from`, or null when it can. Keeping the same name is not a problem.
export function groupRenameProblem(checklist, from, to) {
  const name = to.trim();
  if (!name) return 'empty';
  if (name.length > GROUP_NAME_LIMIT) return 'too-long';
  const names = packingGroups(checklist).map(group => group.name);
  if (name !== from && names.includes(name)) return 'duplicate';
  if (!from && names.filter(Boolean).length >= GROUP_LIMIT) return 'limit';
  return null;
}

// Where one step up (-1) or down (+1) takes an item inside its own group, or null at the edge of the group (nothing to write).
export function stepItem(checklist, index, delta) {
  const group = packingGroups(checklist).find(entry => entry.items.some(item => item.index === index));
  if (!group) return null;
  const position = group.items.findIndex(item => item.index === index) + delta;
  if (position < 0 || position >= group.items.length) return null;
  return { group: group.name, position };
}

// The group position one step up or down, or null at the edge of the list.
export function stepGroup(checklist, groupName, delta) {
  const names = packingGroups(checklist).map(group => group.name);
  const from = names.indexOf(groupName);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= names.length) return null;
  return to;
}

// ---------- settlement screen: copy and form helpers ----------

// Fills a SETTLE_COPY template: {name} is replaced by its value, and the text is never read as HTML.
function fill(template, values) {
  return template.replace(/\{(\w+)\}/g, (match, key) => (Object.hasOwn(values, key) ? String(values[key]) : match));
}

// The copy table of the person's language (the App's locale is ko or en).
const copyFor = locale => SETTLE_COPY[locale === 'ko' ? 'ko' : 'en'];

// A won amount in the person's language, from the SETTLE_COPY money template. Used by the copy text and the screen alike.
export function wonText(value, locale) {
  const amount = Math.round(Number(value) || 0).toLocaleString('en-US');
  return fill(copyFor(locale).money, { amount });
}

// The most cost lines the group-chat message lists. Past it the list is cut, and the last line says how many were left out.
export const MESSAGE_COST_LIMIT = 100;

// The plain-text message for the group chat: the copy button and its preview both use it. It reads like a receipt: who paid
// what, then the total, the won left over, the shares, the costs left out and the transfers last. Blocks are separated by an
// empty line. Names and the title are text only, never HTML.
export function settleMessage({ title, settlement: money, locale }) {
  const copy = copyFor(locale);
  const amount = value => wonText(value, locale);
  const names = list => list.join('·');
  const costLine = row => fill(copy.item, { name: row.name, amount: amount(row.amount) })
    + (row.splitAmong ? fill(copy.split, { names: names(row.splitAmong) }) : '');
  // Cost lines are listed in the order they are written below; the ones past the limit are not listed.
  let room = MESSAGE_COST_LIMIT;
  const take = list => {
    const kept = list.slice(0, room);
    room -= kept.length;
    return kept;
  };

  const blocks = [[fill(copy.heading, { title })]];
  for (const person of money.people) {
    const own = take(money.items.filter(row => row.paidBy === person.name));
    blocks.push([fill(copy.paid, { name: person.name, amount: amount(person.paid) }), ...own.map(costLine)]);
  }

  const summary = [money.even
    ? fill(copy.total, { total: amount(money.total), people: money.people.length, each: amount(money.average) })
    : fill(copy.totalAverage, { total: amount(money.total), people: money.people.length, each: amount(money.average) })];
  // Each person who got a won over gets exactly one, so the count of won is the count of names.
  if (money.extraWon.length) summary.push(fill(copy.extra, { amount: amount(money.extraWon.length), names: names(money.extraWon) }));
  if (!money.even) summary.push(fill(copy.shares, { list: money.people.map(person => fill(copy.pair, { name: person.name, amount: amount(person.share) })).join(' · ') }));
  blocks.push(summary);

  const left = take(money.unsettled);
  if (left.length) blocks.push([copy.leftOut, ...left.map(costLine)]);

  const send = [copy.toSend];
  if (money.transfers.length) {
    for (const transfer of money.transfers) {
      send.push(fill(copy.transfer, { from: transfer.from, to: transfer.to, amount: amount(transfer.amount) }) + (transfer.sent ? copy.sent : ''));
    }
  } else {
    send.push(copy.none);
  }
  blocks.push(send);

  const hidden = money.items.length + money.unsettled.length - (MESSAGE_COST_LIMIT - room);
  if (hidden > 0) blocks.push([fill(copy.more, { count: hidden })]);
  return blocks.map(block => block.join('\n')).join('\n\n');
}

// The traveler list a cost is shared with after one name is toggled. Everyone is the default (no list). Returns null when that
// would leave nobody. The result keeps the traveler list order, and the full list is what the App then stores as no list.
export function toggleSplitList(current, roster, name) {
  const shares = current ?? roster;
  const next = shares.includes(name)
    ? roster.filter(person => person !== name && shares.includes(person))
    : roster.filter(person => person === name || shares.includes(person));
  return next.length ? next : null;
}

// A whole won amount typed into a field: commas, spaces and the ₩ sign are ignored. 1 to 100,000,000 only; otherwise null.
export function parseWon(text) {
  const digits = String(text ?? '').replace(/[,\s\u20a9]/g, '');
  if (!/^\d+$/.test(digits)) return null;
  const amount = Number(digits);
  return amount >= 1 && amount <= 100000000 ? amount : null;
}

// The add row of one person: the name must not be blank, and the amount must be a whole won amount. The problem names the field.
export function expenseDraft(name, amountText) {
  const text = String(name ?? '').trim();
  if (!text) return { problem: 'name' };
  const amount = parseWon(amountText);
  if (amount == null) return { problem: 'amount' };
  return { name: text, amount };
}

// Why the settlement is not shown, in English. The code is the settlement's `reason`.
export const SETTLE_REASONS = Object.freeze({
  PEOPLE_UNNAMED: 'Settlement needs every traveler to have a name. Name the travelers under Trip details.',
  PEOPLE_FEW: 'Settlement needs at least two named travelers.',
});
