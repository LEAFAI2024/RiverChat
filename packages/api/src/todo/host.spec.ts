import {
  tenantStorage,
  getTenantId,
  getNativeDataScope,
  getNativeTenantId,
} from '@librechat/data-schemas';
import type { TodoWakeRecord } from '@librechat/data-schemas';
import type { TerminalHostActionHandler } from '../stream/GenerationJobManager';
import type { TodoWakeHostDependencies } from './host';
import { createTodoExecutionRuntime } from './runtime';
import { createTodoWakeHost } from './host';

jest.mock('./runtime', () => ({ createTodoExecutionRuntime: jest.fn() }));
const createRuntime = jest.mocked(createTodoExecutionRuntime);

function setup(enabled = true) {
  const runtime = {
    initialize: jest.fn(async () => enabled),
    stop: jest.fn(async () => undefined),
    notify: jest.fn(),
  };
  createRuntime.mockReturnValue(runtime);
  const terminal = jest.fn(async () => undefined);
  const registerShutdown = jest.fn();
  const subscribe = jest.fn(() => jest.fn());
  const role = jest.fn();
  const agent = jest.fn();
  const view = jest.fn();
  const report = jest.fn();
  const deps = {
    store: { recordTodoWakeTerminal: terminal },
    workspaceStore: {},
    namespaceAuthority: {},
    getRoleByName: role,
    getAgentResourceId: agent,
    isPrincipalActive: jest.fn(),
    loadConfig: jest.fn(async () => ({ config: {} })),
    canViewAgent: view,
    resolveLeafAuthority: jest.fn(),
    queueDependencies: jest.fn(),
    getQueuedTurn: jest.fn(),
    getGeneration: jest.fn(),
    onGenerationSettled: subscribe,
    registerShutdown,
    reportFailure: report,
  } as unknown as TodoWakeHostDependencies;
  return {
    host: createTodoWakeHost(deps),
    runtime,
    terminal,
    registerShutdown,
    subscribe,
    role,
    agent,
    view,
    report,
  };
}
beforeEach(() => jest.clearAllMocks());

it('does not advertise readiness when the producer is disabled', async () => {
  const { host, registerShutdown } = setup(false);
  await host.initializeTodoWake();
  expect(host.isTodoWakeReady()).toBe(false);
  expect(registerShutdown).not.toHaveBeenCalled();
});

it('registers one producer and clears readiness before shutdown drains it', async () => {
  const { host, runtime, registerShutdown, subscribe } = setup();
  await host.initializeTodoWake();
  await host.initializeTodoWake();
  expect(createRuntime).toHaveBeenCalledTimes(1);
  expect(host.isTodoWakeReady()).toBe(true);
  runtime.stop.mockImplementationOnce(async () => {
    expect(host.isTodoWakeReady()).toBe(false);
  });
  await registerShutdown.mock.calls[0][0]();
  expect(runtime.stop).toHaveBeenCalledTimes(1);
  expect(subscribe.mock.results[0].value).toHaveBeenCalledTimes(1);
});

it('keeps native content scope independent of identity tenancy', async () => {
  const { host } = setup();
  await host.initializeTodoWake();
  const deps = createRuntime.mock.calls[0][0];
  const user = {
    id: 'owner',
    tenantId: 'identity',
    provider: 'leaf',
    role: 'USER',
    createdAt: '2026-10-26T00:00:00Z',
  };
  const todo: TodoWakeRecord = {
    id: 'todo',
    scanCursor: 'cursor',
    revision: 0,
    scope: { userId: 'owner' },
    instruction: 'Say hello',
    dueAt: new Date(),
    execution: { channel: 'chat' },
  };
  await deps.runNative(user, todo, async () => {
    expect(getTenantId()).toBe('identity');
    expect(getNativeDataScope()).toEqual({ kind: 'absent' });
    expect(getNativeTenantId()).toBeUndefined();
  });
});

const job = {
  agentEventDeliveryKey: 'delivery',
  status: 'complete',
  userId: 'owner',
  tenantId: 'identity',
  conversationId: 'work-window',
  createdAt: 1234,
};
type Job = Parameters<TerminalHostActionHandler>[1];

it('propagates failed completion writes to the durable terminal host outbox', async () => {
  const { host, terminal } = setup();
  const failure = new Error('database unavailable');
  terminal.mockRejectedValueOnce(failure);
  const existing = jest.fn(async () => undefined);
  await expect(
    host.withTodoWakeTerminal(existing)('generation-1', job as Job, [], []),
  ).rejects.toBe(failure);
  expect(existing).toHaveBeenCalledTimes(1);
  expect(terminal).toHaveBeenCalledWith(
    expect.objectContaining({
      streamId: 'generation-1',
      generationCreatedAt: 1234,
      identityTenantId: 'identity',
      deliveryKey: 'delivery',
      status: 'complete',
    }),
  );
});

it('does not write completion before the existing terminal handler succeeds', async () => {
  const { host, terminal } = setup();
  const failure = new Error('existing settlement failed');
  await expect(
    host.withTodoWakeTerminal(async () => {
      throw failure;
    })('g', job as Job, [], []),
  ).rejects.toBe(failure);
  expect(terminal).not.toHaveBeenCalled();
});

it('settles an ordinary queued turn without requiring event-actor provenance', async () => {
  const { host, terminal } = setup();
  await host.recordTodoWakeTerminal(
    'g',
    {
      ...job,
      agentEventDeliveryKey: undefined,
      queuedTurnDeliveryKey: 'queued-delivery',
    } as Job,
    [],
    [],
  );
  expect(terminal).toHaveBeenCalledWith(
    expect.objectContaining({ deliveryKey: 'queued-delivery' }),
  );
});

it('rejects a nonterminal status and ignores a job with no delivery provenance', async () => {
  const { host, terminal } = setup();
  await expect(
    host.recordTodoWakeTerminal('g', { ...job, status: 'running' } as Job, [], []),
  ).rejects.toThrow('TODO_WAKE_TERMINAL_STATUS_INVALID');
  await host.recordTodoWakeTerminal(
    'g',
    { ...job, agentEventDeliveryKey: undefined } as Job,
    [],
    [],
  );
  expect(terminal).not.toHaveBeenCalled();
});

it('checks Agent use and visibility in identity scope without exposing raw errors', async () => {
  const { host, role, agent, view, report } = setup();
  await host.initializeTodoWake();
  const deps = createRuntime.mock.calls[0][0];
  const user = {
    id: 'owner',
    tenantId: 'identity',
    role: 'USER',
    provider: 'leaf',
    createdAt: '2026-10-26T00:00:00Z',
  };
  role.mockImplementation(async () => {
    expect(getTenantId()).toBe('identity');
    return { permissions: { AGENTS: { USE: true } } };
  });
  agent.mockResolvedValue('resource');
  view.mockResolvedValue(true);
  await tenantStorage.run({ tenantId: 'caller' }, async () => {
    expect(await deps.agentAccess('agent_saved', user)).toBe('ok');
    expect(getTenantId()).toBe('caller');
  });
  expect(view).toHaveBeenCalledWith(user, 'resource');
  role.mockResolvedValue({ permissions: {} });
  expect(await deps.agentAccess('agent_saved', user)).toBe('forbidden');
  deps.reportError(new Error('private provider payload'), 'todo');
  expect(report).toHaveBeenCalledWith({ todoId: 'todo', code: 'TODO_WAKE_FAILED' });
});
