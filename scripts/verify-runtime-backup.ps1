#requires -Version 7.2
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidatePattern('^\d{8}T\d{6}Z-[a-f0-9]{32}$')][string]$BackupRun,
  [ValidatePattern('^[a-f0-9]{32}$')][string]$VerificationToken,
  [Parameter(Mandatory)][string]$DockerPath,
  [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$DockerSha256,
  [switch]$ExecuteRestore
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$runRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot "../infrastructure/runtime/private/backups/$BackupRun"))
$verification = if ($PSBoundParameters.ContainsKey('VerificationToken')) { $VerificationToken } else { [guid]::NewGuid().ToString('N') }
$owned = [Collections.Generic.List[object]]::new()
$phase = 'preflight'
$restored = $false
$cleaned = $true
$script:remoteStatusUnverified = $false
$script:dockerExecutable = $null
$script:dockerExecutableSha256 = $null
$evidence = @{ format_version = 1; verification = $verification; created_utc = [datetime]::UtcNow.ToString('o'); artifacts_verified = 0; mongo = @(); postgres = @(); globals_verified = $false; restore_verified = $false; cleanup_verified = $false; cutover_allowed = $false; whatsapp_backed_up = $false; consistency = 'Live per-database dumps; not a cross-system atomic snapshot' }
$evidence.historical_source_images_verified = $false

function Invoke-Docker {
  param([string[]]$Arguments, [int]$TimeoutSeconds = 30)
  if ($script:dockerExecutable -isnot [string] -or $script:dockerExecutableSha256 -isnot [string]) { throw 'DOCKER_PIN_REQUIRED' }
  Set-DockerExecutablePin $script:dockerExecutable $script:dockerExecutableSha256
  $info = [Diagnostics.ProcessStartInfo]::new($script:dockerExecutable)
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  foreach ($argument in $Arguments) { [void]$info.ArgumentList.Add($argument) }
  $process = [Diagnostics.Process]::new()
  $process.StartInfo = $info
  try {
    if (-not $process.Start()) { throw 'DOCKER_START_FAILED' }
    $stdout = $process.StandardOutput.ReadToEndAsync()
    $stderr = $process.StandardError.ReadToEndAsync()
    if (-not $process.WaitForExit($TimeoutSeconds * 1000)) {
      $script:remoteStatusUnverified = $true
      try {
        if (-not $process.HasExited) { $process.Kill($true) }
        if (-not $process.WaitForExit(5000)) { throw 'DOCKER_CLIENT_CLEANUP_FAILED_OUTCOME_UNVERIFIED' }
      } catch { throw 'DOCKER_CLIENT_CLEANUP_FAILED_OUTCOME_UNVERIFIED' }
      throw 'DOCKER_TIMEOUT'
    }
    $output = $stdout.GetAwaiter().GetResult()
    $diagnostic = $stderr.GetAwaiter().GetResult()
    if ($process.ExitCode -ne 0) { throw 'DOCKER_FAILED' }
    return @{ Output = $output; Diagnostic = $diagnostic }
  } finally { $process.Dispose() }
}

function Set-DockerExecutablePin {
  param([string]$Path, [string]$Sha256)
  if (-not [IO.Path]::IsPathFullyQualified($Path) -or $Path -cne [IO.Path]::GetFullPath($Path)) { throw 'DOCKER_PATH_INVALID' }
  if ($Sha256 -cnotmatch '^[a-f0-9]{64}$') { throw 'DOCKER_PIN_INVALID' }
  $cursor = Get-Item -LiteralPath $Path -Force
  while ($null -ne $cursor) {
    if ($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'DOCKER_PATH_REPARSE' }
    $cursor = if ($cursor -is [IO.DirectoryInfo]) { $cursor.Parent } else { $cursor.Directory }
  }
  if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() -cne $Sha256) { throw 'DOCKER_PIN_MISMATCH' }
  $script:dockerExecutable = $Path
  $script:dockerExecutableSha256 = $Sha256
}

$hasDockerPath = $PSBoundParameters.ContainsKey('DockerPath')
$hasDockerSha256 = $PSBoundParameters.ContainsKey('DockerSha256')
if (-not $hasDockerPath -or -not $hasDockerSha256) { throw 'DOCKER_PIN_REQUIRED' }
Set-DockerExecutablePin $DockerPath $DockerSha256

