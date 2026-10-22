import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { WorkHandoffRecord } from '~/types/handoff';
import {
  createWorkHandoffDraftMethods,
  WorkHandoffClaimNotCurrentError,
  WorkHandoffDraftConflictError,
} from './handoffDraft';
import { createWorkHandoffDraftModel } from '~/models/handoffDraft';
import { createWorkHandoffModel } from '~/models/handoff';
import { tenantStorage } from '~/config/tenantContext';
import { createWorkHandoffMethods } from './handoff';

let server: MongoMemoryServer;
const WorkHandoff = createWorkHandoffModel(mongoose);
const WorkHandoffDraft = createWorkHandoffDraftModel(mongoose);
const handoffs = createWorkHandoffMethods(mongoose);
const drafts = createWorkHandoffDraftMethods(mongoose);
const sender = { tenantId: 'team-one', userId: new mongoose.Types.ObjectId().toString() };
const recipient = { tenantId: 'team-one', userId: new mongoose.Types.ObjectId().toString() };
const otherUser = { ...recipient, userId: new mongoose.Types.ObjectId().toString() };
const handoffId = '36fe7a43-d8ad-4ed6-a1a4-85be945a6d39';
const draftId = 'd98c5958-33e8-4498-8a3c-6f22ed95e88d';
const input = {
  id: handoffId,
  recipientUserId: recipient.userId,
  senderAgentId: 'agent-a',
  recipientAgentId: 'agent-b',
  groupId: '764',
  workOrderId: '1164',
  sourceVersion: 'verified-work-order-hash',
  instruction: 'Draft a supervisor update; do not contact residents.',
};

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
  await Promise.all([WorkHandoff.init(), WorkHandoffDraft.init()]);
});

afterEach(async () => {
  jest.restoreAllMocks();
  await Promise.all([WorkHandoff.deleteMany({}), WorkHandoffDraft.deleteMany({})]);
});

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

async function claimed() {
  await handoffs.createWorkHandoff({ sender, input });
  const claim = await handoffs.claimWorkHandoff({
    recipient,
    id: handoffId,
    revision: 0,
    leaseMs: 60000,
  });
  if (claim.status !== 'updated') throw new Error('TEST_CLAIM_FAILED');
  return {
    claim,
    draft: {
      id: draftId,
      handoffId,
      revision: claim.record.revision,
      claimToken: claim.claimToken,
      content: 'Supervisor draft: equipment replaced; testing pending. Do not contact residents.',
    },
  };
}

it('saves an immutable draft from an active recipient claim and verifies its exact work context', async () => {
  const { claim, draft } = await claimed();
  const saved = await drafts.saveWorkHandoffDraft({ recipient, input: draft });
  expect(saved).toMatchObject({
    id: draftId,
    handoffId,
    recipientUserId: recipient.userId,
    groupId: input.groupId,
    workOrderId: input.workOrderId,
    sourceVersion: input.sourceVersion,
    content: draft.content,
  });
  expect(await drafts.saveWorkHandoffDraft({ recipient, input: draft })).toEqual(saved);
  expect(
    await drafts.verifyWorkHandoffDraft({
      recipient,
      handoff: claim.record,
      resultRef: `draft:${draftId}`,
    }),
  ).toBe(true);
  expect(await WorkHandoffDraft.countDocuments({})).toBe(1);
});

it('shows a completed result only to the original sender after a committed draft is linked', async () => {
  const { claim, draft } = await claimed();
  expect(await drafts.getSentWorkHandoffResult({ sender, handoffId })).toBeNull();
  await drafts.saveWorkHandoffDraft({ recipient, input: draft });
  expect(await drafts.getSentWorkHandoffResult({ sender, handoffId })).toBeNull();
  const completed = await handoffs.updateWorkHandoff({
    recipient,
    id: handoffId,
    revision: claim.record.revision,
    claimToken: claim.claimToken,
    to: 'completed',
    resultRef: `draft:${draftId}`,
  });
  expect(completed.status).toBe('updated');
  expect(await drafts.getSentWorkHandoffResult({ sender, handoffId })).toMatchObject({
    id: draftId,
    content: draft.content,
  });
  expect(await drafts.getSentWorkHandoffResult({ sender: otherUser, handoffId })).toBeNull();
  expect(
    await drafts.getSentWorkHandoffResult({
      sender: { ...sender, tenantId: 'another-team' },
      handoffId,
    }),
  ).toBeNull();
});

