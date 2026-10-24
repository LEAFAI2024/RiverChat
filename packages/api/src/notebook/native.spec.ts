import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { PermissionTypes } from 'librechat-data-provider';
import {
  createNotebookModels,
  createNotebookDailyOwnerMethods,
  getTenantId,
  getNativeDataScope,
  getUserId,
  runAsSystem,
  tenantStorage,
} from '@librechat/data-schemas';
import { createLeafNativeNamespaceAuthority } from '../leaf/login/namespace';
import { createUserModel } from '../../../data-schemas/src/models/user';
import { createRoleModel } from '../../../data-schemas/src/models/role';
import { captureNotebookDailyLogs } from './scheduler';
import { createNotebookDailyRuntime } from './runtime';
import { generateDailyLog } from './daily';

let server: MongoMemoryServer;
const User = createUserModel(mongoose);
const Role = createRoleModel(mongoose);
const models = createNotebookModels(mongoose);
const owners = createNotebookDailyOwnerMethods(mongoose);
const owner = new mongoose.Types.ObjectId();
const at = new Date('2020-01-15T03:00:00.000Z');
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
function authority(mode: 'valid' | 'unavailable' = 'valid') {
  const document = {
    version: 1,
    kind: 'leaf-native-namespace-authority',
    businessTenantId: 'identity-a',
    entries: [
      {
        nativeUserId: owner.toString(),
        expectedIdentityTenantId: 'identity-a',
        bindingDigest: hash(JSON.stringify([owner.toString(), 'leaf', 'synthetic-leaf'])),
        originalUserCreatedAt: at.toISOString(),
        dataScope: { kind: 'absent' },
        sourceProofPins: {
          receiptSha256: hash('synthetic receipt'),
          sourceUserProofSha256: hash('synthetic preclaim user'),
        },
      },
    ],
  };
  const text = JSON.stringify(document);
  return createLeafNativeNamespaceAuthority({
    businessTenantId: 'identity-a',
    loadConfig: async () => ({
      config: {
        leafNativeNamespaces: {
          authorityFile: '/app/data/.native-namespace/synthetic.json',
          authoritySha256: hash(text),
        },
      },
    }),
    readAuthority: async () => {
      if (mode === 'unavailable') throw new Error('synthetic private filesystem failure');
      return Buffer.from(text);
    },
  });
}
beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri(), { autoIndex: false });
  await models.Notebook.createIndexes();
});
afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});
beforeEach(async () => {
  await runAsSystem(async () => {
    await Promise.all([
      User.deleteMany({}),
      Role.deleteMany({}),
      models.Notebook.deleteMany({}),
      models.Message.deleteMany({}),
      models.Conversation.deleteMany({}),
    ]);
    await User.collection.insertOne({
      _id: owner,
      role: 'EDITOR',
      tenantId: 'identity-a',
      provider: 'leaf',
      idOnTheSource: 'synthetic-leaf',
      createdAt: at,
    });
    await Role.create({
      name: 'EDITOR',
      tenantId: 'identity-a',
      permissions: { [PermissionTypes.LEAF_NOTEBOOK]: { USE: true, READ: true, CREATE: true } },
    });
    await models.Notebook.create({
      id: 'synthetic-native-background',
      user: owner,
      kind: 'note',
      title: 'Original background source',
      content: 'Native daily background marker',
      archived: false,
      source: { kind: 'manual', reference: 'synthetic:background' },
      createdAt: at,
      updatedAt: at,
    });
    await models.Notebook.create({
      id: 'synthetic-named-background',
      user: owner,
      tenantId: 'identity-a',
      kind: 'note',
      title: 'Named source must stay hidden',
      content: 'Do not mix this named content',
      archived: false,
      source: { kind: 'manual', reference: 'synthetic:named-background' },
      createdAt: at,
      updatedAt: at,
    });
  });
});

