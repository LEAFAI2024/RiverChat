import { CAPABILITY_USAGE_MODULE_RULES, USAGE_WORKLOAD_RULES } from 'librechat-data-provider';
import type { Model, PipelineStage } from 'mongoose';
import type { ITransaction } from '~/schema/transaction';
import { getTenantId, SYSTEM_TENANT_ID } from '~/config/tenantContext';

const CREDITS_PER_USD = 1_000_000;
const INCOMPLETE_COMPLETION_MULTIPLIER = 1.15;
const MAX_USAGE_BREAKDOWN_ROWS = 100;
const DEFAULT_MODEL_CALL_PAGE_SIZE = 25;
const MAX_MODEL_CALL_PAGE_SIZE = 50;
const MAX_MODEL_CALL_PAGE = 200;
const MAX_TOOL_CALL_MESSAGE_REFS = 50;
const MAX_TOOL_CALL_DETAILS = 200;

function workloadTypeExpression(moduleExpression: string, actionExpression: string) {
  const normalized = (expression: string) => ({
    $cond: [{ $eq: [{ $type: expression }, 'string'] }, { $toLower: expression }, ''],
  });
  const moduleCode = normalized(moduleExpression);
  const actionCode = normalized(actionExpression);
  const isOneOf = (expression: unknown, values: string[]) => ({
    $in: [expression, values],
  });

  return {
    $switch: {
      branches: USAGE_WORKLOAD_RULES.map((rule) => {
        const moduleConditions: object[] = [];
        if (rule.moduleCodes != null) {
          moduleConditions.push(isOneOf(moduleCode, [...rule.moduleCodes]));
        }
        if (rule.modulePrefixes != null) {
          moduleConditions.push({
            $or: rule.modulePrefixes.map((prefix) => ({
              $regexMatch: { input: moduleCode, regex: `^${prefix}` },
            })),
          });
        }
        const conditions: object[] = [
          moduleConditions.length === 1 ? moduleConditions[0] : { $or: moduleConditions },
        ];
        if (rule.actionCodes != null) {
          conditions.push(isOneOf(actionCode, [...rule.actionCodes]));
        }
        return {
          case: conditions.length === 1 ? conditions[0] : { $and: conditions },
          then: rule.category,
        };
      }),
      default: 'source_not_recorded',
    },
  };
}

