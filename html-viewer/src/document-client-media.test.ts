import { describe, expect, it } from 'vitest';
import { MEDIA_SCRIPT_ATTRIBUTE } from './media-protocol';
import { MEDIA_ROOTS } from './media-screen';
import {
  CONTENT_SECURITY_POLICY,
  buildDocumentView,
  collectAssetReferences,
  collectMediaCandidates,
  contentSecurityPolicyFor,
  type DocumentMedia,
  type LoadedAsset,
} from './document-client';
import type { MediaContext } from './media-references';

const encoder = new TextEncoder();
const DOCUMENT_ID = `doc_${'a'.repeat(32)}`;
const ORIGIN = 'https://sandbox.test';
const signed = (path: string): string => `${ORIGIN}/__crewx/mcp-app-sandbox/media/v1/k1/${encodeURIComponent(path)}`;

const RASTER: MediaContext = { directory: 'docs/wireframe', roots: MEDIA_ROOTS, kinds: new Set(['image']) };
const WITH_SVG: MediaContext = { directory: 'docs/wireframe', roots: MEDIA_ROOTS, kinds: new Set(['image', 'image-svg']) };

const PAGE = `<!doctype html><html><head>
<link rel="icon" href="icon.png">
<link rel="stylesheet" href="css/site.css">
<style>.inline{background:url(assets/bg.png)}</style>
</head><body>
<img src="assets/a.png" srcset="assets/a.png 1x, assets/a2.png 2x" alt="a">
<picture><source srcset="assets/a.webp 1x"><img src="assets/b.png"></picture>
<div style="background-image:url('assets/c.png')" data-logo="assets/shared/logo.svg"></div>
<script>var pick = 'assets/d.png';</script>
<img src="../../outside/secret.png">
</body></html>`;

const CSS = '.linked{background:url(../img/e.png)} .font{font:url(f.woff)}';

// The raster files the page names, as the screen would have signed them. A file not listed here is not signed.
function table(paths: readonly string[]): Map<string, string> {
  return new Map(paths.map((path) => [path, signed(path)]));
}

const LOADED: ReadonlyMap<string, LoadedAsset> = new Map<string, LoadedAsset>([
  ['css/site.css', { mime: 'text/css', bytes: encoder.encode(CSS) }],
  ['../../outside/secret.png', null],
]);

function loader(reference: string): Promise<LoadedAsset> {
  return Promise.resolve(LOADED.get(reference) ?? null);
}

function shown(srcdoc: string): Document {
  return new DOMParser().parseFromString(srcdoc, 'text/html');
}

const ALL_PATHS = [
  'docs/wireframe/icon.png', 'docs/wireframe/assets/a.png', 'docs/wireframe/assets/a2.png', 'docs/wireframe/assets/a.webp',
  'docs/wireframe/assets/b.png', 'docs/wireframe/assets/bg.png', 'docs/wireframe/assets/c.png', 'docs/wireframe/assets/d.png',
  'docs/wireframe/img/e.png',
];

