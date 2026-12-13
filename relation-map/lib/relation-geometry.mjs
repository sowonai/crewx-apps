// Sizes and rectangles shared by the arrangement (`정리`), the line router and the screen. Pure, no DOM and no `node:` imports.

// Minimum card box. Titles can grow beyond two lines; the screen measures offsetWidth/offsetHeight
// after drawing and passes those unscaled boxes to routing, arrangement, fit and reveal.
export const CARD_HEIGHT = 150;
export const CARD_WIDTH_WIDE = 286;
export const CARD_WIDTH_NARROW = CARD_WIDTH_WIDE;
export const PILL_MIN_WIDTH = 30;
// `.edge-label{max-width:185px}`. At 760px and below the CSS lowers it to 130px, so an estimate for 185 is an upper bound there too.
export const PILL_MAX_WIDTH = 185;
export const PILL_HEIGHT = 26; // measured 25 in the dev tab (11px text, padding 4, border 1)

export const cardWidth = (narrow) => (narrow ? CARD_WIDTH_NARROW : CARD_WIDTH_WIDE);

// Width of one character in the 11px pill text, fitted on pills measured in the real screen (least squares, then a margin on top so that
// the estimate stays above the real width). test/layout.test.mjs holds it above the measured synthetic pills of test/fixtures/pill-sizes.json.
function glyphWidth(char) {
  const code = char.codePointAt(0);
  if ((code >= 0xac00 && code <= 0xd7a3) || (code >= 0x1100 && code <= 0x11ff) || (code >= 0x3130 && code <= 0x318f) || (code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3040 && code <= 0x30ff) || (code >= 0xff00 && code <= 0xff60)) return 9.5;
  if (char === ' ') return 4.3;
  if (char >= '0' && char <= '9') return 6.9;
  if (char >= 'A' && char <= 'Z') return 6.9;
  if (char >= 'a' && char <= 'z') return 5.7;
  if (code > 0x7f) return 9.5;
  return 5;
}
// The 1.05 and the constants below are the margin: the estimate must never fall under the real width (a pill on a line is never narrower than drawn).
const textWidth = (text) => 1.05 * [...String(text)].reduce((sum, char) => sum + glyphWidth(char), 0);

// `parts` is `{ kind, text }` from splitRelationLabel (kind null for a name without a relation kind).
// Typed pill: `.edge-label.typed` padding 3/9/3/4, a kind chip (10px bold, padding 1/7), a 6px gap, the text, a 1px border.
export function estimatePillSize(label, parts = null) {
  const kind = parts?.kind ?? null;
  const text = parts ? parts.text : String(label ?? '');
  let width;
  if (kind === null) width = 26 + textWidth(text === '' ? '↔' : text);
  else width = 15 + 16 + [...kind].length * 8.4 + (text === '' ? 0 : 6 + textWidth(text));
  return { w: Math.min(PILL_MAX_WIDTH, Math.max(PILL_MIN_WIDTH, Math.ceil(width))), h: PILL_HEIGHT };
}

export const overlapRects = (a, b, pad = 0) => a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;
