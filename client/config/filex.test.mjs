import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { test } from 'node:test';
import filexPreviews, { hostPreviews } from './filex.mjs';

const source = readFileSync(
  new URL('../../node_modules/@brftech/filex/dist/index-Ca8E-U6b.js', import.meta.url),
  'utf8',
);
const patched = hostPreviews(source);

// Execute the actual SDK's two functions, not replicas of their logic. All
// network/UI effects are seams; encryption and host routing run unchanged.
function explorer({ host = true, encrypted = false, unlocked = false, fxe = false } = {}) {
  const file = {
    path: 'Hillcrest Documents://documents/test.pdf',
    basename: 'test.pdf',
    type: 'file',
  };
  const opened = [];
  const decrypted = [];
  const passwords = [];
  const context = createContext({
    N: { config: { openInHost: host } },
    le: { nodes: { value: [file] } },
    Qi: { value: false },
    gi: { value: null },
    vr: { value: null },
    li: { value: null },
    ka: { value: null },
    Cn: { value: false },
    da: { value: encrypted },
    un: { value: unlocked },
    Ai: () => fxe,
    K: { isVaultRow: () => false },
    pc: () => false,
    Xl: (node) => decrypted.push(node),
    Nt: { open: (node) => passwords.push(node) },
    kr: (node) => opened.push(node),
    mr: () => {},
  });
  const preview = patched.slice(
    patched.indexOf('    function Lp(o) {'),
    patched.indexOf('    function h6(o) {'),
  );
  const space = patched.slice(
    patched.indexOf('    function nO() {'),
    patched.indexOf('    function rO(o) {'),
  );
  runInContext(`${preview}\n${space}`, context);
  return { context, file, opened, decrypted, passwords };
}

for (const action of ['Lp', 'nO']) {
  test(`${action}: ordinary file uses host and never mounts native preview`, () => {
    const state = explorer();
    runInContext(`${action}(${action === 'Lp' ? 'le.nodes.value[0]' : ''})`, state.context);
    assert.deepEqual(state.opened, [state.file]);
    assert.equal(state.context.Cn.value, false);
    assert.equal(state.context.Qi.value, false);
  });
  test(`${action}: non-host consumers retain native preview`, () => {
    const state = explorer({ host: false });
    runInContext(`${action}(${action === 'Lp' ? 'le.nodes.value[0]' : ''})`, state.context);
    assert.equal(state.opened.length, 0);
    assert.equal(action === 'Lp' ? state.context.Cn.value : state.context.Qi.value, true);
  });
  test(`${action}: encrypted file asks for its password before any host open`, () => {
    const state = explorer({ fxe: true });
    runInContext(`${action}(${action === 'Lp' ? 'le.nodes.value[0]' : ''})`, state.context);
    assert.deepEqual(state.passwords, [state.file]);
    assert.equal(state.opened.length, 0);
  });
}
test('Preview: unlocked encrypted folder still uses decrypted content', () => {
  const state = explorer({ encrypted: true, unlocked: true });
  runInContext('Lp(le.nodes.value[0])', state.context);
  assert.deepEqual(state.decrypted, [state.file]);
  assert.equal(state.opened.length, 0);
});
test('Space: empty or multiple selection never opens a file', () => {
  const state = explorer();
  for (const nodes of [[], [state.file, state.file]]) {
    state.context.le.nodes.value = nodes;
    runInContext('nO()', state.context);
  }
  assert.equal(state.opened.length, 0);
});
test('Space: locked encrypted folder never hands ciphertext to host', () => {
  const state = explorer({ encrypted: true });
  runInContext('nO()', state.context);
  assert.equal(state.opened.length, 0);
  assert.equal(state.context.Qi.value, false);
});
test('changed SDK fails the build instead of silently dropping the handoff', () => {
  assert.throws(() => hostPreviews(source + '\n'), /verified 0.59.0/);
});
test('adapter ignores other dependencies and accepts Windows paths', () => {
  const transform = filexPreviews().transform;
  assert.equal(transform('unrelated', '/node_modules/other/dist/index.js'), null);
  const result = transform(
    source,
    'C:\\repo\\node_modules\\@brftech\\filex\\dist\\index-Ca8E-U6b.js',
  );
  assert.equal(result.code, patched);
});
