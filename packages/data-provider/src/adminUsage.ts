export interface AdminUsageQuery {
  view?: 'overview' | 'model_calls' | 'model_call_jobs';
  from: string;
  to: string;
  userId?: string;
  model?: string;
  groupId?: string;
  capabilityId?: string;
  capabilityExecutionId?: string;
  operationId?: string;
  subjectType?: string;
  subjectId?: string;
  capabilityHubRunId?: string;
  clientRequestId?: string;
  modelCallRunId?: string;
  modelCallSeq?: number;
  provider?: string;
  usageType?: string;
  modelCallPage?: number;
  modelCallJobsPage?: number;
  modelCallPageSize?: number;
}

export interface AdminUsageFilters {
  userId?: string;
  model?: string;
  groupId?: string;
  capabilityId?: string;
}

export interface AdminUsageModelCall {
  clientRequestId: string | null;
  capabilityHubRunId: string | null;
  modelCallRunId: string;
  modelCallSeq: number;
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
}

export interface AdminUsageSourceBreakdown {
  moduleCode: string;
  actionCode: string;
  estimatedCostUsd: number;
  inputTokens: number;
  outputTokens: number;
  transactionRows: number;
  unpricedRows: number;
  modelCalls: number;
  unpricedModelCalls: number;
  transactionRowsWithoutCallId: number;
  unpricedRowsWithoutCallId: number;
}

export interface AdminUsageModelCallJob {
  capabilityHubRunId: string;
  conversationId: string | null;
  modelCallCount: number;
  inputTokens: number;
  outputTokens: number;
  partialEstimatedCostUsd: number;
  estimatedCostUsd: number | null;
  unpricedCalls: number;
  latestCallAt: string;
}

export interface AdminUsageUser {
  userId: string;
  name: string;
  username: string | null;
}

export interface AdminUsageModel {
  model: string | null;
}

export interface AdminUsageGroup {
  groupId: string;
  estimatedCostUsd: number;
  inputTokens: number;
  outputTokens: number;
  transactionRows: number;
  unpricedRows: number;
}

export interface AdminUsageCapability {
  capabilityId: string;
  estimatedCostUsd: number;
  inputTokens: number;
  outputTokens: number;
  transactionRows: number;
  unpricedRows: number;
  operationCount: number;
  operationAttributedCostUsd: number;
  unpricedOperationCount: number;
  averageCostPerOperationUsd: number | null;
}

export interface AdminUsageCapabilityExecution {
  capabilityId: string;
  capabilityExecutionId: string;
  operationId: string;
  estimatedCostUsd: number;
  inputTokens: number;
  outputTokens: number;
  transactionRows: number;
  unpricedRows: number;
}

export interface AdminUsageDay {
  date: string;
  conversationsWithRecordedTokenUsage: number;
  averageCostPerConversationUsd: number | null;
  unpricedConversationRows: number;
}

export interface AdminUsageSnapshot {
  /** Detail views run only their matching call/job facet; summary fields are placeholders. */
  view?: 'overview' | 'model_calls' | 'model_call_jobs';
  estimatedCostUsd: number;
  inputTokens: number;
  outputTokens: number;
  transactionRows: number;
  unpricedRows: number;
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
    executions: AdminUsageCapabilityExecution[];
    executionsTruncated: boolean;
    days: AdminUsageDay[];
    modelCalls: AdminUsageModelCall[];
    modelCallJobs: AdminUsageModelCallJob[];
    modelCallJobsPage: number;
    modelCallJobsHasMore: boolean;
    unassignedToJob: {
      estimatedCostUsd: number;
      inputTokens: number;
      outputTokens: number;
      transactionRows: number;
      unpricedRows: number;
    };
    modelCallsPage: number;
    modelCallsPageSize: number;
    modelCallsHasMore: boolean;
    multiGroupScope: {
      estimatedCostUsd: number;
      inputTokens: number;
      outputTokens: number;
      transactionRows: number;
      unpricedRows: number;
    };
    unattributed: {
      estimatedCostUsd: number;
      inputTokens: number;
      outputTokens: number;
      transactionRows: number;
      unpricedRows: number;
    };
  };
}
