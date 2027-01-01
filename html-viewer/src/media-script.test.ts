import { afterEach, describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { APP_MEDIA_ROUTE_PREFIX } from '@crewx/sdk/app-media';
import { MEDIA_MESSAGE_NAMESPACE, MEDIA_MESSAGE_VERSION, MEDIA_ROUTE_PREFIX, mediaEntriesMessage } from './media-protocol';
import { mediaScriptBody } from './media-script';

const DOCUMENT_ID = `doc_${'a'.repeat(32)}`;
const EPOCH = '1'.repeat(32);
const DIRECTORY = 'docs/wireframe';
const IDENTITY = { documentId: DOCUMENT_ID, documentEpoch: EPOCH };
const A_PATH = `${DIRECTORY}/assets/a.png`;
const B_PATH = `${DIRECTORY}/assets/b.png`;
const NEW_PATH = `${DIRECTORY}/assets/new.png`;
const ONE_PATH = `${DIRECTORY}/assets/one.png`;
const TWO_PATH = `${DIRECTORY}/assets/two.png`;
const LOGO_PATH = `${DIRECTORY}/assets/shared/service-logo.svg`;
const BRAND_PATH = `${DIRECTORY}/assets/brand/logo.png`;
const SIGNED_A = `https://sandbox.test${MEDIA_ROUTE_PREFIX}k1/AAAA.BBBB`;
const SIGNED_A2 = `https://sandbox.test${MEDIA_ROUTE_PREFIX}k1/CCCC.DDDD`;
const SIGNED_B = `https://sandbox.test${MEDIA_ROUTE_PREFIX}k1/EEEE.FFFF`;
const SIGNED_NEW = `https://sandbox.test${MEDIA_ROUTE_PREFIX}k1/GGGG.HHHH`;
// A data: copy, as the screen gives for an image the Host could not sign.
const LOGO_COPY = 'data:image/svg+xml;base64,PHN2Zy8+';

// jsdom ships without type declarations in this app, so the window is typed by the parts the tests use.
type OpenWindow = { window: { close(): void } };
const openWindows: OpenWindow[] = [];

interface Frame {
  readonly window: Window & typeof globalThis;
  readonly document: Document;
  /** Every message the script posted to its parent, with the target origin it used. */
  readonly sent: Array<[unknown, string]>;
}

afterEach(() => {
  for (const dom of openWindows.splice(0)) dom.window.close();
});

function createFrame(table: Record<string, string> = {}, body = ''): Frame {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>${body}</body></html>`, {
    runScripts: 'dangerously',
    url: 'https://fixture.test/',
  });
  openWindows.push(dom);
  const window = dom.window as unknown as Window & typeof globalThis;
  // In a top-level window parent is the window itself, so the script's parent.postMessage is this property. It is recorded, not delivered.
  const sent: Array<[unknown, string]> = [];
  Object.defineProperty(window, 'postMessage', {
    configurable: true,
    writable: true,
    value: (message: unknown, target: string): void => {
      sent.push([message, target]);
    },
  });
  window.eval(mediaScriptBody({ documentId: DOCUMENT_ID, documentEpoch: EPOCH, directory: DIRECTORY, table }));
  return { window, document: window.document, sent };
}

function fromParent(frame: Frame, data: unknown, source: unknown = frame.window.parent): void {
  frame.window.dispatchEvent(new frame.window.MessageEvent('message', { data, source: source as MessageEventSource | null }));
}

function entriesFor(url: string, path = NEW_PATH): ReturnType<typeof mediaEntriesMessage> {
  return mediaEntriesMessage(IDENTITY, [{ path, url }]);
}

function signFor(paths: string[]): unknown {
  return { namespace: MEDIA_MESSAGE_NAMESPACE, version: MEDIA_MESSAGE_VERSION, type: 'sign', documentId: DOCUMENT_ID, documentEpoch: EPOCH, paths };
}

function element<T extends Element>(frame: Frame, selector: string): T {
  const found = frame.document.querySelector<T>(selector);
  if (!found) throw new Error(`missing ${selector}`);
  return found;
}

const tick = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

describe('media script: the route prefix matches the SDK', () => {
  it('uses the sandbox route the SDK signs for', () => {
    expect(MEDIA_ROUTE_PREFIX).toBe(APP_MEDIA_ROUTE_PREFIX);
  });
});

describe('media script: table paths are replaced before the browser fetches', () => {
  it('replaces a table path written to the src property at once', () => {
    const frame = createFrame({ [A_PATH]: SIGNED_A }, '<img id="a">');
    const img = element<HTMLImageElement>(frame, '#a');
    img.src = 'assets/a.png';
    expect(img.getAttribute('src')).toBe(SIGNED_A);
  });

  it('replaces a table path written with setAttribute, and drops a query or fragment for the lookup', () => {
    const frame = createFrame({ [A_PATH]: SIGNED_A }, '<img id="a">');
    const img = element<HTMLImageElement>(frame, '#a');
    img.setAttribute('src', 'assets/a.png?v=2#top');
    expect(img.getAttribute('src')).toBe(SIGNED_A);
  });

  it('replaces the candidates of a srcset that are all in the table', () => {
    const frame = createFrame({ [A_PATH]: SIGNED_A, [B_PATH]: SIGNED_B }, '<img id="a">');
    const img = element<HTMLImageElement>(frame, '#a');
    img.srcset = 'assets/a.png 1x, assets/b.png 2x';
    expect(img.getAttribute('srcset')).toBe(`${SIGNED_A} 1x, ${SIGNED_B} 2x`);
  });

  it('leaves a value that is not an image in the workspace exactly as written', () => {
    const frame = createFrame({ [A_PATH]: SIGNED_A }, '<img id="a">');
    const img = element<HTMLImageElement>(frame, '#a');
    const values = [
      'https://cdn.example.test/a.png', '//cdn.example.test/a.png', '/root.png', '../../../outside.png',
      'assets/app.js', '#frag', 'data:image/png;base64,AAAA',
    ];
    for (const value of values) {
      img.src = value;
      expect(img.getAttribute('src')).toBe(value);
    }
    expect(frame.sent).toEqual([]);
  });
});

describe('media script: images the document creates later', () => {
  it('rewrites an img that innerHTML adds to the document', async () => {
    const frame = createFrame({ [A_PATH]: SIGNED_A }, '<div id="host"></div>');
    element<HTMLElement>(frame, '#host').innerHTML = '<img id="late" src="assets/a.png">';
    await tick();
    expect(element<HTMLImageElement>(frame, '#late').getAttribute('src')).toBe(SIGNED_A);
  });

  it('rewrites an img that innerHTML adds inside a shadow root', async () => {
    const frame = createFrame({ [A_PATH]: SIGNED_A }, '<div id="host"></div>');
    const root = element<HTMLElement>(frame, '#host').attachShadow({ mode: 'open' });
    root.innerHTML = '<img id="inside" src="assets/a.png">';
    await tick();
    expect(root.querySelector<HTMLImageElement>('#inside')!.getAttribute('src')).toBe(SIGNED_A);
  });

  it('rewrites a shadow-root img that a script creates and sets after the root exists', async () => {
    const frame = createFrame({ [A_PATH]: SIGNED_A }, '<div id="host"></div>');
    const root = element<HTMLElement>(frame, '#host').attachShadow({ mode: 'closed' });
    const img = frame.document.createElement('img');
    root.appendChild(img);
    img.src = 'assets/a.png';
    await tick();
    expect(img.getAttribute('src')).toBe(SIGNED_A);
  });
});

describe('media script: data-logo swaps', () => {
  it('shows the data copy and the signed URL each click asks for, as the model picker does', () => {
    const frame = createFrame(
      { [LOGO_PATH]: LOGO_COPY, [BRAND_PATH]: SIGNED_B },
      '<img id="logo" data-logo="assets/shared/service-logo.svg"><img id="brand" data-logo="assets/brand/logo.png">',
    );
    for (const id of ['logo', 'brand']) {
      const img = element<HTMLImageElement>(frame, `#${id}`);
      img.addEventListener('click', () => {
        img.src = img.dataset['logo']!;
      });
    }
    element<HTMLImageElement>(frame, '#logo').dispatchEvent(new frame.window.MouseEvent('click'));
    expect(element<HTMLImageElement>(frame, '#logo').getAttribute('src')).toBe(LOGO_COPY);
    element<HTMLImageElement>(frame, '#brand').dispatchEvent(new frame.window.MouseEvent('click'));
    expect(element<HTMLImageElement>(frame, '#brand').getAttribute('src')).toBe(SIGNED_B);
  });
});

