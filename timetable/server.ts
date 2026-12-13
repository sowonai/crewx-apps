import { AppError, CrewXApp, Tool, type JsonObject } from '@crewx/sdk/app';
import { EMPTY_VERSION, processRequest } from './lib/timetable-engine.mjs';

export { EMPTY_VERSION, processRequest };
export { parseMarkdown } from './lib/timetable-doc.mjs';

export interface TimetableState extends JsonObject {
  readonly documents: readonly JsonObject[];
  readonly selectedId: string;
  readonly title: string;
  readonly type: string;
  readonly theme: string;
  readonly version: string;
  readonly entries: readonly JsonObject[];
}

const EMPTY_STATE: TimetableState = {
  documents: [],
  selectedId: '',
  title: '',
  type: '',
  theme: '',
  version: EMPTY_VERSION,
  entries: [],
};

const STATE_KEYS = ['documents', 'selectedId', 'title', 'type', 'theme', 'version', 'entries'];

export default class TimetableApp extends CrewXApp<TimetableState> {
  static definition = {
    manifestVersion: 2,
    pluginId: 'crewx-app-timetable',
    definitionId: 'crewx-app-timetable',
    version: 1,
    name: 'Timetable',
    description: 'A timetable app that edits a daily circular timetable and a weekly class schedule from Markdown source files.',
    entry: 'ui/index.html',
    usage: 'window',
    surfaces: ['inline', 'panel'],
    size: { height: 320 },
    initialState: { path: 'ui/state.json' },
    stateProjection: { allow: STATE_KEYS },
  } as const;

  emptyState(): TimetableState {
    return EMPTY_STATE;
  }

  errorState(_code: string, _detail: string | null, context: { readonly state: unknown }): TimetableState {
    return context.state as TimetableState;
  }

  private async run(actionId: string, input: JsonObject): Promise<void> {
    const response = await processRequest({ schemaVersion: 1, actionId, input, state: this.state });
    if (!response) throw new AppError('FILESYSTEM_ERROR', 'failed');
    if ('outcome' in response) throw new AppError(response.errorCode, response.outcome);
    this.setState(response.state as TimetableState);
  }

  @Tool({
    name: 'load',
    description: 'Load a timetable or select a saved timetable.',
    capability: 'timetable.read',
    inputSchema: {
      type: 'object',
      properties: { documentId: { type: 'string', minLength: 35, maxLength: 35 } },
      required: [],
      additionalProperties: false,
    },
  })
  load(input: { readonly documentId?: string }): Promise<void> {
    return this.run('load', input as JsonObject);
  }

