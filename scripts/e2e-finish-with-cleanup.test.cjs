const { test } = require('node:test');
const assert = require('node:assert/strict');
const { finishWithCleanup } = require('../e2e/setup/finish-with-cleanup.cjs');

test('waits for owned-resource cleanup before exiting on cancellation or startup failure', async () => {
  for (const code of [1, 130, 143]) {
    const calls = [];
    await finishWithCleanup(
      async () => { calls.push('cleanup-start'); await Promise.resolve(); calls.push('cleanup-finished'); },
      (value) => calls.push(`exit-${value}`),
      code,
      () => { throw new Error('unexpected cleanup failure'); },
    );
    assert.deepEqual(calls, ['cleanup-start', 'cleanup-finished', `exit-${code}`]);
  }
});

test('reports cleanup failure and exits unsuccessfully', async () => {
  const calls = [];
  await finishWithCleanup(
    async () => { throw new Error('sensitive details'); },
    (value) => calls.push(`exit-${value}`),
    143,
    (message) => calls.push(message),
  );
  assert.deepEqual(calls, ['[e2e] TEST_RESOURCE_CLEANUP_FAILED', 'exit-1']);
});
