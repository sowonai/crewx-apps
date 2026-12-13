import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync,
  realpathSync, renameSync, statSync, unlinkSync, writeFileSync, closeSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { AppError, CrewXApp, Tool } from '@crewx/sdk/app';
import { isValidMapId, mapIdFromTitle, parseMapDocument } from './lib/map-format.mjs';
import { effectiveNode, linksFromEdges, parseRelations, parseTargets, targetIndex } from './lib/ontology.mjs';
import { mapListVersion, readDefinitionFiles } from './lib/workspace-files.mjs';

const DATA_DIRECTORY = join('docs', 'relation-maps');
const MAX_TEXT_BYTES = 48_000;
const MAX_CHUNKS = 16;
const CHUNK_LENGTH = 4_096;
// CrewX refuses a result over 512 KiB (EXEC_OUTPUT_INVALID), and then no map opens at all. Stay well under it.
const RESULT_BUDGET = 400 * 1024;
const LOAD_KEYS = ['maps', 'mapId', 'text', 'version', 'entities', 'ontology', 'links', 'listVersion'];

type MapSummary = {
  mapId: string;
  title: string;
  nodeCount: number;
  edgeCount: number;
  readError: ReturnType<typeof parseMapDocument>['readError'];
  modifiedAt: string;
};
type MapNode = { id: string; name: string; kind: string; note: string };
type ParsedMap = Omit<ReturnType<typeof parseMapDocument>, 'nodes'> & { nodes: MapNode[] };

function rejected(code: string): never {
  throw new AppError(code, null, { outcome: 'rejected' });
}

function versionOf(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && rel !== '..' && !isAbsolute(rel));
}

function workspaceRoot(root: string): string {
  return realpathSync(root);
}

function mapDirectory(root: string, create = false): { workspace: string; directory: string } | null {
  const workspace = workspaceRoot(root);
  const expected = join(workspace, DATA_DIRECTORY);
  if (!existsSync(expected)) {
    if (!create) return null;
    mkdirSync(expected, { recursive: true });
  }
  const directory = realpathSync(expected);
  if (!isInside(workspace, directory)) rejected('MAP_ID_INVALID');
  return { workspace, directory };
}

function safeMapFile(root: string, mapId: string, createDirectory = false): { directory: string; file: string } {
  if (!isValidMapId(mapId)) rejected('MAP_ID_INVALID');
  const found = mapDirectory(root, createDirectory);
  if (!found) rejected('MAP_NOT_FOUND');
  const file = join(found.directory, `${mapId}.md`);
  if (!existsSync(file)) rejected('MAP_NOT_FOUND');
  try {
    if (lstatSync(file).isSymbolicLink()) rejected('MAP_ID_INVALID');
    const realFile = realpathSync(file);
    if (!isInside(found.directory, realFile) || dirname(realFile) !== found.directory) rejected('MAP_ID_INVALID');
  } catch (error) {
    if (error instanceof AppError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') rejected('MAP_NOT_FOUND');
    throw error;
  }
  return { directory: found.directory, file };
}

function readMap(file: string, mapId: string): { mapId: string; text: string; version: string; modifiedAt: string; summary: MapSummary; parsed: ParsedMap } {
  const text = readFileSync(file, 'utf8');
  const stat = statSync(file);
  const parsed = parseMapDocument(text) as ParsedMap;
  return {
    mapId,
    text,
    version: versionOf(text),
    modifiedAt: stat.mtime.toISOString(),
    parsed,
    summary: {
      mapId,
      title: parsed.title || mapId,
      nodeCount: parsed.nodes.length,
      edgeCount: parsed.edges.length,
      readError: parsed.readError,
      modifiedAt: stat.mtime.toISOString(),
    },
  };
}

function listMaps(root: string, maximum = 200): ReturnType<typeof readMap>[] {
  const found = mapDirectory(root);
  if (!found) return [];
  const result: ReturnType<typeof readMap>[] = [];
  for (const name of readdirSync(found.directory)) {
    if (!name.endsWith('.md')) continue;
    const mapId = name.slice(0, -3);
    if (!isValidMapId(mapId)) continue;
    const file = join(found.directory, name);
    try {
      if (lstatSync(file).isSymbolicLink()) continue;
      const realFile = realpathSync(file);
      if (!isInside(found.directory, realFile) || dirname(realFile) !== found.directory) continue;
      result.push(readMap(realFile, mapId));
    } catch {
      // A map that cannot be read should not prevent the remaining maps from opening.
    }
  }
  return result.sort((a, b) => Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt)).slice(0, maximum);
}

