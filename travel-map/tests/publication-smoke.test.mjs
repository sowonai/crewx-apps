import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseDocument } from '../lib/document.mjs';
import { EMPTY_STATE, normalizeState } from '../lib/engine.mjs';

test('empty travel state contains no trip records', () => {
  assert.deepEqual(EMPTY_STATE.trips, []);
  assert.deepEqual(normalizeState(null).trips, []);
});

test('fictional harbor-weekend sample is a valid three-day trip', async () => {
  const source = await readFile(new URL('../sample/2027-05-14-fictional-weekend.md', import.meta.url), 'utf8');
  const trip = parseDocument(source, '2027-05-14-fictional-weekend').trip;
  assert.equal(trip.title, '가상 등대 마을 주말 여행');
  assert.equal(trip.days.length, 3);
});
