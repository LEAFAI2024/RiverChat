[CmdletBinding()]
param(
  [string]$BaseComposePath = 'D:\LIN_RD\LEAF\LEAF MAIL Roundcube\compose.yaml',
  [string]$RepositoryRoot = (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))
)

$ErrorActionPreference = 'Stop'
$RepositoryRoot = [System.IO.Path]::GetFullPath($RepositoryRoot)
$override = Join-Path $RepositoryRoot 'integrations/roundcube/compose.filex-candidate.yaml'
$expectedImage = 'leaf-roundcube:riverchat-email-filex-d0809a3911'
$expectedPlugins = 'archive,zipdownload,riverchat_session,riverchat_filex_attachment,riverchat_signin,riverchat_identity,riverchat_draft,riverchat_send'

if (-not (Test-Path -LiteralPath $BaseComposePath -PathType Leaf)) { throw 'ROUNDCUBE_COMPOSE_BASE_MISSING' }
if (-not (Test-Path -LiteralPath $override -PathType Leaf)) { throw 'ROUNDCUBE_FILEX_OVERRIDE_MISSING' }

$previousRepo = $env:RIVERCHAT_LIBRECHAT_REPO
$previousSessionConfig = $env:RIVERCHAT_ROUNDCUBE_SESSION_CONFIG_SOURCE
$previousBridgeKey = $env:LEAF_EMAIL_SIGNIN_BRIDGE_KEY
$env:RIVERCHAT_LIBRECHAT_REPO = $RepositoryRoot
$env:RIVERCHAT_ROUNDCUBE_SESSION_CONFIG_SOURCE = Join-Path $RepositoryRoot 'integrations/roundcube/session-persistence/riverchat-session.php'
$env:LEAF_EMAIL_SIGNIN_BRIDGE_KEY = 'A'.PadRight(43, 'A')
try {
  $rendered = @(& docker compose -f $BaseComposePath -f $override config --format json 2>$null)
  if ($LASTEXITCODE -ne 0) { throw 'ROUNDCUBE_COMPOSE_RENDER_FAILED' }
  $config = ($rendered -join "`n") | ConvertFrom-Json
} finally {
  $env:RIVERCHAT_LIBRECHAT_REPO = $previousRepo
  $env:RIVERCHAT_ROUNDCUBE_SESSION_CONFIG_SOURCE = $previousSessionConfig
  $env:LEAF_EMAIL_SIGNIN_BRIDGE_KEY = $previousBridgeKey
}

$service = $config.services.roundcube
if ($service.image -ne $expectedImage) { throw 'ROUNDCUBE_FILEX_IMAGE_MISMATCH' }
if ($service.environment.ROUNDCUBEMAIL_PLUGINS -ne $expectedPlugins) { throw 'ROUNDCUBE_FILEX_PLUGIN_LIST_MISMATCH' }
if ($service.ports.Count -ne 1 -or $service.ports[0].published -ne '33095') { throw 'ROUNDCUBE_FILEX_PORT_CHANGED' }
foreach ($target in @('/var/www/html/config', '/var/roundcube/db', '/var/roundcube/config', '/var/roundcube/config/riverchat-session.php')) {
  if (@($service.volumes | Where-Object { $_.target -eq $target }).Count -ne 1) {
    throw ('ROUNDCUBE_FILEX_VOLUME_MISSING:' + $target)
  }
}
if (@($service.volumes | Where-Object { $_.target -eq '/var/www/html/config' -and $_.type -eq 'volume' }).Count -ne 1) {
  throw 'ROUNDCUBE_FILEX_CONFIG_VOLUME_CHANGED'
}
if (@($service.volumes | Where-Object { $_.target -eq '/var/roundcube/db' -and $_.type -eq 'volume' }).Count -ne 1) {
  throw 'ROUNDCUBE_FILEX_DATABASE_VOLUME_CHANGED'
}
Write-Output 'Roundcube FileX compose contract passed. Existing ports, config/database volumes, callback service, and plugin list retained. No containers changed.'
