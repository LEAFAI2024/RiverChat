const { test } = require('node:test');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { join } = require('node:path');
const { readFileSync } = require('node:fs');

const helper = join(__dirname, 'start-native-runtime.ps1');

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
function New-RuntimeStartupPlan { param($Release) return [pscustomobject]@{Mode='new-install';PriorIds=@();InvocationContainerIds=@();InvocationCreatedContainerIds=@();TargetHash='hash'} }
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
    source.indexOf('function Assert-RenderedRuntimePorts'),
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

test('API image activation is serialized, targets API only and keeps the selected version on failure', () => {
  const source = readFileSync(helper, 'utf8');
  const entry = readFileSync(join(__dirname, '..', 'start-leaf-chat.ps1'), 'utf8');
  const startup = source.slice(source.indexOf('function Start-NativeRuntime {'));
  assert.match(entry, /\[string\]\$ApiImage/);
  assert.match(entry, /\[string\]\$SourceSha256/);
  assert.match(entry, /\& \$startup @PSBoundParameters/);
  assert.match(
    startup,
    /Invoke-ImageUpdate \$privateRoot \$ApiImage \$apiSourceHash -Key RIVERCHAT_IMAGE -OperationLock \$script:runtimeUpdateLock/,
  );
  assert.doesNotMatch(
    source,
    /New-RuntimeApiPinRollbackPlan|Restore-RuntimeApiPin|Resolve-RuntimePriorReleaseBackup|Ensure-RuntimeHashBackup/,
  );
  assert.match(startup, /Assert-RuntimeApiOnlyBaseline \$startupBaseline/);
  assert.match(startup, /'--force-recreate', '--no-deps'.*'api'/);
  assert.match(startup, /Stop-RuntimeFailedFeature \$startupPlan \$release \$failurePhase/);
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

test('Admin page health is required before RiverChat reports ready', () => {
  const source = readFileSync(helper, 'utf8');
  const postStart = source.slice(
    source.indexOf('function Invoke-RuntimePostStartChecks'),
    source.indexOf('function Assert-RenderedRuntimePorts'),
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

test('locked startup inventory preserves only known service configurations', () => {
  run(`
$base=[IO.Path]::GetFullPath($composeFile);$voice=[IO.Path]::GetFullPath($voiceComposeFile)
$services=@('api','web','admin-panel','mongodb','leaf-postgres')
$voiceRecords=@($services | ForEach-Object { [pscustomobject]@{Service=$_;ConfigFiles="$base,$voice"} })
$mixed=@(
  [pscustomobject]@{Service='web';ConfigFiles=$base},
  [pscustomobject]@{Service='api';ConfigFiles="$base,$voice"},
  [pscustomobject]@{Service='admin-panel';ConfigFiles=$base},
  [pscustomobject]@{Service='mongodb';ConfigFiles=$base},
  [pscustomobject]@{Service='leaf-postgres';ConfigFiles=$base}
)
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
`);
});

test('API image activation proves an exact 55-file legacy Compose set before canonicalizing it', () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require('node:fs');
  const { tmpdir } = require('node:os');
  const root = mkdtempSync(join(tmpdir(), 'runtime-compose-transition-'));
  const runtime = join(root, 'infrastructure', 'runtime');
  mkdirSync(join(runtime, 'private'), { recursive: true });
  const files = [
    join(runtime, 'compose.yaml'),
    join(runtime, 'voice-compose.yaml'),
    join(runtime, 'private', 'onlyoffice-local-override.yaml'),
    ...Array.from({ length: 52 }, (_, index) => join(runtime, `overlay-${index + 1}.yaml`)),
  ];
  for (const file of files) writeFileSync(file, 'services: {}\n');
  const quote = (value) => value.replaceAll("'", "''");
  try {
    run(`
$repoRoot='${quote(root)}';$runtimeRoot='${quote(runtime)}';$composeFile='${quote(files[0])}';$voiceComposeFile='${quote(files[1])}';$onlyOfficeComposeFile='${quote(files[2])}';$releaseFile=Join-Path $runtimeRoot 'private/release.env';$files=@($composeFile,$voiceComposeFile,$onlyOfficeComposeFile)+@(1..52|ForEach-Object{Join-Path $runtimeRoot ('overlay-'+$_+'.yaml')})
$ApiImage='sha256:' + ('c'*64);$expectedHash='a'*64;$script:composeCalls=@();$script:canonicalHashMismatch=$false;$script:serviceSetMismatch=$false
function Invoke-BoundedCommand { param([string]$Executable,[string[]]$Arguments,[int]$TimeoutSeconds,[System.Collections.IDictionary]$ChildEnvironment) if($Executable -cne 'docker.exe'){throw 'WRONG_EXECUTABLE'};$count=@($Arguments|Where-Object{$_ -ceq '--file'}).Count;if($Arguments[-1] -ceq '--services'){$script:composeCalls+=@('services:'+ $count);if($script:serviceSetMismatch){return ('admin-panel'+[Environment]::NewLine+'api'+[Environment]::NewLine+'leaf-postgres'+[Environment]::NewLine+'mongodb'+[Environment]::NewLine+'web'+[Environment]::NewLine+'rogue')};return ('admin-panel'+[Environment]::NewLine+'api'+[Environment]::NewLine+'leaf-postgres'+[Environment]::NewLine+'mongodb'+[Environment]::NewLine+'web')};if($Arguments[-2] -ceq '--hash' -and $Arguments[-1] -ceq 'api'){$script:composeCalls+=@('hash:'+ $count);if($ChildEnvironment['RIVERCHAT_IMAGE'] -cne 'legacy-api:fixed'){throw 'IMAGE_OVERRIDE_MISSING'};if($count -eq 55){return ('api '+$expectedHash)};if($count -eq 3 -and $script:canonicalHashMismatch){return ('api '+('b'*64))};if($count -eq 3){return ('api '+$expectedHash)};throw 'WRONG_FILE_COUNT'};throw 'UNEXPECTED_DOCKER_COMMAND' }
$record=[pscustomobject]@{Service='api';ConfigFiles=($files -join ',');ConfigHash=$expectedHash;ImageRef='legacy-api:fixed'}
if(-not (Assert-RuntimeApiComposeTransition $record)){throw 'VALID_TRANSITION_REJECTED'}
if(($script:composeCalls -join ',') -cne 'services:55,services:3,hash:55,hash:3'){throw 'TRANSITION_PROOF_INCOMPLETE'}
$script:composeCalls=@();$record.ConfigHash='b'*64
if(Test-RuntimeServiceComposeFileSet $record.ConfigFiles 'api' $record){throw 'LEGACY_HASH_MISMATCH_ACCEPTED'}
$record.ConfigHash=$expectedHash;$script:canonicalHashMismatch=$true
if(Test-RuntimeServiceComposeFileSet $record.ConfigFiles 'api' $record){throw 'CANONICAL_HASH_MISMATCH_ACCEPTED'}
$script:canonicalHashMismatch=$false;$script:serviceSetMismatch=$true
if(Test-RuntimeServiceComposeFileSet $record.ConfigFiles 'api' $record){throw 'EXTRA_SERVICE_ACCEPTED'}
$ApiImage=$null
if(Test-RuntimeServiceComposeFileSet $record.ConfigFiles 'api' $record){throw 'ORDINARY_START_ACCEPTED_LEGACY_SET'}
`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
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
function New-RuntimeStartupPlan { param($Release) [pscustomobject]@{Mode='new-install';PriorIds=@();BaselineIds=@();InvocationContainerIds=@();InvocationCreatedContainerIds=@();InvocationSnapshotVerified=$false} }
function Assert-RuntimeStartupBaseline { param($Plan,$PreservedVolumes) $script:events+='baseline';return @() }
function Set-RuntimeInvocationContainerBaseline { param($Plan,$Records) $script:events+='locked-compose-baseline' }
function Record-RuntimeHostCapacity { }
function Invoke-RuntimeStorage { }
function Invoke-RuntimeComposeMutation {
  param($Plan,$PreservedVolumes,$Arguments,$TimeoutSeconds)
  if($script:composeArgs -ccontains $voiceComposeFile){throw 'OPTIONAL_VOICE_OVERLAY_SELECTED_WITHOUT_NETWORK'}
  $script:events+='compose-mutation'
  $script:composeFailureSnapshotVerified=$true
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
function New-RuntimeStartupPlan { param($Release) [pscustomobject]@{Mode='new-install';PriorIds=@();BaselineIds=@();InvocationContainerIds=@();InvocationCreatedContainerIds=@();InvocationSnapshotVerified=$false} }
function Assert-RuntimeStartupBaseline { param($Plan,$PreservedVolumes) $script:events+='baseline';return @() }
function Set-RuntimeInvocationContainerBaseline { param($Plan,$Records) $script:events+='locked-compose-baseline' }
function Record-RuntimeHostCapacity { }
function Invoke-RuntimeStorage { }
function Invoke-RuntimeComposeMutation {
  param($Plan,$PreservedVolumes,$Arguments,$TimeoutSeconds)
  if($script:composeArgs -cnotcontains $voiceComposeFile){throw 'CONFIGURED_VOICE_OVERLAY_NOT_SELECTED'}
  $script:events+='text-compose-started'
  $script:composeFailureSnapshotVerified=$true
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
if($script:lastRuntimeCommandDiagnostic -cne 'WSL_DATA_DISK_MISSING' -or -not $script:composeFailureSnapshotVerified){throw 'COMPOSE_FAILURE_DIAGNOSTIC_WAS_LOST'}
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
  assert.ok(source.includes("$storageArgs = @('-NoProfile', '-NonInteractive', '-File', $helper, $mode)"));
  assert.ok(source.includes("Invoke-BoundedCommand 'pwsh.exe' $storageArgs 240"));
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
function run(body, { realContainment = false } = {}) {
  const containmentStub = realContainment
    ? ''
    : 'function Stop-RuntimeFailedFeature { param($Plan,$Release,$FailurePhase) [void]($script:containmentCalls++);return "stopped" }';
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
function New-RuntimeStartupPlan { param($Release) [pscustomobject]@{Mode='new-install';PriorIds=@();BaselineIds=@();ComposeBaselineIds=$null;InvocationContainerIds=@();InvocationCreatedContainerIds=@()} }
function Assert-RuntimeStartupBaseline { param($Plan,$PreservedVolumes) }
${containmentStub}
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
  const compare = source.indexOf('Get-RuntimeBytesHash $sourceBytes) -cne $apiSourceHash', helper);
  const update = source.indexOf(
    'Invoke-ImageUpdate $privateRoot $ApiImage $apiSourceHash',
    compare,
  );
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
function Add-Content { param($LiteralPath,$Value) if($Value -notmatch 'RUNTIME_START_FAILED; phase=compose-readiness; cause=RUNTIME_API_CONTAINER_ID_MISSING;.*containment=stopped'){throw 'FAILURE_DETAILS_MISSING'} }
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
function Add-Content { param($LiteralPath,$Value) if ($Value -notmatch 'RUNTIME_START_FAILED; phase=.*; cause=.*; diagnostic=.*; containment=.*; containment_cause=.*; activation_pending=true$') { throw 'FAILURE_DETAILS_MISSING' }; $script:logs++;$script:failureLog=$Value }
try { Start-NativeRuntime; throw 'UNEXPECTED_SUCCESS' } catch {
  if ($_.Exception.Message -cne 'RUNTIME_START_FAILED') { throw }
}
if ($script:logs -ne 1) { throw 'FAILURE_LOG_COUNT' }
if ($script:runtimePhase -cne '${{ compose: 'compose-readiness', ownership: 'post-start-ownership', pair: 'pair-readiness', admin: 'admin-health' }[failure]}') { throw 'WRONG_FAILURE_PHASE' }
if($script:failureLog -notmatch 'containment=stopped') { throw 'ROLLBACK_RESULT_NOT_LOGGED' }
`);
    assert.doesNotMatch(output, /RUNTIME_READY/);
  });
}

test('startup task installer uses stable PowerShell 7 and a limited interactive logon task', () => {
  run(`
 $registered=$null
 $env:ProgramFiles='C:\\Program Files'
 $env:LOCALAPPDATA='C:\\LocalData'
 function Test-Path { param($LiteralPath,$PathType) return $LiteralPath -ceq 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' }
 function Get-Command { throw 'UNSTABLE_PWSH_LOOKUP_FORBIDDEN' }
 function New-ScheduledTaskAction { param($Execute,$Argument,$WorkingDirectory) [pscustomobject]@{Execute=$Execute;Arguments=$Argument;WorkingDirectory=$WorkingDirectory} }
 function New-ScheduledTaskTrigger { param([switch]$AtLogOn,$User) [pscustomobject]@{User=$User;AtLogOn=$AtLogOn} }
 function New-ScheduledTaskSettingsSet { param($MultipleInstances,[switch]$StartWhenAvailable,[switch]$AllowStartIfOnBatteries,[switch]$DontStopIfGoingOnBatteries,$ExecutionTimeLimit) [pscustomobject]@{MultipleInstances=$MultipleInstances;StartWhenAvailable=$StartWhenAvailable;ExecutionTimeLimit=$ExecutionTimeLimit} }
 function New-ScheduledTaskPrincipal { param($UserId,$LogonType,$RunLevel) [pscustomobject]@{UserId=$UserId;LogonType=$LogonType;RunLevel=$RunLevel} }
 function Register-ScheduledTask { param($TaskName,$Action,$Trigger,$Settings,$Principal,[switch]$Force) $script:registered=[pscustomobject]@{TaskName=$TaskName;Actions=@($Action);Trigger=$Trigger;Settings=$Settings;Principal=$Principal};return $script:registered }
 function Get-ScheduledTask { param($TaskName) return $script:registered }
 Install-RuntimeStartupTask
 if($script:registered.TaskName -cne 'LEAF Local Chat Startup' -or $script:registered.Principal.RunLevel -cne 'Limited' -or $script:registered.Principal.LogonType -cne 'Interactive'){throw 'TASK_PRIVILEGE_OR_IDENTITY_INVALID'}
 if($script:registered.Settings.MultipleInstances -cne 'IgnoreNew' -or -not $script:registered.Settings.StartWhenAvailable -or $script:registered.Settings.ExecutionTimeLimit -ne [TimeSpan]::FromMinutes(45)){throw 'TASK_SETTINGS_INVALID'}
 if($script:registered.Actions.Count -ne 1 -or $script:registered.Actions[0].Execute -cne 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' -or $script:registered.Actions[0].Arguments -notmatch '-FromStartupTask' -or $script:registered.Actions[0].WorkingDirectory -cne $repoRoot){throw 'TASK_ACTION_INVALID'}
`);
});

test('startup task refuses installation without stable PowerShell 7', () => {
  run(`
 $env:ProgramFiles='C:\\NoPowerShell'
 $env:LOCALAPPDATA='C:\\NoStablePowerShell'
 function Test-Path { return $false }
 function Register-ScheduledTask { throw 'TASK_REGISTERED_WITHOUT_STABLE_RUNTIME' }
 try { Install-RuntimeStartupTask; throw 'UNEXPECTED_SUCCESS' } catch { if ($_.Exception.Message -cne 'RUNTIME_STABLE_POWERSHELL_7_REQUIRED') { throw } }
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
function New-RuntimeStartupPlan { param($Release) $script:plan=[pscustomobject]@{Mode='new-install';PriorIds=@();BaselineIds=@();ComposeBaselineIds=$null;InvocationContainerIds=@();InvocationCreatedContainerIds=@()};return $script:plan }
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

test('failed Compose up snapshots partial creation before containing the failed feature', () => {
  run(`
$script:events=@();$script:inventory=@();$script:baselineCalls=0;$script:plan=$null
function Enter-RuntimeUpdateLock { $script:runtimeUpdateLock=[pscustomobject]@{held=$true};$script:events+='lock' }
function Exit-RuntimeUpdateLock { $script:runtimeUpdateLock=$null;$script:events+='unlock' }
function Test-RuntimePrerequisites { @{logRoot=$repoRoot;volumes=@('mongo','config','postgres')} }
function New-RuntimeStartupPlan { param($Release) $script:plan=[pscustomobject]@{Mode='new-install';PriorIds=@();BaselineIds=@();ComposeBaselineIds=$null;InvocationContainerIds=@();InvocationCreatedContainerIds=@()};return $script:plan }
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
function Stop-RuntimeFailedFeature {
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

test('failed Compose up with zero containers permits only a verified no-op containment', () => {
  run(`
$script:inventory=@();$script:plan=$null
function Enter-RuntimeUpdateLock { $script:runtimeUpdateLock=[pscustomobject]@{held=$true} }
function Exit-RuntimeUpdateLock { $script:runtimeUpdateLock=$null }
function Test-RuntimePrerequisites { @{logRoot=$repoRoot;volumes=@('mongo','config','postgres')} }
function New-RuntimeStartupPlan { param($Release) $script:plan=[pscustomobject]@{Mode='new-install';PriorIds=@();BaselineIds=@();ComposeBaselineIds=$null;InvocationContainerIds=@();InvocationCreatedContainerIds=@()};return $script:plan }
function Assert-RuntimeStartupBaseline { param($Plan,$PreservedVolumes) return @() }
function Get-RuntimeProjectContainers { return $script:inventory }
function Record-RuntimeHostCapacity { }
function Invoke-RuntimeStorage { }
function Test-Path { return $true }
function Invoke-Compose { param($Arguments,$TimeoutSeconds) if($Arguments[0] -ceq 'ps'){return ''};if($Arguments[0] -ceq 'up'){throw 'RUNTIME_COMMAND_FAILED'};throw 'UNEXPECTED_COMPOSE_COMMAND' }
function Stop-RuntimeFailedFeature { param($Plan,$Release) if($Plan.InvocationSnapshotVerified -ne $true -or $Plan.InvocationContainerIds.Count -ne 0 -or $Plan.InvocationCreatedContainerIds.Count -ne 0){throw 'UNVERIFIED_EMPTY_SNAPSHOT_ACCEPTED'} }
function Add-Content { }
try{Start-NativeRuntime;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_START_FAILED'){throw}}
`);
});

test('failed Compose inventory ownership mismatch blocks failure containment', () => {
  run(`
$script:inventory=@();$script:containmentCalls=0;$script:plan=$null
function Enter-RuntimeUpdateLock { $script:runtimeUpdateLock=[pscustomobject]@{held=$true} }
function Exit-RuntimeUpdateLock { $script:runtimeUpdateLock=$null }
function Test-RuntimePrerequisites { @{logRoot=$repoRoot;volumes=@('mongo','config','postgres')} }
function New-RuntimeStartupPlan { param($Release) $script:plan=[pscustomobject]@{Mode='new-install';PriorIds=@();BaselineIds=@();ComposeBaselineIds=$null;InvocationContainerIds=@();InvocationCreatedContainerIds=@()};return $script:plan }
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
function Stop-RuntimeFailedFeature { $script:containmentCalls++ }
function Add-Content { }
try{Start-NativeRuntime;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_START_FAILED_CONTAINMENT_FAILED'){throw}}
if($script:containmentCalls -ne 0 -or $script:plan.InvocationSnapshotVerified -eq $true){throw 'AMBIGUOUS_INVENTORY_REACHED_ROLLBACK'}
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
  if($Arguments.Count -eq 8 -and ($Arguments[0..4] -join ',') -ceq 'container,ls,--all,--no-trunc,--filter' -and
     $Arguments[5] -cmatch '^volume=(.+)$' -and ($Arguments[6..7] -join ',') -ceq '--format,{{.ID}}') {
    $volume=$Matches[1]
    if($script:missingVolume -ceq $volume){return ''}
    return (($script:state.Values | Where-Object {
      @($_.Mounts | Where-Object { $_.Type -ceq 'volume' -and $_.Name -ceq $volume }).Count -gt 0
    } | ForEach-Object Id) -join "\n")
  }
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
if(@($script:commands | Where-Object { $_ -ceq 'container,ls,--all,--no-trunc,--filter,volume=preserved-mongo-data,--format,{{.ID}}' }).Count -ne 1){throw 'MONGO_VOLUME_INVENTORY_NOT_USED'}
if($script:state[$externalId].Running){throw 'EXTERNAL_CONTAINER_WAS_STOPPED'}
[void]$script:state.Remove($externalId)
$script:commands=@()
$postgresExternalId='8'*64
$script:state[$postgresExternalId]=[pscustomobject]@{Id=$postgresExternalId;Created='2026-10-15T00:00:00Z';StartedAt='';Image=('sha256:'+('8'*64));ImageRef='foreign:worker';Mounts=@([pscustomobject]@{Type='volume';Name='preserved-postgres-data';Destination='/data';RW=$true});Running=$false;Status='exited';Project='foreign';Service='worker';ConfigFiles='D:\foreign\compose.yaml';WorkingDir='D:\foreign';Command=@();Entrypoint=@();Mode=''}
try{Stop-CooperativeNativeRuntime;throw 'SHARED_POSTGRES_VOLUME_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_PRESERVED_VOLUME_SHARED'){throw}}
if($script:stops.Count -ne 0 -or $script:complete -ne 0){throw 'SHARED_POSTGRES_VOLUME_REACHED_STOP'}
if(@($script:commands | Where-Object { $_ -ceq 'container,ls,--all,--no-trunc,--filter,volume=preserved-postgres-data,--format,{{.ID}}' }).Count -ne 1){throw 'POSTGRES_VOLUME_INVENTORY_NOT_USED'}
if($script:state[$postgresExternalId].Running){throw 'EXTERNAL_POSTGRES_CONTAINER_WAS_STOPPED'}
[void]$script:state.Remove($postgresExternalId)
$script:missingVolume='preserved-mongo-config'
try{Stop-CooperativeNativeRuntime;throw 'MISSING_OWNER_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_INVENTORY_CHANGED'){throw}}
if($script:stops.Count -ne 0 -or $script:complete -ne 0){throw 'MISSING_OWNER_REACHED_STOP'}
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
if($script:composeCalls.Count -ne 1 -or $script:composeCalls[0] -notcontains $voiceComposeFile -or $script:composeArgs -contains $voiceComposeFile){throw 'VOICE_OVERLAY_NOT_RENDERED_OR_LEAKED'}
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

test('legacy 987e proof requires exact source, reviewed API-only plan and current artifact bytes', () => {
  run(`
$fixture=Join-Path 'D:\\LIN_RD\\_records\\LibreChat' ('legacy-proof-fixture-'+[guid]::NewGuid().ToString('N'))
$runtimeRoot=Join-Path $fixture 'runtime'
$private=Join-Path $runtimeRoot 'private'
[void][IO.Directory]::CreateDirectory($private)
$releaseFile=Join-Path $private 'release.env'
$paths=@($releaseFile,(Join-Path $private 'legacy-987e-rollback.env'),(Join-Path $private 'legacy-987e-backup-plan.json'))
$approvalPath=Join-Path $private 'legacy-987e-stop-approval.json'
$proofPath=Join-Path $private 'cooperative-stop-proof.json'
$receiptPath=Join-Path $fixture 'receipt.json'
function Digest($p){(Get-FileHash -LiteralPath $p).Hash.ToLowerInvariant()}
function Assert-RuntimeReleaseProtection($p){if(-not [IO.File]::Exists($p)){throw 'MISSING_FIXTURE_FILE'}}
$api=[pscustomobject]@{Id=('a'*64);Image='sha256:987e90654a840f5eefdc18efe11377837707ea6302274dca3e6f823d95d3606b';Created='creation';StartedAt='start'}
$revision='c4d1097bfbdb366afb4053d0bfb3532436ebefca'
$lf='4e38f130d31bf854ec87864608019274b32855cd7ca2c46cc4145a4c14faa6d0'
$raw='46e92fc4864805cd2cc2142a7053d38b9cc379cdae843735c469289580ee42ca'
$main='963e32be459013b181b93cc350ae96dc07b750088b4bd3e2f256e02cdfc1b38e'
$chunk='a80c5ff229d9a33c2e0dae160e0082da1b635087a090a8c5852c1758ab8552db'
$receipt=@{result='passed';imageId=$api.Image;sourceRevision=$revision;shutdownGitBlobSha256=$lf;evidenceManifestSha256='587f2eca51e9e5fa0a2b536746820895694e1b18f5512380d9d5e6a39632e7de';entrypoint='api/server/index.js';mode='cooperative';signalTarget='api/server/index.js';signalChainVerified=$true;stopResult='normal-exit-no-force';signal='SIGTERM';shutdownSourceBytesSha256=$raw;shutdownSourceMapContentSha256=$raw;runtimeBundleSha256=$main;runtimeShutdownChunkSha256=$chunk;networkInternal=$true;publishedPorts=0;productionConfig=$false;whatsappEnabled=$false;apiExitCode=0;apiOomKilled=$false;forcedKill=$false;fullReadinessVerified=$true;healthHttpStatus=200;restartHealthHttpStatus=200;apiId=('f'*64);restartContainerId=('f'*64)}
$script:inspected=@{Id=$api.Image;Revision=$revision;Feature='v1';SourceGitBlobSHA256=''}
$script:liveHashes=@(
  "$raw  /app/packages/api/src/app/shutdown.ts"
  "$main  /app/packages/api/dist/index.cjs"
  "$chunk  /app/packages/api/dist/safeException-Bh14F7l7.cjs"
  "3af9031c204dd38dde474f43c583b01fe3c6f9ea845ed7add17282d326b03876  /app/packages/api/dist/safeException-Bh14F7l7.cjs.map"
) -join [Environment]::NewLine
function Invoke-CooperativeDockerCommand($arguments){
  if($arguments[0] -ceq 'image'){return $script:inspected|ConvertTo-Json -Compress}
  if($arguments[0] -ceq 'exec' -and $arguments[1] -ceq $api.Id -and $arguments[2] -ceq 'sha256sum'){return $script:liveHashes}
  throw 'UNEXPECTED_DOCKER_MUTATION'
}
function Write-FixtureProof {
  [IO.File]::WriteAllText($receiptPath,($receipt|ConvertTo-Json -Compress))
  [IO.File]::WriteAllText($proofPath,(@{imageId=$api.Image;sourceRevision=$revision;shutdownGitBlobSha256=$lf;receiptPath=$receiptPath;receiptSha256=(Digest $receiptPath)}|ConvertTo-Json -Compress))
  $approval.receiptSha256=Digest $receiptPath
  [IO.File]::WriteAllText($approvalPath,($approval|ConvertTo-Json -Compress))
  return Digest $approvalPath
}
function Assert-Rejected([string]$expected,[scriptblock]$action){
  try{& $action;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne $expected){throw}}
}
try {
  foreach($file in $paths){[IO.File]::WriteAllText($file,'synthetic-only')}
  $approval=@{operationId=('d'*32);scope='stop-api-only';imageId=$api.Image;containerId=$api.Id;createdAt=$api.Created;startedAt=$api.StartedAt;expiresUnixSeconds=[DateTimeOffset]::UtcNow.AddMinutes(1).ToUnixTimeSeconds();releaseSha256=(Digest $releaseFile);backupPlanSha256=(Digest $paths[2])}
  $sha=Write-FixtureProof
  Assert-Rejected 'RUNTIME_STOP_COOPERATIVE_IMAGE_PROOF_REQUIRED' {Assert-CooperativeStopImageProof $api}
  if((Assert-CooperativeStopImageProof $api -LegacyApprovalHash $sha).operationId -cne $approval.operationId){throw 'LEGACY_APPROVAL_NOT_RETURNED'}
  Assert-Rejected 'RUNTIME_STOP_LEGACY_APPROVAL_HASH_MISMATCH' {Assert-CooperativeStopImageProof $api -LegacyApprovalHash ('b'*64)}
  $script:inspected.SourceGitBlobSHA256=$lf
  Assert-CooperativeStopImageProof $api
  Assert-Rejected 'RUNTIME_STOP_LEGACY_EVIDENCE_INVALID' {Assert-CooperativeStopImageProof $api -LegacyApprovalHash $sha}
  $script:inspected.SourceGitBlobSHA256=''
  $receipt.forcedKill=$true
  $sha=Write-FixtureProof
  Assert-Rejected 'RUNTIME_STOP_LEGACY_EVIDENCE_INVALID' {Assert-CooperativeStopImageProof $api -LegacyApprovalHash $sha}
  $receipt.forcedKill=$false
  $approval.expiresUnixSeconds=0
  $sha=Write-FixtureProof
  Assert-Rejected 'RUNTIME_STOP_LEGACY_APPROVAL_INVALID' {Assert-CooperativeStopImageProof $api -LegacyApprovalHash $sha}
  $approval.expiresUnixSeconds=[DateTimeOffset]::UtcNow.AddMinutes(1).ToUnixTimeSeconds()
  $sha=Write-FixtureProof
  $api.StartedAt='changed'
  Assert-Rejected 'RUNTIME_STOP_LEGACY_APPROVAL_INVALID' {Assert-CooperativeStopImageProof $api -LegacyApprovalHash $sha}
  $api.StartedAt='start'
  $script:liveHashes+='changed'
  Assert-Rejected 'RUNTIME_STOP_LEGACY_CONTENT_CHANGED' {Assert-CooperativeStopImageProof $api -LegacyApprovalHash $sha}
  [IO.File]::WriteAllText($paths[2],'changed plan')
  Assert-Rejected 'RUNTIME_STOP_LEGACY_PLAN_CHANGED' {Assert-CooperativeStopImageProof $api -LegacyApprovalHash $sha}
} finally {
  foreach($file in @($paths)+@($proofPath,$approvalPath,$receiptPath)){[IO.File]::Delete($file)}
  foreach($folder in @($private,$runtimeRoot,$fixture)){[IO.Directory]::Delete($folder)}
}
`);
});

test('legacy 987e consumes approval before SIGTERM and rejects reuse or broader scope', () => {
  run(
    cooperativeFixture +
      `
$fixture=Join-Path ([IO.Path]::GetTempPath()) ('legacy-stop-once-'+[guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($fixture)
$operationId='d'*32
$marker=Join-Path $fixture ('legacy-987e-'+$operationId+'.used')
function New-CooperativeStopSession {return [ordered]@{id='fixture';root=$fixture;marker=(Join-Path $fixture 'active.json');targets=@();commands=@();state='preflight'}}
function Assert-CooperativeStopImageProof {param($Api,$LegacyApprovalHash) if($Api.Service -cne 'api' -or $LegacyApprovalHash -cne ('e'*64)){throw 'BAD_LEGACY_TARGET'};return @{operationId=$operationId}}
function New-CooperativeStopFileStream {param($Path) if($Path -cne $marker -or $script:stops.Count){throw 'MARKER_NOT_BEFORE_SIGNAL'};return [IO.File]::Open($Path,[IO.FileMode]::CreateNew)}
try {
  try{Stop-CooperativeNativeRuntime -Services @('api','web') -LegacyApprovalHash ('e'*64);throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_LEGACY_SCOPE_INVALID'){throw}}
  $apiFixture=$script:state.Values|Where-Object Service -CEQ 'api'
$actualTarget=@(Get-CooperativeStopRecords @($apiFixture.Id))[0]
  $staleTarget=[pscustomobject]@{Id=$actualTarget.Id;Created=$actualTarget.Created;StartedAt='stale';Service='api';Image=$actualTarget.Image}
  try{Stop-CooperativeNativeRuntime -Services @('api') -ExpectedTargets @($staleTarget) -LegacyApprovalHash ('e'*64);throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_EXPECTED_IDENTITY_CHANGED'){throw}}
  if($script:stops.Count -or [IO.File]::Exists($marker)){throw 'STALE_IDENTITY_CONSUMED_APPROVAL'}
  Stop-CooperativeNativeRuntime -Services @('api') -ExpectedTargets @($actualTarget) -LegacyApprovalHash ('e'*64)
  if(-not [IO.File]::Exists($marker) -or ($script:stops -join ',') -cne 'api'){throw 'LEGACY_STOP_NOT_EXACT'}
  $apiRecord=$script:state.Values|Where-Object Service -CEQ 'api'
  $apiRecord.Running=$true
  $apiRecord.Status='running'
  try{Stop-CooperativeNativeRuntime -Services @('api') -LegacyApprovalHash ('e'*64);throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_LEGACY_APPROVAL_USED'){throw}}
  if($script:stops.Count -ne 1){throw 'LEGACY_APPROVAL_REUSED'}
} finally {
  [IO.File]::Delete($marker)
  [IO.Directory]::Delete($fixture)
}
`,
  );
});

test('cooperative stop validates each known Compose group and rejects drift in non-targets', () => {
  run(
    cooperativeFixture +
      `
$voiceComposeFile=Join-Path $runtimeRoot 'voice-compose.yaml'
foreach($record in $script:state.Values){
  if($record.Service -cin @('web','mongodb','leaf-postgres')){$record.ConfigFiles=$composeFile+','+$voiceComposeFile}
}
$api=$script:state.Values|Where-Object Service -CEQ 'api'
$postgres=$script:state.Values|Where-Object Service -CEQ 'leaf-postgres'
$originalName=$postgres.Mounts[0].Name
$postgres.Mounts[0].Name='foreign-volume'
try{Stop-CooperativeNativeRuntime -Services @('api');throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_MOUNT_MISMATCH'){throw}}
if($script:stops.Count){throw 'STOPPED_AFTER_FOREIGN_VOLUME'}
$postgres.Mounts[0].Name=$originalName
$known=$postgres.ConfigFiles
$postgres.ConfigFiles=$composeFile+','+(Join-Path $runtimeRoot 'unreviewed.yaml')
try{Stop-CooperativeNativeRuntime -Services @('api');throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_TARGET_NOT_OWNED'){throw}}
if($script:stops.Count){throw 'STOPPED_AFTER_UNKNOWN_PROFILE'}
$postgres.ConfigFiles=$known
$api.Mounts+=@([pscustomobject]@{Type='bind';Source='D:\\owned\\voice-ca.crt';Destination='/opt/voice-control/ca.crt';RW=$false})
try{Stop-CooperativeNativeRuntime -Services @('api');throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_MOUNT_MISMATCH'){throw}}
if($script:stops.Count){throw 'STOPPED_AFTER_API_PROFILE_DRIFT'}
$api.Mounts=@($api.Mounts[0])
$script:composeCalls=@()
Stop-CooperativeNativeRuntime -Services @('api')
if($script:composeCalls.Count -ne 2 -or $script:composeCalls[0] -contains $voiceComposeFile -or
   $script:composeCalls[1] -notcontains $voiceComposeFile -or ($script:stops -join ',') -cne 'api'){
  throw 'MIXED_OWNERSHIP_OR_STOP_SCOPE_WRONG'
}
`,
  );
});

test('candidate reproduces required three-file API identity acceptance', () => {
  run(`
$ApiImage='sha256:' + ('a'*64)
$onlyOfficeComposeFile=Join-Path $runtimeRoot 'private/onlyoffice-local-override.yaml'
$overlay=$onlyOfficeComposeFile
$triple=@($composeFile,$voiceComposeFile,$overlay) -join ','
if(-not (Test-RuntimeKnownComposeFileSet $triple)){throw 'KNOWN_THREE_FILE_SET_REJECTED'}
`);
});

test('candidate allows only the exact API overlay while rejecting foreign paths and other services', () => {
  run(`
$onlyOfficeComposeFile=Join-Path $runtimeRoot 'private/onlyoffice-local-override.yaml'
$ApiImage='sha256:' + ('a'*64)
$base=[IO.Path]::GetFullPath($composeFile);$voice=[IO.Path]::GetFullPath($voiceComposeFile);$overlay=[IO.Path]::GetFullPath($onlyOfficeComposeFile)
$known="$base,$voice,$overlay";$foreign="$base,$voice,$runtimeRoot/private/foreign.yaml"
if(-not (Test-RuntimeServiceComposeFileSet $known 'api')){throw 'KNOWN_API_REJECTED'}
if(Test-RuntimeServiceComposeFileSet $known 'web'){throw 'OVERLAY_NON_API_ACCEPTED'}
if(Test-RuntimeServiceComposeFileSet $foreign 'api'){throw 'FOREIGN_OVERLAY_ACCEPTED'}
$ApiImage=$null
if(Test-RuntimeServiceComposeFileSet $known 'api'){throw 'OVERLAY_NORMAL_START_ACCEPTED'}
`);
});

test('candidate API activation preserves exact existing ONLYOFFICE overlay and fails when voice overlay is unavailable', () => {
  run(`
$ApiImage='sha256:' + ('a'*64);$onlyOfficeComposeFile=Join-Path $runtimeRoot 'private/onlyoffice-local-override.yaml'
$script:events=@();$script:composeArgs=@('compose','--file',$composeFile,'--file',$voiceComposeFile)
$triple=@($composeFile,$voiceComposeFile,$onlyOfficeComposeFile) -join ','
function Get-RuntimeProjectContainers { return @([pscustomobject]@{Project='riverchat';Service='api';ConfigFiles=$triple}) }
function Assert-RuntimePathChain { param($Path) $script:events+='path' }
function Assert-RuntimeReleaseProtection { param($Path) $script:events+='acl' }
Add-RuntimeApiOnlyOfficeOverlay ([pscustomobject]@{Enabled=$true})
if(($script:composeArgs[-1] -cne $onlyOfficeComposeFile) -or (($script:events -join ',') -cne 'path,acl')){throw 'OVERLAY_NOT_PRESERVED'}
$script:composeArgs=@('compose','--file',$composeFile)
try{Add-RuntimeApiOnlyOfficeOverlay ([pscustomobject]@{Enabled=$false});throw 'MISSING_VOICE_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_EXISTING_VOICE_OVERLAY_UNAVAILABLE'){throw}}
if($script:composeArgs -ccontains $onlyOfficeComposeFile){throw 'OVERLAY_ADDED_AFTER_FAILURE'}
$ApiImage=$null;$script:events=@();Add-RuntimeApiOnlyOfficeOverlay ([pscustomobject]@{Enabled=$true})
if($script:events.Count){throw 'NORMAL_START_CHANGED'}
`);
});

test('candidate preserves mixed pre-existing service identity only for reviewed API-only baseline', () => {
 run(`
$ApiImage='sha256:' + ('a'*64);$onlyOfficeComposeFile=Join-Path $runtimeRoot 'private/onlyoffice-local-override.yaml';$base=[IO.Path]::GetFullPath($composeFile);$voice=[IO.Path]::GetFullPath($voiceComposeFile);$overlay=[IO.Path]::GetFullPath($onlyOfficeComposeFile)
$records=@();$i=0
foreach($service in @('api','web','admin-panel','mongodb','leaf-postgres')){$i++;$files=if($service -ceq 'api'){"$base,$voice,$overlay"}elseif($service -ceq 'admin-panel'){$base}else{"$base,$voice"};$id=([string][char]([int][char]'a'+$i-1))*64;$records+=,[pscustomobject]@{Id=$id;Created='created';StartedAt='started';Project='riverchat';Service=$service;ConfigFiles=$files;WorkingDir=[IO.Path]::GetFullPath($runtimeRoot);Mounts=@();Image='img';ImageRef='ref';Running=$true;Status='running'}}
$plan=[pscustomobject]@{ComposeProject='riverchat';ComposeWorkingDir=[IO.Path]::GetFullPath($runtimeRoot);ComposeConfigFiles=@($base,$voice,$overlay);ComposeBaselineRecords=$records}
$r=@(Assert-RuntimeLockedComposeInventory $records $plan @());if($r.Count -ne 5){throw 'MIXED_BASELINE_REJECTED'}
$bad=@($records|ForEach-Object{$_.PSObject.Copy()});$bad[1].ConfigFiles="$base,$voice,$overlay"
try{Assert-RuntimeLockedComposeInventory $bad $plan @();throw 'NON_API_OVERLAY_ACCEPTED'}catch{if($_.Exception.Message -ne 'RUNTIME_CONTAINER_OWNERSHIP_INVALID'){throw}}
`);
});

test('candidate blocks mismatched or missing rendered API image before Compose mutation', () => {
 run(`
$ApiImage='sha256:' + ('a'*64);$expected=[pscustomobject]@{services=[pscustomobject]@{api=[pscustomobject]@{image=$ApiImage}}};Assert-RuntimeApiRenderedImage $expected
$wrong=[pscustomobject]@{services=[pscustomobject]@{api=[pscustomobject]@{image='old-image'}}}
try{Assert-RuntimeApiRenderedImage $wrong;throw 'WRONG_IMAGE_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_API_RENDERED_IMAGE_MISMATCH'){throw}}
$missing=[pscustomobject]@{services=[pscustomobject]@{api=[pscustomobject]@{}}}
try{Assert-RuntimeApiRenderedImage $missing;throw 'MISSING_IMAGE_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_API_RENDERED_IMAGE_MISMATCH'){throw}}
$ApiImage=$null;Assert-RuntimeApiRenderedImage $wrong
`);
 const src=readFileSync(helper,'utf8');const prereq=src.slice(src.indexOf('function Test-RuntimePrerequisites {'),src.indexOf('function Get-RuntimeDockerRemainingMilliseconds'));
 assert.ok(prereq.includes('Assert-RuntimeApiRenderedImage $renderedConfiguration'));
 const start=src.slice(src.indexOf('function Start-NativeRuntime {'));
 assert.ok(start.indexOf('$release = Test-RuntimePrerequisites') < start.indexOf('Invoke-RuntimeComposeMutation'));
});

test('candidate API-only failure containment accepts triple ownership and stops only the new API', () => {
 run(`
$ApiImage='sha256:' + ('a'*64);$onlyOfficeComposeFile=Join-Path $runtimeRoot 'private/onlyoffice-local-override.yaml';$base=[IO.Path]::GetFullPath($composeFile);$voice=[IO.Path]::GetFullPath($voiceComposeFile);$overlay=[IO.Path]::GetFullPath($onlyOfficeComposeFile)
$records=@();$i=0;foreach($service in @('api','web','admin-panel','mongodb','leaf-postgres')){$i++;$files=if($service -ceq 'api'){"$base,$voice,$overlay"}elseif($service -ceq 'admin-panel'){$base}else{"$base,$voice"};$id=([string][char]([int][char]'a'+$i-1))*64;$records+=,[pscustomobject]@{Id=$id;Created='created';StartedAt='started';Project='riverchat';Service=$service;ConfigFiles=$files;WorkingDir=[IO.Path]::GetFullPath($runtimeRoot);Mounts=@();Image='img';ImageRef='ref';Running=$true;Status='running'}}
$old=@($records|ForEach-Object{$_.PSObject.Copy()});$old[0].Id=('f'*64)
$plan=[pscustomobject]@{ApiOnlyActivation=$true;ComposeProject='riverchat';ComposeWorkingDir=[IO.Path]::GetFullPath($runtimeRoot);ComposeConfigFiles=@($base,$voice,$overlay);ComposeBaselineRecords=$old;InvocationSnapshotVerified=$true;InvocationRecords=$records;InvocationContainerIds=@($records|ForEach-Object Id)}
$script:stops=@();function Get-RuntimeProjectContainers { return $records };function Get-CooperativeStopRecords { param($Ids) return @($records|Where-Object Id -CEQ $Ids[0]) }
function Stop-CooperativeNativeRuntime { param($Services,$ExpectedTargets) $script:stops+=@($Services);$ExpectedTargets[0].Running=$false }
function Assert-CooperativeStopCleanExit { }
$result=Stop-RuntimeFailedFeature $plan ([pscustomobject]@{volumes=@()}) 'api-health'
if($result -cne 'stopped' -or ($script:stops -join ',') -cne 'api'){throw 'WRONG_FAILURE_CONTAINMENT'}
`, {realContainment:true});
});

test('candidate ordinary Stop accepts exact three-file API and preserves other services', () => {
 run(cooperativeFixture + `
$Stop=$true;$ApiImage=$null;$StopServices=@('api');$onlyOfficeComposeFile=Join-Path $runtimeRoot 'private/onlyoffice-local-override.yaml'
foreach($record in $script:state.Values){if($record.Service -ceq 'api'){$record.ConfigFiles=@($composeFile,$voiceComposeFile,$onlyOfficeComposeFile) -join ','}elseif($record.Service -cin @('web','mongodb','leaf-postgres')){$record.ConfigFiles=@($composeFile,$voiceComposeFile) -join ','}}
Start-NativeRuntime
if(($script:stops -join ',') -cne 'api' -or $script:complete -ne 1){throw 'TRIPLE_STOP_SCOPE_FAILED'}
foreach($record in $script:state.Values){if($record.Service -cne 'api' -and -not $record.Running){throw 'OTHER_SERVICE_STOPPED'}}
`);
});

test('candidate ordinary Stop rejects foreign overlay and triple non-API before stopping', () => {
 run(cooperativeFixture + `
$Stop=$true;$ApiImage=$null;$StopServices=@('api');$onlyOfficeComposeFile=Join-Path $runtimeRoot 'private/onlyoffice-local-override.yaml'
$api=$script:state.Values|Where-Object Service -CEQ 'api';$web=$script:state.Values|Where-Object Service -CEQ 'web'
$api.ConfigFiles=@($composeFile,$voiceComposeFile,(Join-Path $runtimeRoot 'private/foreign.yaml')) -join ','
try{Start-NativeRuntime;throw 'FOREIGN_STOP_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_TARGET_NOT_OWNED'){throw}}
if($script:stops.Count){throw 'FOREIGN_STOP_MUTATION'}
$api.ConfigFiles=@($composeFile,$voiceComposeFile,$onlyOfficeComposeFile) -join ',';$web.ConfigFiles=$api.ConfigFiles
try{Start-NativeRuntime;throw 'NON_API_TRIPLE_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_TARGET_NOT_OWNED'){throw}}
if($script:stops.Count){throw 'NON_API_STOP_MUTATION'}
`);
});
