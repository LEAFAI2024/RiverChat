'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const filename = path.join(__dirname, 'initialize-runtime-storage.ps1');
const source = fs.readFileSync(filename, 'utf8');
const program = source.match(/\$storageProgram = @'\r?\n([\s\S]*?)\r?\n'@/)[1];
const moduleObject = { exports: {} };
vm.runInNewContext(program, { require, module: moduleObject, process: { argv: [] } });
const { validateShape, validatePermissions, run } = moduleObject.exports;
function rows() {
  return ['/app/data/whatsapp-uploads', '/app/logs'].map((p) => ({
    path: p,
    canonical: p,
    directory: true,
    symlink: false,
    uid: 1000,
    gid: 1000,
    mode: 0o700,
  }));
}

test('PowerShell parses without executing operations', () => {
  const command = `$t=$null;$e=$null;[void][Management.Automation.Language.Parser]::ParseFile('${filename.replaceAll("'", "''")}',[ref]$t,[ref]$e);if($e.Count){exit 1}`;
  execFileSync(
    'pwsh.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(command, 'utf16le').toString('base64'),
    ],
    { stdio: 'pipe', windowsHide: true },
  );
});
test('mode777, wrong ownership and nonexact mode fail closed', () => {
  validatePermissions(rows());
  for (const mode of [0o777, 0o750, 0o770, 0o600, 0o1700]) {
    const r = rows();
    r[0].mode = mode;
    assert.throws(() => validatePermissions(r), /UPLOAD_PERMISSIONS_INVALID/);
  }
  for (const field of ['uid', 'gid'])
    for (const index of [0, 1]) {
      const r = rows();
      r[index][field] = 0;
      assert.throws(() => validatePermissions(r), /PERMISSIONS_INVALID|LOG_OWNER_INVALID/);
    }
  const r = rows();
  r[0].path = '/alternate';
  assert.throws(() => validatePermissions(r), /IDENTITY_INVALID/);
});
test('symlinks, unexpected canonical paths and missing directory types are rejected', () => {
  for (const change of [{ symlink: true }, { directory: false }, { canonical: '/different' }])
    assert.throws(() => validateShape({ ...rows()[0], ...change }), /ROOT_UNSAFE/);
  assert.throws(() => run('--force'), /MODE_INVALID/);
});
test('check probes writable roots and apply changes exact roots only', () => {
  const calls = [];
  const probeEvents = [];
  const probes = new Set();
  let descriptor = 0;
  let uid = 1000;
  const fakeFs = {
    constants: { W_OK: 2, X_OK: 1 },
    accessSync: () => {},
    readdirSync: () => [],
    lstatSync: (_p) => ({
      isDirectory: () => true,
      isFile: () => false,
      isSymbolicLink: () => false,
      uid: 1000,
      gid: 1000,
      mode: 0o700,
    }),
    realpathSync: (p) => p,
    chownSync: (...a) => calls.push(['chown', ...a]),
    chmodSync: (...a) => calls.push(['chmod', ...a]),
    openSync: (p, flags, mode) => {
      assert.equal(flags, 'wx');
      assert.equal(mode, 0o600);
      assert.match(p, /^\/app\/(?:data\/whatsapp-uploads|logs)\/\.riverchat-storage-probe-/);
      if (probes.has(p)) throw Error('EEXIST');
      probes.add(p);
      probeEvents.push(['open', p]);
      descriptor++;
      return descriptor;
    },
    writeSync: (fd, payload) => {
      probeEvents.push(['write', fd, payload]);
      return payload.length;
    },
    fsyncSync: (fd) => probeEvents.push(['fsync', fd]),
    closeSync: (fd) => probeEvents.push(['close', fd]),
    unlinkSync: (p) => {
      probeEvents.push(['unlink', p]);
      probes.delete(p);
    },
  };
  const m = { exports: {} };
  vm.runInNewContext(program, {
    module: m,
    require: (name) => (name === 'node:fs' ? fakeFs : require(name)),
    process: { argv: [], getuid: () => uid },
  });
  assert.equal(m.exports.run('--check').initialization_executed, false);
  assert.equal(m.exports.run('--check').storage_write_access_verified, true);
  assert.equal(calls.length, 0);
  const opened = probeEvents.filter(([operation]) => operation === 'open').map(([, p]) => p);
  const deleted = probeEvents.filter(([operation]) => operation === 'unlink').map(([, p]) => p);
  assert.equal(opened.length, 4);
  assert.equal(new Set(opened).size, opened.length);
  assert.deepEqual(deleted, opened);
  for (const p of opened) {
    const events = probeEvents.filter(([, value]) => value === p || value === opened.indexOf(p) + 1);
    assert.ok(events.some(([operation]) => operation === 'write'));
    assert.ok(events.some(([operation]) => operation === 'fsync'));
    assert.ok(events.some(([operation]) => operation === 'close'));
  }
  assert.equal(probes.size, 0);
  uid = 0;
  const applied = m.exports.run('--apply');
  assert.equal(applied.storage_permissions_verified, true);
  assert.equal(applied.storage_write_access_verified, false);
  assert.deepEqual(calls, [
    ['chown', '/app/data/whatsapp-uploads', 1000, 1000],
    ['chmod', '/app/data/whatsapp-uploads', 0o700],
    ['chown', '/app/logs', 1000, 1000],
  ]);
  fakeFs.lstatSync = (_p) => ({
    isDirectory: () => true,
    isSymbolicLink: () => false,
    uid: 1000,
    gid: 1000,
    mode: 0o777,
  });
  assert.throws(() => m.exports.run('--apply'), /UPLOAD_PERMISSIONS_INVALID/);
});
test('container ownership/mount validator rejects foreign mounts with actual PowerShell validator', () => {
  const script = `$ErrorActionPreference='Stop';$t=$null;$e=$null;$a=[Management.Automation.Language.Parser]::ParseFile('${filename.replaceAll("'", "''")}',[ref]$t,[ref]$e);$f=$a.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Assert-StorageContainer'},$true);. ([scriptblock]::Create($f.Extent.Text));
 $repo='D:\\owned';$c=[pscustomobject]@{Name='/riverchat-api-1';Id=('a'*64);State=@{Running=$true};Config=@{Labels=@{'com.docker.compose.project'='riverchat';'com.docker.compose.service'='api';'com.docker.compose.project.config_files'='D:/owned/infrastructure/runtime/compose.yaml'}};Mounts=@(@{Destination='/app/data';Type='bind';RW=$true;Source='D:/owned/data/runtime'},@{Destination='/app/logs';Type='bind';RW=$true;Source='D:/owned/logs'})};Assert-StorageContainer $c $repo;
 $c.Mounts[0].Source='D:/foreign/data';$failed=$false;try{Assert-StorageContainer $c $repo}catch{if($_.Exception.Message -cne 'STORAGE_MOUNT_IDENTITY_INVALID'){throw};$failed=$true};if(-not $failed){throw 'TEST_MUST_REJECT'};`;
  execFileSync(
    'pwsh.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64'),
    ],
    { stdio: 'pipe', windowsHide: true },
  );
});
test('explicit mutation gate, bounded argv and no database or lifecycle commands', () => {
  assert.match(source, /DefaultParameterSetName = 'Check'/);
  assert.match(source, /Parameter\(Mandatory, ParameterSetName = 'Apply'\)/);
  assert.match(source, /Invoke-IsolatedStorage \$images\[0\].Id \$release '0:0' '--apply'/);
  assert.match(source, /Invoke-IsolatedStorage \$images\[0\].Id \$release '1000:1000' '--check'/);
  assert.doesNotMatch(
    source,
    /chmodSync\([^\n]*recursive|chownSync\([^\n]*recursive|\b(?:psql|mongosh|restart|Start-Process|Set-Acl)\b/,
  );
  assert.match(source, /ArgumentList.Add\(\$argument\)/);
  assert.match(source, /STORAGE_EXEC_OUTCOME_UNVERIFIED/);
  assert.match(source, /STORAGE_NESTED_MOUNT_DENIED/);
});

test('nonroot check rejects an existing unwritable log file without changing it', () => {
  const calls = [];
  const fakeFs = {
    constants: { W_OK: 2, X_OK: 1 },
    lstatSync: (p) => ({
      isDirectory: () => p !== '/app/logs/root-owned.log',
      isFile: () => p === '/app/logs/root-owned.log',
      isSymbolicLink: () => false,
      uid: 1000,
      gid: 1000,
      mode: 0o700,
    }),
    realpathSync: (p) => p,
    readdirSync: (p) => (p === '/app/logs' ? ['root-owned.log'] : []),
    accessSync: (p) => {
      if (p.endsWith('.log')) throw Error('EACCES');
    },
    openSync: () => 1,
    writeSync: (_fd, payload) => payload.length,
    fsyncSync: () => {},
    closeSync: () => {},
    unlinkSync: () => {},
    chmodSync: () => calls.push('chmod'),
    chownSync: () => calls.push('chown'),
  };
  const m = { exports: {} };
  vm.runInNewContext(program, {
    module: m,
    require: (name) => (name === 'node:fs' ? fakeFs : require(name)),
    process: { argv: [], getuid: () => 1000 },
  });
  assert.throws(() => m.exports.run('--check'), /STORAGE_LOG_ENTRY_NOT_WRITABLE/);
  assert.deepEqual(calls, []);
});

test('cold readonly verification checks structure without claiming write access', () => {
  let accessCalls = 0;
  const fakeFs = {
    constants: { W_OK: 2, X_OK: 1 },
    lstatSync: () => ({
      isDirectory: () => true,
      isFile: () => false,
      isSymbolicLink: () => false,
      uid: 1000,
      gid: 1000,
      mode: 0o700,
    }),
    realpathSync: (p) => p,
    readdirSync: () => [],
    accessSync: () => { accessCalls++; throw Error('EROFS'); },
    openSync: () => { accessCalls++; throw Error('EROFS'); },
    writeSync: () => { accessCalls++; throw Error('EROFS'); },
    fsyncSync: () => { accessCalls++; throw Error('EROFS'); },
    closeSync: () => { accessCalls++; throw Error('EROFS'); },
    unlinkSync: () => { accessCalls++; throw Error('EROFS'); },
  };
  const m = { exports: {} };
  vm.runInNewContext(program, {
    module: m,
    require: (name) => (name === 'node:fs' ? fakeFs : require(name)),
    process: { argv: [], getuid: () => 1000 },
  });
  const result = m.exports.run('--check-readonly');
  assert.equal(result.storage_permissions_verified, true);
  assert.equal(result.storage_write_access_verified, false);
  assert.equal(accessCalls, 0);
});

test('failed write probe removes its unique file and fails verification', () => {
  const events = [];
  let probePath;
  const fakeFs = {
    constants: { W_OK: 2, X_OK: 1 },
    lstatSync: () => ({
      isDirectory: () => true,
      isFile: () => false,
      isSymbolicLink: () => false,
      uid: 1000,
      gid: 1000,
      mode: 0o700,
    }),
    realpathSync: (p) => p,
    readdirSync: () => [],
    openSync: (p, flags) => {
      assert.equal(flags, 'wx');
      probePath = p;
      events.push('open');
      return 7;
    },
    writeSync: (_fd, payload) => { events.push('write'); return payload.length; },
    fsyncSync: () => { events.push('fsync'); throw Error('ENOSPC'); },
    closeSync: () => events.push('close'),
    unlinkSync: (p) => { assert.equal(p, probePath); events.push('unlink'); },
  };
  const m = { exports: {} };
  vm.runInNewContext(program, {
    module: m,
    require: (name) => (name === 'node:fs' ? fakeFs : require(name)),
    process: { argv: [], getuid: () => 1000 },
  });
  assert.throws(() => m.exports.run('--check'), /STORAGE_UPLOAD_WRITE_PROBE_FAILED/);
  assert.deepEqual(events, ['open', 'write', 'fsync', 'close', 'unlink']);
});

test('isolated provisioning uses only two verified mounts, immutable image and no network', () => {
  const command = `$ErrorActionPreference='Stop';$t=$null;$e=$null;$a=[Management.Automation.Language.Parser]::ParseFile('${filename.replaceAll("'", "''")}',[ref]$t,[ref]$e);foreach($f in $a.FindAll({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst]},$false)){. ([scriptblock]::Create($f.Extent.Text))};
 $script:seen=@();$storageProgram='test-only';function Invoke-StorageDocker {param($Arguments) if($Arguments[0] -ceq 'run'){$script:seen+=,@($Arguments);return '{"success":true}'};if($Arguments[0] -ceq 'ps'){return ''};throw 'UNEXPECTED_DOCKER_COMMAND'};
 $release=@{RIVERCHAT_DATA_ROOT='D:\\owned\\data\\runtime';RIVERCHAT_LOG_ROOT='D:\\owned\\logs'};$image='sha256:'+('a'*64);
 [void](Invoke-IsolatedStorage $image $release '0:0' '--apply');[void](Invoke-IsolatedStorage $image $release '1000:1000' '--check');[void](Invoke-IsolatedStorage $image $release '1000:1000' '--check-readonly');
 foreach($args in $script:seen){if($args[0] -cne 'run' -or $args -cnotcontains '--rm' -or $args -cnotcontains '--read-only' -or $args[[array]::IndexOf($args,'--network')+1] -cne 'none' -or $args[[array]::IndexOf($args,'--pull')+1] -cne 'never' -or @($args | Where-Object {$_ -ceq '--mount'}).Count -ne 2 -or $args -cnotcontains $image){throw 'UNSAFE_PROVISIONING_ARGV'}};
 $applyMounts=@($script:seen[0][([array]::IndexOf($script:seen[0],'--mount')+1)],$script:seen[0][([array]::LastIndexOf($script:seen[0],'--mount')+1)]);
 $checkMounts=@($script:seen[1][([array]::IndexOf($script:seen[1],'--mount')+1)],$script:seen[1][([array]::LastIndexOf($script:seen[1],'--mount')+1)]);
 $readonlyArgs=$script:seen[2];$readonlyMounts=@($readonlyArgs[([array]::IndexOf($readonlyArgs,'--mount')+1)],$readonlyArgs[([array]::LastIndexOf($readonlyArgs,'--mount')+1)]);
 if(@($applyMounts|Where-Object {$_ -match ',readonly(?:,|$)'}).Count -ne 0 -or @($checkMounts|Where-Object {$_ -match ',readonly(?:,|$)'}).Count -ne 0 -or @($readonlyMounts|Where-Object {$_ -match ',readonly(?:,|$)'}).Count -ne 2){throw 'STORAGE_MOUNT_ACCESS_MODE_INVALID'};
 if($script:seen[1] -ccontains '--cap-add'){throw 'NONROOT_CAPABILITIES_FORBIDDEN'};
 `;
  execFileSync(
    'pwsh.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(command, 'utf16le').toString('base64'),
    ],
    { stdio: 'pipe', windowsHide: true },
  );
});

test('release image is pinned and local source roots are validated before every operation', () => {
  assert.match(source, /STORAGE_RELEASE_IMAGE_INVALID/);
  assert.match(source, /STORAGE_IMAGE_IDENTITY_INVALID/);
  assert.match(source, /STORAGE_LOCAL_REPARSE_DENIED/);
  assert.match(source, /STORAGE_RELEASE_ROOT_INVALID/);
  assert.match(source, /STORAGE_ISOLATED_CLEANUP_IDENTITY_INVALID/);
  assert.ok(
    source.indexOf('$release = Read-StorageRelease') <
      source.indexOf('$initialized = Invoke-IsolatedStorage'),
  );
  const checkStart = source.indexOf("$storagePhase = 'readonly-live-verification'");
  const checkBranch = source.slice(
    checkStart,
    source.indexOf('$result | ConvertTo-Json', checkStart),
  );
  assert.match(checkBranch, /readonly-isolated-verification/);
  assert.match(
    checkBranch,
    /Invoke-IsolatedStorage \$images\[0\]\.Id \$release '1000:1000' '--check-readonly'/,
  );
  assert.doesNotMatch(checkBranch, /--apply/);
});

test('cold CheckOnly verifies through the isolated nonroot check, while live API uses exec', () => {
  const command = `$ErrorActionPreference='Stop';$t=$null;$e=$null;$a=[Management.Automation.Language.Parser]::ParseFile('${filename.replaceAll("'", "''")}',[ref]$t,[ref]$e);$branch=$a.Find({param($n)$n -is [Management.Automation.Language.IfStatementAst] -and $n.Extent.Text.Contains("readonly-live-verification")},$true);
 $ExecuteInitialize=$false;$images=@(@{Id=('sha256:'+('a'*64))});$release=@{};$storagePhase='';$script:isolated=0;$script:live=0;function Write-StorageTrace {param($Phase)}
 function Invoke-IsolatedStorage {param($ImageId,$Release,$User,$Mode) if($ImageId -cne $images[0].Id -or $User -cne '1000:1000' -or $Mode -cne '--check-readonly'){throw 'UNSAFE_COLD_CHECK'};$script:isolated++;return '{"success":true,"storage_permissions_verified":true,"storage_write_access_verified":false}'}
 function Invoke-StorageDocker {param($Arguments) if($Arguments[0] -cne 'exec' -or $Arguments[1] -cne '--user' -or $Arguments[2] -cne '1000:1000' -or $Arguments[-1] -cne '--check-readonly'){throw 'UNSAFE_LIVE_CHECK'};$script:live++;return '{"success":true,"storage_permissions_verified":true,"storage_write_access_verified":false}'}
 $api=$null;. ([scriptblock]::Create($branch.Extent.Text));if($script:isolated -ne 1 -or $script:live -ne 0 -or $storagePhase -cne 'readonly-isolated-verification' -or $result.success -ne $true -or $result.storage_write_access_verified -ne $false){throw 'COLD_CHECK_FAILED'};
 $api=@{Id=('b'*64);State=@{Running=$false}};. ([scriptblock]::Create($branch.Extent.Text));if($script:isolated -ne 2 -or $script:live -ne 0){throw 'STOPPED_API_CHECK_FAILED'};
 $api=@{Id=('b'*64);State=@{Running=$true}};. ([scriptblock]::Create($branch.Extent.Text));if($script:isolated -ne 2 -or $script:live -ne 1 -or $storagePhase -cne 'readonly-live-verification' -or $result.storage_write_access_verified -ne $false){throw 'LIVE_CHECK_FAILED'};`;
  execFileSync(
    'pwsh.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(command, 'utf16le').toString('base64'),
    ],
    { stdio: 'pipe', windowsHide: true },
  );
});