// The name and kind of a target in `entities`: the definition when there is one, otherwise the most recent map that has it.
function allEntities(maps: ReturnType<typeof listMaps>, definitions: Map<string, unknown>) {
  const byId = new Map<string, { id: string; name: string; kind: string; mapIds: string[] }>();
  for (const map of maps) {
    if (map.parsed.readError) continue;
    for (const node of map.parsed.nodes) {
      const entity = byId.get(node.id);
      if (entity) {
        if (!entity.mapIds.includes(map.mapId)) entity.mapIds.push(map.mapId);
      } else {
        const { name, kind } = effectiveNode(node, definitions.get(node.id));
        byId.set(node.id, { id: node.id, name, kind, mapIds: [map.mapId] });
      }
    }
  }
  return [...byId.values()];
}

// `message` is English for the agent; `reason` (only on a read error) is the same cause as a code the screen shows in the host language.
type OntologyProblem = { level: 'error' | 'warn'; code: string; source: string; line: number | null; message: string; reason?: { code: string } };

// null when there is no definition file at all. `problems` holds only what went wrong reading the files (and a cut result):
// the checks between the files and the maps are the CLI's `lint`. The key is `source`, not `file`: a name ending in `file` is
// the kind CrewX refuses in a state or an allow list, and nothing says it is allowed inside a result.
function ontologyOf(root: string) {
  const files = readDefinitionFiles(root);
  if (!files.present) return null;
  const relations = files.relations.text === null ? { kinds: [], attributes: [] } : parseRelations(files.relations.text);
  const targets = files.targets.text === null ? { targets: [] } : parseTargets(files.targets.text);
  const problems: OntologyProblem[] = [];
  for (const [item, name] of [[files.relations, 'relations.md'], [files.targets, 'targets.md']] as const) {
    if (item.error) problems.push({ level: 'error', code: 'ONTOLOGY_READ_ERROR', source: `docs/relation-maps/ontology/${name}`, line: null, message: item.error, reason: item.reason ?? undefined });
  }
  return { kinds: relations.kinds, attributes: relations.attributes, targets: targets.targets, version: files.version as string, problems };
}

type LoadResult = {
  maps: MapSummary[]; mapId: string | null; text: string; version: string | null; entities: unknown[];
  ontology: ReturnType<typeof ontologyOf>; links: unknown[]; listVersion: string;
};

// Keep the result under the budget. The biggest of the two growing lists (relations, target definitions) is cut to the number
// that fits, then the other one if that was not enough, and `ontology.problems` says what was cut.
function fitBudget(result: LoadResult): LoadResult {
  const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');
  const size = () => bytes(result);
  if (size() <= RESULT_BUDGET) return result;
  const parts = [
    { label: 'relations', get: (): unknown[] => result.links, set: (items: unknown[]) => { result.links = items; } },
    { label: 'target definitions', get: (): unknown[] => result.ontology?.targets ?? [], set: (items: unknown[]) => { if (result.ontology) result.ontology.targets = items as never; } },
  ];
  while (size() > RESULT_BUDGET) {
    const part = parts.filter((item) => item.get().length > 0).sort((a, b) => bytes(b.get()) - bytes(a.get()))[0];
    if (!part) break;
    const all = part.get();
    // The note goes in first, as long as it will ever be, so that it is part of what has to fit.
    const note: OntologyProblem = { level: 'warn', code: 'RESULT_CUT', source: 'load', line: null, message: `There are too many ${part.label}: sending ${all.length} of ${all.length}.` };
    result.ontology?.problems.push(note);
    let fits = 0;
    for (let low = 0, high = all.length - 1; low <= high;) {
      const middle = Math.floor((low + high) / 2);
      part.set(all.slice(0, middle));
      if (size() <= RESULT_BUDGET) { fits = middle; low = middle + 1; } else high = middle - 1;
    }
    part.set(all.slice(0, fits));
    note.message = `There are too many ${part.label}: sending ${fits} of ${all.length}.`;
  }
  return result;
}

