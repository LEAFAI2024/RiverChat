import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { BrowserPayloadUsageRecord } from './browserPayloadUsage';
import { tenantStorage, runAsSystem } from '~/config/tenantContext';
import { createTransactionModel } from '~/models/transaction';
import { createUsageMetricsMethods } from './usageMetrics';
import { createMessageModel } from '~/models/message';
import { createUserModel } from '~/models/user';

const TENANT_A = 'usage-group-a';
const TENANT_B = 'usage-group-b';
const from = new Date('2026-10-01T00:00:00.000Z');
const to = new Date('2026-10-08T00:00:00.000Z');
const tenantAScope = { kind: 'tenant' as const, tenantId: TENANT_A };

let server: MongoMemoryServer;
const Transaction = mongoose.models.Transaction ?? createTransactionModel(mongoose);
const Message = mongoose.models.Message ?? createMessageModel(mongoose);
const User = mongoose.models.User ?? createUserModel(mongoose);
const methods = createUsageMetricsMethods(mongoose);

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
  await Promise.all([Transaction.init(), Message.init(), User.init()]);
});

afterEach(async () => {
  await runAsSystem(async () => {
    await Promise.all([
      Transaction.deleteMany({}),
      Message.deleteMany({}),
      User.deleteMany({}),
      mongoose.connection.db?.collection('browser_payload_usage').deleteMany({}),
    ]);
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
    estimatedCostUsd: null,
    partialEstimatedCostUsd: 3,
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
          estimatedCostUsd: null,
          partialEstimatedCostUsd: 3,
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
          conversationsWithRecordedTokenUsage: 1,
          conversationAttributedCostUsd: 3,
          unpricedConversationRows: 0,
          averageCostPerConversationUsd: 3,
        }),
        expect.objectContaining({
          date: '2026-10-03',
          estimatedCostUsd: null,
          partialEstimatedCostUsd: 0,
          conversationsWithRecordedCost: 0,
          conversationsWithRecordedTokenUsage: 1,
          conversationAttributedCostUsd: null,
          partialConversationAttributedCostUsd: 0,
          unpricedConversationRows: 1,
          averageCostPerConversationUsd: null,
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
      expect.objectContaining({
        date: '2026-10-02',
        conversationsWithRecordedCost: 1,
      }),
      expect.objectContaining({
        date: '2026-10-03',
        conversationsWithRecordedCost: 2,
      }),
    ]),
  );
});

it('uses one per-call estimate and never falls back for explicitly unpriced new rows', async () => {
  const userId = new mongoose.Types.ObjectId();
  await runAsSystem(async () => {
    await Transaction.collection.insertMany([
      {
        tenantId: TENANT_A,
        user: userId,
        conversationId: 'attributed-call',
        tokenType: 'prompt',
        model: 'gpt-6.1-luna',
        clientRequestId: 'request-priced',
        capabilityHubRunId: 'job-priced',
        moduleCode: 'agent.general',
        actionCode: 'agent.respond',
        rawAmount: -1_000,
        tokenValue: -200_000,
        costBasis: 'configured_rate_estimate',
        modelCallRunId: 'call-priced',
        modelCallSeq: 0,
        provider: 'openai',
        usage_type: 'message',
        estimatedCallCostUsd: 0.25,
        createdAt: new Date('2026-10-02T10:00:00.000Z'),
      },
      {
        tenantId: TENANT_A,
        user: userId,
        conversationId: 'attributed-call',
        capabilityHubRunId: 'job-priced',
        clientRequestId: 'request-priced',
        tokenType: 'completion',
        model: 'gpt-6.1-luna',
        moduleCode: 'agent.general',
        actionCode: 'agent.respond',
        rawAmount: -100,
        tokenValue: -50_000,
        costBasis: 'configured_rate_estimate',
        modelCallRunId: 'call-priced',
        modelCallSeq: 0,
        provider: 'openai',
        usage_type: 'message',
        estimatedCallCostUsd: 0.25,
        createdAt: new Date('2026-10-02T10:00:00.000Z'),
      },
      {
        tenantId: TENANT_A,
        user: userId,
        conversationId: 'attributed-unpriced-call',
        capabilityHubRunId: 'job-priced',
        tokenType: 'prompt',
        model: 'unknown-priced-model',
        rawAmount: -500,
        tokenValue: -8_000_000,
        costBasis: 'unpriced',
        modelCallRunId: 'call-unpriced',
        modelCallSeq: 1,
        provider: 'unknown-provider',
        usage_type: 'summarization',
        createdAt: new Date('2026-10-03T10:00:00.000Z'),
      },
      {
        tenantId: TENANT_A,
        user: userId,
        conversationId: 'attributed-missing-estimate-call',
        tokenType: 'prompt',
        model: 'known-priced-model',
        capabilityHubRunId: 'job-missing-estimate',
        rawAmount: -50,
        tokenValue: -5_000,
        costBasis: 'configured_rate_estimate',
        modelCallRunId: 'call-missing-estimate',
        modelCallSeq: 2,
        provider: 'openai',
        usage_type: 'message',
        createdAt: new Date('2026-10-04T10:00:00.000Z'),
      },
      {
        tenantId: TENANT_A,
        user: userId,
        conversationId: 'attributed-unpriced-call',
        capabilityHubRunId: 'job-priced',
        tokenType: 'completion',
        model: 'unknown-priced-model',
        rawAmount: -100,
        tokenValue: -2_000_000,
        costBasis: 'unpriced',
        modelCallRunId: 'call-unpriced',
        modelCallSeq: 1,
        provider: 'unknown-provider',
        usage_type: 'summarization',
        createdAt: new Date('2026-10-03T10:00:00.000Z'),
      },
    ]);
  });

  const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({ scope: tenantAScope, from, to }),
  );

  expect(result.estimatedCostUsd).toBeNull();
  expect(result.partialEstimatedCostUsd).toBe(0.25);
  expect(result.unpricedRows).toBe(3);
  expect(result.breakdowns.modelCalls).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        modelCallRunId: 'call-priced',
        modelCallSeq: 0,
        clientRequestId: 'request-priced',
        capabilityHubRunId: 'job-priced',
        provider: 'openai',
        usageType: 'message',
        moduleCode: 'agent.general',
        actionCode: 'agent.respond',
        inputTokens: 1_000,
        outputTokens: 100,
        estimatedCostUsd: 0.25,
        costBasis: 'configured_rate_estimate',
      }),
      expect.objectContaining({
        modelCallRunId: 'call-unpriced',
        modelCallSeq: 1,
        estimatedCostUsd: null,
        costBasis: 'unpriced',
      }),
      expect.objectContaining({
        modelCallRunId: 'call-missing-estimate',
        modelCallSeq: 2,
        estimatedCostUsd: null,
        costBasis: 'configured_rate_estimate',
      }),
    ]),
  );
  expect(result.breakdowns.sourceBreakdowns).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        moduleCode: 'agent.general',
        actionCode: 'agent.respond',
        estimatedCostUsd: null,
        partialEstimatedCostUsd: 0.25,
        transactionRows: 4,
        modelCalls: 2,
        operationCount: 1,
        unpricedModelCalls: 1,
      }),
      expect.objectContaining({
        moduleCode: 'other_integration',
        actionCode: 'source_not_persisted',
        estimatedCostUsd: null,
        partialEstimatedCostUsd: 0,
        transactionRows: 1,
        modelCalls: 1,
        unpricedModelCalls: 1,
      }),
    ]),
  );
  expect(
    result.breakdowns.sourceBreakdowns.reduce((sum, row) => sum + row.partialEstimatedCostUsd, 0),
  ).toBeCloseTo(result.partialEstimatedCostUsd);
  expect(result.breakdowns.modelCallJobs).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        capabilityHubRunId: 'job-priced',
        modelCallCount: 2,
        inputTokens: 1_500,
        outputTokens: 200,
        partialEstimatedCostUsd: 0.25,
        estimatedCostUsd: null,
        unpricedCalls: 1,
      }),
      expect.objectContaining({
        capabilityHubRunId: 'job-missing-estimate',
        modelCallCount: 1,
        partialEstimatedCostUsd: 0,
        estimatedCostUsd: null,
        unpricedCalls: 1,
      }),
    ]),
  );
  expect(result.breakdowns.days).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        date: '2026-10-02',
        estimatedCostUsd: 0.25,
        conversationsWithRecordedTokenUsage: 1,
        averageCostPerConversationUsd: 0.25,
      }),
      expect.objectContaining({
        date: '2026-10-03',
        estimatedCostUsd: null,
        partialEstimatedCostUsd: 0,
        conversationAttributedCostUsd: null,
        partialConversationAttributedCostUsd: 0,
        unpricedConversationRows: 2,
        averageCostPerConversationUsd: null,
      }),
    ]),
  );

  const nextPage = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({
      scope: tenantAScope,
      from,
      to,
      modelCallPage: 2,
      modelCallPageSize: 1,
    }),
  );
  expect(nextPage.breakdowns.modelCalls).toHaveLength(1);
  expect(nextPage.breakdowns.modelCalls[0]?.modelCallRunId).toBe('call-priced');
  expect(nextPage.breakdowns.modelCallsHasMore).toBe(false);
});

