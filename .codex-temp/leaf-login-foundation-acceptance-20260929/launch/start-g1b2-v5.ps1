param([switch]$CheckOnly)

$ErrorActionPreference = 'Stop'

$launchRoot = $PSScriptRoot
$repo = (Resolve-Path (Join-Path $launchRoot '..\..\..')).Path
$candidate = Join-Path $repo '.codex-temp\leaf-whatsapp-completion-backend-v7-20261008\index.cjs'
$candidateHash = '50B4477D8694E3259383ECA73EAA5AA993533ABEA26CFEBD6497CE119181AD2E'
$candidateQcStatus = 'TARGETED_TESTS_PASSED'
$resolver = Join-Path $repo '.codex-temp\leaf-whatsapp-completion-backend-v7-20261008\resolve-runtime.cjs'
$resolverHash = 'D3B3EA8B50EBAF3957C227DA69DEEB0E8D46DDE8A8BAD19130F93248A72995AA'
$ownershipHelper = Join-Path $repo '.codex-temp\leaf-personal-whatsapp-runtime-20261006-v2\ownership.ps1'
$ownershipHelperHash = '8827A6C8F99C4694F8FBE7970301DDEFC512B8FD443AC6058C2E6B7B6385246F'
$whatsAppExecutable = Join-Path $repo '.codex-temp\leaf-personal-whatsapp-wacli-v0.20.0\bin\wacli.exe'
$whatsAppExecutableHash = '03E1ED5F03067ED314966E6F1FA782F1B6F4581D0FEA4B722E1585872306CFFB'
$whatsAppStoreRoot = Join-Path $repo '.codex-temp\wa'
$whatsAppUploadRoot = Join-Path $repo '.codex-temp\wa-uploads-actions-20261007'
$uploadRootHelper = Join-Path $repo '.codex-temp\leaf-whatsapp-actions-runtime-20261007\upload-root.ps1'
$uploadRootHelperHash = '87A59B0ACD671D0AD11A6D444010DE666A4BBC8099B0661E0305DB72520980FC'
if ((Get-FileHash -LiteralPath $uploadRootHelper).Hash -cne $uploadRootHelperHash) { throw 'LEAF_UPLOAD_ROOT_HELPER_PIN_MISMATCH' }
. $uploadRootHelper
Assert-LeafPrivateWhatsAppUploadRoot $whatsAppUploadRoot
$personalBindingsHelper = Join-Path $repo '.codex-temp\leaf-personal-whatsapp-runtime-20261006-v1\bindings.ps1'
$personalBindingsHelperHash = '675460E4F58DECBD4355760B11B8767CF64B91C0E071A40BA452F3F2B5B7CF2D'
$personalBindingsValidator = Join-Path $repo '.codex-temp\leaf-personal-whatsapp-runtime-20261006-v1\validate-bindings.cjs'
$personalBindingsValidatorHash = '11555B9689F7929276143E363F66A873F3D00706C78F12D381BFA047A3C00468'
$personalBindingsPath = Join-Path $launchRoot 'secrets\leaf-g1b2-v2-20260929\personal-whatsapp-bindings.json'
$backendScript = Join-Path $launchRoot 'run-backend-g1b2.ps1'
$frontendScript = Join-Path $launchRoot 'run-frontend-g1b2.ps1'
$frontendConfig = Join-Path $repo '.codex-temp\leaf-workorder-tasklinks-frontend-v12-20261008\vite.candidate.mjs'
$frontendDist = Join-Path $repo '.codex-temp\leaf-workorder-tasklinks-frontend-v12-20261008\frontend-dist'
. (Join-Path $launchRoot 'frontend-assets.ps1')
$frontendBuild = Get-LeafFrontendBuild $frontendDist
$frontendConfigHash = (Get-FileHash -LiteralPath $frontendConfig -Algorithm SHA256).Hash
$serverEntry = Join-Path $repo 'api\server\index.js'
$viteEntry = Join-Path $repo 'node_modules\vite\bin\vite.js'
$configPath = Join-Path $launchRoot 'librechat-g1b2.yaml'
$sessionSecretHelper = Join-Path $launchRoot 'session-secret.ps1'
$backendOut = Join-Path $launchRoot 'backend-v6.stdout.log'
$backendErr = Join-Path $launchRoot 'backend-v6.stderr.log'
$frontendOut = Join-Path $launchRoot 'frontend-v6.stdout.log'
$frontendErr = Join-Path $launchRoot 'frontend-v6.stderr.log'
$manifestPath = Join-Path $launchRoot 'process-manifest-v6.json'

