'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const {
  literal,
  validateManifest,
  parseArgs,
  beginSQL,
  validateSnapshot,
  migratedSnapshot,
  updateSQL,
  guardSQL,
  snapshotSQL,
  assertPrivateRuntimeStorage,
} = require('./migrate.cjs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID, createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

function fixture() {
  const account_id = '00000000-0000-4000-8000-000000000001';
  const source = "C:\\Owner's data\\wa";
  const plan = {
    format_version: 1,
    tenant_id: "tenant's",
    relocation_verified: true,
    external_session_verified: false,
    database_updated: false,
    source_upload_root: 'D:\\uploads',
    target_upload_root: '/app/data/whatsapp-uploads',
    accounts: [
      {
        account_id,
        tenant_id: "tenant's",
        river_user_id: 'user',
        source_store_path: source,
        source_canonical_source_ref: "c:\\owner's data\\wa\\wacli.db",
        target_store_path: `/app/data/whatsapp/${account_id}`,
        target_canonical_source_ref: `/app/data/whatsapp/${account_id}/wacli.db`,
      },
    ],
  };
  const scope = { account_id, tenant_id: plan.tenant_id, river_user_id: 'user' };
  const before = {
    accounts: [
      {
        ...scope,
        source_account_ref: source,
        canonical_source_ref: plan.accounts[0].source_canonical_source_ref,
        settings: { mode: 'draft', voiceTranscriptionEnabled: false },
        revision: 7,
        source_cursor: 23,
      },
    ],
    connections: [
      {
        ...scope,
        store_path: source,
        desired_running: true,
        authenticated: true,
        registered: true,
        phase: 'connected',
        lease_token: account_id,
        lease_until: '2020-01-01T00:00:00+00:00',
        qr_code: 'private QR',
        qr_expires_at: '2020-01-01T00:00:00+00:00',
        label: 'label',
        error_code: null,
      },
    ],
    manual_sends: [
      {
        ...scope,
        client_request_id: account_id,
        source_account_ref: source,
        state: 'sent',
        forward_source: { preserved: 'history' },
      },
    ],
    uploads: [
      {
        ...scope,
        upload_id: account_id,
        source_account_ref: source,
        staging_root: plan.source_upload_root,
        state: 'bound',
        sha256: 'f'.repeat(64),
        byte_length: 42,
      },
    ],
  };
  return { plan, before };
}

function privateStorageFixture(t) {
  const runtimeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'leaf-migration-storage-'));
  const privateRoot = path.join(runtimeRoot, 'private');
  fs.mkdirSync(privateRoot);
  t.after(() => fs.rmSync(runtimeRoot, { recursive: true, force: true }));
  return {
    runtimeRoot,
    privateRoot,
    journalPath: path.join(privateRoot, 'migration-' + 'a'.repeat(64) + '.journal.json'),
  };
}

