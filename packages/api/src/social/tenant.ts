import { SYSTEM_TENANT_ID } from '@librechat/data-schemas';
import type { RequestHandler } from 'express';
import type { ServerRequest } from '~/types';

function normalizeScopeValue(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    return undefined;
  }
  return value;
}

/** Social is platform-scoped; do not accidentally select a user's business-system tenant. */
export function getConfiguredSocialTenantId(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const configured =
    normalizeScopeValue(env.SOCIAL_TENANT_ID) ?? normalizeScopeValue(env.LEAF_TENANT_ID);
  return configured === SYSTEM_TENANT_ID ? undefined : configured;
}

/** Requires an authenticated principal; tenant context must agree when it is present. */
export function createSocialTenantContextGuard(deps: {
  getTenantId: () => string | undefined;
  getUserId: () => string | undefined;
}): RequestHandler {
  return (req, res, next) => {
    const user = (req as ServerRequest).user;
    const rawUserTenantId = user?.tenantId;
    const rawContextTenantId = deps.getTenantId();
    const userTenantId = normalizeScopeValue(rawUserTenantId);
    const contextTenantId = normalizeScopeValue(rawContextTenantId);
    const userId = normalizeScopeValue(user?.id);
    const contextUserId = normalizeScopeValue(deps.getUserId());
    const validOptionalTenant = (value: unknown): boolean =>
      value == null || normalizeScopeValue(value) !== undefined;
    if (
      !validOptionalTenant(rawUserTenantId) ||
      !validOptionalTenant(rawContextTenantId) ||
      !userId ||
      !contextUserId ||
      userTenantId === SYSTEM_TENANT_ID ||
      contextTenantId === SYSTEM_TENANT_ID ||
      userTenantId !== contextTenantId ||
      userId !== contextUserId
    ) {
      res.status(403).json({ code: 'SOCIAL_IDENTITY_CONTEXT_REQUIRED' });
      return;
    }
    next();
  };
}
