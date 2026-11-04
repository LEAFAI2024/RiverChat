import express from 'express';
import type { Request, RequestHandler, Router } from 'express';
import type { PrivateEmailActor } from './private';
import { FoundationError } from '../foundation/types';

type Dependencies = {
  requireAuth: RequestHandler;
  requireCsrf: RequestHandler;
  /** Must use the verified server-side session, never an identity from the request body. */
  resolveActor: (request: Request) => Promise<PrivateEmailActor>;
  connect: (actor: PrivateEmailActor, input: unknown) => Promise<{ id: string }>;
  maxBodyBytes: number;
};

/** Host supplies CSRF protection, trusted session context, and a credential-verifying connector. */
export function createPrivateEmailConnectRouter(deps: Dependencies): Router {
  if (!Number.isSafeInteger(deps.maxBodyBytes) || deps.maxBodyBytes <= 0) {
    throw new Error('EMAIL_CONNECT_CONFIGURATION_INVALID');
  }
  const router = express.Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.post(
    '/',
    deps.requireAuth,
    deps.requireCsrf,
    express.json({ limit: deps.maxBodyBytes }),
    async (req, res) => {
      if (Buffer.byteLength(JSON.stringify(req.body) ?? '', 'utf8') > deps.maxBodyBytes) {
        res.status(413).json({ code: 'EMAIL_CONNECT_REQUEST_TOO_LARGE' });
        return;
      }
      try {
        const actor = await deps.resolveActor(req);
        const mailbox = await deps.connect(actor, req.body);
        res.status(201).json({ id: mailbox.id });
      } catch (error) {
        if (error instanceof FoundationError && error.code === 'SESSION_INVALID') {
          res.status(401).json({ code: 'EMAIL_SESSION_REQUIRED' });
          return;
        }
        const code = error instanceof Error ? error.message : '';
        const storeCode =
          typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
        if (storeCode === 'PRIVATE_MAILBOX_ADDRESS_CONFLICT') {
          res.status(409).json({ code: 'EMAIL_ADDRESS_UNAVAILABLE' });
          return;
        }
        if (code === 'EMAIL_CONNECT_REQUEST_INVALID') {
          res.status(400).json({ code });
          return;
        }
        if (code === 'EMAIL_ACCESS_DENIED') {
          res.status(403).json({ code });
          return;
        }
        if (code === 'EMAIL_CONNECT_VERIFICATION_FAILED') {
          res.status(422).json({ code });
          return;
        }
        if (code === 'EMAIL_LOGIN_USERNAME_INVALID') {
          res.status(400).json({ code });
          return;
        }
        if (code === 'EMAIL_IDENTITY_MISMATCH') {
          res.status(422).json({ code: 'EMAIL_CONNECT_IDENTITY_MISMATCH' });
          return;
        }
        res.status(503).json({ code: 'EMAIL_CONNECT_FAILED' });
      }
    },
  );
  router.use(
    (error: unknown, _req: Request, res: express.Response, _next: express.NextFunction) => {
      const type = error && typeof error === 'object' && 'type' in error ? error.type : undefined;
      if (type === 'entity.too.large') {
        res.status(413).json({ code: 'EMAIL_CONNECT_REQUEST_TOO_LARGE' });
        return;
      }
      if (type === 'entity.parse.failed') {
        res.status(400).json({ code: 'EMAIL_CONNECT_REQUEST_INVALID' });
        return;
      }
      res.status(500).json({ code: 'EMAIL_CONNECT_FAILED' });
    },
  );
  return router;
}
