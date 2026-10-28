const { test, afterEach, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const Module = require('node:module');

const root = process.env.RC_UI_TEST_NODE_MODULES;
if (!root || !path.isAbsolute(root)) throw new Error('RC_UI_TEST_NODE_MODULES is required');
const load = (name) => require(path.join(root, name));
const { JSDOM } = load('jsdom');
const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'https://riverchat.example/chat',
});
global.window = dom.window;
global.document = dom.window.document;
Object.defineProperty(global, 'navigator', { configurable: true, value: dom.window.navigator });
global.HTMLElement = dom.window.HTMLElement;
global.MutationObserver = dom.window.MutationObserver;
global.IS_REACT_ACT_ENVIRONMENT = true;
const React = load('react');
const { render, screen, fireEvent, cleanup, act, waitFor } = load('@testing-library/react');
const ts = load('typescript');

function compile(file, dependencies = {}) {
  const filename = path.join(__dirname, '..', file);
  const result = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.ReactJSX,
    },
    reportDiagnostics: true,
  });
  assert.deepEqual(result.diagnostics || [], []);
  const mod = new Module(path.join(root, '__rc_component_fixture__.cjs'), module);
  mod.filename = path.join(root, '__rc_component_fixture__.cjs');
  mod.paths = Module._nodeModulePaths(mod.filename);
  mod.require = function (id) {
    return Object.hasOwn(dependencies, id)
      ? dependencies[id]
      : Module.prototype.require.call(this, id);
  };
  mod._compile(result.outputText, mod.filename);
  return mod.exports;
}

