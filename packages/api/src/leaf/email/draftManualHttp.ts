import { z } from 'zod';
import express from 'express';
import { logger } from '@librechat/data-schemas';
import { getSafeErrorMetadata } from '~/utils/errors';
import { privateEmailDraftPreviewSchema } from 'librechat-data-provider';
import type { PrivateEmailDraftPreview, PrivateEmailSentPreview } from 'librechat-data-provider';
import type { Request, RequestHandler, Router } from 'express';
import type { createManualDraftSendService } from './draftManualSend';
import type { ManualDraftScope } from './draftManualSend';
import { LeafFeatureError } from '../features/permissions';
import { FoundationError } from '../foundation/types';

/** The caller authenticates the human request; the service binds review and dispatch to that scope. */
export function createManualDraftRouter(deps: {
  requireAuth: RequestHandler;
  requireCsrf: RequestHandler;
  resolveScope: (req: Request) => Promise<ManualDraftScope>;
  service: ReturnType<typeof createManualDraftSendService>;
  listReceipts?: (
    scope: ManualDraftScope,
    draft: PrivateEmailDraftPreview,
  ) => Promise<PrivateEmailSentPreview[]>;
}): Router {
  const router = express.Router();
  const safeError = (error: unknown) => {
    if (error instanceof FoundationError && error.code === 'SESSION_INVALID') return 401;
    if (error instanceof LeafFeatureError && error.status === 403) return 403;
    return 503;
  };
  if (deps.listReceipts) {
    const listReceipts = deps.listReceipts;
    router.post(
      '/receipts',
      deps.requireAuth,
      deps.requireCsrf,
      express.json({ limit: '4kb' }),
      async (req, res) => {
        res.set('Cache-Control', 'no-store');
        const parsed = privateEmailDraftPreviewSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ code: 'EMAIL_REQUEST_INVALID' });
          return;
        }
        try {
          const sent = await listReceipts(await deps.resolveScope(req), parsed.data);
          res.json({ sent });
        } catch (error) {
          const known =
            error instanceof Error &&
            [
              'EMAIL_DRAFT_DENIED',
              'EMAIL_RECEIPTS_UNAVAILABLE',
              'EMAIL_RECEIPT_SCOPE_INVALID',
            ].includes(error.message)
              ? error.message
              : 'UNEXPECTED';
          logger.warn('Private email receipt lookup failed', {
            reason: known,
            ...getSafeErrorMetadata(error),
          });
          res.status(safeError(error)).json({ code: 'EMAIL_RECEIPTS_UNAVAILABLE' });
        }
      },
    );
  }
  router.post(
    '/review',
    deps.requireAuth,
    deps.requireCsrf,
    express.json({ limit: 128 * 1024 }),
    async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const parsed = z
        .strictObject({
          draft: privateEmailDraftPreviewSchema,
          revision: z.string().regex(/^[a-f0-9]{64}$/),
          edit: z.strictObject({
            to: z.array(z.string()).max(20),
            cc: z.array(z.string()).max(20),
            subject: z.string().max(998),
            text: z.string().max(64 * 1024),
          }),
        })
        .safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: 'EMAIL_REQUEST_INVALID' });
        return;
      }
      try {
        const result = await deps.service.review(
          await deps.resolveScope(req),
          parsed.data.draft,
          parsed.data.revision,
          parsed.data.edit,
          req,
        );
        if (!result.ok) {
          let status = 422;
          if (result.code === 'EMAIL_DRAFT_STALE') status = 409;
          else if (result.code === 'EMAIL_DRAFT_DENIED') status = 403;
          res.status(status).json({ code: result.code });
          return;
        }
        res.json({
          ticket: result.ticket,
          ...(result.assessment.report?.score !== undefined && {
            score: result.assessment.report.score,
          }),
        });
      } catch (error) {
        res.status(safeError(error)).json({ code: 'EMAIL_DRAFT_REVIEW_UNAVAILABLE' });
      }
    },
  );
  router.post(
    '/send',
    deps.requireAuth,
    deps.requireCsrf,
    express.json({ limit: 1024 * 1024 }),
    async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const parsed = z
        .strictObject({
          ticket: z
            .string()
            .min(1)
            .max(512 * 1024),
        })
        .safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: 'EMAIL_REQUEST_INVALID' });
        return;
      }
      try {
        const result = await deps.service.send(await deps.resolveScope(req), parsed.data.ticket);
        if (!result.ok) {
          let status = 409;
          if (result.code === 'EMAIL_DRAFT_DENIED') status = 403;
          else if (result.code === 'EMAIL_DRAFT_INVALID') status = 422;
          res.status(status).json({ code: result.code });
          return;
        }
        res.json({ status: 'accepted', ...(result.sent && { sent: result.sent }) });
      } catch (error) {
        res.status(safeError(error)).json({ code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' });
      }
    },
  );
  return router;
}