it('does not expose a completed result when its committed source binding is broken', async () => {
  const { claim, draft } = await claimed();
  await drafts.saveWorkHandoffDraft({ recipient, input: draft });
  await handoffs.updateWorkHandoff({
    recipient,
    id: handoffId,
    revision: claim.record.revision,
    claimToken: claim.claimToken,
    to: 'completed',
    resultRef: `draft:${draftId}`,
  });
  await WorkHandoffDraft.updateOne({ id: draftId }, { $set: { committed: false } });
  expect(await drafts.getSentWorkHandoffResult({ sender, handoffId })).toBeNull();
  await WorkHandoffDraft.updateOne(
    { id: draftId },
    { $set: { committed: true, sourceVersion: 'unverified-source' } },
  );
  expect(await drafts.getSentWorkHandoffResult({ sender, handoffId })).toBeNull();
});

it('rejects changed draft under the same ID and preserves the original content', async () => {
  const { draft } = await claimed();
  await drafts.saveWorkHandoffDraft({ recipient, input: draft });
  await expect(
    drafts.saveWorkHandoffDraft({ recipient, input: { ...draft, content: 'Different text' } }),
  ).rejects.toBeInstanceOf(WorkHandoffDraftConflictError);
  expect((await WorkHandoffDraft.findOne({ id: draftId }).exec())?.content).toBe(draft.content);
});

it('verifies only the latest confirmed draft for a handoff', async () => {
  const { claim, draft } = await claimed();
  await drafts.saveWorkHandoffDraft({ recipient, input: draft });
  const nextId = randomUUID();
  await drafts.saveWorkHandoffDraft({
    recipient,
    input: { ...draft, id: nextId, content: 'Revised supervisor draft; still not sent.' },
  });
  await expect(
    drafts.verifyWorkHandoffDraft({
      recipient,
      handoff: claim.record,
      resultRef: `draft:${draftId}`,
    }),
  ).resolves.toBe(false);
  await expect(
    drafts.verifyWorkHandoffDraft({
      recipient,
      handoff: claim.record,
      resultRef: `draft:${nextId}`,
    }),
  ).resolves.toBe(true);
  await expect(
    handoffs.updateWorkHandoff({
      recipient,
      id: handoffId,
      revision: claim.record.revision,
      claimToken: claim.claimToken,
      to: 'completed',
      resultRef: `draft:${draftId}`,
    }),
  ).resolves.toMatchObject({ status: 'conflict' });
  await expect(
    handoffs.updateWorkHandoff({
      recipient,
      id: handoffId,
      revision: claim.record.revision,
      claimToken: claim.claimToken,
      to: 'completed',
      resultRef: `draft:${nextId}`,
    }),
  ).resolves.toMatchObject({ status: 'updated', record: { resultRef: `draft:${nextId}` } });
});

it('recovers the exact saved draft after cancellation without permitting a new write', async () => {
  const { claim, draft } = await claimed();
  const saved = await drafts.saveWorkHandoffDraft({ recipient, input: draft });
  await handoffs.cancelWorkHandoff({ sender, id: handoffId, revision: claim.record.revision });
  await expect(drafts.saveWorkHandoffDraft({ recipient, input: draft })).resolves.toEqual(saved);
  await expect(
    drafts.saveWorkHandoffDraft({ recipient, input: { ...draft, id: randomUUID() } }),
  ).rejects.toThrow('WORK_HANDOFF_CLAIM_NOT_CURRENT');
  expect(await WorkHandoffDraft.countDocuments({})).toBe(1);
});

it('resumes a provisional insert only while its original claim is current', async () => {
  const { claim, draft } = await claimed();
  await WorkHandoffDraft.create({
    id: draft.id,
    tenantId: recipient.tenantId,
    handoffId: draft.handoffId,
    recipientUser: recipient.userId,
    groupId: input.groupId,
    workOrderId: input.workOrderId,
    sourceVersion: input.sourceVersion,
    content: draft.content,
    committed: false,
  });
  const saved = await drafts.saveWorkHandoffDraft({ recipient, input: draft });
  expect(saved.committed).toBe(true);
  await expect(
    drafts.verifyWorkHandoffDraft({
      recipient,
      handoff: claim.record,
      resultRef: `draft:${draftId}`,
    }),
  ).resolves.toBe(true);
});

