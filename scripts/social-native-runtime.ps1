# Loaded by the native RiverChat launcher while it holds the runtime update lock.
function Get-SocialRuntimeActivationArguments {
  @('up', '--detach', '--no-build', '--pull', 'never', '--force-recreate', '--no-deps', '--wait', '--wait-timeout', '180', 'api', 'web')
}

function Assert-SocialRuntimeTransition {
  param([object[]]$Before, [object[]]$After, [string]$ApiImage)
  $services = @('api', 'web', 'admin-panel', 'mongodb', 'leaf-postgres')
  if ($Before.Count -ne $services.Count -or $After.Count -ne $services.Count) {
    throw 'RUNTIME_SOCIAL_SERVICE_SET_INVALID'
  }
  foreach ($service in $services) {
    $prior = @($Before | Where-Object Service -CEQ $service)
    $current = @($After | Where-Object Service -CEQ $service)
    if ($prior.Count -ne 1 -or $current.Count -ne 1) { throw 'RUNTIME_SOCIAL_SERVICE_SET_INVALID' }
    if ($service -ceq 'api' -and $current[0].ImageRef -cne $ApiImage) {
      throw 'RUNTIME_SOCIAL_API_IMAGE_MISMATCH'
    }
    if ($service -ceq 'web' -and $current[0].Image -cne $prior[0].Image) {
      throw 'RUNTIME_SOCIAL_WEB_IMAGE_CHANGED'
    }
    if ($service -cnotin @('api', 'web')) {
      foreach ($property in @('Id', 'Created', 'StartedAt', 'Image', 'ImageRef', 'Running', 'Status')) {
        if ([string]$prior[0].$property -cne [string]$current[0].$property) {
          throw 'RUNTIME_SOCIAL_UNRELATED_SERVICE_CHANGED'
        }
      }
    }
  }
}

function Start-SocialOpenIMContainers {
  param([scriptblock]$Docker)
  $project = 'openim-local-poc'
  $dependencies = @('mongo', 'etcd', 'kafka', 'minio', 'redis')
  $endpoints = @('openim-server', 'openim-chat')
  $containers = @{}
  foreach ($service in ($dependencies + $endpoints)) {
    $matches = @(& $Docker @('container', 'ls', '--all', '--no-trunc',
      '--filter', "label=com.docker.compose.project=$project",
      '--filter', "label=com.docker.compose.service=$service", '--format', '{{.ID}}'))
    $ids = @(($matches -join "`n") -split '\r?\n' | Where-Object { $_ })
    if ($ids.Count -ne 1 -or $ids[0] -cnotmatch '^[a-f0-9]{64}$' -or $ids[0] -cin $containers.Values) {
      throw 'RUNTIME_SOCIAL_OPENIM_INVENTORY_INVALID'
    }
    $containers[$service] = $ids[0]
  }
  foreach ($service in ($dependencies + $endpoints)) {
    $id = $containers[$service]
    if ((& $Docker @('inspect', '--format', '{{.State.Running}}', $id)).Trim() -cne 'true') {
      [void](& $Docker @('start', $id))
    }
  }
  $deadline = [datetime]::UtcNow.AddSeconds(120)
  do {
    $healthy = $true
    foreach ($service in $endpoints) {
      $state = (& $Docker @('inspect', '--format', '{{if .State.Health}}{{.State.Health.Status}}{{end}}', $containers[$service])).Trim()
      if ($state -cne 'healthy') { $healthy = $false }
    }
    if ($healthy) { return }
    Start-Sleep -Seconds 2
  } while ([datetime]::UtcNow -lt $deadline)
  throw 'RUNTIME_SOCIAL_OPENIM_NOT_HEALTHY'
}

function Assert-SocialRuntimeEnvironment {
  param([object]$Environment)
  $required = @(
    'SOCIAL_HUB_API_BASE_URL', 'SOCIAL_HUB_OIDC_PRIVATE_KEY',
    'SOCIAL_HUB_RESOLVER_JWT_PUBLIC_KEY', 'SOCIAL_OPENIM_AGENT_RECEIVER_IDS',
    'SOCIAL_OPENIM_AGENT_RECEIVERS_ENABLED', 'OPENIM_PUBLIC_API_URL', 'OPENIM_PUBLIC_WS_URL'
  )
  foreach ($name in $required) {
    if ([string]::IsNullOrWhiteSpace([string]$Environment.$name)) {
      throw "RUNTIME_SOCIAL_MISSING_ENV_$name"
    }
  }
  if ([string]::IsNullOrWhiteSpace([string]$Environment.SOCIAL_TENANT_ID) -and
      [string]::IsNullOrWhiteSpace([string]$Environment.LEAF_TENANT_ID)) {
    throw 'RUNTIME_SOCIAL_TENANT_REQUIRED'
  }
  if ($Environment.SOCIAL_OPENIM_AGENT_RECEIVERS_ENABLED -cne 'true') {
    throw 'RUNTIME_SOCIAL_RECEIVERS_DISABLED'
  }
  $agents = @($Environment.SOCIAL_OPENIM_AGENT_RECEIVER_IDS -csplit ',' | ForEach-Object { $_.Trim() })
  if ($agents.Count -lt 2 -or @($agents | Where-Object { $_ -cnotmatch '^agent_[A-Za-z0-9_-]+$' }).Count -or
      @($agents | Select-Object -Unique).Count -ne $agents.Count) {
    throw 'RUNTIME_SOCIAL_RECEIVER_IDS_INVALID'
  }
  foreach ($pair in @(@('SOCIAL_HUB_API_BASE_URL','https?'), @('OPENIM_PUBLIC_API_URL','https?'), @('OPENIM_PUBLIC_WS_URL','wss?'))) {
    $url = $null
    if (-not [Uri]::TryCreate([string]$Environment.($pair[0]), [UriKind]::Absolute, [ref]$url) -or
        $url.Scheme -cnotmatch ('^' + $pair[1] + '$') -or $url.UserInfo -or $url.Query -or $url.Fragment) {
      throw ('RUNTIME_SOCIAL_INVALID_ENV_' + $pair[0])
    }
  }
}
