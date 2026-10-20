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
$composeFile = Join-Path $runtimeRoot 'compose.yaml'
$voiceComposeFile = Join-Path $runtimeRoot 'voice-compose.yaml'
$releaseFile = Join-Path $runtimeRoot 'private/release.env'
$apiFile = Join-Path $runtimeRoot 'private/api.env'
$composeArgs = @('compose', '--project-name', 'riverchat', '--project-directory', $runtimeRoot, '--env-file', $releaseFile, '--file', $composeFile)
$script:lastRuntimeCommandDiagnostic = $null
$script:reportedRuntimePhase = $null
$script:runtimeUpdateLock = $null
$script:runtimeUpdateLockPath = $null
$script:cooperativeStopLease = $null
$script:cooperativeStopSessionStream = $null
$script:cooperativeStopSession = $null
$script:composeMutationAttempted = $false
$script:composeRollbackProofVerified = $false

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
  param([string]$Executable, [string[]]$Arguments, [int]$TimeoutSeconds = 30)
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
    $owned = $projectLabel -ceq 'riverchat' -and
      ((Test-ComposeLabelPaths $configFilesLabel @($composeFile)) -or
        (Test-ComposeLabelPaths $configFilesLabel @($composeFile, $voiceComposeFile))) -and
      (Test-ComposeLabelPaths $workingDirLabel @($runtimeRoot))
    foreach ($mount in $record.Mounts) {
      if ($mount.Type -cne 'volume' -or $mount.Name -cnotin $PreservedVolumes) { continue }
      $index = [Array]::IndexOf($PreservedVolumes, [string]$mount.Name)
      $service = @('mongodb', 'mongodb', 'leaf-postgres')[$index]
      $destination = @('/data/db', '/data/configdb', '/var/lib/postgresql/data')[$index]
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
  $format = '{"Id":{{json .Id}},"Name":{{json .Name}},"Created":{{json .Created}},"Image":{{json .Image}},"ImageRef":{{json .Config.Image}},"Running":{{json .State.Running}},"Status":{{json .State.Status}},"StartedAt":{{json .State.StartedAt}},"Project":{{json (index .Config.Labels "com.docker.compose.project")}},"Service":{{json (index .Config.Labels "com.docker.compose.service")}},"ConfigFiles":{{json (index .Config.Labels "com.docker.compose.project.config_files")}},"WorkingDir":{{json (index .Config.Labels "com.docker.compose.project.working_dir")}},"Mounts":{{json .Mounts}}}'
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
    $configOwned = (Test-ComposeLabelPaths $record.ConfigFiles @($composeFile)) -or
      (Test-ComposeLabelPaths $record.ConfigFiles @($composeFile, $voiceComposeFile))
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
      $index = [Array]::IndexOf($PreservedVolumes, [string]$mount.Name)
      $expectedService = @('mongodb', 'mongodb', 'leaf-postgres')[$index]
      $expectedDestination = @('/data/db', '/data/configdb', '/var/lib/postgresql/data')[$index]
      if ($index -lt 0 -or $record.Service -cne $expectedService -or $mount.Destination -cne $expectedDestination -or $volumeWriters.ContainsKey($mount.Name)) {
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
  if ($files.Count -notin @(1, 2) -or
      -not [StringComparer]::OrdinalIgnoreCase.Equals($files[0], [IO.Path]::GetFullPath($composeFile)) -or
      ($files.Count -eq 2 -and -not [StringComparer]::OrdinalIgnoreCase.Equals($files[1], [IO.Path]::GetFullPath($voiceComposeFile)))) {
    throw 'RUNTIME_COMPOSE_IDENTITY_INVALID'
  }
  return $files
}

function Test-RuntimeKnownComposeFileSet {
  param([string]$Actual)
  return (Test-ComposeLabelPaths $Actual @($composeFile)) -or
    (Test-ComposeLabelPaths $Actual @($composeFile, $voiceComposeFile))
}

function Get-RuntimeComposeFilesFromRecords {
  param([object[]]$Records)
  if (-not $Records.Count) { throw 'RUNTIME_PRIOR_COMPOSE_SET_INVALID' }
  $apiRecords = @($Records | Where-Object Service -CEQ 'api')
  if ($apiRecords.Count -ne 1) { throw 'RUNTIME_PRIOR_COMPOSE_SET_INVALID' }
  $files = @([IO.Path]::GetFullPath($composeFile))
  if (Test-ComposeLabelPaths ([string]$apiRecords[0].ConfigFiles) @($composeFile, $voiceComposeFile)) {
    $files += [IO.Path]::GetFullPath($voiceComposeFile)
  } elseif (-not (Test-ComposeLabelPaths ([string]$apiRecords[0].ConfigFiles) @($composeFile))) {
    throw 'RUNTIME_PRIOR_COMPOSE_SET_INVALID'
  }
  foreach ($record in $Records) {
    if (-not (Test-ComposeLabelPaths ([string]$record.ConfigFiles) $files)) {
      throw 'RUNTIME_PRIOR_COMPOSE_SET_INVALID'
    }
  }
  return $files
}

function Set-RuntimeComposeFiles {
  param([string[]]$Files)
  if ($Files.Count -notin @(1, 2) -or
      -not [StringComparer]::OrdinalIgnoreCase.Equals([IO.Path]::GetFullPath($Files[0]), [IO.Path]::GetFullPath($composeFile)) -or
      ($Files.Count -eq 2 -and -not [StringComparer]::OrdinalIgnoreCase.Equals([IO.Path]::GetFullPath($Files[1]), [IO.Path]::GetFullPath($voiceComposeFile)))) {
    throw 'RUNTIME_COMPOSE_IDENTITY_INVALID'
  }
  $arguments = @('compose', '--project-name', 'riverchat', '--project-directory', $runtimeRoot, '--env-file', $releaseFile)
  foreach ($file in $Files) { $arguments += @('--file', [IO.Path]::GetFullPath($file)) }
  $script:composeArgs = $arguments
}

function Set-RuntimeComposeFilesFromRecords {
  param([object[]]$Records)
  $files = @(Get-RuntimeComposeFilesFromRecords $Records)
  Set-RuntimeComposeFiles $files
  return $files
}

function Get-RuntimeContainerMountSignature {
  param($Record)
  return (@($Record.Mounts | ForEach-Object { "$($_.Type)|$($_.Name)|$($_.Destination)|$($_.Source)|$($_.RW)" } | Sort-Object) -join "`n")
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
          -not (Test-ComposeLabelPaths ([string]$record.ConfigFiles) $plannedConfigFiles) -or
          -not (Test-ComposeLabelPaths ([string]$record.WorkingDir) @($Plan.ComposeWorkingDir))) {
        throw 'RUNTIME_CONTAINER_OWNERSHIP_INVALID'
      }
    }
  }
  $projectRecords = @($Inventory | Where-Object Project -CEQ $Plan.ComposeProject)
  $projectRecords = @(Assert-RuntimeProjectContainers $projectRecords $PreservedVolumes)
  foreach ($record in $projectRecords) {
    if (-not (Test-ComposeLabelPaths ([string]$record.ConfigFiles) $plannedConfigFiles) -or
        -not (Test-ComposeLabelPaths ([string]$record.WorkingDir) @($Plan.ComposeWorkingDir))) {
      throw 'RUNTIME_CONTAINER_OWNERSHIP_INVALID'
    }
  }
  return $projectRecords
}

function Get-RuntimeReleaseProfile {
  param([string]$CurrentPath, [string]$CandidatePath)
  $program = 'const fs=require("node:fs"),{parse}=require("dotenv");const a=parse(fs.readFileSync(process.argv[1])),b=parse(fs.readFileSync(process.argv[2]));const ignored=new Set(["RIVERCHAT_IMAGE","RIVERCHAT_ADMIN_IMAGE"]);const ka=Object.keys(a).filter(k=>!ignored.has(k)).sort(),kb=Object.keys(b).filter(k=>!ignored.has(k)).sort();const same=JSON.stringify(ka)===JSON.stringify(kb)&&ka.every(k=>a[k]===b[k]);console.log(JSON.stringify({sameNonImageValues:same,apiImage:b.RIVERCHAT_IMAGE,adminImage:b.RIVERCHAT_ADMIN_IMAGE,volumes:[b.RIVERCHAT_MONGO_VOLUME,b.RIVERCHAT_MONGO_CONFIG_VOLUME,b.RIVERCHAT_POSTGRES_VOLUME]}));'
  return Invoke-BoundedCommand 'node.exe' @('-e', $program, $CurrentPath, $CandidatePath) | ConvertFrom-Json
}

