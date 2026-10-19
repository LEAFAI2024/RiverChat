'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readFileSync, mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { createHash } = require('node:crypto');
const { parse } = require('dotenv');
const script = join(__dirname, 'prepare-runtime-release.ps1');
const source = readFileSync(script, 'utf8');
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
const fixture = `
  $featureAdminId='sha256:ff5cafba23e77988a50e424dfb01c32232abec8dccfcb48d65233682ad399144'
  $script:seen=[Collections.Generic.List[string]]::new()
  function Invoke-ReleaseInspect([string[]]$Arguments) {
    $script:seen.Add(($Arguments -join ' '))
    $target=$Arguments[-1]
    if ($Arguments[0] -ceq 'image') { return [pscustomobject]@{Id=$target;RepoDigests=@()} }
    if ($Arguments[0] -ceq 'volume') { return [pscustomobject]@{Name=$target;Driver='local'} }
    if ($target -ceq 'riverchat-admin-panel-1') { return [pscustomobject]@{Name='/riverchat-admin-panel-1';Id=('d'*64);State=@{Status='running'};Mounts=@();Image=$featureAdminId;Config=@{Labels=@{'com.docker.compose.project'='riverchat';'com.docker.compose.service'='admin-panel';'com.docker.compose.project.config_files'=(Join-Path $repoRoot 'infrastructure/runtime/compose.yaml')};Env=@('SESSION_SECRET=unit$VALUE#secret')}} }
    return [pscustomobject]@{Name='/riverchat-leaf-postgres-1';Id=('e'*64);Image=('sha256:'+('f'*64));State=@{Status='running'};Config=@{Labels=@{'com.docker.compose.project'='riverchat';'com.docker.compose.service'='leaf-postgres';'com.docker.compose.project.config_files'=(Join-Path $repoRoot 'infrastructure/runtime/compose.yaml')};Env=@('POSTGRES_USER=unit-user','POSTGRES_PASSWORD=unit$VALUE#:@%pass')};Mounts=@(@{Destination='/var/lib/postgresql/data';Type='volume';Name=$volumeNames[2]})}
  }
  function Assert-ReleasePath { param($Path,[switch]$Directory) }
  function Assert-ReleaseBinary { param($Path,$Hash) }
  $values=New-ReleaseValues ('sha256:'+('a'*64)) $featureAdminId ('b'*64)
`;
test('generated release covers the preflight schema and preserves literal secrets and escaped DSN', () => {
  const values = parse(evaluate(fixture + 'ConvertTo-ReleaseLiteral $values'));
  const preflight = readFileSync(
    join(__dirname, '../infrastructure/runtime/preflight.cjs'),
    'utf8',
  );
  const keys = [
    ...preflight.match(/const releaseKeys = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g),
  ].map((x) => x[1]);
  assert.deepEqual(Object.keys(values).sort(), keys.sort());
  assert.equal(values.LEAF_POSTGRES_PASSWORD, 'unit$VALUE#:@%pass');
  assert.equal(values.ADMIN_PANEL_SESSION_SECRET, 'unit$VALUE#secret');
  assert.equal(
    values.RIVERCHAT_ADMIN_IMAGE,
    'sha256:ff5cafba23e77988a50e424dfb01c32232abec8dccfcb48d65233682ad399144',
  );
  assert.equal(values.RIVERCHAT_IMAGE, `sha256:${'a'.repeat(64)}`);
  const url = new URL(values.LEAF_DATABASE_URL);
  assert.equal(decodeURIComponent(url.password), values.LEAF_POSTGRES_PASSWORD);
  assert.equal(url.hostname, 'leaf-postgres');
  assert.equal(url.pathname, '/leaf_app_g1b2_v2_20260929');
});
test('only exact image, volume and container inspections are requested', () => {
  const calls = evaluate(fixture + '$seen | ConvertTo-Json').trim();
  const entries = JSON.parse(calls);
  assert.equal(entries.length, 7);
  assert.equal(entries[5], 'container inspect riverchat-leaf-postgres-1');
  assert.equal(entries[6], 'container inspect riverchat-admin-panel-1');
  assert.ok(entries.every((x) => /^(image|volume|container) inspect /.test(x)));
  assert.equal(
    entries[1],
    'image inspect sha256:ff5cafba23e77988a50e424dfb01c32232abec8dccfcb48d65233682ad399144',
  );
  assert.doesNotMatch(source, /9a78851f/);
  assert.doesNotMatch(
    source,
    /leaf-login-g1a-pg-20260929|@\('container', 'inspect', 'admin-panel'\)/,
  );
});

