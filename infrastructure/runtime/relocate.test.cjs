'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const {
  assertDockerWritersStopped,
  assertNoRedirectedAncestors,
  assertSourceWithinRoots,
  checkedAccounts,
  mappedMediaPath,
  copyVerified,
  relocateSQLite,
  run,
  validatePlan,
} = require('./relocate.cjs');

const id = '00000000-0000-4000-8000-000000000001';
const containerId = 'a'.repeat(64);
const noReparse = () => new Set();

function tempRoot(t, prefix) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function accountRow(source, overrides = {}) {
  return {
    account_id: id,
    river_user_id: 'test-user',
    tenant_id: 'test-tenant',
    source_store_path: source,
    ...overrides,
  };
}

function makePlan(root, transactionId = id) {
  const approved = path.join(root, 'approved');
  const accountSource = path.join(approved, 'accounts', 'account-1');
  const uploadSource = path.join(approved, 'uploads');
  const formal = path.join(root, 'data', 'runtime');
  const privateRoot = path.join(root, 'private');
  fs.mkdirSync(path.join(accountSource, 'media'), { recursive: true });
  fs.mkdirSync(uploadSource, { recursive: true });
  fs.mkdirSync(formal, { recursive: true });
  fs.mkdirSync(privateRoot, { recursive: true });
  fs.writeFileSync(path.join(accountSource, 'media', 'photo.jpg'), 'fixture media');
  const session = new DatabaseSync(path.join(accountSource, 'session.db'));
  session.exec('CREATE TABLE session (id TEXT PRIMARY KEY)');
  session.close();
  const db = new DatabaseSync(path.join(accountSource, 'wacli.db'));
  db.exec('CREATE TABLE messages(local_path TEXT,file_length INTEGER,file_sha256 BLOB)');
  const mediaPath = path.join(accountSource, 'media', 'photo.jpg');
  const mediaBytes = fs.readFileSync(mediaPath);
  db.prepare('INSERT INTO messages VALUES (?,?,?)').run(
    mediaPath,
    mediaBytes.length,
    createHash('sha256').update(mediaBytes).digest(),
  );
  db.close();
  fs.writeFileSync(path.join(uploadSource, 'upload.bin'), 'upload bytes');
  return {
    plan: {
      format_version: 1,
      tenant_id: 'test-tenant',
      approved_source_roots: [approved],
      target_host_root: formal,
      accounts: [accountRow(accountSource)],
      source_upload_root: uploadSource,
      external_media_roots: [],
    },
    formal,
    privateRoot,
    accountSource,
    uploadSource,
    transactionId,
  };
}

function runDependencies(fixture, overrides = {}) {
  return {
    platform: 'win32',
    repoRoot: path.dirname(fixture.formal),
    formalRoot: fixture.formal,
    privateRoot: fixture.privateRoot,
    idFactory: () => fixture.transactionId,
    writerCheck: () => {},
    moveDirectory: (source, destination) => fs.renameSync(source, destination),
    inspectReparse: noReparse,
    ...overrides,
  };
}

function fakeDocker(containers) {
  const ids = containers.map((container) => container.Id).join('\n');
  return (command, args) => {
    assert.equal(command, 'docker');
    if (args[0] === 'ps') return ids ? `${ids}\n` : '';
    if (args[0] === 'inspect') return JSON.stringify(containers);
    throw Error('unexpected docker command');
  };
}

function dockerContainer({ state = 'running', mounts = [] } = {}) {
  return {
    Id: containerId,
    State: { Status: state },
    Mounts: mounts,
  };
}

test('account mapping requires an explicit approved source root and rejects duplicates', (t) => {
  const root = tempRoot(t, 'riverchat-account-');
  const approved = path.join(root, 'approved');
  const source = path.join(approved, 'account');
  fs.mkdirSync(source, { recursive: true });
  const input = accountRow(source);
  const [row] = checkedAccounts([input], [approved], noReparse);
  assert.equal(row.target_store_path, `/app/data/whatsapp/${id}`);
  assert.equal(row.river_user_id, input.river_user_id);
  assert.throws(() => checkedAccounts([input]), /SOURCE_ROOTS_REQUIRED/);
  assert.throws(() => checkedAccounts([input, input], [approved], noReparse), /CONFLICT/);
  assert.throws(
    () => checkedAccounts([{ ...input, source_store_path: '' }], [approved], noReparse),
    /INVALID/,
  );
  assert.throws(
    () => checkedAccounts([accountRow(path.join(root, 'outside'))], [approved], noReparse),
    /OUTSIDE_APPROVED_ROOT/,
  );
  assert.throws(
    () => assertSourceWithinRoots(path.join(root, 'outside'), [approved], undefined, noReparse),
    /OUTSIDE/,
  );
});

