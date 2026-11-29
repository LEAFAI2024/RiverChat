import { getTenantId, logger, runAsSystem, SYSTEM_TENANT_ID } from '@librechat/data-schemas';
import type {
  LeafProjectDirectoryEntry,
  UsageMetricsQuery,
  UsageMetricsSnapshot,
} from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import { resolveRequestTenantId } from '~/middleware/tenant';
import { getSafeErrorMetadata } from '~/utils/errors';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_PERIOD_DAYS = 366;

export interface AdminUsageDeps {
  getUsageMetrics: (query: UsageMetricsQuery) => Promise<UsageMetricsSnapshot>;
  listLeafProjects?: (tenantId: string) => Promise<LeafProjectDirectoryEntry[]>;
  /** Trusted tenant used only for platform administrators viewing all usage groups. */
  systemProjectTenantId?: string;
  strictTenantIsolation: boolean;
  /** Enabled only for the route protected by the platform-level READ_USAGE capability. */
  allowSystemUsageScope?: boolean;
  now?: () => Date;
}

type QueryParams = {
  from?: unknown;
  to?: unknown;
  usageTenantId?: unknown;
  usageTenantUnscoped?: unknown;
  usageTenantExplicitNull?: unknown;
  usageUserId?: unknown;
  usageUserUnassigned?: unknown;
  unattributedJob?: unknown;
  userId?: unknown;
  model?: unknown;
  groupId?: unknown;
  capabilityId?: unknown;
  capabilityExecutionId?: unknown;
  operationId?: unknown;
  subjectType?: unknown;
  subjectId?: unknown;
  capabilityHubRunId?: unknown;
  sourceModuleCode?: unknown;
  sourceActionCode?: unknown;
  clientRequestId?: unknown;
  modelCallRunId?: unknown;
  modelCallSeq?: unknown;
  provider?: unknown;
  usageType?: unknown;
  modelCallPage?: unknown;
  modelCallJobsPage?: unknown;
  modelCallPageSize?: unknown;
  view?: unknown;
};

type ParsedUsageQuery =
  | {
      ok: true;
      value: Omit<UsageMetricsQuery, 'scope'>;
    }
  | { ok: false; error: string };

function parseDay(value: unknown): Date | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toISOString().slice(0, 10) === value ? date : null;
}