test('optional Docker Volumes property and empty cleanup stdout are safe in StrictMode', () => {
  const command = `Set-StrictMode -Version Latest;$ErrorActionPreference='Stop';
 foreach($json in @('{"Config":{}}','{"Config":{"Volumes":null}}')){
  $image=$json|ConvertFrom-Json;$property=$image.Config.PSObject.Properties['Volumes'];
  if($null -ne $property -and $null -ne $property.Value -and @($property.Value.PSObject.Properties).Count -ne 0){throw 'UNEXPECTED_VOLUME'}
 }
 $image='{"Config":{"Volumes":{"/foreign":{}}}}'|ConvertFrom-Json;$property=$image.Config.PSObject.Properties['Volumes'];
 if($null -eq $property -or @($property.Value.PSObject.Properties).Count -ne 1){throw 'VOLUME_VALIDATION_LOST'}
 function EmptyOutput {};$remaining=[string](EmptyOutput);if(-not [string]::IsNullOrWhiteSpace($remaining)){throw 'EMPTY_STDOUT_NOT_EMPTY'};
 `;
  execFileSync(
    'pwsh.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(command, 'utf16le').toString('base64'),
    ],
    { stdio: 'pipe', windowsHide: true },
  );
  assert.doesNotMatch(source, /\$images\[0\]\.Config\.Volumes/);
  assert.match(source, /failure_phase = \$storagePhase/);
  assert.match(source, /exception_type = \$_\.Exception\.GetType\(\)\.Name/);
});

