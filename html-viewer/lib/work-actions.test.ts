// Work folders against throwaway git repositories in a temporary folder. No real worktree is read or changed.
import { execFileSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  listWorkDocuments, listWorkFolders, openWorkDocument, readWorkAssets, readWorkDocument, type WorkContext,
  readWorkDocumentText,
} from './work-actions';
import { createGitRunner, GIT_CANDIDATES } from './git';
import { listWorktrees, originalSide, readFolderChanges, readOriginalHeads } from './work-folders';
import { collect, MAX_AGENT_DOCUMENT_TEXT_BYTES, readApprovedDocumentText } from './document-catalog';

const temporary: string[] = [];
afterAll(() => { for (const directory of temporary) rmSync(directory, { recursive: true, force: true }); });
const makeTemporary = (): string => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'html-viewer-work-')));
  temporary.push(directory);
  return directory;
};

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
const write = (root: string, file: string, text: string): void => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};
const page = (mark: string): string => `<!doctype html><html><head><title>${mark}</title><link rel="stylesheet" href="_style.css">`
  + `<script src="app.js"></script></head><body><p>${mark}</p><img src="logo.png"></body></html>`;
const DOCS = 'docs/wireframe';
const FILES = ['_style.css', 'app.js', 'logo.png'];
const roots = (...additionalRoots: unknown[]): string => JSON.stringify({ additionalRoots });

interface Fixture { root: string; context: WorkContext; folder: (name: string) => string }

/** An original with committed documents and a `worktree/` directory that git ignores. */
function fixture(): Fixture {
  const root = makeTemporary();
  git(root, 'init', '-q', '-b', 'develop');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'config', 'user.name', 'test');
  write(root, '.gitignore', 'worktree/\n');
  write(root, 'apps/html-viewer/document-roots.json', roots());
  write(root, `${DOCS}/same.html`, page('ORIGINAL'));
  write(root, `${DOCS}/other.html`, page('OTHER'));
  for (const file of FILES) write(root, `${DOCS}/${file}`, `original ${file}`);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  return { root, context: { workspaceRoot: root }, folder: (name) => join(root, 'worktree', name) };
}
const addFolder = (f: Fixture, name: string, ...options: string[]): string => {
  git(f.root, 'worktree', 'add', '-q', ...(options.length ? options : ['-b', `wi/${name}`]), f.folder(name));
  return f.folder(name);
};
const folders = async (context: WorkContext) => (await listWorkFolders(context, {}))['folders'] as Array<Record<string, any>>;
const documents = async (context: WorkContext, folder: string) => (await listWorkDocuments(context, { place: folder }))['documents'] as Array<Record<string, any>>;
const open = (context: WorkContext, folder: string, file = `${DOCS}/same.html`) => openWorkDocument(context, { place: folder, relativeName: file });
const text = (body: string): string => Buffer.from((JSON.parse(body) as { base64: string }).base64, 'base64').toString('utf8');
const readText = async (context: WorkContext, documentId: string) => text((await readWorkDocument(context, { documentId, offset: 0, version: '' })).body);
async function readAsset(context: WorkContext, documentId: string, reference: string) {
  const document = await readWorkDocument(context, { documentId, offset: 0, version: '' });
  const batch = await readWorkAssets(context, { documentId, version: document.result.version, items: [{ reference, offset: 0 }] });
  const item = batch.result.items[0]!;
  const asset = (JSON.parse(batch.body) as { assets: Array<{ base64: string }> }).assets[0];
  return { item, text: asset ? Buffer.from(asset.base64, 'base64').toString('utf8') : null };
}
const code = (promise: Promise<unknown>) => promise.then(() => 'NO_REFUSAL', (error: { code?: string }) => error.code ?? String(error));

describe('a document in a worktree', () => {
  it.each([['on a branch', []], ['with a detached HEAD', ['--detach']]])(
    'opens a new, uncommitted file with that worktree’s CSS, JS and image, %s', async (_, options) => {
      const f = fixture();
      const work = addFolder(f, 'A', ...options);
      write(work, `${DOCS}/new.html`, page('NEW'));
      for (const file of FILES) write(work, `${DOCS}/${file}`, `folder ${file}`);
      expect(await folders(f.context)).toMatchObject([{ place: 'worktree/A', detached: options.length > 0 }]);
      const opened = await open(f.context, 'worktree/A', `${DOCS}/new.html`);
      expect(opened).toMatchObject({ documentName: 'new.html', place: 'worktree/A' });
      expect(await readText(f.context, opened.documentId)).toBe(page('NEW'));
      for (const file of FILES) expect((await readAsset(f.context, opened.documentId, file)).text).toBe(`folder ${file}`);
    });

  it('gives the same file name in the original, folder A and folder B its own id and bytes', async () => {
    const f = fixture();
    write(addFolder(f, 'A'), `${DOCS}/same.html`, page('A'));
    write(addFolder(f, 'B'), `${DOCS}/same.html`, page('B'));
    const a = await open(f.context, 'worktree/A');
    const b = await open(f.context, 'worktree/B');
    expect(await readText(f.context, a.documentId)).toBe(page('A'));
    expect(await readText(f.context, b.documentId)).toBe(page('B'));
    // 12 characters name the folder, 20 the original path.
    expect(a.documentId).toMatch(/^doc_[0-9a-f]{32}$/u);
    expect(a.documentId.slice(4, 16)).not.toBe(b.documentId.slice(4, 16));
    expect(a.documentId.slice(16)).toBe(b.documentId.slice(16));
  });

  it('gives an agent no page title', async () => {
    const f = fixture();
    write(addFolder(f, 'A'), `${DOCS}/same.html`, page('SECRET TITLE'));
    const agent = { ...f.context, agent: true };
    const answers = [await listWorkDocuments(agent, { place: 'worktree/A' }), await listWorkFolders(agent, { changesOf: ['worktree/A'] })];
    expect(JSON.stringify(answers)).not.toContain('SECRET TITLE');
    expect((await documents(f.context, 'worktree/A')).map((entry) => entry['title'])).toContain('SECRET TITLE');
  });
});

