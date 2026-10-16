const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');

const commands = new Set([
  'create-user',
  'invite-user',
  'list-users',
  'reset-password',
  'ban-user',
  'delete-user',
  'add-balance',
  'set-balance',
  'list-balances',
  'user-stats',
  'reset-terms',
  'migrate-terms-timestamp',
  'migrate-agent-permissions',
  'migrate-prompt-permissions',
  'migrate-shared-link-permissions',
  'migrate-orphaned-agent-files',
  'migrate-code-file-duplicates',
  'update-banner',
  'delete-banner',
  'reset-meili-sync',
]);
const root = path.resolve(__dirname, '..');
const compose = path.join(root, 'infrastructure/runtime/compose.yaml');
const voiceCompose = path.join(root, 'infrastructure/runtime/voice-compose.yaml');
const mongoUri = 'mongodb://mongodb:27017/leaf_app_g1b2_v2_20260929';
const normalize = (value) => String(value).replaceAll('\\', '/').toLowerCase();
const officialComposeSets = [[compose], [compose, voiceCompose]].map((files) =>
  files.map(normalize),
);
const INSPECTION_OPTIONS = {
  encoding: 'utf8',
  windowsHide: true,
  timeout: 15000,
  maxBuffer: 2 * 1024 * 1024,
};
const INTERACTIVE_OPTIONS = { stdio: 'inherit', windowsHide: true, timeout: 31 * 60 * 1000 };
const MAINTENANCE_RUNNER = `process.argv = [process.execPath, '/app/config/' + process.argv[2] + '.js', ...process.argv.slice(3)];
require('@librechat/data-schemas').runAsSystem(async () => require('node:module').runMain())
.catch(() => { console.error('Maintenance system context failed.'); process.exit(1); });`;

function parseImagePin(release) {
  const lines = release
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => /^RIVERCHAT_IMAGE=/.test(line));
  if (lines.length !== 1)
    throw new Error('Release requires exactly one immutable application image.');
  const literal = lines[0].slice('RIVERCHAT_IMAGE='.length);
  const imageReference = literal.match(/^(?:'([^']+)'|"([^"]+)"|([^'"]+))$/);
  const value = imageReference?.[1] ?? imageReference?.[2] ?? imageReference?.[3];
  if (
    !value ||
    (!/^sha256:[a-f0-9]{64}$/.test(value) && !/^[^\s@]+@sha256:[a-f0-9]{64}$/.test(value))
  ) {
    throw new Error('Release image pin is not an exact immutable literal.');
  }
  return value;
}

function getInspectedImageId(image, reference) {
  if (
    !/^sha256:[a-f0-9]{64}$/.test(image?.Id ?? '') ||
    (reference.startsWith('sha256:') && image.Id !== reference) ||
    (reference.includes('@sha256:') && !image.RepoDigests?.includes(reference))
  ) {
    throw new Error('Immutable release image inspection failed.');
  }
  return image.Id;
}

function getMaintenanceSourceFiles(command) {
  const files = [
    `${command}.js`,
    'connect.js',
    'maintenance-gate.js',
    'user-cache.js',
    'helpers.js',
  ];
  if (command === 'delete-user') files.push('company-line-user-offboarding.js');
  return files;
}

function validateContainer(container, service) {
  const labels = container.Config?.Labels ?? {};
  const configFiles = String(labels['com.docker.compose.project.config_files'] ?? '')
    .split(',')
    .map(normalize);
  const voiceOverlay =
    configFiles.length === 2 &&
    configFiles[0] === normalize(compose) &&
    configFiles[1] === normalize(voiceCompose);
  if (
    !/^[a-f0-9]{64}$/.test(container.Id) ||
    !container.State?.Running ||
    labels['com.docker.compose.project'] !== 'riverchat' ||
    labels['com.docker.compose.service'] !== service ||
    labels['com.docker.compose.oneoff']?.toLowerCase() !== 'false' ||
    normalize(labels['com.docker.compose.project.working_dir']) !==
      normalize(path.dirname(compose)) ||
    !officialComposeSets.some(
      (files) =>
        files.length === configFiles.length &&
        files.every((file, index) => file === configFiles[index]),
    )
  ) {
    throw new Error('Formal runtime container ownership validation failed.');
  }
  return voiceOverlay;
}

