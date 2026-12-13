import test from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_STATE, normalizeState, routineDocument } from '../lib/workout-files.mjs';

test('empty workout state contains no history', () => {
  assert.deepEqual(EMPTY_STATE.history, []);
  assert.deepEqual(normalizeState(null).routines, []);
});

test('fictional routine serializes to a workspace document', () => {
  const sample = routineDocument({ id: 'sample-plan', title: 'Fictional Plan', exercises: 'Goblet Squat: 3x8' }, 1);
  assert.equal(sample.ref, 'routines/sample-plan.md');
  assert.match(sample.text, /Fictional Plan/u);
});
