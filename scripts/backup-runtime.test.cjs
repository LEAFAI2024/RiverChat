'use strict';

/** Source/PowerShell-parser checks only; no Docker, database, backup or restore execution. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const scriptPath = path.join(__dirname, 'backup-runtime.ps1');
const script = fs.readFileSync(scriptPath, 'utf8');

test('PowerShell parses the operational script without running it', () => {
  const command = `$tokens=$null;$errors=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${scriptPath.replace(/'/g, "''")}',[ref]$tokens,[ref]$errors);if($errors.Count){exit 1}`;
  execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', command], {
    stdio: 'pipe',
    windowsHide: true,
  });
});

test('actual database-set validator rejects missing, extra, duplicate and empty inventories', () => {
  const command = `
    $tokens=$null;$errors=$null
    $ast=[System.Management.Automation.Language.Parser]::ParseFile('${scriptPath.replace(/'/g, "''")}',[ref]$tokens,[ref]$errors)
    if($errors.Count){exit 1}
    $function=$ast.Find({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Assert-ExactDatabaseSet'},$true)
    if(-not $function){exit 1}
    . ([scriptblock]::Create($function.Extent.Text))
    Assert-ExactDatabaseSet @('one','two') @('two','one')
    foreach($actual in @(@('one'),@('one','two','three'),@('one','one'),@())){
      $failed=$false
      try{Assert-ExactDatabaseSet $actual @('one','two')}catch{$failed=$true}
      if(-not $failed){exit 1}
    }
    $failed=$false
    try{Assert-ExactDatabaseSet $null @('one','two')}catch{$failed=$true}
    if(-not $failed){exit 1}
  `;
  execFileSync(
    'pwsh',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(command, 'utf16le').toString('base64'),
    ],
    { stdio: 'pipe', windowsHide: true },
  );
});

test('ownership pins both retained containers and their actual volumes', () => {
  for (const value of [
    'leaf-login-g1a-mongo-20260929',
    'leaf-login-g1a-pg-20260929',
    'leaf-login-g1a-mongodata-20260929',
    'leaf-login-g1a-mongoconfig-20260929',
    'leaf-login-g1a-pgdata-20260929',
    '100.16.0',
    '17.11',
  ])
    assert.ok(script.includes(value));
  assert.match(script, /VOLUME_IDENTITY_DRIFT/);
  assert.match(script, /SOURCE_CONTAINER_CHANGED_DURING_BACKUP/);
});

test('requires explicit current DB and preserves both Mongo DBs and all five PG DBs', () => {
  assert.match(script, /Parameter\(Mandatory\)\]\[ValidateSet\('leaf_app_g1b2_v2_20260929'\)/);
  const mongo = script.match(/\$mongoDatabases = @\(([\s\S]*?)\)/)[1];
  const pg = script.match(/\$pgDatabases = @\(([\s\S]*?)\)/)[1];
  assert.equal([...mongo.matchAll(/'[^']+'/g)].length, 2);
  assert.equal([...pg.matchAll(/'[^']+'/g)].length, 5);
  for (const value of [
    'leaf_app_g1b2_20260929',
    'leaf_app_g1b2_v2_20260929',
    'leaf_foundation_test',
    'leaf_foundation_test_continuation_20260929',
    'postgres',
  ])
    assert.ok(pg.includes(value));
  assert.match(script, /DATABASE_INVENTORY_DRIFT/);
  assert.match(script, /--globals-only/);
  assert.doesNotMatch(script, /--(?:schema|table|exclude-table|exclude-collection)[=\s]/);
});

test('backup writes are opt-in, create-new, private and restricted to the owned backup root', () => {
  assert.match(script, /\[switch\]\$ExecuteBackup/);
  assert.ok(script.indexOf('if (-not $ExecuteBackup)') < script.indexOf('New-Item'));
  assert.match(script, /infrastructure\/runtime\/private/);
  assert.match(script, /\$backupRoot = Join-Path \$privateRoot 'backups'/);
  assert.match(script, /Assert-NoReparseParents \$backupRoot/);
  assert.match(script, /StartsWith\(\$backupRoot/);
  assert.match(script, /FileMode\]::CreateNew/);
  assert.match(script, /SetAccessRuleProtection\(\$true, \$false\)/);
  assert.match(script, /BACKUP_ACL_VERIFICATION_FAILED/);
  assert.match(script, /StandardOutput\.BaseStream\.CopyToAsync/);
  assert.match(script, /Get-FileHash/);
});

test('source dump is read-only and never controls live lifecycle or copies SQLite', () => {
  assert.match(script, /default_transaction_read_only=on/);
  assert.match(script, /--format=custom --lock-wait-timeout=10s/);
  assert.doesNotMatch(script, /\b(?:mongorestore|pg_restore|createdb|dropdb|wacli\.exe)\b/);
  assert.doesNotMatch(script, /Copy-Item|Remove-Item|Stop-Process|\.Kill\(/);
  assert.doesNotMatch(script, /@\('(?:stop|restart|start|run|rm|cp|kill)'/);
  assert.doesNotMatch(script, /(?:INSERT INTO|UPDATE\s+\w|DELETE FROM|CREATE TABLE)/i);
  assert.match(script, /whatsapp_backed_up = \$false/);
  assert.match(script, /restore_verified = \$false/);
  assert.match(script, /cutover_allowed = \$false/);
});

test('diagnostics do not print secrets, native stderr or exception/source paths', () => {
  assert.match(script, /RedirectStandardError = \$true/);
  assert.doesNotMatch(
    script,
    /(?:Write-Output|Write-Host|Write-Error)\s+\$(?:stderr|privateRoot|runRoot|pgShell|_)/,
  );
  assert.doesNotMatch(script, /\.Exception\.Message|\$env:POSTGRES_PASSWORD/);
  assert.match(script, /AUTH_CONFIG_INCOMPLETE/);
  assert.match(script, /test -z "\$MONGO_INITDB_ROOT_USERNAME"/);
  assert.match(script, /BACKUP_PREPARATION_FAILED/);
});

test('restore plan separates isolated restore from dump success and active-WAL preservation', () => {
  const plan = fs.readFileSync(
    path.join(__dirname, '../openspec/changes/native-runtime-consolidation/backup-plan.md'),
    'utf8',
  );
  for (const value of [
    '--network none',
    'tmpfs',
    'mounted read-only',
    '--preserveUUID',
    '--exit-on-error',
    'globals',
    'all five',
    'quiescence',
    'WAL/SHM',
    'not a restore test',
  ])
    assert.ok(plan.includes(value));
  assert.match(plan, /No backup or restore executed/);
  assert.match(plan, /Strict all-module QC/);
});
