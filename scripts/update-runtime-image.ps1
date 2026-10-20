[CmdletBinding()]
param([string]$AppImage, [string]$SourceSha256, [switch]$CheckOnly, [string]$AdminImage)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'prepare-runtime-release.ps1') -AppImage $AppImage -AdminImage $AdminImage -CheckOnly:$CheckOnly

function Get-UpdateTarget([string]$App, [string]$Admin) {
  if ([string]::IsNullOrEmpty($App) -eq [string]::IsNullOrEmpty($Admin)) { throw 'UPDATE_EXACTLY_ONE_IMAGE_REQUIRED' }
  if (-not [string]::IsNullOrEmpty($Admin)) { return @{ Image = $Admin; Key = 'RIVERCHAT_ADMIN_IMAGE' } }
  return @{ Image = $App; Key = 'RIVERCHAT_IMAGE' }
}

function Get-UpdateHash([byte[]]$Bytes) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($sha.ComputeHash($Bytes)).Replace('-', '').ToLowerInvariant() }
  finally { $sha.Dispose() }
}

function Read-UpdateBytes([IO.FileStream]$Stream) {
  if ($Stream.Length -gt 1048576) { throw 'UPDATE_SOURCE_TOO_LARGE' }
  $Stream.Position = 0
  $bytes = [byte[]]::new([int]$Stream.Length)
  $offset = 0
  while ($offset -lt $bytes.Length) {
    $count = $Stream.Read($bytes, $offset, $bytes.Length - $offset)
    if ($count -eq 0) { throw 'UPDATE_SOURCE_READ_INCOMPLETE' }
    $offset += $count
  }
  return ,$bytes
}

function Convert-UpdateBytes([byte[]]$Bytes, [string]$Image, [ValidateSet('RIVERCHAT_IMAGE', 'RIVERCHAT_ADMIN_IMAGE')][string]$Key = 'RIVERCHAT_IMAGE') {
  if ($Image -cnotmatch '^(?:sha256:[a-f0-9]{64}|[^\s@]+@sha256:[a-f0-9]{64})$') { throw 'UPDATE_IMAGE_NOT_IMMUTABLE' }
  $utf8 = [Text.UTF8Encoding]::new($false, $true)
  try { $text = $utf8.GetString($Bytes) } catch { throw 'UPDATE_SOURCE_NOT_UTF8' }
  if ($text.Contains([char]0)) { throw 'UPDATE_SOURCE_INVALID' }
  $assignments = [regex]::Matches($text, ('(?m)^(?:\uFEFF)?[ \t]*(?:export[ \t]+)?' + [regex]::Escape($Key) + '[ \t]*=([^\r\n]*)'))
  if ($assignments.Count -ne 1) { throw 'UPDATE_IMAGE_ASSIGNMENT_MISSING_OR_DUPLICATE' }
  $assignment = $assignments[0]
  $value = [regex]::Match($assignment.Groups[1].Value, '^[ \t]*(?:''(?<pin>[^'']+)''|"(?<pin>[^"\r\n]+)"|(?<pin>[^\s#]+))[ \t]*(?:#[^\r\n]*)?$')
  if (-not $value.Success -or $value.Groups['pin'].Value -cnotmatch '^(?:sha256:[a-f0-9]{64}|[^\s@]+@sha256:[a-f0-9]{64})$') { throw 'UPDATE_SOURCE_IMAGE_INVALID' }
  $pin = $value.Groups['pin']
  if ($pin.Value -ceq $Image) { throw 'UPDATE_IMAGE_UNCHANGED' }
  $index = $assignment.Groups[1].Index + $pin.Index
  $start = $utf8.GetByteCount($text.Substring(0, $index))
  $length = $utf8.GetByteCount($pin.Value)
  $replacement = $utf8.GetBytes($Image)
  $result = [byte[]]::new($Bytes.Length - $length + $replacement.Length)
  [Array]::Copy($Bytes, 0, $result, 0, $start)
  [Array]::Copy($replacement, 0, $result, $start, $replacement.Length)
  [Array]::Copy($Bytes, $start + $length, $result, $start + $replacement.Length, $Bytes.Length - $start - $length)
  return ,$result
}

