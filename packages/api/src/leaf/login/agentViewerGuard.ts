import { z } from 'zod';
import type { RequestHandler } from 'express';

const principal = z.object({ type: z.literal('user'), id: z.string().regex(/^[a-f\d]{24}$/i) });
const grant = principal.extend({ accessRoleId: z.literal('agent_viewer') });
const body = z
  .object({
    updated: z.array(grant).default([]),
    removed: z.array(principal).default([]),
  })
  .strict()
  .refine((value) => value.updated.length + value.removed.length === 1);

/** Limit deployment-scoped administrators to one explicitly identified local viewer at a time. */
export function createLeafAgentViewerGuard(deps: {
  findUser: (filter: { _id: string; tenantId: string }) => Promise<unknown>;
}): RequestHandler {
  return async (req, res, next) => {
    if (!res.locals.leafDeploymentAgentAdmin) {
      next();
      return;
    }
    const parsed = body.safeParse(req.body);
    const tenantId = req.user?.tenantId;
    if (!parsed.success || !tenantId) {
      res.sendStatus(400);
      return;
    }
    const target = parsed.data.updated[0] ?? parsed.data.removed[0];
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
