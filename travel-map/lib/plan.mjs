import { STORED } from './contract.mjs';
import { nameKey } from './document.mjs';
import { photoSource } from './source-link.mjs';

const FLIGHT = STORED.kind.flight;
const HOME = STORED.kind.home;

export function partySize(trip) {
  return Number.isInteger(trip?.partySize) && trip.partySize > 0 ? trip.partySize : Math.max(1, Array.isArray(trip?.companions) ? trip.companions.length : 0);
}

export function costValue(cost, trip) {
  if (!cost || cost.amount == null) return null;
  return cost.basis === 'person' ? cost.amount * partySize(trip) : cost.amount;
}

function effectiveCost(stop, trip) {
  if (stop.cost) return stop.cost;
  if (stop.kind === FLIGHT && trip.budget.flight) {
    return { amount: null, basis: 'total', category: STORED.category.flight };
  }
  return null;
}

export function summary(trip) {
  const byCategory = {};
  const byDay = {};
  const missingList = [];
  // Who already paid: the summed amounts of the stops and bookings with a paid-by line, by name. Only a cost above zero
  // counts, and a travel line never has a payer, so it always stays unpaid.
  const payers = new Map();
  let total = 0;
  let paidTotal = 0;
  const add = (category, value, paidBy = null) => {
    byCategory[category] = (byCategory[category] || 0) + value;
    total += value;
    const payer = typeof paidBy === 'string' ? paidBy.trim() : '';
    if (payer && value > 0) {
      paidTotal += value;
      payers.set(payer, (payers.get(payer) || 0) + value);
    }
  };

  for (const extra of trip.extras || []) {
    if (!extra.cost) continue;
    const amount = costValue(extra.cost, trip);
    if (amount == null) missingList.push({ key: extra.key, name: extra.name });
    else add(extra.cost.category || STORED.category.lodging, amount, extra.paidBy);
  }

  for (const day of trip.days || []) {
    let dayTotal = 0;
    let dayMissing = 0;
    for (const stop of day.stops || []) {
      const legAmount = costValue(stop.leg?.cost, trip);
      if (legAmount != null) {
        add(STORED.category.transit, legAmount);
        dayTotal += legAmount;
      }
      if (stop.kind === FLIGHT && !trip.budget.flight) continue;
      const cost = effectiveCost(stop, trip);
      if (!cost) continue;
      const amount = costValue(cost, trip);
      if (amount == null) {
        dayMissing++;
        missingList.push({ key: stop.key, name: stop.name, date: day.date });
      } else {
        add(cost.category || STORED.category.other, amount, stop.paidBy);
        dayTotal += amount;
      }
    }
    byDay[day.date] = { total: dayTotal, missing: dayMissing };
  }

  const budget = trip.budget?.amount == null
    ? null
    : (trip.budget.basis === 'person' ? trip.budget.amount * partySize(trip) : trip.budget.amount);
  return {
    total,
    missing: missingList.length,
    missingList,
    byCategory,
    byDay,
    budget,
    balance: budget == null ? null : budget - total,
    paidTotal,
    unpaidTotal: total - paidTotal,
    // The total shared equally over the party, in whole won.
    perPerson: Math.round(total / partySize(trip)),
    // In the order the trip lists them: bookings first, then each day's stops. The App writes bookings before the dates.
    payers: [...payers].map(([name, amount]) => ({ name, amount })),
  };
}

export function dayIssues(stops) {
  const result = {};
  for (let i = 1; i < (stops || []).length; i++) {
    const previous = stops[i - 1];
    const stop = stops[i];
    const need = previous.start + previous.duration + (stop.leg?.minutes || 0);
    if (stop.start < need) result[stop.key] = { short: need - stop.start };
    else if (stop.start - need >= 30) {
      result[stop.key] = {
        wait: stop.start - need,
        beforeLock: !!stop.lock,
        afterRest: previous.kind === STORED.kind.rest,
      };
    }
  }
  return result;
}

export function warnings(trip) {
  const result = [];
  for (let dayIndex = 0; dayIndex < (trip.days || []).length; dayIndex++) {
    const stops = trip.days[dayIndex].stops || [];
    const issues = dayIssues(stops);
    for (let i = 0; i < stops.length; i++) {
      const stop = stops[i];
      const previous = stops[i - 1];
      if (issues[stop.key]?.short && stop.lock && previous?.lock) {
        result.push(`There is not enough time between 🔒 ${previous.name} and 🔒 ${stop.name}. Unlock or move one of them.`);
      }
      if (dayIndex > 0 && ![STORED.kind.flight, STORED.kind.airport, STORED.kind.home].includes(stop.kind) && stop.start + stop.duration > 23 * 60) {
        result.push(`“${stop.name}” ends at ${clockPhrase(stop.start + stop.duration)}. Choose whether to remove or shorten it. It is never removed automatically.`);
      }
    }
  }
  return result;
}

