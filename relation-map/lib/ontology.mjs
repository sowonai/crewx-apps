// Relation kinds and target definitions: reading the two definition files, resolving a relation name to a kind,
// and checking the maps against the definitions. Pure functions, shared by the backend, the CLI and the screen.
// No `node:` imports: this file is bundled into the screen too.
import { decodeEntity, isValidId, isValidKind, parseMapDocument } from './map-format.mjs';
import { formatValidationReason } from '../ui/copy.js';

export const MAP_DIRECTORY = 'docs/relation-maps';
export const RELATIONS_FILE = `${MAP_DIRECTORY}/ontology/relations.md`;
export const TARGETS_FILE = `${MAP_DIRECTORY}/ontology/targets.md`;
export const LABEL_SEPARATOR = ' · ';
export const MAX_KIND_NAME = 20;
export const MAX_LABEL = 40; // the whole saved relation name, `종류 · 설명` included (map-format.mjs)
export const MAX_TARGET_NAME = 80;

// Parser vocabulary: the Korean words the two definition files are written in (the `#` headings and the `- key:` lines). They are
// matched against the user's own documents, so they stay as they are; they are not display text. Every message below is English and
// quotes them through this table.
const WORDS = Object.freeze({
  kindsHeading: '관계 종류', attributesHeading: '대상 속성', targetsHeading: '대상 정의',
  nameKey: '이름', kindKey: '종류', directionKey: '방향', meaningKey: '뜻', valuesKey: '값', noteKey: '메모',
});
const REQUIRED_KEYS = [WORDS.nameKey, WORDS.kindKey];
// The target columns whose value may hold a document path or an https address (ui/logic.mjs makes those pressable). They are
// column keys of the user's own target table, so they sit with the other parser vocabulary and are not display text.
export const LINKABLE_KEYS = Object.freeze(['근거', '파일']);

// ---------------------------------------------------------------------------------------------------------------------
// Reading the two definition files

