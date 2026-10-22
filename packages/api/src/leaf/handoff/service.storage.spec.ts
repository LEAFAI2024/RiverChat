import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, createModels } from '@librechat/data-schemas';
import type { WorkOrderDetailResponse } from 'librechat-data-provider';
import type { AuthContext } from '../foundation/types';
import { WorkHandoffService } from './service';

const sender: AuthContext = {
  tenantId: 'team-one',
  riverUserId: new mongoose.Types.ObjectId().toString(),
  leafUserId: '11',
  sessionId: 'sender-session',
};
const recipient: AuthContext = {
  tenantId: 'team-one',
  riverUserId: new mongoose.Types.ObjectId().toString(),
  leafUserId: '22',
  sessionId: 'recipient-session',
};
const unrelated: AuthContext = {
  tenantId: 'team-one',
  riverUserId: new mongoose.Types.ObjectId().toString(),
  leafUserId: '33',
  sessionId: 'unrelated-session',
};
const replacement: AuthContext = {
  tenantId: 'team-one',
  riverUserId: new mongoose.Types.ObjectId().toString(),
  leafUserId: '44',
  sessionId: 'replacement-session',
};
const models = createModels(mongoose);
const methods = createMethods(mongoose);
let mongo: MongoMemoryServer;
let source: WorkOrderDetailResponse;
let recipientAuthorized = true;

const createService = () =>
  new WorkHandoffService({
    store: methods,
    drafts: methods,
    workOrders: {
      get: async (actor, groupId, workOrderId) => {
        if (
          groupId !== '764' ||
          workOrderId !== '1164' ||
          actor.tenantId !== sender.tenantId ||
          actor.riverUserId === unrelated.riverUserId ||
          (actor.riverUserId === recipient.riverUserId && !recipientAuthorized)
        ) {
          throw new Error('SYNTHETIC_WORK_ORDER_NOT_AUTHORIZED');
        }
        return source;
      },
      users: async (_actor, groupId) => ({
        groupId,
        sourceReadAt: '2026-10-22T00:00:00.000Z',
        completeness: 'source_limited' as const,
        limit: 200 as const,
        users: [{ id: 44, name: 'Replacement colleague', roles: [] }],
      }),
    },
    recipientBindings: async (_tenantId, _groupId, leafUserIds) =>
      leafUserIds.includes('44')
        ? [{ leafUserId: '44', riverUserId: replacement.riverUserId }]
        : [],
    findRecipient: async (tenantId, userId) =>
      tenantId === sender.tenantId &&
      (userId === recipient.riverUserId || userId === replacement.riverUserId)
        ? {
            tenantId,
            provider: 'leaf',
            leafUserId:
              userId === recipient.riverUserId ? recipient.leafUserId : replacement.leafUserId,
          }
        : null,
    canUseAgent: async (actor, agentId) =>
      (actor.userId === sender.riverUserId && agentId === 'work-agent') ||
      ((actor.userId === recipient.riverUserId || actor.userId === replacement.riverUserId) &&
        agentId === 'service-agent'),
    canReceiveWork: async (actor, groupId, workOrderId) =>
      actor.tenantId === sender.tenantId &&
      groupId === '764' &&
      workOrderId === '1164' &&
      (actor.userId === sender.riverUserId ||
        (actor.userId === recipient.riverUserId && recipientAuthorized) ||
        actor.userId === replacement.riverUserId),
    leaseMs: 60_000,
  });
const service = createService();

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all([models.WorkHandoff.init(), models.WorkHandoffDraft.init()]);
});

beforeEach(() => {
  recipientAuthorized = true;
  source = {
    groupId: '764',
    sourceReadAt: '2026-10-22T00:00:00.000Z',
    completeness: 'full',
    order: {
      id: 1164,
      groupId: '764',
      title: 'Equipment replaced; testing pending',
      status: 'pending',
      priority: 'medium',
      createdBy: 'system',
    },
  };
});

