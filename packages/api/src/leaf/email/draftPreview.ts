import { z } from 'zod';
import express from 'express';
import { privateEmailDraftPreviewSchema } from 'librechat-data-provider';
import type { PrivateEmailDraftPreviewContent } from 'librechat-data-provider';
import type { Request, RequestHandler, Router } from 'express';
import type { createPrivateEmailDraftSource } from './draftSource';
import type { PrivateEmailActor } from './private';
import { LeafFeatureError } from '../features/permissions';
import { FoundationError } from '../foundation/types';
import { parsePrivateDraftMime } from './draftParse';
import { editPrivateDraftMime } from './draftEdit';

export function createPrivateEmailDraftPreviewRouter(deps: {
  requireAuth: RequestHandler;
  requireCsrf: RequestHandler;
  resolveActor: (req: Request) => Promise<PrivateEmailActor>;
  authorize: (req: Request) => Promise<void>;
  source: ReturnType<typeof createPrivateEmailDraftSource>;
}): Router {
  const router = express.Router();
  router.post(
    '/',
    deps.requireAuth,
    deps.requireCsrf,
    express.json({ limit: 8192 }),
    async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const parsed = privateEmailDraftPreviewSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: 'EMAIL_REQUEST_INVALID' });
        return;
      }
      const { projectId, conversationId, ...identity } = parsed.data;
      try {
        const actor = await deps.resolveActor(req);
        await deps.authorize(req);
        const result = await deps.source.read(
          { ...actor, surface: 'ai', projectId, conversationId },
          identity,
        );
        if (!result.ok) {
          res.status(result.code === 'EMAIL_DRAFT_STALE' ? 409 : 403).json({ code: result.code });
          return;
        }
        const draft = parsePrivateDraftMime(result.mime);
        if (!draft) {
          res.status(422).json({ code: 'EMAIL_DRAFT_PREVIEW_UNAVAILABLE' });
          return;
        }
        await deps.authorize(req);
        const preview: PrivateEmailDraftPreviewContent = {
          subject: draft.subject,
          to: draft.to.join(', '),
          cc: draft.cc.join(', '),
          text: draft.text,
          revision: result.revision,
          attachments: draft.attachments.map(({ filename, contentType, content }) => ({
            filename,
            contentType,
            size: content.length,
          })),
        };
        res.json(preview);
      } catch (error) {
        const code = error instanceof Error ? error.message : '';
        let status = 503;
        if (error instanceof FoundationError && error.code === 'SESSION_INVALID') status = 401;
        else if (error instanceof LeafFeatureError && error.status === 403) status = 403;
        else if (code === 'EMAIL_DRAFT_CONFLICT') status = 409;
        res.status(status).json({ code: 'EMAIL_DRAFT_PREVIEW_UNAVAILABLE' });
      }
    },
  );
  router.post(
    '/review',
    deps.requireAuth,
    deps.requireCsrf,
    express.json({ limit: 128 * 1024 }),
    async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const input = z
        .strictObject({
          draft: privateEmailDraftPreviewSchema,
          revision: z.string().regex(/^[a-f0-9]{64}$/),
          edit: z.unknown(),
        })
        .safeParse(req.body);
      if (!input.success) {
        res.status(400).json({ code: 'EMAIL_REQUEST_INVALID' });
        return;
      }
      const { projectId, conversationId, ...identity } = input.data.draft;
      try {
        const actor = await deps.resolveActor(req);
        await deps.authorize(req);
        const snapshot = await deps.source.revalidate(
          { ...actor, surface: 'ai', projectId, conversationId },
          identity,
          input.data.revision,
        );
        if (!snapshot.ok) {
          res
            .status(snapshot.code === 'EMAIL_DRAFT_STALE' ? 409 : 403)
            .json({ code: snapshot.code });
          return;
        }
        const edited = editPrivateDraftMime(snapshot.mime, input.data.revision, input.data.edit);
        if (!edited.ok) {
          res.status(edited.code === 'EMAIL_DRAFT_STALE' ? 409 : 422).json({ code: edited.code });
          return;
        }
        await deps.authorize(req);
        res.json({ sourceRevision: snapshot.revision, editedRevision: edited.revision });
      } catch (error) {
        const code = error instanceof Error ? error.message : '';
        let status = 503;
        if (error instanceof FoundationError && error.code === 'SESSION_INVALID') status = 401;
        else if (error instanceof LeafFeatureError && error.status === 403) status = 403;
        else if (code === 'EMAIL_DRAFT_CONFLICT') status = 409;
        res.status(status).json({ code: 'EMAIL_DRAFT_REVIEW_UNAVAILABLE' });
      }
    },
  );
  return router;
}
