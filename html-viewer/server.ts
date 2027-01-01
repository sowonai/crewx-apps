import { AppError, CrewXApp, Tool, type AppErrorContext, type JsonObject } from '@crewx/sdk/app';
import { ActionFailure } from './lib/action-failure';
import * as work from './lib/work-actions';

const MAX_ASSET_BYTES = 4 * 1024 * 1024;
const MAX_ASSET_BATCH_ITEMS = 32;

type FinishedNote = { id: string; number: number; text: string };
type OpenNotesRecord = {
  instanceId: string;
  documentId: string;
  documentName: string | null;
  place: string | null;
  documentVersion: string;
  noteRevision: number;
  handedOverAt: string;
  notes: FinishedNote[];
  status: 'pending' | 'ready' | 'discarded';
};
type HtmlViewerState = JsonObject & {
  documentId: string | null;
  documentName: string | null;
  openNotes?: OpenNotesRecord;
};

const MAX_OPEN_NOTES_BYTES = 128 * 1024;
const NOTE_TEXT_LIMIT = 200;

// The screen gets the code and outcome. Anything else is the SDK's to report.
async function answering<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    throw error instanceof ActionFailure ? new AppError(error.code, error.detail, { outcome: error.outcome }) : error;
  }
}

// The Host intercepts these action ids when runtime.htmlDocuments is enabled. This fallback fails closed if a
// document action reaches the App process without the Host permission check.
function hostOnlyActionError(): AppError {
  return new AppError('CAPABILITY_DENIED', 'HTML Viewer document actions require the permissioned CrewX Host.', { outcome: 'rejected' });
}

export default class HtmlViewerApp extends CrewXApp<HtmlViewerState> {
  static definition = {
    manifestVersion: 2,
    pluginId: 'crewx-app-html-viewer',
    definitionId: 'crewx-app-html-viewer',
    version: 18,
    name: 'HTML Viewer',
    description: 'Shows approved HTML reports, mockups and documents. Agents can read finished sticky notes and work-folder document text through bounded App actions.',
    icon: 'file-text',
    tone: 'sky',
    entry: 'ui/index.html',
    initialState: { path: 'ui/state.json' },
    surfaces: ['inline', 'panel'],
    size: { height: 640 },
    stateProjection: { allow: ['documentId', 'documentName'] },
  } as const;

  // A refused Host-only action stores the state it found, so no fallback can erase the selection.
  errorState(_code: string, _detail: string | null, { state }: AppErrorContext): HtmlViewerState {
    return state as HtmlViewerState;
  }

  @Tool({
    name: 'select',
    description: 'Show one approved workspace document in the HTML Viewer.',
    capability: 'htmlDocuments.select',
    mutation: true,
    confirmation: 'none',
    inputSchema: {
      type: 'object',
      properties: {
        documentId: { type: 'string', minLength: 1, maxLength: 64 },
        documentName: { type: 'string', minLength: 1, maxLength: 2048 },
      },
      required: ['documentId', 'documentName'],
      additionalProperties: false,
    },
    resultProjection: { allow: ['documentId', 'documentName'] },
  })
  select(_input: JsonObject): JsonObject {
    throw hostOnlyActionError();
  }

  @Tool({
    name: 'clear',
    description: 'Clear the selected document.',
    capability: 'htmlDocuments.clear',
    mutation: true,
    confirmation: 'none',
    inputSchema: {
      type: 'object',
      properties: {
        documentId: { type: 'null' },
        documentName: { type: 'null' },
      },
      required: ['documentId', 'documentName'],
      additionalProperties: false,
    },
    resultProjection: { allow: ['documentId', 'documentName'] },
  })
  clear(_input: JsonObject): JsonObject {
    throw hostOnlyActionError();
  }

