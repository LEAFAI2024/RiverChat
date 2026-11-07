const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { join } = require('node:path');

test('release entry requires a parseable forward-only runtime', () => {
  const entry = join(__dirname, '..', 'start-leaf-chat.ps1').replaceAll("'", "''");
  const script = `
    $tokens=$null; $errors=$null
    $ast=[Management.Automation.Language.Parser]::ParseFile('${entry}',[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'ENTRY_PARSE_FAILED' }
    $fn=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Assert-ForwardOnlyReleaseStartup'},$false)
    if (-not $fn) { throw 'GUARD_MISSING' }
    . ([scriptblock]::Create($fn.Extent.Text))
    Assert-ForwardOnlyReleaseStartup 'function Stop-RuntimeFailedFeature {}'
    foreach ($source in @('function Invoke-RuntimeRollback {}', 'function Stop-RuntimeFailedFeature {}; function Invoke-RuntimeRollback {}', 'function Stop-RuntimeFailedFeature {}; Restore-RuntimeApiPin', 'function Stop-RuntimeFailedFeature {')) {
      $rejected=$false
      try { Assert-ForwardOnlyReleaseStartup $source } catch { $rejected=$true }
      if (-not $rejected) { throw 'UNSAFE_RUNTIME_ACCEPTED' }
    }
    Write-Output 'FORWARD_ONLY_GUARD_OK'
  `;
  const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /FORWARD_ONLY_GUARD_OK/);
});
