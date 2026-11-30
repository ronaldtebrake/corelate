import assert from 'node:assert/strict';
import test from 'node:test';

test('an export preserves the record id', () => {
  const record = { id: 42 };
  assert.equal(JSON.parse(JSON.stringify(record)).id, 42);
});
