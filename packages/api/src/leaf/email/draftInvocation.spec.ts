import { tenantStorage } from '@librechat/data-schemas';
import { TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY } from '@librechat/agents';
import {
  createPrivateDraftContextOperationResolver,
  createPrivateDraftGenerationVerifier,
  createPrivateDraftOperationResolver,
  snapshotPrivateDraftInvocation,
} from './draftInvocation';
import { InMemoryEventTransport } from '../../stream/implementations/InMemoryEventTransport';
import { InMemoryJobStore } from '../../stream/implementations/InMemoryJobStore';
import { GenerationJobManagerClass } from '../../stream/GenerationJobManager';

const scope = {
  tenantId: 'tenant',
  userId: 'owner',
  projectId: 'project',
  conversationId: 'conversation',
  mailboxId: 'mailbox',
};
const config = {
  toolCall: { id: 'call-1' },
  configurable: { [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: JSON.stringify(['message-1', 5]) },
};
const validGeneration = async () => true;

it('produces the same operation for a retry and distinct operations for separate calls and scopes', async () => {
  const key = Buffer.alloc(32, 1);
  const resolve = createPrivateDraftOperationResolver(key, scope, validGeneration);
  const operation = await resolve(config);
  expect(operation).toMatch(
    /^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
  );
  expect(await resolve(config)).toBe(operation);
  expect(await resolve(config, { operation: 'create' })).not.toBe(operation);
  expect(await resolve(config, { operation: 'update' })).not.toBe(operation);
  expect(await resolve(config, { sessionId: 'session-2' })).not.toBe(operation);
  expect(await resolve({ ...config, toolCall: { id: 'call-2' } })).not.toBe(operation);
  expect(
    await resolve({
      ...config,
      configurable: {
        [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: JSON.stringify(['message-1', 6]),
      },
    }),
  ).not.toBe(operation);
  expect(
    await createPrivateDraftOperationResolver(
      key,
      { ...scope, userId: 'other' },
      validGeneration,
    )(config),
  ).not.toBe(operation);
  expect(
    await createPrivateDraftOperationResolver(Buffer.alloc(32, 2), scope, validGeneration)(config),
  ).not.toBe(operation);
});

it('rejects missing or malformed trusted invocation metadata', async () => {
  const resolve = createPrivateDraftOperationResolver(Buffer.alloc(32, 1), scope, validGeneration);
  for (const value of [
    undefined,
    {},
    { ...config, toolCall: { id: '' } },
    { ...config, configurable: { [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: 'bad' } },
    {
      ...config,
      configurable: {
        [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: JSON.stringify(['message-1', 0]),
      },
    },
  ]) {
    await expect(resolve(value)).rejects.toThrow('EMAIL_DRAFT_INVOCATION_INVALID');
  }
  expect(() =>
    createPrivateDraftOperationResolver(Buffer.alloc(31), scope, validGeneration),
  ).toThrow('EMAIL_DRAFT_KEY_INVALID');
});

it('keeps the invocation identity stable if the original config later changes', async () => {
  const original = {
    toolCall: { id: 'call-1' },
    configurable: { [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: JSON.stringify(['message-1', 5]) },
  };
  const frozen = snapshotPrivateDraftInvocation(original);
  const resolve = createPrivateDraftOperationResolver(Buffer.alloc(32, 1), scope, validGeneration);
  const before = await resolve(frozen);
  original.toolCall.id = 'call-2';
  original.configurable[TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY] = JSON.stringify([
    'message-1',
    6,
  ]);
  expect(await resolve(frozen)).toBe(before);
  expect(await resolve(original)).not.toBe(before);
});

it('checks the actual active generation owner, tenant, response and epoch before deriving an ID', async () => {
  const manager = new GenerationJobManagerClass();
  manager.configure({
    jobStore: new InMemoryJobStore(),
    eventTransport: new InMemoryEventTransport(),
    isRedis: false,
  });
  manager.initialize();
  try {
    const job = await tenantStorage.run({ tenantId: scope.tenantId, userId: scope.userId }, () =>
      manager.createJob(scope.conversationId, scope.userId, scope.conversationId, {
        initialMetadata: { responseMessageId: 'message-1' },
      }),
    );
    const verify = createPrivateDraftGenerationVerifier(manager);
    const coordinates = {
      ...scope,
      responseMessageId: 'message-1',
      generationCreatedAt: job.createdAt,
    };
    expect(await verify(coordinates)).toBe(true);
    for (const changed of [
      { tenantId: 'other' },
      { userId: 'other' },
      { conversationId: 'other' },
      { responseMessageId: 'other' },
      { generationCreatedAt: job.createdAt + 1 },
    ])
      expect(await verify({ ...coordinates, ...changed })).toBe(false);
    const resolve = createPrivateDraftOperationResolver(Buffer.alloc(32, 1), scope, verify);
    const current = {
      ...config,
      configurable: {
        [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: JSON.stringify(['message-1', job.createdAt]),
      },
    };
    await expect(resolve(current)).resolves.toMatch(/^[a-f0-9-]{36}$/);
    job.abortController.abort();
    await expect(resolve(current)).rejects.toThrow('EMAIL_DRAFT_GENERATION_INVALID');
  } finally {
    await manager.destroy();
  }
});

it('binds operation identity to the exact resolved AI mailbox context', async () => {
  const verify = jest.fn().mockResolvedValue(true);
  const resolve = createPrivateDraftContextOperationResolver(Buffer.alloc(32, 1), verify);
  const actor = { ...scope, sessionId: 'session', surface: 'ai' as const };
  const first = await resolve(config, { actor, mailboxId: 'mailbox' });
  expect(verify).toHaveBeenCalledWith(
    expect.objectContaining({ userId: 'owner', tenantId: 'tenant', mailboxId: 'mailbox' }),
  );
  expect(await resolve(config, { actor, mailboxId: 'another' })).not.toBe(first);
  expect(
    await resolve(config, {
      actor: { ...actor, sessionId: 'another-session' },
      mailboxId: 'mailbox',
    }),
  ).not.toBe(first);
  expect(await resolve(config, { actor, mailboxId: 'mailbox' }, 'create')).not.toBe(first);
  expect(await resolve(config, { actor, mailboxId: 'mailbox' }, 'update')).not.toBe(first);
  await expect(
    resolve(config, { actor: { ...actor, surface: 'human' }, mailboxId: 'mailbox' }),
  ).rejects.toThrow('EMAIL_DRAFT_ACCESS_DENIED');
});
