import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, createMemoryCoreMethods } from '@librechat/data-schemas';
import type { MemoryCoreRuntimeIdentity } from './runtime';
import type { ServerRequest } from '../../types';
import type { MemoryCoreClient } from './client';
import { createTencentMemoryRuntime } from './runtime';
import { createTencentMemoryHost } from './host';
import { TencentMemoryError } from './scope';

let mongo: MongoMemoryServer;
const identity = { userId: 'synthetic-owner', tenantId: 'tenant-one' };
const refs = { conversationId: 'chat-one', userMessageId: 'u-one', responseMessageId: 'a-one' };
const config = {
  enabled: true,
  endpoint: 'http://127.0.0.1:8420',
  apiKey: 'synthetic-test-key',
  serviceId: 'synthetic-deployment',
};

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
  await Promise.all(
    ['Conversation', 'Message', 'MemoryCoreOwner', 'MemoryCoreCapture'].map((name) =>
      mongoose.models[name].init(),
    ),
  );
}, 120000);
beforeEach(async () => {
  await mongoose.models.MemoryCoreBudget?.deleteMany({});
  await Promise.all(
    ['Conversation', 'Message', 'MemoryCoreOwner', 'MemoryCoreCapture'].map((name) =>
      mongoose.models[name].deleteMany({}),
    ),
  );
  await mongoose.models.Conversation.create({
    conversationId: refs.conversationId,
    user: identity.userId,
    tenantId: identity.tenantId,
    endpoint: 'agents',
  });
  await mongoose.models.Message.create(
    [
      { messageId: refs.userMessageId, text: 'Bangkok for three days.', isCreatedByUser: true },
      {
        messageId: refs.responseMessageId,
        text: 'Understood.',
        isCreatedByUser: false,
        parentMessageId: refs.userMessageId,
      },
    ].map((message) => ({
      ...message,
      user: identity.userId,
      tenantId: identity.tenantId,
      conversationId: refs.conversationId,
    })),
  );
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

function setup(ownerIdentity: MemoryCoreRuntimeIdentity = identity) {
  const repository = createMemoryCoreMethods(mongoose);
  const authorize = jest.fn().mockResolvedValue(true);
  const remote: MemoryCoreClient = {
    ready: jest.fn(),
    capture: jest.fn().mockResolvedValue(undefined),
    search: jest.fn().mockResolvedValue([]),
    readCore: jest.fn(),
    listScenarios: jest.fn(),
    readScenario: jest.fn(),
  };
  const runtime = createTencentMemoryRuntime({
    config,
    identity: ownerIdentity,
    turnId: `trusted-server-turn-${ownerIdentity.userId}`,
    repository,
    authorize,
    resolveSecret: (value) => value,
    fetch,
    createClient: () => remote,
  });
  return { runtime, repository, remote, authorize };
}

it('blocks Tencent recall in protected Email turns, including a previously created runtime', async () => {
  const getUserById = jest.fn();
  const fetchRemote = Object.assign(jest.fn(), { preconnect: jest.fn() });
  const host = createTencentMemoryHost({
    repository: createMemoryCoreMethods(mongoose),
    getUserById,
    getRoleByName: jest.fn(),
    resolveSecret: (value) => value,
    fetch: fetchRemote,
  });
  const req = {
    config: { memory: { tencent: config } },
    user: { id: identity.userId },
    privateEmailContentRead: true,
  } as ServerRequest;
  expect(host.forRequest(req, 'first-turn')).toBeUndefined();

  req.privateEmailContentRead = false;
  const runtime = host.forRequest(req, 'first-turn');
  expect(runtime).toBeDefined();
  req.privateEmailContentRead = true;
  await expect(runtime?.recall('test', () => 1)).resolves.toMatchObject({ status: 'disabled' });
  expect(getUserById).not.toHaveBeenCalled();
  expect(fetchRemote).not.toHaveBeenCalled();
});

it('queues durable source references, delivers once, and survives a new runtime instance', async () => {
  const first = setup();
  expect(await first.runtime.capture(refs)).toMatchObject({ status: 'queued' });
  const second = setup();
  expect(await second.runtime.drain()).toEqual({ delivered: 1, failed: 0 });
  expect(second.remote.capture).toHaveBeenCalledWith(
    expect.objectContaining({
      conversationId: refs.conversationId,
      idempotencyKey: expect.any(String),
      messages: [
        expect.objectContaining({ role: 'user', content: 'Bangkok for three days.' }),
        expect.objectContaining({ role: 'assistant', content: 'Understood.' }),
      ],
    }),
  );
  expect(await second.runtime.drain()).toEqual({ delivered: 0, failed: 0 });
  expect(second.remote.capture).toHaveBeenCalledTimes(1);
});

it.each([false, true])(
  'distinguishes private Email capture rejection before and after send (%s)',
  async (duringSend) => {
    const { runtime, remote } = setup();
    expect(await runtime.capture(refs)).toMatchObject({ status: 'queued' });
    const protect = async () => {
      await mongoose.models.Conversation.updateOne(
        { user: identity.userId, conversationId: refs.conversationId },
        { $set: { privateEmailProtected: true } },
      );
    };
    if (duringSend) jest.mocked(remote.capture).mockImplementation(protect);
    else await protect();

    if (duringSend) {
      await expect(runtime.drain()).rejects.toMatchObject({ code: 'MEMORY_SOURCE_PRIVATE_EMAIL' });
    } else {
      expect(await runtime.drain()).toEqual({ delivered: 0, failed: 1 });
    }
    expect(remote.capture).toHaveBeenCalledTimes(duringSend ? 1 : 0);
    const stored = await mongoose.models.MemoryCoreCapture.findOne({
      conversationId: refs.conversationId,
    }).lean();
    expect(stored).toMatchObject({
      state: 'failed',
      errorCode: duringSend
        ? 'MEMORY_SOURCE_PRIVATE_EMAIL'
        : 'MEMORY_SOURCE_PRIVATE_EMAIL_NOT_SENT',
    });
    if (duringSend) {
      expect(await runtime.recall('Bangkok', (text) => text.length)).toMatchObject({
        status: 'unavailable',
        code: 'MEMORY_SOURCE_PRIVATE_EMAIL',
      });
      expect(remote.search).not.toHaveBeenCalled();
    } else {
      expect(await runtime.drain()).toEqual({ delivered: 0, failed: 0 });
    }
  },
);

it('preserves the total turn allowance across concurrent calls and recreated resume runtimes', async () => {
  const first = setup();
  const resumed = setup();
  const results = await Promise.all([
    first.runtime.reserveBudget(),
    resumed.runtime.reserveBudget(),
    first.runtime.reserveBudget(),
    resumed.runtime.reserveBudget(),
  ]);
  expect(results.filter((result) => result.ok)).toHaveLength(2);
  expect(results.reduce((total, result) => total + (result.ok ? result.tokens : 0), 0)).toBe(768);
  const anotherResume = setup();
  expect(await anotherResume.runtime.reserveBudget()).toEqual({
    ok: false,
    code: 'MEMORY_TURN_BUDGET_REACHED',
  });
});

it('sends nothing after consent is revoked', async () => {
  const { runtime, remote, authorize } = setup();
  await runtime.capture(refs);
  authorize.mockResolvedValue(false);
  expect(await runtime.reserveBudget()).toEqual({ ok: false, code: 'MEMORY_ACCESS_DENIED' });
  expect(await runtime.drain()).toEqual({ delivered: 0, failed: 0 });
  expect(remote.capture).not.toHaveBeenCalled();
  expect(await runtime.recall('Bangkok', (text) => text.length)).toMatchObject({
    status: 'disabled',
  });
  expect(remote.search).not.toHaveBeenCalled();
});

it('does not expose authorization storage exceptions through the budget tool', async () => {
  const { runtime, authorize } = setup();
  authorize.mockRejectedValue(new Error('synthetic-private-database-diagnostic'));
  expect(await runtime.reserveBudget()).toEqual({ ok: false, code: 'MEMORY_SERVICE_UNAVAILABLE' });
  expect(await mongoose.models.MemoryCoreBudget.countDocuments({})).toBe(0);
});

it('blocks historical retrieval after an authoritative source is deleted', async () => {
  const { runtime, remote } = setup();
  await runtime.capture(refs);
  await runtime.drain();
  await mongoose.models.Message.deleteOne({ messageId: refs.userMessageId });
  expect(await runtime.recall('Bangkok', (text) => text.length)).toMatchObject({
    status: 'unavailable',
    code: 'MEMORY_SOURCE_UNAVAILABLE',
  });
  expect(remote.search).not.toHaveBeenCalled();
});

it('keeps failed network delivery retryable without claiming it was delivered', async () => {
  const { runtime, repository, remote } = setup();
  await runtime.capture(refs);
  jest.mocked(remote.capture).mockRejectedValue(new TencentMemoryError('MEMORY_TIMEOUT'));
  expect(await runtime.drain()).toEqual({ delivered: 0, failed: 1 });
  const owner = { ...identity, deploymentId: config.serviceId };
  const { generation } = await repository.getOrCreateMemoryCoreOwner(owner);
  const [capture] = await repository.listMemoryCoreCaptures({ owner, generation, limit: 5 });
  expect(capture).toMatchObject({ state: 'failed', errorCode: 'MEMORY_TIMEOUT', attempts: 1 });
  expect(capture.retryAt).toBeInstanceOf(Date);
  expect(await runtime.drain()).toEqual({ delivered: 0, failed: 0 });
  expect(remote.capture).toHaveBeenCalledTimes(1);
});

it('does not send a completed turn whose source became unfinished before delivery', async () => {
  const { runtime, remote } = setup();
  await runtime.capture(refs);
  await mongoose.models.Message.updateOne(
    { messageId: refs.responseMessageId },
    { $set: { unfinished: true } },
  );
  await expect(runtime.drain()).rejects.toMatchObject({ code: 'MEMORY_SOURCE_UNAVAILABLE' });
  expect(remote.capture).not.toHaveBeenCalled();
});

it('rejects another account capturing a conversation it does not own', async () => {
  const foreign = setup({ userId: 'synthetic-other-owner', tenantId: 'tenant-one' });

  expect(await foreign.runtime.capture(refs)).toMatchObject({ status: 'ineligible' });
  expect(await foreign.runtime.drain()).toEqual({ delivered: 0, failed: 0 });
  expect(foreign.remote.capture).not.toHaveBeenCalled();
  expect(await mongoose.models.MemoryCoreCapture.countDocuments({ userId: identity.userId })).toBe(
    0,
  );
  expect(
    await mongoose.models.MemoryCoreCapture.countDocuments({ userId: 'synthetic-other-owner' }),
  ).toBe(0);
});
