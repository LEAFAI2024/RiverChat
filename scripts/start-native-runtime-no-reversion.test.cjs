const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const helper = join(__dirname, 'start-native-runtime.ps1');

function run(body) {
  const text = `
$ErrorActionPreference='Stop';Set-StrictMode -Version Latest
$tokens=$null;$errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile('${helper.replaceAll("'", "''")}',[ref]$tokens,[ref]$errors)
if($errors.Count){throw 'PARSE_FAILED'}
foreach($fn in $ast.FindAll({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst]},$false)){. ([scriptblock]::Create($fn.Extent.Text))}
$runtimeRoot='D:/runtime-unit-fixture';$composeFile='D:/runtime-unit-fixture/compose.yaml';$voiceComposeFile='D:/runtime-unit-fixture/voice-compose.yaml'
$script:reportedRuntimePhase=$null
$script:runtimeUpdateLock=[pscustomobject]@{held=$true}
$script:stops=@();$script:inventory=@();$script:cooperative=@{}
function Assert-RuntimeLockedComposeInventory {param($Inventory,$Plan,$PreservedVolumes)return $Inventory}
function Assert-CooperativeStopOwnership {param($Record)if($Record.Project -cne 'riverchat'){throw 'FOREIGN_OWNER'}}
function Get-RuntimeProjectContainers {return $script:inventory}
function Get-CooperativeStopRecords {param($Ids)return @($Ids|ForEach-Object {$script:cooperative[$_]})}
function Stop-CooperativeNativeRuntime {param($Services)$script:stops+=@($Services);foreach($r in $script:cooperative.Values){if($r.Service -cin $Services){$r.Running=$false;$r.Status='exited';$r.ExitCode=0}}}
function New-Fixture([bool]$ApiOnly=$true){
 $script:stops=@();$script:inventory=@();$script:cooperative=@{};$i=0
 foreach($name in @('api','web','admin-panel','mongodb','leaf-postgres')){
   $i++;$id=([string]$i)*64
   $r=[pscustomobject]@{Id=$id;Created='created';StartedAt='started';Service=$name;Image=('sha256:'+([string]$i)*64);ImageRef=('unit/'+$name+'@sha256:'+([string]$i)*64);Running=$true;Status='running';ExitCode=0;OOMKilled=$false;Error='';Project='riverchat'}
   $script:inventory+=,$r;$script:cooperative[$id]=$r
 }
 return [pscustomobject]@{ApiOnlyActivation=$ApiOnly;InvocationSnapshotVerified=$true;InvocationContainerIds=@($script:inventory.Id);InvocationRecords=@($script:inventory|ForEach-Object {$_.PSObject.Copy()});ComposeBaselineRecords=@()}
}
$release=[pscustomobject]@{volumes=@('mongo','config','postgres')}
${body}
exit 0
`;
  const result = spawnSync(
    'pwsh.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(text, 'utf16le').toString('base64'),
    ],
    { encoding: 'utf8', timeout: 15000, windowsHide: true },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr + result.stdout);
}

test('forward-only startup plan validates existing ownership without looking for older backups or images', () => {
  run(`
$script:inventory=@([pscustomobject]@{Id=('a'*64);Project='riverchat';Service='api';Mounts=@()})
function Assert-RuntimeReleaseProtection {param($Path)}
function Get-RuntimeFileHash {param($Path)return ('b'*64)}
function Assert-RuntimeProjectContainers {param($Records,$PreservedVolumes,[switch]$RequireFullServiceSet)if(-not $RequireFullServiceSet){throw 'FULL_OWNERSHIP_CHECK_MISSING'};return $Records}
function Invoke-BoundedCommand {throw 'OLD_IMAGE_QUERY_FORBIDDEN'}
function Get-ChildItem {throw 'OLD_BACKUP_LOOKUP_FORBIDDEN'}
$plan=New-RuntimeStartupPlan $release
if($plan.Mode -cne 'existing-runtime' -or $plan.TargetHash -cne ('b'*64) -or $plan.PriorIds.Count -ne 1){throw 'INVALID_PLAN'}
if($plan.PSObject.Properties.Name -match 'Backup|PriorHash|PriorApiImage'){throw 'OLD_VERSION_PLAN_REMAINS'}
`);
});

test('forward-only startup plan still rejects foreign writers to a preserved volume', () => {
  run(`
$script:inventory=@([pscustomobject]@{Id=('a'*64);Project='foreign';Mounts=@([pscustomobject]@{Type='volume';Name='mongo'})})
function Assert-RuntimeReleaseProtection {param($Path)}
function Get-RuntimeFileHash {param($Path)return ('b'*64)}
try{New-RuntimeStartupPlan $release;throw 'FOREIGN_VOLUME_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_PRESERVED_VOLUME_IN_USE'){throw}}
`);
});

