import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createPrivateEmailApprovalStore } from './privateEmailApproval';
import { tenantStorage } from '~/config/tenantContext';

const scope = {
  tenantId: 'tenant',
  userId: 'owner',
  projectId: 'project',
  conversationId: 'conversation',
  mailboxId: 'mailbox',
  approvalDigest: 'a'.repeat(64),
  responseMessageId: 'response',
  generationCreatedAt: 1,
  policyVersion: 1,
  policyGroupId: '764',
  policyDigest: 'b'.repeat(64),
};
const receipt = {
  ...scope,
  receiptId: 'receipt',
  decision: 'approve' as const,
  recordedAt: '2026-11-08T00:00:00.000Z',
};
describe('private Email durable approval store', () => {
  let mongo: MongoMemoryServer;
  let store: ReturnType<typeof createPrivateEmailApprovalStore>;
  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    store = createPrivateEmailApprovalStore(mongoose.connection);
  });
  beforeEach(async () => {
    const db = mongoose.connection.db;
    if (!db) throw new Error('Test database unavailable');
    await Promise.all([
      db.collection('private_email_send_approvals').deleteMany({}),
      db.collection('private_email_send_reviews').deleteMany({}),
    ]);
  });
  afterAll(async () => {
    await mongoose.disconnect();
    await mongo.stop();
  });
  it('consumes once concurrently and identical producer replay cannot restore approval', async () => {
    await tenantStorage.run(scope, async () => {
      await store.record(receipt);
      await expect(store.read(scope)).resolves.toEqual(receipt);
      const results = await Promise.all([
        store.consume(receipt.receiptId, scope),
        store.consume(receipt.receiptId, scope),
      ]);
      expect(results.sort()).toEqual([false, true]);
      await store.record(receipt);
      await expect(store.read(scope)).resolves.toBeNull();
      await expect(store.consume(receipt.receiptId, scope)).resolves.toBe(false);
    });
  });
  it('rejects changed approval contents and cross-account reads or consumes', async () => {
    await tenantStorage.run(scope, async () => {
      await store.record(receipt);
      await expect(store.record({ ...receipt, decision: 'reject' })).rejects.toThrow(
        'EMAIL_APPROVAL_RECEIPT_CONFLICT',
      );
      await expect(
        store.consume(receipt.receiptId, { ...scope, approvalDigest: 'c'.repeat(64) }),
      ).resolves.toBe(false);
      await expect(store.consume(receipt.receiptId, { ...scope, policyVersion: 2 })).resolves.toBe(
        false,
      );
    });
    await tenantStorage.run({ tenantId: 'tenant', userId: 'other' }, async () => {
      await expect(store.read(scope)).rejects.toThrow('EMAIL_APPROVAL_SCOPE_MISMATCH');
      await expect(store.consume(receipt.receiptId, scope)).rejects.toThrow(
        'EMAIL_APPROVAL_SCOPE_MISMATCH',
      );
    });
  });
  it('never consumes a rejected native decision', async () => {
    await tenantStorage.run(scope, async () => {
      await store.record({ ...receipt, decision: 'reject' });
      await expect(store.read(scope)).resolves.toBeNull();
      await expect(store.consume(receipt.receiptId, scope)).resolves.toBe(false);
    });
  });

  it('restores the exact review binding in a fresh store instance and rejects changed review data', async () => {
    await tenantStorage.run(scope, async () => {
      const review = { ...scope, toolCallId: 'call', argumentsDigest: 'c'.repeat(64) };
      const identity = {
        tenantId: scope.tenantId,
        userId: scope.userId,
        responseMessageId: scope.responseMessageId,
        generationCreatedAt: scope.generationCreatedAt,
        toolCallId: 'call',
      };
      await store.recordReview(review);
      const resumed = createPrivateEmailApprovalStore(mongoose.connection);
      await expect(resumed.readReview(identity)).resolves.toEqual(review);
      await expect(resumed.readReview({ ...identity, generationCreatedAt: 2 })).resolves.toBeNull();
      await expect(
        resumed.recordReview({ ...review, approvalDigest: 'd'.repeat(64) }),
      ).rejects.toThrow('EMAIL_APPROVAL_REVIEW_CONFLICT');
    });
  });

  it('finalizes a prepared review once and recovers identical finalize without restoring consumed approval', async () => {
    await tenantStorage.run(scope, async () => {
      const review = { ...scope, toolCallId: 'call', argumentsDigest: 'c'.repeat(64) };
      const identity = {
        tenantId: scope.tenantId,
        userId: scope.userId,
        responseMessageId: scope.responseMessageId,
        generationCreatedAt: scope.generationCreatedAt,
        toolCallId: 'call',
      };
      await expect(store.finalizeReview(identity, receipt)).rejects.toThrow(
        'EMAIL_APPROVAL_REVIEW_CONFLICT',
      );
      await store.recordReview(review);
      const resumed = createPrivateEmailApprovalStore(mongoose.connection);
      await resumed.finalizeReview(identity, receipt);
      await expect(
        resumed.finalizeReview(identity, { ...receipt, receiptId: 'changed', decision: 'reject' }),
      ).rejects.toThrow('EMAIL_APPROVAL_REVIEW_CONFLICT');
      await expect(resumed.consume(receipt.receiptId, scope)).resolves.toBe(true);
      await resumed.finalizeReview(identity, receipt);
      await expect(resumed.consume(receipt.receiptId, scope)).resolves.toBe(false);
    });
  });

  it('binds an edited approval to the original review identity and final content digest', async () => {
    await tenantStorage.run(scope, async () => {
      const review = { ...scope, toolCallId: 'edited-call', argumentsDigest: 'c'.repeat(64) };
      const identity = {
        tenantId: scope.tenantId,
        userId: scope.userId,
        responseMessageId: scope.responseMessageId,
        generationCreatedAt: scope.generationCreatedAt,
        toolCallId: 'edited-call',
      };
      const editedScope = {
        ...scope,
        approvalDigest: 'd'.repeat(64),
        policyVersion: 2,
        policyDigest: 'e'.repeat(64),
      };
      const editedReceipt = {
        ...receipt,
        ...editedScope,
        receiptId: 'edited-receipt',
      };
      await store.recordReview(review);
      await store.finalizeReview(identity, editedReceipt, review.argumentsDigest);
      await expect(store.read(editedScope)).resolves.toEqual(editedReceipt);
      await expect(
        store.finalizeReview(
          identity,
          { ...editedReceipt, approvalDigest: 'f'.repeat(64), receiptId: 'other-receipt' },
          review.argumentsDigest,
        ),
      ).rejects.toThrow('EMAIL_APPROVAL_REVIEW_CONFLICT');
    });
  });
});
