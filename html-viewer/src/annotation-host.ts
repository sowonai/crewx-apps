import type { App } from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import type { CapturedFrame } from './annotation-model';
import type { AnnotationAppendInput, AnnotationSessionIdentity } from './annotation-session';
import type { AnnotationLocale } from './annotation-copy';
import { CAPTURE_V2_CAPABILITY, CAPTURE_V2_METHOD, VIEW_BINDING_CAPABILITY, type BoundView } from './view-binding';

export const CAPTURE_PNG_LIMIT = 16 * 1024 * 1024;
export const APPEND_PNG_LIMIT = 10 * 1024 * 1024;
export const TEXT_LIMIT = 96 * 1024;
export function notifyAnnotationDirty(app: Pick<App, 'notification'>, dirty: boolean): Promise<void> {
  const notify = app.notification.bind(app) as unknown as (notification: { method: string; params: { dirty: boolean } }) => Promise<void>;
  return notify({ method: 'ui/notifications/crewx-draft-state', params: { dirty } });
}
const size = z.object({ width: z.number().positive().finite(), height: z.number().positive().finite() }).strict();
const rectSchema = size.extend({ x: z.number().finite(), y: z.number().finite() }).strict();
export type CaptureRect = z.infer<typeof rectSchema>;
const errorSchema = z.object({ isError: z.literal(true), _meta: z.object({ errorCode: z.string() }) });
// A v2 reply repeats the committed view's identity. A v1 reply has no view fields, so the strict schema refuses it.
const captureSchema = z.union([errorSchema, z.object({
  requestId: z.string(), documentId: z.string(), mimeType: z.literal('image/png'), data: z.string().max(Math.ceil(CAPTURE_PNG_LIMIT / 3) * 4),
  effectiveRect: rectSchema, logicalSize: size, pixelSize: size, dpr: z.number().positive().finite(),
  capturedAt: z.string().datetime({ offset: true }),
  viewId: z.string(), documentEpoch: z.string(), documentVersion: z.string(), loadGeneration: z.number().int().positive(),
}).strict()]);
const appendSchema = z.union([errorSchema, z.object({
  requestId: z.string(), status: z.literal('appended'), attachmentId: z.string().min(1),
}).strict()]);
/**
 * Messages for the user of the editor, keyed by the Host error code. `message` carries the English text;
 * UI callers show `annotationHostMessage(error.code, locale)` instead. `reasons` is keyed by the code
 * without its `UI_CAPTURE_` / `UI_DRAFT_` prefix.
 */