it('separates reused model-call run and sequence IDs by authenticated request', async () => {
  const userId = new mongoose.Types.ObjectId();
  const requests = [
    {
      clientRequestId: 'request-conversation',
      moduleCode: 'conversation',
      actionCode: 'conversation_turn',
      cost: 0.01,
    },
    {
      clientRequestId: 'request-browser',
      moduleCode: 'browser',
      actionCode: 'browser_related_turn',
      cost: 0.02,
    },
  ];
  const rows = requests.flatMap((request) => {
    const { cost, ...source } = request;
    const common = {
      tenantId: TENANT_A,
      user: userId,
      conversationId: 'reused-model-call-identity',
      capabilityHubRunId: 'reused-model-call-job',
      modelCallRunId: 'reused-model-call-run',
      modelCallSeq: 0,
      provider: 'openai',
      model: 'gpt-6.1-luna',
      usage_type: 'message',
      costBasis: 'configured_rate_estimate',
      createdAt: new Date('2026-10-04T10:00:00.000Z'),
      ...source,
    };
    return [
      {
        ...common,
        tokenType: 'prompt',
        rawAmount: -100,
        tokenValue: -200_000,
        estimatedCallCostUsd: cost,
      },
      {
        ...common,
        tokenType: 'completion',
        rawAmount: -20,
        tokenValue: -50_000,
      },
    ];
  });
  await runAsSystem(async () => Transaction.collection.insertMany(rows));

  const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({ scope: tenantAScope, from, to }),
  );

  expect(result).toMatchObject({ estimatedCostUsd: 0.03, unpricedRows: 0 });
  expect(result.breakdowns.sourceBreakdowns).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        moduleCode: 'conversation',
        estimatedCostUsd: 0.01,
        unpricedModelCalls: 0,
      }),
      expect.objectContaining({
        moduleCode: 'browser',
        estimatedCostUsd: 0.02,
        unpricedModelCalls: 0,
      }),
    ]),
  );
  expect(result.breakdowns.modelCalls).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ clientRequestId: 'request-conversation', estimatedCostUsd: 0.01 }),
      expect.objectContaining({ clientRequestId: 'request-browser', estimatedCostUsd: 0.02 }),
    ]),
  );
  expect(result.breakdowns.modelCallJobs).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        capabilityHubRunId: 'reused-model-call-job',
        modelCallCount: 2,
        partialEstimatedCostUsd: 0.03,
        unpricedCalls: 0,
      }),
    ]),
  );
});

it('counts one task round per tenant, user, and generation job rather than per model call', async () => {
  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();
  const rows = [userA, userB].flatMap((user, userIndex) => {
    const modelCallRunId = `same-round-call-${userIndex}`;
    const common = {
      tenantId: TENANT_A,
      user,
      conversationId: `round-user-${userIndex}`,
      capabilityHubRunId: 'same-generation-job',
      moduleCode: 'browser',
      actionCode: 'browser_related_turn',
      model: 'gpt-6.1-luna',
      modelCallRunId,
      modelCallSeq: 0,
      provider: 'openai',
      usage_type: 'message',
      costBasis: 'configured_rate_estimate',
      estimatedCallCostUsd: 0.05,
      createdAt: new Date('2026-10-04T10:00:00.000Z'),
    };
    return [
      {
        ...common,
        tokenType: 'prompt',
        rawAmount: -100,
        tokenValue: -200_000,
      },
      {
        ...common,
        tokenType: 'completion',
        rawAmount: -20,
        tokenValue: -50_000,
      },
    ];
  });
  await runAsSystem(async () => Transaction.collection.insertMany(rows));

  const allUsers = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({ scope: tenantAScope, from, to }),
  );
  expect(allUsers.breakdowns.sourceBreakdowns).toEqual([
    expect.objectContaining({
      moduleCode: 'browser',
      actionCode: 'browser_related_turn',
      operationCount: 2,
      modelCalls: 2,
      transactionRows: 4,
      transactionRowsWithoutOperationId: 0,
      inputTokens: 200,
      outputTokens: 40,
      estimatedCostUsd: 0.1,
    }),
  ]);
  expect(allUsers.breakdowns.workloadRounds).toEqual([
    expect.objectContaining({
      workType: 'browser',
      taskRounds: 2,
      estimatedCostUsd: 0.1,
      inputTokens: 200,
      outputTokens: 40,
      unpricedModelCalls: 0,
    }),
  ]);

  for (const user of [userA, userB]) {
    const perUser = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
      methods.getUsageMetrics({
        scope: tenantAScope,
        from,
        to,
        userId: user.toString(),
      }),
    );
    expect(perUser.breakdowns.sourceBreakdowns).toEqual([
      expect.objectContaining({
        operationCount: 1,
        modelCalls: 1,
        transactionRows: 2,
        estimatedCostUsd: 0.05,
      }),
    ]);
    expect(perUser.breakdowns.workloadRounds).toEqual([
      expect.objectContaining({
        workType: 'browser',
        taskRounds: 1,
        estimatedCostUsd: 0.05,
        inputTokens: 100,
        outputTokens: 20,
      }),
    ]);
  }
});

