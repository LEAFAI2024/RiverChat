# One resolved, protected Compose document is the runtime's configuration authority.
# This module performs no Docker mutation and never prints rendered configuration.
Set-StrictMode -Version Latest

function ConvertTo-RuntimeProfileCanonicalJson {
  param($Value)
  function Sort-ProfileValue($item) {
    if ($item -is [System.Collections.IDictionary]) {
      $sorted = [ordered]@{}
      foreach ($key in @($item.Keys | Sort-Object -CaseSensitive)) { $sorted[$key] = Sort-ProfileValue $item[$key] }
      return $sorted
    }
    if ($item -is [array]) { return ,@($item | ForEach-Object { Sort-ProfileValue $_ }) }
    return $item
  }
  return ConvertTo-Json -InputObject (Sort-ProfileValue $Value) -Depth 100 -Compress
}

function New-RuntimeProfileCompose {
  param(
    [Parameter(Mandatory)][string]$Project,
    [Parameter(Mandatory)][System.Collections.IDictionary]$ServiceRenders
  )
  if ($Project -cnotmatch '^[a-z0-9][a-z0-9_-]+$' -or $ServiceRenders.Count -eq 0) { throw 'RUNTIME_PROFILE_SOURCE_INVALID' }
  $result = [ordered]@{ name = $Project; services = [ordered]@{} }
  foreach ($service in @($ServiceRenders.Keys | Sort-Object -CaseSensitive)) {
    $render = $ServiceRenders[$service]
    if (-not $render.Contains('services') -or -not $render.services.Contains($service)) { throw 'RUNTIME_PROFILE_SERVICE_MISSING' }
    # Every service comes from its own baseline render, not the API's historical file list.
    $result.services[$service] = $render.services[$service]
    foreach ($kind in @('networks', 'volumes', 'configs', 'secrets')) {
      if (-not $render.Contains($kind)) { continue }
      if (-not $result.Contains($kind)) { $result[$kind] = [ordered]@{} }
      foreach ($key in $render[$kind].Keys) {
        if ($result[$kind].Contains($key) -and
          (ConvertTo-RuntimeProfileCanonicalJson $result[$kind][$key]) -cne (ConvertTo-RuntimeProfileCanonicalJson $render[$kind][$key])) {
          throw 'RUNTIME_PROFILE_RESOURCE_CONFLICT'
        }
        $result[$kind][$key] = $render[$kind][$key]
      }
    }
  }
  # Docker Compose config already emits escaped interpolation literals; preserve them exactly.
  return $result
}

function Assert-RuntimeProfileRenderEquivalent {
  param(
    [Parameter(Mandatory)][System.Collections.IDictionary]$ServiceRenders,
    [Parameter(Mandatory)][System.Collections.IDictionary]$CandidateRender
  )
  $expected = @($ServiceRenders.Keys | Sort-Object -CaseSensitive)
  if (-not $CandidateRender.Contains('services') -or
    ($expected -join "`n") -cne (@($CandidateRender.services.Keys | Sort-Object -CaseSensitive) -join "`n")) {
    throw 'RUNTIME_PROFILE_SERVICE_SET_MISMATCH'
  }
  foreach ($service in $expected) {
    if ((ConvertTo-RuntimeProfileCanonicalJson $ServiceRenders[$service].services[$service]) -cne
      (ConvertTo-RuntimeProfileCanonicalJson $CandidateRender.services[$service])) {
      $changed = @($ServiceRenders[$service].services[$service].Keys + $CandidateRender.services[$service].Keys | Sort-Object -Unique | Where-Object { (ConvertTo-RuntimeProfileCanonicalJson $ServiceRenders[$service].services[$service][$_]) -cne (ConvertTo-RuntimeProfileCanonicalJson $CandidateRender.services[$service][$_]) }); throw ('RUNTIME_PROFILE_SERVICE_RENDER_MISMATCH:' + $service + ':' + ($changed -join ','))
    }
    foreach ($kind in @('networks', 'volumes', 'configs', 'secrets')) {
      if (-not $ServiceRenders[$service].Contains($kind)) { continue }
      foreach ($key in $ServiceRenders[$service][$kind].Keys) {
        if (-not $CandidateRender.Contains($kind) -or -not $CandidateRender[$kind].Contains($key) -or
          (ConvertTo-RuntimeProfileCanonicalJson $ServiceRenders[$service][$kind][$key]) -cne
          (ConvertTo-RuntimeProfileCanonicalJson $CandidateRender[$kind][$key])) { throw 'RUNTIME_PROFILE_RESOURCE_RENDER_MISMATCH' }
      }
    }
  }
}