test('real owner projection and authority run generation with named identity/absent data, role lookup remains identity scoped', async () => {
  const roleContexts: Array<{ tenant: string | undefined; native: unknown }> = [];
  const seenPrincipals: unknown[] = [];
  const resolver = authority();
  const result = await tenantStorage.run(
    {
      tenantId: 'unrelated-startup',
      userId: 'unrelated-startup',
      nativeDataScope: { kind: 'tenant', tenantId: 'wrong-native' },
    },
    async () =>
      captureNotebookDailyLogs(
        { day: '2020-01-15', timezone: 'UTC', batchSize: 10 },
        {
          listOwners: owners.listNotebookDailyOwners,
          resolveNativeDataScope: async (principal) => {
            seenPrincipals.push(principal);
            expect(getTenantId()).toBe('identity-a');
            expect(getUserId()).toBe(owner.toString());
            expect(getNativeDataScope()).toBeUndefined();
            return resolver.resolve(principal);
          },
          getRole: async (name) => {
            roleContexts.push({ tenant: getTenantId(), native: getNativeDataScope() });
            return Role.findOne({ name }).lean();
          },
          generate: async (input) => {
            expect(getTenantId()).toBe('identity-a');
            expect(getNativeDataScope()).toEqual({ kind: 'absent' });
            expect(getUserId()).toBe(owner.toString());
            return generateDailyLog(input, models, new Date('2020-01-16T00:00:00Z'));
          },
        },
      ),
  );
  expect(result).toMatchObject({
    complete: true,
    ownersScanned: 1,
    ownersAuthorized: 1,
    snapshotsCreated: 1,
    emptyDays: 0,
    failedOwners: 0,
  });
  expect(roleContexts).toEqual([{ tenant: 'identity-a', native: undefined }]);
  expect(seenPrincipals).toEqual([
    {
      nativeUserId: owner.toString(),
      tenantId: 'identity-a',
      provider: 'leaf',
      idOnTheSource: 'synthetic-leaf',
      createdAt: at,
    },
  ]);
  const daily = await runAsSystem(async () =>
    models.Notebook.collection.findOne({ user: owner, kind: 'daily_log' }),
  );
  if (!daily) throw new Error('SYNTHETIC_MISSING');
  expect(Object.prototype.hasOwnProperty.call(daily, 'tenantId')).toBe(false);
  expect(daily.content).toContain('Native daily background marker');
  expect(daily.content).not.toContain('Do not mix this named content');
});

test.each(['changed', 'unavailable', 'null'] as const)(
  'authority %s is failed, never an empty successful daily record',
  async (mode) => {
    if (mode === 'changed')
      await runAsSystem(async () =>
        User.updateOne({ _id: owner }, { $set: { idOnTheSource: 'changed-source' } }),
      );
    if (mode === 'null')
      await runAsSystem(async () =>
        User.collection.updateOne({ _id: owner }, { $set: { tenantId: null } }),
      );
    const resolver = authority(mode === 'unavailable' ? 'unavailable' : 'valid');
    const generate = jest.fn(async (input) =>
      generateDailyLog(input, models, new Date('2020-01-16T00:00:00Z')),
    );
    const result = await captureNotebookDailyLogs(
      { day: '2020-01-15', timezone: 'UTC', batchSize: 10 },
      {
        listOwners: owners.listNotebookDailyOwners,
        resolveNativeDataScope: (principal) => resolver.resolve(principal),
        getRole: async (name) => Role.findOne({ name }).lean(),
        generate,
      },
    );
    expect(result).toMatchObject({
      complete: false,
      ownersScanned: 1,
      failedOwners: 1,
      snapshotsCreated: 0,
      emptyDays: 0,
    });
    expect(generate).not.toHaveBeenCalled();
    expect(
      await runAsSystem(async () => models.Notebook.countDocuments({ kind: 'daily_log' })),
    ).toBe(0);
  },
);

test('production runtime requires an authority port even though pure scheduler dependencies retain legacy compatibility', async () => {
  const deps = {
    listOwners: jest.fn(async () => []),
    getRole: jest.fn(async () => null),
    generate: jest.fn(async () => {
      throw new Error('must not execute');
    }),
  };
  expect(() =>
    Reflect.apply(createNotebookDailyRuntime, undefined, [{ enabled: false }, undefined, deps]),
  ).toThrow('NOTEBOOK_NATIVE_AUTHORITY_REQUIRED');
  const runtime = createNotebookDailyRuntime({ enabled: false }, authority(), deps);
  await runtime.stop();
  expect(deps.listOwners).not.toHaveBeenCalled();
});
