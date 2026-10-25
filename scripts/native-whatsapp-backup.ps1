#requires -Version 7.2
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$privateRoot = Join-Path $repoRoot 'infrastructure/runtime/private'
$nativeRoot = Join-Path $privateRoot 'whatsapp-backups'
$worker = Join-Path $PSScriptRoot 'native-whatsapp-backup.cjs'
$script:nativeDockerPath = $null
$script:nativeDockerSha256 = $null

# Import only reviewed foundation functions, never their executable entrypoints.
$definitions = foreach ($entry in @(
  @{ file='backup-runtime.ps1'; names=@('Assert-NoReparseParents','Set-PrivateBackupDirectory','Assert-OwnedContainer','Assert-ExactDatabaseSet') },
  @{ file='verify-runtime-backup.ps1'; names=@('Assert-PrivatePath','Assert-Isolation') })) {
  $tokens=$null;$errors=$null
  $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $entry.file),[ref]$tokens,[ref]$errors)
  if ($errors.Count) { throw 'NATIVE_BACKUP_FOUNDATION_PARSE_FAILED' }
  foreach ($name in $entry.names) {
    $found=@($ast.FindAll({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq $name},$true))
    if ($found.Count -ne 1) { throw 'NATIVE_BACKUP_FOUNDATION_MISSING' }
    $found[0].Extent.Text
  }
}
. ([scriptblock]::Create(($definitions -join "`n")))
$mongoContainer='riverchat-mongodb-1';$pgContainer='riverchat-leaf-postgres-1'
$companyLineTables=[ordered]@{
  'leaf_whatsapp_company.lines'='tenant_id,line_id'
  'leaf_whatsapp_company.identity_generations'='tenant_id,line_id,generation'
  'leaf_whatsapp_company.identity_generation_events'='tenant_id,line_id,audit_id'
  'leaf_whatsapp_company.source_state'='tenant_id,line_id,identity_generation'
  'leaf_whatsapp_company.chats'='tenant_id,line_id,identity_generation,chat_id'
  'leaf_whatsapp_company.messages'='tenant_id,line_id,identity_generation,chat_id,message_id'
  'leaf_whatsapp_company.contacts'='tenant_id,line_id,identity_generation,chat_id,contact_id'
  'leaf_whatsapp_company.chat_preferences'='tenant_id,line_id,identity_generation,chat_id'
  'leaf_whatsapp_company.staff_profiles'='tenant_id,staff_profile_id'
  'leaf_whatsapp_company.offboarded_platform_users'='tenant_id,platform_user_id'
  'leaf_whatsapp_company.staff_profile_events'='tenant_id,staff_profile_id,audit_id'
  'leaf_whatsapp_company.admin_audit_events'='tenant_id,audit_id'
  'leaf_whatsapp_company.line_assignment_events'='tenant_id,line_id,sequence_number'
  'leaf_whatsapp_company.analysis_work_items'='tenant_id,line_id,identity_generation,work_item_id'
  'leaf_whatsapp_company.analysis_checkpoints'='tenant_id,line_id,identity_generation,pipeline_id'
  'leaf_whatsapp_company.legacy_migration_ledger'='snapshot_id'
  'leaf_whatsapp_company.legacy_migration_quarantine'='snapshot_id'
}
$companyLineTablesV1=[ordered]@{}
foreach($entry in $companyLineTables.GetEnumerator()){$companyLineTablesV1[$entry.Key]=$entry.Value}
$companyLineTables['leaf_whatsapp_company.source_scan_state']='tenant_id,line_id,identity_generation'
$companyLineTablesV2=[ordered]@{}
foreach($entry in $companyLineTables.GetEnumerator()){$companyLineTablesV2[$entry.Key]=$entry.Value}
$companyLineTables['leaf_whatsapp_company.line_policies']='tenant_id,line_id'
$companyLineTables['leaf_whatsapp_company.project_lines']='tenant_id,group_id,line_id'
$companyLineTables['leaf_whatsapp_company.line_grants']='tenant_id,group_id,line_id,river_user_id'
$companyLineTables['leaf_whatsapp_company.project_line_events']='tenant_id,audit_id'
$companyLineTables['leaf_whatsapp_company.line_enrollment_attempts']='tenant_id,account_id'
$companyLineTables['leaf_whatsapp_company.line_enrollments']='tenant_id,line_id,generation'
$companyLineTables['leaf_whatsapp_company.summary_state']='tenant_id,line_id,identity_generation'
$companyLineTables['leaf_whatsapp_company.daily_summaries']='tenant_id,line_id,identity_generation,local_date'
$companyLineTables['leaf_whatsapp_company.user_chat_preferences']='tenant_id,line_id,identity_generation,chat_id,river_user_id'

$companyLineTablesV3=[ordered]@{}
foreach($entry in $companyLineTables.GetEnumerator()){$companyLineTablesV3[$entry.Key]=$entry.Value}
$companyLineTables.Remove('leaf_whatsapp_company.line_grants')
$companyLineTables['leaf_whatsapp_company.companies']='tenant_id,company_id'
$companyLineTables['leaf_whatsapp_company.company_numbers']='tenant_id,company_id,line_id'
$companyLineTables['leaf_whatsapp_company.project_companies']='tenant_id,group_id,company_id'
$companyLineTables['leaf_whatsapp_company.registry_events']='tenant_id,audit_id'
$companyLineTables['leaf_whatsapp_company.number_user_assignments']='tenant_id,line_id'
$companyLineTables['leaf_whatsapp_company.number_user_assignment_events']='tenant_id,audit_id'

$companyLineTablesV5=[ordered]@{}
foreach($entry in $companyLineTables.GetEnumerator()){$companyLineTablesV5[$entry.Key]=$entry.Value}
$companyLineTablesV5['leaf_whatsapp_company.line_grants']='tenant_id,group_id,line_id,river_user_id'

$companyLineTablesV4=[ordered]@{}
foreach($entry in $companyLineTables.GetEnumerator()){$companyLineTablesV4[$entry.Key]=$entry.Value}
$companyLineTables['leaf_whatsapp_company.line_display_name_events']='tenant_id,audit_id'
$companyLineTablesV7=[ordered]@{}
foreach($entry in $companyLineTables.GetEnumerator()){$companyLineTablesV7[$entry.Key]=$entry.Value}
$companyLineTablesV7['leaf_whatsapp_company.line_grants']='tenant_id,group_id,line_id,river_user_id'

function Get-NativeCompanyTableMap {param([int]$Version)
  if($Version -eq 1){return ,$companyLineTablesV1}
  if($Version -eq 2){return ,$companyLineTablesV2}
  if($Version -eq 3){return ,$companyLineTablesV3}
  if($Version -eq 4){return ,$companyLineTablesV4}
  if($Version -eq 5){return ,$companyLineTablesV5}
  if($Version -eq 6){return ,$companyLineTables}
  if($Version -eq 7){return ,$companyLineTablesV7}
  throw 'NATIVE_BACKUP_COMPANY_TABLE_SET_INVALID'
}

# Core extensions are versioned independently of the company-line schema.
function Get-NativeCoreTableMap {param([int]$Version)
  $tables=[ordered]@{}
  if($Version -in @(1,2)){$tables['leaf_whatsapp.approved_replies']='tenant_id,river_user_id,account_id,approval_id'}
  if($Version -in @(2,3)){$tables['leaf_whatsapp.action_outbox']='id'}
  if($Version -notin @(0,1,2,3)){throw 'NATIVE_BACKUP_CORE_TABLE_SET_INVALID'}
  return ,$tables
}
function Get-NativeCoreTableSql {param([int]$Version)
  $tables=Get-NativeCoreTableMap $Version
  $pairs=foreach($entry in $tables.GetEnumerator()){
    $table=$entry.Key;$order=$entry.Value
    "'$table',(SELECT json_build_object('row_count',count(*),'row_fingerprint',md5(coalesce(string_agg(md5(to_jsonb(r)::text),'' ORDER BY $order),''))) FROM (SELECT * FROM $table ORDER BY $order LIMIT 100001) r)"
  }
  return $pairs -join ",`n"
}
function Get-NativeCoreTableSetMode {param([string]$PgId,[string]$User,[string]$Database)
  if($User -cne 'leaf_test' -and $User -cnotmatch '^verify_[a-f0-9]{32}$'){throw 'NATIVE_BACKUP_CORE_DATABASE_IDENTITY'}
  if($Database -cne 'leaf_app_g1b2_v2_20260929'){throw 'NATIVE_BACKUP_CORE_DATABASE_IDENTITY'}
  $sql="SELECT coalesce(json_agg(table_name ORDER BY table_name),'[]'::json) FROM information_schema.tables WHERE table_schema='leaf_whatsapp';"
  $shell='export PGPASSWORD="$POSTGRES_PASSWORD"; exec psql -X -q -A -t -U "$POSTGRES_USER" -d leaf_app_g1b2_v2_20260929 -v ON_ERROR_STOP=1 --file=-'
  $actual=@(Invoke-OwnedDockerProcess @('exec','-i',$PgId,'sh','-c',$shell) $sql|ConvertFrom-Json)
  return Resolve-NativeCoreTableSetVersion $actual
}
function Resolve-NativeCoreTableSetVersion {param([string[]]$Actual)
  $known=@('accounts','chats','messages','connections','preferences','summary_preferences','daily_summaries','manual_sends','uploads','approved_replies','action_outbox')
  if(@($actual|Where-Object {$_ -cnotin $known}).Count -gt 0){throw 'NATIVE_BACKUP_CORE_TABLE_SET_INVALID'}
  $approved='approved_replies' -cin $actual;$outbox='action_outbox' -cin $actual
  if($approved -and $outbox){return 2}
  if($approved){return 1}
  if($outbox){return 3}
  return 0
}
function Assert-NativeCoreTableSnapshot {param($Snapshot)
  $version=$Snapshot.core_table_set_version
  if(($version -isnot [int] -and $version -isnot [long]) -or $version -notin @(0,1,2,3) -or
    $null -eq $Snapshot.core_tables -or $Snapshot.core_tables -is [array]){throw 'NATIVE_BACKUP_CORE_TABLE_SET_INVALID'}
  $tables=Get-NativeCoreTableMap $version
  $actual=@($Snapshot.core_tables.PSObject.Properties|ForEach-Object Name|Sort-Object -CaseSensitive)
  if(($actual -join "`n") -cne (@($tables.Keys|Sort-Object -CaseSensitive) -join "`n")){throw 'NATIVE_BACKUP_CORE_TABLE_SET_INVALID'}
  foreach($table in $tables.Keys){
    $row=$Snapshot.core_tables.PSObject.Properties[$table].Value
    if($null -eq $row -or (@($row.PSObject.Properties|ForEach-Object Name|Sort-Object -CaseSensitive) -join ',') -cne 'row_count,row_fingerprint' -or
      ($row.row_count -isnot [int] -and $row.row_count -isnot [long]) -or $row.row_count -lt 0 -or $row.row_count -gt 100000 -or
      $row.row_fingerprint -isnot [string] -or $row.row_fingerprint -cnotmatch '^[a-f0-9]{32}$'){throw 'NATIVE_BACKUP_CORE_TABLE_SNAPSHOT_INVALID'}
  }
  return $true
}
function Assert-NativeCoreTables {param($Expected,$Actual)
  [void](Assert-NativeCoreTableSnapshot $Expected);[void](Assert-NativeCoreTableSnapshot $Actual)
  if($Expected.core_table_set_version -ne $Actual.core_table_set_version){throw 'NATIVE_BACKUP_CORE_TABLE_RESTORE_MISMATCH'}
  $tables=Get-NativeCoreTableMap $Expected.core_table_set_version;$counts=[ordered]@{}
  foreach($table in $tables.Keys){
    $before=$Expected.core_tables.PSObject.Properties[$table].Value;$after=$Actual.core_tables.PSObject.Properties[$table].Value
    if($before.row_count -ne $after.row_count -or $before.row_fingerprint -cne $after.row_fingerprint){throw 'NATIVE_BACKUP_CORE_TABLE_RESTORE_MISMATCH'}
    $counts[$table]=$after.row_count
  }
  return @{table_set_version=$Expected.core_table_set_version;tables=@($tables.Keys);row_counts=$counts}
}
function Assert-NativeManifestCoreTableSetVersion {param($Manifest)
  if($Manifest.format_version -eq 4){return $false}
  if($Manifest.format_version -ne 5){throw 'NATIVE_BACKUP_MANIFEST_INVALID'}
  Assert-NativeFields $Manifest @('core_table_set_version','snapshot')
  if(($Manifest.core_table_set_version -isnot [int] -and $Manifest.core_table_set_version -isnot [long]) -or
    $Manifest.core_table_set_version -notin @(0,1,2,3)){throw 'NATIVE_BACKUP_MANIFEST_INVALID'}
  [void](Assert-NativeCoreTableSnapshot $Manifest.snapshot)
  if($Manifest.core_table_set_version -ne $Manifest.snapshot.core_table_set_version){throw 'NATIVE_BACKUP_MANIFEST_INVALID'}
  return $true
}

