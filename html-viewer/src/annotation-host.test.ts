import { describe, it, expect, vi } from 'vitest';
import type { App } from '@modelcontextprotocol/ext-apps';
import { annotationHostMessage, annotationSupport, createAnnotationHost, AnnotationHostError, CAPTURE_PNG_LIMIT, APPEND_PNG_LIMIT, TEXT_LIMIT } from './annotation-host';
import type { AnnotationAppendInput } from './annotation-session';

const capabilities = { experimental: {
  'crewx/htmlViewerBinding': { version: 1 },
  'crewx/captureViewportV2': { version: 2, transport: 'browser-tab', permission: 'prompt' },
  'crewx/draftAppend': { version: 1 },
} };
// A committed view, as the screen holds it after its commit: every field the Host repeats in a v2 reply.
const VIEW = { attemptId: 'a'.repeat(64), viewId: 'b'.repeat(64), documentId: `doc_${'1'.repeat(32)}`, loadGeneration: 3,
  documentVersion: `sha256:${'c'.repeat(64)}`, documentEpoch: 'd'.repeat(32) };
const identity = { contextId: 'scope-generation-1', sessionId: 'session', sourceId: 'source', revision: 1, modelRevision: 'snapshot-1' };
const rect = { x: 0, y: 52, width: 320, height: 180 };
function bytes(width = 400, height = 200, length = 33) {
  const data = Buffer.alloc(length); data.set([137, 80, 78, 71, 13, 10, 26, 10]);
  data.writeUInt32BE(13, 8); data.write('IHDR', 12); data.writeUInt32BE(width, 16); data.writeUInt32BE(height, 20);
  return data;
}
function captureResult(params: Record<string, unknown>) {
  return { requestId: params.requestId, documentId: VIEW.documentId, mimeType: 'image/png', data: bytes().toString('base64'),
    effectiveRect: { x: 0, y: 52, width: 200, height: 100 }, logicalSize: { width: 200, height: 100 },
    pixelSize: { width: 400, height: 200 }, dpr: 1, capturedAt: '2026-10-05T07:00:00.000Z',
    viewId: VIEW.viewId, documentEpoch: VIEW.documentEpoch, documentVersion: VIEW.documentVersion, loadGeneration: VIEW.loadGeneration };
}
function blob(data: Uint8Array) {
  const blob = new Blob([new Uint8Array(data)], { type: 'image/png' });
  Object.defineProperty(blob, 'arrayBuffer', { value: async () => new Uint8Array(data).buffer }); return blob;
}
function input(revision = 1, text = 'fileName: "문서.HTML"\n#1\n전체 메모\nOverall description\n전체 설명') {
  return { identity: { ...identity, revision }, snapshot: {}, signal: new AbortController().signal,
    attachment: { sourceId: identity.sourceId, revision: identity.modelRevision, png: blob(new Uint8Array(bytes())), text, fileName: '문서.HTML' } } as unknown as AnnotationAppendInput;
}
function setup(handler: (request: { method: string; params: Record<string, unknown> }) => unknown) {
  const request = vi.fn(async (request, _schema) => handler(request)), release = vi.fn();
  const decode = vi.fn(async (_blob: Blob) => ({ image: {}, width: 400, height: 200, release }));
  const current = vi.fn(() => true), onError = vi.fn();
  const adapter = createAnnotationHost({ request } as unknown as Pick<App, 'request'>, { current, onError, decode });
  return { adapter, request, release, decode, current, onError };
}
describe('official annotation Host v2 adapter', () => {
  it('uses only official capabilities: a binding and a v2 capture transport together', () => {
    expect(annotationSupport(capabilities)).toEqual({ capture: true, append: true, binding: true });
    expect(annotationSupport({})).toEqual({ capture: false, append: false, binding: false });
    // A v2 transport without the binding cannot name a committed view, so it does not count as capture.
    expect(annotationSupport({ experimental: { 'crewx/captureViewportV2': capabilities.experimental['crewx/captureViewportV2'] } }))
      .toEqual({ capture: false, append: false, binding: false });
    for (const capture of [null, {}, { version: 1, transport: 'browser-tab', permission: 'prompt' }, { version: 3, transport: 'electron', permission: 'none' },
      { version: 2, transport: 'unknown', permission: 'none' }, { version: 2, transport: 'electron', permission: 'granted' },
      { version: 2, transport: ['electron'], permission: 'none' }, { version: '2', transport: 'electron', permission: 'none' }]) {
      expect(annotationSupport({ experimental: { 'crewx/htmlViewerBinding': { version: 1 }, 'crewx/captureViewportV2': capture } }).capture).toBe(false);
    }
    // An older Host that only advertises the v1 capture transport has no binding: the screen asks for an update.
    expect(annotationSupport({ experimental: { 'crewx/captureViewport': { version: 1, transport: 'electron', permission: 'none' } } }))
      .toEqual({ capture: false, append: false, binding: false });
    for (const binding of [null, {}, { version: 2 }, { version: '1' }]) {
      expect(annotationSupport({ experimental: { 'crewx/htmlViewerBinding': binding, 'crewx/captureViewportV2': capabilities.experimental['crewx/captureViewportV2'] } }).binding).toBe(false);
    }
    expect(annotationSupport({ experimental: { 'crewx/draftAppend': { version: 2 } } }).append).toBe(false);
  });
  it('accepts capture only for the two transport pairs the Host offers: electron with none, and browser-tab with the prompt', () => {
    const capture = (transport: unknown, permission: unknown) => annotationSupport({ experimental: {
      'crewx/htmlViewerBinding': { version: 1 },
      'crewx/captureViewportV2': { version: 2, transport, permission },
    } }).capture;
    expect(capture('electron', 'none')).toBe(true);
    expect(capture('browser-tab', 'prompt')).toBe(true);
    // Each part is a known value, but the cross products are not offered by the Host, so they are not capture.
    expect(capture('electron', 'prompt')).toBe(false);
    expect(capture('browser-tab', 'none')).toBe(false);
    expect(capture('electron', undefined)).toBe(false);
    expect(capture(['electron'], 'none')).toBe(false);
    expect(capture('browser-tab', ['prompt'])).toBe(false);
  });
  it('starts RPC synchronously, sends only declared fields, uses clipped logical size once and caller-owned resources', async () => {
    const s = setup(({ params }) => captureResult(params));
    const result = s.adapter.capture(VIEW, rect, () => true);
    expect(s.request).toHaveBeenCalledTimes(1);
    const sent = s.request.mock.calls[0][0];
    expect(sent.method).toBe('ui/crewx-capture-viewport-v2');
    expect(Object.keys(sent.params).sort()).toEqual(['rect', 'requestId', 'viewId']);
    expect(sent.params.viewId).toBe(VIEW.viewId);
    expect(sent.params.requestId).toMatch(/^[\x21-\x7e]{1,128}$/);
    const capture = await result;
    expect(capture.frame).toMatchObject({ logicalSize: { width: 200, height: 100 }, pixelSize: { width: 400, height: 200 }, dpr: 1 });
    expect(capture.frame.effectiveRect).toMatchObject({ width: 200, height: 100 });
    expect(s.release).not.toHaveBeenCalled(); capture.release(); capture.release(); expect(s.release).toHaveBeenCalledTimes(1);
  });
  it.each(['request', 'document', 'view', 'epoch', 'version', 'generation', 'data-url', 'invalid-base64', 'png-size', 'logical-size', 'dpr-zero', 'dpr-negative', 'dpr-nan', 'dpr-infinity', 'pixel-fraction', 'pixel-side', 'pixel-area', 'date', 'decoder-size'])('rejects mismatched capture %s', async kind => {
    const s = setup(({ params }) => {
      const r = captureResult(params);
      if (kind === 'request') r.requestId = 'other';
      if (kind === 'document') r.documentId = 'other';
      if (kind === 'view') r.viewId = 'e'.repeat(64);
      if (kind === 'epoch') r.documentEpoch = 'f'.repeat(32);
      if (kind === 'version') r.documentVersion = `sha256:${'0'.repeat(64)}`;
      if (kind === 'generation') r.loadGeneration = 4;
      if (kind === 'data-url') r.data = `data:image/png;base64,${r.data}`;
      if (kind === 'invalid-base64') r.data = 'not_base64';
      if (kind === 'png-size') r.data = bytes(401).toString('base64');
      if (kind === 'logical-size') r.logicalSize.width = 320;
      if (kind === 'dpr-zero') r.dpr = 0;
      if (kind === 'dpr-negative') r.dpr = -1;
      if (kind === 'dpr-nan') r.dpr = NaN;
      if (kind === 'dpr-infinity') r.dpr = Infinity;
      if (kind === 'pixel-fraction') r.pixelSize.width = 400.5;
      if (kind === 'pixel-side') r.pixelSize.width = 8193;
      if (kind === 'pixel-area') r.pixelSize = { width: 4001, height: 4000 };
      if (kind === 'date') r.capturedAt = 'yesterday';
      return r;
    });
    if (kind === 'decoder-size') s.decode.mockResolvedValueOnce({ image: {}, width: 401, height: 200, release: s.release });
    await expect(s.adapter.capture(VIEW, rect, () => true)).rejects.toThrow();
    if (kind === 'decoder-size') expect(s.release).toHaveBeenCalledOnce();
  });
  // A v1 reply carries no view identity. Under a v2 request it is refused as invalid, so no old-style capture reaches the frame.
  it('refuses a v1-shaped reply to a v2 capture request, and never decodes it', async () => {
    const { viewId: _viewId, documentEpoch: _epoch, documentVersion: _version, loadGeneration: _generation, ...v1 } = captureResult({});
    const s = setup(({ params }) => ({ ...v1, requestId: params.requestId }));
    await expect(s.adapter.capture(VIEW, rect, () => true)).rejects.toMatchObject({ code: 'UI_CAPTURE_INVALID' });
    expect(s.decode).not.toHaveBeenCalled();
  });
  // Padded IHDR fixtures exercise byte/schema budgets with an injected decoder; these are not product PNG QA.
  it.each([APPEND_PNG_LIMIT + 1, CAPTURE_PNG_LIMIT])('accepts capture byte size %i independently of append budget', async length => {
    const data = bytes(400, 200, length).toString('base64');
    const s = setup(({ params }) => ({ ...captureResult(params), data }));
    const result = await s.adapter.capture(VIEW, rect, () => true);
    expect(s.decode.mock.calls[0][0].size).toBe(length);
    expect(result.frame.dpr).toBe(1); result.release();
    const schema = s.request.mock.calls[0][1];
    expect(schema.safeParse({ ...captureResult(s.request.mock.calls[0][0].params), data }).success).toBe(true);
  });
  it.each([CAPTURE_PNG_LIMIT + 1, CAPTURE_PNG_LIMIT + 3])('rejects decoded/predecode capture size %i with the capture limit', async length => {
    const s = setup(({ params }) => ({ ...captureResult(params), data: bytes(400, 200, length).toString('base64') }));
    await expect(s.adapter.capture(VIEW, rect, () => true)).rejects.toMatchObject({
      code: 'UI_CAPTURE_TOO_LARGE', message: expect.stringContaining('16 MiB'),
    });
    expect(s.decode).not.toHaveBeenCalled();
    if (length === CAPTURE_PNG_LIMIT + 3) {
      const schema = s.request.mock.calls[0][1];
      expect(schema.safeParse({ ...captureResult(s.request.mock.calls[0][0].params), data: bytes(400, 200, length).toString('base64') }).success).toBe(false);
    }
  });
  it('reports distinct Host capture and append size limits', async () => {
    const s = setup(() => ({ isError: true, _meta: { errorCode: 'UI_CAPTURE_TOO_LARGE' } }));
    await expect(s.adapter.capture(VIEW, rect, () => true)).rejects.toMatchObject({ message: expect.stringContaining('16 MiB') });
    const large = input(); (large.attachment as { png: Blob }).png = blob(new Uint8Array(APPEND_PNG_LIMIT + 1));
    await expect(s.adapter.append(large)).rejects.toMatchObject({ message: expect.stringContaining('10 MiB') });
  });
  it('accepts exactly 10 MiB append without changing the caller attachment', async () => {
    const s = setup(({ params }) => ({ requestId: params.requestId, status: 'appended', attachmentId: 'boundary' }));
    const source = input(); (source.attachment as { png: Blob }).png = blob(new Uint8Array(APPEND_PNG_LIMIT));
    const original = source.attachment!.png;
    await s.adapter.append(source);
    expect(source.attachment!.png).toBe(original);
    expect(Buffer.from((s.request.mock.calls[0][0].params.image as { data: string }).data, 'base64')).toHaveLength(APPEND_PNG_LIMIT);
  });
  it('drops stale capture before decode and releases capture that becomes stale during decode', async () => {
    const s = setup(({ params }) => captureResult(params));
    await expect(s.adapter.capture(VIEW, rect, () => false)).rejects.toThrow(); expect(s.decode).not.toHaveBeenCalled();
    let current = true;
    s.decode.mockImplementationOnce(async () => { current = false; return { image: {}, width: 400, height: 200, release: s.release }; });
    await expect(s.adapter.capture(VIEW, rect, () => current)).rejects.toThrow(); expect(s.release).toHaveBeenCalledOnce();
  });
  it.each(['UI_CAPTURE_DENIED', 'UI_CAPTURE_SOURCE_MISMATCH', 'UI_CAPTURE_TIMEOUT'])('preserves typed recoverable capture error %s', async code => {
    const s = setup(() => ({ isError: true, _meta: { errorCode: code } }));
    await expect(s.adapter.capture(VIEW, rect, () => true)).rejects.toMatchObject({ code });
  });
  it('validates actual attachment ACK and caches delivered identity without retaining PNG', async () => {
    const s = setup(({ params }) => ({ requestId: params.requestId, status: 'appended', attachmentId: 'attachment-1' }));
    const ack = await s.adapter.append(input()); expect(ack).toEqual({ acknowledged: true, identity });
    const sent = s.request.mock.calls[0][0];
    expect(sent.method).toBe('ui/crewx-append-draft');
    expect(Object.keys(sent.params).sort()).toEqual(['image', 'requestId', 'text']);
    expect(sent.params.image).toMatchObject({ mimeType: 'image/png', name: '문서-feedback.png', data: bytes().toString('base64') });
    expect(sent.params.text).toBe(input().attachment!.text);
    expect(await s.adapter.append(input())).toEqual(ack); expect(s.request).toHaveBeenCalledOnce(); expect(s.adapter.unresolved()).toBe(false);
  });
  it.each(['timeout', 'lost-ack', 'missing-attachment', 'wrong-request', 'pending'])('retries %s with the SAME ID and exact payload; blocks different revision', async kind => {
    let first = true;
    const s = setup(({ params }) => {
      if (first) {
        first = false;
        if (kind === 'timeout') throw { code: -32001 };
        if (kind === 'pending') return { isError: true, content: [{ type: 'text', text: 'ACTION_PENDING' }] };
        if (kind === 'missing-attachment') return { requestId: params.requestId, status: 'appended' };
        if (kind === 'wrong-request') return { requestId: 'other', status: 'appended', attachmentId: 'id' };
        return {};
      }
      return { requestId: params.requestId, status: 'appended', attachmentId: 'id' };
    });
    await expect(s.adapter.append(input())).rejects.toThrow(); expect(s.adapter.unresolved()).toBe(true);
    await expect(s.adapter.append(input(2))).rejects.toMatchObject({ code: 'UI_DRAFT_BUSY' });
    await s.adapter.retry();
    expect(s.request.mock.calls[1][0]).toEqual(s.request.mock.calls[0][0]); expect(s.adapter.unresolved()).toBe(false);
  });
  it('joins pending retry and refuses concurrent new revisions', async () => {
    let resolve!: (value: unknown) => void;
    const s = setup(() => new Promise(r => { resolve = r; }));
    const first = s.adapter.append(input()); await Promise.resolve(); await Promise.resolve();
    const retry = s.adapter.retry();
    await expect(s.adapter.append(input(2))).rejects.toMatchObject({ code: 'UI_DRAFT_BUSY' });
    const sent = s.request.mock.calls[0][0]; resolve({ requestId: sent.params.requestId, status: 'appended', attachmentId: 'id' });
    expect(await first).toEqual(await retry); expect(s.request).toHaveBeenCalledOnce();
  });
  it('checks UTF-8 full text and PNG budgets without truncation or request', async () => {
    const s = setup(() => ({}));
    await expect(s.adapter.append(input(1, '한'.repeat(Math.floor(TEXT_LIMIT / 3) + 1)))).rejects.toMatchObject({ code: 'UI_DRAFT_TOO_LARGE' });
    const large = input(); (large.attachment as { png: Blob }).png = blob(new Uint8Array(APPEND_PNG_LIMIT + 1));
    await expect(s.adapter.append(large)).rejects.toMatchObject({ code: 'UI_DRAFT_TOO_LARGE' }); expect(s.request).not.toHaveBeenCalled();
  });
  it('rechecks latest identity after PNG encoding; aborted/closed operations never append', async () => {
    const s = setup(() => ({}));
    s.current.mockReturnValueOnce(true).mockReturnValue(false);
    await expect(s.adapter.append(input())).rejects.toMatchObject({ code: 'UI_DRAFT_STALE' }); expect(s.request).not.toHaveBeenCalled();
    s.adapter.destroy(); await expect(s.adapter.append(input())).rejects.toThrow();
  });
  it('definitive size refusal preserves caller blob and allows retry; rate limits new requests', async () => {
    const s = setup(() => ({ isError: true, _meta: { errorCode: 'UI_DRAFT_TOO_LARGE' } }));
    const source = input(); await expect(s.adapter.append(source)).rejects.toMatchObject({ code: 'UI_DRAFT_TOO_LARGE' });
    expect(source.attachment!.png.size).toBe(33); expect(s.adapter.unresolved()).toBe(false);
    await expect(s.adapter.append(input(2))).rejects.toMatchObject({ code: 'UI_DRAFT_RATE_LIMITED' });
  });
  it.each(['ascii', 'korean'])('accepts the exact 96 KiB UTF-8 boundary without truncation (%s)', async kind => {
    const text = kind === 'ascii' ? 'x'.repeat(98304) : '한'.repeat(32768);
    expect(new TextEncoder().encode(text).length).toBe(98304);
    const s = setup(({ params }) => ({ requestId: params.requestId, status: 'appended', attachmentId: 'boundary' }));
    await s.adapter.append(input(1, text));
    expect(s.request.mock.calls[0][0].params.text).toBe(text);
  });
  it.each(['ascii', 'korean'])('rejects one UTF-8 byte above 96 KiB with no Host request (%s)', async kind => {
    const text = (kind === 'ascii' ? 'x'.repeat(98304) : '한'.repeat(32768)) + 'x';
    const s = setup(() => ({}));
    await expect(s.adapter.append(input(1, text))).rejects.toMatchObject({ code: 'UI_DRAFT_TOO_LARGE' });
    expect(s.request).not.toHaveBeenCalled();
  });
  it('sends a full Korean feedback text above the superseded 4 KiB limit', async () => {
    const text = '#1\n' + '긴 포스트잇 전문과 설명입니다.\n'.repeat(500);
    expect(new TextEncoder().encode(text).length).toBeGreaterThan(4096);
    expect(new TextEncoder().encode(text).length).toBeLessThan(98304);
    const s = setup(({ params }) => ({ requestId: params.requestId, status: 'appended', attachmentId: 'korean-full-text' }));
    await s.adapter.append(input(1, text)); expect(s.request.mock.calls[0][0].params.text).toBe(text);
  });

  it('keeps Host error messages in English and localizes them by code for the host window', async () => {
    const refused = setup(() => ({ isError: true, _meta: { errorCode: 'UI_DRAFT_TARGET_UNAVAILABLE' } }));
    const error = await refused.adapter.append(input()).catch((cause: unknown) => cause) as AnnotationHostError;
    expect(error).toBeInstanceOf(AnnotationHostError);
    expect(error.code).toBe('UI_DRAFT_TARGET_UNAVAILABLE');
    expect(error.message).toBe('The chat input is not available. Open the input, then try again.');
    expect(refused.onError).toHaveBeenCalledWith(error);
    expect(annotationHostMessage(error.code, 'en')).toBe(error.message);
    expect(annotationHostMessage(error.code, 'ko')).toBe('대화 입력창을 사용할 수 없어요. 입력창을 연 뒤 다시 시도해 주세요.');
  });
  it.each([
    ['UI_CAPTURE_TOO_LARGE', '16 MiB, 8,192px on a side and 16,000,000 pixels', '16 MiB, 한 변 8,192px, 16,000,000pixels'],
    ['UI_DRAFT_TOO_LARGE', '10 MiB, and the feedback text up to 96 KiB', '10 MiB, 피드백 전문은 UTF-8 96 KiB'],
    ['UI_CAPTURE_DENIED', 'Screen sharing was cancelled', '화면 공유가 취소됐어요'],
  ])('describes %s in both languages with the same limits', (code, english, korean) => {
    expect(annotationHostMessage(code, 'en')).toContain(english);
    expect(annotationHostMessage(code, 'ko')).toContain(korean);
  });
  it('names Add to chat, not Draw feedback, when a screen capture needs a fresh press (literal copy, both languages)', () => {
    expect(annotationHostMessage('UI_CAPTURE_USER_ACTIVATION_REQUIRED', 'en')).toBe('Press Add to chat again to start the screen capture.');
    expect(annotationHostMessage('UI_CAPTURE_USER_ACTIVATION_REQUIRED', 'ko')).toBe('대화에 가져오기를 다시 눌러 화면 캡처를 시작해 주세요.');
    expect(annotationHostMessage('UI_CAPTURE_USER_ACTIVATION_REQUIRED', 'en')).not.toContain('Draw feedback');
    expect(annotationHostMessage('UI_CAPTURE_USER_ACTIVATION_REQUIRED', 'ko')).not.toContain('그리며 피드백');
  });
  it('explains a second delivery that waits for the previous result in literal copy (both languages)', () => {
    expect(annotationHostMessage('UI_DRAFT_BUSY', 'en')).toBe('Please check the result of the previous transfer first.');
    expect(annotationHostMessage('UI_DRAFT_BUSY', 'ko')).toBe('이전 가져오기의 결과를 먼저 확인해 주세요.');
  });
  it.each(['UI_DRAFT_ATTACHMENT_INVALID', 'UI_CAPTURE_constructor', 'UI_DRAFT_toString', ''])(
    'uses the generic retry message for the unmapped code %j', code => {
      expect(annotationHostMessage(code, 'en')).toBe('Your sticky notes are still here. Please try again.');
      expect(annotationHostMessage(code, 'ko')).toBe('포스트잇은 그대로 남아 있어요. 다시 시도해 주세요.');
      expect(new AnnotationHostError(code).message).toBe(annotationHostMessage(code, 'en'));
    });

});
