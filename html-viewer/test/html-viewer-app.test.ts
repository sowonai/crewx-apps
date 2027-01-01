import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { collect } from '../lib/document-catalog';

const appDirectory = fileURLToPath(new URL('..', import.meta.url));
const dist = join(appDirectory, 'dist');
const BEFORE = { documentId: 'doc_75d169c623a5d883f82c1cbc74075a92', documentName: 'TRIP-MAP.html' };
const CONTENT_ACTIONS = new Set(['readDocument', 'readAsset', 'readAssets', 'readWorkDocument', 'readWorkAssets']);

type Answer = { outcome?: string; errorCode?: string; state?: unknown; result?: unknown; body?: string };

function runApp(workspace: string, stdin: string, nowMs = 1_760_000_000_000) {
  return spawnSync(process.execPath, [join(dist, 'main.mjs')], {
    cwd: appDirectory,
    input: stdin,
    env: {
      CREWX_WORKSPACE_ROOT: workspace,
      CREWX_APP_INSTANCE_ID: 'uic_test_html_viewer',
      CREWX_APP_REQUEST_ID: 'test-request',
      CREWX_APP_NOW_MS: String(nowMs),
      CREWX_APP_ACTOR_KIND: 'user',
    },
    maxBuffer: 8 * 1024 * 1024,
  });
}

function call(workspace: string, actionId: string, input: unknown, state: unknown = BEFORE, nowMs?: number): Answer {
  const content = CONTENT_ACTIONS.has(actionId);
  const request = {
    schemaVersion: content ? 2 : 1,
    actionId,
    input,
    state,
    ...(content ? { content: { in: null, out: { mediaType: 'application/json', range: null } } } : {}),
  };
  const run = runApp(workspace, `${JSON.stringify(request)}${content ? '\n' : ''}`, nowMs);
  expect(run.status, run.stderr.toString()).toBe(0);
  const stdout = run.stdout.toString();
  const payload = content ? stdout.slice(0, stdout.indexOf('\n')) : stdout;
  const answer = JSON.parse(payload) as Answer;
  return content ? { ...answer, body: stdout.slice(payload.length + 1) } : answer;
}

const hostOnly = (answer: Answer): void => {
  expect(answer).toMatchObject({ outcome: 'rejected', errorCode: 'CAPABILITY_DENIED', state: BEFORE });
};

