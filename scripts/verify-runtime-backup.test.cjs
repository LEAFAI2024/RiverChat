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
test('Docker is mandatory, pinned to an absolute non-reparse path, and rechecked for every invocation', () => {
  assert.match(source, /Parameter\(Mandatory\)\]\[string\]\$DockerPath/);
  assert.match(
    source,
    /Parameter\(Mandatory\)\]\[ValidatePattern\('\^\[a-f0-9\]\{64\}\$'\)\]\[string\]\$DockerSha256/,
  );
  assert.match(
    source,
    /Set-DockerExecutablePin \$script:dockerExecutable \$script:dockerExecutableSha256\s+\$info = \[Diagnostics\.ProcessStartInfo\]::new\(\$script:dockerExecutable\)/,
  );
  assert.doesNotMatch(source, /ProcessStartInfo\]::new\('docker'\)|dockerExecutable = 'docker'/);
  powershell(`
    Set-StrictMode -Version Latest;$ErrorActionPreference='Stop'
    $fn=$ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Set-DockerExecutablePin'},$true);. ([scriptblock]::Create($fn.Extent.Text))
    $path=Join-Path ([IO.Path]::GetTempPath()) ('docker-pin-'+[guid]::NewGuid().ToString('N')+'.exe')
    try {
      [IO.File]::WriteAllBytes($path,[byte[]](1,2,3,4));$hash=(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
      Set-DockerExecutablePin $path $hash
      if($script:dockerExecutable -cne $path -or $script:dockerExecutableSha256 -cne $hash){throw 'PIN_NOT_RETAINED'}
      [IO.File]::WriteAllBytes($path,[byte[]](5,6,7,8));$failed=$false
      try{Set-DockerExecutablePin $path $hash}catch{if($_.Exception.Message -cne 'DOCKER_PIN_MISMATCH'){throw};$failed=$true}
      if(-not $failed){throw 'DOCKER_DRIFT_ACCEPTED'}
      $failed=$false;try{Set-DockerExecutablePin 'docker.exe' $hash}catch{if($_.Exception.Message -cne 'DOCKER_PATH_INVALID'){throw};$failed=$true}
      if(-not $failed){throw 'RELATIVE_DOCKER_ACCEPTED'}
    } finally {Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue}
  `);
});
test('coordinating native caller may pin one fresh verification token for bounded owned cleanup', () => {
  assert.match(source, /ValidatePattern\('\^\[a-f0-9\]\{32\}\$'\)\]\[string\]\$VerificationToken/);
  assert.match(source, /PSBoundParameters\.ContainsKey\('VerificationToken'\)/);
  assert.match(source, /riverchat\.backup-verification=\$verification/);
  assert.match(source, /NewGuid\(\)\.ToString\('N'\)/);
});
test('v1 historical evidence uses explicit restore tooling; v2 requires exact archived image IDs without old containers', () => {
  powershell(`
    Set-StrictMode -Version Latest;$ErrorActionPreference='Stop'
    $fn=$ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Get-RestoreImages'},$true);. ([scriptblock]::Create($fn.Extent.Text))
    $script:calls=@();function Invoke-Docker {param($Arguments);$script:calls+=($Arguments -join ' ');$id=if($Arguments[-1].StartsWith('sha256:')){$Arguments[-1]}else{'sha256:'+('a'*64)};return @{Output=(@{Id=$id}|ConvertTo-Json)}}
    $manifest=[pscustomobject]@{format_version=1;source_container_ids=@(('b'*64),('c'*64))}
    $ids=@(Get-RestoreImages $manifest);if($ids.Count -ne 2 -or $calls[0] -cne 'image inspect mongo:8.0.20' -or $calls[1] -cne 'image inspect postgres:17-alpine'){throw 'HISTORICAL_TOOLING_INVALID'}
    $manifest.format_version=2;$manifest|Add-Member -NotePropertyName source_image_ids -NotePropertyValue @(('sha256:'+('d'*64)),('sha256:'+('e'*64)))
    $ids=@(Get-RestoreImages $manifest);if($ids[0] -cne $manifest.source_image_ids[0]){throw 'PIN_LOST'}
    $manifest.source_image_ids=@('mongo:latest');$failed=$false;try{Get-RestoreImages $manifest}catch{if($_.Exception.Message -cne 'SOURCE_IMAGE_CONTRACT'){throw};$failed=$true};if(-not $failed){throw 'MUTABLE_PIN_ACCEPTED'}
  `);
  assert.doesNotMatch(source, /leaf-login-g1a-(?:mongo|pg)-20260929|Get-Acl/);
  assert.match(source, /historical_source_images_verified = \$manifest.format_version -eq 2/);
});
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
test('readiness retries only a failed readiness command and stops on container drift', () => {
  powershell(`
    Set-StrictMode -Version Latest;$ErrorActionPreference='Stop'
    $isolatedFn=$ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Invoke-Isolated'},$true)
    $newFn=$ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'New-Isolated'},$true)
    . ([scriptblock]::Create($isolatedFn.Extent.Text));. ([scriptblock]::Create($newFn.Extent.Text))
    $script:container=[pscustomobject]@{State=@{Status='exited'}};$script:dockerCalls=0
    function Get-Isolated {return $script:container}
    function Invoke-Docker {param($Arguments,$TimeoutSeconds);$script:dockerCalls++;return @{Output='ok'}}
    $failed=$false;try{Invoke-Isolated @{Id='a'*64} @('probe')}catch{if($_.Exception.Message -cne 'CONTAINER_NOT_RUNNING'){throw};$failed=$true}
    if(-not $failed -or $dockerCalls -ne 0){throw 'EXITED_CONTAINER_EXECUTED'}
    $script:container.State.Status='running';[void](Invoke-Isolated @{Id='a'*64} @('probe'))
    if($dockerCalls -ne 1){throw 'RUNNING_CONTAINER_NOT_EXECUTED'}
    $script:owned=[Collections.Generic.List[object]]::new();$verification='a'*32;$runRoot='D:\\private';$script:attempt=0;$script:mode='transient'
    function Invoke-Docker {param($Arguments,$TimeoutSeconds);if($Arguments[0] -ceq 'create'){return @{Output=('b'*64)}};return @{Output='ok'}}
    function Get-Isolated {return $script:container}
    function Invoke-Isolated {param($Owner,$Command,$TimeoutSeconds);$script:attempt++;if($script:mode -ceq 'identity'){throw 'IDENTITY_DRIFT'};if($script:attempt -eq 1){throw 'DOCKER_FAILED'};return @{Output='ready'}}
    function Start-Sleep {param($Milliseconds)}
    $result=New-Isolated 'postgres' 'sha256:abc'
    if($script:attempt -ne 2 -or $result.Name -cne 'riverchat-restore-postgres-'+$verification){throw 'TRANSIENT_READINESS_NOT_RETRIED'}
    $script:attempt=0;$script:mode='identity';$failed=$false
    try{[void](New-Isolated 'postgres' 'sha256:abc')}catch{if($_.Exception.Message -cne 'IDENTITY_DRIFT'){throw};$failed=$true}
    if(-not $failed -or $script:attempt -ne 1){throw 'IDENTITY_DRIFT_WAS_RETRIED'}
  `);
});
test('bounded backup run identity, eight hashes, private ACL and no manifest replacement', () => {
  assert.ok(source.includes("ValidatePattern('^\\d{8}T\\d{6}Z-[a-f0-9]{32}$')"));
  const pattern = /^\d{8}T\d{6}Z-[a-f0-9]{32}$/;
  assert.ok(pattern.test('20261009T141743Z-875d2507183f405d9fd8dbf8de57ebec'));
  for (const value of ['../backup', '20261009T141743Z-../../outside', '', 'arbitrary'])
    assert.equal(pattern.test(value), false);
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
  assert.match(source, /\$process.Kill\(\$true\)/);
  assert.match(source, /WaitForExit\(5000\)/);
  assert.match(source, /DATABASE_MOUNT_NOT_TMPFS/);
  assert.doesNotMatch(source, /prune|compose|wacli|mongodata|pgdata|@\('(?:restart|stop|kill)'/);
  assert.match(source, /RedirectStandardError = \$true/);
  assert.doesNotMatch(source, /Write-(?:Host|Error)/);
  assert.match(source, /Exception\.Message -cmatch '\^\[A-Z_\]\+\$'/);
  assert.match(source, /cutover_allowed = \$false/);
  assert.match(source, /whatsapp_backed_up = \$false/);
});
