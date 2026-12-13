import { readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const sourcePath = new URL('./ui/index.source.html', import.meta.url);
const outputPath = new URL('./ui/index.html', import.meta.url);
const marker = '<script data-app></script>';
const source = await readFile(sourcePath, 'utf8');
if (source.split(marker).length !== 2) throw new Error('Expected one app script marker in ui/index.source.html');

const bundled = await build({
  entryPoints: [new URL('./ui/app.js', import.meta.url).pathname],
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  target: ['es2022'],
  minify: true,
  legalComments: 'none',
});
const script = bundled.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const html = source.replace(marker, () => `<script data-app>${script}</script>`);
const closingTags = html.match(/<\/script/gi) || [];
if (closingTags.length !== 1) throw new Error(`Expected one closing script tag after bundling, found ${closingTags.length}`);
await writeFile(outputPath, html, 'utf8');
process.stdout.write(`Built ui/index.html (${Buffer.byteLength(html)} bytes)\n`);
