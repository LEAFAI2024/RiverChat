[CmdletBinding()]
param(
  [switch]$CheckOnly,
  [switch]$Stop,
  [switch]$InstallStartupTask,
  [switch]$FromStartupTask,
  [string[]]$StopServices,
  [string]$ApiImage,
  [string]$SourceSha256
)

$ErrorActionPreference = 'Stop'
$script:stopServicesSpecified = $PSBoundParameters.ContainsKey('StopServices')
$repoRoot = Split-Path $PSScriptRoot -Parent
$runtimeRoot = Join-Path $repoRoot 'infrastructure/runtime'
$profilePath = Join-Path $runtimeRoot 'private/runtime-profile.json'
$script:runtimeProfile = $null
$script:priorRuntimeProfileData = $null
$script:resumeApiAlreadyActivated = $false
$script:runtimeMountInputLocks = $null
$composeFile = $null
. (Join-Path $PSScriptRoot 'runtime-profile.ps1')
. (Join-Path $PSScriptRoot 'social-native-runtime.ps1')
$apiFile = Join-Path $runtimeRoot 'private/api.env'
$composeArgs = @()
$script:lastRuntimeCommandDiagnostic = $null
$script:reportedRuntimePhase = $null
$script:runtimeUpdateLock = $null
$script:runtimeUpdateLockPath = $null
$script:cooperativeStopLease = $null
$script:cooperativeStopSessionStream = $null
$script:cooperativeStopSession = $null
$script:composeMutationAttempted = $false
$script:composeFailureSnapshotVerified = $false

function Set-RuntimePhase {
  param([string]$Phase)
  if ($Phase -cnotmatch '^[a-z0-9]+(?:-[a-z0-9]+)*$') { throw 'RUNTIME_PHASE_INVALID' }
  $script:runtimePhase = $Phase
  if ($script:reportedRuntimePhase -cne $Phase) {
    [Console]::Out.WriteLine("RUNTIME_PROGRESS; phase=$Phase")
    $script:reportedRuntimePhase = $Phase
  }
}

function Write-RuntimeProgress {
  param([string]$Phase, [int]$Current, [int]$Total)
  if ($Phase -cnotmatch '^[a-z0-9]+(?:-[a-z0-9]+)*$' -or $Total -lt 1 -or $Current -lt 1 -or $Current -gt $Total) {
    throw 'RUNTIME_PROGRESS_INVALID'
  }
  [Console]::Out.WriteLine("RUNTIME_PROGRESS; phase=$Phase; item=$Current/$Total")
}

function Get-SafeRuntimeDiagnosticCode {
  param([string]$StandardError)
  $storageProgress = [regex]::Matches($StandardError, '(?m)^STORAGE_PROGRESS; phase=([a-z0-9-]+)\r?$')
  if ($storageProgress.Count -gt 0) {
    return 'STORAGE_PHASE_' + ($storageProgress[$storageProgress.Count - 1].Groups[1].Value.ToUpperInvariant() -replace '-', '_')
  }
  if ($StandardError -match '(?i)no sd\*? disk|disk not found') { return 'WSL_DATA_DISK_MISSING' }
  if ($StandardError -match '(?i)componentsVersion\.json') { return 'WSL_COMPONENT_METADATA_MISSING' }
  if ($StandardError -match '(?i)cannot connect to the docker daemon|error during connect|docker daemon is not running') { return 'DOCKER_ENGINE_UNAVAILABLE' }
  if ($StandardError -match '(?i)no space left on device|disk quota exceeded') { return 'DOCKER_STORAGE_EXHAUSTED' }
  if ($StandardError -match '(?i)no such image|manifest unknown|pull access denied') { return 'IMAGE_UNAVAILABLE' }
  if ($StandardError -match '(?i)no such container') { return 'CONTAINER_NOT_FOUND' }
  if ($StandardError -match '(?i)x509:|certificate.*(expired|invalid)|certificate has expired') { return 'TLS_CERTIFICATE_INVALID' }
  if ($StandardError -match '(?i)permission denied|access is denied') { return 'ACCESS_DENIED' }
  return 'EXTERNAL_COMMAND_FAILED'
}

function Get-SafeRuntimeFailureCode {
  param([string]$Message)
  if ($Message -cmatch '^[A-Z][A-Z0-9_]{0,95}$') { return $Message }
  return 'RUNTIME_UNEXPECTED_FAILURE'
}

function Invoke-BoundedCommand {
  param([string]$Executable, [string[]]$Arguments, [int]$TimeoutSeconds = 30, [System.Collections.IDictionary]$ChildEnvironment = @{})
  $info = [Diagnostics.ProcessStartInfo]::new()
  if ($Executable -ceq 'pwsh.exe') {
    $hostExecutable = [Diagnostics.Process]::GetCurrentProcess().MainModule.FileName
    if ([IO.Path]::GetFileName($hostExecutable) -ine 'pwsh.exe') { throw 'RUNTIME_PWSH_HOST_INVALID' }
    $info.FileName = $hostExecutable
  } else {
    $info.FileName = (Get-Command $Executable -ErrorAction Stop).Source
  }
  $info.WorkingDirectory = $repoRoot
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.RedirectStandardInput = $true
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  if ($Executable -ceq 'node.exe') {
    $runtimeModules = Join-Path $runtimeRoot 'node_modules'
    if (Test-Path -LiteralPath $runtimeModules -PathType Container) {
      $info.Environment['NODE_PATH'] = $runtimeModules
    }
  }
  foreach ($name in $ChildEnvironment.Keys) {
    if ($name -cne 'RIVERCHAT_IMAGE' -or $ChildEnvironment[$name] -isnot [string] -or
        [string]::IsNullOrWhiteSpace([string]$ChildEnvironment[$name])) {
      throw 'RUNTIME_COMMAND_ENVIRONMENT_OVERRIDE_INVALID'
    }
    $info.Environment[$name] = [string]$ChildEnvironment[$name]
  }
  foreach ($argument in $Arguments) { [void]$info.ArgumentList.Add($argument) }
  $process = [Diagnostics.Process]::new()
  $process.StartInfo = $info
  try {
    [void]$process.Start()
    $process.StandardInput.Close()
    $stdout = $process.StandardOutput.ReadToEndAsync()
    $stderr = $process.StandardError.ReadToEndAsync()
    if (-not $process.WaitForExit($TimeoutSeconds * 1000)) {
      $process.Kill($true)
      if (-not $process.WaitForExit(5000)) { throw 'RUNTIME_COMMAND_CLEANUP_FAILED' }
      $drained = [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($stdout, $stderr), 5000)
      if (-not $drained) {
        $script:lastRuntimeCommandDiagnostic = 'OUTPUT_DRAIN_TIMEOUT'
        throw 'RUNTIME_COMMAND_OUTPUT_DRAIN_TIMEOUT'
      }
      $stderrText = $stderr.GetAwaiter().GetResult()
      $script:lastRuntimeCommandDiagnostic = Get-SafeRuntimeDiagnosticCode $stderrText
      throw 'RUNTIME_COMMAND_TIMEOUT'
    }
    $drained = [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($stdout, $stderr), 5000)
    if (-not $drained) {
      $script:lastRuntimeCommandDiagnostic = 'OUTPUT_DRAIN_TIMEOUT'
      throw 'RUNTIME_COMMAND_OUTPUT_DRAIN_TIMEOUT'
    }
    $output = $stdout.GetAwaiter().GetResult()
    $stderrText = $stderr.GetAwaiter().GetResult()
    if ($process.ExitCode -ne 0) {
      $script:lastRuntimeCommandDiagnostic = Get-SafeRuntimeDiagnosticCode $stderrText
      throw 'RUNTIME_COMMAND_FAILED'
    }
    $script:lastRuntimeCommandDiagnostic = $null
    return $output
  } finally { $process.Dispose() }
}

function Invoke-Compose {
  param([string[]]$Arguments, [int]$TimeoutSeconds = 30)
  Invoke-BoundedCommand 'docker.exe' ($composeArgs + $Arguments) $TimeoutSeconds
}

