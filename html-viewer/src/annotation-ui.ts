import { pointInImage, type Point, type Rect } from './annotation-geometry';
import { ANNOTATION_LIMITS, annotationStatus, applyAnnotation, DOCUMENT_BOUND, type AnnotationAction, type AnnotationModel,
  type ModelResult, type Placement, type StickyNote } from './annotation-model';
import { currentAnchorOffset, noteVerdict, type Measurement, type UncertainReason, type ViewWindow } from './annotation-placement';
import { HIT_TARGET_CSS_PX, NOTE_PRESENTATION, noteCardLayout, noteLeader, notePaperOrigin, placeCard } from './annotation-presentation';
import { annotationText, type AnnotationCopyKey, type AnnotationLocale } from './annotation-copy';

export type AnnotationTool = 'read' | 'note';
/** Per-item delivery: the revision of each mark that the Host acknowledged for its image and for its text. */
export interface DeliveryRecord { readonly image: number | null; readonly text: number | null }
export type LocateReason = UncertainReason | 'no-bridge' | 'timeout' | 'no-view';
export type LocateResult = { readonly ok: true; readonly place: Placement; readonly view: ViewWindow }
  | { readonly ok: false; readonly reason: LocateReason };
interface LocateJob {
  readonly point: Point;
  readonly bounds: Rect;
  readonly current: () => boolean;
  readonly resolve: (result: LocateResult | null) => void;
  readonly reject: (reason: unknown) => void;
}
export interface EditorSnapshot {
  readonly model: AnnotationModel;
  /** Draft strings include rejected input, so callers can preserve all current work. */
  readonly noteDraft: string | null;
  readonly descriptionDraft: string;
  readonly dirty: boolean;
  /** Semantic readiness only; transfer busy is a control state, not a content revision. */
  readonly canExport: boolean;
  /** True while the product is waiting for a click that places one note. */
  readonly placing: boolean;
  /** Whether note pins and cards are painted. */
  readonly marksVisible: boolean;
  /** True while an Add to chat transfer runs. */
  readonly transferring: boolean;
  /** A caller-supplied reason that disables Add to chat, or null. */
  readonly transferBlockedReason: string | null;
}
export interface AnnotationEditorInput {
  readonly model: AnnotationModel;
  readonly locale?: AnnotationLocale;
  readonly onChange?: (snapshot: EditorSnapshot) => void;
  /** Caller must report a real append ACK. Resolving void never displays success. No Host RPC is invented here. */
  readonly onTransfer?: (model: AnnotationModel) => Promise<AnnotationTransferOutcome | void>;
  /** Verifies a point and bounds (viewport CSS px). Notes wait for placement; drawings are kept immediately and may be verified later. */
  readonly locate?: (point: Point, bounds: Rect) => Promise<LocateResult>;
}
/** `notAdded` is set only when the chat is known not to hold this payload, for example after a capture refusal. */
export interface AnnotationTransferOutcome { readonly acknowledged: boolean; readonly notAdded?: boolean }
export interface AnnotationEditor {
  readonly element: HTMLElement;
  snapshot(): EditorSnapshot;
  reflow(): void;
  /** Update the existing Add to chat control without replacing MODEL, drafts or history. */
  setTransferState(state: { busy: boolean; blockedReason: string | null }): void;
  /** Host language changes re-label the existing editor in place. MODEL, drafts, history and the tool stay. */
  setLocale(locale: AnnotationLocale): void;
  /** Hides the floating toolbar without changing layout or MODEL. */
  setChromeVisible(visible: boolean): void;
  /** Hides or shows drawn marks and cards only. The opinions list is always available. */
  setMarksVisible(visible: boolean): void;
  focusStage(): void;
  /** Per-item delivery records after a real ACK or a replacement. Records are keyed by mark id and revision. */
  setDelivery(delivery: ReadonlyMap<string, DeliveryRecord>): void;
  /** The latest measurement and document window. Null means no reading: marks show as uncertain, nothing is discarded. */
  observe(view: ViewWindow | null, measurement: Measurement | null): void;
  /** Removes only owned DOM/listeners/observers. Never closes/revokes the caller's image. */
  destroy(): void;
  /** Enters place mode: the next click on the document places one note. */
  startNotePlacement(): void;
  /** Places one note at the centre of the visible document (keyboard activation of the bar button). */
  placeNoteAtCenter(): void;
  /** Opens (or closes) the opinions list. */
  toggleOpinions(): void;
  /** Starts an Add to chat transfer with the current work. */
  addToChat(): void;
  /** Flips note/card visibility and returns the new state. */
  toggleMarks(): boolean;
}