const NEXT_DAY = 'Next day ';

// "00:30 the next day" reads better inside a sentence than the list label "Next day 00:30".
function clockPhrase(minutes) {
  const text = formatTime(minutes);
  return text.startsWith(NEXT_DAY) ? `${text.slice(NEXT_DAY.length)} the next day` : text;
}

export function formatTime(minutes) {
  const day = Math.floor(minutes / 1440);
  const within = ((minutes % 1440) + 1440) % 1440;
  const hour = String(Math.floor(within / 60)).padStart(2, '0');
  const minute = String(within % 60).padStart(2, '0');
  return `${day ? NEXT_DAY : ''}${hour}:${minute}`;
}

export function doorToDoorDetails(trip, date) {
  const day = (trip.days || []).find(item => item.date === date);
  const stops = day?.stops || [];
  const homeIndex = stops.findIndex(stop => stop.kind === HOME);
  if (homeIndex < 0) return null;
  const going = homeIndex === 0;
  const fromIndex = going ? 0 : Math.max(0, stops.findIndex(stop => stop.kind === STORED.kind.airport));
  let endIndex = homeIndex;
  if (going) {
    endIndex = stops.findIndex((stop, index) => index > homeIndex && stop.kind === STORED.kind.lodging);
    if (endIndex < 0) endIndex = stops.length - 1;
  }
  const part = stops.slice(fromIndex, endIndex + 1);
  if (!part.length) return null;

  const shift = part.reduce((sum, stop) => sum + (stop.flight?.tzMinutes || 0), 0);
  const minutes = part.at(-1).start - part[0].start - shift;
  const transportCost = part.slice(1).reduce((sum, stop) => {
    if (stop.kind === FLIGHT) return sum;
    return sum + (costValue(stop.leg?.cost, trip) || 0);
  }, 0);
  const transportMinutes = part.slice(1).reduce((sum, stop) => (
    stop.kind === FLIGHT ? sum : sum + (stop.leg?.minutes || 0)
  ), 0);
  const flightMinutes = part.reduce((sum, stop) => (
    sum + (stop.flight ? stop.duration - (stop.flight.tzMinutes || 0) : 0)
  ), 0);
  const waitingMinutes = Math.max(0, minutes - transportMinutes - flightMinutes);
  const segments = [
    { kind: 'transport', minutes: transportMinutes },
    { kind: 'waiting', minutes: waitingMinutes },
    { kind: 'flight', minutes: flightMinutes },
  ].map(segment => ({
    ...segment,
    percent: minutes > 0 ? (segment.minutes / minutes) * 100 : 0,
  }));
  const steps = part.map(stop => ({
    name: stop.name,
    kind: stop.kind,
    start: stop.start,
    leg: stop.leg ? { mode: stop.leg.mode, minutes: stop.leg.minutes || 0 } : null,
  }));
  return {
    direction: going ? 'outbound' : 'return',
    minutes,
    transportCost,
    transportMinutes,
    flightMinutes,
    waitingMinutes,
    segments,
    steps,
  };
}

export function doorToDoor(trip, date) {
  const details = doorToDoorDetails(trip, date);
  if (!details) return null;
  return {
    direction: details.direction,
    minutes: details.minutes,
    transportCost: details.transportCost,
  };
}

export function transitWindow(day, stop, option) {
  const stops = day?.stops || [];
  const index = stops.findIndex(item => item.key === stop?.key);
  if (index < 0 || !Number.isInteger(option?.minutes)) return null;
  if (stop.kind === STORED.kind.airport && index > 0 && stops[index - 1].kind === HOME) {
    return {
      direction: 'outbound',
      departure: stop.start - option.minutes,
      arrival: stop.start,
    };
  }
  if (stop.kind === HOME && index > 0 && stops[index - 1].kind === STORED.kind.airport) {
    const departure = stops[index - 1].start + (stops[index - 1].duration || 0);
    return { direction: 'return', departure, arrival: departure + option.minutes };
  }
  return null;
}