if ($candidateHash -cnotmatch '^[A-F0-9]{64}$') { throw 'LEAF_PERSONAL_V2_NOT_READY_PARENT_FINAL_HASHES' }
foreach ($pin in @(
  @{ path = $ownershipHelper; hash = $ownershipHelperHash },
  @{ path = $whatsAppExecutable; hash = $whatsAppExecutableHash }
)) {
  if (-not (Test-Path -LiteralPath $pin.path -PathType Leaf) -or
      (Get-Item -LiteralPath $pin.path).Attributes -band [IO.FileAttributes]::ReparsePoint -or
      (Get-FileHash -LiteralPath $pin.path -Algorithm SHA256).Hash -cne $pin.hash) {
    throw 'LEAF_PERSONAL_V2_RUNTIME_PIN_MISMATCH'
  }
}
. $ownershipHelper
foreach ($path in @($candidate, $resolver, $backendScript, $frontendScript, $frontendConfig, $serverEntry, $viteEntry, $configPath, $sessionSecretHelper)) {
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "MISSING_TASK_ASSET:$path" }
}
if ((Get-FileHash -LiteralPath $candidate -Algorithm SHA256).Hash -cne $candidateHash) {
  throw 'TASK_API_CANDIDATE_HASH_MISMATCH'
}
if ((Get-FileHash -LiteralPath $resolver -Algorithm SHA256).Hash -cne $resolverHash) {
  throw 'TASK_RUNTIME_RESOLVER_HASH_MISMATCH'
}
if ((Get-FileHash -LiteralPath $personalBindingsHelper -Algorithm SHA256).Hash -cne $personalBindingsHelperHash) {
  throw 'LEAF_PERSONAL_BINDINGS_HELPER_HASH_MISMATCH'
}
if ((Get-FileHash -LiteralPath $personalBindingsValidator -Algorithm SHA256).Hash -cne $personalBindingsValidatorHash) {
  throw 'LEAF_PERSONAL_BINDINGS_VALIDATOR_HASH_MISMATCH'
}
& node.exe -r $resolver -e 'require.resolve("@librechat/api")' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'LEAF_PERSONAL_V2_RESOLVER_PREFLIGHT_FAILED' }
if ($CheckOnly) {
  . $personalBindingsHelper
  [void](Get-LeafPersonalWhatsAppBindings -Path $personalBindingsPath -TenantId 'leaf-g1b2-v2-20260929')
  Write-Output "LEAF_PERSONAL_V2_CANDIDATE_CHECK_PASSED_NOT_STARTED;QC=$candidateQcStatus"
  return
}
if ($candidateQcStatus -cne 'TARGETED_TESTS_PASSED') { throw 'LEAF_CANDIDATE_TEST_STATUS_INVALID' }
if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { throw 'MISSING_V5_PROCESS_MANIFEST' }
$priorManifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
if ($priorManifest.status -eq 'running') { throw 'V5_LAUNCH_ALREADY_REGISTERED' }
if ($priorManifest.status -notin @('prepared', 'stopped')) { throw 'V5_MANIFEST_STATUS_INVALID' }
if ($priorManifest.status -eq 'prepared' -and
    ([string]$priorManifest.candidate -cne $candidate -or
    [string]$priorManifest.candidateSha256 -cne $candidateHash -or
    [string]$priorManifest.resolver -cne $resolver -or
    [string]$priorManifest.resolverSha256 -cne $resolverHash -or
    [string]$priorManifest.frontendConfig -cne $frontendConfig)) {
  throw 'V5_MANIFEST_CANDIDATE_MISMATCH'
}

foreach ($port in @(33080, 33090)) {
  if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) { throw "PORT_BUSY:$port" }
}

