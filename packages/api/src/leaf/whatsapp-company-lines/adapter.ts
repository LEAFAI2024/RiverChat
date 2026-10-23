import { SystemRoles } from 'librechat-data-provider';
import { SystemCapabilities, SYSTEM_TENANT_ID } from '@librechat/data-schemas';
import type { SystemCapability } from '@librechat/data-schemas';
import type { Request } from 'express';
import type { WhatsAppCompanyLineAdminOptions } from './admin';
import type { ServerRequest } from '~/types/http';

interface AdminAccessDependencies {
  tenantId: string | undefined;
  hasCapability: (
    request: Request,
    capability: SystemCapability,
    options: { platformOnly: boolean },
  ) => Promise<boolean>;
}

/** Platform grants authorize the configured LEAF tenant, never a client-selected tenant. */
export function createWhatsAppCompanyLineAdminAccess(
  dependencies: AdminAccessDependencies,
): Pick<WhatsAppCompanyLineAdminOptions, 'resolveTrustedContext' | 'authorize'> {
  const tenantId = dependencies.tenantId;
  const configured =
    typeof tenantId === 'string' &&
    tenantId.length > 0 &&
    tenantId.trim() === tenantId &&
    tenantId !== SYSTEM_TENANT_ID;

  function principal(request: Request) {
    const user = (request as ServerRequest).user;
    if (!configured || !user || typeof user.id !== 'string' || !user.id) return null;
    if (user.tenantId !== undefined) {
      if (user.tenantId !== tenantId) return null;
      return { id: user.id, platformOnly: false };
    }
    if (user.role !== SystemRoles.ADMIN) return null;
    return { id: user.id, platformOnly: true };
  }

  return {
    async resolveTrustedContext(request) {
      const actor = principal(request);
      if (
        !actor ||
        typeof tenantId !== 'string' ||
        !(await dependencies.hasCapability(request, SystemCapabilities.ACCESS_ADMIN, {
          platformOnly: actor.platformOnly,
        }))
      )
        return null;
      return { tenantId, actorUserId: actor.id };
    },
    async authorize(request, context, permission) {
      const actor = principal(request);
      if (!actor || context.tenantId !== tenantId || context.actorUserId !== actor.id) return false;
      if (
        !(await dependencies.hasCapability(request, SystemCapabilities.ACCESS_ADMIN, {
          platformOnly: actor.platformOnly,
        }))
      )
        return false;
      return dependencies.hasCapability(
        request,
        permission === 'read' ? SystemCapabilities.READ_USERS : SystemCapabilities.MANAGE_USERS,
        { platformOnly: actor.platformOnly },
      );
    },
  };
}
