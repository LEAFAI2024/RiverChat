import { Permissions, PermissionTypes } from 'librechat-data-provider';
import type { MemoryCoreMethods, UserMethods } from '@librechat/data-schemas';
import type { CheckAccessParams } from '../../middleware/access';
import type { TencentMemoryRuntime } from './runtime';
import type { ServerRequest } from '../../types';
import { resolveRequestTenantId } from '../../middleware/tenant';
import { createTencentMemoryRuntime } from './runtime';
import { checkAccess } from '../../middleware/access';

type MemoryCoreRequest = ServerRequest & { tenantId?: string };

export interface TencentMemoryHostDependencies {
  repository: MemoryCoreMethods;
  getUserById: UserMethods['getUserById'];
  getRoleByName: CheckAccessParams['getRoleByName'];
  resolveSecret: (reference: string) => string | undefined;
  fetch: typeof fetch;
}

/** Application wiring owns this factory; it receives the active repository/config inputs. */
export function createTencentMemoryHost(deps: TencentMemoryHostDependencies): {
  forRequest: (req: MemoryCoreRequest, turnId?: string) => TencentMemoryRuntime | undefined;
} {
  const runtimes = new WeakMap<MemoryCoreRequest, TencentMemoryRuntime>();
  return {
    forRequest(req, turnId) {
      if (
        req.privateEmailContentRead === true ||
        req.config?.memory?.disabled === true ||
        req.config?.memory?.tencent?.enabled !== true
      )
        return undefined;
      const existing = runtimes.get(req);
      if (existing) return existing;
      const userId = req.user?.id;
      if (!userId) return undefined;
      const tenantId = resolveRequestTenantId(req);
      const runtime = createTencentMemoryRuntime({
        config: req.config.memory.tencent,
        turnId,
        identity: { userId, ...(tenantId == null ? {} : { tenantId }) },
        repository: deps.repository,
        fetch: deps.fetch,
        resolveSecret: deps.resolveSecret,
        authorize: async (operation) => {
          if (
            req.privateEmailContentRead === true ||
            req.user?.id !== userId ||
            resolveRequestTenantId(req) !== tenantId
          )
            return false;
          if (
            req.tenantId != null &&
            req.user.tenantId != null &&
            req.tenantId !== req.user.tenantId
          )
            return false;
          const user = await deps.getUserById(userId, 'personalization role tenantId');
          if (!user || user.tenantId !== tenantId || user.personalization?.memories === false)
            return false;
          return checkAccess({
            // Delivery and retrieval can outlive the request's role cache.
            // Reload role permissions so revocation applies to retries too.
            user,
            permissionType: PermissionTypes.MEMORIES,
            permissions:
              operation === 'read'
                ? [Permissions.USE, Permissions.READ]
                : [Permissions.USE, Permissions.CREATE, Permissions.UPDATE],
            getRoleByName: deps.getRoleByName,
          });
        },
      });
      runtimes.set(req, runtime);
      return runtime;
    },
  };
}