function Get-RestoreImages {
  param($Manifest)
  foreach ($id in @($Manifest.source_container_ids)) {
    if ($id -isnot [string] -or $id -cnotmatch '^[a-f0-9]{64}$') { throw 'SOURCE_IDENTITY' }
  }
  if ($Manifest.format_version -eq 2) {
    $refs = @($Manifest.source_image_ids)
    if ($refs.Count -ne 2) { throw 'SOURCE_IMAGE_CONTRACT' }
    foreach ($ref in $refs) { if ($ref -isnot [string] -or $ref -cnotmatch '^sha256:[a-f0-9]{64}$') { throw 'SOURCE_IMAGE_CONTRACT' } }
  } elseif ($Manifest.format_version -eq 1) {
    # Historical v1 evidence did not pin image IDs. Verify restore tooling only;
    # never claim these local images were the historical source images.
    $refs = @('mongo:8.0.20', 'postgres:17-alpine')
  } else { throw 'MANIFEST_CONTRACT' }
  $ids = @()
  foreach ($ref in $refs) {
    $rows = @((Invoke-Docker @('image', 'inspect', $ref)).Output | ConvertFrom-Json)
    if ($rows.Count -ne 1 -or $rows[0].Id -cnotmatch '^sha256:[a-f0-9]{64}$' -or
      ($Manifest.format_version -eq 2 -and $rows[0].Id -cne $ref)) { throw 'RESTORE_IMAGE_IDENTITY' }
    $ids += $rows[0].Id
  }
  return $ids
}

function Assert-PrivatePath {
  param([string]$Path)
  $cursor = Get-Item -LiteralPath $Path -Force
  while ($null -ne $cursor) {
    if ($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'REPARSE_PATH' }
    $cursor = if ($cursor -is [IO.DirectoryInfo]) { $cursor.Parent } else { $cursor.Directory }
  }
  $sections = [Security.AccessControl.AccessControlSections]::Access -bor [Security.AccessControl.AccessControlSections]::Owner
  $acl = [IO.FileSystemAclExtensions]::GetAccessControl((Get-Item -LiteralPath $Path -Force), $sections)
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $allowed = @($sid, 'S-1-5-18', 'S-1-5-32-544')
  foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $allowed) { throw 'NONPRIVATE_ACL' }
  }
}

function Assert-Isolation {
  param($Container, $Owner, [string]$Root, [string]$Token)
  if ($Container.Id -cne $Owner.Id -or $Container.Id -notmatch '^[a-f0-9]{64}$' -or $Container.Name -cne "/$($Owner.Name)" -or $Container.Image -cne $Owner.Image) { throw 'IDENTITY_DRIFT' }
  if ($Container.Config.Labels.'riverchat.backup-verification' -cne $Token) { throw 'LABEL_DRIFT' }
  $hostConfig = $Container.HostConfig
  if ($hostConfig.NetworkMode -cne 'none' -or $hostConfig.RestartPolicy.Name -cne 'no' -or @($hostConfig.PortBindings.PSObject.Properties).Count -ne 0 -or $hostConfig.Privileged -or $hostConfig.Memory -ne 1073741824 -or $hostConfig.NanoCpus -ne 1000000000 -or $hostConfig.PidsLimit -ne 128) { throw 'ISOLATION_DRIFT' }
  $binds = @($hostConfig.Mounts)
  if ($binds.Count -ne 1 -or $binds[0].Type -cne 'bind' -or $binds[0].Target -cne '/backup' -or -not $binds[0].ReadOnly -or $binds[0].Source -cne $Root) { throw 'BACKUP_BIND_DRIFT' }
  $paths = @(if ($Owner.Engine -eq 'mongo') { '/data/db'; '/data/configdb' } else { '/var/lib/postgresql/data' })
  $tmp = @($hostConfig.Tmpfs.PSObject.Properties)
  if ($tmp.Count -ne $paths.Count) { throw 'TMPFS_DRIFT' }
  foreach ($entry in $tmp) { if ($entry.Name -notin $paths -or $entry.Value -cne 'rw,nosuid,size=1073741824') { throw 'TMPFS_DRIFT' } }
  foreach ($mount in $Container.Mounts) {
    if ($mount.Type -eq 'volume' -or $mount.Destination -notin (@('/backup') + $paths)) { throw 'UNOWNED_MOUNT' }
    if ($mount.Destination -eq '/backup' -and ($mount.Type -ne 'bind' -or $mount.RW)) { throw 'WRITABLE_BACKUP' }
    if ($mount.Destination -in $paths -and $mount.Type -cne 'tmpfs') { throw 'DATABASE_MOUNT_NOT_TMPFS' }
  }
}

