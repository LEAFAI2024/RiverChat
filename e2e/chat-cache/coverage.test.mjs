import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coverage } from './coverage.mjs';

const ids = (start, end) => Array.from({ length: end - start }, (_, n) => `fixture-a-${start + n}`);
test('covers all 10,000 unique IDs when older-page boundary advances vary', () => {
  const run = coverage('fixture-a');
  run.observe(ids(9960, 10000), true);
  const pageSteps = [7, 31, 12, 40, 19];
  let first = 9960;
  let page = 0;
  while (first > 0) {
    first = Math.max(0, first - pageSteps[page % pageSteps.length]);
    run.observe(ids(first, Math.min(first + 120, 10000)));
    page++;
  }
  assert.deepEqual(run.result(), {
    room: 'fixture-a',
    uniqueIds: 10000,
    pages: page,
    maxBodiesAfterPage: 120,
    completed: true,
  });
});
test('does not accept an already-oldest window as a full traversal', () => {
  assert.throws(() => coverage('fixture-a').observe(ids(0, 120), true), /latest page/);
});
test('detects malformed IDs, duplicates, missing rows, no progress, cross-room and incomplete coverage', () => {
  for (const invalid of [
    ids(9960, 10000),
    ['fixture-b-9940'],
    ['fixture-a-'],
    ['fixture-a-9940', 'fixture-a-9940'],
    ['fixture-a-9940', 'fixture-a-9942'],
  ]) {
    const run = coverage('fixture-a');
    run.observe(ids(9960, 10000), true);
    assert.throws(() => run.observe(invalid));
  }
  const gap = coverage('fixture-a');
  gap.observe(ids(9960, 10000), true);
  gap.observe(ids(9800, 9920));
  assert.throws(() => gap.result(), /Incomplete/);
  const incomplete = coverage('fixture-a');
  incomplete.observe(ids(9960, 10000), true);
  assert.throws(() => incomplete.result(), /Incomplete/);
});
