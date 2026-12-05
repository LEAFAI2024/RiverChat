import { z } from 'zod';
import { logger } from '@librechat/data-schemas';
import { createHmac, randomUUID } from 'node:crypto';
import type { PrivateEmailSendJournal, PrivateEmailSendReservation } from '@librechat/data-schemas';
import type { PrivateEmailSentReference } from 'librechat-data-provider';
import type {
  PrivateEmailSendDispatchAuthorization,
  PrivateEmailSendInstruction,
} from './sendInstruction';
import type { PrivateEmailCrsAssessment as Assessment } from './sendCrs';
import type { PrivateEmailCrsInvocationContext } from './sendRisk';
import type { PrivateEmailSendContent } from './sendApproval';
import type { RoundcubeSendOutcome } from './sendTransport';
import type { PrivateEmailCrsReport } from './report';
import {
  digestPrivateEmailCrsProposal,
  digestPrivateEmailSendApproval,
  parsePrivateEmailSendContent,
} from './sendApproval';
import {
  createPrivateDraftContextOperationResolver,
  snapshotPrivateDraftInvocation,
} from './draftInvocation';
import { PrivateEmailSendInstructionInvalidError } from './sendPreflightError';
import { privateEmailCrsAssessmentSchema } from './sendCrs';

type Journal = Partial<Pick<PrivateEmailSendJournal, 'bindWorkSessionAttempt'>> & {
  lookup: (
    reservation: PrivateEmailSendReservation,
  ) => Promise<'absent' | 'pending' | 'sent' | 'conflict'>;
  reserve: (
    reservation: PrivateEmailSendReservation,
  ) => Promise<'acquired' | 'pending' | 'sent' | 'conflict'>;
  complete: (
    reservation: PrivateEmailSendReservation,
    sentCopy?: PrivateEmailSentReference,
  ) => Promise<void>;
  readSentEvidence: (reservation: PrivateEmailSendReservation) => Promise<{
    sentCopy?: PrivateEmailSentReference;
    report?: PrivateEmailCrsReport;
    policyGroupId?: string;
  } | null>;
  releaseBeforeDispatch: (reservation: PrivateEmailSendReservation) => Promise<void>;
  cancelBeforeProviderCall: (reservation: PrivateEmailSendReservation) => Promise<void>;
};
/** Supplied only by the authenticated WorkSession adapter after attempt admission. */
export type PrivateEmailSendWorkSession = Omit<
  NonNullable<PrivateEmailSendReservation['workSessionBinding']>,
  'workScope'
> & {
  workId: string;
  argumentsDigest: string;
  beforeDispatch(): Promise<void>;
};

