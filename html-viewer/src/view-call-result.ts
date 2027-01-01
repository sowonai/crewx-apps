import { z } from 'zod/v4';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { APPEND_PNG_LIMIT } from './annotation-host';
import { ANNOTATION_EXPORT_LIMITS, type AnnotationExport, type AnnotationExportError } from './annotation-export';

// The screen side of the `captureFeedback` contract: the Host owns the wire shapes and checks every field again. This module
// only builds the answer and maps failures onto stable codes.
export const CAPTURE_FEEDBACK_TOOL = 'captureFeedback';
// The full text limit of the shared contract (UTF-8). It is not the 96 KiB chat-append limit, which applies to Add to chat only.
export const FEEDBACK_TEXT_LIMIT = 2 * 1024 * 1024;
const DOCUMENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const VIEW_REF = /^[A-Za-z0-9_-]{43}$/;
const MODEL_REVISION = /^[A-Za-z0-9_-]{1,64}$/;
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const MARK_ID_LIMIT = 128;

// The only input the Host may send. Unknown or missing keys are refused by the SDK before the handler runs.
export const captureFeedbackInput = z.strictObject({
  documentId: z.string().regex(DOCUMENT_ID),
  viewRef: z.string().regex(VIEW_REF),
  expectedAnnotationRevision: z.string().regex(MODEL_REVISION),
});
export type CaptureFeedbackInput = z.infer<typeof captureFeedbackInput>;

export type ViewCallCode = 'VIEW_NOT_OPEN' | 'VIEW_TOOL_UNAVAILABLE' | 'NO_FEEDBACK' | 'NOT_VISIBLE' | 'OCCLUDED' | 'STALE'
  | 'BUSY' | 'SOURCE_MISMATCH' | 'TOO_LARGE' | 'VIEW_CALL_TIMEOUT' | 'CAPTURE_ACTIVATION_REQUIRED' | 'CAPTURE_INVALID';

export type CaptureRawCode = 'UI_CAPTURE_INVALID' | 'UI_CAPTURE_UNSUPPORTED' | 'UI_CAPTURE_USER_ACTIVATION_REQUIRED'
  | 'UI_CAPTURE_DENIED' | 'UI_CAPTURE_SOURCE_MISMATCH' | 'UI_CAPTURE_NOT_VISIBLE' | 'UI_CAPTURE_OCCLUDED' | 'UI_CAPTURE_STALE'
  | 'UI_CAPTURE_BUSY' | 'UI_CAPTURE_TOO_LARGE' | 'UI_CAPTURE_TIMEOUT' | 'UI_CAPTURE_FAILED';

// Mirrors the Host's mapping from its raw capture codes to the stable codes.
export const CAPTURE_RAW_TO_CODE: Readonly<Record<CaptureRawCode, ViewCallCode>> = {
  UI_CAPTURE_INVALID: 'CAPTURE_INVALID',
  UI_CAPTURE_UNSUPPORTED: 'VIEW_TOOL_UNAVAILABLE',
  UI_CAPTURE_USER_ACTIVATION_REQUIRED: 'CAPTURE_ACTIVATION_REQUIRED',
  UI_CAPTURE_DENIED: 'VIEW_NOT_OPEN',
  UI_CAPTURE_SOURCE_MISMATCH: 'SOURCE_MISMATCH',
  UI_CAPTURE_NOT_VISIBLE: 'NOT_VISIBLE',
  UI_CAPTURE_OCCLUDED: 'OCCLUDED',
  UI_CAPTURE_STALE: 'STALE',
  UI_CAPTURE_BUSY: 'BUSY',
  UI_CAPTURE_TOO_LARGE: 'TOO_LARGE',
  UI_CAPTURE_TIMEOUT: 'VIEW_CALL_TIMEOUT',
  UI_CAPTURE_FAILED: 'VIEW_TOOL_UNAVAILABLE',
};

/** A refusal the handler answers with a stable failure. The raw code is the Host's own capture code, when there is one. */
export class ViewCallRefusal extends Error {
  constructor(readonly code: ViewCallCode, readonly rawCode?: CaptureRawCode) {
    super(code);
    this.name = 'ViewCallRefusal';
  }
}

/** The failure result: an error with `{code, rawCode?}`, so the Host keeps the stable code. A thrown error would become -32603. */
export function failureResult(refusal: ViewCallRefusal): CallToolResult {
  return {
    isError: true,
    content: [{ type: 'text', text: refusal.code }],
    structuredContent: { code: refusal.code, ...(refusal.rawCode === undefined ? {} : { rawCode: refusal.rawCode }) },
  };
}

