import { z } from 'zod';
import { useQuery } from '@tanstack/react-query';
import { adminUsage, QueryKeys, request } from 'librechat-data-provider';
import type { AdminUsageQuery, AdminUsageSnapshot } from 'librechat-data-provider';

const amountSchema = z.number().finite().nonnegative();
const nullableText = z.string().nullable();
const modelCallSchema = z.object({
  clientRequestId: nullableText,
  capabilityHubRunId: nullableText,
  modelCallRunId: z.string().min(1),
  modelCallSeq: z.number().int().nonnegative(),
  provider: nullableText,
  usageType: z.string().nullable(),
  moduleCode: z.string().min(1),
  actionCode: z.string().min(1),
  model: z.string().nullable(),
  conversationId: nullableText,
  createdAt: z.string().datetime({ offset: true }),
  inputTokens: amountSchema,
  outputTokens: amountSchema,
  estimatedCostUsd: amountSchema.nullable(),
  costBasis: z.enum(['configured_rate_estimate', 'unpriced']).nullable(),
});
const jobSchema = z.object({
  capabilityHubRunId: z.string().min(1),
  conversationId: nullableText,
  modelCallCount: z.number().int().nonnegative(),
  inputTokens: amountSchema,
  outputTokens: amountSchema,
  partialEstimatedCostUsd: amountSchema,
  estimatedCostUsd: amountSchema.nullable(),
  unpricedCalls: z.number().int().nonnegative(),
  latestCallAt: z.string().datetime({ offset: true }),
});
const daySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  conversationsWithRecordedTokenUsage: z.number().int().nonnegative(),
  averageCostPerConversationUsd: amountSchema.nullable(),
  unpricedConversationRows: z.number().int().nonnegative(),
});
const amountBreakdownSchema = z.object({
  estimatedCostUsd: amountSchema,
  inputTokens: amountSchema,
  outputTokens: amountSchema,
  transactionRows: z.number().int().nonnegative(),
  unpricedRows: z.number().int().nonnegative(),
});
const capabilitySchema = amountBreakdownSchema.extend({
  capabilityId: z.string().min(1),
  operationCount: z.number().int().nonnegative(),
  operationAttributedCostUsd: amountSchema,
  unpricedOperationCount: z.number().int().nonnegative(),
  averageCostPerOperationUsd: amountSchema.nullable(),
});
const executionSchema = amountBreakdownSchema.extend({
  capabilityId: z.string().min(1),
  capabilityExecutionId: z.string().min(1),
  operationId: z.string().min(1),
});
const sourceBreakdownSchema = z.object({
  moduleCode: z.string().min(1),
  actionCode: z.string().min(1),
  estimatedCostUsd: amountSchema,
  inputTokens: amountSchema,
  outputTokens: amountSchema,
  transactionRows: z.number().int().nonnegative(),
  unpricedRows: z.number().int().nonnegative(),
  modelCalls: z.number().int().nonnegative(),
  unpricedModelCalls: z.number().int().nonnegative(),
  transactionRowsWithoutCallId: z.number().int().nonnegative(),
  unpricedRowsWithoutCallId: z.number().int().nonnegative(),
});
const snapshotSchema = z.object({
  view: z.enum(['overview', 'model_calls', 'model_call_jobs']).optional(),
  estimatedCostUsd: amountSchema,
  inputTokens: amountSchema,
  outputTokens: amountSchema,
  transactionRows: z.number().int().nonnegative(),
  unpricedRows: z.number().int().nonnegative(),
  tenantId: nullableText,
  scope: z.string(),
  currency: z.literal('USD'),
  period: z.object({
    from: z.string(),
    to: z.string(),
    timeZone: z.literal('UTC'),
  }),
  source: z.literal('recorded_transactions'),
  estimated: z.literal(true),
  recordingCoverage: z
    .object({
      status: z.enum([
        'enabled_for_tenant',
        'disabled_for_tenant',
        'not_assessed_for_system_scope',
      ]),
      historicalConfigurationKnown: z.literal(false),
    })
    .optional(),
  breakdowns: z.object({
    users: z.array(
      z.object({
        userId: z.string().min(1),
        name: z.string(),
        username: nullableText,
      }),
    ),
    models: z.array(z.object({ model: z.string().nullable() })),
    groups: z.array(
      z.object({
        groupId: z.string().min(1),
        estimatedCostUsd: amountSchema,
        inputTokens: amountSchema,
        outputTokens: amountSchema,
        transactionRows: z.number().int().nonnegative(),
        unpricedRows: z.number().int().nonnegative(),
      }),
    ),
    groupsTruncated: z.boolean(),
    capabilities: z.array(capabilitySchema),
    capabilitiesTruncated: z.boolean(),
    sourceBreakdowns: z.array(sourceBreakdownSchema),
    executions: z.array(executionSchema),
    executionsTruncated: z.boolean(),
    days: z.array(daySchema),
    modelCalls: z.array(modelCallSchema),
    modelCallJobs: z.array(jobSchema),
    modelCallJobsPage: z.number().int().nonnegative(),
    modelCallJobsHasMore: z.boolean(),
    unassignedToJob: z.object({
      estimatedCostUsd: amountSchema,
      inputTokens: amountSchema,
      outputTokens: amountSchema,
      transactionRows: z.number().int().nonnegative(),
      unpricedRows: z.number().int().nonnegative(),
    }),
    modelCallsPage: z.number().int().nonnegative(),
    modelCallsPageSize: z.number().int().positive(),
    modelCallsHasMore: z.boolean(),
    multiGroupScope: z.object({
      estimatedCostUsd: amountSchema,
      inputTokens: amountSchema,
      outputTokens: amountSchema,
      transactionRows: z.number().int().nonnegative(),
      unpricedRows: z.number().int().nonnegative(),
    }),
    unattributed: z.object({
      estimatedCostUsd: amountSchema,
      inputTokens: amountSchema,
      outputTokens: amountSchema,
      transactionRows: z.number().int().nonnegative(),
      unpricedRows: z.number().int().nonnegative(),
    }),
  }),
});

export function validateAdminUsageSnapshot(response: unknown): AdminUsageSnapshot {
  return snapshotSchema.parse(response);
}

export function useAdminUsage(query: AdminUsageQuery | undefined) {
  return useQuery<AdminUsageSnapshot, Error>(
    [QueryKeys.adminUsage, query],
    async () => {
      if (!query) throw new Error('Usage query is not enabled.');
      return validateAdminUsageSnapshot(await request.get(adminUsage(query)));
    },
    { enabled: query != null, retry: false },
  );
}
