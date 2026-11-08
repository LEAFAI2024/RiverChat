import { tenantStorage } from '@librechat/data-schemas';
import { z } from 'zod';
import type { RequestHandler } from 'express';
import type { IUser } from '@librechat/data-schemas';

const tenantSchema = z.string().trim().min(1).max(128);

/** Bind a platform Agent manager to this LEAF deployment for this request only. */
export function createLeafAgentAdminScope(deps: {
  deploymentTenant: () => string | null;
  hasPlatformAccess: (user: IUser) => Promise<boolean>;
}): RequestHandler {
  return async (req, res, next) => {
    const user = req.user as IUser | undefined;
    if (!user?.id) {
      res.sendStatus(401);
      return;
    }
    if (user.tenantId != null) {
      next();
      return;
    }
    try {
      const tenant = deps.deploymentTenant();
      if (tenant == null) {
        next();
        return;
      }
      const parsed = tenantSchema.safeParse(tenant);
      if (!parsed.success || parsed.data !== tenant || !(await deps.hasPlatformAccess(user))) {
        res.sendStatus(403);
        return;
      }
      const scopedUser = Object.create(user) as IUser;
      Object.defineProperty(scopedUser, 'tenantId', { value: tenant, enumerable: true });
      req.user = scopedUser as typeof req.user;
      res.locals.leafDeploymentAgentAdmin = true;
      tenantStorage.run({ ...tenantStorage.getStore(), tenantId: tenant }, next);
    } catch {
      res.sendStatus(503);
    }
  };
}
