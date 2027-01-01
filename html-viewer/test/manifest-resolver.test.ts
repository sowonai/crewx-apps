import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  APP_TOOLS_FILE,
  buildMcpAppLocalRegistration,
  createMcpAppWorkspaceRegistry,
  discoverWorkspaceApps,
  listMcpAppAgentActions,
  resolveAppManifest,
  type McpAppInputSchema,
} from '@crewx/sdk';

// The App's built output, read by the SDK exactly as the Host reads it: manifest.json, dist/tools.json and the screen.
// Nothing here restates the manifest; the SDK's own resolver, discovery and registry decide what is accepted.
const appDirectory = fileURLToPath(new URL('..', import.meta.url));
const BUILT_FILES = ['manifest.json', 'dist/tools.json', 'ui/index.html', 'ui/state.json', 'icon.svg'];
const built = (file: string): Uint8Array => new Uint8Array(readFileSync(join(appDirectory, file)));
const roots: string[] = [];
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

const accessInputs = (actions: ReadonlyArray<{
  actionId: string; confirmation?: string; content?: unknown; backend?: unknown; _meta?: { ui?: { visibility?: readonly string[] } };
}>) => actions.map((action) => ({
  actionId: action.actionId, confirmation: action.confirmation, content: action.content,
  backend: action.backend, visibility: action._meta?.ui?.visibility,
})) as Parameters<typeof listMcpAppAgentActions>[0];

// A workspace whose apps/html-viewer folder holds the built files and nothing else.
function workspaceWithBuiltApp(): string {
  const root = mkdtempSync(join(tmpdir(), 'html-viewer-workspace-'));
  roots.push(root);
  for (const file of BUILT_FILES) {
    const target = join(root, 'apps', 'html-viewer', file);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(appDirectory, file), target);
  }
  return root;
}

const ACTION_IDS = ['select', 'clear', 'selectUnnamed', 'confirmDiscard', 'listDocuments', 'readDocument', 'readAsset', 'readAssets', 'captureFeedback', 'openFileLink',
  'setOpenNotes', 'readOpenNotes', 'listWorkFolders', 'listWorkDocuments', 'openWorkDocument', 'readWorkDocument', 'readWorkDocumentText', 'readWorkAssets'];

describe('the SDK resolver reads the built App', () => {
  it('accepts manifest.json with dist/tools.json, keeps all V2 runtime permissions, and lists eighteen actions', () => {
    const resolved = resolveAppManifest({ 'manifest.json': built('manifest.json'), [APP_TOOLS_FILE]: built('dist/tools.json') }, { mode: 'local' });
    expect(resolved.ok, JSON.stringify(resolved)).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.identity).toMatchObject({ pluginId: 'crewx-app-html-viewer' });
    expect(resolved.manifest.runtime).toEqual({ htmlDocuments: true, aiDocumentText: true, aiScreenCapture: true });
    expect(resolved.manifest.actions.map((action) => action.actionId)).toEqual(ACTION_IDS);
  });

  it('keeps Host document action shapes and routes captureFeedback to the visible screen', () => {
    const resolved = resolveAppManifest({ 'manifest.json': built('manifest.json'), [APP_TOOLS_FILE]: built('dist/tools.json') }, { mode: 'local' });
    if (!resolved.ok) throw new Error(JSON.stringify(resolved));
    const byId = Object.fromEntries(resolved.manifest.actions.map((action) => [action.actionId, action]));
    for (const actionId of ['select', 'clear', 'selectUnnamed', 'confirmDiscard']) expect(byId[actionId], actionId).not.toHaveProperty('content');
    // The SDK turns the view-call marker into the one core backend the Host routes to the visible screen; no skill backend remains.
    expect(byId.captureFeedback).toHaveProperty('backend', { type: 'core', handler: 'view.call' });
    expect(byId.captureFeedback).toHaveProperty('mutation', false);
    expect(byId.captureFeedback).not.toHaveProperty('content');
    expect(byId.captureFeedback).not.toHaveProperty('viewCall');
  });

  it('offers both read actions to agents but keeps setOpenNotes screen-only', () => {
    const resolved = resolveAppManifest({ 'manifest.json': built('manifest.json'), [APP_TOOLS_FILE]: built('dist/tools.json') }, { mode: 'local' });
    if (!resolved.ok) throw new Error(JSON.stringify(resolved));
    const byId = Object.fromEntries(resolved.manifest.actions.map((action) => [action.actionId, action]));
    expect(byId.setOpenNotes).toMatchObject({ _meta: { ui: { visibility: ['app'] } } });
    expect(byId.readOpenNotes?._meta?.ui).toBeUndefined();
    expect(byId.readWorkDocumentText?._meta?.ui).toBeUndefined();
    const offered = listMcpAppAgentActions(accessInputs(resolved.manifest.actions));
    expect(offered.map(({ actionId }) => actionId)).toContain('readOpenNotes');
    expect(offered.map(({ actionId }) => actionId)).toContain('readWorkDocumentText');
    expect(offered.map(({ actionId }) => actionId)).not.toContain('setOpenNotes');
    expect(JSON.stringify(resolved.manifest.stateProjection ?? {})).not.toMatch(/notes|documentVersion|documentText|worktree|place/iu);
    for (const actionId of ['setOpenNotes', 'readOpenNotes', 'readWorkDocumentText']) {
      expect(byId[actionId]).not.toHaveProperty('content');
    }
  });

  it('refuses the same manifest.json when a stale actions list sits beside dist/tools.json', () => {
    const manifest = JSON.parse(readFileSync(join(appDirectory, 'manifest.json'), 'utf8'));
    manifest._meta['dev.crewx'].actions = [];
    const resolved = resolveAppManifest({ 'manifest.json': new TextEncoder().encode(JSON.stringify(manifest)), [APP_TOOLS_FILE]: built('dist/tools.json') }, { mode: 'local' });
    expect(resolved.ok).toBe(false);
  });
});

