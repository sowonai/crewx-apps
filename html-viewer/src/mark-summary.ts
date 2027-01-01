import type { Point } from './annotation-geometry';
import type { AnnotationModel } from './annotation-model';
import { noteVerdict, type Measurement, type Verdict, type ViewWindow } from './annotation-placement';

/**
 * Bounded feedback summary for agent context. It reads the App's own model and one caller-supplied measurement, and returns counts
 * only: no note or description text, no drawn points, no ids, no pixels and no paths. Placement and regions are advisory: they
 * describe where marks were in the viewport at `asOf`, and they grant nothing.
 *
 * Drawings are no longer part of the product's feedback. Stored drawings remain in MODEL for format compatibility, but they are
 * never counted, placed or named here.
 */
export const FEEDBACK_SUMMARY_SCHEMA = 'html-viewer-feedback/v1' as const;
/** Upper bound for the whole UTF-8 JSON payload. The model limits (100 drawings, 100 notes) keep real payloads far below it. */
export const FEEDBACK_SUMMARY_MAX_BYTES = 2_048;
export const FEEDBACK_NAME_MAX_CODE_POINTS = 96;

const MODEL_REVISION = /^[A-Za-z0-9_-]{1,64}$/u;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u;
/** Path separators and control characters. Neither may reach the summary, in a name or in an identifier. */
const UNSAFE_TEXT = /[\\/\u0000-\u001f\u007f]/u;
/** The App's declared selection contract for `documentId`: 1 to 64 characters, measured as its action measures them (`.length`). */
const DOCUMENT_ID_MAX_LENGTH = 64;
/** Row-major order of the fixed 3×3 viewport grid. */
const REGION_NAMES = ['top-left', 'top-center', 'top-right', 'middle-left', 'middle-center', 'middle-right',
  'bottom-left', 'bottom-center', 'bottom-right'] as const;

export type ViewportRegion = (typeof REGION_NAMES)[number];
export type FeedbackPlacement = 'visible' | 'partial' | 'offscreen' | 'uncertain';

export interface FeedbackKindCounts { readonly pen: number; readonly highlighter: number; readonly arrow: number; readonly rectangle: number }
export interface FeedbackCounts {
  readonly drawings: number;
  readonly notes: number;
  readonly byKind: FeedbackKindCounts;
  readonly descriptionPresent: boolean;
}
/** Disjoint: every drawing and note is counted in exactly one bucket, so the four buckets add up to `total`. */
export interface FeedbackPlacementCounts { readonly visible: number; readonly partial: number; readonly offscreen: number; readonly uncertain: number; readonly total: number }
/** Only visible or partly visible marks with an on-screen anchor point appear here. Their counts are not a second placement total. */
export interface FeedbackRegionBucket { readonly region: ViewportRegion; readonly drawings: number; readonly notes: number }

export interface FeedbackSummaryInput {
  readonly model: AnnotationModel;
  /** The live view reading, or null when no view is measured. Only a fresh reading with a usable view places any mark. */
  readonly measurement: Measurement | null;
  /** Whether the document view is open. A view that is not open is not measured, so every mark is uncertain. */
  readonly open: boolean;
  /** The caller's `AnnotationSessionIdentity.modelRevision` (`snapshot-N`), which the export identity owns. The helper never assigns one. */
  readonly modelRevision: string;
  /** Caller-supplied ISO-8601 timestamp. The helper never reads a clock. */
  readonly asOf: string;
}
export interface FeedbackSummary {
  readonly schema: typeof FEEDBACK_SUMMARY_SCHEMA;
  /** The App selection's identifier: 1 to 64 characters. Its form is not fixed (see documentIdValid). */
  readonly documentId: string;
  /** Short file name, or null when there is none or it is not a plain file name (path separators, control characters, blank). */
  readonly documentName: string | null;
  /** True when the name was shortened to FEEDBACK_NAME_MAX_CODE_POINTS code points. */
  readonly truncated: boolean;
  readonly modelRevision: string;
  readonly asOf: string;
  readonly open: boolean;
  /** True when placement came from a fresh measurement of a usable view. False means placement is unknown, not zero. */
  readonly measured: boolean;
  readonly counts: FeedbackCounts;
  readonly placement: FeedbackPlacementCounts;
  readonly regions: readonly FeedbackRegionBucket[];
}

