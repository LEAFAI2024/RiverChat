import { z } from 'zod';
import { Router } from 'express';
import { actionPolicyInputSchema } from 'librechat-data-provider';
import type { ActionGovernanceMethods, ActionPolicyInput } from 'librechat-data-provider';
import type { Request, RequestHandler } from 'express';
import { assessCrsAction, crsFactorsSchema } from './crs';

interface Administrator {
  tenantId: string;
  actorUserId: string;
}
export interface ActionGovernanceAdminOptions {
  requireAuth: RequestHandler;
  context: (request: Request, operation: 'read' | 'manage') => Promise<Administrator>;
  store: Pick<
    ActionGovernanceMethods,
    | 'listActionPolicies'
    | 'saveActionPolicy'
    | 'listActionPolicyVersions'
    | 'getActionPoliciesForScopes'
  >;
  projects: (tenantId: string) => Promise<Array<{ id: string; name: string }>>;
  defaults: () => Promise<Omit<ActionPolicyInput, 'scopeType' | 'scopeId'>>;
}

class PolicyHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

/** Policy writes and simulations are restricted to the authenticated system administrator. */
export function createActionGovernanceAdminRouter(options: ActionGovernanceAdminOptions): Router {
  const router = Router();
  router.use(options.requireAuth);
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const handle =
    (
      operation: 'read' | 'manage',
      run: (req: Request, context: Administrator) => Promise<object>,
    ): RequestHandler =>
    async (req, res) => {
      try {
        const context = await options.context(req, operation);
        res.json(await run(req, context));
      } catch (error) {
        if (error instanceof PolicyHttpError) {
          res.status(error.status).json({ error_code: error.code });
          return;
        }
        const code = error instanceof Error && 'code' in error ? error.code : undefined;
        if (code === 'SESSION_INVALID') {
          res.status(401).json({ error_code: 'SESSION_INVALID' });
          return;
        }
        if (code === 'ACTION_GOVERNANCE_FORBIDDEN') {
          res.status(403).json({ error_code: code });
          return;
        }
        if (code === 'ACTION_POLICY_VERSION_CONFLICT') {
          res.status(409).json({ error_code: code });
          return;
        }
        res.status(503).json({ error_code: 'ACTION_POLICY_REQUEST_FAILED' });
      }
    };
  const project = async (req: Request, tenantId: string): Promise<string> => {
    if (
      !/^[1-9]\d*$/.test(req.params.projectId) ||
      !Number.isSafeInteger(Number(req.params.projectId))
    )
      throw new PolicyHttpError(400, 'ACTION_PROJECT_INVALID');
    const projects = await options.projects(tenantId);
    if (!projects.some((item) => item.id === req.params.projectId))
      throw new PolicyHttpError(404, 'ACTION_PROJECT_NOT_FOUND');
    return req.params.projectId;
  };
  router.get(
    '/projects',
    handle('read', async (_req, context) => ({
      projects: await options.projects(context.tenantId),
    })),
  );
  router.get(
    '/defaults',
    handle('read', async () => ({ defaults: await options.defaults(), saved: false })),
  );
  router.get(
    '/policies',
    handle('read', async (_req, context) => ({
      policies: await options.store.listActionPolicies(context),
    })),
  );
  router.get(
    '/policies/:projectId/history',
    handle('read', async (req, context) => {
      const id = await project(req, context.tenantId);
      return {
        versions: await options.store.listActionPolicyVersions({
          tenantId: context.tenantId,
          scopeType: 'project',
          scopeId: id,
        }),
      };
    }),
  );
  router.put(
    '/policies/:projectId',
    handle('manage', async (req, context) => {
      const id = await project(req, context.tenantId);
      const input = actionPolicyInputSchema
        .extend({ expectedVersion: z.number().int().nonnegative() })
        .safeParse(req.body);
      if (!input.success || input.data.scopeType !== 'project' || input.data.scopeId !== id)
        throw new PolicyHttpError(400, 'ACTION_POLICY_INPUT_INVALID');
      const { expectedVersion, ...policy } = input.data;
      return {
        policy: await options.store.saveActionPolicy({
          tenantId: context.tenantId,
          updatedBy: context.actorUserId,
          input: policy,
          expectedVersion,
        }),
      };
    }),
  );
  router.post(
    '/policies/:projectId/simulate',
    handle('read', async (req, context) => {
      const id = await project(req, context.tenantId);
      const input = z
        .object({ factors: crsFactorsSchema, expectedVersion: z.number().int().nonnegative() })
        .strict()
        .safeParse(req.body);
      if (!input.success) throw new PolicyHttpError(400, 'CRS_SIMULATION_INPUT_INVALID');
      const scopes = [{ scopeType: 'project' as const, scopeId: id }];
      const policies = await options.store.getActionPoliciesForScopes({
        tenantId: context.tenantId,
        scopes,
      });
      const policy = policies.find((item) => item.scopeId === id && item.scopeType === 'project');
      if ((policy?.version ?? 0) !== input.data.expectedVersion)
        throw new PolicyHttpError(409, 'ACTION_POLICY_VERSION_CONFLICT');
      return {
        simulation: true,
        assessment: assessCrsAction({ factors: input.data.factors, scopes, policies }),
      };
    }),
  );
  return router;
}
