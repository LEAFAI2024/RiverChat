import { Router } from 'express';
import { z } from 'zod';
import type { Request } from 'express';
import type { LeafLoginBridge } from './bridge';
import { FoundationError } from '../foundation/types';

interface LoginAdminContext {
  tenantId: string;
  actorUserId: string;
}

interface LoginAdminOptions {
  bridge: LeafLoginBridge;
  tenantId: string;
  ready: () => Promise<void>;
  resolveTrustedContext: (request: Request) => Promise<LoginAdminContext | null>;
  authorize: (
    request: Request,
    context: LoginAdminContext,
    permission: 'read' | 'manage',
  ) => Promise<boolean>;
}

const policy = z.object({ maxDevices: z.number().int().min(1).max(20) }).strict();
const owner = z.object({ riverUserId: z.string().trim().min(1).max(256) }).strict();

export function createLeafLoginAdminRouter(options?: LoginAdminOptions): Router {
  const router = Router();
  router.use(['/leaf-login-policy', '/leaf-login-sessions'], async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (!options) throw new FoundationError('LOGIN_ADMIN_UNAVAILABLE');
      await options.ready();
      const context = await options.resolveTrustedContext(req);
      if (!context || context.tenantId !== options.tenantId || !context.actorUserId) {
        res.status(401).json({ error_code: 'LOGIN_ADMIN_UNAUTHENTICATED' });
        return;
      }
      if (!(await options.authorize(req, context, req.method === 'GET' ? 'read' : 'manage'))) {
        res.status(403).json({ error_code: 'LOGIN_ADMIN_FORBIDDEN' });
        return;
      }
      res.locals.leafLoginAdminContext = context;
      next();
    } catch {
      res.status(503).json({ error_code: 'LOGIN_ADMIN_UNAVAILABLE' });
    }
  });
  router.get('/leaf-login-policy', async (_req, res, next) => {
    try {
      res.json(await options!.bridge.getLoginPolicy());
    } catch (error) {
      next(error);
    }
  });
  router.put('/leaf-login-policy', async (req, res, next) => {
    try {
      const input = policy.safeParse(req.body);
      if (!input.success) throw new FoundationError('INVALID_DEVICE_LIMIT');
      const context = res.locals.leafLoginAdminContext as LoginAdminContext;
      res.json(await options!.bridge.setLoginPolicy(input.data.maxDevices, context.actorUserId));
    } catch (error) {
      next(error);
    }
  });
  router.get('/leaf-login-sessions', async (req, res, next) => {
    try {
      const input = owner.safeParse(req.query);
      if (!input.success) throw new FoundationError('INVALID_SESSION_OWNER');
      res.json({ sessions: await options!.bridge.listLoginSessions(input.data.riverUserId) });
    } catch (error) {
      next(error);
    }
  });
  router.delete('/leaf-login-sessions/:sessionHash', async (req, res, next) => {
    try {
      const input = owner.safeParse(req.body);
      if (!input.success || typeof req.params.sessionHash !== 'string')
        throw new FoundationError('INVALID_SESSION_OWNER');
      const context = res.locals.leafLoginAdminContext as LoginAdminContext;
      await options!.bridge.revokeLoginSession(
        input.data.riverUserId,
        req.params.sessionHash,
        context.actorUserId,
      );
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  });
  router.use(
    (
      error: unknown,
      _req: Request,
      res: import('express').Response,
      _next: import('express').NextFunction,
    ) => {
      const code = error instanceof FoundationError ? error.code : 'LOGIN_ADMIN_FAILED';
      let status = 503;
      if (code.startsWith('INVALID_')) status = 400;
      if (code === 'SESSION_INVALID') status = 404;
      res.status(status).json({ success: false, error_code: code, write_allowed: false });
    },
  );
  return router;
}
