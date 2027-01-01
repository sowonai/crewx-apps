import { describe, expect, it } from 'vitest';
import { noteCardHeight, noteCardLayout, NOTE_CARD_MAX_HEIGHT, NOTE_PRESENTATION, NOTE_TEXT_WIDTH, noteLeader, placeCard, clampPaperOrigin } from './annotation-presentation';

// A measure with a fixed advance per code point: 50 px each, so the 198 px text width holds three characters per line.
const three = (line: string) => Array.from(line).length * 50;
// Each code point is 10 px: long lines wrap at 19 characters, which keeps the expectations readable.
const ten = (line: string) => Array.from(line).length * 10;

describe('one layout for the card on screen and in the PNG', () => {
  it('fixes the card width and the text width from the presentation constants', () => {
    expect(NOTE_PRESENTATION.width).toBe(220);
    expect(NOTE_TEXT_WIDTH).toBe(220 - 2 * (1 + 10));
    expect(NOTE_CARD_MAX_HEIGHT).toBe(noteCardHeight(8));
    expect(noteCardHeight(1)).toBe(86);
  });
  it('wraps by measured code point, so an emoji is never split', () => {
    expect(noteCardLayout('😀😀😀😀', three).lines).toEqual(['😀😀😀', '😀']);
  });
  it('breaks at a space when the next word fits on the next line, and breaks a longer word by code point', () => {
    // Nine 20 px characters fill a line. "beta" is not split across the line break; a 26-letter word is broken in three.
    const twenty = (line: string) => Array.from(line).length * 20;
    expect(noteCardLayout('alpha beta gamma', twenty).lines).toEqual(['alpha', 'beta', 'gamma']);
    expect(noteCardLayout('abcdefghijklmnopqrstuvwxyz', twenty).lines).toEqual(['abcdefghi', 'jklmnopqr', 'stuvwxyz']);
  });
  it('starts a new line at each explicit line break, and keeps empty lines', () => {
    expect(noteCardLayout('one\r\ntwo\n\nthree', ten).lines).toEqual(['one', 'two', '', 'three']);
  });
  it('the height follows the lines it shows, and an empty note has one line', () => {
    expect(noteCardLayout('', ten)).toMatchObject({ lines: [''], height: 86, truncated: false });
    expect(noteCardLayout('a\nb\nc', ten)).toMatchObject({ lines: ['a', 'b', 'c'], height: noteCardHeight(3) });
  });
  it('a note longer than the preview ends its last shown line with an ellipsis, and reports it as truncated', () => {
    const text = Array.from({ length: 10 }, (_, index) => `line ${index}`).join('\n');
    const layout = noteCardLayout(text, ten);
    expect(layout.truncated).toBe(true);
    expect(layout.lines).toHaveLength(NOTE_PRESENTATION.previewLines);
    expect(layout.lines[NOTE_PRESENTATION.previewLines - 1]).toBe('line 7…');
    expect(layout.height).toBe(NOTE_CARD_MAX_HEIGHT);
  });
  it('an ellipsis is shortened until it fits the text width', () => {
    // Nine 20 px characters fill a 180 px line, so the ellipsis after them (200 px) must drop one character to fit 198 px.
    const wide = (line: string) => Array.from(line).length * 20;
    const text = 'x'.repeat(90).split('').map((c, i) => (i % 10 === 9 ? '\n' : c)).join('');
    const layout = noteCardLayout(text, wide);
    expect(layout.truncated).toBe(true);
    const last = layout.lines[layout.lines.length - 1];
    expect(last).toBe(`${'x'.repeat(8)}…`);
    expect(wide(last)).toBeLessThanOrEqual(NOTE_TEXT_WIDTH);
  });
  it('the default layout of a text is reused while the view re-renders, and an injected measure is never cached', () => {
    const first = noteCardLayout('reused text');
    expect(noteCardLayout('reused text')).toBe(first);
    expect(noteCardLayout('reused text', ten)).not.toBe(first);
    expect(noteCardLayout('reused text', ten)).toEqual(noteCardLayout('reused text', ten));
  });
  it('is frozen, so an outstanding export keeps the lines it was made from', () => {
    const layout = noteCardLayout('a\nb', ten);
    expect(Object.isFrozen(layout)).toBe(true);
    expect(Object.isFrozen(layout.lines)).toBe(true);
  });
});

describe('the clamp and the leader use one card box', () => {
  it('keeps a card inside its view by the shared margin, and shrinks it only for a view smaller than the card', () => {
    expect(placeCard({ x: 700, y: 550 }, { width: 220, height: 86 }, { width: 800, height: 600 }, 4)).toEqual({ x: 576, y: 510, width: 220, height: 86 });
    expect(placeCard({ x: 40, y: 60 }, { width: 220, height: 86 }, { width: 800, height: 600 }, 4)).toEqual({ x: 40, y: 60, width: 220, height: 86 });
    expect(placeCard({ x: 0, y: 0 }, { width: 220, height: 86 }, { width: 100, height: 60 }, 4)).toEqual({ x: 4, y: 4, width: 92, height: 52 });
  });
  it('a paper point is clamped to the document bound with the tallest card, so every card fits its bound', () => {
    const bound = { width: 8192, height: 32768 };
    expect(clampPaperOrigin({ x: 9000, y: 40000 }, bound)).toEqual({ x: 8192 - 220, y: 32768 - NOTE_CARD_MAX_HEIGHT });
  });
  it('a leader starts outside the pin and ends on the nearest edge of its card', () => {
    const box = { x: 100, y: 100, width: 220, height: 86 };
    const leader = noteLeader({ x: 50, y: 150 }, box);
    expect(leader).not.toBeNull();
    expect(leader!.to).toEqual({ x: 100, y: 150 });
    const gap = Math.hypot(leader!.from.x - 50, leader!.from.y - 150);
    expect(gap).toBeCloseTo(NOTE_PRESENTATION.pin / 2, 6);
  });
  it('a target on or inside its card needs no leader', () => {
    const box = { x: 100, y: 100, width: 220, height: 86 };
    expect(noteLeader({ x: 150, y: 150 }, box)).toBeNull();
    expect(noteLeader({ x: 100, y: 120 }, box)).toBeNull();
  });
});
