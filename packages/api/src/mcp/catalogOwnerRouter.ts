import type { RequestHandler } from 'express';
import type { CapabilityCatalogMethods } from '@librechat/data-schemas';
import { createCatalogOwnerPolicies } from './catalogOwner';
import { createCapabilityCatalogRouter } from './catalogRouter';

/** Management only. Agent visibility remains the responsibility of its existing tool selection. */
export function createOwnerCatalogRouter(options: {
  store: CapabilityCatalogMethods;
  requireJwtAuth: RequestHandler;
  currentScope(): { tenantId?: string; userId?: string } | undefined;
  readAdministrationAccess(
    userId: string,
  ): Promise<{ userId: string; ownerUserId: string; isOwner: boolean }>;
  reportUnavailable(): void;
}): ReturnType<typeof createCapabilityCatalogRouter> {
  const policies = createCatalogOwnerPolicies({
    readAdministrationAccess: options.readAdministrationAccess,
    currentScope: options.currentScope,
    listManagedKeys: options.store.listManagedKeys,
  });
  let prepared: Promise<void> | undefined;
  const prepare = (): Promise<void> => {
    if (!prepared)
      prepared = options.store.initializeIndexes().catch((error: unknown) => {
        prepared = undefined;
        throw error;
      });
    return prepared;
  };
  return createCapabilityCatalogRouter({
    store: options.store,
    requireJwtAuth: options.requireJwtAuth,
    currentScope: options.currentScope,
    reportUnavailable: options.reportUnavailable,
    selectAvailable: policies.selectAvailable,
    authorizeSource: policies.authorizeSource,
    withRequestContext: (request, action, execute) =>
      policies.withRequestContext(request, action, async (context) => {
        await prepare();
        return execute(context);
      }),
  });
}
