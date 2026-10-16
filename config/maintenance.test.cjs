const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Keyv } = require('keyv');
const vm = require('node:vm');
const {
  commands,
  validateRuntime,
  parseImagePin,
  getInspectedImageId,
  getMaintenanceSourceFiles,
  docker,
  INSPECTION_OPTIONS,
  INTERACTIVE_OPTIONS,
  MAINTENANCE_RUNNER,
} = require('./maintenance');
const { validateEnvironment, validateContainerIdentity } = require('./maintenance-gate');
const { invalidateUsers, updateUserDocuments } = require('./user-cache');
const { AUTH_USER_DOC_BY_ID_PREFIX } = require('librechat-data-provider');

const pin = `sha256:${'a'.repeat(64)}`;
function fixtures({ voiceOverlay = false } = {}) {
  const compose = path.resolve(__dirname, '../infrastructure/runtime/compose.yaml');
  const voiceCompose = path.resolve(__dirname, '../infrastructure/runtime/voice-compose.yaml');
  const container = (service) => ({
    Id: 'b'.repeat(64),
    Image: pin,
    State: { Running: true, Health: { Status: 'healthy' } },
    Config: {
      Image: {
        api: pin,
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
    NetworkSettings: {
      Networks: {
        riverchat_default: { Aliases: [service] },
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
    'MONGO_URI=mongodb://mongodb:27017/leaf_app_g1b2_v2_20260929',
    'PORT=33080',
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
  assert.match(
    fs.readFileSync(path.join(__dirname, 'connect.js'), 'utf8'),
    /require\('\.\/helpers'\)/,
  );
  assert.match(
    fs.readFileSync(path.join(__dirname, 'create-user.js'), 'utf8'),
    /require\('\.\/helpers'\)/,
  );
});

test('runtime gates accept owned exact image, DB, preserved volumes and networks', () => {
  assert.doesNotThrow(() => validateRuntime(...fixtures(), pin));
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
    MONGO_URI: 'mongodb://mongodb:27017/leaf_app_g1b2_v2_20260929',
    PORT: '33080',
    NODE_ENV: 'production',
    CONFIG_PATH: '/app/librechat.yaml',
    SECRET: 'fixture-only',
  };
  const original = Object.entries(env)
    .map(([k, v]) => `${k}=${v}`)
    .join('\0');
  assert.doesNotThrow(() => validateEnvironment(env, original));
  assert.throws(
    () => validateEnvironment({ ...env, SECRET: 'changed' }, original),
    (error) => !error.message.includes('fixture-only') && !error.message.includes('changed'),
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
  const scripts = require('../package.json').scripts;
  for (const [name, command] of Object.entries(scripts)) {
    assert.ok(
      !/^(node|bun) config\/(?!maintenance)/.test(command) ||
        ![...commands].some((entry) => command.includes(`config/${entry}.js`)),
      name,
    );
  }
  for (const [name, command] of Object.entries(require('../api/package.json').scripts)) {
    if (commands.has(name)) assert.equal(command, `node ../config/maintenance.js ${name}`);
  }
  for (const file of fs.readdirSync(__dirname).filter((file) => file.endsWith('.js'))) {
    if (fs.readFileSync(path.join(__dirname, file), 'utf8').includes("require('./connect')")) {
      assert.ok(commands.has(file.slice(0, -3)), file);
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