test('native source rejects foreign Compose ownership, stopped sources and unexpected admin mounts', () => {
  evaluate(
    fixture +
      `
    $original=\${function:Invoke-ReleaseInspect}
    foreach($mode in @('project','service','file','state','admin-mount','admin-image')) {
      function Invoke-ReleaseInspect([string[]]$Arguments) {
        $row=& $original $Arguments
        if($Arguments[0] -ceq 'container' -and $Arguments[-1] -ceq 'riverchat-admin-panel-1') {
          if($mode -ceq 'project'){$row.Config.Labels['com.docker.compose.project']='foreign'}
          if($mode -ceq 'service'){$row.Config.Labels['com.docker.compose.service']='foreign'}
          if($mode -ceq 'file'){$row.Config.Labels['com.docker.compose.project.config_files']='D:/foreign/compose.yaml'}
          if($mode -ceq 'state'){$row.State.Status='exited'}
          if($mode -ceq 'admin-mount'){$row.Mounts=@(@{Destination='/foreign'})}
          if($mode -ceq 'admin-image'){$row.Image='sha256:'+('8'*64)}
        };return $row
      }
      $failed=$false;try{[void](New-ReleaseValues ('sha256:'+('a'*64)) $featureAdminId ('b'*64))}catch{$failed=$true};if(-not $failed){throw 'FOREIGN_SOURCE_ACCEPTED'}
    }
  `,
  );
});

test('release accepts only the exact ordered base Compose file set, with or without the voice overlay', () => {
  evaluate(`
    $base=Join-Path $repoRoot 'infrastructure/runtime/compose.yaml'
    $voice=Join-Path $repoRoot 'infrastructure/runtime/voice-compose.yaml'
    function New-OwnedContainer([string]$Files) {
      [pscustomobject]@{
        Name='/riverchat-admin-panel-1'; Id=('d'*64); Image=('sha256:'+('e'*64)); State=@{Status='running'}
        Config=@{Labels=@{
          'com.docker.compose.project'='riverchat'
          'com.docker.compose.service'='admin-panel'
          'com.docker.compose.project.config_files'=$Files
        }}
      }
    }
    Assert-ReleaseContainer (New-OwnedContainer $base) 'admin-panel'
    Assert-ReleaseContainer (New-OwnedContainer ($base+','+$voice)) 'admin-panel'
  `);
});

test('release rejects foreign, unknown, duplicate and incorrectly ordered Compose files', () => {
  evaluate(`
    $base=Join-Path $repoRoot 'infrastructure/runtime/compose.yaml'
    $voice=Join-Path $repoRoot 'infrastructure/runtime/voice-compose.yaml'
    function New-OwnedContainer([string]$Files) {
      [pscustomobject]@{
        Name='/riverchat-admin-panel-1'; Id=('d'*64); Image=('sha256:'+('e'*64)); State=@{Status='running'}
        Config=@{Labels=@{
          'com.docker.compose.project'='riverchat'
          'com.docker.compose.service'='admin-panel'
          'com.docker.compose.project.config_files'=$Files
        }}
      }
    }
    $invalid=@(
      'D:\\foreign\\compose.yaml',
      ($base+',D:\\foreign\\compose.yaml'),
      ($voice+','+$base),
      ($base+','+$voice+','+$base),
      ($base+','+$base)
    )
    foreach($files in $invalid) {
      $failed=$false
      try { Assert-ReleaseContainer (New-OwnedContainer $files) 'admin-panel' } catch { $failed=$true }
      if(-not $failed) { throw 'UNAPPROVED_COMPOSE_FILE_SET_ACCEPTED' }
    }
  `);
});

