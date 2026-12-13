import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseMapDocument } from '../lib/map-format.mjs';

test('fictional project map parses without external workspace data', async () => {
  const samplePath = new URL('../sample/fictional-project.md', import.meta.url);
  const sample = await readFile(fileURLToPath(samplePath), 'utf8');
  const parsed = parseMapDocument(sample);
  assert.equal(parsed.title, 'Fictional Project Map');
  assert.equal(parsed.readError, null);
  assert.deepEqual(parsed.nodes.map(({ name }) => name), ['Sample Studio', 'Fictional Planner']);
});
