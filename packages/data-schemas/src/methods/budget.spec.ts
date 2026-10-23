import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { MemoryCoreBudgetInput, MemoryCoreBudgetRecord } from '~/types/memorycore';
import { SYSTEM_TENANT_ID, tenantStorage } from '~/config/tenantContext';
import { createMemoryCoreMethods } from './memorycore';

let mongo: MongoMemoryServer;
const input: MemoryCoreBudgetInput = {
  owner: { userId: 'user-a', deploymentId: 'deployment-a' },
  turnId: 'server-turn-a',
  maxCalls: 3,
  tokenLimit: 10,
};
const denied = { ok: false, code: 'MEMORY_TURN_BUDGET_REACHED' };
const reserve = (value = input) => createMemoryCoreMethods(mongoose).reserveMemoryCoreBudget(value);

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  createMemoryCoreMethods(mongoose);
  await mongoose.models.MemoryCoreBudget.init();
}, 120_000);

beforeEach(async () => {
  await mongoose.models.MemoryCoreBudget.deleteMany({});
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

it('atomically bounds concurrent first reservations and persists only accounting metadata', async () => {
  const results = await Promise.all(Array.from({ length: 40 }, () => reserve()));
  expect(results.filter((result) => result.ok)).toEqual(
    Array.from({ length: 3 }, () => ({ ok: true, tokens: 3 })),
  );
  expect(results.filter((result) => !result.ok)).toHaveLength(37);
  const rows = await mongoose.models.MemoryCoreBudget.find().lean();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    ...input.owner,
    turnId: input.turnId,
    maxCalls: 3,
    tokenLimit: 10,
    calls: 3,
    tokens: 9,
  });
  expect(rows[0]).not.toHaveProperty('tenantId');
  expect(Object.keys(rows[0]).sort()).toEqual(
    [
      '_id',
      '__v',
      'calls',
      'createdAt',
      'deploymentId',
      'maxCalls',
      'tokenLimit',
      'tokens',
      'turnId',
      'updatedAt',
      'userId',
    ].sort(),
  );
});

it('enforces the token bound when minimum one token exhausts before maxCalls', async () => {
  const results = await Promise.all(
    Array.from({ length: 20 }, () => reserve({ ...input, maxCalls: 8, tokenLimit: 2 })),
  );
  expect(results.filter((result) => result.ok)).toEqual([
    { ok: true, tokens: 1 },
    { ok: true, tokens: 1 },
  ]);
  expect(await mongoose.models.MemoryCoreBudget.findOne().lean()).toMatchObject({
    calls: 2,
    tokens: 2,
  });
});

it('isolates deployment, tenant, user and turn identities', async () => {
  const identities = [
    input,
    { ...input, owner: { ...input.owner, deploymentId: 'deployment-b' } },
    { ...input, owner: { ...input.owner, userId: 'user-b' } },
    { ...input, owner: { ...input.owner, tenantId: 'tenant-a' } },
    { ...input, owner: { ...input.owner, tenantId: 'tenant-b' } },
    { ...input, turnId: 'server-turn-b' },
  ];
  for (const identity of identities) {
    expect(await reserve({ ...identity, maxCalls: 1 })).toEqual({ ok: true, tokens: 10 });
    expect(await reserve({ ...identity, maxCalls: 1 })).toEqual(denied);
  }
  expect(await mongoose.models.MemoryCoreBudget.countDocuments()).toBe(6);
});

it('consumes retries across factory recreation and a disconnected/reconnected connection', async () => {
  expect(await reserve()).toEqual({ ok: true, tokens: 3 });
  await mongoose.disconnect();
  await mongoose.connect(mongo.getUri());
  expect(await reserve()).toEqual({ ok: true, tokens: 3 });
  expect(await reserve()).toEqual({ ok: true, tokens: 3 });
  expect(await reserve()).toEqual(denied);
});

it('shares persisted reservations with an independently connected factory', async () => {
  await reserve();
  const replica = new mongoose.Mongoose();
  await replica.connect(mongo.getUri());
  try {
    const methods = createMemoryCoreMethods(replica);
    expect(await methods.reserveMemoryCoreBudget(input)).toEqual({ ok: true, tokens: 3 });
    expect(await reserve()).toEqual({ ok: true, tokens: 3 });
    expect(await methods.reserveMemoryCoreBudget(input)).toEqual(denied);
  } finally {
    await replica.disconnect();
  }
});