/** The refusal for a raw capture code from the Host (`UI_CAPTURE_*`). Anything else is a failed capture with no detail. */
export function captureRefusal(rawCode: string): ViewCallRefusal {
  const raw = Object.hasOwn(CAPTURE_RAW_TO_CODE, rawCode) ? rawCode as CaptureRawCode : 'UI_CAPTURE_FAILED';
  return new ViewCallRefusal(CAPTURE_RAW_TO_CODE[raw], raw);
}

/** The refusal for an export that did not produce a PNG. The export's own error codes stay internal; the limits and staleness are explicit. */
export function exportRefusal(error: AnnotationExportError): ViewCallRefusal {
  switch (error.code) {
    case 'BYTE_LIMIT': case 'PIXEL_LIMIT': case 'DIMENSION_LIMIT': return new ViewCallRefusal('TOO_LARGE', 'UI_CAPTURE_TOO_LARGE');
    case 'CAPTURE_AREA': return new ViewCallRefusal('STALE', 'UI_CAPTURE_STALE');
    case 'PENDING_GESTURE': return new ViewCallRefusal('BUSY');
    default: return new ViewCallRefusal('CAPTURE_INVALID', 'UI_CAPTURE_INVALID');
  }
}

/** The PNG's own IHDR size, or null when the bytes are not a PNG header. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 24 || PNG_SIGNATURE.some((byte, index) => bytes[index] !== byte)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(8) !== 13 || String.fromCharCode(...bytes.subarray(12, 16)) !== 'IHDR') return null;
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

function invalid(): ViewCallRefusal {
  return new ViewCallRefusal('CAPTURE_INVALID', 'UI_CAPTURE_INVALID');
}

function exclusionReason(exclusion: string | null): string {
  if (exclusion === 'offscreen' || exclusion === 'partial' || exclusion === 'uncertain') return exclusion;
  throw invalid();
}

/**
 * The success result for one composed export: exactly one PNG image block, and the structured identity and text of the same
 * revision. The PNG and the text come from the same export, so they cannot describe different states.
 */
export async function feedbackResult(exported: AnnotationExport, input: CaptureFeedbackInput, documentVersion: string): Promise<CallToolResult> {
  // The export must be the exact revision the caller named. A mismatch is a broken export, not a stale request.
  if (exported.revision !== input.expectedAnnotationRevision) throw invalid();
  const bytes = new Uint8Array(await exported.png.arrayBuffer());
  if (bytes.byteLength !== exported.bytes || bytes.byteLength > APPEND_PNG_LIMIT) {
    throw bytes.byteLength > APPEND_PNG_LIMIT ? new ViewCallRefusal('TOO_LARGE', 'UI_CAPTURE_TOO_LARGE') : invalid();
  }
  const size = pngSize(bytes);
  if (!size || size.width !== exported.width || size.height !== exported.height) throw invalid();
  const { maxDimension, maxPixels } = ANNOTATION_EXPORT_LIMITS;
  if (Math.max(size.width, size.height) > maxDimension || size.width * size.height > maxPixels) {
    throw new ViewCallRefusal('TOO_LARGE', 'UI_CAPTURE_TOO_LARGE');
  }
  if (new TextEncoder().encode(exported.text).byteLength > FEEDBACK_TEXT_LIMIT) throw new ViewCallRefusal('TOO_LARGE', 'UI_CAPTURE_TOO_LARGE');
  const excluded = [
    ...exported.drawings.filter(drawing => !drawing.shown).map(drawing => ({ id: drawing.markId, kind: 'drawing', reason: exclusionReason(drawing.exclusion) })),
    ...exported.notes.filter(note => !note.shown).map(note => ({ id: note.markId, kind: 'note', reason: exclusionReason(note.exclusion) })),
  ];
  if (excluded.some(item => item.id.length < 1 || item.id.length > MARK_ID_LIMIT)) throw invalid();
  const structured = {
    status: excluded.length === 0 ? 'complete' : 'partial',
    documentId: input.documentId,
    annotationRevision: input.expectedAnnotationRevision,
    capturedAt: exported.capturedAt,
    view: {
      x: exported.view.x, y: exported.view.y, width: exported.view.width, height: exported.view.height,
      pixelWidth: exported.width, pixelHeight: exported.height,
      viewRef: input.viewRef, documentVersion,
    },
    text: exported.text,
    coverage: {
      scope: 'viewport',
      drawingsIncluded: exported.drawings.filter(drawing => drawing.shown).length,
      notesIncluded: exported.notes.filter(note => note.shown).length,
      drawingsExcluded: exported.drawings.filter(drawing => !drawing.shown).length,
      notesExcluded: exported.notes.filter(note => !note.shown).length,
    },
    excluded,
  };
  return {
    content: [{ type: 'image', data: base64(bytes), mimeType: 'image/png' }],
    structuredContent: structured,
  };
}
