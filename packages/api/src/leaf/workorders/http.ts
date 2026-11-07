import { Router } from 'express';
import type { Request, RequestHandler, Response } from 'express';
import type { AuthContext } from '../foundation/types';
import type { WorkOrderSearchService } from './search';
import type { WorkOrderService } from './service';
import { sendBoundedWorkJson } from '../work/response';
import { FoundationError } from '../foundation/types';

export function createWorkOrderRouter(options: {
  service: WorkOrderService;
  search?: WorkOrderSearchService;
  requireAuth: RequestHandler;
  context: (req: Request) => Promise<AuthContext>;
  handle: (run: (req: Request, res: Response) => Promise<void>) => RequestHandler;
}): Router {
  const router = Router();
  router.use(options.requireAuth);
  router.get(
    '/:groupId/search',
    options.handle(async (req, res) => {
      if (!options.search) throw new FoundationError('WORK_ORDER_SOURCE_UNAVAILABLE');
      const {
        query,
        assignment,
        status,
        priority,
        direction,
        limit,
        offset,
        snapshotToken,
        ...extra
      } = req.query;
      if (
        Object.keys(extra).length > 0 ||
        (query !== undefined && typeof query !== 'string') ||
        (assignment !== undefined && assignment !== 'mine' && assignment !== 'all') ||
        (status !== undefined && typeof status !== 'string') ||
        (priority !== undefined && typeof priority !== 'string') ||
        (direction !== undefined && direction !== 'ascending' && direction !== 'descending') ||
        (snapshotToken !== undefined && typeof snapshotToken !== 'string') ||
        (limit !== undefined && (typeof limit !== 'string' || !/^\d+$/.test(limit))) ||
        (offset !== undefined && (typeof offset !== 'string' || !/^\d+$/.test(offset)))
      )
        throw new FoundationError('WORK_ORDER_INVALID_FILTERS');
      sendBoundedWorkJson(
        res,
        await options.search.search(await options.context(req), String(req.params.groupId), {
          query: typeof query === 'string' ? query : '',
          assignment: assignment === 'all' ? 'all' : 'mine',
          status: typeof status === 'string' ? status : '',
          priority: typeof priority === 'string' ? priority : '',
          direction: direction === 'ascending' ? 'ascending' : 'descending',
          ...(limit !== undefined ? { limit: Number(limit) } : {}),
          ...(offset !== undefined ? { offset: Number(offset) } : {}),
          ...(snapshotToken !== undefined ? { snapshotToken } : {}),
        }),
      );
    }),
  );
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
