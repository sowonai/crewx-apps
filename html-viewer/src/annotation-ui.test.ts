import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyAnnotation, createAnnotationModel, type AnnotationModel, type CaptureMetadata, type Placement } from './annotation-model';
import { mountAnnotationEditor, type AnnotationEditor, type AnnotationEditorInput, type EditorSnapshot, type LocateResult } from './annotation-ui';
import { NOTE_PRESENTATION } from './annotation-presentation';
import { type Measurement, type ViewWindow } from './annotation-placement';
import type { Point } from './annotation-geometry';

// jsdom has no layout or PointerEvent: the stage rectangle is stubbed and pointer events are plain MouseEvents with pointerId.
const instances: AnnotationEditor[] = [];
afterEach(() => {
  instances.splice(0).forEach(e => e.destroy());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const VIEW: ViewWindow = { x: 0, y: 100, width: 800, height: 600 };
const metadata = (): CaptureMetadata => ({ sourceId: 'ui-fixture', documentId: 'doc-fixture', documentName: 'a.html', documentVersion: null });
const place = (x: number, y: number, anchorId = `anc-${x}-${y}`): Placement => ({ gen: 1, layoutEpoch: 0, anchorId, rect: { x, y, width: 10, height: 10 } });
/** A measurement where every given anchor is measured at its document rectangle. */
function measured(anchors: Placement[], overrides: Partial<Measurement> = {}): Measurement {
  const view = overrides.view ?? VIEW;
  const map = new Map(anchors.map(anchor => [anchor.anchorId, { rect: { x: anchor.rect.x - view.x, y: anchor.rect.y - view.y, width: 10, height: 10 }, status: 'placed' as const, reason: null }]));
  return { gen: 1, layoutEpoch: 0, view, anchors: map, fresh: true, ...overrides };
}
function noteModel(text = 'a note', position: Point = { x: 100, y: 220 }, anchorId = 'anc-note'): AnnotationModel {
  let model = createAnnotationModel(metadata());
  model = applyAnnotation(model, { type: 'note.begin', position, place: place(position.x, position.y, anchorId) }).model;
  model = applyAnnotation(model, { type: 'note.text', text }).model;
  return applyAnnotation(model, { type: 'gesture.commit' }).model;
}
function drawingModel(): AnnotationModel {
  let model = createAnnotationModel(metadata());
  model = applyAnnotation(model, { type: 'stroke.begin', kind: 'pen', point: { x: 100, y: 220 }, style: { color: '#dc2626', width: 2 } }).model;
  model = applyAnnotation(model, { type: 'stroke.point', point: { x: 160, y: 260 } }).model;
  return applyAnnotation(model, { type: 'gesture.commit', place: place(100, 220) }).model;
}
function mount(overrides: Partial<AnnotationEditorInput> = {}, model: AnnotationModel = createAnnotationModel(metadata())) {
  const host = document.createElement('div'); document.body.append(host);
  const changes: EditorSnapshot[] = [];
  const editor = mountAnnotationEditor(host, { model, onChange: state => changes.push(state), ...overrides }); instances.push(editor);
  const root = editor.element;
  const stage = root.querySelector<HTMLElement>('.ae-stage')!;
  vi.spyOn(stage, 'getBoundingClientRect').mockImplementation(() => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }));
  const captured = new Set<number>();
  stage.setPointerCapture = vi.fn(id => { captured.add(id); });
  stage.hasPointerCapture = vi.fn(id => captured.has(id));
  stage.releasePointerCapture = vi.fn(id => { captured.delete(id); });
  const by = (label: string) => Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(b => b.getAttribute('aria-label') === label);
  const press = (x: number, y: number, target: Element = stage) => {
    const event = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
    Object.defineProperty(event, 'pointerId', { value: 1 }); target.dispatchEvent(event);
  };
  const type = (text: string) => {
    const textarea = root.querySelector<HTMLTextAreaElement>('.ae-editor textarea')!;
    textarea.value = text; textarea.dispatchEvent(new Event('input', { bubbles: true }));
  };
  editor.observe(VIEW, measured([]));
  return { editor, root, stage, changes, by, press, type, model: () => editor.snapshot().model };
}
const flush = async (): Promise<void> => { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
const key = (target: EventTarget, value: string, init: KeyboardEventInit = {}) => target.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...init }));
function pointer(target: Element, type: string, x: number, y: number, pointerId = 1): void {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
  Object.defineProperty(event, 'pointerId', { value: pointerId }); target.dispatchEvent(event);
}