function Get-NativeCompanyTableSql {param([int]$Version=6)
  # Bounded parity digest only; the paired logical dump retains SHA-256 integrity.
  $tables=Get-NativeCompanyTableMap $Version
  $pairs=foreach($entry in $tables.GetEnumerator()){
    $table=$entry.Key;$order=$entry.Value
    "'$table',(SELECT json_build_object('row_count',count(*),'row_fingerprint',md5(coalesce(string_agg(md5(to_jsonb(r)::text),'' ORDER BY $order),''))) FROM (SELECT * FROM $table ORDER BY $order LIMIT 100001) r)"
  }
  return $pairs -join ",`n"
}
function Test-NativeCompanyTableSetVersion {param($Value)
  return (($Value -is [int] -or $Value -is [long]) -and $Value -in @(0,1,2,3,4,5,6,7))
}
function Assert-NativeManifestCompanyTableSetVersion {param($Manifest)
  if(-not (Test-NativeCompanyTableSetVersion $Manifest.company_table_set_version) -or
    -not (Test-NativeCompanyTableSetVersion $Manifest.snapshot.company_table_set_version) -or
    $Manifest.company_table_set_version -ne $Manifest.snapshot.company_table_set_version){
    throw 'NATIVE_BACKUP_MANIFEST_INVALID'
  }
  return $true
}
function Get-NativeCompanyTableSetMode {param([string]$PgId,[string]$User,[string]$Database)
  $sql="SELECT json_build_object('schema_exists',EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='leaf_whatsapp_company'),'tables',coalesce((SELECT json_agg(table_name ORDER BY table_name) FROM information_schema.tables WHERE table_schema='leaf_whatsapp_company'),'[]'::json));"
  $shell='export PGPASSWORD="$POSTGRES_PASSWORD"; exec psql -X -q -A -t -U "$POSTGRES_USER" -d leaf_app_g1b2_v2_20260929 -v ON_ERROR_STOP=1 --file=-'
  if($User -cne 'leaf_test' -and $User -cnotmatch '^verify_[a-f0-9]{32}$'){throw 'NATIVE_BACKUP_COMPANY_DATABASE_IDENTITY'}
  if($Database -cne 'leaf_app_g1b2_v2_20260929'){throw 'NATIVE_BACKUP_COMPANY_DATABASE_IDENTITY'}
  $result=Invoke-OwnedDockerProcess @('exec','-i',$PgId,'sh','-c',$shell) $sql|ConvertFrom-Json
  $actual=@($result.tables|Sort-Object -CaseSensitive)
  if($result.schema_exists -ceq $false -and $actual.Count -eq 0){return 0}
  if($result.schema_exists -ceq $true){
    foreach($version in @(1,2,3,4,5,6,7)){
      $tables=Get-NativeCompanyTableMap $version
      $expected=@($tables.Keys|ForEach-Object {($_ -split '\.')[1]}|Sort-Object -CaseSensitive)
      if(($actual -join "`n") -ceq ($expected -join "`n")){return $version}
    }
  }
  throw 'NATIVE_BACKUP_COMPANY_TABLE_SET_INVALID'
}
function Assert-NativeCompanyTableSnapshot {
  param($Snapshot)
  if($null -eq $Snapshot -or -not (Test-NativeCompanyTableSetVersion $Snapshot.company_table_set_version) -or $null -eq $Snapshot.company_tables){
    throw 'NATIVE_BACKUP_COMPANY_TABLE_SET_INVALID'
  }
  $actualTables=@($Snapshot.company_tables.PSObject.Properties|ForEach-Object Name|Sort-Object -CaseSensitive)
  if($Snapshot.company_table_set_version -eq 0){
    if($actualTables.Count -ne 0){throw 'NATIVE_BACKUP_COMPANY_TABLE_SET_INVALID'}
    return $true
  }
  $tables=Get-NativeCompanyTableMap $Snapshot.company_table_set_version
  $requiredTables=@($tables.Keys|Sort-Object -CaseSensitive)
  if(($actualTables -join "`n") -cne ($requiredTables -join "`n")){throw 'NATIVE_BACKUP_COMPANY_TABLE_SET_INVALID'}
  foreach($table in $tables.Keys){
    $rowSnapshot=$Snapshot.company_tables.PSObject.Properties[$table].Value
    if($null -eq $rowSnapshot -or $rowSnapshot -is [array]){throw 'NATIVE_BACKUP_COMPANY_TABLE_SNAPSHOT_INVALID'}
    $properties=@($rowSnapshot.PSObject.Properties|ForEach-Object Name|Sort-Object -CaseSensitive)
    if(($properties -join "`n") -cne "row_count`nrow_fingerprint" -or
      (($rowSnapshot.row_count -isnot [long]) -and ($rowSnapshot.row_count -isnot [int])) -or
      $rowSnapshot.row_count -lt 0 -or $rowSnapshot.row_count -gt 100000 -or
      $rowSnapshot.row_fingerprint -isnot [string] -or $rowSnapshot.row_fingerprint -cnotmatch '^[a-f0-9]{32}$'){
      throw 'NATIVE_BACKUP_COMPANY_TABLE_SNAPSHOT_INVALID'
    }
  }
  return $true
}
function Assert-NativeCompanyTables {
  param($Expected,$Actual)
  [void](Assert-NativeCompanyTableSnapshot $Expected)
  [void](Assert-NativeCompanyTableSnapshot $Actual)
  if($Expected.company_table_set_version -ne $Actual.company_table_set_version){throw 'NATIVE_BACKUP_COMPANY_TABLE_RESTORE_MISMATCH'}
  if($Expected.company_table_set_version -eq 0){return @{table_set_version=0;tables=@();row_counts=[ordered]@{}}}
  $tables=Get-NativeCompanyTableMap $Expected.company_table_set_version
  $counts=[ordered]@{}
  foreach($table in $tables.Keys){
    $expectedRows=$Expected.company_tables.PSObject.Properties[$table].Value
    $actualRows=$Actual.company_tables.PSObject.Properties[$table].Value
    if($expectedRows.row_count -ne $actualRows.row_count -or $expectedRows.row_fingerprint -cne $actualRows.row_fingerprint){throw 'NATIVE_BACKUP_COMPANY_TABLE_RESTORE_MISMATCH'}
    $counts[$table]=$actualRows.row_count
  }
  return @{table_set_version=$Expected.company_table_set_version;tables=@($tables.Keys);row_counts=$counts}
}