describe('bounded work-folder text for an agent (S5)', () => {
  it('returns the listed document text, its full-file version, size and truncation flag', async () => {
    const f = fixture();
    const work = addFolder(f, 'A');
    const body = `<p>${'x'.repeat(MAX_AGENT_DOCUMENT_TEXT_BYTES + 64)}</p>`;
    write(work, `${DOCS}/large.html`, body);
    const opened = await open(f.context, 'worktree/A', `${DOCS}/large.html`);
    const answer = await readWorkDocumentText(f.context, { documentId: opened.documentId });
    expect(answer).toMatchObject({ documentId: opened.documentId, documentName: 'large.html', place: 'worktree/A',
      size: Buffer.byteLength(body), truncated: true });
    expect(answer['documentVersion']).toMatch(/^sha256:[0-9a-f]{64}$/u);
    expect(answer['text']).toBe(body.slice(0, MAX_AGENT_DOCUMENT_TEXT_BYTES));
    expect(Buffer.byteLength(answer['text'] as string)).toBeLessThanOrEqual(MAX_AGENT_DOCUMENT_TEXT_BYTES);
  });

  it('uses the same refusals for an outside symlink, an old id, and a removed folder', async () => {
    const f = fixture();
    const work = addFolder(f, 'A');
    const opened = await open(f.context, 'worktree/A');
    const external = makeTemporary();
    const file = join(work, `${DOCS}/same.html`);
    rmSync(file);
    writeFileSync(join(external, 'same.html'), '<p>outside</p>');
    symlinkSync(join(external, 'same.html'), file);
    expect(await code(readWorkDocumentText(f.context, { documentId: opened.documentId }))).toBe('DOCUMENT_NOT_FOUND');
    expect(await code(open(f.context, 'worktree/A'))).toBe('DOCUMENT_NOT_FOUND');

    const stillListed = await open(f.context, 'worktree/A', `${DOCS}/other.html`);
    const originalId = (await collect({ workspace: f.root, content: f.root, tag: null })).documents[0]!.id;
    expect(await code(readWorkDocumentText(f.context, { documentId: originalId }))).toBe('DOCUMENT_NOT_FOUND');
    expect(await code(open(f.context, 'worktree/A', '../outside.html'))).toBe('REFERENCE_INVALID');
    git(f.root, 'worktree', 'remove', '-f', 'worktree/A');
    expect(await code(readWorkDocumentText(f.context, { documentId: stillListed.documentId }))).toBe('PLACE_NOT_FOUND');
    expect(await code(open(f.context, 'worktree/A', `${DOCS}/other.html`))).toBe('PLACE_NOT_FOUND');
  });

  it('gives an agent the same answer for a linked document when its outside target exists or is missing', async () => {
    const f = fixture();
    const work = addFolder(f, 'A');
    const opened = await open(f.context, 'worktree/A');
    const external = makeTemporary();
    const linked = join(work, `${DOCS}/same.html`);
    const agent = { ...f.context, agent: true };
    writeFileSync(join(external, 'target.html'), '<p>outside</p>');
    rmSync(linked);
    symlinkSync(join(external, 'target.html'), linked);

    const listCode = async (): Promise<unknown> => {
      const answer = await listWorkDocuments(agent, { place: 'worktree/A' });
      return (answer['issues'] as Array<Record<string, unknown>>).find((issue) => issue['name'] === 'same.html')?.['code'];
    };
    const present = await listCode();
    const presentOpen = await code(openWorkDocument(agent, { place: 'worktree/A', relativeName: `${DOCS}/same.html` }));
    const presentRead = await code(readWorkDocumentText(agent, { documentId: opened.documentId }));
    rmSync(join(external, 'target.html'));
    const absent = await listCode();
    const absentOpen = await code(openWorkDocument(agent, { place: 'worktree/A', relativeName: `${DOCS}/same.html` }));
    const absentRead = await code(readWorkDocumentText(agent, { documentId: opened.documentId }));

    expect(present).toBe('LINK_UNAVAILABLE');
    expect(absent).toBe(present);
    expect(presentOpen).toBe('DOCUMENT_NOT_FOUND');
    expect(absentOpen).toBe(presentOpen);
    expect(presentRead).toBe('DOCUMENT_NOT_FOUND');
    expect(absentRead).toBe(presentRead);
  });

  it('reads through one verified file handle if a listed path is replaced by a symlink', async () => {
    const f = fixture();
    const work = addFolder(f, 'A');
    const opened = await open(f.context, 'worktree/A');
    const catalog = await collect({ workspace: f.root, content: work, tag: opened.documentId.slice(4, 16) });
    const outside = makeTemporary();
    writeFileSync(join(outside, 'secret.html'), '<p>outside-secret</p>');
    const listedPath = join(work, `${DOCS}/same.html`);
    rmSync(listedPath);
    symlinkSync(join(outside, 'secret.html'), listedPath);

    await expect(readApprovedDocumentText(catalog, opened.documentId)).rejects.toMatchObject({ code: 'CONTENT_UNREADABLE' });
  });
});

