'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readFileSync, writeFileSync, chmodSync, mkdtempSync, readdirSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { createHash } = require('node:crypto');
const script = join(__dirname, 'update-runtime-image.ps1');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const oldPin = `sha256:${'a'.repeat(64)}`;
const newPin = `sha256:${'b'.repeat(64)}`;
function evaluate(code) {
  return execFileSync(
    'pwsh',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(`. '${script.replace(/'/g, "''")}'\n${code}`, 'utf16le').toString('base64'),
    ],
    { encoding: 'utf8', stdio: 'pipe', windowsHide: true },
  );
}
const offline = `function Assert-ReleaseImage { param($Reference) if($Reference -cnotmatch '^sha256:[a-f0-9]{64}$'){throw 'INVALID_UNIT_PIN'};return $Reference }
function Assert-ReleaseAcl { param($Path,[switch]$Directory) }
`;
function withTree(fn) {
  const root = mkdtempSync(join(tmpdir(), 'runtime-image-unit-'));
  try {
    fn(root, root.replace(/'/g, "''"));
  } finally {
    // Test artifacts are the only recursive cleanup target.
    execFileSync(
      'pwsh',
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(
          `Get-ChildItem -LiteralPath '${root.replace(/'/g, "''")}' -File | ForEach-Object { $_.IsReadOnly=$false }`,
          'utf16le',
        ).toString('base64'),
      ],
      { stdio: 'pipe', windowsHide: true },
    );
    rmSync(root, { recursive: true, force: true });
  }
}
test('only image value bytes change, preserving BOM, comments, quotes, line endings and secrets', () => {
  for (const literal of [oldPin, `'${oldPin}'`, `"${oldPin}"`]) {
    const bytes = Buffer.from(
      `\ufeff# unicode 中文\r\n export RIVERCHAT_IMAGE = ${literal}  # retained\r\nSECRET='unit$VALUE#:@secret'\nADMIN='unchanged'`,
    );
    const output = evaluate(
      `$bytes=[Convert]::FromBase64String('${bytes.toString('base64')}');[Convert]::ToBase64String((Convert-UpdateBytes $bytes '${newPin}'))`,
    );
    assert.deepEqual(
      Buffer.from(output.trim(), 'base64'),
      Buffer.from(bytes.toString('utf8').replace(oldPin, newPin)),
    );
  }
});
test('missing/duplicate/invalid source assignments and mutable target fail', () => {
  evaluate(`foreach($text in @('SECRET=unit',"RIVERCHAT_IMAGE='${oldPin}'\nRIVERCHAT_IMAGE='${oldPin}'",'RIVERCHAT_IMAGE=latest')) {
    $failed=$false;try{[void](Convert-UpdateBytes ([Text.Encoding]::UTF8.GetBytes($text)) '${newPin}')}catch{$failed=$true};if(-not $failed){throw 'EXPECTED_REJECTION'}
  }
  $failed=$false;try{[void](Convert-UpdateBytes ([Text.Encoding]::UTF8.GetBytes("RIVERCHAT_IMAGE='${oldPin}'")) 'riverchat:unified-20261009')}catch{$failed=$true};if(-not $failed){throw 'EXPECTED_REJECTION'}`);
});
test('CheckOnly and stale source hash perform no writes', () =>
  withTree((root, psRoot) => {
    const bytes = Buffer.from(`RIVERCHAT_IMAGE='${oldPin}'\r\nSECRET='unit-only'\n`);
    const file = join(root, 'release.env');
    writeFileSync(file, bytes);
    evaluate(
      offline +
        `Invoke-ImageUpdate '${psRoot}' '${newPin}' '${hash(bytes)}' -InspectOnly
    $failed=$false;try{Invoke-ImageUpdate '${psRoot}' '${newPin}' ('0'*64) -InspectOnly}catch{$failed=$true};if(-not $failed){throw 'EXPECTED_CAS_REJECTION'}`,
    );
    assert.deepEqual(readFileSync(file), bytes);
    assert.deepEqual(readdirSync(root), ['release.env']);
  }));
test('atomic update reuses an exact backup and rejects a mismatched existing backup', () =>
  withTree((root, psRoot) => {
    const bytes = Buffer.from(`RIVERCHAT_IMAGE='${oldPin}'\r\nSECRET='unit$VALUE#unchanged'`);
    const file = join(root, 'release.env');
    writeFileSync(file, bytes);
    evaluate(offline + `Invoke-ImageUpdate '${psRoot}' '${newPin}' '${hash(bytes)}'`);
    assert.deepEqual(readFileSync(file), Buffer.from(bytes.toString().replace(oldPin, newPin)));
    const backup = `release.${hash(bytes)}.env.bak`;
    assert.deepEqual(readFileSync(join(root, backup)), bytes);
    assert.deepEqual(readdirSync(root).sort(), [backup, 'release-image-update.lock', 'release.env'].sort());
    writeFileSync(file, bytes);
    evaluate(offline + `Invoke-ImageUpdate '${psRoot}' '${newPin}' '${hash(bytes)}'`);
    assert.deepEqual(readFileSync(file), Buffer.from(bytes.toString().replace(oldPin, newPin)));
    assert.deepEqual(readFileSync(join(root, backup)), bytes);
    assert.deepEqual(readdirSync(root).sort(), [backup, 'release-image-update.lock', 'release.env'].sort());

    writeFileSync(file, bytes);
    const backupPath = join(root, backup);
    const wrongBackup = Buffer.from(bytes);
    wrongBackup[0] ^= 1;
    chmodSync(backupPath, 0o644);
    writeFileSync(backupPath, wrongBackup);
    chmodSync(backupPath, 0o444);
    evaluate(
      offline +
        `$failed=$false;try{Invoke-ImageUpdate '${psRoot}' '${newPin}' '${hash(bytes)}'}catch{if($_.Exception.Message -cne 'UPDATE_BACKUP_HASH_MISMATCH'){throw};$failed=$true};if(-not $failed){throw 'EXPECTED_BACKUP_HASH_REJECTION'}`,
    );
    assert.deepEqual(readFileSync(file), bytes);
    assert.deepEqual(readFileSync(backupPath), wrongBackup);
  }));
test('source lock denies writes during staging', () =>
  withTree((root, psRoot) => {
    const bytes = Buffer.from(`RIVERCHAT_IMAGE='${oldPin}'\nSECRET='initial-unit'`);
    const file = join(root, 'release.env');
    writeFileSync(file, bytes);
    evaluate(
      offline +
        `
    $writer=\${function:Write-UpdatePrivate}
    function Write-UpdatePrivate([string]$Path,[byte[]]$Bytes) {
      & $writer $Path $Bytes
      if($Path.EndsWith('.stage')) {
        $failed=$false
        try{[IO.File]::WriteAllText('${psRoot}/release.env','foreign-write')}catch{$failed=$true}
        if(-not $failed){throw 'SOURCE_LOCK_DID_NOT_BLOCK_WRITER'}
      }
    }
    Invoke-ImageUpdate '${psRoot}' '${newPin}' '${hash(bytes)}'
  `,
    );
    assert.equal(readFileSync(file, 'utf8'), bytes.toString().replace(oldPin, newPin));
  }));

test(
  'real protected Windows ACL, exact Docker identity and private atomic update work together',
  { skip: process.platform !== 'win32' },
  () =>
    withTree((root, psRoot) => {
      const bytes = Buffer.from(`RIVERCHAT_IMAGE='${oldPin}'\nSECRET='private-unit-only'`);
      const file = join(root, 'release.env');
      writeFileSync(file, bytes);
      evaluate(`
    function Assert-ReleasePath { param($Path,[switch]$Directory) }
    function Invoke-ReleaseInspect([string[]]$Arguments) {
      if(($Arguments -join ' ') -cne 'image inspect ${newPin}'){throw 'UNEXPECTED_INSPECT'}
      return [pscustomobject]@{Id='${newPin}';RepoDigests=@()}
    }
    $root='${psRoot}'
    $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
    $sections=[Security.AccessControl.AccessControlSections]::Access -bor [Security.AccessControl.AccessControlSections]::Owner
    $acl=[IO.FileSystemAclExtensions]::GetAccessControl([IO.DirectoryInfo]::new($root),$sections)
    $acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
    foreach($rule in @($acl.GetAccessRules($true,$false,[Security.Principal.SecurityIdentifier]))){[void]$acl.RemoveAccessRuleSpecific($rule)}
    $flags=[Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit'
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::FullControl,$flags,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))
    [IO.FileSystemAclExtensions]::SetAccessControl([IO.DirectoryInfo]::new($root),$acl)
    Invoke-ImageUpdate $root '${newPin}' '${hash(bytes)}'
    Assert-ReleaseAcl (Join-Path $root 'release.env')
    Assert-ReleaseAcl (Join-Path $root 'release.${hash(bytes)}.env.bak')
    if(-not ([IO.File]::GetAttributes((Join-Path $root 'release.${hash(bytes)}.env.bak')) -band [IO.FileAttributes]::ReadOnly)){throw 'BACKUP_NOT_READONLY'}
  `);
      assert.equal(readFileSync(file, 'utf8'), bytes.toString().replace(oldPin, newPin));
    }),
);

test('an existing unlocked updater lock is reused and preserved', () =>
  withTree((root, psRoot) => {
    const bytes = Buffer.from(`RIVERCHAT_IMAGE='${oldPin}'\n`);
    writeFileSync(join(root, 'release.env'), bytes);
    writeFileSync(join(root, 'release-image-update.lock'), 'unit-existing-lock');
    evaluate(offline + `Invoke-ImageUpdate '${psRoot}' '${newPin}' '${hash(bytes)}'`);
    assert.deepEqual(readFileSync(join(root, 'release.env')), Buffer.from(bytes.toString().replace(oldPin, newPin)));
    assert.equal(
      readFileSync(join(root, 'release-image-update.lock'), 'utf8'),
      'unit-existing-lock',
    );
    assert.equal(readdirSync(root).length, 3);
  }));

test('a held updater lock blocks mutation and remains reusable after release', () =>
  withTree((root, psRoot) => {
    const bytes = Buffer.from(`RIVERCHAT_IMAGE='${oldPin}'\n`);
    writeFileSync(join(root, 'release.env'), bytes);
    evaluate(offline + `
$path=Join-Path '${psRoot}' 'release-image-update.lock'
$held=[IO.File]::Open($path,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
try {
  $blocked=$false
  try { Invoke-ImageUpdate '${psRoot}' '${newPin}' '${hash(bytes)}' } catch { $blocked=$true }
  if(-not $blocked){throw 'HELD_LOCK_ACCEPTED'}
  if((Get-Content -LiteralPath '${psRoot}/release.env' -Raw) -cnotmatch '${oldPin}') {throw 'MUTATED_WHILE_HELD'}
} finally { $held.Dispose() }
Invoke-ImageUpdate '${psRoot}' '${newPin}' '${hash(bytes)}'
`);
    assert.deepEqual(readFileSync(join(root, 'release.env')), Buffer.from(bytes.toString().replace(oldPin, newPin)));
    assert.ok(readdirSync(root).includes('release-image-update.lock'));
  }));

test('a caller-held operation lock stays held and is not removed by the pin updater', () =>
  withTree((root, psRoot) => {
    const bytes = Buffer.from(`RIVERCHAT_IMAGE='${oldPin}'\n`);
    writeFileSync(join(root, 'release.env'), bytes);
    evaluate(
      offline +
        `
$path=Join-Path '${psRoot}' 'release-image-update.lock'
$held=[IO.File]::Open($path,[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
try {
  Invoke-ImageUpdate '${psRoot}' '${newPin}' '${hash(bytes)}' -OperationLock $held
  if(-not [IO.File]::Exists($path)){throw 'CALLER_LOCK_REMOVED'}
  $blocked=$false
  try{$probe=[IO.File]::Open($path,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$probe.Dispose()}catch{$blocked=$true}
  if(-not $blocked){throw 'CALLER_LOCK_RELEASED_EARLY'}
} finally {$held.Dispose()}
`,
    );
    assert.deepEqual(readFileSync(join(root, 'release.env')), Buffer.from(bytes.toString().replace(oldPin, newPin)));
    assert.deepEqual(readdirSync(root).sort(), [`release.${hash(bytes)}.env.bak`, 'release-image-update.lock', 'release.env'].sort());
  }));

test('displaced-source hash conflict restores the displaced bytes and fails without success', () =>
  withTree((root, psRoot) => {
    const bytes = Buffer.from(`RIVERCHAT_IMAGE='${oldPin}'\nSECRET='initial-unit'`);
    writeFileSync(join(root, 'release.env'), bytes);
    evaluate(
      offline +
        `
    function Assert-ReleaseAcl {
      param($Path,[switch]$Directory)
      if($Path.EndsWith('.displaced')){[IO.File]::WriteAllText($Path,'conflicting-unit-bytes')}
    }
    $failed=$false
    try{Invoke-ImageUpdate '${psRoot}' '${newPin}' '${hash(bytes)}'}catch{
      if($_.Exception.Message -cne 'UPDATE_SOURCE_CAS_MISMATCH_RESTORED'){throw}
      $failed=$true
    }
    if(-not $failed){throw 'EXPECTED_CAS_CONFLICT'}
  `,
    );
    assert.equal(readFileSync(join(root, 'release.env'), 'utf8'), 'conflicting-unit-bytes');
    assert.deepEqual(readFileSync(join(root, `release.${hash(bytes)}.env.bak`)), bytes);
    assert.equal(readdirSync(root).length, 3);
  }));
test('workflow uses atomic replace, exact source CAS and bounded private files without runtime commands', () => {
  const source = readFileSync(script, 'utf8');
  assert.match(source, /\[IO\.File\]::Replace/);
  assert.match(source, /UPDATE_SOURCE_CAS_MISMATCH/);
  assert.match(source, /FileMode\]::CreateNew/);
  assert.doesNotMatch(
    source,
    /Set-Acl|docker\s+(?:run|exec|compose)|New-Item|CreateDirectory|Write-Output\s+\$(?:original|updated)/,
  );
});

