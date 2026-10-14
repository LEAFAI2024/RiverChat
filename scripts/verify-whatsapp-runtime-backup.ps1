#requires -Version 7.2
[CmdletBinding()]
param([Parameter(Mandatory)][string]$BackupRun,[Parameter(Mandatory)][string]$ManifestSha256,[switch]$ExecuteRestore)
try {
  . (Join-Path $PSScriptRoot 'native-whatsapp-backup.ps1')
  Invoke-NativeVerification $BackupRun $ManifestSha256 -ExecuteRestore:$ExecuteRestore | ConvertTo-Json -Compress
} catch {
  $code=if($_.Exception.Message -cmatch '^NATIVE_BACKUP_[A-Z_]+$'){$_.Exception.Message}else{'NATIVE_BACKUP_FAILED'}
  @{success=$false;error_code=$code;restore_verified=$false;execution_outcome='unverified';cleanup_outcome='unverified';manual_review_required=$true}|ConvertTo-Json -Compress
  exit 1
}