describe('what a work folder changed', () => {
  it('lists commits since the branch point, edits and new files, not what only develop changed', async () => {
    const f = fixture();
    write(f.root, `${DOCS}/develop-only.html`, page('BEFORE'));
    write(f.root, `${DOCS}/committed.html`, page('BEFORE'));
    git(f.root, 'add', '-A');
    git(f.root, 'commit', '-qm', 'more');
    const work = addFolder(f, 'A');
    write(work, `${DOCS}/committed.html`, page('COMMITTED'));
    git(work, 'commit', '-qam', 'work');
    write(work, `${DOCS}/other.html`, page('EDITED'));
    write(work, `${DOCS}/new.html`, page('NEW'));
    write(f.root, `${DOCS}/develop-only.html`, page('AFTER'));
    git(f.root, 'commit', '-qam', 'develop moves on');

    const listed = await documents(f.context, 'worktree/A');
    const changed = listed.filter((entry) => entry['changed'] === true).map((entry) => entry['name']).sort();
    expect(changed).toEqual(['committed.html', 'new.html', 'other.html']);
    expect(listed.find((entry) => entry['name'] === 'develop-only.html')).toMatchObject({ changed: false, originalNewer: true });
    const counted = (await listWorkFolders(f.context, { changesOf: ['worktree/A'] }))['folders'] as Array<Record<string, any>>;
    expect(counted[0]).toMatchObject({ place: 'worktree/A', status: 'ok', sharedChanged: false });
    expect(counted[0]!['documents'].map((entry: { name: string }) => entry.name).sort()).toEqual(changed);
  });

  it('says only shared files changed, and lists every document of the folder', async () => {
    const f = fixture();
    write(addFolder(f, 'A'), `${DOCS}/_style.css`, 'changed');
    const answer = await listWorkDocuments(f.context, { place: 'worktree/A' });
    expect(answer).toMatchObject({ status: 'ok', sharedChanged: true });
    expect((answer['documents'] as Array<{ changed: boolean }>).map((entry) => entry.changed)).toEqual([false, false]);
  });

  it('keeps the changed documents of a folder apart from another’s', async () => {
    const f = fixture();
    write(addFolder(f, 'A'), `${DOCS}/a.html`, page('A'));
    addFolder(f, 'B');
    const counted = (await listWorkFolders(f.context, { changesOf: ['worktree/A', 'worktree/B'] }))['folders'] as Array<Record<string, any>>;
    expect(counted.map((entry) => entry['documents'].length)).toEqual([1, 0]);
  });
});

describe('the order of the folder names', () => {
  it('puts the latest activity first, and orders folders of the same time by their place', async () => {
    const f = fixture();
    const at = (name: string, seconds: number): void => {
      for (const file of ['index', 'HEAD', 'logs/HEAD']) utimesSync(join(f.root, '.git', 'worktrees', name, file), seconds, seconds);
    };
    for (const name of ['C', 'A', 'B', 'latest']) addFolder(f, name);
    for (const name of ['C', 'A', 'B']) at(name, 1_700_000_000);
    at('latest', 1_700_000_100);
    expect((await folders(f.context)).map((entry) => entry['place']))
      .toEqual(['worktree/latest', 'worktree/A', 'worktree/B', 'worktree/C']);
  });
});

describe('a saved selection', () => {
  it('names the folder, and once the folder is removed says so and names the original path', async () => {
    const f = fixture();
    const work = addFolder(f, 'A');
    const { documentId } = await open(f.context, 'worktree/A');
    expect(await listWorkDocuments(f.context, { documentId })).toEqual({
      documentId, gone: false, place: 'worktree/A', relativeName: `${DOCS}/same.html` });
    git(f.root, 'worktree', 'remove', '--force', work);
    expect(await listWorkDocuments(f.context, { documentId })).toEqual({
      documentId, gone: true, place: null, originalRelativeName: `${DOCS}/same.html` });
    expect(await code(readText(f.context, documentId))).toBe('DOCUMENT_NOT_FOUND');
    expect(await code(open(f.context, 'worktree/A'))).toBe('PLACE_NOT_FOUND');
  });

  it('does not invent an original for a document only the removed folder had', async () => {
    const f = fixture();
    const work = addFolder(f, 'A');
    write(work, `${DOCS}/new.html`, page('NEW'));
    const { documentId } = await open(f.context, 'worktree/A', `${DOCS}/new.html`);
    rmSync(work, { recursive: true, force: true });
    expect(await code(listWorkDocuments(f.context, { documentId }))).toBe('DOCUMENT_NOT_FOUND');
  });
});

