import { describe, expect, it, vi } from 'vitest';
import type { App } from '@modelcontextprotocol/ext-apps';
import {
  beginView,
  commitView,
  parseReadProof,
  readMetaFor,
  releaseView,
  ViewBindingError,
  type ReadProof,
  type ViewAttempt,
} from './view-binding';

// The code a synchronous refusal carries, or null when nothing was thrown.
function thrownCode(run: () => unknown): string | null {
  try {
    run();
  } catch (cause) {
    return (cause as ViewBindingError).code;
  }
  return null;
}

const DOCUMENT_ID = `doc_${'1'.repeat(32)}`;
const TOKEN = (fill: string) => fill.repeat(64);
const VERSION = `sha256:${'a'.repeat(64)}`;
const EPOCH = 'e'.repeat(32);
const ATTEMPT: ViewAttempt = { attemptId: TOKEN('2'), documentId: DOCUMENT_ID, loadGeneration: 4 };
const PROOF: ReadProof = { ...ATTEMPT, documentVersion: VERSION, readProof: TOKEN('3') };

// A fake Host: each call's answer is computed from the request the screen sent, so an echo mistake is a failure.
function hostAnswering(answer: (method: string, params: Record<string, unknown>) => unknown) {
  const request = vi.fn(async (call: { method: string; params: Record<string, unknown> }) => answer(call.method, call.params));
  return { app: { request } as unknown as Pick<App, 'request'>, request };
}

describe('readMetaFor', () => {
  it('names the attempt on a bound read, and carries nothing otherwise', () => {
    expect(readMetaFor(ATTEMPT)).toEqual({ 'crewx/htmlViewerRead': { attemptId: ATTEMPT.attemptId } });
    expect(readMetaFor(null)).toEqual({});
  });
});

describe('parseReadProof', () => {
  const expected = { attemptId: ATTEMPT.attemptId, loadGeneration: 4, documentId: DOCUMENT_ID, documentVersion: VERSION };
  const valid = { attemptId: ATTEMPT.attemptId, loadGeneration: 4, documentId: DOCUMENT_ID, documentVersion: VERSION, readProof: TOKEN('3') };

  it('accepts exactly the proof the Host made for this attempt, document and version', () => {
    expect(parseReadProof(valid, expected)).toEqual(PROOF);
  });

  it('reports a missing proof as incomplete, because the read never completed at the Host', () => {
    expect(thrownCode(() => parseReadProof(undefined, expected))).toBe('UI_VIEW_INCOMPLETE');
  });

  it.each([
    ['an extra key', { ...valid, extra: true }],
    ['a missing key', { attemptId: valid.attemptId, loadGeneration: 4, documentId: DOCUMENT_ID, documentVersion: VERSION }],
    ['another attempt', { ...valid, attemptId: TOKEN('9') }],
    ['another generation', { ...valid, loadGeneration: 5 }],
    ['another document', { ...valid, documentId: `doc_${'2'.repeat(32)}` }],
    ['another version', { ...valid, documentVersion: `sha256:${'b'.repeat(64)}` }],
    ['a short proof token', { ...valid, readProof: 'abc' }],
    ['a proof that is not text', { ...valid, readProof: 7 }],
    ['not an object', 'proof'],
    ['null', null],
  ])('refuses a malformed or foreign proof: %s', (_label, value) => {
    expect(thrownCode(() => parseReadProof(value, expected))).toBe('UI_VIEW_INVALID');
  });
});

describe('beginView', () => {
  it('sends the exact request and returns the attempt the Host issued for this load', async () => {
    const { app, request } = hostAnswering((_method, params) => ({
      requestId: params.requestId, documentId: params.documentId, loadGeneration: params.loadGeneration, attemptId: TOKEN('2'),
    }));
    await expect(beginView(app, DOCUMENT_ID, 4)).resolves.toEqual(ATTEMPT);
    const [sent] = request.mock.calls[0]!;
    expect(sent.method).toBe('ui/crewx-html-view-begin');
    expect(Object.keys(sent.params).sort()).toEqual(['documentId', 'loadGeneration', 'requestId']);
    expect(sent.params.requestId).toMatch(/^[\x20-\x7e]{1,128}$/u);
  });

  it.each([
    ['a changed request ID', (params: Record<string, unknown>) => ({ ...params, requestId: 'other', attemptId: TOKEN('2') })],
    ['a changed document', (params: Record<string, unknown>) => ({ ...params, documentId: `doc_${'2'.repeat(32)}`, attemptId: TOKEN('2') })],
    ['a changed generation', (params: Record<string, unknown>) => ({ ...params, loadGeneration: 5, attemptId: TOKEN('2') })],
    ['an extra key', (params: Record<string, unknown>) => ({ ...params, attemptId: TOKEN('2'), extra: 1 })],
    ['a malformed attempt', (params: Record<string, unknown>) => ({ ...params, attemptId: 'short' })],
  ])('refuses an answer with %s', async (_label, answer) => {
    const { app } = hostAnswering((_method, params) => answer(params));
    await expect(beginView(app, DOCUMENT_ID, 4)).rejects.toMatchObject({ code: 'UI_VIEW_INVALID' });
  });

  it.each(['UI_VIEW_UNSUPPORTED', 'UI_VIEW_STALE', 'UI_VIEW_FAILED'])('passes through the Host refusal %s', async (code) => {
    const { app } = hostAnswering(() => ({ isError: true, _meta: { errorCode: code } }));
    await expect(beginView(app, DOCUMENT_ID, 4)).rejects.toMatchObject({ code });
  });

  it('turns a refusal the Host did not name into UI_VIEW_FAILED', async () => {
    const { app } = hostAnswering(() => ({ isError: true, _meta: { errorCode: 'SOMETHING_ELSE' } }));
    const error = await beginView(app, DOCUMENT_ID, 4).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(ViewBindingError);
    expect((error as ViewBindingError).code).toBe('UI_VIEW_FAILED');
  });
});