test('actual timed-out client and child are terminated before returning unverified', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'riverchat-client-timeout-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const identities = path.join(root, 'processes.json').replaceAll("'", "''");
  const probe = `$ErrorActionPreference='Stop';$info=[Diagnostics.ProcessStartInfo]::new((Get-Process -Id $PID).Path);$info.UseShellExecute=$false;$info.CreateNoWindow=$true;foreach($arg in @('-NoProfile','-NonInteractive','-Command','Start-Sleep -Seconds 60')){[void]$info.ArgumentList.Add($arg)};$child=[Diagnostics.Process]::Start($info);@(@{id=$PID;ticks=(Get-Process -Id $PID).StartTime.Ticks},@{id=$child.Id;ticks=$child.StartTime.Ticks})|ConvertTo-Json|Set-Content -LiteralPath '${identities}';Start-Sleep -Seconds 60`;
  const encodedProbe = Buffer.from(probe, 'utf16le').toString('base64');
  const command = `$ErrorActionPreference='Stop';function Write-StorageTrace {param($Phase)};$t=$null;$e=$null;$a=[Management.Automation.Language.Parser]::ParseFile('${filename.replaceAll("'", "''")}',[ref]$t,[ref]$e);$f=$a.Find({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Invoke-StorageProcess'},$true);. ([scriptblock]::Create($f.Extent.Text));
 try{
  $rejected=$false;try{Invoke-StorageProcess (Get-Process -Id $PID).Path @('-NoProfile','-NonInteractive','-EncodedCommand','${encodedProbe}') 3;throw 'TIMEOUT_RETURNED_SUCCESS'}catch{if($_.Exception.Message -cne 'STORAGE_EXEC_OUTCOME_UNVERIFIED'){throw};$rejected=$true};
  if(-not $rejected -or -not (Test-Path -LiteralPath '${identities}')){throw 'PROBE_NOT_STARTED'};
  $rows=@(Get-Content -Raw -LiteralPath '${identities}'|ConvertFrom-Json);if($rows.Count -ne 2){throw 'CHILD_NOT_STARTED'};
  foreach($row in $rows){$p=Get-Process -Id $row.id -ErrorAction SilentlyContinue;if($null -ne $p -and $p.StartTime.Ticks -eq $row.ticks){throw 'TIMED_OUT_PROCESS_SURVIVED'}};
 }finally{
  if(Test-Path -LiteralPath '${identities}'){foreach($row in @(Get-Content -Raw -LiteralPath '${identities}'|ConvertFrom-Json)){$p=Get-Process -Id $row.id -ErrorAction SilentlyContinue;if($null -ne $p -and $p.StartTime.Ticks -eq $row.ticks){$p.Kill($true);[void]$p.WaitForExit(5000)}}}
 };exit 0`;
  execFileSync(
    'pwsh.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(command, 'utf16le').toString('base64'),
    ],
    { stdio: 'pipe', windowsHide: true, timeout: 20000 },
  );
});

