import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { tenantStorage, createPrivateEmailSendJournal } from '@librechat/data-schemas';
import type { ManualDraftPlan } from './draftManualSend';
import { createManualDraftJournal } from './draftManualJournal';

const mime = Buffer.from('verified mail bytes');
const plan: ManualDraftPlan = {
  scope: { tenantId: 'tenant', userId: 'owner', sessionId: 'd'.repeat(64) },
  draft: {
    folder: 'Drafts',
    mailboxId: 'a'.repeat(24),
    mailboxRevision: 1,
    projectId: 'project',
    conversationId: 'chat',
    uid: 1,
    uidValidity: 2,
  },
  sourceRevision: 'a'.repeat(64),
  mimeHash: createHash('sha256').update(mime).digest('hex'),
  edit: { to: ['person@example.test'], cc: [], subject: 'Test', text: 'Body' },
  assessment: {
    decision: 'requires_approval',
    quotation: 'yes',
    policyVersion: 1,
    policyGroupId: 'project',
    policyDigest: 'c'.repeat(64),
    report: { reasonCode: 'CRS_MANDATORY_APPROVAL', score: 9, threshold: 16 },
  },
};
let mongo: MongoMemoryServer;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

test('uses the real durable journal to avoid duplicate dispatch and retain the sent reference', async () => {
  const journal = createPrivateEmailSendJournal(mongoose.connection);
  const adapter = createManualDraftJournal({
    key: Buffer.alloc(32, 4),
    journal,
    runAsOwner: (scope, operation) => tenantStorage.run(scope, operation),
    authorizeBeforeDispatch: async () => true,
  });
  expect(await adapter.reserve(plan, 'ticket-a')).toBe('acquired');
  expect(await adapter.reserve(plan, 'ticket-b')).toBe('pending');
  expect(await adapter.authorizeAndBegin(plan, 'ticket-a', mime)).toBe(true);
  const sent = { folder: 'Sent', uid: '7', uidValidity: '8' };
  await adapter.complete(plan, 'ticket-a', sent);
  expect(await adapter.reserve(plan, 'ticket-b')).toBe('accepted');
  expect(await adapter.readAccepted(plan, 'ticket-b')).toEqual(sent);
  expect(await adapter.listReceipts(plan.scope, plan.draft)).toEqual([sent]);
  expect(
    await adapter.listReceipts(plan.scope, { ...plan.draft, conversationId: 'different' }),
  ).toEqual([]);
});

test('does not begin dispatch if authorization or the exact MIME changed', async () => {
  const journal = createPrivateEmailSendJournal(mongoose.connection);
  const adapter = createManualDraftJournal({
    key: Buffer.alloc(32, 5),
    journal,
    runAsOwner: (scope, operation) => tenantStorage.run(scope, operation),
    authorizeBeforeDispatch: async () => false,
  });
  expect(await adapter.reserve(plan, 'ticket')).toBe('acquired');
  expect(await adapter.authorizeAndBegin(plan, 'ticket', mime)).toBe(false);
  expect(await adapter.authorizeAndBegin(plan, 'ticket', Buffer.from('changed'))).toBe(false);
  await adapter.releaseBeforeDispatch(plan, 'ticket');
});
