'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const { readFileSync } = require('node:fs');
const { parse } = require('dotenv');
const scriptPath = join(__dirname, 'prepare-native-runtime.ps1');

test('formal image and prepared config preserve the original empty-plugin policy', () => {
  const dockerfile = readFileSync(join(__dirname, '..', 'Dockerfile'), 'utf8');
  const source = readFileSync(scriptPath, 'utf8');
  assert.match(
    dockerfile,
    /RUN mkdir -p \/opt\/riverchat\/plugins-empty && chown node:node \/opt\/riverchat\/plugins-empty/,
  );
  assert.match(dockerfile, /ENV DEPLOYMENT_PLUGINS_DIR=\/opt\/riverchat\/plugins-empty/);
  assert.match(dockerfile, /ENV DEPLOYMENT_PLUGIN_DATA_DIR=\/app\/data\/plugins-empty/);
  assert.match(source, /DEPLOYMENT_PLUGINS_DIR = '\/opt\/riverchat\/plugins-empty'/);
  assert.match(source, /DEPLOYMENT_PLUGIN_DATA_DIR = '\/app\/data\/plugins-empty'/);
  assert.doesNotMatch(source, /LEAF_LOGIN_ENABLED\s*=\s*'false'|LEAF_TOKEN_LOCKER_KEY_HEX\s*=/);
  const pluginLayer = dockerfile.indexOf('RUN mkdir -p /opt/riverchat/plugins-empty');
  assert.ok(pluginLayer > dockerfile.indexOf('npm prune --production'));
  assert.ok(pluginLayer < dockerfile.indexOf('ARG BUILD_COMMIT='));
  assert.match(
    dockerfile,
    /USER root\s+RUN mkdir -p \/opt\/riverchat\/plugins-empty[^\r\n]*\s+USER node/,
  );
});