function Invoke-NativeProcess {
  param([string]$Executable,[string[]]$Arguments,[string]$InputText='', [ValidateRange(1,900)][int]$TimeoutSeconds=30)
  $info=[Diagnostics.ProcessStartInfo]::new($Executable)
  $info.UseShellExecute=$false;$info.CreateNoWindow=$true
  [void]$info.Environment.Remove('NODE_OPTIONS');[void]$info.Environment.Remove('NODE_PATH')
  $info.RedirectStandardInput=$true;$info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true
  foreach($arg in $Arguments){[void]$info.ArgumentList.Add($arg)}
  $process=[Diagnostics.Process]::new();$process.StartInfo=$info;$started=$false
  try {
    if(-not $process.Start()){throw 'NATIVE_BACKUP_PROCESS_START_FAILED'}
    $started=$true
    $stdout=$process.StandardOutput.ReadToEndAsync();$stderr=$process.StandardError.ReadToEndAsync()
    $inputTask=$process.StandardInput.WriteAsync($InputText)
    if(-not $inputTask.Wait(5000)){throw 'NATIVE_BACKUP_INPUT_TIMEOUT_OUTCOME_UNVERIFIED'}
    $process.StandardInput.Close()
    if(-not $process.WaitForExit($TimeoutSeconds*1000)){throw 'NATIVE_BACKUP_TIMEOUT_OUTCOME_UNVERIFIED'}
    $text=$stdout.GetAwaiter().GetResult();$null=$stderr.GetAwaiter().GetResult()
    if($process.ExitCode -ne 0){
      try{$failure=$text|ConvertFrom-Json}catch{throw 'NATIVE_BACKUP_PROCESS_FAILED'}
      if($null -eq $failure){throw 'NATIVE_BACKUP_PROCESS_FAILED'}
      $property=$failure.PSObject.Properties['error_code']
      if($null -ne $property -and $property.Value -is [string] -and $property.Value -cmatch '^NATIVE_BACKUP_[A-Z_]+$'){throw $property.Value}
      throw 'NATIVE_BACKUP_PROCESS_FAILED'
    }
    return $text
  } finally {
    if($started -and -not $process.HasExited){
      try{$process.Kill($true);if(-not $process.WaitForExit(5000)){throw 'NATIVE_BACKUP_CLIENT_CLEANUP_FAILED_OUTCOME_UNVERIFIED'}}
      catch{throw 'NATIVE_BACKUP_CLIENT_CLEANUP_FAILED_OUTCOME_UNVERIFIED'}
    }
    $process.Dispose()
  }
}
function Invoke-OwnedDockerProcess {
  param([string[]]$Arguments,[string]$InputText='',[ValidateRange(1,900)][int]$TimeoutSeconds=30)
  if($script:nativeDockerPath -isnot [string] -or -not [IO.Path]::IsPathFullyQualified($script:nativeDockerPath) -or
    $script:nativeDockerSha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'NATIVE_BACKUP_DOCKER_PIN_REQUIRED'}
  Set-NativeDockerPin $script:nativeDockerPath $script:nativeDockerSha256
  Invoke-NativeProcess $script:nativeDockerPath $Arguments $InputText $TimeoutSeconds
}
function Invoke-OwnedDocker {param([string[]]$Arguments) Invoke-OwnedDockerProcess $Arguments}
function Get-NativeObject {param([string[]]$Arguments)
  $rows=@(Invoke-OwnedDocker $Arguments|ConvertFrom-Json)
  if($rows.Count -ne 1){throw 'NATIVE_BACKUP_INSPECT_IDENTITY'}
  return $rows[0]
}
function Assert-NativePrivate {param([string]$Path)
  Assert-PrivatePath $Path
  $sections=[Security.AccessControl.AccessControlSections]::Access -bor [Security.AccessControl.AccessControlSections]::Owner
  $acl=[IO.FileSystemAclExtensions]::GetAccessControl((Get-Item -LiteralPath $Path -Force),$sections)
  $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'NATIVE_BACKUP_PRIVATE_OWNER'}
  if((Get-Item -LiteralPath $Path) -is [IO.DirectoryInfo] -and -not $acl.AreAccessRulesProtected){throw 'NATIVE_BACKUP_PRIVATE_INHERITANCE'}
}
function Assert-NativeBackupOwnerSid {param([string]$ActualSid,[string]$ExpectedSid,[string]$ErrorCode)
  if($ActualSid -cne $ExpectedSid){throw $ErrorCode}
}
function Assert-NativeBackupOwner {param([string]$Path,[string]$ErrorCode='NATIVE_BACKUP_TRANSACTION_OWNER')
  $sections=[Security.AccessControl.AccessControlSections]::Access -bor [Security.AccessControl.AccessControlSections]::Owner
  $acl=[IO.FileSystemAclExtensions]::GetAccessControl((Get-Item -LiteralPath $Path -Force),$sections)
  $actualSid=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
  $expectedSid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  Assert-NativeBackupOwnerSid $actualSid $expectedSid $ErrorCode
}
# A process-wide exclusive handle is the active-backup lease; Windows releases it on process exit.
function Enter-NativeBackupLock {param([string]$Root)
  $fullRoot=[IO.Path]::GetFullPath($Root);Assert-NativePrivate $fullRoot
  $lockPath=[IO.Path]::GetFullPath((Join-Path $fullRoot '.native-whatsapp-backup.lock'))
  Assert-NoReparseParents $lockPath
  if(Test-Path -LiteralPath $lockPath){Assert-PrivatePath $lockPath;Assert-NativeBackupOwner $lockPath 'NATIVE_BACKUP_LOCK_OWNER'}
  try{$lock=[IO.File]::Open($lockPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)}
  catch [IO.IOException]{$win32=$_.Exception.HResult -band 0xffff;if($win32 -in @(32,33)){throw 'NATIVE_BACKUP_LOCK_BUSY'};throw 'NATIVE_BACKUP_LOCK_OPEN_FAILED'}
  try{
    Assert-PrivatePath $lockPath;Assert-NativeBackupOwner $lockPath 'NATIVE_BACKUP_LOCK_OWNER'
    if([IO.Path]::GetFullPath($lock.Name) -cne $lockPath){throw 'NATIVE_BACKUP_LOCK_PATH'}
    return $lock
  }catch{$lock.Dispose();throw}
}
function Assert-NativeBackupLock {param([string]$Root,[IO.FileStream]$Lock)
  if($null -eq $Lock -or $Lock.SafeFileHandle.IsClosed -or -not $Lock.CanRead -or -not $Lock.CanWrite){throw 'NATIVE_BACKUP_LOCK_REQUIRED'}
  $expected=[IO.Path]::GetFullPath((Join-Path ([IO.Path]::GetFullPath($Root)) '.native-whatsapp-backup.lock'))
  if([IO.Path]::GetFullPath($Lock.Name) -cne $expected){throw 'NATIVE_BACKUP_LOCK_REQUIRED'}
  Assert-PrivatePath $expected;Assert-NativeBackupOwner $expected 'NATIVE_BACKUP_LOCK_OWNER'
}
function Assert-NativeTransactionItem {param([string]$Path)
  Assert-PrivatePath $Path;Assert-NativeBackupOwner $Path 'NATIVE_BACKUP_TRANSACTION_OWNER'
}
function Get-NativeTransactionSnapshot {param([string]$Transaction,[int]$MaxEntries,[long]$MaxBytes)
  $rows=[Collections.Generic.List[object]]::new();$pending=[Collections.Generic.Stack[string]]::new();$entries=[long]0;$bytes=[long]0
  foreach($child in [IO.Directory]::EnumerateFileSystemEntries($Transaction)){
    $name=[IO.Path]::GetFileName($child);$attributes=[IO.File]::GetAttributes($child)
    if($name -cnotin @('whatsapp','whatsapp-uploads') -or -not($attributes -band [IO.FileAttributes]::Directory) -or
      $attributes -band [IO.FileAttributes]::ReparsePoint){throw 'NATIVE_BACKUP_TRANSACTION_INVALID'}
    Assert-NativeTransactionItem $child;$entries++
    if($entries -gt $MaxEntries){throw 'NATIVE_BACKUP_TRANSACTION_LIMIT'}
    $rows.Add([pscustomobject]@{path=$name;kind='directory';bytes=[long]0;sha256=''})
    $pending.Push($child)
  }
  while($pending.Count -gt 0){
    $directory=$pending.Pop()
    foreach($nested in [IO.Directory]::EnumerateFileSystemEntries($directory)){
      $attributes=[IO.File]::GetAttributes($nested)
      if($attributes -band [IO.FileAttributes]::ReparsePoint){throw 'NATIVE_BACKUP_TRANSACTION_REPARSE'}
      Assert-NativeTransactionItem $nested;$entries++
      if($entries -gt $MaxEntries){throw 'NATIVE_BACKUP_TRANSACTION_LIMIT'}
      $relative=$nested.Substring($Transaction.Length+1)
      if($attributes -band [IO.FileAttributes]::Directory){
        $rows.Add([pscustomobject]@{path=$relative;kind='directory';bytes=[long]0;sha256=''})
        $pending.Push($nested)
      }else{
        $length=[long]([IO.FileInfo]::new($nested).Length)
        if($length -gt ($MaxBytes-$bytes)){throw 'NATIVE_BACKUP_TRANSACTION_LIMIT'}
        $bytes+=$length
        $hash=(Get-FileHash -LiteralPath $nested -Algorithm SHA256).Hash.ToLowerInvariant()
        $rows.Add([pscustomobject]@{path=$relative;kind='file';bytes=$length;sha256=$hash})
      }
    }
  }
  return [pscustomobject]@{entries=@($rows.ToArray()|Sort-Object -Property path);count=$entries;bytes=$bytes}
}
function Remove-NativeBackupTransactionOrphans {param([string]$Root,[int]$MaxEntries,[long]$MaxBytes,[IO.FileStream]$Lock)
  if($MaxEntries -le 0 -or $MaxBytes -le 0){throw 'NATIVE_BACKUP_TRANSACTION_LIMIT'}
  $fullRoot=[IO.Path]::GetFullPath($Root);Assert-NativePrivate $fullRoot;Assert-NativeBackupLock $fullRoot $Lock;$removed=0
  foreach($archive in @(Get-ChildItem -LiteralPath $fullRoot -Directory -Force)){
    if($archive.Name -cnotmatch '^\d{8}T\d{6}Z-[a-f0-9]{32}$'){continue}
    if($archive.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'NATIVE_BACKUP_TRANSACTION_REPARSE'}
    $archivePath=[IO.Path]::GetFullPath($archive.FullName)
    if([IO.Path]::GetDirectoryName($archivePath) -cne $fullRoot){throw 'NATIVE_BACKUP_TRANSACTION_PATH'}
    Assert-NativePrivate $archivePath
    $archiveEntries=@(Get-ChildItem -LiteralPath $archivePath -Force)
    foreach($entry in $archiveEntries){
      if(-not $entry.Name.StartsWith('.native-whatsapp-transaction-',[StringComparison]::Ordinal)){continue}
      if($entry -isnot [IO.DirectoryInfo] -or $entry.Attributes -band [IO.FileAttributes]::ReparsePoint -or
        $entry.Name -cnotmatch '^\.native-whatsapp-transaction-[A-Za-z0-9_-]{6}$'){
        throw 'NATIVE_BACKUP_TRANSACTION_INVALID'
      }
      if($archiveEntries.Count -ne 1){throw 'NATIVE_BACKUP_TRANSACTION_NOT_ORPHAN'}
      $transaction=[IO.Path]::GetFullPath($entry.FullName)
      if([IO.Path]::GetDirectoryName($transaction) -cne $archivePath){throw 'NATIVE_BACKUP_TRANSACTION_PATH'}
      Assert-NativeTransactionItem $transaction
      $before=Get-NativeTransactionSnapshot $transaction $MaxEntries $MaxBytes
      $currentArchiveEntries=@(Get-ChildItem -LiteralPath $archivePath -Force)
      if($currentArchiveEntries.Count -ne 1 -or [IO.Path]::GetFullPath($currentArchiveEntries[0].FullName) -cne $transaction){throw 'NATIVE_BACKUP_TRANSACTION_CHANGED'}
      $after=Get-NativeTransactionSnapshot $transaction $MaxEntries $MaxBytes
      if((ConvertTo-Json -InputObject $before.entries -Depth 5 -Compress) -cne (ConvertTo-Json -InputObject $after.entries -Depth 5 -Compress) -or
        $before.count -ne $after.count -or $before.bytes -ne $after.bytes){throw 'NATIVE_BACKUP_TRANSACTION_CHANGED'}
      $finalArchiveEntries=@(Get-ChildItem -LiteralPath $archivePath -Force)
      if($finalArchiveEntries.Count -ne 1 -or [IO.Path]::GetFullPath($finalArchiveEntries[0].FullName) -cne $transaction){throw 'NATIVE_BACKUP_TRANSACTION_CHANGED'}
      Assert-NativeBackupLock $fullRoot $Lock;Assert-NativeTransactionItem $transaction
      [IO.Directory]::Delete($transaction,$true)
      if(Test-Path -LiteralPath $transaction){throw 'NATIVE_BACKUP_TRANSACTION_CLEANUP'}
      $removed++
    }
  }
  return $removed
}
function Read-NativePinnedJson {param([string]$Path,[string]$Hash)
  $full=[IO.Path]::GetFullPath($Path)
  if($Hash -cnotmatch '^[a-f0-9]{64}$' -or -not $full.StartsWith($privateRoot+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'NATIVE_BACKUP_PRIVATE_PIN_REQUIRED'}
  Assert-NativePrivate $full
  if((Get-FileHash -LiteralPath $full -Algorithm SHA256).Hash.ToLowerInvariant() -cne $Hash){throw 'NATIVE_BACKUP_PIN_CHANGED'}
  $text=Get-Content -LiteralPath $full -Raw
  $document=[System.Text.Json.JsonDocument]::Parse([string]$text)
  try{Assert-NativeJsonKeys $document.RootElement}finally{$document.Dispose()}
  return $text|ConvertFrom-Json
}
function Assert-NativeJsonKeys {param($Element)
  if($Element.ValueKind -eq [System.Text.Json.JsonValueKind]::Object){
    $keys=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach($property in $Element.EnumerateObject()){
      if(-not $keys.Add($property.Name)){throw 'NATIVE_BACKUP_DUPLICATE_JSON_FIELD'}
      Assert-NativeJsonKeys $property.Value
    }
  }elseif($Element.ValueKind -eq [System.Text.Json.JsonValueKind]::Array){foreach($item in $Element.EnumerateArray()){Assert-NativeJsonKeys $item}}
}
function Assert-NativeFields {param($Value,[string[]]$Fields)
  if($null -eq $Value){throw 'NATIVE_BACKUP_REQUIRED_FIELD_MISSING'}
  foreach($field in $Fields){
    $property=$Value.PSObject.Properties[$field]
    if($null -eq $property -or $null -eq $property.Value -or ($property.Value -is [string] -and ([string]::IsNullOrWhiteSpace($property.Value) -or $property.Value.Trim() -cne $property.Value))){throw 'NATIVE_BACKUP_REQUIRED_FIELD_MISSING'}
  }
}
function Convert-NativeUtc {param($Value)
  if($Value -is [datetime]){if($Value.Kind -ne [DateTimeKind]::Utc){throw 'NATIVE_BACKUP_FENCE_TIME_INVALID'};return $Value}
  if($Value -isnot [string] -or $Value -cnotmatch '^\d{4}-\d{2}-\d{2}T.+Z$'){throw 'NATIVE_BACKUP_FENCE_TIME_INVALID'}
  return [datetimeoffset]::Parse($Value).UtcDateTime
}
function Get-NativeTaskActionsSha256 {param($Actions)
  $json=ConvertTo-Json -InputObject @($Actions) -Depth 32 -Compress
  return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($json))).ToLowerInvariant()
}
function Get-NativeHardlinkInventory {param([string]$DataRoot)
  if($DataRoot -ine (Join-Path $repoRoot 'data/runtime')){throw 'NATIVE_BACKUP_SOURCE_ROOT'}
  $fsutil=Join-Path $env:WINDIR 'System32/fsutil.exe'
  Assert-NoReparseParents $fsutil
  $rows=[Collections.Generic.List[string]]::new()
  foreach($rootName in @('whatsapp','whatsapp-uploads')){
    $root=Join-Path $DataRoot $rootName
    foreach($file in @(Get-ChildItem -LiteralPath $root -File -Recurse -Force -ErrorAction Stop)){
      if($file.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'NATIVE_BACKUP_SOURCE_REPARSE'}
      $links=@(& $fsutil hardlink list $file.FullName 2>$null)
      if($LASTEXITCODE -ne 0 -or $links.Count -notin @(1,2)){throw 'NATIVE_BACKUP_HARDLINK_UNVERIFIED'}
      $self='\'+$file.FullName.Substring(3)
      if(@($links|Where-Object {$_ -ieq $self}).Count -ne 1){throw 'NATIVE_BACKUP_HARDLINK_UNVERIFIED'}
      if($links.Count -eq 2){
        $alias=@($links|Where-Object {$_ -ine $self})[0]
        if($alias -cnotmatch '^\\LIN_RD\\\.tmp\.driveupload\\[0-9]+$' -or
          -not (Test-Path -LiteralPath ('D:'+$alias) -PathType Leaf)){
          throw 'NATIVE_BACKUP_HARDLINK_UNVERIFIED'
        }
        $rows.Add($file.FullName.Substring($DataRoot.Length+1)+'='+$alias)
      }
    }
  }
  $ordered=@($rows|Sort-Object -CaseSensitive)
  $digest=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes(($ordered -join "`n")))).ToLowerInvariant()
  return @{sha256=$digest;count=$rows.Count}
}
function Set-NativeDockerPin {param([string]$Path,[string]$Sha256)
  if(-not [IO.Path]::IsPathFullyQualified($Path) -or $Path -cne [IO.Path]::GetFullPath($Path)){throw 'NATIVE_BACKUP_DOCKER_PATH'}
  if($Sha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'NATIVE_BACKUP_REQUIRED_PIN'}
  Assert-NoReparseParents $Path
  if((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() -cne $Sha256){throw 'NATIVE_BACKUP_DOCKER_PIN'}
  $script:nativeDockerPath=$Path
  $script:nativeDockerSha256=$Sha256
}
function Assert-NativePlan {param($Plan,[datetime]$Now=[datetime]::UtcNow)
  $fields=@('format_version','kind','host_name','external_writers_fenced','approval_ref','fence_id','established_utc','expires_utc','release_sha256','node_sha256','docker_sha256','logical_manifest_sha256','api_container_id','postgres_container_id','mongo_container_id','image_id','logical_run','max_entries','max_bytes','tasks','services','node_path','docker_path')
  Assert-NativeFields $Plan $fields
  if(@($Plan.PSObject.Properties).Count -ne $fields.Count){throw 'NATIVE_BACKUP_PLAN_SCHEMA'}
  if($Plan.format_version -ne 4 -or $Plan.kind -cne 'native-whatsapp-maintenance' -or $Plan.host_name -cne [Environment]::MachineName -or
    $Plan.external_writers_fenced -isnot [bool] -or -not $Plan.external_writers_fenced -or
    $Plan.approval_ref -isnot [string] -or [string]::IsNullOrWhiteSpace($Plan.approval_ref) -or
    $Plan.fence_id -cnotmatch '^[a-f0-9]{32}$'){throw 'NATIVE_BACKUP_FENCE_APPROVAL_REQUIRED'}
  foreach($key in @('established_utc','expires_utc')){
    if($Plan.$key -is [datetime]){if($Plan.$key.Kind -ne [DateTimeKind]::Utc){throw 'NATIVE_BACKUP_FENCE_TIME_INVALID'}}
    elseif($Plan.$key -isnot [string] -or $Plan.$key -cnotmatch '^\d{4}-\d{2}-\d{2}T.+Z$'){throw 'NATIVE_BACKUP_FENCE_TIME_INVALID'}
  }
  $since=Convert-NativeUtc $Plan.established_utc;$until=Convert-NativeUtc $Plan.expires_utc
  if($since -gt $Now -or $until -le $Now -or ($until-$since).TotalMinutes -gt 30){throw 'NATIVE_BACKUP_FENCE_EXPIRED'}
  foreach($key in @('release_sha256','node_sha256','docker_sha256','logical_manifest_sha256')){if($Plan.$key -cnotmatch '^[a-f0-9]{64}$'){throw 'NATIVE_BACKUP_REQUIRED_PIN'}}
  foreach($key in @('api_container_id','postgres_container_id','mongo_container_id')){if($Plan.$key -cnotmatch '^[a-f0-9]{64}$'){throw 'NATIVE_BACKUP_CONTAINER_PIN'}}
  if($Plan.image_id -cnotmatch '^sha256:[a-f0-9]{64}$' -or $Plan.logical_run -cnotmatch '^\d{8}T\d{6}Z-[a-f0-9]{32}$' -or
    $Plan.max_entries -lt 1 -or $Plan.max_entries -gt 100000 -or $Plan.max_bytes -lt 1 -or $Plan.max_bytes -gt 1073741824){throw 'NATIVE_BACKUP_LIMIT_OR_IMAGE_INVALID'}
  if($Plan.tasks -isnot [array] -or $Plan.services -isnot [array] -or $Plan.tasks.Count -gt 10000 -or $Plan.services.Count -gt 100){throw 'NATIVE_BACKUP_FENCE_INVENTORY_REQUIRED'}
  if(-not [IO.Path]::IsPathFullyQualified($Plan.node_path) -or $Plan.node_path -cne [IO.Path]::GetFullPath($Plan.node_path)){throw 'NATIVE_BACKUP_NODE_PATH'}
  Assert-NoReparseParents $Plan.node_path
  if((Get-FileHash -LiteralPath $Plan.node_path).Hash.ToLowerInvariant() -cne $Plan.node_sha256){throw 'NATIVE_BACKUP_NODE_PIN'}
  Set-NativeDockerPin $Plan.docker_path $Plan.docker_sha256
  $taskKeys=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach($entry in $Plan.tasks){
    if($null -eq $entry -or @($entry.PSObject.Properties).Count -ne 4 -or
      $entry.name -isnot [string] -or [string]::IsNullOrWhiteSpace($entry.name) -or
      $entry.path -isnot [string] -or $entry.path -cnotmatch '^\\(?:.*\\)?$' -or
      $entry.actions_sha256 -isnot [string] -or $entry.actions_sha256 -cnotmatch '^[a-f0-9]{64}$' -or
      $entry.repo_scoped -isnot [bool]){throw 'NATIVE_BACKUP_TASK_IDENTITY'}
    if(-not $taskKeys.Add($entry.path+[char]0+$entry.name)){throw 'NATIVE_BACKUP_FENCE_INVENTORY_REQUIRED'}
  }
}
function Read-NativeRelease {param([string]$Hash)
  $file=Join-Path $privateRoot 'release.env';Assert-NativePrivate $file
  if((Get-FileHash -LiteralPath $file).Hash.ToLowerInvariant() -cne $Hash){throw 'NATIVE_BACKUP_RELEASE_CHANGED'}
  $values=@{}
  foreach($line in [IO.File]::ReadAllLines($file)){
    if($line -cmatch "^(RIVERCHAT_IMAGE|RIVERCHAT_DATA_ROOT|RIVERCHAT_DATABASE)='([^'\x00-\x1f]+)'$"){
      if($values.ContainsKey($Matches[1])){throw 'NATIVE_BACKUP_RELEASE_DUPLICATE'};$values[$Matches[1]]=$Matches[2]
    }elseif($line -cmatch '^(RIVERCHAT_IMAGE|RIVERCHAT_DATA_ROOT|RIVERCHAT_DATABASE)='){throw 'NATIVE_BACKUP_RELEASE_LITERAL'}
  }
  if($values.Count -ne 3 -or $values.RIVERCHAT_DATA_ROOT -cne (Join-Path $repoRoot 'data/runtime') -or $values.RIVERCHAT_DATABASE -cne 'leaf_app_g1b2_v2_20260929'){throw 'NATIVE_BACKUP_RELEASE_IDENTITY'}
  $image=Get-NativeObject @('image','inspect',$values.RIVERCHAT_IMAGE)
  if($image.Id -cnotmatch '^sha256:[a-f0-9]{64}$' -or
    ($values.RIVERCHAT_IMAGE -cne $image.Id -and $values.RIVERCHAT_IMAGE -cnotin @($image.RepoDigests))){throw 'NATIVE_BACKUP_IMAGE_PIN'}
  $volumes=$image.Config.PSObject.Properties['Volumes']
  if($null -ne $volumes -and $null -ne $volumes.Value -and @($volumes.Value.PSObject.Properties).Count){throw 'NATIVE_BACKUP_IMAGE_VOLUMES_DENIED'}
  Assert-NoReparseParents $values.RIVERCHAT_DATA_ROOT
  return @{data=$values.RIVERCHAT_DATA_ROOT;image=$image.Id}
}
function Assert-NativeApi {param($Api,$Plan,$Release)
  if($Api.Id -cne $Plan.api_container_id -or $Api.Name -cne '/riverchat-api-1' -or $Api.Image -cne $Release.image -or
    $Api.State.Running -or $Api.State.Restarting -or $Api.State.Paused -or $Api.State.Status -cne 'exited'){throw 'NATIVE_BACKUP_API_NOT_STOPPED'}
  $labels=$Api.Config.Labels
  $composePaths=@([string]$labels.'com.docker.compose.project.config_files' -split ',')
  $expectedPaths=@((Join-Path $repoRoot 'infrastructure/runtime/compose.yaml'),
    (Join-Path $repoRoot 'infrastructure/runtime/voice-compose.yaml'))
  $composeOwned=$composePaths.Count -in @(1,2)
  if($composeOwned){
    for($index=0;$index -lt $composePaths.Count;$index++){
      if(-not [IO.Path]::IsPathFullyQualified($composePaths[$index]) -or
        [IO.Path]::GetFullPath($composePaths[$index]) -ine [IO.Path]::GetFullPath($expectedPaths[$index])){
        $composeOwned=$false
        break
      }
    }
  }
  if($labels.'com.docker.compose.project' -cne 'riverchat' -or $labels.'com.docker.compose.service' -cne 'api' -or
    -not $composeOwned){throw 'NATIVE_BACKUP_API_OWNERSHIP'}
  $mounts=@($Api.Mounts|Where-Object {$_.Destination -ceq '/app/data'})
  if($mounts.Count -ne 1 -or $mounts[0].Type -cne 'bind' -or $mounts[0].RW -ne $true -or [IO.Path]::GetFullPath($mounts[0].Source) -ine $Release.data -or
    @($Api.Mounts|Where-Object {$_.Destination.StartsWith('/app/data/')}).Count){throw 'NATIVE_BACKUP_SOURCE_MOUNT'}
}
function Convert-NativeProcessArguments {param([string]$CommandLine)
  if(-not ('NativeBackupArgv' -as [type])){
    Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class NativeBackupArgv { [DllImport("shell32.dll",CharSet=CharSet.Unicode)]static extern IntPtr CommandLineToArgvW(string s,out int n);[DllImport("kernel32.dll")]static extern IntPtr LocalFree(IntPtr p);public static string[] Parse(string s){int n;var p=CommandLineToArgvW(s,out n);if(p==IntPtr.Zero)throw new Exception("NATIVE_BACKUP_PROCESS_ARGUMENTS");try{var a=new string[n];for(int i=0;i<n;i++)a[i]=Marshal.PtrToStringUni(Marshal.ReadIntPtr(p,i*IntPtr.Size));return a;}finally{LocalFree(p);}}}'
  }
  [NativeBackupArgv]::Parse($CommandLine)
}
function Test-NativeCuaBootstrap {param([string[]]$Arguments,[string]$EntryHash,[string]$BootstrapHash,[string]$RuntimeId='a9ba6825a525118c')
  $profile=switch -CaseSensitive ($RuntimeId){
    'a9ba6825a525118c' {@{bootstrap='980f3f13e69297d356ae138401fa8a17fac7e47a2bdd49910d98ce97fc5f2540';kernel='e8c0a6195aaaa2de21ad80cf1e22bcba5b1ee4721f1f143fce76c5e24d3458ec';worker='a518a0d1cdeced0022737998e221dfc29b5c948d0be01e516ed4baa83534777c'}}
    '78fb63cda1a9e2b2' {@{bootstrap='22234fbe18102af6d12f07e4a040b1213e7c0f3225f356d05453e94c0cc4cff6';kernel='d8cc1d07dab419b63afab8c694c43c2e73b4f0393bc50f3ec0bb85d049397e3a';worker='79e4b531950976c1924a43be245cdc38066a611876b3a27f2d5ff097fb76a2d8'}}
    default {return $false}
  }
  if($BootstrapHash -cne $profile.bootstrap){return $false}
  if($Arguments.Count -eq 9){
    return ($Arguments[1] -ceq '--eval' -and $Arguments[3] -ceq '--experimental-vm-modules' -and
      [IO.Path]::GetFileName($Arguments[4]) -ceq 'kernel.js' -and $Arguments[5] -ceq '--session-id' -and
      $Arguments[6] -cmatch '^[a-f0-9]{32}$' -and $Arguments[7] -ceq '--working-dir' -and
      $Arguments[8] -ieq $repoRoot -and $EntryHash -ceq $profile.kernel)
  }
  if($Arguments.Count -eq 5){
    return ($Arguments[1] -ceq '--eval' -and [IO.Path]::GetFileName($Arguments[3]) -ceq 'trusted-worker.js' -and
      $Arguments[4] -ieq $repoRoot -and $EntryHash -ceq $profile.worker)
  }
  return $false
}
function Test-NativeCuaWorkspaceProcess {param($Process,$Processes)
  foreach($field in @('ExecutablePath','ParentProcessId','CommandLine')){if(-not $Process.PSObject.Properties[$field]){return $false}}
  $runtime=$null;$runtimeId=$null
  foreach($candidate in @('a9ba6825a525118c','78fb63cda1a9e2b2')){
    $candidateRoot=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) ('OpenAI/Codex/runtimes/cua_node/'+$candidate+'/bin')
    if($Process.ExecutablePath -ieq (Join-Path $candidateRoot 'node.exe')){$runtime=$candidateRoot;$runtimeId=$candidate;break}
  }
  if($null -eq $runtime){return $false}
  $node=Join-Path $runtime 'node.exe'
  if($Process.ExecutablePath -ine $node){return $false}
  $args=@(Convert-NativeProcessArguments $Process.CommandLine)
  if($args.Count -notin @(5,9) -or $args[0] -ine $node -or $args[1] -cne '--eval'){return $false}
  $entry=if($args.Count -eq 9){$args[4]}else{$args[3]}
  Assert-NoReparseParents $entry
  $entryHash=(Get-FileHash -LiteralPath $entry -Algorithm SHA256).Hash.ToLowerInvariant()
  $bootstrapHash=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($args[2]))).ToLowerInvariant()
  if(-not (Test-NativeCuaBootstrap $args $entryHash $bootstrapHash $runtimeId)){return $false}
  $parent=@($Processes|Where-Object ProcessId -EQ $Process.ParentProcessId)
  if($parent.Count -ne 1 -or $parent[0].Name -ine 'node_repl.exe' -or $parent[0].ExecutablePath -ine (Join-Path $runtime 'node_repl.exe')){return $false}
  $server=@($Processes|Where-Object ProcessId -EQ $parent[0].ParentProcessId)
  if($server.Count -ne 1 -or $server[0].ExecutablePath -ine $node){return $false}
  $serverArgs=@(Convert-NativeProcessArguments $server[0].CommandLine)
  $serverEntry=Join-Path $runtime 'node_modules/@oai/cua-repl/bin/cua-repl.mjs'
  if($serverArgs.Count -ne 2 -or $serverArgs[0] -ine $node -or $serverArgs[1] -ine $serverEntry){return $false}
  Assert-NoReparseParents $serverEntry
  return ((Get-FileHash -LiteralPath $serverEntry -Algorithm SHA256).Hash.ToLowerInvariant() -ceq '992174a5e637645aeb444adfdb1bae688e997bb84d7db07532f68e358e60f278')
}
function Assert-NativeFence {param($Plan,$Release)
  Assert-NativePlan $Plan
  if((Read-NativeRelease $Plan.release_sha256).image -cne $Plan.image_id){throw 'NATIVE_BACKUP_RELEASE_IMAGE_CHANGED'}
  Assert-NativeApi (Get-NativeObject @('inspect',$Plan.api_container_id)) $Plan $Release
  if(@(Get-NetTCPConnection -State Listen -ErrorAction Stop|Where-Object LocalPort -EQ 33080).Count){throw 'NATIVE_BACKUP_API_LISTENER'}
  $tasks=@(Get-ScheduledTask -ErrorAction Stop)
  $observedTaskKeys=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $plannedTasks=[Collections.Generic.Dictionary[string,object]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach($entry in $Plan.tasks){$plannedTasks.Add($entry.path+[char]0+$entry.name,$entry)}
  foreach($task in $tasks){
    $taskKey=[string]$task.TaskPath+[char]0+[string]$task.TaskName
    if(-not $observedTaskKeys.Add($taskKey)){throw 'NATIVE_BACKUP_FENCE_INVENTORY_REQUIRED'}
    if(-not $plannedTasks.ContainsKey($taskKey)){throw 'NATIVE_BACKUP_FENCE_INVENTORY_REQUIRED'}
    $taskPlan=$plannedTasks[$taskKey]
    if((Get-NativeTaskActionsSha256 $task.Actions) -cne $taskPlan.actions_sha256){throw 'NATIVE_BACKUP_FENCE_INVENTORY_REQUIRED'}
    $scoped=$taskPlan.repo_scoped -or $task.TaskName -ieq 'LEAF Local Chat Startup'
    foreach($action in $task.Actions){
      foreach($field in @('Execute','Arguments','WorkingDirectory')){
        $property=$action.PSObject.Properties[$field]
        if($null -ne $property -and $property.Value -is [string] -and $property.Value.Contains($repoRoot,[StringComparison]::OrdinalIgnoreCase)){$scoped=$true}
      }
    }
    if($scoped){
      if($task.State -cne 'Disabled'){throw 'NATIVE_BACKUP_TASK_WRITER'}
    }
  }
  if($observedTaskKeys.Count -ne $Plan.tasks.Count){throw 'NATIVE_BACKUP_FENCE_INVENTORY_REQUIRED'}
  foreach($entry in $Plan.tasks){
    if(-not $observedTaskKeys.Contains($entry.path+[char]0+$entry.name)){throw 'NATIVE_BACKUP_FENCE_INVENTORY_REQUIRED'}
  }
  $services=@(Get-CimInstance Win32_Service)
  foreach($service in $services){if($service.PathName -and $service.PathName.Contains($repoRoot,[StringComparison]::OrdinalIgnoreCase) -and ($service.State -cne 'Stopped' -or $service.StartMode -cne 'Disabled')){throw 'NATIVE_BACKUP_SERVICE_WRITER'}}
  foreach($name in $Plan.services){$found=@($services|Where-Object Name -CEQ $name);if($found.Count -ne 1 -or $found[0].State -cne 'Stopped' -or $found[0].StartMode -cne 'Disabled'){throw 'NATIVE_BACKUP_SERVICE_WRITER'}}
  $processes=@(Get-CimInstance Win32_Process)
  foreach($p in $processes){
    if($p.ProcessId -eq $PID){continue}
    if($p.Name -ieq 'wacli.exe'){throw 'NATIVE_BACKUP_HOST_WRITER'}
    if($p.CommandLine -and ($p.CommandLine.Contains($Release.data,[StringComparison]::OrdinalIgnoreCase) -or $p.CommandLine.Contains($repoRoot,[StringComparison]::OrdinalIgnoreCase))){
      if(-not (Test-NativeCuaWorkspaceProcess $p $processes)){throw 'NATIVE_BACKUP_HOST_WRITER'}
    }
  }
  $running=[string](Invoke-OwnedDocker @('ps','-q','--no-trunc'))
  if(-not [string]::IsNullOrWhiteSpace($running)){
    $containers=@(Invoke-OwnedDocker (@('inspect')+@($running.Trim() -split '\r?\n'))|ConvertFrom-Json)
    foreach($c in $containers){foreach($m in $c.Mounts){
      if($m.Type -ceq 'volume' -and $m.Name -cin @('leaf-login-g1a-mongodata-20260929','leaf-login-g1a-mongoconfig-20260929','leaf-login-g1a-pgdata-20260929') -and
        $c.Id -cnotin @($Plan.mongo_container_id,$Plan.postgres_container_id)){throw 'NATIVE_BACKUP_VOLUME_WRITER'}
      if($m.Type -ceq 'bind'){
        $source=[IO.Path]::GetFullPath($m.Source).TrimEnd('\','/');$data=$Release.data.TrimEnd('\','/')
        if($source -ieq $data -or $source.StartsWith($data+'\',[StringComparison]::OrdinalIgnoreCase) -or $data.StartsWith($source+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'NATIVE_BACKUP_CONTAINER_WRITER'}
      }
    }}
  }
  $pg=Assert-OwnedContainer $pgContainer @{'/var/lib/postgresql/data'='leaf-login-g1a-pgdata-20260929'} 'postgres:17-alpine'
  $mongo=Assert-OwnedContainer $mongoContainer @{'/data/db'='leaf-login-g1a-mongodata-20260929';'/data/configdb'='leaf-login-g1a-mongoconfig-20260929'} 'mongo:8.0.20'
  if($pg -cne $Plan.postgres_container_id -or $mongo -cne $Plan.mongo_container_id){throw 'NATIVE_BACKUP_DATABASE_CONTAINER_CHANGED'}
}
function Get-NativeSnapshot {param([string]$PgId)
  $mode=Get-NativeCompanyTableSetMode $PgId 'leaf_test' 'leaf_app_g1b2_v2_20260929'
  $companySql=if($mode -in @(1,2,3,4,5,6,7)){Get-NativeCompanyTableSql $mode}else{''}
  $coreMode=Get-NativeCoreTableSetMode $PgId 'leaf_test' 'leaf_app_g1b2_v2_20260929'
  $coreSql=Get-NativeCoreTableSql $coreMode
  $companyVersionSql=if($mode -in @(1,2,3,4,5,6,7)){[string]$mode}else{"CASE WHEN to_regnamespace('leaf_whatsapp_company') IS NULL THEN 0 ELSE -1 END"}
  $sql=@"
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='10s';
SET LOCAL TIME ZONE 'UTC';
SELECT json_build_object('database',current_database(),'role',current_user,
'system_identifier',(SELECT system_identifier::text FROM pg_control_system()),
'advisory_locks',(SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database())),
'other_sessions',(SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'),
'accounts',(SELECT coalesce(json_agg(r ORDER BY account_id),'[]'::json) FROM (SELECT * FROM leaf_whatsapp.accounts ORDER BY account_id LIMIT 10001) r),
'connections',(SELECT coalesce(json_agg(r ORDER BY account_id),'[]'::json) FROM (SELECT * FROM leaf_whatsapp.connections ORDER BY account_id LIMIT 10001) r),
'manual_sends',(SELECT coalesce(json_agg(r ORDER BY account_id,client_request_id),'[]'::json) FROM (SELECT * FROM leaf_whatsapp.manual_sends ORDER BY account_id,client_request_id LIMIT 10001) r),
'uploads',(SELECT coalesce(json_agg(r ORDER BY account_id,upload_id),'[]'::json) FROM (SELECT * FROM leaf_whatsapp.uploads ORDER BY account_id,upload_id LIMIT 10001) r),
'company_table_set_version',$companyVersionSql,
'company_tables',json_build_object($companySql),'core_table_set_version',$coreMode,'core_tables',json_build_object($coreSql));
ROLLBACK;
"@
  $shell='test "$POSTGRES_USER" = leaf_test && test "$POSTGRES_DB" = leaf_app_g1b2_v2_20260929 || exit 12; export PGPASSWORD="$POSTGRES_PASSWORD"; exec psql -X -q -A -t -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 --file=-'
  $text=Invoke-OwnedDockerProcess @('exec','-i',$PgId,'sh','-c',$shell) $sql
  $snapshot=$text|ConvertFrom-Json
  if($snapshot.company_table_set_version -ne $mode){throw 'NATIVE_BACKUP_COMPANY_TABLE_SET_INVALID'}
  if($snapshot.core_table_set_version -ne $coreMode){throw 'NATIVE_BACKUP_CORE_TABLE_SET_INVALID'}
  [void](Assert-NativeCoreTableSnapshot $snapshot)
  return $snapshot
}
function Get-NativeCompanyTableSnapshot {param([string]$PgId,[string]$Database,[string]$User)
  if($PgId -cnotmatch '^[a-f0-9]{64}$' -or $Database -cne 'leaf_app_g1b2_v2_20260929' -or $User -cnotmatch '^verify_[a-f0-9]{32}$'){throw 'NATIVE_BACKUP_COMPANY_DATABASE_IDENTITY'}
  $mode=Get-NativeCompanyTableSetMode $PgId $User $Database
  $companySql=if($mode -in @(1,2,3,4,5,6,7)){Get-NativeCompanyTableSql $mode}else{''}
  $coreMode=Get-NativeCoreTableSetMode $PgId $User $Database
  $coreSql=Get-NativeCoreTableSql $coreMode
  $companyVersionSql=if($mode -in @(1,2,3,4,5,6,7)){[string]$mode}else{"CASE WHEN to_regnamespace('leaf_whatsapp_company') IS NULL THEN 0 ELSE -1 END"}
  $sql=@"
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='10s';
SET LOCAL TIME ZONE 'UTC';
SELECT json_build_object('company_table_set_version',$companyVersionSql,'company_tables',json_build_object($companySql),'core_table_set_version',$coreMode,'core_tables',json_build_object($coreSql));
ROLLBACK;
"@
  $text=Invoke-OwnedDockerProcess @('exec','-i',$PgId,'psql','-X','-q','-A','-t','-U',$User,'-d',$Database,'-v','ON_ERROR_STOP=1','--file=-') $sql 30
  $snapshot=$text|ConvertFrom-Json
  if($snapshot.company_table_set_version -ne $mode){throw 'NATIVE_BACKUP_COMPANY_TABLE_SET_INVALID'}
  if($snapshot.core_table_set_version -ne $coreMode){throw 'NATIVE_BACKUP_CORE_TABLE_SET_INVALID'}
  [void](Assert-NativeCoreTableSnapshot $snapshot)
  return $snapshot
}
function Invoke-NativeWorker {param($Plan,$Request)
  $json=Invoke-NativeProcess $Plan.node_path @('--no-warnings',$worker) ($Request|ConvertTo-Json -Depth 100 -Compress) 900
  $result=$json|ConvertFrom-Json
  if($result.success -ne $true){throw 'NATIVE_BACKUP_WORKER_FAILED'}
  return $result
}
function Write-NativeJson {param([string]$Path,$Value)
  $stream=[IO.File]::Open($Path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
  try{Assert-PrivatePath $Path;$bytes=[Text.UTF8Encoding]::new($false).GetBytes(($Value|ConvertTo-Json -Depth 100 -Compress));$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
}
function Assert-NativeIsolation {param($Container,[string]$Name,[string]$Image,[string]$Archive)
  if($Container.State.Status -cnotin @('created','running','exited')){throw 'NATIVE_BACKUP_ISOLATION_DRIFT'}
  $mountCount=@($Container.Mounts).Count
  if($Container.Name -cne ('/'+$Name) -or $Container.Id -cnotmatch '^[a-f0-9]{64}$' -or $Container.Image -cne $Image -or
    $Container.Config.Labels.'riverchat.whatsapp-verification' -cne $Name -or $Container.HostConfig.NetworkMode -cne 'none' -or
    $Container.HostConfig.RestartPolicy.Name -cne 'no' -or $Container.HostConfig.Privileged -or $Container.Config.User -cne '1000:1000' -or
    -not $Container.HostConfig.ReadonlyRootfs -or $Container.HostConfig.Memory -ne 2147483648 -or $Container.HostConfig.PidsLimit -ne 64 -or
    $Container.HostConfig.NanoCpus -ne 1000000000 -or @($Container.Config.Entrypoint).Count -ne 1 -or $Container.Config.Entrypoint[0] -cne 'node' -or
    @($Container.HostConfig.CapDrop).Count -ne 1 -or $Container.HostConfig.CapDrop[0] -cne 'ALL' -or
    $Container.HostConfig.SecurityOpt -cnotcontains 'no-new-privileges' -or $mountCount -notin @(1,2) -or
    @($Container.HostConfig.PortBindings.PSObject.Properties).Count){throw 'NATIVE_BACKUP_ISOLATION_DRIFT'}
  $binds=@($Container.HostConfig.Mounts)
  if($binds.Count -ne 1 -or $binds[0].Type -cne 'bind' -or $binds[0].Target -cne '/backup' -or -not $binds[0].ReadOnly -or $binds[0].Source -cne $Archive){throw 'NATIVE_BACKUP_ISOLATION_BIND'}
  $tmp=@($Container.HostConfig.Tmpfs.PSObject.Properties)
  if($tmp.Count -ne 1 -or $tmp[0].Name -cne '/app/data' -or $tmp[0].Value -cne 'rw,nosuid,noexec,size=1073741824,uid=1000,gid=1000,mode=0700'){throw 'NATIVE_BACKUP_ISOLATION_TMPFS'}
  if(@($Container.Mounts|ForEach-Object Destination|Select-Object -Unique).Count -ne $mountCount){throw 'NATIVE_BACKUP_ISOLATION_MOUNTS'}
  foreach($mount in $Container.Mounts){if($mount.Destination -cnotin @('/backup','/app/data') -or
    ($mount.Destination -ceq '/backup' -and ($mount.Type -cne 'bind' -or $mount.RW -or $mount.Source -cne $Archive)) -or
    ($mount.Destination -ceq '/app/data' -and $mount.Type -cne 'tmpfs')){throw 'NATIVE_BACKUP_ISOLATION_MOUNTS'}}
}
function Assert-NativeCompanyPostgresIsolation {param($Container,[string]$Name,[string]$Image,[string]$Archive)
  if($Container.State.Status -cnotin @('created','running','exited')){throw 'NATIVE_BACKUP_COMPANY_RESTORE_ISOLATION'}
  $mountCount=@($Container.Mounts).Count
  if($Container.Name -cne ('/'+$Name) -or $Container.Id -cnotmatch '^[a-f0-9]{64}$' -or $Container.Image -cne $Image -or
    $Container.Config.Labels.'riverchat.whatsapp-company-verification' -cne $Name -or $Container.HostConfig.NetworkMode -cne 'none' -or
    $Container.HostConfig.RestartPolicy.Name -cne 'no' -or $Container.HostConfig.Privileged -or -not $Container.HostConfig.ReadonlyRootfs -or
    $Container.HostConfig.Memory -ne 2147483648 -or $Container.HostConfig.PidsLimit -ne 64 -or $Container.HostConfig.NanoCpus -ne 1000000000 -or
    @($Container.HostConfig.PortBindings.PSObject.Properties).Count -or @($Container.HostConfig.Mounts).Count -ne 1 -or
    $mountCount -notin @(1,4)){throw 'NATIVE_BACKUP_COMPANY_RESTORE_ISOLATION'}
  $bind=@($Container.HostConfig.Mounts)
  if($bind[0].Type -cne 'bind' -or $bind[0].Target -cne '/backup' -or -not $bind[0].ReadOnly -or $bind[0].Source -cne $Archive){throw 'NATIVE_BACKUP_COMPANY_RESTORE_BIND'}
  $expectedTmpfs=[ordered]@{
    '/var/lib/postgresql/data'='rw,nosuid,noexec,size=1073741824,mode=1777'
    '/var/run/postgresql'='rw,nosuid,noexec,size=16777216,mode=1777'
    '/tmp'='rw,nosuid,noexec,size=67108864,mode=1777'
  }
  $actualTmpfs=$Container.HostConfig.Tmpfs
  if(@($actualTmpfs.PSObject.Properties).Count -ne $expectedTmpfs.Count){throw 'NATIVE_BACKUP_COMPANY_RESTORE_TMPFS'}
  foreach($entry in $expectedTmpfs.GetEnumerator()){
    $actual=$actualTmpfs.PSObject.Properties[$entry.Key]
    if($null -eq $actual -or $actual.Value -cne $entry.Value){throw 'NATIVE_BACKUP_COMPANY_RESTORE_TMPFS'}
  }
  if(@($Container.Mounts|ForEach-Object Destination|Select-Object -Unique).Count -ne $mountCount){throw 'NATIVE_BACKUP_COMPANY_RESTORE_MOUNTS'}
  foreach($mount in $Container.Mounts){
    if($mount.Destination -cnotin @('/backup','/var/lib/postgresql/data','/var/run/postgresql','/tmp') -or
      ($mount.Destination -ceq '/backup' -and ($mount.Type -cne 'bind' -or $mount.RW -or $mount.Source -cne $Archive)) -or
      ($mount.Destination -cne '/backup' -and $mount.Type -cne 'tmpfs')){throw 'NATIVE_BACKUP_COMPANY_RESTORE_MOUNTS'}
  }
}
function Invoke-NativeIsolatedCompanyRestore {param($Manifest,[string]$Archive,[string]$Image)
  if($Image -cnotmatch '^sha256:[a-f0-9]{64}$' -or -not (Test-NativeCompanyTableSetVersion $Manifest.snapshot.company_table_set_version)){throw 'NATIVE_BACKUP_COMPANY_RESTORE_IDENTITY'}
  $imageObject=Get-NativeObject @('image','inspect',$Image)
  if($imageObject.Id -cne $Image){throw 'NATIVE_BACKUP_IMAGE_PIN'}
  $token=[guid]::NewGuid().ToString('N');$name='riverchat-wa-company-verify-'+$token;$id=$null
  $user='verify_'+$token;$database='leaf_app_g1b2_v2_20260929'
  try{
    $arguments=@('create','--pull','never','--name',$name,'--label',('riverchat.whatsapp-company-verification='+$name),
      '--network','none','--restart','no','--read-only','--memory','2g','--cpus','1','--pids-limit','64',
      '--mount',('type=bind,source='+$Archive+',target=/backup,readonly'),
      '--tmpfs','/var/lib/postgresql/data:rw,nosuid,noexec,size=1073741824,mode=1777',
      '--tmpfs','/var/run/postgresql:rw,nosuid,noexec,size=16777216,mode=1777',
      '--tmpfs','/tmp:rw,nosuid,noexec,size=67108864,mode=1777',
      '--env',('POSTGRES_USER='+$user),'--env',('POSTGRES_DB='+$user),'--env','POSTGRES_HOST_AUTH_METHOD=trust',$Image)
    $id=([string](Invoke-OwnedDocker $arguments)).Trim()
    if($id -cnotmatch '^[a-f0-9]{64}$'){throw 'NATIVE_BACKUP_COMPANY_RESTORE_CONTAINER_ID'}
    Assert-NativeCompanyPostgresIsolation (Get-NativeObject @('inspect',$id)) $name $Image $Archive
    [void](Invoke-OwnedDocker @('start',$id))
    $ready=$false
    for($attempt=0;$attempt -lt 60;$attempt++){
      $container=Get-NativeObject @('inspect',$id);Assert-NativeCompanyPostgresIsolation $container $name $Image $Archive
      if($container.State.Status -ceq 'exited'){throw 'NATIVE_BACKUP_COMPANY_DATABASE_EXITED'}
      try{
        [void](Invoke-OwnedDockerProcess @('exec',$id,'pg_isready','-h','127.0.0.1','-U',$user,'-d',$user) '' 10)
        $ready=$true;break
      }catch{
        if($_.Exception.Message -cne 'NATIVE_BACKUP_PROCESS_FAILED'){throw}
        Start-Sleep -Milliseconds 500
      }
    }
    if(-not $ready){throw 'NATIVE_BACKUP_COMPANY_DATABASE_NOT_READY'}
    [void](Invoke-OwnedDockerProcess @('exec',$id,'psql','-X','-q','-U',$user,'-d',$user,'-v','ON_ERROR_STOP=1','--file=/backup/logical/postgres-globals.sql') '' 900)
    [void](Invoke-OwnedDockerProcess @('exec',$id,'pg_restore','-U',$user,'--exit-on-error','--create',('--dbname='+$user),'/backup/logical/postgres-2.dump') '' 900)
    $actual=Get-NativeCompanyTableSnapshot $id $database $user
    $verified=Assert-NativeCompanyTables $Manifest.snapshot $actual
    if($Manifest.format_version -eq 5){$verified.core=Assert-NativeCoreTables $Manifest.snapshot $actual}
    return $verified
  }finally{
    $ids=@(([string](Invoke-OwnedDocker @('ps','-aq','--no-trunc','--filter',('label=riverchat.whatsapp-company-verification='+$name)))) -split '\r?\n'|Where-Object {$_})
    if($ids.Count -gt 1){throw 'NATIVE_BACKUP_COMPANY_RESTORE_CLEANUP_AMBIGUOUS'}
    if($ids.Count -eq 1){
      $owned=Get-NativeObject @('inspect',$ids[0]);Assert-NativeCompanyPostgresIsolation $owned $name $Image $Archive
      [void](Invoke-OwnedDocker @('rm','--force',$owned.Id))
    }
    if(-not [string]::IsNullOrWhiteSpace([string](Invoke-OwnedDocker @('ps','-aq','--filter',('label=riverchat.whatsapp-company-verification='+$name))))){throw 'NATIVE_BACKUP_COMPANY_RESTORE_CLEANUP_INCOMPLETE'}
  }
}
function Invoke-NativeIsolatedRestore {param($Manifest,[string]$Archive)
  $name='riverchat-wa-verify-'+[guid]::NewGuid().ToString('N');$id=$null
  try{
    $containerArguments=@('create','--pull','never','--name',$name,'--label',('riverchat.whatsapp-verification='+$name),'--network','none','--restart','no','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--user','1000:1000','--memory','2g','--cpus','1','--pids-limit','64','--mount',('type=bind,source='+$Archive+',target=/backup,readonly'),'--tmpfs','/app/data:rw,nosuid,noexec,size=1073741824,uid=1000,gid=1000,mode=0700','--entrypoint','node',$Manifest.image_id,'--no-warnings','-e',"const fs=require('fs');if(process.getuid()!==1000)throw Error('NATIVE_BACKUP_RESTORE_USER');const w=require('/backup/worker.cjs');const m=JSON.parse(fs.readFileSync('/backup/manifest.json'));console.log(JSON.stringify(w.run({mode:'restore',source:'/backup/data',destination:'/app/data',snapshot:m.snapshot,stores:m.stores,uploads:m.uploads,max_entries:m.max_entries,max_bytes:m.max_bytes})))")
    $id=([string](Invoke-OwnedDocker $containerArguments)).Trim()
    Assert-NativeIsolation (Get-NativeObject @('inspect',$id)) $name $Manifest.image_id $Archive
    $text=Invoke-OwnedDockerProcess @('start','--attach',$id) '' 900
    $completed=Get-NativeObject @('inspect',$id);Assert-NativeIsolation $completed $name $Manifest.image_id $Archive
    if($completed.State.Status -cne 'exited' -or $completed.State.ExitCode -ne 0){throw 'NATIVE_BACKUP_RESTORE_EXIT_FAILED'}
    $result=$text|ConvertFrom-Json;if($result.success -ne $true){throw 'NATIVE_BACKUP_RESTORE_FAILED'}
    $result|Add-Member -NotePropertyName isolated_container_id -NotePropertyValue $id
    return $result
  }finally{
    $ids=@(([string](Invoke-OwnedDocker @('ps','-aq','--no-trunc','--filter',('name=^/'+$name+'$')))) -split '\r?\n'|Where-Object {$_})
    if($ids.Count -gt 1){throw 'NATIVE_BACKUP_CLEANUP_AMBIGUOUS'}
    if($ids.Count -eq 1){
      $owned=Get-NativeObject @('inspect',$ids[0]);Assert-NativeIsolation $owned $name $Manifest.image_id $Archive
      [void](Invoke-OwnedDocker @('rm','--force',$owned.Id))
    }
    if(-not [string]::IsNullOrWhiteSpace([string](Invoke-OwnedDocker @('ps','-aq','--filter',('name=^/'+$name+'$'))))){throw 'NATIVE_BACKUP_CLEANUP_INCOMPLETE'}
  }
}

function Get-NativeLogical {param($Plan)
  $root=Join-Path $privateRoot ('backups/'+$Plan.logical_run)
  $manifest=Read-NativePinnedJson (Join-Path $root 'manifest.json') $Plan.logical_manifest_sha256
  if($manifest.format_version -ne 2 -or $manifest.current_database -cne 'leaf_app_g1b2_v2_20260929' -or
    @($manifest.source_container_ids).Count -ne 2 -or $manifest.source_container_ids[0] -cne $Plan.mongo_container_id -or
    $manifest.source_container_ids[1] -cne $Plan.postgres_container_id -or @($manifest.source_image_ids).Count -ne 2 -or
    @($manifest.artifacts).Count -ne 8){throw 'NATIVE_BACKUP_LOGICAL_CONTRACT'}
  $created=Convert-NativeUtc $manifest.created_utc
  if($created -lt (Convert-NativeUtc $Plan.established_utc) -or $created -gt [datetime]::UtcNow){throw 'NATIVE_BACKUP_LOGICAL_OUTSIDE_FENCE'}
  $expected=@('mongo-1.archive.gz','mongo-2.archive.gz','postgres-globals.sql','postgres-1.dump','postgres-2.dump','postgres-3.dump','postgres-4.dump','postgres-5.dump')
  Assert-ExactDatabaseSet @($manifest.artifacts|ForEach-Object file) $expected
  foreach($artifact in $manifest.artifacts){
    $file=Join-Path $root $artifact.file;Assert-PrivatePath $file
    if($artifact.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $artifact.bytes -le 0 -or
      (Get-Item -LiteralPath $file).Length -ne $artifact.bytes -or (Get-FileHash -LiteralPath $file).Hash.ToLowerInvariant() -cne $artifact.sha256){throw 'NATIVE_BACKUP_LOGICAL_HASH'}
  }
  return @{root=$root;manifest=$manifest}
}
function Invoke-NativeBackup {param([string]$PlanPath,[string]$PlanSha256,[switch]$ExecuteBackup)
  if(-not $IsWindows){throw 'NATIVE_BACKUP_WINDOWS_REQUIRED'}
  $plan=Read-NativePinnedJson $PlanPath $PlanSha256;Assert-NativePlan $plan
  $release=Read-NativeRelease $plan.release_sha256
  if($release.image -cne $plan.image_id){throw 'NATIVE_BACKUP_PLAN_IMAGE'}
  Assert-NativeFence $plan $release
  $logical=Get-NativeLogical $plan
  $hardlinks=Get-NativeHardlinkInventory $release.data
  $snapshot=Get-NativeSnapshot $plan.postgres_container_id
  $snapshot|Add-Member -NotePropertyName captured_at -NotePropertyValue $plan.established_utc
  $request=@{mode='inspect-source';source=$release.data;snapshot=$snapshot;max_entries=$plan.max_entries;max_bytes=$plan.max_bytes}
  $inventory=Invoke-NativeWorker $plan $request
  Assert-NativeFence $plan $release
  $afterHardlinks=Get-NativeHardlinkInventory $release.data
  if($afterHardlinks.sha256 -cne $hardlinks.sha256 -or $afterHardlinks.count -ne $hardlinks.count){throw 'NATIVE_BACKUP_HARDLINK_CHANGED'}
  # Process command lines cannot prove the absence of every possible host writer.
  # Report only the scoped checks we actually performed; consistency is tested
  # again against source bytes and database snapshots during the real copy.
  if(-not $ExecuteBackup){return @{success=$true;backup_executed=$false;restore_verified=$false;
    known_writer_scan_passed=$true;operator_fence_attested=$true;writer_fence_verified=$false;
    session_network_verified=$false}}
  Assert-NoReparseParents $nativeRoot
  if(-not(Test-Path -LiteralPath $nativeRoot)){[void](New-Item -ItemType Directory -Path $nativeRoot)}
  Set-PrivateBackupDirectory $nativeRoot
  $backupLock=Enter-NativeBackupLock $nativeRoot
  try{
  $orphanTransactionsRemoved=Remove-NativeBackupTransactionOrphans $nativeRoot $plan.max_entries $plan.max_bytes $backupLock
  $run=[datetime]::UtcNow.ToString('yyyyMMddTHHmmssZ')+'-'+[guid]::NewGuid().ToString('N')
  $archive=Join-Path $nativeRoot $run
  [void](New-Item -ItemType Directory -Path $archive);Set-PrivateBackupDirectory $archive
  $handles=[Collections.Generic.List[IO.FileStream]]::new()
  try{
    foreach($rootName in @('whatsapp','whatsapp-uploads')){
      $rows=if($rootName -ceq 'whatsapp'){$inventory.stores}else{$inventory.uploads}
      foreach($row in $rows){if($row.type -ceq 'file'){
        $file=Join-Path (Join-Path $release.data $rootName) $row.path
        Assert-NoReparseParents $file
        $handles.Add([IO.File]::Open($file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read))
      }}
    }
    $destination=Join-Path $archive 'data'
    $request.mode='copy';$request.destination=$destination
    $copied=Invoke-NativeWorker $plan $request
    $afterHardlinks=Get-NativeHardlinkInventory $release.data
    if($afterHardlinks.sha256 -cne $hardlinks.sha256 -or $afterHardlinks.count -ne $hardlinks.count){throw 'NATIVE_BACKUP_HARDLINK_CHANGED'}
    if(($copied.stores|ConvertTo-Json -Depth 20 -Compress) -cne ($inventory.stores|ConvertTo-Json -Depth 20 -Compress) -or
      ($copied.uploads|ConvertTo-Json -Depth 20 -Compress) -cne ($inventory.uploads|ConvertTo-Json -Depth 20 -Compress)){throw 'NATIVE_BACKUP_SOURCE_CHANGED'}
    $logicalCopy=Join-Path $archive 'logical';[void](New-Item -ItemType Directory -Path $logicalCopy)
    foreach($name in @('manifest.json')+@($logical.manifest.artifacts|ForEach-Object file)){
      [IO.File]::Copy((Join-Path $logical.root $name),(Join-Path $logicalCopy $name),$false)
      if((Get-FileHash -LiteralPath (Join-Path $logical.root $name)).Hash -cne (Get-FileHash -LiteralPath (Join-Path $logicalCopy $name)).Hash){throw 'NATIVE_BACKUP_LOGICAL_COPY'}
    }
    [IO.File]::Copy($worker,(Join-Path $archive 'worker.cjs'),$false)
    Assert-NativeFence $plan $release
    $after=Get-NativeSnapshot $plan.postgres_container_id
    $after|Add-Member -NotePropertyName captured_at -NotePropertyValue $plan.established_utc
    if(($snapshot|ConvertTo-Json -Depth 100 -Compress) -cne ($after|ConvertTo-Json -Depth 100 -Compress)){throw 'NATIVE_BACKUP_DB_CHANGED'}
    $request.mode='inspect-source';$final=Invoke-NativeWorker $plan $request
    if(($final|ConvertTo-Json -Depth 30 -Compress) -cne ($inventory|ConvertTo-Json -Depth 30 -Compress)){throw 'NATIVE_BACKUP_SOURCE_CHANGED'}
    [void](Get-NativeLogical $plan)
    $afterHardlinks=Get-NativeHardlinkInventory $release.data
    if($afterHardlinks.sha256 -cne $hardlinks.sha256 -or $afterHardlinks.count -ne $hardlinks.count){throw 'NATIVE_BACKUP_HARDLINK_CHANGED'}
    $manifest=@{format_version=5;core_table_set_version=$snapshot.core_table_set_version;kind='native-whatsapp-backup';company_table_set_version=$snapshot.company_table_set_version;created_utc=[datetime]::UtcNow.ToString('o');fence_id=$plan.fence_id;
      approval_ref=$plan.approval_ref;plan_sha256=$PlanSha256;release_sha256=$plan.release_sha256;image_id=$release.image;
      node_path=$plan.node_path;node_sha256=$plan.node_sha256;docker_path=$plan.docker_path;docker_sha256=$plan.docker_sha256;max_entries=$plan.max_entries;max_bytes=$plan.max_bytes;
      logical_run=$plan.logical_run;logical_manifest_sha256=$plan.logical_manifest_sha256;snapshot=$snapshot;stores=$copied.stores;uploads=$copied.uploads;
      source_hardlink_inventory_sha256=$hardlinks.sha256;source_hardlink_count=$hardlinks.count;
      worker_sha256=(Get-FileHash -LiteralPath (Join-Path $archive 'worker.cjs')).Hash.ToLowerInvariant();backup_executed=$true;restore_verified=$false;session_network_verified=$false}
    foreach($file in @(Get-ChildItem -LiteralPath $archive -Recurse -Force)){Assert-PrivatePath $file.FullName}
    Assert-NativeFence $plan $release
    if((Get-FileHash -LiteralPath $PlanPath).Hash.ToLowerInvariant() -cne $PlanSha256){throw 'NATIVE_BACKUP_PLAN_CHANGED'}
    Write-NativeJson (Join-Path $archive 'manifest.json') $manifest
    return @{success=$true;backup_executed=$true;backup_run=$run;manifest_sha256=(Get-FileHash -LiteralPath (Join-Path $archive 'manifest.json')).Hash.ToLowerInvariant();restore_verified=$false;session_network_verified=$false;orphan_transactions_removed=$orphanTransactionsRemoved}
  }finally{foreach($handle in $handles){$handle.Dispose()}}
  }finally{$backupLock.Dispose()}
}
function Invoke-NativeVerification {param([string]$BackupRun,[string]$ManifestSha256,[switch]$ExecuteRestore)
  if(-not $IsWindows){throw 'NATIVE_BACKUP_WINDOWS_REQUIRED'}
  if($BackupRun -cnotmatch '^\d{8}T\d{6}Z-[a-f0-9]{32}$'){throw 'NATIVE_BACKUP_RUN_INVALID'}
  $archive=Join-Path $nativeRoot $BackupRun;Assert-NativePrivate $archive
  $manifest=Read-NativePinnedJson (Join-Path $archive 'manifest.json') $ManifestSha256
  Assert-NativeFields $manifest @('format_version','kind','company_table_set_version','backup_executed','image_id','node_path','node_sha256','docker_path','docker_sha256','worker_sha256','logical_run','logical_manifest_sha256','snapshot','stores','uploads','max_entries','max_bytes')
  [void](Assert-NativeManifestCompanyTableSetVersion $manifest)
  if($manifest.format_version -notin @(4,5) -or $manifest.kind -cne 'native-whatsapp-backup' -or -not (Test-NativeCompanyTableSetVersion $manifest.company_table_set_version) -or
    -not (Test-NativeCompanyTableSetVersion $manifest.snapshot.company_table_set_version) -or $manifest.backup_executed -ne $true -or
    $manifest.image_id -cnotmatch '^sha256:[a-f0-9]{64}$' -or $manifest.node_sha256 -cnotmatch '^[a-f0-9]{64}$' -or
    $manifest.docker_sha256 -cnotmatch '^[a-f0-9]{64}$' -or
    $manifest.worker_sha256 -cnotmatch '^[a-f0-9]{64}$' -or $manifest.logical_run -cnotmatch '^\d{8}T\d{6}Z-[a-f0-9]{32}$'){throw 'NATIVE_BACKUP_MANIFEST_INVALID'}
  [void](Assert-NativeCompanyTableSnapshot $manifest.snapshot)
  [void](Assert-NativeManifestCoreTableSetVersion $manifest)
  Assert-NoReparseParents $manifest.node_path
  if((Get-FileHash -LiteralPath $manifest.node_path).Hash.ToLowerInvariant() -cne $manifest.node_sha256){throw 'NATIVE_BACKUP_NODE_PIN'}
  Set-NativeDockerPin $manifest.docker_path $manifest.docker_sha256
  foreach($file in @(Get-ChildItem -LiteralPath $archive -Recurse -Force)){Assert-PrivatePath $file.FullName}
  $archivedWorker=Join-Path $archive 'worker.cjs'
  if((Get-FileHash -LiteralPath $archivedWorker).Hash.ToLowerInvariant() -cne $manifest.worker_sha256 -or
    (Get-FileHash -LiteralPath $worker).Hash.ToLowerInvariant() -cne $manifest.worker_sha256){throw 'NATIVE_BACKUP_WORKER_PIN'}
  $image=Get-NativeObject @('image','inspect',$manifest.image_id)
  if($image.Id -cne $manifest.image_id){throw 'NATIVE_BACKUP_IMAGE_PIN'}
  $volumes=$image.Config.PSObject.Properties['Volumes']
  if($null -ne $volumes -and $null -ne $volumes.Value -and @($volumes.Value.PSObject.Properties).Count){throw 'NATIVE_BACKUP_IMAGE_VOLUMES_DENIED'}
  # Require the paired logical run retained by the existing restore verifier;
  # bundled copies are additionally verified, never substituted for another run.
  $logicalRoot=Join-Path $privateRoot ('backups/'+$manifest.logical_run)
  $logical=Read-NativePinnedJson (Join-Path $logicalRoot 'manifest.json') $manifest.logical_manifest_sha256
  if((Get-FileHash -LiteralPath (Join-Path $archive 'logical/manifest.json')).Hash.ToLowerInvariant() -cne $manifest.logical_manifest_sha256){throw 'NATIVE_BACKUP_LOGICAL_HASH'}
  foreach($artifact in $logical.artifacts){
    if($artifact.file -cnotmatch '^(?:mongo-[12]\.archive\.gz|postgres-[1-5]\.dump|postgres-globals\.sql)$'){throw 'NATIVE_BACKUP_LOGICAL_CONTRACT'}
    foreach($root in @($logicalRoot,(Join-Path $archive 'logical'))){
      $file=Join-Path $root $artifact.file;Assert-PrivatePath $file
      if((Get-Item -LiteralPath $file).Length -ne $artifact.bytes -or (Get-FileHash -LiteralPath $file).Hash.ToLowerInvariant() -cne $artifact.sha256){throw 'NATIVE_BACKUP_LOGICAL_HASH'}
    }
  }
  $request=@{mode='inspect';source=(Join-Path $archive 'data');snapshot=$manifest.snapshot;max_entries=$manifest.max_entries;max_bytes=$manifest.max_bytes}
  $inventory=Invoke-NativeWorker $manifest $request
  if(($inventory.stores|ConvertTo-Json -Depth 20 -Compress) -cne ($manifest.stores|ConvertTo-Json -Depth 20 -Compress) -or
    ($inventory.uploads|ConvertTo-Json -Depth 20 -Compress) -cne ($manifest.uploads|ConvertTo-Json -Depth 20 -Compress)){throw 'NATIVE_BACKUP_ARCHIVE_HASH'}
  if(-not $ExecuteRestore){return @{success=$true;hashes_verified=$true;restore_executed=$false;restore_verified=$false;company_tables_restore_verified=$false;core_tables_restore_verified=$false;session_network_verified=$false}}
  $restore=Invoke-NativeIsolatedRestore $manifest $archive
  $token=[guid]::NewGuid().ToString('N')
  try {
    $pwshPath=(Get-Process -Id $PID).Path
    $dbText=Invoke-NativeProcess $pwshPath @('-NoProfile','-NonInteractive','-File',(Join-Path $PSScriptRoot 'verify-runtime-backup.ps1'),'-BackupRun',$manifest.logical_run,'-VerificationToken',$token,'-DockerPath',$manifest.docker_path,'-DockerSha256',$manifest.docker_sha256,'-ExecuteRestore') '' 900
  } finally { Remove-NativeDatabaseVerifiers $token $logical $logicalRoot }
  $db=$dbText|ConvertFrom-Json
  if($db.restore_verified -ne $true -or $db.cleanup_verified -ne $true){throw 'NATIVE_BACKUP_LOGICAL_RESTORE_FAILED'}
  $companyRestore=Invoke-NativeIsolatedCompanyRestore $manifest $archive $logical.source_image_ids[1]
  if((Get-FileHash -LiteralPath (Join-Path $archive 'manifest.json')).Hash.ToLowerInvariant() -cne $ManifestSha256){throw 'NATIVE_BACKUP_MANIFEST_CHANGED'}
  $verified=Invoke-NativeWorker $manifest $request
  if(($verified|ConvertTo-Json -Depth 30 -Compress) -cne ($inventory|ConvertTo-Json -Depth 30 -Compress)){throw 'NATIVE_BACKUP_ARCHIVE_CHANGED'}
  $report=@{success=$true;restore_executed=$true;restore_verified=$true;cleanup_verified=$true;logical_restore_verified=$true;
    core_tables_restore_verified=($manifest.format_version -eq 5);core_table_set_version=$(if($manifest.format_version -eq 5){$companyRestore.core.table_set_version}else{$null});
    core_tables=$(if($manifest.format_version -eq 5){$companyRestore.core.tables}else{@()});
    core_table_row_counts=$(if($manifest.format_version -eq 5){$companyRestore.core.row_counts}else{[ordered]@{}});
    company_tables_restore_verified=$true;company_table_set_version=$companyRestore.table_set_version;company_tables=$companyRestore.tables;
    company_table_row_counts=$companyRestore.row_counts;manifest_sha256=$ManifestSha256;created_utc=[datetime]::UtcNow.ToString('o');
    databases=$restore.databases;media=$restore.media;uploads=$restore.uploads;session_network_verified=$false}
  Write-NativeJson (Join-Path $archive ('verification-'+[guid]::NewGuid().ToString('N')+'.json')) $report
  return $report
}

function Remove-NativeDatabaseVerifiers {param([string]$Token,$Logical,[string]$LogicalRoot)
  if($Token -cnotmatch '^[a-f0-9]{32}$' -or @($Logical.source_image_ids).Count -ne 2){throw 'NATIVE_BACKUP_DB_CLEANUP_IDENTITY'}
  $ids=@(([string](Invoke-OwnedDocker @('ps','-aq','--no-trunc','--filter',('label=riverchat.backup-verification='+$Token)))) -split '\r?\n'|Where-Object {$_})
  foreach($id in $ids){
    $container=Get-NativeObject @('inspect',$id)
    $engine=if($container.Name -ceq ('/riverchat-restore-mongo-'+$Token)){'mongo'}elseif($container.Name -ceq ('/riverchat-restore-postgres-'+$Token)){'postgres'}else{throw 'NATIVE_BACKUP_DB_CLEANUP_IDENTITY'}
    $index=if($engine -ceq 'mongo'){0}else{1}
    $owner=@{Id=$id;Name=$container.Name.TrimStart('/');Image=$Logical.source_image_ids[$index];Engine=$engine}
    Assert-Isolation $container $owner $LogicalRoot $Token
    [void](Invoke-OwnedDocker @('rm','--force',$id))
  }
  if(-not [string]::IsNullOrWhiteSpace([string](Invoke-OwnedDocker @('ps','-aq','--filter',('label=riverchat.backup-verification='+$Token))))){throw 'NATIVE_BACKUP_DB_CLEANUP_INCOMPLETE'}
}
