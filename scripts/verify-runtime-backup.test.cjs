'use strict';

// Pure PowerShell guard/parser and source invariants; NOT Docker/DB restore proof.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const scriptPath = path.join(__dirname, 'verify-runtime-backup.ps1');
const source = fs.readFileSync(scriptPath, 'utf8');
function powershell(body) {
  const preamble = `$tokens=$null;$errors=$null;$ast=[System.Management.Automation.Language.Parser]::ParseFile('${scriptPath.replace(/'/g, "''")}',[ref]$tokens,[ref]$errors);if($errors.Count){throw 'PARSE_FAILED'};`;
  execFileSync(
    'pwsh',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(preamble + body + ';exit 0', 'utf16le').toString('base64'),
    ],
    { stdio: 'pipe', windowsHide: true },
  );
}
test('PowerShell script parses without running Docker', () => powershell(''));
test('actual private-path walker handles a file and DirectoryInfo parents under strict mode', () => {
  powershell(`
    Set-StrictMode -Version Latest;$ErrorActionPreference='Stop'
    $fn=$ast.Find({param($n)$n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Assert-PrivatePath'},$true)
    . ([scriptblock]::Create($fn.Extent.Text))
    try{Assert-PrivatePath '${scriptPath.replace(/'/g, "''")}'}catch{if($_.Exception.Message -cne 'NONPRIVATE_ACL'){throw 'PATH_WALK_FAILED'}}
  `);
});
test('actual isolation guard allows only owned identity, resources and mounts', () => {
  powershell(`
    Set-StrictMode -Version Latest;$ErrorActionPreference='Stop'
    $fn=$ast.Find({param($n)$n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Assert-Isolation'},$true)
    . ([scriptblock]::Create($fn.Extent.Text))
    $id='a'*64;$image='sha256:'+('b'*64)
    $owner=@{Id=$id;Name='owned';Engine='postgres';Image=$image}
    $fixture=@{Id=$id;Name='/owned';Image=$image;Config=@{Labels=@{'riverchat.backup-verification'='token'}};HostConfig=@{NetworkMode='none';RestartPolicy=@{Name='no'};PortBindings=@{};Privileged=$false;Memory=1073741824;NanoCpus=1000000000;PidsLimit=128;Mounts=@(@{Type='bind';Source='D:\\private';Target='/backup';ReadOnly=$true});Tmpfs=@{'/var/lib/postgresql/data'='rw,nosuid,size=1073741824'}};Mounts=@(@{Type='bind';Destination='/backup';RW=$false})}
    $json=$fixture|ConvertTo-Json -Depth 10
    $good=$json|ConvertFrom-Json
    Assert-Isolation $good $owner 'D:\\private' 'token'
    $mutations=@(
      {param($c)$c.Id='c'*64},
      {param($c)$c.Name='/source'},
      {param($c)$c.Image='sha256:'+('d'*64)},
      {param($c)$c.Config.Labels.'riverchat.backup-verification'='other'},
      {param($c)$c.HostConfig.NetworkMode='bridge'},
      {param($c)$c.HostConfig.RestartPolicy.Name='always'},
      {param($c)$c.HostConfig.PortBindings=[pscustomobject]@{'5432/tcp'=@()}},
      {param($c)$c.HostConfig.Memory=0},
      {param($c)$c.HostConfig.NanoCpus=0},
      {param($c)$c.HostConfig.PidsLimit=0},
      {param($c)$c.HostConfig.Privileged=$true},
      {param($c)$c.HostConfig.Mounts[0].ReadOnly=$false},
      {param($c)$c.HostConfig.Mounts[0].Source='D:\\retained'},
      {param($c)$c.Mounts[0].RW=$true},
      {param($c)$c.Mounts[0].Type='volume'},
      {param($c)$c.Mounts+= [pscustomobject]@{Type='bind';Destination='/var/lib/postgresql/data';RW=$true}},
      {param($c)$c.HostConfig.Tmpfs.'/var/lib/postgresql/data'='rw'},
      {param($c)$c.HostConfig.PSObject.Properties.Remove('Tmpfs')}
    )
    foreach($mutate in $mutations){
      $c=$json|ConvertFrom-Json;& $mutate $c;$failed=$false
      try{Assert-Isolation $c $owner 'D:\\private' 'token'}catch{$failed=$true}
      if(-not $failed){throw 'GUARD_ACCEPTED_DRIFT'}
    }
  `);
});
test('exact authorized run, eight hashes, private ACL and no manifest replacement', () => {
  assert.match(source, /ValidateSet\('20261008T141743Z-875d2507183f405d9fd8dbf8de57ebec'\)/);
  assert.match(source, /artifacts\)\.Count -ne 8/);
  assert.match(source, /Get-FileHash/);
  assert.match(source, /NONPRIVATE_ACL/);
  assert.match(source, /REPARSE_PATH/);
  assert.match(source, /FileMode\]::CreateNew/);
  assert.ok(source.indexOf('Get-FileHash') < source.indexOf('$mongo = New-Isolated'));
});
test('full globals and unfiltered two Mongo/five PostgreSQL restores', () => {
  for (const flag of [
    '--preserveUUID',
    '--stopOnError',
    '--exit-on-error',
    '--create',
    '/backup/postgres-globals.sql',
    'ON_ERROR_STOP=1',
  ])
    assert.ok(source.includes(flag));
  assert.match(source, /\$i -le 2/);
  assert.match(source, /\$i -le 5/);
  assert.doesNotMatch(
    source,
    /--no-owner|--no-acl|--exclude|--nsInclude|--schema-only|--data-only/,
  );
  assert.match(source, /GLOBALS_ROLE_COUNT/);
  assert.match(source, /MONGO_DOCUMENT_COUNT/);
  assert.match(source, /RESTORED_DATABASE_SET/);
  assert.doesNotMatch(source, /if \(\$entries -eq 0\)/);
  assert.match(source, /MANIFEST_CHANGED/);
  assert.match(source, /ARTIFACT_CHANGED/);
});
test('lifecycle targets only guarded IDs, no retained mount or application execution', () => {
  assert.match(
    source,
    /Get-Isolated \$Owner\s+\$null = Invoke-Docker @\('rm', '--force', \$Owner.Id\)/,
  );
  assert.match(source, /Get-Isolated \$owner\s+\$null = Invoke-Docker @\('start', \$owner.Id\)/);
  assert.match(source, /CLEANUP_INCOMPLETE/);
  assert.match(source, /remote_operation_status_unverified/);
  assert.match(source, /DATABASE_MOUNT_NOT_TMPFS/);
  assert.doesNotMatch(source, /prune|compose|wacli|mongodata|pgdata|@\('(?:restart|stop|kill)'/);
  assert.match(source, /RedirectStandardError = \$true/);
  assert.doesNotMatch(source, /Write-(?:Host|Error)/);
  assert.match(source, /Exception\.Message -cmatch '\^\[A-Z_\]\+\$'/);
  assert.match(source, /cutover_allowed = \$false/);
  assert.match(source, /whatsapp_backed_up = \$false/);
});
