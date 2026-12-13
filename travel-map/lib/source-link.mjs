// A photo's source link as the App state and the results carry it: the https address, base64url-encoded, so that
// no plain web address is ever a text value of the state (the runner refuses those). The screen decodes it only when
// the person presses Original. Shared by the backend and the screen, so it uses no Node-only API.

// The five source fields of one photo. They are flat scalars on purpose: the runner refuses any value nested
// deeper than eight levels (`trip.days[].stops[].photos[].source.title` is nine), so a source object would fail.
export const PHOTO_SOURCE_KEYS = Object.freeze(['sourceTitle', 'sourceNote', 'sourceSite', 'sourceLinkEncoded', 'sourceChecked']);

// The rule for the decoded address: https, no user name or password, no spaces, brackets or parentheses, 512 characters at most.
export function isSafeSourceLink(link) {
  if (typeof link !== 'string' || link.length > 512 || !/^https:\/\/[^\s()[\]]+$/.test(link)) return false;
  try {
    const parsed = new URL(link);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export function encodeSourceLink(link) {
  const bytes = new TextEncoder().encode(link);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Returns the address, or null when the value is not an encoded safe https address.
export function decodeSourceLink(encoded) {
  if (typeof encoded !== 'string' || !/^[A-Za-z0-9_-]{1,700}$/.test(encoded) || encoded.length % 4 === 1) return null;
  try {
    const base64 = encoded.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(encoded.length / 4) * 4, '=');
    const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
    const link = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return isSafeSourceLink(link) ? link : null;
  } catch {
    return null;
  }
}

// The five flat source fields of a photo; a photo without a source gets null in each of them, so every photo has the same shape.
export function photoSourceFields(source) {
  if (!source) return Object.fromEntries(PHOTO_SOURCE_KEYS.map(key => [key, null]));
  return {
    sourceTitle: source.title,
    sourceNote: source.summary,
    sourceSite: source.site,
    sourceLinkEncoded: encodeSourceLink(source.href),
    sourceChecked: source.checked || null,
  };
}

// The same five fields read back from a stored photo (state or result), with null for any that is missing.
export function photoSource(photo) {
  return Object.fromEntries(PHOTO_SOURCE_KEYS.map(key => [key, photo?.[key] ?? null]));
}
