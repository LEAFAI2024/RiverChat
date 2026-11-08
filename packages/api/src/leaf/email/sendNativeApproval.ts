import { createHash } from 'node:crypto';
import type {
  PrivateEmailReviewIdentity,
  PrivateEmailApprovalScope,
  PrivateEmailStoredReview,
  PrivateEmailStoredApproval,
} from '@librechat/data-schemas';
import type { HookCallback } from '@librechat/agents';
import type {
  ActionApprovalCallbacks,
  ActionApprovalReceipt,
} from '../../actionGovernance/approval';
import type { PrivateEmailApprovalExpectation } from './sendApprovalHost';
import type { ResolvedToolApprovalHook } from '../../agents/hitl/hooks';
import {
  ActionApprovalError,
  bindActionApprovalToolCallbacks,
  digestActionApprovalArguments,
  privateEmailSendActionToolName,
  resolveActionApprovalGeneration,
} from '../../actionGovernance/approval';

type ReviewResult = Awaited<ReturnType<NonNullable<ResolvedToolApprovalHook['hook']>>>;
type ReviewInput = Parameters<NonNullable<ResolvedToolApprovalHook['hook']>>[0];
type ApprovalRecorder = Pick<
  ReturnType<typeof import('@librechat/data-schemas').createPrivateEmailApprovalStore>,
  'recordReview' | 'readReview' | 'finalizeReview'
>;

const validHash = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value === value.trim() && !value.includes('\0');

function parseExpectation(value: PrivateEmailApprovalExpectation): PrivateEmailApprovalScope {
  return {
    tenantId: value.tenantId,
    userId: value.userId,
    projectId: value.projectId,
    conversationId: value.conversationId,
    mailboxId: value.mailboxId,
    approvalDigest: value.approvalDigest,
    responseMessageId: value.generation.responseMessageId,
    generationCreatedAt: value.generation.generationCreatedAt,
    policyVersion: value.policyVersion,
    policyGroupId: value.policyGroupId,
    policyDigest: value.policyDigest,
  };
}

function receiptId(receipt: ActionApprovalReceipt, expected: PrivateEmailApprovalScope): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'private-email-native-approval-v1',
        expected.tenantId,
        expected.userId,
        expected.projectId,
        expected.conversationId,
        expected.mailboxId,
        expected.approvalDigest,
        expected.responseMessageId,
        expected.generationCreatedAt,
        receipt.toolCallId,
        receipt.decision,
      ]),
    )
    .digest('hex');
}

