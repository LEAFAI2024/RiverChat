import express from 'express';
import type { RequestHandler, Router } from 'express';

export type PrivateEmailStatusDependencies = {
  requireAuth: RequestHandler;
  configured: boolean;
};

/** Exposes only whether the private Email service can be used, never its URL or key. */
export function createPrivateEmailStatusRouter(deps: PrivateEmailStatusDependencies): Router {
  const router = express.Router();
  router.get('/', deps.requireAuth, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ configured: deps.configured });
  });
  return router;
}
