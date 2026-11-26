[CmdletBinding()]
param(
  [switch]$InstallStartupTask,
  [switch]$FromStartupTask,
  [switch]$CheckOnly,
  [switch]$Stop,
  [string[]]$StopServices,
  [string]$ApiImage,
  [string]$SourceSha256,
  [string]$LegacyStopApprovalSha256
)

$ErrorActionPreference = 'Stop'
function Assert-ForwardOnlyReleaseStartup([string]$Text) {
  $tokens = $null
  $errors = $null
  $ast = [Management.Automation.Language.Parser]::ParseInput($Text, [ref]$tokens, [ref]$errors)
  if ($errors.Count -gt 0) { throw 'RUNTIME_RELEASE_STARTUP_PARSE_FAILED' }
  $functions = @($ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] }, $true))
  $commands = @($ast.FindAll({ param($node) $node -is [Management.Automation.Language.CommandAst] }, $true))
  $forbidden = @('Invoke-RuntimeRollback', 'Restore-RuntimeApiPin', 'Restore-RuntimePriorReleaseFile')
  if (@($functions | Where-Object Name -CEQ 'Stop-RuntimeFailedFeature').Count -ne 1 -or
      @($functions | Where-Object { $_.Name -cin $forbidden }).Count -gt 0 -or
      @($commands | Where-Object { $_.GetCommandName() -cin $forbidden }).Count -gt 0) {
    throw 'RUNTIME_RELEASE_FORWARD_ONLY_STARTUP_REQUIRED'
  }
}
$startup = Join-Path $PSScriptRoot 'scripts/start-native-runtime.ps1'
if (-not (Test-Path -LiteralPath $startup -PathType Leaf)) {
  throw 'RUNTIME_STARTUP_IMPLEMENTATION_MISSING'
}
if (-not [string]::IsNullOrWhiteSpace($ApiImage)) {
  Assert-ForwardOnlyReleaseStartup ([IO.File]::ReadAllText($startup))
}
& $startup @PSBoundParameters
