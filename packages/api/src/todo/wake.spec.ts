import type { TodoWakeScope, TodoWakeSnapshot, TodoWakeSource } from './wake';
import { AgentTriggerDeliveryDeferredError } from '../agents/triggers/engine';
import { createAgentTriggerExecutionHost } from '../agents/triggers/host';
import { prepareAgentTriggerDelivery } from '../agents/triggers/delivery';
import { createTodoWakeDispatchGuard, prepareTodoWake } from './wake';

const scope: TodoWakeScope = { id: 'todo-1', userId: 'user-1', tenantId: 'tenant-1' };
const dueAt = Date.parse('2026-10-08T07:00:00Z');
const ingress = { requestId: 'request-1', receivedAt: dueAt - 1000 };
function snapshot(changes: Partial<TodoWakeSnapshot> = {}): TodoWakeSnapshot {
  return {
    id: scope.id,
    user: scope.userId,
    tenantId: scope.tenantId,
    revision: 2,
    agentId: 'agent-1',
    title: 'Prepare meeting',
    purpose: 'Prepare the referenced maintenance meeting material',
    source: { kind: 'meeting', reference: 'meeting-1', instruction: 'Read the agenda' },
    contextRefs: ['notebook:note-1'],
    action: 'prepare_content',
    wakeMode: 'time',
    status: 'pending',
    nextWakeAt: new Date(dueAt),
    timezone: 'Asia/Singapore',
    ...changes,
  };
}

/** Controlled persistence boundary only; production must provide a cross-replica edit fence. */
function harness(
  authorizeWork?: (
    scope: TodoWakeScope,
    work: NonNullable<TodoWakeSnapshot['work']>,
  ) => Promise<boolean>,
) {
  let current: TodoWakeSnapshot | null = snapshot();
  let now = dueAt;
  const reads: TodoWakeScope[] = [];
  const requests: RequestInit[] = [];
  const principals: string[] = [];
  const fetcher = jest.fn(async (_url: string | URL, init?: RequestInit) => {
    if (init) requests.push(init);
    return new Response(
      JSON.stringify({ status: 'started', conversationId: 'conversation-1', streamId: 'stream-1' }),
      { status: 200 },
    );
  });
  const host = createAgentTriggerExecutionHost({
    getBaseUrl: () => 'http://localhost:3080',
    mintToken: (principal) => {
      principals.push(principal.userId);
      return 'synthetic-unit-test-token';
    },
    fetch: fetcher,
  });
  const source: TodoWakeSource = {
    withCurrentTodo: async (requested, consume) => {
      reads.push(requested);
      return consume(current);
    },
  };
  const dispatch = createTodoWakeDispatchGuard({
    source,
    dispatch: host.dispatch,
    now: () => new Date(now),
    authorizeWork,
  });
  return {
    dispatch,
    source,
    fetcher,
    requests,
    principals,
    reads,
    setCurrent: (value: TodoWakeSnapshot | null) => {
      current = value;
    },
    setNow: (value: number) => {
      now = value;
    },
  };
}

it('prepares a delayed durable occurrence with exact principal, agent, purpose and source context', () => {
  const todo = snapshot();
  const prepared = prepareTodoWake(todo, scope, ingress);
  expect(prepared.availableAt).toEqual(todo.nextWakeAt);
  expect(prepared.envelope.principal).toEqual({ userId: scope.userId, tenantId: scope.tenantId });
  expect(prepared.envelope.target.agentId).toBe(todo.agentId);
  expect(prepared.envelope.event).toMatchObject({
    id: prepared.envelope.deliveryId,
    occurredAt: dueAt,
    type: 'todo.wake.time',
    source: { id: todo.id, type: 'todo' },
  });
  expect(JSON.parse(prepared.envelope.input)).toEqual({
    todoId: todo.id,
    revision: 2,
    dueAt,
    purpose: todo.purpose,
    action: todo.action,
    source: todo.source,
    contextRefs: todo.contextRefs,
  });
  expect(prepared).not.toHaveProperty('completed');
});

it('reuses occurrence key and fingerprint on ingress retries but not on revision or time changes', () => {
  const first = prepareTodoWake(snapshot(), scope, ingress);
  const retry = prepareTodoWake(snapshot(), scope, {
    requestId: 'retry-2',
    receivedAt: dueAt + 100,
  });
  expect(retry.deliveryKey).toBe(first.deliveryKey);
  expect(retry.fingerprint).toBe(first.fingerprint);
  for (const changes of [{ revision: 3 }, { nextWakeAt: new Date(dueAt + 1000) }]) {
    expect(prepareTodoWake(snapshot(changes), scope, ingress).deliveryKey).not.toBe(
      first.deliveryKey,
    );
  }
});

