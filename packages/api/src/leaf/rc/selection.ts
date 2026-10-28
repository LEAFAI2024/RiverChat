import { Router } from 'express';
import type { Request, RequestHandler } from 'express';
import type { AuthContext } from '../foundation/types';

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
  getById(tenantId: string, id: string): Promise<Assignment | null>;
  canAccessProject(actor: AuthContext, projectId: string): Promise<boolean>;
}

const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value;
const sameActor = (a: AuthContext, b: AuthContext): boolean =>
  a.tenantId === b.tenantId &&
  a.riverUserId === b.riverUserId &&
  a.leafUserId === b.leafUserId &&
  a.sessionId === b.sessionId;
const sameAssignment = (a: Assignment, b: Assignment): boolean =>
  a.id === b.id &&
  a.tenantId === b.tenantId &&
  a.projectId === b.projectId &&
  a.holderId === b.holderId &&
  a.version === b.version;

/** Returns a point-in-time request context, not a persistent selection or resource authorization. */
export function createRcSelectionRouter(deps: Dependencies): Router {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.get('/accounts/:id/context', deps.requireAuth, async (req, res) => {
    const id = req.params.id;
    const rawVersion = req.query.version;
    if (!validId(id) || typeof rawVersion !== 'string' || !/^(0|[1-9]\d*)$/.test(rawVersion)) {
      return void res.status(400).json({ ok: false, error: 'INVALID_SELECTION' });
    }
    const version = Number(rawVersion);
    if (!Number.isSafeInteger(version)) {
      return void res.status(400).json({ ok: false, error: 'INVALID_SELECTION' });
    }
    try {
      const actor = Object.freeze({ ...(await deps.context(req)) });
      if (![actor.tenantId, actor.riverUserId, actor.leafUserId, actor.sessionId].every(validId)) {
        return void res.status(401).json({ ok: false, error: 'UNAUTHENTICATED' });
      }
      const found = await deps.getById(actor.tenantId, id);
      const record = found && Object.freeze({ ...found });
      if (
        !record ||
        record.tenantId !== actor.tenantId ||
        record.id !== id ||
        record.holderId !== actor.riverUserId
      ) {
        return void res.status(403).json({ ok: false, error: 'FORBIDDEN' });
      }
      if (
        !validId(record.projectId) ||
        !Number.isSafeInteger(record.version) ||
        record.version < 0
      ) {
        throw new Error('INVALID_ASSIGNMENT');
      }
      if (record.version !== version) {
        return void res.status(409).json({ ok: false, error: 'RC_ASSIGNMENT_CHANGED' });
      }
      if (!(await deps.canAccessProject(actor, record.projectId))) {
        return void res.status(403).json({ ok: false, error: 'FORBIDDEN' });
      }
      const [currentFound, latestFound] = await Promise.all([
        deps.context(req),
        deps.getById(actor.tenantId, id),
      ]);
      const current = Object.freeze({ ...currentFound });
      const latest = latestFound && Object.freeze({ ...latestFound });
      if (!sameActor(actor, current)) {
        return void res.status(401).json({ ok: false, error: 'UNAUTHENTICATED' });
      }
      if (!latest || !sameAssignment(record, latest)) {
        return void res.status(409).json({ ok: false, error: 'RC_ASSIGNMENT_CHANGED' });
      }
      if (!(await deps.canAccessProject(current, latest.projectId))) {
        return void res.status(403).json({ ok: false, error: 'FORBIDDEN' });
      }
      return void res.json({
        ok: true,
        value: { id, projectId: latest.projectId, version: latest.version },
      });
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'SESSION_INVALID'
      ) {
        return void res.status(401).json({ ok: false, error: 'UNAUTHENTICATED' });
      }
      return void res.status(503).json({ ok: false, error: 'RC_ACCESS_UNAVAILABLE' });
    }
  });
  return router;
}
