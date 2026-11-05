const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Keyv } = require('keyv');
const vm = require('node:vm');
const {
  commands,
  main,
  validateRuntime,
  parseImagePin,
  getInspectedImageId,
  getMaintenanceSourceFiles,
  docker,
  INSPECTION_OPTIONS,
  INTERACTIVE_OPTIONS,
  MAINTENANCE_RUNNER,
  runTenantIndexMigration,
  runStoppedApiMigration,
  TENANT_MIGRATION_IDLE,
} = require('./maintenance');
const { validateEnvironment, validateContainerIdentity } = require('./maintenance-gate');
const dispatchMaintenance = require('./maintenance-dispatch');
const {
  getSafeErrorCode: getSafeMailboxMigrationErrorCode,
  parseOptions: parseMailboxMigrationOptions,
  run: runMailboxMigrationCli,
} = require('./migrate-email-mailbox-claims');
const { invalidateUsers, updateUserDocuments } = require('./user-cache');
const { AUTH_USER_DOC_BY_ID_PREFIX } = require('librechat-data-provider');

const pin = `sha256:${'a'.repeat(64)}`;
function fixtures({ voiceOverlay = false, imageReference = pin, imageId = pin } = {}) {
  const compose = path.resolve(__dirname, '../infrastructure/runtime/compose.yaml');
  const voiceCompose = path.resolve(__dirname, '../infrastructure/runtime/voice-compose.yaml');
  const container = (service) => ({
    Id: 'b'.repeat(64),
    Image: imageId,
    State: { Running: true, Health: { Status: 'healthy' } },
    Config: {
      Image: {
        api: imageReference,
        mongodb: 'mongo:8.0.20',
        'leaf-postgres': 'postgres:17-alpine',
      }[service],
      Labels: {
        'com.docker.compose.project': 'riverchat',
        'com.docker.compose.service': service,
        'com.docker.compose.oneoff': 'False',
        'com.docker.compose.project.config_files': voiceOverlay
          ? `${compose},${voiceCompose}`
          : compose,
        'com.docker.compose.project.working_dir': path.dirname(compose),
      },
      Env: [],
    },
    Mounts: [],
    HostConfig: { NetworkMode: 'riverchat_default', PortBindings: {} },
    NetworkSettings: {
      Networks: {
        riverchat_default: { NetworkID: 'e'.repeat(64), Aliases: [service] },
        ...(voiceOverlay && service === 'api'
          ? { 'leaf-voice-control': { Aliases: ['api'] } }
          : {}),
      },
    },
  });
  const api = container('api'),
    mongo = container('mongodb'),
    pg = container('leaf-postgres');
  api.Config.Env = [
    'MONGO_URI=mongodb://mongodb:27017/leaf_app_g1b2_v2_20260929?replicaSet=rs0',
    'PORT=33080',
    'NODE_ENV=production',
    'CONFIG_PATH=/app/librechat.yaml',
    'DOMAIN_CLIENT=http://127.0.0.1:33090',
    'LEAF_DATABASE_URL=postgresql://fixture:fixture@leaf-postgres:5432/leaf_app_g1b2_v2_20260929',
  ];
  mongo.Mounts = [
    { Type: 'volume', Destination: '/data/db', Name: 'leaf-login-g1a-mongodata-20260929' },
    { Type: 'volume', Destination: '/data/configdb', Name: 'leaf-login-g1a-mongoconfig-20260929' },
  ];
  pg.Mounts = [
    {
      Type: 'volume',
      Destination: '/var/lib/postgresql/data',
      Name: 'leaf-login-g1a-pgdata-20260929',
    },
  ];
  return [api, mongo, pg];
}

