import {
  getTenantId,
  logger,
  runAsSystem,
  SYSTEM_TENANT_ID,
} from '@librechat/data-schemas';
import type { UsageMetricsQuery, UsageMetricsSnapshot } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import { resolveRequestTenantId } from '~/middleware/tenant';
import { getSafeErrorMetadata } from '~/utils/errors';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_PERIOD_DAYS = 366;

export interface AdminUsageDeps {
  getUsageMetrics: (query: UsageMetricsQuery) => Promise<UsageMetricsSnapshot>;
  strictTenantIsolation: boolean;
  /** Enabled only for the route protected by the platform-level READ_USAGE capability. */
  allowSystemUsageScope?: boolean;
  now?: () => Date;
}

type QueryParams = {
  from?: unknown;
  to?: unknown;
  userId?: unknown;
  model?: unknown;
  groupId?: unknown;
};

type ParsedUsageQuery = {
  ok: true;
  value: Omit<UsageMetricsQuery, 'scope'>;
} | { ok: false; error: string };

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
    return { ok: false, error: `Choose a date range of 1 to ${MAX_PERIOD_DAYS} days.` };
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
    if (typeof query.groupId !== 'string' || !/^[1-9][0-9]*$/.test(query.groupId)) {
      return { ok: false, error: 'groupId must be a positive Group ID.' };
    }
    groupId = query.groupId;
  }

  return {
    ok: true,
    value: { from: parsedFrom, to: exclusiveTo, userId, model, groupId },
  };
}

export function createAdminUsageHandlers(deps: AdminUsageDeps): {
  getUsage: (req: ServerRequest, res: Response) => Promise<Response>;
} {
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

    try {
      const usageQuery: UsageMetricsQuery = {
        ...parsed.value,
        scope: tenantId
          ? { kind: 'tenant', tenantId }
          : systemUsageScope
            ? { kind: 'system' }
            : { kind: 'legacy_unscoped' },
      };
      const result = systemUsageScope
        ? await runAsSystem(async () => deps.getUsageMetrics(usageQuery))
        : await deps.getUsageMetrics(usageQuery);
      return res.status(200).json(result);
    } catch (error) {
      logger.error('[adminUsage] Failed to read usage metrics', getSafeErrorMetadata(error));
      return res.status(500).json({
        code: 'USAGE_METRICS_UNAVAILABLE',
        message: 'Usage metrics are temporarily unavailable.',
      });
    }
  }

  return { getUsage };
}