function Test-ComposeLabelPaths {
  param([string]$Actual, [string[]]$Expected)
  if (-not $Actual) { return $false }
  try {
    $actualPaths = @($Actual.Split(',') | ForEach-Object {
      if (-not [IO.Path]::IsPathFullyQualified($_)) { throw 'RUNTIME_CONFIG_LABEL_INVALID' }
      [IO.Path]::GetFullPath($_.Replace('/', '\')).TrimEnd('\')
    })
    if ($actualPaths.Count -ne $Expected.Count) { return $false }
    for ($i = 0; $i -lt $Expected.Count; $i++) {
      $expectedPath = [IO.Path]::GetFullPath($Expected[$i].Replace('/', '\')).TrimEnd('\')
      if (-not [StringComparer]::OrdinalIgnoreCase.Equals($actualPaths[$i], $expectedPath)) { return $false }
    }
    return $true
  } catch { return $false }
}

function Get-ComposeLabel {
  param([object]$Labels, [string]$Name)
  if ($null -eq $Labels) { return $null }
  if ($Labels -is [System.Collections.IDictionary]) {
    if (-not $Labels.Contains($Name)) { return $null }
    return [string]$Labels[$Name]
  }
  $property = $Labels.PSObject.Properties[$Name]
  if ($null -eq $property) { return $null }
  return [string]$property.Value
}

function Get-RuntimePreservedVolumeBinding {
  param([string]$Name)
  $matches=@()
  $definitions=$script:runtimeResolvedCompose.volumes
  foreach($service in @('mongodb','leaf-postgres')){
    foreach($mount in $script:runtimeResolvedCompose.services[$service].volumes){
      if($mount.type -ceq 'volume' -and $definitions.Contains($mount.source) -and $definitions[$mount.source].name -ceq $Name){$matches+=,[pscustomobject]@{Service=$service;Destination=[string]$mount.target}}
    }
  }
  if($matches.Count -ne 1){throw 'RUNTIME_PROFILE_PRESERVED_VOLUME_INVALID'}
  return $matches[0]
}

function Assert-RuntimePorts {
  param([string[]]$PreservedVolumes, [switch]$RequirePublishedPorts)
  $containers = @((Invoke-BoundedCommand 'docker.exe' @('ps', '--no-trunc', '--format', '{{.ID}}')) -split '\r?\n' | Where-Object { $_ })
  $records = @()
  if ($containers.Count) {
    $records = @(ConvertFrom-Json (Invoke-BoundedCommand 'docker.exe' (@('container', 'inspect') + $containers)))
    if ($records.Count -ne $containers.Count) { throw 'RUNTIME_CONTAINER_INVENTORY_INCOMPLETE' }
    foreach ($id in $containers) {
      if (@($records | Where-Object { $_.Id -ceq $id }).Count -ne 1) { throw 'RUNTIME_CONTAINER_INVENTORY_INCOMPLETE' }
    }
  }
  $ownedPorts = @{}
  $volumeWriters = @{}
  $expectedBindings = @{
    api = @{HostPort = '33080'; ContainerPort = '33080/tcp'}
    web = @{HostPort = '33090'; ContainerPort = '80/tcp'}
    'admin-panel' = @{HostPort = '3050'; ContainerPort = '3000/tcp'}
  }
  foreach ($record in $records) {
    if (-not $record.State.Running) { throw 'RUNTIME_CONTAINER_INVENTORY_CHANGED' }
    $labels = $record.Config.Labels
    $projectLabel = Get-ComposeLabel $labels 'com.docker.compose.project'
    $configFilesLabel = Get-ComposeLabel $labels 'com.docker.compose.project.config_files'
    $workingDirLabel = Get-ComposeLabel $labels 'com.docker.compose.project.working_dir'
    $serviceLabel = Get-ComposeLabel $labels 'com.docker.compose.service'
    $ownershipRecord = [pscustomobject]@{
      Id = [string]$record.Id
      Image = [string]$record.Image
      ConfigFiles = $configFilesLabel
      ConfigHash = Get-ComposeLabel $labels 'com.docker.compose.config-hash'
      ImageRef = [string]$record.Config.Image
      Service = $serviceLabel
    }
    $owned = $projectLabel -ceq 'riverchat' -and
      (Test-RuntimeServiceComposeFileSet $configFilesLabel $serviceLabel $ownershipRecord) -and
      (Test-ComposeLabelPaths $workingDirLabel @($runtimeRoot))
    foreach ($mount in $record.Mounts) {
      if ($mount.Type -cne 'volume' -or $mount.Name -cnotin $PreservedVolumes) { continue }
      $binding=Get-RuntimePreservedVolumeBinding ([string]$mount.Name)
      $service=$binding.Service
      $destination=$binding.Destination
      if (-not $owned -or $serviceLabel -cne $service -or $mount.Destination -cne $destination -or $volumeWriters.ContainsKey($mount.Name)) {
        throw 'RUNTIME_PRESERVED_VOLUME_IN_USE'
      }
      $volumeWriters[$mount.Name] = $record.Id
    }
    foreach ($property in $record.NetworkSettings.Ports.PSObject.Properties) {
      foreach ($binding in $property.Value) {
        $hostPort = [string]$binding.HostPort
        if ($owned) {
          $expectedBinding = $expectedBindings[$serviceLabel]
          if ($null -eq $expectedBinding) { throw "RUNTIME_UNEXPECTED_PUBLISHED_PORT:$serviceLabel" }
          if ($hostPort -cnotmatch '^\d+$' -or
              $property.Name -cne $expectedBinding.ContainerPort -or
              $hostPort -cne $expectedBinding.HostPort -or
              $binding.HostIp -cne '127.0.0.1') {
            throw "RUNTIME_PORT_BINDING_INVALID:$($expectedBinding.HostPort)"
          }
          $ownedPorts[[int]$expectedBinding.HostPort] = $true
          continue
        }
        if ($hostPort -cnotmatch '^\d+$') { continue }
        $port = [int]$hostPort
        if ($port -in @(33080, 33090, 3050)) { throw "RUNTIME_PORT_NOT_OWNED:$port" }
      }
    }
  }
  if ($RequirePublishedPorts) {
    foreach ($port in @(33080, 33090, 3050)) {
      if (-not $ownedPorts.ContainsKey($port)) { throw "RUNTIME_PORT_MISSING:$port" }
    }
  }
  foreach ($listener in @(Get-NetTCPConnection -State Listen -ErrorAction Stop)) {
    if ($listener.LocalPort -notin @(33080, 33090, 3050)) { continue }
    $owner = Get-Process -Id $listener.OwningProcess -ErrorAction Stop
    if ($listener.LocalAddress -notin @('127.0.0.1', '::1')) { throw "RUNTIME_PORT_BIND_ADDRESS_INVALID:$($listener.LocalPort)" }
    if (-not $ownedPorts[[int]$listener.LocalPort] -or $owner.ProcessName -notin @('com.docker.backend', 'docker-proxy', 'wslrelay', 'System')) {
      throw "RUNTIME_PORT_NOT_OWNED:$($listener.LocalPort)"
    }
  }
}

function Get-RuntimeFileHash {
  param([string]$Path)
  $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
  finally { $sha.Dispose(); $stream.Dispose() }
}

function Assert-RuntimePathChain {
  param([string]$Path, [switch]$Directory)
  $fullPath = [IO.Path]::GetFullPath($Path)
  $current = Get-Item -LiteralPath $fullPath -Force -ErrorAction Stop
  if (($Directory -and $current -isnot [IO.DirectoryInfo]) -or (-not $Directory -and $current -isnot [IO.FileInfo])) {
    throw 'RUNTIME_PATH_TYPE_INVALID'
  }
  while ($null -ne $current) {
    if ($current.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'RUNTIME_PATH_REPARSE_DENIED' }
    $current = if ($current -is [IO.FileInfo]) { $current.Directory } else { $current.Parent }
  }
}

function Assert-RuntimeReleaseProtection {
  param([string]$Path, [switch]$Directory, [switch]$ReadOnly)
  $fullPath = [IO.Path]::GetFullPath($Path)
  $privateRootPath = [IO.Path]::GetFullPath((Join-Path $runtimeRoot 'private')).TrimEnd('\')
  $privateRoot = $privateRootPath + '\'
  if (-not [StringComparer]::OrdinalIgnoreCase.Equals($fullPath, $privateRootPath) -and
      -not $fullPath.StartsWith($privateRoot, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'RUNTIME_RELEASE_PATH_INVALID'
  }
  $item = Get-Item -LiteralPath $fullPath -Force
  if (($Directory -and $item -isnot [IO.DirectoryInfo]) -or (-not $Directory -and $item -isnot [IO.FileInfo])) { throw 'RUNTIME_RELEASE_PATH_INVALID' }
  if ($ReadOnly -and -not ($item.Attributes -band [IO.FileAttributes]::ReadOnly)) { throw 'RUNTIME_RELEASE_BACKUP_NOT_READONLY' }
  $current = $item
  while ($null -ne $current) {
    if ($current.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'RUNTIME_RELEASE_REPARSE_DENIED' }
    $current = if ($current -is [IO.FileInfo]) { $current.Directory } else { $current.Parent }
  }
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $sections = [Security.AccessControl.AccessControlSections]::Access -bor [Security.AccessControl.AccessControlSections]::Owner
  $acl = [IO.FileSystemAclExtensions]::GetAccessControl((Get-Item -LiteralPath $fullPath -Force), $sections)
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value -or ($Directory -and -not $acl.AreAccessRulesProtected)) {
    throw 'RUNTIME_RELEASE_ACL_OWNER_OR_PROTECTION_INVALID'
  }
  $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
  if ($rules.Count -eq 0) { throw 'RUNTIME_RELEASE_ACL_EMPTY' }
  foreach ($rule in $rules) {
    if ($rule.IdentityReference.Value -cne $sid.Value -or
        $rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or
        ($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -ne [Security.AccessControl.FileSystemRights]::FullControl -or
        ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -or
        ($Directory -and ($rule.InheritanceFlags -band [Security.AccessControl.InheritanceFlags]::ObjectInherit) -eq 0)) {
      throw 'RUNTIME_RELEASE_ACL_NOT_OWNER_ONLY'
    }
  }
}

function Enter-RuntimeUpdateLock {
  if ($null -ne $script:runtimeUpdateLock) { throw 'RUNTIME_OPERATION_LOCK_ALREADY_HELD' }
  $privateRoot = Join-Path $runtimeRoot 'private'
  $lockPath = Join-Path $privateRoot 'release-image-update.lock'
  Assert-RuntimeReleaseProtection $privateRoot -Directory
  try { $lock = [IO.File]::Open($lockPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None) }
  catch { throw 'RUNTIME_OPERATION_LOCK_UNAVAILABLE' }
  try {
    Assert-RuntimeReleaseProtection $lockPath
    $script:runtimeUpdateLock = $lock
    $script:runtimeUpdateLockPath = $lockPath
  } catch {
    $lock.Dispose()
    if ([IO.File]::Exists($lockPath)) { [IO.File]::Delete($lockPath) }
    throw
  }
}

function Exit-RuntimeUpdateLock {
  if ($null -eq $script:runtimeUpdateLock) { return }
  $lock = $script:runtimeUpdateLock
  $path = $script:runtimeUpdateLockPath
  $script:runtimeUpdateLock = $null
  $script:runtimeUpdateLockPath = $null
  $lock.Dispose()
  if ([IO.File]::Exists($path)) { [IO.File]::Delete($path) }
}

function Get-RuntimeProjectContainers {
  param([string[]]$Ids)
  if ($null -eq $Ids) {
    $Ids = @((Invoke-BoundedCommand 'docker.exe' @('container', 'ls', '--all', '--no-trunc', '--format', '{{.ID}}')) -split '\r?\n' | Where-Object { $_ })
  }
  if (@($Ids | Where-Object { $_ -cnotmatch '^[0-9a-f]{64}$' }).Count -or @($Ids | Select-Object -Unique).Count -ne $Ids.Count) {
    throw 'RUNTIME_CONTAINER_INVENTORY_INVALID'
  }
  if (-not $Ids.Count) { return @() }
  $format = '{"Id":{{json .Id}},"Name":{{json .Name}},"Created":{{json .Created}},"Image":{{json .Image}},"ImageRef":{{json .Config.Image}},"Running":{{json .State.Running}},"Status":{{json .State.Status}},"StartedAt":{{json .State.StartedAt}},"Project":{{json (index .Config.Labels "com.docker.compose.project")}},"Service":{{json (index .Config.Labels "com.docker.compose.service")}},"ConfigFiles":{{json (index .Config.Labels "com.docker.compose.project.config_files")}},"ConfigHash":{{json (index .Config.Labels "com.docker.compose.config-hash")}},"WorkingDir":{{json (index .Config.Labels "com.docker.compose.project.working_dir")}},"Mounts":{{json .Mounts}}}'
  $raw = Invoke-BoundedCommand 'docker.exe' (@('container', 'inspect', '--format', $format) + $Ids)
  $records = @($raw -split '\r?\n' | Where-Object { $_ } | ForEach-Object { $_ | ConvertFrom-Json })
  if ($records.Count -ne $Ids.Count) { throw 'RUNTIME_CONTAINER_INVENTORY_INCOMPLETE' }
  foreach ($id in $Ids) { if (@($records | Where-Object { $_.Id -ceq $id }).Count -ne 1) { throw 'RUNTIME_CONTAINER_INVENTORY_INCOMPLETE' } }
  return $records
}

function Assert-RuntimeProjectContainers {
  param([object[]]$Records, [string[]]$PreservedVolumes, [switch]$RequireFullServiceSet)
  $services = @('api', 'web', 'admin-panel', 'mongodb', 'leaf-postgres')
  $counts = @{}
  $volumeWriters = @{}
  foreach ($record in $Records) {
    $configOwned = Test-RuntimeServiceComposeFileSet $record.ConfigFiles $record.Service $record
    if ($record.Id -cnotmatch '^[0-9a-f]{64}$' -or -not $record.Created -or
        $record.Project -cne 'riverchat' -or $record.Service -cnotin $services -or
        -not $configOwned -or -not (Test-ComposeLabelPaths $record.WorkingDir @($runtimeRoot))) {
      throw 'RUNTIME_CONTAINER_OWNERSHIP_INVALID'
    }
    $counts[$record.Service] = 1 + [int]$counts[$record.Service]
    if ($counts[$record.Service] -ne 1) { throw 'RUNTIME_CONTAINER_SERVICE_DUPLICATE' }
    foreach ($mount in $record.Mounts) {
      if ($mount.Type -cne 'volume') { continue }
      if ($mount.Name -cnotin $PreservedVolumes) { throw 'RUNTIME_PRESERVED_VOLUME_OWNERSHIP_CHANGED' }
      $binding=Get-RuntimePreservedVolumeBinding ([string]$mount.Name)
      $expectedService=$binding.Service
      $expectedDestination=$binding.Destination
      if ( $record.Service -cne $expectedService -or $mount.Destination -cne $expectedDestination -or $volumeWriters.ContainsKey($mount.Name)) {
        throw 'RUNTIME_PRESERVED_VOLUME_OWNERSHIP_CHANGED'
      }
      $volumeWriters[$mount.Name] = $record.Id
    }
  }
  if ($RequireFullServiceSet) {
    if ($Records.Count -ne $services.Count -or $PreservedVolumes.Count -ne 3 -or $volumeWriters.Count -ne 3) { throw 'RUNTIME_PRIOR_SERVICE_SET_INVALID' }
    foreach ($service in $services) { if (-not $counts.ContainsKey($service)) { throw 'RUNTIME_PRIOR_SERVICE_SET_INVALID' } }
  }
  return $Records
}

function Get-RuntimeLockedComposeFiles {
  $files = @()
  for ($index = 0; $index -lt $script:composeArgs.Count; $index++) {
    if ($script:composeArgs[$index] -cne '--file') { continue }
    $index++
    if ($index -ge $script:composeArgs.Count) { throw 'RUNTIME_COMPOSE_IDENTITY_INVALID' }
    $files += [IO.Path]::GetFullPath([string]$script:composeArgs[$index])
  }
  if (-not (Test-RuntimeKnownComposeFileSet ($files -join ','))) {
    throw 'RUNTIME_COMPOSE_IDENTITY_INVALID'
  }
  return $files
}

function Test-RuntimeKnownComposeFileSet {
  param([string]$Actual)
  if($null -eq $script:runtimeProfile){return $false}
  foreach($data in @($script:runtimeProfile.Data,$script:priorRuntimeProfileData)){
    if($null -eq $data){continue}
    if(Test-ComposeLabelPaths $Actual @($data.composeFile)){return $true}
    foreach($service in $data.services.Values){
      if($service.Contains('migration') -and (Test-ComposeLabelPaths $Actual @($service.migration.configFiles))){return $true}
    }
  }
  return $false
}

function Test-RuntimeServiceComposeFileSet {
  param([string]$Actual,[string]$Service,[object]$Record)
  if($null -eq $script:runtimeProfile -or $null -eq $Record){return $false}
  foreach($data in @($script:runtimeProfile.Data,$script:priorRuntimeProfileData)){
    if($null -eq $data -or -not $data.services.Contains($Service)){continue}
    $expected=$data.services[$Service]
    if((Test-ComposeLabelPaths $Actual @($data.composeFile)) -and
      [string]$Record.ConfigHash -ceq $expected.configHash -and [string]$Record.ImageRef -ceq $expected.image -and [string]$Record.Image -ceq $expected.imageId){return $true}
    if($expected.Contains('migration')){
      $m=$expected.migration
      $migrationImageId=$expected.imageId
      if($Service -ceq 'api' -and $data.Contains('transition')){$migrationImageId=@($data.transition.priorServices|Where-Object name -CEQ 'api')[0].imageId}
      if([string]$Record.Image -ceq $migrationImageId -and [string]$Record.Id -ceq $m.containerId -and [string]$Record.ConfigHash -ceq $m.configHash -and
        [string]$Record.ImageRef -ceq $m.imageRef -and (Test-ComposeLabelPaths $Actual @($m.configFiles))){return $true}
    }
  }
  return $false
}

function Set-RuntimeComposeFiles {
  param([string[]]$Files)
  if(($Files -join ',') -cne $script:runtimeProfile.Data.composeFile){throw 'RUNTIME_COMPOSE_IDENTITY_INVALID'}
  $script:composeArgs=@(Get-RuntimeProfileComposeArguments $script:runtimeProfile.Data)
}


function Get-RuntimeContainerMountSignature {
  param($Record)
  $mountsProperty = $Record.PSObject.Properties['Mounts']
  if ($null -eq $mountsProperty) { throw 'RUNTIME_CONTAINER_MOUNTS_INVALID' }
  $signatures = @(
    foreach ($mount in @($mountsProperty.Value)) {
      if ($null -eq $mount) { throw 'RUNTIME_CONTAINER_MOUNT_INVALID' }
      $typeProperty = $mount.PSObject.Properties['Type']
      $destinationProperty = $mount.PSObject.Properties['Destination']
      $sourceProperty = $mount.PSObject.Properties['Source']
      $writableProperty = $mount.PSObject.Properties['RW']
      if ($null -eq $typeProperty -or $null -eq $destinationProperty -or
          $null -eq $sourceProperty -or $null -eq $writableProperty) {
        throw 'RUNTIME_CONTAINER_MOUNT_INVALID'
      }
      $nameProperty = $mount.PSObject.Properties['Name']
      $name = if ($null -ne $nameProperty) { [string]$nameProperty.Value } else { '' }
      '{0}|{1}|{2}|{3}|{4}' -f [string]$typeProperty.Value, $name,
        [string]$destinationProperty.Value, [string]$sourceProperty.Value, [string]$writableProperty.Value
    }
  )
  return (@($signatures | Sort-Object) -join "`n")
}

function Set-RuntimePlanProperty {
  param([object]$Plan, [string]$Name, $Value)
  $property = $Plan.PSObject.Properties[$Name]
  if ($null -eq $property) {
    $Plan | Add-Member -MemberType NoteProperty -Name $Name -Value $Value
  } else {
    $property.Value = $Value
  }
}

function Test-RuntimeLockedRecordConfig {
  param([object]$Record, [object]$Plan, [string[]]$PlannedConfigFiles)
  if (Test-ComposeLabelPaths ([string]$Record.ConfigFiles) $PlannedConfigFiles) { return $true }
  $baseline = $Plan.PSObject.Properties['ComposeBaselineRecords']
  if ($null -eq $baseline) { return $false }
  $prior = @($baseline.Value | Where-Object { [string]$_.Id -ceq [string]$Record.Id })
  if ($prior.Count -ne 1) { return $false }
  if (-not (Test-RuntimeKnownComposeFileSet ([string]$Record.ConfigFiles))) { return $false }
  foreach ($property in @('Id', 'Created', 'StartedAt', 'Service', 'Image', 'ImageRef', 'Running', 'Status', 'Project', 'ConfigFiles', 'ConfigHash', 'WorkingDir')) {
    if ([string]$prior[0].$property -cne [string]$Record.$property) { return $false }
  }
  return (Get-RuntimeContainerMountSignature $prior[0]) -ceq (Get-RuntimeContainerMountSignature $Record)
}

function Assert-RuntimeLockedComposeInventory {
  param([object[]]$Inventory, [object]$Plan, [string[]]$PreservedVolumes)
  if ($null -eq $Plan.ComposeConfigFiles -or @($Plan.ComposeConfigFiles).Count -eq 0 -or
      $Plan.ComposeProject -cne 'riverchat' -or
      -not [StringComparer]::OrdinalIgnoreCase.Equals([string]$Plan.ComposeWorkingDir, [IO.Path]::GetFullPath($runtimeRoot))) {
    throw 'RUNTIME_COMPOSE_IDENTITY_INVALID'
  }
  $plannedConfigFiles = @($Plan.ComposeConfigFiles | ForEach-Object { [IO.Path]::GetFullPath([string]$_) })
  if (-not (Test-RuntimeKnownComposeFileSet ($plannedConfigFiles -join ','))) {
    throw 'RUNTIME_COMPOSE_IDENTITY_INVALID'
  }
  foreach ($record in $Inventory) {
    $claimsRuntimeFiles = Test-RuntimeKnownComposeFileSet ([string]$record.ConfigFiles)
    if ($record.Project -cne 'riverchat' -and
        (@($record.Mounts | Where-Object { $_.Type -ceq 'volume' -and $_.Name -cin $PreservedVolumes }).Count -gt 0)) {
      throw 'RUNTIME_PRESERVED_VOLUME_IN_USE'
    }
    if ($record.Project -ceq 'riverchat' -or $claimsRuntimeFiles) {
      if ($record.Project -cne $Plan.ComposeProject -or
          -not (Test-RuntimeLockedRecordConfig $record $Plan $plannedConfigFiles) -or
          -not (Test-ComposeLabelPaths ([string]$record.WorkingDir) @($Plan.ComposeWorkingDir))) {
        throw 'RUNTIME_CONTAINER_OWNERSHIP_INVALID'
      }
    }
  }
  $projectRecords = @($Inventory | Where-Object Project -CEQ $Plan.ComposeProject)
  $projectRecords = @(Assert-RuntimeProjectContainers $projectRecords $PreservedVolumes)
  foreach ($record in $projectRecords) {
    if (-not (Test-RuntimeLockedRecordConfig $record $Plan $plannedConfigFiles) -or
        -not (Test-ComposeLabelPaths ([string]$record.WorkingDir) @($Plan.ComposeWorkingDir))) {
      throw 'RUNTIME_CONTAINER_OWNERSHIP_INVALID'
    }
  }
  return $projectRecords
}

function Get-RuntimeBytesHash([byte[]]$Bytes) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($sha.ComputeHash($Bytes)).Replace('-', '').ToLowerInvariant() }
  finally { $sha.Dispose() }
}

function Assert-RuntimeApiOnlyScope([object]$Plan) {
  if ($null -eq $Plan -or $Plan.ApiOnlyActivation -ne $true) { return }
  $expectedServices = @('api', 'web', 'admin-panel', 'mongodb', 'leaf-postgres')
  $prior = @($Plan.PriorContainers)
  $current = @($Plan.InvocationRecords)
  if ($prior.Count -ne $expectedServices.Count -or $current.Count -ne $expectedServices.Count) {
    throw 'RUNTIME_API_ONLY_SERVICE_SCOPE_INVALID'
  }
  foreach ($service in $expectedServices) {
    $priorService = @($prior | Where-Object Service -CEQ $service)
    $currentService = @($current | Where-Object Service -CEQ $service)
    if ($priorService.Count -ne 1 -or $currentService.Count -ne 1) { throw 'RUNTIME_API_ONLY_SERVICE_SCOPE_INVALID' }
    if ($service -cin @('admin-panel', 'mongodb', 'leaf-postgres')) {
      foreach ($property in @('Id', 'Created', 'StartedAt', 'Image', 'ImageRef', 'Running', 'Status')) {
        if ([string]$priorService[0].$property -cne [string]$currentService[0].$property) {
          throw 'RUNTIME_API_ONLY_UNRELATED_SERVICE_CHANGED'
        }
      }
    }
  }
  $api = @($current | Where-Object Service -CEQ 'api')[0]
  if ($api.ImageRef -cne $Plan.ApiOnlyExpectedImage) { throw 'RUNTIME_API_ONLY_IMAGE_MISMATCH' }
  $priorWeb = @($prior | Where-Object Service -CEQ 'web')[0]
  $currentWeb = @($current | Where-Object Service -CEQ 'web')[0]
  foreach ($property in @('Id', 'Created', 'StartedAt', 'Image', 'ImageRef', 'Running', 'Status')) {
    if ([string]$priorWeb.$property -cne [string]$currentWeb.$property) {
      throw 'RUNTIME_API_ONLY_UNRELATED_SERVICE_CHANGED'
    }
  }
}

function Assert-RuntimeApiOnlyBaseline([object[]]$Records) {
  $expectedServices = @('api', 'web', 'admin-panel', 'mongodb', 'leaf-postgres')
  if ($Records.Count -ne $expectedServices.Count) { throw 'RUNTIME_API_ONLY_BASELINE_INVALID' }
  foreach ($service in $expectedServices) {
    $container = @($Records | Where-Object Service -CEQ $service)
    if ($container.Count -ne 1) { throw 'RUNTIME_API_ONLY_BASELINE_NOT_RUNNING' }
    # A failed API activation must be recoverable without restarting the other services.
    if ($service -ceq 'api' -and $container[0].Running -eq $false -and $container[0].Status -ceq 'exited') { continue }
    if ($container[0].Running -ne $true -or $container[0].Status -cne 'running') {
      throw 'RUNTIME_API_ONLY_BASELINE_NOT_RUNNING'
    }
  }
}


function New-RuntimeStartupPlan {
  param($Release)
  Set-RuntimePhase 'startup-preflight'
  Assert-RuntimeReleaseProtection $profilePath
  $currentHash = Get-RuntimeFileHash $profilePath
  $inventory = @(Get-RuntimeProjectContainers)
  foreach ($record in $inventory) {
    if ($record.Project -cne 'riverchat' -and @($record.Mounts | Where-Object { $_.Type -ceq 'volume' -and $_.Name -cin $Release.volumes }).Count) {
      throw 'RUNTIME_PRESERVED_VOLUME_IN_USE'
    }
  }
  $projectContainers = @($inventory | Where-Object Project -CEQ 'riverchat')
  $owned = @(Assert-RuntimeProjectContainers $projectContainers $Release.volumes )
  $mode = if ($owned.Count) { 'existing-runtime' } else { 'new-install' }
  return [pscustomobject]@{
    Mode = $mode; ApiOnlyActivation = $false; ApiOnlyExpectedImage = $null
    TargetHash = $currentHash; PriorIds = @($owned | ForEach-Object { $_.Id })
    BaselineIds = @($owned | ForEach-Object { $_.Id }); PriorContainers = $owned
    ComposeBaselineIds = $null; InvocationContainerIds = @(); InvocationCreatedContainerIds = @()
    PreservedVolumes = @($Release.volumes)
  }
}


function Stop-RuntimeFailedFeature {
  param([object]$Plan, $Release, [string]$FailurePhase)
  if ($null -eq $Plan) { throw 'RUNTIME_FAILURE_INVENTORY_UNVERIFIED' }
  $verified = $Plan.PSObject.Properties['InvocationSnapshotVerified']
  if ($null -eq $verified -or $verified.Value -isnot [bool] -or $verified.Value -ne $true) { throw 'RUNTIME_FAILURE_INVENTORY_UNVERIFIED' }
  $inventory = @(Get-RuntimeProjectContainers)
  $records = @(Assert-RuntimeLockedComposeInventory $inventory $Plan $Release.volumes)
  Assert-RuntimeInvocationContainerSnapshot $Plan $records
  # Only the feature whose readiness failed is contained. Databases and other
  # working services are never stopped as a release-version recovery action.
  $service = if ($Plan.ApiOnlyActivation -eq $true) { 'api' }
    elseif ($FailurePhase -ceq 'admin-health') { 'admin-panel' }
    else { 'api' }
  $targets = @($records | Where-Object Service -CEQ $service)
  if (-not $targets.Count) { return 'not-created' }
  if ($targets.Count -ne 1) { throw 'RUNTIME_FAILURE_SERVICE_IDENTITY_INVALID' }
  $target = $targets[0]
  $proof = @($Plan.InvocationRecords | Where-Object Id -CEQ $target.Id)
  if ($proof.Count -ne 1) { throw 'RUNTIME_FAILURE_CONTAINER_PROOF_MISSING' }
  foreach ($property in @('Created', 'StartedAt', 'Service', 'Image', 'ImageRef')) {
    if ([string]$target.$property -cne [string]$proof[0].$property) { throw 'RUNTIME_FAILURE_CONTAINER_IDENTITY_CHANGED' }
  }
  if (-not $target.Running) { return 'already-stopped' }
  $baseline = @($Plan.ComposeBaselineRecords | Where-Object Id -CEQ $target.Id)
  if ($FailurePhase -ceq 'compose-readiness' -and $baseline.Count -eq 1 -and
      $baseline[0].Running -eq $true -and $baseline[0].StartedAt -ceq $target.StartedAt) {
    return 'unchanged-service-preserved'
  }
  $current = @(Get-CooperativeStopRecords @($target.Id))
  if ($current.Count -ne 1) { throw 'RUNTIME_FAILURE_CONTAINER_PROOF_MISSING' }
  Assert-CooperativeStopOwnership $current[0]
  foreach ($property in @('Created', 'StartedAt', 'Service', 'Image')) {
    if ([string]$current[0].$property -cne [string]$target.$property) { throw 'RUNTIME_FAILURE_CONTAINER_IDENTITY_CHANGED' }
  }
  # The existing cooperative stop validates provenance, volume isolation and
  # clean exit. A missing proof remains an explicit failure; never force-kill.
  Stop-CooperativeNativeRuntime -Services @($service) -ExpectedTargets @($target) | Out-Null
  $after = @(Get-CooperativeStopRecords @($target.Id))
  if ($after.Count -ne 1) { throw 'RUNTIME_FAILURE_STOP_UNVERIFIED' }
  Assert-CooperativeStopOwnership $after[0]
  foreach ($property in @('Created', 'StartedAt', 'Service', 'Image')) {
    if ([string]$after[0].$property -cne [string]$target.$property) { throw 'RUNTIME_FAILURE_STOP_UNVERIFIED' }
  }
  Assert-CooperativeStopCleanExit $after[0] 'RUNTIME_FAILURE_STOP_UNVERIFIED'
  return 'stopped'
}

function Assert-RuntimeInvocationContainerSnapshot {
  param([object]$Plan, [object[]]$Records)
  $expectedIds = @($Plan.InvocationContainerIds | Sort-Object)
  $actualIds = @($Records | ForEach-Object { [string]$_.Id } | Sort-Object)
  if ((-not $expectedIds.Count -and ($null -eq $Plan.InvocationSnapshotVerified -or $Plan.InvocationSnapshotVerified -ne $true)) -or
      ($actualIds -join "`n") -cne ($expectedIds -join "`n")) {
    throw 'RUNTIME_INVOCATION_CONTAINER_OWNERSHIP_CHANGED'
  }
}

function Set-RuntimeInvocationContainerSnapshot {
  param([object]$Plan, [string[]]$PreservedVolumes)
  if ($null -eq $script:runtimeUpdateLock) { throw 'RUNTIME_OPERATION_LOCK_REQUIRED' }
  if ($null -eq $Plan.ComposeBaselineIds) { throw 'RUNTIME_INVOCATION_BASELINE_SNAPSHOT_MISSING' }
  $inventory = @(Get-RuntimeProjectContainers)
  $records = @(Assert-RuntimeLockedComposeInventory $inventory $Plan $PreservedVolumes)
  $records = @(Assert-RuntimeProjectContainers $records $PreservedVolumes -RequireFullServiceSet)
  $ids = @($records | ForEach-Object { [string]$_.Id })
  if (@($ids | Select-Object -Unique).Count -ne $ids.Count -or
      ($Plan.Mode -ceq 'new-install' -and @($Plan.ComposeBaselineIds).Count -ne 0)) {
    throw 'RUNTIME_INVOCATION_CONTAINER_OWNERSHIP_CHANGED'
  }
  $baselineIds = @($Plan.ComposeBaselineIds | ForEach-Object { [string]$_ })
  if ($Plan.Mode -ceq 'existing-runtime') {
    $baselineIdsSorted = (@($baselineIds | Sort-Object) -join "`n")
    $priorIdsSorted = (@($Plan.PriorIds | ForEach-Object { [string]$_ } | Sort-Object) -join "`n")
    if ($baselineIdsSorted -cne $priorIdsSorted) { throw 'RUNTIME_INVOCATION_CONTAINER_OWNERSHIP_CHANGED' }
  }
  $baselineSet = @{}
  foreach ($id in $baselineIds) { $baselineSet[$id] = $true }
  $Plan.InvocationCreatedContainerIds = @($ids | Where-Object { -not $baselineSet.ContainsKey($_) })
  if ($Plan.Mode -ceq 'new-install' -and -not @($Plan.InvocationCreatedContainerIds).Count) {
    throw 'RUNTIME_INVOCATION_CREATED_CONTAINER_PROOF_MISSING'
  }
  $Plan.InvocationContainerIds = $ids
  Set-RuntimePlanProperty $Plan 'InvocationSnapshotVerified' $true
  Set-RuntimePlanProperty $Plan 'InvocationRecords' @($records)
}

function Set-RuntimeFailedComposeSnapshot {
  param([object]$Plan, [string[]]$PreservedVolumes)
  if ($null -eq $script:runtimeUpdateLock) { throw 'RUNTIME_OPERATION_LOCK_REQUIRED' }
  if ($null -eq $Plan.ComposeBaselineIds -or $null -eq $Plan.ComposeBaselineRecords) {
    throw 'RUNTIME_INVOCATION_BASELINE_SNAPSHOT_MISSING'
  }
  $baselineIds = @($Plan.ComposeBaselineIds | ForEach-Object { [string]$_ })
  if (@($baselineIds | Where-Object { $_ -cnotmatch '^[0-9a-f]{64}$' }).Count -or
      @($baselineIds | Select-Object -Unique).Count -ne $baselineIds.Count -or
      (@($Plan.ComposeBaselineRecords | ForEach-Object { [string]$_.Id } | Sort-Object) -join "`n") -cne (@($baselineIds | Sort-Object) -join "`n")) {
    throw 'RUNTIME_INVOCATION_BASELINE_SNAPSHOT_INVALID'
  }
  if ($Plan.Mode -ceq 'new-install' -and $baselineIds.Count -ne 0) { throw 'RUNTIME_STARTUP_BASELINE_CHANGED' }
  if ($Plan.Mode -ceq 'existing-runtime' -and
      (@($baselineIds | Sort-Object) -join "`n") -cne (@($Plan.PriorIds | ForEach-Object { [string]$_ } | Sort-Object) -join "`n")) {
    throw 'RUNTIME_STARTUP_BASELINE_CHANGED'
  }
  if ($Plan.Mode -cnotin @('new-install', 'existing-runtime')) { throw 'RUNTIME_INVOCATION_PLAN_INVALID' }

  $inventory = @(Get-RuntimeProjectContainers)
  $records = @(Assert-RuntimeLockedComposeInventory $inventory $Plan $PreservedVolumes)
  $baselineById = @{}
  foreach ($baseline in $Plan.ComposeBaselineRecords) { $baselineById[[string]$baseline.Id] = $baseline }
  foreach ($record in $records) {
    if (-not $baselineById.ContainsKey([string]$record.Id)) { continue }
    $baseline = $baselineById[[string]$record.Id]
    if ($record.Created -cne $baseline.Created -or $record.Service -cne $baseline.Service -or
        $record.Image -cne $baseline.Image -or $record.ImageRef -cne $baseline.ImageRef -or
        (Get-RuntimeContainerMountSignature $record) -cne (Get-RuntimeContainerMountSignature $baseline)) {
      throw 'RUNTIME_INVOCATION_CONTAINER_OWNERSHIP_CHANGED'
    }
  }
  $ids = @($records | ForEach-Object { [string]$_.Id })
  if (@($ids | Select-Object -Unique).Count -ne $ids.Count) { throw 'RUNTIME_CONTAINER_INVENTORY_INVALID' }
  $baselineSet = @{}
  foreach ($id in $baselineIds) { $baselineSet[$id] = $true }
  $Plan.InvocationContainerIds = $ids
  $Plan.InvocationCreatedContainerIds = @($ids | Where-Object { -not $baselineSet.ContainsKey($_) })
  Set-RuntimePlanProperty $Plan 'InvocationRecords' @($records)
  Set-RuntimePlanProperty $Plan 'InvocationSnapshotVerified' $true
}

function Set-RuntimeInvocationContainerBaseline {
  param([object]$Plan, [object[]]$Records)
  if ($null -eq $script:runtimeUpdateLock) { throw 'RUNTIME_OPERATION_LOCK_REQUIRED' }
  if ($null -eq $Records) { throw 'RUNTIME_INVOCATION_BASELINE_SNAPSHOT_MISSING' }
  $records = @($Records | Where-Object Project -CEQ 'riverchat')
  $ids = @($records | ForEach-Object { [string]$_.Id })
  if (@($ids | Where-Object { $_ -cnotmatch '^[0-9a-f]{64}$' }).Count -or
      @($ids | Select-Object -Unique).Count -ne $ids.Count) {
    throw 'RUNTIME_INVOCATION_BASELINE_SNAPSHOT_INVALID'
  }
  if ($Plan.Mode -ceq 'new-install' -and $ids.Count) { throw 'RUNTIME_STARTUP_BASELINE_CHANGED' }
  if ($Plan.Mode -ceq 'existing-runtime') {
    $baselineIdsSorted = (@($ids | Sort-Object) -join "`n")
    $priorIdsSorted = (@($Plan.PriorIds | ForEach-Object { [string]$_ } | Sort-Object) -join "`n")
    if ($baselineIdsSorted -cne $priorIdsSorted) { throw 'RUNTIME_STARTUP_BASELINE_CHANGED' }
  }
  if ($Plan.Mode -cnotin @('new-install', 'existing-runtime')) { throw 'RUNTIME_INVOCATION_PLAN_INVALID' }
  # This before/after proof assumes the locked native runtime is the only supported writer.
  # Docker inspection cannot establish creator identity for direct, concurrent Compose use.
  $Plan.ComposeBaselineIds = $ids
  Set-RuntimePlanProperty $Plan 'ComposeBaselineRecords' @($records)
  Set-RuntimePlanProperty $Plan 'ComposeProject' 'riverchat'
  Set-RuntimePlanProperty $Plan 'ComposeWorkingDir' ([IO.Path]::GetFullPath($runtimeRoot))
  Set-RuntimePlanProperty $Plan 'ComposeConfigFiles' @(Get-RuntimeLockedComposeFiles)
  Set-RuntimePlanProperty $Plan 'InvocationSnapshotVerified' $false
  Set-RuntimePlanProperty $Plan 'InvocationRecords' @()
}

function Assert-RuntimeStartupBaseline {
  param([object]$Plan, [string[]]$PreservedVolumes)
  $inventory = @(Get-RuntimeProjectContainers)
  foreach ($record in $inventory) {
    if ($record.Project -cne 'riverchat' -and @($record.Mounts | Where-Object { $_.Type -ceq 'volume' -and $_.Name -cin $PreservedVolumes }).Count) {
      throw 'RUNTIME_PRESERVED_VOLUME_IN_USE'
    }
  }
  $current = @($inventory | Where-Object Project -CEQ 'riverchat')
  if ($Plan.Mode -ceq 'new-install') {
    if ($current.Count) { throw 'RUNTIME_STARTUP_BASELINE_CHANGED' }
    return $current
  }
  if ($Plan.Mode -cne 'existing-runtime') { throw 'RUNTIME_INVOCATION_PLAN_INVALID' }
  $current = @(Assert-RuntimeProjectContainers $current $PreservedVolumes -RequireFullServiceSet:($Plan.ApiOnlyActivation -eq $true))
  if ($current.Count -ne $Plan.PriorContainers.Count -or
      (@($current | ForEach-Object Id | Sort-Object) -join "`n") -cne (@($Plan.PriorIds | Sort-Object) -join "`n")) {
    throw 'RUNTIME_STARTUP_BASELINE_CHANGED'
  }
  foreach ($record in $current) {
    $prior = @($Plan.PriorContainers | Where-Object Id -CEQ $record.Id)
    if ($prior.Count -ne 1) { throw 'RUNTIME_STARTUP_BASELINE_CHANGED' }
    $volumeMounts = @($record.Mounts | Where-Object Type -CEQ 'volume' | ForEach-Object { "$($_.Name)|$($_.Destination)|$($_.Source)" } | Sort-Object) -join "`n"
    $priorVolumeMounts = @($prior[0].Mounts | Where-Object Type -CEQ 'volume' | ForEach-Object { "$($_.Name)|$($_.Destination)|$($_.Source)" } | Sort-Object) -join "`n"
    if ($record.Created -cne $prior[0].Created -or $record.StartedAt -cne $prior[0].StartedAt -or
        $record.Service -cne $prior[0].Service -or $record.Image -cne $prior[0].Image -or
        $record.ImageRef -cne $prior[0].ImageRef -or $record.Running -ne $prior[0].Running -or
        $record.Status -cne $prior[0].Status -or $volumeMounts -cne $priorVolumeMounts) {
      throw 'RUNTIME_STARTUP_BASELINE_CHANGED'
    }
  }
  return $current
}

function Set-RuntimeInvocationContainerSnapshotAfterCompose {
  param([object]$Plan, [string[]]$PreservedVolumes, [Diagnostics.Stopwatch]$Clock, [int]$TimeoutSeconds)
  $transientInventoryErrors = @(
    'RUNTIME_CONTAINER_INVENTORY_INCOMPLETE',
    'RUNTIME_CONTAINER_SERVICE_DUPLICATE',
    'RUNTIME_PRIOR_SERVICE_SET_INVALID'
  )
  while ($true) {
    try {
      Set-RuntimeInvocationContainerSnapshot $Plan $PreservedVolumes
      return
    } catch {
      $failure = $_
      $remainingMilliseconds = ($TimeoutSeconds * 1000) - $Clock.ElapsedMilliseconds
      if ($failure.Exception.Message -cnotin $transientInventoryErrors -or $remainingMilliseconds -le 0) {
        throw $failure
      }
      Start-Sleep -Milliseconds ([int][Math]::Min(250, $remainingMilliseconds))
    }
  }
}

function Invoke-RuntimeComposeMutation {
  param([object]$Plan, [string[]]$PreservedVolumes, [string[]]$Arguments, [int]$TimeoutSeconds)
  $script:composeFailureSnapshotVerified = $false
  $script:composeSnapshotFailureCause = $null
  $script:composeSnapshotContainmentCause = $null
  $script:composeSnapshotFailureLine = 0
  $script:composeSnapshotContainmentLine = 0
  try {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $output = Invoke-Compose $Arguments $TimeoutSeconds
    Set-RuntimeInvocationContainerSnapshotAfterCompose $Plan $PreservedVolumes $clock $TimeoutSeconds
    Assert-RuntimeApiOnlyScope $Plan
    $script:composeFailureSnapshotVerified = $true
    return $output
  } catch {
    $failure = $_
    $script:composeSnapshotFailureCause = Get-SafeRuntimeFailureCode $failure.Exception.Message
    if ($failure.InvocationInfo -and $failure.InvocationInfo.ScriptLineNumber -gt 0) {
      $script:composeSnapshotFailureLine = [int]$failure.InvocationInfo.ScriptLineNumber
    }
    $failureDiagnostic = $script:lastRuntimeCommandDiagnostic
    if ($Plan.ApiOnlyActivation -eq $true -and $failure.Exception.Message -like 'RUNTIME_API_ONLY_*') {
      $script:composeFailureSnapshotVerified = $false
      $script:lastRuntimeCommandDiagnostic = $failureDiagnostic
      throw $failure
    }
    try {
      Set-RuntimeFailedComposeSnapshot $Plan $PreservedVolumes
      $script:composeFailureSnapshotVerified = $true
    } catch {
      $script:composeFailureSnapshotVerified = $false
      $script:composeSnapshotContainmentCause = Get-SafeRuntimeFailureCode $_.Exception.Message
      if ($_.InvocationInfo -and $_.InvocationInfo.ScriptLineNumber -gt 0) {
        $script:composeSnapshotContainmentLine = [int]$_.InvocationInfo.ScriptLineNumber
      }
      $script:lastRuntimeCommandDiagnostic = $failureDiagnostic
      throw 'RUNTIME_COMPOSE_FAILURE_INVENTORY_UNVERIFIED'
    }
    $script:lastRuntimeCommandDiagnostic = $failureDiagnostic
    throw $failure
  }
}

function Invoke-RuntimePostStartChecks {
  param($Release, [string]$PreviousApiContainer, [string]$ApiContainer, [object]$StartupPlan)
  if (-not $ApiContainer) { throw 'RUNTIME_API_CONTAINER_ID_MISSING' }
  if ($PreviousApiContainer -cne $ApiContainer) {
    if ($null -ne $StartupPlan -and $StartupPlan.ApiOnlyActivation -eq $true) {
      # The web gateway uses Docker DNS with a five-second cache; keep its identity
      # stable and let that bounded cache expire after the API container is ready.
      Start-Sleep -Seconds 6
    } else {
      $arguments = @('up', '--detach', '--no-build', '--pull', 'never', '--force-recreate', '--wait', '--wait-timeout', '60', 'web')
      if ($null -ne $StartupPlan) {
        [void](Invoke-RuntimeComposeMutation $StartupPlan $Release.volumes $arguments 90)
      } else {
        [void](Invoke-Compose $arguments 90)
      }
    }
  }
  if ($null -ne $StartupPlan) { Assert-RuntimeApiOnlyScope $StartupPlan }
  Set-RuntimePhase 'post-start-ownership'
  Assert-RuntimePorts -PreservedVolumes $Release.volumes -RequirePublishedPorts
  Set-RuntimePhase 'pair-readiness'
  [void](Invoke-BoundedCommand 'node.exe' @((Join-Path $runtimeRoot 'pair.cjs')))
  Set-RuntimePhase 'admin-health'
  $health = Invoke-WebRequest -Uri 'http://127.0.0.1:3050/health' -TimeoutSec 10 -MaximumRedirection 0
  if ($health.StatusCode -ne 200) { throw 'RUNTIME_ADMIN_HEALTH_FAILED' }
}

function Assert-RenderedRuntimePorts {
  param($Configuration)
  $services = $Configuration.PSObject.Properties['services']
  if ($null -eq $services -or $null -eq $services.Value) { throw 'RUNTIME_CONFIG_SERVICES_MISSING' }
  $expectedBindings = @{
    api = @{HostPort = '33080'; ContainerPort = '33080'; Protocol = 'tcp'}
    web = @{HostPort = '33090'; ContainerPort = '80'; Protocol = 'tcp'}
    'admin-panel' = @{HostPort = '3050'; ContainerPort = '3000'; Protocol = 'tcp'}
  }
  $found = @{}
  foreach ($service in $services.Value.PSObject.Properties) {
    $portsProperty = $service.Value.PSObject.Properties['ports']
    if ($null -eq $portsProperty -or $null -eq $portsProperty.Value) { continue }
    $ports = @($portsProperty.Value)
    if (-not $ports.Count) { continue }
    $expected = $expectedBindings[$service.Name]
    if ($null -eq $expected) { throw "RUNTIME_UNEXPECTED_PUBLISHED_PORT:$($service.Name)" }
    if ($ports.Count -ne 1) { throw "RUNTIME_PORT_CONFIGURATION_INVALID:$($expected.HostPort)" }
    $port = $ports[0]
    if ((Get-ComposeLabel $port 'host_ip') -cne '127.0.0.1' -or
        (Get-ComposeLabel $port 'published') -cne $expected.HostPort -or
        (Get-ComposeLabel $port 'target') -cne $expected.ContainerPort -or
        (Get-ComposeLabel $port 'protocol') -cne $expected.Protocol) {
      throw "RUNTIME_PORT_CONFIGURATION_INVALID:$($expected.HostPort)"
    }
    $found[$service.Name] = $true
  }
  foreach ($serviceName in $expectedBindings.Keys) {
    if (-not $found.ContainsKey($serviceName)) {
      throw "RUNTIME_PORT_CONFIGURATION_MISSING:$($expectedBindings[$serviceName].HostPort)"
    }
  }
}

function Write-RuntimeOptionalFeatureStatus {
  param([string]$Feature, [string]$State, [string]$Reason)
  foreach ($value in @($Feature, $State, $Reason)) {
    if ($value -cnotmatch '^[a-z][a-z0-9-]{0,47}$') { throw 'RUNTIME_OPTIONAL_FEATURE_STATUS_INVALID' }
  }
  [Console]::Out.WriteLine("RUNTIME_OPTIONAL_FEATURE; feature=$Feature; state=$State; reason=$Reason")
}



function Assert-RuntimeApiRenderedImage {
  param([object]$Configuration)
  if ([string]::IsNullOrEmpty($ApiImage)) { return }
  $servicesProperty = $Configuration.PSObject.Properties['services']
  $services = if ($null -ne $servicesProperty) { $servicesProperty.Value } else { $null }
  $apiProperty = if ($null -ne $services) { $services.PSObject.Properties['api'] } else { $null }
  $api = if ($null -ne $apiProperty) { $apiProperty.Value } else { $null }
  $imageProperty = if ($null -ne $api) { $api.PSObject.Properties['image'] } else { $null }
  $image = if ($null -ne $imageProperty) { [string]$imageProperty.Value } else { '' }
  if ($image -cne $ApiImage) { throw 'RUNTIME_API_RENDERED_IMAGE_MISMATCH' }
}



function Test-RuntimePrerequisites {
  Set-RuntimePhase 'profile-verification'
  if ($null -eq $script:runtimeProfile) { throw 'RUNTIME_PROFILE_REQUIRED' }
  $data=$script:runtimeProfile.Data
  foreach($field in @('logRoot','volumes','dependencies','ownedDependencies')) { if(-not $data.Contains($field)){throw 'RUNTIME_PROFILE_METADATA_REQUIRED'} }
  if(-not [IO.Path]::IsPathFullyQualified($data.logRoot) -or @($data.volumes).Count -ne 3 -or @($data.volumes|Select-Object -Unique).Count -ne 3){throw 'RUNTIME_PROFILE_METADATA_INVALID'}
  Assert-RuntimePathChain -Path $data.logRoot -Directory
  Set-RuntimePhase 'compose-validation'
  [void](Invoke-Compose @('config','--quiet'))
  try{$rendered=ConvertFrom-Json (Invoke-Compose @('config','--format','json'))}catch{throw 'RUNTIME_CONFIG_RENDER_INVALID'}
  Assert-RenderedRuntimePorts $rendered
  foreach($network in $rendered.networks.PSObject.Properties){
    if((Get-RuntimeContractProperty $network.Value 'external') -eq $true){
      $name=[string]$network.Value.name
      if([string]::IsNullOrWhiteSpace($name)){throw 'RUNTIME_PROFILE_NETWORK_INVALID'}
      $actual=(Invoke-BoundedCommand 'docker.exe' @('network','inspect','--format','{{.Name}}',$name)).Trim()
      if($actual -cne $name){throw 'RUNTIME_PROFILE_NETWORK_MISSING'}
    }
  }
  if($null -ne $script:runtimeMountInputLocks){foreach($handle in $script:runtimeMountInputLocks){$handle.Dispose()}}
  $script:runtimeMountInputLocks=Assert-RuntimeProfileMountInputs -ProfileData $data -RenderedConfiguration $rendered -AssertPathChain {param($path,$directory) Assert-RuntimePathChain -Path $path -Directory:$directory} -AssertProtected {param($path) Assert-RuntimeProfileSensitiveInput $path}
  foreach($name in $data.services.Keys){
    $expected=$data.services[$name]
    $hashes=@([regex]::Matches((Invoke-Compose @('config','--hash',$name)), ('(?m)^'+[regex]::Escape($name)+'\s+(?<hash>[a-f0-9]{64})\s*$'))|ForEach-Object {$_.Groups['hash'].Value})
    if($hashes.Count -ne 1 -or $hashes[0] -cne $expected.configHash){throw 'RUNTIME_PROFILE_SERVICE_HASH_MISMATCH'}
    if([string]$rendered.services.$name.image -cne $expected.image){throw 'RUNTIME_PROFILE_SERVICE_IMAGE_MISMATCH'}
    $imageId=(Invoke-BoundedCommand 'docker.exe' @('image','inspect','--format','{{.Id}}',$expected.image)).Trim()
    if($imageId -cne $expected.imageId){throw 'RUNTIME_PROFILE_IMAGE_ID_MISMATCH'}
  }
  foreach($volume in $data.volumes){[void](Invoke-BoundedCommand 'docker.exe' @('volume','inspect','--format','{{.Name}}',$volume))}
  Test-RuntimeProfileDependencies
  Assert-RuntimePorts -PreservedVolumes $data.volumes
  return [pscustomobject]@{images=@($data.services.Values.image);volumes=@($data.volumes);logRoot=$data.logRoot}
}

function Get-RuntimeDockerRemainingMilliseconds {
  param([Diagnostics.Stopwatch]$Clock, [int]$TimeoutSeconds = 60)
  return ($TimeoutSeconds * 1000) - $Clock.ElapsedMilliseconds
}

function Install-RuntimeStartupTask {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
  $shellCandidates = @(
    (Join-Path $env:ProgramFiles 'PowerShell\7\pwsh.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\PowerShell\7\pwsh.exe'),
    (Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\pwsh.exe')
  )
  $shell = $shellCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
  if (-not $shell) { throw 'RUNTIME_STABLE_POWERSHELL_7_REQUIRED' }
  $rootScript = Join-Path $repoRoot 'start-leaf-chat.ps1'
  if ((Get-Content -LiteralPath $rootScript -Raw) -notmatch 'scripts[\\/]start-native-runtime\.ps1') { throw 'RUNTIME_ROOT_CUTOVER_REQUIRED' }
  $arguments = '-NoProfile -File "{0}" -FromStartupTask' -f $rootScript
  $action = New-ScheduledTaskAction -Execute $shell -Argument $arguments -WorkingDirectory $repoRoot
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $identity
  $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 45)
  $principal = New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName 'LEAF Local Chat Startup' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
  $task = Get-ScheduledTask -TaskName 'LEAF Local Chat Startup'
  if ($task.Actions.Count -ne 1 -or $task.Actions[0].Execute -cne $shell -or $task.Actions[0].Arguments -cne $arguments -or $task.Actions[0].WorkingDirectory -cne $repoRoot) { throw 'RUNTIME_STARTUP_TASK_MISMATCH' }
}

function Wait-RuntimeDocker {
  param([ValidateRange(10, 600)][int]$TimeoutSeconds = 60)
  Set-RuntimePhase 'docker-readiness'
  $clock = [Diagnostics.Stopwatch]::StartNew()
  try {
    while ($true) {
      $remaining = Get-RuntimeDockerRemainingMilliseconds $clock $TimeoutSeconds
      # Reserve the bounded command's five-second process cleanup within the deadline.
      if ($remaining -lt 6000) { throw 'RUNTIME_DOCKER_READINESS_TIMEOUT' }
      $probeSeconds = [int][Math]::Min(5, [Math]::Floor(($remaining - 5000) / 1000))
      try {
        $version = Invoke-BoundedCommand 'docker.exe' @('info', '--format', '{{.ServerVersion}}') $probeSeconds
        if (-not [string]::IsNullOrWhiteSpace($version)) { return }
      } catch {
        if ($_.Exception.Message -notin @('RUNTIME_COMMAND_FAILED', 'RUNTIME_COMMAND_TIMEOUT')) { throw }
        if ($script:lastRuntimeCommandDiagnostic -in @(
          'WSL_DATA_DISK_MISSING',
          'WSL_COMPONENT_METADATA_MISSING',
          'DOCKER_STORAGE_EXHAUSTED',
          'TLS_CERTIFICATE_INVALID',
          'ACCESS_DENIED'
        )) {
          throw 'RUNTIME_DOCKER_READINESS_FAILED'
        }
      }
      $remaining = Get-RuntimeDockerRemainingMilliseconds $clock $TimeoutSeconds
      if ($remaining -lt 6000) { throw 'RUNTIME_DOCKER_READINESS_TIMEOUT' }
      Start-Sleep -Milliseconds ([int][Math]::Min(1000, $remaining - 6000))
    }
  } finally { $clock.Stop() }
}

function Record-RuntimeHostCapacity {
  $docker = ConvertFrom-Json (Invoke-BoundedCommand 'docker.exe' @('info', '--format', '{{json .}}'))
  $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop
  $hostFreeMiB = [Math]::Floor([double]$os.FreePhysicalMemory / 1024)
  $dockerMemoryMiB = [Math]::Floor([double]$docker.MemTotal / 1MB)
  $dockerCpus = [int]$docker.NCPU
  if ($hostFreeMiB -le 0 -or $dockerMemoryMiB -le 0 -or $dockerCpus -le 0) { throw 'RUNTIME_HOST_CAPACITY_UNAVAILABLE' }
  Write-Output ("RUNTIME_HOST_CAPACITY_OBSERVED hostFreeMiB={0} dockerMemoryMiB={1} dockerCpus={2}" -f $hostFreeMiB, $dockerMemoryMiB, $dockerCpus)
}

function Get-CooperativeStopTrustedSids {
  $userSid = [Security.Principal.WindowsIdentity]::GetCurrent().User
  return @{
    $userSid.Value = $true
    'S-1-5-18' = $true
    'S-1-5-32-544' = $true
    'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464' = $true
  }
}

function Get-CooperativeStopWriteRights {
  return [Security.AccessControl.FileSystemRights]::Delete -bor
    [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor
    [Security.AccessControl.FileSystemRights]::ChangePermissions -bor
    [Security.AccessControl.FileSystemRights]::TakeOwnership -bor
    [Security.AccessControl.FileSystemRights]::CreateFiles -bor
    [Security.AccessControl.FileSystemRights]::WriteData -bor
    [Security.AccessControl.FileSystemRights]::WriteAttributes -bor
    [Security.AccessControl.FileSystemRights]::WriteExtendedAttributes
}

function Get-CooperativeStopAcl {
  param([object]$Item)
  $sections = [Security.AccessControl.AccessControlSections]::Access -bor [Security.AccessControl.AccessControlSections]::Owner
  if ($Item -is [IO.DirectoryInfo]) { return [IO.FileSystemAclExtensions]::GetAccessControl($Item, $sections) }
  return [IO.FileSystemAclExtensions]::GetAccessControl($Item, $sections)
}

function Assert-CooperativeStopPath {
  param([string]$Path, [switch]$Directory, [switch]$PrivateDirectory, [switch]$Executable, [switch]$AllowMissingLeaf)
  if (-not [IO.Path]::IsPathFullyQualified($Path) -or $Path.StartsWith('\\', [StringComparison]::Ordinal)) { throw 'RUNTIME_STOP_SESSION_PATH_INVALID' }
  $fullPath = [IO.Path]::GetFullPath($Path)
  $leaf = Get-Item -LiteralPath $fullPath -Force -ErrorAction SilentlyContinue
  if ($null -eq $leaf -and -not $AllowMissingLeaf) { throw 'RUNTIME_STOP_SESSION_PATH_MISSING' }
  if ($null -ne $leaf -and (($Directory -and $leaf -isnot [IO.DirectoryInfo]) -or (-not $Directory -and $leaf -isnot [IO.FileInfo]))) {
    throw 'RUNTIME_STOP_SESSION_PATH_TYPE_INVALID'
  }
  if ($null -ne $leaf -and $leaf.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'RUNTIME_STOP_SESSION_REPARSE_DENIED' }

  $trustedSids = Get-CooperativeStopTrustedSids
  $writeRights = Get-CooperativeStopWriteRights
  $cursor = if ($null -ne $leaf -and $leaf -is [IO.DirectoryInfo]) { $leaf.FullName } elseif ($null -ne $leaf) { $leaf.Directory.FullName } else { [IO.Directory]::GetParent($fullPath).FullName }
  $first = $true
  while ($cursor) {
    $item = Get-Item -LiteralPath $cursor -Force -ErrorAction Stop
    if ($item -isnot [IO.DirectoryInfo] -or $item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'RUNTIME_STOP_SESSION_REPARSE_DENIED' }
    $acl = Get-CooperativeStopAcl $item
    $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
    if (-not $trustedSids.ContainsKey($owner)) { throw 'RUNTIME_STOP_SESSION_ACL_UNSAFE' }
    $isPrivateTarget = $PrivateDirectory -and $item.FullName -ceq $fullPath
    if ($isPrivateTarget -and -not $acl.AreAccessRulesProtected) { throw 'RUNTIME_STOP_SESSION_ACL_UNSAFE' }
    $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    if ($isPrivateTarget -and $rules.Count -eq 0) { throw 'RUNTIME_STOP_SESSION_ACL_UNSAFE' }
    foreach ($rule in $rules) {
      if ($rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow) {
        if ($isPrivateTarget) { throw 'RUNTIME_STOP_SESSION_ACL_UNSAFE' }
        continue
      }
      $sid = $rule.IdentityReference.Value
      if ($isPrivateTarget -and (-not $trustedSids.ContainsKey($sid) -or $rule.IsInherited)) { throw 'RUNTIME_STOP_SESSION_ACL_UNSAFE' }
      if ($sid -ceq 'S-1-3-0' -and ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)) { continue }
      $allowedWrite = $trustedSids.ContainsKey($sid) -and (-not $Executable -or $sid -cne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value)
      $rights = [int]$rule.FileSystemRights
      $relevantRights = [int]$writeRights
      $driveRoot = [IO.Path]::GetPathRoot($item.FullName).TrimEnd('\')
      if ($item.FullName.TrimEnd('\') -ceq $driveRoot) { $relevantRights = $relevantRights -band (-bnot [int][Security.AccessControl.FileSystemRights]::Delete) }
      if ($AllowMissingLeaf -and $first) { $relevantRights = $relevantRights -bor [Security.AccessControl.FileSystemRights]::CreateDirectories }
      $hasGenericWrite = ($rights -band 0x40000000) -ne 0 -or ($rights -band 0x10000000) -ne 0
      $hasRelevantWrite = (($rights -band $relevantRights) -ne 0) -or (($AllowMissingLeaf -or $Executable) -and $first -and $hasGenericWrite)
      if ($hasRelevantWrite -and -not $allowedWrite) { throw 'RUNTIME_STOP_SESSION_ACL_UNSAFE' }
    }
    $first = $false
    $parent = $item.Parent
    $cursor = if ($null -ne $parent) { $parent.FullName } else { $null }
  }
  if ($null -ne $leaf -and $leaf -is [IO.FileInfo]) {
    $leafAcl = Get-CooperativeStopAcl $leaf
    if (-not $trustedSids.ContainsKey($leafAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value)) { throw 'RUNTIME_STOP_SESSION_ACL_UNSAFE' }
    $fileWriteRights = $writeRights -bor [Security.AccessControl.FileSystemRights]::AppendData
    foreach ($rule in @($leafAcl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))) {
      if ($rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow) { continue }
      $rights = [int]$rule.FileSystemRights
      $hasWrite = (($rights -band [int]$fileWriteRights) -ne 0) -or (($rights -band 0x40000000) -ne 0) -or (($rights -band 0x10000000) -ne 0)
      if ($hasWrite -and -not $trustedSids.ContainsKey($rule.IdentityReference.Value)) { throw 'RUNTIME_STOP_SESSION_ACL_UNSAFE' }
    }
  }
  if ($null -ne $leaf -and $Executable) {
    $leafAcl = Get-CooperativeStopAcl $leaf
    $fileWriteRights = $writeRights -bor [Security.AccessControl.FileSystemRights]::AppendData
    if (-not $trustedSids.ContainsKey($leafAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value)) { throw 'RUNTIME_STOP_EXECUTABLE_UNTRUSTED' }
    foreach ($rule in @($leafAcl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))) {
      if ($rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and
          ((([int]$rule.FileSystemRights -band [int]$fileWriteRights) -ne 0) -or ([int]$rule.FileSystemRights -band 0x40000000) -ne 0 -or ([int]$rule.FileSystemRights -band 0x10000000) -ne 0) -and
          $rule.IdentityReference.Value -notin @('S-1-5-18', 'S-1-5-32-544', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')) {
        throw 'RUNTIME_STOP_EXECUTABLE_UNTRUSTED'
      }
    }
  }
  if ($PrivateDirectory -and $null -ne $leaf) {
    $acl = Get-CooperativeStopAcl $leaf
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) { throw 'RUNTIME_STOP_SESSION_ACL_UNSAFE' }
  }
}

function Set-CooperativeStopPrivateDirectoryAcl {
  param([string]$Path)
  $userSid = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $security = [Security.AccessControl.DirectorySecurity]::new()
  $security.SetAccessRuleProtection($true, $false)
  $security.SetOwner($userSid)
  $inheritance = [Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit
  foreach ($sidValue in @($userSid.Value, 'S-1-5-18', 'S-1-5-32-544')) {
    $sid = [Security.Principal.SecurityIdentifier]::new($sidValue)
    $rule = [Security.AccessControl.FileSystemAccessRule]::new($sid, [Security.AccessControl.FileSystemRights]::FullControl, $inheritance, [Security.AccessControl.PropagationFlags]::None, [Security.AccessControl.AccessControlType]::Allow)
    [void]$security.AddAccessRule($rule)
  }
  [IO.FileSystemAclExtensions]::SetAccessControl((Get-Item -LiteralPath $Path -Force), $security)
}

function Ensure-CooperativeStopPrivateDirectory {
  param([string]$Path)
  $fullPath = [IO.Path]::GetFullPath($Path)
  if ([IO.Directory]::Exists($fullPath)) {
    Assert-CooperativeStopPath -Path $fullPath -Directory -PrivateDirectory
    return
  }
  $parent = [IO.Directory]::GetParent($fullPath)
  if ($null -eq $parent -or -not [IO.Directory]::Exists($parent.FullName)) { throw 'RUNTIME_STOP_SESSION_PARENT_MISSING' }
  Assert-CooperativeStopPath -Path $fullPath -Directory -AllowMissingLeaf
  [void][IO.Directory]::CreateDirectory($fullPath)
  try {
    Assert-CooperativeStopPath -Path $fullPath -Directory
    Set-CooperativeStopPrivateDirectoryAcl $fullPath
    Assert-CooperativeStopPath -Path $fullPath -Directory -PrivateDirectory
  } catch {
    throw 'RUNTIME_STOP_SESSION_ACL_UNSAFE'
  }
}

function New-CooperativeStopFileStream {
  param([string]$Path)
  Assert-CooperativeStopPath -Path $Path -AllowMissingLeaf
  $stream = [IO.File]::Open($Path, [IO.FileMode]::CreateNew, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
  try {
    Assert-CooperativeStopPath -Path $Path
    return $stream
  } catch {
    $stream.Dispose()
    [IO.File]::Delete($Path)
    throw 'RUNTIME_STOP_SESSION_ACL_UNSAFE'
  }
}

function Write-CooperativeStopStream {
  param([IO.FileStream]$Stream, [object]$Value)
  if ($null -eq $Stream -or -not $Stream.CanWrite) { throw 'RUNTIME_STOP_SESSION_STREAM_MISSING' }
  $bytes = [Text.Encoding]::UTF8.GetBytes(($Value | ConvertTo-Json -Depth 12))
  $Stream.Position = 0
  $Stream.SetLength(0)
  $Stream.Write($bytes, 0, $bytes.Length)
  $Stream.Flush($true)
}

function Close-CooperativeStopSessionStreams {
  foreach ($name in @('cooperativeStopSessionStream', 'cooperativeStopLease')) {
    $stream = Get-Variable -Name $name -Scope Script -ValueOnly -ErrorAction SilentlyContinue
    if ($null -ne $stream) { $stream.Dispose(); Set-Variable -Name $name -Scope Script -Value $null }
  }
}

function New-CooperativeStopSession {
  param([string]$Root)
  if ([string]::IsNullOrWhiteSpace($Root)) {
    if ([string]::IsNullOrWhiteSpace($env:USERPROFILE)) { throw 'RUNTIME_STOP_SESSION_ROOT_INVALID' }
    $Root = Join-Path $env:USERPROFILE '.leaf-runtime-cooperative-stop-operations'
  }
  if (-not [IO.Path]::IsPathFullyQualified($Root)) { throw 'RUNTIME_STOP_SESSION_ROOT_INVALID' }
  $root = [IO.Path]::GetFullPath($Root)
  Ensure-CooperativeStopPrivateDirectory $root
  $marker = Join-Path $root 'active.json'
  try { $lease = New-CooperativeStopFileStream $marker }
  catch {
    if ($_.Exception.Message -ceq 'RUNTIME_STOP_SESSION_ACL_UNSAFE' -or $_.Exception.Message -ceq 'RUNTIME_STOP_SESSION_REPARSE_DENIED') { throw }
    if ([IO.File]::Exists($marker)) { throw 'RUNTIME_STOP_PENDING_REQUIRES_REVIEW' }
    throw
  }
  $id = [guid]::NewGuid().ToString('N')
  $sessionRoot = Join-Path $root $id
  $sessionPath = Join-Path $sessionRoot 'session.json'
  $session = [ordered]@{ id = $id; root = $sessionRoot; marker = $marker; sessionPath = $sessionPath; state = 'preflight'; targets = @(); commands = @() }
  try {
    Ensure-CooperativeStopPrivateDirectory $sessionRoot
    $sessionStream = New-CooperativeStopFileStream $sessionPath
    $script:cooperativeStopLease = $lease
    $script:cooperativeStopSessionStream = $sessionStream
    Write-CooperativeStopStream $sessionStream $session
    Write-CooperativeStopStream $lease $session
    return $session
  } catch {
    $failure = $_
    if ($null -ne $script:cooperativeStopSessionStream) { $script:cooperativeStopSessionStream.Dispose(); $script:cooperativeStopSessionStream = $null }
    if ($null -ne $lease) { $lease.Dispose() }
    try {
      if ([IO.File]::Exists($marker)) { [IO.File]::Delete($marker) }
      if ([IO.File]::Exists($sessionPath)) { [IO.File]::Delete($sessionPath) }
      if ([IO.Directory]::Exists($sessionRoot) -and [IO.Directory]::GetFileSystemEntries($sessionRoot).Length -eq 0) { [IO.Directory]::Delete($sessionRoot) }
    } catch { throw 'RUNTIME_STOP_SESSION_INITIALIZATION_CLEANUP_FAILED_REQUIRES_REVIEW' }
    throw $failure
  }
}

function Assert-NoPendingCooperativeStop {
  param([string]$Root)
  if ([string]::IsNullOrWhiteSpace($Root)) {
    if ([string]::IsNullOrWhiteSpace($env:USERPROFILE) -or -not [IO.Path]::IsPathFullyQualified($env:USERPROFILE)) {
      throw 'RUNTIME_STOP_SESSION_ROOT_INVALID'
    }
    $Root = Join-Path $env:USERPROFILE '.leaf-runtime-cooperative-stop-operations'
  }
  if (-not [IO.Path]::IsPathFullyQualified($Root)) { throw 'RUNTIME_STOP_SESSION_ROOT_INVALID' }
  $stopSessionRoot = [IO.Path]::GetFullPath($Root)
  $stopSessionParent = [IO.Directory]::GetParent($stopSessionRoot)
  if ($null -eq $stopSessionParent) { throw 'RUNTIME_STOP_SESSION_ROOT_INVALID' }
  Assert-CooperativeStopPath -Path $stopSessionParent.FullName -Directory
  try { $stopSessionRootItem = Get-Item -LiteralPath $stopSessionRoot -Force -ErrorAction Stop }
  catch {
    if ($_.CategoryInfo.Category -eq [Management.Automation.ErrorCategory]::ObjectNotFound) { return }
    throw 'RUNTIME_STOP_SESSION_ROOT_INSPECTION_FAILED'
  }
  Assert-CooperativeStopPath -Path $stopSessionRoot -Directory -PrivateDirectory
  $stopMarkerPath = Join-Path $stopSessionRoot 'active.json'
  try { $stopMarkerItem = Get-Item -LiteralPath $stopMarkerPath -Force -ErrorAction Stop }
  catch {
    if ($_.CategoryInfo.Category -eq [Management.Automation.ErrorCategory]::ObjectNotFound) { return }
    throw 'RUNTIME_STOP_SESSION_MARKER_INSPECTION_FAILED'
  }
  Assert-CooperativeStopPath -Path $stopMarkerPath
  throw 'RUNTIME_STOP_PENDING_REQUIRES_REVIEW'
}

function Save-CooperativeStopSession {
  param([object]$Session)
  Assert-CooperativeStopPath -Path $Session.root -Directory -PrivateDirectory
  Assert-CooperativeStopPath -Path $Session.sessionPath
  Assert-CooperativeStopPath -Path $Session.marker
  Write-CooperativeStopStream $script:cooperativeStopSessionStream $Session
  Write-CooperativeStopStream $script:cooperativeStopLease $Session
}

function Complete-CooperativeStopSession {
  param([object]$Session)
  $lease = $script:cooperativeStopLease
  if ($null -eq $lease -or -not $lease.CanRead) { throw 'RUNTIME_STOP_SESSION_STREAM_MISSING' }
  $lease.Flush($true)
  $lease.Position = 0
  $reader = [IO.StreamReader]::new($lease, [Text.Encoding]::UTF8, $false, 1024, $true)
  try { $existing = $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
  if ($existing.id -cne $Session.id) { throw 'RUNTIME_STOP_SESSION_CHANGED' }
  $Session.state = 'verified-stopped'
  Save-CooperativeStopSession $Session
  Close-CooperativeStopSessionStreams
  [IO.File]::Delete($Session.marker)
}

function New-CooperativeStopObserverStartInfo {
  param([string]$DockerExecutable, [string[]]$Arguments, [string]$WorkingDirectory, [string]$Folder)
  if (-not [IO.Path]::IsPathFullyQualified($WorkingDirectory) -or [IO.Path]::GetFullPath($WorkingDirectory) -cne [IO.Path]::GetFullPath($Folder)) { throw 'RUNTIME_STOP_SESSION_PATH_INVALID' }
  Assert-CooperativeStopPath -Path $Folder -Directory -PrivateDirectory
  Assert-CooperativeStopPath -Path $DockerExecutable -Executable
  if ([string]::IsNullOrWhiteSpace($env:SystemRoot)) { throw 'RUNTIME_STOP_EXECUTABLE_UNTRUSTED' }
  $powershellExecutable = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
  Assert-CooperativeStopPath -Path $powershellExecutable -Executable
  $payload = [ordered]@{ executable = $DockerExecutable; arguments = @($Arguments); cwd = $WorkingDirectory; stdout = (Join-Path $Folder 'stdout.txt'); stderr = (Join-Path $Folder 'stderr.txt'); receipt = (Join-Path $Folder 'receipt.json') }
  $payloadEncoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($payload | ConvertTo-Json -Depth 4 -Compress)))
  $observer = @'
$ErrorActionPreference = 'Stop'
$payload = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__PAYLOAD__')) | ConvertFrom-Json
$quoteArgument = {
  param([string]$Value)
  $builder = [Text.StringBuilder]::new()
  [void]$builder.Append('"')
  $slashes = 0
  foreach ($character in $Value.ToCharArray()) {
    if ($character -ceq '\') { $slashes++; continue }
    if ($character -ceq '"') {
      [void]$builder.Append(('\' * (2 * $slashes + 1)))
      [void]$builder.Append('"')
      $slashes = 0
      continue
    }
    if ($slashes) { [void]$builder.Append(('\' * $slashes)); $slashes = 0 }
    [void]$builder.Append($character)
  }
  if ($slashes) { [void]$builder.Append(('\' * (2 * $slashes))) }
  [void]$builder.Append('"')
  return $builder.ToString()
}
$receipt = [IO.File]::Open($payload.receipt, [IO.FileMode]::CreateNew, [IO.FileAccess]::ReadWrite, [IO.FileShare]::Read)
$stdout = [IO.File]::Open($payload.stdout, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
$stderr = [IO.File]::Open($payload.stderr, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
$process = [Diagnostics.Process]::new()
try {
  $info = [Diagnostics.ProcessStartInfo]::new()
  $info.FileName = $payload.executable
  $info.WorkingDirectory = $payload.cwd
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  $info.Arguments = (@($payload.arguments | ForEach-Object { & $quoteArgument ([string]$_) }) -join ' ')
  $process.StartInfo = $info
  [void]$process.Start()
  $identity = @{ pid = $process.Id; createdUtc = $process.StartTime.ToUniversalTime().ToString('o'); phase = 'running' }
  $copyOutput = $process.StandardOutput.BaseStream.CopyToAsync($stdout)
  $copyErrors = $process.StandardError.BaseStream.CopyToAsync($stderr)
  $receiptBytes = [Text.Encoding]::UTF8.GetBytes(($identity | ConvertTo-Json -Compress))
  $receipt.Write($receiptBytes, 0, $receiptBytes.Length)
  $receipt.Flush($true)
  $process.WaitForExit()
  $copyOutput.GetAwaiter().GetResult()
  $copyErrors.GetAwaiter().GetResult()
  $identity.phase = 'exited'
  $identity.exitCode = $process.ExitCode
  $receipt.Position = 0
  $receipt.SetLength(0)
  $receiptBytes = [Text.Encoding]::UTF8.GetBytes(($identity | ConvertTo-Json -Compress))
  $receipt.Write($receiptBytes, 0, $receiptBytes.Length)
  $receipt.Flush($true)
} finally {
  $stdout.Dispose()
  $stderr.Dispose()
  $receipt.Dispose()
  $process.Dispose()
}
'@.Replace('__PAYLOAD__', $payloadEncoded)
  $encodedCommand = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($observer))
  $startInfo = [Diagnostics.ProcessStartInfo]::new()
  $startInfo.FileName = $powershellExecutable
  $startInfo.WorkingDirectory = $WorkingDirectory
  $startInfo.UseShellExecute = $false
  $startInfo.CreateNoWindow = $true
  foreach ($argument in @('-NoProfile', '-NonInteractive', '-EncodedCommand', $encodedCommand)) { [void]$startInfo.ArgumentList.Add($argument) }
  return $startInfo
}

function Invoke-CooperativeDockerCommand {
  param([string[]]$Arguments, [int]$ObservationSeconds = 30)
  $session = $script:cooperativeStopSession
  if ($null -eq $session) { throw 'RUNTIME_STOP_SESSION_MISSING' }
  $folder = Join-Path $session.root ([guid]::NewGuid().ToString('N'))
  Ensure-CooperativeStopPrivateDirectory $folder
  $dockerExecutable = (Get-Command 'docker.exe' -ErrorAction Stop).Source
  $startInfo = New-CooperativeStopObserverStartInfo -DockerExecutable $dockerExecutable -Arguments $Arguments -WorkingDirectory $folder -Folder $folder
  $receipt = Join-Path $folder 'receipt.json'
  $stdout = Join-Path $folder 'stdout.txt'
  $command = [ordered]@{ folder = $folder; phase = 'prepared' }
  $session.commands += $command
  Save-CooperativeStopSession $session
  $process = [Diagnostics.Process]::new()
  try {
    $process.StartInfo = $startInfo
    [void]$process.Start()
    $command.observerPid = $process.Id
    $command.observerCreatedUtc = $process.StartTime.ToUniversalTime().ToString('o')
    $command.phase = 'observing'
    Save-CooperativeStopSession $session
    if (-not $process.WaitForExit($ObservationSeconds * 1000)) {
      $command.phase = 'pending'
      $session.state = 'pending'
      Save-CooperativeStopSession $session
      throw 'RUNTIME_STOP_PENDING_REQUIRES_REVIEW'
    }
    if ($process.ExitCode -ne 0) { throw 'RUNTIME_STOP_OBSERVER_FAILED' }
    Assert-CooperativeStopPath -Path $receipt
    Assert-CooperativeStopPath -Path $stdout
    $result = [IO.File]::ReadAllText($receipt) | ConvertFrom-Json
    if ($result.phase -cne 'exited' -or $null -eq $result.exitCode -or $result.pid -le 0 -or -not $result.createdUtc) { throw 'RUNTIME_STOP_OBSERVER_RESULT_INVALID' }
    $command.phase = 'exited'
    $command.dockerPid = $result.pid
    $command.dockerCreatedUtc = $result.createdUtc
    $command.exitCode = $result.exitCode
    Save-CooperativeStopSession $session
    if ($result.exitCode -ne 0) { throw 'RUNTIME_STOP_COMMAND_FAILED' }
    return [IO.File]::ReadAllText($stdout)
  } finally {
    $process.Dispose()
  }
}

function Assert-CooperativeStopCleanExit {
  param([object]$Record, [string]$FailureCode = 'RUNTIME_STOP_NOT_VERIFIED')
  if ($null -eq $Record) { throw $FailureCode }
  foreach ($name in @('Running', 'Status', 'ExitCode', 'OOMKilled', 'Error')) {
    if ($null -eq $Record.PSObject.Properties[$name]) { throw $FailureCode }
  }
  if ($Record.Running -isnot [bool] -or $Record.Status -isnot [string] -or
      ($Record.ExitCode -isnot [int] -and $Record.ExitCode -isnot [long]) -or
      $Record.OOMKilled -isnot [bool] -or $Record.Error -isnot [string] -or
      $Record.Running -or $Record.Status -cne 'exited' -or $Record.ExitCode -ne 0 -or
      $Record.OOMKilled -or $Record.Error.Length -ne 0) {
    throw $FailureCode
  }
}

function Get-CooperativeStopRecords {
  param([string[]]$Ids)
  $format = '{"Id":{{json .Id}},"Created":{{json .Created}},"Image":{{json .Image}},"ImageRef":{{json .Config.Image}},"Mounts":{{json .Mounts}},"Running":{{json .State.Running}},"Status":{{json .State.Status}},"ExitCode":{{json .State.ExitCode}},"OOMKilled":{{json .State.OOMKilled}},"Error":{{json .State.Error}},"StartedAt":{{json .State.StartedAt}},"Project":{{json (index .Config.Labels "com.docker.compose.project")}},"Service":{{json (index .Config.Labels "com.docker.compose.service")}},"ConfigFiles":{{json (index .Config.Labels "com.docker.compose.project.config_files")}},"ConfigHash":{{json (index .Config.Labels "com.docker.compose.config-hash")}},"WorkingDir":{{json (index .Config.Labels "com.docker.compose.project.working_dir")}},"Command":{{json .Config.Cmd}},"Entrypoint":{{json .Config.Entrypoint}},"Mode":"{{range .Config.Env}}{{if eq . "LIBRECHAT_SHUTDOWN_MODE=cooperative"}}cooperative{{end}}{{end}}"}'
  $raw = Invoke-CooperativeDockerCommand (@('container', 'inspect', '--format', $format) + $Ids)
  $records = @($raw -split '\r?\n' | Where-Object { $_ } | ForEach-Object { $_ | ConvertFrom-Json })
  if ($records.Count -ne $Ids.Count) { throw 'RUNTIME_STOP_INVENTORY_INCOMPLETE' }
  foreach ($id in $Ids) {
    if (@($records | Where-Object { $_.Id -ceq $id }).Count -ne 1) { throw 'RUNTIME_STOP_IDENTITY_CHANGED' }
  }
  return $records
}

function Assert-CooperativeStopOwnership {
  param([object]$Record)
  if ($Record.Id -cnotmatch '^[0-9a-f]{64}$' -or -not $Record.Created -or -not $Record.StartedAt -or
      $Record.Project -cne 'riverchat' -or $Record.Service -cnotin @('web', 'admin-panel', 'api', 'mongodb', 'leaf-postgres') -or
      -not (Test-ComposeLabelPaths $Record.WorkingDir @($runtimeRoot)) -or
      -not (Test-RuntimeServiceComposeFileSet $Record.ConfigFiles $Record.Service $Record)) {
    throw 'RUNTIME_STOP_TARGET_NOT_OWNED'
  }
}

function Get-RuntimeContractProperty {
  param([object]$Object, [string]$Name)
  if ($null -eq $Object) { return $null }
  if ($Object -is [System.Collections.IDictionary]) {
    if ($Object.Contains($Name)) { return $Object[$Name] }
    return $null
  }
  $property = $Object.PSObject.Properties[$Name]
  if ($null -eq $property) { return $null }
  return $property.Value
}

function ConvertTo-RuntimeBindPath {
  param([string]$Path)
  if ([string]::IsNullOrWhiteSpace($Path)) { throw 'RUNTIME_STOP_MOUNT_INVALID' }
  $value = $Path.Trim()
  if ($value.StartsWith('\\?\', [StringComparison]::Ordinal)) { $value = $value.Substring(4) }
  if ($value -cmatch '^/run/desktop/mnt/host/([A-Za-z])(?:/(.*))?$' -or $value -cmatch '^/host_mnt/([A-Za-z])(?:/(.*))?$') {
    $drive = $Matches[1].ToUpperInvariant()
    $tail = [string]$Matches[2]
    $value = $drive + ':\' + $tail.Replace('/', '\')
  }
  if (-not [IO.Path]::IsPathFullyQualified($value)) { throw 'RUNTIME_STOP_MOUNT_INVALID' }
  return [IO.Path]::GetFullPath($value).TrimEnd('\').ToLowerInvariant()
}

function Assert-CooperativeStopComposeGroup {
  param([object[]]$Records)
  $configuration = Invoke-Compose @('config', '--format', 'json') | ConvertFrom-Json
  if ((Get-RuntimeContractProperty $configuration 'name') -cne 'riverchat') { throw 'RUNTIME_STOP_COMPOSE_CONTRACT_INVALID' }
  $services = Get-RuntimeContractProperty $configuration 'services'
  $volumeDefinitions = Get-RuntimeContractProperty $configuration 'volumes'
  $expectedServices = @('web', 'admin-panel', 'api', 'mongodb', 'leaf-postgres')
  $configuredServices = if ($services -is [System.Collections.IDictionary]) { @($services.Keys | ForEach-Object { [string]$_ }) } else { @($services.PSObject.Properties | ForEach-Object { $_.Name }) }
  if ($configuredServices.Count -ne $expectedServices.Count -or @($configuredServices | Where-Object { $_ -cnotin $expectedServices }).Count -or
      @($expectedServices | Where-Object { $_ -cnotin $configuredServices }).Count) { throw 'RUNTIME_STOP_COMPOSE_CONTRACT_INVALID' }
  foreach ($record in $Records) {
    $serviceName = $record.Service
    $service = Get-RuntimeContractProperty $services $serviceName
    $expectedImage = [string](Get-RuntimeContractProperty $service 'image')
    if (-not $expectedImage -or $record.ImageRef -cne $expectedImage -or $record.Image -cnotmatch '^sha256:[0-9a-f]{64}$') {
      throw 'RUNTIME_STOP_IMAGE_MISMATCH'
    }
    $inspectedImageId = [string](Invoke-BoundedCommand 'docker.exe' @('image', 'inspect', '--format', '{{.Id}}', $expectedImage))
    if ($inspectedImageId.Trim() -cne $record.Image) { throw 'RUNTIME_STOP_IMAGE_MISMATCH' }

    $configuredMounts = Get-RuntimeContractProperty $service 'volumes'
    $expectedMounts = @()
    if ($null -ne $configuredMounts) { $expectedMounts = @($configuredMounts) }
    $actualMounts = @($record.Mounts)
    if ($actualMounts.Count -ne $expectedMounts.Count) { throw 'RUNTIME_STOP_MOUNT_MISMATCH' }
    $expectedTargets = @()
    foreach ($expected in $expectedMounts) {
      $target = [string](Get-RuntimeContractProperty $expected 'target')
      $type = [string](Get-RuntimeContractProperty $expected 'type')
      $source = [string](Get-RuntimeContractProperty $expected 'source')
      if (-not $target -or $type -cnotin @('bind', 'volume') -or -not $source -or $target -cin $expectedTargets) {
        throw 'RUNTIME_STOP_MOUNT_MISMATCH'
      }
      $expectedTargets += $target
      $mount = @($actualMounts | Where-Object { $_.Destination -ceq $target })
      if ($mount.Count -ne 1 -or $mount[0].Type -cne $type -or $null -eq $mount[0].RW) { throw 'RUNTIME_STOP_MOUNT_MISMATCH' }
      $readOnly = (Get-RuntimeContractProperty $expected 'read_only') -eq $true
      if ([bool]$mount[0].RW -eq $readOnly) { throw 'RUNTIME_STOP_MOUNT_MISMATCH' }
      if ($type -ceq 'bind') {
        $expectedPath = ConvertTo-RuntimeBindPath $source
        $actualPath = ConvertTo-RuntimeBindPath ([string]$mount[0].Source)
        if ($actualPath -cne $expectedPath) { throw 'RUNTIME_STOP_MOUNT_MISMATCH' }
      } else {
        $definition = Get-RuntimeContractProperty $volumeDefinitions $source
        $volumeName = [string](Get-RuntimeContractProperty $definition 'name')
        if (-not $volumeName) { $volumeName = $source }
        if ($mount[0].Name -cne $volumeName) { throw 'RUNTIME_STOP_MOUNT_MISMATCH' }
      }
    }
  }
}

function Assert-CooperativeStopRuntimeContract {
  param([object[]]$Records)
  $expected = @($script:runtimeProfile.Data.services.Keys | Sort-Object -CaseSensitive)
  if (($expected -join "`n") -cne (@($Records.Service | Sort-Object -CaseSensitive) -join "`n")) { throw 'RUNTIME_STOP_SERVICE_SET_INVALID' }
  foreach ($record in $Records) { if (-not (Test-RuntimeServiceComposeFileSet $record.ConfigFiles $record.Service $record)) { throw 'RUNTIME_PRIOR_COMPOSE_SET_INVALID' } }
  Assert-CooperativeStopComposeGroup $Records
}

function Assert-CooperativeStopVolumeIsolation {
  param([object[]]$OwnedRecords)
  $preservedVolumes = @($OwnedRecords | Where-Object { $_.Service -cin @('mongodb', 'leaf-postgres') } | ForEach-Object { $_.Mounts } | Where-Object { $_.Type -ceq 'volume' } | ForEach-Object { [string]$_.Name })
  if ($preservedVolumes.Count -ne 3 -or @($preservedVolumes | Select-Object -Unique).Count -ne 3 -or @($preservedVolumes | Where-Object { -not $_ }).Count) {
    throw 'RUNTIME_STOP_MOUNT_MISMATCH'
  }
  foreach ($volume in $preservedVolumes) {
    $expectedIds = @($OwnedRecords | Where-Object {
      @($_.Mounts | Where-Object { $_.Type -ceq 'volume' -and $_.Name -ceq $volume }).Count -gt 0
    } | ForEach-Object Id)
    $matchedIds = @((Invoke-CooperativeDockerCommand @('container', 'ls', '--all', '--no-trunc', '--filter', "volume=$volume", '--format', '{{.ID}}')) -split '\r?\n' | Where-Object { $_ })
    if (@($matchedIds | Where-Object { $_ -cnotmatch '^[0-9a-f]{64}$' }).Count -or
        @($matchedIds | Select-Object -Unique).Count -ne $matchedIds.Count) {
      throw 'RUNTIME_STOP_INVENTORY_INVALID'
    }
    if (@($matchedIds | Where-Object { $_ -cnotin $expectedIds }).Count) { throw 'RUNTIME_STOP_PRESERVED_VOLUME_SHARED' }
    if ($matchedIds.Count -ne $expectedIds.Count) { throw 'RUNTIME_STOP_INVENTORY_CHANGED' }
  }
}



function Assert-CooperativeStopImageProof {
  param([object]$Api)
  # Trust only reviewed shutdown sources; each image still requires its own verified receipt.
  $trustedGitBlobSha256 = @(
    '5e6f6658fbd445d115bf6eef3394f05c17c0ffbf6dc0dfab1c04ab733c050483',
    '4e38f130d31bf854ec87864608019274b32855cd7ca2c46cc4145a4c14faa6d0'
  )
  $proofPath = Join-Path $runtimeRoot 'private/cooperative-stop-proof.json'
  if (-not [IO.File]::Exists($proofPath)) { throw 'RUNTIME_STOP_COOPERATIVE_IMAGE_PROOF_REQUIRED' }
  $proof = [IO.File]::ReadAllText($proofPath) | ConvertFrom-Json
  $recordsRoot = [IO.Path]::GetFullPath('D:\LIN_RD\_records\LibreChat\').TrimEnd('\') + '\'
  if (-not $proof.receiptPath -or -not [IO.Path]::IsPathFullyQualified($proof.receiptPath)) { throw 'RUNTIME_STOP_IMAGE_PROOF_INVALID' }
  $receiptPath = [IO.Path]::GetFullPath($proof.receiptPath)
  if (-not $receiptPath.StartsWith($recordsRoot, [StringComparison]::OrdinalIgnoreCase) -or -not [IO.File]::Exists($receiptPath)) { throw 'RUNTIME_STOP_IMAGE_PROOF_INVALID' }
  $receiptBytes = [IO.File]::ReadAllBytes($receiptPath)
  $receiptHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($receiptBytes)).ToLowerInvariant()
  if ($receiptHash -cne $proof.receiptSha256 -or $proof.imageId -cne $Api.Image -or $proof.shutdownGitBlobSha256 -cnotin $trustedGitBlobSha256 -or $proof.sourceRevision -cnotmatch '^[0-9a-f]{40}$') { throw 'RUNTIME_STOP_IMAGE_PROOF_INVALID' }
  $expectedGitBlobSha256 = $proof.shutdownGitBlobSha256
  $receipt = [Text.Encoding]::UTF8.GetString($receiptBytes).TrimStart([char]0xfeff) | ConvertFrom-Json
  if ($receipt.result -cne 'passed' -or $receipt.imageId -cne $Api.Image -or $receipt.sourceRevision -cne $proof.sourceRevision -or $receipt.shutdownGitBlobSha256 -cne $expectedGitBlobSha256 -or $receipt.entrypoint -cne 'api/server/index.js' -or $receipt.mode -cne 'cooperative' -or $receipt.signalChainVerified -cne $true -or $receipt.signalTarget -cne 'api/server/index.js' -or $receipt.stopResult -cne 'normal-exit-no-force') { throw 'RUNTIME_STOP_IMAGE_PROOF_INVALID' }
  $format = '{"Id":{{json .Id}},"Revision":{{json (index .Config.Labels "org.opencontainers.image.revision")}},"Feature":{{json (index .Config.Labels "org.leaf.runtime.cooperative-shutdown")}},"SourceGitBlobSHA256":{{json (index .Config.Labels "org.leaf.runtime.shutdown-git-blob-sha256")}}}'
  $image = Invoke-CooperativeDockerCommand @('image', 'inspect', '--format', $format, $Api.Image) | ConvertFrom-Json
  if ($image.Id -cne $Api.Image -or $image.Revision -cne $proof.sourceRevision -or $image.Feature -cne 'v1') { throw 'RUNTIME_STOP_COOPERATIVE_IMAGE_PROOF_REQUIRED' }

  if ($image.SourceGitBlobSHA256 -cne $expectedGitBlobSha256) { throw 'RUNTIME_STOP_COOPERATIVE_IMAGE_PROOF_REQUIRED' }
}

function Stop-CooperativeNativeRuntime {
  param([string[]]$Services = @('web', 'admin-panel', 'api', 'mongodb', 'leaf-postgres'), [object[]]$ExpectedTargets)

  $order = @('web', 'admin-panel', 'api', 'mongodb', 'leaf-postgres')
  if (-not $Services.Count -or @($Services | Where-Object { $_ -cnotin $order }).Count -or @($Services | Select-Object -Unique).Count -ne $Services.Count) { throw 'RUNTIME_STOP_SERVICE_SELECTION_INVALID' }
  Set-RuntimePhase 'cooperative-stop-preflight'
  $script:cooperativeStopSession = New-CooperativeStopSession
  $session = $script:cooperativeStopSession
  try {
    $ids = @((Invoke-CooperativeDockerCommand @('container', 'ls', '--all', '--no-trunc', '--filter', 'label=com.docker.compose.project=riverchat', '--format', '{{.ID}}')) -split '\r?\n' | Where-Object { $_ })
    if (-not $ids.Count -or @($ids | Where-Object { $_ -cnotmatch '^[0-9a-f]{64}$' }).Count -or @($ids | Select-Object -Unique).Count -ne $ids.Count) { throw 'RUNTIME_STOP_INVENTORY_INVALID' }
    $all = @(Get-CooperativeStopRecords $ids)
    $runtimeServices = @('web', 'admin-panel', 'api', 'mongodb', 'leaf-postgres')
    if ($all.Count -ne $runtimeServices.Count -or @($all | Where-Object { $_.Service -cnotin $runtimeServices }).Count) {
      throw 'RUNTIME_STOP_SERVICE_SET_INVALID'
    }
    foreach ($service in $runtimeServices) {
      if (@($all | Where-Object { $_.Service -ceq $service }).Count -ne 1) { throw 'RUNTIME_STOP_SERVICE_SET_INVALID' }
    }
    # Validate every container carrying the project label, not only the requested
    # stop subset. An unknown or duplicate service could still be a live volume
    # writer, so it must prevent a success receipt.
    foreach ($record in $all) { Assert-CooperativeStopOwnership $record }
    Assert-CooperativeStopRuntimeContract $all
    Assert-CooperativeStopVolumeIsolation $all
    $targets = @($all | Where-Object { $_.Service -cin $Services })
    if ($targets.Count -ne $Services.Count) { throw 'RUNTIME_STOP_SERVICE_SET_INVALID' }
    if ($PSBoundParameters.ContainsKey('ExpectedTargets')) {
      if ($null -eq $ExpectedTargets -or $ExpectedTargets.Count -ne $targets.Count) { throw 'RUNTIME_STOP_EXPECTED_IDENTITY_CHANGED' }
      foreach ($target in $targets) {
        $expected = @($ExpectedTargets | Where-Object Id -CEQ $target.Id)
        if ($expected.Count -ne 1) { throw 'RUNTIME_STOP_EXPECTED_IDENTITY_CHANGED' }
        foreach ($property in @('Created', 'StartedAt', 'Service', 'Image')) {
          if ([string]$target.$property -cne [string]$expected[0].$property) { throw 'RUNTIME_STOP_EXPECTED_IDENTITY_CHANGED' }
        }
      }
    }
    foreach ($service in @($order | Where-Object { $_ -cin $Services })) {
      if (@($targets | Where-Object { $_.Service -ceq $service }).Count -ne 1) { throw 'RUNTIME_STOP_SERVICE_SET_INVALID' }
    }
    foreach ($target in $targets) { Assert-CooperativeStopOwnership $target }
    $api = $targets | Where-Object { $_.Service -ceq 'api' }

    if ($api -and $api.Running) {
      $cmd = @($api.Command) -join ' '
      $entry = @($api.Entrypoint) -join ' '
      if ($api.Mode -cne 'cooperative' -or $cmd -notin @('npm run backend', 'node api/server/index.js') -or ($cmd + ' ' + $entry) -match 'experimental|cluster') { throw 'RUNTIME_STOP_COOPERATIVE_IMAGE_REQUIRED' }
      [void](Assert-CooperativeStopImageProof $api)
    }
    if (@($Services | Where-Object { $_ -cin @('mongodb', 'leaf-postgres') }).Count -and 'api' -cnotin $Services) {
      $dependentApi = @($all | Where-Object { $_.Service -ceq 'api' })
      if ($dependentApi.Count -ne 1 -or $dependentApi[0].Running) { throw 'RUNTIME_STOP_DATABASE_DEPENDENCY_ACTIVE' }
    }
    $session.targets = @($targets | Select-Object Id, Created, StartedAt, Service)
    Save-CooperativeStopSession $session
    foreach ($service in @($order | Where-Object { $_ -cin $Services })) {
      $target = $targets | Where-Object { $_.Service -ceq $service }
      $current = @(Get-CooperativeStopRecords @($target.Id))[0]
      Assert-CooperativeStopOwnership $current
      if ($current.Created -cne $target.Created -or $current.StartedAt -cne $target.StartedAt) { throw 'RUNTIME_STOP_IDENTITY_CHANGED' }
      if ($current.Running) {
        Assert-CooperativeStopVolumeIsolation $all

        Set-RuntimePhase ('cooperative-stop-' + $service)
        [void](Invoke-CooperativeDockerCommand @('container', 'stop', '--signal', 'SIGTERM', '--timeout', '-1', $target.Id) 90)
      }
      $after = @(Get-CooperativeStopRecords @($target.Id))[0]
      Assert-CooperativeStopOwnership $after
      if ($after.Created -cne $target.Created -or $after.StartedAt -cne $target.StartedAt) { throw 'RUNTIME_STOP_IDENTITY_CHANGED' }
      Assert-CooperativeStopCleanExit $after
    }
    foreach ($final in @(Get-CooperativeStopRecords @($targets.Id))) {
      $original = $targets | Where-Object { $_.Id -ceq $final.Id }
      Assert-CooperativeStopOwnership $final
      if ($final.Created -cne $original.Created -or $final.StartedAt -cne $original.StartedAt) {
        throw 'RUNTIME_STOP_NOT_VERIFIED'
      }
      Assert-CooperativeStopCleanExit $final
    }
    Complete-CooperativeStopSession $session
    Write-Output 'RUNTIME_STOPPED_VERIFIED_VOLUMES_PRESERVED'
  } catch {
    $session.state = 'pending-or-failed-requires-review'
    Save-CooperativeStopSession $session
    throw
  }
}


function ConvertTo-RuntimeProfileIdentity {
  param($Record)
  return @{name=[string]$Record.Service;containerId=[string]$Record.Id;imageRef=[string]$Record.ImageRef;imageId=[string]$Record.Image;configHash=[string]$Record.ConfigHash;configFiles=@(([string]$Record.ConfigFiles).Split(','));created=[string]$Record.Created;startedAt=[string]$Record.StartedAt}
}

function Assert-RuntimePendingApiBaseline {
  param([object[]]$Records,$Transition)
  if($Records.Count -ne 5 -or @($Transition.priorServices).Count -ne 5){throw 'RUNTIME_PENDING_BASELINE_INVALID'}
  foreach($record in $Records){
    $prior=@($Transition.priorServices|Where-Object {$_.name -ceq $record.Service})
    if($prior.Count -ne 1){throw 'RUNTIME_PENDING_BASELINE_INVALID'}
    if($record.Service -ceq 'api' -and $record.ImageRef -ceq $Transition.targetImage -and (Test-ComposeLabelPaths $record.ConfigFiles @($script:runtimeProfile.Data.composeFile)) -and (Test-RuntimeServiceComposeFileSet $record.ConfigFiles $record.Service $record)){continue}
    $current=ConvertTo-RuntimeProfileIdentity $record
    foreach($key in @('containerId','imageRef','imageId','configHash','created','startedAt')){if($current[$key] -cne $prior[0][$key]){throw 'RUNTIME_PENDING_BASELINE_CHANGED'}}
    if(($current.configFiles -join ',') -cne (@($prior[0].configFiles)-join ',')){throw 'RUNTIME_PENDING_BASELINE_CHANGED'}
  }
}

function Complete-RuntimeApiProfileTransition {
  if(-not $script:runtimeProfile.Data.Contains('transition')){throw 'RUNTIME_PENDING_TRANSITION_MISSING'}
  $records=@(Get-RuntimeProjectContainers|Where-Object Project -CEQ 'riverchat')
  Assert-RuntimePendingApiBaseline $records $script:runtimeProfile.Data.transition
  $api=@($records|Where-Object Service -CEQ 'api')
  if($api.Count -ne 1 -or $api[0].ImageRef -cne $script:runtimeProfile.Data.transition.targetImage -or
    -not (Test-ComposeLabelPaths $api[0].ConfigFiles @($script:runtimeProfile.Data.composeFile))){throw 'RUNTIME_PENDING_ACTIVATION_NOT_VERIFIED'}
  $candidate=$script:runtimeProfile.Data|ConvertTo-Json -Depth 100|ConvertFrom-Json -AsHashtable
  [void]$candidate.Remove('transition')
  $candidate.services.api.migration=@{containerId=$api[0].Id;imageRef=$api[0].ImageRef;configHash=$api[0].ConfigHash;configFiles=@(([string]$api[0].ConfigFiles).Split(','))}
  $hash=Get-RuntimeFileHash $profilePath
  $script:runtimeProfile.ProfileInputLock.Dispose()
  [void](Publish-RuntimeProfile -Candidate $candidate -ProfilePath $profilePath -ExpectedProfileSha256 $hash -OperationLock $script:runtimeUpdateLock -TrustedRuntimeRoot $runtimeRoot -AssertProtected {param($p) $directory=Test-Path -LiteralPath $p -PathType Container; Assert-RuntimePathChain -Path $p -Directory:$directory; Assert-RuntimeReleaseProtection -Path $p -Directory:$directory} -AssertFreshBaseline {
    param($unused)
    $now=@(Get-RuntimeProjectContainers|Where-Object Project -CEQ 'riverchat')
    if(($records|ConvertTo-Json -Depth 30 -Compress) -cne ($now|ConvertTo-Json -Depth 30 -Compress)){throw 'RUNTIME_PROFILE_API_BASELINE_CHANGED'}
  })
}

function Update-RuntimeStartupApiProfile {
  param([string]$Image,[string]$ExpectedHash)
  if($null -eq $script:runtimeUpdateLock -or $null -eq $script:runtimeProfile){throw 'RUNTIME_PROFILE_OPERATION_LOCK_REQUIRED'}
  if($Image -cnotmatch '^sha256:[a-f0-9]{64}$' -or (Get-RuntimeFileHash $profilePath) -cne $ExpectedHash){throw 'RUNTIME_PROFILE_API_CAS_INVALID'}
  $imageId=(Invoke-BoundedCommand 'docker.exe' @('image','inspect','--format','{{.Id}}',$Image)).Trim()
  if($imageId -cne $Image){throw 'RUNTIME_PROFILE_IMAGE_ID_MISMATCH'}
  $before=@(Get-RuntimeProjectContainers|Where-Object Project -CEQ 'riverchat')
  $old=$script:runtimeProfile.Data
  foreach($record in $before){if(-not (Test-RuntimeServiceComposeFileSet $record.ConfigFiles $record.Service $record)){throw 'RUNTIME_PROFILE_API_BASELINE_INVALID'}}
  Assert-RuntimeApiOnlyBaseline $before
  $compose=Get-Content -LiteralPath $old.composeFile -Raw|ConvertFrom-Json -AsHashtable
  if($old.Contains('transition')){
    if($old.transition.targetImage -cne $Image){throw 'RUNTIME_API_ACTIVATION_PENDING'}
    Assert-RuntimePendingApiBaseline $before $old.transition
    $api=@($before|Where-Object Service -CEQ 'api')
    if($api.Count -eq 1 -and $api[0].Running -eq $true -and $api[0].ImageRef -ceq $Image -and (Test-ComposeLabelPaths $api[0].ConfigFiles @($old.composeFile))){$script:resumeApiAlreadyActivated=$true}
    return
  }
  if($compose.services.api.image -ceq $Image -and (Test-ComposeLabelPaths ([string](@($before|Where-Object Service -CEQ 'api')[0].ConfigFiles)) @($old.composeFile))){throw 'RUNTIME_PROFILE_API_IMAGE_UNCHANGED'}
  $compose.services.api.image=$Image
  $candidate=$old|ConvertTo-Json -Depth 100|ConvertFrom-Json -AsHashtable
  $path=Join-Path (Split-Path $profilePath -Parent) ('api-candidate-'+[Guid]::NewGuid().ToString('N')+'.json')
  $bytes=[Text.UTF8Encoding]::new($false).GetBytes(($compose|ConvertTo-Json -Depth 100))
  $stream=[IO.File]::Open($path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
  try{$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose();[Array]::Clear($bytes,0,$bytes.Length)}
  Assert-RuntimeReleaseProtection $path
  $candidate.composeFile=$path;$candidate.composeSha256=Get-RuntimeFileHash $path
  $args=@(Get-RuntimeProfileComposeArguments $candidate)
  foreach($name in $old.services.Keys){
    $output=Invoke-BoundedCommand 'docker.exe' ($args+@('config','--hash',$name)) 60
    $hashes=@([regex]::Matches($output,('(?m)^'+[regex]::Escape($name)+'\s+(?<hash>[a-f0-9]{64})\s*$'))|ForEach-Object{$_.Groups['hash'].Value})
    if($hashes.Count -ne 1){throw 'RUNTIME_PROFILE_API_RENDER_INVALID'}
    if($name -cne 'api' -and $hashes[0] -cne $old.services[$name].configHash){throw 'RUNTIME_PROFILE_API_SCOPE_INVALID'}
    $candidate.services[$name].configHash=$hashes[0]
  }
  $candidate.services.api.image=$Image
  $candidate.services.api.imageId=$Image
  $candidate.transition=@{operationId=[Guid]::NewGuid().ToString('N');state='pending';service='api';sourceProfileSha256=$ExpectedHash;sourceComposeFile=$old.composeFile;sourceComposeSha256=$old.composeSha256;targetImage=$Image;priorServices=@($before|ForEach-Object {ConvertTo-RuntimeProfileIdentity $_})}
  # Keep the old Compose input pinned; release only the pointer handle for its atomic CAS.
  $script:runtimeProfile.ProfileInputLock.Dispose()
  [void](Publish-RuntimeProfile -Candidate $candidate -ProfilePath $profilePath -ExpectedProfileSha256 $ExpectedHash -OperationLock $script:runtimeUpdateLock -TrustedRuntimeRoot $runtimeRoot -AssertProtected {param($p) $directory=Test-Path -LiteralPath $p -PathType Container; Assert-RuntimePathChain -Path $p -Directory:$directory; Assert-RuntimeReleaseProtection -Path $p -Directory:$directory} -AssertFreshBaseline {
    param($unused)
    $current=@(Get-RuntimeProjectContainers|Where-Object Project -CEQ 'riverchat')
    if(($before|ConvertTo-Json -Depth 30 -Compress) -cne ($current|ConvertTo-Json -Depth 30 -Compress)){throw 'RUNTIME_PROFILE_API_BASELINE_CHANGED'}
  })
  Close-RuntimeStartupProfile
  $script:priorRuntimeProfileData=$old
  Open-RuntimeStartupProfile
  Write-Output 'RUNTIME_API_IMAGE_PIN_UPDATED; activation_pending=true'
}

function Open-RuntimeStartupProfile {
  if($null -ne $script:runtimeProfile){throw 'RUNTIME_PROFILE_ALREADY_OPEN'}
  $script:runtimeProfile = Read-RuntimeProfile -Path $profilePath -AssertProtected {param($path) Assert-RuntimeReleaseProtection $path;Assert-RuntimePathChain -Path $path}
  if($script:runtimeProfile.Data.project -cne 'riverchat' -or -not [StringComparer]::OrdinalIgnoreCase.Equals([IO.Path]::GetFullPath($script:runtimeProfile.Data.projectDirectory),[IO.Path]::GetFullPath($runtimeRoot))){throw 'RUNTIME_PROFILE_PROJECT_INVALID'}
  $script:runtimeResolvedCompose=Get-Content -LiteralPath $script:runtimeProfile.Data.composeFile -Raw|ConvertFrom-Json -AsHashtable
  $script:composeFile=$script:runtimeProfile.Data.composeFile
  $script:composeArgs=@(Get-RuntimeProfileComposeArguments $script:runtimeProfile.Data)
}

function Assert-RuntimeProfileSensitiveInput {
  param([string]$Path)
  Assert-RuntimePathChain -Path $Path
  $owner=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $acl=Get-Acl -LiteralPath $Path
  if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $owner){throw 'RUNTIME_PROFILE_ACL_INVALID'}
  foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
    if($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -cnotin @($owner,'S-1-5-18')){throw 'RUNTIME_PROFILE_ACL_INVALID'}
  }
}

function Close-RuntimeStartupProfile {
  if($null -ne $script:runtimeMountInputLocks){foreach($handle in $script:runtimeMountInputLocks){$handle.Dispose()};$script:runtimeMountInputLocks=$null}
  if($null -eq $script:runtimeProfile){return}
  try{$script:runtimeProfile.ComposeInputLock.Dispose()}finally{$script:runtimeProfile.ProfileInputLock.Dispose();$script:runtimeProfile=$null}
}

function Test-RuntimeProfileDependencies {
  foreach($dependency in $script:runtimeProfile.Data.dependencies){
    if(-not $dependency.name -or @($dependency.containerNames).Count -eq 0 -or $dependency.health -cnotin @('running','healthy') -or $dependency.startOnColdStart -ne $false){throw 'RUNTIME_PROFILE_DEPENDENCY_INVALID'}
    $available=$true
    foreach($name in $dependency.containerNames){
      try{
        $records=@(ConvertFrom-Json (Invoke-BoundedCommand 'docker.exe' @('container','inspect',$name)))
        if($records.Count -ne 1 -or $records[0].State.Running -ne $true){$available=$false}
        elseif($dependency.health -ceq 'healthy' -and ($null -eq $records[0].State.PSObject.Properties['Health'] -or $records[0].State.Health.Status -cne 'healthy')){$available=$false}
      }catch{$available=$false}
    }
    if($dependency.name -cnotmatch '^[a-z0-9-]+$'){throw 'RUNTIME_PROFILE_DEPENDENCY_INVALID'}
    [Console]::Out.WriteLine('RUNTIME_FEATURE_READINESS; feature='+$dependency.name+'; available='+$available.ToString().ToLowerInvariant())
  }
}

function Start-RuntimeOwnedDependencies {
  $expected=@('mongo','etcd','kafka','minio','redis','openim-server','openim-chat')
  foreach($dependency in $script:runtimeProfile.Data.ownedDependencies){
    if($dependency.project -cne 'openim-local-poc' -or $dependency.startOnColdStart -ne $true -or
       (@($dependency.services) -join ',') -cne ($expected -join ',') -or
       (@($dependency.healthyServices) -join ',') -cne 'openim-server,openim-chat'){throw 'RUNTIME_OWNED_DEPENDENCY_INVALID'}
    Start-SocialOpenIMContainers -Docker {param([string[]]$Arguments) Invoke-BoundedCommand 'docker.exe' $Arguments 30}
  }
}

function Start-NativeRuntime {
  Set-RuntimePhase 'argument-validation'
  if (@($CheckOnly, $Stop, $InstallStartupTask, $FromStartupTask | Where-Object { $_ }).Count -gt 1) { throw 'RUNTIME_MODE_CONFLICT' }

  if (($script:stopServicesSpecified -or $StopServices) -and -not $Stop) { throw 'RUNTIME_STOP_SERVICES_REQUIRE_STOP' }
  $apiImageSpecified = -not [string]::IsNullOrEmpty($ApiImage)
  $sourceHashSpecified = -not [string]::IsNullOrEmpty($SourceSha256)
  if ($apiImageSpecified -ne $sourceHashSpecified) { throw 'RUNTIME_API_IMAGE_ARGUMENTS_REQUIRED' }
  if ($apiImageSpecified -and @($CheckOnly, $Stop, $InstallStartupTask, $FromStartupTask | Where-Object { $_ }).Count) {
    throw 'RUNTIME_API_IMAGE_MODE_CONFLICT'
  }
  if ($apiImageSpecified -and $SourceSha256 -cnotmatch '^[a-f0-9]{64}$') { throw 'RUNTIME_API_IMAGE_SOURCE_HASH_INVALID' }
  if ($InstallStartupTask) {
    Install-RuntimeStartupTask
    Write-Output 'RUNTIME_STARTUP_TASK_INSTALLED'
    return
  }
  if ($Stop) {
    Enter-RuntimeUpdateLock
    try {
      Open-RuntimeStartupProfile
      if ($script:stopServicesSpecified -or $StopServices) { Stop-CooperativeNativeRuntime -Services $StopServices } else { Stop-CooperativeNativeRuntime }
    } finally {
      Close-RuntimeStartupProfile
      Exit-RuntimeUpdateLock
    }
    return
  }
  if ($CheckOnly) {
    Enter-RuntimeUpdateLock
    try {
      Open-RuntimeStartupProfile
      Wait-RuntimeDocker
      $release = Test-RuntimePrerequisites
      if($script:runtimeProfile.Data.Contains('transition')){Write-Output 'RUNTIME_ACTIVATION_PENDING_NOT_STARTED'}else{Write-Output 'RUNTIME_CHECK_PASSED_NOT_STARTED'}
    } finally { Close-RuntimeStartupProfile; Exit-RuntimeUpdateLock }
    return
  }
  Enter-RuntimeUpdateLock
  try {
    Open-RuntimeStartupProfile
    if ($FromStartupTask) { Wait-RuntimeDocker -TimeoutSeconds 300 } else { Wait-RuntimeDocker }
    Assert-NoPendingCooperativeStop
    $script:composeMutationAttempted = $false
    if ($apiImageSpecified) { Update-RuntimeStartupApiProfile -Image $ApiImage -ExpectedHash $SourceSha256 }
    if($script:runtimeProfile.Data.Contains('transition') -and -not $apiImageSpecified){throw 'RUNTIME_API_ACTIVATION_PENDING'}
    $release = Test-RuntimePrerequisites
    $startupPlan = New-RuntimeStartupPlan $release
    if ($apiImageSpecified) {
      Set-RuntimePlanProperty $startupPlan 'ApiOnlyActivation' $true
      Set-RuntimePlanProperty $startupPlan 'ApiOnlyExpectedImage' $ApiImage
    }
    $startupBaseline = @(Assert-RuntimeStartupBaseline $startupPlan $release.volumes)
    if ($apiImageSpecified) { Assert-RuntimeApiOnlyBaseline $startupBaseline }
    if(-not $apiImageSpecified -and $startupBaseline.Count -eq 5 -and @($startupBaseline|Where-Object {$_.Running -ne $true -or $_.ConfigHash -cne $script:runtimeProfile.Data.services[$_.Service].configHash}).Count -eq 0){
      $healthyApiId=[string](@($startupBaseline|Where-Object Service -CEQ 'api')[0].Id)
      Invoke-RuntimePostStartChecks $release $healthyApiId $healthyApiId $null
      Write-Output 'RUNTIME_READY; existing_runtime_preserved=true'
      return
    }
    if($script:resumeApiAlreadyActivated){
      Set-RuntimeInvocationContainerBaseline $startupPlan $startupBaseline
      Set-RuntimeInvocationContainerSnapshot $startupPlan $release.volumes
      $id=[string](@($startupBaseline|Where-Object Service -CEQ 'api')[0].Id)
      Invoke-RuntimePostStartChecks $release $id $id $startupPlan
      Complete-RuntimeApiProfileTransition
      Write-Output 'RUNTIME_READY; pending_settled_without_recreate=true'
      return
    }
    if (-not $release.logRoot -or -not (Test-Path -LiteralPath $release.logRoot -PathType Container)) { throw 'RUNTIME_LOG_DIRECTORY_MISSING' }
    Record-RuntimeHostCapacity
    if(-not $apiImageSpecified){Start-RuntimeOwnedDependencies}
    $log = Join-Path $release.logRoot 'native-runtime-startup.log'
    try {
      Set-RuntimePhase 'compose-readiness'
      $previousApiContainer = (Invoke-Compose @('ps', '--quiet', 'api')).Trim()
      $composeBaseline = @(Assert-RuntimeStartupBaseline $startupPlan $release.volumes)
      Set-RuntimeInvocationContainerBaseline $startupPlan $composeBaseline
      $startupPlan.InvocationContainerIds = @()
      $startupPlan.InvocationCreatedContainerIds = @()
      $startupPlan.InvocationSnapshotVerified = $false
      $script:composeMutationAttempted = $true
      $arguments = if ($apiImageSpecified) {
        @('up', '--detach', '--no-build', '--pull', 'never', '--force-recreate', '--no-deps', '--wait', '--wait-timeout', '180', 'api')
      } else {
        @('up', '--detach', '--no-build', '--pull', 'never', '--wait', '--wait-timeout', '180')
      }
      [void](Invoke-RuntimeComposeMutation $startupPlan $release.volumes $arguments 240)
      $currentApiContainer = (Invoke-Compose @('ps', '--quiet', 'api')).Trim()
      Invoke-RuntimePostStartChecks $release $previousApiContainer $currentApiContainer $startupPlan
      if($apiImageSpecified){Complete-RuntimeApiProfileTransition}
      Add-Content -LiteralPath $log -Value "$([datetime]::UtcNow.ToString('o')) RUNTIME_READY"
      Set-RuntimePhase 'ready'
      Write-Output 'RUNTIME_READY'
    } catch {
      $failurePhase = $script:runtimePhase
      $failureDiagnostic = $script:lastRuntimeCommandDiagnostic
      $failureCode = Get-SafeRuntimeFailureCode $_.Exception.Message
      $containmentStatus = 'not-needed'; $containmentCode = 'none'; $containmentFailed = $false
      if ($script:composeMutationAttempted) {
        if (-not $script:composeFailureSnapshotVerified) {
          $containmentStatus = 'not-proven'; $containmentCode = 'RUNTIME_COMPOSE_FAILURE_INVENTORY_UNVERIFIED'; $containmentFailed = $true
        } else {
          try { $containmentStatus = Stop-RuntimeFailedFeature $startupPlan $release $failurePhase }
          catch { $containmentStatus = 'failed'; $containmentCode = Get-SafeRuntimeFailureCode $_.Exception.Message; $containmentFailed = $true }
        }
      }
      $diagnosticCode = if ($failureDiagnostic -match '^[A-Z][A-Z0-9_]{0,95}$') { $failureDiagnostic } else { 'none' }
      $failureLog = "$([datetime]::UtcNow.ToString('o')) RUNTIME_START_FAILED; phase=$failurePhase; cause=$failureCode; diagnostic=$diagnosticCode; containment=$containmentStatus; containment_cause=$containmentCode; activation_pending=true"
      $failureLogWriteFailed = $false
      try { Add-Content -LiteralPath $log -Value $failureLog } catch { $failureLogWriteFailed = $true }
      Set-RuntimePhase $failurePhase
      $script:lastRuntimeCommandDiagnostic = $failureDiagnostic
      if ($failureLogWriteFailed) { throw 'RUNTIME_START_FAILED_LOG_WRITE_FAILED' }
      if ($containmentFailed) { throw 'RUNTIME_START_FAILED_CONTAINMENT_FAILED' }
      throw 'RUNTIME_START_FAILED'
    }
  } finally { Close-RuntimeStartupProfile; Exit-RuntimeUpdateLock }
}



try { Start-NativeRuntime } catch {
  $diagnostic = if ($script:lastRuntimeCommandDiagnostic) { '; diagnostic=' + $script:lastRuntimeCommandDiagnostic } else { '' }
  [Console]::Error.WriteLine('RUNTIME_FAILED; phase=' + $script:runtimePhase + $diagnostic)
  throw
}
