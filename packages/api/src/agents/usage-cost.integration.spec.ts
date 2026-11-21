import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, createMethods, tenantStorage } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import { createAdminUsageHandlers } from '~/admin/usage';
import { recordCollectedUsage } from './usage';

const TENANT_A = 'cost-readback-tenant-a';
const TENANT_B = 'cost-readback-tenant-b';
const FROM = '2026-11-21';
const TO = '2026-11-21';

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
      strictTenantIsolation: true,
      now: () => new Date('2026-11-21T12:00:00.000Z'),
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
            moduleCode: 'unclassified',
            actionCode: 'agent.respond',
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
            moduleCode: 'unclassified',
            actionCode: 'agent.respond',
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
});
