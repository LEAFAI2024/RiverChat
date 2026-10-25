'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { execFileSync } = require('node:child_process');
const common = path.join(__dirname, 'native-whatsapp-backup.ps1');
const worker = require('./native-whatsapp-backup.cjs');
const companySchema = path.join(
  __dirname,
  '..',
  'packages',
  'api',
  'src',
  'leaf',
  'whatsapp-company-lines',
  'postgres.ts',
);
const companyPolicySchema = path.join(
  __dirname,
  '..',
  'packages',
  'data-schemas',
  'src',
  'methods',
  'whatsappCompanyPolicy.ts',
);
const backupContract = path.join(
  __dirname,
  '..',
  'infrastructure',
  'runtime',
  'whatsapp-backup.md',
);
function ps(body) {
  return execFileSync(
    'pwsh.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(
        `$ErrorActionPreference='Stop';. '${common.replaceAll("'", "''")}';${body};exit 0`,
        'utf16le',
      ).toString('base64'),
    ],
    { encoding: 'utf8', stdio: 'pipe', windowsHide: true, timeout: 25000 },
  );
}
function validSnapshot() {
  const accountId = '12345678-1234-1234-1234-123456789abc',
    source = `/app/data/whatsapp/${accountId}`;
  return {
    database: 'leaf_app_g1b2_v2_20260929',
    role: 'leaf_test',
    system_identifier: '123456789',
    advisory_locks: 0,
    other_sessions: 0,
    captured_at: '2026-10-12T00:00:00.000Z',
    accounts: [
      {
        tenant_id: 'tenant-test',
        river_user_id: 'operator-test',
        account_id: accountId,
        source_account_ref: source,
        canonical_source_ref: `${source}/wacli.db`,
      },
    ],
    connections: [
      {
        tenant_id: 'tenant-test',
        river_user_id: 'operator-test',
        account_id: accountId,
        store_path: source,
        desired_running: false,
        authenticated: false,
        lease_token: null,
        lease_until: null,
      },
    ],
    manual_sends: [],
    uploads: [],
    company_table_set_version: worker.COMPANY_TABLE_SET_VERSION,
    company_tables: Object.fromEntries(
      worker.COMPANY_TABLES.map((table) => [
        table,
        { row_count: 0, row_fingerprint: 'd41d8cd98f00b204e9800998ecf8427e' },
      ]),
    ),
  };
}

test('core extension versions keep all four known sets and reject invented or malformed coverage', () => {
  for (const [version, tables] of Object.entries(worker.CORE_TABLES_BY_VERSION)) {
    const snapshot = {
      core_table_set_version: Number(version),
      core_tables: Object.fromEntries(
        tables.map((name) => [name, { row_count: 1, row_fingerprint: 'a'.repeat(32) }]),
      ),
    };
    assert.equal(worker.validateCoreSnapshot(snapshot), snapshot);
    assert.throws(
      () =>
        worker.validateCoreSnapshot({
          ...snapshot,
          core_tables: {
            ...snapshot.core_tables,
            'leaf_whatsapp.unexpected': { row_count: 0, row_fingerprint: 'a'.repeat(32) },
          },
        }),
      /CORE_TABLE_SET_INVALID/,
    );
    if (tables.length) {
      const missing = structuredClone(snapshot);
      delete missing.core_tables[tables[0]];
      assert.throws(() => worker.validateCoreSnapshot(missing), /CORE_TABLE_SET_INVALID/);
      const oversized = structuredClone(snapshot);
      oversized.core_tables[tables[0]].row_count = 100001;
      assert.throws(() => worker.validateCoreSnapshot(oversized), /CORE_TABLE_SNAPSHOT_INVALID/);
    }
  }
  assert.throws(
    () => worker.validateCoreSnapshot({ core_table_set_version: 4, core_tables: {} }),
    /CORE_TABLE_SET_INVALID/,
  );
  assert.throws(
    () => worker.validateCoreSnapshot({ core_table_set_version: 0 }),
    /CORE_TABLE_SET_INVALID/,
  );
});