function Get-TaskContainerState([string]$name, [int]$hostPort) {
  $stateOutput = & docker inspect --format '{{.State.Status}}' $name 2>$null
  if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace([string]$stateOutput)) {
    throw "TASK_OWNED_CONTAINER_NOT_FOUND:$name"
  }
  $bindingsOutput = & docker inspect --format '{{json .HostConfig.PortBindings}}' $name 2>$null
  if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace([string]$bindingsOutput)) {
    throw "TASK_CONTAINER_PORT_BINDINGS_UNVERIFIED:$name"
  }
  try { $bindings = $bindingsOutput | ConvertFrom-Json } catch { throw "TASK_CONTAINER_PORT_BINDINGS_INVALID:$name" }
  $mappedPorts = @(
    $bindings.PSObject.Properties | ForEach-Object { $_.Value } |
      Where-Object { $null -ne $_ } | ForEach-Object { $_ } |
      Where-Object { $null -ne $_ } | ForEach-Object { [string]$_.HostPort }
  )
  if ($mappedPorts -notcontains [string]$hostPort) { throw "TASK_CONTAINER_PORT_MISMATCH:$name`:$hostPort" }
  return ([string]$stateOutput).Trim()
}

function Wait-TaskPort([int]$port) {
  $deadline = (Get-Date).AddSeconds(60)
  do {
    if (Test-NetConnection -ComputerName '127.0.0.1' -Port $port -InformationLevel Quiet -WarningAction SilentlyContinue) {
      return
    }
    Start-Sleep -Milliseconds 500
  } while ((Get-Date) -lt $deadline)
  throw "TASK_DATABASE_PORT_UNAVAILABLE:$port"
}

function Wait-TaskDatabaseReady([string]$name) {
  $deadline = (Get-Date).AddSeconds(60)
  do {
    if ($name -ceq 'leaf-login-g1a-pg-20260929') {
      $result = & docker exec $name pg_isready -U leaf_test -d leaf_app_g1b2_v2_20260929 2>$null
      if ($LASTEXITCODE -eq 0 -and ([string]$result) -match 'accepting connections') {
        $query = & docker exec $name psql -U leaf_test -d leaf_app_g1b2_v2_20260929 -Atqc 'SELECT 1' 2>$null
        if ($LASTEXITCODE -eq 0 -and ([string]$query).Trim() -ceq '1') { return }
      }
    } elseif ($name -ceq 'leaf-login-g1a-mongo-20260929') {
      $result = & docker exec $name mongosh --quiet --eval 'db.adminCommand({ping:1}).ok' 2>$null
      if ($LASTEXITCODE -eq 0 -and ([string]$result).Trim() -eq '1') { return }
    } else {
      throw "TASK_DATABASE_NAME_NOT_ALLOWLISTED:$name"
    }
    Start-Sleep -Milliseconds 750
  } while ((Get-Date) -lt $deadline)
  throw "TASK_DATABASE_NOT_READY:$name"
}

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw 'DOCKER_CLI_UNAVAILABLE' }
$dockerServer = & docker info --format '{{.ServerVersion}}' 2>$null
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace([string]$dockerServer)) {
  throw 'DOCKER_ENGINE_UNAVAILABLE'
}

foreach ($database in @(
  @{ name = 'leaf-login-g1a-pg-20260929'; port = 55439 },
  @{ name = 'leaf-login-g1a-mongo-20260929'; port = 55440 }
)) {
  $state = Get-TaskContainerState $database.name $database.port
  if ($state -in @('exited', 'created')) {
    $startOutput = & docker start $database.name 2>$null
    if ($LASTEXITCODE -ne 0 -or ([string]$startOutput).Trim() -cne $database.name) {
      throw "TASK_OWNED_CONTAINER_START_FAILED:$($database.name)"
    }
    $deadline = (Get-Date).AddSeconds(30)
    do {
      Start-Sleep -Milliseconds 250
      $state = Get-TaskContainerState $database.name $database.port
    } while ($state -ne 'running' -and (Get-Date) -lt $deadline)
  }
  if ($state -cne 'running') { throw "TASK_OWNED_CONTAINER_NOT_RUNNING:$($database.name):$state" }
  Wait-TaskPort $database.port
  Wait-TaskDatabaseReady $database.name
}

function Read-JsConst([string]$path, [string]$name) {
  $pattern = 'const\s+' + [regex]::Escape($name) + '\s*=\s*["'']([^"'']+)["'']'
  foreach ($line in Get-Content -LiteralPath $path) {
    $match = [regex]::Match($line, $pattern)
    if ($match.Success) { return $match.Groups[1].Value }
  }
  throw "MISSING_CONST:$name"
}

