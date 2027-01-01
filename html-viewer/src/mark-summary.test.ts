import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANNOTATION_LIMITS, applyAnnotation, createAnnotationModel, type AnnotationAction, type AnnotationModel, type Placement } from './annotation-model';
import type { AnchorReading, Measurement, ViewWindow } from './annotation-placement';
import { buildFeedbackSummary, FEEDBACK_NAME_MAX_CODE_POINTS, FEEDBACK_SUMMARY_MAX_BYTES, type FeedbackSummary, type FeedbackSummaryInput } from './mark-summary';

/** The catalog's hash form, as the App's document listing produces it. */
const DOCUMENT_ID = 'doc_0123456789abcdef0123456789abcdef';
/** A legacy or custom selection: valid under the App's 64-character contract, and not a hash. */
const LEGACY_ID = 'legacy-selection-0123456789abcdefghijklmnopqrstuvwxyz-ABCDEFGHIJ';
const MODEL_REVISION = 'snapshot-7';
const AS_OF = '2026-10-24T09:00:00.000Z';
const STYLE = { color: '#112233', width: 4 };
const VIEW: ViewWindow = { x: 0, y: 0, width: 900, height: 900 };
type Xy = readonly [number, number];

const viewAt = (x: number, y: number, width = 900, height = 900): ViewWindow => ({ x, y, width, height });
const pt = ([x, y]: Xy) => ({ x, y });
/** Verified evidence for one mark. Each mark gets its own anchor id, so one anchor can be made uncertain without touching the rest. */
const at = (anchorId: string, x: number, y: number): Placement => ({ gen: 1, layoutEpoch: 3, anchorId, rect: { x, y, width: 40, height: 40 } });

function modelFor(documentName: string | null = 'report.html'): AnnotationModel {
  return createAnnotationModel({ sourceId: 'source-1', documentId: DOCUMENT_ID, documentName, documentVersion: null });
}
/** The same model under another identifier. Needed for ids that model creation itself refuses, such as an empty one. */
function withDocumentId(model: AnnotationModel, documentId: string): AnnotationModel {
  return { ...model, source: { metadata: { ...model.source.metadata, documentId } } };
}
/** Applies actions through the real reducer. Every step must be accepted, so a fixture cannot silently drop a mark. */
function run(model: AnnotationModel, ...actions: AnnotationAction[]): AnnotationModel {
  return actions.reduce((current, action) => {
    const result = applyAnnotation(current, action);
    if (result.reason) throw new Error(`${action.type} rejected: ${result.reason.code}`);
    return result.model;
  }, model);
}
function stroke(model: AnnotationModel, points: readonly Xy[], place: Placement, kind: 'pen' | 'highlighter' = 'pen'): AnnotationModel {
  const [first, ...rest] = points;
  return run(model, { type: 'stroke.begin', kind, point: pt(first), style: STYLE },
    ...rest.map((point): AnnotationAction => ({ type: 'stroke.point', point: pt(point) })), { type: 'gesture.commit', place });
}
function shape(model: AnnotationModel, kind: 'arrow' | 'rectangle', start: Xy, end: Xy, place: Placement): AnnotationModel {
  return run(model, { type: 'shape.begin', kind, point: pt(start), style: STYLE }, { type: 'shape.end', point: pt(end) }, { type: 'gesture.commit', place });
}
function note(model: AnnotationModel, position: Xy, text: string, place: Placement): AnnotationModel {
  return run(model, { type: 'note.begin', position: pt(position), place }, { type: 'note.text', text }, { type: 'gesture.commit' });
}
/** A fresh reading whose anchors sit where the marks were verified, shifted by the view's scroll. `readings` overrides an anchor; null removes it. */
function measure(model: AnnotationModel, view: ViewWindow = VIEW, readings: Record<string, AnchorReading | null> = {},
  overrides: Partial<Measurement> = {}): Measurement {
  const anchors = new Map<string, AnchorReading>();
  for (const mark of [...model.content.drawings.map((drawing) => drawing.place), ...model.content.notes.map((item) => item.place)]) {
    anchors.set(mark.anchorId, { rect: { x: mark.rect.x - view.x, y: mark.rect.y - view.y, width: mark.rect.width, height: mark.rect.height },
      status: 'placed', reason: null });
  }
  for (const [anchorId, reading] of Object.entries(readings)) {
    if (reading) anchors.set(anchorId, reading);
    else anchors.delete(anchorId);
  }
  return { gen: 1, layoutEpoch: 3, view, anchors, fresh: true, ...overrides };
}
function summarize(model: AnnotationModel, measurement: Measurement | null, overrides: Partial<FeedbackSummaryInput> = {}): FeedbackSummary {
  return buildFeedbackSummary({ model, measurement, open: true, modelRevision: MODEL_REVISION, asOf: AS_OF, ...overrides });
}
const bytesOf = (summary: FeedbackSummary): number => new TextEncoder().encode(JSON.stringify(summary)).byteLength;

