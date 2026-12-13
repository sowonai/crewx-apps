import { EXERCISE_NAME_CANONICAL } from './workout-exercise-names.mjs';

const FORMAT = 2;
const TOMBSTONE_FORMAT = 3;
const ID = /^[A-Za-z0-9_-]{1,40}$/;
const TOKEN = /^(\d+(?:\.\d+)?)x(\d+)(?:@(\d{1,3}))?✓?$/;
const REST_DEFAULT = 90;
const REST_MIN = 15;
const REST_MAX = 600;
const EXERCISES_MAX = 30;
const ROUTINES_MAX = 30;
const ROUTINES_MAX_BYTES = 16 * 1024;
const HISTORY_MAX = 100;
const HISTORY_MAX_BYTES = 34 * 1024;
const CUSTOM_MAX = 40;
const EQUIPMENT = new Set(['barbell', 'dumbbell', 'machine', 'cable', 'bodyweight', 'other']);
const MUSCLES = new Set(['chest', 'lats', 'upperback', 'shoulders', 'biceps', 'triceps', 'quads', 'hamstrings', 'glutes', 'calves', 'abs', 'adductors']);

export const ACTION_IDS = ['migrate', 'rebuild_cache', 'set_routines', 'set_active', 'finish_workout', 'set_history', 'set_custom_exercises'];
export const EMPTY_STATE = Object.freeze({ routines: [], history: [], activeTitle: '', activeStartedAt: '', activeRoutineId: '', activeExercises: [], customExercises: [] });

const splitLines = (value) => String(value ?? '').split('\n').filter((line) => line !== '');
const jsonBytes = (value) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
const cleanText = (value, max) => typeof value === 'string' && value.length <= max && !/[\r\n]/.test(value);
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const canonicalExerciseName = (name) => Object.hasOwn(EXERCISE_NAME_CANONICAL, name) ? EXERCISE_NAME_CANONICAL[name] : name;
const identityName = (name) => name;

export function normalizeState(state) {
  const s = record(state) ? state : {};
  return {
    routines: Array.isArray(s.routines) ? s.routines.filter(record).map((r) => ({ id: String(r.id ?? ''), title: String(r.title ?? ''), exercises: String(r.exercises ?? '') })) : [],
    history: Array.isArray(s.history) ? s.history.filter(record).map((w) => ({ id: String(w.id ?? ''), routineId: String(w.routineId ?? ''), title: String(w.title ?? ''), date: String(w.date ?? ''), startedAt: String(w.startedAt ?? ''), durationMin: Number(w.durationMin) || 0, exercises: String(w.exercises ?? '') })) : [],
    activeTitle: String(s.activeTitle ?? ''), activeStartedAt: String(s.activeStartedAt ?? ''), activeRoutineId: String(s.activeRoutineId ?? ''),
    activeExercises: Array.isArray(s.activeExercises) ? s.activeExercises.map(String) : [],
    customExercises: Array.isArray(s.customExercises) ? s.customExercises.filter(record).map((c) => ({ name: String(c.name ?? ''), equipment: String(c.equipment ?? ''), muscle: String(c.muscle ?? '') })) : [],
  };
}

function lineToBlock(line) {
  const text = String(line);
  const at = text.lastIndexOf(': ');
  if (at >= 0) {
    const tokens = text.slice(at + 2).split(', ').map((s) => s.trim()).filter(Boolean).map((s) => TOKEN.exec(s));
    if (tokens.length && tokens.every(Boolean)) return { name: text.slice(0, at), sets: tokens.map((m) => ({ kg: m[1], reps: m[2], rest: m[3] === undefined ? REST_DEFAULT : Math.max(REST_MIN, Math.min(REST_MAX, Number(m[3]))) })) };
    if (text.slice(at + 2) === '') return { name: text.slice(0, at), sets: [] };
  }
  return { name: text, sets: [] };
}

function blocksOf(exercises, withRest = false, normalizeName = canonicalExerciseName) {
  return splitLines(exercises).flatMap((line) => {
    const b = lineToBlock(line);
    return ['', `## ${normalizeName(b.name)}`, ...(b.sets.length ? ['', withRest ? '| Set | kg | reps | rest |' : '| Set | kg | reps |', withRest ? '|---|---|---|---|' : '|---|---|---|', ...b.sets.map((s, i) => `| ${i + 1} | ${s.kg} | ${s.reps} |${withRest ? ` ${s.rest} |` : ''}`)] : [])];
  });
}

function front(kind, fields, format = 1) {
  return ['---', 'crewx_app: workout-log', `crewx_app_format: ${format}`, `kind: ${kind}`, ...fields.filter(([, v]) => v !== '').map(([k, v]) => `${k}: ${v}`), '---'];
}

export function routineDocument(routine, order) {
  if (!ID.test(routine.id) || !cleanText(routine.title, 80) || !routine.title.trim() || typeof routine.exercises !== 'string' || routine.exercises.length > 4000) throw new Error('INPUT_INVALID');
  const withRest = splitLines(routine.exercises).some((line) => lineToBlock(line).sets.some((set) => set.rest !== REST_DEFAULT));
  const text = [...front('routine', [['id', routine.id], ['order', String(order)], ['title', routine.title]], withRest ? FORMAT : 1), ...blocksOf(routine.exercises, withRest)].join('\n') + '\n';
  return { ref: `routines/${routine.id}.md`, text };
}

