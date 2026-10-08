'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const { readFileSync } = require('node:fs');
const { parse } = require('dotenv');
const scriptPath = join(__dirname, 'prepare-native-runtime.ps1');

function evaluate(code) {
  const command = `. '${scriptPath.replace(/'/g, "''")}'\n${code}`;
  return execFileSync(
    'pwsh',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(command, 'utf16le').toString('base64'),
    ],
    { encoding: 'utf8', stdio: 'pipe', windowsHide: true },
  );
}

test('literal dotenv preserves interpolation characters in test-only values', () => {
  const output = evaluate(
    "ConvertTo-LiteralEnv ([ordered]@{ TEST_VALUE = 'literal$VALUE#suffix' })",
  );
  assert.equal(parse(output).TEST_VALUE, 'literal$VALUE#suffix');
});

test('literal dotenv rejects quotes and control characters instead of guessing escapes', () => {
  evaluate(`
    foreach ($value in @("a'b", "a\nb", [string][char]0)) {
      $failed=$false
      try { [void](ConvertTo-LiteralEnv ([ordered]@{ TEST_VALUE=$value })) } catch { $failed=$true }
      if (-not $failed) { throw 'EXPECTED_REJECTION' }
    }
  `);
});

const bindings = `
  $first=[ordered]@{tenantId=$tenantId;riverUserId='unit-test-user';
    accountId='00000000-0000-4000-8000-000000000001';label='Test one';
    storePath='C:/test-only/one';timeZone='Asia/Taipei'}
  $second=[ordered]@{tenantId=$tenantId;riverUserId='unit-test-user';
    accountId='00000000-0000-4000-8000-000000000002';label='Test two';
    storePath='C:/test-only/two';timeZone='Asia/Taipei'}
`;

test('two bindings are parsed individually and retain source paths', () => {
  const output = evaluate(
    bindings +
      `
    $rows=Read-PreservedBindings (ConvertTo-Json -InputObject @($first,$second))
    if ($rows.Count -ne 2 -or $rows[0].storePath -cne $first.storePath) { throw 'BINDING_LOSS' }
    Write-Output $rows.Count
  `,
  );
  assert.equal(output.trim(), '2');
});

test('nonarrays, empty arrays, extra fields, duplicates and unknown timezones fail', () => {
  evaluate(
    bindings +
      `
    foreach ($json in @('{}','[]',(ConvertTo-Json -InputObject @($first,$first)))) {
      $failed=$false
      try { [void](Read-PreservedBindings $json) } catch { $failed=$true }
      if (-not $failed) { throw 'EXPECTED_REJECTION' }
    }
    $second.timeZone='invalid-test-zone'
    $failed=$false
    try { [void](Read-PreservedBindings (ConvertTo-Json -InputObject @($second))) } catch { $failed=$true }
    if (-not $failed) { throw 'EXPECTED_REJECTION' }
    $second.timeZone='Asia/Taipei';$second.extra='unrecognized'
    $failed=$false
    try { [void](Read-PreservedBindings (ConvertTo-Json -InputObject @($second))) } catch { $failed=$true }
    if (-not $failed) { throw 'EXPECTED_REJECTION' }
  `,
  );
});

test('YAML host-path detector does not misclassify HTTPS URLs', () => {
  evaluate(`
    $pattern='\.codex-temp|(?<![A-Za-z0-9])[A-Za-z]:[\\/]'
    if ('endpoint: https://example.test/api' -match $pattern) { throw 'FALSE_HOST_PATH' }
    if ('path: D:/old/config' -notmatch $pattern) { throw 'MISSED_HOST_PATH' }
  `);
});

test('unverified relocation cannot publish a native configuration', () => {
  const source = readFileSync(scriptPath, 'utf8');
  assert.match(source, /throw 'WHATSAPP_RELOCATION_AND_ATOMIC_PUBLICATION_UNVERIFIED'/);
  assert.match(source, /native_configuration_ready = \$false/);
  assert.match(source, /source_acl_verified = \$false/);
  assert.doesNotMatch(source, /storePath = '\/app\/data\/whatsapp\/'/);
  assert.doesNotMatch(source, /Write-Output[^\r\n]*Exception|Write-Output[^\r\n]*\.Message/);
});
