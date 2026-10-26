import type { TodoWakeSnapshot, TodoWakeSource, TodoWakeScope } from '../../todo/wake';
import type { AgentTriggerServiceDeps } from './service';
import { AgentTriggerDeliveryDeferredError } from './engine';
import { createAgentTriggerEnvelope } from './envelope';
import { createAgentTriggerService } from './service';
import { prepareTodoWake } from '../../todo/wake';

const scope: TodoWakeScope = { id: 'todo-1', userId: 'user-1', tenantId: 'tenant-1' };
const dueAt = new Date('2026-10-08T07:00:00Z');

function fixture(): TodoWakeSnapshot {
  return {
    id: scope.id,
    user: scope.userId,
    tenantId: scope.tenantId,
    revision: 2,
    title: 'Review meeting',
    purpose: 'Read the saved agenda',
    source: { kind: 'meeting', reference: 'meeting-1', instruction: 'Read the saved agenda' },
    agentId: 'agent-1',
    action: 'prepare_content',
    status: 'pending',
    wakeMode: 'time',
    nextWakeAt: dueAt,
    timezone: 'Asia/Singapore',
  };
}

function envelope(todo = fixture()) {
  return prepareTodoWake(todo, scope, {
    requestId: 'request-1',
    receivedAt: dueAt.getTime(),
  }).envelope;
}

/** Controlled source boundary for service composition tests, not a production edit fence. */
async function harness(
  extra: AgentTriggerServiceDeps = {},
  bindSource = true,
  authorizeWork?: NonNullable<AgentTriggerServiceDeps['todoWake']>['authorizeWork'],
) {
  const state: { current: TodoWakeSnapshot | null } = { current: fixture() };
  const reads: TodoWakeScope[] = [];
  const fetcher = jest.fn(
    async () =>
      new Response(
        JSON.stringify({
          status: 'started',
          conversationId: 'conversation-1',
          streamId: 'conversation-1',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
  );
  const source: TodoWakeSource = {
    withCurrentTodo: async (requested, consume) => {
      reads.push(requested);
      return consume(state.current);
    },
  };
  const service = createAgentTriggerService({
    fetch: fetcher,
    mintToken: () => 'unit-test-token',
    ...(bindSource ? { todoWake: { source, authorizeWork } } : {}),
    ...extra,
  });
  await service.initialize({ address: { address: '127.0.0.1', family: 'IPv4', port: 4123 } });
  return { service, fetcher, state, reads };
}

describe('registered trigger service To-Do admission composition', () => {
  it('rejects To-Do deliveries without the production source dependency before HTTP', async () => {
    const { service, fetcher } = await harness({}, false);
    await expect(service.dispatch(envelope())).rejects.toMatchObject({
      code: 'TODO_WAKE_SOURCE_UNAVAILABLE',
      retryable: false,
      certainty: 'definite',
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('checks the current scoped source before calling the existing Agent host', async () => {
    const { service, fetcher, reads } = await harness();
    await expect(service.dispatch(envelope())).resolves.toMatchObject({ status: 'started' });
    expect(reads).toEqual([scope]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('blocks a cancellation after enqueue before it reaches the Agent', async () => {
    const { service, fetcher, state } = await harness();
    state.current = { ...fixture(), status: 'cancelled', revision: 3 };
    await expect(service.dispatch(envelope())).rejects.toMatchObject({
      code: 'TODO_WAKE_INACTIVE',
      retryable: false,
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('blocks an occurrence superseded by an edited source', async () => {
    const { service, fetcher, state } = await harness();
    state.current = { ...fixture(), revision: 3 };
    await expect(service.dispatch(envelope())).rejects.toMatchObject({ code: 'TODO_WAKE_STALE' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('blocks a deleted source', async () => {
    const { service, fetcher, state } = await harness();
    state.current = null;
    await expect(service.dispatch(envelope())).rejects.toMatchObject({
      code: 'TODO_WAKE_NOT_FOUND',
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('defers an early delivery without calling the host', async () => {
    const { service, fetcher, state } = await harness();
    const future = { ...fixture(), nextWakeAt: new Date('2099-01-01T00:00:00Z') };
    state.current = future;
    await expect(service.dispatch(envelope(future))).rejects.toBeInstanceOf(
      AgentTriggerDeliveryDeferredError,
    );
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('keeps the principal deletion fence ahead of the source and host', async () => {
    const { service, fetcher, reads } = await harness({ isPrincipalActive: async () => false });
    await expect(service.dispatch(envelope())).rejects.toThrow();
    expect(reads).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('does not turn a source outage into execution or absence', async () => {
    const outage = new Error('storage unavailable');
    const { service, fetcher } = await harness({
      todoWake: {
        source: {
          withCurrentTodo: async () => {
            throw outage;
          },
        },
      },
    });
    await expect(service.dispatch(envelope())).rejects.toBe(outage);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('does not map old notification-only records into Agent work', async () => {
    const { service, fetcher, state } = await harness();
    state.current = { ...fixture(), action: 'notify_user' };
    await expect(service.dispatch(envelope())).rejects.toMatchObject({
      code: 'TODO_WAKE_NOTIFICATION_PATH_UNAVAILABLE',
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('requires a work authority verifier for a work-linked occurrence', async () => {
    const { service, fetcher, state } = await harness();
    const linked = { ...fixture(), work: { groupId: 'group-1', taskId: 'task-1' } };
    state.current = linked;
    await expect(service.dispatch(envelope(linked))).rejects.toMatchObject({
      code: 'TODO_WAKE_WORK_AUTHORITY_UNAVAILABLE',
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('passes the configured work verifier through the registered service guard', async () => {
    const verify = jest.fn(async () => false);
    const { service, fetcher, state } = await harness({}, true, verify);
    const linked = { ...fixture(), work: { groupId: 'group-1', taskId: 'task-1' } };
    state.current = linked;
    await expect(service.dispatch(envelope(linked))).rejects.toMatchObject({
      code: 'TODO_WAKE_WORK_DENIED',
    });
    expect(verify).toHaveBeenCalledWith(scope, linked.work);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('leaves non-To-Do sources on their existing host path', async () => {
    const { service, fetcher, reads } = await harness({}, false);
    const webhook = createAgentTriggerEnvelope({
      mode: 'fire',
      requestId: 'webhook-request',
      deliveryId: 'webhook-1',
      receivedAt: 20,
      principal: { id: scope.userId, tenantId: scope.tenantId },
      target: { agentId: 'agent-1' },
      event: {
        id: 'event-1',
        type: 'resource.ready',
        occurredAt: 10,
        source: { id: 'source-1', type: 'webhook' },
      },
      input: 'Handle the ready resource',
    });
    await expect(service.dispatch(webhook)).resolves.toMatchObject({ status: 'started' });
    expect(reads).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
