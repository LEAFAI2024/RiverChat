import { Router } from 'express';
import type { Request } from 'express';

interface WorkAccount {
  id: string;
  tenantId: string;
  projectId: string;
  holderId: string | null;
  version: number;
}

interface Context {
  tenantId: string;
  actorUserId: string;
}

interface Dependencies {
  resolveTrustedContext(request: Request): Promise<Context | null>;
  authorizeRead(request: Request, context: Context): Promise<boolean>;
  listForManagement(tenantId: string): Promise<
    Array<
      WorkAccount & {
        holderName: string | null;
        projectName: string | null;
      }
    >
  >;
}

const validId = (value: string): boolean =>
  typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value;
const validName = (value: string): boolean => typeof value === 'string' && value.length <= 2000;

/** Read-only metadata endpoint. Identity and permission come from the server session. */
export function createRcAdminReadRouter(deps: Dependencies): Router {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.get('/', async (req, res) => {
    try {
      const context = await deps.resolveTrustedContext(req);
      if (!context) return void res.status(401).json({ ok: false, error: 'UNAUTHENTICATED' });
      if (!validId(context.tenantId) || !validId(context.actorUserId)) {
        return void res.status(503).json({ ok: false, error: 'RC_CONTEXT_UNAVAILABLE' });
      }
      if (!(await deps.authorizeRead(req, context))) {
        return void res.status(403).json({ ok: false, error: 'FORBIDDEN' });
      }
      const rows = await deps.listForManagement(context.tenantId);
      if (
        rows.some(
          (row) =>
            !validId(row.id) ||
            row.tenantId !== context.tenantId ||
            !validId(row.projectId) ||
            (row.holderId !== null && !validId(row.holderId)) ||
            (row.holderName !== null && !validName(row.holderName)) ||
            (row.projectName !== null && !validName(row.projectName)) ||
            (row.holderId === null && row.holderName !== null) ||
            !Number.isSafeInteger(row.version) ||
            row.version < 0,
        )
      )
        throw new Error('INVALID_RC_STORE_RESULT');
      return void res.json({
        ok: true,
        tenantId: context.tenantId,
        value: rows.map((row) => ({
          id: row.id,
          tenantId: row.tenantId,
          projectId: row.projectId,
          projectName: row.projectName,
          holderId: row.holderId,
          holderName: row.holderName,
          version: row.version,
        })),
      });
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === '42P01') {
        return void res.status(503).json({ ok: false, error: 'RC_STORAGE_UNAVAILABLE' });
      }
      return void res.status(500).json({ ok: false, error: 'RC_READ_FAILED' });
    }
  });
  return router;
}