describe('media script: a path the table does not hold goes through the screen once', () => {
  it('asks for it, leaves the src as it was while it waits, then sets the signed URL', async () => {
    const frame = createFrame({}, '<img id="new">');
    const img = element<HTMLImageElement>(frame, '#new');
    img.src = 'assets/new.png';
    expect(img.hasAttribute('src')).toBe(false);
    await tick();
    expect(frame.sent).toEqual([[signFor([NEW_PATH]), '*']]);
    fromParent(frame, entriesFor(SIGNED_NEW));
    expect(img.getAttribute('src')).toBe(SIGNED_NEW);
  });

  it('puts the paths of one macrotask into one message, without duplicates', async () => {
    const frame = createFrame({}, '<img id="one"><img id="two"><img id="again">');
    element<HTMLImageElement>(frame, '#one').src = 'assets/one.png';
    element<HTMLImageElement>(frame, '#two').src = 'assets/two.png';
    element<HTMLImageElement>(frame, '#again').src = 'assets/one.png';
    await tick();
    expect(frame.sent).toEqual([[signFor([ONE_PATH, TWO_PATH]), '*']]);
  });
});

describe('media script: messages from the screen', () => {
  // Each case is the message and the source it arrives from. Only the first case has a source other than the parent.
  const refused: Array<[string, (frame: Frame) => [data: unknown, source: unknown]]> = [
    ['a source other than the parent', () => [entriesFor(SIGNED_NEW), null]],
    ['another document epoch', frame => [{ ...entriesFor(SIGNED_NEW), documentEpoch: '2'.repeat(32) }, frame.window.parent]],
    ['another document', frame => [{ ...entriesFor(SIGNED_NEW), documentId: `doc_${'b'.repeat(32)}` }, frame.window.parent]],
    ['an extra key', frame => [{ ...entriesFor(SIGNED_NEW), extra: true }, frame.window.parent]],
    ['a URL off the media route', frame => [entriesFor('https://evil.example.test/x.png'), frame.window.parent]],
    ['another namespace', frame => [{ ...entriesFor(SIGNED_NEW), namespace: 'crewx:other' }, frame.window.parent]],
    ['a sign message sent back', frame => [signFor([NEW_PATH]), frame.window.parent]],
  ];

  it.each(refused)('ignores an entries message from %s', (_label, make) => {
    const frame = createFrame({}, '<img id="new">');
    const img = element<HTMLImageElement>(frame, '#new');
    img.src = 'assets/new.png';
    const [data, source] = make(frame);
    fromParent(frame, data, source);
    expect(img.hasAttribute('src')).toBe(false);
    fromParent(frame, entriesFor(SIGNED_NEW));
    expect(img.getAttribute('src')).toBe(SIGNED_NEW);
  });

  it('re-points an image that holds the old URL when the screen renews the path, including a srcset', () => {
    const frame = createFrame({ [A_PATH]: SIGNED_A }, '<img id="a"><img id="s">');
    const img = element<HTMLImageElement>(frame, '#a');
    const srcset = element<HTMLImageElement>(frame, '#s');
    img.src = 'assets/a.png';
    srcset.srcset = 'assets/a.png 1x';
    expect(img.getAttribute('src')).toBe(SIGNED_A);
    expect(srcset.getAttribute('srcset')).toBe(`${SIGNED_A} 1x`);
    fromParent(frame, mediaEntriesMessage(IDENTITY, [{ path: A_PATH, url: SIGNED_A2 }]));
    expect(img.getAttribute('src')).toBe(SIGNED_A2);
    expect(srcset.getAttribute('srcset')).toBe(`${SIGNED_A2} 1x`);
    // The table holds the renewed URL, so a later write of the same path gets it.
    img.src = 'assets/a.png';
    expect(img.getAttribute('src')).toBe(SIGNED_A2);
  });

  it('asks for a fresh URL once when a route image fails, and not again for the URL it gets', async () => {
    const frame = createFrame({ [A_PATH]: SIGNED_A }, '<img id="a">');
    const img = element<HTMLImageElement>(frame, '#a');
    img.src = 'assets/a.png';
    img.dispatchEvent(new frame.window.Event('error'));
    img.dispatchEvent(new frame.window.Event('error'));
    await tick();
    expect(frame.sent).toEqual([[signFor([A_PATH]), '*']]);
    fromParent(frame, mediaEntriesMessage(IDENTITY, [{ path: A_PATH, url: SIGNED_A2 }]));
    expect(img.getAttribute('src')).toBe(SIGNED_A2);
    img.dispatchEvent(new frame.window.Event('error'));
    await tick();
    expect(frame.sent).toHaveLength(1);
  });
});