describe('buildDocumentView without a media plan', () => {
  it('keeps the base64 path and the image-only policy, with no injected media script', async () => {
    const view = await buildDocumentView(encoder.encode(PAGE), async (reference) => (reference === 'assets/a.png'
      ? { mime: 'image/png', bytes: new Uint8Array([1, 2, 3]) } : null), DOCUMENT_ID);
    const doc = shown(view.srcdoc);
    expect(doc.querySelector('img')?.getAttribute('src')).toMatch(/^data:image\/png;base64,/u);
    expect(doc.querySelector(`script[${MEDIA_SCRIPT_ATTRIBUTE[0]}]`)).toBeNull();
    expect(doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content')).toBe(CONTENT_SECURITY_POLICY);
    expect(collectAssetReferences(encoder.encode(PAGE))).toEqual(['icon.png', 'css/site.css', 'assets/a.png', 'assets/b.png', '../../outside/secret.png']);
  });
});

describe('collectMediaCandidates and collectAssetReferences with a media scope', () => {
  it('finds every covered image once, in the places the document names it, and leaves the rest to the base64 path', () => {
    const candidates = collectMediaCandidates(encoder.encode(PAGE), RASTER, LOADED).map((candidate) => candidate.path);
    expect(candidates).toEqual(expect.arrayContaining(ALL_PATHS.filter((path) => !path.endsWith('e.png'))));
    expect(candidates).toContain('docs/wireframe/img/e.png');
    expect(candidates).not.toContain('outside/secret.png');
    expect(candidates).not.toContain('docs/wireframe/assets/shared/logo.svg');
    const references = collectAssetReferences(encoder.encode(PAGE), RASTER);
    expect(references).toEqual(['css/site.css', '../../outside/secret.png']);
  });

  it('keeps an svg on the base64 path while the image-svg kind is off, and signs it once the kind is on', () => {
    const logo = 'docs/wireframe/assets/shared/logo.svg';
    // The svg is named only by data-logo, so it is a candidate only through the table, not through an element.
    expect(collectMediaCandidates(encoder.encode(PAGE), RASTER, LOADED).map((candidate) => candidate.path)).not.toContain(logo);
    expect(collectMediaCandidates(encoder.encode(PAGE), WITH_SVG, LOADED).map((candidate) => candidate.path)).toContain(logo);
    expect(collectAssetReferences(encoder.encode('<img src="x.svg">'), RASTER)).toEqual(['x.svg']);
  });
});

describe('buildDocumentView with a media plan', () => {
  it('replaces each static reference with its table URL: src, srcset, source, icon, inline style, inline and linked CSS url()', async () => {
    const media: DocumentMedia = { context: RASTER, table: table(ALL_PATHS), imageOrigins: [ORIGIN] };
    const view = await buildDocumentView(encoder.encode(PAGE), loader, DOCUMENT_ID, media);
    const doc = shown(view.srcdoc);
    expect(doc.querySelector('link[rel="icon"]')?.getAttribute('href')).toBe(signed('docs/wireframe/icon.png'));
    const img = doc.querySelector<HTMLImageElement>('img[alt="a"]');
    expect(img?.getAttribute('src')).toBe(signed('docs/wireframe/assets/a.png'));
    expect(img?.getAttribute('srcset')).toBe(`${signed('docs/wireframe/assets/a.png')} 1x, ${signed('docs/wireframe/assets/a2.png')} 2x`);
    expect(doc.querySelector('source')?.getAttribute('srcset')).toBe(`${signed('docs/wireframe/assets/a.webp')} 1x`);
    expect(doc.querySelectorAll('img')[1]?.getAttribute('src')).toBe(signed('docs/wireframe/assets/b.png'));
    expect(doc.querySelector('[style]')?.getAttribute('style')).toBe(`background-image:url("${signed('docs/wireframe/assets/c.png')}")`);
    const styles = Array.from(doc.querySelectorAll('style')).map((style) => style.textContent ?? '').join('\n');
    expect(styles).toContain(`url("${signed('docs/wireframe/assets/bg.png')}")`);
    // The linked stylesheet's url() resolves against its own folder (css/), so ../img/e.png is docs/wireframe/img/e.png.
    expect(styles).toContain(`url("${signed('docs/wireframe/img/e.png')}")`);
    expect(styles).toContain('url(f.woff)');
  });

  it('shows a file the Host did not sign as the data: copy in its table, and removes an image with no table entry, counting it', async () => {
    const media: DocumentMedia = {
      context: RASTER,
      table: new Map([['docs/wireframe/assets/a.png', signed('docs/wireframe/assets/a.png')], ['docs/wireframe/assets/b.png', 'data:image/png;base64,AAAA']]),
      imageOrigins: [ORIGIN],
    };
    const view = await buildDocumentView(encoder.encode(PAGE), loader, DOCUMENT_ID, media);
    const doc = shown(view.srcdoc);
    expect(doc.querySelectorAll('img')[1]?.getAttribute('src')).toBe('data:image/png;base64,AAAA');
    expect(doc.querySelector('link[rel="icon"]')?.hasAttribute('href')).toBe(false);
    expect(view.unavailable).toBeGreaterThanOrEqual(2);
  });

  it('adds the sandbox origin to img-src, and carries the table in the injected media script before the author scripts', async () => {
    const media: DocumentMedia = { context: RASTER, table: table(['docs/wireframe/assets/d.png']), imageOrigins: [ORIGIN] };
    const view = await buildDocumentView(encoder.encode(PAGE), loader, DOCUMENT_ID, media);
    const doc = shown(view.srcdoc);
    const policy = doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '';
    expect(policy).toBe(contentSecurityPolicyFor([ORIGIN]));
    expect(policy).toContain(`img-src data: ${ORIGIN};`);
    const scripts = Array.from(doc.querySelectorAll('script'));
    expect(scripts[0]?.hasAttribute(MEDIA_SCRIPT_ATTRIBUTE[0])).toBe(true);
    expect(scripts[0]?.textContent).toContain(signed('docs/wireframe/assets/d.png'));
    expect(scripts[0]?.textContent).toContain('"directory":"docs/wireframe"');
    expect(scripts[1]?.hasAttribute(MEDIA_SCRIPT_ATTRIBUTE[0])).toBe(false);
  });

  it('keeps the policy exact when no URL is signed, and refuses an origin that is not an http origin', () => {
    expect(contentSecurityPolicyFor([])).toBe(CONTENT_SECURITY_POLICY);
    expect(contentSecurityPolicyFor(["https://x.test; script-src 'unsafe-eval'"])).toBe(CONTENT_SECURITY_POLICY);
    expect(contentSecurityPolicyFor([ORIGIN, ORIGIN])).toBe(contentSecurityPolicyFor([ORIGIN]));
  });

  it('never rewrites a reference outside the roots, which keeps today\'s base64 path', async () => {
    const media: DocumentMedia = { context: RASTER, table: table(ALL_PATHS), imageOrigins: [ORIGIN] };
    const view = await buildDocumentView(encoder.encode(PAGE), loader, DOCUMENT_ID, media);
    expect(shown(view.srcdoc).querySelector('img[src="../../outside/secret.png"]')).toBeNull();
    expect(view.srcdoc).not.toContain('secret.png');
  });
});

describe('media candidates: where a candidate comes from', () => {
  it('marks a path that only a script literal or a data-* value names as not referenced, and a path markup names as referenced', () => {
    const page = '<!doctype html><html><head></head><body><img src="assets/both.png" alt="both">'
      + '<div data-logo="assets/data-only.png"></div><script>var a = \'assets/both.png\'; var b = \'assets/literal-only.png\';</script></body></html>';
    const referenced = new Map(collectMediaCandidates(encoder.encode(page), RASTER, new Map()).map((candidate) => [candidate.path, candidate.referenced]));
    expect(referenced.get('docs/wireframe/assets/both.png')).toBe(true);
    expect(referenced.get('docs/wireframe/assets/data-only.png')).toBe(false);
    expect(referenced.get('docs/wireframe/assets/literal-only.png')).toBe(false);
  });
});

describe('buildDocumentView with refused images', () => {
  it('drops a covered srcset candidate the table lacks, empties an absent url(), and removes an absent img src, counting only the img', async () => {
    const media: DocumentMedia = { context: RASTER, table: new Map(), imageOrigins: [] };
    const page = '<!doctype html><html><head><style>.x{background:url(assets/gone.png)}</style></head><body>'
      + '<img srcset="assets/gone.png 1x, assets/gone2.png 2x" alt="set"><img src="assets/gone3.png" alt="src"></body></html>';
    const view = await buildDocumentView(encoder.encode(page), loader, DOCUMENT_ID, media);
    const document = shown(view.srcdoc);
    expect(document.querySelector('img[alt="set"]')?.hasAttribute('srcset')).toBe(false);
    expect(document.querySelector('img[alt="src"]')?.hasAttribute('src')).toBe(false);
    expect(document.querySelector('style')?.textContent).toContain('url("data:,")');
    expect(view.unavailable).toBe(1);
  });

  it('names the screen origin in img-src with nothing signed, so an image a script creates later is not blocked', async () => {
    const media: DocumentMedia = { context: RASTER, table: new Map(), imageOrigins: ['https://app.test'] };
    const view = await buildDocumentView(encoder.encode('<!doctype html><html><head></head><body><script>var k = 1;</script></body></html>'), loader, DOCUMENT_ID, media);
    expect(view.srcdoc).toContain('img-src data: https://app.test');
  });
});
