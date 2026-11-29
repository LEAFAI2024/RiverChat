import { z } from 'zod';
import { useQuery } from '@tanstack/react-query';
import {
  adminUsage,
  adminUsageProjects,
  fetchUsageFxRates,
  QueryKeys,
  request,
} from 'librechat-data-provider';
import type {
  AdminUsageProjectDirectory,
  AdminUsageQuery,
  AdminUsageSnapshot,
  UsageFxRates,
} from 'librechat-data-provider';
import { useAuthContext } from '~/hooks/AuthContext';

const amountSchema = z.number().finite().nonnegative();
const nullableText = z.string().nullable();
const modelCallSchema = z.object({
  tenantId: nullableText,
  tenantIdMissing: z.boolean(),
  userId: nullableText,
  clientRequestId: nullableText,
  capabilityHubRunId: nullableText,
  modelCallRunId: z.string().min(1),
  modelCallSeq: z.number().int().nonnegative(),
  modelCallToolCallIds: z.array(z.string()).nullable().default(null),
  matchedToolCallIds: z.array(z.string()).default([]),
  toolCallAttributionStatus: z
    .enum(['unknown', 'no_tool_calls', 'matched', 'partially_matched', 'unmatched', 'conflict'])
    .default('unknown'),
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
  attributionConflict: z.boolean(),
  jobAttributionConflict: z.boolean().optional(),
  unpricedRows: z.number().int().nonnegative().optional(),
});
const jobSchema = z.object({
  tenantId: nullableText,
  tenantIdMissing: z.boolean(),
  userId: nullableText,
  capabilityHubRunId: z.string().min(1).nullable(),
  jobAttributionConflict: z.boolean(),
  conversationId: nullableText,
  modelCallCount: z.number().int().nonnegative(),
  inputTokens: amountSchema,
  outputTokens: amountSchema,
  partialEstimatedCostUsd: amountSchema,
  estimatedCostUsd: amountSchema.nullable(),
  unpricedCalls: z.number().int().nonnegative(),
  latestCallAt: z.string().datetime({ offset: true }),
});
const toolCallSchema = z.object({
  messageId: z.string().min(1),
  toolCallId: z.string().min(1),
  name: nullableText,
  mcpServerName: nullableText,
  status: z.enum(['running', 'completed', 'failed', 'cancelled', 'unknown']),
  durationMs: amountSchema.nullable(),
  createdAt: z.string().datetime({ offset: true }),
});
const daySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  estimatedCostUsd: amountSchema.nullable(),
  partialEstimatedCostUsd: amountSchema,
  inputTokens: amountSchema,
  outputTokens: amountSchema,
  transactionRows: z.number().int().nonnegative(),
  unpricedRows: z.number().int().nonnegative(),
  conversationsWithRecordedCost: z.number().int().nonnegative(),
  conversationsWithRecordedTokenUsage: z.number().int().nonnegative(),
  conversationAttributedCostUsd: amountSchema.nullable(),
  partialConversationAttributedCostUsd: amountSchema,
  averageCostPerConversationUsd: amountSchema.nullable(),
  unpricedConversationRows: z.number().int().nonnegative(),
});
const amountBreakdownSchema = z.object({
  estimatedCostUsd: amountSchema.nullable(),
  partialEstimatedCostUsd: amountSchema,
  inputTokens: amountSchema,
  outputTokens: amountSchema,
  transactionRows: z.number().int().nonnegative(),
  unpricedRows: z.number().int().nonnegative(),
});
const capabilitySchema = amountBreakdownSchema.extend({
  capabilityId: z.string().min(1),
  operationCount: z.number().int().nonnegative(),
  operationAttributedCostUsd: amountSchema.nullable(),
  partialOperationAttributedCostUsd: amountSchema,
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
  estimatedCostUsd: amountSchema.nullable(),
  partialEstimatedCostUsd: amountSchema,
  inputTokens: amountSchema,
  outputTokens: amountSchema,
  transactionRows: z.number().int().nonnegative(),
  unpricedRows: z.number().int().nonnegative(),
  modelCalls: z.number().int().nonnegative(),
  operationCount: z.number().int().nonnegative(),
  unpricedModelCalls: z.number().int().nonnegative(),
  transactionRowsWithoutCallId: z.number().int().nonnegative(),
  transactionRowsWithoutOperationId: z.number().int().nonnegative(),
  unpricedRowsWithoutCallId: z.number().int().nonnegative(),
});
const workloadRoundSchema = z.object({
  workType: z.string().min(1),
  taskRounds: z.number().int().nonnegative(),
  browserInvolvedRounds: z.number().int().nonnegative(),
  estimatedCostUsd: amountSchema.nullable(),
  partialEstimatedCostUsd: amountSchema,
  inputTokens: amountSchema,
  outputTokens: amountSchema,
  unpricedModelCalls: z.number().int().nonnegative(),
});
const snapshotSchema = z.object({
  view: z.enum(['overview', 'model_calls', 'model_call_jobs']).optional(),
  estimatedCostUsd: amountSchema.nullable(),
  partialEstimatedCostUsd: amountSchema,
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
      amountBreakdownSchema.extend({
        userId: z.string().min(1),
        name: z.string(),
        username: nullableText,
      }),
    ),
    models: z.array(amountBreakdownSchema.extend({ model: z.string().nullable() })),
    groups: z.array(amountBreakdownSchema.extend({ groupId: z.string().min(1) })),
    groupsTruncated: z.boolean(),
    capabilities: z.array(capabilitySchema),
    capabilitiesTruncated: z.boolean(),
    sourceBreakdowns: z.array(sourceBreakdownSchema),
    workloadRounds: z.array(workloadRoundSchema),
    executions: z.array(executionSchema),
    executionsTruncated: z.boolean(),
    days: z.array(daySchema),
    modelCalls: z.array(modelCallSchema),
    modelCallJobs: z.array(jobSchema),
    toolCalls: z.array(toolCallSchema),
    toolCallsHasMore: z.boolean(),
    modelCallJobsPage: z.number().int().nonnegative(),
    modelCallJobsHasMore: z.boolean(),
    unassignedToJob: amountBreakdownSchema,
    modelCallsPage: z.number().int().nonnegative(),
    modelCallsPageSize: z.number().int().positive(),
    modelCallsHasMore: z.boolean(),
    multiGroupScope: amountBreakdownSchema,
    unattributed: amountBreakdownSchema,
  }),
});