it('attributes mixed-target generation cost by model-call source while keeping its task round mixed', async () => {
  const user = new mongoose.Types.ObjectId();
  await runAsSystem(async () =>
    Transaction.collection.insertMany(
      [
        ['call-email', 'email', 'email_related_turn', 0.03],
        ['call-browser', 'browser', 'browser_related_turn', 0.07],
      ].flatMap(([modelCallRunId, moduleCode, actionCode, estimatedCallCostUsd], index) => {
        const common = {
          tenantId: TENANT_A,
          user,
          conversationId: 'mixed-task-round',
          capabilityHubRunId: 'mixed-generation-job',
          modelCallRunId,
          modelCallSeq: index,
          moduleCode,
          actionCode,
          costBasis: 'configured_rate_estimate',
          estimatedCallCostUsd,
          createdAt: new Date('2026-10-04T11:00:00.000Z'),
        };
        return [
          {
            ...common,
            tokenType: 'prompt',
            rawAmount: -10,
            tokenValue: -100,
          },
          {
            ...common,
            tokenType: 'completion',
            rawAmount: -5,
            tokenValue: -50,
          },
        ];
      }),
    ),
  );
  await runAsSystem(async () =>
    mongoose.connection.db
      ?.collection<BrowserPayloadUsageRecord & { _id: string }>('browser_payload_usage')
      .insertMany([
        {
          _id: 'browser-event-same-run',
          eventId: 'browser-event-same-run',
          tenantId: TENANT_A,
          userId: user.toString(),
          capabilityHubRunId: 'mixed-generation-job',
          serverName: 'leaf-browser',
          toolName: 'Leaf_Browser_Session',
          metadataStatus: 'present',
          outcome: 'success',
          recordedAt: new Date('2026-10-04T11:00:05.000Z'),
        },
        {
          _id: 'browser-event-wrong-tenant',
          eventId: 'browser-event-wrong-tenant',
          tenantId: TENANT_B,
          userId: user.toString(),
          capabilityHubRunId: 'mixed-generation-job',
          serverName: 'leaf-browser',
          toolName: 'Leaf_Browser_Session',
          metadataStatus: 'present',
          outcome: 'success',
          recordedAt: new Date('2026-10-04T11:00:05.000Z'),
        },
      ]),
  );

  const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({ scope: tenantAScope, from, to }),
  );
  expect(result.breakdowns.sourceBreakdowns).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        moduleCode: 'email',
        actionCode: 'email_related_turn',
        operationCount: 1,
        modelCalls: 1,
        transactionRows: 2,
        inputTokens: 10,
        outputTokens: 5,
        estimatedCostUsd: 0.03,
      }),
      expect.objectContaining({
        moduleCode: 'browser',
        actionCode: 'browser_related_turn',
        operationCount: 1,
        modelCalls: 1,
        transactionRows: 2,
        inputTokens: 10,
        outputTokens: 5,
        estimatedCostUsd: 0.07,
      }),
    ]),
  );
  expect(result.breakdowns.workloadRounds).toEqual([
    expect.objectContaining({
      workType: 'mixed_work',
      taskRounds: 1,
      browserInvolvedRounds: 1,
      estimatedCostUsd: 0.1,
      inputTokens: 20,
      outputTokens: 10,
    }),
  ]);
});

it('inherits a saved source across legacy rows in one model call without losing its cost', async () => {
  const user = new mongoose.Types.ObjectId();
  await runAsSystem(async () =>
    Transaction.collection.insertMany([
      {
        tenantId: TENANT_A,
        user,
        conversationId: 'legacy-source-pair',
        capabilityHubRunId: 'legacy-source-job',
        modelCallRunId: 'legacy-source-call',
        modelCallSeq: 0,
        moduleCode: 'email',
        actionCode: 'email.search',
        costBasis: 'configured_rate_estimate',
        estimatedCallCostUsd: 0.05,
        context: 'message',
        capabilityId: 'email.search',
        tokenType: 'prompt',
        rawAmount: -10,
        tokenValue: -100,
        createdAt: new Date('2026-10-04T13:00:00.000Z'),
      },
      {
        tenantId: TENANT_A,
        user,
        conversationId: 'legacy-source-pair',
        capabilityHubRunId: 'legacy-source-job',
        modelCallRunId: 'legacy-source-call',
        modelCallSeq: 0,
        moduleCode: 'unclassified',
        actionCode: 'unclassified',
        costBasis: 'configured_rate_estimate',
        estimatedCallCostUsd: 0.05,
        context: 'incomplete',
        tokenType: 'completion',
        rawAmount: -5,
        tokenValue: -50,
        createdAt: new Date('2026-10-04T13:00:00.000Z'),
      },
    ]),
  );

  const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({ scope: tenantAScope, from, to }),
  );

  expect(result.estimatedCostUsd).toBeCloseTo(0.05);
  expect(result.breakdowns.sourceBreakdowns).toEqual([
    expect.objectContaining({
      moduleCode: 'email',
      actionCode: 'email.search',
      modelCalls: 1,
      estimatedCostUsd: 0.05,
      unpricedModelCalls: 0,
    }),
  ]);
  expect(result.breakdowns.workloadRounds).toEqual([
    expect.objectContaining({ workType: 'email', estimatedCostUsd: 0.05 }),
  ]);
});

it('recovers module classification from the persisted capability ID when source fields are missing', async () => {
  const user = new mongoose.Types.ObjectId();
  await runAsSystem(async () =>
    Transaction.collection.insertMany(
      (['prompt', 'completion'] as const).map((tokenType) => ({
        tenantId: TENANT_A,
        user,
        conversationId: 'capability-source-recovery',
        capabilityHubRunId: 'capability-source-recovery-job',
        modelCallRunId: 'capability-source-recovery-call',
        modelCallSeq: 0,
        moduleCode: 'other_integration',
        actionCode: 'source_not_persisted',
        costBasis: 'configured_rate_estimate',
        estimatedCallCostUsd: 0.04,
        context: 'message',
        capabilityId: 'rc.browser.page.navigate',
        tokenType,
        rawAmount: -10,
        tokenValue: -100,
        createdAt: new Date('2026-10-04T13:00:00.000Z'),
      })),
    ),
  );

  const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({ scope: tenantAScope, from, to }),
  );

  expect(result.estimatedCostUsd).toBeCloseTo(0.04);
  expect(result.breakdowns.sourceBreakdowns).toEqual([
    expect.objectContaining({
      moduleCode: 'browser',
      actionCode: 'browser_related_turn',
      modelCalls: 1,
      estimatedCostUsd: 0.04,
      unpricedModelCalls: 0,
    }),
  ]);
});