describe('media script: a path the screen refuses is absent', () => {
  const MADE_PATH = `${DIRECTORY}/assets/made.png`;
  const refusal = (path: string): unknown => mediaEntriesMessage(IDENTITY, [{ path, url: null }]);

  it('removes the src a page set to a refused path, once the screen answers', async () => {
    const frame = createFrame({ [A_PATH]: SIGNED_A }, '<img id="new">');
    const img = element<HTMLImageElement>(frame, '#new');
    img.src = 'assets/a.png';
    expect(img.getAttribute('src')).toBe(SIGNED_A);
    img.src = 'assets/new.png';
    expect(img.getAttribute('src')).toBe(SIGNED_A);
    await tick();
    expect(frame.sent).toEqual([[signFor([NEW_PATH]), '*']]);
    fromParent(frame, refusal(NEW_PATH));
    expect(img.hasAttribute('src')).toBe(false);
  });

  it('removes an image innerHTML creates with a refused path, and sets the others', async () => {
    const frame = createFrame({}, '<div id="host"></div>');
    element(frame, '#host').innerHTML = '<img id="made" src="assets/made.png"><img id="ok" src="assets/new.png">';
    await tick();
    await tick();
    expect(frame.sent).toEqual([[signFor([MADE_PATH, NEW_PATH]), '*']]);
    fromParent(frame, mediaEntriesMessage(IDENTITY, [{ path: MADE_PATH, url: null }, { path: NEW_PATH, url: SIGNED_NEW }]));
    expect(element(frame, '#made').hasAttribute('src')).toBe(false);
    expect(element(frame, '#ok').getAttribute('src')).toBe(SIGNED_NEW);
  });

  it('drops a refused candidate from a srcset and writes the rest once the screen answers', async () => {
    const frame = createFrame({ [A_PATH]: SIGNED_A }, '<img id="set">');
    const img = element<HTMLImageElement>(frame, '#set');
    img.srcset = 'assets/a.png 1x, assets/new.png 2x';
    expect(img.hasAttribute('srcset')).toBe(false);
    await tick();
    fromParent(frame, refusal(NEW_PATH));
    expect(img.getAttribute('srcset')).toBe(`${SIGNED_A} 1x`);
  });

  it('removes a srcset whose every candidate is refused', async () => {
    const frame = createFrame({}, '<img id="set">');
    const img = element<HTMLImageElement>(frame, '#set');
    img.setAttribute('srcset', 'assets/new.png 1x');
    await tick();
    fromParent(frame, refusal(NEW_PATH));
    expect(img.hasAttribute('srcset')).toBe(false);
  });

  it('keeps a held write waiting for its other paths after one of them is refused', async () => {
    const frame = createFrame({}, '<img id="set">');
    const img = element<HTMLImageElement>(frame, '#set');
    img.srcset = 'assets/new.png 1x, assets/b.png 2x';
    await tick();
    fromParent(frame, refusal(NEW_PATH));
    expect(img.hasAttribute('srcset')).toBe(false);
    fromParent(frame, mediaEntriesMessage(IDENTITY, [{ path: B_PATH, url: SIGNED_B }]));
    expect(img.getAttribute('srcset')).toBe(`${SIGNED_B} 2x`);
  });

  it('asks again for a path it was refused before, since a refusal is not remembered', async () => {
    const frame = createFrame({}, '<div id="host"></div>');
    element(frame, '#host').innerHTML = '<img id="first" src="assets/new.png">';
    await tick();
    await tick();
    fromParent(frame, refusal(NEW_PATH));
    element(frame, '#host').innerHTML = '<img id="second" src="assets/new.png">';
    await tick();
    await tick();
    expect(frame.sent).toEqual([[signFor([NEW_PATH]), '*'], [signFor([NEW_PATH]), '*']]);
  });
});

