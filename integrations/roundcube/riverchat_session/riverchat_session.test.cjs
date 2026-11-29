const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const scriptPath = join(__dirname, 'riverchat_session.js');
const script = readFile(scriptPath, 'utf8');
const parentOrigin = 'https://riverchat.example.com';
const nonce = 'session-switch-12345678';
const storageKey = 'riverchat.roundcube.logout.pending';

test('FileX toolbar entry is registered for new messages, replies, and forwards', async () => {
  const source = await readFile(join(__dirname, 'riverchat_session.php'), 'utf8');
  assert.match(source, /in_array\(\$rcmail->action, \['compose', 'reply', 'forward'\], true\)/);
  assert.match(source, /'command'\s*=>\s*'riverchat-filex-attachment'/);
  assert.match(source, /'class'\s*=>\s*'filex-attachment'/);
  assert.match(source, /add_texts\('localization\/', true\)/);
  const english = await readFile(join(__dirname, 'localization/en_US.inc'), 'utf8');
  const simplifiedChinese = await readFile(join(__dirname, 'localization/zh_CN.inc'), 'utf8');
  const traditionalChinese = await readFile(join(__dirname, 'localization/zh_TW.inc'), 'utf8');
  assert.match(english, /attachfromfilex.*FileX/i);
  assert.match(simplifiedChinese, /attachfromfilex.*FileX/i);
  assert.match(traditionalChinese, /attachfromfilex.*FileX/i);
});

async function createPage(task, storedPending = null, { username = null, unsaved = false } = {}) {
  const messages = [];
  const handlers = new Map();
  const values = new Map();
  const channelMessages = [];
  const channelHandlers = [];
  const hiddenStyles = [];
  const document = {
    querySelector: (selector) =>
      selector === '#taskmenu .logout'
        ? { style: { setProperty: (...args) => hiddenStyles.push(args) } }
        : null,
  };
  if (storedPending) {
    values.set(storageKey, JSON.stringify(storedPending));
  }

  const parent = {
    postMessage: (message, origin) => messages.push({ message, origin }),
  };
  const window = {
    parent,
    sessionStorage: {
      getItem: (key) => values.get(key) ?? null,
      removeItem: (key) => values.delete(key),
      setItem: (key, value) => values.set(key, value),
    },
    addEventListener: (event, handler) => handlers.set(event, handler),
  };
  class MockBroadcastChannel {
    constructor() {
      this.onmessage = null;
      channelHandlers.push(this);
    }
    postMessage(message) {
      channelMessages.push(message);
    }
  }
  const rcmail = {
    env: {
      task,
      action: unsaved ? 'compose' : '',
      server_error: false,
      riverchat_session_username: username,
      riverchat_session_parent_origins: [parentOrigin],
    },
    cmp_hash: unsaved ? 'changed' : 'same',
    commandCalls: [],
    compose_field_hash: () => 'same',
    command: (command) => rcmail.commandCalls.push(command),
  };
  window.rcmail = rcmail;

  vm.runInNewContext(await script, {
    window,
    document,
    rcmail,
    Set,
    JSON,
    RegExp,
    BroadcastChannel: MockBroadcastChannel,
  });
  return {
    messages,
    hiddenStyles,
    channelMessages,
    channelHandlers,
    parent,
    rcmail,
    values,
    send(data, origin = parentOrigin, source = parent) {
      handlers.get('message')({ data, origin, source });
    },
  };
}

test('hides the logout button only after an allowlisted parent probes', async () => {
  const page = await createPage('mail');
  page.send({ type: 'riverchat:roundcube:probe' }, 'https://attacker.example');
  assert.deepEqual(page.hiddenStyles, []);
  page.send({ type: 'riverchat:roundcube:probe' });
  assert.deepEqual(page.hiddenStyles, [['display', 'none', 'important']]);
});

test('does not hide logout in a standalone Roundcube page', async () => {
  const window = { rcmail: {} };
  window.parent = window;
  let queried = false;
  vm.runInNewContext(await script, {
    window,
    document: {
      querySelector: () => {
        queried = true;
      },
    },
  });
  assert.equal(queried, false);
});

