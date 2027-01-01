import { describe, expect, it } from 'vitest';
import { measurementScriptBody } from './measurement-script';
import {
  CONTENT_SECURITY_POLICY,
  ReadFailure,
  assetMime,
  buildDocumentView,
  collectAssetReferences,
  decodeBase64,
  readWhole,
  readWholeWithProof,
  type ChunkAnswer,
} from './document-client';

const encoder = new TextEncoder();
const DOCUMENT_ID = `doc_${'a'.repeat(32)}`;
const VERSION = `sha256:${'a'.repeat(64)}`;

// Serves the bytes in fixed pieces, the way the App answers a document read.
function chunker(bytes: Uint8Array, piece: number, version = VERSION) {
  return async (offset: number, requestVersion: string): Promise<ChunkAnswer> => {
    if (requestVersion !== '' && requestVersion !== version) throw new ReadFailure('CONTENT_CHANGED');
    const end = Math.min(bytes.length, offset + piece);
    return { version, size: bytes.length, offset, end, done: end === bytes.length, bytes: bytes.subarray(offset, end) };
  };
}

const always = (): boolean => true;

describe('readWhole', () => {
  it('joins every chunk of one version, including a Hangul document cut at any byte', async () => {
    const text = '<title>한글 문서</title><p>가나다라마바사 ABC</p>'.repeat(40);
    const bytes = encoder.encode(text);
    const whole = await readWhole(chunker(bytes, 7), { maxBytes: 1 << 20, isCurrent: always });
    expect(new TextDecoder('utf-8', { fatal: true }).decode(whole!)).toBe(text);
  });

  it('refuses a later chunk whose version differs, so no mixed document is built', async () => {
    const bytes = new Uint8Array(100).fill(0x41);
    const first = chunker(bytes, 40);
    const reads = async (offset: number, version: string) => {
      if (offset === 0) return first(offset, version);
      return { ...(await first(offset, version)), version: `sha256:${'b'.repeat(64)}` };
    };
    await expect(readWhole(reads, { maxBytes: 1 << 20, isCurrent: always })).rejects.toMatchObject({ code: 'CONTENT_CHANGED' });
  });

  it('refuses a document over the limit from its first chunk', async () => {
    const bytes = new Uint8Array(101).fill(0x42);
    await expect(readWhole(chunker(bytes, 50), { maxBytes: 100, isCurrent: always }))
      .rejects.toMatchObject({ code: 'CONTENT_TOO_LARGE' });
  });

  it('refuses a chunk that does not continue where the last one ended', async () => {
    const bytes = new Uint8Array(100).fill(0x43);
    const skipping = async (offset: number, version: string): Promise<ChunkAnswer> => {
      const answer = await chunker(bytes, 40)(offset, version);
      return offset === 0 ? answer : { ...answer, offset: offset + 1, bytes: answer.bytes.subarray(1) };
    };
    await expect(readWhole(skipping, { maxBytes: 1 << 20, isCurrent: always })).rejects.toMatchObject({ code: 'CONTENT_INCOMPLETE' });
  });

  it('returns null, and reads no further, once the selection it was for has moved on', async () => {
    const bytes = new Uint8Array(100).fill(0x44);
    let calls = 0;
    let current = true;
    const counting = async (offset: number, version: string) => {
      calls += 1;
      current = false;
      return chunker(bytes, 40)(offset, version);
    };
    const result = await readWhole(counting, { maxBytes: 1 << 20, isCurrent: () => current });
    expect(result).toBeNull();
    expect(calls).toBe(1);
  });
});

