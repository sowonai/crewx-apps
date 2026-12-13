#!/usr/bin/env node
// 관계도 App 에이전트용 CLI. 정의 파일(docs/relation-maps/ontology/)과 관계도를 읽기만 한다. 아무것도 쓰지 않는다.
// 워크스페이스 루트에서: node apps/relation-map/cli.mjs <명령>
import { parseMapDocument } from './lib/map-format.mjs';
import {
  countByLevel, groupByKind, lintWorkspace, linksOf, linksOfTarget, parseRelations, parseTargets, RELATIONS_FILE, TARGETS_FILE,
} from './lib/ontology.mjs';
import { listMapFiles, readDefinitionFiles } from './lib/workspace-files.mjs';

const HELP = `Usage: node apps/relation-map/cli.mjs <command> [--json]   (from the workspace root)

  lint                 Check the relation kinds, the target definitions and the relation maps against each other.
                       Prints each problem as file:line  code  message
                       Exit 1 if there is an error, otherwise 0
  show <id>            One target: its definition (name, kind and every column) and the relations of all maps, grouped by kind
                       Exit 2 for an unknown ID
  find <text>          The targets that contain the text in the ID, the name or a column value
  kind <kind>          Every relation of that kind: from → to · description (map)
                       Exit 2 for an unknown kind

  --json               JSON instead of text for people
  Exit 64 for wrong usage`;

function parseArgs(argv) {
  const flags = new Set();
  const words = [];
  for (const arg of argv) {
    if (arg === '--json' || arg === '--help' || arg === '-h') flags.add(arg);
    else if (arg.startsWith('--')) flags.add(arg);
    else words.push(arg);
  }
  return { flags, words };
}

function loadWorkspace(root) {
  const defs = readDefinitionFiles(root);
  const maps = listMapFiles(root);
  const relations = defs.relations.text !== null ? parseRelations(defs.relations.text) : null;
  const targets = defs.targets.text !== null ? parseTargets(defs.targets.text) : null;
  const kindNames = (relations?.kinds ?? []).map((kind) => kind.name);
  return { defs, maps, relations, targets, kindNames, links: linksOf(maps, kindNames) };
}

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const kindWords = (kind, text) => (kind === null ? `(no kind)${text === '' ? '' : ` ${text}`}` : text === '' ? kind : `${kind} · ${text}`);
const count = (n, word) => `${n} ${n === 1 ? word : `${word}s`}`;

// ---- lint ----------------------------------------------------------------------------------------------------------

function runLint(ws, asJson) {
  const problems = lintWorkspace({
    relationsText: ws.defs.relations.text, targetsText: ws.defs.targets.text,
    relationsReadError: ws.defs.relations.error, targetsReadError: ws.defs.targets.error,
    maps: ws.maps.map(({ mapId, text }) => ({ mapId, text })),
  });
  const counts = countByLevel(problems);
  const byCode = {};
  for (const { code } of problems) byCode[code] = (byCode[code] ?? 0) + 1;
  if (asJson) return { out: json({ problems, counts, byCode }), code: counts.error > 0 ? 1 : 0 };
  const lines = problems.map(({ file, line, code, message }) => `${file}${line === null ? '' : `:${line}`}  ${code}  ${message}`);
  lines.push('', `Errors ${counts.error} · Warnings ${counts.warn} · Info ${counts.info}`);
  if (problems.length) lines.push(`By code: ${Object.entries(byCode).map(([code, count]) => `${code} ${count}`).join(' · ')}`);
  return { out: `${lines.join('\n')}\n`, code: counts.error > 0 ? 1 : 0 };
}

// ---- show ----------------------------------------------------------------------------------------------------------

function appearancesOf(ws, id) {
  const found = [];
  for (const { mapId, text } of ws.maps) {
    const parsed = parseMapDocument(text);
    if (parsed.readError) continue;
    const node = parsed.nodes.find((item) => item.id === id);
    if (node) found.push({ mapId, name: node.name, kind: node.kind, note: node.note });
  }
  return found;
}

function runShow(ws, id, asJson) {
  const definition = ws.targets?.targets.find((target) => target.id === id) ?? null;
  const appearances = appearancesOf(ws, id);
  if (!definition && appearances.length === 0) {
    const message = `Unknown target ID: ${id}`;
    return asJson ? { out: json({ error: { code: 'UNKNOWN_TARGET', message }, id }), code: 2 } : { err: `${message}\n`, code: 2 };
  }
  const items = linksOfTarget(ws.links, id);
  const groups = groupByKind(items, ws.kindNames);
  if (asJson) {
    return {
      out: json({
        id, defined: definition !== null,
        definition: definition && { ...definition, file: TARGETS_FILE },
        appearances,
        counts: { out: items.filter((item) => item.dir === 'out').length, in: items.filter((item) => item.dir === 'in').length },
        groups: groups.map(({ kind, items: rows }) => ({ kind, links: rows })),
      }),
      code: 0,
    };
  }
  const lines = [];
  if (definition) {
    lines.push(`${id}  ${definition.name}  [${definition.kind}]`, `Definition: ${TARGETS_FILE}:${definition.line}`, `  name: ${definition.name}`, `  kind: ${definition.kind}`);
    for (const { key, value } of definition.attrs) lines.push(`  ${key}: ${value}`);
  } else {
    lines.push(`${id}  no definition${ws.targets ? ` (no '## ${id}' in ${TARGETS_FILE})` : ` (${TARGETS_FILE} does not exist)`}`);
  }
  lines.push('', `Appears in ${count(appearances.length, 'map')}`);
  for (const { mapId, name, kind } of appearances) lines.push(`  ${mapId}  name '${name}' · kind ${kind}`);
  const out = items.filter((item) => item.dir === 'out').length;
  lines.push('', `${count(items.length, 'relation')} (outgoing ${out} · incoming ${items.length - out})`);
  for (const group of groups) {
    lines.push('');
    for (const item of group.items) lines.push(`${item.dir === 'out' ? '→' : '←'} ${kindWords(item.kind, item.text)}  ${item.otherId} (${item.mapId})`);
  }
  return { out: `${lines.join('\n')}\n`, code: 0 };
}

