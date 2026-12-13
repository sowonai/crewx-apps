import { CARD_HEIGHT, CARD_WIDTH_WIDE } from './relation-geometry.mjs';

const BUILTIN_KINDS = new Set(['person', 'org', 'project', 'decision']);
const BUILTIN_CLASS_DEFS = {
  person: 'classDef person fill:#eef2ff,stroke:#6366f1,color:#1e1b4b',
  org: 'classDef org fill:#ecfdf5,stroke:#10b981,color:#064e3b',
  project: 'classDef project fill:#fff7ed,stroke:#f97316,color:#7c2d12',
  decision: 'classDef decision fill:#f5f3ff,stroke:#8b5cf6,color:#3b0764',
};
const RESERVED_IDS = new Set([
  'end', 'subgraph', 'graph', 'flowchart', 'style', 'class', 'classDef', 'click', 'linkStyle', 'direction', 'default',
]);
const ID_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const SPECIAL_ENTITY = new Set(['#', '"', '|', '[', ']', '`', '&', '<', '>']);
const MAX_POSITION = 100_000;
const CARD_LAYOUT = { width: CARD_WIDTH_WIDE, height: CARD_HEIGHT, gap: 40 };

export const VALIDATION_CODES = Object.freeze({
  unclosedBlock: 'unclosedBlock',
  invalidDirection: 'invalidDirection',
  invalidNodeId: 'invalidNodeId',
  reservedNodeId: 'reservedNodeId',
  invalidNodeKind: 'invalidNodeKind',
  conflictingNodeName: 'conflictingNodeName',
  nameTooLong: 'nameTooLong',
  nameNotSingleLine: 'nameNotSingleLine',
  relationNameTooLong: 'relationNameTooLong',
  invalidNote: 'invalidNote',
  invalidPositionId: 'invalidPositionId',
  positionOutOfRange: 'positionOutOfRange',
  duplicatePosition: 'duplicatePosition',
  invalidDetailTargetId: 'invalidDetailTargetId',
  invalidDetailMapFile: 'invalidDetailMapFile',
  duplicateDetailMap: 'duplicateDetailMap',
  orphanDetailMap: 'orphanDetailMap',
  unsupportedStatement: 'unsupportedStatement',
  unsupportedRelation: 'unsupportedRelation',
  invalidNodeName: 'invalidNodeName',
  unsupportedArrow: 'unsupportedArrow',
  unreadableLine: 'unreadableLine',
  invalidReferencedNodeName: 'invalidReferencedNodeName',
});

export function clampPosition(point = {}) {
  const clamp = (value) => Math.max(-MAX_POSITION, Math.min(MAX_POSITION, Math.round(Number.isFinite(Number(value)) ? Number(value) : 0)));
  return { x: clamp(point.x), y: clamp(point.y) };
}

function linesOf(text) {
  const lines = [];
  let start = 0;
  while (start < text.length) {
    const newlineAt = text.indexOf('\n', start);
    if (newlineAt < 0) {
      lines.push({ text: text.slice(start), start, end: text.length, ending: '' });
      break;
    }
    const isCrLf = newlineAt > start && text[newlineAt - 1] === '\r';
    const contentEnd = isCrLf ? newlineAt - 1 : newlineAt;
    lines.push({ text: text.slice(start, contentEnd), start, end: newlineAt + 1, ending: isCrLf ? '\r\n' : '\n' });
    start = newlineAt + 1;
  }
  if (text.length === 0) return [];
  return lines;
}

/**
 * @param {number} line
 * @param {(typeof VALIDATION_CODES)[keyof typeof VALIDATION_CODES]} code
 * @param {Record<string, string | number>} params
 */
function fail(line, code, params = {}) {
  return { line, reason: { code, ...params } };
}

function isReservedId(id) {
  return RESERVED_IDS.has(id.toLowerCase());
}

function validKind(kind) {
  return typeof kind === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(kind);
}

function decodeLabel(raw) {
  return String(raw).replace(/#(\d+);|#(quot|amp|lt|gt);/gi, (whole, number, named) => {
    if (number !== undefined) {
      const code = Number(number);
      if (!Number.isInteger(code) || code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return whole;
      return String.fromCodePoint(code);
    }
    return ({ quot: '"', amp: '&', lt: '<', gt: '>' })[named.toLowerCase()];
  });
}