describe('note-only feedback surface', () => {
  it('paints notes and pins only; stored drawings are not rendered or counted', () => {
    let model = drawingModel();
    model = applyAnnotation(model, { type: 'note.begin', position: { x: 100, y: 220 }, place: place(100, 220) }).model;
    model = applyAnnotation(model, { type: 'note.text', text: 'visible' }).model;
    model = applyAnnotation(model, { type: 'gesture.commit' }).model;
    const t = mount({}, model);
    expect(t.root.querySelector('.ae-drawings')).toBeNull();
    expect(t.root.querySelectorAll('.ae-drawing, polyline, rect')).toHaveLength(0);
    expect(t.root.querySelectorAll('.ae-paper')).toHaveLength(1);
    expect(t.root.querySelectorAll('[data-pin-note]')).toHaveLength(1);
    expect(t.root.querySelector('.ae-pin-face')?.textContent).toBe('1');
  });

  it('shows the place hint under the bar for three seconds, and Escape cancels place mode', () => {
    vi.useFakeTimers();
    const t = mount();
    t.editor.startNotePlacement();
    expect(t.editor.snapshot().placing).toBe(true);
    expect(t.root.querySelector('.ae-hint')?.textContent).toBe('Click where to place the note · Esc to cancel');
    vi.advanceTimersByTime(3_000);
    expect(t.root.querySelector('.ae-hint')?.textContent).toBe('');
    key(document.body, 'Escape');
    expect(t.editor.snapshot().placing).toBe(false);
  });

  it('starts place mode with N, places one note on click, opens its editor, and returns to reading after Done', async () => {
    const locate = vi.fn(async (point: Point): Promise<LocateResult> => ({ ok: true, place: place(point.x, point.y), view: VIEW }));
    const t = mount({ locate });
    key(document.body, 'n');
    expect(t.editor.snapshot().placing).toBe(true);
    t.press(100, 120);
    await flush();
    expect(t.model().pending?.kind).toBe('note');
    expect(t.root.querySelector<HTMLElement>('.ae-editor')!.hidden).toBe(false);
    t.type('placed by click');
    t.by('Done')!.click();
    expect(t.model().content.notes).toHaveLength(1);
    expect(t.model().content.notes[0].text).toBe('placed by click');
    expect(t.editor.snapshot().placing).toBe(false);
    expect(t.root.dataset.draw).toBe('off');
  });

  it('places a note at the visible centre when the bar button is activated from the keyboard', async () => {
    const locate = vi.fn(async (point: Point): Promise<LocateResult> => ({ ok: true, place: place(point.x, point.y), view: VIEW }));
    const t = mount({ locate });
    t.editor.placeNoteAtCenter();
    await flush();
    expect(locate).toHaveBeenCalledWith({ x: 400, y: 300 }, expect.anything());
    const pending = t.model().pending;
    expect(pending?.kind).toBe('note');
    expect(pending && pending.kind === 'note' ? pending.position : null).toEqual({ x: 400, y: 400 });
  });

  it('drags a pin to re-anchor a note, keeps the card, and undo restores the previous anchor', async () => {
    const locate = vi.fn(async (point: Point): Promise<LocateResult> => ({ ok: true, place: place(point.x, point.y, `new-${point.x}`), view: VIEW }));
    const t = mount({ locate }, noteModel());
    const pin = t.root.querySelector<HTMLElement>('[data-pin-note="n1"]')!;
    const cardLeft = t.root.querySelector<HTMLElement>('.ae-paper')!.style.left;
    pointer(pin, 'pointerdown', 100, 120);
    pointer(t.stage, 'pointermove', 300, 320);
    expect(t.root.querySelector<HTMLElement>('[data-pin-note="n1"]')!.style.left).toBe('300px');
    expect(t.root.querySelector<HTMLElement>('.ae-paper')!.style.left).toBe(cardLeft);
    pointer(t.stage, 'pointerup', 300, 320);
    await flush();
    const note = t.model().content.notes[0];
    expect(note.position).toEqual({ x: 300, y: 420 });
    expect(note.place.anchorId).toBe('new-300');
    expect(t.root.querySelector<HTMLElement>('.ae-paper')!.style.left).toBe(cardLeft);
    key(t.root, 'z', { ctrlKey: true });
    expect(t.model().content.notes[0].position).toEqual({ x: 100, y: 220 });
  });

  it('moves a note pitch through the pin keyboard path: focus pin, Enter, arrows, Enter', async () => {
    const locate = vi.fn(async (point: Point): Promise<LocateResult> => ({ ok: true, place: place(point.x, point.y, `kb-${point.x}`), view: VIEW }));
    const t = mount({ locate }, noteModel());
    const pin = t.root.querySelector<HTMLButtonElement>('[data-pin-note="n1"]')!;
    expect(pin.getAttribute('aria-label')).toBe('Move where sticky note 1 points');
    pin.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
    expect(t.root.querySelector<HTMLElement>('.ae-reattach-note')!.hidden).toBe(false);
    key(t.stage, 'ArrowRight');
    key(t.stage, 'ArrowDown');
    key(t.stage, 'Enter');
    await flush();
    const note = t.model().content.notes[0];
    expect(note.position.x).toBeGreaterThan(100);
    expect(note.position.y).toBeGreaterThan(220);
    expect(note.place.anchorId).toMatch(/^kb-/);
  });

  it('treats a small pin movement as a click: a folded note unfolds', () => {
    const t = mount({}, noteModel());
    t.root.querySelector<HTMLButtonElement>('[aria-label="Fold sticky note 1"]')!.click();
    expect(t.root.querySelectorAll('.ae-paper')).toHaveLength(0);
    const pin = t.root.querySelector<HTMLElement>('[data-pin-note="n1"]')!;
    pointer(pin, 'pointerdown', 100, 120);
    pointer(t.stage, 'pointermove', 101, 121);
    pointer(t.stage, 'pointerup', 101, 121);
    expect(t.root.querySelectorAll('.ae-paper')).toHaveLength(1);
  });

  it('lists notes only and brings a clicked row to the front', () => {
    const t = mount({}, noteModel());
    t.editor.toggleOpinions();
    const rows = t.root.querySelectorAll('.ae-row');
    expect(rows).toHaveLength(1);
    expect(t.root.querySelector('.ae-row-title')?.textContent).toBe('Sticky note 1');
    expect(t.root.textContent).not.toContain('Drawing');
    (rows[0] as HTMLElement).click();
    expect(t.root.querySelector('.ae-paper')!.classList.contains('is-front')).toBe(true);
    expect(t.root.querySelector<HTMLElement>('.ae-opinions')!.hidden).toBe(true);
  });

  it('hides and shows note pins and cards through the editor API', () => {
    const t = mount({}, noteModel());
    expect(t.editor.toggleMarks()).toBe(false);
    expect(t.root.dataset.marks).toBe('hidden');
    expect(t.editor.toggleMarks()).toBe(true);
    expect(t.root.dataset.marks).toBe('');
  });

  it('labels the editor in Korean without changing the model', () => {
    const t = mount({ locale: 'ko' }, noteModel());
    t.editor.setLocale('ko');
    t.editor.startNotePlacement();
    expect(t.root.querySelector('.ae-hint')?.textContent).toBe('붙일 곳을 누르세요 · Esc 취소');
    expect(t.root.querySelector<HTMLElement>('[data-pin-note="n1"]')!.getAttribute('aria-label')).toBe('1번 포스트잇 가리키는 곳 옮기기');
    expect(t.model().content.notes).toHaveLength(1);
  });

  it('reports a real acknowledgement from Add to chat and leaves the notes in place', async () => {
    const t = mount({ onTransfer: async () => ({ acknowledged: true }) }, noteModel());
    t.editor.addToChat();
    await flush();
    expect(t.root.querySelector('.ae-status')?.textContent).toBe('Added to chat.');
    expect(t.model().content.notes).toHaveLength(1);
    expect(t.editor.snapshot().transferring).toBe(false);
  });

  it('disables transfer when there is only stored ink and no note or description', () => {
    const t = mount({ onTransfer: async () => ({ acknowledged: true }) }, drawingModel());
    expect(t.editor.snapshot().canExport).toBe(false);
    t.editor.addToChat();
    expect(t.root.querySelector('.ae-status')?.textContent ?? '').toBe('');
  });

  it('keeps the numbered pin at the shared 24 px size for the PNG contract', () => {
    const t = mount({}, noteModel());
    const face = t.root.querySelector<HTMLElement>('.ae-pin-face')!;
    expect(face.textContent).toBe('1');
    expect(NOTE_PRESENTATION.pin).toBe(24);
  });
});