/** The synthetic document used for the schema example: five drawings (one a freehand circle) and three notes. */
function mixedModel(): AnnotationModel {
  const circle: Xy[] = Array.from({ length: 12 }, (_, i): Xy => [120 + 40 * Math.cos(i * Math.PI / 6), 120 + 40 * Math.sin(i * Math.PI / 6)]);
  let model = modelFor('report.html');
  model = stroke(model, circle, at('c1', 80, 80));
  model = stroke(model, [[300, 130], [380, 130]], at('h1', 300, 130), 'highlighter');
  model = shape(model, 'arrow', [450, 450], [520, 520], at('a1', 450, 450));
  model = shape(model, 'rectangle', [100, 1500], [200, 1600], at('r2', 100, 1500));
  model = shape(model, 'rectangle', [850, 800], [1000, 950], at('r1', 850, 800));
  model = note(model, [450, 100], 'PRIVATE-NOTE-TOKEN', at('n1', 440, 90));
  model = note(model, [1000, 500], 'second note', at('n2', 990, 490));
  model = note(model, [200, 700], 'third note', at('n3', 190, 690));
  return run(model, { type: 'description', text: 'PRIVATE-DESCRIPTION-TOKEN' });
}
/** The third note's anchor is reported uncertain by the producer, so that note must stay uncertain at any scroll. */
const MIXED_UNCERTAIN_READINGS: Record<string, AnchorReading> = { n3: { rect: null, status: 'uncertain', reason: 'unsupported-target' } };

afterEach(() => { vi.restoreAllMocks(); });

describe('counts are exact for notes; stored drawings are excluded', () => {
  it('a mixed document counts its notes only, and every drawing kind stays at zero', () => {
    const model = mixedModel();
    const summary = summarize(model, measure(model, VIEW, MIXED_UNCERTAIN_READINGS));
    expect(summary.counts).toEqual({ drawings: 0, notes: 3, byKind: { pen: 0, highlighter: 0, arrow: 0, rectangle: 0 }, descriptionPresent: true });
  });
  it('no marks is an explicit zero for every count, not a missing field', () => {
    const summary = summarize(modelFor(), measure(modelFor()));
    expect(summary.counts).toEqual({ drawings: 0, notes: 0, byKind: { pen: 0, highlighter: 0, arrow: 0, rectangle: 0 }, descriptionPresent: false });
    expect(summary.placement).toEqual({ visible: 0, partial: 0, offscreen: 0, uncertain: 0, total: 0 });
    expect(summary.regions).toEqual([]);
  });
  it('descriptionPresent is true only for a description with visible text', () => {
    expect(summarize(modelFor(), null).counts.descriptionPresent).toBe(false);
    expect(summarize(run(modelFor(), { type: 'description', text: '   ' }), null).counts.descriptionPresent).toBe(false);
    expect(summarize(run(modelFor(), { type: 'description', text: 'x' }), null).counts.descriptionPresent).toBe(true);
  });
});

describe('placement is disjoint, exhaustive, and never fabricated', () => {
  it('visible, partial, offscreen and uncertain add up to every drawing and note exactly once', () => {
    const model = mixedModel();
    const summary = summarize(model, measure(model, VIEW, MIXED_UNCERTAIN_READINGS));
    expect(summary.placement).toEqual({ visible: 1, partial: 0, offscreen: 1, uncertain: 1, total: 3 });
    const { visible, partial, offscreen, uncertain, total } = summary.placement;
    expect(visible + partial + offscreen + uncertain).toBe(total);
    expect(total).toBe(summary.counts.drawings + summary.counts.notes);
  });
  it('a missing, stale or unopened view leaves every mark uncertain, never zero marks', () => {
    const model = mixedModel();
    const cases: Array<[string, Measurement | null, Partial<FeedbackSummaryInput>]> = [
      ['no measurement', null, {}],
      ['stale measurement', measure(model, VIEW, {}, { fresh: false }), {}],
      ['view not open', measure(model), { open: false }],
    ];
    for (const [, measurement, overrides] of cases) {
      const summary = summarize(model, measurement, overrides);
      expect(summary.measured).toBe(false);
      expect(summary.placement).toEqual({ visible: 0, partial: 0, offscreen: 0, uncertain: 3, total: 3 });
      expect(summary.regions).toEqual([]);
      expect(summary.counts.drawings + summary.counts.notes).toBe(3);
    }
  });
  it('a mark whose anchor has no reading is uncertain, and the other marks keep their own placement', () => {
    const model = mixedModel();
    // Only the first note loses its reading: it becomes unmeasured, and every other mark keeps the placement it had.
    const summary = summarize(model, measure(model, VIEW, { n1: null }));
    expect(summary.placement).toEqual({ visible: 1, partial: 0, offscreen: 1, uncertain: 1, total: 3 });
  });
});

