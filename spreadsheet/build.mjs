// Bundle the MCP screen and official IronCalc workbook UI into one HTML file.
// The browser WASM binary is embedded as deterministic gzip + base64 so the frame loads no external files.
import { gzipSync } from 'node:zlib';
import { readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const bundle = await build({
  entryPoints: ['ui/app.js'],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  outdir: 'inline-build',
  entryNames: 'app',
  write: false,
});
const jsFile = bundle.outputFiles.find((file) => file.path.endsWith('.js'));
const cssFile = bundle.outputFiles.find((file) => file.path.endsWith('.css'));
if (!jsFile) throw new Error('esbuild did not emit the App screen script');
const code = jsFile.text.trimEnd();
const css = cssFile?.text.trimEnd() ?? '';
if (/<\/script/iu.test(code)) throw new Error('bundle contains </script and cannot be inlined');
if (/<\/style/iu.test(css)) throw new Error('IronCalc styles contain </style and cannot be inlined');

const source = await readFile('ui/index.source.html', 'utf8');
const marker = '<script data-app></script>';
if (source.split(marker).length !== 2) throw new Error(`ui/index.source.html needs exactly one ${marker}`);
const cssMarker = '<style data-ironcalc></style>';
if (source.split(cssMarker).length !== 2) throw new Error(`ui/index.source.html needs exactly one ${cssMarker}`);
const wasmMarker = '__IRONCALC_WASM_GZIP_BASE64__';
if (source.split(wasmMarker).length !== 2) throw new Error(`ui/index.source.html needs exactly one ${wasmMarker}`);
const wasm = await readFile('node_modules/@ironcalc/wasm/wasm_bg.wasm');
const wasmBase64 = gzipSync(wasm, { level: 9, mtime: 0 }).toString('base64');
const html = source
  .replace(marker, () => `<script>\n${code}\n</script>`)
  .replace(cssMarker, () => `<style data-ironcalc>\n${css}\n</style>`)
  .replace(wasmMarker, () => wasmBase64);
await writeFile('ui/index.html', html);
console.log(`ui/index.html ${Buffer.byteLength(code)} bytes of script, ${Buffer.byteLength(css)} bytes of CSS, ${wasm.length} WASM bytes`);

const viewBundle = await build({
  entryPoints: ['ui/view.js'],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  write: false,
});
const viewCode = viewBundle.outputFiles[0]?.text.trimEnd();
if (!viewCode) throw new Error('esbuild did not emit the share view script');
if (/<\/script/iu.test(viewCode)) throw new Error('share view bundle contains </script and cannot be inlined');
const viewSource = await readFile('ui/view.source.html', 'utf8');
if (viewSource.split(marker).length !== 2) throw new Error(`ui/view.source.html needs exactly one ${marker}`);
await writeFile('ui/view.html', viewSource.replace(marker, () => `<script>\n${viewCode}\n</script>`));
console.log(`ui/view.html ${Buffer.byteLength(viewCode)} bytes of script`);
