const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const sourcePath = join(__dirname, 'riverchat_filex_attachment.php');
const parentOrigin = 'https://riverchat.example.com';

test('FileX attachment endpoint binds the request to authenticated Roundcube compose and exact parent origin', async () => {
  const source = await readFile(sourcePath, 'utf8');
  for (const contract of [
    "$_SESSION['user_id']",
    '$rcmail->session->check_auth() !== true',
    '!in_array($parentOrigin, $allowed, true)',
    'hash_equals($expected, $csrf)',
    "$_SESSION['compose_data_' . $body['_id']]",
    'MAX_FILE_BYTES = 26214400',
    'rcmail_action_mail_compose::save_attachment',
    "header('Cache-Control: no-store, private')",
  ])
    assert.ok(source.includes(contract), `missing attachment guard: ${contract}`);
  assert.ok(
    source.includes("!in_array($composeMode, ['none', 'reply', 'forward', 'draft', 'edit'], true)"),
  );
  assert.ok(source.includes('$hostMatches && $portMatches'));
  assert.ok(source.includes('$originPort === $defaultOriginPort'));
  assert.ok(
    source.includes(
      "rcmail_action_mail_attachment_upload::check_message_size(strlen($bytes), $body['_filex_mime'])",
    ),
  );
  assert.ok(source.includes("$rcmail->action !== 'plugin.riverchat_filex_attachment'"));
  const bridge = await readFile(join(__dirname, 'riverchat_filex_attachment.js'), 'utf8');
  assert.match(bridge, /form\.append\('_filex_data', payload\);/);
  assert.match(bridge, /rcmail\.env\.compose_id/);
  assert.match(bridge, /reply\('attached'\)/);
  assert.match(bridge, /rcmail\.url\('plugin\.riverchat_filex_attachment', \{ _id: composeId \}\)/);
  assert.doesNotMatch(bridge, /form\.append\('_action'/);
});

test('Roundcube FileX plugin is installed, registers its route, exposes CSRF, and adds compose actions', async () => {
  const plugin = await readFile(join(__dirname, 'riverchat_filex_attachment.php'), 'utf8');
  assert.match(plugin, /class riverchat_filex_attachment extends rcube_plugin/);
  assert.match(plugin, /\$this->register_action\(\s*'riverchat_filex_attachment'/);
  assert.match(plugin, /set_env\('riverchat_session_csrf_token', \$rcmail->get_request_token\(\)\)/);
  assert.match(plugin, /in_array\(\$rcmail->action, \['compose', 'reply', 'forward'\], true\)/);
  assert.match(plugin, /'command'\s*=>\s*'riverchat-filex-attachment'/);
  assert.match(plugin, /add_texts\('localization\/', true\)/);
  const english = await readFile(join(__dirname, 'localization/en_US.inc'), 'utf8');
  const simplifiedChinese = await readFile(join(__dirname, 'localization/zh_CN.inc'), 'utf8');
  const traditionalChinese = await readFile(join(__dirname, 'localization/zh_TW.inc'), 'utf8');
  assert.match(english, /attachfromfilex.*FileX/i);
  assert.match(simplifiedChinese, /attachfromfilex.*FileX/i);
  assert.match(traditionalChinese, /attachfromfilex.*FileX/i);
});

test('Roundcube compose bridge revalidates the origin and reports its current compose state', async () => {
  const source = await readFile(join(__dirname, 'riverchat_filex_attachment.js'), 'utf8');
  const windowHandlers = new Map();
  const messages = [];
  const parent = { postMessage: (message, origin) => messages.push({ message, origin }) };
  const bridgeWindow = {
    parent,
    rcmail: null,
    addEventListener: (name, callback) => windowHandlers.set(name, callback),
  };
  const rcmail = {
    env: {
      task: 'mail',
      action: 'compose',
      compose_id: 'compose-123',
      riverchat_session_parent_origins: [parentOrigin],
      riverchat_session_csrf_token: 'csrf-token-12345678',
    },
    addEventListener() {},
    register_command() {},
  };
  bridgeWindow.rcmail = rcmail;
  vm.runInNewContext(source, {
    window: bridgeWindow,
    parent,
    document: { addEventListener() {} },
    rcmail,
    Set,
    ArrayBuffer,
    Uint8Array,
    FormData,
    btoa,
    fetch() {
      throw new Error('probe must not upload');
    },
  });
  const handler = windowHandlers.get('message');
  const attacker = { postMessage: () => assert.fail('must not answer an untrusted frame') };
  handler({
    source: attacker,
    origin: 'https://attacker.example',
    data: { type: 'riverchat:roundcube:probe' },
  });
  assert.equal(messages.length, 0);
  handler({
    source: parent,
    origin: parentOrigin,
    data: { type: 'riverchat:roundcube:probe' },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(messages)), [
    {
      message: { type: 'riverchat:roundcube:compose-state', action: 'compose' },
      origin: parentOrigin,
    },
  ]);
});

test('Roundcube bridge opens the FileX picker for reply and forward actions', async () => {
  const source = await readFile(join(__dirname, 'riverchat_filex_attachment.js'), 'utf8');
  for (const action of ['reply', 'forward']) {
    const windowHandlers = new Map();
    const messages = [];
    const parent = { postMessage: (message, origin) => messages.push({ message, origin }) };
    const rcmail = {
      env: {
        task: 'mail',
        action,
        compose_id: `compose-${action}`,
        riverchat_session_parent_origins: [parentOrigin],
        riverchat_session_csrf_token: 'csrf-token-12345678',
      },
      addEventListener() {},
      register_command() {},
    };
    const bridgeWindow = {
      parent,
      rcmail,
      addEventListener: (name, callback) => windowHandlers.set(name, callback),
    };
    vm.runInNewContext(source, {
      window: bridgeWindow,
      parent,
      document: { addEventListener() {} },
      rcmail,
      Set,
      ArrayBuffer,
      Uint8Array,
      FormData,
      btoa,
      fetch() {
        throw new Error('opening the picker must not upload');
      },
    });
    windowHandlers.get('message')({
      source: parent,
      origin: parentOrigin,
      data: { type: 'riverchat:roundcube:probe' },
    });
    windowHandlers.get('message')({
      source: parent,
      origin: parentOrigin,
      data: { type: 'riverchat:roundcube:filex-picker' },
    });
    assert.deepEqual(JSON.parse(JSON.stringify(messages.map(({ message }) => message))), [
      { type: 'riverchat:roundcube:compose-state', action },
      { type: 'riverchat:roundcube:filex-picker' },
    ]);
  }
});

test('Roundcube compose bridge posts attachment bytes with CSRF and compose id then renders the receipt', async () => {
  const source = await readFile(join(__dirname, 'riverchat_filex_attachment.js'), 'utf8');
  const windowHandlers = new Map();
  const messages = [];
  const requests = [];
  const rendered = [];
  const parent = { postMessage: (message, origin) => messages.push({ message, origin }) };
  const bridgeWindow = {
    parent,
    rcmail: null,
    addEventListener: (name, callback) => windowHandlers.set(name, callback),
  };
  const rcmail = {
    env: {
      task: 'mail',
      action: 'compose',
      compose_id: 'compose-123',
      riverchat_session_parent_origins: [parentOrigin],
      riverchat_session_csrf_token: 'csrf-token-12345678',
    },
    addEventListener() {},
    register_command() {},
    url(action, args) {
      return `/?_task=mail&_action=${action}&_id=${args._id}`;
    },
    add2attachment_list: (...args) => rendered.push(args),
  };
  bridgeWindow.rcmail = rcmail;
  vm.runInNewContext(source, {
    window: bridgeWindow,
    parent,
    document: { addEventListener() {} },
    rcmail,
    Set,
    ArrayBuffer,
    Uint8Array,
    FormData,
    btoa,
    fetch: async (url, options) => {
      requests.push({ url, options });
      return {
        ok: true,
        json: async () => ({
          attachment: {
            id: 'rcmfile42',
            name: 'report.pdf',
            mimetype: 'application/pdf',
            classname: 'pdf',
            html: '<a>report.pdf</a>',
          },
        }),
      };
    },
  });
  const handler = windowHandlers.get('message');
  handler({ source: parent, origin: parentOrigin, data: { type: 'riverchat:roundcube:probe' } });
  const bytes = new Uint8Array([0x52, 0x43]);
  handler({
    source: parent,
    origin: parentOrigin,
    data: {
      type: 'riverchat:roundcube:attach-bytes',
      name: 'report.pdf',
      mimeType: 'application/pdf',
      bytes: bytes.buffer,
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests.length, 1);
  assert.equal(
    requests[0].url,
    '/?_task=mail&_action=plugin.riverchat_filex_attachment&_id=compose-123',
  );
  assert.equal(requests[0].options.method, 'POST');
  assert.equal(requests[0].options.headers['X-Roundcube-Request'], 'csrf-token-12345678');
  assert.equal(requests[0].options.headers['X-RiverChat-Parent-Origin'], parentOrigin);
  const formFields = Array.from(requests[0].options.body.entries());
  assert.deepEqual(formFields, [
    ['_id', 'compose-123'],
    ['_filex_name', 'report.pdf'],
    ['_filex_mime', 'application/pdf'],
    ['_filex_data', 'UkM='],
  ]);
  assert.equal(rendered.length, 1);
  assert.equal(rendered[0][0], 'rcmfile42');
  assert.equal(rendered[0][1].name, 'report.pdf');
  assert.equal(rendered[0][1].complete, true);
  assert.equal(messages.at(-1).message.task, 'attached');
});

test('Roundcube image packages the attachment plugin and its browser bridge', async () => {
  const dockerfile = await readFile(join(__dirname, '..', 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /COPY riverchat_session \/var\/www\/html\/plugins\/riverchat_session/);
  assert.match(dockerfile, /COPY riverchat_filex_attachment \/var\/www\/html\/plugins\/riverchat_filex_attachment/);
  const plugin = await readFile(join(__dirname, 'riverchat_filex_attachment.php'), 'utf8');
  assert.match(plugin, /register_action\(/);
  assert.match(plugin, /riverchat_filex_attachment/);
  const bootCheck = await readFile(join(__dirname, '..', 'riverchat_identity', 'boot-check.php'), 'utf8');
  assert.match(bootCheck, /'riverchat_filex_attachment'/);
  assert.match(bootCheck, /riverchat_filex_attachment\.js/);
  assert.match(bootCheck, /riverchat_filex_attachment\.php/);
  const template = await readFile(
    join(__dirname, '..', '..', '..', '..', 'skins', 'elastic', 'templates', 'compose.html'),
    'utf8',
  ).catch(() => '');
  if (template) assert.match(template, /compose-toolbar/);
});