describe('the SDK discovery registers the same App from its folder', () => {
  it('finds the App with no diagnostics, and the same eighteen actions and V2 runtime permissions', async () => {
    const discovery = await discoverWorkspaceApps(workspaceWithBuiltApp());
    expect(discovery.diagnostics).toEqual([]);
    const candidate = discovery.apps.find((app) => app.pluginId === 'crewx-app-html-viewer');
    expect(candidate).toBeDefined();
    expect(candidate!.normalized.manifest.runtime).toEqual({ htmlDocuments: true, aiDocumentText: true, aiScreenCapture: true });
    expect(candidate!.normalized.manifest.actions.map((action) => action.actionId)).toEqual(ACTION_IDS);
  });

  // The SDK does not export its mapping from a discovered candidate to a registration. This is the same mapping, written with
  // the exported builder, so the Host tool list comes from the SDK's registry and not from a copy of the tool names.
  it('registers the Host document tool with the App action definitions', async () => {
    const discovery = await discoverWorkspaceApps(workspaceWithBuiltApp());
    const candidate = discovery.apps.find((app) => app.pluginId === 'crewx-app-html-viewer');
    if (candidate === undefined) throw new Error('the App was not discovered');
    const registration = buildMcpAppLocalRegistration({
      appId: candidate.appId,
      name: candidate.name,
      description: candidate.description,
      ...(candidate.icon === undefined ? {} : { icon: candidate.icon }),
      ...(candidate.tone === undefined ? {} : { tone: candidate.tone }),
      ...(candidate.normalized.manifest.runtime === undefined ? {} : { runtime: candidate.normalized.manifest.runtime }),
      definition: candidate.definition,
      html: candidate.html,
      entryHash: candidate.entryHash,
      entryBytes: candidate.entryBytes,
      initialState: candidate.initialState,
      readToolName: candidate.toolNames.read,
      ...(candidate.toolNames.action === undefined ? {} : { actionToolName: candidate.toolNames.action }),
      actions: candidate.normalized.manifest.actions.map((action) => ({
        actionId: action.actionId,
        inputSchema: action.inputSchema as unknown as McpAppInputSchema,
        backend: action.backend,
      })),
    });
    expect(registration.toolDiagnostics).toEqual([]);
    const registry = createMcpAppWorkspaceRegistry({ localApps: [registration] });
    expect(registry.listLocalMcpApps().map((app) => app.appId)).toEqual([candidate.appId]);
    expect(registry.listLocalMcpAppTools().map((tool) => tool.name)).toContain('crewx_app_html_viewer_open');
  });
});

describe('the SDK agent-access rule', () => {
  // The SDK's own table (`resolveAgentAccess`) decides what an agent may call. The actions come from the resolver.
  // The SDK preserves the established action access contract. The server permission gate still limits document actions to the Host.
  it('offers an agent the approval-gated selection actions and the list, and none of the content actions', () => {
    const resolved = resolveAppManifest({ 'manifest.json': built('manifest.json'), [APP_TOOLS_FILE]: built('dist/tools.json') }, { mode: 'local' });
    if (!resolved.ok) throw new Error(JSON.stringify(resolved));
    const offered = listMcpAppAgentActions(accessInputs(resolved.manifest.actions));
    expect(Object.fromEntries(offered.map(({ actionId, access }) => [actionId, access]))).toEqual({
      select: 'approval_required',
      clear: 'approval_required',
      selectUnnamed: 'approval_required',
      listDocuments: 'approval_required',
      listWorkFolders: 'approval_required',
      listWorkDocuments: 'approval_required',
      openWorkDocument: 'approval_required',
      readOpenNotes: 'approval_required',
      readWorkDocumentText: 'approval_required',
    });
  });

});
