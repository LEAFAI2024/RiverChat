[CmdletBinding()]
param([switch]$CheckOnly)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$sourceRoot = Join-Path $repoRoot '.codex-temp/leaf-login-foundation-acceptance-20260929/launch'
$tenantId = 'leaf-g1b2-v2-20260929'
$privateRoot = Join-Path $repoRoot 'infrastructure/runtime/private'

function Assert-RegularSource([string]$Path) {
  if (-not [IO.File]::Exists($Path)) { throw 'PRESERVED_SOURCE_MISSING' }
  $current = Get-Item -LiteralPath $Path -Force
  while ($null -ne $current) {
    if ($current.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'SOURCE_REPARSE_DENIED' }
    $current = if ($current -is [IO.FileInfo]) { $current.Directory } else { $current.Parent }
  }
}

function Read-PreservedKey([string]$Purpose) {
  $path = Join-Path $sourceRoot "secrets/$tenantId/$Purpose-key.dpapi"
  Assert-RegularSource $path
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
  $pattern = 'const\s+' + [regex]::Escape($Name) + '\s*=\s*["'']([^"'']+)["'']'
  $found = @([IO.File]::ReadLines($Path) | ForEach-Object {
    $match = [regex]::Match($_, $pattern)
    if ($match.Success) { $match.Groups[1].Value }
  })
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

if ($MyInvocation.InvocationName -eq '.') { return }
$stage = 'platform'
try {
  if (-not [OperatingSystem]::IsWindows()) { throw 'WINDOWS_KEY_EXPORT_REQUIRED' }
  Add-Type -AssemblyName System.Security.Cryptography.ProtectedData
  $apiPath = Join-Path $privateRoot 'api.env'
  $configPath = Join-Path $privateRoot 'librechat.yaml'
  if ([IO.File]::Exists($apiPath) -or [IO.File]::Exists($configPath)) { throw 'NATIVE_CONFIG_ALREADY_EXISTS' }

  $stage = 'official-mcp-source'
  $credsPath = Join-Path $sourceRoot "secrets/$tenantId/librechat.env.temp"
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
  Assert-RegularSource $bindingsPath
  $bindings = Read-PreservedBindings ([IO.File]::ReadAllText($bindingsPath))
  $targetBindings = @()
  $accountIds = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  foreach ($binding in $bindings) {
    if ($binding.tenantId -cne $tenantId -or
      $binding.accountId -cnotmatch '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' -or
      [string]::IsNullOrWhiteSpace($binding.riverUserId) -or
      [string]::IsNullOrWhiteSpace($binding.label) -or
      [string]::IsNullOrWhiteSpace($binding.timeZone) -or
      -not [IO.Path]::IsPathRooted($binding.storePath) -or
      -not $accountIds.Add($binding.accountId)) { throw 'PRESERVED_BINDING_INVALID' }
    $targetBindings += [ordered]@{
      tenantId = $binding.tenantId; riverUserId = $binding.riverUserId
      accountId = $binding.accountId; label = $binding.label
      storePath = '/app/data/whatsapp/' + $binding.accountId; timeZone = $binding.timeZone
    }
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
    LEAF_SESSION_TTL_MS = '604800000'
    LEAF_WHATSAPP_MAX_RECEIVERS = '8'
    LEAF_WHATSAPP_BINDINGS = ConvertTo-Json -InputObject $targetBindings -Depth 5 -Compress
    LEAF_WORK_ASSISTANT_TOOLS = 'true'
    LEAF_ALL_MCP_TOOLS = 'true'
    SCHEDULES_SINGLE_PROCESS = 'true'
    DEPLOYMENT_SKILLS_DIR = '/app/skill'
    OPENAI_API_KEY = Read-LiteralAssignment (Join-Path $repoRoot '.env') 'OPENAI_API_KEY'
    USE_REDIS = 'false'
    USE_REDIS_STREAMS = 'false'
    USE_REDIS_CLUSTER = 'false'
  }
  if ($values.CREDS_KEY -cnotmatch '^[a-fA-F0-9]{64}$' -or $values.CREDS_IV -cnotmatch '^[a-fA-F0-9]{32}$' -or
    $values.OPENAI_API_KEY -ceq 'user_provided' -or $values.OPENAI_API_KEY -match '[\s$`"''\\]') {
    throw 'PRESERVED_PROVIDER_OR_CREDENTIAL_INVALID'
  }
  $stage = 'literal-environment'
  $envBytes = [Text.Encoding]::UTF8.GetBytes((ConvertTo-LiteralEnv $values))
  $stage = 'native-yaml'
  $yamlSource = Join-Path $sourceRoot 'librechat-g1b2.yaml'
  Assert-RegularSource $yamlSource
  $yamlBytes = [IO.File]::ReadAllBytes($yamlSource)
  if ([Text.Encoding]::UTF8.GetString($yamlBytes) -match '\.codex-temp|(?<![A-Za-z0-9])[A-Za-z]:[\\/]') {
    throw 'NATIVE_YAML_HOST_PATH_PRESENT'
  }
  if (-not $CheckOnly) {
    $stage = 'verified-relocation-and-private-publication'
    throw 'WHATSAPP_RELOCATION_AND_ATOMIC_PUBLICATION_UNVERIFIED'
  }
  [pscustomobject]@{
    configuration_sources_verified = $true
    native_configuration_ready = $false
    private_api_config_written = -not [bool]$CheckOnly
    keys_generated = $false; database_changed = $false
    whatsapp_paths_migrated = $false; deployment_verified = $false
    operator_bindings_preserved = $targetBindings.Count
  } | ConvertTo-Json -Compress
} catch {
  [pscustomobject]@{
    configuration_sources_verified = $false; deployment_verified = $false
    error_code = if ($stage -ceq 'verified-relocation-and-private-publication') {
      'WHATSAPP_RELOCATION_AND_ATOMIC_PUBLICATION_UNVERIFIED'
    } else { 'NATIVE_CONFIG_PREPARATION_FAILED' }
    failed_stage = $stage
  } | ConvertTo-Json -Compress
  exit 1
} finally {
  if ($null -ne $envBytes) { [Array]::Clear($envBytes, 0, $envBytes.Length) }
  if ($null -ne $values) { $values.Clear() }
}
