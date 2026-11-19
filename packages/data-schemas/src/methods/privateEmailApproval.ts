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
      reasonCode: z
        .string()
        .max(128)
        .regex(/^CRS_[A-Z0-9_]+$/),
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
export type PrivateEmailCrsAssessmentProposal = Pick<
  PrivateEmailApprovalScope,
  'projectId' | 'conversationId' | 'mailboxId'
> & { assessmentDigest: string };
export type PrivateEmailStoredCrsAssessment = {
  decision: 'auto_execute' | 'requires_approval' | 'blocked' | 'unscorable';
  report?: { reasonCode: string; score?: number; threshold?: number };
  policyVersion: number | null;
  policyGroupId: string;
  policyDigest: string | null;
};
export type PrivateEmailCrsAssessmentClaimResult =
  | { state: 'claimed' | 'pending' | 'failed' }
  | { state: 'completed'; assessment: PrivateEmailStoredCrsAssessment }
  | { state: 'conflict' };
const assessmentProposalSchema = z.strictObject({
  assessmentDigest: hash,
  projectId: id.nullable(),
  conversationId: id,
  mailboxId: id,
});
const storedCrsAssessmentSchema: z.ZodType<PrivateEmailStoredCrsAssessment> = z.strictObject({
  decision: z.enum(['auto_execute', 'requires_approval', 'blocked', 'unscorable']),
  report: crsAssessment.shape.report,
  policyVersion: z.number().int().positive().safe().nullable(),
  policyGroupId: id,
  policyDigest: hash.nullable(),
});
const assessmentClaimSchema = z.strictObject({
  tenantId: id,
  userId: id,
  responseMessageId: id,
  generationCreatedAt: z.number().int().positive().safe(),
  toolCallId: id,
  ...assessmentProposalSchema.shape,
  state: z.enum(['pending', 'completed', 'failed']),
  assessment: storedCrsAssessmentSchema.optional(),
});
type AssessmentClaimRecord = z.infer<typeof assessmentClaimSchema> & { _id: string };
type ApprovalStore = {
  recordReview: (input: PrivateEmailStoredReview) => Promise<void>;
  readReview: (input: PrivateEmailReviewIdentity) => Promise<PrivateEmailStoredReview | null>;
  claimCrsAssessment: (
    identity: PrivateEmailReviewIdentity,
    proposal: PrivateEmailCrsAssessmentProposal,
  ) => Promise<PrivateEmailCrsAssessmentClaimResult>;
  completeCrsAssessment: (
    identity: PrivateEmailReviewIdentity,
    proposal: PrivateEmailCrsAssessmentProposal,
    assessment: PrivateEmailStoredCrsAssessment,
  ) => Promise<void>;
  failCrsAssessment: (
    identity: PrivateEmailReviewIdentity,
    proposal: PrivateEmailCrsAssessmentProposal,
  ) => Promise<void>;
  readCrsAssessment: (
    identity: PrivateEmailReviewIdentity,
    proposal: PrivateEmailCrsAssessmentProposal,
  ) => Promise<PrivateEmailCrsAssessmentClaimResult>;
  finalizeReview: (
    identity: PrivateEmailReviewIdentity,
    input: PrivateEmailStoredApproval,
    originalApprovalDigest?: string,
  ) => Promise<void>;
  record: (input: PrivateEmailStoredApproval) => Promise<void>;
  read: (input: PrivateEmailApprovalScope) => Promise<PrivateEmailStoredApproval | null>;
  consume: (receiptId: string, input: PrivateEmailApprovalScope) => Promise<boolean>;
};