it('assigns every priced call to a named source and includes calls without a Hub run in categories', async () => {
  const user = new mongoose.Types.ObjectId();
  const transactionPair = (options: {
    runId: string;
    jobId?: string;
    moduleCode?: string;
    actionCode?: string;
    cost: number;
  }) =>
    (['prompt', 'completion'] as const).map((tokenType, index) => ({
      tenantId: TENANT_A,
      user,
      conversationId: 'fully-categorized-rounds',
      ...(options.jobId != null && { capabilityHubRunId: options.jobId }),
      modelCallRunId: options.runId,
      modelCallSeq: 0,
      ...(options.moduleCode != null && { moduleCode: options.moduleCode }),
      ...(options.actionCode != null && { actionCode: options.actionCode }),
      costBasis: 'configured_rate_estimate',
      estimatedCallCostUsd: options.cost,
      tokenType,
      rawAmount: index === 0 ? -10 : -5,
      tokenValue: index === 0 ? -100 : -50,
      createdAt: new Date('2026-10-04T14:00:00.000Z'),
    }));

  await runAsSystem(async () =>
    Transaction.collection.insertMany([
      ...transactionPair({
        runId: 'source-known-call',
        jobId: 'source-known-hub-run',
        moduleCode: 'email',
        actionCode: 'email.search',
        cost: 0.02,
      }),
      ...transactionPair({
        runId: 'source-inferred-call',
        jobId: 'source-known-hub-run',
        cost: 0.03,
      }),
      ...transactionPair({ runId: 'source-default-conversation-call', cost: 0.01 }),
      ...transactionPair({
        runId: 'source-dynamic-leaf-call',
        moduleCode: 'leaf_custom_facilities_1234abcd',
        actionCode: 'leaf_related_turn',
        cost: 0.01,
      }),
      ...transactionPair({
        runId: 'source-dynamic-mcp-call',
        moduleCode: 'mcp_mail_server_1234abcd',
        actionCode: 'tool_search_messages_1234abcd',
        cost: 0.01,
      }),
    ]),
  );

  const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({ scope: tenantAScope, from, to }),
  );

  expect(result.partialEstimatedCostUsd).toBeCloseTo(0.08);
  expect(
    result.breakdowns.sourceBreakdowns.reduce((sum, row) => sum + row.partialEstimatedCostUsd, 0),
  ).toBeCloseTo(result.partialEstimatedCostUsd);
  expect(
    result.breakdowns.workloadRounds.reduce((sum, row) => sum + row.partialEstimatedCostUsd, 0),
  ).toBeCloseTo(result.partialEstimatedCostUsd);
  expect(result.breakdowns.sourceBreakdowns).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ moduleCode: 'email', partialEstimatedCostUsd: 0.05 }),
      expect.objectContaining({ moduleCode: 'other_integration', partialEstimatedCostUsd: 0.01 }),
      expect.objectContaining({
        moduleCode: 'leaf_custom_facilities_1234abcd',
        partialEstimatedCostUsd: 0.01,
      }),
      expect.objectContaining({
        moduleCode: 'mcp_mail_server_1234abcd',
        partialEstimatedCostUsd: 0.01,
      }),
    ]),
  );
  expect(result.breakdowns.sourceBreakdowns).not.toEqual(
    expect.arrayContaining([expect.objectContaining({ moduleCode: 'legacy_usage' })]),
  );
  expect(result.breakdowns.workloadRounds).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ workType: 'email', taskRounds: 1, partialEstimatedCostUsd: 0.05 }),
      expect.objectContaining({
        workType: 'source_not_recorded',
        taskRounds: 1,
        partialEstimatedCostUsd: 0.01,
      }),
      expect.objectContaining({
        workType: 'other_leaf',
        taskRounds: 1,
        partialEstimatedCostUsd: 0.01,
      }),
      expect.objectContaining({ workType: 'mcp', taskRounds: 1, partialEstimatedCostUsd: 0.01 }),
    ]),
  );
});

it('keeps known module cost classified when the Hub task-run link is missing', async () => {
  const user = new mongoose.Types.ObjectId();
  await runAsSystem(async () =>
    Transaction.collection.insertMany(
      (['prompt', 'completion'] as const).map((tokenType, index) => ({
        tenantId: TENANT_A,
        user,
        conversationId: 'email-without-hub-run',
        modelCallRunId: 'email-call-without-hub-run',
        modelCallSeq: 0,
        moduleCode: 'email',
        actionCode: 'email.search',
        costBasis: 'configured_rate_estimate',
        estimatedCallCostUsd: 0.04,
        tokenType,
        rawAmount: index === 0 ? -12 : -4,
        tokenValue: index === 0 ? -120 : -40,
        createdAt: new Date('2026-10-04T12:00:00.000Z'),
      })),
    ),
  );

  const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({ scope: tenantAScope, from, to }),
  );

  expect(result.breakdowns.sourceBreakdowns).toEqual([
    expect.objectContaining({
      moduleCode: 'email',
      actionCode: 'email.search',
      operationCount: 0,
      modelCalls: 1,
      transactionRows: 2,
      transactionRowsWithoutOperationId: 2,
      estimatedCostUsd: 0.04,
    }),
  ]);
});

it('counts Browser activity for an in-range task when its event is recorded after the UTC cutoff', async () => {
  const user = new mongoose.Types.ObjectId();
  const capabilityHubRunId = 'utc-boundary-browser-run';
  const taskCreatedAt = new Date('2026-10-04T23:59:59.900Z');
  const eventRecordedAt = new Date('2026-10-05T00:00:00.100Z');

  await runAsSystem(async () =>
    Transaction.collection.insertMany(
      (['prompt', 'completion'] as const).map((tokenType, index) => ({
        tenantId: TENANT_A,
        user,
        conversationId: 'utc-boundary-task-round',
        capabilityHubRunId,
        modelCallRunId: 'utc-boundary-model-call',
        modelCallSeq: 0,
        moduleCode: 'browser',
        actionCode: 'browser_related_turn',
        costBasis: 'configured_rate_estimate',
        estimatedCallCostUsd: 0.02,
        tokenType,
        rawAmount: index === 0 ? -10 : -5,
        tokenValue: index === 0 ? -100 : -20,
        createdAt: taskCreatedAt,
      })),
    ),
  );

  await runAsSystem(async () =>
    mongoose.connection.db
      ?.collection<BrowserPayloadUsageRecord & { _id: string }>('browser_payload_usage')
      .insertOne({
        _id: 'utc-boundary-browser-event',
        eventId: 'utc-boundary-browser-event',
        tenantId: TENANT_A,
        userId: user.toString(),
        capabilityHubRunId,
        serverName: 'leaf-browser',
        toolName: 'Leaf_Browser_Session',
        metadataStatus: 'present',
        outcome: 'success',
        recordedAt: eventRecordedAt,
      }),
  );

  const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({
      scope: tenantAScope,
      from: new Date('2026-10-04T00:00:00.000Z'),
      to: new Date('2026-10-05T00:00:00.000Z'),
    }),
  );

  expect(taskCreatedAt.getTime()).toBeLessThan(new Date('2026-10-05T00:00:00.000Z').getTime());
  expect(eventRecordedAt.getTime()).toBeGreaterThanOrEqual(
    new Date('2026-10-05T00:00:00.000Z').getTime(),
  );
  expect(result.breakdowns.workloadRounds).toEqual([
    expect.objectContaining({
      workType: 'browser',
      taskRounds: 1,
      browserInvolvedRounds: 1,
      inputTokens: 10,
      outputTokens: 5,
    }),
  ]);
});

