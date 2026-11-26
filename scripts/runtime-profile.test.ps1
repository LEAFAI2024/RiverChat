$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'runtime-profile.ps1')
function Assert($condition,$code){if(-not $condition){throw $code}}
function Reject([scriptblock]$call,[string]$code){try{& $call;throw 'EXPECTED_REJECTION'}catch{if($_.Exception.Message -cne $code){throw}}}
$service=@{image='example:fixed';environment=@{LITERAL='$$unchanged'};healthcheck=@{test=@('CMD-SHELL','echo $$UNCHANGED')}}
$render=@{services=@{api=$service};networks=@{default=@{name='runtime_default'}}}
$renders=[ordered]@{api=$render}
$compiled=New-RuntimeProfileCompose -Project runtime -ServiceRenders $renders
Assert ($compiled.services.api.environment.LITERAL -ceq '$$unchanged') 'DOLLAR_DOUBLE_ESCAPED'
Assert-RuntimeProfileRenderEquivalent $renders $compiled
Reject {Assert-RuntimeProfileRenderEquivalent $renders @{services=@{}}} 'RUNTIME_PROFILE_SERVICE_SET_MISMATCH'
$conflicting=[ordered]@{api=$render;web=@{services=@{web=@{image='web:fixed'}};networks=@{default=@{name='different'}}}}
Reject {New-RuntimeProfileCompose -Project runtime -ServiceRenders $conflicting} 'RUNTIME_PROFILE_RESOURCE_CONFLICT'
$directory=Join-Path ([IO.Path]::GetTempPath()) ('runtime-profile-test-'+[Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($directory)
[void][IO.Directory]::CreateDirectory((Join-Path $directory 'private'))
$fixtureOwner=[Security.Principal.WindowsIdentity]::GetCurrent().User
$fixtureAcl=[Security.AccessControl.DirectorySecurity]::new();$fixtureAcl.SetAccessRuleProtection($true,$false);$fixtureAcl.SetOwner($fixtureOwner)
foreach($sid in @($fixtureOwner,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$fixtureAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))}
Set-Acl -LiteralPath $directory -AclObject $fixtureAcl
Set-Acl -LiteralPath (Join-Path $directory 'private') -AclObject $fixtureAcl
function Assert-FixtureProtection([string]$path){
 $actual=Get-Acl -LiteralPath $path
 Assert ($actual.GetOwner([Security.Principal.SecurityIdentifier]).Value -ceq $fixtureOwner.Value) 'FIXTURE_OWNER_CHANGED'
 foreach($rule in $actual.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
  Assert ($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -cin @($fixtureOwner.Value,'S-1-5-18')) 'FIXTURE_ACL_BROADENED'
 }
}
$paths=[Collections.Generic.List[string]]::new()
try{
 $compose=Join-Path $directory 'source.json';$paths.Add($compose)
 [IO.File]::WriteAllText($compose,($compiled|ConvertTo-Json -Depth 30))
 $profile=@{schemaVersion=1;project='runtime';projectDirectory=$directory;composeFile=$compose;composeSha256=(Get-FileHash $compose -Algorithm SHA256).Hash.ToLowerInvariant();services=@{api=@{image='example:fixed';imageId=('sha256:'+('e'*64));configHash=('a'*64)}}}
 $legacyEvidence=Join-Path $directory 'retired-compose-does-not-exist.json'
 $profile.services.api.migration=@{containerId=('c'*64);configFiles=@($legacyEvidence);configHash=('a'*64);imageRef='example:fixed'}
 Assert (-not [IO.File]::Exists($legacyEvidence)) 'LEGACY_FILE_UNEXPECTED'
 $lockPath=Join-Path $directory 'private/release-image-update.lock';$paths.Add($lockPath)
 $lock=[IO.File]::Open($lockPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
 $profilePath=Join-Path $directory 'private/runtime-profile.json';$paths.Add($profilePath)
 try{
  $published=Publish-RuntimeProfile $profile $profilePath '' $lock {param($p) if(-not(Test-Path -LiteralPath $p)){throw 'MISSING'}} {param($p)} $directory
  $read=Read-RuntimeProfile $profilePath {param($p)}
  try{
   Assert ($read.Data.composeFile -cne $compose) 'NOT_IMMUTABLE'
   $denied=$false
   try{[IO.File]::WriteAllText($read.Data.composeFile,'changed')}catch [IO.IOException]{$denied=$true}
   Assert $denied 'COMPOSE_INPUT_NOT_PINNED'
  }finally{$read.ComposeInputLock.Dispose();$read.ProfileInputLock.Dispose()}
  $bindFile=Join-Path $directory 'binding.conf';[IO.File]::WriteAllText($bindFile,'synthetic')
  $bindRender=@{services=@{api=@{volumes=@(@{type='bind';source=$bindFile;target='/synthetic.conf';read_only=$true})}}}
  $bindProfile=@{services=@{api=@{bindInputs=@(Get-RuntimeProfileBindInputs $bindRender.services.api)}}}
  $bindHandles=Assert-RuntimeProfileMountInputs $bindProfile $bindRender {param($p,$dir) Assert (Test-Path -LiteralPath $p) 'BIND_MISSING'} ${function:Assert-FixtureProtection}
  try{$denied=$false;try{[IO.File]::WriteAllText($bindFile,'changed')}catch [IO.IOException]{$denied=$true};Assert $denied 'BIND_NOT_PINNED'}finally{foreach($handle in $bindHandles){$handle.Dispose()}}
  $bindRender.services.api.volumes[0].read_only=$false
  Reject {Assert-RuntimeProfileMountInputs $bindProfile $bindRender {param($p,$dir)} {param($p)}} 'RUNTIME_PROFILE_BIND_INPUTS_CHANGED'
  $bindRender.services.api.volumes[0].read_only=$true
  $bindProfile.services.api.bindInputs[0].owner='wrong-owner'
  Reject {Assert-RuntimeProfileMountInputs $bindProfile $bindRender {param($p,$dir)} {param($p)}} 'RUNTIME_PROFILE_BIND_INPUTS_CHANGED'
  Assert (@(Get-RuntimeProfileBindInputs @{}).Count -eq 0) 'EMPTY_BIND_LIST_INVALID'
  $firstHash=$published.profileSha256
  $published=Publish-RuntimeProfile $profile $profilePath $firstHash $lock ${function:Assert-FixtureProtection} {param($p)} $directory
  Assert ($published.profileSha256 -cne $firstHash) 'EXISTING_POINTER_NOT_REPLACED'
  Assert-FixtureProtection $profilePath
  $secondRead=Read-RuntimeProfile $profilePath {param($p)}
  $secondRead.ComposeInputLock.Dispose();$secondRead.ProfileInputLock.Dispose()
  $badProfile=Get-Content -Raw -LiteralPath $profilePath|ConvertFrom-Json -AsHashtable
  $invalidImage=Get-Content -Raw -LiteralPath $profilePath|ConvertFrom-Json -AsHashtable
  $invalidImage.services.api.imageId='mutable-tag'
  $invalidImagePath=Join-Path $directory 'invalid-image-profile.json'
  [IO.File]::WriteAllText($invalidImagePath,($invalidImage|ConvertTo-Json -Depth 30))
  Reject {Read-RuntimeProfile $invalidImagePath {param($p)}} 'RUNTIME_PROFILE_SERVICE_INVALID'
  $badProfile.services.api.migration.configHash='b'*64
  $badPath=Join-Path $directory 'invalid-migration-profile.json'
  [IO.File]::WriteAllText($badPath,($badProfile|ConvertTo-Json -Depth 30))
  Reject {Read-RuntimeProfile $badPath {param($p)}} 'RUNTIME_PROFILE_MIGRATION_INVALID'
  Reject {Publish-RuntimeProfile $profile $profilePath ('b'*64) $lock {param($p)} {param($p)} $directory} 'RUNTIME_PROFILE_CAS_MISMATCH'
  Assert ((Get-FileHash $profilePath -Algorithm SHA256).Hash.ToLowerInvariant() -ceq $published.profileSha256) 'POINTER_CHANGED_ON_CAS_FAILURE'
  # Pending API intent may change desired hash while retaining exact old-container evidence.
  $pending=Get-Content -Raw -LiteralPath $profilePath|ConvertFrom-Json -AsHashtable
  $pendingCompose=Get-Content -Raw -LiteralPath $pending.composeFile|ConvertFrom-Json -AsHashtable
  foreach($name in @('web','admin-panel','mongodb','leaf-postgres')){
    $pending.services[$name]=@{image='example:fixed';imageId=('sha256:'+('e'*64));configHash=('a'*64)}
    $pendingCompose.services[$name]=@{image='example:fixed'}
  }
  $target='sha256:'+('d'*64)
  $pending.services.api.image=$target;$pending.services.api.imageId=$target;$pending.services.api.configHash='b'*64
  $pendingCompose.services.api.image=$target
  $prior=@();$i=0
  foreach($name in @('api','web','admin-panel','mongodb','leaf-postgres')){
    $i++;$id=if($name -ceq 'api'){'c'*64}else{('{0:x}' -f $i)*64}
    $prior+=@{name=$name;containerId=$id;imageRef='example:fixed';imageId=('sha256:'+('e'*64));configHash=('a'*64);configFiles=@($legacyEvidence);created='2026-11-27T00:00:00Z';startedAt='2026-11-27T00:00:00Z'}
  }
  $pending.transition=@{operationId=[Guid]::NewGuid().ToString('N');state='pending';service='api';sourceProfileSha256=$published.profileSha256;sourceComposeFile=$pending.composeFile;sourceComposeSha256=$pending.composeSha256;targetImage=$target;priorServices=$prior}
  $pendingComposePath=Join-Path $directory 'pending-compose.json'
  [IO.File]::WriteAllText($pendingComposePath,($pendingCompose|ConvertTo-Json -Depth 30))
  $pending.composeFile=$pendingComposePath;$pending.composeSha256=(Get-FileHash $pendingComposePath -Algorithm SHA256).Hash.ToLowerInvariant()
  $pendingPath=Join-Path $directory 'pending-profile.json'
  [IO.File]::WriteAllText($pendingPath,($pending|ConvertTo-Json -Depth 30))
  $readPending=Read-RuntimeProfile $pendingPath {param($p)}
  $readPending.ComposeInputLock.Dispose();$readPending.ProfileInputLock.Dispose()
  $pending.transition.priorServices[0].containerId='f'*64
  [IO.File]::WriteAllText($pendingPath,($pending|ConvertTo-Json -Depth 30))
  Reject {Read-RuntimeProfile $pendingPath {param($p)}} 'RUNTIME_PROFILE_MIGRATION_INVALID'
  $pending.transition.priorServices[0].name='web'
  Reject {Assert-RuntimeProfileTransition $pending} 'RUNTIME_PROFILE_TRANSITION_INVALID'
  $failed=$false
  try{Publish-RuntimeProfile $profile $profilePath $published.profileSha256 $lock {param($p)} {param($p) throw 'BASELINE_CHANGED'} $directory}catch{Assert ($_.Exception.Message -ceq 'BASELINE_CHANGED') 'WRONG_FAILURE';$failed=$true}
  Assert $failed 'FRESH_GUARD_NOT_CALLED'
 }finally{$lock.Dispose()}
 'RUNTIME_PROFILE_TESTS_PASSED'
}finally{
 # Only this fixture's flat, freshly created directory; no recursive traversal.
 foreach($file in [IO.Directory]::GetFiles((Join-Path $directory 'private'))){[IO.File]::Delete($file)}
 [IO.Directory]::Delete((Join-Path $directory 'private'))
 foreach($file in [IO.Directory]::GetFiles($directory)){[IO.File]::Delete($file)}
 [IO.Directory]::Delete($directory)
}
# Execute only the read-only process helper; never the exporter entry or Docker mutation.
$tokens=$null;$parseErrors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'export-runtime-profile.ps1'),[ref]$tokens,[ref]$parseErrors)
Assert (@($parseErrors).Count -eq 0) 'EXPORT_PARSE_FAILED'
$fn=$ast.Find({param($node)$node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq 'Invoke-ProfileDocker'},$false)
Invoke-Expression $fn.Extent.Text
$docker=(Get-Command pwsh.exe).Source;$context=@{values=@{}};$releaseNames=@()
$script:profileCleanupFailed=$false;$script:profileRemainingProcessId=$null
Reject {Invoke-ProfileDocker @('-NoProfile','-Command','Start-Sleep -Seconds 30') 200} 'RUNTIME_PROFILE_DOCKER_TIMEOUT'
Assert (-not $script:profileCleanupFailed -and $null -eq $script:profileRemainingProcessId) 'TIMEOUT_CLEANUP_NOT_CONFIRMED'
'RUNTIME_PROFILE_TIMEOUT_TEST_PASSED'