function journalWriterFixture(runtimeRoot, failAclAt = 0) {
  const privateRoot = path.join(runtimeRoot, 'private');
  const hash = 'b'.repeat(64);
  const journalPath = path.join(privateRoot, `migration-${hash}.journal.json`);
  const events = [];
  let aclCalls = 0;
  let journalCreated = false;
  let journalBytes;
  const fileStat = {
    isFile: () => true,
    isDirectory: () => false,
    isSymbolicLink: () => false,
    nlink: 1,
    dev: 7,
    ino: 11,
  };
  const missing = () => Object.assign(Error('missing fixture file'), { code: 'ENOENT' });
  const memoryFS = {
    lstatSync(target) {
      if (path.resolve(target) === path.resolve(journalPath)) {
        if (!journalCreated) throw missing();
        return fileStat;
      }
      return fs.lstatSync(target);
    },
    openSync(target, flags, mode) {
      assert.equal(path.resolve(target), path.resolve(journalPath));
      assert.equal(flags, 'wx');
      assert.equal(mode, 0o600);
      events.push('open');
      journalCreated = true;
      return 19;
    },
    fstatSync(handle) {
      assert.equal(handle, 19);
      return fileStat;
    },
    writeFileSync(handle, bytes) {
      assert.equal(handle, 19);
      events.push('write');
      journalBytes = Buffer.from(bytes);
    },
    fsyncSync(handle) {
      assert.equal(handle, 19);
      events.push('fsync');
    },
    closeSync(handle) {
      assert.equal(handle, 19);
      events.push('close');
    },
    chmodSync(target, mode) {
      assert.equal(path.resolve(target), path.resolve(journalPath));
      assert.equal(mode, 0o400);
      events.push('chmod');
    },
    readFileSync(target) {
      assert.equal(path.resolve(target), path.resolve(journalPath));
      return journalBytes;
    },
  };
  const childProcess = {
    spawn() {
      assert.fail('journal unit test must not start a child process');
    },
    execFileSync(command, _args, options) {
      assert.equal(command, 'pwsh.exe');
      const input = JSON.parse(options.input);
      assert.deepEqual(Object.keys(input).sort(), [
        'privateRoot',
        'runtimeRoot',
        'targetExists',
        'targetPath',
      ]);
      assert.equal(input.runtimeRoot, runtimeRoot);
      assert.equal(input.privateRoot, privateRoot);
      assert.equal(input.targetPath, journalPath);
      aclCalls += 1;
      events.push(`acl:${input.targetExists}`);
      if (aclCalls === failAclAt) throw Object.assign(Error('mock ACL rejection'), { status: 43 });
    },
  };
  const sandbox = {
    module: { exports: {} },
    exports: {},
    __dirname: runtimeRoot,
    require: (id) => {
      if (id === 'node:fs') return memoryFS;
      if (id === 'node:child_process') return childProcess;
      return require(id);
    },
    process: { platform: 'win32' },
    Buffer,
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('./migrate.cjs'), 'utf8'), sandbox);
  return {
    writeJournal: sandbox.module.exports.writeJournal,
    events,
    get journalBytes() {
      return journalBytes;
    },
    journalPath,
    hash,
  };
}

test('manifest requires explicit source canonical/upload roots and exact targets', () => {
  const { plan } = fixture();
  assert.equal(validateManifest(plan), plan);
  for (const field of ['source_upload_root', 'target_upload_root']) {
    const broken = structuredClone(plan);
    delete broken[field];
    assert.throws(() => validateManifest(broken), /MIGRATION_/);
  }
  for (const field of ['source_store_path', 'source_canonical_source_ref', 'river_user_id']) {
    const broken = structuredClone(plan);
    delete broken.accounts[0][field];
    assert.throws(() => validateManifest(broken), /MIGRATION_/);
  }
  assert.throws(
    () => validateManifest({ ...plan, accounts: [...plan.accounts, ...plan.accounts] }),
    /CONFLICT/,
  );
  const broken = structuredClone(plan);
  broken.accounts[0].target_store_path = '/alternate';
  assert.throws(() => validateManifest(broken), /TARGET_INVALID/);
  assert.throws(
    () => validateManifest({ ...plan, relocation_verified: false }),
    /MANIFEST_INVALID/,
  );
});

test('SQL literal escaping doubles apostrophes and retains backslashes as data', () => {
  assert.equal(literal("a'b\\c"), "'a''b\\c'");
  assert.equal(literal("'; COMMIT; --"), "'''; COMMIT; --'");
  assert.throws(() => literal('x\0y'), /SQL_VALUE_INVALID/);
});

test('check and apply have strict hash/mode gates without aliases', () => {
  const hash = 'a'.repeat(64);
  assert.deepEqual(parseArgs(['--check', '--manifest-sha256', hash]), { apply: false, hash });
  assert.deepEqual(parseArgs(['--apply', '--manifest-sha256', hash, '--maintenance-approved']), {
    apply: true,
    hash,
  });
  assert.throws(() => parseArgs(['--apply', '--manifest-sha256', hash]), /APPROVAL_REQUIRED/);
  assert.throws(
    () => parseArgs(['--check', '--manifest-sha256', hash, '--maintenance-approved']),
    /APPROVAL_REQUIRED/,
  );
  assert.throws(
    () => parseArgs(['--apply', '--hash', hash, '--maintenance-approved']),
    /ARGUMENTS_INVALID/,
  );
  assert.throws(() => parseArgs(['--check', '--manifest-sha256', 'bad']), /ARGUMENTS_INVALID/);
});