describe('regions follow the viewport, and only trustworthy positions get one', () => {
  it('a scroll moves a mark to the cell its target is now in, and out of the grid when it leaves the view', () => {
    const model = note(modelFor(), [450, 450], 'pin', at('n', 440, 440));
    expect(summarize(model, measure(model, viewAt(0, 0))).regions).toEqual([{ region: 'middle-center', drawings: 0, notes: 1 }]);
    expect(summarize(model, measure(model, viewAt(0, 300))).regions).toEqual([{ region: 'top-center', drawings: 0, notes: 1 }]);
    const gone = summarize(model, measure(model, viewAt(0, 500)));
    expect(gone.regions).toEqual([]);
    expect(gone.placement).toEqual({ visible: 0, partial: 0, offscreen: 1, uncertain: 0, total: 1 });
  });
  it('a viewport resize changes the cell boundaries, deterministically', () => {
    const model = note(modelFor(), [450, 450], 'pin', at('n', 440, 440));
    const wide = summarize(model, measure(model, viewAt(0, 0, 900, 900)));
    const narrow = summarize(model, measure(model, viewAt(0, 0, 600, 600)));
    expect(wide.regions).toEqual([{ region: 'middle-center', drawings: 0, notes: 1 }]);
    expect(narrow.regions).toEqual([{ region: 'bottom-right', drawings: 0, notes: 1 }]);
    expect(summarize(model, measure(model, viewAt(0, 0, 600, 600))).regions).toEqual(narrow.regions);
  });
  it('stored drawings are not counted, placed or given a region', () => {
    const model = shape(modelFor(), 'rectangle', [850, 800], [1000, 950], at('r', 850, 800));
    const summary = summarize(model, measure(model));
    expect(summary.counts).toEqual({ drawings: 0, notes: 0, byKind: { pen: 0, highlighter: 0, arrow: 0, rectangle: 0 }, descriptionPresent: false });
    expect(summary.placement).toEqual({ visible: 0, partial: 0, offscreen: 0, uncertain: 0, total: 0 });
    expect(summary.regions).toEqual([]);
  });
  it('fixed, sticky and otherwise unsupported marks stay uncertain at every scroll and get no region', () => {
    const model = note(modelFor(), [450, 450], 'pin', at('n', 440, 440));
    const unsupported: Record<string, AnchorReading> = { n: { rect: null, status: 'uncertain', reason: 'unsupported-target' } };
    // A sticky anchor is pinned to the viewport, so its viewport rect does not follow the scroll: the document position moves.
    const pinned: Record<string, AnchorReading> = { n: { rect: { x: 20, y: 20, width: 40, height: 40 }, status: 'placed', reason: null } };
    for (const scrollY of [0, 300]) {
      expect(summarize(model, measure(model, viewAt(0, scrollY), unsupported)).placement)
        .toEqual({ visible: 0, partial: 0, offscreen: 0, uncertain: 1, total: 1 });
      const pinnedSummary = summarize(model, measure(model, viewAt(0, scrollY), pinned));
      expect(pinnedSummary.placement).toEqual({ visible: 0, partial: 0, offscreen: 0, uncertain: 1, total: 1 });
      expect(pinnedSummary.regions).toEqual([]);
    }
  });
});