describe('mediaScriptBody', () => {
  it('refuses an identity, a folder or a table entry the frame must not receive', () => {
    const base = { documentId: DOCUMENT_ID, documentEpoch: EPOCH, directory: DIRECTORY, table: {} };
    expect(() => mediaScriptBody({ ...base, documentId: 'doc_xyz' })).toThrow('The media identity is not valid.');
    expect(() => mediaScriptBody({ ...base, documentEpoch: 'G'.repeat(32) })).toThrow('The media identity is not valid.');
    expect(() => mediaScriptBody({ ...base, directory: '../docs' })).toThrow('The media folder is not valid.');
    expect(() => mediaScriptBody({ ...base, directory: 'docs\\wireframe' })).toThrow('The media folder is not valid.');
    expect(() => mediaScriptBody({ ...base, table: { '/abs.png': SIGNED_A } })).toThrow('The media table is not valid.');
    expect(() => mediaScriptBody({ ...base, table: { 'docs/../x.png': SIGNED_A } })).toThrow('The media table is not valid.');
    expect(() => mediaScriptBody({ ...base, table: { 'docs/x.png': 'https://evil.example.test/x.png' } }))
      .toThrow('The media table is not valid.');
    expect(() => mediaScriptBody({ ...base, table: { 'docs/x.png': 'data:text/html;base64,AAAA' } }))
      .toThrow('The media table is not valid.');
  });

  it('escapes what could end or open markup in the config, so the script never closes early', () => {
    const body = mediaScriptBody({
      documentId: DOCUMENT_ID,
      documentEpoch: EPOCH,
      directory: DIRECTORY,
      table: { [`${DIRECTORY}/</script><b>&.png`]: SIGNED_A },
    });
    expect(body.startsWith('(()=>{const CONFIG={')).toBe(true);
    expect(body).not.toContain('</script');
    expect(body).not.toContain('<b>');
    expect(body).toContain('\\u003c/script\\u003e');
  });
});
