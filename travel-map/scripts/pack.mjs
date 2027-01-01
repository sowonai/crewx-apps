// Packs travel-map's install archive from the files the CrewX host runs.
// The list below is fixed: a missing file fails the run, and nothing outside the list is packed.
// The archive is written to dist/ (ignored by git). The JSON report goes to stdout.
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as tar from 'tar';

const appDir = fileURLToPath(new URL('..', import.meta.url));

// Run-time files only. Sources, tests, samples, node_modules and trip data are not listed.
const FILES = [
  'SKILL.md',
  'app.mjs',
  'dist/entry.mjs',
  'dist/server.mjs',
  'icon.svg',
  'manifest.json',
  'package.json',
  'ui/index.html',
  'ui/state.json',
];

// A tripwire for obvious private keys and access tokens. It is not a full secret scan.
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
];

const manifest = JSON.parse(await readFile(path.join(appDir, 'manifest.json'), 'utf8'));
const archiveName = `${manifest.name}-${manifest.version}.tgz`;
const outDir = path.join(appDir, 'dist');
const outFile = path.join(outDir, archiveName);

for (const rel of FILES) {
  const info = await lstat(path.join(appDir, rel));
  if (!info.isFile()) throw new Error(`not a regular file: ${rel}`);
  const text = await readFile(path.join(appDir, rel), 'utf8');
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.test(text)) throw new Error(`secret-like text found in ${rel}`);
  }
}

await mkdir(outDir, { recursive: true });
await rm(outFile, { force: true });
// portable + noMtime keep owner, group and time stamps out of the archive, so equal inputs give equal bytes.
await tar.create({ file: outFile, cwd: appDir, gzip: true, portable: true, noMtime: true }, FILES);

const listed = [];
await tar.list({
  file: outFile,
  onReadEntry: (entry) => {
    listed.push(entry.path);
    entry.resume();
  },
});
if (listed.join('\n') !== FILES.join('\n')) {
  throw new Error(`archive entries differ from the fixed list: ${listed.join(', ')}`);
}

const bytes = await readFile(outFile);
const report = {
  archive: path.posix.join('dist', archiveName),
  size: bytes.length,
  sha256: createHash('sha256').update(bytes).digest('hex'),
  files: listed,
};
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
