const { execFileSync } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');

const helper = path.join(__dirname, 'social-native-runtime.ps1').replaceAll("'", "''");

function run(script) {
  execFileSync(
    'pwsh',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(
        "$ErrorActionPreference='Stop'\n. '" + helper + "'\n" + script + '\nexit 0',
        'utf16le',
      ).toString('base64'),
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
  );
}

test('Social activation is scoped to the existing API and web containers', () => {
  run(`
$argsList = @(Get-SocialRuntimeActivationArguments)
if ((($argsList | Select-Object -Last 2) -join ',') -cne 'api,web' -or '--no-deps' -cnotin $argsList) { throw 'BAD_ACTIVATION_SCOPE' }
$before = @('api','web','admin-panel','mongodb','leaf-postgres' | ForEach-Object {
  [pscustomobject]@{Service=$_; Id=$_; Image='same-image'; ImageRef='same-image'; Running=$true; Status='running'}
})
$after = @($before | ForEach-Object { $_.PSObject.Copy() })
$after[0].Id = 'api-new'
$after[0].ImageRef = 'new-image'
$after[1].Id = 'web-new'
Assert-SocialRuntimeTransition $before $after 'new-image'
$after[2].Id = 'admin-changed'
try { Assert-SocialRuntimeTransition $before $after 'new-image'; throw 'ADMIN_RESTART_ACCEPTED' }
catch { if ($_.Exception.Message -cne 'RUNTIME_SOCIAL_UNRELATED_SERVICE_CHANGED') { throw } }
`);
});

test('the existing OpenIM dependencies start before its endpoints', () => {
  run(`
$services = @('mongo','etcd','kafka','minio','redis','openim-server','openim-chat')
$script:started = [Collections.Generic.List[string]]::new()
$docker = {
  param([string[]]$arguments)
  switch ($arguments[0]) {
    'container' {
      if ('label=com.docker.compose.project=openim-local-poc' -cnotin $arguments) { throw 'PROJECT_SCOPE' }
      $service = ($arguments | Where-Object {$_ -like '*compose.service=*'}) -replace '^.*='
      return ([string]($services.IndexOf($service) + 1)).PadLeft(64,'0')
    }
    'start' { $script:started.Add($arguments[-1]); return }
    'inspect' { if ($arguments[2] -like '*Running*') { return 'false' }; return 'healthy' }
    default { throw 'UNEXPECTED_DOCKER_COMMAND' }
  }
}
Start-SocialOpenIMContainers $docker
$result = @($script:started | ForEach-Object {[int]$_}) -join ','
if ($result -cne '1,2,3,4,5,6,7') { throw 'OPENIM_START_ORDER' }
`);
});

test('OpenIM validates the entire inventory before starting a container', () => {
  run(`
try { Start-SocialOpenIMContainers { param($arguments); if ($arguments[0] -cne 'container') { throw 'MUTATION' } }; throw 'INVALID_INVENTORY_ACCEPTED' }
catch { if ($_.Exception.Message -cne 'RUNTIME_SOCIAL_OPENIM_INVENTORY_INVALID') { throw } }
`);
});

test('Social preflight reports missing config by name and checks receiver IDs', () => {
  run(`
$envConfig = @{
  SOCIAL_HUB_API_BASE_URL='http://leaf-hub:3050'
  SOCIAL_HUB_OIDC_PRIVATE_KEY='test'
  SOCIAL_HUB_RESOLVER_JWT_PUBLIC_KEY='test'
  SOCIAL_OPENIM_AGENT_RECEIVER_IDS='agent_a,agent_b'
  SOCIAL_OPENIM_AGENT_RECEIVERS_ENABLED='true'
  LEAF_TENANT_ID='test'
  OPENIM_PUBLIC_API_URL='http://127.0.0.1:18002'
  OPENIM_PUBLIC_WS_URL='ws://127.0.0.1:18001'
}
Assert-SocialRuntimeEnvironment $envConfig
$envConfig.SOCIAL_OPENIM_AGENT_RECEIVER_IDS='agent_a,agent_a'
try { Assert-SocialRuntimeEnvironment $envConfig; throw 'DUPLICATE_IDS_ACCEPTED' }
catch { if ($_.Exception.Message -cne 'RUNTIME_SOCIAL_RECEIVER_IDS_INVALID') { throw } }
$envConfig.Remove('SOCIAL_HUB_OIDC_PRIVATE_KEY')
try { Assert-SocialRuntimeEnvironment $envConfig; throw 'MISSING_KEY_ACCEPTED' }
catch { if ($_.Exception.Message -cne 'RUNTIME_SOCIAL_MISSING_ENV_SOCIAL_HUB_OIDC_PRIVATE_KEY') { throw } }
`);
});