const HOST_MESSAGES = {
  en: {
    fallback: 'Your sticky notes are still here. Please try again.',
    captureTooLarge: 'The input capture PNG can be up to 16 MiB, 8,192px on a side and 16,000,000 pixels. Your work is kept.',
    reasons: {
      DENIED: 'Screen sharing was cancelled. Share the current tab, then press the button again.',
      USER_ACTIVATION_REQUIRED: 'Press Add to chat again to start the screen capture.',
      UNSUPPORTED: 'Capturing the document is not supported in this environment.',
      SOURCE_MISMATCH: 'Please share the tab that has this app.',
      NOT_VISIBLE: 'Make the document visible on screen, then press the button again.',
      OCCLUDED: 'Close the window covering the document, then press the button again.',
      STALE: 'The document or chat changed. Your sticky notes are still here.',
      TOO_LARGE: 'The combined PNG added to the chat can be up to 10 MiB, and the feedback text up to 96 KiB of UTF-8. Your work is kept.',
      ATTACHMENT_LIMIT: 'The chat has reached its attachment limit. Please check the existing attachments.',
      TARGET_UNAVAILABLE: 'The chat input is not available. Open the input, then try again.',
      BUSY: 'Please check the result of the previous transfer first.',
      TIMEOUT: 'Could not confirm whether it finished. Check the result again with the same request.',
      REQUEST_ID_CONFLICT: 'The Host read the same request differently. Please tell the lead.',
      RATE_LIMITED: 'Please try again in a moment.',
      INVALID: 'Could not read the Host response. Your work is kept.',
    },
  },
  ko: {
    fallback: '포스트잇은 그대로 남아 있어요. 다시 시도해 주세요.',
    captureTooLarge: '입력 캡처 PNG는 16 MiB, 한 변 8,192px, 16,000,000pixels까지 지원해요. 작성물은 유지됩니다.',
    reasons: {
      DENIED: '화면 공유가 취소됐어요. 현재 탭을 공유한 뒤 다시 눌러 주세요.',
      USER_ACTIVATION_REQUIRED: '대화에 가져오기를 다시 눌러 화면 캡처를 시작해 주세요.',
      UNSUPPORTED: '이 환경에서는 문서 캡처를 지원하지 않아요.',
      SOURCE_MISMATCH: '현재 앱이 있는 탭을 공유해 주세요.',
      NOT_VISIBLE: '문서를 화면에 보이게 한 뒤 다시 눌러 주세요.',
      OCCLUDED: '문서를 가리는 창을 닫은 뒤 다시 눌러 주세요.',
      STALE: '대상 문서나 대화가 바뀌었어요. 포스트잇은 그대로 남아 있어요.',
      TOO_LARGE: '대화에 가져올 합성 PNG는 10 MiB, 피드백 전문은 UTF-8 96 KiB까지 가져올 수 있어요. 작성물은 유지됩니다.',
      ATTACHMENT_LIMIT: '대화의 첨부 한도에 도달했어요. 기존 첨부를 확인해 주세요.',
      TARGET_UNAVAILABLE: '대화 입력창을 사용할 수 없어요. 입력창을 연 뒤 다시 시도해 주세요.',
      BUSY: '이전 가져오기의 결과를 먼저 확인해 주세요.',
      TIMEOUT: '완료 여부를 확인하지 못했어요. 같은 요청으로 결과를 다시 확인해 주세요.',
      REQUEST_ID_CONFLICT: 'Host가 동일 요청의 내용을 다르게 인식했어요. 리드에게 알려 주세요.',
      RATE_LIMITED: '잠시 후 다시 시도해 주세요.',
      INVALID: 'Host 응답을 확인할 수 없어요. 작성물은 유지됩니다.',
    },
  },
} as const;
/** Text for a Host error code in the host window's language. Unknown codes get the generic retry message. */
export function annotationHostMessage(code: string, locale: AnnotationLocale): string {
  const table = HOST_MESSAGES[locale];
  if (code === 'UI_CAPTURE_TOO_LARGE') return table.captureTooLarge;
  const suffix = code.replace(/^UI_(?:CAPTURE|DRAFT)_/, '');
  const reasons: Readonly<Record<string, string>> = table.reasons;
  return Object.hasOwn(reasons, suffix) ? reasons[suffix] : table.fallback;
}
export class AnnotationHostError extends Error {
  /** `message` is English; the UI shows `annotationHostMessage(code, locale)`. */
  constructor(readonly code: string, message: string = HOST_MESSAGES.en.fallback) { super(message); }
}
function failure(code: string): AnnotationHostError {
  return new AnnotationHostError(code, annotationHostMessage(code, 'en'));
}
/**
 * What the Host offers. `binding` is the loaded-view protocol; `capture` needs it too, and is the v2 capture transport. A Host that
 * has no binding is an older Host, so the screen asks for an update; a Host with a binding but no capture transport cannot capture here.
 */
// A capture transport and its permission come as one pair: the Electron bridge needs none, and a browser tab needs the prompt.
// Any other combination is a mismatch the Host does not offer, so it is not capture.
const CAPTURE_TRANSPORT_PAIRS: ReadonlySet<string> = new Set(['electron/none', 'browser-tab/prompt']);
export function annotationSupport(capabilities: unknown): { capture: boolean; append: boolean; binding: boolean } {
  const c = capabilities as { experimental?: Record<string, unknown> } | undefined;
  const binding = c?.experimental?.[VIEW_BINDING_CAPABILITY] as Record<string, unknown> | undefined;
  const capture = c?.experimental?.[CAPTURE_V2_CAPABILITY] as Record<string, unknown> | undefined;
  const append = c?.experimental?.['crewx/draftAppend'] as Record<string, unknown> | undefined;
  const bound = binding?.version === 1;
  const pair = typeof capture?.transport === 'string' && typeof capture.permission === 'string'
    ? `${capture.transport}/${capture.permission}` : '';
  return {
    binding: bound,
    capture: bound && capture?.version === 2 && CAPTURE_TRANSPORT_PAIRS.has(pair),
    append: append?.version === 1,
  };
}
/**
 * True when the Host captures a browser tab only through the person's own permission prompt. An agent request has no person
 * gesture, so the screen refuses it before any capture request is sent, and never opens a chooser.
 */
