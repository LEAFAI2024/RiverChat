import express from 'express';
import { logger } from '@librechat/data-schemas';
import type { Request, RequestHandler, Router } from 'express';
import type { PrivateEmailActor, PrivateEmailReadResult } from './private';
import type { createPrivateEmailAttachmentService } from './attachment';
import type { PrivateEmailToolInput } from './input';
import {
  privateEmailReadSchema,
  privateEmailSourceAttachmentRequest,
  privateEmailSourceDetailRequest,
} from './input';
import { RoundcubeSourceStaleError } from './readTransport';
import { LeafFeatureError } from '../features/permissions';
import { FoundationError } from '../foundation/types';
import { privateEmailEnvelope } from './output';

type Dependencies = {
  requireAuth: RequestHandler;
  authorizeResponse: (request: Request) => Promise<void>;
  /** Resolve from verified session and server-side selection, never from the request body. */
  resolveContext: (request: Request) => Promise<{ actor: PrivateEmailActor; mailboxId: string }>;
  read: (
    actor: PrivateEmailActor,
    mailboxId: string,
    input: PrivateEmailToolInput,
  ) => Promise<PrivateEmailReadResult<unknown>>;
  requireCsrf?: RequestHandler;
  issueSourceReference?: ReturnType<typeof createPrivateEmailAttachmentService>['issue'];
  readSourceDetail?: ReturnType<typeof createPrivateEmailAttachmentService>['detail'];
  readSourceAttachment?: ReturnType<typeof createPrivateEmailAttachmentService>['downloadAttachment'];
  maxBodyBytes: number;
  maxResponseBytes: number;
};

