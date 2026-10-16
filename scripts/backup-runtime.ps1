#requires -Version 7.2
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('leaf_app_g1b2_v2_20260929')][string]$CurrentDatabase,
  [switch]$ExecuteBackup
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$privateRoot = Join-Path $repoRoot 'infrastructure/runtime/private'
$backupRoot = Join-Path $privateRoot 'backups'
$mongoContainer = 'riverchat-mongodb-1'
$pgContainer = 'riverchat-leaf-postgres-1'
$mongoDatabases = @('leaf_app_g1b2_20260929', 'leaf_app_g1b2_v2_20260929')
$pgDatabases = @('leaf_app_g1b2_20260929', 'leaf_app_g1b2_v2_20260929',
  'leaf_foundation_test', 'leaf_foundation_test_continuation_20260929', 'postgres')
$mongoAuth = @'
const a=db.getSiblingDB('admin');
const u=process.env.MONGO_INITDB_ROOT_USERNAME,p=process.env.MONGO_INITDB_ROOT_PASSWORD;
if(u||p){if(!u||!p)throw Error('AUTH_CONFIG_INCOMPLETE');if(!a.auth(u,p))throw Error('AUTH_FAILED')}
'@
$pgShell = 'test -n "$POSTGRES_USER" && test -n "$POSTGRES_DB" || exit 12; export PGPASSWORD="$POSTGRES_PASSWORD"; export PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=600000"; '

