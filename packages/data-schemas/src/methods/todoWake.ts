import { createHash } from 'node:crypto';
import type { Model, Types } from 'mongoose';
import type { ITodoDocument, TodoAgentExecution, TodoWakeOccurrence } from '~/types/todo';
import type { IAgentQueuedTurnDocument } from '~/types/queuedTurn';
import type { TodoOwnerScope } from './todo';
import { createAgentModel } from '~/models/agent';
import { createTodoModel } from '~/models/todo';

/** Plain resource identity; Agent documents never cross the wake host boundary. */
export function createTodoWakeAgentLookup(
  mongoose: typeof import('mongoose'),
): (id: string) => Promise<string | null> {
  const Agent = createAgentModel(mongoose);
  return async (id) => {
    const agent = await Agent.findOne({ id }).select('_id').lean<{ _id: Types.ObjectId }>().exec();
    return agent === null ? null : agent._id.toString();
  };
}

export interface TodoWakePrincipal {
  id: string;
  tenantId?: string;
  provider: string;
  role: string;
  idOnTheSource?: string;
  createdAt: string;
}

export interface TodoWakeRecord {
  requiresWorkAuthority?: boolean;
  id: string;
  scanCursor: string;
  scope: TodoOwnerScope;
  revision: number;
  instruction: string;
  dueAt: Date;
  execution: TodoAgentExecution;
  occurrence?: TodoWakeOccurrence;
}

export interface TodoWakeMethods {
  recordTodoWakeTerminal: (input: {
    streamId: string;
    userId: string;
    identityTenantId?: string;
    conversationId: string;
    generationCreatedAt: number;
    deliveryKey: string;
    status: 'complete' | 'error' | 'aborted';
    now: Date;
  }) => Promise<void>;
  recordTodoWakeFailure: (todo: TodoWakeRecord, code: string) => Promise<boolean>;
  getTodoWakePrincipal: (userId: string) => Promise<TodoWakePrincipal | null>;
  listDueTodoWakes: (now: Date, limit: number, after?: string) => Promise<TodoWakeRecord[]>;
  reserveTodoWake: (input: {
    scope: TodoOwnerScope;
    id: string;
    revision: number;
    dueAt: Date;
    now: Date;
    destination: Pick<
      TodoWakeOccurrence,
      'conversationId' | 'agentId' | 'descriptionRevision' | 'parentMessageId'
    >;
  }) => Promise<TodoWakeRecord | null>;
  recordTodoWakeQueue: (input: {
    scope: TodoOwnerScope;
    id: string;
    occurrenceId: string;
    queuedTurnId: string;
  }) => Promise<boolean>;
  recordTodoWakeProgress: (input: {
    scope: TodoOwnerScope;
    id: string;
    occurrenceId: string;
    queuedTurnId: string;
    phase: 'admitted' | 'waiting' | 'completed' | 'failed';
    failureCode?: string;
    now: Date;
  }) => Promise<boolean>;
}

function record(row: ITodoDocument): TodoWakeRecord {
  if (!row.execution || !row.nextWakeAt) throw new Error('TODO_WAKE_BINDING_INVALID');
  return {
    id: row.id,
    scanCursor: row._id.toString(),
    scope: {
      userId: row.user.toString(),
      ...(row.tenantId !== undefined && { tenantId: row.tenantId }),
    },
    revision: row.__v,
    instruction: row.source.instruction,
    ...(row.action === 'resume_work' || row.source.kind === 'work' || row.work != null
      ? { requiresWorkAuthority: true }
      : {}),
    dueAt: row.nextWakeAt,
    execution: {
      channel: row.execution.channel,
      ...(row.execution.masterAgentId !== undefined && {
        masterAgentId: row.execution.masterAgentId,
      }),
      ...(row.execution.principalCreatedAt !== undefined && {
        principalCreatedAt: row.execution.principalCreatedAt,
      }),
      ...(row.execution.identityTenantId !== undefined && {
        identityTenantId: row.execution.identityTenantId,
      }),
      ...(row.execution.leafSessionHash !== undefined && {
        leafSessionHash: row.execution.leafSessionHash,
      }),
      ...(row.execution.assignment !== undefined && {
        assignment: {
          conversationId: row.execution.assignment.conversationId,
          descriptionRevision: row.execution.assignment.descriptionRevision,
          ...(row.execution.assignment.agentId !== undefined && {
            agentId: row.execution.assignment.agentId,
          }),
        },
      }),
    },
    ...(row.wakeOccurrence !== undefined && {
      occurrence: {
        id: row.wakeOccurrence.id,
        sourceRevision: row.wakeOccurrence.sourceRevision,
        dueAt: new Date(row.wakeOccurrence.dueAt),
        phase: row.wakeOccurrence.phase,
        conversationId: row.wakeOccurrence.conversationId,
        agentId: row.wakeOccurrence.agentId,
        descriptionRevision: row.wakeOccurrence.descriptionRevision,
        parentMessageId: row.wakeOccurrence.parentMessageId,
        clientRequestId: row.wakeOccurrence.clientRequestId,
        ...(row.wakeOccurrence.queuedTurnId !== undefined && {
          queuedTurnId: row.wakeOccurrence.queuedTurnId,
        }),
        ...(row.wakeOccurrence.failureCode !== undefined && {
          failureCode: row.wakeOccurrence.failureCode,
        }),
      },
    }),
  };
}

