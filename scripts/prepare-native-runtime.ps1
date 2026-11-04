[CmdletBinding()]
param(
  [switch]$CheckOnly,
  [string]$RelocationManifestPath,
  [string]$RelocationManifestSha256
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$privateRoot = Join-Path $repoRoot 'infrastructure/runtime/private'
$sourceRoot = Join-Path $privateRoot 'preserved-onboarding'
$tenantId = 'leaf-g1b2-v2-20260929'

function Assert-RegularSource([string]$Path, [switch]$Directory) {
  if (($Directory -and -not [IO.Directory]::Exists($Path)) -or
    (-not $Directory -and -not [IO.File]::Exists($Path))) {
    throw 'PRESERVED_SOURCE_MISSING'
  }
  $current = Get-Item -LiteralPath $Path -Force
  while ($null -ne $current) {
    if ($current.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'SOURCE_REPARSE_DENIED' }
    $current = if ($current -is [IO.FileInfo]) { $current.Directory } else { $current.Parent }
  }
}

function Read-PreservedKey([string]$Purpose) {
  $path = Join-Path $sourceRoot "secrets/$tenantId/$Purpose-key.dpapi"
  Assert-PreservedSource $path
  $context = "leaf-session-secret:v1:$tenantId"
  if ($Purpose -cne 'session') { $context += ":$Purpose" }
  $protected = [IO.File]::ReadAllBytes($path)
  $plain = $null
  try {
    $plain = [Security.Cryptography.ProtectedData]::Unprotect(
      $protected, [Text.Encoding]::UTF8.GetBytes($context),
      [Security.Cryptography.DataProtectionScope]::CurrentUser
    )
    if ($plain.Length -ne 32) { throw 'PRESERVED_KEY_INVALID' }
    return [Convert]::ToBase64String($plain)
  } catch { throw 'PRESERVED_KEY_UNPROTECT_FAILED' }
  finally {
    if ($null -ne $plain) { [Array]::Clear($plain, 0, $plain.Length) }
    [Array]::Clear($protected, 0, $protected.Length)
  }
}

function Read-LiteralAssignment([string]$Path, [string]$Name) {
  Assert-RegularSource $Path
  $pattern = '^\s*(?:export\s+)?' + [regex]::Escape($Name) + '\s*=\s*(.*)$'
  $matches = @([IO.File]::ReadLines($Path) | Where-Object { $_ -match $pattern })
  if ($matches.Count -ne 1) { throw 'PRESERVED_ASSIGNMENT_MISSING_OR_DUPLICATE' }
  $value = [regex]::Match($matches[0], $pattern).Groups[1].Value.Trim()
  if ($value.StartsWith('"')) { $literal = [regex]::Match($value, '^"([^"\r\n]*)"\s*(?:#.*)?$') }
  elseif ($value.StartsWith("'")) { $literal = [regex]::Match($value, "^'([^'\r\n]*)'\s*(?:#.*)?$") }
  else { $literal = [regex]::Match($value, '^([^#\r\n]*)(?:#.*)?$') }
  if (-not $literal.Success) { throw 'PRESERVED_ASSIGNMENT_INVALID' }
  $result = $literal.Groups[1].Value
  if (-not ($value.StartsWith('"') -or $value.StartsWith("'"))) { $result = $result.Trim() }
  if ([string]::IsNullOrWhiteSpace($result) -or $result -match '[\x00-\x1f\x7f]') {
    throw 'PRESERVED_ASSIGNMENT_INVALID'
  }
  return $result
}

function Read-OfficialConst([string]$Path, [string]$Name) {
  Assert-RegularSource $Path
  $pattern = '^\s*(?:export\s+)?const\s+' + [regex]::Escape($Name) +
    '\s*=\s*(?<quote>["''])(?<value>[^"''\r\n]+)\k<quote>\s*;?\s*(?://.*)?$'
  $found = [Collections.Generic.List[string]]::new()
  $state = 'code'
  foreach ($line in [IO.File]::ReadAllLines($Path)) {
    if ($state -eq 'code') {
      $match = [regex]::Match($line, $pattern)
      if ($match.Success) { $found.Add($match.Groups['value'].Value) }
    }

    $index = 0
    $escaped = $false
    while ($index -lt $line.Length) {
      $character = $line[$index]
      $next = if ($index + 1 -lt $line.Length) { $line[$index + 1] } else { [char]0 }
      switch ($state) {
        'code' {
          if ($character -eq '/' -and $next -eq '/') { $state = 'line-comment'; $index++ }
          elseif ($character -eq '/' -and $next -eq '*') { $state = 'block-comment'; $index++ }
          elseif ($character -eq "'") { $state = 'single-string' }
          elseif ($character -eq '"') { $state = 'double-string' }
          elseif ($character -eq [char]96) { $state = 'template-string' }
        }
        'block-comment' {
          if ($character -eq '*' -and $next -eq '/') { $state = 'code'; $index++ }
        }
        { $_ -in @('single-string', 'double-string', 'template-string') } {
          $terminator = switch ($state) {
            'single-string' { "'" }
            'double-string' { '"' }
            'template-string' { [char]96 }
          }
          if ($escaped) { $escaped = $false }
          elseif ($character -eq '\') { $escaped = $true }
          elseif ($character -eq $terminator) { $state = 'code' }
        }
      }
      $index++
    }
    if ($state -eq 'line-comment') { $state = 'code' }
  }
  if ($found.Count -ne 1) { throw 'OFFICIAL_CONSTANT_MISSING_OR_DUPLICATE' }
  return $found[0]
}

function ConvertTo-LiteralEnv($Values) {
  $lines = foreach ($entry in $Values.GetEnumerator()) {
    if ($entry.Key -cnotmatch '^[A-Z][A-Z0-9_]*$' -or
      [string]::IsNullOrWhiteSpace($entry.Value) -or $entry.Value -match "['\x00-\x1f\x7f]") {
      throw 'NATIVE_ENV_LITERAL_INVALID'
    }
    "{0}='{1}'" -f $entry.Key, $entry.Value
  }
  return ($lines -join "`n") + "`n"
}

function Read-PreservedBindings([string]$Json) {
  $parsed = ConvertFrom-Json -InputObject $Json -NoEnumerate
  if ($parsed -isnot [array] -or $parsed.Count -eq 0) { throw 'PRESERVED_BINDING_ARRAY_REQUIRED' }
  $ids = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  $paths = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $expected = @('tenantId', 'riverUserId', 'accountId', 'label', 'storePath', 'timeZone')
  foreach ($binding in $parsed) {
    if ($null -eq $binding -or
      @(Compare-Object $expected @($binding.PSObject.Properties.Name)).Count -ne 0) {
      throw 'PRESERVED_BINDING_FIELDS_INVALID'
    }
    foreach ($name in $expected) {
      if ($binding.$name -isnot [string] -or [string]::IsNullOrWhiteSpace($binding.$name)) {
        throw 'PRESERVED_BINDING_VALUE_INVALID'
      }
    }
    if ($binding.tenantId -cne $tenantId -or
      $binding.accountId -cnotmatch '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' -or
      -not [IO.Path]::IsPathRooted($binding.storePath) -or
      -not $ids.Add($binding.accountId) -or
      -not $paths.Add([IO.Path]::GetFullPath($binding.storePath))) { throw 'PRESERVED_BINDING_INVALID' }
    try { [void][TimeZoneInfo]::FindSystemTimeZoneById($binding.timeZone) }
    catch { throw 'PRESERVED_BINDING_TIMEZONE_INVALID' }
  }
  return ,$parsed
}

function Get-CanonicalWindowsPath([string]$Path) {
  if ([string]::IsNullOrWhiteSpace($Path) -or $Path -notmatch '^[A-Za-z]:[\\/]' -or
    $Path -match '[\x00-\x1f\x7f]' -or $Path.Substring(2).Contains(':')) {
    throw 'RELOCATION_SOURCE_PATH_INVALID'
  }
  return [IO.Path]::GetFullPath($Path).TrimEnd([char[]]@('\','/'))
}

function Convert-RelocatedBindings($Bindings, $Manifest) {
  $fields = @('format_version', 'tenant_id', 'relocation_verified', 'accounts')
  if ($null -eq $Manifest -or
    @($fields | Where-Object { $_ -cnotin @($Manifest.PSObject.Properties.Name) }).Count -ne 0 -or
    $Manifest.format_version -isnot [long] -and $Manifest.format_version -isnot [int] -or
    $Manifest.format_version -ne 1 -or $Manifest.tenant_id -cne $tenantId -or
    $Manifest.relocation_verified -isnot [bool] -or $Manifest.relocation_verified -ne $true -or
    $Manifest.accounts -isnot [array] -or $Manifest.accounts.Count -lt $Bindings.Count) {
    throw 'RELOCATION_MANIFEST_INVALID'
  }
  $ids = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  $sources = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $mapped = @{}
  $accountFields = @('tenant_id', 'account_id', 'river_user_id', 'source_store_path', 'target_store_path', 'target_canonical_source_ref')
  foreach ($entry in $Manifest.accounts) {
    if ($null -eq $entry -or
      @($accountFields | Where-Object { $_ -cnotin @($entry.PSObject.Properties.Name) }).Count -ne 0 -or
      $entry.tenant_id -cne $tenantId -or $entry.target_files -isnot [array] -or
      $entry.target_files.Count -eq 0) {
      throw 'RELOCATION_ACCOUNT_INVALID'
    }
    foreach ($field in $accountFields) {
      if ($entry.$field -isnot [string] -or [string]::IsNullOrWhiteSpace($entry.$field)) {
        throw 'RELOCATION_ACCOUNT_INVALID'
      }
    }
    if ($entry.account_id -cnotmatch '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') {
      throw 'RELOCATION_ACCOUNT_ID_INVALID'
    }
    $source = Get-CanonicalWindowsPath $entry.source_store_path
    $matches = @($Bindings | Where-Object { $_.accountId -ceq $entry.account_id })
    $target = '/app/data/whatsapp/' + $entry.account_id
    if ($matches.Count -gt 1 -or -not $ids.Add($entry.account_id) -or
      -not $sources.Add($source) -or
      $entry.target_store_path -cne $target -or
      $entry.target_canonical_source_ref -cne ($target + '/wacli.db')) {
      throw 'RELOCATION_BINDING_MISMATCH'
    }
    if ($matches.Count -eq 1) {
      if ($matches[0].tenantId -cne $entry.tenant_id -or $matches[0].riverUserId -cne $entry.river_user_id -or
        -not [StringComparer]::OrdinalIgnoreCase.Equals((Get-CanonicalWindowsPath $matches[0].storePath), $source)) {
        throw 'RELOCATION_BINDING_MISMATCH'
      }
      $mapped[$entry.account_id] = $target
    } else {
      # The pinned parent manifest carries the original DB canonical reference.
      if ($entry.source_canonical_source_ref -isnot [string] -or
        -not [StringComparer]::OrdinalIgnoreCase.Equals(
          (Get-CanonicalWindowsPath $entry.source_canonical_source_ref), (Join-Path $source 'wacli.db'))) {
        throw 'RELOCATION_DATABASE_SOURCE_PROVENANCE_REQUIRED'
      }
    }
  }
  $result = foreach ($binding in $Bindings) {
    if (-not $mapped.ContainsKey($binding.accountId)) { throw 'RELOCATION_BINDING_UNMAPPED' }
    [pscustomobject][ordered]@{
      tenantId = $binding.tenantId; riverUserId = $binding.riverUserId
      accountId = $binding.accountId; label = $binding.label
      storePath = $mapped[$binding.accountId]; timeZone = $binding.timeZone
    }
  }
  return ,@($result)
}

function Assert-RelocationFiles($Account, [string]$HostRoot) {
  $directory = [IO.Path]::GetFullPath((Join-Path $HostRoot $Account.account_id))
  $prefix = $directory + [IO.Path]::DirectorySeparatorChar
  $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach ($file in $Account.target_files) {
    if ($null -eq $file -or $file.relative -isnot [string] -or
      [string]::IsNullOrWhiteSpace($file.relative) -or
      $file.relative -match '(^|[\\/])\.{1,2}([\\/]|$)|[:\x00-\x1f\x7f]' -or
      [IO.Path]::IsPathRooted($file.relative) -or
      ($file.bytes -isnot [long] -and $file.bytes -isnot [int]) -or $file.bytes -lt 0 -or
      $file.sha256 -isnot [string] -or $file.sha256 -cnotmatch '^[a-fA-F0-9]{64}$') {
      throw 'RELOCATION_FILE_METADATA_INVALID'
    }
    $path = [IO.Path]::GetFullPath((Join-Path $directory $file.relative))
    if (-not $path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -or -not $seen.Add($path)) {
      throw 'RELOCATION_FILE_PATH_INVALID'
    }
    Assert-RegularSource $path
    $stream = [IO.File]::Open($path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    try {
      if ($stream.Length -ne $file.bytes) { throw 'RELOCATION_FILE_SIZE_MISMATCH' }
      $hash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($stream))
      if ($hash -ine $file.sha256) { throw 'RELOCATION_FILE_DIGEST_MISMATCH' }
    } finally { $stream.Dispose() }
  }
  foreach ($required in @('session.db', 'wacli.db')) {
    if (-not $seen.Contains((Join-Path $directory $required))) { throw 'RELOCATION_SESSION_FILES_MISSING' }
  }
  $queue = [Collections.Generic.Queue[string]]::new()
  $queue.Enqueue($directory)
  while ($queue.Count -gt 0) {
    foreach ($item in Get-ChildItem -LiteralPath $queue.Dequeue() -Force) {
      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'RELOCATION_REPARSE_DENIED' }
      if ($item -is [IO.DirectoryInfo]) { $queue.Enqueue($item.FullName) }
      elseif (-not $seen.Contains($item.FullName)) { throw 'RELOCATION_UNMANIFESTED_FILE' }
    }
  }
}

function Read-RelocatedBindings($Bindings, [string]$Path, [string]$Sha256,
  [string]$HostRoot = (Join-Path $repoRoot 'data/runtime/whatsapp')) {
  if ([string]::IsNullOrWhiteSpace($Path) -or $Sha256 -cnotmatch '^[a-fA-F0-9]{64}$') {
    throw 'RELOCATION_MANIFEST_PIN_REQUIRED'
  }
  Assert-RegularSource $Path
  $bytes = [IO.File]::ReadAllBytes($Path)
  $actual = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes))
  if ($actual -ine $Sha256) { throw 'RELOCATION_MANIFEST_DIGEST_MISMATCH' }
  $manifest = ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString($bytes)) -NoEnumerate
  $mapped = Convert-RelocatedBindings $Bindings $manifest
  foreach ($account in $manifest.accounts) { Assert-RelocationFiles $account $HostRoot }
  return ,$mapped
}