function tenantMigrationHarness({
  command = 'migrate-tenant-indexes',
  apiRunning = false,
  wrongSource = false,
  cleanupFails = false,
  unhealthyMongo = false,
  mismatchedOneOffEnv = false,
  changedCompose = false,
  migrationStatus = 0,
  unlabelledWriter = false,
  unlabelledWriterMode = 'riverchat_default',
  nameCollision = false,
  digestPin = false,
} = {}) {
  const migrationSlug =
    command === 'migrate-tenant-indexes' ? 'tenant-index' : 'email-mailbox-claims';
  const fixtureName = `/riverchat-${migrationSlug}-fixture`;
  const imageReference = digestPin ? `registry.example.com/leaf/api@sha256:${'c'.repeat(64)}` : pin;
  const imageId = digestPin ? `sha256:${'f'.repeat(64)}` : pin;
  const [api, mongo, postgres] = fixtures({ imageReference, imageId });
  const apiId = 'a'.repeat(64);
  const mongoId = 'b'.repeat(64);
  const postgresId = 'c'.repeat(64);
  const oneOffId = 'd'.repeat(64);
  api.Id = apiId;
  api.State = { Running: apiRunning, Status: apiRunning ? 'running' : 'exited' };
  api.Config.WorkingDir = '/app';
  api.Config.User = 'node';
  api.Mounts = [
    {
      Type: 'bind',
      Source: '/runtime/private/librechat.yaml',
      Destination: '/app/librechat.yaml',
      RW: false,
      Propagation: 'rprivate',
    },
    {
      Type: 'bind',
      Source: '/runtime/data',
      Destination: '/app/data',
      RW: true,
      Propagation: 'rprivate',
    },
  ];
  mongo.Id = mongoId;
  postgres.Id = postgresId;
  if (unhealthyMongo) mongo.State.Health.Status = 'unhealthy';
  mongo.NetworkSettings.Networks.riverchat_default.IPAddress = '172.19.0.2';
  postgres.NetworkSettings.Networks.riverchat_default.IPAddress = '172.19.0.3';
  const oneOff = structuredClone(api);
  oneOff.Id = oneOffId;
  oneOff.Name = fixtureName;
  oneOff.State = { Running: true, Status: 'running' };
  oneOff.Config.Labels['com.docker.compose.oneoff'] = 'True';
  oneOff.Config.Entrypoint = ['node'];
  oneOff.Config.Cmd = ['-e', TENANT_MIGRATION_IDLE];
  oneOff.Config.Tty = false;
  oneOff.Config.OpenStdin = false;
  oneOff.HostConfig = {
    NetworkMode: 'riverchat_default',
    AutoRemove: true,
    RestartPolicy: { Name: 'no' },
    PortBindings: {},
  };
  if (mismatchedOneOffEnv) oneOff.Config.Env.push('INJECTED=unexpected');
  const writerId = '9'.repeat(64);
  const writer = {
    Id: writerId,
    Image: 'sha256:' + '8'.repeat(64),
    State: { Running: true, Status: 'running' },
    Config: { Image: 'writer:unknown', Env: [], Labels: {} },
    HostConfig: { NetworkMode: unlabelledWriterMode },
    NetworkSettings: {
      Networks:
        unlabelledWriterMode === 'riverchat_default'
          ? { riverchat_default: { NetworkID: 'e'.repeat(64), Aliases: [] } }
          : {},
    },
  };
  const collisionId = '7'.repeat(64);
  const collision = structuredClone(writer);
  collision.Id = collisionId;
  collision.Config.Image = 'unrelated:latest';
  collision.HostConfig.NetworkMode = 'bridge';
  collision.NetworkSettings.Networks = { bridge: { NetworkID: '6'.repeat(64), Aliases: [] } };
  collision.Name = fixtureName;
  const releasePath = path.resolve(__dirname, '../infrastructure/runtime/private/release.env');
  const apiEnvPath = path.resolve(__dirname, '../infrastructure/runtime/private/api.env');
  const composePath = path.resolve(__dirname, '../infrastructure/runtime/compose.yaml');
  const fileContents = new Map([
    [releasePath, `RIVERCHAT_IMAGE=${imageReference}\n`],
    [apiEnvPath, 'fixture-secret=kept-private\n'],
    [composePath, 'official-compose-fixture\n'],
  ]);
  const readFileSync = (file, encoding) => {
    const resolved = path.resolve(file);
    const content = fileContents.get(resolved);
    if (content === undefined) return fs.readFileSync(file, encoding);
    return encoding ? content : Buffer.from(content);
  };
  const sourceFiles = getMaintenanceSourceFiles(command);
  const sourceHashes = sourceFiles.map((file) =>
    require('node:crypto')
      .createHash('sha256')
      .update(readFileSync(path.resolve(__dirname, file)))
      .digest('hex'),
  );
  const calls = [];
  let oneOffExists = false;
  let collisionExists = false;
  const execute = (binary, args, options) => {
    calls.push({ command: binary, args, options });
    const joined = args.join(' ');
    if (args[0] === 'image' && args[1] === 'inspect') {
      return {
        status: 0,
        stdout: JSON.stringify([{ Id: imageId, RepoDigests: digestPin ? [imageReference] : [] }]),
      };
    }
    if (args[0] === 'ps') {
      if (joined.includes(`id=${oneOffId}`)) {
        return { status: 0, stdout: oneOffExists ? `${oneOffId}\n` : '' };
      }
      if (joined.includes(`name=^/riverchat-${migrationSlug}-`)) {
        if (oneOffExists) return { status: 0, stdout: `${oneOffId}\n` };
        if (collisionExists && nameCollision) return { status: 0, stdout: `${collisionId}\n` };
        return {
          status: 0,
          stdout: '',
        };
      }
      const service = joined.match(/label=com\.docker\.compose\.service=([^\s]+)/)?.[1];
      if (service === 'api') {
        const all = args.includes('-a');
        const ids = all
          ? [apiId, ...(oneOffExists ? [oneOffId] : [])]
          : [...(apiRunning ? [apiId] : []), ...(oneOffExists ? [oneOffId] : [])];
        return { status: 0, stdout: ids.join('\n') };
      }
      if (service === 'mongodb') return { status: 0, stdout: mongoId };
      if (service === 'leaf-postgres') return { status: 0, stdout: postgresId };
      if (args.includes('-q') && !args.some((arg) => arg.startsWith('--filter'))) {
        return {
          status: 0,
          stdout: [
            mongoId,
            postgresId,
            ...(apiRunning ? [apiId] : []),
            ...(oneOffExists ? [oneOffId] : []),
            ...(unlabelledWriter || unlabelledWriterMode !== 'riverchat_default' ? [writerId] : []),
            ...(collisionExists ? [collisionId] : []),
          ].join('\n'),
        };
      }
    }
    if (args[0] === 'inspect') {
      const containers = new Map([
        [apiId, api],
        [mongoId, mongo],
        [postgresId, postgres],
        [oneOffId, oneOff],
        [writerId, writer],
        [collisionId, collision],
      ]);
      const inspected = args
        .slice(1)
        .map((id) => containers.get(id))
        .filter(Boolean);
      return { status: 0, stdout: JSON.stringify(inspected) };
    }
    if (args[0] === 'compose' && args.includes('run')) {
      if (nameCollision) {
        collisionExists = true;
        return { status: 1, stdout: '', stderr: 'container name is already in use' };
      }
      oneOffExists = true;
      if (changedCompose) fileContents.set(composePath, 'changed-compose-fixture\n');
      return { status: 0, stdout: `${oneOffId}\n` };
    }
    if (args[0] === 'exec') {
      const scriptIndex = args.indexOf('-e');
      const script = args[scriptIndex + 1];
      if (script.includes('const fs=require')) {
        return {
          status: 0,
          stdout: JSON.stringify({
            addresses: ['172.19.0.2', '172.19.0.3'],
            hashes: wrongSource ? ['f'.repeat(64), ...sourceHashes.slice(1)] : sourceHashes,
          }),
        };
      }
      return { status: args.includes(command) ? migrationStatus : 0, stdout: '' };
    }
    if (args[0] === 'stop') {
      if (!cleanupFails) oneOffExists = false;
      return { status: cleanupFails ? 1 : 0, stdout: args.at(-1) };
    }
    return { status: 1, stderr: 'unexpected mocked Docker invocation' };
  };
  return {
    api,
    oneOff,
    calls,
    execute,
    readFileSync,
    oneOffId,
    persistentIds: [apiId, mongoId, postgresId],
  };
}

