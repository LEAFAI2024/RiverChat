import { Router } from 'express';
import type { Request, RequestHandler } from 'express';
import type { AuthContext } from '../foundation/types';
import type { CommunityInput } from '../work/community-tools';
import { FoundationError } from '../foundation/types';
import { lookupCommunityResidents } from './residents';

function statusFor(code: string): number {
  if (code === 'SESSION_INVALID') return 401;
  if (['GROUP_NOT_AUTHORIZED', 'ACCESS_DENIED', 'PERMISSION_DENIED'].includes(code)) return 403;
  if (['CONTACTS_UNIT_INVALID', 'CONTACTS_GROUP_INVALID'].includes(code)) return 400;
  if (code === 'CONTACTS_HOUSE_NOT_FOUND') return 404;
  if (code === 'CONTACTS_HOUSE_NOT_UNIQUE') return 409;
  return 503;
}

export function createResidentLookupRouter(options: {
  requireAuth: RequestHandler;
  context: (req: Request) => Promise<AuthContext>;
  authorize: (owner: AuthContext, groupId: string) => Promise<void>;
  createReader: () => (name: string, input: CommunityInput) => Promise<unknown>;
  reportFailure: (code: string) => void;
}): Router {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.use(options.requireAuth);
  router.get('/groups/:groupId', async (req, res) => {
    try {
      if (Object.keys(req.query).length !== 1 || typeof req.query.unitId !== 'string')
        throw new FoundationError('CONTACTS_UNIT_INVALID');
      const groupId = req.params.groupId;
      if (!/^[1-9]\d*$/.test(groupId) || !Number.isSafeInteger(Number(groupId)))
        throw new FoundationError('CONTACTS_GROUP_INVALID');
      const owner = await options.context(req);
      await options.authorize(owner, groupId);
      const data = await lookupCommunityResidents(
        options.createReader(),
        groupId,
        req.query.unitId,
      );
      const current = await options.context(req);
      if (
        current.tenantId !== owner.tenantId ||
        current.riverUserId !== owner.riverUserId ||
        current.leafUserId !== owner.leafUserId ||
        current.sessionId !== owner.sessionId
      )
        throw new FoundationError('SESSION_INVALID');
      await options.authorize(current, groupId);
      if (req.aborted || res.destroyed) throw new FoundationError('SESSION_INVALID');
      res.json(data);
    } catch (error) {
      const code = error instanceof FoundationError ? error.code : 'CONTACTS_DIRECTORY_FAILED';
      options.reportFailure(code);
      if (!res.destroyed && !res.headersSent)
        res
          .status(statusFor(code))
          .json({ success: false, error_code: code, write_allowed: false });
    }
  });
  return router;
}
