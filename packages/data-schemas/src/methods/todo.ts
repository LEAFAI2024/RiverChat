import type { TodoEdit, TodoInput } from 'librechat-data-provider';
import type { Model } from 'mongoose';
import type { ITodoDocument, TodoRecord } from '~/types/todo';
import { createTodoModel } from '~/models/todo';

export type TodoOwnerScope = { userId: string; tenantId?: string };

export type TodoUpdateResult =
  { status: 'updated'; record: TodoRecord } | { status: 'not_found' | 'conflict' | 'running' };

export type TodoMethods = {
  listTodos: (params: TodoOwnerScope & { cursor?: string }) => Promise<{
    records: TodoRecord[];
    nextCursor?: string;
  }>;
  createTodo: (params: {
    id: string;
    scope: TodoOwnerScope;
    input: TodoInput;
  }) => Promise<TodoRecord>;
  updateTodo: (params: {
    scope: TodoOwnerScope;
    id: string;
    input: TodoEdit;
  }) => Promise<TodoUpdateResult>;
};

function toTodoRecord(row: ITodoDocument): TodoRecord {
  return {
    id: row.id,
    revision: row.__v,
    title: row.title,
    purpose: row.purpose,
    status: row.status,
    ...(row.nextWakeAt != null ? { nextWakeAt: row.nextWakeAt } : {}),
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
        tenantId: params.tenantId ?? { $exists: false },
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
  }): Promise<TodoRecord> {
    const row = await getModel().create({
      id: params.id,
      user: params.scope.userId,
      ...(params.scope.tenantId !== undefined ? { tenantId: params.scope.tenantId } : {}),
      ...params.input,
      nextWakeAt: new Date(params.input.nextWakeAt),
      status: 'pending',
      action: 'notify_user',
      wakeMode: 'time',
      source: {
        kind: 'instruction',
        reference: `todo:${params.id}`,
        instruction: params.input.purpose,
      },
    });
    return toTodoRecord(row);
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
        tenantId: params.scope.tenantId ?? { $exists: false },
      })
      .exec();
    if (!row) return { status: 'not_found' };
    if (row.__v !== params.input.revision) return { status: 'conflict' };
    if (row.status === 'running') return { status: 'running' };
    const { revision: _revision, nextWakeAt, ...changes } = params.input;
    row.set(changes);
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

  return { listTodos, createTodo, updateTodo };
}
