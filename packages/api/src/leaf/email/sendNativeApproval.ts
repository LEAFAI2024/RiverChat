import { createHash } from 'node:crypto';
import { ZodError } from 'zod';
import { logger } from '@librechat/data-schemas';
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
import { describePrivateEmailCrsReport } from './report';

type ReviewResult = Awaited<ReturnType<NonNullable<ResolvedToolApprovalHook['hook']>>>;
type ReviewInput = Parameters<NonNullable<ResolvedToolApprovalHook['hook']>>[0];
type ApprovalRecorder = Pick<
  ReturnType<typeof import('@librechat/data-schemas').createPrivateEmailApprovalStore>,
  'recordReview' | 'readReview' | 'finalizeReview'
>;

const approvalStoreErrorCodes = new Set([
  'EMAIL_APPROVAL_SCOPE_MISMATCH',
  'EMAIL_APPROVAL_STORE_UNAVAILABLE',
  'EMAIL_APPROVAL_REVIEW_CONFLICT',
]);

function approvalFailureCode(error: unknown): string {
  if (error instanceof ZodError) return 'EMAIL_APPROVAL_REVIEW_INVALID';
  if (error instanceof Error && error.name === 'MongoServerError' && 'code' in error) {
    switch (error.code) {
      case 13:
        return 'EMAIL_APPROVAL_DATABASE_UNAUTHORIZED';
      case 64:
        return 'EMAIL_APPROVAL_DATABASE_WRITE_CONCERN';
      case 121:
        return 'EMAIL_APPROVAL_DATABASE_DOCUMENT_INVALID';
    }
    return 'EMAIL_APPROVAL_DATABASE_WRITE_FAILED';
  }
  if (error instanceof Error && error.name === 'MongoServerSelectionError')
    return 'EMAIL_APPROVAL_DATABASE_UNREACHABLE';
  return error instanceof Error && approvalStoreErrorCodes.has(error.message)
    ? error.message
    : 'UNCLASSIFIED_STORE_ERROR';
}

function denyWithCrsReport(
  code: string,
  assessment?: PrivateEmailStoredReview['crsAssessment'],
): ReviewResult {
  const report = describePrivateEmailCrsReport(assessment?.report);
  return { decision: 'deny', reason: [code, report].filter(Boolean).join(' · ') };
}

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

/** Persist a verified resume receipt against the exact private Email proposal. */
export function createPrivateEmailDecisionRecorder(
  store: Pick<ApprovalRecorder, 'readReview' | 'finalizeReview'>,
) {
  return async (
    receipt: ActionApprovalReceipt,
    edited?: PrivateEmailApprovalExpectation & { originalDigest: string },
  ): Promise<void> => {
    if (
      receipt.toolName !== privateEmailSendActionToolName ||
      !validId(receipt.tenantId) ||
      (receipt.decision === 'edit') !== (receipt.emailEditedArguments !== undefined) ||
      (edited !== undefined && receipt.decision !== 'edit') ||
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
      review = await store.readReview(identity);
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
      (receipt.emailEditedArguments !== undefined &&
        receipt.argumentsDigest !== digestActionApprovalArguments(receipt.emailEditedArguments)) ||
      typeof receipt.recordedAt !== 'string' ||
      !Number.isFinite(Date.parse(receipt.recordedAt))
    )
      throw new ActionApprovalError('ACTION_APPROVAL_CONFLICT');

    // The resume claim is verified first. Dispatch must then prepare and bind the edited MIME.
    if (receipt.decision === 'edit' && !edited) return;
    if (edited) {
      const editedScope = parseExpectation(edited);
      const { approvalDigest: _digest, ...originalScope } = parseExpectation({
        ...review,
        generation: {
          responseMessageId: review.responseMessageId,
          generationCreatedAt: review.generationCreatedAt,
        },
      });
      const { approvalDigest, ...scope } = editedScope;
      if (
        edited.originalDigest !== review.approvalDigest ||
        !validHash(approvalDigest) ||
        digestActionApprovalArguments(scope) !== digestActionApprovalArguments(originalScope)
      )
        throw new ActionApprovalError('ACTION_APPROVAL_CONFLICT');
    }

    const stored: PrivateEmailStoredApproval = {
      tenantId: review.tenantId,
      userId: review.userId,
      projectId: review.projectId,
      conversationId: review.conversationId,
      mailboxId: review.mailboxId,
      approvalDigest: edited?.approvalDigest ?? review.approvalDigest,
      responseMessageId: review.responseMessageId,
      generationCreatedAt: review.generationCreatedAt,
      policyVersion: review.policyVersion,
      policyGroupId: review.policyGroupId,
      policyDigest: review.policyDigest,
      receiptId: receiptId(receipt, edited ? parseExpectation(edited) : review),
      decision: receipt.decision === 'reject' ? 'reject' : 'approve',
      recordedAt: receipt.recordedAt,
    };
    if (edited) {
      await store.finalizeReview(identity, stored, review.approvalDigest);
    } else {
      await store.finalizeReview(identity, stored);
    }
  };
}

