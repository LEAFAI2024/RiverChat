import { Permissions, PermissionTypes, SystemRoles } from 'librechat-data-provider';
import type { IRole } from '@librechat/data-schemas';
import { isDisabledLeafPrincipal } from '~/leaf/login/guards';

type Owner = { tenantId?: unknown; role?: string; agentTriggerDeletionStartedAt?: unknown };
/** Fresh policy checks run under the verified tenant, without a retained HTTP request. */
export function createBrowserOwnerAuthorizer(deps: {
  getUserById: (id: string, fields: string) => Promise<Owner | null>;
  getRoleByName: (role: string) => Promise<Pick<IRole, 'permissions'> | null>;
  getConvo: (userId: string, conversationId: string) => Promise<unknown>;
  runAsSystem: <T>(fn: () => Promise<T>) => Promise<T>;
  withTenant: <T>(tenantId: string, fn: () => Promise<T>) => Promise<T>;
}) {
  return async (userId: string, tenantId: string, conversationId?: string): Promise<boolean> => {
    const user = await deps.runAsSystem(() =>
      deps.getUserById(userId, '-password -totpSecret -backupCodes +agentTriggerDeletionStartedAt'),
    );
    if (
      !user ||
      isDisabledLeafPrincipal(user) ||
      user.agentTriggerDeletionStartedAt != null ||
      String(user.tenantId) !== tenantId
    )
      return false;
    return deps.withTenant(tenantId, async () => {
      const role = await deps.getRoleByName(user.role || SystemRoles.USER);
      if (role?.permissions?.[PermissionTypes.BROWSER]?.[Permissions.USE] !== true) return false;
      return conversationId ? Boolean(await deps.getConvo(userId, conversationId)) : true;
    });
  };
}
