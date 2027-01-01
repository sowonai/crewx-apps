import { afterEach, describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { measurementScriptBody } from './measurement-script';

const DOCUMENT_ID = 'doc_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const EPOCH = '1'.repeat(32);
const windows: JSDOM[] = [];

function createFrame(html = '<a id="link" href="next.html">next</a>'): JSDOM {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { runScripts: 'dangerously', url: 'https://fixture.test/' });
  windows.push(dom);
  dom.window.eval(measurementScriptBody(DOCUMENT_ID, EPOCH));
  return dom;
}

function nextMessage(dom: JSDOM): Promise<MessageEvent> {
  return new Promise(resolve => dom.window.addEventListener('message', event => resolve(event), { once: true }));
}

async function waitForLinkHandler(dom: JSDOM): Promise<void> {
  if (dom.window.document.readyState !== 'complete') {
    await new Promise<void>(resolve => dom.window.addEventListener('load', () => resolve(), { once: true }));
  }
  await new Promise<void>(resolve => dom.window.setTimeout(resolve, 0));
}

afterEach(() => {
  for (const dom of windows.splice(0)) dom.window.close();
});

describe('measurement navigation listeners', () => {
  it('prevents frame navigation and sends the clicked href after page handlers', async () => {
    const dom = createFrame();
    await waitForLinkHandler(dom);
    const message = nextMessage(dom);
    const link = dom.window.document.querySelector<HTMLAnchorElement>('#link')!;
    const click = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    const event = await message;
    expect(event.data).toEqual({
      namespace: 'crewx:html-viewer-navigation', version: 1, type: 'link',
      documentId: DOCUMENT_ID, documentEpoch: EPOCH, href: 'next.html',
    });
  });

  it('routes a target blank link through the same in-viewer request', async () => {
    const dom = createFrame('<a id="link" target="_blank" href="next.html#edit">next</a>');
    await waitForLinkHandler(dom);
    const message = nextMessage(dom);
    const link = dom.window.document.querySelector<HTMLAnchorElement>('#link')!;
    const click = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect((await message).data).toMatchObject({ type: 'link', href: 'next.html#edit', documentId: DOCUMENT_ID, documentEpoch: EPOCH });
  });

  it('does not route a link that a document handler already prevented', async () => {
    const dom = createFrame();
    await waitForLinkHandler(dom);
    const link = dom.window.document.querySelector<HTMLAnchorElement>('#link')!;
    let messageCount = 0;
    dom.window.addEventListener('message', () => { messageCount += 1; });
    link.addEventListener('click', event => event.preventDefault());
    const click = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    await new Promise(resolve => dom.window.setTimeout(resolve, 0));
    expect(click.defaultPrevented).toBe(true);
    expect(messageCount).toBe(0);
  });

  it('keeps same-document hash links inside srcdoc and lets tab handlers cancel them', async () => {
    const dom = createFrame('<a id="hash" href="#routes">routes</a><a id="target" target="_blank" href="#edit">edit</a>');
    await waitForLinkHandler(dom);
    let messageCount = 0;
    dom.window.addEventListener('message', () => { messageCount += 1; });
    const hash = dom.window.document.querySelector<HTMLAnchorElement>('#hash')!;
    const hashClick = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true });
    hash.dispatchEvent(hashClick);
    expect(hashClick.defaultPrevented).toBe(true);
    await new Promise(resolve => dom.window.setTimeout(resolve, 0));
    expect(dom.window.location.hash).toBe('#routes');
    expect(messageCount).toBe(0);

    const target = dom.window.document.querySelector<HTMLAnchorElement>('#target')!;
    target.addEventListener('click', event => event.preventDefault());
    const targetClick = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true });
    target.dispatchEvent(targetClick);
    await new Promise(resolve => dom.window.setTimeout(resolve, 0));
    expect(targetClick.defaultPrevented).toBe(true);
    expect(dom.window.location.hash).toBe('#routes');
    expect(messageCount).toBe(0);
  });

  it('keeps href="#" local to the sandboxed document', async () => {
    const dom = createFrame('<a id="clear" href="#">top</a>');
    await waitForLinkHandler(dom);
    dom.window.location.hash = '#routes';
    const click = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true });
    dom.window.document.querySelector<HTMLAnchorElement>('#clear')!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(dom.window.location.hash).toBe('');
  });

  it('prevents form submissions in the sandbox', () => {
    const dom = createFrame('<form id="form" action="next.html"><button>submit</button></form>');
    const form = dom.window.document.querySelector('form')!;
    const submit = new dom.window.Event('submit', { bubbles: true, cancelable: true });
    form.dispatchEvent(submit);
    expect(submit.defaultPrevented).toBe(true);
  });

  it('applies a matching App fragment message inside the current epoch', async () => {
    const dom = createFrame('<div id="edit">edit</div>');
    const message = {
      namespace: 'crewx:html-viewer-navigation', version: 1, type: 'set-fragment',
      documentId: DOCUMENT_ID, documentEpoch: EPOCH, fragment: '#edit',
    };
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: message, source: dom.window.parent }));
    await new Promise(resolve => dom.window.setTimeout(resolve, 0));
    expect(dom.window.location.hash).toBe('#edit');
  });

  it('runs an existing fragment tab handler when the App opens a document at its fragment', async () => {
    const dom = createFrame('<a id="edit-tab" href="#edit">Edit</a><section id="edit">Edit pane</section>');
    let switched = false;
    dom.window.document.querySelector<HTMLAnchorElement>('#edit-tab')!.addEventListener('click', event => {
      event.preventDefault();
      switched = true;
    });
    const message = {
      namespace: 'crewx:html-viewer-navigation', version: 1, type: 'set-fragment',
      documentId: DOCUMENT_ID, documentEpoch: EPOCH, fragment: '#edit',
    };
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: message, source: dom.window.parent }));
    await new Promise(resolve => dom.window.setTimeout(resolve, 0));
    expect(switched).toBe(true);
    expect(dom.window.location.hash).toBe('');
  });
});

