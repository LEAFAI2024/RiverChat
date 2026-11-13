import { z } from 'zod';
import { createHmac, randomUUID } from 'node:crypto';
import type { PrivateEmailSendReceipt, PrivateEmailSendReservation } from '@librechat/data-schemas';
import type { PrivateEmailSendContent } from './sendApproval';
import {
  createPrivateDraftContextOperationResolver,
  snapshotPrivateDraftInvocation,
} from './draftInvocation';
import { digestPrivateEmailSendApproval, parsePrivateEmailSendContent } from './sendApproval';

type Decision = 'auto_execute' | 'requires_approval' | 'blocked' | 'unscorable';
type Assessment = {
  decision: Decision;
  quotation: 'yes' | 'no' | 'unknown';
  policyVersion: number;
  policyGroupId: string;
  policyDigest: string;
};
type Journal = {
  lookup: (
    reservation: PrivateEmailSendReservation,
  ) => Promise<
    | { status: 'absent' | 'pending' | 'conflict' | 'sent_without_receipt' }
    | { status: 'sent'; receipt: PrivateEmailSendReceipt }
  >;
  reserve: (
    reservation: PrivateEmailSendReservation,
  ) => Promise<
    | { status: 'acquired' | 'pending' | 'conflict' | 'sent_without_receipt' }
    | { status: 'sent'; receipt: PrivateEmailSendReceipt }
  >;
  complete: (
    reservation: PrivateEmailSendReservation,
    receipt: PrivateEmailSendReceipt,
  ) => Promise<void>;
  releaseBeforeDispatch: (reservation: PrivateEmailSendReservation) => Promise<void>;
  cancelBeforeProviderCall: (reservation: PrivateEmailSendReservation) => Promise<void>;
};
type Dependencies = {
  journal: Journal;
  operationKey: Buffer;
  verifyGeneration: Parameters<typeof createPrivateDraftContextOperationResolver>[1];
  /** Server resolves the persisted user instruction associated with the verified generation. */
  resolveUserInstruction: (
    invocation: unknown,
    content: PrivateEmailSendContent,
  ) => Promise<string>;
  /** Trusted host derives the content from current session, Project, mailbox and file evidence. */
  authorize: (content: PrivateEmailSendContent, sessionId: string) => Promise<boolean>;
  /** Produces the exact MIME and preview from the same authorized server-owned content. */
  prepareMime: (content: PrivateEmailSendContent, operationId: string) => Promise<Buffer>;
  /** Uses the current Project CRS policy and a server-owned quotation assessment. */
  assess: (content: PrivateEmailSendContent) => Promise<Assessment>;
  /** Checks persisted human approval for the exact MIME and envelope digest. */
  hasApproval: (content: PrivateEmailSendContent, digest: string) => Promise<boolean>;
  /** Atomically rechecks access, consumes required approval and marks the journal dispatching. */
  authorizeAndBegin: (
    reservation: PrivateEmailSendReservation,
    content: PrivateEmailSendContent,
    approvalRequired: boolean,
    assessment: Readonly<Assessment>,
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
  ) => Promise<{ status: 'accepted'; sentReference: PrivateEmailSendReceipt } | 'unknown'>;
};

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
  const resolveOperationId = async (
    invocation: unknown,
    context: Parameters<typeof verifyInvocation>[1],
    content: PrivateEmailSendContent,
  ): Promise<string> => {
    await verifyInvocation(invocation, context);
    const instruction = z
      .string()
      .min(1)
      .max(256)
      .refine((value) => value === value.trim() && !/\p{Cc}/u.test(value))
      .parse(await deps.resolveUserInstruction(invocation, content));
    const bytes = createHmac('sha256', operationKey)
      .update(
        JSON.stringify([
          'private-email-send-intent-v1',
          instruction,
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
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };
  const buildPlan = async (
    input: unknown,
    sessionId: string,
    invocation: unknown,
    signal?: AbortSignal,
  ) => {
    const invocationSnapshot = snapshotPrivateDraftInvocation(invocation);
    const parsed = parsePrivateEmailSendContent(input);
    const content = freezeContent(parsed);
    if (!/^[a-f0-9]{64}$/.test(sessionId) || !invocationSnapshot)
      throw new Error('EMAIL_SEND_INVALID');
    if (signal?.aborted || (await deps.authorize(content, sessionId)) !== true)
      throw new Error('EMAIL_SEND_ACCESS_DENIED');
    const operationId = await resolveOperationId(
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
    const prepared = await deps.prepareMime(content, operationId);
    if (!Buffer.isBuffer(prepared) || prepared.length === 0) throw new Error('EMAIL_SEND_INVALID');
    const mime = Buffer.from(prepared);
    const digest = digestPrivateEmailSendApproval(content, mime);
    return { content, operationId, mime, digest, invocationSnapshot };
  };
  const parseAssessment = (value: unknown) =>
    z
      .strictObject({
        decision: z.enum(['auto_execute', 'requires_approval', 'blocked', 'unscorable']),
        quotation: z.enum(['yes', 'no', 'unknown']),
        policyVersion: z.number().int().positive().safe(),
        policyGroupId: z
          .string()
          .min(1)
          .max(256)
          .refine((item) => item === item.trim()),
        policyDigest: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .parse(value);
  const assessPlan = async (plan: Awaited<ReturnType<typeof buildPlan>>) => {
    const assessment = Object.freeze(parseAssessment(await deps.assess(plan.content)));
    const policyRequiresReview =
      assessment.decision === 'blocked' || assessment.decision === 'unscorable';
    return {
      ...plan,
      assessment,
      approvalRequired:
        policyRequiresReview ||
        assessment.decision === 'requires_approval' ||
        assessment.quotation !== 'no',
    };
  };
  const service = async (
    input: unknown,
    sessionId: string,
    invocation: unknown,
    signal?: AbortSignal,
  ) => {
    let plan: Awaited<ReturnType<typeof buildPlan>>;
    try {
      plan = await buildPlan(input, sessionId, invocation, signal);
    } catch (error) {
      if (error instanceof Error && error.message === 'EMAIL_SEND_INVALID')
        return { ok: false as const, code: 'EMAIL_SEND_INVALID' as const };
      if (error instanceof Error && error.message === 'EMAIL_SEND_ACCESS_DENIED')
        return { ok: false as const, code: 'EMAIL_SEND_ACCESS_DENIED' as const };
      throw error;
    }
    const { content, operationId, mime, digest, invocationSnapshot } = plan;
    const reservation = Object.freeze({
      tenantId: content.tenantId,
      userId: content.userId,
      sessionId,
      projectId: content.projectId,
      conversationId: content.conversationId,
      mailboxId: content.mailboxId,
      mailboxRevision: content.mailboxRevision,
      operationId: operationId.toLowerCase(),
      attemptId: randomUUID(),
      digest,
    });
    const previous = await deps.journal.lookup(reservation);
    if (previous.status === 'sent') {
      return (await deps.authorize(content, sessionId)) === true
        ? {
            ok: true as const,
            status: 'sent' as const,
            sentReference: {
              ...previous.receipt,
              mailboxId: content.mailboxId,
              mailboxRevision: content.mailboxRevision,
            },
          }
        : { ok: false as const, code: 'EMAIL_SEND_ACCESS_DENIED' as const };
    }
    if (previous.status === 'sent_without_receipt')
      return { ok: false as const, code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' as const };
    if (previous.status === 'conflict')
      return { ok: false as const, code: 'EMAIL_SEND_CONFLICT' as const };
    if (previous.status !== 'absent')
      return { ok: false as const, code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' as const };
    let assessed: Awaited<ReturnType<typeof assessPlan>>;
    try {
      assessed = await assessPlan(plan);
    } catch {
      return { ok: false as const, code: 'EMAIL_SEND_POLICY_DENIED' as const };
    }
    const { assessment, approvalRequired } = assessed;
    if (approvalRequired && (await deps.hasApproval(content, digest)) !== true)
      return { ok: false as const, code: 'EMAIL_SEND_APPROVAL_REQUIRED' as const };
    const state = await deps.journal.reserve(reservation);
    if (state.status === 'sent') {
      return (await deps.authorize(content, sessionId)) === true
        ? {
            ok: true as const,
            status: 'sent' as const,
            sentReference: {
              ...state.receipt,
              mailboxId: content.mailboxId,
              mailboxRevision: content.mailboxRevision,
            },
          }
        : { ok: false as const, code: 'EMAIL_SEND_ACCESS_DENIED' as const };
    }
    if (state.status === 'sent_without_receipt')
      return { ok: false as const, code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' as const };
    if (state.status === 'conflict')
      return { ok: false as const, code: 'EMAIL_SEND_CONFLICT' as const };
    if (state.status === 'pending')
      return { ok: false as const, code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' as const };
    if (state.status !== 'acquired')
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
    if (signal?.aborted) return release('EMAIL_SEND_CANCELLED');
    let currentId: string;
    try {
      currentId = await resolveOperationId(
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
    if (currentId !== operationId) return release('EMAIL_SEND_ACCESS_DENIED');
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
      if (
        (await deps.authorizeAndBegin(
          reservation,
          content,
          approvalRequired,
          assessment,
          invocationSnapshot,
        )) !== true
      ) {
        denied = await release('EMAIL_SEND_ACCESS_DENIED');
        throw new Error('EMAIL_SEND_ACCESS_DENIED');
      }
      if (signal?.aborted) {
        await deps.journal.cancelBeforeProviderCall(reservation);
        denied = { ok: false as const, code: 'EMAIL_SEND_CANCELLED' as const };
        throw new Error('EMAIL_SEND_CANCELLED');
      }
      begun = true;
    };
    try {
      const result = await deps.send(
        { from: content.envelopeFrom, recipients: [...content.envelopeRecipients] },
        Buffer.from(mime),
        { reservation, content, beforeDispatch },
        signal,
      );
      if (result === 'unknown' || result.status !== 'accepted' || !begun)
        return { ok: false as const, code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' as const };
      await deps.journal.complete(reservation, result.sentReference);
      // Return the committed side effect and its verified receipt even if access changes later.
      return {
        ok: true as const,
        status: 'sent' as const,
        sentReference: {
          ...result.sentReference,
          mailboxId: content.mailboxId,
          mailboxRevision: content.mailboxRevision,
        },
      };
    } catch {
      if (denied) return denied;
      if (!callbackUsed)
        return release(signal?.aborted ? 'EMAIL_SEND_CANCELLED' : 'EMAIL_SEND_RETRYABLE');
      return { ok: false as const, code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' as const };
    }
  };
  return Object.assign(service, {
    /** Native approval and dispatch share operation ID, trusted content, exact MIME and CRS result. */
    async prepareReviewPlan(
      input: unknown,
      sessionId: string,
      invocation: unknown,
      signal?: AbortSignal,
    ) {
      return assessPlan(await buildPlan(input, sessionId, invocation, signal));
    },
  });
}
