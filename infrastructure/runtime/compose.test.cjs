const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, existsSync } = require('node:fs');
const { join } = require('node:path');
const YAML = require('yaml');

const text = readFileSync(join(__dirname, 'compose.yaml'), 'utf8');
const compose = YAML.parse(text);

test('voice transport is optional, private-CA validated and uses no published port', () => {
  const voice = YAML.parse(readFileSync(join(__dirname, 'voice-compose.yaml'), 'utf8'));
  assert.equal(voice.networks['voice-control'].external, true);
  assert.equal(voice.networks['voice-control'].name, 'leaf-voice-control');
  assert.deepEqual(voice.services.api.networks, ['default', 'voice-control']);
  assert.equal(voice.services.api.ports, undefined);
  assert.equal(voice.services.api.environment.NODE_EXTRA_CA_CERTS, '/opt/voice-control/ca.crt');
  const ca = voice.services.api.volumes[0];
  assert.equal(ca.target, '/opt/voice-control/ca.crt');
  assert.equal(ca.read_only, true);
  assert.equal(ca.bind.create_host_path, false);
  assert.match(ca.source, /RIVERCHAT_VOICE_CA_FILE:\?/);
  const startup = readFileSync(join(__dirname, '../../scripts/start-native-runtime.ps1'), 'utf8');
  assert.match(startup, /function Get-RuntimeVoiceOverlayStatus/);
  assert.match(startup, /network', 'ls', '--format', '\{\{\.Name\}\}'/);
  assert.match(startup, /if \(\$voiceOverlayStatus\.Enabled\)/);
  assert.match(startup, /\$script:composeArgs \+= @\('--file', \$voiceComposeFile\)/);
  assert.doesNotMatch(startup, /function (?:Start-VoiceProxy|Assert-VoiceProxyReachable)\b/);
  assert.doesNotMatch(startup, /voice-proxy-reachability|RUNTIME_VOICE_PROXY_REQUIRES_REVIEW/);
});

test('retired administration launchers cannot start a second runtime', () => {
  const root = join(__dirname, '../..');
  for (const path of [
    'docker-compose.unified.yaml',
    'deploy-compose.yml',
    'scripts/unify-leaf-admin.ps1',
    'scripts/restore-unified-admin.ps1',
  ]) {
    assert.equal(existsSync(join(root, path)), false, path);
  }
  const historical = YAML.parse(readFileSync(join(root, 'docker-compose.yml'), 'utf8'));
  assert.equal(historical.services['admin-panel'], undefined);
  assert.equal(historical.services.api, undefined);
  assert.deepEqual(Object.keys(historical.services).sort(), [
    'meilisearch',
    'mongodb',
    'rag_api',
    'vectordb',
  ]);
  for (const service of Object.values(historical.services)) {
    assert.deepEqual(service.profiles, ['legacy-rag']);
  }
});

test('one API owns the web and administration paths', () => {
  assert.deepEqual(Object.keys(compose.services).sort(), [
    'admin-panel',
    'api',
    'leaf-postgres',
    'mongodb',
    'web',
  ]);
  assert.equal(compose.services['admin-panel'].environment.API_SERVER_URL, 'http://api:33080');
  const gateway = readFileSync(join(__dirname, 'nginx.conf'), 'utf8');
  assert.match(gateway, /resolver 127\.0\.0\.11 ipv6=off valid=5s;/);
  assert.match(gateway, /set \$api_upstream api:33080;/);
  assert.match(gateway, /proxy_pass http:\/\/\$api_upstream;/);
  assert.match(gateway, /server_name localhost;[\s\S]*location = \/voice-engine\//);
  assert.match(gateway, /proxy_pass http:\/\/\$api_upstream\/voice-handoff\/voice-engine\/index\.html;/);
  assert.match(gateway, /rewrite \^\/_next\/static\/\(\.\*\)\$ \/voice-handoff\/_next\/static\/\$1 break;/);
  assert.match(gateway, /proxy_hide_header X-Frame-Options;/);
  assert.match(gateway, /add_header Content-Security-Policy .*frame-ancestors http:\/\/127\.0\.0\.1:33090/);
  assert.match(gateway, /add_header Permissions-Policy .*microphone=.*autoplay=.*camera=\(\)/);
  assert.match(gateway, /server_name _;[\s\S]*location \/ \{\s+set \$api_upstream api:33080;/);
  assert.match(gateway, /server_name localhost;[\s\S]*location \/ \{\s+return 404;/);
  assert.doesNotMatch(gateway, /voice-handoff:80/);
  assert.match(gateway, /location \/ \{\s+return 404;/);
  assert.doesNotMatch(gateway, /\b(?:root|alias)\s+[^;]+;/);
  assert.doesNotMatch(text, /vite\s+preview|frontend-dist|leaf-workorder-tasklinks/);
});

test('API waits for both authoritative databases', () => {
  assert.deepEqual(compose.services.api.depends_on, {
    mongodb: { condition: 'service_healthy' },
    'leaf-postgres': { condition: 'service_healthy' },
  });
  assert.equal(compose.services.api.init, true);
});

test('Email API uses the private Roundcube network and requires its credential key', () => {
  assert.deepEqual(compose.services.api.networks, ['default', 'email-roundcube']);
  assert.deepEqual(compose.networks['email-roundcube'], {
    external: true,
    name: 'leaf-roundcube_default',
  });
  assert.equal(compose.services.api.environment.LEAF_EMAIL_ROUNDCUBE_URL, 'http://roundcube');
  assert.deepEqual(compose.services.api.env_file, ['./private/api.env']);
  assert.equal(compose.services.api.environment.LEAF_EMAIL_CREDENTIAL_KEY, undefined);
  assert.equal(
    compose.services.api.environment.LEAF_EMAIL_SIGNIN_BRIDGE_KEY,
    '${LEAF_EMAIL_SIGNIN_BRIDGE_KEY:?Set a separate stable 32-byte base64url Roundcube sign-in bridge key}',
  );
  assert.equal(compose.services.api.ports.includes('127.0.0.1:80:80'), false);
});

test('Roundcube receives the same protected bridge key under its service-specific variable name', () => {
  const roundcube = YAML.parse(
    readFileSync(join(__dirname, '../../integrations/roundcube/compose.email.yaml'), 'utf8'),
  );
  assert.equal(
    roundcube.services.roundcube.environment.ROUNDCUBE_RIVERCHAT_SIGNIN_BRIDGE_KEY,
    '${LEAF_EMAIL_SIGNIN_BRIDGE_KEY:?Set the separate stable 32-byte base64url Roundcube sign-in bridge key}',
  );
});

test('MongoDB uses the canonical single-node rs0 replica set and gates API readiness on PRIMARY', () => {
  assert.equal(
    compose.services.api.environment.MONGO_URI,
    'mongodb://mongodb:27017/${RIVERCHAT_DATABASE:?Preserve the application database name}?replicaSet=rs0',
  );
  assert.deepEqual(compose.services.mongodb.command, [
    'mongod',
    '--replSet',
    'rs0',
    '--bind_ip_all',
  ]);
  assert.deepEqual(compose.services.mongodb.volumes, [
    'mongo-data:/data/db',
    'mongo-config:/data/configdb',
  ]);

  const [kind, executable, quiet, evalFlag, bootstrap] = compose.services.mongodb.healthcheck.test;
  assert.deepEqual([kind, executable, quiet, evalFlag], ['CMD', 'mongosh', '--quiet', '--eval']);
  assert.match(bootstrap, /replSetInitiate:\s*\{\s*_id:\s*"rs0"/);
  assert.match(bootstrap, /host:\s*"mongodb:27017"/);
  assert.match(bootstrap, /hello\.setName !== "rs0"/);
  assert.match(bootstrap, /hello\.me === "mongodb:27017"/);
  assert.match(bootstrap, /hello\.hosts\.length === 1/);
  assert.match(bootstrap, /canonicalMember && hello\.isWritablePrimary === true/);
  assert.deepEqual(compose.services.api.depends_on.mongodb, {
    condition: 'service_healthy',
  });
});

test('native startup requires permanent keys and preserves local images', () => {
  assert.equal(compose.services.api.environment.LIBRECHAT_REQUIRE_CONFIGURED_CREDENTIALS, 'true');
  const images = compose.services.api.volumes.find(
    (mount) => mount.target === '/app/client/public/images',
  );
  assert.ok(images);
  assert.equal(images.bind.create_host_path, false);
  assert.match(compose.services.api.environment.ADMIN_PANEL_URL, /RIVERCHAT_ADMIN_ORIGIN/);
});

test('gateway accepts the native default file size while API validation remains authoritative', () => {
  assert.match(readFileSync(join(__dirname, 'nginx.conf'), 'utf8'), /client_max_body_size 512M;/);
  assert.match(
    readFileSync(join(__dirname, '../../packages/data-provider/src/file-config.ts'), 'utf8'),
    /const defaultSizeLimit = mbToBytes\(512\)/,
  );
});

test('existing database volumes must exist, never silently create empty datasets', () => {
  for (const volume of Object.values(compose.volumes)) {
    assert.equal(volume.external, true);
    assert.match(volume.name, /\$\{[^}]+:\?[^}]+\}/);
  }
});

test('no historical resolver or host bridge in the container contract', () => {
  assert.doesNotMatch(text, /\.codex-temp|host\.docker\.internal|\b(?:3080|3090|55439|55440)\b/);
  assert.equal(compose.services.api.command, undefined);
  assert.match(compose.services.api.environment.LEAF_DATABASE_URL, /:\?/);
  assert.equal(compose.services.api.environment.LEAF_WHATSAPP_EXECUTABLE_PATH, '/opt/wacli/wacli');
});

test('only the three approved local ports are exposed', () => {
  assert.deepEqual(
    Object.values(compose.services).flatMap((service) => service.ports || []),
    ['127.0.0.1:33080:33080', '127.0.0.1:33090:80', '127.0.0.1:3050:3000'],
  );
});

test('all five core services are started only by the guarded sign-in launcher', () => {
  const services = YAML.parse(text).services;
  assert.deepEqual(Object.keys(services).sort(), [
    'admin-panel',
    'api',
    'leaf-postgres',
    'mongodb',
    'web',
  ]);
  for (const [name, service] of Object.entries(services)) {
    assert.equal(service.restart, 'no', `${name} must not bypass the guarded sign-in launcher`);
  }
});

test('runtime and build changes trigger their focused CI gates', () => {
  const root = join(__dirname, '../..');
  const workflow = readFileSync(join(root, '.github/workflows/static-checks.yml'), 'utf8');
  const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const runtimeFilter = workflow.match(/            runtime:\r?\n((?:              .*\r?\n)+)/);
  assert.ok(runtimeFilter, 'runtime path filter is missing');
  for (const pattern of [
    "- 'infrastructure/**'",
    "- 'Dockerfile*'",
    "- 'docker-compose.yml'",
    "- '.env.example'",
    "- '.github/workflows/docker-publish.yml'",
  ]) {
    assert.ok(workflow.includes(pattern), `workflow trigger is missing ${pattern}`);
  }
  assert.match(runtimeFilter[1], /infrastructure\/\*\*/);
  assert.match(runtimeFilter[1], /Dockerfile\*/);
  assert.match(
    packageJson.scripts['test:runtime:contracts'],
    /voice-build-output-vnext\/recipe\.spec\.cjs/,
  );
});

test('native Docker build cannot hide a failed frontend build', () => {
  const dockerfile = readFileSync(join(__dirname, '../../Dockerfile'), 'utf8');
  const multiDockerfile = readFileSync(join(__dirname, '../../Dockerfile.multi'), 'utf8');
  const packageJson = JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8'));
  assert.match(dockerfile, /RUN set -eu; \\\r?\n\s+# React client build/);
  assert.match(dockerfile, /COPY.*packages\/client\/package.json/);
  assert.match(dockerfile, /EXPOSE 33080/);
  assert.match(dockerfile, /CMD \["npm", "run", "backend"\]/);
  assert.match(multiDockerfile, /EXPOSE 33080/);
  assert.match(multiDockerfile, /CMD \["node", "server\/index\.js"\]/);
  assert.doesNotMatch(multiDockerfile, /EXPOSE 3080|server\/experimental\.js/);
  assert.equal(
    packageJson.scripts.backend,
    'cross-env NODE_ENV=production node api/server/index.js',
  );
});

test('WhatsApp musl build uses the fixed official source, CGO and SQLite FTS5', () => {
  const source = readFileSync(join(__dirname, 'wacli.Dockerfile'), 'utf8');
  assert.match(source, /golang:1\.27\.1-alpine@sha256:[a-f0-9]{64}/);
  assert.match(source, /git fetch --depth 1 origin a4f23eef7395473931e3a44c93eacd6ebebdc313/);
  assert.match(source, /CGO_ENABLED=1/);
  assert.match(source, /-tags sqlite_fts5/);
  assert.match(source, /GOMAXPROCS=2/);
});

test('missing preserved directories cannot be silently replaced by empty bind mounts', () => {
  for (const mount of compose.services.api.volumes) {
    assert.equal(mount.type, 'bind');
    assert.equal(mount.bind.create_host_path, false);
  }
  assert.equal(compose.services.api.environment.LEAF_LOGIN_ENABLED, 'true');
  assert.equal(compose.services.api.environment.LEAF_WHATSAPP_CONNECTIONS_ENABLED, 'true');
});

test('missing Nginx configuration cannot be silently created as a directory', () => {
  const mount = compose.services.web.volumes[0];
  assert.equal(mount.type, 'bind');
  assert.equal(mount.source, './nginx.conf');
  assert.equal(mount.target, '/etc/nginx/conf.d/default.conf');
  assert.equal(mount.read_only, true);
  assert.equal(mount.bind.create_host_path, false);
  assert.match(
    readFileSync(join(__dirname, '../../scripts/start-native-runtime.ps1'), 'utf8'),
    /Join-Path \$runtimeRoot 'nginx\.conf'/,
  );
});

test('Social authority uses the existing web service without publishing HTTPS', () => {
  const web = compose.services.web;
  assert.deepEqual(web.ports, ['127.0.0.1:33090:80']);
  assert.deepEqual(
    web.volumes.find((mount) => mount.target === '/etc/nginx/social-authority'),
    {
      type: 'bind',
      source: '${RIVERCHAT_SOCIAL_AUTHORITY_DIR:-./social-authority-disabled}',
      target: '/etc/nginx/social-authority',
      read_only: true,
      bind: { create_host_path: false },
    },
  );
  assert.equal(existsSync(join(__dirname, 'social-authority-disabled')), true);
  assert.match(
    readFileSync(join(__dirname, 'nginx.conf'), 'utf8'),
    /include \/etc\/nginx\/social-authority\/\*\.conf;/,
  );
});

test('runtime data and acceptance artifacts are excluded from the image context', () => {
  const patterns = readFileSync(join(__dirname, '../../.dockerignore'), 'utf8').split(/\r?\n/);
  for (const path of [
    'data',
    'uploads',
    'logs',
    'infrastructure/code-interpreter',
    'infrastructure/runtime/private',
    '**/.codex-temp',
    '**/dist',
  ])
    assert.ok(patterns.includes(path));
});