export function moveStops(stops, fromIndex, toIndex) {
  if (!Array.isArray(stops) || fromIndex < 0 || fromIndex >= stops.length || toIndex < 0 || toIndex >= stops.length) {
    return { error: 'VALUE_INVALID' };
  }
  if (fromIndex === toIndex) return { stops: structuredClone(stops) };
  const before = stops.map(stop => stop.key);
  const next = structuredClone(stops);
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  const firstStart = stops[0]?.start || 0;
  let cursor = null;
  for (let index = 0; index < next.length; index++) {
    const stop = next[index];
    const travel = index === 0 ? 0 : (stop.leg?.minutes || 0);
    let start = index === 0 ? (stop.lock ? stop.start : firstStart) : Math.ceil((cursor + travel) / 5) * 5;
    if (stop.lock) {
      if (index > 0 && cursor + travel > stop.start) return { error: 'LOCK_CONFLICT' };
      start = stop.start;
    }
    stop.start = start;
    cursor = start + (stop.duration || 0);

    const previousKey = index > 0 ? next[index - 1].key : null;
    const previousBefore = before.indexOf(stop.key) > 0 ? before[before.indexOf(stop.key) - 1] : null;
    if (index && previousBefore !== previousKey) {
      stop.leg = stop.leg
        ? { ...stop.leg, check: true }
        : { mode: STORED.mode.transit, minutes: 0, cost: null, check: true };
    }
  }
  return { stops: next };
}

// Every photo of the trip in reading order: dated stops day by day, then lodging and bookings.
export function photoEntries(trip) {
  const entries = [];
  const add = (stop, date) => {
    (stop.photos || []).forEach((photo, index) => {
      entries.push({ key: stop.key, name: stop.name, date, index, image: photo.image, caption: photo.caption || '', ...photoSource(photo), highlight: stop.highlight === true });
    });
  };
  for (const day of trip?.days || []) for (const stop of day.stops || []) add(stop, day.date);
  for (const stop of trip?.extras || []) add(stop, null);
  return entries;
}

// The cover: the first photo of the first stop marked as a highlight and having a photo; otherwise the first photo.
export function coverEntry(trip) {
  const entries = photoEntries(trip);
  return entries.find(entry => entry.highlight && entry.index === 0) || entries[0] || null;
}

export function checklistProgress(trip) {
  const items = trip?.checklist || [];
  return { done: items.filter(item => item.checked).length, total: items.length };
}

// ---------- settlement (split the cost) ----------
// Whole won only. Each person's exact share is kept as a fraction of two BigInts, so a won is never lost to rounding.
// The screen, read_plan and the agent summary all read this one function.

// The traveler list: the companions' names in file order, one per person. A name matches another when the spaces are ignored.
export function rosterOf(trip) {
  const roster = [];
  const keys = new Set();
  for (const person of trip?.companions || []) {
    const name = typeof person?.name === 'string' ? person.name.trim() : '';
    if (!name || keys.has(nameKey(name))) continue;
    keys.add(nameKey(name));
    roster.push(name);
  }
  return roster;
}

const gcd = (a, b) => {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y) [x, y] = [y, x % y];
  return x;
};
const fraction = (num, den) => {
  const divisor = gcd(num, den) || 1n;
  return { num: num / divisor, den: den / divisor };
};
const addFraction = (a, b) => fraction(a.num * b.den + b.num * a.den, a.den * b.den);
const compareFraction = (a, b) => {
  const difference = a.num * b.den - b.num * a.den;
  return difference > 0n ? 1 : difference < 0n ? -1 : 0;
};

function unavailableSettlement(reason) {
  return { available: false, reason, total: 0, average: 0, even: true, people: [], items: [], transfers: [], unsettled: [], extraWon: [], skippedTravelCost: 0 };
}

