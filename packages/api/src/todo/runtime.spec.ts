import { createLeafNativeScopeResolver } from '../leaf/login/scopeResolution';
import { workspaceConfigSchema } from 'librechat-data-provider';
import type { TodoWakeRecord } from '@librechat/data-schemas';
import type { TodoWakeProducerDependencies } from './producer';
import type { TodoExecutionDependencies } from './runtime';
import { createTodoExecutionRuntime } from './runtime';

let mockProducer: TodoWakeProducerDependencies;
const mockStart = jest.fn(async () => undefined);
const mockStop = jest.fn(async () => undefined);
const mockQueue = {
  enqueue: jest.fn(async () => ({ receipt: { queuedTurnId: 'queue-1' } })),
  replay: jest.fn(),
};
const mockWorkspace = {
  master: jest.fn(async () => ({ agentId: 'master-agent' })),
  resolveWakeTarget: jest.fn(),
};
jest.mock('./producer', () => ({
  createTodoWakeProducer: (deps: TodoWakeProducerDependencies) => {
    mockProducer = deps;
    return { start: mockStart, stop: mockStop, notify: jest.fn() };
  },
}));
jest.mock('../workspace/queue', () => ({ createWorkspaceQueue: () => mockQueue }));
jest.mock('../workspace/service', () => {
  const actual = jest.requireActual('../workspace/service');
  return { ...actual, createWorkspaceService: () => mockWorkspace };
});

const user = {
  id: '507f191e810c19729de860ea',
  tenantId: 'identity-tenant',
  provider: 'leaf',
  idOnTheSource: '51',
  role: 'USER',
  createdAt: '2026-10-01T00:00:00.000Z',
};
function setup() {
  const todo: TodoWakeRecord = {
    id: 'todo-1',
    scanCursor: '507f191e810c19729de860eb',
    scope: { userId: user.id },
    revision: 1,
    instruction: 'Say hello',
    dueAt: new Date('2026-10-08T00:00:00Z'),
    execution: {
      channel: 'chat',
      principalCreatedAt: user.createdAt,
      identityTenantId: user.tenantId,
      leafSessionHash: 'a'.repeat(64),
      masterAgentId: 'master-agent',
    },
    occurrence: {
      id: 'b'.repeat(64),
      sourceRevision: 0,
      dueAt: new Date('2026-10-08T00:00:00Z'),
      phase: 'queued',
      conversationId: '9ca07e2b-c043-4217-b399-8aa91e717209',
      agentId: 'work-agent',
      descriptionRevision: 1,
      parentMessageId: 'last-response',
      clientRequestId: 'todo-wake:key',
      queuedTurnId: 'queue-1',
    },
  };
  const turn = {
    queuedTurnId: 'queue-1',
    conversationId: todo.occurrence!.conversationId,
    agentId: 'work-agent',
    workspaceHandoff: { todo: { id: todo.id, occurrenceId: todo.occurrence!.id } },
    terminalReceipt: { outcome: 'admitted', generationId: 'stream-1', generationCreatedAt: 1234 },
  };
  const deps: TodoExecutionDependencies = {
    store: {
      getTodoWakePrincipal: jest.fn(async () => user),
      recordTodoWakeTerminal: jest.fn(async () => undefined),
      recordTodoWakeFailure: jest.fn(async () => true),
      listDueTodoWakes: jest.fn(),
      reserveTodoWake: jest.fn(),
      recordTodoWakeQueue: jest.fn(),
      recordTodoWakeProgress: jest.fn(async () => true),
    },
    workspaceStore: {} as never,
    getConfig: jest.fn(async () =>
      workspaceConfigSchema.parse({ enabled: true, todoWake: { enabled: true } }),
    ),
    getRoleByName: jest.fn(
      async () => ({ permissions: { LEAF_TODOS: { USE: true, CREATE: true } } }) as never,
    ),
    namespaceAuthority: { resolve: jest.fn(async () => ({ kind: 'absent' as const })) },
    isPrincipalActive: jest.fn(async () => true),
    agentAccess: jest.fn(async () => 'ok'),
    resolveLeafAuthority: jest.fn(async () => ({ leafUserId: '51', readableConversationIds: [] })),
    runSystem: async (operation) => operation(),
    runNative: jest.fn(async (_user, _todo, operation) => operation()),
    queueDependencies: () => ({}) as never,
    getQueuedTurn: jest.fn(async () => turn as never),
    getGeneration: jest.fn(
      async () =>
        ({
          createdAt: 1234,
          status: 'complete',
          metadata: {
            userId: user.id,
            tenantId: user.tenantId,
            conversationId: todo.occurrence!.conversationId,
          },
        }) as never,
    ),
    reportError: jest.fn(),
  };
  return { deps, todo, runtime: createTodoExecutionRuntime(deps) };
}

beforeEach(() => {
  jest.clearAllMocks();
});

it('does not start a disabled wake producer', async () => {
  const { deps, runtime } = setup();
  jest.mocked(deps.getConfig).mockResolvedValue(workspaceConfigSchema.parse({}));
  expect(await runtime.initialize()).toBe(false);
  expect(mockStart).not.toHaveBeenCalled();
});

it('does not replace official work-resource authorization with an Agent or Todo role grant', async () => {
  const { deps, todo, runtime } = setup();
  todo.requiresWorkAuthority = true;
  await runtime.initialize();
  await expect(mockProducer.runScoped(todo, async () => mockQueue.enqueue())).rejects.toThrow(
    'TODO_WAKE_WORK_AUTHORITY_UNAVAILABLE',
  );
  expect(deps.runNative).not.toHaveBeenCalled();
  expect(mockQueue.enqueue).not.toHaveBeenCalled();
  await runtime.stop();
});

