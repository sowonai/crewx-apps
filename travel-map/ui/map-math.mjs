import { STORED } from '../lib/contract.mjs';

// Pure geometry for the map view: Web Mercator tiles, fitting the stops, and the travel labels between them.
// Nothing here estimates a route or a time. Minutes shown on the map are the ones the plan file already holds.

export const TILE_SIZE = 256;
export const MIN_ZOOM = 3;
export const MAX_ZOOM = 18;
export const MAX_TILES_PER_VIEW = 36;

export function worldPoint(lat, lng, zoom) {
  const scale = TILE_SIZE * 2 ** zoom;
  const radians = lat * Math.PI / 180;
  return [
    (lng + 180) / 360 * scale,
    (1 - Math.log(Math.tan(radians) + 1 / Math.cos(radians)) / Math.PI) / 2 * scale,
  ];
}

export function latLngOf(x, y, zoom) {
  const scale = TILE_SIZE * 2 ** zoom;
  return [
    Math.atan(Math.sinh(Math.PI * (1 - 2 * y / scale))) * 180 / Math.PI,
    x / scale * 360 - 180,
  ];
}

// Tile keys covering a viewport whose centre is at world point (cx, cy). Wraps around the antimeridian and
// returns null when the view would need more than MAX_TILES_PER_VIEW tiles (the caller then shows the sketch).
export function tileKeysForView(cx, cy, zoom, width, height) {
  const count = 2 ** zoom;
  const left = cx - width / 2;
  const top = cy - height / 2;
  const x0 = Math.floor(left / TILE_SIZE);
  const x1 = Math.floor((left + width) / TILE_SIZE);
  const y0 = Math.max(0, Math.floor(top / TILE_SIZE));
  const y1 = Math.min(count - 1, Math.floor((top + height) / TILE_SIZE));
  const columns = x1 - x0 + 1;
  const rows = y1 - y0 + 1;
  if (columns * rows > MAX_TILES_PER_VIEW || rows <= 0) return null;
  const keys = [];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const wrapped = ((x % count) + count) % count;
      keys.push({ z: zoom, x: wrapped, y, left: Math.round(x * TILE_SIZE - left), top: Math.round(y * TILE_SIZE - top) });
    }
  }
  return keys;
}

// Largest zoom at which every point fits inside the padded viewport. Returns the zoom and the centre world point.
export function fitView(points, width, height, { pad = 56, fallback = [37.68, 127.04], fallbackZoom = 11 } = {}) {
  if (!points.length) {
    const [x, y] = worldPoint(fallback[0], fallback[1], fallbackZoom);
    return { zoom: fallbackZoom, cx: x, cy: y };
  }
  for (let zoom = MAX_ZOOM; zoom >= MIN_ZOOM; zoom--) {
    const xy = points.map(([lat, lng]) => worldPoint(lat, lng, zoom));
    const xs = xy.map(item => item[0]);
    const ys = xy.map(item => item[1]);
    const spanX = Math.max(...xs) - Math.min(...xs);
    const spanY = Math.max(...ys) - Math.min(...ys);
    if (spanX <= width - pad * 2 && spanY <= height - pad * 2) {
      return { zoom, cx: (Math.max(...xs) + Math.min(...xs)) / 2, cy: (Math.max(...ys) + Math.min(...ys)) / 2 };
    }
  }
  const [x, y] = worldPoint(points[0][0], points[0][1], MIN_ZOOM);
  return { zoom: MIN_ZOOM, cx: x, cy: y };
}

// The label between two neighbouring stops: the travel line of the later stop as the plan writes it.
// No travel line means no label. The minutes are never computed.
export function legLabel(leg, formatMinutes = value => `${value} min`, fallbackMode = 'Travel') {
  if (!leg) return null;
  const minutes = Number(leg.minutes) || 0;
  const text = `${leg.mode || fallbackMode}${minutes ? ` ${formatMinutes(minutes)}` : ''}`;
  return { text, minutes, mode: leg.mode || '' };
}

// Segments between consecutive stops of one day. A flight splits the day. A stop without coordinates between two
// located stops makes a dashed segment with no label, because the minutes belong to the two legs around it.
export function daySegments(stops, formatMinutes, fallbackMode = 'Travel') {
  const segments = [];
  let previous = null;
  let skipped = false;
  for (const stop of stops) {
    if (stop.kind === STORED.kind.flight || stop.flight) {
      previous = null;
      skipped = false;
      continue;
    }
    if (!hasPoint(stop)) {
      skipped = previous !== null;
      continue;
    }
    if (previous) {
      segments.push({
        from: previous.key,
        to: stop.key,
        dashed: skipped,
        label: skipped ? null : legLabel(stop.leg, formatMinutes, fallbackMode),
      });
    }
    previous = stop;
    skipped = false;
  }
  return segments;
}

export function hasPoint(stop) {
  return Number.isFinite(stop?.lat) && Number.isFinite(stop?.lng);
}

// The minus sign is "-" or the Unicode minus "−" (U+2212), which a keyboard or a pasted page may give.
const NUMBER = '(?:-|\\u2212)?\\d{1,3}\\.\\d+';
// The first "lat, lng" pair of decimal numbers in the text: a typed pair, or the pair inside a pasted map link. Both numbers need
// a decimal point, so a link's zoom or a date does not pass for a place. Null when there is no such pair or it is out of range.
const LAT_LNG_PAIR = new RegExp(`(?<![\\d.])(${NUMBER})\\s*,\\s*(${NUMBER})(?![\\d.])`);
// A Google Maps link gives the pin's own coordinates after !3d and !4d; the pair in the @ part is the centre of the view. The pin pair
// decides when the link has one.
const PIN_PAIR = new RegExp(`!3d(${NUMBER})!4d(${NUMBER})`);
export function parseLatLng(text) {
  const source = String(text ?? '');
  const match = PIN_PAIR.exec(source) || LAT_LNG_PAIR.exec(source);
  if (!match) return null;
  const lat = Number(match[1].replace('−', '-'));
  const lng = Number(match[2].replace('−', '-'));
  return lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 ? [lat, lng] : null;
}

// Simple sketch projection used when no tiles can be shown: the same points, inside an SVG box. `bottom` keeps the stops that
// far above the box's lower edge, for a note or notice drawn there.
export function sketchProjection(points, width, height, pad = 34, bottom = pad) {
  const lats = points.map(item => item.lat);
  const lngs = points.map(item => item.lng);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs);
  const maxLng = Math.max(...lngs);
  const x = lng => (maxLng === minLng ? width / 2 : pad + (lng - minLng) / (maxLng - minLng) * (width - pad * 2));
  const y = lat => (maxLat === minLat ? (pad + height - bottom) / 2 : height - bottom - (lat - minLat) / (maxLat - minLat) * (height - bottom - pad));
  return points.map(item => ({ key: item.key, x: x(item.lng), y: y(item.lat) }));
}
