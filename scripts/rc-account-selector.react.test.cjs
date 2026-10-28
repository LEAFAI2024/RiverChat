const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const Module = require('node:module');

// Use an existing dependency tree supplied by the operator; never install one here.
const root = process.env.RC_UI_TEST_NODE_MODULES;
if (!root || !path.isAbsolute(root)) throw new Error('RC_UI_TEST_NODE_MODULES is required');
const fromRoot = (name) => require(path.join(root, name));
const { JSDOM } = fromRoot('jsdom');
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
global.window = dom.window;
global.document = dom.window.document;
global.navigator = dom.window.navigator;
global.HTMLElement = dom.window.HTMLElement;
global.MutationObserver = dom.window.MutationObserver;
global.IS_REACT_ACT_ENVIRONMENT = true;
const React = fromRoot('react');
const { render, screen, fireEvent, cleanup } = fromRoot('@testing-library/react');
const ts = fromRoot('typescript');

function compile(file, dependencies = {}) {
  const text = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const output = ts.transpileModule(text, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.ReactJSX,
    },
    reportDiagnostics: true,
  });
  assert.equal((output.diagnostics || []).length, 0);
  const mod = new Module(path.join(root, '__rc_ui_fixture__.cjs'), module);
  mod.filename = path.join(root, '__rc_ui_fixture__.cjs');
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
const { RcAccountSelector } = compile('client/src/components/Leaf/RcAccountSelector.tsx', {
  './rcAccountChoice': choices,
});
const labels = {
  title: 'RC',
  placeholder: 'Choose',
  empty: 'No RC',
  retry: 'Retry',
  loading: 'Loading',
  unauthenticated: 'Sign in',
  forbidden: 'Denied',
  unavailable: 'Unavailable',
  conflict: 'Changed',
  selectionUnavailable: 'Select again',
};
const rc = { id: 'RC003', projectId: 'P1', projectName: 'Hillcrest', version: 2 };
const session = { accountId: 'user-1', generation: 1 };
const ready = { status: 'ready', session, accounts: [rc] };
const noop = () => {};
afterEach(cleanup);

test('empty and error states remain distinct', () => {
  const props = {
    selection: null,
    currentSession: session,
    labels,
    onSelect: noop,
    onRetry: noop,
    onSelectionValidityChange: noop,
  };
  const view = render(
    React.createElement(RcAccountSelector, {
      ...props,
      state: { status: 'ready', session, accounts: [] },
    }),
  );
  assert.equal(screen.getByRole('status').textContent, 'No RC');
  for (const status of ['unauthenticated', 'forbidden', 'unavailable', 'conflict']) {
    view.rerender(React.createElement(RcAccountSelector, { ...props, state: { status } }));
    assert.match(screen.getByRole('alert').textContent, new RegExp(labels[status]));
  }
});

test('retry restores focus only when the user has not moved it', () => {
  const props = {
    selection: null,
    currentSession: session,
    labels,
    onSelect: noop,
    onRetry: noop,
    onSelectionValidityChange: noop,
  };
  const view = render(
    React.createElement(
      'div',
      null,
      React.createElement(RcAccountSelector, { ...props, state: { status: 'conflict' } }),
      React.createElement('button', null, 'Other'),
    ),
  );
  fireEvent.click(screen.getByText('Retry'));
  view.rerender(
    React.createElement(
      'div',
      null,
      React.createElement(RcAccountSelector, { ...props, state: { status: 'loading' } }),
      React.createElement('button', null, 'Other'),
    ),
  );
  assert.ok(
    document.activeElement === screen.getByRole('status'),
    'focus should move to loading status',
  );
  screen.getByText('Other').focus();
  view.rerender(
    React.createElement(
      'div',
      null,
      React.createElement(RcAccountSelector, { ...props, state: ready }),
      React.createElement('button', null, 'Other'),
    ),
  );
  assert.ok(
    document.activeElement === screen.getByText('Other'),
    'user-moved focus should be retained',
  );
});