function parseUsageQuery(query: QueryParams, now: Date): ParsedUsageQuery {
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const parsedTo = query.to == null ? today : parseDay(query.to);
  const parsedFrom =
    query.from == null ? new Date(today.getTime() - 29 * DAY_MS) : parseDay(query.from);
  if (!parsedFrom || !parsedTo) {
    return { ok: false, error: 'Dates must use YYYY-MM-DD.' };
  }

  const exclusiveTo = new Date(parsedTo.getTime() + DAY_MS);
  const periodDays = (exclusiveTo.getTime() - parsedFrom.getTime()) / DAY_MS;
  if (periodDays < 1 || periodDays > MAX_PERIOD_DAYS) {
    return {
      ok: false,
      error: `Choose a date range of 1 to ${MAX_PERIOD_DAYS} days.`,
    };
  }

  let userId: string | undefined;
  if (query.userId != null) {
    if (typeof query.userId !== 'string' || !/^[a-f\d]{24}$/i.test(query.userId)) {
      return { ok: false, error: 'userId must be a valid account ID.' };
    }
    userId = query.userId;
  }

  let model: string | undefined;
  if (query.model != null) {
    if (typeof query.model !== 'string' || query.model.length > 200) {
      return { ok: false, error: 'model must be 200 characters or fewer.' };
    }
    model = query.model.trim();
    if (model.length === 0) {
      return { ok: false, error: 'model cannot be empty.' };
    }
  }

  let groupId: string | undefined;
  if (query.groupId != null) {
    if (
      typeof query.groupId !== 'string' ||
      query.groupId.length === 0 ||
      query.groupId.length > 256 ||
      query.groupId.trim() !== query.groupId ||
      query.groupId.includes(String.fromCharCode(0))
    ) {
      return { ok: false, error: 'groupId must be a valid project Group ID.' };
    }
    groupId = query.groupId;
  }

  let capabilityId: string | undefined;
  if (query.capabilityId != null) {
    if (
      typeof query.capabilityId !== 'string' ||
      !/^[a-z\d][a-z\d._:-]{0,159}$/i.test(query.capabilityId)
    ) {
      return {
        ok: false,
        error: 'capabilityId must be a valid capability code.',
      };
    }
    capabilityId = query.capabilityId;
  }

  const parseOptionalId = (
    value: unknown,
    field: string,
  ): { ok: true; value?: string } | { ok: false; error: string } => {
    if (value == null) return { ok: true };
    if (typeof value !== 'string' || value.trim().length === 0 || value.length > 200) {
      return {
        ok: false,
        error: `${field} must be a non-empty string of at most 200 characters.`,
      };
    }
    return { ok: true, value: value.trim() };
  };
  const operationIdResult = parseOptionalId(query.operationId, 'operationId');
  if (!operationIdResult.ok) return { ok: false, error: operationIdResult.error };
  const usageTenantIdResult = parseOptionalId(query.usageTenantId, 'usageTenantId');
  if (!usageTenantIdResult.ok) return { ok: false, error: usageTenantIdResult.error };
  const usageUserIdResult = parseOptionalId(query.usageUserId, 'usageUserId');
  if (!usageUserIdResult.ok) return { ok: false, error: usageUserIdResult.error };
  if (usageUserIdResult.value && !/^[a-f\d]{24}$/i.test(usageUserIdResult.value)) {
    return { ok: false, error: 'usageUserId must be a valid account ID.' };
  }
  const parseOptionalFlag = (
    value: unknown,
    field: string,
  ): { ok: true; value: boolean } | { ok: false; error: string } => {
    if (value == null) return { ok: true, value: false };
    if (value === 'true' || value === true) return { ok: true, value: true };
    if (value === 'false' || value === false) return { ok: true, value: false };
    return { ok: false, error: `${field} must be true or false.` };
  };
  const usageTenantUnscopedResult = parseOptionalFlag(
    query.usageTenantUnscoped,
    'usageTenantUnscoped',
  );
  if (!usageTenantUnscopedResult.ok) return { ok: false, error: usageTenantUnscopedResult.error };
  const usageTenantExplicitNullResult = parseOptionalFlag(
    query.usageTenantExplicitNull,
    'usageTenantExplicitNull',
  );
  if (!usageTenantExplicitNullResult.ok)
    return { ok: false, error: usageTenantExplicitNullResult.error };
  const usageUserUnassignedResult = parseOptionalFlag(
    query.usageUserUnassigned,
    'usageUserUnassigned',
  );
  if (!usageUserUnassignedResult.ok) return { ok: false, error: usageUserUnassignedResult.error };
  const unattributedJobResult = parseOptionalFlag(query.unattributedJob, 'unattributedJob');
  if (!unattributedJobResult.ok) return { ok: false, error: unattributedJobResult.error };
  if (
    [
      usageTenantIdResult.value != null,
      usageTenantUnscopedResult.value,
      usageTenantExplicitNullResult.value,
    ].filter(Boolean).length > 1
  ) {
    return { ok: false, error: 'Choose one usage tenant identity filter.' };
  }
  if (usageUserIdResult.value && usageUserUnassignedResult.value) {
    return { ok: false, error: 'Choose one usage user identity filter.' };
  }
  const capabilityExecutionIdResult = parseOptionalId(
    query.capabilityExecutionId,
    'capabilityExecutionId',
  );
  if (!capabilityExecutionIdResult.ok)
    return { ok: false, error: capabilityExecutionIdResult.error };
  const subjectTypeResult = parseOptionalId(query.subjectType, 'subjectType');
  if (!subjectTypeResult.ok) return { ok: false, error: subjectTypeResult.error };
  const subjectIdResult = parseOptionalId(query.subjectId, 'subjectId');
  if (!subjectIdResult.ok) return { ok: false, error: subjectIdResult.error };
  const capabilityHubRunIdResult = parseOptionalId(query.capabilityHubRunId, 'capabilityHubRunId');
  if (!capabilityHubRunIdResult.ok) return { ok: false, error: capabilityHubRunIdResult.error };
  const clientRequestIdResult = parseOptionalId(query.clientRequestId, 'clientRequestId');
  if (!clientRequestIdResult.ok) return { ok: false, error: clientRequestIdResult.error };
  const modelCallRunIdResult = parseOptionalId(query.modelCallRunId, 'modelCallRunId');
  if (!modelCallRunIdResult.ok) return { ok: false, error: modelCallRunIdResult.error };
  const providerResult = parseOptionalId(query.provider, 'provider');
  if (!providerResult.ok) return { ok: false, error: providerResult.error };
  const usageTypeResult = parseOptionalId(query.usageType, 'usageType');
  if (!usageTypeResult.ok) return { ok: false, error: usageTypeResult.error };
  const sourceCodePattern = /^[a-z0-9][a-z0-9._-]{0,31}$/i;
  const parseSourceCode = (
    value: unknown,
    field: string,
  ): { ok: true; value: string | undefined } | { ok: false; error: string } => {
    if (value == null) return { ok: true, value: undefined };
    if (typeof value !== 'string' || !sourceCodePattern.test(value)) {
      return { ok: false, error: `${field} must be a valid source code.` };
    }
    return { ok: true, value };
  };
  const sourceModuleCodeResult = parseSourceCode(query.sourceModuleCode, 'sourceModuleCode');
  if (!sourceModuleCodeResult.ok) return { ok: false, error: sourceModuleCodeResult.error };
  const sourceActionCodeResult = parseSourceCode(query.sourceActionCode, 'sourceActionCode');
  if (!sourceActionCodeResult.ok) return { ok: false, error: sourceActionCodeResult.error };

  const view = query.view == null ? 'overview' : query.view;
  if (view !== 'overview' && view !== 'model_calls' && view !== 'model_call_jobs') {
    return {
      ok: false,
      error: 'view must be overview, model_calls, or model_call_jobs.',
    };
  }
  const hasSourceFilter =
    sourceModuleCodeResult.value != null && sourceActionCodeResult.value != null;
  if (
    (sourceModuleCodeResult.value == null) !== (sourceActionCodeResult.value == null) ||
    ((sourceModuleCodeResult.value != null || sourceActionCodeResult.value != null) &&
      (view !== 'model_calls' || capabilityHubRunIdResult.value || unattributedJobResult.value))
  ) {
    return {
      ok: false,
      error: 'Source filters require both module and action codes in the model_calls view.',
    };
  }
  if (
    view === 'model_calls' &&
    [Boolean(capabilityHubRunIdResult.value), unattributedJobResult.value, hasSourceFilter].filter(
      Boolean,
    ).length !== 1
  ) {
    return {
      ok: false,
      error: 'view=model_calls requires exactly one job, source, or unattributed-job filter.',
    };
  }
  if (unattributedJobResult.value && capabilityHubRunIdResult.value) {
    return { ok: false, error: 'Choose either a job ID or unattributedJob filter.' };
  }
  if (unattributedJobResult.value && view !== 'model_calls' && view !== 'model_call_jobs') {
    return { ok: false, error: 'unattributedJob requires a model-call or job detail view.' };
  }

  let modelCallSeq: number | undefined;
  if (query.modelCallSeq != null) {
    if (typeof query.modelCallSeq !== 'string' || !/^(0|[1-9]\d{0,8})$/.test(query.modelCallSeq)) {
      return {
        ok: false,
        error: 'modelCallSeq must be a non-negative integer.',
      };
    }
    modelCallSeq = Number(query.modelCallSeq);
  }

  const parsePage = (
    value: unknown,
    field: string,
    defaultValue: number,
    minValue: number,
    maxValue: number,
  ): { ok: true; value: number } | { ok: false; error: string } => {
    if (value == null) return { ok: true, value: defaultValue };
    if (
      typeof value !== 'string' ||
      !/^(0|[1-9]\d{0,5})$/.test(value) ||
      Number(value) < minValue ||
      Number(value) > maxValue
    ) {
      return {
        ok: false,
        error: `${field} must be an integer from ${minValue} to ${maxValue}.`,
      };
    }
    return { ok: true, value: Number(value) };
  };
  const modelCallPageResult = parsePage(query.modelCallPage, 'modelCallPage', 0, 0, 200);
  if (!modelCallPageResult.ok) return { ok: false, error: modelCallPageResult.error };
  const modelCallJobsPageResult = parsePage(
    query.modelCallJobsPage,
    'modelCallJobsPage',
    0,
    0,
    200,
  );
  if (!modelCallJobsPageResult.ok) return { ok: false, error: modelCallJobsPageResult.error };
  const modelCallPageSizeResult = parsePage(
    query.modelCallPageSize,
    'modelCallPageSize',
    25,
    1,
    50,
  );
  if (!modelCallPageSizeResult.ok) return { ok: false, error: modelCallPageSizeResult.error };

  return {
    ok: true,
    value: {
      from: parsedFrom,
      to: exclusiveTo,
      usageTenantId: usageTenantIdResult.value,
      usageTenantUnscoped: usageTenantUnscopedResult.value,
      usageTenantExplicitNull: usageTenantExplicitNullResult.value,
      usageUserId: usageUserIdResult.value,
      usageUserUnassigned: usageUserUnassignedResult.value,
      unattributedJob: unattributedJobResult.value,
      userId,
      model,
      groupId,
      capabilityId,
      operationId: operationIdResult.value,
      capabilityExecutionId: capabilityExecutionIdResult.value,
      subjectType: subjectTypeResult.value,
      subjectId: subjectIdResult.value,
      capabilityHubRunId: capabilityHubRunIdResult.value,
      sourceModuleCode: sourceModuleCodeResult.value,
      sourceActionCode: sourceActionCodeResult.value,
      clientRequestId: clientRequestIdResult.value,
      modelCallRunId: modelCallRunIdResult.value,
      modelCallSeq,
      provider: providerResult.value,
      usageType: usageTypeResult.value,
      view,
      modelCallPage: modelCallPageResult.value,
      modelCallJobsPage: modelCallJobsPageResult.value,
      modelCallPageSize: modelCallPageSizeResult.value,
    },
  };
}

