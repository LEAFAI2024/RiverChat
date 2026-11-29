[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$BaseComposePath,
  [Parameter(Mandatory = $true)]
  [string]$RepositoryRoot,
  [string]$SessionConfigPath
)

$ErrorActionPreference = 'Stop'

function Assert-Contract([bool]$Condition, [string]$Code) {
  if (-not $Condition) {
    throw $Code
  }
}

function Normalize-Path([string]$Path) {
  return [System.IO.Path]::GetFullPath($Path).TrimEnd('\', '/')
}

function Read-RenderedCompose([string[]]$Arguments) {
  $rendered = @(& docker @Arguments 2>$null)
  if ($LASTEXITCODE -ne 0) {
    throw 'ROUNDCUBE_COMPOSE_RENDER_FAILED'
  }
  try {
    return ($rendered -join "`n") | ConvertFrom-Json
  } catch {
    throw 'ROUNDCUBE_COMPOSE_RENDER_INVALID'
  }
}

$BaseComposePath = Normalize-Path $BaseComposePath
$RepositoryRoot = Normalize-Path $RepositoryRoot
if (-not $SessionConfigPath) {
  $SessionConfigPath = Join-Path $RepositoryRoot 'integrations/roundcube/session-persistence/riverchat-session.php'
}
$SessionConfigPath = Normalize-Path $SessionConfigPath
$composeOverride = Join-Path $RepositoryRoot 'integrations/roundcube/compose.email.yaml'
$expectedDockerfile = 'Dockerfile'
$expectedBuildContext = Normalize-Path (Join-Path $RepositoryRoot 'integrations/roundcube')
$dockerfilePath = Join-Path $expectedBuildContext $expectedDockerfile
$expectedPlugins = 'archive,zipdownload,riverchat_session,riverchat_filex_attachment,riverchat_signin,riverchat_identity,riverchat_draft,riverchat_send'

Assert-Contract (Test-Path -LiteralPath $BaseComposePath -PathType Leaf) 'ROUNDCUBE_COMPOSE_BASE_MISSING'
Assert-Contract (Test-Path -LiteralPath $composeOverride -PathType Leaf) 'ROUNDCUBE_COMPOSE_OVERRIDE_MISSING'
Assert-Contract (Test-Path -LiteralPath $SessionConfigPath -PathType Leaf) 'ROUNDCUBE_SESSION_CONFIG_SOURCE_MISSING'
Assert-Contract (Test-Path -LiteralPath $dockerfilePath -PathType Leaf) 'ROUNDCUBE_DOCKERFILE_MISSING'

$previousRepository = $env:RIVERCHAT_LIBRECHAT_REPO
$previousSessionConfig = $env:RIVERCHAT_ROUNDCUBE_SESSION_CONFIG_SOURCE
$previousSessionLifetime = $env:ROUNDCUBE_SESSION_LIFETIME_MINUTES
$previousSignInBridgeKey = $env:LEAF_EMAIL_SIGNIN_BRIDGE_KEY
$previousDraftBridgeUrl = $env:ROUNDCUBE_RIVERCHAT_DRAFT_BRIDGE_URL
$previousSendBridgeUrl = $env:ROUNDCUBE_RIVERCHAT_SEND_BRIDGE_URL
$testDraftBridgeUrl = 'https://example.test/api/auth/leaf/email/private/drafts/redeem'
$testSendBridgeUrl = 'https://example.test/api/auth/leaf/email/private/send/redeem'
$testSignInBridgeKey = 'A'.PadRight(43, 'A')
try {
  $env:RIVERCHAT_LIBRECHAT_REPO = $RepositoryRoot
  $env:RIVERCHAT_ROUNDCUBE_SESSION_CONFIG_SOURCE = $SessionConfigPath
  $env:ROUNDCUBE_SESSION_LIFETIME_MINUTES = '1576800'
  $env:LEAF_EMAIL_SIGNIN_BRIDGE_KEY = $testSignInBridgeKey
  $env:ROUNDCUBE_RIVERCHAT_DRAFT_BRIDGE_URL = $testDraftBridgeUrl
  $env:ROUNDCUBE_RIVERCHAT_SEND_BRIDGE_URL = $testSendBridgeUrl
  $baseConfig = Read-RenderedCompose @('compose', '-f', $BaseComposePath, 'config', '--format', 'json')
  $config = Read-RenderedCompose @('compose', '-f', $BaseComposePath, '-f', $composeOverride, 'config', '--format', 'json')
} finally {
  $env:RIVERCHAT_LIBRECHAT_REPO = $previousRepository
  $env:RIVERCHAT_ROUNDCUBE_SESSION_CONFIG_SOURCE = $previousSessionConfig
  $env:ROUNDCUBE_SESSION_LIFETIME_MINUTES = $previousSessionLifetime
  $env:LEAF_EMAIL_SIGNIN_BRIDGE_KEY = $previousSignInBridgeKey
  $env:ROUNDCUBE_RIVERCHAT_DRAFT_BRIDGE_URL = $previousDraftBridgeUrl
  $env:ROUNDCUBE_RIVERCHAT_SEND_BRIDGE_URL = $previousSendBridgeUrl
}

$service = $config.services.roundcube
$baseService = $baseConfig.services.roundcube
Assert-Contract ($null -ne $service) 'ROUNDCUBE_SERVICE_MISSING'
Assert-Contract ($null -ne $baseService) 'ROUNDCUBE_BASE_SERVICE_MISSING'
Assert-Contract ($service.image -eq 'leaf-roundcube:riverchat-email') 'ROUNDCUBE_IMAGE_TAG_MISMATCH'
Assert-Contract ($service.build.dockerfile -eq $expectedDockerfile) 'ROUNDCUBE_DOCKERFILE_MISMATCH'
Assert-Contract ((Normalize-Path $service.build.context) -eq $expectedBuildContext) 'ROUNDCUBE_BUILD_CONTEXT_MISMATCH'
$copySources = @(
  foreach ($copy in Get-Content -LiteralPath $dockerfilePath) {
    if ($copy -match '^\s*COPY(?:\s+--[^\s]+)*\s+(\S+)\s+\S+\s*$') {
      $Matches[1]
    } elseif ($copy -match '^\s*COPY\s+') {
      throw 'ROUNDCUBE_DOCKERFILE_COPY_UNSUPPORTED'
    }
  }
)
Assert-Contract ($copySources.Count -gt 0) 'ROUNDCUBE_DOCKERFILE_COPY_MISSING'
Assert-Contract ($copySources -contains 'riverchat_draft/riverchat_draft.php') 'ROUNDCUBE_DRAFT_PLUGIN_SOURCE_MISSING'
Assert-Contract ($copySources -contains 'riverchat_send/riverchat_send.php') 'ROUNDCUBE_SEND_PLUGIN_SOURCE_MISSING'
Assert-Contract ($copySources -contains 'riverchat_session') 'ROUNDCUBE_FILEX_ATTACHMENT_PLUGIN_SOURCE_MISSING'
foreach ($copySourceRelative in $copySources) {
  Assert-Contract (Test-Path -LiteralPath (Join-Path $service.build.context $copySourceRelative)) `
    ('ROUNDCUBE_BUILD_SOURCE_MISSING:' + $copySourceRelative)
}
Assert-Contract ($service.environment.ROUNDCUBEMAIL_PLUGINS -eq $expectedPlugins) 'ROUNDCUBE_PLUGIN_OVERRIDE_MISMATCH'
Assert-Contract ($service.environment.ROUNDCUBE_SESSION_LIFETIME_MINUTES -eq '1576800') 'ROUNDCUBE_SESSION_LIFETIME_DEFAULT_MISMATCH'
Assert-Contract ($service.environment.ROUNDCUBE_RIVERCHAT_DRAFT_BRIDGE_URL -eq $testDraftBridgeUrl) 'ROUNDCUBE_DRAFT_BRIDGE_URL_MISMATCH'
Assert-Contract ($service.environment.ROUNDCUBE_RIVERCHAT_SEND_BRIDGE_URL -eq $testSendBridgeUrl) 'ROUNDCUBE_SEND_BRIDGE_URL_MISMATCH'
Assert-Contract ($service.restart -eq $baseService.restart) 'ROUNDCUBE_RESTART_POLICY_CHANGED'
Assert-Contract ((ConvertTo-Json -InputObject $service.ports -Depth 10 -Compress) -eq
  (ConvertTo-Json -InputObject $baseService.ports -Depth 10 -Compress)) 'ROUNDCUBE_PORTS_CHANGED'
foreach ($environmentName in @(
  'ROUNDCUBEMAIL_DB_TYPE',
  'ROUNDCUBEMAIL_SKIN',
  'ROUNDCUBE_RIVERCHAT_PARENT_ORIGINS',
  'ROUNDCUBE_RIVERCHAT_ORIGIN'
)) {
  $baseValue = $baseService.environment.$environmentName
  Assert-Contract ($null -ne $baseValue) ('ROUNDCUBE_BASE_ENVIRONMENT_MISSING:' + $environmentName)
  Assert-Contract ($service.environment.$environmentName -eq $baseValue) ('ROUNDCUBE_ENVIRONMENT_CHANGED:' + $environmentName)
}
Assert-Contract ($service.environment.ROUNDCUBE_RIVERCHAT_SIGNIN_BRIDGE_KEY -eq $testSignInBridgeKey) 'ROUNDCUBE_SIGNIN_BRIDGE_KEY_NOT_REQUIRED'

$configDirectorySource = Normalize-Path (Join-Path (Split-Path -Parent $BaseComposePath) 'config')
$directoryMount = @($service.volumes | Where-Object {
  $_.target -eq '/var/roundcube/config' -and $_.type -eq 'bind'
}) | Select-Object -First 1
Assert-Contract ($null -ne $directoryMount) 'ROUNDCUBE_PERSISTENT_CONFIG_MOUNT_MISSING'
Assert-Contract ($directoryMount.read_only -eq $true) 'ROUNDCUBE_PERSISTENT_CONFIG_MOUNT_NOT_READONLY'
Assert-Contract ((Normalize-Path $directoryMount.source) -eq $configDirectorySource) 'ROUNDCUBE_PERSISTENT_CONFIG_SOURCE_CHANGED'

$sessionMount = @($service.volumes | Where-Object {
  $_.target -eq '/var/roundcube/config/riverchat-session.php' -and $_.type -eq 'bind'
}) | Select-Object -First 1
Assert-Contract ($null -ne $sessionMount) 'ROUNDCUBE_SESSION_CONFIG_MOUNT_MISSING'
Assert-Contract ($sessionMount.read_only -eq $true) 'ROUNDCUBE_SESSION_CONFIG_MOUNT_NOT_READONLY'
Assert-Contract ((Normalize-Path $sessionMount.source) -eq $SessionConfigPath) 'ROUNDCUBE_SESSION_CONFIG_SOURCE_CHANGED'

$configVolume = @($service.volumes | Where-Object {
  $_.target -eq '/var/www/html/config' -and $_.type -eq 'volume'
}) | Select-Object -First 1
$databaseVolume = @($service.volumes | Where-Object {
  $_.target -eq '/var/roundcube/db' -and $_.type -eq 'volume'
}) | Select-Object -First 1
Assert-Contract ($null -ne $configVolume) 'ROUNDCUBE_APP_CONFIG_VOLUME_MISSING'
Assert-Contract ($null -ne $databaseVolume) 'ROUNDCUBE_DATABASE_VOLUME_MISSING'
foreach ($target in @('/var/www/html/config', '/var/roundcube/db', '/var/roundcube/config')) {
  $baseMount = @($baseService.volumes | Where-Object { $_.target -eq $target }) | Select-Object -First 1
  $mergedMount = @($service.volumes | Where-Object { $_.target -eq $target }) | Select-Object -First 1
  Assert-Contract ($null -ne $baseMount -and $null -ne $mergedMount) ('ROUNDCUBE_BASE_MOUNT_MISSING:' + $target)
  Assert-Contract ($mergedMount.type -eq $baseMount.type -and
    $mergedMount.source -eq $baseMount.source -and
    $mergedMount.read_only -eq $baseMount.read_only) ('ROUNDCUBE_BASE_MOUNT_CHANGED:' + $target)
}

Write-Output ("Roundcube Compose contract passed: Email plugin/session enabled; {0} Dockerfile COPY sources present. Existing service settings retained. No container was started or changed." -f $copySources.Count)
