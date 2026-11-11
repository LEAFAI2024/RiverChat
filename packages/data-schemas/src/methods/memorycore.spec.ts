import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { MemoryCoreCaptureRefs, MemoryCoreMethods, MemoryCoreOwner } from '~/types/memorycore';
import { createMemoryCoreCaptureModel, createMemoryCoreOwnerModel } from '~/models/memorycore';
import { SYSTEM_TENANT_ID, tenantStorage } from '~/config/tenantContext';
import { createResourceLockModel } from '~/models/resourceLock';
import { createSharedLinkModel } from '~/models/sharedLink';
import { createConversationMethods } from './conversation';
import { createConversationModel } from '~/models/convo';
import { createMemoryCoreMethods } from './memorycore';
import { createMessageModel } from '~/models/message';

let mongo: MongoMemoryServer;
let methods: MemoryCoreMethods;
const owner: MemoryCoreOwner = { userId: 'user-a', deploymentId: 'configured-service' };
const refs: MemoryCoreCaptureRefs = {
  conversationId: 'conversation-a',
  userMessageId: 'user-message-a',
  responseMessageId: 'assistant-message-a',
};

async function seed(identity: MemoryCoreOwner = owner): Promise<void> {
  await tenantStorage.run({ userId: identity.userId, tenantId: identity.tenantId }, async () => {
    await mongoose.models.Conversation.create({
      conversationId: refs.conversationId,
      endpoint: 'agents',
      user: identity.userId,
      ...(identity.tenantId === undefined ? {} : { tenantId: identity.tenantId }),
    });
    await mongoose.models.Message.create(
      [
        { messageId: refs.userMessageId, isCreatedByUser: true, text: 'I prefer tea.  ' },
        {
          messageId: refs.responseMessageId,
          isCreatedByUser: false,
          parentMessageId: refs.userMessageId,
          content: [
            { type: 'think', think: 'not captured' },
            { type: 'text', text: 'Understood.' },
          ],
        },
      ].map((message) => ({
        ...message,
        user: identity.userId,
        conversationId: refs.conversationId,
        ...(identity.tenantId === undefined ? {} : { tenantId: identity.tenantId }),
      })),
    );
  });
}

async function queue(): Promise<string> {
  await seed();
  const { generation } = await methods.getOrCreateMemoryCoreOwner(owner);
  expect(await methods.enqueueMemoryCoreCapture({ owner, generation, ...refs })).not.toBeNull();
  return generation;
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  createConversationModel(mongoose);
  createMessageModel(mongoose);
  createResourceLockModel(mongoose);
  createSharedLinkModel(mongoose);
  createMemoryCoreOwnerModel(mongoose);
  createMemoryCoreCaptureModel(mongoose);
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
}, 120_000);

