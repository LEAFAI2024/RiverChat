import { z } from 'zod';
import type { Connection } from 'mongoose';
import { SYSTEM_TENANT_ID, tenantStorage } from '~/config/tenantContext';

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const expectation = z.strictObject({
  tenantId: id,
  userId: id,
  projectId: id.nullable(),
  conversationId: id,
  mailboxId: id,
  approvalDigest: hash,
  responseMessageId: id,
  generationCreatedAt: z.number().int().positive().safe(),
  policyVersion: z.number().int().positive().safe().nullable(),
  policyGroupId: id,
  policyDigest: hash.nullable(),
});
const receipt = expectation.extend({
  receiptId: id,
  decision: z.enum(['approve', 'reject']),
  recordedAt: z.string().datetime({ offset: true }),
});
const crsAssessment = z.strictObject({
  decision: z.enum(['auto_execute', 'requires_approval', 'blocked', 'unscorable']),
  report: z
    .strictObject({
      reasonCode: z.string().max(128).regex(/^CRS_[A-Z0-9_]+$/),
      score: z.number().int().nonnegative().safe().optional(),
      threshold: z.number().int().nonnegative().safe().optional(),
    })
    .optional(),
});
const reviewSchema = expectation.extend({
  toolCallId: id,
  argumentsDigest: hash,
  crsAssessment: crsAssessment.optional(),
});
const reviewIdentitySchema = expectation
  .pick({ tenantId: true, userId: true, responseMessageId: true, generationCreatedAt: true })
  .extend({ toolCallId: id });
export type PrivateEmailApprovalScope = {
  tenantId: string;
  userId: string;
  projectId: string | null;
  conversationId: string;
  mailboxId: string;
  approvalDigest: string;
  responseMessageId: string;
  generationCreatedAt: number;
  policyVersion: number | null;
  policyGroupId: string;
  policyDigest: string | null;
};
export type PrivateEmailStoredApproval = PrivateEmailApprovalScope & {
  receiptId: string;
  decision: 'approve' | 'reject';
  recordedAt: string;
};
export type PrivateEmailStoredReview = PrivateEmailApprovalScope & {
  toolCallId: string;
  argumentsDigest: string;
  crsAssessment?: {
    decision: 'auto_execute' | 'requires_approval' | 'blocked' | 'unscorable';
    report?: { reasonCode: string; score?: number; threshold?: number };
  };
};
export type PrivateEmailReviewIdentity = Pick<
  PrivateEmailApprovalScope,
  'tenantId' | 'userId' | 'responseMessageId' | 'generationCreatedAt'
> & { toolCallId: string };
type ApprovalStore = {
  recordReview: (input: PrivateEmailStoredReview) => Promise<void>;
  readReview: (input: PrivateEmailReviewIdentity) => Promise<PrivateEmailStoredReview | null>;
  finalizeReview: (
    identity: PrivateEmailReviewIdentity,
    input: PrivateEmailStoredApproval,
    originalApprovalDigest?: string,
  ) => Promise<void>;
  record: (input: PrivateEmailStoredApproval) => Promise<void>;
  read: (input: PrivateEmailApprovalScope) => Promise<PrivateEmailStoredApproval | null>;
  consume: (receiptId: string, input: PrivateEmailApprovalScope) => Promise<boolean>;
};
type Record = PrivateEmailStoredApproval & { _id: string; consumed: boolean };

