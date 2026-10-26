import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coverage } from './coverage.mjs';

const ids = (start, end) => Array.from({ length: end - start }, (_, n) => `fixture-a-${start + n}`);
test('covers all 10,000 unique IDs with the real retention window shape', () => {
  const run = coverage('fixture-a');
  run.observe(ids(9960, 10000), true);
  for (let start = 9940; start >= 0; start -= 20)
    run.observe(ids(start, Math.min(start + 120, 10000)));
  assert.deepEqual(run.result(), {
    room: 'fixture-a',
    uniqueIds: 10000,
    pages: 498,
    maxBodiesAfterPage: 120,
    completed: true,
  });
  assert.throws(() => run.observe(ids(0, 120)), /progress/);
});
test('does not accept an already-oldest window as a full traversal', () => {
  assert.throws(() => coverage('fixture-a').observe(ids(0, 120), true), /latest page/);
});
test('detects duplicates, missing rows, no progress, cross-room and premature boundary', () => {
  for (const invalid of [
    ids(9960, 10000),
    ids(9920, 10000),
    ['fixture-b-9940'],
    ['fixture-a-9940', 'fixture-a-9940'],
    ['fixture-a-9940', 'fixture-a-9942'],
  ]) {
    const run = coverage('fixture-a');
    run.observe(ids(9960, 10000), true);
    assert.throws(() => run.observe(invalid));
  }
  const incomplete = coverage('fixture-a');
  incomplete.observe(ids(9960, 10000), true);
  assert.throws(() => incomplete.result(), /Incomplete/);
});