function Get-Isolated {
  param($Owner)
  $container = @((Invoke-Docker @('inspect', $Owner.Id)).Output | ConvertFrom-Json)[0]
  Assert-Isolation $container $Owner $runRoot $verification
  return $container
}

function Invoke-Isolated {
  param($Owner, [string[]]$Command, [int]$TimeoutSeconds = 900)
  $container = Get-Isolated $Owner
  if ($container.State.Status -cne 'running') { throw 'CONTAINER_NOT_RUNNING' }
  return Invoke-Docker (@('exec', $Owner.Id) + $Command) $TimeoutSeconds
}

function New-Isolated {
  param([string]$Engine, [string]$Image)
  $owner = @{ Id = ''; Name = "riverchat-restore-$Engine-$verification"; Engine = $Engine; Image = $Image }
  $owned.Add($owner)
  $arguments = @('create', '--name', $owner.Name, '--label', "riverchat.backup-verification=$verification", '--network', 'none', '--restart', 'no', '--memory', '1g', '--cpus', '1', '--pids-limit', '128', '--mount', "type=bind,source=$runRoot,target=/backup,readonly")
  if ($Engine -eq 'mongo') {
    $arguments += @('--tmpfs', '/data/db:rw,nosuid,size=1073741824', '--tmpfs', '/data/configdb:rw,nosuid,size=1073741824')
  } else {
    $arguments += @('--tmpfs', '/var/lib/postgresql/data:rw,nosuid,size=1073741824', '--env', "POSTGRES_USER=verify_$verification", '--env', "POSTGRES_DB=verify_$verification", '--env', 'POSTGRES_HOST_AUTH_METHOD=trust')
  }
  $owner.Id = (Invoke-Docker ($arguments + @($Image))).Output.Trim()
  $null = Get-Isolated $owner
  $null = Invoke-Docker @('start', $owner.Id)
  for ($attempt = 0; $attempt -lt 60; $attempt++) {
    try {
      $null = if ($Engine -eq 'mongo') { Invoke-Isolated $owner @('mongosh', '--quiet', '--eval', 'if(db.adminCommand({ping:1}).ok!==1)quit(1)') 10 } else { Invoke-Isolated $owner @('pg_isready', '-h', '127.0.0.1', '-U', "verify_$verification", '-d', "verify_$verification") 10 }
      return $owner
    } catch {
      if ($_.Exception.Message -cne 'DOCKER_FAILED') { throw }
      Start-Sleep -Milliseconds 500
    }
  }
  throw 'DATABASE_NOT_READY'
}

function Remove-Isolated {
  param($Owner)
  if (-not $Owner.Id) {
    $all = (Invoke-Docker @('ps', '-a', '--no-trunc', '--format', '{{.ID}} {{.Names}}')).Output -split '\r?\n'
    $matches = @($all | Where-Object { $_ -match "^[a-f0-9]{64} $([regex]::Escape($Owner.Name))$" })
    if ($matches.Count -eq 0) { return }
    if ($matches.Count -ne 1) { throw 'CLEANUP_ID_AMBIGUOUS' }
    $Owner.Id = $matches[0].Split(' ')[0]
  }
  $allIds = (Invoke-Docker @('ps', '-a', '--no-trunc', '--format', '{{.ID}}')).Output -split '\r?\n'
  if ($Owner.Id -notin $allIds) { return }
  $null = Get-Isolated $Owner
  $null = Invoke-Docker @('rm', '--force', $Owner.Id)
  $remaining = (Invoke-Docker @('ps', '-a', '--no-trunc', '--format', '{{.ID}}')).Output -split '\r?\n'
  if ($Owner.Id -in $remaining) { throw 'CLEANUP_INCOMPLETE' }
}

