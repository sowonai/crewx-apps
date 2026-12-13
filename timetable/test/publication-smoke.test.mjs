import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMarkdown } from '../lib/timetable-doc.mjs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

test('fictional focus-day sample parses as a daily timetable', async () => {
  const samplePath = new URL('../sample/focus-day.md', import.meta.url);
  const sample = await readFile(fileURLToPath(samplePath), 'utf8');
  const parsed = parseMarkdown(sample);
  assert.equal(parsed.title, 'Example Focus Day');
  assert.equal(parsed.type, 'daily');
  assert.equal(parsed.entries.length, 4);
});
