import type { Point, Rect, Size } from './annotation-geometry';

/** Smallest press target in CSS pixels. Visible pins and handles keep their size; only the hit area grows. */
export const HIT_TARGET_CSS_PX = 44;

/**
 * One visual contract for a sticky note, read by the screen card AND the exported PNG. Every size is CSS px, which is also the
 * logical capture unit. A card is a fixed-width paper with a numbered header and wrapped preview lines; its height follows the
 * lines it shows (`noteCardLayout`). The screen renders exactly those lines and the PNG paints them, so both read one layout.
 */
export const NOTE_PRESENTATION = Object.freeze({
  /** Outer width of a card, border included. */
  width: 220,
  border: 1,
  /** Header band. It is also the 44 px press target of the move, fold and menu controls. */
  header: HIT_TARGET_CSS_PX,
  padding: 10,
  fontSize: 14,
  lineHeight: 20,
  /** Lines shown on a card. Longer text ends in an ellipsis; the chat text always carries the whole note. */
  previewLines: 8,
  fontFamily: 'system-ui, sans-serif',
  background: '#fff2a8', headerBackground: '#ead775', edge: '#c9a94d', ink: '#302b19',
  /** Smallest gap between a card and the edge of its view. */
  margin: 4,
  /** Default paper offset from its target for a note with no explicit paper point. */
  offset: 14,
  /** Numbered pin: outer diameter, with a 1 px white ring. */
  pin: 24, pinBackground: '#ead775', leader: '#8a6d1d', leaderWidth: 2,
});

/** Height of a card that shows `lines` text lines: both borders, the header, the padding and the lines. */
export function noteCardHeight(lines: number): number {
  return 2 * NOTE_PRESENTATION.border + NOTE_PRESENTATION.header + 2 * NOTE_PRESENTATION.padding + lines * NOTE_PRESENTATION.lineHeight;
}
/** The tallest card: a note at its full preview length. Document-bound clamps use it, so every card fits its bound. */
export const NOTE_CARD_MAX_HEIGHT = noteCardHeight(NOTE_PRESENTATION.previewLines);
/** Width available to a line of text inside a card. */
export const NOTE_TEXT_WIDTH = NOTE_PRESENTATION.width - 2 * (NOTE_PRESENTATION.border + NOTE_PRESENTATION.padding);

let measurer: CanvasRenderingContext2D | null | undefined;
/**
 * Width of `text` in the card's font. Canvas measures with the same family and size the card uses, so a line that fits here
 * fits on screen. Without any canvas (no layout engine), a conservative estimate is used.
 */
export function measureNoteText(text: string): number {
  if (measurer === undefined) measurer = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  if (!measurer) {
    let width = 0;
    for (const character of text) width += character.codePointAt(0)! > 0x2e7f ? NOTE_PRESENTATION.fontSize : NOTE_PRESENTATION.fontSize * 0.55;
    return width;
  }
  measurer.font = `${NOTE_PRESENTATION.fontSize}px ${NOTE_PRESENTATION.fontFamily}`;
  return measurer.measureText(text).width;
}

export interface NoteCardLayout {
  /** The card's outer height for these lines. */
  readonly height: number;
  /** The lines the card shows, exactly as they are drawn on screen and in the PNG. */
  readonly lines: readonly string[];
  /** Whether text beyond the preview was left out. The whole note stays in the chat text. */
  readonly truncated: boolean;
}
/**
 * Splits a note into visual lines by measured width. A word moves whole to the next line when it fits there; a word longer than
 * a line is broken by Unicode code point. Explicit line breaks always start a new line, and line-end spaces are not kept.
 */
