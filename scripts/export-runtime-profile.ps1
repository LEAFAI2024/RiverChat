[CmdletBinding()]
param(
 [Parameter(Mandatory)][string]$RuntimeRoot,
 [Parameter(Mandatory)][string]$ContextFile,
 [Parameter(Mandatory)][string]$OutputDirectory,
 [Parameter(Mandatory)][string]$ExpectedApiRevision,
 [string]$ApiBaselineOverlay,
 [switch]$CheckOnly,
 [switch]$Publish,
 [string]$ExpectedProfileSha256,
 [Parameter(Mandatory)][string]$DependencyPolicyPath
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'runtime-profile.ps1')
if($CheckOnly -eq $Publish){throw 'RUNTIME_PROFILE_MODE_REQUIRED'}
function Assert-ProfilePath([string]$Path){
 $full=[IO.Path]::GetFullPath($Path);$part=$full
 while($part){if(Test-Path -LiteralPath $part){if((Get-Item -LiteralPath $part -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'RUNTIME_PROFILE_REPARSE_PATH'}};$parent=Split-Path $part -Parent;if($parent -ceq $part){break};$part=$parent}
}
function Assert-ProfileProtected([string]$Path){
 Assert-ProfilePath $Path
 $owner=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 $a=Get-Acl -LiteralPath $Path
 if($a.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $owner){throw 'RUNTIME_PROFILE_ACL_INVALID'}
 foreach($rule in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
  if($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -cnotin @($owner,'S-1-5-18')){throw 'RUNTIME_PROFILE_ACL_INVALID'}
 }
}
Assert-ProfilePath $RuntimeRoot
Assert-ProfileProtected $ContextFile
$lockPath=Join-Path $RuntimeRoot 'private/release-image-update.lock'
Assert-ProfilePath $lockPath
$operationLock=[IO.File]::Open($lockPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
$inputLocks=[Collections.Generic.List[IDisposable]]::new()
$inputPaths=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
function Pin-ProfileInput([string]$Path){
 Assert-ProfilePath $Path
 if($inputPaths.Add([IO.Path]::GetFullPath($Path))){$inputLocks.Add([IO.File]::Open($Path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read))}
}
$script:profileCleanupFailed=$false
$script:profileRemainingProcessId=$null
try {
Pin-ProfileInput $ContextFile
Pin-ProfileInput (Join-Path $RuntimeRoot 'private/release.env')
Pin-ProfileInput $DependencyPolicyPath
if($ApiBaselineOverlay){Pin-ProfileInput $ApiBaselineOverlay}
$docker=(Get-Command docker.exe).Source
$release=Join-Path $RuntimeRoot 'private/release.env'
$context=Get-Content -Raw -LiteralPath $ContextFile|ConvertFrom-Json -AsHashtable
if($context.version -ne 1 -or $context.values -isnot [hashtable]){throw 'RUNTIME_PROFILE_CONTEXT_INVALID'}
$releaseNames=@([IO.File]::ReadAllLines($release)|Where-Object {$_ -match '^([A-Za-z_][A-Za-z0-9_]*)='}|ForEach-Object {($_ -split '=',2)[0]})
function Invoke-ProfileDocker([string[]]$Arguments,[int]$TimeoutMilliseconds=120000) {
 $psi=[Diagnostics.ProcessStartInfo]::new($docker)
 $psi.UseShellExecute=$false;$psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true;$psi.CreateNoWindow=$true
 foreach($a in $Arguments){$psi.ArgumentList.Add($a)}
 foreach($key in $context.values.Keys){$psi.Environment[$key]=[string]$context.values[$key]}
 foreach($key in $releaseNames){[void]$psi.Environment.Remove($key)}
 $proc=[Diagnostics.Process]::new();$proc.StartInfo=$psi
 try{[void]$proc.Start();$stdout=$proc.StandardOutput.ReadToEndAsync();$stderr=$proc.StandardError.ReadToEndAsync();if(-not $proc.WaitForExit($TimeoutMilliseconds)){try{$proc.Kill($true)}catch{}
if(-not $proc.WaitForExit(10000)){$script:profileCleanupFailed=$true;$script:profileRemainingProcessId=$proc.Id;throw 'RUNTIME_PROFILE_DOCKER_CLEANUP_FAILED'}
throw 'RUNTIME_PROFILE_DOCKER_TIMEOUT'};$text=$stdout.GetAwaiter().GetResult();[void]$stderr.GetAwaiter().GetResult();if($proc.ExitCode -ne 0){throw 'RUNTIME_PROFILE_DOCKER_FAILED'};return $text}finally{$proc.Dispose()}
}
Assert-ProfilePath $OutputDirectory
if(Test-Path -LiteralPath $OutputDirectory){throw 'RUNTIME_PROFILE_OUTPUT_EXISTS'}
[void][IO.Directory]::CreateDirectory($OutputDirectory)
$identity=[Security.Principal.WindowsIdentity]::GetCurrent().User
$acl=[Security.AccessControl.DirectorySecurity]::new();$acl.SetAccessRuleProtection($true,$false);$acl.SetOwner($identity)
foreach($sid in @($identity,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))}
Set-Acl -LiteralPath $OutputDirectory -AclObject $acl
Assert-ProfileProtected $OutputDirectory
$names=@('api','web','admin-panel','mongodb','leaf-postgres');$renders=[ordered]@{};$baselines=[ordered]@{};$before=[ordered]@{}
foreach($name in $names){
 $raw=Invoke-ProfileDocker @('inspect',('riverchat-'+$name+'-1'));$record=@($raw|ConvertFrom-Json -AsHashtable)[0]
 if($name -ceq 'api' -and $record.Config.Labels.'org.opencontainers.image.revision' -cne $ExpectedApiRevision){throw 'RUNTIME_PROFILE_LIVE_CHANGED'}
 $before[$name]=@{id=$record.Id;image=$record.Image;configHash=$record.Config.Labels.'com.docker.compose.config-hash'}
 $files=@($record.Config.Labels.'com.docker.compose.project.config_files' -split ',')
 if($name -ceq 'api' -and $ApiBaselineOverlay){$files+=@($ApiBaselineOverlay)}
 $args=@('compose','--project-name','riverchat','--project-directory',$RuntimeRoot,'--env-file',$release)
 foreach($file in $files){Pin-ProfileInput $file;$args+=@('--file',$file)}
 $unresolved=Invoke-ProfileDocker ($args+@('config','--no-env-resolution','--format','json'))|ConvertFrom-Json -AsHashtable
 foreach($svc in $unresolved.services.Values){if($svc.Contains('env_file')){foreach($envFile in $svc.env_file){if($envFile -is [string]){Pin-ProfileInput $envFile}else{Pin-ProfileInput $envFile.path}}}}
 $hash=(Invoke-ProfileDocker ($args+@('config','--hash',$name))).Trim() -split '\s+'
 if($hash[-1] -cne $before[$name].configHash){throw 'RUNTIME_PROFILE_BASELINE_HASH_MISMATCH'}
 $renders[$name]=Invoke-ProfileDocker ($args+@('config','--format','json'))|ConvertFrom-Json -AsHashtable
 $bindInputs=@(Get-RuntimeProfileBindInputs $renders[$name].services[$name])
 foreach($bindInput in $bindInputs){Assert-ProfilePath $bindInput.source;if($bindInput.kind -ceq 'file' -and $bindInput.readOnly){Pin-ProfileInput $bindInput.source}}
 $baselines[$name]=@{bindInputs=$bindInputs;imageId=$record.Image;image=$renders[$name].services[$name].image;configHash=$before[$name].configHash;migration=@{containerId=$record.Id;configFiles=@($record.Config.Labels.'com.docker.compose.project.config_files' -split ',');configHash=$before[$name].configHash;imageRef=$record.Config.Image}}
}
$compose=New-RuntimeProfileCompose -Project riverchat -ServiceRenders $renders
$composePath=Join-Path $OutputDirectory 'compose.json'
[IO.File]::WriteAllText($composePath,($compose|ConvertTo-Json -Depth 100),[Text.UTF8Encoding]::new($false))
$args=@('compose','--project-name','riverchat','--project-directory',$RuntimeRoot,'--file',$composePath)
$candidate=Invoke-ProfileDocker ($args+@('config','--format','json'))|ConvertFrom-Json -AsHashtable
Assert-RuntimeProfileRenderEquivalent $renders $candidate
foreach($name in $names){
 $hash=(Invoke-ProfileDocker ($args+@('config','--hash',$name))).Trim() -split '\s+'
 if($hash[-1] -cne $before[$name].configHash){throw 'RUNTIME_PROFILE_COMPACT_HASH_MISMATCH'}
 $raw=Invoke-ProfileDocker @('inspect',('riverchat-'+$name+'-1'));$now=@($raw|ConvertFrom-Json -AsHashtable)[0]
 if($now.Id -cne $before[$name].id -or $now.Image -cne $before[$name].image -or $now.Config.Labels.'com.docker.compose.config-hash' -cne $before[$name].configHash){throw 'RUNTIME_PROFILE_LIVE_CHANGED'}
}
$metadata=Get-Content -Raw -LiteralPath $DependencyPolicyPath|ConvertFrom-Json -AsHashtable
if(-not $metadata.Contains('dependencies') -or -not $metadata.Contains('ownedDependencies') -or -not $metadata.Contains('logRoot') -or -not [IO.Path]::IsPathFullyQualified($metadata.logRoot)){throw 'RUNTIME_PROFILE_METADATA_INVALID'}
$seenContainers=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
foreach($dependency in $metadata.dependencies){
 if(-not $dependency.Contains('name') -or -not $dependency.Contains('containerNames') -or
   -not $dependency.Contains('requiredFor') -or $dependency.health -cnotin @('running','healthy') -or
   $dependency.startOnColdStart -ne $false -or @($dependency.containerNames).Count -eq 0){throw 'RUNTIME_PROFILE_DEPENDENCY_INVALID'}
 foreach($container in $dependency.containerNames){if($container -cnotmatch '^[A-Za-z0-9][A-Za-z0-9_.-]+$' -or -not $seenContainers.Add($container)){throw 'RUNTIME_PROFILE_DEPENDENCY_INVALID'}}
}
$volumes=@($candidate.volumes.Values|ForEach-Object {$_.name}|Sort-Object -CaseSensitive)
$profile=@{logRoot=$metadata.logRoot;volumes=$volumes;dependencies=$metadata.dependencies;ownedDependencies=$metadata.ownedDependencies;schemaVersion=1;project='riverchat';projectDirectory=$RuntimeRoot;composeFile=$composePath;composeSha256=(Get-FileHash -LiteralPath $composePath -Algorithm SHA256).Hash.ToLowerInvariant();services=$baselines}
[IO.File]::WriteAllText((Join-Path $OutputDirectory 'profile.json'),($profile|ConvertTo-Json -Depth 20),[Text.UTF8Encoding]::new($false))
# Receipt intentionally contains no render, environment, mount source, or secret-derived hash.
$receipt=@{schemaVersion=1;status='CHECK_ONLY_PASSED';services=$names;renderEquivalent=$true;serviceHashesMatched=$true;liveIdentityUnchanged=$true;activation=$false;profilePublished=$false;releaseLockHeld=$true}

if($Publish){
 $profileTarget=Join-Path $RuntimeRoot 'private/runtime-profile.json'
 $fresh={param($p)
  foreach($name in $names){$raw=Invoke-ProfileDocker @('inspect',('riverchat-'+$name+'-1'));$now=@($raw|ConvertFrom-Json -AsHashtable)[0];if($now.Id -cne $before[$name].id -or $now.Image -cne $before[$name].image -or $now.Config.Labels.'com.docker.compose.config-hash' -cne $before[$name].configHash){throw 'RUNTIME_PROFILE_LIVE_CHANGED'}}
 }
 [void](Publish-RuntimeProfile $profile $profileTarget $ExpectedProfileSha256 $operationLock ${function:Assert-ProfileProtected} $fresh $RuntimeRoot)
 $receipt.status='PROFILE_PUBLISHED';$receipt.profilePublished=$true
}
[IO.File]::WriteAllText((Join-Path $OutputDirectory 'receipt.json'),($receipt|ConvertTo-Json -Depth 10),[Text.UTF8Encoding]::new($false))
$receipt|ConvertTo-Json -Compress
} catch {
 if(Test-Path -LiteralPath $OutputDirectory){
  $safeCode=if($_.Exception.Message -cmatch '^RUNTIME_PROFILE_[A-Z_]+$'){$_.Exception.Message}else{'RUNTIME_PROFILE_FAILED'}
  $failed=@{schemaVersion=1;status='FAILED';code=$safeCode;activation=$false;profilePublished='unknown';releaseLockHeld=$true;cleanupFailed=$script:profileCleanupFailed;remainingProcessId=$script:profileRemainingProcessId}
  [IO.File]::WriteAllText((Join-Path $OutputDirectory 'receipt.json'),($failed|ConvertTo-Json -Depth 10),[Text.UTF8Encoding]::new($false))
 }
 throw
} finally {
 foreach($handle in $inputLocks){$handle.Dispose()}
 $operationLock.Dispose()
 if(-not $script:profileCleanupFailed){[IO.File]::Delete($lockPath)}
}