describe('a folder input that is refused', () => {
  const each = async (context: WorkContext, folder: string) => [
    await code(open(context, folder)),
    await code(listWorkDocuments(context, { place: folder })),
    await code(listWorkFolders(context, { changesOf: [folder] })),
  ];

  it('refuses an absolute path, also the real one of a listed folder', async () => {
    const f = fixture();
    addFolder(f, 'A');
    for (const folder of [f.folder('A'), 'C:\\work\\A', '/']) {
      expect(await each(f.context, folder)).toEqual(Array(3).fill('FOLDER_INVALID'));
    }
  });

  it('refuses ..', async () => {
    const f = fixture();
    addFolder(f, 'A');
    for (const folder of ['worktree/A/../A', '..', 'worktree\\..\\worktree\\A']) {
      expect(await each(f.context, folder)).toEqual(Array(3).fill('FOLDER_INVALID'));
    }
  });

  it('refuses a folder that git does not list as a worktree of this repository', async () => {
    const f = fixture();
    addFolder(f, 'A');
    write(f.folder('plain'), `${DOCS}/same.html`, page('PLAIN'));
    write(f.folder('stranger'), `${DOCS}/same.html`, page('STRANGER'));
    git(f.folder('stranger'), 'init', '-q');
    for (const folder of ['worktree/plain', 'worktree/stranger', 'docs', 'worktree/A/docs', '.']) {
      expect(await each(f.context, folder)).toEqual(Array(3).fill('PLACE_NOT_FOUND'));
    }
  });

  it('does not list or enter a worktree outside the workspace, also through a link in its place', async () => {
    const f = fixture();
    const outside = join(makeTemporary(), 'far');
    git(f.root, 'worktree', 'add', '-q', '-b', 'wi/far', outside);
    const moved = addFolder(f, 'moved');
    const away = join(makeTemporary(), 'moved');
    renameSync(moved, away);
    symlinkSync(away, moved);
    expect(await folders(f.context)).toEqual([]);
    expect(await code(open(f.context, 'worktree/moved'))).toBe('PLACE_NOT_FOUND');
  });

  it('does not enter a worktree whose .git points somewhere else', async () => {
    const f = fixture();
    const a = addFolder(f, 'A');
    const b = addFolder(f, 'B');
    writeFileSync(join(a, '.git'), readFileSync(join(b, '.git'), 'utf8'));
    expect((await folders(f.context)).map((entry) => entry['place'])).toEqual(['worktree/B']);
  });

  it('does not enter a worktree whose workspace subfolder is a link', async () => {
    const f = fixture();
    write(f.root, `app/${DOCS}/same.html`, page('APP'));
    git(f.root, 'add', '-A');
    git(f.root, 'commit', '-qm', 'app');
    const workspace = join(f.root, 'app');
    const work = join(workspace, 'worktree', 'A');
    git(f.root, 'worktree', 'add', '-q', '-b', 'wi/app', work);
    const context = { workspaceRoot: workspace };
    expect((await folders(context)).map((entry) => entry['place'])).toEqual(['worktree/A']);
    rmSync(join(work, 'app'), { recursive: true });
    symlinkSync(workspace, join(work, 'app'));
    expect(await folders(context)).toEqual([]);
  });
});

describe('symlinks and roots inside a folder', () => {
  it('leaves out a document that links out of the folder', async () => {
    const f = fixture();
    const work = addFolder(f, 'A');
    symlinkSync(join(f.root, DOCS, 'same.html'), join(work, DOCS, 'linked.html'));
    const answer = await listWorkDocuments(f.context, { place: 'worktree/A' });
    expect(answer['issues']).toEqual([{ code: 'LINK_OUTSIDE_WORKSPACE', root: DOCS, name: 'linked.html' }]);
    expect(await code(open(f.context, 'worktree/A', `${DOCS}/linked.html`))).toBe('DOCUMENT_NOT_FOUND');
  });

  it('does not follow a root folder that a branch replaced with a link', async () => {
    const f = fixture();
    const work = addFolder(f, 'A');
    write(work, 'hidden/private.html', page('PRIVATE'));
    rmSync(join(work, DOCS), { recursive: true });
    symlinkSync(join(work, 'hidden'), join(work, DOCS));
    const answer = await listWorkDocuments(f.context, { place: 'worktree/A' });
    expect(answer['documents']).toEqual([]);
    expect(answer['roots']).toEqual([{ root: DOCS, group: 'wireframe', status: 'outside-workspace' }]);
  });

  it('refuses an asset that links or climbs out of the folder, and a public/assets link', async () => {
    const f = fixture();
    write(f.root, 'public/assets/shared.css', 'shared');
    git(f.root, 'add', '-A');
    git(f.root, 'commit', '-qm', 'shared');
    const work = addFolder(f, 'A');
    const { documentId } = await open(f.context, 'worktree/A');
    expect((await readAsset(f.context, documentId, '../../public/assets/shared.css')).text).toBe('shared');
    symlinkSync(join(f.root, DOCS, 'app.js'), join(work, DOCS, 'out.js'));
    for (const reference of ['out.js', `../../../../${DOCS}/app.js`]) {
      expect((await readAsset(f.context, documentId, reference)).item).toMatchObject({ errorCode: 'ASSET_OUTSIDE_ROOTS' });
    }
    write(work, 'hidden/key.css', 'key');
    rmSync(join(work, 'public', 'assets'), { recursive: true });
    symlinkSync(join(work, 'hidden'), join(work, 'public', 'assets'));
    expect((await readAsset(f.context, documentId, '../../public/assets/key.css')).item).toMatchObject({ errorCode: 'ASSET_OUTSIDE_ROOTS' });
  });

  it('reads document-roots.json from the original, so a branch cannot add a root', async () => {
    const f = fixture();
    const work = addFolder(f, 'A');
    write(work, 'secret/private.html', page('PRIVATE'));
    write(work, 'secret/key.css', 'key');
    write(work, 'apps/html-viewer/document-roots.json', roots({ path: 'secret', group: 'wireframe' }));
    expect((await documents(f.context, 'worktree/A')).map((entry) => entry['name'])).toEqual(['other.html', 'same.html']);
    expect(await code(open(f.context, 'worktree/A', 'secret/private.html'))).toBe('DOCUMENT_NOT_FOUND');
    const { documentId } = await open(f.context, 'worktree/A');
    expect((await readAsset(f.context, documentId, '../../secret/key.css')).item).toMatchObject({ errorCode: 'ASSET_OUTSIDE_ROOTS' });
  });

  it('refuses a path that is absolute or climbs, before anything is read', async () => {
    const f = fixture();
    addFolder(f, 'A');
    for (const file of ['/etc/passwd', `../A/${DOCS}/same.html`]) {
      expect(await code(open(f.context, 'worktree/A', file))).toBe('REFERENCE_INVALID');
    }
  });

  it('does not read an original document through the folder actions', async () => {
    const f = fixture();
    addFolder(f, 'A');
    expect(await code(readText(f.context, `doc_${'0'.repeat(32)}`))).toBe('DOCUMENT_NOT_FOUND');
  });
});