test('immutable release parser accepts exact quoted/unquoted pins, rejects ambiguity and tags', () => {
  for (const literal of [pin, `'${pin}'`, `"${pin}"`])
    assert.equal(parseImagePin(`RIVERCHAT_IMAGE=${literal}\r\n`), pin);
  const digestReference = `registry.example.com:5000/leaf/api@sha256:${'c'.repeat(64)}`;
  for (const literal of [digestReference, `'${digestReference}'`, `"${digestReference}"`])
    assert.equal(parseImagePin(`RIVERCHAT_IMAGE=${literal}`), digestReference);
  const ipv6DigestReference = `[2001:db8::1]:5000/leaf/api@sha256:${'d'.repeat(64)}`;
  assert.equal(parseImagePin(`RIVERCHAT_IMAGE=${ipv6DigestReference}`), ipv6DigestReference);
  for (const value of ['', 'riverchat:latest', `${pin} # comment`, `'${pin}"`]) {
    assert.throws(() => parseImagePin(`RIVERCHAT_IMAGE=${value}`));
  }
  for (const value of [
    'registry.example.com/leaf/api:latest',
    `registry.example.com/leaf/api@sha256:${'a'.repeat(64)} trailing`,
  ]) {
    assert.throws(() => parseImagePin(`RIVERCHAT_IMAGE=${value}`));
  }
  assert.throws(() => parseImagePin(`RIVERCHAT_IMAGE=${pin}\nRIVERCHAT_IMAGE=${pin}`));
});

test('immutable image inspection binds repository digests to the exact inspected image', () => {
  const imageId = `sha256:${'b'.repeat(64)}`;
  const reference = `registry.example.com/leaf/api@sha256:${'c'.repeat(64)}`;
  assert.equal(getInspectedImageId({ Id: imageId, RepoDigests: [reference] }, reference), imageId);
  assert.equal(getInspectedImageId({ Id: imageId }, imageId), imageId);
  assert.throws(() => getInspectedImageId({ Id: imageId }, reference));
  assert.throws(() => getInspectedImageId({ Id: imageId }, `sha256:${'d'.repeat(64)}`));
  assert.throws(() => getInspectedImageId({ Id: 'latest' }, imageId));
});

test('tenant-index maintenance checks the compiled migration module source in the image', () => {
  assert.ok(
    getMaintenanceSourceFiles('migrate-tenant-indexes').includes(
      '../packages/data-schemas/dist/index.cjs',
    ),
  );
});

test('email mailbox-claim migration is guarded, tenant-scoped and source-verified', () => {
  const command = 'migrate-email-mailbox-claims';
  assert.ok(commands.has(command));
  const files = getMaintenanceSourceFiles(command);
  assert.ok(files.includes('migrate-email-mailbox-claims.js'));
  assert.ok(files.includes('../packages/data-schemas/dist/index.cjs'));

  const invalid = tenantMigrationHarness({ command });
  assert.throws(
    () =>
      runStoppedApiMigration(command, ['--execute', '--tenant-id', '__SYSTEM__'], {
        execute: invalid.execute,
        readFileSync: invalid.readFileSync,
      }),
    /Email mailbox claim maintenance requires/,
  );
  assert.equal(invalid.calls.length, 0);

  const harness = tenantMigrationHarness({ command });
  assert.equal(
    runStoppedApiMigration(command, ['--dry-run', '--tenant-id', 'tenant-fixture'], {
      execute: harness.execute,
      readFileSync: harness.readFileSync,
      log: () => {},
      makeId: () => 'fixture',
    }),
    0,
  );
  const migration = harness.calls.find(({ args }) => args[0] === 'exec' && args.includes(command));
  assert.ok(migration);
  assert.ok(migration.args.includes('--dry-run'));
  assert.ok(migration.args.includes('--tenant-id'));
  assert.ok(migration.args.includes('tenant-fixture'));
  assert.ok(
    harness.calls.some(({ args }) => args[0] === 'stop' && args.includes(harness.oneOffId)),
  );
});

test('email mailbox-claim CLI validates scope, selects dry-run and redacts operational errors', async () => {
  assert.deepEqual(parseMailboxMigrationOptions(['--dry-run', '--tenant-id', 'tenant-a']), {
    mode: 'dry-run',
    tenantId: 'tenant-a',
  });
  for (const args of [
    [],
    ['--execute'],
    ['--dry-run', '--tenant-id', '__SYSTEM__'],
    ['--tenant-id', 'tenant-a', '--execute'],
    ['--dry-run', '--tenant-id', ''],
    ['--dry-run', '--tenant-id', ' tenant-a'],
  ]) {
    assert.throws(() => parseMailboxMigrationOptions(args), /EMAIL_MAILBOX_CLAIM_OPTIONS_INVALID/);
  }
  assert.equal(
    getSafeMailboxMigrationErrorCode(new Error('database URI and submitted credentials')),
    'MAILBOX_CUTOVER_FAILED',
  );

  const events = [];
  const result = await runMailboxMigrationCli(['--dry-run', '--tenant-id', 'tenant-a'], {
    dispatch: () => null,
    connect: async () => events.push('connect'),
    mongoose: { disconnect: async () => events.push('disconnect') },
    schemas: {
      createMailboxClaimMigration:
        () =>
        async (...args) => {
          events.push(['dry-run', ...args]);
          return { dryRun: true, claimsToCreate: 1 };
        },
      createMailboxClaimCutover: () => async () => {
        events.push('unexpected-cutover');
      },
      tenantStorage: {
        run: (context, operation) => {
          events.push(context);
          return operation();
        },
      },
    },
    write: (line) => events.push(JSON.parse(line)),
    writeError: (line) => events.push(line),
  });
  assert.equal(result, 0);
  assert.ok(events.some((event) => Array.isArray(event) && event[0] === 'dry-run'));
  assert.ok(!events.includes('unexpected-cutover'));
  assert.ok(events.some((event) => typeof event === 'object' && event?.tenantId === 'tenant-a'));
  assert.ok(events.some((event) => typeof event === 'object' && event?.claimsToCreate === 1));
  assert.ok(events.includes('disconnect'));
});