function measurementUsable(measurement: Measurement | null): measurement is Measurement {
  if (!measurement || !measurement.fresh) return false;
  const { x, y, width, height } = measurement.view;
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;
}
function insideView(point: Point, view: ViewWindow): boolean {
  return point.x >= view.x && point.x <= view.x + view.width && point.y >= view.y && point.y <= view.y + view.height;
}
/** The grid is anchored to the current viewport. Callers pass only points already known to be inside it. */
function cellIndex(point: Point, view: ViewWindow): number {
  const column = Math.min(2, Math.floor((point.x - view.x) * 3 / view.width));
  const row = Math.min(2, Math.floor((point.y - view.y) * 3 / view.height));
  return row * 3 + column;
}
function placementOf(verdict: Verdict): FeedbackPlacement {
  if (verdict.state === 'uncertain') return 'uncertain';
  if (verdict.state === 'offscreen' || verdict.visible === 'none') return 'offscreen';
  return verdict.visible === 'full' ? 'visible' : 'partial';
}
/**
 * The App's selection identifier, as its action contract declares it: 1 to 64 characters, not blank, with no path separator or control
 * character. Any such identifier is kept, whether it is a catalog hash or a legacy or custom selection. Anything else is refused, not shortened.
 */
function documentIdValid(id: unknown): id is string {
  return typeof id === 'string' && id.length >= 1 && id.length <= DOCUMENT_ID_MAX_LENGTH && id.trim() !== '' && !UNSAFE_TEXT.test(id);
}
/** A blank name, or one with a path separator or control character, is withheld rather than shortened. */
function nameFor(raw: string | null): { readonly text: string | null; readonly truncated: boolean } {
  if (raw === null || raw.trim() === '' || UNSAFE_TEXT.test(raw)) return { text: null, truncated: false };
  const points = Array.from(raw);
  return points.length > FEEDBACK_NAME_MAX_CODE_POINTS
    ? { text: points.slice(0, FEEDBACK_NAME_MAX_CODE_POINTS).join(''), truncated: true }
    : { text: raw, truncated: false };
}

/**
 * Pure: reads the model and the measurement, and writes nothing. Each note is placed by the existing verdict, so a
 * missing, stale or mismatched reading is uncertain, never zero. Regions use the target of a note, and only when that point is
 * inside the view.
 */
export function buildFeedbackSummary(input: FeedbackSummaryInput): FeedbackSummary {
  const { model, modelRevision, asOf } = input;
  const { documentId, documentName } = model.source.metadata;
  if (!documentIdValid(documentId)) throw new RangeError('DOCUMENT_ID_INVALID');
  if (typeof modelRevision !== 'string' || !MODEL_REVISION.test(modelRevision)) throw new RangeError('MODEL_REVISION_INVALID');
  if (typeof asOf !== 'string' || !TIMESTAMP.test(asOf)) throw new RangeError('AS_OF_INVALID');

  const measurement = input.open && measurementUsable(input.measurement) ? input.measurement : null;
  const name = nameFor(documentName);
  const byKind = { pen: 0, highlighter: 0, arrow: 0, rectangle: 0 };
  const placement = { visible: 0, partial: 0, offscreen: 0, uncertain: 0 };
  const cells = REGION_NAMES.map(() => ({ drawings: 0, notes: 0 }));
  const tally = (verdict: Verdict, anchor: Point, kind: 'drawings' | 'notes'): void => {
    const bucket = placementOf(verdict);
    placement[bucket] += 1;
    if (measurement && bucket !== 'uncertain' && bucket !== 'offscreen' && insideView(anchor, measurement.view)) {
      cells[cellIndex(anchor, measurement.view)][kind] += 1;
    }
  };

  for (const note of model.content.notes) tally(noteVerdict(note, measurement), note.position, 'notes');

  const drawings = 0;
  const notes = model.content.notes.length;
  const summary: FeedbackSummary = {
    schema: FEEDBACK_SUMMARY_SCHEMA,
    documentId,
    documentName: name.text,
    truncated: name.truncated,
    modelRevision,
    asOf,
    open: input.open,
    measured: measurement !== null,
    counts: Object.freeze({ drawings, notes, byKind: Object.freeze({ ...byKind }),
      descriptionPresent: model.content.description.trim() !== '' }),
    placement: Object.freeze({ ...placement, total: drawings + notes }),
    regions: Object.freeze(REGION_NAMES.flatMap((region, index) => cells[index].drawings + cells[index].notes > 0
      ? [Object.freeze({ region, drawings: cells[index].drawings, notes: cells[index].notes })] : [])),
  };
  // An invariant, not a runtime branch: the model limits and the name bound keep every payload inside the budget.
  if (new TextEncoder().encode(JSON.stringify(summary)).byteLength > FEEDBACK_SUMMARY_MAX_BYTES) throw new RangeError('FEEDBACK_SUMMARY_TOO_LARGE');
  return summary;
}
