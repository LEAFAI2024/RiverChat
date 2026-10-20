[CmdletBinding()]
param(
  [switch]$InstallStartupTask,
  [switch]$FromStartupTask,
  [switch]$CheckOnly,
  [switch]$Stop,
  [string[]]$StopServices,
  [string]$ApiImage,
  [string]$SourceSha256
)

$ErrorActionPreference = 'Stop'
$startup = Join-Path $PSScriptRoot 'scripts/start-native-runtime.ps1'
if (-not (Test-Path -LiteralPath $startup -PathType Leaf)) {
  throw 'RUNTIME_STARTUP_IMPLEMENTATION_MISSING'
}
& $startup @PSBoundParameters
