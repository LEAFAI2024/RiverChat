import express from 'express';
import type { PrivateMailboxIdentity } from '@librechat/data-schemas';
import type { RequestHandler, Router } from 'express';
import type { PrivateEmailActor } from './private';
import { FoundationError } from '../foundation/types';

type Dependencies = {
  requireAuth: RequestHandler;
  resolveActor: (request: express.Request) => Promise<PrivateEmailActor>;
  listMailboxes: (owner: { tenantId: string; userId: string }) => Promise<PrivateMailboxIdentity[]>;
};

/** Lists the authenticated user's own mailbox summaries without exposing credential material. */
export function createPrivateEmailMailboxesRouter(deps: Dependencies): Router {
  const router = express.Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.get('/', deps.requireAuth, async (req, res) => {
    try {
      const actor = await deps.resolveActor(req);
      if (actor.surface !== 'human') {
        res.status(403).json({ code: 'EMAIL_ACCESS_DENIED' });
        return;
      }
      const mailboxes = await deps.listMailboxes({
        tenantId: actor.tenantId,
        userId: actor.userId,
      });
      if (!Array.isArray(mailboxes) || mailboxes.length > 25) {
        res.status(503).json({ code: 'EMAIL_MAILBOX_LIST_UNAVAILABLE' });
        return;
      }
      const summaries = mailboxes.map((mailbox) => ({
        id: mailbox.id,
        emailAddress: mailbox.emailAddress,
        authMode: mailbox.authMode,
        active: mailbox.active,
        revision: mailbox.revision,
      }));
      if (
        summaries.some(
          (mailbox) =>
            !/^[a-f0-9]{24}$/.test(mailbox.id) ||
            typeof mailbox.emailAddress !== 'string' ||
            mailbox.active !== true ||
            !Number.isSafeInteger(mailbox.revision),
        )
      ) {
        res.status(503).json({ code: 'EMAIL_MAILBOX_LIST_UNAVAILABLE' });
        return;
      }
      res.status(200).json({ mailboxes: summaries });
    } catch (error) {
      if (error instanceof FoundationError && error.code === 'SESSION_INVALID') {
        res.status(401).json({ code: 'EMAIL_SESSION_REQUIRED' });
        return;
      }
      res.status(503).json({ code: 'EMAIL_MAILBOX_LIST_UNAVAILABLE' });
    }
  });
  return router;
}