export function captureRequiresActivation(capabilities: unknown): boolean {
  const c = capabilities as { experimental?: Record<string, unknown> } | undefined;
  const capture = c?.experimental?.[CAPTURE_V2_CAPABILITY] as Record<string, unknown> | undefined;
  return capture?.transport === 'browser-tab' && capture.permission === 'prompt';
}
// The only custom RPC type extension. Both SDK and local parsing validate runtime results.
function rpc(app: Pick<App, 'request'>, method: string, params: object, schema: typeof captureSchema | typeof appendSchema): Promise<unknown> {
  const request = app.request.bind(app) as unknown as (request: { method: string; params: object }, schema: typeof captureSchema | typeof appendSchema) => Promise<unknown>;
  return request({ method, params }, schema);
}
// The payload token is part of the key: a second request for the same revision (another view) is a new request, never a cached ACK.
const key = (id: AnnotationSessionIdentity): string => JSON.stringify([id.contextId, id.sessionId, id.sourceId, id.revision, id.modelRevision, id.payload ?? null]);
let sequence = 0;
const requestId = (): string => `annotation-${globalThis.crypto.randomUUID()}-${++sequence}`;
function pngBytes(data: string): Uint8Array {
  if (data.length > Math.ceil(CAPTURE_PNG_LIMIT / 3) * 4) throw failure('UI_CAPTURE_TOO_LARGE');
  if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data) || !data) throw failure('UI_CAPTURE_INVALID');
  const binary = atob(data);
  if (btoa(binary) !== data) throw failure('UI_CAPTURE_INVALID');
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  if (bytes.length > CAPTURE_PNG_LIMIT) throw failure('UI_CAPTURE_TOO_LARGE');
  if (bytes.length < 33 || [137, 80, 78, 71, 13, 10, 26, 10].some((b, i) => bytes[i] !== b)
    || String.fromCharCode(...bytes.slice(12, 16)) !== 'IHDR'
    || new DataView(bytes.buffer).getUint32(8) !== 13) throw failure('UI_CAPTURE_INVALID');
  return bytes;
}
export interface DecodedCapture { image: object; width: number; height: number; release(): void }
async function decodePng(blob: Blob): Promise<DecodedCapture> {
  const url = URL.createObjectURL(blob), image = new Image();
  image.src = url;
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(failure('UI_CAPTURE_TIMEOUT')), 10_000);
      image.decode().then(resolve, reject).finally(() => clearTimeout(timer));
    });
    return { image, width: image.naturalWidth, height: image.naturalHeight, release: () => URL.revokeObjectURL(url) };
  } catch (error) { URL.revokeObjectURL(url); throw error; }
}
/** One verified Host capture. `sourceId` is the request's local identity; the frame is owned by the caller until released. */
export interface OwnedFrame { readonly sourceId: string; readonly frame: CapturedFrame; release(): void }
interface Delivery {
  identity: AnnotationSessionIdentity;
  requestId: string;
  payload: { requestId: string; text: string; image: { mimeType: 'image/png'; name: string; data: string } } | null;
  acknowledged: boolean;
  work: Promise<{ acknowledged: true; identity: AnnotationSessionIdentity }> | null;
}
export function createAnnotationHost(app: Pick<App, 'request'>, options: {
  current(identity: AnnotationSessionIdentity): boolean;
  onError(error: AnnotationHostError): void;
  decode?: (blob: Blob) => Promise<DecodedCapture>;
}) {
  let destroyed = false, active: Delivery | null = null, lastNewRequest = -Infinity;
  const acknowledged = new Map<string, AnnotationSessionIdentity>();
  const check = (valid: boolean, code: string): void => { if (!valid || destroyed) throw failure(code); };
  // The request names only the committed view. The Host answers with that view's identity, which must match in every field.
  function capture(view: BoundView, rect: CaptureRect, current: () => boolean): Promise<OwnedFrame> {
    check(view.viewId.length > 0 && rectSchema.safeParse(rect).success, 'UI_CAPTURE_INVALID');
    const id = requestId();
    // Sends the request as soon as it is called. The viewer calls this only after two paint frames (250 ms at most),
    // with the overlays already hidden, so the request never leaves before the captured page is clean.
    const response = rpc(app, CAPTURE_V2_METHOD, { requestId: id, viewId: view.viewId, rect }, captureSchema);
    return response.then(async raw => {
      check(current(), 'UI_CAPTURE_STALE');
      if (raw && typeof raw === 'object' && 'data' in raw && typeof raw.data === 'string'
        && raw.data.length > Math.ceil(CAPTURE_PNG_LIMIT / 3) * 4) throw failure('UI_CAPTURE_TOO_LARGE');
      const parsed = captureSchema.safeParse(raw);
      check(parsed.success, 'UI_CAPTURE_INVALID');
      const result = parsed.data!;
      if ('isError' in result) throw failure(result._meta.errorCode);
      check(result.requestId === id && result.documentId === view.documentId && result.viewId === view.viewId
        && result.documentEpoch === view.documentEpoch && result.documentVersion === view.documentVersion
        && result.loadGeneration === view.loadGeneration, 'UI_CAPTURE_SOURCE_MISMATCH');
      check(result.logicalSize.width === result.effectiveRect.width && result.logicalSize.height === result.effectiveRect.height
        && Number.isInteger(result.pixelSize.width) && Number.isInteger(result.pixelSize.height)
        && result.pixelSize.width <= 8192 && result.pixelSize.height <= 8192
        && result.pixelSize.width * result.pixelSize.height <= 16_000_000, 'UI_CAPTURE_INVALID');
      const bytes = pngBytes(result.data), header = new DataView(bytes.buffer);
      check(header.getUint32(16) === result.pixelSize.width && header.getUint32(20) === result.pixelSize.height, 'UI_CAPTURE_INVALID');
      const decoded = await (options.decode ?? decodePng)(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' }));
      try {
        check(current(), 'UI_CAPTURE_STALE');
        check(decoded.width === result.pixelSize.width && decoded.height === result.pixelSize.height, 'UI_CAPTURE_INVALID');
        let released = false;
        return { sourceId: id, frame: { image: decoded.image, effectiveRect: result.effectiveRect, logicalSize: result.logicalSize,
          pixelSize: result.pixelSize, dpr: result.dpr, capturedAt: result.capturedAt },
        release() { if (!released) { released = true; decoded.release(); } } };
      } catch (error) { decoded.release(); throw error; }
    });
  }
  async function send(delivery: Delivery): Promise<{ acknowledged: true; identity: AnnotationSessionIdentity }> {
    if (delivery.work) return delivery.work;
    if (!delivery.payload) throw failure('UI_DRAFT_INVALID');
    delivery.work = (async () => {
      try {
        const result = appendSchema.safeParse(await rpc(app, 'ui/crewx-append-draft', delivery.payload!, appendSchema));
        if (!result.success) throw failure('UI_DRAFT_INVALID');
        if ('isError' in result.data) throw failure(result.data._meta.errorCode);
        if (result.data.requestId !== delivery.requestId) throw failure('UI_DRAFT_INVALID');
        delivery.acknowledged = true; delivery.payload = null;
        if (!destroyed) acknowledged.set(key(delivery.identity), delivery.identity);
        if (active === delivery) active = null;
        // A verified ACK is real even if the editor has moved on. It is cached above; the caller's identity match decides
        // whether anything is marked delivered, so a late success is never reported as a stale failure.
        return { acknowledged: true as const, identity: delivery.identity };
      } catch (error) {
        const e = error instanceof AnnotationHostError ? error : failure('UI_DRAFT_TIMEOUT');
        // Unknown outcome/malformed ACK retains the exact payload. A definitive refusal permits a new revision.
        if (!['UI_DRAFT_TIMEOUT', 'UI_DRAFT_INVALID'].includes(e.code)) {
          delivery.payload = null; if (active === delivery) active = null;
        }
        if (!destroyed) options.onError(e);
        throw e;
      } finally { delivery.work = null; }
    })();
    return delivery.work;
  }
  return {
    capture,
    async append(input: AnnotationAppendInput) {
      check(!input.signal.aborted && options.current(input.identity), 'UI_DRAFT_STALE');
      if (acknowledged.has(key(input.identity))) return { acknowledged: true as const, identity: input.identity };
      if (active) {
        check(key(active.identity) === key(input.identity), 'UI_DRAFT_BUSY');
        return send(active);
      }
      // Only a retry of the active delivery may arrive without an attachment; a new append must carry one.
      const attachment = input.attachment;
      if (!attachment) throw failure('UI_DRAFT_STALE');
      check(attachment.sourceId === input.identity.sourceId && attachment.revision === input.identity.modelRevision, 'UI_DRAFT_STALE');
      const { png, text, fileName } = attachment;
      check(new TextEncoder().encode(text).length <= TEXT_LIMIT && png.size <= APPEND_PNG_LIMIT, 'UI_DRAFT_TOO_LARGE');
      check(png.type === 'image/png' && png.size > 0, 'UI_DRAFT_ATTACHMENT_INVALID');
      let name = fileName ? fileName.replace(/\.[^.]*$/, '') + '-feedback.png' : 'feedback.png';
      name = name.replace(/[\\/\u0000-\u001f\u007f<>:"|?*]/g, '_');
      const bytes = new Uint8Array(await png.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      check(!input.signal.aborted && options.current(input.identity), 'UI_DRAFT_STALE');
      check(!active, 'UI_DRAFT_BUSY');
      check(Date.now() - lastNewRequest >= 1000, 'UI_DRAFT_RATE_LIMITED');
      const id = requestId(); lastNewRequest = Date.now();
      active = { identity: input.identity, requestId: id, acknowledged: false, work: null,
        payload: { requestId: id, text, image: { mimeType: 'image/png', name, data: btoa(binary) } } };
      return send(active);
    },
    unresolved: (identity?: AnnotationSessionIdentity) => !!active && !active.acknowledged
      && (identity === undefined || key(active.identity) === key(identity)),
    pending: () => !!active?.work,
    async retry() { if (!active || destroyed) return null; return send(active); },
    destroy() { destroyed = true; if (active) active.payload = null; acknowledged.clear(); active = null; },
  };
}