describe('git (decision 8)', () => {
  const realGit = GIT_CANDIDATES.find((candidate) => { try { execFileSync(candidate, ['--version']); return true; } catch { return false; } })!;
  /** A git that logs each call and runs the real one, unless `body` ends it first. */
  function wrapper(body = ''): { candidates: string[]; calls: () => string[] } {
    const directory = makeTemporary();
    const log = join(directory, 'calls');
    const script = join(directory, 'git');
    writeFileSync(script, `#!/bin/sh\necho "$*" >> '${log}'\n${body}\nexec '${realGit}' "$@"\n`);
    chmodSync(script, 0o755);
    return { candidates: [script], calls: () => readFileSync(log, 'utf8').trim().split('\n') };
  }

  it('says git is missing, and reads a workspace without a repository as having no folders', async () => {
    const f = fixture();
    expect(await code(listWorkFolders({ ...f.context, git: { candidates: ['/nowhere/git'] } }, {}))).toBe('GIT_UNAVAILABLE');
    expect(await listWorkFolders({ workspaceRoot: makeTemporary() }, {})).toEqual({ folders: [] });
  });

  it('never takes an optional lock, turns fsmonitor off, and asks NUL-separated lists', async () => {
    const f = fixture();
    write(addFolder(f, 'A'), `${DOCS}/new.html`, page('NEW'));
    const logged = wrapper();
    await listWorkDocuments({ ...f.context, git: { candidates: logged.candidates } }, { place: 'worktree/A' });
    const calls = logged.calls().filter((call) => call !== '--version');
    for (const call of calls) expect(call.startsWith('--no-optional-locks -c core.fsmonitor=false ')).toBe(true);
    for (const command of ['worktree list', 'diff-tree', 'status']) {
      expect(calls.filter((call) => call.includes(command)).every((call) => call.split(' ').includes('-z'))).toBe(true);
      expect(calls.some((call) => call.includes(command))).toBe(true);
    }
  });

  it('answers unknown, never zero, for what did not finish in time', async () => {
    const f = fixture();
    write(addFolder(f, 'A'), `${DOCS}/new.html`, page('NEW'));
    const slow = wrapper('case "$*" in *" status "*) exec sleep 30;; esac');
    const context = { ...f.context, git: { candidates: slow.candidates, budgetMs: 1_500 } };
    const started = Date.now();
    const counted = (await listWorkFolders(context, { changesOf: ['worktree/A'] }))['folders'] as Array<Record<string, any>>;
    expect(counted[0]).toMatchObject({ status: 'unknown', documents: [], sharedChanged: null });
    const listed = await listWorkDocuments(context, { place: 'worktree/A' });
    expect(listed).toMatchObject({ status: 'unknown', sharedChanged: null });
    expect((listed['documents'] as Array<{ changed: unknown }>).every((entry) => entry.changed === null)).toBe(true);
    expect(Date.now() - started).toBeLessThan(8_000);
  });

  it('gives up on an action before the Host kills it at 15 s, with the limit it really uses below 10 s', async () => {
    const runner = createGitRunner();
    const started = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(started + 9_999);
    try {
      expect(await code(runner.run(makeTemporary(), ['rev-parse', '--git-dir']))).toBe('GitError: git failed');
    } finally {
      clock.mockRestore();
    }
  });

  it('runs at most 6 git processes at once', async () => {
    const f = fixture();
    const names = Array.from({ length: 8 }, (_, index) => `F${index}`);
    for (const name of names) addFolder(f, name);
    const directory = makeTemporary();
    const counting = wrapper(`mkdir '${directory}'/$$ 2>/dev/null; ls '${directory}' | grep -c '^[0-9]' >> '${directory}/seen'\n`
      + `sleep 0.1; '${realGit}' "$@"; result=$?; rmdir '${directory}'/$$; exit $result`);
    await listWorkFolders({ ...f.context, git: { candidates: counting.candidates } }, { changesOf: names.map((name) => `worktree/${name}`) });
    const seen = readFileSync(join(directory, 'seen'), 'utf8').trim().split('\n').map(Number);
    expect(Math.max(...seen)).toBeGreaterThan(1);
    expect(Math.max(...seen)).toBeLessThanOrEqual(6);
  });
});