describe('the payload is bounded, JSON-safe and free of text', () => {
  it('the schema example for the publisher, from synthetic data', () => {
    const model = mixedModel();
    expect(summarize(model, measure(model, VIEW, MIXED_UNCERTAIN_READINGS))).toEqual({
      schema: 'html-viewer-feedback/v1',
      documentId: DOCUMENT_ID,
      documentName: 'report.html',
      truncated: false,
      modelRevision: MODEL_REVISION,
      asOf: AS_OF,
      open: true,
      measured: true,
      counts: { drawings: 0, notes: 3, byKind: { pen: 0, highlighter: 0, arrow: 0, rectangle: 0 }, descriptionPresent: true },
      placement: { visible: 1, partial: 0, offscreen: 1, uncertain: 1, total: 3 },
      regions: [
        { region: 'top-center', drawings: 0, notes: 1 },
      ],
    });
  });
  it('a maximum model with the longest name and the longest revision and timestamp stays within 2048 bytes', () => {
    expect(ANNOTATION_LIMITS.drawings).toBe(100);
    expect(ANNOTATION_LIMITS.notes).toBe(100);
    // Lone surrogates are one code point each, and JSON escapes each one to six bytes: the worst case for the name. The identifier
    // is the largest the contract allows (64 units), each escaping to six bytes too.
    const worstId = '\uD800'.repeat(64);
    let model = withDocumentId(modelFor('\uD800'.repeat(2_048)), worstId);
    const cells = [0, 1, 2].flatMap((row) => [0, 1, 2].map((col) => ({ x: 150 + 300 * col, y: 150 + 300 * row })));
    for (let i = 0; i < ANNOTATION_LIMITS.drawings; i++) {
      const { x, y } = cells[i % 9];
      const start: Xy = [x + (i % 20) * 3, y + Math.floor(i / 20) * 3];
      const end: Xy = [start[0] + 30, start[1] + 20];
      const place = at(`d${i}`, start[0], start[1]);
      model = i % 2 === 0 ? stroke(model, [start, end], place) : shape(model, 'rectangle', start, end, place);
    }
    for (let i = 0; i < ANNOTATION_LIMITS.notes; i++) {
      const { x, y } = cells[i % 9];
      model = note(model, [x + (i % 20) * 3, y + 100], `NOTE-TOKEN-${i}`, at(`n${i}`, x + (i % 20) * 3, y + 100));
    }
    model = run(model, { type: 'description', text: `DESCRIPTION-TOKEN ${'x'.repeat(3_900)}` });
    const summary = summarize(model, measure(model), { modelRevision: 'r'.repeat(64), asOf: '2026-10-24T09:00:00.123456789+09:00' });
    expect(summary.documentId).toBe(worstId);
    expect(summary.counts.drawings).toBe(0);
    expect(summary.counts.notes).toBe(100);
    expect(summary.placement).toEqual({ visible: 100, partial: 0, offscreen: 0, uncertain: 0, total: 100 });
    expect(summary.regions).toHaveLength(9);
    expect(summary.truncated).toBe(true);
    expect(Array.from(summary.documentName ?? '')).toHaveLength(FEEDBACK_NAME_MAX_CODE_POINTS);
    expect(bytesOf(summary)).toBeLessThanOrEqual(FEEDBACK_SUMMARY_MAX_BYTES);
    const json = JSON.stringify(summary);
    expect(json).not.toContain('NOTE-TOKEN');
    expect(json).not.toContain('DESCRIPTION-TOKEN');
    expect(JSON.parse(json)).toEqual(summary);
  });
  it('no note text, description text, drawn points, or per-item id is ever in the output', () => {
    const model = mixedModel();
    const json = JSON.stringify(summarize(model, measure(model, VIEW, MIXED_UNCERTAIN_READINGS)));
    expect(json).not.toContain('PRIVATE-NOTE-TOKEN');
    expect(json).not.toContain('PRIVATE-DESCRIPTION-TOKEN');
    expect(json).not.toMatch(/"(?:id|markId|text|points|position|paper|rect|place)"/u);
    expect(json).not.toMatch(/\b(?:d|n)\d+\b/u);
  });
  it('a name is kept when it fits, and shortened to 96 code points with truncated set when it does not', () => {
    const fits = summarize(modelFor('📄'.repeat(FEEDBACK_NAME_MAX_CODE_POINTS)), null);
    expect(fits.documentName).toBe('📄'.repeat(96));
    expect(fits.truncated).toBe(false);
    const long = summarize(modelFor(`${'📄'.repeat(97)}`), null);
    expect(Array.from(long.documentName ?? '')).toHaveLength(96);
    expect(long.truncated).toBe(true);
  });
  it('a name that is blank, has a path separator, or has a control character is withheld', () => {
    for (const name of [null, '   ', '/home/alex/secret/report.html', 'C:\\Users\\alex\\report.html', 'bad\u0007name']) {
      const summary = summarize(modelFor(name), null);
      expect(summary.documentName).toBeNull();
      expect(summary.truncated).toBe(false);
    }
  });
});

