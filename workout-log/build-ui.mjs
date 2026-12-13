import { readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const entry = new URL('./ui/workout-files-entry.mjs', import.meta.url).pathname;
const htmlPath = new URL('./ui/index.html', import.meta.url);
const html = await readFile(htmlPath, 'utf8');
const strMatch = /const STR = (\{[\s\S]*?\n\});/.exec(html);
const libraryMatch = /const LIB = (\[[\s\S]*?\n\]);/.exec(html);
if (!strMatch || !libraryMatch) throw new Error('Workout Log exercise name tables are missing');
const strings = new Function(`return (${strMatch[1]})`)();
const library = new Function(`return (${libraryMatch[1]})`)();
// The Korean names live in a paired ko/en map keyed by the canonical English name, so they are
// localized display names. The alias lookup is derived from the pair when the module loads.
const exerciseNames = { en: {}, ko: {} };
for (const exercise of library) {
  const suffix = exercise.equip === 'other' ? '' : ` (${strings.en[`equip_${exercise.equip}`]})`;
  const localizedSuffix = exercise.equip === 'other' ? '' : ` (${strings.ko[`equip_${exercise.equip}`]})`;
  const canonical = `${exercise.en}${suffix}`;
  exerciseNames.en[canonical] = canonical;
  exerciseNames.ko[canonical] = `${exercise.ko}${localizedSuffix}`;
}
await writeFile(new URL('./lib/workout-exercise-names.mjs', import.meta.url), [
  "// Generated from the App's bilingual exercise library by build-ui.mjs.",
  `const EXERCISE_NAMES = Object.freeze(${JSON.stringify(exerciseNames)});`,
  'const canonicalNames = {};',
  'for (const canonical of Object.keys(EXERCISE_NAMES.en)) {',
  '  canonicalNames[EXERCISE_NAMES.en[canonical]] = canonical;',
  '  canonicalNames[EXERCISE_NAMES.ko[canonical]] = canonical;',
  '}',
  'export const EXERCISE_NAME_CANONICAL = Object.freeze(canonicalNames);',
  '',
].join('\n'));
const bundle = await build({
  entryPoints: [entry],
  bundle: true,
  write: false,
  format: 'iife',
  globalName: 'WorkoutFiles',
  platform: 'browser',
  target: 'es2022',
  legalComments: 'none',
});
const generated = `/*__WORKOUT_FILES_BUNDLE_START__*/\n${bundle.outputFiles[0].text}\n/*__WORKOUT_FILES_BUNDLE_END__*/`;
const previous = /\/\*__WORKOUT_FILES_BUNDLE_START__\*\/[\s\S]*?\/\*__WORKOUT_FILES_BUNDLE_END__\*\//;
const placeholder = '/*__WORKOUT_FILES_BUNDLE__*/';
if (previous.test(html)) await writeFile(htmlPath, html.replace(previous, generated));
else if (html.includes(placeholder)) await writeFile(htmlPath, html.replace(placeholder, generated));
else throw new Error('ui/index.html is missing the shared workflow bundle marker');