test('responds to probes only from the allowlisted parent window and origin', async () => {
  const page = await createPage('login');
  page.send({ type: 'riverchat:roundcube:probe' }, 'https://attacker.example');
  page.send({ type: 'riverchat:roundcube:probe' }, parentOrigin, {});
  assert.equal(page.messages.length, 0);

  page.send({ type: 'riverchat:roundcube:probe' });
  assert.deepEqual(JSON.parse(JSON.stringify(page.messages)), [
    {
      message: { type: 'riverchat:roundcube:ready', task: 'login', username: null },
      origin: parentOrigin,
    },
  ]);
});

test('reports the active Roundcube username to the allowlisted parent', async () => {
  const page = await createPage('mail', null, { username: 'alice@example.test' });
  page.send({ type: 'riverchat:roundcube:probe' });

  assert.deepEqual(JSON.parse(JSON.stringify(page.messages[0])), {
    message: {
      type: 'riverchat:roundcube:ready',
      task: 'mail',
      username: 'alice@example.test',
    },
    origin: parentOrigin,
  });
});

test('broadcasts mailbox identity and notifies RiverChat when another tab changes mailbox', async () => {
  const page = await createPage('mail', null, { username: 'alice@example.test' });
  assert.deepEqual(JSON.parse(JSON.stringify(page.channelMessages)), [
    { type: 'identity', username: 'alice@example.test' },
  ]);

  page.send({ type: 'riverchat:roundcube:probe' });
  page.channelHandlers[0].onmessage({
    data: { type: 'identity', username: 'bob@example.test' },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(page.messages.at(-1))), {
    message: { type: 'riverchat:roundcube:session-changed' },
    origin: parentOrigin,
  });
});

for (const task of ['addressbook', 'settings', 'login']) {
  test(`broadcasts the actual session identity on ${task}`, async () => {
    const username = task === 'login' ? null : 'alice@example.test';
    const page = await createPage(task, null, { username });
    assert.deepEqual(JSON.parse(JSON.stringify(page.channelMessages)), [
      { type: 'identity', username },
    ]);
  });
}

test('requests native CSRF-protected logout and persists a completion nonce', async () => {
  const page = await createPage('mail');
  page.send({ type: 'riverchat:roundcube:logout', nonce });

  assert.deepEqual(page.rcmail.commandCalls, ['logout']);
  assert.deepEqual(JSON.parse(page.values.get(storageKey)), { nonce, origin: parentOrigin });
  assert.equal(page.messages.length, 0);
});

test('asks RiverChat to confirm an unsaved draft before native logout', async () => {
  const page = await createPage('mail', null, { unsaved: true });
  page.send({ type: 'riverchat:roundcube:logout', nonce });

  assert.deepEqual(page.rcmail.commandCalls, []);
  assert.deepEqual(JSON.parse(JSON.stringify(page.messages)), [
    {
      message: { type: 'riverchat:roundcube:logout-confirmation-required', nonce },
      origin: parentOrigin,
    },
  ]);

  page.send({ type: 'riverchat:roundcube:logout-confirm', nonce });
  assert.deepEqual(page.rcmail.commandCalls, ['logout']);
  assert.equal(page.rcmail.compose_skip_unsavedcheck, true);
  assert.deepEqual(JSON.parse(page.values.get(storageKey)), { nonce, origin: parentOrigin });
});

test('confirms logout only after the Roundcube login page reloads', async () => {
  const page = await createPage('login', { nonce, origin: parentOrigin });

  assert.deepEqual(JSON.parse(JSON.stringify(page.messages)), [
    {
      message: { type: 'riverchat:roundcube:logout-complete', nonce },
      origin: parentOrigin,
    },
  ]);
  assert.equal(page.values.has(storageKey), false);
});

test('reports a failed logout if the reload is not the login page', async () => {
  const page = await createPage('settings', { nonce, origin: parentOrigin });

  assert.deepEqual(JSON.parse(JSON.stringify(page.messages)), [
    {
      message: { type: 'riverchat:roundcube:logout-failed', nonce },
      origin: parentOrigin,
    },
  ]);
  assert.equal(page.values.has(storageKey), false);
});
