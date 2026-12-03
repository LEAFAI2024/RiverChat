import { z } from 'zod';
import { AdministrationError, OrganizationMembershipError } from '@librechat/data-schemas';
import type {
  AdministrationAccess,
  AdministrationScope,
  OrganizationMembershipStore,
} from '@librechat/data-schemas';
import type { RequestHandler } from 'express';
import type { ServerRequest } from '~/types/http';

export interface OrganizationMemberHandlersDeps {
  readAdministrationAccess: (userId: string) => Promise<AdministrationAccess>;
  members: Pick<OrganizationMembershipStore, 'list' | 'save'>;
  scopeExists: (scope: AdministrationScope) => Promise<boolean>;
  userExists: (userId: string) => Promise<boolean>;
  readUsers: (
    userIds: readonly string[],
  ) => Promise<Array<{ userId: string; name: string | null; email: string | null }>>;
  tenantId: () => string;
  reportUnavailable: () => void;
}
const userId = z.string().regex(/^[a-f\d]{24}$/);
const mutation = z
  .object({
    relationship: z.enum([
      'affiliated',
      'employee',
      'contractor',
      'representative',
      'member',
      'other',
    ]),
    title: z.string().trim().min(1).max(200).nullable(),
    active: z.boolean(),
    expectedRevision: z.number().int().min(0).max(2147483646),
    expectedPolicyRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    operationId: z.string().uuid(),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

/** Owner confirms affiliation; an affiliation never changes a User's account or permissions. */
export function createOrganizationMemberHandlers(deps: OrganizationMemberHandlersDeps): {
  list: RequestHandler;
  update: RequestHandler;
} {
  const handler =
    (writing: boolean): RequestHandler =>
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const actor = userId.safeParse((req as ServerRequest).user?.id);
      if (!actor.success) {
        res.status(401).json({ code: 'AUTHENTICATION_REQUIRED' });
        return;
      }
      const company = z.string().uuid().safeParse(req.params.companyId);
      const target = writing ? userId.safeParse(req.params.userId) : undefined;
      const input = writing ? mutation.safeParse(req.body) : undefined;
      if (
        !company.success ||
        !z.object({}).strict().safeParse(req.query).success ||
        (writing && (!target?.success || !input?.success))
      ) {
        res.status(400).json({ code: 'ORGANIZATION_MEMBER_REQUEST_INVALID' });
        return;
      }
      try {
        const authority = await deps.readAdministrationAccess(actor.data);
        if (authority.userId !== actor.data) throw new Error('ORGANIZATION_AUTHORITY_MISMATCH');
        const tenantId = deps.tenantId();
        const companyId = company.data.toLowerCase();
        const canRead =
          authority.isOwner ||
          authority.assignments.some(
            (scope) =>
              scope.active &&
              scope.tenantId === tenantId &&
              scope.scopeType === 'company' &&
              scope.scopeId === companyId,
          );
        if (!canRead || (writing && !authority.isOwner)) {
          res.status(403).json({ code: 'OWNER_REQUIRED' });
          return;
        }
        if (!(await deps.scopeExists({ tenantId, scopeType: 'company', scopeId: companyId }))) {
          res.status(404).json({ code: 'ORGANIZATION_NOT_FOUND' });
          return;
        }
        if (!writing) {
          const memberships = await deps.members.list(tenantId, companyId);
        const userIds = memberships
          .filter((member) => authority.isOwner || member.active)
          .map((member) => member.userId);
          const users = userIds.length > 0 ? await deps.readUsers(userIds) : [];
          const requested = new Set(userIds);
          const seen = new Set<string>();
          for (const user of users) {
            if (!requested.has(user.userId) || seen.has(user.userId))
              throw new Error('ORGANIZATION_MEMBER_USER_SCOPE_MISMATCH');
            seen.add(user.userId);
          }
          const profiles = new Map(
            users.map((user) => [user.userId, { name: user.name, email: user.email }]),
          );
          res
            .status(200)
            .json({
              companyId,
              members: memberships.map((member) => ({
                ...member,
                user: profiles.get(member.userId) ?? null,
              })),
            });
          return;
        }
        if (!target?.success || !input?.success)
          throw new Error('ORGANIZATION_MEMBER_VALIDATION_MISSING');
        if (input.data.expectedPolicyRevision !== authority.policyRevision) {
          res.status(409).json({ code: 'ORGANIZATION_MEMBER_CONFLICT' });
          return;
        }
        if (!(await deps.userExists(target.data))) {
          res.status(404).json({ code: 'ORGANIZATION_MEMBER_USER_NOT_FOUND' });
          return;
        }
        const change = {
          relationship: input.data.relationship,
          title: input.data.title,
          active: input.data.active,
          expectedRevision: input.data.expectedRevision,
          operationId: input.data.operationId,
          reason: input.data.reason,
        };
        const member = await deps.members.save({
          ...change,
          tenantId,
          companyId,
          userId: target.data,
          actorUserId: actor.data,
          authorizationRevision: authority.policyRevision,
        });
        res.status(200).json({ companyId, member, operationId: input.data.operationId });
      } catch (error) {
        if (error instanceof AdministrationError) {
          res
            .status(error.code === 'ADMINISTRATION_NOT_INITIALIZED' ? 503 : 403)
            .json({ code: error.code });
          return;
        }
        if (error instanceof OrganizationMembershipError) {
          res
            .status(error.code === 'ORGANIZATION_NOT_FOUND' ? 404 : 409)
            .json({ code: error.code });
          return;
        }
        deps.reportUnavailable();
        res.status(503).json({ code: 'ORGANIZATION_MEMBER_UNAVAILABLE' });
      }
    };
  return { list: handler(false), update: handler(true) };
}