it('keeps a task round in one broad category when action codes differ', async () => {
  const user = new mongoose.Types.ObjectId();
  await runAsSystem(async () =>
    Transaction.collection.insertMany(
      [
        ['email-search-call', 'email.search', 0.03],
        ['email-read-call', 'email.read', 0.02],
      ].flatMap(([modelCallRunId, actionCode, estimatedCallCostUsd], index) => {
        const common = {
          tenantId: TENANT_A,
          user,
          conversationId: 'email-task-round',
          capabilityHubRunId: 'email-generation-job',
          modelCallRunId,
          modelCallSeq: index,
          moduleCode: 'email',
          actionCode,
          costBasis: 'configured_rate_estimate',
          estimatedCallCostUsd,
          createdAt: new Date('2026-10-04T11:30:00.000Z'),
        };
        return [
          { ...common, tokenType: 'prompt', rawAmount: -10, tokenValue: -100 },
          {
            ...common,
            tokenType: 'completion',
            rawAmount: -5,
            tokenValue: -50,
          },
        ];
      }),
    ),
  );

  const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({ scope: tenantAScope, from, to }),
  );
  expect(result.breakdowns.sourceBreakdowns).toEqual([
    expect.objectContaining({
      moduleCode: 'email',
      actionCode: 'workload_related_turn',
      operationCount: 1,
      modelCalls: 2,
      transactionRows: 4,
      estimatedCostUsd: 0.05,
    }),
  ]);
  expect(result.breakdowns.workloadRounds).toEqual([
    expect.objectContaining({
      workType: 'email',
      taskRounds: 1,
      estimatedCostUsd: 0.05,
      inputTokens: 20,
      outputTokens: 10,
    }),
  ]);
});

it('attributes source cost per module while keeping task-round lineage intact', async () => {
  const parentUser = new mongoose.Types.ObjectId();
  const backgroundUser = new mongoose.Types.ObjectId();
  const callRows = ({
    user,
    capabilityHubRunId,
    modelCallRunId,
    moduleCode,
    actionCode,
    cost,
  }: {
    user: mongoose.Types.ObjectId;
    capabilityHubRunId: string;
    modelCallRunId: string;
    moduleCode: string;
    actionCode: string;
    cost: number;
  }) => {
    const common = {
      tenantId: TENANT_A,
      user,
      conversationId: `conversation-${user.toString()}`,
      capabilityHubRunId,
      modelCallRunId,
      modelCallSeq: 0,
      moduleCode,
      actionCode,
      costBasis: 'configured_rate_estimate',
      estimatedCallCostUsd: cost,
      createdAt: new Date('2026-10-04T12:00:00.000Z'),
    };
    return [
      { ...common, tokenType: 'prompt', rawAmount: -10, tokenValue: -100 },
      { ...common, tokenType: 'completion', rawAmount: -5, tokenValue: -50 },
    ];
  };

  await runAsSystem(async () =>
    Transaction.collection.insertMany([
      ...callRows({
        user: parentUser,
        capabilityHubRunId: 'parent-task',
        modelCallRunId: 'email-call',
        moduleCode: 'email',
        actionCode: 'email_related_turn',
        cost: 0.03,
      }),
      ...callRows({
        user: parentUser,
        capabilityHubRunId: 'parent-task',
        modelCallRunId: 'subagent-call',
        moduleCode: 'agent',
        actionCode: 'subagent',
        cost: 0.07,
      }),
      ...callRows({
        user: backgroundUser,
        capabilityHubRunId: 'standalone-background-task',
        modelCallRunId: 'background-call',
        moduleCode: 'agent',
        actionCode: 'subagent',
        cost: 0.05,
      }),
    ]),
  );

  const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({ scope: tenantAScope, from, to }),
  );
  expect(result.breakdowns.sourceBreakdowns).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        moduleCode: 'email',
        actionCode: 'email_related_turn',
        operationCount: 1,
        modelCalls: 1,
        estimatedCostUsd: 0.03,
      }),
      expect.objectContaining({
        moduleCode: 'agent',
        actionCode: 'subagent',
        operationCount: 2,
        modelCalls: 2,
        estimatedCostUsd: 0.12000000000000001,
      }),
    ]),
  );
  expect(result.breakdowns.workloadRounds).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        workType: 'email',
        taskRounds: 1,
        estimatedCostUsd: 0.1,
      }),
      expect.objectContaining({
        workType: 'background_ai',
        taskRounds: 1,
        estimatedCostUsd: 0.05,
      }),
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
      groupId: 'project-a',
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

  await tenantStorage.run({ tenantId: TENANT_A }, async () => {
    await Transaction.create({
      user: userId,
      conversationId: 'legacy-untrusted-group-conversation',
      tokenType: 'prompt',
      model: 'gpt-6-luna',
      groupId: 'legacy-untrusted-group',
      rawAmount: -50,
      tokenValue: -500_000,
      createdAt: new Date('2026-10-05T10:00:00.000Z'),
    });
  });

  const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({ scope: tenantAScope, from, to }),
  );

  expect(result.breakdowns.groups).toEqual([
    expect.objectContaining({
      groupId: 'project-a',
      estimatedCostUsd: 1,
      transactionRows: 1,
    }),
  ]);
  expect(result.breakdowns.multiGroupScope).toMatchObject({
    estimatedCostUsd: 2,
    transactionRows: 1,
  });
  expect(result.breakdowns.unattributed).toMatchObject({
    estimatedCostUsd: 3.5,
    transactionRows: 2,
  });
  expect(result.estimatedCostUsd).toBe(6.5);

  const filtered = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({
      scope: tenantAScope,
      from,
      to,
      groupId: 'project-a',
    }),
  );
  expect(filtered.estimatedCostUsd).toBe(1);
  expect(filtered.activity).toEqual({
    usersWithRecordedTokenUsage: 1,
    conversationsWithRecordedTokenUsage: 1,
  });
  expect(filtered.breakdowns.groups).toEqual([
    expect.objectContaining({ groupId: 'project-a', estimatedCostUsd: 1 }),
  ]);
  expect(filtered.breakdowns.multiGroupScope.transactionRows).toBe(0);
  expect(filtered.breakdowns.unattributed.transactionRows).toBe(0);
});

it('runs only the model-call facet for a selected job detail page', async () => {
  const userId = new mongoose.Types.ObjectId();
  await tenantStorage.run({ tenantId: TENANT_A }, async () => {
    await Transaction.create({
      user: userId,
      conversationId: 'detail-conversation',
      capabilityHubRunId: 'detail-job',
      modelCallRunId: 'provider-run',
      modelCallSeq: 3,
      provider: 'openai',
      usage_type: 'title',
      tokenType: 'prompt',
      model: 'gpt-6-luna',
      rawAmount: -12,
      tokenValue: -1200,
      costBasis: 'configured_rate_estimate',
      estimatedCallCostUsd: 0.0012,
      createdAt: new Date('2026-10-02T10:00:00.000Z'),
    });
  });

  const aggregateSpy = jest.spyOn(Transaction, 'aggregate');
  try {
    const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
      methods.getUsageMetrics({
        scope: tenantAScope,
        from,
        to,
        capabilityHubRunId: 'detail-job',
        view: 'model_calls',
      }),
    );

    expect(result).toMatchObject({
      view: 'model_calls',
      transactionRows: 0,
      breakdowns: {
        modelCalls: [
          expect.objectContaining({
            modelCallRunId: 'provider-run',
            modelCallSeq: 3,
            provider: 'openai',
            usageType: 'title',
            estimatedCostUsd: 0.0012,
          }),
        ],
      },
    });
    const pipeline = aggregateSpy.mock.calls[0]?.[0] as unknown as Array<Record<string, unknown>>;
    const facetStage = pipeline.find((stage) => stage.$facet != null);
    const facets = facetStage?.$facet as Record<string, unknown>;
    expect(Object.keys(facets)).toEqual(['modelCalls', 'toolCallMessageRefs']);
    expect(pipeline.some((stage) => stage.$lookup != null)).toBe(true);
    expect(pipeline[1]?.$set).not.toHaveProperty('__day');
    expect(pipeline.some((stage) => stage.$setWindowFields != null)).toBe(true);
  } finally {
    aggregateSpy.mockRestore();
  }
});

