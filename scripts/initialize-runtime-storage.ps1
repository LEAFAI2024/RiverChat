#requires -Version 7.2
[CmdletBinding(DefaultParameterSetName = 'Check')]
param(
  [Parameter(ParameterSetName = 'Check')][switch]$CheckOnly,
  [Parameter(Mandatory, ParameterSetName = 'Apply')][switch]$ExecuteInitialize
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$storagePhase = 'configuration'

function Write-StorageTrace {
  param([string]$Phase)
  if ($Phase -cnotmatch '^[a-z0-9]+(?:-[a-z0-9]+)*$') { throw 'STORAGE_TRACE_PHASE_INVALID' }
  [Console]::Error.WriteLine('STORAGE_PROGRESS; phase=' + $Phase)
}

function Invoke-StorageProcess {
  param([string]$Executable, [string[]]$Arguments, [ValidateRange(1, 60)][int]$TimeoutSeconds = 15)
  $info = [Diagnostics.ProcessStartInfo]::new($Executable)
  $info.UseShellExecute = $false; $info.CreateNoWindow = $true
  $info.RedirectStandardOutput = $true; $info.RedirectStandardError = $true
  foreach ($argument in $Arguments) { [void]$info.ArgumentList.Add($argument) }
  $process = [Diagnostics.Process]::new(); $process.StartInfo = $info
  try {
    if (-not $process.Start()) { throw 'STORAGE_DOCKER_START_FAILED' }
    Write-StorageTrace 'docker-process-started'
    $stdout = $process.StandardOutput.ReadToEndAsync()
    $stderr = $process.StandardError.ReadToEndAsync()
    if (-not $process.WaitForExit($TimeoutSeconds * 1000)) {
      Write-StorageTrace 'docker-process-timeout'
      try {
        if (-not $process.HasExited) { $process.Kill($true) }
        if (-not $process.WaitForExit(5000)) { throw 'STORAGE_CLIENT_CLEANUP_FAILED_OUTCOME_UNVERIFIED' }
      } catch {
        throw 'STORAGE_CLIENT_CLEANUP_FAILED_OUTCOME_UNVERIFIED'
      }
      # Killing the local client does not prove the remote operation was rolled back.
      # The isolated caller's finally block still verifies/removes its owned container.
      throw 'STORAGE_EXEC_OUTCOME_UNVERIFIED'
    }
    Write-StorageTrace 'docker-output-drain'
    $drained = [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($stdout, $stderr), 5000)
    if (-not $drained) { throw 'STORAGE_DOCKER_OUTPUT_DRAIN_TIMEOUT' }
    Write-StorageTrace 'docker-output-drain-complete'
    $output = $stdout.GetAwaiter().GetResult(); $null = $stderr.GetAwaiter().GetResult()
    if ($process.ExitCode -ne 0) {
      try { $failure = $output | ConvertFrom-Json } catch { throw 'STORAGE_DOCKER_FAILED' }
      if ($failure.error_code -cmatch '^STORAGE_[A-Z_]+$') { throw $failure.error_code }
      throw 'STORAGE_DOCKER_FAILED'
    }
    return $output
  } finally { $process.Dispose() }
}

function Invoke-StorageDocker {
  param([string[]]$Arguments)
  Invoke-StorageProcess 'docker.exe' $Arguments
}

function Assert-StorageContainer {
  param($Container, [string]$Repo)
  if ($Container.Name -cne '/riverchat-api-1' -or
      $Container.Config.Labels.'com.docker.compose.project' -cne 'riverchat' -or
      $Container.Config.Labels.'com.docker.compose.service' -cne 'api' -or
      $Container.Id -cnotmatch '^[a-f0-9]{64}$') { throw 'STORAGE_CONTAINER_IDENTITY_INVALID' }
  $compose = [IO.Path]::GetFullPath((Join-Path $Repo 'infrastructure/runtime/compose.yaml'))
  $label = $Container.Config.Labels.'com.docker.compose.project.config_files'
  $voiceCompose = [IO.Path]::GetFullPath((Join-Path $Repo 'infrastructure/runtime/voice-compose.yaml'))
  if ($label -isnot [string]) { throw 'STORAGE_COMPOSE_IDENTITY_INVALID' }
  $paths = @($label.Split(','))
  if ($paths.Count -notin @(1, 2)) { throw 'STORAGE_COMPOSE_IDENTITY_INVALID' }
  $expectedPaths = @($compose, $voiceCompose)
  for ($i = 0; $i -lt $paths.Count; $i++) {
    if (-not [IO.Path]::IsPathFullyQualified($paths[$i]) -or
        [IO.Path]::GetFullPath($paths[$i].Replace('/', '\')) -ine $expectedPaths[$i]) {
      throw 'STORAGE_COMPOSE_IDENTITY_INVALID'
    }
  }
  foreach ($target in @('/app/data', '/app/logs')) {
    if (@($Container.Mounts | Where-Object { $_.Destination.StartsWith($target + '/', [StringComparison]::Ordinal) }).Count) {
      throw 'STORAGE_NESTED_MOUNT_DENIED'
    }
    $expected = if ($target -ceq '/app/data') { Join-Path $Repo 'data/runtime' } else { Join-Path $Repo 'logs' }
    $mounts = @($Container.Mounts | Where-Object Destination -CEQ $target)
    if ($mounts.Count -ne 1 -or $mounts[0].Type -cne 'bind' -or $mounts[0].RW -ne $true -or
        -not [IO.Path]::IsPathFullyQualified($mounts[0].Source) -or
        [IO.Path]::GetFullPath($mounts[0].Source.Replace('/', '\')) -ine [IO.Path]::GetFullPath($expected)) {
      throw 'STORAGE_MOUNT_IDENTITY_INVALID'
    }
  }
}

function Assert-StorageLocalPath {
  param([string]$Path)
  $item = Get-Item -LiteralPath $Path -Force
  if ($item -isnot [IO.DirectoryInfo]) { throw 'STORAGE_LOCAL_ROOT_MISSING' }
  while ($null -ne $item) {
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'STORAGE_LOCAL_REPARSE_DENIED' }
    $item = $item.Parent
  }
}

function Read-StorageRelease {
  param([string]$Repo)
  $releasePath = Join-Path $Repo 'infrastructure/runtime/private/release.env'
  $file = Get-Item -LiteralPath $releasePath -Force
  if ($file -isnot [IO.FileInfo] -or $file.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'STORAGE_RELEASE_FILE_INVALID' }
  Assert-StorageLocalPath $file.Directory.FullName
  $values = @{}
  foreach ($line in [IO.File]::ReadAllLines($releasePath)) {
    if ($line -cmatch "^(RIVERCHAT_IMAGE|RIVERCHAT_DATA_ROOT|RIVERCHAT_LOG_ROOT)='([^'\x00-\x1f]+)'$") {
      if ($values.ContainsKey($Matches[1])) { throw 'STORAGE_RELEASE_DUPLICATE' }
      $values[$Matches[1]] = $Matches[2]
    } elseif ($line -cmatch '^(RIVERCHAT_IMAGE|RIVERCHAT_DATA_ROOT|RIVERCHAT_LOG_ROOT)=') { throw 'STORAGE_RELEASE_LITERAL_INVALID' }
  }
  if ($values.Count -ne 3 -or $values.RIVERCHAT_IMAGE -cnotmatch '^(?:sha256:[a-f0-9]{64}|[^\s@]+@sha256:[a-f0-9]{64})$') { throw 'STORAGE_RELEASE_IMAGE_INVALID' }
  if ($values.RIVERCHAT_DATA_ROOT -cne (Join-Path $Repo 'data/runtime') -or
      $values.RIVERCHAT_LOG_ROOT -cne (Join-Path $Repo 'logs')) { throw 'STORAGE_RELEASE_ROOT_INVALID' }
  Assert-StorageLocalPath $values.RIVERCHAT_DATA_ROOT
  Assert-StorageLocalPath (Join-Path $values.RIVERCHAT_DATA_ROOT 'whatsapp-uploads')
  Assert-StorageLocalPath $values.RIVERCHAT_LOG_ROOT
  return $values
}

function Invoke-IsolatedStorage {
  param([string]$ImageId, $Release, [string]$User, [string]$Mode)
  $name = 'riverchat-storage-' + [guid]::NewGuid().ToString('N')
  $capabilities = if ($User -ceq '0:0') { @('--cap-add', 'CHOWN', '--cap-add', 'FOWNER', '--cap-add', 'DAC_OVERRIDE') } else { @() }
  $mountAccess = if ($Mode -ceq '--check-readonly') { ',readonly' } else { '' }
  try {
    Invoke-StorageDocker (@('run', '--rm', '--pull', 'never', '--name', $name,
      '--label', 'riverchat.storage-init=owned', '--network', 'none', '--read-only',
      '--cap-drop', 'ALL') + $capabilities + @(
      '--security-opt', 'no-new-privileges', '--user', $User,
      '--mount', ('type=bind,source=' + $Release.RIVERCHAT_DATA_ROOT + ',target=/app/data' + $mountAccess),
      '--mount', ('type=bind,source=' + $Release.RIVERCHAT_LOG_ROOT + ',target=/app/logs' + $mountAccess),
      '--entrypoint', 'node', $ImageId, '-e', $storageProgram, '--', '--storage-run', $Mode))
  } finally {
    $ids = @((Invoke-StorageDocker @('ps', '-aq', '--no-trunc', '--filter', ('name=^/' + $name + '$'))) -split '\r?\n' | Where-Object { $_ })
    if ($ids.Count -gt 1) { throw 'STORAGE_ISOLATED_CLEANUP_IDENTITY_INVALID' }
    if ($ids.Count -eq 1) {
      $owned = @(Invoke-StorageDocker @('inspect', $ids[0]) | ConvertFrom-Json)
      if ($owned.Count -ne 1 -or $owned[0].Name -cne ('/' + $name) -or $owned[0].Image -cne $ImageId -or
          $owned[0].Config.Labels.'riverchat.storage-init' -cne 'owned') { throw 'STORAGE_ISOLATED_CLEANUP_IDENTITY_INVALID' }
      [void](Invoke-StorageDocker @('rm', '--force', $ids[0]))
    }
    $remaining = [string](Invoke-StorageDocker @('ps', '-aq', '--filter', ('name=^/' + $name + '$')))
    if (-not [string]::IsNullOrWhiteSpace($remaining)) { throw 'STORAGE_ISOLATED_CLEANUP_FAILED' }
  }
}

$storageProgram = @'
'use strict';
const fs=require('node:fs');
const {randomUUID}=require('node:crypto');
const roots=['/app/data/whatsapp-uploads','/app/logs'];
function fail(code){throw Error(code)}
function validateShape(meta){
 if(!meta.directory||meta.symlink||meta.canonical!==meta.path)fail('STORAGE_ROOT_UNSAFE');
}
function validatePermissions(rows){
 if(rows.length!==2||rows[0].path!==roots[0]||rows[1].path!==roots[1])fail('STORAGE_ROOT_IDENTITY_INVALID');
 for(const row of rows)validateShape(row);
 if(rows[0].mode!==0o700||rows[0].uid!==1000||rows[0].gid!==1000)fail('STORAGE_UPLOAD_PERMISSIONS_INVALID');
 if(rows[1].uid!==1000||rows[1].gid!==1000)fail('STORAGE_LOG_OWNER_INVALID');
}
function inspect(){return roots.map(path=>{const s=fs.lstatSync(path);return {path,canonical:fs.realpathSync(path),directory:s.isDirectory(),symlink:s.isSymbolicLink(),uid:s.uid,gid:s.gid,mode:s.mode&0o7777}})}
function validateLogTree(verifyWriteAccess){
 const queue=['/app/logs'];let entries=0;
 while(queue.length){const p=queue.pop(),s=fs.lstatSync(p);
  if(++entries>10000)fail('STORAGE_LOG_INVENTORY_LIMIT');
  if(s.isSymbolicLink()||(!s.isFile()&&!s.isDirectory())||fs.realpathSync(p)!==p)fail('STORAGE_LOG_ENTRY_UNSAFE');
  if(verifyWriteAccess)try{fs.accessSync(p,fs.constants.W_OK|(s.isDirectory()?fs.constants.X_OK:0))}catch{fail('STORAGE_LOG_ENTRY_NOT_WRITABLE')}
  if(s.isDirectory())for(const name of fs.readdirSync(p))queue.push(p+'/'+name);
 }
}
function verifyWritableDirectory(path, failureCode){
 const probePath=path+'/.riverchat-storage-probe-'+randomUUID();let descriptor;let created=false;let failure=null;
 try{
  descriptor=fs.openSync(probePath,'wx',0o600);created=true;
  const payload='riverchat-storage-write-probe';let offset=0;
  while(offset<payload.length){const written=fs.writeSync(descriptor,payload.slice(offset));if(written<=0)fail(failureCode);offset+=written}
  fs.fsyncSync(descriptor);
 }catch{failure=Error(failureCode)}
 finally{
  if(descriptor!==undefined)try{fs.closeSync(descriptor)}catch{failure=Error('STORAGE_WRITE_PROBE_CLEANUP_FAILED')}
  if(created)try{fs.unlinkSync(probePath)}catch{failure=Error('STORAGE_WRITE_PROBE_CLEANUP_FAILED')}
 }
 if(failure)throw failure;
}
function run(mode){
 if(!['--check','--check-readonly','--apply'].includes(mode))fail('STORAGE_MODE_INVALID');
 const before=inspect();for(const row of before)validateShape(row);
 // Refuse symlink ancestors, including a substituted /app/data or /app.
 for(const path of ['/app','/app/data']){const s=fs.lstatSync(path);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(path)!==path)fail('STORAGE_PARENT_UNSAFE')}
 if(mode==='--apply'){
  if(process.getuid()!==0)fail('STORAGE_ROOT_EXECUTION_REQUIRED');
  fs.chownSync(roots[0],1000,1000);fs.chmodSync(roots[0],0o700);
  fs.chownSync(roots[1],1000,1000);
 }
 validatePermissions(inspect());
 if(mode==='--check'||mode==='--check-readonly'){
  if(process.getuid()!==1000)fail('STORAGE_NONROOT_VERIFICATION_REQUIRED');
  if(mode==='--check'){
   verifyWritableDirectory(roots[0],'STORAGE_UPLOAD_WRITE_PROBE_FAILED');
   validateLogTree(true);
   verifyWritableDirectory(roots[1],'STORAGE_LOG_WRITE_PROBE_FAILED');
  }else validateLogTree(false);
 }
 return {success:true,storage_permissions_verified:true,storage_write_access_verified:mode==='--check',initialization_executed:mode==='--apply',recursive_changes:false};
}
module.exports={validateShape,validatePermissions,validateLogTree,verifyWritableDirectory,run};
if(process.argv[1]==='--storage-run'){
 try{console.log(JSON.stringify(run(process.argv[2])))}
 catch(error){console.log(JSON.stringify({success:false,error_code:/^STORAGE_[A-Z_]+$/.test(error.message)?error.message:'STORAGE_INSPECTION_OR_INITIALIZATION_FAILED',manual_review_required:true}));process.exitCode=1}
}
'@

try {
  if (-not $IsWindows) { throw 'STORAGE_WINDOWS_HOST_REQUIRED' }
  Write-StorageTrace 'helper-start'
  $release = Read-StorageRelease $repoRoot
  $storagePhase = 'image-inspection'
  Write-StorageTrace $storagePhase
  $images = @(Invoke-StorageDocker @('image', 'inspect', $release.RIVERCHAT_IMAGE) | ConvertFrom-Json)
  if ($images.Count -ne 1) { throw 'STORAGE_IMAGE_IDENTITY_INVALID' }
  $volumeProperty = $images[0].Config.PSObject.Properties['Volumes']
  if ($images.Count -ne 1 -or $images[0].Id -cnotmatch '^sha256:[a-f0-9]{64}$' -or
      ($release.RIVERCHAT_IMAGE.StartsWith('sha256:') -and $images[0].Id -cne $release.RIVERCHAT_IMAGE) -or
      ($release.RIVERCHAT_IMAGE.Contains('@') -and $release.RIVERCHAT_IMAGE -cnotin $images[0].RepoDigests) -or
      ($null -ne $volumeProperty -and $null -ne $volumeProperty.Value -and @($volumeProperty.Value.PSObject.Properties).Count -ne 0)) { throw 'STORAGE_IMAGE_IDENTITY_INVALID' }
  $storagePhase = 'existing-api-ownership'
  Write-StorageTrace $storagePhase
  $ids = @((Invoke-StorageDocker @('ps', '-aq', '--no-trunc', '--filter', 'name=^/riverchat-api-1$')) -split '\r?\n' | Where-Object { $_ })
  $api = $null
  if ($ids.Count -gt 1) { throw 'STORAGE_CONTAINER_IDENTITY_INVALID' }
  if ($ids.Count -eq 1) {
    $containers = @(Invoke-StorageDocker @('inspect', $ids[0]) | ConvertFrom-Json)
    if ($containers.Count -ne 1) { throw 'STORAGE_CONTAINER_IDENTITY_INVALID' }
    $api = $containers[0]; Assert-StorageContainer $api $repoRoot
  }
  if ($ExecuteInitialize) {
    $storagePhase = 'isolated-root-initialization'
    Write-StorageTrace $storagePhase
    $initialized = Invoke-IsolatedStorage $images[0].Id $release '0:0' '--apply' | ConvertFrom-Json
    if ($initialized.success -ne $true) { throw 'STORAGE_INITIALIZATION_FAILED' }
    $storagePhase = 'isolated-nonroot-verification'
    Write-StorageTrace $storagePhase
    $result = Invoke-IsolatedStorage $images[0].Id $release '1000:1000' '--check' | ConvertFrom-Json
    $result.initialization_executed = $true
  } else {
    $storagePhase = 'readonly-live-verification'
    Write-StorageTrace $storagePhase
    if ($null -ne $api -and $api.State.Running) {
      $result = Invoke-StorageDocker @('exec', '--user', '1000:1000', $api.Id, 'node', '-e', $storageProgram, '--', '--storage-run', '--check-readonly') | ConvertFrom-Json
    } else {
      $storagePhase = 'readonly-isolated-verification'
      Write-StorageTrace $storagePhase
      $result = Invoke-IsolatedStorage $images[0].Id $release '1000:1000' '--check-readonly' | ConvertFrom-Json
    }
  }
  $expectedWriteAccess = [bool]$ExecuteInitialize
  if ($result.success -ne $true -or $result.storage_permissions_verified -ne $true -or
      $result.storage_write_access_verified -isnot [bool] -or $result.storage_write_access_verified -ne $expectedWriteAccess) {
    throw 'STORAGE_VERIFICATION_FAILED'
  }
  $result | ConvertTo-Json -Compress
} catch {
  Write-StorageTrace ('failure-' + $storagePhase)
  $code = if ($_.Exception.Message -cmatch '^STORAGE_[A-Z_]+$') { $_.Exception.Message } else { 'STORAGE_INITIALIZATION_FAILED' }
  @{ success = $false; error_code = $code; storage_permissions_verified = $false;
    failure_phase = $storagePhase; failure_line = $_.InvocationInfo.ScriptLineNumber;
    exception_type = $_.Exception.GetType().Name; manual_review_required = $true } | ConvertTo-Json -Compress
  exit 1
}
