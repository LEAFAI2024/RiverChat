import mongoose, { Schema } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMatterPendingMethods } from './matterPending';

let mongo: MongoMemoryServer;
const methods = createMatterPendingMethods(mongoose);
const input = {
  tenantId: 'tenant-a',
  actorId: 'user-a',
  conversationId: 'conv',
  sourceMessageId: 'source',
  responseMessageId: 'response',
  sourceInstance: 'instance',
  sourceProjectId: 'project',
  target: 'personal' as const,
};
const revision = 'a'.repeat(64);
const digest = 'b'.repeat(64);
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  mongoose.model('Message', new Schema({}, { strict: false, collection: 'matter_test_messages' }));
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
afterEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
});
test('idempotent concurrent admission, source and target conflict, tenant isolation', async () => {
  const [a, b] = await Promise.all([
    methods.enqueueMatterPending(input),
    methods.enqueueMatterPending(input),
  ]);
  expect(a.pendingId).toBe(b.pendingId);
  await expect(methods.enqueueMatterPending({ ...input, target: 'project' })).rejects.toThrow(
    'MATTER_PENDING_CONFLICT',
  );
  await expect(
    methods.enqueueMatterPending({ ...input, responseMessageId: input.sourceMessageId }),
  ).rejects.toThrow();
  const other = await methods.enqueueMatterPending({ ...input, tenantId: 'tenant-b' });
  expect(other.pendingId).not.toBe(a.pendingId);
  expect(
    await methods.listRecoverableMatterPending({
      tenantId: 'tenant-b',
      actorId: 'user-a',
      limit: 10,
      state: 'awaiting',
    }),
  ).toHaveLength(1);
});
test('ready and completion CAS reject changed digest and preserve zero issues', async () => {
  const pending = await methods.enqueueMatterPending(input);
  const base = { tenantId: input.tenantId, actorId: input.actorId, pendingId: pending.pendingId };
  const ready = { ...base, sourceRevision: revision, signalDigest: digest, toolCallIds: [] };
  expect((await methods.markMatterPendingReady(ready)).state).toBe('ready');
  expect((await methods.markMatterPendingReady(ready)).toolCallIds).toEqual([]);
  await expect(
    methods.markMatterPendingReady({ ...ready, signalDigest: revision }),
  ).rejects.toThrow('MATTER_PENDING_CONFLICT');
  await expect(methods.completeMatterPending({ ...base, sourceRevision: digest })).rejects.toThrow(
    'MATTER_PENDING_CONFLICT',
  );
  expect((await methods.completeMatterPending({ ...base, sourceRevision: revision })).state).toBe(
    'completed',
  );
  expect((await methods.completeMatterPending({ ...base, sourceRevision: revision })).state).toBe(
    'completed',
  );
  expect(
    await methods.listRecoverableMatterPending({
      tenantId: input.tenantId,
      actorId: input.actorId,
      limit: 10,
      state: 'awaiting',
    }),
  ).toEqual([]);
});
test('ready records take precedence over older awaiting records', async () => {
  await methods.enqueueMatterPending(input);
  const next = await methods.enqueueMatterPending({
    ...input,
    sourceMessageId: 'source2',
    responseMessageId: 'response2',
  });
  await methods.markMatterPendingReady({
    tenantId: input.tenantId,
    actorId: input.actorId,
    pendingId: next.pendingId,
    sourceRevision: revision,
    signalDigest: digest,
    toolCallIds: ['tool'],
  });
  expect(
    (
      await methods.listRecoverableMatterPending({
        tenantId: input.tenantId,
        actorId: input.actorId,
        limit: 1,
        state: 'ready',
      })
    )[0].pendingId,
  ).toBe(next.pendingId);
  expect(
    await methods.listRecoverableMatterPending({
      tenantId: input.tenantId,
      actorId: input.actorId,
      limit: 1,
      state: 'awaiting',
    }),
  ).toHaveLength(1);
});
test('owner scoped messages return only linked persisted ordinary content', async () => {
  const Message = mongoose.models.Message;
  await Message.create([
    {
      tenantId: input.tenantId,
      user: input.actorId,
      conversationId: input.conversationId,
      messageId: input.sourceMessageId,
      isCreatedByUser: true,
      text: 'source text',
      privateText: 'private',
    },
    {
      tenantId: input.tenantId,
      user: input.actorId,
      conversationId: input.conversationId,
      messageId: input.responseMessageId,
      parentMessageId: input.sourceMessageId,
      isCreatedByUser: false,
      content: [],
    },
  ]);
  const result = await methods.getMatterCaptureMessages(inputForRead());
  expect(result?.source.text).toBe('source text');
  expect(result?.source.tenantId).toBe(input.tenantId);
  expect(result?.source.user).toBe(input.actorId);
  expect(result?.source).not.toHaveProperty('privateText');
  expect(result?.source).not.toHaveProperty('_id');
  expect(
    await methods.getMatterCaptureMessages({ ...inputForRead(), actorId: 'other' }),
  ).toBeNull();
  expect(
    await methods.getMatterCaptureMessages({ ...inputForRead(), tenantId: 'other' }),
  ).toBeNull();
  await Message.updateOne(
    { messageId: input.responseMessageId },
    { $set: { parentMessageId: 'other' } },
  );
  expect(await methods.getMatterCaptureMessages(inputForRead())).toBeNull();
});
function inputForRead() {
  const { tenantId, actorId, conversationId, sourceMessageId, responseMessageId } = input;
  return { tenantId, actorId, conversationId, sourceMessageId, responseMessageId };
}

