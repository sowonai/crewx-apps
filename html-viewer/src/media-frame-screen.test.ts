import { afterEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { mediaScriptBody } from './media-script';
import { createMediaScreen, MEDIA_ROOTS, type MediaRecord } from './media-screen';
import type { MediaContext } from './media-references';

// The document frame and the screen, wired together: the injected script runs in a jsdom window, and every sign message it posts
// goes to the screen's receive, whose answer goes back into the frame. This is the path a script-created image takes.

const DOCUMENT_ID = `doc_${'a'.repeat(32)}`;
const EPOCH = '1'.repeat(32);
const DIRECTORY = 'docs/wireframe';
const BASE = 'https://app.test/';
const SERVICE_ROW = '<tr><td><span class="provider-dot"><img src="assets/shared/brand-mark.svg" alt="Service A"></span></td></tr>';

const doms: Array<{ window: { close(): void } }> = [];

afterEach(() => {
  for (const dom of doms.splice(0)) dom.window.close();
});

function createFrame(body: string) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>${body}</body></html>`, {
    runScripts: 'dangerously',
    url: 'https://fixture.test/',
  });
  doms.push(dom);
  const window = dom.window as unknown as Window & typeof globalThis;
  // In a top-level window the parent is the window itself, so the script's parent.postMessage is this property: recorded, not delivered.
  const sent: unknown[] = [];
  Object.defineProperty(window, 'postMessage', {
    configurable: true,
    writable: true,
    value: (message: unknown): void => {
      sent.push(message);
    },
  });
  window.eval(mediaScriptBody({ documentId: DOCUMENT_ID, documentEpoch: EPOCH, directory: DIRECTORY, table: {} }));
  return { window, document: window.document, sent };
}

describe('media frame and screen: a script-created image the Host does not advertise', () => {
  it('ends absent, and not on its raw path, when the mount does not advertise its kind', async () => {
    // A mount whose Host advertises raster images only, as a mount made while image-svg is off.
    const host = {
      getHostCapabilities: () => ({ 'crewx/media': { version: 1, kinds: ['image'] } }),
      request: vi.fn(async () => ({ results: [] })),
    };
    const screen = createMediaScreen(host, MEDIA_ROOTS, BASE);
    const context: MediaContext = { directory: DIRECTORY, roots: MEDIA_ROOTS, kinds: new Set(['image']) };
    const frame = createFrame('<table><tbody id="run-tbody"></tbody></table>');
    // The frame's element as the screen sees it: the screen posts into it, and its sign messages come from it.
    const frameSource = {
      postMessage: (message: unknown): void => {
        // postMessage copies its data into the receiving realm; the copy here does the same, so the frame's objects pass the screen's checks.
        frame.window.dispatchEvent(new frame.window.MessageEvent('message', { data: structuredClone(message), source: frame.window.parent }));
      },
    };
    const record: MediaRecord = screen.open({ documentId: DOCUMENT_ID, documentEpoch: EPOCH }, context, new Map());
    record.element = { contentWindow: frameSource } as unknown as HTMLIFrameElement;

    // The mockup writes its provider rows with one innerHTML assignment, after the script has run.
    frame.document.getElementById('run-tbody')!.innerHTML = Array.from({ length: 14 }, () => SERVICE_ROW).join('');
    for (let round = 0; round < 5; round += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      for (const data of frame.sent.splice(0)) {
        await screen.receive({ source: frameSource, data: structuredClone(data) } as unknown as MessageEvent, record);
      }
    }

    const sources = Array.from(frame.document.querySelectorAll('img')).map((img) => img.getAttribute('src'));
    expect(sources).toHaveLength(14);
    expect(sources.every((source) => source === null)).toBe(true);
    expect(host.request).not.toHaveBeenCalled();
    screen.dispose(record);
  });
});