test('PowerShell core discovery, comparison and manifest contracts preserve historical coverage limits', () => {
  ps(`
 if((Resolve-NativeCoreTableSetVersion @('accounts')) -ne 0){throw 'CORE_ABSENCE_INVALID'}
 if((Resolve-NativeCoreTableSetVersion @('approved_replies')) -ne 1){throw 'CORE_APPROVAL_VERSION_INVALID'}
 if((Resolve-NativeCoreTableSetVersion @('approved_replies','action_outbox')) -ne 2){throw 'CORE_CURRENT_VERSION_INVALID'}
 if((Resolve-NativeCoreTableSetVersion @('action_outbox')) -ne 3){throw 'CORE_OUTBOX_VERSION_INVALID'}
 $failed=$false;try{Resolve-NativeCoreTableSetVersion @('unexpected')}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_CORE_TABLE_SET_INVALID'){throw};$failed=$true};if(-not $failed){throw 'UNKNOWN_CORE_ACCEPTED'}
 foreach($v in @(0,1,2,3)){
   $rows=[ordered]@{};foreach($table in (Get-NativeCoreTableMap $v).Keys){$rows[$table]=@{row_count=1;row_fingerprint=('a'*32)}}
   $snapshot=[pscustomobject]@{core_table_set_version=$v;core_tables=($rows|ConvertTo-Json|ConvertFrom-Json)}
   [void](Assert-NativeCoreTables $snapshot $snapshot)
   $manifest=[pscustomobject]@{format_version=5;core_table_set_version=$v;snapshot=$snapshot}
   if(-not (Assert-NativeManifestCoreTableSetVersion $manifest)){throw 'CORE_MANIFEST_INVALID'}
   $manifest.core_table_set_version=99;$failed=$false;try{Assert-NativeManifestCoreTableSetVersion $manifest}catch{$failed=$true};if(-not $failed){throw 'MISMATCH_CORE_ACCEPTED'}
 }
 if(Assert-NativeManifestCoreTableSetVersion ([pscustomobject]@{format_version=4})){throw 'OLD_BACKUP_INVENTED_CORE_COVERAGE'}
 `);
});
test('native company snapshot table contract matches every actual PostgreSQL schema table', () => {
  const additionalSchemas = [
    'whatsappAccess.ts',
    'whatsappEnrollment.ts',
    'whatsappSummary.ts',
    'whatsappPreferences.ts',
    'whatsappRegistry.ts',
  ].map((file) => path.join(path.dirname(companyPolicySchema), file));
  const source = [companySchema, companyPolicySchema, ...additionalSchemas]
    .map((file) => fs.readFileSync(file, 'utf8'))
    .join('\n');
  const actualKeys = new Map(),
    marker = 'CREATE TABLE IF NOT EXISTS ';
  for (let offset = 0; (offset = source.indexOf(marker, offset)) >= 0;) {
    const nameStart = offset + marker.length,
      open = source.indexOf('(', nameStart),
      close = source.indexOf(')`', open);
    assert.notEqual(open, -1, `schema table opening not found at ${offset}`);
    assert.notEqual(close, -1, `schema table closing not found at ${offset}`);
    const name = source.slice(nameStart, open).trim(),
      body = source.slice(open + 1, close);
    const primaryKey =
      body.match(/PRIMARY KEY\s*\(([^)]+)\)/) || body.match(/^ {4}([a-z_]+) [^\n]*PRIMARY KEY/m);
    assert.ok(primaryKey, `primary key not found for ${name}`);
    actualKeys.set(name, primaryKey[1].replace(/\s/g, ''));
    offset = close + 2;
  }
  const actual = [...actualKeys.keys()].sort();
  assert.equal(
    actual.length,
    33,
    'update the explicit native backup table contract for every schema addition',
  );
  assert.deepEqual([...worker.COMPANY_TABLES].sort(), actual);
  const legacy = actual.filter(
    (table) =>
      table !== 'leaf_whatsapp_company.source_scan_state' &&
      ![
        'line_policies',
        'project_lines',
        'line_grants',
        'project_line_events',
        'line_enrollment_attempts',
        'line_enrollments',
        'summary_state',
        'daily_summaries',
        'user_chat_preferences',
        'companies',
        'company_numbers',
        'project_companies',
        'registry_events',
        'number_user_assignments',
        'number_user_assignment_events',
        'line_display_name_events',
      ].some((name) => table === `leaf_whatsapp_company.${name}`),
  );
  assert.equal(legacy.length, 17);
  assert.deepEqual([...worker.COMPANY_TABLES_V1].sort(), legacy);
  const documented = [
    ...fs.readFileSync(backupContract, 'utf8').matchAll(/`(leaf_whatsapp_company\.[a-z_]+)`/g),
  ]
    .map((match) => match[1])
    .sort();
  assert.deepEqual(
    documented,
    [...worker.COMPANY_TABLES_V7].sort(),
    'runtime backup contract must enumerate every supported current or historical table exactly once',
  );
  const powershellEntries = ps(
    '$companyLineTables.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }',
  )
    .trim()
    .split(/\r?\n/);
  const powershellKeys = powershellEntries
    .map((entry) => entry.slice(0, entry.indexOf('=')))
    .sort();
  assert.deepEqual(powershellKeys, actual);
  const powershellPrimaryKeys = new Map(
    powershellEntries.map((entry) => {
      const separator = entry.indexOf('=');
      return [entry.slice(0, separator), entry.slice(separator + 1)];
    }),
  );
  assert.deepEqual(
    [...powershellPrimaryKeys].sort(([a], [b]) => a.localeCompare(b)),
    [...actualKeys].sort(([a], [b]) => a.localeCompare(b)),
  );
  const powershellLegacyEntries = ps(
    '$companyLineTablesV1.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }',
  )
    .trim()
    .split(/\r?\n/);
  assert.deepEqual(
    powershellLegacyEntries.map((entry) => entry.slice(0, entry.indexOf('='))).sort(),
    legacy,
  );
  const snapshot = validSnapshot();
  assert.equal(worker.validateSnapshot(snapshot), snapshot);
});
test('legacy v1 to v3 snapshots keep exact table sets while v4 requires registry tables', () => {
  const current = validSnapshot();
  assert.equal(current.company_table_set_version, 6);
  assert.equal(worker.validateSnapshot(current), current);

  const legacy = {
    ...current,
    company_table_set_version: 1,
    company_tables: Object.fromEntries(
      worker.COMPANY_TABLES_V1.map((table) => [table, current.company_tables[table]]),
    ),
  };
  assert.equal(worker.validateSnapshot(legacy), legacy);

  const previous = {
    ...current,
    company_table_set_version: 2,
    company_tables: Object.fromEntries(
      worker.COMPANY_TABLES_V2.map((table) => [table, current.company_tables[table]]),
    ),
  };
  assert.equal(worker.validateSnapshot(previous), previous);

  const v3 = {
    ...current,
    company_table_set_version: 3,
    company_tables: Object.fromEntries(
      worker.COMPANY_TABLES_V3.map((table) => [
        table,
        { row_count: 0, row_fingerprint: 'd41d8cd98f00b204e9800998ecf8427e' },
      ]),
    ),
  };
  assert.equal(worker.validateSnapshot(v3), v3);
  const missingRegistry = structuredClone(current);
  delete missingRegistry.company_tables['leaf_whatsapp_company.companies'];
  assert.throws(
    () => worker.validateSnapshot(missingRegistry),
    /NATIVE_BACKUP_COMPANY_TABLE_SET_INVALID/,
  );
  const incorrectlyLabelledOldSnapshot = { ...v3, company_table_set_version: 6 };
  assert.throws(
    () => worker.validateSnapshot(incorrectlyLabelledOldSnapshot),
    /NATIVE_BACKUP_COMPANY_TABLE_SET_INVALID/,
  );

  const withLegacyGrants = {
    ...current,
    company_table_set_version: 7,
    company_tables: {
      ...current.company_tables,
      'leaf_whatsapp_company.line_grants': { row_count: 1, row_fingerprint: 'a'.repeat(32) },
    },
  };
  assert.equal(worker.validateSnapshot(withLegacyGrants), withLegacyGrants);
  assert.throws(
    () => worker.validateSnapshot({ ...withLegacyGrants, company_table_set_version: 6 }),
    /NATIVE_BACKUP_COMPANY_TABLE_SET_INVALID/,
  );
  assert.throws(
    () => worker.validateSnapshot({ ...current, company_table_set_version: 7 }),
    /NATIVE_BACKUP_COMPANY_TABLE_SET_INVALID/,
  );

  for (const [version, tables] of [
    [4, worker.COMPANY_TABLES_V4],
    [5, worker.COMPANY_TABLES_V5],
  ]) {
    const older = {
      ...current,
      company_table_set_version: version,
      company_tables: Object.fromEntries(
        tables.map((table) => [
          table,
          { row_count: 0, row_fingerprint: 'd41d8cd98f00b204e9800998ecf8427e' },
        ]),
      ),
    };
    assert.equal(worker.validateSnapshot(older), older);
  }
  const missingNameAudit = structuredClone(current);
  delete missingNameAudit.company_tables['leaf_whatsapp_company.line_display_name_events'];
  assert.throws(
    () => worker.validateSnapshot(missingNameAudit),
    /NATIVE_BACKUP_COMPANY_TABLE_SET_INVALID/,
  );

  const missingPolicy = structuredClone(current);
  delete missingPolicy.company_tables['leaf_whatsapp_company.line_policies'];
  assert.throws(
    () => worker.validateSnapshot(missingPolicy),
    /NATIVE_BACKUP_COMPANY_TABLE_SET_INVALID/,
  );

  const missingScanState = structuredClone(current);
  delete missingScanState.company_tables['leaf_whatsapp_company.source_scan_state'];
  assert.throws(
    () => worker.validateSnapshot(missingScanState),
    /NATIVE_BACKUP_COMPANY_TABLE_SET_INVALID/,
  );
  const legacyWithNewTable = {
    ...legacy,
    company_tables: {
      ...legacy.company_tables,
      'leaf_whatsapp_company.source_scan_state':
        current.company_tables['leaf_whatsapp_company.source_scan_state'],
    },
  };
  assert.throws(
    () => worker.validateSnapshot(legacyWithNewTable),
    /NATIVE_BACKUP_COMPANY_TABLE_SET_INVALID/,
  );
});
test('backup manifests reject a company table version that differs from the snapshot', () => {
  ps(`
 $manifest=[pscustomobject]@{company_table_set_version=1;snapshot=[pscustomobject]@{company_table_set_version=1}}
 if(-not (Assert-NativeManifestCompanyTableSetVersion $manifest)){throw 'MATCHING_V1_REJECTED'}
 $manifest.snapshot.company_table_set_version=2
 $failed=$false;try{Assert-NativeManifestCompanyTableSetVersion $manifest}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_MANIFEST_INVALID'){throw};$failed=$true};if(-not $failed){throw 'MISMATCHED_V1_V2_ACCEPTED'}
 $manifest.company_table_set_version=2
 $manifest.snapshot.company_table_set_version=1
 $failed=$false;try{Assert-NativeManifestCompanyTableSetVersion $manifest}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_MANIFEST_INVALID'){throw};$failed=$true};if(-not $failed){throw 'MISMATCHED_V2_V1_ACCEPTED'}
 `);
});
test('pre-migration company schema absence is explicit and cannot hide invented tables', () => {
  const snapshot = validSnapshot();
  snapshot.company_table_set_version = 0;
  snapshot.company_tables = {};
  assert.equal(worker.validateSnapshot(snapshot), snapshot);
  snapshot.company_tables[worker.COMPANY_TABLES[0]] = {
    row_count: 0,
    row_fingerprint: 'd41d8cd98f00b204e9800998ecf8427e',
  };
  assert.throws(() => worker.validateSnapshot(snapshot), /NATIVE_BACKUP_COMPANY_TABLE_SET_INVALID/);
  assert.match(
    ps(`
      $empty=[pscustomobject]@{company_table_set_version=0;company_tables=[pscustomobject]@{}}
      [void](Assert-NativeCompanyTableSnapshot $empty)
      $verified=Assert-NativeCompanyTables $empty $empty
      if($verified.table_set_version -ne 0 -or @($verified.tables).Count -ne 0){throw 'PRE_MIGRATION_COMPARISON_FAILED'}
      'PRE_MIGRATION_COMPARISON_PASSED'
    `),
    /PRE_MIGRATION_COMPARISON_PASSED/,
  );
});
test('company schema presence discovery rejects partial schemas', () => {
  assert.match(
    ps(`
      function Invoke-OwnedDockerProcess {param($Arguments,$InputText,$TimeoutSeconds);return '{"schema_exists":false,"tables":[]}' }
      if((Get-NativeCompanyTableSetMode ('a'*64) 'leaf_test' 'leaf_app_g1b2_v2_20260929') -ne 0){throw 'ABSENCE_NOT_DETECTED'}
      $legacyNames=@((Get-NativeCompanyTableMap 1).Keys|ForEach-Object {($_ -split '\\.')[1]})
      function Invoke-OwnedDockerProcess {param($Arguments,$InputText,$TimeoutSeconds);return (@{schema_exists=$true;tables=$legacyNames}|ConvertTo-Json -Compress)}
      if((Get-NativeCompanyTableSetMode ('a'*64) 'leaf_test' 'leaf_app_g1b2_v2_20260929') -ne 1){throw 'LEGACY_SCHEMA_NOT_DETECTED'}
      $currentNames=@((Get-NativeCompanyTableMap 2).Keys|ForEach-Object {($_ -split '\\.')[1]})
      function Invoke-OwnedDockerProcess {param($Arguments,$InputText,$TimeoutSeconds);return (@{schema_exists=$true;tables=$currentNames}|ConvertTo-Json -Compress)}
      if((Get-NativeCompanyTableSetMode ('a'*64) 'leaf_test' 'leaf_app_g1b2_v2_20260929') -ne 2){throw 'CURRENT_SCHEMA_NOT_DETECTED'}
      function Invoke-OwnedDockerProcess {param($Arguments,$InputText,$TimeoutSeconds);return '{"schema_exists":true,"tables":["lines"]}' }
      try{[void](Get-NativeCompanyTableSetMode ('a'*64) 'leaf_test' 'leaf_app_g1b2_v2_20260929');throw 'PARTIAL_SCHEMA_ACCEPTED'}
      catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_COMPANY_TABLE_SET_INVALID'){throw}}
      'SCHEMA_DISCOVERY_PASSED'
    `),
    /SCHEMA_DISCOVERY_PASSED/,
  );
});
test('native snapshot validation fails closed on missing, invented, malformed or oversized company tables', () => {
  for (const mutate of [
    (snapshot) => {
      delete snapshot.company_tables[worker.COMPANY_TABLES[0]];
    },
    (snapshot) => {
      snapshot.company_tables['leaf_whatsapp_company.not_in_schema'] = {
        row_count: 0,
        row_fingerprint: 'd41d8cd98f00b204e9800998ecf8427e',
      };
    },
    (snapshot) => {
      snapshot.company_tables[worker.COMPANY_TABLES[0]] = null;
    },
    (snapshot) => {
      snapshot.company_tables[worker.COMPANY_TABLES[0]] = {
        row_count: 100001,
        row_fingerprint: 'd41d8cd98f00b204e9800998ecf8427e',
      };
    },
    (snapshot) => {
      snapshot.company_tables[worker.COMPANY_TABLES[0]] = {
        row_count: 0,
        row_fingerprint: 'invalid',
      };
    },
    (snapshot) => {
      snapshot.company_tables[worker.COMPANY_TABLES[0]] = {
        row_count: 0,
        row_fingerprint: 'd41d8cd98f00b204e9800998ecf8427e',
        unreviewed: 'field',
      };
    },
    (snapshot) => {
      snapshot.company_table_set_version = 99;
    },
  ]) {
    const snapshot = validSnapshot();
    mutate(snapshot);
    assert.throws(() => worker.validateSnapshot(snapshot), /^Error: NATIVE_BACKUP_COMPANY_/);
  }
});
test('company table SQL is read-only, bounded, deterministic and covers the schema set', () => {
  ps(`
 foreach($version in @(1,2,3,4,5,6,7)){
   $tables=Get-NativeCompanyTableMap $version
   $sql=Get-NativeCompanyTableSql $version
   if($sql -cne (Get-NativeCompanyTableSql $version)){throw 'COMPANY_TABLE_QUERY_NONDETERMINISTIC'}
   foreach($table in $tables.Keys){$prefix="'$table',(SELECT json_build_object('row_count',count(*),'row_fingerprint'";if(-not $sql.Contains($prefix)){throw 'COMPANY_TABLE_QUERY_MISSING'};$bounded="FROM (SELECT * FROM $table ORDER BY "+$tables[$table]+" LIMIT 100001) r)";if(-not $sql.Contains($bounded)){throw 'COMPANY_TABLE_QUERY_UNBOUNDED'}}
 }
 function Get-NativeCoreTableSetMode {return 0}
 $script:capturedSql=''
 function Invoke-OwnedDockerProcess {param($Arguments,$InputText,$TimeoutSeconds);if($InputText -match 'schema_exists'){$names=@($companyLineTables.Keys|ForEach-Object {($_ -split '\\.')[1]});return (@{schema_exists=$true;tables=$names}|ConvertTo-Json -Compress)};$script:capturedSql=$InputText;return '{"database":"leaf_app_g1b2_v2_20260929","role":"leaf_test","system_identifier":"123","advisory_locks":0,"other_sessions":0,"accounts":[],"connections":[],"manual_sends":[],"uploads":[],"company_table_set_version":6,"company_tables":{},"core_table_set_version":0,"core_tables":{}}'}
 [void](Get-NativeSnapshot ('a'*64))
 if($capturedSql -cnotmatch 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' -or $capturedSql -cnotmatch "SET LOCAL TIME ZONE 'UTC';" -or $capturedSql -cnotmatch 'ROLLBACK;' -or $capturedSql -cnotmatch 'company_tables' -or $capturedSql -cnotmatch 'source_scan_state'){throw 'COMPANY_TABLE_QUERY_NOT_READ_ONLY'}
 `);
});
test('company restore row comparison rejects missing tables, row drift, and row-limit overflow', () => {
  ps(`
 $empty=[pscustomobject]@{row_count=0;row_fingerprint='d41d8cd98f00b204e9800998ecf8427e'}
 $tables=Get-NativeCompanyTableMap 2
 $rows=[ordered]@{};foreach($table in $tables.Keys){$rows[$table]=$empty}
 $expected=[pscustomobject]@{company_table_set_version=2;company_tables=[pscustomobject]$rows}
 $actualRows=[ordered]@{};foreach($table in $tables.Keys){$actualRows[$table]=[pscustomobject]@{row_count=0;row_fingerprint='d41d8cd98f00b204e9800998ecf8427e'}};$actual=[pscustomobject]@{company_table_set_version=2;company_tables=[pscustomobject]$actualRows}
 $result=Assert-NativeCompanyTables $expected $actual
 if($result.table_set_version -ne 2 -or $result.tables.Count -ne 18 -or @($result.row_counts.Values|Where-Object {$_ -ne 0}).Count){throw 'COMPANY_TABLES_NOT_VERIFIED'}
 $bad=[ordered]@{};foreach($table in $tables.Keys){$bad[$table]=$empty};$bad.Remove('leaf_whatsapp_company.source_scan_state');$missing=[pscustomobject]@{company_table_set_version=2;company_tables=[pscustomobject]$bad}
 $failed=$false;try{Assert-NativeCompanyTables $expected $missing}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_COMPANY_TABLE_SET_INVALID'){throw};$failed=$true};if(-not $failed){throw 'COMPANY_TABLE_OMISSION_ACCEPTED'}
 $drift=[ordered]@{};foreach($table in $tables.Keys){$drift[$table]=[pscustomobject]@{row_count=0;row_fingerprint='d41d8cd98f00b204e9800998ecf8427e'}};$first=$tables.Keys[0]
 $drift[$first]=[pscustomobject]@{row_count=0;row_fingerprint='8f14e45fceea167a5a36dedd4bea2543'};$changed=[pscustomobject]@{company_table_set_version=2;company_tables=[pscustomobject]$drift}
 $failed=$false;try{Assert-NativeCompanyTables $expected $changed}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_COMPANY_TABLE_RESTORE_MISMATCH'){throw};$failed=$true};if(-not $failed){throw 'COMPANY_ROW_DRIFT_ACCEPTED'}
 $countDrift=[ordered]@{};foreach($table in $tables.Keys){$countDrift[$table]=[pscustomobject]@{row_count=0;row_fingerprint='d41d8cd98f00b204e9800998ecf8427e'}};$countDrift[$first]=[pscustomobject]@{row_count=1;row_fingerprint='d41d8cd98f00b204e9800998ecf8427e'};$countChanged=[pscustomobject]@{company_table_set_version=2;company_tables=[pscustomobject]$countDrift}
 $failed=$false;try{Assert-NativeCompanyTables $expected $countChanged}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_COMPANY_TABLE_RESTORE_MISMATCH'){throw};$failed=$true};if(-not $failed){throw 'COMPANY_ROW_COUNT_DRIFT_ACCEPTED'}
 $extra=[ordered]@{};foreach($table in $tables.Keys){$extra[$table]=$empty};$extra['leaf_whatsapp_company.unexpected']=$empty;$withExtra=[pscustomobject]@{company_table_set_version=2;company_tables=[pscustomobject]$extra}
 $failed=$false;try{Assert-NativeCompanyTableSnapshot $withExtra}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_COMPANY_TABLE_SET_INVALID'){throw};$failed=$true};if(-not $failed){throw 'UNKNOWN_TABLE_ACCEPTED'}
 $large=[ordered]@{};foreach($table in $tables.Keys){$large[$table]=$empty};$large[$first]=[pscustomobject]@{row_count=100001;row_fingerprint='d41d8cd98f00b204e9800998ecf8427e'};$oversized=[pscustomobject]@{company_table_set_version=2;company_tables=[pscustomobject]$large}
 $failed=$false;try{Assert-NativeCompanyTables $oversized $oversized}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_COMPANY_TABLE_SNAPSHOT_INVALID'){throw};$failed=$true};if(-not $failed){throw 'COMPANY_ROW_LIMIT_BYPASSED'}
 $invalid=[ordered]@{};foreach($table in $tables.Keys){$invalid[$table]=$empty};$invalid[$first]=[pscustomobject]@{row_count=0;row_fingerprint='bad';unexpected='field'};$malformed=[pscustomobject]@{company_table_set_version=2;company_tables=[pscustomobject]$invalid}
 $failed=$false;try{Assert-NativeCompanyTableSnapshot $malformed}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_COMPANY_TABLE_SNAPSHOT_INVALID'){throw};$failed=$true};if(-not $failed){throw 'MALFORMED_SNAPSHOT_ACCEPTED'}
 $legacyTables=Get-NativeCompanyTableMap 1
 $legacyRows=[ordered]@{};foreach($table in $legacyTables.Keys){$legacyRows[$table]=$empty}
 $legacy=[pscustomobject]@{company_table_set_version=1;company_tables=[pscustomobject]$legacyRows}
 $legacyVerified=Assert-NativeCompanyTables $legacy $legacy
 if($legacyVerified.table_set_version -ne 1 -or $legacyVerified.tables.Count -ne 17){throw 'LEGACY_TABLES_NOT_VERIFIED'}
 $legacyRows.Remove($legacyTables.Keys[0])
 $legacyMissing=[pscustomobject]@{company_table_set_version=1;company_tables=[pscustomobject]$legacyRows}
 $failed=$false;try{Assert-NativeCompanyTableSnapshot $legacyMissing}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_COMPANY_TABLE_SET_INVALID'){throw};$failed=$true};if(-not $failed){throw 'LEGACY_TABLE_OMISSION_ACCEPTED'}
 `);
});
test('restore verification cannot report completion without the isolated company-table comparison', () => {
  const source = fs.readFileSync(common, 'utf8');
  assert.equal(
    [...source.matchAll(/SET LOCAL TIME ZONE 'UTC';/g)].length,
    2,
    'source and restored fingerprints must use the same timezone',
  );
  assert.match(source, /\[void\]\(Assert-NativeCompanyTableSnapshot \$manifest\.snapshot\)/);
  assert.match(
    source,
    /\$companyRestore=Invoke-NativeIsolatedCompanyRestore \$manifest \$archive \$logical\.source_image_ids\[1\]/,
  );
  assert.match(source, /company_tables_restore_verified=\$true/);
  assert.match(source, /company_table_row_counts=\$companyRestore\.row_counts/);
  assert.match(
    source,
    /format_version=5;core_table_set_version=\$snapshot\.core_table_set_version;kind='native-whatsapp-backup'/,
  );
  assert.match(source, /docker_path=\$plan\.docker_path;docker_sha256=\$plan\.docker_sha256/);
  assert.match(source, /Set-NativeDockerPin \$manifest\.docker_path \$manifest\.docker_sha256/);
  assert.match(source, /\$pwshPath=\(Get-Process -Id \$PID\)\.Path/);
  assert.match(
    source,
    /'-DockerPath',\$manifest\.docker_path,'-DockerSha256',\$manifest\.docker_sha256/,
  );
  assert.doesNotMatch(source, /Get-Command 'pwsh\.exe'/);
  assert.doesNotMatch(source, /Invoke-NativeProcess 'docker\.exe'/);
});
test('company database identity and isolated restore guard reject scope or writer drift', () => {
  ps(`
 $failed=$false;try{Get-NativeCompanyTableSnapshot ('a'*64) 'foreign_database' ('verify_'+('b'*32))}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_COMPANY_DATABASE_IDENTITY'){throw};$failed=$true};if(-not $failed){throw 'FOREIGN_COMPANY_DATABASE_ACCEPTED'}
 $name='riverchat-wa-company-verify-'+('a'*32);$image='sha256:'+('b'*64);$archive='D:\\private\\archive'
 $c=[pscustomobject]@{Id=('c'*64);Name=('/'+$name);Image=$image;State=@{Status='running'};Config=@{Labels=@{'riverchat.whatsapp-company-verification'=$name}};HostConfig=@{NetworkMode='none';RestartPolicy=@{Name='no'};Privileged=$false;ReadonlyRootfs=$true;Memory=2147483648;PidsLimit=64;NanoCpus=1000000000;PortBindings=[pscustomobject]@{};Mounts=@(@{Type='bind';Target='/backup';ReadOnly=$true;Source=$archive});Tmpfs=[pscustomobject]@{'/var/lib/postgresql/data'='rw,nosuid,noexec,size=1073741824,mode=1777';'/var/run/postgresql'='rw,nosuid,noexec,size=16777216,mode=1777';'/tmp'='rw,nosuid,noexec,size=67108864,mode=1777'}};Mounts=@(@{Destination='/backup';Type='bind';Source=$archive;RW=$false},@{Destination='/var/lib/postgresql/data';Type='tmpfs';RW=$true},@{Destination='/var/run/postgresql';Type='tmpfs';RW=$true},@{Destination='/tmp';Type='tmpfs';RW=$true})}
 Assert-NativeCompanyPostgresIsolation $c $name $image $archive
 $c.State.Status='created';$c.Mounts=@($c.Mounts[0]);Assert-NativeCompanyPostgresIsolation $c $name $image $archive
 $c.State.Status='running';Assert-NativeCompanyPostgresIsolation $c $name $image $archive
 $c.State.Status='running';$c.Mounts+=@(@{Destination='/var/lib/postgresql/data';Type='tmpfs';RW=$true},@{Destination='/var/run/postgresql';Type='tmpfs';RW=$true},@{Destination='/tmp';Type='tmpfs';RW=$true})
 $c.HostConfig.NetworkMode='bridge';$failed=$false;try{Assert-NativeCompanyPostgresIsolation $c $name $image $archive}catch{$failed=$true};if(-not $failed){throw 'NETWORKED_COMPANY_RESTORE_ACCEPTED'}
 `);
});
test('plan rejects missing approval, expired fences, ambiguous clocks, missing inventories and pins', () => {
  ps(`
 function Assert-NoReparseParents {} ;function Get-FileHash {return @{Hash=('b'*64)}}
 $now=[datetime]::UtcNow
 $p=[pscustomobject]@{format_version=4;kind='native-whatsapp-maintenance';host_name=[Environment]::MachineName;external_writers_fenced=$true;approval_ref='offline-test';fence_id=('a'*32);established_utc=$now.AddMinutes(-1).ToString('o');expires_utc=$now.AddMinutes(5).ToString('o');release_sha256=('b'*64);node_sha256=('b'*64);docker_sha256=('b'*64);logical_manifest_sha256=('b'*64);api_container_id=('c'*64);postgres_container_id=('d'*64);mongo_container_id=('e'*64);image_id=('sha256:'+('f'*64));logical_run=('20260101T000000Z-'+('a'*32));max_entries=100;max_bytes=10000;tasks=@();services=@();node_path='C:\\owned\\node.exe';docker_path='C:\\owned\\docker.exe'}
 Assert-NativePlan $p $now
 $task=[pscustomobject]@{name='Reviewed worker';path='\\Ops\\';actions_sha256=('b'*64);repo_scoped=$false};$p.tasks=@($task);Assert-NativePlan $p $now
 $task.repo_scoped=$null;$failed=$false;try{Assert-NativePlan $p $now}catch{$failed=$true};if(-not $failed){throw 'UNCLASSIFIED_TASK_ACCEPTED'};$task.repo_scoped=$false
 $task.actions_sha256='invalid';$failed=$false;try{Assert-NativePlan $p $now}catch{$failed=$true};if(-not $failed){throw 'UNPINNED_TASK_ACTION_ACCEPTED'};$task.actions_sha256='b'*64;$p.tasks=@()
 foreach($key in @('approval_ref','release_sha256','image_id','api_container_id','tasks','node_path','docker_path','docker_sha256','expires_utc','external_writers_fenced')){
  $old=$p.$key;$p.$key=if($key -ceq 'external_writers_fenced'){$false}elseif($key -ceq 'expires_utc'){$now.AddSeconds(-1).ToString('o')}else{$null}
  $failed=$false;try{Assert-NativePlan $p $now}catch{$failed=$true};if(-not $failed){throw 'MISSING_PLAN_ACCEPTED'};$p.$key=$old
 }
 $p.established_utc=$now;$p.expires_utc=$now.AddMinutes(5);Assert-NativePlan $p $now
 if((Convert-NativeUtc $now).Ticks -ne $now.Ticks){throw 'UTC_SHIFTED'}
 `);
});
test('Docker execution uses only the absolute executable pinned by the reviewed plan', () => {
  ps(`
 function Assert-NoReparseParents {}
 $script:dockerHash='b'*64
 function Get-FileHash {param($LiteralPath,$Algorithm);if($LiteralPath -ceq 'C:\\owned\\docker.exe'){return @{Hash=$script:dockerHash}};return @{Hash=('b'*64)}}
 $now=[datetime]::UtcNow
 $p=[pscustomobject]@{format_version=4;kind='native-whatsapp-maintenance';host_name=[Environment]::MachineName;external_writers_fenced=$true;approval_ref='offline-test';fence_id=('a'*32);established_utc=$now.AddMinutes(-1).ToString('o');expires_utc=$now.AddMinutes(5).ToString('o');release_sha256=('b'*64);node_sha256=('b'*64);docker_sha256=('b'*64);logical_manifest_sha256=('b'*64);api_container_id=('c'*64);postgres_container_id=('d'*64);mongo_container_id=('e'*64);image_id=('sha256:'+('f'*64));logical_run=('20260101T000000Z-'+('a'*32));max_entries=100;max_bytes=10000;tasks=@();services=@();node_path='C:\\owned\\node.exe';docker_path='C:\\owned\\docker.exe'}
 Assert-NativePlan $p $now
 $script:called=''
 function Invoke-NativeProcess {param($Executable,$Arguments,$InputText,$TimeoutSeconds);$script:called=$Executable;return 'ok'}
 [void](Invoke-OwnedDocker @('version'))
 if($script:called -cne $p.docker_path){throw 'DOCKER_PATH_NOT_PINNED'}
 $script:dockerHash='0'*64
 $failed=$false;try{[void](Invoke-OwnedDocker @('version'))}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_DOCKER_PIN'){throw};$failed=$true}
 if(-not $failed){throw 'DOCKER_DRIFT_ACCEPTED_AT_EXECUTION'}
 $failed=$false;try{Assert-NativePlan $p $now}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_DOCKER_PIN'){throw};$failed=$true}
 if(-not $failed){throw 'DOCKER_HASH_DRIFT_ACCEPTED'}
 $script:dockerHash='b'*64
 $p.docker_path='docker.exe';$failed=$false;try{Assert-NativePlan $p $now}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_DOCKER_PATH'){throw};$failed=$true}
 if(-not $failed){throw 'PATH_LOOKUP_ACCEPTED'}
 `);
});
test('API source validator accepts only exact stopped owned container and data bind', () => {
  ps(`
 $repoRoot='D:\\owned';$p=@{api_container_id=('a'*64)};$release=@{image=('sha256:'+('b'*64));data='D:\\owned\\data\\runtime'}
 $c=[pscustomobject]@{Id=$p.api_container_id;Name='/riverchat-api-1';Image=$release.image;State=@{Running=$false;Restarting=$false;Paused=$false;Status='exited'};Config=@{Labels=@{'com.docker.compose.project'='riverchat';'com.docker.compose.service'='api';'com.docker.compose.project.config_files'='D:/owned/infrastructure/runtime/compose.yaml'}};Mounts=@(@{Destination='/app/data';Type='bind';Source=$release.data;RW=$true})}
 Assert-NativeApi $c $p $release
 $c.Config.Labels['com.docker.compose.project.config_files']='D:/owned/infrastructure/runtime/compose.yaml,D:/owned/infrastructure/runtime/voice-compose.yaml';Assert-NativeApi $c $p $release
 foreach($paths in @('D:/owned/infrastructure/runtime/voice-compose.yaml,D:/owned/infrastructure/runtime/compose.yaml','D:/owned/infrastructure/runtime/compose.yaml,D:/foreign/voice-compose.yaml')){
  $c.Config.Labels['com.docker.compose.project.config_files']=$paths;$failed=$false;try{Assert-NativeApi $c $p $release}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_API_OWNERSHIP'){throw};$failed=$true};if(-not $failed){throw 'FOREIGN_COMPOSE_ACCEPTED'}
 }
 $c.Config.Labels['com.docker.compose.project.config_files']='D:/owned/infrastructure/runtime/compose.yaml'
 $c.State.Running=$true;$failed=$false;try{Assert-NativeApi $c $p $release}catch{$failed=$true};if(-not $failed){throw 'LIVE_API_ACCEPTED'};$c.State.Running=$false
 $c.Config.Labels['com.docker.compose.project']='foreign';$failed=$false;try{Assert-NativeApi $c $p $release}catch{$failed=$true};if(-not $failed){throw 'FOREIGN_API_ACCEPTED'}
 `);
});
test('JSON duplicate and case-colliding keys fail; real UTC JSON clock is not shifted', () => {
  ps(`
 foreach($json in @('{"x":1,"x":2}','{"nested":{"Secret":1,"secret":2}}')){
  $d=[System.Text.Json.JsonDocument]::Parse([string]$json);$failed=$false
  try{Assert-NativeJsonKeys $d.RootElement}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_DUPLICATE_JSON_FIELD'){throw};$failed=$true}finally{$d.Dispose()}
  if(-not $failed){throw 'DUPLICATE_ACCEPTED'}
 }
 $d=[System.Text.Json.JsonDocument]::Parse([string]'{"x":[{"value":1},{"value":2}]}');try{Assert-NativeJsonKeys $d.RootElement}finally{$d.Dispose()}
 $value='{"time":"2026-01-01T00:00:00Z"}'|ConvertFrom-Json
 if((Convert-NativeUtc $value.time) -ne [datetime]::new(2026,1,1,0,0,0,[DateTimeKind]::Utc)){throw 'CLOCK_SHIFTED'}
 `);
});
test('actual isolated guard rejects network, privileged, bind, tmpfs, command, volume and ownership drift', () => {
  ps(`
 $name='riverchat-wa-verify-offline';$image='sha256:'+('b'*64);$root='D:\\private\\archive'
 $c=[pscustomobject]@{Id=('a'*64);Name=('/'+$name);Image=$image;State=@{Status='running'};Config=@{User='1000:1000';Entrypoint=@('node');Labels=@{'riverchat.whatsapp-verification'=$name}};HostConfig=@{NetworkMode='none';RestartPolicy=@{Name='no'};Privileged=$false;ReadonlyRootfs=$true;Memory=2147483648;PidsLimit=64;NanoCpus=1000000000;CapDrop=@('ALL');SecurityOpt=@('no-new-privileges');PortBindings=[pscustomobject]@{};Mounts=@(@{Type='bind';Target='/backup';ReadOnly=$true;Source=$root});Tmpfs=[pscustomobject]@{'/app/data'='rw,nosuid,noexec,size=1073741824,uid=1000,gid=1000,mode=0700'}};Mounts=@(@{Destination='/backup';Type='bind';Source=$root;RW=$false},@{Destination='/app/data';Type='tmpfs';RW=$true})}
 Assert-NativeIsolation $c $name $image $root
 $c.State.Status='created';$c.Mounts=@($c.Mounts[0]);Assert-NativeIsolation $c $name $image $root
 $c.State.Status='running';Assert-NativeIsolation $c $name $image $root
 $c.State.Status='running';$c.Mounts+=@{Destination='/app/data';Type='tmpfs';RW=$true}
 foreach($key in @('NetworkMode','Privileged','ReadonlyRootfs','Memory','PidsLimit','CapDrop','SecurityOpt','Tmpfs')){
  $old=$c.HostConfig[$key];$c.HostConfig[$key]=if($key -ceq 'Privileged'){$true}elseif($key -ceq 'ReadonlyRootfs'){$false}else{'foreign'}
  $failed=$false;try{Assert-NativeIsolation $c $name $image $root}catch{$failed=$true};if(-not $failed){throw 'ISOLATION_DRIFT_ACCEPTED'};$c.HostConfig[$key]=$old
 }
 $c.HostConfig.Mounts[0].ReadOnly=$false;$failed=$false;try{Assert-NativeIsolation $c $name $image $root}catch{$failed=$true};if(-not $failed){throw 'WRITABLE_BACKUP_ACCEPTED'}
 `);
});
test('timed out actual client and child are gone and no success is returned', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-timeout-unit-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const filename = path.join(root, 'pids.json').replaceAll("'", "''");
  const probe = `$i=[Diagnostics.ProcessStartInfo]::new((Get-Process -Id $PID).Path);$i.UseShellExecute=$false;$i.CreateNoWindow=$true;foreach($a in @('-NoProfile','-NonInteractive','-Command','Start-Sleep -Seconds 60')){[void]$i.ArgumentList.Add($a)};$c=[Diagnostics.Process]::Start($i);@(@{id=$PID;ticks=(Get-Process -Id $PID).StartTime.Ticks},@{id=$c.Id;ticks=$c.StartTime.Ticks})|ConvertTo-Json|Set-Content -LiteralPath '${filename}';Start-Sleep -Seconds 60`;
  ps(`try{
  $failed=$false;try{Invoke-NativeProcess (Get-Process -Id $PID).Path @('-NoProfile','-NonInteractive','-EncodedCommand','${Buffer.from(probe, 'utf16le').toString('base64')}') '' 3}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_TIMEOUT_OUTCOME_UNVERIFIED'){throw};$failed=$true};if(-not $failed){throw 'TIMEOUT_SUCCESS'}
  $rows=@(Get-Content -Raw -LiteralPath '${filename}'|ConvertFrom-Json);if($rows.Count -ne 2){throw 'PROBE_MISSING'}
  foreach($row in $rows){$p=Get-Process -Id $row.id -ErrorAction SilentlyContinue;if($null -ne $p -and $p.StartTime.Ticks -eq $row.ticks){throw 'PROCESS_SURVIVED'}}
 }finally{if(Test-Path -LiteralPath '${filename}'){foreach($row in @(Get-Content -Raw -LiteralPath '${filename}'|ConvertFrom-Json)){$p=Get-Process -Id $row.id -ErrorAction SilentlyContinue;if($null -ne $p -and $p.StartTime.Ticks -eq $row.ticks){$p.Kill($true);[void]$p.WaitForExit(5000)}}}}`);
});
test('check modes cannot reach write, create, restore or publication functions', () => {
  ps(`
 function Read-NativePinnedJson {return [pscustomobject]@{release_sha256='hash';image_id='image';postgres_container_id='pg';node_path='node';max_entries=1;max_bytes=1;established_utc='2026-01-01T00:00:00Z'}}
 function Assert-NativePlan {};function Read-NativeRelease {return @{image='image';data='data'}};function Assert-NativeFence {};function Get-NativeLogical {return @{}};function Get-NativeHardlinkInventory {return @{sha256=('a'*64);count=0}}
 function Get-NativeSnapshot {return [pscustomobject]@{accounts=@()}}
 function Invoke-NativeWorker {return @{success=$true;stores=@();uploads=@()}}
 function New-Item {throw 'CHECK_WRITE'};function Set-PrivateBackupDirectory {throw 'CHECK_ACL_WRITE'};function Write-NativeJson {throw 'CHECK_PUBLICATION'}
 $r=Invoke-NativeBackup 'private-plan' 'hash';if($r.backup_executed -or -not $r.success -or
   $r.known_writer_scan_passed -ne $true -or $r.operator_fence_attested -ne $true -or
   $r.writer_fence_verified -ne $false){throw 'CHECK_WRONG_RESULT'}
 `);
});
test('DB verifier timeout cleanup requires exact token identity and existing isolation guard before rm', () => {
  ps(`
 $token='a'*32;$logical=@{source_image_ids=@(('sha256:'+('b'*64)),('sha256:'+('c'*64)))};$script:seen=@();$script:guarded=$false
 function Invoke-OwnedDocker {param($Arguments);$script:seen+=($Arguments -join ' ');if($Arguments[0] -ceq 'ps'){if($script:seen.Count -eq 1){return ('d'*64)};return ''};if($Arguments[0] -ceq 'rm' -and $script:guarded){return 'removed'};throw 'UNGUARDED_DELETE'}
 function Get-NativeObject {return @{Name=('/riverchat-restore-mongo-'+$token)}}
 function Assert-Isolation {param($Container,$Owner,$Root,$Token);if($Owner.Image -cne $logical.source_image_ids[0] -or $Root -cne 'D:/private/logical' -or $Token -cne $token){throw 'WRONG_IDENTITY'};$script:guarded=$true}
 Remove-NativeDatabaseVerifiers $token $logical 'D:/private/logical'
 if($seen.Count -ne 3 -or $seen[1] -cne ('rm --force '+('d'*64))){throw 'CLEANUP_NOT_VERIFIED'}
 $script:seen=@();$script:guarded=$false
 function Get-NativeObject {return @{Name='/foreign'}}
 $failed=$false;try{Remove-NativeDatabaseVerifiers $token $logical 'D:/private/logical'}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_DB_CLEANUP_IDENTITY'){throw};$failed=$true};if(-not $failed -or $seen.Count -ne 1){throw 'FOREIGN_DELETE_ALLOWED'}
 `);
});
test('reviewed CUA bootstrap requires exact workspace argv and source pins', () => {
  ps(`
 $bootstrap='980f3f13e69297d356ae138401fa8a17fac7e47a2bdd49910d98ce97fc5f2540'
 $kernelHash='e8c0a6195aaaa2de21ad80cf1e22bcba5b1ee4721f1f143fce76c5e24d3458ec'
 $workerHash='a518a0d1cdeced0022737998e221dfc29b5c948d0be01e516ed4baa83534777c'
 $a=@('node.exe','--eval','reviewed inline bootstrap','--experimental-vm-modules','C:\\offline\\kernel.js','--session-id',('a'*32),'--working-dir',$repoRoot)
 if(-not (Test-NativeCuaBootstrap $a $kernelHash $bootstrap)){throw 'KERNEL_REJECTED'}
 $w=@('node.exe','--eval','reviewed inline bootstrap','C:\\offline\\trusted-worker.js',$repoRoot)
 if(-not (Test-NativeCuaBootstrap $w $workerHash $bootstrap)){throw 'WORKER_REJECTED'}
 $newBootstrap='22234fbe18102af6d12f07e4a040b1213e7c0f3225f356d05453e94c0cc4cff6'
 $newKernel='d8cc1d07dab419b63afab8c694c43c2e73b4f0393bc50f3ec0bb85d049397e3a'
 $newWorker='79e4b531950976c1924a43be245cdc38066a611876b3a27f2d5ff097fb76a2d8'
 $newRuntime='78fb63cda1a9e2b2'
 if(-not (Test-NativeCuaBootstrap $a $newKernel $newBootstrap $newRuntime)){throw 'NEW_KERNEL_REJECTED'}
 if(-not (Test-NativeCuaBootstrap $w $newWorker $newBootstrap $newRuntime)){throw 'NEW_WORKER_REJECTED'}
 if((Test-NativeCuaBootstrap $a $kernelHash $newBootstrap $newRuntime) -or
   (Test-NativeCuaBootstrap $a $newKernel $bootstrap $newRuntime) -or
   (Test-NativeCuaBootstrap $w $workerHash $newBootstrap $newRuntime) -or
   (Test-NativeCuaBootstrap $a $newKernel $newBootstrap 'unknown')){throw 'CROSS_VERSION_HASH_ACCEPTED'}
 if((Test-NativeCuaBootstrap $a ('0'*64) $bootstrap) -or (Test-NativeCuaBootstrap $a $kernelHash ('0'*64))){throw 'HASH_DRIFT_ACCEPTED'}
 foreach($index in @(1,3,4,5,6,7,8)){$b=$a.Clone();$b[$index]='unknown';if(Test-NativeCuaBootstrap $b $kernelHash $bootstrap){throw 'ARGV_DRIFT_ACCEPTED'}}
 if(Test-NativeCuaBootstrap ($a+@('--extra')) $kernelHash $bootstrap){throw 'EXTRA_ARG_ACCEPTED'}
 $parsed=@(Convert-NativeProcessArguments 'node.exe --eval "read only bootstrap" "C:\\repo with spaces"')
 if($parsed.Count -ne 4 -or $parsed[2] -cne 'read only bootstrap' -or $parsed[3] -cne 'C:\\repo with spaces'){throw 'WINDOWS_ARGV_PARSE'}
 $p=[pscustomobject]@{ExecutablePath='C:\\foreign\\node.exe';CommandLine='node kernel.js';ParentProcessId=1}
 if(Test-NativeCuaWorkspaceProcess $p @()){throw 'FOREIGN_NODE_ACCEPTED'}
 `);
});
test('CUA provenance rejects wrong executable, supervisor, extra argv and source drift', () => {
  ps(`
 $runtime=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'OpenAI/Codex/runtimes/cua_node/a9ba6825a525118c/bin'
 $node=Join-Path $runtime 'node.exe';$serverEntry=Join-Path $runtime 'node_modules/@oai/cua-repl/bin/cua-repl.mjs'
 $p=[pscustomobject]@{ExecutablePath=$node;CommandLine='kernel';ParentProcessId=2}
 $parent=[pscustomobject]@{ProcessId=2;Name='node_repl.exe';ExecutablePath=(Join-Path $runtime 'node_repl.exe');ParentProcessId=3}
 $server=[pscustomobject]@{ProcessId=3;ExecutablePath=$node;CommandLine='server'}
 function Convert-NativeProcessArguments {param($CommandLine)
  if($CommandLine -ceq 'kernel'){return @($node,'--eval','offline bootstrap','--experimental-vm-modules','C:\\offline\\kernel.js','--session-id',('a'*32),'--working-dir',$repoRoot)}
  return @($node,$serverEntry)+@(if($script:extra){'extra'})
 }
 function Assert-NoReparseParents {param($Path)}
 function Get-FileHash {param($LiteralPath,$Algorithm)
  if($LiteralPath -ceq $serverEntry){return @{Hash=if($script:drift){'0'*64}else{'992174a5e637645aeb444adfdb1bae688e997bb84d7db07532f68e358e60f278'}}}
  return @{Hash='e8c0a6195aaaa2de21ad80cf1e22bcba5b1ee4721f1f143fce76c5e24d3458ec'}
 }
 # Pin/argv validator is exercised separately; only external source acceptance is replaced here.
 function Test-NativeCuaBootstrap {return $true}
 $script:extra=$false;$script:drift=$false
 if(-not (Test-NativeCuaWorkspaceProcess $p @($parent,$server))){throw 'VALID_CHAIN_REJECTED'}
 if(Test-NativeCuaWorkspaceProcess $p @($server)){throw 'MISSING_PARENT_ACCEPTED'}
 $parent.ExecutablePath='C:\\foreign\\node_repl.exe';if(Test-NativeCuaWorkspaceProcess $p @($parent,$server)){throw 'FOREIGN_PARENT_ACCEPTED'}
 $parent.ExecutablePath=Join-Path $runtime 'node_repl.exe'
 $script:extra=$true;if(Test-NativeCuaWorkspaceProcess $p @($parent,$server)){throw 'SERVER_EXTRA_ARG_ACCEPTED'}
 $script:extra=$false;$script:drift=$true;if(Test-NativeCuaWorkspaceProcess $p @($parent,$server)){throw 'SERVER_SOURCE_DRIFT_ACCEPTED'}
 `);
});
test('actual writer fence pins and reviews every task action before permitting the backup', () => {
  ps(`
 $repoRoot='D:\\owned';$baseAction=[pscustomobject]@{ClassId='COM handler without Arguments'};$plan=@{api_container_id=('a'*64);mongo_container_id=('b'*64);postgres_container_id=('c'*64);image_id='image';release_sha256='hash';tasks=@(@{name='LEAF Local Chat Startup';path='\\';actions_sha256=(Get-NativeTaskActionsSha256 @($baseAction));repo_scoped=$true});services=@()};$release=@{image='image';data='D:\\owned\\data\\runtime'}
 function Assert-NativePlan {};function Read-NativeRelease {return $release};function Get-NativeObject {return @{}};function Assert-NativeApi {}
 function Get-NetTCPConnection {if($script:mode -ceq 'listener'){return @{LocalPort=33080}};return @{LocalPort=9999}}
 function Get-ScheduledTask {
  [CmdletBinding()]param()
  if($script:mode -ceq 'empty'){return @()}
  if($script:mode -ceq 'enumeration-error'){throw 'NATIVE_BACKUP_TEST_TASK_ENUMERATION_FAILED'}
  if($script:mode -cin @('action-only','ready-action-only')){return [pscustomobject]@{TaskName='Maintenance';TaskPath='\\Ops\\';State=if($script:mode -ceq 'ready-action-only'){'Ready'}else{'Disabled'};Actions=@([pscustomobject]@{Execute='D:\\owned\\scripts\\native-whatsapp-backup.ps1';Arguments='';WorkingDirectory='C:\\Windows'})}}
  if($script:mode -ceq 'encoded-ready'){return [pscustomobject]@{TaskName='Encoded Maintenance';TaskPath='\\Ops\\';State='Ready';Actions=@([pscustomobject]@{Execute='pwsh.exe';Arguments='-EncodedCommand JABzAGMAYQBuAHQAaQBuAGcA';WorkingDirectory='C:\\Windows'})}}
  return [pscustomobject]@{TaskName='LEAF Local Chat Startup';TaskPath='\\';State=if($script:mode -ceq 'task'){'Ready'}else{'Disabled'};Actions=@($baseAction)}
 }
 function Get-CimInstance {param($Class)
  if($Class -ceq 'Win32_Service'){if($script:mode -ceq 'service'){return @{PathName='D:\\owned\\start.exe';State='Running';StartMode='Auto'}};return @()}
  if($script:mode -ceq 'process'){return @{ProcessId=1;Name='node.exe';CommandLine='node D:\\owned\\writer.cjs'}};return @()
 }
 function Invoke-OwnedDocker {param($Arguments)
  if($Arguments[0] -ceq 'ps'){if($script:mode -cin @('container','volume')){return ('d'*64)};return ''}
  if($Arguments[0] -ceq 'inspect'){return (@{Id=('d'*64);Mounts=@(if($script:mode -ceq 'container'){@{Type='bind';Source='D:/owned'}}else{@{Type='volume';Name='leaf-login-g1a-pgdata-20260929'}})}|ConvertTo-Json -Depth 8)}
  throw 'UNEXPECTED_DOCKER'
 }
 function Assert-OwnedContainer {param($Name);if($Name -ceq $pgContainer){return $plan.postgres_container_id};return $plan.mongo_container_id}
 $script:mode='clean';Assert-NativeFence $plan $release
 foreach($mode in @('listener','task','service','process','container','volume')){
  $script:mode=$mode;$failed=$false;try{Assert-NativeFence $plan $release}catch{if($_.Exception.Message -cnotmatch '^NATIVE_BACKUP_(API_LISTENER|TASK_WRITER|SERVICE_WRITER|HOST_WRITER|CONTAINER_WRITER|VOLUME_WRITER)$'){throw};$failed=$true};if(-not $failed){throw 'WRITER_ACCEPTED'}
 }
 $script:mode='action-only';$plan.tasks=@()
 $failed=$false;try{Assert-NativeFence $plan $release}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_FENCE_INVENTORY_REQUIRED'){throw};$failed=$true}
 if(-not $failed){throw 'UNLISTED_EXECUTE_ONLY_TASK_ACCEPTED'}
 $action=[pscustomobject]@{Execute='D:\\owned\\scripts\\native-whatsapp-backup.ps1';Arguments='';WorkingDirectory='C:\\Windows'};$plan.tasks=@(@{name='Maintenance';path='\\Ops\\';actions_sha256=(Get-NativeTaskActionsSha256 @($action));repo_scoped=$false});Assert-NativeFence $plan $release
 $script:mode='ready-action-only';$failed=$false;try{Assert-NativeFence $plan $release}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_TASK_WRITER'){throw};$failed=$true};if(-not $failed){throw 'ENABLED_EXECUTE_ONLY_TASK_ACCEPTED'}
 $encoded=[pscustomobject]@{Execute='pwsh.exe';Arguments='-EncodedCommand JABzAGMAYQBuAHQAaQBuAGcA';WorkingDirectory='C:\\Windows'};$plan.tasks=@(@{name='Encoded Maintenance';path='\\Ops\\';actions_sha256=(Get-NativeTaskActionsSha256 @($encoded));repo_scoped=$true});$script:mode='encoded-ready';$failed=$false;try{Assert-NativeFence $plan $release}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_TASK_WRITER'){throw};$failed=$true};if(-not $failed){throw 'ENCODED_REPO_TASK_ACCEPTED'}
 $plan.tasks[0].actions_sha256='0'*64;$script:mode='clean';$failed=$false;try{Assert-NativeFence $plan $release}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_FENCE_INVENTORY_REQUIRED'){throw};$failed=$true};if(-not $failed){throw 'TASK_ACTION_DRIFT_ACCEPTED'}
 $script:mode='empty';$failed=$false;try{Assert-NativeFence $plan $release}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_FENCE_INVENTORY_REQUIRED'){throw};$failed=$true};if(-not $failed){throw 'INCOMPLETE_TASK_ENUMERATION_ACCEPTED'}
 $plan.tasks=@();Assert-NativeFence $plan $release
 $script:mode='enumeration-error';$failed=$false;try{Assert-NativeFence $plan $release}catch{if($_.Exception.Message -cne 'NATIVE_BACKUP_TEST_TASK_ENUMERATION_FAILED'){throw};$failed=$true};if(-not $failed){throw 'TASK_ENUMERATION_ERROR_IGNORED'}
 `);
});
