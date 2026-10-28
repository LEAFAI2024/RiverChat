import { Router } from 'express';
import type { RequestHandler } from 'express';
import type { ActiveRcDependencies } from './active';
import { createActiveRcVerifier } from './active';

interface Dependencies extends ActiveRcDependencies {
  requireAuth: RequestHandler;
}

/** Returns a point-in-time context, not a persistent selection or resource authorization. */
export function createRcSelectionRouter(deps: Dependencies): Router {
  const router = Router();
  const verify = createActiveRcVerifier(deps);
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.get('/accounts/:id/context', deps.requireAuth, async (req, res) => {
    try {
      const result = await verify(req, req.params.id, req.query.version);
      if (result.ok) return void res.json(result);
      let status = 403;
      if (result.error === 'INVALID_SELECTION') status = 400;
      else if (result.error === 'UNAUTHENTICATED') status = 401;
      else if (result.error === 'RC_ASSIGNMENT_CHANGED') status = 409;
      return void res.status(status).json(result);
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'SESSION_INVALID')
        return void res.status(401).json({ ok: false, error: 'UNAUTHENTICATED' });
      return void res.status(503).json({ ok: false, error: 'RC_ACCESS_UNAVAILABLE' });
    }
  });
  return router;
}