type Dependencies = {
  journal: Journal;
  operationKey: Buffer;
  verifyGeneration: Parameters<typeof createPrivateDraftContextOperationResolver>[1];
  /** Server resolves the persisted user instruction associated with the verified generation. */
  resolveUserInstruction: (
    invocation: unknown,
    content: PrivateEmailSendContent,
  ) => Promise<PrivateEmailSendInstruction>;
  /** Trusted host derives the content from current session, Project, mailbox and file evidence. */
  authorize: (
    content: PrivateEmailSendContent,
    sessionId: string,
    receipt?: { policyGroupId?: string },
  ) => Promise<boolean>;
  /** Produces the exact MIME and preview from the same authorized server-owned content. */
  prepareMime: (content: PrivateEmailSendContent, operationId: string) => Promise<Buffer>;
  /** Uses the current Project CRS policy and a server-owned assessment. */
  assess: (
    content: PrivateEmailSendContent,
    context: PrivateEmailCrsInvocationContext,
    signal?: AbortSignal,
  ) => Promise<Assessment>;
  resolveAssessment?: (input: {
    content: PrivateEmailSendContent;
    digest: string;
    assessmentDigest: string;
    toolInput: unknown;
    argumentsDigest?: string;
    invocation: unknown;
    signal?: AbortSignal;
    assess: (
      context: PrivateEmailCrsInvocationContext,
      signal?: AbortSignal,
    ) => Promise<Assessment>;
  }) => Promise<Assessment>;
  /** Checks persisted human approval for the exact MIME and envelope digest. */
  hasApproval: (
    content: PrivateEmailSendContent,
    digest: string,
    assessment: Readonly<Assessment>,
  ) => Promise<boolean>;
  /** Atomically rechecks access, consumes required approval and marks the journal dispatching. */
  authorizeAndBegin: (
    reservation: PrivateEmailSendReservation,
    content: PrivateEmailSendContent,
    approvalRequired: boolean,
    authorization: Readonly<PrivateEmailSendDispatchAuthorization>,
    invocation: unknown,
  ) => Promise<boolean>;
  /** Sends exactly the supplied MIME bytes and envelope; an exception means unknown outcome. */
  send: (
    envelope: { from: string; recipients: string[] },
    mime: Buffer,
    dispatch: {
      reservation: Readonly<PrivateEmailSendReservation>;
      content: Readonly<PrivateEmailSendContent>;
      beforeDispatch: () => Promise<void>;
    },
    signal?: AbortSignal,
  ) => Promise<RoundcubeSendOutcome>;
};
export type PrivateEmailSendAssessmentResolver = NonNullable<Dependencies['resolveAssessment']>;

function freezeContent(content: PrivateEmailSendContent): PrivateEmailSendContent {
  Object.freeze(content.to);
  Object.freeze(content.cc);
  Object.freeze(content.bcc);
  Object.freeze(content.envelopeRecipients);
  for (const attachment of content.attachments) Object.freeze(attachment);
  Object.freeze(content.attachments);
  if (content.sourceMessage) Object.freeze(content.sourceMessage);
  return Object.freeze(content);
}

