'use strict';

/** Parser/validator checks and isolated temporary-directory ACL tests; no live backup or DB. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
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
    'riverchat-mongodb-1',
    'riverchat-leaf-postgres-1',
    'leaf-login-g1a-mongodata-20260929',
    'leaf-login-g1a-mongoconfig-20260929',
    'leaf-login-g1a-pgdata-20260929',
    '100.16.0',
    '17.11',
  ])
    assert.ok(script.includes(value));
  assert.match(script, /VOLUME_IDENTITY_DRIFT/);
  assert.match(script, /SOURCE_CONTAINER_CHANGED_DURING_BACKUP/);
  assert.doesNotMatch(script, /leaf-login-g1a-(?:mongo|pg)-20260929/);
  assert.match(script, /CONTAINER_OWNERSHIP_DRIFT/);
  assert.match(script, /format_version = 2/);
  assert.match(script, /source_image_ids = \$sourceImages/);
});

test('actual native container validator rejects foreign Compose and extra mounts', () => {
  const command=`$ErrorActionPreference='Stop';Set-StrictMode -Version Latest;$t=$null;$e=$null;$a=[Management.Automation.Language.Parser]::ParseFile('${scriptPath.replaceAll("'","''")}',[ref]$t,[ref]$e);$f=$a.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Assert-OwnedContainer'},$true);. ([scriptblock]::Create($f.Extent.Text));
  $repoRoot='D:/owned';$mongoContainer='riverchat-mongodb-1';$pgContainer='riverchat-leaf-postgres-1';
  $row=[pscustomobject]@{Id=('a'*64);Name='/riverchat-mongodb-1';Image=('sha256:'+('b'*64));State=@{Status='running'};Config=@{Image='mongo:8.0.20';Labels=@{'com.docker.compose.project'='riverchat';'com.docker.compose.service'='mongodb';'com.docker.compose.project.config_files'='D:/owned/infrastructure/runtime/compose.yaml'}};Mounts=@(@{Destination='/data/db';Type='volume';Name='preserved'})};
  function Invoke-OwnedDocker {param($Arguments);$row|ConvertTo-Json -Depth 8}
  [void](Assert-OwnedContainer $mongoContainer @{'/data/db'='preserved'} 'mongo:8.0.20');
  $row.Config.Labels['com.docker.compose.project.config_files']='D:/owned/infrastructure/runtime/compose.yaml,D:/owned/infrastructure/runtime/voice-compose.yaml';
  [void](Assert-OwnedContainer $mongoContainer @{'/data/db'='preserved'} 'mongo:8.0.20');
  $row.Config.Labels['com.docker.compose.project.config_files']='D:/owned/infrastructure/runtime/voice-compose.yaml,D:/owned/infrastructure/runtime/compose.yaml';
  $failed=$false;try{Assert-OwnedContainer $mongoContainer @{'/data/db'='preserved'} 'mongo:8.0.20'}catch{if($_.Exception.Message -cne 'CONTAINER_OWNERSHIP_DRIFT'){throw};$failed=$true};if(-not $failed){throw 'REORDERED_COMPOSE_ACCEPTED'};
  $row.Config.Labels['com.docker.compose.project.config_files']='D:/owned/infrastructure/runtime/compose.yaml,D:/foreign/voice-compose.yaml';
  $failed=$false;try{Assert-OwnedContainer $mongoContainer @{'/data/db'='preserved'} 'mongo:8.0.20'}catch{if($_.Exception.Message -cne 'CONTAINER_OWNERSHIP_DRIFT'){throw};$failed=$true};if(-not $failed){throw 'FOREIGN_VOICE_ACCEPTED'};
  $row.Config.Labels['com.docker.compose.project.config_files']='D:/owned/infrastructure/runtime/compose.yaml';
  $row.Config.Labels['com.docker.compose.project']='foreign';$failed=$false;try{Assert-OwnedContainer $mongoContainer @{'/data/db'='preserved'} 'mongo:8.0.20'}catch{if($_.Exception.Message -cne 'CONTAINER_OWNERSHIP_DRIFT'){throw};$failed=$true};if(-not $failed){throw 'FOREIGN_ACCEPTED'};
  $row.Config.Labels['com.docker.compose.project']='riverchat';$row.Mounts+=@{Destination='/foreign';Type='bind'};$failed=$false;try{Assert-OwnedContainer $mongoContainer @{'/data/db'='preserved'} 'mongo:8.0.20'}catch{if($_.Exception.Message -cne 'CONTAINER_OWNERSHIP_DRIFT'){throw};$failed=$true};if(-not $failed){throw 'EXTRA_MOUNT_ACCEPTED'};exit 0`;
  execFileSync('pwsh',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{stdio:'pipe',windowsHide:true});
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
  assert.doesNotMatch(script, /Copy-Item|Remove-Item|Stop-Process/);
  assert.match(script, /\$process.Kill\(\$true\)/);
  assert.match(script, /WaitForExit\(5000\)/);
  assert.match(script, /DOCKER_TIMEOUT_REMOTE_STATUS_UNVERIFIED/);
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
  assert.doesNotMatch(script, /\$env:POSTGRES_PASSWORD/);
  assert.match(script, /Exception\.Message -cmatch '\^\[A-Z\]\[A-Z0-9_\]\+\$'/);
  assert.match(script, /failure_line = \$_\.InvocationInfo\.ScriptLineNumber/);
  assert.match(script, /exception_type = \$_\.Exception\.GetType\(\)\.Name/);
  assert.match(script, /AUTH_CONFIG_INCOMPLETE/);
  assert.match(script, /test -z "\$MONGO_INITDB_ROOT_USERNAME"/);
  assert.match(script, /BACKUP_PREPARATION_FAILED/);
});

test('private directory helper writes only DACL and checks owner before persistence', () => {
  const helper = script.slice(script.indexOf('function Set-PrivateBackupDirectory'),
    script.indexOf('function Invoke-BackupPreparation'));
  assert.doesNotMatch(helper, /\.SetOwner\(|\bGet-Acl\s|\bSet-Acl\s+-/);
  assert.equal((helper.match(/FileSystemAclExtensions\]::GetAccessControl\(\$directoryInfo, \$sections\)/g) || []).length, 2);
  assert.match(helper, /AccessControlSections\]::Owner -bor/);
  assert.match(helper, /AccessControlSections\]::Access/);
  assert.doesNotMatch(helper, /AccessControlSections\]::(?:Audit|All)/);
  assert.ok(helper.indexOf('BACKUP_DIRECTORY_OWNER_MISMATCH') < helper.indexOf('::SetAccessControl'));
  assert.match(helper, /PropagationFlags -ne 'None'/);
  assert.match(helper, /\$rules.Count -ne \$allowed.Count/);
});

test('real Windows temporary ACL stays private, preserves owner/group and supports repeated calls',
  { skip: process.platform !== 'win32' }, (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'riverchat-backup-acl-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const command = `
      $ErrorActionPreference='Stop'
      $tokens=$null;$errors=$null
      $ast=[System.Management.Automation.Language.Parser]::ParseFile('${scriptPath.replace(/'/g, "''")}',[ref]$tokens,[ref]$errors)
      if($errors.Count){throw 'TEST_PARSE_FAILED'}
      $helper=$ast.Find({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Set-PrivateBackupDirectory'},$true)
      if(-not $helper){throw 'TEST_HELPER_MISSING'}
      . ([scriptblock]::Create($helper.Extent.Text))
      function Get-Acl {throw 'TEST_PROVIDER_GET_ACL_FORBIDDEN'}
      function Set-Acl {throw 'TEST_PROVIDER_SET_ACL_FORBIDDEN'}
      $directory='${root.replace(/'/g, "''")}'
      $sections=[Security.AccessControl.AccessControlSections]::Owner -bor [Security.AccessControl.AccessControlSections]::Group -bor [Security.AccessControl.AccessControlSections]::Access
      $before=[Security.AccessControl.DirectorySecurity]::new($directory,$sections)
      $sidType=[Security.Principal.SecurityIdentifier]
      $owner=$before.GetOwner($sidType).Value
      $group=$before.GetGroup($sidType).Value
      $extra=[Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new('S-1-1-0'),'Read','ContainerInherit, ObjectInherit','None','Allow')
      $before.AddAccessRule($extra)
      [IO.FileSystemAclExtensions]::SetAccessControl([IO.DirectoryInfo]::new($directory),$before)
      Set-PrivateBackupDirectory $directory
      Set-PrivateBackupDirectory $directory
      $actual=[Security.AccessControl.DirectorySecurity]::new($directory,$sections)
      if($actual.GetOwner($sidType).Value -cne $owner -or $actual.GetGroup($sidType).Value -cne $group){throw 'TEST_OWNER_GROUP_CHANGED'}
      $allowed=@([Security.Principal.WindowsIdentity]::GetCurrent().User.Value,'S-1-5-18','S-1-5-32-544') | Select-Object -Unique
      $rules=@($actual.GetAccessRules($true,$true,$sidType))
      if(-not $actual.AreAccessRulesProtected -or $rules.Count -ne $allowed.Count){throw 'TEST_ACL_NOT_PRIVATE'}
      foreach($rule in $rules){
        if($rule.IdentityReference.Value -notin $allowed -or $rule.IsInherited -or $rule.AccessControlType -ne 'Allow' -or $rule.FileSystemRights -ne 'FullControl' -or $rule.PropagationFlags -ne 'None' -or $rule.InheritanceFlags -ne 'ContainerInherit, ObjectInherit'){throw 'TEST_ACL_RULE_INVALID'}
      }
      $child=Join-Path $directory 'child'
      [void][IO.Directory]::CreateDirectory($child)
      $inherited=[Security.AccessControl.DirectorySecurity]::new($child,$sections)
      $childRules=@($inherited.GetAccessRules($true,$true,$sidType))
      if($childRules.Count -ne $allowed.Count){throw 'TEST_CHILD_RULE_COUNT'}
      foreach($rule in $childRules){if($rule.IdentityReference.Value -notin $allowed -or -not $rule.IsInherited -or $rule.AccessControlType -ne 'Allow' -or $rule.FileSystemRights -ne 'FullControl'){throw 'TEST_CHILD_NOT_PRIVATE'}}
    `;
    execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(command, 'utf16le').toString('base64')], { stdio: 'pipe', windowsHide: true });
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
