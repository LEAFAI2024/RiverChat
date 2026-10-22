import { createHash } from 'node:crypto';
import type { ITodo } from '@librechat/data-schemas';
import type { AgentTriggerDeliveryEngineDeps } from '../agents/triggers/engine';
import type { PreparedAgentTriggerDelivery } from '../agents/triggers/delivery';
import { createAgentTriggerEnvelope, parseAgentTriggerEnvelope } from '../agents/triggers/envelope';
import { AgentTriggerDeliveryDeferredError } from '../agents/triggers/engine';
import { prepareAgentTriggerDelivery } from '../agents/triggers/delivery';
import { AgentTriggerExecutionError } from '../agents/triggers/host';

export interface TodoWakeScope {
  id: string;
  userId: string;
  tenantId: string;
}

export type TodoWakeSnapshot = Omit<ITodo, 'user'> & {
  user: string;
  revision: number;
};

/** Integration must serialize Todo edits/deletion against dispatch admission across replicas.
 * A plain read followed by a callback does not satisfy this contract. The callback must run
 * exactly once, with the current scoped source or null, and its rejection must propagate. */
export interface TodoWakeSource {
  withCurrentTodo: <T>(
    scope: TodoWakeScope,
    consume: (todo: TodoWakeSnapshot | null) => Promise<T>,
  ) => Promise<T>;
}

function reject(code: string): never {
  throw new AgentTriggerExecutionError(code, {
    mode: 'fire',
    certainty: 'definite',
    retryable: false,
    code,
  });
}

function requireText(value: string | undefined, field: string): asserts value is string {
  if (typeof value !== 'string' || !value.trim()) reject(`TODO_WAKE_MISSING_${field}`);
}

/** Creates a delayed durable delivery, not an execution or Todo completion receipt.
 * Only a worker using createTodoWakeDispatchGuard may admit this source. */
export function prepareTodoWake(
  todo: TodoWakeSnapshot,
  scope: TodoWakeScope,
  ingress: { requestId: string; receivedAt: number },
): PreparedAgentTriggerDelivery {
  requireText(scope.id, 'ID');
  requireText(scope.userId, 'USER');
  requireText(scope.tenantId, 'TENANT');
  if (todo.id !== scope.id || todo.user !== scope.userId || todo.tenantId !== scope.tenantId) {
    reject('TODO_WAKE_SCOPE_MISMATCH');
  }
  if (todo.action === 'notify_user') {
    reject('TODO_WAKE_NOTIFICATION_PATH_UNAVAILABLE');
  }
  requireText(todo.agentId, 'AGENT');
  if (!Number.isSafeInteger(todo.revision) || todo.revision < 0) reject('TODO_WAKE_REVISION');
  if (todo.status !== 'pending' && todo.status !== 'waiting') reject('TODO_WAKE_INACTIVE');
  if (todo.wakeMode !== 'time') reject('TODO_WAKE_NOT_TIMED');
  const dueAt = todo.nextWakeAt?.getTime();
  if (dueAt == null || !Number.isSafeInteger(dueAt) || dueAt < 0) reject('TODO_WAKE_TIME');
  requireText(todo.purpose, 'PURPOSE');
  requireText(todo.source?.reference, 'SOURCE');
  requireText(todo.source?.instruction, 'INSTRUCTION');
  requireText(todo.timezone, 'TIMEZONE');
  try {
    new Intl.DateTimeFormat('en', { timeZone: todo.timezone });
  } catch {
    reject('TODO_WAKE_TIMEZONE');
  }
  if (todo.action !== 'resume_work' && todo.action !== 'prepare_content') {
    reject('TODO_WAKE_ACTION_UNSUPPORTED');
  }
  if (todo.action === 'resume_work' || todo.source.kind === 'work' || todo.work != null) {
    requireText(todo.work?.groupId, 'GROUP');
    if (!todo.work?.taskId?.trim() && !todo.work?.workOrderId?.trim()) reject('TODO_WAKE_WORK');
    if (todo.work?.subtaskId != null) requireText(todo.work.taskId, 'PARENT_TASK');
  }
  if (todo.contextRefs?.some((ref) => typeof ref !== 'string' || !ref.trim())) {
    reject('TODO_WAKE_CONTEXT');
  }
  const occurrenceId = `todo_wake_${createHash('sha256')
    .update(JSON.stringify([scope.tenantId, scope.userId, scope.id, todo.revision, dueAt]))
    .digest('hex')}`;
  const context = {
    todoId: todo.id,
    revision: todo.revision,
    dueAt,
    action: todo.action,
    purpose: todo.purpose,
    source: { ...todo.source },
    ...(todo.work != null && { work: { ...todo.work } }),
    ...(todo.contextRefs != null && { contextRefs: [...todo.contextRefs] }),
  };
  return prepareAgentTriggerDelivery(
    createAgentTriggerEnvelope({
      ...ingress,
      deliveryId: occurrenceId,
      mode: 'fire',
      principal: { id: scope.userId, tenantId: scope.tenantId },
      target: { agentId: todo.agentId },
      event: {
        id: occurrenceId,
        type: 'todo.wake.time',
        occurredAt: dueAt,
        source: { id: todo.id, type: 'todo' },
      },
      run: { timezone: todo.timezone, metadata: context },
      input: JSON.stringify(context),
    }),
    { availableAt: new Date(dueAt) },
  );
}

