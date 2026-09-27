import assert from 'node:assert/strict';
import test from 'node:test';
import { FoundationError } from './contracts.mjs';
import { assertSingleProcessRuntime } from './runtime.mjs';

test('allows the supported single-process runtime', () => {
  assert.doesNotThrow(() => assertSingleProcessRuntime({ LEAF_FOUNDATION_MULTI_PROCESS: 'false' }));
});

test('fails closed when a shared multi-process runtime is requested', () => {
  assert.throws(
    () => assertSingleProcessRuntime({ LEAF_FOUNDATION_MULTI_PROCESS: 'true' }),
    (error) => error instanceof FoundationError && error.code === 'CROSS_PROCESS_UNSUPPORTED',
  );
});