describe('git never runs what a branch or a folder names', () => {
  const realGit = GIT_CANDIDATES.find((candidate) => { try { execFileSync(candidate, ['--version']); return true; } catch { return false; } })!;
  const counted = async (context: WorkContext) =>
    (await listWorkFolders(context, { changesOf: ['worktree/A'] }))['folders'] as Array<Record<string, any>>;
  /** A tracked file whose time moved, so `status` has to read its content again, through any filter it has. */
  function selectFilter(work: string, filter: string): void {
    write(work, `${DOCS}/.gitattributes`, `*.css filter=${filter}\n`);
    utimesSync(join(work, DOCS, '_style.css'), 1_700_000_000, 1_700_000_000);
  }

  it.each([['clean', 'x'], ['process', 'x'], ['clean', 'a=b.c']])(
    'does not run a filter %s command of the shared config that the branch selects (%s)', async (kind, name) => {
      const f = fixture();
      const work = addFolder(f, 'A');
      const ran = join(makeTemporary(), 'ran');
      write(work, 'tools/f.sh', `#!/bin/sh\ntouch '${ran}'\ncat\n`);
      git(f.root, 'config', `filter.${name}.${kind}`, 'sh tools/f.sh');
      git(f.root, 'config', `filter.${name}.required`, 'true');
      selectFilter(work, name);
      await listWorkDocuments(f.context, { place: 'worktree/A' });
      const [state] = await counted(f.context);
      expect(existsSync(ran)).toBe(false);
      expect(state).toMatchObject({ status: 'ok' });
    });

  it('does not run a filter that config.worktree defines', async () => {
    const f = fixture();
    const work = addFolder(f, 'A');
    const ran = join(makeTemporary(), 'ran');
    git(f.root, 'config', 'extensions.worktreeConfig', 'true');
    git(work, 'config', '--worktree', 'filter.w.clean', `touch '${ran}'; cat`);
    selectFilter(work, 'w');
    await listWorkDocuments(f.context, { place: 'worktree/A' });
    expect(existsSync(ran)).toBe(false);
  });

  it('answers unknown and never runs status when the filter names cannot be read', async () => {
    const f = fixture();
    write(addFolder(f, 'A'), `${DOCS}/new.html`, page('NEW'));
    const directory = makeTemporary();
    const log = join(directory, 'calls');
    writeFileSync(join(directory, 'git'),
      `#!/bin/sh\necho "$*" >> '${log}'\ncase "$*" in *" config "*) exit 2;; esac\nexec '${realGit}' "$@"\n`);
    chmodSync(join(directory, 'git'), 0o755);
    const [state] = await counted({ ...f.context, git: { candidates: [join(directory, 'git')] } });
    expect(state).toMatchObject({ status: 'unknown', documents: [] });
    expect(readFileSync(log, 'utf8')).not.toContain(' status ');
  });

  it('never starts git in a locked worktree that lost its .git, and answers unknown', async () => {
    const f = fixture();
    const work = addFolder(f, 'A');
    git(f.root, 'worktree', 'lock', work);
    rmSync(join(work, '.git'));
    // The folder now looks like a repository of its own.
    const ran = join(makeTemporary(), 'ran');
    write(work, 'HEAD', 'ref: refs/heads/main\n');
    write(work, 'config', `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = .\n[filter "y"]\n\tclean = touch '${ran}'; cat\n`);
    mkdirSync(join(work, 'objects'));
    mkdirSync(join(work, 'refs'));
    write(work, '.gitattributes', '* filter=y\n');
    const directory = makeTemporary();
    const log = join(directory, 'cwd');
    writeFileSync(join(directory, 'git'), `#!/bin/sh\npwd -P >> '${log}'\nexec '${realGit}' "$@"\n`);
    chmodSync(join(directory, 'git'), 0o755);
    const context = { ...f.context, git: { candidates: [join(directory, 'git')] } };
    const [state] = await counted(context);
    expect(state).toMatchObject({ status: 'unknown', documents: [] });
    expect(await listWorkDocuments(context, { place: 'worktree/A' })).toMatchObject({ status: 'unknown' });
    expect(readFileSync(log, 'utf8').split('\n')).not.toContain(work);
    expect(existsSync(ran)).toBe(false);
  });
});

describe('one folder of a group that is gone', () => {
  it('is unknown alone, while a folder that is there and not listed is still refused', async () => {
    const f = fixture();
    write(addFolder(f, 'A'), `${DOCS}/new.html`, page('NEW'));
    const gone = addFolder(f, 'B');
    git(f.root, 'worktree', 'remove', '--force', gone);
    const answer = await listWorkFolders(f.context, { changesOf: ['worktree/A', 'worktree/B'] });
    expect(answer['folders']).toMatchObject([
      { place: 'worktree/A', status: 'ok' }, { place: 'worktree/B', status: 'unknown', documents: [], sharedChanged: null }]);
    expect((answer['folders'] as Array<{ documents: unknown[] }>)[0]!.documents).toHaveLength(1);
    write(f.folder('plain'), `${DOCS}/same.html`, page('PLAIN'));
    expect(await code(listWorkFolders(f.context, { changesOf: ['worktree/A', 'worktree/plain'] }))).toBe('PLACE_NOT_FOUND');
  });

  it('is unknown alone when it is removed while it is being checked', async () => {
    const f = fixture();
    write(addFolder(f, 'A'), `${DOCS}/new.html`, page('NEW'));
    const leaving = addFolder(f, 'B');
    const directory = makeTemporary();
    // The folder goes right after git has listed it.
    writeFileSync(join(directory, 'git'), `#!/bin/sh\ncase "$*" in *"worktree list"*) '${realGitPath()}' "$@"; result=$?; `
      + `mv '${leaving}' '${join(directory, 'away')}'; exit $result;; esac\nexec '${realGitPath()}' "$@"\n`);
    chmodSync(join(directory, 'git'), 0o755);
    const answer = await listWorkFolders({ ...f.context, git: { candidates: [join(directory, 'git')] } },
      { changesOf: ['worktree/A', 'worktree/B'] });
    expect(answer['folders']).toMatchObject([{ place: 'worktree/A', status: 'ok' }, { place: 'worktree/B', status: 'unknown' }]);
  });

  it('does not reveal whether a target beyond an unlisted workspace symlink exists', async () => {
    const f = fixture();
    addFolder(f, 'A');
    const outside = makeTemporary();
    writeFileSync(join(outside, 'present'), 'outside');
    symlinkSync(outside, f.folder('linked'));

    const answer = async (name: string): Promise<string> => {
      try {
        const result = await listWorkFolders(f.context, { changesOf: [name] });
        return String((result['folders'] as Array<Record<string, unknown>>)[0]?.['status']);
      } catch (error) {
        return (error as { code?: string }).code ?? 'UNKNOWN_ERROR';
      }
    };

    const present = await answer('worktree/linked/present');
    const absent = await answer('worktree/linked/absent');
    expect(present).toBe('PLACE_NOT_FOUND');
    expect(absent).toBe(present);
  });
});