test('relocation plan refuses absent roots and source paths outside approved roots', (t) => {
  const root = tempRoot(t, 'riverchat-plan-');
  const { plan } = makePlan(root);
  assert.equal(validatePlan(plan, { inspectReparse: noReparse }).accounts.length, 1);
  const { approved_source_roots: ignored, ...unbounded } = plan;
  assert.ok(ignored.length);
  assert.throws(
    () => validatePlan(unbounded, { inspectReparse: noReparse }),
    /SOURCE_ROOTS_REQUIRED/,
  );
  assert.throws(
    () =>
      validatePlan(
        {
          ...plan,
          accounts: [accountRow(path.join(root, 'unapproved'))],
        },
        { inspectReparse: noReparse },
      ),
    /OUTSIDE_APPROVED_ROOT/,
  );
});

test('media references outside the recorded store cannot be rewritten', (t) => {
  const root = tempRoot(t, 'riverchat-media-path-');
  const source = path.join(root, 'source');
  fs.mkdirSync(source);
  assert.equal(
    mappedMediaPath(source, '/app/data/store', path.join(source, 'media', 'photo.jpg')),
    '/app/data/store/media/photo.jpg',
  );
  assert.throws(
    () => mappedMediaPath(source, '/app/data/store', path.join(root, 'outside.jpg')),
    /OUTSIDE/,
  );
});

test('verified copy preserves bytes and refuses existing targets', (t) => {
  const root = tempRoot(t, 'riverchat-copy-');
  const source = path.join(root, 'source');
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'file'), 'preserved bytes');
  const target = path.join(root, 'target');
  assert.equal(copyVerified(source, target, { inspectReparse: noReparse }).length, 1);
  assert.equal(fs.readFileSync(path.join(target, 'file'), 'utf8'), 'preserved bytes');
  assert.throws(
    () => copyVerified(source, target, { inspectReparse: noReparse }),
    /DESTINATION_EXISTS/,
  );
});

test('production-default reparse inspector validates a real temporary path', (t) => {
  const root = tempRoot(t, 'riverchat-default-reparse-');
  assert.doesNotThrow(() => assertNoRedirectedAncestors(root));
});

test('destination reparse ancestor is rejected before copy writes any target', (t) => {
  const root = tempRoot(t, 'riverchat-reparse-');
  const source = path.join(root, 'source');
  const redirected = path.join(root, 'redirected');
  fs.mkdirSync(source);
  fs.mkdirSync(redirected);
  fs.writeFileSync(path.join(source, 'payload'), 'must remain untouched');
  const destination = path.join(redirected, 'target');
  const inspectReparse = (_existing) => new Set([path.resolve(redirected).toLowerCase()]);
  assert.throws(() => copyVerified(source, destination, { inspectReparse }), /REPARSE_PATH_DENIED/);
  assert.equal(fs.existsSync(destination), false);
  assert.equal(fs.readFileSync(path.join(source, 'payload'), 'utf8'), 'must remain untouched');
});

test('a regular file named .send.sock is rejected and never omitted as a socket', (t) => {
  const root = tempRoot(t, 'riverchat-ipc-data-');
  const source = path.join(root, 'source');
  fs.mkdirSync(source);
  const socketName = path.join(source, '.send.sock');
  fs.writeFileSync(socketName, 'real account data');
  const target = path.join(root, 'target');
  assert.throws(
    () => copyVerified(source, target, { inspectReparse: noReparse }),
    /RECEIVER_SOCKET_NAME_NOT_SOCKET/,
  );
  assert.equal(fs.existsSync(target), false);
  assert.equal(fs.readFileSync(socketName, 'utf8'), 'real account data');
});