function validateRuntime(api, mongo, postgres, pin) {
  const voiceOverlay = validateContainer(api, 'api');
  if (
    validateContainer(mongo, 'mongodb') !== voiceOverlay ||
    validateContainer(postgres, 'leaf-postgres') !== voiceOverlay
  ) {
    throw new Error('Formal runtime Compose overlay validation failed.');
  }
  if (
    mongo.Config?.Image !== 'mongo:8.0.20' ||
    postgres.Config?.Image !== 'postgres:17-alpine' ||
    mongo.State.Health?.Status !== 'healthy' ||
    postgres.State.Health?.Status !== 'healthy'
  ) {
    throw new Error('Formal runtime database image/health validation failed.');
  }
  const env = Object.fromEntries(
    (api.Config.Env ?? []).map((entry) => {
      const index = entry.indexOf('=');
      return [entry.slice(0, index), entry.slice(index + 1)];
    }),
  );
  if (
    !/^sha256:[a-f0-9]{64}$/.test(pin) ||
    api.Image !== pin ||
    env.MONGO_URI !== mongoUri ||
    env.PORT !== '33080' ||
    env.CONFIG_PATH !== '/app/librechat.yaml' ||
    env.DOMAIN_CLIENT !== 'http://127.0.0.1:33090' ||
    api.State.Health?.Status !== 'healthy'
  ) {
    throw new Error('Formal runtime image/environment validation failed.');
  }
  const postgresUrl = new URL(env.LEAF_DATABASE_URL);
  if (
    !['postgres:', 'postgresql:'].includes(postgresUrl.protocol) ||
    postgresUrl.hostname !== 'leaf-postgres' ||
    postgresUrl.port !== '5432' ||
    postgresUrl.pathname !== '/leaf_app_g1b2_v2_20260929' ||
    !postgres.Mounts?.some(
      (mount) =>
        mount.Type === 'volume' &&
        mount.Destination === '/var/lib/postgresql/data' &&
        mount.Name === 'leaf-login-g1a-pgdata-20260929',
    )
  ) {
    throw new Error('Preserved PostgreSQL database validation failed.');
  }
  const volumes = {
    '/data/db': 'leaf-login-g1a-mongodata-20260929',
    '/data/configdb': 'leaf-login-g1a-mongoconfig-20260929',
  };
  for (const [destination, name] of Object.entries(volumes)) {
    if (
      !mongo.Mounts?.some(
        (mount) =>
          mount.Type === 'volume' && mount.Destination === destination && mount.Name === name,
      )
    ) {
      throw new Error('Preserved MongoDB volume validation failed.');
    }
  }
  const networks = Object.keys(api.NetworkSettings?.Networks ?? {}).sort();
  const expectedApiNetworks = voiceOverlay
    ? ['leaf-voice-control', 'riverchat_default']
    : ['riverchat_default'];
  if (
    JSON.stringify(networks) !== JSON.stringify(expectedApiNetworks) ||
    JSON.stringify(Object.keys(mongo.NetworkSettings?.Networks ?? {}).sort()) !==
      JSON.stringify(['riverchat_default']) ||
    JSON.stringify(Object.keys(postgres.NetworkSettings?.Networks ?? {}).sort()) !==
      JSON.stringify(['riverchat_default']) ||
    !mongo.NetworkSettings?.Networks?.riverchat_default?.Aliases?.includes('mongodb')
  ) {
    throw new Error('Formal runtime database network validation failed.');
  }
  if (!postgres.NetworkSettings?.Networks?.riverchat_default?.Aliases?.includes('leaf-postgres')) {
    throw new Error('Formal PostgreSQL network validation failed.');
  }
}

function docker(args, execute = spawnSync) {
  const result = execute('docker', args, INSPECTION_OPTIONS);
  if (result.error || result.status !== 0) {
    throw new Error('Docker maintenance inspection failed; no account command was started.');
  }
  return result.stdout;
}

