import { z } from 'zod';
import { Router } from 'express';
import type { ActionLogPage } from 'librechat-data-provider';
import type { Request, RequestHandler } from 'express';

export interface ActionLogReaderScope {
  tenantId: string;
  userId: string;
  authorizedProjectIds: string[];
}
export interface ActionLogHttpOptions {
  requireAuth: RequestHandler;
  context: (request: Request) => Promise<ActionLogReaderScope>;
  read: (scope: ActionLogReaderScope & { cursor?: string }) => Promise<ActionLogPage>;
}

/** Owner and currently authorized Project scope are supplied by the verified LEAF session. */
export function createActionLogRouter(options: ActionLogHttpOptions): Router {
  const router = Router();
  router.use(options.requireAuth);
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.get('/', async (req, res) => {
    const query = z
      .object({ cursor: z.string().min(1).optional() })
      .strict()
      .safeParse(req.query);
    if (!query.success) {
      res.status(400).json({ error_code: 'ACTION_LOG_QUERY_INVALID' });
      return;
    }
    try {
      const scope = await options.context(req);
      res.json(await options.read({ ...scope, ...query.data }));
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : undefined;
      if (code === 'SESSION_INVALID' || code === 'LEAF_AUTH_REQUIRED') {
        res.status(401).json({ error_code: 'SESSION_INVALID' });
        return;
      }
      if (code === 'LEAF_FEATURE_DENIED' || code === 'ACTION_LOG_FORBIDDEN') {
        res.status(403).json({ error_code: 'ACTION_LOG_FORBIDDEN' });
        return;
      }
      if (code === 'ACTION_LOG_CURSOR_INVALID') {
        res.status(400).json({ error_code: 'ACTION_LOG_CURSOR_INVALID' });
        return;
      }
      res.status(503).json({ error_code: 'ACTION_LOG_READ_FAILED' });
    }
  });
  return router;
}
