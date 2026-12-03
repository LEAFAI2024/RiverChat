import { z } from 'zod';
import { AdministrationError } from '@librechat/data-schemas';
import type { AdministrationMethods, AdministrationScope } from '@librechat/data-schemas';
import type { RequestHandler } from 'express';
import type { ServerRequest } from '~/types/http';

const userId = z.string().regex(/^[a-f\d]{24}$/i);
const revision = z
  .number()
  .int()
  .min(1)
  .max(Number.MAX_SAFE_INTEGER - 1);
const change = z.object({
  targetUserId: userId,
  operationId: z.string().regex(/^[a-zA-Z0-9_-]{8,128}$/),
  expectedPolicyRevision: revision,
  reason: z.string().trim().min(1).max(500),
});
const scope = z.object({
  tenantId: z
    .string()
    .min(1)
    .max(256)
    .refine((value) => value.trim() === value && !value.includes('\0')),
  scopeType: z.enum(['company', 'project']),
  scopeId: z
    .string()
    .min(1)
    .max(256)
    .refine((value) => value.trim() === value && !value.includes('\0')),
});
const assignment = change
  .extend({
    ...scope.shape,
    expectedAssignmentRevision: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER - 1),
    active: z.boolean(),
  })
  .strict();

export interface AdministrationHandlersDeps
  extends Pick<
    AdministrationMethods,
    | 'readAdministrationAccess'
    | 'transferAdministrationOwner'
    | 'changeAdministrationAssignment'
    | 'listAdministrationAssignments'
    | 'listAdministrationEvents'
  > {
  /** Resolves only existing IDs in the native directory, independently of channel enrollment. */
  scopeExists: (scope: AdministrationScope) => Promise<boolean>;
  listScopes: (
    scopeType?: AdministrationScope['scopeType'],
  ) => Promise<Array<AdministrationScope & { name: string }>>;
  reportUnavailable: () => void;
}

/** Mounted behind the same JWT/session middleware as ordinary account requests. */
export function createAdministrationHandlers(deps: AdministrationHandlersDeps): {
  me: RequestHandler;
  assignments: RequestHandler;
  events: RequestHandler;
  transferOwner: RequestHandler;
  changeAssignment: RequestHandler;
  directory: RequestHandler;
} {
  type Action = (request: Parameters<RequestHandler>[0], actorUserId: string) => Promise<object>;
  const boundary =
    (ownerOnly: boolean, action: Action): RequestHandler =>
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const actor = userId.safeParse((req as ServerRequest).user?.id);
      if (!actor.success) {
        res.status(401).json({ code: 'AUTHENTICATION_REQUIRED' });
        return;
      }
      try {
        if (ownerOnly && !(await deps.readAdministrationAccess(actor.data)).isOwner) {
          res.status(403).json({ code: 'OWNER_REQUIRED' });
          return;
        }
        res.status(200).json(await action(req, actor.data));
      } catch (error) {
        if (error instanceof z.ZodError) {
          res.status(400).json({ code: 'ADMINISTRATION_REQUEST_INVALID' });
          return;
        }
        if (error instanceof AdministrationError) {
          const statusByCode: Partial<Record<AdministrationError['code'], number>> = {
            ADMINISTRATION_TARGET_INVALID: 400,
            ADMINISTRATION_USER_NOT_FOUND: 404,
            OWNER_REQUIRED: 403,
            ADMINISTRATION_NOT_INITIALIZED: 503,
          };
          const status = statusByCode[error.code] ?? 409;
          res.status(status).json({ code: error.code });
          return;
        }
        deps.reportUnavailable();
        res.status(503).json({ code: 'ADMINISTRATION_UNAVAILABLE' });
      }
    };

  const target = z.object({ targetUserId: userId.optional() }).strict();
  return {
    me: boundary(false, async (req, actor) => {
      z.object({}).strict().parse(req.query);
      return { administration: await deps.readAdministrationAccess(actor) };
    }),
    directory: boundary(false, async (req, actor) => {
      const input = z
        .object({ scopeType: z.enum(['company', 'project']).optional() })
        .strict()
        .parse(req.query);
      const access = await deps.readAdministrationAccess(actor);
      const scopes = await deps.listScopes(input.scopeType);
      return {
        scopes: access.isOwner
          ? scopes
          : scopes.filter((scope) =>
              access.assignments.some(
                (grant) =>
                  grant.active &&
                  grant.tenantId === scope.tenantId &&
                  grant.scopeType === scope.scopeType &&
                  grant.scopeId === scope.scopeId,
              ),
            ),
      };
    }),
    assignments: boundary(true, async (req) => {
      const input = target.parse(req.query);
      return { assignments: await deps.listAdministrationAssignments(input.targetUserId) };
    }),
    events: boundary(true, async (req) => {
      const input = target.parse(req.query);
      return { events: await deps.listAdministrationEvents(input.targetUserId) };
    }),
    transferOwner: boundary(true, async (req, actorUserId) => {
      z.object({}).strict().parse(req.query);
      const input = change.strict().parse(req.body);
      await deps.transferAdministrationOwner({ ...input, actorUserId });
      return { operationId: input.operationId };
    }),
    changeAssignment: boundary(true, async (req, actorUserId) => {
      z.object({}).strict().parse(req.query);
      const parsed = assignment.parse(req.body);
      const input = {
        ...parsed,
        scopeId: parsed.scopeType === 'company' ? parsed.scopeId.toLowerCase() : parsed.scopeId,
      };
      // Revoking a stale assignment must still work after its native resource was removed.
      if (input.active && !(await deps.scopeExists(scope.parse(input)))) {
        throw new AdministrationError('ADMINISTRATION_TARGET_INVALID');
      }
      await deps.changeAdministrationAssignment({ ...input, actorUserId });
      return { operationId: input.operationId };
    }),
  };
}