describe('undo, delete, drafts and view state change only what the model holds', () => {
  it('a deleted mark leaves the counts, undo brings it back, and an unfinished draft is not a mark', () => {
    let model = note(modelFor(), [450, 100], 'PRIVATE-NOTE-TOKEN', at('n1', 440, 90));
    model = stroke(model, [[100, 100], [160, 140]], at('p1', 100, 100));
    expect(summarize(model, measure(model)).counts).toMatchObject({ drawings: 0, notes: 1 });
    model = run(model, { type: 'note.delete', noteId: 'n1' });
    expect(summarize(model, measure(model)).counts).toMatchObject({ drawings: 0, notes: 0 });
    model = run(model, { type: 'undo' });
    expect(summarize(model, measure(model)).counts).toMatchObject({ drawings: 0, notes: 1 });
    model = run(model, { type: 'stroke.begin', kind: 'pen', point: pt([200, 200]), style: STYLE });
    expect(summarize(model, measure(model)).counts).toMatchObject({ drawings: 0, notes: 1 });
  });
  it('a note is counted whatever its view state: offscreen and uncertain notes are not dropped from the counts', () => {
    const model = mixedModel();
    const counted = summarize(model, null);
    expect(counted.counts.drawings + counted.counts.notes).toBe(3);
    expect(counted.placement.uncertain).toBe(3);
  });
});

describe('inputs are checked and the helper stays pure', () => {
  it('refuses a revision or a timestamp it would otherwise have to guess at', () => {
    const model = modelFor();
    expect(() => summarize(model, null, { modelRevision: '' })).toThrow('MODEL_REVISION_INVALID');
    expect(() => summarize(model, null, { modelRevision: 'snapshot 7' })).toThrow('MODEL_REVISION_INVALID');
    expect(() => summarize(model, null, { modelRevision: 7 as unknown as string })).toThrow('MODEL_REVISION_INVALID');
    expect(() => summarize(model, null, { asOf: 'yesterday' })).toThrow('AS_OF_INVALID');
    expect(() => summarize(model, null, { asOf: 1729760400000 as unknown as string })).toThrow('AS_OF_INVALID');
  });
  it('refuses a document id that is empty, blank, over 64 characters, or carries a path separator or a control character', () => {
    const refused = ['', '   ', 'x'.repeat(65), 'doc\u0007id', 'line\nbreak', '/Users/alex/secret.html', 'C:\\Users\\alex\\report.html', 'legacy/64'];
    for (const documentId of refused) {
      expect(() => summarize(withDocumentId(modelFor(), documentId), null), JSON.stringify(documentId)).toThrow('DOCUMENT_ID_INVALID');
    }
  });
  it('keeps a valid bounded identifier that is not a catalog hash, up to exactly 64 characters', () => {
    expect(LEGACY_ID).toHaveLength(64);
    const model = withDocumentId(mixedModel(), LEGACY_ID);
    const summary = summarize(model, measure(model, VIEW, MIXED_UNCERTAIN_READINGS));
    expect(summary.documentId).toBe(LEGACY_ID);
    expect(summary.counts).toEqual({ drawings: 0, notes: 3, byKind: { pen: 0, highlighter: 0, arrow: 0, rectangle: 0 }, descriptionPresent: true });
    expect(summarize(withDocumentId(modelFor(), 'a'), null).documentId).toBe('a');
    expect(summarize(withDocumentId(modelFor(), '문서-1'), null).documentId).toBe('문서-1');
    expect(summarize(withDocumentId(modelFor(), 'x'.repeat(64)), null).documentId).toBe('x'.repeat(64));
  });
  it('echoes the caller revision and timestamp, and reads no clock', () => {
    const model = mixedModel();
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => { throw new Error('clock read'); });
    const summary = summarize(model, measure(model, VIEW, MIXED_UNCERTAIN_READINGS));
    expect(spy).not.toHaveBeenCalled();
    expect(summary.modelRevision).toBe(MODEL_REVISION);
    expect(summary.asOf).toBe(AS_OF);
  });
  it('gives the same summary for the same input', () => {
    const model = mixedModel();
    const measurement = measure(model, VIEW, MIXED_UNCERTAIN_READINGS);
    expect(JSON.stringify(summarize(model, measurement))).toBe(JSON.stringify(summarize(model, measurement)));
  });
  it('does not mutate the model, the measurement, or the placements', () => {
    const model = mixedModel();
    const measurement = measure(model, VIEW, MIXED_UNCERTAIN_READINGS);
    const before = structuredClone({ model, measurement });
    const content = model.content;
    summarize(model, measurement);
    expect({ model, measurement }).toEqual(before);
    expect(model.content).toBe(content);
  });
});