test('tenant-index upgrade instructions use the guarded launcher and supported npm commands', () => {
  const document = fs.readFileSync(path.join(__dirname, '../UPGRADING.md'), 'utf8');
  const section = document.slice(document.indexOf('## Tenant index migration'));
  assert.match(section, /pwsh -NoProfile -File \.\/start-leaf-chat\.ps1 -Stop -StopServices api/);
  assert.match(section, /npm run migrate:tenant-indexes:dry-run/);
  assert.match(section, /npm run migrate:tenant-indexes/);
  assert.doesNotMatch(section, /docker compose (?:stop|run|up)/);
});

test('tenant-index migration refuses a running persistent API before creating a one-off', () => {
  const harness = tenantMigrationHarness({ apiRunning: true });
  assert.throws(
    () =>
      runTenantIndexMigration([], {
        execute: harness.execute,
        readFileSync: harness.readFileSync,
        log: () => {},
        makeId: () => 'fixture',
      }),
    /Stop every persistent API writer/,
  );
  assert.equal(
    harness.calls.some(({ args }) => args[0] === 'compose' && args.includes('run')),
    false,
  );
});

test('tenant-index migration blocks an unlabelled running container on the target database network', () => {
  const harness = tenantMigrationHarness({ unlabelledWriter: true });
  assert.throws(
    () =>
      runTenantIndexMigration([], {
        execute: harness.execute,
        readFileSync: harness.readFileSync,
        log: () => {},
        makeId: () => 'fixture',
      }),
    /unverified running container can reach the target database network/,
  );
  assert.equal(
    harness.calls.some(({ args }) => args[0] === 'compose' && args.includes('run')),
    false,
  );
});

test('tenant-index migration blocks host, shared-container and unknown network modes', () => {
  for (const networkMode of ['host', `container:${'1'.repeat(64)}`, 'unrecognized-mode']) {
    const harness = tenantMigrationHarness({ unlabelledWriterMode: networkMode });
    assert.throws(
      () =>
        runTenantIndexMigration([], {
          execute: harness.execute,
          readFileSync: harness.readFileSync,
          log: () => {},
          makeId: () => 'fixture',
        }),
      /network container|unknown network mode/,
      networkMode,
    );
    assert.equal(
      harness.calls.some(({ args }) => args[0] === 'compose' && args.includes('run')),
      false,
      networkMode,
    );
  }
});

test('tenant-index migration accepts a repository digest only when Docker inspect binds it to the runtime image ID', () => {
  const harness = tenantMigrationHarness({ digestPin: true });
  assert.equal(
    runTenantIndexMigration([], {
      checkOnly: true,
      execute: harness.execute,
      readFileSync: harness.readFileSync,
      log: () => {},
      makeId: () => 'fixture',
    }),
    0,
  );
  assert.ok(
    harness.calls.some(
      ({ args }) =>
        args[0] === 'image' &&
        args[1] === 'inspect' &&
        args.includes(`registry.example.com/leaf/api@sha256:${'c'.repeat(64)}`),
    ),
  );
});

test('tenant-index migration refuses unhealthy databases before creating a one-off', () => {
  const harness = tenantMigrationHarness({ unhealthyMongo: true });
  assert.throws(
    () =>
      runTenantIndexMigration([], {
        execute: harness.execute,
        readFileSync: harness.readFileSync,
        log: () => {},
        makeId: () => 'fixture',
      }),
    /database image\/health\/port validation failed/,
  );
  assert.equal(
    harness.calls.some(({ args }) => args[0] === 'compose' && args.includes('run')),
    false,
  );
});

test('tenant-index check-only verifies the stopped runtime and cleans the isolated one-off', () => {
  const harness = tenantMigrationHarness();
  const messages = [];
  assert.equal(
    runTenantIndexMigration([], {
      checkOnly: true,
      execute: harness.execute,
      readFileSync: harness.readFileSync,
      log: (message) => messages.push(message),
      makeId: () => 'fixture',
    }),
    0,
  );
  const composeRun = harness.calls.find(
    ({ args }) => args[0] === 'compose' && args.includes('run'),
  );
  assert.ok(composeRun);
  assert.ok(composeRun.args.includes('--no-deps'));
  assert.ok(composeRun.args.includes('--rm'));
  assert.ok(composeRun.args.includes('--detach'));
  assert.equal(
    harness.calls.some(({ args }) => args[0] === 'exec' && args.includes('migrate-tenant-indexes')),
    false,
  );
  assert.ok(
    harness.calls.some(({ args }) => args[0] === 'stop' && args.includes(harness.oneOffId)),
  );
  assert.match(messages.join('\n'), /isolated one-off API container was removed/);
  assert.match(messages.join('\n'), /no database migration was executed/);
});

test('tenant-index check-only does not report preflight success when one-off cleanup fails', () => {
  const harness = tenantMigrationHarness({ cleanupFails: true });
  const messages = [];
  assert.throws(
    () =>
      runTenantIndexMigration([], {
        checkOnly: true,
        execute: harness.execute,
        readFileSync: harness.readFileSync,
        log: (message) => messages.push(message),
        makeId: () => 'fixture',
      }),
    /cleanup did not stop its container/,
  );
  assert.equal(
    messages.some((message) => /preflight passed/.test(message)),
    false,
  );
});

test('tenant-index dry-run executes only after image, environment, health, identity and source checks', () => {
  const harness = tenantMigrationHarness();
  assert.equal(
    runTenantIndexMigration(['--dry-run'], {
      execute: harness.execute,
      readFileSync: harness.readFileSync,
      log: () => {},
      makeId: () => 'fixture',
    }),
    0,
  );
  const migration = harness.calls.find(
    ({ args }) => args[0] === 'exec' && args.includes('migrate-tenant-indexes'),
  );
  assert.ok(migration);
  assert.ok(migration.args.includes('--dry-run'));
  assert.ok(
    harness.calls.some(({ args }) => args[0] === 'stop' && args.includes(harness.oneOffId)),
  );
  assert.equal(
    harness.calls.some(
      ({ args }) => args[0] === 'compose' && ['up', 'down', 'start', 'stop'].includes(args.at(-1)),
    ),
    false,
  );
  assert.equal(
    harness.calls.some(
      ({ args }) =>
        ['stop', 'rm'].includes(args[0]) && harness.persistentIds.some((id) => args.includes(id)),
    ),
    false,
  );
});