export function workoutDocument(workout) {
  if (!ID.test(workout.id) || !cleanText(workout.title, 80) || !workout.title.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(workout.date)
    || !Number.isInteger(workout.durationMin) || workout.durationMin < 0 || workout.durationMin > 1440
    || typeof workout.startedAt !== 'string' || Number.isNaN(new Date(workout.startedAt).getTime())
    || typeof workout.exercises !== 'string' || workout.exercises.length > 4000 || (workout.routineId && !ID.test(workout.routineId))) throw new Error('INPUT_INVALID');
  const text = [...front('workout', [['id', workout.id], ['routine', workout.routineId ?? ''], ['title', workout.title], ['date', workout.date], ['started', workout.startedAt], ['duration_min', String(workout.durationMin)]]), ...blocksOf(workout.exercises)].join('\n') + '\n';
  return { ref: `workouts/${workout.date}-${workout.id}.md`, text };
}

export function exercisesDocument(exercises) {
  if (!Array.isArray(exercises) || exercises.length > CUSTOM_MAX || exercises.some((c) => !record(c) || !cleanText(c.name, 80) || !c.name.trim() || !EQUIPMENT.has(c.equipment) || !MUSCLES.has(c.muscle))) throw new Error('INPUT_INVALID');
  const text = [...front('exercises', []), ...exercises.flatMap((c) => ['', `## ${c.name}`, '', `- equipment: ${c.equipment}`, `- muscle: ${c.muscle}`])].join('\n') + '\n';
  return { ref: 'exercises.md', text };
}

export function activeDocument(active) {
  const ref = 'active/current.md';
  const startedAt = String(active?.activeStartedAt ?? '');
  if (!startedAt) return { ref, text: '' };
  const title = String(active?.activeTitle ?? '');
  const routineId = String(active?.activeRoutineId ?? '');
  const exercises = Array.isArray(active?.activeExercises) ? active.activeExercises.map(String).slice(0, EXERCISES_MAX) : [];
  if (!cleanText(title, 80) || startedAt.length > 32 || Number.isNaN(new Date(startedAt).getTime())
    || (routineId && !ID.test(routineId)) || exercises.some((line) => !cleanText(line, 600))) throw new Error('INPUT_INVALID');
  const rows = exercises.flatMap((line) => {
    const at = line.lastIndexOf(': ');
    const hasTokens = at >= 0;
    const name = hasTokens ? line.slice(0, at) : line;
    const tokens = hasTokens ? line.slice(at + 2).split(', ').map((value) => TOKEN.exec(value.trim())) : [];
    if (tokens.length && tokens.every(Boolean)) {
      return ['', `## ${name}`, '', '| Set | kg | reps | rest | done |', '|---|---|---|---|---|', ...tokens.map((token, index) => {
        const rest = token[3] === undefined ? REST_DEFAULT : Math.max(REST_MIN, Math.min(REST_MAX, Number(token[3])));
        const done = line.split(': ').at(-1)?.split(', ')[index]?.trim().endsWith('✓');
        return `| ${index + 1} | ${token[1]} | ${token[2]} | ${rest} |${done ? ' ✓ ' : ' '}|`;
      })];
    }
    return ['', `## ${name}`];
  });
  const normalizedRows = rows.map((line) => line.startsWith('## ') ? `## ${canonicalExerciseName(line.slice(3))}` : line);
  const pending = active?.pendingFinish ?? null;
  if (pending !== null && (!record(pending) || !validWorkout(pending.workout) || typeof pending.activeText !== 'string')) throw new Error('INPUT_INVALID');
  const text = [...front('active', [['title', title], ['started', startedAt], ['routine', routineId], ['finish_pending', pending === null ? '' : JSON.stringify(pending)]], FORMAT), ...normalizedRows].join('\n') + '\n';
  return { ref, text };
}

export function tombstoneDocument(kind, value) {
  if (!['routine', 'workout', 'exercises'].includes(kind)) throw new Error('INPUT_INVALID');
  if (kind !== 'exercises' && !ID.test(value.id)) throw new Error('INPUT_INVALID');
  const fields = kind === 'exercises' ? [['deleted', 'true']]
    : kind === 'routine' ? [['id', value.id], ['deleted', 'true']]
      : [['id', value.id], ['date', value.date], ['deleted', 'true']];
  if (kind === 'workout' && !/^\d{4}-\d{2}-\d{2}$/.test(value.date)) throw new Error('INPUT_INVALID');
  const ref = kind === 'routine' ? `routines/${value.id}.md` : kind === 'workout' ? `workouts/${value.date}-${value.id}.md` : 'exercises.md';
  return { ref, text: [...front(kind, fields, TOMBSTONE_FORMAT)].join('\n') + '\n' };
}

const validDate = (s) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00.000Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