function wrapLines(text: string, width: number, measure: (line: string) => number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.replace(/\r\n?/g, '\n').split('\n')) {
    let line = '';
    const end = (): void => { lines.push(line.replace(/\s+$/, '')); line = ''; };
    const breakWord = (word: string): void => {
      for (const character of word) {
        if (line && measure(line + character) > width) end();
        line += character;
      }
    };
    for (const token of paragraph.split(/(\s+)/)) {
      if (!token) continue;
      if (/^\s+$/.test(token)) {
        if (!line) continue;
        if (measure(line + token) > width) end(); else line += token;
        continue;
      }
      if (measure(line + token) <= width) { line += token; continue; }
      if (line.trim()) end();
      if (measure(token) <= width) line = token; else breakWord(token);
    }
    end();
  }
  return lines;
}
/** The last shown line with an ellipsis, shortened until the ellipsis fits. */
function withEllipsis(line: string, width: number, measure: (line: string) => number): string {
  const kept = Array.from(line);
  while (kept.length && measure(`${kept.join('')}…`) > width) kept.pop();
  return `${kept.join('')}…`;
}
function layoutOf(text: string, measure: (line: string) => number): NoteCardLayout {
  const all = wrapLines(text, NOTE_TEXT_WIDTH, measure);
  const max = NOTE_PRESENTATION.previewLines;
  if (all.length <= max) return Object.freeze({ height: noteCardHeight(all.length), lines: Object.freeze(all), truncated: false });
  const lines = [...all.slice(0, max - 1), withEllipsis(all[max - 1], NOTE_TEXT_WIDTH, measure)];
  return Object.freeze({ height: noteCardHeight(max), lines: Object.freeze(lines), truncated: true });
}
/** Layouts of recent texts. A view re-renders many times a second while it moves, so a note is measured once, not per frame. */
const layoutCache = new Map<string, NoteCardLayout>();
const LAYOUT_CACHE_LIMIT = 256;
/**
 * The one layout for a note's card. Screen and PNG call it with the same text, so they show the same lines and height.
 * A measure passed in is used as given and is not cached.
 */
export function noteCardLayout(text: string, measure?: (line: string) => number): NoteCardLayout {
  if (measure) return layoutOf(text, measure);
  let layout = layoutCache.get(text);
  if (!layout) {
    if (layoutCache.size >= LAYOUT_CACHE_LIMIT) layoutCache.clear();
    layout = layoutOf(text, measureNoteText);
    layoutCache.set(text, layout);
  }
  return layout;
}

function paperSize(size: Size): Size {
  return { width: Math.min(NOTE_PRESENTATION.width, size.width), height: Math.min(NOTE_CARD_MAX_HEIGHT, size.height) };
}
/** The one clamp for a paper top-left: the reducer stores it, and the UI and PNG draw it. */
export function clampPaperOrigin(origin: Point, size: Size): Point {
  const { width, height } = paperSize(size);
  return { x: Math.max(0, Math.min(origin.x, size.width - width)), y: Math.max(0, Math.min(origin.y, size.height - height)) };
}
/**
 * The card rectangle inside a view, in the view's own CSS px. The card is shrunk only when the view is smaller than the card
 * (then its text is clipped the same way on screen and in the PNG), and it stays `margin` px inside the view's edges.
 */
export function placeCard(origin: Point, card: Size, view: Size, margin = 0): Rect {
  const width = Math.min(card.width, Math.max(0, view.width - 2 * margin)), height = Math.min(card.height, Math.max(0, view.height - 2 * margin));
  const x = Math.max(margin, Math.min(origin.x, view.width - width - margin)), y = Math.max(margin, Math.min(origin.y, view.height - height - margin));
  return { x, y, width, height };
}
/** The top-left of `placeCard`. */
export function clampCardOrigin(origin: Point, card: Size, view: Size, margin = 0): Point {
  const { x, y } = placeCard(origin, card, view, margin);
  return { x, y };
}
/** Paper top-left: the explicit paper point when the note has one, else the default offset from its target. */
export function notePaperOrigin(anchor: Point, size: Size, paper?: Point): Point {
  return clampPaperOrigin(paper ?? { x: anchor.x + NOTE_PRESENTATION.offset, y: anchor.y + NOTE_PRESENTATION.offset }, size);
}
/**
 * The connector from a note's target to the nearest point of its card, starting outside the numbered pin. Null when the target
 * is on or inside the card, since no connector is needed then.
 */
export function noteLeader(target: Point, box: Rect): { readonly from: Point; readonly to: Point } | null {
  const to = { x: Math.max(box.x, Math.min(target.x, box.x + box.width)), y: Math.max(box.y, Math.min(target.y, box.y + box.height)) };
  if (to.x === target.x && to.y === target.y) return null;
  const length = Math.hypot(to.x - target.x, to.y - target.y), gap = Math.min(NOTE_PRESENTATION.pin / 2, length);
  return { from: { x: target.x + (to.x - target.x) / length * gap, y: target.y + (to.y - target.y) / length * gap }, to };
}