  @Tool({
    name: 'create_timetable',
    description: 'Create a daily or weekly timetable.',
    capability: 'timetable.write',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 120 },
        type: { type: 'string', enum: ['daily', 'weekly'] },
      },
      required: ['title', 'type'],
      additionalProperties: false,
    },
  })
  createTimetable(input: { readonly title: string; readonly type: 'daily' | 'weekly' }): Promise<void> {
    return this.run('create_timetable', input as unknown as JsonObject);
  }

  @Tool({
    name: 'rename_timetable',
    description: 'Rename a timetable using its current version.',
    capability: 'timetable.write',
    inputSchema: {
      type: 'object',
      properties: {
        documentId: { type: 'string', minLength: 35, maxLength: 35 },
        expectedVersion: { type: 'string', minLength: 64, maxLength: 64 },
        title: { type: 'string', minLength: 1, maxLength: 120 },
      },
      required: ['documentId', 'expectedVersion', 'title'],
      additionalProperties: false,
    },
  })
  renameTimetable(input: { readonly documentId: string; readonly expectedVersion: string; readonly title: string }): Promise<void> {
    return this.run('rename_timetable', input as unknown as JsonObject);
  }

  @Tool({
    name: 'delete_timetable',
    description: 'Delete a timetable using its current version.',
    capability: 'timetable.write',
    confirmation: 'native',
    inputSchema: {
      type: 'object',
      properties: {
        documentId: { type: 'string', minLength: 35, maxLength: 35 },
        expectedVersion: { type: 'string', minLength: 64, maxLength: 64 },
      },
      required: ['documentId', 'expectedVersion'],
      additionalProperties: false,
    },
  })
  deleteTimetable(input: { readonly documentId: string; readonly expectedVersion: string }): Promise<void> {
    return this.run('delete_timetable', input as unknown as JsonObject);
  }

  @Tool({
    name: 'upsert_entry',
    description: 'Add or update a timetable entry.',
    capability: 'timetable.write',
    inputSchema: {
      type: 'object',
      properties: {
        documentId: { type: 'string', minLength: 35, maxLength: 35 },
        expectedVersion: { type: 'string', minLength: 64, maxLength: 64 },
        id: { type: 'string', minLength: 5, maxLength: 10 },
        days: { type: 'array', items: { type: 'string', enum: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] }, minItems: 1, maxItems: 7 },
        start: { type: 'string', minLength: 5, maxLength: 5 },
        end: { type: 'string', minLength: 5, maxLength: 5 },
        title: { type: 'string', minLength: 1, maxLength: 120 },
        location: { type: 'string', maxLength: 80 },
      },
      required: ['documentId', 'expectedVersion', 'start', 'end', 'title'],
      additionalProperties: false,
    },
  })
  upsertEntry(input: {
    readonly documentId: string;
    readonly expectedVersion: string;
    readonly id?: string;
    readonly days?: readonly string[];
    readonly start: string;
    readonly end: string;
    readonly title: string;
    readonly location?: string;
  }): Promise<void> {
    return this.run('upsert_entry', input as unknown as JsonObject);
  }

  @Tool({
    name: 'delete_entry',
    description: 'Delete a timetable entry by its current row id.',
    capability: 'timetable.write',
    inputSchema: {
      type: 'object',
      properties: {
        documentId: { type: 'string', minLength: 35, maxLength: 35 },
        expectedVersion: { type: 'string', minLength: 64, maxLength: 64 },
        entryId: { type: 'string', minLength: 5, maxLength: 10 },
      },
      required: ['documentId', 'expectedVersion', 'entryId'],
      additionalProperties: false,
    },
  })
  deleteEntry(input: { readonly documentId: string; readonly expectedVersion: string; readonly entryId: string }): Promise<void> {
    return this.run('delete_entry', input as unknown as JsonObject);
  }

  @Tool({
    name: 'replace_markdown',
    description: 'Replace a timetable document with validated Markdown.',
    capability: 'timetable.write',
    inputSchema: {
      type: 'object',
      properties: {
        documentId: { type: 'string', minLength: 35, maxLength: 35 },
        expectedVersion: { type: 'string', minLength: 64, maxLength: 64 },
        markdown: { type: 'string' },
      },
      required: ['documentId', 'expectedVersion', 'markdown'],
      additionalProperties: false,
    },
  })
  replaceMarkdown(input: { readonly documentId: string; readonly expectedVersion: string; readonly markdown: string }): Promise<void> {
    return this.run('replace_markdown', input as unknown as JsonObject);
  }

  @Tool({
    name: 'set_theme',
    description: 'Set the visual theme of a timetable.',
    capability: 'timetable.write',
    inputSchema: {
      type: 'object',
      properties: {
        documentId: { type: 'string', minLength: 35, maxLength: 35 },
        expectedVersion: { type: 'string', minLength: 64, maxLength: 64 },
        theme: { type: 'string', enum: ['simple', 'berry', 'bear', 'night', 'unicorn', 'chick', 'pinkcat', 'blossom', 'ocean', 'cheese', 'bunny', 'dino'] },
      },
      required: ['documentId', 'expectedVersion', 'theme'],
      additionalProperties: false,
    },
  })
  setTheme(input: { readonly documentId: string; readonly expectedVersion: string; readonly theme: string }): Promise<void> {
    return this.run('set_theme', input as unknown as JsonObject);
  }
}
