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
    source.indexOf("$script:runtimePhase = 'filesystem-path-preflight'"),
    source.indexOf("$script:runtimePhase = 'configuration-preflight'"),
  );
  for (const path of ['private/librechat.yaml', 'private/wacli', 'preflight.cjs', 'pair.cjs']) {
    assert.ok(
      filesystemChecks.includes(path),
      `${path} must be included in runtime reparse checks`,
    );
  }
  assert.match(source, /Assert-RuntimePathChain -Path \$voiceCaPath/);
});

test('voice startup only starts the owned stopped proxy and verifies it is running', () => {
  run(`
$script:running=$false;$script:starts=0
function Invoke-BoundedCommand {
  param($Executable,$Arguments,$TimeoutSeconds)
  if($Executable -cne 'docker.exe'){throw 'UNEXPECTED_EXECUTABLE'}
  if(($Arguments -join ',') -ceq 'container,inspect,leaf-voice-control-proxy'){
    return (@{Config=@{Labels=@{'com.docker.compose.project'='leaf-voice-control';'com.docker.compose.service'='proxy'}};NetworkSettings=@{Networks=@{'leaf-voice-control'=@{}}};HostConfig=@{PortBindings=@{}};State=@{Running=$script:running;Status='exited';ExitCode=0}} | ConvertTo-Json -Depth 8)
  }
  if(($Arguments -join ',') -ceq 'start,leaf-voice-control-proxy'){$script:starts++;$script:running=$true;return 'leaf-voice-control-proxy'}
  throw 'UNEXPECTED_DOCKER_COMMAND'
}
Start-VoiceProxy
Start-VoiceProxy
if($script:starts -ne 1 -or -not $script:running){throw 'VOICE_PROXY_START_SEQUENCE_INVALID'}
`);
});

test('voice startup refuses a foreign proxy without starting it', () => {
  run(`
function Invoke-BoundedCommand {
  param($Executable,$Arguments)
  if(($Arguments -join ',') -cne 'container,inspect,leaf-voice-control-proxy'){throw 'FOREIGN_PROXY_STARTED'}
  return (@{Config=@{Labels=@{'com.docker.compose.project'='foreign';'com.docker.compose.service'='proxy'}};NetworkSettings=@{Networks=@{'leaf-voice-control'=@{}}};HostConfig=@{PortBindings=@{}};State=@{Running=$false;Status='exited';ExitCode=0}} | ConvertTo-Json -Depth 8)
}
try{Start-VoiceProxy;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_VOICE_PROXY_IDENTITY_INVALID'){throw}}
`);
});