beforeEach(async () => {
  await Promise.all(Object.values(mongoose.models).map((model) => model.deleteMany({})));
  methods = createMemoryCoreMethods(mongoose);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

it('persists one random generation across factories, concurrent first requests and reconnect', async () => {
  const rows = await Promise.all(
    Array.from({ length: 8 }, () => methods.getOrCreateMemoryCoreOwner(owner)),
  );
  expect(new Set(rows.map((row) => row.generation)).size).toBe(1);
  const row = rows[0];
  expect(row.generation).toMatch(/^[a-f0-9-]{36}$/);
  expect(row.namespace).toBe(
    createHash('sha256')
      .update(JSON.stringify([owner.deploymentId, null, owner.userId, row.generation]))
      .digest('hex'),
  );
  expect(row.createdAt).toBeInstanceOf(Date);
  await mongoose.disconnect();
  await mongoose.connect(mongo.getUri());
  methods = createMemoryCoreMethods(mongoose);
  expect(await methods.getOrCreateMemoryCoreOwner(owner)).toEqual(row);
});

it('requires explicit deployment/user and distinguishes absent tenant from null and real tenant', async () => {
  await expect(methods.getOrCreateMemoryCoreOwner({ ...owner, deploymentId: '' })).rejects.toThrow(
    'INVALID_ARGUMENT',
  );
  await expect(methods.getOrCreateMemoryCoreOwner({ ...owner, userId: '' })).rejects.toThrow(
    'INVALID_ARGUMENT',
  );
  await expect(methods.getOrCreateMemoryCoreOwner({ ...owner, tenantId: '' })).rejects.toThrow(
    'INVALID_ARGUMENT',
  );
  await expect(
    methods.getOrCreateMemoryCoreOwner({ ...owner, tenantId: SYSTEM_TENANT_ID }),
  ).rejects.toThrow('INVALID_OWNER');
  const native = await methods.getOrCreateMemoryCoreOwner(owner);
  const tenant = await methods.getOrCreateMemoryCoreOwner({ ...owner, tenantId: 'tenant-a' });
  const deployment = await methods.getOrCreateMemoryCoreOwner({
    ...owner,
    deploymentId: 'other-service',
  });
  expect(new Set([native.namespace, tenant.namespace, deployment.namespace]).size).toBe(3);
  expect(
    await methods.isMemoryCoreGenerationCurrent({
      owner: { ...owner, tenantId: 'tenant-a' },
      generation: native.generation,
    }),
  ).toBe(false);
  await mongoose.models.MemoryCoreOwner.updateOne(
    { generation: native.generation },
    { $set: { tenantId: null } },
  );
  expect(
    await methods.isMemoryCoreGenerationCurrent({ owner, generation: native.generation }),
  ).toBe(false);
});

it('refuses conflicting ambient owner or tenant contexts', async () => {
  await expect(
    tenantStorage.run({ userId: 'user-b' }, async () => methods.getOrCreateMemoryCoreOwner(owner)),
  ).rejects.toThrow('OWNER_MISMATCH');
  await expect(
    tenantStorage.run({ tenantId: 'tenant-b' }, async () =>
      methods.getOrCreateMemoryCoreOwner(owner),
    ),
  ).rejects.toThrow('OWNER_MISMATCH');
});

it('returns exact current texts and timestamps; stores references and hashes without plaintext', async () => {
  const generation = await queue();
  const source = await methods.getMemoryCoreCaptureSources({ owner, generation, ...refs });
  expect(source?.messages.map((message) => message.text)).toEqual([
    'I prefer tea.  ',
    'Understood.',
  ]);
  expect(source?.messages[0].updatedAt).toBeInstanceOf(Date);
  const records = await methods.listMemoryCoreCaptures({ owner, generation, limit: 10 });
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({
    ...refs,
    state: 'pending',
    attempts: 0,
    contentHash: source?.contentHash,
  });
  const raw = await mongoose.models.MemoryCoreCapture.findOne({}).lean();
  expect(JSON.stringify(raw)).not.toContain('I prefer tea');
  expect(JSON.stringify(raw)).not.toContain('Understood');
  expect(raw).not.toHaveProperty('messages');
  expect(
    await methods.getMemoryCoreCaptureSources({
      owner,
      generation,
      ...refs,
      expectedContentHash: 'wrong',
    }),
  ).toBeNull();
});

it('deduplicates concurrent enqueue and refuses a changed source under the same response/generation', async () => {
  const generation = await queue();
  const rows = await Promise.all(
    Array.from({ length: 5 }, () =>
      methods.enqueueMemoryCoreCapture({ owner, generation, ...refs }),
    ),
  );
  expect(new Set(rows.map((row) => row?.id)).size).toBe(1);
  const contentHash = rows[0]!.contentHash;
  await mongoose.models.Message.updateOne(
    { messageId: refs.userMessageId },
    { $set: { text: 'Corrected text' } },
  );
  expect(
    await methods.getMemoryCoreCaptureSources({
      owner,
      generation,
      ...refs,
      expectedContentHash: contentHash,
    }),
  ).toBeNull();
  expect(await methods.enqueueMemoryCoreCapture({ owner, generation, ...refs })).toBeNull();
});

it.each([
  ['unfinished', true],
  ['error', true],
  ['isTemporary', true],
  ['expiredAt', new Date(0)],
  ['privateText', 'encrypted'],
  ['privacyRevision', 'protected'],
])('rejects ineligible message %s', async (field, value) => {
  const generation = await queue();
  await mongoose.models.Message.updateOne(
    { messageId: refs.responseMessageId },
    { $set: { [field]: value } },
  );
  expect(await methods.getMemoryCoreCaptureSources({ owner, generation, ...refs })).toBeNull();
  expect(await methods.enqueueMemoryCoreCapture({ owner, generation, ...refs })).toBeNull();
});

it.each(['isTemporary', 'expiredAt'])(
  'rejects temporary or expired conversation %s',
  async (field) => {
    const generation = await queue();
    await mongoose.models.Conversation.updateOne(
      { conversationId: refs.conversationId },
      { $set: { [field]: field === 'expiredAt' ? new Date(0) : true } },
    );
    expect(await methods.getMemoryCoreCaptureSources({ owner, generation, ...refs })).toBeNull();
  },
);

it('rejects missing, mismatched-parent, foreign-user and foreign-tenant sources including exact IDs', async () => {
  const generation = await queue();
  const tenantOwner = { ...owner, tenantId: 'tenant-a' };
  const tenantGeneration = (await methods.getOrCreateMemoryCoreOwner(tenantOwner)).generation;
  expect(
    await methods.getMemoryCoreCaptureSources({
      owner: tenantOwner,
      generation: tenantGeneration,
      ...refs,
    }),
  ).toBeNull();
  const foreignOwner = { ...owner, userId: 'user-b' };
  const foreignGeneration = (await methods.getOrCreateMemoryCoreOwner(foreignOwner)).generation;
  expect(
    await methods.getMemoryCoreCaptureSources({
      owner: foreignOwner,
      generation: foreignGeneration,
      ...refs,
    }),
  ).toBeNull();
  await mongoose.models.Message.updateOne(
    { messageId: refs.responseMessageId },
    { $set: { parentMessageId: 'other' } },
  );
  expect(await methods.getMemoryCoreCaptureSources({ owner, generation, ...refs })).toBeNull();
  await mongoose.models.Message.deleteOne({ messageId: refs.userMessageId });
  expect(await methods.getMemoryCoreCaptureSources({ owner, generation, ...refs })).toBeNull();
});

it('grants one live claim and rejects wrong/expired lease and duplicate settlement', async () => {
  const generation = await queue();
  const claims = await Promise.all(
    Array.from({ length: 5 }, () =>
      methods.claimMemoryCoreCapture({ owner, generation, leaseMs: 60_000, maxAttempts: 3 }),
    ),
  );
  const claimed = claims.find((claim) => claim !== null)!;
  expect(claims.filter(Boolean)).toHaveLength(1);
  expect(claimed.attempts).toBe(1);
  const settlement = {
    owner,
    generation,
    captureId: claimed.id,
    leaseToken: claimed.leaseToken!,
    outcome: { state: 'delivered' as const },
  };
  expect(await methods.settleMemoryCoreCapture({ ...settlement, leaseToken: 'wrong' })).toBe(false);
  expect(await methods.settleMemoryCoreCapture(settlement)).toBe(true);
  expect(await methods.settleMemoryCoreCapture(settlement)).toBe(false);
});

it('renews active leases and converts expired sending work to non-retryable unknown', async () => {
  const generation = await queue();
  const claim = (await methods.claimMemoryCoreCapture({
    owner,
    generation,
    leaseMs: 60_000,
    maxAttempts: 3,
  }))!;
  const leaseToken = claim.leaseToken!;
  expect(
    await methods.renewMemoryCoreCaptureLease({
      owner,
      generation,
      captureId: claim.id,
      leaseToken: 'wrong-token',
      leaseMs: 60_000,
    }),
  ).toBe(false);
  expect(
    await methods.renewMemoryCoreCaptureLease({
      owner,
      generation,
      captureId: claim.id,
      leaseToken,
      leaseMs: 60_000,
    }),
  ).toBe(true);
  expect(
    await methods.markMemoryCoreCaptureSending({
      owner,
      generation,
      captureId: claim.id,
      leaseToken: 'wrong-token',
    }),
  ).toBe(false);
  expect(
    await methods.markMemoryCoreCaptureSending({
      owner,
      generation,
      captureId: claim.id,
      leaseToken,
    }),
  ).toBe(true);
  expect(
    await methods.claimMemoryCoreCapture({ owner, generation, leaseMs: 60_000, maxAttempts: 3 }),
  ).toBeNull();

  await mongoose.models.MemoryCoreCapture.updateOne(
    { _id: claim.id },
    { $set: { leaseExpiresAt: new Date(0) } },
  );
  expect(
    await methods.claimMemoryCoreCapture({ owner, generation, leaseMs: 60_000, maxAttempts: 3 }),
  ).toBeNull();
  const expired = (await methods.listMemoryCoreCaptures({ owner, generation, limit: 5 }))[0];
  expect(expired).toMatchObject({
    state: 'unknown',
    errorCode: 'MEMORY_CAPTURE_OUTCOME_UNKNOWN',
  });
  expect(expired.retryAt).toBeUndefined();
  expect(expired.leaseToken).toBeUndefined();
});

it('keeps ambiguous external writes out of automatic retries until explicitly reconciled', async () => {
  const generation = await queue();
  const claim = (await methods.claimMemoryCoreCapture({
    owner,
    generation,
    leaseMs: 60_000,
    maxAttempts: 3,
  }))!;
  expect(
    await methods.settleMemoryCoreCapture({
      owner,
      generation,
      captureId: claim.id,
      leaseToken: claim.leaseToken!,
      outcome: { state: 'unknown', errorCode: 'MEMORY_CAPTURE_OUTCOME_UNKNOWN' },
    }),
  ).toBe(true);
  expect(
    await methods.claimMemoryCoreCapture({ owner, generation, leaseMs: 60_000, maxAttempts: 3 }),
  ).toBeNull();
  expect(
    await methods.reconcileMemoryCoreCapture({
      owner: { ...owner, userId: 'different-owner' },
      generation,
      captureId: claim.id,
      resolution: 'confirmed_not_accepted',
      reconciliationRef: 'provider-check-123',
    }),
  ).toBe(false);
  expect(
    await methods.reconcileMemoryCoreCapture({
      owner,
      generation,
      captureId: claim.id,
      resolution: 'confirmed_not_accepted',
      reconciliationRef: 'provider-check-123',
    }),
  ).toBe(true);

  const requeued = (await methods.claimMemoryCoreCapture({
    owner,
    generation,
    leaseMs: 60_000,
    maxAttempts: 3,
  }))!;
  expect(requeued).toMatchObject({
    id: claim.id,
    state: 'claimed',
    attempts: 1,
    reconciliationRef: 'provider-check-123',
  });
});

it('marks ambiguous writes delivered without resending after provider confirmation', async () => {
  const generation = await queue();
  const claim = (await methods.claimMemoryCoreCapture({
    owner,
    generation,
    leaseMs: 60_000,
    maxAttempts: 3,
  }))!;
  await methods.settleMemoryCoreCapture({
    owner,
    generation,
    captureId: claim.id,
    leaseToken: claim.leaseToken!,
    outcome: { state: 'unknown', errorCode: 'MEMORY_CAPTURE_OUTCOME_UNKNOWN' },
  });
  expect(
    await methods.reconcileMemoryCoreCapture({
      owner,
      generation,
      captureId: claim.id,
      resolution: 'confirmed_delivered',
      reconciliationRef: 'provider-check-456',
    }),
  ).toBe(true);
  expect(
    await methods.claimMemoryCoreCapture({ owner, generation, leaseMs: 60_000, maxAttempts: 3 }),
  ).toBeNull();
  expect((await methods.listMemoryCoreCaptures({ owner, generation, limit: 5 }))[0]).toMatchObject({
    state: 'delivered',
    reconciledAt: expect.any(Date),
    reconciliationRef: 'provider-check-456',
  });
});

it('reclaims expired leases with a new token and honors bounded scheduled retries', async () => {
  const generation = await queue();
  const first = (await methods.claimMemoryCoreCapture({
    owner,
    generation,
    leaseMs: 60_000,
    maxAttempts: 3,
  }))!;
  await mongoose.models.MemoryCoreCapture.updateOne(
    { _id: first.id },
    { $set: { leaseExpiresAt: new Date(0) } },
  );
  expect(
    await methods.settleMemoryCoreCapture({
      owner,
      generation,
      captureId: first.id,
      leaseToken: first.leaseToken!,
      outcome: { state: 'delivered' },
    }),
  ).toBe(false);
  const second = (await methods.claimMemoryCoreCapture({
    owner,
    generation,
    leaseMs: 60_000,
    maxAttempts: 3,
  }))!;
  expect(second.leaseToken).not.toBe(first.leaseToken);
  expect(second.attempts).toBe(2);
  expect(
    await methods.settleMemoryCoreCapture({
      owner,
      generation,
      captureId: second.id,
      leaseToken: second.leaseToken!,
      outcome: {
        state: 'failed',
        errorCode: 'REMOTE_FAILED',
        retryAt: new Date(Date.now() + 60_000),
      },
    }),
  ).toBe(true);
  expect(
    await methods.claimMemoryCoreCapture({ owner, generation, leaseMs: 60_000, maxAttempts: 3 }),
  ).toBeNull();
  await mongoose.models.MemoryCoreCapture.updateOne(
    { _id: first.id },
    { $set: { retryAt: new Date(0) } },
  );
  const third = (await methods.claimMemoryCoreCapture({
    owner,
    generation,
    leaseMs: 60_000,
    maxAttempts: 3,
  }))!;
  expect(third.attempts).toBe(3);
  await mongoose.models.MemoryCoreCapture.updateOne(
    { _id: first.id },
    { $set: { leaseExpiresAt: new Date(0) } },
  );
  expect(
    await methods.claimMemoryCoreCapture({ owner, generation, leaseMs: 60_000, maxAttempts: 3 }),
  ).toBeNull();
  expect((await methods.listMemoryCoreCaptures({ owner, generation, limit: 10 }))[0]).toMatchObject(
    { state: 'failed', attempts: 3, errorCode: 'LEASE_EXPIRED' },
  );
});

it('rotates with CAS and immediately suppresses all old-generation paths and lease settlements', async () => {
  const generation = await queue();
  const claim = (await methods.claimMemoryCoreCapture({
    owner,
    generation,
    leaseMs: 60_000,
    maxAttempts: 3,
  }))!;
  const previous = await methods.getOrCreateMemoryCoreOwner(owner);
  const rotated = (await methods.rotateMemoryCoreGeneration({
    owner,
    expectedGeneration: generation,
  }))!;
  expect(rotated.namespace).not.toBe(previous.namespace);
  expect(
    await methods.rotateMemoryCoreGeneration({ owner, expectedGeneration: generation }),
  ).toBeNull();
  expect(await methods.isMemoryCoreGenerationCurrent({ owner, generation })).toBe(false);
  expect(await methods.enqueueMemoryCoreCapture({ owner, generation, ...refs })).toBeNull();
  expect(
    await methods.claimMemoryCoreCapture({ owner, generation, leaseMs: 60_000, maxAttempts: 3 }),
  ).toBeNull();
  expect(await methods.getMemoryCoreCaptureSources({ owner, generation, ...refs })).toBeNull();
  expect(await methods.listMemoryCoreCaptures({ owner, generation, limit: 10 })).toEqual([]);
  expect(
    await methods.settleMemoryCoreCapture({
      owner,
      generation,
      captureId: claim.id,
      leaseToken: claim.leaseToken!,
      outcome: { state: 'delivered' },
    }),
  ).toBe(false);
  const next = (await methods.enqueueMemoryCoreCapture({
    owner,
    generation: rotated.generation,
    ...refs,
  }))!;
  expect(next.idempotencyKey).not.toBe(claim.idempotencyKey);
});

it('paginates only the requested current owner and generation', async () => {
  const generation = await queue();
  const first = (await methods.listMemoryCoreCaptures({ owner, generation, limit: 1 }))[0];
  expect(
    await methods.listMemoryCoreCaptures({ owner, generation, limit: 1, afterId: first.id }),
  ).toEqual([]);
  const other = { ...owner, deploymentId: 'other-deployment' };
  const otherGeneration = (await methods.getOrCreateMemoryCoreOwner(other)).generation;
  expect(
    await methods.listMemoryCoreCaptures({ owner: other, generation: otherGeneration, limit: 10 }),
  ).toEqual([]);
  await expect(methods.listMemoryCoreCaptures({ owner, generation, limit: 0 })).rejects.toThrow(
    'INVALID_ARGUMENT',
  );
  await expect(
    methods.claimMemoryCoreCapture({ owner, generation, leaseMs: 0, maxAttempts: 1 }),
  ).rejects.toThrow('INVALID_ARGUMENT');
});

it('propagates database failures instead of returning missing or delivered', async () => {
  const generation = await queue();
  const disconnected = new mongoose.Mongoose();
  disconnected.set('bufferCommands', false);
  const isolated = createMemoryCoreMethods(disconnected);
  await expect(isolated.isMemoryCoreGenerationCurrent({ owner, generation })).rejects.toThrow();
});

it('reads a real tenant only under its authenticated owner and excludes null-tenant sources', async () => {
  const identity = { ...owner, tenantId: 'tenant-a' };
  await seed(identity);
  const { generation } = await methods.getOrCreateMemoryCoreOwner(identity);
  expect(
    await methods.getMemoryCoreCaptureSources({ owner: identity, generation, ...refs }),
  ).not.toBeNull();
  const native = await methods.getOrCreateMemoryCoreOwner(owner);
  await tenantStorage.run({ tenantId: SYSTEM_TENANT_ID }, async () => {
    await mongoose.models.Message.updateMany({}, { $set: { tenantId: null } });
    await mongoose.models.Conversation.updateMany({}, { $set: { tenantId: null } });
  });
  expect(
    await methods.getMemoryCoreCaptureSources({ owner, generation: native.generation, ...refs }),
  ).toBeNull();
});

it('preserves logical versions on timestamp-only changes but invalidates conversation deletion', async () => {
  const generation = await queue();
  const source = (await methods.getMemoryCoreCaptureSources({ owner, generation, ...refs }))!;
  await mongoose.models.Message.updateOne(
    { messageId: refs.userMessageId },
    { $set: { updatedAt: new Date(source.messages[0].updatedAt.getTime() + 1000) } },
    { timestamps: false },
  );
  expect(
    await methods.getMemoryCoreCaptureSources({
      owner,
      generation,
      ...refs,
      expectedContentHash: source.contentHash,
    }),
  ).toMatchObject({ contentHash: source.contentHash });
  await mongoose.models.Conversation.deleteOne({ conversationId: refs.conversationId });
  expect(await methods.getMemoryCoreCaptureSources({ owner, generation, ...refs })).toBeNull();
});

it('does not retry a permanent failure or accept exception text as an error code', async () => {
  const generation = await queue();
  const claim = (await methods.claimMemoryCoreCapture({
    owner,
    generation,
    leaseMs: 60_000,
    maxAttempts: 3,
  }))!;
  const input = { owner, generation, captureId: claim.id, leaseToken: claim.leaseToken! };
  await expect(
    methods.settleMemoryCoreCapture({
      ...input,
      outcome: { state: 'failed', errorCode: 'remote response included private text' },
    }),
  ).rejects.toThrow('INVALID_ARGUMENT');
  expect(
    await methods.settleMemoryCoreCapture({
      ...input,
      outcome: { state: 'failed', errorCode: 'SOURCE_CHANGED' },
    }),
  ).toBe(true);
  expect(
    await methods.claimMemoryCoreCapture({ owner, generation, leaseMs: 60_000, maxAttempts: 3 }),
  ).toBeNull();
});

it('serializes concurrent rotation and enqueue without exposing old-generation work', async () => {
  await seed();
  const { generation } = await methods.getOrCreateMemoryCoreOwner(owner);
  const results = await Promise.all([
    methods.rotateMemoryCoreGeneration({ owner, expectedGeneration: generation }),
    methods.enqueueMemoryCoreCapture({ owner, generation, ...refs }),
    methods.claimMemoryCoreCapture({ owner, generation, leaseMs: 60_000, maxAttempts: 3 }),
  ]);
  expect(results[0]).not.toBeNull();
  expect(await methods.isMemoryCoreGenerationCurrent({ owner, generation })).toBe(false);
  expect(await methods.listMemoryCoreCaptures({ owner, generation, limit: 10 })).toEqual([]);
  expect(await methods.getMemoryCoreCaptureSources({ owner, generation, ...refs })).toBeNull();
});

it('invalidates recall for the entire current scope when any delivered source changes or disappears', async () => {
  const generation = await queue();
  const claim = (await methods.claimMemoryCoreCapture({
    owner,
    generation,
    leaseMs: 60_000,
    maxAttempts: 3,
  }))!;
  await methods.settleMemoryCoreCapture({
    owner,
    generation,
    captureId: claim.id,
    leaseToken: claim.leaseToken!,
    outcome: { state: 'delivered' },
  });
  expect(await methods.isMemoryCoreScopeCurrent({ owner, generation, maxRecords: 10 })).toBe(true);
  await mongoose.models.Message.updateOne(
    { messageId: refs.userMessageId },
    { $set: { text: 'Changed during service recall' } },
  );
  expect(await methods.isMemoryCoreScopeCurrent({ owner, generation, maxRecords: 10 })).toBe(false);
  await mongoose.models.Message.deleteOne({ messageId: refs.userMessageId });
  expect(await methods.isMemoryCoreScopeCurrent({ owner, generation, maxRecords: 10 })).toBe(false);
  const rotated = (await methods.rotateMemoryCoreGeneration({
    owner,
    expectedGeneration: generation,
  }))!;
  expect(await methods.isMemoryCoreScopeCurrent({ owner, generation, maxRecords: 10 })).toBe(false);
  expect(
    await methods.isMemoryCoreScopeCurrent({
      owner,
      generation: rotated.generation,
      maxRecords: 10,
    }),
  ).toBe(true);
});

it('does not approve a partial source scan, even when the unchecked row belongs to the same owner', async () => {
  const generation = await queue();
  const second = { ...refs, responseMessageId: 'assistant-message-b' };
  await mongoose.models.Message.create({
    ...second,
    messageId: second.responseMessageId,
    user: owner.userId,
    isCreatedByUser: false,
    parentMessageId: refs.userMessageId,
    text: 'Second completed response',
  });
  await methods.enqueueMemoryCoreCapture({ owner, generation, ...second });
  expect(await methods.isMemoryCoreScopeCurrent({ owner, generation, maxRecords: 1 })).toBe(false);
  expect(await methods.validateMemoryCoreScope({ owner, generation, maxRecords: 1 })).toEqual({
    ok: false,
    code: 'SOURCE_VALIDATION_LIMIT_EXCEEDED',
  });
  expect(await methods.isMemoryCoreScopeCurrent({ owner, generation, maxRecords: 2 })).toBe(true);
  await expect(
    methods.isMemoryCoreScopeCurrent({ owner, generation, maxRecords: 0 }),
  ).rejects.toThrow('INVALID_ARGUMENT');
});

it('rejects generic Memory capture after an existing owner conversation reads private Email', async () => {
  const emailOwner = { ...owner, tenantId: 'email-tenant' };
  const projectId = new mongoose.Types.ObjectId().toHexString();
  await tenantStorage.run({ tenantId: emailOwner.tenantId, userId: owner.userId }, async () => {
    await seed(emailOwner);
    await mongoose.models.Conversation.updateOne(
      { conversationId: refs.conversationId },
      { $set: { chatProjectId: projectId } },
    );
    const { generation } = await methods.getOrCreateMemoryCoreOwner(emailOwner);
    const input = { owner: emailOwner, generation, ...refs };
    expect(await methods.enqueueMemoryCoreCapture(input)).not.toBeNull();

    const { protectPrivateEmailConversation, isUnclassifiedConversation } =
      createConversationMethods(mongoose);
    await expect(isUnclassifiedConversation(emailOwner.userId, refs.conversationId)).resolves.toBe(
      true,
    );
    await expect(isUnclassifiedConversation('other', refs.conversationId)).resolves.toBe(false);
    const scope = {
      tenantId: emailOwner.tenantId,
      userId: emailOwner.userId,
      projectId,
      conversationId: refs.conversationId,
    };
    await expect(protectPrivateEmailConversation({ ...scope, userId: 'other' })).resolves.toBe(
      false,
    );
    await expect(protectPrivateEmailConversation({ ...scope, projectId: 'other' })).resolves.toBe(
      false,
    );
    await expect(protectPrivateEmailConversation(scope)).resolves.toBe(true);

    await expect(isUnclassifiedConversation(emailOwner.userId, refs.conversationId)).resolves.toBe(
      false,
    );
    await expect(methods.enqueueMemoryCoreCapture(input)).resolves.toBeNull();
    await expect(methods.validateMemoryCoreCaptureSources(input)).resolves.toEqual({
      ok: false,
      code: 'SOURCE_PRIVATE_EMAIL',
    });
    await expect(
      methods.validateMemoryCoreScope({ owner: emailOwner, generation, maxRecords: 10 }),
    ).resolves.toEqual({ ok: true });
    const claimed = await methods.claimMemoryCoreCapture({
      owner: emailOwner,
      generation,
      leaseMs: 60_000,
      maxAttempts: 3,
    });
    expect(claimed?.leaseToken).toBeDefined();
    await expect(
      methods.settleMemoryCoreCapture({
        owner: emailOwner,
        generation,
        captureId: claimed!.id,
        leaseToken: claimed!.leaseToken!,
        outcome: { state: 'failed', errorCode: 'MEMORY_SOURCE_PRIVATE_EMAIL_NOT_SENT' },
      }),
    ).resolves.toBe(true);
    await expect(
      methods.validateMemoryCoreScope({ owner: emailOwner, generation, maxRecords: 10 }),
    ).resolves.toEqual({ ok: true });
  });
});

it('returns typed protection, version, absence and stale-generation source failures', async () => {
  const generation = await queue();
  const input = { owner, generation, ...refs };
  expect((await methods.validateMemoryCoreCaptureSources(input)).ok).toBe(true);
  expect(
    await methods.validateMemoryCoreCaptureSources({ ...input, expectedContentHash: 'wrong' }),
  ).toEqual({ ok: false, code: 'SOURCE_VERSION_MISMATCH' });
  await mongoose.models.Message.updateOne(
    { messageId: refs.userMessageId },
    { $set: { privacyRevision: 'protected-owner-text' } },
  );
  expect(await methods.validateMemoryCoreCaptureSources(input)).toEqual({
    ok: false,
    code: 'SOURCE_PROTECTED',
  });
  expect(await methods.validateMemoryCoreScope({ owner, generation, maxRecords: 10 })).toEqual({
    ok: false,
    code: 'SOURCE_PROTECTED',
  });
  await mongoose.models.Message.deleteOne({ messageId: refs.userMessageId });
  expect(await methods.validateMemoryCoreCaptureSources(input)).toEqual({
    ok: false,
    code: 'SOURCE_UNAVAILABLE',
  });
  await methods.rotateMemoryCoreGeneration({ owner, expectedGeneration: generation });
  expect(await methods.validateMemoryCoreCaptureSources(input)).toEqual({
    ok: false,
    code: 'STALE_GENERATION',
  });
});

it('batches source validation without N+1 queries and ignores incidental usage metadata', async () => {
  const generation = await queue();
  const second = { ...refs, responseMessageId: 'assistant-message-b' };
  await mongoose.models.Message.create({
    messageId: second.responseMessageId,
    conversationId: refs.conversationId,
    user: owner.userId,
    isCreatedByUser: false,
    parentMessageId: refs.userMessageId,
    text: 'Another completed response',
  });
  await methods.enqueueMemoryCoreCapture({ owner, generation, ...second });
  await mongoose.models.Message.updateMany(
    {},
    { $set: { metadata: { usage: { input_tokens: 100 } } } },
  );
  const messages = jest.spyOn(mongoose.models.Message, 'find');
  const conversations = jest.spyOn(mongoose.models.Conversation, 'find');
  expect(await methods.validateMemoryCoreScope({ owner, generation, maxRecords: 10 })).toEqual({
    ok: true,
  });
  expect(messages).toHaveBeenCalledTimes(1);
  expect(conversations).toHaveBeenCalledTimes(1);
});

it('enumerates only current deployment owners with due work and supports restart-safe pagination', async () => {
  const generation = await queue();
  const other = { userId: 'user-b', tenantId: 'tenant-a', deploymentId: owner.deploymentId };
  await seed(other);
  const otherGeneration = (await methods.getOrCreateMemoryCoreOwner(other)).generation;
  await methods.enqueueMemoryCoreCapture({ owner: other, generation: otherGeneration, ...refs });
  const otherService = { ...owner, deploymentId: 'other-service' };
  const serviceGeneration = (await methods.getOrCreateMemoryCoreOwner(otherService)).generation;
  await methods.enqueueMemoryCoreCapture({
    owner: otherService,
    generation: serviceGeneration,
    ...refs,
  });
  const first = await methods.listMemoryCorePendingOwners({
    deploymentId: owner.deploymentId,
    limit: 1,
  });
  expect(first).toHaveLength(1);
  expect(first[0]).toMatchObject({ ...owner, generation });
  const second = await createMemoryCoreMethods(mongoose).listMemoryCorePendingOwners({
    deploymentId: owner.deploymentId,
    limit: 1,
    afterId: first[0].id,
  });
  expect(second).toHaveLength(1);
  expect(second[0]).toMatchObject({ ...other, generation: otherGeneration });
  expect(
    await methods.listMemoryCorePendingOwners({
      deploymentId: owner.deploymentId,
      limit: 1,
      afterId: second[0].id,
    }),
  ).toEqual([]);
  await methods.rotateMemoryCoreGeneration({ owner, expectedGeneration: generation });
  expect(
    await methods.listMemoryCorePendingOwners({ deploymentId: owner.deploymentId, limit: 10 }),
  ).toHaveLength(1);
  await expect(
    tenantStorage.run({ userId: owner.userId }, async () =>
      methods.listMemoryCorePendingOwners({ deploymentId: owner.deploymentId, limit: 10 }),
    ),
  ).rejects.toThrow('WORKER_CONTEXT_REQUIRED');
});

it('enumerates expired leases and due failures but not live claims, delivered or future retries', async () => {
  const generation = await queue();
  const input = { deploymentId: owner.deploymentId, limit: 10 };
  let claim = (await methods.claimMemoryCoreCapture({
    owner,
    generation,
    leaseMs: 60_000,
    maxAttempts: 3,
  }))!;
  expect(await methods.listMemoryCorePendingOwners(input)).toEqual([]);
  await mongoose.models.MemoryCoreCapture.updateOne(
    { _id: claim.id },
    { $set: { leaseExpiresAt: new Date(0) } },
  );
  expect(await methods.listMemoryCorePendingOwners(input)).toHaveLength(1);
  claim = (await methods.claimMemoryCoreCapture({
    owner,
    generation,
    leaseMs: 60_000,
    maxAttempts: 3,
  }))!;
  await methods.settleMemoryCoreCapture({
    owner,
    generation,
    captureId: claim.id,
    leaseToken: claim.leaseToken!,
    outcome: {
      state: 'failed',
      errorCode: 'REMOTE_FAILED',
      retryAt: new Date(Date.now() + 60_000),
    },
  });
  expect(await methods.listMemoryCorePendingOwners(input)).toEqual([]);
  await mongoose.models.MemoryCoreCapture.updateOne(
    { _id: claim.id },
    { $set: { retryAt: new Date(0) } },
  );
  expect(await methods.listMemoryCorePendingOwners(input)).toHaveLength(1);
  claim = (await methods.claimMemoryCoreCapture({
    owner,
    generation,
    leaseMs: 60_000,
    maxAttempts: 3,
  }))!;
  await methods.settleMemoryCoreCapture({
    owner,
    generation,
    captureId: claim.id,
    leaseToken: claim.leaseToken!,
    outcome: { state: 'delivered' },
  });
  expect(await methods.listMemoryCorePendingOwners(input)).toEqual([]);
});

it('retires exhausted scheduled retries so the scheduler does not rediscover unclaimable work', async () => {
  const generation = await queue();
  const claim = (await methods.claimMemoryCoreCapture({
    owner,
    generation,
    leaseMs: 60_000,
    maxAttempts: 1,
  }))!;
  await methods.settleMemoryCoreCapture({
    owner,
    generation,
    captureId: claim.id,
    leaseToken: claim.leaseToken!,
    outcome: { state: 'failed', errorCode: 'REMOTE_FAILED', retryAt: new Date(0) },
  });
  expect(
    await methods.claimMemoryCoreCapture({ owner, generation, leaseMs: 60_000, maxAttempts: 1 }),
  ).toBeNull();
  expect(
    await methods.listMemoryCorePendingOwners({ deploymentId: owner.deploymentId, limit: 10 }),
  ).toEqual([]);
  expect((await methods.listMemoryCoreCaptures({ owner, generation, limit: 10 }))[0]).toMatchObject(
    { state: 'failed', errorCode: 'RETRY_EXHAUSTED' },
  );
});
