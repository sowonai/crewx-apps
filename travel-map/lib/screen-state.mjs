import { parseDocument } from './document.mjs';
import { checklistProgress, photoEntries, settlement, settlementLine, summary } from './plan.mjs';

// Pure screen-state builders: no node: imports, so the App's view mode can run them in the browser. The server's load
// action (lib/engine.mjs) and the view mode build the same trip from the same parsed document.

function projectOption(option) {
  const projected = {
    id: option.id,
    mode: option.mode,
    minutes: option.minutes,
    costAmount: option.cost?.amount ?? null,
    costBasis: option.cost?.basis ?? 'total',
    costCategory: option.cost?.category ?? '이동',
    segmentCount: option.segments.length,
    prosCount: option.pros.length,
    consCount: option.cons.length,
    why: option.why,
    unavailable: option.unavailable,
    picked: option.picked,
  };
  for (const [index, segment] of option.segments.entries()) {
    projected[`segment${index}Mode`] = segment.mode;
    projected[`segment${index}Minutes`] = segment.minutes;
  }
  for (const [index, value] of option.pros.entries()) projected[`pro${index}`] = value;
  for (const [index, value] of option.cons.entries()) projected[`con${index}`] = value;
  return projected;
}

function projectTrip(trip) {
  const projectStop = stop => ({ ...stop, options: stop.options.map(projectOption) });
  return {
    ...trip,
    days: trip.days.map(day => ({ ...day, stops: day.stops.map(projectStop) })),
    extras: trip.extras.map(projectStop),
  };
}

// The parsed trip as the screen gets it: options flattened, plus the agent summary the chat reads. `focus` is the stop key
// of an explicit load focus, or null.
export function screenTrip(parsedTrip, focus) {
  const trip = projectTrip(parsedTrip);
  const keyIndex = [...trip.extras.map(stop => ({ key: stop.key, name: stop.name, date: null, booking: true })), ...trip.days.flatMap(day => day.stops.map(stop => ({ key: stop.key, name: stop.name, date: day.date })))];
  const progress = checklistProgress(trip);
  const money = summary(trip);
  // The one settlement every reader gets: the screen's settle view, read_plan and the agent summary.
  trip.settlement = settlement(trip);
  trip.agentSummary = { keys: keyIndex.slice(0, 8), omittedKeys: Math.max(0, keyIndex.length - 8), draft: trip.draft, noteCount: trip.notes.length, checklistCount: trip.checklist.length, checklistDone: progress.done, locatedCount: [...trip.extras, ...trip.days.flatMap(day => day.stops)].filter(stop => stop.lat != null).length, photoCount: photoEntries(trip).length, paidTotal: money.paidTotal, unpaidTotal: money.unpaidTotal, payers: money.payers, settlement: settlementLine(trip.settlement), readAction: 'read_plan', tripId: trip.id, version: trip.version, stopCount: trip.days.reduce((n, day) => n + day.stops.length, 0), bookingCount: trip.extras.length, selected: focus ? keyIndex.find(stop => stop.key === focus) ?? null : null, instruction: 'Call read_plan before edits. Copy key; never use a time or index as key. edit_stop also accepts exact stopName and optional date.' };
  return trip;
}

// The screen state of one trip document, for the view mode: the text crewx_files_read returned and its version. It is the
// state the load action gives for that trip, with an empty trip list, so no trip switcher is offered. Throws the parser's
// DOCUMENT_UNREADABLE error when the document cannot be read.
export function viewScreenState(text, tripId, version) {
  const parsed = parseDocument(text, tripId);
  parsed.trip.version = version;
  parsed.trip.focus = null;
  const trip = screenTrip(parsed.trip, null);
  return { trips: [], selectedId: tripId, trip, readOnly: trip.format > 1, errorCode: null, readError: null };
}