function Read-McpCredentials([string[]]$lines) {
  $nonempty = @($lines | Where-Object { $_.Trim() })
  $urls = @($nonempty | Where-Object { $_ -cmatch '^https?://' })
  $bearers = @($nonempty | Where-Object { $_ -cmatch '^\s*Bearer' })
  if ($urls.Count -ne 1 -or $urls[0].Trim() -cne $urls[0] -or $bearers.Count -ne 1) {
    throw 'MCP_CREDENTIAL_SOURCE_SHAPE_INVALID'
  }
  $match = [regex]::Match($bearers[0], '^Bearer (?:Token )?([A-Za-z0-9._~+/-]+=*)$')
  if (-not $match.Success -or $match.Groups[1].Value -ceq 'Token') {
    throw 'MCP_CREDENTIAL_SOURCE_SHAPE_INVALID'
  }
  return @{ endpoint = $urls[0]; key = $match.Groups[1].Value }
}

$appSecretFile = 'D:\LIN_RD\LEAF\API & MCP\API\LeafLoginAPI\app_secret .txt'
$mcpFile = 'D:\LIN_RD\LEAF\API & MCP\MCP\AI MCP\KEY.txt'
$userFile = 'D:\LIN_RD\LEAF\Log in account\LEAF user\user.txt'
foreach ($path in @($appSecretFile, $mcpFile, $userFile)) {
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "MISSING_CREDENTIAL_SOURCE:$path" }
}

$loginBase = Read-JsConst $appSecretFile 'leaf_url'
$loginSecret = Read-JsConst $appSecretFile 'app_secret'
$mcpCredentials = Read-McpCredentials @(Get-Content -LiteralPath $mcpFile)
$mcpUrl = $mcpCredentials.endpoint
$mcpKey = $mcpCredentials.key
$officialLines = @(Get-Content -LiteralPath $userFile | ForEach-Object { $_.Trim() } | Where-Object { $_ })
if ($officialLines.Count -ne 9) { throw 'OFFICIAL_CREDENTIAL_SOURCE_SHAPE_INVALID' }
for ($index = 1; $index -lt $officialLines.Count; $index += 3) {
  if ($officialLines[$index] -notmatch '@') { throw 'OFFICIAL_EMAIL_SHAPE_INVALID' }
}

$appDb = 'leaf_app_g1b2_v2_20260929'
$tenantId = 'leaf-g1b2-v2-20260929'
. $personalBindingsHelper
$personalBindingsJson = Get-LeafPersonalWhatsAppBindings -Path $personalBindingsPath -TenantId $tenantId
. $sessionSecretHelper
$sessionKey = Get-LeafSessionEncryptionKey -LaunchRoot $launchRoot -TenantId $tenantId
$jwtAccessKey = Get-LeafSessionEncryptionKey -LaunchRoot $launchRoot -TenantId $tenantId -Purpose 'jwt-access'
$jwtRefreshKey = Get-LeafSessionEncryptionKey -LaunchRoot $launchRoot -TenantId $tenantId -Purpose 'jwt-refresh'
$backendEnvironment = @{
  LEAF_CANDIDATE_API = $candidate
  LEAF_CANDIDATE_SHA256 = $candidateHash
  LEAF_CANDIDATE_RESOLVER = $resolver
  LEAF_SERVER_ENTRY = $serverEntry
  LEAF_LAUNCH_ROOT = $launchRoot
  CONFIG_PATH = $configPath
  MONGO_URI = "mongodb://127.0.0.1:55440/$appDb"
  LEAF_LOGIN_ENABLED = 'true'
  LEAF_PUBLIC_ORIGIN = 'http://127.0.0.1:33090'
  LEAF_DATABASE_URL = "postgresql://leaf_test:isolated_local_test_only@127.0.0.1:55439/$appDb"
  LEAF_TENANT_ID = $tenantId
  LEAF_WHATSAPP_BINDINGS = $personalBindingsJson
  LEAF_WHATSAPP_CONNECTIONS_ENABLED = 'true'
  LEAF_WHATSAPP_EXECUTABLE_PATH = $whatsAppExecutable
  LEAF_WHATSAPP_EXECUTABLE_SHA256 = $whatsAppExecutableHash
  LEAF_WHATSAPP_STORE_ROOT = $whatsAppStoreRoot
  LEAF_WHATSAPP_UPLOAD_ROOT = $whatsAppUploadRoot
  LEAF_WHATSAPP_MAX_RECEIVERS = '8'
  LEAF_SESSION_ENCRYPTION_KEY = $sessionKey
  LEAF_SESSION_TTL_MS = '604800000'
  LIBRECHAT_TEMP_CREDENTIALS_PATH = (Join-Path $launchRoot 'secrets\leaf-g1b2-v2-20260929\librechat.env.temp')
  LEAF_ACCESS_MCP_URL = $mcpUrl
  LEAF_ACCESS_MCP_KEY = $mcpKey
  LEAF_WORK_MCP_URL = 'https://kpidashboard.leaf.com.my/pms/mcp/ai-tools'
  LEAF_LOGIN_API_BASE = $loginBase
  LEAF_LOGIN_APP_SECRET = $loginSecret
  JWT_SECRET = $jwtAccessKey
  JWT_REFRESH_SECRET = $jwtRefreshKey
}
$frontendEnvironment = @{
  LEAF_LAUNCH_ROOT = $launchRoot
  LEAF_VITE_ENTRY = $viteEntry
  LEAF_FRONTEND_CONFIG = $frontendConfig
  LEAF_FRONTEND_DIST = $frontendDist
  VITE_LEAF_ENGLISH_ONLY = 'true'
}

