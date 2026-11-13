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
import { parsePrivateEmailSendToolInput } from './sendMcp';

type ReviewResult = Awaited<ReturnType<NonNullable<ResolvedToolApprovalHook['hook']>>>;
type ReviewInput = Parameters<NonNullable<ResolvedToolApprovalHook['hook']>>[0];
type ReviewPreparationInput = Pick<ReviewInput, 'toolName' | 'toolInput' | 'toolUseId'>;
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
        receipt.argumentsDigest,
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
      input: ReviewPreparationInput,
      signal?: AbortSignal,
    ) => Promise<{ review: ReviewResult; expectation: PrivateEmailApprovalExpectation | null }>;
    onDenied?: HookCallback<'PermissionDenied'>;
  },
): void {
  if (!validId(deps.tenantId) || !validId(deps.userId))
    throw new ActionApprovalError('ACTION_APPROVAL_INVALID');

  const callbacks: ActionApprovalCallbacks = {
    allowedDecisions: ['approve', 'reject', 'edit'],
    prepareEditedArguments: (proposedArguments, updatedInput) => {
      let proposed: ReturnType<typeof parsePrivateEmailSendToolInput>;
      let edited: ReturnType<typeof parsePrivateEmailSendToolInput>;
      try {
        proposed = parsePrivateEmailSendToolInput(proposedArguments);
        edited = parsePrivateEmailSendToolInput(updatedInput);
      } catch {
        throw new ActionApprovalError('ACTION_APPROVAL_INVALID');
      }
      const editableFields = new Set(['to', 'cc', 'bcc', 'subject', 'text']);
      const fixedFields = (value: typeof proposed) =>
        Object.fromEntries(Object.entries(value).filter(([key]) => !editableFields.has(key)));
      if (
        digestActionApprovalArguments(fixedFields(proposed)) !==
        digestActionApprovalArguments(fixedFields(edited))
      )
        throw new ActionApprovalError('ACTION_APPROVAL_CONFLICT');
      return Object.freeze({
        ...edited,
        to: Object.freeze([...edited.to]),
        cc: Object.freeze([...edited.cc]),
        bcc: Object.freeze([...edited.bcc]),
        ...(edited.sourceMessage
          ? { sourceMessage: Object.freeze({ ...edited.sourceMessage }) }
          : {}),
        attachments: Object.freeze(edited.attachments.map((item) => Object.freeze({ ...item }))),
      });
    },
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
        (receipt.decision !== 'approve' &&
          receipt.decision !== 'reject' &&
          receipt.decision !== 'edit') ||
        !validId(receipt.claimReference) ||
        !validId(receipt.toolCallId)
      )
        throw new ActionApprovalError('ACTION_APPROVAL_INVALID');
      if (
        (receipt.decision === 'edit' && !receipt.finalArguments) ||
        (receipt.decision !== 'edit' && receipt.finalArguments !== undefined)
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
        (receipt.decision !== 'edit' && receipt.argumentsDigest !== review.argumentsDigest) ||
        (receipt.decision === 'edit' &&
          receipt.argumentsDigest !== digestActionApprovalArguments(receipt.finalArguments)) ||
        typeof receipt.recordedAt !== 'string' ||
        !Number.isFinite(Date.parse(receipt.recordedAt))
      )
        throw new ActionApprovalError('ACTION_APPROVAL_CONFLICT');

      let approvedScope: PrivateEmailApprovalScope = {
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
      };
      if (receipt.decision === 'edit') {
        let result: { review: ReviewResult; expectation: PrivateEmailApprovalExpectation | null };
        try {
          result = await deps.prepareReview({
            toolName: privateEmailSendActionToolName,
            toolInput: receipt.finalArguments,
            toolUseId: receipt.toolCallId,
          });
        } catch {
          throw new ActionApprovalError('ACTION_APPROVAL_INVALID');
        }
        if (result.review?.decision === 'deny')
          throw new ActionApprovalError('ACTION_APPROVAL_INVALID');
        if (!result.expectation) return;
        approvedScope = parseExpectation(result.expectation);
        if (
          approvedScope.tenantId !== review.tenantId ||
          approvedScope.userId !== review.userId ||
          approvedScope.projectId !== review.projectId ||
          approvedScope.conversationId !== review.conversationId ||
          approvedScope.mailboxId !== review.mailboxId ||
          approvedScope.responseMessageId !== review.responseMessageId ||
          approvedScope.generationCreatedAt !== review.generationCreatedAt
        )
          throw new ActionApprovalError('ACTION_APPROVAL_CONFLICT');
      }
      const stored: PrivateEmailStoredApproval = {
        ...approvedScope,
        receiptId: receiptId(receipt, review),
        decision: receipt.decision === 'reject' ? 'reject' : 'approve',
        recordedAt: receipt.recordedAt,
      };
      if (receipt.decision === 'edit')
        await deps.store.finalizeReview(identity, stored, review.argumentsDigest);
      else await deps.store.finalizeReview(identity, stored);
    },
  };

  bindActionApprovalToolCallbacks(response, [privateEmailSendActionToolName], callbacks);
}