try {
  Assert-PrivatePath $runRoot
  $manifestPath = Join-Path $runRoot 'manifest.json'
  Assert-PrivatePath $manifestPath
  if ((Get-Item -LiteralPath $manifestPath).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'MANIFEST_REPARSE' }
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  $manifestHash = (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash
  $databases = @('leaf_app_g1b2_20260929', 'leaf_app_g1b2_v2_20260929', 'leaf_foundation_test', 'leaf_foundation_test_continuation_20260929', 'postgres')
  if ($manifest.format_version -notin @(1,2) -or $manifest.current_database -cne $databases[1] -or $manifest.mongo_tool -cne '100.16.0' -or $manifest.postgres_tool -cne '17.11' -or @($manifest.artifacts).Count -ne 8 -or @($manifest.source_container_ids).Count -ne 2) { throw 'MANIFEST_CONTRACT' }
  $expected = @(@{ file = 'mongo-1.archive.gz'; engine = 'mongo'; database = $databases[0] }, @{ file = 'mongo-2.archive.gz'; engine = 'mongo'; database = $databases[1] }, @{ file = 'postgres-globals.sql'; engine = 'postgres-globals' })
  for ($i = 0; $i -lt 5; $i++) { $expected += @{ file = "postgres-$($i + 1).dump"; engine = 'postgres'; database = $databases[$i] } }
  foreach ($contract in $expected) {
    $artifact = @($manifest.artifacts | Where-Object { $_.file -ceq $contract.file })
    if ($artifact.Count -ne 1 -or $artifact[0].engine -cne $contract.engine) { throw 'ARTIFACT_CONTRACT' }
    $artifact = $artifact[0]
    if ($contract.ContainsKey('database') -and $artifact.database -cne $contract.database) { throw 'DATABASE_CONTRACT' }
    $file = Get-Item -LiteralPath (Join-Path $runRoot $contract.file)
    Assert-PrivatePath $file.FullName
    if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $artifact.sha256 -notmatch '^[a-fA-F0-9]{64}$' -or $artifact.bytes -le 0 -or $file.Length -ne $artifact.bytes -or (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ine $artifact.sha256) { throw 'ARTIFACT_INTEGRITY' }
    $evidence.artifacts_verified++
  }
  $restoreImages = Get-RestoreImages $manifest
  $evidence.restore_image_ids = $restoreImages
  $evidence.historical_source_images_verified = $manifest.format_version -eq 2
  if ($ExecuteRestore) {
    $phase = 'mongo_restore'
    $mongo = New-Isolated 'mongo' $restoreImages[0]
    for ($i = 1; $i -le 2; $i++) {
      $result = Invoke-Isolated $mongo @('mongorestore', '--host', '127.0.0.1', "--archive=/backup/mongo-$i.archive.gz", '--gzip', '--drop', '--preserveUUID', '--stopOnError')
      $summary = [regex]::Matches($result.Diagnostic, '(\d+) document\(s\) restored successfully\. (\d+) document\(s\) failed to restore\.')
      if ($summary.Count -ne 1 -or $summary[0].Groups[2].Value -ne '0') { throw 'MONGO_RESTORE_SUMMARY' }
      $dbName = $databases[$i - 1]
      $query = "const d=db.getSiblingDB('$dbName');const c=d.getCollectionInfos({type:'collection'});let n=0,x=0;for(const v of c){n+=d.getCollection(v.name).countDocuments({});x+=d.getCollection(v.name).getIndexes().length;if(d.runCommand({validate:v.name,full:false}).valid!==true)quit(2)}print(JSON.stringify({collections:c.length,documents:n,indexes:x}))"
      $counts = (Invoke-Isolated $mongo @('mongosh', '--quiet', '--eval', $query)).Output | ConvertFrom-Json
      if ($counts.documents -ne [long]$summary[0].Groups[1].Value) { throw 'MONGO_DOCUMENT_COUNT' }
      $evidence.mongo += $counts
    }
    Remove-Isolated $mongo
    $phase = 'postgres_restore'
    $pg = New-Isolated 'postgres' $restoreImages[1]
    $psql = @('psql', '-X', '-U', "verify_$verification", '-d', "verify_$verification", '-v', 'ON_ERROR_STOP=1')
    $null = Invoke-Isolated $pg ($psql + @('-f', '/backup/postgres-globals.sql'))
    $globals = Get-Content -LiteralPath (Join-Path $runRoot 'postgres-globals.sql') -Raw
    $expectedRoles = [regex]::Matches($globals, '(?m)^CREATE ROLE ').Count
    $roleCount = (Invoke-Isolated $pg ($psql + @('-At', '-c', "SELECT count(*) FROM pg_roles WHERE rolname !~ '^pg_' AND rolname <> 'verify_$verification'"))).Output.Trim()
    if ($expectedRoles -eq 0 -or [long]$roleCount -ne $expectedRoles) { throw 'GLOBALS_ROLE_COUNT' }
    $evidence.globals_verified = $true
    $null = Invoke-Isolated $pg ($psql + @('-c', 'DROP DATABASE postgres'))
    for ($i = 1; $i -le 5; $i++) {
      $toc = (Invoke-Isolated $pg @('pg_restore', '--list', "/backup/postgres-$i.dump")).Output
      $entries = @($toc -split '\r?\n' | Where-Object { $_ -match '^\d+;' }).Count
      # An empty database legitimately has no TOC entries; pg_restore still creates it from the archive header.
      $null = Invoke-Isolated $pg @('pg_restore', '-U', "verify_$verification", '--exit-on-error', '--create', "--dbname=verify_$verification", "/backup/postgres-$i.dump")
      $sql = "SELECT json_build_object('tables',(SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_toast'),'indexes',(SELECT count(*) FROM pg_indexes WHERE schemaname NOT IN ('pg_catalog','information_schema')),'sequences',(SELECT count(*) FROM information_schema.sequences),'constraints',(SELECT count(*) FROM pg_constraint WHERE connamespace NOT IN (SELECT oid FROM pg_namespace WHERE nspname IN ('pg_catalog','information_schema'))),'extensions',(SELECT count(*) FROM pg_extension),'large_objects',(SELECT count(*) FROM pg_largeobject_metadata))"
      $counts = (Invoke-Isolated $pg @('psql', '-X', '-U', "verify_$verification", '-d', $databases[$i - 1], '-v', 'ON_ERROR_STOP=1', '-At', '-c', $sql)).Output | ConvertFrom-Json
      $evidence.postgres += @{ toc_entries = $entries; catalog = $counts }
    }
    $actual = (Invoke-Isolated $pg ($psql + @('-At', '-c', "SELECT datname FROM pg_database WHERE NOT datistemplate AND datname <> 'verify_$verification' ORDER BY datname"))).Output.Trim() -split '\r?\n'
    if (@(Compare-Object $actual ($databases | Sort-Object) -CaseSensitive).Count -ne 0) { throw 'RESTORED_DATABASE_SET' }
    Remove-Isolated $pg
    $phase = 'final_integrity'
    if ((Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash -cne $manifestHash) { throw 'MANIFEST_CHANGED' }
    foreach ($artifact in $manifest.artifacts) {
      $file = Get-Item -LiteralPath (Join-Path $runRoot $artifact.file)
      Assert-PrivatePath $file.FullName
      if ($file.Length -ne $artifact.bytes -or (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ine $artifact.sha256) { throw 'ARTIFACT_CHANGED' }
    }
    $restored = $true
  }
} catch {
  $evidence.failure_phase = $phase
  if ($_.Exception.Message -cmatch '^[A-Z_]+$') { $evidence.failure_code = $_.Exception.Message }
}
finally {
  foreach ($owner in $owned) {
    try { Remove-Isolated $owner } catch { $cleaned = $false }
  }
  if ($script:remoteStatusUnverified) { $cleaned = $false; $evidence.failure_phase = 'remote_operation_status_unverified' }
  $evidence.cleanup_verified = $cleaned
  $evidence.created_container_ids = @($owned | ForEach-Object { $_.Id })
  $evidence.restore_verified = $restored -and $cleaned
}
if ($ExecuteRestore -and $evidence.artifacts_verified -eq 8) {
  try {
    Assert-PrivatePath $runRoot
    $report = Join-Path $runRoot "restore-verification-$verification.json"
    $stream = [IO.File]::Open($report, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try {
      $bytes = [Text.Encoding]::UTF8.GetBytes(($evidence | ConvertTo-Json -Depth 8))
      $stream.Write($bytes, 0, $bytes.Length)
    } finally { $stream.Dispose() }
  } catch { $evidence.restore_verified = $false; $evidence.failure_phase = 'private_evidence_write' }
}
@{ hashes_verified = $evidence.artifacts_verified; mongo_databases_restored = @($evidence.mongo).Count; postgres_databases_restored = @($evidence.postgres).Count; globals_verified = $evidence.globals_verified; restore_verified = $evidence.restore_verified; historical_source_images_verified = $evidence.historical_source_images_verified; cleanup_verified = $cleaned; execution_requested = [bool]$ExecuteRestore; failed = $evidence.ContainsKey('failure_phase'); failure_phase = if ($evidence.ContainsKey('failure_phase')) { $evidence.failure_phase } else { $null }; cutover_allowed = $false } | ConvertTo-Json -Compress
if ($evidence.ContainsKey('failure_phase') -or ($ExecuteRestore -and -not $evidence.restore_verified)) { exit 1 }
