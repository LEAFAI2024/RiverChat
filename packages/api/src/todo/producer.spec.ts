import type { TodoWakeMethods, TodoWakeRecord, TodoWakeOccurrence } from '@librechat/data-schemas';
import type { TodoWakeProducerDependencies } from './producer';
import { createTodoWakeProducer } from './producer';

const now = new Date('2026-10-08T08:00:00Z');
function source(number: number, reserved = false): TodoWakeRecord {
  const occurrence: TodoWakeOccurrence = {
    id: 'a'.repeat(64),
    sourceRevision: 0,
    dueAt: now,
    phase: 'reserved',
    conversationId: 'work-window',
    agentId: 'agent-1',
    descriptionRevision: 1,
    parentMessageId: 'response-1',
    clientRequestId: 'todo-wake:stable-key',
  };
  return {
    id: `todo-${number}`,
    scanCursor: number.toString(16).padStart(24, '0'),
    scope: { userId: 'owner-1', tenantId: 'tenant-1' },
    revision: 0,
    instruction: 'Review the saved work',
    dueAt: now,
    execution: { channel: 'chat' },
    ...(reserved && { occurrence }),
  };
}

function setup(rows: TodoWakeRecord[]) {
  const store: TodoWakeMethods = {
    recordTodoWakeTerminal: jest.fn(async () => undefined),
    recordTodoWakeFailure: jest.fn(async () => true),
    getTodoWakePrincipal: jest.fn(async () => null),
    recordTodoWakeProgress: jest.fn(async () => true),
    listDueTodoWakes: jest.fn(async (_now, limit, after) =>
      rows.filter((row) => after === undefined || row.scanCursor > after).slice(0, limit),
    ),
    reserveTodoWake: jest.fn(async (input) => ({
      ...source(1, true),
      id: input.id,
      scope: input.scope,
    })),
    recordTodoWakeQueue: jest.fn(async () => true),
  };
  const deps: TodoWakeProducerDependencies = {
    store,
    now: () => now,
    config: { batchSize: 1, pollIntervalMs: 5000 },
    enumerate: async (operation) => operation(),
    runScoped: async (_todo, operation) => operation(),
    isPrincipalActive: jest.fn(async () => true),
    resolveDestination: jest.fn(async () => ({
      destination: 'master' as const,
      reason: 'unassigned' as const,
      window: {
        conversationId: 'work-window',
        title: 'Master',
        description: '',
        descriptionRevision: 1,
        isMaster: true,
        agentId: 'agent-1',
        lastResponseMessageId: 'response-1',
      },
    })),
    publish: jest.fn(async () => ({ queuedTurnId: 'queue-1' })),
    reportError: jest.fn(),
  };
  return { deps, store, producer: createTodoWakeProducer(deps) };
}

it('publishes an occurrence only after source reservation', async () => {
  const { producer, deps, store } = setup([source(1)]);
  expect(await producer.runTick()).toEqual({ scanned: 1, published: 1, failures: 0 });
  expect(store.reserveTodoWake).toHaveBeenCalledTimes(1);
  expect(deps.publish).toHaveBeenCalledWith(
    expect.objectContaining({
      occurrence: expect.objectContaining({ clientRequestId: 'todo-wake:stable-key' }),
    }),
    expect.any(AbortSignal),
  );
  expect(store.recordTodoWakeQueue).toHaveBeenCalledWith(
    expect.objectContaining({
      occurrenceId: 'a'.repeat(64),
      queuedTurnId: 'queue-1',
    }),
  );
});

it('recovers a reserved outbox without selecting a new destination or identity', async () => {
  const { producer, deps, store } = setup([source(1, true)]);
  expect((await producer.runTick()).published).toBe(1);
  expect(deps.resolveDestination).not.toHaveBeenCalled();
  expect(store.reserveTodoWake).not.toHaveBeenCalled();
});

it('does not publish when an edit beats the reservation CAS', async () => {
  const { deps, producer, store } = setup([source(1)]);
  jest.mocked(store.reserveTodoWake).mockResolvedValueOnce(null);
  expect((await producer.runTick()).published).toBe(0);
  expect(deps.publish).not.toHaveBeenCalled();
});

it('advances past a failed oldest batch so later due work can execute', async () => {
  const { deps, producer, store } = setup([source(1, true), source(2, true)]);
  jest.mocked(deps.publish).mockRejectedValueOnce(new Error('temporary publication outage'));
  expect(await producer.runTick()).toEqual({ scanned: 1, published: 0, failures: 1 });
  expect(await producer.runTick()).toEqual({ scanned: 1, published: 1, failures: 0 });
  expect(store.listDueTodoWakes).toHaveBeenLastCalledWith(now, 1, source(1).scanCursor);
});

it('retains the exact publication key when receipt storage fails after queue acceptance', async () => {
  const row = source(1, true);
  const first = setup([row]);
  jest
    .mocked(first.store.recordTodoWakeQueue)
    .mockRejectedValueOnce(new Error('receipt store outage'));
  expect((await first.producer.runTick()).failures).toBe(1);
  const restarted = setup([row]);
  expect((await restarted.producer.runTick()).published).toBe(1);
  const firstInput = jest.mocked(first.deps.publish).mock.calls[0][0];
  const retryInput = jest.mocked(restarted.deps.publish).mock.calls[0][0];
  expect(retryInput.occurrence.clientRequestId).toBe(firstInput.occurrence.clientRequestId);
  expect(retryInput.occurrence.parentMessageId).toBe(firstInput.occurrence.parentMessageId);
});

it('does not report publication when its receipt is fenced', async () => {
  const { producer, store, deps } = setup([source(1, true)]);
  jest.mocked(store.recordTodoWakeQueue).mockResolvedValueOnce(false);
  expect(await producer.runTick()).toEqual({ scanned: 1, published: 0, failures: 1 });
  expect(deps.reportError).toHaveBeenCalled();
});

it('coalesces concurrent tick callers', async () => {
  const { producer, store } = setup([source(1, true)]);
  const first = producer.runTick();
  const second = producer.runTick();
  expect(first).toBe(second);
  await first;
  expect(store.listDueTodoWakes).toHaveBeenCalledTimes(1);
});

it('does not publish after shutdown wins during destination resolution', async () => {
  const { deps, store } = setup([source(1)]);
  let release: (() => void) | undefined;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const original = deps.resolveDestination;
  deps.resolveDestination = async (todo) => {
    await wait;
    return original(todo);
  };
  const producer = createTodoWakeProducer(deps);
  const run = producer.runTick();
  await Promise.resolve();
  const stop = producer.stop();
  if (!release) throw new Error('Test resolver not ready');
  release();
  await Promise.all([run, stop]);
  expect(store.reserveTodoWake).not.toHaveBeenCalled();
  expect(deps.publish).not.toHaveBeenCalled();
});