it.each<Partial<TodoWakeSnapshot>>([
  { agentId: undefined },
  { agentId: '' },
  { tenantId: undefined },
  { tenantId: 'other' },
  { user: 'other' },
  { id: 'other' },
  { revision: -1 },
  { revision: NaN },
  { purpose: '' },
  { source: { kind: 'instruction', reference: '', instruction: 'Read' } },
  { nextWakeAt: undefined },
  { nextWakeAt: new Date(NaN) },
  { wakeMode: 'event' },
  { timezone: 'invalid/zone' },
  { contextRefs: [''] },
  { action: 'external_action' },
  { action: 'resume_work' },
  { work: { groupId: 'group-1', subtaskId: 'subtask-1' } },
])('rejects invalid or unsupported source bindings without guessing: %j', (changes) => {
  expect(() => prepareTodoWake(snapshot(changes), scope, ingress)).toThrow();
});

it('fails closed when a stored reminder requests notification without a delivery path', () => {
  expect(() => prepareTodoWake(snapshot({ action: 'notify_user' }), scope, ingress)).toThrow(
    'TODO_WAKE_NOTIFICATION_PATH_UNAVAILABLE',
  );
});

it.each(['id', 'userId', 'tenantId'] as const)('rejects a missing trusted scope %s', (field) => {
  expect(() => prepareTodoWake(snapshot(), { ...scope, [field]: '' }, ingress)).toThrow();
});

it('carries exact official work IDs without replacing them with Todo IDs', () => {
  const work = {
    groupId: 'group-1',
    taskId: 'task-1',
    subtaskId: 'subtask-1',
    workOrderId: 'wo-1',
  };
  const prepared = prepareTodoWake(snapshot({ action: 'resume_work', work }), scope, ingress);
  expect(JSON.parse(prepared.envelope.input).work).toEqual(work);
});

it('blocks a work-linked wake when current Group authority has no verifier', async () => {
  const h = harness();
  const work = { groupId: 'group-1', taskId: 'task-1' };
  const queued = prepareTodoWake(snapshot({ action: 'resume_work', work }), scope, ingress);
  h.setCurrent(snapshot({ action: 'resume_work', work }));

  await expect(h.dispatch(queued.envelope)).rejects.toMatchObject({
    code: 'TODO_WAKE_WORK_AUTHORITY_UNAVAILABLE',
    retryable: false,
  });
  expect(h.principals).toEqual([]);
  expect(h.fetcher).not.toHaveBeenCalled();
});

it('requires current Group authority for the exact work reference before host admission', async () => {
  const authorizeWork = jest.fn(async () => true);
  const h = harness(authorizeWork);
  const work = { groupId: 'group-1', taskId: 'task-1', workOrderId: 'order-1' };
  const queued = prepareTodoWake(snapshot({ action: 'resume_work', work }), scope, ingress);
  h.setCurrent(snapshot({ action: 'resume_work', work }));

  await expect(h.dispatch(queued.envelope)).resolves.toMatchObject({ status: 'started' });
  expect(authorizeWork).toHaveBeenCalledWith(scope, work);
  expect(h.fetcher).toHaveBeenCalledTimes(1);

  authorizeWork.mockResolvedValueOnce(false);
  await expect(h.dispatch(queued.envelope)).rejects.toMatchObject({
    code: 'TODO_WAKE_WORK_DENIED',
    retryable: false,
  });
  expect(h.fetcher).toHaveBeenCalledTimes(1);

  const unavailable = new Error('AUTHORITY_UNAVAILABLE');
  authorizeWork.mockRejectedValueOnce(unavailable);
  await expect(h.dispatch(queued.envelope)).rejects.toBe(unavailable);
  expect(h.fetcher).toHaveBeenCalledTimes(1);
});

it.each<Partial<TodoWakeSnapshot> | null>([
  null,
  { status: 'cancelled' },
  { status: 'completed' },
  { status: 'running' },
  { status: 'needs_attention' },
  { revision: 3 },
  { nextWakeAt: new Date(dueAt + 10000) },
  { agentId: 'agent-2' },
  { user: 'other' },
  { tenantId: 'other' },
  { purpose: 'Changed without revision bump' },
  { contextRefs: ['notebook:other'] },
])('blocks retired or changed sources before token mint or dispatch: %j', async (changes) => {
  const h = harness();
  const queued = prepareTodoWake(snapshot(), scope, ingress);
  h.setCurrent(changes === null ? null : snapshot(changes));
  await expect(h.dispatch(queued.envelope)).rejects.toMatchObject({
    retryable: false,
    certainty: 'definite',
  });
  expect(h.reads).toEqual([scope]);
  expect(h.principals).toEqual([]);
  expect(h.fetcher).not.toHaveBeenCalled();
});

it('defers early deliveries without consuming an attempt and admits the same occurrence when due', async () => {
  const h = harness();
  const prepared = prepareTodoWake(snapshot(), scope, ingress);
  h.setNow(dueAt - 1);
  await expect(h.dispatch(prepared.envelope)).rejects.toBeInstanceOf(
    AgentTriggerDeliveryDeferredError,
  );
  expect(h.fetcher).not.toHaveBeenCalled();
  h.setNow(dueAt);
  await expect(h.dispatch(prepared.envelope)).resolves.toMatchObject({ status: 'started' });
  expect(h.principals).toEqual([scope.userId]);
});

