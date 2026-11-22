import { getTenantId, logger, runAsSystem, SYSTEM_TENANT_ID } from '@librechat/data-schemas';
import type {
  BrowserPayloadOutcome,
  BrowserPayloadUsageQuery,
  BrowserPayloadUsageSnapshot,
} from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import { resolveRequestTenantId } from '~/middleware/tenant';
import { getSafeErrorMetadata } from '~/utils/errors';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_PERIOD_DAYS = 366;
const MAX_PAGE = 2_000;
const MAX_PAGE_SIZE = 50;
const ALLOWED_QUERY_KEYS = new Set([
  'from',
  'to',
  'page',
  'pageSize',
  'userId',
  'capabilityHubRunId',
  'outcome',
]);

function parseDay(value: unknown): Date | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
    ? parsed
    : null;
}

function parsePage(value: unknown, fallback: number, max: number): number | null {
  if (value == null) return fallback;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= max ? parsed : null;
}

function parseQuery(
  query: ServerRequest['query'],
  now: Date,
): { ok: true; value: Omit<BrowserPayloadUsageQuery, 'scope'> } | { ok: false } {
  if (Object.keys(query).some((key) => !ALLOWED_QUERY_KEYS.has(key))) return { ok: false };
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const to = query.to == null ? today : parseDay(query.to);
  const from = query.from == null ? new Date(today.getTime() - 29 * DAY_MS) : parseDay(query.from);
  if (!from || !to) return { ok: false };
  const exclusiveTo = new Date(to.getTime() + DAY_MS);
  const periodDays = (exclusiveTo.getTime() - from.getTime()) / DAY_MS;
  if (periodDays < 1 || periodDays > MAX_PERIOD_DAYS) return { ok: false };

  const page = parsePage(query.page, 0, MAX_PAGE);
  const pageSize = parsePage(query.pageSize, 25, MAX_PAGE_SIZE);
  if (page == null || pageSize == null || pageSize < 1) return { ok: false };
  const userId = query.userId;
  const capabilityHubRunId = query.capabilityHubRunId;
  const outcome = query.outcome;
  if (
    (userId != null &&
      (typeof userId !== 'string' || userId.trim() !== userId || userId.length > 200)) ||
    (capabilityHubRunId != null &&
      (typeof capabilityHubRunId !== 'string' ||
        capabilityHubRunId.trim() !== capabilityHubRunId ||
        capabilityHubRunId.length > 200)) ||
    (outcome != null && !['success', 'failure', 'blocked', 'unknown'].includes(outcome as string))
  ) {
    return { ok: false };
  }
  return {
    ok: true,
    value: {
      from,
      to: exclusiveTo,
      page,
      pageSize,
      ...(typeof userId === 'string' ? { userId } : {}),
      ...(typeof capabilityHubRunId === 'string' ? { capabilityHubRunId } : {}),
      ...(typeof outcome === 'string' ? { outcome: outcome as BrowserPayloadOutcome } : {}),
    },
  };
}

export function createAdminBrowserPayloadUsageHandler(deps: {
  listBrowserPayloadUsage: (
    query: BrowserPayloadUsageQuery,
  ) => Promise<BrowserPayloadUsageSnapshot>;
  strictTenantIsolation: boolean;
  allowSystemUsageScope?: boolean;
  now?: () => Date;
}) {
  return async (req: ServerRequest, res: Response): Promise<Response> => {
    const tenantId = resolveRequestTenantId(req);
    const contextTenantId = getTenantId();
    const systemScope = tenantId == null && deps.allowSystemUsageScope === true;
    const legacyScope = tenantId == null && !systemScope;
    if (
      tenantId === SYSTEM_TENANT_ID ||
      (contextTenantId === SYSTEM_TENANT_ID && !systemScope) ||
      (tenantId != null && tenantId !== contextTenantId) ||
      (tenantId == null && contextTenantId != null && contextTenantId !== SYSTEM_TENANT_ID) ||
      (legacyScope && deps.strictTenantIsolation)
    ) {
      return res.status(403).json({ code: 'BROWSER_PAYLOAD_USAGE_SCOPE_UNAVAILABLE' });
    }
    const parsed = parseQuery(req.query, (deps.now ?? (() => new Date()))());
    if (!parsed.ok) {
      return res.status(400).json({ code: 'BROWSER_PAYLOAD_USAGE_QUERY_INVALID' });
    }
    const scope: BrowserPayloadUsageQuery['scope'] = tenantId
      ? { kind: 'tenant', tenantId }
      : systemScope
        ? { kind: 'system' }
        : { kind: 'legacy_unscoped' };
    try {
      const query: BrowserPayloadUsageQuery = { ...parsed.value, scope };
      const snapshot = systemScope
        ? await runAsSystem(() => deps.listBrowserPayloadUsage(query))
        : await deps.listBrowserPayloadUsage(query);
      return res.status(200).json(snapshot);
    } catch (error) {
      logger.error(
        '[adminUsage] Failed to read Browser payload metrics',
        getSafeErrorMetadata(error),
      );
      return res.status(503).json({ code: 'BROWSER_PAYLOAD_USAGE_UNAVAILABLE' });
    }
  };
}