export function encodeEntity(value) {
  return [...String(value)].map((char) => SPECIAL_ENTITY.has(char) ? `#${char.codePointAt(0)};` : char).join('');
}

export function decodeEntity(value) {
  return decodeLabel(value);
}

function unwrapNodeShape(raw) {
  const shapes = [
    ['[[', ']]'], ['((', '))'], ['([', '])'], ['[', ']'], ['(', ')'], ['{', '}'],
  ];
  for (const [left, right] of shapes) {
    if (!raw.startsWith(left) || !raw.endsWith(right)) continue;
    const content = raw.slice(left.length, raw.length - right.length);
    if (content.startsWith('"') && content.endsWith('"') && content.length >= 2) return decodeLabel(content.slice(1, -1));
    return decodeLabel(content);
  }
  return null;
}

function parseEndpoint(raw) {
  let token = raw.trim();
  let kind;
  const classMatch = token.match(/^(.*?)\s*:::([A-Za-z][A-Za-z0-9_-]{0,39})$/);
  if (classMatch) {
    token = classMatch[1].trim();
    kind = classMatch[2];
  }
  const idMatch = token.match(/^([A-Za-z][A-Za-z0-9_]{0,39})(.*)$/);
  if (!idMatch) return null;
  const id = idMatch[1];
  const suffix = idMatch[2].trim();
  if (suffix === '') return { id, kind };
  const name = unwrapNodeShape(suffix);
  if (name === null) return null;
  return { id, name, kind };
}