describe('commitView', () => {
  it('commits the proof with the epoch of the shown frame and returns the view identity', async () => {
    const { app, request } = hostAnswering((_method, params) => ({
      requestId: params.requestId, attemptId: params.attemptId, viewId: TOKEN('5'), documentId: DOCUMENT_ID,
      documentVersion: VERSION, documentEpoch: params.documentEpoch, loadGeneration: 4,
    }));
    await expect(commitView(app, ATTEMPT, PROOF, EPOCH)).resolves.toEqual({
      attemptId: ATTEMPT.attemptId, documentId: DOCUMENT_ID, loadGeneration: 4, viewId: TOKEN('5'), documentVersion: VERSION, documentEpoch: EPOCH,
    });
    const [sent] = request.mock.calls[0]!;
    expect(sent.method).toBe('ui/crewx-html-view-commit');
    expect(sent.params).toMatchObject({ attemptId: ATTEMPT.attemptId, loadGeneration: 4, readProof: PROOF.readProof, documentEpoch: EPOCH });
  });

  it.each([
    ['a different epoch', (params: Record<string, unknown>) => ({ ...params, documentEpoch: 'f'.repeat(32), viewId: TOKEN('5') })],
    ['a different version', (params: Record<string, unknown>) => ({ ...params, documentVersion: `sha256:${'c'.repeat(64)}`, viewId: TOKEN('5') })],
    ['a missing view', (params: Record<string, unknown>) => ({ ...params, viewId: undefined })],
  ])('refuses a commit answer with %s', async (_label, answer) => {
    const { app } = hostAnswering((method, params) => (method === 'ui/crewx-html-view-commit' ? answer({
      requestId: params.requestId, attemptId: params.attemptId, documentId: DOCUMENT_ID, documentVersion: VERSION,
      documentEpoch: params.documentEpoch, loadGeneration: 4,
    }) : null));
    await expect(commitView(app, ATTEMPT, PROOF, EPOCH)).rejects.toMatchObject({ code: 'UI_VIEW_INVALID' });
  });

  it('refuses a malformed epoch before anything is sent', async () => {
    const { app, request } = hostAnswering(() => null);
    await expect(commitView(app, ATTEMPT, PROOF, 'not-an-epoch')).rejects.toMatchObject({ code: 'UI_VIEW_INVALID' });
    expect(request).not.toHaveBeenCalled();
  });

  it('passes the Host refusal through, so a superseded attempt is stale', async () => {
    const { app } = hostAnswering(() => ({ isError: true, _meta: { errorCode: 'UI_VIEW_STALE' } }));
    await expect(commitView(app, ATTEMPT, PROOF, EPOCH)).rejects.toMatchObject({ code: 'UI_VIEW_STALE' });
  });
});

describe('releaseView', () => {
  it('releases the attempt it names', async () => {
    const { app, request } = hostAnswering((_method, params) => ({
      requestId: params.requestId, attemptId: params.attemptId, loadGeneration: params.loadGeneration, released: true,
    }));
    await expect(releaseView(app, ATTEMPT)).resolves.toBeUndefined();
    expect(request.mock.calls[0]![0]).toMatchObject({ method: 'ui/crewx-html-view-release', params: { attemptId: ATTEMPT.attemptId, loadGeneration: 4 } });
  });

  it('treats a late release of a superseded attempt as a refusal, not a success', async () => {
    const { app } = hostAnswering(() => ({ isError: true, _meta: { errorCode: 'UI_VIEW_STALE' } }));
    await expect(releaseView(app, ATTEMPT)).rejects.toMatchObject({ code: 'UI_VIEW_STALE' });
  });

  it('refuses an answer that does not confirm the release', async () => {
    const { app } = hostAnswering((_method, params) => ({
      requestId: params.requestId, attemptId: params.attemptId, loadGeneration: params.loadGeneration, released: false,
    }));
    await expect(releaseView(app, ATTEMPT)).rejects.toMatchObject({ code: 'UI_VIEW_INVALID' });
  });
});