describe('the generated tool list and manifest', () => {
  it('retains the Host document action ids and schemas, with no staticMap action or arbitrary backend', () => {
    const tools = JSON.parse(readFileSync(join(dist, 'tools.json'), 'utf8')).actions as Array<Record<string, any>>;
    expect(tools.map((tool) => tool.actionId)).toEqual([
      'select', 'clear', 'selectUnnamed', 'confirmDiscard', 'listDocuments', 'readDocument', 'readAsset', 'readAssets', 'captureFeedback', 'openFileLink',
      'setOpenNotes', 'readOpenNotes', 'listWorkFolders', 'listWorkDocuments', 'openWorkDocument', 'readWorkDocument', 'readWorkDocumentText', 'readWorkAssets',
    ]);
    expect(tools.every((tool) => !Object.hasOwn(tool, 'backend'))).toBe(true);

    expect(tools.find((tool) => tool.actionId === 'select')).toMatchObject({
      capability: 'htmlDocuments.select', mutation: true, confirmation: 'none',
      inputSchema: {
        type: 'object',
        properties: {
          documentId: { type: 'string', minLength: 1, maxLength: 64 },
          documentName: { type: 'string', minLength: 1, maxLength: 2048 },
        },
        required: ['documentId', 'documentName'], additionalProperties: false,
      },
      resultProjection: { allow: ['documentId', 'documentName'] },
    });
    expect(tools.find((tool) => tool.actionId === 'selectUnnamed')).toMatchObject({
      capability: 'htmlDocuments.select', mutation: true, confirmation: 'none',
      inputSchema: {
        type: 'object',
        properties: { documentId: { type: 'string', minLength: 1, maxLength: 64 }, documentName: { type: 'null' } },
        required: ['documentId', 'documentName'], additionalProperties: false,
      },
      resultProjection: { allow: ['documentId', 'documentName'] },
    });
    expect(tools.find((tool) => tool.actionId === 'clear')).toMatchObject({
      capability: 'htmlDocuments.clear', mutation: true, confirmation: 'none',
      inputSchema: {
        type: 'object', properties: { documentId: { type: 'null' }, documentName: { type: 'null' } },
        required: ['documentId', 'documentName'], additionalProperties: false,
      },
      resultProjection: { allow: ['documentId', 'documentName'] },
    });
    expect(tools.find((tool) => tool.actionId === 'confirmDiscard')).toMatchObject({
      capability: 'htmlDocuments.discardAnnotations', mutation: true, confirmation: 'native',
      inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      resultProjection: { allow: ['documentId', 'documentName'] },
    });
    expect(tools.find((tool) => tool.actionId === 'listDocuments')).toMatchObject({
      capability: 'htmlDocuments.list', mutation: false, confirmation: 'none',
      inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      resultProjection: { allow: ['config', 'documents', 'roots', 'issues'] },
    });
    for (const actionId of ['readDocument', 'readAsset']) {
      expect(tools.find((tool) => tool.actionId === actionId), actionId).toMatchObject({
        capability: 'htmlDocuments.read', mutation: false, confirmation: 'none',
        content: { out: { mediaType: 'application/json' } },
        resultProjection: { allow: ['version', 'size', 'offset', 'end', 'done'] },
      });
    }
    expect(tools.find((tool) => tool.actionId === 'readAssets')).toMatchObject({
      capability: 'htmlDocuments.read', mutation: false, confirmation: 'none',
      content: { out: { mediaType: 'application/json' } },
      inputSchema: {
        type: 'object', required: ['documentId', 'version', 'items'], additionalProperties: false,
        properties: { items: { type: 'array', maxItems: 32 } },
      },
      resultProjection: { allow: ['documentVersion', 'items', 'pending'] },
    });
    expect(tools.find((tool) => tool.actionId === 'setOpenNotes')).toMatchObject({
      _meta: { ui: { visibility: ['app'] } }, mutation: true, resultProjection: { allow: ['accepted', 'documentId', 'noteRevision'] },
    });
    expect(tools.find((tool) => tool.actionId === 'readOpenNotes')).toMatchObject({
      mutation: false, resultProjection: { allow: ['documentId', 'documentName', 'place', 'documentVersion', 'noteRevision', 'handedOverAt', 'notes'] },
    });
    expect(tools.find((tool) => tool.actionId === 'readWorkDocumentText')).toMatchObject({
      mutation: false, resultProjection: { allow: ['documentId', 'documentName', 'place', 'documentVersion', 'size', 'text', 'truncated'] },
    });
  });

  it('declares the three V2 runtime permissions and no external connection', () => {
    const manifest = JSON.parse(readFileSync(join(appDirectory, 'manifest.json'), 'utf8'));
    const crewx = manifest._meta['dev.crewx'];
    expect(manifest.name).toBe('crewx-app-html-viewer');
    expect(crewx.runtime).toEqual({ htmlDocuments: true, aiDocumentText: true, aiScreenCapture: true });
    expect(crewx.stateProjection.allow).toEqual(['documentId', 'documentName']);
    expect(crewx).not.toHaveProperty('actions');
    expect(crewx).not.toHaveProperty('connectDomains');
  });
});

describe('Host-only document action fallbacks', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'html-viewer-app-host-only-'));
  afterAll(() => rmSync(workspace, { recursive: true, force: true }));

  it.each([
    ['select', { documentId: 'doc_new', documentName: 'NEW.html' }],
    ['selectUnnamed', { documentId: 'doc_new', documentName: null }],
    ['clear', { documentId: null, documentName: null }],
    ['confirmDiscard', {}],
    ['listDocuments', {}],
    ['readDocument', { documentId: 'doc_new', offset: 0, version: '' }],
    ['readAsset', { documentId: 'doc_new', reference: 'theme.css', offset: 0, version: '' }],
    ['readAssets', { documentId: 'doc_new', version: `sha256:${'a'.repeat(64)}`, items: [{ reference: 'theme.css', offset: 0 }] }],
  ] as const)('%s refuses execution in the App process', (actionId, input) => {
    hostOnly(call(workspace, actionId, input, BEFORE));
  });

  it('does not recognize the removed staticMap action', () => {
    expect(call(workspace, 'staticMap', {}, BEFORE)).toMatchObject({ errorCode: 'INPUT_INVALID', state: BEFORE });
  });
});

const CAPTURE_INPUT = {
  documentId: BEFORE.documentId,
  viewRef: 'a'.repeat(43),
  expectedAnnotationRevision: 'snapshot-3',
};