function Assert-RuntimeProfileTransition {
  param([System.Collections.IDictionary]$Profile)
  if(-not $Profile.Contains('transition')){return}
  $transition=$Profile.transition
  if($transition.operationId -cnotmatch '^[a-f0-9]{32}$' -or $transition.state -cne 'pending' -or
    $transition.service -cne 'api' -or $transition.sourceProfileSha256 -cnotmatch '^[a-f0-9]{64}$' -or
    $transition.sourceComposeSha256 -cnotmatch '^[a-f0-9]{64}$' -or
    -not [IO.Path]::IsPathFullyQualified($transition.sourceComposeFile) -or
    $transition.targetImage -cnotmatch '^sha256:[a-f0-9]{64}$' -or
    $Profile.services.api.image -cne $transition.targetImage -or $Profile.services.api.imageId -cne $transition.targetImage -or -not $Profile.services.api.Contains('migration')){throw 'RUNTIME_PROFILE_TRANSITION_INVALID'}
  $expected=@('admin-panel','api','leaf-postgres','mongodb','web')
  if((@($Profile.services.Keys|Sort-Object -CaseSensitive)-join ',') -cne ($expected-join ',') -or
    @($transition.priorServices).Count -ne 5 -or
    (@($transition.priorServices|ForEach-Object {$_.name}|Sort-Object -CaseSensitive)-join ',') -cne ($expected-join ',')){
    throw 'RUNTIME_PROFILE_TRANSITION_INVALID'
  }
  $ids=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  foreach($prior in $transition.priorServices){
    if($prior.containerId -cnotmatch '^[a-f0-9]{64}$' -or -not $ids.Add($prior.containerId) -or
      $prior.imageId -cnotmatch '^sha256:[a-f0-9]{64}$' -or [string]::IsNullOrEmpty($prior.imageRef) -or
      $prior.configHash -cnotmatch '^[a-f0-9]{64}$' -or @($prior.configFiles).Count -eq 0 -or
      [string]::IsNullOrEmpty($prior.created) -or [string]::IsNullOrEmpty($prior.startedAt)){
      throw 'RUNTIME_PROFILE_TRANSITION_INVALID'
    }
    foreach($file in $prior.configFiles){if(-not [IO.Path]::IsPathFullyQualified($file)){throw 'RUNTIME_PROFILE_TRANSITION_INVALID'}}
    if($prior.name -cne 'api' -and ($prior.configHash -cne $Profile.services[$prior.name].configHash -or $prior.imageId -cne $Profile.services[$prior.name].imageId)){throw 'RUNTIME_PROFILE_TRANSITION_INVALID'}
  }
}
function Read-RuntimeProfile {
  param(
    [Parameter(Mandatory)][string]$Path,
    [Parameter(Mandatory)][scriptblock]$AssertProtected
  )
  # Caller holds the shared release lock. Protection callback checks owner/ACL and reparse chain.
  & $AssertProtected $Path
  $profileStream=[IO.File]::Open($Path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  try {
  $profileReader=[IO.StreamReader]::new($profileStream,[Text.Encoding]::UTF8,$true,1024,$true)
  try{$profile=$profileReader.ReadToEnd()|ConvertFrom-Json -AsHashtable -ErrorAction Stop}finally{$profileReader.Dispose()}
  if ($profile.schemaVersion -ne 1 -or $profile.project -cnotmatch '^[a-z0-9][a-z0-9_-]+$' -or
    -not [IO.Path]::IsPathFullyQualified($profile.projectDirectory) -or
    -not [IO.Path]::IsPathFullyQualified($profile.composeFile) -or
    $profile.composeSha256 -cnotmatch '^[a-f0-9]{64}$' -or $profile.services.Count -eq 0) { throw 'RUNTIME_PROFILE_INVALID' }
  & $AssertProtected $profile.composeFile
  $stream = [IO.File]::Open($profile.composeFile, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
  try {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $actual = [Convert]::ToHexString($sha.ComputeHash($stream)).ToLowerInvariant() } finally { $sha.Dispose() }
    if ($actual -cne $profile.composeSha256) { throw 'RUNTIME_PROFILE_COMPOSE_HASH_MISMATCH' }
    $stream.Position = 0
    $reader = [IO.StreamReader]::new($stream, [Text.Encoding]::UTF8, $true, 1024, $true)
    try { $compose = $reader.ReadToEnd() | ConvertFrom-Json -AsHashtable } finally { $reader.Dispose() }
    $names = @($profile.services.Keys | Sort-Object -CaseSensitive)
    if (($names -join "`n") -cne (@($compose.services.Keys | Sort-Object -CaseSensitive) -join "`n")) { throw 'RUNTIME_PROFILE_SERVICE_SET_MISMATCH' }
    foreach ($name in $names) {
      if ($profile.services[$name].configHash -cnotmatch '^[a-f0-9]{64}$' -or $profile.services[$name].imageId -cnotmatch '^sha256:[a-f0-9]{64}$' -or
        [string]::IsNullOrEmpty($profile.services[$name].image) -or $compose.services[$name].image -cne $profile.services[$name].image) { throw 'RUNTIME_PROFILE_SERVICE_INVALID' }
    }
    Assert-RuntimeProfileTransition $profile
    foreach($name in $names){
      $service=$profile.services[$name]
      if($service.Contains('migration')){
        $migration=$service.migration
        $expectedHash=$service.configHash
        if($name -ceq 'api' -and $profile.Contains('transition')){
          $prior=@($profile.transition.priorServices|Where-Object name -CEQ 'api')[0]
          $expectedHash=$prior.configHash
          if($migration.containerId -cne $prior.containerId -or $migration.imageRef -cne $prior.imageRef -or
            (@($migration.configFiles)-join "`n") -cne (@($prior.configFiles)-join "`n")){throw 'RUNTIME_PROFILE_MIGRATION_INVALID'}
        }
        if($migration.containerId -cnotmatch '^[a-f0-9]{64}$' -or
          $migration.configHash -cne $expectedHash -or
          [string]::IsNullOrEmpty($migration.imageRef) -or @($migration.configFiles).Count -eq 0){throw 'RUNTIME_PROFILE_MIGRATION_INVALID'}
        foreach($file in $migration.configFiles){if(-not [IO.Path]::IsPathFullyQualified($file)){throw 'RUNTIME_PROFILE_MIGRATION_INVALID'}}
      }
    }
    # Retain the read handle across render/up/postcheck; callers must Dispose in finally.
    return @{ Data = $profile; ComposeInputLock = $stream; ProfileInputLock = $profileStream }
  } catch { $stream.Dispose(); throw }
  } catch { $profileStream.Dispose(); throw }
}

function Get-RuntimeProfileComposeArguments {
  param([Parameter(Mandatory)][System.Collections.IDictionary]$Profile)
  return @('compose', '--project-name', $Profile.project, '--project-directory', $Profile.projectDirectory,
    '--file', $Profile.composeFile)
}

function Publish-RuntimeProfile {
  param(
    [Parameter(Mandatory)][System.Collections.IDictionary]$Candidate,
    [Parameter(Mandatory)][string]$ProfilePath,
    [AllowEmptyString()][string]$ExpectedProfileSha256,
    [Parameter(Mandatory)][IO.FileStream]$OperationLock,
    [Parameter(Mandatory)][scriptblock]$AssertProtected,
    [Parameter(Mandatory)][scriptblock]$AssertFreshBaseline,
    [Parameter(Mandatory)][string]$TrustedRuntimeRoot
  )
  if([IO.Path]::GetFullPath($Candidate.projectDirectory) -cne [IO.Path]::GetFullPath($TrustedRuntimeRoot)){throw 'RUNTIME_PROFILE_AUTHORITY_MISMATCH'}
  if(-not $OperationLock.CanRead -or -not $OperationLock.CanWrite -or
    [IO.Path]::GetFullPath($OperationLock.Name) -cne [IO.Path]::GetFullPath((Join-Path $TrustedRuntimeRoot 'private/release-image-update.lock'))) { throw 'RUNTIME_PROFILE_OPERATION_LOCK_REQUIRED' }
  if([IO.Path]::GetFullPath($ProfilePath) -cne [IO.Path]::GetFullPath((Join-Path $TrustedRuntimeRoot 'private/runtime-profile.json'))){throw 'RUNTIME_PROFILE_TARGET_INVALID'}
  # Confirm supplied handle denies another exclusive open; same-name shared handles are not sufficient.
  $exclusiveProbe=$null
  try{$exclusiveProbe=[IO.File]::Open($OperationLock.Name,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)}catch [IO.IOException]{}
  if($null -ne $exclusiveProbe){$exclusiveProbe.Dispose();throw 'RUNTIME_PROFILE_OPERATION_LOCK_REQUIRED'}
  $directory=Split-Path $ProfilePath -Parent
  & $AssertProtected $directory
  & $AssertProtected $Candidate.composeFile
  $candidateInput=[IO.File]::Open($Candidate.composeFile,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  try {
  # The coordinator must re-render and assert its five-service baseline while holding this lock.
  & $AssertFreshBaseline $Candidate
  $memory=[IO.MemoryStream]::new();try{$candidateInput.CopyTo($memory);$bytes=$memory.ToArray()}finally{$memory.Dispose()}
  $algorithm=[Security.Cryptography.SHA256]::Create()
  try{$digest=[Convert]::ToHexString($algorithm.ComputeHash($bytes)).ToLowerInvariant()}finally{$algorithm.Dispose()}
  if($digest -cne $Candidate.composeSha256){throw 'RUNTIME_PROFILE_COMPOSE_HASH_MISMATCH'}
  $targetCompose=Join-Path $directory ('compose-'+[Guid]::NewGuid().ToString('N')+'.json')
  $output=[IO.File]::Open($targetCompose,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
  try{$output.Write($bytes,0,$bytes.Length);$output.Flush($true)}finally{$output.Dispose();[Array]::Clear($bytes,0,$bytes.Length)}
  & $AssertProtected $targetCompose
  $published=$Candidate | ConvertTo-Json -Depth 100 | ConvertFrom-Json -AsHashtable
  $published.composeFile=$targetCompose
  $temporary=Join-Path $directory ('profile-'+[Guid]::NewGuid().ToString('N')+'.tmp')
  $content=[Text.UTF8Encoding]::new($false).GetBytes(($published|ConvertTo-Json -Depth 100))
  $output=[IO.File]::Open($temporary,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
  try{$output.Write($content,0,$content.Length);$output.Flush($true)}finally{$output.Dispose();[Array]::Clear($content,0,$content.Length)}
  & $AssertProtected $temporary
  if([IO.File]::Exists($ProfilePath)){
    & $AssertProtected $ProfilePath
    if($ExpectedProfileSha256 -cnotmatch '^[a-f0-9]{64}$' -or
      (Get-FileHash -LiteralPath $ProfilePath -Algorithm SHA256).Hash.ToLowerInvariant() -cne $ExpectedProfileSha256){throw 'RUNTIME_PROFILE_CAS_MISMATCH'}
    [IO.File]::Replace($temporary,$ProfilePath,[NullString]::Value)
  }else{
    if(-not [string]::IsNullOrEmpty($ExpectedProfileSha256)){throw 'RUNTIME_PROFILE_CAS_MISMATCH'}
    [IO.File]::Move($temporary,$ProfilePath)
  }
  & $AssertProtected $ProfilePath
  # Interrupted attempts may leave unreferenced immutable files, never a half-written profile pointer.
  return @{profilePath=$ProfilePath;profileSha256=(Get-FileHash -LiteralPath $ProfilePath -Algorithm SHA256).Hash.ToLowerInvariant();published=$true}
  }finally{$candidateInput.Dispose()}
}

function Get-RuntimeProfileBindInputs {
  param([System.Collections.IDictionary]$Service)
  $result=@()
  if(-not $Service.Contains('volumes')){return $result}
  foreach($mount in $Service.volumes){
    if($mount.type -cne 'bind'){continue}
    $source=[IO.Path]::GetFullPath([string]$mount.source)
    $item=Get-Item -LiteralPath $source -Force -ErrorAction Stop
    if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'RUNTIME_PROFILE_BIND_REPARSE'}
    $acl=Get-Acl -LiteralPath $source
    $result+=@{source=$source;target=[string]$mount.target;readOnly=($mount.Contains('read_only') -and $mount.read_only -eq $true);kind=if($item.PSIsContainer){'directory'}else{'file'};owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value;sddl=$acl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access -bor [Security.AccessControl.AccessControlSections]::Owner)}
  }
  return $result
}

function Assert-RuntimeProfileMountInputs {
  param(
    [Parameter(Mandatory)][System.Collections.IDictionary]$ProfileData,
    [Parameter(Mandatory)]$RenderedConfiguration,
    [Parameter(Mandatory)][scriptblock]$AssertPathChain,
    [Parameter(Mandatory)][scriptblock]$AssertProtected
  )
  $render=if($RenderedConfiguration -is [System.Collections.IDictionary]){$RenderedConfiguration}else{$RenderedConfiguration|ConvertTo-Json -Depth 100|ConvertFrom-Json -AsHashtable}
  $handles=[Collections.Generic.List[IDisposable]]::new()
  try{
    foreach($name in $ProfileData.services.Keys){
      $service=$ProfileData.services[$name]
      if(-not $service.Contains('bindInputs')){throw 'RUNTIME_PROFILE_BIND_INPUTS_MISSING'}
      $actual=@(Get-RuntimeProfileBindInputs $render.services[$name])
      $expected=@($service.bindInputs)
      if($actual.Count -ne $expected.Count){throw 'RUNTIME_PROFILE_BIND_INPUTS_CHANGED'}
      foreach($bind in $expected){
        if($bind.kind -cnotin @('file','directory') -or -not [IO.Path]::IsPathFullyQualified($bind.source)){throw 'RUNTIME_PROFILE_BIND_INPUTS_INVALID'}
        & $AssertPathChain $bind.source ($bind.kind -ceq 'directory')
        $matches=@($actual|Where-Object { $_.source -ceq $bind.source -and $_.target -ceq $bind.target })
        if($matches.Count -ne 1 -or (ConvertTo-RuntimeProfileCanonicalJson $matches[0]) -cne (ConvertTo-RuntimeProfileCanonicalJson $bind)){throw 'RUNTIME_PROFILE_BIND_INPUTS_CHANGED'}
        if($bind.kind -ceq 'file'){
          if($bind.target -cmatch '\.(crt|pem|key)$'){& $AssertProtected $bind.source}
          if($bind.readOnly){$handles.Add([IO.File]::Open($bind.source,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read))}
        }
      }
    }
    return ,$handles
  }catch{foreach($handle in $handles){$handle.Dispose()};throw}
}