test('transaction SQL validates whole identity sets, refs and expired leases before snapshot', () => {
  const { plan } = fixture();
  const sql = beginSQL(plan, true);
  assert.match(sql, /BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE/);
  assert.match(sql, /LOCK TABLE .* IN ACCESS EXCLUSIVE MODE/);
  assert.match(sql, /current_database\(\) <> 'leaf_app_g1b2_v2_20260929'/);
  assert.match(sql, /current_user <> 'leaf_test'/);
  assert.equal((sql.match(/FULL JOIN expected/g) || []).length, 2);
  assert.equal((sql.match(/LEFT JOIN expected/g) || []).length, 2);
  assert.match(sql, /canonical_source_ref IS DISTINCT FROM e.source_canonical/);
  assert.match(sql, /staging_root IS DISTINCT FROM 'D:\\uploads'/);
  assert.match(sql, /lease_until >= clock_timestamp\(\)/);
  assert.match(sql, /\(lease_token IS NULL\) <> \(lease_until IS NULL\)/);
  assert.match(sql, /locktype='advisory'/);
  assert.ok(sql.indexOf('MIGRATION_LEASE_NOT_EXPIRED') < sql.indexOf('SELECT jsonb_build_object'));
  assert.match(sql, /tenant''s/);
});

test('check SQL is read only and never issues writes or a commit', () => {
  const sql = beginSQL(fixture().plan, false);
  assert.match(sql, /SERIALIZABLE READ ONLY/);
  assert.match(sql, /ACCESS SHARE MODE/);
  assert.doesNotMatch(sql, /\b(UPDATE|INSERT|DELETE|CREATE|COMMIT)\b/);
});

test('snapshot refuses foreign scopes, duplicate identities and hidden source substitutions', () => {
  const { plan, before } = fixture();
  assert.equal(validateSnapshot(before, plan), before);
  for (const table of ['accounts', 'connections', 'manual_sends', 'uploads']) {
    const bad = structuredClone(before);
    bad[table][0].river_user_id = 'foreign';
    assert.throws(() => validateSnapshot(bad, plan), /IDENTITY_MISMATCH|REFERENCE_MISMATCH/);
  }
  const bad = structuredClone(before);
  bad.uploads[0].staging_root = '/different';
  assert.throws(() => validateSnapshot(bad, plan), /REFERENCE_MISMATCH/);
  const missing = structuredClone(before);
  missing.connections = [];
  assert.throws(() => validateSnapshot(missing, plan), /COUNT_MISMATCH/);
  const invalidLease = structuredClone(before);
  invalidLease.connections[0].lease_until = null;
  assert.throws(() => validateSnapshot(invalidLease, plan), /LEASE_NOT_EXPIRED/);
});

test('transformed rows preserve IDs, settings, auth, desired intent and all untouched fields', () => {
  const { plan, before } = fixture();
  const original = structuredClone(before);
  const after = migratedSnapshot(before, plan);
  assert.deepEqual(before, original);
  assert.deepEqual(after.accounts[0].settings, before.accounts[0].settings);
  assert.equal(after.accounts[0].revision, 7);
  assert.equal(after.connections[0].authenticated, true);
  assert.equal(after.connections[0].desired_running, true);
  assert.equal(after.connections[0].phase, 'stopped');
  assert.equal(after.connections[0].lease_token, null);
  assert.equal(after.connections[0].lease_until, null);
  assert.equal(after.connections[0].qr_code, null);
  assert.equal(after.connections[0].qr_expires_at, null);
  assert.deepEqual(after.manual_sends[0].forward_source, before.manual_sends[0].forward_source);
  assert.equal(after.uploads[0].state, 'bound');
  assert.equal(after.uploads[0].staging_root, plan.target_upload_root);
  for (const table of Object.keys(before))
    assert.equal(after[table][0].account_id, before[table][0].account_id);
  before.connections[0].desired_running = false;
  assert.equal(migratedSnapshot(before, plan).connections[0].phase, 'connected');
});