function parseBlocks(rows, format, active = false, normalizeName = identityName) {
  const blocks = [];
  let current = null;
  let cols = 3;
  let stage = 0;
  for (const raw of rows) {
    const line = raw.trimEnd();
    const heading = /^## (.*)$/.exec(line);
    if (heading) {
      if (current && (stage === 1 || (stage === 2 && current.sets.length === 0))) return null;
      if (blocks.length >= EXERCISES_MAX || heading[1].length < 1 || heading[1].length > 80) return null;
      current = { name: heading[1], sets: [] }; blocks.push(current); stage = 0;
    } else if (current && line.startsWith('|')) {
      if (stage === 0) {
        if (line === '| Set | kg | reps |') cols = 3;
        else if (format >= 2 && line === '| Set | kg | reps | rest |') cols = 4;
        else if (active && format >= 2 && line === '| Set | kg | reps | rest | done |') cols = 5;
        else return null;
        stage = 1;
      } else if (stage === 1) {
        if (line !== (cols === 5 ? '|---|---|---|---|---|' : cols === 4 ? '|---|---|---|---|' : '|---|---|---|')) return null;
        stage = 2;
      } else {
        const cells = cols === 5 ? /^\|[^|]*\|\s*([^|]*?)\s*\|\s*([^|]*?)\s*\|\s*([^|]*?)\s*\|\s*([^|]*?)\s*\|$/.exec(line)
          : cols === 4 ? /^\|[^|]*\|\s*([^|]*?)\s*\|\s*([^|]*?)\s*\|\s*([^|]*?)\s*\|$/.exec(line)
            : /^\|[^|]*\|\s*([^|]*?)\s*\|\s*([^|]*?)\s*\|$/.exec(line);
        if (!cells || current.sets.length >= 30 || !/^\d+(?:\.\d+)?$/.test(cells[1]) || Number(cells[1]) > 9999 || !/^\d+$/.test(cells[2]) || Number(cells[2]) > 9999) return null;
        const rest = cols >= 4 ? Number(cells[3]) : REST_DEFAULT;
        if (cols >= 4 && (!/^\d+$/.test(cells[3]) || rest < REST_MIN || rest > REST_MAX)) return null;
        const done = cols === 5 ? cells[4] === '✓' : false;
        if (cols === 5 && !['', '✓'].includes(cells[4])) return null;
        current.sets.push({ kg: cells[1], reps: cells[2], rest, done });
      }
    }
  }
  if (current && (stage === 1 || (stage === 2 && current.sets.length === 0))) return null;
  return blocks.map((b) => `${normalizeName(b.name)}: ${b.sets.map((s) => `${s.kg}x${s.reps}${format >= 2 && s.rest !== REST_DEFAULT ? `@${s.rest}` : ''}${s.done ? '✓' : ''}`).join(', ')}`);
}

export function parseDocument(ref, text, { normalizeName = identityName } = {}) {
  const lines = String(text).replace(/\r/g, '').split('\n');
  let start = lines.findIndex((line, i) => line.trimEnd() === '---' && /^[A-Za-z0-9_]+:( |$)/.test(lines[i + 1] ?? ''));
  if (start < 0) start = 0;
  let end = -1;
  const fields = new Map();
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i].trimEnd() === '---') { end = i; break; }
    const m = /^([A-Za-z0-9_]+):(?: (.*))?$/.exec(lines[i]);
    if (m && !fields.has(m[1])) fields.set(m[1], m[2] ?? '');
  }
  if (end < 0 || fields.get('crewx_app') !== 'workout-log') return null;
  const value = (key) => (fields.get(key) ?? '').trim();
  const kind = value('kind');
  const id = value('id');
  const format = Number(value('crewx_app_format'));
  if (!['routine', 'workout', 'exercises', 'active'].includes(kind)) return null;
  if (fields.get('deleted') === 'true') {
    if (format !== TOMBSTONE_FORMAT) return null;
    if (kind === 'exercises') return { kind, deleted: true, ref };
    if (!['routine', 'workout'].includes(kind) || !ID.test(id)) return null;
    if (kind === 'workout' && !validDate(value('date'))) return null;
    return { kind, id, deleted: true, date: value('date'), ref };
  }
  if (!Number.isInteger(format) || format < 1 || format > FORMAT) return null;
  if (kind === 'exercises') {
    const out = [];
    let current = null;
    for (const line of lines.slice(end + 1)) {
      const heading = /^## (.*)$/.exec(line.trimEnd());
      if (heading) { if (heading[1].length < 1 || heading[1].length > 80 || out.some((e) => e.name === heading[1])) return null; current = { name: heading[1], equipment: '', muscle: '' }; out.push(current); }
      else if (current) { const match = /^- (equipment|muscle): (.*)$/.exec(line.trimEnd()); if (match) current[match[1]] = match[2].trim(); }
    }
    if (out.some((c) => !EQUIPMENT.has(c.equipment) || !MUSCLES.has(c.muscle))) return null;
    return { kind, exercises: out, ref };
  }
  if (kind === 'active') {
    const title = fields.get('title') ?? '';
    const started = value('started');
    const routine = value('routine');
    if (!cleanText(title, 80) || !started || Number.isNaN(new Date(started).getTime()) || started.length > 32 || (routine && !ID.test(routine))) return null;
    const parsed = parseBlocks(lines.slice(end + 1), format, true, normalizeName);
    if (!parsed || parsed.length > EXERCISES_MAX || parsed.some((line) => line.length > 600)) return null;
    let pendingFinish = null;
    if (fields.has('finish_pending')) {
      try { pendingFinish = JSON.parse(fields.get('finish_pending')); } catch { return null; }
      if (!record(pendingFinish) || !validWorkout(pendingFinish.workout) || typeof pendingFinish.activeText !== 'string') return null;
      const base = parseDocument(ref, pendingFinish.activeText, { normalizeName: identityName });
      const exactLines = parseBlocks(lines.slice(end + 1), format, true, identityName);
      if (!base || base.kind !== 'active' || base.title !== title || base.started !== started || base.routine !== routine
        || JSON.stringify(base.lines) !== JSON.stringify(exactLines) || pendingFinish.workout.startedAt !== started || (pendingFinish.workout.routineId ?? '') !== routine) return null;
    }
    return { kind, title, started, routine, lines: parsed, ...(pendingFinish ? { pendingFinish } : {}), ref };
  }
  if (!ID.test(id)) return null;
  const title = fields.get('title') ?? '';
  if (!cleanText(title, 80) || !title.trim()) return null;
  const doc = { kind, id, title, ref };
  if (kind === 'routine') {
    const order = Number(value('order'));
    if (!Number.isInteger(order) || order < 1) return null;
    doc.order = order;
  } else {
    const date = value('date');
    const started = value('started');
    const durationMin = Number(value('duration_min'));
    const routine = value('routine');
    if (!validDate(date) || !started || Number.isNaN(new Date(started).getTime()) || started.length > 32 || !Number.isInteger(durationMin) || durationMin < 0 || durationMin > 1440 || (routine && !ID.test(routine))) return null;
    doc.date = date; doc.started = started; doc.durationMin = durationMin; doc.routine = routine;
  }
  doc.lines = parseBlocks(lines.slice(end + 1), format, false, normalizeName);
  if (!doc.lines || doc.lines.join('\n').length > 4000) return null;
  return doc;
}

