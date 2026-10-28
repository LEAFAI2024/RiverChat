import { Router } from 'express';
import type { Request, RequestHandler } from 'express';
import type { AuthContext } from '../foundation/types';
import type { AutoProvisionResult } from './auto';

interface Account {
  id: string;
  tenantId: string;
  projectId: string;
  projectName: string | null;
  holderId: string | null;
  version: number;
}

interface Dependencies {
  requireAuth: RequestHandler;
  context(request: Request): Promise<AuthContext>;
  list(tenantId: string, userId: string): Promise<Account[]>;
  verifyProjects(context: AuthContext, projectIds: string[]): Promise<string[]>;
  eligibleProject(context: AuthContext, projectId: string): Promise<boolean>;
  provision(actor: AuthContext, projectIds: string[]): Promise<void>;
  autoProvision(actor: AuthContext, expectedProjectId: string): Promise<AutoProvisionResult>;
}

const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value;

/** Only lists assignment metadata; resource operations still require their own authorization. */
export function createRcPersonalRouter(deps: Dependencies): Router {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.get('/accounts', deps.requireAuth, async (req, res) => {
    try {
      const actor = await deps.context(req);
      const valid = (rows: Account[]) =>
        rows.every(
          (row) =>
            validId(row.id) &&
            row.tenantId === actor.tenantId &&
            row.holderId === actor.riverUserId &&
            validId(row.projectId) &&
            (row.projectName === null || typeof row.projectName === 'string') &&
            Number.isSafeInteger(row.version) &&
            row.version >= 0,
        );
      const rows = await deps.list(actor.tenantId, actor.riverUserId);
      if (!valid(rows)) throw new Error('INVALID_ACCOUNT_STORE_RESULT');
      const projects = [...new Set(rows.map((row) => row.projectId))];
      const permitted = await deps.verifyProjects(actor, projects);
      if (
        permitted.length !== projects.length ||
        new Set(permitted).size !== projects.length ||
        permitted.some((id) => !projects.includes(id))
      )
        throw new Error('INVALID_AUTHORITY_RESULT');
      const currentActor = await deps.context(req);
      if (
        currentActor.tenantId !== actor.tenantId ||
        currentActor.riverUserId !== actor.riverUserId ||
        currentActor.leafUserId !== actor.leafUserId ||
        currentActor.sessionId !== actor.sessionId
      )
        return void res.status(401).json({ ok: false, error: 'UNAUTHENTICATED' });
      const latest = await deps.list(actor.tenantId, actor.riverUserId);
      if (!valid(latest)) throw new Error('INVALID_ACCOUNT_STORE_RESULT');
      const versionKey = (row: Account) => JSON.stringify([row.id, row.projectId, row.version]);
      if (
        rows.length !== latest.length ||
        rows.some((row, index) => versionKey(row) !== versionKey(latest[index]))
      )
        return void res.status(409).json({ ok: false, error: 'RC_ASSIGNMENT_CHANGED' });
      return void res.json({
        ok: true,
        value: latest
          .filter((row) => permitted.includes(row.projectId))
          .map(({ id, projectId, projectName, version }) => ({
            id,
            projectId,
            projectName,
            version,
          })),
      });
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'SESSION_INVALID')
        return void res.status(401).json({ ok: false, error: 'UNAUTHENTICATED' });
      return void res.status(503).json({ ok: false, error: 'RC_ACCESS_UNAVAILABLE' });
    }
  });
  router.post('/accounts/auto', deps.requireAuth, async (req, res) => {
    try {
      const body: unknown = req.body;
      if (
        typeof body !== 'object' ||
        body === null ||
        Array.isArray(body) ||
        Object.keys(body).length !== 1 ||
        !('projectId' in body) ||
        !validId(body.projectId)
      )
        return void res.status(400).json({ ok: false, error: 'RC_PROJECT_REQUIRED' });
      const actor = await deps.context(req);
      const result = await deps.autoProvision(actor, body.projectId);
      const current = await deps.context(req);
      if (
        current.tenantId !== actor.tenantId ||
        current.riverUserId !== actor.riverUserId ||
        current.leafUserId !== actor.leafUserId ||
        current.sessionId !== actor.sessionId
      )
        return void res.status(401).json({ ok: false, error: 'UNAUTHENTICATED' });
      if (!result.ok)
        return void res.status(result.error === 'RC_SELECTION_CHANGED' ? 409 : 503).json(result);
      return void res.json({ ok: true, value: result });
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'RC_PROVISION_SELECTION_CHANGED'
      )
        return void res.status(409).json({ ok: false, error: 'RC_SELECTION_CHANGED' });
      if (error && typeof error === 'object' && 'code' in error && error.code === 'SESSION_INVALID')
        return void res.status(401).json({ ok: false, error: 'UNAUTHENTICATED' });
      return void res.status(503).json({ ok: false, error: 'RC_ACCESS_UNAVAILABLE' });
    }
  });
  router.post('/accounts/ensure', deps.requireAuth, async (req, res) => {
    try {
      const actor = await deps.context(req);
      const body: unknown = req.body;
      if (
        typeof body !== 'object' ||
        body === null ||
        Array.isArray(body) ||
        Object.keys(body).length !== 1 ||
        !('projectId' in body) ||
        !validId(body.projectId)
      )
        return void res.status(400).json({ ok: false, error: 'RC_PROJECT_REQUIRED' });
      const projectId = body.projectId;
      if (!(await deps.eligibleProject(actor, projectId)))
        return void res.status(503).json({ ok: false, error: 'RC_PROJECT_AUTHORITY_UNAVAILABLE' });
      const projectIds = [projectId];
      const permitted = await deps.verifyProjects(actor, projectIds);
      if (
        permitted.length !== projectIds.length ||
        new Set(permitted).size !== projectIds.length ||
        permitted.some((id) => !projectIds.includes(id))
      )
        return void res.status(403).json({ ok: false, error: 'FORBIDDEN' });
      await deps.provision(actor, permitted);
      const current = await deps.context(req);
      if (
        current.tenantId !== actor.tenantId ||
        current.riverUserId !== actor.riverUserId ||
        current.leafUserId !== actor.leafUserId ||
        current.sessionId !== actor.sessionId
      )
        return void res.status(401).json({ ok: false, error: 'UNAUTHENTICATED' });
      return void res.status(204).end();
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'SESSION_INVALID')
        return void res.status(401).json({ ok: false, error: 'UNAUTHENTICATED' });
      return void res.status(503).json({ ok: false, error: 'RC_ACCESS_UNAVAILABLE' });
    }
  });
  return router;
}