/** Server-only operation; identity is derived from the verified SDK invocation. */
export function createPrivateEmailSendService(deps: Dependencies) {
  if (!Buffer.isBuffer(deps.operationKey) || deps.operationKey.length !== 32)
    throw new Error('EMAIL_SEND_KEY_INVALID');
  if (typeof deps.resolveUserInstruction !== 'function')
    throw new Error('EMAIL_SEND_INSTRUCTION_RESOLVER_INVALID');
  const operationKey = createHmac('sha256', deps.operationKey)
    .update('private-email-send-operation-v1')
    .digest();
  const verifyInvocation = createPrivateDraftContextOperationResolver(
    operationKey,
    deps.verifyGeneration,
  );
  const resolveOperation = async (
    invocation: unknown,
    context: Parameters<typeof verifyInvocation>[1],
    content: PrivateEmailSendContent,
  ): Promise<{ operationId: string; instruction: PrivateEmailSendInstruction }> => {
    await verifyInvocation(invocation, context);
    const instruction = await deps.resolveUserInstruction(invocation, content);
    const instructionMessageId = z
      .string()
      .min(1)
      .max(256)
      .refine((value) => value === value.trim() && !/\p{Cc}/u.test(value))
      .parse(instruction.instructionMessageId);
    const bytes = createHmac('sha256', operationKey)
      .update(
        JSON.stringify([
          'private-email-send-intent-v1',
          instructionMessageId,
          instruction.assistantMessageId,
          instruction.runEpoch,
          instruction.nativeTenantId,
          instruction.directUserAuthorization,
          content.tenantId,
          content.userId,
          content.projectId,
          content.conversationId,
          content.mailboxId,
        ]),
      )
      .digest()
      .subarray(0, 16);
    bytes[6] = (bytes[6] & 0x0f) | 0x80;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.toString('hex');
    return {
      operationId: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`,
      instruction,
    };
  };
  const preparedAssessments = new Map<string, Promise<Assessment>>();
  const buildPlan = async (
    input: unknown,
    sessionId: string,
    invocation: unknown,
    signal?: AbortSignal,
  ) => {
    const invocationSnapshot = snapshotPrivateDraftInvocation(invocation);
    const parsed = parsePrivateEmailSendContent(input);
    const content = freezeContent(parsed);
    if (!/^[a-f0-9]{64}$/.test(sessionId)) throw new Error('EMAIL_SEND_SESSION_INVALID');
    if (!invocationSnapshot) throw new Error('EMAIL_SEND_EXECUTION_CONTEXT_INVALID');
    if (signal?.aborted || (await deps.authorize(content, sessionId)) !== true)
      throw new Error('EMAIL_SEND_ACCESS_DENIED');
    const resolved = await resolveOperation(
      invocationSnapshot,
      {
        actor: {
          tenantId: content.tenantId,
          userId: content.userId,
          sessionId,
          surface: 'ai',
          projectId: content.projectId,
          conversationId: content.conversationId,
        },
        mailboxId: content.mailboxId,
      },
      content,
    );
    const { operationId, instruction } = resolved;
    const prepared = await deps.prepareMime(content, operationId);
    if (!Buffer.isBuffer(prepared) || prepared.length === 0)
      throw new Error('EMAIL_SEND_MIME_INVALID');
    const mime = Buffer.from(prepared);
    const digest = digestPrivateEmailSendApproval(content, mime);
    return { content, operationId, mime, digest, invocationSnapshot, instruction };
  };
  type AssessedPlan = Awaited<ReturnType<typeof buildPlan>> & {
    assessment: Assessment;
    approvalRequired: boolean;
  };
  const assessPlan = async (
    plan: Awaited<ReturnType<typeof buildPlan>>,
    toolInput: unknown,
    invocation: unknown,
    signal?: AbortSignal,
    argumentsDigest?: string,
  ): Promise<AssessedPlan> => {
    const resolveAssessment = deps.resolveAssessment;
    if (typeof resolveAssessment !== 'function') {
      logger.error(
        '[PrivateEmailSend] EMAIL_SEND_ASSESSMENT_RESOLVER_UNAVAILABLE stage=assessment_configuration',
      );
      throw new Error('EMAIL_SEND_ASSESSMENT_RESOLVER_UNAVAILABLE');
    }
    const score = (context: PrivateEmailCrsInvocationContext, assessmentSignal?: AbortSignal) =>
      deps.assess(plan.content, context, assessmentSignal);
    const assessmentDigest = digestPrivateEmailCrsProposal(plan.content);
    const assessment = await resolveAssessment({
      content: plan.content,
      digest: plan.digest,
      assessmentDigest,
      toolInput,
      argumentsDigest,
      invocation,
      signal,
      assess: score,
    }).then(
      (result) => {
        const parsed = privateEmailCrsAssessmentSchema.safeParse(result);
        if (!parsed.success) {
          logger.warn('[PrivateEmailSend] CRS_RESULT_INVALID stage=assessment_validation');
          throw parsed.error;
        }
        return Object.freeze(parsed.data);
      },
      (error: unknown) => {
        const code =
          error instanceof Error && error.message === 'EMAIL_SEND_POLICY_CHANGED'
            ? 'EMAIL_SEND_POLICY_CHANGED'
            : 'EMAIL_SEND_POLICY_UNAVAILABLE';
        logger.warn(`[PrivateEmailSend] ${code} stage=assessment`);
        throw error;
      },
    );
    return {
      ...plan,
      assessment,
      approvalRequired: assessment.decision !== 'auto_execute',
    };
  };
  const service = async (
    input: unknown,
    sessionId: string,
    invocation: unknown,
    signal?: AbortSignal,
    resumedFromReview = false,
    reviewed?: { digest: string; assessment: Assessment },
    workSession?: PrivateEmailSendWorkSession,
  ) => {
    let plan: Awaited<ReturnType<typeof buildPlan>>;
    try {
      plan = await buildPlan(input, sessionId, invocation, signal);
    } catch (error) {
      if (error instanceof PrivateEmailSendInstructionInvalidError)
        return { ok: false as const, code: 'EMAIL_SEND_INSTRUCTION_INVALID' as const };
      if (error instanceof Error && error.message === 'EMAIL_SEND_INVALID')
        return { ok: false as const, code: 'EMAIL_SEND_PLAN_INVALID' as const };
      if (error instanceof Error && error.message === 'EMAIL_SEND_SESSION_INVALID')
        return { ok: false as const, code: 'EMAIL_SEND_SESSION_INVALID' as const };
      if (error instanceof Error && error.message === 'EMAIL_SEND_EXECUTION_CONTEXT_INVALID')
        return { ok: false as const, code: 'EMAIL_SEND_EXECUTION_CONTEXT_INVALID' as const };
      if (error instanceof Error && error.message === 'EMAIL_SEND_MIME_INVALID')
        return { ok: false as const, code: 'EMAIL_SEND_MIME_INVALID' as const };
      if (error instanceof Error && error.message === 'EMAIL_SEND_ACCESS_DENIED')
        return { ok: false as const, code: 'EMAIL_SEND_ACCESS_DENIED' as const };
      throw error;
    }
    const { content, operationId, mime, digest, invocationSnapshot, instruction } = plan;
    if (
      workSession &&
      (workSession.toolCallId !== invocationSnapshot.toolCall.id ||
        !deps.journal.bindWorkSessionAttempt)
    )
      return { ok: false as const, code: 'EMAIL_SEND_EXECUTION_CONTEXT_INVALID' as const };
    const reservation = Object.freeze({
      tenantId: content.tenantId,
      userId: content.userId,
      sessionId,
      projectId: content.projectId,
      conversationId: content.conversationId,
      mailboxId: content.mailboxId,
      mailboxRevision: content.mailboxRevision,
      operationId: operationId.toLowerCase(),
      attemptId: workSession?.attemptId ?? randomUUID(),
      digest,
      ...(workSession && {
        workSessionBinding: {
          operationId: workSession.operationId,
          attemptId: workSession.attemptId,
          toolCallId: workSession.toolCallId,
          workScope: { workId: workSession.workId, argumentsDigest: workSession.argumentsDigest },
        },
      }),
    });
    const existingSend = async () => {
      if (workSession) return { ok: false as const, code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' as const };
      if (!(await deps.authorize(content, sessionId)))
        return { ok: false as const, code: 'EMAIL_SEND_ACCESS_DENIED' as const };
      let evidence: Awaited<ReturnType<Journal['readSentEvidence']>>;
      try {
        evidence = await deps.journal.readSentEvidence(reservation);
      } catch {
        // A storage failure cannot undo the accepted send or establish its evidence.
        evidence = null;
      }
      if (!(await deps.authorize(content, sessionId, { policyGroupId: evidence?.policyGroupId })))
        return { ok: false as const, code: 'EMAIL_SEND_ACCESS_DENIED' as const };
      const sent = evidence?.sentCopy;
      return {
        ok: true as const,
        status: 'sent' as const,
        ...(evidence?.report && { report: evidence.report }),
        ...(sent
          ? {
              sent: {
                ...sent,
                mailboxId: content.mailboxId,
                mailboxRevision: content.mailboxRevision,
              },
            }
          : {}),
      };
    };
    const previous = await deps.journal.lookup(reservation);
    if (previous === 'sent') {
      return existingSend();
    }
    if (previous === 'conflict')
      return { ok: false as const, code: 'EMAIL_SEND_CONFLICT' as const };
    if (previous !== 'absent')
      return { ok: false as const, code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' as const };
    let assessment: Assessment | undefined;
    if (reviewed) {
      if (reviewed.digest !== digest) {
        return { ok: false as const, code: 'EMAIL_SEND_APPROVAL_REQUIRED' as const };
      }
      try {
        assessment = privateEmailCrsAssessmentSchema.parse(reviewed.assessment);
      } catch {
        return { ok: false as const, code: 'EMAIL_SEND_APPROVAL_REQUIRED' as const };
      }
    } else {
      const prepared = preparedAssessments.get(digest);
      if (prepared) {
        try {
          assessment = await prepared;
        } catch {
          return { ok: false as const, code: 'EMAIL_SEND_POLICY_DENIED' as const };
        }
      } else {
        try {
          assessment = (await assessPlan(plan, input, invocation, signal)).assessment;
        } catch {
          return { ok: false as const, code: 'EMAIL_SEND_POLICY_DENIED' as const };
        }
      }
    }
    // A resumed proposal stays approval-gated even if its original score was below threshold.
    if (!assessment) return { ok: false as const, code: 'EMAIL_SEND_POLICY_DENIED' as const };
    const authorization: PrivateEmailSendDispatchAuthorization = {
      kind: 'crs',
      instruction,
      assessment,
    };
    const approvalRequired = assessment.decision !== 'auto_execute' || resumedFromReview;
    if (
      approvalRequired &&
      (!assessment || (await deps.hasApproval(content, digest, assessment)) !== true)
    )
      return {
        ok: false as const,
        code: 'EMAIL_SEND_APPROVAL_REQUIRED' as const,
        ...(assessment.report ? { report: assessment.report } : {}),
      };
    const state = await deps.journal.reserve(reservation);
    if (state === 'sent') {
      return existingSend();
    }
    if (state === 'conflict') return { ok: false as const, code: 'EMAIL_SEND_CONFLICT' as const };
    if (state === 'pending')
      return { ok: false as const, code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' as const };
    if (state !== 'acquired')
      return { ok: false as const, code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' as const };
    const release = async (
      code: 'EMAIL_SEND_ACCESS_DENIED' | 'EMAIL_SEND_CANCELLED' | 'EMAIL_SEND_RETRYABLE',
    ) => {
      try {
        await deps.journal.releaseBeforeDispatch(reservation);
        return { ok: false as const, code };
      } catch {
        return { ok: false as const, code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' as const };
      }
    };
    if (workSession) {
      try {
        if (!(await deps.journal.bindWorkSessionAttempt?.(reservation, reservation.attemptId)))
          return release('EMAIL_SEND_ACCESS_DENIED');
      } catch {
        return release('EMAIL_SEND_ACCESS_DENIED');
      }
    }
    if (signal?.aborted) return release('EMAIL_SEND_CANCELLED');
    let current: Awaited<ReturnType<typeof resolveOperation>>;
    try {
      current = await resolveOperation(
        invocationSnapshot,
        {
          actor: {
            tenantId: content.tenantId,
            userId: content.userId,
            sessionId,
            surface: 'ai',
            projectId: content.projectId,
            conversationId: content.conversationId,
          },
          mailboxId: content.mailboxId,
        },
        content,
      );
    } catch {
      return release('EMAIL_SEND_ACCESS_DENIED');
    }
    if (
      current.operationId !== operationId ||
      JSON.stringify(current.instruction) !== JSON.stringify(instruction)
    )
      return release('EMAIL_SEND_ACCESS_DENIED');
    if (signal?.aborted) return release('EMAIL_SEND_CANCELLED');
    let begun = false;
    let callbackUsed = false;
    let denied: Awaited<ReturnType<typeof release>> | null = null;
    const beforeDispatch = async () => {
      if (callbackUsed) throw new Error('EMAIL_SEND_DISPATCH_REPLAY');
      callbackUsed = true;
      if (signal?.aborted) {
        denied = await release('EMAIL_SEND_CANCELLED');
        throw new Error('EMAIL_SEND_CANCELLED');
      }
      let authorized = false;
      try {
        authorized =
          (await deps.authorizeAndBegin(
            reservation,
            content,
            approvalRequired,
            authorization,
            invocationSnapshot,
          )) === true;
      } catch (error) {
        // The authority already cancelled the dispatch reservation after a final recheck failed.
        if (error instanceof Error && error.message === 'EMAIL_SEND_ACCESS_DENIED') {
          denied = { ok: false as const, code: 'EMAIL_SEND_ACCESS_DENIED' as const };
        }
        throw error;
      }
      if (!authorized) {
        denied = await release('EMAIL_SEND_ACCESS_DENIED');
        throw new Error('EMAIL_SEND_ACCESS_DENIED');
      }
      if (workSession) {
        try {
          await workSession.beforeDispatch();
        } catch (error) {
          await deps.journal.cancelBeforeProviderCall(reservation);
          throw error;
        }
      }
      if (signal?.aborted) {
        await deps.journal.cancelBeforeProviderCall(reservation);
        denied = { ok: false as const, code: 'EMAIL_SEND_CANCELLED' as const };
        throw new Error('EMAIL_SEND_CANCELLED');
      }
      begun = true;
    };
    let sent: PrivateEmailSentReference | undefined;
    try {
      const result = await deps.send(
        { from: content.envelopeFrom, recipients: [...content.envelopeRecipients] },
        Buffer.from(mime),
        { reservation, content, beforeDispatch },
        signal,
      );
      const archived = typeof result === 'object' && result?.status === 'accepted';
      if (!begun || (result !== 'accepted' && !archived))
        return { ok: false as const, code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' as const };
      if (archived) sent = result.sent;
      await deps.journal.complete(reservation, sent);
    } catch {
      if (denied) return denied;
      if (!callbackUsed)
        return release(signal?.aborted ? 'EMAIL_SEND_CANCELLED' : 'EMAIL_SEND_RETRYABLE');
      return { ok: false as const, code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' as const };
    }
    // An accepted send remains accepted; mailbox coordinates require current access.
    if (sent) {
      try {
        if (!(await deps.authorize(content, sessionId))) sent = undefined;
      } catch {
        sent = undefined;
      }
    }
    // The requester must learn a completed side effect even if access changes after dispatch.
    return {
      ok: true as const,
      status: 'sent' as const,
      ...(assessment?.report ? { report: assessment.report } : {}),
      ...(sent
        ? {
            sent: {
              ...sent,
              mailboxId: content.mailboxId,
              mailboxRevision: content.mailboxRevision,
            },
          }
        : {}),
    };
  };
  return Object.assign(service, {
    async prepareApprovalDigest(
      input: unknown,
      sessionId: string,
      invocation: unknown,
      signal?: AbortSignal,
    ) {
      return (await buildPlan(input, sessionId, invocation, signal)).digest;
    },
    /** Native approval and dispatch share operation ID, trusted content, exact MIME and CRS result. */
    async prepareReviewPlan(
      input: unknown,
      sessionId: string,
      invocation: unknown,
      signal?: AbortSignal,
      readAssessment?: (digest: string) => Promise<Assessment | undefined>,
      argumentsDigest?: string,
    ) {
      const plan = await buildPlan(input, sessionId, invocation, signal);
      if (signal?.aborted) throw new Error('EMAIL_SEND_CANCELLED');
      let pending = preparedAssessments.get(plan.digest);
      if (!pending) {
        pending = (async () => {
          const stored = await readAssessment?.(plan.digest);
          if (signal?.aborted) throw new Error('EMAIL_SEND_CANCELLED');
          return (
            stored ??
            (await assessPlan(plan, input, invocation, signal, argumentsDigest)).assessment
          );
        })();
        preparedAssessments.set(plan.digest, pending);
      }
      let assessment: Assessment;
      try {
        assessment = await pending;
      } catch (error) {
        if (preparedAssessments.get(plan.digest) === pending)
          preparedAssessments.delete(plan.digest);
        throw error;
      }
      if (signal?.aborted) throw new Error('EMAIL_SEND_CANCELLED');
      return { ...plan, assessment, approvalRequired: assessment.decision !== 'auto_execute' };
    },
  });
}
