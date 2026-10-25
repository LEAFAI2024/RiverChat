import { Router } from 'express';
import type { Request, RequestHandler, Response } from 'express';
import type { LeafTaskMutationService } from './task-mutations';
import type { AuthContext } from '../foundation/types';

export function createTaskMutationRouter(options: {
  service: LeafTaskMutationService;
  requireAuth: RequestHandler;
  context: (req: Request) => Promise<AuthContext>;
  handle: (run: (req: Request, res: Response) => Promise<void>) => RequestHandler;
}): Router {
  const router = Router();
  router.patch(
    '/:groupId/:taskId',
    options.requireAuth,
    options.handle(async (req, res) => {
      res.json(
        await options.service.updateTask(
          await options.context(req),
          String(req.params.groupId),
          String(req.params.taskId),
          req.body,
        ),
      );
    }),
  );
  router.patch(
    '/:groupId/:taskId/subtasks/:subtaskId',
    options.requireAuth,
    options.handle(async (req, res) => {
      res.json(
        await options.service.updateSubtask(
          await options.context(req),
          String(req.params.groupId),
          String(req.params.taskId),
          String(req.params.subtaskId),
          req.body,
        ),
      );
    }),
  );
  return router;
}