test(
  'opt-in real isolated provisioning uses temporary fixtures and cleans its containers',
  { skip: !process.env.RIVERCHAT_STORAGE_ISOLATED_TEST_IMAGE },
  (t) => {
    const image = process.env.RIVERCHAT_STORAGE_ISOLATED_TEST_IMAGE;
    assert.match(image, /^sha256:[a-f0-9]{64}$/);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'riverchat-storage-probe-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const data = path.join(root, 'data');
    const logs = path.join(root, 'logs');
    fs.mkdirSync(path.join(data, 'whatsapp-uploads'), { recursive: true });
    fs.mkdirSync(logs);
    const command = `Set-StrictMode -Version Latest;$ErrorActionPreference='Stop';
 $t=$null;$e=$null;$a=[Management.Automation.Language.Parser]::ParseFile('${filename.replaceAll("'", "''")}',[ref]$t,[ref]$e);
 foreach($f in $a.FindAll({param($n)$n -is [Management.Automation.Language.FunctionDefinitionAst]},$false)){. ([scriptblock]::Create($f.Extent.Text))};
 $storageProgram=@'
${program}
'@
 $release=@{RIVERCHAT_DATA_ROOT='${data.replaceAll("'", "''")}';RIVERCHAT_LOG_ROOT='${logs.replaceAll("'", "''")}'};
 $initialized=Invoke-IsolatedStorage '${image}' $release '0:0' '--apply' | ConvertFrom-Json;
 if($initialized.success -ne $true){throw 'TEST_INITIALIZATION_FAILED'};
 $verified=Invoke-IsolatedStorage '${image}' $release '1000:1000' '--check' | ConvertFrom-Json;
 if($verified.success -ne $true -or $verified.storage_permissions_verified -ne $true){throw 'TEST_NONROOT_VERIFICATION_FAILED'};
 `;
    execFileSync(
      'pwsh.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(command, 'utf16le').toString('base64'),
      ],
      { stdio: 'pipe', windowsHide: true, timeout: 60000 },
    );
  },
);
