import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import {
  createModels,
  getTenantId,
  getUserId,
  logger,
  SYSTEM_TENANT_ID,
} from '@librechat/data-schemas';
import {
  todoInputSchema,
  todoEditSchema,
  todoItemResponseSchema,
  todoPageSchema,
} from 'librechat-data-provider';
import type { Request, RequestHandler, Response } from 'express';
import type { ITodoDocument } from '@librechat/data-schemas';
import type { TodoItem } from 'librechat-data-provider';
import type { Model } from 'mongoose';

type AuthenticatedRequest = Request & { user?: { id?: string } };

export const serializeTodo = (row: ITodoDocument): TodoItem =>
  todoItemResponseSchema.parse({
    id: row.id,
    revision: row.__v,
    title: row.title,
    purpose: row.purpose,
    status: row.status,
    ...(row.nextWakeAt !== undefined && row.nextWakeAt !== null
      ? { nextWakeAt: row.nextWakeAt.toISOString() }
      : {}),
    timezone: row.timezone,
    source: {
      kind: row.source.kind,
      reference: row.source.reference,
      instruction: row.source.instruction,
    },
    ...(row.work != null
      ? {
          work: {
            groupId: row.work.groupId,
            ...(row.work.taskId !== undefined ? { taskId: row.work.taskId } : {}),
            ...(row.work.subtaskId !== undefined ? { subtaskId: row.work.subtaskId } : {}),
            ...(row.work.workOrderId !== undefined ? { workOrderId: row.work.workOrderId } : {}),
          },
        }
      : {}),
  });

function owner(req: Request, res: Response): string | undefined {
  const id = (req as AuthenticatedRequest).user?.id;
  if (typeof id !== 'string' || !mongoose.isObjectIdOrHexString(id)) {
    res.status(401).json({ error: 'AUTH_REQUIRED' });
    return;
  }
  const contextUser = getUserId();
  if (contextUser && contextUser.toLowerCase() !== id.toLowerCase()) {
    res.status(403).json({ error: 'TODO_OWNER_MISMATCH' });
    return;
  }
  return id;
}

function requestTenant(res: Response): string | undefined | null {
  const tenantId = getTenantId();
  if (tenantId === SYSTEM_TENANT_ID) {
    res.status(403).json({ error: 'TODO_TENANT_REQUIRED' });
    return null;
  }
  return tenantId;
}

export function createTodoHandlers(model?: Model<ITodoDocument>): {
  list: RequestHandler;
  create: RequestHandler;
  update: RequestHandler;
} {
  const Todo = model ?? createModels(mongoose).Todo;
  const list: RequestHandler = async (req, res) => {
    const user = owner(req, res);
    if (!user) return;
    const tenantId = requestTenant(res);
    if (tenantId === null) return;
    if (Object.keys(req.query).some((key) => key !== 'cursor')) {
      res.status(400).json({ error: 'INVALID_TODO_QUERY' });
      return;
    }
    const cursor = req.query.cursor;
    if (
      cursor !== undefined &&
      (typeof cursor !== 'string' || !mongoose.isObjectIdOrHexString(cursor))
    ) {
      res.status(400).json({ error: 'INVALID_CURSOR' });
      return;
    }
    try {
      const rows = await Todo.find({
        user,
        tenantId: tenantId ?? { $exists: false },
        ...(cursor ? { _id: { $lt: cursor } } : {}),
      })
        .sort({ _id: -1 })
        .limit(51)
        .exec();
      const page = rows.slice(0, 50);
      const response = {
        items: page.map(serializeTodo),
        ...(rows.length > 50 ? { nextCursor: page[49]._id.toString() } : {}),
      };
      res.json(todoPageSchema.parse(response));
    } catch (error) {
      logger.error('[todos] list failed', error);
      res.status(500).json({ error: 'TODO_READ_FAILED' });
    }
  };
  const create: RequestHandler = async (req, res) => {
    const user = owner(req, res);
    if (!user) return;
    const tenantId = requestTenant(res);
    if (tenantId === null) return;
    const parsed = todoInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'INVALID_TODO' });
      return;
    }
    const id = randomUUID();
    try {
      const row = await Todo.create({
        id,
        user,
        ...(tenantId !== undefined ? { tenantId } : {}),
        ...parsed.data,
        nextWakeAt: new Date(parsed.data.nextWakeAt),
        status: 'pending',
        action: 'notify_user',
        wakeMode: 'time',
        source: { kind: 'instruction', reference: `todo:${id}`, instruction: parsed.data.purpose },
      });
      res.status(201).json(serializeTodo(row));
    } catch (error) {
      logger.error('[todos] create failed', error);
      res.status(500).json({ error: 'TODO_WRITE_FAILED' });
    }
  };
  const update: RequestHandler = async (req, res) => {
    const user = owner(req, res);
    if (!user) return;
    const tenantId = requestTenant(res);
    if (tenantId === null) return;
    const parsed = todoEditSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'INVALID_TODO' });
      return;
    }
    try {
      const row = await Todo.findOne({
        user,
        id: req.params.id,
        tenantId: tenantId ?? { $exists: false },
      }).exec();
      if (!row) {
        res.status(404).json({ error: 'TODO_NOT_FOUND' });
        return;
      }
      if (row.__v !== parsed.data.revision) {
        res.status(409).json({ error: 'TODO_CHANGED' });
        return;
      }
      if (row.status === 'running') {
        res.status(409).json({ error: 'TODO_RUNNING' });
        return;
      }
      const { revision: _revision, nextWakeAt, ...changes } = parsed.data;
      row.set(changes);
      if (nextWakeAt) row.nextWakeAt = new Date(nextWakeAt);
      if (changes.status === 'completed') row.completedAt = new Date();
      else if (changes.status) row.completedAt = undefined;
      await row.save();
      res.json(serializeTodo(row));
    } catch (error) {
      if (error instanceof mongoose.Error.VersionError) {
        res.status(409).json({ error: 'TODO_CHANGED' });
        return;
      }
      logger.error('[todos] update failed', error);
      res.status(500).json({ error: 'TODO_WRITE_FAILED' });
    }
  };
  return { list, create, update };
}