function rangeForTitle(lines) {
  let inFence = false;
  for (const line of lines) {
    const trimmed = line.text.trim();
    if (/^```/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence && line.text.startsWith('# ')) {
      return { start: line.start, end: line.start + line.text.length, title: line.text.slice(2) };
    }
  }
  return null;
}

function findDiagram(lines) {
  for (let openIndex = 0; openIndex < lines.length; openIndex++) {
    if (!/^\s*```mermaid\s*$/.test(lines[openIndex].text)) continue;
    let closeIndex = openIndex + 1;
    while (closeIndex < lines.length && !/^\s*```\s*$/.test(lines[closeIndex].text)) closeIndex++;
    const first = lines[openIndex + 1]?.text.trim() ?? '';
    const header = first.match(/^(flowchart|graph)\s+(LR|RL|TB|TD|BT)\s*$/);
    const looksLikeDiagram = /^(flowchart|graph)\b/.test(first);
    if (!header && !looksLikeDiagram) continue;
    if (closeIndex >= lines.length) {
      return { readError: fail(openIndex + 1, VALIDATION_CODES.unclosedBlock), openIndex, closeIndex: -1 };
    }
    if (!header) {
      return { readError: fail(openIndex + 2, VALIDATION_CODES.invalidDirection), openIndex, closeIndex };
    }
    return {
      openIndex,
      closeIndex,
      direction: header[2],
      start: lines[openIndex].start,
      end: lines[closeIndex].start + lines[closeIndex].text.length,
      newline: lines[openIndex].ending || lines[openIndex + 1]?.ending || '\n',
      contentLines: lines.slice(openIndex + 1, closeIndex),
    };
  }
  return null;
}

function parseDiagram(diagram, absoluteLineOffset) {
  const nodes = [];
  const nodeById = new Map();
  const edges = [];
  const edgeByKey = new Map();
  const positions = {};
  const details = {};
  const detailLines = new Map();
  const keptComments = [];
  const keptClassDefs = [];
  let readError = null;
  let lastItem = null;

  const ensureNode = (id, declaration, line) => {
    if (!ID_PATTERN.test(id)) return { error: fail(line, VALIDATION_CODES.invalidNodeId, { id }) };
    if (isReservedId(id)) return { error: fail(line, VALIDATION_CODES.reservedNodeId, { id }) };
    if (declaration?.kind && !validKind(declaration.kind)) return { error: fail(line, VALIDATION_CODES.invalidNodeKind) };
    let node = nodeById.get(id);
    if (!node) {
      node = { id, name: declaration?.name ?? id, kind: declaration?.kind ?? 'other', note: '', declared: false };
      nodeById.set(id, node);
      nodes.push(node);
    }
    if (declaration?.name !== undefined) {
      if (node.declared && node.name !== declaration.name) return { error: fail(line, VALIDATION_CODES.conflictingNodeName, { id }) };
      node.name = declaration.name;
      node.declared = true;
    }
    if (declaration?.kind) node.kind = declaration.kind;
    return { node };
  };

  const addEdge = (fromEndpoint, label, toEndpoint, line) => {
    const from = ensureNode(fromEndpoint.id, fromEndpoint, line);
    if (from.error) return from;
    const to = ensureNode(toEndpoint.id, toEndpoint, line);
    if (to.error) return to;
    if ([fromEndpoint.name, toEndpoint.name].some((name) => typeof name === 'string' && [...name].length > 80)) {
      return { error: fail(line, VALIDATION_CODES.nameTooLong, { max: 80 }) };
    }
    if ([fromEndpoint.name, toEndpoint.name].some((name) => typeof name === 'string' && /[\r\n]/.test(name))) {
      return { error: fail(line, VALIDATION_CODES.nameNotSingleLine) };
    }
    if ([...label].length > 40) return { error: fail(line, VALIDATION_CODES.relationNameTooLong, { max: 40 }) };
    const key = `${fromEndpoint.id}\u0000${toEndpoint.id}\u0000${label}`;
    let edge = edgeByKey.get(key);
    if (!edge) {
      edge = { from: fromEndpoint.id, to: toEndpoint.id, label, note: '' };
      edgeByKey.set(key, edge);
      edges.push(edge);
    }
    lastItem = { type: 'edge', value: edge };
    return { edge };
  };

  for (let index = 1; index < diagram.contentLines.length; index++) {
    const raw = diagram.contentLines[index].text;
    const lineNo = absoluteLineOffset + index;
    const line = raw.trim();
    if (line === '') { lastItem = null; continue; }

    if (line.startsWith('%%')) {
      // Only this exact keyword is reserved. One separator after the ID preserves leading filename spaces.
      // Do not trim controls out of the filename before validation.
      const detail = raw.trimStart().match(/^%%\s*detail-map(?=\s|$)([\s\S]*)$/);
      if (detail) {
        const parts = detail[1].replace(/[ \t]+$/, '').match(/^[ \t]+([^ \t]+)(?:[ \t]([\s\S]*))?$/);
        const id = parts?.[1] ?? '';
        const filename = parts?.[2] ?? '';
        if (!isValidId(id)) { readError = fail(lineNo, VALIDATION_CODES.invalidDetailTargetId, { id }); break; }
        if (!filename.endsWith('.md') || !isValidMapId(filename.slice(0, -3))) {
          readError = fail(lineNo, VALIDATION_CODES.invalidDetailMapFile, { filename }); break;
        }
        if (Object.hasOwn(details, id)) { readError = fail(lineNo, VALIDATION_CODES.duplicateDetailMap, { id }); break; }
        details[id] = filename.slice(0, -3);
        detailLines.set(id, lineNo);
        lastItem = null;
        continue;
      }
      const note = line.match(/^%%\s*note:(?: ?)(.*)$/);
      if (note) {
        if (lastItem?.type === 'node') lastItem.value.note = note[1];
        else if (lastItem?.type === 'edge') lastItem.value.note = note[1];
        else keptComments.push(line);
        if ([...note[1]].length > 280 || /[\r\n]/.test(note[1])) readError = fail(lineNo, VALIDATION_CODES.invalidNote, { max: 280 });
        lastItem = null;
        if (readError) break;
        continue;
      }
      const pos = line.match(/^%%\s*pos\s+([^\s]+)\s+(-?\d+)\s+(-?\d+)\s*$/);
      if (pos) {
        const id = pos[1];
        const x = Number(pos[2]);
        const y = Number(pos[3]);
        if (!ID_PATTERN.test(id) || isReservedId(id)) { readError = fail(lineNo, VALIDATION_CODES.invalidPositionId, { id }); break; }
        if (Math.abs(x) > 100000 || Math.abs(y) > 100000) { readError = fail(lineNo, VALIDATION_CODES.positionOutOfRange, { max: 100000 }); break; }
        if (Object.hasOwn(positions, id)) { readError = fail(lineNo, VALIDATION_CODES.duplicatePosition, { id }); break; }
        positions[id] = { x, y };
        lastItem = null;
        continue;
      }
      keptComments.push(line);
      lastItem = null;
      continue;
    }

    if (/^(subgraph|style|linkStyle|click|end)(?:\s|$)/i.test(line)) {
      readError = fail(lineNo, VALIDATION_CODES.unsupportedStatement, { statement: line.split(/\s/)[0] });
      break;
    }
    if (/[&]/.test(line) || /(?:---|==>|-\.->)/.test(line)) {
      readError = fail(lineNo, VALIDATION_CODES.unsupportedRelation);
      break;
    }

    const classDef = line.match(/^classDef\s+([A-Za-z][A-Za-z0-9_-]{0,39})\s+(.+)$/);
    if (classDef) {
      if (!Object.hasOwn(BUILTIN_CLASS_DEFS, classDef[1])) keptClassDefs.push(line);
      lastItem = null;
      continue;
    }

    const classLine = line.match(/^class\s+([A-Za-z][A-Za-z0-9_,\s]*)\s+([A-Za-z][A-Za-z0-9_-]{0,39})$/);
    if (classLine) {
      const ids = classLine[1].split(',').map((id) => id.trim()).filter(Boolean);
      for (const id of ids) {
        const result = ensureNode(id, { kind: classLine[2] }, lineNo);
        if (result.error) { readError = result.error; break; }
      }
      lastItem = null;
      if (readError) break;
      continue;
    }

    let relation;
    let match = line.match(/^(.+?)\s+--\s+(.+?)\s+-->\s+(.+?)$/);
    if (match) {
      const from = parseEndpoint(match[1]);
      const to = parseEndpoint(match[3]);
      if (from && to) relation = { from, label: decodeLabel(match[2].trim()), to };
    }
    if (!relation) {
      match = line.match(/^(.+?)\s*-->\s*(?:\|([^|]*)\|\s*)?(.+?)$/);
      if (match) {
        const from = parseEndpoint(match[1]);
        const to = parseEndpoint(match[3]);
        if (from && to) relation = { from, label: decodeLabel(match[2] ?? ''), to };
      }
    }
    if (relation) {
      const result = addEdge(relation.from, relation.label, relation.to, lineNo);
      if (result.error) { readError = result.error; break; }
      lastItem = { type: 'edge', value: result.edge };
      continue;
    }

    const declaration = parseEndpoint(line);
    if (declaration && declaration.name !== undefined) {
      if ([...declaration.name].length < 1 || [...declaration.name].length > 80 || /[\r\n]/.test(declaration.name)) {
        readError = fail(lineNo, VALIDATION_CODES.invalidNodeName, { min: 1, max: 80 });
        break;
      }
      const result = ensureNode(declaration.id, declaration, lineNo);
      if (result.error) { readError = result.error; break; }
      lastItem = { type: 'node', value: result.node };
      continue;
    }

    if (line.split(/\s+/).some((word) => word.includes('-->')) || /-->|---|==>|-\.->/.test(line)) {
      readError = fail(lineNo, VALIDATION_CODES.unsupportedArrow);
      break;
    }
    readError = fail(lineNo, VALIDATION_CODES.unreadableLine, { text: line });
    break;
  }

  if (!readError) {
    for (const [id, line] of detailLines) {
      if (!nodeById.has(id)) { readError = fail(line, VALIDATION_CODES.orphanDetailMap, { id }); break; }
    }
  }
  for (const node of nodes) delete node.declared;
  if (!readError) {
    for (const node of nodes) {
      if ([...node.name].length < 1 || [...node.name].length > 80 || /[\r\n]/.test(node.name)) {
        readError = fail(absoluteLineOffset, VALIDATION_CODES.invalidReferencedNodeName, { id: node.id, min: 1, max: 80 });
        break;
      }
    }
  }
  return { nodes, edges, positions, details, keptComments, keptClassDefs, readError };
}

export function parseMapDocument(text) {
  const source = String(text ?? '');
  const lines = linesOf(source);
  const titleRange = rangeForTitle(lines);
  const diagram = findDiagram(lines);
  let parsed = { nodes: [], edges: [], positions: {}, details: {}, keptComments: [], keptClassDefs: [], readError: null };
  if (diagram?.readError) parsed.readError = diagram.readError;
  else if (diagram) {
    parsed = parseDiagram(diagram, diagram.openIndex + 2);
  }
  const readError = parsed.readError ?? null;
  return {
    title: titleRange?.title ?? '',
    direction: diagram?.direction ?? 'LR',
    nodes: parsed.nodes,
    edges: parsed.edges,
    positions: parsed.positions,
    details: parsed.details,
    keptComments: parsed.keptComments,
    keptClassDefs: parsed.keptClassDefs,
    readError,
    titleRange: titleRange ? { start: titleRange.start, end: titleRange.end } : null,
    blockRange: diagram && !diagram.readError && diagram.closeIndex >= 0 ? { start: diagram.start, end: diagram.end, newline: diagram.newline } : null,
  };
}

function normalizeModel(model) {
  return {
    title: String(model?.title ?? ''),
    direction: ['LR', 'RL', 'TB', 'TD', 'BT'].includes(model?.direction) ? model.direction : 'LR',
    nodes: Array.isArray(model?.nodes) ? model.nodes : [],
    edges: Array.isArray(model?.edges) ? model.edges : [],
    positions: model?.positions && typeof model.positions === 'object' ? model.positions : {},
    details: model?.details && typeof model.details === 'object' ? model.details : {},
    keptComments: Array.isArray(model?.keptComments) ? model.keptComments : [],
    keptClassDefs: Array.isArray(model?.keptClassDefs) ? model.keptClassDefs : [],
  };
}

export function serializeBlock(input) {
  const model = normalizeModel(input);
  const lines = ['```mermaid', `flowchart ${model.direction}`];
  const nodes = model.nodes;
  const edges = model.edges;
  for (const node of nodes) {
    const id = String(node.id ?? '');
    const name = String(node.name ?? id);
    if (!ID_PATTERN.test(id) || isReservedId(id)) throw new Error(`Invalid node id: ${id}`);
    if (!name || [...name].length > 80 || /[\r\n]/.test(name)) throw new Error(`Invalid node name: ${id}`);
    const kind = node.kind && node.kind !== 'other' ? String(node.kind) : '';
    if (kind && !validKind(kind)) throw new Error(`Invalid node kind: ${id}`);
    lines.push(`  ${id}["${encodeEntity(name)}"]${kind ? `:::${kind}` : ''}`);
    if (node.note) {
      const note = String(node.note);
      if ([...note].length > 280 || /[\r\n]/.test(note)) throw new Error(`Invalid node note: ${id}`);
      lines.push(`  %% note: ${note}`);
    }
  }
  for (const edge of edges) {
    if (!ID_PATTERN.test(String(edge.from)) || !ID_PATTERN.test(String(edge.to)) || isReservedId(String(edge.from)) || isReservedId(String(edge.to))) throw new Error('Invalid edge endpoint');
    const label = String(edge.label ?? '');
    if ([...label].length > 40 || /[\r\n]/.test(label)) throw new Error('Invalid relation name');
    lines.push(`  ${edge.from} -->${label ? `|${encodeEntity(label)}|` : ''} ${edge.to}`);
    if (edge.note) {
      const note = String(edge.note);
      if ([...note].length > 280 || /[\r\n]/.test(note)) throw new Error('Invalid relation note');
      lines.push(`  %% note: ${note}`);
    }
  }
  for (const comment of model.keptComments) {
    const raw = String(comment).trim();
    if (raw.startsWith('%%')) lines.push(`  ${raw}`);
  }
  const nodeIds = new Set(nodes.map((node) => node.id));
  for (const [id, mapId] of Object.entries(model.details)) {
    if (!isValidId(id) || !nodeIds.has(id)) throw new Error(`Invalid detail target id: ${id}`);
    if (!isValidMapId(mapId)) throw new Error(`Invalid detail map id: ${id}`);
  }
  for (const node of nodes) {
    if (Object.hasOwn(model.details, node.id)) lines.push(`  %% detail-map ${node.id} ${model.details[node.id]}.md`);
  }
  for (const node of nodes) {
    const position = model.positions[node.id];
    if (!position) continue;
    const { x, y } = clampPosition(position);
    lines.push(`  %% pos ${node.id} ${x} ${y}`);
  }
  const usedBuiltins = new Set(nodes.map((node) => node.kind).filter((kind) => BUILTIN_KINDS.has(kind)));
  for (const kind of ['person', 'org', 'project', 'decision']) if (usedBuiltins.has(kind)) lines.push(`  ${BUILTIN_CLASS_DEFS[kind]}`);
  for (const classDef of model.keptClassDefs) {
    const raw = String(classDef).trim();
    if (/^classDef\s+[A-Za-z][A-Za-z0-9_-]{0,39}\s+.+$/.test(raw)) lines.push(`  ${raw}`);
  }
  lines.push('```');
  return lines.join('\n');
}

function insertTitle(source, title) {
  const lines = linesOf(source);
  const frontMatter = lines[0]?.text.trim() === '---'
    ? lines.find((line, index) => index > 0 && line.text.trim() === '---')
    : null;
  const newline = lines.find((line) => line.ending)?.ending ?? '\n';
  if (!frontMatter) return `# ${title}${newline}${newline}${source}`;
  const leading = source.slice(0, frontMatter.end);
  const after = source.slice(frontMatter.end);
  const prefix = leading.endsWith(newline) ? '' : newline;
  const separator = after.startsWith(newline) ? '' : newline;
  return `${leading}${prefix}# ${title}${newline}${separator}${after}`;
}

export function replaceDocument(sourceText, inputModel) {
  const source = String(sourceText ?? '');
  const model = normalizeModel(inputModel);
  if (/[\r\n]/.test(model.title) || [...model.title].length > 80) throw new Error('Invalid title');
  const parsed = parseMapDocument(source);
  if (parsed.readError) throw Object.assign(new Error(parsed.readError.reason.code), { readError: parsed.readError });
  const newline = parsed.blockRange?.newline ?? linesOf(source).find((line) => line.ending)?.ending ?? '\n';
  let output = source;
  const patches = [];
  if (parsed.titleRange) {
    if (model.title !== parsed.title) patches.push({ start: parsed.titleRange.start, end: parsed.titleRange.end, text: `# ${model.title}` });
  }
  const block = serializeBlock(model).replace(/\n/g, newline);
  if (parsed.blockRange) patches.push({ start: parsed.blockRange.start, end: parsed.blockRange.end, text: block });
  patches.sort((a, b) => b.start - a.start);
  for (const patch of patches) output = `${output.slice(0, patch.start)}${patch.text}${output.slice(patch.end)}`;
  if (!parsed.titleRange && model.title) output = insertTitle(output, model.title);
  if (!parsed.blockRange) {
    const separator = output.length === 0 ? '' : output.endsWith('\n') ? '\n' : `${newline}${newline}`;
    output = `${output}${separator}${block}`;
  }
  return output;
}

export function autoLayout(nodes, edges = [], existingPositions = {}, sizes = new Map()) {
  const positions = Object.fromEntries(Object.entries(existingPositions).map(([id, point]) => [id, clampPosition(point)]));
  const adjacent = new Map();
  for (const edge of edges) {
    if (!adjacent.has(edge.from)) adjacent.set(edge.from, []);
    if (!adjacent.has(edge.to)) adjacent.set(edge.to, []);
    adjacent.get(edge.from).push(edge.to);
    adjacent.get(edge.to).push(edge.from);
  }
  const sizeOf = (id) => sizes.get(id) ?? { w: CARD_LAYOUT.width, h: CARD_LAYOUT.height };
  const stepX = Math.max(CARD_LAYOUT.width, ...nodes.map((n) => sizeOf(n.id).w)) + CARD_LAYOUT.gap;
  const stepY = Math.max(CARD_LAYOUT.height, ...nodes.map((n) => sizeOf(n.id).h)) + CARD_LAYOUT.gap;
  let currentSize;
  const placed = nodes.filter((node) => positions[node.id]).map((node) => node.id);
  const fits = (candidate) => {
    if (Math.abs(candidate.x) > MAX_POSITION || Math.abs(candidate.y) > MAX_POSITION) return false;
    return placed.every((id) => {
      const other = positions[id];
      const otherSize = sizeOf(id);
      return candidate.x + currentSize.w + CARD_LAYOUT.gap <= other.x ||
        other.x + otherSize.w + CARD_LAYOUT.gap <= candidate.x ||
        candidate.y + currentSize.h + CARD_LAYOUT.gap <= other.y ||
        other.y + otherSize.h + CARD_LAYOUT.gap <= candidate.y;
    });
  };
  const around = (anchor) => {
    for (let ring = 1; ring <= 80; ring++) {
      const candidates = [
        [ring, 0], [0, ring], [-ring, 0], [0, -ring],
        [ring, ring], [-ring, ring], [ring, -ring], [-ring, -ring],
      ];
      for (const [dx, dy] of candidates) {
        const candidate = { x: anchor.x + dx * stepX, y: anchor.y + dy * stepY };
        if (fits(candidate)) return candidate;
      }
    }
    return null;
  };
  const toRightOfDrawing = () => {
    if (!placed.length) return fits({ x: 0, y: 0 }) ? { x: 0, y: 0 } : null;
    const points = placed.map((id) => positions[id]);
    const maxX = Math.max(...placed.map((id) => positions[id].x + sizeOf(id).w));
    const minY = Math.min(...points.map((point) => point.y));
    for (let column = 1; column <= 80; column++) {
      for (let row = 0; row < 80; row++) {
        const candidate = { x: maxX + CARD_LAYOUT.gap + (column - 1) * stepX, y: minY + row * stepY };
        if (fits(candidate)) return candidate;
      }
    }
    return null;
  };
  for (const node of nodes) {
    if (positions[node.id]) continue;
    currentSize = sizeOf(node.id);
    const neighbors = adjacent.get(node.id) ?? [];
    let point = null;
    for (const neighbor of neighbors) {
      const anchor = positions[neighbor];
      if (!anchor) continue;
      point = around(anchor);
      if (point) break;
    }
    point ??= toRightOfDrawing();
    if (!point) {
      for (let ring = 0; ring <= 80 && !point; ring++) {
        for (let row = -ring; row <= ring && !point; row++) {
          for (const col of ring === 0 ? [0] : [-ring, ring]) {
            const candidate = { x: col * stepX, y: row * stepY };
            if (fits(candidate)) { point = candidate; break; }
          }
        }
      }
    }
    point ??= clampPosition({ x: 0, y: 0 });
    positions[node.id] = point;
    placed.push(node.id);
  }
  return positions;
}

export function newId(existingIds = [], seed = 0) {
  const existing = existingIds instanceof Set ? existingIds : new Set(existingIds);
  let value = Number.isInteger(seed) && seed >= 0 ? seed : 0;
  for (let attempt = 0; attempt < 36 ** 6; attempt++) {
    const suffix = (value + attempt).toString(36).padStart(4, '0');
    const candidate = `n${suffix}`;
    if (!existing.has(candidate)) return candidate;
  }
  throw new Error('No available IDs');
}

export function isValidMapId(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 80) return false;
  if (value.startsWith('.') || value === '..' || /[\\/:\u0000-\u001f\u007f]/.test(value)) return false;
  return true;
}

export function mapIdFromTitle(title) {
  let slug = String(title ?? '').normalize('NFC').trim().replace(/\s+/g, '-');
  slug = slug.replace(/[\\/:*?"<>|#%\[\]{}\u0000-\u001f\u007f]/g, '').replace(/^[.-]+/, '').slice(0, 60);
  return slug || 'relation-map';
}

// Read-only predicates for code that layers on this format (lib/ontology.mjs). They reuse the same rules the parser applies.
export function isValidId(value) {
  return typeof value === 'string' && ID_PATTERN.test(value) && !isReservedId(value);
}

export function isValidKind(value) {
  return validKind(value);
}
