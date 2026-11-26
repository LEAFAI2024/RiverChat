const { test }=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {join}=require('node:path');
const helper=join(__dirname,'start-native-runtime.ps1');
function run(body){
const source=`$ErrorActionPreference='Stop';Set-StrictMode -Version Latest
$tokens=$null;$errors=$null;$ast=[Management.Automation.Language.Parser]::ParseFile('${helper.replaceAll("'","''")}',[ref]$tokens,[ref]$errors)
if($errors.Count){throw 'PARSE_FAILED'}
foreach($fn in $ast.FindAll({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst]},$false)){. ([scriptblock]::Create($fn.Extent.Text))}
. '${join(__dirname,'runtime-profile.ps1').replaceAll("'","''")}'
$script:priorRuntimeProfileData=$null;$script:resumeApiAlreadyActivated=$false;$script:runtimeMountInputLocks=$null;$script:reportedRuntimePhase=$null
${body}
exit 0`;
const r=spawnSync('pwsh.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(source,'utf16le').toString('base64')],{encoding:'utf8',timeout:30000,windowsHide:true});
assert.equal(r.status,0,r.stdout+'\n'+r.stderr);return r.stdout;
}
const setup=`
$fixture=Join-Path ([IO.Path]::GetTempPath()) ('runtime-entry-'+[guid]::NewGuid().ToString('N'));$runtimeRoot=$fixture
$private=Join-Path $fixture 'private';[void][IO.Directory]::CreateDirectory($private)
$profilePath=Join-Path $private 'runtime-profile.json';$composeFile=Join-Path $private 'old.json'
$names=@('api','web','admin-panel','mongodb','leaf-postgres');$services=@{};$render=@{name='riverchat';services=@{}};$script:records=@();$i=0
foreach($n in $names){$i++;$id=([string]$i)*64;$image='sha256:'+([string]$i)*64;$hash=([string]$i)*64;$oldPath='D:/retired-'+$n+'.yaml'
$services[$n]=@{image=$image;imageId=$image;configHash=$hash;migration=@{containerId=$id;configHash=$hash;imageRef=$image;configFiles=@($oldPath)}}
$render.services[$n]=@{image=$image}
$script:records+=,[pscustomobject]@{Id=$id;Image=$image;ImageRef=$image;ConfigHash=$hash;ConfigFiles=$oldPath;Service=$n;Project='riverchat';Created='created';StartedAt='started';Running=$true;Status='running'}
}
[IO.File]::WriteAllText($composeFile,($render|ConvertTo-Json -Depth 50))
$data=@{schemaVersion=1;project='riverchat';projectDirectory=$fixture;composeFile=$composeFile;composeSha256=(Get-FileHash $composeFile).Hash.ToLowerInvariant();services=$services;logRoot=$fixture;volumes=@('m','c','p');dependencies=@();ownedDependencies=@()}
[IO.File]::WriteAllText($profilePath,($data|ConvertTo-Json -Depth 50))
function Assert-RuntimeReleaseProtection {param($Path,[switch]$Directory)if(-not (Test-Path -LiteralPath $Path)){throw 'PROTECTED_INPUT_MISSING'}}
function Assert-RuntimePathChain {param($Path,[switch]$Directory)}
function Get-RuntimeProjectContainers {return $script:records}
function Invoke-BoundedCommand {param($Executable,$Arguments,$TimeoutSeconds)
 if($Arguments[0] -ceq 'image'){return $Arguments[-1]}
 $name=$Arguments[-1];$hash=if($name -ceq 'api'){'a'*64}else{$services[$name].configHash};return "$name $hash"
}
$script:runtimeUpdateLock=[IO.File]::Open((Join-Path $private 'release-image-update.lock'),[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
$script:runtimeProfile=$null
try{
Open-RuntimeStartupProfile
`;
const cleanup=`
}finally{Close-RuntimeStartupProfile;$script:runtimeUpdateLock.Dispose();Remove-Item -LiteralPath $fixture -Recurse -Force}
`;
test('one profile accepts exact migrated identities and rejects replacement IDs',()=>run(setup+`
$r=$script:records[0]
if(-not(Test-RuntimeServiceComposeFileSet $r.ConfigFiles $r.Service $r)){throw 'VALID_MIGRATION_REJECTED'}
$wrong=$r.PSObject.Copy();$wrong.Id='f'*64
if(Test-RuntimeServiceComposeFileSet $wrong.ConfigFiles $wrong.Service $wrong){throw 'REPLACEMENT_ACCEPTED'}
`+cleanup));
test('API profile publication persists pending intent across a fresh reader and preserves four services',()=>run(setup+`
$oldHash=Get-RuntimeFileHash $profilePath
Update-RuntimeStartupApiProfile ('sha256:'+('a'*64)) $oldHash
if(-not $script:runtimeProfile.Data.Contains('transition')){throw 'PENDING_MISSING'}
Close-RuntimeStartupProfile;$script:priorRuntimeProfileData=$null;Open-RuntimeStartupProfile
if($script:runtimeProfile.Data.transition.priorServices.Count -ne 5){throw 'PRIOR_IDENTITIES_MISSING'}
Assert-RuntimePendingApiBaseline $script:records $script:runtimeProfile.Data.transition
foreach($n in @('web','admin-panel','mongodb','leaf-postgres')){if($script:runtimeProfile.Data.services[$n].configHash -cne $services[$n].configHash){throw 'UNRELATED_CHANGED'}}
Update-RuntimeStartupApiProfile ('sha256:'+('a'*64)) (Get-RuntimeFileHash $profilePath)
if($script:resumeApiAlreadyActivated){throw 'OLD_API_MARKED_ACTIVATED'}
`+cleanup));
test('resume recognizes the already activated target and settles without another Compose operation',()=>run(setup+`
Update-RuntimeStartupApiProfile ('sha256:'+('a'*64)) (Get-RuntimeFileHash $profilePath)
$api=$script:records[0];$api.Id='b'*64;$api.Image='sha256:'+('a'*64);$api.ImageRef=$api.Image;$api.ConfigHash='a'*64;$api.ConfigFiles=$script:runtimeProfile.Data.composeFile;$api.StartedAt='activated'
Close-RuntimeStartupProfile;$script:priorRuntimeProfileData=$null;Open-RuntimeStartupProfile
Update-RuntimeStartupApiProfile ('sha256:'+('a'*64)) (Get-RuntimeFileHash $profilePath)
if(-not $script:resumeApiAlreadyActivated){throw 'ACTIVATION_NOT_RECOGNIZED'}
Complete-RuntimeApiProfileTransition
Close-RuntimeStartupProfile;Open-RuntimeStartupProfile
if($script:runtimeProfile.Data.Contains('transition') -or $script:runtimeProfile.Data.services.api.migration.containerId -cne $api.Id){throw 'SETTLE_NOT_PERSISTED'}
`+cleanup));
test('stale API CAS cannot publish any target',()=>run(setup+`
$hash=Get-RuntimeFileHash $profilePath
try{Update-RuntimeStartupApiProfile ('sha256:'+('a'*64)) ('0'*64);throw 'STALE_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_PROFILE_API_CAS_INVALID'){throw}}
if((Get-RuntimeFileHash $profilePath) -cne $hash){throw 'STALE_CHANGED_POINTER'}
`+cleanup));
const planHarness=`
$CheckOnly=$false;$Stop=$false;$InstallStartupTask=$false;$FromStartupTask=$false;$StopServices=@();$ApiImage='';$SourceSha256='';$script:stopServicesSpecified=$false
$script:runtimeUpdateLock=$null;$script:runtimeProfile=@{Data=@{services=@{api=@{}};dependencies=@();ownedDependencies=@()}};$script:priorRuntimeProfileData=$null;$script:resumeApiAlreadyActivated=$false
$runtimeRoot='D:/fixture';$repoRoot='D:/fixture';$profilePath='D:/fixture/private/runtime-profile.json';$script:reportedRuntimePhase=$null;$script:composeMutationAttempted=$false;$script:lastRuntimeCommandDiagnostic=$null
$script:up=@();$script:ownedStarts=0;$script:closed=0;$script:locked=0;$script:storageWrites=0;$script:settled=0
function Wait-RuntimeDocker {param($TimeoutSeconds)}
function Enter-RuntimeUpdateLock {$script:locked++}
function Exit-RuntimeUpdateLock {$script:locked--}
function Open-RuntimeStartupProfile {}
function Close-RuntimeStartupProfile {$script:closed++}
function Assert-NoPendingCooperativeStop {}
function Update-RuntimeStartupApiProfile {param($Image,$ExpectedHash)}
function Test-RuntimePrerequisites {[pscustomobject]@{volumes=@('m','c','p');logRoot='D:/logs'}}
function New-RuntimeStartupPlan {param($Release)[pscustomobject]@{ApiOnlyActivation=$false;ApiOnlyExpectedImage=$null;InvocationContainerIds=@();InvocationCreatedContainerIds=@();InvocationSnapshotVerified=$false}}
function Assert-RuntimeStartupBaseline {param($Plan,$Volumes)return @()}
function Assert-RuntimeApiOnlyBaseline {param($Records)}
function Record-RuntimeHostCapacity {}
function Test-Path {param($LiteralPath,$PathType)return $true}
function Start-RuntimeOwnedDependencies {$script:ownedStarts++}
function Set-RuntimeInvocationContainerBaseline {param($Plan,$Records)}
function Invoke-Compose {param($Arguments,$TimeoutSeconds)return 'api-id'}
function Invoke-RuntimeComposeMutation {param($Plan,$Volumes,$Arguments,$TimeoutSeconds)$script:up+=,@($Arguments)}
function Invoke-RuntimePostStartChecks {param($Release,$Previous,$Current,$Plan)}
function Complete-RuntimeApiProfileTransition {$script:settled++}
function Add-Content {param($LiteralPath,$Value)}
`;
test('actual startup function CheckOnly holds the lock and never starts owned dependencies or Compose',()=>run(planHarness+`
$CheckOnly=$true;Start-NativeRuntime
if($script:up.Count -or $script:ownedStarts -or $script:locked -or $script:closed -ne 1){throw 'CHECK_SIDE_EFFECT'}
`));
test('actual API update selects only API no-deps and never starts owned dependencies',()=>run(planHarness+`
$ApiImage='sha256:'+('a'*64);$SourceSha256='b'*64;Start-NativeRuntime
if($script:up.Count -ne 1 -or $script:ownedStarts -or $script:locked -or $script:settled -ne 1){throw 'API_SCOPE_INVALID'}
$args=@($script:up[0]);if($args[-1] -cne 'api' -or $args -cnotcontains '--no-deps'){throw 'API_DEPENDENCY_CASCADE'}
`));
test('actual normal cold start uses the declared owned dependency plan and one full core Compose invocation',()=>run(planHarness+`
Start-NativeRuntime
if($script:up.Count -ne 1 -or $script:ownedStarts -ne 1 -or $script:locked){throw 'COLD_PLAN_INVALID'}
if(@($script:up[0]) -ccontains '--force-recreate'){throw 'NORMAL_FORCE_RECREATE'}
`));
test('pending normal start cannot fall into a full core restart',()=>run(planHarness+`
$script:runtimeProfile.Data.transition=@{state='pending'}
try{Start-NativeRuntime;throw 'PENDING_STARTED'}catch{if($_.Exception.Message -cne 'RUNTIME_API_ACTIVATION_PENDING'){throw}}
if($script:up.Count -or $script:ownedStarts -or $script:locked){throw 'PENDING_MUTATED'}
`));
test('unavailable optional feature reports state and does not block normal text readiness',()=>run(`
$script:runtimeProfile=@{Data=@{dependencies=@(@{name='voice';containerNames=@('voice');health='running';startOnColdStart=$false;requiredFor=@()})}}
function Invoke-BoundedCommand {throw 'RUNTIME_COMMAND_FAILED'}
Test-RuntimeProfileDependencies
`));
const {mkdtempSync,mkdirSync,copyFileSync,rmSync,existsSync}=require('node:fs');
const {tmpdir}=require('node:os');
test('real public root rejects a missing profile before Docker and leaves no lock or fallback config',()=>{
 const fixture=mkdtempSync(join(tmpdir(),'runtime-public-entry-'));
 const scripts=join(fixture,'scripts');const privatePath=join(fixture,'infrastructure/runtime/private');mkdirSync(scripts,{recursive:true});mkdirSync(privatePath,{recursive:true});
 for(const n of ['start-native-runtime.ps1','runtime-profile.ps1','social-native-runtime.ps1'])copyFileSync(join(__dirname,n),join(scripts,n));
 copyFileSync(join(__dirname,'../start-leaf-chat.ps1'),join(fixture,'start-leaf-chat.ps1'));
 const q=privatePath.replaceAll("'","''");
 const setup=`$p=Get-Item -LiteralPath '${q}';$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;$a=[Security.AccessControl.DirectorySecurity]::new();$a.SetOwner($sid);$a.SetAccessRuleProtection($true,$false);$f=[Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit;$r=[Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::FullControl,$f,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow);[void]$a.AddAccessRule($r);[IO.FileSystemAclExtensions]::SetAccessControl($p,$a)`;
 try{
  let r=spawnSync('pwsh.exe',['-NoProfile','-Command',setup],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);
  const stablePwsh=spawnSync('pwsh.exe',['-NoProfile','-Command','[Diagnostics.Process]::GetCurrentProcess().MainModule.FileName'],{encoding:'utf8'}).stdout.trim();
  r=spawnSync(stablePwsh,['-NoProfile','-File',join(fixture,'start-leaf-chat.ps1'),'-CheckOnly'],{encoding:'utf8',timeout:15000,env:{...process.env,PATH:''}});
  assert.notEqual(r.status,0);assert.doesNotMatch(r.stdout,/phase=docker-readiness|RUNTIME_READY|RUNTIME_CHECK_PASSED/);assert.equal(existsSync(join(privatePath,'release-image-update.lock')),false);assert.equal(existsSync(join(privatePath,'runtime-profile.json')),false);
 }finally{rmSync(fixture,{recursive:true,force:true})}
});
test('actual startup settles an already running target after readiness without another up',()=>run(planHarness+`
$ApiImage='sha256:'+('a'*64);$SourceSha256='b'*64
function Update-RuntimeStartupApiProfile {param($Image,$ExpectedHash)$script:resumeApiAlreadyActivated=$true}
function Assert-RuntimeStartupBaseline {param($Plan,$Volumes)[pscustomobject]@{Service='api';Id='current-api'}}
function Set-RuntimeInvocationContainerSnapshot {param($Plan,$Volumes)}
Start-NativeRuntime
if($script:up.Count -or $script:ownedStarts -or $script:settled -ne 1 -or $script:locked){throw 'RESUME_RECREATED'}
`));
test('a second OS process resumes a persisted API intent after the first process releases its lock',()=>{
 let fixture;
 try{
  const output=run(setup+`
Update-RuntimeStartupApiProfile ('sha256:'+('a'*64)) (Get-RuntimeFileHash $profilePath)
[IO.File]::WriteAllText((Join-Path $fixture 'records.json'),($script:records|ConvertTo-Json -Depth 40))
[Console]::Out.WriteLine('FIXTURE='+$fixture)
}finally{Close-RuntimeStartupProfile;$script:runtimeUpdateLock.Dispose();Remove-Item -LiteralPath (Join-Path $private 'release-image-update.lock')}
`);
  fixture=output.split(/\r?\n/).find(x=>x.startsWith('FIXTURE=')).slice(8);
  const q=fixture.replaceAll("'","''");
  run(`
$runtimeRoot='${q}';$profilePath=Join-Path $runtimeRoot 'private/runtime-profile.json'
$script:records=@(Get-Content -LiteralPath (Join-Path $runtimeRoot 'records.json') -Raw|ConvertFrom-Json)
function Assert-RuntimeReleaseProtection {param($Path,[switch]$Directory)}
function Assert-RuntimePathChain {param($Path,[switch]$Directory)}
function Get-RuntimeProjectContainers {return $script:records}
function Invoke-BoundedCommand {param($Executable,$Arguments,$TimeoutSeconds)if($Arguments[0] -ceq 'image'){return $Arguments[-1]};throw 'UNEXPECTED_SECOND_PROCESS_MUTATION'}
$script:runtimeUpdateLock=$null;$script:runtimeProfile=$null
Enter-RuntimeUpdateLock
try{
Open-RuntimeStartupProfile
Update-RuntimeStartupApiProfile ('sha256:'+('a'*64)) (Get-RuntimeFileHash $profilePath)
if($script:resumeApiAlreadyActivated -or $script:runtimeProfile.Data.transition.priorServices.Count -ne 5){throw 'PROCESS2_RESUME_INVALID'}
}finally{Close-RuntimeStartupProfile;Exit-RuntimeUpdateLock}
`);
 }finally{if(fixture)rmSync(fixture,{recursive:true,force:true})}
});
test('healthy warm startup runs real post-start ID guards and does not recreate any core service',()=>run(planHarness+`
$script:runtimeProfile.Data.services=@{};$script:baseline=@();$i=0
foreach($name in @('api','web','admin-panel','mongodb','leaf-postgres')){$i++;$script:runtimeProfile.Data.services[$name]=@{configHash='h'};$script:baseline+=,[pscustomobject]@{Id=([string]$i)*64;Service=$name;Running=$true;ConfigHash='h'}}
function Assert-RuntimeStartupBaseline {param($Plan,$Volumes)return $script:baseline}
$post=$ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Invoke-RuntimePostStartChecks'},$false)
. ([scriptblock]::Create($post.Extent.Text))
$script:portChecks=0
function Assert-RuntimePorts {param($PreservedVolumes,[switch]$RequirePublishedPorts)$script:portChecks++}
function Invoke-BoundedCommand {param($Executable,$Arguments,$TimeoutSeconds)}
function Invoke-WebRequest {param($Uri,$TimeoutSec,$MaximumRedirection)[pscustomobject]@{StatusCode=200}}
Start-NativeRuntime
if($script:up.Count -or $script:ownedStarts -or $script:portChecks -ne 1){throw 'WARM_RECREATED_OR_SKIPPED_CHECKS'}
`));
test('the actual startup baseline accepts an exact partial core while retaining database volume ownership',()=>run(setup+`
$script:runtimeResolvedCompose=@{volumes=@{m=@{name='m'};c=@{name='c'};p=@{name='p'}};services=@{mongodb=@{volumes=@(@{type='volume';source='m';target='/data/db'},@{type='volume';source='c';target='/data/configdb'})};'leaf-postgres'=@{volumes=@(@{type='volume';source='p';target='/var/lib/postgresql/data'})}}}
$script:records=@($script:records|Where-Object Service -CNE 'api')
foreach($r in $script:records){$r|Add-Member WorkingDir $runtimeRoot;$r|Add-Member Mounts @()}
$mongo=@($script:records|Where-Object Service -CEQ 'mongodb')[0];$mongo.Mounts=@([pscustomobject]@{Type='volume';Name='m';Destination='/data/db';Source='/vol/m'},[pscustomobject]@{Type='volume';Name='c';Destination='/data/configdb';Source='/vol/c'})
$pg=@($script:records|Where-Object Service -CEQ 'leaf-postgres')[0];$pg.Mounts=@([pscustomobject]@{Type='volume';Name='p';Destination='/var/lib/postgresql/data';Source='/vol/p'})
$plan=New-RuntimeStartupPlan ([pscustomobject]@{volumes=@('p','c','m')})
$before=@(Assert-RuntimeStartupBaseline $plan @('p','c','m'))
if($before.Count -ne 4){throw 'PARTIAL_BASELINE_REJECTED'}
`+cleanup));
test('API intent ignores unrelated projects without claiming them as managed services',()=>run(setup+`
$script:records+=,[pscustomobject]@{Id='f'*64;Project='matter-center';Service='matter-service';Image='foreign';ImageRef='foreign';ConfigHash='f'*64;ConfigFiles='D:/foreign.yaml';Created='foreign';StartedAt='foreign';Running=$true;Status='running'}
Update-RuntimeStartupApiProfile ('sha256:'+('a'*64)) (Get-RuntimeFileHash $profilePath)
if($script:runtimeProfile.Data.transition.priorServices.Count -ne 5){throw 'FOREIGN_CAPTURED'}
`+cleanup));
test('same-image API reconciliation publishes intent without changing the selected image',()=>run(setup+`
function Invoke-BoundedCommand {param($Executable,$Arguments,$TimeoutSeconds)
 if($Arguments[0] -ceq 'image'){return $Arguments[-1]};$name=$Arguments[-1];return "$name $($services[$name].configHash)"
}
$selected=$script:runtimeProfile.Data.services.api.image
Update-RuntimeStartupApiProfile $selected (Get-RuntimeFileHash $profilePath)
if($script:runtimeProfile.Data.transition.targetImage -cne $selected -or $script:runtimeProfile.Data.services.api.image -cne $selected){throw 'SAME_IMAGE_RECONCILE_CHANGED_SELECTION'}
`+cleanup));
test('profile prerequisite validates external networks while accepting internal default network metadata',()=>run(setup+`
foreach($name in $script:runtimeProfile.Data.services.Keys){$script:runtimeProfile.Data.services[$name].bindInputs=@()}
$render.networks=@{default=@{name='riverchat_default'};matter=@{name='leaf-matter-private';external=$true}}
$script:networkChecks=0;$script:missingNetwork=$false
function Invoke-Compose {param($Arguments,$TimeoutSeconds)
 if($Arguments -contains '--format'){return ($render|ConvertTo-Json -Depth 40)}
 if($Arguments -contains '--hash'){$name=$Arguments[-1];return "$name $($services[$name].configHash)"}
 return ''
}
function Assert-RenderedRuntimePorts {param($Configuration)}
function Assert-RuntimePorts {param($PreservedVolumes,[switch]$RequirePublishedPorts)}
function Invoke-BoundedCommand {param($Executable,$Arguments,$TimeoutSeconds)
 if($Arguments[0] -ceq 'network'){$script:networkChecks++;if($script:missingNetwork){return 'different-network'};return $Arguments[-1]}
 if($Arguments[0] -ceq 'image'){return $Arguments[-1]}
 return $Arguments[-1]
}
$result=Test-RuntimePrerequisites
if($result.volumes.Count -ne 3 -or $script:networkChecks -ne 1){throw 'NETWORK_CONTRACT_INVALID'}
$script:missingNetwork=$true
try{[void](Test-RuntimePrerequisites);throw 'MISSING_NETWORK_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_PROFILE_NETWORK_MISSING'){throw}}
`+cleanup));
test('cooperative path checks traverse a real Windows drive root and terminate at its null parent',()=>run(`
$root=[IO.Path]::GetPathRoot([IO.Path]::GetTempPath())
$item=Get-Item -LiteralPath $root -Force
if($item -isnot [IO.DirectoryInfo] -or $null -ne $item.Parent){throw 'DRIVE_ROOT_FIXTURE_INVALID'}
$acl=Get-CooperativeStopAcl $item
$script:fixtureTrusted=@{}
$script:fixtureTrusted[$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value]=$true
foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){$script:fixtureTrusted[$rule.IdentityReference.Value]=$true}
function Get-CooperativeStopTrustedSids {return $script:fixtureTrusted}
$fn=$ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Assert-CooperativeStopPath'},$false)
$before=$fn.Extent.Text.Replace('    $parent = $item.Parent'+[char]10+'    $cursor = if ($null -ne $parent) { $parent.FullName } else { $null }','    $cursor = $item.Parent.FullName')
if($before -ceq $fn.Extent.Text){throw 'REGRESSION_FIXTURE_NOT_REVERTED'}
. ([scriptblock]::Create($before))
try{Assert-CooperativeStopPath -Path $root -Directory;throw 'OLD_NULL_PARENT_WAS_ACCEPTED'}catch{if($_.Exception.Message -notmatch 'FullName'){throw}}
. ([scriptblock]::Create($fn.Extent.Text))
Assert-CooperativeStopPath -Path $root -Directory
`));
