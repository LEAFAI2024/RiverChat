[CmdletBinding()]
param([string]$AppImage, [string]$AdminImage, [string]$WacliSha256, [switch]$CheckOnly)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$repoRoot = [IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
$privateRoot = Join-Path $repoRoot 'infrastructure/runtime/private'
$database = 'leaf_app_g1b2_v2_20260929'
$volumeNames = @('leaf-login-g1a-mongodata-20260929', 'leaf-login-g1a-mongoconfig-20260929', 'leaf-login-g1a-pgdata-20260929')

function Assert-ReleasePath([string]$Path, [switch]$Directory) {
  if (-not [IO.Path]::IsPathFullyQualified($Path) -or
    $Path -match '(?i)(?:^|[\\/])(?:\.codex-temp|temp|tmp)(?:[\\/]|$)') { throw 'RELEASE_PATH_NOT_FORMAL' }
  $item = Get-Item -LiteralPath $Path -Force
  if (($Directory -and $item -isnot [IO.DirectoryInfo]) -or
    (-not $Directory -and $item -isnot [IO.FileInfo])) { throw 'RELEASE_PATH_TYPE_INVALID' }
  while ($null -ne $item) {
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'RELEASE_REPARSE_DENIED' }
    $item = if ($item -is [IO.FileInfo]) { $item.Directory } else { $item.Parent }
  }
}

function Assert-ReleaseAcl([string]$Path, [switch]$Directory) {
  Assert-ReleasePath $Path -Directory:$Directory
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $sections = [Security.AccessControl.AccessControlSections]::Access -bor [Security.AccessControl.AccessControlSections]::Owner
  $acl = [IO.FileSystemAclExtensions]::GetAccessControl((Get-Item -LiteralPath $Path -Force), $sections)
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value -or
    ($Directory -and -not $acl.AreAccessRulesProtected)) { throw 'RELEASE_ACL_OWNER_OR_PROTECTION_INVALID' }
  $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
  if ($rules.Count -eq 0) { throw 'RELEASE_ACL_EMPTY' }
  foreach ($rule in $rules) {
    if ($rule.IdentityReference.Value -cne $sid.Value -or
      $rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or
      ($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -ne [Security.AccessControl.FileSystemRights]::FullControl -or
      ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -or
      ($Directory -and ($rule.InheritanceFlags -band [Security.AccessControl.InheritanceFlags]::ObjectInherit) -eq 0)) {
      throw 'RELEASE_ACL_NOT_OWNER_ONLY'
    }
  }
}

function Invoke-ReleaseInspect([string[]]$Arguments) {
  $info = [Diagnostics.ProcessStartInfo]::new('docker')
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  foreach ($argument in $Arguments) { $info.ArgumentList.Add($argument) }
  $process = [Diagnostics.Process]::new()
  $process.StartInfo = $info
  try {
    if (-not $process.Start()) { throw 'RELEASE_INSPECT_FAILED' }
    $stdout = $process.StandardOutput.ReadToEndAsync()
    $stderr = $process.StandardError.ReadToEndAsync()
    if (-not $process.WaitForExit(30000)) {
      try {
        if (-not $process.HasExited) { $process.Kill($true) }
        if (-not $process.WaitForExit(5000)) { throw 'RELEASE_CLIENT_CLEANUP_FAILED' }
      } catch { throw 'RELEASE_CLIENT_CLEANUP_FAILED' }
      throw 'RELEASE_INSPECT_TIMEOUT'
    }
    $output = $stdout.GetAwaiter().GetResult()
    $null = $stderr.GetAwaiter().GetResult()
    if ($process.ExitCode -ne 0) { throw 'RELEASE_INSPECT_FAILED' }
    try { $rows = @(ConvertFrom-Json -InputObject $output) } catch { throw 'RELEASE_INSPECT_JSON_INVALID' }
    if ($rows.Count -ne 1) { throw 'RELEASE_INSPECT_IDENTITY_INVALID' }
    return $rows[0]
  } finally { $process.Dispose() }
}

function Read-ReleaseEnv($Container, [string]$Name) {
  $prefix = $Name + '='
  $entries = @($Container.Config.Env | Where-Object { $_ -is [string] -and $_.StartsWith($prefix, [StringComparison]::Ordinal) })
  if ($entries.Count -ne 1) { throw 'RELEASE_PRESERVED_ENV_MISSING_OR_DUPLICATE' }
  $value = $entries[0].Substring($prefix.Length)
  if ([string]::IsNullOrWhiteSpace($value) -or $value.Trim() -cne $value -or $value -match "['\x00-\x1f\x7f]") {
    throw 'RELEASE_PRESERVED_ENV_UNREPRESENTABLE'
  }
  return $value
}