function Assert-OwnerOnlyAcl([string]$Path, [switch]$Directory) {
  $item = Get-Item -LiteralPath $Path -Force
  if ($Directory -and $item -isnot [IO.DirectoryInfo]) { throw 'PRIVATE_DIRECTORY_REQUIRED' }
  $current = $item
  while ($null -ne $current) {
    if ($current.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'PRIVATE_REPARSE_DENIED' }
    $current = if ($current -is [IO.FileInfo]) { $current.Directory } else { $current.Parent }
  }
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $sections = [Security.AccessControl.AccessControlSections]::Access -bor
    [Security.AccessControl.AccessControlSections]::Owner
  $acl = [IO.FileSystemAclExtensions]::GetAccessControl($item, $sections)
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value -or
    ($Directory -and -not $acl.AreAccessRulesProtected)) { throw 'PRIVATE_OWNER_OR_INHERITANCE_INVALID' }
  $allowed = $false
  foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    if ($rule.IdentityReference.Value -cne $sid.Value -or
      $rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or
      ($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -ne
        [Security.AccessControl.FileSystemRights]::FullControl -or
      ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)) {
      throw 'PRIVATE_ACL_NOT_OWNER_ONLY'
    }
    if ($Directory -and
      (($rule.InheritanceFlags -band [Security.AccessControl.InheritanceFlags]::ObjectInherit) -eq 0 -or
        ($rule.InheritanceFlags -band [Security.AccessControl.InheritanceFlags]::ContainerInherit) -eq 0)) {
      throw 'PRIVATE_DIRECTORY_INHERITANCE_REQUIRED'
    }
    $allowed = $true
  }
  if (-not $allowed) { throw 'PRIVATE_ACL_NOT_OWNER_ONLY' }
}