it('retains an explicitly absent native namespace and the exact original session', async () => {
  const { deps, todo, runtime } = setup();
  await runtime.initialize();
  await mockProducer.runScoped(todo, async () => undefined);
  expect(deps.runNative).toHaveBeenCalledWith(user, todo, expect.any(Function));
  expect(deps.resolveLeafAuthority).toHaveBeenCalledWith(user.id, 'a'.repeat(64));
  await runtime.stop();
  expect(mockStop).toHaveBeenCalledTimes(1);
});

it('rejects legacy unbound conversation targets instead of waking an arbitrary chat', async () => {
  const { deps, todo, runtime } = setup();
  todo.execution.assignment = {
    conversationId: todo.occurrence!.conversationId,
    descriptionRevision: 1,
  };
  await runtime.initialize();
  await expect(
    mockProducer.runScoped(todo, () => mockProducer.resolveDestination!(todo)),
  ).rejects.toThrow('TODO_SPECIAL_AGENT_BINDING_REQUIRED');
  expect(mockWorkspace.resolveWakeTarget).not.toHaveBeenCalled();
  expect(deps.store.recordTodoWakeFailure).not.toHaveBeenCalled();
  await runtime.stop();
});

it('passes the fixed agent conversation and agent unchanged to wake target admission', async () => {
  const { todo, runtime } = setup();
  todo.execution.assignment = {
    conversationId: todo.occurrence!.conversationId,
    descriptionRevision: 1,
    agentId: 'work-agent',
  };
  await runtime.initialize();
  await mockProducer.runScoped(todo, () => mockProducer.resolveDestination!(todo));
  expect(mockWorkspace.resolveWakeTarget).toHaveBeenCalledWith({
    conversationId: todo.occurrence!.conversationId,
    descriptionRevision: 1,
    agentId: 'work-agent',
  });
  await runtime.stop();
});

it.each(['principal', 'namespace', 'role', 'session'])(
  'blocks publication when current %s authority is invalid',
  async (invalid) => {
    const { deps, todo, runtime } = setup();
    if (invalid === 'principal') todo.execution.principalCreatedAt = '2020-01-01T00:00:00.000Z';
    if (invalid === 'namespace') todo.scope.tenantId = 'other-tenant';
    if (invalid === 'role')
      jest.mocked(deps.getRoleByName).mockResolvedValue({ permissions: {} } as never);
    if (invalid === 'session')
      jest.mocked(deps.resolveLeafAuthority).mockRejectedValue(new Error('session expired'));
    await runtime.initialize();
    await expect(mockProducer.runScoped(todo, async () => mockQueue.enqueue())).rejects.toThrow();
    expect(mockQueue.enqueue).not.toHaveBeenCalled();
    await runtime.stop();
  },
);

it.each(['complete', 'running', 'requires_action', 'error', 'aborted'])(
  'records exact-generation %s evidence without starting another turn',
  async (status) => {
    const { deps, todo, runtime } = setup();
    jest.mocked(deps.getGeneration).mockResolvedValue({
      createdAt: 1234,
      status,
      metadata: {
        userId: user.id,
        tenantId: user.tenantId,
        conversationId: todo.occurrence!.conversationId,
      },
    } as never);
    await runtime.initialize();
    await mockProducer.runScoped(todo, () =>
      mockProducer.inspect!({ ...todo, occurrence: todo.occurrence! }),
    );
    let phase = 'failed';
    if (status === 'complete') phase = 'completed';
    else if (status === 'running') phase = 'admitted';
    else if (status === 'requires_action') phase = 'waiting';
    expect(deps.store.recordTodoWakeProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        phase,
      }),
    );
    expect(mockQueue.enqueue).not.toHaveBeenCalled();
    await runtime.stop();
  },
);

it('does not attribute a later generation in the same chat to the To-Do', async () => {
  const { deps, todo, runtime } = setup();
  jest
    .mocked(deps.getGeneration)
    .mockResolvedValue({ createdAt: 9999, status: 'complete', metadata: {} } as never);
  await runtime.initialize();
  await mockProducer.runScoped(todo, () =>
    mockProducer.inspect!({ ...todo, occurrence: todo.occurrence! }),
  );
  expect(deps.store.recordTodoWakeProgress).toHaveBeenCalledWith(
    expect.objectContaining({
      phase: 'failed',
      failureCode: 'TODO_WAKE_GENERATION_EVIDENCE_UNAVAILABLE',
    }),
  );
  await runtime.stop();
});

it('Todo wake uses registered scope and denies DB failures', async () => {
  const { deps, todo, runtime } = setup();
  const lookup = jest.fn().mockResolvedValue({ state: 'registered', scope: { kind: 'absent' } });
  deps.namespaceAuthority = createLeafNativeScopeResolver({ lookup });
  await runtime.initialize();
  await mockProducer.runScoped(todo, async () => undefined);
  lookup.mockRejectedValue(new Error('DB_UNAVAILABLE'));
  await expect(mockProducer.runScoped(todo, async () => mockQueue.enqueue())).rejects.toThrow(
    'DB_UNAVAILABLE',
  );
  expect(mockQueue.enqueue).not.toHaveBeenCalled();
  await runtime.stop();
});
it('Todo wake denies unregistered principals', async () => {
  const { deps, todo, runtime } = setup();
  deps.namespaceAuthority = createLeafNativeScopeResolver({
    lookup: async () => ({ state: 'unregistered' }),
  });
  await runtime.initialize();
  await expect(mockProducer.runScoped(todo, async () => mockQueue.enqueue())).rejects.toThrow(
    'NATIVE_SCOPE_UNREGISTERED',
  );
  expect(mockQueue.enqueue).not.toHaveBeenCalled();
  await runtime.stop();
});
