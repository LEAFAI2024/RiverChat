$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$tokens=$null;$errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'start-native-runtime.ps1'),[ref]$tokens,[ref]$errors)
if($errors.Count){throw 'NATIVE_PARSE_FAILED'}
foreach($name in @('Assert-RuntimePathChain','Assert-RuntimeReleaseProtection')){
  $fn=$ast.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq $name},$false)
  . ([scriptblock]::Create($fn.Extent.Text))
}
$runtimeRoot=Join-Path ([IO.Path]::GetTempPath()) ('runtime-publish-protection-'+[guid]::NewGuid().ToString('N'))
$private=Join-Path $runtimeRoot 'private';[void][IO.Directory]::CreateDirectory($private)
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$acl=[Security.AccessControl.DirectorySecurity]::new();$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
$flags=[Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit
[void]$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::FullControl,$flags,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))
[IO.FileSystemAclExtensions]::SetAccessControl((Get-Item -LiteralPath $private),$acl)
try{
 $file=Join-Path $private 'profile.json';[IO.File]::WriteAllText($file,'{}')
 $foreign=Join-Path $runtimeRoot 'outside.json';[IO.File]::WriteAllText($foreign,'{}')
 # This reproduces the old production caller with real protection, not a mock.
 try{& {param($p) Assert-RuntimeReleaseProtection $p} $private;throw 'OLD_DIRECTORY_CALLBACK_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_RELEASE_PATH_INVALID'){throw}}
 $commands=@($ast.FindAll({param($n)$n -is [Management.Automation.Language.CommandAst] -and $n.GetCommandName() -ceq 'Publish-RuntimeProfile'},$true))
 if($commands.Count -ne 2){throw 'PUBLISH_CALLSITE_COUNT_CHANGED'}
 foreach($command in $commands){
   $callback=$null
   for($i=0;$i -lt $command.CommandElements.Count;$i++){
     $element=$command.CommandElements[$i]
     if($element -is [Management.Automation.Language.CommandParameterAst] -and $element.ParameterName -ceq 'AssertProtected'){
       $argument=$command.CommandElements[$i+1]
       if($argument -isnot [Management.Automation.Language.ScriptBlockExpressionAst]){throw 'PUBLISH_CALLBACK_NOT_LITERAL'}
       $callback=$argument.ScriptBlock.GetScriptBlock()
     }
   }
   if($null -eq $callback){throw 'PUBLISH_PROTECTION_MISSING'}
   & $callback $private
   & $callback $file
   try{& $callback $foreign;throw 'OUTSIDE_PRIVATE_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_RELEASE_PATH_INVALID'){throw}}
 }
 $weak=Join-Path $private 'unsafe.json';[IO.File]::WriteAllText($weak,'{}')
 $weakAcl=Get-Acl -LiteralPath $weak
 [void]$weakAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new('S-1-5-11'),[Security.AccessControl.FileSystemRights]::Modify,[Security.AccessControl.AccessControlType]::Allow))
 [IO.FileSystemAclExtensions]::SetAccessControl((Get-Item -LiteralPath $weak),$weakAcl)
 foreach($command in $commands){
   for($i=0;$i -lt $command.CommandElements.Count;$i++){
     if($command.CommandElements[$i] -is [Management.Automation.Language.CommandParameterAst] -and $command.CommandElements[$i].ParameterName -ceq 'AssertProtected'){$callback=$command.CommandElements[$i+1].ScriptBlock.GetScriptBlock()}
   }
   try{& $callback $weak;throw 'UNTRUSTED_WRITE_ACCEPTED'}catch{if($_.Exception.Message -cne 'RUNTIME_RELEASE_ACL_NOT_OWNER_ONLY'){throw}}
 }
 [Console]::Out.WriteLine('RUNTIME_PUBLISH_PROTECTION_PASSED; callsites=2; realAcl=true; directoryAndFile=true; outsideRejected=true; unsafeAclRejected=true')
}finally{Remove-Item -LiteralPath $runtimeRoot -Recurse -Force}
