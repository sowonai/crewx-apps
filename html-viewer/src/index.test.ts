/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sourceHtml from './index.source.html?raw';
import generatedHtml from '../ui/index.html?raw';
import appSource from './html-viewer.ts?raw';
import architectureFixture from './test-fixtures/architecture.html?raw';
import wireframeFixture from './test-fixtures/wireframe.html?raw';
import pickerFixture from '../test/fixtures/color-picker/index.html?raw';
import pickerScript from '../test/fixtures/color-picker/components/ColorPicker.js?raw';
import pickerBrandPng from '../test/fixtures/color-picker/assets/shared/brand-mark.png?raw';
import pickerBrandSvg from '../test/fixtures/color-picker/assets/shared/brand-mark.svg?raw';
import pickerSampleSvg from '../test/fixtures/color-picker/assets/shared/sample-mark.svg?raw';
import { FRESHNESS_MS, MARK_COALESCE_MS } from './feedback-summary-publisher';
import type { App as RealApp } from '@modelcontextprotocol/ext-apps';
import type { AppBridge } from '@modelcontextprotocol/ext-apps/app-bridge';

interface ToolRequest {
  name: string;
  arguments: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

interface ViewerResult {
  structuredContent?: Record<string, unknown>;
  content?: Array<{ type: 'text'; text: string }>;
  _meta?: Record<string, unknown>;
  isError?: boolean;
}

interface StubHost {
  ontoolinput?: (params: { arguments: unknown }) => void;
  ontoolresult?: (result: ViewerResult) => void;
  onhostcontextchanged?: (context: Record<string, unknown> & { locale?: string }) => void;
  onerror?: (error: Error) => void;
  onteardown?: () => Promise<unknown>;
  connect: () => Promise<void>;
  getHostContext: () => { locale: string };
  getHostCapabilities: () => unknown;
  notification: (notification: unknown) => Promise<void>;
  request: (request: { method: string; params: unknown }, schema?: unknown) => Promise<unknown>;
  callServerTool: (request: ToolRequest) => Promise<ViewerResult>;
}

const isOriginalList = (call: ToolRequest): boolean => call.arguments.actionId === 'listDocuments'
  && Object.keys(call.arguments.input as Record<string, unknown>).length === 0;

const INSTANCE_ID = 'html-viewer-instance-test';
const WORKSPACE = 'html-viewer-workspace-test';
const THREAD_ID = 'html-viewer-thread-test';
const ACTION_TOOL = 'html_viewer_state_actions';
const FIXTURE_BASE_URL = 'https://html-viewer-fixture.test/__crewx/mcp-app-sandbox/html-viewer/fixtures/';

const fixtureDocuments = [
  { id: 'doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', title: 'Workspace architecture fixture', fileName: '아키텍처.HTML', group: 'architecture' },
  { id: 'doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', title: 'Thread detail wireframe fixture', fileName: 'Wireframe.html', group: 'wireframe' },
] as const;

const hostState = vi.hoisted(() => ({
  hosts: [] as StubHost[],
  calls: [] as ToolRequest[],
  actionResponse: null as ViewerResult | null,
  actionHandler: null as ((request: ToolRequest) => Promise<ViewerResult>) | null,
  noteHandler: null as ((request: ToolRequest) => Promise<ViewerResult>) | null,
  readHandler: null as ((request: ToolRequest) => Promise<ViewerResult>) | null,
  // The paths the fake Host refuses to sign (crewx/media/sign), for the signed-media cases.
  mediaRefuse: null as ((path: string) => boolean) | null,
  listHandler: null as (() => Promise<ViewerResult>) | null,
  // Answers the work folder modes of listDocuments. Without one the fake Host is a server that does not know them.
  placeHandler: null as ((input: Record<string, unknown>) => Promise<ViewerResult> | ViewerResult) | null,
  toolsResponse: null as unknown[] | null,
  openResponse: null as ViewerResult | Promise<ViewerResult> | null,
  listResponse: null as ViewerResult | Promise<ViewerResult> | null,
  connectFails: false,
  context: { locale: 'en' } as Record<string, unknown> & { locale: string },
  capabilities: {} as unknown,
  annotationResponse: null as ((request: { method: string; params: Record<string, unknown> }) => Promise<unknown>) | null,
  notifications: [] as unknown[],
  // The fake Host's loaded-view binding: attempts by ID, and a refusal to answer with for the named method (once).
  attempts: new Map<string, { loadGeneration: number; documentId: string; readProof: string | null }>(),
  bindingFailure: {} as Record<string, string>,
  bindingCalls: [] as string[],
  views: new Map<string, { documentId: string; documentVersion: string; documentEpoch: string; loadGeneration: number }>(),
  // How the fake candidate frame answers its bridge: ready with its epoch, ready with another epoch, or not at all. 'no-load' never loads.
  candidateAnswer: 'ready' as 'ready' | 'wrong-epoch' | 'silent' | 'no-load' | 'second-init',
  // Holds the next answer of one binding method until the gate opens, so the screen can move on before the Host replies.
  bindingHold: null as { method: string; gate: Promise<void> } | null,
  // The model-context writes the screen makes. The Host accepts them, refuses them, or holds each one until the test settles it.
  contextWrites: [] as Array<{ structuredContent?: Record<string, unknown> }>,
  contextMode: 'accept' as 'accept' | 'refuse' | 'hold',
  contextSettlers: [] as Array<(ok: boolean) => void>,
  // The tools the screen registers, and the order of registration and connect, so a test can read the one handler it answers with.
  tools: new Map<string, { config: Record<string, unknown>; callback: (args: Record<string, unknown>, extra: { signal: AbortSignal }) => Promise<Record<string, unknown>> }>(),
  events: [] as string[],
  // When set, the exporter the screen calls is this function; otherwise the real exporter runs (it needs a canvas, so jsdom fails it).
  exportOverride: null as null | ((...args: unknown[]) => unknown),
  // Where the next candidate frame reports it is scrolled.
  candidateScrollY: 0,
}));

// The real exporter needs a canvas. A test may replace it with a fake export that has the same shape, and never otherwise.
vi.mock('./annotation-export', async importOriginal => {
  const actual = await importOriginal<typeof import('./annotation-export')>();
  return {
    ...actual,
    exportAnnotation: (...args: Parameters<typeof actual.exportAnnotation>) => (hostState.exportOverride
      ? hostState.exportOverride(...args) as ReturnType<typeof actual.exportAnnotation>
      : actual.exportAnnotation(...args)),
  };
});

vi.mock('@modelcontextprotocol/ext-apps', () => ({
  App: class {
    ontoolinput?: StubHost['ontoolinput'];
    ontoolresult?: StubHost['ontoolresult'];
    onhostcontextchanged?: StubHost['onhostcontextchanged'];
    onerror?: StubHost['onerror'];
    onteardown?: StubHost['onteardown'];

    constructor() {
      hostState.hosts.push(this as unknown as StubHost);
    }

    // Records the tool like the SDK does: one registration per name on this App instance. The shared map keeps the newest instance.
    private registered = new Map<string, unknown>();
    registerTool(name: string, config: Record<string, unknown>, callback: (args: Record<string, unknown>, extra: { signal: AbortSignal }) => Promise<Record<string, unknown>>): unknown {
      if (this.registered.has(name)) throw new Error(`Tool ${name} is already registered`);
      this.registered.set(name, callback);
      hostState.events.push(`register:${name}`);
      hostState.tools.set(name, { config, callback });
      return { remove() {}, enable() {}, disable() {}, update() {} };
    }

    async connect(): Promise<void> {
      hostState.events.push('connect');
      if (hostState.connectFails) throw new Error('Host connection failed');
    }

    getHostContext(): { locale: string } {
      return hostState.context;
    }

    getHostCapabilities(): unknown { return hostState.capabilities; }
    async notification(notification: unknown): Promise<void> { hostState.notifications.push(notification); }
    updateModelContext(params: { structuredContent?: Record<string, unknown> }): Promise<unknown> {
      hostState.contextWrites.push(params);
      if (hostState.contextMode === 'refuse') return Promise.reject(new Error('HOST_REFUSED'));
      if (hostState.contextMode === 'hold') {
        return new Promise((resolve, reject) => {
          hostState.contextSettlers.push((ok) => (ok ? resolve({}) : reject(new Error('HOST_REFUSED'))));
        });
      }
      return Promise.resolve({});
    }

    async request(request: { method: string; params: unknown }): Promise<unknown> {
      hostState.calls.push({ name: request.method, arguments: {} });
      if (BINDING_METHODS.has(request.method)) {
        const hold = hostState.bindingHold;
        if (hold?.method === request.method) { hostState.bindingHold = null; await hold.gate; }
        return bindingAnswer(request.method, request.params as Record<string, unknown>);
      }
      if (request.method.startsWith('ui/crewx-') && hostState.annotationResponse) return hostState.annotationResponse(request as { method: string; params: Record<string, unknown> });
      if (request.method === 'crewx/media/sign') return signedMediaAnswer(request.params as { requests: Array<{ path: string }> });
      if (request.method !== 'tools/list') throw new Error(`Unexpected request ${request.method}`);
      if (hostState.toolsResponse) return { tools: hostState.toolsResponse };
      return {
        tools: [{
          name: ACTION_TOOL,
          description: 'Select or clear the workspace document.',
          inputSchema: {
            type: 'object',
            properties: {
              actionId: { type: 'string', enum: ['select', 'selectUnnamed', 'clear', 'listDocuments', 'readDocument', 'readAsset', 'readAssets', 'setOpenNotes'] },
              input: { type: 'object' },
            },
            required: ['actionId', 'input'],
            additionalProperties: false,
          },
        }],
      };
    }

    async callServerTool(request: ToolRequest): Promise<ViewerResult> {
      hostState.calls.push(request);
      if (request.name === ACTION_TOOL && request.arguments.actionId === 'setOpenNotes') {
        if (hostState.noteHandler) return hostState.noteHandler(request);
        return { structuredContent: { result: { accepted: true } } };
      }
      if (request.name === ACTION_TOOL && ['listWorkFolders', 'listWorkDocuments'].includes(request.arguments.actionId as string)) {
        if (hostState.placeHandler) return hostState.placeHandler(request.arguments.input as Record<string, unknown>);
        // As the App with no work folder: an id the Host does not list is nobody's.
        return request.arguments.actionId === 'listWorkFolders'
          ? { structuredContent: { result: { folders: [] } } }
          : { isError: true, content: [{ type: 'text', text: 'DOCUMENT_NOT_FOUND' }] };
      }
      if (request.name === ACTION_TOOL && request.arguments.actionId === 'listDocuments') {
        if (hostState.listHandler) return listAnswer(await hostState.listHandler());
        if (!hostState.listResponse) throw new Error('No stub Host response was configured for listDocuments');
        return listAnswer(await hostState.listResponse);
      }
      if (request.name === ACTION_TOOL && ['readDocument', 'readAsset', 'readAssets', 'readWorkDocument', 'readWorkAssets'].includes(request.arguments.actionId as string)
        && hostState.readHandler) {
        return hostState.readHandler(request);
      }
      if (request.name === ACTION_TOOL && ['readAssets', 'readWorkAssets'].includes(request.arguments.actionId as string)) {
        const input = request.arguments.input as { version: string; items: BatchItemInput[] };
        return assetBatchAnswer(input.version, input.items.map(item => ({
          reference: item.reference, status: 'error', errorCode: 'ASSET_NOT_FOUND',
        })));
      }
      if (request.name === ACTION_TOOL && request.arguments.actionId === 'readAsset') {
        return { isError: true, content: [{ type: 'text', text: 'ASSET_NOT_FOUND' }] };
      }
      if (request.name === ACTION_TOOL && ['readDocument', 'readWorkDocument'].includes(request.arguments.actionId as string)) {
        return documentRead(await hostState.openResponse, request.arguments.input as { offset: number; version: string }, request._meta);
      }
      if (request.name === ACTION_TOOL && hostState.actionHandler) return hostState.actionHandler(request);
      const result = request.name === ACTION_TOOL ? hostState.actionResponse : null;
      if (!result) throw new Error(`No stub Host response was configured for ${request.name}`);
      return result;
    }
  },
  applyDocumentTheme: vi.fn(),
  applyHostFonts: vi.fn(),
  applyHostStyleVariables: vi.fn(),
}));

// The App answers a list as a result of its own action. Titles and names carry over from the fixtures unchanged.
function listAnswer(value: ViewerResult): ViewerResult {
  if (value.isError) return value;
  const documents = (value.structuredContent?.documents ?? []) as Array<Record<string, unknown>>;
  return {
    structuredContent: {
      result: {
        documents: documents.map((document) => ({
          id: document.id, title: document.title, group: document.group,
          name: document.fileName, location: document.relativeDirectory, bytes: 1,
        })),
        roots: value.structuredContent?.roots ?? [{ root: 'docs/wireframe', group: 'wireframe', status: 'ok' }],
        issues: [],
      },
    },
  };
}

// A fixture document is one chunk. Its name is the one the open response gave under FIXTURE_BASE_URL. Any other
// response is refused as not listed, which is what the App does for a removed or unknown id.
const CONTENT_META = { 'crewx/content': { out: {} } };
const FIXTURE_VERSION = `sha256:${'1'.repeat(64)}`;
const fixtureContents: Record<string, string> = {
  'architecture.html': architectureFixture,
  'wireframe.html': wireframeFixture,
  'linked.html': '<!doctype html><html><head><link rel="stylesheet" href="_missing.css"></head><body><p>linked</p></body></html>',
};
// The fake Host's answer to the binding methods. A refusal is the Host's own error result, as the Host returns it.
const BINDING_METHODS = new Set(['ui/crewx-html-view-begin', 'ui/crewx-html-view-commit', 'ui/crewx-html-view-release']);
const token = (n: number): string => n.toString(16).padStart(64, '0');
const assetVersion = (n: number): string => `sha256:${token(n)}`;
function bindingAnswer(method: string, params: Record<string, unknown>): unknown {
  hostState.bindingCalls.push(method);
  const refusal = hostState.bindingFailure[method];
  if (refusal !== undefined) return { isError: true, _meta: { errorCode: refusal } };
  if (method === 'ui/crewx-html-view-begin') {
    const attemptId = token(hostState.attempts.size + 1);
    hostState.attempts.set(attemptId, { loadGeneration: params.loadGeneration as number, documentId: params.documentId as string, readProof: null });
    return { requestId: params.requestId, documentId: params.documentId, loadGeneration: params.loadGeneration, attemptId };
  }
  const attempt = hostState.attempts.get(params.attemptId as string);
  if (!attempt || attempt.loadGeneration !== params.loadGeneration) return { isError: true, _meta: { errorCode: 'UI_VIEW_STALE' } };
  if (method === 'ui/crewx-html-view-release') {
    return { requestId: params.requestId, attemptId: params.attemptId, loadGeneration: params.loadGeneration, released: true };
  }
  if (attempt.readProof === null || attempt.readProof !== params.readProof) return { isError: true, _meta: { errorCode: 'UI_VIEW_INCOMPLETE' } };
  const viewId = token(0x1000 + hostState.bindingCalls.length);
  const view = { documentId: attempt.documentId, documentVersion: FIXTURE_VERSION, documentEpoch: params.documentEpoch as string, loadGeneration: attempt.loadGeneration };
  hostState.views.set(viewId, view);
  return { requestId: params.requestId, attemptId: params.attemptId, viewId, ...view };
}
function documentRead(response: ViewerResult | null, input: { offset: number; version: string }, meta?: Record<string, unknown>): ViewerResult {
  const url = response?.structuredContent?.documentUrl;
  if (response?.isError) return response;
  if (typeof url !== 'string' || !url.startsWith(FIXTURE_BASE_URL)) {
    return { isError: true, content: [{ type: 'text', text: 'DOCUMENT_NOT_FOUND' }] };
  }
  if (input.offset !== 0 || input.version !== '') return { isError: true, content: [{ type: 'text', text: 'INPUT_INVALID' }] };
  const name = url.slice(FIXTURE_BASE_URL.length);
  // The marker sits on the <html> tag, which the frame keeps; a comment after it would not survive the parse.
  const source = fixtureContents[name] ?? `<!doctype html><html><head><title>${name}</title></head><body><main>${name}</main></body></html>`;
  const text = source.replace(/<html\b/iu, `<html data-fixture="${name}"`);
  const bytes = Buffer.from(text, 'utf8');
  // A bound read names its attempt; the Host answers its completed read with the proof, on this last chunk only.
  const bound = meta?.['crewx/htmlViewerRead'] as { attemptId?: string } | undefined;
  const attempt = typeof bound?.attemptId === 'string' ? hostState.attempts.get(bound.attemptId) : undefined;
  // A test can withhold the proof, as a Host whose read did not complete would.
  const proof = attempt && bound?.attemptId && hostState.bindingFailure.proof !== 'omit' ? token(0x2000 + hostState.bindingCalls.length) : null;
  if (attempt && bound?.attemptId && proof) {
    attempt.readProof = proof;
    return {
      structuredContent: { result: { version: FIXTURE_VERSION, size: bytes.length, offset: 0, end: bytes.length, done: true } },
      _meta: {
        'crewx/content': { out: { text: JSON.stringify({ base64: bytes.toString('base64') }) } },
        'crewx/htmlViewerRead': { attemptId: bound.attemptId, loadGeneration: attempt.loadGeneration, documentId: attempt.documentId,
          documentVersion: FIXTURE_VERSION, readProof: proof },
      },
    };
  }
  return {
    structuredContent: { result: { version: FIXTURE_VERSION, size: bytes.length, offset: 0, end: bytes.length, done: true } },
    _meta: { 'crewx/content': { out: { text: JSON.stringify({ base64: bytes.toString('base64') }) } } },
  };
}

function contentAnswer(text: string, input: { offset: number; version: string }): ViewerResult {
  const bytes = Buffer.from(text, 'utf8');
  return {
    structuredContent: { result: { version: FIXTURE_VERSION, size: bytes.length, offset: input.offset, end: bytes.length, done: true } },
    _meta: { 'crewx/content': { out: { text: JSON.stringify({ base64: bytes.toString('base64') }) } } },
  };
}

type BatchItemInput = { reference: string; offset: number; version?: string; knownVersion?: string };
type BatchItemAnswer = {
  reference: string;
  status?: 'chunk' | 'unchanged' | 'error';
  version?: string;
  size?: number;
  offset?: number;
  done?: boolean;
  bytes?: string;
  errorCode?: string;
};

function assetBatchAnswer(
  documentVersion: string,
  items: BatchItemAnswer[],
  pending: BatchItemInput[] = [],
): ViewerResult {
  const metadata = items.map(item => {
    if (item.status === 'error') return { reference: item.reference, status: 'error', errorCode: item.errorCode };
    if (item.status === 'unchanged') return { reference: item.reference, status: 'unchanged', version: item.version, size: item.size };
    const bytes = Buffer.from(item.bytes ?? '', 'utf8');
    const offset = item.offset ?? 0;
    return {
      reference: item.reference, status: 'chunk', version: item.version ?? FIXTURE_VERSION,
      size: item.size ?? bytes.length, offset, end: offset + bytes.length, done: item.done ?? true,
    };
  });
  const assets = items.flatMap(item => item.status === 'error' || item.status === 'unchanged' || item.bytes === undefined
    ? [] : [{ reference: item.reference, base64: Buffer.from(item.bytes, 'utf8').toString('base64') }]);
  return {
    structuredContent: { result: { documentVersion, items: metadata, pending } },
    _meta: { 'crewx/content': { out: { text: JSON.stringify({ assets }) } } },
  };
}

// The fixture a frame shows, read from its srcdoc; null when no document is shown.
// The fake Host's answer to crewx/media/sign: every file is signed, on the sandbox route, for thirty minutes, except the paths the
// test refuses (the Host answers those UNAVAILABLE).
function signedMediaAnswer(params: { requests: Array<{ path: string }> }): unknown {
  const expiresAt = Math.floor(Date.now() / 1000) + 1800;
  return {
    results: params.requests.map(item => (hostState.mediaRefuse?.(item.path) === true
      ? { path: item.path, ok: false, code: 'UNAVAILABLE' }
      : {
        path: item.path, ok: true, expiresAt,
        url: `https://sandbox.test/__crewx/mcp-app-sandbox/media/v1/k1/${encodeURIComponent(item.path)}.${expiresAt}`,
      })),
  };
}

function shownDocument(element: Element | null): string | null {
  const srcdoc = element?.getAttribute('srcdoc');
  if (srcdoc === undefined || srcdoc === null) return null;
  return /data-fixture="([^"]+)"/u.exec(srcdoc)?.[1] ?? srcdoc;
}
const frameDocument = (): string | null => shownDocument(document.querySelector<HTMLIFrameElement>('#viewer-frame'));
// The displayed frame, read fresh: a promotion replaces the element, so a reference taken before it is stale.
const liveFrame = (): HTMLIFrameElement => document.querySelector<HTMLIFrameElement>('#viewer-frame')!;
function emitFrameLink(href: string, documentId: string): void {
  const frame = liveFrame();
  const documentEpoch = /"documentEpoch":"([0-9a-f]{32})"/u.exec(frame.getAttribute('srcdoc') ?? '')?.[1];
  if (!frame.contentWindow || !documentEpoch) throw new Error('The displayed frame has no navigation identity.');
  window.dispatchEvent(new MessageEvent('message', {
    source: frame.contentWindow,
    data: { namespace: 'crewx:html-viewer-navigation', version: 1, type: 'link', documentId, documentEpoch, href },
  }));
}

// Open is the first read of a document. List and read calls are the App's own actions.
const isOpenCall = (call: ToolRequest): boolean => call.name === ACTION_TOOL
  && ['readDocument', 'readWorkDocument'].includes(call.arguments.actionId as string)
  && (call.arguments.input as { offset?: number }).offset === 0;
const isDocumentCall = (call: ToolRequest): boolean => call.name === ACTION_TOOL
  && ['listDocuments', 'readDocument', 'readAsset', 'readAssets', 'listWorkFolders', 'listWorkDocuments', 'readWorkDocument', 'readWorkAssets']
    .includes(call.arguments.actionId as string);
// Selection and other state actions: the list and the content reads are the App's own, and count apart.
const isStateCall = (call: ToolRequest): boolean => call.name === ACTION_TOOL
  && call.arguments.actionId !== 'setOpenNotes' && !isDocumentCall(call);

function makeResult(
  documentId: string | null = null, revision = 7, error: string | null = null,
  documentName: string | null = fixtureDocuments.find((doc) => doc.id === documentId)?.fileName ?? null,
): ViewerResult {
  return {
    structuredContent: {
      schemaVersion: 1,
      source: 'server',
      instanceId: INSTANCE_ID,
      definition: { id: 'crewx-app-html-viewer', version: 4, hash: 'a'.repeat(64) },
      revision,
      status: 'active',
      state: {
        documentId,
        documentName,
        error,
      },
      buttons: [],
    },
  };
}

function setMarkup(): void {
  const markup = sourceHtml.replace(/<script\b[^>]*\bsrc=["'][^"']+["'][^>]*><\/script>/i, '');
  document.open();
  document.write(markup);
  document.close();
}

function emitProjection(host: StubHost, result: ViewerResult): void {
  host.ontoolinput?.({
    arguments: { workspace: WORKSPACE, threadId: THREAD_ID, instanceId: INSTANCE_ID },
  });
  host.ontoolresult?.(result);
}

// The candidate frame of an open, as a browser runs it. Its load fires once; the bridge then attaches and posts init, and the
// producer answers ready with the epoch its srcdoc carries. Nothing is answered for a frame the App did not build.
const candidateSessions = new WeakMap<HTMLIFrameElement, { posts: Array<Record<string, unknown>>; loaded: boolean; answered: boolean }>();
function completeCandidate(): void {
  const element = document.querySelector<HTMLIFrameElement>('iframe.viewer-candidate');
  const frameWindow = element?.contentWindow;
  if (!element || !frameWindow || element.getAttribute('srcdoc') === null) return;
  let session = candidateSessions.get(element);
  if (!session) {
    session = { posts: [], loaded: false, answered: false };
    candidateSessions.set(element, session);
    const posts = session.posts;
    Object.defineProperty(frameWindow, 'postMessage', { configurable: true, value: (message: Record<string, unknown>) => { posts.push(message); } });
  }
  if (!session.loaded) {
    if (hostState.candidateAnswer === 'no-load') return;
    session.loaded = true;
    element.dispatchEvent(new Event('load'));
    return;
  }
  const init = session.posts.at(-1);
  if (session.answered || init?.type !== 'init') return;
  if (hostState.candidateAnswer === 'second-init' && session.posts.filter((post) => post.type === 'init').length < 2) return;
  session.answered = true;
  if (hostState.candidateAnswer === 'silent') return;
  const shownEpoch = /"documentEpoch":"([0-9a-f]{32})"/u.exec(element.getAttribute('srcdoc') ?? '')?.[1];
  const epoch = hostState.candidateAnswer === 'wrong-epoch' ? 'f'.repeat(32) : shownEpoch;
  const sample = { seq: 1, layoutEpoch: 1, viewport: { width: 800, height: 600, scrollX: 0, scrollY: hostState.candidateScrollY, scrollWidth: 800, scrollHeight: 9000 }, anchors: [] };
  window.dispatchEvent(new MessageEvent('message', {
    source: frameWindow,
    data: { namespace: 'crewx:html-viewer-measurement', version: 1, type: 'ready', documentId: init.documentId, sessionId: init.sessionId,
      generation: init.generation, documentEpoch: epoch, requestId: init.requestId, sample },
  }));
}

async function settleUi(): Promise<void> {
  // Enough ticks for a capture to flush, reach the Host and export before the append it leads to, and for a document to
  // arrive chunk by chunk: an open reads the list, the document and each reference in turn. A candidate is answered as it appears.
  for (let index = 0; index < 256; index += 1) {
    completeCandidate();
    await Promise.resolve();
  }
}

function deferredOpen(): { promise: Promise<ViewerResult>; resolve: (result: ViewerResult) => void } {
  let resolve!: (result: ViewerResult) => void;
  const promise = new Promise<ViewerResult>((complete) => { resolve = complete; });
  return { promise, resolve };
}

function setViewport(viewportWidth: number, panelWidth: number): void {
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    value: viewportWidth,
  });
  Object.defineProperty(document.querySelector<HTMLElement>('#viewer-panel'), 'clientWidth', {
    configurable: true,
    value: panelWidth,
  });
  window.dispatchEvent(new Event('resize'));
}

