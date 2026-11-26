import mongoose, { Schema } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMatterSignalTool, MATTER_SIGNAL_TOOL } from '../../../api/src/leaf/matter/signal';
import { createMatterHost } from '../../../api/src/leaf/matter/host';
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

test('status lookup is scoped to tenant and actor and returns absence', async () => {
  const row = await methods.enqueueMatterPending(input);
  expect(
    (
      await methods.getMatterPending({
        tenantId: input.tenantId,
        actorId: input.actorId,
        pendingId: row.pendingId,
      })
    )?.state,
  ).toBe('awaiting');
  expect(
    await methods.getMatterPending({
      tenantId: input.tenantId,
      actorId: 'other',
      pendingId: row.pendingId,
    }),
  ).toBeNull();
  expect(
    await methods.getMatterPending({
      tenantId: 'other',
      actorId: input.actorId,
      pendingId: row.pendingId,
    }),
  ).toBeNull();
});
test('server proof is immutable and missing signal is terminal without delivery', async () => {
  const pending = await methods.enqueueMatterPending(input);
  const base = { tenantId: input.tenantId, actorId: input.actorId, pendingId: pending.pendingId };
  await methods.recordMatterSignalProof({ ...base, toolCallId: 'call', signalDigest: digest });
  await expect(
    methods.recordMatterSignalProof({ ...base, toolCallId: 'other', signalDigest: digest }),
  ).rejects.toThrow('MATTER_PENDING_CONFLICT');
  expect((await methods.failMatterPending(base)).state).toBe('failed');
  expect((await methods.failMatterPending(base)).failureCode).toBe('SIGNAL_INVALID');
  await expect(
    methods.markMatterPendingReady({
      ...base,
      sourceRevision: revision,
      signalDigest: digest,
      toolCallIds: ['call'],
    }),
  ).rejects.toThrow('MATTER_PENDING_CONFLICT');
});
test('admitted turn requires a real tool callback before stored source is delivered', async () => {
  const owner = {
    tenantId: input.tenantId,
    riverUserId: input.actorId,
    leafUserId: 'leaf',
    sessionId: 'session',
  };
  const call = jest.fn().mockResolvedValue({
    status: 200,
    body: { matterIds: ['00000000-0000-4000-8000-000000000001'] },
  });
  const host = createMatterHost({
    sourceInstance: input.sourceInstance,
    pending: methods,
    sourceAccess: async () => ({ owner, projectId: input.sourceProjectId }),
    call,
  });
  const req = {} as never;
  await expect(
    host.admit(req, {
      conversationId: input.conversationId,
      sourceMessageId: input.sourceMessageId,
      responseMessageId: input.responseMessageId,
      target: 'project',
      expectedProject: 'other',
    }),
  ).rejects.toThrow('MATTER_PROJECT_CONTEXT_CHANGED');
  const pending = await host.admit(req, {
    conversationId: input.conversationId,
    sourceMessageId: input.sourceMessageId,
    responseMessageId: input.responseMessageId,
    target: input.target,
  });
  const issues = [{ title: 'Supplier', intentSummary: 'Evaluate supplier' }];
  const args = JSON.stringify({ issues });
  const toolResult = await createMatterSignalTool({
    onExecuted: (values, id) => host.prove(req, pending, values, id),
  }).invoke({ issues }, { toolCall: { id: 'call', name: MATTER_SIGNAL_TOOL, args: { issues } } });
  const output = typeof toolResult === 'string' ? toolResult : toolResult.content;
  expect(typeof output).toBe('string');
  await mongoose.models.Message.create([
    {
      tenantId: input.tenantId,
      user: input.actorId,
      conversationId: input.conversationId,
      messageId: input.sourceMessageId,
      isCreatedByUser: true,
      text: 'Please evaluate this supplier.',
    },
    {
      tenantId: input.tenantId,
      user: input.actorId,
      conversationId: input.conversationId,
      messageId: input.responseMessageId,
      parentMessageId: input.sourceMessageId,
      isCreatedByUser: false,
      content: [
        { type: 'tool_call', tool_call: { id: 'call', name: MATTER_SIGNAL_TOOL, args, output } },
      ],
    },
  ]);
  await host.finish(req, pending);
  expect(call).toHaveBeenCalledTimes(1);
  expect(
    await methods.listRecoverableMatterPending({
      tenantId: input.tenantId,
      actorId: input.actorId,
      state: 'ready',
      limit: 10,
    }),
  ).toHaveLength(0);
});
test('ready and completion CAS reject changed digest and preserve zero issues', async () => {
  const pending = await methods.enqueueMatterPending(input);
  const base = { tenantId: input.tenantId, actorId: input.actorId, pendingId: pending.pendingId };
  const ready = { ...base, sourceRevision: revision, signalDigest: digest, toolCallIds: ['tool'] };
  await expect(methods.markMatterPendingReady(ready)).rejects.toThrow('MATTER_PENDING_CONFLICT');
  await methods.recordMatterSignalProof({ ...base, toolCallId: 'tool', signalDigest: digest });
  expect((await methods.markMatterPendingReady(ready)).state).toBe('ready');
  expect((await methods.markMatterPendingReady(ready)).toolCallIds).toEqual(['tool']);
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
  await methods.recordMatterSignalProof({
    tenantId: input.tenantId,
    actorId: input.actorId,
    pendingId: next.pendingId,
    toolCallId: 'tool',
    signalDigest: digest,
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
    { $set: { isUserSubmitted: true } },
  );
  expect(await methods.getMatterCaptureMessages(inputForRead())).toBeNull();
  await Message.updateOne(
    { messageId: input.responseMessageId },
    { $unset: { isUserSubmitted: 1 } },
  );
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
    await methods.recordMatterSignalProof({
      tenantId: input.tenantId,
      actorId: input.actorId,
      pendingId: pending.pendingId,
      toolCallId: 'tool',
      signalDigest: digest,
    });
    await methods.markMatterPendingReady({
      tenantId: input.tenantId,
      actorId: input.actorId,
      pendingId: pending.pendingId,
      sourceRevision: revision,
      signalDigest: digest,
      toolCallIds: ['tool'],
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
