[CmdletBinding()]
param(
  [switch]$InstallStartupTask,
  [switch]$FromStartupTask,
  [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'

$repoRoot = $PSScriptRoot
$launchRoot = Join-Path $repoRoot '.codex-temp\leaf-login-foundation-acceptance-20260929\launch'
$runtimeRoot = Join-Path $repoRoot '.codex-temp\leaf-work-demo-runtime-20260930'
$startScript = Join-Path $launchRoot 'start-g1b2-v5.ps1'
$stopScript = Join-Path $launchRoot 'stop-g1b2-v5.ps1'
$manifestPath = Join-Path $launchRoot 'process-manifest-v6.json'
$frontendConfig = Join-Path $repoRoot '.codex-temp\leaf-whatsapp-completion-frontend-v7-20261008\vite.candidate.mjs'
$frontendDist = Join-Path $repoRoot '.codex-temp\leaf-whatsapp-completion-frontend-v7-20261008\frontend-dist'
. (Join-Path $launchRoot 'frontend-assets.ps1')
$expectedCandidate = Join-Path $repoRoot '.codex-temp\leaf-whatsapp-completion-backend-v7-20261008\index.cjs'
$expectedCandidateSha256 = '50B4477D8694E3259383ECA73EAA5AA993533ABEA26CFEBD6497CE119181AD2E'
$candidateQcStatus = 'TARGETED_TESTS_PASSED'
$expectedResolver = Join-Path $repoRoot '.codex-temp\leaf-whatsapp-completion-backend-v7-20261008\resolve-runtime.cjs'
$expectedResolverSha256 = 'D3B3EA8B50EBAF3957C227DA69DEEB0E8D46DDE8A8BAD19130F93248A72995AA'
$whatsAppUploadRoot = Join-Path $repoRoot '.codex-temp\wa-uploads-actions-20261007'
$uploadRootHelper = Join-Path $repoRoot '.codex-temp\leaf-whatsapp-actions-runtime-20261007\upload-root.ps1'
$uploadRootHelperHash = '87A59B0ACD671D0AD11A6D444010DE666A4BBC8099B0661E0305DB72520980FC'
$ownershipHelper = Join-Path $repoRoot '.codex-temp\leaf-personal-whatsapp-runtime-20261006-v2\ownership.ps1'
$ownershipHelperHash = '8827A6C8F99C4694F8FBE7970301DDEFC512B8FD443AC6058C2E6B7B6385246F'
$ownershipTracker = Join-Path $repoRoot '.codex-temp\leaf-personal-whatsapp-runtime-20261006-v2\track-children.cjs'
$ownershipTrackerHash = 'F530207CD5EEA6BA1BBF9476FC8F8537E08D46C275D3F3ADA01DFD3F773ACD49'
$whatsAppExecutable = Join-Path $repoRoot '.codex-temp\leaf-personal-whatsapp-wacli-v0.20.0\bin\wacli.exe'
$whatsAppExecutableHash = '03E1ED5F03067ED314966E6F1FA782F1B6F4581D0FEA4B722E1585872306CFFB'
$personalBindingsHelper = Join-Path $repoRoot '.codex-temp\leaf-personal-whatsapp-runtime-20261006-v1\bindings.ps1'
$personalBindingsHelperHash = '675460E4F58DECBD4355760B11B8767CF64B91C0E071A40BA452F3F2B5B7CF2D'
$personalBindingsValidator = Join-Path $repoRoot '.codex-temp\leaf-personal-whatsapp-runtime-20261006-v1\validate-bindings.cjs'
$personalBindingsValidatorHash = '11555B9689F7929276143E363F66A873F3D00706C78F12D381BFA047A3C00468'
$personalBindingsPath = Join-Path $launchRoot 'secrets\leaf-g1b2-v2-20260929\personal-whatsapp-bindings.json'
$startupTaskName = 'LEAF Local Chat Startup'
$startupLogPath = Join-Path $launchRoot 'start-leaf-chat-startup.log'
$startupTranscriptStarted = $false

function Stop-StartupTranscript {
  if ($script:startupTranscriptStarted) {
    Stop-Transcript | Out-Null
    $script:startupTranscriptStarted = $false
  }
}

function Test-LeafCandidatePreflight {
  [void](Get-LeafFrontendBuild $frontendDist)
  if ($expectedCandidateSha256 -cnotmatch '^[A-F0-9]{64}$') { throw 'LEAF_PERSONAL_V2_NOT_READY_PARENT_FINAL_HASHES' }
  foreach ($pin in @(
    @{ path = $expectedCandidate; hash = $expectedCandidateSha256 },
    @{ path = $uploadRootHelper; hash = $uploadRootHelperHash },
    @{ path = $expectedResolver; hash = $expectedResolverSha256 },
    @{ path = $personalBindingsHelper; hash = $personalBindingsHelperHash },
    @{ path = $personalBindingsValidator; hash = $personalBindingsValidatorHash },
    @{ path = $ownershipHelper; hash = $ownershipHelperHash },
    @{ path = $ownershipTracker; hash = $ownershipTrackerHash },
    @{ path = $whatsAppExecutable; hash = $whatsAppExecutableHash }
  )) {
    if (-not (Test-Path -LiteralPath $pin.path -PathType Leaf) -or
        (Get-FileHash -LiteralPath $pin.path -Algorithm SHA256).Hash -cne $pin.hash) {
      throw 'LEAF_CHECK_ONLY_ARTIFACT_PIN_MISMATCH'
    }
  }
  . $uploadRootHelper
  Assert-LeafPrivateWhatsAppUploadRoot $whatsAppUploadRoot
  foreach ($path in @($PSCommandPath, $startScript, $stopScript, $personalBindingsHelper, $ownershipHelper, $uploadRootHelper, (Join-Path $launchRoot 'run-backend-g1b2.ps1'), (Join-Path $launchRoot 'run-frontend-g1b2.ps1'), (Join-Path $launchRoot 'frontend-assets.ps1'))) {
    $parseTokens = $null
    $parseErrors = $null
    [void][Management.Automation.Language.Parser]::ParseFile($path, [ref]$parseTokens, [ref]$parseErrors)
    if ($parseErrors.Count -gt 0) { throw "LEAF_CHECK_ONLY_SCRIPT_INVALID:$path" }
  }
  $childSource = Get-Content -LiteralPath $startScript -Raw
  foreach ($setting in @(
    @{ name = 'candidateQcStatus'; value = $candidateQcStatus; isPath = $false },
    @{ name = 'candidate'; value = $expectedCandidate; isPath = $true },
    @{ name = 'candidateHash'; value = $expectedCandidateSha256; isPath = $false },
    @{ name = 'resolver'; value = $expectedResolver; isPath = $true },
    @{ name = 'resolverHash'; value = $expectedResolverSha256; isPath = $false },
    @{ name = 'frontendConfig'; value = $frontendConfig; isPath = $true },
    @{ name = 'frontendDist'; value = $frontendDist; isPath = $true },
    @{ name = 'whatsAppUploadRoot'; value = $whatsAppUploadRoot; isPath = $true },
    @{ name = 'personalBindingsHelper'; value = $personalBindingsHelper; isPath = $true },
    @{ name = 'personalBindingsHelperHash'; value = $personalBindingsHelperHash; isPath = $false },
    @{ name = 'personalBindingsValidator'; value = $personalBindingsValidator; isPath = $true },
    @{ name = 'personalBindingsValidatorHash'; value = $personalBindingsValidatorHash; isPath = $false },
    @{ name = 'ownershipHelper'; value = $ownershipHelper; isPath = $true },
    @{ name = 'ownershipHelperHash'; value = $ownershipHelperHash; isPath = $false },
    @{ name = 'whatsAppExecutable'; value = $whatsAppExecutable; isPath = $true },
    @{ name = 'whatsAppExecutableHash'; value = $whatsAppExecutableHash; isPath = $false }
  )) {
    $pattern = '(?m)^\$' + [regex]::Escape($setting.name) + '\s*=\s*(?:Join-Path\s+\$repo\s+)?''([^'']+)''\s*$'
    $match = [regex]::Match($childSource, $pattern)
    if (-not $match.Success) { throw 'LEAF_PREFLIGHT_CHILD_CONFIG_MISSING' }
    $value = $match.Groups[1].Value
    if ($setting.isPath) { $value = [IO.Path]::GetFullPath((Join-Path $repoRoot $value)) }
    if ($value -cne $setting.value) { throw 'LEAF_PREFLIGHT_CHILD_CONFIG_MISMATCH' }
  }
  $backendSource = Get-Content -LiteralPath (Join-Path $launchRoot 'run-backend-g1b2.ps1') -Raw
  $qcMatch = [regex]::Match($backendSource, '(?m)^\$candidateQcStatus\s*=\s*''([^'']+)''\s*$')
  if (-not $qcMatch.Success -or $qcMatch.Groups[1].Value -cne $candidateQcStatus) { throw 'LEAF_PREFLIGHT_BACKEND_QC_STATUS_MISMATCH' }
  $trackerMatch = [regex]::Match($backendSource, '(?m)^\$ownershipTrackerHash\s*=\s*''([^'']+)''\s*$')
  if (-not $trackerMatch.Success -or $trackerMatch.Groups[1].Value -cne $ownershipTrackerHash) { throw 'LEAF_PREFLIGHT_BACKEND_TRACKER_PIN_MISMATCH' }
  & node.exe -r $expectedResolver -e 'require.resolve("@librechat/api")' | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'LEAF_CHECK_ONLY_RESOLVER_PREFLIGHT_FAILED' }
  . $personalBindingsHelper
  [void](Get-LeafPersonalWhatsAppBindings -Path $personalBindingsPath -TenantId 'leaf-g1b2-v2-20260929')
}

if ($CheckOnly) {
  if ($InstallStartupTask -or $FromStartupTask) { throw 'LEAF_CHECK_ONLY_MODE_CONFLICT' }
  Test-LeafCandidatePreflight
  Write-Output "LEAF_CHAT_CANDIDATE_CHECK_PASSED_NOT_STARTED;QC=$candidateQcStatus"
  return
}

if ($candidateQcStatus -cne 'TARGETED_TESTS_PASSED') { throw 'LEAF_CANDIDATE_TEST_STATUS_INVALID' }

if ($FromStartupTask) {
  Start-Transcript -LiteralPath $startupLogPath -Append | Out-Null
  $startupTranscriptStarted = $true
}

trap {
  $startupFailure = $_
  Stop-StartupTranscript
  throw $startupFailure
}

if ($InstallStartupTask) {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
  $powerShell = (Get-Command 'pwsh.exe' -ErrorAction Stop).Source
  $arguments = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -FromStartupTask' -f $PSCommandPath
  $action = New-ScheduledTaskAction -Execute $powerShell -Argument $arguments
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $identity
  $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
  $principal = New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName $startupTaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'Start the isolated LEAF local chat stack when this user signs in.' -Force | Out-Null
  $registeredTask = Get-ScheduledTask -TaskName $startupTaskName -ErrorAction Stop
  if ($registeredTask.Actions.Count -ne 1 -or
      $registeredTask.Actions[0].Execute -cne $powerShell -or
      $registeredTask.Actions[0].Arguments -cne $arguments) {
    throw 'LEAF_STARTUP_TASK_REGISTRATION_MISMATCH'
  }
  Write-Output "LEAF_CHAT_STARTUP_TASK_INSTALLED: $startupTaskName ($identity)"
  return
}

Test-LeafCandidatePreflight
foreach ($path in @($startScript, $stopScript, $manifestPath, $frontendConfig)) {
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "LEAF_START_ASSET_MISSING:$path" }
}