/** Only the verified native approval producer may record receipts. No message bodies are stored here. */
export function createPrivateEmailApprovalStore(connection: Connection): ApprovalStore {
  const writeConcern = { w: 'majority' as const };
  function collection(scope: { tenantId: string; userId: string }) {
    const current = tenantStorage.getStore();
    if (
      scope.tenantId === SYSTEM_TENANT_ID ||
      current?.tenantId !== scope.tenantId ||
      current.userId !== scope.userId
    )
      throw new Error('EMAIL_APPROVAL_SCOPE_MISMATCH');
    if (!connection.db) throw new Error('EMAIL_APPROVAL_STORE_UNAVAILABLE');
    return connection.db.collection<Record>('private_email_send_approvals');
  }
  const store: ApprovalStore = {
    async recordReview(input) {
      const value = reviewSchema.parse(input);
      collection(value);
      const db = connection.db;
      if (!db) throw new Error('EMAIL_APPROVAL_STORE_UNAVAILABLE');
      const reviews = db.collection<PrivateEmailStoredReview & { _id: string }>(
        'private_email_send_reviews',
      );
      const entry = {
        ...value,
        _id: JSON.stringify([
          value.tenantId,
          value.userId,
          value.responseMessageId,
          value.generationCreatedAt,
          value.toolCallId,
        ]),
      };
      try {
        await reviews.insertOne(entry, { writeConcern });
        return;
      } catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 11000) throw error;
      }
      if (!(await reviews.findOne(entry, { readPreference: 'primary' })))
        throw new Error('EMAIL_APPROVAL_REVIEW_CONFLICT');
    },
    async readReview(input) {
      const value = reviewIdentitySchema.parse(input);
      collection(value);
      const db = connection.db;
      if (!db) throw new Error('EMAIL_APPROVAL_STORE_UNAVAILABLE');
      const stored = await db
        .collection<PrivateEmailStoredReview & { _id: string }>('private_email_send_reviews')
        .findOne(
          {
            _id: JSON.stringify([
              value.tenantId,
              value.userId,
              value.responseMessageId,
              value.generationCreatedAt,
              value.toolCallId,
            ]),
          },
          { readPreference: 'primary', projection: { _id: 0, finalizedReceipt: 0 } },
        );
      return stored ? reviewSchema.parse(stored) : null;
    },
    async finalizeReview(identity, input, originalApprovalDigest) {
      const lookup = reviewIdentitySchema.parse(identity);
      const value = receipt.parse(input);
      const plan = await store.readReview(lookup);
      if (
        !plan ||
        JSON.stringify(expectation.strip().parse(plan)) !==
          JSON.stringify(
            expectation
              .strip()
              .parse({ ...value, approvalDigest: originalApprovalDigest ?? value.approvalDigest }),
          )
      )
        throw new Error('EMAIL_APPROVAL_REVIEW_CONFLICT');
      collection(value);
      const db = connection.db;
      if (!db) throw new Error('EMAIL_APPROVAL_STORE_UNAVAILABLE');
      const reviews = db.collection<
        PrivateEmailStoredReview & { _id: string; finalizedReceipt?: PrivateEmailStoredApproval }
      >('private_email_send_reviews');
      const key = JSON.stringify([
        lookup.tenantId,
        lookup.userId,
        lookup.responseMessageId,
        lookup.generationCreatedAt,
        lookup.toolCallId,
      ]);
      const result = await reviews.updateOne(
        { _id: key, finalizedReceipt: { $exists: false } },
        { $set: { finalizedReceipt: value } },
        { writeConcern },
      );
      if (
        result.modifiedCount !== 1 &&
        !(await reviews.findOne(
          { _id: key, finalizedReceipt: value },
          { readPreference: 'primary' },
        ))
      )
        throw new Error('EMAIL_APPROVAL_REVIEW_CONFLICT');
      // A crash between these writes is recoverable by identical finalize replay; no approval is exposed early.
      await store.record(value);
    },
    async record(input: PrivateEmailStoredApproval): Promise<void> {
      const value = receipt.parse(input);
      const entry = {
        ...value,
        _id: JSON.stringify([value.tenantId, value.receiptId]),
        consumed: false,
      };
      const db = collection(value);
      try {
        await db.insertOne(entry, { writeConcern });
        return;
      } catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 11000) throw error;
      }
      // An identical producer retry must never reset consumption or overwrite a rejected decision.
      const existing = await db.findOne(
        { ...value, _id: entry._id },
        { readPreference: 'primary' },
      );
      if (!existing) throw new Error('EMAIL_APPROVAL_RECEIPT_CONFLICT');
    },
    async read(input: PrivateEmailApprovalScope): Promise<PrivateEmailStoredApproval | null> {
      const scope = expectation.parse(input);
      const stored = await collection(scope).findOne(
        { ...scope, decision: 'approve', consumed: false },
        { readPreference: 'primary', projection: { _id: 0, consumed: 0 } },
      );
      if (!stored) return null;
      return receipt.parse(stored);
    },
    async consume(receiptId: string, input: PrivateEmailApprovalScope): Promise<boolean> {
      id.parse(receiptId);
      const scope = expectation.parse(input);
      const result = await collection(scope).updateOne(
        {
          ...scope,
          _id: JSON.stringify([scope.tenantId, receiptId]),
          decision: 'approve',
          consumed: false,
        },
        { $set: { consumed: true } },
        { writeConcern },
      );
      return result.modifiedCount === 1;
    },
  };
  return store;
}
