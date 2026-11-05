const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');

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
  'migrate-search-tokens',
  'migrate-tenant-indexes',
  'migrate-email-mailbox-claims',
  'migrate-company-mailboxes-roundcube',
]);
const root = path.resolve(__dirname, '..');
const compose = path.join(root, 'infrastructure/runtime/compose.yaml');
const voiceCompose = path.join(root, 'infrastructure/runtime/voice-compose.yaml');
const releaseEnv = path.join(root, 'infrastructure/runtime/private/release.env');
const apiEnv = path.join(root, 'infrastructure/runtime/private/api.env');
const mongoUri = 'mongodb://mongodb:27017/leaf_app_g1b2_v2_20260929?replicaSet=rs0';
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
const COMPOSE_RUN_OPTIONS = {
  encoding: 'utf8',
  windowsHide: true,
  timeout: 120000,
  maxBuffer: 2 * 1024 * 1024,
};
const TENANT_MIGRATION_IDLE =
  "process.on('SIGTERM',()=>process.exit(0));setInterval(()=>{},2147483647)";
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
    'maintenance-dispatch.js',
    'user-cache.js',
    'helpers.js',
  ];
  if (command === 'delete-user') files.push('company-line-user-offboarding.js');
  if (command === 'migrate-tenant-indexes') files.push('../packages/data-schemas/dist/index.cjs');
  if (command === 'migrate-email-mailbox-claims')
    files.push('../packages/data-schemas/dist/index.cjs');
  if (command === 'migrate-company-mailboxes-roundcube')
    files.push('../packages/data-schemas/dist/index.cjs');
  return files;
}

