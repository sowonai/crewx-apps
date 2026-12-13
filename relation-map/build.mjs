import { readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const sourcePath = new URL('./ui/index.source.html', import.meta.url);
const outputPath = new URL('./ui/index.html', import.meta.url);
const entryPath = new URL('./ui/app.js', import.meta.url);
const source = await readFile(sourcePath, 'utf8');
const marker = '<script data-app></script>';

if (source.split(marker).length !== 2) {
  throw new Error('ui/index.source.html must contain one <script data-app></script> marker.');
}

const bundle = await build({
  entryPoints: [entryPath.pathname],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2020'],
  minify: true,
  legalComments: 'none',
  write: false,
});

const script = bundle.outputFiles[0].text;
await writeFile(outputPath, source.replace(marker, () => `<script data-app>${script}</script>`), 'utf8');
console.log('Built ui/index.html');