  @Tool({
    name: 'selectUnnamed',
    description: 'Show one approved workspace document that has no display name.',
    capability: 'htmlDocuments.select',
    mutation: true,
    confirmation: 'none',
    inputSchema: {
      type: 'object',
      properties: {
        documentId: { type: 'string', minLength: 1, maxLength: 64 },
        documentName: { type: 'null' },
      },
      required: ['documentId', 'documentName'],
      additionalProperties: false,
    },
    resultProjection: { allow: ['documentId', 'documentName'] },
  })
  selectUnnamed(_input: JsonObject): JsonObject {
    throw hostOnlyActionError();
  }

  // The person confirms the discard of sticky notes. The selection is answered back and not changed.
  @Tool({
    name: 'confirmDiscard',
    description: 'Confirm that the person discards the sticky notes of the open document. Does not change the selection.',
    capability: 'htmlDocuments.discardAnnotations',
    mutation: true,
    confirmation: 'native',
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    resultProjection: { allow: ['documentId', 'documentName'] },
  })
  confirmDiscard(_input: JsonObject): JsonObject {
    throw hostOnlyActionError();
  }

  // The action shape stays stable; the permissioned Host supplies the approved list without running App code.
  @Tool({
    name: 'listDocuments',
    description: 'List the approved HTML documents of the workspace roots, with each root status and the files that were left out. Changes nothing.',
    capability: 'htmlDocuments.list',
    mutation: false,
    readOnly: true,
    confirmation: 'none',
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    resultProjection: { allow: ['config', 'documents', 'roots', 'issues'] },
  })
  async listDocuments(): Promise<JsonObject> {
    throw hostOnlyActionError();
  }

  // One base64 chunk of a listed document, for the screen only. The Host supplies content and the version pins
  // the file across chunks; this App process never reads the workspace document.
  @Tool({
    name: 'readDocument',
    description: 'Read one listed HTML document in chunks, for the screen only. Changes nothing.',
    capability: 'htmlDocuments.read',
    mutation: false,
    readOnly: true,
    confirmation: 'none',
    inputSchema: {
      type: 'object',
      properties: {
        documentId: { type: 'string', minLength: 1, maxLength: 64 },
        offset: { type: 'integer', minimum: 0, maximum: 5242880 },
        version: { type: 'string', maxLength: 71 },
      },
      required: ['documentId', 'offset', 'version'],
      additionalProperties: false,
    },
    content: { out: { mediaType: 'application/json' } },
    resultProjection: { allow: ['version', 'size', 'offset', 'end', 'done'] },
  })
  async readDocument(_input: JsonObject): Promise<JsonObject> {
    throw hostOnlyActionError();
  }

  // One base64 chunk of a file that a listed document refers to, such as its stylesheet. Screen-only, like readDocument.
  @Tool({
    name: 'readAsset',
    description: 'Read one file a listed HTML document refers to by a relative path, for the screen only. Changes nothing.',
    capability: 'htmlDocuments.read',
    mutation: false,
    readOnly: true,
    confirmation: 'none',
    inputSchema: {
      type: 'object',
      properties: {
        documentId: { type: 'string', minLength: 1, maxLength: 64 },
        reference: { type: 'string', minLength: 1, maxLength: 512 },
        offset: { type: 'integer', minimum: 0, maximum: 5242880 },
        version: { type: 'string', maxLength: 71 },
      },
      required: ['documentId', 'reference', 'offset', 'version'],
      additionalProperties: false,
    },
    content: { out: { mediaType: 'application/json' } },
    resultProjection: { allow: ['version', 'size', 'offset', 'end', 'done'] },
  })
  async readAsset(_input: JsonObject): Promise<JsonObject> {
    throw hostOnlyActionError();
  }