function routineState(doc) { return { id: doc.id, title: doc.title, exercises: doc.lines.join('\n') }; }
function workoutState(doc) { return { id: doc.id, routineId: doc.routine ?? '', title: doc.title, date: doc.date, startedAt: doc.started, durationMin: doc.durationMin, exercises: doc.lines.join('\n') }; }
function orderByStart(a, b) { return new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(); }
function fitHistory(list) {
  const out = [];
  for (const w of list.slice().sort(orderByStart)) {
    if (out.length >= HISTORY_MAX) break;
    const next = [...out, w];
    if (jsonBytes(next) > HISTORY_MAX_BYTES) break;
    out.push(w);
  }
  return out;
}
function fitRoutines(list) {
  const out = [];
  for (const r of list) {
    if (out.length >= ROUTINES_MAX) break;
    const next = [...out, r];
    if (jsonBytes(next) <= ROUTINES_MAX_BYTES) out.push(r);
  }
  return out;
}

async function optionalRead(files, ref) {
  try { return await files.read(ref); }
  catch (error) { if (error?.code === 'FILE_NOT_FOUND') return null; throw error; }
}

function matchesBaseline(ref, actualText, baselineText) {
  if (actualText === baselineText) return true;
  const actual = parseDocument(ref, actualText, { normalizeName: canonicalExerciseName });
  const baseline = parseDocument(ref, baselineText, { normalizeName: canonicalExerciseName });
  return !!actual && !!baseline && JSON.stringify(actual) === JSON.stringify(baseline);
}

// Preflight every target first. A missing file is create-only; an update is allowed only when it still matches
// the previous state the caller based its edit on. The file kit then CAS-checks the version read here.
async function applyWrites(files, entries) {
  const writes = [];
  for (const entry of entries) {
    const current = await optionalRead(files, entry.ref);
    if (!current) { writes.push({ ...entry, expectedVersion: null }); continue; }
    if (current.text === entry.text) continue;
    if (entry.baseline === undefined || !matchesBaseline(entry.ref, current.text, entry.baseline)) throw Object.assign(new Error('DOCUMENT_CHANGED'), { code: 'DOCUMENT_CHANGED' });
    writes.push({ ...entry, expectedVersion: current.version });
  }
  for (const write of writes) await files.write(write.ref, write.text, write.expectedVersion);
}

function migrationEntries(state) {
  const entries = [];
  state.routines.forEach((r, i) => entries.push(routineDocument(r, i + 1)));
  state.history.forEach((w) => entries.push(workoutDocument(w)));
  if (state.customExercises.length) entries.push(exercisesDocument(state.customExercises));
  if (state.activeStartedAt) entries.push(activeDocument(state));
  return entries;
}

const SCAN_MAX_PAGES = 200;
const SCAN_READ_CONCURRENCY = 16;
const MARKER_REF = 'migration/state-to-files-v1.md';
const SCAN_INCOMPLETE = 'SCAN_INCOMPLETE';

function scanError(errors, code, ref = '') {
  errors.push({ code, ...(ref ? { ref } : {}) });
}

async function listAll(files, errors, maxPages = SCAN_MAX_PAGES) {
  const found = new Map();
  let after = '';
  for (let page = 0; page < maxPages; page += 1) {
    let result;
    try { result = await files.list(after ? { prefix: '', after } : { prefix: '' }); }
    catch (error) { scanError(errors, error?.code || 'IO_ERROR', 'list'); break; }
    if (!record(result) || !Array.isArray(result.items)) { scanError(errors, 'LIST_INVALID', 'list'); break; }
    for (const item of result.items) {
      if (!record(item) || typeof item.ref !== 'string' || item.ref.length === 0) { scanError(errors, 'LIST_ITEM_INVALID', 'list'); continue; }
      if (found.has(item.ref)) { scanError(errors, 'LIST_DUPLICATE_REF', item.ref); continue; }
      found.set(item.ref, { version: typeof item.version === 'string' ? item.version : null });
    }
    const next = result.next;
    if (next === undefined || next === null || next === '') return found;
    if (typeof next !== 'string' || next === after) { scanError(errors, 'LIST_CURSOR_INVALID', 'list'); break; }
    after = next;
    if (page === maxPages - 1) scanError(errors, 'LIST_PAGE_LIMIT', 'list');
  }
  return found;
}

function migrationFileKind(ref, text) {
  if (ref === MARKER_REF) {
    try {
      const value = JSON.parse(text);
      if (record(value) && value.migration === 'state-to-files-v1' && typeof value.backupRef === 'string'
        && typeof value.completedAt === 'string' && Number.isSafeInteger(value.conflicts) && value.conflicts >= 0) return 'marker';
    } catch { /* malformed marker */ }
    return null;
  }
  if (/^migration\/state-.+\.md$/.test(ref)) {
    try { if (record(JSON.parse(text))) return 'backup'; } catch { /* malformed backup */ }
  }
  return null;
}