/** Request-bound bridge from RiverChat's native HITL receipt to the durable Email approval store. */
export function bindPrivateEmailNativeApproval(
  response: object,
  deps: {
    tenantId?: string;
    userId: string;
    store: ApprovalRecorder;
    prepareReview: (
      input: ReviewInput,
      signal?: AbortSignal,
    ) => Promise<{
      review: ReviewResult;
      expectation: PrivateEmailApprovalExpectation | null;
      crsAssessment?: NonNullable<PrivateEmailStoredReview['crsAssessment']>;
    }>;
    onDenied?: HookCallback<'PermissionDenied'>;
  },
): void {
  if ((deps.tenantId !== undefined && !validId(deps.tenantId)) || !validId(deps.userId))
    throw new ActionApprovalError('ACTION_APPROVAL_INVALID');

  const callbacks: ActionApprovalCallbacks = {
    allowedDecisions: ['approve', 'reject', 'edit'],
    crsGateToolNames: [privateEmailSendActionToolName],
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
      if (result.review?.decision === 'deny')
        return result.crsAssessment
          ? {
              ...result.review,
              reason: [
                result.review.reason,
                describePrivateEmailCrsReport(result.crsAssessment.report),
              ]
                .filter(Boolean)
                .join(' · '),
            }
          : result.review;
      if (result.review?.decision === 'allow' && !result.expectation) return result.review;
      if (!result.expectation)
        return denyWithCrsReport('EMAIL_SEND_APPROVAL_UNAVAILABLE', result.crsAssessment);
      const scope = parseExpectation(result.expectation);
      if (
        (deps.tenantId !== undefined && scope.tenantId !== deps.tenantId) ||
        scope.userId !== deps.userId ||
        scope.conversationId !== generation.conversationId ||
        scope.responseMessageId !== generation.assistantMessageId ||
        scope.generationCreatedAt !== generation.runEpoch ||
        (scope.projectId !== null && !validId(scope.projectId)) ||
        !validId(scope.conversationId) ||
        !validId(scope.mailboxId) ||
        !validHash(scope.approvalDigest) ||
        !validId(scope.policyGroupId) ||
        (scope.policyVersion === null
          ? scope.policyDigest !== null
          : !validHash(scope.policyDigest) ||
            !Number.isSafeInteger(scope.policyVersion) ||
            scope.policyVersion <= 0)
      )
        return denyWithCrsReport('EMAIL_SEND_APPROVAL_SCOPE_MISMATCH', result.crsAssessment);

      const argumentsDigest = digestActionApprovalArguments(input.toolInput);
      try {
        await deps.store.recordReview({
          ...scope,
          toolCallId: input.toolUseId,
          argumentsDigest,
          ...(result.crsAssessment && { crsAssessment: result.crsAssessment }),
        });
      } catch (error) {
        if (
          result.review?.decision === 'ask' &&
          approvalFailureCode(error) === 'EMAIL_APPROVAL_REVIEW_CONFLICT'
        ) {
          // Keep the first assessment for a replay of the same proposal. MIME, scope,
          // policy and arguments must still match the persisted review.
          const previous = await deps.store
            .readReview({
              tenantId: scope.tenantId,
              userId: scope.userId,
              responseMessageId: scope.responseMessageId,
              generationCreatedAt: scope.generationCreatedAt,
              toolCallId: input.toolUseId,
            })
            .catch(() => null);
          if (
            previous?.argumentsDigest === argumentsDigest &&
            previous.toolCallId === input.toolUseId &&
            (Object.keys(scope) as (keyof PrivateEmailApprovalScope)[]).every(
              (key) => previous[key] === scope[key],
            )
          ) {
            return {
              decision: 'ask',
              reason:
                describePrivateEmailCrsReport(previous.crsAssessment?.report) ??
                'EMAIL_SEND_APPROVAL_REQUIRED',
            };
          }
        }
        logger.error(
          `[PrivateEmailApproval] Review persistence failed: ${approvalFailureCode(error)}`,
        );
        return denyWithCrsReport('EMAIL_SEND_APPROVAL_UNAVAILABLE', result.crsAssessment);
      }
      return result.review;
    },
    recordDecision: createPrivateEmailDecisionRecorder(deps.store),
  };

  bindActionApprovalToolCallbacks(response, [privateEmailSendActionToolName], callbacks);
}
