import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, createMethods, runAsSystem, tenantStorage } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import { createAdminUsageHandlers } from '~/admin/usage';
import { recordCollectedUsage } from './usage';

const TENANT_A = 'cost-readback-tenant-a';
const TENANT_B = 'cost-readback-tenant-b';
const TEST_NOW = new Date();
const FROM = TEST_NOW.toISOString().slice(0, 10);
const TO = FROM;
const TO_EXCLUSIVE = new Date(new Date(`${TO}T00:00:00.000Z`).getTime() + 24 * 60 * 60 * 1000);

function createReply() {
  const reply = {
    status: jest.fn(),
    json: jest.fn(),
    body: undefined as unknown,
  };
  reply.status.mockReturnValue(reply);
  reply.json.mockImplementation((body: unknown) => {
    reply.body = body;
    return reply;
  });
  return reply as unknown as Response & {
    status: jest.Mock;
    json: jest.Mock;
    body: unknown;
  };
}

describe('agent usage cost report readback (MongoDB integration)', () => {
  let mongo: MongoMemoryServer;
  let methods: ReturnType<typeof createMethods>;
  let userA: string;
  let userB: string;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    createModels(mongoose);
    methods = createMethods(mongoose);
    await Promise.all([mongoose.models.Transaction.init(), mongoose.models.User.init()]);
  });

  beforeEach(async () => {
    await mongoose.connection.dropDatabase();
    await Promise.all([mongoose.models.Transaction.init(), mongoose.models.User.init()]);
    userA = new mongoose.Types.ObjectId().toString();
    userB = new mongoose.Types.ObjectId().toString();
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongo.stop();
  });

  async function writeTwoCalls(
    tenantId: string,
    user: string,
    capabilityHubRunId: string,
    clientRequestId: string,
    costs: [number, number],
  ) {
    await tenantStorage.run({ tenantId }, async () => {
      await recordCollectedUsage(
        {
          spendTokens: methods.spendTokens,
          spendStructuredTokens: methods.spendStructuredTokens,
          pricing: {
            getMultiplier: () => 36,
            getCacheMultiplier: () => null,
          },
          bulkWriteOps: {
            insertMany: methods.bulkInsertTransactions,
            updateBalance: methods.updateBalance,
          },
        },
        {
          user,
          conversationId: `conversation-${capabilityHubRunId}`,
          moduleCode: 'invalid source',
          actionCode: 'agent.respond',
          capabilityId: 'browser.search',
          capabilityExecutionId: 'execution-search',
          operationId: 'search',
          subjectType: 'task',
          subjectId: capabilityHubRunId,
          capabilityHubRunId,
          clientRequestId,
          transactions: { enabled: true },
          balance: { enabled: false },
          collectedUsage: costs.map((cost, seq) => ({
            input_tokens: 100,
            output_tokens: 25,
            model: 'fixture-model',
            provider: 'openai',
            runId: `model-call-${capabilityHubRunId}-${seq}`,
            seq,
            cost,
          })),
        },
      );
    });
  }

  function createUsageRequest(tenantId: string, query: Record<string, string>) {
    return {
      tenantId,
      user: { tenantId },
      query,
      config: { transactions: { enabled: true } },
    } as unknown as ServerRequest;
  }

  it('reconciles actual writer rows to one tenant-scoped configured call-cost total', async () => {
    await writeTwoCalls(TENANT_A, userA, 'job-a', 'request-a', [0.0125, 0.0075]);
    await writeTwoCalls(TENANT_B, userB, 'job-b', 'request-b', [9, 9]);

    const transactionCount = await mongoose.models.Transaction.countDocuments({
      tenantId: TENANT_A,
    });
    expect(transactionCount).toBe(4);

    const handlers = createAdminUsageHandlers({
      getUsageMetrics: methods.getUsageMetrics,
      canReadSystemUsage: async () => true,
      strictTenantIsolation: true,
      now: () => TEST_NOW,
    });
    const overviewReply = createReply();
    const overviewRequest = createUsageRequest(TENANT_A, { from: FROM, to: TO });
    await tenantStorage.run({ tenantId: TENANT_A }, () =>
      handlers.getUsage(overviewRequest, overviewReply),
    );

    expect(overviewReply.status).toHaveBeenCalledWith(200);
    expect(overviewReply.body).toMatchObject({
      tenantId: TENANT_A,
      estimatedCostUsd: 0.02,
      partialEstimatedCostUsd: 0.02,
      inputTokens: 200,
      outputTokens: 50,
      transactionRows: 4,
      unpricedRows: 0,
      breakdowns: {
        users: [
          expect.objectContaining({
            userId: userA,
            estimatedCostUsd: 0.02,
            partialEstimatedCostUsd: 0.02,
          }),
        ],
        models: [
          expect.objectContaining({
            model: 'fixture-model',
            estimatedCostUsd: 0.02,
            partialEstimatedCostUsd: 0.02,
          }),
        ],
        days: [
          expect.objectContaining({
            date: FROM,
            estimatedCostUsd: 0.02,
            partialEstimatedCostUsd: 0.02,
          }),
        ],
        contexts: [expect.objectContaining({ context: 'message', estimatedCostUsd: 0.02 })],
        capabilities: [
          expect.objectContaining({ capabilityId: 'browser.search', estimatedCostUsd: 0.02 }),
        ],
        executions: [
          expect.objectContaining({
            capabilityId: 'browser.search',
            capabilityExecutionId: 'execution-search',
            operationId: 'search',
            estimatedCostUsd: 0.02,
          }),
        ],
        subjects: [expect.objectContaining({ subjectId: 'job-a', estimatedCostUsd: 0.02 })],
        sourceBreakdowns: [
          expect.objectContaining({
            moduleCode: 'browser',
            actionCode: 'browser_related_turn',
            estimatedCostUsd: 0.02,
            modelCalls: 2,
            unpricedModelCalls: 0,
          }),
        ],
        unattributed: expect.objectContaining({
          estimatedCostUsd: 0.02,
          partialEstimatedCostUsd: 0.02,
        }),
      },
    });

    const modelCallsReply = createReply();
    const modelCallsRequest = createUsageRequest(TENANT_A, {
      from: FROM,
      to: TO,
      view: 'model_calls',
      capabilityHubRunId: 'job-a',
    });
    await tenantStorage.run({ tenantId: TENANT_A }, () =>
      handlers.getUsage(modelCallsRequest, modelCallsReply),
    );

    expect(modelCallsReply.status).toHaveBeenCalledWith(200);
    expect(modelCallsReply.body).toMatchObject({
      breakdowns: {
        modelCalls: expect.arrayContaining([
          expect.objectContaining({
            modelCallRunId: 'model-call-job-a-0',
            modelCallSeq: 0,
            estimatedCostUsd: 0.0125,
          }),
          expect.objectContaining({
            modelCallRunId: 'model-call-job-a-1',
            modelCallSeq: 1,
            estimatedCostUsd: 0.0075,
          }),
        ]),
      },
    });

    const jobsReply = createReply();
    const jobsRequest = createUsageRequest(TENANT_A, {
      from: FROM,
      to: TO,
      view: 'model_call_jobs',
    });
    await tenantStorage.run({ tenantId: TENANT_A }, () =>
      handlers.getUsage(jobsRequest, jobsReply),
    );

    expect(jobsReply.status).toHaveBeenCalledWith(200);
    expect(jobsReply.body).toMatchObject({
      breakdowns: {
        modelCallJobs: [
          expect.objectContaining({
            capabilityHubRunId: 'job-a',
            modelCallCount: 2,
            estimatedCostUsd: 0.02,
            partialEstimatedCostUsd: 0.02,
            unpricedCalls: 0,
          }),
        ],
      },
    });
  });

  it('keeps an aggregate unknown when one model call has no configured estimate', async () => {
    await writeTwoCalls(TENANT_A, userA, 'job-a', 'request-a', [0.0125, 0.0075]);

    await tenantStorage.run({ tenantId: TENANT_A }, async () => {
      await mongoose.models.Transaction.create([
        {
          user: userA,
          context: 'message',
          conversationId: 'conversation-job-a',
          capabilityHubRunId: 'job-a',
          clientRequestId: 'request-a',
          modelCallRunId: 'model-call-job-a-unpriced',
          modelCallSeq: 2,
          provider: 'fixture-provider',
          model: 'unpriced-model',
          moduleCode: 'unclassified',
          actionCode: 'agent.respond',
          usage_type: 'message',
          costBasis: 'unpriced',
          tokenType: 'prompt',
          rawAmount: -100,
          createdAt: new Date(`${FROM}T10:00:00.000Z`),
        },
        {
          user: userA,
          context: 'message',
          conversationId: 'conversation-job-a',
          capabilityHubRunId: 'job-a',
          clientRequestId: 'request-a',
          modelCallRunId: 'model-call-job-a-unpriced',
          modelCallSeq: 2,
          provider: 'fixture-provider',
          model: 'unpriced-model',
          moduleCode: 'unclassified',
          actionCode: 'agent.respond',
          usage_type: 'message',
          costBasis: 'unpriced',
          tokenType: 'completion',
          rawAmount: -25,
          createdAt: new Date(`${FROM}T10:00:00.000Z`),
        },
      ]);
    });

    const handlers = createAdminUsageHandlers({
      getUsageMetrics: methods.getUsageMetrics,
      canReadSystemUsage: async () => true,
      strictTenantIsolation: true,
      now: () => new Date('2026-11-21T12:00:00.000Z'),
    });
    const overviewReply = createReply();
    await tenantStorage.run({ tenantId: TENANT_A }, () =>
      handlers.getUsage(createUsageRequest(TENANT_A, { from: FROM, to: TO }), overviewReply),
    );

    expect(overviewReply.status).toHaveBeenCalledWith(200);
    expect(overviewReply.body).toMatchObject({
      tenantId: TENANT_A,
      estimatedCostUsd: null,
      partialEstimatedCostUsd: 0.02,
      unpricedRows: 2,
      breakdowns: {
        sourceBreakdowns: [
          expect.objectContaining({
            moduleCode: 'browser',
            actionCode: 'browser_related_turn',
            estimatedCostUsd: null,
            partialEstimatedCostUsd: 0.02,
            modelCalls: 3,
            unpricedModelCalls: 1,
          }),
        ],
      },
    });

    const jobsReply = createReply();
    await tenantStorage.run({ tenantId: TENANT_A }, () =>
      handlers.getUsage(
        createUsageRequest(TENANT_A, {
          from: FROM,
          to: TO,
          view: 'model_call_jobs',
        }),
        jobsReply,
      ),
    );

    expect(jobsReply.body).toMatchObject({
      breakdowns: {
        modelCallJobs: [
          expect.objectContaining({
            capabilityHubRunId: 'job-a',
            modelCallCount: 3,
            estimatedCostUsd: null,
            partialEstimatedCostUsd: 0.02,
            unpricedCalls: 1,
          }),
        ],
      },
    });
  });

  it('keeps identical call and job IDs separate across tenant and user identities', async () => {
    const makeRows = (tenantId: string, userId: string, requestId: string, costs: number[]) =>
      costs.flatMap((cost, seq) =>
        (['prompt', 'completion'] as const).map((tokenType) => ({
          tenantId,
          user: new mongoose.Types.ObjectId(userId),
          context: 'message',
          conversationId: 'conversation-shared-job',
          capabilityHubRunId: 'shared-job-id',
          clientRequestId: requestId,
          capabilityId: 'browser.search',
          capabilityExecutionId: 'execution-search',
          operationId: 'search',
          subjectType: 'task',
          subjectId: 'shared-job-id',
          moduleCode: 'unclassified',
          actionCode: 'agent.respond',
          tokenType,
          model: 'fixture-model',
          provider: 'openai',
          usage_type: 'message',
          rawAmount: -100,
          tokenValue: -100,
          costBasis: 'configured_rate_estimate',
          modelCallRunId: `model-call-shared-job-id-${seq}`,
          modelCallSeq: seq,
          estimatedCallCostUsd: cost,
          createdAt: new Date(`${FROM}T10:00:00.000Z`),
        })),
      );
    await mongoose.models.Transaction.collection.insertMany([
      ...makeRows(TENANT_A, userA, 'request-a', [0.0125, 0.0075]),
      ...makeRows(TENANT_B, userB, 'request-b', [9, 9]),
    ]);

    const result = await runAsSystem(() =>
      methods.getUsageMetrics({
        scope: { kind: 'system' },
        from: new Date(`${FROM}T00:00:00.000Z`),
        to: TO_EXCLUSIVE,
      }),
    );
    expect(result.estimatedCostUsd).toBeCloseTo(18.02);
    expect(result.partialEstimatedCostUsd).toBeCloseTo(18.02);
    expect(result.breakdowns.sourceBreakdowns).toEqual([
      expect.objectContaining({
        estimatedCostUsd: 18.02,
        partialEstimatedCostUsd: 18.02,
        modelCalls: 4,
        unpricedModelCalls: 0,
      }),
    ]);
    expect(result.breakdowns.modelCalls).toHaveLength(4);
    expect(result.breakdowns.modelCalls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tenantId: TENANT_A,
          userId: userA,
          modelCallRunId: 'model-call-shared-job-id-0',
          estimatedCostUsd: 0.0125,
        }),
        expect.objectContaining({
          tenantId: TENANT_B,
          userId: userB,
          modelCallRunId: 'model-call-shared-job-id-0',
          estimatedCostUsd: 9,
        }),
      ]),
    );
    expect(result.breakdowns.modelCallJobs).toHaveLength(2);
    expect(result.breakdowns.modelCallJobs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tenantId: TENANT_A,
          userId: userA,
          capabilityHubRunId: 'shared-job-id',
          partialEstimatedCostUsd: 0.02,
        }),
        expect.objectContaining({
          tenantId: TENANT_B,
          userId: userB,
          capabilityHubRunId: 'shared-job-id',
          partialEstimatedCostUsd: 18,
        }),
      ]),
    );
  });

  it('filters a selected job by its exact tenant and user identity, including unassigned identity', async () => {
    const callId = 'call-shared-job-identity';
    const makeRows = (
      identity: { tenantId?: string; user?: mongoose.Types.ObjectId },
      estimate: number,
    ) =>
      (['prompt', 'completion'] as const).map((tokenType) => ({
        ...identity,
        context: 'message',
        conversationId: `conversation-${estimate}`,
        capabilityHubRunId: 'job-shared-identity',
        clientRequestId: `request-${estimate}`,
        moduleCode: 'browser.search',
        actionCode: 'browser.search',
        tokenType,
        model: 'fixture-model',
        provider: 'fixture-provider',
        usage_type: 'message',
        rawAmount: -100,
        tokenValue: -100,
        costBasis: 'configured_rate_estimate',
        modelCallRunId: callId,
        modelCallSeq: 0,
        estimatedCallCostUsd: estimate,
        createdAt: new Date(`${FROM}T10:00:00.000Z`),
      }));
    await mongoose.models.Transaction.collection.insertMany([
      ...makeRows({ tenantId: TENANT_A, user: new mongoose.Types.ObjectId(userA) }, 0.03),
      ...makeRows({ tenantId: TENANT_A, user: new mongoose.Types.ObjectId(userB) }, 0.04),
      ...makeRows({ tenantId: TENANT_A }, 0.05),
      ...makeRows({}, 0.06),
    ]);

    const getDetail = (identity: {
      usageTenantId?: string;
      usageTenantUnscoped?: boolean;
      usageUserId?: string;
      usageUserUnassigned?: boolean;
    }) =>
      runAsSystem(() =>
        methods.getUsageMetrics({
          scope: { kind: 'system' },
          from: new Date(`${FROM}T00:00:00.000Z`),
          to: TO_EXCLUSIVE,
          ...identity,
          capabilityHubRunId: 'job-shared-identity',
          view: 'model_calls',
        }),
      );

    const userACalls = await getDetail({ usageTenantId: TENANT_A, usageUserId: userA });
    expect(userACalls.breakdowns.modelCalls).toEqual([
      expect.objectContaining({
        tenantId: TENANT_A,
        userId: userA,
        modelCallRunId: callId,
        estimatedCostUsd: 0.03,
      }),
    ]);

    const tenantUnassignedCalls = await getDetail({
      usageTenantId: TENANT_A,
      usageUserUnassigned: true,
    });
    expect(tenantUnassignedCalls.breakdowns.modelCalls).toEqual([
      expect.objectContaining({
        tenantId: TENANT_A,
        userId: null,
        modelCallRunId: callId,
        estimatedCostUsd: 0.05,
      }),
    ]);

    const legacyUnassignedCalls = await getDetail({
      usageTenantUnscoped: true,
      usageUserUnassigned: true,
    });
    expect(legacyUnassignedCalls.breakdowns.modelCalls).toEqual([
      expect.objectContaining({
        tenantId: null,
        userId: null,
        modelCallRunId: callId,
        estimatedCostUsd: 0.06,
      }),
    ]);
  });

  it('does not broaden a legacy unscoped detail filter to explicit null tenant rows', async () => {
    const makeRows = (callId: string, tenantId: string | null | undefined, estimate: number) =>
      (['prompt', 'completion'] as const).map((tokenType) => ({
        ...(tenantId === undefined ? {} : { tenantId }),
        context: 'message',
        conversationId: `conversation-${callId}`,
        capabilityHubRunId: 'job-legacy-scope',
        clientRequestId: `request-${callId}`,
        moduleCode: 'browser.search',
        actionCode: 'browser.search',
        tokenType,
        model: 'fixture-model',
        provider: 'fixture-provider',
        usage_type: 'message',
        rawAmount: -100,
        tokenValue: -100,
        costBasis: 'configured_rate_estimate',
        modelCallRunId: callId,
        modelCallSeq: 0,
        estimatedCallCostUsd: estimate,
        createdAt: new Date(`${FROM}T10:00:00.000Z`),
      }));
    await mongoose.models.Transaction.collection.insertMany([
      ...makeRows('call-legacy-tenant-missing', undefined, 0.03),
      ...makeRows('call-tenant-explicit-null', null, 0.04),
    ]);

    const result = await tenantStorage.run({ tenantId: undefined }, () =>
      methods.getUsageMetrics({
        scope: { kind: 'legacy_unscoped' },
        from: new Date(`${FROM}T00:00:00.000Z`),
        to: TO_EXCLUSIVE,
        usageTenantUnscoped: true,
        capabilityHubRunId: 'job-legacy-scope',
        view: 'model_calls',
      }),
    );

    expect(result.breakdowns.modelCalls).toEqual([
      expect.objectContaining({
        tenantId: null,
        modelCallRunId: 'call-legacy-tenant-missing',
        estimatedCostUsd: 0.03,
      }),
    ]);
  });

  it('keeps missing and explicit-null tenant identities separate within a shared call ID', async () => {
    const makeRows = (tenantId: string | null | undefined, estimate: number) =>
      (['prompt', 'completion'] as const).map((tokenType) => ({
        ...(tenantId === undefined ? {} : { tenantId }),
        context: 'message',
        conversationId: 'conversation-shared-tenant-identity',
        capabilityHubRunId: 'job-shared-tenant-identity',
        clientRequestId: 'request-shared-tenant-identity',
        moduleCode: 'browser.search',
        actionCode: 'browser.search',
        tokenType,
        model: 'fixture-model',
        provider: 'fixture-provider',
        usage_type: 'message',
        rawAmount: -100,
        tokenValue: -100,
        costBasis: 'configured_rate_estimate',
        modelCallRunId: 'call-shared-tenant-identity',
        modelCallSeq: 0,
        estimatedCallCostUsd: estimate,
        createdAt: new Date(`${FROM}T10:00:00.000Z`),
      }));

    await mongoose.models.Transaction.collection.insertMany([
      ...makeRows(undefined, 0.06),
      ...makeRows(null, 0.07),
    ]);

    const getDetail = (identity: {
      usageTenantUnscoped?: boolean;
      usageTenantExplicitNull?: boolean;
    }) =>
      runAsSystem(() =>
        methods.getUsageMetrics({
          scope: { kind: 'system' },
          from: new Date(`${FROM}T00:00:00.000Z`),
          to: TO_EXCLUSIVE,
          ...identity,
          capabilityHubRunId: 'job-shared-tenant-identity',
          view: 'model_calls',
        }),
      );

    const legacyCalls = await getDetail({ usageTenantUnscoped: true });
    expect(legacyCalls.breakdowns.modelCalls).toEqual([
      expect.objectContaining({
        tenantId: null,
        tenantIdMissing: true,
        modelCallRunId: 'call-shared-tenant-identity',
        estimatedCostUsd: 0.06,
      }),
    ]);

    const explicitNullCalls = await getDetail({ usageTenantExplicitNull: true });
    expect(explicitNullCalls.breakdowns.modelCalls).toEqual([
      expect.objectContaining({
        tenantId: null,
        tenantIdMissing: false,
        modelCallRunId: 'call-shared-tenant-identity',
        estimatedCostUsd: 0.07,
      }),
    ]);

    const jobRows = await runAsSystem(() =>
      methods.getUsageMetrics({
        scope: { kind: 'system' },
        from: new Date(`${FROM}T00:00:00.000Z`),
        to: TO_EXCLUSIVE,
        view: 'model_call_jobs',
      }),
    );
    expect(jobRows.breakdowns.modelCallJobs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ tenantId: null, tenantIdMissing: true }),
        expect.objectContaining({ tenantId: null, tenantIdMissing: false }),
      ]),
    );
  });

  it('uses capability identity to classify dotted source codes without discarding call cost', async () => {
    const conflictCall = 'call-attribution-conflict';
    const knownCall = 'call-known-after-conflict';
    const makeRows = (
      callId: string,
      estimate: number,
      source: { moduleCode: string; actionCode: string; groupId: string; groupScopeType: string },
      capabilityHubRunId = 'job-attribution-check',
      clientRequestId = `request-${callId}`,
    ) =>
      (['prompt', 'completion'] as const).map((tokenType) => ({
        tenantId: TENANT_A,
        user: new mongoose.Types.ObjectId(userA),
        context: 'message',
        conversationId: `conversation-${callId}`,
        capabilityHubRunId,
        clientRequestId,
        capabilityId: 'browser.search',
        capabilityExecutionId: 'execution-search',
        operationId: 'search',
        subjectType: 'task',
        subjectId: `subject-${callId}`,
        ...source,
        tokenType,
        model: 'fixture-model',
        provider: 'fixture-provider',
        usage_type: 'message',
        rawAmount: -1000,
        tokenValue: -1000,
        costBasis: 'configured_rate_estimate',
        modelCallRunId: callId,
        modelCallSeq: 0,
        estimatedCallCostUsd: estimate,
        createdAt: new Date(`${FROM}T10:00:00.000Z`),
      }));

    await mongoose.models.Transaction.collection.insertMany([
      ...makeRows(conflictCall, 0.05, {
        moduleCode: 'browser.search',
        actionCode: 'browser.search',
        groupId: 'project-a',
        groupScopeType: 'single',
      }),
      ...makeRows(
        conflictCall,
        0.05,
        {
          moduleCode: 'browser.navigate',
          actionCode: 'browser.navigate',
          groupId: 'project-b',
          groupScopeType: 'multi',
        },
        'job-other-attribution-check',
        'request-filter-visible',
      ),
      ...makeRows(knownCall, 0.01, {
        moduleCode: 'known-module',
        actionCode: 'known-action',
        groupId: 'project-known',
        groupScopeType: 'single',
      }),
    ]);

    const result = await tenantStorage.run({ tenantId: TENANT_A }, () =>
      methods.getUsageMetrics({
        scope: { kind: 'tenant', tenantId: TENANT_A },
        from: new Date(`${FROM}T00:00:00.000Z`),
        to: TO_EXCLUSIVE,
      }),
    );
    expect(result.estimatedCostUsd).toBeCloseTo(0.11);
    expect(result.partialEstimatedCostUsd).toBeCloseTo(0.11);
    expect(result.breakdowns.sourceBreakdowns).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          moduleCode: 'browser',
          actionCode: 'browser_related_turn',
          estimatedCostUsd: 0.1,
          partialEstimatedCostUsd: 0.1,
          modelCalls: 2,
          unpricedModelCalls: 0,
        }),
        expect.objectContaining({
          moduleCode: 'known-module',
          actionCode: 'known-action',
          estimatedCostUsd: 0.01,
          partialEstimatedCostUsd: 0.01,
          modelCalls: 1,
          unpricedModelCalls: 0,
        }),
      ]),
    );
    expect(result.breakdowns.modelCalls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          modelCallRunId: conflictCall,
          moduleCode: 'browser',
          actionCode: 'browser_related_turn',
          estimatedCostUsd: 0.05,
          attributionConflict: false,
        }),
        expect.objectContaining({
          modelCallRunId: knownCall,
          estimatedCostUsd: 0.01,
          attributionConflict: false,
        }),
      ]),
    );
    const attributedJob = result.breakdowns.modelCallJobs.find(
      (job) => job.capabilityHubRunId === 'job-attribution-check',
    );
    expect(attributedJob).toMatchObject({
      jobAttributionConflict: false,
      modelCallCount: 2,
      unpricedCalls: 0,
    });
    expect(attributedJob?.estimatedCostUsd).toBeCloseTo(0.06);
    expect(attributedJob?.partialEstimatedCostUsd).toBeCloseTo(0.06);
    const otherJob = result.breakdowns.modelCallJobs.find(
      (job) => job.capabilityHubRunId === 'job-other-attribution-check',
    );
    expect(otherJob).toMatchObject({ modelCallCount: 1, unpricedCalls: 0 });
    expect(otherJob?.estimatedCostUsd).toBeCloseTo(0.05);
    expect(otherJob?.partialEstimatedCostUsd).toBeCloseTo(0.05);
    const unattributedCalls = await tenantStorage.run({ tenantId: TENANT_A }, () =>
      methods.getUsageMetrics({
        scope: { kind: 'tenant', tenantId: TENANT_A },
        from: new Date(`${FROM}T00:00:00.000Z`),
        to: TO_EXCLUSIVE,
        unattributedJob: true,
        view: 'model_calls',
      }),
    );
    expect(unattributedCalls.breakdowns.modelCalls).toEqual([]);

    const filteredConflict = await tenantStorage.run({ tenantId: TENANT_A }, () =>
      methods.getUsageMetrics({
        scope: { kind: 'tenant', tenantId: TENANT_A },
        from: new Date(`${FROM}T00:00:00.000Z`),
        to: TO_EXCLUSIVE,
        clientRequestId: 'request-filter-visible',
      }),
    );
    expect(filteredConflict.estimatedCostUsd).toBeCloseTo(0.05);
    expect(filteredConflict.partialEstimatedCostUsd).toBeCloseTo(0.05);
    expect(filteredConflict.breakdowns.modelCalls).toEqual([
      expect.objectContaining({
        modelCallRunId: conflictCall,
        estimatedCostUsd: 0.05,
        moduleCode: 'browser',
        attributionConflict: false,
      }),
    ]);
    expect(filteredConflict.breakdowns.sourceBreakdowns).toEqual([
      expect.objectContaining({
        moduleCode: 'browser',
        unpricedModelCalls: 0,
        estimatedCostUsd: 0.05,
      }),
    ]);
  });

  it('keeps a real job named unattributed distinct from conflicting job attribution', async () => {
    const makeRows = (callId: string, jobId: string, estimate: number) =>
      (['prompt', 'completion'] as const).map((tokenType) => ({
        tenantId: TENANT_A,
        user: new mongoose.Types.ObjectId(userA),
        context: 'message',
        conversationId: `conversation-${callId}`,
        capabilityHubRunId: jobId,
        clientRequestId: `request-${callId}`,
        moduleCode: 'browser.search',
        actionCode: 'browser.search',
        tokenType,
        model: 'fixture-model',
        provider: 'fixture-provider',
        usage_type: 'message',
        rawAmount: -100,
        tokenValue: -100,
        costBasis: 'configured_rate_estimate',
        modelCallRunId: callId,
        modelCallSeq: 0,
        estimatedCallCostUsd: estimate,
        createdAt: new Date(`${FROM}T10:00:00.000Z`),
      }));

    await mongoose.models.Transaction.collection.insertMany([
      ...makeRows('call-real-unattributed-job', 'unattributed', 0.08),
      ...makeRows('call-conflicting-job-id', 'job-conflict-a', 0.09),
      ...makeRows('call-conflicting-job-id', 'job-conflict-b', 0.09),
    ]);

    const overview = await tenantStorage.run({ tenantId: TENANT_A }, () =>
      methods.getUsageMetrics({
        scope: { kind: 'tenant', tenantId: TENANT_A },
        from: new Date(`${FROM}T00:00:00.000Z`),
        to: TO_EXCLUSIVE,
        view: 'model_call_jobs',
      }),
    );
    expect(overview.breakdowns.modelCallJobs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          capabilityHubRunId: 'unattributed',
          jobAttributionConflict: false,
          partialEstimatedCostUsd: 0.08,
          estimatedCostUsd: 0.08,
        }),
        expect.objectContaining({
          capabilityHubRunId: null,
          jobAttributionConflict: true,
          partialEstimatedCostUsd: 0.09,
          estimatedCostUsd: 0.09,
          unpricedCalls: 0,
        }),
      ]),
    );

    const getDetail = (query: { capabilityHubRunId?: string; unattributedJob?: boolean }) =>
      tenantStorage.run({ tenantId: TENANT_A }, () =>
        methods.getUsageMetrics({
          scope: { kind: 'tenant', tenantId: TENANT_A },
          from: new Date(`${FROM}T00:00:00.000Z`),
          to: TO_EXCLUSIVE,
          ...query,
          view: 'model_calls',
        }),
      );
    const realJobCalls = await getDetail({ capabilityHubRunId: 'unattributed' });
    expect(realJobCalls.breakdowns.modelCalls).toEqual([
      expect.objectContaining({
        modelCallRunId: 'call-real-unattributed-job',
        estimatedCostUsd: 0.08,
        attributionConflict: false,
      }),
    ]);
    const conflictingCalls = await getDetail({ unattributedJob: true });
    expect(conflictingCalls.breakdowns.modelCalls).toEqual([
      expect.objectContaining({
        modelCallRunId: 'call-conflicting-job-id',
        estimatedCostUsd: 0.09,
        attributionConflict: false,
        jobAttributionConflict: true,
      }),
    ]);
  });

  it('keeps a split-date call unknown when the selected period excludes its cost row', async () => {
    const user = new mongoose.Types.ObjectId(userA);
    await mongoose.models.Transaction.collection.insertMany([
      {
        tenantId: TENANT_A,
        user,
        context: 'message',
        conversationId: 'conversation-split-date',
        capabilityHubRunId: 'job-split-date',
        clientRequestId: 'request-split-date',
        moduleCode: 'browser.search',
        actionCode: 'browser.search',
        tokenType: 'prompt',
        model: 'fixture-model',
        provider: 'fixture-provider',
        usage_type: 'message',
        rawAmount: -1000,
        tokenValue: -1000,
        costBasis: 'configured_rate_estimate',
        modelCallRunId: 'call-split-date',
        modelCallSeq: 0,
        estimatedCallCostUsd: 0.04,
        createdAt: new Date('2026-11-20T23:59:00.000Z'),
      },
      {
        tenantId: TENANT_A,
        user,
        context: 'message',
        conversationId: 'conversation-split-date',
        capabilityHubRunId: 'job-split-date',
        clientRequestId: 'request-split-date',
        moduleCode: 'browser.search',
        actionCode: 'browser.search',
        tokenType: 'completion',
        model: 'fixture-model',
        provider: 'fixture-provider',
        usage_type: 'message',
        rawAmount: -1000,
        tokenValue: -1000,
        costBasis: 'configured_rate_estimate',
        modelCallRunId: 'call-split-date',
        modelCallSeq: 0,
        createdAt: new Date(`${FROM}T00:01:00.000Z`),
      },
    ]);

    const result = await tenantStorage.run({ tenantId: TENANT_A }, () =>
      methods.getUsageMetrics({
        scope: { kind: 'tenant', tenantId: TENANT_A },
        from: new Date(`${FROM}T00:00:00.000Z`),
        to: TO_EXCLUSIVE,
      }),
    );

    expect(result.estimatedCostUsd).toBeNull();
    expect(result.partialEstimatedCostUsd).toBe(0);
    expect(result.breakdowns.modelCalls).toEqual([
      expect.objectContaining({
        modelCallRunId: 'call-split-date',
        estimatedCostUsd: null,
        costBasis: 'configured_rate_estimate',
      }),
    ]);
    expect(result.breakdowns.modelCallJobs).toEqual([
      expect.objectContaining({
        capabilityHubRunId: 'job-split-date',
        partialEstimatedCostUsd: 0,
        estimatedCostUsd: null,
        unpricedCalls: 1,
      }),
    ]);
  });
});