test('preserved onboarding inputs use the protected formal directory, not a candidate tree', () => {
  const source = readFileSync(scriptPath, 'utf8');
  const sourceRootAssignment = source.match(/^\$sourceRoot\s*=.*$/m)?.[0] ?? '';
  assert.match(sourceRootAssignment, /Join-Path\s+\$privateRoot\s+'preserved-onboarding'/);
  assert.doesNotMatch(
    sourceRootAssignment,
    /\.codex-temp|leaf-login-foundation-acceptance-20260929/,
  );
  assert.match(source, /function Assert-PreservedSource\([\s\S]*?Assert-OwnerOnlyAcl/);
  assert.match(source, /Assert-PreservedSource \$sourceRoot -Directory/);
  assert.match(source, /preserved_source_acl_verified\s*=\s*\$true/);
});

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
    $pattern='\\.codex-temp|(?<![A-Za-z0-9])[A-Za-z]:[\\/]'
    if ('endpoint: https://example.test/api' -match $pattern) { throw 'FALSE_HOST_PATH' }
    if ('path: D:/old/config' -notmatch $pattern) { throw 'MISSED_HOST_PATH' }
  `);
});

test('publication is gated and does not claim external session verification', () => {
  const source = readFileSync(scriptPath, 'utf8');
  assert.match(source, /RELOCATION_MANIFEST_PIN_REQUIRED/);
  assert.match(source, /\[IO.FileMode\]::CreateNew/);
  assert.match(source, /whatsapp_external_session_verified = \$false/);
  assert.match(source, /source_acl_verified = \$false/);
  assert.match(source, /Add-PreservedConfiguration \$values @\(\$credsPath/);
  assert.doesNotMatch(source, /Write-Output[^\r\n]*Exception|Write-Output[^\r\n]*\.Message/);
});

const relocation =
  bindings +
  `
  $rows=Read-PreservedBindings (ConvertTo-Json -InputObject @($first,$second))
  $manifest=[pscustomobject]@{format_version=1;tenant_id=$tenantId;relocation_verified=$true;
    external_session_verified=$false;database_updated=$false;
    accounts=@($rows | ForEach-Object {
      $target='/app/data/whatsapp/'+$_.accountId
      [pscustomobject]@{tenant_id=$_.tenantId;account_id=$_.accountId;river_user_id=$_.riverUserId;
        source_store_path=$_.storePath;target_store_path=$target;target_canonical_source_ref=$target+'/wacli.db';
        target_files=@([pscustomobject]@{relative='wacli.db';bytes=0;sha256=('0'*64)})}
    })}
`;

test('manifest maps every binding without changing identities or original objects; dotenv roundtrip', () => {
  const output = evaluate(
    relocation +
      `
    $mapped=Convert-RelocatedBindings $rows $manifest
    $manifest | Add-Member parent_metadata 'allowed'
    $manifest.accounts[0] | Add-Member parent_metadata 'allowed'
    [void](Convert-RelocatedBindings $rows $manifest)
    if ($mapped.Count -ne 2 -or $rows[0].storePath -cne 'C:/test-only/one') { throw 'SOURCE_CHANGED' }
    foreach ($i in 0,1) {
      foreach ($field in @('tenantId','riverUserId','accountId','label','timeZone')) {
        if ($mapped[$i].$field -cne $rows[$i].$field) { throw 'IDENTITY_CHANGED' }
      }
      if ($mapped[$i].storePath -cne $manifest.accounts[$i].target_store_path) { throw 'TARGET_CHANGED' }
    }
    ConvertTo-LiteralEnv ([ordered]@{LEAF_WHATSAPP_BINDINGS=(ConvertTo-Json -InputObject $mapped -Compress)})
  `,
  );
  const mapped = JSON.parse(parse(output).LEAF_WHATSAPP_BINDINGS);
  assert.equal(mapped.length, 2);
  assert.equal(mapped[0].storePath, '/app/data/whatsapp/00000000-0000-4000-8000-000000000001');
  assert.equal(mapped[1].label, 'Test two');
});

test('manifest rejects unknown, duplicate, incomplete, mismatched and nonliteral targets', () => {
  evaluate(
    relocation +
      `
    $original=ConvertTo-Json $manifest -Depth 5
    $changes=@(
      { $m.format_version=2 }, { $m.format_version='1' },
      { $m.tenant_id='other' }, { $m.relocation_verified=$false },
      { $m.relocation_verified='true' }, { $m.accounts=@($m.accounts[0]) },
      { $m.accounts=@($m.accounts[0],$m.accounts[0]) },
      { $m.accounts[0].account_id='00000000-0000-4000-8000-000000000003' },
      { $m.accounts[0].river_user_id='other' },
      { $m.accounts[0].source_store_path='C:/test-only/other' },
      { $m.accounts[0].target_store_path+='/../other' },
      { $m.accounts[0].target_canonical_source_ref+='/extra' },
      { $m.accounts[0].source_store_path=$m.accounts[1].source_store_path },
      { $m.accounts[0].tenant_id='other' }, { $m.accounts[0].target_files=@() },
      { $m.accounts[0].river_user_id=1 }
    )
    foreach ($change in $changes) {
      $m=ConvertFrom-Json $original -NoEnumerate
      & $change
      $failed=$false
      try { [void](Convert-RelocatedBindings $rows $m) } catch { $failed=$true }
      if (-not $failed) { throw 'EXPECTED_REJECTION' }
    }
  `,
  );
});

const temporary = `
  $testRoot=Join-Path ([IO.Path]::GetTempPath()) ('native-config-test-'+[guid]::NewGuid())
  [void][IO.Directory]::CreateDirectory($testRoot)
`;
const protect = `
  $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
  $acl=[Security.AccessControl.DirectorySecurity]::new()
  $acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
  $rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,
    [Security.AccessControl.FileSystemRights]::FullControl,
    [Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit',
    [Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow)
  $acl.AddAccessRule($rule);Set-Acl -LiteralPath $testRoot -AclObject $acl
`;

test('official constants ignore comments and string contents', () => {
  evaluate(
    temporary +
      `
    try {
      $path=Join-Path $testRoot 'source.js'
      $lines=@(
        '// const leaf_url = ''https://comment.invalid''',
        'const message = "const leaf_url = ''https://string.invalid''";',
        '/*',
        'const leaf_url = ''https://block-comment.invalid'';',
        '*/',
        'const messageTemplate = '+[char]96,
        'const leaf_url = ''https://template.invalid'';',
        [char]96+';',
        'export const leaf_url = ''https://official.example/api'';'
      )
      [IO.File]::WriteAllLines($path,$lines)
      if ((Read-OfficialConst $path 'leaf_url') -cne 'https://official.example/api') {
        throw 'COMMENT_OR_STRING_CONSTANT_ACCEPTED'
      }
      [IO.File]::WriteAllLines($path,@(
        '// const leaf_url = ''https://comment.invalid''',
        'const message = "const leaf_url = ''https://string.invalid''";'
      ))
      $failed=$false
      try { [void](Read-OfficialConst $path 'leaf_url') } catch { $failed=$true }
      if (-not $failed) { throw 'NON_CODE_CONSTANT_ACCEPTED' }
    } finally { Remove-Item -LiteralPath $testRoot -Recurse -Force }
  `,
  );
});

test('pinned manifest reader rejects missing or incorrect pin before mapping', () => {
  evaluate(
    relocation +
      temporary +
      `
    try {
      foreach ($account in $manifest.accounts) {
        $dir=Join-Path $testRoot $account.account_id
        [void][IO.Directory]::CreateDirectory($dir)
        $account.target_files=@(foreach ($name in @('session.db','wacli.db')) {
          $file=Join-Path $dir $name
          [IO.File]::WriteAllText($file,'test-only-content')
          [pscustomobject]@{relative=$name;bytes=(Get-Item $file).Length;sha256=(Get-FileHash $file).Hash}
        })
      }
      $path=Join-Path $testRoot 'manifest.json'
      [IO.File]::WriteAllText($path,(ConvertTo-Json $manifest -Depth 5))
      foreach ($pin in @('',('0'*64))) {
        $failed=$false
        try { [void](Read-RelocatedBindings $rows $path $pin $testRoot) } catch { $failed=$true }
        if (-not $failed) { throw 'EXPECTED_REJECTION' }
      }
      $pin=(Get-FileHash $path -Algorithm SHA256).Hash
      $mapped=Read-RelocatedBindings $rows $path $pin $testRoot
      if ($mapped.Count -ne 2) { throw 'MAPPING_LOST' }
    } finally { Remove-Item -LiteralPath $testRoot -Recurse -Force }
  `,
  );
});

test('private publication verifies owner-only ACL, refuses overwrite and rolls back its own partial pair', () => {
  evaluate(
    temporary +
      protect +
      `
    try {
      $api=[Text.Encoding]::UTF8.GetBytes("TEST_VALUE='literal$'"+[char]10)
      $yaml=[Text.Encoding]::UTF8.GetBytes('version: 1')
      Publish-PrivateConfiguration $testRoot $api $yaml
      Assert-OwnerOnlyAcl (Join-Path $testRoot 'api.env')
      $failed=$false
      try { Publish-PrivateConfiguration $testRoot $yaml $api } catch { $failed=$true }
      if (-not $failed -or [IO.File]::ReadAllText((Join-Path $testRoot 'librechat.yaml')) -cne 'version: 1') {
        throw 'OVERWRITE_ALLOWED'
      }
      [IO.File]::Delete((Join-Path $testRoot 'api.env'))
      $failed=$false
      try { Publish-PrivateConfiguration $testRoot $api $yaml } catch { $failed=$true }
      if (-not $failed -or [IO.File]::Exists((Join-Path $testRoot 'api.env'))) { throw 'PARTIAL_PAIR_LEFT' }
      & icacls.exe $testRoot /grant '*S-1-1-0:(R)' | Out-Null
      if ($LASTEXITCODE -ne 0) { throw 'TEST_ACL_SETUP_FAILED' }
      $failed=$false
      try { Publish-PrivateConfiguration $testRoot $api $yaml } catch { $failed=$true }
      if (-not $failed -or [IO.File]::Exists((Join-Path $testRoot 'api.env'))) { throw 'BROAD_ACL_ACCEPTED' }
    } finally { Remove-Item -LiteralPath $testRoot -Recurse -Force }
  `,
  );
});

test('private publication tries every rollback deletion and reports incomplete cleanup', () => {
  evaluate(
    temporary +
      protect +
      `
    $global:deleteAttempts=[Collections.Generic.List[string]]::new()
    function Remove-CreatedPrivateFile([string]$Path) {
      $global:deleteAttempts.Add($Path)
      if ($Path.EndsWith('api.env',[StringComparison]::OrdinalIgnoreCase)) {
        throw 'SIMULATED_DELETE_FAILURE'
      }
      [IO.File]::Delete($Path)
    }
    try {
      $api=[Text.Encoding]::UTF8.GetBytes('api-content')
      $failed=$false
      try { Publish-PrivateConfiguration $testRoot $api $null }
      catch { $failed=$_.Exception.Message -ceq 'PRIVATE_CONFIGURATION_PUBLICATION_ROLLBACK_INCOMPLETE' }
      if (-not $failed) { throw 'ROLLBACK_FAILURE_NOT_REPORTED' }
      if ($global:deleteAttempts.Count -ne 2) { throw 'ROLLBACK_SKIPPED_LATER_DELETE' }
      if (-not [IO.File]::Exists((Join-Path $testRoot 'api.env'))) { throw 'FAILED_DELETE_WAS_NOT_RETAINED' }
      if ([IO.File]::Exists((Join-Path $testRoot 'librechat.yaml'))) { throw 'LATER_DELETE_WAS_SKIPPED' }
    } finally {
      Remove-Item -LiteralPath $testRoot -Recurse -Force
      Remove-Variable deleteAttempts -Scope Global -ErrorAction SilentlyContinue
    }
  `,
  );
});

test('preserved sources verify every nested directory ACL, inheritance, containment and reparse safety', () => {
  evaluate(
    temporary +
      `
    function Protect-TestDirectory([string]$Path) {
      [void][IO.Directory]::CreateDirectory($Path)
      $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
      & icacls.exe $Path /inheritance:r /grant "*$($sid.Value):(OI)(CI)F" | Out-Null
      if ($LASTEXITCODE -ne 0) { throw 'TEST_ACL_SETUP_FAILED' }
    }
    try {
      $sourceRoot=Join-Path $testRoot 'preserved-onboarding'
      $secrets=Join-Path $sourceRoot 'secrets'
      $tenant=Join-Path $secrets 'tenant'
      Protect-TestDirectory $sourceRoot
      Protect-TestDirectory $secrets
      Protect-TestDirectory $tenant
      $file=Join-Path $tenant 'input.json'
      [IO.File]::WriteAllText($file,'test-only')
      Assert-PreservedSource $sourceRoot -Directory
      Assert-PreservedSource $file

      & icacls.exe $secrets /grant '*S-1-1-0:(R)' | Out-Null
      if ($LASTEXITCODE -ne 0) { throw 'TEST_ACL_SETUP_FAILED' }
      $failed=$false
      try { Assert-PreservedSource $file } catch { $failed=$true }
      if (-not $failed) { throw 'BROAD_NESTED_ACL_ACCEPTED' }

      $outside=Join-Path $testRoot 'outside'
      Protect-TestDirectory $outside
      $outsideFile=Join-Path $outside 'input.json'
      [IO.File]::WriteAllText($outsideFile,'test-only')
      $failed=$false
      try { Assert-PreservedSource $outsideFile } catch { $failed=$true }
      if (-not $failed) { throw 'OUTSIDE_SOURCE_ROOT_ACCEPTED' }

      $link=Join-Path $tenant 'linked'
      New-Item -ItemType Junction -Path $link -Target $outside | Out-Null
      $failed=$false
      try { Assert-PreservedSource (Join-Path $link 'input.json') } catch { $failed=$true }
      if (-not $failed) { throw 'NESTED_REPARSE_ACCEPTED' }
    } finally { Remove-Item -LiteralPath $testRoot -Recurse -Force }
  `,
  );
});

test('private directory ACL requires inheritance to both files and child directories', () => {
  const source = readFileSync(scriptPath, 'utf8');
  assert.match(
    source,
    /\$Directory -and[\s\S]*?ObjectInherit[\s\S]*?ContainerInherit[\s\S]*?PRIVATE_DIRECTORY_INHERITANCE_REQUIRED/,
  );
});

test('target file verification rejects tampering, traversal, duplicates and incomplete inventory', () => {
  evaluate(
    relocation +
      temporary +
      `
    try {
      $account=$manifest.accounts[0]
      $dir=Join-Path $testRoot $account.account_id
      [void][IO.Directory]::CreateDirectory($dir)
      $account.target_files=@(foreach ($name in @('session.db','wacli.db')) {
        $file=Join-Path $dir $name
        [IO.File]::WriteAllText($file,'test-only-content')
        [pscustomobject]@{relative=$name;bytes=(Get-Item $file).Length;sha256=(Get-FileHash $file).Hash}
      })
      Assert-RelocationFiles $account $testRoot
      $original=ConvertTo-Json $account -Depth 5
      foreach ($change in @(
        { $a.target_files[0].bytes++ }, { $a.target_files[0].bytes=-1 },
        { $a.target_files[0].bytes='17' }, { $a.target_files[0].sha256='0'*64 },
        { $a.target_files[0].relative='../outside' },
        { $a.target_files[0].relative='C:/outside' },
        { $a.target_files[0].relative='session.db:stream' },
        { $a.target_files[0].relative='missing.db' },
        { $a.target_files+=@($a.target_files[0]) },
        { $a.target_files=@($a.target_files[0]) }
      )) {
        $a=ConvertFrom-Json $original -NoEnumerate
        & $change
        $failed=$false
        try { Assert-RelocationFiles $a $testRoot } catch { $failed=$true }
        if (-not $failed) { throw 'EXPECTED_FILE_REJECTION' }
      }
      [IO.File]::WriteAllText((Join-Path $dir 'unlisted.txt'),'test')
      $failed=$false
      try { Assert-RelocationFiles $account $testRoot } catch { $failed=$true }
      if (-not $failed) { throw 'UNLISTED_FILE_ACCEPTED' }
    } finally { Remove-Item -LiteralPath $testRoot -Recurse -Force }
  `,
  );
});

test('literal reader rejects missing/duplicate SOP and preserves literal credentials', () => {
  const output = evaluate(
    temporary +
      `
    try {
      $path=Join-Path $testRoot 'test.env'
      foreach ($text in @('OTHER=value',("AI_SOP_MCP_TOKEN=a"+[char]10+"AI_SOP_MCP_TOKEN=b"))) {
        [IO.File]::WriteAllText($path,$text)
        $failed=$false
        try { [void](Read-LiteralAssignment $path 'AI_SOP_MCP_TOKEN') } catch { $failed=$true }
        if (-not $failed) { throw 'EXPECTED_REJECTION' }
      }
      [IO.File]::WriteAllText($path,"AI_SOP_MCP_TOKEN='literal"+[char]36+"TOKEN#suffix'")
      ConvertTo-LiteralEnv ([ordered]@{AI_SOP_MCP_TOKEN=(Read-LiteralAssignment $path 'AI_SOP_MCP_TOKEN')})
    } finally { Remove-Item -LiteralPath $testRoot -Recurse -Force }
  `,
  );
  assert.equal(parse(output).AI_SOP_MCP_TOKEN, 'literal$TOKEN#suffix');
});

test('own configuration preserves false flags and voice credentials without enabling voice', () => {
  const output = evaluate(
    temporary +
      `
    try {
      $path=Join-Path $testRoot 'test.env'
      [IO.File]::WriteAllText($path,("LEAF_ALL_MCP_TOOLS=false"+[char]10+
        "VOICE_ENGINE_SERVICE_KEY=test-only-key"+[char]10+"OPENID_ROLE_SYNC_ENABLED=false"))
      $values=[ordered]@{LEAF_ALL_MCP_TOOLS='true'}
      Add-PreservedConfiguration $values @($path)
      if ($values.VOICE_ENGINE_ENABLED -cne 'false' -or $values.LEAF_ALL_MCP_TOOLS -cne 'false') {
        throw 'UNCONFIGURED_FEATURE_ENABLED'
      }
      ConvertTo-LiteralEnv $values
    } finally { Remove-Item -LiteralPath $testRoot -Recurse -Force }
  `,
  );
  assert.equal(parse(output).VOICE_ENGINE_SERVICE_KEY, 'test-only-key');
  assert.equal(parse(output).OPENID_ROLE_SYNC_ENABLED, 'false');
});

test('own configuration rejects conflicting sources and incomplete enabled voice', () => {
  evaluate(
    temporary +
      `
    try {
      $firstPath=Join-Path $testRoot 'first.env';$secondPath=Join-Path $testRoot 'second.env'
      [IO.File]::WriteAllText($firstPath,'VOICE_ENGINE_ENABLED=true')
      [IO.File]::WriteAllText($secondPath,'VOICE_ENGINE_ENABLED=false')
      foreach ($paths in @(@($firstPath),@($firstPath,$secondPath))) {
        $failed=$false
        try { Add-PreservedConfiguration ([ordered]@{}) $paths } catch { $failed=$true }
        if (-not $failed) { throw 'EXPECTED_CONFIGURATION_REJECTION' }
      }
    } finally { Remove-Item -LiteralPath $testRoot -Recurse -Force }
  `,
  );
});

test('all MCP flag does not turn originally unconfigured SOP into a publication requirement', () => {
  const output = evaluate(`
    $values=[ordered]@{LEAF_WORK_ASSISTANT_TOOLS='true';LEAF_ALL_MCP_TOOLS='true'}
    $state=Get-PreservedSopState $values
    if ($values.Contains('AI_SOP_MCP_TOKEN') -or $values.LEAF_ALL_MCP_TOOLS -cne 'true') {
      throw 'CONFIGURATION_INVENTED_OR_DISABLED'
    }
    $state | ConvertTo-Json -Compress
  `);
  assert.deepEqual(JSON.parse(output), {
    requiredCredentialsMissing: false,
    status: 'not_configured_in_original_sources',
    featureReady: false,
  });
});

test('two manifest accounts map only the original operator subset with pinned DB source provenance', () => {
  evaluate(
    relocation +
      `
    $operator=@($rows[0])
    $manifest.accounts[0].source_store_path='c:\\test-only\\one'
    $manifest.accounts[1] | Add-Member source_canonical_source_ref 'C:/test-only/two/wacli.db'
    $mapped=Convert-RelocatedBindings $operator $manifest
    if ($mapped.Count -ne 1 -or $mapped[0].accountId -cne $operator[0].accountId -or
      $mapped[0].riverUserId -cne $operator[0].riverUserId -or
      $rows[1].storePath -cne 'C:/test-only/two') { throw 'DB_BINDING_INVENTED' }
    $manifest.accounts[1].source_canonical_source_ref='C:/wrong/wacli.db'
    $failed=$false
    try { [void](Convert-RelocatedBindings $operator $manifest) } catch { $failed=$true }
    if (-not $failed) { throw 'BAD_PROVENANCE_ACCEPTED' }
    $manifest.accounts[1].PSObject.Properties.Remove('source_canonical_source_ref')
    $failed=$false
    try { [void](Convert-RelocatedBindings $operator $manifest) } catch { $failed=$true }
    if (-not $failed) { throw 'MISSING_PROVENANCE_ACCEPTED' }
  `,
  );
});

test('explicit SOP endpoint requires token and preserved token never claims wiki readiness', () => {
  evaluate(`
    $values=[ordered]@{LEAF_SOP_MCP_URL='https://example.test/sop'}
    if (-not (Get-PreservedSopState $values).requiredCredentialsMissing) { throw 'MISSING_TOKEN_HIDDEN' }
    foreach ($token in @('user_provided','',"invalid token")) {
      $values.AI_SOP_MCP_TOKEN=$token
      $failed=$false
      try { [void](Get-PreservedSopState $values) } catch { $failed=$true }
      if (-not $failed) { throw 'PLACEHOLDER_ACCEPTED' }
    }
    $values.AI_SOP_MCP_TOKEN='test-only-token'
    $state=Get-PreservedSopState $values
    if ($state.requiredCredentialsMissing -or $state.featureReady -or
      $state.status -cne 'credentials_preserved_access_policy_unconfigured') { throw 'FALSE_READINESS' }
  `);
});
