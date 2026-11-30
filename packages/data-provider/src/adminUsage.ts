export interface AdminUsageQuery {
  view?: 'overview' | 'model_calls' | 'model_call_jobs';
  from: string;
  to: string;
  usageTenantId?: string;
  usageTenantUnscoped?: boolean;
  usageTenantExplicitNull?: boolean;
  usageUserId?: string;
  usageUserUnassigned?: boolean;
  unattributedJob?: boolean;
  userId?: string;
  model?: string;
  groupId?: string;
  capabilityId?: string;
  capabilityExecutionId?: string;
  operationId?: string;
  subjectType?: string;
  subjectId?: string;
  capabilityHubRunId?: string;
  sourceModuleCode?: string;
  sourceActionCode?: string;
  clientRequestId?: string;
  modelCallRunId?: string;
  modelCallSeq?: number;
  provider?: string;
  usageType?: string;
  modelCallPage?: number;
  modelCallJobsPage?: number;
  modelCallPageSize?: number;
}

export type UsageDisplayCurrency = 'USD' | 'MYR' | 'SGD' | 'TWD';

export interface UsageFxRates {
  base: 'USD';
  date: string;
  rates: Record<Exclude<UsageDisplayCurrency, 'USD'>, number>;
}

export async function fetchUsageFxRates(signal?: AbortSignal): Promise<UsageFxRates> {
  const response = await fetch(
    'https://api.frankfurter.dev/v2/rates?base=USD&quotes=MYR%2CSGD%2CTWD',
    { signal, headers: { Accept: 'application/json' } },
  );
  if (!response.ok) {
    throw new Error(`FX rates request failed (${response.status})`);
  }
  const data: unknown = await response.json();
  if (!Array.isArray(data)) {
    throw new Error('FX rates response was invalid');
  }

  const rates: Partial<UsageFxRates['rates']> = {};
  let date: string | undefined;
  for (const row of data) {
    if (row == null || typeof row !== 'object' || Array.isArray(row)) {
      throw new Error('FX rates response was invalid');
    }
    const record = row as Record<string, unknown>;
    if (
      record.base !== 'USD' ||
      typeof record.quote !== 'string' ||
      typeof record.rate !== 'number' ||
      !Number.isFinite(record.rate) ||
      record.rate <= 0 ||
      typeof record.date !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(record.date)
    ) {
      throw new Error('FX rates response was invalid');
    }
    if (record.quote === 'MYR' || record.quote === 'SGD' || record.quote === 'TWD') {
      rates[record.quote] = record.rate;
      date = record.date;
    }
  }
  if (rates.MYR == null || rates.SGD == null || rates.TWD == null || date == null) {
    throw new Error('FX rates response omitted a requested currency');
  }
  return { base: 'USD', date, rates: rates as UsageFxRates['rates'] };
}

export interface AdminBrowserPayloadUsageQuery {
  from: string;
  to: string;
  page?: number;
  pageSize?: number;
  userId?: string;
  capabilityHubRunId?: string;
  outcome?: 'success' | 'failure' | 'blocked' | 'unknown';
}

export interface AdminUsageFilters {
  userId?: string;
  model?: string;
  groupId?: string;
  capabilityId?: string;
}

export interface AdminUsageAmount {
  estimatedCostUsd: number | null;
  partialEstimatedCostUsd: number;
  inputTokens: number;
  outputTokens: number;
  transactionRows: number;
  unpricedRows: number;
}

export interface AdminUsageModelCall {
  tenantId: string | null;
  tenantIdMissing: boolean;
  userId: string | null;
  clientRequestId: string | null;
  capabilityHubRunId: string | null;
  modelCallRunId: string;
  modelCallSeq: number;
  modelCallToolCallIds: string[] | null;
  matchedToolCallIds: string[];
  toolCallAttributionStatus:
    | 'matched'
    | 'partially_matched'
    | 'unmatched'
    | 'unknown'
    | 'conflict'
    | 'no_tool_calls';
  provider: string | null;
  usageType: string | null;
  moduleCode: string;
  actionCode: string;
  model: string | null;
  conversationId: string | null;
  createdAt: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number | null;
  costBasis: 'configured_rate_estimate' | 'unpriced' | null;
  attributionConflict: boolean;
  jobAttributionConflict?: boolean;
  unpricedRows?: number;
}