test('tenant-index migration refuses source hash mismatch and still cleans the one-off', () => {
  const harness = tenantMigrationHarness({ wrongSource: true });
  assert.throws(
    () =>
      runTenantIndexMigration([], {
        execute: harness.execute,
        readFileSync: harness.readFileSync,
        log: () => {},
        makeId: () => 'fixture',
      }),
    /source\/database identity verification failed/,
  );
  assert.equal(
    harness.calls.some(({ args }) => args[0] === 'exec' && args.includes('migrate-tenant-indexes')),
    false,
  );
  assert.ok(
    harness.calls.some(({ args }) => args[0] === 'stop' && args.includes(harness.oneOffId)),
  );
});

test('tenant-index migration refuses and does not stop a one-off whose ownership evidence mismatches', () => {
  const harness = tenantMigrationHarness({ mismatchedOneOffEnv: true });
  assert.throws(
    () =>
      runTenantIndexMigration([], {
        execute: harness.execute,
        readFileSync: harness.readFileSync,
        log: () => {},
        makeId: () => 'fixture',
      }),
    (error) =>
      error instanceof AggregateError &&
      /side-effect validation failed/.test(error.errors[0].message) &&
      /side-effect validation failed/.test(error.errors[1].message),
  );
  assert.equal(
    harness.calls.some(({ args }) => args[0] === 'exec' && args.includes('migrate-tenant-indexes')),
    false,
  );
  assert.equal(
    harness.calls.some(({ args }) => args[0] === 'stop' && args.includes(harness.oneOffId)),
    false,
  );
});

test('tenant-index migration refuses Compose file changes during preflight and cleans the one-off', () => {
  const harness = tenantMigrationHarness({ changedCompose: true });
  assert.throws(
    () =>
      runTenantIndexMigration([], {
        execute: harness.execute,
        readFileSync: harness.readFileSync,
        log: () => {},
        makeId: () => 'fixture',
      }),
    /Compose or environment files changed/,
  );
  assert.equal(
    harness.calls.some(({ args }) => args[0] === 'exec' && args.includes('migrate-tenant-indexes')),
    false,
  );
  assert.ok(
    harness.calls.some(({ args }) => args[0] === 'stop' && args.includes(harness.oneOffId)),
  );
});

test('tenant-index migration preserves a failed exit status and still cleans the one-off', () => {
  const harness = tenantMigrationHarness({ migrationStatus: 17 });
  assert.equal(
    runTenantIndexMigration([], {
      execute: harness.execute,
      readFileSync: harness.readFileSync,
      log: () => {},
      makeId: () => 'fixture',
    }),
    17,
  );
  assert.ok(
    harness.calls.some(({ args }) => args[0] === 'stop' && args.includes(harness.oneOffId)),
  );
});

test('tenant-index migration reports cleanup failure instead of claiming completion', () => {
  const harness = tenantMigrationHarness({ cleanupFails: true });
  assert.throws(
    () =>
      runTenantIndexMigration([], {
        execute: harness.execute,
        readFileSync: harness.readFileSync,
        log: () => {},
        makeId: () => 'fixture',
      }),
    /cleanup did not stop its container/,
  );
});

test('tenant-index cleanup refuses to stop a different container discovered by the requested name', () => {
  const harness = tenantMigrationHarness({ nameCollision: true });
  assert.throws(
    () =>
      runTenantIndexMigration([], {
        execute: harness.execute,
        readFileSync: harness.readFileSync,
        log: () => {},
        makeId: () => 'fixture',
      }),
    (error) =>
      error instanceof AggregateError &&
      /cleanup is incomplete/.test(error.message) &&
      /ownership validation failed/.test(error.errors[1].message),
  );
  assert.equal(
    harness.calls.some(
      ({ args }) => ['stop', 'rm'].includes(args[0]) && args.includes('7'.repeat(64)),
    ),
    false,
  );
});

test('delete-user maintenance source hash includes its WhatsApp offboarding dependency', () => {
  const files = getMaintenanceSourceFiles('delete-user');
  assert.ok(files.includes('company-line-user-offboarding.js'));
  assert.ok(files.includes('delete-user.js'));
  for (const shared of ['connect.js', 'maintenance-gate.js', 'user-cache.js', 'helpers.js'])
    assert.ok(files.includes(shared));
  assert.ok(!getMaintenanceSourceFiles('list-users').includes('company-line-user-offboarding.js'));
  assert.match(
    fs.readFileSync(path.join(__dirname, 'delete-user.js'), 'utf8'),
    /require\('\.\/company-line-user-offboarding'\)/,
  );
});

test('maintenance source hash includes shared helper imported by the connection gate', () => {
  const files = getMaintenanceSourceFiles('create-user');
  assert.ok(files.includes('helpers.js'));
  assert.ok(files.includes('maintenance-dispatch.js'));
  assert.match(
    fs.readFileSync(path.join(__dirname, 'connect.js'), 'utf8'),
    /require\('\.\/helpers'\)/,
  );
  assert.match(
    fs.readFileSync(path.join(__dirname, 'create-user.js'), 'utf8'),
    /require\('\.\/helpers'\)/,
  );
});

test('company mailbox Roundcube migration is an approved, versioned maintenance command', () => {
  assert.ok(commands.has('migrate-company-mailboxes-roundcube'));
  const files = getMaintenanceSourceFiles('migrate-company-mailboxes-roundcube');
  assert.ok(files.includes('migrate-company-mailboxes-roundcube.js'));
  assert.ok(files.includes('../packages/data-schemas/dist/index.cjs'));
  const source = fs.readFileSync(
    path.join(__dirname, 'migrate-company-mailboxes-roundcube.js'),
    'utf8',
  );
  assert.match(
    source,
    /--dry-run --target-db NAME --target-host HOST \| --execute --target-db NAME --target-host HOST/,
  );
  assert.match(
    source,
    /assertCompanyMailboxMigrationTarget\(connection, options\.targetDatabaseName\)/,
  );
});

