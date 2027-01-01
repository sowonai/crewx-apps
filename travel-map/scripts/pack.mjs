// Packs travel-map's install archive with the public @crewx/sdk packApp.
// The run-time files below are copied into a temporary workspace as apps/travel-map/, so packApp
// packs only them plus the one file it generates for a screen App. The archive is written to dist/
// (ignored by git). The JSON report goes to stdout.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverWorkspaceAppCatalog } from '@crewx/sdk';
import { packApp } from '@crewx/sdk/publish';

const APP_ID = 'travel-map';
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

// The archive must hold exactly: the root manifest.json (the publish manifest), the files above
// under apps/travel-map/, and ui-plugin.json, which packApp generates for a screen App.
const EXPECTED_ENTRIES = [
  'manifest.json',
  ...[...FILES, 'ui-plugin.json'].map((rel) => `apps/${APP_ID}/${rel}`),
];

// packApp's secret scan knows private keys, AWS access keys, and sk-, ghp_ and xoxb- tokens, and it
// skips files that contain a NUL byte. This check covers only the GitHub tokens packApp does not match.
const UNSCANNED_TOKEN = /\bgh[ousr]_[A-Za-z0-9]{36,}\b/;

// packApp writes the staged files with the process umask and the archive keeps those modes, so a
// stricter umask on the build machine (077 gives 0600 files) would change the archive bytes. Pin it.
process.umask(0o022);

const manifest = JSON.parse(await readFile(path.join(appDir, 'manifest.json'), 'utf8'));
const archiveName = `${manifest.name}-${manifest.version}.tgz`;
const outDir = path.join(appDir, 'dist');

const work = await mkdtemp(path.join(tmpdir(), 'travel-map-pack-'));
try {
  const workspace = path.join(work, 'workspace');
  for (const rel of FILES) {
    const source = path.join(appDir, rel);
    if (!(await lstat(source)).isFile()) throw new Error(`not a regular file: ${rel}`);
    const bytes = await readFile(source);
    if (bytes.includes(0)) throw new Error(`${rel} has a NUL byte, so packApp would skip its secret scan`);
    if (UNSCANNED_TOKEN.test(bytes.toString('utf8'))) throw new Error(`token-like text found in ${rel}`);
    const target = path.join(workspace, 'apps', APP_ID, rel);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(source, target);
  }

  const catalog = await discoverWorkspaceAppCatalog(workspace);
  const app = catalog.items.find((item) => item.appId === APP_ID);
  if (!app) {
    throw new Error(`${APP_ID} is not in the workspace catalog: ${JSON.stringify(catalog.diagnostics)}`);
  }

  const packed = await packApp(workspace, {
    appId: APP_ID,
    expectedDefinitionHash: app.definitionHash,
    version: manifest.version,
  });

  const entries = execFileSync('tar', ['-tzf', packed.tgzPath], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
  const missing = EXPECTED_ENTRIES.filter((name) => !entries.includes(name));
  const extra = entries.filter((name) => !EXPECTED_ENTRIES.includes(name));
  if (missing.length > 0 || extra.length > 0 || entries.length !== EXPECTED_ENTRIES.length) {
    throw new Error(
      `archive entries differ from the expected list: missing [${missing.join(', ')}], ` +
        `extra [${extra.join(', ')}], count ${entries.length} (expected ${EXPECTED_ENTRIES.length})`,
    );
  }

  await mkdir(outDir, { recursive: true });
  const archive = path.join(outDir, archiveName);
  await copyFile(packed.tgzPath, archive);
  const bytes = await readFile(archive);
  const report = {
    archive: path.posix.join('dist', archiveName),
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    files: entries,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