const SVG = 'http://www.w3.org/2000/svg';
/** Screen-only interaction tuning. The card's size and layout are NOTE_PRESENTATION and noteCardLayout, which the PNG shares. */
const CARD = Object.freeze({ dragThreshold: 3, pinDragThreshold: 4 });
const CSS = `
.annotation-editor{--ae-panel:#fff;--ae-ink:#24272f;--ae-muted:#646b79;--ae-border:#e1e6ed;--ae-accent:#425f8a;--ae-selected:#edf2f9;position:absolute;inset:0;box-sizing:border-box;width:100%;height:100%;min-width:0;min-height:0;background:transparent;color:var(--ae-ink);font:14px system-ui,sans-serif;overflow:clip;pointer-events:none}
.annotation-editor[hidden]{display:none}
.annotation-editor *,.annotation-editor *::before,.annotation-editor *::after{box-sizing:border-box}
.annotation-editor button{font:inherit;color:inherit;cursor:pointer;border:1px solid transparent;background:transparent;min-height:44px;min-width:44px;border-radius:8px;padding:0 10px;white-space:nowrap}
.annotation-editor button:disabled{opacity:.4;cursor:default}
.annotation-editor button:focus-visible,.annotation-editor textarea:focus-visible,.annotation-editor .ae-stage:focus-visible{outline:2px solid var(--ae-accent);outline-offset:-2px}
.annotation-editor button[aria-checked=true],.annotation-editor button[aria-pressed=true],.annotation-editor button[aria-expanded=true]{background:var(--ae-selected);color:var(--ae-accent)}
.ae-caption{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
/* The stage is the document window itself: 1:1 with the frame, never scaled. It takes pointer input only while placing or reattaching. */
.ae-stage{position:absolute;left:0;top:0;width:100%;height:100%;overflow:clip;pointer-events:none;outline:none}
.annotation-editor[data-draw=on] .ae-stage{pointer-events:auto}
.annotation-editor[data-tool=note] .ae-stage,.annotation-editor[data-reattach=on] .ae-stage{cursor:copy}
.annotation-editor[data-marks=hidden] .ae-overlay,.annotation-editor[data-marks=hidden] .ae-links{visibility:hidden}
.ae-overlay{position:absolute;inset:0;overflow:visible;pointer-events:none;z-index:2}
.ae-key-target{position:absolute;z-index:4;width:28px;height:28px;margin:-14px 0 0 -14px;border:2px solid var(--ae-accent);border-radius:50%;box-shadow:0 0 0 1px #ffffff;pointer-events:none}
.ae-key-target[hidden]{display:none}
.ae-links{position:absolute;left:0;top:0;width:100%;height:100%;overflow:visible;pointer-events:none;z-index:1}
.ae-leader-halo{fill:none;stroke:#fff;stroke-width:4px;stroke-linecap:round;opacity:.9}
.ae-leader{fill:none;stroke:${NOTE_PRESENTATION.leader};stroke-width:${NOTE_PRESENTATION.leaderWidth}px;stroke-dasharray:4px 3px;stroke-linecap:round}
/* The numbered pin of a placed note: the same 24 px disc the PNG draws on the target. It is the pointer/keyboard target that moves the anchor. */
.ae-anchor{position:absolute;z-index:2;margin:-${NOTE_PRESENTATION.pin / 2}px 0 0 -${NOTE_PRESENTATION.pin / 2}px;pointer-events:none}
/* A card has a fixed width and the height of its lines (noteCardLayout). Its colours are the note's own, in either host theme. */
.ae-paper{position:absolute;z-index:3;display:flex;flex-direction:column;box-sizing:border-box;width:${NOTE_PRESENTATION.width}px;overflow:hidden;background:${NOTE_PRESENTATION.background};color:${NOTE_PRESENTATION.ink};border:${NOTE_PRESENTATION.border}px solid ${NOTE_PRESENTATION.edge};border-radius:4px;box-shadow:0 2px 8px #0004;font:${NOTE_PRESENTATION.fontSize}px/${NOTE_PRESENTATION.lineHeight}px ${NOTE_PRESENTATION.fontFamily};pointer-events:auto}
.ae-paper.is-front{z-index:4}
.annotation-editor .ae-paper button{color:${NOTE_PRESENTATION.ink};border-radius:0}
.annotation-editor .ae-paper button:focus-visible{outline:2px solid ${NOTE_PRESENTATION.ink};outline-offset:-2px}
.ae-paper .ae-note-head{display:flex;align-items:stretch;flex:0 0 ${NOTE_PRESENTATION.header}px;height:${NOTE_PRESENTATION.header}px;background:${NOTE_PRESENTATION.headerBackground}}
/* The header buttons sit on the yellow band in both themes. This outranks the host's [aria-expanded] button colour. */
.annotation-editor .ae-paper .ae-note-head button{background:transparent;color:${NOTE_PRESENTATION.ink};border:0;border-radius:0}
.ae-paper .ae-note-handle{flex:1 1 auto;min-width:0;height:${NOTE_PRESENTATION.header}px;padding:0 ${NOTE_PRESENTATION.padding}px;text-align:left;cursor:grab;font-size:13px;line-height:18px;font-weight:600;touch-action:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ae-paper .ae-note-more,.ae-paper .ae-note-fold{flex:0 0 ${HIT_TARGET_CSS_PX}px;width:${HIT_TARGET_CSS_PX}px;min-width:0;min-height:0;height:${NOTE_PRESENTATION.header}px;padding:0;font-size:16px}
.ae-card-menu{position:absolute;left:0;right:0;top:${NOTE_PRESENTATION.header}px;bottom:0;display:flex;flex-direction:column;gap:2px;padding:4px;background:${NOTE_PRESENTATION.background};border-top:1px solid ${NOTE_PRESENTATION.edge};overflow:auto}
.ae-card-menu[hidden]{display:none}
.annotation-editor .ae-card-menu button{min-height:${HIT_TARGET_CSS_PX}px;justify-content:flex-start;background:${NOTE_PRESENTATION.headerBackground};color:${NOTE_PRESENTATION.ink};border:1px solid ${NOTE_PRESENTATION.edge};border-radius:6px}
.ae-paper .ae-note-body{flex:1 1 auto;min-width:0;min-height:0;width:100%;margin:0;padding:${NOTE_PRESENTATION.padding}px;text-align:left;white-space:pre;overflow:hidden;font:inherit;color:inherit;background:transparent;border:0;border-radius:0;cursor:pointer}
.annotation-editor .ae-pin{position:absolute;z-index:5;width:${HIT_TARGET_CSS_PX}px;height:${HIT_TARGET_CSS_PX}px;margin:-${HIT_TARGET_CSS_PX / 2}px 0 0 -${HIT_TARGET_CSS_PX / 2}px;padding:0;border:0;border-radius:50%;background:transparent;display:flex;align-items:center;justify-content:center;pointer-events:auto;cursor:grab;touch-action:none}
.annotation-editor[data-pin-drag=on] .ae-pin{cursor:grabbing}
.ae-pin-face{display:flex;align-items:center;justify-content:center;box-sizing:border-box;width:${NOTE_PRESENTATION.pin}px;height:${NOTE_PRESENTATION.pin}px;border:1px solid #fff;border-radius:50%;background:${NOTE_PRESENTATION.pinBackground};color:${NOTE_PRESENTATION.ink};box-shadow:0 1px 3px #0005;font:600 12px/1 system-ui,sans-serif;pointer-events:none}
.ae-boundary{position:absolute;z-index:1;border-right:2px dashed #b45309;border-bottom:2px dashed #b45309;pointer-events:none}
.ae-boundary-label{position:absolute;z-index:1;font-size:11px;line-height:16px;color:#7c2d12;background:#fff8ec;padding:0 6px;border-radius:4px;pointer-events:none}
/* Panels open under the top bar so nothing sits at the bottom of a reading screen. */
.ae-panel{position:absolute;z-index:6;top:48px;left:12px;right:auto;background:var(--ae-panel);border:1px solid var(--ae-border);border-radius:12px;box-shadow:0 8px 28px #25324d26;pointer-events:auto;padding:8px;display:flex;flex-direction:column;gap:6px;max-height:calc(100% - 64px);overflow:auto;overscroll-behavior:contain}
.ae-panel[hidden]{display:none}
.ae-opinions{width:min(420px,calc(100% - 24px))}
.ae-opinions-head{display:flex;align-items:center;justify-content:space-between;font-size:13px;font-weight:600;padding:0 4px}
.ae-opinions-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}
.ae-row{display:flex;flex-direction:column;gap:2px;padding:6px;border:1px solid var(--ae-border);border-radius:8px;cursor:pointer}
.ae-row:hover{background:var(--ae-selected)}
.ae-row-title{font-size:13px;font-weight:600}
.ae-row-text{font-size:13px;line-height:18px;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--ae-ink)}
.ae-row-state{font-size:11px;line-height:16px;color:var(--ae-muted)}
.ae-row-actions{display:flex;flex-wrap:wrap;gap:4px}
.ae-row-actions button{min-height:44px;font-size:12px;border-color:var(--ae-border)}
.ae-lifetime{font-size:11px;line-height:16px;color:var(--ae-muted);padding:0 4px}
.ae-desc textarea,.ae-editor textarea{width:100%;resize:vertical;background:var(--ae-panel);color:var(--ae-ink);border:1px solid var(--ae-border);border-radius:8px;padding:8px;font:inherit;font-size:14px}
.ae-desc-count{font-size:11px;color:var(--ae-muted);text-align:right}
/* The note editor opens under the top bar, so its Done and Cancel are always on screen. */
.ae-editor{position:absolute;z-index:7;left:12px;top:48px;width:min(360px,calc(100% - 24px));display:flex;flex-direction:column;gap:6px;padding:8px;background:${NOTE_PRESENTATION.background};color:${NOTE_PRESENTATION.ink};border:1px solid #c9a94d;border-radius:6px;box-shadow:0 4px 20px #0004;pointer-events:auto}
.ae-editor[hidden]{display:none}
.ae-editor textarea{background:#fff8d6;border-color:#c9a94d;color:${NOTE_PRESENTATION.ink};font:16px/20px system-ui,sans-serif;min-height:72px}
.ae-editor-title{font-size:14px;display:flex;justify-content:space-between;gap:8px}
.ae-editor-actions{display:flex;gap:4px;flex-wrap:wrap}
.ae-editor-actions button{flex:1;min-width:64px;border-color:#c9a94d;background:#fff8d6;color:${NOTE_PRESENTATION.ink}}
.ae-hint,.ae-status{position:absolute;z-index:8;top:48px;left:12px;max-width:min(420px,calc(100% - 24px));padding:6px 10px;border-radius:8px;background:var(--ae-panel);border:1px solid var(--ae-border);font-size:12px;line-height:18px;color:var(--ae-ink);pointer-events:none;overflow-wrap:anywhere}
.ae-hint:empty,.ae-status:empty{display:none}
.ae-hint:has(+ .ae-status:not(:empty)){display:none}
.ae-status[data-kind=error]{color:#b23b3b}
.ae-reattach-note{position:absolute;z-index:9;left:12px;top:48px;max-width:calc(100% - 24px);padding:6px 10px;border-radius:8px;background:var(--ae-panel);border:1px solid var(--ae-accent);font-size:12px;pointer-events:auto}
.ae-reattach-note[hidden]{display:none}
.ae-reattach-note button{min-height:44px;margin-left:6px}
@media(pointer:coarse){
  .ae-panel,.ae-editor,.ae-hint,.ae-status,.ae-reattach-note{top:60px}
}
@media(max-width:600px){
  .ae-panel,.ae-editor,.ae-hint,.ae-status,.ae-reattach-note{left:8px;max-width:calc(100% - 16px)}
  .ae-opinions,.ae-editor{width:calc(100% - 16px)}
}
.annotation-editor[data-theme=dark]{--ae-panel:#23262d;--ae-ink:#eceef3;--ae-muted:#a5adbc;--ae-border:#353a45;--ae-accent:#a8c4ef;--ae-selected:#29374b}
.annotation-editor[data-theme=light]{--ae-panel:#fff;--ae-ink:#24272f;--ae-muted:#646b79;--ae-border:#e1e6ed;--ae-accent:#425f8a;--ae-selected:#edf2f9}
@media(prefers-color-scheme:dark){.annotation-editor{--ae-panel:#23262d;--ae-ink:#eceef3;--ae-muted:#a5adbc;--ae-border:#353a45;--ae-accent:#a8c4ef;--ae-selected:#29374b}}
`;
const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(value, max));
const KEY_STEPS: Readonly<Record<string, Point>> = Object.freeze({ ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } });
const PAGE_KEYS: ReadonlySet<string> = new Set([' ', 'PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
const pointsCount = (text: string): number => Array.from(text).length;
const isInput = (target: EventTarget | null): boolean => target instanceof Element && !!target.closest('textarea,input,select,[contenteditable=true]');
const sameView = (a: ViewWindow, b: ViewWindow): boolean => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
/** Delivery of one mark: image and text, compared with the revision the mark has now. */
export type DeliveryState = 'added' | 'text-only' | 'changed' | 'not-added';
export function deliveryStateOf(mark: { readonly id: string; readonly rev: number; readonly kind?: string },
  record: DeliveryRecord | undefined, isNote: boolean): DeliveryState {
  if (!record) return 'not-added';
  if (record.image === mark.rev) return 'added';
  if (isNote && record.text === mark.rev) return 'text-only';
  return record.image !== null || record.text !== null ? 'changed' : 'not-added';
}
const REASON_KEY: Readonly<Record<UncertainReason, AnnotationCopyKey>> = Object.freeze({
  unmeasured: 'reasonUnmeasured', released: 'reasonReleased', reloaded: 'reasonReloaded', 'layout-changed': 'reasonLayout', moved: 'reasonMoved',
  'unsupported-target': 'reasonUnsupported', detached: 'reasonDetached', limit: 'reasonLimit', unavailable: 'reasonUnavailable',
});
const LOCATE_KEY: Readonly<Record<LocateReason, AnnotationCopyKey>> = Object.freeze({
  'unsupported-target': 'locateUnsupported', 'layout-changed': 'locateLayout', unmeasured: 'locating', released: 'reasonReleased', reloaded: 'locateLayout',
  moved: 'locateLayout', detached: 'locateLayout', limit: 'locateUnavailable', unavailable: 'locateUnavailable', 'no-bridge': 'locateUnavailable',
  timeout: 'locateTimeout', 'no-view': 'locateNoView',
});

/** Mounts the feedback editor over the document frame. It owns no Host, bridge or session; the caller supplies every reading. */
export function mountAnnotationEditor(container: HTMLElement, input: AnnotationEditorInput): AnnotationEditor {
  const doc = container.ownerDocument, win = doc.defaultView!;
  let model = input.model, tool: AnnotationTool = 'read';
  let locale: AnnotationLocale = input.locale ?? 'en';
  let destroyed = false, transferBusy = false, transferBlockedReason: string | null = null, transferring = false;
  let noteDraft: string | null = model.pending?.kind === 'note' ? model.pending.text : null;
  let descriptionDraft = model.content.description;
  let delivery: ReadonlyMap<string, DeliveryRecord> = new Map();
  let view: ViewWindow | null = null, displayView: ViewWindow | null = null, measurement: Measurement | null = null;
  const displayOffsets = new Map<string, { key: string; offset: Point }>();
  const locateQueue: LocateJob[] = [];
  let locateCallBusy = false;
  // Keyboard target: a bounded cursor on the stage. Arrows move it, Enter chooses it, and Escape cancels a reattach.
  let keyCursor: Point | null = null;
  let marksVisible = true, locating = false, reattach: { kind: 'note'; id: string } | null = null;
  let semanticRevision = 0, lastNotified: EditorSnapshot | undefined;
  let gesture: { id: number; kind: 'paper' | 'pin'; start: Point; grab?: Point; moved?: boolean; view: ViewWindow | null } | null = null;
  // The pin being dragged and its live local position. The card does not move; only the pin and its leader do.
  let pinDrag: { noteId: string; start: Point; local: Point; moved: boolean } | null = null;
  // The one-line place hint under the bar shows for three seconds after place mode starts.
  let placeHintVisible = false;
  let hintTimer: ReturnType<typeof setTimeout> | null = null;
  const folded = new Set<string>();
  let frontNote: string | null = null;
  // The one note whose overflow menu is open. Escape and any other action close it.
  let openCardMenu: string | null = null;
  let locateToken: object | null = null;
  const cleanup: (() => void)[] = [];
  const tr = (key: AnnotationCopyKey, values?: Readonly<Record<string, string | number>>): string => annotationText(locale, key, values);
  const localizers: (() => void)[] = [];
  const bind = (apply: () => void): void => { localizers.push(apply); apply(); };
  const node = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
    const element = doc.createElement(tag); element.className = className; element.textContent = text; return element;
  };
  const root = node('section', 'annotation-editor'); root.dataset.tool = tool; root.dataset.marks = ''; root.dataset.chrome = '';
  bind(() => root.setAttribute('aria-label', tr('editorLabel')));
  const style = node('style'); style.textContent = CSS;
  const stage = node('div', 'ae-stage'); stage.tabIndex = -1; bind(() => stage.setAttribute('aria-label', tr('stageLabel')));
  const caption = node('div', 'ae-caption'); bind(() => { caption.textContent = model.source.metadata.documentName ?? tr('documentFallback'); });
  const boundary = node('div', 'ae-boundary'); boundary.hidden = true; boundary.setAttribute('aria-hidden', 'true');
  const boundaryLabel = node('div', 'ae-boundary-label'); boundaryLabel.hidden = true; bind(() => { boundaryLabel.textContent = tr('boundaryGuide'); });
  const overlay = node('div', 'ae-overlay');
  const links = doc.createElementNS(SVG, 'svg'); links.classList.add('ae-links'); links.setAttribute('aria-hidden', 'true');
  overlay.append(links);
  // Above the overlay, so the keyboard target stays visible over pins and cards.
  const keyTarget = node('div', 'ae-key-target'); keyTarget.setAttribute('aria-hidden', 'true'); keyTarget.hidden = true;
  stage.append(boundary, boundaryLabel, overlay, keyTarget);

  // The note editor: a raw draft stays here until Done or Cancel, whichever tool is selected.
  const editor = node('div', 'ae-editor'); editor.hidden = true;
  const editorTitle = node('div', 'ae-editor-title'), noteCount = node('span');
  const noteInput = node('textarea'); noteInput.value = noteDraft ?? ''; bind(() => noteInput.setAttribute('aria-label', tr('noteInputLabel')));
  const editorActions = node('div', 'ae-editor-actions');
  const button = (label: string, parent: HTMLElement, run: () => void): HTMLButtonElement => {
    const b = node('button', '', label); b.type = 'button'; b.setAttribute('aria-label', label); b.title = label; b.addEventListener('click', run); parent.append(b); return b;
  };
  const textButton = (key: AnnotationCopyKey, parent: HTMLElement, run: () => void): HTMLButtonElement => {
    const b = button('', parent, run); bind(() => { const label = tr(key); b.textContent = label; b.setAttribute('aria-label', label); b.title = label; }); return b;
  };
  const complete = textButton('done', editorActions, () => finishNote());
  const cancelNote = textButton('cancel', editorActions, () => cancelNoteDraft());
  const removeNote = textButton('remove', editorActions, () => deleteEditedNote());
  editorTitle.append(noteCount); editor.append(editorTitle, noteInput, editorActions);
  const opinionsPanel = node('div', 'ae-panel ae-opinions'); opinionsPanel.hidden = true; opinionsPanel.setAttribute('role', 'region');
  bind(() => opinionsPanel.setAttribute('aria-label', tr('opinionsTitle')));
  const opinionsHead = node('div', 'ae-opinions-head'), opinionsHeading = node('span'); bind(() => { opinionsHeading.textContent = tr('opinionsTitle'); });
  const opinionsClose = node('button'); opinionsClose.type = 'button'; opinionsClose.textContent = '×'; bind(() => { opinionsClose.setAttribute('aria-label', tr('cancel')); });
  opinionsClose.addEventListener('click', () => closeOpinions(true));
  opinionsHead.append(opinionsHeading, opinionsClose);
  const opinionsList = node('ul', 'ae-opinions-list'); opinionsList.setAttribute('aria-live', 'polite');
  const lifetime = node('p', 'ae-lifetime'); bind(() => { lifetime.textContent = tr('opinionsLifetime'); });
  const descriptionLabel = node('label', 'ae-row-title'); bind(() => { descriptionLabel.textContent = tr('descriptionTitle'); });
  const descriptionInput = node('textarea'); bind(() => descriptionInput.setAttribute('aria-label', tr('descriptionLabel'))); descriptionInput.value = descriptionDraft;
  const descriptionCount = node('div', 'ae-desc-count');
  const descriptionApply = textButton('descriptionApply', opinionsPanel, () => applyDescription());
  const descriptionBox = node('div', 'ae-desc'); descriptionBox.append(descriptionLabel, descriptionInput, descriptionCount, descriptionApply);
  opinionsPanel.append(opinionsHead, opinionsList, lifetime, descriptionBox);
  const reattachNote = node('div', 'ae-reattach-note'); reattachNote.hidden = true; reattachNote.setAttribute('role', 'status');
  const reattachText = node('span'); textButton('cancel', reattachNote, () => cancelReattach());
  reattachNote.prepend(reattachText);
  const hint = node('div', 'ae-hint'); hint.setAttribute('role', 'note');
  const status = node('div', 'ae-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  root.append(style, caption, stage, opinionsPanel, reattachNote, editor, hint, status);
  container.append(root);

  const on = (target: EventTarget, name: string, handler: EventListener, options?: AddEventListenerOptions): void => {
    target.addEventListener(name, handler, options); cleanup.push(() => target.removeEventListener(name, handler, options));
  };
  function snapshot(): EditorSnapshot {
    const summary = annotationStatus(model), draft = descriptionDraft !== model.content.description;
    return Object.freeze({ model, noteDraft, descriptionDraft, dirty: summary.dirty || draft || !!noteDraft?.trim(),
      canExport: summary.canDeliver && !draft && !gesture && !locating,
      placing: tool === 'note' && !model.pending, marksVisible, transferring, transferBlockedReason });
  }
  function notify(): void {
    if (destroyed) return;
    const next = snapshot();
    if (lastNotified && (lastNotified.model !== next.model || lastNotified.noteDraft !== next.noteDraft
      || lastNotified.descriptionDraft !== next.descriptionDraft || lastNotified.canExport !== next.canExport)) semanticRevision++;
    lastNotified = next; input.onChange?.(next);
  }
  function message(text: string, kind: 'info' | 'error' = 'info'): void { status.textContent = text; status.dataset.kind = kind; }
  function dispatch(action: AnnotationAction): ModelResult {
    const result = applyAnnotation(model, action); model = result.model;
    if (result.reason) message(result.reason.message, 'error');
    else if (action.type !== 'gesture.cancel') message('', 'info');
    notify(); return result;
  }
  /** Document coordinates of a point given in the stage (viewport CSS px) under the view it was measured in. */
  const docOf = (local: Point, at: ViewWindow): Point => ({ x: local.x + at.x, y: local.y + at.y });
  const localOf = (doc: Point, at: ViewWindow): Point => ({ x: doc.x - at.x, y: doc.y - at.y });
  const shifted = (point: Point, offset: Point): Point => ({ x: point.x + offset.x, y: point.y + offset.y });
  function displayOffset(id: string, place: Placement): Point {
    const key = JSON.stringify([place.gen, place.anchorId, place.rect.x, place.rect.y, place.rect.width, place.rect.height, place.verified ?? true]);
    let tracked = displayOffsets.get(id);
    if (!tracked || tracked.key !== key) tracked = { key, offset: { x: 0, y: 0 } };
    const current = currentAnchorOffset(place, measurement);
    if (current) tracked.offset = current;
    displayOffsets.set(id, tracked);
    return tracked.offset;
  }
  function stageLocal(event: PointerEvent): Point {
    const rect = stage.getBoundingClientRect(); return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }
  function release(): void {
    const old = gesture; gesture = null;
    if (old && stage.hasPointerCapture?.(old.id)) stage.releasePointerCapture(old.id);
  }
  function cancelNoteDraft(): void {
    // Cancel is the person's own choice: it drops this raw draft, and only this one.
    release(); locateToken = null; locating = false;
    dispatch({ type: 'gesture.cancel' }); noteDraft = null; render(); stage.focus({ preventScroll: true });
  }
  function deleteEditedNote(): void {
    const id = model.pending?.kind === 'note' ? model.pending.noteId : null;
    if (!id) return;
    const cancelled = applyAnnotation(model, { type: 'gesture.cancel' }).model;
    const result = applyAnnotation(cancelled, { type: 'note.delete', noteId: id });
    if (result.reason) { message(result.reason.message, 'error'); notify(); return; }
    model = result.model; noteDraft = null; folded.delete(id); render(); notify(); stage.focus({ preventScroll: true });
  }
  function finishNote(): boolean {
    if (model.pending?.kind !== 'note') return true;
    const text = dispatch({ type: 'note.text', text: noteDraft ?? model.pending.text });
    if (text.reason) { renderControls(); return false; }
    const edited = model.pending.noteId;
    const r = dispatch({ type: 'gesture.commit' });
    if (r.reason) { renderControls(); return false; }
    // A new note is finished in Read, so the document can be read straight away. Pen stays selected after a stroke, as before.
    frontNote = edited ?? model.content.notes[model.content.notes.length - 1]?.id ?? null;
    noteDraft = null;
    if (!edited) setRead();
    render(); notify(); stage.focus({ preventScroll: true }); return true;
  }
  function applyDescription(): void {
    if (descriptionDraft !== model.content.description) dispatch({ type: 'description', text: descriptionDraft });
    renderControls();
    if (!model.content.description && descriptionDraft) descriptionInput.focus({ preventScroll: true });
  }
  /** Begins a note from a verified placement, or an edit of an existing note. Nothing is created until the locate call succeeds. */
  function beginNote(local: Point, at: ViewWindow, existing?: StickyNote): void {
    if (gesture || locating) return;
    if (model.pending && !finishNote()) return;
    if (existing) {
      const r = dispatch({ type: 'note.begin', position: existing.position, noteId: existing.id });
      if (r.reason) return;
      frontNote = existing.id; noteDraft = model.pending?.kind === 'note' ? model.pending.text : '';
      noteInput.value = noteDraft; render(); noteInput.focus({ preventScroll: true }); notify();
      return;
    }
    const doc = docOf(local, at);
    if (!pointInImage(doc, DOCUMENT_BOUND)) { message(tr('outsideArea'), 'error'); return; }
    startLocate(local, { x: local.x - 2, y: local.y - 2, width: 4, height: 4 }, at, (result) => {
      const draft = noteDraft;
      const r = dispatch({ type: 'note.begin', position: doc, place: result.place });
      if (r.reason) return;
      noteDraft = draft ?? ''; noteInput.value = noteDraft;
      if (draft !== null) dispatch({ type: 'note.text', text: draft });
      render(); noteInput.focus({ preventScroll: true }); notify();
    });
  }
  function pumpLocateQueue(): void {
    if (locateCallBusy) return;
    while (locateQueue.length) {
      const job = locateQueue.shift()!;
      if (destroyed || !input.locate || !job.current()) { job.resolve(null); continue; }
      locateCallBusy = true;
      let request: Promise<LocateResult>;
      try { request = Promise.resolve(input.locate(job.point, job.bounds)); }
      catch (reason) { request = Promise.reject(reason); }
      void request.then(job.resolve, job.reject).finally(() => { locateCallBusy = false; pumpLocateQueue(); });
      return;
    }
  }
  /** The document bridge has one watched-anchor set, so serialize probes while keeping drawing input itself synchronous. */
  function enqueueLocate(point: Point, bounds: Rect, current: () => boolean, priority: 'interactive' | 'drawing'): Promise<LocateResult | null> {
    return new Promise((resolve, reject) => {
      const job: LocateJob = { point, bounds, current, resolve, reject };
      if (priority === 'interactive') locateQueue.unshift(job); else locateQueue.push(job);
      pumpLocateQueue();
    });
  }
  function startLocate(local: Point, bounds: Rect, at: ViewWindow, apply: (result: LocateSuccess) => void, refuse?: () => void): void {
    if (!input.locate) { message(tr('locateUnavailable'), 'error'); refuse?.(); return; }
    const token = {}; locateToken = token; locating = true; message(tr('locating')); renderControls();
    const fail = (key: AnnotationCopyKey): void => { locateToken = null; locating = false; message(tr(key), 'error'); refuse?.(); renderControls(); notify(); };
    void enqueueLocate(local, bounds, () => locateToken === token, 'interactive').then((result) => {
      if (!result || destroyed || locateToken !== token) return;
      if (!result.ok) return fail(LOCATE_KEY[result.reason]);
      // A probe measured at another scroll position than the press cannot be placed; the person presses again.
      if (!sameView(result.view, at)) return fail('locateLayout');
      locateToken = null; locating = false;
      apply(result); renderControls(); notify();
    }, () => { if (locateToken === token) fail('locateTimeout'); });
  }
  /** Runs a tool change now, unless a drag or a placement is in progress; nothing is dropped. */
  function whenSettled(run: () => void): void {
    if (gesture) { message(tr('finishDrawingFirst'), 'error'); return; }
    if (locating) { message(tr('locating')); return; }
    run();
  }
  function stopPlaceHint(): void {
    if (hintTimer) { clearTimeout(hintTimer); hintTimer = null; }
    placeHintVisible = false;
  }
  function showPlaceHint(): void {
    placeHintVisible = true;
    if (hintTimer) clearTimeout(hintTimer);
    hintTimer = setTimeout(() => { hintTimer = null; placeHintVisible = false; if (!destroyed) renderControls(); }, 3_000);
  }
  function setRead(): void {
    stopPlaceHint();
    tool = 'read';
  }
  function startNotePlacement(): void {
    whenSettled(() => {
      cancelReattach(false); closeOpinions(false); message('');
      tool = 'note'; showPlaceHint(); render();
      stage.focus({ preventScroll: true });
    });
  }
  function placeNoteAtCenter(): void {
    whenSettled(() => {
      if (!view) { message(tr('locateNoView'), 'error'); return; }
      if (model.pending && !finishNote()) return;
      cancelReattach(false); closeOpinions(false); stopPlaceHint();
      tool = 'note'; beginNote(stageCenter(), view); render();
    });
  }
  function toggleOpinions(): void { if (opinionsPanel.hidden) openOpinions(); else closeOpinions(false); }
  function openOpinions(): void {
    stopPlaceHint();
    opinionsPanel.hidden = false; renderOpinions();
    opinionsPanel.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
  }
  function closeOpinions(restoreFocus: boolean): void {
    if (opinionsPanel.hidden) return;
    opinionsPanel.hidden = true;
    if (restoreFocus) stage.focus({ preventScroll: true });
  }
  function history(type: 'undo' | 'redo'): void {
    if (model.pending || gesture || locating) return;
    dispatch({ type });
    // Undo/redo of the committed description replaces the raw draft; otherwise a pending draft survives.
    descriptionDraft = model.content.description; descriptionInput.value = descriptionDraft;
    render(); notify();
  }
  function setMarksVisible(next: boolean): void { marksVisible = next; root.dataset.marks = next ? '' : 'hidden'; notify(); }
  function toggleMarks(): boolean { setMarksVisible(!marksVisible); render(); return marksVisible; }
  async function deliver(): Promise<void> {
    if (!input.onTransfer || transferBlockedReason || transferring || transferBusy || !snapshot().canExport || destroyed) return;
    const revision = semanticRevision;
    transferring = true; message(''); renderControls(); notify();
    try {
      const result = await input.onTransfer(model);
      // Only a real acknowledgement says "added", and only a known refusal says "not added". Anything else may have reached the chat.
      if (!destroyed && revision === semanticRevision) {
        message(result?.acknowledged === true ? tr('transferred') : tr(result?.notAdded === true ? 'transferNotAdded' : 'transferUnconfirmed'),
          result?.acknowledged === true ? 'info' : 'error');
      }
    } catch { if (!destroyed) message(tr('transferFailed'), 'error'); }
    finally { transferring = false; if (!destroyed) { renderControls(); notify(); } }
  }
  // Rendering from the model, the measurement and the delivery records. Nothing here changes MODEL.
  /** Notes are drawn at their last position, or follow a fresh reading of the same anchor. Export still uses strict verdicts. */
  function visibleNotes(at: ViewWindow): { note: StickyNote; offset: Point }[] {
    return model.content.notes.flatMap(note => {
      const offset = displayOffset(note.id, note.place), pin = shifted(note.position, offset);
      const onView = pin.x >= at.x && pin.x <= at.x + at.width && pin.y >= at.y && pin.y <= at.y + at.height;
      return onView || pinDrag?.noteId === note.id ? [{ note, offset }] : [];
    });
  }
  /** The numbered pin is the pointer and keyboard target that moves what the note points at. */
  function renderPin(note: StickyNote, local: Point, foldedShape: boolean): void {
    const pin = button(tr('noteMovePin', { number: note.number }), overlay, () => {});
    pin.className = 'ae-pin'; pin.dataset.pinNote = note.id;
    pin.setAttribute('aria-label', tr('noteMovePin', { number: note.number }));
    pin.title = foldedShape ? tr('noteUnfold', { number: note.number }) : tr('noteMovePin', { number: note.number });
    pin.setAttribute('aria-expanded', String(!foldedShape));
    pin.replaceChildren(node('span', 'ae-pin-face', String(note.number)));
    pin.style.left = `${local.x}px`; pin.style.top = `${local.y}px`;
    pin.addEventListener('click', event => {
      if (event.detail === 0) { startReattach('note', note.id); return; }
      if (foldedShape) setFolded(note.id, false);
    });
  }
  function renderNote(note: StickyNote, at: ViewWindow, offset: Point): void {
    const pending = model.pending, editing = pending?.kind === 'note' && pending.noteId === note.id;
    const local = pinDrag?.noteId === note.id ? pinDrag.local : localOf(shifted(note.position, offset), at);
    if (folded.has(note.id) && !editing) { renderPin(note, local, true); return; }
    // The lines and the height come from the layout the PNG also uses, so the card on screen is the card in the image.
    const layout = noteCardLayout(note.text);
    const card = node('div', 'ae-paper'); card.dataset.noteId = note.id;
    card.classList.toggle('is-front', frontNote === note.id);
    const head = node('div', 'ae-note-head'); card.append(head);
    const handle = button(tr('noteMove', { number: note.number }), head, () => {}); handle.className = 'ae-note-handle';
    handle.textContent = tr('noteMoveText', { number: note.number }); handle.dataset.movePaper = note.id;
    const fold = button(tr('noteFold', { number: note.number }), head, () => setFolded(note.id, true));
    fold.className = 'ae-note-fold'; fold.textContent = tr('noteFoldText'); fold.setAttribute('aria-expanded', 'true');
    const more = button(tr('noteMenu', { number: note.number }), head, () => toggleCardMenu(note.id));
    more.className = 'ae-note-more'; more.textContent = '⋯'; more.setAttribute('aria-expanded', String(openCardMenu === note.id));
    const body = button(tr('noteEdit', { number: note.number }), card, () => beginNote({ x: 0, y: 0 }, at, note));
    body.className = 'ae-note-body'; body.textContent = layout.lines.join('\n');
    const menu = node('div', 'ae-card-menu'); menu.hidden = openCardMenu !== note.id;
    button(tr('remove'), menu, () => { openCardMenu = null; dispatch({ type: 'note.delete', noteId: note.id }); folded.delete(note.id); render(); notify(); });
    card.append(menu);
    // The numbered pin marks the target as the PNG does. The card is placed by the same clamp, and its leader ends on the card.
    const baseOrigin = pending?.kind === 'paper' && pending.noteId === note.id ? pending.paper : notePaperOrigin(note.position, DOCUMENT_BOUND, note.paper);
    const origin = shifted(baseOrigin, offset);
    renderPin(note, local, false);
    overlay.append(card);
    const box = placeCard(localOf(origin, at), { width: NOTE_PRESENTATION.width, height: layout.height }, { width: at.width, height: at.height }, NOTE_PRESENTATION.margin);
    Object.assign(card.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` });
    renderLeader(local, box);
  }
  function renderLeader(target: Point, box: Rect): void {
    const leader = noteLeader(target, box);
    if (!leader) return;
    for (const className of ['ae-leader-halo', 'ae-leader']) {
      const line = doc.createElementNS(SVG, 'line'); line.setAttribute('class', className);
      line.setAttribute('x1', String(leader.from.x)); line.setAttribute('y1', String(leader.from.y));
      line.setAttribute('x2', String(leader.to.x)); line.setAttribute('y2', String(leader.to.y));
      links.append(line);
    }
  }
  function toggleCardMenu(noteId: string): void {
    openCardMenu = openCardMenu === noteId ? null : noteId; render();
    if (openCardMenu) root.querySelector<HTMLButtonElement>(`.ae-paper[data-note-id="${noteId}"] .ae-card-menu button`)?.focus({ preventScroll: true });
  }
  function setFolded(noteId: string, next: boolean): void {
    if (gesture || locating || model.pending) return;
    if (next) folded.add(noteId); else folded.delete(noteId);
    render();
    root.querySelector<HTMLElement>(`[data-pin-note="${noteId}"],[data-move-paper="${noteId}"]`)?.focus({ preventScroll: true });
  }
  function renderPlaced(): void {
    links.replaceChildren(); overlay.replaceChildren(links);
    const at = view ?? displayView;
    const p = model.pending;
    root.dataset.pinDrag = pinDrag ? 'on' : 'off';
    if (at) {
      for (const { note, offset } of visibleNotes(at)) renderNote(note, at, offset);
      // A note being created shows its pin at its chosen spot until its text is finished, even during a reading gap.
      if (p?.kind === 'note' && !p.noteId) {
        const pin = node('span', 'ae-pin-face', '+'); const wrap = button(tr('newNoteTitle'), overlay, () => {});
        wrap.className = 'ae-pin'; wrap.tabIndex = -1; wrap.setAttribute('aria-hidden', 'true'); wrap.replaceChildren(pin);
        const local = localOf(p.position, at); wrap.style.left = `${local.x}px`; wrap.style.top = `${local.y}px`;
      }
    }
    // Boundary guidance follows the bound's edges while a note can be placed.
    if (at) {
      const right = DOCUMENT_BOUND.width - at.x, bottom = DOCUMENT_BOUND.height - at.y;
      const showRight = right >= 0 && right <= at.width, showBottom = bottom >= 0 && bottom <= at.height;
      boundary.hidden = !(showRight || showBottom);
      if (!boundary.hidden) {
        Object.assign(boundary.style, { left: '0px', top: '0px', width: `${Math.min(at.width, Math.max(0, right))}px`, height: `${Math.min(at.height, Math.max(0, bottom))}px` });
      }
      boundaryLabel.hidden = boundary.hidden;
      if (!boundaryLabel.hidden) Object.assign(boundaryLabel.style, { right: '8px', top: '48px' });
    } else { boundary.hidden = true; boundaryLabel.hidden = true; }
  }
  /** Opinion rows: every note, with its placement and delivery state. A state line appears only when it differs from the default. */
  function renderOpinions(): void {
    opinionsList.replaceChildren();
    const rows: { note: StickyNote; label: string; text: string; state: string[]; actions: [string, () => void][] }[] = [];
    const notes = [...model.content.notes].sort((a, b) => a.number - b.number);
    for (const note of notes) {
      const verdict = noteVerdict(note, measurement);
      const deliveryState = deliveryStateOf(note, delivery.get(note.id), true);
      const reasons: string[] = [];
      if (verdict.state === 'uncertain') reasons.push(tr(REASON_KEY[verdict.reason ?? 'unavailable']));
      else if (verdict.state === 'offscreen') reasons.push(tr('placementOffscreen'));
      if (deliveryState !== 'added') reasons.push(tr(deliveryState === 'text-only' ? 'deliveryTextOnly' : deliveryState === 'changed' ? 'deliveryChanged' : 'deliveryNot'));
      rows.push({ note, label: tr('rowNote', { number: note.number }), text: note.text || tr('rowEmptyText'), state: reasons,
        actions: [[tr('noteEdit', { number: note.number }), () => editFromList(note)],
          [tr('deleteRow'), () => { dispatch({ type: 'note.delete', noteId: note.id }); folded.delete(note.id); render(); }]] });
    }
    if (rows.length === 0) {
      const empty = node('li', 'ae-row-state', tr('opinionsEmpty')); opinionsList.append(empty);
    }
    for (const row of rows) {
      const item = node('li', 'ae-row'); item.dataset.markId = row.note.id;
      item.append(node('span', 'ae-row-title', row.label));
      if (row.text) item.append(node('span', 'ae-row-text', row.text));
      if (row.state.length) item.append(node('span', 'ae-row-state', row.state.join(' · ')));
      const actions = node('div', 'ae-row-actions');
      for (const [label, run] of row.actions) button(label, actions, run);
      item.append(actions);
      item.addEventListener('click', event => { if ((event.target as Element).closest('button')) return; focusNote(row.note); });
      opinionsList.append(item);
    }
  }
  /** Brings one note to the front. The sandboxed document cannot be scrolled from the App, so an off-view note says so. */
  function focusNote(note: StickyNote): void {
    const at = view ?? displayView;
    const local = at ? localOf(shifted(note.position, displayOffset(note.id, note.place)), at) : null;
    if (!at || !local || local.x < 0 || local.y < 0 || local.x > at.width || local.y > at.height) { message(tr('noteOffscreen')); return; }
    frontNote = note.id; closeOpinions(false); render(); message('');
  }
  function editFromList(note: StickyNote): void {
    closeOpinions(false);
    const at = view ?? { x: 0, y: 0, width: 0, height: 0 };
    beginNote({ x: 0, y: 0 }, at, note);
    stage.focus({ preventScroll: true });
  }
  function startReattach(kind: 'note', id: string): void {
    if (gesture || locating) { message(tr('finishDrawingFirst'), 'error'); return; }
    if (model.pending && !finishNote()) return;
    reattach = { kind, id }; closeOpinions(false); keyCursor = stageCenter(); render();
    const label = tr('reattachNote', { number: model.content.notes.find(n => n.id === id)?.number ?? 0 });
    reattachText.textContent = tr('chooseNewPlace', { label });
    stage.focus({ preventScroll: true });
  }
  function stageCenter(): Point {
    const box = stage.getBoundingClientRect(); return { x: box.width / 2, y: box.height / 2 };
  }
  // The keyboard target serves reattach and a note about to be placed. Pointer input never shows it.
  function keyTargetActive(): boolean {
    return !!view && !gesture && !locating && (!!reattach || (tool === 'note' && !model.pending));
  }
  function placeKeyTarget(): void {
    const show = keyCursor !== null && keyTargetActive();
    keyTarget.hidden = !show;
    if (show && keyCursor) { keyTarget.style.left = `${keyCursor.x}px`; keyTarget.style.top = `${keyCursor.y}px`; }
  }
  // The cursor stays inside the stage, which is the document window at 1:1; a step is 8 CSS px, or 40 with Shift.
  function moveKeyTarget(direction: Point, step: number): void {
    const box = stage.getBoundingClientRect(), start = keyCursor ?? stageCenter();
    keyCursor = Object.freeze({ x: clamp(start.x + direction.x * step, 0, box.width), y: clamp(start.y + direction.y * step, 0, box.height) });
    placeKeyTarget();
  }
  function cancelReattach(announce = true): void {
    if (!reattach) return;
    reattach = null; locateToken = null; locating = false; render();
    if (announce) { message(tr('escapeCancelled')); stage.focus({ preventScroll: true }); }
  }
  function completeReattach(local: Point, at: ViewWindow): void {
    const target = reattach; if (!target) return;
    reattachNoteAt(target.id, local, at);
  }
  /** Re-anchors one note at a local point using the existing verified reattach path, shared by the keyboard cursor and a pin drag. */
  function reattachNoteAt(noteId: string, local: Point, at: ViewWindow): void {
    const note = model.content.notes.find(n => n.id === noteId);
    if (!note) { cancelReattach(false); return; }
    const doc = docOf(local, at);
    if (!pointInImage(doc, DOCUMENT_BOUND)) { message(tr('outsideArea'), 'error'); return; }
    startLocate(local, { x: local.x - 4, y: local.y - 4, width: 8, height: 8 }, at, (result) => {
      const offset = displayOffset(note.id, note.place);
      const paper = shifted(notePaperOrigin(note.position, DOCUMENT_BOUND, note.paper), offset);
      const r = dispatch({ type: 'note.reattach', noteId: note.id, position: doc, place: result.place, paper });
      if (!r.reason) message(tr('reattached'));
      reattach = null; render();
    });
  }
  function renderControls(): void {
    const p = model.pending;
    editor.hidden = p?.kind !== 'note';
    if (p?.kind === 'note') {
      const existing = model.content.notes.find(n => n.id === p.noteId);
      editorTitle.textContent = existing ? tr('noteTitle', { number: existing.number }) : tr('newNoteTitle');
      noteCount.textContent = `${pointsCount(noteDraft ?? p.text)}/200`;
      editorTitle.append(noteCount);
      noteInput.setAttribute('aria-label', tr('noteInputLabelCount', { count: pointsCount(noteDraft ?? p.text) }));
      complete.disabled = pointsCount(noteDraft ?? p.text) > ANNOTATION_LIMITS.noteCharacters;
      removeNote.hidden = !p.noteId;
    }
    cancelNote.hidden = !model.pending && !noteDraft;
    reattachNote.hidden = !reattach;
    // The description count and Apply follow every edit of the draft, not only the list's own render.
    descriptionCount.textContent = `${pointsCount(descriptionDraft)}/${ANNOTATION_LIMITS.descriptionCharacters}`;
    descriptionApply.disabled = pointsCount(descriptionDraft) > ANNOTATION_LIMITS.descriptionCharacters || descriptionDraft === model.content.description;
    setHint();
    root.dataset.tool = tool;
    root.dataset.draw = tool === 'note' || !!reattach ? 'on' : 'off';
    root.dataset.reattach = reattach ? 'on' : 'off';
    root.dataset.placing = tool === 'note' && !model.pending ? 'on' : 'off';
  }
  function setHint(): void {
    // Nothing sits at the bottom of a reading screen. The place hint follows the top bar and leaves after three seconds.
    hint.textContent = !reattach && tool === 'note' && !model.pending && placeHintVisible ? tr('hintPlaceNote') : '';
  }
  function renderOverlayOnly(): void { renderPlaced(); layoutOverlay(); }
  function layoutOverlay(): void { /* placement is computed in renderPlaced; layout is idempotent */ }
  function render(): void {
    const focused = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
    const focusedControl = focused?.dataset.movePaper ? `[data-move-paper="${focused.dataset.movePaper}"]`
      : focused?.dataset.pinNote ? `[data-pin-note="${focused.dataset.pinNote}"]` : '';
    for (const id of folded) if (!model.content.notes.some(note => note.id === id)) folded.delete(id);
    if (frontNote && !model.content.notes.some(note => note.id === frontNote)) frontNote = null;
    renderPlaced();
    renderControls();
    if (!opinionsPanel.hidden) renderOpinions();
    // Tab reaches the stage only when a keyboard placement can happen there.
    stage.tabIndex = tool === 'note' || !!reattach ? 0 : -1;
    placeKeyTarget();
    if (focusedControl) root.querySelector<HTMLButtonElement>(focusedControl)?.focus({ preventScroll: true });
  }
  function reflow(): void {
    if (destroyed) return;
    const height = root.getBoundingClientRect().height;
    root.dataset.compact = String(height > 0 && height < 300);
    renderOverlayOnly();
  }
  function setDelivery(next: ReadonlyMap<string, DeliveryRecord>): void {
    delivery = next; if (!destroyed) { render(); notify(); }
  }
  function observe(nextView: ViewWindow | null, next: Measurement | null): void {
    if (destroyed) return;
    view = nextView; measurement = next;
    if (nextView) displayView = nextView;
    else if (next) displayView = next.view;
    renderPlaced();
    if (!opinionsPanel.hidden) renderOpinions();
  }
  on(stage, 'keydown', raw => {
    const event = raw as KeyboardEvent;
    // Composition belongs to the text being typed, so no shortcut or cursor step runs during it.
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation();
      if (reattach) { cancelReattach(); return; }
      if (tool === 'note' && !model.pending) { stopPlaceHint(); setRead(); render(); message(tr('escapeCancelled')); return; }
    }
    if (keyTargetActive()) {
      const direction = KEY_STEPS[event.key];
      if (direction) { event.preventDefault(); moveKeyTarget(direction, event.shiftKey ? 40 : 8); return; }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        const at = view!, local = keyCursor ?? stageCenter();
        stopPlaceHint();
        if (reattach) completeReattach(local, at); else beginNote(local, at);
        return;
      }
    }
    if (event.target === stage && PAGE_KEYS.has(event.key) && root.dataset.draw === 'on') event.preventDefault();
  });
  on(root, 'keydown', raw => {
    const e = raw as KeyboardEvent;
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      // Escape closes only the innermost open popup, or cancels a gesture, a reattach choice or place mode.
      // A note being written is never dropped by Escape, so the draft stays.
      if (openCardMenu) { e.preventDefault(); e.stopPropagation(); openCardMenu = null; render(); return; }
      if (!opinionsPanel.hidden) { e.preventDefault(); e.stopPropagation(); closeOpinions(false); return; }
      if (reattach) { e.preventDefault(); e.stopPropagation(); cancelReattach(); return; }
      if (gesture) {
        e.preventDefault(); e.stopPropagation();
        pinDrag = null; release(); locateToken = null; locating = false; render(); notify(); message(tr('escapeCancelled'));
        return;
      }
      if (locateToken || locating) {
        e.preventDefault(); locateToken = null; locating = false; message(tr('escapeCancelled')); render(); notify(); return;
      }
      if (tool === 'note' && !model.pending) { e.preventDefault(); e.stopPropagation(); stopPlaceHint(); setRead(); render(); message(tr('escapeCancelled')); return; }
      return;
    }
    if (e.target === noteInput && (e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); finishNote(); return; }
    if (isInput(e.target)) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); history(e.shiftKey ? 'redo' : 'undo'); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (model.pending || gesture || locating) return;
    if (e.key.toLowerCase() === 'v') { e.preventDefault(); setRead(); render(); return; }
    if (e.key.toLowerCase() === 'n') { e.preventDefault(); startNotePlacement(); }
  });
  // Shortcuts also work when focus is on the top bar or the page body, not only inside the stage.
  on(doc, 'keydown', raw => {
    const e = raw as KeyboardEvent;
    if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (isInput(e.target) || root.contains(e.target as Node)) return;
    if (e.key.toLowerCase() === 'n') { e.preventDefault(); startNotePlacement(); return; }
    if (e.key === 'Escape' && !opinionsPanel.hidden) { e.preventDefault(); closeOpinions(false); return; }
    if (e.key === 'Escape' && tool === 'note' && !model.pending && !reattach) {
      e.preventDefault(); stopPlaceHint(); setRead(); render(); message(tr('escapeCancelled'));
    }
  });
  on(noteInput, 'input', () => {
    noteDraft = noteInput.value;
    if (model.pending?.kind === 'note') dispatch({ type: 'note.text', text: noteDraft });
    else { renderControls(); notify(); }
  });
  on(descriptionInput, 'input', () => { descriptionDraft = descriptionInput.value; renderControls(); notify(); });
  // Pointer input. The stage takes pointer events only for note placement and reattach; Read lets the document receive them.
  on(stage, 'pointerdown', (raw) => {
    const event = raw as PointerEvent;
    if (event.button !== 0 || gesture || locating) return;
    const pin = (event.target as Element).closest<HTMLElement>('[data-pin-note]');
    if (pin) { startPinDrag(event, pin.dataset.pinNote!); return; }
    // A card header moves only its paper (a display offset). Target and pin stay where they were verified.
    const handle = (event.target as Element).closest<HTMLElement>('[data-move-paper]');
    if (handle) { startPaperDrag(event, handle.dataset.movePaper!); return; }
    if ((event.target as Element).closest('.ae-paper,.ae-pin,.ae-editor,.ae-panel,.ae-reattach-note')) return;
    if (!view) { if (root.dataset.draw === 'on') message(tr('locateNoView'), 'error'); return; }
    if (!marksVisible) { setMarksVisible(true); render(); }
    const at = view, local = stageLocal(event);
    if (reattach) {
      event.preventDefault(); stage.focus({ preventScroll: true });
      completeReattach(local, at);
      return;
    }
    if (tool === 'note') {
      event.preventDefault(); stage.focus({ preventScroll: true });
      stopPlaceHint();
      beginNote(local, at);
    }
  });
  function startPaperDrag(event: PointerEvent, noteId: string): void {
    const note = model.content.notes.find(n => n.id === noteId); if (!note || !view || model.pending) return;
    if (dispatch({ type: 'note.paper.begin', noteId: note.id }).reason) return;
    const at = view, offset = displayOffset(note.id, note.place);
    const local = localOf(shifted(notePaperOrigin(note.position, DOCUMENT_BOUND, note.paper), offset), at), start = stageLocal(event);
    gesture = { id: event.pointerId, kind: 'paper', start, grab: { x: start.x - local.x, y: start.y - local.y }, moved: false, view: at };
    stage.setPointerCapture(event.pointerId);
    event.preventDefault();
  }
  function startPinDrag(event: PointerEvent, noteId: string): void {
    const note = model.content.notes.find(n => n.id === noteId);
    if (!note || !view || gesture || locating) return;
    cancelReattach(false);
    const start = stageLocal(event);
    gesture = { id: event.pointerId, kind: 'pin', start, moved: false, view: view };
    pinDrag = { noteId, start, local: start, moved: false };
    stage.setPointerCapture(event.pointerId);
    event.preventDefault();
  }
  on(stage, 'pointermove', raw => {
    const event = raw as PointerEvent;
    if (gesture?.kind === 'paper' && gesture.id === event.pointerId && gesture.view) {
      if (!gesture.moved) {
        if (Math.hypot(event.clientX - (gesture.start.x + stage.getBoundingClientRect().left), event.clientY - (gesture.start.y + stage.getBoundingClientRect().top)) < CARD.dragThreshold) return;
        gesture.moved = true;
      }
      const local = stageLocal(event), grab = gesture.grab ?? { x: 0, y: 0 };
      const noteId = model.pending?.kind === 'paper' ? model.pending.noteId : null;
      const note = noteId ? model.content.notes.find(candidate => candidate.id === noteId) : undefined;
      const offset = note ? displayOffset(note.id, note.place) : { x: 0, y: 0 };
      const displayed = docOf({ x: local.x - grab.x, y: local.y - grab.y }, gesture.view);
      dispatch({ type: 'note.paper.position', paper: { x: displayed.x - offset.x, y: displayed.y - offset.y } }); render();
      return;
    }
    if (gesture?.kind === 'pin' && gesture.id === event.pointerId && pinDrag) {
      const local = stageLocal(event);
      if (!gesture.moved && Math.hypot(local.x - gesture.start.x, local.y - gesture.start.y) < CARD.pinDragThreshold) return;
      gesture.moved = true;
      pinDrag = { ...pinDrag, local, moved: true };
      renderOverlayOnly();
    }
  });
  on(stage, 'pointerup', raw => {
    const event = raw as PointerEvent;
    if (!gesture || gesture.id !== event.pointerId) return;
    if (gesture.kind === 'paper') {
      const moved = gesture.moved; release();
      dispatch({ type: moved ? 'gesture.commit' : 'gesture.cancel' }); render(); notify();
      return;
    }
    if (gesture.kind === 'pin') {
      const at = gesture.view, drag = pinDrag, moving = gesture.moved;
      release(); pinDrag = null;
      if (!at || !drag) { render(); return; }
      if (!moving) {
        // A small movement is a click, not a drag. Mouse clicks keep today's fold/unfold behaviour.
        if (folded.has(drag.noteId)) setFolded(drag.noteId, false);
        else { render(); root.querySelector<HTMLButtonElement>(`[data-pin-note="${drag.noteId}"]`)?.focus({ preventScroll: true }); }
        return;
      }
      render();
      reattachNoteAt(drag.noteId, drag.local, at);
    }
  });
  function interrupted(raw: Event): void {
    const e = raw as PointerEvent; if (!gesture || gesture.id !== e.pointerId) return;
    pinDrag = null; release(); dispatch({ type: 'gesture.cancel' }); render(); notify();
  }
  function lostCapture(raw: Event): void {
    const event = raw as PointerEvent;
    // Pointer ids are reused. A delayed loss from the previous gesture must not cancel a new gesture
    // after this stage has already captured that same id again.
    if (gesture?.id === event.pointerId && stage.hasPointerCapture?.(event.pointerId)) return;
    interrupted(raw);
  }
  on(stage, 'pointercancel', interrupted); on(stage, 'lostpointercapture', lostCapture);
  // Annotating holds the document still only while placing a note or reattaching. Read lets wheel and keys reach the document.
  on(stage, 'wheel', raw => { raw.preventDefault(); }, { passive: false });
  const resetOverlayScroll = (): void => {
    for (const box of [root, stage]) if (box.scrollTop !== 0 || box.scrollLeft !== 0) { box.scrollTop = 0; box.scrollLeft = 0; }
  };
  on(root, 'scroll', resetOverlayScroll); on(stage, 'scroll', resetOverlayScroll);
  on(win, 'resize', () => reflow());
  const observer = typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(() => reflow()) : null;
  observer?.observe(root); cleanup.push(() => observer?.disconnect());
  render(); reflow(); notify();
  return {
    element: root, snapshot, reflow, observe, setDelivery,
    setTransferState(state) {
      if (destroyed) return;
      transferBusy = state.busy; transferBlockedReason = state.blockedReason; renderControls();
    },
    setLocale(next) {
      if (destroyed || next === locale) return;
      locale = next; localizers.forEach(apply => apply());
      render(); reflow();
    },
    setChromeVisible(next) {
      if (destroyed) return;
      root.dataset.chrome = next ? '' : 'hidden';
      if (!next) { stopPlaceHint(); closeOpinions(false); }
    },
    setMarksVisible(next) { if (!destroyed) setMarksVisible(next); },
    focusStage() { if (!destroyed) stage.focus({ preventScroll: true }); },
    startNotePlacement() { if (!destroyed) startNotePlacement(); },
    placeNoteAtCenter() { if (!destroyed) placeNoteAtCenter(); },
    toggleOpinions() { if (!destroyed) toggleOpinions(); },
    addToChat() { if (!destroyed) void deliver(); },
    toggleMarks() { return destroyed ? marksVisible : toggleMarks(); },
    destroy() {
      if (destroyed) return;
      destroyed = true; locateToken = null; release(); stopPlaceHint(); cleanup.splice(0).forEach(fn => fn()); root.remove();
    },
  };
}
type LocateSuccess = Extract<LocateResult, { ok: true }>;