it('does not verify a draft if cancellation follows its claim fence', async () => {
  const { claim, draft } = await claimed();
  const originalUpdate = WorkHandoffDraft.collection.findOneAndUpdate.bind(
    WorkHandoffDraft.collection,
  );
  jest
    .spyOn(WorkHandoffDraft.collection, 'findOneAndUpdate')
    .mockImplementationOnce(async (...args) => {
      await handoffs.cancelWorkHandoff({ sender, id: handoffId, revision: claim.record.revision });
      return originalUpdate(...args);
    });
  const saved = await drafts.saveWorkHandoffDraft({ recipient, input: draft });
  expect(saved.committed).toBe(true);
  await expect(
    drafts.verifyWorkHandoffDraft({
      recipient,
      handoff: claim.record,
      resultRef: `draft:${draftId}`,
    }),
  ).resolves.toBe(false);
});

it('does not confirm an insert when cancellation interleaves before the claim fence', async () => {
  const { claim, draft } = await claimed();
  const originalInsert = WorkHandoffDraft.collection.insertOne.bind(WorkHandoffDraft.collection);
  jest
    .spyOn(WorkHandoffDraft.collection, 'insertOne')
    .mockImplementationOnce(async (document, options) => {
      const created = await originalInsert(document, options);
      await handoffs.cancelWorkHandoff({ sender, id: handoffId, revision: claim.record.revision });
      return created;
    });
  await expect(drafts.saveWorkHandoffDraft({ recipient, input: draft })).rejects.toBeInstanceOf(
    WorkHandoffClaimNotCurrentError,
  );
  await expect(
    drafts.verifyWorkHandoffDraft({
      recipient,
      handoff: claim.record,
      resultRef: `draft:${draftId}`,
    }),
  ).resolves.toBe(false);
  expect(await WorkHandoffDraft.countDocuments({})).toBe(0);
});

it('does not verify another user, tenant, group, source version or handoff reference', async () => {
  const { claim, draft } = await claimed();
  await drafts.saveWorkHandoffDraft({ recipient, input: draft });
  const base = { recipient, handoff: claim.record, resultRef: `draft:${draftId}` };
  await expect(drafts.verifyWorkHandoffDraft({ ...base, recipient: otherUser })).resolves.toBe(
    false,
  );
  await expect(
    drafts.verifyWorkHandoffDraft({ ...base, recipient: { ...recipient, tenantId: 'team-two' } }),
  ).resolves.toBe(false);
  await expect(
    drafts.verifyWorkHandoffDraft({
      ...base,
      handoff: { ...claim.record, groupId: '772' } as WorkHandoffRecord,
    }),
  ).resolves.toBe(false);
  await expect(
    drafts.verifyWorkHandoffDraft({
      ...base,
      handoff: { ...claim.record, sourceVersion: 'new-source' } as WorkHandoffRecord,
    }),
  ).resolves.toBe(false);
  await expect(
    drafts.verifyWorkHandoffDraft({ ...base, resultRef: 'draft:unverified' }),
  ).resolves.toBe(false);
});

it('denies saving without a current lease, after cancellation, or under a mismatched ambient tenant', async () => {
  const { claim, draft } = await claimed();
  await expect(drafts.saveWorkHandoffDraft({ recipient: otherUser, input: draft })).rejects.toThrow(
    'WORK_HANDOFF_CLAIM_NOT_CURRENT',
  );
  await expect(
    drafts.saveWorkHandoffDraft({ recipient, input: { ...draft, claimToken: randomUUID() } }),
  ).rejects.toThrow('WORK_HANDOFF_CLAIM_NOT_CURRENT');
  await expect(
    tenantStorage.run({ tenantId: 'team-two' }, () =>
      drafts.saveWorkHandoffDraft({ recipient, input: draft }),
    ),
  ).rejects.toThrow('WORK_HANDOFF_TENANT_MISMATCH');
  await handoffs.cancelWorkHandoff({ sender, id: handoffId, revision: claim.record.revision });
  await expect(drafts.saveWorkHandoffDraft({ recipient, input: draft })).rejects.toThrow(
    'WORK_HANDOFF_CLAIM_NOT_CURRENT',
  );
  expect(await WorkHandoffDraft.countDocuments({})).toBe(0);
});

it('rejects invalid draft identity and empty content without inserting anything', async () => {
  const { draft } = await claimed();
  await expect(
    drafts.saveWorkHandoffDraft({ recipient, input: { ...draft, content: '   ' } }),
  ).rejects.toThrow('INVALID_WORK_HANDOFF_DRAFT');
  await expect(
    drafts.saveWorkHandoffDraft({ recipient, input: { ...draft, id: 'not-uuid' } }),
  ).rejects.toThrow('INVALID_WORK_HANDOFF_DRAFT');
  expect(await WorkHandoffDraft.countDocuments({})).toBe(0);
});
