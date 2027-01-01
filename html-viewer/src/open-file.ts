// The screen side of `openFileLink`: show exactly the document a path names, or nothing. Host and DOM free.
import { z } from 'zod/v4';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

export const OPEN_FILE_TOOL = 'openFileLink';
export const openFileInput = z.strictObject({ relativeName: z.string().min(1).max(1024) });
export type OpenFileReason = 'not-found' | 'outside-folders' | 'work-folder-gone' | 'permission' | 'too-large' | 'unreadable' | 'list-failed';
/** `cancelled` is only the person keeping their notes. A `cannot-open` without a reason has none of the listed causes. */
export type OpenFileOutcome =
  | { readonly status: 'opened' | 'cancelled' | 'busy' }
  | { readonly status: 'cannot-open'; readonly reason?: OpenFileReason };

export function openFileResult(outcome: OpenFileOutcome): CallToolResult {
  return { content: [{ type: 'text', text: outcome.status }], structuredContent: { ...outcome } };
}

const PERMISSION_CODES = new Set(['CAPABILITY_DENIED', 'APP_PERMISSION_DENIED', 'APP_PERMISSION_HOST_REQUIRED', 'PLACE_DENIED',
  // The Host offers the read binding and then refuses it: a permission that reading needs is off.
  'UI_VIEW_UNSUPPORTED']);
// Not a fault of the file: the notes changed while it opened, or the Host refused to bind the view.
const NO_REASON_CODES = new Set(['DRAFTS_CHANGED', 'VIEW_BIND', 'SUPERSEDED']);

/** The reason for a read or selection that failed with this code. */
export function reasonOfCode(code: string): OpenFileReason | undefined {
  if (PERMISSION_CODES.has(code)) return 'permission';
  if (code === 'PLACE_NOT_FOUND' || code === 'PLACE_GONE') return 'work-folder-gone';
  if (code === 'GIT_UNAVAILABLE' || code === 'PLACE_CHECK_FAILED' || /^(CONFIG_|ROOT_)/u.test(code)) return 'list-failed';
  if (code === 'CONTENT_TOO_LARGE') return 'too-large';
  if (code === 'DOCUMENT_NOT_FOUND') return 'not-found';
  return NO_REASON_CODES.has(code) ? undefined : 'unreadable';
}

/** The reason for a document list that could not be read. */
export function reasonOfListCode(code: string): OpenFileReason {
  return PERMISSION_CODES.has(code) ? 'permission' : 'list-failed';
}

/** Why a path that the list does not hold is not there: only direct children of an approved folder are documents. */
export function missingReason(path: string, roots: readonly string[]): OpenFileReason {
  const wanted = path.normalize('NFC');
  const folder = wanted.slice(0, Math.max(0, wanted.lastIndexOf('/')));
  return roots.some((root) => root.normalize('NFC') === folder) ? 'not-found' : 'outside-folders';
}

/** The work folder a path is below, the longest one first, and the path inside it. Names are compared exactly. */
export function folderOfPath(relativeName: string, places: readonly { readonly name: string }[]): { name: string; path: string } | null {
  const wanted = relativeName.normalize('NFC');
  const name = places.map((place) => place.name).filter((folder) => wanted.startsWith(`${folder.normalize('NFC')}/`))
    .sort((left, right) => right.length - left.length)[0];
  return name === undefined ? null : { name, path: wanted.slice(name.normalize('NFC').length + 1) };
}

/**
 * Whether an original at exactly this path may be shown without first reading the work folder list. A path under
 * `worktree/` never may: there the folder's document is shown or nothing.
 */
export function needsNoPlaces(relativeName: string, places: readonly { readonly name: string }[]): boolean {
  return !relativeName.normalize('NFC').startsWith('worktree/') && folderOfPath(relativeName, places) === null;
}

export interface OpenFileScreen {
  /** The first document list was read and the screen can select. */
  listed: () => boolean;
  /** Why the last read of the document list failed, or null. */
  listFailure: () => OpenFileReason | null;
  /** Reads the list again after a failure. The failure is cleared at once. */
  retryList: () => void;
  /** A dialog waits for the person, or a capture runs: nothing else may start. */
  blocked: () => boolean;
  /** A read or selection is in flight; it ends by itself. */
  working: () => boolean;
  /** The one document at exactly this path, reading the list once more when it is not there, or why there is none. */
  find: (relativeName: string) => Promise<{ readonly id: string } | { readonly reason: OpenFileReason }>;
  /** The document on screen, when it is also the selected one and its last open succeeded. */
  shown: () => string | null;
  selected: () => string | null;
  /** Unsaved notes that leaving the shown document would ask about. */
  dirty: () => boolean;
  /** Reads the selected document (again). */
  reload: () => Promise<boolean>;
  /** Selects through the same path a click uses. `kept` is the person keeping their notes. Nothing changes once aborted. */
  select: (documentId: string, signal: AbortSignal) => Promise<'kept' | 'sent'>;
  /** Why the last open or selection failed. */
  failure: () => OpenFileReason | undefined;
  wait: (ms: number) => Promise<void>;
}

const STEP_MS = 100;
const READY_STEPS = 300;

async function until(screen: OpenFileScreen, done: () => boolean, signal: AbortSignal): Promise<void> {
  for (let step = 0; step < READY_STEPS && !signal.aborted && !done(); step += 1) await screen.wait(STEP_MS);
}

const cannot = (reason?: OpenFileReason): OpenFileOutcome => (reason ? { status: 'cannot-open', reason } : { status: 'cannot-open' });

export async function openFile(screen: OpenFileScreen, relativeName: string, signal: AbortSignal): Promise<OpenFileOutcome> {
  // A link never opens anything hidden, a work folder in a hidden folder included. Choosing by hand is not this path.
  if (relativeName.split('/').some((segment) => segment.startsWith('.'))) return cannot('outside-folders');
  if (screen.blocked()) return { status: 'busy' };
  if (screen.listFailure()) screen.retryList();
  await until(screen, () => screen.listFailure() !== null || (screen.listed() && !screen.working()), signal);
  // A screen that never gets its list cannot open anything; it is not merely busy.
  if (!screen.listed()) return cannot(screen.listFailure() ?? 'list-failed');
  if (screen.working() || screen.blocked()) return { status: 'busy' };
  const found = await screen.find(relativeName);
  if ('reason' in found) return cannot(found.reason);
  await until(screen, () => !screen.working(), signal);
  if (screen.working() || screen.blocked()) return { status: 'busy' };
  // A closed or left window changes nothing.
  if (signal.aborted) return cannot();
  const documentId = found.id;
  if (screen.selected() === documentId && (screen.shown() === documentId || !screen.dirty())) {
    return await screen.reload() && screen.shown() === documentId ? { status: 'opened' } : cannot(screen.failure());
  }
  if (await screen.select(documentId, signal) === 'kept') return { status: 'cancelled' };
  // The selection may still be finishing on the delivery that came second.
  await until(screen, () => screen.shown() === documentId || (!screen.working() && !screen.blocked()), signal);
  return screen.shown() === documentId ? { status: 'opened' } : cannot(screen.failure());
}