$startedAt = (Get-Date).ToUniversalTime().ToString('o')

function Wait-ChildProcess([int]$parentId, [string]$commandFragment) {
  $deadline = (Get-Date).AddSeconds(30)
  do {
    $child = Get-CimInstance Win32_Process | Where-Object {
      $_.ParentProcessId -eq $parentId -and
      $_.CommandLine -and
      $_.CommandLine.IndexOf($commandFragment, [System.StringComparison]::OrdinalIgnoreCase) -ge 0
    } | Select-Object -First 1
    if ($null -ne $child) { return $child }
    Start-Sleep -Milliseconds 250
  } while ((Get-Date) -lt $deadline)
  throw ('TASK_CHILD_NOT_FOUND:{0}:{1}' -f $parentId, $commandFragment)
}

function Stop-TrackedProcess($trackedProcess, [string]$label, [string[]]$requiredFragments) {
  if ($null -eq $trackedProcess) { return }
  $current = Get-CimInstance Win32_Process -Filter "ProcessId = $($trackedProcess.ProcessId)" -ErrorAction SilentlyContinue
  if ($null -eq $current) { return }
  $expectedTicks = ([DateTime]$trackedProcess.CreationDate).ToUniversalTime().Ticks
  $currentTicks = ([DateTime]$current.CreationDate).ToUniversalTime().Ticks
  if ($currentTicks -ne $expectedTicks) {
    throw "TASK_CLEANUP_IDENTITY_MISMATCH:$label"
  }
  foreach ($fragment in $requiredFragments) {
    if ([string]::IsNullOrWhiteSpace([string]$current.CommandLine) -or
          $current.CommandLine.IndexOf($fragment, [System.StringComparison]::OrdinalIgnoreCase) -lt 0) {
      throw "TASK_CLEANUP_COMMAND_MISMATCH:$label"
    }
  }
  $processHandle = Get-Process -Id $current.ProcessId -ErrorAction SilentlyContinue
  if ($null -eq $processHandle) { return }
  try { $handleTicks = ([DateTime]$processHandle.StartTime).ToUniversalTime().Ticks } catch {
    throw "TASK_CLEANUP_PROCESS_HANDLE_UNAVAILABLE:$label"
  }
  if ([Math]::Abs($handleTicks - $currentTicks) -gt [TimeSpan]::FromMilliseconds(25).Ticks) {
    throw "TASK_CLEANUP_HANDLE_IDENTITY_MISMATCH:$label"
  }
  $processHandle.Kill()
  if (-not $processHandle.WaitForExit(5000)) { throw "TASK_CLEANUP_PROCESS_DID_NOT_EXIT:$label" }
  Write-Output "cleanup_stopped=$label;pid=$($current.ProcessId)"
}