export interface AdminUsageSourceBreakdown extends AdminUsageAmount {
  moduleCode: string;
  actionCode: string;
  modelCalls: number;
  unpricedModelCalls: number;
  /** Distinct server generation jobs (one task round), scoped by tenant and user. */
  operationCount: number;
  transactionRowsWithoutCallId: number;
  transactionRowsWithoutOperationId: number;
  unpricedRowsWithoutCallId: number;
}

export interface AdminUsageWorkloadRoundBreakdown {
  workType: string;
  taskRounds: number;
  browserInvolvedRounds: number;
  estimatedCostUsd: number | null;
  partialEstimatedCostUsd: number;
  inputTokens: number;
  outputTokens: number;
  unpricedModelCalls: number;
}

export interface AdminUsageModelCallJob {
  tenantId: string | null;
  tenantIdMissing: boolean;
  userId: string | null;
  capabilityHubRunId: string | null;
  jobAttributionConflict: boolean;
  conversationId: string | null;
  modelCallCount: number;
  inputTokens: number;
  outputTokens: number;
  partialEstimatedCostUsd: number;
  estimatedCostUsd: number | null;
  unpricedCalls: number;
  latestCallAt: string;
}

export interface AdminUsageToolCall {
  messageId: string;
  toolCallId: string;
  name: string | null;
  mcpServerName: string | null;
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'unknown';
  durationMs: number | null;
  createdAt: string;
}

export interface AdminUsageUser extends AdminUsageAmount {
  userId: string;
  name: string;
  username: string | null;
}

export interface AdminUsageModel extends AdminUsageAmount {
  model: string | null;
}

export interface AdminUsageGroup extends AdminUsageAmount {
  groupId: string;
}

export interface AdminUsageCapability extends AdminUsageAmount {
  capabilityId: string;
  operationCount: number;
  operationAttributedCostUsd: number | null;
  partialOperationAttributedCostUsd: number;
  unpricedOperationCount: number;
  averageCostPerOperationUsd: number | null;
}

export interface AdminUsageCapabilityExecution extends AdminUsageAmount {
  capabilityId: string;
  capabilityExecutionId: string;
  operationId: string;
}

export interface AdminUsageDay extends AdminUsageAmount {
  date: string;
  conversationsWithRecordedCost: number;
  conversationsWithRecordedTokenUsage: number;
  conversationAttributedCostUsd: number | null;
  partialConversationAttributedCostUsd: number;
  unpricedConversationRows: number;
  averageCostPerConversationUsd: number | null;
}

export interface AdminUsageProject {
  groupId: string;
  name: string;
}

export interface AdminUsageProjectDirectory {
  projects: AdminUsageProject[];
}

export interface AdminUsageSnapshot extends AdminUsageAmount {
  /** Detail views run only their matching call/job facet; summary fields are placeholders. */
  view?: 'overview' | 'model_calls' | 'model_call_jobs';
  tenantId: string | null;
  scope: string;
  currency: 'USD';
  period: { from: string; to: string; timeZone: 'UTC' };
  source: 'recorded_transactions';
  estimated: true;
  recordingCoverage?: {
    status: 'enabled_for_tenant' | 'disabled_for_tenant' | 'not_assessed_for_system_scope';
    historicalConfigurationKnown: false;
  };
  breakdowns: {
    users: AdminUsageUser[];
    models: AdminUsageModel[];
    groups: AdminUsageGroup[];
    groupsTruncated: boolean;
    capabilities: AdminUsageCapability[];
    capabilitiesTruncated: boolean;
    sourceBreakdowns: AdminUsageSourceBreakdown[];
    workloadRounds: AdminUsageWorkloadRoundBreakdown[];
    executions: AdminUsageCapabilityExecution[];
    executionsTruncated: boolean;
    days: AdminUsageDay[];
    modelCalls: AdminUsageModelCall[];
    modelCallJobs: AdminUsageModelCallJob[];
    toolCalls: AdminUsageToolCall[];
    toolCallsHasMore: boolean;
    modelCallJobsPage: number;
    modelCallJobsHasMore: boolean;
    unassignedToJob: AdminUsageAmount;
    modelCallsPage: number;
    modelCallsPageSize: number;
    modelCallsHasMore: boolean;
    multiGroupScope: AdminUsageAmount;
    unattributed: AdminUsageAmount;
  };
}