function validateContainer(
  container,
  service,
  { running = true, oneoff = false, allowCreated = false } = {},
) {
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
    container.State?.Running !== running ||
    (!running &&
      container.State?.Status !== 'exited' &&
      !(allowCreated && container.State?.Status === 'created')) ||
    labels['com.docker.compose.project'] !== 'riverchat' ||
    labels['com.docker.compose.service'] !== service ||
    labels['com.docker.compose.oneoff']?.toLowerCase() !== String(oneoff) ||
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

function readContainerEnvironment(container) {
  const env = Object.create(null);
  for (const entry of container.Config?.Env ?? []) {
    const index = entry.indexOf('=');
    const name = entry.slice(0, index);
    if (index < 1 || Object.hasOwn(env, name)) {
      throw new Error('Formal runtime API environment validation failed.');
    }
    env[name] = entry.slice(index + 1);
  }
  return env;
}

function validateApiEnvironment(api, imageReference, imageId = imageReference) {
  const env = readContainerEnvironment(api);
  if (
    !/^sha256:[a-f0-9]{64}$/.test(imageId) ||
    (!/^sha256:[a-f0-9]{64}$/.test(imageReference) &&
      !/^[^\s@]+@sha256:[a-f0-9]{64}$/.test(imageReference)) ||
    api.Image !== imageId ||
    api.Config?.Image !== imageReference ||
    env.MONGO_URI !== mongoUri ||
    env.PORT !== '33080' ||
    env.NODE_ENV !== 'production' ||
    env.CONFIG_PATH !== '/app/librechat.yaml' ||
    env.DOMAIN_CLIENT !== 'http://127.0.0.1:33090'
  ) {
    throw new Error('Formal runtime image/environment validation failed.');
  }
  const postgresUrl = new URL(env.LEAF_DATABASE_URL);
  if (
    !['postgres:', 'postgresql:'].includes(postgresUrl.protocol) ||
    postgresUrl.hostname !== 'leaf-postgres' ||
    postgresUrl.port !== '5432' ||
    postgresUrl.pathname !== '/leaf_app_g1b2_v2_20260929'
  ) {
    throw new Error('Preserved PostgreSQL database validation failed.');
  }
  return env;
}

function validateDatabaseRuntime(mongo, postgres, voiceOverlay) {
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
    postgres.State.Health?.Status !== 'healthy' ||
    Object.values(mongo.HostConfig?.PortBindings ?? {}).some((bindings) => bindings?.length > 0) ||
    Object.values(postgres.HostConfig?.PortBindings ?? {}).some((bindings) => bindings?.length > 0)
  ) {
    throw new Error('Formal runtime database image/health/port validation failed.');
  }
  if (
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
  if (
    JSON.stringify(Object.keys(mongo.NetworkSettings?.Networks ?? {}).sort()) !==
      JSON.stringify(['riverchat_default']) ||
    JSON.stringify(Object.keys(postgres.NetworkSettings?.Networks ?? {}).sort()) !==
      JSON.stringify(['riverchat_default']) ||
    !/^[a-f0-9]{64}$/.test(mongo.NetworkSettings?.Networks?.riverchat_default?.NetworkID ?? '') ||
    mongo.NetworkSettings.Networks.riverchat_default.NetworkID !==
      postgres.NetworkSettings?.Networks?.riverchat_default?.NetworkID ||
    !mongo.NetworkSettings?.Networks?.riverchat_default?.Aliases?.includes('mongodb')
  ) {
    throw new Error('Formal runtime database network validation failed.');
  }
  if (!postgres.NetworkSettings?.Networks?.riverchat_default?.Aliases?.includes('leaf-postgres')) {
    throw new Error('Formal PostgreSQL network validation failed.');
  }
}

function validateApiNetworks(api, voiceOverlay) {
  const networks = Object.keys(api.NetworkSettings?.Networks ?? {}).sort();
  const expected = voiceOverlay
    ? ['leaf-voice-control', 'riverchat_default']
    : ['riverchat_default'];
  if (JSON.stringify(networks) !== JSON.stringify(expected)) {
    throw new Error('Formal runtime API network validation failed.');
  }
}

function validateRuntime(api, mongo, postgres, imageReference, imageId = imageReference) {
  const voiceOverlay = validateContainer(api, 'api');
  if (api.State.Health?.Status !== 'healthy') {
    throw new Error('Formal runtime API health validation failed.');
  }
  validateApiEnvironment(api, imageReference, imageId);
  validateDatabaseRuntime(mongo, postgres, voiceOverlay);
  validateApiNetworks(api, voiceOverlay);
}

function validateStoppedRuntime(api, mongo, postgres, imageReference, imageId = imageReference) {
  const voiceOverlay = validateContainer(api, 'api', { running: false });
  validateApiEnvironment(api, imageReference, imageId);
  validateDatabaseRuntime(mongo, postgres, voiceOverlay);
  return voiceOverlay;
}

function docker(args, execute = spawnSync) {
  const result = execute('docker', args, INSPECTION_OPTIONS);
  if (result.error || result.status !== 0) {
    throw new Error('Docker maintenance inspection failed; no account command was started.');
  }
  return result.stdout;
}

function parseContainerIds(output) {
  const value = String(output ?? '').trim();
  return value ? value.split(/\s+/) : [];
}

function inspectOne(id, output) {
  const result = JSON.parse(output(['inspect', id]));
  if (result.length !== 1 || result[0].Id !== id) {
    throw new Error('Formal runtime container identity inspection failed.');
  }
  return result[0];
}

function getContainer(service, all, output) {
  const ids = parseContainerIds(
    output([
      'ps',
      ...(all ? ['-a'] : []),
      '-q',
      '--no-trunc',
      '--filter',
      'label=com.docker.compose.project=riverchat',
      '--filter',
      `label=com.docker.compose.service=${service}`,
    ]),
  );
  if (ids.length !== 1 || !/^[a-f0-9]{64}$/.test(ids[0])) {
    throw new Error(
      `Expected exactly one ${all ? 'formal' : 'running formal'} ${service} container.`,
    );
  }
  return inspectOne(ids[0], output);
}

function getComposeFiles(container) {
  const values = String(container.Config?.Labels?.['com.docker.compose.project.config_files'] ?? '')
    .split(',')
    .map(normalize);
  const match = officialComposeSets.find(
    (files) =>
      files.length === values.length && files.every((file, index) => file === values[index]),
  );
  if (!match) throw new Error('Formal runtime Compose file validation failed.');
  return match.map((file) => (file === normalize(compose) ? compose : voiceCompose));
}

function composePrefix(composeFiles) {
  return [
    'compose',
    '--project-name',
    'riverchat',
    '--project-directory',
    path.dirname(compose),
    '--env-file',
    releaseEnv,
    ...composeFiles.flatMap((file) => ['-f', file]),
  ];
}

function snapshotFiles(files, readFileSync) {
  return new Map(
    files.map((file) => [file, createHash('sha256').update(readFileSync(file)).digest('hex')]),
  );
}

function assertFileSnapshot(snapshot, readFileSync) {
  for (const [file, expected] of snapshot) {
    const actual = createHash('sha256').update(readFileSync(file)).digest('hex');
    if (actual !== expected) {
      throw new Error('Formal Compose or environment files changed during migration.');
    }
  }
}

function mountFingerprint(mount) {
  return [
    mount.Type,
    mount.Name ?? '',
    mount.Source ?? '',
    mount.Destination,
    mount.RW,
    mount.Propagation ?? '',
  ].join('\0');
}

function validateOneOffApi(
  oneOff,
  persistent,
  imageReference,
  voiceOverlay,
  containerName,
  { imageId = imageReference, allowStopped = false } = {},
) {
  if (allowStopped) {
    if (oneOff.State?.Running !== true && !['created', 'exited'].includes(oneOff.State?.Status)) {
      throw new Error('One-off migration cleanup state validation failed.');
    }
    validateContainer(oneOff, 'api', {
      oneoff: true,
      running: oneOff.State.Running,
      allowCreated: true,
    });
  } else {
    validateContainer(oneOff, 'api', { oneoff: true });
  }
  validateApiEnvironment(oneOff, imageReference, imageId);
  const expectedNetworks = voiceOverlay
    ? ['leaf-voice-control', 'riverchat_default']
    : ['riverchat_default'];
  const portBindings = oneOff.HostConfig?.PortBindings ?? {};
  if (
    oneOff.Config?.WorkingDir !== '/app' ||
    oneOff.Name !== `/${containerName}` ||
    oneOff.Config?.User !== persistent.Config?.User ||
    JSON.stringify([...oneOff.Config.Env].sort()) !==
      JSON.stringify([...persistent.Config.Env].sort()) ||
    JSON.stringify(oneOff.Mounts?.map(mountFingerprint).sort()) !==
      JSON.stringify(persistent.Mounts?.map(mountFingerprint).sort()) ||
    JSON.stringify(Object.keys(oneOff.NetworkSettings?.Networks ?? {}).sort()) !==
      JSON.stringify(expectedNetworks) ||
    oneOff.Config?.Entrypoint?.join('\0') !== 'node' ||
    JSON.stringify(oneOff.Config?.Cmd) !== JSON.stringify(['-e', TENANT_MIGRATION_IDLE]) ||
    oneOff.Config?.Tty !== false ||
    oneOff.Config?.OpenStdin !== false ||
    oneOff.HostConfig?.AutoRemove !== true ||
    !['', 'no'].includes(oneOff.HostConfig?.RestartPolicy?.Name ?? '') ||
    Object.values(portBindings).some((bindings) => bindings?.length > 0)
  ) {
    throw new Error('One-off migration container side-effect validation failed.');
  }
}

function inspectMany(ids, output, errorMessage) {
  if (ids.length === 0) return [];
  if (new Set(ids).size !== ids.length || ids.some((id) => !/^[a-f0-9]{64}$/.test(id))) {
    throw new Error(errorMessage);
  }
  const containers = JSON.parse(output(['inspect', ...ids]));
  if (
    !Array.isArray(containers) ||
    containers.length !== ids.length ||
    new Set(containers.map((container) => container.Id)).size !== ids.length ||
    ids.some((id) => !containers.some((container) => container.Id === id))
  ) {
    throw new Error(errorMessage);
  }
  return containers;
}

function assertNoUnverifiedDatabaseNetworkPeers(output, mongo, postgres, oneOffId) {
  const mongoNetwork = mongo.NetworkSettings?.Networks?.riverchat_default;
  const postgresNetwork = postgres.NetworkSettings?.Networks?.riverchat_default;
  const networkId = mongoNetwork?.NetworkID;
  if (
    !/^[a-f0-9]{64}$/.test(networkId ?? '') ||
    postgresNetwork?.NetworkID !== networkId ||
    !mongoNetwork.Aliases?.includes('mongodb') ||
    !postgresNetwork.Aliases?.includes('leaf-postgres')
  ) {
    throw new Error('Database writer network identity is incomplete or inconsistent.');
  }

  const runningIds = parseContainerIds(output(['ps', '-q', '--no-trunc']));
  const containers = inspectMany(
    runningIds,
    output,
    'Running container inventory is incomplete; database migration was not started.',
  );
  const expectedIds = new Set([mongo.Id, postgres.Id, ...(oneOffId ? [oneOffId] : [])]);
  if (
    [mongo.Id, postgres.Id, ...(oneOffId ? [oneOffId] : [])].some((id) => !runningIds.includes(id))
  ) {
    throw new Error('Expected database or one-off container is absent from the live inventory.');
  }

  for (const container of containers) {
    if (container.State?.Running !== true) {
      throw new Error('Running container inventory changed during database writer inspection.');
    }
    const mode = container.HostConfig?.NetworkMode;
    if (mode === 'host' || mode?.startsWith('container:')) {
      throw new Error('A shared or host-network container prevents database writer isolation.');
    }
    const networks = container.NetworkSettings?.Networks;
    if (
      typeof mode !== 'string' ||
      (mode !== 'none' &&
        mode !== 'bridge' &&
        mode !== 'default' &&
        !Object.hasOwn(networks ?? {}, mode))
    ) {
      throw new Error('A running container has an unknown network mode.');
    }
    if (mode !== 'none' && (!networks || typeof networks !== 'object')) {
      throw new Error('A running container has no inspectable network membership.');
    }
    if (mode === 'none' && Object.keys(networks ?? {}).length > 0) {
      throw new Error('A container reports conflicting isolated network configuration.');
    }
    for (const network of Object.values(networks ?? {})) {
      if (!/^[a-f0-9]{64}$/.test(network?.NetworkID ?? '')) {
        throw new Error('A running container has incomplete network identity evidence.');
      }
      if (network.NetworkID === networkId && !expectedIds.has(container.Id)) {
        throw new Error(
          'An unverified running container can reach the target database network; migration is blocked.',
        );
      }
    }
  }
}

function getOneOffByName(name, output, persistent, imageReference, imageId, voiceOverlay) {
  const ids = parseContainerIds(
    output(['ps', '-a', '-q', '--no-trunc', '--filter', `name=^/${name}$`]),
  );
  if (ids.length > 1) throw new Error('One-off migration cleanup found an ambiguous container.');
  if (ids.length === 0) return undefined;
  if (!/^[a-f0-9]{64}$/.test(ids[0])) {
    throw new Error('One-off migration cleanup identity is invalid.');
  }
  const container = inspectMany(
    ids,
    output,
    'One-off migration cleanup could not verify the discovered container.',
  )[0];
  validateOneOffApi(container, persistent, imageReference, voiceOverlay, name, {
    imageId,
    allowStopped: true,
  });
  return container;
}

function getExistingContainer(id, output) {
  const matches = parseContainerIds(
    output(['ps', '-a', '-q', '--no-trunc', '--filter', `id=${id}`]),
  );
  if (matches.length === 0) return undefined;
  if (matches.length !== 1 || matches[0] !== id) {
    throw new Error('One-off migration cleanup found an ambiguous container identity.');
  }
  return inspectMany(matches, output, 'One-off migration cleanup inspection failed.')[0];
}

function tenantProbe(files) {
  return `const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');
    setTimeout(()=>process.exit(124),10000).unref();
    const files=${JSON.stringify(files)};
    Promise.all(['mongodb','leaf-postgres'].map(n=>require('node:dns').promises.lookup(n,{family:4})))
    .then(addresses=>console.log(JSON.stringify({addresses:addresses.map(a=>a.address),
    hashes:files.map(f=>crypto.createHash('sha256').update(fs.readFileSync(path.resolve('/app/config',f))).digest('hex'))})))
    .catch(()=>process.exit(1));`;
}

function runStoppedApiMigration(
  command,
  forwarded,
  {
    checkOnly = false,
    execute = spawnSync,
    readFileSync = fs.readFileSync,
    log = console.log,
    makeId = randomUUID,
  } = {},
) {
  if (command === 'migrate-tenant-indexes') {
    if (forwarded.length > 1 || forwarded.some((argument) => argument !== '--dry-run')) {
      throw new Error('Tenant-index maintenance accepts only the optional --dry-run argument.');
    }
  } else if (
    command === 'migrate-email-mailbox-claims' &&
    (forwarded.length !== 3 ||
      (forwarded[0] !== '--dry-run' && forwarded[0] !== '--execute') ||
      forwarded[1] !== '--tenant-id' ||
      !forwarded[2] ||
      forwarded[2].trim() !== forwarded[2] ||
      forwarded[2].length > 128 ||
      forwarded[2] === '__SYSTEM__')
  ) {
    throw new Error(
      'Email mailbox claim maintenance requires --dry-run or --execute and a tenant ID.',
    );
  } else if (command !== 'migrate-email-mailbox-claims') {
    throw new Error('Stopped API migration command is not supported.');
  }
  const migrationLabel =
    command === 'migrate-tenant-indexes' ? 'Tenant-index' : 'Email mailbox claim';
  const migrationSlug =
    command === 'migrate-tenant-indexes' ? 'tenant-index' : 'email-mailbox-claims';
  const runDocker = (args, options = INSPECTION_OPTIONS) => execute('docker', args, options);
  const output = (args, options = INSPECTION_OPTIONS) => {
    const result = runDocker(args, options);
    if (result.error || result.status !== 0) {
      throw new Error(`Guarded ${migrationLabel.toLowerCase()} migration preflight failed.`);
    }
    return String(result.stdout ?? '');
  };

  const release = readFileSync(releaseEnv, 'utf8');
  const pin = parseImagePin(release);
  const image = JSON.parse(output(['image', 'inspect', pin]));
  if (image.length !== 1) throw new Error('Immutable release image inspection failed.');
  const imageId = getInspectedImageId(image[0], pin);
  const persistentApi = getContainer('api', true, output);
  const persistentApiId = persistentApi.Id;
  const composeFiles = getComposeFiles(persistentApi);
  const voiceOverlay = composeFiles.length === 2;
  const runtimeSnapshot = snapshotFiles([releaseEnv, apiEnv, ...composeFiles], readFileSync);
  if (parseImagePin(readFileSync(releaseEnv, 'utf8')) !== pin) {
    throw new Error('Formal release environment changed during migration preflight.');
  }
  const sourceFiles = getMaintenanceSourceFiles(command);
  const sourceHashes = sourceFiles.map((file) =>
    createHash('sha256')
      .update(readFileSync(path.resolve(__dirname, file)))
      .digest('hex'),
  );
  const mongo = getContainer('mongodb', false, output);
  const postgres = getContainer('leaf-postgres', false, output);
  if (persistentApi.State?.Running) {
    throw new Error('Stop every persistent API writer with the guarded launcher before migration.');
  }
  const verifiedOverlay = validateStoppedRuntime(persistentApi, mongo, postgres, pin, imageId);
  if (verifiedOverlay !== voiceOverlay) throw new Error('Formal runtime Compose overlay mismatch.');
  if (
    parseContainerIds(
      output([
        'ps',
        '-q',
        '--no-trunc',
        '--filter',
        'label=com.docker.compose.project=riverchat',
        '--filter',
        'label=com.docker.compose.service=api',
      ]),
    ).length !== 0
  ) {
    throw new Error('A persistent API writer is still running; migration was not started.');
  }
  assertNoUnverifiedDatabaseNetworkPeers(output, mongo, postgres);

  assertFileSnapshot(runtimeSnapshot, readFileSync);
  const containerName = `riverchat-${migrationSlug}-${makeId()}`;
  let creationAttempted = false;
  let oneOffId;
  let operationError;
  let exitCode;
  let checkOnlyPassed = false;
  try {
    creationAttempted = true;
    const created = runDocker(
      [
        ...composePrefix(composeFiles),
        'run',
        '--rm',
        '--detach',
        '--no-deps',
        '--no-TTY',
        '--name',
        containerName,
        '--entrypoint',
        'node',
        'api',
        '-e',
        TENANT_MIGRATION_IDLE,
      ],
      COMPOSE_RUN_OPTIONS,
    );
    if (created.error || created.status !== 0) {
      throw new Error('Guarded Compose one-off API container could not be started.');
    }
    const createdIds = parseContainerIds(created.stdout);
    const returnedId = createdIds.at(-1);
    oneOffId = returnedId && /^[a-f0-9]{64}$/.test(returnedId) ? returnedId : undefined;
    if (!oneOffId) {
      throw new Error('Guarded Compose did not return an exact one-off container identity.');
    }

    const oneOff = inspectOne(oneOffId, output);
    validateOneOffApi(oneOff, persistentApi, pin, voiceOverlay, containerName, { imageId });
    const persistentNow = inspectOne(persistentApiId, output);
    const mongoNow = inspectOne(mongo.Id, output);
    const postgresNow = inspectOne(postgres.Id, output);
    if (
      persistentNow.State?.Running ||
      mongoNow.State?.Health?.Status !== 'healthy' ||
      postgresNow.State?.Health?.Status !== 'healthy'
    ) {
      throw new Error(
        'Persistent API or healthy database identity changed during migration preflight.',
      );
    }
    validateStoppedRuntime(persistentNow, mongoNow, postgresNow, pin, imageId);
    const runningApiIds = parseContainerIds(
      output([
        'ps',
        '-q',
        '--no-trunc',
        '--filter',
        'label=com.docker.compose.project=riverchat',
        '--filter',
        'label=com.docker.compose.service=api',
      ]),
    );
    if (runningApiIds.length !== 1 || runningApiIds[0] !== oneOffId) {
      throw new Error('Unexpected API container is running; migration was not executed.');
    }
    assertNoUnverifiedDatabaseNetworkPeers(output, mongoNow, postgresNow, oneOffId);
    const imageNow = JSON.parse(output(['image', 'inspect', pin]));
    if (imageNow.length !== 1 || getInspectedImageId(imageNow[0], pin) !== imageId) {
      throw new Error('Immutable release image changed during migration preflight.');
    }
    assertFileSnapshot(runtimeSnapshot, readFileSync);

    const expectedAddresses = [mongoNow, postgresNow].map(
      (container) => container.NetworkSettings?.Networks?.riverchat_default?.IPAddress,
    );
    if (expectedAddresses.some((address) => typeof address !== 'string' || !address)) {
      throw new Error('Healthy database network identity is unavailable.');
    }
    const verified = JSON.parse(
      output(['exec', '--workdir', '/app', oneOffId, 'node', '-e', tenantProbe(sourceFiles)]),
    );
    if (
      JSON.stringify(verified.addresses) !== JSON.stringify(expectedAddresses) ||
      JSON.stringify(verified.hashes) !== JSON.stringify(sourceHashes)
    ) {
      throw new Error('One-off migration source/database identity verification failed.');
    }
    output([
      'exec',
      '--workdir',
      '/app',
      oneOffId,
      'node',
      '-r',
      '/app/config/maintenance-gate.js',
      '-e',
      'process.exit(0)',
      '--',
      oneOffId,
    ]);
    assertFileSnapshot(runtimeSnapshot, readFileSync);

    if (checkOnly) {
      checkOnlyPassed = true;
      exitCode = 0;
    } else {
      const persistentFinal = inspectOne(persistentApiId, output);
      const mongoFinal = inspectOne(mongo.Id, output);
      const postgresFinal = inspectOne(postgres.Id, output);
      if (
        persistentFinal.State?.Running ||
        mongoFinal.State?.Health?.Status !== 'healthy' ||
        postgresFinal.State?.Health?.Status !== 'healthy'
      ) {
        throw new Error('Persistent API or healthy database changed immediately before migration.');
      }
      validateStoppedRuntime(persistentFinal, mongoFinal, postgresFinal, pin, imageId);
      const runningApiFinal = parseContainerIds(
        output([
          'ps',
          '-q',
          '--no-trunc',
          '--filter',
          'label=com.docker.compose.project=riverchat',
          '--filter',
          'label=com.docker.compose.service=api',
        ]),
      );
      if (runningApiFinal.length !== 1 || runningApiFinal[0] !== oneOffId) {
        throw new Error('Unexpected API container is running immediately before migration.');
      }
      const oneOffFinal = inspectOne(oneOffId, output);
      validateOneOffApi(oneOffFinal, persistentFinal, pin, voiceOverlay, containerName, {
        imageId,
      });
      assertNoUnverifiedDatabaseNetworkPeers(output, mongoFinal, postgresFinal, oneOffId);
      const finalAddresses = [mongoFinal, postgresFinal].map(
        (container) => container.NetworkSettings?.Networks?.riverchat_default?.IPAddress,
      );
      const finalProbe = JSON.parse(
        output(['exec', '--workdir', '/app', oneOffId, 'node', '-e', tenantProbe(sourceFiles)]),
      );
      if (
        JSON.stringify(finalProbe.addresses) !== JSON.stringify(finalAddresses) ||
        JSON.stringify(finalProbe.hashes) !== JSON.stringify(sourceHashes)
      ) {
        throw new Error(
          'One-off source or database identity changed immediately before migration.',
        );
      }
      const finalImage = JSON.parse(output(['image', 'inspect', pin]));
      if (finalImage.length !== 1 || getInspectedImageId(finalImage[0], pin) !== imageId) {
        throw new Error('Immutable release image changed immediately before migration.');
      }
      output([
        'exec',
        '--workdir',
        '/app',
        oneOffId,
        'node',
        '-r',
        '/app/config/maintenance-gate.js',
        '-e',
        'process.exit(0)',
        '--',
        oneOffId,
      ]);
      assertFileSnapshot(runtimeSnapshot, readFileSync);
      const migration = runDocker(
        [
          'exec',
          '--workdir',
          '/app',
          oneOffId,
          'node',
          '-r',
          '/app/config/maintenance-gate.js',
          '-e',
          MAINTENANCE_RUNNER,
          '--',
          oneOffId,
          command,
          ...forwarded,
        ],
        INTERACTIVE_OPTIONS,
      );
      if (migration.error || migration.status === null) {
        throw new Error(
          `${migrationLabel} migration was interrupted; inspect the database before retrying.`,
        );
      }
      exitCode = migration.status;
    }
  } catch (error) {
    operationError = error;
  }

  let cleanupError;
  if (creationAttempted) {
    try {
      if (!oneOffId) {
        oneOffId = getOneOffByName(
          containerName,
          output,
          persistentApi,
          pin,
          imageId,
          voiceOverlay,
        )?.Id;
      }
      if (oneOffId) {
        let owned = getExistingContainer(oneOffId, output);
        if (owned) {
          validateOneOffApi(owned, persistentApi, pin, voiceOverlay, containerName, {
            imageId,
            allowStopped: true,
          });
          if (owned.State.Running) {
            const stopped = runDocker(['stop', '--time', '15', oneOffId], COMPOSE_RUN_OPTIONS);
            owned = getExistingContainer(oneOffId, output);
            if (owned) {
              validateOneOffApi(owned, persistentApi, pin, voiceOverlay, containerName, {
                imageId,
                allowStopped: true,
              });
              if (owned.State.Running || stopped.error || stopped.status !== 0) {
                throw new Error('One-off migration cleanup did not stop its container.');
              }
            }
          }
          owned ??= getExistingContainer(oneOffId, output);
          if (owned) {
            validateOneOffApi(owned, persistentApi, pin, voiceOverlay, containerName, {
              imageId,
              allowStopped: true,
            });
            if (owned.State.Running) {
              throw new Error('One-off migration cleanup refused to remove a running container.');
            }
            runDocker(['rm', oneOffId], COMPOSE_RUN_OPTIONS);
            const remaining = getExistingContainer(oneOffId, output);
            if (remaining) {
              throw new Error('One-off migration container remains after cleanup.');
            }
          }
        }
      }
    } catch (error) {
      cleanupError = error;
    }
  }
  if (operationError && cleanupError) {
    throw new AggregateError(
      [operationError, cleanupError],
      `${migrationLabel} migration failed and one-off cleanup is incomplete.`,
    );
  }
  if (cleanupError) throw cleanupError;
  if (operationError) throw operationError;
  if (checkOnlyPassed) {
    log(
      `Formal ${migrationLabel.toLowerCase()} preflight passed; the isolated one-off API container was removed; no database migration was executed.`,
    );
  }
  return exitCode;
}

function runTenantIndexMigration(forwarded, dependencies = {}) {
  return runStoppedApiMigration('migrate-tenant-indexes', forwarded, dependencies);
}

function main(args, dependencies = {}) {
  const checkOnly = args[0] === '--check-only';
  if (checkOnly) args = args.slice(1);
  const [command, ...forwarded] = args;
  if (!commands.has(command)) {
    throw new Error('Use npm run maintenance -- [--check-only] <approved config command>.');
  }
  if (command === 'migrate-tenant-indexes') {
    return runTenantIndexMigration(forwarded, { ...dependencies, checkOnly });
  }
  if (command === 'migrate-email-mailbox-claims') {
    return runStoppedApiMigration(command, forwarded, { ...dependencies, checkOnly });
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
  validateRuntime(...containers, pin, imageId);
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
  validateStoppedRuntime,
  validateOneOffApi,
  parseImagePin,
  getInspectedImageId,
  getMaintenanceSourceFiles,
  docker,
  INSPECTION_OPTIONS,
  INTERACTIVE_OPTIONS,
  COMPOSE_RUN_OPTIONS,
  TENANT_MIGRATION_IDLE,
  MAINTENANCE_RUNNER,
  runTenantIndexMigration,
  runStoppedApiMigration,
  main,
};