it('reports persisted top-level tool actions for one job without exposing arguments or results', async () => {
  const userId = new mongoose.Types.ObjectId();
  const createdAt = new Date('2026-10-02T10:00:00.000Z');
  await tenantStorage.run({ tenantId: TENANT_A }, async () => {
    await Message.create({
      messageId: 'detail-assistant-message',
      conversationId: 'detail-conversation',
      user: userId.toString(),
      isCreatedByUser: false,
      createdAt,
      content: [
        {
          type: 'tool_call',
          tool_call: {
            id: 'tool-call-1',
            name: 'onlyoffice_edit',
            mcpServerName: 'Next Office',
            args: 'private arguments',
            output: 'private tool output',
            runStepStatus: 'completed',
            runStepDurationMs: 418,
          },
        },
      ],
    });
    await Transaction.create({
      user: userId,
      conversationId: 'detail-conversation',
      messageId: 'detail-assistant-message',
      capabilityHubRunId: 'detail-job-with-tools',
      modelCallRunId: 'provider-run-with-tools',
      modelCallSeq: 0,
      tokenType: 'prompt',
      model: 'gpt-6-luna',
      rawAmount: -12,
      tokenValue: -1200,
      costBasis: 'configured_rate_estimate',
      estimatedCallCostUsd: 0.0012,
      createdAt,
    });
  });
  await tenantStorage.run({ tenantId: TENANT_B }, async () => {
    await Message.create({
      messageId: 'detail-assistant-message',
      conversationId: 'detail-conversation',
      user: userId.toString(),
      isCreatedByUser: false,
      content: [
        {
          type: 'tool_call',
          tool_call: {
            id: 'foreign-call',
            name: 'other-tenant-tool',
            runStepStatus: 'failed',
          },
        },
      ],
    });
  });

  const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({
      scope: tenantAScope,
      from,
      to,
      capabilityHubRunId: 'detail-job-with-tools',
      view: 'model_calls',
    }),
  );

  expect(result.breakdowns.toolCalls).toEqual([
    {
      messageId: 'detail-assistant-message',
      toolCallId: 'tool-call-1',
      name: 'onlyoffice_edit',
      mcpServerName: 'Next Office',
      status: 'completed',
      durationMs: 418,
      createdAt: createdAt.toISOString(),
    },
  ]);
  expect(JSON.stringify(result.breakdowns.toolCalls)).not.toContain('private arguments');
  expect(JSON.stringify(result.breakdowns.toolCalls)).not.toContain('private tool output');
  expect(JSON.stringify(result.breakdowns.toolCalls)).not.toContain('other-tenant-tool');
  expect(result.breakdowns.toolCallsHasMore).toBe(false);
});

it('recovers a missing historical module from its exact generation tool-call ID', async () => {
  const userId = new mongoose.Types.ObjectId();
  const createdAt = new Date('2026-10-02T10:00:00.000Z');
  await tenantStorage.run({ tenantId: TENANT_A }, async () => {
    await Message.create({
      messageId: 'legacy-source-assistant-message',
      conversationId: 'legacy-source-conversation',
      user: userId.toString(),
      isCreatedByUser: false,
      createdAt,
      content: [
        {
          type: 'tool_call',
          tool_call: {
            id: 'legacy-source-tool-call',
            name: 'leaf_private_email_search',
            runStepStatus: 'completed',
          },
        },
      ],
    });
    await Transaction.create({
      user: userId,
      conversationId: 'legacy-source-conversation',
      messageId: 'legacy-source-assistant-message',
      capabilityHubRunId: 'legacy-source-job',
      modelCallRunId: 'legacy-source-provider-run',
      modelCallSeq: 0,
      modelCallToolCallIds: ['legacy-source-tool-call'],
      tokenType: 'prompt',
      model: 'gpt-6-luna',
      rawAmount: -12,
      tokenValue: -1200,
      costBasis: 'configured_rate_estimate',
      estimatedCallCostUsd: 0.0012,
      createdAt,
    });
    expect(Transaction.schema.path('modelCallToolCallIds')).toBeDefined();
    await expect(
      Transaction.findOne({ modelCallRunId: 'legacy-source-provider-run' }).lean(),
    ).resolves.toMatchObject({ modelCallToolCallIds: ['legacy-source-tool-call'] });
  });

  const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({
      scope: tenantAScope,
      from,
      to,
      capabilityHubRunId: 'legacy-source-job',
      view: 'model_calls',
    }),
  );

  expect(result.breakdowns.toolCalls).toEqual([
    expect.objectContaining({
      messageId: 'legacy-source-assistant-message',
      toolCallId: 'legacy-source-tool-call',
      name: 'leaf_private_email_search',
      status: 'completed',
    }),
  ]);
  expect(result.breakdowns.modelCalls).toEqual([
    expect.objectContaining({
      moduleCode: 'email',
      actionCode: 'email_related_turn',
      modelCallToolCallIds: ['legacy-source-tool-call'],
      matchedToolCallIds: ['legacy-source-tool-call'],
      toolCallAttributionStatus: 'matched',
    }),
  ]);
});

it('keeps historical module unresolved when an exact tool-call ID cannot be fully matched', async () => {
  const userId = new mongoose.Types.ObjectId();
  const createdAt = new Date('2026-10-02T10:00:00.000Z');
  await tenantStorage.run({ tenantId: TENANT_A }, async () => {
    await Message.create({
      messageId: 'partial-source-assistant-message',
      conversationId: 'partial-source-conversation',
      user: userId.toString(),
      isCreatedByUser: false,
      createdAt,
      content: [
        {
          type: 'tool_call',
          tool_call: {
            id: 'partial-source-known-tool',
            name: 'leaf_private_email_search',
            runStepStatus: 'completed',
          },
        },
      ],
    });
    await Transaction.create({
      user: userId,
      conversationId: 'partial-source-conversation',
      messageId: 'partial-source-assistant-message',
      modelCallRunId: 'partial-source-provider-run',
      modelCallSeq: 0,
      modelCallToolCallIds: ['partial-source-known-tool', 'missing-tool-id'],
      tokenType: 'prompt',
      model: 'gpt-6-luna',
      rawAmount: -12,
      tokenValue: -1200,
      costBasis: 'configured_rate_estimate',
      estimatedCallCostUsd: 0.0012,
      createdAt,
    });
  });

  const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({
      scope: tenantAScope,
      from,
      to,
      sourceModuleCode: 'other_integration',
      sourceActionCode: 'source_not_persisted',
      view: 'model_calls',
    }),
  );

  expect(result.breakdowns.modelCalls).toEqual([
    expect.objectContaining({
      moduleCode: 'other_integration',
      actionCode: 'source_not_persisted',
      toolCallAttributionStatus: 'partially_matched',
    }),
  ]);
});

