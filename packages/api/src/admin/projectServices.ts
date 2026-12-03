import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import type { AdministrationMethods, AdministrationScope } from '@librechat/data-schemas';
import type { ServerRequest } from '~/types/http';

type Service = 'riverchat' | 'browser';
type Dependencies = {
  readAdministrationAccess: AdministrationMethods['readAdministrationAccess'];
  tenantId: () => string;
  scopeExists: (scope: AdministrationScope) => Promise<boolean>;
  services: {
    read: (groupId: string) => Promise<{ riverchat: boolean | null; browser: boolean | null }>;
    set: (input: {
      groupId: string;
      service: Service;
      enabled: boolean;
      actorUserId: string;
      audit: {
        auditId: string;
        policyRevision: number;
        authority: 'owner' | 'project';
        assignmentRevision: number | null;
      };
    }) => Promise<void>;
  };
  reportUnavailable: () => void;
};

const identifier = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value.trim() === value && !value.includes('\0'));
const body = z.object({ service: z.enum(['riverchat', 'browser']), enabled: z.boolean() }).strict();

export function createProjectServiceHandlers(deps: Dependencies): {
  read: RequestHandler;
  update: RequestHandler;
} {
  const execute =
    (write: boolean): RequestHandler =>
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const actor = z
        .string()
        .regex(/^[a-f\d]{24}$/i)
        .safeParse((req as ServerRequest).user?.id);
      if (!actor.success) {
        res.status(401).json({ code: 'AUTHENTICATION_REQUIRED' });
        return;
      }
      const group = identifier.safeParse(req.params.groupId);
      const payload = write ? body.safeParse(req.body) : undefined;
      if (!group.success || (payload && !payload.success) || Object.keys(req.query).length) {
        res.status(400).json({ code: 'PROJECT_SERVICE_REQUEST_INVALID' });
        return;
      }
      try {
        const tenantId = deps.tenantId();
        const access = await deps.readAdministrationAccess(actor.data);
        const assignment = access.assignments.find(
          (grant) =>
            grant.active &&
            grant.tenantId === tenantId &&
            grant.scopeType === 'project' &&
            grant.scopeId === group.data,
        );
        if (!access.isOwner && !assignment) {
          res.status(403).json({ code: 'PROJECT_ADMIN_REQUIRED' });
          return;
        }
        if (!(await deps.scopeExists({ tenantId, scopeType: 'project', scopeId: group.data }))) {
          res.status(404).json({ code: 'PROJECT_NOT_FOUND' });
          return;
        }
        if (payload?.success)
          await deps.services.set({
            groupId: group.data,
            actorUserId: actor.data,
            ...payload.data,
            audit: {
              auditId: randomUUID(),
              policyRevision: access.policyRevision,
              authority: access.isOwner ? 'owner' : 'project',
              assignmentRevision: access.isOwner ? null : assignment!.revision,
            },
          });
        res.json({ services: await deps.services.read(group.data) });
      } catch {
        deps.reportUnavailable();
        res.status(503).json({ code: 'PROJECT_SERVICE_UNAVAILABLE' });
      }
    };
  return { read: execute(false), update: execute(true) };
}