test('release schema rejects drift, missing fields, extra fields, unsafe secrets and mutable images', () => {
  evaluate(
    fixture +
      `
    foreach($key in @('RIVERCHAT_IMAGE','RIVERCHAT_ADMIN_IMAGE','RIVERCHAT_DATABASE','RIVERCHAT_PUBLIC_ORIGIN','RIVERCHAT_ADMIN_ORIGIN','LEAF_DATABASE_URL','ADMIN_PANEL_SESSION_COOKIE_SECURE','RIVERCHAT_MONGO_VOLUME','RIVERCHAT_DATA_ROOT','WACLI_LINUX_SHA256','LEAF_POSTGRES_PASSWORD')) {
      $old=$values[$key];$values[$key]='invalid'
      $failed=$false;try{[void](ConvertTo-ReleaseLiteral $values)}catch{$failed=$true}
      if(-not $failed){throw 'EXPECTED_REJECTION'};$values[$key]=$old
    }
    foreach($value in @("a'b","a\nb",[string][char]0,'')) {
      $values.ADMIN_PANEL_SESSION_SECRET=$value
      $failed=$false;try{[void](ConvertTo-ReleaseLiteral $values)}catch{$failed=$true}
      if(-not $failed){throw 'EXPECTED_REJECTION'}
    }
    $values.ADMIN_PANEL_SESSION_SECRET='unit-secret';$values.EXTRA='invalid'
    $failed=$false;try{[void](ConvertTo-ReleaseLiteral $values)}catch{$failed=$true}
    if(-not $failed){throw 'EXPECTED_REJECTION'};$values.Remove('EXTRA');$values.Remove('LEAF_POSTGRES_USER')
    $failed=$false;try{[void](ConvertTo-ReleaseLiteral $values)}catch{$failed=$true}
    if(-not $failed){throw 'EXPECTED_REJECTION'}
  `,
  );
});
test('preserved environment rejects missing, duplicate or unrepresentable values', () => {
  evaluate(`
    foreach($envs in @(@(),@('SECRET='),@('SECRET=one','SECRET=two'),@("SECRET=a'b"),@("SECRET=a\nb"))) {
      $failed=$false;try{[void](Read-ReleaseEnv ([pscustomobject]@{Config=@{Env=$envs}}) 'SECRET')}catch{$failed=$true}
      if(-not $failed){throw 'EXPECTED_REJECTION'}
    }
  `);
});
test('actual ELF and SHA256 verification rejects wrong digest and non-ELF', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-unit-'));
  try {
    const file = join(root, 'wacli');
    const bytes = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 1, 2, 3, 4]);
    writeFileSync(file, bytes);
    const code = `function Assert-ReleasePath { param($Path,[switch]$Directory) };$p='${file.replace(/'/g, "''")}';`;
    evaluate(
      code +
        `Assert-ReleaseBinary $p '${createHash('sha256').update(bytes).digest('hex')}'
      $failed=$false;try{Assert-ReleaseBinary $p ('0'*64)}catch{$failed=$true};if(-not $failed){throw 'EXPECTED_REJECTION'}`,
    );
    writeFileSync(file, Buffer.from('not-elf'));
    evaluate(
      code +
        `$failed=$false;try{Assert-ReleaseBinary $p ('0'*64)}catch{$failed=$true};if(-not $failed){throw 'EXPECTED_REJECTION'}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test('missing image directory fails and is never created; CheckOnly bypasses publication', () => {
  evaluate(
    `$failed=$false;try{Assert-ReleasePath (Join-Path $repoRoot 'missing-release-unit-directory') -Directory}catch{$failed=$true};if(-not $failed){throw 'EXPECTED_REJECTION'}`,
  );
  assert.doesNotMatch(
    source,
    /New-Item|CreateDirectory|Set-Acl|docker\s+exec|validateConfiguration/,
  );
  assert.match(source, /if \(-not \$CheckOnly\) \{ Publish-Release/);
  assert.match(source, /FileMode\]::CreateNew/);
  assert.match(source, /RELEASE_ALREADY_EXISTS/);
});
test('publication refuses overwrite without deleting an existing file', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-publication-unit-'));
  try {
    const file = join(root, 'release.env');
    writeFileSync(file, 'existing-unit-content');
    evaluate(`function Assert-ReleaseAcl { param($Path,[switch]$Directory) };$failed=$false
      try{Publish-Release '${root.replace(/'/g, "''")}' 'replacement'}catch{$failed=$true}
      if(-not $failed){throw 'EXPECTED_REJECTION'}`);
    assert.equal(readFileSync(file, 'utf8'), 'existing-unit-content');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test('public error channel never includes captured native diagnostics or release values', () => {
  assert.match(source, /\$process.Kill\(\$true\)/);
  assert.match(source, /WaitForExit\(5000\)/);
  assert.doesNotMatch(source, /WaitForExit\(\)/);
  const outputStatements = source
    .split('\n')
    .filter((x) => /Write-Output|WriteLine|Write-Host|Write-Error/.test(x));
  assert.equal(outputStatements.length, 2);
  assert.ok(
    outputStatements.every((x) => !/\$(?:values|literal|output|stderr|password|secret|_)/.test(x)),
  );
});

test('ACL inspection requests only Access and Owner without implicit audit scope or ACL mutation', () => {
  assert.doesNotMatch(
    source,
    /\bGet-Acl\b|\bSet-Acl\b|::SetAccessControl|AccessControlSections\]::(?:Audit|All)/,
  );
  assert.match(
    source,
    /AccessControlSections\]::Access -bor \[Security\.AccessControl\.AccessControlSections\]::Owner/,
  );
  assert.match(
    source,
    /FileSystemAclExtensions\]::GetAccessControl\(\(Get-Item -LiteralPath \$Path -Force\), \$sections\)/,
  );
});

test('image, volume, admin image and PostgreSQL mount identity drift fail closed', () => {
  evaluate(
    fixture +
      `
    $original=\${function:Invoke-ReleaseInspect}
    foreach($mode in @('image','volume','admin','mount')) {
      function Invoke-ReleaseInspect([string[]]$Arguments) {
        $row=& $original $Arguments
        if($mode -ceq 'image' -and $Arguments[0] -ceq 'image'){$row.Id='sha256:'+('f'*64)}
        if($mode -ceq 'volume' -and $Arguments[0] -ceq 'volume'){$row.Name='foreign-volume'}
        if($mode -ceq 'admin' -and $Arguments[-1] -ceq 'riverchat-admin-panel-1'){$row.Name='/foreign-admin'}
        if($mode -ceq 'mount' -and $Arguments[-1] -ceq 'riverchat-leaf-postgres-1'){$row.Mounts[0].Name='foreign-volume'}
        return $row
      }
      $failed=$false;try{[void](New-ReleaseValues ('sha256:'+('a'*64)) $featureAdminId ('b'*64))}catch{$failed=$true}
      if(-not $failed){throw 'EXPECTED_REJECTION'}
    }
  `,
  );
});

test(
  'real Windows owner-only ACL permits CreateNew and rejects expanded access',
  { skip: process.platform !== 'win32' },
  () => {
    const root = mkdtempSync(join(tmpdir(), 'release-acl-unit-'));
    try {
      evaluate(`
      function Assert-ReleasePath { param($Path,[switch]$Directory) }
      $root='${root.replace(/'/g, "''")}'
      $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
      $acl=[IO.FileSystemAclExtensions]::GetAccessControl([IO.DirectoryInfo]::new($root),[Security.AccessControl.AccessControlSections]'Access,Owner')
      $acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
      $flags=[Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit'
      $rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::FullControl,$flags,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow)
      foreach($existing in @($acl.GetAccessRules($true,$false,[Security.Principal.SecurityIdentifier]))){[void]$acl.RemoveAccessRuleSpecific($existing)}
      $acl.AddAccessRule($rule);[IO.FileSystemAclExtensions]::SetAccessControl([IO.DirectoryInfo]::new($root),$acl)
      Assert-ReleaseAcl $root -Directory
      Publish-Release $root 'unit-only-content'
      Assert-ReleaseAcl (Join-Path $root 'release.env')
      $everyone=[Security.Principal.SecurityIdentifier]::new('S-1-1-0')
      $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($everyone,[Security.AccessControl.FileSystemRights]::Read,$flags,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))
      [IO.FileSystemAclExtensions]::SetAccessControl([IO.DirectoryInfo]::new($root),$acl)
      $failed=$false;try{Assert-ReleaseAcl $root -Directory}catch{$failed=$true}
      if(-not $failed){throw 'EXPECTED_REJECTION'}
    `);
      assert.equal(readFileSync(join(root, 'release.env'), 'utf8'), 'unit-only-content');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test('CheckOnly executes orchestration without publishing or printing synthetic secrets', () => {
  const entry = source.slice(source.indexOf('\ntry {\n  if (-not [OperatingSystem]::IsWindows())'));
  const output = evaluate(
    fixture +
      `
    function Assert-ReleaseAcl { param($Path,[switch]$Directory) }
    function Test-Path { param($LiteralPath) return $false }
    function Publish-Release { throw 'CHECKONLY_ATTEMPTED_PUBLICATION' }
    $AppImage='sha256:'+('a'*64);$AdminImage=$featureAdminId;$WacliSha256='b'*64;$CheckOnly=$true
    & ([scriptblock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(entry).toString('base64')}'))))
  `,
  );
  assert.equal(
    output.trim(),
    'RELEASE_PREPARATION_VERIFIED; published=false; deployment_verified=false',
  );
  assert.doesNotMatch(output, /unit-user|unit\$VALUE|postgresql/);
});

test('AdminImage is required, immutable and must match the exact current owned admin image', () => {
  evaluate(
    fixture +
      `
    foreach($pin in @('', 'riverchat-admin-panel:feature-permissions-20261008', 'sha256:ff5caf', 'sha256:'+('9'*64))) {
      $failed=$false
      try{[void](New-ReleaseValues ('sha256:'+('a'*64)) $pin ('b'*64))}catch{$failed=$true}
      if(-not $failed){throw 'EXPECTED_ADMIN_PIN_REJECTION'}
    }
  `,
  );
});

test('exact repository digest is retained while current admin ID is checked independently', () => {
  const output = evaluate(
    fixture +
      `
    $original=\${function:Invoke-ReleaseInspect}
    $pin='example.invalid/admin@sha256:'+('c'*64)
    function Invoke-ReleaseInspect([string[]]$Arguments) {
      if($Arguments[0] -ceq 'image' -and $Arguments[-1] -ceq $pin) {
        return [pscustomobject]@{Id=$featureAdminId;RepoDigests=@($pin)}
      }
      return (& $original $Arguments)
    }
    $values=New-ReleaseValues ('sha256:'+('a'*64)) $pin ('b'*64)
    ConvertTo-ReleaseLiteral $values
  `,
  );
  assert.equal(
    parse(output).RIVERCHAT_ADMIN_IMAGE,
    `example.invalid/admin@sha256:${'c'.repeat(64)}`,
  );
});