test('deferred failed ready item moves behind other ready work', async () => {
  const first = await methods.enqueueMatterPending(input);
  const second = await methods.enqueueMatterPending({
    ...input,
    sourceMessageId: 'source2',
    responseMessageId: 'response2',
  });
  for (const pending of [first, second]) {
    await methods.markMatterPendingReady({
      tenantId: input.tenantId,
      actorId: input.actorId,
      pendingId: pending.pendingId,
      sourceRevision: revision,
      signalDigest: digest,
      toolCallIds: [],
    });
  }
  await new Promise((resolve) => setTimeout(resolve, 10));
  await methods.deferMatterPending({
    tenantId: input.tenantId,
    actorId: input.actorId,
    pendingId: first.pendingId,
  });
  expect(
    (
      await methods.listRecoverableMatterPending({
        tenantId: input.tenantId,
        actorId: input.actorId,
        limit: 1,
        state: 'ready',
      })
    )[0].pendingId,
  ).toBe(second.pendingId);
});

test('message query failure propagates rather than reporting absence', async () => {
  const spy = jest.spyOn(mongoose.models.Message, 'find').mockImplementationOnce(() => {
    throw new Error('database unavailable');
  });
  await expect(methods.getMatterCaptureMessages(inputForRead())).rejects.toThrow(
    'database unavailable',
  );
  spy.mockRestore();
});

test('single source is tenant and owner scoped, excludes private sidecar and failure propagates', async () => {
  const Message = mongoose.models.Message;
  await Message.create({
    tenantId: input.tenantId,
    user: input.actorId,
    conversationId: input.conversationId,
    messageId: input.sourceMessageId,
    isCreatedByUser: true,
    text: 'source text',
    privateText: 'private',
  });
  const request = {
    tenantId: input.tenantId,
    actorId: input.actorId,
    conversationId: input.conversationId,
    messageId: input.sourceMessageId,
  };
  const result = await methods.getMatterSource(request);
  expect(result?.text).toBe('source text');
  expect(result?.tenantId).toBe(input.tenantId);
  expect(result?.user).toBe(input.actorId);
  expect(result).not.toHaveProperty('privateText');
  expect(await methods.getMatterSource({ ...request, tenantId: 'other' })).toBeNull();
  const spy = jest.spyOn(Message, 'findOne').mockImplementationOnce(() => {
    throw new Error('database unavailable');
  });
  await expect(methods.getMatterSource(request)).rejects.toThrow('database unavailable');
  spy.mockRestore();
});