export interface UsageMetricsQuery {
  view?: 'overview' | 'model_calls' | 'model_call_jobs';
  scope: UsageMetricsScope;
  from: Date;
  to: Date;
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

export type UsageMetricsScope =
  | { kind: 'tenant'; tenantId: string }
  | { kind: 'legacy_unscoped' }
  | { kind: 'system' };

export interface UsageMetricsAmount {
  estimatedCostUsd: number | null;
  partialEstimatedCostUsd: number;
  inputTokens: number;
  outputTokens: number;
  transactionRows: number;
  unpricedRows: number;
}

export interface UsageMetricsUser extends UsageMetricsAmount {
  userId: string;
  name: string;
  username: string | null;
}

export interface UsageMetricsModel extends UsageMetricsAmount {
  model: string | null;
}

export interface UsageMetricsDay extends UsageMetricsAmount {
  date: string;
  conversationsWithRecordedCost: number;
  conversationsWithRecordedTokenUsage: number;
  conversationAttributedCostUsd: number | null;
  partialConversationAttributedCostUsd: number;
  unpricedConversationRows: number;
  averageCostPerConversationUsd: number | null;
}

export interface UsageMetricsGroup extends UsageMetricsAmount {
  groupId: string;
  usersWithRecordedTokenUsage: number;
  conversationsWithRecordedTokenUsage: number;
}

export interface UsageMetricsContext extends UsageMetricsAmount {
  context: string;
}

export interface UsageMetricsCapability extends UsageMetricsAmount {
  capabilityId: string;
  operationCount: number;
  operationAttributedCostUsd: number | null;
  partialOperationAttributedCostUsd: number;
  unpricedOperationCount: number;
  averageCostPerOperationUsd: number | null;
}

export interface UsageMetricsCapabilityDay extends UsageMetricsAmount {
  date: string;
  capabilityId: string;
}

export interface UsageMetricsSubject extends UsageMetricsAmount {
  subjectType: string;
  subjectId: string;
  capabilityId: string;
  operationCount: number;
  operationAttributedCostUsd: number | null;
  partialOperationAttributedCostUsd: number;
  unpricedOperationCount: number;
  averageCostPerOperationUsd: number | null;
}

export interface UsageMetricsCapabilityExecution extends UsageMetricsAmount {
  capabilityId: string;
  capabilityExecutionId: string;
  operationId: string;
}

export interface UsageMetricsModelCall {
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

export interface UsageMetricsSourceBreakdown {
  moduleCode: string;
  actionCode: string;
  estimatedCostUsd: number | null;
  partialEstimatedCostUsd: number;
  inputTokens: number;
  outputTokens: number;
  transactionRows: number;
  unpricedRows: number;
  modelCalls: number;
  operationCount: number;
  unpricedModelCalls: number;
  transactionRowsWithoutCallId: number;
  transactionRowsWithoutOperationId: number;
  unpricedRowsWithoutCallId: number;
}

export interface UsageMetricsWorkloadRoundBreakdown {
  workType: string;
  taskRounds: number;
  browserInvolvedRounds: number;
  estimatedCostUsd: number | null;
  partialEstimatedCostUsd: number;
  inputTokens: number;
  outputTokens: number;
  unpricedModelCalls: number;
}

export interface UsageMetricsModelCallJob {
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

export interface UsageMetricsToolCall {
  messageId: string;
  toolCallId: string;
  name: string | null;
  mcpServerName: string | null;
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'unknown';
  durationMs: number | null;
  createdAt: string;
}

export interface UsageMetricsSnapshot extends UsageMetricsAmount {
  /** Detail views execute only their matching call/job facet; summary fields are placeholders. */
  view?: 'overview' | 'model_calls' | 'model_call_jobs';
  tenantId: string | null;
  scope: UsageMetricsScope['kind'];
  currency: 'USD';
  period: { from: string; to: string; timeZone: 'UTC' };
  source: 'recorded_transactions';
  estimated: true;
  /** Current request config only; historical setting changes are not retained. */
  recordingCoverage?: {
    status: 'enabled_for_tenant' | 'disabled_for_tenant' | 'not_assessed_for_system_scope';
    historicalConfigurationKnown: false;
  };
  /** Distinct identities with recorded prompt/completion usage; not all chat activity. */
  activity: {
    usersWithRecordedTokenUsage: number;
    conversationsWithRecordedTokenUsage: number;
  };
  breakdowns: {
    users: UsageMetricsUser[];
    usersTruncated: boolean;
    models: UsageMetricsModel[];
    modelsTruncated: boolean;
    days: UsageMetricsDay[];
    groups: UsageMetricsGroup[];
    groupsTruncated: boolean;
    contexts: UsageMetricsContext[];
    capabilities: UsageMetricsCapability[];
    capabilitiesTruncated: boolean;
    capabilityDays: UsageMetricsCapabilityDay[];
    subjects: UsageMetricsSubject[];
    subjectsTruncated: boolean;
    executions: UsageMetricsCapabilityExecution[];
    executionsTruncated: boolean;
    modelCalls: UsageMetricsModelCall[];
    sourceBreakdowns: UsageMetricsSourceBreakdown[];
    workloadRounds: UsageMetricsWorkloadRoundBreakdown[];
    modelCallJobs: UsageMetricsModelCallJob[];
    toolCalls: UsageMetricsToolCall[];
    toolCallsHasMore: boolean;
    modelCallJobsPage: number;
    modelCallJobsHasMore: boolean;
    unassignedToJob: UsageMetricsAmount;
    modelCallsPage: number;
    modelCallsPageSize: number;
    modelCallsHasMore: boolean;
    multiGroupScope: UsageMetricsAmount;
    unattributed: UsageMetricsAmount;
  };
}

interface AggregateAmount {
  estimatedCostUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  transactionRows?: number;
  unpricedRows?: number;
}

interface AggregateUser extends AggregateAmount {
  userId: string;
  name: string;
  username: string | null;
}

interface AggregateModel extends AggregateAmount {
  model: string | null;
}

interface AggregateDay extends AggregateAmount {
  date: string;
  conversationsWithRecordedCost?: number;
  conversationsWithRecordedTokenUsage?: number;
  conversationAttributedCostUsd?: number;
  unpricedConversationRows?: number;
}

interface AggregateGroup extends AggregateAmount {
  groupId: string;
}

interface AggregateGroupActivity {
  _id: string;
  count: number;
}

interface AggregateContext extends AggregateAmount {
  context: string;
}

interface AggregateCapability extends AggregateAmount {
  capabilityId: string;
}

interface AggregateCapabilityDay extends AggregateAmount {
  capabilityId: string;
  date: string;
}

interface AggregateSubject extends AggregateAmount {
  capabilityId: string;
  subjectType: string;
  subjectId: string;
}

interface AggregateCapabilityExecution extends AggregateAmount {
  capabilityId: string;
  capabilityExecutionId: string;
  operationId: string;
}

interface AggregateSourceBreakdown extends AggregateAmount {
  moduleCode: string;
  actionCode: string;
  modelCalls?: number;
  operationCount?: number;
  unpricedModelCalls?: number;
  transactionRowsWithoutCallId?: number;
  transactionRowsWithoutOperationId?: number;
  unpricedRowsWithoutCallId?: number;
}

interface AggregateOperationCount {
  _id: string;
  count: number;
  attributedCostUsd: number;
  unpricedCount: number;
}

interface AggregateSubjectOperationCount {
  _id: { capabilityId: string; subjectType: string; subjectId: string };
  count: number;
  attributedCostUsd: number;
  unpricedCount: number;
}

interface AggregateToolCallMessageRef {
  _id: {
    messageId: string;
    conversationId: string;
    user: string;
    tenantId: string | null;
  };
}

interface AggregateToolCall {
  tenantId?: unknown;
  tenantIdMissing?: unknown;
  user?: unknown;
  conversationId?: unknown;
  messageId?: unknown;
  toolCallId?: unknown;
  name?: unknown;
  mcpServerName?: unknown;
  status?: unknown;
  durationMs?: unknown;
  createdAt?: unknown;
}

interface UsageMetricsFacets {
  totals: AggregateAmount[];
  usersWithRecordedTokenUsage: Array<{ count: number }>;
  conversationsWithRecordedTokenUsage: Array<{ count: number }>;
  users: AggregateUser[];
  models: AggregateModel[];
  days: AggregateDay[];
  groups: AggregateGroup[];
  groupUsers: AggregateGroupActivity[];
  groupConversations: AggregateGroupActivity[];
  contexts: AggregateContext[];
  capabilities: AggregateCapability[];
  capabilityDays: AggregateCapabilityDay[];
  capabilityOperations: AggregateOperationCount[];
  subjects: AggregateSubject[];
  executions: AggregateCapabilityExecution[];
  subjectOperations: AggregateSubjectOperationCount[];
  toolCallMessageRefs?: AggregateToolCallMessageRef[];
  toolCallDetails?: AggregateToolCall[];
  sourceBreakdowns: AggregateSourceBreakdown[];
  workloadRounds: Array<{
    workType: string;
    taskRounds: number;
    browserInvolvedRounds: number;
    estimatedCostUsd: number;
    inputTokens: number;
    outputTokens: number;
    unpricedModelCalls: number;
  }>;
  modelCalls: Array<{
    clientRequestId: string | null;
    capabilityHubRunId: string | null;
    modelCallRunId: string;
    modelCallSeq: number;
    modelCallToolCallIdSets?: unknown[];
    messageIds?: unknown[];
    tenantId: string | null;
    tenantIdMissing: boolean;
    userId: string | null;
    provider: string | null;
    usageType: string | null;
    moduleCode: string;
    actionCode: string;
    model: string | null;
    conversationId: string | null;
    createdAt: Date;
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number;
    costBasis: string | null;
    unpricedRows: number;
    attributionConflict: number;
    jobAttributionConflict: number;
  }>;
  modelCallJobs: Array<{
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
    unpricedCalls: number;
    latestCallAt: Date;
  }>;
  unassignedToJob: AggregateAmount[];
  multiGroupScope: AggregateAmount[];
  unattributed: AggregateAmount[];
}

export interface UsageMetricsMethods {
  getUsageMetrics: (query: UsageMetricsQuery) => Promise<UsageMetricsSnapshot>;
}

function amount(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function normalizeAmount(value: AggregateAmount): UsageMetricsAmount {
  const partialEstimatedCostUsd = amount(value.estimatedCostUsd);
  const unpricedRows = amount(value.unpricedRows);
  return {
    estimatedCostUsd: unpricedRows > 0 ? null : partialEstimatedCostUsd,
    partialEstimatedCostUsd,
    inputTokens: amount(value.inputTokens),
    outputTokens: amount(value.outputTokens),
    transactionRows: amount(value.transactionRows),
    unpricedRows,
  };
}

function normalizeCostBasis(value: string | null | undefined): UsageMetricsModelCall['costBasis'] {
  return value === 'configured_rate_estimate' || value === 'unpriced' ? value : null;
}

function normalizeModelCallToolIds(values: unknown[] | undefined): {
  ids: string[] | null;
  status: 'unknown' | 'conflict';
} {
  if (!Array.isArray(values) || values.length === 0) {
    return { ids: null, status: 'unknown' };
  }
  if (values.some((value) => value === null)) {
    return values.length === 1
      ? { ids: null, status: 'unknown' }
      : { ids: null, status: 'conflict' };
  }
  const idSets: string[][] = [];
  for (const value of values) {
    if (
      !Array.isArray(value) ||
      value.some(
        (id) =>
          typeof id !== 'string' ||
          id.length === 0 ||
          id.length > 256 ||
          id.trim() !== id ||
          [...id].some((character) => {
            const code = character.charCodeAt(0);
            return code <= 0x1f || code === 0x7f;
          }),
      )
    ) {
      return { ids: null, status: 'conflict' };
    }
    const ids = value as string[];
    if (new Set(ids).size !== ids.length) {
      return { ids: null, status: 'conflict' };
    }
    idSets.push(ids);
  }
  const signatures = new Set(idSets.map((ids) => JSON.stringify([...ids].sort())));
  if (signatures.size !== 1) {
    return { ids: null, status: 'conflict' };
  }
  return { ids: [...(idSets[0] ?? [])].sort(), status: 'unknown' };
}

function normalizeModelCallMessageId(values: unknown[] | undefined): {
  messageId: string | null;
  conflict: boolean;
} {
  if (!Array.isArray(values) || values.length === 0) {
    return { messageId: null, conflict: false };
  }
  if (values.some((value) => value === null)) {
    return { messageId: null, conflict: values.length > 1 };
  }
  const ids = values.filter((value): value is string => typeof value === 'string' && value !== '');
  return ids.length === values.length && new Set(ids).size === 1
    ? { messageId: ids[0] ?? null, conflict: false }
    : { messageId: null, conflict: true };
}

function modelCallToolJoinKey(scope: {
  tenantId: string | null;
  tenantIdMissing: boolean;
  userId: string | null;
  conversationId: string | null;
  messageId: string;
}): string {
  return JSON.stringify([
    scope.tenantIdMissing,
    scope.tenantId,
    scope.userId,
    scope.conversationId,
    scope.messageId,
  ]);
}

/**
 * Reads the tenant's recorded token transactions and summarizes their configured-price estimate.
 * Transaction rows contain the same USD×1e6 credits used by billing; incomplete-completion rows
 * have LibreChat's internal 15% cancellation surcharge removed for this API-cost estimate.
 */
export function createUsageMetricsMethods(
  mongoose: typeof import('mongoose'),
): UsageMetricsMethods {
  async function getUsageMetrics(query: UsageMetricsQuery): Promise<UsageMetricsSnapshot> {
    const contextTenantId = getTenantId();
    let tenantMatch: Record<string, unknown>;
    let userTenantMatch: Record<string, unknown>;
    if (query.scope.kind === 'tenant') {
      if (
        !query.scope.tenantId ||
        query.scope.tenantId === SYSTEM_TENANT_ID ||
        contextTenantId !== query.scope.tenantId
      ) {
        throw new Error('USAGE_METRICS_TENANT_SCOPE_MISMATCH');
      }
      tenantMatch = { tenantId: query.scope.tenantId };
      userTenantMatch = { tenantId: query.scope.tenantId };
    } else if (query.scope.kind === 'legacy_unscoped') {
      if (contextTenantId !== undefined) {
        throw new Error('USAGE_METRICS_TENANT_SCOPE_MISMATCH');
      }
      tenantMatch = { tenantId: { $exists: false } };
      userTenantMatch = { tenantId: { $exists: false } };
    } else if (query.scope.kind === 'system') {
      if (contextTenantId !== SYSTEM_TENANT_ID) {
        throw new Error('USAGE_METRICS_TENANT_SCOPE_MISMATCH');
      }
      tenantMatch = {};
      userTenantMatch = {};
    } else {
      throw new Error('USAGE_METRICS_TENANT_SCOPE_REQUIRED');
    }
    const tenantIdentityFilterCount = [
      query.usageTenantId != null,
      query.usageTenantUnscoped === true,
      query.usageTenantExplicitNull === true,
    ].filter(Boolean).length;
    if (tenantIdentityFilterCount > 1) {
      throw new Error('USAGE_METRICS_TENANT_SCOPE_MISMATCH');
    }
    if (query.usageTenantId) {
      if (query.scope.kind === 'legacy_unscoped') {
        throw new Error('USAGE_METRICS_TENANT_SCOPE_MISMATCH');
      }
      if (query.scope.kind === 'tenant' && query.scope.tenantId !== query.usageTenantId) {
        throw new Error('USAGE_METRICS_TENANT_SCOPE_MISMATCH');
      }
      tenantMatch = { tenantId: query.usageTenantId };
      userTenantMatch = { tenantId: query.usageTenantId };
    }
    if (query.usageTenantUnscoped) {
      if (query.scope.kind === 'tenant') {
        throw new Error('USAGE_METRICS_TENANT_SCOPE_MISMATCH');
      }
      tenantMatch = { tenantId: { $exists: false } };
      userTenantMatch = { ...tenantMatch };
    }
    if (query.usageTenantExplicitNull) {
      if (query.scope.kind !== 'system') {
        throw new Error('USAGE_METRICS_TENANT_SCOPE_MISMATCH');
      }
      tenantMatch = { tenantId: { $type: 'null' } };
      userTenantMatch = { ...tenantMatch };
    }
    if (query.usageUserId && query.usageUserUnassigned) {
      throw new Error('USAGE_METRICS_USER_SCOPE_MISMATCH');
    }
    if (query.unattributedJob && query.capabilityHubRunId) {
      throw new Error('USAGE_METRICS_JOB_FILTER_MISMATCH');
    }
    if (Boolean(query.sourceModuleCode) !== Boolean(query.sourceActionCode)) {
      throw new Error('USAGE_METRICS_SOURCE_FILTER_MISMATCH');
    }
    if (
      (query.sourceModuleCode || query.sourceActionCode) &&
      (query.view !== 'model_calls' || query.capabilityHubRunId || query.unattributedJob)
    ) {
      throw new Error('USAGE_METRICS_SOURCE_FILTER_MISMATCH');
    }
    if (query.unattributedJob && query.view !== 'model_calls' && query.view !== 'model_call_jobs') {
      throw new Error('USAGE_METRICS_JOB_FILTER_MISMATCH');
    }
    if (
      query.view === 'model_calls' &&
      [
        Boolean(query.capabilityHubRunId),
        Boolean(query.unattributedJob),
        Boolean(query.sourceModuleCode && query.sourceActionCode),
      ].filter(Boolean).length !== 1
    ) {
      throw new Error('USAGE_METRICS_JOB_FILTER_REQUIRED');
    }
    if (
      !(query.from instanceof Date) ||
      Number.isNaN(query.from.getTime()) ||
      !(query.to instanceof Date) ||
      Number.isNaN(query.to.getTime()) ||
      query.from >= query.to
    ) {
      throw new Error('USAGE_METRICS_DATE_RANGE_INVALID');
    }

    const Transaction = mongoose.models.Transaction as Model<ITransaction> | undefined;
    if (!Transaction) {
      throw new Error('USAGE_METRICS_TRANSACTION_MODEL_UNAVAILABLE');
    }

    const match: Record<string, unknown> = {
      ...tenantMatch,
      createdAt: { $gte: query.from, $lt: query.to },
      tokenType: { $in: ['prompt', 'completion'] },
    };
    if (query.userId) {
      if (!mongoose.isObjectIdOrHexString(query.userId)) {
        throw new Error('USAGE_METRICS_USER_ID_INVALID');
      }
      match.user = new mongoose.Types.ObjectId(query.userId);
    }
    if (query.usageUserId) {
      if (!mongoose.isObjectIdOrHexString(query.usageUserId)) {
        throw new Error('USAGE_METRICS_USER_ID_INVALID');
      }
      match.user = new mongoose.Types.ObjectId(query.usageUserId);
    }
    if (query.usageUserUnassigned) {
      match.user = null;
    }
    const reportFilters: Array<{
      key: string;
      expression: Record<string, unknown>;
    }> = [];
    const addExactReportFilter = (key: string, field: string, value: string | number) => {
      reportFilters.push({ key, expression: { $eq: [`$${field}`, value] } });
    };
    if (query.model) addExactReportFilter('model', 'model', query.model);
    const isDerivedModuleCapability = query.capabilityId?.startsWith('module:') === true;
    if (query.capabilityId === 'unclassified') {
      reportFilters.push({
        key: 'capabilityId',
        expression: {
          $or: [
            { $eq: [{ $ifNull: ['$capabilityId', null] }, null] },
            { $eq: ['$capabilityId', ''] },
          ],
        },
      });
    } else if (query.capabilityId && !isDerivedModuleCapability) {
      addExactReportFilter('capabilityId', 'capabilityId', query.capabilityId);
    }
    if (query.capabilityExecutionId) {
      addExactReportFilter(
        'capabilityExecutionId',
        'capabilityExecutionId',
        query.capabilityExecutionId,
      );
    }
    if (query.operationId) addExactReportFilter('operationId', 'operationId', query.operationId);
    if (query.subjectType) addExactReportFilter('subjectType', 'subjectType', query.subjectType);
    if (query.subjectId) addExactReportFilter('subjectId', 'subjectId', query.subjectId);
    if (query.capabilityHubRunId) {
      addExactReportFilter('capabilityHubRunId', 'capabilityHubRunId', query.capabilityHubRunId);
    }
    if (query.clientRequestId) {
      addExactReportFilter('clientRequestId', 'clientRequestId', query.clientRequestId);
    }
    if (query.modelCallRunId) {
      addExactReportFilter('modelCallRunId', 'modelCallRunId', query.modelCallRunId);
    }
    if (query.modelCallSeq != null) {
      addExactReportFilter('modelCallSeq', 'modelCallSeq', query.modelCallSeq);
    }
    if (query.provider) addExactReportFilter('provider', 'provider', query.provider);
    if (query.usageType) addExactReportFilter('usageType', 'usage_type', query.usageType);
    if (query.sourceModuleCode && query.sourceActionCode) {
      const normalizedSourceCode = (field: string, missingValue: string) => ({
        $cond: [
          {
            $and: [
              { $eq: [{ $type: `$${field}` }, 'string'] },
              { $ne: [`$${field}`, ''] },
              { $ne: [`$${field}`, 'unclassified'] },
              { $ne: [`$${field}`, 'legacy_usage'] },
              { $ne: [`$${field}`, 'source_not_persisted'] },
            ],
          },
          { $toLower: `$${field}` },
          missingValue,
        ],
      });
      reportFilters.push(
        {
          key: 'sourceModuleCode',
          expression: {
            $eq: [
              normalizedSourceCode('moduleCode', 'other_integration'),
              query.sourceModuleCode.toLowerCase(),
            ],
          },
        },
        {
          key: 'sourceActionCode',
          expression: {
            $eq: [
              normalizedSourceCode('actionCode', 'source_not_persisted'),
              query.sourceActionCode.toLowerCase(),
            ],
          },
        },
      );
    }
    const modelCallPage = Math.min(
      MAX_MODEL_CALL_PAGE,
      Math.max(0, Math.floor(query.modelCallPage ?? 0)),
    );
    const modelCallJobsPage = Math.min(
      MAX_MODEL_CALL_PAGE,
      Math.max(0, Math.floor(query.modelCallJobsPage ?? 0)),
    );
    const modelCallPageSize = Math.min(
      MAX_MODEL_CALL_PAGE_SIZE,
      Math.max(1, Math.floor(query.modelCallPageSize ?? DEFAULT_MODEL_CALL_PAGE_SIZE)),
    );
    if (query.groupId) {
      if (
        query.groupId.length > 256 ||
        query.groupId.trim() !== query.groupId ||
        query.groupId.includes(String.fromCharCode(0))
      ) {
        throw new Error('USAGE_METRICS_GROUP_ID_INVALID');
      }
    }
    const sourceCodePattern = /^[a-z0-9][a-z0-9._-]{0,31}$/i;
    if (
      (query.sourceModuleCode != null && !sourceCodePattern.test(query.sourceModuleCode)) ||
      (query.sourceActionCode != null && !sourceCodePattern.test(query.sourceActionCode))
    ) {
      throw new Error('USAGE_METRICS_SOURCE_FILTER_INVALID');
    }

    // Filter a call only after its complete in-range transaction set has been checked. A
    // request-ID/source filter must not hide a conflicting row and turn the call into a price.
    const groupFilter: PipelineStage.Facet['$facet'][string] = query.groupId
      ? [{ $match: { groupId: query.groupId, groupScopeType: 'single' } }]
      : [];
    const modelCallJobIdentityFilter: PipelineStage.Facet['$facet'][string] = [];
    const modelCallJobsIdentityFilter: PipelineStage.Facet['$facet'][string] = [];
    if (query.unattributedJob) {
      modelCallJobIdentityFilter.push({ $match: { __callHasJobConflict: 1 } });
      modelCallJobsIdentityFilter.push({
        $match: { hasJobAttributionConflict: true },
      });
    } else if (query.capabilityHubRunId) {
      modelCallJobIdentityFilter.push({
        $match: {
          capabilityHubRunId: query.capabilityHubRunId,
          __callHasJobConflict: 0,
        },
      });
      modelCallJobsIdentityFilter.push({
        $match: {
          capabilityHubRunId: query.capabilityHubRunId,
          hasJobAttributionConflict: false,
        },
      });
    }

    const userModel = mongoose.models.User;
    const userStages: PipelineStage.Facet['$facet'][string] = [
      ...groupFilter,
      {
        $group: {
          _id: '$user',
          estimatedCostUsd: { $sum: '$__canonicalEstimatedCostUsd' },
          inputTokens: {
            $sum: {
              $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0],
            },
          },
          outputTokens: {
            $sum: {
              $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0],
            },
          },
          transactionRows: { $sum: 1 },
          unpricedRows: { $sum: '$__unpriced' },
        },
      },
      { $sort: { estimatedCostUsd: -1, _id: 1 } },
      { $limit: MAX_USAGE_BREAKDOWN_ROWS + 1 },
    ];

    if (userModel) {
      userStages.push(
        {
          $lookup: {
            // MongoDB requires the collection name for $lookup; this only reads model metadata.
            // eslint-disable-next-line no-restricted-syntax
            from: userModel.collection.name,
            let: { usageUserId: '$_id' },
            pipeline: [
              {
                $match: {
                  ...userTenantMatch,
                  $expr: {
                    $and: [
                      { $eq: ['$_id', '$$usageUserId'] },
                      ...(query.scope.kind === 'tenant'
                        ? [{ $eq: ['$tenantId', query.scope.tenantId] }]
                        : []),
                    ],
                  },
                },
              },
              { $project: { _id: 0, name: 1, username: 1 } },
            ],
            as: '__user',
          },
        },
        {
          $project: {
            _id: 0,
            userId: { $toString: '$_id' },
            name: {
              $ifNull: [{ $arrayElemAt: ['$__user.name', 0] }, { $toString: '$_id' }],
            },
            username: {
              $ifNull: [{ $arrayElemAt: ['$__user.username', 0] }, null],
            },
            estimatedCostUsd: 1,
            inputTokens: 1,
            outputTokens: 1,
            transactionRows: 1,
            unpricedRows: 1,
          },
        },
      );
    } else {
      userStages.push({
        $project: {
          _id: 0,
          userId: { $toString: '$_id' },
          name: { $toString: '$_id' },
          username: { $literal: null },
          estimatedCostUsd: 1,
          inputTokens: 1,
          outputTokens: 1,
          transactionRows: 1,
          unpricedRows: 1,
        },
      });
    }

    // Keep the date match before the window to bound the scan. If a call's cost row is
    // outside the selected period, its remaining rows stay unknown instead of implying zero.
    const hasModelCallIdentityExpr = {
      $and: [
        { $eq: [{ $type: '$modelCallRunId' }, 'string'] },
        { $ne: ['$modelCallRunId', ''] },
        { $isNumber: '$modelCallSeq' },
      ],
    };
    const capabilityIdExpr = {
      $cond: [{ $eq: [{ $type: '$capabilityId' }, 'string'] }, { $toLower: '$capabilityId' }, ''],
    };
    const capabilitySourceModuleExpr = {
      $switch: {
        branches: CAPABILITY_USAGE_MODULE_RULES.map(({ prefix, moduleCode }) => ({
          case: {
            $regexMatch: {
              input: capabilityIdExpr,
              regex: `^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
            },
          },
          then: moduleCode,
        })),
        default: null,
      },
    };
    const capabilitySourceSignatureExpr = {
      $let: {
        vars: { moduleCode: capabilitySourceModuleExpr },
        in: {
          $cond: [
            { $ne: ['$$moduleCode', null] },
            {
              moduleCode: '$$moduleCode',
              actionCode: { $concat: ['$$moduleCode', '_related_turn'] },
            },
            null,
          ],
        },
      },
    };
    const sourceBackedCapabilityIdExpr = {
      $cond: [
        {
          $and: [
            { $eq: [{ $type: '$capabilityId' }, 'string'] },
            { $ne: ['$capabilityId', ''] },
            { $ne: ['$capabilityId', 'unclassified'] },
          ],
        },
        '$capabilityId',
        {
          $concat: [
            'module:',
            { $ifNull: ['$__resolvedModuleCode', 'other_integration'] },
            '.',
            { $ifNull: ['$__resolvedActionCode', 'source_not_persisted'] },
          ],
        },
      ],
    };
    const sourceBackedExecutionIdExpr = {
      $cond: [
        {
          $and: [
            { $eq: [{ $type: '$capabilityExecutionId' }, 'string'] },
            { $ne: ['$capabilityExecutionId', ''] },
            { $ne: ['$capabilityExecutionId', 'unclassified'] },
          ],
        },
        '$capabilityExecutionId',
        {
          $concat: [
            'source:',
            { $ifNull: ['$__resolvedModuleCode', 'other_integration'] },
            '.',
            { $ifNull: ['$__resolvedActionCode', 'source_not_persisted'] },
          ],
        },
      ],
    };
    const sourceBackedOperationIdExpr = {
      $cond: [
        {
          $and: [
            { $eq: [{ $type: '$operationId' }, 'string'] },
            { $ne: ['$operationId', ''] },
            { $ne: ['$operationId', 'unclassified'] },
          ],
        },
        '$operationId',
        {
          $concat: [
            'source:',
            { $ifNull: ['$__resolvedModuleCode', 'other_integration'] },
            '.',
            { $ifNull: ['$__resolvedActionCode', 'source_not_persisted'] },
          ],
        },
      ],
    };
    const messageModel = mongoose.models.Message;
    const exactToolNameModules = [
      ['leaf_search_work_categories', 'work_categories'],
      ['leaf_generate_report', 'report_generation'],
      ['leaf_capability_hub', 'capability_hub'],
      ['tool_search', 'tool_discovery'],
      ['web_search', 'web_search'],
      ['file_search', 'filex'],
    ];
    const toolNameModuleBranches = [
      ...exactToolNameModules.map(([toolName, moduleCode]) => ({
        case: { $eq: ['$toolName', toolName] },
        then: moduleCode,
      })),
      ...CAPABILITY_USAGE_MODULE_RULES.map(({ prefix, moduleCode }) => ({
        case: { $eq: [{ $substrCP: ['$toolName', 0, prefix.length] }, prefix] },
        then: moduleCode,
      })),
    ];
    const toolCallSourceLookupStages: PipelineStage[] = messageModel
      ? [
          {
            $lookup: {
              // MongoDB requires the collection name for $lookup; this reads model metadata only.
              // eslint-disable-next-line no-restricted-syntax
              from: messageModel.collection.name,
              let: {
                messageId: '$messageId',
                conversationId: '$conversationId',
                user: '$user',
                tenantId: { $ifNull: ['$tenantId', null] },
                toolIds: '$modelCallToolCallIds',
                needsSourceRecovery: {
                  $or: [
                    {
                      $in: [
                        { $ifNull: ['$moduleCode', null] },
                        [null, '', 'unclassified', 'legacy_usage', 'source_not_recorded'],
                      ],
                    },
                    {
                      $and: [
                        { $eq: ['$moduleCode', 'other_integration'] },
                        { $eq: ['$actionCode', 'source_not_persisted'] },
                      ],
                    },
                    {
                      $and: [
                        { $in: ['$moduleCode', ['agent', 'conversation']] },
                        { $in: ['$actionCode', ['general', 'conversation_turn']] },
                      ],
                    },
                  ],
                },
              },
              pipeline: [
                {
                  $match: {
                    $expr: {
                      $and: [
                        '$$needsSourceRecovery',
                        { $eq: ['$messageId', '$$messageId'] },
                        { $eq: ['$conversationId', '$$conversationId'] },
                        { $eq: [{ $toString: '$user' }, { $toString: '$$user' }] },
                        { $eq: [{ $ifNull: ['$tenantId', null] }, '$$tenantId'] },
                      ],
                    },
                  },
                },
                { $unwind: '$content' },
                {
                  $match: {
                    $expr: {
                      $and: [
                        { $eq: ['$content.type', 'tool_call'] },
                        { $eq: ['$content.tool_call.runStepStatus', 'completed'] },
                        { $isArray: '$$toolIds' },
                        { $in: ['$content.tool_call.id', '$$toolIds'] },
                      ],
                    },
                  },
                },
                {
                  $project: {
                    _id: 0,
                    toolCallId: '$content.tool_call.id',
                    toolName: {
                      $cond: [
                        { $eq: [{ $type: '$content.tool_call.name' }, 'string'] },
                        { $toLower: '$content.tool_call.name' },
                        '',
                      ],
                    },
                    mcpServerName: '$content.tool_call.mcpServerName',
                  },
                },
                {
                  $set: {
                    moduleCode: {
                      $cond: [
                        {
                          $and: [
                            { $eq: [{ $type: '$mcpServerName' }, 'string'] },
                            { $ne: ['$mcpServerName', ''] },
                          ],
                        },
                        'mcp',
                        {
                          $switch: {
                            branches: toolNameModuleBranches,
                            default: null,
                          },
                        },
                      ],
                    },
                  },
                },
                { $match: { moduleCode: { $type: 'string' } } },
              ],
              as: '__exactToolCallSources',
            },
          },
          {
            $set: {
              __matchedToolCallIds: {
                $map: {
                  input: '$__exactToolCallSources',
                  as: 'source',
                  in: '$$source.toolCallId',
                },
              },
              __toolCallSourceModules: {
                $setUnion: [
                  {
                    $map: {
                      input: '$__exactToolCallSources',
                      as: 'source',
                      in: '$$source.moduleCode',
                    },
                  },
                  [],
                ],
              },
            },
          },
          {
            $set: {
              __toolCallSourceComplete: {
                $cond: [
                  { $isArray: '$modelCallToolCallIds' },
                  {
                    $and: [
                      { $gt: [{ $size: '$modelCallToolCallIds' }, 0] },
                      {
                        $eq: [
                          { $size: '$modelCallToolCallIds' },
                          { $size: { $setUnion: ['$modelCallToolCallIds', []] } },
                        ],
                      },
                      {
                        $eq: [
                          { $size: '$__matchedToolCallIds' },
                          { $size: { $setUnion: ['$__matchedToolCallIds', []] } },
                        ],
                      },
                      {
                        $setEquals: ['$modelCallToolCallIds', '$__matchedToolCallIds'],
                      },
                    ],
                  },
                  false,
                ],
              },
            },
          },
          {
            $set: {
              __toolCallDerivedSource: {
                $cond: [
                  '$__toolCallSourceComplete',
                  {
                    $cond: [
                      { $gt: [{ $size: '$__toolCallSourceModules' }, 1] },
                      { moduleCode: 'multi_tool', actionCode: 'mixed_task_round' },
                      {
                        moduleCode: { $arrayElemAt: ['$__toolCallSourceModules', 0] },
                        actionCode: {
                          $concat: [
                            { $arrayElemAt: ['$__toolCallSourceModules', 0] },
                            '_related_turn',
                          ],
                        },
                      },
                    ],
                  },
                  null,
                ],
              },
            },
          },
        ]
      : [];
    const persistedCallSourceIsValidExpr = {
      $and: [
        { $eq: [{ $type: '$moduleCode' }, 'string'] },
        { $ne: ['$moduleCode', ''] },
        { $ne: ['$moduleCode', 'unclassified'] },
        { $ne: ['$moduleCode', 'legacy_usage'] },
        {
          $not: [
            {
              $and: [
                { $eq: ['$moduleCode', 'other_integration'] },
                { $eq: ['$actionCode', 'source_not_persisted'] },
              ],
            },
          ],
        },
        { $eq: [{ $type: '$actionCode' }, 'string'] },
        { $ne: ['$actionCode', ''] },
        { $ne: ['$actionCode', 'unclassified'] },
        { $ne: ['$actionCode', 'source_not_persisted'] },
        {
          $not: [
            {
              $and: [
                { $eq: ['$moduleCode', '$actionCode'] },
                { $regexMatch: { input: '$moduleCode', regex: '\\.' } },
                { $ne: [capabilitySourceModuleExpr, null] },
              ],
            },
          ],
        },
      ],
    };
    const persistedCallSourceExpr = {
      $cond: [
        persistedCallSourceIsValidExpr,
        { moduleCode: '$moduleCode', actionCode: '$actionCode' },
        capabilitySourceSignatureExpr,
      ],
    };
    const callSourceRecoveryNeededExpr = {
      $or: [
        {
          $in: [
            { $ifNull: ['$moduleCode', null] },
            [
              null,
              '',
              'agent',
              'chat',
              'conversation',
              'legacy_usage',
              'source_not_recorded',
              'unclassified',
            ],
          ],
        },
        {
          $and: [
            { $eq: ['$moduleCode', 'other_integration'] },
            { $eq: ['$actionCode', 'source_not_persisted'] },
          ],
        },
      ],
    };
    const useExactToolCallSourceExpr = {
      $and: [
        { $ne: ['$__toolCallDerivedSource', null] },
        { $in: [capabilitySourceModuleExpr, [null, 'conversation']] },
        callSourceRecoveryNeededExpr,
      ],
    };
    // Provider run/sequence pairs can repeat across server requests; clientRequestId is part of
    // every aggregation key so those calls keep their own source and cost records.
    const pipeline: PipelineStage[] = [
      { $match: match },
      {
        $set: {
          __tokens: { $abs: { $ifNull: ['$rawAmount', 0] } },
          __unpriced: {
            $cond: [
              { $eq: ['$costBasis', 'unpriced'] },
              1,
              {
                $cond: [
                  { $eq: [{ $type: '$costBasis' }, 'string'] },
                  { $cond: [{ $isNumber: '$tokenValue' }, 0, 1] },
                  { $cond: [{ $isNumber: '$tokenValue' }, 0, 1] },
                ],
              },
            ],
          },
          __estimatedCostUsd: {
            $cond: [
              { $eq: ['$costBasis', 'unpriced'] },
              0,
              {
                $cond: [
                  { $isNumber: '$tokenValue' },
                  {
                    $divide: [
                      { $abs: '$tokenValue' },
                      {
                        $cond: [
                          {
                            $and: [
                              { $eq: ['$tokenType', 'completion'] },
                              { $eq: ['$context', 'incomplete'] },
                            ],
                          },
                          CREDITS_PER_USD * INCOMPLETE_COMPLETION_MULTIPLIER,
                          CREDITS_PER_USD,
                        ],
                      },
                    ],
                  },
                  0,
                ],
              },
            ],
          },
          __day: {
            $dateToString: {
              format: '%Y-%m-%d',
              date: '$createdAt',
              timezone: 'UTC',
            },
          },
        },
      },
      ...toolCallSourceLookupStages,
      ...(reportFilters.length > 0
        ? [
            {
              $set: Object.fromEntries(
                reportFilters.map(({ key, expression }) => [
                  `__rowMatches_${key}`,
                  { $cond: [expression, 1, 0] },
                ]),
              ),
            } as PipelineStage,
          ]
        : []),
      {
        $setWindowFields: {
          partitionBy: {
            tenantId: { $ifNull: ['$tenantId', null] },
            tenantIdMissing: { $eq: [{ $type: '$tenantId' }, 'missing'] },
            user: { $ifNull: ['$user', null] },
            hasCallId: hasModelCallIdentityExpr,
            clientRequestId: { $ifNull: ['$clientRequestId', null] },
            runId: {
              $cond: [hasModelCallIdentityExpr, '$modelCallRunId', '$_id'],
            },
            seq: {
              $cond: [hasModelCallIdentityExpr, '$modelCallSeq', null],
            },
          },
          sortBy: { _id: 1 },
          output: {
            __callRowNumber: { $documentNumber: {} },
            ...Object.fromEntries(
              reportFilters.map(({ key }) => [
                `__callMatches_${key}`,
                {
                  $max: `$__rowMatches_${key}`,
                  window: { documents: ['unbounded', 'unbounded'] },
                },
              ]),
            ),
            __callEstimateUsd: {
              $max: {
                $cond: [{ $isNumber: '$estimatedCallCostUsd' }, '$estimatedCallCostUsd', null],
              },
              window: { documents: ['unbounded', 'unbounded'] },
            },
            __callHasConfiguredCostBasis: {
              $max: {
                $cond: [{ $eq: ['$costBasis', 'configured_rate_estimate'] }, 1, 0],
              },
              window: { documents: ['unbounded', 'unbounded'] },
            },
            __callHasUnpricedCostBasis: {
              $max: { $cond: [{ $eq: ['$costBasis', 'unpriced'] }, 1, 0] },
              window: { documents: ['unbounded', 'unbounded'] },
            },
            __callLegacyEstimatedCostUsd: {
              $sum: '$__estimatedCostUsd',
              window: { documents: ['unbounded', 'unbounded'] },
            },
            __callSourceSignatures: {
              $addToSet: {
                $cond: [
                  useExactToolCallSourceExpr,
                  '$__toolCallDerivedSource',
                  persistedCallSourceExpr,
                ],
              },
              window: { documents: ['unbounded', 'unbounded'] },
            },
            __callAttributionSignatures: {
              $addToSet: {
                // Only disagreements that can change the selected rate make a
                // call unpriced. Scope, module, operation and context metadata
                // are joined separately and must not erase its known cost.
                model: { $ifNull: ['$model', null] },
                provider: { $ifNull: ['$provider', null] },
                usageType: { $ifNull: ['$usage_type', null] },
              },
              window: { documents: ['unbounded', 'unbounded'] },
            },
            __callJobIds: {
              $addToSet: { $ifNull: ['$capabilityHubRunId', null] },
              window: { documents: ['unbounded', 'unbounded'] },
            },
            __callEstimateMin: {
              $min: {
                $cond: [{ $isNumber: '$estimatedCallCostUsd' }, '$estimatedCallCostUsd', null],
              },
              window: { documents: ['unbounded', 'unbounded'] },
            },
            __callEstimateMax: {
              $max: {
                $cond: [{ $isNumber: '$estimatedCallCostUsd' }, '$estimatedCallCostUsd', null],
              },
              window: { documents: ['unbounded', 'unbounded'] },
            },
          },
        },
      },
      {
        $set: {
          __callHasSourceConflict: {
            $cond: [
              {
                $gt: [
                  {
                    $size: {
                      $filter: {
                        input: '$__callSourceSignatures',
                        as: 'source',
                        cond: { $ne: ['$$source', null] },
                      },
                    },
                  },
                  1,
                ],
              },
              1,
              0,
            ],
          },
          __callHasJobConflict: {
            $cond: [{ $gt: [{ $size: '$__callJobIds' }, 1] }, 1, 0],
          },
          __callHasAttributionConflict: {
            $cond: [
              {
                $or: [
                  { $gt: [{ $size: '$__callAttributionSignatures' }, 1] },
                  {
                    $and: [
                      { $eq: ['$__callHasConfiguredCostBasis', 1] },
                      { $eq: ['$__callHasUnpricedCostBasis', 1] },
                    ],
                  },
                  { $ne: ['$__callEstimateMin', '$__callEstimateMax'] },
                ],
              },
              1,
              0,
            ],
          },
        },
      },
      {
        $setWindowFields: {
          partitionBy: {
            tenantId: { $ifNull: ['$tenantId', null] },
            tenantIdMissing: { $eq: [{ $type: '$tenantId' }, 'missing'] },
            user: { $ifNull: ['$user', null] },
            hasCallId: hasModelCallIdentityExpr,
            runId: { $cond: [hasModelCallIdentityExpr, '$modelCallRunId', '$_id'] },
            seq: { $cond: [hasModelCallIdentityExpr, '$modelCallSeq', null] },
          },
          output: {
            __requestIdsForModelCall: {
              $addToSet: { $ifNull: ['$clientRequestId', null] },
              window: { documents: ['unbounded', 'unbounded'] },
            },
          },
        },
      },
      {
        $set: {
          __callHasRequestCollision: {
            $cond: [{ $gt: [{ $size: '$__requestIdsForModelCall' }, 1] }, 1, 0],
          },
        },
      },
      {
        $set: {
          __resolvedSourceSignatures: {
            $filter: {
              input: '$__callSourceSignatures',
              as: 'source',
              cond: { $ne: ['$$source', null] },
            },
          },
        },
      },
      {
        $set: {
          __resolvedModuleCode: {
            $cond: [
              { $gt: [{ $size: '$__resolvedSourceSignatures' }, 1] },
              'multi_tool',
              {
                $cond: [
                  { $eq: [{ $size: '$__resolvedSourceSignatures' }, 1] },
                  { $arrayElemAt: ['$__resolvedSourceSignatures.moduleCode', 0] },
                  'legacy_usage',
                ],
              },
            ],
          },
          __resolvedActionCode: {
            $cond: [
              { $gt: [{ $size: '$__resolvedSourceSignatures' }, 1] },
              'mixed_task_round',
              {
                $cond: [
                  { $eq: [{ $size: '$__resolvedSourceSignatures' }, 1] },
                  { $arrayElemAt: ['$__resolvedSourceSignatures.actionCode', 0] },
                  'source_not_persisted',
                ],
              },
            ],
          },
        },
      },
      {
        $setWindowFields: {
          partitionBy: {
            tenantId: { $ifNull: ['$tenantId', null] },
            tenantIdMissing: { $eq: [{ $type: '$tenantId' }, 'missing'] },
            user: { $ifNull: ['$user', null] },
            hasHubRun: {
              $and: [
                { $eq: [{ $type: '$capabilityHubRunId' }, 'string'] },
                { $ne: ['$capabilityHubRunId', ''] },
              ],
            },
            capabilityHubRunId: { $ifNull: ['$capabilityHubRunId', null] },
          },
          output: {
            __taskSourceSignatureSets: {
              $addToSet: {
                $cond: [
                  {
                    $and: [
                      { $eq: [{ $type: '$capabilityHubRunId' }, 'string'] },
                      { $ne: ['$capabilityHubRunId', ''] },
                    ],
                  },
                  '$__resolvedSourceSignatures',
                  [],
                ],
              },
              window: { documents: ['unbounded', 'unbounded'] },
            },
          },
        },
      },
      {
        $set: {
          __taskSourceSignatures: {
            $reduce: {
              input: '$__taskSourceSignatureSets',
              initialValue: [],
              in: { $setUnion: ['$$value', '$$this'] },
            },
          },
        },
      },
      {
        $set: {
          __resolvedModuleCode: {
            $cond: [
              {
                $not: [{ $in: ['$__resolvedModuleCode', ['legacy_usage', 'unclassified']] }],
              },
              '$__resolvedModuleCode',
              {
                $cond: [
                  { $gt: [{ $size: '$__taskSourceSignatures' }, 1] },
                  'multi_tool',
                  {
                    $cond: [
                      { $eq: [{ $size: '$__taskSourceSignatures' }, 1] },
                      { $arrayElemAt: ['$__taskSourceSignatures.moduleCode', 0] },
                      'other_integration',
                    ],
                  },
                ],
              },
            ],
          },
          __resolvedActionCode: {
            $cond: [
              {
                $not: [
                  {
                    $in: ['$__resolvedActionCode', ['source_not_persisted', 'unclassified']],
                  },
                ],
              },
              '$__resolvedActionCode',
              {
                $cond: [
                  { $gt: [{ $size: '$__taskSourceSignatures' }, 1] },
                  'mixed_task_round',
                  {
                    $cond: [
                      { $eq: [{ $size: '$__taskSourceSignatures' }, 1] },
                      { $arrayElemAt: ['$__taskSourceSignatures.actionCode', 0] },
                      'source_not_persisted',
                    ],
                  },
                ],
              },
            ],
          },
        },
      },
      ...(isDerivedModuleCapability
        ? [
            {
              $match: {
                $expr: {
                  $eq: [sourceBackedCapabilityIdExpr, query.capabilityId],
                },
              },
            } as PipelineStage,
          ]
        : []),
      {
        $set: {
          __canonicalEstimatedCostUsd: {
            $cond: [
              { $eq: ['$__callHasAttributionConflict', 1] },
              0,
              {
                $cond: [
                  {
                    $and: [
                      { $eq: [{ $type: '$modelCallRunId' }, 'string'] },
                      { $ne: ['$modelCallRunId', ''] },
                      { $isNumber: '$modelCallSeq' },
                    ],
                  },
                  {
                    $cond: [
                      { $eq: ['$__callHasConfiguredCostBasis', 1] },
                      {
                        $cond: [
                          {
                            $and: [
                              { $eq: ['$__callRowNumber', 1] },
                              { $isNumber: '$__callEstimateUsd' },
                            ],
                          },
                          '$__callEstimateUsd',
                          0,
                        ],
                      },
                      {
                        $cond: [
                          { $eq: ['$__callHasUnpricedCostBasis', 1] },
                          0,
                          {
                            $cond: [
                              { $eq: ['$__callRowNumber', 1] },
                              '$__callLegacyEstimatedCostUsd',
                              0,
                            ],
                          },
                        ],
                      },
                    ],
                  },
                  '$__estimatedCostUsd',
                ],
              },
            ],
          },
          __unpriced: {
            $cond: [
              { $eq: ['$__callHasAttributionConflict', 1] },
              1,
              {
                $cond: [
                  {
                    $and: [
                      { $eq: [{ $type: '$modelCallRunId' }, 'string'] },
                      { $ne: ['$modelCallRunId', ''] },
                      { $isNumber: '$modelCallSeq' },
                    ],
                  },
                  {
                    $cond: [
                      { $eq: ['$__callHasConfiguredCostBasis', 1] },
                      { $cond: [{ $isNumber: '$__callEstimateUsd' }, 0, 1] },
                      {
                        $cond: [{ $eq: ['$__callHasUnpricedCostBasis', 1] }, 1, '$__unpriced'],
                      },
                    ],
                  },
                  '$__unpriced',
                ],
              },
            ],
          },
        },
      },
      ...(reportFilters.length > 0
        ? [
            {
              $match: {
                $expr: {
                  $and: reportFilters.map(({ key }) => ({
                    $cond: [
                      hasModelCallIdentityExpr,
                      { $eq: [`$__callMatches_${key}`, 1] },
                      { $eq: [`$__rowMatches_${key}`, 1] },
                    ],
                  })),
                },
              },
            } as PipelineStage,
          ]
        : []),
      {
        $facet: {
          usersWithRecordedTokenUsage: [
            ...groupFilter,
            { $match: { user: { $type: 'objectId' } } },
            { $group: { _id: '$user' } },
            { $count: 'count' },
          ],
          conversationsWithRecordedTokenUsage: [
            ...groupFilter,
            { $match: { conversationId: { $type: 'string', $ne: '' } } },
            { $group: { _id: '$conversationId' } },
            { $count: 'count' },
          ],
          totals: [
            ...groupFilter,
            {
              $group: {
                _id: null,
                estimatedCostUsd: { $sum: '$__canonicalEstimatedCostUsd' },
                inputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0],
                  },
                },
                outputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0],
                  },
                },
                transactionRows: { $sum: 1 },
                unpricedRows: { $sum: '$__unpriced' },
              },
            },
          ],
          users: userStages,
          models: [
            ...groupFilter,
            {
              $group: {
                _id: '$model',
                estimatedCostUsd: { $sum: '$__canonicalEstimatedCostUsd' },
                inputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0],
                  },
                },
                outputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0],
                  },
                },
                transactionRows: { $sum: 1 },
                unpricedRows: { $sum: '$__unpriced' },
              },
            },
            { $sort: { estimatedCostUsd: -1, _id: 1 } },
            { $limit: MAX_USAGE_BREAKDOWN_ROWS + 1 },
            {
              $project: {
                _id: 0,
                model: '$_id',
                estimatedCostUsd: 1,
                inputTokens: 1,
                outputTokens: 1,
                transactionRows: 1,
                unpricedRows: 1,
              },
            },
          ],
          days: [
            ...groupFilter,
            {
              $group: {
                _id: {
                  date: '$__day',
                  conversationId: {
                    $cond: [
                      {
                        $and: [
                          { $eq: [{ $type: '$conversationId' }, 'string'] },
                          { $ne: ['$conversationId', ''] },
                        ],
                      },
                      '$conversationId',
                      null,
                    ],
                  },
                },
                estimatedCostUsd: { $sum: '$__canonicalEstimatedCostUsd' },
                conversationAttributedCostUsd: {
                  $sum: {
                    $cond: [
                      {
                        $and: [
                          { $eq: [{ $type: '$conversationId' }, 'string'] },
                          { $ne: ['$conversationId', ''] },
                        ],
                      },
                      '$__canonicalEstimatedCostUsd',
                      0,
                    ],
                  },
                },
                unpricedConversationRows: {
                  $sum: {
                    $cond: [
                      {
                        $and: [
                          { $eq: [{ $type: '$conversationId' }, 'string'] },
                          { $ne: ['$conversationId', ''] },
                          { $eq: ['$__unpriced', 1] },
                        ],
                      },
                      1,
                      0,
                    ],
                  },
                },
                conversationsWithRecordedCost: {
                  $max: {
                    $cond: [
                      {
                        $and: [
                          { $eq: [{ $type: '$conversationId' }, 'string'] },
                          { $ne: ['$conversationId', ''] },
                          { $isNumber: '$tokenValue' },
                        ],
                      },
                      1,
                      0,
                    ],
                  },
                },
                inputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0],
                  },
                },
                outputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0],
                  },
                },
                transactionRows: { $sum: 1 },
                unpricedRows: { $sum: '$__unpriced' },
              },
            },
            {
              $group: {
                _id: '$_id.date',
                estimatedCostUsd: { $sum: '$estimatedCostUsd' },
                conversationAttributedCostUsd: {
                  $sum: '$conversationAttributedCostUsd',
                },
                unpricedConversationRows: { $sum: '$unpricedConversationRows' },
                conversationsWithRecordedCost: {
                  $sum: '$conversationsWithRecordedCost',
                },
                conversationsWithRecordedTokenUsage: {
                  $sum: {
                    $cond: [{ $ne: ['$_id.conversationId', null] }, 1, 0],
                  },
                },
                inputTokens: { $sum: '$inputTokens' },
                outputTokens: { $sum: '$outputTokens' },
                transactionRows: { $sum: '$transactionRows' },
                unpricedRows: { $sum: '$unpricedRows' },
              },
            },
            { $sort: { _id: 1 } },
            {
              $project: {
                _id: 0,
                date: '$_id',
                estimatedCostUsd: 1,
                conversationAttributedCostUsd: 1,
                unpricedConversationRows: 1,
                conversationsWithRecordedCost: 1,
                conversationsWithRecordedTokenUsage: 1,
                inputTokens: 1,
                outputTokens: 1,
                transactionRows: 1,
                unpricedRows: 1,
              },
            },
          ],
          groups: [
            ...groupFilter,
            {
              $match: {
                groupId: { $type: 'string', $ne: '' },
                groupScopeType: 'single',
              },
            },
            {
              $group: {
                _id: '$groupId',
                estimatedCostUsd: { $sum: '$__canonicalEstimatedCostUsd' },
                inputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0],
                  },
                },
                outputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0],
                  },
                },
                transactionRows: { $sum: 1 },
                unpricedRows: { $sum: '$__unpriced' },
              },
            },
            { $sort: { estimatedCostUsd: -1, _id: 1 } },
            { $limit: MAX_USAGE_BREAKDOWN_ROWS + 1 },
            {
              $project: {
                _id: 0,
                groupId: '$_id',
                estimatedCostUsd: 1,
                inputTokens: 1,
                outputTokens: 1,
                transactionRows: 1,
                unpricedRows: 1,
              },
            },
          ],
          groupUsers: [
            ...groupFilter,
            {
              $match: {
                groupId: { $type: 'string', $ne: '' },
                groupScopeType: 'single',
                user: { $type: 'objectId' },
              },
            },
            { $group: { _id: { groupId: '$groupId', user: '$user' } } },
            { $group: { _id: '$_id.groupId', count: { $sum: 1 } } },
          ],
          groupConversations: [
            ...groupFilter,
            {
              $match: {
                groupId: { $type: 'string', $ne: '' },
                groupScopeType: 'single',
                conversationId: { $type: 'string', $ne: '' },
              },
            },
            {
              $group: {
                _id: { groupId: '$groupId', conversationId: '$conversationId' },
              },
            },
            { $group: { _id: '$_id.groupId', count: { $sum: 1 } } },
          ],
          contexts: [
            ...groupFilter,
            {
              $group: {
                _id: { $ifNull: ['$context', 'unclassified'] },
                estimatedCostUsd: { $sum: '$__canonicalEstimatedCostUsd' },
                inputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0],
                  },
                },
                outputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0],
                  },
                },
                transactionRows: { $sum: 1 },
                unpricedRows: { $sum: '$__unpriced' },
              },
            },
            { $sort: { estimatedCostUsd: -1, _id: 1 } },
            {
              $project: {
                _id: 0,
                context: '$_id',
                estimatedCostUsd: 1,
                inputTokens: 1,
                outputTokens: 1,
                transactionRows: 1,
                unpricedRows: 1,
              },
            },
          ],
          capabilities: [
            ...groupFilter,
            {
              $group: {
                _id: sourceBackedCapabilityIdExpr,
                estimatedCostUsd: { $sum: '$__canonicalEstimatedCostUsd' },
                inputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0],
                  },
                },
                outputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0],
                  },
                },
                transactionRows: { $sum: 1 },
                unpricedRows: { $sum: '$__unpriced' },
              },
            },
            { $sort: { estimatedCostUsd: -1, _id: 1 } },
            { $limit: MAX_USAGE_BREAKDOWN_ROWS + 1 },
            {
              $project: {
                _id: 0,
                capabilityId: '$_id',
                estimatedCostUsd: 1,
                inputTokens: 1,
                outputTokens: 1,
                transactionRows: 1,
                unpricedRows: 1,
              },
            },
          ],
          capabilityDays: [
            ...groupFilter,
            {
              $group: {
                _id: {
                  date: '$__day',
                  capabilityId: sourceBackedCapabilityIdExpr,
                },
                estimatedCostUsd: { $sum: '$__canonicalEstimatedCostUsd' },
                inputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0],
                  },
                },
                outputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0],
                  },
                },
                transactionRows: { $sum: 1 },
                unpricedRows: { $sum: '$__unpriced' },
              },
            },
            { $sort: { '_id.date': 1, '_id.capabilityId': 1 } },
            {
              $project: {
                _id: 0,
                date: '$_id.date',
                capabilityId: '$_id.capabilityId',
                estimatedCostUsd: 1,
                inputTokens: 1,
                outputTokens: 1,
                transactionRows: 1,
                unpricedRows: 1,
              },
            },
          ],
          capabilityOperations: [
            ...groupFilter,
            { $match: { operationId: { $type: 'string', $ne: '' } } },
            {
              $group: {
                _id: {
                  tenantId: { $ifNull: ['$tenantId', null] },
                  user: { $ifNull: ['$user', null] },
                  capabilityId: sourceBackedCapabilityIdExpr,
                  operationId: '$operationId',
                },
                estimatedCostUsd: { $sum: '$__canonicalEstimatedCostUsd' },
                unpricedRows: { $sum: '$__unpriced' },
              },
            },
            {
              $group: {
                _id: '$_id.capabilityId',
                count: { $sum: 1 },
                attributedCostUsd: { $sum: '$estimatedCostUsd' },
                unpricedCount: {
                  $sum: { $cond: [{ $gt: ['$unpricedRows', 0] }, 1, 0] },
                },
              },
            },
          ],
          subjects: [
            ...groupFilter,
            {
              $match: {
                subjectType: { $type: 'string', $ne: '' },
                subjectId: { $type: 'string', $ne: '' },
              },
            },
            {
              $group: {
                _id: {
                  capabilityId: sourceBackedCapabilityIdExpr,
                  subjectType: '$subjectType',
                  subjectId: '$subjectId',
                },
                estimatedCostUsd: { $sum: '$__canonicalEstimatedCostUsd' },
                inputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0],
                  },
                },
                outputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0],
                  },
                },
                transactionRows: { $sum: 1 },
                unpricedRows: { $sum: '$__unpriced' },
              },
            },
            {
              $sort: {
                estimatedCostUsd: -1,
                '_id.subjectType': 1,
                '_id.subjectId': 1,
              },
            },
            { $limit: MAX_USAGE_BREAKDOWN_ROWS + 1 },
            {
              $project: {
                _id: 0,
                capabilityId: '$_id.capabilityId',
                subjectType: '$_id.subjectType',
                subjectId: '$_id.subjectId',
                estimatedCostUsd: 1,
                inputTokens: 1,
                outputTokens: 1,
                transactionRows: 1,
                unpricedRows: 1,
              },
            },
          ],
          executions: [
            ...groupFilter,
            {
              $group: {
                _id: {
                  capabilityId: sourceBackedCapabilityIdExpr,
                  capabilityExecutionId: sourceBackedExecutionIdExpr,
                  operationId: sourceBackedOperationIdExpr,
                },
                estimatedCostUsd: { $sum: '$__canonicalEstimatedCostUsd' },
                inputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0],
                  },
                },
                outputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0],
                  },
                },
                transactionRows: { $sum: 1 },
                unpricedRows: { $sum: '$__unpriced' },
              },
            },
            { $sort: { estimatedCostUsd: -1, '_id.operationId': 1 } },
            { $limit: MAX_USAGE_BREAKDOWN_ROWS + 1 },
            {
              $project: {
                _id: 0,
                capabilityId: '$_id.capabilityId',
                capabilityExecutionId: '$_id.capabilityExecutionId',
                operationId: '$_id.operationId',
                estimatedCostUsd: 1,
                inputTokens: 1,
                outputTokens: 1,
                transactionRows: 1,
                unpricedRows: 1,
              },
            },
          ],
          sourceBreakdowns: [
            ...groupFilter,
            {
              $group: {
                _id: {
                  tenantId: { $ifNull: ['$tenantId', null] },
                  tenantIdMissing: { $eq: [{ $type: '$tenantId' }, 'missing'] },
                  user: { $ifNull: ['$user', null] },
                  capabilityHubRunId: {
                    $cond: [
                      {
                        $and: [
                          { $eq: ['$__callHasJobConflict', 0] },
                          { $eq: [{ $type: '$user' }, 'objectId'] },
                          { $eq: [{ $type: '$capabilityHubRunId' }, 'string'] },
                          { $ne: ['$capabilityHubRunId', ''] },
                        ],
                      },
                      '$capabilityHubRunId',
                      null,
                    ],
                  },
                  moduleCode: {
                    $ifNull: ['$__resolvedModuleCode', 'other_integration'],
                  },
                  actionCode: {
                    $ifNull: ['$__resolvedActionCode', 'source_not_persisted'],
                  },
                  hasModelCall: {
                    $and: [
                      { $eq: [{ $type: '$modelCallRunId' }, 'string'] },
                      { $ne: ['$modelCallRunId', ''] },
                      { $isNumber: '$modelCallSeq' },
                    ],
                  },
                  hasOperation: {
                    $and: [
                      { $eq: ['$__callHasJobConflict', 0] },
                      { $eq: [{ $type: '$user' }, 'objectId'] },
                      { $eq: [{ $type: '$capabilityHubRunId' }, 'string'] },
                      { $ne: ['$capabilityHubRunId', ''] },
                    ],
                  },
                  clientRequestId: {
                    $cond: [
                      {
                        $and: [
                          { $eq: [{ $type: '$modelCallRunId' }, 'string'] },
                          { $ne: ['$modelCallRunId', ''] },
                          { $isNumber: '$modelCallSeq' },
                        ],
                      },
                      { $ifNull: ['$clientRequestId', null] },
                      null,
                    ],
                  },
                  hasRequestCollision: '$__callHasRequestCollision',
                  runId: {
                    $cond: [
                      {
                        $and: [
                          { $eq: [{ $type: '$modelCallRunId' }, 'string'] },
                          { $ne: ['$modelCallRunId', ''] },
                          { $isNumber: '$modelCallSeq' },
                        ],
                      },
                      '$modelCallRunId',
                      null,
                    ],
                  },
                  seq: {
                    $cond: [
                      {
                        $and: [
                          { $eq: [{ $type: '$modelCallRunId' }, 'string'] },
                          { $ne: ['$modelCallRunId', ''] },
                          { $isNumber: '$modelCallSeq' },
                        ],
                      },
                      '$modelCallSeq',
                      null,
                    ],
                  },
                  legacyRowId: {
                    $cond: [
                      {
                        $and: [
                          { $eq: [{ $type: '$modelCallRunId' }, 'string'] },
                          { $ne: ['$modelCallRunId', ''] },
                          { $isNumber: '$modelCallSeq' },
                        ],
                      },
                      null,
                      '$_id',
                    ],
                  },
                },
                configuredCallCostUsd: { $max: '$estimatedCallCostUsd' },
                legacyEstimatedCostUsd: { $sum: '$__estimatedCostUsd' },
                attributionConflicts: { $max: '$__callHasAttributionConflict' },
                costBases: { $addToSet: '$costBasis' },
                inputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0],
                  },
                },
                outputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0],
                  },
                },
                transactionRows: { $sum: 1 },
                unpricedRows: { $sum: '$__unpriced' },
              },
            },
            {
              $set: {
                estimatedCostUsd: {
                  $cond: [
                    { $gt: ['$attributionConflicts', 0] },
                    0,
                    {
                      $cond: [
                        {
                          $and: [
                            { $in: ['configured_rate_estimate', '$costBases'] },
                            { $isNumber: '$configuredCallCostUsd' },
                          ],
                        },
                        '$configuredCallCostUsd',
                        {
                          $cond: [
                            { $in: ['configured_rate_estimate', '$costBases'] },
                            0,
                            '$legacyEstimatedCostUsd',
                          ],
                        },
                      ],
                    },
                  ],
                },
                unpricedModelCalls: {
                  $cond: [
                    {
                      $and: [
                        '$_id.hasModelCall',
                        {
                          $or: [
                            { $gt: ['$attributionConflicts', 0] },
                            { $in: ['unpriced', '$costBases'] },
                            { $gt: ['$unpricedRows', 0] },
                            {
                              $and: [
                                {
                                  $in: ['configured_rate_estimate', '$costBases'],
                                },
                                {
                                  $not: [{ $isNumber: '$configuredCallCostUsd' }],
                                },
                              ],
                            },
                          ],
                        },
                      ],
                    },
                    1,
                    0,
                  ],
                },
                transactionRowsWithoutCallId: {
                  $cond: ['$_id.hasModelCall', 0, '$transactionRows'],
                },
                transactionRowsWithoutOperationId: {
                  $cond: ['$_id.hasOperation', 0, '$transactionRows'],
                },
                unpricedRowsWithoutCallId: {
                  $cond: ['$_id.hasModelCall', 0, '$unpricedRows'],
                },
              },
            },
            {
              $group: {
                _id: {
                  tenantId: '$_id.tenantId',
                  tenantIdMissing: '$_id.tenantIdMissing',
                  user: '$_id.user',
                  hasOperation: '$_id.hasOperation',
                  operation: {
                    $cond: [
                      '$_id.hasOperation',
                      {
                        $cond: [
                          { $eq: ['$_id.hasRequestCollision', 1] },
                          {
                            capabilityHubRunId: '$_id.capabilityHubRunId',
                            clientRequestId: '$_id.clientRequestId',
                            runId: '$_id.runId',
                            seq: '$_id.seq',
                          },
                          '$_id.capabilityHubRunId',
                        ],
                      },
                      {
                        runId: '$_id.runId',
                        seq: '$_id.seq',
                        legacyRowId: '$_id.legacyRowId',
                      },
                    ],
                  },
                  sourceModuleCode: '$_id.moduleCode',
                },
                sourcePairs: {
                  $addToSet: {
                    moduleCode: '$_id.moduleCode',
                    actionCode: '$_id.actionCode',
                  },
                },
                estimatedCostUsd: { $sum: '$estimatedCostUsd' },
                inputTokens: { $sum: '$inputTokens' },
                outputTokens: { $sum: '$outputTokens' },
                transactionRows: { $sum: '$transactionRows' },
                unpricedRows: { $sum: '$unpricedRows' },
                modelCalls: { $sum: { $cond: ['$_id.hasModelCall', 1, 0] } },
                unpricedModelCalls: { $sum: '$unpricedModelCalls' },
                transactionRowsWithoutCallId: {
                  $sum: '$transactionRowsWithoutCallId',
                },
                transactionRowsWithoutOperationId: {
                  $sum: '$transactionRowsWithoutOperationId',
                },
                unpricedRowsWithoutCallId: {
                  $sum: '$unpricedRowsWithoutCallId',
                },
              },
            },
            {
              $set: {
                primarySourcePairs: {
                  $filter: {
                    input: '$sourcePairs',
                    as: 'source',
                    cond: {
                      $not: [
                        {
                          $and: [
                            { $eq: ['$$source.moduleCode', 'agent'] },
                            { $eq: ['$$source.actionCode', 'subagent'] },
                          ],
                        },
                      ],
                    },
                  },
                },
              },
            },
            {
              $set: {
                primaryModuleCodes: {
                  $setUnion: [
                    {
                      $map: {
                        input: '$primarySourcePairs',
                        as: 'source',
                        in: '$$source.moduleCode',
                      },
                    },
                    [],
                  ],
                },
              },
            },
            {
              $set: {
                moduleCode: {
                  $ifNull: ['$_id.sourceModuleCode', 'other_integration'],
                },
                actionCode: {
                  $cond: [
                    { $eq: [{ $size: '$primaryModuleCodes' }, 0] },
                    'subagent',
                    {
                      $cond: [
                        { $eq: [{ $size: '$primarySourcePairs' }, 1] },
                        { $arrayElemAt: ['$primarySourcePairs.actionCode', 0] },
                        'workload_related_turn',
                      ],
                    },
                  ],
                },
                operationCount: { $cond: ['$_id.hasOperation', 1, 0] },
                transactionRowsWithoutOperationId: {
                  $cond: ['$_id.hasOperation', 0, '$transactionRows'],
                },
              },
            },
            {
              $group: {
                _id: { moduleCode: '$moduleCode', actionCode: '$actionCode' },
                estimatedCostUsd: { $sum: '$estimatedCostUsd' },
                inputTokens: { $sum: '$inputTokens' },
                outputTokens: { $sum: '$outputTokens' },
                transactionRows: { $sum: '$transactionRows' },
                unpricedRows: { $sum: '$unpricedRows' },
                modelCalls: { $sum: '$modelCalls' },
                unpricedModelCalls: { $sum: '$unpricedModelCalls' },
                operationCount: { $sum: '$operationCount' },
                transactionRowsWithoutCallId: {
                  $sum: '$transactionRowsWithoutCallId',
                },
                transactionRowsWithoutOperationId: {
                  $sum: '$transactionRowsWithoutOperationId',
                },
                unpricedRowsWithoutCallId: {
                  $sum: '$unpricedRowsWithoutCallId',
                },
              },
            },
            {
              $sort: {
                estimatedCostUsd: -1,
                '_id.moduleCode': 1,
                '_id.actionCode': 1,
              },
            },
            {
              $project: {
                _id: 0,
                moduleCode: '$_id.moduleCode',
                actionCode: '$_id.actionCode',
                estimatedCostUsd: 1,
                inputTokens: 1,
                outputTokens: 1,
                transactionRows: 1,
                unpricedRows: 1,
                modelCalls: 1,
                unpricedModelCalls: 1,
                operationCount: 1,
                transactionRowsWithoutCallId: 1,
                transactionRowsWithoutOperationId: 1,
                unpricedRowsWithoutCallId: 1,
              },
            },
          ],
          workloadRounds: [
            ...groupFilter,
            {
              $match: {
                modelCallRunId: { $type: 'string', $ne: '' },
                modelCallSeq: { $type: 'number' },
              },
            },
            {
              $group: {
                _id: {
                  tenantId: { $ifNull: ['$tenantId', null] },
                  tenantIdMissing: { $eq: [{ $type: '$tenantId' }, 'missing'] },
                  user: { $ifNull: ['$user', null] },
                  clientRequestId: { $ifNull: ['$clientRequestId', null] },
                  runId: '$modelCallRunId',
                  seq: '$modelCallSeq',
                },
                hubRunIds: {
                  $addToSet: {
                    $cond: [
                      {
                        $and: [
                          { $eq: [{ $type: '$capabilityHubRunId' }, 'string'] },
                          { $ne: ['$capabilityHubRunId', ''] },
                        ],
                      },
                      '$capabilityHubRunId',
                      null,
                    ],
                  },
                },
                jobAttributionConflict: { $max: '$__callHasJobConflict' },
                sourceAttributionConflict: { $max: '$__callHasSourceConflict' },
                moduleCode: { $first: '$__resolvedModuleCode' },
                actionCode: { $first: '$__resolvedActionCode' },
                attributionConflict: { $max: '$__callHasAttributionConflict' },
                configuredCallCostUsd: { $max: '$estimatedCallCostUsd' },
                legacyEstimatedCostUsd: { $sum: '$__estimatedCostUsd' },
                costBases: { $addToSet: '$costBasis' },
                inputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0],
                  },
                },
                outputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0],
                  },
                },
                unpricedRows: { $sum: '$__unpriced' },
              },
            },
            {
              $set: {
                capabilityHubRunId: {
                  $cond: [
                    {
                      $and: [
                        { $eq: ['$jobAttributionConflict', 0] },
                        { $eq: [{ $size: '$hubRunIds' }, 1] },
                        { $eq: [{ $type: { $arrayElemAt: ['$hubRunIds', 0] } }, 'string'] },
                      ],
                    },
                    { $arrayElemAt: ['$hubRunIds', 0] },
                    null,
                  ],
                },
                workloadCategory: {
                  $cond: [
                    { $gt: ['$sourceAttributionConflict', 0] },
                    'mixed_work',
                    workloadTypeExpression('$moduleCode', '$actionCode'),
                  ],
                },
                callCostUsd: {
                  $cond: [
                    { $gt: ['$attributionConflict', 0] },
                    0,
                    {
                      $cond: [
                        {
                          $and: [
                            { $in: ['configured_rate_estimate', '$costBases'] },
                            { $isNumber: '$configuredCallCostUsd' },
                          ],
                        },
                        '$configuredCallCostUsd',
                        {
                          $cond: [
                            { $in: ['configured_rate_estimate', '$costBases'] },
                            0,
                            '$legacyEstimatedCostUsd',
                          ],
                        },
                      ],
                    },
                  ],
                },
                unpricedCalls: {
                  $cond: [
                    {
                      $or: [
                        { $gt: ['$attributionConflict', 0] },
                        { $in: ['unpriced', '$costBases'] },
                        { $gt: ['$unpricedRows', 0] },
                        {
                          $and: [
                            { $in: ['configured_rate_estimate', '$costBases'] },
                            { $not: [{ $isNumber: '$configuredCallCostUsd' }] },
                          ],
                        },
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
            },
            {
              $group: {
                _id: {
                  tenantId: '$_id.tenantId',
                  tenantIdMissing: '$_id.tenantIdMissing',
                  user: '$_id.user',
                  roundKind: {
                    $cond: [
                      {
                        $and: [
                          { $eq: [{ $type: '$capabilityHubRunId' }, 'string'] },
                          { $ne: ['$capabilityHubRunId', ''] },
                        ],
                      },
                      'hub_run',
                      'model_run',
                    ],
                  },
                  roundIdentity: {
                    $cond: [
                      {
                        $and: [
                          { $eq: [{ $type: '$capabilityHubRunId' }, 'string'] },
                          { $ne: ['$capabilityHubRunId', ''] },
                        ],
                      },
                      '$capabilityHubRunId',
                      { runId: '$_id.runId', requestId: '$_id.clientRequestId' },
                    ],
                  },
                  capabilityHubRunId: '$capabilityHubRunId',
                },
                primaryCategories: {
                  $addToSet: {
                    $cond: [
                      { $eq: ['$workloadCategory', 'background_ai'] },
                      null,
                      '$workloadCategory',
                    ],
                  },
                },
                estimatedCostUsd: { $sum: '$callCostUsd' },
                inputTokens: { $sum: '$inputTokens' },
                outputTokens: { $sum: '$outputTokens' },
                unpricedModelCalls: { $sum: '$unpricedCalls' },
              },
            },
            {
              $set: {
                workType: {
                  $let: {
                    vars: {
                      primaryCategories: {
                        $filter: {
                          input: '$primaryCategories',
                          as: 'category',
                          cond: { $ne: ['$$category', null] },
                        },
                      },
                    },
                    in: {
                      $cond: [
                        { $eq: [{ $size: '$$primaryCategories' }, 0] },
                        'background_ai',
                        {
                          $cond: [
                            { $eq: [{ $size: '$$primaryCategories' }, 1] },
                            { $arrayElemAt: ['$$primaryCategories', 0] },
                            'mixed_work',
                          ],
                        },
                      ],
                    },
                  },
                },
              },
            },
            {
              $lookup: {
                // The date range selects the model-call task round above. Browser activity is
                // attached to that round by its exact run/user/tenant identity, even when its
                // event is recorded across a UTC boundary.
                from: 'browser_payload_usage',
                let: {
                  tenantId: '$_id.tenantId',
                  tenantIdMissing: '$_id.tenantIdMissing',
                  userId: {
                    $convert: {
                      input: '$_id.user',
                      to: 'string',
                      onError: null,
                      onNull: null,
                    },
                  },
                  capabilityHubRunId: '$_id.capabilityHubRunId',
                },
                pipeline: [
                  {
                    $match: {
                      $expr: {
                        $and: [
                          { $eq: [{ $type: '$$capabilityHubRunId' }, 'string'] },
                          { $ne: ['$$capabilityHubRunId', ''] },
                          { $eq: ['$capabilityHubRunId', '$$capabilityHubRunId'] },
                          { $eq: ['$userId', '$$userId'] },
                          { $eq: [{ $ifNull: ['$tenantId', null] }, '$$tenantId'] },
                          {
                            $eq: [
                              { $eq: [{ $type: '$tenantId' }, 'missing'] },
                              '$$tenantIdMissing',
                            ],
                          },
                        ],
                      },
                    },
                  },
                  { $limit: 1 },
                  { $project: { _id: 1 } },
                ],
                as: '__browserActivity',
              },
            },
            {
              $group: {
                _id: '$workType',
                taskRounds: { $sum: 1 },
                browserInvolvedRounds: {
                  $sum: {
                    $cond: [{ $gt: [{ $size: '$__browserActivity' }, 0] }, 1, 0],
                  },
                },
                estimatedCostUsd: { $sum: '$estimatedCostUsd' },
                inputTokens: { $sum: '$inputTokens' },
                outputTokens: { $sum: '$outputTokens' },
                unpricedModelCalls: { $sum: '$unpricedModelCalls' },
              },
            },
            { $sort: { estimatedCostUsd: -1, _id: 1 } },
            {
              $project: {
                _id: 0,
                workType: '$_id',
                taskRounds: 1,
                browserInvolvedRounds: 1,
                estimatedCostUsd: 1,
                inputTokens: 1,
                outputTokens: 1,
                unpricedModelCalls: 1,
              },
            },
          ],
          modelCalls: [
            ...groupFilter,
            ...modelCallJobIdentityFilter,
            {
              $match: {
                modelCallRunId: { $type: 'string', $ne: '' },
                modelCallSeq: { $type: 'number' },
              },
            },
            {
              $group: {
                _id: {
                  tenantId: { $ifNull: ['$tenantId', null] },
                  tenantIdMissing: { $eq: [{ $type: '$tenantId' }, 'missing'] },
                  user: { $ifNull: ['$user', null] },
                  clientRequestId: { $ifNull: ['$clientRequestId', null] },
                  runId: '$modelCallRunId',
                  seq: '$modelCallSeq',
                },
                clientRequestId: { $first: '$clientRequestId' },
                capabilityHubRunId: { $first: '$capabilityHubRunId' },
                modelCallToolCallIdSets: {
                  $addToSet: { $ifNull: ['$modelCallToolCallIds', null] },
                },
                messageIds: { $addToSet: { $ifNull: ['$messageId', null] } },
                jobAttributionConflict: { $max: '$__callHasJobConflict' },
                attributionConflict: { $max: '$__callHasAttributionConflict' },
                sourceConflict: { $max: '$__callHasSourceConflict' },
                provider: { $first: '$provider' },
                usageType: { $first: '$usage_type' },
                moduleCode: {
                  $first: '$__resolvedModuleCode',
                },
                actionCode: {
                  $first: '$__resolvedActionCode',
                },
                model: { $first: '$model' },
                conversationId: { $first: '$conversationId' },
                createdAt: { $min: '$createdAt' },
                inputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0],
                  },
                },
                outputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0],
                  },
                },
                configuredCallCostUsd: { $max: '$estimatedCallCostUsd' },
                legacyEstimatedCostUsd: { $sum: '$__estimatedCostUsd' },
                costBases: { $addToSet: '$costBasis' },
                unpricedRows: { $sum: '$__unpriced' },
              },
            },
            {
              $set: {
                estimatedCostUsd: {
                  $cond: [
                    { $gt: ['$attributionConflict', 0] },
                    0,
                    {
                      $cond: [
                        { $in: ['configured_rate_estimate', '$costBases'] },
                        '$configuredCallCostUsd',
                        '$legacyEstimatedCostUsd',
                      ],
                    },
                  ],
                },
                unpricedRows: {
                  $cond: [
                    {
                      $or: [
                        { $gt: ['$attributionConflict', 0] },
                        {
                          $and: [
                            { $in: ['configured_rate_estimate', '$costBases'] },
                            { $not: [{ $isNumber: '$configuredCallCostUsd' }] },
                          ],
                        },
                      ],
                    },
                    { $max: ['$unpricedRows', 1] },
                    '$unpricedRows',
                  ],
                },
              },
            },
            {
              $sort: {
                createdAt: -1,
                '_id.runId': -1,
                '_id.seq': -1,
                '_id.tenantId': 1,
                '_id.tenantIdMissing': 1,
                '_id.user': 1,
              },
            },
            { $skip: modelCallPage * modelCallPageSize },
            { $limit: modelCallPageSize + 1 },
            {
              $project: {
                _id: 0,
                clientRequestId: { $ifNull: ['$clientRequestId', null] },
                capabilityHubRunId: {
                  $cond: [
                    { $gt: ['$jobAttributionConflict', 0] },
                    null,
                    { $ifNull: ['$capabilityHubRunId', null] },
                  ],
                },
                modelCallRunId: '$_id.runId',
                modelCallSeq: '$_id.seq',
                modelCallToolCallIdSets: 1,
                messageIds: 1,
                tenantId: {
                  $convert: {
                    input: '$_id.tenantId',
                    to: 'string',
                    onError: null,
                    onNull: null,
                  },
                },
                tenantIdMissing: '$_id.tenantIdMissing',
                userId: {
                  $convert: {
                    input: '$_id.user',
                    to: 'string',
                    onError: null,
                    onNull: null,
                  },
                },
                provider: { $ifNull: ['$provider', null] },
                usageType: { $ifNull: ['$usageType', null] },
                moduleCode: {
                  $cond: [
                    {
                      $in: ['$moduleCode', ['unclassified', 'legacy_usage', null]],
                    },
                    'other_integration',
                    '$moduleCode',
                  ],
                },
                actionCode: {
                  $cond: [
                    {
                      $in: ['$actionCode', ['unclassified', 'source_not_persisted', null]],
                    },
                    'source_not_persisted',
                    '$actionCode',
                  ],
                },
                model: { $ifNull: ['$model', null] },
                conversationId: { $ifNull: ['$conversationId', null] },
                createdAt: 1,
                inputTokens: 1,
                outputTokens: 1,
                estimatedCostUsd: 1,
                costBasis: {
                  $cond: [
                    { $gt: ['$attributionConflict', 0] },
                    'unpriced',
                    { $arrayElemAt: ['$costBases', 0] },
                  ],
                },
                unpricedRows: 1,
                attributionConflict: 1,
                jobAttributionConflict: 1,
              },
            },
          ],
          modelCallJobs: [
            ...groupFilter,
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: [{ $type: '$modelCallRunId' }, 'string'] },
                    { $ne: ['$modelCallRunId', ''] },
                    { $isNumber: '$modelCallSeq' },
                    {
                      $or: [
                        {
                          $and: [
                            {
                              $eq: [{ $type: '$capabilityHubRunId' }, 'string'],
                            },
                            { $ne: ['$capabilityHubRunId', ''] },
                          ],
                        },
                        { $eq: ['$__callHasJobConflict', 1] },
                      ],
                    },
                  ],
                },
              },
            },
            {
              $group: {
                _id: {
                  tenantId: { $ifNull: ['$tenantId', null] },
                  tenantIdMissing: { $eq: [{ $type: '$tenantId' }, 'missing'] },
                  user: { $ifNull: ['$user', null] },
                  clientRequestId: { $ifNull: ['$clientRequestId', null] },
                  runId: '$modelCallRunId',
                  seq: '$modelCallSeq',
                },
                capabilityHubRunId: { $first: '$capabilityHubRunId' },
                jobAttributionConflict: { $max: '$__callHasJobConflict' },
                attributionConflict: { $max: '$__callHasAttributionConflict' },
                conversationId: { $first: '$conversationId' },
                inputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0],
                  },
                },
                outputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0],
                  },
                },
                configuredCallCostUsd: { $max: '$estimatedCallCostUsd' },
                legacyEstimatedCostUsd: { $sum: '$__estimatedCostUsd' },
                costBases: { $addToSet: '$costBasis' },
                unpricedRows: { $sum: '$__unpriced' },
                latestCallAt: { $max: '$createdAt' },
              },
            },
            {
              $set: {
                hasJobAttributionConflict: {
                  $gt: ['$jobAttributionConflict', 0],
                },
                estimatedCostUsd: {
                  $cond: [
                    { $gt: ['$attributionConflict', 0] },
                    0,
                    {
                      $cond: [
                        { $in: ['configured_rate_estimate', '$costBases'] },
                        '$configuredCallCostUsd',
                        '$legacyEstimatedCostUsd',
                      ],
                    },
                  ],
                },
                unpricedRows: {
                  $cond: [
                    {
                      $or: [
                        { $gt: ['$attributionConflict', 0] },
                        {
                          $and: [
                            { $in: ['configured_rate_estimate', '$costBases'] },
                            { $not: [{ $isNumber: '$configuredCallCostUsd' }] },
                          ],
                        },
                      ],
                    },
                    { $max: ['$unpricedRows', 1] },
                    '$unpricedRows',
                  ],
                },
              },
            },
            ...modelCallJobsIdentityFilter,
            {
              $group: {
                _id: {
                  tenantId: '$_id.tenantId',
                  tenantIdMissing: '$_id.tenantIdMissing',
                  user: '$_id.user',
                  capabilityHubRunId: {
                    $cond: ['$hasJobAttributionConflict', null, '$capabilityHubRunId'],
                  },
                  jobAttributionConflict: '$hasJobAttributionConflict',
                },
                conversationId: { $first: '$conversationId' },
                modelCallCount: { $sum: 1 },
                inputTokens: { $sum: '$inputTokens' },
                outputTokens: { $sum: '$outputTokens' },
                partialEstimatedCostUsd: { $sum: '$estimatedCostUsd' },
                unpricedCalls: {
                  $sum: {
                    $cond: [
                      {
                        $or: [
                          { $gt: ['$unpricedRows', 0] },
                          { $in: ['unpriced', '$costBases'] },
                          { $gt: ['$attributionConflict', 0] },
                        ],
                      },
                      1,
                      0,
                    ],
                  },
                },
                latestCallAt: { $max: '$latestCallAt' },
              },
            },
            {
              $sort: {
                latestCallAt: -1,
                '_id.capabilityHubRunId': 1,
                '_id.tenantId': 1,
                '_id.tenantIdMissing': 1,
                '_id.user': 1,
              },
            },
            { $skip: modelCallJobsPage * modelCallPageSize },
            { $limit: modelCallPageSize + 1 },
            {
              $project: {
                _id: 0,
                capabilityHubRunId: '$_id.capabilityHubRunId',
                jobAttributionConflict: '$_id.jobAttributionConflict',
                tenantId: {
                  $convert: {
                    input: '$_id.tenantId',
                    to: 'string',
                    onError: null,
                    onNull: null,
                  },
                },
                tenantIdMissing: '$_id.tenantIdMissing',
                userId: {
                  $convert: {
                    input: '$_id.user',
                    to: 'string',
                    onError: null,
                    onNull: null,
                  },
                },
                conversationId: { $ifNull: ['$conversationId', null] },
                modelCallCount: 1,
                inputTokens: 1,
                outputTokens: 1,
                partialEstimatedCostUsd: 1,
                unpricedCalls: 1,
                latestCallAt: 1,
              },
            },
          ],
          subjectOperations: [
            ...groupFilter,
            {
              $match: {
                subjectType: { $type: 'string', $ne: '' },
                subjectId: { $type: 'string', $ne: '' },
                operationId: { $type: 'string', $ne: '' },
              },
            },
            {
              $group: {
                _id: {
                  tenantId: { $ifNull: ['$tenantId', null] },
                  user: { $ifNull: ['$user', null] },
                  capabilityId: { $ifNull: ['$capabilityId', 'unclassified'] },
                  subjectType: '$subjectType',
                  subjectId: '$subjectId',
                  operationId: '$operationId',
                },
                estimatedCostUsd: { $sum: '$__canonicalEstimatedCostUsd' },
                unpricedRows: { $sum: '$__unpriced' },
              },
            },
            {
              $group: {
                _id: {
                  capabilityId: '$_id.capabilityId',
                  subjectType: '$_id.subjectType',
                  subjectId: '$_id.subjectId',
                },
                count: { $sum: 1 },
                attributedCostUsd: { $sum: '$estimatedCostUsd' },
                unpricedCount: {
                  $sum: { $cond: [{ $gt: ['$unpricedRows', 0] }, 1, 0] },
                },
              },
            },
          ],
          unassignedToJob: [
            ...groupFilter,
            {
              $match: {
                $expr: {
                  $or: [
                    { $ne: [{ $type: '$capabilityHubRunId' }, 'string'] },
                    { $eq: ['$capabilityHubRunId', ''] },
                    { $ne: [{ $type: '$modelCallRunId' }, 'string'] },
                    { $eq: ['$modelCallRunId', ''] },
                    { $ne: [{ $type: '$modelCallSeq' }, 'number'] },
                  ],
                },
              },
            },
            {
              $group: {
                _id: null,
                estimatedCostUsd: { $sum: '$__canonicalEstimatedCostUsd' },
                inputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0],
                  },
                },
                outputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0],
                  },
                },
                transactionRows: { $sum: 1 },
                unpricedRows: { $sum: '$__unpriced' },
              },
            },
          ],
          multiGroupScope: [
            ...groupFilter,
            { $match: { groupScopeType: 'multi' } },
            {
              $group: {
                _id: null,
                estimatedCostUsd: { $sum: '$__canonicalEstimatedCostUsd' },
                inputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0],
                  },
                },
                outputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0],
                  },
                },
                transactionRows: { $sum: 1 },
                unpricedRows: { $sum: '$__unpriced' },
              },
            },
          ],
          unattributed: [
            ...groupFilter,
            {
              $match: {
                $nor: [
                  {
                    groupId: { $type: 'string', $ne: '' },
                    groupScopeType: 'single',
                  },
                  { groupScopeType: 'multi' },
                ],
              },
            },
            {
              $group: {
                _id: null,
                estimatedCostUsd: { $sum: '$__canonicalEstimatedCostUsd' },
                inputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'prompt'] }, '$__tokens', 0],
                  },
                },
                outputTokens: {
                  $sum: {
                    $cond: [{ $eq: ['$tokenType', 'completion'] }, '$__tokens', 0],
                  },
                },
                transactionRows: { $sum: 1 },
                unpricedRows: { $sum: '$__unpriced' },
              },
            },
          ],
        },
      },
    ];

    let aggregationPipeline = pipeline;
    if (query.view === 'model_calls' || query.view === 'model_call_jobs') {
      const facetStageIndex = pipeline.length - 1;
      const facetStage = pipeline[facetStageIndex] as PipelineStage.Facet;
      const normalizeStage = pipeline[1] as PipelineStage.Set;
      const { __day: _unusedDay, ...modelCallNormalization } = normalizeStage.$set;
      const facetKey = query.view === 'model_calls' ? 'modelCalls' : 'modelCallJobs';
      const viewFacets: PipelineStage.Facet['$facet'] = {
        [facetKey]: facetStage.$facet[facetKey],
      };
      let toolCallLookup: PipelineStage.Lookup | undefined;
      if (query.view === 'model_calls' && (query.capabilityHubRunId || query.sourceModuleCode)) {
        const messageModel = mongoose.models.Message;
        if (!messageModel) {
          throw new Error('USAGE_METRICS_MESSAGE_MODEL_UNAVAILABLE');
        }
        viewFacets.toolCallMessageRefs = [
          ...groupFilter,
          {
            $match: {
              ...(query.capabilityHubRunId
                ? { capabilityHubRunId: query.capabilityHubRunId }
                : {
                    $expr: {
                      $and: [
                        { $eq: ['$__resolvedModuleCode', query.sourceModuleCode?.toLowerCase()] },
                        { $eq: ['$__resolvedActionCode', query.sourceActionCode?.toLowerCase()] },
                      ],
                    },
                  }),
              messageId: { $type: 'string', $ne: '' },
              conversationId: { $type: 'string', $ne: '' },
              user: { $type: 'objectId' },
            },
          },
          {
            $group: {
              _id: {
                messageId: '$messageId',
                conversationId: '$conversationId',
                user: { $toString: '$user' },
                tenantId: { $ifNull: ['$tenantId', null] },
              },
            },
          },
          { $sort: { '_id.messageId': 1 } },
          { $limit: MAX_TOOL_CALL_MESSAGE_REFS + 1 },
        ];
        toolCallLookup = {
          $lookup: {
            // MongoDB requires the collection name for $lookup; this only reads model metadata.
            // eslint-disable-next-line no-restricted-syntax
            from: messageModel.collection.name,
            localField: 'toolCallMessageRefs._id.messageId',
            foreignField: 'messageId',
            let: {
              messageRefs: {
                $slice: ['$toolCallMessageRefs', MAX_TOOL_CALL_MESSAGE_REFS],
              },
            },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $anyElementTrue: [
                      {
                        $map: {
                          input: '$$messageRefs',
                          as: 'ref',
                          in: {
                            $and: [
                              {
                                $eq: ['$conversationId', '$$ref._id.conversationId'],
                              },
                              { $eq: ['$user', '$$ref._id.user'] },
                              {
                                $eq: [{ $ifNull: ['$tenantId', null] }, '$$ref._id.tenantId'],
                              },
                            ],
                          },
                        },
                      },
                    ],
                  },
                },
              },
              { $unwind: '$content' },
              {
                $match: {
                  'content.type': 'tool_call',
                  'content.tool_call.id': { $type: 'string', $ne: '' },
                },
              },
              {
                $project: {
                  _id: 0,
                  tenantId: { $ifNull: ['$tenantId', null] },
                  tenantIdMissing: { $eq: [{ $type: '$tenantId' }, 'missing'] },
                  user: 1,
                  conversationId: 1,
                  messageId: 1,
                  toolCallId: '$content.tool_call.id',
                  name: '$content.tool_call.name',
                  mcpServerName: '$content.tool_call.mcpServerName',
                  status: '$content.tool_call.runStepStatus',
                  durationMs: '$content.tool_call.runStepDurationMs',
                  createdAt: 1,
                },
              },
              { $sort: { createdAt: 1, messageId: 1, toolCallId: 1 } },
              { $limit: MAX_TOOL_CALL_DETAILS + 1 },
            ],
            as: 'toolCallDetails',
          },
        };
      }
      aggregationPipeline = [
        pipeline[0],
        { $set: modelCallNormalization },
        ...pipeline.slice(2, facetStageIndex),
        { $facet: viewFacets },
        ...(toolCallLookup ? [toolCallLookup] : []),
      ];
    }
    const [facets] = await Transaction.aggregate<UsageMetricsFacets>(aggregationPipeline).exec();
    const aggregateToolCalls = facets?.toolCallDetails ?? [];
    const toolCalls = aggregateToolCalls.slice(0, MAX_TOOL_CALL_DETAILS).flatMap((call) => {
      if (
        typeof call.messageId !== 'string' ||
        typeof call.toolCallId !== 'string' ||
        !(call.createdAt instanceof Date)
      ) {
        return [];
      }
      const status: UsageMetricsToolCall['status'] =
        call.status === 'completed' ||
        call.status === 'failed' ||
        call.status === 'cancelled' ||
        call.status === 'running'
          ? call.status
          : 'unknown';
      const safeName =
        typeof call.name === 'string' && call.name.trim().length > 0
          ? call.name.trim().slice(0, 120)
          : null;
      return [
        {
          messageId: call.messageId,
          toolCallId: call.toolCallId.slice(0, 160),
          name: safeName,
          mcpServerName:
            typeof call.mcpServerName === 'string' && call.mcpServerName.trim().length > 0
              ? call.mcpServerName.trim().slice(0, 120)
              : null,
          status,
          durationMs:
            typeof call.durationMs === 'number' &&
            Number.isFinite(call.durationMs) &&
            call.durationMs >= 0
              ? call.durationMs
              : null,
          createdAt: call.createdAt.toISOString(),
        },
      ];
    });
    const toolCallsHasMore =
      (facets?.toolCallMessageRefs ?? []).length > MAX_TOOL_CALL_MESSAGE_REFS ||
      aggregateToolCalls.length > MAX_TOOL_CALL_DETAILS;
    const toolCallLookupEnabled =
      query.view === 'model_calls' && Boolean(query.capabilityHubRunId || query.sourceModuleCode);
    const toolCallCountsByMessage = new Map<string, Map<string, number>>();
    for (const call of aggregateToolCalls) {
      if (
        typeof call.messageId !== 'string' ||
        typeof call.toolCallId !== 'string' ||
        typeof call.tenantIdMissing !== 'boolean' ||
        typeof call.user !== 'string' ||
        typeof call.conversationId !== 'string'
      ) {
        continue;
      }
      const tenantId = typeof call.tenantId === 'string' ? call.tenantId : null;
      const messageKey = modelCallToolJoinKey({
        tenantId,
        tenantIdMissing: call.tenantIdMissing,
        userId: call.user,
        conversationId: call.conversationId,
        messageId: call.messageId,
      });
      const counts = toolCallCountsByMessage.get(messageKey) ?? new Map<string, number>();
      counts.set(call.toolCallId, (counts.get(call.toolCallId) ?? 0) + 1);
      toolCallCountsByMessage.set(messageKey, counts);
    }
    const modelCalls = (facets?.modelCalls ?? []).slice(0, modelCallPageSize).map((call) => {
      const { ids: modelCallToolCallIds, status: idStatus } = normalizeModelCallToolIds(
        call.modelCallToolCallIdSets,
      );
      const { messageId, conflict: messageIdConflict } = normalizeModelCallMessageId(
        call.messageIds,
      );
      let toolCallAttributionStatus: UsageMetricsModelCall['toolCallAttributionStatus'];
      let matchedToolCallIds: string[] = [];
      if (idStatus === 'conflict' || messageIdConflict) {
        toolCallAttributionStatus = 'conflict';
      } else if (modelCallToolCallIds == null) {
        toolCallAttributionStatus = 'unknown';
      } else if (modelCallToolCallIds.length === 0) {
        toolCallAttributionStatus = 'no_tool_calls';
      } else if (
        !toolCallLookupEnabled ||
        messageId == null ||
        call.userId == null ||
        call.conversationId == null ||
        call.tenantIdMissing == null
      ) {
        toolCallAttributionStatus = 'unknown';
      } else {
        const messageKey = modelCallToolJoinKey({
          tenantId: call.tenantId,
          tenantIdMissing: call.tenantIdMissing,
          userId: call.userId,
          conversationId: call.conversationId,
          messageId,
        });
        const counts = toolCallCountsByMessage.get(messageKey);
        matchedToolCallIds = modelCallToolCallIds.filter((id) => counts?.has(id));
        if (modelCallToolCallIds.some((id) => (counts?.get(id) ?? 0) > 1)) {
          toolCallAttributionStatus = 'conflict';
          matchedToolCallIds = [];
        } else if (toolCallsHasMore) {
          toolCallAttributionStatus = 'unknown';
        } else if (matchedToolCallIds.length === modelCallToolCallIds.length) {
          toolCallAttributionStatus = 'matched';
        } else if (matchedToolCallIds.length > 0) {
          toolCallAttributionStatus = 'partially_matched';
        } else {
          toolCallAttributionStatus = 'unmatched';
        }
      }
      return {
        tenantId: call.tenantId,
        tenantIdMissing: call.tenantIdMissing,
        userId: call.userId,
        clientRequestId: call.clientRequestId,
        capabilityHubRunId: call.capabilityHubRunId,
        modelCallRunId: call.modelCallRunId,
        modelCallSeq: amount(call.modelCallSeq),
        modelCallToolCallIds,
        matchedToolCallIds,
        toolCallAttributionStatus,
        provider: call.provider,
        usageType: call.usageType,
        moduleCode: call.moduleCode,
        actionCode: call.actionCode,
        model: call.model,
        conversationId: call.conversationId,
        createdAt: call.createdAt.toISOString(),
        inputTokens: amount(call.inputTokens),
        outputTokens: amount(call.outputTokens),
        estimatedCostUsd:
          call.costBasis === 'configured_rate_estimate' && call.unpricedRows === 0
            ? amount(call.estimatedCostUsd)
            : null,
        costBasis: call.attributionConflict > 0 ? 'unpriced' : normalizeCostBasis(call.costBasis),
        attributionConflict: call.attributionConflict > 0,
        jobAttributionConflict: call.jobAttributionConflict > 0,
        unpricedRows: amount(call.unpricedRows),
      };
    });
    const modelCallsHasMore = (facets?.modelCalls ?? []).length > modelCallPageSize;
    const modelCallJobs = (facets?.modelCallJobs ?? []).slice(0, modelCallPageSize).map((job) => ({
      tenantId: job.tenantId,
      tenantIdMissing: job.tenantIdMissing,
      userId: job.userId,
      capabilityHubRunId: job.capabilityHubRunId,
      jobAttributionConflict: job.jobAttributionConflict,
      conversationId: job.conversationId,
      modelCallCount: amount(job.modelCallCount),
      inputTokens: amount(job.inputTokens),
      outputTokens: amount(job.outputTokens),
      partialEstimatedCostUsd: amount(job.partialEstimatedCostUsd),
      estimatedCostUsd: job.unpricedCalls === 0 ? amount(job.partialEstimatedCostUsd) : null,
      unpricedCalls: amount(job.unpricedCalls),
      latestCallAt: job.latestCallAt.toISOString(),
    }));
    const modelCallJobsHasMore = (facets?.modelCallJobs ?? []).length > modelCallPageSize;

    if (query.view === 'model_calls' || query.view === 'model_call_jobs') {
      const isJobsView = query.view === 'model_call_jobs';
      const emptyAmount = normalizeAmount({});
      return {
        view: query.view,
        tenantId: query.scope.kind === 'tenant' ? query.scope.tenantId : null,
        scope: query.scope.kind,
        currency: 'USD',
        period: {
          from: query.from.toISOString(),
          to: query.to.toISOString(),
          timeZone: 'UTC',
        },
        source: 'recorded_transactions',
        estimated: true,
        activity: {
          usersWithRecordedTokenUsage: 0,
          conversationsWithRecordedTokenUsage: 0,
        },
        ...emptyAmount,
        breakdowns: {
          users: [],
          usersTruncated: false,
          models: [],
          modelsTruncated: false,
          days: [],
          groups: [],
          groupsTruncated: false,
          contexts: [],
          capabilities: [],
          capabilitiesTruncated: false,
          sourceBreakdowns: [],
          workloadRounds: [],
          capabilityDays: [],
          subjects: [],
          subjectsTruncated: false,
          executions: [],
          executionsTruncated: false,
          modelCalls: isJobsView ? [] : modelCalls,
          modelCallJobs: isJobsView ? modelCallJobs : [],
          toolCalls: isJobsView ? [] : toolCalls,
          toolCallsHasMore: !isJobsView && toolCallsHasMore,
          modelCallJobsPage,
          modelCallJobsHasMore: isJobsView && modelCallJobsHasMore,
          unassignedToJob: emptyAmount,
          modelCallsPage: modelCallPage,
          modelCallsPageSize: modelCallPageSize,
          modelCallsHasMore,
          multiGroupScope: emptyAmount,
          unattributed: emptyAmount,
        },
      };
    }

    const totals = normalizeAmount(facets?.totals[0] ?? {});
    const users = facets?.users ?? [];
    const models = facets?.models ?? [];
    const groupUserCounts = new Map(
      (facets?.groupUsers ?? []).map(({ _id, count }) => [_id, count]),
    );
    const groupConversationCounts = new Map(
      (facets?.groupConversations ?? []).map(({ _id, count }) => [_id, count]),
    );
    const capabilityOperationCounts = new Map(
      (facets?.capabilityOperations ?? []).map(
        ({ _id, count, attributedCostUsd, unpricedCount }) => [
          _id,
          { count, attributedCostUsd, unpricedCount },
        ],
      ),
    );
    const subjectOperationCounts = new Map(
      (facets?.subjectOperations ?? []).map(({ _id, count, attributedCostUsd, unpricedCount }) => [
        `${_id.capabilityId}\u0000${_id.subjectType}\u0000${_id.subjectId}`,
        { count, attributedCostUsd, unpricedCount },
      ]),
    );

    return {
      view: 'overview',
      tenantId: query.scope.kind === 'tenant' ? query.scope.tenantId : null,
      scope: query.scope.kind,
      currency: 'USD',
      period: {
        from: query.from.toISOString(),
        to: query.to.toISOString(),
        timeZone: 'UTC',
      },
      source: 'recorded_transactions',
      estimated: true,
      activity: {
        usersWithRecordedTokenUsage: amount(facets?.usersWithRecordedTokenUsage[0]?.count),
        conversationsWithRecordedTokenUsage: amount(
          facets?.conversationsWithRecordedTokenUsage[0]?.count,
        ),
      },
      ...totals,
      breakdowns: {
        users: users.slice(0, MAX_USAGE_BREAKDOWN_ROWS).map((user) => ({
          ...normalizeAmount(user),
          userId: user.userId,
          name: user.name,
          username: user.username,
        })),
        usersTruncated: users.length > MAX_USAGE_BREAKDOWN_ROWS,
        models: models.slice(0, MAX_USAGE_BREAKDOWN_ROWS).map((model) => ({
          ...normalizeAmount(model),
          model: model.model,
        })),
        modelsTruncated: models.length > MAX_USAGE_BREAKDOWN_ROWS,
        days: (facets?.days ?? []).map((day) => ({
          ...normalizeAmount(day),
          date: day.date,
          conversationsWithRecordedCost: amount(day.conversationsWithRecordedCost),
          conversationsWithRecordedTokenUsage: amount(day.conversationsWithRecordedTokenUsage),
          conversationAttributedCostUsd:
            amount(day.unpricedConversationRows) > 0
              ? null
              : amount(day.conversationAttributedCostUsd),
          partialConversationAttributedCostUsd: amount(day.conversationAttributedCostUsd),
          unpricedConversationRows: amount(day.unpricedConversationRows),
          averageCostPerConversationUsd:
            amount(day.conversationsWithRecordedTokenUsage) > 0 &&
            amount(day.unpricedConversationRows) === 0
              ? amount(day.conversationAttributedCostUsd) /
                amount(day.conversationsWithRecordedTokenUsage)
              : null,
        })),
        groups: (facets?.groups ?? []).slice(0, MAX_USAGE_BREAKDOWN_ROWS).map((group) => ({
          ...normalizeAmount(group),
          groupId: group.groupId,
          usersWithRecordedTokenUsage: groupUserCounts.get(group.groupId) ?? 0,
          conversationsWithRecordedTokenUsage: groupConversationCounts.get(group.groupId) ?? 0,
        })),
        groupsTruncated: (facets?.groups ?? []).length > MAX_USAGE_BREAKDOWN_ROWS,
        contexts: (facets?.contexts ?? []).map((context) => ({
          ...normalizeAmount(context),
          context: context.context,
        })),
        capabilities: (facets?.capabilities ?? [])
          .slice(0, MAX_USAGE_BREAKDOWN_ROWS)
          .map((capability) => {
            const operationMetrics = capabilityOperationCounts.get(capability.capabilityId);
            const operationCount = operationMetrics?.count ?? 0;
            const partialOperationAttributedCostUsd = operationMetrics?.attributedCostUsd ?? 0;
            const unpricedOperationCount = operationMetrics?.unpricedCount ?? 0;
            return {
              ...normalizeAmount(capability),
              capabilityId: capability.capabilityId,
              operationCount,
              operationAttributedCostUsd:
                unpricedOperationCount > 0 ? null : partialOperationAttributedCostUsd,
              partialOperationAttributedCostUsd,
              unpricedOperationCount,
              averageCostPerOperationUsd:
                operationCount === 0 || unpricedOperationCount > 0
                  ? null
                  : partialOperationAttributedCostUsd / operationCount,
            };
          }),
        capabilitiesTruncated: (facets?.capabilities ?? []).length > MAX_USAGE_BREAKDOWN_ROWS,
        sourceBreakdowns: (facets?.sourceBreakdowns ?? []).map((source) => ({
          moduleCode: source.moduleCode,
          actionCode: source.actionCode,
          operationCount: amount(source.operationCount),
          estimatedCostUsd:
            amount(source.unpricedRows) > 0 || amount(source.unpricedModelCalls) > 0
              ? null
              : amount(source.estimatedCostUsd),
          partialEstimatedCostUsd: amount(source.estimatedCostUsd),
          inputTokens: amount(source.inputTokens),
          outputTokens: amount(source.outputTokens),
          transactionRows: amount(source.transactionRows),
          unpricedRows: amount(source.unpricedRows),
          modelCalls: amount(source.modelCalls),
          unpricedModelCalls: amount(source.unpricedModelCalls),
          transactionRowsWithoutCallId: amount(source.transactionRowsWithoutCallId),
          transactionRowsWithoutOperationId: amount(source.transactionRowsWithoutOperationId),
          unpricedRowsWithoutCallId: amount(source.unpricedRowsWithoutCallId),
        })),
        workloadRounds: (facets?.workloadRounds ?? []).map((round) => ({
          workType: round.workType,
          taskRounds: amount(round.taskRounds),
          browserInvolvedRounds: amount(round.browserInvolvedRounds),
          estimatedCostUsd:
            amount(round.unpricedModelCalls) > 0 ? null : amount(round.estimatedCostUsd),
          partialEstimatedCostUsd: amount(round.estimatedCostUsd),
          inputTokens: amount(round.inputTokens),
          outputTokens: amount(round.outputTokens),
          unpricedModelCalls: amount(round.unpricedModelCalls),
        })),
        capabilityDays: (facets?.capabilityDays ?? []).map((entry) => ({
          ...normalizeAmount(entry),
          date: entry.date,
          capabilityId: entry.capabilityId,
        })),
        subjects: (facets?.subjects ?? []).slice(0, MAX_USAGE_BREAKDOWN_ROWS).map((subject) => {
          const operationMetrics = subjectOperationCounts.get(
            `${subject.capabilityId}\u0000${subject.subjectType}\u0000${subject.subjectId}`,
          );
          const operationCount = operationMetrics?.count ?? 0;
          const partialOperationAttributedCostUsd = operationMetrics?.attributedCostUsd ?? 0;
          const unpricedOperationCount = operationMetrics?.unpricedCount ?? 0;
          return {
            ...normalizeAmount(subject),
            capabilityId: subject.capabilityId,
            subjectType: subject.subjectType,
            subjectId: subject.subjectId,
            operationCount,
            operationAttributedCostUsd:
              unpricedOperationCount > 0 ? null : partialOperationAttributedCostUsd,
            partialOperationAttributedCostUsd,
            unpricedOperationCount,
            averageCostPerOperationUsd:
              operationCount === 0 || unpricedOperationCount > 0
                ? null
                : partialOperationAttributedCostUsd / operationCount,
          };
        }),
        subjectsTruncated: (facets?.subjects ?? []).length > MAX_USAGE_BREAKDOWN_ROWS,
        executions: (facets?.executions ?? [])
          .slice(0, MAX_USAGE_BREAKDOWN_ROWS)
          .map((execution) => ({
            ...normalizeAmount(execution),
            capabilityId: execution.capabilityId,
            capabilityExecutionId: execution.capabilityExecutionId,
            operationId: execution.operationId,
          })),
        executionsTruncated: (facets?.executions ?? []).length > MAX_USAGE_BREAKDOWN_ROWS,
        modelCalls,
        modelCallJobs,
        toolCalls: [],
        toolCallsHasMore: false,
        modelCallJobsPage,
        modelCallJobsHasMore,
        unassignedToJob: normalizeAmount(facets?.unassignedToJob[0] ?? {}),
        modelCallsPage: modelCallPage,
        modelCallsPageSize: modelCallPageSize,
        modelCallsHasMore,
        multiGroupScope: normalizeAmount(facets?.multiGroupScope[0] ?? {}),
        unattributed: normalizeAmount(facets?.unattributed[0] ?? {}),
      },
    };
  }

  return { getUsageMetrics };
}