function Write-UpdatePrivate([string]$Path, [byte[]]$Bytes) {
  $stream = [IO.File]::Open($Path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
  try {
    Assert-ReleaseAcl $Path
    $stream.Write($Bytes, 0, $Bytes.Length)
    $stream.Flush($true)
  } finally { $stream.Dispose() }
  Assert-ReleaseAcl $Path
  if ((Get-UpdateHash ([IO.File]::ReadAllBytes($Path))) -cne (Get-UpdateHash $Bytes)) { throw 'UPDATE_PRIVATE_WRITE_HASH_MISMATCH' }
}

function Invoke-ImageUpdate(
  [string]$Root,
  [string]$Image,
  [string]$ExpectedHash,
  [switch]$InspectOnly,
  [ValidateSet('RIVERCHAT_IMAGE', 'RIVERCHAT_ADMIN_IMAGE')][string]$Key = 'RIVERCHAT_IMAGE',
  [IO.FileStream]$OperationLock
) {
  if ($ExpectedHash -cnotmatch '^[a-f0-9]{64}$') { throw 'UPDATE_SOURCE_HASH_REQUIRED' }
  $null = Assert-ReleaseImage $Image
  Assert-ReleaseAcl $Root -Directory
  $source = Join-Path $Root 'release.env'
  Assert-ReleaseAcl $source
  $backup = Join-Path $Root ('release.' + $ExpectedHash + '.env.bak')
  $lockPath = Join-Path $Root 'release-image-update.lock'
  $lock = $OperationLock
  $ownsLock = $false
  $read = $null
  $backupRead = $null
  $stage = $null
  $displaced = $null
  $original = $null
  $updated = $null
  try {
    if ($OperationLock -and
        ($OperationLock.SafeFileHandle.IsClosed -or
          -not [StringComparer]::OrdinalIgnoreCase.Equals(
            [IO.Path]::GetFullPath($OperationLock.Name),
            [IO.Path]::GetFullPath($lockPath)
          ))) { throw 'UPDATE_OPERATION_LOCK_INVALID' }
    if (-not $InspectOnly -and -not $OperationLock) {
      $lock = [IO.File]::Open($lockPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
      $ownsLock = $true
      Assert-ReleaseAcl $lockPath
    }
    $read = [IO.File]::Open($source, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    $original = Read-UpdateBytes $read
    if ((Get-UpdateHash $original) -cne $ExpectedHash) { throw 'UPDATE_SOURCE_CAS_MISMATCH' }
    $updated = Convert-UpdateBytes $original $Image $Key
    if ($InspectOnly) { return }
    if (-not [IO.File]::Exists($backup)) {
      Write-UpdatePrivate $backup $original
      [IO.File]::SetAttributes($backup, ([IO.File]::GetAttributes($backup) -bor [IO.FileAttributes]::ReadOnly))
    }
    Assert-ReleaseAcl $backup
    if (-not ([IO.File]::GetAttributes($backup) -band [IO.FileAttributes]::ReadOnly)) { throw 'UPDATE_BACKUP_NOT_READONLY' }
    $backupRead = [IO.File]::Open($backup, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    if ((Get-UpdateHash (Read-UpdateBytes $backupRead)) -cne $ExpectedHash) { throw 'UPDATE_BACKUP_HASH_MISMATCH' }
    $stage = Join-Path $Root ('release-image-' + [guid]::NewGuid().ToString('N') + '.stage')
    Write-UpdatePrivate $stage $updated
    Assert-ReleaseAcl $Root -Directory
    Assert-ReleaseAcl $source
    Assert-ReleaseAcl $backup
    if ((Get-UpdateHash (Read-UpdateBytes $read)) -cne $ExpectedHash) { throw 'UPDATE_SOURCE_CAS_MISMATCH' }
    $read.Dispose(); $read = $null
    $current = [IO.File]::ReadAllBytes($source)
    try { if ((Get-UpdateHash $current) -cne $ExpectedHash) { throw 'UPDATE_SOURCE_CAS_MISMATCH' } }
    finally { [Array]::Clear($current, 0, $current.Length) }
    $displaced = Join-Path $Root ('release-image-' + [guid]::NewGuid().ToString('N') + '.displaced')
    [IO.File]::Replace($stage, $source, $displaced, $false)
    $stage = $null
    Assert-ReleaseAcl $source
    Assert-ReleaseAcl $displaced
    $prior = [IO.File]::ReadAllBytes($displaced)
    try { $priorHash = Get-UpdateHash $prior } finally { [Array]::Clear($prior, 0, $prior.Length) }
    if ($priorHash -cne $ExpectedHash) {
      if ((Get-UpdateHash ([IO.File]::ReadAllBytes($source))) -cne (Get-UpdateHash $updated)) { throw 'UPDATE_CAS_CONFLICT_RECOVERY_REQUIRED' }
      [IO.File]::Replace($displaced, $source, [NullString]::Value, $false)
      $displaced = $null
      throw 'UPDATE_SOURCE_CAS_MISMATCH_RESTORED'
    }
    if ((Get-UpdateHash ([IO.File]::ReadAllBytes($source))) -cne (Get-UpdateHash $updated)) { throw 'UPDATE_POST_REPLACE_HASH_MISMATCH' }
    [IO.File]::Delete($displaced); $displaced = $null
  } finally {
    if ($backupRead) { $backupRead.Dispose() }
    if ($read) { $read.Dispose() }
    if ($stage -and [IO.File]::Exists($stage)) { [IO.File]::Delete($stage) }
    if ($ownsLock -and $lock) { $lock.Dispose(); [IO.File]::Delete($lockPath) }
    if ($original) { [Array]::Clear($original, 0, $original.Length) }
    if ($updated) { [Array]::Clear($updated, 0, $updated.Length) }
  }
}

if ($MyInvocation.InvocationName -eq '.') { return }
try {
  if (-not [OperatingSystem]::IsWindows()) { throw 'UPDATE_WINDOWS_REQUIRED' }
  $target = Get-UpdateTarget $AppImage $AdminImage
  Invoke-ImageUpdate $privateRoot $target.Image $SourceSha256 -InspectOnly:$CheckOnly -Key $target.Key
  Write-Output ('RUNTIME_IMAGE_UPDATE_VERIFIED; updated=' + (-not [bool]$CheckOnly).ToString().ToLowerInvariant() + '; services_changed=false')
} catch {
  [Console]::Error.WriteLine('RUNTIME_IMAGE_UPDATE_FAILED; inspect protected backup/displaced files before retry; no secret diagnostics emitted')
  exit 1
}