afterEach(async () => {
  await Promise.all([models.WorkHandoff.deleteMany({}), models.WorkHandoffDraft.deleteMany({})]);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

async function createAndClaim() {
  const handoffId = randomUUID();
  const handoff = await service.create(sender, {
    id: handoffId,
    recipientUserId: recipient.riverUserId,
    senderAgentId: 'work-agent',
    recipientAgentId: 'service-agent',
    groupId: '764',
    workOrderId: '1164',
    instruction: 'Draft a supervisor update; do not contact residents.',
  });
  const claim = await service.claim(recipient, handoffId, handoff.revision);
  if (claim.status !== 'updated') throw new Error('SYNTHETIC_CLAIM_FAILED');
  return { handoffId, claim };
}

it('persists a two-user handoff through claim, draft, completion and sender result without exposing other users', async () => {
  const { handoffId, claim } = await createAndClaim();
  await expect(service.listReceived(unrelated, '764')).resolves.toMatchObject({ records: [] });
  await expect(service.read(unrelated, handoffId)).rejects.toThrow('WORK_HANDOFF_NOT_FOUND');
  await expect(service.claim(unrelated, handoffId, claim.record.revision)).rejects.toThrow(
    'WORK_HANDOFF_NOT_FOUND',
  );
  await expect(service.read({ ...recipient, tenantId: 'team-two' }, handoffId)).rejects.toThrow(
    'WORK_HANDOFF_NOT_FOUND',
  );
  await expect(service.readSent(unrelated, handoffId)).rejects.toThrow('WORK_HANDOFF_NOT_FOUND');
  await expect(service.claim(recipient, handoffId, 0)).resolves.toMatchObject({
    status: 'conflict',
  });

  const draft = await service.saveDraft(recipient, {
    id: randomUUID(),
    handoffId,
    revision: claim.record.revision,
    claimToken: claim.claimToken,
    content:
      'Supervisor draft: replacement completed; safety testing remains. Do not notify residents.',
  });
  const completion = await service.complete(
    recipient,
    handoffId,
    claim.record.revision,
    claim.claimToken,
    `draft:${draft.id}`,
  );
  expect(completion).toMatchObject({ status: 'updated', record: { status: 'completed' } });
  const sent = await service.readSentResult(sender, handoffId);
  expect(sent).toMatchObject({
    content: draft.content,
    deliveryState: 'unverified',
  });
  await expect(service.readSentResult(unrelated, handoffId)).rejects.toThrow(
    'WORK_HANDOFF_NOT_FOUND',
  );
});

it('moves an unclaimed handoff to a verified replacement and removes old recipient API access', async () => {
  const handoffId = randomUUID();
  const created = await service.create(sender, {
    id: handoffId,
    recipientUserId: recipient.riverUserId,
    senderAgentId: 'work-agent',
    recipientAgentId: 'service-agent',
    groupId: '764',
    workOrderId: '1164',
    instruction: 'Draft supervisor update only.',
  });
  await expect(service.read(recipient, handoffId)).resolves.toMatchObject({ id: handoffId });
  const changed = await service.reassignPending(sender, handoffId, {
    revision: created.revision,
    recipientUserId: replacement.riverUserId,
  });
  expect(changed).toMatchObject({
    status: 'updated',
    record: { recipientUserId: replacement.riverUserId, revision: created.revision + 1 },
  });
  await expect(service.listReceived(recipient, '764')).resolves.toMatchObject({ records: [] });
  await expect(service.read(recipient, handoffId)).rejects.toThrow('WORK_HANDOFF_NOT_FOUND');
  await expect(service.claim(recipient, handoffId, created.revision + 1)).rejects.toThrow(
    'WORK_HANDOFF_NOT_FOUND',
  );
  await expect(service.read(replacement, handoffId)).resolves.toMatchObject({ id: handoffId });
  await expect(service.claim(replacement, handoffId, created.revision + 1)).resolves.toMatchObject({
    status: 'updated',
    record: { status: 'running' },
  });
  await expect(
    service.reassignPending(sender, handoffId, {
      revision: created.revision + 1,
      recipientUserId: recipient.riverUserId,
    }),
  ).rejects.toThrow('WORK_HANDOFF_CONFLICT');
});

it('does not complete from a stale Work Order or after recipient authority is revoked', async () => {
  const first = await createAndClaim();
  const firstDraft = await service.saveDraft(recipient, {
    id: randomUUID(),
    handoffId: first.handoffId,
    revision: first.claim.record.revision,
    claimToken: first.claim.claimToken,
    content: 'Draft based on the original Work Order',
  });
  source = {
    ...source,
    order: { ...source.order!, title: 'Source changed after draft' },
  };
  await expect(
    service.complete(
      recipient,
      first.handoffId,
      first.claim.record.revision,
      first.claim.claimToken,
      `draft:${firstDraft.id}`,
    ),
  ).rejects.toThrow('WORK_HANDOFF_SOURCE_CHANGED');
  await expect(service.readSentResult(sender, first.handoffId)).rejects.toThrow(
    'WORK_HANDOFF_RESULT_UNAVAILABLE',
  );

  const second = await createAndClaim();
  recipientAuthorized = false;
  await expect(service.read(recipient, second.handoffId)).rejects.toThrow(
    'SYNTHETIC_WORK_ORDER_NOT_AUTHORIZED',
  );
  await expect(
    service.complete(
      recipient,
      second.handoffId,
      second.claim.record.revision,
      second.claim.claimToken,
      `draft:${randomUUID()}`,
    ),
  ).rejects.toThrow('SYNTHETIC_WORK_ORDER_NOT_AUTHORIZED');
});

it('persists a sender cancellation request and fences a running recipient from completion', async () => {
  const { handoffId, claim } = await createAndClaim();
  const cancellation = await service.cancel(sender, handoffId, claim.record.revision);
  expect(cancellation).toMatchObject({
    status: 'updated',
    record: { status: 'cancel_requested' },
  });
  await expect(
    service.complete(
      recipient,
      handoffId,
      claim.record.revision,
      claim.claimToken,
      `draft:${randomUUID()}`,
    ),
  ).rejects.toThrow('WORK_HANDOFF_CLAIM_NOT_CURRENT');
  await expect(service.readSentResult(sender, handoffId)).rejects.toThrow(
    'WORK_HANDOFF_RESULT_UNAVAILABLE',
  );
});

it('recovers a saved draft after service restart and resolves an uncertain completion from persisted state', async () => {
  const { handoffId, claim } = await createAndClaim();
  const draftId = randomUUID();
  const draft = await service.saveDraft(recipient, {
    id: draftId,
    handoffId,
    revision: claim.record.revision,
    claimToken: claim.claimToken,
    content: 'Supervisor draft saved before restart; no external delivery.',
  });

  const restarted = createService();
  await expect(restarted.read(recipient, handoffId)).resolves.toMatchObject({
    id: handoffId,
    status: 'running',
  });
  const completion = await restarted.complete(
    recipient,
    handoffId,
    claim.record.revision,
    claim.claimToken,
    `draft:${draftId}`,
  );
  expect(completion).toMatchObject({
    status: 'updated',
    record: { id: handoffId, status: 'completed', resultRef: `draft:${draftId}` },
  });

  const resumed = createService();
  await expect(resumed.readSentResult(sender, handoffId)).resolves.toMatchObject({
    content: draft.content,
    deliveryState: 'unverified',
  });
  await expect(resumed.readSent(sender, handoffId)).resolves.toMatchObject({
    id: handoffId,
    status: 'completed',
  });
  await expect(
    resumed.complete(
      recipient,
      handoffId,
      claim.record.revision,
      claim.claimToken,
      `draft:${draftId}`,
    ),
  ).rejects.toThrow('WORK_HANDOFF_CLAIM_NOT_CURRENT');
  expect(await models.WorkHandoff.countDocuments({ id: handoffId })).toBe(1);
  expect(await models.WorkHandoffDraft.countDocuments({ id: draftId })).toBe(1);
});

it('reclaims an expired lease after restart without accepting the previous worker draft', async () => {
  const { handoffId, claim } = await createAndClaim();
  const oldDraft = await service.saveDraft(recipient, {
    id: randomUUID(),
    handoffId,
    revision: claim.record.revision,
    claimToken: claim.claimToken,
    content: 'Old worker draft; must not become the result.',
  });
  await models.WorkHandoff.updateOne({ id: handoffId }, { $set: { claimExpiresAt: new Date(0) } });

  const restarted = createService();
  const reclaimed = await restarted.claim(recipient, handoffId, claim.record.revision);
  expect(reclaimed).toMatchObject({
    status: 'updated',
    record: { revision: claim.record.revision + 1, status: 'running' },
  });
  if (reclaimed.status !== 'updated') throw new Error('SYNTHETIC_RECLAIM_FAILED');
  expect(reclaimed.claimToken).not.toBe(claim.claimToken);
  await expect(
    restarted.complete(
      recipient,
      handoffId,
      claim.record.revision,
      claim.claimToken,
      `draft:${oldDraft.id}`,
    ),
  ).rejects.toThrow('WORK_HANDOFF_CLAIM_NOT_CURRENT');

  const freshDraft = await restarted.saveDraft(recipient, {
    id: randomUUID(),
    handoffId,
    revision: reclaimed.record.revision,
    claimToken: reclaimed.claimToken,
    content: 'Fresh worker draft after reclaim; still no external delivery.',
  });
  await expect(
    restarted.complete(
      recipient,
      handoffId,
      reclaimed.record.revision,
      reclaimed.claimToken,
      `draft:${freshDraft.id}`,
    ),
  ).resolves.toMatchObject({ status: 'updated', record: { status: 'completed' } });
  await expect(restarted.readSentResult(sender, handoffId)).resolves.toMatchObject({
    draftId: freshDraft.id,
    content: freshDraft.content,
    deliveryState: 'unverified',
  });
});