function loadResult(root: string, requestedMapId?: string): LoadResult {
  const allMaps = listMaps(root, Number.POSITIVE_INFINITY);
  const maps = allMaps.slice(0, 200);
  if (requestedMapId !== undefined && !isValidMapId(requestedMapId)) rejected('MAP_ID_INVALID');
  const selected = requestedMapId === undefined
    ? maps[0]
    : allMaps.find((map) => map.mapId === requestedMapId);
  if (requestedMapId !== undefined && !selected) {
    safeMapFile(root, requestedMapId);
    rejected('MAP_NOT_FOUND');
  }
  const ontology = ontologyOf(root);
  const kindNames = (ontology?.kinds ?? []).map((kind: { name: string }) => kind.name);
  return fitBudget({
    maps: maps.map((map) => map.summary),
    mapId: selected?.mapId ?? null,
    text: selected?.text ?? '',
    version: selected?.version ?? null,
    entities: allEntities(allMaps, targetIndex(ontology?.targets ?? [])),
    ontology,
    links: allMaps.filter((map) => !map.parsed.readError).flatMap((map) => linksFromEdges(map.mapId, map.parsed.edges, kindNames)),
    listVersion: mapListVersion(root),
  });
}

// The version `load` would give for this map, or null when the map is not there (a map that was removed is a change, not an error).
function mapVersionOf(root: string, mapId: string | undefined): string | null {
  if (mapId === undefined) return null;
  const found = mapDirectory(root);
  if (!found || !existsSync(join(found.directory, `${mapId}.md`))) return null;
  return versionOf(readFileSync(safeMapFile(root, mapId).file, 'utf8'));
}

function validateTitle(value: unknown): string {
  if (typeof value !== 'string') rejected('TITLE_INVALID');
  const title = value.trim();
  if ([...title].length < 1 || [...title].length > 80 || /[\r\n]/.test(title)) rejected('TITLE_INVALID');
  return title;
}

function newDocument(title: string): string {
  return `---\ncrewx_app: relation-map\n---\n\n# ${title}\n\n\`\`\`mermaid\nflowchart LR\n\`\`\`\n`;
}

function safeCreateTarget(root: string, mapId: string): { directory: string; file: string } {
  const found = mapDirectory(root, true);
  if (!found) rejected('MAP_ID_INVALID');
  return { directory: found.directory, file: join(found.directory, `${mapId}.md`) };
}

function decodeChunks(chunks: unknown): string {
  if (!Array.isArray(chunks) || chunks.length > MAX_CHUNKS || chunks.some((chunk) => typeof chunk !== 'string' || chunk.length > CHUNK_LENGTH || !/^[A-Za-z0-9_-]*$/.test(chunk))) {
    rejected('CHUNKS_INVALID');
  }
  const encoded = (chunks as string[]).join('');
  const bytes = Buffer.from(encoded, 'base64url');
  if (bytes.byteLength > MAX_TEXT_BYTES) rejected('MAP_TOO_LARGE');
  const text = bytes.toString('utf8');
  if (Buffer.from(text, 'utf8').toString('base64url') !== encoded) rejected('CHUNKS_INVALID');
  return text;
}

function atomicWrite(directory: string, file: string, text: string): void {
  const temporary = join(directory, `.relation-map-${randomBytes(12).toString('hex')}.tmp`);
  let descriptor: number | undefined;
  try {
    descriptor = openSync(temporary, 'wx', 0o600);
    writeFileSync(descriptor, text, 'utf8');
    closeSync(descriptor);
    descriptor = undefined;
    renameSync(temporary, file);
  } catch (error) {
    if (descriptor !== undefined) closeSync(descriptor);
    try { unlinkSync(temporary); } catch { /* The write did not leave a temporary file. */ }
    throw error;
  }
}

export default class RelationMap extends CrewXApp {
  static definition = {
    manifestVersion: 2,
    pluginId: 'relation-map',
    definitionId: 'relation-map',
    version: 1,
    name: 'Relation Map',
    description: 'Draw people, organizations, projects and decisions as cards and links, saved as Markdown with a Mermaid diagram.',
    entry: 'ui/index.html',
    surfaces: ['inline', 'panel'],
    size: { height: 720 },
    stateProjection: { allow: [] },
  } as const;