function Remove-CreatedPrivateFile([string]$Path) {
  [IO.File]::Delete($Path)
}

function Remove-CreatedPrivateFiles([string[]]$Paths) {
  $failed = [Collections.Generic.List[string]]::new()
  foreach ($path in $Paths) {
    try { Remove-CreatedPrivateFile $path } catch { $failed.Add($path) }
  }
  return $failed.ToArray()
}

function Assert-PreservedSource([string]$Path, [switch]$Directory) {
  Assert-RegularSource $Path -Directory:$Directory
  $rootPath = [IO.Path]::GetFullPath($sourceRoot).TrimEnd(
    [char[]]@([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar))
  $targetPath = [IO.Path]::GetFullPath($Path).TrimEnd(
    [char[]]@([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar))
  if (-not [string]::Equals($targetPath, $rootPath, [StringComparison]::OrdinalIgnoreCase)) {
    $rootPrefix = $rootPath + [IO.Path]::DirectorySeparatorChar
    if (-not $targetPath.StartsWith($rootPrefix, [StringComparison]::OrdinalIgnoreCase)) {
      throw 'PRESERVED_SOURCE_OUTSIDE_ROOT'
    }
  }

  $item = Get-Item -LiteralPath $targetPath -Force
  $current = if ($item -is [IO.FileInfo]) { $item.Directory } else { $item }
  while ($null -ne $current -and
    -not [string]::Equals($current.FullName.TrimEnd(
      [char[]]@([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)),
      $rootPath, [StringComparison]::OrdinalIgnoreCase)) {
    Assert-OwnerOnlyAcl $current.FullName -Directory
    $current = $current.Parent
  }
  if ($null -eq $current) { throw 'PRESERVED_SOURCE_ROOT_NOT_FOUND' }
  Assert-OwnerOnlyAcl $rootPath -Directory
  Assert-OwnerOnlyAcl $Path -Directory:$Directory
}

function Publish-PrivateConfiguration([string]$Root, [byte[]]$ApiBytes, [byte[]]$YamlBytes) {
  Assert-OwnerOnlyAcl $Root -Directory
  $created = [Collections.Generic.List[string]]::new()
  try {
    foreach ($entry in @(@{name='api.env';bytes=$ApiBytes}, @{name='librechat.yaml';bytes=$YamlBytes})) {
      $path = Join-Path $Root $entry.name
      $stream = [IO.File]::Open($path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
      $created.Add($path)
      try {
        Assert-OwnerOnlyAcl $path
        $stream.Write($entry.bytes, 0, $entry.bytes.Length)
        $stream.Flush($true)
      } finally { $stream.Dispose() }
      Assert-OwnerOnlyAcl $path
    }
  } catch {
    $rollbackFailures = @(Remove-CreatedPrivateFiles $created.ToArray())
    if ($rollbackFailures.Count -gt 0) {
      throw 'PRIVATE_CONFIGURATION_PUBLICATION_ROLLBACK_INCOMPLETE'
    }
    throw 'PRIVATE_CONFIGURATION_PUBLICATION_FAILED'
  }
}

function Add-PreservedConfiguration($Values, [string[]]$Sources) {
  $preserved = @{}
  foreach ($path in $Sources) {
    Assert-RegularSource $path
    foreach ($line in [IO.File]::ReadAllLines($path)) {
      $match = [regex]::Match($line, '^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*)$')
      if (-not $match.Success) { continue }
      $name = $match.Groups[1].Value
      $raw = $match.Groups[2].Value.Trim()
      if ($raw -match '^(?:""|''''|)(?:\s*#.*)?$') { continue }
      $flag = $name -match 'ENABLED|DISABLED|^ALLOW_|^USE_|_TOOLS$|^SCHEDULES_SINGLE_PROCESS$' -or
        $raw -match '^(?:true|false|"true"|"false"|''true''|''false'')(?:\s*#.*)?$'
      $voiceOrSop = $name -in @('VOICE_ENGINE_BASE_URL','VOICE_ENGINE_SERVICE_KEY',
        'VOICE_ENGINE_TIMEOUT_MS','AI_SOP_MCP_TOKEN','LEAF_SOP_MCP_URL')
      if (-not ($flag -or $voiceOrSop)) { continue }
      if ($name -match '^LEAF_CANDIDATE') { throw 'TEMPORARY_CONFIGURATION_DENIED' }
      $value = Read-LiteralAssignment $path $name
      if ($preserved.ContainsKey($name) -and $preserved[$name] -cne $value) {
        throw 'PRESERVED_CONFIGURATION_SOURCE_CONFLICT'
      }
      $preserved[$name] = $value
    }
  }
  foreach ($name in $preserved.Keys) { $Values[$name] = $preserved[$name] }
  if (-not $Values.Contains('VOICE_ENGINE_ENABLED')) { $Values.VOICE_ENGINE_ENABLED = 'false' }
  if ($Values.VOICE_ENGINE_ENABLED -cnotin @('true','false')) { throw 'PRESERVED_VOICE_FLAG_INVALID' }
  if ($Values.VOICE_ENGINE_ENABLED -ceq 'true') {
    foreach ($name in @('VOICE_ENGINE_BASE_URL','VOICE_ENGINE_SERVICE_KEY','VOICE_ENGINE_TIMEOUT_MS')) {
      if (-not $Values.Contains($name)) { throw 'PRESERVED_VOICE_CONFIGURATION_MISSING' }
    }
  }
}

function Get-PreservedSopState($Values) {
  $hasToken = $Values.Contains('AI_SOP_MCP_TOKEN')
  $hasEndpoint = $Values.Contains('LEAF_SOP_MCP_URL')
  if ($hasToken -and ($Values.AI_SOP_MCP_TOKEN -ceq 'user_provided' -or
    [string]::IsNullOrWhiteSpace($Values.AI_SOP_MCP_TOKEN) -or $Values.AI_SOP_MCP_TOKEN -match '\s')) {
    throw 'PRESERVED_SOP_CREDENTIAL_INVALID'
  }
  [pscustomobject]@{
    requiredCredentialsMissing = $hasEndpoint -and -not $hasToken
    status = if ($hasToken) { 'credentials_preserved_access_policy_unconfigured' }
      elseif ($hasEndpoint) { 'configured_endpoint_credentials_missing' }
      else { 'not_configured_in_original_sources' }
    featureReady = $false
  }
}

if ($MyInvocation.InvocationName -eq '.') { return }
$stage = 'platform'
try {
  if (-not [OperatingSystem]::IsWindows()) { throw 'WINDOWS_KEY_EXPORT_REQUIRED' }
  Add-Type -AssemblyName System.Security.Cryptography.ProtectedData
  $apiPath = Join-Path $privateRoot 'api.env'
  $configPath = Join-Path $privateRoot 'librechat.yaml'
  if (-not $CheckOnly -and ([IO.File]::Exists($apiPath) -or [IO.File]::Exists($configPath))) {
    throw 'NATIVE_CONFIG_ALREADY_EXISTS'
  }

  $stage = 'preserved-source-root'
  Assert-PreservedSource $sourceRoot -Directory

  $stage = 'official-mcp-source'
  $credsPath = Join-Path $sourceRoot "secrets/$tenantId/librechat.env.temp"
  Assert-PreservedSource $credsPath
  $loginPath = 'D:\LIN_RD\LEAF\API & MCP\API\LeafLoginAPI\app_secret .txt'
  $mcpPath = 'D:\LIN_RD\LEAF\API & MCP\MCP\AI MCP\KEY.txt'
  Assert-RegularSource $mcpPath
  $mcpLines = @([IO.File]::ReadLines($mcpPath) | Where-Object { $_.Trim() })
  $urls = @($mcpLines | Where-Object { $_ -cmatch '^https?://' })
  $tokens = @($mcpLines | Where-Object { $_ -cmatch '^Bearer ' })
  if ($urls.Count -ne 1 -or $tokens.Count -ne 1) { throw 'OFFICIAL_MCP_SOURCE_INVALID' }
  $token = [regex]::Match($tokens[0], '^Bearer (?:Token )?([A-Za-z0-9._~+/-]+=*)$')
  if (-not $token.Success -or $token.Groups[1].Value -ceq 'Token') { throw 'OFFICIAL_MCP_SOURCE_INVALID' }

  $stage = 'preserved-bindings'
  $bindingsPath = Join-Path $sourceRoot "secrets/$tenantId/personal-whatsapp-bindings.json"
  Assert-PreservedSource $bindingsPath
  $bindings = Read-PreservedBindings ([IO.File]::ReadAllText($bindingsPath))
  $relocationAccepted = $false
  if (-not $CheckOnly -or $RelocationManifestPath -or $RelocationManifestSha256) {
    $stage = 'relocation-manifest'
    $bindings = Read-RelocatedBindings $bindings $RelocationManifestPath $RelocationManifestSha256
    $relocationAccepted = $true
  }
  $stage = 'preserved-credentials'
  $values = [ordered]@{
    JWT_SECRET = Read-PreservedKey 'jwt-access'
    JWT_REFRESH_SECRET = Read-PreservedKey 'jwt-refresh'
    CREDS_KEY = Read-LiteralAssignment $credsPath 'CREDS_KEY'
    CREDS_IV = Read-LiteralAssignment $credsPath 'CREDS_IV'
    LEAF_SESSION_ENCRYPTION_KEY = Read-PreservedKey 'session'
    LEAF_TENANT_ID = $tenantId
    LEAF_LOGIN_API_BASE = Read-OfficialConst $loginPath 'leaf_url'
    LEAF_LOGIN_APP_SECRET = Read-OfficialConst $loginPath 'app_secret'
    LEAF_ACCESS_MCP_URL = $urls[0]
    LEAF_ACCESS_MCP_KEY = $token.Groups[1].Value
    LEAF_WORK_MCP_URL = 'https://kpidashboard.leaf.com.my/pms/mcp/ai-tools'
    LEAF_SESSION_TTL_MS = [string](3 * 365 * 24 * 60 * 60 * 1000)
    LEAF_WHATSAPP_MAX_RECEIVERS = '8'
    LEAF_WHATSAPP_BINDINGS = ConvertTo-Json -InputObject $bindings -Depth 5 -Compress
    LEAF_WORK_ASSISTANT_TOOLS = 'true'
    LEAF_ALL_MCP_TOOLS = 'true'
    SCHEDULES_SINGLE_PROCESS = 'true'
    DEPLOYMENT_SKILLS_DIR = '/app/skill'
    DEPLOYMENT_PLUGINS_DIR = '/opt/riverchat/plugins-empty'
    DEPLOYMENT_PLUGIN_DATA_DIR = '/app/data/plugins-empty'
    OPENAI_API_KEY = Read-LiteralAssignment (Join-Path $repoRoot '.env') 'OPENAI_API_KEY'
    USE_REDIS = 'false'
    USE_REDIS_STREAMS = 'false'
    USE_REDIS_CLUSTER = 'false'
  }
  $stage = 'preserved-sop-credentials'
  Add-PreservedConfiguration $values @($credsPath, (Join-Path $repoRoot '.env'))
  $sopState = Get-PreservedSopState $values
  $sopMissing = $sopState.requiredCredentialsMissing
  if ($sopMissing -and -not $CheckOnly) { throw 'PRESERVED_SOP_CREDENTIAL_MISSING' }
  if ($values.CREDS_KEY -cnotmatch '^[a-fA-F0-9]{64}$' -or $values.CREDS_IV -cnotmatch '^[a-fA-F0-9]{32}$' -or
    $values.OPENAI_API_KEY -ceq 'user_provided' -or $values.OPENAI_API_KEY -match '[\s$`"''\\]') {
    throw 'PRESERVED_PROVIDER_OR_CREDENTIAL_INVALID'
  }
  $stage = 'literal-environment'
  $envBytes = [Text.Encoding]::UTF8.GetBytes((ConvertTo-LiteralEnv $values))
  $stage = 'native-yaml'
  $yamlSource = Join-Path $sourceRoot 'librechat-g1b2.yaml'
  Assert-PreservedSource $yamlSource
  $yamlBytes = [IO.File]::ReadAllBytes($yamlSource)
  if ([Text.Encoding]::UTF8.GetString($yamlBytes) -match '\.codex-temp|(?<![A-Za-z0-9])[A-Za-z]:[\\/]') {
    throw 'NATIVE_YAML_HOST_PATH_PRESENT'
  }
  if (-not $CheckOnly) {
    $stage = 'private-publication'
    Publish-PrivateConfiguration $privateRoot $envBytes $yamlBytes
  }
  [pscustomobject]@{
    configuration_sources_verified = $false
    preserved_sources_parsed = $true
    preserved_source_acl_verified = $true
    # Source parsing does not attest source ownership or ACLs.
    source_acl_verified = $false
    output_acl_verified = -not [bool]$CheckOnly
    relocation_manifest_accepted = $relocationAccepted
    relocation_target_files_verified = $relocationAccepted
    required_sop_credentials_missing = $sopMissing
    sop_configuration_status = $sopState.status
    sop_feature_ready = $sopState.featureReady
    # Only the private API/YAML pair was published; not release/DB/live readiness.
    native_configuration_ready = -not [bool]$CheckOnly
    readiness_scope = 'private_api_and_yaml_publication_only'
    private_api_config_written = -not [bool]$CheckOnly
    keys_generated = $false; database_changed = $false
    whatsapp_paths_mapped = $relocationAccepted
    whatsapp_external_session_verified = $false; deployment_verified = $false
    operator_bindings_preserved = $bindings.Count
  } | ConvertTo-Json -Compress
} catch {
  $safeError = if ($_.Exception.Message -cmatch '^[A-Z][A-Z0-9_]{0,127}$') {
    $_.Exception.Message
  } else { 'NATIVE_CONFIG_PREPARATION_FAILED' }
  [pscustomobject]@{
    configuration_sources_verified = $false; deployment_verified = $false
    error_code = $safeError
    failed_stage = $stage
  } | ConvertTo-Json -Compress
  exit 1
} finally {
  if ($null -ne $envBytes) { [Array]::Clear($envBytes, 0, $envBytes.Length) }
  if ($null -ne $values) { $values.Clear() }
}
