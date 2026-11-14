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

function Assert-SocialRuntimeConnections {
  param(
    [object]$Api,
    [object]$Web,
    [string]$AuthorityConfig,
    [string]$Certificate,
    [string]$PrivateKey,
    [scriptblock]$NormalizeBindPath
  )
  $endpoints = @{
    '/etc/nginx/conf.d/social-authority.conf' = $AuthorityConfig
    '/etc/nginx/social-authority/tls.crt' = $Certificate
    '/etc/nginx/social-authority/tls.key' = $PrivateKey
  }
  foreach ($target in $endpoints.Keys) {
    $mounts = @($Web.Mounts | Where-Object Destination -CEQ $target)
    if ($mounts.Count -ne 1 -or $mounts[0].Type -cne 'bind' -or $mounts[0].RW -ne $false -or
        -not $mounts[0].Source -or -not $endpoints[$target] -or
        (& $NormalizeBindPath $mounts[0].Source) -cne (& $NormalizeBindPath $endpoints[$target])) {
      throw 'RUNTIME_SOCIAL_WEB_AUTHORITY_MOUNT_INVALID'
    }
  }
  $networks = $Api.NetworkSettings.Networks
  $openIMNetwork = $null
  if ($networks -is [System.Collections.IDictionary]) {
    $openIMNetwork = $networks['openim-local-poc_openim']
  } elseif ($null -ne $networks) {
    $property = $networks.PSObject.Properties['openim-local-poc_openim']
    if ($null -ne $property) { $openIMNetwork = $property.Value }
  }
  if (-not $openIMNetwork -or -not $openIMNetwork.NetworkID) {
    throw 'RUNTIME_SOCIAL_OPENIM_NETWORK_MISSING'
  }
  $bindings = $Web.HostConfig.PortBindings
  $authorityBinding = $null
  if ($bindings -is [System.Collections.IDictionary]) {
    $authorityBinding = $bindings['8443/tcp']
  } elseif ($null -ne $bindings) {
    $property = $bindings.PSObject.Properties['8443/tcp']
    if ($null -ne $property) { $authorityBinding = $property.Value }
  }
  if (@($authorityBinding | Where-Object { $_ }).Count) {
    throw 'RUNTIME_SOCIAL_AUTHORITY_PORT_PUBLISHED'
  }
}

function New-SocialRuntimeEnvironment {
  param(
    [string]$PrivateDirectory,
    [string]$SigningKeyPath,
    [string]$ResolverKeyPath,
    [System.Collections.IDictionary]$Settings,
    [scriptblock]$AssertProtectedPath, [scriptblock]$AssertKeySource = ${function:Assert-SocialRuntimeKeySource}
  )
  $keys = @('SOCIAL_TENANT_ID', 'SOCIAL_HUB_API_BASE_URL', 'SOCIAL_OPENIM_AGENT_RECEIVER_IDS',
    'OPENIM_PUBLIC_API_URL', 'OPENIM_PUBLIC_WS_URL')
  if ($Settings.Count -ne $keys.Count -or @($Settings.Keys | Where-Object { $_ -cnotin $keys }).Count) {
    throw 'RUNTIME_SOCIAL_ENV_SETTINGS_INVALID'
  }
  foreach ($name in $keys) {
    if ([string]$Settings[$name] -cnotmatch '^[A-Za-z0-9_:/.,@\[\]-]+$') {
      throw "RUNTIME_SOCIAL_INVALID_ENV_$name"
    }
  }
  & $AssertProtectedPath $PrivateDirectory $true
  $target = Join-Path $PrivateDirectory 'social-runtime.env'
  if (Test-Path -LiteralPath $target) { throw 'RUNTIME_SOCIAL_ENV_EXISTS' }

  $settingsWithKeys = @{}
  foreach ($name in $keys) { $settingsWithKeys[$name] = [string]$Settings[$name] }
  $settingsWithKeys.SOCIAL_OPENIM_AGENT_RECEIVERS_ENABLED = 'true'
  foreach ($entry in @(
    @('SOCIAL_HUB_OIDC_PRIVATE_KEY', $SigningKeyPath, '(?:RSA |EC )?PRIVATE KEY'),
    @('SOCIAL_HUB_RESOLVER_JWT_PUBLIC_KEY', $ResolverKeyPath, 'PUBLIC KEY')
  )) {
    $name, $path, $type = $entry
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "RUNTIME_SOCIAL_PEM_MISSING_$name" }
    & $AssertKeySource $path
    $pem = [IO.File]::ReadAllText($path).Replace("`r`n", "`n").TrimEnd("`n")
    if ($pem -cnotmatch ('\A-----BEGIN (' + $type + ')-----\n(?:[A-Za-z0-9+/=]+\n)+-----END \1-----\z')) {
      throw "RUNTIME_SOCIAL_PEM_INVALID_$name"
    }
    $settingsWithKeys[$name] = $pem.Replace("`n", '\n')
  }
  Assert-SocialRuntimeEnvironment $settingsWithKeys
  # The launcher creates the file before enabling its Compose env_file entry.
  $created = $false
  try {
    try {
      $stream = [IO.File]::Open($target, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    } catch [IO.IOException] {
      if (Test-Path -LiteralPath $target) { throw 'RUNTIME_SOCIAL_ENV_EXISTS' }
      throw
    }
    $created = $true
    try {
      & $AssertProtectedPath $target $false
      $lines = @($settingsWithKeys.GetEnumerator() | Sort-Object Key | ForEach-Object {
        "{0}='{1}'" -f $_.Key, $_.Value
      })
      $data = [Text.Encoding]::UTF8.GetBytes(($lines -join "`n") + "`n")
      try { $stream.Write($data, 0, $data.Length); $stream.Flush($true) }
      finally { [Array]::Clear($data, 0, $data.Length) }
    } finally { $stream.Dispose() }
  } catch {
    if ($created) { [IO.File]::Delete($target) }
    throw
  }
}