test('only an lstat-verified socket with the legacy name is omitted', (t) => {
  const root = tempRoot(t, 'riverchat-ipc-socket-');
  const source = path.join(root, 'source');
  fs.mkdirSync(source);
  const socketName = path.join(source, '.send.sock');
  fs.writeFileSync(socketName, 'synthetic socket fixture');
  const realLstat = fs.lstatSync.bind(fs);
  t.mock.method(fs, 'lstatSync', (filename, ...args) => {
    const stat = realLstat(filename, ...args);
    if (path.resolve(filename) !== path.resolve(socketName)) return stat;
    return new Proxy(stat, {
      get(target, property) {
        if (property === 'isSocket') return () => true;
        if (property === 'isFile') return () => false;
        return Reflect.get(target, property, target);
      },
    });
  });
  const target = path.join(root, 'target');
  assert.deepEqual(copyVerified(source, target, { inspectReparse: () => new Set() }), []);
  assert.equal(fs.existsSync(socketName), true);
  assert.equal(fs.existsSync(target), true);
});

test('Docker API detects a running container that can write /app/data', () => {
  const execute = fakeDocker([
    dockerContainer({
      mounts: [{ Type: 'volume', Source: 'leaf-data', Destination: '/app/data', RW: true }],
    }),
  ]);
  assert.throws(
    () => assertDockerWritersStopped([path.resolve('source')], execute),
    /WRITER_PRESENT/,
  );
});

test('Docker API detects an overlapping host bind mount and allows a read-only mount', () => {
  const root = path.resolve('C:\\migration\\source');
  const writable = fakeDocker([
    dockerContainer({
      mounts: [{ Type: 'bind', Source: 'C:\\migration', Destination: '/legacy', RW: true }],
    }),
  ]);
  assert.throws(() => assertDockerWritersStopped([root], writable), /WRITER_PRESENT/);
  const readOnly = fakeDocker([
    dockerContainer({
      mounts: [{ Type: 'volume', Source: 'leaf-data', Destination: '/app/data', RW: false }],
    }),
  ]);
  assert.doesNotThrow(() => assertDockerWritersStopped([root], readOnly));
});

test('Docker API fails closed for unknown running containers, mounts, and inventory errors', () => {
  assert.throws(
    () =>
      assertDockerWritersStopped(
        [],
        fakeDocker([dockerContainer({ state: 'bootstrapping', mounts: [] })]),
      ),
    /STATE_UNVERIFIED/,
  );
  assert.throws(
    () => assertDockerWritersStopped([], fakeDocker([dockerContainer({ mounts: [{}] })])),
    /MOUNT_UNVERIFIED/,
  );
  assert.throws(
    () =>
      assertDockerWritersStopped(
        [],
        fakeDocker([
          dockerContainer({
            state: 'created',
            mounts: [{ Type: 'volume', Source: 'leaf-data', Destination: '/app/data', RW: true }],
          }),
        ]),
      ),
    /WRITER_PRESENT/,
  );
  assert.throws(
    () =>
      assertDockerWritersStopped([], () => {
        throw Error('docker unavailable');
      }),
    /INVENTORY_FAILED/,
  );
});

test('real SQLite relocation verifies media bytes and preserves original source', (t) => {
  const root = tempRoot(t, 'riverchat-sqlite-');
  const source = path.join(root, 'source');
  fs.mkdirSync(path.join(source, 'media'), { recursive: true });
  const media = Buffer.from('fixture media');
  const filename = path.join(source, 'media', 'photo.jpg');
  fs.writeFileSync(filename, media);
  const session = new DatabaseSync(path.join(source, 'session.db'));
  session.exec('CREATE TABLE session (id TEXT PRIMARY KEY)');
  session.close();
  const db = new DatabaseSync(path.join(source, 'wacli.db'));
  db.exec('CREATE TABLE messages(local_path TEXT,file_length INTEGER,file_sha256 BLOB)');
  db.prepare('INSERT INTO messages VALUES (?,?,?)').run(
    filename,
    media.length,
    createHash('sha256').update(media).digest(),
  );
  db.close();
  const target = path.join(root, 'target');
  copyVerified(source, target, { inspectReparse: noReparse });
  const [account] = checkedAccounts([accountRow(source)], [root], noReparse);
  assert.equal(relocateSQLite(target, account), 1);
  const migrated = new DatabaseSync(path.join(target, 'wacli.db'), { readOnly: true });
  assert.equal(
    migrated.prepare('SELECT local_path FROM messages').get().local_path,
    `${account.target_store_path}/media/photo.jpg`,
  );
  migrated.close();
  const original = new DatabaseSync(path.join(source, 'wacli.db'), { readOnly: true });
  assert.equal(original.prepare('SELECT local_path FROM messages').get().local_path, filename);
  original.close();
  fs.writeFileSync(path.join(target, 'media', 'photo.jpg'), 'corrupt');
  assert.throws(() => relocateSQLite(target, account), /OUTSIDE|MISMATCH/);
});