function Ensure-RuntimeHashBackup {
  param([string]$Path, [string]$Hash, [byte[]]$Bytes)
  if ($Hash -cnotmatch '^[a-f0-9]{64}$' -or (Get-RuntimeFileHash $Path) -cne $Hash) { throw 'RUNTIME_RELEASE_SOURCE_HASH_CHANGED' }
  $privateRoot = Split-Path -Parent $Path
  $backupPath = Join-Path $privateRoot ('release.' + $Hash + '.env.bak')
  Assert-RuntimeReleaseProtection $privateRoot -Directory
  if ([IO.File]::Exists($backupPath)) {
    Assert-RuntimeReleaseProtection $backupPath -ReadOnly
    if ((Get-RuntimeFileHash $backupPath) -cne $Hash) { throw 'RUNTIME_RELEASE_BACKUP_HASH_MISMATCH' }
    return $backupPath
  }
  $stage = Join-Path $privateRoot ('release-runtime-backup-' + [guid]::NewGuid().ToString('N') + '.stage')
  $stageCreated = $false
  try {
    $stream = [IO.File]::Open($stage, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    $stageCreated = $true
    try { Assert-RuntimeReleaseProtection $stage; $stream.Write($Bytes, 0, $Bytes.Length); $stream.Flush($true) }
    finally { $stream.Dispose() }
    Assert-RuntimeReleaseProtection $stage
    if ((Get-RuntimeFileHash $stage) -cne $Hash -or (Get-RuntimeFileHash $Path) -cne $Hash) { throw 'RUNTIME_RELEASE_BACKUP_HASH_MISMATCH' }
    [IO.File]::SetAttributes($stage, ([IO.File]::GetAttributes($stage) -bor [IO.FileAttributes]::ReadOnly))
    Assert-RuntimeReleaseProtection $stage -ReadOnly
    [IO.File]::Move($stage, $backupPath)
    Assert-RuntimeReleaseProtection $backupPath -ReadOnly
    if ((Get-RuntimeFileHash $backupPath) -cne $Hash) { throw 'RUNTIME_RELEASE_BACKUP_HASH_MISMATCH' }
    return $backupPath
  } finally {
    if ($stageCreated -and [IO.File]::Exists($stage)) { [IO.File]::Delete($stage) }
  }
}

function Get-RuntimeBytesHash([byte[]]$Bytes) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($sha.ComputeHash($Bytes)).Replace('-', '').ToLowerInvariant() }
  finally { $sha.Dispose() }
}

function New-RuntimeApiPinRollbackPlan([string]$PriorHash, [string]$TargetHash, [byte[]]$PriorBytes) {
  if ($PriorHash -cnotmatch '^[a-f0-9]{64}$' -or $TargetHash -cnotmatch '^[a-f0-9]{64}$' -or $PriorHash -ceq $TargetHash) {
    throw 'RUNTIME_API_PIN_HASH_INVALID'
  }
  $releasePath = Join-Path $runtimeRoot 'private/release.env'
  Assert-RuntimeReleaseProtection $releasePath
  if ((Get-RuntimeFileHash $releasePath) -cne $PriorHash -or (Get-RuntimeBytesHash $PriorBytes) -cne $PriorHash) {
    throw 'RUNTIME_RELEASE_SOURCE_HASH_CHANGED'
  }
  $privateRoot = Split-Path -Parent $releasePath
  $priorBackup = Join-Path $privateRoot ('release.' + $PriorHash + '.env.bak')
  $null = Ensure-RuntimeHashBackup $releasePath $PriorHash $PriorBytes
  Assert-RuntimeReleaseProtection $priorBackup -ReadOnly
  if ((Get-RuntimeFileHash $priorBackup) -cne $PriorHash) { throw 'RUNTIME_RELEASE_BACKUP_HASH_MISMATCH' }
  return [pscustomobject]@{ PriorBackup = $priorBackup; PriorHash = $PriorHash; TargetHash = $TargetHash }
}

function Restore-RuntimeApiPin([object]$Plan) {
  Assert-RuntimeReleaseProtection $Plan.PriorBackup -ReadOnly
  if ((Get-RuntimeFileHash $Plan.PriorBackup) -cne $Plan.PriorHash) { throw 'RUNTIME_PRIOR_RELEASE_BACKUP_CHANGED' }
  $releasePath = Join-Path $runtimeRoot 'private/release.env'
  Assert-RuntimeReleaseProtection $releasePath
  if ((Get-RuntimeFileHash $releasePath) -cne $Plan.TargetHash) { throw 'RUNTIME_RELEASE_SOURCE_CAS_MISMATCH' }
  $bytes = [IO.File]::ReadAllBytes($Plan.PriorBackup)
  $privateRoot = Split-Path -Parent $releasePath
  $stage = Join-Path $privateRoot ('release-runtime-api-rollback-' + [guid]::NewGuid().ToString('N') + '.stage')
  $stageCreated = $false
  try {
    $stream = [IO.File]::Open($stage, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    $stageCreated = $true
    try { $stream.Write($bytes, 0, $bytes.Length); $stream.Flush($true) } finally { $stream.Dispose() }
    Assert-RuntimeReleaseProtection $stage
    if ((Get-RuntimeBytesHash $bytes) -cne $Plan.PriorHash -or (Get-RuntimeFileHash $releasePath) -cne $Plan.TargetHash) {
      throw 'RUNTIME_RELEASE_SOURCE_CAS_MISMATCH'
    }
    [IO.File]::Replace($stage, $releasePath, [NullString]::Value, $false)
    Assert-RuntimeReleaseProtection $releasePath
    if ((Get-RuntimeFileHash $releasePath) -cne $Plan.PriorHash) { throw 'RUNTIME_RELEASE_RESTORE_HASH_MISMATCH' }
  } finally {
    [Array]::Clear($bytes, 0, $bytes.Length)
    if ($stageCreated -and [IO.File]::Exists($stage)) { [IO.File]::Delete($stage) }
  }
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
    if ($container.Count -ne 1 -or $container[0].Running -ne $true -or $container[0].Status -cne 'running') {
      throw 'RUNTIME_API_ONLY_BASELINE_NOT_RUNNING'
    }
  }
}

function Resolve-RuntimePriorReleaseBackup {
  param([string]$CurrentPath, [string[]]$PreservedVolumes, [object[]]$PriorContainers)
  $api = @($PriorContainers | Where-Object Service -CEQ 'api')
  $admin = @($PriorContainers | Where-Object Service -CEQ 'admin-panel')
  if ($api.Count -ne 1 -or $admin.Count -ne 1) { throw 'RUNTIME_PRIOR_IMAGE_IDENTITY_INVALID' }
  $backupCandidates = @()
  foreach ($item in @(Get-ChildItem -LiteralPath (Split-Path -Parent $CurrentPath) -File -Filter 'release.*.env.bak')) {
    if ($item.Name -cnotmatch '^release\.([a-f0-9]{64})\.env\.bak$') { continue }
    $expectedHash = $Matches[1]
    try {
      Assert-RuntimeReleaseProtection $item.FullName -ReadOnly
      if ((Get-RuntimeFileHash $item.FullName) -cne $expectedHash) { continue }
      $profile = Get-RuntimeReleaseProfile $CurrentPath $item.FullName
      if ($profile.sameNonImageValues -ne $true -or @($profile.volumes).Count -ne 3 -or
          (@($profile.volumes) -join "`n") -cne ($PreservedVolumes -join "`n") -or
          $profile.apiImage -cnotmatch '^(?:sha256:[a-f0-9]{64}|[^\s@]+@sha256:[a-f0-9]{64})$' -or
          $profile.adminImage -cnotmatch '^(?:sha256:[a-f0-9]{64}|[^\s@]+@sha256:[a-f0-9]{64})$') { continue }
      $apiImage = (Invoke-BoundedCommand 'docker.exe' @('image', 'inspect', '--format', '{{.Id}}', $profile.apiImage)).Trim()
      $adminImage = (Invoke-BoundedCommand 'docker.exe' @('image', 'inspect', '--format', '{{.Id}}', $profile.adminImage)).Trim()
      if ($apiImage -cne $api[0].Image -or $adminImage -cne $admin[0].Image) { continue }
      $otherServicesMatch = $true
      foreach ($service in @('web', 'mongodb', 'leaf-postgres')) {
        $container = @($PriorContainers | Where-Object Service -CEQ $service)
        if ($container.Count -ne 1) { $otherServicesMatch = $false; break }
        $localImage = (Invoke-BoundedCommand 'docker.exe' @('image', 'inspect', '--format', '{{.Id}}', $container[0].ImageRef)).Trim()
        if ($localImage -cne $container[0].Image) { $otherServicesMatch = $false; break }
      }
      if ($otherServicesMatch) { $backupCandidates += [pscustomobject]@{ Path = $item.FullName; Hash = $expectedHash; ApiImage = $apiImage; AdminImage = $adminImage } }
    } catch { continue }
  }
  if ($backupCandidates.Count -ne 1) { throw 'RUNTIME_PRIOR_RELEASE_BACKUP_MISSING_OR_AMBIGUOUS' }
  return $backupCandidates[0]
}

