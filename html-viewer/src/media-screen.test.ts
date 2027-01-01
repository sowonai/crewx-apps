/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import manifestText from '../manifest.json?raw';
import { APP_MEDIA_ROUTE_PREFIX } from '@crewx/sdk/app-media';
import { MEDIA_MESSAGE_NAMESPACE, MEDIA_ROUTE_PREFIX, mediaEntriesMessage } from './media-protocol';
import { createMediaScreen, MEDIA_ROOTS, type MediaRecord } from './media-screen';
import type { MediaContext, MediaCandidate } from './media-references';

const manifest = JSON.parse(manifestText) as {
  _meta: { 'dev.crewx': { definitionVersion: number; media: { kinds: string[]; roots: string[] } } };
};

const DOCUMENT_ID = `doc_${'a'.repeat(32)}`;
const EPOCH = 'b'.repeat(32);
const ORIGIN = 'https://sandbox.test';
const BASE = 'https://app.test/';

const nowSeconds = (): number => Math.floor(Date.now() / 1000);
const urlFor = (path: string, expiresAt = nowSeconds() + 1800): string =>
  `${ORIGIN}${MEDIA_ROUTE_PREFIX}k1/${encodeURIComponent(path)}.${expiresAt}`;

interface FakeHostOptions {
  readonly kinds?: readonly string[];
  readonly refuse?: (path: string) => boolean;
  readonly expiresAt?: () => number;
}

// A Host stand-in: it answers `crewx/media/sign` in request order, with a route URL for each file it signs.
function fakeHost(options: FakeHostOptions = {}) {
  const kinds = options.kinds ?? ['image', 'image-svg'];
  const request = vi.fn(async (method: string, params: unknown) => {
    const requests = (params as { requests: Array<{ path: string }> }).requests;
    return {
      results: requests.map((item) => (options.refuse?.(item.path)
        ? { path: item.path, ok: false, code: 'UNAVAILABLE' }
        : { path: item.path, ok: true, url: urlFor(item.path, options.expiresAt?.()), expiresAt: options.expiresAt?.() ?? nowSeconds() + 1800 })),
      method,
    };
  });
  return {
    request,
    host: {
      getHostCapabilities: () => ({ 'crewx/media': { version: 1, kinds: [...kinds] } }),
      request: request as (method: string, params: Record<string, unknown>) => Promise<unknown>,
    },
  };
}

function frameWindow() {
  return { postMessage: vi.fn() };
}

function recordFor(screen: ReturnType<typeof createMediaScreen>, context: MediaContext, win = frameWindow()): { record: MediaRecord; win: ReturnType<typeof frameWindow> } {
  const record = screen.open({ documentId: DOCUMENT_ID, documentEpoch: EPOCH }, context, new Map());
  record.element = { contentWindow: win } as unknown as HTMLIFrameElement;
  return { record, win };
}

function messageFrom(source: unknown, data: unknown): MessageEvent {
  return { source, data } as unknown as MessageEvent;
}

const signRequest = (paths: string[]) => ({
  namespace: MEDIA_MESSAGE_NAMESPACE, version: 1, type: 'sign', documentId: DOCUMENT_ID, documentEpoch: EPOCH, paths,
});

const DOC_CONTEXT: MediaContext = { directory: 'docs/wireframe', roots: MEDIA_ROOTS, kinds: new Set(['image', 'image-svg']) };

describe('media-screen scope', () => {
  it('declares the same roots as the manifest, and the manifest carries the media declaration this version reads', () => {
    const declared = manifest._meta['dev.crewx'].media;
    expect(declared.roots).toEqual(MEDIA_ROOTS);
    expect(declared.kinds).toEqual(['image', 'image-svg']);
    expect(manifest._meta['dev.crewx'].definitionVersion).toBe(18);
  });

  it('uses the same sandbox route prefix as the SDK', () => {
    expect(MEDIA_ROUTE_PREFIX).toBe(APP_MEDIA_ROUTE_PREFIX);
  });

  it('covers a document only when the Host supports images and the folder is inside a declared root', () => {
    const { host } = fakeHost({ kinds: ['image'] });
    const screen = createMediaScreen(host, MEDIA_ROOTS, BASE);
    expect(screen.contextFor('docs/wireframe')?.kinds).toEqual(new Set(['image']));
    expect(screen.contextFor('docs/architecture/research/x')).not.toBeNull();
    expect(screen.contextFor('docs/prototypes')).not.toBeNull();
    expect(screen.contextFor('docs/other')).toBeNull();
    expect(screen.contextFor('docs/wireframe-old')).toBeNull();
    expect(screen.contextFor('docs/wireframe/../x')).toBeNull();
    expect(screen.contextFor(undefined)).toBeNull();
    const noImage = createMediaScreen(fakeHost({ kinds: [] }).host, MEDIA_ROOTS, BASE);
    expect(noImage.contextFor('docs/wireframe')).toBeNull();
  });

  it('adds image-svg only when the Host advertises it', () => {
    const screen = createMediaScreen(fakeHost({ kinds: ['image'] }).host, MEDIA_ROOTS, BASE);
    expect(screen.contextFor('docs/wireframe')!.kinds.has('image-svg')).toBe(false);
  });
});

