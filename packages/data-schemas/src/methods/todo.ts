import type { TodoEdit, TodoInput } from 'librechat-data-provider';
import type { Model } from 'mongoose';
import type { ITodoDocument, TodoRecord, TodoAgentExecution } from '~/types/todo';
import { createTodoModel } from '~/models/todo';

export type TodoOwnerScope = { userId: string; tenantId?: string };

export type TodoUpdateResult =
  | { status: 'updated'; record: TodoRecord }
  | { status: 'not_found' | 'conflict' | 'running' };

export type TodoMethods = {
  listTodos: (params: TodoOwnerScope & { cursor?: string }) => Promise<{
    records: TodoRecord[];
    nextCursor?: string;
  }>;
  createTodo: (params: {
    id: string;
    scope: TodoOwnerScope;
    input: TodoInput;
    execution?: TodoAgentExecution;
  }) => Promise<TodoRecord>;
  updateTodo: (params: {
    scope: TodoOwnerScope;
    id: string;
    input: TodoEdit;
  }) => Promise<TodoUpdateResult>;
  deleteAllTodosForUser: (scope: TodoOwnerScope) => Promise<void>;
};

function toTodoRecord(row: ITodoDocument): TodoRecord {
  return {
    id: row.id,
    revision: row.__v,
    title: row.title,
    purpose: row.purpose,
    status: row.status,
    ...(row.wakeFailureCode !== undefined && { wakeFailureCode: row.wakeFailureCode }),
    ...(row.nextWakeAt != null ? { nextWakeAt: row.nextWakeAt } : {}),
    timezone: row.timezone,
    ...(row.execution !== undefined && {
      wake:
        row.execution.assignment === undefined
          ? { target: 'master' as const }
          : {
              target: 'window' as const,
              conversationId: row.execution.assignment.conversationId,
              descriptionRevision: row.execution.assignment.descriptionRevision,
            },
    }),
    ...(row.wakeOccurrence !== undefined && {
      wakeState: {
        phase: row.wakeOccurrence.phase,
        conversationId: row.wakeOccurrence.conversationId,
        ...(row.wakeOccurrence.failureCode !== undefined && {
          failureCode: row.wakeOccurrence.failureCode,
        }),
      },
    }),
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
  };
}