test('target selection requires exactly one image and retains app compatibility', () => {
  evaluate(`
    foreach($pair in @(@('',''),@('${newPin}','${newPin}'))) {
      $failed=$false;try{Get-UpdateTarget $pair[0] $pair[1]}catch{
        if($_.Exception.Message -cne 'UPDATE_EXACTLY_ONE_IMAGE_REQUIRED'){throw};$failed=$true
      };if(-not $failed){throw 'EXPECTED_TARGET_REJECTION'}
    }
    if((Get-UpdateTarget '${newPin}' '').Key -cne 'RIVERCHAT_IMAGE'){throw 'APP_COMPATIBILITY_FAILED'}
    if((Get-UpdateTarget '' '${newPin}').Key -cne 'RIVERCHAT_ADMIN_IMAGE'){throw 'ADMIN_SELECTION_FAILED'}
  `);
});

test('admin update preserves all other bytes and shares CheckOnly, CAS, backup and cleanup', () =>
  withTree((root, psRoot) => {
    const bytes = Buffer.from(
      `\ufeff# 中文\r\nRIVERCHAT_IMAGE='${oldPin}'\r\n export RIVERCHAT_ADMIN_IMAGE = "${oldPin}" # retained\nSECRET='unit$VALUE#unchanged'`,
    );
    const file = join(root, 'release.env');
    writeFileSync(file, bytes);
    evaluate(
      offline +
        `Invoke-ImageUpdate '${psRoot}' '${newPin}' '${hash(bytes)}' -Key RIVERCHAT_ADMIN_IMAGE -InspectOnly`,
    );
    assert.deepEqual(readFileSync(file), bytes);
    assert.deepEqual(readdirSync(root), ['release.env']);
    evaluate(
      offline +
        `$failed=$false;try{Invoke-ImageUpdate '${psRoot}' '${newPin}' ('0'*64) -Key RIVERCHAT_ADMIN_IMAGE}catch{$failed=$true};if(-not $failed){throw 'EXPECTED_CAS_REJECTION'}`,
    );
    assert.deepEqual(readFileSync(file), bytes);
    assert.deepEqual(readdirSync(root).sort(), ['release-image-update.lock', 'release.env'].sort());
    evaluate(
      offline +
        `Invoke-ImageUpdate '${psRoot}' '${newPin}' '${hash(bytes)}' -Key RIVERCHAT_ADMIN_IMAGE`,
    );
    assert.deepEqual(
      readFileSync(file),
      Buffer.from(bytes.toString().replace(`"${oldPin}"`, `"${newPin}"`)),
    );
    const backup = `release.${hash(bytes)}.env.bak`;
    assert.deepEqual(readFileSync(join(root, backup)), bytes);
    assert.deepEqual(readdirSync(root).sort(), [backup, 'release-image-update.lock', 'release.env'].sort());
  }));

test('admin assignment rejects missing, duplicate, mutable and unchanged pins without borrowing app pin', () => {
  evaluate(`foreach($text in @("RIVERCHAT_IMAGE='${oldPin}'", "RIVERCHAT_ADMIN_IMAGE='${oldPin}'\nRIVERCHAT_ADMIN_IMAGE='${oldPin}'",'RIVERCHAT_ADMIN_IMAGE=latest',"RIVERCHAT_ADMIN_IMAGE='${newPin}'")) {
    $failed=$false;try{[void](Convert-UpdateBytes ([Text.Encoding]::UTF8.GetBytes($text)) '${newPin}' RIVERCHAT_ADMIN_IMAGE)}catch{$failed=$true};if(-not $failed){throw 'EXPECTED_ADMIN_REJECTION'}
  }`);
});