function New-RuntimeRollbackPlan {
  param($Release)
  Set-RuntimePhase 'rollback-preflight'
  $releasePath = Join-Path $runtimeRoot 'private/release.env'
  Assert-RuntimeReleaseProtection $releasePath
  $currentHash = Get-RuntimeFileHash $releasePath
  $bytes = [IO.File]::ReadAllBytes($releasePath)
  try {
    if ($bytes.Length -gt 1048576) { throw 'RUNTIME_RELEASE_SOURCE_TOO_LARGE' }
    $inventory = Get-RuntimeProjectContainers
    $projectContainers = @($inventory | Where-Object Project -CEQ 'riverchat')
    foreach ($record in $inventory) {
      if ($record.Project -cne 'riverchat' -and @($record.Mounts | Where-Object { $_.Type -ceq 'volume' -and $_.Name -cin $Release.volumes }).Count) {
        throw 'RUNTIME_PRESERVED_VOLUME_IN_USE'
      }
    }
    if (-not $projectContainers.Count) {
      return [pscustomobject]@{ Mode = 'new-install'; ApiOnlyActivation = $false; ApiOnlyExpectedImage = $null; TargetHash = $currentHash; PriorIds = @(); BaselineIds = @(); ComposeBaselineIds = $null; InvocationContainerIds = @(); InvocationCreatedContainerIds = @(); PriorComposeConfigFiles = @([IO.Path]::GetFullPath($composeFile)) }
    }
    $owned = @(Assert-RuntimeProjectContainers $projectContainers $Release.volumes -RequireFullServiceSet)
    $priorComposeConfigFiles = @(Get-RuntimeComposeFilesFromRecords $owned)
    $prior = Resolve-RuntimePriorReleaseBackup $releasePath $Release.volumes $owned
    $targetBackup = Ensure-RuntimeHashBackup $releasePath $currentHash $bytes
    return [pscustomobject]@{
      Mode = 'existing-runtime'
      ApiOnlyActivation = $false
      ApiOnlyExpectedImage = $null
      TargetHash = $currentHash
      TargetBackup = $targetBackup
      PriorBackup = $prior.Path
      PriorHash = $prior.Hash
      PriorApiImage = $prior.ApiImage
      PriorAdminImage = $prior.AdminImage
      PriorIds = @($owned | ForEach-Object { $_.Id })
      BaselineIds = @($owned | ForEach-Object { $_.Id })
      ComposeBaselineIds = $null
      InvocationContainerIds = @()
      InvocationCreatedContainerIds = @()
      PriorContainers = $owned
      PriorComposeConfigFiles = $priorComposeConfigFiles
      PreservedVolumes = @($Release.volumes)
    }
  } finally { [Array]::Clear($bytes, 0, $bytes.Length) }
}