  // Batched asset bytes remain screen-only content. The result contains per-reference metadata and continuation inputs, never bodies.
  @Tool({
    name: 'readAssets',
    description: 'Read several approved relative assets for one unchanged listed document in bounded chunks, for the screen only. Changes nothing.',
    capability: 'htmlDocuments.read',
    mutation: false,
    readOnly: true,
    confirmation: 'none',
    inputSchema: {
      type: 'object',
      properties: {
        documentId: { type: 'string', minLength: 1, maxLength: 64 },
        version: { type: 'string', minLength: 71, maxLength: 71 },
        items: {
          type: 'array',
          maxItems: MAX_ASSET_BATCH_ITEMS,
          items: {
            type: 'object',
            properties: {
              reference: { type: 'string', minLength: 1, maxLength: 512 },
              offset: { type: 'integer', minimum: 0, maximum: MAX_ASSET_BYTES },
              version: { type: 'string', maxLength: 71 },
              knownVersion: { type: 'string', maxLength: 71 },
            },
            required: ['reference', 'offset'],
            additionalProperties: false,
          },
        },
      },
      required: ['documentId', 'version', 'items'],
      additionalProperties: false,
    },
    content: { out: { mediaType: 'application/json' } },
    resultProjection: { allow: ['documentVersion', 'items', 'pending'] },
  })
  async readAssets(_input: JsonObject): Promise<JsonObject> {
    throw hostOnlyActionError();
  }

  // Only the visible screen answers this read-only request: the SDK refuses it on every other route before the method runs. The body
  // refuses the same way, so no path can return an empty answer. It stores nothing; the PNG and the full text never enter the App.
  @Tool({
    name: 'captureFeedback',
    description: 'Capture the loaded HTML view with its sticky notes as one PNG and the full text. Only the visible screen answers it. Changes nothing.',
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
  })
  captureFeedback(): JsonObject {
    throw new AppError('VIEW_CALL_SCREEN_ONLY', 'This action can only be called through the visible App screen.');
  }

  // An answer link a person pressed. Only the visible screen can switch documents, so it alone answers.
  @Tool({
    name: 'openFileLink',
    description: 'Show the workspace HTML document at this workspace-relative path in the open viewer. Only the visible screen answers it.',
    capability: 'htmlDocuments.openFile',
    mutation: false,
    confirmation: 'none',
    viewCall: true,
    visibility: ['app'],
    inputSchema: {
      type: 'object',
      properties: { relativeName: { type: 'string', minLength: 1, maxLength: 1024 } },
      required: ['relativeName'],
      additionalProperties: false,
    },
    resultProjection: { allow: ['status', 'reason'] },
    entrypoints: [{ type: 'dev.crewx/file', extensions: ['.html'] }],
  })
  openFileLink(): JsonObject {
    throw new AppError('VIEW_CALL_SCREEN_ONLY', 'This action can only be called through the visible App screen.');
  }