test('API pin stays selected without a retained backup when subsequent preflight fails', () => {
  const {
    mkdtempSync,
    writeFileSync,
    readFileSync,
    readdirSync,
    unlinkSync,
    rmdirSync,
  } = require('node:fs');
  const { tmpdir } = require('node:os');
  const { createHash } = require('node:crypto');
  const root = mkdtempSync(join(tmpdir(), 'runtime-forward-pin-unit-'));
  const prior = `RIVERCHAT_IMAGE='sha256:${'a'.repeat(64)}'\r\nSECRET='unit-only'\r\n`;
  const selected = `sha256:${'b'.repeat(64)}`;
  const file = join(root, 'release.env');
  const proxy = join(root, 'update-proxy.ps1');
  const quote = (value) => value.replaceAll("'", "''");
  writeFileSync(file, prior);
  writeFileSync(
    proxy,
    `
. '${quote(join(__dirname, 'update-runtime-image.ps1'))}'
function Assert-ReleaseImage {param($Reference)return $Reference}
function Assert-ReleaseAcl {param($Path,[switch]$Directory)}
$privateRoot='${quote(root)}'
`,
  );
  try {
    run(`
$CheckOnly=$false;$Stop=$false;$InstallStartupTask=$false;$FromStartupTask=$false;$StopServices=$null;$LegacyStopApprovalSha256=$null;$script:stopServicesSpecified=$false
$ApiImage='${selected}';$SourceSha256='${createHash('sha256').update(prior).digest('hex')}'
$repoRoot='${quote(join(__dirname, '..'))}';$releaseFile='${quote(file)}'
function Join-Path {param($Path,$ChildPath)if($ChildPath -ceq 'update-runtime-image.ps1'){return '${quote(proxy)}'};return (Microsoft.PowerShell.Management\\Join-Path $Path $ChildPath)}
function Wait-RuntimeDocker {}
function Assert-NoPendingCooperativeStop {}
function Enter-RuntimeUpdateLock {$script:runtimeUpdateLock=[IO.File]::Open('${quote(join(root, 'release-image-update.lock'))}',[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)}
function Exit-RuntimeUpdateLock {$script:runtimeUpdateLock.Dispose();[IO.File]::Delete('${quote(join(root, 'release-image-update.lock'))}')}
function Test-RuntimePrerequisites {throw 'UNIT_POSTPIN_PREFLIGHT_FAILED'}
function Invoke-Compose {throw 'COMPOSE_FORBIDDEN_IN_PREFLIGHT_FAILURE'}
try{Start-NativeRuntime;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'UNIT_POSTPIN_PREFLIGHT_FAILED'){throw}}
`);
    assert.equal(readFileSync(file, 'utf8'), prior.replace(`sha256:${'a'.repeat(64)}`, selected));
    assert.deepEqual(readdirSync(root).sort(), ['release.env', 'update-proxy.ps1']);
  } finally {
    for (const name of readdirSync(root)) unlinkSync(join(root, name));
    rmdirSync(root);
  }
});

test('failed API-only activation stops only API even when the readiness failure is Admin', () => {
  run(`
$plan=New-Fixture
$result=Stop-RuntimeFailedFeature $plan $release 'admin-health'
if($result -cne 'stopped' -or ($script:stops -join ',') -cne 'api'){throw 'API_SCOPE_LOST'}
if(@($script:inventory|Where-Object {$_.Service -cne 'api' -and -not $_.Running}).Count){throw 'UNRELATED_SERVICE_STOPPED'}
`);
});

test('regular startup Admin health failure contains Admin and preserves API and databases', () => {
  run(`
$plan=New-Fixture $false
$result=Stop-RuntimeFailedFeature $plan $release 'admin-health'
if($result -cne 'stopped' -or ($script:stops -join ',') -cne 'admin-panel'){throw 'ADMIN_SCOPE_LOST'}
if(@($script:inventory|Where-Object {$_.Service -cne 'admin-panel' -and -not $_.Running}).Count){throw 'UNRELATED_SERVICE_STOPPED'}
`);
});

test('Compose failure preserves an unchanged already-running API', () => {
  run(`
$plan=New-Fixture $false;$plan.ComposeBaselineRecords=@($script:inventory[0].PSObject.Copy())
if((Stop-RuntimeFailedFeature $plan $release 'compose-readiness') -cne 'unchanged-service-preserved' -or $script:stops.Count){throw 'EXISTING_WORKING_API_STOPPED'}
`);
});

test('failure containment rejects an unverified or mistyped snapshot before stopping anything', () => {
  run(`
foreach($value in @($false,'true')){
 $plan=New-Fixture;$plan.InvocationSnapshotVerified=$value
 try{Stop-RuntimeFailedFeature $plan $release 'pair-readiness';throw 'BAD_PROOF_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_FAILURE_INVENTORY_UNVERIFIED'){throw}}
 if($script:stops.Count){throw 'STOP_WITHOUT_PROOF'}
}
`);
});