describe('captureFeedback, the screen-only view call', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'html-viewer-app-capture-'));
  afterAll(() => rmSync(workspace, { recursive: true, force: true }));

  it('keeps the existing read-only view-call contract', () => {
    const tools = JSON.parse(readFileSync(join(dist, 'tools.json'), 'utf8')).actions as Array<Record<string, any>>;
    const tool = tools.find((candidate) => candidate.actionId === 'captureFeedback');
    expect(tool).toMatchObject({
      capability: 'htmlDocuments.captureFeedback',
      mutation: false,
      confirmation: 'none',
      viewCall: true,
      inputSchema: {
        type: 'object',
        properties: {
          documentId: { type: 'string', minLength: 1, maxLength: 64 },
          viewRef: { type: 'string', minLength: 43, maxLength: 43 },
          expectedAnnotationRevision: { type: 'string', minLength: 1, maxLength: 64 },
        },
        required: ['documentId', 'viewRef', 'expectedAnnotationRevision'],
        additionalProperties: false,
      },
      resultProjection: { allow: ['status', 'documentId', 'annotationRevision', 'capturedAt', 'view', 'text', 'coverage', 'excluded'] },
    });
    expect(tool).not.toHaveProperty('content');
  });

  it('is refused by the App process itself, with no state change', () => {
    const run = runApp(workspace, JSON.stringify({ schemaVersion: 1, actionId: 'captureFeedback', input: CAPTURE_INPUT, state: BEFORE }));
    expect(run.status, run.stderr.toString()).toBe(0);
    expect(JSON.parse(run.stdout.toString())).toMatchObject({ errorCode: 'VIEW_CALL_SCREEN_ONLY', state: BEFORE });
  });
});