function main(args) {
  const checkOnly = args[0] === '--check-only';
  if (checkOnly) args = args.slice(1);
  const [command, ...forwarded] = args;
  if (!commands.has(command)) {
    throw new Error('Use npm run maintenance -- [--check-only] <approved config command>.');
  }
  const release = fs.readFileSync(
    path.join(root, 'infrastructure/runtime/private/release.env'),
    'utf8',
  );
  const pin = parseImagePin(release);
  const images = JSON.parse(docker(['image', 'inspect', pin]));
  if (images.length !== 1) throw new Error('Immutable release image inspection failed.');
  const imageId = getInspectedImageId(images[0], pin);
  const containers = ['api', 'mongodb', 'leaf-postgres'].map((service) => {
    const ids = docker([
      'ps',
      '-q',
      '--filter',
      'label=com.docker.compose.project=riverchat',
      '--filter',
      `label=com.docker.compose.service=${service}`,
    ])
      .trim()
      .split(/\s+/);
    if (ids.length !== 1 || !/^[a-f0-9]{12,64}$/.test(ids[0])) {
      throw new Error('Expected exactly one running formal runtime service.');
    }
    const inspected = JSON.parse(docker(['inspect', ids[0]]));
    if (inspected.length !== 1) throw new Error('Ambiguous runtime inspection.');
    return inspected[0];
  });
  validateRuntime(...containers, imageId);
  const files = getMaintenanceSourceFiles(command);
  const probe = `const fs=require('node:fs');const crypto=require('node:crypto');
    setTimeout(()=>process.exit(124),10000).unref();
    const files=${JSON.stringify(files)};
    Promise.all(['mongodb','leaf-postgres'].map(n=>require('node:dns').promises.lookup(n)))
    .then(addresses=>console.log(JSON.stringify({addresses:addresses.map(a=>a.address),
    hashes:files.map(f=>crypto.createHash('sha256').update(fs.readFileSync('/app/config/'+f)).digest('hex'))})))
    .catch(()=>process.exit(1));`;
  let verified;
  try {
    verified = JSON.parse(
      docker(['exec', '--workdir', '/app', containers[0].Id, 'node', '-e', probe]),
    );
  } catch {
    console.error(
      'Maintenance source presence/hash probe failed; required files may not be deployed.',
    );
    throw new Error('Runtime maintenance source probe failed.');
  }
  const expectedAddresses = containers
    .slice(1)
    .map((container) => container.NetworkSettings.Networks.riverchat_default.IPAddress);
  const expectedHashes = files.map((file) =>
    createHash('sha256')
      .update(fs.readFileSync(path.join(__dirname, file)))
      .digest('hex'),
  );
  if (
    JSON.stringify(verified.addresses) !== JSON.stringify(expectedAddresses) ||
    JSON.stringify(verified.hashes) !== JSON.stringify(expectedHashes)
  ) {
    throw new Error('Runtime maintenance source/database DNS differs from verified release.');
  }
  docker([
    'exec',
    '--workdir',
    '/app',
    containers[0].Id,
    'node',
    '-r',
    '/app/config/maintenance-gate.js',
    '-e',
    'process.exit(0)',
    '--',
    containers[0].Id,
  ]);
  if (checkOnly) {
    console.log('Formal maintenance ownership/image/database gates passed; no CLI executed.');
    return 0;
  }
  const result = spawnSync(
    'docker',
    [
      'exec',
      '-i',
      ...(process.stdin.isTTY ? ['-t'] : []),
      '--workdir',
      '/app',
      containers[0].Id,
      'node',
      '-r',
      '/app/config/maintenance-gate.js',
      '-e',
      MAINTENANCE_RUNNER,
      '--',
      containers[0].Id,
      command,
      ...forwarded,
    ],
    INTERACTIVE_OPTIONS,
  );
  if (result.error || result.status === null) {
    console.error(
      'Maintenance interrupted or timed out. Changes may already be committed; inspect before retrying.',
    );
    throw new Error('Maintenance command failed or was interrupted.');
  }
  return result.status;
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch {
    console.error(
      'Maintenance refused or failed. Check formal runtime ownership, image and configuration; private values are not printed.',
    );
    process.exitCode = 1;
  }
}
module.exports = {
  commands,
  validateRuntime,
  parseImagePin,
  getInspectedImageId,
  getMaintenanceSourceFiles,
  docker,
  INSPECTION_OPTIONS,
  INTERACTIVE_OPTIONS,
  MAINTENANCE_RUNNER,
  main,
};