export function createTodoMethods(mongoose: typeof import('mongoose')): TodoMethods {
  const getModel = (): Model<ITodoDocument> =>
    (mongoose.models.Todo as Model<ITodoDocument> | undefined) ?? createTodoModel(mongoose);

  async function listTodos(
    params: TodoOwnerScope & { cursor?: string },
  ): Promise<{ records: TodoRecord[]; nextCursor?: string }> {
    const rows = await getModel()
      .find({
        user: params.userId,
        $and: [{ tenantId: params.tenantId ?? { $exists: false } }],
        ...(params.cursor ? { _id: { $lt: params.cursor } } : {}),
      })
      .sort({ _id: -1 })
      .limit(51)
      .exec();
    const page = rows.slice(0, 50);
    return {
      records: page.map(toTodoRecord),
      ...(rows.length > 50 ? { nextCursor: page[49]._id.toString() } : {}),
    };
  }

  async function createTodo(params: {
    id: string;
    scope: TodoOwnerScope;
    input: TodoInput;
    execution?: TodoAgentExecution;
  }): Promise<TodoRecord> {
    const { wake, ...input } = params.input;
    if (wake !== undefined && params.execution === undefined)
      throw new Error('TODO_EXECUTION_BINDING_REQUIRED');
    const Model = getModel();
    const owner = {
      user: params.scope.userId,
      id: params.id,
      $and: [{ tenantId: params.scope.tenantId ?? { $exists: false } }],
    };
    const sameExecution = (
      existing: TodoAgentExecution | undefined,
      expected: TodoAgentExecution | undefined,
    ): boolean => {
      if (existing === undefined || expected === undefined) return existing === expected;
      const left = existing.assignment;
      const right = expected.assignment;
      return (
        existing.channel === expected.channel &&
        existing.masterAgentId === expected.masterAgentId &&
        existing.principalCreatedAt === expected.principalCreatedAt &&
        existing.identityTenantId === expected.identityTenantId &&
        existing.leafSessionHash === expected.leafSessionHash &&
        (left === undefined || right === undefined
          ? left === right
          : left.conversationId === right.conversationId &&
            left.descriptionRevision === right.descriptionRevision &&
            left.agentId === right.agentId)
      );
    };
    const isSameRequest = (row: ITodoDocument): boolean => {
      return (
        row.title === input.title &&
        row.purpose === input.purpose &&
        row.nextWakeAt?.getTime() === new Date(params.input.nextWakeAt).getTime() &&
        row.timezone === input.timezone &&
        row.action === (params.execution === undefined ? 'notify_user' : 'prepare_content') &&
        sameExecution(row.execution, params.execution)
      );
    };
    const existing = await Model.findOne(owner).exec();
    if (existing) {
      if (!isSameRequest(existing)) throw new Error('TODO_REQUEST_ID_CONFLICT');
      return toTodoRecord(existing);
    }
    try {
      const row = await Model.create({
        id: params.id,
        user: params.scope.userId,
        ...(params.scope.tenantId !== undefined ? { tenantId: params.scope.tenantId } : {}),
        ...input,
        nextWakeAt: new Date(params.input.nextWakeAt),
        status: 'pending',
        action: params.execution === undefined ? 'notify_user' : 'prepare_content',
        ...(params.execution !== undefined && { execution: params.execution }),
        wakeMode: 'time',
        source: {
          kind: 'instruction',
          reference: `todo:${params.id}`,
          instruction: params.input.purpose,
        },
      });
      return toTodoRecord(row);
    } catch (error) {
      if (!(error instanceof mongoose.mongo.MongoServerError) || error.code !== 11000) throw error;
      const duplicate = await Model.findOne(owner).exec();
      if (duplicate && isSameRequest(duplicate)) return toTodoRecord(duplicate);
      if (duplicate) throw new Error('TODO_REQUEST_ID_CONFLICT');
      throw error;
    }
  }

  async function updateTodo(params: {
    scope: TodoOwnerScope;
    id: string;
    input: TodoEdit;
  }): Promise<TodoUpdateResult> {
    const row = await getModel()
      .findOne({
        user: params.scope.userId,
        id: params.id,
        $and: [{ tenantId: params.scope.tenantId ?? { $exists: false } }],
      })
      .exec();
    if (!row) return { status: 'not_found' };
    if (row.__v !== params.input.revision) return { status: 'conflict' };
    if (
      row.status === 'running' ||
      (row.wakeOccurrence != null &&
        row.wakeOccurrence.phase !== 'completed' &&
        row.wakeOccurrence.phase !== 'failed')
    )
      return { status: 'running' };
    const { revision: _revision, nextWakeAt, ...changes } = params.input;
    row.set(changes);
    if (changes.purpose !== undefined) row.source.instruction = changes.purpose;
    if (nextWakeAt !== undefined && changes.status === 'pending') row.wakeOccurrence = undefined;
    if (nextWakeAt) row.nextWakeAt = new Date(nextWakeAt);
    if (changes.status === 'completed') row.completedAt = new Date();
    else if (changes.status) row.completedAt = undefined;
    try {
      await row.save();
    } catch (error) {
      if (error instanceof mongoose.Error.VersionError) return { status: 'conflict' };
      throw error;
    }
    return { status: 'updated', record: toTodoRecord(row) };
  }

  async function deleteAllTodosForUser(scope: TodoOwnerScope): Promise<void> {
    await getModel().deleteMany({
      user: new mongoose.Types.ObjectId(scope.userId),
      tenantId: scope.tenantId ?? { $exists: false },
    });
  }

  return { listTodos, createTodo, updateTodo, deleteAllTodosForUser };
}
