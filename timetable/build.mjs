import fs from 'node:fs/promises';
import { build } from 'esbuild';

const sourcePath = new URL('./ui/index.source.html', import.meta.url);
const outputPath = new URL('./ui/index.html', import.meta.url);
const source = await fs.readFile(sourcePath, 'utf8');
const bundle = await build({
  entryPoints: [new URL('./ui/app.js', import.meta.url).pathname],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2022'],
  write: false,
});
if (bundle.outputFiles.length !== 1) throw new Error('Expected one bundled screen script.');
if (!source.includes('<script data-app></script>')) throw new Error('Screen script placeholder is missing.');
const script = `<script data-app>${bundle.outputFiles[0].text}</script>`;
await fs.writeFile(outputPath, source.replace('<script data-app></script>', () => script), 'utf8');