function Test-HttpReady([string]$uri) {
  try {
    $response = Invoke-WebRequest -Uri $uri -TimeoutSec 4 -UseBasicParsing
    return [int]$response.StatusCode -eq 200
  } catch {
    return $false
  }
}

function Test-TaskDatabases {
  $postgres = & docker exec leaf-login-g1a-pg-20260929 pg_isready -U leaf_test -d leaf_app_g1b2_v2_20260929 2>$null
  if ($LASTEXITCODE -ne 0 -or ([string]$postgres) -notmatch 'accepting connections') { return $false }
  $postgresQuery = & docker exec leaf-login-g1a-pg-20260929 psql -U leaf_test -d leaf_app_g1b2_v2_20260929 -Atqc 'SELECT 1' 2>$null
  if ($LASTEXITCODE -ne 0 -or ([string]$postgresQuery).Trim() -cne '1') { return $false }
  $mongo = & docker exec leaf-login-g1a-mongo-20260929 mongosh --quiet --eval 'db.adminCommand({ping:1}).ok' 2>$null
  return $LASTEXITCODE -eq 0 -and ([string]$mongo).Trim() -eq '1'
}

function Test-CompleteReady {
  $manifestNow = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
  $buildNow = Get-LeafFrontendBuild $frontendDist
  return ([string]$manifestNow.candidate -ceq $expectedCandidate) -and
    ([string]$manifestNow.candidateSha256 -ceq $expectedCandidateSha256) -and
    ([string]$manifestNow.resolver -ceq $expectedResolver) -and
    ([string]$manifestNow.resolverSha256 -ceq $expectedResolverSha256) -and
    (Test-TaskDatabases) -and
    (Test-HttpReady 'http://127.0.0.1:33080/health') -and
    (Test-HttpReady 'http://127.0.0.1:33080/readyz') -and
    (Test-HttpReady 'http://127.0.0.1:33080/api/auth/leaf/readyz') -and
    (Test-HttpReady 'http://127.0.0.1:33090/') -and
    (Test-HttpReady 'http://127.0.0.1:33090/api/config') -and
    (Test-LeafBuiltFrontend $manifestNow $frontendConfig $buildNow)
}

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw 'LEAF_START_DOCKER_CLI_UNAVAILABLE' }
$dockerServer = & docker info --format '{{.ServerVersion}}' 2>$null
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace([string]$dockerServer)) {
  $dockerDesktop = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
  if (-not (Test-Path -LiteralPath $dockerDesktop -PathType Leaf)) { throw 'LEAF_START_DOCKER_ENGINE_UNAVAILABLE' }
  $desktopProcess = Get-Process -Name 'Docker Desktop' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($null -eq $desktopProcess) {
    Write-Output 'LEAF_CHAT_START: opening Docker Desktop.'
    Start-Process -FilePath $dockerDesktop | Out-Null
  } else {
    Write-Output 'LEAF_CHAT_START: waiting for Docker Desktop engine.'
  }
  $deadline = (Get-Date).AddMinutes(3)
  do {
    Start-Sleep -Seconds 2
    $dockerServer = & docker info --format '{{.ServerVersion}}' 2>$null
    if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace([string]$dockerServer)) { break }
  } while ((Get-Date) -lt $deadline)
  if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace([string]$dockerServer)) { throw 'LEAF_START_DOCKER_ENGINE_TIMEOUT' }
}

$manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
if ($manifest.status -eq 'running' -and (Test-CompleteReady)) {
  Write-Output 'LEAF_CHAT_READY: PostgreSQL, MongoDB, API, and web client are healthy.'
  Write-Output 'URL=http://127.0.0.1:33090'
  Stop-StartupTranscript
  return
}

if ($manifest.status -eq 'running') {
  Write-Output 'LEAF_CHAT_RECOVERY: stopping only the manifest-owned API and web client before restart.'
  & $stopScript -FrontendConfigPath ([string]$manifest.frontendConfig) -ProcessManifestPath $manifestPath
  $manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
}

if ($manifest.status -notin @('prepared', 'stopped')) {
  throw "LEAF_START_MANIFEST_STATE_INVALID:$($manifest.status)"
}

Write-Output 'LEAF_CHAT_START: starting the isolated databases, API, and web client.'
& $startScript

$manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
if ($manifest.status -cne 'running') { throw "LEAF_START_MANIFEST_NOT_RUNNING:$($manifest.status)" }
if (-not (Test-CompleteReady)) { throw 'LEAF_START_FULL_STACK_HEALTH_CHECK_FAILED' }

Write-Output 'LEAF_CHAT_READY: PostgreSQL, MongoDB, API, and web client are healthy.'
Write-Output 'URL=http://127.0.0.1:33090'
Stop-StartupTranscript
