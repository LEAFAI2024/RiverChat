import { Permissions, PermissionTypes } from 'librechat-data-provider';
import type { MemoryCoreMethods } from '@librechat/data-schemas';
import type { TencentMemoryHostDependencies } from './host';
import type { ServerRequest } from '../../types';
import { createTencentMemoryHost } from './host';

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
  } as unknown as MemoryCoreMethods;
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
  const memoryFetch = jest.fn() as unknown as typeof fetch;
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