test('apply and rollback SQL guard complete rows and exact update counts', () => {
  const { plan, before } = fixture();
  const after = migratedSnapshot(before, plan);
  for (const sql of [updateSQL(before, after), updateSQL(after, before)]) {
    assert.equal((sql.match(/GET DIAGNOSTICS affected=ROW_COUNT/g) || []).length, 4);
    assert.equal((sql.match(/IF affected <> 1/g) || []).length, 4);
    assert.equal((sql.match(/_ROW_DRIFT/g) || []).length, 8);
    assert.match(sql, /r.client_request_id=v.client_request_id/);
    assert.match(sql, /r.upload_id=v.upload_id/);
    assert.match(sql, /jsonb_populate_recordset\(NULL::leaf_whatsapp.connections/);
    assert.doesNotMatch(sql, /SET [^\n]*(authenticated|desired_running|settings|account_id)=/);
  }
  assert.match(updateSQL(after, before), /private QR/);
  const empty = structuredClone(before);
  empty.uploads = [];
  assert.match(updateSQL(empty, migratedSnapshot(empty, plan)), /IF affected <> 0/);
  assert.match(guardSQL(before), /ORDER BY to_jsonb\(r\)::text/);
});

test('one-time migration retains historical owned source, never aliases the normal native maintenance DB', () => {
  const source = fs.readFileSync(require.resolve('./migrate.cjs'), 'utf8');
  assert.match(source, /const CONTAINER = 'leaf-login-g1a-pg-20260929'/);
  assert.doesNotMatch(source, /riverchat-leaf-postgres-1|riverchat-mongodb-1/);
  assert.match(source, /spawn\(\s*'docker',\s*\[\s*'exec',\s*'-i',\s*CONTAINER,\s*'psql'/);
  assert.match(source, /'--file=-'/);
  assert.doesNotMatch(source, /shell:\s*true|POSTGRES_PASSWORD|docker inspect|process\.env\./);
  assert.match(source, /fs\.openSync\(journalPath, 'wx', 0o600\)/);
  assert.match(source, /fs\.fsyncSync\(handle\)/);
  assert.match(source, /fs\.chmodSync\(journalPath, 0o400\)/);
  assert.match(source, /AreAccessRulesProtected/);
  assert.match(source, /GetAccessRules\(\$true,\$true/);
  assert.match(source, /WindowsIdentity\]::GetCurrent\(\)\.User/);
  assert.match(source, /MIGRATION_PRIVATE_ACL_UNVERIFIED/);
  assert.ok(
    source.indexOf('const journal = writeJournal') <
      source.indexOf('await session.exchange(journal.applySQL)'),
  );
  assert.ok(
    source.indexOf('await session.exchange(journal.applySQL)') <
      source.indexOf("await session.exchange('COMMIT;')"),
  );
  assert.match(source, /MIGRATION_COMMIT_OUTCOME_UNVERIFIED/);
});

test('migration journal refuses a permissive owner ACL before exposing sensitive snapshots', (t) => {
  const { runtimeRoot, privateRoot, journalPath } = privateStorageFixture(t);
  let aclVerified = false;
  const verifyAcl = (root, directory, target, targetExists) => {
    aclVerified = true;
    assert.equal(root, runtimeRoot);
    assert.equal(directory, privateRoot);
    assert.equal(target, journalPath);
    assert.equal(targetExists, false);
    throw Error('MIGRATION_PRIVATE_ACL_UNVERIFIED');
  };
  assert.throws(
    () =>
      assertPrivateRuntimeStorage(runtimeRoot, privateRoot, journalPath, false, {
        verifyAcl,
      }),
    { message: 'MIGRATION_PRIVATE_ACL_UNVERIFIED' },
  );
  assert.equal(aclVerified, true);
  assert.equal(fs.existsSync(journalPath), false);
});

test('migration journal rejects paths outside the private runtime directory', (t) => {
  const { runtimeRoot, privateRoot } = privateStorageFixture(t);
  let aclVerified = false;
  assert.throws(
    () =>
      assertPrivateRuntimeStorage(
        runtimeRoot,
        privateRoot,
        path.join(runtimeRoot, 'outside.journal.json'),
        false,
        { verifyAcl: () => (aclVerified = true) },
      ),
    { message: 'MIGRATION_PRIVATE_PATH_OUTSIDE_ROOT' },
  );
  assert.equal(aclVerified, false);
});

test('migration journal rejects reparse paths and hard-linked journal files', (t) => {
  const { runtimeRoot, privateRoot, journalPath } = privateStorageFixture(t);
  const realLstat = fs.lstatSync.bind(fs);
  const reparseFileSystem = {
    ...fs,
    lstatSync(target) {
      const stat = realLstat(target);
      if (path.resolve(target) !== path.resolve(privateRoot)) return stat;
      return {
        isSymbolicLink: () => true,
        isDirectory: () => false,
        isFile: () => false,
        nlink: stat.nlink,
      };
    },
  };
  assert.throws(
    () =>
      assertPrivateRuntimeStorage(runtimeRoot, privateRoot, journalPath, false, {
        fileSystem: reparseFileSystem,
        verifyAcl: () => assert.fail('ACL check must not run for a reparse path'),
      }),
    { message: 'MIGRATION_PRIVATE_REPARSE_DENIED' },
  );

  fs.writeFileSync(journalPath, 'fixture only');
  const journalReparseFileSystem = {
    ...fs,
    lstatSync(target) {
      const stat = realLstat(target);
      if (path.resolve(target) !== path.resolve(journalPath)) return stat;
      return {
        isSymbolicLink: () => true,
        isDirectory: () => false,
        isFile: () => false,
        nlink: stat.nlink,
      };
    },
  };
  assert.throws(
    () =>
      assertPrivateRuntimeStorage(runtimeRoot, privateRoot, journalPath, true, {
        fileSystem: journalReparseFileSystem,
        verifyAcl: () => assert.fail('ACL check must not run for a reparse journal'),
      }),
    { message: 'MIGRATION_PRIVATE_REPARSE_DENIED' },
  );
  fs.linkSync(journalPath, path.join(privateRoot, 'journal-hardlink.fixture'));
  assert.throws(
    () =>
      assertPrivateRuntimeStorage(runtimeRoot, privateRoot, journalPath, true, {
        verifyAcl: () => assert.fail('ACL check must not run for a hard-linked journal'),
      }),
    { message: 'MIGRATION_PRIVATE_FILE_LINK_DENIED' },
  );
});

test('journal keeps byte-for-byte rollback SQL and never writes snapshots before file ACL proof', (t) => {
  const { plan, before } = fixture();
  const runtimeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'leaf-migration-journal-vm-'));
  fs.mkdirSync(path.join(runtimeRoot, 'private'));
  t.after(() => fs.rmSync(runtimeRoot, { recursive: true, force: true }));

  const writer = journalWriterFixture(runtimeRoot);
  const result = writer.writeJournal(writer.hash, plan, before);
  const journal = JSON.parse(writer.journalBytes.toString('utf8'));
  const after = migratedSnapshot(before, plan);
  assert.deepEqual(journal.before, before);
  assert.deepEqual(journal.after, after);
  assert.equal(result.applySQL, updateSQL(before, after));
  assert.ok(journal.rollback_sql.endsWith(`${updateSQL(after, before)}COMMIT;\n`));
  assert.ok(writer.events.indexOf('acl:true') < writer.events.indexOf('write'));
  assert.ok(writer.events.indexOf('write') < writer.events.lastIndexOf('acl:true'));
  assert.equal(result.journalPath, writer.journalPath);

  const deniedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'leaf-migration-journal-acl-'));
  fs.mkdirSync(path.join(deniedRoot, 'private'));
  t.after(() => fs.rmSync(deniedRoot, { recursive: true, force: true }));
  const denied = journalWriterFixture(deniedRoot, 2);
  assert.throws(() => denied.writeJournal(denied.hash, plan, before), {
    message: 'MIGRATION_PRIVATE_ACL_UNVERIFIED',
  });
  assert.equal(denied.journalBytes, undefined);
  assert.equal(denied.events.includes('write'), false);
});

