import { z } from 'zod';
import { Router } from 'express';
import type { Request, RequestHandler, Response } from 'express';
import type { AuthContext } from '../foundation/types';
import type { WorkHandoffService } from './service';
import { FoundationError } from '../foundation/types';

const revision = z.object({ revision: z.number().int().nonnegative().safe() }).strict();
const pendingInstruction = revision
  .extend({ instruction: z.string().trim().min(1).max(8000) })
  .strict();
const pendingRecipient = revision
  .extend({ recipientUserId: z.string().regex(/^[a-f\d]{24}$/) })
  .strict();
const completion = revision
  .extend({
    claimToken: z.string().uuid(),
    resultRef: z.string().regex(/^draft:[0-9a-f-]{36}$/i),
  })
  .strict();

function transitionResult<T extends { status: 'updated' | 'not_found' | 'conflict' }>(
  result: T,
): Extract<T, { status: 'updated' }> {
  if (result.status === 'not_found') throw new FoundationError('WORK_HANDOFF_NOT_FOUND');
  if (result.status === 'conflict') throw new FoundationError('WORK_HANDOFF_CONFLICT');
  return result as Extract<T, { status: 'updated' }>;
}

export function createWorkHandoffRouter(options: {
  service: WorkHandoffService | (() => Promise<WorkHandoffService>);
  requireAuth: RequestHandler;
  context: (req: Request) => Promise<AuthContext>;
  handle: (run: (req: Request, res: Response) => Promise<void>) => RequestHandler;
  adminControls?: (req: Request) => Parameters<WorkHandoffService['readAdministrative']>[2];
  adminListControls?: (req: Request) => Parameters<WorkHandoffService['listAdministrative']>[2];
}): Router {
  const router = Router();
  const service = (): Promise<WorkHandoffService> =>
    typeof options.service === 'function' ? options.service() : Promise.resolve(options.service);
  router.use(options.requireAuth);
  const getAdminListControls = options.adminListControls;
  if (getAdminListControls) {
    router.get(
      '/admin/access',
      options.handle(async (req, res) => {
        const actor = await options.context(req);
        res.json({ allowed: await getAdminListControls(req).authorize(actor) });
      }),
    );
    router.get(
      '/admin',
      options.handle(async (req, res) => {
        const groupId = req.query.groupId;
        const cursor = req.query.cursor;
        if (
          (groupId !== undefined && typeof groupId !== 'string') ||
          (cursor !== undefined && typeof cursor !== 'string')
        ) {
          throw new FoundationError('INVALID_WORK_HANDOFF_SCOPE');
        }
        const actor = await options.context(req);
        res.json(
          await (
            await service()
          ).listAdministrative(actor, { groupId, cursor }, getAdminListControls(req)),
        );
      }),
    );
  }
  const getAdminControls = options.adminControls;
  if (getAdminControls) {
    router.get(
      '/admin/:id',
      options.handle(async (req, res) => {
        const groupId = req.query.groupId;
        const workOrderId = req.query.workOrderId;
        if (typeof groupId !== 'string' || typeof workOrderId !== 'string') {
          throw new FoundationError('INVALID_WORK_HANDOFF_SCOPE');
        }
        const actor = await options.context(req);
        res.json(
          await (
            await service()
          ).readAdministrative(
            actor,
            { id: String(req.params.id), groupId, workOrderId },
            getAdminControls(req),
          ),
        );
      }),
    );
  }
  router.post(
    '/',
    options.handle(async (req, res) => {
      res.status(201).json(await (await service()).create(await options.context(req), req.body));
    }),
  );
  router.get(
    '/recipients',
    options.handle(async (req, res) => {
      const { groupId, workOrderId, recipientAgentId } = req.query;
      if (
        typeof groupId !== 'string' ||
        typeof workOrderId !== 'string' ||
        typeof recipientAgentId !== 'string'
      )
        throw new FoundationError('INVALID_RECIPIENT_SCOPE');
      res.json(
        await (
          await service()
        ).eligibleRecipients(await options.context(req), groupId, workOrderId, recipientAgentId),
      );
    }),
  );
  router.get(
    '/received',
    options.handle(async (req, res) => {
      const cursor = req.query.cursor;
      const groupId = req.query.groupId;
      if (cursor !== undefined && typeof cursor !== 'string') {
        throw new FoundationError('INVALID_WORK_HANDOFF_CURSOR');
      }
      if (typeof groupId !== 'string') throw new FoundationError('INVALID_WORK_HANDOFF_GROUP');
      res.json(await (await service()).listReceived(await options.context(req), groupId, cursor));
    }),
  );
  router.get(
    '/received/:id',
    options.handle(async (req, res) => {
      res.json(await (await service()).read(await options.context(req), String(req.params.id)));
    }),
  );
  router.post(
    '/received/:id/claim',
    options.handle(async (req, res) => {
      const input = revision.safeParse(req.body);
      if (!input.success) throw new FoundationError('INVALID_WORK_HANDOFF_REVISION');
      res.json(
        transitionResult(
          await (
            await service()
          ).claim(await options.context(req), String(req.params.id), input.data.revision),
        ),
      );
    }),
  );
  router.post(
    '/received/:id/drafts',
    options.handle(async (req, res) => {
      if (!req.body || req.body.handoffId !== req.params.id)
        throw new FoundationError('INVALID_WORK_HANDOFF_DRAFT');
      res.status(201).json(await (await service()).saveDraft(await options.context(req), req.body));
    }),
  );
  router.post(
    '/received/:id/complete',
    options.handle(async (req, res) => {
      const input = completion.safeParse(req.body);
      if (!input.success) throw new FoundationError('INVALID_WORK_HANDOFF_COMPLETION');
      res.json(
        transitionResult(
          await (
            await service()
          ).complete(
            await options.context(req),
            String(req.params.id),
            input.data.revision,
            input.data.claimToken,
            input.data.resultRef,
          ),
        ),
      );
    }),
  );
  router.get(
    '/sent',
    options.handle(async (req, res) => {
      const cursor = req.query.cursor;
      const groupId = req.query.groupId;
      if (cursor !== undefined && typeof cursor !== 'string') {
        throw new FoundationError('INVALID_WORK_HANDOFF_CURSOR');
      }
      if (typeof groupId !== 'string') throw new FoundationError('INVALID_WORK_HANDOFF_GROUP');
      res.json(await (await service()).listSent(await options.context(req), groupId, cursor));
    }),
  );
  router.post(
    '/sent/:id/cancel',
    options.handle(async (req, res) => {
      const input = revision.safeParse(req.body);
      if (!input.success) throw new FoundationError('INVALID_WORK_HANDOFF_CANCELLATION');
      res.json(
        transitionResult(
          await (
            await service()
          ).cancel(await options.context(req), String(req.params.id), input.data.revision),
        ),
      );
    }),
  );
  for (const action of ['pause', 'resume'] as const) {
    router.post(
      `/sent/:id/${action}`,
      options.handle(async (req, res) => {
        const input = revision.safeParse(req.body);
        if (!input.success) throw new FoundationError('INVALID_WORK_HANDOFF_REVISION');
        const actor = await options.context(req);
        const id = String(req.params.id);
        const handoff = await service();
        res.json(transitionResult(await handoff[action](actor, id, input.data.revision)));
      }),
    );
  }
  router.get(
    '/sent/:id',
    options.handle(async (req, res) => {
      res.json(await (await service()).readSent(await options.context(req), String(req.params.id)));
    }),
  );
  router.get(
    '/sent/:id/result',
    options.handle(async (req, res) => {
      res.json(
        await (await service()).readSentResult(await options.context(req), String(req.params.id)),
      );
    }),
  );
  router.get(
    '/sent/:id/recipients',
    options.handle(async (req, res) => {
      res.json(
        await (await service()).eligibleForSent(await options.context(req), String(req.params.id)),
      );
    }),
  );
  router.post(
    '/sent/:id/instruction',
    options.handle(async (req, res) => {
      const input = pendingInstruction.safeParse(req.body);
      if (!input.success) throw new FoundationError('INVALID_WORK_HANDOFF_REVISION');
      res.json(
        transitionResult(
          await (
            await service()
          ).revisePending(await options.context(req), String(req.params.id), input.data),
        ),
      );
    }),
  );
  router.post(
    '/sent/:id/recipient',
    options.handle(async (req, res) => {
      const input = pendingRecipient.safeParse(req.body);
      if (!input.success) throw new FoundationError('INVALID_WORK_HANDOFF_REASSIGNMENT');
      res.json(
        transitionResult(
          await (
            await service()
          ).reassignPending(await options.context(req), String(req.params.id), input.data),
        ),
      );
    }),
  );
  return router;
}
