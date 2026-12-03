import type { RequestHandler } from 'express';
import type { RequestTenantSource } from '../middleware/tenant';
import type { CapabilityCatalogDescriptor } from 'librechat-data-provider';
import type { CapabilityCatalogKey } from '@librechat/data-schemas';
import { SYSTEM_TENANT_ID } from '@librechat/data-schemas';
import { nativePrincipalGuard } from '../middleware/tenant';

type Request = Parameters<RequestHandler>[0];
type Context = { tenantId?: string; actorUserId: string };
type OwnerAccess = { userId: string; ownerUserId: string; isOwner: boolean };
type Result<T> =
  | { ok: true; value: T }
  | { ok: false; error: { code: 'CAPABILITY_CATALOG_FORBIDDEN' } };
const denied = (): Result<never> => ({
  ok: false,
  error: { code: 'CAPABILITY_CATALOG_FORBIDDEN' },
});

export interface CapabilityCatalogOwnerPolicies {
  withRequestContext<T>(
    request: Request,
    action: 'read' | 'manage',
    execute: (context: Context) => Promise<T>,
  ): Promise<Result<T>>;
  authorizeSource(
    context: Readonly<Context>,
    descriptor: Readonly<CapabilityCatalogDescriptor>,
  ): Promise<Result<true>>;
  selectAvailable(context: Readonly<Context>): Promise<Result<readonly CapabilityCatalogKey[]>>;
}

/** Uses the application's existing administration reader from the same Mongo connection. */
export function createCatalogOwnerPolicies(options: {
  readAdministrationAccess(userId: string): Promise<OwnerAccess>;
  currentScope(): { tenantId?: string; userId?: string } | undefined;
  listManagedKeys(
    tenantId: string | undefined,
    actorUserId: string,
  ): Promise<CapabilityCatalogKey[]>;
}): CapabilityCatalogOwnerPolicies {
  const current = (context: Context) => {
    const scope = options.currentScope();
    return (
      scope !== undefined &&
      scope.tenantId !== SYSTEM_TENANT_ID &&
      scope.tenantId === context.tenantId &&
      scope.userId === context.actorUserId
    );
  };
  const owner = async (context: Context) => {
    const access = await options.readAdministrationAccess(context.actorUserId);
    return (
      current(context) &&
      access.isOwner === true &&
      access.userId === context.actorUserId &&
      access.ownerUserId === context.actorUserId
    );
  };
  return {
    async withRequestContext<T>(
      request: Request,
      _action: 'read' | 'manage',
      execute: (context: Context) => Promise<T>,
    ): Promise<Result<T>> {
      const userId = (request as Request & { user?: { id?: string } }).user?.id;
      const scope = options.currentScope();
      if (
        typeof userId !== 'string' ||
        !scope ||
        scope.tenantId === SYSTEM_TENANT_ID ||
        scope.userId !== userId
      )
        return denied();
      const unchanged = nativePrincipalGuard(request as RequestTenantSource);
      const context = { tenantId: scope.tenantId, actorUserId: userId };
      if (!(await owner(context))) return denied();
      if (!unchanged() || !current(context)) return denied();
      const value = await execute(context);
      return unchanged() && current(context) ? { ok: true, value } : denied();
    },
    async authorizeSource(
      context: Readonly<Context>,
      _descriptor: Readonly<CapabilityCatalogDescriptor>,
    ): Promise<Result<true>> {
      return current(context) && (await owner(context)) ? { ok: true, value: true } : denied();
    },
    async selectAvailable(
      context: Readonly<Context>,
    ): Promise<Result<readonly CapabilityCatalogKey[]>> {
      if (!current(context) || !(await owner(context))) return denied();
      const keys = await options.listManagedKeys(context.tenantId, context.actorUserId);
      return current(context) ? { ok: true, value: keys } : denied();
    },
  };
}
