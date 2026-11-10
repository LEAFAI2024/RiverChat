import { Permissions, PermissionTypes } from 'librechat-data-provider';
import type { MemoryCoreMethods } from '@librechat/data-schemas';
import type { TencentMemoryHostDependencies } from './host';
import type { ServerRequest } from '../../types';
import { createTencentMemoryHost } from './host';
import { createMemoryNamespace } from './scope';

const tenantId = 'synthetic-shared-group';
const config = {
  enabled: true,
  endpoint: 'http://127.0.0.1:8420',
  allowInsecureHttp: true,
  apiKey: 'synthetic-memory-key',
  serviceId: 'synthetic-deployment',
};

function request(userId: string, requestTenantId = tenantId) {
  return {
    user: { id: userId, tenantId, role: 'synthetic-role', personalization: { memories: true } },
    tenantId: requestTenantId,
    config: { memory: { disabled: false, tencent: config } },
  } as unknown as ServerRequest & { tenantId?: string };
}

function setup() {
  const reserveMemoryCoreBudget = jest.fn().mockResolvedValue({ ok: true, tokens: 384 });
  const getOrCreateMemoryCoreOwner = jest.fn();
  const enqueueMemoryCoreCapture = jest.fn();
  const repository = {
    reserveMemoryCoreBudget,
    getOrCreateMemoryCoreOwner,
    enqueueMemoryCoreCapture,
    validateMemoryCoreScope: jest.fn().mockResolvedValue({ ok: true }),
  } as unknown as MemoryCoreMethods;
  getOrCreateMemoryCoreOwner.mockImplementation(async (memoryOwner) => ({
    ...memoryOwner,
    generation: 'synthetic-generation',
  }));
  const users = new Map([
    ['synthetic-user-a', { id: 'synthetic-user-a', tenantId, role: 'synthetic-role' }],
    ['synthetic-user-b', { id: 'synthetic-user-b', tenantId, role: 'synthetic-role' }],
  ]);
  const getUserById = jest.fn(async (userId: string) => users.get(userId) as never);
  const getRoleByName = jest.fn(
    async () =>
      ({
        permissions: {
          [PermissionTypes.MEMORIES]: {
            [Permissions.USE]: true,
            [Permissions.READ]: true,
            [Permissions.CREATE]: true,
            [Permissions.UPDATE]: true,
          },
        },
      }) as never,
  );
  const memoryFetch = jest.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = input instanceof URL ? input : new URL(String(input));
    if (url.pathname === '/health') {
      return new Response(
        JSON.stringify({
          status: 'ok',
          stores: { vectorStore: true },
          riverchat: {
            captureContract: 'riverchat-v1',
            backend: 'sqlite',
            conversationMirror: false,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    const body = JSON.parse(String(init?.body)) as {
      team_id: string;
      agent_id: string;
      user_id: string;
    };
    return new Response(
      JSON.stringify({
        code: 0,
        data: {
          items: [
            {
              id: `memory-${body.user_id}`,
              content: `private-${body.user_id}`,
              version: 1,
              team_id: body.team_id,
              agent_id: body.agent_id,
              user_id: body.user_id,
              score: 0.9,
            },
          ],
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as unknown as jest.MockedFunction<typeof fetch>;
  const host = createTencentMemoryHost({
    repository,
    getUserById,
    getRoleByName,
    resolveSecret: (reference) => reference,
    fetch: memoryFetch,
  } as TencentMemoryHostDependencies);
  return {
    host,
    reserveMemoryCoreBudget,
    getOrCreateMemoryCoreOwner,
    enqueueMemoryCoreCapture,
    getUserById,
    memoryFetch,
  };
}

it('routes same-group users to distinct MemoryCore budget owners', async () => {
  const { host, reserveMemoryCoreBudget } = setup();
  const userA = host.forRequest(request('synthetic-user-a'), 'same-conversation-turn');
  const userB = host.forRequest(request('synthetic-user-b'), 'same-conversation-turn');

  expect(userA).toBeDefined();
  expect(userB).toBeDefined();
  await expect(userA?.reserveBudget()).resolves.toEqual({ ok: true, tokens: 384 });
  await expect(userB?.reserveBudget()).resolves.toEqual({ ok: true, tokens: 384 });

  expect(reserveMemoryCoreBudget.mock.calls.map(([input]) => input)).toEqual([
    expect.objectContaining({
      owner: { userId: 'synthetic-user-a', tenantId, deploymentId: 'synthetic-deployment' },
      turnId: 'same-conversation-turn',
    }),
    expect.objectContaining({
      owner: { userId: 'synthetic-user-b', tenantId, deploymentId: 'synthetic-deployment' },
      turnId: 'same-conversation-turn',
    }),
  ]);
});

it('binds production-host recall to each authenticated user and rejects foreign results', async () => {
  const { host, memoryFetch } = setup();
  const runtimeA = host.forRequest(request('synthetic-user-a'), 'turn-a');
  const runtimeB = host.forRequest(request('synthetic-user-b'), 'turn-b');

  const recallA = await runtimeA?.recall('shared conversation', (text) => text.length);
  const recallB = await runtimeB?.recall('shared conversation', (text) => text.length);
  expect(recallA).toMatchObject({ status: 'ready' });
  expect(recallB).toMatchObject({ status: 'ready' });
  expect(recallA?.content).toContain('private-');
  expect(recallB?.content).toContain('private-');

  const searches = memoryFetch.mock.calls
    .map(([, init]) => (init?.body ? JSON.parse(String(init.body)) : undefined))
    .filter((body) => body?.query);
  expect(searches).toHaveLength(2);
  const tenantScope = JSON.stringify([config.serviceId, tenantId]);
  const expectedA = createMemoryNamespace(
    { userId: 'synthetic-user-a', tenantId: tenantScope },
    'synthetic-generation',
  );
  const expectedB = createMemoryNamespace(
    { userId: 'synthetic-user-b', tenantId: tenantScope },
    'synthetic-generation',
  );
  const expectedForeign = createMemoryNamespace(
    {
      userId: 'synthetic-user-b',
      tenantId: JSON.stringify([config.serviceId, 'synthetic-other-group']),
    },
    'synthetic-generation',
  );
  const foreignNamespace = {
    team_id: expectedForeign.teamId,
    agent_id: expectedForeign.agentId,
    user_id: expectedForeign.memoryUserId,
  };
  expect(searches[0]).toMatchObject({
    team_id: expectedA.teamId,
    agent_id: expectedA.agentId,
    user_id: expectedA.memoryUserId,
  });
  expect(searches[1]).toMatchObject({
    team_id: expectedB.teamId,
    agent_id: expectedB.agentId,
    user_id: expectedB.memoryUserId,
  });
  expect(recallA?.content).toContain(expectedA.memoryUserId);
  expect(recallB?.content).toContain(expectedB.memoryUserId);

  for (const field of ['team_id', 'agent_id', 'user_id'] as const) {
    memoryFetch.mockImplementation(async (input: URL | RequestInfo) => {
      const url = input instanceof URL ? input : new URL(String(input));
      const payload =
        url.pathname === '/health'
          ? {
              status: 'ok',
              stores: { vectorStore: true },
              riverchat: {
                captureContract: 'riverchat-v1',
                backend: 'sqlite',
                conversationMirror: false,
              },
            }
          : {
              code: 0,
              data: {
                items: [
                  {
                    id: `foreign-${field}`,
                    content: 'must-not-leak',
                    version: 1,
                    ...searches[0],
                    [field]: foreignNamespace[field],
                  },
                ],
              },
            };
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const foreignResponse = await runtimeA?.recall('shared conversation', (text) => text.length);
    expect(foreignResponse).toMatchObject({
      status: 'unavailable',
      code: 'MEMORY_SCOPE_MISMATCH',
    });
    expect(foreignResponse?.content).not.toContain('must-not-leak');
  }
});

it('blocks read and write when request tenant conflicts with the authenticated user', async () => {
  const {
    host,
    reserveMemoryCoreBudget,
    getOrCreateMemoryCoreOwner,
    enqueueMemoryCoreCapture,
    memoryFetch,
  } = setup();
  const runtime = host.forRequest(request('synthetic-user-a', 'synthetic-other-group'), 'turn');

  await expect(runtime?.reserveBudget()).resolves.toEqual({
    ok: false,
    code: 'MEMORY_ACCESS_DENIED',
  });
  await expect(runtime?.recall('private query', (text) => text.length)).resolves.toMatchObject({
    status: 'disabled',
  });
  await expect(
    runtime?.capture({
      conversationId: 'conversation-a',
      userMessageId: 'user-message-a',
      responseMessageId: 'response-message-a',
    }),
  ).resolves.toEqual({ status: 'disabled' });
  expect(reserveMemoryCoreBudget).not.toHaveBeenCalled();
  expect(getOrCreateMemoryCoreOwner).not.toHaveBeenCalled();
  expect(enqueueMemoryCoreCapture).not.toHaveBeenCalled();
  expect(memoryFetch).not.toHaveBeenCalled();
});

it('fails closed if the authenticated account changes after runtime creation', async () => {
  const {
    host,
    reserveMemoryCoreBudget,
    getOrCreateMemoryCoreOwner,
    enqueueMemoryCoreCapture,
    memoryFetch,
  } = setup();
  const req = request('synthetic-user-a');
  const runtime = host.forRequest(req, 'turn');
  req.user = { id: 'synthetic-user-b', tenantId } as never;

  await expect(runtime?.reserveBudget()).resolves.toEqual({
    ok: false,
    code: 'MEMORY_ACCESS_DENIED',
  });
  await expect(runtime?.recall('private query', (text) => text.length)).resolves.toMatchObject({
    status: 'disabled',
  });
  await expect(
    runtime?.capture({
      conversationId: 'conversation-a',
      userMessageId: 'user-message-a',
      responseMessageId: 'response-message-a',
    }),
  ).resolves.toEqual({ status: 'disabled' });
  expect(reserveMemoryCoreBudget).not.toHaveBeenCalled();
  expect(getOrCreateMemoryCoreOwner).not.toHaveBeenCalled();
  expect(enqueueMemoryCoreCapture).not.toHaveBeenCalled();
  expect(memoryFetch).not.toHaveBeenCalled();
});