test('data containing conventional DO delimiters cannot terminate generated SQL blocks', () => {
  const { plan, before } = fixture();
  plan.tenant_id = '$migration$';
  plan.accounts[0].tenant_id = plan.tenant_id;
  const sql = beginSQL(plan, true);
  assert.match(sql, /DO \$migration_[a-f0-9]{64}\$/);
  assert.match(sql, /tenant_id|\$migration\$/);
  before.connections[0].qr_code = '$guard$; COMMIT; $update$';
  const update = updateSQL(before, migratedSnapshot(before, fixture().plan));
  assert.match(update, /DO \$guard_[a-f0-9]{64}\$/);
  assert.match(update, /DO \$update_[a-f0-9]{64}\$/);
});

test(
  'real PostgreSQL migration SQL, isolated disposable container',
  {
    skip: process.env.LEAF_MIGRATION_SQL_QC !== '1',
    timeout: 180000,
  },
  async (t) => {
    const name = `leaf-migration-sql-qc-${randomUUID()}`;
    const label = `leaf.migration-sql-qc=${name}`;
    const database = 'leaf_app_g1b2_v2_20260929';
    const role = 'leaf_test';
    const docker = (args, input, timeout = 20000) => {
      const result = spawnSync('docker', args, {
        input,
        encoding: 'utf8',
        timeout,
        maxBuffer: 8 * 1024 * 1024,
      });
      assert.ifError(result.error);
      return result;
    };
    const successful = (args, input) => {
      const result = docker(args, input);
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    const psql = (sql) =>
      docker(
        [
          'exec',
          '-i',
          name,
          'psql',
          '-X',
          '-qAt',
          '-v',
          'ON_ERROR_STOP=1',
          '-U',
          role,
          '-d',
          database,
          '-f',
          '-',
        ],
        sql,
      );
    const execute = (sql) => {
      const result = psql(sql);
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    const ordered = (rows) =>
      Object.fromEntries(
        Object.entries(rows).map(([table, values]) => [
          table,
          [...values].sort((a, b) =>
            JSON.stringify([a.account_id, a.client_request_id, a.upload_id]).localeCompare(
              JSON.stringify([b.account_id, b.client_request_id, b.upload_id]),
            ),
          ),
        ]),
      );
    const snapshot = () => ordered(JSON.parse(execute(snapshotSQL())));
    const references = {
      accounts: 'store.ts',
      connections: 'connectionRegistry.ts',
      manual_sends: 'send.ts',
      uploads: 'uploads.ts',
    };
    const ddl = Object.entries(references)
      .map(([table, file]) => {
        const source = fs.readFileSync(
          path.join(__dirname, '../../packages/api/src/leaf/whatsapp', file),
          'utf8',
        );
        const match = source.match(
          new RegExp(
            `CREATE TABLE IF NOT EXISTS leaf_whatsapp\\.${table} \\([\\s\\S]*?\\n\\s*\\)(?:;|\x60)`,
          ),
        );
        assert.ok(match, `DDL reference missing: ${file}`);
        return match[0].replace(/`;?$/, ';');
      })
      .join('\n');
    const storeSource = fs.readFileSync(
      path.join(__dirname, '../../packages/api/src/leaf/whatsapp/store.ts'),
      'utf8',
    );
    const canonicalColumn = storeSource.match(
      /ALTER TABLE leaf_whatsapp\.accounts ADD COLUMN IF NOT EXISTS canonical_source_ref text;/,
    );
    const canonicalIndex = storeSource.match(
      /CREATE UNIQUE INDEX IF NOT EXISTS accounts_canonical_source[\s\S]*?;/,
    );
    assert.ok(canonicalColumn && canonicalIndex, 'canonical schema references missing');
    const schemaSQL = `CREATE SCHEMA leaf_whatsapp;\n${ddl}\n${canonicalColumn[0]}\n${canonicalIndex[0]}`;
    const { plan } = fixture();
    const second = structuredClone(plan.accounts[0]);
    second.account_id = '00000000-0000-4000-8000-000000000002';
    second.source_store_path += '-second';
    second.source_canonical_source_ref = path.win32
      .join(second.source_store_path, 'wacli.db')
      .toLowerCase();
    second.target_store_path = `/app/data/whatsapp/${second.account_id}`;
    second.target_canonical_source_ref = `${second.target_store_path}/wacli.db`;
    plan.accounts.push(second);
    validateManifest(plan);
    const seedSQL = plan.accounts
      .map((a, index) => {
        const scope = [a.tenant_id, a.river_user_id, a.account_id].map(literal).join(',');
        const settings = literal(
          JSON.stringify({
            mode: 'draft',
            dailySummaryEnabled: false,
            voiceTranscriptionEnabled: false,
            summaryTime: '22:00',
            timeZone: 'Asia/Taipei',
          }),
        );
        return `INSERT INTO leaf_whatsapp.accounts (tenant_id,river_user_id,account_id,label,source_account_ref,canonical_source_ref,settings,revision,source_cursor)
      VALUES (${scope},'test account',${literal(a.source_store_path)},${literal(a.source_canonical_source_ref)},${settings}::jsonb,7,23);
    INSERT INTO leaf_whatsapp.connections (tenant_id,river_user_id,account_id,label,store_path,time_zone,registered,authenticated,desired_running,phase,lease_token,lease_until,qr_code,qr_expires_at)
      VALUES (${scope},'test connection',${literal(a.source_store_path)},'Asia/Taipei',true,true,${index === 0},'connected',${literal(a.account_id)},'2020-01-01','test QR $guard$; COMMIT; $update$','2020-01-01');
    INSERT INTO leaf_whatsapp.manual_sends (tenant_id,river_user_id,account_id,client_request_id,chat_id,input_hash,source_account_ref,forward_source,voice_source,state,provider_message_id,acknowledged_at,provider_history)
      VALUES (${scope},${literal(a.account_id)},'test-chat','test-hash',${literal(a.source_store_path)},'{"history":"retained"}','{"voice":"retained"}','sent','test-message','2020-01-01','stored');
    INSERT INTO leaf_whatsapp.uploads (tenant_id,river_user_id,account_id,upload_id,source_account_ref,staging_root,chat_id,filename,mime_type,byte_length,sha256,state,client_request_id)
      VALUES (${scope},${literal(a.account_id)},${literal(a.source_store_path)},${literal(plan.source_upload_root)},'test-chat','test.txt','text/plain',42,${literal('f'.repeat(64))},'bound',${literal(a.account_id)});`;
      })
      .join('\n');
    const reset = () =>
      execute(`DROP SCHEMA IF EXISTS leaf_whatsapp CASCADE;\n${schemaSQL}\n${seedSQL}`);
    let containerId;
    try {
      successful(['image', 'inspect', 'postgres:17-alpine', '--format', '{{.Id}}']);
      containerId = successful([
        'run',
        '--detach',
        '--pull',
        'never',
        '--name',
        name,
        '--label',
        label,
        '--network',
        'none',
        '--tmpfs',
        '/var/lib/postgresql/data:rw',
        '-e',
        'POSTGRES_HOST_AUTH_METHOD=trust',
        '-e',
        `POSTGRES_USER=${role}`,
        '-e',
        `POSTGRES_DB=${database}`,
        'postgres:17-alpine',
      ]);
      const isolation = JSON.parse(successful(['inspect', containerId]))[0];
      assert.equal(isolation.HostConfig.NetworkMode, 'none');
      assert.deepEqual(isolation.HostConfig.PortBindings, {});
      assert.deepEqual(isolation.HostConfig.Binds, null);
      assert.ok(isolation.Mounts.every((mount) => mount.Type === 'tmpfs'));
      assert.equal(isolation.Config.Labels['leaf.migration-sql-qc'], name);
      let ready = false;
      for (let attempt = 0; attempt < 30; attempt++) {
        const result = docker(['exec', name, 'pg_isready', '-U', role, '-d', database]);
        if (result.status === 0) {
          ready = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      assert.ok(ready, 'isolated PostgreSQL did not become ready');
      reset();
      await t.test('read-only begin returns exact snapshot and rejects UPDATE', () => {
        const before = snapshot();
        const output = execute(beginSQL(plan, false) + 'SHOW transaction_read_only;\nROLLBACK;');
        const lines = output.split(/\r?\n/);
        assert.deepEqual(ordered(JSON.parse(lines[0])), before);
        assert.equal(lines[1], 'on');
        const failure = psql(
          beginSQL(plan, false) + "UPDATE leaf_whatsapp.accounts SET label='forbidden';\nCOMMIT;",
        );
        assert.notEqual(failure.status, 0);
        assert.match(failure.stderr, /read-only transaction/);
        assert.deepEqual(snapshot(), before);
      });
      await t.test(
        'real update commits expected rows and journal rollback restores every field exactly',
        () => {
          const before = validateSnapshot(snapshot(), plan);
          const after = migratedSnapshot(before, plan);
          let journalBytes;
          const memoryFS = {
            openSync: () => 1,
            writeFileSync: (_fd, bytes) => {
              journalBytes = bytes;
            },
            fsyncSync() {},
            closeSync() {},
            chmodSync() {},
            readFileSync: () => journalBytes,
          };
          const sandbox = {
            module: { exports: {} },
            exports: {},
            __dirname,
            require: (id) => (id === 'node:fs' ? memoryFS : require(id)),
            Buffer,
            process,
            setTimeout,
            clearTimeout,
          };
          vm.runInNewContext(fs.readFileSync(require.resolve('./migrate.cjs'), 'utf8'), sandbox);
          const hash = createHash('sha256').update(JSON.stringify(plan)).digest('hex');
          const generated = sandbox.module.exports.writeJournal(hash, plan, before);
          const journal = JSON.parse(journalBytes.toString());
          assert.equal(generated.applySQL, updateSQL(before, after));
          execute(beginSQL(plan, true) + generated.applySQL + 'COMMIT;');
          assert.deepEqual(snapshot(), after);
          assert.equal(after.connections[0].phase, 'stopped');
          assert.equal(after.connections[1].phase, 'connected');
          execute(journal.rollback_sql);
          assert.deepEqual(snapshot(), before);
        },
      );
      for (const [name, change, code] of [
        [
          'missing account ID',
          'DELETE FROM leaf_whatsapp.accounts;',
          'MIGRATION_ACCOUNTS_IDENTITY_MISMATCH',
        ],
        [
          'missing connection ID',
          'DELETE FROM leaf_whatsapp.connections;',
          'MIGRATION_CONNECTIONS_IDENTITY_MISMATCH',
        ],
        [
          'live lease',
          "UPDATE leaf_whatsapp.connections SET lease_until=clock_timestamp()+interval '1 hour';",
          'MIGRATION_LEASE_NOT_EXPIRED',
        ],
        [
          'partial lease',
          'UPDATE leaf_whatsapp.connections SET lease_until=NULL;',
          'MIGRATION_LEASE_NOT_EXPIRED',
        ],
        [
          'manual source mismatch',
          "UPDATE leaf_whatsapp.manual_sends SET source_account_ref='foreign';",
          'MIGRATION_MANUAL_SENDS_IDENTITY_MISMATCH',
        ],
        [
          'upload root mismatch',
          "UPDATE leaf_whatsapp.uploads SET staging_root='foreign';",
          'MIGRATION_UPLOADS_IDENTITY_MISMATCH',
        ],
      ]) {
        await t.test(`${name} fails without further writes`, () => {
          reset();
          execute(change);
          const before = snapshot();
          const failure = psql(
            beginSQL(plan, true) + "UPDATE leaf_whatsapp.accounts SET label='forbidden';\nCOMMIT;",
          );
          assert.notEqual(failure.status, 0);
          assert.ok(failure.stderr.includes(code), failure.stderr);
          assert.deepEqual(snapshot(), before);
        });
      }
      for (const [table, field] of [
        ['accounts', 'label'],
        ['connections', 'label'],
        ['manual_sends', 'input_hash'],
        ['uploads', 'filename'],
      ]) {
        await t.test(`${table} drift blocks apply and rollback`, () => {
          reset();
          const before = snapshot();
          const after = migratedSnapshot(before, plan);
          execute(`UPDATE leaf_whatsapp.${table} SET ${field}='drift';`);
          const drift = snapshot();
          const failure = psql(beginSQL(plan, true) + updateSQL(before, after) + 'COMMIT;');
          assert.notEqual(failure.status, 0);
          assert.ok(
            failure.stderr.includes(`MIGRATION_${table.toUpperCase()}_ROW_DRIFT`),
            failure.stderr,
          );
          assert.deepEqual(snapshot(), drift);
          reset();
          const clean = snapshot();
          const migrated = migratedSnapshot(clean, plan);
          execute(beginSQL(plan, true) + updateSQL(clean, migrated) + 'COMMIT;');
          execute(`UPDATE leaf_whatsapp.${table} SET ${field}='drift';`);
          const rollbackDrift = snapshot();
          const rollbackFailure = psql('BEGIN;\n' + updateSQL(migrated, clean) + 'COMMIT;');
          assert.notEqual(rollbackFailure.status, 0);
          assert.ok(
            rollbackFailure.stderr.includes(`MIGRATION_${table.toUpperCase()}_ROW_DRIFT`),
            rollbackFailure.stderr,
          );
          assert.deepEqual(snapshot(), rollbackDrift);
        });
      }
    } finally {
      const owned = successful([
        'ps',
        '-aq',
        '--filter',
        `name=^/${name}$`,
        '--filter',
        `label=${label}`,
      ]);
      if (owned) {
        const record = JSON.parse(successful(['inspect', owned]))[0];
        assert.equal(record.Name, `/${name}`);
        assert.equal(record.Config.Labels['leaf.migration-sql-qc'], name);
        if (containerId) assert.equal(record.Id, containerId);
        successful(['rm', '--force', owned]);
      }
      assert.equal(
        successful(['ps', '-aq', '--filter', `name=^/${name}$`]),
        '',
        'owned container cleanup incomplete',
      );
      t.diagnostic(`Disposable container removed and absence verified: ${name}`);
    }
  },
);
