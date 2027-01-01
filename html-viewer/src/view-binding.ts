// The screen's side of the Host's loaded-view binding. The Host owns the contract. This file repeats its method names,
// metadata key, patterns and error codes, because the screen cannot import Host source.
//
// A load begins an attempt at the Host. Its document reads carry the attempt in request metadata, and the Host answers the last
// read with a proof. The screen commits the proof with the epoch of the frame it is about to show, and only that commit gives a
// view identity. Advisory measurement never grants any of this.

import type { App } from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';

export const VIEW_BINDING_CAPABILITY = 'crewx/htmlViewerBinding';
export const CAPTURE_V2_CAPABILITY = 'crewx/captureViewportV2';
export const VIEW_BEGIN_METHOD = 'ui/crewx-html-view-begin';
export const VIEW_COMMIT_METHOD = 'ui/crewx-html-view-commit';
export const VIEW_RELEASE_METHOD = 'ui/crewx-html-view-release';
export const CAPTURE_V2_METHOD = 'ui/crewx-capture-viewport-v2';
export const READ_PROOF_META = 'crewx/htmlViewerRead';
export const VIEW_ERROR_CODES = [
  'UI_VIEW_INVALID', 'UI_VIEW_UNSUPPORTED', 'UI_VIEW_STALE', 'UI_VIEW_BUSY',
  'UI_VIEW_READ_INVALID', 'UI_VIEW_INCOMPLETE', 'UI_VIEW_FAILED',
] as const;
export type ViewErrorCode = typeof VIEW_ERROR_CODES[number];

const TOKEN = /^[0-9a-f]{64}$/u;
const EPOCH = /^[0-9a-f]{32}$/u;
const VERSION = /^sha256:[0-9a-f]{64}$/u;

/** A load the screen began. Its reads and its commit must name exactly this attempt. */
export interface ViewAttempt {
  readonly attemptId: string;
  readonly documentId: string;
  readonly loadGeneration: number;
}

/** The read proof of one complete, contiguous document read of an attempt. It is kept apart from the file bytes. */
export interface ReadProof extends ViewAttempt {
  readonly documentVersion: string;
  readonly readProof: string;
}

/** A committed view. A v2 capture accepts only this identity, and its reply must repeat every field. */
export interface BoundView extends ViewAttempt {
  readonly viewId: string;
  readonly documentVersion: string;
  readonly documentEpoch: string;
}

/** A refusal of the binding. The code is one of VIEW_ERROR_CODES; anything the Host did not name becomes UI_VIEW_FAILED. */
export class ViewBindingError extends Error {
  readonly code: ViewErrorCode;
  constructor(code: ViewErrorCode) {
    super(code);
    this.name = 'ViewBindingError';
    this.code = code;
  }
}

type Json = Record<string, unknown>;

