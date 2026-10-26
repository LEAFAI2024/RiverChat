import { randomUUID } from 'node:crypto';
import {
  getTenantId,
  getUserId,
  logger,
  SYSTEM_TENANT_ID,
  isValidObjectIdString,
} from '@librechat/data-schemas';
import {
  todoInputSchema,
  todoEditSchema,
  todoItemResponseSchema,
  todoPageSchema,
} from 'librechat-data-provider';
import type { TodoMethods, TodoRecord, TodoAgentExecution } from '@librechat/data-schemas';
import type { Request, RequestHandler, Response } from 'express';
import type { TodoItem } from 'librechat-data-provider';
import { getSafeErrorMetadata } from '../utils/errors';
import { WorkspaceError } from '../workspace/service';

export interface TodoHandlerDependencies {
  getScope?: (req: Request) => { userId: string; tenantId?: string };
  runStorage?: <T>(operation: () => Promise<T>) => Promise<T>;
  bindExecution?: (
    req: Request,
    assignment?: { conversationId: string; descriptionRevision: number },
  ) => Promise<TodoAgentExecution>;
}

type AuthenticatedRequest = Request & { user?: { id?: string } };

export const serializeTodo = (row: TodoRecord): TodoItem =>
  todoItemResponseSchema.parse({
    id: row.id,
    revision: row.revision,
    title: row.title,
    purpose: row.purpose,
    status: row.status,
    ...(row.wakeFailureCode !== undefined && { wakeFailureCode: row.wakeFailureCode }),
    ...(row.nextWakeAt !== undefined && row.nextWakeAt !== null
      ? { nextWakeAt: row.nextWakeAt.toISOString() }
      : {}),
    timezone: row.timezone,
    ...(row.wake !== undefined && { wake: row.wake }),
    ...(row.wakeState !== undefined && { wakeState: row.wakeState }),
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
  if (typeof id !== 'string' || !isValidObjectIdString(id)) {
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

export function createTodoHandlers(
  methods: TodoMethods,
  deps: TodoHandlerDependencies = {},
): {
  list: RequestHandler;
  create: RequestHandler;
  update: RequestHandler;
} {
  const storage = deps.runStorage ?? (<T>(operation: () => Promise<T>): Promise<T> => operation());
  function tenant(req: Request, res: Response, user: string): string | undefined | null {
    if (!deps.getScope) return requestTenant(res);
    try {
      const scope = deps.getScope(req);
      if (scope.userId.toLowerCase() !== user.toLowerCase() || scope.tenantId === SYSTEM_TENANT_ID)
        throw new Error('TODO_SCOPE_INVALID');
      return scope.tenantId;
    } catch {
      res.status(403).json({ error: 'TODO_SCOPE_UNAVAILABLE' });
      return null;
    }
  }
  const list: RequestHandler = async (req, res) => {
    const user = owner(req, res);
    if (!user) return;
    const tenantId = tenant(req, res, user);
    if (tenantId === null) return;
    if (Object.keys(req.query).some((key) => key !== 'cursor')) {
      res.status(400).json({ error: 'INVALID_TODO_QUERY' });
      return;
    }
    const cursor = req.query.cursor;
    if (cursor !== undefined && (typeof cursor !== 'string' || !isValidObjectIdString(cursor))) {
      res.status(400).json({ error: 'INVALID_CURSOR' });
      return;
    }
    try {
      const page = await storage(() =>
        methods.listTodos({
          userId: user,
          tenantId,
          ...(cursor ? { cursor } : {}),
        }),
      );
      const response = {
        items: page.records.map(serializeTodo),
        ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
      };
      res.json(todoPageSchema.parse(response));
    } catch (error) {
      logger.error('[todos] list failed', getSafeErrorMetadata(error));
      res.status(500).json({ error: 'TODO_READ_FAILED' });
    }
  };
  const create: RequestHandler = async (req, res) => {
    const user = owner(req, res);
    if (!user) return;
    const tenantId = tenant(req, res, user);
    if (tenantId === null) return;
    const parsed = todoInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'INVALID_TODO' });
      return;
    }
    const id = randomUUID();
    try {
      const wake = parsed.data.wake;
      if (wake !== undefined && deps.bindExecution === undefined) {
        res.status(503).json({ error: 'TODO_EXECUTION_UNAVAILABLE' });
        return;
      }
      const execution =
        wake !== undefined && deps.bindExecution !== undefined
          ? await deps.bindExecution(
              req,
              wake.target === 'window'
                ? {
                    conversationId: wake.conversationId,
                    descriptionRevision: wake.descriptionRevision,
                  }
                : undefined,
            )
          : undefined;
      const row = await storage(() =>
        methods.createTodo({
          id,
          scope: { userId: user, tenantId },
          input: parsed.data,
          ...(execution !== undefined && { execution }),
        }),
      );
      res.status(201).json(serializeTodo(row));
    } catch (error) {
      if (error instanceof WorkspaceError) {
        res.status(error.status).json({ error: error.code });
        return;
      }
      logger.error('[todos] create failed', getSafeErrorMetadata(error));
      res.status(500).json({ error: 'TODO_WRITE_FAILED' });
    }
  };
  const update: RequestHandler = async (req, res) => {
    const user = owner(req, res);
    if (!user) return;
    const tenantId = tenant(req, res, user);
    if (tenantId === null) return;
    const parsed = todoEditSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'INVALID_TODO' });
      return;
    }
    try {
      const result = await storage(() =>
        methods.updateTodo({
          scope: { userId: user, tenantId },
          id: req.params.id,
          input: parsed.data,
        }),
      );
      if (result.status !== 'updated') {
        const failures = {
          not_found: { status: 404, code: 'TODO_NOT_FOUND' },
          conflict: { status: 409, code: 'TODO_CHANGED' },
          running: { status: 409, code: 'TODO_RUNNING' },
        };
        const failure = failures[result.status];
        res.status(failure.status).json({ error: failure.code });
        return;
      }
      res.json(serializeTodo(result.record));
    } catch (error) {
      logger.error('[todos] update failed', getSafeErrorMetadata(error));
      res.status(500).json({ error: 'TODO_WRITE_FAILED' });
    }
  };
  return { list, create, update };
}