// Who owes whom. A cost above zero counts when it has a payer who is a traveler; a travel line's cost is only added up
// (skippedTravelCost) because a travel line has no payer. Each row is split equally among its share list (or everyone).
// The won left over go one each to the people with the largest fractions, then to whoever paid more, then to the earlier person
// on the list. Every balance is a whole number of won, so no transfer can carry a fraction.
export function settlement(trip) {
  const roster = rosterOf(trip);
  const named = (trip?.companions || []).filter(person => typeof person?.name === 'string' && person.name.trim()).length;
  const party = partySize(trip);
  if (party > 1 && party > named) return unavailableSettlement('PEOPLE_UNNAMED');
  if (roster.length < 2) return unavailableSettlement('PEOPLE_FEW');

  const position = new Map(roster.map((name, index) => [nameKey(name), index]));
  const count = roster.length;
  const unsettled = [];
  const rows = [];
  let skippedTravelCost = 0;
  for (const stop of [...(trip.extras || []), ...(trip.days || []).flatMap(day => day.stops || [])]) {
    const travel = costValue(stop.leg?.cost, trip);
    if (travel > 0) skippedTravelCost += travel;
    const amount = costValue(stop.cost, trip);
    if (!(amount > 0)) continue;
    const payer = typeof stop.paidBy === 'string' ? stop.paidBy.trim() : '';
    if (!payer) {
      unsettled.push({ key: stop.key, name: stop.name, amount, reason: 'NO_PAYER' });
      continue;
    }
    if (!position.has(nameKey(payer))) {
      unsettled.push({ key: stop.key, name: stop.name, amount, reason: 'PAYER_NOT_IN_PARTY' });
      continue;
    }
    // Names that are not travelers are ignored; when none is left, the cost is shared by everyone.
    const listed = Array.isArray(stop.splitAmong)
      ? [...new Set(stop.splitAmong.map(name => position.get(nameKey(name))).filter(index => index !== undefined))].sort((a, b) => a - b)
      : [];
    const members = listed.length ? listed : roster.map((_, index) => index);
    rows.push({ key: stop.key, name: stop.name, amount: BigInt(amount), payer: position.get(nameKey(payer)), members });
  }

  const paid = roster.map(() => 0n);
  const exact = roster.map(() => ({ num: 0n, den: 1n }));
  let total = 0n;
  for (const row of rows) {
    total += row.amount;
    paid[row.payer] += row.amount;
    const each = fraction(row.amount, BigInt(row.members.length));
    for (const member of row.members) exact[member] = addFraction(exact[member], each);
  }
  const floors = exact.map(value => value.num / value.den);
  const fractions = exact.map((value, index) => fraction(value.num - floors[index] * value.den, value.den));
  // The won left over: their sum is a whole number smaller than the head count, so each person gets at most one more.
  const left = total - floors.reduce((sum, value) => sum + value, 0n);
  if (left < 0n || left >= BigInt(count)) throw new Error('settlement rounding is out of range');
  const order = roster.map((_, index) => index).sort((a, b) => (
    compareFraction(fractions[b], fractions[a]) || (paid[b] > paid[a] ? 1 : paid[b] < paid[a] ? -1 : 0) || a - b
  ));
  const extra = new Set(order.slice(0, Number(left)));
  const share = floors.map((value, index) => value + (extra.has(index) ? 1n : 0n));
  const balance = roster.map((_, index) => paid[index] - share[index]);

  // Largest debtor to largest creditor, the one fully paid dropped, until nothing is left: at most count - 1 transfers.
  const byAmount = (a, b) => (b.v > a.v ? 1 : b.v < a.v ? -1 : a.index - b.index);
  const owe = roster.map((_, index) => index).filter(index => balance[index] < 0n).map(index => ({ index, v: -balance[index] })).sort(byAmount);
  const due = roster.map((_, index) => index).filter(index => balance[index] > 0n).map(index => ({ index, v: balance[index] })).sort(byAmount);
  const transfers = [];
  while (owe.length && due.length) {
    const amount = owe[0].v < due[0].v ? owe[0].v : due[0].v;
    transfers.push({ from: roster[owe[0].index], to: roster[due[0].index], amount: Number(amount) });
    owe[0].v -= amount;
    due[0].v -= amount;
    if (owe[0].v === 0n) owe.shift();
    if (due[0].v === 0n) due.shift();
  }

  const sentLines = trip.sentTransfers || [];
  return {
    available: true,
    reason: null,
    total: Number(total),
    average: Number(total / BigInt(count)),
    even: rows.every(row => row.members.length === count),
    people: roster.map((name, index) => ({ name, paid: Number(paid[index]), share: Number(share[index]), balance: Number(balance[index]) })),
    // The costs that count, in the file order (bookings first), for the receipt. splitAmong is null when everyone shares it,
    // otherwise the travelers who share it, in the traveler list order.
    items: rows.map(row => ({
      key: row.key,
      name: row.name,
      amount: Number(row.amount),
      paidBy: roster[row.payer],
      splitAmong: row.members.length === count ? null : row.members.map(index => roster[index]),
    })),
    transfers: transfers.map(item => ({
      ...item,
      sent: sentLines.some(line => line.from === item.from && line.to === item.to && line.amount === item.amount),
    })),
    unsettled,
    extraWon: roster.filter((_, index) => extra.has(index)),
    skippedTravelCost,
  };
}

// One line for the agent summary and the model context. An unavailable settlement says why.
export function settlementLine(result) {
  if (!result.available) return `Settlement: unavailable (${result.reason})`;
  const sent = result.transfers.filter(item => item.sent).length;
  const transfers = `${result.transfers.length} ${result.transfers.length === 1 ? 'transfer' : 'transfers'}`;
  return `Settlement: total ₩${result.total.toLocaleString('en-US')} · ₩${result.average.toLocaleString('en-US')} ${result.even ? 'each' : 'average each'} · ${transfers} (${sent} sent) · ${result.unsettled.length} unsettled`;
}
