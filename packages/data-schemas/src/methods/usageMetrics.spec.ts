import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { tenantStorage, runAsSystem } from '~/config/tenantContext';
import { createTransactionModel } from '~/models/transaction';
import { createUsageMetricsMethods } from './usageMetrics';
import { createUserModel } from '~/models/user';

const TENANT_A = 'usage-group-a';
const TENANT_B = 'usage-group-b';
const from = new Date('2026-10-01T00:00:00.000Z');
const to = new Date('2026-10-08T00:00:00.000Z');
const tenantAScope = { kind: 'tenant' as const, tenantId: TENANT_A };

let server: MongoMemoryServer;
const Transaction = mongoose.models.Transaction ?? createTransactionModel(mongoose);
const User = mongoose.models.User ?? createUserModel(mongoose);
const methods = createUsageMetricsMethods(mongoose);

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
  await Promise.all([Transaction.init(), User.init()]);
});

afterEach(async () => {
  await runAsSystem(async () => {
    await Promise.all([Transaction.deleteMany({}), User.deleteMany({})]);
  });
});

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

it('aggregates estimated spend by tenant, user, model, and UTC day', async () => {
  const userIdA = new mongoose.Types.ObjectId();
  const userIdB = new mongoose.Types.ObjectId();
  await tenantStorage.run({ tenantId: TENANT_A }, async () => {
    await User.create({
      _id: userIdA,
      email: 'usage-a@example.com',
      name: 'Tenant A User',
      username: 'tenant-a-user',
    });
    await Transaction.create([
      {
        user: userIdA,
        conversationId: 'conversation-a',
        tokenType: 'prompt',
        model: 'gpt-6-luna',
        rawAmount: -100,
        tokenValue: -2_000_000,
        createdAt: new Date('2026-10-02T10:00:00.000Z'),
      },
      {
        user: userIdA,
        conversationId: 'conversation-a',
        tokenType: 'completion',
        model: 'gpt-6-luna',
        context: 'incomplete',
        rawAmount: -10,
        tokenValue: -1_150_000,
        createdAt: new Date('2026-10-02T10:00:00.000Z'),
      },
      {
        user: userIdA,
        conversationId: 'conversation-b',
        tokenType: 'prompt',
        model: 'unpriced-model',
        rawAmount: -20,
        createdAt: new Date('2026-10-03T10:00:00.000Z'),
      },
      {
        user: userIdA,
        tokenType: 'credits',
        rawAmount: 50_000_000,
        tokenValue: 50_000_000,
        createdAt: new Date('2026-10-03T10:00:00.000Z'),
      },
    ]);
  });

  await tenantStorage.run({ tenantId: TENANT_B }, async () => {
    await User.create({
      _id: userIdB,
      email: 'usage-b@example.com',
      name: 'Tenant B User',
      username: 'tenant-b-user',
    });
    await Transaction.create({
      user: userIdB,
      tokenType: 'prompt',
      model: 'gpt-6-luna',
      rawAmount: -500,
      tokenValue: -99_000_000,
      createdAt: new Date('2026-10-04T10:00:00.000Z'),
    });
  });

  const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({ scope: tenantAScope, from, to }),
  );

  expect(result).toMatchObject({
    tenantId: TENANT_A,
    source: 'recorded_transactions',
    estimated: true,
    estimatedCostUsd: 3,
    inputTokens: 120,
    outputTokens: 10,
    transactionRows: 3,
    unpricedRows: 1,
    activity: {
      usersWithRecordedTokenUsage: 1,
      conversationsWithRecordedTokenUsage: 2,
    },
    breakdowns: {
      users: [
        expect.objectContaining({
          userId: userIdA.toString(),
          name: 'Tenant A User',
          username: 'tenant-a-user',
          estimatedCostUsd: 3,
        }),
      ],
      models: expect.arrayContaining([
        expect.objectContaining({ model: 'gpt-6-luna', estimatedCostUsd: 3 }),
      ]),
      days: expect.arrayContaining([
        expect.objectContaining({
          date: '2026-10-02',
          estimatedCostUsd: 3,
          conversationsWithRecordedCost: 1,
        }),
        expect.objectContaining({
          date: '2026-10-03',
          estimatedCostUsd: 0,
          conversationsWithRecordedCost: 0,
        }),
      ]),
    },
  });
  expect(result.breakdowns.users.some((user) => user.userId === userIdB.toString())).toBe(false);
});