test('failed second atomic publication rolls back only this run and permits a clean retry', (t) => {
  const root = tempRoot(t, 'riverchat-retry-');
  const fixture = makePlan(root);
  const originalDatabase = fs.readFileSync(path.join(fixture.accountSource, 'wacli.db'));
  let moves = 0;
  assert.throws(
    () =>
      run(
        fixture.plan,
        runDependencies(fixture, {
          moveDirectory(source, destination) {
            moves += 1;
            if (moves === 2) throw Error('simulated second publish failure');
            fs.renameSync(source, destination);
          },
        }),
      ),
    /OPERATION_FAILED/,
  );
  assert.equal(fs.existsSync(path.join(fixture.formal, 'whatsapp')), false);
  assert.equal(fs.existsSync(path.join(fixture.formal, 'whatsapp-uploads')), false);
  assert.equal(fs.existsSync(path.join(fixture.privateRoot, 'relocation.json')), false);
  assert.deepEqual(fs.readFileSync(path.join(fixture.accountSource, 'wacli.db')), originalDatabase);
  assert.equal(fs.existsSync(path.join(fixture.uploadSource, 'upload.bin')), true);

  fixture.transactionId = '00000000-0000-4000-8000-000000000002';
  const result = run(fixture.plan, runDependencies(fixture));
  assert.equal(result.copied_accounts, 1);
  assert.equal(fs.existsSync(path.join(fixture.formal, 'whatsapp', id, 'wacli.db')), true);
  assert.equal(fs.existsSync(path.join(fixture.formal, 'whatsapp-uploads', 'upload.bin')), true);
  assert.equal(fs.existsSync(path.join(fixture.privateRoot, 'relocation.json')), true);
  assert.deepEqual(fs.readFileSync(path.join(fixture.accountSource, 'wacli.db')), originalDatabase);
});

test('journal failure after creating a transaction directory removes only that run directory', (t) => {
  const root = tempRoot(t, 'riverchat-journal-create-failure-');
  const fixture = makePlan(root);
  const backupRoot = path.join(
    fixture.privateRoot,
    'backups',
    `whatsapp-relocation-${fixture.transactionId}`,
  );
  const writeSync = fs.writeSync;
  let writes = 0;
  fs.writeSync = (...args) => {
    writes += 1;
    if (writes === 5) throw Error('simulated journal write failure');
    return writeSync(...args);
  };
  try {
    assert.throws(() => run(fixture.plan, runDependencies(fixture)), /OPERATION_FAILED/);
  } finally {
    fs.writeSync = writeSync;
  }
  assert.equal(fs.existsSync(backupRoot), false);
});

test('existing publication roots are refused without overwriting', (t) => {
  const root = tempRoot(t, 'riverchat-no-overwrite-');
  const fixture = makePlan(root);
  const destination = path.join(fixture.formal, 'whatsapp');
  fs.mkdirSync(destination);
  fs.writeFileSync(path.join(destination, 'keep.txt'), 'existing destination');
  assert.throws(() => run(fixture.plan, runDependencies(fixture)), /DESTINATION_EXISTS/);
  assert.equal(fs.readFileSync(path.join(destination, 'keep.txt'), 'utf8'), 'existing destination');
  assert.equal(fs.existsSync(path.join(fixture.privateRoot, 'relocation.json')), false);
});