it('rejects both raised and lowered configuration without changing recorded limits', async () => {
  await reserve();
  for (const limits of [
    { maxCalls: 30, tokenLimit: 100 },
    { maxCalls: 2, tokenLimit: 8 },
    { maxCalls: 3, tokenLimit: 100 },
    { maxCalls: 30, tokenLimit: 10 },
  ]) {
    expect(await reserve({ ...input, ...limits })).toEqual(denied);
  }
  expect(await mongoose.models.MemoryCoreBudget.findOne().lean()).toMatchObject({
    maxCalls: 3,
    tokenLimit: 10,
    calls: 1,
    tokens: 3,
  });
  expect(await reserve()).toEqual({ ok: true, tokens: 3 });
});

it('locks one configuration during competing first inserts', async () => {
  const results = await Promise.all(
    Array.from({ length: 40 }, (_, i) =>
      reserve({
        ...input,
        maxCalls: i % 2 ? 5 : 3,
        tokenLimit: i % 2 ? 20 : 10,
      }),
    ),
  );
  const row = await mongoose.models.MemoryCoreBudget.findOne().lean<MemoryCoreBudgetRecord>();
  expect(results.filter((result) => result.ok)).toHaveLength(row!.maxCalls);
  expect(row!.tokens).toBe(row!.maxCalls * Math.floor(row!.tokenLimit / row!.maxCalls));
});

it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
  'rejects invalid numeric limits %s without writes',
  async (value) => {
    await expect(reserve({ ...input, maxCalls: value })).rejects.toThrow('INVALID_ARGUMENT');
    await expect(reserve({ ...input, tokenLimit: value })).rejects.toThrow('INVALID_ARGUMENT');
    expect(await mongoose.models.MemoryCoreBudget.countDocuments()).toBe(0);
  },
);

it.each(['', ' ', ' turn', 'turn '])(
  'rejects invalid identifiers %j without writes',
  async (value) => {
    await expect(reserve({ ...input, turnId: value })).rejects.toThrow('INVALID_ARGUMENT');
    await expect(reserve({ ...input, owner: { ...input.owner, userId: value } })).rejects.toThrow(
      'INVALID_ARGUMENT',
    );
    await expect(
      reserve({ ...input, owner: { ...input.owner, deploymentId: value } }),
    ).rejects.toThrow('INVALID_ARGUMENT');
    await expect(reserve({ ...input, owner: { ...input.owner, tenantId: value } })).rejects.toThrow(
      'INVALID_ARGUMENT',
    );
    expect(await mongoose.models.MemoryCoreBudget.countDocuments()).toBe(0);
  },
);

it('rejects null or missing required fields and does not synthesize a tenant', async () => {
  for (const value of [null, undefined]) {
    await expect(reserve({ ...input, owner: value } as never)).rejects.toThrow('INVALID_ARGUMENT');
    await expect(
      reserve({ ...input, owner: { ...input.owner, userId: value } } as never),
    ).rejects.toThrow('INVALID_ARGUMENT');
    await expect(
      reserve({ ...input, owner: { ...input.owner, deploymentId: value } } as never),
    ).rejects.toThrow('INVALID_ARGUMENT');
    await expect(reserve({ ...input, turnId: value } as never)).rejects.toThrow('INVALID_ARGUMENT');
    await expect(reserve({ ...input, maxCalls: value } as never)).rejects.toThrow(
      'INVALID_ARGUMENT',
    );
    await expect(reserve({ ...input, tokenLimit: value } as never)).rejects.toThrow(
      'INVALID_ARGUMENT',
    );
  }
  await expect(
    reserve({ ...input, owner: { ...input.owner, tenantId: null } } as never),
  ).rejects.toThrow('INVALID_ARGUMENT');
  await expect(
    reserve({ ...input, owner: { ...input.owner, tenantId: SYSTEM_TENANT_ID } }),
  ).rejects.toThrow('INVALID_OWNER');
  await expect(tenantStorage.run({ userId: 'foreign-user' }, () => reserve())).rejects.toThrow(
    'OWNER_MISMATCH',
  );
  await expect(tenantStorage.run({ tenantId: 'foreign-tenant' }, () => reserve())).rejects.toThrow(
    'OWNER_MISMATCH',
  );
  expect(await mongoose.models.MemoryCoreBudget.countDocuments()).toBe(0);
});

it('propagates operational failures without claiming budget exhaustion', async () => {
  const disconnected = new mongoose.Mongoose();
  disconnected.set('bufferCommands', false);
  await expect(
    createMemoryCoreMethods(disconnected).reserveMemoryCoreBudget(input),
  ).rejects.toThrow();
});