it('counts only distinct conversations with recorded cost separately on each UTC day', async () => {
  const userId = new mongoose.Types.ObjectId();
  await tenantStorage.run({ tenantId: TENANT_A }, async () => {
    await Transaction.create([
      {
        user: userId,
        conversationId: 'cross-day-conversation',
        tokenType: 'prompt',
        model: 'gpt-6-luna',
        rawAmount: -10,
        tokenValue: -1_000_000,
        createdAt: new Date('2026-10-02T23:59:00.000Z'),
      },
      {
        user: userId,
        conversationId: 'cross-day-conversation',
        tokenType: 'completion',
        model: 'gpt-6-luna',
        rawAmount: -5,
        tokenValue: -500_000,
        createdAt: new Date('2026-10-03T00:01:00.000Z'),
      },
      {
        user: userId,
        conversationId: 'unpriced-conversation',
        tokenType: 'prompt',
        model: 'unpriced-model',
        rawAmount: -5,
        createdAt: new Date('2026-10-03T00:02:00.000Z'),
      },
      {
        user: userId,
        conversationId: 'another-conversation',
        tokenType: 'prompt',
        model: 'gpt-6-luna',
        rawAmount: -5,
        tokenValue: -250_000,
        createdAt: new Date('2026-10-03T00:03:00.000Z'),
      },
    ]);
  });

  const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({ scope: tenantAScope, from, to }),
  );

  expect(result.breakdowns.days).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ date: '2026-10-02', conversationsWithRecordedCost: 1 }),
      expect.objectContaining({ date: '2026-10-03', conversationsWithRecordedCost: 2 }),
    ]),
  );
});

it('breaks out single-Group, multi-Group, and unattributed usage without double counting', async () => {
  const userId = new mongoose.Types.ObjectId();
  await tenantStorage.run({ tenantId: TENANT_A }, async () => {
    await Transaction.create({
      user: userId,
      conversationId: 'group-conversation',
      tokenType: 'prompt',
      model: 'gpt-6-luna',
      groupId: '764',
      groupScopeType: 'single',
      rawAmount: -100,
      tokenValue: -1_000_000,
      createdAt: new Date('2026-10-02T10:00:00.000Z'),
    });
  });

  await tenantStorage.run({ tenantId: TENANT_A }, async () => {
    await Transaction.create({
      user: userId,
      conversationId: 'multi-conversation',
      tokenType: 'prompt',
      model: 'gpt-6-luna',
      groupScopeType: 'multi',
      rawAmount: -200,
      tokenValue: -2_000_000,
      createdAt: new Date('2026-10-03T10:00:00.000Z'),
    });
  });

  await tenantStorage.run({ tenantId: TENANT_A }, async () => {
    await Transaction.create({
      user: userId,
      conversationId: 'unattributed-conversation',
      tokenType: 'prompt',
      model: 'gpt-6-luna',
      rawAmount: -300,
      tokenValue: -3_000_000,
      createdAt: new Date('2026-10-04T10:00:00.000Z'),
    });
  });

  const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({ scope: tenantAScope, from, to }),
  );

  expect(result.breakdowns.groups).toEqual([
    expect.objectContaining({ groupId: '764', estimatedCostUsd: 1, transactionRows: 1 }),
  ]);
  expect(result.breakdowns.multiGroupScope).toMatchObject({
    estimatedCostUsd: 2,
    transactionRows: 1,
  });
  expect(result.breakdowns.unattributed).toMatchObject({
    estimatedCostUsd: 3,
    transactionRows: 1,
  });
  expect(result.estimatedCostUsd).toBe(6);

  const filtered = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({ scope: tenantAScope, from, to, groupId: '764' }),
  );
  expect(filtered.estimatedCostUsd).toBe(1);
  expect(filtered.activity).toEqual({
    usersWithRecordedTokenUsage: 1,
    conversationsWithRecordedTokenUsage: 1,
  });
  expect(filtered.breakdowns.groups).toEqual([
    expect.objectContaining({ groupId: '764', estimatedCostUsd: 1 }),
  ]);
  expect(filtered.breakdowns.multiGroupScope.transactionRows).toBe(1);
  expect(filtered.breakdowns.unattributed.transactionRows).toBe(1);
});

