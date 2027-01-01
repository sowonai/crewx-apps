// The installed ext-apps App and AppBridge, linked in memory, with the same tool registration the screen makes. It checks the protocol
// path the Host uses (advertisement, listing, callTool, the strict input, the stable error result, and cancellation) against the SDK
// itself. The screen's own handler is checked in the jsdom screen suite; this file only needs the exported shapes.

import { describe, expect, it } from 'vitest';
import { App } from '@modelcontextprotocol/ext-apps';
import { AppBridge } from '@modelcontextprotocol/ext-apps/app-bridge';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { captureFeedbackInput, feedbackResult, failureResult, ViewCallRefusal, type CaptureFeedbackInput } from '../src/view-call-result';

const VIEW_REF = 'V'.repeat(43);
const DOCUMENT_ID = `doc_${'1'.repeat(32)}`;
const INPUT = { documentId: DOCUMENT_ID, viewRef: VIEW_REF, expectedAnnotationRevision: 'snapshot-4' };

function pngHeader(width: number, height: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(33);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([73, 72, 68, 82], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

// Connects a real App to a real AppBridge over a linked in-memory pair, and returns both ends.
async function linked(register: (app: App) => void) {
  const [appSide, hostSide] = InMemoryTransport.createLinkedPair();
  const app = new App({ name: 'fixture', version: '1' }, {}, { autoResize: false });
  register(app);
  const bridge = new AppBridge(null, { name: 'fixture-host', version: '1' }, {});
  await Promise.all([bridge.connect(hostSide), app.connect(appSide)]);
  return { app, bridge };
}

describe('captureFeedback over the installed App and AppBridge', () => {
  it('advertises the tool, lists it with the strict input schema, and answers callTool with the stable result', async () => {
    const seen: CaptureFeedbackInput[] = [];
    const { bridge } = await linked(app => {
      app.registerTool('captureFeedback', {
        inputSchema: captureFeedbackInput,
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      }, async input => {
        seen.push(input);
        return failureResult(new ViewCallRefusal('NO_FEEDBACK'));
      });
    });
    expect(bridge.getAppCapabilities()?.tools).toEqual({ listChanged: true });
    const listed = await bridge.listTools({});
    const tool = listed.tools.find(candidate => candidate.name === 'captureFeedback');
    expect(tool?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(tool?.inputSchema).toMatchObject({
      type: 'object',
      required: ['documentId', 'viewRef', 'expectedAnnotationRevision'],
      additionalProperties: false,
    });
    const answer = await bridge.callTool({ name: 'captureFeedback', arguments: INPUT }, { timeout: 5_000 });
    expect(seen).toEqual([INPUT]);
    expect(answer).toMatchObject({ isError: true, structuredContent: { code: 'NO_FEEDBACK' } });
  });

  it('answers with exactly one PNG block and the structured result, through the same SDK path', async () => {
    const png = new Blob([pngHeader(640, 360)], { type: 'image/png' });
    const { bridge } = await linked(app => {
      app.registerTool('captureFeedback', { inputSchema: captureFeedbackInput }, async input => feedbackResult({
        sourceId: 'doc-1', revision: input.expectedAnnotationRevision, png, text: '1. Keep the full note body',
        metadata: {} as never, capturedAt: '2026-10-25T10:00:01.000Z', fileName: null,
        notes: [{ markId: 'note-1', rev: 1, number: 1, text: 'Keep the full note body', shown: true, exclusion: null }],
        drawings: [], cards: [], description: null, view: { x: 0, y: 0, width: 320, height: 180 }, items: [],
        width: 640, height: 360, pixels: 640 * 360, bytes: png.size,
      } as never, input, `sha256:${'c'.repeat(64)}`));
    });
    const answer = await bridge.callTool({ name: 'captureFeedback', arguments: INPUT }, { timeout: 5_000 }) as {
      isError?: boolean; content: Array<Record<string, unknown>>; structuredContent: Record<string, unknown>;
    };
    expect(answer.isError).toBeUndefined();
    expect(answer.content).toHaveLength(1);
    expect(answer.content[0]).toMatchObject({ type: 'image', mimeType: 'image/png' });
    expect(answer.structuredContent).toMatchObject({ status: 'complete', documentId: DOCUMENT_ID, annotationRevision: 'snapshot-4',
      view: { viewRef: VIEW_REF, pixelWidth: 640, pixelHeight: 360 }, text: '1. Keep the full note body' });
  });

  it('refuses an input key the schema does not know at the SDK, before the handler runs', async () => {
    let entered = false;
    const { bridge } = await linked(app => {
      app.registerTool('captureFeedback', { inputSchema: captureFeedbackInput }, async () => {
        entered = true;
        return failureResult(new ViewCallRefusal('NO_FEEDBACK'));
      });
    });
    await expect(bridge.callTool({ name: 'captureFeedback', arguments: { ...INPUT, requestId: 'r1' } }, { timeout: 5_000 })).rejects.toThrow(/Invalid input/);
    expect(entered).toBe(false);
  });

  it('a cancelled call reaches the handler as an aborted signal, and the Host sees no success', async () => {
    let aborted = false;
    let enter!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const { bridge } = await linked(app => {
      app.registerTool('captureFeedback', { inputSchema: captureFeedbackInput }, (_input, extra) => new Promise(resolve => {
        enter();
        extra.signal.addEventListener('abort', () => { aborted = true; resolve(failureResult(new ViewCallRefusal('VIEW_CALL_TIMEOUT'))); });
      }));
    });
    // The first request on a bridge cannot be cancelled by the SDK (request id 0 is falsy), so a listing goes first.
    await bridge.listTools({});
    const controller = new AbortController();
    const pending = bridge.callTool({ name: 'captureFeedback', arguments: INPUT }, { signal: controller.signal, timeout: 5_000 });
    await entered;
    controller.abort('host cancelled');
    // The Host's promise rejects with the cancellation; a late answer from the handler is not a success.
    await expect(pending).rejects.toThrow(/host cancelled/);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(aborted).toBe(true);
  });
});
