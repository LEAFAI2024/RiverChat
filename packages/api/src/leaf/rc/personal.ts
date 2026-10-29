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

interface Assignment {
  id: string;
  tenantId: string;
  projectId: string;
  holderId: string | null;
  version: number;
}

interface Dependencies {
  requireAuth: RequestHandler;
  context(request: Request): Promise<AuthContext>;
  list(tenantId: string, userId: string): Promise<Account[]>;
  getById(tenantId: string, id: string): Promise<Assignment | null>;
  getSelection(tenantId: string, userId: string): Promise<{ rcId: string; version: number } | null>;
  setSelection(tenantId: string, userId: string, rcId: string, version: number): Promise<boolean>;
  verifyProjects(context: AuthContext, projectIds: string[]): Promise<string[]>;
  eligibleProject(context: AuthContext, projectId: string): Promise<boolean>;
  provision(actor: AuthContext, projectIds: string[]): Promise<void>;
  autoProvision(actor: AuthContext, expectedProjectId: string): Promise<AutoProvisionResult>;
}

const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value;
const sameContext = (a: AuthContext, b: AuthContext): boolean =>
  a.tenantId === b.tenantId &&
  a.riverUserId === b.riverUserId &&
  a.leafUserId === b.leafUserId &&
  a.sessionId === b.sessionId;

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
        new Set(permitted).size !== permitted.length ||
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
  router.get('/accounts/selection', deps.requireAuth, async (req, res) => {
    try {
      const actor = await deps.context(req);
      const rows = await deps.list(actor.tenantId, actor.riverUserId);
      if (
        !rows.every(
          (row) =>
            validId(row.id) &&
            row.tenantId === actor.tenantId &&
            row.holderId === actor.riverUserId &&
            validId(row.projectId) &&
            (row.projectName === null || typeof row.projectName === 'string') &&
            Number.isSafeInteger(row.version) &&
            row.version >= 0,
        )
      )
        throw new Error('INVALID_ACCOUNT_STORE_RESULT');
      const projects = [...new Set(rows.map((row) => row.projectId))];
      const permitted = await deps.verifyProjects(actor, projects);
      if (
        new Set(permitted).size !== permitted.length ||
        permitted.some((id) => !projects.includes(id))
      )
        throw new Error('INVALID_AUTHORITY_RESULT');
      const currentActor = await deps.context(req);
      if (!sameContext(actor, currentActor))
        return void res.status(401).json({ ok: false, error: 'UNAUTHENTICATED' });
      const available = rows.filter((row) => permitted.includes(row.projectId));
      let value:
        | { state: 'none' | 'required' }
        | {
            state: 'auto' | 'selected';
            selection: { id: string; projectId: string; projectName: string | null; version: number };
          };
      if (available.length === 0) value = { state: 'none' };
      else if (available.length === 1) {
        const { id, projectId, projectName, version } = available[0];
        value = { state: 'auto', selection: { id, projectId, projectName, version } };
      } else {
        const preference = await deps.getSelection(actor.tenantId, actor.riverUserId);
        const selected = preference
          ? available.find((row) => row.id === preference.rcId && row.version === preference.version)
          : undefined;
        if (!selected) value = { state: 'required' };
        else {
          const { id, projectId, projectName, version } = selected;
          value = { state: 'selected', selection: { id, projectId, projectName, version } };
        }
      }
      if (value.state === 'auto' || value.state === 'selected') {
        const selection = value.selection;
        const current = await deps.getById(actor.tenantId, selection.id);
        if (
          !current ||
          current.tenantId !== actor.tenantId ||
          current.holderId !== actor.riverUserId ||
          current.projectId !== selection.projectId ||
          current.version !== selection.version
        )
          return void res.status(409).json({ ok: false, error: 'RC_ASSIGNMENT_CHANGED' });
      }
      if (!sameContext(actor, await deps.context(req)))
        return void res.status(401).json({ ok: false, error: 'UNAUTHENTICATED' });
      return void res.json({ ok: true, value });
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'SESSION_INVALID')
        return void res.status(401).json({ ok: false, error: 'UNAUTHENTICATED' });
      return void res.status(503).json({ ok: false, error: 'RC_ACCESS_UNAVAILABLE' });
    }
  });
  router.put('/accounts/selection', deps.requireAuth, async (req, res) => {
    try {
      const body: unknown = req.body;
      if (
        typeof body !== 'object' ||
        body === null ||
        Array.isArray(body) ||
        Object.keys(body).length !== 2 ||
        !('id' in body) ||
        !validId(body.id) ||
        !('version' in body) ||
        typeof body.version !== 'number' ||
        !Number.isSafeInteger(body.version) ||
        body.version < 0
      )
        return void res.status(400).json({ ok: false, error: 'INVALID_RC_SELECTION' });
      const actor = await deps.context(req);
      const assignment = await deps.getById(actor.tenantId, body.id);
      if (
        !assignment ||
        assignment.tenantId !== actor.tenantId ||
        assignment.id !== body.id ||
        assignment.holderId !== actor.riverUserId ||
        assignment.version !== body.version
      )
        return void res.status(409).json({ ok: false, error: 'RC_ASSIGNMENT_CHANGED' });
      const permitted = await deps.verifyProjects(actor, [assignment.projectId]);
      if (permitted.length !== 1 || permitted[0] !== assignment.projectId)
        return void res.status(403).json({ ok: false, error: 'FORBIDDEN' });
      const [currentActor, latest] = await Promise.all([
        deps.context(req),
        deps.getById(actor.tenantId, body.id),
      ]);
      if (!sameContext(actor, currentActor))
        return void res.status(401).json({ ok: false, error: 'UNAUTHENTICATED' });
      if (
        !latest ||
        latest.holderId !== actor.riverUserId ||
        latest.projectId !== assignment.projectId ||
        latest.version !== assignment.version
      )
        return void res.status(409).json({ ok: false, error: 'RC_ASSIGNMENT_CHANGED' });
      if (!(await deps.setSelection(actor.tenantId, actor.riverUserId, body.id, body.version)))
        return void res.status(409).json({ ok: false, error: 'RC_ASSIGNMENT_CHANGED' });
      const options = await deps.list(actor.tenantId, actor.riverUserId);
      if (
        !options.every(
          (row) =>
            validId(row.id) &&
            row.tenantId === actor.tenantId &&
            row.holderId === actor.riverUserId &&
            validId(row.projectId) &&
            (row.projectName === null || typeof row.projectName === 'string') &&
            Number.isSafeInteger(row.version) &&
            row.version >= 0,
        )
      )
        throw new Error('INVALID_ACCOUNT_STORE_RESULT');
      const selected = options.find(
        (row) => row.id === body.id && row.projectId === assignment.projectId && row.version === body.version,
      );
      if (!selected) return void res.status(409).json({ ok: false, error: 'RC_ASSIGNMENT_CHANGED' });
      if (!sameContext(actor, await deps.context(req)))
        return void res.status(401).json({ ok: false, error: 'UNAUTHENTICATED' });
      const stillPermitted = await deps.verifyProjects(actor, [assignment.projectId]);
      if (stillPermitted.length !== 1 || stillPermitted[0] !== assignment.projectId)
        return void res.status(403).json({ ok: false, error: 'FORBIDDEN' });
      const { id, projectId, projectName, version } = selected;
      return void res.json({
        ok: true,
        value: { id, projectId, projectName, version },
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