test('failure containment rejects a new same-project ID outside the captured snapshot', () => {
  run(`
$plan=New-Fixture;$script:inventory[0].Id='f'*64
try{Stop-RuntimeFailedFeature $plan $release 'pair-readiness';throw 'NEW_ID_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_INVOCATION_CONTAINER_OWNERSHIP_CHANGED'){throw}}
if($script:stops.Count){throw 'FOREIGN_ID_STOPPED'}
`);
});

test('failure containment rejects a restarted or retagged container before issuing stop', () => {
  run(`
foreach($property in @('StartedAt','Image','ImageRef')){
 $plan=New-Fixture;$script:inventory[0].$property='changed'
 try{Stop-RuntimeFailedFeature $plan $release 'pair-readiness';throw 'CHANGED_IDENTITY_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_FAILURE_CONTAINER_IDENTITY_CHANGED'){throw}}
 if($script:stops.Count){throw 'CHANGED_CONTAINER_STOPPED'}
}
`);
});

test('failure containment never reports success when cooperative stop is pending', () => {
  run(`
$plan=New-Fixture
function Stop-CooperativeNativeRuntime {param($Services)throw 'RUNTIME_STOP_TIMEOUT_PENDING'}
try{Stop-RuntimeFailedFeature $plan $release 'pair-readiness';throw 'PENDING_STOP_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_TIMEOUT_PENDING'){throw}}
if(@($script:inventory|Where-Object {-not $_.Running}).Count){throw 'PENDING_STOP_CHANGED_OTHER_SERVICES'}
`);
});

test('failure containment does not accept a restarted API after a stop receipt', () => {
  run(`
$plan=New-Fixture
function Stop-CooperativeNativeRuntime {param($Services)$script:inventory[0].Running=$true}
try{Stop-RuntimeFailedFeature $plan $release 'pair-readiness';throw 'RESTART_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_FAILURE_STOP_UNVERIFIED'){throw}}
`);
});

test('cooperative failure stop rejects a replacement between the caller proof and its own inventory', () => {
  run(`
$plan=New-Fixture
. ([scriptblock]::Create($ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Stop-CooperativeNativeRuntime'},$false).Extent.Text))
function New-CooperativeStopSession {return @{state='preflight';targets=@();commands=@()}}
function Save-CooperativeStopSession {param($Session)}
function Assert-CooperativeStopRuntimeContract {param($Records)}
function Assert-CooperativeStopVolumeIsolation {param($Records)}
function Invoke-CooperativeDockerCommand {param($Arguments)if(($Arguments[0..1] -join ',') -ceq 'container,ls'){return ($script:inventory.Id -join "\n")};throw 'UNEXPECTED_STOP_COMMAND'}
foreach($property in @('Id','StartedAt','Image')){
 $plan=New-Fixture;$expected=$script:inventory[0].PSObject.Copy()
 if($property -ceq 'Id'){
  $script:cooperative.Remove($expected.Id);$script:inventory[0].Id='f'*64;$script:cooperative[$script:inventory[0].Id]=$script:inventory[0]
 }else{$script:inventory[0].$property='changed'}
 try{Stop-CooperativeNativeRuntime -Services @('api') -ExpectedTargets @($expected);throw 'REPLACEMENT_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_EXPECTED_IDENTITY_CHANGED'){throw}}
}
`);
});

test('new-install startup baseline cannot claim existing containers as its own creation', () => {
  run(`
$plan=[pscustomobject]@{Mode='new-install';PriorIds=@();ComposeBaselineIds=$null}
$baseline=[pscustomobject]@{Id=('a'*64);Project='riverchat';Service='api'}
try{Set-RuntimeInvocationContainerBaseline $plan @($baseline);throw 'PREEXISTING_BASELINE_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_STARTUP_BASELINE_CHANGED'){throw}}
`);
});

test('forward-only launcher has no version restoration, backup lookup or broad teardown path', () => {
  const source = readFileSync(helper, 'utf8');
  assert.doesNotMatch(
    source,
    /function (?:Invoke-RuntimeRollback|Restore-RuntimeApiPin|Restore-RuntimePriorReleaseFile|Resolve-RuntimePriorReleaseBackup|Ensure-RuntimeHashBackup)\b/,
  );
  const containment = source.slice(
    source.indexOf('function Stop-RuntimeFailedFeature'),
    source.indexOf('function Assert-RuntimeInvocationContainerSnapshot'),
  );
  assert.doesNotMatch(containment, /Invoke-Compose|\b(?:down|prune)\b|--force|docker\.exe/);
  assert.match(
    containment,
    /Stop-CooperativeNativeRuntime -Services @\(\$service\) -ExpectedTargets @\(\$target\)/,
  );
  assert.match(
    source,
    /containment=\$containmentStatus; containment_cause=\$containmentCode; activation_pending=true/,
  );
});
