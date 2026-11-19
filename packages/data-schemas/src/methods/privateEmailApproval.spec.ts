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
      db.collection('private_email_send_crs_assessments').deleteMany({}),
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

  it('treats missing CRS score fields consistently when replaying an unscored review', async () => {
    await tenantStorage.run(scope, async () => {
      const review = {
        ...scope,
        toolCallId: 'unscored-review-replay',
        argumentsDigest: 'c'.repeat(64),
        crsAssessment: {
          decision: 'unscorable' as const,
          report: {
            reasonCode: 'CRS_POLICY_REQUIRED',
            score: undefined,
            threshold: undefined,
          },
        },
      };
      await store.recordReview(review);
      await expect(
        store.recordReview({
          ...review,
          crsAssessment: {
            decision: 'unscorable',
            report: { reasonCode: 'CRS_POLICY_REQUIRED' },
          },
        }),
      ).resolves.toBeUndefined();
      await expect(
        store.readReview({
          tenantId: review.tenantId,
          userId: review.userId,
          responseMessageId: review.responseMessageId,
          generationCreatedAt: review.generationCreatedAt,
          toolCallId: review.toolCallId,
        }),
      ).resolves.toMatchObject({
        crsAssessment: {
          decision: 'unscorable',
          report: { reasonCode: 'CRS_POLICY_REQUIRED' },
        },
      });
    });
  });

  it('atomically grants one CRS assessment claim within the same approval identity', async () => {
    await tenantStorage.run(scope, async () => {
      const identity = {
        tenantId: scope.tenantId,
        userId: scope.userId,
        responseMessageId: scope.responseMessageId,
        generationCreatedAt: scope.generationCreatedAt,
        toolCallId: 'single-score-call',
      };
      const proposal = {
        assessmentDigest: 'c'.repeat(64),
        projectId: scope.projectId,
        conversationId: scope.conversationId,
        mailboxId: scope.mailboxId,
      };
      const [first, competing] = await Promise.all([
        store.claimCrsAssessment(identity, proposal),
        createPrivateEmailApprovalStore(mongoose.connection).claimCrsAssessment(identity, proposal),
      ]);
      expect([first.state, competing.state].sort()).toEqual(['claimed', 'pending']);
      await expect(
        store.claimCrsAssessment(identity, { ...proposal, assessmentDigest: 'd'.repeat(64) }),
      ).resolves.toEqual({ state: 'claimed' });
      await store.failCrsAssessment(identity, { ...proposal, assessmentDigest: 'd'.repeat(64) });
      const assessment = {
        decision: 'auto_execute' as const,
        report: { reasonCode: 'CRS_AUTO_EXECUTION_ALLOWED', score: 2, threshold: 16 },
        policyVersion: 1,
        policyGroupId: scope.policyGroupId,
        policyDigest: scope.policyDigest,
      };
      await store.completeCrsAssessment(identity, proposal, assessment);
      const resumed = createPrivateEmailApprovalStore(mongoose.connection);
      await expect(resumed.claimCrsAssessment(identity, proposal)).resolves.toEqual({
        state: 'completed',
        assessment,
      });
      await expect(
        resumed.claimCrsAssessment(
          {
            ...identity,
            responseMessageId: 'retry-response',
            generationCreatedAt: 2,
            toolCallId: 'retry-call',
          },
          proposal,
        ),
      ).resolves.toEqual({ state: 'claimed' });
      await expect(
        resumed.completeCrsAssessment(identity, proposal, {
          ...assessment,
          report: { ...assessment.report, score: 3 },
        }),
      ).rejects.toThrow('EMAIL_APPROVAL_ASSESSMENT_STORE_CONFLICT');
    });
  });

  it('permanently fails a claimed assessment without allowing a second classifier call', async () => {
    await tenantStorage.run(scope, async () => {
      const identity = {
        tenantId: scope.tenantId,
        userId: scope.userId,
        responseMessageId: scope.responseMessageId,
        generationCreatedAt: scope.generationCreatedAt,
        toolCallId: 'failed-score-call',
      };
      const proposal = {
        assessmentDigest: 'c'.repeat(64),
        projectId: scope.projectId,
        conversationId: scope.conversationId,
        mailboxId: scope.mailboxId,
      };
      await expect(store.claimCrsAssessment(identity, proposal)).resolves.toEqual({
        state: 'claimed',
      });
      await store.failCrsAssessment(identity, proposal);
      await expect(store.claimCrsAssessment(identity, proposal)).resolves.toEqual({
        state: 'failed',
      });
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
});
