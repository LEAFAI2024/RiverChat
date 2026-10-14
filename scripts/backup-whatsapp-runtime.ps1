#requires -Version 7.2
[CmdletBinding()]
param([Parameter(Mandatory)][string]$PlanPath,[Parameter(Mandatory)][string]$PlanSha256,[switch]$ExecuteBackup)
try {
  . (Join-Path $PSScriptRoot 'native-whatsapp-backup.ps1')
  Invoke-NativeBackup $PlanPath $PlanSha256 -ExecuteBackup:$ExecuteBackup | ConvertTo-Json -Compress
} catch {
  $code=if($_.Exception.Message -cmatch '^NATIVE_BACKUP_[A-Z_]+$'){$_.Exception.Message}else{'NATIVE_BACKUP_FAILED'}
  @{success=$false;error_code=$code;backup_verified=$false;execution_outcome='unverified';cleanup_outcome='unverified';restore_verified=$false;manual_review_required=$true}|ConvertTo-Json -Compress
  exit 1
}
