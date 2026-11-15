import { z } from 'zod';
import express from 'express';
import type { Request, RequestHandler, Router } from 'express';
import type { PrivateEmailActor } from './private';
import { LeafFeatureError } from '../features/permissions';
import { FoundationError } from '../foundation/types';

type Owner = { tenantId: string; userId: string };
type Mode = 'risk_policy' | 'manual_review';

/** The host must bind these operations to its owner-scoped mailbox repository. */
export function createPrivateEmailReviewModeRouter(deps: {
  requireAuth: RequestHandler;
  requireCsrf: RequestHandler;
  authorize: (request: Request) => Promise<void>;
  resolveActor: (request: Request) => Promise<PrivateEmailActor>;
  read: (owner: Owner, mailboxId: string) => Promise<Mode | null>;
  write: (owner: Owner, mailboxId: string, mode: Mode) => Promise<boolean>;
}): Router {
  const router = express.Router();
  const input = z.strictObject({ mode: z.enum(['risk_policy', 'manual_review']) });
  const handle =
    (write: boolean): RequestHandler =>
    async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const id = z
        .string()
        .regex(/^[a-f0-9]{24}$/)
        .safeParse(req.params.mailboxId);
      const body = write ? input.safeParse(req.body) : null;
      if (!id.success || (write && !body?.success)) {
        res.status(400).json({ code: 'EMAIL_REQUEST_INVALID' });
        return;
      }
      try {
        await deps.authorize(req);
        const actor = await deps.resolveActor(req);
        if (actor.surface !== 'human') {
          res.status(403).json({ code: 'EMAIL_ACCESS_DENIED' });
          return;
        }
        const owner = { tenantId: actor.tenantId, userId: actor.userId };
        if (write && body?.success && !(await deps.write(owner, id.data, body.data.mode))) {
          res.status(404).json({ code: 'EMAIL_MAILBOX_UNAVAILABLE' });
          return;
        }
        const mode = await deps.read(owner, id.data);
        if (mode === null) {
          res.status(404).json({ code: 'EMAIL_MAILBOX_UNAVAILABLE' });
          return;
        }
        if (write && body?.success && mode !== body.data.mode) {
          res.status(409).json({ code: 'EMAIL_REVIEW_MODE_CHANGED' });
          return;
        }
        res.json({ mode });
      } catch (error) {
        if (error instanceof FoundationError && error.code === 'SESSION_INVALID') {
          res.status(401).json({ code: 'EMAIL_SESSION_REQUIRED' });
          return;
        }
        if (error instanceof LeafFeatureError && error.status === 403) {
          res.status(403).json({ code: 'EMAIL_ACCESS_DENIED' });
          return;
        }
        res.status(503).json({ code: 'EMAIL_REVIEW_MODE_UNAVAILABLE' });
      }
    };
  router.get('/:mailboxId/review-mode', deps.requireAuth, handle(false));
  router.patch(
    '/:mailboxId/review-mode',
    deps.requireAuth,
    deps.requireCsrf,
    express.json({ limit: '1kb' }),
    handle(true),
  );
  return router;
}
