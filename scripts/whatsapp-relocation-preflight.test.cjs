'use strict';

/** Pure synthetic invariant/source-contract tests; NOT PostgreSQL, store or relocation proof. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const preflight = require('./whatsapp-relocation-preflight.cjs');
const source = (name) =>
  fs.readFileSync(path.join(__dirname, '../packages/api/src/leaf/whatsapp', name), 'utf8');

const windowsStore = 'C:\\synthetic-private-owner\\store';
const fixture = () => ({
  accounts: [
    {
      tenant_id: 'synthetic-tenant',
      river_user_id: 'synthetic-user',
      account_id: '11111111-1111-4111-8111-111111111111',
      source_account_ref: windowsStore,
      canonical_source_ref: `${windowsStore}\\wacli.db`.toLowerCase(),
    },
  ],
  connections: [
    {
      tenant_id: 'synthetic-tenant',
      river_user_id: 'synthetic-user',
      account_id: '11111111-1111-4111-8111-111111111111',
      store_path: windowsStore,
      registered: false,
      authenticated: true,
      desired_running: false,
      phase: 'stopped',
      lease_present: false,
      lease_until_present: false,
      lease_active: false,
    },
  ],
  uploads: [],
});
const binding = () => ({
  tenantId: 'synthetic-tenant',
  riverUserId: 'synthetic-user',
  accountId: '11111111-1111-4111-8111-111111111111',
  label: 'synthetic-label',
  storePath: windowsStore,
  timeZone: 'UTC',
});

test('path classifications never print the input; ambiguous and relative paths fail', () => {
  assert.equal(preflight.classifyPath(windowsStore), 'windows-drive');
  assert.equal(preflight.classifyPath('\\\\host\\share\\store'), 'windows-unc');
  assert.equal(preflight.classifyPath('/srv/private/store'), 'posix');
  for (const value of [undefined, null, '', 'relative/store', 'C:store', '/x\0y', ' /srv/store'])
    assert.throws(() => preflight.classifyPath(value));
});

test('configuration has no inherited PG/store/pin defaults and does not disclose secrets', async () => {
  const env = {
    LEAF_DATABASE_URL: 'postgresql://private:secret@example.invalid/private',
    LEAF_WHATSAPP_EXECUTABLE_PATH: '/srv/private/wacli',
    LEAF_WHATSAPP_EXECUTABLE_SHA256: 'a'.repeat(64),
    LEAF_WHATSAPP_STORE_ROOT: '/srv/private/stores',
    LEAF_WHATSAPP_UPLOAD_ROOT: '/srv/private/uploads',
  };
  assert.doesNotThrow(() => preflight.validateConfig(env, 'linux'));
  for (const key of Object.keys(env)) {
    const incomplete = { ...env };
    delete incomplete[key];
    assert.throws(() => preflight.validateConfig(incomplete, 'linux'));
  }
  assert.throws(() =>
    preflight.validateConfig({ ...env, LEAF_DATABASE_URL: 'https://example.invalid/db' }, 'linux'),
  );
  const result = await preflight.main(['--target-platform=linux'], {
    LEAF_DATABASE_URL: env.LEAF_DATABASE_URL,
  });
  assert.equal(result.inventory_complete, false);
  assert.equal(result.write_allowed, false);
  assert.equal(result.error_code, 'MISSING_CONFIGURATION');
  assert.doesNotMatch(JSON.stringify(result), /secret|private|example\.invalid/);
  assert.equal(
    (await preflight.main(['--anything=private-secret'], {})).error_code,
    'TARGET_PLATFORM_REQUIRED',
  );
});

test('operator bindings follow strict source schema and reject missing/duplicate paths', () => {
  assert.deepEqual(preflight.parseBindings(undefined), []);
  assert.equal(preflight.parseBindings(JSON.stringify([binding()])).length, 1);
  for (const key of Object.keys(binding())) {
    const incomplete = binding();
    delete incomplete[key];
    assert.throws(() => preflight.parseBindings(JSON.stringify([incomplete])));
  }
  assert.throws(() => preflight.parseBindings(JSON.stringify([{ ...binding(), extra: true }])));
  assert.throws(() =>
    preflight.parseBindings(JSON.stringify([{ ...binding(), timeZone: 'not-a-zone' }])),
  );
  assert.throws(() => preflight.parseBindings(JSON.stringify([binding(), binding()])));
  assert.throws(() => preflight.parseBindings('not JSON'));
});

test('PG mandatory columns are actual bootstrap columns, with no missing-field fallback', () => {
  const files = {
    connections: 'connectionRegistry.ts',
    accounts: 'store.ts',
    uploads: 'uploads.ts',
  };
  const columns = [];
  for (const [table, names] of Object.entries(preflight.REQUIRED_COLUMNS)) {
    const text = source(files[table]);
    for (const name of names) {
      assert.match(text, new RegExp(`\\b${name}\\s+(?:text|uuid|boolean|timestamptz)\\b`));
      columns.push({ table_name: table, column_name: name });
    }
  }
  assert.doesNotThrow(() => preflight.validateColumns(columns));
  for (let index = 0; index < columns.length; index++)
    assert.throws(
      () => preflight.validateColumns(columns.filter((_, position) => position !== index)),
      { code: 'PG_SCHEMA_INCOMPLETE' },
    );
});

test('SQLite unverified fields track actual capture and media source contracts', () => {
  const text = source('source.ts');
  const capture = text.match(/const requiredColumns = \[([\s\S]*?)\];/);
  assert.ok(capture);
  const captureNames = [...capture[1].matchAll(/'([a-z_]+)'/g)].map((match) => match[1]);
  assert.deepEqual(preflight.SQLITE_COLUMNS.messages.slice(0, captureNames.length), captureNames);
  for (const name of ['local_path', 'file_sha256', 'file_length'])
    assert.match(source('media.ts'), new RegExp(`'${name}'`));
  assert.deepEqual(preflight.SQLITE_COLUMNS.message_payload_purges, ['chat_jid', 'msg_id']);
});

test('SQL is SELECT/transaction control only, with forced read-only and bounded inventory', () => {
  assert.match(preflight.SQL.begin, /REPEATABLE READ READ ONLY$/);
  for (const sql of Object.values(preflight.SQL)) {
    assert.doesNotMatch(sql, /\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE|COPY|CALL)\b/i);
    assert.doesNotMatch(sql, /pg_(?:try_)?advisory_(?:xact_)?lock\s*\(/i);
  }
  for (const table of ['accounts', 'connections', 'uploads'])
    assert.match(preflight.SQL[table], /LIMIT 10001$/);
  assert.match(preflight.SQL.locks, /pg_locks/);
  assert.match(preflight.SQL.locks, /hashtextextended\(k,0\)/);
  assert.doesNotMatch(
    Object.values(preflight.SQL).join('\n'),
    /\b(?:label|qr_code|payload|filename|chat_id)\b/,
  );
});

test('cross-platform translations and exact source identity mismatches block', () => {
  const inventory = preflight.summarizeReferences(fixture(), [binding()], 'linux');
  assert.ok(inventory.blockers.has('UNSUPPORTED_PATH_TRANSLATION'));
  assert.ok(inventory.counts.unsupportedTranslations > 0);
  const data = fixture();
  data.connections[0].store_path = 'C:\\other-private-store';
  assert.ok(
    preflight.summarizeReferences(data, [], 'win32').blockers.has('SOURCE_IDENTITY_MISMATCH'),
  );
  data.accounts[0].canonical_source_ref = null;
  assert.ok(
    preflight.summarizeReferences(data, [], 'win32').blockers.has('CANONICAL_SOURCE_UNCLAIMED'),
  );
  delete data.accounts[0].source_account_ref;
  assert.throws(() => preflight.summarizeReferences(data, [], 'win32'));
});

test('running phases, desired restart, stale leases and active leases are blockers', () => {
  for (const patch of [
    { phase: 'connected' },
    { phase: 'pairing' },
    { phase: 'reconnecting' },
    { desired_running: true },
    { lease_present: true, lease_until_present: true },
    { lease_present: true, lease_until_present: true, lease_active: true },
  ]) {
    const data = fixture();
    Object.assign(data.connections[0], patch);
    assert.ok(
      preflight.summarizeReferences(data, [], 'win32').blockers.has('RECEIVER_OR_LEASE_REFERENCES'),
    );
  }
  const data = fixture();
  data.connections[0].lease_until_present = true;
  assert.ok(preflight.summarizeReferences(data, [], 'win32').blockers.has('INCONSISTENT_LEASE'));
  delete data.connections[0].lease_active;
  assert.throws(() => preflight.summarizeReferences(data, [], 'win32'));
  data.connections[0].lease_active = false;
  data.connections[0].phase = 'invented-phase';
  assert.throws(() => preflight.summarizeReferences(data, [], 'win32'));
});

test('all upload states retain migration references, including expired records', () => {
  for (const state of ['receiving', 'ready', 'bound', 'deleting']) {
    const data = fixture();
    data.uploads.push({
      tenant_id: 'synthetic-tenant',
      river_user_id: 'synthetic-user',
      account_id: data.accounts[0].account_id,
      upload_id: '22222222-2222-4222-8222-222222222222',
      source_account_ref: windowsStore,
      staging_root: 'C:\\private-uploads',
      state,
      unexpired: false,
    });
    const inventory = preflight.summarizeReferences(data, [], 'win32');
    assert.equal(inventory.counts.uploadStates[state], 1);
    assert.ok(inventory.blockers.has('UPLOAD_PATH_REFERENCES_REQUIRE_MIGRATION'));
    data.uploads[0].source_account_ref = 'C:\\wrong-store';
    assert.ok(
      preflight.summarizeReferences(data, [], 'win32').blockers.has('UPLOAD_ACCOUNT_MISMATCH'),
    );
    delete data.uploads[0].unexpired;
    assert.throws(() => preflight.summarizeReferences(data, [], 'win32'));
  }
});

test('receiver lock keys match actual registry; lock counts block but are not quiescence proof', () => {
  assert.deepEqual(preflight.receiverKeys([windowsStore]), [
    JSON.stringify(['leaf_whatsapp.receiver', windowsStore.toLowerCase()]),
  ]);
  assert.match(
    source('connectionRegistry.ts'),
    /JSON\.stringify\(\['leaf_whatsapp\.receiver', path\]\)/,
  );
  const inventory = preflight.summarizeReferences(fixture(), [binding()], 'win32');
  const result = preflight.report(inventory, { counts: { inspectedStores: 1 } }, 1, 'win32');
  assert.ok(result.blockers.includes('RECEIVER_ADVISORY_LOCK_HELD'));
  assert.ok(result.blockers.includes('EXTERNAL_RECEIVER_QUIESCENCE_UNVERIFIED'));
  assert.ok(result.blockers.includes('SQLITE_SCHEMA_AND_MEDIA_PATHS_UNVERIFIED'));
  assert.equal(result.success, false);
  assert.equal(result.inventory_complete, true);
  assert.equal(result.relocation_allowed, false);
  assert.equal(result.write_allowed, false);
  assert.doesNotMatch(
    JSON.stringify(result),
    /synthetic-tenant|synthetic-user|synthetic-label|11111111|private-owner|store\\\\/,
  );
  assert.throws(() => preflight.report(inventory, { counts: {} }, undefined, 'win32'));
});

test('tool has no process/runtime import, SQLite open or filesystem mutation path', () => {
  const text = fs.readFileSync(path.join(__dirname, 'whatsapp-relocation-preflight.cjs'), 'utf8');
  assert.doesNotMatch(text, /require\(['"](?:node:)?(?:child_process|sqlite)['"]\)/);
  assert.doesNotMatch(text, /createLeafRuntime|WhatsAppStore|\.bootstrap\s*\(/);
  assert.doesNotMatch(
    text,
    /fs\.(?:writeFile|appendFile|mkdir|unlink|rm|rename|chmod|chown|copyFile|truncate)\s*\(/,
  );
  assert.match(text, /constants\.O_RDONLY \| constants\.O_NOFOLLOW/);
  assert.match(text, /WINDOWS_ACL_OWNERSHIP_UNVERIFIED/);
  assert.match(text, /default_transaction_read_only=on/);
  assert.match(text, /finishPostgresClient\(\s*client,/);
});

test('PostgreSQL failures remain fail-closed without masking operation or close errors', async () => {
  const operationError = new Error('query failed');
  const operationClient = { end: async () => {} };
  await assert.rejects(
    preflight.finishPostgresClient(
      operationClient,
      async () => {
        throw operationError;
      },
      () => true,
    ),
    (error) => error.code === 'PG_CONNECTION_FAILED' && error.cause === operationError,
  );

  const closeError = new Error('client close failed');
  await assert.rejects(
    preflight.finishPostgresClient(
      {
        end: async () => {
          throw closeError;
        },
      },
      async () => 'report',
      () => false,
    ),
    (error) => error === closeError,
  );

  await assert.rejects(
    preflight.finishPostgresClient(
      {
        end: async () => {
          throw closeError;
        },
      },
      async () => {
        throw operationError;
      },
      () => false,
    ),
    (error) =>
      error instanceof AggregateError &&
      error.errors.length === 2 &&
      error.errors[0] === operationError &&
      error.errors[1] === closeError,
  );

  assert.equal(
    await preflight.finishPostgresClient(
      { end: async () => {} },
      async () => 'report',
      () => false,
    ),
    'report',
  );
});
