[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$TlsDirectory,
  [Parameter(Mandatory = $true)]
  [string]$RoundcubeImage,
  [Parameter(Mandatory = $true)]
  [string]$ProxyImage
)

$ErrorActionPreference = 'Stop'
foreach ($image in @($RoundcubeImage, $ProxyImage)) {
  if ($image -notmatch '^sha256:[a-f0-9]{64}$') { throw 'CALLBACK_TEST_IMAGE_MUST_BE_PINNED' }
}
$tls = (Resolve-Path -LiteralPath $TlsDirectory).Path
$plugins = Split-Path -Parent $PSScriptRoot
$repository = Split-Path -Parent (Split-Path -Parent $plugins)
$runtimeCompose = Get-Content -Raw -LiteralPath (Join-Path $repository 'infrastructure/runtime/compose.yaml')
$proxyConfig = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'nginx.conf')
if ($runtimeCompose -notmatch "PORT: '33080'" -or
    ([regex]::Matches($proxyConfig, 'proxy_pass http://api:33080;')).Count -ne 2) {
  throw 'CALLBACK_FORMAL_API_PORT_MISMATCH'
}
$job = 'leaf-email-callback-' + [Guid]::NewGuid().ToString('N').Substring(0, 12)
$backend = "$job-api"
$proxy = "$job-tls"
$backendCreated = $false
$proxyCreated = $false
function Invoke-CheckedDocker([string[]]$DockerArguments) {
  & docker @DockerArguments
  if ($LASTEXITCODE -ne 0) { throw 'CALLBACK_DOCKER_TEST_FAILED' }
}

try {
  Invoke-CheckedDocker @(
    'run', '--pull', 'never', '--detach', '--name', $backend,
    '--network', 'none', '--add-host', 'api:127.0.0.1', '--add-host', 'email-callback:127.0.0.1',
    '--mount', "type=bind,source=$PSScriptRoot,target=/tests,readonly",
    '--mount', "type=bind,source=$plugins,target=/plugins,readonly",
    '--mount', "type=bind,source=$tls/ca.crt,target=/run/leaf-email-callback/ca.crt,readonly",
    '--entrypoint', 'sh', $RoundcubeImage, '-c',
    'sh /tests/trust.sh && exec php -S 0.0.0.0:33080 /tests/test-backend.php'
  )
  $backendCreated = $true
  Invoke-CheckedDocker @(
    'run', '--pull', 'never', '--detach', '--name', $proxy,
    '--network', "container:$backend",
    '--mount', "type=bind,source=$PSScriptRoot/nginx.conf,target=/etc/nginx/nginx.conf,readonly",
    '--mount', "type=bind,source=$tls/tls.crt,target=/run/leaf-email-callback/tls.crt,readonly",
    '--mount', "type=bind,source=$tls/tls.key,target=/run/leaf-email-callback/tls.key,readonly",
    '--read-only', '--tmpfs', '/var/cache/nginx', '--tmpfs', '/var/run',
    '--entrypoint', 'nginx', $ProxyImage, '-g', 'daemon off;'
  )
  $proxyCreated = $true
  Invoke-CheckedDocker @('exec', $backend, 'php', '/tests/test.php')
  Invoke-CheckedDocker @(
    'run', '--pull', 'never', '--rm', '--network', "container:$backend",
    '--mount', "type=bind,source=$PSScriptRoot,target=/tests,readonly",
    '--entrypoint', 'php', $RoundcubeImage, '/tests/test.php', 'untrusted'
  )
} finally {
  if ($proxyCreated) { & docker rm --force $proxy | Out-Null }
  if ($backendCreated) { & docker rm --force $backend | Out-Null }
  foreach ($container in @($proxy, $backend)) {
    & docker container inspect $container 2>$null | Out-Null
    if ($LASTEXITCODE -eq 0) { throw 'CALLBACK_TEST_CONTAINER_CLEANUP_FAILED' }
  }
}
Write-Output 'Callback TLS test passed; containers and isolated network namespace removed; no host ports or real mail used.'