/** Request-bound bridge from RiverChat's native HITL receipt to the durable Email approval store. */
export function bindPrivateEmailNativeApproval(
  response: object,
  deps: {
    tenantId: string;
    userId: string;
    store: ApprovalRecorder;
    prepareReview: (
      input: ReviewInput,
      signal?: AbortSignal,
    ) => Promise<{ review: ReviewResult; expectation: PrivateEmailApprovalExpectation | null }>;
    onDenied?: HookCallback<'PermissionDenied'>;
  },
): void {
  if (!validId(deps.tenantId) || !validId(deps.userId))
    throw new ActionApprovalError('ACTION_APPROVAL_INVALID');

  const callbacks: ActionApprovalCallbacks = {
    allowedDecisions: ['approve', 'reject'],
    onDenied: deps.onDenied,
    beforeReview: async (input, signal) => {
      if (
        input.toolName !== privateEmailSendActionToolName ||
        !validId(input.toolUseId) ||
        !input.toolInput ||
        typeof input.toolInput !== 'object' ||
        Array.isArray(input.toolInput)
      )
        return { decision: 'deny', reason: 'EMAIL_SEND_APPROVAL_INVALID' };

      let generation;
      try {
        generation = resolveActionApprovalGeneration(response, deps.userId);
      } catch {
        return { decision: 'deny', reason: 'EMAIL_SEND_APPROVAL_INVALID' };
      }

      const result = await deps.prepareReview(input, signal);
      if (result.review?.decision === 'deny') return result.review;
      if (result.review?.decision === 'allow' && !result.expectation) return result.review;
      if (!result.expectation)
        return { decision: 'deny', reason: 'EMAIL_SEND_APPROVAL_UNAVAILABLE' };
      const scope = parseExpectation(result.expectation);
      if (
        scope.tenantId !== deps.tenantId ||
        scope.userId !== deps.userId ||
        scope.responseMessageId !== generation.assistantMessageId ||
        scope.generationCreatedAt !== generation.runEpoch ||
        (scope.projectId !== null && !validId(scope.projectId)) ||
        !validId(scope.conversationId) ||
        !validId(scope.mailboxId) ||
        !validHash(scope.approvalDigest) ||
        !validHash(scope.policyDigest) ||
        !validId(scope.policyGroupId) ||
        !Number.isSafeInteger(scope.policyVersion) ||
        scope.policyVersion <= 0
      )
        return { decision: 'deny', reason: 'EMAIL_SEND_APPROVAL_SCOPE_MISMATCH' };

      const argumentsDigest = digestActionApprovalArguments(input.toolInput);
      try {
        await deps.store.recordReview({ ...scope, toolCallId: input.toolUseId, argumentsDigest });
      } catch {
        return { decision: 'deny', reason: 'EMAIL_SEND_APPROVAL_UNAVAILABLE' };
      }
      return result.review;
    },
    recordDecision: async (receipt) => {
      if (
        receipt.toolName !== privateEmailSendActionToolName ||
        !validId(receipt.tenantId) ||
        (receipt.decision !== 'approve' && receipt.decision !== 'reject') ||
        receipt.finalArguments !== undefined ||
        !validId(receipt.claimReference) ||
        !validId(receipt.toolCallId)
      )
        throw new ActionApprovalError('ACTION_APPROVAL_INVALID');

      const identity: PrivateEmailReviewIdentity = {
        tenantId: receipt.tenantId,
        userId: receipt.userId,
        responseMessageId: receipt.assistantMessageId,
        generationCreatedAt: receipt.runEpoch,
        toolCallId: receipt.toolCallId,
      };
      let review: PrivateEmailStoredReview | null;
      try {
        review = await deps.store.readReview(identity);
      } catch {
        throw new ActionApprovalError('ACTION_APPROVAL_REQUIRED');
      }
      if (!review) throw new ActionApprovalError('ACTION_APPROVAL_REQUIRED');
      if (
        receipt.tenantId !== review.tenantId ||
        receipt.userId !== review.userId ||
        receipt.conversationId !== review.conversationId ||
        receipt.assistantMessageId !== review.responseMessageId ||
        receipt.runEpoch !== review.generationCreatedAt ||
        receipt.proposedArgumentsDigest !== review.argumentsDigest ||
        receipt.argumentsDigest !== review.argumentsDigest ||
        typeof receipt.recordedAt !== 'string' ||
        !Number.isFinite(Date.parse(receipt.recordedAt))
      )
        throw new ActionApprovalError('ACTION_APPROVAL_CONFLICT');

      const stored: PrivateEmailStoredApproval = {
        tenantId: review.tenantId,
        userId: review.userId,
        projectId: review.projectId,
        conversationId: review.conversationId,
        mailboxId: review.mailboxId,
        approvalDigest: review.approvalDigest,
        responseMessageId: review.responseMessageId,
        generationCreatedAt: review.generationCreatedAt,
        policyVersion: review.policyVersion,
        policyGroupId: review.policyGroupId,
        policyDigest: review.policyDigest,
        receiptId: receiptId(receipt, review),
        decision: receipt.decision,
        recordedAt: receipt.recordedAt,
      };
      await deps.store.finalizeReview(identity, stored);
    },
  };

  bindActionApprovalToolCallbacks(response, [privateEmailSendActionToolName], callbacks);
}