function Stop-StartedWrapper($processHandle, [string]$label, [string]$requiredFragment) {
  if ($null -eq $processHandle) { return }
  $current = Get-CimInstance Win32_Process -Filter "ProcessId = $($processHandle.Id)" -ErrorAction SilentlyContinue
  if ($null -eq $current) { return }
  $expectedTicks = ([DateTime]$processHandle.StartTime).ToUniversalTime().Ticks
  $currentTicks = ([DateTime]$current.CreationDate).ToUniversalTime().Ticks
  if ([Math]::Abs($currentTicks - $expectedTicks) -gt [TimeSpan]::FromMilliseconds(25).Ticks -or
      [string]::IsNullOrWhiteSpace([string]$current.CommandLine) -or
      $current.CommandLine.IndexOf($requiredFragment, [System.StringComparison]::OrdinalIgnoreCase) -lt 0) {
    throw "TASK_CLEANUP_IDENTITY_MISMATCH:$label"
  }
  $processHandle.Kill()
  if (-not $processHandle.WaitForExit(5000)) { throw "TASK_CLEANUP_PROCESS_DID_NOT_EXIT:$label" }
  Write-Output "cleanup_stopped=$label;pid=$($current.ProcessId)"
}

function Wait-HttpReady([string]$uri, [int]$port, [int]$processId, [long]$creationTicks, [string[]]$requiredFragments, [int]$timeoutSeconds) {
  $deadline = (Get-Date).AddSeconds($timeoutSeconds)
  do {
    $process = Get-CimInstance Win32_Process -Filter "ProcessId = $processId" -ErrorAction SilentlyContinue
    if ($null -eq $process) { throw "TASK_PROCESS_EXITED_BEFORE_READY:$processId" }
    if (([DateTime]$process.CreationDate).ToUniversalTime().Ticks -ne $creationTicks) {
      throw "TASK_PROCESS_IDENTITY_CHANGED_BEFORE_READY:$processId"
    }
    foreach ($fragment in $requiredFragments) {
      if ([string]::IsNullOrWhiteSpace([string]$process.CommandLine) -or
          $process.CommandLine.IndexOf($fragment, [System.StringComparison]::OrdinalIgnoreCase) -lt 0) {
        throw "TASK_PROCESS_COMMAND_MISMATCH_BEFORE_READY:$processId"
      }
    }
    $ownsListener = @(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue |
      Where-Object { $_.OwningProcess -eq $processId }).Count -gt 0
    if ($ownsListener) {
      try {
        $response = Invoke-WebRequest -Uri $uri -TimeoutSec 3 -UseBasicParsing
        if ([int]$response.StatusCode -eq 200) { return }
      } catch {
        if ($uri -ceq 'http://127.0.0.1:33080/api/auth/leaf/readyz' -and $null -ne $_.Exception.Response) {
          $reader = [System.IO.StreamReader]::new($_.Exception.Response.GetResponseStream())
          try { $errorBody = $reader.ReadToEnd() } finally { $reader.Dispose() }
          if ($errorBody -match '"error_code"\s*:\s*"LEAF_BOOTSTRAP_FAILED"') {
            throw 'TASK_LEAF_BOOTSTRAP_FAILED'
          }
        }
        # Keep polling while the exact process is alive; startup errors are bounded by the deadline.
      }
    }
    Start-Sleep -Milliseconds 500
  } while ((Get-Date) -lt $deadline)
  throw "TASK_HTTP_READINESS_TIMEOUT:$uri"
}

$backend = $null
$frontend = $null
$backendWrapperProcess = $null
$frontendWrapperProcess = $null
$backendChild = $null
$frontendChild = $null
$failureManifest = $null
try {
  $backend = Start-Process -FilePath 'pwsh.exe' -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $backendScript) -WorkingDirectory $launchRoot -RedirectStandardOutput $backendOut -RedirectStandardError $backendErr -WindowStyle Hidden -PassThru -Environment $backendEnvironment
  $backendWrapperProcess = Get-CimInstance Win32_Process -Filter "ProcessId = $($backend.Id)"
  if ($null -eq $backendWrapperProcess -or [string]::IsNullOrWhiteSpace([string]$backendWrapperProcess.CommandLine) -or
      $backendWrapperProcess.CommandLine.IndexOf($backendScript, [System.StringComparison]::OrdinalIgnoreCase) -lt 0) {
    throw 'TASK_BACKEND_WRAPPER_IDENTITY_UNVERIFIED'
  }
  $backendChild = Wait-ChildProcess $backend.Id $resolver

  $frontend = Start-Process -FilePath 'pwsh.exe' -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $frontendScript) -WorkingDirectory $launchRoot -RedirectStandardOutput $frontendOut -RedirectStandardError $frontendErr -WindowStyle Hidden -PassThru -Environment $frontendEnvironment
  $frontendWrapperProcess = Get-CimInstance Win32_Process -Filter "ProcessId = $($frontend.Id)"
  if ($null -eq $frontendWrapperProcess -or [string]::IsNullOrWhiteSpace([string]$frontendWrapperProcess.CommandLine) -or
      $frontendWrapperProcess.CommandLine.IndexOf($frontendScript, [System.StringComparison]::OrdinalIgnoreCase) -lt 0) {
    throw 'TASK_FRONTEND_WRAPPER_IDENTITY_UNVERIFIED'
  }

  $frontendChild = Wait-ChildProcess $frontend.Id $frontendConfig
  $backendCreationTicks = ([DateTime]$backendChild.CreationDate).ToUniversalTime().Ticks
  $frontendCreationTicks = ([DateTime]$frontendChild.CreationDate).ToUniversalTime().Ticks
  Wait-HttpReady 'http://127.0.0.1:33080/readyz' 33080 $backendChild.ProcessId $backendCreationTicks @($resolver, $serverEntry) 180
  Wait-HttpReady 'http://127.0.0.1:33080/api/auth/leaf/readyz' 33080 $backendChild.ProcessId $backendCreationTicks @($resolver, $serverEntry) 180
  Wait-HttpReady 'http://127.0.0.1:33090/' 33090 $frontendChild.ProcessId $frontendCreationTicks @($frontendConfig) 90

