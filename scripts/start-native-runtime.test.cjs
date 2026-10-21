const { test } = require('node:test');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { join } = require('node:path');
const { readFileSync } = require('node:fs');

const helper = join(__dirname, 'start-native-runtime.ps1');

test(
  'runtime update lock is exclusive while held and remains reusable after release',
  { skip: process.platform !== 'win32' },
  () => run(`
$enterFunction=$ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Enter-RuntimeUpdateLock'},$false)
$exitFunction=$ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Exit-RuntimeUpdateLock'},$false)
. ([scriptblock]::Create($enterFunction.Extent.Text));. ([scriptblock]::Create($exitFunction.Extent.Text))
$fixture=Join-Path ([IO.Path]::GetTempPath()) ('riverchat-runtime-lock-test-'+[guid]::NewGuid().ToString('N'))
$private=Join-Path $fixture 'private';[void][IO.Directory]::CreateDirectory($private);$script:runtimeRoot=$fixture
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$acl=[Security.AccessControl.DirectorySecurity]::new();$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
$flags=[Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit
$rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::FullControl,$flags,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow)
[void]$acl.AddAccessRule($rule);[IO.FileSystemAclExtensions]::SetAccessControl((Get-Item -LiteralPath $private),$acl)
$lockPath=Join-Path $private 'release-image-update.lock'
try{
  Enter-RuntimeUpdateLock
  $blocked=$false;try{$other=[IO.File]::Open($lockPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$other.Dispose()}catch{$blocked=$true}
  if(-not $blocked){throw 'RUNTIME_LOCK_NOT_EXCLUSIVE'}
  Exit-RuntimeUpdateLock
  if(-not [IO.File]::Exists($lockPath)){throw 'RUNTIME_LOCK_PATH_WAS_REMOVED'}
  Enter-RuntimeUpdateLock;Exit-RuntimeUpdateLock
}finally{
  Exit-RuntimeUpdateLock
  Remove-Item -LiteralPath $fixture -Recurse -Force -ErrorAction Stop
}
`),
);

test('runtime release protection accepts the private directory root and still rejects sibling paths', () => {
  run(`
$fixture=Join-Path ([IO.Path]::GetTempPath()) ('riverchat-private-root-test-'+[guid]::NewGuid().ToString('N'))
$private=Join-Path $fixture 'private';$outside=Join-Path $fixture 'private-sibling'
[void][IO.Directory]::CreateDirectory($private);[void][IO.Directory]::CreateDirectory($outside)
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$acl=[Security.AccessControl.DirectorySecurity]::new();$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
$rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::FullControl,[Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow)
[void]$acl.AddAccessRule($rule);[IO.FileSystemAclExtensions]::SetAccessControl((Get-Item -LiteralPath $private),$acl)
$script:runtimeRoot=$fixture
try{
  Assert-RuntimeReleaseProtection $private -Directory
  try{Assert-RuntimeReleaseProtection $outside -Directory;throw 'PRIVATE_SIBLING_PATH_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_RELEASE_PATH_INVALID'){throw}}
}finally{Remove-Item -LiteralPath $fixture -Recurse -Force -ErrorAction Stop}
`);
});

test('Windows runtime preflight rejects every reparse-point component', () => {
  run(`
$tempRoot=Join-Path ([IO.Path]::GetTempPath()) ('riverchat-path-test-'+[guid]::NewGuid().ToString('N'))
$target=Join-Path $tempRoot 'target';$junction=Join-Path $tempRoot 'junction';$child=Join-Path $target 'child';$linkedChild=Join-Path $junction 'child'
[void][IO.Directory]::CreateDirectory($child)
try{
  New-Item -ItemType Junction -Path $junction -Target $target | Out-Null
  $item=Get-Item -LiteralPath $junction -Force
  if(-not ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'JUNCTION_FIXTURE_INVALID'}
  foreach($path in @($junction,$linkedChild)){try{Assert-RuntimePathChain -Path $path -Directory;throw 'REPARSE_PATH_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_PATH_REPARSE_DENIED'){throw}}}
}finally{
  try{if(Test-Path -LiteralPath $junction){Remove-Item -LiteralPath $junction -Force -ErrorAction Stop}}
  finally{
    $remainingJunction=Get-Item -LiteralPath $junction -Force -ErrorAction SilentlyContinue
    if($null -eq $remainingJunction -and (Test-Path -LiteralPath $tempRoot)){Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction Stop}
  }
}
`);
});