function normalizeStoredReview(input: PrivateEmailStoredReview): PrivateEmailStoredReview {
  const assessment = input.crsAssessment;
  const report = assessment?.report;
  if (!assessment || !report) return input;
  return {
    ...input,
    crsAssessment: {
      decision: assessment.decision,
      report: {
        reasonCode: report.reasonCode,
        ...(typeof report.score === 'number' && { score: report.score }),
        ...(typeof report.threshold === 'number' && { threshold: report.threshold }),
      },
    },
  };
}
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
  const assessmentKey = (
    identity: PrivateEmailReviewIdentity,
    proposal: PrivateEmailCrsAssessmentProposal,
  ) =>
    JSON.stringify([
      identity.tenantId,
      identity.userId,
      identity.responseMessageId,
      identity.generationCreatedAt,
      identity.toolCallId,
      proposal.projectId,
      proposal.conversationId,
      proposal.mailboxId,
      proposal.assessmentDigest,
    ]);
  const assessmentClaims = () => {
    const db = connection.db;
    if (!db) throw new Error('EMAIL_APPROVAL_STORE_UNAVAILABLE');
    return db.collection<AssessmentClaimRecord>('private_email_send_crs_assessments');
  };
  const readAssessmentClaim = async (
    identity: PrivateEmailReviewIdentity,
    proposal: PrivateEmailCrsAssessmentProposal,
  ): Promise<PrivateEmailCrsAssessmentClaimResult> => {
    const stored = await assessmentClaims().findOne(
      { _id: assessmentKey(identity, proposal) },
      { readPreference: 'primary', projection: { _id: 0 } },
    );
    if (!stored) return { state: 'conflict' };
    const rawAssessment = stored.assessment as
      | (PrivateEmailStoredCrsAssessment & {
          report?: { reasonCode: string; score?: number | null; threshold?: number | null };
        })
      | undefined;
    const parsed = assessmentClaimSchema.parse({
      ...stored,
      ...(rawAssessment && {
        assessment: {
          ...rawAssessment,
          ...(rawAssessment.report && {
            report: {
              reasonCode: rawAssessment.report.reasonCode,
              ...(typeof rawAssessment.report.score === 'number' && {
                score: rawAssessment.report.score,
              }),
              ...(typeof rawAssessment.report.threshold === 'number' && {
                threshold: rawAssessment.report.threshold,
              }),
            },
          }),
        },
      }),
    });
    if (
      parsed.tenantId !== identity.tenantId ||
      parsed.userId !== identity.userId ||
      parsed.assessmentDigest !== proposal.assessmentDigest ||
      parsed.projectId !== proposal.projectId ||
      parsed.conversationId !== proposal.conversationId ||
      parsed.mailboxId !== proposal.mailboxId
    )
      return { state: 'conflict' };
    if (parsed.state === 'completed') {
      if (!parsed.assessment) throw new Error('EMAIL_APPROVAL_ASSESSMENT_STORE_UNAVAILABLE');
      return { state: 'completed', assessment: parsed.assessment };
    }
    return { state: parsed.state };
  };
  const store: ApprovalStore = {
    async recordReview(input) {
      const value = reviewSchema.parse(normalizeStoredReview(input));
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
      return stored ? reviewSchema.parse(normalizeStoredReview(stored)) : null;
    },
    async claimCrsAssessment(identityInput, proposalInput) {
      const identity = reviewIdentitySchema.parse(identityInput);
      const proposal = assessmentProposalSchema.parse(proposalInput);
      collection(identity);
      const claims = assessmentClaims();
      try {
        await claims.insertOne(
          { ...identity, ...proposal, _id: assessmentKey(identity, proposal), state: 'pending' },
          { writeConcern },
        );
        return { state: 'claimed' };
      } catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 11000) throw error;
      }
      return readAssessmentClaim(identity, proposal);
    },
    async completeCrsAssessment(identityInput, proposalInput, assessmentInput) {
      const identity = reviewIdentitySchema.parse(identityInput);
      const proposal = assessmentProposalSchema.parse(proposalInput);
      const assessment = storedCrsAssessmentSchema.parse({
        ...assessmentInput,
        ...(assessmentInput.report && {
          report: {
            reasonCode: assessmentInput.report.reasonCode,
            ...(typeof assessmentInput.report.score === 'number' && {
              score: assessmentInput.report.score,
            }),
            ...(typeof assessmentInput.report.threshold === 'number' && {
              threshold: assessmentInput.report.threshold,
            }),
          },
        }),
      });
      collection(identity);
      const claims = assessmentClaims();
      const result = await claims.updateOne(
        { _id: assessmentKey(identity, proposal), ...proposal, state: 'pending' },
        { $set: { state: 'completed', assessment } },
        { writeConcern },
      );
      if (result.modifiedCount === 1) return;
      const current = await readAssessmentClaim(identity, proposal);
      if (
        current.state !== 'completed' ||
        JSON.stringify(current.assessment) !== JSON.stringify(assessment)
      )
        throw new Error('EMAIL_APPROVAL_ASSESSMENT_STORE_CONFLICT');
    },
    async failCrsAssessment(identityInput, proposalInput) {
      const identity = reviewIdentitySchema.parse(identityInput);
      const proposal = assessmentProposalSchema.parse(proposalInput);
      collection(identity);
      await assessmentClaims().updateOne(
        { _id: assessmentKey(identity, proposal), ...proposal, state: 'pending' },
        { $set: { state: 'failed' } },
        { writeConcern },
      );
    },
    async readCrsAssessment(identityInput, proposalInput) {
      const identity = reviewIdentitySchema.parse(identityInput);
      const proposal = assessmentProposalSchema.parse(proposalInput);
      collection(identity);
      return readAssessmentClaim(identity, proposal);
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