it('does not treat duplicate matched IDs as a complete source match', async () => {
  const userId = new mongoose.Types.ObjectId();
  const createdAt = new Date('2026-10-02T10:00:00.000Z');
  await tenantStorage.run({ tenantId: TENANT_A }, async () => {
    await Message.create({
      messageId: 'duplicate-source-assistant-message',
      conversationId: 'duplicate-source-conversation',
      user: userId.toString(),
      isCreatedByUser: false,
      createdAt,
      content: [
        {
          type: 'tool_call',
          tool_call: {
            id: 'duplicate-source-tool-a',
            name: 'leaf_private_email_search',
            runStepStatus: 'completed',
          },
        },
        {
          type: 'tool_call',
          tool_call: {
            id: 'duplicate-source-tool-a',
            name: 'leaf_private_email_search',
            runStepStatus: 'completed',
          },
        },
      ],
    });
    await Transaction.create({
      user: userId,
      conversationId: 'duplicate-source-conversation',
      messageId: 'duplicate-source-assistant-message',
      modelCallRunId: 'duplicate-source-provider-run',
      modelCallSeq: 0,
      modelCallToolCallIds: ['duplicate-source-tool-a', 'duplicate-source-tool-b'],
      tokenType: 'prompt',
      model: 'gpt-6-luna',
      rawAmount: -12,
      tokenValue: -1200,
      costBasis: 'configured_rate_estimate',
      estimatedCallCostUsd: 0.0012,
      createdAt,
    });
  });

  const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({
      scope: tenantAScope,
      from,
      to,
      sourceModuleCode: 'other_integration',
      sourceActionCode: 'source_not_persisted',
      view: 'model_calls',
    }),
  );

  expect(result.breakdowns.modelCalls).toEqual([
    expect.objectContaining({
      moduleCode: 'other_integration',
      actionCode: 'source_not_persisted',
      toolCallAttributionStatus: 'conflict',
    }),
  ]);
});

it.each(['failed', 'cancelled', 'in_progress', undefined] as const)(
  'does not recover historical module from a tool call with run-step status %s',
  async (runStepStatus) => {
    const userId = new mongoose.Types.ObjectId();
    const createdAt = new Date('2026-10-02T10:00:00.000Z');
    await tenantStorage.run({ tenantId: TENANT_A }, async () => {
      await Message.create({
        messageId: 'non-completed-source-assistant-message',
        conversationId: 'non-completed-source-conversation',
        user: userId.toString(),
        isCreatedByUser: false,
        createdAt,
        content: [
          {
            type: 'tool_call',
            tool_call: {
              id: 'non-completed-source-tool-call',
              name: 'leaf_private_email_search',
              ...(runStepStatus != null && { runStepStatus }),
            },
          },
        ],
      });
      await Transaction.create({
        user: userId,
        conversationId: 'non-completed-source-conversation',
        messageId: 'non-completed-source-assistant-message',
        modelCallRunId: 'non-completed-source-provider-run',
        modelCallSeq: 0,
        modelCallToolCallIds: ['non-completed-source-tool-call'],
        tokenType: 'prompt',
        model: 'gpt-6-luna',
        rawAmount: -12,
        tokenValue: -1200,
        costBasis: 'configured_rate_estimate',
        estimatedCallCostUsd: 0.0012,
        createdAt,
      });
    });

    const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
      methods.getUsageMetrics({
        scope: tenantAScope,
        from,
        to,
        sourceModuleCode: 'other_integration',
        sourceActionCode: 'source_not_persisted',
        view: 'model_calls',
      }),
    );

    expect(result.breakdowns.modelCalls).toEqual([
      expect.objectContaining({
        moduleCode: 'other_integration',
        actionCode: 'source_not_persisted',
        toolCallAttributionStatus: 'matched',
      }),
    ]);
  },
);

it('matches tool-call IDs per generation when several generations share one assistant message', async () => {
  const userId = new mongoose.Types.ObjectId();
  const createdAt = new Date('2026-10-02T10:00:00.000Z');
  const messageId = 'multi-generation-assistant-message';
  const conversationId = 'multi-generation-conversation';
  const capabilityHubRunId = 'multi-generation-job';
  const modelCallRunId = 'multi-generation-provider-run';

  await tenantStorage.run({ tenantId: TENANT_A }, async () => {
    await Message.create({
      messageId,
      conversationId,
      user: userId.toString(),
      isCreatedByUser: false,
      createdAt,
      content: [
        ...['generation-a-tool', 'generation-b-tool', 'conflict-tool-a', 'conflict-tool-b'].map(
          (id) => ({
            type: 'tool_call' as const,
            tool_call: {
              id,
              name: 'leaf_search_work_categories',
              runStepStatus: 'completed',
            },
          }),
        ),
      ],
    });

    const makeRows = (seq: number, toolCallIds: string[], rowCreatedAt: Date) =>
      (['prompt', 'completion'] as const).map((tokenType) => ({
        user: userId,
        conversationId,
        messageId,
        capabilityHubRunId,
        modelCallRunId,
        modelCallSeq: seq,
        modelCallToolCallIds: toolCallIds,
        moduleCode: 'work_categories',
        actionCode: 'category_search',
        tokenType,
        model: 'gpt-6-luna',
        rawAmount: tokenType === 'prompt' ? -12 : -3,
        tokenValue: tokenType === 'prompt' ? -1200 : -300,
        costBasis: 'configured_rate_estimate',
        estimatedCallCostUsd: 0.0015,
        createdAt: rowCreatedAt,
      }));

    await Transaction.create([
      ...makeRows(0, ['generation-a-tool'], createdAt),
      ...makeRows(1, ['generation-b-tool'], new Date(createdAt.getTime() + 1000)),
      makeRows(2, ['conflict-tool-a'], new Date(createdAt.getTime() + 2000))[0],
      makeRows(2, ['conflict-tool-b'], new Date(createdAt.getTime() + 2000))[1],
    ]);
  });

  const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({
      scope: tenantAScope,
      from,
      to,
      capabilityHubRunId,
      view: 'model_calls',
    }),
  );

  const callsBySeq = new Map(result.breakdowns.modelCalls.map((call) => [call.modelCallSeq, call]));
  expect(callsBySeq.get(0)).toMatchObject({
    modelCallToolCallIds: ['generation-a-tool'],
    matchedToolCallIds: ['generation-a-tool'],
    toolCallAttributionStatus: 'matched',
  });
  expect(callsBySeq.get(1)).toMatchObject({
    modelCallToolCallIds: ['generation-b-tool'],
    matchedToolCallIds: ['generation-b-tool'],
    toolCallAttributionStatus: 'matched',
  });
  expect(callsBySeq.get(2)).toMatchObject({
    modelCallToolCallIds: null,
    matchedToolCallIds: [],
    toolCallAttributionStatus: 'conflict',
  });
});

