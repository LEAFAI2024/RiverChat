import { Router } from 'express';
import type { Request, RequestHandler, Response } from 'express';
import type { AuthContext } from '../foundation/types';
import type { WorkOrderService } from './service';

export function createWorkOrderRouter(options: {
  service: WorkOrderService;
  requireAuth: RequestHandler;
  context: (req: Request) => Promise<AuthContext>;
  handle: (run: (req: Request, res: Response) => Promise<void>) => RequestHandler;
}): Router {
  const router = Router();
  router.use(options.requireAuth);
  router.get(
    '/:groupId/categories',
    options.handle(async (req, res) => {
      res.json(
        await options.service.categories(await options.context(req), String(req.params.groupId)),
      );
    }),
  );
  router.get(
    '/:groupId/users',
    options.handle(async (req, res) => {
      res.json(await options.service.users(await options.context(req), String(req.params.groupId)));
    }),
  );
  router.get(
    '/:groupId/:workOrderId/assignees',
    options.handle(async (req, res) => {
      res.json(
        await options.service.assignees(
          await options.context(req),
          String(req.params.groupId),
          String(req.params.workOrderId),
        ),
      );
    }),
  );
  router.put(
    '/:groupId/:workOrderId/assignees',
    options.handle(async (req, res) => {
      res.json(
        await options.service.assign(
          await options.context(req),
          String(req.params.groupId),
          String(req.params.workOrderId),
          req.body,
        ),
      );
    }),
  );
  router.get(
    '/:groupId',
    options.handle(async (req, res) => {
      res.json(
        await options.service.list(
          await options.context(req),
          String(req.params.groupId),
          req.query,
        ),
      );
    }),
  );
  router.get(
    '/:groupId/:workOrderId',
    options.handle(async (req, res) => {
      res.json(
        await options.service.get(
          await options.context(req),
          String(req.params.groupId),
          String(req.params.workOrderId),
        ),
      );
    }),
  );
  router.post(
    '/:groupId',
    options.handle(async (req, res) => {
      res.json(
        await options.service.submit(
          await options.context(req),
          String(req.params.groupId),
          req.body,
        ),
      );
    }),
  );
  router.patch(
    '/:groupId/:workOrderId',
    options.handle(async (req, res) => {
      res.json(
        await options.service.submit(
          await options.context(req),
          String(req.params.groupId),
          req.body,
          String(req.params.workOrderId),
        ),
      );
    }),
  );
  return router;
}