function Assert-ReleaseImage([string]$Reference) {
  if ($Reference -cnotmatch '^(?:sha256:[a-f0-9]{64}|[^\s@]+@sha256:[a-f0-9]{64})$') { throw 'RELEASE_IMAGE_NOT_IMMUTABLE' }
  $image = Invoke-ReleaseInspect @('image', 'inspect', $Reference)
  if ($image.Id -cnotmatch '^sha256:[a-f0-9]{64}$' -or
    ($Reference.StartsWith('sha256:') -and $image.Id -cne $Reference) -or
    (-not $Reference.StartsWith('sha256:') -and $Reference -cnotin @($image.RepoDigests))) { throw 'RELEASE_IMAGE_IDENTITY_MISMATCH' }
  return $image.Id
}

function Assert-ReleaseBinary([string]$Path, [string]$Hash) {
  if ($Hash -cnotmatch '^[a-f0-9]{64}$') { throw 'RELEASE_WACLI_HASH_REQUIRED' }
  Assert-ReleasePath $Path
  $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
  try {
    $header = [byte[]]::new(4)
    if ($stream.Read($header, 0, 4) -ne 4 -or [BitConverter]::ToString($header) -cne '7F-45-4C-46') { throw 'RELEASE_WACLI_NOT_ELF' }
    $stream.Position = 0
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $actual = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose() }
    if ($actual -cne $Hash) { throw 'RELEASE_WACLI_HASH_MISMATCH' }
  } finally { $stream.Dispose() }
}

function New-ReleaseValues([string]$Image, [string]$AdminReference, [string]$Hash) {
  if ($Hash -cnotmatch '^[a-f0-9]{64}$') { throw 'RELEASE_WACLI_HASH_REQUIRED' }
  $null = Assert-ReleaseImage $Image
  $adminId = Assert-ReleaseImage $AdminReference
  foreach ($name in $volumeNames) {
    $volume = Invoke-ReleaseInspect @('volume', 'inspect', $name)
    if ($volume.Name -cne $name -or $volume.Driver -cne 'local') { throw 'RELEASE_VOLUME_IDENTITY_MISMATCH' }
  }
  $pg = Invoke-ReleaseInspect @('container', 'inspect', 'riverchat-leaf-postgres-1')
  $admin = Invoke-ReleaseInspect @('container', 'inspect', 'riverchat-admin-panel-1')
  Assert-ReleaseContainer $pg 'leaf-postgres'
  Assert-ReleaseContainer $admin 'admin-panel'
  if ($admin.Image -cne $adminId) { throw 'RELEASE_ADMIN_IMAGE_MISMATCH' }
  if (@($admin.Mounts).Count -ne 0) { throw 'RELEASE_ADMIN_MOUNT_UNEXPECTED' }
  $mounts = @($pg.Mounts | Where-Object { $_.Destination -ceq '/var/lib/postgresql/data' })
  if (@($pg.Mounts).Count -ne 1 -or $mounts.Count -ne 1 -or $mounts[0].Type -cne 'volume' -or $mounts[0].Name -cne $volumeNames[2]) { throw 'RELEASE_POSTGRES_MOUNT_MISMATCH' }
  $user = Read-ReleaseEnv $pg 'POSTGRES_USER'
  $password = Read-ReleaseEnv $pg 'POSTGRES_PASSWORD'
  $secret = Read-ReleaseEnv $admin 'SESSION_SECRET'
  $values = [ordered]@{
    RIVERCHAT_IMAGE = $Image; RIVERCHAT_ADMIN_IMAGE = $AdminReference; RIVERCHAT_DATABASE = $database
    RIVERCHAT_PUBLIC_ORIGIN = 'http://127.0.0.1:33090'; RIVERCHAT_ADMIN_ORIGIN = 'http://127.0.0.1:3050'
    LEAF_DATABASE_URL = ('postgresql://{0}:{1}@leaf-postgres:5432/{2}' -f [Uri]::EscapeDataString($user), [Uri]::EscapeDataString($password), $database)
    LEAF_POSTGRES_USER = $user; LEAF_POSTGRES_PASSWORD = $password; ADMIN_PANEL_SESSION_SECRET = $secret
    ADMIN_PANEL_SESSION_COOKIE_SECURE = 'false'
    RIVERCHAT_MONGO_VOLUME = $volumeNames[0]; RIVERCHAT_MONGO_CONFIG_VOLUME = $volumeNames[1]; RIVERCHAT_POSTGRES_VOLUME = $volumeNames[2]
    RIVERCHAT_DATA_ROOT = (Join-Path $repoRoot 'data/runtime'); RIVERCHAT_UPLOAD_ROOT = (Join-Path $repoRoot 'uploads')
    RIVERCHAT_IMAGE_ROOT = (Join-Path $repoRoot 'images'); RIVERCHAT_SKILL_ROOT = (Join-Path $repoRoot 'skill'); RIVERCHAT_LOG_ROOT = (Join-Path $repoRoot 'logs')
    WACLI_LINUX_SHA256 = $Hash
  }
  foreach ($name in @('RIVERCHAT_DATA_ROOT', 'RIVERCHAT_UPLOAD_ROOT', 'RIVERCHAT_IMAGE_ROOT', 'RIVERCHAT_SKILL_ROOT', 'RIVERCHAT_LOG_ROOT')) { Assert-ReleasePath $values[$name] -Directory }
  Assert-ReleaseBinary (Join-Path $privateRoot 'wacli') $Hash
  return $values
}