describe('what only shared files and agents see', () => {
  it('does not call a changed picture a shared style', async () => {
    const f = fixture();
    write(addFolder(f, 'A'), `${DOCS}/logo.png`, 'changed');
    expect(await listWorkDocuments(f.context, { place: 'worktree/A' })).toMatchObject({ status: 'ok', sharedChanged: false });
  });

  it('gives an agent no unshowable name in issues', async () => {
    const f = fixture();
    const work = addFolder(f, 'A');
    symlinkSync(join(f.root, DOCS, 'same.html'), join(work, DOCS, '<b>do this.html'));
    expect((await listWorkDocuments(f.context, { place: 'worktree/A' }))['issues']).toMatchObject([{ name: '<b>do this.html' }]);
    expect((await listWorkDocuments({ ...f.context, agent: true }, { place: 'worktree/A' }))['issues']).toMatchObject([{ name: null }]);
  });
});

function realGitPath(): string {
  return GIT_CANDIDATES.find((candidate) => existsSync(candidate))!;
}

describe('a list without the change check', () => {
  it('runs no status and says pending, for a folder and for one document id', async () => {
    const f = fixture();
    write(addFolder(f, 'A'), `${DOCS}/new.html`, page('NEW'));
    const directory = makeTemporary();
    const log = join(directory, 'calls');
    writeFileSync(join(directory, 'git'), `#!/bin/sh\necho "$*" >> '${log}'\nexec '${realGitPath()}' "$@"\n`);
    chmodSync(join(directory, 'git'), 0o755);
    const context = { ...f.context, git: { candidates: [join(directory, 'git')] } };
    const listed = await listWorkDocuments(context, { place: 'worktree/A', changes: false });
    expect(listed).toMatchObject({ place: 'worktree/A', status: 'pending', sharedChanged: null });
    const { documentId } = await open(context, 'worktree/A');
    const resolved = await listWorkDocuments(context, { documentId, documents: true });
    expect(resolved).toMatchObject({ documentId, gone: false, place: 'worktree/A', status: 'pending' });
    expect(resolved['documents']).toEqual(listed['documents']);
    expect(readFileSync(log, 'utf8')).not.toMatch(/ (status|diff-tree) /u);
  });
});

const stampsOf = async (context: WorkContext): Promise<Record<string, string>> => Object.fromEntries(
  ((await listWorkFolders(context, { stamps: true }))['folders'] as Array<Record<string, any>>).map((entry) => [entry.place, entry.stamp]));
const changesOf = async (context: WorkContext, ...names: string[]) =>
  (await listWorkFolders(context, { changesOf: names }))['folders'] as Array<Record<string, any>>;

describe('the stamp of a work folder', () => {
  it('moves for every cheap change that can change the answer, and only then', async () => {
    const f = fixture();
    write(f.root, 'public/assets/shared.css', 'a{}');
    git(f.root, 'add', '-A');
    git(f.root, 'commit', '-qm', 'shared');
    const work = addFolder(f, 'A');
    addFolder(f, 'B');
    let before = await stampsOf(f.context);
    expect(before['worktree/A']).toMatch(/^[0-9a-f]{16}$/u);
    expect(await stampsOf(f.context)).toEqual(before);
    const moved = async (what: string, change: () => void, others = false): Promise<void> => {
      change();
      const after = await stampsOf(f.context);
      expect(after['worktree/A'], what).not.toBe(before['worktree/A']);
      if (!others) expect(after['worktree/B'], `${what} (other folder)`).toBe(before['worktree/B']);
      expect(await stampsOf(f.context), `${what} (stable)`).toEqual(after);
      before = after;
    };
    await moved('html added', () => write(work, `${DOCS}/made.html`, page('MADE')));
    // The same length: only the times of the file move.
    await moved('html edited in place', () => write(work, `${DOCS}/made.html`, page('EDIT')));
    await moved('html renamed', () => renameSync(join(work, `${DOCS}/made.html`), join(work, `${DOCS}/moved.html`)));
    await moved('html deleted', () => rmSync(join(work, `${DOCS}/moved.html`)));
    await moved('commit', () => git(work, 'commit', '-q', '--allow-empty', '-m', 'empty'));
    write(work, 'docs/wireframe/deep/target.html', page('TARGET'));
    symlinkSync('deep/target.html', join(work, `${DOCS}/linked.html`));
    before = await stampsOf(f.context);
    // A root that is not there yet: the listed directories are the same, only the roots file differs.
    await moved('roots file', () => write(f.root, 'apps/html-viewer/document-roots.json', roots({ path: 'docs/none', group: 'wireframe' })), true);
    // `deep` is not a root: only the link reaches the target.
    await moved('link target edited', () => write(work, 'docs/wireframe/deep/target.html', page('TARGET AGAIN')));
    await moved('shared css', () => write(work, 'public/assets/shared.css', 'b{}'));
  });

  it('is left out of the plain list, and of a folder that cannot be read', async () => {
    const f = fixture();
    const work = addFolder(f, 'A');
    expect((await folders(f.context))[0]).not.toHaveProperty('stamp');
    chmodSync(join(work, DOCS), 0o000);
    try {
      const listed = (await listWorkFolders(f.context, { stamps: true }))['folders'] as Array<Record<string, any>>;
      expect(listed).toHaveLength(1);
      expect(listed[0]).not.toHaveProperty('stamp');
    } finally {
      chmodSync(join(work, DOCS), 0o755);
    }
  });
});