// ---- find ----------------------------------------------------------------------------------------------------------

function runFind(ws, query, asJson) {
  const needle = query.toLowerCase();
  const byId = new Map();
  const entry = (id) => {
    if (!byId.has(id)) byId.set(id, { id, definition: null, appearances: [] });
    return byId.get(id);
  };
  for (const target of ws.targets?.targets ?? []) entry(target.id).definition = target;
  for (const { mapId, text } of ws.maps) {
    const parsed = parseMapDocument(text);
    if (parsed.readError) continue;
    for (const node of parsed.nodes) entry(node.id).appearances.push({ mapId, name: node.name, kind: node.kind });
  }
  const results = [];
  for (const { id, definition, appearances } of byId.values()) {
    const matched = [];
    const has = (value) => String(value ?? '').toLowerCase().includes(needle);
    if (has(id)) matched.push('ID');
    if (definition) {
      if (has(definition.name)) matched.push('name');
      if (has(definition.kind)) matched.push('kind');
      for (const { key, value } of definition.attrs) if (has(value)) matched.push(key);
    } else if (appearances.some(({ name }) => has(name))) matched.push('name');
    if (!matched.length) continue;
    results.push({
      id, name: definition?.name || appearances[0]?.name || '', kind: definition?.kind || appearances[0]?.kind || '',
      defined: definition !== null, mapIds: appearances.map(({ mapId }) => mapId), matched: [...new Set(matched)],
    });
  }
  results.sort((a, b) => a.id.localeCompare(b.id));
  if (asJson) return { out: json({ query, results }), code: 0 };
  const lines = results.map((item) => `${item.id}  ${item.name}  [${item.kind}]  ${item.defined ? 'defined' : 'not defined'} · ${count(item.mapIds.length, 'map')}  (matched: ${item.matched.join(', ')})`);
  lines.push('', count(results.length, 'target'));
  return { out: `${lines.join('\n')}\n`, code: 0 };
}

// ---- kind ----------------------------------------------------------------------------------------------------------

function runKind(ws, name, asJson) {
  const kind = ws.relations?.kinds.find((item) => item.name === name);
  if (!kind) {
    const have = ws.kindNames.length ? ` Known kinds: ${ws.kindNames.join(' · ')}` : ` ${RELATIONS_FILE} has no relation kinds.`;
    const message = `Unknown relation kind: ${name}.${have}`;
    return asJson ? { out: json({ error: { code: 'UNKNOWN_KIND', message }, kind: name }), code: 2 } : { err: `${message}\n`, code: 2 };
  }
  const rows = ws.links.filter((link) => link.kind === name);
  if (asJson) return { out: json({ kind, links: rows }), code: 0 };
  const lines = [`${kind.name}${kind.direction ? `  direction: ${kind.direction}` : ''}`];
  if (kind.meaning) lines.push(`meaning: ${kind.meaning}`);
  lines.push('');
  for (const link of rows) lines.push(`${link.from} → ${link.to}${link.text === '' ? '' : ` · ${link.text}`} (${link.mapId})`);
  lines.push('', count(rows.length, 'relation'));
  return { out: `${lines.join('\n')}\n`, code: 0 };
}

// ---- main ----------------------------------------------------------------------------------------------------------

function main(argv) {
  const { flags, words } = parseArgs(argv);
  const asJson = flags.has('--json');
  const unknownFlags = [...flags].filter((flag) => !['--json', '--help', '-h'].includes(flag));
  const [command, ...rest] = words;
  if (flags.has('--help') || flags.has('-h') || command === 'help') return { out: `${HELP}\n`, code: 0 };
  if (unknownFlags.length) return { err: `Unknown option: ${unknownFlags.join(' ')}\n${HELP}\n`, code: 64 };
  const needsArgument = { show: 'a target ID', find: 'the text to look for', kind: 'a relation kind' };
  if (!command || (!['lint', ...Object.keys(needsArgument)].includes(command))) return { err: `${command ? `Unknown command: ${command}\n` : ''}${HELP}\n`, code: 64 };
  if (command === 'lint' && rest.length) return { err: `lint takes no arguments.\n${HELP}\n`, code: 64 };
  if (command !== 'lint' && rest.length === 0) return { err: `${command} needs ${needsArgument[command]}.\n${HELP}\n`, code: 64 };
  const ws = loadWorkspace(process.cwd());
  const argument = rest.join(' ');
  if (command === 'lint') return runLint(ws, asJson);
  if (command === 'show') return runShow(ws, argument, asJson);
  if (command === 'find') return runFind(ws, argument, asJson);
  return runKind(ws, argument, asJson);
}

try {
  const { out = '', err = '', code } = main(process.argv.slice(2));
  if (out) process.stdout.write(out);
  if (err) process.stderr.write(err);
  process.exitCode = code;
} catch (error) {
  process.stderr.write(`The relation map CLI failed: ${error?.message ?? error}\n`);
  process.exitCode = 70;
}
