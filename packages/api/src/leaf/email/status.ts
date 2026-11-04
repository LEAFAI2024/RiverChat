import express from 'express';
import type { RequestHandler, Router } from 'express';

/** Prevent access/configuration failures from being cached by browsers or intermediaries. */
export const privateEmailStatusNoStore: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
};

export type PrivateEmailStatusDependencies = {
  requireAuth: RequestHandler;
  configured: boolean;
};

/** Exposes only whether the private Email service can be used, never its URL or key. */
export function createPrivateEmailStatusRouter(deps: PrivateEmailStatusDependencies): Router {
  const router = express.Router();
  router.use(privateEmailStatusNoStore);
  router.get('/', deps.requireAuth, (_req, res) => {
    res.status(200).json({ configured: deps.configured });
  });
  return router;
}