// The Host's call of the answer link tool. The screen waits with real timers, so both are run until it answers.
async function openLink(relativeName: string, signal: AbortSignal = new AbortController().signal): Promise<Record<string, unknown>> {
  let answer: Record<string, unknown> | null = null;
  void hostState.tools.get('openFileLink')!.callback({ relativeName }, { signal })
    .then((result) => { answer = result.structuredContent as Record<string, unknown>; });
  for (let round = 0; round < 100 && !answer; round += 1) {
    await settleUi();
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
  await settleUi();
  return answer!;
}

describe('HTML Viewer package UI', () => {
  let host: StubHost;

  beforeEach(async () => {
    // Frames are synchronous microtasks here, so the paint flush settles within the same test tick as the request.
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { queueMicrotask(() => callback(0)); return 0; });
    hostState.hosts.length = 0;
    hostState.calls.length = 0;
    hostState.actionResponse = null;
    hostState.actionHandler = null;
    hostState.noteHandler = null;
    hostState.readHandler = null;
    hostState.mediaRefuse = null;
    hostState.placeHandler = null;
    hostState.candidateScrollY = 0;
    hostState.listHandler = null;
    hostState.toolsResponse = null;
    hostState.openResponse = null;
    hostState.listResponse = { structuredContent: { documents: fixtureDocuments } };
    hostState.connectFails = false;
    hostState.context = { locale: 'en' };
    hostState.capabilities = {}; hostState.annotationResponse = null; hostState.notifications = [];
    hostState.attempts.clear(); hostState.bindingFailure = {}; hostState.bindingCalls.length = 0; hostState.views.clear();
    hostState.candidateAnswer = 'ready'; hostState.bindingHold = null;
    hostState.contextWrites.length = 0; hostState.contextMode = 'accept'; hostState.contextSettlers.length = 0;
    hostState.tools.clear(); hostState.events.length = 0; hostState.exportOverride = null;
    setMarkup();
    await vi.resetModules();
    await import('./html-viewer');
    host = hostState.hosts[0]!;
    await settleUi();
  });

  afterEach(async () => {
    await host.onteardown?.();
    vi.restoreAllMocks(); vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('keeps the existing copy and produces a self-contained HTML entry', () => {
    expect(sourceHtml).toContain('src="./html-viewer.ts"');
    expect(generatedHtml).toContain('<title>HTML Viewer</title>');
    expect(generatedHtml).toContain('HTML documents');
    expect(generatedHtml).toContain('Documents');
    expect(generatedHtml).toContain('Select a document');
    expect(generatedHtml).toContain('Clear');
    expect(generatedHtml).toContain('The document could not be opened.');
    expect(generatedHtml).toContain('문서를 열 수 없습니다.');
    expect(generatedHtml).not.toMatch(/<script\b[^>]*\bsrc\s*=/i);
    expect(generatedHtml).not.toMatch(/<link\b[^>]*\bhref\s*=/i);
    expect(appSource).not.toContain('crewx_app_html_viewer_open');
    expect(appSource).toContain("'listDocuments'");
    expect(appSource).toContain("'readDocument'");
    expect(appSource).toContain('findActionToolName');
    expect(appSource).not.toContain('crewx_app_html_viewer_action');
    expect(architectureFixture).toContain('Isolated architecture fixture');
    expect(wireframeFixture).toContain('Isolated wireframe fixture');
  });

  it('waits for the startup folder check before sending the first document selection', async () => {
    const folderCheck = deferredOpen();
    let folderCheckPending = true;
    let refused = 0;
    const selected: string[] = [];
    hostState.placeHandler = () => folderCheck.promise.then((result) => { folderCheckPending = false; return result; });
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } };
    hostState.actionHandler = async (request) => {
      if (request.arguments.actionId !== 'select') return makeResult();
      const input = request.arguments.input as { documentId: string };
      if (folderCheckPending) {
        refused += 1;
        return { isError: true, content: [{ type: 'text', text: 'ACTION_IN_FLIGHT' }] };
      }
      selected.push(input.documentId);
      return makeResult(input.documentId, 8);
    };

    emitProjection(host, makeResult());
    await settleUi();
    const first = document.querySelector<HTMLButtonElement>('.document-button');
    expect(first).not.toBeNull();
    first!.click();
    await settleUi();
    expect(selected).toEqual([]);
    expect(refused).toBe(0);

    folderCheck.resolve({ structuredContent: { result: { folders: [] } } });
    await settleUi();
    expect(selected).toEqual([fixtureDocuments[0]!.id]);
    expect(refused).toBe(0);
  });

  it('lists fixture documents, preserves selection and open envelopes, and clears selection', async () => {
    emitProjection(host, makeResult());
    await settleUi();
    expect(document.querySelectorAll('.document-button')).toHaveLength(2);
    expect(document.querySelector('#count')?.textContent).toBe('2');
    expect(hostState.calls.find((call) => isDocumentCall(call))).toEqual({
      name: ACTION_TOOL,
      arguments: { actionId: 'listDocuments', input: {} },
    });

    document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
    const selectedResult = makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', 8);
    hostState.actionResponse = selectedResult;
    hostState.openResponse = {
      structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` },
    };
    document.querySelector<HTMLButtonElement>('.document-button')!.click();
    await settleUi();

    expect(hostState.calls.find((call) => isStateCall(call))).toEqual({
      name: ACTION_TOOL,
      arguments: { actionId: 'select', input: { documentId: 'doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', documentName: '아키텍처.HTML' } },
    });
    expect(hostState.calls.find((call) => isOpenCall(call))).toEqual({
      name: ACTION_TOOL,
      arguments: { actionId: 'readDocument', input: { documentId: 'doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', offset: 0, version: '' } }, _meta: CONTENT_META,
    });
    expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(true);
    expect(document.querySelector('#selected-title')?.textContent).toBe('아키텍처.HTML');
    expect(frameDocument())
      .toBe('architecture.html');
    expect(document.querySelector<HTMLButtonElement>('#clear')?.disabled).toBe(false);

    hostState.actionResponse = makeResult(null, 9);
    document.querySelector<HTMLButtonElement>('#clear')!.click();
    await settleUi();

    const actionCalls = hostState.calls.filter((call) => isStateCall(call));
    expect(actionCalls[1]).toEqual({
      name: ACTION_TOOL,
      arguments: { actionId: 'clear', input: { documentId: null, documentName: null } },
    });
    expect(document.querySelector<HTMLIFrameElement>('#viewer-frame')?.hasAttribute('srcdoc')).toBe(false);
    expect(document.querySelector<HTMLButtonElement>('#clear')?.disabled).toBe(true);
  });

  it('dispatches named, differently named, unnamed and clear pairs through DOM clicks and ingests Host projections', async () => {
    hostState.listResponse = { structuredContent: { documents: [
      ...fixtureDocuments, { id: 'doc_4af52202f77beb11ba59ce2056aa7878', title: 'Do not infer this title.html', group: 'wireframe' },
    ] } };
    emitProjection(host, makeResult());
    await settleUi();
    for (const [index, id, name, title, actionId] of [
      [0, 'doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', '아키텍처.HTML', fixtureDocuments[0].title, 'select'],
      [1, 'doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 'Wireframe.html', fixtureDocuments[1].title, 'select'],
      [2, 'doc_4af52202f77beb11ba59ce2056aa7878', null, 'Do not infer this title.html', 'selectUnnamed'],
    ] as const) {
      hostState.actionResponse = makeResult(id, 8 + index, null, name);
      hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}${id}.html` } };
      document.querySelectorAll<HTMLButtonElement>('.document-button')[index]!.click();
      await settleUi();
      expect(hostState.calls.filter((call) => isStateCall(call)).at(-1)?.arguments)
        .toEqual({ actionId, input: { documentId: id, documentName: name } });
      expect(document.querySelectorAll('.document-button')[index]!.getAttribute('aria-current')).toBe('true');
      expect(document.querySelector('#selected-title')!.textContent).toBe(name ?? title);
      expect(frameDocument())
        .toBe(`${id}.html`);
    }
    hostState.actionResponse = makeResult(null, 11);
    document.querySelector<HTMLButtonElement>('#clear')!.click();
    await settleUi();
    expect(hostState.calls.filter((call) => isStateCall(call)).at(-1)?.arguments)
      .toEqual({ actionId: 'clear', input: { documentId: null, documentName: null } });
    expect(document.querySelectorAll('[aria-current="true"]')).toHaveLength(0);
    expect(document.querySelector<HTMLButtonElement>('#clear')!.disabled).toBe(true);
    expect(document.querySelector<HTMLIFrameElement>('#viewer-frame')!.hasAttribute('srcdoc')).toBe(false);
  });

  it('opens a legacy id-only projection and sends nothing when that open document is chosen', async () => {
    const legacy = makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0');
    delete (legacy.structuredContent!.state as Record<string, unknown>).documentName;
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } };
    emitProjection(host, legacy);
    await settleUi();
    expect(document.querySelector<HTMLIFrameElement>('#viewer-frame')!.hidden).toBe(false);
    expect(hostState.calls.filter((call) => isStateCall(call))).toHaveLength(0);
    expect(legacy.structuredContent!.state).toEqual({ documentId: 'doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', error: null });
    document.querySelector<HTMLButtonElement>('.document-button')!.click();
    await settleUi();
    expect(hostState.calls.filter((call) => isStateCall(call))).toHaveLength(0);
    expect(document.querySelector<HTMLIFrameElement>('#viewer-frame')!.hidden).toBe(false);
  });

  it.each(['rejected', 'state-error', 'malformed', 'wrong-instance', 'wrong-id', 'wrong-name', 'stale', 'transport'])
  ('preserves the existing selection and iframe on an invalid select or clear response (%s)', async (failure) => {
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } };
    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
    for (const actionId of ['select', 'clear']) {
      const response = makeResult(actionId === 'select' ? 'doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0' : null, 8);
      if (failure === 'rejected') response.isError = true;
      if (failure === 'state-error') (response.structuredContent!.state as Record<string, unknown>).error = 'Rejected';
      if (failure === 'malformed') response.structuredContent = { state: { documentId: null } };
      if (failure === 'wrong-instance') response.structuredContent!.instanceId = 'another-instance';
      if (failure === 'wrong-id') (response.structuredContent!.state as Record<string, unknown>).documentId = 'unknown';
      if (failure === 'wrong-name') (response.structuredContent!.state as Record<string, unknown>).documentName = 'Wrong.html';
      if (failure === 'stale') response.structuredContent!.revision = 6;
      hostState.actionResponse = response;
      if (failure === 'transport') hostState.actionHandler = async () => { throw new Error('Transport failed'); };
      const opens = hostState.calls.filter((call) => isDocumentCall(call)).length;
      if (actionId === 'select') document.querySelectorAll<HTMLButtonElement>('.document-button')[1]!.click();
      else document.querySelector<HTMLButtonElement>('#clear')!.click();
      await settleUi();
      expect(document.querySelector('#selected-title')!.textContent).toBe(fixtureDocuments[0].fileName);
      expect(document.title).toBe(fixtureDocuments[0].fileName);
      expect(document.querySelector('.document-button')!.getAttribute('aria-current')).toBe('true');
      expect(frameDocument())
        .toBe('architecture.html');
      expect(document.querySelector<HTMLIFrameElement>('#viewer-frame')!.hidden).toBe(false);
      expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(false);
      expect(document.querySelector<HTMLElement>('#error')!.hidden).toBe(false);
      expect(hostState.calls.filter((call) => isDocumentCall(call))).toHaveLength(opens);
    }
  });

  it.each([undefined, null, 42, '', '<b>.html', '/tmp/A.html', 'folder/A.html', 'folder\\A.html',
    'https://example.test/A.html', 'file:A.html', 'C:\\A.html', '~/A.html', '.', '..', 'x'.repeat(2049)])
  ('selects with a null name when list metadata is missing or unsafe (%s)', async (fileName) => {
    hostState.listResponse = { structuredContent: { documents: [{ ...fixtureDocuments[0], fileName }] } };
    emitProjection(host, makeResult(null));
    await settleUi();
    hostState.actionResponse = makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', 8, null, null);
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } };
    document.querySelector<HTMLButtonElement>('.document-button')!.click();
    await settleUi();
    expect(hostState.calls.filter((call) => isStateCall(call)).at(-1)?.arguments)
      .toEqual({ actionId: 'selectUnnamed', input: { documentId: 'doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', documentName: null } });
    expect(document.querySelector<HTMLIFrameElement>('#viewer-frame')!.hidden).toBe(false);
    expect(document.title).toBe('');
  });

  it('requires tools/list to advertise all three actions before dispatching', async () => {
    hostState.toolsResponse = [{ name: ACTION_TOOL, inputSchema: {
      type: 'object', properties: { actionId: { type: 'string', enum: ['select', 'clear'] }, input: { type: 'object' } },
      required: ['actionId', 'input'], additionalProperties: false,
    } }];
    await host.onteardown?.();
    await vi.resetModules();
    await import('./html-viewer');
    host = hostState.hosts.at(-1)!;
    await settleUi();
    emitProjection(host, makeResult());
    await settleUi();
    document.querySelector<HTMLButtonElement>('#browse-documents')!.click();
    expect(document.querySelectorAll('.document-button')).toHaveLength(0);
    expect(hostState.calls.filter((call) => isDocumentCall(call))).toHaveLength(0);
    expect(hostState.calls.filter((call) => isStateCall(call))).toHaveLength(0);
    expect(document.querySelector('#error')!.textContent).toBe('The document list could not be loaded.');
    expect(document.querySelector<HTMLIFrameElement>('#viewer-frame')!.hidden).toBe(true);
  });

  it.each(['A', '한'.repeat(2048)])('preserves safe filename length boundaries (%#)', async (fileName) => {
    hostState.listResponse = { structuredContent: { documents: [{ ...fixtureDocuments[0], fileName }] } };
    emitProjection(host, makeResult());
    await settleUi();
    hostState.actionResponse = makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', 8, null, fileName);
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } };
    document.querySelector<HTMLButtonElement>('.document-button')!.click();
    await settleUi();
    expect(hostState.calls.filter((call) => isStateCall(call)).at(-1)?.arguments)
      .toEqual({ actionId: 'select', input: { documentId: 'doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', documentName: fileName } });
    expect(document.querySelector<HTMLIFrameElement>('#viewer-frame')!.hidden).toBe(false);
  });

  it('waits for the action projection before changing the selected document', async () => {
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } };
    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    const pending = deferredOpen();
    hostState.actionHandler = async () => pending.promise;
    document.querySelectorAll<HTMLButtonElement>('.document-button')[1]!.click();
    await settleUi();
    expect(document.querySelector('#selected-title')!.textContent).toBe(fixtureDocuments[0].fileName);
    expect(frameDocument())
      .toBe('architecture.html');
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}wireframe.html` } };
    pending.resolve(makeResult('doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 8));
    await settleUi();
    expect(document.querySelector('#selected-title')!.textContent).toBe(fixtureDocuments[1].fileName);
    expect(frameDocument())
      .toBe('wireframe.html');
  });

  it('opens a listed link in the viewer, applies its fragment, and follows link history', async () => {
    const firstId = 'doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0';
    const secondId = 'doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0';
    hostState.listResponse = { structuredContent: { documents: [
      { id: firstId, title: 'Index', fileName: 'index.html', relativeDirectory: 'docs/wireframe', group: 'wireframe' },
      { id: secondId, title: 'Agent editor', fileName: 'DEMO-EDITOR.html', relativeDirectory: 'docs/wireframe', group: 'wireframe' },
    ] } };
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}index.html` } };
    emitProjection(host, makeResult(firstId, 8, null, 'index.html'));
    await settleUi();
    expect(frameDocument()).toBe('index.html');
    expect(document.querySelector<HTMLButtonElement>('#history-back')!.disabled).toBe(true);

    let selectionRevision = 9;
    hostState.actionHandler = async request => {
      const input = request.arguments.input as { documentId: string; documentName: string };
      return makeResult(input.documentId, selectionRevision++, null, input.documentName);
    };
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}wireframe.html` } };
    emitFrameLink('DEMO-EDITOR.html?tab=1#edit', firstId);
    await settleUi();
    expect(hostState.calls.filter(call => isStateCall(call)).at(-1)?.arguments).toEqual({
      actionId: 'select', input: { documentId: secondId, documentName: 'DEMO-EDITOR.html' },
    });
    expect(frameDocument()).toBe('wireframe.html');
    expect(document.querySelector<HTMLButtonElement>('#history-back')!.disabled).toBe(false);
    expect(document.querySelector<HTMLButtonElement>('#history-forward')!.disabled).toBe(true);
    expect(candidateSessions.get(liveFrame())?.posts).toContainEqual(expect.objectContaining({ type: 'set-fragment', fragment: '#edit' }));

    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}index.html` } };
    document.querySelector<HTMLButtonElement>('#history-back')!.click();
    await settleUi();
    expect(frameDocument()).toBe('index.html');
    expect(document.querySelector<HTMLButtonElement>('#history-back')!.disabled).toBe(true);
    expect(document.querySelector<HTMLButtonElement>('#history-forward')!.disabled).toBe(false);

    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}wireframe.html` } };
    document.querySelector<HTMLButtonElement>('#history-forward')!.click();
    await settleUi();
    expect(frameDocument()).toBe('wireframe.html');
    expect(document.querySelector<HTMLButtonElement>('#history-forward')!.disabled).toBe(true);
    expect(candidateSessions.get(liveFrame())?.posts).toContainEqual(expect.objectContaining({ type: 'set-fragment', fragment: '#edit' }));
  });

  it('does not send an empty fragment to a newly opened srcdoc', async () => {
    const firstId = 'doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0';
    const secondId = 'doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0';
    hostState.listResponse = { structuredContent: { documents: [
      { id: firstId, title: 'Index', fileName: 'index.html', relativeDirectory: 'docs/wireframe', group: 'wireframe' },
      { id: secondId, title: 'Agent editor', fileName: 'DEMO-EDITOR.html', relativeDirectory: 'docs/wireframe', group: 'wireframe' },
    ] } };
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}index.html` } };
    emitProjection(host, makeResult(firstId, 8, null, 'index.html'));
    await settleUi();
    hostState.actionHandler = async request => {
      const input = request.arguments.input as { documentId: string; documentName: string };
      return makeResult(input.documentId, 9, null, input.documentName);
    };
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}wireframe.html` } };
    emitFrameLink('DEMO-EDITOR.html', firstId);
    await settleUi();
    expect(frameDocument()).toBe('wireframe.html');
    expect(candidateSessions.get(liveFrame())?.posts.some(message => message.type === 'set-fragment')).toBe(false);
  });

  it('keeps unlisted and external links in the current frame and offers an external link copy action', async () => {
    const currentId = 'doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0';
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}index.html` } };
    emitProjection(host, makeResult(currentId, 8, null, 'index.html'));
    await settleUi();
    const originalFrame = liveFrame();

    emitFrameLink('../private/report.html', currentId);
    await settleUi();
    expect(frameDocument()).toBe('index.html');
    expect(liveFrame()).toBe(originalFrame);
    expect(document.querySelector('#error-message')!.textContent).toBe('This document is not in the list: report.html');
    expect(document.querySelector<HTMLButtonElement>('#copy-link')!.hidden).toBe(true);

    emitFrameLink('https://example.com/docs?q=1', currentId);
    await settleUi();
    expect(frameDocument()).toBe('index.html');
    expect(liveFrame()).toBe(originalFrame);
    expect(document.querySelector('#error-message')!.textContent).toContain('https://example.com/docs?q=1');
    expect(document.querySelector<HTMLButtonElement>('#copy-link')!.hidden).toBe(false);
  });

  it('names the shell with the committed basename only, preserving case and Korean, and clears it on clear and unnamed selection', async () => {
    hostState.listResponse = { structuredContent: { documents: [
      ...fixtureDocuments, { id: 'doc_4af52202f77beb11ba59ce2056aa7878', title: 'Do not infer this title.html', group: 'wireframe' },
    ] } };
    emitProjection(host, makeResult());
    await settleUi();
    expect(document.title).toBe('');
    document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
    for (const [index, id, name] of [[0, 'doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', '아키텍처.HTML'], [1, 'doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 'Wireframe.html'], [2, 'doc_4af52202f77beb11ba59ce2056aa7878', null]] as const) {
      hostState.actionResponse = makeResult(id, 8 + index, null, name);
      hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}${id}.html` } };
      document.querySelectorAll<HTMLButtonElement>('.document-button')[index]!.click();
      await settleUi();
      expect(document.title).toBe(name ?? '');
    }
    hostState.actionResponse = makeResult(null, 11);
    document.querySelector<HTMLButtonElement>('#clear')!.click();
    await settleUi();
    expect(document.title).toBe('');
  });

  it.each([['named', false], ['legacy id-only', true]])('names a restored %s committed document from the approved listing', async (_kind, legacy) => {
    const restored = makeResult('doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0');
    if (legacy) delete (restored.structuredContent!.state as Record<string, unknown>).documentName;
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}wireframe.html` } };
    emitProjection(host, restored);
    await settleUi();
    expect(document.querySelector<HTMLIFrameElement>('#viewer-frame')!.hidden).toBe(false);
    expect(document.title).toBe('Wireframe.html');
  });

  it('keeps the shown name while a select is pending, and keeps the shown document when the selected one fails to open', async () => {
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } };
    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
    const pending = deferredOpen();
    hostState.actionHandler = async () => pending.promise;
    document.querySelectorAll<HTMLButtonElement>('.document-button')[1]!.click();
    await settleUi();
    expect(document.title).toBe('아키텍처.HTML');
    hostState.openResponse = { isError: true };
    pending.resolve(makeResult('doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 8));
    await settleUi();
    // The document on screen is still the one it was: a refused open names the view it kept, never the selection it failed to show.
    expect(document.querySelector<HTMLElement>('#error-message')!.textContent).toBe('The document could not be refreshed. Your previous view is still here.');
    expect(frameDocument()).toBe('architecture.html');
    expect(document.title).toBe('아키텍처.HTML');
  });

  it('ignores a stale open response after a newer external selection and never names the stale document', async () => {
    const stale = deferredOpen();
    hostState.openResponse = stale.promise;
    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    expect(document.title).toBe('');
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}wireframe.html` } };
    emitProjection(host, makeResult('doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 8));
    stale.resolve({ structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } });
    await settleUi();
    expect(document.title).toBe('Wireframe.html');
    expect(frameDocument()).toBe('wireframe.html');
  });

  it('clears the committed name when a clean scope change invalidates the open document', async () => {
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } };
    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    expect(document.title).toBe('아키텍처.HTML');
    host.ontoolinput?.({ arguments: { workspace: 'other-workspace', threadId: THREAD_ID, instanceId: INSTANCE_ID } });
    await settleUi();
    expect(document.title).toBe('');
    expect(document.querySelector<HTMLIFrameElement>('#viewer-frame')!.hasAttribute('srcdoc')).toBe(false);
  });

  it('names a restored committed document from its safe state name when the listing omits the filename', async () => {
    hostState.listResponse = { structuredContent: { documents: [{ id: 'doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', title: 'Thread detail wireframe fixture', group: 'wireframe' }] } };
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}wireframe.html` } };
    emitProjection(host, makeResult('doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 7, null, '복원된 상태.html'));
    await settleUi();
    expect(frameDocument()).toBe('wireframe.html');
    expect(document.title).toBe('복원된 상태.html');
  });

  it('resets a restored explicit unnamed selection to the App name even when the listing has a filename', async () => {
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } };
    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', 7, null, null));
    await settleUi();
    expect(frameDocument()).toBe('architecture.html');
    expect(document.title).toBe('');
  });

  it.each([42, '', '/tmp/A.html', 'folder\\A.html', 'https://example.test/A.html', 'C:\\A.html', '<b>.html', '.', '..', 'A\u0007.html', 'x'.repeat(2049)])
  ('never titles the shell with an unsafe saved state name, even when the listing has a safe filename (%s)', async (name) => {
    const restored = makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0');
    (restored.structuredContent!.state as Record<string, unknown>).documentName = name;
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } };
    emitProjection(host, restored);
    await settleUi();
    expect(frameDocument()).toBe('architecture.html');
    expect(document.title).toBe('');
  });

  it('does not title the shell with a newly announced state name until its open commits', async () => {
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } };
    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    expect(document.title).toBe('아키텍처.HTML');
    const pending = deferredOpen();
    hostState.openResponse = pending.promise;
    emitProjection(host, makeResult('doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 8, null, 'Announced.html'));
    await settleUi();
    // The shown document keeps its own name until the announced one is promoted.
    expect(document.title).toBe('아키텍처.HTML');
    pending.resolve({ structuredContent: { documentUrl: `${FIXTURE_BASE_URL}wireframe.html` } });
    await settleUi();
    expect(frameDocument()).toBe('wireframe.html');
    expect(document.title).toBe('Announced.html');
  });

  it('starts hidden before connection and stays hidden after Host results, locale and resize', async () => {
    setMarkup();
    expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(true);
    expect(document.querySelector('#list-toggle')!.getAttribute('aria-expanded')).toBe('false');
    await vi.resetModules();
    await import('./html-viewer');
    host = hostState.hosts[hostState.hosts.length - 1]!;
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } };
    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    host.onhostcontextchanged?.({ locale: 'ko' });
    for (const width of [1280, 560, 320]) {
      setViewport(width, width);
      expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(true);
      expect(document.querySelector('#list-toggle')!.getAttribute('aria-expanded')).toBe('false');
    }
    expect(document.querySelector('#list-toggle')!.getAttribute('aria-label')).toBe('파일 찾기 · 아키텍처.HTML');
    expect(document.querySelector('#selected-title')!.getAttribute('title')).toBe('아키텍처.HTML');
    expect(document.querySelector('#viewer-hint')).toBeNull();
  });

  it('the file button is an icon: no filename text in the bar, name in the accessible name and the tooltip', async () => {
    setMarkup();
    await vi.resetModules();
    await import('./html-viewer');
    host = hostState.hosts[hostState.hosts.length - 1]!;
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } };
    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    host.onhostcontextchanged?.({ locale: 'en' });
    const toggle = document.querySelector<HTMLButtonElement>('#list-toggle')!;
    const tip = document.querySelector<HTMLElement>('#bar-tip')!;
    expect(toggle.getAttribute('aria-label')).toBe('Find file · 아키텍처.HTML');
    expect(toggle.hasAttribute('title')).toBe(false);
    expect(document.querySelector('#list-label')).toBeNull();
    expect(document.querySelector('#top-bar .bar-name')).toBeNull();
    expect(getComputedStyle(document.querySelector('#selected-title')!).position).toBe('absolute');
    expect(tip.hidden).toBe(true);
    toggle.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe('아키텍처.HTML');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(tip.hidden).toBe(true);
    toggle.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
    toggle.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
    expect(tip.hidden).toBe(true);
    // The name follows the next document.
    emitProjection(host, makeResult('doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 8, null, 'Announced.html'));
    await settleUi();
    expect(toggle.getAttribute('aria-label')).toMatch(/^Find file · /);
  });

  it('collapses to the left, keeps aria-expanded and the choice per App instance, and restores it after reload', async () => {
    window.localStorage.clear();
    setMarkup();
    await vi.resetModules();
    await import('./html-viewer');
    host = hostState.hosts[hostState.hosts.length - 1]!;
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } };
    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    host.onhostcontextchanged?.({ locale: 'en' });
    const toggle = document.querySelector<HTMLButtonElement>('#bar-toggle')!;
    const bar = document.querySelector<HTMLElement>('#top-bar')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.getAttribute('aria-label')).toBe('Collapse toolbar');
    expect(bar.classList.contains('is-collapsed')).toBe(false);
    expect(document.querySelector<HTMLElement>('#bar-mini-badge')!.hidden).toBe(true);
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-label')).toBe('Expand toolbar');
    expect(bar.classList.contains('is-collapsed')).toBe(true);
    expect(window.localStorage.getItem(`crewx.html-viewer.bar-collapsed:${INSTANCE_ID}`)).toBe('1');
    // Reload of the same instance restores the collapsed bar.
    setMarkup();
    await vi.resetModules();
    await import('./html-viewer');
    host = hostState.hosts[hostState.hosts.length - 1]!;
    host.ontoolinput?.({ arguments: { workspace: WORKSPACE, threadId: THREAD_ID, instanceId: INSTANCE_ID } });
    expect(document.querySelector('#bar-toggle')!.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('#top-bar')!.classList.contains('is-collapsed')).toBe(true);
    // Another instance is not affected.
    setMarkup();
    await vi.resetModules();
    await import('./html-viewer');
    host = hostState.hosts[hostState.hosts.length - 1]!;
    host.ontoolinput?.({ arguments: { workspace: WORKSPACE, threadId: THREAD_ID, instanceId: 'another-viewer-window' } });
    expect(document.querySelector('#bar-toggle')!.getAttribute('aria-expanded')).toBe('true');
    // Expanding again clears the stored choice.
    host.ontoolinput?.({ arguments: { workspace: WORKSPACE, threadId: THREAD_ID, instanceId: INSTANCE_ID } });
    document.querySelector<HTMLButtonElement>('#bar-toggle')!.click();
    expect(window.localStorage.getItem(`crewx.html-viewer.bar-collapsed:${INSTANCE_ID}`)).toBeNull();
  });

  it('opens from the CTA and closes with toolbar, panel button, backdrop or panel Escape', () => {
    const toggle = document.querySelector<HTMLButtonElement>('#list-toggle')!;
    const panel = document.querySelector<HTMLElement>('#viewer-side')!;
    const input = document.querySelector<HTMLInputElement>('#document-search')!;
    for (const width of [1280, 560, 320]) {
      setViewport(width, width);
      for (const close of ['#list-toggle', '#panel-close', '#panel-backdrop', 'Escape']) {
        document.querySelector<HTMLButtonElement>('#browse-documents')!.click();
        expect(panel.hidden).toBe(false);
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect(document.activeElement).toBe(input);
        if (close === 'Escape') panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        else document.querySelector<HTMLElement>(close)!.click();
        expect(panel.hidden).toBe(true);
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        expect(document.activeElement).toBe(toggle);
      }
    }
    expect(hostState.calls).toHaveLength(0);
    expect(panel.getAttribute('role')).toBe('region');
    expect(panel.hasAttribute('aria-modal')).toBe(false);
  });

  it('shows the existing rejection message when the Host reports an invalid or missing document', async () => {
    emitProjection(host, makeResult());
    await settleUi();
    document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
    hostState.actionResponse = {
      content: [{ type: 'text', text: 'Document not found' }],
      isError: true,
    };

    document.querySelector<HTMLButtonElement>('.document-button')!.click();
    await settleUi();

    expect(hostState.calls.find((call) => isStateCall(call))).toEqual({
      name: ACTION_TOOL,
      arguments: { actionId: 'select', input: { documentId: 'doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', documentName: '아키텍처.HTML' } },
    });
    expect(hostState.calls.some((call) => isOpenCall(call))).toBe(false);
    expect(document.querySelector<HTMLElement>('#error')?.textContent)
      .toBe('The document selection was rejected.');
    expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(false);
    expect(document.querySelector<HTMLElement>('#error')!.hidden).toBe(false);
  });

  it('shows the existing unavailable message when the selected document is missing or the Host returns an invalid URL', async () => {
    emitProjection(host, makeResult());
    await settleUi();
    document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
    hostState.actionResponse = makeResult('doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 8);
    hostState.openResponse = {
      structuredContent: { documentUrl: 'file:///missing.html' },
      isError: true,
    };

    document.querySelectorAll<HTMLButtonElement>('.document-button')[1]!.click();
    await settleUi();

    expect(hostState.calls.find((call) => isOpenCall(call))).toEqual({
      name: ACTION_TOOL,
      arguments: { actionId: 'readDocument', input: { documentId: 'doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', offset: 0, version: '' } }, _meta: CONTENT_META,
    });
    expect(document.querySelector<HTMLElement>('#error-message')?.textContent)
      .toBe('The document could not be opened.');
    expect(frameDocument()).toBeNull();
    expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(false);
  });

  it('renders Host connection errors in the existing alert area', async () => {
    emitProjection(host, makeResult());
    await settleUi();
    host.onerror?.(new Error('fixture Host failure'));
    await settleUi();
    expect(document.querySelector<HTMLElement>('#error-message')?.textContent)
      .toBe('The document could not be opened.');
  });

  function search(value: string, event = 'input'): HTMLInputElement {
    const input = document.querySelector<HTMLInputElement>('#document-search')!;
    if (document.querySelector<HTMLElement>('#viewer-side')!.hidden) document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
    input.value = value;
    input.dispatchEvent(new Event(event, { bubbles: true }));
    return input;
  }

  async function loadSearchDocuments(documents: unknown[] = [
    { id: 'doc_2c1743a391305fbf367df8e4f069f9f9', title: 'Workspace architecture', group: 'architecture', fileName: 'index.html', relativeDirectory: 'docs/alpha' },
    { id: 'doc_987bcab01b929eb2c07877b224215c92', title: '한글 상세 화면', group: 'wireframe', fileName: 'index.html', relativeDirectory: 'docs/beta' },
    { id: 'doc_dc127f5d2483352fd20eaddb38feb6d2', title: 'Thread detail', group: 'wireframe', fileName: 'DEMO001.html' },
    { id: 'doc_228c70bfc5589c58c044e03fff0e17eb', title: 'Legacy document', group: 'wireframe', fileName: 42, relativeDirectory: {} },
  ]): Promise<void> {
    hostState.listResponse = { structuredContent: { documents } };
    emitProjection(host, makeResult());
    await settleUi();
  }

  it.each([
    [' demo001.HTML ', ['DEMO001.html']],
    ['DETAIL', ['DEMO001.html']],
    ['index architecture', ['index.html']],
    ['한글', ['index.html']],
    ['docs/beta', []],
    ['alpha', []],
    ['   ', ['index.html', 'index.html', 'DEMO001.html', undefined]],
  ])('searches filename/title with AND and normalization: %s', async (query, names) => {
    await loadSearchDocuments();
    search(query);
    const buttons = Array.from(document.querySelectorAll('.document-button'));
    expect(buttons.map((button) => button.querySelector('.document-filename')?.textContent)).toEqual(names);
    if (query.trim()) expect(document.querySelector('#count')?.textContent).toBe(`${names.length} / 4 documents`);
    else expect(document.querySelector('#count')?.textContent).toBe('4');
    expect(document.querySelector('#count')?.getAttribute('aria-live')).toBe('polite');
  });

  it('renders full accessible names, duplicate folders from the entire list, and legacy titles', async () => {
    await loadSearchDocuments();
    search('architecture');
    const button = document.querySelector('.document-button')!;
    expect(button.querySelector('.document-directory')?.textContent).toBe('docs/alpha');
    expect(button.getAttribute('aria-label')).toBe('index.html — Workspace architecture — docs/alpha');
    expect(button.getAttribute('title')).toBe(button.getAttribute('aria-label'));
    expect(button.querySelector('.document-title mark')?.textContent).toBe('architecture');
    search('legacy');
    expect(document.querySelectorAll('.document-button')).toHaveLength(1);
    expect(document.querySelector('.document-filename')).toBeNull();
    expect(document.querySelector('.document-title')?.textContent).toBe('Legacy document');
  });

  it('finder keyboard: combobox roles, first row active, arrows stop at ends, hover moves, Enter opens, no-result Enter does nothing', async () => {
    await loadSearchDocuments();
    const toggle = document.querySelector<HTMLButtonElement>('#list-toggle')!;
    toggle.click();
    const input = document.querySelector<HTMLInputElement>('#document-search')!;
    const list = document.querySelector<HTMLElement>('#document-list')!;
    const rows = (): HTMLButtonElement[] => Array.from(document.querySelectorAll<HTMLButtonElement>('.document-button'));
    expect(input.getAttribute('role')).toBe('combobox');
    expect(input.getAttribute('aria-controls')).toBe('document-list');
    expect(list.getAttribute('role')).toBe('listbox');
    expect(rows()[0].getAttribute('role')).toBe('option');
    expect(rows()[0].getAttribute('aria-selected')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(rows()[0].id);

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(rows()[1].getAttribute('aria-selected')).toBe('true');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    expect(rows()[0].getAttribute('aria-selected')).toBe('true');
    rows()[2].dispatchEvent(new MouseEvent('pointermove', { bubbles: true }));
    expect(rows()[2].getAttribute('aria-selected')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(rows()[2].id);

    // Enter with no results does not select anything.
    const selectsBefore = hostState.calls.filter(call => call.arguments.actionId === 'select').length;
    search('zzzz-no-match');
    expect(rows()).toHaveLength(0);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settleUi();
    expect(hostState.calls.filter(call => call.arguments.actionId === 'select')).toHaveLength(selectsBefore);
    expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(false);

    // Esc clears a non-empty query; a second Esc on the empty query closes the finder.
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(input.value).toBe('');
    expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(false);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(true);

    // Enter on the first active row selects it and closes the finder after the open commits.
    toggle.click();
    hostState.actionResponse = makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', 3);
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } };
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settleUi();
    expect(hostState.calls.some(call => call.arguments.actionId === 'select')).toBe(true);
  });

  it('distinguishes no documents from no search results and localizes the controls', async () => {
    await loadSearchDocuments([]);
    expect(document.querySelector<HTMLElement>('#list-status')?.hidden).toBe(false);
    expect(document.querySelector('#list-status-title')?.textContent).toBe('No documents');
    search('missing');
    expect(document.querySelector('#list-status-title')?.textContent).toBe('No documents');
    expect(document.querySelector<HTMLElement>('#no-results-clear')?.hidden).toBe(true);
    await loadSearchDocuments();
    host.onhostcontextchanged?.({ locale: 'ko' });
    expect(document.querySelector('#list-status-title')?.textContent).toBe('검색 결과가 없어');
    expect(document.querySelector('#list-status-help')?.textContent).toBe('다른 파일명이나 제목으로 찾아봐.');
    expect(document.querySelector('#count')?.textContent).toBe('0 / 4개');
    expect(document.querySelector('#document-search')?.getAttribute('placeholder')).toBe('파일명 또는 제목 검색');
    expect(document.querySelector('#search-clear')?.getAttribute('aria-label')).toBe('검색어 지우기');
    expect(document.querySelector('#document-search')?.getAttribute('aria-controls')).toBe('document-list');
  });

  it('clears with both buttons and Escape, preserves focus, and handles native search clear', async () => {
    await loadSearchDocuments();
    for (const selector of ['#search-clear', '#no-results-clear']) {
      const input = search('missing');
      document.querySelector<HTMLButtonElement>(selector)!.click();
      expect(input.value).toBe('');
      expect(document.activeElement).toBe(input);
      expect(document.querySelectorAll('.document-button')).toHaveLength(4);
    }
    const input = search('missing');
    input.focus();
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    input.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(input.value).toBe('');
    expect(document.activeElement).toBe(input);
    search('detail');
    document.querySelector('#viewer-panel')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(input.value).toBe('detail');
    search('', 'search');
    expect(document.querySelectorAll('.document-button')).toHaveLength(4);
  });

  it('keeps the open document and both scroll axes through search/collapse, without Host calls', async () => {
    await loadSearchDocuments();
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } };
    host.ontoolresult?.(makeResult('doc_2c1743a391305fbf367df8e4f069f9f9', 8));
    await settleUi();
    document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
    const frame = document.querySelector<HTMLIFrameElement>('#viewer-frame')!;
    const list = document.querySelector<HTMLElement>('#document-list')!;
    const calls = hostState.calls.length;
    const src = shownDocument(frame);
    list.scrollTop = 32;
    list.scrollLeft = 67;
    search('missing');
    expect(list.scrollTop).toBe(32);
    expect(list.scrollLeft).toBe(67);
    expect(frame.hidden).toBe(false);
    expect(shownDocument(frame)).toBe(src);
    expect(document.querySelector('#selected-title')?.textContent).toBe('index.html');
    const toggle = document.querySelector<HTMLButtonElement>('#list-toggle')!;
    toggle.click();
    // Browsers may reset offsets while display:none; expanding restores the saved values.
    list.scrollTop = 0;
    list.scrollLeft = 0;
    toggle.click();
    expect(list.scrollTop).toBe(32);
    expect(list.scrollLeft).toBe(67);
    expect(document.querySelector<HTMLInputElement>('#document-search')?.value).toBe('missing');
    expect(document.querySelector('#count')?.textContent).toBe('0 / 4 documents');
    document.querySelector<HTMLButtonElement>('#search-clear')!.click();
    expect(document.querySelector('[aria-current="true"]')?.getAttribute('aria-label')).toContain('Workspace architecture');
    expect(shownDocument(frame)).toBe(src);
    expect(hostState.calls).toHaveLength(calls);
    hostState.actionResponse = makeResult(null, 9);
    search('detail');
    document.querySelector<HTMLButtonElement>('#clear')!.click();
    await settleUi();
    expect(document.querySelector<HTMLInputElement>('#document-search')?.value).toBe('detail');
    expect(frame.hasAttribute('srcdoc')).toBe(false);
    expect(hostState.calls.slice(calls)).toEqual([{ name: ACTION_TOOL, arguments: { actionId: 'clear', input: { documentId: null, documentName: null } } }]);
  });

  it('treats tags and long metadata as text and highlights without losing the original glyphs', async () => {
    const filename = '<img src=x onerror=alert(1)>.html';
    const title = '한글 İ <script>alert(1)</script>' + '긴 제목'.repeat(100);
    await loadSearchDocuments([
      { id: 'doc_9dd4e461268c8034f5c8564e155c67a6', title, group: 'architecture', fileName: filename, relativeDirectory: '<b>folder</b>' },
      { id: 'doc_415290769594460e2e485922904f345d', title: 'Other', group: 'wireframe', fileName: filename, relativeDirectory: 'other' },
    ]);
    search('한글 i');
    expect(document.querySelector('.document-title')?.textContent).toBe(title);
    expect(Array.from(document.querySelectorAll('.document-title mark')).map((node) => node.textContent)).toEqual(['한글', 'İ', 'i', 'i']);
    expect(document.querySelector('.document-filename')?.textContent).toBe(filename);
    expect(document.querySelector('.document-directory')?.textContent).toBe('<b>folder</b>');
    expect(document.querySelector('#document-list img, #document-list script, #document-list b')).toBeNull();
    search('<img');
    expect(document.querySelector('.document-filename mark')?.textContent).toBe('<img');
    expect(hostState.calls.filter((call) => isStateCall(call))).toHaveLength(0);
  });

  it('keeps connection/list errors visible outside the hidden panel and distinguishes an empty workspace', async () => {
    hostState.listResponse = { isError: true };
    emitProjection(host, makeResult());
    await settleUi();
    const error = document.querySelector<HTMLElement>('#error')!;
    expect(error.hidden).toBe(false);
    expect(error.textContent).toBe('The document list could not be loaded.');
    expect(error.closest('#viewer-side')).toBeNull();
    expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(true);
    expect(document.querySelector<HTMLElement>('#browse-documents')!.hidden).toBe(false);
    await loadSearchDocuments([]);
    expect(document.querySelector('#empty-title')!.textContent).toBe('No documents');
    expect(document.querySelector<HTMLElement>('#error')!.hidden).toBe(true);
  });

  it('search Escape only clears and keeps the panel open; a later panel Escape closes it', async () => {
    await loadSearchDocuments();
    const input = search('missing');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(input.value).toBe('');
    expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(false);
    expect(document.activeElement).toBe(input);
    document.querySelector('#panel-close')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(true);
    expect(document.activeElement).toBe(document.querySelector('#list-toggle'));
  });

  it('preserves a user-opened panel when an agent changes selection and shows loading separately', async () => {
    await loadSearchDocuments();
    document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } };
    host.ontoolresult?.(makeResult('doc_2c1743a391305fbf367df8e4f069f9f9', 8));
    expect(document.querySelector('#empty-title')!.textContent).toBe('Loading…');
    expect(document.querySelector<HTMLElement>('#browse-documents')!.hidden).toBe(true);
    await settleUi();
    expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(false);
    expect(document.querySelector<HTMLIFrameElement>('#viewer-frame')!.hidden).toBe(false);
    expect(document.querySelector<HTMLIFrameElement>('#viewer-frame')!.getAttribute('sandbox')).toBe('allow-scripts');
  });

  it.each([
    { isError: true, structuredContent: { documentUrl: `${FIXTURE_BASE_URL}wireframe.html` } },
    { structuredContent: { documentUrl: 'file:///missing.html' } },
  ])('does not show A under B after a failed document transition: %j', async (failure) => {
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } };
    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    const frame = document.querySelector<HTMLIFrameElement>('#viewer-frame')!;
    expect(frame.hidden).toBe(false);
    document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
    hostState.actionResponse = makeResult('doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 8);
    hostState.openResponse = failure;
    document.querySelectorAll<HTMLButtonElement>('.document-button')[1]!.click();
    await settleUi();
    // A refused open keeps the document on screen, under its own name. The selection it failed to show never takes the frame or the title.
    expect(document.querySelector('#selected-title')!.textContent).toBe('아키텍처.HTML');
    expect(document.title).toBe('아키텍처.HTML');
    expect(liveFrame()).toBe(frame);
    expect(frame.hidden).toBe(false);
    expect(frame.hasAttribute('srcdoc')).toBe(true);
    expect(shownDocument(frame)).toBe('architecture.html');
    expect(document.querySelector<HTMLElement>('#error')!.hidden).toBe(false);
    expect(document.querySelector('#error-message')!.textContent).toBe('isError' in failure && failure.isError ? 'The document could not be refreshed. Your previous view is still here.' : 'This document is no longer in the approved list. Choose another document.');
    expect(document.querySelector<HTMLElement>('#empty')!.hidden).toBe(true);
    expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(false);
    search('wireframe');
    expect(frame.hidden).toBe(false);
  });

  it.each([false, true])('ignores a late open after external clear, including stale failure (%s)', async (isError) => {
    const pending = deferredOpen();
    hostState.openResponse = pending.promise;
    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    search('wireframe');
    host.ontoolresult?.(makeResult(null, 8, 'Current clear notice'));
    const before = document.querySelector('main')!.innerHTML;
    pending.resolve({ isError, structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } });
    await settleUi();
    expect(document.querySelector('main')!.innerHTML).toBe(before);
    expect(document.querySelector<HTMLIFrameElement>('#viewer-frame')!.hidden).toBe(true);
    expect(document.querySelector<HTMLIFrameElement>('#viewer-frame')!.hasAttribute('srcdoc')).toBe(false);
    expect(document.querySelector<HTMLElement>('#browse-documents')!.hidden).toBe(false);
  });

  it.each([false, true])('only displays B when pending A completes after B (%s)', async (isError) => {
    const pendingA = deferredOpen();
    hostState.openResponse = pendingA.promise;
    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    const pendingB = deferredOpen();
    hostState.openResponse = pendingB.promise;
    host.ontoolresult?.(makeResult('doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 8));
    search('wireframe');
    pendingB.resolve({ structuredContent: { documentUrl: `${FIXTURE_BASE_URL}wireframe.html` } });
    await settleUi();
    pendingA.resolve({ isError, structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } });
    // The App runs one action at a time, so B is read once A has settled. A is stale and shows nothing; B is what shows.
    await settleUi();
    const frame = document.querySelector<HTMLIFrameElement>('#viewer-frame')!;
    expect(frame.hidden).toBe(false);
    expect(shownDocument(frame)).toBe('wireframe.html');
    expect(frame.title).toBe('Thread detail wireframe fixture');
    expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(false);
  });

  it('ignores a pending user open after teardown without closing the panel', async () => {
    emitProjection(host, makeResult());
    await settleUi();
    search('architecture');
    hostState.actionResponse = makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', 8);
    const pending = deferredOpen();
    hostState.openResponse = pending.promise;
    document.querySelector<HTMLButtonElement>('.document-button')!.click();
    await settleUi();
    await host.onteardown?.();
    const before = document.querySelector('main')!.innerHTML;
    pending.resolve({ structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } });
    await settleUi();
    expect(document.querySelector('main')!.innerHTML).toBe(before);
    expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(false);
  });

  it('keeps the new loading state when an old response has the same document id after clear and reselect', async () => {
    const oldOpen = deferredOpen();
    hostState.openResponse = oldOpen.promise;
    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    host.ontoolresult?.(makeResult(null, 8));
    const newOpen = deferredOpen();
    hostState.openResponse = newOpen.promise;
    host.ontoolresult?.(makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', 9));
    search('architecture');
    const before = document.querySelector('main')!.innerHTML;
    oldOpen.resolve({ structuredContent: { documentUrl: `${FIXTURE_BASE_URL}old-architecture.html` } });
    await settleUi();
    expect(document.querySelector('main')!.innerHTML).toBe(before);
    expect(document.querySelector('#empty-title')!.textContent).toBe('Loading…');
    expect(document.querySelector<HTMLIFrameElement>('#viewer-frame')!.hidden).toBe(true);
    newOpen.resolve({ structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } });
    await settleUi();
    expect(document.querySelector<HTMLIFrameElement>('#viewer-frame')!.hidden).toBe(false);
    expect(frameDocument()).toBe('architecture.html');
    expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(false);
  });

  async function openArchitecture(): Promise<HTMLIFrameElement> {
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } };
    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    return document.querySelector<HTMLIFrameElement>('#viewer-frame')!;
  }

  it.each([
    ['CONTENT_BUSY in _meta', { isError: true, _meta: { errorCode: 'CONTENT_BUSY' } }],
    ['ACTION_PENDING in text', { isError: true, content: [{ type: 'text', text: 'ACTION_PENDING' }] }],
    ['ACTION_IN_FLIGHT in _meta', { isError: true, _meta: { errorCode: 'ACTION_IN_FLIGHT' } }],
  ] as Array<[string, ViewerResult]>)('retries a document read after transient result (%s)', async (_label, refusal) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    let reads = 0;
    const requests: ToolRequest[] = [];
    hostState.readHandler = async request => {
      requests.push(request);
      reads += 1;
      if (reads === 1) return refusal;
      return contentAnswer('<!doctype html><html><head><title>recovered</title></head><body><p>ready</p></body></html>',
        request.arguments.input as { offset: number; version: string });
    };

    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    expect(document.querySelector('#empty-title')!.textContent).toBe('Loading…');
    await vi.advanceTimersByTimeAsync(2_000);
    await settleUi();

    expect(reads).toBe(2);
    expect((requests[1]!.arguments.input as Record<string, unknown>)).toEqual(requests[0]!.arguments.input);
    expect(frameDocument()).not.toBeNull();
    expect(liveFrame().getAttribute('srcdoc')).toContain('<p>ready</p>');
    expect(document.querySelector<HTMLElement>('#error')!.hidden).toBe(true);
  });

  it('retries a busy stylesheet read and inlines it before opening the document', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    let assetReads = 0;
    hostState.readHandler = async request => {
      const input = request.arguments.input as { offset: number; version: string; items?: BatchItemInput[] };
      if (request.arguments.actionId === 'readDocument') {
        return contentAnswer('<!doctype html><html><head><link rel="stylesheet" href="theme.css"></head><body><p>styled</p></body></html>', input);
      }
      assetReads += 1;
      if (assetReads === 1) return { isError: true, _meta: { errorCode: 'CONTENT_BUSY' } };
      expect(input.items?.map(item => item.reference)).toEqual(['theme.css']);
      return assetBatchAnswer(input.version, [{ reference: 'theme.css', version: assetVersion(19), bytes: 'body{color:rgb(1,2,3)}' }]);
    };

    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    await vi.advanceTimersByTimeAsync(2_000);
    await settleUi();

    expect(assetReads).toBe(2);
    expect(liveFrame().getAttribute('srcdoc')).toContain('<style>body{color:rgb(1,2,3)}</style>');
    expect(liveFrame().getAttribute('srcdoc')).not.toContain('theme.css');
    expect(document.querySelector('#error-message')!.textContent).not.toContain('linked files could not be read');
  });

  it('opens 16 linked assets in one batch call, with no extra list read and one call in flight', async () => {
    const references = Array.from({ length: 16 }, (_, index) => `theme-${index}.css`);
    const html = `<!doctype html><html><head>${references.map(reference => `<link rel="stylesheet" href="${reference}">`).join('')}</head><body><p>batch ready</p></body></html>`;
    let inFlight = 0;
    let maximumInFlight = 0;
    const batchInputs: Array<{ version: string; items: BatchItemInput[] }> = [];
    hostState.readHandler = async request => {
      inFlight += 1;
      maximumInFlight = Math.max(maximumInFlight, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      if (request.arguments.actionId === 'readDocument') {
        return contentAnswer(html, request.arguments.input as { offset: number; version: string });
      }
      if (request.arguments.actionId !== 'readAssets') return { isError: true, content: [{ type: 'text', text: 'ASSET_NOT_FOUND' }] };
      const input = request.arguments.input as { version: string; items: BatchItemInput[] };
      batchInputs.push(input);
      return assetBatchAnswer(input.version, input.items.map((item, index) => ({
        reference: item.reference, version: assetVersion(index + 10), bytes: `body{--batch-${index}:${index}}`,
      })));
    };

    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();

    expect(batchInputs).toHaveLength(1);
    expect(batchInputs[0]!.items.map(item => item.reference)).toEqual(references);
    expect(hostState.calls.filter(call => ['readDocument', 'readAssets'].includes(call.arguments.actionId as string))).toHaveLength(2);
    expect(hostState.calls.filter(call => isOriginalList(call))).toHaveLength(1);
    expect(maximumInFlight).toBe(1);
    references.forEach((_reference, index) => expect((liveFrame().getAttribute('srcdoc') ?? '').includes(`--batch-${index}`)).toBe(true));
  });

  it('retries one transient readAssets call and keeps the batch input unchanged', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const requests: ToolRequest[] = [];
    hostState.readHandler = async request => {
      if (request.arguments.actionId === 'readDocument') {
        return contentAnswer('<!doctype html><html><head><link rel="stylesheet" href="theme.css"></head><body>retry batch</body></html>',
          request.arguments.input as { offset: number; version: string });
      }
      requests.push(request);
      if (requests.length === 1) return { isError: true, _meta: { errorCode: 'CONTENT_BUSY' } };
      const input = request.arguments.input as { version: string; items: BatchItemInput[] };
      return assetBatchAnswer(input.version, [{ reference: 'theme.css', version: assetVersion(20), bytes: 'body{color:rgb(1,2,3)}' }]);
    };

    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    await vi.advanceTimersByTimeAsync(2_000);
    await settleUi();

    expect(requests).toHaveLength(2);
    expect(requests[1]!.arguments.input).toEqual(requests[0]!.arguments.input);
    expect((liveFrame().getAttribute('srcdoc') ?? '').includes('<style>body{color:rgb(1,2,3)}</style>'), document.querySelector('#error-message')!.textContent).toBe(true);
    expect(document.querySelector<HTMLElement>('#error')!.hidden).toBe(true);
  });

  it('continues a large asset in a later readAssets call and commits only after the final chunk', async () => {
    const requests: BatchItemInput[][] = [];
    const version = assetVersion(22);
    const firstPart = 'a'.repeat(700 * 1024);
    const finalPart = 'b'.repeat(100 * 1024);
    hostState.readHandler = async request => {
      const input = request.arguments.input as { version: string; offset: number; items?: BatchItemInput[] };
      if (request.arguments.actionId === 'readDocument') {
        return contentAnswer('<!doctype html><html><head><link rel="stylesheet" href="large.css"></head><body>large</body></html>', input);
      }
      const item = input.items![0]!;
      requests.push(input.items!);
      if (requests.length === 1) {
        return assetBatchAnswer(input.version, [{
          reference: item.reference, version, size: firstPart.length + finalPart.length, offset: item.offset,
          done: false, bytes: firstPart,
        }]);
      }
      expect(item).toEqual({ reference: 'large.css', offset: firstPart.length, version });
      return assetBatchAnswer(input.version, [{
        reference: item.reference, version, size: firstPart.length + finalPart.length, offset: item.offset,
        done: true, bytes: finalPart,
      }]);
    };

    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();

    expect(requests).toHaveLength(2);
    expect(hostState.calls.filter(call => ['readDocument', 'readAssets'].includes(call.arguments.actionId as string))).toHaveLength(3);
    expect(frameDocument()).not.toBeNull();
    expect((liveFrame().getAttribute('srcdoc') ?? '').includes(`a${'a'.repeat(50)}${'b'.repeat(50)}`)).toBe(true);
  });

  it('excludes a permanent per-item failure and keeps the existing unavailable notice', async () => {
    hostState.readHandler = async request => {
      if (request.arguments.actionId === 'readDocument') {
        return contentAnswer('<!doctype html><html><head><link rel="stylesheet" href="missing.css"><link rel="stylesheet" href="ok.css"></head><body>partial</body></html>',
          request.arguments.input as { offset: number; version: string });
      }
      const input = request.arguments.input as { version: string };
      return assetBatchAnswer(input.version, [
        { reference: 'missing.css', status: 'error', errorCode: 'ASSET_NOT_FOUND' },
        { reference: 'ok.css', version: assetVersion(21), bytes: 'body{color:green}' },
      ]);
    };

    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();

    expect((liveFrame().getAttribute('srcdoc') ?? '').includes('missing.css')).toBe(false);
    expect((liveFrame().getAttribute('srcdoc') ?? '').includes('<style>body{color:green}</style>'), document.querySelector('#error-message')!.textContent).toBe(true);
    expect(document.querySelector('#error-message')!.textContent).toBe('1 linked file(s) could not be read, so the view may differ from the file.');
  });

  it('revalidates cached assets on a later open and uses new CSS after the file version changes', async () => {
    const documentId = fixtureDocuments[0]!.id;
    const otherId = fixtureDocuments[1]!.id;
    const assetInputs: Array<{ documentId: string; items: BatchItemInput[] }> = [];
    let css = 'body{color:blue}';
    let cssVersion = assetVersion(30);
    hostState.readHandler = async request => {
      const input = request.arguments.input as { documentId: string; offset: number; version: string; items?: BatchItemInput[] };
      if (request.arguments.actionId === 'readDocument') {
        const html = input.documentId === documentId
          ? '<!doctype html><html><head><link rel="stylesheet" href="theme.css"></head><body>cached</body></html>'
          : '<!doctype html><html><body>other document</body></html>';
        return contentAnswer(html, input);
      }
      assetInputs.push({ documentId: input.documentId, items: input.items! });
      const assetRequest = input.items![0]!;
      if (assetRequest.knownVersion === cssVersion) {
        return assetBatchAnswer(input.version, [{
          reference: assetRequest.reference, status: 'unchanged', version: cssVersion, size: Buffer.byteLength(css),
        }]);
      }
      return assetBatchAnswer(input.version, [{ reference: assetRequest.reference, version: cssVersion, bytes: css }]);
    };

    emitProjection(host, makeResult(documentId));
    await settleUi();
    expect((liveFrame().getAttribute('srcdoc') ?? '').includes('<style>body{color:blue}</style>'), document.querySelector('#error-message')!.textContent).toBe(true);

    emitProjection(host, makeResult(otherId, 8));
    await settleUi();
    emitProjection(host, makeResult(documentId, 9));
    await settleUi();
    expect(assetInputs[1]!.items[0]!.knownVersion).toBe(assetVersion(30));
    expect((liveFrame().getAttribute('srcdoc') ?? '').includes('<style>body{color:blue}</style>'), document.querySelector('#error-message')!.textContent).toBe(true);

    emitProjection(host, makeResult(otherId, 10));
    await settleUi();
    css = 'body{color:red}';
    cssVersion = assetVersion(31);
    emitProjection(host, makeResult(documentId, 11));
    await settleUi();
    expect(assetInputs[2]!.items[0]!.knownVersion).toBe(assetVersion(30));
    expect((liveFrame().getAttribute('srcdoc') ?? '').includes('<style>body{color:red}</style>'), document.querySelector('#error-message')!.textContent).toBe(true);
    expect((liveFrame().getAttribute('srcdoc') ?? '').includes('<style>body{color:blue}</style>')).toBe(false);
  });

  it('clears the asset cache when the forced refresh button is used', async () => {
    const requests: Array<{ items: BatchItemInput[] }> = [];
    hostState.readHandler = async request => {
      if (request.arguments.actionId === 'readDocument') {
        return contentAnswer('<!doctype html><html><head><link rel="stylesheet" href="theme.css"></head><body>refresh</body></html>',
          request.arguments.input as { offset: number; version: string });
      }
      const input = request.arguments.input as { version: string; items: BatchItemInput[] };
      requests.push({ items: input.items });
      return assetBatchAnswer(input.version, [{ reference: 'theme.css', version: assetVersion(40), bytes: 'body{color:purple}' }]);
    };

    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    document.querySelector<HTMLButtonElement>('#refresh')!.click();
    await settleUi();

    expect(requests).toHaveLength(2);
    expect(requests[0]!.items[0]!.knownVersion).toBeUndefined();
    expect(requests[1]!.items[0]!.knownVersion).toBeUndefined();
    expect((liveFrame().getAttribute('srcdoc') ?? '').includes('<style>body{color:purple}</style>'), document.querySelector('#error-message')!.textContent).toBe(true);
  });

  it('retries listDocuments after a transient _meta error code', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    let lists = 0;
    hostState.listHandler = async () => {
      lists += 1;
      if (lists === 1) return { isError: true, _meta: { errorCode: 'CONTENT_BUSY' } };
      return { structuredContent: { documents: fixtureDocuments } };
    };

    emitProjection(host, makeResult());
    await settleUi();
    expect(lists).toBe(1);
    expect(document.querySelector<HTMLElement>('#error')!.hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(2_000);
    await settleUi();

    expect(lists).toBe(2);
    expect(document.querySelectorAll('.document-button')).toHaveLength(2);
    expect(document.querySelector<HTMLElement>('#error')!.hidden).toBe(true);
  });

  it('fails after the transient read budget, then retries successfully after Host recovery', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    let reads = 0;
    hostState.readHandler = async request => {
      reads += 1;
      return reads <= 100
        ? { isError: true, _meta: { errorCode: 'CONTENT_BUSY' } }
        : contentAnswer('<!doctype html><html><body><p>recovered after retry</p></body></html>', request.arguments.input as { offset: number; version: string });
    };

    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    expect(document.querySelector('#empty-title')!.textContent).toBe('Loading…');
    expect(document.querySelector<HTMLButtonElement>('#refresh')!.disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(20_000);
    await settleUi();

    expect(reads).toBeGreaterThan(1);
    expect(document.querySelector('#error-message')!.textContent).toBe('The document could not be opened.');
    expect(document.querySelector<HTMLButtonElement>('#retry-open')!.hidden).toBe(false);
    expect(document.querySelector<HTMLButtonElement>('#refresh')!.disabled).toBe(false);

    hostState.readHandler = async request => contentAnswer('<!doctype html><html><body><p>recovered after retry</p></body></html>',
      request.arguments.input as { offset: number; version: string });
    document.querySelector<HTMLButtonElement>('#retry-open')!.click();
    await settleUi();
    expect(liveFrame().getAttribute('srcdoc')).toContain('recovered after retry');
    expect(document.querySelector<HTMLElement>('#error')!.hidden).toBe(true);
  });

  it('fails the whole open when an asset stays busy, then retries with the stylesheet after Host recovery', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    let assetReads = 0;
    hostState.readHandler = async request => {
      const input = request.arguments.input as { offset: number; version: string; items?: BatchItemInput[] };
      if (request.arguments.actionId === 'readDocument') {
        return contentAnswer('<!doctype html><html><head><link rel="stylesheet" href="theme.css"></head><body>busy asset</body></html>', input);
      }
      assetReads += 1;
      return { isError: true, _meta: { errorCode: 'ACTION_IN_FLIGHT' } };
    };

    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    expect(frameDocument()).toBeNull();
    await vi.advanceTimersByTimeAsync(20_000);
    await settleUi();

    expect(assetReads).toBeGreaterThan(1);
    expect(frameDocument()).toBeNull();
    expect(document.querySelector('#error-message')!.textContent).toBe('The document could not be opened.');
    expect(document.querySelector<HTMLButtonElement>('#retry-open')!.hidden).toBe(false);

    hostState.readHandler = async request => {
      const input = request.arguments.input as { offset: number; version: string; items?: BatchItemInput[] };
      return request.arguments.actionId === 'readDocument'
        ? contentAnswer('<!doctype html><html><head><link rel="stylesheet" href="theme.css"></head><body>busy asset</body></html>', input)
        : assetBatchAnswer(input.version, [{ reference: input.items![0]!.reference, version: assetVersion(18), bytes: 'body{color:green}' }]);
    };
    document.querySelector<HTMLButtonElement>('#retry-open')!.click();
    await settleUi();
    expect(liveFrame().getAttribute('srcdoc')).toContain('<style>body{color:green}</style>');
    expect(document.querySelector<HTMLElement>('#error')!.hidden).toBe(true);
  });

  it('fails the whole open when readAssets stays busy, then the existing Retry loads the complete view', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    let assetReads = 0;
    const html = '<!doctype html><html><head><link rel="stylesheet" href="theme.css"></head><body>busy batch</body></html>';
    hostState.readHandler = async request => {
      const input = request.arguments.input as { offset: number; version: string };
      if (request.arguments.actionId === 'readDocument') return contentAnswer(html, input);
      assetReads += 1;
      return { isError: true, _meta: { errorCode: 'ACTION_IN_FLIGHT' } };
    };

    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    expect(frameDocument()).toBeNull();
    await vi.advanceTimersByTimeAsync(20_000);
    await settleUi();

    expect(assetReads).toBeGreaterThan(1);
    expect(frameDocument()).toBeNull();
    expect(document.querySelector('#error-message')!.textContent).toBe('The document could not be opened.');
    expect(document.querySelector<HTMLButtonElement>('#retry-open')!.hidden).toBe(false);

    hostState.readHandler = async request => request.arguments.actionId === 'readDocument'
      ? contentAnswer(html, request.arguments.input as { offset: number; version: string })
      : assetBatchAnswer((request.arguments.input as { version: string }).version, [{
        reference: 'theme.css', version: assetVersion(23), bytes: 'body{color:green}',
      }]);
    document.querySelector<HTMLButtonElement>('#retry-open')!.click();
    await settleUi();

    expect((liveFrame().getAttribute('srcdoc') ?? '').includes('<style>body{color:green}</style>')).toBe(true);
    expect(document.querySelector<HTMLElement>('#error')!.hidden).toBe(true);
  });

  it.each(['never', 'timeout'] as const)('ends a %s read with a working Retry instead of staying loading', async outcome => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    let reads = 0;
    hostState.readHandler = async () => {
      reads += 1;
      if (outcome === 'never') return new Promise<ViewerResult>(() => undefined);
      throw Object.assign(new Error('Timed out'), { code: -32001 });
    };

    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    await vi.advanceTimersByTimeAsync(20_000);
    await settleUi();

    expect(document.querySelector('#error-message')!.textContent).toBe('The document could not be opened.');
    expect(document.querySelector<HTMLButtonElement>('#retry-open')!.hidden).toBe(false);
    expect(document.querySelector<HTMLButtonElement>('#refresh')!.disabled).toBe(false);
    expect(document.querySelector('#empty-title')!.textContent).not.toBe('Loading…');

    hostState.readHandler = async request => contentAnswer('<!doctype html><html><body><p>retry opened</p></body></html>',
      request.arguments.input as { offset: number; version: string });
    document.querySelector<HTMLButtonElement>('#retry-open')!.click();
    await settleUi();
    expect(liveFrame().getAttribute('srcdoc')).toContain('retry opened');
    expect(reads).toBeGreaterThan(0);
  });

  it('keeps permanent document and asset failures on their existing paths', async () => {
    hostState.readHandler = async request => {
      if (request.arguments.actionId === 'readDocument') return { isError: true, content: [{ type: 'text', text: 'DOCUMENT_NOT_FOUND' }] };
      return { isError: true, content: [{ type: 'text', text: 'ASSET_NOT_FOUND' }] };
    };
    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    expect(document.querySelector('#error-message')!.textContent).toBe('This document can no longer be found. Its work folder may have been cleaned up, or the file deleted.');
    expect(document.querySelector<HTMLButtonElement>('#retry-open')!.hidden).toBe(false);

    hostState.readHandler = async request => {
      if (request.arguments.actionId === 'readDocument') {
        return contentAnswer('<!doctype html><html><head><link rel="stylesheet" href="missing.css"></head><body><p>without stylesheet</p></body></html>', request.arguments.input as { offset: number; version: string });
      }
      const input = request.arguments.input as { version: string; items: BatchItemInput[] };
      return assetBatchAnswer(input.version, input.items.map(item => ({
        reference: item.reference, status: 'error', errorCode: 'ASSET_NOT_FOUND',
      })));
    };
    document.querySelector<HTMLButtonElement>('#retry-open')!.click();
    await settleUi();
    expect(liveFrame().getAttribute('srcdoc')).not.toContain('missing.css');
    expect(document.querySelector('#error-message')!.textContent).toBe('1 linked file(s) could not be read, so the view may differ from the file.');
  });

  it('keeps the fake Host at one simultaneous read call throughout a document open', async () => {
    let inFlight = 0;
    let maximum = 0;
    hostState.readHandler = async request => {
      inFlight += 1;
      maximum = Math.max(maximum, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      const input = request.arguments.input as { offset: number; version: string; items?: BatchItemInput[] };
      if (request.arguments.actionId === 'readDocument') {
        return contentAnswer('<!doctype html><html><head><link rel="stylesheet" href="one.css"><img src="two.png"></head><body>one</body></html>', input);
      }
      return assetBatchAnswer(input.version, input.items!.map(item => ({
        reference: item.reference, version: assetVersion(item.reference === 'one.css' ? 17 : 18),
        bytes: item.reference === 'one.css' ? 'body{color:blue}' : 'fixture-image',
      })));
    };

    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();

    expect(hostState.calls.filter(call => ['readDocument', 'readAssets'].includes(call.arguments.actionId as string)).length).toBe(2);
    expect(maximum).toBe(1);
  });

  it('does not let a list read interrupt the retry delay for an open document', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    let reads = 0;
    let lists = 0;
    hostState.readHandler = async request => {
      reads += 1;
      if (reads === 1) return { isError: true, _meta: { errorCode: 'CONTENT_BUSY' } };
      return contentAnswer('<!doctype html><html><body><p>read complete</p></body></html>', request.arguments.input as { offset: number; version: string });
    };
    hostState.listHandler = async () => {
      lists += 1;
      return { structuredContent: { documents: fixtureDocuments } };
    };

    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    const listsBeforeRefresh = lists;
    document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
    document.querySelector<HTMLButtonElement>('#list-refresh')!.click();
    await settleUi();
    expect(reads).toBe(1);
    expect(lists).toBe(listsBeforeRefresh);
    expect(document.querySelector('#empty-title')!.textContent).toBe('Loading…');

    await vi.advanceTimersByTimeAsync(2_000);
    await settleUi();
    expect(reads).toBe(2);
    expect(lists).toBe(listsBeforeRefresh + 1);
    expect(frameDocument()).not.toBeNull();
  });

  it('releases a Host view attempt when a bound document read fails', async () => {
    hostState.capabilities = { experimental: { 'crewx/htmlViewerBinding': { version: 1 } } };
    host.onhostcontextchanged?.({ locale: 'en' });
    hostState.readHandler = async () => ({ isError: true, content: [{ type: 'text', text: 'DOCUMENT_NOT_FOUND' }] });

    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();

    expect(hostState.bindingCalls).toEqual(['ui/crewx-html-view-begin', 'ui/crewx-html-view-release']);
    expect(document.querySelector<HTMLButtonElement>('#retry-open')!.hidden).toBe(false);
  });

  it('falls back to title for unsafe toolbar metadata without changing the stored name', async () => {
    hostState.listResponse = { structuredContent: { documents: [{ ...fixtureDocuments[0], fileName: 'folder/A.html' }] } };
    await openArchitecture();
    expect(document.querySelector('#selected-title')!.textContent).toBe(fixtureDocuments[0].title);
    expect(hostState.calls.filter((call) => isStateCall(call))).toHaveLength(0);
  });

  it('refreshes only the current open document, retaining the live iframe, search, selection and panel offsets', async () => {
    await openArchitecture();
    document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
    search('architecture');
    const list = document.querySelector<HTMLElement>('#document-list')!;
    list.scrollTop = 41;
    list.scrollLeft = 12;
    const before = hostState.calls.length;
    const pending = deferredOpen();
    hostState.openResponse = pending.promise;
    const refresh = document.querySelector<HTMLButtonElement>('#refresh')!;
    refresh.click();
    refresh.click();
    document.querySelector<HTMLButtonElement>('#clear')!.click();
    document.querySelector<HTMLButtonElement>('.document-button')!.click();
    await settleUi();
    expect(liveFrame().hidden).toBe(false);
    expect(shownDocument(liveFrame())).toBe('architecture.html');
    expect(liveFrame().getAttribute('aria-busy')).toBe('true');
    expect(refresh.disabled).toBe(true);
    expect(hostState.calls.slice(before)).toEqual([{
      name: ACTION_TOOL,
      arguments: { actionId: 'readDocument', input: { documentId: 'doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', offset: 0, version: '' } }, _meta: CONTENT_META,
    }]);
    pending.resolve({ structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture-new.html` } });
    await settleUi();
    expect(shownDocument(liveFrame())).toBe('architecture-new.html');
    expect(liveFrame().hidden).toBe(false);
    expect(refresh.disabled).toBe(false);
    expect(document.querySelector<HTMLInputElement>('#document-search')!.value).toBe('architecture');
    expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(false);
    expect(document.querySelector('[aria-current="true"]')!.getAttribute('aria-label')).toContain('아키텍처.HTML');
    expect([list.scrollTop, list.scrollLeft]).toEqual([41, 12]);
    expect(hostState.calls.filter((call) => isStateCall(call))).toHaveLength(0);
  });

  it.each(['rejected', 'missing', 'unsafe', 'transport'])('keeps the current document after refresh failure and retries (%s)', async (failure) => {
    await openArchitecture();
    document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
    search('architecture');
    const list = document.querySelector<HTMLElement>('#document-list')!;
    list.scrollTop = 31;
    hostState.openResponse = failure === 'rejected' ? { isError: true }
      : failure === 'missing' ? { structuredContent: {} }
      : failure === 'unsafe' ? { structuredContent: { documentUrl: 'file:///bad.html' } }
      : Promise.reject(new Error('Transport failed'));
    document.querySelector<HTMLButtonElement>('#refresh')!.click();
    await settleUi();
    expect(liveFrame().hidden).toBe(false);
    expect(shownDocument(liveFrame())).toBe('architecture.html');
    expect(document.querySelector('#error-message')!.textContent).toContain(failure === 'missing' || failure === 'unsafe' ? 'no longer in the approved list' : 'previous view');
    expect(document.querySelector<HTMLButtonElement>('#refresh')!.disabled).toBe(false);
    expect(document.querySelector<HTMLElement>('#retry-open')!.hidden).toBe(false);
    expect(document.querySelector<HTMLInputElement>('#document-search')!.value).toBe('architecture');
    expect(list.scrollTop).toBe(31);
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}retry.html` } };
    document.querySelector<HTMLButtonElement>('#retry-open')!.click();
    await settleUi();
    expect(shownDocument(liveFrame())).toBe('retry.html');
    expect(document.querySelector<HTMLElement>('#error')!.hidden).toBe(true);
    expect(hostState.calls.filter((call) => isStateCall(call))).toHaveLength(0);
  });

  it.each(['pending', 'timeout'])('does not convert an unknown refresh outcome into failure or send duplicates (%s)', async (outcome) => {
    await openArchitecture();
    hostState.openResponse = outcome === 'pending'
      ? { isError: true, content: [{ type: 'text', text: 'ACTION_PENDING' }] }
      : Promise.reject(Object.assign(new Error('Timed out'), { code: -32001 }));
    const before = hostState.calls.length;
    document.querySelector<HTMLButtonElement>('#refresh')!.click();
    await settleUi();
    expect(liveFrame().hidden).toBe(false);
    expect(shownDocument(liveFrame())).toBe('architecture.html');
    expect(document.querySelector<HTMLElement>('#error')!.hidden).toBe(true);
    expect(document.querySelector<HTMLButtonElement>('#refresh')!.disabled).toBe(true);
    document.querySelector<HTMLButtonElement>('#refresh')!.click();
    expect(hostState.calls.slice(before)).toHaveLength(1);
    host.ontoolresult?.(makeResult(null, 8));
    expect(liveFrame().hasAttribute('srcdoc')).toBe(false);
  });

  it.each(['clear', 'select', 'same-id-reselect', 'teardown', 'scope'])('ignores a refresh result after %s', async (transition) => {
    await openArchitecture();
    const pending = deferredOpen();
    hostState.openResponse = pending.promise;
    document.querySelector<HTMLButtonElement>('#refresh')!.click();
    await settleUi();
    if (transition === 'teardown') await host.onteardown?.();
    else if (transition === 'scope') host.ontoolinput?.({ arguments: { workspace: 'next-workspace', threadId: THREAD_ID, instanceId: INSTANCE_ID } });
    else if (transition === 'select') {
      hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}wireframe.html` } };
      host.ontoolresult?.(makeResult('doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 8));
    } else {
      host.ontoolresult?.(makeResult(null, 8));
      if (transition === 'same-id-reselect') {
        hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}reselected.html` } };
        host.ontoolresult?.(makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', 9));
      }
    }
    await settleUi();
    const before = document.querySelector('main')!.innerHTML;
    pending.resolve({ structuredContent: { documentUrl: `${FIXTURE_BASE_URL}stale-refresh.html` } });
    await settleUi();
    expect(shownDocument(liveFrame())).not.toBe('stale-refresh.html');
    // A newer read of its own starts once the late refresh has settled, and that read is what shows.
    if (transition === 'select') expect(shownDocument(liveFrame())).toBe('wireframe.html');
    else if (transition === 'same-id-reselect') expect(shownDocument(liveFrame())).toBe('reselected.html');
    else if (transition === 'scope') expect(liveFrame().hasAttribute('srcdoc')).toBe(false);
    else expect(document.querySelector('main')!.innerHTML).toBe(before);
  });

  it('ignores stale external revisions while refresh is pending', async () => {
    await openArchitecture();
    const pending = deferredOpen();
    hostState.openResponse = pending.promise;
    document.querySelector<HTMLButtonElement>('#refresh')!.click();
    host.ontoolresult?.(makeResult(null, 6));
    expect(shownDocument(liveFrame())).toBe('architecture.html');
    pending.resolve({ structuredContent: { documentUrl: `${FIXTURE_BASE_URL}fresh.html` } });
    await settleUi();
    expect(shownDocument(liveFrame())).toBe('fresh.html');
  });

  it('does not mutate the DOM or call tools from old controls or Host callbacks after teardown', async () => {
    await openArchitecture();
    await host.onteardown?.();
    const before = document.querySelector('main')!.innerHTML;
    const calls = hostState.calls.length;
    document.querySelector<HTMLButtonElement>('#refresh')!.click();
    document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
    search('late');
    host.onerror?.(new Error('Late failure'));
    host.onhostcontextchanged?.({ locale: 'ko' });
    host.ontoolresult?.(makeResult(null, 8));
    await settleUi();
    expect(document.querySelector('main')!.innerHTML).toBe(before);
    expect(hostState.calls).toHaveLength(calls);
  });

  it('ignores a late list response after teardown', async () => {
    const pending = deferredOpen();
    hostState.listResponse = pending.promise;
    emitProjection(host, makeResult());
    await settleUi();
    await host.onteardown?.();
    const before = document.querySelector('main')!.innerHTML;
    pending.resolve({ structuredContent: { documents: fixtureDocuments } });
    await settleUi();
    expect(document.querySelector('main')!.innerHTML).toBe(before);
  });

  it.each([false, true])('re-queries the list after an external clear instead of applying a stale list result (%s)', async (isError) => {
    const pending = deferredOpen();
    hostState.listResponse = pending.promise;
    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    host.ontoolresult?.(makeResult(null, 8));
    hostState.listResponse = { structuredContent: { documents: [] } };
    pending.resolve({ isError, structuredContent: { documents: fixtureDocuments } });
    await settleUi();
    expect(document.querySelectorAll('.document-button')).toHaveLength(0);
    expect(document.querySelector<HTMLIFrameElement>('#viewer-frame')!.hasAttribute('srcdoc')).toBe(false);
    expect(document.querySelector('#selected-title')!.textContent).toBe('Select a document');
    expect(document.querySelector<HTMLElement>('#error')!.hidden).toBe(true);
    expect(hostState.calls.filter((call) => isOpenCall(call))).toHaveLength(0);
  });

  it('refreshes only the list on request: an added document appears, and the shown document is not read again', async () => {
    const frame = await openArchitecture();
    const reads = hostState.calls.filter((call) => isOpenCall(call)).length;
    const lists = (): number => hostState.calls.filter((call) => isOriginalList(call)).length;
    const before = lists();
    hostState.listResponse = { structuredContent: { documents: [...fixtureDocuments, { id: 'doc_c3add3add3add3add3add3add3add3ad', title: 'Added fixture', fileName: 'Added.html', group: 'wireframe' }] } };
    document.querySelector<HTMLButtonElement>('#list-refresh')!.click();
    await settleUi();
    expect(lists()).toBe(before + 1);
    expect(document.querySelectorAll('.document-button')).toHaveLength(3);
    expect(hostState.calls.filter((call) => isOpenCall(call))).toHaveLength(reads);
    expect(document.querySelector('#viewer-frame')).toBe(frame);
    expect(frameDocument()).toBe('architecture.html');
    expect(document.querySelector<HTMLElement>('#error')!.hidden).toBe(true);
  });

  it('keeps the name of the shown document when a refreshed list no longer lists it, and never picks another one', async () => {
    await openArchitecture();
    hostState.listResponse = { structuredContent: { documents: [fixtureDocuments[1]] } };
    document.querySelector<HTMLButtonElement>('#list-refresh')!.click();
    await settleUi();
    expect(document.querySelectorAll('.document-button')).toHaveLength(1);
    expect(document.querySelector('#selected-title')!.textContent).toBe('아키텍처.HTML');
    expect(frameDocument()).toBe('architecture.html');
  });

  it('does not open a selection that changed under the shown document when only the list is refreshed', async () => {
    await openArchitecture();
    emitProjection(host, makeResult('doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 8));
    await settleUi();
    const reads = hostState.calls.filter((call) => isOpenCall(call)).length;
    document.querySelector<HTMLButtonElement>('#list-refresh')!.click();
    await settleUi();
    expect(hostState.calls.filter((call) => isOpenCall(call))).toHaveLength(reads);
    expect(frameDocument()).toBe('architecture.html');
  });

  it('recovers from a failed list with the same button once the roots are fixed, and then opens the stored selection', async () => {
    hostState.listResponse = { isError: true };
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } };
    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    expect(document.querySelector<HTMLElement>('#error')!.textContent).toBe('The document list could not be loaded.');
    expect(frameDocument()).toBeNull();
    hostState.listResponse = { structuredContent: { documents: fixtureDocuments } };
    document.querySelector<HTMLButtonElement>('#list-refresh')!.click();
    await settleUi();
    expect(document.querySelector<HTMLElement>('#error')!.hidden).toBe(true);
    expect(document.querySelectorAll('.document-button')).toHaveLength(2);
    expect(frameDocument()).toBe('architecture.html');
  });

  it('shows the Host permission reason when document listing is denied, without opening a fallback document', async () => {
    hostState.listResponse = { isError: true, content: [{ type: 'text', text: 'CAPABILITY_DENIED' }] };
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } };
    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();

    expect(document.querySelector<HTMLElement>('#error-message')!.textContent)
      .toBe('HTML document access is disabled. Enable it in CrewX Host App permissions, then refresh the list.');
    expect(document.querySelectorAll('.document-button')).toHaveLength(0);
    expect(frameDocument()).toBeNull();
    expect(hostState.calls.filter(call => call.name === ACTION_TOOL
      && ['readDocument', 'readAsset', 'readAssets'].includes(call.arguments.actionId as string))).toHaveLength(0);
  });

  it('keeps a pending select locked until a terminal Host projection arrives', async () => {
    await openArchitecture();
    hostState.actionResponse = { isError: true, content: [{ type: 'text', text: 'ACTION_PENDING' }] };
    document.querySelectorAll<HTMLButtonElement>('.document-button')[1]!.click();
    await settleUi();
    expect(document.querySelector<HTMLElement>('#error')!.hidden).toBe(true);
    expect(document.querySelector<HTMLButtonElement>('#refresh')!.disabled).toBe(true);
    expect(document.querySelector('#selected-title')!.textContent).toBe('아키텍처.HTML');
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}wireframe.html` } };
    host.ontoolresult?.(makeResult('doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 8));
    await settleUi();
    expect(document.querySelector('#selected-title')!.textContent).toBe('Wireframe.html');
    expect(document.querySelector<HTMLButtonElement>('#refresh')!.disabled).toBe(false);
  });

  it.each(['echo-first', 'promise-first'])('reads a user selection once and closes the panel for %s delivery', async (order) => {
    await openArchitecture();
    document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
    const pending = deferredOpen();
    hostState.actionHandler = () => pending.promise;
    const open = deferredOpen();
    hostState.openResponse = open.promise;
    const result = makeResult('doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 8);
    const before = hostState.calls.filter(call => isOpenCall(call)).length;
    document.querySelector('.document-button:nth-of-type(2) .document-title')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    if (order === 'echo-first') host.ontoolresult?.(result);
    else pending.resolve(result);
    await settleUi();
    expect(hostState.calls.filter(call => isOpenCall(call))).toHaveLength(before + 1);
    if (order === 'echo-first') pending.resolve(result);
    else host.ontoolresult?.(result);
    await settleUi();
    open.resolve({ structuredContent: { documentUrl: `${FIXTURE_BASE_URL}wireframe.html` } });
    await settleUi();
    expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(true);
    expect(frameDocument()).toBe('wireframe.html');
    expect(hostState.calls.filter(call => isOpenCall(call))).toHaveLength(before + 1);
    // A duplicate after completion cannot close a panel the user reopens.
    document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
    const html = document.querySelector('main')!.innerHTML;
    host.ontoolresult?.(result);
    await settleUi();
    expect(document.querySelector('main')!.innerHTML).toBe(html);
  });

  it.each(['echo-first', 'promise-first'])('clears once without reopening or changing panel UX for %s delivery', async (order) => {
    await openArchitecture();
    document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
    const pending = deferredOpen();
    hostState.actionHandler = () => pending.promise;
    const result = makeResult(null, 8);
    const before = hostState.calls.filter(call => isOpenCall(call)).length;
    document.querySelector<HTMLButtonElement>('#clear')!.click();
    if (order === 'echo-first') host.ontoolresult?.(result);
    else pending.resolve(result);
    await settleUi();
    const html = document.querySelector('main')!.innerHTML;
    if (order === 'echo-first') pending.resolve(result);
    else host.ontoolresult?.(result);
    await settleUi();
    expect(document.querySelector('main')!.innerHTML).toBe(html);
    expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(false);
    expect(document.querySelector<HTMLIFrameElement>('#viewer-frame')!.hasAttribute('srcdoc')).toBe(false);
    expect(hostState.calls.filter(call => isOpenCall(call))).toHaveLength(before);
  });

  it.each(['echo-first', 'promise-first'])('allows an unchanged successful user reselection in %s order', async (order) => {
    await openArchitecture();
    document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
    const pending = deferredOpen();
    hostState.actionHandler = () => pending.promise;
    const result = makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0');
    const before = hostState.calls.filter(call => isOpenCall(call)).length;
    document.querySelector<HTMLButtonElement>('.document-button')!.click();
    if (order === 'echo-first') host.ontoolresult?.(result);
    pending.resolve(result);
    await settleUi();
    if (order === 'promise-first') host.ontoolresult?.(result);
    await settleUi();
    expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(true);
    expect(hostState.calls.filter(call => isOpenCall(call))).toHaveLength(before + 1);
  });

  it.each(['select', 'clear'].flatMap(action => ['pending', 'timeout'].map(outcome => ({ action, outcome }))))('ignores current projection echoes while $action is $outcome, then accepts the terminal pair', async ({ action, outcome }) => {
    await openArchitecture();
    document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
    if (outcome === 'timeout') hostState.actionHandler = async () => { throw Object.assign(new Error('Timed out'), { code: -32001 }); };
    else hostState.actionResponse = { isError: true, content: [{ type: 'text', text: 'ACTION_PENDING' }] };
    if (action === 'select') document.querySelectorAll<HTMLButtonElement>('.document-button')[1]!.click();
    else document.querySelector<HTMLButtonElement>('#clear')!.click();
    await settleUi();
    host.ontoolresult?.(makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    expect(document.querySelector<HTMLButtonElement>('#refresh')!.disabled).toBe(true);
    expect(document.querySelector<HTMLElement>('#error')!.hidden).toBe(true);
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}wireframe.html` } };
    host.ontoolresult?.(makeResult(action === 'select' ? 'doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0' : null, 8));
    await settleUi();
    expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(action === 'select');
    expect(document.querySelector<HTMLIFrameElement>('#viewer-frame')!.hidden).toBe(action === 'clear');
    expect(document.querySelector<HTMLElement>('#error')!.hidden).toBe(true);
  });

  it.each(['select', 'clear'])('preserves open failure and the panel after a duplicate %s success projection', async (action) => {
    await openArchitecture();
    document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
    const result = makeResult(action === 'select' ? 'doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0' : null, 8);
    hostState.actionResponse = result;
    hostState.openResponse = { isError: true };
    if (action === 'select') document.querySelectorAll<HTMLButtonElement>('.document-button')[1]!.click();
    else document.querySelector<HTMLButtonElement>('#clear')!.click();
    await settleUi();
    const html = document.querySelector('main')!.innerHTML;
    host.ontoolresult?.(result);
    await settleUi();
    expect(document.querySelector('main')!.innerHTML).toBe(html);
    expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(false);
  });

  it.each(['select', 'clear'].flatMap(action => ['clear', 'different-name', 'different-id'].flatMap(external =>
    [false, true].map(lateError => ({ action, external, lateError }))))
  )('keeps a newer external pair and panel after a late response: $action / $external / error=$lateError', async ({ action, external, lateError }) => {
    await openArchitecture();
    document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
    const pending = deferredOpen();
    hostState.actionHandler = () => pending.promise;
    const before = hostState.calls.filter(call => isStateCall(call)).length;
    if (action === 'select') document.querySelectorAll<HTMLButtonElement>('.document-button')[1]!.click();
    else document.querySelector<HTMLButtonElement>('#clear')!.click();
    expect(hostState.calls.filter(call => isStateCall(call))).toHaveLength(before + 1);
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}external.html` } };
    const latest = external === 'clear' ? makeResult(null, 9, 'External notice')
      : external === 'different-name' ? makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', 9, null, 'New-name.html')
      : makeResult('external-id', 9);
    host.ontoolresult?.(latest);
    await settleUi();
    expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(false);
    const html = document.querySelector('main')!.innerHTML;
    const stale = makeResult(action === 'select' ? 'doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0' : null, 8);
    stale.isError = lateError;
    pending.resolve(stale);
    await settleUi();
    host.ontoolresult?.(stale);
    await settleUi();
    expect(document.querySelector('main')!.innerHTML).toBe(html);
  });

  it('does not close an externally selected panel when the earlier user open finishes', async () => {
    await openArchitecture();
    document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
    hostState.actionResponse = makeResult('doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 8);
    const pending = deferredOpen();
    hostState.openResponse = pending.promise;
    document.querySelectorAll<HTMLButtonElement>('.document-button')[1]!.click();
    await settleUi();
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}external.html` } };
    host.ontoolresult?.(makeResult('doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 9, null, 'External-name.html'));
    await settleUi();
    pending.resolve({ structuredContent: { documentUrl: `${FIXTURE_BASE_URL}old.html` } });
    await settleUi();
    // The earlier open is stale and shows nothing; the external selection is read after it and is the document shown.
    expect(shownDocument(document.querySelector<HTMLIFrameElement>('#viewer-frame'))).toBe('external.html');
    expect(document.querySelector<HTMLElement>('#viewer-side')!.hidden).toBe(false);
  });

  it('delegates clicks across list replacements and ignores detached buttons and teardown', async () => {
    await openArchitecture();
    const oldButton = document.querySelector<HTMLButtonElement>('.document-button')!;
    search('wireframe');
    const before = hostState.calls.length;
    oldButton.click();
    expect(hostState.calls).toHaveLength(before);
    hostState.actionResponse = makeResult('doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 8);
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}wireframe.html` } };
    document.querySelector('.document-title')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await settleUi();
    expect(frameDocument()).toBe('wireframe.html');
    await host.onteardown?.();
    const calls = hostState.calls.length;
    document.querySelector('.document-title')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(hostState.calls).toHaveLength(calls);
  });

  function advertiseSupport(locale = 'ko'): void {
    hostState.capabilities = { experimental: {
      'crewx/htmlViewerBinding': { version: 1 },
      'crewx/captureViewportV2': { version: 2, transport: 'electron', permission: 'none' },
      'crewx/draftAppend': { version: 1 },
    } };
    hostState.context = { locale, crewx: { textScale: 1.2 } };
    host.onhostcontextchanged?.(hostState.context);
  }
  // The Host echoes the rectangle it was asked for, at 2x pixels. The decoder reports those same pixels, so the fixture is consistent.
  let decodedPixels = { width: 640, height: 360 };
  function pngBase64(width: number, height: number): string {
    const bytes = new Uint8Array(33); bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
    const view = new DataView(bytes.buffer); view.setUint32(8, 13); bytes.set([73, 72, 68, 82], 12);
    view.setUint32(16, width); view.setUint32(20, height);
    return btoa(String.fromCharCode(...bytes));
  }
  // The Host echoes the rectangle it was asked for, at 2x pixels, and the identity of the committed view it captured.
  function captureReply(params: Record<string, unknown>, rect = params.rect as { x: number; y: number; width: number; height: number }): unknown {
    const pixelSize = { width: rect.width * 2, height: rect.height * 2 };
    decodedPixels = pixelSize;
    const view = hostState.views.get(params.viewId as string);
    return { requestId: params.requestId, documentId: view?.documentId, mimeType: 'image/png', data: pngBase64(pixelSize.width, pixelSize.height),
      effectiveRect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, logicalSize: { width: rect.width, height: rect.height },
      pixelSize, dpr: 2, capturedAt: '2026-10-05T07:00:00.000Z', viewId: params.viewId, documentEpoch: view?.documentEpoch,
      documentVersion: view?.documentVersion, loadGeneration: view?.loadGeneration };
  }
  async function loadForAnnotation(advertise = true): Promise<void> {
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } };
    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    const frame = document.querySelector<HTMLIFrameElement>('#viewer-frame')!;
    vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 52, width: 320, height: 180 } as DOMRect);
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:owned-test-capture') });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: vi.fn(async function(this: HTMLImageElement) {
      Object.defineProperty(this, 'naturalWidth', { configurable: true, value: decodedPixels.width });
      Object.defineProperty(this, 'naturalHeight', { configurable: true, value: decodedPixels.height });
    }) });
    hostState.annotationResponse = async request => captureReply(request.params);
    if (advertise) advertiseSupport();
  }
  it('keeps Korean out of the markup: static controls are English until the host language says otherwise', async () => {
    expect(sourceHtml).not.toMatch(/[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/);
    await loadForAnnotation(false); advertiseSupport('en');
    const staticText = (): string[] => ['#accept-selection'].map(selector => document.querySelector(selector)!.textContent!);
    expect(staticText()).toEqual(['Confirm discard and open new document']);
    host.onhostcontextchanged?.({ locale: 'ko' });
    expect(staticText()).toEqual(['포스트잇 폐기 확인 후 새 문서 열기']);
    host.onhostcontextchanged?.({ locale: 'en-US' });
    expect(staticText()).toEqual(['Confirm discard and open new document']);
  });
  // The native confirmation, the refused capture and the disabled transfer, through the same fixture host as the rest of this file.
  describe('replacement confirmation and refused capture', () => {
    function nativeProjection(revision: number): ViewerResult {
      const result = makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', revision);
      result.structuredContent!.buttons = [{ id: 'confirmDiscard', label: 'Discard annotations?', enabled: true, confirmation: 'native' }];
      return result;
    }
    // A raw draft stays in the text box until Apply; `commit` applies it, so the work is exportable.
    async function feedbackWithDraft(text: string, commit = false): Promise<void> {
      // The overall description editor is part of the opinions panel; its draft is raw until Apply.
      const box = document.querySelector<HTMLTextAreaElement>('.ae-desc textarea')!;
      box.value = text; box.dispatchEvent(new Event('input', { bubbles: true }));
      if (commit) { Array.from(document.querySelectorAll<HTMLButtonElement>('.annotation-editor button')).find(button => button.textContent === 'Apply')!.click(); await settleUi(); }
    }
    async function selectOtherDocument(): Promise<void> {
      document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
      document.querySelectorAll<HTMLButtonElement>('.document-button')[1]!.click();
      await settleUi();
    }
    function actionsCalled(): string[] {
      return hostState.calls.filter(call => isStateCall(call)).map(call => String(call.arguments.actionId));
    }

    it('replacing a document with a raw draft asks the native confirmation, and a cancelled confirmation keeps the draft and the document', async () => {
      await loadForAnnotation(); advertiseSupport('en');
      emitProjection(host, nativeProjection(9)); await settleUi();
      await feedbackWithDraft('raw description draft');
      hostState.actionHandler = async request => request.arguments.actionId === 'confirmDiscard'
        ? { isError: true, content: [{ type: 'text', text: 'The action was cancelled before approval.' }] }
        : makeResult('doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 9);
      await selectOtherDocument();
      expect(actionsCalled()).toEqual(['confirmDiscard']);
      expect(document.querySelector<HTMLTextAreaElement>('.ae-desc textarea')!.value).toBe('raw description draft');
      expect(document.querySelector<HTMLElement>('#error-message')!.textContent).toContain('kept');
      expect(document.querySelector<HTMLIFrameElement>('#viewer-frame')!.hidden).toBe(false);
    });
    it('an answer link is cancelled when the person keeps the notes, and nothing changes', async () => {
      await loadForAnnotation(); advertiseSupport('en');
      emitProjection(host, nativeProjection(9)); await settleUi();
      await feedbackWithDraft('raw description draft');
      hostState.actionHandler = async request => request.arguments.actionId === 'confirmDiscard'
        ? { isError: true, content: [{ type: 'text', text: 'The action was cancelled before approval.' }] }
        : makeResult('doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 9);
      expect(await openLink('Wireframe.html')).toEqual({ status: 'cancelled' });
      expect(actionsCalled()).toEqual(['confirmDiscard']);
      expect(document.querySelector<HTMLTextAreaElement>('.ae-desc textarea')!.value).toBe('raw description draft');
    });
    it('an answer link that fails with unsaved notes is cannot-open, and the notes stay', async () => {
      await loadForAnnotation(); advertiseSupport('en');
      emitProjection(host, nativeProjection(9)); await settleUi();
      await feedbackWithDraft('raw description draft');
      expect(await openLink('nowhere.html')).toEqual({ status: 'cannot-open', reason: 'outside-folders' });
      expect(actionsCalled()).toEqual([]);
      expect(document.querySelector<HTMLTextAreaElement>('.ae-desc textarea')!.value).toBe('raw description draft');
    });
    it.each<[string, () => Promise<unknown>, object]>([
      ['a refused permission', async () => ({ isError: true, content: [], _meta: { errorCode: 'APP_PERMISSION_DENIED' } }),
        { status: 'cannot-open', reason: 'permission' }],
      ['a thrown permission refusal', async () => { throw Object.assign(new Error('refused'), { code: 'CAPABILITY_DENIED' }); },
        { status: 'cannot-open', reason: 'permission' }],
      ['another failure', async () => ({ isError: true, content: [{ type: 'text', text: 'CrewX could not complete this MCP App action.' }], _meta: { errorCode: 'UNKNOWN' } }),
        { status: 'cannot-open' }],
      ['a broken connection', async () => { throw new Error('closed'); }, { status: 'cannot-open' }],
    ])('an answer link whose discard question fails with %s is not a cancel', async (_name, answer, expected) => {
      await loadForAnnotation(); advertiseSupport('en');
      emitProjection(host, nativeProjection(9)); await settleUi();
      await feedbackWithDraft('raw description draft');
      hostState.actionHandler = async request => request.arguments.actionId === 'confirmDiscard'
        ? await answer() as never : makeResult('doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 9);
      expect(await openLink('Wireframe.html')).toEqual(expected);
      expect(actionsCalled()).toEqual(['confirmDiscard']);
      expect(document.querySelector<HTMLTextAreaElement>('.ae-desc textarea')!.value).toBe('raw description draft');
      expect(document.querySelector<HTMLIFrameElement>('#viewer-frame')!.hidden).toBe(false);
    });
    it('a window closed while the discard question waits selects nothing', async () => {
      await loadForAnnotation(); advertiseSupport('en');
      emitProjection(host, nativeProjection(9)); await settleUi();
      await feedbackWithDraft('raw description draft');
      const closing = new AbortController();
      hostState.actionHandler = async request => {
        closing.abort();
        return request.arguments.actionId === 'confirmDiscard'
          ? makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', 10) : makeResult('doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 11);
      };
      await openLink('Wireframe.html', closing.signal);
      expect(actionsCalled()).toEqual(['confirmDiscard']);
    });
    it('a confirmed native discard replaces the document only after the confirmation succeeds', async () => {
      await loadForAnnotation(); advertiseSupport('en');
      emitProjection(host, nativeProjection(9)); await settleUi();
      await feedbackWithDraft('draft to discard');
      hostState.actionHandler = async request => request.arguments.actionId === 'confirmDiscard'
        ? makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', 10)
        : makeResult('doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 11);
      await selectOtherDocument();
      expect(actionsCalled()).toEqual(['confirmDiscard', 'select']);
      const handoffs = hostState.calls.filter(call => call.name === ACTION_TOOL && call.arguments.actionId === 'setOpenNotes');
      const discarded = handoffs.map(call => (call.arguments.input as Record<string, unknown>).status === 'discarded').lastIndexOf(true);
      let selected = -1;
      hostState.calls.forEach((call, index) => { if (call.name === ACTION_TOOL && call.arguments.actionId === 'select') selected = index; });
      expect(discarded).toBeGreaterThanOrEqual(0);
      expect(discarded).toBeLessThan(selected);
    });
    // Without the PC permission the Host refuses setOpenNotes, as McpAppHost hands a refusal to the App.
    const hostRefusal = (errorCode: string): ViewerResult => ({ isError: true,
      content: [{ type: 'text', text: 'CrewX could not complete this MCP App action.' }], _meta: { errorCode, retryable: false } } as ViewerResult);
    const notAllowed = async (): Promise<ViewerResult> => hostRefusal('CAPABILITY_DENIED');
    const OTHER = 'doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0';
    const redLine = (): boolean => /finished notes|selection could not/iu.test(document.body.textContent!);
    const answerDiscard = (): void => {
      hostState.actionHandler = async request => request.arguments.actionId === 'confirmDiscard'
        ? makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', 10) : makeResult(OTHER, 11);
    };
    async function draftWithoutPermission(): Promise<void> {
      hostState.noteHandler = notAllowed;
      await loadForAnnotation(); advertiseSupport('en');
      emitProjection(host, nativeProjection(9)); await settleUi();
      await feedbackWithDraft('unfinished text');
      answerDiscard();
      hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}wireframe.html` } };
    }

    it('without the PC permission a confirmed discard opens the document chosen in the list, with no red line', async () => {
      await draftWithoutPermission();
      await selectOtherDocument();
      expect(actionsCalled()).toEqual(['confirmDiscard', 'select']);
      expect(frameDocument()).toBe('wireframe.html');
      expect(document.querySelector<HTMLTextAreaElement>('.ae-desc textarea')!.value).toBe('');
      expect(redLine()).toBe(false);
    });

    it('without the PC permission a confirmed discard opens the file named in an answer', async () => {
      await draftWithoutPermission();
      expect(await openLink('Wireframe.html')).toEqual({ status: 'opened' });
      expect(actionsCalled()).toEqual(['confirmDiscard', 'select']);
      expect(frameDocument()).toBe('wireframe.html');
      expect(redLine()).toBe(false);
    });

    it('without the PC permission opening documents with no finished note sends nothing again and shows no red line', async () => {
      // Past every timed repeat of a hand-over (200 + 800 + 2500 ms), which run on real timers here.
      const pastRepeats = (): Promise<void> => new Promise(resolve => { setTimeout(resolve, 3_800); });
      const sent = (): unknown[] => hostState.calls.filter(call => call.arguments.actionId === 'setOpenNotes')
        .map(call => { const input = call.arguments.input as Record<string, unknown>; return [input.documentId, input.status]; });
      hostState.noteHandler = notAllowed;
      await loadForAnnotation(); advertiseSupport('en');
      await pastRepeats();
      const first = 'doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0';
      expect(sent()).toEqual([[first, 'pending']]);
      expect(redLine()).toBe(false);

      hostState.actionHandler = async () => makeResult(OTHER, 11);
      hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}wireframe.html` } };
      await selectOtherDocument();
      await pastRepeats();
      expect(frameDocument()).toBe('wireframe.html');
      // The discard of the document left and the empty record of the new one (pending only), each once.
      expect(sent()).toEqual([[first, 'pending'], [first, 'discarded'], [OTHER, 'pending']]);
      expect(redLine()).toBe(false);
    }, 20_000);

    it('without the PC permission Cancel keeps the document and the note', async () => {
      await draftWithoutPermission();
      hostState.actionHandler = async () => ({ isError: true, content: [{ type: 'text', text: 'The action was cancelled before approval.' }] });
      await selectOtherDocument();
      expect(actionsCalled()).toEqual(['confirmDiscard']);
      expect(document.querySelector<HTMLTextAreaElement>('.ae-desc textarea')!.value).toBe('unfinished text');
    });

    it.each<[string, () => Promise<ViewerResult>]>([
      ['a timeout', async () => { throw new Error('Request timed out'); }],
      ['a lost connection', async () => { throw new Error('closed'); }],
      ['an answer that does not accept the record', async () => ({ structuredContent: { result: { accepted: false } } })],
      ['a revision conflict', async () => hostRefusal('REVISION_CONFLICT')],
      ['an unknown error', async () => hostRefusal('UNKNOWN')],
      ['another permission code', async () => hostRefusal('APP_PERMISSION_DENIED')],
      ['the code in the text only', async () => ({ isError: true, content: [{ type: 'text', text: 'CAPABILITY_DENIED' }] })],
    ])('a confirmed discard is still cancelled by %s, and the notes stay', async (_, answer) => {
      await loadForAnnotation(); advertiseSupport('en');
      emitProjection(host, nativeProjection(9)); await settleUi();
      await feedbackWithDraft('unfinished text');
      answerDiscard();
      hostState.noteHandler = answer;
      await selectOtherDocument();
      expect(actionsCalled()).toEqual(['confirmDiscard']);
      expect(document.querySelector<HTMLTextAreaElement>('.ae-desc textarea')!.value).toBe('unfinished text');
      expect(redLine()).toBe(true);
    });

    const draftValue = (): string => document.querySelector<HTMLTextAreaElement>('.ae-desc textarea')!.value;
    const refuseRead = async (): Promise<ViewerResult> => ({ isError: true, content: [{ type: 'text', text: 'DOCUMENT_NOT_FOUND' }] });
    async function openDocumentWithDraft(): Promise<void> {
      await loadForAnnotation(); advertiseSupport('en');
      emitProjection(host, nativeProjection(9)); await settleUi();
      await feedbackWithDraft('unfinished text');
      answerDiscard();
    }
    async function chooseOpenDocument(): Promise<void> {
      document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
      document.querySelectorAll<HTMLButtonElement>('.document-button')[0]!.click();
      await settleUi();
    }

    it('choosing the open document in the list asks nothing, selects nothing and keeps the draft', async () => {
      await openDocumentWithDraft();
      await chooseOpenDocument();
      expect(actionsCalled()).toEqual([]);
      expect(draftValue()).toBe('unfinished text');
      expect(frameDocument()).toBe('architecture.html');
    });

    it('an answer link to the open document whose last refresh failed asks nothing and reads it again', async () => {
      await openDocumentWithDraft();
      hostState.readHandler = refuseRead;
      document.querySelector<HTMLButtonElement>('#refresh')!.click();
      await settleUi();
      hostState.readHandler = null;
      expect(await openLink(fixtureDocuments[0].fileName!)).toEqual({ status: 'opened' });
      expect(actionsCalled()).toEqual([]);
      expect(draftValue()).toBe('unfinished text');
    });

    it('choosing the shown document while the selection moved elsewhere selects it again without asking', async () => {
      await openDocumentWithDraft();
      emitProjection(host, makeResult(OTHER, 10)); await settleUi();
      hostState.actionHandler = async () => makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0', 11);
      await chooseOpenDocument();
      expect(actionsCalled()).toEqual(['select']);
      expect(draftValue()).toBe('unfinished text');
      expect(frameDocument()).toBe('architecture.html');
      expect(document.querySelector<HTMLButtonElement>('#accept-selection')!.hidden).toBe(true);
    });

    it('following a listed link drops a draft without prompting, while Pen mode treats it as a drawing gesture', async () => {
      await loadForAnnotation(); advertiseSupport('en');
      emitProjection(host, nativeProjection(9)); await settleUi();
      await feedbackWithDraft('discarded by linked navigation');
      hostState.actionHandler = async request => request.arguments.actionId === 'select'
        ? makeResult('doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 10)
        : makeResult(fixtureDocuments[0].id, 11);
      hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}wireframe.html` } };
      emitFrameLink('Wireframe.html', fixtureDocuments[0].id);
      await settleUi();
      expect(actionsCalled()).toEqual(['select']);
      expect(frameDocument()).toBe('wireframe.html');
      expect(document.querySelector<HTMLTextAreaElement>('.ae-desc textarea')!.value).toBe('');

      const callsBeforePenClick = actionsCalled();
      document.querySelector<HTMLElement>('.annotation-editor')!.dataset.tool = 'pen';
      emitFrameLink('아키텍처.HTML', fixtureDocuments[1].id);
      await settleUi();
      expect(actionsCalled()).toEqual(callsBeforePenClick);
      expect(frameDocument()).toBe('wireframe.html');
    });
    it('without a screen capture permission, Add to chat is disabled with its own reason, and drafting still works', async () => {
      await loadForAnnotation(false);
      // A binding with no capture transport: the screen cannot capture here, which is a different reason from an older Host.
      hostState.capabilities = { experimental: { 'crewx/htmlViewerBinding': { version: 1 }, 'crewx/draftAppend': { version: 1 } } };
      host.onhostcontextchanged?.({ locale: 'en' });
      await feedbackWithDraft('drafted without capture');
      const addToChat = document.querySelector<HTMLButtonElement>('#menu-transfer')!;
      expect(addToChat.disabled).toBe(true);
      expect(addToChat.getAttribute('aria-label')).toContain('cannot capture');
      expect(document.querySelector<HTMLTextAreaElement>('.ae-desc textarea')!.value).toBe('drafted without capture');
    });
    // A Host without the App AI-consent rule, and a current Host whose person has not allowed AI sharing, advertise the
    // view binding only. The screen cannot and need not tell them apart.
    it('with only the view binding advertised, an original keeps its notes and Add to chat waits for the Host to offer it', async () => {
      hostState.capabilities = { experimental: { 'crewx/htmlViewerBinding': { version: 1 } } };
      host.onhostcontextchanged?.({ locale: 'en' });
      await loadForAnnotation(false);
      await feedbackWithDraft('kept without AI sharing', true);
      const addToChat = document.querySelector<HTMLButtonElement>('#menu-transfer')!;
      expect(addToChat.disabled).toBe(true);
      expect(document.querySelector('#menu-transfer-reason')!.textContent)
        .toBe('Your sticky notes cannot be added to the chat now. They are kept.');
      addToChat.click();
      await settleUi();
      expect(hostState.calls.map(call => call.name).filter(name => /capture-viewport|append-draft/u.test(name))).toEqual([]);
      expect(document.querySelector<HTMLTextAreaElement>('.ae-desc textarea')!.value).toBe('kept without AI sharing');

      // The person allows AI sharing: the Host now offers the draft and the capture, and the reason goes away.
      advertiseSupport('en');
      await settleUi();
      expect(document.querySelector<HTMLElement>('#menu-transfer-reason')!.textContent).toBe('');
      expect(addToChat.disabled).toBe(false);
    });
  });
  describe('loaded-view binding', () => {
    const BIND_FAILED = 'The document could not be connected to this chat view. Your sticky notes are kept. Press Retry.';
    const supported = () => ({ experimental: {
      'crewx/htmlViewerBinding': { version: 1 },
      'crewx/captureViewportV2': { version: 2, transport: 'electron', permission: 'none' },
      'crewx/draftAppend': { version: 1 },
    } });
    const documentReads = (): ToolRequest[] => hostState.calls.filter(call => call.name === ACTION_TOOL && call.arguments.actionId === 'readDocument');
    const boundReads = (): ToolRequest[] => documentReads().filter(call => call._meta?.['crewx/htmlViewerRead'] !== undefined);
    const errorText = (): string | null => document.querySelector('#error-message')!.textContent;
    const epochOf = (element: HTMLIFrameElement): string | undefined => /"documentEpoch":"([0-9a-f]{32})"/u.exec(element.getAttribute('srcdoc') ?? '')?.[1];
    const addToChat = (): HTMLButtonElement | undefined => document.querySelector('.annotation-editor')
      ? document.querySelector<HTMLButtonElement>('#menu-transfer')! : undefined;
    const commits = (): string[] => hostState.bindingCalls.filter(method => method === 'ui/crewx-html-view-commit');
    async function openDocument(documentUrl = `${FIXTURE_BASE_URL}architecture.html`, id = 'doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'): Promise<void> {
      hostState.openResponse = { structuredContent: { documentUrl } };
      emitProjection(host, makeResult(id));
      await settleUi();
    }
    async function selectListed(index: number, documentUrl: string, id: string): Promise<void> {
      hostState.openResponse = { structuredContent: { documentUrl } };
      hostState.actionResponse = makeResult(id, 8);
      document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
      document.querySelectorAll<HTMLButtonElement>('.document-button')[index]!.click();
      await settleUi();
    }

    it('a supported Host binds the shown view: begin, a bound read that carries the attempt, then a commit with the shown epoch', async () => {
      hostState.capabilities = supported(); host.onhostcontextchanged?.({ locale: 'en' });
      await openDocument();
      expect(hostState.bindingCalls).toEqual(['ui/crewx-html-view-begin', 'ui/crewx-html-view-commit']);
      const [attemptId] = hostState.attempts.keys();
      expect(boundReads().length).toBeGreaterThan(0);
      expect(boundReads().every(call => (call._meta!['crewx/htmlViewerRead'] as { attemptId: string }).attemptId === attemptId)).toBe(true);
      // Asset reads never carry the attempt: only the document's own reads are proven.
      expect(hostState.calls.filter(call => call.arguments.actionId === 'readAsset').every(call => call._meta?.['crewx/htmlViewerRead'] === undefined)).toBe(true);
      expect(frameDocument()).toBe('architecture.html');
      expect(epochOf(liveFrame())).toMatch(/^[0-9a-f]{32}$/u);
      expect(document.querySelector<HTMLElement>('#error')!.hidden).toBe(true);
    });

    it('an older Host with no binding shows the document unbound, and asks for an update before any capture', async () => {
      hostState.capabilities = { experimental: { 'crewx/captureViewport': { version: 1, transport: 'electron', permission: 'none' }, 'crewx/draftAppend': { version: 1 } } };
      host.onhostcontextchanged?.({ locale: 'en' });
      await openDocument();
      expect(hostState.bindingCalls).toEqual([]);
      expect(boundReads()).toHaveLength(0);
      expect(frameDocument()).toBe('architecture.html');
      expect(addToChat()!.disabled).toBe(true);
      expect(addToChat()!.getAttribute('aria-label')).toContain('CrewX must be updated');
    });

    it('a bound read whose last chunk carries no proof never commits: the document is not shown, and retry is explicit', async () => {
      hostState.capabilities = supported(); host.onhostcontextchanged?.({ locale: 'en' });
      hostState.bindingFailure = { proof: 'omit' };
      await openDocument();
      // The attempt that never completed is released, and nothing is committed.
      expect(hostState.bindingCalls).toEqual(['ui/crewx-html-view-begin', 'ui/crewx-html-view-release']);
      expect(commits()).toHaveLength(0);
      expect(frameDocument()).toBeNull();
      expect(document.querySelector('iframe.viewer-candidate')).toBeNull();
      expect(errorText()).toBe(BIND_FAILED);
      expect(document.querySelector<HTMLElement>('#retry-open')!.hidden).toBe(false);
    });

    it('a refused begin on a capable Host reads nothing and shows its retry', async () => {
      hostState.capabilities = supported(); host.onhostcontextchanged?.({ locale: 'en' });
      hostState.bindingFailure = { 'ui/crewx-html-view-begin': 'UI_VIEW_UNSUPPORTED' };
      await openDocument();
      expect(documentReads()).toHaveLength(0);
      expect(document.querySelector('iframe.viewer-candidate')).toBeNull();
      expect(errorText()).toBe(BIND_FAILED);
      expect(document.querySelector<HTMLElement>('#retry-open')!.hidden).toBe(false);
    });

    it('a candidate that answers ready for another epoch is never shown or committed; the shown document stays', async () => {
      hostState.capabilities = supported(); host.onhostcontextchanged?.({ locale: 'en' });
      await openDocument();
      expect(frameDocument()).toBe('architecture.html');
      hostState.candidateAnswer = 'wrong-epoch';
      await selectListed(1, `${FIXTURE_BASE_URL}wireframe.html`, 'doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0');
      expect(frameDocument()).toBe('architecture.html');
      expect(document.querySelector('#selected-title')!.textContent).toBe('아키텍처.HTML');
      expect(commits()).toHaveLength(1);
      expect(document.querySelector('iframe.viewer-candidate')).not.toBeNull();
    });

    it('a newer load removes the candidate of an older load that has not answered', async () => {
      hostState.capabilities = supported(); host.onhostcontextchanged?.({ locale: 'en' });
      await openDocument();
      hostState.candidateAnswer = 'silent';
      await selectListed(1, `${FIXTURE_BASE_URL}wireframe.html`, 'doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0');
      expect(document.querySelectorAll('iframe.viewer-candidate')).toHaveLength(1);
      // A newer projection supersedes the silent load: its candidate replaces the older one, and only that one remains.
      hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}linked.html` } };
      emitProjection(host, makeResult('doc_c3add3add3add3add3add3add3add3ad', 9, null, 'linked.html'));
      await settleUi();
      const pending = document.querySelectorAll('iframe.viewer-candidate');
      expect(pending).toHaveLength(1);
      expect(pending[0]!.getAttribute('srcdoc')).toContain('data-fixture="linked.html"');
      expect(frameDocument()).toBe('architecture.html');
    });

    it('a same-id refresh commits a new view under a new epoch, keeps the opinions, and releases the view it replaces', async () => {
      hostState.capabilities = supported(); host.onhostcontextchanged?.({ locale: 'en' });
      await openDocument();
      const firstEpoch = epochOf(liveFrame());
      const box = document.querySelector<HTMLTextAreaElement>('.ae-desc textarea')!;
      box.value = 'kept opinion'; box.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector<HTMLButtonElement>('#refresh')!.click();
      await settleUi();
      expect(epochOf(liveFrame())).not.toBe(firstEpoch);
      expect(commits()).toHaveLength(2);
      expect(hostState.bindingCalls.filter(method => method === 'ui/crewx-html-view-release')).toHaveLength(1);
      expect(document.querySelector<HTMLTextAreaElement>('.ae-desc textarea')!.value).toBe('kept opinion');
      expect(errorText()).not.toBe(BIND_FAILED);
    });

    it('a refused commit keeps the shown document and its opinions, withholds capture, and offers an explicit retry', async () => {
      hostState.capabilities = supported(); host.onhostcontextchanged?.({ locale: 'en' });
      await openDocument();
      const box = document.querySelector<HTMLTextAreaElement>('.ae-desc textarea')!;
      box.value = 'kept after a refused commit'; box.dispatchEvent(new Event('input', { bubbles: true }));
      // Only the next commit is refused: the document is already shown, so a refusal after promotion must not hide it.
      hostState.bindingFailure = { 'ui/crewx-html-view-commit': 'UI_VIEW_STALE' };
      document.querySelector<HTMLButtonElement>('#refresh')!.click();
      await settleUi();
      expect(commits()).toHaveLength(2);
      expect(frameDocument()).toBe('architecture.html');
      expect(errorText()).toBe(BIND_FAILED);
      expect(document.querySelector<HTMLElement>('#retry-open')!.hidden).toBe(false);
      expect(document.querySelector<HTMLTextAreaElement>('.ae-desc textarea')!.value).toBe('kept after a refused commit');
      expect(addToChat()!.disabled).toBe(true);
      expect(addToChat()!.getAttribute('aria-label')).toContain('not connected to the chat yet');
    });

    it('the notice about linked files that could not be read stays visible once the view is bound', async () => {
      hostState.capabilities = supported(); host.onhostcontextchanged?.({ locale: 'en' });
      await openDocument(`${FIXTURE_BASE_URL}linked.html`);
      expect(hostState.bindingCalls).toEqual(['ui/crewx-html-view-begin', 'ui/crewx-html-view-commit']);
      expect(errorText()).toBe('1 linked file(s) could not be read, so the view may differ from the file.');
    });

    it('teardown releases the committed view, and no late answer is sent after it', async () => {
      hostState.capabilities = supported(); host.onhostcontextchanged?.({ locale: 'en' });
      await openDocument();
      await host.onteardown?.();
      expect(hostState.bindingCalls.at(-1)).toBe('ui/crewx-html-view-release');
    });
  });

  describe('binding lifecycle: candidates, drafts and late answers', () => {
    const ARCH_URL = `${FIXTURE_BASE_URL}architecture.html`;
    const WIRE_URL = `${FIXTURE_BASE_URL}wireframe.html`;
    const LINKED_URL = `${FIXTURE_BASE_URL}linked.html`;
    const ARCH_ID = 'doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0';
    const LINKED_ID = 'doc_c3add3add3add3add3add3add3add3ad';
    const BEGIN = 'ui/crewx-html-view-begin';
    const COMMIT = 'ui/crewx-html-view-commit';
    const RELEASE = 'ui/crewx-html-view-release';
    const CANDIDATE_FAILED = 'The document did not finish loading in the viewer. Your sticky notes are kept. Press Retry.';
    const RELOADED = 'The document reloaded on its own. Your sticky notes are kept. Press Retry to connect it again.';
    const NOT_CONNECTED = 'The document view is not connected to the chat yet. Your sticky notes are kept. Press Retry to connect it again.';
    const DRAFTS_CHANGED = 'Your sticky notes changed while the document was opening. Your work is kept. Please check again.';
    const REFRESH_FAILED = 'The document could not be refreshed. Your previous view is still here.';
    // The Host's state for these tests: a selection moves to the document it names, and the native discard is answered by `decision`.
    let stateId: string | null = ARCH_ID;
    let stateRevision = 7;
    let decision = true;
    let confirmations = 0;

    beforeEach(() => {
      stateId = ARCH_ID; stateRevision = 7; decision = true; confirmations = 0;
    });
    function nativeProjection(documentId: string | null, revision: number): ViewerResult {
      const result = makeResult(documentId, revision);
      result.structuredContent!.buttons = [{ id: 'confirmDiscard', label: 'Discard annotations?', enabled: true, confirmation: 'native' }];
      return result;
    }
    function answerStateActions(): void {
      hostState.actionHandler = async request => {
        const actionId = request.arguments.actionId;
        if (actionId === 'confirmDiscard') {
          confirmations += 1;
          return decision ? nativeProjection(stateId, ++stateRevision) : { isError: true, content: [{ type: 'text', text: 'The action was cancelled before approval.' }] };
        }
        if (actionId === 'select') stateId = (request.arguments.input as { documentId: string }).documentId;
        return nativeProjection(stateId, ++stateRevision);
      };
    }
    const supported = () => ({ experimental: {
      'crewx/htmlViewerBinding': { version: 1 },
      'crewx/captureViewportV2': { version: 2, transport: 'electron', permission: 'none' },
      'crewx/draftAppend': { version: 1 },
    } });
    const bindingCalls = (method: string): string[] => hostState.bindingCalls.filter(call => call === method);
    const commits = (): string[] => bindingCalls(COMMIT);
    const documentReads = (): ToolRequest[] => hostState.calls.filter(call => call.name === ACTION_TOOL && call.arguments.actionId === 'readDocument');
    const errorText = (): string | null => document.querySelector('#error-message')!.textContent;
    const errorHidden = (): boolean => document.querySelector<HTMLElement>('#error')!.hidden;
    const retryButton = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>('#retry-open')!;
    const titleText = (): string | null => document.querySelector('#selected-title')!.textContent;
    const candidates = (): NodeListOf<HTMLIFrameElement> => document.querySelectorAll<HTMLIFrameElement>('iframe.viewer-candidate');
    const draftValue = (): string => document.querySelector<HTMLTextAreaElement>('.ae-desc textarea')!.value;
    const addToChat = (): HTMLButtonElement | undefined => document.querySelector('.annotation-editor')
      ? document.querySelector<HTMLButtonElement>('#menu-transfer')! : undefined;
    function typeDraft(text: string): void {
      const box = document.querySelector<HTMLTextAreaElement>('.ae-desc textarea')!;
      box.value = text; box.dispatchEvent(new Event('input', { bubbles: true }));
    }
    // The architecture document, opened with a native discard so that drafts of it can be replaced.
    async function open(): Promise<void> {
      answerStateActions();
      hostState.capabilities = supported(); host.onhostcontextchanged?.({ locale: 'en' });
      hostState.openResponse = { structuredContent: { documentUrl: ARCH_URL } };
      emitProjection(host, nativeProjection(ARCH_ID, 7));
      await settleUi();
    }
    // The person picks a listed document: the list is open, and the entry is clicked. `pick` keeps whatever the Host answers the read with.
    async function pick(index: number): Promise<void> {
      document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
      document.querySelectorAll<HTMLButtonElement>('.document-button')[index]!.click();
      await settleUi();
    }
    async function choose(index: number, url: string): Promise<void> {
      hostState.openResponse = { structuredContent: { documentUrl: url } };
      await pick(index);
    }

    it.each([['silent', 3_500], ['no-load', 15_500]] as const)('a candidate that does not answer in time (%s) fails its open: the shown document, its title and drafts stay, nothing is committed, and Retry shows the chosen one', async (mode, elapsed) => {
      await open();
      typeDraft('kept draft');
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      hostState.candidateAnswer = mode;
      await choose(1, WIRE_URL);
      expect(candidates()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(elapsed);
      await settleUi();
      expect(candidates()).toHaveLength(0);
      expect(frameDocument()).toBe('architecture.html');
      expect(titleText()).toBe('아키텍처.HTML');
      expect(draftValue()).toBe('kept draft');
      expect(errorText()).toBe(CANDIDATE_FAILED);
      expect(retryButton().hidden).toBe(false);
      expect(commits()).toHaveLength(1);
      expect(hostState.bindingCalls.at(-1)).toBe(RELEASE);
      expect(addToChat()!.disabled).toBe(true);
      // Retry asks the discard again, because the failed open withdrew its confirmation, and then shows the chosen document.
      hostState.candidateAnswer = 'ready';
      retryButton().click();
      await settleUi();
      expect(confirmations).toBe(2);
      expect(frameDocument()).toBe('wireframe.html');
      expect(titleText()).toBe('Wireframe.html');
      expect(commits()).toHaveLength(2);
      expect(errorHidden()).toBe(true);
      vi.useRealTimers();
    });

    it('a newer open supersedes a candidate that has not answered: the superseded one ends at once, and the newer open alone sets the view', async () => {
      await open();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      hostState.candidateAnswer = 'silent';
      await choose(1, WIRE_URL);
      expect(candidates()).toHaveLength(1);
      hostState.candidateAnswer = 'ready';
      hostState.openResponse = { structuredContent: { documentUrl: LINKED_URL } };
      emitProjection(host, makeResult(LINKED_ID, 9, null, 'linked.html'));
      await settleUi();
      expect(frameDocument()).toBe('linked.html');
      // The silent candidate's deadlines pass with nothing left to report: no failure, no retry, and no candidate of its own.
      await vi.advanceTimersByTimeAsync(20_000);
      await settleUi();
      expect(candidates()).toHaveLength(0);
      expect(frameDocument()).toBe('linked.html');
      expect(errorText()).not.toBe(CANDIDATE_FAILED);
      expect(retryButton().hidden).toBe(true);
      expect(commits()).toHaveLength(2);
      vi.useRealTimers();
    });

    it('a begin answered after the scope changed is released at once: it binds nothing, and no candidate is made', async () => {
      await open();
      let release!: () => void;
      hostState.bindingHold = { method: BEGIN, gate: new Promise<void>(resolve => { release = resolve; }) };
      await choose(1, WIRE_URL);
      expect(hostState.bindingCalls.at(-1)).toBe(RELEASE);
      host.ontoolinput?.({ arguments: { workspace: 'another-workspace', threadId: THREAD_ID, instanceId: INSTANCE_ID } });
      await settleUi();
      release();
      await settleUi();
      expect(hostState.bindingCalls.slice(-2)).toEqual([BEGIN, RELEASE]);
      expect(commits()).toHaveLength(1);
      expect(candidates()).toHaveLength(0);
      expect(frameDocument()).toBeNull();
    });

    it('a commit answered after the view was released is not kept: the screen holds no view, and no error is shown for it', async () => {
      await open();
      let release!: () => void;
      hostState.bindingHold = { method: COMMIT, gate: new Promise<void>(resolve => { release = resolve; }) };
      await choose(1, WIRE_URL);
      expect(frameDocument()).toBe('wireframe.html');
      host.ontoolinput?.({ arguments: { workspace: 'another-workspace', threadId: THREAD_ID, instanceId: INSTANCE_ID } });
      await settleUi();
      release();
      await settleUi();
      expect(hostState.bindingCalls.slice(-2)).toEqual([RELEASE, COMMIT]);
      expect(retryButton().hidden).toBe(true);
      expect(addToChat()).toBeUndefined();
    });

    it('a document read answered after a newer choice is dropped: nothing it read is shown, and its candidate is never made', async () => {
      await open();
      const late = deferredOpen();
      hostState.openResponse = late.promise;
      document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
      document.querySelectorAll<HTMLButtonElement>('.document-button')[1]!.click();
      await settleUi();
      // The person chooses the linked document while the wireframe is still being read. Reads run one at a time, so it waits.
      hostState.openResponse = { structuredContent: { documentUrl: LINKED_URL } };
      emitProjection(host, makeResult(LINKED_ID, 9, null, 'linked.html'));
      await settleUi();
      late.resolve({ structuredContent: { documentUrl: WIRE_URL } });
      await settleUi();
      expect(frameDocument()).toBe('linked.html');
      expect(candidates()).toHaveLength(0);
      expect(commits()).toHaveLength(2);
    });

    it('a failed replacement withdraws its consent: Retry asks again, and a declined discard keeps the newer drafts and the document', async () => {
      await open();
      typeDraft('draft A');
      hostState.openResponse = { isError: true };
      await pick(1);
      expect(confirmations).toBe(1);
      expect(frameDocument()).toBe('architecture.html');
      expect(errorText()).toBe(REFRESH_FAILED);
      expect(retryButton().hidden).toBe(false);
      // An edit after the first confirmation is not covered by it.
      typeDraft('draft A, edited');
      const reads = documentReads().length;
      decision = false;
      retryButton().click();
      await settleUi();
      expect(confirmations).toBe(2);
      expect(documentReads()).toHaveLength(reads);
      expect(frameDocument()).toBe('architecture.html');
      expect(draftValue()).toBe('draft A, edited');
      // The person chooses again and confirms: the document replaces the drafts it was confirmed for.
      decision = true;
      await choose(1, WIRE_URL);
      expect(confirmations).toBe(3);
      expect(frameDocument()).toBe('wireframe.html');
      expect(commits()).toHaveLength(2);
    });

    it('a Retry after a failed replacement succeeds with one confirmation, and replaces the drafts it confirmed', async () => {
      await open();
      typeDraft('draft to discard');
      hostState.openResponse = { isError: true };
      await pick(1);
      hostState.openResponse = { structuredContent: { documentUrl: WIRE_URL } };
      retryButton().click();
      await settleUi();
      expect(confirmations).toBe(2);
      expect(frameDocument()).toBe('wireframe.html');
      expect(errorHidden()).toBe(true);
      expect(draftValue()).toBe('');
    });

    it('drafts changed while the replacement was opening are not replaced: the refusal offers Retry, which asks again', async () => {
      await open();
      typeDraft('draft A');
      const late = deferredOpen();
      hostState.openResponse = late.promise;
      document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
      document.querySelectorAll<HTMLButtonElement>('.document-button')[1]!.click();
      await settleUi();
      expect(confirmations).toBe(1);
      typeDraft('draft A, changed while opening');
      late.resolve({ structuredContent: { documentUrl: WIRE_URL } });
      await settleUi();
      expect(frameDocument()).toBe('architecture.html');
      expect(candidates()).toHaveLength(0);
      expect(errorText()).toBe(DRAFTS_CHANGED);
      expect(retryButton().hidden).toBe(false);
      expect(draftValue()).toBe('draft A, changed while opening');
      hostState.openResponse = { structuredContent: { documentUrl: WIRE_URL } };
      retryButton().click();
      await settleUi();
      expect(confirmations).toBe(2);
      expect(frameDocument()).toBe('wireframe.html');
    });

    it('the shown frame loading again by itself ends its view: the drafts stay, and Retry connects the frame again', async () => {
      await open();
      typeDraft('kept draft');
      liveFrame().dispatchEvent(new Event('load'));
      await settleUi();
      expect(frameDocument()).toBe('architecture.html');
      expect(hostState.bindingCalls.at(-1)).toBe(RELEASE);
      expect(draftValue()).toBe('kept draft');
      expect(errorText()).toBe(RELOADED);
      expect(retryButton().hidden).toBe(false);
      expect(addToChat()!.disabled).toBe(true);
      retryButton().click();
      await settleUi();
      expect(commits()).toHaveLength(2);
      expect(frameDocument()).toBe('architecture.html');
      expect(draftValue()).toBe('kept draft');
      expect(errorHidden()).toBe(true);
    });

    it('a dirty scope change releases the view and withdraws the candidate, the drafts stay, and the same scope asks for Retry', async () => {
      await open();
      typeDraft('kept draft');
      host.ontoolinput?.({ arguments: { workspace: 'another-workspace', threadId: THREAD_ID, instanceId: INSTANCE_ID } });
      await settleUi();
      expect(hostState.bindingCalls.at(-1)).toBe(RELEASE);
      expect(frameDocument()).toBe('architecture.html');
      expect(draftValue()).toBe('kept draft');
      expect(addToChat()!.disabled).toBe(true);
      host.ontoolinput?.({ arguments: { workspace: WORKSPACE, threadId: THREAD_ID, instanceId: INSTANCE_ID } });
      await settleUi();
      expect(errorText()).toBe(NOT_CONNECTED);
      expect(retryButton().hidden).toBe(false);
      retryButton().click();
      await settleUi();
      expect(commits()).toHaveLength(2);
      expect(draftValue()).toBe('kept draft');
    });
  });

  it('shows the document without a linked file that cannot be read, and says how many could not be read', async () => {
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}linked.html` } };
    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    const srcdoc = document.querySelector<HTMLIFrameElement>('#viewer-frame')!.getAttribute('srcdoc') ?? '';
    expect(frameDocument()).toBe('linked.html');
    expect(srcdoc).toContain('Content-Security-Policy');
    expect(srcdoc).not.toContain('_missing.css');
    expect(document.querySelector<HTMLElement>('#error-message')!.textContent).toBe('1 linked file(s) could not be read, so the view may differ from the file.');
  });

  it('names a document folder that is not listed, so a wrong roots file is never a quietly shorter list', async () => {
    hostState.listResponse = {
      structuredContent: {
        documents: fixtureDocuments,
        roots: [
          { root: 'docs/wireframe', group: 'wireframe', status: 'ok' },
          { root: 'docs/prototypes', group: 'wireframe', status: 'missing' },
        ],
      },
    };
    emitProjection(host, makeResult());
    await settleUi();
    expect(document.querySelectorAll('.document-button')).toHaveLength(2);
    expect(document.querySelector<HTMLElement>('#error-message')!.textContent).toBe('Some document folders are not listed: docs/prototypes (missing).');
  });

  it('reads one document at a time, so the next read is sent only after the pending one has settled', async () => {
    const pendingA = deferredOpen();
    hostState.openResponse = pendingA.promise;
    emitProjection(host, makeResult('doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0'));
    await settleUi();
    hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}wireframe.html` } };
    host.ontoolresult?.(makeResult('doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0', 8));
    await settleUi();
    // The App answers a second action with ACTION_IN_FLIGHT while one runs, so the screen waits its turn.
    expect(hostState.calls.filter((call) => isOpenCall(call))).toHaveLength(1);
    pendingA.resolve({ structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } });
    await settleUi();
    expect(hostState.calls.filter((call) => isOpenCall(call))).toHaveLength(2);
    expect(shownDocument(document.querySelector<HTMLIFrameElement>('#viewer-frame'))).toBe('wireframe.html');
  });

  describe('feedback summary publisher in the screen', () => {
    const NOTE_TOKEN = 'NOTE-CANARY-7731';
    const DESCRIPTION_TOKEN = 'DESCRIPTION-CANARY-7731';
    const DOCUMENT_A = 'doc_a1c0a1c0a1c0a1c0a1c0a1c0a1c0a1c0';
    const DOCUMENT_B = 'doc_b2e0b2e0b2e0b2e0b2e0b2e0b2e0b2e0';
    // The fake producer. The bridge posts probes, watches and samples to the frame; these answers are what a loaded, visible page sends
    // back. A test controls the scroll, the width and whether readings keep arriving.
    let feedbackSeq = 9_000;
    let heartbeat = true;
    let scrollY = 0;
    let viewWidth = 800;
    let viewHeight = 600;
    const answered = new WeakSet<object>();
    // Anchors in document coordinates, so a scroll moves them in the viewport as a page does.
    const anchorsDoc = new Map<string, { x: number; y: number; width: number; height: number }>();
    const published = (): Array<Record<string, unknown>> => hostState.contextWrites.map(write => write.structuredContent ?? {});
    const lastPublished = (): Record<string, unknown> => published().at(-1)!;
    const counted = (payload: Record<string, unknown>) => payload.counts as { drawings: number; notes: number; byKind: Record<string, number> };
    const button = (label: string): HTMLButtonElement => Array.from(document.querySelectorAll<HTMLButtonElement>('.annotation-editor button'))
      .find(item => item.getAttribute('aria-label') === label || item.textContent?.trim() === label)!;
    // The bar is the only tool surface now: Sticky note enters place mode, Escape returns to reading.
    const selectTool = (value: 'pen' | 'note' | 'read'): void => {
      if (value === 'note') document.querySelector<HTMLButtonElement>('#bar-note')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      else if (value === 'read') document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    };
    const openBarMenu = (): void => { document.querySelector<HTMLButtonElement>('#bar-more')!.click(); };
    const undo = (): void => {
      document.querySelector<HTMLElement>('.annotation-editor')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
    };
    const redo = (): void => {
      document.querySelector<HTMLElement>('.annotation-editor')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    };
    const addToChat = (): void => { openBarMenu(); document.querySelector<HTMLButtonElement>('#menu-transfer')!.click(); };
    async function addNoteAt(x = 420, y = 150): Promise<void> {
      selectTool('note');
      pointer('pointerdown', x, y);
      await runFor(MARK_COALESCE_MS * 2);
      typeNote(NOTE_TOKEN);
      button('Done').click();
      await runFor(MARK_COALESCE_MS * 2);
    }
    const capabilities = (): Record<string, unknown> => hostState.capabilities as Record<string, unknown>;

    function identityNow(): Record<string, unknown> | null {
      const init = candidateSessions.get(liveFrame())?.posts.filter(post => post.type === 'init').at(-1);
      const epoch = /"documentEpoch":"([0-9a-f]{32})"/u.exec(liveFrame().getAttribute('srcdoc') ?? '')?.[1];
      if (!init || !epoch) return null;
      return { namespace: init.namespace, version: init.version, documentId: init.documentId, sessionId: init.sessionId,
        generation: init.generation, documentEpoch: epoch };
    }
    function deliver(data: Record<string, unknown>): void {
      window.dispatchEvent(new MessageEvent('message', { source: liveFrame().contentWindow, data }));
    }
    // The producer's reading of the page now: the viewport, and every anchor it holds at its scrolled place.
    function currentSample(): Record<string, unknown> {
      feedbackSeq += 1;
      const anchors = [...anchorsDoc].map(([anchorId, rect]) => ({ anchorId, rect: { x: rect.x, y: rect.y - scrollY, width: rect.width, height: rect.height }, status: 'placed', reason: null }));
      return { seq: feedbackSeq, layoutEpoch: 1,
        viewport: { width: viewWidth, height: viewHeight, scrollX: 0, scrollY, scrollWidth: viewWidth, scrollHeight: 3000 }, anchors };
    }
    function sampleNow(): void {
      const id = identityNow();
      if (!id) return;
      deliver({ ...id, type: 'sample', ...currentSample() });
    }
    function answerBridge(): void {
      const session = candidateSessions.get(liveFrame()), id = identityNow();
      if (!session || !id) return;
      for (const post of session.posts) {
        if (answered.has(post)) continue;
        answered.add(post);
        if (post.type === 'probe') {
          const bounds = post.bounds as { x: number; y: number; width: number; height: number };
          const anchorId = `anchor-${String(post.requestId)}`;
          anchorsDoc.set(anchorId, { x: bounds.x, y: bounds.y + scrollY, width: bounds.width, height: bounds.height });
          feedbackSeq += 1;
          deliver({ ...id, type: 'probe-result', requestId: post.requestId, seq: feedbackSeq, anchorId, rect: bounds, status: 'placed', reason: null });
        } else if (post.type === 'watch') {
          deliver({ ...id, type: 'watch-result', requestId: post.requestId, status: 'accepted', reason: null });
          sampleNow();
        } else if (post.type === 'freeze') {
          // A valid freeze of the current reading: the capture is taken against this exact sample.
          deliver({ ...id, type: 'frozen', requestId: post.requestId, freezeId: post.freezeId, valid: true, reason: null, expiresInMs: 10_000,
            sample: currentSample() });
        }
      }
    }
    // Readings every 250 ms while the heartbeat runs, as the producer sends them. Each step answers what the bridge asked.
    async function runFor(ms: number): Promise<void> {
      for (let elapsed = 0; elapsed < ms; elapsed += 50) {
        answerBridge();
        if (heartbeat && elapsed % 250 === 0) sampleNow();
        await vi.advanceTimersByTimeAsync(50);
      }
      answerBridge();
    }
    function prepareStage(): void {
      const stage = document.querySelector<HTMLElement>('.ae-stage')!;
      vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} } as DOMRect);
      stage.setPointerCapture = vi.fn(); stage.hasPointerCapture = vi.fn(() => true); stage.releasePointerCapture = vi.fn();
    }
    function pointer(type: 'pointerdown' | 'pointermove' | 'pointerup', x: number, y: number): void {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
      Object.defineProperty(event, 'pointerId', { value: 1 });
      document.querySelector<HTMLElement>('.ae-stage')!.dispatchEvent(event);
    }
    function typeNote(text: string): void {
      const box = document.querySelector<HTMLTextAreaElement>('.annotation-editor .ae-editor textarea')!;
      box.value = text; box.dispatchEvent(new Event('input', { bubbles: true }));
    }
    // A document is open and drawable. The model context is advertised only now, so the first state is the ready publish.
    async function openPublishing(): Promise<void> {
      await loadForAnnotation();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      prepareStage();
      hostState.capabilities = { ...capabilities(), updateModelContext: {} };
      host.onhostcontextchanged?.({ locale: 'en' });
      await runFor(MARK_COALESCE_MS + 100);
    }

    it('publishes the first state once the Host can take it, even with zero marks, and nothing before that', async () => {
      await loadForAnnotation();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      prepareStage();
      await runFor(3_000);
      expect(published()).toHaveLength(0);
      hostState.capabilities = { ...capabilities(), updateModelContext: {} };
      host.onhostcontextchanged?.({ locale: 'en' });
      await runFor(MARK_COALESCE_MS + 100);
      expect(published()).toHaveLength(1);
      expect(lastPublished()).toMatchObject({ schema: 'html-viewer-feedback/v1', documentId: DOCUMENT_A, open: true, measured: true,
        counts: { drawings: 0, notes: 0 }, placement: { visible: 0, total: 0 }, unfinishedInput: false });
      // Readings keep arriving with nothing to report: the timestamp moves, the summary does not, and nothing is sent again.
      await runFor(60_000);
      expect(published()).toHaveLength(1);
    });

    it('a sticky note is one note; stored ink is never counted, and an unfinished note is flagged without its text', async () => {
      await openPublishing();
      selectTool('note');
      pointer('pointerdown', 420, 150);
      await runFor(MARK_COALESCE_MS * 2);
      expect(counted(lastPublished()).notes).toBe(0);
      expect(lastPublished()).toMatchObject({ unfinishedInput: true });
      typeNote(NOTE_TOKEN);
      await runFor(MARK_COALESCE_MS * 2);
      expect(lastPublished()).toMatchObject({ unfinishedInput: true });
      button('Done').click();
      await runFor(MARK_COALESCE_MS * 2);
      expect(counted(lastPublished()).notes).toBe(1);
      expect(counted(lastPublished()).drawings).toBe(0);
      expect(lastPublished().placement).toMatchObject({ visible: 1, total: 1 });
      expect(lastPublished()).toMatchObject({ unfinishedInput: false });
      expect(JSON.stringify(published())).not.toContain(NOTE_TOKEN);
    });

    it('undo and redo change the note counts, and hiding the marks changes nothing that is sent', async () => {
      await openPublishing();
      await addNoteAt();
      expect(counted(lastPublished()).notes).toBe(1);
      const before = published().length;
      openBarMenu();
      document.querySelector<HTMLButtonElement>('#menu-marks')!.click();
      await runFor(MARK_COALESCE_MS * 4);
      expect(published()).toHaveLength(before);
      openBarMenu();
      document.querySelector<HTMLButtonElement>('#menu-marks')!.click();
      undo();
      await runFor(MARK_COALESCE_MS * 2);
      expect(counted(lastPublished()).notes).toBe(0);
      redo();
      await runFor(MARK_COALESCE_MS * 2);
      expect(counted(lastPublished()).notes).toBe(1);
    });

    it('folding and unfolding a sticky note changes nothing that is sent, and its note stays counted', async () => {
      await openPublishing();
      await addNoteAt();
      expect(counted(lastPublished()).notes).toBe(1);
      const before = published().length;
      button('Fold sticky note 1').click();
      await runFor(MARK_COALESCE_MS * 4);
      document.querySelector<HTMLElement>('[data-pin-note="n1"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      await runFor(MARK_COALESCE_MS * 4);
      expect(published()).toHaveLength(before);
      expect(counted(lastPublished()).notes).toBe(1);
    });

    it('deleting a sticky note drops the count, and undo restores it', async () => {
      await openPublishing();
      await addNoteAt();
      button('Actions for sticky note 1').click();
      button('Delete').click();
      await runFor(MARK_COALESCE_MS * 2);
      expect(counted(lastPublished()).notes).toBe(0);
      expect(lastPublished()).toMatchObject({ placement: { total: 0 } });
      undo();
      await runFor(MARK_COALESCE_MS * 2);
      expect(counted(lastPublished()).notes).toBe(1);
    });

    it('a scroll or a resize moves the note to its new region, and publishes at most once every two seconds', async () => {
      await openPublishing();
      await addNoteAt(420, 300);
      expect(lastPublished().regions).toEqual([{ region: 'middle-center', drawings: 0, notes: 1 }]);
      scrollY = 120;
      sampleNow();
      const beforeScroll = published().length;
      await runFor(500);
      expect(published()).toHaveLength(beforeScroll);
      await runFor(2_000);
      expect(lastPublished().regions).toEqual([{ region: 'top-center', drawings: 0, notes: 1 }]);
      viewWidth = 600;
      sampleNow();
      await runFor(2_100);
      expect(lastPublished().regions).toEqual([{ region: 'top-right', drawings: 0, notes: 1 }]);
    });

    it('a view whose readings stop is unknown placement, and it is measured again when readings resume', async () => {
      await openPublishing();
      await addNoteAt();
      expect(lastPublished()).toMatchObject({ measured: true });
      heartbeat = false;
      await runFor(FRESHNESS_MS + MARK_COALESCE_MS + 300);
      expect(lastPublished()).toMatchObject({ measured: false, placement: { uncertain: 1, visible: 0, total: 1 } });
      expect(counted(lastPublished()).notes).toBe(1);
      heartbeat = true;
      await runFor(MARK_COALESCE_MS + 300);
      expect(lastPublished()).toMatchObject({ measured: true, placement: { visible: 1 } });
    });

    it('replacing the document publishes the new one, and the replaced document is never published after it', async () => {
      await openPublishing();
      await addNoteAt();
      // The note makes the document dirty, so replacing it asks the native confirmation first.
      const projection = makeResult(DOCUMENT_A, 9);
      projection.structuredContent!.buttons = [{ id: 'confirmDiscard', label: 'Discard annotations?', enabled: true, confirmation: 'native' }];
      emitProjection(host, projection);
      await settleUi();
      hostState.actionHandler = async request => request.arguments.actionId === 'confirmDiscard'
        ? makeResult(DOCUMENT_A, 10)
        : makeResult(DOCUMENT_B, 11);
      document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
      document.querySelectorAll<HTMLButtonElement>('.document-button')[1]!.click();
      await settleUi();
      await runFor(MARK_COALESCE_MS * 3);
      const firstReplacement = published().findIndex(payload => payload.documentId === DOCUMENT_B);
      expect(firstReplacement).toBeGreaterThan(-1);
      expect(counted(lastPublished()).drawings).toBe(0);
      expect(published().slice(firstReplacement).some(payload => payload.documentId === DOCUMENT_A)).toBe(false);
    });

    it('clearing the document publishes a closed envelope that names no document and no counts', async () => {
      await openPublishing();
      hostState.actionResponse = makeResult(null, 12);
      document.querySelector<HTMLButtonElement>('#clear')!.click();
      await settleUi();
      await runFor(MARK_COALESCE_MS * 2);
      expect(lastPublished()).toMatchObject({ schema: 'html-viewer-feedback/v1', open: false, measured: false });
      expect('counts' in lastPublished()).toBe(false);
      expect('documentId' in lastPublished()).toBe(false);
    });

    it('teardown clears a summary the Host holds, once, and nothing is published after it', async () => {
      await openPublishing();
      expect(lastPublished()).toMatchObject({ open: true });
      await host.onteardown?.();
      expect(lastPublished()).toMatchObject({ open: false, measured: false });
      expect('counts' in lastPublished()).toBe(false);
      const count = published().length;
      await runFor(MARK_COALESCE_MS * 10);
      expect(published()).toHaveLength(count);
    });

    it('without model-context support the screen still places notes, and sends nothing', async () => {
      await loadForAnnotation();
      host.onhostcontextchanged?.({ locale: 'en' });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      prepareStage();
      await runFor(MARK_COALESCE_MS);
      await addNoteAt();
      await runFor(MARK_COALESCE_MS * 4);
      expect(hostState.contextWrites).toHaveLength(0);
      expect(document.querySelector<HTMLButtonElement>('#bar-note')!.disabled).toBe(false);
      expect(document.querySelector<HTMLElement>('.annotation-editor')!.querySelectorAll('.ae-paper')).toHaveLength(1);
    });

    it('the collapsed toggle carries the note count, and N still starts placement while collapsed and Esc returns focus to the toggle', async () => {
      await loadForAnnotation();
      host.onhostcontextchanged?.({ locale: 'en' });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      prepareStage();
      await runFor(MARK_COALESCE_MS);
      const toggle = document.querySelector<HTMLButtonElement>('#bar-toggle')!;
      const badge = document.querySelector<HTMLElement>('#bar-mini-badge')!;
      expect(badge.hidden).toBe(true);
      await addNoteAt();
      await runFor(MARK_COALESCE_MS * 4);
      toggle.click();
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(badge.hidden).toBe(false);
      expect(badge.textContent).toBe('1');
      expect(toggle.getAttribute('aria-label')).toBe('Expand toolbar · 1 sticky note');
      // The stage is used here because earlier mounts of this file leave document listeners that would take a body-level key first.
      document.querySelector<HTMLElement>('.annotation-editor .ae-stage')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true, cancelable: true }));
      expect(document.querySelector<HTMLElement>('.annotation-editor')!.dataset.placing).toBe('on');
      // N works while the bar is collapsed (placement starts); the hint text itself is covered by annotation-ui.test.
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await runFor(MARK_COALESCE_MS * 2);
      expect(document.activeElement).toBe(toggle);
      toggle.click();
      expect(toggle.getAttribute('aria-label')).toBe('Collapse toolbar');
    });

    it('a refused write leaves the marks and the note draft alone, is retried with a growing wait, and is sent again on reconnect', async () => {
      hostState.contextMode = 'refuse';
      await openPublishing();
      selectTool('note');
      pointer('pointerdown', 420, 150);
      typeNote(NOTE_TOKEN);
      await runFor(60_000);
      expect(hostState.contextWrites.length).toBeGreaterThan(1);
      expect(hostState.contextWrites.length).toBeLessThan(12);
      expect(document.querySelector<HTMLElement>('#error-message')!.textContent ?? '').not.toContain('HOST_REFUSED');
      expect(document.querySelector<HTMLTextAreaElement>('.annotation-editor .ae-editor textarea')!.value).toBe(NOTE_TOKEN);
      hostState.contextMode = 'accept';
      host.onhostcontextchanged?.({ locale: 'en' });
      await runFor(MARK_COALESCE_MS + 100);
      expect(lastPublished()).toMatchObject({ unfinishedInput: true, counts: { notes: 0 } });
    });

    it('the payload carries counts and bounded placement only: no note or description text, no image, no append and no acknowledgement', async () => {
      await openPublishing();
      selectTool('note');
      pointer('pointerdown', 420, 150);
      await runFor(MARK_COALESCE_MS * 2);
      typeNote(NOTE_TOKEN);
      button('Done').click();
      const description = document.querySelector<HTMLTextAreaElement>('.ae-desc textarea')!;
      description.value = DESCRIPTION_TOKEN; description.dispatchEvent(new Event('input', { bubbles: true }));
      button('Apply').click();
      await runFor(MARK_COALESCE_MS * 3);
      const bodies = JSON.stringify(published());
      expect(bodies).not.toContain(NOTE_TOKEN);
      expect(bodies).not.toContain(DESCRIPTION_TOKEN);
      for (const write of hostState.contextWrites) {
        expect(new TextEncoder().encode(JSON.stringify(write.structuredContent)).byteLength).toBeLessThanOrEqual(2_048);
      }
      expect(lastPublished()).toMatchObject({ counts: { notes: 1, descriptionPresent: true }, unfinishedInput: false });
      expect(hostState.calls.map(call => call.name).filter(name => /crewx-(append|capture)/u.test(name))).toEqual([]);
    });

    it('while a write is in flight only one is outstanding, and the newest state follows the one that settles', async () => {
      hostState.contextMode = 'hold';
      await openPublishing();
      expect(hostState.contextWrites).toHaveLength(1);
      await addNoteAt(300, 300);
      await runFor(MARK_COALESCE_MS * 4);
      await addNoteAt(500, 300);
      await runFor(MARK_COALESCE_MS * 4);
      expect(hostState.contextWrites).toHaveLength(1);
      hostState.contextMode = 'accept';
      hostState.contextSettlers.shift()!(true);
      await runFor(MARK_COALESCE_MS * 2);
      expect(hostState.contextWrites).toHaveLength(2);
      expect(lastPublished()).toMatchObject({ counts: { notes: 2 } });
    });

    // The agent's read-only capture, through the tool the screen registered. The fake export has the exporter's shape and the frame's
    // real pixel size in its PNG header. The real exporter needs a canvas, so it is checked in a browser, not here.
    describe('notes and work folders', () => {
      const IN_PLACE = `doc_${'3'.repeat(32)}`;
      const inPlace = { id: IN_PLACE, name: '아키텍처.HTML', title: 'Folder copy', location: '', group: 'architecture', bytes: 1,
        changed: true, originalNewer: false };
      let revision = 20;
      const answer = (result: unknown): ViewerResult => ({ structuredContent: { result } });
      const settle = async (): Promise<void> => {
        for (let round = 0; round < 4; round += 1) { await settleUi(); await runFor(MARK_COALESCE_MS); }
      };
      const reads = (): number => hostState.calls.filter(isOpenCall).length;
      const notes = (): number => document.querySelectorAll('.annotation-editor .ae-paper').length;
      async function agentSelects(documentId: string): Promise<void> {
        revision += 1;
        emitProjection(host, makeResult(documentId, revision));
        await settle();
      }

      beforeEach(() => {
        hostState.placeHandler = (input) => {
          if (input.place) return answer({ place: 'task', status: 'ok', sharedChanged: false, documents: [{ ...inPlace, relativeName: inPlace.name }] });
          if (input.documentId) return answer({ documentId: input.documentId, gone: false, place: 'task', relativeName: inPlace.name });
          if (input.changesOf) return answer({ folders: [{ place: 'task', status: 'ok', sharedChanged: false, documents: [inPlace] }] });
          return answer({ folders: [{ place: 'task', branch: null, detached: false, updatedAt: Date.now() }] });
        };
        hostState.actionHandler = async (request) => {
          const input = request.arguments.input as { documentId?: string; documentName?: string; relativeName?: string };
          revision += 1;
          return request.arguments.actionId === 'openWorkDocument'
            ? makeResult(IN_PLACE, revision, null, input.relativeName ?? null)
            : makeResult(input.documentId ?? null, revision, null, input.documentName ?? null);
        };
      });

      it('keeps the screen and the notes when the noted document is selected again, and reads it on refresh', async () => {
        await openPublishing();
        await addNoteAt();
        const before = reads();
        await agentSelects(DOCUMENT_A);
        await agentSelects(DOCUMENT_A);
        expect(reads()).toBe(before);
        expect(notes()).toBe(1);
        expect(document.body.textContent).toContain('The file has changed');
        const refresh = document.querySelector<HTMLButtonElement>('#retry-open')!;
        expect(refresh.hidden).toBe(false);
        expect(refresh.textContent).toBe('Refresh');
        refresh.click();
        await settle();
        expect(reads()).toBe(before + 1);
        expect(notes()).toBe(1);
      });

      it('says the file changed after an open that was running when it was selected again, with notes written meanwhile', async () => {
        await openPublishing();
        const opened = hostState.openResponse as ViewerResult;
        let release!: () => void;
        hostState.openResponse = new Promise<ViewerResult>((resolve) => { release = () => resolve(opened); });
        const before = reads();
        await agentSelects(DOCUMENT_A);
        expect(document.querySelector('#refresh')!.getAttribute('aria-label')).toBe('Loading…');
        await addNoteAt();
        await agentSelects(DOCUMENT_A);
        release();
        await settle();
        expect(reads()).toBe(before + 1);
        expect(notes()).toBe(1);
        expect(document.body.textContent).toContain('The file has changed');
        expect(document.querySelector<HTMLButtonElement>('#retry-open')!.textContent).toBe('Refresh');
      });

      const unsaved = (): boolean | undefined => (hostState.notifications as Array<{ method: string; params: { dirty: boolean } }>)
        .filter((notification) => notification.method === 'ui/notifications/crewx-draft-state').at(-1)?.params.dirty;

      it.each([['while it is on screen', false], ['after the person went back to the original', true]])(
        'says how many notes a removed folder held, and stops calling them unsaved, %s', async (_, left) => {
          let gone = false;
          const before = hostState.placeHandler!;
          hostState.placeHandler = (input) => {
            if (!gone) return before(input);
            if (input.documentId) return answer({ documentId: input.documentId, gone: true, place: null, originalRelativeName: 'none.html' });
            return answer({ folders: [] });
          };
          await openPublishing();
          await agentSelects(IN_PLACE);
          prepareStage();
          await addNoteAt();
          if (left) {
            document.querySelector<HTMLButtonElement>('#place-main')!.click();
            await settle();
          }
          expect(unsaved()).toBe(true);
          gone = true;
          // The picker lists the folders again and finds this one removed.
          document.querySelector<HTMLButtonElement>(left ? '#place-main' : '#place-folder')!.click();
          await settle();
          expect(document.body.textContent).toContain('Sticky notes on its documents that can no longer be opened: 1.');
          expect(unsaved()).toBe(false);
        });

      it('writes a note on an original after the App program was refused', async () => {
        hostState.placeHandler = () => ({ isError: true, content: [{ type: 'text', text: 'CAPABILITY_DENIED' }] });
        await openPublishing();
        await addNoteAt();
        expect(notes()).toBe(1);
        expect(unsaved()).toBe(true);
      });

      it('hands finished notes to setOpenNotes, but keeps an unfinished note out of the handoff and model context', async () => {
        await openPublishing();
        const handoffs = (): Array<Record<string, unknown>> => hostState.calls
          .filter((call) => call.arguments.actionId === 'setOpenNotes')
          .map((call) => call.arguments.input as Record<string, unknown>);
        const before = handoffs().length;
        selectTool('note');
        pointer('pointerdown', 420, 150);
        await runFor(MARK_COALESCE_MS * 2);
        typeNote(NOTE_TOKEN);
        await runFor(MARK_COALESCE_MS * 2);
        expect(handoffs()).toHaveLength(before);
        expect(JSON.stringify(published())).not.toContain(NOTE_TOKEN);
        button('Done').click();
        await runFor(MARK_COALESCE_MS * 2);
        await settle();
        expect(handoffs().at(-1)).toMatchObject({ documentId: DOCUMENT_A, place: '', status: 'ready',
          notes: [{ number: 1, text: NOTE_TOKEN }] });
        expect(handoffs().at(-1)?.['documentVersion']).toMatch(/^sha256:[0-9a-f]{64}$/u);
        expect(JSON.stringify(published())).not.toContain(NOTE_TOKEN);
      });

      it('queues the finished-note handoff behind an in-flight document read and returns the new note', async () => {
        await openPublishing();
        const handoffs = (): Array<Record<string, unknown>> => hostState.calls
          .filter((call) => call.arguments.actionId === 'setOpenNotes')
          .map((call) => call.arguments.input as Record<string, unknown>);
        const before = handoffs().length;
        const heldRead = deferredOpen();
        let readPending = false;
        hostState.openResponse = { structuredContent: { documentUrl: `${FIXTURE_BASE_URL}architecture.html` } };
        hostState.readHandler = async (request) => {
          if (request.arguments.actionId !== 'readDocument') {
            const input = request.arguments.input as { version: string; items: BatchItemInput[] };
            return assetBatchAnswer(input.version, input.items.map((item) => ({ reference: item.reference, status: 'error', errorCode: 'ASSET_NOT_FOUND' })));
          }
          readPending = true;
          await heldRead.promise;
          readPending = false;
          return documentRead(await hostState.openResponse, request.arguments.input as { offset: number; version: string }, request._meta);
        };
        hostState.noteHandler = async () => (readPending
          ? { isError: true, content: [{ type: 'text', text: 'ACTION_IN_FLIGHT' }] }
          : { structuredContent: { result: { accepted: true } } });
        document.querySelector<HTMLButtonElement>('#refresh')!.click();
        await settleUi();
        expect(readPending).toBe(true);

        await addNoteAt();
        expect(handoffs()).toHaveLength(before);

        heldRead.resolve({ structuredContent: {} });
        await settle();
        expect(handoffs().slice(before).map((input) => input['status'])).toEqual(['pending', 'ready']);
        expect(handoffs().at(-1)).toMatchObject({ notes: [{ number: 1, text: NOTE_TOKEN }] });
      });

      const handoffInputs = (from = 0): Array<Record<string, unknown>> => hostState.calls
        .filter((call) => call.arguments.actionId === 'setOpenNotes')
        .map((call) => call.arguments.input as Record<string, unknown>).slice(from);
      const stateActionIds = (): string[] => hostState.calls.filter(isStateCall)
        .map((call) => String(call.arguments.actionId));
      const accepted = async (): Promise<ViewerResult> => ({ structuredContent: { result: { accepted: true } } });
      const conflict = async (): Promise<ViewerResult> => ({ isError: true, content: [{ type: 'text', text: 'REVISION_CONFLICT' }] });
      const handoffError = (): boolean => document.body.textContent!.includes('Could not make the finished notes available to the agent.');

      it.each([['the pending mark', 'pending'], ['the finished notes', 'ready']])(
        'repeats a hand-over that lost %s to another writer, and ends without an error', async (_, failing) => {
          await openPublishing();
          const from = handoffInputs().length;
          let failed = false;
          hostState.noteHandler = async (request) => {
            if (!failed && (request.arguments.input as { status: string }).status === failing) { failed = true; return conflict(); }
            return accepted();
          };
          await addNoteAt();
          await runFor(2_000);
          const sent = handoffInputs(from);
          expect(sent.map((input) => input['status']).slice(failing === 'pending' ? 1 : 2)).toEqual(['pending', 'ready']);
          expect(sent.at(-1)).toMatchObject({ status: 'ready', notes: [{ number: 1, text: NOTE_TOKEN }] });
          const revisions = sent.map((input) => input['noteRevision'] as number);
          expect(revisions).toEqual([...new Set(revisions)].sort((a, b) => a - b));
          expect(handoffError()).toBe(false);
        });

      const notAllowed = async (): Promise<ViewerResult> => ({ isError: true, content: [],
        _meta: { errorCode: 'CAPABILITY_DENIED', retryable: false } } as ViewerResult);

      // The whole area of a selection made elsewhere. The record is kept by the built App program (server.ts's own rules).
      describe('notes on A while the selection moves', () => {
        const B = DOCUMENT_B;
        type State = { documentId: string; documentName: string; openNotes?: Record<string, unknown> };
        type Way = 'list' | 'notice' | 'link';
        let state: State;
        let rev = 0;
        let agree = true;
        let allowed = true;
        const nameOf = (id: string): string => fixtureDocuments.find((doc) => doc.id === id)!.fileName;
        const letter = (id: unknown): string => (id === DOCUMENT_A ? 'A' : 'B');

        // jsdom stubs Node modules in imports; this reaches the real one.
        let spawnSync: typeof import('node:child_process').spawnSync;
        beforeEach(async () => { ({ spawnSync } = await vi.importActual<typeof import('node:child_process')>('node:child_process')); });

        function program(actionId: string, input: unknown): { errorCode?: string; state?: State; result?: unknown } {
          const run = spawnSync(process.execPath, [`${__dirname}/../dist/main.mjs`], {
            input: `${JSON.stringify({ schemaVersion: 1, actionId, input, state })}\n`,
            env: { CREWX_WORKSPACE_ROOT: __dirname, CREWX_APP_INSTANCE_ID: INSTANCE_ID, CREWX_APP_REQUEST_ID: 'table',
              CREWX_APP_NOW_MS: '1760000000000', CREWX_APP_ACTOR_KIND: 'user' },
          });
          expect(run.status, String(run.stderr)).toBe(0);
          return JSON.parse(String(run.stdout));
        }
        // The Host's `select`: another document discards the record and empties it.
        function hostSelect(documentId: string): ViewerResult {
          if (state.openNotes && state.documentId !== documentId) state.openNotes = { ...state.openNotes, status: 'discarded', notes: [] };
          state = { ...state, documentId, documentName: nameOf(documentId) };
          return projected(++rev);
        }
        function projected(revision: number): ViewerResult {
          const result = makeResult(state.documentId, revision);
          result.structuredContent!.buttons = [{ id: 'confirmDiscard', label: 'Discard annotations?', enabled: true, confirmation: 'native' }];
          return result;
        }
        async function agent(documentId: string): Promise<void> {
          host.ontoolresult?.(hostSelect(documentId));
          await settle();
        }
        async function person(way: Way, documentId: string): Promise<void> {
          if (way === 'list') {
            document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
            document.querySelectorAll<HTMLButtonElement>('.document-button')[documentId === DOCUMENT_A ? 0 : 1]!.click();
          } else if (way === 'notice') document.querySelector<HTMLButtonElement>('#accept-selection')!.click();
          else {
            let status: unknown = null;
            void hostState.tools.get('openFileLink')!.callback({ relativeName: nameOf(documentId) }, { signal: new AbortController().signal })
              .then((result) => { status = (result.structuredContent as { status: string }).status; });
            for (let round = 0; round < 100 && !status; round += 1) await settle();
            linkStatus = String(status);
          }
          await settle();
        }
        let linkStatus: string | null = null;

        async function open(notesOnA: 'finished' | 'unfinished' | 'none'): Promise<void> {
          state = { documentId: DOCUMENT_A, documentName: nameOf(DOCUMENT_A) };
          rev = 20; agree = true; allowed = true; linkStatus = null;
          hostState.readHandler = async (request) => {
            const input = request.arguments.input as { documentId: string; offset: number; version: string };
            const file = input.documentId === DOCUMENT_A ? 'architecture.html' : 'wireframe.html';
            return documentRead({ structuredContent: { documentUrl: `${FIXTURE_BASE_URL}${file}` } }, input, request._meta);
          };
          hostState.noteHandler = async (request) => {
            if (!allowed) return { isError: true, content: [], _meta: { errorCode: 'CAPABILITY_DENIED', retryable: false } } as ViewerResult;
            const answer = program('setOpenNotes', request.arguments.input);
            if (answer.errorCode) return { isError: true, content: [{ type: 'text', text: answer.errorCode }], _meta: { errorCode: answer.errorCode } };
            state = answer.state ?? state;
            return { structuredContent: { result: answer.result as Record<string, unknown> } };
          };
          hostState.actionHandler = async (request) => {
            const input = request.arguments.input as { documentId: string };
            if (request.arguments.actionId !== 'confirmDiscard') return hostSelect(input.documentId);
            return agree ? projected(rev) : { isError: true, content: [{ type: 'text', text: 'The action was cancelled before approval.' }] };
          };
          await openPublishing();
          host.ontoolresult?.(projected(++rev));
          await settle();
          if (notesOnA === 'finished') await addNoteAt();
          if (notesOnA === 'unfinished') {
            selectTool('note'); pointer('pointerdown', 420, 150); await runFor(MARK_COALESCE_MS * 2); typeNote(NOTE_TOKEN);
          }
          await settle();
        }
        async function deleteNote(): Promise<void> {
          button('Actions for sticky note 1').click(); button('Delete').click(); await settle();
        }

        async function observed(): Promise<Record<string, unknown>> {
          await runFor(10_000); await settle();
          const record = state.openNotes;
          const read = program('readOpenNotes', { documentId: state.documentId });
          const message = document.querySelector<HTMLElement>('#error-message')!;
          return {
            shown: shownDocument(liveFrame()) === 'architecture.html' ? 'A' : 'B',
            questions: hostState.calls.filter((call) => call.arguments.actionId === 'confirmDiscard').length,
            record: record ? `${letter(record.documentId)} ${String(record.status)}${JSON.stringify(record).includes(NOTE_TOKEN) ? ' with text' : ''}` : 'none',
            read: read.errorCode ?? (JSON.stringify(read.result).includes(NOTE_TOKEN) ? 'text' : 'no text'),
            notes: document.querySelectorAll('.annotation-editor .ae-paper').length,
            message: message.hidden ? '' : message.textContent,
            refresh: !document.querySelector<HTMLButtonElement>('#retry-open')!.hidden,
            accept: !document.querySelector<HTMLButtonElement>('#accept-selection')!.hidden,
            link: linkStatus,
          };
        }

        const KEPT = { shown: 'A', questions: 0, record: 'A ready with text', read: 'text', notes: 1,
          message: '', refresh: false, accept: false, link: null as string | null };
        const CHANGED = { message: 'The file has changed', refresh: true };
        const RELOADED = 'The document reloaded. Your opinions stay in the list; choose their places again before they show on the page.';
        const OPENED_B = { shown: 'B', questions: 1, record: 'B ready', read: 'no text', notes: 0,
          message: '', refresh: false, accept: false, link: null as string | null };
        const REFUSED = 'Could not make the finished notes available to the agent. The notes are still on screen.';
        const WAYS: Way[] = ['notice', 'list', 'link'];

        it('1: the person returns to A in the list', async () => {
          await open('finished'); await agent(B); await person('list', DOCUMENT_A);
          expect(await observed()).toEqual({ ...KEPT, message: RELOADED });
        }, 60_000);
        it('1 without the PC permission', async () => {
          await open('finished'); allowed = false; await agent(B); await person('list', DOCUMENT_A);
          expect(await observed()).toEqual({ ...KEPT, record: 'A discarded', read: 'OPEN_NOTES_DISCARDED', message: REFUSED });
        }, 60_000);
        it('2: the agent selects B, then A', async () => {
          await open('finished'); await agent(B); await agent(DOCUMENT_A);
          expect(await observed()).toEqual({ ...KEPT, ...CHANGED });
        }, 60_000);
        it('3: an answer link to A', async () => {
          await open('finished'); await agent(B); await person('link', DOCUMENT_A);
          expect(await observed()).toEqual({ ...KEPT, message: RELOADED, link: 'opened' });
        }, 60_000);
        it.each(WAYS)('4: the person opens B by the %s and agrees', async (way) => {
          await open('finished'); await agent(B); await person(way, B);
          expect(await observed()).toEqual({ ...OPENED_B, link: way === 'link' ? 'opened' : null });
        }, 60_000);
        it.each(WAYS)('4 without the PC permission, by the %s', async (way) => {
          await open('finished'); allowed = false; await agent(B); await person(way, B);
          expect(await observed()).toEqual({ ...OPENED_B, record: 'A discarded', read: 'OPEN_NOTES_STALE',
            link: way === 'link' ? 'opened' : null });
        }, 60_000);
        it.each(WAYS)('5: the person opens B by the %s and says no', async (way) => {
          await open('finished'); await agent(B); agree = false; await person(way, B);
          expect(await observed()).toEqual({ ...KEPT, questions: 1, record: 'A discarded', read: 'OPEN_NOTES_STALE',
            message: 'The document change was cancelled. Your work is kept.', accept: true, link: way === 'link' ? 'cancelled' : null });
        }, 60_000);
        it('6: the note is deleted, then an answer link to B', async () => {
          await open('finished'); await agent(B); await deleteNote(); await person('link', B);
          expect(await observed()).toEqual({ ...OPENED_B, questions: 0, link: 'opened' });
        }, 60_000);
        it('6 and back: the note is deleted, then an answer link to A', async () => {
          await open('finished'); await agent(B); await deleteNote(); await person('link', DOCUMENT_A);
          expect(await observed()).toEqual({ ...KEPT, record: 'A ready', read: 'no text', notes: 0, link: 'opened' });
        }, 60_000);
        it('7: an unfinished note, the person opens B and agrees', async () => {
          await open('unfinished'); await agent(B); await person('list', B);
          expect(await observed()).toEqual(OPENED_B);
        }, 60_000);
        it('7 without the PC permission', async () => {
          await open('unfinished'); allowed = false; await agent(B); await person('list', B);
          expect(await observed()).toEqual({ ...OPENED_B, record: 'A discarded', read: 'OPEN_NOTES_STALE' });
        }, 60_000);
        it('8: no note, the agent selects B', async () => {
          await open('none'); await agent(B);
          expect(await observed()).toEqual({ ...OPENED_B, questions: 0 });
        }, 60_000);
        it('9: the person clicks A again', async () => {
          await open('finished'); await person('list', DOCUMENT_A);
          expect(await observed()).toEqual({ ...KEPT, message: RELOADED });
        }, 60_000);
        it('10: the person opens B and agrees, then A again', async () => {
          await open('finished'); await person('list', B); await person('list', DOCUMENT_A);
          expect(await observed()).toEqual({ ...KEPT, questions: 1, record: 'A ready', read: 'no text', notes: 0 });
        }, 60_000);
        it('10 without the PC permission', async () => {
          await open('finished'); allowed = false; await person('list', B); await person('list', DOCUMENT_A);
          expect(await observed()).toEqual({ ...KEPT, questions: 1, record: 'A discarded', read: 'OPEN_NOTES_DISCARDED', notes: 0 });
        }, 60_000);
      });

      it('without the PC permission finished notes are still repeated and reported', async () => {
        await openPublishing();
        const from = handoffInputs().length;
        hostState.noteHandler = notAllowed;
        await addNoteAt();
        await runFor(10_000);
        expect(handoffInputs(from)).toHaveLength(4);
        expect(handoffError()).toBe(true);
      });

      it('without the PC permission the empty record after handed-over notes is sent again once the permission is back', async () => {
        await openPublishing();
        await addNoteAt();
        await runFor(2_000);
        expect(handoffInputs().at(-1)).toMatchObject({ status: 'ready', notes: [{ number: 1 }] });
        const from = handoffInputs().length;
        hostState.noteHandler = notAllowed;
        button('Actions for sticky note 1').click();
        button('Delete').click();
        await runFor(10_000);
        const refused = handoffInputs(from);
        expect(refused.at(-1)).toMatchObject({ status: 'pending', notes: [] });
        // No timed repeat.
        await runFor(10_000);
        expect(handoffInputs(from)).toHaveLength(refused.length);
        expect(handoffError()).toBe(false);

        hostState.noteHandler = accepted;
        host.onhostcontextchanged?.({ locale: 'en' });
        await runFor(2_000);
        expect(handoffInputs(from).at(-1)).toMatchObject({ status: 'ready', notes: [] });
        expect(handoffError()).toBe(false);
      });

      it('re-hands off visible notes when the person returns to the shown document after another Host selection', async () => {
        await openPublishing();
        await addNoteAt();
        await runFor(2_000);
        const from = handoffInputs().length;
        hostState.actionHandler = async () => makeResult(DOCUMENT_A, 11);

        emitProjection(host, makeResult(DOCUMENT_B, 10));
        await settleUi();
        expect(handoffInputs(from)).toHaveLength(0);

        document.querySelector<HTMLButtonElement>('#list-toggle')!.click();
        document.querySelectorAll<HTMLButtonElement>('.document-button')[0]!.click();
        await settleUi();
        await runFor(2_000);

        const resent = handoffInputs(from);
        expect(resent.map((input) => input['status'])).toEqual(['pending', 'ready']);
        expect(resent.at(-1)).toMatchObject({ status: 'ready', notes: [{ number: 1, text: NOTE_TOKEN }] });
        expect(stateActionIds()).toEqual(['select']);
        expect(handoffError()).toBe(false);
        expect(document.body.textContent).not.toContain('The document selection changed.');
      });

      it('re-hands off visible notes when the agent returns the Host selection to the shown document', async () => {
        await openPublishing();
        await addNoteAt();
        await runFor(2_000);
        const from = handoffInputs().length;

        emitProjection(host, makeResult(DOCUMENT_B, 10));
        await settleUi();
        expect(handoffInputs(from)).toHaveLength(0);
        emitProjection(host, makeResult(DOCUMENT_A, 11));
        await settleUi();
        await runFor(2_000);

        const resent = handoffInputs(from);
        expect(resent.map((input) => input['status'])).toEqual(['pending', 'ready']);
        expect(resent.at(-1)).toMatchObject({ status: 'ready', notes: [{ number: 1, text: NOTE_TOKEN }] });
        expect(stateActionIds()).toEqual([]);
        expect(handoffError()).toBe(false);
        expect(document.body.textContent).not.toContain('The document selection changed.');

        document.querySelector<HTMLButtonElement>('#refresh')!.click();
        await settleUi();
        await runFor(2_000);
        expect(handoffInputs(from)).toHaveLength(resent.length);
      });

      it('re-hands off visible notes when an answer link returns the Host selection to the shown document', async () => {
        await openPublishing();
        await addNoteAt();
        await runFor(2_000);
        const from = handoffInputs().length;
        hostState.actionHandler = async () => makeResult(DOCUMENT_A, 11);

        emitProjection(host, makeResult(DOCUMENT_B, 10));
        await settleUi();
        expect(handoffInputs(from)).toHaveLength(0);
        const opening = openLink(fixtureDocuments[0].fileName);
        await runFor(2_000);
        expect(await opening).toEqual({ status: 'opened' });

        const resent = handoffInputs(from);
        expect(resent.map((input) => input['status'])).toEqual(['pending', 'ready']);
        expect(resent.at(-1)).toMatchObject({ status: 'ready', notes: [{ number: 1, text: NOTE_TOKEN }] });
        expect(stateActionIds()).toEqual(['select']);
        expect(handoffError()).toBe(false);
      });

      it('sends only the current notes when a note is deleted while another document is selected', async () => {
        await openPublishing();
        await addNoteAt();
        await runFor(2_000);
        const from = handoffInputs().length;

        emitProjection(host, makeResult(DOCUMENT_B, 10));
        await settleUi();
        document.querySelector<HTMLButtonElement>('#refresh')!.click();
        await settleUi();
        await runFor(2_000);
        button('Actions for sticky note 1').click();
        button('Delete').click();
        await runFor(2_000);
        expect(handoffInputs(from)).toHaveLength(0);

        emitProjection(host, makeResult(DOCUMENT_A, 11));
        await settleUi();
        await runFor(2_000);
        const resent = handoffInputs(from);
        expect(resent.map((input) => input['status'])).toEqual(['pending', 'ready']);
        expect(resent.at(-1)).toMatchObject({ status: 'ready', notes: [] });
        expect(JSON.stringify(resent)).not.toContain(NOTE_TOKEN);
        expect(handoffError()).toBe(false);
      });

      it('stops repeating a hand-over that keeps failing, and says so', async () => {
        await openPublishing();
        const from = handoffInputs().length;
        hostState.noteHandler = conflict;
        await addNoteAt();
        await runFor(10_000);
        expect(handoffInputs(from).map((input) => input['status'])).toEqual(['pending', 'pending', 'pending', 'pending']);
        expect(handoffError()).toBe(true);
        await runFor(10_000);
        expect(handoffInputs(from)).toHaveLength(4);
      });

      it('repeats with the newest notes when the person edits while a repeat is waiting', async () => {
        await openPublishing();
        const from = handoffInputs().length;
        hostState.noteHandler = conflict;
        await addNoteAt();
        await runFor(1_200);
        expect(handoffError()).toBe(false);
        hostState.noteHandler = accepted;
        const failedSends = handoffInputs(from).length;
        await addNoteAt(300, 300);
        await runFor(500);
        const after = handoffInputs(from).slice(failedSends);
        expect(after.slice(-2).map((input) => input['status'])).toEqual(['pending', 'ready']);
        expect(after.at(-1)!['notes']).toHaveLength(2);
        await runFor(10_000);
        expect((handoffInputs(from).at(-1)!['notes'] as unknown[])).toHaveLength(2);
        expect(handoffError()).toBe(false);
      });

      it('keeps the notes of each place while the window is open', async () => {
        await openPublishing();
        await agentSelects(IN_PLACE);
        prepareStage();
        await addNoteAt();
        expect(notes()).toBe(1);
        // Said on screen, not only in the disabled button's tooltip.
        const reason = document.querySelector<HTMLElement>('#menu-transfer-reason')!;
        expect(reason.hidden).toBe(false);
        expect(reason.textContent).toBe('Notes on a work folder document cannot be added to the chat now. They are kept.');
        document.querySelector<HTMLButtonElement>('#place-main')!.click();
        await settle();
        expect(document.querySelector('#place-main')!.getAttribute('aria-current')).toBe('true');
        expect(notes()).toBe(0);
        document.querySelector<HTMLButtonElement>('#place-folder')!.click();
        await settle();
        expect(document.querySelector('#place-folder')!.getAttribute('aria-current')).toBe('true');
        expect(notes()).toBe(1);
      });
    });

    describe('captureFeedback, the agent call', () => {
      const VIEW_REF = 'V'.repeat(43);
      const callsNamed = (method: string): string[] => hostState.calls.map(call => call.name).filter(name => name === method);
      const captureCalls = (): string[] => callsNamed('ui/crewx-capture-viewport-v2');
      const appendCalls = (): string[] => callsNamed('ui/crewx-append-draft');
      const mainElement = (): HTMLElement => document.querySelector<HTMLElement>('main')!;
      // The host's call: the revision defaults to the one the screen last published, as an agent names it from the summary.
      function callAgent(args: Record<string, unknown> = {}, signal = new AbortController().signal): Promise<Record<string, unknown>> {
        const revision = (published().at(-1)?.modelRevision as string | undefined) ?? 'snapshot-1';
        return hostState.tools.get('captureFeedback')!.callback({ documentId: DOCUMENT_A, viewRef: VIEW_REF, expectedAnnotationRevision: revision, ...args }, { signal });
      }
      // The exporter runs for real against a canvas stub, as its own suite does: the drawing calls are recorded, the PNG header carries the
      // canvas size, and the fonts are ready. The exclusions, the coverage and the full text are the exporter's own.
      function pngHeaderBytes(width: number, height: number): Uint8Array<ArrayBuffer> {
        const bytes = new Uint8Array(33); bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
        const view = new DataView(bytes.buffer); view.setUint32(8, 13); bytes.set([73, 72, 68, 82], 12);
        view.setUint32(16, width); view.setUint32(20, height);
        return bytes;
      }
      function installCanvasStubs(): void {
        const context = { globalAlpha: 1, lineWidth: 1, font: '', setLineDash: vi.fn(), save: vi.fn(), restore: vi.fn(), drawImage: vi.fn(),
          setTransform: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), rect: vi.fn(), arc: vi.fn(), clip: vi.fn(),
          fillRect: vi.fn(), fillText: vi.fn(), stroke: vi.fn(), fill: vi.fn(), measureText: vi.fn((text: string) => ({ width: Array.from(text).length * 10 })) };
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => context as unknown as CanvasRenderingContext2D);
        vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, callback: BlobCallback) {
          callback(new Blob([pngHeaderBytes(this.width, this.height)], { type: 'image/png' }));
        });
        Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: Promise.resolve(), load: vi.fn(() => Promise.resolve([])), check: vi.fn(() => true) } });
      }
      // The frame box loadForAnnotation fixes is 320x180 CSS px; the producer's viewport must be that same box for a capture to hold.
      // Each call starts at the top of the document, whatever an earlier test scrolled to.
      beforeEach(() => { installCanvasStubs(); viewWidth = 320; viewHeight = 180; scrollY = 0; });
      afterEach(() => { Reflect.deleteProperty(document, 'fonts'); viewWidth = 800; viewHeight = 600; scrollY = 0; });
      // The Host advertises its capabilities before the document opens, so the view is bound when it is shown.
      async function openBoundPublishing(): Promise<void> {
        advertiseSupport('en');
        await loadForAnnotation(false);
        // A capture reads the frame box's left and top too, so the box is complete, as a DOM rectangle is.
        vi.spyOn(document.querySelector<HTMLIFrameElement>('#viewer-frame')!, 'getBoundingClientRect')
          .mockReturnValue({ x: 0, y: 52, left: 0, top: 52, right: 320, bottom: 232, width: 320, height: 180, toJSON() {} } as DOMRect);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        prepareStage();
        hostState.capabilities = { ...capabilities(), updateModelContext: {} };
        host.onhostcontextchanged?.({ locale: 'en' });
        await runFor(MARK_COALESCE_MS + 100);
      }

      // The installed App and AppBridge, linked in memory. The screen's own registration (the config and the callback it recorded) is
      // registered on the real App, so a Host call reaches the product handler through the SDK. Nothing here stands in for the handler.
      async function linkProductTool(): Promise<{ bridge: AppBridge; app: RealApp }> {
        const sdk = await vi.importActual<typeof import('@modelcontextprotocol/ext-apps')>('@modelcontextprotocol/ext-apps');
        const bridgeModule = await import('@modelcontextprotocol/ext-apps/app-bridge');
        const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
        const product = hostState.tools.get('captureFeedback')!;
        const [appSide, hostSide] = InMemoryTransport.createLinkedPair();
        const app = new sdk.App({ name: 'html-viewer', version: '1' }, {}, { autoResize: false });
        app.registerTool('captureFeedback', product.config as unknown as Parameters<RealApp['registerTool']>[1],
          product.callback as unknown as Parameters<RealApp['registerTool']>[2]);
        const bridge = new bridgeModule.AppBridge(null, { name: 'fixture-host', version: '1' }, {});
        await Promise.all([bridge.connect(hostSide), app.connect(appSide)]);
        return { bridge, app };
      }
      const viewCallArguments = (revision: string): Record<string, unknown> => ({ documentId: DOCUMENT_A, viewRef: VIEW_REF, expectedAnnotationRevision: revision });

      it('registers one read-only tool before connect, with the strict input and the read-only annotations', async () => {
        expect(hostState.events.filter(event => event === 'register:captureFeedback')).toHaveLength(1);
        expect(hostState.events.indexOf('register:captureFeedback')).toBeLessThan(hostState.events.indexOf('connect'));
        const tool = hostState.tools.get('captureFeedback')!;
        expect(tool.config.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
        const schema = tool.config.inputSchema as { '~standard': { validate(value: unknown): unknown } };
        const valid = { documentId: DOCUMENT_A, viewRef: VIEW_REF, expectedAnnotationRevision: 'snapshot-1' };
        expect(await schema['~standard'].validate(valid)).toMatchObject({ value: valid });
        expect(await schema['~standard'].validate({ ...valid, extra: true })).toHaveProperty('issues');
        expect(await schema['~standard'].validate({ documentId: DOCUMENT_A, viewRef: 'short', expectedAnnotationRevision: 'snapshot-1' })).toHaveProperty('issues');
      });

      it('refuses before any document is open, as VIEW_NOT_OPEN, with no capture request', async () => {
        advertiseSupport('en');
        await settleUi();
        expect(await callAgent()).toMatchObject({ isError: true, structuredContent: { code: 'VIEW_NOT_OPEN' } });
        expect(captureCalls()).toEqual([]);
      });

      it('an older Host without the binding or the capture transport is unsupported, and the document stays open', async () => {
        await loadForAnnotation(false);
        expect(await callAgent()).toMatchObject({ isError: true, structuredContent: { code: 'VIEW_TOOL_UNAVAILABLE', rawCode: 'UI_CAPTURE_UNSUPPORTED' } });
        expect(captureCalls()).toEqual([]);
        expect(document.querySelector<HTMLIFrameElement>('#viewer-frame')!.hidden).toBe(false);
      });

      it('a browser tab that needs the person’s prompt is refused as activation-required, and no chooser request is sent', async () => {
        await loadForAnnotation(false);
        hostState.capabilities = { experimental: {
          'crewx/htmlViewerBinding': { version: 1 },
          'crewx/captureViewportV2': { version: 2, transport: 'browser-tab', permission: 'prompt' },
          'crewx/draftAppend': { version: 1 },
        } };
        host.onhostcontextchanged?.({ locale: 'en' });
        expect(await callAgent()).toMatchObject({ isError: true, structuredContent: { code: 'CAPTURE_ACTIVATION_REQUIRED', rawCode: 'UI_CAPTURE_USER_ACTIVATION_REQUIRED' } });
        expect(captureCalls()).toEqual([]);
      });

      it('empty feedback is NO_FEEDBACK, and the view stays open with nothing sent', async () => {
        await openBoundPublishing();
        expect(await callAgent()).toMatchObject({ isError: true, structuredContent: { code: 'NO_FEEDBACK' } });
        expect(captureCalls()).toEqual([]);
        expect(document.querySelector<HTMLIFrameElement>('#viewer-frame')!.hidden).toBe(false);
      });

      it('an unfinished note is BUSY: its text is kept, neither committed nor discarded', async () => {
        await openBoundPublishing();
        selectTool('note');
        pointer('pointerdown', 420, 150);
        await runFor(MARK_COALESCE_MS * 2);
        typeNote(NOTE_TOKEN);
        await runFor(MARK_COALESCE_MS * 2);
        expect(await callAgent()).toMatchObject({ isError: true, structuredContent: { code: 'BUSY' } });
        expect(captureCalls()).toEqual([]);
        expect(document.querySelector<HTMLTextAreaElement>('.annotation-editor .ae-editor textarea')!.value).toBe(NOTE_TOKEN);
        expect(lastPublished()).toMatchObject({ unfinishedInput: true, counts: { notes: 0 } });
      });

      it('a stale revision and another document are refused before any capture', async () => {
        await openBoundPublishing();
        await addNoteAt();
        expect(await callAgent({ expectedAnnotationRevision: 'snapshot-999999' })).toMatchObject({ isError: true, structuredContent: { code: 'STALE' } });
        expect(await callAgent({ documentId: DOCUMENT_B })).toMatchObject({ isError: true, structuredContent: { code: 'SOURCE_MISMATCH' } });
        expect(captureCalls()).toEqual([]);
      });

      it('one PNG and the full text of one revision come back, and no append, acknowledgement or mark change follows', async () => {
        await openBoundPublishing();
        await addNoteAt(200, 120);
        const before = lastPublished();
        const appendsBefore = appendCalls().length;
        const pending = callAgent();
        await runFor(2_000);
        const result = await pending;
        expect(result.isError).toBeUndefined();
        const content = result.content as Array<{ type: string; mimeType: string; data: string }>;
        expect(content).toHaveLength(1);
        expect(content[0]).toMatchObject({ type: 'image', mimeType: 'image/png' });
        const header = new DataView(Uint8Array.from(atob(content[0]!.data), char => char.charCodeAt(0)).buffer);
        expect([header.getUint32(16), header.getUint32(20)]).toEqual([640, 360]);
        expect(result.structuredContent).toMatchObject({
          status: 'complete', documentId: DOCUMENT_A, annotationRevision: before.modelRevision,
          view: { x: 0, y: 0, width: 320, height: 180, pixelWidth: 640, pixelHeight: 360, viewRef: VIEW_REF },
          coverage: { scope: 'viewport', drawingsIncluded: 0, notesIncluded: 1, drawingsExcluded: 0, notesExcluded: 0 },
          excluded: [],
        });
        const structured = result.structuredContent as { text: string; view: { documentVersion: string } };
        expect(structured.text).toContain(NOTE_TOKEN);
        expect(structured.view.documentVersion).toMatch(/^sha256:/);
        expect(appendCalls()).toHaveLength(appendsBefore);
        expect(lastPublished()).toMatchObject({ modelRevision: before.modelRevision, counts: before.counts, unfinishedInput: false });
        expect(mainElement().dataset.capturing).toBeUndefined();
      });

      it('an unresolved old append does not block the read-only capture, and the capture sends no append', async () => {
        await openBoundPublishing();
        await addNoteAt();
        const original = hostState.annotationResponse!;
        hostState.annotationResponse = async request => request.method === 'ui/crewx-append-draft'
          ? { isError: true, _meta: { errorCode: 'UI_DRAFT_TIMEOUT' } }
          : original(request);
        addToChat();
        await runFor(4_000);
        expect(document.querySelector<HTMLElement>('#retry-transfer')!.hidden).toBe(false);
        const appendsBefore = appendCalls().length;
        const pending = callAgent();
        await runFor(2_000);
        expect((await pending).isError).toBeUndefined();
        expect(appendCalls()).toHaveLength(appendsBefore);
        expect(document.querySelector<HTMLElement>('#retry-transfer')!.hidden).toBe(false);
      });

      it('without Add to chat (no append transport) the read-only capture is still available', async () => {
        await openBoundPublishing();
        hostState.capabilities = { updateModelContext: {}, experimental: {
          'crewx/htmlViewerBinding': { version: 1 },
          'crewx/captureViewportV2': { version: 2, transport: 'electron', permission: 'none' },
        } };
        host.onhostcontextchanged?.({ locale: 'en' });
        await addNoteAt();
        const pending = callAgent();
        await runFor(2_000);
        expect((await pending).isError).toBeUndefined();
        expect(appendCalls()).toEqual([]);
      });

      it('the Host ending the call restores the overlays once and keeps the marks, and a later call works', async () => {
        await openBoundPublishing();
        await addNoteAt();
        const original = hostState.annotationResponse!;
        hostState.annotationResponse = async request => request.method === 'ui/crewx-capture-viewport-v2' ? new Promise(() => {}) : original(request);
        const controller = new AbortController();
        const pending = callAgent({}, controller.signal);
        await runFor(500);
        expect(mainElement().dataset.capturing).toBe('true');
        controller.abort();
        expect(await pending).toMatchObject({ isError: true, structuredContent: { code: 'VIEW_CALL_TIMEOUT' } });
        await runFor(500);
        expect(mainElement().dataset.capturing).toBeUndefined();
        expect(lastPublished()).toMatchObject({ counts: { notes: 1 } });
        hostState.annotationResponse = original;
        const again = callAgent();
        await runFor(2_000);
        expect((await again).isError).toBeUndefined();
      });

      it('a call the Host leaves unanswered ends at the composition deadline, and a second call meanwhile is BUSY', async () => {
        await openBoundPublishing();
        await addNoteAt();
        const original = hostState.annotationResponse!;
        hostState.annotationResponse = async request => request.method === 'ui/crewx-capture-viewport-v2' ? new Promise(() => {}) : original(request);
        const first = callAgent();
        await runFor(1_000);
        expect(await callAgent()).toMatchObject({ isError: true, structuredContent: { code: 'BUSY' } });
        await runFor(15_000);
        expect(await first).toMatchObject({ isError: true, structuredContent: { code: 'VIEW_CALL_TIMEOUT' } });
        expect(mainElement().dataset.capturing).toBeUndefined();
      });

      it('a refusal from the Host keeps its raw capture code, and the view stays open with its marks', async () => {
        await openBoundPublishing();
        await addNoteAt();
        const original = hostState.annotationResponse!;
        hostState.annotationResponse = async request => request.method === 'ui/crewx-capture-viewport-v2'
          ? { isError: true, _meta: { errorCode: 'UI_CAPTURE_NOT_VISIBLE' } }
          : original(request);
        const pending = callAgent();
        await runFor(2_000);
        expect(await pending).toMatchObject({ isError: true, structuredContent: { code: 'NOT_VISIBLE', rawCode: 'UI_CAPTURE_NOT_VISIBLE' } });
        expect(lastPublished()).toMatchObject({ counts: { notes: 1 } });
        expect(document.querySelector<HTMLIFrameElement>('#viewer-frame')!.hidden).toBe(false);
      });

      it('an export over the byte limit is TOO_LARGE, and nothing is transferred', async () => {
        await openBoundPublishing();
        await addNoteAt();
        hostState.exportOverride = () => ({ ok: false, error: { sourceId: 'doc-1', revision: 'snapshot-1', code: 'BYTE_LIMIT',
          message: 'PNG bytes exceed the caller budget.', recoverable: true, limit: 1, actual: 2 } });
        const pending = callAgent();
        await runFor(2_000);
        expect(await pending).toMatchObject({ isError: true, structuredContent: { code: 'TOO_LARGE', rawCode: 'UI_CAPTURE_TOO_LARGE' } });
        expect(appendCalls()).toEqual([]);
      });

      it('after the Host tears the screen down, calls are refused as VIEW_NOT_OPEN', async () => {
        await openBoundPublishing();
        await host.onteardown?.();
        expect(await callAgent()).toMatchObject({ isError: true, structuredContent: { code: 'VIEW_NOT_OPEN' } });
      });

      it('the product handler, called through a real AppBridge on the installed App, answers with one PNG and the full text, and changes nothing', async () => {
        const { bridge, app } = await linkProductTool();
        try {
          await openBoundPublishing();
          await addNoteAt(200, 120);
          const before = lastPublished();
          const writes = hostState.contextWrites.length;
          const appends = appendCalls().length;
          // The SDK cannot cancel request id 0, so the listing goes first on the bridge, as a Host session begins.
          expect((await bridge.listTools({})).tools.map(tool => tool.name)).toContain('captureFeedback');
          const pending = bridge.callTool({ name: 'captureFeedback', arguments: viewCallArguments(before.modelRevision as string) },
            { timeout: 60_000 });
          await runFor(2_000);
          const result = await pending as { isError?: boolean; content: Array<{ type: string; mimeType?: string; data?: string }>;
            structuredContent: Record<string, unknown> };
          expect(result.isError).toBeUndefined();
          expect(result.content).toHaveLength(1);
          expect(result.content[0]).toMatchObject({ type: 'image', mimeType: 'image/png' });
          const header = new DataView(Uint8Array.from(atob(result.content[0]!.data!), char => char.charCodeAt(0)).buffer);
          expect([header.getUint32(16), header.getUint32(20)]).toEqual([640, 360]);
          expect(result.structuredContent).toMatchObject({
            status: 'complete', documentId: DOCUMENT_A, annotationRevision: before.modelRevision,
            view: { x: 0, y: 0, width: 320, height: 180, pixelWidth: 640, pixelHeight: 360, viewRef: VIEW_REF },
            coverage: { scope: 'viewport', drawingsIncluded: 0, notesIncluded: 1, drawingsExcluded: 0, notesExcluded: 0 },
            excluded: [],
          });
          expect(result.structuredContent.text).toContain(NOTE_TOKEN);
          expect(appendCalls()).toHaveLength(appends);
          expect(hostState.contextWrites).toHaveLength(writes);
          expect(lastPublished()).toMatchObject({ modelRevision: before.modelRevision, counts: before.counts });
        } finally {
          await bridge.close();
          await app.close();
        }
      });

      it('a cancel through the real bridge ends the composition, restores the overlays, and keeps the marks and the controls working', async () => {
        const { bridge, app } = await linkProductTool();
        try {
          await openBoundPublishing();
          await addNoteAt(120, 90);
          const original = hostState.annotationResponse!;
          hostState.annotationResponse = async request => request.method === 'ui/crewx-capture-viewport-v2' ? new Promise(() => {}) : original(request);
          await bridge.listTools({});
          const controller = new AbortController();
          const pending = bridge.callTool({ name: 'captureFeedback', arguments: viewCallArguments(lastPublished().modelRevision as string) },
            { signal: controller.signal, timeout: 60_000 });
          await runFor(500);
          expect(mainElement().dataset.capturing).toBe('true');
          controller.abort('host cancelled');
          await expect(pending).rejects.toThrow(/host cancelled/);
          await runFor(500);
          expect(mainElement().dataset.capturing).toBeUndefined();
          expect(lastPublished()).toMatchObject({ counts: { notes: 1 } });
          // The controls answer again: a new mark is accepted, and the next call through the same bridge is answered.
          hostState.annotationResponse = original;
          await addNoteAt(260, 180);
          expect(lastPublished()).toMatchObject({ counts: { notes: 2 } });
          const again = bridge.callTool({ name: 'captureFeedback', arguments: viewCallArguments(lastPublished().modelRevision as string) },
            { timeout: 60_000 });
          await runFor(2_000);
          expect((await again).isError).toBeUndefined();
        } finally {
          await bridge.close();
          await app.close();
        }
      });
    });
  });

  describe('signed media in the screen', () => {
    const COVERED_ID = 'doc_c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0';
    const ROUTE = '/__crewx/mcp-app-sandbox/media/v1/';
    const COVERED_PAGE = '<!doctype html><html><head><title>Covered</title></head><body>'
      + '<img src="assets/logo.png" alt="logo"><img data-logo="assets/shared/service-logo.svg" alt="swap">'
      + "<script>var pick = 'assets/shared/service-logo.svg';</script></body></html>";
    const shownSrcdoc = (): string => document.querySelector<HTMLIFrameElement>('#viewer-frame')?.getAttribute('srcdoc') ?? '';

    beforeEach(() => {
      hostState.capabilities = { 'crewx/media': { version: 1, kinds: ['image'] }, updateModelContext: {} };
      hostState.listResponse = { structuredContent: { documents: [
        { id: COVERED_ID, title: 'Covered page', group: 'wireframe', fileName: 'covered.html', relativeDirectory: 'docs/wireframe' },
      ], roots: [{ root: 'docs/wireframe', group: 'wireframe', status: 'ok' }] } };
      hostState.readHandler = async request => {
        const input = request.arguments.input as { offset: number; version: string; items?: BatchItemInput[] };
        if (request.arguments.actionId === 'readDocument') return contentAnswer(COVERED_PAGE, input);
        return assetBatchAnswer(input.version, (input.items ?? []).map(item => ({
          reference: item.reference, status: 'error', errorCode: 'ASSET_NOT_FOUND',
        })));
      };
    });

    it('shows a covered image through a signed URL instead of a data: copy, and no signed URL reaches the model context', async () => {
      emitProjection(host, makeResult(COVERED_ID));
      await settleUi();
      expect(hostState.calls.some(call => call.name === 'crewx/media/sign')).toBe(true);
      const srcdoc = shownSrcdoc();
      expect(srcdoc).toContain(`${ROUTE}k1/`);
      expect(srcdoc).toContain('docs%2Fwireframe%2Fassets%2Flogo.png');
      expect(srcdoc).not.toContain('data:image/png;base64,');
      expect(srcdoc).toContain('crewx:html-viewer-media');
      for (const write of hostState.contextWrites) expect(JSON.stringify(write)).not.toContain(ROUTE);
    });

    it('signs the document\'s own images while its first asset read is still in flight, not after it', async () => {
      // The SVG is not a media candidate while image-svg is off, so the document has one asset read and one signed image.
      const ORDER_PAGE = '<!doctype html><html><head><title>Order</title></head><body>'
        + '<img src="assets/logo.png" alt="logo"><img src="assets/mark.svg" alt="mark"></body></html>';
      let releaseRead: () => void = () => {};
      const readHeld = new Promise<void>(resolve => { releaseRead = resolve; });
      let readStarted = false;
      let signedBeforeRead = false;
      hostState.readHandler = async request => {
        const input = request.arguments.input as { offset: number; version: string; items?: BatchItemInput[] };
        if (request.arguments.actionId === 'readDocument') return contentAnswer(ORDER_PAGE, input);
        readStarted = true;
        // The read asks what the Host has been asked to sign so far. The sign request must already be on its way.
        signedBeforeRead = hostState.calls.some(call => call.name === 'crewx/media/sign');
        await readHeld;
        return assetBatchAnswer(input.version, (input.items ?? []).map(item => ({
          reference: item.reference, status: 'error', errorCode: 'ASSET_NOT_FOUND',
        })));
      };
      emitProjection(host, makeResult(COVERED_ID));
      await vi.waitFor(() => expect(readStarted).toBe(true));
      await vi.waitFor(() => expect(hostState.calls.some(call => call.name === 'crewx/media/sign')).toBe(true));
      releaseRead();
      await settleUi();
      expect(signedBeforeRead).toBe(true);
      expect(hostState.calls.filter(call => call.name === 'crewx/media/sign')).toHaveLength(1);
      expect(shownSrcdoc()).toContain(`${ROUTE}k1/`);
    });
  });
  describe('signed media refusals in the screen', () => {
    const REFUSAL_ID = 'doc_e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0';
    const shownSrcdoc = (): string => document.querySelector<HTMLIFrameElement>('#viewer-frame')?.getAttribute('srcdoc') ?? '';
    const base64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');
    const readAssetsCalls = (): ToolRequest[] => hostState.calls.filter(call => call.name === ACTION_TOOL && call.arguments.actionId === 'readAssets');
    const itemsRead = (): string[] => readAssetsCalls().flatMap(call => ((call.arguments.input as { items?: BatchItemInput[] }).items ?? []).map(item => item.reference));

    // Opens one page in the workspace folder docs/wireframe. The assets it names are answered with the given text, and any other
    // reference is answered as not found.
    async function openPage(page: string, assets: Record<string, string> = {}): Promise<void> {
      hostState.listResponse = { structuredContent: { documents: [
        { id: REFUSAL_ID, title: 'Refusals', group: 'wireframe', fileName: 'refusals.html', relativeDirectory: 'docs/wireframe' },
      ], roots: [{ root: 'docs/wireframe', group: 'wireframe', status: 'ok' }] } };
      hostState.readHandler = async request => {
        const input = request.arguments.input as { offset: number; version: string; items?: BatchItemInput[] };
        if (request.arguments.actionId === 'readDocument') return contentAnswer(page, input);
        return assetBatchAnswer(input.version, (input.items ?? []).map((item): BatchItemAnswer => (assets[item.reference] === undefined
          ? { reference: item.reference, status: 'error', errorCode: 'ASSET_NOT_FOUND' }
          : { reference: item.reference, status: 'chunk', bytes: assets[item.reference] })));
      };
      emitProjection(host, makeResult(REFUSAL_ID));
      await settleUi();
      expect(shownSrcdoc()).not.toBe('');
    }

    it('a script literal the Host refuses gets no read and no copy, and the console stays quiet', async () => {
      hostState.capabilities = { 'crewx/media': { version: 1, kinds: ['image'] }, updateModelContext: {} };
      hostState.mediaRefuse = path => path.endsWith('/refused-mark.png');
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        await openPage('<!doctype html><html><head></head><body><img src="assets/logo.png" alt="logo">'
          + '<script>var mark = \'assets/refused-mark.png\';</script></body></html>', { 'assets/logo.png': 'LOGO' });
        expect(itemsRead()).toEqual([]);
        expect(shownSrcdoc()).not.toContain('data:image/');
        expect(errors).not.toHaveBeenCalled();
      } finally {
        errors.mockRestore();
      }
    });

    it('a raster the document names and the Host refuses is read once as a data: copy, as before', async () => {
      hostState.capabilities = { 'crewx/media': { version: 1, kinds: ['image'] }, updateModelContext: {} };
      hostState.mediaRefuse = path => path.endsWith('/missing.png');
      await openPage('<!doctype html><html><head></head><body><img src="assets/logo.png" alt="logo">'
        + '<img src="assets/missing.png" alt="missing"></body></html>', { 'assets/missing.png': 'MISSING' });
      expect(itemsRead()).toEqual(['assets/missing.png']);
      expect(shownSrcdoc()).toContain(`data:image/png;base64,${base64('MISSING')}`);
    });

    it('an svg the Host refuses is absent once the Host has signed something for the document', async () => {
      hostState.capabilities = { 'crewx/media': { version: 1, kinds: ['image', 'image-svg'] }, updateModelContext: {} };
      hostState.mediaRefuse = path => path.endsWith('/mark.svg');
      await openPage('<!doctype html><html><head></head><body><img src="assets/logo.png" alt="logo">'
        + '<img src="assets/mark.svg" alt="mark"></body></html>', { 'assets/mark.svg': '<svg/>' });
      expect(shownSrcdoc()).not.toContain('data:image/svg+xml');
      const mark = new DOMParser().parseFromString(shownSrcdoc(), 'text/html').querySelector('img[alt="mark"]');
      expect(mark?.hasAttribute('src')).toBe(false);
    });

    it('an svg the Host refuses in full keeps the copy of its bytes, as the base64 path gave it', async () => {
      hostState.capabilities = { 'crewx/media': { version: 1, kinds: ['image', 'image-svg'] }, updateModelContext: {} };
      hostState.mediaRefuse = () => true;
      await openPage('<!doctype html><html><head></head><body><img src="assets/mark.svg" alt="mark"></body></html>', { 'assets/mark.svg': '<svg/>' });
      expect(itemsRead()).toEqual(['assets/mark.svg']);
      expect(shownSrcdoc()).toContain(`data:image/svg+xml;base64,${base64('<svg/>')}`);
    });

    it('a host without the media capability reads every image on the base64 path, as before', async () => {
      hostState.capabilities = { updateModelContext: {} };
      await openPage('<!doctype html><html><head></head><body><img src="assets/logo.png" alt="logo">'
        + '<img src="assets/mark.svg" alt="mark"></body></html>', { 'assets/logo.png': 'LOGO', 'assets/mark.svg': '<svg/>' });
      expect(itemsRead()).toEqual(['assets/logo.png', 'assets/mark.svg']);
      expect(hostState.calls.some(call => call.name === 'crewx/media/sign')).toBe(false);
      expect(shownSrcdoc()).toContain(`data:image/png;base64,${base64('LOGO')}`);
      expect(shownSrcdoc()).toContain(`data:image/svg+xml;base64,${base64('<svg/>')}`);
    });

    it('names the screen origin in img-src with nothing signed, so an image a script creates later is not blocked', async () => {
      hostState.capabilities = { 'crewx/media': { version: 1, kinds: ['image'] }, updateModelContext: {} };
      hostState.mediaRefuse = () => true;
      await openPage('<!doctype html><html><head></head><body><script>var logo = ["assets/", "logo.png"].join("");</script></body></html>');
      expect(shownSrcdoc()).toContain(`img-src data: ${window.location.origin}`);
    });

    it('reads no more batches than the base64 path, and none for a script literal the Host refuses', async () => {
      hostState.capabilities = { 'crewx/media': { version: 1, kinds: ['image', 'image-svg'] }, updateModelContext: {} };
      hostState.mediaRefuse = path => path.endsWith('/refused-mark.png');
      await openPage('<!doctype html><html><head></head><body><img src="assets/logo.png" alt="logo"><img src="assets/mark.svg" alt="mark">'
        + '<script>var m = "assets/refused-mark.png";</script></body></html>', { 'assets/logo.png': 'LOGO', 'assets/mark.svg': '<svg/>' });
      expect(readAssetsCalls().length).toBeLessThanOrEqual(1);
      expect(itemsRead()).toEqual(['assets/mark.svg']);
    });

    // The color-picker fixture (test/fixtures/color-picker) with its own assets, as the document reads them.
    const PICKER_ASSETS: Record<string, string> = {
      'assets/shared/brand-mark.png': pickerBrandPng,
      'assets/shared/brand-mark.svg': pickerBrandSvg,
      'assets/shared/sample-mark.svg': pickerSampleSvg,
      'components/ColorPicker.js': pickerScript,
    };

    it('the color-picker fixture on the base64 path reads its four references in one batch', async () => {
      hostState.capabilities = { updateModelContext: {} };
      await openPage(pickerFixture, PICKER_ASSETS);
      expect(readAssetsCalls()).toHaveLength(1);
      expect(itemsRead()).toEqual(['assets/shared/brand-mark.png', 'assets/shared/brand-mark.svg', 'assets/shared/sample-mark.svg', 'components/ColorPicker.js']);
    });

    it('the color-picker fixture on the signed path makes no more reads, and none for the refused-mark literal the Host refuses', async () => {
      hostState.capabilities = { 'crewx/media': { version: 1, kinds: ['image'] }, updateModelContext: {} };
      hostState.mediaRefuse = path => path.endsWith('/refused-mark.png');
      await openPage(pickerFixture, PICKER_ASSETS);
      expect(readAssetsCalls().length).toBeLessThanOrEqual(1);
      expect(itemsRead()).toEqual(['assets/shared/brand-mark.svg', 'assets/shared/sample-mark.svg', 'components/ColorPicker.js']);
    });
  });

  describe('work folders', () => {
    const hex = (letter: string): string => `doc_${letter.repeat(32)}`;
    const ORIGINAL = hex('1'), ONLY_ORIGINAL = hex('2'), IN_PLACE = hex('3'), SECOND = hex('4'), UNTOUCHED = hex('5'), ADDED = hex('6');
    const PLACE = 'WI-20300101-CRON';
    type Doc = { id: string; name: string; title: string; location: string; changed: boolean | null; originalId: string | null; originalNewer?: boolean };
    const doc = (id: string, name: string, changed: boolean | null = true, originalId: string | null = null): Doc => ({
      id, name, title: `Title ${name}`, location: 'docs/wireframe', changed, originalId });
    let originals: Doc[];
    let folders: Map<string, { documents: Doc[]; sharedChanged: boolean | null; status: 'ok' | 'unknown'; updatedAt: number; gone?: boolean; editedAt?: number }>;
    let pages: Map<string, string>;
    let revision: number;
    let changesAsked: string[][];
    // Stands for the original's HEAD: moving it moves every stamp.
    let originalHead = 1;
    let held: Promise<void> | null;

    // A folder open is several Host round trips: the folder's list, the selection, the folder's list again, the read.
    const settled = async (): Promise<void> => { for (let round = 0; round < 4; round += 1) await settleUi(); };

    const answer = (result: unknown): ViewerResult => ({ structuredContent: { result } });
    const refusal = (code: string): ViewerResult => ({ isError: true, content: [{ type: 'text', text: code }] });
    const listed = (entry: Doc) => ({ id: entry.id, name: entry.name, title: entry.title, location: entry.location, group: 'wireframe',
      relativeName: `${entry.location}/${entry.name}`, bytes: 1, changed: entry.changed, originalNewer: entry.originalNewer ?? false });
    const unchecked = (documents: Doc[]) => ({ status: 'pending', sharedChanged: null, roots: [], issues: [],
      documents: documents.map((entry) => ({ ...listed(entry), changed: null, originalNewer: null })) });
    const originalList = (): ViewerResult => ({ structuredContent: {
      documents: originals.map((entry) => ({ id: entry.id, title: entry.title, fileName: entry.name, group: 'wireframe', relativeDirectory: entry.location })),
      roots: [{ root: 'docs/wireframe', group: 'wireframe', status: 'ok' }] } });

    // The App's three list questions, answered as `lib/work-actions.ts` does.
    async function server(input: Record<string, unknown>): Promise<ViewerResult> {
      if (Array.isArray(input.changesOf)) {
        changesAsked.push(input.changesOf as string[]);
        if (held) await held;
        return answer({ folders: (input.changesOf as string[]).map((name) => {
          const folder = folders.get(name)!;
          return { place: name, status: folder.status, sharedChanged: folder.sharedChanged,
            ...(folder.editedAt ? { updatedAt: folder.editedAt } : {}),
            documents: folder.documents.filter((entry) => entry.changed === true).map(listed) };
        }) });
      }
      if (typeof input.place === 'string') {
        const folder = folders.get(input.place);
        if (!folder || folder.gone) return refusal('PLACE_NOT_FOUND');
        if (input.changes === false) return answer({ place: input.place, ...unchecked(folder.documents) });
        return answer({ place: input.place, status: folder.status, sharedChanged: folder.sharedChanged,
          documents: folder.documents.map(listed), roots: [], issues: [] });
      }
      if (input.documentId !== undefined) {
        for (const [name, folder] of folders) {
          const found = folder.documents.find((entry) => entry.id === input.documentId);
          if (!found) continue;
          if (!folder.gone) return answer({ ...(input.documents ? unchecked(folder.documents) : {}),
            documentId: found.id, gone: false, place: name, relativeName: `${found.location}/${found.name}` });
          // A removed folder is known only by the original path its id still matches.
          const original = originals.find((entry) => entry.id === found.originalId);
          return original
            ? answer({ documentId: found.id, gone: true, place: null, originalRelativeName: `${original.location}/${original.name}` })
            : refusal('DOCUMENT_NOT_FOUND');
        }
        return refusal('DOCUMENT_NOT_FOUND');
      }
      return answer({ folders: [...folders].filter(([, folder]) => !folder.gone)
        .map(([name, folder]) => ({ place: name, branch: `wi/${name}`, detached: false, updatedAt: folder.updatedAt,
          // As the App: only when asked, and it moves when anything of the folder does.
          ...(input.stamps === true ? { stamp: JSON.stringify([originalHead, folder]) } : {}) })) });
    }

    const bar = (): HTMLElement => document.querySelector<HTMLElement>('#bar-place')!;
    const main = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>('#place-main')!;
    const folderButton = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>('#place-folder')!;
    const listText = (): string => document.querySelector('#document-list')?.textContent ?? document.querySelector('#viewer-side')!.textContent!;
    const rows = (): HTMLButtonElement[] => Array.from(document.querySelectorAll<HTMLButtonElement>('#viewer-side [role="option"]'));
    const rowFor = (part: string): HTMLButtonElement => rows().find((row) => row.getAttribute('aria-label')?.includes(part))!;
    const click = async (element: HTMLElement): Promise<void> => { element.click(); await settled(); };
    const shownHtml = (): string => liveFrame().getAttribute('srcdoc') ?? '';
    const lastError = (): string => document.body.textContent ?? '';
    const framePosts = (): Array<Record<string, unknown>> => candidateSessions.get(liveFrame())?.posts ?? [];
    async function start(documentId: string | null = null): Promise<void> {
      hostState.listResponse = originalList();
      emitProjection(host, makeResult(documentId, revision));
      await settled();
    }
    async function agentSelects(documentId: string): Promise<void> {
      revision += 1;
      emitProjection(host, makeResult(documentId, revision));
      await settled();
    }
    async function pickFolder(name: string = PLACE): Promise<void> {
      await click(main());
      await click(rowFor(name));
    }

    beforeEach(() => {
      originals = [doc(ORIGINAL, 'cron.html', null), doc(ONLY_ORIGINAL, 'other.html', null)];
      folders = new Map([[PLACE, { status: 'ok' as const, sharedChanged: false, updatedAt: Date.now() - 3_600_000, documents: [
        doc(IN_PLACE, 'cron.html', true, ORIGINAL), doc(UNTOUCHED, 'other.html', false, ONLY_ORIGINAL)] }]]);
      pages = new Map([[ORIGINAL, 'ORIGINAL-CRON'], [ONLY_ORIGINAL, 'ORIGINAL-OTHER'], [IN_PLACE, 'FOLDER-CRON'],
        [SECOND, 'FOLDER-SECOND'], [UNTOUCHED, 'FOLDER-OTHER'], [ADDED, 'FOLDER-ADDED']]);
      revision = 7; changesAsked = []; held = null; originalHead = 1;
      hostState.placeHandler = server;
      hostState.readHandler = async (request) => {
        const input = request.arguments.input as { documentId: string; offset: number; version: string; items?: BatchItemInput[] };
        // As the real Host: its read knows the original documents only.
        if (request.arguments.actionId === 'readDocument' && !originals.some((entry) => entry.id === input.documentId)) {
          return refusal('DOCUMENT_NOT_FOUND');
        }
        if (request.arguments.actionId === 'readDocument' || request.arguments.actionId === 'readWorkDocument') {
          const body = pages.get(input.documentId)!;
          return contentAnswer(body.startsWith('<') ? body : `<!doctype html><html><body><p>${body}</p></body></html>`, input);
        }
        return assetBatchAnswer(input.version, (input.items ?? []).map((item) => ({
          reference: item.reference, status: 'chunk' as const, bytes: `PICTURE-${item.reference}` })));
      };
      hostState.actionHandler = async (request) => {
        const input = request.arguments.input as { documentId?: string; documentName?: string; place?: string; relativeName?: string };
        revision += 1;
        if (request.arguments.actionId !== 'openWorkDocument') {
          return makeResult(input.documentId ?? null, revision, null, input.documentName ?? null);
        }
        const found = folders.get(input.place!)!.documents.find((entry) => `${entry.location}/${entry.name}` === input.relativeName)!;
        return makeResult(found.id, revision, null, found.name);
      };
    });

    it('orders and dates a folder by the edit time its check saw, when the check sends one', async () => {
      const day = 86_400_000, made = (id: string): Doc[] => [doc(id, 'made.html')];
      folders = new Map([
        ['recent-listing', { status: 'ok' as const, sharedChanged: false, updatedAt: Date.now() - day, documents: made(hex('a')) }],
        ['old-listing', { status: 'ok' as const, sharedChanged: false, updatedAt: Date.now() - 9 * day, editedAt: Date.now(),
          documents: made(hex('b')) }],
      ]);
      await start(ORIGINAL);
      await click(main());
      expect(rows().filter((row) => row.dataset.place).map((row) => row.dataset.place)).toEqual(['old-listing', 'recent-listing']);
      expect(rowFor('old-listing').textContent).toContain('just now');
      expect(rowFor('recent-listing').textContent).toContain('1d ago');
    });

    it('tags every document of the folder whose original is newer, changed here or not', async () => {
      folders.get(PLACE)!.documents = [
        { ...doc(IN_PLACE, 'cron.html', true, ORIGINAL) }, { ...doc(UNTOUCHED, 'other.html', false, ONLY_ORIGINAL), originalNewer: true }];
      await start(ORIGINAL);
      await pickFolder();
      await click(document.querySelector<HTMLButtonElement>('#list-toggle')!);
      await click(rowFor('Unchanged documents 1'));
      expect(rowFor('other.html').querySelector('.old-tag')?.textContent).toBe('Original is newer');
      expect(rowFor('other.html').getAttribute('aria-label')).toContain('Original is newer');
      expect(rowFor('cron.html').querySelector('.old-tag')).toBeNull();
    });

    it('says a stored document can no longer be found, and shows none', async () => {
      folders.get(PLACE)!.gone = true;
      folders.get(PLACE)!.documents = [doc(ADDED, 'made.html')];
      await start(ADDED);
      expect(lastError()).toContain('This document can no longer be found. Its work folder may have been cleaned up, or the file deleted.');
      expect(lastError()).not.toContain('approved list');
      expect(liveFrame().hasAttribute('srcdoc')).toBe(false);
    });

    it('connects a document whose frame missed the first init', async () => {
      await start(ORIGINAL);
      hostState.candidateAnswer = 'second-init';
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
      await agentSelects(IN_PLACE);
      await vi.advanceTimersByTimeAsync(300);
      await settled();
      expect(shownHtml()).toContain('FOLDER-CRON');
      expect(lastError()).not.toContain('did not finish loading');
      vi.useRealTimers();
    });

    it('has no picker when the workspace has no work folder', async () => {
      folders.clear();
      await start(ORIGINAL);
      expect(bar().hidden).toBe(true);
    });

    it.each([
      ['CAPABILITY_DENIED', 'permission to run this App’s program on the PC'],
      ['APP_PERMISSION_DENIED', 'permission to run this App’s program on the PC'],
      ['GIT_UNAVAILABLE', 'git was not found on this PC'],
      ['EXECUTION_FAILED', 'Could not check the work folders'],
    ])('keeps the original as before and says why in the picker when the App answers %s', async (code, why) => {
      hostState.placeHandler = () => refusal(code);
      await start(ORIGINAL);
      expect(shownHtml()).toContain('ORIGINAL-CRON');
      expect(bar().hidden).toBe(false);
      await click(main());
      expect(document.querySelector('#viewer-side')!.textContent).toContain(why);
      expect(document.querySelector('#count')!.textContent).toBe('');
      await click(rowFor('Merged documents'));
      await click(document.querySelector<HTMLButtonElement>('#list-toggle')!);
      await click(rowFor('other.html'));
      expect(shownHtml()).toContain('ORIGINAL-OTHER');
    });

    it('names why a folder document cannot be shown when the PC may not run the App', async () => {
      hostState.placeHandler = () => refusal('CAPABILITY_DENIED');
      await start(ORIGINAL);
      await agentSelects(IN_PLACE);
      expect(shownHtml()).not.toContain('FOLDER-CRON');
      expect(lastError()).toContain('permission to run this App’s program on the PC');
    });

    // Every App process the screen starts for folders: the folder questions, the selection and the folder reads.
    const WORK_ACTIONS = new Set(['listWorkFolders', 'listWorkDocuments', 'openWorkDocument', 'readWorkDocument', 'readWorkAssets']);
    const workCalls = (from = 0): string[] => hostState.calls.slice(from).map((call) => String(call.arguments?.actionId))
      .filter((actionId) => WORK_ACTIONS.has(actionId));
    const fullChecks = (): number => hostState.calls.filter((call) => call.arguments?.actionId === 'listWorkDocuments'
      && (call.arguments.input as { place?: string; changes?: boolean }).place !== undefined
      && (call.arguments.input as { changes?: boolean }).changes !== false).length;
    const search = async (words: string): Promise<void> => {
      const input = document.querySelector<HTMLInputElement>('#viewer-side input')!;
      input.value = words;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await settled();
    };
    const openList = async (): Promise<void> => { await click(document.querySelector<HTMLButtonElement>('#list-toggle')!); };
    /** Holds the answer of the change check, as a slow `git status` does. */
    function holdCheck(): () => void {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      hostState.placeHandler = async (input) => {
        if (typeof input.place === 'string' && input.changes !== false) await gate;
        return server(input);
      };
      return release;
    }

    it('says a document found in the picker is gone instead of entering its folder again and again', async () => {
      let lists = 0;
      hostState.placeHandler = (input) => {
        if (typeof input.place === 'string' && (lists += 1) > 6) return Promise.resolve(refusal('EXECUTION_FAILED'));
        return server(input);
      };
      await start(ORIGINAL);
      await click(main());
      await search('cron.html');
      folders.get(PLACE)!.documents = [doc(UNTOUCHED, 'other.html', false, ONLY_ORIGINAL)];
      await click(rowFor(PLACE));
      // Entering asks the list, and then its one change check.
      expect(lists).toBe(2);
      expect(lastError()).toContain('That document is no longer in the work folder.');
      expect(workCalls()).not.toContain('openWorkDocument');
    });

    it('lets the Host read a new original even when the folder check is refused by then', async () => {
      await start(ORIGINAL);
      await click(main());
      const NEW = hex('7');
      originals.push(doc(NEW, 'added.html', null));
      pages.set(NEW, 'ORIGINAL-ADDED');
      for (const code of ['CAPABILITY_DENIED', 'PLACE_CHECK_FAILED', 'EXECUTION_FAILED']) {
        hostState.placeHandler = () => refusal(code);
        await agentSelects(ONLY_ORIGINAL);
        await agentSelects(NEW);
        expect(shownHtml(), code).toContain('ORIGINAL-ADDED');
      }
    });

    it('shows the document while the change check is still running, and marks the list when it answers', async () => {
      await start(ORIGINAL);
      const release = holdCheck();
      await agentSelects(IN_PLACE);
      expect(shownHtml()).toContain('FOLDER-CRON');
      await openList();
      expect(listText()).toContain('Checking');
      release(); await settled();
      expect(listText()).toContain('Documents changed in this task');
      expect(fullChecks()).toBe(1);
      // The next document of the folder does not wait for anything either, and asks no list.
      const from = hostState.calls.length;
      await click(rowFor('Unchanged documents 1'));
      await click(rowFor('other.html'));
      expect(shownHtml()).toContain('FOLDER-OTHER');
      expect(new Set(workCalls(from))).toEqual(new Set(['openWorkDocument', 'readWorkDocument']));
      expect(workCalls(from)).not.toContain('listWorkDocuments');
    });

    it('sends a folder document selection only after the change check it overlaps has answered', async () => {
      await start(ORIGINAL);
      const release = holdCheck();
      await pickFolder();
      await openList();
      await search('other.html');
      const opened = (): number => hostState.calls.filter((call) => call.arguments.actionId === 'openWorkDocument').length;
      const before = opened();
      await click(rowFor('other.html'));
      expect(opened()).toBe(before);
      release(); await settled();
      expect(opened()).toBe(before + 1);
      expect(shownHtml()).toContain('FOLDER-OTHER');
    });

    it('checks a folder once on entering it from the picker', async () => {
      await start(ORIGINAL);
      await pickFolder();
      expect(shownHtml()).toContain('FOLDER-CRON');
      expect(fullChecks()).toBe(1);
    });

    it('restores a saved folder document with one folder question before it is read', async () => {
      await start(IN_PLACE);
      expect(shownHtml()).toContain('FOLDER-CRON');
      const calls = workCalls();
      expect(calls.slice(0, calls.indexOf('readWorkDocument'))).toEqual(['listWorkDocuments']);
    });

    it('says so when a folder search finds no document', async () => {
      await start(ORIGINAL);
      await pickFolder();
      await openList();
      await search('nothing-like-this');
      expect(listText()).toContain('No document in this folder matches.');
    });

    it.each([
      ['PLACE_NOT_FOUND', 'The work folder was cleaned up.'],
      ['DOCUMENT_NOT_FOUND', 'That document is no longer in the work folder.'],
      ['APP_PERMISSION_DENIED', 'permission to run this App’s program on the PC'],
    ])('says what happened when a row of a folder is refused with %s', async (code, why) => {
      await start(ORIGINAL);
      await pickFolder();
      await openList();
      await click(rowFor('Unchanged documents 1'));
      if (code === 'PLACE_NOT_FOUND') folders.get(PLACE)!.gone = true;
      const select = hostState.actionHandler!;
      hostState.actionHandler = async (request) => (request.arguments.actionId === 'openWorkDocument' ? refusal(code) : select(request));
      await click(rowFor('other.html'));
      expect(lastError()).toContain(why);
      expect(lastError()).not.toContain('The document selection was rejected.');
    });

    it('opens a folder document with the App action, never with the Host select', async () => {
      await start(ORIGINAL);
      await pickFolder();
      const opened = hostState.calls.filter((call) => call.arguments.actionId === 'openWorkDocument');
      expect(opened.map((call) => call.arguments.input)).toEqual([{ place: PLACE, relativeName: 'docs/wireframe/cron.html' }]);
      expect(hostState.calls.some((call) => call.arguments.actionId === 'select')).toBe(false);
    });

    it('reads a folder document only through the folder actions, and keeps its notes without offering to send them', async () => {
      await start(ORIGINAL);
      await agentSelects(IN_PLACE);
      const folderReads = hostState.calls.filter((call) => (call.arguments.input as { documentId?: string } | undefined)?.documentId === IN_PLACE)
        .map((call) => call.arguments.actionId);
      expect(folderReads).toContain('readWorkDocument');
      expect(folderReads).not.toContain('readDocument');
      expect(document.querySelector<HTMLButtonElement>('#menu-transfer')?.disabled ?? true).toBe(true);
      expect(document.body.innerHTML).toContain('Notes on a work folder document cannot be added to the chat now. They are kept.');
    });

    it('lists 50 names before any count arrives, asks in groups of 8, and says when a check could not tell', async () => {
      folders.clear();
      for (let index = 0; index < 50; index += 1) {
        folders.set(`task-${String(index).padStart(2, '0')}`, { status: index === 0 ? 'unknown' : 'ok', sharedChanged: false,
          updatedAt: Date.now() - index * 3_600_000, documents: index === 1 ? [doc(hex('a'), 'made.html')] : [] });
      }
      let release!: () => void;
      held = new Promise<void>((resolve) => { release = resolve; });
      await start(ORIGINAL);
      await click(main());
      expect(rows().filter((row) => row.dataset.place)).toHaveLength(50);
      expect(rowFor('task-07').textContent).toContain('Checking');
      expect(rowFor('task-07').textContent).not.toMatch(/0 documents/u);
      release(); await settled();
      expect(Math.max(...changesAsked.map((names) => names.length))).toBe(8);
      const shown = rows().filter((row) => row.dataset.place).map((row) => row.dataset.place);
      expect(shown).toEqual(['task-00', 'task-01']);
      expect(rowFor('task-00').textContent).toContain('Could not check');
      // The folders without changes are folded, not dropped.
      await click(rowFor('Tasks without changed documents 48'));
      expect(rows().filter((row) => row.dataset.place)).toHaveLength(50);
    });

    it('enters a folder, opens its one changed document, and names the folder in the bar', async () => {
      await start(ORIGINAL);
      expect(main().textContent).toContain('Original');
      await pickFolder();
      expect(shownHtml()).toContain('FOLDER-CRON');
      expect(folderButton().textContent).toContain('CRON');
      expect(folderButton().getAttribute('aria-current')).toBe('true');
      expect(main().getAttribute('aria-current')).toBe('false');
    });

    it('shows changed documents first and the rest folded, and reads the folder again on every entry', async () => {
      folders.get(PLACE)!.documents.push(doc(SECOND, 'second.html'));
      await start(ORIGINAL);
      await pickFolder();
      expect(shownHtml()).toContain('ORIGINAL-CRON');
      expect(rows().map((row) => row.dataset.documentId).filter(Boolean)).toEqual([IN_PLACE, SECOND]);
      expect(rowFor('Unchanged documents 1').getAttribute('aria-expanded')).toBe('false');
      // A mockup made after the list was first read, with a Korean name.
      folders.get(PLACE)!.documents.push(doc(ADDED, '새 목업.html'));
      await click(folderButton().hidden ? main() : folderButton().getAttribute('aria-current') === 'true' ? folderButton() : main());
      await click(rowFor(PLACE));
      expect(rows().map((row) => row.dataset.documentId)).toContain(ADDED);
    });

    it('shows the shared styles line and the documents when only shared files changed', async () => {
      const folder = folders.get(PLACE)!;
      folder.sharedChanged = true;
      folder.documents = folder.documents.map((entry) => ({ ...entry, changed: false }));
      await start(ORIGINAL);
      await pickFolder();
      expect(listText()).toContain('Shared styles changed');
      expect(rows().map((row) => row.dataset.documentId).filter(Boolean)).toEqual([IN_PLACE, UNTOUCHED]);
    });

    it('never shows the original as the folder when the answer does not name the asked folder', async () => {
      await start(ORIGINAL);
      hostState.placeHandler = (input) => (typeof input.place === 'string'
        ? Promise.resolve(answer({ documents: originals.map(listed) })) : server(input));
      await pickFolder();
      expect(folderButton().hidden).toBe(true);
      await agentSelects(IN_PLACE);
      expect(shownHtml()).not.toContain('FOLDER-CRON');
      expect(folderButton().hidden).toBe(true);
    });

    it('opens inside when the agent selects a folder document', async () => {
      await start(ORIGINAL);
      await agentSelects(IN_PLACE);
      expect(shownHtml()).toContain('FOLDER-CRON');
      expect(folderButton().textContent).toContain('CRON');
      expect(folderButton().getAttribute('aria-current')).toBe('true');
    });

    it('switches between the original and the folder at the same reading position, both ways', async () => {
      await start(ORIGINAL);
      const discardedIds = (): string[] => hostState.calls
        .filter(call => call.name === ACTION_TOOL && call.arguments.actionId === 'setOpenNotes')
        .flatMap(call => {
          const input = call.arguments.input as Record<string, unknown>;
          return input.status === 'discarded' && typeof input.documentId === 'string' ? [input.documentId] : [];
        });
      hostState.candidateScrollY = 4321;
      await agentSelects(IN_PLACE);
      expect(discardedIds()).toContain(ORIGINAL);
      await click(main());
      expect(shownHtml()).toContain('ORIGINAL-CRON');
      expect(discardedIds()).toContain(IN_PLACE);
      expect(framePosts().filter((post) => post.type === 'set-scroll')).toMatchObject([{ documentId: ORIGINAL, x: 0, y: 4321 }]);
      expect(main().getAttribute('aria-current')).toBe('true');
      await click(folderButton());
      expect(shownHtml()).toContain('FOLDER-CRON');
      expect(framePosts().filter((post) => post.type === 'set-scroll')).toMatchObject([{ documentId: IN_PLACE, x: 0, y: 4321 }]);
    });

    it('stays when the other place does not have the file', async () => {
      folders.get(PLACE)!.documents.push(doc(ADDED, 'new.html'));
      await start(ORIGINAL);
      await agentSelects(ADDED);
      await click(main());
      expect(shownHtml()).toContain('FOLDER-ADDED');
      expect(lastError()).toContain('Not in the original');
      expect(folderButton().getAttribute('aria-current')).toBe('true');
    });

    it('reads the open document again when it is selected again, and not on an echo', async () => {
      await start(ORIGINAL);
      await agentSelects(IN_PLACE);
      const reads = (): number => hostState.calls.filter(isOpenCall).length;
      const before = reads();
      pages.set(IN_PLACE, 'FOLDER-CRON-EDITED');
      emitProjection(host, makeResult(IN_PLACE, revision));
      await settled();
      expect(reads()).toBe(before);
      await agentSelects(IN_PLACE);
      expect(reads()).toBe(before + 1);
      expect(shownHtml()).toContain('FOLDER-CRON-EDITED');
    });

    // Holds every document read after it took the file as it was then, so an edit can happen while an open is running.
    function holdReads(): () => void {
      const read = hostState.readHandler!;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      hostState.readHandler = async (request) => { const result = await read(request); await gate; return result; };
      return release;
    }

    it.each([
      ['its first open', ORIGINAL, ONLY_ORIGINAL],
      ['a reread', ONLY_ORIGINAL, ONLY_ORIGINAL],
    ])('reads once more when a document is edited and selected again during %s', async (_, shown, edited) => {
      await start(shown);
      const release = holdReads();
      const reads = (): number => hostState.calls.filter(isOpenCall).length;
      const before = reads();
      await agentSelects(edited);
      pages.set(edited, 'EDITED-MEANWHILE');
      await agentSelects(edited);
      await agentSelects(edited);
      release();
      await settled();
      expect(shownHtml()).toContain('EDITED-MEANWHILE');
      expect(reads()).toBe(before + 2);
    });

    it('does not read again on an echo that arrives while the document is opening', async () => {
      await start(ORIGINAL);
      const release = holdReads();
      const reads = (): number => hostState.calls.filter(isOpenCall).length;
      const before = reads();
      await agentSelects(ONLY_ORIGINAL);
      emitProjection(host, makeResult(ONLY_ORIGINAL, revision));
      await settled();
      release();
      await settled();
      expect(shownHtml()).toContain('ORIGINAL-OTHER');
      expect(reads()).toBe(before + 1);
    });

    it('shows no folder document while the work folders cannot be checked, and opens it in its place on retry', async () => {
      let failing = true;
      hostState.placeHandler = (input) => (failing ? Promise.resolve(refusal('EXECUTION_FAILED')) : server(input));
      await start(ORIGINAL);
      await agentSelects(IN_PLACE);
      expect(shownHtml()).not.toContain('FOLDER-CRON');
      expect(lastError()).toContain('Could not check the work folders. Try again.');
      const retry = document.querySelector<HTMLButtonElement>('#retry-open')!;
      expect(retry.hidden).toBe(false);
      failing = false;
      await click(retry);
      expect(shownHtml()).toContain('FOLDER-CRON');
      expect(bar().hidden).toBe(false);
      expect(folderButton().getAttribute('aria-current')).toBe('true');
    });

    it('says the folder was cleaned up when the person leaves it or opens the picker afterwards', async () => {
      await start(ORIGINAL);
      for (const leave of [() => main(), () => folderButton()]) {
        folders.get(PLACE)!.gone = false;
        await agentSelects(IN_PLACE);
        folders.get(PLACE)!.gone = true;
        await click(leave());
        expect(shownHtml()).toContain('ORIGINAL-CRON');
        expect(lastError()).toContain('The work folder was cleaned up');
        expect(folderButton().hidden).toBe(true);
      }
    });

    it('shows the original when the folder was cleaned up, and says so', async () => {
      await start(ORIGINAL);
      await agentSelects(IN_PLACE);
      folders.get(PLACE)!.gone = true;
      await agentSelects(IN_PLACE);
      expect(shownHtml()).toContain('ORIGINAL-CRON');
      expect(lastError()).toContain('The work folder was cleaned up. Showing the same document');
      expect(folderButton().hidden).toBe(true);
    });

    it('shows nothing when the folder was cleaned up and the original never had the document', async () => {
      folders.get(PLACE)!.documents.push(doc(ADDED, 'new.html'));
      await start(ORIGINAL);
      await agentSelects(ADDED);
      folders.get(PLACE)!.gone = true;
      await agentSelects(ADDED);
      expect(lastError()).toContain('The original does not have this document');
      expect(shownHtml()).not.toContain('FOLDER-ADDED');
      expect(shownHtml()).not.toContain('ORIGINAL');
    });

    it('says the original never had the document also when the server can only say it is not found', async () => {
      folders.get(PLACE)!.documents.push(doc(ADDED, 'new.html'));
      await start(ORIGINAL);
      for (const act of [() => agentSelects(ADDED), () => click(main())]) {
        folders.get(PLACE)!.gone = false;
        await agentSelects(ADDED);
        folders.get(PLACE)!.gone = true;
        await act();
        expect(lastError()).toContain('The original does not have this document');
        expect(shownHtml()).not.toContain('FOLDER-ADDED');
      }
    });

    it('reopens a stored folder document after it was cleaned up from the original', async () => {
      folders.get(PLACE)!.gone = true;
      await start(IN_PLACE);
      expect(shownHtml()).toContain('ORIGINAL-CRON');
      expect(lastError()).toContain('The work folder was cleaned up');
    });

    it('never signs a folder image: it is read from the folder, and the original stays signed', async () => {
      hostState.capabilities = { 'crewx/media': { version: 1, kinds: ['image'] }, updateModelContext: {} };
      const page = (mark: string): string => `<!doctype html><html><body><p>${mark}</p><img src="logo.png" alt="logo"></body></html>`;
      pages.set(ORIGINAL, page('ORIGINAL-CRON'));
      pages.set(IN_PLACE, page('FOLDER-CRON'));
      await start(ORIGINAL);
      const signs = (): number => hostState.calls.filter((call) => call.name === 'crewx/media/sign').length;
      expect(signs()).toBe(1);
      await agentSelects(IN_PLACE);
      expect(signs()).toBe(1);
      expect(shownHtml()).toContain(`data:image/png;base64,${Buffer.from('PICTURE-logo.png').toString('base64')}`);
    });

    it('follows a link inside the folder to the folder document', async () => {
      await start(ORIGINAL);
      await agentSelects(IN_PLACE);
      emitFrameLink('other.html', IN_PLACE);
      await settled();
      expect(shownHtml()).toContain('FOLDER-OTHER');
    });

    describe('remembered results', () => {
      const listRefreshButton = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>('#list-refresh')!;
      const namesAsked = (from = 0): number => hostState.calls.slice(from).filter((call) => call.arguments?.actionId === 'listWorkFolders'
        && !(call.arguments.input as { changesOf?: string[] }).changesOf).length;
      const opened = (): number => hostState.calls.filter((call) => call.arguments.actionId === 'openWorkDocument').length;
      const reopen = async (): Promise<void> => { await click(main()); await click(main()); };
      const headings = (): string => Array.from(document.querySelectorAll('.group-title')).map((node) => node.textContent).join('|');
      /** The rows under one group heading of the list on screen. */
      const under = (title: string): string[] => {
        const found: string[] = [];
        let inside = false;
        for (const node of Array.from(document.querySelector('#document-list')!.children)) {
          if (node.classList.contains('group-title')) inside = !!node.textContent?.startsWith(title);
          else if (inside && node.getAttribute('role') === 'option') found.push(node.querySelector('.document-filename')?.textContent ?? '');
        }
        return found.filter(Boolean);
      };
      const addMockup = (name = PLACE): void => { folders.get(name)!.documents = [...folders.get(name)!.documents, doc(SECOND, 'new.html')]; };
      const pointer = (target: EventTarget, type: string): void => {
        target.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
      };
      // A waiting check looks again every 50 ms.
      const later = async (): Promise<void> => {
        for (let round = 0; round < 2; round += 1) { await new Promise((resolve) => setTimeout(resolve, 80)); await settled(); }
      };
      /** The picker from a button of the bar, which also closes it when it is open already. */
      const showPicker = async (button: HTMLButtonElement): Promise<void> => {
        await click(button);
        if (button.getAttribute('aria-expanded') !== 'true' && !rows().some((row) => row.dataset.place)) await click(button);
      };
      const fakeClock = (): number => { vi.useFakeTimers({ toFake: ['Date'] }); return Date.now(); };
      afterEach(() => { vi.useRealTimers(); });
      /** Holds one kind of question until released, then answers it from the folders as they are by then. */
      function hold(kind: 'names' | 'changes'): () => void {
        let release!: () => void;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        hostState.placeHandler = async (input) => {
          const isNames = !input.changesOf && typeof input.place !== 'string' && input.documentId === undefined;
          if (kind === 'names' ? isNames : Array.isArray(input.changesOf)) await gate;
          return server(input);
        };
        return () => { release(); hostState.placeHandler = server; };
      }
      /** Eight newer folders before PLACE, so that PLACE is checked in the second group. */
      function eightAhead(): void {
        for (let index = 0; index < 8; index += 1) {
          folders.set(`ahead-${index}`, { status: 'ok', sharedChanged: false, updatedAt: Date.now() - index,
            documents: [doc(hex(String.fromCharCode(97 + (index % 6))).slice(0, 35) + index, `made-${index}.html`)] });
        }
      }

      it('reopening with nothing changed asks the names only, keeps every result and does not rebuild the rows', async () => {
        await start(ORIGINAL);
        await click(main());
        expect(rowFor(PLACE).textContent).toContain('Title cron.html');
        await click(main());
        const from = hostState.calls.length;
        main().click();
        const shown = rows();
        expect(headings()).not.toContain('Checking');
        expect(rowFor(PLACE).textContent).toContain('Title cron.html');
        await settled();
        expect(workCalls(from)).toEqual(['listWorkFolders']);
        expect(namesAsked(from)).toBe(1);
        expect(hostState.calls.at(-1)!.arguments.input).toEqual({ stamps: true });
        expect(changesAsked).toHaveLength(1);
        expect(rows().every((row, index) => row === shown[index])).toBe(true);
      });

      it('checks only the folder that moved, and all of them when the original moved', async () => {
        folders.set('other', { status: 'ok', sharedChanged: false, updatedAt: 1, documents: [doc(ADDED, 'made.html')] });
        await start(ORIGINAL);
        await click(main());
        addMockup();
        await reopen();
        expect(changesAsked.at(-1)).toEqual([PLACE]);
        expect(rowFor(PLACE).textContent).toContain('2 documents');
        originalHead += 1;
        folders.get(PLACE)!.documents = [doc(UNTOUCHED, 'other.html', false, ONLY_ORIGINAL)];
        await reopen();
        expect(changesAsked.at(-1)).toEqual([PLACE, 'other']);
        expect(rowFor('Tasks without changed documents 1')).toBeDefined();
      });

      it('a folder counted as one, entered while the names are on their way, opens nothing by itself', async () => {
        await start(ORIGINAL);
        await click(main());
        await click(main());
        addMockup();
        const release = hold('names');
        await click(main());
        await click(rowFor(PLACE));
        release(); await settled();
        expect(opened()).toBe(0);
        expect(under('Documents changed in this task')).toEqual(['cron.html', 'new.html']);
      });

      it.each([['', false], [', also one visited before', true]])(
        'a folder entered before its re-check opens nothing by itself%s', async (_, visited) => {
          eightAhead();
          await start(ORIGINAL);
          if (visited) {
            await pickFolder();
            expect(shownHtml()).toContain('FOLDER-CRON');
            await click(main());
          }
          await click(main());
          if (!visited) await click(main());
          else await click(main());
          const before = opened();
          originalHead += 1;
          addMockup();
          const release = hold('changes');
          await click(main());
          await click(rowFor(PLACE));
          release(); await later();
          expect(opened()).toBe(before);
          await click(document.querySelector<HTMLButtonElement>('#list-toggle')!);
          if (!under('Documents changed in this task').length) await click(document.querySelector<HTMLButtonElement>('#list-toggle')!);
          expect(under('Documents changed in this task')).toEqual(['cron.html', 'new.html']);
        });

      it('a list left open for more than a minute checks the folder before it chooses a document', async () => {
        await start(ORIGINAL);
        const now = fakeClock();
        await click(main());
        addMockup();
        vi.setSystemTime(now + 61_000);
        await click(rowFor(PLACE));
        expect(opened()).toBe(0);
        expect(under('Documents changed in this task')).toEqual(['cron.html', 'new.html']);
      });

      it('a folder that changed while it was checked is checked again, dated from the request', async () => {
        await start(ORIGINAL);
        const now = fakeClock();
        const release = hold('changes');
        await click(main());
        await click(main());
        addMockup();
        release(); await settled();
        await click(main());
        expect(changesAsked).toEqual([[PLACE], [PLACE]]);
        // Ten minutes from the request, five from the answer.
        const gate = hold('changes');
        originalHead += 1;
        await reopen();
        vi.setSystemTime(now + 5 * 60_000);
        gate(); await settled();
        await click(main());
        vi.setSystemTime(now + 10 * 60_000);
        await click(main());
        expect(changesAsked).toHaveLength(4);
      });

      it('asks again after ten minutes or a clock that went back, and at once when the refresh button asks', async () => {
        await start(ORIGINAL);
        const now = fakeClock();
        await click(main());
        vi.setSystemTime(now + 10 * 60_000 - 1);
        await reopen();
        expect(changesAsked).toHaveLength(1);
        vi.setSystemTime(now + 10 * 60_000);
        await reopen();
        expect(changesAsked).toHaveLength(2);
        vi.setSystemTime(now);
        await reopen();
        expect(changesAsked).toHaveLength(3);
        await click(listRefreshButton());
        expect(changesAsked).toHaveLength(4);
      });

      it('a failed check replaces the count, and the folder is asked again at the next opening', async () => {
        await start(ORIGINAL);
        await click(main());
        originalHead += 1;
        hostState.placeHandler = (input) => (input.changesOf ? Promise.resolve(refusal('EXECUTION_FAILED')) : server(input));
        await reopen();
        expect(rowFor(PLACE).textContent).toContain('Could not check');
        expect(rowFor(PLACE).textContent).not.toContain('Title cron.html');
        const release = hold('changes');
        await reopen();
        expect(rowFor(PLACE).textContent).toContain('Could not check');
        expect(headings()).not.toContain('Checking');
        release(); await settled();
        expect(rowFor(PLACE).textContent).toContain('Title cron.html');
      });

      it('a failed check of the folder on screen leaves no old count, in its list or in the picker', async () => {
        await start(ORIGINAL);
        await pickFolder();
        hostState.placeHandler = (input) => (typeof input.place === 'string' && input.changes !== false
          ? Promise.resolve(refusal('EXECUTION_FAILED')) : server(input));
        await click(document.querySelector<HTMLButtonElement>('#list-toggle')!);
        await click(listRefreshButton());
        expect(listText()).toContain('Could not check which documents changed.');
        hostState.placeHandler = (input) => (input.changesOf ? new Promise<ViewerResult>(() => {}) : server(input));
        await click(folderButton());
        expect(rowFor(PLACE).textContent).toContain('Could not check');
      });

      it('a list opened while the startup list loads asks stamps of its own, so the next opening checks nothing', async () => {
        const release = hold('names');
        await start(ORIGINAL);
        await click(main());
        release(); await settled();
        expect(changesAsked).toHaveLength(1);
        await reopen();
        expect(changesAsked).toHaveLength(1);
      });

      it.each([['and after it', false], ['also when it failed', true]])(
        'no group starts while a document is being opened, %s, with the list closed', async (_, fails) => {
          eightAhead();
          await start(ORIGINAL);
          const release = hold('changes');
          await click(main());
          await click(document.querySelector<HTMLButtonElement>('#list-toggle')!);
          if (fails) {
            const read = hostState.readHandler!;
            hostState.readHandler = async (request) => (request.arguments.actionId === 'readDocument' ? refusal('EXECUTION_FAILED') : read(request));
          }
          const from = hostState.calls.length;
          await click(rowFor('other.html'));
          await click(document.querySelector<HTMLButtonElement>('#panel-close')!);
          release(); await later();
          const sent = hostState.calls.slice(from).map((call) => String(call.arguments?.actionId));
          expect(sent).toContain('readDocument');
          expect(sent.indexOf('listWorkFolders')).toBeGreaterThan(sent.lastIndexOf('readDocument'));
          expect(changesAsked).toHaveLength(2);
        });

      it('no group starts while the opened document is still loading in its frame', async () => {
        eightAhead();
        await start(ORIGINAL);
        const release = hold('changes');
        await click(main());
        hostState.candidateAnswer = 'silent';
        await agentSelects(ONLY_ORIGINAL);
        release(); await later();
        expect(changesAsked).toHaveLength(1);
      });

      it('an answer that arrives while a row is pressed waits for the click, and that row opens once', async () => {
        await start(ORIGINAL);
        await click(main());
        folders.get(PLACE)!.documents[0]!.title = 'Renamed';
        const release = hold('changes');
        await reopen();
        const row = rowFor(PLACE);
        pointer(row, 'pointerdown');
        release(); await settled();
        expect(row.isConnected).toBe(true);
        expect(row.textContent).toContain('Title cron.html');
        pointer(row, 'pointerup');
        row.click();
        await later();
        expect(opened()).toBe(1);
        expect(shownHtml()).toContain('FOLDER-CRON');
      });

      it.each(['pointercancel', 'pointerup', 'blur', 'pointerleave', 'pointermove'])(
        'a press ended by %s draws what arrived meanwhile', async (end) => {
          await start(ORIGINAL);
          await click(main());
          addMockup();
          const release = hold('changes');
          await reopen();
          pointer(rowFor(PLACE), 'pointerdown');
          release(); await settled();
          expect(rowFor(PLACE).textContent).not.toContain('2 documents');
          if (end === 'blur') window.dispatchEvent(new Event('blur'));
          else if (end === 'pointerleave') pointer(document.documentElement, end);
          else pointer(window, end);
          await later();
          expect(rowFor(PLACE).textContent).toContain('2 documents');
        });

      const touch = (target: EventTarget, type: string, pointerType = 'touch', pointerId = 7): void => {
        const event = new MouseEvent(type, { bubbles: true, button: 0 });
        Object.defineProperties(event, {
          pointerType: { value: pointerType }, pointerId: { value: pointerId }, isPrimary: { value: pointerId === 7 },
        });
        target.dispatchEvent(event);
      };
      const nextTask = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0); });
      /** The picker with a changed answer held back, to be released while a row is pressed. */
      async function pickerAwaitingAnswer(): Promise<() => void> {
        await start(ORIGINAL);
        await click(main());
        addMockup();
        const release = hold('changes');
        await reopen();
        return release;
      }
      /** What a browser sends when a finger or pen lifts: the click comes in a later task. */
      function lift(row: HTMLElement, pointerType: string): void {
        touch(row, 'pointerup', pointerType);
        touch(row, 'pointerout', pointerType);
        touch(document.documentElement, 'pointerleave', pointerType);
      }

      it.each(['touch', 'pen'])('a %s tap keeps the rows until its click, and the tapped folder opens once', async (kind) => {
        const release = await pickerAwaitingAnswer();
        const row = rowFor(PLACE);
        touch(row, 'pointerdown', kind);
        release(); await settled();
        lift(row, kind);
        // A pen that has lifted still hovers, with no button down.
        if (kind === 'pen') touch(window, 'pointermove', kind);
        await nextTask(); await nextTask();
        expect(row.isConnected).toBe(true);
        expect(row.textContent).not.toContain('2 documents');
        row.click();
        await settled();
        expect(under('Documents changed in this task')).toEqual(['cron.html', 'new.html']);
      });

      it('a second finger neither takes over the press nor ends it', async () => {
        const release = await pickerAwaitingAnswer();
        const row = rowFor(PLACE);
        touch(row, 'pointerdown');
        release(); await settled();
        touch(rowFor('Original'), 'pointerdown', 'touch', 8);
        touch(window, 'pointerup', 'touch', 8);
        touch(window, 'pointercancel', 'touch', 8);
        await new Promise((resolve) => setTimeout(resolve, 600));
        expect(row.isConnected).toBe(true);
        lift(row, 'touch');
        await new Promise((resolve) => setTimeout(resolve, 600));
        expect(row.isConnected).toBe(false);
      });

      it('a cancelled touch shows the new answer at once', async () => {
        const release = await pickerAwaitingAnswer();
        touch(rowFor(PLACE), 'pointerdown');
        release(); await settled();
        touch(window, 'pointercancel');
        expect(rowFor(PLACE).textContent).toContain('2 documents');
      });

      it('a touch without a click, also after a long press, shows the new answer after half a second', async () => {
        const release = await pickerAwaitingAnswer();
        const row = rowFor(PLACE);
        touch(row, 'pointerdown');
        release(); await settled();
        await new Promise((resolve) => setTimeout(resolve, 600));
        expect(row.isConnected).toBe(true);
        lift(row, 'touch');
        await new Promise((resolve) => setTimeout(resolve, 400));
        expect(row.isConnected).toBe(true);
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(rowFor(PLACE).textContent).toContain('2 documents');
      });

      it('a group that waited in the queue lets the document the person opened meanwhile go first', async () => {
        folders.set('other', { status: 'ok', sharedChanged: false, updatedAt: 1, documents: [doc(ADDED, 'made.html')] });
        await start(ORIGINAL);
        await pickFolder();
        await showPicker(folderButton());
        originalHead += 1;
        let releaseNames!: () => void, releaseCheck!: () => void;
        const names = new Promise<void>((resolve) => { releaseNames = resolve; });
        const check = new Promise<void>((resolve) => { releaseCheck = resolve; });
        hostState.placeHandler = async (input) => {
          if (input.stamps) await names;
          if (typeof input.place === 'string' && input.changes !== false) await check;
          return server(input);
        };
        // The bar shows a folder document, so the picker opens from the folder's button.
        await click(folderButton());
        await click(folderButton());
        // The folder's own refresh queues behind the names, so the group that follows the names queues behind it.
        await click(document.querySelector<HTMLButtonElement>('#list-toggle')!);
        await click(listRefreshButton());
        releaseNames(); await settled();
        await click(rows().find((row) => row.classList.contains('list-more'))!);
        const from = hostState.calls.length;
        await click(rowFor('other.html'));
        releaseCheck(); await later();
        const sent = hostState.calls.slice(from).map((call) => (call.arguments.input as { changesOf?: string[] } | undefined)?.changesOf
          ? 'group' : String(call.arguments.actionId));
        expect(sent).toContain('openWorkDocument');
        expect(sent).toContain('group');
        expect(sent.indexOf('openWorkDocument')).toBeLessThan(sent.indexOf('group'));
      });

      it('keeps the newest check: a folder’s own list and the picker show what the later one found', async () => {
        await start(ORIGINAL);
        await pickFolder();
        addMockup();
        await showPicker(folderButton());
        expect(rowFor(PLACE).textContent).toContain('2 documents');
        const release = holdCheck();
        await agentSelects(SECOND);
        await click(document.querySelector<HTMLButtonElement>('#list-toggle')!);
        if (!under('Documents changed in this task').length) await click(document.querySelector<HTMLButtonElement>('#list-toggle')!);
        expect(under('Documents changed in this task')).toEqual(['cron.html', 'new.html']);
        release(); await settled();
      });

      it('writes the check of an opened folder document back to the picker', async () => {
        await start(ORIGINAL);
        await click(main());
        addMockup();
        await agentSelects(IN_PLACE);
        hostState.placeHandler = (input) => (input.changesOf ? new Promise<ViewerResult>(() => {}) : server(input));
        await showPicker(folderButton());
        expect(rowFor(PLACE).textContent).toContain('2 documents');
      });
    });

    describe('answer links', () => {
      const WORK = 'worktree/A';
      const ORIGINAL_PATH = 'docs/wireframe/cron.html';
      const OTHER_PATH = 'docs/wireframe/other.html';
      const WORK_PATH = `${WORK}/${ORIGINAL_PATH}`;
      const selections = (): ToolRequest[] => hostState.calls.filter((call) => ['select', 'selectUnnamed', 'openWorkDocument']
        .includes(call.arguments.actionId as string));
      const reads = (documentId: string): number => hostState.calls.filter((call) => call.arguments.actionId === 'readDocument'
        && (call.arguments.input as { documentId: string }).documentId === documentId).length;

      beforeEach(() => {
        folders = new Map([[WORK, { status: 'ok' as const, sharedChanged: false, updatedAt: Date.now(),
          documents: [doc(IN_PLACE, 'cron.html', true, ORIGINAL)] }]]);
      });

      it('shows the original or the work folder document of the same name, exactly as named', async () => {
        await start(ONLY_ORIGINAL);
        expect(await openLink(ORIGINAL_PATH)).toEqual({ status: 'opened' });
        expect(shownHtml()).toContain('ORIGINAL-CRON');
        expect(await openLink(WORK_PATH)).toEqual({ status: 'opened' });
        expect(shownHtml()).toContain('FOLDER-CRON');
        expect(await openLink(ORIGINAL_PATH)).toEqual({ status: 'opened' });
        expect(shownHtml()).toContain('ORIGINAL-CRON');
      });

      it('reads the document that is already shown again', async () => {
        await start(ORIGINAL);
        const before = reads(ORIGINAL);
        pages.set(ORIGINAL, 'ORIGINAL-EDITED');
        expect(await openLink(ORIGINAL_PATH)).toEqual({ status: 'opened' });
        expect(reads(ORIGINAL)).toBe(before + 1);
        expect(shownHtml()).toContain('ORIGINAL-EDITED');
      });

      it('never shows the original for a deleted work folder, and says which file was not opened', async () => {
        await start(ONLY_ORIGINAL);
        folders.get(WORK)!.gone = true;
        const from = selections().length;
        expect(await openLink(WORK_PATH)).toEqual({ status: 'cannot-open', reason: 'work-folder-gone' });
        expect(selections().length).toBe(from);
        expect(shownHtml()).toContain('ORIGINAL-OTHER');
        expect(lastError()).toContain(`${WORK_PATH} was not opened. The work folder was cleaned up. Below is the earlier document.`);
      });

      it('never shows the original when the folder on screen is deleted', async () => {
        await start(ONLY_ORIGINAL);
        await openLink(WORK_PATH);
        folders.get(WORK)!.gone = true;
        expect(await openLink(WORK_PATH)).toEqual({ status: 'cannot-open', reason: 'work-folder-gone' });
        expect(shownHtml()).toContain('FOLDER-CRON');
        expect(lastError()).toContain(`${WORK_PATH} could not be read again.`);
      });

      it('tells a missing file from a folder it does not read, in the original and in a work folder', async () => {
        await start(ONLY_ORIGINAL);
        const from = selections().length;
        expect(await openLink('docs/wireframe/none.html')).toEqual({ status: 'cannot-open', reason: 'not-found' });
        expect(await openLink('output/cron.html')).toEqual({ status: 'cannot-open', reason: 'outside-folders' });
        expect(await openLink(`${WORK}/docs/wireframe/other.html`)).toEqual({ status: 'cannot-open', reason: 'not-found' });
        expect(selections().length).toBe(from);
      });

      it.each([['CAPABILITY_DENIED', 'permission'], ['GIT_UNAVAILABLE', 'list-failed'], ['PLACE_CHECK_FAILED', 'list-failed']])(
        'does not call a work folder refusal %s "not found"', async (code, reason) => {
          hostState.placeHandler = () => refusal(code);
          await start(ONLY_ORIGINAL);
          expect(await openLink(WORK_PATH)).toEqual({ status: 'cannot-open', reason });
          expect(shownHtml()).toContain('ORIGINAL-OTHER');
        });

      it.each([['CONTENT_TOO_LARGE', 'too-large'], ['CONTENT_UNREADABLE', 'unreadable']])(
        'keeps the earlier document, and says so, when the read fails with %s', async (code, reason) => {
          await start(ONLY_ORIGINAL);
          const read = hostState.readHandler!;
          hostState.readHandler = async (request) => ((request.arguments.input as { documentId: string }).documentId === ORIGINAL
            ? refusal(code) : read(request));
          expect(await openLink(ORIGINAL_PATH)).toEqual({ status: 'cannot-open', reason });
          expect(shownHtml()).toContain('ORIGINAL-OTHER');
          expect(lastError()).toContain(`${ORIGINAL_PATH} was not opened.`);
          // The Host's selection goes back to what is on screen, or its notes would be refused.
          expect(selections().at(-1)!.arguments.input).toMatchObject({ documentId: ONLY_ORIGINAL });
        });

      it('keeps unsaved notes, and asks nothing more, when the file fails after the person agreed to leave them', async () => {
        await start(ONLY_ORIGINAL);
        const read = hostState.readHandler!;
        hostState.readHandler = async (request) => ((request.arguments.input as { documentId: string }).documentId === ORIGINAL
          ? refusal('CONTENT_TOO_LARGE') : read(request));
        emitProjection(host, { ...makeResult(ONLY_ORIGINAL, ++revision), structuredContent: {
          ...makeResult(ONLY_ORIGINAL, revision).structuredContent!,
          buttons: [{ id: 'confirmDiscard', label: 'Discard annotations?', enabled: true, confirmation: 'native' }] } });
        await settled();
        const box = document.querySelector<HTMLTextAreaElement>('.ae-desc textarea')!;
        box.value = 'unsaved words'; box.dispatchEvent(new Event('input', { bubbles: true }));
        const answer = hostState.actionHandler!;
        hostState.actionHandler = async (request) => (request.arguments.actionId === 'confirmDiscard'
          ? makeResult(ONLY_ORIGINAL, revision) : answer(request));
        expect(await openLink(ORIGINAL_PATH)).toEqual({ status: 'cannot-open', reason: 'too-large' });
        expect(selections().at(-1)!.arguments.input).toMatchObject({ documentId: ONLY_ORIGINAL });
        expect(document.querySelector<HTMLTextAreaElement>('.ae-desc textarea')!.value).toBe('unsaved words');
        expect(document.querySelector<HTMLElement>('#accept-selection')?.hidden ?? true).toBe(true);
        expect(lastError()).toContain(`${ORIGINAL_PATH} was not opened.`);
      });

      it('is busy while another link is being opened', async () => {
        await start(ONLY_ORIGINAL);
        const first = openLink(ORIGINAL_PATH);
        expect(await openLink(OTHER_PATH)).toEqual({ status: 'busy' });
        expect(await first).toEqual({ status: 'opened' });
      });

      it('says how many embedded screens are not shown', async () => {
        pages.set(ORIGINAL, '<!doctype html><body><iframe src="a.html"></iframe><iframe src="b.html"></iframe><noscript><iframe></iframe></noscript>');
        await start(ONLY_ORIGINAL);
        await openLink(ORIGINAL_PATH);
        const notice = document.querySelector<HTMLElement>('#embed-notice')!;
        expect(notice.hidden).toBe(false);
        expect(notice.textContent).toContain('Other screens embedded in this document (2) are not shown here.');
        // News, not a failure: nothing is in the error area, and the document starts below the strip.
        expect(document.querySelector<HTMLElement>('#error')!.hidden).toBe(true);
        expect(document.querySelector('#viewer-panel')!.classList.contains('has-embed-notice')).toBe(true);
        document.querySelector<HTMLButtonElement>('#embed-notice-close')!.click();
        expect(notice.hidden).toBe(true);
        expect(document.querySelector('#viewer-panel')!.classList.contains('has-embed-notice')).toBe(false);
        await openLink(OTHER_PATH);
        expect(notice.hidden).toBe(true);
      });

      // The Host offers the read binding but refuses it while a permission that reading needs is off.
      it.each([['UI_VIEW_UNSUPPORTED', { status: 'cannot-open', reason: 'permission' }], ['UI_VIEW_STALE', { status: 'cannot-open' }]])(
        'answers a binding refused with %s', async (code, outcome) => {
          await start(ONLY_ORIGINAL);
          hostState.capabilities = { experimental: { 'crewx/htmlViewerBinding': { version: 1 } } };
          host.onhostcontextchanged?.({ locale: 'en' });
          hostState.bindingFailure = { 'ui/crewx-html-view-begin': code };
          const before = reads(ORIGINAL);
          expect(await openLink(ORIGINAL_PATH)).toEqual(outcome);
          expect(reads(ORIGINAL)).toBe(before);
        });

      // The screen is mounted again with the list held back, as on a first open with a request waiting.
      async function mountWithWaitingLink(relativeName: string): Promise<Record<string, unknown>> {
        await host.onteardown?.();
        hostState.hosts.length = 0; hostState.calls.length = 0; hostState.tools.clear();
        const list = deferredOpen();
        hostState.listResponse = list.promise;
        setMarkup();
        await vi.resetModules();
        await import('./html-viewer');
        host = hostState.hosts[0]!;
        await settleUi();
        emitProjection(host, makeResult(ONLY_ORIGINAL, revision));
        const answer = openLink(relativeName);
        await settleUi();
        list.resolve(originalList());
        return answer;
      }

      it('reads only the asked document on a first open with a waiting link', async () => {
        expect(await mountWithWaitingLink(ORIGINAL_PATH)).toEqual({ status: 'opened' });
        expect(reads(ONLY_ORIGINAL)).toBe(0);
        expect(shownHtml()).toContain('ORIGINAL-CRON');
      });

      it('opens the previous document when that first link fails', async () => {
        expect(await mountWithWaitingLink('docs/wireframe/none.html')).toEqual({ status: 'cannot-open', reason: 'not-found' });
        expect(shownHtml()).toContain('ORIGINAL-OTHER');
        expect(lastError()).toContain('docs/wireframe/none.html was not opened.');
      });

      it('selects the previous document again when the first link fails at its read', async () => {
        const read = hostState.readHandler!;
        hostState.readHandler = async (request) => ((request.arguments.input as { documentId: string }).documentId === ORIGINAL
          ? refusal('CONTENT_TOO_LARGE') : read(request));
        expect(await mountWithWaitingLink(ORIGINAL_PATH)).toEqual({ status: 'cannot-open', reason: 'too-large' });
        expect(shownHtml()).toContain('ORIGINAL-OTHER');
        expect(lastError()).toContain(`${ORIGINAL_PATH} was not opened.`);
      });

      it('says the list could not be read', async () => {
        hostState.listResponse = refusal('FAILED');
        await host.onteardown?.();
        hostState.hosts.length = 0; hostState.tools.clear();
        setMarkup();
        await vi.resetModules();
        await import('./html-viewer');
        host = hostState.hosts[0]!;
        await settleUi();
        emitProjection(host, makeResult(null, revision));
        expect(await openLink(ORIGINAL_PATH)).toEqual({ status: 'cannot-open', reason: 'list-failed' });
      });
    });
  });
});