test('voice reachability probes the owned API container and rejects a missing identity', () => {
  run(`
$script:probes=0
function Invoke-BoundedCommand {
  param($Executable,$Arguments,$TimeoutSeconds)
  if($Executable -cne 'docker.exe' -or $Arguments[0] -cne 'exec' -or $Arguments[1] -cne 'api-container-id' -or $Arguments[2] -cne 'node' -or $TimeoutSeconds -ne 10){throw 'WRONG_VOICE_PROBE'}
  $script:probes++
}
Assert-VoiceProxyReachable -ApiContainer 'api-container-id'
try{Assert-VoiceProxyReachable -ApiContainer '';throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_VOICE_API_CONTAINER_MISSING'){throw}}
if($script:probes -ne 1){throw 'VOICE_PROBE_COUNT_INVALID'}
`);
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
const restoreRuntimeStorage = `
$storageFunction=$ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Invoke-RuntimeStorage'},$false)
. ([scriptblock]::Create($storageFunction.Extent.Text))
`;
function run(body) {
  const script = `
$ErrorActionPreference='Stop'
$tokens=$null; $errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile('${helper.replaceAll("'", "''")}',[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw 'PARSE_FAILED' }
foreach ($fn in $ast.FindAll({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst]},$false)) { Invoke-Expression $fn.Extent.Text }
$CheckOnly=$false; $Stop=$false; $InstallStartupTask=$false; $FromStartupTask=$false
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
function Invoke-RuntimeRollback { param($Plan,$Release) [void]($script:rollbackCalls++) }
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

test('manual start waits before preflight; check and stop do not wait; startup tasks are disabled', () => {
  run(`
function Wait-RuntimeDocker { $script:events+='wait' }
function Test-RuntimePrerequisites { $script:events+='preflight';throw 'END_PROBE' }
function Stop-CooperativeNativeRuntime { $script:events+='stop' }
foreach($mode in @('normal','CheckOnly')){
  $CheckOnly=$false;$Stop=$false;$InstallStartupTask=$false;$FromStartupTask=$false
  if($mode -cne 'normal'){Set-Variable -Name $mode -Value $true}
  $script:events=@()
  try{Start-NativeRuntime;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'END_PROBE'){throw}}
  $expected=if($mode -eq 'normal'){'wait,preflight'}else{'preflight'}
  if(($script:events -join ',') -cne $expected){throw 'MODE_WAIT_VIOLATION'}
}
$script:events=@();$CheckOnly=$false;$Stop=$true;Start-NativeRuntime;if(($script:events -join ',') -cne 'stop'){throw 'STOP_WAITED_OR_PREFLIGHTED'}
foreach($mode in @('FromStartupTask','InstallStartupTask')){
  $CheckOnly=$false;$Stop=$false;$InstallStartupTask=$false;$FromStartupTask=$false
  Set-Variable -Name $mode -Value $true
  $script:events=@()
  try{Start-NativeRuntime;throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_MANUAL_START_ONLY_POLICY'){throw}}
  if($script:events.Count -ne 0){throw 'DISABLED_STARTUP_TASK_REACHED_RUNTIME'}
}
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
  test(`${previousApi || 'missing'} previous API identity recreates the web proxy before pair readiness`, () => {
    run(`
function Test-RuntimePrerequisites { @{logRoot=$repoRoot;volumes=@('mongo','config','postgres')} }
function Record-RuntimeHostCapacity { }
function Test-Path { return $true }
function Invoke-RuntimeStorage { }
function Invoke-Compose {
  param($Arguments,$TimeoutSeconds)
  if ($Arguments[0] -ceq 'ps') { $script:psCount++; return $(if ($script:psCount -eq 1) { '${previousApi}' } else { 'new-api' }) }
  if ($Arguments[0] -ceq 'up' -and $Arguments -contains '--force-recreate') {
    if (($Arguments -join ',') -cne 'up,--detach,--no-build,--pull,never,--force-recreate,--wait,--wait-timeout,60,web' -or $TimeoutSeconds -ne 90) { throw 'WEB_READINESS_NOT_BOUNDED' }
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
function Add-Content { param($LiteralPath,$Value) if($Value -notmatch 'RUNTIME_START_FAILED$'){throw 'SUCCESS_LOG_ON_FAILURE'} }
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
`);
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
  param([switch]$CheckOnly,[switch]$Stop,[switch]$InstallStartupTask,[switch]$FromStartupTask)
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
  param($Uri,$TimeoutSec,$MaximumRedirection)
  if ($Uri -cne 'http://127.0.0.1:3050/health' -or $TimeoutSec -ne 10 -or $MaximumRedirection -ne 0) { throw 'WRONG_ADMIN_CHECK' }
  return @{StatusCode=503}
}
function Add-Content { param($LiteralPath,$Value) if ($Value -notmatch 'RUNTIME_START_FAILED$') { throw 'SUCCESS_LOG_ON_FAILURE' }; $script:logs++ }
try { Start-NativeRuntime; throw 'UNEXPECTED_SUCCESS' } catch { if ($_.Exception.Message -cne 'RUNTIME_START_FAILED') { throw } }
if ($script:logs -ne 1) { throw 'FAILURE_LOG_COUNT' }
if ($script:runtimePhase -cne '${{ compose: 'compose-readiness', ownership: 'post-start-ownership', pair: 'pair-readiness', admin: 'admin-health' }[failure]}') { throw 'WRONG_FAILURE_PHASE' }
`);
    assert.doesNotMatch(output, /RUNTIME_READY/);
  });
}

test('disabled startup task registration fails before registration or runtime work', () => {
  run(`
$InstallStartupTask=$true
function Test-RuntimePrerequisites { throw 'PREFLIGHT_AFTER_DISABLED_MODE' }
function Invoke-Compose { throw 'SERVICE_MUTATION' }
function Register-ScheduledTask { throw 'TASK_REGISTERED' }
try { Start-NativeRuntime; throw 'UNEXPECTED_SUCCESS' } catch { if ($_.Exception.Message -cne 'RUNTIME_MANUAL_START_ONLY_POLICY') { throw } }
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
  { name: 'Docker Error state', exitCode: 0, oomKilled: false, error: 'daemon reported a container error' },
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
function Test-RuntimePrerequisites { $script:voiceProxyRequired=$false;@{logRoot=$repoRoot;volumes=@('mongo','config','postgres')} }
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
function Test-RuntimePrerequisites { $script:voiceProxyRequired=$false;@{logRoot=$repoRoot;volumes=@('mongo','config','postgres')} }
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
function Test-RuntimePrerequisites { $script:voiceProxyRequired=$false;@{logRoot=$repoRoot;volumes=@('mongo','config','postgres')} }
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
$plan=[pscustomobject]@{Mode='existing-runtime';InvocationContainerIds=$snapshot;PriorIds=$snapshot;PriorContainers=$script:prior;PreservedVolumes=@();InvocationSnapshotVerified=$true;ComposeProject='riverchat';ComposeWorkingDir=[IO.Path]::GetFullPath($runtimeRoot);ComposeConfigFiles=@($composeFile)}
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
$plan=[pscustomobject]@{Mode='existing-runtime';PriorIds=@($prior | ForEach-Object Id);BaselineIds=@($prior | ForEach-Object Id);ComposeBaselineIds=$null;InvocationContainerIds=@();InvocationCreatedContainerIds=@();PriorContainers=$prior;PreservedVolumes=@('mongo','config','postgres');PriorBackup='release.prior.env.bak';PriorHash=('a'*64);TargetBackup='release.target.env.bak';TargetHash=('b'*64)}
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
function Invoke-WebRequest { param($Uri,$TimeoutSec,$MaximumRedirection) if($Uri -cne 'http://127.0.0.1:3050/health'){throw 'WRONG_ROLLBACK_HEALTH_CHECK'};$script:events+='admin-health';return @{StatusCode=200} }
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
  assert.match(stopSource, /Join-Path \$env:USERPROFILE '\.leaf-runtime-cooperative-stop-operations'/);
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
  const intent = commandSource.indexOf("$command = [ordered]@{ folder = $folder; phase = 'prepared' }");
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
$runtimeRoot=Join-Path 'D:\\LIN_RD\\_records\\LibreChat\\cooperative-stop\\20261015T144455.088923Z' ('missing-proof-fixture-' + [guid]::NewGuid().ToString('N'))
function Invoke-CooperativeDockerCommand { throw 'IMAGE_QUERY_WITHOUT_PROOF' }
try{Assert-CooperativeStopImageProof ([pscustomobject]@{Image=('sha256:' + ('f'*64))});throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_COOPERATIVE_IMAGE_PROOF_REQUIRED'){throw}}
`);
});

test('cooperative stop proof binds image, source and verified signal chain instead of trusting a label', () => {
  run(`
$fixture=Join-Path 'D:\\LIN_RD\\_records\\LibreChat\\cooperative-stop\\20261015T144455.088923Z' ('proof-fixture-' + [guid]::NewGuid().ToString('N'))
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
`);
});

test('cooperative stop release source pin uses canonical Git blob bytes rather than CRLF worktree bytes', () => {
  const source = readFileSync(join(__dirname, '../packages/api/src/app/shutdown.ts'), 'utf8');
  const lf = source.replaceAll('\r\n', '\n');
  const crlf = lf.replaceAll('\n', '\r\n');
  const digest = (text) => createHash('sha256').update(text).digest('hex');
  assert.equal(digest(lf), '5e6f6658fbd445d115bf6eef3394f05c17c0ffbf6dc0dfab1c04ab733c050483');
  assert.notEqual(digest(crlf), digest(lf));
  assert.ok(readFileSync(helper, 'utf8').includes("$expectedGitBlobSha256 = '" + digest(lf) + "'"));
  run(`
$fixture=Join-Path 'D:\\LIN_RD\\_records\\LibreChat\\cooperative-stop\\20261015T144455.088923Z' ('crlf-proof-fixture-' + [guid]::NewGuid().ToString('N'))
$runtimeRoot=Join-Path $fixture 'runtime'
[void][IO.Directory]::CreateDirectory((Join-Path $runtimeRoot 'private'))
$receiptPath=Join-Path $fixture 'test-only.txt'
[IO.File]::WriteAllText($receiptPath,'test-only-not-release-evidence')
$proof=@{imageId=('sha256:' + ('f'*64));sourceRevision='da23bc95f8dcac63f22858bcc65d1c1809edaee4';shutdownGitBlobSha256='${digest(crlf)}';receiptPath=$receiptPath;receiptSha256=(Get-FileHash -LiteralPath $receiptPath -Algorithm SHA256).Hash.ToLowerInvariant()}
[IO.File]::WriteAllText((Join-Path $runtimeRoot 'private/cooperative-stop-proof.json'),($proof|ConvertTo-Json))
function Invoke-CooperativeDockerCommand { throw 'IMAGE_QUERY_ON_WRONG_SOURCE_HASH' }
try{Assert-CooperativeStopImageProof ([pscustomobject]@{Image=$proof.imageId});throw 'UNEXPECTED_SUCCESS'}catch{if($_.Exception.Message -cne 'RUNTIME_STOP_IMAGE_PROOF_INVALID'){throw}}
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