  // The visible editor hands over only finished note text. It is private instance state, outside content and stateProjection.
  @Tool({
    name: 'setOpenNotes',
    description: 'Save the finished notes of the open document for the App to answer readOpenNotes. Screen only.',
    capability: 'htmlDocuments.syncNotes',
    mutation: true,
    confirmation: 'none',
    visibility: ['app'],
    inputSchema: {
      type: 'object',
      properties: {
        documentId: { type: 'string', minLength: 1, maxLength: 64 },
        documentName: { type: 'string', maxLength: 2048 },
        place: { type: 'string', maxLength: 1024 },
        documentVersion: { type: 'string', minLength: 71, maxLength: 71 },
        noteRevision: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
        status: { type: 'string', enum: ['pending', 'ready', 'discarded'] },
        notes: {
          type: 'array', maxItems: 100,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', minLength: 1, maxLength: 128 },
              number: { type: 'integer', minimum: 1, maximum: 1000000 },
              text: { type: 'string', maxLength: NOTE_TEXT_LIMIT * 2 },
            },
            required: ['id', 'number', 'text'], additionalProperties: false,
          },
        },
      },
      required: ['documentId', 'documentName', 'place', 'documentVersion', 'noteRevision', 'status', 'notes'],
      additionalProperties: false,
    },
    resultProjection: { allow: ['accepted', 'documentId', 'noteRevision'] },
  })
  setOpenNotes(input: JsonObject): JsonObject {
    const documentId = input['documentId'] as string;
    const documentName = (input['documentName'] as string) || null;
    const place = (input['place'] as string) || null;
    const documentVersion = input['documentVersion'] as string;
    const noteRevision = input['noteRevision'] as number;
    const status = input['status'] as 'pending' | 'ready' | 'discarded';
    const notes = input['notes'] as FinishedNote[];
    if (status !== 'discarded' && (documentId !== this.state.documentId || documentName !== this.state.documentName)) {
      throw new AppError('OPEN_NOTES_STALE', 'The open document changed before its notes were handed over.', { outcome: 'rejected' });
    }
    if (status !== 'ready' && notes.length !== 0) {
      throw new AppError('OPEN_NOTES_INPUT_INVALID', 'A pending or discarded note record must be empty.', { outcome: 'rejected' });
    }
    if (notes.some((note) => Array.from(note.text).length > NOTE_TEXT_LIMIT)
      || Buffer.byteLength(JSON.stringify(notes), 'utf8') > MAX_OPEN_NOTES_BYTES) {
      throw new AppError('OPEN_NOTES_TOO_LARGE', 'The finished notes exceed the App limit.', { outcome: 'rejected' });
    }
    const current = this.state.openNotes;
    if (current?.instanceId === this.context.instanceId) {
      if (noteRevision < current.noteRevision) {
        return { accepted: false, documentId, noteRevision: current.noteRevision };
      }
      if (noteRevision === current.noteRevision) {
        const same = current.documentId === documentId && current.documentName === documentName && current.place === place
          && current.documentVersion === documentVersion && current.status === status
          && JSON.stringify(current.notes) === JSON.stringify(notes);
        if (!same) throw new AppError('OPEN_NOTES_REVISION_CONFLICT', 'This note revision already has a different value.', { outcome: 'rejected' });
        return { accepted: true, documentId, noteRevision };
      }
    }
    const openNotes: OpenNotesRecord = {
      instanceId: this.context.instanceId, documentId, documentName, place, documentVersion, noteRevision, status,
      handedOverAt: new Date(this.context.nowMs).toISOString(),
      notes: notes.map(({ id, number, text }) => ({ id, number, text })),
    };
    this.setState({ ...(this.state as HtmlViewerState), openNotes });
    return { accepted: true, documentId, noteRevision };
  }

  @Tool({
    name: 'readOpenNotes',
    description: 'Read the finished sticky notes the visible HTML Viewer last handed over for its currently open document, as of handedOverAt. The screen may have newer notes.',
    capability: 'htmlDocuments.readNotes',
    mutation: false,
    readOnly: true,
    confirmation: 'none',
    inputSchema: {
      type: 'object',
      properties: { documentId: { type: 'string', minLength: 1, maxLength: 64 } },
      required: ['documentId'], additionalProperties: false,
    },
    resultProjection: { allow: ['documentId', 'documentName', 'place', 'documentVersion', 'noteRevision', 'handedOverAt', 'notes'] },
  })
  readOpenNotes(input: JsonObject): JsonObject {
    const documentId = input['documentId'] as string;
    if (documentId !== this.state.documentId) {
      throw new AppError('OPEN_NOTES_STALE', 'Those notes are not for the document open now.', { outcome: 'rejected' });
    }
    const record = this.state.openNotes;
    if (!record) throw new AppError('OPEN_NOTES_UNAVAILABLE', 'The screen has not handed over finished notes for this document.', { outcome: 'rejected' });
    if (record.instanceId !== this.context.instanceId || record.documentId !== documentId
      || record.documentName !== this.state.documentName) {
      throw new AppError('OPEN_NOTES_STALE', 'The saved note record does not match the open document.', { outcome: 'rejected' });
    }
    if (record.status === 'discarded') {
      throw new AppError('OPEN_NOTES_DISCARDED', 'The person discarded the notes for this document.', { outcome: 'rejected' });
    }
    if (record.status === 'pending') {
      throw new AppError('OPEN_NOTES_PENDING', 'The screen is handing over the current notes. Read them again when it finishes.', { outcome: 'rejected' });
    }
    return {
      documentId: record.documentId,
      documentName: record.documentName,
      place: record.place,
      documentVersion: record.documentVersion,
      noteRevision: record.noteRevision,
      handedOverAt: record.handedOverAt,
      notes: record.notes.map((note) => ({ ...note })),
    };
  }

  // ---- Work folders (git worktrees). The App's own process answers these; the Host answers the actions above for the
  // original documents only. Each needs the permission to run the App program on the PC.
  // A folder is named `place` and a document inside it `relativeName`: the manifest rule reserves every key that ends in
  // `folder` or `path`, in inputs and in results.

  @Tool({
    name: 'listWorkFolders',
    description: 'List the work folders (git worktrees inside the workspace). With changesOf, at most 8 of the returned place values, list the documents each of those changed. With stamps and no changesOf, each folder also carries a short stamp that moves when its files or commits do. Changes nothing.',
    capability: 'htmlWorkFolders.list',
    mutation: false,
    readOnly: true,
    confirmation: 'none',
    inputSchema: {
      type: 'object',
      properties: {
        changesOf: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string', minLength: 1, maxLength: 1024 } },
        stamps: { type: 'boolean' },
      },
      required: [],
      additionalProperties: false,
    },
    resultProjection: { allow: ['folders'] },
  })
  async listWorkFolders(input: JsonObject): Promise<JsonObject> {
    return answering(() => work.listWorkFolders(this.work(), input));
  }

  @Tool({
    name: 'listWorkDocuments',
    description: 'With place, list the documents of that work folder, with a changed flag and the relative name inside it; changes false leaves that check out. With documentId, tell which work folder a selected document belongs to, or that the folder is gone and which original path matches; documents true adds that folder\'s unchecked documents. Give place or documentId, not both. Changes nothing.',
    capability: 'htmlWorkFolders.list',
    mutation: false,
    readOnly: true,
    confirmation: 'none',
    inputSchema: {
      type: 'object',
      properties: {
        place: { type: 'string', minLength: 1, maxLength: 1024 },
        documentId: { type: 'string', minLength: 1, maxLength: 64 },
        changes: { type: 'boolean' },
        documents: { type: 'boolean' },
      },
      required: [],
      additionalProperties: false,
    },
    resultProjection: {
      allow: ['place', 'branch', 'detached', 'status', 'sharedChanged', 'documents', 'config', 'roots', 'issues', 'documentId', 'gone', 'relativeName', 'originalRelativeName'],
    },
  })
  async listWorkDocuments(input: JsonObject): Promise<JsonObject> {
    return answering(() => work.listWorkDocuments(this.work(), input));
  }

  @Tool({
    name: 'openWorkDocument',
    description: 'Show one document of a work folder in the HTML Viewer. place is a place value listWorkFolders returned; relativeName is the document inside that folder, such as docs/wireframe/name.html.',
    capability: 'htmlWorkFolders.open',
    mutation: true,
    confirmation: 'none',
    inputSchema: {
      type: 'object',
      properties: {
        place: { type: 'string', minLength: 1, maxLength: 1024 },
        relativeName: { type: 'string', minLength: 1, maxLength: 1024 },
      },
      required: ['place', 'relativeName'],
      additionalProperties: false,
    },
    resultProjection: { allow: ['documentId', 'documentName', 'place'] },
  })
  async openWorkDocument(input: JsonObject): Promise<JsonObject> {
    const opened = await answering(() => work.openWorkDocument(this.work(), input));
    const state = this.state as HtmlViewerState;
    // This switch does not pass the Host's select, so the note record of the document left is discarded here, as the Host does.
    // noteRevision stays, so a late older record is still refused.
    const openNotes = state.openNotes && state.documentId !== opened.documentId
      ? { ...state.openNotes, status: 'discarded' as const, notes: [] } : state.openNotes;
    this.setState({ ...state, documentId: opened.documentId as string, documentName: opened.documentName as string,
      ...(openNotes ? { openNotes } : {}) });
    return opened;
  }

  @Tool({
    name: 'readWorkDocument',
    description: 'Read one listed work folder HTML document in chunks, for the screen only. Changes nothing.',
    capability: 'htmlWorkFolders.read',
    mutation: false,
    readOnly: true,
    confirmation: 'none',
    inputSchema: {
      type: 'object',
      properties: {
        documentId: { type: 'string', minLength: 1, maxLength: 64 },
        offset: { type: 'integer', minimum: 0, maximum: 5242880 },
        version: { type: 'string', maxLength: 71 },
      },
      required: ['documentId', 'offset', 'version'],
      additionalProperties: false,
    },
    content: { out: { mediaType: 'application/json' } },
    resultProjection: { allow: ['version', 'size', 'offset', 'end', 'done'] },
  })
  async readWorkDocument(input: JsonObject): Promise<JsonObject> {
    const chunk = await answering(() => work.readWorkDocument(this.work(), input));
    this.setContent(chunk.body);
    return chunk.result;
  }

  @Tool({
    name: 'readWorkDocumentText',
    description: 'Read the bounded plain text of one listed work-folder document for an agent, with its version and whether it was cut.',
    capability: 'htmlWorkFolders.readText',
    mutation: false,
    readOnly: true,
    confirmation: 'none',
    inputSchema: {
      type: 'object',
      properties: { documentId: { type: 'string', minLength: 1, maxLength: 64 } },
      required: ['documentId'], additionalProperties: false,
    },
    resultProjection: { allow: ['documentId', 'documentName', 'place', 'documentVersion', 'size', 'text', 'truncated'] },
  })
  async readWorkDocumentText(input: JsonObject): Promise<JsonObject> {
    return answering(() => work.readWorkDocumentText(this.work(), input));
  }

  @Tool({
    name: 'readWorkAssets',
    description: 'Read several approved relative assets for one unchanged listed work folder document in bounded chunks, for the screen only. Changes nothing.',
    capability: 'htmlWorkFolders.read',
    mutation: false,
    readOnly: true,
    confirmation: 'none',
    inputSchema: {
      type: 'object',
      properties: {
        documentId: { type: 'string', minLength: 1, maxLength: 64 },
        version: { type: 'string', minLength: 71, maxLength: 71 },
        items: {
          type: 'array',
          maxItems: MAX_ASSET_BATCH_ITEMS,
          items: {
            type: 'object',
            properties: {
              reference: { type: 'string', minLength: 1, maxLength: 512 },
              offset: { type: 'integer', minimum: 0, maximum: MAX_ASSET_BYTES },
              version: { type: 'string', maxLength: 71 },
              knownVersion: { type: 'string', maxLength: 71 },
            },
            required: ['reference', 'offset'],
            additionalProperties: false,
          },
        },
      },
      required: ['documentId', 'version', 'items'],
      additionalProperties: false,
    },
    content: { out: { mediaType: 'application/json' } },
    resultProjection: { allow: ['documentVersion', 'items', 'pending'] },
  })
  async readWorkAssets(input: JsonObject): Promise<JsonObject> {
    const batch = await answering(() => work.readWorkAssets(this.work(), input));
    this.setContent(batch.body);
    return batch.result;
  }

  private work(): work.WorkContext {
    return { workspaceRoot: this.workspaceRoot, agent: this.context.actor !== 'user' };
  }
}