it('counts distinct users and conversations per group from tenant-scoped token activity', async () => {
  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();
  const otherTenantUser = new mongoose.Types.ObjectId();
  await tenantStorage.run({ tenantId: TENANT_A }, async () => {
    await Transaction.create([
      {
        user: userA,
        conversationId: 'conversation-1',
        tokenType: 'prompt',
        groupId: '764',
        groupScopeType: 'single',
        rawAmount: -10,
        tokenValue: -100,
        createdAt: new Date('2026-10-02T10:00:00.000Z'),
      },
      {
        user: userA,
        conversationId: 'conversation-1',
        tokenType: 'completion',
        groupId: '764',
        groupScopeType: 'single',
        rawAmount: -5,
        tokenValue: -50,
        createdAt: new Date('2026-10-02T10:00:01.000Z'),
      },
      {
        user: userA,
        conversationId: 'conversation-2',
        tokenType: 'prompt',
        groupId: '764',
        groupScopeType: 'single',
        rawAmount: -10,
        tokenValue: -100,
        createdAt: new Date('2026-10-03T10:00:00.000Z'),
      },
      {
        user: userB,
        conversationId: 'conversation-3',
        tokenType: 'prompt',
        groupId: '765',
        groupScopeType: 'single',
        rawAmount: -10,
        tokenValue: -100,
        createdAt: new Date('2026-10-03T10:00:00.000Z'),
      },
      {
        user: userB,
        conversationId: '',
        tokenType: 'prompt',
        groupId: '765',
        groupScopeType: 'single',
        rawAmount: -10,
        tokenValue: -100,
        createdAt: new Date('2026-10-03T10:00:01.000Z'),
      },
      {
        user: userA,
        conversationId: 'multi-group-conversation',
        tokenType: 'prompt',
        groupScopeType: 'multi',
        rawAmount: -10,
        tokenValue: -100,
        createdAt: new Date('2026-10-03T10:00:02.000Z'),
      },
    ]);
  });
  await tenantStorage.run({ tenantId: TENANT_B }, async () => {
    await Transaction.create({
      user: otherTenantUser,
      conversationId: 'other-tenant-conversation',
      tokenType: 'prompt',
      groupId: '764',
      groupScopeType: 'single',
      rawAmount: -10,
      tokenValue: -100,
      createdAt: new Date('2026-10-03T10:00:00.000Z'),
    });
  });

  const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({ scope: tenantAScope, from, to }),
  );

  expect(result.breakdowns.groups).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        groupId: '764',
        usersWithRecordedTokenUsage: 1,
        conversationsWithRecordedTokenUsage: 2,
      }),
      expect.objectContaining({
        groupId: '765',
        usersWithRecordedTokenUsage: 1,
        conversationsWithRecordedTokenUsage: 1,
      }),
    ]),
  );
});