const projectsSchema = z.object({
  projects: z.array(z.object({ groupId: z.string().min(1), name: z.string() })),
});

export function validateAdminUsageSnapshot(response: unknown): AdminUsageSnapshot {
  return snapshotSchema.parse(response);
}

export function useAdminUsage(query: AdminUsageQuery | undefined) {
  const { user } = useAuthContext();
  return useQuery<AdminUsageSnapshot, Error>(
    [QueryKeys.adminUsage, user?.id, query],
    async () => {
      if (!query) throw new Error('Usage query is not enabled.');
      return validateAdminUsageSnapshot(await request.get(adminUsage(query)));
    },
    { enabled: query != null && user?.id != null, retry: false },
  );
}

export function useAdminUsageProjects() {
  const { user } = useAuthContext();
  return useQuery<AdminUsageProjectDirectory, Error>(
    [QueryKeys.adminUsageProjects, user?.id],
    async () => projectsSchema.parse(await request.get(adminUsageProjects())),
    { enabled: user?.id != null, retry: false },
  );
}

export function useUsageFxRates() {
  return useQuery<UsageFxRates, Error>(
    [QueryKeys.adminUsageFxRates, 'USD', 'MYR', 'SGD', 'TWD'],
    ({ signal }) => fetchUsageFxRates(signal),
    { staleTime: 12 * 60 * 60 * 1000, cacheTime: 7 * 24 * 60 * 60 * 1000, retry: 1 },
  );
}