  @Tool({
    name: 'load',
    description: 'Read relation maps in the workspace.',
    capability: 'relation-map.read',
    mutation: false,
    confirmation: 'none',
    inputSchema: {
      type: 'object',
      properties: { mapId: { type: 'string', maxLength: 80 } },
      required: [],
      additionalProperties: false,
    },
    resultProjection: { allow: LOAD_KEYS },
  })
  load({ mapId }: { mapId?: string } = {}) {
    if (mapId !== undefined && typeof mapId !== 'string') rejected('MAP_ID_INVALID');
    return loadResult(this.workspaceRoot, mapId);
  }

  // The screen asks this when it gets the focus: three versions and nothing else, so it can tell whether to load again.
  // It writes nothing and returns no text.
  @Tool({
    name: 'peek',
    description: 'Read only the versions of one map, of the definition files and of the map list.',
    capability: 'relation-map.read',
    mutation: false,
    confirmation: 'none',
    inputSchema: {
      type: 'object',
      properties: { mapId: { type: 'string', maxLength: 80 } },
      required: [],
      additionalProperties: false,
    },
    resultProjection: { allow: ['mapVersion', 'ontologyVersion', 'listVersion'] },
  })
  peek({ mapId }: { mapId?: string } = {}) {
    if (mapId !== undefined && (typeof mapId !== 'string' || !isValidMapId(mapId))) rejected('MAP_ID_INVALID');
    const definitions = readDefinitionFiles(this.workspaceRoot);
    return {
      mapVersion: mapVersionOf(this.workspaceRoot, mapId),
      ontologyVersion: definitions.present ? definitions.version : null,
      listVersion: mapListVersion(this.workspaceRoot),
    };
  }

  @Tool({
    name: 'create',
    description: 'Create an empty relation map from its title.',
    capability: 'relation-map.write',
    mutation: true,
    confirmation: 'none',
    inputSchema: {
      type: 'object',
      properties: { title: { type: 'string', minLength: 1, maxLength: 80 } },
      required: ['title'],
      additionalProperties: false,
    },
    resultProjection: { allow: LOAD_KEYS },
  })
  create({ title: rawTitle }: { title: string }) {
    const title = validateTitle(rawTitle);
    const base = mapIdFromTitle(title);
    let mapId = base;
    let suffix = 2;
    let target = safeCreateTarget(this.workspaceRoot, mapId);
    while (existsSync(target.file)) {
      mapId = `${base}-${suffix++}`;
      target = safeCreateTarget(this.workspaceRoot, mapId);
    }
    writeFileSync(target.file, newDocument(title), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    return loadResult(this.workspaceRoot, mapId);
  }

  @Tool({
    name: 'save',
    description: 'Replace a relation map using the version most recently loaded.',
    capability: 'relation-map.write',
    mutation: true,
    confirmation: 'none',
    inputSchema: {
      type: 'object',
      properties: {
        mapId: { type: 'string', maxLength: 80 },
        chunks: { type: 'array', maxItems: MAX_CHUNKS, items: { type: 'string', maxLength: CHUNK_LENGTH } },
        expectedVersion: { type: 'string', maxLength: 64 },
      },
      required: ['mapId', 'chunks', 'expectedVersion'],
      additionalProperties: false,
    },
    resultProjection: { allow: ['version'] },
  })
  save({ mapId, chunks, expectedVersion }: { mapId: string; chunks: string[]; expectedVersion: string }) {
    if (typeof mapId !== 'string' || !isValidMapId(mapId)) rejected('MAP_ID_INVALID');
    if (typeof expectedVersion !== 'string' || !/^[a-f0-9]{16}$/i.test(expectedVersion)) rejected('CHUNKS_INVALID');
    const incoming = decodeChunks(chunks);
    const target = safeMapFile(this.workspaceRoot, mapId);
    const current = readFileSync(target.file, 'utf8');
    if (versionOf(current) !== expectedVersion) rejected('DOCUMENT_CHANGED');
    if (parseMapDocument(incoming).readError) rejected('MAP_INVALID');
    atomicWrite(target.directory, target.file, incoming);
    return { version: versionOf(incoming) };
  }
}