test('company mailbox migration requires an explicit action and target before maintenance dispatch', () => {
  for (const args of [[], ['--execute']]) {
    const result = spawnSync(
      process.execPath,
      ['config/migrate-company-mailboxes-roundcube.js', ...args],
      { cwd: path.resolve(__dirname, '..'), encoding: 'utf8' },
    );
    assert.equal(result.status, 2);
    assert.match(result.stderr, /--dry-run .*--execute --target-db NAME/);
  }
});

test('legacy connected CLIs dispatch before loading dotenv or database modules', () => {
  for (const [file, command, firstDependency] of [
    ['create-error-convo.js', 'create-error-convo', "require('node:crypto')"],
    ['migrate-search-tokens.js', 'migrate-search-tokens', "require('dotenv')"],
    ['migrate-tenant-indexes.js', 'migrate-tenant-indexes', "require('dotenv')"],
  ]) {
    const source = fs.readFileSync(path.join(__dirname, file), 'utf8');
    const dispatchIndex = source.indexOf(`require('./maintenance-dispatch')('${command}')`);
    assert.ok(dispatchIndex >= 0, `${file} must use the shared maintenance dispatcher`);
    assert.ok(dispatchIndex < source.indexOf(firstDependency), `${file} dispatches too late`);
  }

  let invocation;
  assert.equal(
    dispatchMaintenance('migrate-search-tokens', {
      args: ['--dry-run', '--batch-size=5'],
      execArgv: [],
      run: (...args) => {
        invocation = args;
        return { status: 17 };
      },
    }),
    17,
  );
  assert.deepEqual(invocation, [
    process.execPath,
    [
      path.join(__dirname, 'maintenance.js'),
      'migrate-search-tokens',
      '--dry-run',
      '--batch-size=5',
    ],
    { stdio: 'inherit', windowsHide: true },
  ]);
  assert.equal(
    dispatchMaintenance('migrate-search-tokens', {
      execArgv: ['-r', '/app/config/maintenance-gate.js'],
      run: () => assert.fail('gated runtime must not dispatch recursively'),
    }),
    null,
  );
  assert.equal(
    dispatchMaintenance('migrate-search-tokens', {
      execArgv: [],
      run: () => ({ status: null, error: new Error('spawn failed') }),
    }),
    1,
  );
});

test('production maintenance refuses the synthetic error-conversation seeder', () => {
  assert.equal(commands.has('create-error-convo'), false);
  assert.throws(() => main(['create-error-convo']), /approved config command/);
});

test('runtime gates accept owned exact image, DB, preserved volumes and networks', () => {
  assert.doesNotThrow(() => validateRuntime(...fixtures(), pin));
});

test('runtime gates reject a database with a host-published port', () => {
  const records = fixtures();
  records[1].HostConfig.PortBindings = {
    '27017/tcp': [{ HostIp: '0.0.0.0', HostPort: '27017' }],
  };
  assert.throws(
    () => validateRuntime(...records, pin),
    /database image\/health\/port validation failed/,
  );
});

test('runtime gates accept only the official Voice Compose overlay and its network', () => {
  const records = fixtures({ voiceOverlay: true });
  assert.doesNotThrow(() => validateRuntime(...records, pin));
  records[0].NetworkSettings.Networks['unrelated-stack'] = {};
  assert.throws(() => validateRuntime(...records, pin), /network validation failed/);
});

test('runtime gates reject a voice overlay applied to only part of the stack', () => {
  const records = fixtures({ voiceOverlay: true });
  records[1].Config.Labels['com.docker.compose.project.config_files'] = path.resolve(
    __dirname,
    '../infrastructure/runtime/compose.yaml',
  );
  assert.throws(() => validateRuntime(...records, pin), /Compose overlay validation failed/);
});

for (const [name, mutate] of [
  [
    'wrong project',
    ([a]) => {
      a.Config.Labels['com.docker.compose.project'] = 'legacy';
    },
  ],
  [
    'wrong compose',
    ([a]) => {
      a.Config.Labels['com.docker.compose.project.config_files'] += ',override.yaml';
    },
  ],
  [
    'wrong working directory',
    ([a]) => {
      a.Config.Labels['com.docker.compose.project.working_dir'] = 'D:/temp';
    },
  ],
  [
    'wrong immutable image',
    ([a]) => {
      a.Image = `sha256:${'c'.repeat(64)}`;
    },
  ],
  [
    'unhealthy API',
    ([a]) => {
      a.State.Health.Status = 'unhealthy';
    },
  ],
  [
    'wrong MongoDB image',
    ([, mongo]) => {
      mongo.Config.Image = 'mongo:latest';
    },
  ],
  [
    'unhealthy MongoDB',
    ([, mongo]) => {
      mongo.State.Health.Status = 'starting';
    },
  ],
  [
    'wrong PostgreSQL image',
    ([, , postgres]) => {
      postgres.Config.Image = 'postgres:latest';
    },
  ],
  [
    'unhealthy PostgreSQL',
    ([, , postgres]) => {
      postgres.State.Health.Status = 'unhealthy';
    },
  ],
  [
    'host MongoDB',
    ([a]) => {
      a.Config.Env[0] = 'MONGO_URI=mongodb://localhost:27017/legacy';
    },
  ],
  [
    'missing explicit port',
    ([a]) => {
      a.Config.Env = a.Config.Env.filter((e) => !e.startsWith('PORT='));
    },
  ],
  [
    'wrong MongoDB volume',
    ([, m]) => {
      m.Mounts[0].Name = 'legacy';
    },
  ],
  [
    'wrong PostgreSQL volume',
    ([, , p]) => {
      p.Mounts[0].Name = 'legacy';
    },
  ],
  [
    'wrong network',
    ([a]) => {
      a.NetworkSettings.Networks.legacy = {};
    },
  ],
])
  test(`runtime gates reject ${name}`, () => {
    const records = fixtures();
    mutate(records);
    assert.throws(() => validateRuntime(...records, pin));
  });