/** Wrap the durable engine's existing authorized dispatch; never replace host authorization.
 * Stale deliveries fail permanently; early deliveries defer without consuming retry budget.
 * No caller-supplied payload is trusted instead of the fenced current Todo. */
export function createTodoWakeDispatchGuard(deps: {
  source: TodoWakeSource;
  dispatch: AgentTriggerDeliveryEngineDeps['dispatch'];
  now: () => Date;
  authorizeWork?: (
    scope: TodoWakeScope,
    work: NonNullable<TodoWakeSnapshot['work']>,
  ) => Promise<boolean>;
}): AgentTriggerDeliveryEngineDeps['dispatch'] {
  return async (value, options) => {
    const envelope = parseAgentTriggerEnvelope(value);
    if (envelope.event.source.type !== 'todo') return deps.dispatch(envelope, options);
    if (envelope.mode !== 'fire' || envelope.event.type !== 'todo.wake.time') {
      reject('TODO_WAKE_ENVELOPE');
    }
    requireText(envelope.principal.tenantId, 'TENANT');
    const scope: TodoWakeScope = {
      id: envelope.event.source.id,
      userId: envelope.principal.userId,
      tenantId: envelope.principal.tenantId,
    };
    return deps.source.withCurrentTodo(scope, async (todo) => {
      if (!todo) reject('TODO_WAKE_NOT_FOUND');
      const current = prepareTodoWake(todo, scope, {
        requestId: envelope.requestId,
        receivedAt: envelope.receivedAt,
      });
      const queued = prepareAgentTriggerDelivery(envelope, { availableAt: current.availableAt });
      if (
        queued.deliveryKey !== current.deliveryKey ||
        queued.fingerprint !== current.fingerprint
      ) {
        reject('TODO_WAKE_STALE');
      }
      if (todo.work != null) {
        if (!deps.authorizeWork) reject('TODO_WAKE_WORK_AUTHORITY_UNAVAILABLE');
        if ((await deps.authorizeWork(scope, todo.work)) !== true) {
          reject('TODO_WAKE_WORK_DENIED');
        }
      }
      const now = deps.now().getTime();
      if (!Number.isSafeInteger(now) || now < 0) reject('TODO_WAKE_CLOCK');
      if (now < current.availableAt.getTime()) {
        throw new AgentTriggerDeliveryDeferredError('To-Do wake is not due yet');
      }
      if (options?.signal?.aborted) {
        throw new AgentTriggerDeliveryDeferredError('To-Do wake was aborted before dispatch');
      }
      return deps.dispatch(current.envelope, options);
    });
  };
}
