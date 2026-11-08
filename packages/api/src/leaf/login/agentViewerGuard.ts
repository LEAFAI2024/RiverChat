import { z } from 'zod';
import type { IUser } from '@librechat/data-schemas';
import type { RequestHandler } from 'express';

const user = z.object({ type: z.literal('user'), id: z.string().regex(/^[a-f\d]{24}$/i) });
const role = z.object({
  type: z.literal('role'),
  id: z
    .string()
    .min(1)
    .max(500)
    .refine((name) => name.trim() === name && !/\p{Cc}/u.test(name)),
});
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

/** Permit one verified local user or role, only as an Agent viewer. */
export function createLeafAgentViewerGuard(deps: {
  findUser: (filter: { _id: string; tenantId: string }) => Promise<unknown>;
  findRolesByNames: (names: string[]) => Promise<Array<{ name: string }>>;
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
    try {
      if (target.type === 'role') {
        const roles = await deps.findRolesByNames([target.id]);
        if (roles.length !== 1 || roles[0].name !== target.id) {
          res.sendStatus(404);
          return;
        }
        next();
        return;
      }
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

/** Lists role names within the already-authorized deployment scope. */
export function createLeafAgentRolesHandler(deps: {
  listRoles: (options: { limit: number; offset: number }) => Promise<Array<{ name: string }>>;
  countRoles: () => Promise<number>;
}): RequestHandler {
  return async (req, res) => {
    const raw = req.query.offset;
    if (raw !== undefined && (typeof raw !== 'string' || !/^(0|[1-9]\d*)$/.test(raw))) {
      res.sendStatus(400);
      return;
    }
    const offset = raw === undefined ? 0 : Number(raw);
    if (!Number.isSafeInteger(offset)) {
      res.sendStatus(400);
      return;
    }
    try {
      const [roles, total] = await Promise.all([
        deps.listRoles({ limit: 50, offset }),
        deps.countRoles(),
      ]);
      res.set('Cache-Control', 'private, no-store');
      res.json({ roles: roles.map(({ name }) => ({ name })), total, offset });
    } catch {
      res.status(503).json({ error_code: 'AGENT_ROLES_UNAVAILABLE' });
    }
  };
}