test('original container environment equality includes secret values without printing them', () => {
  const env = {
    MONGO_URI: 'mongodb://mongodb:27017/leaf_app_g1b2_v2_20260929?replicaSet=rs0',
    PORT: '33080',
    NODE_ENV: 'production',
    CONFIG_PATH: '/app/librechat.yaml',
    SECRET: 'fixture-only',
  };
  const original = Object.entries(env)
    .map(([k, v]) => `${k}=${v}`)
    .join('\0');
  assert.doesNotThrow(() => validateEnvironment(env, original));
  const mismatchedPid1 = original.replace(
    `MONGO_URI=${env.MONGO_URI}`,
    'MONGO_URI=mongodb://mongodb:27017/other_database?replicaSet=rs0',
  );
  assert.throws(
    () => validateEnvironment(env, mismatchedPid1),
    /differs from container startup environment/,
  );
  assert.throws(
    () =>
      validateEnvironment(
        { ...env, MONGO_URI: 'mongodb://mongodb:27017/leaf_app_g1b2_v2_20260929' },
        original,
      ),
    /formal API environment/,
  );
  assert.throws(
    () => validateEnvironment({ ...env, SECRET: 'changed' }, original),
    (error) => !error.message.includes('fixture-only') && !error.message.includes('changed'),
  );
  assert.throws(
    () => validateEnvironment({ ...env, INJECTED: 'unexpected' }, original),
    /differs from container startup environment/,
  );
  const missing = { ...env };
  delete missing.SECRET;
  assert.throws(
    () => validateEnvironment(missing, original),
    /differs from container startup environment/,
  );
});

test('maintenance execution establishes real system context and preserves command arguments', async () => {
  const schemas = require('@librechat/data-schemas');
  const cliProcess = {
    execPath: '/usr/local/bin/node',
    argv: ['node', 'b'.repeat(64), 'list-users', 'literal argument'],
  };
  let context;
  await vm.runInNewContext(MAINTENANCE_RUNNER, {
    process: cliProcess,
    console,
    require: (name) =>
      name === 'node:module'
        ? {
            runMain: () => {
              context = schemas.getTenantId();
            },
          }
        : require(name),
  });
  assert.equal(context, schemas.SYSTEM_TENANT_ID);
  assert.deepEqual(Array.from(cliProcess.argv), [
    '/usr/local/bin/node',
    '/app/config/list-users.js',
    'literal argument',
  ]);
});

test('inside connect gate binds to the exact API container ID selected by ownership inspection', () => {
  assert.doesNotThrow(() => validateContainerIdentity('b'.repeat(64), 'b'.repeat(12)));
  assert.throws(() => validateContainerIdentity('b'.repeat(64), 'c'.repeat(12)));
  assert.throws(() => validateContainerIdentity('b'.repeat(12), 'b'.repeat(12)));
  assert.throws(() => validateContainerIdentity(undefined, 'b'.repeat(12)));
});

