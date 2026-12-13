// Language guard for text the screen shows as product guidance.
//
// Parser diagnostics and raw connection errors can quote stored Korean tokens or other implementation text.
// They are diagnostics, not product copy. Guidance shown to the user must pass `isDisplaySafeText`;
// anything that does not is replaced by a fixed English message instead of being shown or translated.

export const GENERIC_READ_REASON = 'The document format could not be read.';

// Printable ASCII, the dashes, curly quotes, and ellipsis of the general punctuation block, and the few
// symbols the English copy uses (± · → and the lock marker).
const DISPLAY_SAFE = /^[\x20-\x7E\u{B1}\u{B7}\u{2010}-\u{2027}\u{2192}\u{1F512}]+$/u;

export function isDisplaySafeText(value, maxLength = 300) {
  return typeof value === 'string' && value.trim() !== '' && value.length <= maxLength && DISPLAY_SAFE.test(value);
}

// A parse failure explanation that is safe to show, or the generic English one.
export function safeReadReason(value) {
  return isDisplaySafeText(value) ? value.trim() : GENERIC_READ_REASON;
}