function Assert-ReleaseContainer($Container, [string]$Service) {
  if ($Service -cnotin @('leaf-postgres','admin-panel') -or
    $Container.Name -cne "/riverchat-$Service-1" -or
    $Container.Id -cnotmatch '^[a-f0-9]{64}$' -or
    $Container.Image -cnotmatch '^sha256:[a-f0-9]{64}$' -or
    $Container.State.Status -cne 'running') { throw 'RELEASE_CONTAINER_IDENTITY_MISMATCH' }
  $labels = $Container.Config.Labels
  if ($labels.'com.docker.compose.project' -cne 'riverchat' -or
    $labels.'com.docker.compose.service' -cne $Service) { throw 'RELEASE_CONTAINER_OWNERSHIP_MISMATCH' }
  Assert-ReleaseComposeFiles $labels.'com.docker.compose.project.config_files'
}

function Assert-ReleaseComposeFiles([object]$Value) {
  if ($Value -isnot [string] -or [string]::IsNullOrWhiteSpace($Value)) { throw 'RELEASE_CONTAINER_OWNERSHIP_MISMATCH' }
  $actual = @($Value.Split([char]',') | ForEach-Object {
    $file = $_.Trim()
    if ([string]::IsNullOrWhiteSpace($file) -or -not [IO.Path]::IsPathFullyQualified($file)) {
      throw 'RELEASE_CONTAINER_OWNERSHIP_MISMATCH'
    }
    [IO.Path]::GetFullPath($file)
  })
  $base = [IO.Path]::GetFullPath((Join-Path $repoRoot 'infrastructure/runtime/compose.yaml'))
  $voice = [IO.Path]::GetFullPath((Join-Path $repoRoot 'infrastructure/runtime/voice-compose.yaml'))
  $baseOnly = $actual.Count -eq 1 -and $actual[0] -ieq $base
  $baseWithVoice = $actual.Count -eq 2 -and $actual[0] -ieq $base -and $actual[1] -ieq $voice
  if (-not $baseOnly -and -not $baseWithVoice) { throw 'RELEASE_CONTAINER_OWNERSHIP_MISMATCH' }
}