export function createAdminUsageHandlers(deps: AdminUsageDeps): {
  getUsage: (req: ServerRequest, res: Response) => Promise<Response>;
  listProjects: (req: ServerRequest, res: Response) => Promise<Response>;
} {
  async function listProjects(req: ServerRequest, res: Response): Promise<Response> {
    const tenantId = resolveRequestTenantId(req);
    const contextTenantId = getTenantId();
    const systemUsageScope = tenantId == null && deps.allowSystemUsageScope === true;
    const legacyUsageScope = tenantId == null && !systemUsageScope;
    if (
      tenantId === SYSTEM_TENANT_ID ||
      (contextTenantId === SYSTEM_TENANT_ID && !systemUsageScope) ||
      (tenantId != null && tenantId !== contextTenantId) ||
      (tenantId == null && contextTenantId != null && contextTenantId !== SYSTEM_TENANT_ID) ||
      (legacyUsageScope && deps.strictTenantIsolation)
    ) {
      return res.status(403).json({
        code:
          tenantId === contextTenantId
            ? 'USAGE_TENANT_SCOPE_REQUIRED'
            : 'USAGE_TENANT_SCOPE_MISMATCH',
        message: 'Usage project filters are unavailable for this request scope.',
      });
    }

    const projectTenantId = tenantId ?? (systemUsageScope ? deps.systemProjectTenantId : undefined);
    if (!projectTenantId || !deps.listLeafProjects) {
      return res.status(503).json({
        code: 'USAGE_PROJECTS_UNAVAILABLE',
        message: 'Usage project filters are temporarily unavailable.',
      });
    }

    try {
      const projects = await deps.listLeafProjects(projectTenantId);
      return res.status(200).json({ projects });
    } catch (error) {
      logger.error(
        '[adminUsage] Failed to read usage project filters',
        getSafeErrorMetadata(error),
      );
      return res.status(503).json({
        code: 'USAGE_PROJECTS_UNAVAILABLE',
        message: 'Usage project filters are temporarily unavailable.',
      });
    }
  }

  async function getUsage(req: ServerRequest, res: Response): Promise<Response> {
    const tenantId = resolveRequestTenantId(req);
    const contextTenantId = getTenantId();
    const systemUsageScope = tenantId == null && deps.allowSystemUsageScope === true;
    const legacyUsageScope = tenantId == null && !systemUsageScope;
    if (
      tenantId === SYSTEM_TENANT_ID ||
      (contextTenantId === SYSTEM_TENANT_ID && !systemUsageScope) ||
      (tenantId != null && tenantId !== contextTenantId) ||
      (tenantId == null && contextTenantId != null && contextTenantId !== SYSTEM_TENANT_ID) ||
      (legacyUsageScope && deps.strictTenantIsolation)
    ) {
      return res.status(403).json({
        code:
          tenantId === contextTenantId
            ? 'USAGE_TENANT_SCOPE_REQUIRED'
            : 'USAGE_TENANT_SCOPE_MISMATCH',
        message: 'Usage metrics are unavailable for this request scope.',
      });
    }

    const parsed = parseUsageQuery(req.query as QueryParams, (deps.now ?? (() => new Date()))());
    if (!parsed.ok) {
      return res.status(400).json({ code: 'USAGE_QUERY_INVALID', message: parsed.error });
    }
    if (
      parsed.value.usageTenantId != null &&
      !systemUsageScope &&
      parsed.value.usageTenantId !== tenantId
    ) {
      return res.status(403).json({
        code: 'USAGE_TENANT_SCOPE_MISMATCH',
        message: 'Usage metrics are unavailable for this request scope.',
      });
    }
    if (parsed.value.usageTenantUnscoped && tenantId != null) {
      return res.status(403).json({
        code: 'USAGE_TENANT_SCOPE_MISMATCH',
        message: 'Usage metrics are unavailable for this request scope.',
      });
    }
    if (parsed.value.usageTenantExplicitNull && !systemUsageScope) {
      return res.status(403).json({
        code: 'USAGE_TENANT_SCOPE_MISMATCH',
        message: 'Usage metrics are unavailable for this request scope.',
      });
    }

    try {
      let usageScope: UsageMetricsQuery['scope'];
      if (tenantId) {
        usageScope = { kind: 'tenant', tenantId };
      } else if (systemUsageScope) {
        usageScope = { kind: 'system' };
      } else {
        usageScope = { kind: 'legacy_unscoped' };
      }
      const usageQuery: UsageMetricsQuery = {
        ...parsed.value,
        scope: usageScope,
      };
      const result = systemUsageScope
        ? await runAsSystem(async () => deps.getUsageMetrics(usageQuery))
        : await deps.getUsageMetrics(usageQuery);
      let coverageStatus: NonNullable<UsageMetricsSnapshot['recordingCoverage']>['status'];
      if (usageScope.kind !== 'tenant') {
        coverageStatus = 'not_assessed_for_system_scope';
      } else if (req.config?.transactions?.enabled === false) {
        coverageStatus = 'disabled_for_tenant';
      } else {
        coverageStatus = 'enabled_for_tenant';
      }
      const recordingCoverage: NonNullable<UsageMetricsSnapshot['recordingCoverage']> = {
        status: coverageStatus,
        historicalConfigurationKnown: false,
      };
      return res.status(200).json({ ...result, recordingCoverage });
    } catch (error) {
      logger.error('[adminUsage] Failed to read usage metrics', getSafeErrorMetadata(error));
      return res.status(500).json({
        code: 'USAGE_METRICS_UNAVAILABLE',
        message: 'Usage metrics are temporarily unavailable.',
      });
    }
  }

  return { getUsage, listProjects };
}
