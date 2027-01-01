import { describe, expect, it } from 'vitest';
import {
  candidateFor,
  cssUrlValues,
  directoryOf,
  joinWorkspacePath,
  mediaKindOf,
  referenceFrom,
  relativeReference,
  rewriteCssUrls,
  rewriteSrcset,
  scriptImageLiterals,
  srcsetUrls,
  type MediaContext,
} from './media-references';

const ROOTS = ['docs/wireframe', 'docs/architecture', 'docs/prototypes'];
const WITH_SVG: MediaContext = { directory: 'docs/wireframe', roots: ROOTS, kinds: new Set(['image', 'image-svg']) };
const RASTER_ONLY: MediaContext = { directory: 'docs/wireframe', roots: ROOTS, kinds: new Set(['image']) };

describe('mediaKindOf', () => {
  it('maps the raster types to image and svg to image-svg, ignoring case', () => {
    for (const name of ['a.png', 'b.JPG', 'c.jpeg', 'd.gif', 'e.webp']) expect(mediaKindOf(name)).toBe('image');
    expect(mediaKindOf('logo.svg')).toBe('image-svg');
    expect(mediaKindOf('LOGO.SVG')).toBe('image-svg');
  });

  it('refuses everything else, including a dot in a folder name and a file with no extension', () => {
    for (const name of ['page.html', 'site.css', 'app.js', 'font.woff2', 'noextension', '.png', 'folder.v1/file']) {
      expect(mediaKindOf(name)).toBeNull();
    }
  });
});

describe('joinWorkspacePath', () => {
  it('joins and normalises a relative reference onto a folder', () => {
    expect(joinWorkspacePath('docs/wireframe', 'assets/./a.png')).toBe('docs/wireframe/assets/a.png');
    expect(joinWorkspacePath('docs/wireframe/css', '../img/a.png')).toBe('docs/wireframe/img/a.png');
    expect(joinWorkspacePath('', 'a.png')).toBe('a.png');
  });

  it('returns null for a reference that climbs above the workspace, is absolute, or holds a backslash or control character', () => {
    expect(joinWorkspacePath('', '../x.png')).toBeNull();
    expect(joinWorkspacePath('docs', '../../x.png')).toBeNull();
    expect(joinWorkspacePath('docs', '/etc/x.png')).toBeNull();
    expect(joinWorkspacePath('docs', 'a\\b.png')).toBeNull();
    expect(joinWorkspacePath('docs', 'a\u0001.png')).toBeNull();
  });
});

describe('candidateFor', () => {
  it('gives a candidate for an image inside a root, with the document-relative reference the fallback read uses', () => {
    expect(candidateFor(WITH_SVG, 'docs/wireframe', 'assets/logo.png')).toEqual({
      path: 'docs/wireframe/assets/logo.png', kind: 'image', reference: 'assets/logo.png', referenced: true,
    });
    expect(candidateFor(WITH_SVG, 'docs/wireframe', 'assets/logo.png', false)?.referenced).toBe(false);
    expect(candidateFor(WITH_SVG, 'docs/wireframe/css', '../../architecture/x.png')).toEqual({
      path: 'docs/architecture/x.png', kind: 'image', reference: '../architecture/x.png', referenced: true,
    });
  });

  it('refuses an image outside every root, a non-image, and an svg while the image-svg kind is off', () => {
    expect(candidateFor(WITH_SVG, 'docs/wireframe', '../../secret.png')).toBeNull();
    expect(candidateFor(WITH_SVG, 'docs/wireframe', 'app.js')).toBeNull();
    expect(candidateFor(RASTER_ONLY, 'docs/wireframe', 'logo.svg')).toBeNull();
    expect(candidateFor(RASTER_ONLY, 'docs/wireframe', 'logo.png')).not.toBeNull();
  });

  it('does not accept a folder that merely starts with a root name', () => {
    expect(candidateFor(WITH_SVG, 'docs', 'wireframe-old/a.png')).toBeNull();
  });
});

describe('relativeReference', () => {
  it('keeps data: and anchor references, refuses absolute and root-relative ones, and drops query and fragment', () => {
    expect(relativeReference('data:image/png;base64,AA')).toBe('keep');
    expect(relativeReference('#top')).toBe('keep');
    expect(relativeReference('https://example.test/a.png')).toBeNull();
    expect(relativeReference('//cdn.test/a.png')).toBeNull();
    expect(relativeReference('/root.png')).toBeNull();
    expect(relativeReference('assets/a%20b.png?v=2#x')).toBe('assets/a b.png');
    expect(relativeReference(null)).toBeNull();
  });
});

describe('css and srcset helpers', () => {
  it('reads every url() form and rewrites only the values the replacement names', () => {
    const css = `.a{background:url(a.png)} .b{background:url("b c.png")} .c{background:URL('c.gif')} .d{font:url(f.woff)}`;
    expect(cssUrlValues(css)).toEqual(['a.png', 'b c.png', 'c.gif', 'f.woff']);
    const rewritten = rewriteCssUrls(css, (value) => (value.endsWith('.png') ? `https://s.test/${value}` : null));
    expect(rewritten).toBe(`.a{background:url("https://s.test/a.png")} .b{background:url("https://s.test/b c.png")} .c{background:URL('c.gif')} .d{font:url(f.woff)}`);
  });

  it('keeps each srcset descriptor as written', () => {
    expect(srcsetUrls('a.png 1x, b.png 2x')).toEqual(['a.png', 'b.png']);
    expect(rewriteSrcset('a.png 1x, b.png 2x', (url) => `https://s.test/${url}`)).toBe('https://s.test/a.png 1x, https://s.test/b.png 2x');
  });

  it('finds only the quoted literals that end in an image extension', () => {
    const script = `img.src = 'assets/shared/service-logo.svg'; x("notes.txt"); y("pic.png?v=1"); z('https://x.test/a.png');`;
    expect(scriptImageLiterals(script)).toEqual(['assets/shared/service-logo.svg', 'pic.png?v=1', 'https://x.test/a.png']);
  });
});

describe('directoryOf and referenceFrom', () => {
  it('gives the folder of a path and a reference from one folder to a path in another', () => {
    expect(directoryOf('docs/wireframe/a.png')).toBe('docs/wireframe');
    expect(directoryOf('a.png')).toBe('');
    expect(referenceFrom('docs/wireframe', 'docs/wireframe/assets/a.png')).toBe('assets/a.png');
    expect(referenceFrom('docs/wireframe', 'docs/architecture/x.png')).toBe('../architecture/x.png');
    expect(referenceFrom('', 'a.png')).toBe('a.png');
  });
});

describe('rewriteSrcset dropping', () => {
  it('drops a candidate whose replacement is empty and keeps the others with their descriptors', () => {
    const replace = (url: string) => (url === 'assets/gone.png' ? '' : url === 'assets/a.png' ? 'signed-a' : null);
    // Each kept candidate keeps the whitespace that came before it, as the candidates always did.
    expect(rewriteSrcset('assets/gone.png 1x, assets/a.png 2x, assets/kept.png 3x', replace)).toBe(' signed-a 2x, assets/kept.png 3x');
  });

  it('returns an empty value when every candidate is dropped', () => {
    expect(rewriteSrcset('assets/gone.png 1x', () => '')).toBe('');
  });
});
