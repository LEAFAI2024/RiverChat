import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import {
  AdministrationError,
  OrganizationDirectoryError,
  organizationProfileSchema,
} from '@librechat/data-schemas';
import type { AdministrationAccess, OrganizationDirectoryStore } from '@librechat/data-schemas';
import type { RequestHandler } from 'express';
import type { ServerRequest } from '~/types/http';

export interface OrganizationHandlersDeps {
  readAdministrationAccess: (userId: string) => Promise<AdministrationAccess>;
  directory: Pick<OrganizationDirectoryStore, 'list' | 'save'>;
  tenantId: () => string;
  reportUnavailable: () => void;
}
const mutation = z
  .object({
    name: z.string().trim().min(1).max(200),
    profile: organizationProfileSchema,
    expectedRevision: z.number().int().min(0).max(2147483646),
    expectedPolicyRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    operationId: z.string().uuid(),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

/** Same authenticated principal and DB assignments as the rest of administration. */
export function createOrganizationHandlers(deps: OrganizationHandlersDeps): {
  list: RequestHandler;
  create: RequestHandler;
  update: RequestHandler;
} {
  type Action = (
    req: Parameters<RequestHandler>[0],
    authority: AdministrationAccess,
    tenantId: string,
  ) => Promise<object>;
  const boundary =
    (action: Action): RequestHandler =>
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
      try {
        z.object({}).strict().parse(req.query);
        const authority = await deps.readAdministrationAccess(actor.data);
        res.status(200).json(await action(req, authority, deps.tenantId()));
      } catch (error) {
        if (error instanceof z.ZodError) {
          res.status(400).json({ code: 'ORGANIZATION_REQUEST_INVALID' });
          return;
        }
        if (error instanceof AdministrationError) {
          res
            .status(error.code === 'ADMINISTRATION_NOT_INITIALIZED' ? 503 : 403)
            .json({ code: error.code });
          return;
        }
        if (error instanceof OrganizationDirectoryError) {
          res.status(error.code === 'ORGANIZATION_CONFLICT' ? 409 : 400).json({ code: error.code });
          return;
        }
        deps.reportUnavailable();
        res.status(503).json({ code: 'ORGANIZATION_UNAVAILABLE' });
      }
    };
  const allowed = (authority: AdministrationAccess, tenantId: string, companyId: string) =>
    authority.isOwner ||
    authority.assignments.some(
      (entry) =>
        entry.active &&
        entry.tenantId === tenantId &&
        entry.scopeType === 'company' &&
        entry.scopeId === companyId,
    );
  const save = async (
    req: Parameters<RequestHandler>[0],
    authority: AdministrationAccess,
    tenantId: string,
    companyId: string,
    creating: boolean,
  ) => {
    if (!allowed(authority, tenantId, companyId)) throw new AdministrationError('OWNER_REQUIRED');
    const input = mutation.parse(req.body);
    if (creating ? input.expectedRevision !== 0 : input.expectedRevision === 0)
      throw new OrganizationDirectoryError('ORGANIZATION_CONFLICT');
    if (input.expectedPolicyRevision !== authority.policyRevision)
      throw new OrganizationDirectoryError('ORGANIZATION_CONFLICT');
    const organization = await deps.directory.save({
      tenantId,
      companyId,
      name: input.name,
      profile: input.profile,
      expectedRevision: input.expectedRevision,
      operationId: input.operationId,
      reason: input.reason,
      actorUserId: authority.userId,
      authorizationRevision: authority.policyRevision,
    });
    return { organization, operationId: input.operationId };
  };
  return {
    list: boundary(async (_req, authority, tenantId) => {
      if (
        !authority.isOwner &&
        !authority.assignments.some(
          (entry) => entry.active && entry.tenantId === tenantId && entry.scopeType === 'company',
        )
      )
        throw new AdministrationError('OWNER_REQUIRED');
      const organizations = await deps.directory.list(tenantId);
      return {
        organizations: organizations.filter((entry) =>
          allowed(authority, tenantId, entry.companyId),
        ),
      };
    }),
    create: boundary(async (req, authority, tenantId) => {
      if (!authority.isOwner) throw new AdministrationError('OWNER_REQUIRED');
      return save(req, authority, tenantId, randomUUID(), true);
    }),
    update: boundary((req, authority, tenantId) =>
      save(
        req,
        authority,
        tenantId,
        z.string().uuid().parse(req.params.companyId).toLowerCase(),
        false,
      ),
    ),
  };
}