describe('buildDocumentView', () => {
  const page = [
    '<!doctype html><html lang="ko"><head>',
    '<meta charset="utf-8"><link rel="stylesheet" href="../../wireframe/_shared.css?v=2">',
    '<link rel="icon" href="assets/favicon.png">',
    '<script src="components/PageShell.js" defer integrity="sha384-x" crossorigin="anonymous"></script>',
    '</head><body><img src="assets/shared/brand-mark.svg" alt="로고">',
    '<a href="https://example.test/x">link</a><img src="data:image/gif;base64,R0lGOD">',
    '<img src="https://cdn.example.test/a.png"><img src="/root-relative.png"><img src="#">',
    '<script>document.body.dataset.ran = "yes";</script>',
    '<p>가나다</p></body></html>',
  ].join('\n');

  it('collects each supported relative asset once in DOM order using the same script rules as the view builder', () => {
    const document = [
      '<link rel="stylesheet" href="theme.css?v=2">',
      '<img src="logo.svg"><img src="logo.svg#again">',
      '<script src="app.js" defer></script><script type="module" src="module.js"></script>',
      '<script nomodule src="legacy.js"></script><noscript><script src="noscript.js"></script></noscript>',
      '<img src="https://example.test/photo.png"><img src="font.woff2">',
    ].join('');
    expect(collectAssetReferences(encoder.encode(document))).toEqual(['theme.css', 'logo.svg', 'app.js']);
  });

  it('puts the frame policy first in the head and keeps the document text', async () => {
    const view = await buildDocumentView(encoder.encode(page), async () => null, DOCUMENT_ID);
    expect(view.srcdoc.startsWith('<!doctype html>\n<html')).toBe(true);
    const doc = new DOMParser().parseFromString(view.srcdoc, 'text/html');
    const first = doc.head.firstElementChild;
    expect(first?.tagName).toBe('META');
    expect(first?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
    expect(first?.getAttribute('content')).toBe(CONTENT_SECURITY_POLICY);
    expect(doc.body.textContent).toContain('가나다');
    expect(view.srcdoc).toContain('document.body.dataset.ran = "yes";');
  });

  it('adds the measurement producer after the frame policy and before every document script, bound to this document and epoch', async () => {
    const view = await buildDocumentView(encoder.encode(page), async () => null, DOCUMENT_ID);
    expect(view.documentEpoch).toMatch(/^[0-9a-f]{32}$/u);
    const doc = new DOMParser().parseFromString(view.srcdoc, 'text/html');
    const [policy, producer] = Array.from(doc.head.children);
    expect(policy?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
    expect(producer?.tagName).toBe('SCRIPT');
    expect(producer?.getAttribute('data-crewx-html-viewer-measurement')).toBe('v1');
    expect(producer?.textContent).toBe(measurementScriptBody(DOCUMENT_ID, view.documentEpoch));
    expect(doc.querySelectorAll('script')[0]).toBe(producer);
  });

  it('gives every successful view a fresh epoch, so a refreshed frame can never reuse the old one', async () => {
    const first = await buildDocumentView(encoder.encode(page), async () => null, DOCUMENT_ID);
    const second = await buildDocumentView(encoder.encode(page), async () => null, DOCUMENT_ID);
    expect(first.documentEpoch).not.toBe(second.documentEpoch);
  });

  it('refuses to build a view for an identity the producer would refuse', async () => {
    await expect(buildDocumentView(encoder.encode(page), async () => null, 'fixture-architecture')).rejects.toThrow();
  });

  it('forbids the network, the parent and form targets, and allows only data: and inline code', () => {
    expect(CONTENT_SECURITY_POLICY).toContain("default-src 'none'");
    expect(CONTENT_SECURITY_POLICY).toContain("connect-src 'none'");
    expect(CONTENT_SECURITY_POLICY).toContain("form-action 'none'");
    expect(CONTENT_SECURITY_POLICY).toContain("script-src data: 'unsafe-inline'");
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/https?:|\*|blob:/u);
  });

  it('replaces each relative stylesheet, icon, script and image with its data copy, in place', async () => {
    const asked: string[] = [];
    const view = await buildDocumentView(encoder.encode(page), async (reference) => {
      asked.push(reference);
      return { mime: assetMime(reference) ?? 'text/plain', bytes: encoder.encode(`/* ${reference} */`) };
    }, DOCUMENT_ID);
    expect(asked).toEqual(['../../wireframe/_shared.css', 'assets/favicon.png', 'components/PageShell.js', 'assets/shared/brand-mark.svg']);
    const doc = new DOMParser().parseFromString(view.srcdoc, 'text/html');
    // A stylesheet is an inline style in the link's place: the inherited Host policy forbids data: styles.
    expect(doc.querySelector('link[rel="stylesheet"]')).toBeNull();
    expect(doc.querySelector('style')?.textContent).toBe('/* ../../wireframe/_shared.css */');
    expect(view.srcdoc).not.toContain('data:text/css');
    // A deferred script is an inline copy after the body's content, with no source and none of its load attributes.
    expect(doc.querySelector('script[src]')).toBeNull();
    const copy = Array.from(doc.querySelectorAll('script')).find((script) => script.textContent === '/* components/PageShell.js */');
    expect(doc.body.lastElementChild).toBe(copy);
    expect(copy?.hasAttribute('defer')).toBe(false);
    expect(copy?.hasAttribute('integrity')).toBe(false);
    expect(copy?.hasAttribute('crossorigin')).toBe(false);
    expect(view.srcdoc).not.toContain('data:text/javascript');
    expect(doc.querySelector('img[alt="로고"]')?.getAttribute('src')).toMatch(/^data:image\/svg\+xml;base64,/u);
    // The two references that stay outside the workspace are the only ones the frame cannot show.
    expect(view.unavailable).toBe(2);
  });

  it('writes each stylesheet inline in its place, keeping media and title, and never as a data: copy', async () => {
    const view = await buildDocumentView(encoder.encode([
      '<!doctype html><html><head>',
      '<link rel="stylesheet" href="base.css">',
      '<link rel="stylesheet" media="print" title="Print" href="print.css">',
      '</head><body><link rel="stylesheet" href="late.css"><p>문서</p></body></html>',
    ].join('\n')), async (reference) => ({ mime: 'text/css', bytes: encoder.encode(`/* ${reference} */`) }), DOCUMENT_ID);
    const doc = new DOMParser().parseFromString(view.srcdoc, 'text/html');
    const styles = Array.from(doc.querySelectorAll('style'));
    expect(styles.map((style) => style.textContent)).toEqual(['/* base.css */', '/* print.css */', '/* late.css */']);
    expect(styles[1]?.getAttribute('media')).toBe('print');
    expect(styles[1]?.getAttribute('title')).toBe('Print');
    expect(doc.querySelector('link[rel="stylesheet"]')).toBeNull();
    expect(view.srcdoc).not.toContain('data:text/css');
    expect(view.unavailable).toBe(0);
  });

  it('keeps stylesheet text inert: a closing style tag inside the CSS cannot end the element or add markup', async () => {
    const css = 'p::before{content:"</style><b id=injected></b>"}\nh1{color:#010203}';
    const view = await buildDocumentView(encoder.encode('<!doctype html><html><head><link rel="stylesheet" href="a.css"></head><body><p>x</p></body></html>'),
      async () => ({ mime: 'text/css', bytes: encoder.encode(css) }), DOCUMENT_ID);
    const doc = new DOMParser().parseFromString(view.srcdoc, 'text/html');
    expect(doc.querySelectorAll('style')).toHaveLength(1);
    expect(doc.querySelector('b')).toBeNull();
    expect(doc.querySelector('style')?.textContent).toBe(css.replace('</style', '<\\/style'));
    expect(doc.body.textContent).toBe('x');
  });

  it('keeps an alternate stylesheet off, as a browser does for an alternate link', async () => {
    const view = await buildDocumentView(encoder.encode('<link rel="alternate stylesheet" title="Dark" href="dark.css">'),
      async () => ({ mime: 'text/css', bytes: encoder.encode('body{color:red}') }), DOCUMENT_ID);
    const style = new DOMParser().parseFromString(view.srcdoc, 'text/html').querySelector('style');
    expect(style?.getAttribute('media')).toBe('not all');
    expect(style?.getAttribute('title')).toBe('Dark');
  });

  it('does not show a stylesheet that is not UTF-8, and counts it as unavailable', async () => {
    const view = await buildDocumentView(encoder.encode('<link rel="stylesheet" href="latin.css"><p>x</p>'),
      async () => ({ mime: 'text/css', bytes: new Uint8Array([0x70, 0xe9]) }), DOCUMENT_ID);
    const doc = new DOMParser().parseFromString(view.srcdoc, 'text/html');
    expect(doc.querySelector('style')).toBeNull();
    expect(view.unavailable).toBe(1);
  });

  it('removes what it cannot read, and counts it, so the frame never asks the network', async () => {
    const view = await buildDocumentView(encoder.encode(page), async () => null, DOCUMENT_ID);
    const doc = new DOMParser().parseFromString(view.srcdoc, 'text/html');
    expect(doc.querySelector('link[rel="stylesheet"]')?.hasAttribute('href')).toBe(false);
    expect(doc.querySelector('script[src]')).toBeNull();
    // Absolute, scheme-relative, root-relative and anchor references are never read; a data: copy is left alone.
    expect(view.unavailable).toBe(6);
    expect(doc.querySelector('img[src="data:image/gif;base64,R0lGOD"]')).not.toBeNull();
    expect(view.srcdoc).not.toContain('https://cdn.example.test');
    // An anchor is a navigation the sandbox answers, not a load, so it is kept as written.
    expect(view.srcdoc).toContain('href="https://example.test/x"');
  });

  it('asks for the path without its query or fragment, percent-decoded', async () => {
    const asked: string[] = [];
    await buildDocumentView(encoder.encode('<link rel="stylesheet" href="my%20styles.css?v=3#top"><script src="a/b.js"></script>'), async (reference) => {
      asked.push(reference);
      return null;
    }, DOCUMENT_ID);
    expect(asked).toEqual(['my styles.css', 'a/b.js']);
  });

  it('refuses text that is not UTF-8 before it builds anything', async () => {
    await expect(buildDocumentView(new Uint8Array([0x3c, 0xff, 0xfe, 0x3e]), async () => null, DOCUMENT_ID))
      .rejects.toMatchObject({ code: 'DOCUMENT_NOT_UTF8' });
  });

  it('lets a pending or changed asset fail the whole view, and keeps other failures to one missing file', async () => {
    const bytes = encoder.encode('<link rel="stylesheet" href="a.css"><script src="b.js"></script>');
    await expect(buildDocumentView(bytes, async () => { throw new ReadFailure('PENDING'); }, DOCUMENT_ID))
      .rejects.toMatchObject({ code: 'PENDING' });
    await expect(buildDocumentView(bytes, async (reference) => {
      if (reference === 'a.css') throw new ReadFailure('CONTENT_CHANGED');
      return null;
    }, DOCUMENT_ID)).rejects.toMatchObject({ code: 'CONTENT_CHANGED' });
  });
});

describe('author scripts', () => {
  // The document's own scripts, in document order, without the producer and without any inside a noscript.
  const scriptsOf = (srcdoc: string): HTMLScriptElement[] => Array.from(new DOMParser().parseFromString(srcdoc, 'text/html').querySelectorAll('script'))
    .filter((script) => !script.hasAttribute('data-crewx-html-viewer-measurement') && script.closest('noscript') === null);
  // Answers each named file, and null for a missing name, the way the App answers an unreadable reference.
  const workspace = (files: Record<string, Uint8Array>) => async (reference: string) => {
    const bytes = files[reference];
    return bytes === undefined ? null : { mime: assetMime(reference) ?? 'text/plain', bytes };
  };

  it('runs a blocking script where it stands, and moves each deferred or async one to the end of the body in document order', async () => {
    const view = await buildDocumentView(encoder.encode([
      '<!doctype html><html><head>',
      '<script src="a.js"></script><script src="b.js" defer></script><script src="c.js" async></script><script src="d.js" defer></script>',
      '</head><body><p>x</p><script>/*inline1*/</script><div id="late"></div><script>/*inline2*/</script></body></html>',
    ].join('\n')), workspace({
      'a.js': encoder.encode('/*a*/'), 'b.js': encoder.encode('/*b*/'), 'c.js': encoder.encode('/*c*/'), 'd.js': encoder.encode('/*d*/'),
    }), DOCUMENT_ID);
    const doc = new DOMParser().parseFromString(view.srcdoc, 'text/html');
    expect(scriptsOf(view.srcdoc).map((script) => script.textContent)).toEqual(['/*a*/', '/*inline1*/', '/*inline2*/', '/*b*/', '/*c*/', '/*d*/']);
    expect(Array.from(doc.body.children).slice(-3).map((element) => element.textContent)).toEqual(['/*b*/', '/*c*/', '/*d*/']);
    expect(doc.head.querySelector('script:not([data-crewx-html-viewer-measurement])')?.textContent).toBe('/*a*/');
    expect(view.unavailable).toBe(0);
  });

  it('keeps the copy to its text and its own attributes, and drops the attributes of how the original was loaded', async () => {
    const view = await buildDocumentView(encoder.encode('<!doctype html><html><head></head><body><script id="app" type="text/javascript" src="app.js" defer integrity="sha384-x" crossorigin="anonymous" referrerpolicy="no-referrer" nonce="n1" data-role="main"></script></body></html>'),
      workspace({ 'app.js': encoder.encode('/*app*/') }), DOCUMENT_ID);
    const [copy] = scriptsOf(view.srcdoc);
    expect(copy?.textContent).toBe('/*app*/');
    expect(copy?.id).toBe('app');
    expect(copy?.getAttribute('type')).toBe('text/javascript');
    expect(copy?.getAttribute('data-role')).toBe('main');
    for (const name of ['src', 'defer', 'integrity', 'crossorigin', 'referrerpolicy', 'nonce']) expect(copy?.hasAttribute(name)).toBe(false);
  });

  it('refuses a source that closes its own element, counts it once, and keeps the scripts after it running', async () => {
    const view = await buildDocumentView(encoder.encode('<!doctype html><html><head><script src="hazard.js"></script></head><body><script src="upper.js"></script><script src="safe.js" defer></script></body></html>'),
      workspace({
        'hazard.js': encoder.encode('window.h = String.raw`</script>`;'),
        'upper.js': encoder.encode("window.u = '</SCRIPT >';"),
        'safe.js': encoder.encode('/*safe*/'),
      }), DOCUMENT_ID);
    expect(scriptsOf(view.srcdoc).map((script) => script.textContent)).toEqual(['/*safe*/']);
    expect(view.unavailable).toBe(2);
    expect(view.srcdoc).not.toContain('window.h');
  });

  it('keeps a template literal that holds an escaped closing tag exactly as written, so String.raw reads the same backslash', async () => {
    const source = 'window.raw = String.raw`<\\/script>`;';
    const view = await buildDocumentView(encoder.encode('<!doctype html><html><head><script src="raw.js"></script></head><body></body></html>'),
      workspace({ 'raw.js': encoder.encode(source) }), DOCUMENT_ID);
    expect(scriptsOf(view.srcdoc).map((script) => script.textContent)).toEqual([source]);
    expect(view.unavailable).toBe(0);
  });

  it('removes the byte-order mark, makes line ends LF, keeps a balanced comment-like string, and refuses an unbalanced one', async () => {
    const balanced = "﻿window.s = '<!-- <script> -->';\r\nwindow.k = '한글';\r\n";
    const view = await buildDocumentView(encoder.encode('<!doctype html><html><head><script src="balanced.js"></script></head><body><script src="unbalanced.js" defer></script><script src="safe.js" defer></script></body></html>'),
      workspace({
        'balanced.js': encoder.encode(balanced),
        'unbalanced.js': encoder.encode("window.u = '<!--<script>';"),
        'safe.js': encoder.encode('/*safe*/'),
      }), DOCUMENT_ID);
    expect(scriptsOf(view.srcdoc).map((script) => script.textContent)).toEqual(["window.s = '<!-- <script> -->';\nwindow.k = '한글';\n", '/*safe*/']);
    expect(view.unavailable).toBe(1);
  });

  it('removes every script it cannot run, with its text, and counts each one once', async () => {
    const asked: string[] = [];
    const load = workspace({ 'bad.js': new Uint8Array([0xff, 0xfe, 0x41]), 'nul.js': encoder.encode('window.n = 1;\u0000'), 'ok.js': encoder.encode('/*ok*/') });
    const view = await buildDocumentView(encoder.encode([
      '<!doctype html><html><head>',
      '<script type="module" src="m.js">window.m = 1;</script>',
      '<script type="text/babel" src="b.jsx">window.b = 1;</script>',
      '<script src="missing.js">window.missing = 1;</script>',
      '<script src="bad.js">window.bad = 1;</script>',
      '<script src="nul.js">window.nul = 1;</script>',
      '<script src="https://cdn.example.test/x.js">window.https = 1;</script>',
      '<script src="/root.js">window.root = 1;</script>',
      '<script src="dir/x.mjs">window.mjs = 1;</script>',
      '<script src="data:text/javascript,window.data=1"></script>',
      '<script src="#">window.anchor = 1;</script>',
      '<script src="">window.empty = 1;</script>',
      '</head><body><script src="ok.js"></script></body></html>',
    ].join('\n')), async (reference) => {
      asked.push(reference);
      return load(reference);
    }, DOCUMENT_ID);
    expect(asked).toEqual(['missing.js', 'bad.js', 'nul.js', 'ok.js']);
    expect(scriptsOf(view.srcdoc).map((script) => script.textContent)).toEqual(['/*ok*/']);
    expect(view.srcdoc).not.toContain('src="');
    expect(view.unavailable).toBe(11);
  });

  it('refuses a classic script whose asset is not JavaScript, without running it', async () => {
    const view = await buildDocumentView(encoder.encode('<!doctype html><html><head><script src="sneaky.js">window.s = 1;</script></head><body></body></html>'),
      async () => ({ mime: 'text/plain', bytes: encoder.encode('/*x*/') }), DOCUMENT_ID);
    expect(scriptsOf(view.srcdoc)).toHaveLength(0);
    expect(view.unavailable).toBe(1);
  });

  it('drops a classic nomodule script unread and uncounted, and leaves a script inside noscript where it is', async () => {
    const asked: string[] = [];
    const view = await buildDocumentView(encoder.encode('<!doctype html><html><head><script nomodule src="legacy.js"></script></head><body><noscript><script src="ns.js"></script></noscript><script src="ok.js"></script></body></html>'),
      async (reference) => {
        asked.push(reference);
        return { mime: 'text/javascript', bytes: encoder.encode(`/*${reference}*/`) };
      }, DOCUMENT_ID);
    expect(asked).toEqual(['ok.js']);
    expect(view.unavailable).toBe(0);
    expect(view.srcdoc).not.toContain('legacy.js');
    expect(view.srcdoc).toContain('ns.js');
    expect(scriptsOf(view.srcdoc).map((script) => script.textContent)).toEqual(['/*ok.js*/']);
  });

  it('runs a classic type only when the browser reads it as one, and refuses a parameter or a non-ASCII space before any read', async () => {
    const asked: string[] = [];
    const load = workspace({
      'empty.js': encoder.encode('/*empty*/'), 'upper.js': encoder.encode('/*upper*/'), 'app.js': encoder.encode('/*app*/'),
      'param.js': encoder.encode('window.p = 1;'), 'ecma.js': encoder.encode('window.e = 1;'),
      'nbsp.js': encoder.encode('window.n = 1;'), 'body.js': encoder.encode('window.b = 1;'),
    });
    const view = await buildDocumentView(encoder.encode([
      '<!doctype html><html><head>',
      '<script type="text/javascript; charset=utf-8" src="param.js">window.p = 1;</script>',
      '<script type="text/ecmascript" src="ecma.js">window.e = 1;</script>',
      '<script type=" text/javascript" src="nbsp.js">window.n = 1;</script>',
      '<script type="" src="empty.js"></script>',
      '<script type=" TEXT/JavaScript " src="upper.js"></script>',
      '</head><body><script type="application/javascript;charset=utf-8" src="body.js" defer>window.b = 1;</script>',
      '<script type="application/javascript" src="app.js" defer></script></body></html>',
    ].join('\n')), async (reference) => {
      asked.push(reference);
      return load(reference);
    }, DOCUMENT_ID);
    expect(asked).toEqual(['empty.js', 'upper.js', 'app.js']);
    expect(scriptsOf(view.srcdoc).map((script) => script.textContent)).toEqual(['/*empty*/', '/*upper*/', '/*app*/']);
    for (const text of ['window.p = 1;', 'window.e = 1;', 'window.n = 1;', 'window.b = 1;']) expect(view.srcdoc).not.toContain(text);
    expect(view.unavailable).toBe(4);
  });
});

describe('small helpers', () => {
  it('maps only the asset kinds the frame shows', () => {
    expect(assetMime('_shared.css')).toBe('text/css');
    expect(assetMime('lucide.MIN.JS')).toBe('text/javascript');
    expect(assetMime('logo.svg')).toBe('image/svg+xml');
    expect(assetMime('key.pem')).toBeNull();
    expect(assetMime('page.html')).toBeNull();
    expect(assetMime('noextension')).toBeNull();
  });

  it('decodes base64 into the exact bytes', () => {
    const bytes = encoder.encode('한글 bytes \u0000ÿ');
    expect(Array.from(decodeBase64(Buffer.from(bytes).toString('base64')))).toEqual(Array.from(bytes));
  });
});

describe('readWholeWithProof', () => {
  const PROOF = { attemptId: 'a'.repeat(64), readProof: 'b'.repeat(64) };
  it('returns the version and the proof of the last chunk, apart from the bytes', async () => {
    const bytes = encoder.encode('<p>proof</p>');
    const base = chunker(bytes, 4);
    const read = await readWholeWithProof(async (offset, version) => {
      const chunk = await base(offset, version);
      return chunk.done ? { ...chunk, proof: PROOF } : chunk;
    }, { maxBytes: 1024, isCurrent: always });
    expect(new TextDecoder().decode(read?.bytes)).toBe('<p>proof</p>');
    expect(read?.version).toBe(VERSION);
    expect(read?.proof).toEqual(PROOF);
  });

  it('answers no proof when no chunk carried one, so the caller decides what a missing proof means', async () => {
    const bytes = encoder.encode('<p>plain</p>');
    const read = await readWholeWithProof(chunker(bytes, 64), { maxBytes: 1024, isCurrent: always });
    expect(read?.proof).toBeUndefined();
    expect(new TextDecoder().decode(read?.bytes)).toBe('<p>plain</p>');
  });

  it('refuses a proof on any chunk before the last one, and builds no bytes from it', async () => {
    const bytes = encoder.encode('<p>early proof</p>');
    const base = chunker(bytes, 4);
    await expect(readWholeWithProof(async (offset, version) => {
      const chunk = await base(offset, version);
      return chunk.done ? chunk : { ...chunk, proof: PROOF };
    }, { maxBytes: 1024, isCurrent: always })).rejects.toMatchObject({ code: 'UI_VIEW_READ_INVALID' });
  });

  it('keeps readWhole returning the bytes alone, so asset reads are unchanged', async () => {
    const bytes = encoder.encode('asset');
    const read = await readWhole(chunker(bytes, 2), { maxBytes: 1024, isCurrent: always });
    expect(new TextDecoder().decode(read ?? undefined)).toBe('asset');
  });
});
