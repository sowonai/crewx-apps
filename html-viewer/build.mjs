#!/usr/bin/env node

import { lstat, mkdtemp, readFile, readdir, rename, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

const appDirectory = path.dirname(fileURLToPath(import.meta.url));
const uiDirectory = path.join(appDirectory, 'ui');
const sourceDirectory = path.join(appDirectory, 'src');
const sourceHtml = path.join(sourceDirectory, 'index.source.html');
const outputHtml = path.join(uiDirectory, 'index.html');
const sourceStat = await lstat(sourceHtml);
if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) {
  throw new Error('src/index.source.html must be a regular file');
}

const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'crewx-html-viewer-'));

try {
  await build({
    configFile: false,
    logLevel: 'warn',
    root: sourceDirectory,
    base: './',
    publicDir: false,
    css: { postcss: { plugins: [] } },
    plugins: [viteSingleFile({ removeViteModuleLoader: true })],
    build: {
      target: 'es2020',
      outDir: temporaryDirectory,
      emptyOutDir: true,
      cssCodeSplit: false,
      assetsInlineLimit: 100_000_000,
      modulePreload: false,
      sourcemap: false,
      reportCompressedSize: false,
      rollupOptions: { input: sourceHtml },
    },
  });

  const outputFiles = await readdir(temporaryDirectory);
  if (outputFiles.length !== 1 || outputFiles[0] !== 'index.source.html') {
    throw new Error(`Expected one single-file HTML output, got ${outputFiles.join(', ') || '(none)'}`);
  }

  const temporaryOutput = path.join(temporaryDirectory, 'index.source.html');
  const html = await readFile(temporaryOutput, 'utf8');
  if (/<script\b[^>]*\bsrc\s*=|<link\b[^>]*\bhref\s*=/i.test(html)) {
    throw new Error('Generated HTML Viewer HTML must not depend on external scripts or stylesheets');
  }

  // Publish the validated file atomically, without creating watched App files.
  try {
    await rename(temporaryOutput, outputHtml);
  } catch (error) {
    // Copying across devices could truncate the working HTML. Fail closed instead.
    if (error.code === 'EXDEV') {
      throw new Error('HTML Viewer build requires TMPDIR on the same filesystem as the App, outside its watched directory.', { cause: error });
    }
    throw error;
  }
} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}

process.stdout.write('Built ui/index.html from source.\n');