function stateWithFiles(cacheState, docs, includeActive) {
  const cache = normalizeState(cacheState);
  const deletedRoutines = new Set(docs.filter((d) => d.kind === 'routine' && d.deleted).map((d) => d.id));
  const deletedWorkouts = new Set(docs.filter((d) => d.kind === 'workout' && d.deleted).map((d) => d.id));
  const routines = docs.filter((d) => d.kind === 'routine' && !d.deleted && !deletedRoutines.has(d.id))
    .sort((a, b) => a.order - b.order).map(routineState);
  const history = docs.filter((d) => d.kind === 'workout' && !d.deleted && !deletedWorkouts.has(d.id)).map(workoutState);
  const exerciseDoc = docs.find((d) => d.kind === 'exercises');
  const activeDoc = docs.find((d) => d.kind === 'active');
  return {
    ...cache,
    routines: fitRoutines(routines),
    history: fitHistory(history),
    customExercises: exerciseDoc && !exerciseDoc.deleted ? exerciseDoc.exercises.slice(0, CUSTOM_MAX) : [],
    ...(includeActive ? {
      activeTitle: activeDoc && !activeDoc.empty ? activeDoc.title : '',
      activeStartedAt: activeDoc && !activeDoc.empty ? activeDoc.started : '',
      activeRoutineId: activeDoc && !activeDoc.empty ? activeDoc.routine : '',
      activeExercises: activeDoc && !activeDoc.empty ? activeDoc.lines : [],
    } : {}),
  };
}

/** Reads a bounded complete file snapshot. Invalid, newer, missing or capped data is returned as an explicit incomplete scan. */
export async function scanWorkoutFiles(files, cacheState = EMPTY_STATE, { includeActive = false, maxPages = SCAN_MAX_PAGES, normalizeName = identityName } = {}) {
  const errors = [];
  const listed = await listAll(files, errors, maxPages);
  const docs = [];
  const readFiles = new Map();
  const backupRefs = new Set();
  const refs = [...listed.keys()].sort();
  for (let start = 0; start < refs.length; start += SCAN_READ_CONCURRENCY) {
    const batch = refs.slice(start, start + SCAN_READ_CONCURRENCY);
    const results = await Promise.all(batch.map(async (ref) => {
      try {
        const file = await files.read(ref);
        if (!record(file) || typeof file.text !== 'string' || typeof file.version !== 'string') return { ref, error: 'READ_INVALID' };
        const listedVersion = listed.get(ref)?.version;
        if (listedVersion && listedVersion !== file.version) return { ref, error: 'SCAN_CHANGED' };
        return { ref, file };
      } catch (error) { return { ref, error: error?.code || 'IO_ERROR' }; }
    }));
    for (const result of results) {
      if ('error' in result) { scanError(errors, result.error, result.ref); continue; }
      const { ref, file } = result;
      readFiles.set(ref, file);
      if (ref.startsWith('migration/')) {
        const internalKind = migrationFileKind(ref, file.text);
        if (!internalKind) { scanError(errors, 'UNKNOWN_MIGRATION_FORMAT', ref); continue; }
        if (internalKind === 'marker') docs.push({ kind: 'migration-marker', ref, version: file.version, text: file.text, marker: JSON.parse(file.text) });
        if (internalKind === 'backup') backupRefs.add(ref);
        continue;
      }
      let doc = null;
      if (ref === 'active/current.md' && file.text === '') doc = { kind: 'active', empty: true, ref };
      else doc = parseDocument(ref, file.text, { normalizeName });
      const pathMatches = doc && (doc.kind === 'routine' ? ref === `routines/${doc.id}.md`
        : doc.kind === 'workout' ? ref === `workouts/${doc.date}-${doc.id}.md`
          : doc.kind === 'exercises' ? ref === 'exercises.md'
            : doc.kind === 'active' ? ref === 'active/current.md' : false);
      if (!doc || !pathMatches) { scanError(errors, 'UNKNOWN_OR_NEWER_FORMAT', ref); continue; }
      docs.push({ ...doc, version: file.version, text: file.text });
    }
  }
  const byIdentity = new Set();
  for (const doc of docs) {
    if (!['routine', 'workout'].includes(doc.kind) || doc.deleted) continue;
    const identity = `${doc.kind}:${doc.id}`;
    if (byIdentity.has(identity)) scanError(errors, 'DUPLICATE_RECORD_ID', doc.ref);
    byIdentity.add(identity);
  }
  const marker = docs.find((doc) => doc.kind === 'migration-marker')?.marker;
  if (marker && (!/^migration\/state-.+\.md$/.test(marker.backupRef) || !backupRefs.has(marker.backupRef))) scanError(errors, 'MIGRATION_BACKUP_MISSING', marker.backupRef);
  const finalListed = await listAll(files, errors, maxPages);
  if (finalListed.size !== listed.size || [...listed].some(([ref, item]) => finalListed.get(ref)?.version !== item.version)) scanError(errors, 'SCAN_CHANGED', 'list');
  const recordDocs = docs.filter((doc) => ['routine', 'workout', 'exercises', 'active'].includes(doc.kind));
  const recordRefs = new Set(refs.filter((ref) => ref.startsWith('routines/') || ref.startsWith('workouts/')));
  const active = recordDocs.find((doc) => doc.kind === 'active') ?? null;
  return {
    complete: errors.length === 0,
    errors,
    state: stateWithFiles(cacheState, recordDocs, includeActive),
    docs: recordDocs,
    refs: recordRefs,
    allRefs: new Set(refs),
    files: readFiles,
    active: active ? { ref: active.ref, version: active.version ?? null, text: active.text ?? '', ...(active.pendingFinish ? { pendingFinish: active.pendingFinish } : {}) } : null,
    marker: marker ?? null,
    deletedRoutines: [...new Set(recordDocs.filter((d) => d.kind === 'routine' && d.deleted).map((d) => d.id))],
    deletedWorkouts: [...new Set(recordDocs.filter((d) => d.kind === 'workout' && d.deleted).map((d) => d.id))],
  };
}

