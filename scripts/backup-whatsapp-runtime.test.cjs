'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { spawn, spawnSync, execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('node:crypto');
const worker = require('./native-whatsapp-backup.cjs');
const common = path.join(__dirname, 'native-whatsapp-backup.ps1');
const source = fs.readFileSync(common, 'utf8');
function encodedPwsh(code) {
  return Buffer.from(
    `$ErrorActionPreference='Stop';. '${common.replaceAll("'", "''")}';${code};exit 0`,
    'utf16le',
  ).toString('base64');
}
function ps(code) {
  return execFileSync(
    'pwsh.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodedPwsh(code)],
    { stdio: 'pipe', encoding: 'utf8', windowsHide: true, timeout: 20000 },
  );
}
function privateOrphan(root, suffix = 'a', roots = ['whatsapp'], createTransaction = true) {
  const backupRoot = path.join(root, 'whatsapp-backups'),
    archive = path.join(backupRoot, `20260101T000000Z-${suffix.repeat(32)}`),
    transaction = path.join(archive, '.native-whatsapp-transaction-abcdef');
  const rootArg = backupRoot.replaceAll("'", "''"),
    archiveArg = archive.replaceAll("'", "''"),
    transactionArg = transaction.replaceAll("'", "''"),
    rootCommands = roots
      .map(
        (name) =>
          `[void](New-Item -ItemType Directory -Path (Join-Path '${transactionArg}' '${name}'))`,
      )
      .join(';');
  ps(`
 $root='${rootArg}';[void](New-Item -ItemType Directory -Path $root);Set-PrivateBackupDirectory $root
 $archive='${archiveArg}';[void](New-Item -ItemType Directory -Path $archive);Set-PrivateBackupDirectory $archive
 ${createTransaction ? `[void](New-Item -ItemType Directory -Path '${transactionArg}');${rootCommands}` : ''}
 `);
  return { backupRoot, archive, transaction };
}
function removePrivateOrphan(backupRoot, maxEntries = 100, maxBytes = 1048576, before = '') {
  const rootArg = backupRoot.replaceAll("'", "''");
  return ps(`
 $root='${rootArg}';$lock=Enter-NativeBackupLock $root
 try{${before};Remove-NativeBackupTransactionOrphans $root ${maxEntries} ${maxBytes} $lock}finally{$lock.Dispose()}
 `);
}
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-native-unit-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = '00000000-0000-4000-8000-000000000001',
    upload = '00000000-0000-4000-8000-000000000002';
  const sourceDir = path.join(root, 'source'),
    archiveParent = path.join(root, 'archive'),
    archive = path.join(archiveParent, 'data'),
    restored = path.join(root, 'restored');
  for (const dir of [sourceDir, archiveParent, restored]) fs.mkdirSync(dir);
  const store = path.join(sourceDir, 'whatsapp', id);
  fs.mkdirSync(store, { recursive: true });
  const uploads = path.join(sourceDir, 'whatsapp-uploads', upload);
  fs.mkdirSync(uploads, { recursive: true });
  const media = Buffer.from('synthetic media bytes'),
    payload = Buffer.from('synthetic payload');
  fs.writeFileSync(path.join(store, 'media.bin'), media);
  fs.writeFileSync(path.join(uploads, 'payload'), payload);
  const session = new DatabaseSync(path.join(store, 'session.db'));
  session.exec(
    "CREATE TABLE session_evidence(id INTEGER PRIMARY KEY,value TEXT);INSERT INTO session_evidence VALUES(1,'synthetic only')",
  );
  session.close();
  const db = new DatabaseSync(path.join(store, 'wacli.db'));
  db.exec('CREATE TABLE messages(local_path TEXT,file_length INTEGER,file_sha256 BLOB)');
  db.prepare('INSERT INTO messages VALUES(?,?,?)').run(
    `/app/data/whatsapp/${id}/media.bin`,
    media.length,
    createHash('sha256').update(media).digest(),
  );
  db.close();
  const scope = { account_id: id, tenant_id: 'tenant', river_user_id: 'user' };
  const snapshot = {
    database: 'leaf_app_g1b2_v2_20260929',
    role: 'leaf_test',
    system_identifier: '12345',
    captured_at: '2026-01-01T00:00:00Z',
    advisory_locks: 0,
    other_sessions: 0,
    accounts: [
      {
        ...scope,
        source_account_ref: `/app/data/whatsapp/${id}`,
        canonical_source_ref: `/app/data/whatsapp/${id}/wacli.db`,
        settings: { preserved: true },
      },
    ],
    connections: [
      {
        ...scope,
        store_path: `/app/data/whatsapp/${id}`,
        lease_token: null,
        lease_until: null,
        authenticated: true,
        desired_running: true,
      },
    ],
    manual_sends: [],
    company_table_set_version: worker.COMPANY_TABLE_SET_VERSION,
    company_tables: Object.fromEntries(
      worker.COMPANY_TABLES.map((table) => [
        table,
        { row_count: 0, row_fingerprint: createHash('md5').update('').digest('hex') },
      ]),
    ),
    uploads: [
      {
        ...scope,
        upload_id: upload,
        staging_root: '/app/data/whatsapp-uploads',
        source_account_ref: `/app/data/whatsapp/${id}`,
        expires_at: '2027-01-01T00:00:00Z',
        byte_length: payload.length,
        sha256: createHash('sha256').update(payload).digest('hex'),
      },
    ],
  };
  return {
    root,
    sourceDir,
    archiveParent,
    archive,
    restored,
    id,
    upload,
    snapshot,
    max_entries: 100,
    max_bytes: 1048576,
  };
}
function transferInput(f, mode) {
  if (mode === 'copy') return { ...f, mode, source: f.sourceDir, destination: f.archive };
  const copied = worker.run({
    ...f,
    mode: 'copy',
    source: f.sourceDir,
    destination: f.archive,
  });
  return {
    ...f,
    ...copied,
    mode: 'restore',
    source: f.archive,
    destination: f.restored,
  };
}
function assertNoTransactionTemps(destination) {
  assert.deepEqual(
    fs.readdirSync(destination).filter((name) => name.startsWith('.native-whatsapp-transaction-')),
    [],
  );
}
function transactionParent(input) {
  return input.mode === 'copy' ? path.dirname(input.destination) : input.destination;
}
async function terminateAtPublish(input, marker, stage) {
  const script = `
    const fs = require('node:fs');
    const worker = require(${JSON.stringify(path.join(__dirname, 'native-whatsapp-backup.cjs'))});
    const rename = fs.renameSync;
    fs.renameSync = (source, destination) => {
      if (destination === process.env.BACKUP_PUBLISH_TARGET && process.env.BACKUP_CRASH_STAGE === 'before') {
        fs.writeFileSync(process.env.BACKUP_TEST_MARKER, 'ready');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
      }
      const result = rename(source, destination);
      if (destination === process.env.BACKUP_PUBLISH_TARGET && process.env.BACKUP_CRASH_STAGE === 'after') {
        fs.writeFileSync(process.env.BACKUP_TEST_MARKER, 'ready');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
      }
      return result;
    };
    worker.run(JSON.parse(fs.readFileSync(0, 'utf8')));
  `;
  const child = spawn(process.execPath, ['-e', script], {
    env: {
      ...process.env,
      BACKUP_PUBLISH_TARGET: input.destination,
      BACKUP_CRASH_STAGE: stage,
      BACKUP_TEST_MARKER: marker,
    },
    stdio: ['pipe', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const closed = new Promise((resolve) => child.once('close', resolve));
  child.stdin.end(JSON.stringify(input));
  try {
    const deadline = Date.now() + 10000;
    while (!fs.existsSync(marker)) {
      if (child.exitCode !== null || child.signalCode !== null) {
        await closed;
        throw Error(`worker exited before publish marker: ${stderr}`);
      }
      if (Date.now() >= deadline) throw Error(`worker did not reach publish marker: ${stderr}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  }
}
test('all three PowerShell files parse without execution', () => {
  for (const filename of [
    'native-whatsapp-backup.ps1',
    'backup-whatsapp-runtime.ps1',
    'verify-whatsapp-runtime-backup.ps1',
  ]) {
    ps(
      `$t=$null;$e=$null;[void][Management.Automation.Language.Parser]::ParseFile('${path.join(__dirname, filename).replaceAll("'", "''")}',[ref]$t,[ref]$e);if($e.Count){throw 'PARSE_FAILED'}`,
    );
  }
});
test('real raw copy/restore checks SQLite, session, media and uploads without modifying source or snapshot', (t) => {
  const f = fixture(t),
    original = structuredClone(f.snapshot),
    before = worker.tree(f.sourceDir, f);
  const inspection = worker.run({ ...f, mode: 'inspect', source: f.sourceDir });
  const copied = worker.run({ ...f, mode: 'copy', source: f.sourceDir, destination: f.archive });
  assert.deepEqual(copied, inspection);
  const result = worker.run({
    ...f,
    ...copied,
    mode: 'restore',
    source: f.archive,
    destination: f.restored,
  });
  assert.equal(result.databases, 2);
  assert.equal(result.media, 1);
  assert.equal(result.uploads, 1);
  assert.equal(result.session_network_verified, false);
  assert.deepEqual(worker.tree(f.sourceDir, f), before);
  assert.deepEqual(f.snapshot, original);
});
test('active leases, mismatched intent/scope/path, missing fields and foreign DB reject before writes', (t) => {
  const f = fixture(t);
  for (const mutate of [
    (s) => {
      delete s.connections[0].desired_running;
    },
    (s) => {
      s.connections[0].lease_token = f.id;
      s.connections[0].lease_until = '2999-01-01T00:00:00Z';
    },
    (s) => {
      s.connections[0].tenant_id = 'foreign';
    },
    (s) => {
      s.accounts[0].source_account_ref = 'D:\\foreign';
    },
    (s) => {
      s.role = 'foreign';
    },
    (s) => {
      s.advisory_locks = 1;
    },
    (s) => {
      s.other_sessions = 1;
    },
    (s) => {
      s.accounts.push(s.accounts[0]);
    },
  ]) {
    const s = structuredClone(f.snapshot);
    mutate(s);
    assert.throws(
      () =>
        worker.run({
          ...f,
          mode: 'copy',
          source: f.sourceDir,
          destination: f.archive,
          snapshot: s,
        }),
      /NATIVE_BACKUP_/,
    );
    assert.equal(fs.existsSync(f.archive), false);
  }
});
test('corrupt SQLite, wrong media hash and missing live upload fail restoration', (t) => {
  const f = fixture(t);
  worker.run({ ...f, mode: 'copy', source: f.sourceDir, destination: f.archive });
  fs.writeFileSync(path.join(f.archive, 'whatsapp', f.id, 'media.bin'), 'wrong');
  assert.throws(() => worker.checkContent(f.archive, f.snapshot), /MEDIA_LENGTH|MEDIA_HASH/);
  fs.copyFileSync(
    path.join(f.sourceDir, 'whatsapp', f.id, 'media.bin'),
    path.join(f.archive, 'whatsapp', f.id, 'media.bin'),
  );
  fs.unlinkSync(path.join(f.archive, 'whatsapp-uploads', f.upload, 'payload'));
  assert.throws(() => worker.checkContent(f.archive, f.snapshot), /UPLOAD_MISSING/);
  fs.copyFileSync(
    path.join(f.sourceDir, 'whatsapp-uploads', f.upload, 'payload'),
    path.join(f.archive, 'whatsapp-uploads', f.upload, 'payload'),
  );
  fs.writeFileSync(path.join(f.archive, 'whatsapp', f.id, 'session.db'), 'not sqlite');
  assert.throws(() => worker.checkContent(f.archive, f.snapshot));
});
test('manifest archive hashes detect extra/missing/changed bytes and copy refuses overwrite', (t) => {
  const f = fixture(t),
    copied = worker.run({ ...f, mode: 'copy', source: f.sourceDir, destination: f.archive });
  assert.throws(
    () => worker.copyTree(path.join(f.sourceDir, 'whatsapp'), path.join(f.archive, 'whatsapp'), f),
    /DESTINATION_EXISTS/,
  );
  fs.writeFileSync(path.join(f.archive, 'whatsapp', 'extra'), 'extra');
  assert.throws(
    () =>
      worker.run({ ...f, ...copied, mode: 'restore', source: f.archive, destination: f.restored }),
    /ARCHIVE_HASH/,
  );
  assert.deepEqual(fs.readdirSync(f.restored), []);
});
test('hardlinks, unknown stores and limits fail closed', (t) => {
  const f = fixture(t);
  fs.linkSync(
    path.join(f.sourceDir, 'whatsapp', f.id, 'media.bin'),
    path.join(f.sourceDir, 'hardlink'),
  );
  assert.throws(() => worker.tree(f.sourceDir, f), /TREE_UNSAFE/);
  fs.unlinkSync(path.join(f.sourceDir, 'hardlink'));
  assert.throws(
    () => worker.run({ ...f, mode: 'inspect', source: f.sourceDir, max_bytes: 1 }),
    /BYTE_LIMIT/,
  );
  fs.mkdirSync(path.join(f.sourceDir, 'whatsapp', 'foreign'));
  assert.throws(() => worker.checkContent(f.sourceDir, f.snapshot), /UNREGISTERED_STORE/);
});
test('copy and restore enforce the combined storage limit before writing either tree', (t) => {
  const f = fixture(t),
    storeRows = worker.tree(path.join(f.sourceDir, 'whatsapp'), f),
    uploadRows = worker.tree(path.join(f.sourceDir, 'whatsapp-uploads'), f),
    storeBytes = storeRows.reduce((sum, row) => sum + (row.type === 'file' ? row.bytes : 0), 0),
    uploadBytes = uploadRows.reduce((sum, row) => sum + (row.type === 'file' ? row.bytes : 0), 0),
    totalEntries = storeRows.length + uploadRows.length,
    totalBytes = storeBytes + uploadBytes;

  assert.ok(storeRows.length < totalEntries && uploadRows.length < totalEntries);
  assert.throws(
    () =>
      worker.run({
        ...f,
        max_entries: totalEntries - 1,
        mode: 'copy',
        source: f.sourceDir,
        destination: f.archive,
      }),
    /COMBINED_LIMIT/,
  );
  assert.equal(fs.existsSync(f.archive), false);
  assert.ok(storeBytes < totalBytes && uploadBytes < totalBytes);
  assert.throws(
    () =>
      worker.run({
        ...f,
        max_bytes: Math.max(storeBytes, uploadBytes),
        mode: 'copy',
        source: f.sourceDir,
        destination: f.archive,
      }),
    /COMBINED_LIMIT/,
  );
  assert.equal(fs.existsSync(f.archive), false);

  const copied = worker.run({ ...f, mode: 'copy', source: f.sourceDir, destination: f.archive });
  assert.throws(
    () =>
      worker.run({
        ...f,
        ...copied,
        max_entries: totalEntries - 1,
        mode: 'restore',
        source: f.archive,
        destination: f.restored,
      }),
    /COMBINED_LIMIT/,
  );
  assert.deepEqual(fs.readdirSync(f.restored), []);
  assert.throws(
    () =>
      worker.run({
        ...f,
        ...copied,
        max_bytes: Math.max(storeBytes, uploadBytes),
        mode: 'restore',
        source: f.archive,
        destination: f.restored,
      }),
    /COMBINED_LIMIT/,
  );
  assert.deepEqual(fs.readdirSync(f.restored), []);
});
test('copy and restore reject either pre-existing target without changing the destination', (t) => {
  for (const mode of ['copy', 'restore']) {
    const f = fixture(t),
      input = transferInput(f, mode),
      sourceBefore = worker.tree(input.source, f),
      preserved = path.join(input.destination, 'whatsapp-uploads', 'external.txt');
    fs.mkdirSync(path.dirname(preserved), { recursive: true });
    fs.writeFileSync(preserved, 'pre-existing destination data');
    const destinationBefore = worker.tree(input.destination, f);

    assert.throws(() => worker.run(input), /DESTINATION_EXISTS/);
    assert.equal(fs.existsSync(path.join(input.destination, 'whatsapp')), false);
    assert.deepEqual(worker.tree(input.destination, f), destinationBefore);
    assert.deepEqual(worker.tree(input.source, f), sourceBefore);
    assertNoTransactionTemps(transactionParent(input));
  }
});
test('copy and restore clean their transaction after the second-tree copy fails', (t) => {
  for (const mode of ['copy', 'restore']) {
    const f = fixture(t),
      input = transferInput(f, mode),
      sourceBefore = worker.tree(input.source, f),
      parent = transactionParent(input),
      keep = path.join(parent, 'keep.txt');
    fs.writeFileSync(keep, 'unrelated destination data');
    const destinationBefore = worker.tree(parent, f),
      originalCopy = fs.cpSync;
    let calls = 0;
    fs.cpSync = function (...args) {
      calls++;
      const result = originalCopy.apply(this, args);
      if (calls === 2) throw Error('INJECTED_SECOND_TREE_COPY_FAILURE');
      return result;
    };
    try {
      assert.throws(() => worker.run(input), /INJECTED_SECOND_TREE_COPY_FAILURE/);
    } finally {
      fs.cpSync = originalCopy;
    }

    assert.equal(calls, 2);
    assert.deepEqual(worker.tree(parent, f), destinationBefore);
    assert.deepEqual(worker.tree(input.source, f), sourceBefore);
    assertNoTransactionTemps(transactionParent(input));
  }
});
test('copy and restore clean staged data after second-tree verification fails', (t) => {
  for (const mode of ['copy', 'restore']) {
    const f = fixture(t),
      input = transferInput(f, mode),
      sourceBefore = worker.tree(input.source, f),
      parent = transactionParent(input),
      keep = path.join(parent, 'keep.txt');
    fs.writeFileSync(keep, 'unrelated destination data');
    const destinationBefore = worker.tree(parent, f),
      originalCopy = fs.cpSync;
    let calls = 0;
    fs.cpSync = function (...args) {
      calls++;
      const result = originalCopy.apply(this, args);
      if (calls === 2)
        fs.writeFileSync(path.join(args[1], f.upload, 'payload'), 'tampered staged payload');
      return result;
    };
    try {
      assert.throws(() => worker.run(input), /COPY_MISMATCH/);
    } finally {
      fs.cpSync = originalCopy;
    }

    assert.equal(calls, 2);
    assert.deepEqual(worker.tree(parent, f), destinationBefore);
    assert.deepEqual(worker.tree(input.source, f), sourceBefore);
    assertNoTransactionTemps(transactionParent(input));
  }
});
test('copy stays unpublished on rename failure and restore rolls back a partial publish', (t) => {
  for (const mode of ['copy', 'restore']) {
    const f = fixture(t),
      input = transferInput(f, mode),
      sourceBefore = worker.tree(input.source, f),
      parent = transactionParent(input),
      keep = path.join(parent, 'keep.txt'),
      failAt = mode === 'copy' ? 1 : 2;
    fs.writeFileSync(keep, 'unrelated destination data');
    const destinationBefore = worker.tree(parent, f),
      originalRename = fs.renameSync;
    let calls = 0;
    fs.renameSync = function (...args) {
      calls++;
      if (calls === failAt) throw Error('INJECTED_PUBLISH_FAILURE');
      return originalRename.apply(this, args);
    };
    try {
      assert.throws(() => worker.run(input), /INJECTED_PUBLISH_FAILURE/);
    } finally {
      fs.renameSync = originalRename;
    }

    assert.equal(calls, failAt);
    assert.deepEqual(worker.tree(parent, f), destinationBefore);
    assert.deepEqual(worker.tree(input.source, f), sourceBefore);
    assertNoTransactionTemps(transactionParent(input));
  }
});
test('staging cleanup failure is explicit and leaves a prior backup untouched', (t) => {
  const f = fixture(t),
    input = transferInput(f, 'copy'),
    prior = path.join(f.archiveParent, 'prior-usable-run'),
    originalCopy = fs.cpSync,
    originalRemove = fs.rmSync;
  fs.mkdirSync(prior);
  fs.writeFileSync(path.join(prior, 'manifest.json'), 'previous verified backup');
  let copies = 0;
  fs.cpSync = function (...args) {
    copies++;
    if (copies === 2) throw Error('INJECTED_COPY_FAILURE');
    return originalCopy.apply(this, args);
  };
  fs.rmSync = function (target, ...args) {
    if (path.basename(target).startsWith('.native-whatsapp-transaction-'))
      throw Error('INJECTED_STAGING_CLEANUP_FAILURE');
    return originalRemove.call(this, target, ...args);
  };
  try {
    assert.throws(() => worker.run(input), /TRANSACTION_CLEANUP_FAILED/);
  } finally {
    fs.cpSync = originalCopy;
    fs.rmSync = originalRemove;
  }
  assert.equal(fs.existsSync(f.archive), false);
  assert.equal(
    fs.readFileSync(path.join(prior, 'manifest.json'), 'utf8'),
    'previous verified backup',
  );
});
test('restore rollback failure is explicit and preserves the source archive', (t) => {
  const f = fixture(t),
    input = transferInput(f, 'restore'),
    archiveBefore = worker.tree(f.archive, f),
    originalRename = fs.renameSync,
    originalRemove = fs.rmSync;
  let renames = 0;
  fs.renameSync = function (...args) {
    renames++;
    if (renames === 2) throw Error('INJECTED_RESTORE_PUBLISH_FAILURE');
    return originalRename.apply(this, args);
  };
  fs.rmSync = function (target, ...args) {
    if (target === path.join(f.restored, 'whatsapp')) throw Error('INJECTED_ROLLBACK_FAILURE');
    return originalRemove.call(this, target, ...args);
  };
  try {
    assert.throws(() => worker.run(input), /ROLLBACK_FAILED/);
  } finally {
    fs.renameSync = originalRename;
    fs.rmSync = originalRemove;
  }
  assert.deepEqual(worker.tree(f.archive, f), archiveBefore);
  assert.equal(fs.existsSync(path.join(f.restored, 'whatsapp')), true);
});
test('process termination around copy publish leaves no archive data or both trees', async (t) => {
  for (const stage of ['before', 'after']) {
    const f = fixture(t),
      input = transferInput(f, 'copy'),
      marker = path.join(f.root, `publish-${stage}.marker`),
      prior = path.join(f.archiveParent, 'prior-usable-run');
    fs.mkdirSync(prior);
    fs.writeFileSync(path.join(prior, 'manifest.json'), 'previous verified backup');
    await terminateAtPublish(input, marker, stage);
    assert.equal(
      fs.readFileSync(path.join(prior, 'manifest.json'), 'utf8'),
      'previous verified backup',
    );
    if (stage === 'before') {
      assert.equal(fs.existsSync(f.archive), false);
      const staging = fs
        .readdirSync(f.archiveParent)
        .filter((name) => name.startsWith('.native-whatsapp-transaction-'));
      assert.equal(staging.length, 1);
      assert.deepEqual(fs.readdirSync(path.join(f.archiveParent, staging[0])).sort(), [
        'whatsapp',
        'whatsapp-uploads',
      ]);
    } else {
      assert.deepEqual(fs.readdirSync(f.archive).sort(), ['whatsapp', 'whatsapp-uploads']);
      assertNoTransactionTemps(f.archiveParent);
    }
  }
});
test('orphan cleanup refuses to delete a transaction beside published archive data', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-orphan-guard-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const archiveRoot = path.join(root, 'whatsapp-backups'),
    archive = path.join(archiveRoot, `20260101T000000Z-${'b'.repeat(32)}`),
    published = path.join(archive, 'data'),
    transaction = path.join(archive, '.native-whatsapp-transaction-abcdef');
  fs.mkdirSync(published, { recursive: true });
  fs.mkdirSync(path.join(transaction, 'whatsapp'), { recursive: true });
  fs.writeFileSync(path.join(archive, 'manifest.json'), 'published manifest');
  fs.writeFileSync(path.join(published, 'marker'), 'published backup data');
  fs.writeFileSync(path.join(transaction, 'whatsapp', 'partial'), 'unpublished staged bytes');

  assert.throws(
    () =>
      ps(`
 $root='${archiveRoot.replaceAll("'", "''")}';Set-PrivateBackupDirectory $root
 Set-PrivateBackupDirectory '${archive.replaceAll("'", "''")}'
 $lock=Enter-NativeBackupLock $root;try{Remove-NativeBackupTransactionOrphans $root 100 1048576 $lock}finally{$lock.Dispose()}
 `),
    /NATIVE_BACKUP_TRANSACTION_NOT_ORPHAN/,
  );
  assert.equal(fs.readFileSync(path.join(published, 'marker'), 'utf8'), 'published backup data');
  assert.equal(fs.readFileSync(path.join(archive, 'manifest.json'), 'utf8'), 'published manifest');
  assert.equal(
    fs.readFileSync(path.join(transaction, 'whatsapp', 'partial'), 'utf8'),
    'unpublished staged bytes',
  );
});
test('active backup lease protects an empty transaction until its owner exits', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-active-lease-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const p = privateOrphan(root, 'c', [], false),
    ready = path.join(root, 'lease-held.marker'),
    rootArg = p.backupRoot.replaceAll("'", "''"),
    transactionArg = p.transaction.replaceAll("'", "''"),
    readyArg = ready.replaceAll("'", "''");
  const child = spawn(
    'pwsh.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      encodedPwsh(`
 $lock=Enter-NativeBackupLock '${rootArg}'
 [void](New-Item -ItemType Directory -Path '${transactionArg}')
 [IO.File]::WriteAllText('${readyArg}','held')
 Start-Sleep -Seconds 60
 `),
    ],
    { stdio: 'ignore', windowsHide: true },
  );
  const closed = new Promise((resolve) => child.once('close', resolve));
  try {
    for (let attempt = 0; attempt < 400 && !fs.existsSync(ready); attempt++) {
      if (child.exitCode !== null) throw Error('LOCK_OWNER_EXITED_EARLY');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(fs.readFileSync(ready, 'utf8'), 'held');
    assert.equal(fs.readdirSync(p.transaction).length, 0);
    assert.throws(() => ps(`Enter-NativeBackupLock '${rootArg}'`), /NATIVE_BACKUP_LOCK_BUSY/);
    assert.throws(
      () => ps(`Remove-NativeBackupTransactionOrphans '${rootArg}' 100 1048576 $null`),
      /NATIVE_BACKUP_LOCK_REQUIRED/,
    );
    assert.equal(fs.existsSync(p.transaction), true);
  } finally {
    if (child.exitCode === null) child.kill();
    await closed;
  }

  const removed = removePrivateOrphan(p.backupRoot);
  assert.equal(Number(removed.trim()), 1);
  assert.equal(fs.existsSync(p.transaction), false);
});
test('orphan cleanup refuses a tree changed between its two snapshots', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-orphan-race-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const p = privateOrphan(root, 'd'),
    original = path.join(p.transaction, 'whatsapp', 'original'),
    raced = path.join(p.transaction, 'whatsapp', 'created-during-check');
  fs.writeFileSync(original, 'stable bytes');
  const script = `
 $script:originalSnapshot=\${function:Get-NativeTransactionSnapshot};$script:injected=$false
 function Get-NativeTransactionSnapshot {param($Transaction,[int]$MaxEntries,[long]$MaxBytes)
  $snapshot=& $script:originalSnapshot $Transaction $MaxEntries $MaxBytes
  if(-not $script:injected){[IO.File]::WriteAllText('${raced.replaceAll("'", "''")}','raced bytes');$script:injected=$true}
  return $snapshot
 }
 `;
  assert.throws(
    () => removePrivateOrphan(p.backupRoot, 100, 1048576, script),
    /NATIVE_BACKUP_TRANSACTION_CHANGED/,
  );
  assert.equal(fs.readFileSync(original, 'utf8'), 'stable bytes');
  assert.equal(fs.readFileSync(raced, 'utf8'), 'raced bytes');

  const batchRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-orphan-batch-race-'));
  t.after(() => fs.rmSync(batchRoot, { recursive: true, force: true }));
  const batch = privateOrphan(batchRoot, 'a'),
    staged = path.join(batch.transaction, 'whatsapp', 'staged');
  fs.writeFileSync(staged, 'keep staged bytes');
  const siblingManifest = path.join(batch.archive, 'manifest.json'),
    batchScript = `
 $script:originalSnapshot=\${function:Get-NativeTransactionSnapshot};$script:snapshotCalls=0
 function Get-NativeTransactionSnapshot {param($Transaction,[int]$MaxEntries,[long]$MaxBytes)
  $snapshot=& $script:originalSnapshot $Transaction $MaxEntries $MaxBytes;$script:snapshotCalls++
  if($script:snapshotCalls -eq 2){[IO.File]::WriteAllText('${siblingManifest.replaceAll("'", "''")}','appeared during delete check')}
  return $snapshot
 }
 `;
  assert.throws(
    () => removePrivateOrphan(batch.backupRoot, 100, 1048576, batchScript),
    /NATIVE_BACKUP_TRANSACTION_CHANGED/,
  );
  assert.equal(fs.readFileSync(staged, 'utf8'), 'keep staged bytes');
  assert.equal(fs.readFileSync(siblingManifest, 'utf8'), 'appeared during delete check');
});
test('orphan cleanup rejects nested owner and ACL mismatches without deleting files', (t) => {
  for (const [suffix, failure] of [
    ['e', 'NATIVE_BACKUP_TRANSACTION_OWNER'],
    ['f', 'NONPRIVATE_ACL'],
  ]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `wa-orphan-${suffix}-`));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const p = privateOrphan(root, suffix),
      file = path.join(p.transaction, 'whatsapp', 'payload');
    fs.writeFileSync(file, 'preserve me');
    let before = '';
    if (failure === 'NATIVE_BACKUP_TRANSACTION_OWNER') {
      before = `
 $actualOwner=[IO.FileSystemAclExtensions]::GetAccessControl((Get-Item -LiteralPath '${file.replaceAll("'", "''")}' -Force),[Security.AccessControl.AccessControlSections]::Owner).GetOwner([Security.Principal.SecurityIdentifier]).Value
 $otherOwner=if($actualOwner -ceq 'S-1-5-18'){'S-1-5-19'}else{'S-1-5-18'}
 Assert-NativeBackupOwnerSid $actualOwner $otherOwner 'NATIVE_BACKUP_TRANSACTION_OWNER'
 `;
    } else {
      ps(`
 $file='${file.replaceAll("'", "''")}';$item=Get-Item -LiteralPath $file -Force
 $acl=[IO.FileSystemAclExtensions]::GetAccessControl($item)
 $rule=[Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new('S-1-1-0'),[Security.AccessControl.FileSystemRights]::FullControl,[Security.AccessControl.AccessControlType]::Allow)
 [void]$acl.AddAccessRule($rule);[IO.FileSystemAclExtensions]::SetAccessControl($item,$acl)
 `);
    }
    assert.throws(
      () => removePrivateOrphan(p.backupRoot, 100, 1048576, before),
      new RegExp(failure),
    );
    assert.equal(fs.readFileSync(file, 'utf8'), 'preserve me');
  }
});
test('orphan cleanup rejects reparse points and entry or byte limit overflow', (t) => {
  const junctionRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-orphan-junction-'));
  t.after(() => fs.rmSync(junctionRoot, { recursive: true, force: true }));
  const j = privateOrphan(junctionRoot, '0'),
    external = path.join(junctionRoot, 'external'),
    junction = path.join(j.transaction, 'whatsapp', 'external-link');
  fs.mkdirSync(external);
  fs.writeFileSync(path.join(external, 'marker'), 'outside data');
  fs.symlinkSync(external, junction, 'junction');
  assert.throws(() => removePrivateOrphan(j.backupRoot), /NATIVE_BACKUP_TRANSACTION_REPARSE/);
  assert.equal(fs.readFileSync(path.join(external, 'marker'), 'utf8'), 'outside data');
  assert.equal(fs.lstatSync(junction).isSymbolicLink(), true);

  for (const [suffix, maxEntries, maxBytes, failure] of [
    ['1', 1, 100, 'NATIVE_BACKUP_TRANSACTION_LIMIT'],
    ['2', 100, 4, 'NATIVE_BACKUP_TRANSACTION_LIMIT'],
  ]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `wa-orphan-limit-${suffix}-`));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const p = privateOrphan(root, suffix),
      file = path.join(p.transaction, 'whatsapp', 'payload');
    fs.writeFileSync(file, '123456789');
    assert.throws(
      () => removePrivateOrphan(p.backupRoot, maxEntries, maxBytes),
      new RegExp(failure),
    );
    assert.equal(fs.readFileSync(file, 'utf8'), '123456789');
  }
});
test('reviewed source hardlinks copy independently but archived hardlinks remain forbidden', (t) => {
  const f = fixture(t);
  const sourceMedia = path.join(f.sourceDir, 'whatsapp', f.id, 'media.bin');
  fs.linkSync(sourceMedia, path.join(path.dirname(f.sourceDir), 'external-alias'));
  assert.equal(worker.run({ ...f, mode: 'inspect-source', source: f.sourceDir }).success, true);
  const copied = worker.run({ ...f, mode: 'copy', source: f.sourceDir, destination: f.archive });
  const archivedMedia = path.join(f.archive, 'whatsapp', f.id, 'media.bin');
  assert.equal(fs.statSync(sourceMedia).nlink, 2);
  assert.equal(fs.statSync(archivedMedia).nlink, 1);
  assert.equal(
    worker.run({ ...f, ...copied, mode: 'restore', source: f.archive, destination: f.restored })
      .success,
    true,
  );
  fs.linkSync(archivedMedia, path.join(path.dirname(f.sourceDir), 'archive-alias'));
  assert.throws(() => worker.tree(f.archive, f), /TREE_UNSAFE/);
  assert.throws(() => worker.run({ ...f, mode: 'inspect', source: f.archive }), /TREE_UNSAFE/);
});
test('raw WAL and shm bytes are preserved; only a disposable copy is opened for integrity', (t) => {
  const f = fixture(t),
    database = new DatabaseSync(path.join(f.sourceDir, 'whatsapp', f.id, 'wacli.db'));
  try {
    database.exec(
      "PRAGMA journal_mode=WAL;PRAGMA wal_autocheckpoint=0;CREATE TABLE wal_evidence(value TEXT);INSERT INTO wal_evidence VALUES('offline WAL bytes')",
    );
    const before = worker.tree(f.sourceDir, f);
    assert.ok(before.some((r) => r.path.endsWith('wacli.db-wal')));
    const copied = worker.run({ ...f, mode: 'copy', source: f.sourceDir, destination: f.archive });
    const restored = worker.run({
      ...f,
      ...copied,
      mode: 'restore',
      source: f.archive,
      destination: f.restored,
    });
    assert.equal(restored.databases, 2);
    assert.deepEqual(worker.tree(f.sourceDir, f), before);
    const check = new DatabaseSync(path.join(f.restored, 'whatsapp', f.id, 'wacli.db'), {
      readOnly: true,
    });
    try {
      assert.equal(
        check.prepare('SELECT value FROM wal_evidence').get().value,
        'offline WAL bytes',
      );
    } finally {
      check.close();
    }
  } finally {
    database.close();
  }
});
test('native entries reject missing private pins without secret diagnostics or Docker work', () => {
  for (const [file, args] of [
    [
      'backup-whatsapp-runtime.ps1',
      ['-PlanPath', 'D:\\never-read-secret-plan', '-PlanSha256', 'invalid', '-ExecuteBackup'],
    ],
    [
      'verify-whatsapp-runtime-backup.ps1',
      ['-BackupRun', '../foreign', '-ManifestSha256', 'invalid', '-ExecuteRestore'],
    ],
  ]) {
    const r = spawnSync(
      'pwsh.exe',
      ['-NoProfile', '-NonInteractive', '-File', path.join(__dirname, file), ...args],
      { encoding: 'utf8', windowsHide: true },
    );
    assert.equal(r.status, 1);
    const report = JSON.parse(r.stdout);
    assert.equal(report.success, false);
    assert.equal(report.restore_verified, false);
    assert.doesNotMatch(r.stdout + r.stderr, /never-read-secret-plan|postgresql|password/i);
  }
});
test('entry failures after actual copy or cleanup failure never assert no execution or verified cleanup', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-entry-failure-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [filename, fn, args] of [
    [
      'backup-whatsapp-runtime.ps1',
      'Invoke-NativeBackup',
      ['-PlanPath', 'offline', '-PlanSha256', 'offline', '-ExecuteBackup'],
    ],
    [
      'verify-whatsapp-runtime-backup.ps1',
      'Invoke-NativeVerification',
      ['-BackupRun', 'offline', '-ManifestSha256', 'offline', '-ExecuteRestore'],
    ],
  ]) {
    fs.copyFileSync(path.join(__dirname, filename), path.join(root, filename));
    for (const cleanup of [false, true]) {
      const marker = path.join(root, `${fn}-${cleanup}`),
        input = path.join(root, 'source');
      fs.writeFileSync(input, 'offline source bytes');
      const code = cleanup
        ? 'NATIVE_BACKUP_CLIENT_CLEANUP_FAILED_OUTCOME_UNVERIFIED'
        : 'NATIVE_BACKUP_ARCHIVE_HASH';
      fs.writeFileSync(
        path.join(root, 'native-whatsapp-backup.ps1'),
        `function ${fn} { param($a,$b,[switch]$ExecuteBackup,[switch]$ExecuteRestore) [IO.File]::Copy('${input.replaceAll("'", "''")}','${marker.replaceAll("'", "''")}'); try { throw 'NATIVE_BACKUP_ARCHIVE_HASH' } finally { ${cleanup ? `throw '${code}'` : ''} } }`,
      );
      const r = spawnSync(
        'pwsh.exe',
        ['-NoProfile', '-NonInteractive', '-File', path.join(root, filename), ...args],
        { encoding: 'utf8', windowsHide: true, timeout: 20000 },
      );
      assert.equal(r.status, 1);
      assert.equal(fs.readFileSync(marker, 'utf8'), 'offline source bytes');
      const report = JSON.parse(r.stdout);
      assert.equal(report.success, false);
      assert.equal(report.error_code, code);
      assert.equal(report.execution_outcome, 'unverified');
      assert.equal(report.cleanup_outcome, 'unverified');
      assert.equal(report.restore_verified, false);
      assert.equal(Object.hasOwn(report, 'backup_executed'), false);
      assert.equal(Object.hasOwn(report, 'restore_executed'), false);
      assert.equal(Object.hasOwn(report, 'cleanup_verified'), false);
      if (fn === 'Invoke-NativeBackup') assert.equal(report.backup_verified, false);
      assert.doesNotMatch(r.stdout + r.stderr, /offline source bytes|wa-entry-failure-/);
    }
  }
});
test('actual native orchestration creates a private fresh complete run and readonly verification checks paired artifacts', (t) => {
  const f = fixture(t),
    snapshotPath = path.join(f.root, 'snapshot.json');
  fs.writeFileSync(snapshotPath, JSON.stringify(f.snapshot));
  const snapshotFile = snapshotPath.replaceAll("'", "''");
  const root = f.root.replaceAll("'", "''"),
    node = process.execPath.replaceAll("'", "''");
  const output = ps(`
 $privateRoot=Join-Path '${root}' 'private';$nativeRoot=Join-Path $privateRoot 'whatsapp-backups'
 [void](New-Item -ItemType Directory -Path $privateRoot);Set-PrivateBackupDirectory $privateRoot
 $privateRoot=[IO.Path]::GetFullPath($privateRoot);$nativeRoot=Join-Path $privateRoot 'whatsapp-backups'
 $logicalRun='20260101T000000Z-'+('a'*32);$logicalRoot=Join-Path $privateRoot ('backups/'+$logicalRun)
 [void](New-Item -ItemType Directory -Path $logicalRoot);Set-PrivateBackupDirectory $logicalRoot
 $now=[datetime]::UtcNow;$artifacts=@()
 foreach($name in @('mongo-1.archive.gz','mongo-2.archive.gz','postgres-globals.sql','postgres-1.dump','postgres-2.dump','postgres-3.dump','postgres-4.dump','postgres-5.dump')){
  $file=Join-Path $logicalRoot $name;[IO.File]::WriteAllText($file,'synthetic backup artifact');$artifacts+=@{file=$name;bytes=(Get-Item $file).Length;sha256=(Get-FileHash $file).Hash.ToLowerInvariant()}
 }
 Write-NativeJson (Join-Path $logicalRoot 'manifest.json') @{format_version=2;current_database='leaf_app_g1b2_v2_20260929';created_utc=$now.ToString('o');source_container_ids=@(('c'*64),('d'*64));source_image_ids=@(('sha256:'+('1'*64)),('sha256:'+('2'*64)));artifacts=$artifacts}
 $plan=[pscustomobject]@{format_version=4;kind='native-whatsapp-maintenance';host_name=[Environment]::MachineName;external_writers_fenced=$true;approval_ref='offline-only';fence_id=('a'*32);established_utc=$now.AddMinutes(-1).ToString('o');expires_utc=$now.AddMinutes(5).ToString('o');release_sha256=('b'*64);node_sha256=(Get-FileHash '${node}').Hash.ToLowerInvariant();docker_sha256=(Get-FileHash '${node}').Hash.ToLowerInvariant();logical_manifest_sha256=(Get-FileHash (Join-Path $logicalRoot 'manifest.json')).Hash.ToLowerInvariant();api_container_id=('e'*64);postgres_container_id=('d'*64);mongo_container_id=('c'*64);image_id=('sha256:'+('f'*64));logical_run=$logicalRun;max_entries=100;max_bytes=1048576;tasks=@();services=@();node_path='${node}';docker_path='${node}'}
 $planPath=Join-Path $privateRoot 'plan.json';Write-NativeJson $planPath $plan;$pin=(Get-FileHash $planPath).Hash.ToLowerInvariant()
 function Read-NativeRelease {return @{image=('sha256:'+('f'*64));data='${f.sourceDir.replaceAll("'", "''")}'}}
 function Assert-NativeFence {}
 function Get-NativeHardlinkInventory {return @{sha256=('a'*64);count=0}}
 function Get-NativeSnapshot {$s=Get-Content -Raw -LiteralPath '${snapshotFile}'|ConvertFrom-Json;$s.PSObject.Properties.Remove('captured_at');return $s}
 $originalWorker=\${function:Invoke-NativeWorker};$script:sourceWriteRejected=$false
 function Invoke-NativeWorker {param($Plan,$Request)
  if($Request.mode -ceq 'copy'){
   $file='${path.join(f.sourceDir, 'whatsapp', f.id, 'wacli.db').replaceAll("'", "''")}';$stream=$null
   try{$stream=[IO.File]::Open($file,[IO.FileMode]::Open,[IO.FileAccess]::Write,[IO.FileShare]::ReadWrite)}catch [IO.IOException]{$script:sourceWriteRejected=$true}finally{if($null -ne $stream){$stream.Dispose()}}
   if(-not $script:sourceWriteRejected){throw 'SOURCE_WRITE_NOT_FENCED'}
  };return (& $originalWorker $Plan $Request)
 }
 try{$check=Invoke-NativeBackup $planPath $pin}catch{throw ('OFFLINE_CHECK_STAGE '+$_.ScriptStackTrace)};if($check.backup_executed -or (Test-Path $nativeRoot)){throw 'CHECK_CREATED_RUN'}
 $result=Invoke-NativeBackup $planPath $pin -ExecuteBackup
 if(-not $result.success -or -not $result.backup_executed -or $result.restore_verified){throw 'WRONG_BACKUP_RESULT'}
 function Get-NativeObject {return [pscustomobject]@{Id=('sha256:'+('f'*64));Config=[pscustomobject]@{}}}
 function Invoke-NativeIsolatedCompanyRestore {param($Manifest,[string]$Archive,[string]$Image)
  $tables=@($Manifest.snapshot.company_tables.PSObject.Properties|ForEach-Object Name);$counts=@{}
  foreach($table in $tables){$counts[$table]=$Manifest.snapshot.company_tables.PSObject.Properties[$table].Value.row_count}
  return @{table_set_version=$Manifest.snapshot.company_table_set_version;tables=$tables;row_counts=$counts}
 }
 function Invoke-NativeIsolatedRestore {throw 'CHECK_CREATED_CONTAINER'}
 $verified=Invoke-NativeVerification $result.backup_run $result.manifest_sha256
 if(-not $verified.success -or $verified.restore_executed -or $verified.restore_verified){throw 'WRONG_CHECK_RESULT'}
 $originalProcess=\${function:Invoke-NativeProcess};$script:dbPassed=$false;$script:dbCleanupCalled=$false
 function Invoke-NativeIsolatedRestore {return @{success=$true;databases=2;media=1;uploads=1}}
 function Invoke-NativeProcess {param($Executable,$Arguments,$InputText='',$TimeoutSeconds=30)
  if($Arguments -contains '${path.join(__dirname, 'verify-runtime-backup.ps1').replaceAll("'", "''")}'){if($Arguments -notcontains '-VerificationToken'){throw 'TOKEN_MISSING'};return (@{restore_verified=$script:dbPassed;cleanup_verified=$true}|ConvertTo-Json -Compress)}
  return (& $originalProcess $Executable $Arguments $InputText $TimeoutSeconds)
 }
 function Remove-NativeDatabaseVerifiers {$script:dbCleanupCalled=$true}
 $failed=$false;try{Invoke-NativeVerification $result.backup_run $result.manifest_sha256 -ExecuteRestore}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_LOGICAL_RESTORE_FAILED'){throw};$failed=$true}
 if(-not $failed -or -not $script:dbCleanupCalled){throw 'FAILED_DB_RESTORE_ACCEPTED'}
 $archivePath=Join-Path $nativeRoot $result.backup_run
 if(@(Get-ChildItem -LiteralPath $archivePath -Filter 'verification-*').Count){throw 'FAILURE_PUBLISHED_VERIFICATION'}
 $script:dbPassed=$true;$restored=Invoke-NativeVerification $result.backup_run $result.manifest_sha256 -ExecuteRestore
 if(-not $restored.restore_verified -or -not $restored.cleanup_verified -or -not $restored.company_tables_restore_verified -or $restored.session_network_verified){throw 'WRONG_RESTORE_RESULT'}
 if((Get-FileHash (Join-Path $archivePath 'manifest.json')).Hash.ToLowerInvariant() -cne $result.manifest_sha256){throw 'HISTORY_REWRITTEN'}
 $script:reads=0
 function Get-NativeSnapshot {$s=Get-Content -Raw -LiteralPath '${snapshotFile}'|ConvertFrom-Json;$s.PSObject.Properties.Remove('captured_at');$script:reads++;if($script:reads -eq 2){$s.accounts[0].settings.preserved=$false};return $s}
 $failed=$false;try{Invoke-NativeBackup $planPath $pin -ExecuteBackup}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_DB_CHANGED'){throw};$failed=$true};if(-not $failed){throw 'DRIFT_ACCEPTED'}
 if(@(Get-ChildItem -LiteralPath $nativeRoot -Recurse -Filter 'manifest.json'|Where-Object {$_.Directory.Name -ne 'logical'}).Count -ne 1){throw 'DRIFT_PUBLISHED_COMPLETE_MANIFEST'}
 Assert-NativePrivate (Join-Path $nativeRoot $result.backup_run)
 $result|ConvertTo-Json -Compress
 `);
  const result = JSON.parse(output.trim());
  assert.equal(result.backup_executed, true);
  assert.equal(result.restore_verified, false);
  const manifest = JSON.parse(
    fs.readFileSync(
      path.join(f.root, 'private', 'whatsapp-backups', result.backup_run, 'manifest.json'),
    ),
  );
  assert.deepEqual(manifest.snapshot.accounts, f.snapshot.accounts);
  assert.deepEqual(manifest.snapshot.connections, f.snapshot.connections);
  assert.deepEqual(manifest.snapshot.uploads, f.snapshot.uploads);
  assert.equal(manifest.session_network_verified, false);
});
test('contract physically excludes Windows migration, source SQLite opens, messages and runtime stop commands', () => {
  assert.doesNotMatch(
    source,
    /run-backend|wacli\.exe'\s*,|leaf-login-g1a-(?:mongo|pg)-20260929|@\('(?:stop|restart|kill|compose)'/,
  );
  assert.match(source, /FileShare\]::Read/);
  assert.match(source, /NATIVE_BACKUP_FENCE_EXPIRED/);
  assert.match(source, /ROW|Get-NativeSnapshot/);
  assert.match(source, /'--network','none'/);
  assert.match(source, /'--cap-drop','ALL'/);
  assert.match(source, /'--read-only'/);
  assert.match(source, /Assert-NativeIsolation \$owned/);
  assert.match(source, /FileMode\]::CreateNew/);
  assert.match(source, /Kill\(\$true\)/);
  assert.match(source, /WaitForExit\(5000\)/);
  assert.ok(source.indexOf('if(-not $ExecuteBackup)') < source.indexOf('New-Item'));
});
