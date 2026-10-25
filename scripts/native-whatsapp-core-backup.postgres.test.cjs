'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const worker = require('./native-whatsapp-backup.cjs');
const container = process.env.WHATSAPP_OUTBOX_SYNTHETIC_CONTAINER;
const enabled = Boolean(container);
const root = path.resolve(__dirname, '..');
const common = path.join(__dirname, 'native-whatsapp-backup.ps1');
function docker(args, input) {
  if (container !== 'wa-outbox-postgres') throw Error('SYNTHETIC_CONTAINER_REQUIRED');
  return execFileSync('docker', args, {
    input,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
  });
}
function sql(text, database = 'wa_outbox_synthetic') {
  if (!['wa_outbox_synthetic', 'wa_outbox_restore'].includes(database))
    throw Error('SYNTHETIC_DATABASE_REQUIRED');
  return docker(
    [
      'exec',
      '-i',
      container,
      'psql',
      '-X',
      '-q',
      '-A',
      '-t',
      '-U',
      'wa_outbox_test',
      '-d',
      database,
      '-v',
      'ON_ERROR_STOP=1',
      '--file=-',
    ],
    text,
  ).trim();
}
function ps(body) {
  return execFileSync(
    'pwsh.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(
        `$ErrorActionPreference='Stop';. '${common.replaceAll("'", "''")}';${body}`,
        'utf16le',
      ).toString('base64'),
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 30000 },
  ).trim();
}
function coreSnapshot(version, database) {
  const pairs = ps(`Get-NativeCoreTableSql ${version}`);
  return JSON.parse(
    sql(
      `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL TIME ZONE 'UTC';
    SELECT json_build_object('core_table_set_version',${version},'core_tables',json_build_object(${pairs})); ROLLBACK;`,
      database,
    ),
  );
}
function compare(before, after) {
  return JSON.parse(
    ps(
      `$a='${JSON.stringify(before)}'|ConvertFrom-Json;$b='${JSON.stringify(after)}'|ConvertFrom-Json;Assert-NativeCoreTables $a $b|ConvertTo-Json -Depth 10 -Compress`,
    ),
  );
}
function createFixture(version) {
  sql('DROP SCHEMA IF EXISTS leaf_whatsapp CASCADE; CREATE SCHEMA leaf_whatsapp;');
  const accountSource = fs.readFileSync(
    path.join(root, 'packages/api/src/leaf/whatsapp/store.ts'),
    'utf8',
  );
  const accounts = accountSource.match(
    /CREATE TABLE IF NOT EXISTS leaf_whatsapp\.accounts \([\s\S]*?\n\s*\);/,
  );
  assert.ok(accounts, 'use the actual accounts schema');
  sql(accounts[0]);
  sql(`INSERT INTO leaf_whatsapp.accounts (tenant_id,river_user_id,account_id,label,source_account_ref,settings)
    VALUES ('synthetic','synthetic-user','synthetic-account','Synthetic','/synthetic/wacli.db',
      '{"mode":"draft","dailySummaryEnabled":false,"summaryTime":"22:00","timeZone":"UTC"}');`);
  if ([1, 2].includes(version)) {
    const source = fs.readFileSync(
      path.join(root, 'packages/api/src/leaf/whatsapp/send.ts'),
      'utf8',
    );
    const approval = source.match(
      /CREATE TABLE IF NOT EXISTS leaf_whatsapp\.approved_replies \([\s\S]*?\n\s*\)`/,
    );
    assert.ok(approval, 'use the actual approved-replies schema');
    sql(approval[0].slice(0, -1));
    sql(`INSERT INTO leaf_whatsapp.approved_replies
      (tenant_id,river_user_id,account_id,approval_id,conversation_id,assistant_message_id,text,recipients,work_references,source_account_ref)
      VALUES ('synthetic','synthetic-user','synthetic-account','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        'synthetic-conversation','synthetic-assistant','Exact approved text',ARRAY['synthetic-chat'],'[]','/synthetic/wacli.db');`);
  }
  if ([2, 3].includes(version)) {
    const source = fs.readFileSync(
      path.join(root, 'packages/data-schemas/src/methods/whatsappActionOutbox.ts'),
      'utf8',
    );
    const outbox = source.match(
      /CREATE TABLE IF NOT EXISTS leaf_whatsapp\.action_outbox \([\s\S]*?\n\)`/,
    );
    assert.ok(outbox, 'use the actual outbox schema');
    sql(outbox[0].slice(0, -1));
    sql(`INSERT INTO leaf_whatsapp.action_outbox (tenant_id,user_id,event_id,stream_key,payload,last_error_code)
      VALUES ('synthetic','synthetic-user','synthetic-event','synthetic-stream','{"content":"Exact original text"}','MONGO_UNAVAILABLE');`);
  }
}

for (const version of [0, 1, 2, 3]) {
  test(
    `core table-set ${version}: actual pg_dump/pg_restore preserves source parity and rejects drift`,
    { skip: !enabled },
    () => {
      const inspected = JSON.parse(docker(['inspect', container]))[0];
      assert.equal(inspected.Id, process.env.WHATSAPP_OUTBOX_SYNTHETIC_CONTAINER_ID);
      assert.equal(inspected.Name, '/wa-outbox-postgres');
      assert.equal(Object.keys(inspected.HostConfig.PortBindings ?? {}).length, 0);
      assert.equal(inspected.Mounts.filter((mount) => mount.Type === 'bind').length, 0);
      createFixture(version);
      const names = JSON.parse(
        sql(
          "SELECT json_agg(table_name ORDER BY table_name) FROM information_schema.tables WHERE table_schema='leaf_whatsapp'",
        ),
      );
      assert.equal(
        Number(
          ps(`Resolve-NativeCoreTableSetVersion @(${names.map((name) => `'${name}'`).join(',')})`),
        ),
        version,
      );
      const before = coreSnapshot(version, 'wa_outbox_synthetic');
      worker.validateCoreSnapshot(before);
      docker([
        'exec',
        container,
        'pg_dump',
        '-U',
        'wa_outbox_test',
        '-d',
        'wa_outbox_synthetic',
        '-Fc',
        '-f',
        `/tmp/core-${version}.dump`,
      ]);
      docker([
        'exec',
        container,
        'dropdb',
        '-U',
        'wa_outbox_test',
        '--if-exists',
        '--force',
        'wa_outbox_restore',
      ]);
      docker(['exec', container, 'createdb', '-U', 'wa_outbox_test', 'wa_outbox_restore']);
      docker([
        'exec',
        container,
        'pg_restore',
        '-U',
        'wa_outbox_test',
        '-d',
        'wa_outbox_restore',
        '--exit-on-error',
        `/tmp/core-${version}.dump`,
      ]);
      const after = coreSnapshot(version, 'wa_outbox_restore');
      assert.deepEqual(after, before);
      const verified = compare(before, after);
      assert.equal(verified.table_set_version, version);
      if (version) {
        const table = worker.CORE_TABLES_BY_VERSION[version][0];
        sql(
          table.endsWith('action_outbox')
            ? `UPDATE ${table} SET payload='changed'`
            : `UPDATE ${table} SET text='changed'`,
          'wa_outbox_restore',
        );
        const changed = coreSnapshot(version, 'wa_outbox_restore');
        assert.throws(() => compare(before, changed), /NATIVE_BACKUP_CORE_TABLE_RESTORE_MISMATCH/);
        sql(`DROP TABLE ${table} CASCADE`, 'wa_outbox_restore');
        assert.throws(() => coreSnapshot(version, 'wa_outbox_restore'));
      }
      sql('CREATE TABLE leaf_whatsapp.unexpected (id int);');
      const unknown = JSON.parse(
        sql(
          "SELECT json_agg(table_name ORDER BY table_name) FROM information_schema.tables WHERE table_schema='leaf_whatsapp'",
        ),
      );
      assert.throws(
        () =>
          ps(
            `Resolve-NativeCoreTableSetVersion @(${unknown.map((name) => `'${name}'`).join(',')})`,
          ),
        /NATIVE_BACKUP_CORE_TABLE_SET_INVALID/,
      );
    },
  );
}