describe('media-screen sign', () => {
  it('signs in bounded batches, in request order, and leaves out what the Host refuses', async () => {
    const { host, request } = fakeHost({ refuse: (path) => path.endsWith('/refused.png') });
    const screen = createMediaScreen(host, MEDIA_ROOTS, BASE);
    const candidates: MediaCandidate[] = Array.from({ length: 130 }, (_, index) => ({
      path: `docs/wireframe/assets/${index}.png`, kind: 'image' as const, reference: `assets/${index}.png`, referenced: true,
    }));
    candidates.push({ path: 'docs/wireframe/refused.png', kind: 'image', reference: 'refused.png', referenced: true });
    const signed = await screen.sign(candidates, () => true);
    expect(request).toHaveBeenCalledTimes(3);
    const sizes = request.mock.calls.map(([, params]) => (params as { requests: unknown[] }).requests.length);
    // 131 candidates (130 files and one the Host refuses) go out as 64, 64 and 3.
    expect(sizes).toEqual([64, 64, 3]);
    expect(signed?.size).toBe(130);
    expect(signed?.get('docs/wireframe/assets/7.png')?.url).toBe(urlFor('docs/wireframe/assets/7.png', signed?.get('docs/wireframe/assets/7.png')?.expiresAt));
    expect(signed?.has('docs/wireframe/refused.png')).toBe(false);
  });

  it('stops and returns null once the document is no longer current, without another Host call', async () => {
    const { host, request } = fakeHost();
    const screen = createMediaScreen(host, MEDIA_ROOTS, BASE);
    let current = true;
    const candidates = Array.from({ length: 70 }, (_, index) => ({ path: `docs/wireframe/${index}.png`, kind: 'image' as const, reference: '', referenced: true }));
    const pending = screen.sign(candidates, () => current);
    current = false;
    expect(await pending).toBeNull();
    expect(request.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it('names the screen origin and the origins of the signed URLs, resolving a path-only URL against the screen', () => {
    const screen = createMediaScreen(fakeHost().host, MEDIA_ROOTS, BASE);
    expect(screen.imageOrigins([{ url: urlFor('docs/wireframe/a.png'), expiresAt: 1, kind: 'image', retryAt: 0 }])).toEqual(['https://app.test', ORIGIN]);
    expect(screen.imageOrigins([{ url: `${MEDIA_ROUTE_PREFIX}k1/x.1`, expiresAt: 1, kind: 'image', retryAt: 0 }])).toEqual(['https://app.test']);
  });

  it('names the screen origin even when nothing is signed, so an image a script creates later is not blocked', () => {
    const screen = createMediaScreen(fakeHost().host, MEDIA_ROOTS, BASE);
    expect(screen.imageOrigins([])).toEqual(['https://app.test']);
  });

  it('names no origin for a screen that is not on an http(s) base', () => {
    const screen = createMediaScreen(fakeHost().host, MEDIA_ROOTS, 'file:///app/index.html');
    expect(screen.imageOrigins([])).toEqual([]);
  });
});

describe('media-screen receive', () => {
  it('signs a path the frame asks for and answers only its own frame, with the entries', async () => {
    const { host, request } = fakeHost();
    const screen = createMediaScreen(host, MEDIA_ROOTS, BASE);
    const { record, win } = recordFor(screen, DOC_CONTEXT);
    await screen.receive(messageFrom(win, signRequest(['docs/wireframe/assets/new.png'])), record);
    expect(request).toHaveBeenCalledTimes(1);
    expect(win.postMessage).toHaveBeenCalledTimes(1);
    const [message, target] = win.postMessage.mock.calls[0]!;
    expect(target).toBe('*');
    expect(message).toMatchObject({ namespace: MEDIA_MESSAGE_NAMESPACE, type: 'entries', documentId: DOCUMENT_ID, documentEpoch: EPOCH });
    expect((message as { entries: Array<{ path: string }> }).entries.map((entry) => entry.path)).toEqual(['docs/wireframe/assets/new.png']);
    expect(record.signed.has('docs/wireframe/assets/new.png')).toBe(true);
  });

  it('ignores a message from another source, from another epoch, with an extra field, or with a path that is not normalised', async () => {
    const { host, request } = fakeHost({ kinds: ['image'] });
    const screen = createMediaScreen(host, MEDIA_ROOTS, BASE);
    const { record, win } = recordFor(screen, { ...DOC_CONTEXT, kinds: new Set(['image']) });
    await screen.receive(messageFrom(frameWindow(), signRequest(['docs/wireframe/a.png'])), record);
    await screen.receive(messageFrom(win, { ...signRequest(['docs/wireframe/a.png']), documentEpoch: 'c'.repeat(32) }), record);
    await screen.receive(messageFrom(win, signRequest(['docs/wireframe/../../etc/x.png'])), record);
    await screen.receive(messageFrom(win, { ...signRequest(['docs/wireframe/a.png']), extra: true }), record);
    expect(request).not.toHaveBeenCalled();
    expect(win.postMessage).not.toHaveBeenCalled();
  });

  it('refuses at once a path whose kind the Host does not advertise for this mount, without a Host call', async () => {
    const { host, request } = fakeHost({ kinds: ['image'] });
    const screen = createMediaScreen(host, MEDIA_ROOTS, BASE);
    const { record, win } = recordFor(screen, { ...DOC_CONTEXT, kinds: new Set(['image']) });
    await screen.receive(messageFrom(win, signRequest(['docs/wireframe/assets/shared/brand-mark.svg'])), record);
    expect(request).not.toHaveBeenCalled();
    expect(win.postMessage).toHaveBeenCalledTimes(1);
    const [message] = win.postMessage.mock.calls[0]!;
    expect((message as { entries: unknown }).entries).toEqual([{ path: 'docs/wireframe/assets/shared/brand-mark.svg', url: null }]);
    screen.dispose(record);
  });

  it('refuses at once a path outside the declared roots, and signs the rest of the same message', async () => {
    const { host, request } = fakeHost();
    const screen = createMediaScreen(host, MEDIA_ROOTS, BASE);
    const { record, win } = recordFor(screen, DOC_CONTEXT);
    await screen.receive(messageFrom(win, signRequest(['docs/other/a.png', 'docs/wireframe/ok.png'])), record);
    expect(request).toHaveBeenCalledTimes(1);
    const entries = (win.postMessage.mock.calls[0]![0] as { entries: Array<{ path: string; url: string | null }> }).entries;
    expect(entries.map((entry) => [entry.path, entry.url === null])).toEqual([
      ['docs/other/a.png', true],
      ['docs/wireframe/ok.png', false],
    ]);
    screen.dispose(record);
  });
});

describe('media-screen renewal and disposal', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-10T00:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('renews a URL ten minutes before it expires, pushes the new URL to the frame, and stops after dispose', async () => {
    const start = Math.floor(Date.now() / 1000);
    let expiresAt = start + 11 * 60;
    const { host, request } = fakeHost({ expiresAt: () => expiresAt });
    const screen = createMediaScreen(host, MEDIA_ROOTS, BASE);
    const signed = new Map([['docs/wireframe/a.png', { url: urlFor('docs/wireframe/a.png', expiresAt), expiresAt, kind: 'image' as const, retryAt: 0 }]]);
    const win = frameWindow();
    const record = screen.open({ documentId: DOCUMENT_ID, documentEpoch: EPOCH }, DOC_CONTEXT, signed);
    record.element = { contentWindow: win } as unknown as HTMLIFrameElement;
    screen.schedule(record);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(request).toHaveBeenCalledTimes(1);
    expect(win.postMessage).toHaveBeenCalledTimes(1);
    const entries = (win.postMessage.mock.calls[0]![0] as { entries: Array<{ url: string }> }).entries;
    expect(entries[0]!.url).toBe(urlFor('docs/wireframe/a.png', expiresAt));
    screen.dispose(record);
    expect(record.signed.size).toBe(0);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('paces a refused renewal, so a refusal is not retried in a loop', async () => {
    const start = Math.floor(Date.now() / 1000);
    const expiresAt = start + 11 * 60;
    const { host, request } = fakeHost({ refuse: () => true, expiresAt: () => expiresAt });
    const screen = createMediaScreen(host, MEDIA_ROOTS, BASE);
    const signed = new Map([['docs/wireframe/a.png', { url: urlFor('docs/wireframe/a.png', expiresAt), expiresAt, kind: 'image' as const, retryAt: 0 }]]);
    const win = frameWindow();
    const record = screen.open({ documentId: DOCUMENT_ID, documentEpoch: EPOCH }, DOC_CONTEXT, signed);
    record.element = { contentWindow: win } as unknown as HTMLIFrameElement;
    screen.schedule(record);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(request).toHaveBeenCalledTimes(1);
    expect(win.postMessage).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(request).toHaveBeenCalledTimes(2);
    screen.dispose(record);
  });
});

describe('media-screen redact', () => {
  it('replaces a signed URL with its workspace path, any other route URL with a marker, and leaves binary data alone', () => {
    const screen = createMediaScreen(fakeHost().host, MEDIA_ROOTS, BASE);
    const url = urlFor('docs/wireframe/a.png');
    const record = screen.open({ documentId: DOCUMENT_ID, documentEpoch: EPOCH }, DOC_CONTEXT, new Map([
      ['docs/wireframe/a.png', { url, expiresAt: 1, kind: 'image' as const, retryAt: 0 }],
    ]));
    const bytes = new Uint8Array([1, 2, 3]);
    const value = {
      text: `see ${url} and ${urlFor('docs/wireframe/b.png')}`,
      list: [url],
      bytes,
      plain: 'no route here',
    };
    const redacted = screen.redact(value, record);
    expect(redacted.text).toBe('see docs/wireframe/a.png and [media]');
    expect(redacted.list).toEqual(['docs/wireframe/a.png']);
    expect(redacted.bytes).toBe(bytes);
    expect(redacted.plain).toBe('no route here');
    expect(JSON.stringify(redacted)).not.toContain('/__crewx/mcp-app-sandbox/media/');
  });

  it('removes a route URL even with no record, and keeps a value without a route as the same string', () => {
    const screen = createMediaScreen(fakeHost().host, MEDIA_ROOTS, BASE);
    expect(screen.redact({ t: `x ${urlFor('docs/wireframe/a.png')}` }, null).t).toBe('x [media]');
    const plain = 'a long plain string';
    expect(screen.redact(plain, null)).toBe(plain);
  });
});

describe('media protocol messages', () => {
  it('builds an entries message only from a valid identity', () => {
    expect(() => mediaEntriesMessage({ documentId: 'bad', documentEpoch: EPOCH }, [])).toThrow();
    expect(mediaEntriesMessage({ documentId: DOCUMENT_ID, documentEpoch: EPOCH }, [{ path: 'docs/wireframe/a.png', url: urlFor('docs/wireframe/a.png') }]).entries).toHaveLength(1);
  });
});

describe('media-screen refusals', () => {
  it('answers a path the Host refuses with a null URL, once signing has worked for the document', async () => {
    const { host } = fakeHost({ refuse: (path) => path.endsWith('/refused.png') });
    const screen = createMediaScreen(host, MEDIA_ROOTS, BASE);
    const { record, win } = recordFor(screen, DOC_CONTEXT);
    record.signed.set('docs/wireframe/ok.png', { url: urlFor('docs/wireframe/ok.png'), expiresAt: nowSeconds() + 1800, kind: 'image', retryAt: 0 });
    await screen.receive(messageFrom(win, signRequest(['docs/wireframe/refused.png', 'docs/wireframe/ok2.png'])), record);
    const message = win.postMessage.mock.calls[0]?.[0] as { entries: Array<{ path: string; url: string | null }> };
    expect(message.entries.map((entry) => [entry.path, entry.url === null])).toEqual([
      ['docs/wireframe/ok2.png', false],
      ['docs/wireframe/refused.png', true],
    ]);
    screen.dispose(record);
  });

  it('gives no answer for a refused path while nothing in the document has been signed, as on a remote screen', async () => {
    const { host } = fakeHost({ refuse: () => true });
    const screen = createMediaScreen(host, MEDIA_ROOTS, BASE);
    const { record, win } = recordFor(screen, DOC_CONTEXT);
    await screen.receive(messageFrom(win, signRequest(['docs/wireframe/refused.png'])), record);
    expect(win.postMessage).not.toHaveBeenCalled();
    screen.dispose(record);
  });
});