const choices = compile('client/src/components/Leaf/rcAccountChoice.ts');
const selector = compile('client/src/components/Leaf/RcAccountSelector.tsx', {
  './rcAccountChoice': choices,
});
const context = compile('client/src/components/Leaf/rcSelectionContext.ts', {
  './rcAccountChoice': choices,
});
const transport = compile('client/src/components/Leaf/rcPreviewTransport.ts');
const translations = JSON.parse(
  fs.readFileSync(path.join(__dirname, '../client/src/locales/en/translation.json'), 'utf8'),
);
let generation = 1;
const listeners = new Set();
const session = {
  captureLeafSession: (accountId) => ({ accountId, generation }),
  isLeafSessionCurrent: (value) => value.accountId === 'user-B' && value.generation === generation,
  subscribeLeafSession: (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
const { default: Preview } = compile('client/src/components/Leaf/RcAccountPreview.tsx', {
  'librechat-data-provider': { apiBaseUrl: () => '', getTokenHeader: () => 'Bearer test-token' },
  '@librechat/client': {
    Button: ({ variant, size, children, ...props }) =>
      React.createElement('button', props, children),
  },
  '~/data-provider/Leaf/session': session,
  '~/hooks/useLocalize': { default: () => (key) => translations[key] || key },
  './RcAccountSelector': selector,
  './rcAccountChoice': choices,
  './rcSelectionContext': context,
  './rcPreviewTransport': transport,
});

const account = { id: 'RC003', projectId: 'P1', projectName: 'Hillcrest', version: 2 };
const listPath = '/api/auth/leaf/rc/accounts';
const contextPath = `${listPath}/RC003/context?version=2`;
const listBody = { ok: true, value: [account] };
const contextBody = {
  ok: true,
  value: { id: account.id, projectId: account.projectId, version: account.version },
};
let handler;
let calls;
const originalFetch = global.fetch;
global.fetch = async (input, init) => {
  const url = new URL(String(input));
  assert.equal(url.origin, 'https://riverchat.example');
  assert.equal(new Headers(init.headers).get('authorization'), 'Bearer test-token');
  calls.push({ path: url.pathname + url.search, signal: init.signal });
  return handler(url.pathname + url.search, init);
};
function response(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function mount() {
  return render(
    React.createElement(
      React.Fragment,
      null,
      React.createElement(Preview, { accountId: 'user-B' }),
      React.createElement('textarea', {
        'aria-label': 'Chat draft',
        defaultValue: 'keep this draft',
      }),
    ),
  );
}
async function openAndSelect() {
  fireEvent.click(screen.getByRole('button', { name: translations.com_ui_rc_preview_title }));
  const select = await screen.findByRole('combobox');
  fireEvent.change(select, { target: { value: account.id } });
  return select;
}
function nextGeneration() {
  act(() => {
    generation += 1;
    listeners.forEach((listener) => listener());
  });
}
afterEach(() => {
  cleanup();
  listeners.clear();
  generation = 1;
  handler = undefined;
  calls = [];
});
after(() => {
  global.fetch = originalFetch;
  dom.window.close();
});
calls = [];

test('selecting a list item confirms matching project and version while remaining a preview', async () => {
  handler = async (url) => {
    if (url === listPath) return response(200, listBody);
    if (url === contextPath) return response(200, contextBody);
    throw new Error(`Unexpected request ${url}`);
  };
  mount();
  const select = await openAndSelect();
  assert.ok(await screen.findByText(translations.com_ui_rc_preview_checked));
  assert.equal(select.value, account.id);
  assert.deepEqual(
    calls.map((call) => call.path),
    [listPath, contextPath],
  );
  assert.match(
    screen.getByText(translations.com_ui_rc_preview_note).textContent,
    /Preview only.*does not change your chat/i,
  );
  assert.equal(screen.getByRole('textbox', { name: 'Chat draft' }).value, 'keep this draft');
});

test('a 401 leaves the adjacent chat draft untouched and displays sign-in', async () => {
  handler = async (url) => {
    assert.equal(url, listPath);
    return response(401, { error: 'unauthorized' });
  };
  mount();
  const draft = screen.getByRole('textbox', { name: 'Chat draft' });
  fireEvent.change(draft, { target: { value: 'unsent draft remains' } });
  fireEvent.click(screen.getByRole('button', { name: translations.com_ui_rc_preview_title }));
  assert.ok(await screen.findByText(translations.com_ui_rc_preview_signin));
  assert.equal(draft.value, 'unsent draft remains');
  assert.equal(generation, 1);
  assert.equal(screen.queryByRole('combobox'), null);
});

test('project or version mismatch cannot be confirmed and requires a reload', async () => {
  for (const value of [
    { ...contextBody.value, projectId: 'P2' },
    { ...contextBody.value, version: 3 },
  ]) {
    handler = async (url) =>
      url === listPath ? response(200, listBody) : response(200, { ok: true, value });
    mount();
    await openAndSelect();
    await screen.findAllByText(translations.com_ui_rc_preview_conflict);
    assert.equal(screen.queryByText(translations.com_ui_rc_preview_checked), null);
    assert.equal(screen.queryByRole('combobox'), null);
    assert.ok(screen.getByRole('button', { name: translations.com_ui_leaf_retry }));
    cleanup();
    calls = [];
  }
});

test('generation change retires an in-flight list and ignores its delayed response', async () => {
  const old = deferred();
  handler = async (url) => {
    assert.equal(url, listPath);
    return old.promise;
  };
  mount();
  fireEvent.click(screen.getByRole('button', { name: translations.com_ui_rc_preview_title }));
  await waitFor(() => assert.equal(calls.length, 1));
  nextGeneration();
  assert.equal(calls[0].signal.aborted, true);
  await act(async () => {
    old.resolve(response(200, listBody));
    await old.promise;
  });
  assert.equal(screen.queryByRole('combobox'), null);
  assert.equal(screen.queryByText('Hillcrest · RC003'), null);
  assert.equal(screen.getByRole('textbox', { name: 'Chat draft' }).value, 'keep this draft');
});

test('late context from an old generation cannot confirm a new session selection', async () => {
  const old = deferred();
  let contextCalls = 0;
  handler = async (url) => {
    if (url === listPath) return response(200, listBody);
    assert.equal(url, contextPath);
    contextCalls += 1;
    return contextCalls === 1 ? old.promise : response(200, contextBody);
  };
  mount();
  await openAndSelect();
  await waitFor(() => assert.equal(contextCalls, 1));
  nextGeneration();
  assert.equal(calls[1].signal.aborted, true);
  await openAndSelect();
  assert.ok(await screen.findByText(translations.com_ui_rc_preview_checked));
  await act(async () => {
    old.resolve(response(409, { error: 'old conflict' }));
    await old.promise;
  });
  assert.ok(screen.getByText(translations.com_ui_rc_preview_checked));
  assert.equal(screen.queryByText(translations.com_ui_rc_preview_conflict), null);
  assert.equal(screen.getByRole('combobox').value, account.id);
  assert.equal(contextCalls, 2);
});

test('409 retires the selection and requires reload and a fresh selection', async () => {
  let contextCalls = 0;
  handler = async (url) => {
    if (url === listPath) return response(200, listBody);
    assert.equal(url, contextPath);
    contextCalls += 1;
    return contextCalls === 1 ? response(409, { error: 'conflict' }) : response(200, contextBody);
  };
  mount();
  await openAndSelect();
  await screen.findAllByText(translations.com_ui_rc_preview_conflict);
  assert.equal(screen.queryByRole('combobox'), null);
  assert.equal(screen.queryByText(translations.com_ui_rc_preview_checked), null);
  fireEvent.click(screen.getByRole('button', { name: translations.com_ui_leaf_retry }));
  const select = await screen.findByRole('combobox');
  assert.equal(select.value, '');
  assert.equal(contextCalls, 1);
  fireEvent.change(select, { target: { value: account.id } });
  assert.ok(await screen.findByText(translations.com_ui_rc_preview_checked));
  assert.deepEqual(
    calls.map((call) => call.path),
    [listPath, contextPath, listPath, contextPath],
  );
});

test('context denial clears previously displayed RC and retains draft', async () => {
  for (const status of [401, 403]) {
    handler = async (url) =>
      url === listPath ? response(200, listBody) : response(status, { error: 'denied' });
    mount();
    await openAndSelect();
    await screen.findByText(
      status === 401
        ? translations.com_ui_rc_preview_signin
        : translations.com_ui_rc_preview_denied,
    );
    assert.equal(screen.queryByRole('combobox'), null);
    assert.equal(screen.queryByText('Hillcrest · RC003'), null);
    assert.equal(screen.getByRole('textbox', { name: 'Chat draft' }).value, 'keep this draft');
    assert.ok(screen.getByRole('button', { name: translations.com_ui_leaf_retry }));
    cleanup();
    calls = [];
  }
});