async function createOnly(files, ref, text) {
  try { return await files.write(ref, text, null); }
  catch (error) {
    if (error?.code !== 'DOCUMENT_CHANGED') throw error;
    const current = await optionalRead(files, ref);
    if (current?.text === text) return { ...current, identical: true };
    throw Object.assign(new Error('DOCUMENT_CHANGED'), { code: 'DOCUMENT_CHANGED' });
  }
}

function scanIncompleteError(scan, allowUnknownRecords = false) {
  const errors = allowUnknownRecords ? scan.errors.filter((error) => !['UNKNOWN_OR_NEWER_FORMAT', 'READ_INVALID'].includes(error.code)
    && !(error.code === 'IO_ERROR' && error.ref !== 'list')) : scan.errors;
  const first = errors[0];
  return Object.assign(new Error(first?.code ?? SCAN_INCOMPLETE), { code: SCAN_INCOMPLETE, detail: first?.ref ?? '' });
}

function semanticallyMatches(ref, actualText, expectedText) {
  if (actualText === expectedText) return true;
  const actual = parseDocument(ref, actualText, { normalizeName: identityName });
  const expected = parseDocument(ref, expectedText, { normalizeName: identityName });
  return !!actual && !!expected && JSON.stringify(actual) === JSON.stringify(expected);
}

export async function migrateStateToFiles(files, rawState, nowMs = Date.now(), { allowUnknownRecords = false } = {}) {
  if (!record(rawState)) throw Object.assign(new Error('STATE_UNAVAILABLE'), { code: 'STATE_UNAVAILABLE' });
  const beforeScan = await scanWorkoutFiles(files, rawState, { includeActive: true });
  const assertMigrationScan = (scan) => {
    const errors = allowUnknownRecords ? scan.errors.filter((error) => !['UNKNOWN_OR_NEWER_FORMAT', 'READ_INVALID'].includes(error.code)
      && !(error.code === 'IO_ERROR' && error.ref !== 'list')) : scan.errors;
    if (errors.length) throw scanIncompleteError({ errors });
  };
  const existingMarker = beforeScan.marker;
  if (existingMarker) {
    assertMigrationScan(beforeScan);
    return { alreadyDone: true, conflicts: 0, backupRef: existingMarker.backupRef };
  }
  assertMigrationScan(beforeScan);
  const state = normalizeState(rawState);
  const safeNow = Number.isSafeInteger(nowMs) ? nowMs : Date.now();
  const stamp = new Date(safeNow).toISOString().replace(/[:.]/g, '-');
  const backupText = `${JSON.stringify(rawState)}\n`;
  let backupRef = `migration/state-${stamp}.md`;
  for (let suffix = 0; ; suffix += 1) {
    if (suffix > 0) backupRef = `migration/state-${stamp}-${suffix}.md`;
    const current = await optionalRead(files, backupRef);
    if (current) continue;
    try { await files.write(backupRef, backupText, null); break; }
    catch (error) {
      if (error?.code !== 'DOCUMENT_CHANGED') throw error;
      const raced = await optionalRead(files, backupRef);
      if (raced?.text === backupText) break;
    }
  }
  let conflicts = 0;
  const expected = migrationEntries(state);
  const compared = new Map();
  for (const entry of expected) {
    const current = await optionalRead(files, entry.ref);
    if (!current) {
      try {
        await files.write(entry.ref, entry.text, null);
        compared.set(entry.ref, { expected: entry.text });
      } catch (error) {
        if (error?.code !== 'DOCUMENT_CHANGED') throw error;
        const raced = await optionalRead(files, entry.ref);
        if (!raced) throw error;
        if (raced.text === entry.text) compared.set(entry.ref, { expected: entry.text });
        else { conflicts += 1; compared.set(entry.ref, { existing: raced.text }); }
      }
    } else if (current.text !== entry.text) {
      if (!semanticallyMatches(entry.ref, current.text, entry.text)) conflicts += 1;
      compared.set(entry.ref, { existing: current.text });
    } else compared.set(entry.ref, { expected: entry.text });
  }
  for (const entry of expected) {
    const current = await optionalRead(files, entry.ref);
    if (!current) throw Object.assign(new Error('IO_ERROR'), { code: 'IO_ERROR' });
    const observed = compared.get(entry.ref);
    if (!observed || (Object.hasOwn(observed, 'expected') && current.text !== observed.expected)
      || (Object.hasOwn(observed, 'existing') && current.text !== observed.existing)) {
      throw Object.assign(new Error('DOCUMENT_CHANGED'), { code: 'DOCUMENT_CHANGED' });
    }
  }
  const afterScan = await scanWorkoutFiles(files, rawState, { includeActive: true });
  assertMigrationScan(afterScan);
  const marker = { migration: 'state-to-files-v1', completedAt: new Date(safeNow).toISOString(), backupRef, conflicts };
  const markerText = `${JSON.stringify(marker)}\n`;
  try { await files.write(MARKER_REF, markerText, null); }
  catch (error) {
    if (error?.code !== 'DOCUMENT_CHANGED') throw error;
    const current = await optionalRead(files, MARKER_REF);
    if (current?.text !== markerText) throw error;
  }
  return { alreadyDone: false, backupRef, conflicts };
}