function* markdownLines(text) {
  const lines = String(text ?? '').replace(/^﻿/, '').split(/\r?\n/);
  let from = 0;
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
    if (end > 0) from = end + 1;
  }
  let inFence = false;
  for (let index = from; index < lines.length; index++) {
    const raw = lines[index];
    if (/^\s*```/.test(raw)) { inFence = !inFence; continue; }
    if (inFence) continue;
    yield { text: raw, line: index + 1 };
  }
}

const H1 = /^#\s+(\S.*?)\s*$/;
const H2 = /^##\s+(\S.*?)\s*$/;
const BULLET = /^-\s+([^:]+?)\s*:\s*(.*?)\s*$/;
const problem = (code, line, message, id = null) => ({ level: 'error', code, line, id, message });

// `# 관계 종류` → `## <이름>` + `- 방향:` `- 뜻:`. `# 대상 속성` → `## <칸 이름>` + `- 값: A | B` `- 뜻:`.
export function parseRelations(text) {
  const kinds = [];
  const attributes = [];
  const problems = [];
  let section = null;
  let current = null;
  for (const { text: raw, line } of markdownLines(text)) {
    const h1 = raw.match(H1);
    if (h1) {
      section = h1[1] === WORDS.kindsHeading ? 'kinds' : h1[1] === WORDS.attributesHeading ? 'attributes' : 'other';
      current = null;
      continue;
    }
    const h2 = raw.match(H2);
    if (h2) {
      current = null;
      const name = h2[1];
      if (section === 'kinds') {
        if ([...name].length > MAX_KIND_NAME || name.includes(LABEL_SEPARATOR) || name.includes('|') || name.includes(':')) {
          problems.push(problem('KIND_NAME_INVALID', line, `A relation kind name must be 1–${MAX_KIND_NAME} characters on one line and cannot contain ' · ', '|' or ':': '${name}'`));
        } else if (kinds.some((kind) => kind.name === name)) {
          problems.push(problem('KIND_DUPLICATE', line, `The relation kind '${name}' appears twice.`));
        } else {
          current = { type: 'kind', item: { name, direction: '', meaning: '', line } };
          kinds.push(current.item);
        }
      } else if (section === 'attributes') {
        if ([...name].length > MAX_KIND_NAME || name.includes(':')) {
          problems.push(problem('ATTRIBUTE_NAME_INVALID', line, `A target attribute column name must be 1–${MAX_KIND_NAME} characters on one line and cannot contain ':': '${name}'`));
        } else if (attributes.some((attribute) => attribute.key === name)) {
          problems.push(problem('ATTRIBUTE_DUPLICATE', line, `The target attribute column '${name}' appears twice.`));
        } else {
          current = { type: 'attribute', item: { key: name, values: null, meaning: '', line } };
          attributes.push(current.item);
        }
      }
      continue;
    }
    const bullet = current ? raw.match(BULLET) : null;
    if (!bullet) continue;
    const [, key, value] = bullet;
    if (current.type === 'kind') {
      if (key === WORDS.directionKey && current.item.direction === '') current.item.direction = value;
      if (key === WORDS.meaningKey && current.item.meaning === '') current.item.meaning = value;
    } else {
      if (key === WORDS.valuesKey && current.item.values === null) {
        const values = value.split('|').map((part) => part.trim()).filter(Boolean);
        current.item.values = values.length ? values : null;
      }
      if (key === WORDS.meaningKey && current.item.meaning === '') current.item.meaning = value;
    }
  }
  return { kinds, attributes, problems };
}

// `# 대상 정의` → `## <ID>` + `- 칸: 값`. `이름`·`종류`는 target.name·target.kind로, 나머지는 attrs에 파일 순서대로.
export function parseTargets(text) {
  const targets = [];
  const problems = [];
  const byId = new Map();
  let section = null;
  let current = null;
  const finish = () => {
    if (!current) return;
    const { target, seen } = current;
    for (const key of REQUIRED_KEYS) {
      if (!seen.has(key) || (key === WORDS.nameKey ? target.name : target.kind) === '') {
        problems.push(problem('TARGET_REQUIRED_MISSING', target.line, `Target '${target.id}' is missing the required field '${key}'.`, target.id));
      }
    }
    if ([...target.name].length > MAX_TARGET_NAME) problems.push(problem('TARGET_NAME_INVALID', target.line, `The name of target '${target.id}' must be at most ${MAX_TARGET_NAME} characters.`, target.id));
    if (target.kind !== '' && !isValidKind(target.kind)) problems.push(problem('TARGET_KIND_INVALID', target.line, `The kind '${target.kind}' of target '${target.id}' must start with a letter and use only letters, digits, '_' and '-' (40 characters at most).`, target.id));
    current = null;
  };
  for (const { text: raw, line } of markdownLines(text)) {
    const h1 = raw.match(H1);
    if (h1) {
      finish();
      section = h1[1] === WORDS.targetsHeading ? 'targets' : 'other';
      continue;
    }
    const h2 = raw.match(H2);
    if (h2) {
      finish();
      if (section === 'other') continue;
      const id = h2[1];
      if (!isValidId(id)) {
        problems.push(problem('TARGET_ID_INVALID', line, `The target ID '${id}' must start with a letter and use only letters, digits and '_' (40 characters at most), and it cannot be a Mermaid reserved word.`));
      } else if (byId.has(id)) {
        problems.push(problem('TARGET_DUPLICATE', line, `Target '${id}' is already defined on line ${byId.get(id)}.`, id));
      } else {
        byId.set(id, line);
        const target = { id, name: '', kind: '', attrs: [], line };
        targets.push(target);
        current = { target, seen: new Set() };
      }
      continue;
    }
    const bullet = current ? raw.match(BULLET) : null;
    if (!bullet) continue;
    const [, key, value] = bullet;
    if (current.seen.has(key)) {
      problems.push(problem('ATTRIBUTE_REPEATED', line, `Target '${current.target.id}' has the field '${key}' twice.`, current.target.id));
      continue;
    }
    current.seen.add(key);
    if (key === WORDS.nameKey) current.target.name = value;
    else if (key === WORDS.kindKey) current.target.kind = value;
    else current.target.attrs.push({ key, value, line });
  }
  finish();
  return { targets, problems };
}

export function attributeValueAllowed(value, allowed) {
  const text = String(value ?? '').trim();
  return allowed.some((item) => text === item || text.startsWith(`${item}(`));
}

// ---------------------------------------------------------------------------------------------------------------------
// Relation names: `<종류>` or `<종류> · <설명>`. The separator is the FIRST ' · ' (spaces on both sides).

export function splitRelationLabel(label, kindNames) {
  const text = String(label ?? '');
  const names = kindNames instanceof Set ? kindNames : new Set(kindNames ?? []);
  const at = text.indexOf(LABEL_SEPARATOR);
  const head = at < 0 ? text : text.slice(0, at);
  if (head !== '' && names.has(head)) return { kind: head, text: at < 0 ? '' : text.slice(at + LABEL_SEPARATOR.length) };
  return { kind: null, text };
}

export function joinRelationLabel(kind, text) {
  const body = String(text ?? '');
  if (!kind) return body;
  return body === '' ? kind : `${kind}${LABEL_SEPARATOR}${body}`;
}

// How many characters the description may have once a kind is chosen: the kind and the separator share the 40.
export function descriptionLimit(kind) {
  return kind ? Math.max(0, MAX_LABEL - [...kind].length - [...LABEL_SEPARATOR].length) : MAX_LABEL;
}

export function linksFromEdges(mapId, edges, kindNames) {
  const names = kindNames instanceof Set ? kindNames : new Set(kindNames ?? []);
  return (edges ?? []).map((edge) => {
    const { kind, text } = splitRelationLabel(edge.label, names);
    return { mapId, from: edge.from, to: edge.to, kind, text, label: edge.label };
  });
}

// Every relation of every readable map. `maps` is `[{ mapId, text }]`; a map that cannot be read contributes nothing.
export function linksOf(maps, kindNames) {
  const names = kindNames instanceof Set ? kindNames : new Set(kindNames ?? []);
  const result = [];
  for (const { mapId, text } of maps ?? []) {
    const parsed = parseMapDocument(text);
    if (parsed.readError) continue;
    result.push(...linksFromEdges(mapId, parsed.edges, names));
  }
  return result;
}

// The relations that touch one target, seen from that target: `dir` is 'out' when the target is the start.
export function linksOfTarget(links, id) {
  const items = [];
  for (const link of links ?? []) {
    if (link.from === id) items.push({ ...link, dir: 'out', otherId: link.to });
    if (link.to === id && link.from !== id) items.push({ ...link, dir: 'in', otherId: link.from });
  }
  return items;
}

// Group by kind in the order of the kinds file; relations with no kind come last. Empty groups are left out.
export function groupByKind(items, kindNames) {
  const order = [...(kindNames ?? [])];
  const groups = new Map();
  for (const item of items) {
    const key = item.kind ?? null;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  const known = order.filter((name) => groups.has(name));
  const strays = [...groups.keys()].filter((key) => key !== null && !order.includes(key));
  return [...known, ...strays, ...(groups.has(null) ? [null] : [])].map((kind) => ({ kind, items: groups.get(kind) }));
}

// ---------------------------------------------------------------------------------------------------------------------
// Showing a target: the definition wins over the map's own copy of the name and kind.

export function targetIndex(targets) {
  return new Map((targets ?? []).map((target) => [target.id, target]));
}

export function effectiveNode(node, target) {
  return {
    name: target && target.name !== '' ? target.name : node.name,
    kind: target && isValidKind(target.kind) ? target.kind : node.kind,
  };
}

// The card subtitle: the map's own note when there is one, otherwise the definition's `메모`.
export function cardSubtitle(node, target) {
  if (node.note) return node.note;
  return target?.attrs.find((attribute) => attribute.key === WORDS.noteKey)?.value ?? '';
}

// ---------------------------------------------------------------------------------------------------------------------
// Where a relation or a target sits in a map file. The parser's model carries no line numbers and its output stays as it is,
// so this reads the same block once more and finds the first line of each relation and of each target.

const EDGE_WITH_WORDS = /^(.+?)\s+--\s+(.+?)\s+-->\s+(.+?)$/;
const EDGE_PLAIN = /^(.+?)\s*-->\s*(?:\|([^|]*)\|\s*)?(.+?)$/;
const ENDPOINT = /^\s*([A-Za-z][A-Za-z0-9_]*)\s*(.*)$/;

export function locateMapLines(text) {
  const edgeLines = new Map();
  const nodeLines = new Map();
  const detailLines = new Map();
  const lines = String(text ?? '').split(/\r?\n/);
  let open = -1;
  for (let index = 0; index < lines.length; index++) {
    if (/^\s*```mermaid\s*$/.test(lines[index]) && /^(flowchart|graph)\b/.test(lines[index + 1]?.trim() ?? '')) { open = index; break; }
  }
  if (open < 0) return { edgeLines, nodeLines, detailLines };
  const note = (id, line, declared) => {
    const known = nodeLines.get(id);
    if (!known) nodeLines.set(id, { line, declared });
    else if (declared) known.declared = true;
  };
  for (let index = open + 2; index < lines.length; index++) {
    const line = lines[index].trim();
    if (/^```\s*$/.test(lines[index])) break;
    const detail = line.match(/^%%\s*detail-map\s+([^\s]+)\s+/);
    if (detail && !detailLines.has(detail[1])) detailLines.set(detail[1], index + 1);
    if (line === '' || line.startsWith('%%') || /^(classDef|class)\s/.test(line)) continue;
    const lineNo = index + 1;
    let from;
    let label;
    let to;
    let match = line.match(EDGE_WITH_WORDS);
    if (match) { [, from, label, to] = match; label = decodeEntity(label.trim()); }
    else if ((match = line.match(EDGE_PLAIN))) { [, from, label, to] = match; label = decodeEntity(label ?? ''); }
    if (from !== undefined) {
      const start = from.match(ENDPOINT);
      const end = to.match(ENDPOINT);
      if (!start || !end) continue;
      note(start[1], lineNo, start[2].replace(/^:::.*$/, '') !== '');
      note(end[1], lineNo, end[2].replace(/^:::.*$/, '') !== '');
      const key = `${start[1]}\u0000${end[1]}\u0000${label}`;
      if (!edgeLines.has(key)) edgeLines.set(key, lineNo);
      continue;
    }
    const declaration = line.match(ENDPOINT);
    if (declaration) note(declaration[1], lineNo, declaration[2].replace(/^:::.*$/, '') !== '');
  }
  return { edgeLines, nodeLines, detailLines };
}

// ---------------------------------------------------------------------------------------------------------------------
// Lint: the definition files against each other and the maps against the definitions.
// `relationsText` / `targetsText` are null when that file does not exist; `*ReadError` is a reason when it exists but could not be read.
// A file that does not exist raises none of the codes that depend on it.

export function lintWorkspace({ relationsText = null, targetsText = null, relationsReadError = null, targetsReadError = null, maps = [] } = {}) {
  const found = [];
  const fileOrder = new Map([[RELATIONS_FILE, 0], [TARGETS_FILE, 1]]);
  const add = (level, code, file, { mapId = null, line = null, id = null, message }) => found.push({ level, code, mapId, file, line, id, message });
  const addParsed = (file, parsedProblems) => {
    for (const item of parsedProblems) add(item.level, item.code, file, item);
  };

  let relations = null;
  if (relationsReadError) add('error', 'ONTOLOGY_READ_ERROR', RELATIONS_FILE, { message: `Could not read the relation kinds file: ${relationsReadError}` });
  else if (relationsText !== null) {
    relations = parseRelations(relationsText);
    addParsed(RELATIONS_FILE, relations.problems);
  }
  let targets = null;
  if (targetsReadError) add('error', 'ONTOLOGY_READ_ERROR', TARGETS_FILE, { message: `Could not read the target definitions file: ${targetsReadError}` });
  else if (targetsText !== null) {
    targets = parseTargets(targetsText);
    addParsed(TARGETS_FILE, targets.problems);
  }

  const kindNames = new Set((relations?.kinds ?? []).map((kind) => kind.name));
  const attributesByKey = new Map((relations?.attributes ?? []).map((attribute) => [attribute.key, attribute]));
  const definitions = targets ? targetIndex(targets.targets) : null;
  const used = new Set();
  let unreadableMap = false;
  // Match load: exact disk map IDs, no case folding or Unicode normalization.
  const mapIds = new Set(maps.map((map) => map.mapId));

  for (const { mapId, text } of maps) {
    const file = `${MAP_DIRECTORY}/${mapId}.md`;
    fileOrder.set(file, fileOrder.size);
    const parsed = parseMapDocument(text);
    if (parsed.readError) {
      unreadableMap = true;
      // The parser gives a structured reason ({ code, ...values }); the lint message is English like the other codes.
      add('error', 'MAP_READ_ERROR', file, { mapId, line: parsed.readError.line, message: formatValidationReason('en', parsed.readError.reason) });
      continue;
    }
    const where = locateMapLines(text);
    for (const [id, detailMapId] of Object.entries(parsed.details)) {
      if (!mapIds.has(detailMapId)) add('warn', 'DETAIL_MAP_MISSING', file, {
        mapId, line: where.detailLines.get(id) ?? null, id,
        message: `The detail map file '${detailMapId}.md' of target '${id}' does not exist. Check the actual file name in the same folder.`,
      });
    }
    if (relations) {
      for (const edge of parsed.edges) {
        if (splitRelationLabel(edge.label, kindNames).kind !== null) continue;
        const line = where.edgeLines.get(`${edge.from}\u0000${edge.to}\u0000${edge.label}`) ?? null;
        add('warn', 'RELATION_UNTYPED', file, { mapId, line, id: edge.from, message: `The relation name does not start with a relation kind: ${edge.from} → ${edge.to} · ${edge.label === '' ? '(no name)' : edge.label}` });
      }
    }
    if (definitions) {
      for (const node of parsed.nodes) {
        const place = where.nodeLines.get(node.id);
        const line = place?.line ?? null;
        const definition = definitions.get(node.id);
        if (!definition) {
          add('warn', 'TARGET_UNDEFINED', file, { mapId, line, id: node.id, message: `Target '${node.id}' (${node.name}) is not in the definition file.` });
          continue;
        }
        used.add(node.id);
        if (place?.declared && definition.name !== '' && node.name !== definition.name) {
          add('warn', 'NAME_MISMATCH', file, { mapId, line, id: node.id, message: `The name of '${node.id}' differs from the definition: map '${node.name}' · definition '${definition.name}'. The screen uses the definition.` });
        }
        if (node.kind !== 'other' && definition.kind !== '' && node.kind !== definition.kind) {
          add('warn', 'KIND_MISMATCH', file, { mapId, line, id: node.id, message: `The kind of '${node.id}' differs from the definition: map '${node.kind}' · definition '${definition.kind}'. The screen uses the definition.` });
        }
      }
    }
  }

  if (targets && relations) {
    for (const target of targets.targets) {
      for (const attribute of target.attrs) {
        const defined = attributesByKey.get(attribute.key);
        if (!defined) {
          add('warn', 'ATTRIBUTE_UNKNOWN', TARGETS_FILE, { line: attribute.line, id: target.id, message: `The column '${attribute.key}' of '${target.id}' is not listed under "${WORDS.attributesHeading}" in the relation kinds file. The value is shown as it is.` });
        } else if (defined.values && !attributeValueAllowed(attribute.value, defined.values)) {
          add('warn', 'ATTRIBUTE_VALUE_INVALID', TARGETS_FILE, { line: attribute.line, id: target.id, message: `The '${attribute.key}' value '${attribute.value}' of '${target.id}' is not one of the allowed values (${defined.values.join(' | ')}). A note in parentheses may follow an allowed value.` });
        }
      }
    }
  }
  if (targets && !unreadableMap) {
    for (const target of targets.targets) {
      if (!used.has(target.id)) add('info', 'TARGET_UNUSED', TARGETS_FILE, { line: target.line, id: target.id, message: `Target '${target.id}' is only in the definition file and in no relation map.` });
    }
  }

  const levelOrder = { error: 0, warn: 1, info: 2 };
  return found
    .map((item, index) => ({ item, index }))
    .sort((a, b) => (fileOrder.get(a.item.file) ?? 99) - (fileOrder.get(b.item.file) ?? 99)
      || (a.item.line ?? 0) - (b.item.line ?? 0)
      || levelOrder[a.item.level] - levelOrder[b.item.level]
      || a.index - b.index)
    .map(({ item }) => item);
}

export function countByLevel(problems) {
  const counts = { error: 0, warn: 0, info: 0 };
  for (const item of problems) counts[item.level] += 1;
  return counts;
}