$backendCreationDate = ([DateTime]$backendChild.CreationDate).ToUniversalTime().ToString('o')
$frontendCreationDate = ([DateTime]$frontendChild.CreationDate).ToUniversalTime().ToString('o')
Wait-HttpReady 'http://127.0.0.1:33080/readyz' 33080 $backendChild.ProcessId $backendCreationTicks @($resolver, $serverEntry) 5
Wait-HttpReady 'http://127.0.0.1:33080/api/auth/leaf/readyz' 33080 $backendChild.ProcessId $backendCreationTicks @($resolver, $serverEntry) 5
Wait-HttpReady 'http://127.0.0.1:33090/' 33090 $frontendChild.ProcessId $frontendCreationTicks @($frontendConfig) 5

$frontendIdentity = [pscustomobject]@{
  frontendMode = 'built_preview'; frontendBuildSha256 = $frontendBuild.sha256
  frontendIndexSha256 = $frontendBuild.indexSha256
  frontendConfigSha256 = $frontendConfigHash
  frontendDist = $frontendBuild.root; frontendConfig = $frontendConfig
  frontendPid = $frontendChild.ProcessId; frontendCreationTicks = $frontendCreationTicks
  frontendWrapperPid = $frontend.Id
}
if ((Get-LeafFrontendBuild $frontendDist).sha256 -cne $frontendBuild.sha256 -or
    -not (Test-LeafBuiltFrontend $frontendIdentity $frontendConfig $frontendBuild)) {
  throw 'TASK_FRONTEND_BUILT_READINESS_FAILED'
}

