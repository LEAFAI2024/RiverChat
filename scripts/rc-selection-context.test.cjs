const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const root = process.env.RC_UI_TEST_NODE_MODULES;
if (!root || !path.isAbsolute(root)) throw new Error('RC_UI_TEST_NODE_MODULES is required');
const ts = require(path.join(root, 'typescript'));
function compile(file, dependencies = {}) {
  const text = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const output = ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    reportDiagnostics: true,
  });
  assert.equal((output.diagnostics || []).length, 0);
  const mod = new Module(path.join(root, '__rc_context_fixture__.cjs'), module);
  mod.filename = path.join(root, '__rc_context_fixture__.cjs');
  mod.paths = Module._nodeModulePaths(mod.filename);
  mod.require = function (id) {
    return Object.hasOwn(dependencies, id)
      ? dependencies[id]
      : Module.prototype.require.call(this, id);
  };
  mod._compile(output.outputText, mod.filename);
  return mod.exports;
}
const choices = compile('client/src/components/Leaf/rcAccountChoice.ts');
const { verifyRcSelectionContext, rcSelectionContextPath } = compile(
  'client/src/components/Leaf/rcSelectionContext.ts',
  {
    './rcAccountChoice': choices,
  },
);
const session = { accountId: 'user-1', generation: 3 };
const selection = { rcId: 'RC003', assignmentVersion: 2, session };
const state = {
  status: 'ready',
  session,
  accounts: [{ id: 'RC003', projectId: 'P1', projectName: 'Test', version: 2 }],
};
const body = { ok: true, value: { id: 'RC003', projectId: 'P1', version: 2 } };
function setup(overrides = {}) {
  const controller = new AbortController();
  return {
    state,
    selection,
    currentSession: session,
    isCurrent: () => true,
    getCurrentState: () => state,
    request: async () => ({ status: 200, body }),
    signal: controller.signal,
    ...overrides,
  };
}
test('confirms only matching server metadata, without implying resource permission', async () => {
  const result = await verifyRcSelectionContext(setup());
  assert.deepEqual(result, { status: 'confirmed', context: body.value });
});
test('refuses mismatched metadata and malformed responses', async () => {
  assert.equal(
    (
      await verifyRcSelectionContext(
        setup({
          request: async () => ({
            status: 200,
            body: { ok: true, value: { ...body.value, projectId: 'P2' } },
          }),
        }),
      )
    ).status,
    'conflict',
  );
  assert.equal(
    (await verifyRcSelectionContext(setup({ request: async () => ({ status: 200, body: {} }) })))
      .status,
    'unavailable',
  );
});
test('surfaces server error states without making them successful', async () => {
  for (const [status, expected] of [
    [400, 'invalid'],
    [401, 'unauthenticated'],
    [403, 'forbidden'],
    [409, 'conflict'],
    [503, 'unavailable'],
  ]) {
    assert.equal(
      (await verifyRcSelectionContext(setup({ request: async () => ({ status, body: null }) })))
        .status,
      expected,
    );
  }
});
test('discard delayed results when session or selection retires', async () => {
  let active = true,
    finish;
  const pending = verifyRcSelectionContext(
    setup({
      isCurrent: () => active,
      request: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    }),
  );
  active = false;
  finish({ status: 200, body });
  assert.equal((await pending).status, 'retired');
});
test('abort and stale selection block any request', async () => {
  const controller = new AbortController();
  controller.abort();
  let called = false;
  const result = await verifyRcSelectionContext(
    setup({
      signal: controller.signal,
      request: async () => {
        called = true;
        return { status: 200, body };
      },
    }),
  );
  assert.equal(result.status, 'retired');
  assert.equal(called, false);
  assert.equal(
    (await verifyRcSelectionContext(setup({ currentSession: { ...session, generation: 4 } })))
      .status,
    'retired',
  );
});
test('network failure is reported as unavailable', async () => {
  assert.equal(
    (
      await verifyRcSelectionContext(
        setup({
          request: async () => {
            throw new Error('network');
          },
        }),
      )
    ).status,
    'unavailable',
  );
});

test('discard delayed response if the current account list becomes unavailable', async () => {
  let latest = state,
    finish;
  const pending = verifyRcSelectionContext(
    setup({
      getCurrentState: () => latest,
      request: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    }),
  );
  latest = { status: 'conflict' };
  finish({ status: 200, body });
  assert.equal((await pending).status, 'retired');
});

test('encodes RC IDs as one path segment and rejects invalid input', () => {
  assert.equal(
    rcSelectionContextPath('/river/', 'RC/中?#', 12),
    '/river/api/auth/leaf/rc/accounts/RC%2F%E4%B8%AD%3F%23/context?version=12',
  );
  assert.equal(rcSelectionContextPath('', '.', 1), null);
  assert.equal(rcSelectionContextPath('', '..', 1), null);
  assert.equal(rcSelectionContextPath('', ' RC', 1), null);
  assert.equal(rcSelectionContextPath('', 'RC', -1), null);
  assert.equal(rcSelectionContextPath('', 'RC', 1.5), null);
  assert.equal(rcSelectionContextPath('', '\ud800', 1), null);
});

test('request identity prevents accepting a result after the list retires and recovers', async () => {
  let latest = state,
    currentRequest = 1,
    finish;
  const requestId = currentRequest;
  const pending = verifyRcSelectionContext(
    setup({
      isCurrent: () => currentRequest === requestId,
      getCurrentState: () => latest,
      request: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    }),
  );
  latest = { status: 'conflict' };
  currentRequest += 1;
  latest = state;
  finish({ status: 200, body });
  assert.equal((await pending).status, 'retired');
});
