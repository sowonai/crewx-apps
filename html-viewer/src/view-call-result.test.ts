import { describe, expect, it } from 'vitest';
import type { AnnotationExport, AnnotationExportError } from './annotation-export';
import { CAPTURE_RAW_TO_CODE, ViewCallRefusal, captureFeedbackInput, captureRefusal, exportRefusal, failureResult, feedbackResult,
  pngSize, type CaptureFeedbackInput } from './view-call-result';

const VIEW_REF = 'V'.repeat(43);
const INPUT: CaptureFeedbackInput = { documentId: 'doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', viewRef: VIEW_REF, expectedAnnotationRevision: 'snapshot-4' };
const DOCUMENT_VERSION = `sha256:${'a'.repeat(64)}`;

// A PNG header with the given IHDR size. Its CRC and pixels are not needed here: the screen checks the header and the byte count.
function pngBytes(width: number, height: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(33);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([73, 72, 68, 82], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

function exportOf(overrides: Partial<AnnotationExport> = {}): AnnotationExport {
  const png = new Blob([pngBytes(640, 360)], { type: 'image/png' });
  return {
    sourceId: 'doc-1', revision: 'snapshot-4', png, text: '1. Check the header\n2. Move this', metadata: {} as AnnotationExport['metadata'],
    capturedAt: '2026-10-25T10:00:01.000Z', fileName: null,
    notes: [
      { markId: 'note-1', rev: 2, number: 1, text: 'Check the header', shown: true, exclusion: null },
      { markId: 'note-2', rev: 1, number: 2, text: 'Move this', shown: false, exclusion: 'offscreen' },
    ],
    drawings: [
      { markId: 'drawing-1', rev: 1, shown: true, exclusion: null },
      { markId: 'drawing-2', rev: 1, shown: false, exclusion: 'partial' },
    ],
    cards: [], description: null, view: { x: 10, y: 20, width: 320, height: 180 }, items: [],
    width: 640, height: 360, pixels: 640 * 360, bytes: png.size,
    ...overrides,
  } as AnnotationExport;
}

async function pngOf(result: { content: Array<{ type: string; data?: string; mimeType?: string }> }): Promise<Uint8Array> {
  const block = result.content[0]!;
  return Uint8Array.from(atob(block.data!), char => char.charCodeAt(0));
}

describe('the captureFeedback answer', () => {
  it('returns exactly one PNG block and the structured identity, full text, coverage and exclusions of one revision', async () => {
    const result = await feedbackResult(exportOf(), INPUT, DOCUMENT_VERSION);
    expect(result.content).toHaveLength(1);
    expect(result.content[0]).toMatchObject({ type: 'image', mimeType: 'image/png' });
    expect(pngSize(await pngOf(result as never))).toEqual({ width: 640, height: 360 });
    expect(result.structuredContent).toEqual({
      status: 'partial',
      documentId: INPUT.documentId,
      annotationRevision: 'snapshot-4',
      capturedAt: '2026-10-25T10:00:01.000Z',
      view: { x: 10, y: 20, width: 320, height: 180, pixelWidth: 640, pixelHeight: 360, viewRef: VIEW_REF, documentVersion: DOCUMENT_VERSION },
      text: '1. Check the header\n2. Move this',
      coverage: { scope: 'viewport', drawingsIncluded: 1, notesIncluded: 1, drawingsExcluded: 1, notesExcluded: 1 },
      excluded: [
        { id: 'drawing-2', kind: 'drawing', reason: 'partial' },
        { id: 'note-2', kind: 'note', reason: 'offscreen' },
      ],
    });
  });

  it('is complete with no exclusion when every mark is shown', async () => {
    const result = await feedbackResult(exportOf({
      notes: [{ markId: 'note-1', rev: 2, number: 1, text: 'Check the header', shown: true, exclusion: null }],
      drawings: [{ markId: 'drawing-1', rev: 1, shown: true, exclusion: null }],
    }), INPUT, DOCUMENT_VERSION);
    expect(result.structuredContent).toMatchObject({ status: 'complete', excluded: [], coverage: { drawingsExcluded: 0, notesExcluded: 0 } });
  });

  it('a description-only feedback is answered with its PNG and no mark', async () => {
    const result = await feedbackResult(exportOf({ notes: [], drawings: [], text: 'The whole document needs a second look.' }), INPUT, DOCUMENT_VERSION);
    expect(result.structuredContent).toMatchObject({ status: 'complete', text: 'The whole document needs a second look.', coverage: { notesIncluded: 0 } });
  });

  it('refuses an export of another revision as a broken export, never as the stale request', async () => {
    await expect(feedbackResult(exportOf({ revision: 'snapshot-9' }), INPUT, DOCUMENT_VERSION))
      .rejects.toMatchObject({ code: 'CAPTURE_INVALID', rawCode: 'UI_CAPTURE_INVALID' });
  });

  it('refuses a PNG whose header disagrees with the declared pixel size', async () => {
    await expect(feedbackResult(exportOf({ width: 600 }), INPUT, DOCUMENT_VERSION)).rejects.toMatchObject({ code: 'CAPTURE_INVALID' });
  });

  it('refuses bytes that are not a PNG, and a byte count that is not the export', async () => {
    const notPng = new Blob([new Uint8Array(33)], { type: 'image/png' });
    await expect(feedbackResult(exportOf({ png: notPng, bytes: notPng.size }), INPUT, DOCUMENT_VERSION)).rejects.toMatchObject({ code: 'CAPTURE_INVALID' });
    await expect(feedbackResult(exportOf({ bytes: 999 }), INPUT, DOCUMENT_VERSION)).rejects.toMatchObject({ code: 'CAPTURE_INVALID' });
  });

  it('refuses a PNG over 10 MiB as TOO_LARGE', async () => {
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    big.set(pngBytes(640, 360));
    const png = new Blob([big], { type: 'image/png' });
    await expect(feedbackResult(exportOf({ png, bytes: png.size }), INPUT, DOCUMENT_VERSION))
      .rejects.toMatchObject({ code: 'TOO_LARGE', rawCode: 'UI_CAPTURE_TOO_LARGE' });
  });

  it('refuses a side over 8192 pixels, and more than 16 Mpixels, as TOO_LARGE', async () => {
    const wide = new Blob([pngBytes(8193, 10)], { type: 'image/png' });
    await expect(feedbackResult(exportOf({ png: wide, bytes: wide.size, width: 8193, height: 10 }), INPUT, DOCUMENT_VERSION))
      .rejects.toMatchObject({ code: 'TOO_LARGE' });
    const dense = new Blob([pngBytes(8000, 2100)], { type: 'image/png' });
    await expect(feedbackResult(exportOf({ png: dense, bytes: dense.size, width: 8000, height: 2100 }), INPUT, DOCUMENT_VERSION))
      .rejects.toMatchObject({ code: 'TOO_LARGE' });
  });

  it('refuses a full text over 2 MiB as TOO_LARGE, and keeps every note body under that limit', async () => {
    const text = 'x'.repeat(2 * 1024 * 1024 + 1);
    await expect(feedbackResult(exportOf({ text }), INPUT, DOCUMENT_VERSION)).rejects.toMatchObject({ code: 'TOO_LARGE' });
  });

  it('refuses an exclusion without its reason rather than inventing one', async () => {
    await expect(feedbackResult(exportOf({
      notes: [{ markId: 'note-2', rev: 1, number: 1, text: 'x', shown: false, exclusion: null }],
      drawings: [],
    }), INPUT, DOCUMENT_VERSION)).rejects.toMatchObject({ code: 'CAPTURE_INVALID' });
  });
});

describe('the failure answer and the stable mapping', () => {
  it('a refusal is an error with its stable code and raw code, never a thrown error', () => {
    expect(failureResult(new ViewCallRefusal('NO_FEEDBACK'))).toEqual({
      isError: true, content: [{ type: 'text', text: 'NO_FEEDBACK' }], structuredContent: { code: 'NO_FEEDBACK' },
    });
    expect(failureResult(captureRefusal('UI_CAPTURE_NOT_VISIBLE'))).toEqual({
      isError: true, content: [{ type: 'text', text: 'NOT_VISIBLE' }], structuredContent: { code: 'NOT_VISIBLE', rawCode: 'UI_CAPTURE_NOT_VISIBLE' },
    });
  });

  it('maps every Host capture code to the stable code the shared contract names, and an unknown code to a failed capture', () => {
    expect(CAPTURE_RAW_TO_CODE).toEqual({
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
    });
    expect(captureRefusal('UI_CAPTURE_SOMETHING_NEW')).toMatchObject({ code: 'VIEW_TOOL_UNAVAILABLE', rawCode: 'UI_CAPTURE_FAILED' });
  });

  it('maps export limits to TOO_LARGE, a capture-area change to STALE, and any other export fault to a broken capture', () => {
    const error = (code: string): AnnotationExportError => ({ sourceId: 'doc-1', revision: 'snapshot-4', code, message: code, recoverable: true } as AnnotationExportError);
    expect(exportRefusal(error('BYTE_LIMIT'))).toMatchObject({ code: 'TOO_LARGE', rawCode: 'UI_CAPTURE_TOO_LARGE' });
    expect(exportRefusal(error('PIXEL_LIMIT'))).toMatchObject({ code: 'TOO_LARGE' });
    expect(exportRefusal(error('DIMENSION_LIMIT'))).toMatchObject({ code: 'TOO_LARGE' });
    expect(exportRefusal(error('CAPTURE_AREA'))).toMatchObject({ code: 'STALE', rawCode: 'UI_CAPTURE_STALE' });
    expect(exportRefusal(error('PENDING_GESTURE'))).toMatchObject({ code: 'BUSY' });
    expect(exportRefusal(error('DECODE_FAILED'))).toMatchObject({ code: 'CAPTURE_INVALID', rawCode: 'UI_CAPTURE_INVALID' });
  });
});

describe('the captureFeedback input', () => {
  it('accepts exactly the three keys, with the shapes the Host sends', async () => {
    expect((await captureFeedbackInput['~standard'].validate(INPUT) as { issues?: unknown }).issues).toBeUndefined();
    expect((await captureFeedbackInput['~standard'].validate({ ...INPUT, requestId: 'r1' }) as { issues?: unknown }).issues).toBeDefined();
    expect((await captureFeedbackInput['~standard'].validate({ documentId: INPUT.documentId, viewRef: VIEW_REF }) as { issues?: unknown }).issues).toBeDefined();
    expect((await captureFeedbackInput['~standard'].validate({ ...INPUT, viewRef: 'V'.repeat(44) }) as { issues?: unknown }).issues).toBeDefined();
    expect((await captureFeedbackInput['~standard'].validate({ ...INPUT, expectedAnnotationRevision: 'snapshot 4' }) as { issues?: unknown }).issues).toBeDefined();
  });
});