let sequence = 0;
const newRequestId = (): string => `view-${globalThis.crypto.randomUUID()}-${++sequence}`;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(value: Json, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

/** The request metadata that names the attempt on a document read. Other calls carry none. */
export function readMetaFor(attempt: ViewAttempt | null): Json {
  return attempt === null ? {} : { [READ_PROOF_META]: { attemptId: attempt.attemptId } };
}

/**
 * The proof the Host answered with the last read, checked against the attempt, the document and the version the read itself
 * returned. A missing proof means the read never completed at the Host; a malformed or foreign one is refused.
 */
export function parseReadProof(value: unknown, expected: ViewAttempt & { documentVersion: string }): ReadProof {
  if (value === undefined) throw new ViewBindingError('UI_VIEW_INCOMPLETE');
  if (!isRecord(value) || !exactKeys(value, ['attemptId', 'loadGeneration', 'documentId', 'documentVersion', 'readProof'])
    || value.attemptId !== expected.attemptId || value.loadGeneration !== expected.loadGeneration
    || value.documentId !== expected.documentId || value.documentVersion !== expected.documentVersion
    || typeof value.readProof !== 'string' || !TOKEN.test(value.readProof)) {
    throw new ViewBindingError('UI_VIEW_INVALID');
  }
  return {
    attemptId: expected.attemptId,
    loadGeneration: expected.loadGeneration,
    documentId: expected.documentId,
    documentVersion: expected.documentVersion,
    readProof: value.readProof,
  };
}

/** The code of a Host refusal, or null when the answer is not a refusal. */
function refusalOf(answer: unknown): ViewErrorCode | null {
  if (!isRecord(answer) || answer.isError !== true) return null;
  const meta = isRecord(answer._meta) ? answer._meta : {};
  const code = meta.errorCode;
  return typeof code === 'string' && (VIEW_ERROR_CODES as readonly string[]).includes(code) ? code as ViewErrorCode : 'UI_VIEW_FAILED';
}

function send(app: Pick<App, 'request'>, method: string, params: Json): Promise<unknown> {
  const request = app.request.bind(app) as unknown as (request: { method: string; params: Json }, schema: typeof anyResult) => Promise<unknown>;
  return request({ method, params }, anyResult);
}
const anyResult = z.unknown();

/** Starts the attempt for one load of one document. The Host supersedes every earlier view when it answers. */
export async function beginView(app: Pick<App, 'request'>, documentId: string, loadGeneration: number): Promise<ViewAttempt> {
  const requestId = newRequestId();
  const answer = await send(app, VIEW_BEGIN_METHOD, { requestId, documentId, loadGeneration });
  const refused = refusalOf(answer);
  if (refused) throw new ViewBindingError(refused);
  if (!isRecord(answer) || !exactKeys(answer, ['requestId', 'documentId', 'loadGeneration', 'attemptId'])
    || answer.requestId !== requestId || answer.documentId !== documentId || answer.loadGeneration !== loadGeneration
    || typeof answer.attemptId !== 'string' || !TOKEN.test(answer.attemptId)) {
    throw new ViewBindingError('UI_VIEW_INVALID');
  }
  return { attemptId: answer.attemptId, documentId, loadGeneration };
}

/** Commits the proof of a complete read with the epoch of the frame that shows it. Only this gives the view its identity. */
export async function commitView(app: Pick<App, 'request'>, attempt: ViewAttempt, proof: ReadProof, documentEpoch: string): Promise<BoundView> {
  if (!EPOCH.test(documentEpoch)) throw new ViewBindingError('UI_VIEW_INVALID');
  const requestId = newRequestId();
  const answer = await send(app, VIEW_COMMIT_METHOD, {
    requestId, attemptId: attempt.attemptId, loadGeneration: attempt.loadGeneration, readProof: proof.readProof, documentEpoch,
  });
  const refused = refusalOf(answer);
  if (refused) throw new ViewBindingError(refused);
  if (!isRecord(answer) || !exactKeys(answer, ['requestId', 'attemptId', 'viewId', 'documentId', 'documentVersion', 'documentEpoch', 'loadGeneration'])
    || answer.requestId !== requestId || answer.attemptId !== attempt.attemptId || answer.documentId !== attempt.documentId
    || answer.loadGeneration !== attempt.loadGeneration || answer.documentEpoch !== documentEpoch
    || answer.documentVersion !== proof.documentVersion || typeof answer.viewId !== 'string' || !TOKEN.test(answer.viewId)
    || typeof answer.documentVersion !== 'string' || !VERSION.test(answer.documentVersion)) {
    throw new ViewBindingError('UI_VIEW_INVALID');
  }
  return {
    attemptId: attempt.attemptId, documentId: attempt.documentId, loadGeneration: attempt.loadGeneration,
    viewId: answer.viewId, documentVersion: answer.documentVersion, documentEpoch,
  };
}

/** Releases the attempt when its screen no longer shows it. The Host answers a superseded attempt with a refusal. */
export async function releaseView(app: Pick<App, 'request'>, attempt: ViewAttempt): Promise<void> {
  const requestId = newRequestId();
  const answer = await send(app, VIEW_RELEASE_METHOD, { requestId, attemptId: attempt.attemptId, loadGeneration: attempt.loadGeneration });
  const refused = refusalOf(answer);
  if (refused) throw new ViewBindingError(refused);
  if (!isRecord(answer) || !exactKeys(answer, ['requestId', 'attemptId', 'loadGeneration', 'released'])
    || answer.requestId !== requestId || answer.attemptId !== attempt.attemptId
    || answer.loadGeneration !== attempt.loadGeneration || answer.released !== true) {
    throw new ViewBindingError('UI_VIEW_INVALID');
  }
}