const assertList = (v, max, validate) => {
  if (!Array.isArray(v) || v.length > max || v.some((item) => !validate(item))) throw Object.assign(new Error('INPUT_INVALID'), { code: 'INPUT_INVALID' });
  return v;
};
const validRoutine = (r) => record(r) && ID.test(r.id) && cleanText(r.title, 80) && r.title.trim().length > 0 && typeof r.exercises === 'string' && r.exercises.length <= 4000;
const validWorkout = (w) => record(w) && ID.test(w.id) && cleanText(w.title, 80) && w.title.trim().length > 0 && validDate(w.date) && typeof w.startedAt === 'string' && !Number.isNaN(new Date(w.startedAt).getTime()) && Number.isInteger(Number(w.durationMin)) && Number(w.durationMin) >= 0 && Number(w.durationMin) <= 1440 && typeof w.exercises === 'string' && w.exercises.length <= 4000 && (!w.routineId || ID.test(w.routineId));
const validExercise = (c) => record(c) && cleanText(c.name, 80) && c.name.trim().length > 0 && EQUIPMENT.has(c.equipment) && MUSCLES.has(c.muscle);
const actionError = (code) => Object.assign(new Error(code), { code });

export async function applyStateAction(files, rawState, actionId, input, writeFiles = true, { tombstoneMissing = true } = {}) {
  const previous = normalizeState(rawState);
  const data = record(input) ? input : {};
  if (actionId === 'rebuild_cache') {
    const routines = assertList(data.routines ?? [], ROUTINES_MAX, validRoutine);
    const history = assertList(data.history ?? [], HISTORY_MAX + 10, validWorkout);
    const customExercises = assertList(data.customExercises ?? [], CUSTOM_MAX, validExercise);
    return { state: { ...previous, routines: fitRoutines(routines), history: fitHistory(history), customExercises } };
  }
  if (actionId === 'set_active') {
    const next = { ...previous, activeTitle: String(data.activeTitle ?? ''), activeStartedAt: String(data.activeStartedAt ?? ''), activeRoutineId: String(data.activeRoutineId ?? ''), activeExercises: Array.isArray(data.activeExercises) ? data.activeExercises.map(String).slice(0, EXERCISES_MAX) : [] };
    return { state: next };
  }
  if (actionId === 'set_routines') {
    const routines = assertList(data.routines, ROUTINES_MAX, validRoutine);
    const oldById = new Map(previous.routines.map((r, i) => [r.id, { routine: r, order: i + 1 }]));
    const nextById = new Set(routines.map((r) => r.id));
    const entries = routines.map((r, i) => {
      const entry = routineDocument(r, i + 1);
      const old = oldById.get(r.id);
      return { ...entry, ...(old ? { baseline: routineDocument(old.routine, old.order).text } : {}) };
    });
    for (const [id, old] of oldById) if (!nextById.has(id)) entries.push({ ...tombstoneDocument('routine', { id }), baseline: routineDocument(old.routine, old.order).text });
    if (writeFiles) await applyWrites(files, entries);
    return { state: { ...previous, routines: fitRoutines(routines) } };
  }
  if (actionId === 'finish_workout') {
    const history = data.history === undefined ? previous.history : assertList(data.history, HISTORY_MAX + 10, validWorkout);
    let workout = data.workout;
    if (workout !== undefined && !validWorkout(workout)) throw actionError('INPUT_INVALID');
    if (!workout) workout = history.find((w) => !previous.history.some((old) => old.id === w.id));
    const entries = [];
    if (workout) {
      const prior = previous.history.find((w) => w.id === workout.id);
      entries.push({ ...workoutDocument(workout), ...(prior ? { baseline: workoutDocument(prior).text } : {}) });
    }
    if (writeFiles) await applyWrites(files, entries);
    const state = { ...previous, history: fitHistory(history), activeTitle: String(data.activeTitle ?? ''), activeStartedAt: String(data.activeStartedAt ?? ''), activeRoutineId: String(data.activeRoutineId ?? ''), activeExercises: Array.isArray(data.activeExercises) ? data.activeExercises.map(String).slice(0, EXERCISES_MAX) : [] };
    return { state };
  }
  if (actionId === 'set_history') {
    const history = assertList(data.history, HISTORY_MAX + 10, validWorkout);
    const oldById = new Map(previous.history.map((w) => [w.id, w]));
    const entries = history.map((w) => {
      const old = oldById.get(w.id);
      return { ...workoutDocument(w), ...(old ? { baseline: workoutDocument(old).text } : {}) };
    });
    const requested = Array.isArray(data.deletedIds) ? data.deletedIds.filter((id) => typeof id === 'string' && ID.test(id)) : [];
    const retained = new Set(history.map((w) => w.id));
    const deletedIds = [...new Set([...requested, ...(tombstoneMissing ? previous.history.filter((w) => !retained.has(w.id)).map((w) => w.id) : [])])];
    for (const id of new Set(deletedIds)) {
      const old = oldById.get(id);
      if (old) entries.push({ ...tombstoneDocument('workout', old), baseline: workoutDocument(old).text });
    }
    if (writeFiles) await applyWrites(files, entries);
    return { state: { ...previous, history: fitHistory(history) } };
  }
  if (actionId === 'set_custom_exercises') {
    const customExercises = assertList(data.customExercises, CUSTOM_MAX, validExercise);
    const baseline = previous.customExercises.length ? exercisesDocument(previous.customExercises).text : undefined;
    if (writeFiles && (customExercises.length > 0 || baseline !== undefined)) {
      const desired = customExercises.length ? exercisesDocument(customExercises) : tombstoneDocument('exercises', {});
      await applyWrites(files, [{ ...desired, ...(baseline === undefined ? {} : { baseline }) }]);
    }
    return { state: { ...previous, customExercises } };
  }
  throw actionError('ACTION_UNKNOWN');
}