@{
  version = 1
  status = 'running'
  startedAt = $startedAt
  backendWrapperPid = $backend.Id
  backendWrapperCreationDate = ([DateTime]$backendWrapperProcess.CreationDate).ToUniversalTime().ToString('o')
  backendWrapperCreationTicks = ([DateTime]$backendWrapperProcess.CreationDate).ToUniversalTime().Ticks
  backendPid = $backendChild.ProcessId
  backendCreationDate = $backendCreationDate
  backendCreationTicks = ([DateTime]$backendChild.CreationDate).ToUniversalTime().Ticks
  frontendWrapperPid = $frontend.Id
  frontendWrapperCreationDate = ([DateTime]$frontendWrapperProcess.CreationDate).ToUniversalTime().ToString('o')
  frontendWrapperCreationTicks = ([DateTime]$frontendWrapperProcess.CreationDate).ToUniversalTime().Ticks
  frontendPid = $frontendChild.ProcessId
  frontendCreationDate = $frontendCreationDate
  frontendCreationTicks = ([DateTime]$frontendChild.CreationDate).ToUniversalTime().Ticks
  backendPort = 33080
  frontendPort = 33090
  host = '127.0.0.1'
  candidate = $candidate
  candidateSha256 = $candidateHash
  resolver = $resolver
  resolverSha256 = $resolverHash
  whatsAppExecutable = $whatsAppExecutable
  whatsAppExecutableSha256 = $whatsAppExecutableHash
  whatsAppStoreRoot = $whatsAppStoreRoot
  whatsAppMaxReceivers = 8
  whatsAppChildren = @()
  frontendConfig = $frontendConfig
  frontendMode = 'built_preview'
  frontendDist = $frontendBuild.root
  frontendBuildSha256 = $frontendBuild.sha256
  frontendIndexSha256 = $frontendBuild.indexSha256
  frontendConfigSha256 = $frontendConfigHash
  postgresContainer = 'leaf-login-g1a-pg-20260929'
  postgresDatabase = $appDb
  postgresPort = 55439
  mongoContainer = 'leaf-login-g1a-mongo-20260929'
  mongoDatabase = $appDb
  mongoPort = 55440
  stdout = @($backendOut, $frontendOut)
  stderr = @($backendErr, $frontendErr)
  retention = 'retained for supervisor-owned visible demo; stop exact wrapper and child PIDs before release'
  activeSessionCount = 0
  activeBridgeSessionCount = 0
} | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $manifestPath -Encoding utf8
} catch {
  $startupFailure = $_.Exception.Message
  $cleanupFailures = New-Object System.Collections.Generic.List[string]
  try { Stop-TrackedProcess $frontendChild 'frontend_child' @($frontendConfig) } catch { $cleanupFailures.Add("frontend_child=$($_.Exception.Message)") }
  try {
    if ($null -eq $backendChild -and $null -ne $backendWrapperProcess) {
      $possibleChildren = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $($backendWrapperProcess.ProcessId)" -ErrorAction Stop | Where-Object {
        $_.CommandLine -and $_.CommandLine.IndexOf($resolver, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and
        $_.CommandLine.IndexOf($serverEntry, [StringComparison]::OrdinalIgnoreCase) -ge 0
      })
      if ($possibleChildren.Count -gt 1) { throw 'TASK_BACKEND_CLEANUP_CHILD_AMBIGUOUS' }
      if ($possibleChildren.Count -eq 1) { $backendChild = $possibleChildren[0] }
    }
    if ($null -ne $backendChild) {
      $failureManifest = [pscustomobject]@{
        status = 'cleanup_failed'
        candidate = $candidate; candidateSha256 = $candidateHash
        resolver = $resolver; resolverSha256 = $resolverHash
        frontendConfig = $frontendConfig
        backendPid = $backendChild.ProcessId
        backendCreationTicks = ([DateTime]$backendChild.CreationDate).ToUniversalTime().Ticks
        backendWrapperPid = $backendWrapperProcess.ProcessId
        backendWrapperCreationTicks = ([DateTime]$backendWrapperProcess.CreationDate).ToUniversalTime().Ticks
        frontendPid = $frontendChild.ProcessId
        frontendCreationTicks = if ($null -ne $frontendChild) { ([DateTime]$frontendChild.CreationDate).ToUniversalTime().Ticks } else { $null }
        frontendWrapperPid = $frontendWrapperProcess.ProcessId
        frontendWrapperCreationTicks = if ($null -ne $frontendWrapperProcess) { ([DateTime]$frontendWrapperProcess.CreationDate).ToUniversalTime().Ticks } else { $null }
        whatsAppChildren = @()
      }
      $failureManifest | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $manifestPath -Encoding utf8
      Stop-LeafOwnedBackend $failureManifest $manifestPath $resolver $serverEntry $whatsAppExecutable $whatsAppExecutableHash
    }
  } catch { $cleanupFailures.Add("backend_and_wacli=$($_.Exception.Message)") }
  try { Stop-StartedWrapper $frontend 'frontend_wrapper' $frontendScript } catch { $cleanupFailures.Add("frontend_wrapper=$($_.Exception.Message)") }
  try { Stop-StartedWrapper $backend 'backend_wrapper' $backendScript } catch { $cleanupFailures.Add("backend_wrapper=$($_.Exception.Message)") }
  if ($cleanupFailures.Count -gt 0) {
    throw "TASK_STARTUP_FAILED:$startupFailure; TASK_CLEANUP_FAILED:$($cleanupFailures -join '|')"
  }
  if ($null -ne $failureManifest) {
    $failureManifest.status = 'stopped'
    $failureManifest | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $manifestPath -Encoding utf8
  }
  throw "TASK_STARTUP_FAILED:$startupFailure"
}

Write-Output "backend_wrapper_pid=$($backend.Id)"
Write-Output "frontend_wrapper_pid=$($frontend.Id)"
Write-Output "manifest=$manifestPath"
