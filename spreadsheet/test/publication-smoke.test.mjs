import test from 'node:test';
import assert from 'node:assert/strict';
import { columnLabel } from '../ui/share.mjs';

test('spreadsheet column labels cover single and multiple letters', () => {
  assert.equal(columnLabel(1), 'A');
  assert.equal(columnLabel(27), 'AA');
  assert.equal(columnLabel(52), 'AZ');
});