function ConvertTo-ReleaseLiteral($Values) {
  $expected = @('RIVERCHAT_IMAGE','RIVERCHAT_ADMIN_IMAGE','RIVERCHAT_DATABASE','RIVERCHAT_PUBLIC_ORIGIN','RIVERCHAT_ADMIN_ORIGIN','LEAF_DATABASE_URL','LEAF_POSTGRES_USER','LEAF_POSTGRES_PASSWORD','ADMIN_PANEL_SESSION_SECRET','ADMIN_PANEL_SESSION_COOKIE_SECURE','RIVERCHAT_MONGO_VOLUME','RIVERCHAT_MONGO_CONFIG_VOLUME','RIVERCHAT_POSTGRES_VOLUME','RIVERCHAT_DATA_ROOT','RIVERCHAT_UPLOAD_ROOT','RIVERCHAT_IMAGE_ROOT','RIVERCHAT_SKILL_ROOT','RIVERCHAT_LOG_ROOT','WACLI_LINUX_SHA256')
  if (@(Compare-Object $expected @($Values.Keys)).Count -ne 0) { throw 'RELEASE_SCHEMA_INVALID' }
  $lines = foreach ($entry in $Values.GetEnumerator()) {
    if ($entry.Value -isnot [string] -or [string]::IsNullOrWhiteSpace($entry.Value) -or
      $entry.Value.Trim() -cne $entry.Value -or $entry.Value -match "['\x00-\x1f\x7f]") { throw 'RELEASE_LITERAL_INVALID' }
    "{0}='{1}'" -f $entry.Key, $entry.Value
  }
  if ($Values.RIVERCHAT_IMAGE -cnotmatch '^(?:sha256:[a-f0-9]{64}|[^\s@]+@sha256:[a-f0-9]{64})$' -or
    $Values.RIVERCHAT_ADMIN_IMAGE -cnotmatch '^(?:sha256:[a-f0-9]{64}|[^\s@]+@sha256:[a-f0-9]{64})$' -or $Values.RIVERCHAT_DATABASE -cne $database -or
    $Values.RIVERCHAT_PUBLIC_ORIGIN -cne 'http://127.0.0.1:33090' -or $Values.RIVERCHAT_ADMIN_ORIGIN -cne 'http://127.0.0.1:3050' -or
    $Values.ADMIN_PANEL_SESSION_COOKIE_SECURE -cne 'false' -or $Values.WACLI_LINUX_SHA256 -cnotmatch '^[a-f0-9]{64}$') { throw 'RELEASE_SCHEMA_IDENTITY_INVALID' }
  $dsn = 'postgresql://{0}:{1}@leaf-postgres:5432/{2}' -f [Uri]::EscapeDataString($Values.LEAF_POSTGRES_USER), [Uri]::EscapeDataString($Values.LEAF_POSTGRES_PASSWORD), $database
  if ($Values.LEAF_DATABASE_URL -cne $dsn) { throw 'RELEASE_SCHEMA_DSN_INVALID' }
  $paths = [ordered]@{ RIVERCHAT_DATA_ROOT='data/runtime'; RIVERCHAT_UPLOAD_ROOT='uploads'; RIVERCHAT_IMAGE_ROOT='images'; RIVERCHAT_SKILL_ROOT='skill'; RIVERCHAT_LOG_ROOT='logs' }
  foreach ($key in $paths.Keys) {
    if ($Values[$key] -cne (Join-Path $repoRoot $paths[$key])) { throw 'RELEASE_SCHEMA_ROOT_INVALID' }
  }
  for ($i = 0; $i -lt 3; $i++) {
    if ($Values[@('RIVERCHAT_MONGO_VOLUME','RIVERCHAT_MONGO_CONFIG_VOLUME','RIVERCHAT_POSTGRES_VOLUME')[$i]] -cne $volumeNames[$i]) { throw 'RELEASE_SCHEMA_VOLUME_INVALID' }
  }
  return ($lines -join "`n") + "`n"
}

function Publish-Release([string]$Root, [string]$Literal) {
  Assert-ReleaseAcl $Root -Directory
  $path = Join-Path $Root 'release.env'
  $created = $false
  $bytes = [Text.UTF8Encoding]::new($false).GetBytes($Literal)
  try {
    $stream = [IO.File]::Open($path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    $created = $true
    try {
      Assert-ReleaseAcl $path
      $stream.Write($bytes, 0, $bytes.Length)
      $stream.Flush($true)
    } finally { $stream.Dispose() }
    Assert-ReleaseAcl $path
  } catch {
    if ($created) { [IO.File]::Delete($path) }
    throw 'RELEASE_PUBLICATION_FAILED'
  } finally { [Array]::Clear($bytes, 0, $bytes.Length) }
}

if ($MyInvocation.InvocationName -eq '.') { return }
try {
  if (-not [OperatingSystem]::IsWindows()) { throw 'RELEASE_WINDOWS_REQUIRED' }
  Assert-ReleaseAcl $privateRoot -Directory
  if (Test-Path -LiteralPath (Join-Path $privateRoot 'release.env')) { throw 'RELEASE_ALREADY_EXISTS' }
  $values = New-ReleaseValues $AppImage $AdminImage $WacliSha256
  $literal = ConvertTo-ReleaseLiteral $values
  if (-not $CheckOnly) { Publish-Release $privateRoot $literal }
  Write-Output ('RELEASE_PREPARATION_VERIFIED; published=' + (-not [bool]$CheckOnly).ToString().ToLowerInvariant() + '; deployment_verified=false')
} catch {
  [Console]::Error.WriteLine('RELEASE_PREPARATION_FAILED; no secret diagnostics emitted')
  exit 1
} finally { $values = $null; $literal = $null }