function validDate(value: Date): boolean {
  return Number.isSafeInteger(value.getTime());
}

export function createTodoWakeMethods(mongoose: typeof import('mongoose')): TodoWakeMethods {
  const model = (): Model<ITodoDocument> =>
    (mongoose.models.Todo as Model<ITodoDocument> | undefined) ?? createTodoModel(mongoose);
  const owner = (scope: TodoOwnerScope) => ({
    user: scope.userId,
    $and: [{ tenantId: scope.tenantId === undefined ? { $exists: false } : scope.tenantId }],
  });

  return {
    recordTodoWakeTerminal: async (input) => {
      const Queue = mongoose.models.AgentQueuedTurn as Model<IAgentQueuedTurnDocument> | undefined;
      if (!Queue) throw new Error('TODO_WAKE_QUEUE_STORE_UNAVAILABLE');
      // Admission finalization removes the lease's admissionId. Its immutable
      // terminal receipt retains the same delivery identity after job cleanup.
      const turn = await Queue.findOne({
        user: input.userId,
        $or: [
          { 'terminalReceipt.admissionId': input.deliveryKey },
          { admissionId: input.deliveryKey },
        ],
      })
        .lean()
        .exec();
      const proof = turn?.workspaceHandoff?.todo;
      if (!turn || !proof) return; // Other trigger sources share the same host hook.
      const receipt = turn.terminalReceipt;
      if (
        !validDate(input.now) ||
        !Number.isSafeInteger(input.generationCreatedAt) ||
        receipt?.outcome !== 'admitted' ||
        receipt.generationId !== input.streamId ||
        receipt.generationCreatedAt !== input.generationCreatedAt ||
        turn.conversationId !== input.conversationId
      )
        throw new Error('TODO_WAKE_TERMINAL_RECEIPT_MISMATCH');
      const common = {
        ...owner({ userId: input.userId, tenantId: turn.tenantId }),
        id: proof.id,
        'execution.identityTenantId':
          input.identityTenantId === undefined ? { $exists: false } : input.identityTenantId,
        'wakeOccurrence.id': proof.occurrenceId,
        'wakeOccurrence.conversationId': turn.conversationId,
        'wakeOccurrence.agentId': turn.agentId,
        'wakeOccurrence.parentMessageId': turn.parentMessageId,
        'wakeOccurrence.clientRequestId': turn.clientRequestId,
        'wakeOccurrence.descriptionRevision': turn.workspaceHandoff!.descriptionRevision,
        $and: [
          ...owner({ userId: input.userId, tenantId: turn.tenantId }).$and,
          {
            $or: [
              { 'wakeOccurrence.queuedTurnId': { $exists: false } },
              { 'wakeOccurrence.queuedTurnId': turn._id.toString() },
            ],
          },
        ],
      };
      const result = await model()
        .updateOne(
          {
            ...common,
            status: { $in: ['running', 'waiting'] },
            'wakeOccurrence.phase': { $in: ['reserved', 'queued', 'admitted', 'waiting'] },
          },
          {
            $set: {
              status: input.status === 'complete' ? 'completed' : 'needs_attention',
              'wakeOccurrence.phase': input.status === 'complete' ? 'completed' : 'failed',
              'wakeOccurrence.queuedTurnId': turn._id.toString(),
              ...(input.status === 'complete'
                ? { completedAt: input.now }
                : {
                    'wakeOccurrence.failureCode':
                      input.status === 'aborted'
                        ? 'TODO_WAKE_ABORTED'
                        : 'TODO_WAKE_EXECUTION_FAILED',
                  }),
            },
            $unset: { wakeFailureCode: '' },
            $inc: { __v: 1 },
          },
          { runValidators: true },
        )
        .exec();
      if (result.matchedCount === 1) return;
      const replay = await model().exists({
        ...common,
        status: input.status === 'complete' ? 'completed' : 'needs_attention',
        'wakeOccurrence.phase': input.status === 'complete' ? 'completed' : 'failed',
        'wakeOccurrence.queuedTurnId': turn._id.toString(),
        ...(input.status !== 'complete' && {
          'wakeOccurrence.failureCode':
            input.status === 'aborted' ? 'TODO_WAKE_ABORTED' : 'TODO_WAKE_EXECUTION_FAILED',
        }),
      });
      if (!replay) throw new Error('TODO_WAKE_TERMINAL_SOURCE_MISMATCH');
    },
    recordTodoWakeFailure: async (todo, code) => {
      if (!/^[A-Z0-9_]{1,96}$/.test(code)) throw new Error('TODO_WAKE_FAILURE_CODE_INVALID');
      const requiresAttention =
        code === 'TODO_SPECIAL_AGENT_BINDING_REQUIRED' ||
        code === 'TODO_WAKE_WORK_AUTHORITY_UNAVAILABLE';
      const result = await model()
        .updateOne(
          {
            ...owner(todo.scope),
            id: todo.id,
            __v: todo.revision,
            status: { $in: ['pending', 'running', 'waiting'] },
            wakeFailureCode: { $ne: code },
          },
          {
            $set: {
              wakeFailureCode: code,
              ...(requiresAttention && { status: 'needs_attention' }),
            },
            $inc: { __v: 1 },
          },
          { runValidators: true },
        )
        .exec();
      return result.matchedCount === 1;
    },
    getTodoWakePrincipal: async (userId) => {
      const User = mongoose.models.User as
        | Model<{
            _id: Types.ObjectId;
            tenantId?: string;
            provider: string;
            role: string;
            idOnTheSource?: string;
            createdAt?: Date;
          }>
        | undefined;
      if (!User) throw new Error('TODO_WAKE_USER_STORE_UNAVAILABLE');
      const user = await User.findById(userId)
        .select('_id tenantId provider role idOnTheSource createdAt')
        .lean()
        .exec();
      if (!user) return null;
      if (
        !(user.createdAt instanceof Date) ||
        !validDate(user.createdAt) ||
        typeof user.provider !== 'string' ||
        typeof user.role !== 'string' ||
        (user.tenantId !== undefined &&
          (typeof user.tenantId !== 'string' || !user.tenantId.trim()))
      )
        throw new Error('TODO_WAKE_PRINCIPAL_INVALID');
      return {
        id: user._id.toString(),
        provider: user.provider,
        role: user.role,
        createdAt: user.createdAt.toISOString(),
        ...(user.tenantId !== undefined && { tenantId: user.tenantId }),
        ...(user.idOnTheSource !== undefined && { idOnTheSource: user.idOnTheSource }),
      };
    },
    listDueTodoWakes: async (now, limit, after) => {
      if (!validDate(now) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
        throw new Error('TODO_WAKE_QUERY_INVALID');
      if (after !== undefined && !mongoose.isObjectIdOrHexString(after))
        throw new Error('TODO_WAKE_CURSOR_INVALID');
      // The caller owns system-scope enumeration; this method does not change tenant context.
      const rows = await model()
        .find({
          'execution.channel': 'chat',
          action: { $in: ['prepare_content', 'resume_work'] },
          wakeMode: 'time',
          ...(after !== undefined && { _id: { $gt: after } }),
          $or: [
            {
              status: { $in: ['pending', 'waiting'] },
              nextWakeAt: { $lte: now },
              wakeOccurrence: { $exists: false },
            },
            {
              status: { $in: ['running', 'waiting'] },
              'wakeOccurrence.phase': { $in: ['reserved', 'queued', 'admitted', 'waiting'] },
            },
          ],
        })
        .sort({ _id: 1 })
        .limit(limit)
        .exec();
      return rows.map(record);
    },
    reserveTodoWake: async (input) => {
      if (
        !validDate(input.dueAt) ||
        !validDate(input.now) ||
        !Number.isSafeInteger(input.revision) ||
        input.revision < 0 ||
        !Number.isSafeInteger(input.destination.descriptionRevision) ||
        input.destination.descriptionRevision < 0 ||
        [
          input.id,
          input.scope.userId,
          input.destination.conversationId,
          input.destination.agentId,
          input.destination.parentMessageId,
        ].some((value) => !value?.trim())
      )
        throw new Error('TODO_WAKE_RESERVATION_INVALID');
      if (input.dueAt.getTime() > input.now.getTime()) return null;
      const identity = createHash('sha256')
        .update(
          JSON.stringify([
            input.scope.tenantId ?? null,
            input.scope.userId,
            input.id,
            input.revision,
            input.dueAt.getTime(),
          ]),
        )
        .digest('hex');
      const occurrence: TodoWakeOccurrence = {
        ...input.destination,
        id: identity,
        sourceRevision: input.revision,
        dueAt: input.dueAt,
        phase: 'reserved',
        clientRequestId: `todo-wake:${identity}`,
      };
      // This durable outbox is the edit/admission linearization point. Incrementing
      // __v also rejects an HTTP save that read the source before this claim won.
      const row = await model()
        .findOneAndUpdate(
          {
            ...owner(input.scope),
            id: input.id,
            __v: input.revision,
            status: { $in: ['pending', 'waiting'] },
            nextWakeAt: input.dueAt,
            'execution.channel': 'chat',
            action: { $in: ['prepare_content', 'resume_work'] },
            wakeMode: 'time',
            wakeOccurrence: { $exists: false },
          },
          {
            $set: { status: 'running', wakeOccurrence: occurrence },
            $inc: { __v: 1 },
          },
          { new: true, runValidators: true },
        )
        .exec();
      return row ? record(row) : null;
    },
    recordTodoWakeQueue: async (input) => {
      if (!input.queuedTurnId.trim() || !/^[a-f0-9]{64}$/.test(input.occurrenceId))
        throw new Error('TODO_WAKE_QUEUE_RECEIPT_INVALID');
      const result = await model()
        .updateOne(
          {
            ...owner(input.scope),
            id: input.id,
            status: 'running',
            'wakeOccurrence.id': input.occurrenceId,
            $or: [
              {
                'wakeOccurrence.phase': 'reserved',
                'wakeOccurrence.queuedTurnId': { $exists: false },
              },
              {
                'wakeOccurrence.phase': 'queued',
                'wakeOccurrence.queuedTurnId': input.queuedTurnId,
              },
            ],
          },
          {
            $set: {
              'wakeOccurrence.phase': 'queued',
              'wakeOccurrence.queuedTurnId': input.queuedTurnId,
            },
            $unset: { wakeFailureCode: '' },
          },
          { runValidators: true },
        )
        .exec();
      if (result.matchedCount === 1) return true;
      // A fast generation may settle through the terminal host hook before the
      // producer saves its queue acknowledgement. Do not regress that terminal state.
      return (
        (await model().exists({
          ...owner(input.scope),
          id: input.id,
          'wakeOccurrence.id': input.occurrenceId,
          'wakeOccurrence.queuedTurnId': input.queuedTurnId,
          'wakeOccurrence.phase': { $in: ['completed', 'failed'] },
        })) !== null
      );
    },
    recordTodoWakeProgress: async (input) => {
      if (
        !validDate(input.now) ||
        !/^[a-f0-9]{64}$/.test(input.occurrenceId) ||
        !input.queuedTurnId.trim() ||
        !['admitted', 'waiting', 'completed', 'failed'].includes(input.phase) ||
        (input.phase === 'failed' && !/^[A-Z0-9_]{1,96}$/.test(input.failureCode ?? ''))
      )
        throw new Error('TODO_WAKE_PROGRESS_INVALID');
      let status = 'running';
      if (input.phase === 'completed') status = 'completed';
      else if (input.phase === 'failed') status = 'needs_attention';
      else if (input.phase === 'waiting') status = 'waiting';
      const result = await model()
        .updateOne(
          {
            ...owner(input.scope),
            id: input.id,
            status: { $in: ['running', 'waiting'] },
            'wakeOccurrence.id': input.occurrenceId,
            'wakeOccurrence.queuedTurnId': input.queuedTurnId,
            'wakeOccurrence.phase': { $in: ['queued', 'admitted', 'waiting'] },
          },
          {
            $set: {
              status,
              'wakeOccurrence.phase': input.phase,
              ...(input.failureCode !== undefined && {
                'wakeOccurrence.failureCode': input.failureCode,
              }),
              ...(input.phase === 'completed' && { completedAt: input.now }),
            },
            $inc: { __v: 1 },
            $unset: { wakeFailureCode: '' },
          },
          { runValidators: true },
        )
        .exec();
      return result.matchedCount === 1;
    },
  };
}