test('Social requires the exact read-only authority mounts and private OpenIM network', () => {
  run(`
Set-StrictMode -Version Latest
$api = [pscustomobject]@{NetworkSettings=@{Networks=@{'openim-local-poc_openim'=@{NetworkID='network'}}}}
$web = [pscustomobject]@{HostConfig=@{PortBindings=@{}};Mounts=@(
  [pscustomobject]@{Destination='/etc/nginx/conf.d/social-authority.conf';Source='conf';Type='bind';RW=$false}
  [pscustomobject]@{Destination='/etc/nginx/social-authority/tls.crt';Source='cert';Type='bind';RW=$false}
  [pscustomobject]@{Destination='/etc/nginx/social-authority/tls.key';Source='key';Type='bind';RW=$false}
)}
$check = { Assert-SocialRuntimeConnections $api $web 'conf' 'cert' 'key' { param($path); $path } }
& $check
$web.Mounts[2].Source='wrong'
try { & $check; throw 'WRONG_SOURCE_ACCEPTED' }
catch { if ($_.Exception.Message -cne 'RUNTIME_SOCIAL_WEB_AUTHORITY_MOUNT_INVALID') { throw } }
$web.Mounts[2].Source='key'
$web.Mounts[2].RW=$true
try { & $check; throw 'WRITABLE_KEY_ACCEPTED' }
catch { if ($_.Exception.Message -cne 'RUNTIME_SOCIAL_WEB_AUTHORITY_MOUNT_INVALID') { throw } }
$web.Mounts[2].RW=$false
$api.NetworkSettings.Networks.Clear()
try { & $check; throw 'MISSING_NETWORK_ACCEPTED' }
catch { if ($_.Exception.Message -cne 'RUNTIME_SOCIAL_OPENIM_NETWORK_MISSING') { throw } }
$api.NetworkSettings.Networks['openim-local-poc_openim'] = @{NetworkID='network'}
$web.HostConfig.PortBindings = [pscustomobject]@{}
& $check
$web.HostConfig.PortBindings = [pscustomobject]@{'8443/tcp'=@([pscustomobject]@{HostPort='8443'})}
try { & $check; throw 'PUBLISHED_AUTHORITY_OBJECT_ACCEPTED' }
catch { if ($_.Exception.Message -cne 'RUNTIME_SOCIAL_AUTHORITY_PORT_PUBLISHED') { throw } }
$web.HostConfig.PortBindings = @{}
$web.HostConfig.PortBindings['8443/tcp'] = @(@{HostPort='8443'})
try { & $check; throw 'PUBLISHED_AUTHORITY_ACCEPTED' }
catch { if ($_.Exception.Message -cne 'RUNTIME_SOCIAL_AUTHORITY_PORT_PUBLISHED') { throw } }
`);
});