async function clearActiveFile(files, baseline) {
  const ref = 'active/current.md';
  const current = await optionalRead(files, ref);
  if (!current) return { ref, text: '', version: null };
  if (current.text === '') return { ref, text: '', version: current.version };
  if (!baseline || current.text !== baseline.text || current.version !== baseline.version) throw Object.assign(new Error('DOCUMENT_CHANGED'), { code: 'DOCUMENT_CHANGED' });
  try {
    const written = await files.write(ref, '', current.version);
    return { ref, text: '', version: written.version };
  } catch (error) {
    if (error?.code !== 'DOCUMENT_CHANGED') throw error;
    const raced = await optionalRead(files, ref);
    if (raced?.text === '') return { ref, text: '', version: raced.version };
    throw Object.assign(new Error('DOCUMENT_CHANGED'), { code: 'DOCUMENT_CHANGED' });
  }
}

export async function saveActiveWorkout(files, activeState, baseline = null) {
  const plainState = { ...activeState };
  delete plainState.pendingFinish;
  const plain = activeDocument(plainState);
  const current = await optionalRead(files, plain.ref);
  const currentDoc = current ? parseDocument(plain.ref, current.text) : null;
  const pendingFinish = activeState?.pendingFinish ?? baseline?.pendingFinish ?? currentDoc?.pendingFinish ?? null;
  const pendingActive = record(pendingFinish) && typeof pendingFinish.activeText === 'string'
    ? parseDocument(plain.ref, pendingFinish.activeText) : null;
  const samePendingWorkout = pendingActive?.kind === 'active' && plainState.activeStartedAt === pendingActive.started;
  if (samePendingWorkout && pendingFinish.activeText !== plain.text) {
    throw Object.assign(new Error('FINISH_PENDING'), { code: 'FINISH_PENDING' });
  }
  const keepPendingFinish = samePendingWorkout && pendingFinish.activeText === plain.text;
  const desiredState = keepPendingFinish ? { ...plainState, pendingFinish } : plainState;
  const desired = activeDocument(desiredState);
  const saved = (text, version) => ({ ref: desired.ref, text, version, ...(keepPendingFinish ? { pendingFinish } : {}) });
  if (!current) {
    if (desired.text === '') return saved('', null);
    try {
      const written = await files.write(desired.ref, desired.text, null);
      return saved(desired.text, written.version);
    } catch (error) {
      if (error?.code !== 'DOCUMENT_CHANGED') throw error;
      const raced = await optionalRead(files, desired.ref);
      if (raced?.text === desired.text) return saved(raced.text, raced.version);
      throw Object.assign(new Error('DOCUMENT_CHANGED'), { code: 'DOCUMENT_CHANGED' });
    }
  }
  if (current.text === desired.text) return saved(current.text, current.version);
  if (!baseline || current.text !== baseline.text || current.version !== baseline.version) throw Object.assign(new Error('DOCUMENT_CHANGED'), { code: 'DOCUMENT_CHANGED' });
  try {
    const written = await files.write(desired.ref, desired.text, current.version);
    return saved(desired.text, written.version);
  } catch (error) {
    if (error?.code !== 'DOCUMENT_CHANGED') throw error;
    const raced = await optionalRead(files, desired.ref);
    if (raced?.text === desired.text) return saved(raced.text, raced.version);
    throw Object.assign(new Error('DOCUMENT_CHANGED'), { code: 'DOCUMENT_CHANGED' });
  }
}

/** Create the finished workout first, then clear active with CAS. A lost reply is safe to retry after an exact-byte reread. */
export async function finishWorkoutFiles(files, workout, activeBaseline = null, { activeState, onIntentWritten, afterWorkoutWrite } = {}) {
  const finished = workoutDocument(workout);
  if (!record(activeState) || !activeState.activeStartedAt) throw actionError('ACTIVE_STATE_UNAVAILABLE');
  const activeText = activeDocument(activeState).text;
  const intent = { workout, activeText };
  const durableActive = await saveActiveWorkout(files, { ...activeState, pendingFinish: intent }, activeBaseline);
  if (typeof onIntentWritten === 'function') await onIntentWritten(durableActive);
  const created = await createOnly(files, finished.ref, finished.text);
  if (typeof afterWorkoutWrite === 'function') await afterWorkoutWrite({ ref: finished.ref, text: finished.text, version: created.version });
  const active = await clearActiveFile(files, durableActive);
  return { workout: { ...finished, version: created.version ?? null }, active };
}

export async function loadFileRecords(files, cacheState, options = {}) {
  const scan = await scanWorkoutFiles(files, cacheState, options);
  return {
    state: scan.state,
    docs: scan.docs,
    deletedRoutines: scan.deletedRoutines,
    deletedWorkouts: scan.deletedWorkouts,
    refs: scan.refs,
    allRefs: scan.allRefs,
    active: scan.active,
    complete: scan.complete,
    errors: scan.errors,
  };
}

export function cacheStateFromRecords(records) {
  return { ...normalizeState(records), routines: fitRoutines(records.routines), history: fitHistory(records.history), customExercises: records.customExercises.slice(0, CUSTOM_MAX) };
}