it('runs only the model-call-job facet for a selected job-list page', async () => {
  const userId = new mongoose.Types.ObjectId();
  await tenantStorage.run({ tenantId: TENANT_A }, async () => {
    await Transaction.create({
      user: userId,
      conversationId: 'job-page-conversation',
      capabilityHubRunId: 'job-page-run',
      modelCallRunId: 'provider-run',
      modelCallSeq: 1,
      tokenType: 'prompt',
      model: 'gpt-6-luna',
      rawAmount: -12,
      tokenValue: -1200,
      costBasis: 'configured_rate_estimate',
      estimatedCallCostUsd: 0.0012,
      createdAt: new Date('2026-10-02T10:00:00.000Z'),
    });
  });

  const aggregateSpy = jest.spyOn(Transaction, 'aggregate');
  try {
    const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
      methods.getUsageMetrics({
        scope: tenantAScope,
        from,
        to,
        view: 'model_call_jobs',
        modelCallJobsPage: 1,
      }),
    );

    expect(result).toMatchObject({
      view: 'model_call_jobs',
      breakdowns: {
        modelCallJobsPage: 1,
        modelCallJobs: [],
        modelCallJobsHasMore: false,
      },
    });
    const pipeline = aggregateSpy.mock.calls[0]?.[0] as unknown as Array<Record<string, unknown>>;
    const facetStage = pipeline.find((stage) => stage.$facet != null);
    const facets = facetStage?.$facet as Record<string, unknown>;
    expect(Object.keys(facets)).toEqual(['modelCallJobs']);
    expect(pipeline[1]?.$set).not.toHaveProperty('__day');
    expect(pipeline.some((stage) => stage.$setWindowFields != null)).toBe(true);
  } finally {
    aggregateSpy.mockRestore();
  }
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

it('reports per-operation averages as unavailable when any attributed operation is unpriced', async () => {
  const userId = new mongoose.Types.ObjectId();
  await tenantStorage.run({ tenantId: TENANT_A }, async () => {
    await Transaction.create([
      {
        user: userId,
        conversationId: 'capability-conversation',
        tokenType: 'prompt',
        model: 'gpt-6-luna',
        capabilityId: 'document.read',
        capabilityExecutionId: 'execution-a',
        operationId: 'operation-priced',
        subjectType: 'document',
        subjectId: 'document-a',
        rawAmount: -100,
        tokenValue: -1_000_000,
        createdAt: new Date('2026-10-02T10:00:00.000Z'),
      },
      {
        user: userId,
        conversationId: 'capability-conversation',
        tokenType: 'prompt',
        model: 'gpt-6-luna',
        capabilityId: 'document.read',
        capabilityExecutionId: 'execution-b',
        operationId: 'operation-unpriced',
        subjectType: 'document',
        subjectId: 'document-a',
        rawAmount: -100,
        createdAt: new Date('2026-10-02T10:01:00.000Z'),
      },
    ]);
  });

  const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({ scope: tenantAScope, from, to }),
  );

  expect(result.breakdowns.capabilities).toEqual([
    expect.objectContaining({
      capabilityId: 'document.read',
      operationCount: 2,
      operationAttributedCostUsd: null,
      partialOperationAttributedCostUsd: 1,
      unpricedOperationCount: 1,
      averageCostPerOperationUsd: null,
    }),
  ]);
  expect(result.breakdowns.subjects).toEqual([
    expect.objectContaining({
      subjectType: 'document',
      subjectId: 'document-a',
      operationCount: 2,
      unpricedOperationCount: 1,
      averageCostPerOperationUsd: null,
    }),
  ]);
});

it('resolves missing module and action identifiers from capabilityId and reconciles costs', async () => {
  const userId = new mongoose.Types.ObjectId();
  await tenantStorage.run({ tenantId: TENANT_A }, async () => {
    await Transaction.create([
      {
        user: userId,
        conversationId: 'module-action-costs',
        tokenType: 'prompt',
        model: 'gpt-6-luna',
        capabilityId: 'browser.search',
        capabilityExecutionId: 'execution-1',
        operationId: 'search',
        rawAmount: -100,
        tokenValue: -1_000_000,
        createdAt: new Date('2026-10-02T10:00:00.000Z'),
      },
      {
        user: userId,
        conversationId: 'module-action-costs',
        tokenType: 'prompt',
        model: 'gpt-6-luna',
        capabilityId: 'browser.search',
        rawAmount: -50,
        tokenValue: -500_000,
        createdAt: new Date('2026-10-02T10:01:00.000Z'),
      },
      {
        user: userId,
        conversationId: 'module-action-costs',
        tokenType: 'prompt',
        model: 'gpt-6-luna',
        rawAmount: -25,
        tokenValue: -250_000,
        createdAt: new Date('2026-10-02T10:02:00.000Z'),
      },
    ]);
  });

  const result = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({ scope: tenantAScope, from, to }),
  );
  const moduleCost = result.breakdowns.capabilities.reduce(
    (total, module) => total + module.partialEstimatedCostUsd,
    0,
  );
  const actionCost = result.breakdowns.executions.reduce(
    (total, action) => total + action.partialEstimatedCostUsd,
    0,
  );

  expect(moduleCost).toBeCloseTo(result.partialEstimatedCostUsd);
  expect(actionCost).toBeCloseTo(result.partialEstimatedCostUsd);
  expect(result.breakdowns.capabilities).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        capabilityId: 'browser.search',
        estimatedCostUsd: 1.5,
        transactionRows: 2,
      }),
      expect.objectContaining({
        capabilityId: 'module:other_integration.source_not_persisted',
        estimatedCostUsd: 0.25,
        transactionRows: 1,
      }),
    ]),
  );
  expect(result.breakdowns.executions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        capabilityId: 'browser.search',
        capabilityExecutionId: 'execution-1',
        operationId: 'search',
        estimatedCostUsd: 1,
      }),
      expect.objectContaining({
        capabilityId: 'browser.search',
        capabilityExecutionId: 'source:browser.browser_related_turn',
        operationId: 'source:browser.browser_related_turn',
        estimatedCostUsd: 0.5,
      }),
      expect.objectContaining({
        capabilityId: 'module:other_integration.source_not_persisted',
        capabilityExecutionId: 'source:other_integration.source_not_persisted',
        operationId: 'source:other_integration.source_not_persisted',
        estimatedCostUsd: 0.25,
      }),
    ]),
  );

  const sourceFiltered = await tenantStorage.run({ tenantId: TENANT_A }, async () =>
    methods.getUsageMetrics({
      scope: tenantAScope,
      from,
      to,
      capabilityId: 'module:other_integration.source_not_persisted',
    }),
  );
  expect(sourceFiltered).toMatchObject({
    transactionRows: 1,
    partialEstimatedCostUsd: 0.25,
    breakdowns: {
      capabilities: [
        expect.objectContaining({
          capabilityId: 'module:other_integration.source_not_persisted',
          estimatedCostUsd: 0.25,
          transactionRows: 1,
        }),
      ],
    },
  });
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
    breakdowns: {
      users: [expect.objectContaining({ userId: userId.toString() })],
    },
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

  expect(result).toMatchObject({
    tenantId: null,
    scope: 'legacy_unscoped',
    transactionRows: 1,
  });
  expect(result.breakdowns.users).toEqual([
    expect.objectContaining({
      userId: legacyUserId.toString(),
      name: 'Legacy User',
    }),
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