test('protected Social env setup validates input and never replaces an existing file', () => {
  run(`
$folder = Join-Path ('D:/DXX/M') ('social-env-test-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($folder)
try {
  $privatePem = Join-Path $folder 'private.pem'
  $publicPem = Join-Path $folder 'public.pem'
  $target = Join-Path $folder 'social-runtime.env'
  $settings = @{
    SOCIAL_TENANT_ID='test'
    SOCIAL_HUB_API_BASE_URL='http://leaf-hub:3050'
    SOCIAL_OPENIM_AGENT_RECEIVER_IDS='agent_a,agent_b'
    OPENIM_PUBLIC_API_URL='http://127.0.0.1:18002'
    OPENIM_PUBLIC_WS_URL='ws://127.0.0.1:18001'
  }
  $check = { param($path, $directory); if (-not (Test-Path -LiteralPath $path)) { throw 'PATH_NOT_FOUND' } }
  $write = { New-SocialRuntimeEnvironment $folder $privatePem $publicPem $settings $check -AssertKeySource { param($path); if (!(Test-Path -LiteralPath $path)) { throw "MISSING" } } }
  try { & $write; throw 'MISSING_PEM_ACCEPTED' }
  catch { if ($_.Exception.Message -cne 'RUNTIME_SOCIAL_PEM_MISSING_SOCIAL_HUB_OIDC_PRIVATE_KEY') { throw } }
  [IO.File]::WriteAllText($privatePem, 'invalid')
  try { & $write; throw 'INVALID_PEM_ACCEPTED' }
  catch { if ($_.Exception.Message -cne 'RUNTIME_SOCIAL_PEM_INVALID_SOCIAL_HUB_OIDC_PRIVATE_KEY') { throw } }
  [IO.File]::WriteAllLines($privatePem, @('-----BEGIN PRIVATE KEY-----','AA==','-----END PRIVATE KEY-----'))
  [IO.File]::WriteAllLines($publicPem, @('-----BEGIN PUBLIC KEY-----','AA==','-----END PUBLIC KEY-----'))
  $rejectTarget = { param($path, $directory); if ((Split-Path $path -Leaf) -ceq 'social-runtime.env') { throw 'ACL_REJECTED' } }
  try { New-SocialRuntimeEnvironment $folder $privatePem $publicPem $settings $rejectTarget -AssertKeySource { param($path) }; throw 'BAD_ACL_ACCEPTED' }
  catch { if ($_.Exception.Message -cne 'ACL_REJECTED') { throw } }
  if (Test-Path -LiteralPath $target) { throw 'INCOMPLETE_ENV_LEFT_BEHIND' }
  & $write
  $content = [IO.File]::ReadAllText($target)
  if (!$content.Contains('-----BEGIN PRIVATE KEY-----\\nAA==\\n-----END PRIVATE KEY-----')) { throw 'INVALID_ENV_FORMAT' }
  try { & $write; throw 'EXISTING_FILE_OVERWRITTEN' }
  catch { if ($_.Exception.Message -cne 'RUNTIME_SOCIAL_ENV_EXISTS') { throw } }
  if ([IO.File]::ReadAllText($target) -cne $content) { throw 'ENV_CONTENT_CHANGED' }
} finally {
  foreach ($file in [IO.Directory]::GetFiles($folder)) { [IO.File]::Delete($file) }
  [IO.Directory]::Delete($folder)
}
`);
});

test('external key validation rejects relative paths and an untrusted ACL', () => {
  run(`
try { Assert-SocialRuntimeKeySource './key.pem'; throw 'RELATIVE_KEY_ACCEPTED' }
catch { if ($_.Exception.Message -cne 'RUNTIME_SOCIAL_KEY_PATH_INVALID') { throw } }
$folder = Join-Path 'D:/DXX/M' ('social-acl-test-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($folder)
$key = Join-Path $folder 'key.pem'
try {
  [IO.File]::WriteAllText($key, 'test')
  $acl = Get-Acl -LiteralPath $key
  $everyone = [Security.Principal.SecurityIdentifier]::new('S-1-1-0')
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($everyone, 'Read', 'Allow'))
  Set-Acl -LiteralPath $key -AclObject $acl
  try { Assert-SocialRuntimeKeySource $key; throw 'UNTRUSTED_KEY_ACL_ACCEPTED' }
  catch { if ($_.Exception.Message -cne 'RUNTIME_SOCIAL_KEY_ACL_NOT_TRUSTED') { throw } }
} finally {
  [IO.File]::Delete($key)
  [IO.Directory]::Delete($folder)
}
`);
});

test('Social compose transition preserves the established three files and restores the overlay', () => {
  run(`
$prior = @('D:/base.yml','D:/voice.yml','D:/office.yml')
$social = 'D:/social.yml'
$result = @(Get-SocialRuntimeComposeFiles $prior $prior $social)
if (($result -join ',') -cne (($prior + $social) -join ',')) { throw 'OVERLAY_NOT_ADDED' }
$result = @(Get-SocialRuntimeComposeFiles ($prior + $social) $prior $social)
if ($result.Count -ne 4) { throw 'OVERLAY_DUPLICATED' }
try { Get-SocialRuntimeComposeFiles @('D:/base.yml','D:/voice.yml','D:/other.yml') $prior $social; throw 'WRONG_OFFICE_ACCEPTED' }
catch { if ($_.Exception.Message -cne 'RUNTIME_SOCIAL_COMPOSE_SET_INVALID') { throw } }
try { Get-SocialRuntimeComposeFiles ($prior + 'D:/unknown.yml') $prior $social; throw 'UNKNOWN_OVERLAY_ACCEPTED' }
catch { if ($_.Exception.Message -cne 'RUNTIME_SOCIAL_COMPOSE_SET_INVALID') { throw } }
`);
});
