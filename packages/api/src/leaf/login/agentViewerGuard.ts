import { z } from 'zod';
import { SystemRoles } from 'librechat-data-provider';
import type { IUser } from '@librechat/data-schemas';
import type { RequestHandler } from 'express';

const user = z.object({ type: z.literal('user'), id: z.string().regex(/^[a-f\d]{24}$/i) });
const role = z.object({ type: z.literal('role'), id: z.literal(SystemRoles.USER) });
const principal = z.discriminatedUnion('type', [user.strict(), role.strict()]);
const grant = z.discriminatedUnion('type', [
  user.extend({ accessRoleId: z.literal('agent_viewer') }).strict(),
  role.extend({ accessRoleId: z.literal('agent_viewer') }).strict(),
]);
const body = z
  .object({
    updated: z.array(grant).default([]),
    removed: z.array(principal).default([]),
  })
  .strict()
  .refine((value) => value.updated.length + value.removed.length === 1);

/** Permit one local user or the tenant's ordinary-user role, only as an Agent viewer. */
export function createLeafAgentViewerGuard(deps: {
  findUser: (filter: { _id: string; tenantId: string }) => Promise<unknown>;
}): RequestHandler {
  return async (req, res, next) => {
    if (!res.locals.leafDeploymentAgentAdmin) {
      next();
      return;
    }
    const parsed = body.safeParse(req.body);
    const tenantId = (req.user as IUser | undefined)?.tenantId;
    if (!parsed.success || !tenantId) {
      res.sendStatus(400);
      return;
    }
    const target = parsed.data.updated[0] ?? parsed.data.removed[0];
    if (target.type === 'role') {
      next();
      return;
    }
    try {
      if (!(await deps.findUser({ _id: target.id, tenantId }))) {
        res.sendStatus(404);
        return;
      }
      next();
    } catch {
      res.sendStatus(503);
    }
  };
}