it('keeps host authorization and stable admission identity on repeated occurrence delivery', async () => {
  const h = harness();
  const first = prepareTodoWake(snapshot(), scope, ingress);
  const retry = prepareTodoWake(snapshot(), scope, { requestId: 'retry', receivedAt: dueAt });
  await h.dispatch(first.envelope);
  await h.dispatch(retry.envelope);
  const bodies = h.requests.map((init) => JSON.parse(String(init.body)));
  expect(bodies.map((body) => body.clientRequestId)).toEqual([
    first.deliveryKey,
    first.deliveryKey,
  ]);
  expect(bodies[0].agentTrigger.metadata.todoId).toBe(scope.id);
  h.fetcher.mockImplementationOnce(async () => new Response('{"error":"denied"}', { status: 403 }));
  await expect(h.dispatch(first.envelope)).rejects.toMatchObject({ status: 403, retryable: false });
});

it('preserves source-read failure rather than admitting the queued snapshot', async () => {
  const h = harness();
  const failure = new Error('source unavailable');
  jest.spyOn(h.source, 'withCurrentTodo').mockRejectedValueOnce(failure);
  await expect(h.dispatch(prepareTodoWake(snapshot(), scope, ingress).envelope)).rejects.toBe(
    failure,
  );
  expect(h.fetcher).not.toHaveBeenCalled();
});

it('preserves transport failure and revalidates source again before a retry', async () => {
  const h = harness();
  const envelope = prepareTodoWake(snapshot(), scope, ingress).envelope;
  h.fetcher.mockRejectedValueOnce(new Error('connection lost'));
  await expect(h.dispatch(envelope)).rejects.toMatchObject({
    code: 'NETWORK_ERROR',
    certainty: 'ambiguous',
  });
  h.setCurrent(snapshot({ status: 'cancelled', revision: 3 }));
  await expect(h.dispatch(envelope)).rejects.toMatchObject({ code: 'TODO_WAKE_INACTIVE' });
  expect(h.fetcher).toHaveBeenCalledTimes(1);
});

it('blocks an aborted delivery after source read and before host admission', async () => {
  const h = harness();
  const controller = new AbortController();
  controller.abort(new Error('worker stopped'));
  await expect(
    h.dispatch(prepareTodoWake(snapshot(), scope, ingress).envelope, { signal: controller.signal }),
  ).rejects.toBeInstanceOf(AgentTriggerDeliveryDeferredError);
  expect(h.fetcher).not.toHaveBeenCalled();
});

it('rejects tampered queued context even when the occurrence key is unchanged', async () => {
  const h = harness();
  const prepared = prepareTodoWake(snapshot(), scope, ingress);
  const tampered = { ...prepared.envelope, input: 'Use a different purpose' };
  expect(prepareAgentTriggerDelivery(tampered).deliveryKey).toBe(prepared.deliveryKey);
  await expect(h.dispatch(tampered)).rejects.toMatchObject({ code: 'TODO_WAKE_STALE' });
  expect(h.fetcher).not.toHaveBeenCalled();
});

it('reads cancellation committed while the source acquisition is waiting', async () => {
  const h = harness();
  let release: (() => void) | undefined;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const read = h.source.withCurrentTodo;
  h.source.withCurrentTodo = async (requested, consume) => {
    await waiting;
    return read(requested, consume);
  };
  const attempt = h.dispatch(prepareTodoWake(snapshot(), scope, ingress).envelope);
  h.setCurrent(snapshot({ status: 'cancelled', revision: 3 }));
  release?.();
  await expect(attempt).rejects.toMatchObject({ code: 'TODO_WAKE_INACTIVE' });
  expect(h.fetcher).not.toHaveBeenCalled();
});

it('rejects an invalid clock rather than treating the delivery as due', async () => {
  const h = harness();
  h.setNow(NaN);
  await expect(
    h.dispatch(prepareTodoWake(snapshot(), scope, ingress).envelope),
  ).rejects.toMatchObject({ code: 'TODO_WAKE_CLOCK' });
  expect(h.fetcher).not.toHaveBeenCalled();
});

it('rejects unsupported Todo event contracts but preserves other trigger sources', async () => {
  const h = harness();
  const envelope = prepareTodoWake(snapshot(), scope, ingress).envelope;
  await expect(
    h.dispatch({ ...envelope, event: { ...envelope.event, type: 'todo.wake.event' } }),
  ).rejects.toMatchObject({ code: 'TODO_WAKE_ENVELOPE' });
  expect(h.fetcher).not.toHaveBeenCalled();
  const schedule = {
    ...envelope,
    event: { ...envelope.event, source: { id: 'schedule-1', type: 'schedule' } },
  };
  await expect(h.dispatch(schedule)).resolves.toMatchObject({ status: 'started' });
  expect(h.reads).toEqual([]);
});