function Assert-SocialRuntimeKeySource {
  param([string]$Path)
  if (-not [IO.Path]::IsPathFullyQualified($Path)) { throw 'RUNTIME_SOCIAL_KEY_PATH_INVALID' }
  $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
  if ($item -isnot [IO.FileInfo]) { throw 'RUNTIME_SOCIAL_KEY_PATH_INVALID' }
  $current = $item
  while ($null -ne $current) {
    if ($current.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'RUNTIME_SOCIAL_KEY_REPARSE_DENIED' }
    $current = if ($current -is [IO.FileInfo]) { $current.Directory } else { $current.Parent }
  }
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $trusted = @($identity.Value, 'S-1-5-18')
  foreach ($source in @($item, $item.Directory)) {
    $acl = [IO.FileSystemAclExtensions]::GetAccessControl($source)
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cnotin $trusted) {
      throw 'RUNTIME_SOCIAL_KEY_OWNER_INVALID'
    }
    $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    if ($rules.Count -eq 0 -or @($rules | Where-Object {
      $_.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and
      $_.IdentityReference.Value -cnotin $trusted
    }).Count) {
      throw 'RUNTIME_SOCIAL_KEY_ACL_NOT_TRUSTED'
    }
  }
}

function Get-SocialRuntimeComposeFiles {
  param([string[]]$CurrentFiles, [string[]]$PriorFiles, [string]$SocialFile)
  if ($PriorFiles.Count -ne 3 -or $CurrentFiles.Count -notin @(3, 4) -or
      [string]::IsNullOrWhiteSpace($SocialFile)) {
    throw 'RUNTIME_SOCIAL_COMPOSE_SET_INVALID'
  }
  for ($index = 0; $index -lt 3; $index++) {
    if (-not [StringComparer]::OrdinalIgnoreCase.Equals(
        [IO.Path]::GetFullPath($CurrentFiles[$index]), [IO.Path]::GetFullPath($PriorFiles[$index]))) {
      throw 'RUNTIME_SOCIAL_COMPOSE_SET_INVALID'
    }
  }
  if ($CurrentFiles.Count -eq 4 -and -not [StringComparer]::OrdinalIgnoreCase.Equals(
      [IO.Path]::GetFullPath($CurrentFiles[3]), [IO.Path]::GetFullPath($SocialFile))) {
    throw 'RUNTIME_SOCIAL_COMPOSE_SET_INVALID'
  }
  return @($PriorFiles) + @($SocialFile)
}