test('Windows runtime preflight rejects a reparse-point leaf file', (t) => {
  const { mkdtempSync, rmSync, symlinkSync, writeFileSync } = require('node:fs');
  const { tmpdir } = require('node:os');
  const root = mkdtempSync(join(tmpdir(), 'riverchat-runtime-leaf-reparse-'));
  const target = join(root, 'regular-target.txt');
  const link = join(root, 'private-config-link.txt');
  try {
    writeFileSync(target, 'test-only');
    try {
      symlinkSync(target, link, 'file');
    } catch (error) {
      if (process.platform === 'win32' && ['EPERM', 'EACCES'].includes(error.code)) {
        t.skip('This Windows host does not permit creating file symlinks.');
        return;
      }
      throw error;
    }
    run(`
$leaf='${link.replaceAll("'", "''")}'
try{Assert-RuntimePathChain -Path $leaf;throw 'LEAF_FILE_REPARSE_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_PATH_REPARSE_DENIED'){throw}}
`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('runtime filesystem preflight applies leaf reparse checks to private config, WACLI and Voice CA', () => {
  const source = readFileSync(helper, 'utf8');
  const filesystemChecks = source.slice(
    source.indexOf("Set-RuntimePhase 'filesystem-path-preflight'"),
    source.indexOf("Set-RuntimePhase 'configuration-preflight'"),
  );
  for (const path of ['private/librechat.yaml', 'private/wacli', 'preflight.cjs', 'pair.cjs']) {
    assert.ok(
      filesystemChecks.includes(path),
      `${path} must be included in runtime reparse checks`,
    );
  }
  assert.match(source, /Assert-RuntimePathChain -Path \$voiceCaPath/);
});

test('failure before Compose mutation never changes separately managed Voice Engine services', () => {
  run(`
$script:events=@()
function Enter-RuntimeUpdateLock { $script:runtimeUpdateLock=$true }
function Exit-RuntimeUpdateLock { $script:runtimeUpdateLock=$false }
function Wait-RuntimeDocker { }
function Assert-NoPendingCooperativeStop { }
function Test-RuntimePrerequisites { @{logRoot='formal';volumes=@('mongo','config','postgres')} }
function New-RuntimeRollbackPlan { param($Release) return [pscustomobject]@{Mode='new-install';PriorIds=@();InvocationContainerIds=@();InvocationCreatedContainerIds=@();TargetHash='hash'} }
function Assert-RuntimeStartupBaseline { param($Plan,$PreservedVolumes) return @() }
function Record-RuntimeHostCapacity { }
function Invoke-RuntimeStorage { }
function Test-Path { return $true }
function Invoke-Compose { throw 'PREVIOUS_API_LOOKUP_FAILED' }
function Add-Content { }
try{Start-NativeRuntime;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_START_FAILED'){throw}}
if($script:events.Count){throw 'VOICE_ENGINE_MUTATION_ATTEMPTED'}
`);
});

test('formal startup does not manage or health-gate the separately managed Voice Engine', () => {
  const source = readFileSync(helper, 'utf8');
  const entry = readFileSync(join(__dirname, '..', 'start-leaf-chat.ps1'), 'utf8');
  const startup = source.slice(source.indexOf('function Start-NativeRuntime'));
  const postStart = source.slice(
    source.indexOf('function Invoke-RuntimePostStartChecks'),
    source.indexOf('function Invoke-RuntimeRollback'),
  );
  assert.match(source, /Get-RuntimeVoiceOverlayStatus/);
  assert.doesNotMatch(
    startup,
    /Start-VoiceProxy|Assert-VoiceProxyReachable|container,\s*'start',\s*\$proxy/,
  );
  assert.doesNotMatch(postStart, /Assert-VoiceProxyReachable|voice-proxy-reachability/);
  assert.doesNotMatch(
    source,
    /function (?:Start-VoiceProxy|Assert-VoiceProxyReachable|Restore-RuntimeVoiceProxyState)\b/,
  );
  assert.match(
    source,
    /if \(\$voiceOverlayStatus\.Enabled\) \{\s*\$script:composeArgs \+= @\('--file', \$voiceComposeFile\)/,
  );
  assert.match(source, /network', 'ls', '--format', '\{\{\.Name\}\}'/);
  assert.doesNotMatch(source + entry, /PageOnly|PAGE_ONLY/);
});

test('API image activation is serialized, targets API only and restores the pin before any failed preflight can change services', () => {
  const source = readFileSync(helper, 'utf8');
  const entry = readFileSync(join(__dirname, '..', 'start-leaf-chat.ps1'), 'utf8');
  const startup = source.slice(source.indexOf('function Start-NativeRuntime {'));
  const rollback = source.slice(
    source.indexOf('function Invoke-RuntimeRollback {'),
    source.indexOf('function Assert-RenderedRuntimePorts {'),
  );
  assert.match(entry, /\[string\]\$ApiImage/);
  assert.match(entry, /\[string\]\$SourceSha256/);
  assert.match(entry, /\& \$startup @PSBoundParameters/);
  assert.match(startup, /Invoke-ImageUpdate \$privateRoot \$ApiImage \$apiSourceHash -Key RIVERCHAT_IMAGE -OperationLock \$script:runtimeUpdateLock/);
  assert.match(startup, /New-RuntimeApiPinRollbackPlan \$apiPriorHash/);
  assert.match(startup, /Restore-RuntimeApiPin \$apiPinRollbackPlan/);
  assert.match(startup, /Assert-RuntimeApiOnlyBaseline \$startupBaseline/);
  assert.match(startup, /'--force-recreate', '--no-deps'.*'api'/);
  assert.match(rollback, /'--force-recreate', '--no-deps'.*'api'/);
  assert.match(rollback, /Invoke-RuntimeComposeMutation \$Plan \$Plan\.PreservedVolumes \$rollbackArguments/);
  assert.match(rollback, /\$rollbackPlanForChecks = if \(\$Plan\.ApiOnlyActivation -eq \$true\) \{ \$Plan \} else \{ \$null \}/);
  assert.match(rollback, /Invoke-RuntimePostStartChecks \$priorRelease \$previousApiContainer \$apiContainer \$rollbackPlanForChecks/);
  assert.match(source, /RUNTIME_API_ONLY_UNRELATED_SERVICE_CHANGED/);
  assert.match(source, /Assert-RuntimeApiOnlyScope \$Plan/);
  assert.doesNotMatch(startup, /docker\.exe.*(?:compose|container)\s+(?:rm|down|prune)/);
});

test('API-only scope accepts only API replacement and rejects gateway, Admin, or database restart', () => {
  run(`
$services=@('api','web','admin-panel','mongodb','leaf-postgres')
$prior=@();$current=@()
foreach($service in $services){
  $record=[pscustomobject]@{Service=$service;Id=($service+'-old');Created='created';StartedAt='started';Image='image-'+$service;ImageRef='ref-'+$service;Running=$true;Status='running'}
  $prior+=,$record
  $replacement=$record.PSObject.Copy()
  if($service -eq 'api'){$replacement.Id='api-new';$replacement.Image='image-api-new';$replacement.ImageRef='new-digest'}
  $current+=,$replacement
}
$plan=[pscustomobject]@{ApiOnlyActivation=$true;ApiOnlyExpectedImage='new-digest';PriorContainers=$prior;InvocationRecords=$current}
Assert-RuntimeApiOnlyScope $plan
$current[1].Id='web-new'
try{Assert-RuntimeApiOnlyScope $plan;throw 'WEB_RESTART_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_API_ONLY_UNRELATED_SERVICE_CHANGED'){throw}}
$current[1].Id='web-old'
$current[2].StartedAt='restarted'
try{Assert-RuntimeApiOnlyScope $plan;throw 'ADMIN_RESTART_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_API_ONLY_UNRELATED_SERVICE_CHANGED'){throw}}
`);
});

test('API-only activation requires the complete existing runtime to be running', () => {
  run(`
$records=@(foreach($service in @('api','web','admin-panel','mongodb','leaf-postgres')){[pscustomobject]@{Service=$service;Running=$true;Status='running'}})
Assert-RuntimeApiOnlyBaseline $records
$records[3].Running=$false;$records[3].Status='exited'
try{Assert-RuntimeApiOnlyBaseline $records;throw 'STOPPED_DATABASE_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_API_ONLY_BASELINE_NOT_RUNNING'){throw}}
try{Assert-RuntimeApiOnlyBaseline @($records | Select-Object -First 4);throw 'INCOMPLETE_RUNTIME_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_API_ONLY_BASELINE_INVALID'){throw}}
`);
});

test('API pin preflight creates a verified prior backup and restores only the exact candidate bytes', () => {
  run(`
$fixture=Join-Path ([IO.Path]::GetTempPath()) ('runtime-api-pin-test-'+[guid]::NewGuid().ToString('N'))
$private=Join-Path $fixture 'private';[void][IO.Directory]::CreateDirectory($private);$runtimeRoot=$fixture
$release=Join-Path $private 'release.env'
$prior=[Text.Encoding]::UTF8.GetBytes(('RIVERCHAT_IMAGE=''sha256:'+('a'*64)+'''')+[Environment]::NewLine+"SECRET='preserve-me'"+[Environment]::NewLine)
$candidate=[Text.Encoding]::UTF8.GetBytes(('RIVERCHAT_IMAGE=''sha256:'+('b'*64)+'''')+[Environment]::NewLine+"SECRET='preserve-me'"+[Environment]::NewLine)
try{
  [IO.File]::WriteAllBytes($release,$prior)
  function Assert-RuntimeReleaseProtection { param($Path,[switch]$Directory,[switch]$ReadOnly) if(-not (Test-Path -LiteralPath $Path)){throw 'FIXTURE_PATH_MISSING'};if($ReadOnly -and -not ((Get-Item -LiteralPath $Path).Attributes -band [IO.FileAttributes]::ReadOnly)){throw 'FIXTURE_BACKUP_NOT_READONLY'} }
  $priorHash=Get-RuntimeBytesHash $prior;$targetHash=Get-RuntimeBytesHash $candidate
  $plan=New-RuntimeApiPinRollbackPlan $priorHash $targetHash $prior
  [IO.File]::WriteAllBytes($release,$candidate)
  Restore-RuntimeApiPin $plan
  if((Get-RuntimeFileHash $release) -cne $priorHash){throw 'API_PIN_NOT_RESTORED'}
  if([Convert]::ToBase64String($prior) -cne [Convert]::ToBase64String([IO.File]::ReadAllBytes($release))){throw 'PRIOR_RELEASE_BYTES_CHANGED'}
  if((Get-RuntimeFileHash $plan.PriorBackup) -cne $priorHash){throw 'PRIOR_BACKUP_CHANGED'}
  if(@(Get-ChildItem -LiteralPath $private -Filter '*.stage').Count){throw 'ROLLBACK_STAGE_REMAINS'}
}finally{
  foreach($file in @(Get-ChildItem -LiteralPath $private -File -Force -ErrorAction SilentlyContinue)){[IO.File]::SetAttributes($file.FullName,[IO.FileAttributes]::Normal)}
  [IO.Directory]::Delete($fixture,$true)
}
`);
});

test('API pin rollback refuses a release file that changed after the candidate was staged', () => {
  run(`
$fixture=Join-Path ([IO.Path]::GetTempPath()) ('runtime-api-pin-cas-test-'+[guid]::NewGuid().ToString('N'))
$private=Join-Path $fixture 'private';[void][IO.Directory]::CreateDirectory($private);$runtimeRoot=$fixture
$release=Join-Path $private 'release.env'
$prior=[Text.Encoding]::UTF8.GetBytes(('RIVERCHAT_IMAGE=''sha256:'+('a'*64)+'''')+[Environment]::NewLine+"SECRET='preserve-me'"+[Environment]::NewLine)
$candidate=[Text.Encoding]::UTF8.GetBytes(('RIVERCHAT_IMAGE=''sha256:'+('b'*64)+'''')+[Environment]::NewLine+"SECRET='preserve-me'"+[Environment]::NewLine)
try{
  [IO.File]::WriteAllBytes($release,$prior)
  function Assert-RuntimeReleaseProtection { param($Path,[switch]$Directory,[switch]$ReadOnly) if(-not (Test-Path -LiteralPath $Path)){throw 'FIXTURE_PATH_MISSING'};if($ReadOnly -and -not ((Get-Item -LiteralPath $Path).Attributes -band [IO.FileAttributes]::ReadOnly)){throw 'FIXTURE_BACKUP_NOT_READONLY'} }
  $plan=New-RuntimeApiPinRollbackPlan (Get-RuntimeBytesHash $prior) (Get-RuntimeBytesHash $candidate) $prior
  [IO.File]::WriteAllText($release,'foreign-change')
  try{Restore-RuntimeApiPin $plan;throw 'CAS_CONFLICT_OVERWRITTEN'}catch{if($_.Exception.Message -cne 'RUNTIME_RELEASE_SOURCE_CAS_MISMATCH'){throw}}
  if([IO.File]::ReadAllText($release) -cne 'foreign-change'){throw 'FOREIGN_BYTES_CHANGED'}
}finally{
  foreach($file in @(Get-ChildItem -LiteralPath $private -File -Force -ErrorAction SilentlyContinue)){[IO.File]::SetAttributes($file.FullName,[IO.FileAttributes]::Normal)}
  [IO.Directory]::Delete($fixture,$true)
}
`);
});

test('Admin page health is required before RiverChat reports ready', () => {
  const source = readFileSync(helper, 'utf8');
  const postStart = source.slice(
    source.indexOf('function Invoke-RuntimePostStartChecks'),
    source.indexOf('function Invoke-RuntimeRollback'),
  );
  assert.match(postStart, /pair\.cjs/);
  assert.match(postStart, /Set-RuntimePhase 'admin-health'/);
  assert.match(postStart, /http:\/\/127\.0\.0\.1:3050\/health/);
  assert.match(postStart, /RUNTIME_ADMIN_HEALTH_FAILED/);
  run(`
$script:checks=@()
$script:adminStatus=200
function Assert-RuntimePorts { $script:checks+='ports' }
function Invoke-BoundedCommand { $script:checks+='pair';return '' }
function Invoke-WebRequest { param($Uri,$TimeoutSec,$MaximumRedirection);if($Uri -cne 'http://127.0.0.1:3050/health' -or $TimeoutSec -ne 10 -or $MaximumRedirection -ne 0){throw 'WRONG_ADMIN_HEALTH_CHECK'};$script:checks+='admin';return @{StatusCode=$script:adminStatus} }
Invoke-RuntimePostStartChecks ([pscustomobject]@{volumes=@()}) 'api-container' 'api-container' $null
if(($script:checks -join ',') -cne 'ports,pair,admin' -or $script:runtimePhase -cne 'admin-health'){throw 'ADMIN_PAGE_HEALTH_NOT_CHECKED'}
$script:adminStatus=503
try { Invoke-RuntimePostStartChecks ([pscustomobject]@{volumes=@()}) 'api-container' 'api-container' $null; throw 'UNEXPECTED_SUCCESS' } catch { if($_.Exception.Message -cne 'RUNTIME_ADMIN_HEALTH_FAILED'){throw} }
`);
});

test('prior runtime Compose selection requires one exact configuration set across all services', () => {
  run(`
$base=[IO.Path]::GetFullPath($composeFile);$voice=[IO.Path]::GetFullPath($voiceComposeFile)
$services=@('api','web','admin-panel','mongodb','leaf-postgres')
$voiceRecords=@($services | ForEach-Object { [pscustomobject]@{Service=$_;ConfigFiles="$base,$voice"} })
$resolved=@(Get-RuntimeComposeFilesFromRecords $voiceRecords)
if($resolved.Count -ne 2 -or $resolved[0] -cne $base -or $resolved[1] -cne $voice){throw 'PRIOR_VOICE_COMPOSE_SET_NOT_RESTORED'}
$baseRecords=@($services | ForEach-Object { [pscustomobject]@{Service=$_;ConfigFiles=$base} })
$resolved=@(Get-RuntimeComposeFilesFromRecords $baseRecords)
if($resolved.Count -ne 1 -or $resolved[0] -cne $base){throw 'PRIOR_BASE_COMPOSE_SET_NOT_RESTORED'}
$mixed=@(
  [pscustomobject]@{Service='web';ConfigFiles=$base},
  [pscustomobject]@{Service='api';ConfigFiles="$base,$voice"},
  [pscustomobject]@{Service='admin-panel';ConfigFiles=$base},
  [pscustomobject]@{Service='mongodb';ConfigFiles=$base},
  [pscustomobject]@{Service='leaf-postgres';ConfigFiles=$base}
)
$script:composeArgs=@('compose','--file',$base)
try{Get-RuntimeComposeFilesFromRecords $mixed;throw 'MIXED_PRIOR_COMPOSE_SET_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_PRIOR_COMPOSE_SET_INVALID'){throw}}
try{Set-RuntimeComposeFilesFromRecords $mixed;throw 'MIXED_PRIOR_COMPOSE_SET_APPLIED'}catch{if($_.Exception.Message -cne 'RUNTIME_PRIOR_COMPOSE_SET_INVALID'){throw}}
if($script:composeArgs -ccontains $voice){throw 'MIXED_COMPOSE_MUTATED_RUNTIME_STATE'}
$inventory=@();$i=0
foreach($record in $voiceRecords){$i++;$id=([string][char]([int][char]'a'+$i-1))*64;$record|Add-Member -NotePropertyName Id -NotePropertyValue $id -Force;$record|Add-Member -NotePropertyName Created -NotePropertyValue '2026-10-17T00:00:00Z' -Force;$record|Add-Member -NotePropertyName Project -NotePropertyValue 'riverchat' -Force;$record|Add-Member -NotePropertyName WorkingDir -NotePropertyValue ([IO.Path]::GetFullPath($runtimeRoot)) -Force;$record|Add-Member -NotePropertyName Mounts -NotePropertyValue @() -Force;$inventory+=,$record}
$plan=[pscustomobject]@{ComposeProject='riverchat';ComposeWorkingDir=[IO.Path]::GetFullPath($runtimeRoot);ComposeConfigFiles=@($base,$voice)}
$locked=@(Assert-RuntimeLockedComposeInventory $inventory $plan @())
if($locked.Count -ne 5){throw 'UNIFORM_COMPOSE_GENERATION_REJECTED'}
$mixedInventory=@();$i=0
foreach($record in $mixed){$i++;$id=([string][char]([int][char]'f'+$i-1))*64;$record|Add-Member -NotePropertyName Id -NotePropertyValue $id -Force;$record|Add-Member -NotePropertyName Created -NotePropertyValue '2026-10-17T00:00:00Z' -Force;$record|Add-Member -NotePropertyName Project -NotePropertyValue 'riverchat' -Force;$record|Add-Member -NotePropertyName WorkingDir -NotePropertyValue ([IO.Path]::GetFullPath($runtimeRoot)) -Force;$record|Add-Member -NotePropertyName Mounts -NotePropertyValue @() -Force;$mixedInventory+=,$record}
try{Assert-RuntimeLockedComposeInventory $mixedInventory $plan @();throw 'MIXED_COMPOSE_INVENTORY_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_CONTAINER_OWNERSHIP_INVALID'){throw}}
$foreign=[pscustomobject]@{Id=('f'*64);Created='2026-10-17T00:00:00Z';Project='foreign';Service='api';ConfigFiles=$base;WorkingDir=[IO.Path]::GetFullPath($runtimeRoot);Mounts=@()}
try{Assert-RuntimeLockedComposeInventory (@($inventory)+@($foreign)) $plan @();throw 'FOREIGN_RUNTIME_COMPOSE_OWNER_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_CONTAINER_OWNERSHIP_INVALID'){throw}}
$mixed[1].ConfigFiles='D:\\foreign\\compose.yaml'
try{Get-RuntimeComposeFilesFromRecords $mixed;throw 'UNKNOWN_PRIOR_COMPOSE_SET_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_PRIOR_COMPOSE_SET_INVALID'){throw}}
`);
});

test('rollback restores the prior voice overlay without managing its separate Engine', () => {
  run(
    `
$script:events=@()
$base=[IO.Path]::GetFullPath($composeFile);$voice=[IO.Path]::GetFullPath($voiceComposeFile)
$plan=[pscustomobject]@{Mode='existing-runtime';PriorComposeConfigFiles=@($base,$voice);PreservedVolumes=@('mongo','config','postgres');InvocationContainerIds=@(('a'*64));ComposeConfigFiles=@($base)}
function Assert-RuntimeRollbackOwnership { $script:events+='ownership' }
function Assert-RuntimePriorImages { $script:events+='images' }
function Restore-RuntimePriorReleaseFile { $script:events+='restore-release' }
function Assert-RuntimePriorComposeImages { if($script:composeArgs -cnotcontains $voiceComposeFile){throw 'PRIOR_COMPOSE_CONFIG_NOT_SELECTED'};$script:events+='prior-config' }
function Get-RuntimeVoiceOverlayStatus { [pscustomobject]@{Enabled=$true;Reason='configured'} }
function Invoke-Compose {
  param($Arguments,$TimeoutSeconds)
  if($Arguments[0] -ceq 'ps'){if($Arguments[-1] -cne 'api'){throw 'WRONG_ROLLBACK_API_LOOKUP'};return 'api-container'}
  if($Arguments[0] -cne 'up' -or $script:composeArgs -cnotcontains $voiceComposeFile){throw 'ROLLBACK_DROPPED_VOICE_OVERLAY'}
  $script:events+='compose-up'
  return ''
}
function Get-RuntimeProjectContainers { $script:events+='inventory';return @() }
function Assert-RuntimeInvocationContainerSnapshot { $script:events+='snapshot' }
function Invoke-RuntimePostStartChecks { param($Release,$PreviousApiContainer,$ApiContainer);if($ApiContainer -cne 'api-container'){throw 'WRONG_ROLLBACK_API_ID'};$script:events+='post-start-checks' }
Invoke-RuntimeRollback $plan ([pscustomobject]@{volumes=@('mongo','config','postgres')})
if(($script:events -join ',') -cne 'ownership,images,restore-release,prior-config,inventory,snapshot,compose-up,post-start-checks'){throw 'ROLLBACK_ORDER_INVALID:' + ($script:events -join ',')}
`,
    { realRollback: true },
  );
});

test('rollback restores text services without the voice overlay when its external network is gone', () => {
  const output = run(
    `
$base=[IO.Path]::GetFullPath($composeFile);$voice=[IO.Path]::GetFullPath($voiceComposeFile)
$plan=[pscustomobject]@{Mode='existing-runtime';PriorComposeConfigFiles=@($base,$voice);PreservedVolumes=@('mongo','config','postgres');InvocationContainerIds=@(('a'*64));PriorContainers=@()}
function Assert-RuntimeRollbackOwnership { }
function Assert-RuntimePriorImages { }
function Restore-RuntimePriorReleaseFile { }
function Get-RuntimeVoiceOverlayStatus { [pscustomobject]@{Enabled=$false;Reason='network-unavailable'} }
function Assert-RuntimePriorComposeImages { if($script:composeArgs -ccontains $voiceComposeFile){throw 'ROLLBACK_REQUIRED_MISSING_VOICE_NETWORK'} }
function Invoke-Compose {
  param($Arguments,$TimeoutSeconds)
  if($Arguments[0] -ceq 'ps'){return 'api-container'}
  if($Arguments[0] -ceq 'up' -and $script:composeArgs -cnotcontains $voiceComposeFile){$script:rollbackComposeUp=$true;return ''}
  throw 'ROLLBACK_DID_NOT_RESTORE_TEXT_ONLY'
}
function Get-RuntimeProjectContainers { return @() }
function Assert-RuntimeInvocationContainerSnapshot { }
function Invoke-RuntimePostStartChecks { }
Invoke-RuntimeRollback $plan ([pscustomobject]@{volumes=@('mongo','config','postgres')})
if(-not $script:rollbackComposeUp -or $script:composeArgs -ccontains $voiceComposeFile){throw 'VOICE_NETWORK_ABSENCE_BLOCKED_ROLLBACK'}
`,
    { realRollback: true },
  );
  assert.match(output, /feature=voice; state=unavailable; reason=network-unavailable/);
});

test('CheckOnly permits core-runtime verification while the optional Voice Engine is unavailable', () => {
  const output = run(`
$CheckOnly=$true;$script:events=@()
function Wait-RuntimeDocker { $script:events+='docker-ready' }
function Test-Path { return $true }
function Assert-RuntimePathChain { param($Path,[switch]$Directory) }
function Assert-RenderedRuntimePorts { param($Configuration) }
function Assert-RuntimePorts { param($PreservedVolumes,[switch]$RequirePublishedPorts) }
function Invoke-RuntimeStorage { param([switch]$CheckOnly) $script:events+='storage' }
function Invoke-Compose { throw 'COMPOSE_RAN_BEFORE_PROXY_GATE' }
function Test-RuntimePrerequisites {
  $status=Get-RuntimeVoiceOverlayStatus
  if(-not $status.Enabled){Write-RuntimeOptionalFeatureStatus 'voice' 'unavailable' $status.Reason}
  return @{logRoot='formal';volumes=@('mongo','config','postgres')}
}
function Invoke-BoundedCommand {
  param($Executable,$Arguments,$TimeoutSeconds)
  if($Executable -ceq 'node.exe' -and $Arguments[0] -like '*preflight.cjs'){return ''}
  if($Executable -ceq 'node.exe' -and $Arguments[0] -ceq '-e' -and $Arguments[1] -like '*RIVERCHAT_VOICE_CA_FILE*'){return 'D:\\voice\\ca.crt'}
  if($Executable -ceq 'node.exe' -and $Arguments[0] -ceq '-e' -and $Arguments[1] -like '*BEGIN CERTIFICATE*'){return ''}
  if($Executable -ceq 'docker.exe' -and ($Arguments -join ',') -ceq 'network,ls,--format,{{.Name}}'){return ''}
  throw 'UNEXPECTED_PREFLIGHT_COMMAND'
}
Start-NativeRuntime
if(($script:events -join ',') -cne 'docker-ready,storage'){throw 'CHECKONLY_DID_NOT_VERIFY_CORE_RUNTIME'}
`);
  assert.match(output, /feature=voice; state=unavailable; reason=network-unavailable/);
  assert.match(output, /RUNTIME_CHECK_PASSED_NOT_STARTED/);
});

test('normal startup completes the text path when the optional Voice network is absent', () => {
  const output = run(`
$script:events=@()
function Enter-RuntimeUpdateLock { $script:runtimeUpdateLock=[pscustomobject]@{test=$true} }
function Exit-RuntimeUpdateLock { $script:runtimeUpdateLock=$null }
function Wait-RuntimeDocker { }
function Assert-NoPendingCooperativeStop { }
function Test-Path { return $true }
function Assert-RuntimePathChain { param($Path,[switch]$Directory) }
function Assert-RenderedRuntimePorts { param($Configuration) }
function Assert-RuntimePorts { param($PreservedVolumes,[switch]$RequirePublishedPorts) }
function New-RuntimeRollbackPlan { param($Release) [pscustomobject]@{Mode='new-install';PriorIds=@();BaselineIds=@();InvocationContainerIds=@();InvocationCreatedContainerIds=@();InvocationSnapshotVerified=$false} }
function Assert-RuntimeStartupBaseline { param($Plan,$PreservedVolumes) $script:events+='baseline';return @() }
function Set-RuntimeInvocationContainerBaseline { param($Plan,$Records) $script:events+='locked-compose-baseline' }
function Record-RuntimeHostCapacity { }
function Invoke-RuntimeStorage { }
function Invoke-RuntimeComposeMutation {
  param($Plan,$PreservedVolumes,$Arguments,$TimeoutSeconds)
  if($script:composeArgs -ccontains $voiceComposeFile){throw 'OPTIONAL_VOICE_OVERLAY_SELECTED_WITHOUT_NETWORK'}
  $script:events+='compose-mutation'
  $script:composeRollbackProofVerified=$true
}
function Invoke-RuntimePostStartChecks { $script:events+='post-checks' }
function Invoke-Compose {
  param($Arguments,$TimeoutSeconds)
  $script:events+=('compose-'+($Arguments -join ','))
  switch($Arguments -join ','){
    'config,--quiet' { return '' }
    'config,--format,json' { return '{"services":{}}' }
    'config,--images' { return (@('api-image','web-image','admin-image','mongo-image','postgres-image') -join [Environment]::NewLine) }
    'ps,--quiet,api' { return 'api-container' }
    default { throw 'UNEXPECTED_COMPOSE_COMMAND' }
  }
}
function Invoke-BoundedCommand {
  param($Executable,$Arguments,$TimeoutSeconds)
  if($Executable -ceq 'node.exe' -and $Arguments[0] -like '*preflight.cjs'){return ''}
  if($Executable -ceq 'node.exe' -and $Arguments[0] -ceq '-e' -and $Arguments[1] -like '*BEGIN CERTIFICATE*'){return ''}
  if($Executable -ceq 'node.exe' -and $Arguments[0] -ceq '-e' -and $Arguments[1] -like '*RIVERCHAT_VOICE_CA_FILE*'){return 'D:\\voice\\ca.crt'}
  if($Executable -ceq 'node.exe' -and $Arguments[0] -ceq '-e' -and $Arguments[1] -like '*JSON.stringify({images*'){return '{"images":["api-image","admin-image"],"volumes":["mongo","config","postgres"],"logRoot":"formal"}'}
  if($Executable -ceq 'docker.exe' -and ($Arguments -join ',') -ceq 'network,ls,--format,{{.Name}}'){return ''}
  if($Executable -ceq 'docker.exe' -and $Arguments[0] -ceq 'image' -and $Arguments[1] -ceq 'inspect'){return 'sha256:' + ('a'*64)}
  if($Executable -ceq 'docker.exe' -and $Arguments[0] -ceq 'volume' -and $Arguments[1] -ceq 'inspect'){return $Arguments[-1]}
  throw 'UNEXPECTED_PREFLIGHT_OR_VOICE_ENGINE_COMMAND'
}
function Add-Content { param($LiteralPath,$Value) $script:failureLog=$Value }
try { Start-NativeRuntime } catch { throw ('TEXT_START_FAILED:' + $_.Exception.Message + ':' + $script:failureLog + ':events=' + ($script:events -join '|')) }
if(($script:events -notcontains 'compose-mutation') -or ($script:events -notcontains 'post-checks')){throw 'TEXT_RUNTIME_DID_NOT_COMPLETE'}
if($script:composeArgs -ccontains $voiceComposeFile){throw 'VOICE_OVERLAY_WAS_NOT_OPTIONAL'}
`);
  assert.match(output, /feature=voice; state=unavailable; reason=network-unavailable/);
  assert.match(output, /RUNTIME_READY/);
});

test('normal startup reaches text readiness while the separately managed Voice Engine is stopped', () => {
  const output = run(`
$script:engineProbes=0;$script:events=@()
function Enter-RuntimeUpdateLock { $script:runtimeUpdateLock=[pscustomobject]@{test=$true} }
function Exit-RuntimeUpdateLock { $script:runtimeUpdateLock=$null }
function Wait-RuntimeDocker { }
function Assert-NoPendingCooperativeStop { }
function Test-Path { return $true }
function Assert-RuntimePathChain { param($Path,[switch]$Directory) }
function Assert-RenderedRuntimePorts { param($Configuration) }
function Assert-RuntimePorts { param($PreservedVolumes,[switch]$RequirePublishedPorts) if($RequirePublishedPorts){$script:events+='text-ports-ready'} }
function New-RuntimeRollbackPlan { param($Release) [pscustomobject]@{Mode='new-install';PriorIds=@();BaselineIds=@();InvocationContainerIds=@();InvocationCreatedContainerIds=@();InvocationSnapshotVerified=$false} }
function Assert-RuntimeStartupBaseline { param($Plan,$PreservedVolumes) $script:events+='baseline';return @() }
function Set-RuntimeInvocationContainerBaseline { param($Plan,$Records) $script:events+='locked-compose-baseline' }
function Record-RuntimeHostCapacity { }
function Invoke-RuntimeStorage { }
function Invoke-RuntimeComposeMutation {
  param($Plan,$PreservedVolumes,$Arguments,$TimeoutSeconds)
  if($script:composeArgs -cnotcontains $voiceComposeFile){throw 'CONFIGURED_VOICE_OVERLAY_NOT_SELECTED'}
  $script:events+='text-compose-started'
  $script:composeRollbackProofVerified=$true
}
function Invoke-Compose {
  param($Arguments,$TimeoutSeconds)
  switch($Arguments -join ','){
    'config,--quiet' { return '' }
    'config,--format,json' { return '{"services":{}}' }
    'config,--images' { return (@('api-image','web-image','admin-image','mongo-image','postgres-image') -join [Environment]::NewLine) }
    'ps,--quiet,api' { return 'api-container' }
    default { throw ('UNEXPECTED_COMPOSE_COMMAND:' + ($Arguments -join ',')) }
  }
}
function Invoke-BoundedCommand {
  param($Executable,$Arguments,$TimeoutSeconds)
  if($Executable -ceq 'node.exe' -and $Arguments[0] -like '*preflight.cjs'){return ''}
  if($Executable -ceq 'node.exe' -and $Arguments[0] -ceq '-e' -and $Arguments[1] -like '*RIVERCHAT_VOICE_CA_FILE*'){return 'D:\\voice\\ca.crt'}
  if($Executable -ceq 'node.exe' -and $Arguments[0] -ceq '-e' -and $Arguments[1] -like '*BEGIN CERTIFICATE*'){return ''}
  if($Executable -ceq 'docker.exe' -and ($Arguments -join ',') -ceq 'network,ls,--format,{{.Name}}'){return 'leaf-voice-control'}
  if($Executable -ceq 'docker.exe' -and $Arguments[0] -ceq 'container' -and $Arguments[1] -ceq 'inspect'){$script:engineProbes++;throw 'VOICE_ENGINE_IS_STOPPED'}
  if($Executable -ceq 'node.exe' -and $Arguments[0] -like '*pair.cjs'){$script:events+='paired-pages-ready';return ''}
  if($Executable -ceq 'node.exe' -and $Arguments[0] -ceq '-e' -and $Arguments[1] -like '*JSON.stringify({images*'){return '{"images":["api-image","admin-image"],"volumes":["mongo","config","postgres"],"logRoot":"formal"}'}
  if($Executable -ceq 'docker.exe' -and $Arguments[0] -ceq 'image' -and $Arguments[1] -ceq 'inspect'){return 'sha256:' + ('a'*64)}
  if($Executable -ceq 'docker.exe' -and $Arguments[0] -ceq 'volume' -and $Arguments[1] -ceq 'inspect'){return $Arguments[-1]}
  throw 'UNEXPECTED_RUNTIME_PROBE'
}
function Invoke-WebRequest {
  param($Uri,$TimeoutSec,$MaximumRedirection)
  if($Uri -cne 'http://127.0.0.1:3050/health'){throw 'WRONG_ADMIN_HEALTH_CHECK'}
  $script:events+='admin-ready'
  return @{StatusCode=200}
}
function Add-Content { param($LiteralPath,$Value) }
try { Start-NativeRuntime } catch { throw ('TEXT_RUNTIME_BLOCKED_BY_STOPPED_ENGINE:' + $_.Exception.Message) }
if($script:engineProbes -ne 0){throw 'VOICE_ENGINE_HEALTH_GATED_TEXT_STARTUP'}
if(($script:events -notcontains 'text-compose-started') -or ($script:events -notcontains 'text-ports-ready') -or ($script:events -notcontains 'paired-pages-ready') -or ($script:events -notcontains 'admin-ready')){throw 'TEXT_RUNTIME_READINESS_INCOMPLETE'}
`);
  assert.match(output, /RUNTIME_READY/);
});

test('failed Compose inventory cannot erase the original allowlisted command diagnostic', () => {
  run(`
$mutationFunction=$ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Invoke-RuntimeComposeMutation'},$false)
. ([scriptblock]::Create($mutationFunction.Extent.Text))
$script:lastRuntimeCommandDiagnostic='WSL_DATA_DISK_MISSING'
function Invoke-Compose { throw 'RUNTIME_COMMAND_FAILED' }
function Set-RuntimeFailedComposeSnapshot { $script:lastRuntimeCommandDiagnostic=$null }
try { Invoke-RuntimeComposeMutation ([pscustomobject]@{}) @() @('up') 30; throw 'UNEXPECTED_SUCCESS' } catch { if ($_.Exception.Message -cne 'RUNTIME_COMMAND_FAILED') { throw } }
if($script:lastRuntimeCommandDiagnostic -cne 'WSL_DATA_DISK_MISSING' -or -not $script:composeRollbackProofVerified){throw 'COMPOSE_FAILURE_DIAGNOSTIC_WAS_LOST'}
`);
});

test('CheckOnly does not require the Voice proxy when its optional network is present', () => {
  const output = run(`
$CheckOnly=$true;$script:events=@()
function Wait-RuntimeDocker { $script:events+='docker-ready' }
function Test-Path { return $true }
function Assert-RuntimePathChain { param($Path,[switch]$Directory) }
function Assert-RenderedRuntimePorts { param($Configuration) }
function Assert-RuntimePorts { param($PreservedVolumes,[switch]$RequirePublishedPorts) }
function Invoke-RuntimeStorage { param([switch]$CheckOnly) $script:events+='storage' }
function Invoke-Compose { throw 'COMPOSE_RAN_BEFORE_CHECKONLY_RETURN' }
function Test-RuntimePrerequisites {
  $status=Get-RuntimeVoiceOverlayStatus
  if(-not $status.Enabled){Write-RuntimeOptionalFeatureStatus 'voice' 'unavailable' $status.Reason}
  return @{logRoot='formal';volumes=@('mongo','config','postgres')}
}
function Invoke-BoundedCommand {
  param($Executable,$Arguments,$TimeoutSeconds)
  if($Executable -ceq 'node.exe' -and $Arguments[0] -like '*preflight.cjs'){return ''}
  if($Executable -ceq 'node.exe' -and $Arguments[0] -ceq '-e' -and $Arguments[1] -like '*RIVERCHAT_VOICE_CA_FILE*'){return 'D:\\voice\\ca.crt'}
  if($Executable -ceq 'node.exe' -and $Arguments[0] -ceq '-e' -and $Arguments[1] -like '*BEGIN CERTIFICATE*'){return ''}
  if($Executable -ceq 'docker.exe' -and ($Arguments -join ',') -ceq 'network,ls,--format,{{.Name}}'){return 'leaf-voice-control'}
  throw 'VOICE_PROXY_OR_UNEXPECTED_CHECK_RAN'
}
Start-NativeRuntime
if(($script:events -join ',') -cne 'docker-ready,storage'){throw 'CHECKONLY_DID_NOT_VERIFY_CORE_RUNTIME'}
`);
  assert.match(output, /RUNTIME_CHECK_PASSED_NOT_STARTED/);
});
test('storage initialization budget remains bounded and preserves result verification', () => {
  const source = readFileSync(helper, 'utf8');
  assert.ok(
    source.includes(
      "Invoke-BoundedCommand 'pwsh.exe' @('-NoProfile', '-NonInteractive', '-File', $helper, $mode) 240",
    ),
  );
  assert.ok(source.includes('$process.Kill($true)'));
  assert.ok(
    source.includes(
      'if ($result.success -ne $true -or $result.storage_permissions_verified -ne $true)',
    ),
  );
  assert.ok(source.includes('$result.storage_write_access_verified -isnot [bool]'));
});
const restoreDockerWait = `
$waitFunction=$ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Wait-RuntimeDocker'},$false)
. ([scriptblock]::Create($waitFunction.Extent.Text))
`;
const restoreDockerDeadline = `
$deadlineFunction=$ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Get-RuntimeDockerRemainingMilliseconds'},$false)
. ([scriptblock]::Create($deadlineFunction.Extent.Text))
`;
const restoreRuntimeStorage = `
$storageFunction=$ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Invoke-RuntimeStorage'},$false)
. ([scriptblock]::Create($storageFunction.Extent.Text))
`;
function run(body, { realRollback = false } = {}) {
  const rollbackStub = realRollback
    ? ''
    : 'function Invoke-RuntimeRollback { param($Plan,$Release) [void]($script:rollbackCalls++) }';
  const script = `
$ErrorActionPreference='Stop'
$tokens=$null; $errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile('${helper.replaceAll("'", "''")}',[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw 'PARSE_FAILED' }
foreach ($fn in $ast.FindAll({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst]},$false)) { Invoke-Expression $fn.Extent.Text }
$CheckOnly=$false; $Stop=$false; $InstallStartupTask=$false; $FromStartupTask=$false; $ApiImage=$null; $SourceSha256=$null
$repoRoot='${join(__dirname, '..').replaceAll("'", "''")}'; $runtimeRoot=Join-Path $repoRoot 'infrastructure/runtime'; $composeFile=Join-Path $runtimeRoot 'compose.yaml'; $voiceComposeFile=Join-Path $runtimeRoot 'voice-compose.yaml'; $releaseFile=Join-Path $runtimeRoot 'private/release.env'; $apiFile=Join-Path $runtimeRoot 'private/api.env';$script:composeArgs=@('compose','--project-name','riverchat','--project-directory',$runtimeRoot,'--env-file',$releaseFile,'--file',$composeFile)
function Invoke-RuntimeStorage { param([switch]$CheckOnly) }
function Wait-RuntimeDocker { }
function Stop-CooperativeNativeRuntime { }
function Invoke-CooperativeDockerCommand { throw 'UNSTUBBED_COOPERATIVE_COMMAND' }
function Assert-NoPendingCooperativeStop { }
function Enter-RuntimeUpdateLock { $script:runtimeUpdateLock=[pscustomobject]@{test=$true} }
function Exit-RuntimeUpdateLock { $script:runtimeUpdateLock=$null }
function New-RuntimeRollbackPlan { param($Release) [pscustomobject]@{Mode='new-install';PriorIds=@();BaselineIds=@();ComposeBaselineIds=$null;InvocationContainerIds=@();InvocationCreatedContainerIds=@()} }
function Assert-RuntimeStartupBaseline { param($Plan,$PreservedVolumes) }
${rollbackStub}
${body}
exit 0
`;
  const result = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return result.stdout;
}

test('runtime storage wrapper requires Boolean write verification with exact mode semantics', () => {
  run(`
$script:response='{"success":true,"storage_permissions_verified":true,"storage_write_access_verified":false}'
function Invoke-BoundedCommand { return $script:response }
${restoreRuntimeStorage}
Invoke-RuntimeStorage -CheckOnly
$script:response='{"success":true,"storage_permissions_verified":true,"storage_write_access_verified":true}'
try{Invoke-RuntimeStorage -CheckOnly;throw 'CHECK_ONLY_WRITE_CLAIM_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_STORAGE_WRITE_ACCESS_NOT_VERIFIED'){throw}}
$script:response='{"success":true,"storage_permissions_verified":true,"storage_write_access_verified":"false"}'
try{Invoke-RuntimeStorage -CheckOnly;throw 'STRING_BOOLEAN_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_STORAGE_WRITE_ACCESS_NOT_VERIFIED'){throw}}
$script:response='{"success":true,"storage_permissions_verified":true,"storage_write_access_verified":true}'
Invoke-RuntimeStorage
$script:response='{"success":true,"storage_permissions_verified":true,"storage_write_access_verified":false}'
try{Invoke-RuntimeStorage;throw 'NORMAL_WRITE_CHECK_MISSING'}catch{if($_.Exception.Message -cne 'RUNTIME_STORAGE_WRITE_ACCESS_NOT_VERIFIED'){throw}}
$script:response='{"success":true,"storage_permissions_verified":true,"storage_write_access_verified":"true"}'
try{Invoke-RuntimeStorage;throw 'STRING_BOOLEAN_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_STORAGE_WRITE_ACCESS_NOT_VERIFIED'){throw}}
`);
});

test('Docker readiness retries failed probes, then returns on daemon readiness', () => {
  run(
    restoreDockerWait +
      `
$script:probes=0;$script:sleeps=0
function Get-RuntimeDockerRemainingMilliseconds { return 60000 }
function Start-Sleep { param($Milliseconds) if($Milliseconds -ne 1000){throw 'WAIT_UNBOUNDED'};$script:sleeps++ }
function Invoke-BoundedCommand {
  param($Executable,$Arguments,$TimeoutSeconds)
  if($Executable -cne 'docker.exe' -or ($Arguments -join ',') -cne 'info,--format,{{.ServerVersion}}' -or $TimeoutSeconds -ne 5){throw 'UNSAFE_PROBE'}
  $script:probes++
  if($script:probes -eq 1){throw 'RUNTIME_COMMAND_FAILED'}
  if($script:probes -eq 2){throw 'RUNTIME_COMMAND_TIMEOUT'}
  return '27.0.0'
}
Wait-RuntimeDocker
if($script:probes -ne 3 -or $script:sleeps -ne 2 -or $script:runtimePhase -cne 'docker-readiness'){throw 'RETRY_SEQUENCE_INVALID'}
`,
  );
});

test('Docker readiness fails immediately for deterministic WSL and host-configuration faults', () => {
  run(
    restoreDockerWait +
      `
$script:probes=0;$script:sleeps=0
function Get-RuntimeDockerRemainingMilliseconds { return 60000 }
function Start-Sleep { $script:sleeps++ }
function Invoke-BoundedCommand {
  $script:probes++
  throw 'RUNTIME_COMMAND_FAILED'
}
foreach($diagnostic in @('WSL_DATA_DISK_MISSING','WSL_COMPONENT_METADATA_MISSING','DOCKER_STORAGE_EXHAUSTED','TLS_CERTIFICATE_INVALID','ACCESS_DENIED')){
  $script:lastRuntimeCommandDiagnostic=$diagnostic
  try{Wait-RuntimeDocker;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_DOCKER_READINESS_FAILED'){throw}}
}
if($script:probes -ne 5 -or $script:sleeps -ne 0){throw 'FATAL_DOCKER_READINESS_RETRIED'}
`,
  );
});

test('Docker readiness stops inside 60 seconds including probe cleanup budget', () => {
  run(
    restoreDockerWait +
      `
$script:remaining=11000;$script:probes=0
function Get-RuntimeDockerRemainingMilliseconds { return $script:remaining }
function Start-Sleep { param($Milliseconds) $script:remaining-=$Milliseconds }
function Invoke-BoundedCommand {
  param($Executable,$Arguments,$TimeoutSeconds)
  if($TimeoutSeconds -gt 5 -or $TimeoutSeconds*1000+5000 -gt $script:remaining){throw 'PROBE_EXCEEDS_DEADLINE'}
  $script:probes++;$script:remaining-=($TimeoutSeconds*1000+5000)
  throw 'RUNTIME_COMMAND_TIMEOUT'
}
try{Wait-RuntimeDocker;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_DOCKER_READINESS_TIMEOUT'){throw}}
if($script:remaining -lt 0 -or $script:probes -ne 1){throw 'DEADLINE_EXCEEDED'}
`,
  );
});

test('Docker readiness deadline supports the bounded five-minute logon startup window', () => {
  run(
    restoreDockerDeadline +
      `
$clock=[Diagnostics.Stopwatch]::StartNew()
$remaining=Get-RuntimeDockerRemainingMilliseconds $clock 300
$clock.Stop()
if($remaining -gt 300000 -or $remaining -lt 299000){throw 'STARTUP_DEADLINE_NOT_FIVE_MINUTES'}
`,
  );
});

test('Docker readiness rejects empty response and never retries failed process cleanup', () => {
  run(
    restoreDockerWait +
      `
$script:probes=0
function Get-RuntimeDockerRemainingMilliseconds { return 60000 }
function Start-Sleep { }
function Invoke-BoundedCommand {
  $script:probes++
  if($script:probes -eq 1){return ' '}
  throw 'RUNTIME_COMMAND_CLEANUP_FAILED'
}
try{Wait-RuntimeDocker;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_COMMAND_CLEANUP_FAILED'){throw}}
if($script:probes -ne 2){throw 'CLEANUP_FAILURE_RETRIED'}
`,
  );
});

test('manual and scheduled starts wait before preflight; task installation does not mutate services', () => {
  run(`
function Wait-RuntimeDocker { param([int]$TimeoutSeconds=60) $script:events+=\"wait:$TimeoutSeconds\" }
function Test-RuntimePrerequisites { $script:events+='preflight';throw 'END_PROBE' }
function Stop-CooperativeNativeRuntime { $script:events+='stop' }
foreach($mode in @('normal','CheckOnly','FromStartupTask')){
  $CheckOnly=$false;$Stop=$false;$InstallStartupTask=$false;$FromStartupTask=$false
  if($mode -cne 'normal'){Set-Variable -Name $mode -Value $true}
  $script:events=@()
  try{Start-NativeRuntime;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'END_PROBE'){throw}}
  $expected=if($mode -ceq 'FromStartupTask'){'wait:300,preflight'}else{'wait:60,preflight'}
  if(($script:events -join ',') -cne $expected){throw 'MODE_WAIT_VIOLATION'}
}
$script:events=@();$CheckOnly=$false;$FromStartupTask=$false;$Stop=$true;Start-NativeRuntime;if(($script:events -join ',') -cne 'stop'){throw 'STOP_WAITED_OR_PREFLIGHTED'}
$CheckOnly=$false;$Stop=$false;$FromStartupTask=$false;$InstallStartupTask=$true
$script:events=@()
function Install-RuntimeStartupTask { $script:events+='install-task' }
$result=Start-NativeRuntime
if(($script:events -join ',') -cne 'install-task' -or $result -cne 'RUNTIME_STARTUP_TASK_INSTALLED'){throw 'TASK_INSTALLATION_DID_NOT_RETURN_CLEANLY'}
`);
});

test('Docker readiness expiry prevents preflight, storage, logs and Compose writes', () => {
  run(`
function Wait-RuntimeDocker { throw 'RUNTIME_DOCKER_READINESS_TIMEOUT' }
function Test-RuntimePrerequisites { throw 'PREFLIGHT_AFTER_FAILURE' }
function Invoke-RuntimeStorage { throw 'STORAGE_AFTER_FAILURE' }
function Invoke-Compose { throw 'COMPOSE_AFTER_FAILURE' }
function Add-Content { throw 'LOG_AFTER_FAILURE' }
try{Start-NativeRuntime;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_DOCKER_READINESS_TIMEOUT'){throw}}
`);
});

test('CheckOnly validates and returns before every write or runtime mutation', () => {
  assert.match(
    run(`
$CheckOnly=$true
function Test-RuntimePrerequisites { @{logRoot='C:\\missing'} }
function Invoke-Compose { throw 'MUTATION' }
function Install-RuntimeStartupTask { throw 'TASK_WRITE' }
function Add-Content { throw 'LOG_WRITE' }
function Invoke-WebRequest { throw 'HEALTH_REQUEST' }
Start-NativeRuntime
`),
    /RUNTIME_CHECK_PASSED_NOT_STARTED/,
  );
});

test('storage initialization failure prevents Compose up and startup logging', () => {
  run(`
function Test-RuntimePrerequisites { @{logRoot='formal'} }
function Test-Path { return $true }
function Invoke-RuntimeStorage { param([switch]$CheckOnly) if($CheckOnly){throw 'UNEXPECTED_CHECK'}; throw 'STORAGE_FAILED' }
function Invoke-Compose { throw 'COMPOSE_MUST_NOT_START' }
function Add-Content { throw 'LOG_MUST_NOT_WRITE' }
try{Start-NativeRuntime;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'STORAGE_FAILED'){throw}}
`);
});

test('CheckOnly invokes only readonly storage mode', () => {
  run(`
$CheckOnly=$true
function Test-RuntimePrerequisites { @{logRoot='formal'} }
function Invoke-RuntimeStorage { param([switch]$CheckOnly) if(-not $CheckOnly){throw 'INITIALIZATION_FORBIDDEN'};$script:checked=$true }
function Invoke-Compose { throw 'COMPOSE_MUTATION' }
function Add-Content { throw 'LOG_MUTATION' }
Start-NativeRuntime
if(-not $script:checked){throw 'STORAGE_CHECK_SKIPPED'}
`);
});

test('normal start verifies published ownership after compose up', () => {
  run(`
$script:events=@()
function Test-RuntimePrerequisites { @{logRoot='formal';volumes=@('mongo','config','postgres')} }
function Record-RuntimeHostCapacity { }
function Test-Path { return $true }
function Invoke-RuntimeStorage { param([switch]$CheckOnly) if($CheckOnly){throw 'UNEXPECTED_CHECK'};$script:events+='storage' }
function Invoke-Compose { param($Arguments) if($Arguments[0] -ceq 'ps'){return 'api-container'}; if($Arguments[0] -ceq 'up'){if($script:events.Count -ne 1 -or $script:events[0] -cne 'storage'){throw 'STORAGE_MISSING'};$script:events+='up'} }
function Set-RuntimeInvocationContainerSnapshot { param($Plan,$PreservedVolumes) $Plan.InvocationContainerIds=@(('a'*64));$Plan.InvocationCreatedContainerIds=@(('a'*64)) }
function Assert-RuntimePorts { param($PreservedVolumes,[switch]$RequirePublishedPorts) if(($PreservedVolumes -join ',') -cne 'mongo,config,postgres' -or -not $RequirePublishedPorts){throw 'POST_START_OWNERSHIP_CHECK_MISSING'};$script:events+='ownership' }
function Invoke-BoundedCommand { return '' }
function Invoke-WebRequest { @{StatusCode=200} }
function Add-Content { }
Start-NativeRuntime
if(($script:events -join ',') -cne 'storage,up,ownership'){throw 'INCORRECT_START_ORDER'}
`);
});

for (const previousApi of ['old-api', '']) {
  test(`${previousApi || 'missing'} previous API identity refreshes the web proxy before pair readiness on regular startup`, () => {
    run(`
function Test-RuntimePrerequisites { @{logRoot=$repoRoot;volumes=@('mongo','config','postgres')} }
function Record-RuntimeHostCapacity { }
function Test-Path { return $true }
function Invoke-RuntimeStorage { }
function Invoke-Compose {
  param($Arguments,$TimeoutSeconds)
  if ($Arguments[0] -ceq 'ps') { $script:psCount++; return $(if ($script:psCount -eq 1) { '${previousApi}' } else { 'new-api' }) }
  if ($Arguments[0] -ceq 'up' -and $Arguments -contains '--force-recreate') {
    $expectedArgs = 'up,--detach,--no-build,--pull,never,--force-recreate,--wait,--wait-timeout,60,web'
    if (($Arguments -join ',') -cne $expectedArgs -or $TimeoutSeconds -ne 90) { throw 'WEB_READINESS_NOT_BOUNDED' }
    $script:webRecreated=$true; return ''
  }
  if ($Arguments[0] -ceq 'up') { return '' }
  throw 'UNEXPECTED_COMPOSE'
}
function Set-RuntimeInvocationContainerSnapshot { param($Plan,$PreservedVolumes) $Plan.InvocationContainerIds=@(('a'*64));$Plan.InvocationCreatedContainerIds=@(('a'*64)) }
function Assert-RuntimePorts { param($PreservedVolumes,[switch]$RequirePublishedPorts) if(-not $RequirePublishedPorts){throw 'POST_START_OWNERSHIP_CHECK_MISSING'} }
function Invoke-BoundedCommand { if (-not $script:webRecreated) { throw 'PAIR_BEFORE_WEB_RECREATE' }; return '' }
function Invoke-WebRequest { return @{StatusCode=200} }
function Add-Content { }
Start-NativeRuntime
if (-not $script:webRecreated) { throw 'WEB_NOT_RECREATED' }
`);
  });
}

test('API-only activation leaves the dynamic-DNS web gateway unchanged while regular startup refreshes it', () => {
  run(`
function Assert-RuntimeApiOnlyScope { param($Plan) $script:scopeChecked=$true }
function Start-Sleep { param($Seconds) $script:slept=$Seconds }
function Invoke-RuntimeComposeMutation { param($Plan,$PreservedVolumes,$Arguments,$TimeoutSeconds) $script:capturedArgs=@($Arguments);$script:capturedTimeout=$TimeoutSeconds;return '' }
function Invoke-Compose { param($Arguments,$TimeoutSeconds) $script:capturedArgs=@($Arguments);$script:capturedTimeout=$TimeoutSeconds;return '' }
function Assert-RuntimePorts { param($PreservedVolumes,[switch]$RequirePublishedPorts) }
function Invoke-BoundedCommand { return '' }
function Invoke-WebRequest { return @{StatusCode=200} }
$release=[pscustomobject]@{volumes=@()}
$plan=[pscustomobject]@{ApiOnlyActivation=$true}
Invoke-RuntimePostStartChecks $release 'old-api' 'new-api' $plan
if($script:slept -ne 6 -or $script:capturedArgs -or -not $script:scopeChecked){throw 'API_ONLY_WEB_STABILITY_SCOPE_INVALID'}
$script:scopeChecked=$false
$script:slept=0
Invoke-RuntimePostStartChecks $release 'old-api' 'new-api' $null
if(($script:capturedArgs -join ',') -cne 'up,--detach,--no-build,--pull,never,--force-recreate,--wait,--wait-timeout,60,web' -or $script:scopeChecked -or $script:slept){throw 'REGULAR_WEB_REFRESH_CHANGED'}
`);
});

test('API-only source hash is preserved across update-helper dot-sourcing', () => {
  const source = readFileSync(join(__dirname, 'start-native-runtime.ps1'), 'utf8');
  const capture = source.indexOf('$apiSourceHash = $SourceSha256');
  const helper = source.indexOf(". (Join-Path $PSScriptRoot 'update-runtime-image.ps1')", capture);
  const compare = source.indexOf('Get-RuntimeBytesHash $priorBytes) -cne $apiSourceHash', helper);
  const update = source.indexOf('Invoke-ImageUpdate $privateRoot $ApiImage $apiSourceHash', compare);
  assert.ok(capture >= 0 && helper > capture && compare > helper && update > compare);
});

test('missing API identity after Compose readiness fails before ownership or pair checks', () => {
  run(`
function Test-RuntimePrerequisites { @{logRoot=$repoRoot;volumes=@('mongo','config','postgres')} }
function Record-RuntimeHostCapacity { }
function Test-Path { return $true }
function Invoke-RuntimeStorage { }
function Set-RuntimeInvocationContainerSnapshot { param($Plan,$PreservedVolumes) $Plan.InvocationContainerIds=@(('a'*64));$Plan.InvocationCreatedContainerIds=@(('a'*64)) }
function Invoke-Compose { param($Arguments,$TimeoutSeconds) if($Arguments[0] -ceq 'ps'){return ''};if($Arguments[0] -ceq 'up'){return ''};throw 'UNEXPECTED_COMPOSE' }
function Assert-RuntimePorts { throw 'OWNERSHIP_AFTER_MISSING_API' }
function Invoke-BoundedCommand { throw 'PAIR_AFTER_MISSING_API' }
function Add-Content { param($LiteralPath,$Value) if($Value -notmatch 'RUNTIME_START_FAILED; phase=compose-readiness; cause=RUNTIME_API_CONTAINER_ID_MISSING;.*rollback=succeeded'){throw 'FAILURE_DETAILS_MISSING'} }
try { Start-NativeRuntime; throw 'UNEXPECTED_SUCCESS' } catch { if($_.Exception.Message -cne 'RUNTIME_START_FAILED'){throw} }
if($script:runtimePhase -cne 'compose-readiness'){throw 'WRONG_MISSING_API_PHASE'}
`);
});

test('preflight failure prevents start and writes', () => {
  run(`
function Test-RuntimePrerequisites { throw 'PREFLIGHT_FAILED' }
function Invoke-Compose { throw 'MUTATION' }
function Add-Content { throw 'LOG_WRITE' }
try { Start-NativeRuntime; throw 'UNEXPECTED_SUCCESS' } catch { if ($_.Exception.Message -cne 'PREFLIGHT_FAILED') { throw } }
`);
});

test('conflicting modes fail before preflight', () => {
  run(`
$CheckOnly=$true; $Stop=$true
function Test-RuntimePrerequisites { throw 'PREFLIGHT_CALLED' }
try { Start-NativeRuntime; throw 'UNEXPECTED_SUCCESS' } catch { if ($_.Exception.Message -cne 'RUNTIME_MODE_CONFLICT') { throw } }
`);
});

test('native listener is refused even if Docker advertises the port', () => {
  run(`
function Invoke-BoundedCommand {
  param($Executable,$Arguments)
  if ($Arguments[0] -eq 'ps') { return 'owned' }
  @{Id='owned'; State=@{Running=$true}; Config=@{Labels=@{'com.docker.compose.project'='riverchat'; 'com.docker.compose.service'='api'; 'com.docker.compose.project.config_files'=$composeFile; 'com.docker.compose.project.working_dir'=$runtimeRoot}}; NetworkSettings=@{Ports=@{'33080/tcp'=@(@{HostIp='127.0.0.1';HostPort='33080'})}}} | ConvertTo-Json -Depth 8 -Compress
}
function Get-NetTCPConnection { @{LocalPort=33080; LocalAddress='127.0.0.1'; OwningProcess=123} }
function Get-Process { @{ProcessName='node'} }
try { Assert-RuntimePorts; throw 'UNEXPECTED_SUCCESS' } catch { if ($_.Exception.Message -cne 'RUNTIME_PORT_NOT_OWNED:33080') { throw } }
`);
});

test('foreign Compose project publishing a protected port is refused', () => {
  run(`
function Invoke-BoundedCommand {
  param($Executable,$Arguments)
  if ($Arguments[0] -eq 'ps') { return 'foreign' }
  @{Id='foreign'; State=@{Running=$true}; Config=@{Labels=@{'com.docker.compose.project'='other'}}; NetworkSettings=@{Ports=@{'80/tcp'=@(@{HostIp='127.0.0.1';HostPort='33090'})}}} | ConvertTo-Json -Depth 8 -Compress
}
function Get-NetTCPConnection { throw 'SHOULD_NOT_REACH_LISTENERS' }
try { Assert-RuntimePorts; throw 'UNEXPECTED_SUCCESS' } catch { if ($_.Exception.Message -cne 'RUNTIME_PORT_NOT_OWNED:33090') { throw } }
`);
});

for (const binding of [
  { name: 'public host bind', hostIp: '0.0.0.0', hostPort: '33080', containerPort: '33080/tcp' },
  {
    name: 'wrong container port',
    hostIp: '127.0.0.1',
    hostPort: '33080',
    containerPort: '33081/tcp',
  },
  {
    name: 'unexpected extra port',
    hostIp: '127.0.0.1',
    hostPort: '33081',
    containerPort: '33080/tcp',
  },
]) {
  test(`${binding.name} is refused for the API port`, () => {
    run(`
function Invoke-BoundedCommand {
  param($Executable,$Arguments)
  if ($Arguments[0] -eq 'ps') { return 'owned' }
  @{Id='owned';State=@{Running=$true};Config=@{Labels=@{'com.docker.compose.project'='riverchat';'com.docker.compose.service'='api';'com.docker.compose.project.config_files'=$composeFile;'com.docker.compose.project.working_dir'=$runtimeRoot}};NetworkSettings=@{Ports=@{'${binding.containerPort}'=@(@{HostIp='${binding.hostIp}';HostPort='${binding.hostPort}'})}}} | ConvertTo-Json -Depth 8 -Compress
}
function Get-NetTCPConnection { return @() }
try { Assert-RuntimePorts; throw 'UNEXPECTED_SUCCESS' } catch { if ($_.Exception.Message -cne 'RUNTIME_PORT_BINDING_INVALID:33080') { throw } }
`);
  });
}

test('post-start ownership requires the API, web and admin ports to be published', () => {
  run(`
function Invoke-BoundedCommand { return '' }
function Get-NetTCPConnection { return @() }
try { Assert-RuntimePorts -RequirePublishedPorts; throw 'UNEXPECTED_SUCCESS' } catch { if ($_.Exception.Message -cne 'RUNTIME_PORT_MISSING:33080') { throw } }
`);
});

test('a Docker listener bound beyond loopback is refused', () => {
  run(`
function Invoke-BoundedCommand {
  param($Executable,$Arguments)
  if ($Arguments[0] -eq 'ps') { return 'owned' }
  @{Id='owned';State=@{Running=$true};Config=@{Labels=@{'com.docker.compose.project'='riverchat';'com.docker.compose.service'='api';'com.docker.compose.project.config_files'=$composeFile;'com.docker.compose.project.working_dir'=$runtimeRoot}};NetworkSettings=@{Ports=@{'33080/tcp'=@(@{HostIp='127.0.0.1';HostPort='33080'})}}} | ConvertTo-Json -Depth 8 -Compress
}
function Get-NetTCPConnection { @{LocalPort=33080;LocalAddress='0.0.0.0';OwningProcess=123} }
function Get-Process { @{ProcessName='com.docker.backend'} }
try { Assert-RuntimePorts; throw 'UNEXPECTED_SUCCESS' } catch { if ($_.Exception.Message -cne 'RUNTIME_PORT_BIND_ADDRESS_INVALID:33080') { throw } }
`);
});

test('rendered Compose ports are verified before any runtime mutation', () => {
  run(`
$script:composeCalls=@()
function Test-Path { return $true }
function Assert-RuntimePathChain { param($Path,[switch]$Directory) }
function Invoke-BoundedCommand {
  param($Executable,$Arguments)
  if ($Arguments[0] -like '*preflight.cjs') { return '' }
  if ($Arguments[0] -eq '-e') { return '' }
  return ''
}
function Invoke-Compose {
  param($Arguments)
  $script:composeCalls += ($Arguments -join ',')
  if ($Arguments -contains '--quiet') { return '' }
  if ($Arguments -contains '--format') {
    return '{"services":{"api":{"ports":[{"host_ip":"0.0.0.0","published":"33080","target":33080,"protocol":"tcp"}]},"web":{"ports":[{"host_ip":"127.0.0.1","published":"33090","target":80,"protocol":"tcp"}]},"admin-panel":{"ports":[{"host_ip":"127.0.0.1","published":"3050","target":3000,"protocol":"tcp"}]}}}'
  }
  throw 'COMPOSE_AFTER_INVALID_PORTS'
}
try { Test-RuntimePrerequisites; throw 'UNEXPECTED_SUCCESS' } catch { if ($_.Exception.Message -cne 'RUNTIME_PORT_CONFIGURATION_INVALID:33080') { throw } }
if ($script:composeCalls -contains 'up') { throw 'STARTED_AFTER_INVALID_PORTS' }
if ($script:composeCalls -contains 'config,--images') { throw 'IMAGE_INSPECTION_AFTER_INVALID_PORTS' }
`);
});

test('rendered port validator rejects missing, extra and mismatched bindings', () => {
  run(`
$validJson='{"services":{"api":{"ports":[{"host_ip":"127.0.0.1","published":"33080","target":33080,"protocol":"tcp"}]},"web":{"ports":[{"host_ip":"127.0.0.1","published":"33090","target":80,"protocol":"tcp"}]},"admin-panel":{"ports":[{"host_ip":"127.0.0.1","published":"3050","target":3000,"protocol":"tcp"}]},"mongodb":{"ports":[]}}}'
$valid=ConvertFrom-Json $validJson
Assert-RenderedRuntimePorts $valid
$missing=ConvertFrom-Json $validJson
$missing.services.PSObject.Properties.Remove('admin-panel')
try { Assert-RenderedRuntimePorts $missing; throw 'UNEXPECTED_SUCCESS' } catch { if ($_.Exception.Message -cne 'RUNTIME_PORT_CONFIGURATION_MISSING:3050') { throw } }
$extra=ConvertFrom-Json $validJson
$extra.services | Add-Member -MemberType NoteProperty -Name debug -Value ([pscustomobject]@{ports=@([pscustomobject]@{host_ip='127.0.0.1';published='3999';target=3999;protocol='tcp'})})
try { Assert-RenderedRuntimePorts $extra; throw 'UNEXPECTED_SUCCESS' } catch { if ($_.Exception.Message -cne 'RUNTIME_UNEXPECTED_PUBLISHED_PORT:debug') { throw } }
$mismatch=ConvertFrom-Json ($validJson.Replace('"target":33080','"target":33081'))
try { Assert-RenderedRuntimePorts $mismatch; throw 'UNEXPECTED_SUCCESS' } catch { if ($_.Exception.Message -cne 'RUNTIME_PORT_CONFIGURATION_INVALID:33080') { throw } }
`);
});

test('external command failure hides stdout and stderr', () => {
  run(`
try { Invoke-BoundedCommand 'pwsh.exe' @('-NoProfile','-Command','Write-Output SECRET; [Console]::Error.WriteLine("SECRET"); exit 7'); throw 'UNEXPECTED_SUCCESS' } catch { if ($_.Exception.Message -cne 'RUNTIME_COMMAND_FAILED') { throw } }
if($script:lastRuntimeCommandDiagnostic -cne 'EXTERNAL_COMMAND_FAILED'){throw 'UNSAFE_COMMAND_DIAGNOSTIC'}
`);
});

test('runtime diagnostics classify known failures without exposing command output', () => {
  run(`
$wsl='failed to read component versions: /opt/docker-desktop/componentsVersion.json; disk not found: no sd* disk with private-path'
if((Get-SafeRuntimeDiagnosticCode $wsl) -cne 'WSL_DATA_DISK_MISSING'){throw 'WSL_DISK_DIAGNOSTIC_MISSING'}
if((Get-SafeRuntimeDiagnosticCode 'cannot connect to the Docker daemon: secret token') -cne 'DOCKER_ENGINE_UNAVAILABLE'){throw 'DOCKER_DIAGNOSTIC_MISSING'}
if((Get-SafeRuntimeDiagnosticCode 'arbitrary private response') -cne 'EXTERNAL_COMMAND_FAILED'){throw 'UNKNOWN_DIAGNOSTIC_NOT_REDACTED'}
`);
});

test('runtime diagnostics report the last safe storage phase without leaking stderr', () => {
  const output = run(`
$stderr=@('STORAGE_PROGRESS; phase=image-inspection','STORAGE_PROGRESS; phase=docker-output-drain','SECRET') -join [Environment]::NewLine
if((Get-SafeRuntimeDiagnosticCode $stderr) -cne 'STORAGE_PHASE_DOCKER_OUTPUT_DRAIN'){throw 'STORAGE_PHASE_NOT_REPORTED'}
if((Get-SafeRuntimeDiagnosticCode 'STORAGE_PROGRESS; phase=bad;SECRET') -eq 'STORAGE_PHASE_BAD'){throw 'UNSAFE_PHASE_ACCEPTED'}
`);
  assert.doesNotMatch(output, /SECRET/);
});

test('runtime progress prints changed safe phases once and rejects injected phase text', () => {
  const output = run(`
Set-RuntimePhase 'compose-readiness'
Set-RuntimePhase 'compose-readiness'
Set-RuntimePhase 'pair-readiness'
try{Set-RuntimePhase 'pair-readiness;SECRET';throw 'UNSAFE_PHASE_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_PHASE_INVALID'){throw}}
`);
  assert.equal((output.match(/RUNTIME_PROGRESS;/g) ?? []).length, 2);
  assert.doesNotMatch(output, /SECRET/);
});

test('runtime progress reports each counted preflight item and rejects invalid counters', () => {
  const output = run(`
Write-RuntimeProgress -Phase 'image-inspection' -Current 1 -Total 5
Write-RuntimeProgress -Phase 'image-inspection' -Current 5 -Total 5
Write-RuntimeProgress -Phase 'volume-inspection' -Current 2 -Total 3
foreach($counter in @(@(0,3),@(4,3),@(1,0))){try{Write-RuntimeProgress -Phase 'volume-inspection' -Current $counter[0] -Total $counter[1];throw 'INVALID_PROGRESS_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_PROGRESS_INVALID'){throw}}}
try{Write-RuntimeProgress -Phase 'volume-inspection;SECRET' -Current 1 -Total 3;throw 'INJECTED_PROGRESS_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_PROGRESS_INVALID'){throw}}
`);
  assert.match(output, /RUNTIME_PROGRESS; phase=image-inspection; item=1\/5/);
  assert.match(output, /RUNTIME_PROGRESS; phase=image-inspection; item=5\/5/);
  assert.match(output, /RUNTIME_PROGRESS; phase=volume-inspection; item=2\/3/);
  assert.equal((output.match(/RUNTIME_PROGRESS;/g) ?? []).length, 3);
  assert.doesNotMatch(output, /SECRET/);
});

test('hung external command is bounded and killed', () => {
  run(`
try { Invoke-BoundedCommand 'pwsh.exe' @('-NoProfile','-Command','Start-Sleep -Seconds 60') 1; throw 'UNEXPECTED_SUCCESS' } catch { if ($_.Exception.Message -cne 'RUNTIME_COMMAND_TIMEOUT') { throw } }
`);
});

for (const failure of ['preflight', 'image', 'volume']) {
  test(`${failure} prerequisite failure prevents subsequent commands`, () => {
    run(`
$script:calls=@()
function Test-Path { return $true }
function Assert-RuntimePathChain { param($Path,[switch]$Directory) }
function Invoke-Compose {
  param($Arguments)
  if ($Arguments[0] -ne 'config' -or $Arguments[1] -notin @('--quiet','--format','--images')) { throw 'MUTATION' }
  if ($Arguments[1] -eq '--format') { return '{"services":{"api":{"ports":[{"host_ip":"127.0.0.1","published":"33080","target":33080,"protocol":"tcp"}]},"web":{"ports":[{"host_ip":"127.0.0.1","published":"33090","target":80,"protocol":"tcp"}]},"admin-panel":{"ports":[{"host_ip":"127.0.0.1","published":"3050","target":3000,"protocol":"tcp"}]}}}' }
  if ($Arguments[1] -eq '--images') { return "a\nb\nc\nd\ne" }
}
function Invoke-BoundedCommand {
  param($Executable,$Arguments)
  $script:calls += $Arguments[0]
  if ('${failure}' -eq 'preflight' -and $Arguments[0] -like '*preflight.cjs') { throw 'EXPECTED_FAILURE' }
  if ($Arguments[0] -eq '-e' -and $Arguments[1] -like '*RIVERCHAT_VOICE_CA_FILE*') { return '' }
  if ($Arguments[0] -eq '-e') { return '{"images":["a","b"],"volumes":["v1","v2","v3"],"logRoot":"formal"}' }
  if ($Arguments[0] -eq '${failure}') { throw 'EXPECTED_FAILURE' }
}
function Assert-RuntimePorts { throw 'PORT_CHECK_AFTER_FAILURE' }
try { Test-RuntimePrerequisites; throw 'UNEXPECTED_SUCCESS' } catch { if ($_.Exception.Message -cne 'EXPECTED_FAILURE') { throw } }
`);
  });
}

test('Windows label paths normalize slash, case, dot segments and trailing separator', () => {
  run(String.raw`
if (-not (Test-ComposeLabelPaths 'd:/LIN_RD/LEAF/LibreChat/infrastructure/./runtime/' @('D:\LIN_RD\LEAF\LibreChat\infrastructure\runtime'))) { throw 'NORMALIZATION_FAILED' }
foreach ($path in @('', 'infrastructure/runtime', 'D:/other/runtime', 'D:/formal/compose.yaml,D:/extra.yaml')) {
  if (Test-ComposeLabelPaths $path @('D:\formal\compose.yaml')) { throw 'FOREIGN_PATH_ACCEPTED' }
}
`);
});

test('missing Compose labels are treated as unowned without strict-mode property failures', () => {
  run(`
$labels=@{}
if ((Get-ComposeLabel $labels 'com.docker.compose.project') -ne $null) { throw 'MISSING_LABEL_INVENTED' }
if ((Get-ComposeLabel $null 'com.docker.compose.service') -ne $null) { throw 'NULL_LABEL_INVENTED' }
`);
});

for (const scenario of ['foreign', 'wrong-path', 'wrong-service', 'duplicate', 'owned']) {
  test(`preserved database mounts: ${scenario}`, () => {
    run(`
$script:inspectCalls=0
function Invoke-BoundedCommand {
  param($Executable,$Arguments)
  if ($Arguments[0] -eq 'ps') { return "db1\ndb2" }
  if ($Arguments[0] -ne 'container' -or $Arguments[1] -ne 'inspect' -or $Arguments.Count -ne 4) { throw 'NOT_BATCHED' }
  $script:inspectCalls++
  $labels=@{'com.docker.compose.project'='riverchat'; 'com.docker.compose.service'='mongodb'; 'com.docker.compose.project.config_files'=$composeFile.Replace('\\','/').ToLowerInvariant(); 'com.docker.compose.project.working_dir'=$runtimeRoot.Replace('\\','/') + '/'}
  if ('${scenario}' -eq 'foreign') { $labels['com.docker.compose.project']='other' }
  if ('${scenario}' -eq 'wrong-path') { $labels['com.docker.compose.project.working_dir']='D:/foreign' }
  if ('${scenario}' -eq 'wrong-service') { $labels['com.docker.compose.service']='api' }
  $records=@(
    @{Id='db1'; State=@{Running=$true}; Config=@{Labels=$labels}; NetworkSettings=@{Ports=@{}}; Mounts=@(@{Type='volume'; Name='mongo'; Destination='/data/db'; RW=$true})},
    @{Id='db2'; State=@{Running=$true}; Config=@{Labels=$labels}; NetworkSettings=@{Ports=@{}}; Mounts=@()}
  )
  if ('${scenario}' -eq 'duplicate') { $records[1].Mounts=$records[0].Mounts }
  ConvertTo-Json -InputObject $records -Depth 8 -Compress
}
function Get-NetTCPConnection { return @() }
function Invoke-Compose { throw 'MUTATION' }
function Add-Content { throw 'LOG_WRITE' }
$CheckOnly=$true
function Test-RuntimePrerequisites { Assert-RuntimePorts @('mongo','config','postgres'); @{logRoot='unused'} }
if ('${scenario}' -eq 'owned') { Start-NativeRuntime } else {
  try { Start-NativeRuntime; throw 'UNEXPECTED_SUCCESS' } catch { if ($_.Exception.Message -cne 'RUNTIME_PRESERVED_VOLUME_IN_USE') { throw } }
}
if ($script:inspectCalls -ne 1) { throw 'INSPECT_COUNT_INCORRECT' }
`);
  });
}

test('incomplete batch inspection fails closed', () => {
  run(`
function Invoke-BoundedCommand {
  param($Executable,$Arguments)
  if ($Arguments[0] -eq 'ps') { return "one\ntwo" }
  return '[{"Id":"one","State":{"Running":true}}]'
}
function Get-NetTCPConnection { throw 'LISTENERS_AFTER_FAILURE' }
try { Assert-RuntimePorts @('mongo','config','postgres'); throw 'UNEXPECTED_SUCCESS' } catch { if ($_.Exception.Message -cne 'RUNTIME_CONTAINER_INVENTORY_INCOMPLETE') { throw } }
`);
});

test('actual root delegates all supported flags, explicit false, and helper errors', () => {
  const root = readFileSync(join(__dirname, '../start-leaf-chat.ps1'), 'utf8');
  assert.doesNotMatch(root, /\.codex-temp|resolver|Start-Process|docker|Register-ScheduledTask/);
  run(`
$rootSource=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(root).toString('base64')}'))
$rootBlock=[scriptblock]::Create($rootSource)
function Join-Path {
  param($Path,$ChildPath)
  if ($ChildPath -cne 'scripts/start-native-runtime.ps1') { throw 'WRONG_DELEGATE_PATH' }
  return 'Invoke-TestDelegate'
}
function Test-Path { param($LiteralPath,$PathType) if ($LiteralPath -cne 'Invoke-TestDelegate' -or $PathType -cne 'Leaf') { throw 'WRONG_PATH_CHECK' }; return $true }
function Invoke-TestDelegate {
  param([switch]$CheckOnly,[switch]$Stop,[switch]$InstallStartupTask,[switch]$FromStartupTask,[string[]]$StopServices)
  $script:received=$PSBoundParameters
  if ($script:failDelegate) { throw 'HELPER_FAILED' }
}
foreach ($flag in @('CheckOnly','Stop','InstallStartupTask','FromStartupTask')) {
  $flags=@{}; $flags[$flag]=$true
  & $rootBlock @flags
  if ($script:received.Count -ne 1 -or -not $script:received[$flag]) { throw 'FLAG_NOT_FORWARDED' }
}
& $rootBlock -CheckOnly:$false
if ($script:received.Count -ne 1 -or $script:received['CheckOnly']) { throw 'FALSE_FLAG_NOT_FORWARDED' }
& $rootBlock -Stop -StopServices api
if (-not $script:received['Stop'] -or @($script:received['StopServices']).Count -ne 1 -or $script:received['StopServices'][0] -cne 'api') { throw 'STOP_SERVICES_NOT_FORWARDED' }
& $rootBlock
if ($script:received.Count -ne 0) { throw 'DEFAULT_FLAGS_CHANGED' }
$script:failDelegate=$true
try { & $rootBlock -CheckOnly; throw 'UNEXPECTED_SUCCESS' } catch { if ($_.Exception.Message -cne 'HELPER_FAILED') { throw } }
function Test-Path { return $false }
try { & $rootBlock -CheckOnly; throw 'UNEXPECTED_SUCCESS' } catch { if ($_.Exception.Message -cne 'RUNTIME_STARTUP_IMPLEMENTATION_MISSING') { throw } }
`);
});

test('all incompatible mode pairs fail before prerequisite inspection', () => {
  run(`
function Test-RuntimePrerequisites { throw 'PREFLIGHT_CALLED' }
$names=@('CheckOnly','Stop','InstallStartupTask','FromStartupTask')
for ($i=0;$i -lt $names.Count;$i++) {
  for ($j=$i+1;$j -lt $names.Count;$j++) {
    foreach ($name in $names) { Set-Variable -Name $name -Value $false }
    Set-Variable -Name $names[$i] -Value $true
    Set-Variable -Name $names[$j] -Value $true
    try { Start-NativeRuntime; throw 'UNEXPECTED_SUCCESS' } catch { if ($_.Exception.Message -cne 'RUNTIME_MODE_CONFLICT') { throw } }
  }
}
`);
});

test('stop-service subset is accepted only with explicit Stop mode', () => {
  run(`
$Stop=$false;$StopServices=@('api')
function Wait-RuntimeDocker { throw 'WAIT_BEFORE_STOP_SELECTION_CHECK' }
try{Start-NativeRuntime;throw 'STOP_SUBSET_WITHOUT_STOP_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_SERVICES_REQUIRE_STOP'){throw}}
`);
});

test('cooperative stop delegates before startup preflight or Compose mutation', () => {
  run(`
$Stop=$true;$script:events=@()
function Test-RuntimePrerequisites { throw 'OLD_PREFLIGHT' }
function Invoke-Compose { throw 'COMPOSE_STOP_FORBIDDEN' }
function Enter-RuntimeUpdateLock { $script:events+='lock' }
function Exit-RuntimeUpdateLock { $script:events+='unlock' }
function Stop-CooperativeNativeRuntime { $script:stopCalls++;$script:events+='stop' }
function Add-Content { throw 'WRITE' }
function Invoke-WebRequest { throw 'HEALTH' }
Start-NativeRuntime
if($script:stopCalls -ne 1 -or ($script:events -join ',') -cne 'lock,stop,unlock'){throw 'STOP_NOT_SERIALIZED'}
`);
});

for (const failure of ['compose', 'ownership', 'pair', 'admin']) {
  test(`${failure} readiness failure cannot report runtime ready`, () => {
    const output = run(`
function Test-RuntimePrerequisites { @{logRoot=$repoRoot;volumes=@('mongo','config','postgres')} }
function Record-RuntimeHostCapacity { }
function Test-Path { return $true }
function Set-RuntimeInvocationContainerSnapshot { param($Plan,$PreservedVolumes) $Plan.InvocationContainerIds=@(('a'*64));$Plan.InvocationCreatedContainerIds=@(('a'*64)) }
function Assert-RuntimePorts { param($PreservedVolumes,[switch]$RequirePublishedPorts) if(-not $RequirePublishedPorts){throw 'POST_START_OWNERSHIP_CHECK_MISSING'};if('${failure}' -eq 'ownership'){throw 'PORT_OWNERSHIP_FAILED'} }
function Get-RuntimeProjectContainers { return $script:inventory }
function Assert-RuntimeProjectContainers { param($Records,$PreservedVolumes,[switch]$RequireFullServiceSet) return $Records }
function Invoke-Compose {
  param($Arguments,$TimeoutSeconds)
  if ($Arguments[0] -ceq 'ps' -and ($Arguments -join ',') -ceq 'ps,--quiet,api') { return 'api-container' }
  if (($Arguments -join ',') -cne 'up,--detach,--no-build,--pull,never,--wait,--wait-timeout,180' -or $TimeoutSeconds -ne 240) { throw 'UNSAFE_START' }
  if ('${failure}' -eq 'compose') { throw 'COMPOSE_FAILED' }
  $script:inventory=@();$services=@('api','web','admin-panel','mongodb','leaf-postgres');$index=0
  foreach($service in $services){$index++;$char=[string][char]([int][char]'a'+$index-1);$id=$char*64;$script:inventory+=,[pscustomobject]@{Id=$id;Created='2026-10-17T00:00:00Z';StartedAt='2026-10-17T00:01:00Z';Image=('sha256:'+$id);ImageRef=($service+':fixture');Running=$true;Status='running';Project='riverchat';Service=$service;ConfigFiles=$composeFile;WorkingDir=$runtimeRoot;Mounts=@()}}
}
function Invoke-BoundedCommand {
  param($Executable,$Arguments)
  if ($Executable -cne 'node.exe' -or $Arguments[0] -notlike '*pair.cjs') { throw 'WRONG_PAIR_CHECK' }
  if ('${failure}' -eq 'pair') { throw 'PAIR_FAILED' }
}
function Invoke-WebRequest {
  if ('${failure}' -ceq 'admin') { return @{StatusCode=503} }
  throw 'UNEXPECTED_ADMIN_HEALTH_PROBE'
}
function Add-Content { param($LiteralPath,$Value) if ($Value -notmatch 'RUNTIME_START_FAILED; phase=.*; cause=.*; diagnostic=.*; rollback=.*; rollback_phase=.*; rollback_cause=.*$') { throw 'FAILURE_DETAILS_MISSING' }; $script:logs++;$script:failureLog=$Value }
try { Start-NativeRuntime; throw 'UNEXPECTED_SUCCESS' } catch {
  if ($_.Exception.Message -cne 'RUNTIME_START_FAILED') { throw }
}
if ($script:logs -ne 1) { throw 'FAILURE_LOG_COUNT' }
if ($script:runtimePhase -cne '${{ compose: 'compose-readiness', ownership: 'post-start-ownership', pair: 'pair-readiness', admin: 'admin-health' }[failure]}') { throw 'WRONG_FAILURE_PHASE' }
if($script:failureLog -notmatch 'rollback=succeeded') { throw 'ROLLBACK_RESULT_NOT_LOGGED' }
`);
    assert.doesNotMatch(output, /RUNTIME_READY/);
  });
}

test('startup task installer uses a stable PowerShell 7 install and creates a limited interactive logon task', () => {
  run(`
$actions=@();$registered=$null
$env:ProgramFiles='C:\\Program Files'
$env:LOCALAPPDATA='C:\\LocalData'
function Test-Path { param($LiteralPath,$PathType) return $LiteralPath -ceq 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' }
function Get-Command { throw 'UNSTABLE_PWSH_LOOKUP_FORBIDDEN' }
function New-ScheduledTaskAction { param($Execute,$Argument,$WorkingDirectory) $script:actions+=,[pscustomobject]@{Execute=$Execute;Arguments=$Argument;WorkingDirectory=$WorkingDirectory};return $script:actions[-1] }
function New-ScheduledTaskTrigger { param([switch]$AtLogOn,$User) [pscustomobject]@{User=$User;AtLogOn=$AtLogOn} }
function New-ScheduledTaskSettingsSet { param($MultipleInstances,[switch]$StartWhenAvailable,$ExecutionTimeLimit) [pscustomobject]@{MultipleInstances=$MultipleInstances;StartWhenAvailable=$StartWhenAvailable;ExecutionTimeLimit=$ExecutionTimeLimit} }
function New-ScheduledTaskPrincipal { param($UserId,$LogonType,$RunLevel) [pscustomobject]@{UserId=$UserId;LogonType=$LogonType;RunLevel=$RunLevel} }
function Register-ScheduledTask { param($TaskName,$Action,$Trigger,$Settings,$Principal,[switch]$Force) $script:registered=[pscustomobject]@{TaskName=$TaskName;Actions=@($Action);Trigger=$Trigger;Settings=$Settings;Principal=$Principal};return $script:registered }
function Get-ScheduledTask { param($TaskName) return $script:registered }
Install-RuntimeStartupTask
if($script:registered.TaskName -cne 'LEAF Local Chat Startup' -or $script:registered.Principal.RunLevel -cne 'Limited' -or $script:registered.Principal.LogonType -cne 'Interactive'){throw 'TASK_PRIVILEGE_OR_IDENTITY_INVALID'}
if($script:registered.Settings.MultipleInstances -cne 'IgnoreNew' -or -not $script:registered.Settings.StartWhenAvailable -or $script:registered.Settings.ExecutionTimeLimit -ne [TimeSpan]::FromMinutes(45)){throw 'TASK_SETTINGS_INVALID'}
if($script:registered.Actions.Count -ne 1 -or $script:registered.Actions[0].Execute -cne 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' -or $script:registered.Actions[0].Arguments -notmatch '-FromStartupTask' -or $script:registered.Actions[0].WorkingDirectory -cne $repoRoot){throw 'TASK_ACTION_INVALID'}
`);
});

test('startup task refuses to bind to a transient PowerShell cache when stable PowerShell 7 is absent', () => {
  run(`
$env:ProgramFiles='C:\\NoPowerShell'
$env:LOCALAPPDATA='C:\\NoStablePowerShell'
function Test-Path { return $false }
function Register-ScheduledTask { throw 'TASK_REGISTERED_WITHOUT_STABLE_RUNTIME' }
try { Install-RuntimeStartupTask; throw 'UNEXPECTED_SUCCESS' } catch { if ($_.Exception.Message -cne 'RUNTIME_STABLE_POWERSHELL_7_REQUIRED') { throw } }
`);
});

test('startup task installer supports the stable per-user PowerShell MSIX app alias', () => {
  run(`
$actions=@();$registered=$null
$env:ProgramFiles='C:\\NoMachinePowerShell'
$env:LOCALAPPDATA='C:\\LocalData'
$expected='C:\\LocalData\\Microsoft\\WindowsApps\\pwsh.exe'
function Test-Path { param($LiteralPath,$PathType) return $LiteralPath -ceq $expected }
function Get-Command { throw 'UNSTABLE_PWSH_LOOKUP_FORBIDDEN' }
function New-ScheduledTaskAction { param($Execute,$Argument,$WorkingDirectory) $script:actions+=,[pscustomobject]@{Execute=$Execute;Arguments=$Argument;WorkingDirectory=$WorkingDirectory};return $script:actions[-1] }
function New-ScheduledTaskTrigger { param([switch]$AtLogOn,$User) [pscustomobject]@{User=$User;AtLogOn=$AtLogOn} }
function New-ScheduledTaskSettingsSet { param($MultipleInstances,[switch]$StartWhenAvailable,$ExecutionTimeLimit) [pscustomobject]@{MultipleInstances=$MultipleInstances;StartWhenAvailable=$StartWhenAvailable;ExecutionTimeLimit=$ExecutionTimeLimit} }
function New-ScheduledTaskPrincipal { param($UserId,$LogonType,$RunLevel) [pscustomobject]@{UserId=$UserId;LogonType=$LogonType;RunLevel=$RunLevel} }
function Register-ScheduledTask { param($TaskName,$Action,$Trigger,$Settings,$Principal,[switch]$Force) $script:registered=[pscustomobject]@{TaskName=$TaskName;Actions=@($Action);Trigger=$Trigger;Settings=$Settings;Principal=$Principal};return $script:registered }
function Get-ScheduledTask { param($TaskName) return $script:registered }
Install-RuntimeStartupTask
if($script:registered.Actions[0].Execute -cne $expected){throw 'MSIX_ALIAS_NOT_SELECTED'}
`);
});

test('new-install rollback SIGTERMs only exact snapshotted containers in reverse dependency order', () => {
  run(`
$script:started=[DateTime]::UtcNow
$script:created=$script:started.AddSeconds(1).ToString('o')
$script:stops=@();$script:completed=0
$script:state=@{}
$script:inventory=@()
foreach($item in @(@('web','a'),@('admin-panel','b'),@('api','c'),@('mongodb','d'),@('leaf-postgres','e'))){
  $id=($item[1]*64);$service=$item[0]
  $record=[pscustomobject]@{Id=$id;Created=$script:created;StartedAt=$script:created;Image='sha256:'+$item[1]*64;ImageRef=$service+':fixture';Running=$true;Status='running';ExitCode=$null;OOMKilled=$false;Error='';Project='riverchat';Service=$service;ConfigFiles=$composeFile;WorkingDir=$runtimeRoot;Mounts=@()}
  $script:inventory+=,$record
  $script:state[$id]=[pscustomobject]@{Id=$id;Created=$script:created;StartedAt=$script:created;Image=$record.Image;Running=$true;Status='running';ExitCode=$null;OOMKilled=$false;Error='';Project='riverchat';Service=$service;ConfigFiles=$composeFile;WorkingDir=$runtimeRoot}
}
$script:inventory+=,[pscustomobject]@{Id=('f'*64);Created=$script:created;StartedAt=$script:created;Image='sha256:'+'f'*64;ImageRef='foreign:fixture';Running=$true;Status='running';Project='foreign';Service='api';ConfigFiles='D:/foreign/compose.yaml';WorkingDir='D:/foreign';Mounts=@()}
$script:state[('f'*64)]=[pscustomobject]@{Id=('f'*64);Created=$script:created;StartedAt=$script:created;Image='sha256:'+'f'*64;Running=$true;Status='running';Project='foreign';Service='api';ConfigFiles='D:/foreign/compose.yaml';WorkingDir='D:/foreign'}
function Get-RuntimeProjectContainers { return $script:inventory }
function Assert-RuntimeProjectContainers { param($Records,$PreservedVolumes,[switch]$RequireFullServiceSet) if(@($Records | Where-Object Project -CNE 'riverchat').Count){throw 'FOREIGN_CONTAINER_INCLUDED'};return $Records }
function New-CooperativeStopSession { @{id='mock';root='mock';marker='mock';targets=@();commands=@();state='preflight'} }
function Save-CooperativeStopSession { }
function Complete-CooperativeStopSession { param($Session) $script:completed++ }
function Assert-CooperativeStopOwnership { param($Record) if($Record.Project -cne 'riverchat' -or $Record.Id -notin $script:state.Keys){throw 'STOP_OWNERSHIP_BYPASSED'} }
function Get-CooperativeStopRecords { param($Ids) return @($Ids | ForEach-Object { $script:state[$_] }) }
function Invoke-CooperativeDockerCommand {
  param($Arguments,$ObservationSeconds)
  if($Arguments.Count -ne 7 -or ($Arguments[0..5] -join ',') -cne 'container,stop,--signal,SIGTERM,--timeout,-1' -or $ObservationSeconds -ne 90){throw 'UNSAFE_ROLLBACK_COMMAND'}
  $target=$script:state[$Arguments[6]];if(-not $target){throw 'UNKNOWN_ROLLBACK_ID'}
  $script:stops+=,$target.Service;$target.Running=$false;$target.Status='exited';$target.ExitCode=0;$target.OOMKilled=$false;$target.Error=''
}
$plan=[pscustomobject]@{Mode='new-install';PriorIds=@();BaselineIds=@();ComposeBaselineIds=@();InvocationContainerIds=@($script:inventory | Where-Object Project -CEQ 'riverchat' | ForEach-Object Id);InvocationCreatedContainerIds=@($script:inventory | Where-Object Project -CEQ 'riverchat' | ForEach-Object Id);InvocationSnapshotVerified=$true;ComposeProject='riverchat';ComposeWorkingDir=[IO.Path]::GetFullPath($runtimeRoot);ComposeConfigFiles=@($composeFile)}
Stop-RuntimeCreatedContainers $plan @('mongo','config','postgres')
if(($script:stops -join ',') -cne 'web,admin-panel,api,mongodb,leaf-postgres' -or $script:completed -ne 1){throw 'ROLLBACK_ORDER_OR_COMPLETION_INVALID'}
if($script:state[('f'*64)].Running -ne $true){throw 'FOREIGN_CONTAINER_STOPPED'}
foreach($id in $script:state.Keys | Where-Object { $_ -cne ('f'*64) }){if($script:state[$id].Running -or $script:state[$id].Status -cne 'exited'){throw 'CREATED_CONTAINER_NOT_STOPPED'} }
`);
});

test('new-install rollback refuses a stopped receipt if a container restarts before final receipt verification', () => {
  run(`
$script:inventoryCalls=0;$script:completed=0;$script:stops=0
$id='a'*64
$record=[pscustomobject]@{Id=$id;Created='2026-10-15T00:00:00Z';StartedAt='2026-10-15T00:01:00Z';Image='sha256:'+'a'*64;ImageRef='api:fixture';Running=$true;Status='running';ExitCode=$null;OOMKilled=$false;Error='';Project='riverchat';Service='api';ConfigFiles=$composeFile;WorkingDir=$runtimeRoot;Mounts=@()}
$script:inventory=@($record);$script:state=@{$id=$record}
function Get-RuntimeProjectContainers {
  $script:inventoryCalls++
  if($script:inventoryCalls -eq 3){$record.Running=$true;$record.Status='running';$record.ExitCode=0}
  return $script:inventory
}
function Assert-RuntimeProjectContainers { param($Records,$PreservedVolumes,[switch]$RequireFullServiceSet) return $Records }
function New-CooperativeStopSession { @{id='mock';root='mock';marker='mock';targets=@();commands=@();state='preflight'} }
function Save-CooperativeStopSession { }
function Complete-CooperativeStopSession { $script:completed++ }
function Assert-CooperativeStopOwnership { param($Record) if($Record.Project -cne 'riverchat' -or $Record.Id -cne $id){throw 'STOP_OWNERSHIP_BYPASSED'} }
function Get-CooperativeStopRecords { param($Ids) return @($Ids | ForEach-Object { $script:state[$_] }) }
function Invoke-CooperativeDockerCommand {
  param($Arguments,$ObservationSeconds)
  if($Arguments[1] -cne 'stop' -or $ObservationSeconds -ne 90){throw 'UNSAFE_ROLLBACK_COMMAND'}
  $script:stops++
  $record.Running=$false;$record.Status='exited';$record.ExitCode=0;$record.OOMKilled=$false;$record.Error=''
}
$plan=[pscustomobject]@{Mode='new-install';PriorIds=@();ComposeBaselineIds=@();InvocationContainerIds=@($id);InvocationCreatedContainerIds=@($id);InvocationSnapshotVerified=$true;ComposeProject='riverchat';ComposeWorkingDir=[IO.Path]::GetFullPath($runtimeRoot);ComposeConfigFiles=@($composeFile)}
try{Stop-RuntimeCreatedContainers $plan @();throw 'RESTARTED_CONTAINER_RECEIPT_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_ROLLBACK_STOP_NOT_VERIFIED'){throw}}
if($script:inventoryCalls -ne 3 -or $script:stops -ne 1 -or $script:completed -ne 0){throw 'RESTARTED_CONTAINER_RECEIPT_STATE_INVALID'}
if(-not $record.Running -or $record.Status -cne 'running'){throw 'RESTART_INJECTION_DID_NOT_OCCUR'}
`);
});

for (const failure of [
  { name: 'nonzero exit code', exitCode: 1, oomKilled: false },
  { name: 'OOM kill', exitCode: 137, oomKilled: true },
  {
    name: 'Docker Error state',
    exitCode: 0,
    oomKilled: false,
    error: 'daemon reported a container error',
  },
]) {
  test(`new-install rollback writes no completion receipt after ${failure.name}`, () => {
    run(`
$script:completed=0;$script:stops=0
$id='a'*64
$record=[pscustomobject]@{Id=$id;Created='2026-10-15T00:00:00Z';StartedAt='2026-10-15T00:01:00Z';Image='sha256:'+'a'*64;ImageRef='api:fixture';Running=$true;Status='running';ExitCode=$null;OOMKilled=$false;Error='';Project='riverchat';Service='api';ConfigFiles=$composeFile;WorkingDir=$runtimeRoot;Mounts=@()}
$script:inventory=@($record);$script:state=@{$id=$record}
function Get-RuntimeProjectContainers { return $script:inventory }
function Assert-RuntimeProjectContainers { param($Records,$PreservedVolumes,[switch]$RequireFullServiceSet) return $Records }
function New-CooperativeStopSession { @{id='mock';root='mock';marker='mock';targets=@();commands=@();state='preflight'} }
function Save-CooperativeStopSession { }
function Complete-CooperativeStopSession { $script:completed++ }
function Assert-CooperativeStopOwnership { }
function Get-CooperativeStopRecords { param($Ids) return @($Ids | ForEach-Object { $script:state[$_] }) }
function Invoke-CooperativeDockerCommand {
  param($Arguments,$ObservationSeconds)
  if($Arguments[1] -cne 'stop' -or $ObservationSeconds -ne 90){throw 'UNSAFE_ROLLBACK_COMMAND'}
  $script:stops++
  $target=$script:state[$Arguments[6]];$target.Running=$false;$target.Status='exited';$target.ExitCode=${failure.exitCode};$target.OOMKilled=${failure.oomKilled ? '$true' : '$false'};$target.Error='${failure.error ?? ''}'
}
$plan=[pscustomobject]@{Mode='new-install';PriorIds=@();ComposeBaselineIds=@();InvocationContainerIds=@($id);InvocationCreatedContainerIds=@($id);InvocationSnapshotVerified=$true;ComposeProject='riverchat';ComposeWorkingDir=[IO.Path]::GetFullPath($runtimeRoot);ComposeConfigFiles=@($composeFile)}
try{Stop-RuntimeCreatedContainers $plan @();throw 'FAILED_STOP_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_ROLLBACK_STOP_NOT_VERIFIED'){throw}}
if($script:stops -ne 1 -or $script:completed -ne 0){throw 'FAILED_STOP_COMPLETION_RECEIPT_WRITTEN'}
${failure.error ? `if($record.Error -cne '${failure.error}'){throw 'DOCKER_STATE_ERROR_NOT_PRESERVED'}` : ''}
`);
  });
}

test('new-install rollback rejects a preexisting baseline before assigning invocation ownership', () => {
  run(`
$script:runtimeUpdateLock=[pscustomobject]@{test=$true};$script:stops=0;$script:completed=0
$baseline=[pscustomobject]@{Id=('a'*64);Project='riverchat';Service='api'}
$plan=[pscustomobject]@{Mode='new-install';PriorIds=@();BaselineIds=@();ComposeBaselineIds=$null;InvocationContainerIds=@();InvocationCreatedContainerIds=@()}
try{Set-RuntimeInvocationContainerBaseline $plan @($baseline);throw 'PREEXISTING_BASELINE_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_STARTUP_BASELINE_CHANGED'){throw}}
if($null -ne $plan.ComposeBaselineIds -or $plan.InvocationCreatedContainerIds.Count -ne 0){throw 'PREEXISTING_CONTAINER_MARKED_INVOCATION_OWNED'}
try{Stop-RuntimeCreatedContainers $plan @();throw 'UNPROVEN_ROLLBACK_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_ROLLBACK_INVOCATION_SNAPSHOT_MISSING'){throw}}
if($script:stops -ne 0 -or $script:completed -ne 0){throw 'UNPROVEN_CONTAINER_STOPPED_OR_COMPLETED'}
`);
});

test('existing-runtime invocation ownership contains only IDs absent from the locked baseline', () => {
  run(`
$script:runtimeUpdateLock=[pscustomobject]@{test=$true};$script:inventory=@()
$services=@('web','admin-panel','api','mongodb','leaf-postgres');$baselineIds=@()
for($i=0;$i -lt $services.Count;$i++){
  $id=([string]([char]([int][char]'a'+$i)))*64;$baselineIds+=,$id
  $script:inventory+=,[pscustomobject]@{Id=$id;Project='riverchat';Service=$services[$i];Created='2026-10-15T00:00:00Z';StartedAt='2026-10-15T00:00:00Z';Image='sha256:'+([string]([char]([int][char]'a'+$i)))*64;ImageRef=($services[$i]+':fixture');ConfigFiles=$composeFile;WorkingDir=$runtimeRoot;Mounts=@()}
}
$plan=[pscustomobject]@{Mode='existing-runtime';PriorIds=$baselineIds;ComposeBaselineIds=$null;InvocationContainerIds=@();InvocationCreatedContainerIds=@()}
Set-RuntimeInvocationContainerBaseline $plan $script:inventory
$script:inventory=@($script:inventory[0])
for($i=1;$i -lt $services.Count;$i++){
  $id=([string]([char]([int][char]'5'+$i)))*64
  $script:inventory+=,[pscustomobject]@{Id=$id;Project='riverchat';Service=$services[$i];Created='2026-10-15T00:00:00Z';StartedAt='2026-10-15T00:00:00Z';Image='sha256:'+([string]([char]([int][char]'a'+$i)))*64;ImageRef=($services[$i]+':fixture');ConfigFiles=$composeFile;WorkingDir=$runtimeRoot;Mounts=@()}
}
function Get-RuntimeProjectContainers { return $script:inventory }
function Assert-RuntimeProjectContainers { param($Records,$PreservedVolumes,[switch]$RequireFullServiceSet) return $Records }
Set-RuntimeInvocationContainerSnapshot $plan @()
if($plan.InvocationCreatedContainerIds.Count -ne 4 -or $plan.InvocationCreatedContainerIds -contains $baselineIds[0]){throw 'PREEXISTING_BASELINE_INCLUDED_IN_ROLLBACK_DELTA'}
$expectedIds=@($baselineIds[0])+@($plan.InvocationCreatedContainerIds)
if((@($plan.InvocationContainerIds | Sort-Object) -join [char]10) -cne (@($expectedIds | Sort-Object) -join [char]10)){throw 'FULL_INVOCATION_SNAPSHOT_INCORRECT'}
`);
});

test('startup captures and locks the baseline immediately before Compose up', () => {
  const output = run(`
$script:events=@();$script:baselineCalls=0;$script:inventory=@();$script:plan=$null
function Enter-RuntimeUpdateLock { $script:runtimeUpdateLock=[pscustomobject]@{held=$true};$script:events+='lock' }
function Exit-RuntimeUpdateLock { $script:runtimeUpdateLock=$null;$script:events+='unlock' }
function Test-RuntimePrerequisites { @{logRoot=$repoRoot;volumes=@('mongo','config','postgres')} }
function New-RuntimeRollbackPlan { param($Release) $script:plan=[pscustomobject]@{Mode='new-install';PriorIds=@();BaselineIds=@();ComposeBaselineIds=$null;InvocationContainerIds=@();InvocationCreatedContainerIds=@()};return $script:plan }
function Assert-RuntimeStartupBaseline { param($Plan,$PreservedVolumes) $script:baselineCalls++;if($script:baselineCalls -eq 2){$script:events+='baseline';return @()} }
function Get-RuntimeProjectContainers { return $script:inventory }
function Assert-RuntimeProjectContainers { param($Records,$PreservedVolumes,[switch]$RequireFullServiceSet) return $Records }
function Invoke-Compose {
  param($Arguments,$TimeoutSeconds)
  if($Arguments[0] -ceq 'ps'){return ''}
  if(($Arguments -join ',') -cne 'up,--detach,--no-build,--pull,never,--wait,--wait-timeout,180' -or $TimeoutSeconds -ne 240){throw 'UNSAFE_COMPOSE_START'}
  if($null -eq $script:runtimeUpdateLock -or -not $script:runtimeUpdateLock.held){throw 'COMPOSE_WITHOUT_RUNTIME_LOCK'}
  if($null -eq $script:plan.ComposeBaselineIds -or $script:plan.ComposeBaselineIds.Count -ne 0){throw 'COMPOSE_WITHOUT_FRESH_BASELINE'}
  if(($script:events -join ',') -cne 'lock,baseline'){throw 'BASELINE_NOT_CAPTURED_IMMEDIATELY_BEFORE_COMPOSE'}
  $script:events+='compose-up'
  $services=@('web','admin-panel','api','mongodb','leaf-postgres')
  for($i=0;$i -lt $services.Count;$i++){
    $id=([string]([char]([int][char]'a'+$i)))*64
    $script:inventory+=,[pscustomobject]@{Id=$id;Project='riverchat';Service=$services[$i];Created='2026-10-15T00:00:00Z';StartedAt='2026-10-15T00:01:00Z';Image='sha256:'+$id;ImageRef=($services[$i]+':fixture');Running=$true;Status='running';ConfigFiles=$composeFile;WorkingDir=$runtimeRoot;Mounts=@()}
  }
  return ''
}
function Invoke-RuntimePostStartChecks { }
function Record-RuntimeHostCapacity { }
function Test-Path { return $true }
function Add-Content { }
Start-NativeRuntime
if(($script:events -join ',') -cne 'lock,baseline,compose-up,unlock'){throw 'LOCKED_BASELINE_MUTATION_ORDER_INVALID'}
if($script:plan.InvocationCreatedContainerIds.Count -ne 5 -or $script:plan.InvocationContainerIds.Count -ne 5){throw 'COMPOSE_CREATED_ID_DELTA_MISSING'}
`);
  assert.match(output, /RUNTIME_READY/);
});

test('failed Compose up snapshots partial creation before invoking rollback', () => {
  run(`
$script:events=@();$script:inventory=@();$script:baselineCalls=0;$script:plan=$null
function Enter-RuntimeUpdateLock { $script:runtimeUpdateLock=[pscustomobject]@{held=$true};$script:events+='lock' }
function Exit-RuntimeUpdateLock { $script:runtimeUpdateLock=$null;$script:events+='unlock' }
function Test-RuntimePrerequisites { @{logRoot=$repoRoot;volumes=@('mongo','config','postgres')} }
function New-RuntimeRollbackPlan { param($Release) $script:plan=[pscustomobject]@{Mode='new-install';PriorIds=@();BaselineIds=@();ComposeBaselineIds=$null;InvocationContainerIds=@();InvocationCreatedContainerIds=@()};return $script:plan }
function Assert-RuntimeStartupBaseline { param($Plan,$PreservedVolumes) $script:baselineCalls++;$script:events+='baseline';return @() }
function Get-RuntimeProjectContainers { $script:events+='inventory';return $script:inventory }
function Record-RuntimeHostCapacity { }
function Invoke-RuntimeStorage { }
function Test-Path { return $true }
function Invoke-Compose {
  param($Arguments,$TimeoutSeconds)
  if($Arguments[0] -ceq 'ps'){$script:events+='compose-ps';return ''}
  if($Arguments[0] -ceq 'up'){
    $script:events+='compose-up'
    foreach($service in @('api','web')){
      $char=if($service -ceq 'api'){'a'}else{'b'}
      $script:inventory+=,[pscustomobject]@{Id=($char*64);Created='2026-10-17T00:00:00Z';StartedAt='2026-10-17T00:01:00Z';Image=('sha256:'+($char*64));ImageRef=($service+':fixture');Running=$true;Status='running';Project='riverchat';Service=$service;ConfigFiles=$composeFile;WorkingDir=$runtimeRoot;Mounts=@()}
    }
    throw 'RUNTIME_COMMAND_TIMEOUT'
  }
  throw 'UNEXPECTED_COMPOSE_COMMAND'
}
function Invoke-RuntimeRollback {
  param($Plan,$Release)
  if($Plan.InvocationSnapshotVerified -ne $true -or $Plan.InvocationContainerIds.Count -ne 2 -or $Plan.InvocationCreatedContainerIds.Count -ne 2){throw 'ROLLBACK_WITHOUT_PARTIAL_INVENTORY_PROOF'}
  $script:events+='rollback'
}
function Add-Content { }
try{Start-NativeRuntime;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_START_FAILED'){throw}}
if(($script:events -join ',') -cne 'lock,baseline,compose-ps,baseline,compose-up,inventory,rollback,unlock'){throw ('ROLLBACK_ORDER_INVALID:'+$script:events -join ',')}
`);
});

test('failed Compose up snapshots a partial recreation as a new invocation container', () => {
  run(`
$script:runtimeUpdateLock=[pscustomobject]@{held=$true};$script:inventory=@();$baseline=@();$baselineIds=@()
$services=@('api','web','admin-panel','mongodb','leaf-postgres')
for($i=0;$i -lt $services.Count;$i++){
  $char=[string][char]([int][char]'a'+$i);$id=$char*64;$baselineIds+=,$id
  $baseline+=,[pscustomobject]@{Id=$id;Created='2026-10-16T00:00:00Z';Image=('sha256:'+$id);ImageRef=($services[$i]+':prior');Project='riverchat';Service=$services[$i];ConfigFiles=$composeFile;WorkingDir=$runtimeRoot;Mounts=@()}
}
$plan=[pscustomobject]@{Mode='existing-runtime';PriorIds=$baselineIds;ComposeBaselineIds=$null;InvocationContainerIds=@();InvocationCreatedContainerIds=@()}
Set-RuntimeInvocationContainerBaseline $plan $baseline
$script:inventory=@($baseline | Where-Object { $_.Service -cne 'api' })
$replacementId='f'*64
$script:inventory+=,[pscustomobject]@{Id=$replacementId;Created='2026-10-17T00:00:00Z';Image=('sha256:'+$replacementId);ImageRef='api:updated';Project='riverchat';Service='api';ConfigFiles=$composeFile;WorkingDir=$runtimeRoot;Mounts=@()}
function Get-RuntimeProjectContainers { return $script:inventory }
function Assert-RuntimeProjectContainers { param($Records,$PreservedVolumes,[switch]$RequireFullServiceSet) return $Records }
Set-RuntimeFailedComposeSnapshot $plan @()
if($plan.InvocationSnapshotVerified -ne $true -or $plan.InvocationContainerIds.Count -ne 5 -or $plan.InvocationCreatedContainerIds.Count -ne 1 -or $plan.InvocationCreatedContainerIds[0] -cne $replacementId){throw 'PARTIAL_RECREATION_INVENTORY_NOT_PROVEN'}
if($plan.InvocationContainerIds -contains $baselineIds[0] -or $plan.InvocationContainerIds -notcontains $replacementId){throw 'REPLACED_BASELINE_IDENTITY_NOT_CAPTURED'}
`);
});

test('startup rollback never invokes Compose down or volume removal', () => {
  const source = readFileSync(helper, 'utf8');
  assert.doesNotMatch(source, /Invoke-Compose\s+@\([^)]*'down'/i);
  assert.doesNotMatch(
    source,
    /Invoke-BoundedCommand\s+'docker\.exe'\s+@\('volume',\s*'(?:rm|prune)'/i,
  );
});

test('failed Compose up with zero containers permits only a verified no-op rollback', () => {
  run(`
$script:inventory=@();$script:plan=$null
function Enter-RuntimeUpdateLock { $script:runtimeUpdateLock=[pscustomobject]@{held=$true} }
function Exit-RuntimeUpdateLock { $script:runtimeUpdateLock=$null }
function Test-RuntimePrerequisites { @{logRoot=$repoRoot;volumes=@('mongo','config','postgres')} }
function New-RuntimeRollbackPlan { param($Release) $script:plan=[pscustomobject]@{Mode='new-install';PriorIds=@();BaselineIds=@();ComposeBaselineIds=$null;InvocationContainerIds=@();InvocationCreatedContainerIds=@()};return $script:plan }
function Assert-RuntimeStartupBaseline { param($Plan,$PreservedVolumes) return @() }
function Get-RuntimeProjectContainers { return $script:inventory }
function Record-RuntimeHostCapacity { }
function Invoke-RuntimeStorage { }
function Test-Path { return $true }
function Invoke-Compose { param($Arguments,$TimeoutSeconds) if($Arguments[0] -ceq 'ps'){return ''};if($Arguments[0] -ceq 'up'){throw 'RUNTIME_COMMAND_FAILED'};throw 'UNEXPECTED_COMPOSE_COMMAND' }
function Invoke-RuntimeRollback { param($Plan,$Release) if($Plan.InvocationSnapshotVerified -ne $true -or $Plan.InvocationContainerIds.Count -ne 0 -or $Plan.InvocationCreatedContainerIds.Count -ne 0){throw 'UNVERIFIED_EMPTY_SNAPSHOT_ACCEPTED'} }
function Add-Content { }
try{Start-NativeRuntime;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_START_FAILED'){throw}}
`);
});

test('failed Compose inventory ownership mismatch blocks rollback', () => {
  run(`
$script:inventory=@();$script:rollbackCalls=0;$script:plan=$null
function Enter-RuntimeUpdateLock { $script:runtimeUpdateLock=[pscustomobject]@{held=$true} }
function Exit-RuntimeUpdateLock { $script:runtimeUpdateLock=$null }
function Test-RuntimePrerequisites { @{logRoot=$repoRoot;volumes=@('mongo','config','postgres')} }
function New-RuntimeRollbackPlan { param($Release) $script:plan=[pscustomobject]@{Mode='new-install';PriorIds=@();BaselineIds=@();ComposeBaselineIds=$null;InvocationContainerIds=@();InvocationCreatedContainerIds=@()};return $script:plan }
function Assert-RuntimeStartupBaseline { param($Plan,$PreservedVolumes) return @() }
function Get-RuntimeProjectContainers { return $script:inventory }
function Record-RuntimeHostCapacity { }
function Invoke-RuntimeStorage { }
function Test-Path { return $true }
function Invoke-Compose {
  param($Arguments,$TimeoutSeconds)
  if($Arguments[0] -ceq 'ps'){return ''}
  if($Arguments[0] -ceq 'up'){$script:inventory=@();$script:inventory+=,[pscustomobject]@{Id=('a'*64);Created='2026-10-17T00:00:00Z';StartedAt='2026-10-17T00:01:00Z';Image=('sha256:'+('a'*64));ImageRef='api:fixture';Running=$true;Status='running';Project='riverchat';Service='api';ConfigFiles=(Join-Path $runtimeRoot 'foreign-compose.yaml');WorkingDir=$runtimeRoot;Mounts=@()};throw 'RUNTIME_COMMAND_FAILED'}
  throw 'UNEXPECTED_COMPOSE_COMMAND'
}
function Invoke-RuntimeRollback { $script:rollbackCalls++ }
function Add-Content { }
try{Start-NativeRuntime;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_START_FAILED_ROLLBACK_FAILED'){throw}}
if($script:rollbackCalls -ne 0 -or $script:plan.InvocationSnapshotVerified -eq $true){throw 'AMBIGUOUS_INVENTORY_REACHED_ROLLBACK'}
`);
});

test('new-install rollback refuses a same-project container created after the exact ID snapshot', () => {
  run(`
$script:created='2026-10-15T00:00:00Z';$script:stops=@();$script:completed=0;$script:state=@{};$script:inventory=@()
foreach($item in @(@('web','a'),@('admin-panel','b'),@('api','c'),@('mongodb','d'),@('leaf-postgres','e'))){
  $id=($item[1]*64);$service=$item[0]
  $record=[pscustomobject]@{Id=$id;Created=$script:created;StartedAt=$script:created;Image='sha256:'+$item[1]*64;ImageRef=$service+':fixture';Running=$true;Status='running';Project='riverchat';Service=$service;ConfigFiles=$composeFile;WorkingDir=$runtimeRoot;Mounts=@()}
  $script:inventory+=,$record
  $script:state[$id]=[pscustomobject]@{Id=$id;Created=$script:created;StartedAt=$script:created;Image=$record.Image;Running=$true;Status='running';Project='riverchat';Service=$service;ConfigFiles=$composeFile;WorkingDir=$runtimeRoot}
}
function Get-RuntimeProjectContainers { return $script:inventory }
function Assert-RuntimeProjectContainers { param($Records,$PreservedVolumes,[switch]$RequireFullServiceSet) return $Records }
function New-CooperativeStopSession { @{id='mock';root='mock';marker='mock';targets=@();commands=@();state='preflight'} }
function Save-CooperativeStopSession { }
function Complete-CooperativeStopSession { param($Session) $script:completed++ }
function Assert-CooperativeStopOwnership { }
function Get-CooperativeStopRecords { param($Ids) return @($Ids | ForEach-Object { $script:state[$_] }) }
function Invoke-CooperativeDockerCommand { param($Arguments,$ObservationSeconds) if($Arguments[1] -ceq 'stop'){$script:stops+=$Arguments[6]};throw 'STOP_MUST_NOT_BE_REACHED' }
$snapshot=@($script:inventory | Where-Object Project -CEQ 'riverchat' | ForEach-Object Id)
$plan=[pscustomobject]@{Mode='new-install';PriorIds=@();BaselineIds=@();ComposeBaselineIds=@();InvocationContainerIds=$snapshot;InvocationCreatedContainerIds=$snapshot;InvocationSnapshotVerified=$true;ComposeProject='riverchat';ComposeWorkingDir=[IO.Path]::GetFullPath($runtimeRoot);ComposeConfigFiles=@($composeFile)}
$externalId='9'*64
$external=[pscustomobject]@{Id=$externalId;Created=$script:created;StartedAt=$script:created;Image='sha256:'+'9'*64;ImageRef='fixture:external';Running=$true;Status='running';Project='riverchat';Service='api';ConfigFiles=$composeFile;WorkingDir=$runtimeRoot;Mounts=@()}
$script:inventory+=,$external;$script:state[$externalId]=$external
try{Stop-RuntimeCreatedContainers $plan @('mongo','config','postgres');throw 'PARALLEL_CONTAINER_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_ROLLBACK_CONTAINER_OWNERSHIP_CHANGED'){throw}}
if($script:stops.Count -ne 0 -or $script:completed -ne 0){throw 'PARALLEL_CONTAINER_WAS_STOPPED_OR_ROLLBACK_COMPLETED'}
if(@($script:inventory | Where-Object { -not $_.Running }).Count){throw 'EXTERNAL_CONTAINER_STATE_CHANGED'}
`);
});

test('existing-runtime rollback refuses a same-project ID created after the invocation snapshot', () => {
  run(`
$rollbackFunction=$ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Assert-RuntimeRollbackOwnership'},$false)
. ([scriptblock]::Create($rollbackFunction.Extent.Text))
$script:inventory=@();$script:portChecks=0
foreach($item in @(@('web','a'),@('admin-panel','b'),@('api','c'),@('mongodb','d'),@('leaf-postgres','e'))){
  $id=($item[1]*64);$service=$item[0]
  $script:inventory+=,[pscustomobject]@{Id=$id;Created='2026-10-15T00:00:00Z';StartedAt='2026-10-15T01:00:00Z';Image='sha256:'+$item[1]*64;ImageRef=$service+':fixture';Running=$true;Status='running';Project='riverchat';Service=$service;ConfigFiles=$composeFile;WorkingDir=$runtimeRoot;Mounts=@()}
}
function Get-RuntimeProjectContainers { return $script:inventory }
function Assert-RuntimeProjectContainers { param($Records,$PreservedVolumes,[switch]$RequireFullServiceSet) return $Records }
function Assert-RuntimePorts { $script:portChecks++ }
$prior=@($script:inventory | ForEach-Object { [pscustomobject]@{Id=$_.Id;Service=$_.Service;Image=$_.Image;ImageRef=$_.ImageRef;Created=$_.Created;StartedAt=$_.StartedAt;Running=$_.Running;Status=$_.Status;Mounts=@()} })
$snapshot=@($script:inventory | ForEach-Object Id)
$external=[pscustomobject]@{Id=('9'*64);Created='2026-10-15T02:00:00Z';StartedAt='2026-10-15T02:01:00Z';Image='sha256:'+('9'*64);ImageRef='api:external';Running=$true;Status='running';Project='riverchat';Service='api';ConfigFiles=$composeFile;WorkingDir=$runtimeRoot;Mounts=@()}
$script:inventory+=,$external
$plan=[pscustomobject]@{Mode='existing-runtime';InvocationContainerIds=$snapshot;PriorIds=@($prior | ForEach-Object Id);PriorContainers=$prior;PreservedVolumes=@();InvocationSnapshotVerified=$true;ComposeProject='riverchat';ComposeWorkingDir=[IO.Path]::GetFullPath($runtimeRoot);ComposeConfigFiles=@($composeFile)}
try{Assert-RuntimeRollbackOwnership $plan @();throw 'PARALLEL_CONTAINER_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_ROLLBACK_CONTAINER_OWNERSHIP_CHANGED'){throw}}
if($script:portChecks -ne 0){throw 'ROLLBACK_ADVANCED_AFTER_SNAPSHOT_MISMATCH'}
`);
});

test('existing-runtime rollback rechecks exact IDs immediately before Compose mutation', () => {
  run(`
$rollbackFunction=$ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Invoke-RuntimeRollback'},$false)
. ([scriptblock]::Create($rollbackFunction.Extent.Text))
$script:inventory=@();$script:upCalls=0;$script:prior=@()
foreach($item in @(@('web','a'),@('admin-panel','b'),@('api','c'),@('mongodb','d'),@('leaf-postgres','e'))){
  $id=($item[1]*64);$service=$item[0]
  $record=[pscustomobject]@{Id=$id;Created='2026-10-15T00:00:00Z';StartedAt='2026-10-15T01:00:00Z';Image='sha256:'+$item[1]*64;ImageRef=$service+':fixture';Running=$true;Status='running';Project='riverchat';Service=$service;ConfigFiles=$composeFile;WorkingDir=$runtimeRoot;Mounts=@()}
  $script:inventory+=,$record;$script:prior+=,$record
}
$snapshot=@($script:prior | ForEach-Object Id)
$script:inventory+=,[pscustomobject]@{Id=('9'*64);Created='2026-10-15T02:00:00Z';StartedAt='2026-10-15T02:01:00Z';Image='sha256:'+('9'*64);ImageRef='api:external';Running=$true;Status='running';Project='riverchat';Service='api';ConfigFiles=$composeFile;WorkingDir=$runtimeRoot;Mounts=@()}
$plan=[pscustomobject]@{Mode='existing-runtime';InvocationContainerIds=$snapshot;PriorIds=$snapshot;PriorContainers=$script:prior;PreservedVolumes=@();InvocationSnapshotVerified=$true;ComposeProject='riverchat';ComposeWorkingDir=[IO.Path]::GetFullPath($runtimeRoot);ComposeConfigFiles=@($composeFile);PriorComposeConfigFiles=@($composeFile)}
function Get-RuntimeProjectContainers { return $script:inventory }
function Assert-RuntimeRollbackOwnership { param($Plan,$PreservedVolumes) return $script:prior }
function Assert-RuntimePriorImages { }
function Restore-RuntimePriorReleaseFile { }
function Assert-RuntimePriorComposeImages { }
function Invoke-Compose { param($Arguments) if($Arguments[0] -ceq 'ps'){return 'api-id'};if($Arguments[0] -ceq 'up'){$script:upCalls++;return ''};throw 'UNEXPECTED_COMPOSE_COMMAND' }
try{Invoke-RuntimeRollback $plan ([pscustomobject]@{volumes=@()});throw 'PARALLEL_CONTAINER_REACHED_COMPOSE'}catch{if($_.Exception.Message -cne 'RUNTIME_ROLLBACK_CONTAINER_OWNERSHIP_CHANGED'){throw}}
if($script:upCalls -ne 0){throw 'COMPOSE_ROLLBACK_MUTATED_AFTER_SNAPSHOT_MISMATCH'}
`);
});

test('post-start failure restores the hash-backed prior runtime only after ownership and image checks', () => {
  const restoreRollback = `
$rollbackFunction=$ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Invoke-RuntimeRollback'},$false)
. ([scriptblock]::Create($rollbackFunction.Extent.Text))
`;
  const output = run(
    restoreRollback +
      `
$script:events=@();$script:psCount=0;$script:portChecks=0
$CheckOnly=$false;$Stop=$false;$InstallStartupTask=$false;$FromStartupTask=$false
$prior=@();$index=0
foreach($service in @('api','web','admin-panel','mongodb','leaf-postgres')){$index++;$char=[char](96+$index);$prior+=,[pscustomobject]@{Id=([string]::new($char,64));Service=$service;Image=('sha256:'+([string]::new($char,64)));ImageRef=$service+':prior';Project='riverchat'}}
$plan=[pscustomobject]@{Mode='existing-runtime';PriorIds=@($prior | ForEach-Object Id);BaselineIds=@($prior | ForEach-Object Id);ComposeBaselineIds=$null;InvocationContainerIds=@();InvocationCreatedContainerIds=@();PriorContainers=$prior;PriorComposeConfigFiles=@($composeFile);PreservedVolumes=@('mongo','config','postgres');PriorBackup='release.prior.env.bak';PriorHash=('a'*64);TargetBackup='release.target.env.bak';TargetHash=('b'*64)}
function Enter-RuntimeUpdateLock { $script:runtimeUpdateLock=[pscustomobject]@{test=$true};$script:events+='lock' }
function Exit-RuntimeUpdateLock { $script:runtimeUpdateLock=$null;$script:events+='unlock' }
function Test-RuntimePrerequisites { @{logRoot=$repoRoot;volumes=@('mongo','config','postgres')} }
function New-RuntimeRollbackPlan { param($Release) $script:events+='rollback-plan';return $plan }
function Get-RuntimeProjectContainers { return $prior }
function Set-RuntimeInvocationContainerSnapshot { param($Plan,$PreservedVolumes) $Plan.InvocationContainerIds=@($prior | ForEach-Object Id) }
function Assert-RuntimeStartupBaseline { param($Plan,$PreservedVolumes) if(($PreservedVolumes -join ',') -cne 'mongo,config,postgres'){throw 'BASELINE_VOLUME_CHECK_MISSING'};$script:events+='baseline';return $prior }
function Record-RuntimeHostCapacity { }
function Test-Path { return $true }
function Invoke-RuntimeStorage { }
function Invoke-Compose {
  param($Arguments,$TimeoutSeconds)
  if($Arguments[0] -ceq 'ps'){$script:psCount++;return $(if($script:psCount -in @(1,4)){'prior-api'}else{'new-api'})}
  if($Arguments[0] -ceq 'up' -and $Arguments -notcontains '--force-recreate'){
    if($script:events -notcontains 'start-new'){$plan.InvocationContainerIds=@($prior | ForEach-Object Id);$script:events+='start-new';return ''}
    if($script:events -notcontains 'start-prior'){$script:events+='start-prior';return ''}
  }
  if($Arguments[0] -ceq 'up' -and $Arguments -contains '--force-recreate'){$script:events+='web-recreate';return ''}
  throw 'UNEXPECTED_COMPOSE_ROLLBACK_COMMAND'
}
function Assert-RuntimePorts { param($PreservedVolumes,[switch]$RequirePublishedPorts) $script:portChecks++;$script:events+=('ports-check-'+$script:portChecks);if(($PreservedVolumes -join ',') -cne 'mongo,config,postgres' -or -not $RequirePublishedPorts){throw 'ROLLBACK_OWNERSHIP_GATE_MISSING'};if($script:portChecks -eq 1){throw 'SIMULATED_POST_START_FAILURE'} }
function Assert-RuntimeRollbackOwnership { param($Plan,$PreservedVolumes) $script:events+='ownership-proof';if($Plan.PriorBackup -cne 'release.prior.env.bak'){throw 'WRONG_PRIOR_PLAN'} }
function Assert-RuntimePriorImages { param($Plan) $script:events+='image-proof' }
function Restore-RuntimePriorReleaseFile { param($Plan) if($Plan.PriorHash -cne ('a'*64) -or $Plan.TargetHash -cne ('b'*64)){throw 'HASH_PLAN_MISMATCH'};$script:events+='restore-hash-verified-release' }
function Assert-RuntimePriorComposeImages { param($Plan) $script:events+='prior-compose-image-proof' }
function Invoke-BoundedCommand { param($Executable,$Arguments) if($Executable -cne 'node.exe' -or $Arguments[0] -notlike '*pair.cjs'){throw 'WRONG_ROLLBACK_READINESS_CHECK'};$script:events+='pair-check' }
function Invoke-WebRequest { param($Uri,$TimeoutSec,$MaximumRedirection) if($Uri -cne 'http://127.0.0.1:3050/health' -or $TimeoutSec -ne 10 -or $MaximumRedirection -ne 0){throw 'WRONG_ROLLBACK_ADMIN_HEALTH_CHECK'};$script:events+='admin-health';return @{StatusCode=200} }
function Add-Content { }
function Assert-VoiceProxyReachable { }
function Start-VoiceProxy { }
function Test-ComposeLabelPaths { return $true }
try{Start-NativeRuntime;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_START_FAILED'){throw}}
$expected='lock,rollback-plan,baseline,baseline,start-new,web-recreate,ports-check-1,ownership-proof,image-proof,restore-hash-verified-release,prior-compose-image-proof,start-prior,web-recreate,ports-check-2,pair-check,admin-health,unlock'
if(($script:events -join ',') -cne $expected){throw ('ROLLBACK_SEQUENCE_INVALID:'+$script:events -join ',')}
if($script:portChecks -ne 2){throw 'SIMULATED_FAILURE_OR_ROLLBACK_GATE_MISSING'}
`,
  );
  assert.doesNotMatch(output, /RUNTIME_READY/);
});

test('existing-runtime rollback refuses changed ownership before restoring release.env', () => {
  run(`
$rollbackFunction=$ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Invoke-RuntimeRollback'},$false)
. ([scriptblock]::Create($rollbackFunction.Extent.Text))
$script:events=@()
function Assert-RuntimeRollbackOwnership { $script:events+='ownership-proof';throw 'RUNTIME_ROLLBACK_CONTAINER_OWNERSHIP_CHANGED' }
function Assert-RuntimePriorImages { throw 'IMAGE_PROOF_AFTER_OWNERSHIP_FAILURE' }
function Restore-RuntimePriorReleaseFile { throw 'RELEASE_RESTORE_AFTER_OWNERSHIP_FAILURE' }
function Invoke-Compose { throw 'COMPOSE_AFTER_OWNERSHIP_FAILURE' }
$plan=[pscustomobject]@{Mode='existing-runtime';PriorContainers=@();PriorIds=@();PreservedVolumes=@('mongo','config','postgres')}
try{Invoke-RuntimeRollback $plan ([pscustomobject]@{volumes=$plan.PreservedVolumes});throw 'OWNERSHIP_CHANGE_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_ROLLBACK_CONTAINER_OWNERSHIP_CHANGED'){throw}}
if(($script:events -join ',') -cne 'ownership-proof'){throw 'ROLLBACK_MUTATED_AFTER_OWNERSHIP_CHANGE'}
`);
});

test('missing or corrupt prior hash backup refuses rollback candidate selection; startup fails before mutation', () => {
  run(`
$script:backupMode='missing';$script:profileCalls=0;$script:dockerCalls=0
function Get-ChildItem { if($script:backupMode -ceq 'missing'){return @()};return @([pscustomobject]@{Name=('release.'+('a'*64)+'.env.bak');FullName='private/release.'+('a'*64)+'.env.bak'}) }
function Assert-RuntimeReleaseProtection { param($Path,[switch]$Directory,[switch]$ReadOnly) if(-not $ReadOnly){throw 'BACKUP_NOT_PROTECTED'} }
function Get-RuntimeFileHash { param($Path) if($script:backupMode -ceq 'corrupt'){return 'b'*64};return 'a'*64 }
function Get-RuntimeReleaseProfile { $script:profileCalls++;throw 'CORRUPT_BACKUP_PROFILE_READ' }
function Invoke-BoundedCommand { $script:dockerCalls++;throw 'DOCKER_AFTER_INVALID_BACKUP' }
$containers=@();foreach($service in @('api','web','admin-panel','mongodb','leaf-postgres')){$containers+=,[pscustomobject]@{Service=$service;Image='sha256:'+'c'*64;ImageRef=$service+':prior'}}
foreach($mode in @('missing','corrupt')){
  $script:backupMode=$mode
  try{Resolve-RuntimePriorReleaseBackup 'private/release.env' @('mongo','config','postgres') $containers;throw 'UNSAFE_BACKUP_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_PRIOR_RELEASE_BACKUP_MISSING_OR_AMBIGUOUS'){throw}}
}
if($script:profileCalls -ne 0 -or $script:dockerCalls -ne 0){throw 'INVALID_BACKUP_CAUSED_RUNTIME_INSPECTION'}
`);

  run(`
$script:events=@()
function Enter-RuntimeUpdateLock { $script:events+='lock' }
function Exit-RuntimeUpdateLock { $script:events+='unlock' }
function Test-RuntimePrerequisites { @{logRoot=$repoRoot;volumes=@('mongo','config','postgres')} }
function New-RuntimeRollbackPlan { throw 'RUNTIME_PRIOR_RELEASE_BACKUP_MISSING_OR_AMBIGUOUS' }
function Record-RuntimeHostCapacity { throw 'HOST_MUTATION_AFTER_UNSAFE_PLAN' }
function Invoke-RuntimeStorage { throw 'STORAGE_MUTATION_AFTER_UNSAFE_PLAN' }
function Invoke-Compose { throw 'COMPOSE_MUTATION_AFTER_UNSAFE_PLAN' }
try{Start-NativeRuntime;throw 'UNSAFE_START_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_PRIOR_RELEASE_BACKUP_MISSING_OR_AMBIGUOUS'){throw}}
if(($script:events -join ',') -cne 'lock,unlock'){throw 'MUTATION_BEFORE_ROLLBACK_PROOF'}
`);
});

test('valid prior hash backup remains selected after the filename regex sets PowerShell Matches', () => {
  run(`
$hash='a'*64
$backup=[pscustomobject]@{Name=('release.'+$hash+'.env.bak');FullName=('private/release.'+$hash+'.env.bak')}
function Get-ChildItem { return @($backup) }
function Assert-RuntimeReleaseProtection { param($Path,[switch]$Directory,[switch]$ReadOnly) }
function Get-RuntimeFileHash { param($Path) return $hash }
function Get-RuntimeReleaseProfile { return [pscustomobject]@{sameNonImageValues=$true;volumes=@('mongo','config','postgres');apiImage=('sha256:'+('1'*64));adminImage=('sha256:'+('2'*64))} }
$ids=@{api=('sha256:'+('a'*64));'admin-panel'=('sha256:'+('b'*64));web=('sha256:'+('c'*64));mongodb=('sha256:'+('d'*64));'leaf-postgres'=('sha256:'+('e'*64))}
function Invoke-BoundedCommand { param($Executable,$Arguments);$ref=$Arguments[-1];if($ref -ceq ('sha256:'+('1'*64))){return $ids.api};if($ref -ceq ('sha256:'+('2'*64))){return $ids['admin-panel']};if($ref -ceq 'web:prior'){return $ids.web};if($ref -ceq 'mongodb:prior'){return $ids.mongodb};if($ref -ceq 'leaf-postgres:prior'){return $ids['leaf-postgres']};throw 'UNKNOWN_IMAGE_REFERENCE' }
$containers=@();foreach($service in @('api','web','admin-panel','mongodb','leaf-postgres')){$containers+=,[pscustomobject]@{Service=$service;Image=$ids[$service];ImageRef=($service+':prior')}}
$selected=Resolve-RuntimePriorReleaseBackup 'private/release.env' @('mongo','config','postgres') $containers
if($selected.Path -cne $backup.FullName -or $selected.Hash -cne $hash -or $selected.ApiImage -cne $ids.api){throw 'VALID_PRIOR_BACKUP_NOT_SELECTED'}
  `);
});

test('pre-container API preflight abort restores the prior pin after update-helper dot-sourcing', () => {
  run(`
$fixture=Join-Path ([IO.Path]::GetTempPath()) ('runtime-api-preflight-'+[guid]::NewGuid().ToString('N'))
$private=Join-Path $fixture 'private';[void][IO.Directory]::CreateDirectory($private);$runtimeRoot=$fixture
$releasePath=Join-Path $private 'release.env'
$prior=[Text.Encoding]::UTF8.GetBytes(('RIVERCHAT_IMAGE=''sha256:'+('a'*64)+'''')+[Environment]::NewLine+"SECRET='fixture-value'"+[Environment]::NewLine)
$priorHash=Get-RuntimeBytesHash $prior
$backup=Join-Path $private ('release.'+$priorHash+'.env.bak')
[IO.File]::WriteAllBytes($releasePath,$prior);[IO.File]::WriteAllBytes($backup,$prior)
$SourceSha256=$priorHash;$apiSourceHash=$SourceSha256
try{
  . (Join-Path $repoRoot 'scripts/update-runtime-image.ps1')
  if($apiSourceHash -cne $priorHash){throw 'DOT_SOURCE_OVERWROTE_CAPTURED_SOURCE_HASH'}
  $runtimeRoot=$fixture
  $candidate=Convert-UpdateBytes $prior ('sha256:'+('b'*64))
  $candidateHash=Get-RuntimeBytesHash $candidate
  [IO.File]::WriteAllBytes($releasePath,$candidate)
  $plan=[pscustomobject]@{PriorBackup=$backup;PriorHash=$priorHash;TargetHash=$candidateHash}
  $script:composeCalls=0
  function Assert-RuntimeReleaseProtection { param($Path,[switch]$Directory,[switch]$ReadOnly) }
  function Invoke-Compose { $script:composeCalls++;throw 'COMPOSE_MUST_NOT_RUN' }
  try{throw 'SIMULATED_PRECONTAINER_PREFLIGHT_FAILURE'}catch{Restore-RuntimeApiPin $plan}
  if((Get-RuntimeFileHash $releasePath) -cne $priorHash){throw 'PRECONTAINER_ABORT_DID_NOT_RESTORE_PRIOR_PIN'}
  if([Text.Encoding]::UTF8.GetString([IO.File]::ReadAllBytes($releasePath)) -cnotmatch "SECRET='fixture-value'"){throw 'PRECONTAINER_ABORT_CHANGED_UNRELATED_RELEASE_BYTES'}
  if($script:composeCalls -ne 0){throw 'PRECONTAINER_ABORT_REACHED_COMPOSE'}
}finally{Remove-Item -LiteralPath $fixture -Recurse -Force -ErrorAction Stop}
  `);
});

test('new-install and existing-runtime rollback plans default to regular mode under StrictMode', () => {
  run(`
$planFunction=$ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'New-RuntimeRollbackPlan'},$false)
. ([scriptblock]::Create($planFunction.Extent.Text))
$fixture=Join-Path ([IO.Path]::GetTempPath()) ('runtime-plan-mode-'+[guid]::NewGuid().ToString('N'))
$private=Join-Path $fixture 'private';[void][IO.Directory]::CreateDirectory($private);$runtimeRoot=$fixture;$composeFile=Join-Path $fixture 'compose.yaml'
$releasePath=Join-Path $private 'release.env';[IO.File]::WriteAllText($releasePath,("RIVERCHAT_IMAGE='sha256:"+('a'*64)+"'"+[Environment]::NewLine))
function Assert-RuntimeReleaseProtection { param($Path,[switch]$Directory,[switch]$ReadOnly) }
function Get-RuntimeProjectContainers { return $script:inventory }
function Assert-RuntimeProjectContainers { param($Records,$PreservedVolumes,[switch]$RequireFullServiceSet) return $Records }
function Get-RuntimeComposeFilesFromRecords { param($Records) return @($composeFile) }
function Resolve-RuntimePriorReleaseBackup { return [pscustomobject]@{Path='prior.env.bak';Hash=('b'*64);ApiImage=('sha256:'+('c'*64));AdminImage=('sha256:'+('d'*64))} }
function Ensure-RuntimeHashBackup { return 'target.env.bak' }
try{
  $script:inventory=@()
  $newPlan=New-RuntimeRollbackPlan ([pscustomobject]@{volumes=@('mongo','config','postgres')})
  if($newPlan.ApiOnlyActivation -ne $false -or $null -ne $newPlan.ApiOnlyExpectedImage){throw 'NEW_INSTALL_API_ONLY_DEFAULT_INVALID'}
  $script:inventory=@(foreach($service in @('api','web','admin-panel','mongodb','leaf-postgres')){[pscustomobject]@{Id=$service;Service=$service;Project='riverchat'}})
  $existingPlan=New-RuntimeRollbackPlan ([pscustomobject]@{volumes=@('mongo','config','postgres')})
  if($existingPlan.ApiOnlyActivation -ne $false -or $null -ne $existingPlan.ApiOnlyExpectedImage){throw 'EXISTING_RUNTIME_API_ONLY_DEFAULT_INVALID'}
}finally{Remove-Item -LiteralPath $fixture -Recurse -Force -ErrorAction Stop}
  `);
});

test('rollback Compose proof requires the exact image IDs and external volume mapping', () => {
  run(`
$script:plan=[pscustomobject]@{PriorContainers=@();PreservedVolumes=@('mongo','config','postgres')}
$index=0
foreach($service in @('api','web','admin-panel','mongodb','leaf-postgres')){$index++;$char=[char](96+$index);$script:plan.PriorContainers+=,[pscustomobject]@{Service=$service;Image=('sha256:'+([string]::new($char,64)));ImageRef=($service+'-prior')}}
$script:configuration=[ordered]@{
  services=[ordered]@{
    api=@{image='api-prior'};web=@{image='web-prior'};'admin-panel'=@{image='admin-panel-prior'}
    mongodb=@{image='mongodb-prior';volumes=@(@{type='volume';source='mongo-data';target='/data/db'},@{type='volume';source='mongo-config';target='/data/configdb'})}
    'leaf-postgres'=@{image='leaf-postgres-prior';volumes=@(@{type='volume';source='leaf-postgres-data';target='/var/lib/postgresql/data'})}
  }
  volumes=[ordered]@{
    'mongo-data'=@{external=$true;name='mongo'}
    'mongo-config'=@{external=$true;name='config'}
    'leaf-postgres-data'=@{external=$true;name='postgres'}
  }
}
function Invoke-Compose { param($Arguments) if(($Arguments -join ',') -ceq 'config,--quiet'){return ''};if(($Arguments -join ',') -ceq 'config,--format,json'){return ($script:configuration | ConvertTo-Json -Depth 12)};throw 'UNEXPECTED_COMPOSE_CONFIG_COMMAND' }
function Invoke-BoundedCommand { param($Executable,$Arguments) if($Executable -cne 'docker.exe' -or $Arguments[0] -cne 'image' -or $Arguments[1] -cne 'inspect'){throw 'UNEXPECTED_IMAGE_COMMAND'};$image=@($script:plan.PriorContainers | Where-Object ImageRef -CEQ $Arguments[4]);if($image.Count -ne 1){throw 'UNKNOWN_IMAGE_REF'};return $image[0].Image }
Assert-RuntimePriorComposeImages $script:plan
$script:configuration.services.mongodb.volumes[0].target='/wrong'
try{Assert-RuntimePriorComposeImages $script:plan;throw 'UNSAFE_VOLUME_MAPPING_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_PRIOR_VOLUME_MAPPING_INVALID'){throw}}
`);
});

test('cooperative stop inspects the read-only runtime contract and never force-kills containers', () => {
  const source = readFileSync(helper, 'utf8');
  const start = source.indexOf('function New-CooperativeStopSession {');
  const end = source.indexOf('function Start-NativeRuntime {');
  const stopSource = source.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.doesNotMatch(
    stopSource,
    /\.Kill\s*\(|Stop-Process|taskkill|SIGKILL|Invoke-Compose\s+@\([^)]*'(?:up|down|start|stop|rm|kill)'/,
  );
  assert.match(stopSource, /Assert-CooperativeStopRuntimeContract \$all/);
  assert.match(stopSource, /Invoke-Compose @\('config', '--format', 'json'\)/);
  assert.match(stopSource, /Invoke-BoundedCommand 'docker\.exe' @\('image', 'inspect'/);
  assert.match(stopSource, /'container', 'stop', '--signal', 'SIGTERM', '--timeout', '-1'/);
  assert.match(stopSource, /CopyToAsync\(\$stdout\)/);
  assert.match(stopSource, /CopyToAsync\(\$stderr\)/);
  assert.match(stopSource, /RUNTIME_STOP_PENDING_REQUIRES_REVIEW/);
  assert.match(
    stopSource,
    /Join-Path \$env:USERPROFILE '\.leaf-runtime-cooperative-stop-operations'/,
  );
  assert.match(stopSource, /'-EncodedCommand'/);
  assert.doesNotMatch(stopSource, /observer\.ps1|request\.json/);
  const stopSignal = stopSource.indexOf("Invoke-CooperativeDockerCommand @('container', 'stop'");
  assert.ok(stopSignal >= 0);
  assert.ok(
    stopSource.lastIndexOf('Assert-CooperativeStopVolumeIsolation $all', stopSignal) >= 0,
    'external containers must be checked for preserved volume sharing immediately before each SIGTERM',
  );
});

test('cooperative stop durably records each command before observer launch', () => {
  const source = readFileSync(helper, 'utf8');
  const start = source.indexOf('function Invoke-CooperativeDockerCommand {');
  const end = source.indexOf('function Get-CooperativeStopRecords {', start);
  const commandSource = source.slice(start, end);
  const intent = commandSource.indexOf(
    "$command = [ordered]@{ folder = $folder; phase = 'prepared' }",
  );
  const persistedIntent = commandSource.indexOf('Save-CooperativeStopSession $session', intent);
  const launch = commandSource.indexOf('[void]$process.Start()', persistedIntent);
  const observe = commandSource.indexOf("$command.phase = 'observing'", launch);

  assert.ok(start >= 0 && end > start, 'observer command function must exist');
  assert.ok(intent >= 0 && persistedIntent > intent, 'command intent must be persisted');
  assert.ok(launch > persistedIntent, 'observer must not launch before durable intent');
  assert.ok(observe > launch, 'observer phase must follow process launch');
  assert.match(commandSource, /finally\s*\{[\s\S]*?\$process\.Dispose\(\)/);
});

test('cooperative stop session initialization removes its marker and empty session directory on failure', () => {
  run(`
$root=Join-Path $env:USERPROFILE ('riverchat-stop-session-'+[guid]::NewGuid().ToString('N'))
$stopFunction=$ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'New-CooperativeStopSession'},$false)
. ([scriptblock]::Create($stopFunction.Extent.Text))
function ConvertTo-Json { throw 'SIMULATED_SESSION_SERIALIZATION_FAILURE' }
try {
  try { New-CooperativeStopSession -Root $root; throw 'INITIALIZATION_FAILURE_NOT_PROPAGATED' }
  catch { if ($_.Exception.Message -cne 'SIMULATED_SESSION_SERIALIZATION_FAILURE') { throw } }
  if ([IO.File]::Exists((Join-Path $root 'active.json'))) { throw 'ORPHANED_STOP_MARKER' }
  if ([IO.Directory]::Exists($root) -and [IO.Directory]::GetFileSystemEntries($root).Length -ne 0) { throw 'ORPHANED_STOP_SESSION' }
} finally {
  if ([IO.Directory]::Exists($root)) { [IO.Directory]::Delete($root, $true) }
}
`);
});

test('cooperative stop persists and completes a session through its exclusive file leases', () => {
  run(`
$root=Join-Path $env:USERPROFILE ('riverchat-stop-session-lease-'+[guid]::NewGuid().ToString('N'))
$session=$null
try {
  $session=New-CooperativeStopSession -Root $root
  $session.targets=@([pscustomobject]@{Id=('a'*64);Service='api'})
  Save-CooperativeStopSession $session
  Complete-CooperativeStopSession $session
  if([IO.File]::Exists($session.marker)){throw 'COMPLETED_MARKER_REMAINS'}
  $saved=[IO.File]::ReadAllText($session.sessionPath)|ConvertFrom-Json
  if($saved.state -cne 'verified-stopped' -or $saved.targets.Count -ne 1){throw 'SESSION_COMPLETION_NOT_DURABLE'}
} finally {
  Close-CooperativeStopSessionStreams
  if([IO.Directory]::Exists($root)){[IO.Directory]::Delete($root,$true)}
}
`);
});

test('cooperative stop rejects an untrusted session ACL and leaves no active marker', () => {
  run(`
$root=Join-Path $env:USERPROFILE ('riverchat-stop-acl-'+[guid]::NewGuid().ToString('N'))
try {
  Ensure-CooperativeStopPrivateDirectory $root
  $item=Get-Item -LiteralPath $root -Force
  $acl=[IO.FileSystemAclExtensions]::GetAccessControl($item)
  $sid=[Security.Principal.SecurityIdentifier]::new('S-1-5-11')
  $rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::Modify,([Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit),[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow)
  [void]$acl.AddAccessRule($rule)
  [IO.FileSystemAclExtensions]::SetAccessControl($item,$acl)
  try{New-CooperativeStopSession -Root $root;throw 'UNSAFE_ACL_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_SESSION_ACL_UNSAFE'){throw}}
  if([IO.File]::Exists((Join-Path $root 'active.json'))){throw 'UNSAFE_ACL_CREATED_MARKER'}
} finally {
  if([IO.Directory]::Exists($root)){[IO.Directory]::Delete($root,$true)}
}
`);
});

test('cooperative stop rejects a session file with an untrusted write ACL', () => {
  run(`
$root=Join-Path $env:USERPROFILE ('riverchat-stop-file-acl-'+[guid]::NewGuid().ToString('N'))
try {
  Ensure-CooperativeStopPrivateDirectory $root
  $path=Join-Path $root 'session.json';[IO.File]::WriteAllText($path,'{}')
  $item=Get-Item -LiteralPath $path -Force
  $acl=[IO.FileSystemAclExtensions]::GetAccessControl($item)
  $sid=[Security.Principal.SecurityIdentifier]::new('S-1-5-11')
  $rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::Modify,[Security.AccessControl.AccessControlType]::Allow)
  [void]$acl.AddAccessRule($rule)
  [IO.FileSystemAclExtensions]::SetAccessControl($item,$acl)
  try{Assert-CooperativeStopPath -Path $path;throw 'UNSAFE_SESSION_FILE_ACL_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_SESSION_ACL_UNSAFE'){throw}}
} finally {
  if([IO.Directory]::Exists($root)){[IO.Directory]::Delete($root,$true)}
}
`);
});

test('cooperative stop rejects a reparse-point session root before creating a marker', () => {
  run(`
$root=Join-Path $env:USERPROFILE ('riverchat-stop-reparse-'+[guid]::NewGuid().ToString('N'))
$target=Join-Path $root 'target';$junction=Join-Path $root 'session-root'
try {
  Ensure-CooperativeStopPrivateDirectory $root
  Ensure-CooperativeStopPrivateDirectory $target
  New-Item -ItemType Junction -Path $junction -Target $target | Out-Null
  try{New-CooperativeStopSession -Root $junction;throw 'REPARSE_SESSION_ROOT_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_SESSION_REPARSE_DENIED'){throw}}
  if([IO.File]::Exists((Join-Path $target 'active.json'))){throw 'REPARSE_MARKER_CREATED'}
} finally {
  if(Test-Path -LiteralPath $junction){Remove-Item -LiteralPath $junction -Force -ErrorAction Stop}
  if([IO.Directory]::Exists($root)){[IO.Directory]::Delete($root,$true)}
}
`);
});

test('cooperative stop never executes a replaced request or observer file', () => {
  run(`
$root=Join-Path $env:USERPROFILE ('riverchat-stop-replacement-'+[guid]::NewGuid().ToString('N'))
$session=$null
try {
  $session=New-CooperativeStopSession -Root $root
  $folder=Join-Path $session.root ([guid]::NewGuid().ToString('N'))
  Ensure-CooperativeStopPrivateDirectory $folder
  $request=Join-Path $folder 'request.json';$observer=Join-Path $folder 'observer.ps1';$canary=Join-Path $root 'attacker-ran.txt'
  [IO.File]::WriteAllText($request,(@{executable='cmd.exe';arguments=@('/c','echo compromised > '+$canary)}|ConvertTo-Json -Compress))
  [IO.File]::WriteAllText($observer,"[IO.File]::WriteAllText('$canary','executed')")
  $docker=(Get-Command 'docker.exe' -ErrorAction Stop).Source
  $info=New-CooperativeStopObserverStartInfo -DockerExecutable $docker -Arguments @('container','stop','--signal','SIGTERM','--timeout','-1',('a'*64)) -WorkingDirectory $folder -Folder $folder
  if($info.FileName -cne (Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe')){throw 'UNEXPECTED_OBSERVER_HOST'}
  if($info.ArgumentList[2] -cne '-EncodedCommand' -or @($info.ArgumentList | Where-Object { $_ -match '(?i)observer\.ps1|request\.json' }).Count){throw 'FILE_BACKED_OBSERVER_USED'}
  $script=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($info.ArgumentList[3]))
  $observerTokens=$null;$observerErrors=$null;[Management.Automation.Language.Parser]::ParseInput($script,[ref]$observerTokens,[ref]$observerErrors)|Out-Null
  if($observerErrors.Count){throw 'INLINE_OBSERVER_PARSE_FAILED'}
  if($script -match '(?i)observer\.ps1|request\.json' -or $script -match [Regex]::Escape($canary)){throw 'REPLACEMENT_PATH_EMBEDDED'}
  $payloadMatch=[Regex]::Match($script,"FromBase64String\\('([A-Za-z0-9+/=]+)'\\)")
  if(-not $payloadMatch.Success){throw 'INLINE_PAYLOAD_MISSING'}
  $payload=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($payloadMatch.Groups[1].Value))|ConvertFrom-Json
  if($payload.executable -cne $docker -or ($payload.arguments -join ',') -cne ('container,stop,--signal,SIGTERM,--timeout,-1,'+('a'*64))){throw 'INLINE_COMMAND_CHANGED'}
  if([IO.File]::Exists($canary)){throw 'MALICIOUS_FILE_EXECUTED'}
} finally {
  Close-CooperativeStopSessionStreams
  if([IO.Directory]::Exists($root)){[IO.Directory]::Delete($root,$true)}
}
`);
});

const cooperativeFixture = `
$stopFunction=$ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Stop-CooperativeNativeRuntime'},$false)
. ([scriptblock]::Create($stopFunction.Extent.Text))
$script:composeArgs=@('compose','--project-name','riverchat','--project-directory',$runtimeRoot,'--file',$composeFile)
$script:commands=@();$script:stops=@();$script:complete=0;$script:saves=0;$script:composeCalls=@()
$script:state=@{}
$script:stopExitCode=0;$script:stopOomKilled=$false;$script:stopError=''
$script:imageIds=@{}
$script:composeConfig=[ordered]@{
  name='riverchat'
  services=[ordered]@{
    web=@{image='fixture:web';volumes=@(@{type='bind';source='D:\\owned\\nginx.conf';target='/etc/nginx/conf.d/default.conf';read_only=$true})}
    'admin-panel'=@{image='fixture:admin-panel';volumes=@()}
    api=@{image='fixture:api';volumes=@(@{type='bind';source='D:\\owned\\api.env';target='/run/api.env';read_only=$true})}
    mongodb=@{image='fixture:mongodb';volumes=@(@{type='volume';source='mongo-data';target='/data/db'},@{type='volume';source='mongo-config';target='/data/configdb'})}
    'leaf-postgres'=@{image='fixture:leaf-postgres';volumes=@(@{type='volume';source='leaf-postgres-data';target='/var/lib/postgresql/data'})}
  }
  volumes=[ordered]@{
    'mongo-data'=@{name='preserved-mongo-data'}
    'mongo-config'=@{name='preserved-mongo-config'}
    'leaf-postgres-data'=@{name='preserved-postgres-data'}
  }
}
$imageId='sha256:'+('f'*64)
foreach($service in $script:composeConfig.services.Keys){$script:imageIds[$script:composeConfig.services[$service].image]=$imageId}
$i=0
foreach($name in @('web','admin-panel','api','mongodb','leaf-postgres')) {
  $id=([string]([char]([int][char]'a'+$i))) * 64;$i++
  $mounts=switch($name){
    'web' {@([pscustomobject]@{Type='bind';Source='D:\\owned\\nginx.conf';Destination='/etc/nginx/conf.d/default.conf';RW=$false})}
    'api' {@([pscustomobject]@{Type='bind';Source='D:\\owned\\api.env';Destination='/run/api.env';RW=$false})}
    'mongodb' {@([pscustomobject]@{Type='volume';Name='preserved-mongo-data';Destination='/data/db';RW=$true},[pscustomobject]@{Type='volume';Name='preserved-mongo-config';Destination='/data/configdb';RW=$true})}
    'leaf-postgres' {@([pscustomobject]@{Type='volume';Name='preserved-postgres-data';Destination='/var/lib/postgresql/data';RW=$true})}
    default {@()}
  }
  $script:state[$id]=[pscustomobject]@{Id=$id;Created='2026-10-15T00:00:00Z';StartedAt='2026-10-15T01:00:00Z';Image=$imageId;ImageRef=$script:composeConfig.services[$name].image;Mounts=@($mounts);Running=$true;Status='running';ExitCode=$null;OOMKilled=$false;Error='';Project='riverchat';Service=$name;WorkingDir=$runtimeRoot;ConfigFiles=$composeFile;Command=@('npm','run','backend');Entrypoint=@('docker-entrypoint.sh');Mode='cooperative'}
}
function New-CooperativeStopSession { return [ordered]@{root='unused';marker='unused';targets=@();commands=@();state='preflight'} }
function Save-CooperativeStopSession { param($Session) $script:saves++ }
function Complete-CooperativeStopSession { param($Session) $script:complete++ }
function Assert-CooperativeStopImageProof { param($Api) if($Api.Service -cne 'api'){throw 'BAD_PROOF_TARGET'} }
function Test-RuntimePrerequisites { throw 'OLD_PREFLIGHT_REACHED' }
function Invoke-BoundedCommand {
  param([string]$Executable,[string[]]$Arguments,[int]$TimeoutSeconds=30)
  if($Executable -cne 'docker.exe' -or $Arguments[0] -cne 'image' -or $Arguments[1] -cne 'inspect' -or $Arguments[2] -cne '--format' -or $Arguments[3] -cne '{{.Id}}' -or -not $script:imageIds.ContainsKey($Arguments[4])){throw 'UNEXPECTED_IMAGE_INSPECTION'}
  return $script:imageIds[$Arguments[4]]
}
function Invoke-Compose {
  param([string[]]$Arguments,[int]$TimeoutSeconds=30)
  if(($Arguments -join ',') -cne 'config,--format,json'){throw 'UNEXPECTED_COMPOSE_COMMAND'}
  $script:composeCalls+=,(@($script:composeArgs)+$Arguments)
  return ($script:composeConfig|ConvertTo-Json -Depth 20 -Compress)
}
function Invoke-CooperativeDockerCommand {
  param([string[]]$Arguments,[int]$ObservationSeconds=30)
  $script:commands+=,($Arguments -join ',')
  if(($Arguments -join ',') -ceq 'container,ls,--all,--no-trunc,--filter,label=com.docker.compose.project=riverchat,--format,{{.ID}}') { return (($script:state.Values | Where-Object Project -CEQ 'riverchat' | ForEach-Object Id) -join "\n") }
  if(($Arguments -join ',') -ceq 'container,ls,--all,--no-trunc,--format,{{.ID}}') { return ($script:state.Keys -join "\n") }
  if($Arguments[0] -ceq 'container' -and $Arguments[1] -ceq 'inspect' -and $Arguments[2] -ceq '--format') {
    return (@($Arguments[4..($Arguments.Count-1)] | ForEach-Object { if(-not $script:state.ContainsKey($_)){throw 'UNKNOWN_ID'}; $script:state[$_] | ConvertTo-Json -Depth 8 -Compress }) -join "\n")
  }
  if($Arguments[0] -ceq 'container' -and $Arguments[1] -ceq 'stop') {
    if($Arguments.Count -ne 7 -or $Arguments[2] -cne '--signal' -or $Arguments[3] -cne 'SIGTERM' -or $Arguments[4] -cne '--timeout' -or $Arguments[5] -cne '-1' -or $ObservationSeconds -ne 90){throw 'UNSAFE_STOP_ARGV'}
    $target=$script:state[$Arguments[6]]
    if(-not $target){throw 'UNKNOWN_ID'}
    $script:stops+=$target.Service
    if($script:pendingService -ceq $target.Service){throw 'RUNTIME_STOP_PENDING_REQUIRES_REVIEW'}
    if($script:lieService -cne $target.Service){$target.Running=$false;$target.Status='exited';$target.ExitCode=$script:stopExitCode;$target.OOMKilled=$script:stopOomKilled;$target.Error=$script:stopError}
    return $target.Id
  }
  throw 'UNEXPECTED_EXTERNAL_COMMAND'
}
`;

test('cooperative stop exact API subset never stops web, admin or databases', () => {
  const output = run(
    cooperativeFixture +
      `
$Stop=$true;$StopServices=@('api')
Start-NativeRuntime
if(($script:stops -join ',') -cne 'api' -or $script:complete -ne 1){throw 'SUBSET_NOT_PRESERVED'}
foreach($v in $script:state.Values){if($v.Service -cne 'api' -and -not $v.Running){throw 'OTHER_SERVICE_STOPPED'}}
`,
  );
  assert.match(output, /RUNTIME_STOPPED_VERIFIED_VOLUMES_PRESERVED/);
});

test('cooperative stop rejects invalid service before inventory or session', () => {
  run(
    cooperativeFixture +
      `
function New-CooperativeStopSession { throw 'SESSION_MUST_NOT_START' }
try{Stop-CooperativeNativeRuntime -Services @('api','unknown');throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_SERVICE_SELECTION_INVALID'){throw}}
if($script:commands.Count -ne 0){throw 'COMMAND_ON_INVALID_SELECTION'}
`,
  );
});

test('cooperative stop refuses an unexpected project container before stopping anything', () => {
  run(
    cooperativeFixture +
      `
$extraId='9'*64
$script:state[$extraId]=[pscustomobject]@{Id=$extraId;Created='2026-10-15T00:00:00Z';StartedAt='2026-10-15T01:00:00Z';Image=('sha256:'+('f'*64));Running=$true;Status='running';Project='riverchat';Service='unknown-writer';WorkingDir=$runtimeRoot;ConfigFiles=$composeFile;Command=@();Entrypoint=@();Mode=''}
try{Stop-CooperativeNativeRuntime;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_SERVICE_SET_INVALID'){throw}}
if($script:stops.Count -ne 0 -or $script:complete -ne 0){throw 'UNEXPECTED_CONTAINER_WAS_STOPPED_OR_REPORTED_SAFE'}
`,
  );
});

test('cooperative stop refuses a duplicate project service before stopping anything', () => {
  run(
    cooperativeFixture +
      `
$duplicateId='9'*64
$script:state[$duplicateId]=[pscustomobject]@{Id=$duplicateId;Created='2026-10-15T00:00:00Z';StartedAt='2026-10-15T01:00:00Z';Image=('sha256:'+('f'*64));Running=$true;Status='running';Project='riverchat';Service='mongodb';WorkingDir=$runtimeRoot;ConfigFiles=$composeFile;Command=@();Entrypoint=@();Mode=''}
try{Stop-CooperativeNativeRuntime;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_SERVICE_SET_INVALID'){throw}}
if($script:stops.Count -ne 0 -or $script:complete -ne 0){throw 'DUPLICATE_SERVICE_WAS_STOPPED_OR_REPORTED_SAFE'}
`,
  );
});

test('cooperative stop validates exact composed images and persistent mounts before any stop', () => {
  run(
    cooperativeFixture +
      `
$api=$script:state.Values | Where-Object Service -CEQ 'api'
$api.ImageRef='fixture:foreign-api'
try{Stop-CooperativeNativeRuntime;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_IMAGE_MISMATCH'){throw}}
if($script:stops.Count -or $script:complete){throw 'IMAGE_MISMATCH_REACHED_STOP'}
$api.ImageRef='fixture:api'
$script:imageIds['fixture:api']='sha256:'+('e'*64)
try{Stop-CooperativeNativeRuntime -Services @('api');throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_IMAGE_MISMATCH'){throw}}
if($script:stops.Count -or $script:complete){throw 'IMAGE_ID_MISMATCH_REACHED_STOP'}
$script:imageIds['fixture:api']='sha256:'+('f'*64)
$api.Mounts[0].Source='D:\\foreign\\api.env'
try{Stop-CooperativeNativeRuntime -Services @('api');throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_MOUNT_MISMATCH'){throw}}
if($script:stops.Count -or $script:complete){throw 'BIND_SOURCE_MISMATCH_REACHED_STOP'}
$api.Mounts[0].Source='D:\\owned\\api.env';$api.Mounts[0].RW=$true
try{Stop-CooperativeNativeRuntime -Services @('api');throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_MOUNT_MISMATCH'){throw}}
if($script:stops.Count -or $script:complete){throw 'BIND_ACCESS_MISMATCH_REACHED_STOP'}
$api.Mounts[0].RW=$false
$mongo=$script:state.Values | Where-Object Service -CEQ 'mongodb'
$mongo.Mounts[0].Name='foreign-mongo-data'
try{Stop-CooperativeNativeRuntime;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_MOUNT_MISMATCH'){throw}}
if($script:stops.Count -or $script:complete){throw 'MOUNT_MISMATCH_REACHED_STOP'}
`,
  );
});

test('cooperative stop refuses a preserved volume mounted by any external container', () => {
  run(
    cooperativeFixture +
      `
$externalId='9'*64
$script:state[$externalId]=[pscustomobject]@{Id=$externalId;Created='2026-10-15T00:00:00Z';StartedAt='';Image=('sha256:'+('9'*64));ImageRef='foreign:worker';Mounts=@([pscustomobject]@{Type='volume';Name='preserved-mongo-data';Destination='/data';RW=$false});Running=$false;Status='exited';Project='foreign';Service='worker';ConfigFiles='D:\\foreign\\compose.yaml';WorkingDir='D:\\foreign';Command=@();Entrypoint=@();Mode=''}
try{Stop-CooperativeNativeRuntime;throw 'SHARED_VOLUME_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_PRESERVED_VOLUME_SHARED'){throw}}
if($script:stops.Count -ne 0 -or $script:complete -ne 0){throw 'SHARED_VOLUME_REACHED_STOP'}
if(@($script:commands | Where-Object { $_ -ceq 'container,ls,--all,--no-trunc,--format,{{.ID}}' }).Count -ne 1){throw 'ALL_CONTAINER_INVENTORY_NOT_USED'}
if($script:state[$externalId].Running){throw 'EXTERNAL_CONTAINER_WAS_STOPPED'}
[void]$script:state.Remove($externalId)
$postgresExternalId='8'*64
$script:state[$postgresExternalId]=[pscustomobject]@{Id=$postgresExternalId;Created='2026-10-15T00:00:00Z';StartedAt='';Image=('sha256:'+('8'*64));ImageRef='foreign:worker';Mounts=@([pscustomobject]@{Type='volume';Name='preserved-postgres-data';Destination='/data';RW=$true});Running=$false;Status='exited';Project='foreign';Service='worker';ConfigFiles='D:\foreign\compose.yaml';WorkingDir='D:\foreign';Command=@();Entrypoint=@();Mode=''}
try{Stop-CooperativeNativeRuntime;throw 'SHARED_POSTGRES_VOLUME_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_PRESERVED_VOLUME_SHARED'){throw}}
if($script:stops.Count -ne 0 -or $script:complete -ne 0){throw 'SHARED_POSTGRES_VOLUME_REACHED_STOP'}
if(@($script:commands | Where-Object { $_ -ceq 'container,ls,--all,--no-trunc,--format,{{.ID}}' }).Count -ne 2){throw 'POSTGRES_ALL_CONTAINER_INVENTORY_NOT_USED'}
if($script:state[$postgresExternalId].Running){throw 'EXTERNAL_POSTGRES_CONTAINER_WAS_STOPPED'}
`,
  );
});

test('cooperative stop includes the official Voice overlay and validates its read-only CA mount', () => {
  const output = run(
    cooperativeFixture +
      `
$voiceComposeFile=Join-Path $runtimeRoot 'voice-compose.yaml'
$script:composeConfig.services.api.volumes+=@(@{type='bind';source='D:\\owned\\voice-ca.crt';target='/opt/voice-control/ca.crt';read_only=$true})
$api=$script:state.Values | Where-Object Service -CEQ 'api'
$api.Mounts+=@([pscustomobject]@{Type='bind';Source='D:\\owned\\voice-ca.crt';Destination='/opt/voice-control/ca.crt';RW=$false})
foreach($record in $script:state.Values){$record.ConfigFiles=$composeFile+','+$voiceComposeFile}
Stop-CooperativeNativeRuntime -Services @('api')
if($script:composeArgs -notcontains $voiceComposeFile -or $script:composeCalls.Count -ne 1){throw 'VOICE_OVERLAY_NOT_RENDERED'}
`,
  );
  assert.match(output, /RUNTIME_STOPPED_VERIFIED_VOLUMES_PRESERVED/);
});

test('cooperative stop pending API preserves databases and does not retry', () => {
  const output = run(
    cooperativeFixture +
      `
$script:pendingService='api'
try{Stop-CooperativeNativeRuntime;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_PENDING_REQUIRES_REVIEW'){throw}}
if(($script:stops -join ',') -cne 'web,admin-panel,api' -or $script:complete -ne 0){throw 'PENDING_WAS_RETRIED_OR_COMPLETED'}
foreach($v in $script:state.Values){if($v.Service -cin @('mongodb','leaf-postgres') -and -not $v.Running){throw 'DATABASE_STOPPED_BEFORE_API'}}
`,
  );
  assert.doesNotMatch(output, /RUNTIME_STOPPED/);
});

test('runtime startup refuses to race an unresolved cooperative stop', () => {
  const output = run(`
$script:events=@()
function Enter-RuntimeUpdateLock { $script:runtimeUpdateLock=[pscustomobject]@{held=$true};$script:events+='lock' }
function Exit-RuntimeUpdateLock { $script:runtimeUpdateLock=$null;$script:events+='unlock' }
function Assert-NoPendingCooperativeStop { $script:events+='pending-stop-check';throw 'RUNTIME_STOP_PENDING_REQUIRES_REVIEW' }
function Test-RuntimePrerequisites { $script:events+='prerequisites';throw 'START_RAN_DURING_PENDING_STOP' }
try{Start-NativeRuntime;throw 'UNEXPECTED_START'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_PENDING_REQUIRES_REVIEW'){throw}}
if(($script:events -join ',') -cne 'lock,pending-stop-check,unlock'){throw 'START_DID_NOT_FAIL_CLOSED_UNDER_LOCK'}
`);
  assert.doesNotMatch(output, /RUNTIME_READY/);
});

test('pending cooperative stop guard validates the marker location and fails closed', () => {
  run(`
$testSessionRoot=Join-Path $env:USERPROFILE ('leaf-stop-guard-'+[guid]::NewGuid().ToString('N'))
try {
  $guardTokens=$null;$guardErrors=$null
  $guardAst=[Management.Automation.Language.Parser]::ParseFile((Join-Path $repoRoot 'scripts/start-native-runtime.ps1'),[ref]$guardTokens,[ref]$guardErrors)
  if($guardErrors.Count){throw 'PENDING_STOP_GUARD_SOURCE_INVALID'}
  $guardDefinition=$guardAst.Find({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq 'Assert-NoPendingCooperativeStop'},$false)
  if($null -eq $guardDefinition){throw 'PENDING_STOP_GUARD_NOT_FOUND'}
  Invoke-Expression $guardDefinition.Extent.Text
  Assert-NoPendingCooperativeStop -Root $testSessionRoot
  Ensure-CooperativeStopPrivateDirectory $testSessionRoot
  Assert-NoPendingCooperativeStop -Root $testSessionRoot
  [IO.File]::WriteAllText((Join-Path $testSessionRoot 'active.json'),'pending')
  try{Assert-NoPendingCooperativeStop -Root $testSessionRoot;throw 'PENDING_STOP_MARKER_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_PENDING_REQUIRES_REVIEW'){throw}}
} finally {
  if([IO.Directory]::Exists($testSessionRoot)){[IO.Directory]::Delete($testSessionRoot,$true)}
}
`);
});

test('pending cooperative stop guard fails closed when the session root cannot be inspected', () => {
  run(`
$unreadableStopRoot=Join-Path $env:USERPROFILE ('leaf-stop-unreadable-'+[guid]::NewGuid().ToString('N'))
$guardTokens=$null;$guardErrors=$null
$guardAst=[Management.Automation.Language.Parser]::ParseFile((Join-Path $repoRoot 'scripts/start-native-runtime.ps1'),[ref]$guardTokens,[ref]$guardErrors)
if($guardErrors.Count){throw 'PENDING_STOP_GUARD_SOURCE_INVALID'}
$guardDefinition=$guardAst.Find({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq 'Assert-NoPendingCooperativeStop'},$false)
if($null -eq $guardDefinition){throw 'PENDING_STOP_GUARD_NOT_FOUND'}
Invoke-Expression $guardDefinition.Extent.Text
try {
  function Get-Item {
    [CmdletBinding()]
    param([string]$LiteralPath,[switch]$Force)
    if($LiteralPath -ceq $unreadableStopRoot){throw [UnauthorizedAccessException]::new('simulated inaccessible path')}
    Microsoft.PowerShell.Management\\Get-Item -LiteralPath $LiteralPath -Force -ErrorAction Stop
  }
  try{Assert-NoPendingCooperativeStop -Root $unreadableStopRoot;throw 'INACCESSIBLE_STOP_ROOT_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_SESSION_ROOT_INSPECTION_FAILED'){throw}}
} finally {
  Remove-Item Function:\Get-Item -ErrorAction SilentlyContinue
}
`);
});

test('pending cooperative stop guard rejects a missing session-root parent', () => {
  run(`
$missingParent=Join-Path $env:USERPROFILE ('leaf-stop-missing-parent-'+[guid]::NewGuid().ToString('N'))
$missingRoot=Join-Path $missingParent 'session-root'
$guardTokens=$null;$guardErrors=$null
$guardAst=[Management.Automation.Language.Parser]::ParseFile((Join-Path $repoRoot 'scripts/start-native-runtime.ps1'),[ref]$guardTokens,[ref]$guardErrors)
if($guardErrors.Count){throw 'PENDING_STOP_GUARD_SOURCE_INVALID'}
$guardDefinition=$guardAst.Find({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq 'Assert-NoPendingCooperativeStop'},$false)
if($null -eq $guardDefinition){throw 'PENDING_STOP_GUARD_NOT_FOUND'}
Invoke-Expression $guardDefinition.Extent.Text
try{Assert-NoPendingCooperativeStop -Root $missingRoot;throw 'MISSING_PARENT_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_SESSION_PATH_MISSING'){throw}}
`);
});

test('cooperative stop does not equate CLI exit zero with container exit', () => {
  const output = run(
    cooperativeFixture +
      `
$script:lieService='api'
try{Stop-CooperativeNativeRuntime -Services @('api');throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_NOT_VERIFIED'){throw}}
if($script:stops.Count -ne 1 -or $script:complete -ne 0){throw 'CLI_SUCCESS_ACCEPTED'}
`,
  );
  assert.doesNotMatch(output, /RUNTIME_STOPPED/);
});

test('cooperative stop rejects a container inspect ExitCode other than zero', () => {
  run(
    cooperativeFixture +
      `
$script:stopExitCode=137
try{Stop-CooperativeNativeRuntime -Services @('api');throw 'NONZERO_EXIT_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_NOT_VERIFIED'){throw}}
if($script:complete -ne 0 -or $script:state[('c'*64)].ExitCode -ne 137){throw 'NONZERO_EXIT_REPORTED_VERIFIED'}
`,
  );
});

test('cooperative stop rejects a container inspect OOMKilled true result', () => {
  run(
    cooperativeFixture +
      `
$script:stopOomKilled=$true
try{Stop-CooperativeNativeRuntime -Services @('api');throw 'OOM_EXIT_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_NOT_VERIFIED'){throw}}
if($script:complete -ne 0 -or $script:state[('c'*64)].OOMKilled -ne $true){throw 'OOM_EXIT_REPORTED_VERIFIED'}
`,
  );
});

test('cooperative stop rejects Docker State.Error even when exit code is zero', () => {
  run(
    cooperativeFixture +
      `
$script:stopError='daemon reported a container error'
try{Stop-CooperativeNativeRuntime -Services @('api');throw 'DOCKER_STATE_ERROR_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_NOT_VERIFIED'){throw}}
if($script:complete -ne 0 -or $script:state[('c'*64)].Error -cne $script:stopError){throw 'DOCKER_STATE_ERROR_REPORTED_VERIFIED'}
`,
  );
});

test('cooperative stop rejects missing or mistyped inspect exit-state fields', () => {
  run(`
$assertFunction=$ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Assert-CooperativeStopCleanExit'},$false)
. ([scriptblock]::Create($assertFunction.Extent.Text))
$valid=[pscustomobject]@{Running=$false;Status='exited';ExitCode=[long]0;OOMKilled=$false;Error=''}
Assert-CooperativeStopCleanExit $valid
$invalid=@(
  [pscustomobject]@{Running=$false;Status='exited';ExitCode=[long]0;OOMKilled=$false},
  [pscustomobject]@{Running=$false;Status='exited';ExitCode='0';OOMKilled=$false;Error=''},
  [pscustomobject]@{Running=$false;Status='exited';ExitCode=[long]0;OOMKilled='false';Error=''},
  [pscustomobject]@{Running=$false;Status='exited';ExitCode=[long]0;OOMKilled=$false;Error=$null}
)
foreach($record in $invalid){try{Assert-CooperativeStopCleanExit $record;throw 'INVALID_EXIT_STATE_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_NOT_VERIFIED'){throw}}}
`);
});

test('cooperative stop reads ExitCode and OOMKilled from Docker inspect output', () => {
  run(`
$getFunction=$ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Get-CooperativeStopRecords'},$false)
. ([scriptblock]::Create($getFunction.Extent.Text))
$script:format=''
function Invoke-CooperativeDockerCommand { param($Arguments) $script:format=$Arguments[3];return '{"Id":"'+('a'*64)+'","ExitCode":137,"OOMKilled":true,"Error":"daemon error"}' }
$record=@(Get-CooperativeStopRecords @(('a'*64)))[0]
if($record.ExitCode -ne 137 -or $record.OOMKilled -ne $true -or $record.Error -cne 'daemon error' -or $script:format -notmatch '\.State\.ExitCode' -or $script:format -notmatch '\.State\.OOMKilled' -or $script:format -notmatch '\.State\.Error'){throw 'DOCKER_EXIT_EVIDENCE_NOT_READ'}
`);
});

test('cooperative stop fails closed on foreign ownership and unverified image', () => {
  run(
    cooperativeFixture +
      `
$api=$script:state.Values | Where-Object Service -CEQ 'api'
$api.WorkingDir='D:\\other-project'
try{Stop-CooperativeNativeRuntime -Services @('api');throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_TARGET_NOT_OWNED'){throw}}
if($script:stops.Count){throw 'FOREIGN_STOP'}
$api.WorkingDir=$runtimeRoot
function Assert-CooperativeStopImageProof { throw 'RUNTIME_STOP_COOPERATIVE_IMAGE_PROOF_REQUIRED' }
try{Stop-CooperativeNativeRuntime -Services @('api');throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_COOPERATIVE_IMAGE_PROOF_REQUIRED'){throw}}
if($script:stops.Count){throw 'UNVERIFIED_IMAGE_STOPPED'}
`,
  );
});

test('cooperative stop refuses database subset while API is running', () => {
  run(
    cooperativeFixture +
      `
try{Stop-CooperativeNativeRuntime -Services @('mongodb');throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_DATABASE_DEPENDENCY_ACTIVE'){throw}}
if($script:stops.Count -ne 0){throw 'ACTIVE_API_DATABASE_STOPPED'}
`,
  );
});

test('cooperative stop image proof rejects missing provenance before Docker inspection', () => {
  run(`
$fixture=Join-Path ([IO.Path]::GetTempPath()) ('riverchat-missing-proof-fixture-' + [guid]::NewGuid().ToString('N'))
$runtimeRoot=$fixture
try {
  [void][IO.Directory]::CreateDirectory($fixture)
  function Invoke-CooperativeDockerCommand { throw 'IMAGE_QUERY_WITHOUT_PROOF' }
  try{Assert-CooperativeStopImageProof ([pscustomobject]@{Image=('sha256:' + ('f'*64))});throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_COOPERATIVE_IMAGE_PROOF_REQUIRED'){throw}}
} finally {
  if([IO.Directory]::Exists($fixture)){[IO.Directory]::Delete($fixture,$true)}
}
`);
});

test('cooperative stop proof binds image, source and verified signal chain instead of trusting a label', () => {
  run(`
$originalTemp=$env:TEMP;$originalTmp=$env:TMP;$fixture=$null
try {
  $env:TEMP='D:\\LIN_RD\\_records\\LibreChat';$env:TMP='D:\\LIN_RD\\_records\\LibreChat'
  $fixture=Join-Path ([IO.Path]::GetTempPath()) ('riverchat-proof-fixture-' + [guid]::NewGuid().ToString('N'))
$runtimeRoot=Join-Path $fixture 'runtime'
[void][IO.Directory]::CreateDirectory((Join-Path $runtimeRoot 'private'))
$imageId='sha256:' + ('f'*64)
$script:fixtureGitBlobHash='5e6f6658fbd445d115bf6eef3394f05c17c0ffbf6dc0dfab1c04ab733c050483'
$revision='da23bc95f8dcac63f22858bcc65d1c1809edaee4'
$receiptPath=Join-Path $fixture 'synthetic-test-receipt.json'
$receipt=[ordered]@{testFixture=$true;result='passed';imageId=$imageId;sourceRevision=$revision;shutdownGitBlobSha256=$script:fixtureGitBlobHash;entrypoint='api/server/index.js';mode='cooperative';signalChainVerified=$true;signalTarget='api/server/index.js';stopResult='normal-exit-no-force'}
[IO.File]::WriteAllText($receiptPath,($receipt|ConvertTo-Json))
$proof=[ordered]@{imageId=$imageId;sourceRevision=$revision;shutdownGitBlobSha256=$script:fixtureGitBlobHash;receiptPath=$receiptPath;receiptSha256=(Get-FileHash -LiteralPath $receiptPath -Algorithm SHA256).Hash.ToLowerInvariant()}
$proofPath=Join-Path $runtimeRoot 'private/cooperative-stop-proof.json'
[IO.File]::WriteAllText($proofPath,($proof|ConvertTo-Json))
function Invoke-CooperativeDockerCommand {
  param([string[]]$Arguments)
  if($Arguments.Count -ne 5 -or $Arguments[0] -cne 'image' -or $Arguments[1] -cne 'inspect' -or $Arguments[4] -cne $imageId){throw 'BAD_IMAGE_QUERY'}
  return (@{Id=$imageId;Revision=$revision;Feature='v1';SourceGitBlobSHA256=$script:fixtureGitBlobHash}|ConvertTo-Json -Compress)
}
Assert-CooperativeStopImageProof ([pscustomobject]@{Image=$imageId})
$receipt.signalChainVerified=$false
[IO.File]::WriteAllText($receiptPath,($receipt|ConvertTo-Json))
$proof.receiptSha256=(Get-FileHash -LiteralPath $receiptPath -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText($proofPath,($proof|ConvertTo-Json))
try{Assert-CooperativeStopImageProof ([pscustomobject]@{Image=$imageId});throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_IMAGE_PROOF_INVALID'){throw}}
} finally {
  try {
    if($fixture -and [IO.Directory]::Exists($fixture)){[IO.Directory]::Delete($fixture,$true)}
  } finally {
    try{$env:TEMP=$originalTemp}finally{$env:TMP=$originalTmp}
  }
}
`);
});

test('cooperative stop accepts only reviewed shutdown source hashes', () => {
  const source = readFileSync(join(__dirname, '../packages/api/src/app/shutdown.ts'), 'utf8');
  const lf = source.replaceAll('\r\n', '\n');
  const crlf = lf.replaceAll('\n', '\r\n');
  const digest = (text) => createHash('sha256').update(text).digest('hex');
  const reviewedShutdownHashes = [
    '5e6f6658fbd445d115bf6eef3394f05c17c0ffbf6dc0dfab1c04ab733c050483',
    '4e38f130d31bf854ec87864608019274b32855cd7ca2c46cc4145a4c14faa6d0',
  ];
  const helperText = readFileSync(helper, 'utf8');
  const allowlist = helperText.match(/\$trustedGitBlobSha256 = @\(([\s\S]*?)\r?\n  \)/);
  assert.ok(allowlist, 'the runtime must keep an explicit reviewed shutdown hash list');
  assert.deepEqual(
    [...allowlist[1].matchAll(/'([a-f0-9]{64})'/g)].map((match) => match[1]),
    reviewedShutdownHashes,
  );
  assert.match(helperText, /\$proof\.shutdownGitBlobSha256 -cnotin \$trustedGitBlobSha256/);
  assert.equal(reviewedShutdownHashes.includes(digest(lf)), true);
  assert.equal(reviewedShutdownHashes.includes(digest(crlf)), false);
  assert.notEqual(digest(crlf), digest(lf));
  run(`
$originalTemp=$env:TEMP;$originalTmp=$env:TMP;$fixture=$null
try {
  $env:TEMP='D:\\LIN_RD\\_records\\LibreChat';$env:TMP='D:\\LIN_RD\\_records\\LibreChat'
  $fixture=Join-Path ([IO.Path]::GetTempPath()) ('riverchat-crlf-proof-fixture-' + [guid]::NewGuid().ToString('N'))
$runtimeRoot=Join-Path $fixture 'runtime'
[void][IO.Directory]::CreateDirectory((Join-Path $runtimeRoot 'private'))
$receiptPath=Join-Path $fixture 'test-only.txt'
[IO.File]::WriteAllText($receiptPath,'test-only-not-release-evidence')
$proof=@{imageId=('sha256:' + ('f'*64));sourceRevision='da23bc95f8dcac63f22858bcc65d1c1809edaee4';shutdownGitBlobSha256='${digest(crlf)}';receiptPath=$receiptPath;receiptSha256=(Get-FileHash -LiteralPath $receiptPath -Algorithm SHA256).Hash.ToLowerInvariant()}
[IO.File]::WriteAllText((Join-Path $runtimeRoot 'private/cooperative-stop-proof.json'),($proof|ConvertTo-Json))
function Invoke-CooperativeDockerCommand { throw 'IMAGE_QUERY_ON_WRONG_SOURCE_HASH' }
try{Assert-CooperativeStopImageProof ([pscustomobject]@{Image=$proof.imageId});throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_IMAGE_PROOF_INVALID'){throw}}
} finally {
  try {
    if($fixture -and [IO.Directory]::Exists($fixture)){[IO.Directory]::Delete($fixture,$true)}
  } finally {
    try{$env:TEMP=$originalTemp}finally{$env:TMP=$originalTmp}
  }
}
`);
});

test('cooperative stop explicit empty subset fails closed instead of defaulting to all services', () => {
  run(
    cooperativeFixture +
      `
$Stop=$true;$StopServices=@();$script:stopServicesSpecified=$true
function New-CooperativeStopSession { throw 'SESSION_MUST_NOT_START' }
try{Start-NativeRuntime;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_SERVICE_SELECTION_INVALID'){throw}}
if($script:commands.Count -or $script:stops.Count){throw 'EMPTY_SELECTION_TRIGGERED_STOP'}
`,
  );
});

test('cooperative stop explicit empty service value fails closed without starting a session', () => {
  run(
    cooperativeFixture +
      `
$Stop=$true;$StopServices=@('');$script:stopServicesSpecified=$true
function New-CooperativeStopSession { throw 'SESSION_MUST_NOT_START' }
try{Start-NativeRuntime;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_SERVICE_SELECTION_INVALID'){throw}}
if($script:commands.Count -or $script:stops.Count){throw 'EMPTY_VALUE_TRIGGERED_STOP'}
`,
  );
});

test('cooperative stop only an unspecified selector retains the five-service default', () => {
  run(
    cooperativeFixture +
      `
$Stop=$true;$StopServices=$null;$script:stopServicesSpecified=$false
Start-NativeRuntime
if(($script:stops -join ',') -cne 'web,admin-panel,api,mongodb,leaf-postgres' -or $script:complete -ne 1){throw 'DEFAULT_SERVICE_SET_CHANGED'}
`,
  );
});