function Restore-RuntimePriorReleaseFile {
  param([object]$Plan)
  Assert-RuntimeReleaseProtection $Plan.PriorBackup -ReadOnly
  if ((Get-RuntimeFileHash $Plan.PriorBackup) -cne $Plan.PriorHash) { throw 'RUNTIME_PRIOR_RELEASE_BACKUP_CHANGED' }
  if ((Get-RuntimeFileHash $Plan.TargetBackup) -cne $Plan.TargetHash) { throw 'RUNTIME_TARGET_RELEASE_BACKUP_CHANGED' }
  $releasePath = Join-Path $runtimeRoot 'private/release.env'
  Assert-RuntimeReleaseProtection $releasePath
  if ((Get-RuntimeFileHash $releasePath) -cne $Plan.TargetHash) { throw 'RUNTIME_RELEASE_SOURCE_CAS_MISMATCH' }
  $bytes = [IO.File]::ReadAllBytes($Plan.PriorBackup)
  $stage = Join-Path (Split-Path -Parent $releasePath) ('release-runtime-rollback-' + [guid]::NewGuid().ToString('N') + '.stage')
  $stageCreated = $false
  try {
    $stream = [IO.File]::Open($stage, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    $stageCreated = $true
    try { $stream.Write($bytes, 0, $bytes.Length); $stream.Flush($true) } finally { $stream.Dispose() }
    Assert-RuntimeReleaseProtection $stage
    [IO.File]::Replace($stage, $releasePath, [NullString]::Value, $false)
    Assert-RuntimeReleaseProtection $releasePath
    if ((Get-RuntimeFileHash $releasePath) -cne $Plan.PriorHash) { throw 'RUNTIME_RELEASE_RESTORE_HASH_MISMATCH' }
  } finally {
    [Array]::Clear($bytes, 0, $bytes.Length)
    if ($stageCreated -and [IO.File]::Exists($stage)) { [IO.File]::Delete($stage) }
  }
}

function Stop-RuntimeCreatedContainers {
  param([object]$Plan, [string[]]$PreservedVolumes)
  if (@($Plan.PriorIds).Count) { throw 'RUNTIME_NEW_INSTALL_PRIOR_CONTAINERS_PRESENT' }
  if ($null -eq $Plan.InvocationContainerIds) { throw 'RUNTIME_ROLLBACK_INVOCATION_SNAPSHOT_MISSING' }
  if ($null -eq $Plan.ComposeBaselineIds -or @($Plan.ComposeBaselineIds).Count -or
      $null -eq $Plan.InvocationCreatedContainerIds -or -not @($Plan.InvocationCreatedContainerIds).Count) {
    if (@($Plan.InvocationContainerIds).Count -ne 0 -or
        $null -eq $Plan.InvocationSnapshotVerified -or $Plan.InvocationSnapshotVerified -ne $true -or
        $null -eq $Plan.InvocationCreatedContainerIds -or @($Plan.InvocationCreatedContainerIds).Count -ne 0) {
      if ($null -eq $Plan.InvocationContainerIds -or -not @($Plan.InvocationContainerIds).Count) { throw 'RUNTIME_ROLLBACK_INVOCATION_SNAPSHOT_MISSING' }
      throw 'RUNTIME_ROLLBACK_CREATED_CONTAINER_PROOF_MISSING'
    }
  }
  $inventory = @(Get-RuntimeProjectContainers)
  $records = @(Assert-RuntimeLockedComposeInventory $inventory $Plan $PreservedVolumes)
  Assert-RuntimeInvocationContainerSnapshot $Plan $records
  if (-not $records.Count) { return }
  $createdIds = @($Plan.InvocationCreatedContainerIds | ForEach-Object { [string]$_ })
  $targets = @($records | Where-Object { $_.Id -cin $createdIds })
  if ($targets.Count -ne $createdIds.Count -or $targets.Count -ne $records.Count -or
      @($targets | Where-Object { $_.Id -cin $Plan.ComposeBaselineIds }).Count) {
    throw 'RUNTIME_ROLLBACK_CREATED_CONTAINER_PROOF_MISSING'
  }
  $script:cooperativeStopSession = New-CooperativeStopSession
  $session = $script:cooperativeStopSession
  $session.targets = @($targets | Select-Object Id, Created, StartedAt, Service)
  Save-CooperativeStopSession $session
  $stopOrder = @('web', 'admin-panel', 'api', 'mongodb', 'leaf-postgres')
  foreach ($service in $stopOrder) {
    $target = @($targets | Where-Object Service -CEQ $service)
    if (-not $target.Count) { continue }
    $currentInventory = @(Get-RuntimeProjectContainers | Where-Object Project -CEQ 'riverchat')
    Assert-RuntimeInvocationContainerSnapshot $Plan $currentInventory
    $current = @(Get-CooperativeStopRecords @($target[0].Id))[0]
    Assert-CooperativeStopOwnership $current
    if ($current.Created -cne $target[0].Created -or $current.StartedAt -cne $target[0].StartedAt -or
        $current.Service -cne $target[0].Service -or $current.Image -cne $target[0].Image) {
      throw 'RUNTIME_ROLLBACK_CONTAINER_IDENTITY_CHANGED'
    }
    if ($current.Running) {
      [void](Invoke-CooperativeDockerCommand @('container', 'stop', '--signal', 'SIGTERM', '--timeout', '-1', $target[0].Id) 90)
    }
    $after = @(Get-CooperativeStopRecords @($target[0].Id))[0]
    Assert-CooperativeStopOwnership $after
    if ($after.Created -cne $target[0].Created -or $after.StartedAt -cne $target[0].StartedAt -or
        $after.Service -cne $target[0].Service -or $after.Image -cne $target[0].Image) {
      throw 'RUNTIME_ROLLBACK_STOP_NOT_VERIFIED'
    }
    Assert-CooperativeStopCleanExit $after 'RUNTIME_ROLLBACK_STOP_NOT_VERIFIED'
  }
  $finalInventory = @(Get-RuntimeProjectContainers | Where-Object Project -CEQ 'riverchat')
  Assert-RuntimeInvocationContainerSnapshot $Plan $finalInventory
  $finalStopRecords = @(Get-CooperativeStopRecords @($targets | ForEach-Object { [string]$_.Id }))
  if ($finalStopRecords.Count -ne $targets.Count) { throw 'RUNTIME_ROLLBACK_STOP_NOT_VERIFIED' }
  foreach ($target in $targets) {
    $final = @($finalStopRecords | Where-Object Id -CEQ $target.Id)
    if ($final.Count -ne 1) { throw 'RUNTIME_ROLLBACK_STOP_NOT_VERIFIED' }
    $final = $final[0]
    Assert-CooperativeStopOwnership $final
    if ($final.Created -cne $target.Created -or $final.StartedAt -cne $target.StartedAt -or
        $final.Service -cne $target.Service -or $final.Image -cne $target.Image) {
      throw 'RUNTIME_ROLLBACK_STOP_NOT_VERIFIED'
    }
    Assert-CooperativeStopCleanExit $final 'RUNTIME_ROLLBACK_STOP_NOT_VERIFIED'
  }
  Complete-CooperativeStopSession $session
}

function Assert-RuntimeInvocationContainerSnapshot {
  param([object]$Plan, [object[]]$Records)
  $expectedIds = @($Plan.InvocationContainerIds | Sort-Object)
  $actualIds = @($Records | ForEach-Object { [string]$_.Id } | Sort-Object)
  if ((-not $expectedIds.Count -and ($null -eq $Plan.InvocationSnapshotVerified -or $Plan.InvocationSnapshotVerified -ne $true)) -or
      ($actualIds -join "`n") -cne ($expectedIds -join "`n")) {
    throw 'RUNTIME_ROLLBACK_CONTAINER_OWNERSHIP_CHANGED'
  }
}

function Set-RuntimeInvocationContainerSnapshot {
  param([object]$Plan, [string[]]$PreservedVolumes)
  if ($null -eq $script:runtimeUpdateLock) { throw 'RUNTIME_OPERATION_LOCK_REQUIRED' }
  if ($null -eq $Plan.ComposeBaselineIds) { throw 'RUNTIME_ROLLBACK_BASELINE_SNAPSHOT_MISSING' }
  $inventory = @(Get-RuntimeProjectContainers)
  $records = @(Assert-RuntimeLockedComposeInventory $inventory $Plan $PreservedVolumes)
  $records = @(Assert-RuntimeProjectContainers $records $PreservedVolumes -RequireFullServiceSet)
  $ids = @($records | ForEach-Object { [string]$_.Id })
  if (@($ids | Select-Object -Unique).Count -ne $ids.Count -or
      ($Plan.Mode -ceq 'new-install' -and @($Plan.ComposeBaselineIds).Count -ne 0)) {
    throw 'RUNTIME_ROLLBACK_CONTAINER_OWNERSHIP_CHANGED'
  }
  $baselineIds = @($Plan.ComposeBaselineIds | ForEach-Object { [string]$_ })
  if ($Plan.Mode -ceq 'existing-runtime') {
    $baselineIdsSorted = (@($baselineIds | Sort-Object) -join "`n")
    $priorIdsSorted = (@($Plan.PriorIds | ForEach-Object { [string]$_ } | Sort-Object) -join "`n")
    if ($baselineIdsSorted -cne $priorIdsSorted) { throw 'RUNTIME_ROLLBACK_CONTAINER_OWNERSHIP_CHANGED' }
  }
  $baselineSet = @{}
  foreach ($id in $baselineIds) { $baselineSet[$id] = $true }
  $Plan.InvocationCreatedContainerIds = @($ids | Where-Object { -not $baselineSet.ContainsKey($_) })
  if ($Plan.Mode -ceq 'new-install' -and -not @($Plan.InvocationCreatedContainerIds).Count) {
    throw 'RUNTIME_ROLLBACK_CREATED_CONTAINER_PROOF_MISSING'
  }
  $Plan.InvocationContainerIds = $ids
  Set-RuntimePlanProperty $Plan 'InvocationSnapshotVerified' $true
  Set-RuntimePlanProperty $Plan 'InvocationRecords' @($records)
}

function Set-RuntimeFailedComposeSnapshot {
  param([object]$Plan, [string[]]$PreservedVolumes)
  if ($null -eq $script:runtimeUpdateLock) { throw 'RUNTIME_OPERATION_LOCK_REQUIRED' }
  if ($null -eq $Plan.ComposeBaselineIds -or $null -eq $Plan.ComposeBaselineRecords) {
    throw 'RUNTIME_ROLLBACK_BASELINE_SNAPSHOT_MISSING'
  }
  $baselineIds = @($Plan.ComposeBaselineIds | ForEach-Object { [string]$_ })
  if (@($baselineIds | Where-Object { $_ -cnotmatch '^[0-9a-f]{64}$' }).Count -or
      @($baselineIds | Select-Object -Unique).Count -ne $baselineIds.Count -or
      (@($Plan.ComposeBaselineRecords | ForEach-Object { [string]$_.Id } | Sort-Object) -join "`n") -cne (@($baselineIds | Sort-Object) -join "`n")) {
    throw 'RUNTIME_ROLLBACK_BASELINE_SNAPSHOT_INVALID'
  }
  if ($Plan.Mode -ceq 'new-install' -and $baselineIds.Count -ne 0) { throw 'RUNTIME_STARTUP_BASELINE_CHANGED' }
  if ($Plan.Mode -ceq 'existing-runtime' -and
      (@($baselineIds | Sort-Object) -join "`n") -cne (@($Plan.PriorIds | ForEach-Object { [string]$_ } | Sort-Object) -join "`n")) {
    throw 'RUNTIME_STARTUP_BASELINE_CHANGED'
  }
  if ($Plan.Mode -cnotin @('new-install', 'existing-runtime')) { throw 'RUNTIME_ROLLBACK_PLAN_INVALID' }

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
      throw 'RUNTIME_ROLLBACK_CONTAINER_OWNERSHIP_CHANGED'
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
  if ($null -eq $Records) { throw 'RUNTIME_ROLLBACK_BASELINE_SNAPSHOT_MISSING' }
  $records = @($Records | Where-Object Project -CEQ 'riverchat')
  $ids = @($records | ForEach-Object { [string]$_.Id })
  if (@($ids | Where-Object { $_ -cnotmatch '^[0-9a-f]{64}$' }).Count -or
      @($ids | Select-Object -Unique).Count -ne $ids.Count) {
    throw 'RUNTIME_ROLLBACK_BASELINE_SNAPSHOT_INVALID'
  }
  if ($Plan.Mode -ceq 'new-install' -and $ids.Count) { throw 'RUNTIME_STARTUP_BASELINE_CHANGED' }
  if ($Plan.Mode -ceq 'existing-runtime') {
    $baselineIdsSorted = (@($ids | Sort-Object) -join "`n")
    $priorIdsSorted = (@($Plan.PriorIds | ForEach-Object { [string]$_ } | Sort-Object) -join "`n")
    if ($baselineIdsSorted -cne $priorIdsSorted) { throw 'RUNTIME_STARTUP_BASELINE_CHANGED' }
  }
  if ($Plan.Mode -cnotin @('new-install', 'existing-runtime')) { throw 'RUNTIME_ROLLBACK_PLAN_INVALID' }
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

function Assert-RuntimeRollbackOwnership {
  param([object]$Plan, [string[]]$PreservedVolumes)
  if ($null -eq $Plan.InvocationContainerIds -or
      (@($Plan.InvocationContainerIds).Count -eq 0 -and ($null -eq $Plan.InvocationSnapshotVerified -or $Plan.InvocationSnapshotVerified -ne $true))) {
    throw 'RUNTIME_ROLLBACK_INVOCATION_SNAPSHOT_MISSING'
  }
  $inventory = @(Get-RuntimeProjectContainers)
  $projectContainers = @(Assert-RuntimeLockedComposeInventory $inventory $Plan $PreservedVolumes)
  Assert-RuntimeInvocationContainerSnapshot $Plan $projectContainers
  $current = @(Assert-RuntimeProjectContainers $projectContainers $PreservedVolumes)
  Assert-RuntimePorts -PreservedVolumes $PreservedVolumes
  foreach ($container in $current) {
    $prior = @($Plan.PriorContainers | Where-Object Service -CEQ $container.Service)
    if ($prior.Count -ne 1) {
      throw 'RUNTIME_ROLLBACK_CONTAINER_OWNERSHIP_CHANGED'
    }
  }
  return $current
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
  if ($Plan.Mode -cne 'existing-runtime') { throw 'RUNTIME_ROLLBACK_PLAN_INVALID' }
  $current = @(Assert-RuntimeProjectContainers $current $PreservedVolumes -RequireFullServiceSet)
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

function Assert-RuntimePriorComposeImages {
  param([object]$Plan)
  [void](Invoke-Compose @('config', '--quiet'))
  $configuration = ConvertFrom-Json (Invoke-Compose @('config', '--format', 'json')) -ErrorAction Stop
  $servicesProperty = $configuration.PSObject.Properties['services']
  $volumesProperty = $configuration.PSObject.Properties['volumes']
  if ($null -eq $servicesProperty -or $null -eq $servicesProperty.Value -or
      $null -eq $volumesProperty -or $null -eq $volumesProperty.Value) { throw 'RUNTIME_PRIOR_CONFIG_INVALID' }
  $serviceNames = @('api', 'web', 'admin-panel', 'mongodb', 'leaf-postgres')
  $serviceProperties = @($servicesProperty.Value.PSObject.Properties)
  if ($serviceProperties.Count -ne $serviceNames.Count) { throw 'RUNTIME_PRIOR_SERVICE_SET_INVALID' }
  $expectedMounts = @{
    mongodb = @{ '/data/db' = $Plan.PreservedVolumes[0]; '/data/configdb' = $Plan.PreservedVolumes[1] }
    'leaf-postgres' = @{ '/var/lib/postgresql/data' = $Plan.PreservedVolumes[2] }
  }
  $actualMounts = @{}
  foreach ($serviceName in $serviceNames) {
    $serviceProperty = $servicesProperty.Value.PSObject.Properties[$serviceName]
    $expected = @($Plan.PriorContainers | Where-Object Service -CEQ $serviceName)
    $imageRef = if ($null -eq $serviceProperty) { $null } else { [string](Get-ComposeLabel $serviceProperty.Value 'image') }
    if ($expected.Count -ne 1 -or -not $imageRef) { throw 'RUNTIME_PRIOR_CONFIG_INVALID' }
    $imageId = (Invoke-BoundedCommand 'docker.exe' @('image', 'inspect', '--format', '{{.Id}}', $imageRef)).Trim()
    if ($imageId -cne $expected[0].Image) { throw 'RUNTIME_PRIOR_IMAGE_IDENTITY_CHANGED' }
    $mountProperty = $serviceProperty.Value.PSObject.Properties['volumes']
    $mounts = @()
    if ($null -ne $mountProperty -and $null -ne $mountProperty.Value) { $mounts = @($mountProperty.Value) }
    foreach ($mount in $mounts) {
      if ((Get-ComposeLabel $mount 'type') -cne 'volume') { continue }
      $source = [string](Get-ComposeLabel $mount 'source')
      $target = [string](Get-ComposeLabel $mount 'target')
      $definition = $volumesProperty.Value.PSObject.Properties[$source]
      if ($null -eq $definition -or $null -eq $expectedMounts[$serviceName] -or
          -not $expectedMounts[$serviceName].ContainsKey($target) -or
          (Get-ComposeLabel $definition.Value 'external') -cne 'True' -or
          (Get-ComposeLabel $definition.Value 'name') -cne $expectedMounts[$serviceName][$target]) {
        throw 'RUNTIME_PRIOR_VOLUME_MAPPING_INVALID'
      }
      $key = $serviceName + '|' + $target
      if ($actualMounts.ContainsKey($key)) { throw 'RUNTIME_PRIOR_VOLUME_MAPPING_INVALID' }
      $actualMounts[$key] = $source
    }
  }
  $volumeNames = @($volumesProperty.Value.PSObject.Properties | ForEach-Object { [string](Get-ComposeLabel $_.Value 'name') })
  if ($volumeNames.Count -ne 3 -or @($volumeNames | Where-Object { $_ -cnotin $Plan.PreservedVolumes }).Count -or
      @($Plan.PreservedVolumes | Where-Object { $_ -cnotin $volumeNames }).Count -or $actualMounts.Count -ne 3) {
    throw 'RUNTIME_PRIOR_VOLUME_SET_INVALID'
  }
}

function Invoke-RuntimeComposeMutation {
  param([object]$Plan, [string[]]$PreservedVolumes, [string[]]$Arguments, [int]$TimeoutSeconds)
  $script:composeRollbackProofVerified = $false
  try {
    $output = Invoke-Compose $Arguments $TimeoutSeconds
    Set-RuntimeInvocationContainerSnapshot $Plan $PreservedVolumes
    Assert-RuntimeApiOnlyScope $Plan
    $script:composeRollbackProofVerified = $true
    return $output
  } catch {
    $failure = $_
    $failureDiagnostic = $script:lastRuntimeCommandDiagnostic
    if ($Plan.ApiOnlyActivation -eq $true -and $failure.Exception.Message -like 'RUNTIME_API_ONLY_*') {
      $script:composeRollbackProofVerified = $false
      $script:lastRuntimeCommandDiagnostic = $failureDiagnostic
      throw $failure
    }
    try {
      Set-RuntimeFailedComposeSnapshot $Plan $PreservedVolumes
      $script:composeRollbackProofVerified = $true
    } catch {
      $script:composeRollbackProofVerified = $false
      $script:lastRuntimeCommandDiagnostic = $failureDiagnostic
      throw 'RUNTIME_COMPOSE_FAILURE_INVENTORY_UNVERIFIED'
    }
    $script:lastRuntimeCommandDiagnostic = $failureDiagnostic
    throw $failure
  }
}

function Invoke-RuntimePostStartChecks {
  param($Release, [string]$PreviousApiContainer, [string]$ApiContainer, [object]$RollbackPlan)
  if (-not $ApiContainer) { throw 'RUNTIME_API_CONTAINER_ID_MISSING' }
  if ($PreviousApiContainer -cne $ApiContainer) {
    if ($null -ne $RollbackPlan -and $RollbackPlan.ApiOnlyActivation -eq $true) {
      # The web gateway uses Docker DNS with a five-second cache; keep its identity
      # stable and let that bounded cache expire after the API container is ready.
      Start-Sleep -Seconds 6
    } else {
      $arguments = @('up', '--detach', '--no-build', '--pull', 'never', '--force-recreate', '--wait', '--wait-timeout', '60', 'web')
      if ($null -ne $RollbackPlan) {
        [void](Invoke-RuntimeComposeMutation $RollbackPlan $Release.volumes $arguments 90)
      } else {
        [void](Invoke-Compose $arguments 90)
      }
    }
  }
  if ($null -ne $RollbackPlan) { Assert-RuntimeApiOnlyScope $RollbackPlan }
  Set-RuntimePhase 'post-start-ownership'
  Assert-RuntimePorts -PreservedVolumes $Release.volumes -RequirePublishedPorts
  Set-RuntimePhase 'pair-readiness'
  [void](Invoke-BoundedCommand 'node.exe' @((Join-Path $runtimeRoot 'pair.cjs')))
  Set-RuntimePhase 'admin-health'
  $health = Invoke-WebRequest -Uri 'http://127.0.0.1:3050/health' -TimeoutSec 10 -MaximumRedirection 0
  if ($health.StatusCode -ne 200) { throw 'RUNTIME_ADMIN_HEALTH_FAILED' }
}

function Invoke-RuntimeRollback {
  param([object]$Plan, $Release)
  if ($Plan.Mode -ceq 'new-install') {
  Set-RuntimePhase 'rollback-new-install-stop'
    Stop-RuntimeCreatedContainers $Plan $Release.volumes
    return
  }
  if ($Plan.Mode -cne 'existing-runtime') { throw 'RUNTIME_ROLLBACK_PLAN_INVALID' }
  Set-RuntimePhase 'rollback-ownership-check'
  [void](Assert-RuntimeRollbackOwnership $Plan $Release.volumes)
  Assert-RuntimePriorImages $Plan
  Restore-RuntimePriorReleaseFile $Plan
  if ($Plan.ApiOnlyActivation -eq $true) {
    $priorApi = @($Plan.PriorContainers | Where-Object Service -CEQ 'api')
    if ($priorApi.Count -ne 1) { throw 'RUNTIME_PRIOR_IMAGE_IDENTITY_INVALID' }
    Set-RuntimePlanProperty $Plan 'ApiOnlyExpectedImage' $priorApi[0].ImageRef
  }
  $priorComposeFiles = @($Plan.PriorComposeConfigFiles)
  if ($priorComposeFiles.Count -eq 2) {
    $voiceOverlayStatus = Get-RuntimeVoiceOverlayStatus
    if (-not $voiceOverlayStatus.Enabled) {
      $priorComposeFiles = @([IO.Path]::GetFullPath($composeFile))
      Write-RuntimeOptionalFeatureStatus 'voice' 'unavailable' $voiceOverlayStatus.Reason
    }
  }
  Set-RuntimeComposeFiles $priorComposeFiles
  Assert-RuntimePriorComposeImages $Plan
  Set-RuntimePhase 'rollback-compose-readiness'
  $previousApiContainer = (Invoke-Compose @('ps', '--quiet', 'api')).Trim()
  $rollbackProjectContainers = @(Get-RuntimeProjectContainers | Where-Object Project -CEQ 'riverchat')
  Assert-RuntimeInvocationContainerSnapshot $Plan $rollbackProjectContainers
  $rollbackArguments = if ($Plan.ApiOnlyActivation -eq $true) {
    @('up', '--detach', '--no-build', '--pull', 'never', '--force-recreate', '--no-deps', '--wait', '--wait-timeout', '180', 'api')
  } else {
    @('up', '--detach', '--no-build', '--pull', 'never', '--wait', '--wait-timeout', '180')
  }
  if ($Plan.ApiOnlyActivation -eq $true) {
    [void](Invoke-RuntimeComposeMutation $Plan $Plan.PreservedVolumes $rollbackArguments 240)
  } else {
    [void](Invoke-Compose $rollbackArguments 240)
  }
  $apiContainer = (Invoke-Compose @('ps', '--quiet', 'api')).Trim()
  $priorRelease = [pscustomobject]@{ volumes = @($Plan.PreservedVolumes) }
  $rollbackPlanForChecks = if ($Plan.ApiOnlyActivation -eq $true) { $Plan } else { $null }
  Invoke-RuntimePostStartChecks $priorRelease $previousApiContainer $apiContainer $rollbackPlanForChecks
}

function Assert-RuntimePriorImages {
  param([object]$Plan)
  foreach ($container in $Plan.PriorContainers) {
    $imageId = (Invoke-BoundedCommand 'docker.exe' @('image', 'inspect', '--format', '{{.Id}}', $container.ImageRef)).Trim()
    if ($imageId -cne $container.Image) { throw 'RUNTIME_PRIOR_IMAGE_IDENTITY_CHANGED' }
  }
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

function Get-RuntimeVoiceOverlayStatus {
  try {
    $readCaPath = 'const fs=require("node:fs"),{parse}=require("dotenv");const d=parse(fs.readFileSync(process.argv[1]));console.log(d.RIVERCHAT_VOICE_CA_FILE || "");'
    $voiceCaPath = (Invoke-BoundedCommand 'node.exe' @('-e', $readCaPath, $releaseFile)).Trim()
    if (-not $voiceCaPath) { return [pscustomobject]@{ Enabled = $false; Reason = 'not-configured' } }
    if (-not (Test-Path -LiteralPath $voiceComposeFile -PathType Leaf) -or
        -not (Test-Path -LiteralPath $voiceCaPath -PathType Leaf)) {
      return [pscustomobject]@{ Enabled = $false; Reason = 'wiring-file-missing' }
    }
    Assert-RuntimePathChain -Path $voiceComposeFile
    Assert-RuntimePathChain -Path $voiceCaPath
    $voiceCaCheck = 'const fs=require("node:fs"),path=require("node:path"),d=require("dotenv").parse(fs.readFileSync(process.argv[1]));const p=d.RIVERCHAT_VOICE_CA_FILE;if(!p||!path.isAbsolute(p)||!fs.statSync(p).isFile()||!fs.readFileSync(p,"utf8").includes("-----BEGIN CERTIFICATE-----"))process.exit(1);'
    [void](Invoke-BoundedCommand 'node.exe' @('-e', $voiceCaCheck, $releaseFile))
    $networks = @((Invoke-BoundedCommand 'docker.exe' @('network', 'ls', '--format', '{{.Name}}')) -split '\r?\n' | Where-Object { $_ })
    if ($networks -cnotcontains 'leaf-voice-control') {
      return [pscustomobject]@{ Enabled = $false; Reason = 'network-unavailable' }
    }
    return [pscustomobject]@{ Enabled = $true; Reason = 'configured' }
  } catch {
    return [pscustomobject]@{ Enabled = $false; Reason = 'wiring-unavailable' }
  }
}

function Test-RuntimePrerequisites {
  Set-RuntimePhase 'required-files'
  foreach ($file in @(
    $composeFile,
    (Join-Path $runtimeRoot 'nginx.conf'),
    $releaseFile,
    $apiFile,
    (Join-Path $runtimeRoot 'private/librechat.yaml'),
    (Join-Path $runtimeRoot 'private/wacli'),
    (Join-Path $runtimeRoot 'preflight.cjs'),
    (Join-Path $runtimeRoot 'pair.cjs')
  )) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw 'RUNTIME_REQUIRED_FILE_MISSING' }
  }
  Set-RuntimePhase 'filesystem-path-preflight'
  foreach ($directory in @(
    $repoRoot,
    $runtimeRoot,
    (Join-Path $runtimeRoot 'private'),
    (Join-Path $repoRoot 'data/runtime'),
    (Join-Path $repoRoot 'uploads'),
    (Join-Path $repoRoot 'images'),
    (Join-Path $repoRoot 'skill'),
    (Join-Path $repoRoot 'logs')
  )) {
    Assert-RuntimePathChain -Path $directory -Directory
  }
  foreach ($file in @(
    $composeFile,
    (Join-Path $runtimeRoot 'nginx.conf'),
    $releaseFile,
    $apiFile,
    (Join-Path $runtimeRoot 'private/librechat.yaml'),
    (Join-Path $runtimeRoot 'private/wacli'),
    (Join-Path $runtimeRoot 'preflight.cjs'),
    (Join-Path $runtimeRoot 'pair.cjs')
  )) {
    Assert-RuntimePathChain -Path $file
  }
  Set-RuntimePhase 'configuration-preflight'
  [void](Invoke-BoundedCommand 'node.exe' @((Join-Path $runtimeRoot 'preflight.cjs')))
  $voiceOverlayStatus = Get-RuntimeVoiceOverlayStatus
  if ($voiceOverlayStatus.Enabled) {
    $script:composeArgs += @('--file', $voiceComposeFile)
  } else {
    Write-RuntimeOptionalFeatureStatus 'voice' 'unavailable' $voiceOverlayStatus.Reason
  }
  Set-RuntimePhase 'compose-validation'
  [void](Invoke-Compose @('config', '--quiet'))
  $renderedConfiguration = $null
  try {
    $renderedConfiguration = ConvertFrom-Json (Invoke-Compose @('config', '--format', 'json')) -ErrorAction Stop
  } catch {
    throw 'RUNTIME_CONFIG_RENDER_INVALID'
  }
  Assert-RenderedRuntimePorts $renderedConfiguration
  $readRelease = 'const fs=require("node:fs");const r=require("dotenv").parse(fs.readFileSync(process.argv[1]));console.log(JSON.stringify({images:[r.RIVERCHAT_IMAGE,r.RIVERCHAT_ADMIN_IMAGE],volumes:[r.RIVERCHAT_MONGO_VOLUME,r.RIVERCHAT_MONGO_CONFIG_VOLUME,r.RIVERCHAT_POSTGRES_VOLUME],logRoot:r.RIVERCHAT_LOG_ROOT}));'
  $release = ConvertFrom-Json (Invoke-BoundedCommand 'node.exe' @('-e', $readRelease, $releaseFile))
  if (@($release.volumes).Count -ne 3 -or @($release.volumes | Select-Object -Unique).Count -ne 3) { throw 'RUNTIME_VOLUME_SET_INVALID' }
  $images = @((Invoke-Compose @('config', '--images')) -split '\r?\n' | Where-Object { $_ })
  if ($images.Count -ne 5) { throw 'RUNTIME_IMAGE_SET_INVALID' }
  $imageIndex = 0
  foreach ($image in $images) {
    $imageIndex++
    Set-RuntimePhase 'image-inspection'
    Write-RuntimeProgress -Phase 'image-inspection' -Current $imageIndex -Total $images.Count
    if (-not $image) { throw 'RUNTIME_IMAGE_MISSING' }
    [void](Invoke-BoundedCommand 'docker.exe' @('image', 'inspect', '--format', '{{.Id}}', $image))
  }
  $volumeIndex = 0
  foreach ($volume in $release.volumes) {
    $volumeIndex++
    Set-RuntimePhase 'volume-inspection'
    Write-RuntimeProgress -Phase 'volume-inspection' -Current $volumeIndex -Total $release.volumes.Count
    if (-not $volume) { throw 'RUNTIME_VOLUME_MISSING' }
    [void](Invoke-BoundedCommand 'docker.exe' @('volume', 'inspect', '--format', '{{.Name}}', $volume))
  }
  Set-RuntimePhase 'runtime-ownership'
  Assert-RuntimePorts -PreservedVolumes $release.volumes
  return $release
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

function Get-RuntimeDockerRemainingMilliseconds {
  param([Diagnostics.Stopwatch]$Clock, [int]$TimeoutSeconds = 60)
  return ($TimeoutSeconds * 1000) - $Clock.ElapsedMilliseconds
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
    $cursor = $item.Parent.FullName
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
  $format = '{"Id":{{json .Id}},"Created":{{json .Created}},"Image":{{json .Image}},"ImageRef":{{json .Config.Image}},"Mounts":{{json .Mounts}},"Running":{{json .State.Running}},"Status":{{json .State.Status}},"ExitCode":{{json .State.ExitCode}},"OOMKilled":{{json .State.OOMKilled}},"Error":{{json .State.Error}},"StartedAt":{{json .State.StartedAt}},"Project":{{json (index .Config.Labels "com.docker.compose.project")}},"Service":{{json (index .Config.Labels "com.docker.compose.service")}},"ConfigFiles":{{json (index .Config.Labels "com.docker.compose.project.config_files")}},"WorkingDir":{{json (index .Config.Labels "com.docker.compose.project.working_dir")}},"Command":{{json .Config.Cmd}},"Entrypoint":{{json .Config.Entrypoint}},"Mode":"{{range .Config.Env}}{{if eq . "LIBRECHAT_SHUTDOWN_MODE=cooperative"}}cooperative{{end}}{{end}}"}'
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
      -not ((Test-ComposeLabelPaths $Record.ConfigFiles @($composeFile)) -or (Test-ComposeLabelPaths $Record.ConfigFiles @($composeFile, $voiceComposeFile)))) {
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

function Assert-CooperativeStopRuntimeContract {
  param([object[]]$Records)
  $configuration = Invoke-Compose @('config', '--format', 'json') | ConvertFrom-Json
  if ((Get-RuntimeContractProperty $configuration 'name') -cne 'riverchat') { throw 'RUNTIME_STOP_COMPOSE_CONTRACT_INVALID' }
  $services = Get-RuntimeContractProperty $configuration 'services'
  $volumeDefinitions = Get-RuntimeContractProperty $configuration 'volumes'
  $expectedServices = @('web', 'admin-panel', 'api', 'mongodb', 'leaf-postgres')
  $configuredServices = if ($services -is [System.Collections.IDictionary]) { @($services.Keys | ForEach-Object { [string]$_ }) } else { @($services.PSObject.Properties | ForEach-Object { $_.Name }) }
  if ($configuredServices.Count -ne $expectedServices.Count -or @($configuredServices | Where-Object { $_ -cnotin $expectedServices }).Count -or
      @($expectedServices | Where-Object { $_ -cnotin $configuredServices }).Count) { throw 'RUNTIME_STOP_COMPOSE_CONTRACT_INVALID' }
  $actualServices = @($Records | ForEach-Object { [string]$_.Service })
  if ($actualServices.Count -ne $expectedServices.Count -or @($actualServices | Where-Object { $_ -cnotin $expectedServices }).Count -or
      @($expectedServices | Where-Object { $_ -cnotin $actualServices }).Count) { throw 'RUNTIME_STOP_SERVICE_SET_INVALID' }
  foreach ($serviceName in $expectedServices) {
    $record = @($Records | Where-Object { $_.Service -ceq $serviceName })[0]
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

function Assert-CooperativeStopVolumeIsolation {
  param([object[]]$OwnedRecords)
  $ownedById = @{}
  foreach ($record in $OwnedRecords) { $ownedById[$record.Id] = $record }
  $preservedVolumes = @($OwnedRecords | Where-Object { $_.Service -cin @('mongodb', 'leaf-postgres') } | ForEach-Object { $_.Mounts } | Where-Object { $_.Type -ceq 'volume' } | ForEach-Object { [string]$_.Name })
  if ($preservedVolumes.Count -ne 3 -or @($preservedVolumes | Select-Object -Unique).Count -ne 3 -or @($preservedVolumes | Where-Object { -not $_ }).Count) {
    throw 'RUNTIME_STOP_MOUNT_MISMATCH'
  }
  $allIds = @((Invoke-CooperativeDockerCommand @('container', 'ls', '--all', '--no-trunc', '--format', '{{.ID}}')) -split '\r?\n' | Where-Object { $_ })
  if (-not $allIds.Count -or @($allIds | Where-Object { $_ -cnotmatch '^[0-9a-f]{64}$' }).Count -or @($allIds | Select-Object -Unique).Count -ne $allIds.Count) {
    throw 'RUNTIME_STOP_INVENTORY_INVALID'
  }
  foreach ($id in $ownedById.Keys) { if ($id -cnotin $allIds) { throw 'RUNTIME_STOP_INVENTORY_CHANGED' } }
  $records = @(Get-CooperativeStopRecords $allIds)
  foreach ($record in $records) {
    foreach ($mount in @($record.Mounts)) {
      if ($mount.Type -cne 'volume' -or $mount.Name -cnotin $preservedVolumes) { continue }
      if (-not $ownedById.ContainsKey($record.Id)) { throw 'RUNTIME_STOP_PRESERVED_VOLUME_SHARED' }
    }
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
  $receiptHash = (Get-FileHash -LiteralPath $receiptPath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($receiptHash -cne $proof.receiptSha256 -or $proof.imageId -cne $Api.Image -or $proof.shutdownGitBlobSha256 -cnotin $trustedGitBlobSha256 -or $proof.sourceRevision -cnotmatch '^[0-9a-f]{40}$') { throw 'RUNTIME_STOP_IMAGE_PROOF_INVALID' }
  $expectedGitBlobSha256 = $proof.shutdownGitBlobSha256
  $receipt = [IO.File]::ReadAllText($receiptPath) | ConvertFrom-Json
  if ($receipt.result -cne 'passed' -or $receipt.imageId -cne $Api.Image -or $receipt.sourceRevision -cne $proof.sourceRevision -or $receipt.shutdownGitBlobSha256 -cne $expectedGitBlobSha256 -or $receipt.entrypoint -cne 'api/server/index.js' -or $receipt.mode -cne 'cooperative' -or $receipt.signalChainVerified -cne $true -or $receipt.signalTarget -cne 'api/server/index.js' -or $receipt.stopResult -cne 'normal-exit-no-force') { throw 'RUNTIME_STOP_IMAGE_PROOF_INVALID' }
  $format = '{"Id":{{json .Id}},"Revision":{{json (index .Config.Labels "org.opencontainers.image.revision")}},"Feature":{{json (index .Config.Labels "org.leaf.runtime.cooperative-shutdown")}},"SourceGitBlobSHA256":{{json (index .Config.Labels "org.leaf.runtime.shutdown-git-blob-sha256")}}}'
  $image = Invoke-CooperativeDockerCommand @('image', 'inspect', '--format', $format, $Api.Image) | ConvertFrom-Json
  if ($image.Id -cne $Api.Image -or $image.Revision -cne $proof.sourceRevision -or $image.Feature -cne 'v1' -or $image.SourceGitBlobSHA256 -cne $expectedGitBlobSha256) { throw 'RUNTIME_STOP_COOPERATIVE_IMAGE_PROOF_REQUIRED' }
}

function Stop-CooperativeNativeRuntime {
  param([string[]]$Services = @('web', 'admin-panel', 'api', 'mongodb', 'leaf-postgres'))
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
    [void](Set-RuntimeComposeFilesFromRecords $all)
    Assert-CooperativeStopRuntimeContract $all
    Assert-CooperativeStopVolumeIsolation $all
    $targets = @($all | Where-Object { $_.Service -cin $Services })
    if ($targets.Count -ne $Services.Count) { throw 'RUNTIME_STOP_SERVICE_SET_INVALID' }
    foreach ($service in @($order | Where-Object { $_ -cin $Services })) {
      if (@($targets | Where-Object { $_.Service -ceq $service }).Count -ne 1) { throw 'RUNTIME_STOP_SERVICE_SET_INVALID' }
    }
    foreach ($target in $targets) { Assert-CooperativeStopOwnership $target }
    $api = $targets | Where-Object { $_.Service -ceq 'api' }
    if ($api -and $api.Running) {
      $cmd = @($api.Command) -join ' '
      $entry = @($api.Entrypoint) -join ' '
      if ($api.Mode -cne 'cooperative' -or $cmd -notin @('npm run backend', 'node api/server/index.js') -or ($cmd + ' ' + $entry) -match 'experimental|cluster') { throw 'RUNTIME_STOP_COOPERATIVE_IMAGE_REQUIRED' }
      Assert-CooperativeStopImageProof $api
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
  if (-not ($Stop -or $InstallStartupTask)) {
    if ($FromStartupTask) { Wait-RuntimeDocker -TimeoutSeconds 300 } else { Wait-RuntimeDocker }
  }
  if ($InstallStartupTask) {
    Install-RuntimeStartupTask
    Write-Output 'RUNTIME_STARTUP_TASK_INSTALLED'
    return
  }
  if ($Stop) {
    Enter-RuntimeUpdateLock
    try {
      if ($script:stopServicesSpecified -or $StopServices) { Stop-CooperativeNativeRuntime -Services $StopServices } else { Stop-CooperativeNativeRuntime }
    } finally {
      Exit-RuntimeUpdateLock
    }
    return
  }
  if ($CheckOnly) {
    $release = Test-RuntimePrerequisites
    Set-RuntimePhase 'storage-verification'
    Invoke-RuntimeStorage -CheckOnly
    Set-RuntimePhase 'check-complete'
    Write-Output 'RUNTIME_CHECK_PASSED_NOT_STARTED'
    return
  }
  Enter-RuntimeUpdateLock
  try {
    Assert-NoPendingCooperativeStop
    $apiPinRollbackPlan = $null
    $apiPinMutationAttempted = $false
    $apiPriorHash = $null
    try {
      if ($apiImageSpecified) {
        $apiSourceHash = $SourceSha256
        $apiPriorHash = Get-RuntimeFileHash $releaseFile
        . (Join-Path $PSScriptRoot 'update-runtime-image.ps1')
        $priorBytes = [IO.File]::ReadAllBytes($releaseFile)
        $updatedBytes = $null
        try {
          if ((Get-RuntimeBytesHash $priorBytes) -cne $apiSourceHash) { throw 'UPDATE_SOURCE_CAS_MISMATCH' }
          $updatedBytes = Convert-UpdateBytes $priorBytes $ApiImage -Key RIVERCHAT_IMAGE
          $targetHash = Get-RuntimeBytesHash $updatedBytes
          $apiPinRollbackPlan = New-RuntimeApiPinRollbackPlan $apiPriorHash $targetHash $priorBytes
        } finally {
          [Array]::Clear($priorBytes, 0, $priorBytes.Length)
          if ($null -ne $updatedBytes) { [Array]::Clear($updatedBytes, 0, $updatedBytes.Length) }
        }
        $apiPinMutationAttempted = $true
        [void](Invoke-ImageUpdate $privateRoot $ApiImage $apiSourceHash -Key RIVERCHAT_IMAGE -OperationLock $script:runtimeUpdateLock)
        if ((Get-RuntimeFileHash $releaseFile) -cne $apiPinRollbackPlan.TargetHash) { throw 'RUNTIME_API_IMAGE_PIN_HASH_MISMATCH' }
        Write-Output 'RUNTIME_API_IMAGE_PIN_UPDATED; activation_pending=true'
      }
    $release = Test-RuntimePrerequisites
    Set-RuntimePhase 'rollback-preflight'
    $rollbackPlan = New-RuntimeRollbackPlan $release
    if ($apiImageSpecified) {
      Set-RuntimePlanProperty $rollbackPlan 'ApiOnlyActivation' $true
      Set-RuntimePlanProperty $rollbackPlan 'ApiOnlyExpectedImage' $ApiImage
    }
    $startupBaseline = @(Assert-RuntimeStartupBaseline $rollbackPlan $release.volumes)
    if ($apiImageSpecified) { Assert-RuntimeApiOnlyBaseline $startupBaseline }
    if (-not $release.logRoot -or -not (Test-Path -LiteralPath $release.logRoot -PathType Container)) { throw 'RUNTIME_LOG_DIRECTORY_MISSING' }
    Record-RuntimeHostCapacity
    Set-RuntimePhase 'storage-initialization'
    Invoke-RuntimeStorage
    $log = Join-Path $release.logRoot 'native-runtime-startup.log'
    $script:composeMutationAttempted = $false
    try {
      Set-RuntimePhase 'compose-readiness'
      $previousApiContainer = (Invoke-Compose @('ps', '--quiet', 'api')).Trim()
      $composeBaseline = @(Assert-RuntimeStartupBaseline $rollbackPlan $release.volumes)
      Set-RuntimeInvocationContainerBaseline $rollbackPlan $composeBaseline
      $rollbackPlan.InvocationContainerIds = @()
      $rollbackPlan.InvocationCreatedContainerIds = @()
      $rollbackPlan.InvocationSnapshotVerified = $false
      $script:composeMutationAttempted = $true
      $arguments = if ($apiImageSpecified) {
        @('up', '--detach', '--no-build', '--pull', 'never', '--force-recreate', '--no-deps', '--wait', '--wait-timeout', '180', 'api')
      } else {
        @('up', '--detach', '--no-build', '--pull', 'never', '--wait', '--wait-timeout', '180')
      }
      [void](Invoke-RuntimeComposeMutation $rollbackPlan $release.volumes $arguments 240)
      $currentApiContainer = (Invoke-Compose @('ps', '--quiet', 'api')).Trim()
      Invoke-RuntimePostStartChecks $release $previousApiContainer $currentApiContainer $rollbackPlan
      Add-Content -LiteralPath $log -Value "$([datetime]::UtcNow.ToString('o')) RUNTIME_READY"
      Set-RuntimePhase 'ready'
      Write-Output 'RUNTIME_READY'
    } catch {
      $failurePhase = $script:runtimePhase
      $failureDiagnostic = $script:lastRuntimeCommandDiagnostic
      $failureCode = Get-SafeRuntimeFailureCode $_.Exception.Message
      $rollbackStatus = 'not-needed'
      $rollbackPhase = 'none'
      $rollbackCode = 'none'
      $rollbackFailed = $false
      if ($script:composeMutationAttempted) {
        if (-not $script:composeRollbackProofVerified) {
          $rollbackStatus = 'not-proven'
          $rollbackPhase = 'rollback-ownership-check'
          $rollbackCode = 'RUNTIME_COMPOSE_FAILURE_INVENTORY_UNVERIFIED'
          $rollbackFailed = $true
        } else {
          try {
            Invoke-RuntimeRollback $rollbackPlan $release
            $rollbackStatus = 'succeeded'
          } catch {
            $rollbackStatus = 'failed'
            $rollbackPhase = $script:runtimePhase
            $rollbackCode = Get-SafeRuntimeFailureCode $_.Exception.Message
            $rollbackFailed = $true
          }
        }
      }
      $failureLogWriteFailed = $false
      $diagnosticCode = if ($failureDiagnostic -match '^[A-Z][A-Z0-9_]{0,95}$') { $failureDiagnostic } else { 'none' }
      $failureLog = "$([datetime]::UtcNow.ToString('o')) RUNTIME_START_FAILED; phase=$failurePhase; cause=$failureCode; diagnostic=$diagnosticCode; rollback=$rollbackStatus; rollback_phase=$rollbackPhase; rollback_cause=$rollbackCode"
      try { Add-Content -LiteralPath $log -Value $failureLog }
      catch { $failureLogWriteFailed = $true }
      if ($rollbackFailed) {
        Set-RuntimePhase 'rollback-failed'
        throw 'RUNTIME_START_FAILED_ROLLBACK_FAILED'
      }
      if ($script:composeMutationAttempted) { Set-RuntimePhase $failurePhase }
      $script:lastRuntimeCommandDiagnostic = $failureDiagnostic
      if ($failureLogWriteFailed) { throw 'RUNTIME_START_FAILED_LOG_WRITE_FAILED' }
      throw 'RUNTIME_START_FAILED'
    }
    } catch {
      if ($apiPinMutationAttempted -and -not $script:composeMutationAttempted -and $null -ne $apiPinRollbackPlan) {
        $currentHash = Get-RuntimeFileHash $releaseFile
        if ($currentHash -ceq $apiPinRollbackPlan.TargetHash) {
          try {
            Restore-RuntimeApiPin $apiPinRollbackPlan
            Write-Output 'RUNTIME_API_IMAGE_PIN_RESTORED; services_unchanged=true'
          } catch {
            Set-RuntimePhase 'api-pin-rollback-failed'
            throw 'RUNTIME_API_IMAGE_PIN_ROLLBACK_FAILED'
          }
        } elseif ($currentHash -cne $apiPinRollbackPlan.PriorHash) {
          Set-RuntimePhase 'api-pin-rollback-failed'
          throw 'RUNTIME_API_IMAGE_PIN_STATE_UNVERIFIED'
        }
      }
      throw
    }
  } finally {
    Exit-RuntimeUpdateLock
  }
}

function Invoke-RuntimeStorage {
  param([switch]$CheckOnly)
  $helper = Join-Path $repoRoot 'scripts/initialize-runtime-storage.ps1'
  if (-not (Test-Path -LiteralPath $helper -PathType Leaf)) { throw 'RUNTIME_STORAGE_HELPER_MISSING' }
  $mode = if ($CheckOnly) { '-CheckOnly' } else { '-ExecuteInitialize' }
  # This Windows host measured 167.5 seconds for the unchanged initialization.
  # Keep the subprocess deadline and tree cleanup; this is not a voice timeout.
  $output = Invoke-BoundedCommand 'pwsh.exe' @('-NoProfile', '-NonInteractive', '-File', $helper, $mode) 240
  try { $result = $output | ConvertFrom-Json } catch { throw 'RUNTIME_STORAGE_RESULT_INVALID' }
  if ($result.success -ne $true -or $result.storage_permissions_verified -ne $true) { throw 'RUNTIME_STORAGE_NOT_VERIFIED' }
  $expectedWriteAccess = -not $CheckOnly
  if ($result.storage_write_access_verified -isnot [bool] -or $result.storage_write_access_verified -ne $expectedWriteAccess) {
    throw 'RUNTIME_STORAGE_WRITE_ACCESS_NOT_VERIFIED'
  }
}

try { Start-NativeRuntime } catch {
  $diagnostic = if ($script:lastRuntimeCommandDiagnostic) { '; diagnostic=' + $script:lastRuntimeCommandDiagnostic } else { '' }
  [Console]::Error.WriteLine('RUNTIME_FAILED; phase=' + $script:runtimePhase + $diagnostic)
  throw
}