describe('the original moves', () => {
  it('moves every stamp when the original’s HEAD or upstream moves, and a merged folder counts nothing', async () => {
    const f = fixture();
    const work = addFolder(f, 'A');
    write(work, `${DOCS}/made.html`, page('MADE'));
    git(work, 'add', '-A');
    git(work, 'commit', '-qm', 'made');
    git(f.root, 'update-ref', 'refs/remotes/origin/develop', 'HEAD');
    git(f.root, 'config', 'remote.origin.url', f.root);
    git(f.root, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
    git(f.root, 'branch', '-q', '--set-upstream-to=origin/develop');
    const before = await stampsOf(f.context);
    expect((await changesOf(f.context, 'worktree/A'))[0]!.documents).toHaveLength(1);

    // Only the upstream moves: the merge is on the remote and not pulled yet.
    const merged = git(f.root, 'commit-tree', 'wi/A^{tree}', '-p', 'HEAD', '-p', 'wi/A', '-m', 'merge').trim();
    git(f.root, 'update-ref', 'refs/remotes/origin/develop', merged);
    const fetched = await stampsOf(f.context);
    expect(fetched['worktree/A']).not.toBe(before['worktree/A']);
    expect((await changesOf(f.context, 'worktree/A'))[0]!.documents).toHaveLength(0);

    // Only HEAD moves.
    git(f.root, 'commit', '-q', '--allow-empty', '-m', 'local');
    expect((await stampsOf(f.context))['worktree/A']).not.toBe(fetched['worktree/A']);
  });
});

describe('the original asked once for a group', () => {
  /** A has an extra root, B does not; the original has commits and uncommitted edits neither folder has. */
  function group(): Fixture {
    const f = fixture();
    write(f.root, 'apps/html-viewer/document-roots.json', roots({ path: 'docs/extra', group: 'wireframe' }));
    write(f.root, 'docs/extra/more.html', page('MORE'));
    git(f.root, 'add', '-A');
    git(f.root, 'commit', '-qm', 'extra');
    for (const name of ['A', 'B']) {
      const work = addFolder(f, name);
      write(work, `${DOCS}/same.html`, page(`SAME ${name}`));
      write(work, `${DOCS}/other.html`, page(`OTHER ${name}`));
    }
    write(f.folder('A'), 'docs/extra/more.html', page('MORE A'));
    rmSync(join(f.folder('B'), 'docs/extra'), { recursive: true });
    write(f.root, `${DOCS}/same.html`, page('ORIGINAL LATER'));
    git(f.root, 'commit', '-qam', 'later');
    write(f.root, `${DOCS}/other.html`, page('NOT COMMITTED'));
    write(f.root, 'docs/extra/more.html', page('NOT COMMITTED EXTRA'));
    return f;
  }

  it('gives two folders of one group what each gets alone', async () => {
    const f = group();
    const together = await changesOf(f.context, 'worktree/A', 'worktree/B');
    expect(together).toEqual([...await changesOf(f.context, 'worktree/A'), ...await changesOf(f.context, 'worktree/B')]);
    expect(together.map((entry) => entry.documents.map((document: any) => [document.name, document.originalNewer]))).toEqual([
      [['more.html', true], ['other.html', true], ['same.html', true]],
      [['other.html', true], ['same.html', true]],
    ]);
  });

  it('keeps for each folder only the original’s paths under its own directories', async () => {
    const f = group();
    const runner = createGitRunner();
    const listed = await listWorktrees(runner, f.root);
    const heads = await readOriginalHeads(runner, f.root);
    const side = originalSide(runner, f.root, async () => heads, listed.prefix, [DOCS, 'docs/extra']);
    const read = (name: string, directories: string[]) => readFolderChanges(
      runner, side, listed.folders.find((entry) => entry.folder === `worktree/${name}`)!, listed.prefix, directories);
    expect([...(await read('A', [DOCS, 'docs/extra'])).originalChanged].sort())
      .toEqual(['docs/extra/more.html', `${DOCS}/other.html`, `${DOCS}/same.html`]);
    expect([...(await read('B', [DOCS])).originalChanged].sort()).toEqual([`${DOCS}/other.html`, `${DOCS}/same.html`]);
  });

  it('runs the original’s status and filter listing once for the group', async () => {
    const f = group();
    const log = join(makeTemporary(), 'calls.log');
    const shim = join(makeTemporary(), 'git');
    const real = GIT_CANDIDATES.find((candidate) => existsSync(candidate))!;
    writeFileSync(shim, `#!/bin/sh\necho "$(pwd -P) $*" >> "${log}"\nexec "${real}" "$@"\n`);
    chmodSync(shim, 0o755);
    await changesOf({ workspaceRoot: f.root, git: { candidates: [shim] } }, 'worktree/A', 'worktree/B');
    const original = readFileSync(log, 'utf8').split('\n').filter((line) => line.startsWith(`${f.root} `));
    expect(original.filter((line) => line.includes(' status '))).toHaveLength(1);
    expect(original.filter((line) => line.includes(' config '))).toHaveLength(1);
    expect(original.filter((line) => line.includes(' diff-tree '))).toHaveLength(1);
    // Both folders forked from a commit of the original's HEAD.
    expect(readFileSync(log, 'utf8').split('\n').filter((line) => line.includes(' merge-base '))).toHaveLength(2);
  });
});
