import assert from 'node:assert/strict';
import test from 'node:test';
import { canRead } from './access.mjs';

test('the owner can read their media', () => {
  assert.equal(canRead({ id: 1 }, { id: 1 }), true);
});