// The built program, started as the Host starts it: no PATH and no HOME.
describe('work folder actions in the App process', () => {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'html-viewer-app-work-')));
  afterAll(() => rmSync(workspace, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: workspace, stdio: 'pipe' });
  mkdirSync(join(workspace, 'docs/wireframe'), { recursive: true });
  writeFileSync(join(workspace, '.gitignore'), 'worktree/\n');
  writeFileSync(join(workspace, 'docs/wireframe/a.html'), '<p>original</p>');
  git('init', '-q');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'test');
  git('add', '-A');
  git('commit', '-qm', 'base');
  git('worktree', 'add', '-q', '-b', 'wi/a', 'worktree/A');
  writeFileSync(join(workspace, 'worktree/A/docs/wireframe/a.html'), '<p>folder</p>');

  it('lists, opens (changing the selection) and reads a worktree document', () => {
    expect(call(workspace, 'listWorkFolders', {})).toMatchObject({ result: { folders: [{ place: 'worktree/A' }] } });
    const opened = call(workspace, 'openWorkDocument', { place: 'worktree/A', relativeName: 'docs/wireframe/a.html' });
    const { documentId } = opened.result as { documentId: string };
    expect(opened).toMatchObject({
      state: { documentId, documentName: 'a.html' }, result: { documentId, documentName: 'a.html', place: 'worktree/A' },
    });
    const read = call(workspace, 'readWorkDocument', { documentId, offset: 0, version: '' });
    expect(Buffer.from(JSON.parse(read.body!).base64, 'base64').toString()).toBe('<p>folder</p>');
    expect(call(workspace, 'readWorkDocumentText', { documentId }, opened.state)).toMatchObject({
      result: { documentId, documentName: 'a.html', place: 'worktree/A', text: '<p>folder</p>', truncated: false,
        documentVersion: expect.stringMatching(/^sha256:[0-9a-f]{64}$/u) },
    });
  });

  it('hands finished notes to the agent action by instance, current document and newest note revision', async () => {
    const catalog = await collect({ workspace, content: workspace, tag: null });
    const originalId = catalog.documents.find((document) => document.name === 'a.html')!.id;
    const workId = call(workspace, 'openWorkDocument', { place: 'worktree/A', relativeName: 'docs/wireframe/a.html' }).result as {
      documentId: string; documentName: string;
    };
    const selectedWork = call(workspace, 'openWorkDocument', { place: 'worktree/A', relativeName: 'docs/wireframe/a.html' }).state as Record<string, unknown>;
    const base = selectedWork;
    const workNotes = call(workspace, 'setOpenNotes', {
      documentId: workId.documentId, documentName: workId.documentName, place: 'worktree/A',
      documentVersion: `sha256:${'a'.repeat(64)}`, noteRevision: 100, status: 'ready',
      notes: [{ id: 'note-work', number: 1, text: 'work note' }],
    }, base);
    expect(call(workspace, 'readOpenNotes', { documentId: workId.documentId }, workNotes.state)).toMatchObject({
      result: { documentId: workId.documentId, documentName: 'a.html', place: 'worktree/A', noteRevision: 100,
        notes: [{ id: 'note-work', text: 'work note' }] },
    });

    const selectedOriginal = { ...workNotes.state as Record<string, unknown>, documentId: originalId, documentName: 'a.html' };
    const originalNotes = call(workspace, 'setOpenNotes', {
      documentId: originalId, documentName: 'a.html', place: '', documentVersion: `sha256:${'b'.repeat(64)}`,
      noteRevision: 101, status: 'ready', notes: [{ id: 'note-original', number: 1, text: 'original note' }],
    }, selectedOriginal);
    expect(call(workspace, 'readOpenNotes', { documentId: originalId }, originalNotes.state)).toMatchObject({
      result: { documentId: originalId, documentName: 'a.html', place: null, notes: [{ id: 'note-original', text: 'original note' }] },
    });
    expect(call(workspace, 'readOpenNotes', { documentId: workId.documentId }, originalNotes.state)).toMatchObject({ errorCode: 'OPEN_NOTES_STALE' });

    const switched = { ...originalNotes.state as Record<string, unknown>, documentId: 'doc_other', documentName: 'other.html' };
    const invalidated = call(workspace, 'setOpenNotes', {
      documentId: originalId, documentName: 'a.html', place: '', documentVersion: `sha256:${'b'.repeat(64)}`,
      noteRevision: 102, status: 'discarded', notes: [],
    }, switched);
    expect(invalidated).toMatchObject({ result: { accepted: true, noteRevision: 102 } });
    const switchedBack = { ...invalidated.state as Record<string, unknown>, documentId: originalId, documentName: 'a.html' };
    expect(call(workspace, 'readOpenNotes', { documentId: originalId }, switchedBack)).toMatchObject({ errorCode: 'OPEN_NOTES_DISCARDED' });

    const late = call(workspace, 'setOpenNotes', {
      documentId: originalId, documentName: 'a.html', place: '', documentVersion: `sha256:${'b'.repeat(64)}`,
      noteRevision: 99, status: 'ready', notes: [{ id: 'note-old', number: 1, text: 'late note' }],
    }, switchedBack);
    expect(late).toMatchObject({ result: { accepted: false, noteRevision: 102 } });
    expect(call(workspace, 'readOpenNotes', { documentId: originalId }, switchedBack)).toMatchObject({ errorCode: 'OPEN_NOTES_DISCARDED' });
  });

  it('discards the note record when another work folder document opens, and keeps it when the same one opens again', () => {
    writeFileSync(join(workspace, 'worktree/A/docs/wireframe/b.html'), '<p>second</p>');
    const open = (name: string, state?: unknown) => call(workspace, 'openWorkDocument',
      { place: 'worktree/A', relativeName: `docs/wireframe/${name}` }, state);
    const first = open('a.html');
    const { documentId } = first.result as { documentId: string };
    const handedOver = call(workspace, 'setOpenNotes', {
      documentId, documentName: 'a.html', place: 'worktree/A', documentVersion: `sha256:${'c'.repeat(64)}`,
      noteRevision: 200, status: 'ready', notes: [{ id: 'note-left', number: 1, text: 'left behind' }],
    }, first.state).state as Record<string, unknown>;
    expect(open('a.html', handedOver).state).toEqual(handedOver);

    const other = open('b.html', handedOver).state as Record<string, unknown>;
    expect(other.openNotes).toMatchObject({ documentId, status: 'discarded', notes: [], noteRevision: 200 });
    const back = open('a.html', other).state;
    expect(call(workspace, 'readOpenNotes', { documentId }, back)).toMatchObject({ errorCode: 'OPEN_NOTES_DISCARDED' });
  });

  it.each([
    ['an earlier record with notes', [{ id: 'old-note', number: 1, text: 'old text' }]],
    ['an earlier empty record', []],
  ])('does not answer %s while a new handoff is pending or after it fails', (_, oldNotes) => {
    const documentId = BEFORE.documentId;
    const documentName = BEFORE.documentName;
    const prior = {
      ...BEFORE,
      openNotes: {
        instanceId: 'uic_test_html_viewer', documentId, documentName, place: null,
        documentVersion: `sha256:${'a'.repeat(64)}`, noteRevision: 7, status: 'ready', notes: oldNotes,
      },
    };
    const pending = call(workspace, 'setOpenNotes', {
      documentId, documentName, place: '', documentVersion: `sha256:${'b'.repeat(64)}`,
      noteRevision: 8, status: 'pending', notes: [],
    }, prior);
    expect(pending).toMatchObject({ result: { accepted: true, noteRevision: 8 } });
    expect(call(workspace, 'readOpenNotes', { documentId }, pending.state)).toMatchObject({ errorCode: 'OPEN_NOTES_PENDING' });

    const failed = call(workspace, 'setOpenNotes', {
      documentId, documentName, place: '', documentVersion: `sha256:${'b'.repeat(64)}`,
      noteRevision: 9, status: 'ready', notes: [{ id: 'too-long', number: 2, text: 'x'.repeat(201) }],
    }, pending.state);
    expect(failed).toMatchObject({ outcome: 'rejected', errorCode: 'OPEN_NOTES_TOO_LARGE' });
    expect(call(workspace, 'readOpenNotes', { documentId }, failed.state)).toMatchObject({ errorCode: 'OPEN_NOTES_PENDING' });
  });

  it('answers notes as of their handoff, with a time that a later read does not refresh', () => {
    const { documentId, documentName } = BEFORE;
    const handedOver = call(workspace, 'setOpenNotes', {
      documentId, documentName, place: '', documentVersion: `sha256:${'a'.repeat(64)}`,
      noteRevision: 41, status: 'ready', notes: [{ id: 'note', number: 1, text: 'as of then' }],
    }, BEFORE, Date.parse('2026-12-25T01:02:03.004Z'));
    const expected = { result: { noteRevision: 41, handedOverAt: '2026-12-25T01:02:03.004Z' } };
    const first = call(workspace, 'readOpenNotes', { documentId }, handedOver.state, Date.parse('2026-12-25T02:00:00.000Z'));
    expect(first).toMatchObject(expected);
    // A read writes no state, so the next read sees the same record.
    expect(first.state).toBeUndefined();
    expect(call(workspace, 'readOpenNotes', { documentId }, handedOver.state, Date.parse('2026-12-25T03:00:00.000Z'))).toMatchObject(expected);
  });

  it('errors for a missing, discarded or stale note handoff instead of claiming zero notes', () => {
    const missing = { documentId: 'doc_0123456789abcdef0123456789abcdef', documentName: 'same.html' };
    expect(call(workspace, 'readOpenNotes', { documentId: missing.documentId }, missing)).toMatchObject({ errorCode: 'OPEN_NOTES_UNAVAILABLE' });
    const discardedState = {
      ...missing,
      openNotes: { instanceId: 'uic_test_html_viewer', documentId: missing.documentId, documentName: missing.documentName,
        place: null, documentVersion: `sha256:${'c'.repeat(64)}`, noteRevision: 8, status: 'discarded', notes: [] },
    };
    expect(call(workspace, 'readOpenNotes', { documentId: missing.documentId }, discardedState)).toMatchObject({ errorCode: 'OPEN_NOTES_DISCARDED' });
    expect(call(workspace, 'readOpenNotes', { documentId: missing.documentId }, { ...missing, documentId: 'doc_fedcba9876543210fedcba9876543210' }))
      .toMatchObject({ errorCode: 'OPEN_NOTES_STALE' });
  });

  it('refuses with the selection kept', () => {
    expect(call(workspace, 'openWorkDocument', { place: '../x', relativeName: 'docs/wireframe/a.html' }))
      .toMatchObject({ outcome: 'rejected', errorCode: 'FOLDER_INVALID', state: BEFORE });
  });

  it('declares read shapes equal to the Host’s', () => {
    const tools = JSON.parse(readFileSync(join(dist, 'tools.json'), 'utf8')).actions as Array<Record<string, any>>;
    const shape = (actionId: string) => {
      const { inputSchema, content, resultProjection, mutation, confirmation } = tools.find((tool) => tool.actionId === actionId)!;
      return { inputSchema, content, resultProjection, mutation, confirmation };
    };
    expect(shape('readWorkDocument')).toEqual(shape('readDocument'));
    expect(shape('readWorkAssets')).toEqual(shape('readAssets'));
  });
});