describe('reading position message', () => {
  const message = { namespace: 'crewx:html-viewer-navigation', version: 1, type: 'set-scroll', documentId: DOCUMENT_ID, documentEpoch: EPOCH, x: 0, y: 500 };

  function scrolls(data: unknown, fromParent = true): unknown[] {
    const dom = createFrame();
    const calls: unknown[] = [];
    Object.defineProperty(dom.window, 'scrollTo', { configurable: true, value: (options: unknown) => calls.push(options) });
    Object.defineProperty(dom.window.document.documentElement, 'scrollHeight', { configurable: true, value: 4000 });
    Object.defineProperty(dom.window.document.documentElement, 'scrollWidth', { configurable: true, value: dom.window.innerWidth });
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data, source: fromParent ? dom.window.parent : null }));
    return calls;
  }

  it('scrolls to the position, kept inside the page', () => {
    expect(scrolls(message)).toEqual([{ left: 0, top: 500, behavior: 'instant' }]);
    const bottom = scrolls({ ...message, x: -20, y: 99_999 }) as Array<{ left: number; top: number }>;
    expect(bottom[0]).toMatchObject({ left: 0, top: 4000 - 768 });
  });

  it('ignores another source, identity, shape or a number that is not finite', () => {
    expect(scrolls(message, false)).toEqual([]);
    expect(scrolls({ ...message, namespace: 'other' })).toEqual([]);
    expect(scrolls({ ...message, documentId: 'doc_other' })).toEqual([]);
    expect(scrolls({ ...message, documentEpoch: '2'.repeat(32) })).toEqual([]);
    expect(scrolls({ ...message, extra: true })).toEqual([]);
    expect(scrolls({ ...message, y: Number.POSITIVE_INFINITY })).toEqual([]);
    expect(scrolls({ ...message, y: '500' })).toEqual([]);
  });
});