test('retry returns focus to the RC selector when the user stays in the retry flow', () => {
  const props = {
    selection: null,
    currentSession: session,
    labels,
    onSelect: noop,
    onRetry: noop,
    onSelectionValidityChange: noop,
  };
  const view = render(
    React.createElement(RcAccountSelector, { ...props, state: { status: 'unavailable' } }),
  );
  fireEvent.click(screen.getByText('Retry'));
  view.rerender(React.createElement(RcAccountSelector, { ...props, state: { status: 'loading' } }));
  view.rerender(React.createElement(RcAccountSelector, { ...props, state: ready }));
  assert.ok(
    document.activeElement === screen.getByLabelText('RC'),
    'focus should return to the selector',
  );
});

test('host synchronously blocks stale selection and retains draft across conflict', () => {
  const sent = [];
  function Host() {
    const [state, setState] = React.useState(ready);
    const [selection, setSelection] = React.useState({
      rcId: rc.id,
      assignmentVersion: rc.version,
      session,
    });
    const [draft, setDraft] = React.useState('keep this input');
    return React.createElement(
      React.Fragment,
      null,
      React.createElement(RcAccountSelector, {
        state,
        selection,
        currentSession: session,
        labels,
        onSelect: setSelection,
        onRetry: () => setState({ status: 'ready', session, accounts: [{ ...rc, version: 3 }] }),
        onSelectionValidityChange: noop,
      }),
      React.createElement('textarea', {
        'aria-label': 'Draft',
        value: draft,
        onChange: (e) => setDraft(e.target.value),
      }),
      React.createElement(
        'button',
        { onClick: () => setState({ status: 'conflict' }) },
        'Conflict',
      ),
      React.createElement(
        'button',
        {
          onClick: () => {
            if (choices.isRcSelectionValid(state, selection, session)) sent.push(draft);
          },
        },
        'Send',
      ),
    );
  }
  render(React.createElement(Host));
  fireEvent.click(screen.getByText('Conflict'));
  fireEvent.click(screen.getByText('Send'));
  fireEvent.click(screen.getByText('Retry'));
  fireEvent.click(screen.getByText('Send'));
  assert.deepEqual(sent, []);
  assert.equal(screen.getByLabelText('Draft').value, 'keep this input');
  assert.equal(screen.getByText('Select again').getAttribute('role'), 'alert');
  fireEvent.change(screen.getByLabelText('RC'), { target: { value: 'RC003' } });
  fireEvent.click(screen.getByText('Send'));
  assert.deepEqual(sent, ['keep this input']);
});

test('a changed session invalidates the selection and hides the stale list', () => {
  const selected = { rcId: rc.id, assignmentVersion: rc.version, session };
  const props = {
    state: ready,
    selection: selected,
    currentSession: session,
    labels,
    onSelect: noop,
    onRetry: noop,
    onSelectionValidityChange: noop,
  };
  const view = render(React.createElement(RcAccountSelector, props));
  assert.equal(screen.getByLabelText('RC').value, rc.id);
  view.rerender(
    React.createElement(RcAccountSelector, {
      ...props,
      currentSession: { ...session, generation: 2 },
    }),
  );
  assert.equal(screen.queryByLabelText('RC'), null);
  assert.equal(screen.queryByText('Hillcrest · RC003'), null);
  assert.equal(screen.getByText('Select again').getAttribute('role'), 'alert');
});

test('a locked session hides even an empty stale list', () => {
  const props = {
    state: { status: 'ready', session, accounts: [] },
    selection: null,
    currentSession: null,
    labels,
    onSelect: noop,
    onRetry: noop,
    onSelectionValidityChange: noop,
  };
  render(React.createElement(RcAccountSelector, props));
  assert.equal(screen.queryByText('No RC'), null);
  assert.equal(screen.getByText('Select again').getAttribute('role'), 'alert');
});