test('direct host connect refuses before importing DB/dotenv', () => {
  const result = spawnSync(process.execPath, ['-e', 'require("./config/connect")'], {
    cwd: path.resolve(__dirname, '..'),
    encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Host maintenance is prohibited/);
});

test('terms timestamp audit cannot fabricate acceptance from creation/current dates or mutate users', () => {
  const source = fs.readFileSync(path.join(__dirname, 'migrate-terms-timestamp.js'), 'utf8');
  assert.doesNotMatch(source, /User\.(update|save)|new Date\(|user\.createdAt/);
  assert.match(source, /no authoritative acceptance timestamp/);
  assert.match(source, /silentExit\(1\)/);
});

test('every connect CLI npm/Bun caller is routed through maintenance', () => {
  const productionRefusedCommands = new Set(['create-error-convo']);
  const scripts = require('../package.json').scripts;
  for (const [name, command] of Object.entries(scripts)) {
    const directCommand = command.match(/^(?:node|bun) config\/([^.\s]+)\.js/)?.[1];
    const source = directCommand
      ? fs.readFileSync(path.join(__dirname, `${directCommand}.js`), 'utf8')
      : '';
    const dispatchIndex = source.indexOf("require('./maintenance-dispatch')");
    const delegatedCommand =
      dispatchIndex < 0
        ? undefined
        : source
            .slice(dispatchIndex + "require('./maintenance-dispatch')".length)
            .match(/\(\s*['"]([^'"]+)['"]/s)?.[1];
    const directScriptDelegates =
      directCommand && commands.has(directCommand) && delegatedCommand === directCommand;
    assert.ok(
      !/^(node|bun) config\/(?!maintenance)/.test(command) ||
        ![...commands].some((entry) => command.includes(`config/${entry}.js`)) ||
        directScriptDelegates,
      name,
    );
  }
  for (const [name, command] of Object.entries(require('../api/package.json').scripts)) {
    if (commands.has(name)) assert.equal(command, `node ../config/maintenance.js ${name}`);
  }
  for (const file of fs.readdirSync(__dirname).filter((file) => file.endsWith('.js'))) {
    if (fs.readFileSync(path.join(__dirname, file), 'utf8').includes("require('./connect')")) {
      const command = file.slice(0, -3);
      assert.ok(commands.has(command) || productionRefusedCommands.has(command), file);
    }
  }
});

test('Docker inspection is bounded and propagates timeout/buffer/failure without stderr secrets', () => {
  assert.equal(INSPECTION_OPTIONS.timeout, 15000);
  assert.equal(INSPECTION_OPTIONS.maxBuffer, 2097152);
  assert.equal(INTERACTIVE_OPTIONS.timeout, 1860000);
  assert.match(
    fs.readFileSync(path.join(__dirname, 'maintenance-gate.js'), 'utf8'),
    /30 \* 60 \* 1000,?\s*\)\.unref/,
  );
  for (const result of [
    { status: 1, stderr: 'private-value' },
    { status: null, error: new Error('ETIMEDOUT private-value') },
    { status: null, error: new Error('ENOBUFS private-value') },
  ]) {
    assert.throws(
      () =>
        docker(['inspect'], (_, args, opts) => {
          assert.deepEqual(args, ['inspect']);
          assert.deepEqual(opts, INSPECTION_OPTIONS);
          return result;
        }),
      (error) => !error.message.includes('private-value'),
    );
  }
});

test('single/bulk invalidation removes actual Keyv entries and reverse indexes only for affected users', async () => {
  const store = new Keyv();
  for (const id of ['one', 'two', 'untouched']) {
    await store.set(`${AUTH_USER_DOC_BY_ID_PREFIX}:${id}`, [`auth:${id}`]);
    await store.set(`auth:${id}`, { role: 'stale' });
  }
  await invalidateUsers(['one', 'one', 'two'], store);
  for (const id of ['one', 'two']) {
    assert.equal(await store.get(`auth:${id}`), undefined);
    assert.equal(await store.get(`${AUTH_USER_DOC_BY_ID_PREFIX}:${id}`), undefined);
  }
  assert.deepEqual(await store.get('auth:untouched'), { role: 'stale' });
});

test('enabled auth cache without a prepared store refuses to report invalidation success', async () => {
  const api = require('@librechat/api');
  const originalGetMode = api.getAuthUserDocCacheMode;
  api.getAuthUserDocCacheMode = () => 'on';
  try {
    await assert.rejects(invalidateUsers(['one']), /cache was not prepared/);
  } finally {
    api.getAuthUserDocCacheMode = originalGetMode;
  }
});

test('Keyv get failures with its default non-throwing policy are surfaced', async () => {
  const store = new Keyv({ store: new Map() });
  store.opts.store.get = () => {
    throw new Error('private cache adapter detail');
  };
  await assert.rejects(
    invalidateUsers(['one'], store),
    (error) =>
      store.throwOnErrors === true &&
      error.message.includes('invalidation failed') &&
      !error.message.includes('private cache adapter detail'),
  );
});

test('corrupt reverse index and cache delete failure are not reported as success', async () => {
  const store = new Keyv();
  await store.set(`${AUTH_USER_DOC_BY_ID_PREFIX}:one`, 'invalid');
  await assert.rejects(invalidateUsers(['one'], store), /invalidation failed/);
  const broken = new Keyv({ store: new Map() });
  await broken.set(`${AUTH_USER_DOC_BY_ID_PREFIX}:one`, ['auth:one']);
  broken.opts.store.delete = () => {
    throw new Error('offline fixture cache');
  };
  await assert.rejects(
    invalidateUsers(['one'], broken),
    (error) =>
      broken.throwOnErrors === true &&
      error.message.includes('invalidation failed') &&
      !error.message.includes('offline fixture cache'),
  );
});

test('a failed DB mutation and failed invalidation preserve both errors and unknown DB outcome', async () => {
  const mutationError = new Error('database write response lost');
  const invalidationError = new Error('cache invalidation failed');
  const User = {
    find: () => ({ select: () => ({ lean: async () => [{ _id: 'affected-user' }] }) }),
    updateOne: async () => {
      throw mutationError;
    },
  };

  await assert.rejects(
    updateUserDocuments(
      User,
      { _id: 'affected-user' },
      { $set: { role: 'ADMIN' } },
      {
        invalidate: async (ids) => {
          assert.deepEqual(ids, ['affected-user']);
          throw invalidationError;
        },
      },
    ),
    (error) =>
      error.code === 'USER_DOCUMENT_UPDATE_INCOMPLETE' &&
      error.databaseOperationOutcome === 'unknown' &&
      error.mutationError === mutationError &&
      error.invalidationError === invalidationError &&
      error.errors[0] === mutationError &&
      error.errors[1] === invalidationError &&
      error.message.includes('database outcome is unknown'),
  );
});

test('real isolated Mongo updates invalidate single/bulk users and surface invalidation failures', async () => {
  const mongoose = require('mongoose');
  const { MongoMemoryServer } = require('mongodb-memory-server');
  const server = await MongoMemoryServer.create();
  const connection = await mongoose.createConnection(server.getUri()).asPromise();
  try {
    const User = connection.model(
      'MaintenanceFixture',
      new mongoose.Schema({ email: String, role: String, termsAccepted: Boolean }),
    );
    const a = await User.create({ email: 'a@fixture.invalid', role: 'USER', termsAccepted: true });
    const b = await User.create({ email: 'b@fixture.invalid', role: 'USER', termsAccepted: true });
    const store = new Keyv();
    for (const u of [a, b]) {
      await store.set(`${AUTH_USER_DOC_BY_ID_PREFIX}:${u._id}`, [`auth:${u._id}`]);
      await store.set(`auth:${u._id}`, { role: 'USER' });
    }
    const invalidate = (ids) => invalidateUsers(ids, store);
    await updateUserDocuments(User, { _id: a._id }, { $set: { role: 'ADMIN' } }, { invalidate });
    assert.equal((await User.findById(a._id)).role, 'ADMIN');
    assert.equal(await store.get(`auth:${a._id}`), undefined);
    assert.notEqual(await store.get(`auth:${b._id}`), undefined);
    await updateUserDocuments(
      User,
      {},
      { $set: { termsAccepted: false } },
      { many: true, invalidate },
    );
    assert.equal(await User.countDocuments({ termsAccepted: false }), 2);
    assert.equal(await store.get(`auth:${b._id}`), undefined);
    await assert.rejects(
      updateUserDocuments(User, {}, { $set: { role: 'OWNER' } }, { invalidate }),
      /exactly one/,
    );
    assert.equal(await User.countDocuments({ role: 'OWNER' }), 0);
    await assert.rejects(
      updateUserDocuments(
        User,
        { _id: a._id },
        { $set: { role: 'USER' } },
        {
          invalidate: async () => {
            throw new Error('invalidation failed');
          },
        },
      ),
      (error) =>
        error.code === 'USER_DOCUMENT_UPDATE_INCOMPLETE' &&
        error.databaseOperationOutcome === 'resolved' &&
        error.invalidationError?.message === 'invalidation failed' &&
        error.message.includes('cache invalidation failed'),
    );
  } finally {
    await connection.close();
    await server.stop();
  }
});
