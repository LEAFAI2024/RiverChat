import mongoose, { Schema } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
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
  policy: { minimumScore: 3, segmentIdleTimeoutHours: 24 },
  observation: {
    kind: 'intent' as const,
    title: 'Partnership search',
    intentSummary: 'Find potential business partners',
    metaScore: 4,
    importanceScore: 5,
    boundary: 'continue' as const,
  },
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
test('admitted turn persists and captures multiple observations after the assistant response is stored', async () => {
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
      policy: input.policy,
      observation: input.observation,
      expectedProject: 'other',
    }),
  ).rejects.toThrow('MATTER_ADMISSION_PROJECT_CONTEXT_CHANGED');
  const secondObservation = {
    ...input.observation,
    title: 'Resolve a billing complaint',
    intentSummary: 'Resolve a disputed duplicate charge',
  };
  const pending = await host.admit(req, {
    conversationId: input.conversationId,
    sourceMessageId: input.sourceMessageId,
    responseMessageId: input.responseMessageId,
    target: input.target,
    policy: input.policy,
    observations: [input.observation, secondObservation],
  });
  expect(pending.observations).toMatchObject([
    { metaScore: 4, importanceScore: 5 },
    { title: 'Resolve a billing complaint' },
  ]);
  await mongoose.models.Message.create([
    {
      tenantId: input.tenantId,
      user: input.actorId,
      conversationId: input.conversationId,
      messageId: input.sourceMessageId,
      isCreatedByUser: true,
      text: 'Please evaluate this supplier.',
      createdAt: new Date('2026-11-27T06:52:00.000Z'),
    },
    {
      tenantId: input.tenantId,
      user: input.actorId,
      conversationId: input.conversationId,
      messageId: input.responseMessageId,
      parentMessageId: input.sourceMessageId,
      isCreatedByUser: false,
      content: [{ type: 'text', text: 'I found possible supplier leads.' }],
      createdAt: new Date('2026-11-27T06:52:03.000Z'),
    },
  ]);
  await host.finish(req, pending);
  expect(call).toHaveBeenCalledTimes(2);
  expect(call.mock.calls.map(([request]) => request.body.observation.title)).toEqual([
    'Partnership search',
    'Resolve a billing complaint',
  ]);
  expect(
    await methods.listRecoverableMatterPending({
      tenantId: input.tenantId,
      actorId: input.actorId,
      state: 'ready',
      limit: 10,
    }),
  ).toHaveLength(0);
});
test('ready and completion CAS reject changed source revision', async () => {
  const pending = await methods.enqueueMatterPending(input);
  const base = { tenantId: input.tenantId, actorId: input.actorId, pendingId: pending.pendingId };
  const ready = { ...base, sourceRevision: revision, captureDigest: digest };
  expect((await methods.markMatterPendingReady(ready)).state).toBe('ready');
  expect((await methods.markMatterPendingReady(ready)).captureDigest).toBe(digest);
  await expect(
    methods.markMatterPendingReady({ ...ready, captureDigest: revision }),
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
    captureDigest: digest,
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

test('legacy pending records stay pending and legacy completed proof remains queryable', async () => {
  const currentPending = await methods.enqueueMatterPending(input);
  const legacyPending = {
    tenantId: input.tenantId,
    actorId: input.actorId,
    conversationId: input.conversationId,
    sourceMessageId: 'legacy-source',
    responseMessageId: 'legacy-response',
    sourceInstance: input.sourceInstance,
    sourceProjectId: input.sourceProjectId,
    target: input.target,
    sourceRevision: revision,
    signalDigest: digest,
    proofDigest: digest,
    proofCallId: 'legacy-tool-call',
    toolCallIds: ['legacy-tool-call'],
    createdAt: new Date('2026-11-20T00:00:00.000Z'),
    updatedAt: new Date('2026-11-20T00:00:00.000Z'),
  };
  const Model = mongoose.models.MatterPending;
  await Model.collection.insertMany([
    {
      ...legacyPending,
      pendingId: '00000000-0000-4000-8000-000000000101',
      sourceMessageId: 'legacy-source-awaiting',
      responseMessageId: 'legacy-response-awaiting',
      state: 'awaiting',
    },
    {
      ...legacyPending,
      pendingId: '00000000-0000-4000-8000-000000000102',
      sourceMessageId: 'legacy-source-ready',
      responseMessageId: 'legacy-response-ready',
      state: 'ready',
    },
    {
      ...legacyPending,
      pendingId: '00000000-0000-4000-8000-000000000103',
      sourceMessageId: 'legacy-source-completed',
      responseMessageId: 'legacy-response-completed',
      state: 'completed',
    },
  ]);

  const awaiting = await methods.getMatterPending({
    tenantId: input.tenantId,
    actorId: input.actorId,
    pendingId: '00000000-0000-4000-8000-000000000101',
  });
  const ready = await methods.getMatterPending({
    tenantId: input.tenantId,
    actorId: input.actorId,
    pendingId: '00000000-0000-4000-8000-000000000102',
  });
  const completed = await methods.getMatterPending({
    tenantId: input.tenantId,
    actorId: input.actorId,
    pendingId: '00000000-0000-4000-8000-000000000103',
  });
  expect(awaiting?.state).toBe('awaiting');
  expect(ready?.state).toBe('ready');
  expect(awaiting).not.toHaveProperty('observation');
  expect(ready).not.toHaveProperty('policy');
  expect(completed?.legacyCompletionProofValid).toBe(true);

  const recoverableAwaiting = await methods.listRecoverableMatterPending({
    tenantId: input.tenantId,
    actorId: input.actorId,
    limit: 10,
    state: 'awaiting',
  });
  expect(recoverableAwaiting.map((record) => record.pendingId)).toEqual([currentPending.pendingId]);
  expect(recoverableAwaiting.map((record) => record.pendingId)).not.toContain(
    '00000000-0000-4000-8000-000000000101',
  );
  expect(
    await methods.listRecoverableMatterPending({
      tenantId: input.tenantId,
      actorId: input.actorId,
      limit: 10,
      state: 'ready',
    }),
  ).toEqual([]);

  const fail = jest.spyOn(methods, 'failMatterPending');
  const host = createMatterHost({
    sourceInstance: input.sourceInstance,
    pending: methods,
    sourceAccess: async () => ({
      owner: {
        tenantId: input.tenantId,
        riverUserId: input.actorId,
        leafUserId: 'leaf',
        sessionId: 'session',
      },
      projectId: input.sourceProjectId,
    }),
    call: jest.fn(),
  });
  await host.recover({} as never, input.conversationId, currentPending.pendingId);
  expect(fail).not.toHaveBeenCalled();
  expect(
    (
      await methods.getMatterPending({
        tenantId: input.tenantId,
        actorId: input.actorId,
        pendingId: '00000000-0000-4000-8000-000000000101',
      })
    )?.state,
  ).toBe('awaiting');
  expect(
    (
      await methods.getMatterPending({
        tenantId: input.tenantId,
        actorId: input.actorId,
        pendingId: '00000000-0000-4000-8000-000000000102',
      })
    )?.state,
  ).toBe('ready');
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
    await methods.markMatterPendingReady({
      tenantId: input.tenantId,
      actorId: input.actorId,
      pendingId: pending.pendingId,
      sourceRevision: revision,
      captureDigest: digest,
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

test('older single-score observations remain stored but are not silently given an importance score', async () => {
  await methods.enqueueMatterPending(input);
  const Model = mongoose.models.MatterPending;
  const id = '00000000-0000-4000-8000-000000000188';
  await Model.collection.insertOne({
    ...input,
    pendingId: id,
    sourceMessageId: 'old-source',
    responseMessageId: 'old-response',
    observation: {
      kind: 'intent',
      title: 'Older intent',
      intentSummary: 'Prior recorded intent',
      score: 4,
      boundary: 'continue',
    },
    state: 'awaiting',
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const records = await methods.listRecoverableMatterPending({
    tenantId: input.tenantId,
    actorId: input.actorId,
    state: 'awaiting',
    limit: 10,
  });
  expect(records.map((record) => record.pendingId)).not.toContain(id);
  const stored = await Model.collection.findOne({ pendingId: id });
  expect(stored?.observation).toMatchObject({ score: 4 });
  expect(stored?.observation).not.toHaveProperty('importanceScore');
});