function Invoke-OwnedDocker {
  param([Parameter(Mandatory)][string[]]$Arguments, [string]$Destination,
    [int]$TimeoutSeconds = 30)
  $info = [Diagnostics.ProcessStartInfo]::new('docker')
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  foreach ($argument in $Arguments) { $info.ArgumentList.Add($argument) }
  $process = [Diagnostics.Process]::new()
  $process.StartInfo = $info
  $stream = $null
  try {
    if (-not $process.Start()) { throw 'DOCKER_START_FAILED' }
    $stderrTask = $process.StandardError.ReadToEndAsync()
    if ($Destination) {
      $stream = [IO.File]::Open($Destination, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
      $stdoutTask = $process.StandardOutput.BaseStream.CopyToAsync($stream)
    } else { $stdoutTask = $process.StandardOutput.ReadToEndAsync() }
    if (-not $process.WaitForExit($TimeoutSeconds * 1000)) {
      # Terminate only the local client; remote dump completion remains unverified.
      try {
        if (-not $process.HasExited) { $process.Kill($true) }
        if (-not $process.WaitForExit(5000)) { throw 'DOCKER_CLIENT_CLEANUP_FAILED_OUTCOME_UNVERIFIED' }
      } catch { throw 'DOCKER_CLIENT_CLEANUP_FAILED_OUTCOME_UNVERIFIED' }
      throw 'DOCKER_TIMEOUT_REMOTE_STATUS_UNVERIFIED'
    }
    $output = $stdoutTask.GetAwaiter().GetResult()
    $stderr = $stderrTask.GetAwaiter().GetResult()
    if ($process.ExitCode -ne 0) { throw 'DOCKER_OPERATION_FAILED' }
    if ($Destination) {
      $stream.Flush()
      if ($stream.Length -eq 0) { throw 'EMPTY_BACKUP_ARTIFACT' }
      return
    }
    if ([string]::IsNullOrWhiteSpace($output)) { throw 'DOCKER_OUTPUT_MISSING' }
    return $output
  } finally {
    if ($stream) { $stream.Dispose() }
    $process.Dispose()
  }
}

function Assert-OwnedContainer {
  param([string]$Name, [hashtable]$ExpectedMounts, [string]$ExpectedImage)
  $rows = @(Invoke-OwnedDocker -Arguments @('inspect', $Name) | ConvertFrom-Json)
  if ($rows.Count -ne 1) { throw 'CONTAINER_IDENTITY_MISSING' }
  $container = $rows[0]
  if ($container.Name -cne "/$Name" -or $container.State.Status -cne 'running' -or
    $container.Config.Image -cne $ExpectedImage) { throw 'CONTAINER_IDENTITY_DRIFT' }
  $service = if ($Name -ceq $mongoContainer) { 'mongodb' } elseif ($Name -ceq $pgContainer) { 'leaf-postgres' } else { throw 'CONTAINER_IDENTITY_DRIFT' }
  $labels = $container.Config.Labels
  $composePaths = @([string]$labels.'com.docker.compose.project.config_files' -split ',')
  $expectedPaths = @((Join-Path $repoRoot 'infrastructure/runtime/compose.yaml'),
    (Join-Path $repoRoot 'infrastructure/runtime/voice-compose.yaml'))
  $composeOwned = $composePaths.Count -in @(1, 2)
  if ($composeOwned) {
    for ($index = 0; $index -lt $composePaths.Count; $index++) {
      if (-not [IO.Path]::IsPathFullyQualified($composePaths[$index]) -or
        [IO.Path]::GetFullPath($composePaths[$index]) -ine [IO.Path]::GetFullPath($expectedPaths[$index])) {
        $composeOwned = $false
        break
      }
    }
  }
  if ($labels.'com.docker.compose.project' -cne 'riverchat' -or
    $labels.'com.docker.compose.service' -cne $service -or
    -not $composeOwned -or
    $container.Id -cnotmatch '^[a-f0-9]{64}$' -or
    $container.Image -cnotmatch '^sha256:[a-f0-9]{64}$' -or
    @($container.Mounts).Count -ne $ExpectedMounts.Count) { throw 'CONTAINER_OWNERSHIP_DRIFT' }
  foreach ($destination in $ExpectedMounts.Keys) {
    $mounts = @($container.Mounts | Where-Object { $_.Destination -ceq $destination })
    if ($mounts.Count -ne 1 -or $mounts[0].Type -cne 'volume' -or
      $mounts[0].Name -cne $ExpectedMounts[$destination]) { throw 'VOLUME_IDENTITY_DRIFT' }
  }
  return $container.Id
}

function Assert-ExactDatabaseSet {
  param([string[]]$Actual, [string[]]$Expected)
  if (-not $Actual -or @($Actual | Select-Object -Unique).Count -ne $Actual.Count -or
    @(Compare-Object -ReferenceObject $Expected -DifferenceObject $Actual).Count -ne 0) {
    throw 'DATABASE_INVENTORY_DRIFT'
  }
}

function Assert-NoReparseParents {
  param([Parameter(Mandatory)][string]$Directory)
  $resolved = [IO.Path]::GetFullPath($Directory)
  while ($resolved) {
    if (Test-Path -LiteralPath $resolved) {
      if ((Get-Item -LiteralPath $resolved).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'BACKUP_PATH_REPARSE_POINT'
      }
    }
    $parent = [IO.Directory]::GetParent($resolved)
    if (-not $parent) { break }
    $resolved = $parent.FullName
  }
}

function Set-PrivateBackupDirectory {
  param([Parameter(Mandatory)][string]$Directory)
  if (-not $IsWindows) { throw 'WINDOWS_ACL_REQUIRED' }
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $sections = [Security.AccessControl.AccessControlSections]::Owner -bor
    [Security.AccessControl.AccessControlSections]::Access
  $directoryInfo = [IO.DirectoryInfo]::new($Directory)
  $existing = [IO.FileSystemAclExtensions]::GetAccessControl($directoryInfo, $sections)
  if ($existing.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $identity.Value) {
    throw 'BACKUP_DIRECTORY_OWNER_MISMATCH'
  }
  # Set-Acl first attempts a full descriptor. Persist only the modified DACL,
  # leaving privileged audit sections and the existing owner/group untouched.
  $acl = [Security.AccessControl.DirectorySecurity]::new()
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($sid in @($identity.Value, 'S-1-5-18', 'S-1-5-32-544') | Select-Object -Unique) {
    $rule = [Security.AccessControl.FileSystemAccessRule]::new(
      [Security.Principal.SecurityIdentifier]::new($sid), 'FullControl',
      'ContainerInherit, ObjectInherit', 'None', 'Allow')
    $acl.AddAccessRule($rule)
  }
  [IO.FileSystemAclExtensions]::SetAccessControl($directoryInfo, $acl)
  $actual = [IO.FileSystemAclExtensions]::GetAccessControl($directoryInfo, $sections)
  $allowed = @($identity.Value, 'S-1-5-18', 'S-1-5-32-544') | Select-Object -Unique
  $rules = @($actual.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
  if (-not $actual.AreAccessRulesProtected -or
    $actual.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $identity.Value -or
    $rules.Count -ne $allowed.Count) { throw 'BACKUP_ACL_VERIFICATION_FAILED' }
  foreach ($rule in $rules) {
    if ($rule.IdentityReference.Value -notin $allowed -or $rule.IsInherited -or
      $rule.AccessControlType -ne 'Allow' -or $rule.FileSystemRights -ne 'FullControl' -or
      $rule.InheritanceFlags -ne 'ContainerInherit, ObjectInherit' -or
      $rule.PropagationFlags -ne 'None') { throw 'BACKUP_ACL_VERIFICATION_FAILED' }
  }
}

function Invoke-BackupPreparation {
  if (-not $IsWindows) { throw 'WINDOWS_HOST_REQUIRED' }
  Assert-NoReparseParents $privateRoot
  if (-not (Test-Path -LiteralPath $privateRoot -PathType Container)) { throw 'PRIVATE_ROOT_MISSING' }
  $mongoId = Assert-OwnedContainer $mongoContainer @{
    '/data/db' = 'leaf-login-g1a-mongodata-20260929'
    '/data/configdb' = 'leaf-login-g1a-mongoconfig-20260929'
  } 'mongo:8.0.20'
  $pgId = Assert-OwnedContainer $pgContainer @{
    '/var/lib/postgresql/data' = 'leaf-login-g1a-pgdata-20260929'
  } 'postgres:17-alpine'
  $mongoQuery = $mongoAuth + @'

const r=a.runCommand({listDatabases:1,nameOnly:true});if(r.ok!==1)throw Error('LIST_FAILED');
print(JSON.stringify(r.databases.map(x=>x.name).filter(x=>!['admin','config','local'].includes(x)).sort()));
'@
  $mongoActual = @(Invoke-OwnedDocker @('exec', $mongoId, 'mongosh', '--quiet', '--eval', $mongoQuery) | ConvertFrom-Json)
  Assert-ExactDatabaseSet $mongoActual $mongoDatabases
  $pgQuery = $pgShell + 'exec psql -X -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -v ON_ERROR_STOP=1 -c "SELECT datname FROM pg_database WHERE NOT datistemplate ORDER BY datname"'
  $pgActual = @((Invoke-OwnedDocker @('exec', $pgId, 'sh', '-c', $pgQuery)).Trim() -split '\r?\n')
  Assert-ExactDatabaseSet $pgActual $pgDatabases
  $mongoVersion = (Invoke-OwnedDocker @('exec', $mongoId, 'mongodump', '--version')).Trim()
  $pgVersion = (Invoke-OwnedDocker @('exec', $pgId, 'pg_dump', '--version')).Trim()
  if ($mongoVersion -notmatch '^mongodump version: 100\.16\.0\b' -or
    $pgVersion -notmatch '^pg_dump \(PostgreSQL\) 17\.11$') { throw 'DUMP_TOOL_VERSION_DRIFT' }
  if (-not $ExecuteBackup) {
    return @{ success = $true; mode = 'read-only-plan'; backup_executed = $false
      mongo_databases = $mongoDatabases; postgres_databases = $pgDatabases
      restore_verified = $false; cutover_allowed = $false; whatsapp_backed_up = $false }
  }
  Assert-NoReparseParents $backupRoot
  if (-not (Test-Path -LiteralPath $backupRoot)) { New-Item -ItemType Directory -Path $backupRoot | Out-Null }
  Set-PrivateBackupDirectory $backupRoot
  $runName = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ') + '-' + [Guid]::NewGuid().ToString('N')
  $runRoot = [IO.Path]::GetFullPath((Join-Path $backupRoot $runName))
  if (-not $runRoot.StartsWith($backupRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase) -or
    (Test-Path -LiteralPath $runRoot)) { throw 'BACKUP_TARGET_INVALID' }
  New-Item -ItemType Directory -Path $runRoot | Out-Null
  Set-PrivateBackupDirectory $runRoot
  $artifacts = @()
  for ($index = 0; $index -lt $mongoDatabases.Count; $index++) {
    $database = $mongoDatabases[$index]
    $name = "mongo-$($index + 1).archive.gz"
    # Retained Mongo is unauthenticated. Fail on auth configuration rather than expose passwords in argv.
    $mongoDump = 'test -z "$MONGO_INITDB_ROOT_USERNAME" && test -z "$MONGO_INITDB_ROOT_PASSWORD" || exit 13; exec mongodump --host 127.0.0.1 --port 27017 --db ' + $database + ' --archive --gzip'
    Invoke-OwnedDocker @('exec', $mongoId, 'sh', '-c', $mongoDump) (Join-Path $runRoot $name) 900
    $artifacts += @{ file = $name; database = $database; engine = 'mongo' }
  }
  $globalsName = 'postgres-globals.sql'
  Invoke-OwnedDocker @('exec', $pgId, 'sh', '-c', ($pgShell + 'exec pg_dumpall -U "$POSTGRES_USER" --globals-only')) (Join-Path $runRoot $globalsName) 900
  $artifacts += @{ file = $globalsName; engine = 'postgres-globals' }
  for ($index = 0; $index -lt $pgDatabases.Count; $index++) {
    $database = $pgDatabases[$index]
    $name = "postgres-$($index + 1).dump"
    $pgDump = $pgShell + 'exec pg_dump -U "$POSTGRES_USER" --dbname=' + $database + ' --format=custom --lock-wait-timeout=10s'
    Invoke-OwnedDocker @('exec', $pgId, 'sh', '-c', $pgDump) (Join-Path $runRoot $name) 900
    $artifacts += @{ file = $name; database = $database; engine = 'postgres' }
  }
  foreach ($artifact in $artifacts) {
    $file = Join-Path $runRoot $artifact.file
    $artifact.bytes = (Get-Item -LiteralPath $file).Length
    $artifact.sha256 = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
  }
  if ((Assert-OwnedContainer $mongoContainer @{
    '/data/db' = 'leaf-login-g1a-mongodata-20260929'
    '/data/configdb' = 'leaf-login-g1a-mongoconfig-20260929'
  } 'mongo:8.0.20') -cne $mongoId -or (Assert-OwnedContainer $pgContainer @{
    '/var/lib/postgresql/data' = 'leaf-login-g1a-pgdata-20260929'
  } 'postgres:17-alpine') -cne $pgId) { throw 'SOURCE_CONTAINER_CHANGED_DURING_BACKUP' }
  Assert-ExactDatabaseSet @(Invoke-OwnedDocker @('exec', $mongoId, 'mongosh', '--quiet', '--eval', $mongoQuery) | ConvertFrom-Json) $mongoDatabases
  Assert-ExactDatabaseSet @((Invoke-OwnedDocker @('exec', $pgId, 'sh', '-c', $pgQuery)).Trim() -split '\r?\n') $pgDatabases
  $sourceImages = @()
  foreach ($id in @($mongoId, $pgId)) {
    $source = @(Invoke-OwnedDocker @('inspect', $id) | ConvertFrom-Json)
    if ($source.Count -ne 1 -or $source[0].Id -cne $id -or $source[0].Image -cnotmatch '^sha256:[a-f0-9]{64}$') { throw 'SOURCE_IMAGE_IDENTITY_INVALID' }
    $sourceImages += $source[0].Image
  }
  $manifest = @{ format_version = 2; created_utc = [DateTime]::UtcNow.ToString('o')
    current_database = $CurrentDatabase; source_container_ids = @($mongoId, $pgId)
    source_image_ids = $sourceImages
    mongo_tool = '100.16.0'; postgres_tool = '17.11'; artifacts = $artifacts
    restore_verified = $false; cutover_allowed = $false; whatsapp_backed_up = $false
    consistency = 'Live per-database logical dumps; not a cross-system point-in-time snapshot' }
  $manifestPath = Join-Path $runRoot 'manifest.json'
  [IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 6), [Text.UTF8Encoding]::new($false))
  return @{ success = $true; mode = 'logical-dumps-created'; backup_run = $runName
    artifact_count = $artifacts.Count; restore_verified = $false; cutover_allowed = $false
    whatsapp_backed_up = $false }
}

try {
  Invoke-BackupPreparation | ConvertTo-Json -Depth 5
} catch {
  # Never print native stderr, configuration, source paths or exception text.
  $failureCode = if ($_.Exception.Message -cmatch '^[A-Z][A-Z0-9_]+$') { $_.Exception.Message } else { 'BACKUP_PREPARATION_FAILED' }
  @{ success = $false; error_code = $failureCode; failure_line = $_.InvocationInfo.ScriptLineNumber;
    exception_type = $_.Exception.GetType().Name; restore_verified = $false;
    cutover_allowed = $false; whatsapp_backed_up = $false } | ConvertTo-Json -Compress
  exit 1
}