/** Host must provide authentication, owner/project policy and a provider with bounded upstream reads. */
export function createPrivateEmailReadRouter(deps: Dependencies): Router {
  if (
    !Number.isSafeInteger(deps.maxBodyBytes) ||
    deps.maxBodyBytes <= 0 ||
    !Number.isSafeInteger(deps.maxResponseBytes) ||
    deps.maxResponseBytes <= 0
  ) {
    throw new Error('EMAIL_CONFIGURATION_INVALID');
  }
  const router = express.Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.post(
    '/read',
    deps.requireAuth,
    express.json({ limit: deps.maxBodyBytes }),
    async (req, res) => {
      if (Buffer.byteLength(JSON.stringify(req.body) ?? '', 'utf8') > deps.maxBodyBytes) {
        res.status(413).json({ code: 'EMAIL_REQUEST_TOO_LARGE' });
        return;
      }
      const input = privateEmailReadSchema.safeParse(req.body);
      if (!input.success) {
        res.status(400).json({ code: 'EMAIL_REQUEST_INVALID' });
        return;
      }
      try {
        const { actor, mailboxId } = await deps.resolveContext(req);
        if (actor.surface !== 'human') {
          res.status(403).json({ code: 'EMAIL_ACCESS_DENIED' });
          return;
        }
        const result = await deps.read(actor, mailboxId, input.data);
        if (!result.ok) {
          res.status(403).json({ code: result.error.code });
          return;
        }
        const payload = privateEmailEnvelope(actor, mailboxId, input.data, result);
        if (!payload) {
          res.status(502).json({ code: 'EMAIL_RESPONSE_INVALID' });
          return;
        }
        if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > deps.maxResponseBytes) {
          res.status(502).json({ code: 'EMAIL_RESPONSE_TOO_LARGE' });
          return;
        }
        await deps.authorizeResponse(req);
        res.status(200).json(payload);
      } catch (error) {
        if (error instanceof FoundationError && error.code === 'SESSION_INVALID') {
          res.status(401).json({ code: 'EMAIL_SESSION_REQUIRED' });
          return;
        }
        if (error instanceof LeafFeatureError && error.status === 403) {
          res.status(403).json({ code: 'EMAIL_ACCESS_DENIED' });
          return;
        }
        if (error instanceof Error && error.message === 'EMAIL_MAILBOX_SELECTION_REQUIRED') {
          res.status(400).json({ code: 'EMAIL_MAILBOX_SELECTION_REQUIRED' });
          return;
        }
        if (error instanceof RoundcubeSourceStaleError) {
          res.status(409).json({ code: 'EMAIL_SOURCE_STALE' });
          return;
        }
        res.status(503).json({ code: 'EMAIL_READ_FAILED' });
      }
    },
  );
  const { issueSourceReference, readSourceDetail, readSourceAttachment, requireCsrf } = deps;
  const sourceRoutes = [
    ...(issueSourceReference
      ? [{ path: '/source-references', run: issueSourceReference, detail: false }]
      : []),
    ...(readSourceDetail ? [{ path: '/source-detail', run: readSourceDetail, detail: true }] : []),
  ];
  if (requireCsrf)
    for (const route of sourceRoutes) {
      router.post(
        route.path,
        deps.requireAuth,
        requireCsrf,
        express.json({ limit: deps.maxBodyBytes }),
        async (req, res) => {
          const stage = route.detail ? 'source_detail' : 'source_reference';
          try {
            const parsed = route.detail
              ? privateEmailSourceDetailRequest.safeParse(req.body)
              : null;
            if (parsed && !parsed.success) {
              res.status(400).json({ code: 'EMAIL_SOURCE_INVALID' });
              return;
            }
            const { actor, mailboxId } = await deps.resolveContext(req);
            const result = await route.run(
              actor,
              mailboxId,
              parsed?.success ? parsed.data.handle : req.body,
            );
            if (result.ok) {
              const payload =
                'data' in result
                  ? { data: result.data, source: result.source }
                  : {
                      handle: result.handle,
                      sourceId: result.sourceId,
                      sourceRevision: result.sourceRevision,
                    };
              if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > deps.maxResponseBytes) {
                res.status(502).json({ code: 'EMAIL_RESPONSE_TOO_LARGE' });
                return;
              }
              await deps.authorizeResponse(req);
              res.status(200).json(payload);
              return;
            }
            const statuses = {
              EMAIL_SOURCE_INVALID: 400,
              EMAIL_SOURCE_DENIED: 403,
              EMAIL_SOURCE_STALE: 409,
              EMAIL_SOURCE_UNAVAILABLE: 503,
            };
            logger.warn('[PrivateEmailShare] source request rejected', {
              stage,
              code: result.code,
              reason: 'source_verification_rejected',
            });
            res.status(statuses[result.code]).json({ code: result.code });
          } catch (error) {
            if (error instanceof FoundationError && error.code === 'SESSION_INVALID') {
              logger.warn('[PrivateEmailShare] source request rejected', {
                stage,
                code: 'EMAIL_SESSION_REQUIRED',
                reason: 'session_invalid',
              });
              res.status(401).json({ code: 'EMAIL_SESSION_REQUIRED' });
              return;
            }
            if (error instanceof LeafFeatureError && error.status === 403) {
              logger.warn('[PrivateEmailShare] source request rejected', {
                stage,
                code: 'EMAIL_ACCESS_DENIED',
                reason: 'feature_authorization_denied',
              });
              res.status(403).json({ code: 'EMAIL_ACCESS_DENIED' });
              return;
            }
            if (error instanceof Error && error.message === 'EMAIL_MAILBOX_SELECTION_REQUIRED') {
              logger.warn('[PrivateEmailShare] source request rejected', {
                stage,
                code: 'EMAIL_MAILBOX_SELECTION_REQUIRED',
                reason: 'mailbox_selection_required',
              });
              res.status(400).json({ code: 'EMAIL_MAILBOX_SELECTION_REQUIRED' });
              return;
            }
            logger.warn('[PrivateEmailShare] source request failed', {
              stage,
              code: 'EMAIL_SOURCE_UNAVAILABLE',
              reason: 'context_or_service_exception',
            });
            res.status(503).json({ code: 'EMAIL_SOURCE_UNAVAILABLE' });
          }
        },
      );
    }
  if (readSourceAttachment && requireCsrf) {
    router.post(
      '/source-attachments',
      deps.requireAuth,
      requireCsrf,
      express.json({ limit: deps.maxBodyBytes }),
      async (req, res) => {
        const input = privateEmailSourceAttachmentRequest.safeParse(req.body);
        if (!input.success) {
          res.status(400).json({ code: 'EMAIL_SOURCE_INVALID' });
          return;
        }
        try {
          const { actor, mailboxId } = await deps.resolveContext(req);
          const result = await readSourceAttachment(actor, mailboxId, input.data.handle, input.data.partId);
          if (result.ok) {
            const payload = { data: result.data };
            if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > deps.maxResponseBytes) {
              res.status(502).json({ code: 'EMAIL_RESPONSE_TOO_LARGE' });
              return;
            }
            await deps.authorizeResponse(req);
            res.status(200).json(payload);
            return;
          }
          const statuses = {
            EMAIL_SOURCE_INVALID: 400,
            EMAIL_SOURCE_DENIED: 403,
            EMAIL_SOURCE_STALE: 409,
            EMAIL_SOURCE_UNAVAILABLE: 503,
          };
          res.status(statuses[result.code]).json({ code: result.code });
        } catch (error) {
          if (error instanceof FoundationError && error.code === 'SESSION_INVALID') {
            res.status(401).json({ code: 'EMAIL_SESSION_REQUIRED' });
            return;
          }
          if (error instanceof LeafFeatureError && error.status === 403) {
            res.status(403).json({ code: 'EMAIL_ACCESS_DENIED' });
            return;
          }
          if (error instanceof Error && error.message === 'EMAIL_MAILBOX_SELECTION_REQUIRED') {
            res.status(400).json({ code: 'EMAIL_MAILBOX_SELECTION_REQUIRED' });
            return;
          }
          res.status(503).json({ code: 'EMAIL_SOURCE_UNAVAILABLE' });
        }
      },
    );
  }
  router.use(
    (error: unknown, _req: Request, res: express.Response, _next: express.NextFunction) => {
      const type = error && typeof error === 'object' && 'type' in error ? error.type : undefined;
      if (type === 'entity.too.large') {
        res.status(413).json({ code: 'EMAIL_REQUEST_TOO_LARGE' });
        return;
      }
      if (type === 'entity.parse.failed') {
        res.status(400).json({ code: 'EMAIL_REQUEST_INVALID' });
        return;
      }
      res.status(500).json({ code: 'EMAIL_READ_FAILED' });
    },
  );
  return router;
}