it('applies user/model filters and rejects an unscoped or system read', async () => {
  const userId = new mongoose.Types.ObjectId();
  await tenantStorage.run({ tenantId: TENANT_A }, async () => {
    await Transaction.create({
      user: userId,
      tokenType: 'prompt',
      model: 'selected-model',
      rawAmount: -12,
      tokenValue: -6_000,
      createdAt: new Date('2026-10-02T10:00:00.000Z'),
    });
  });

  const filtered = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({
      scope: tenantAScope,
      from,
      to,
      userId: userId.toString(),
      model: 'selected-model',
    }),
  );
  expect(filtered).toMatchObject({
    transactionRows: 1,
    inputTokens: 12,
    outputTokens: 0,
    breakdowns: { users: [expect.objectContaining({ userId: userId.toString() })] },
  });

  await expect(
    tenantStorage.run({ tenantId: TENANT_A }, async () =>
      methods.getUsageMetrics({ scope: { kind: 'legacy_unscoped' }, from, to }),
    ),
  ).rejects.toThrow('USAGE_METRICS_TENANT_SCOPE_MISMATCH');
  await expect(
    runAsSystem(() => methods.getUsageMetrics({ scope: tenantAScope, from, to })),
  ).rejects.toThrow('USAGE_METRICS_TENANT_SCOPE_MISMATCH');
});

it('reads only tenant-field-absent legacy rows for the explicit legacy scope', async () => {
  const legacyUserId = new mongoose.Types.ObjectId();
  const tenantAUserId = new mongoose.Types.ObjectId();
  const tenantBUserId = new mongoose.Types.ObjectId();
  const nullTenantUserId = new mongoose.Types.ObjectId();
  const emptyTenantUserId = new mongoose.Types.ObjectId();
  const transaction = (user: mongoose.Types.ObjectId, tenantId?: string | null) => ({
    user,
    ...(tenantId === undefined ? {} : { tenantId }),
    tokenType: 'prompt',
    model: 'legacy-model',
    groupId: '764',
    rawAmount: -10,
    tokenValue: -1_000_000,
    createdAt: new Date('2026-10-02T10:00:00.000Z'),
  });

  await runAsSystem(async () => {
    await User.collection.insertMany([
      {
        _id: legacyUserId,
        email: 'legacy@example.test',
        name: 'Legacy User',
        username: 'legacy-user',
      },
      {
        _id: tenantAUserId,
        email: 'tenant-a@example.test',
        tenantId: TENANT_A,
        name: 'Tenant A User',
        username: 'tenant-a',
      },
      {
        _id: tenantBUserId,
        email: 'tenant-b@example.test',
        tenantId: TENANT_B,
        name: 'Tenant B User',
        username: 'tenant-b',
      },
      {
        _id: nullTenantUserId,
        email: 'null-tenant@example.test',
        tenantId: null,
        name: 'Null Tenant User',
        username: 'null-tenant',
      },
      {
        _id: emptyTenantUserId,
        email: 'empty-tenant@example.test',
        tenantId: '',
        name: 'Empty Tenant User',
        username: 'empty-tenant',
      },
    ]);
    await Transaction.collection.insertMany([
      transaction(legacyUserId),
      transaction(tenantAUserId, TENANT_A),
      transaction(tenantBUserId, TENANT_B),
      transaction(nullTenantUserId, null),
      transaction(emptyTenantUserId, ''),
    ]);
  });

  const result = await tenantStorage.run({}, async () =>
    methods.getUsageMetrics({ scope: { kind: 'legacy_unscoped' }, from, to }),
  );

  expect(result).toMatchObject({ tenantId: null, scope: 'legacy_unscoped', transactionRows: 1 });
  expect(result.breakdowns.users).toEqual([
    expect.objectContaining({ userId: legacyUserId.toString(), name: 'Legacy User' }),
  ]);
  expect(result.estimatedCostUsd).toBe(1);
});

it('rejects a tenant scope that does not match the active tenant context', async () => {
  await expect(
    tenantStorage.run({ tenantId: TENANT_B }, async () =>
      methods.getUsageMetrics({ scope: tenantAScope, from, to }),
    ),
  ).rejects.toThrow('USAGE_METRICS_TENANT_SCOPE_MISMATCH');
});
