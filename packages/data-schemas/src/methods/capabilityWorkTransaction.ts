import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID, createHash } from 'node:crypto';
import {
  capabilityExecutionIdentitySchema,
  capabilityExecutionScopeSchema,
  capabilityExecutionWorkScopeSchema,
  capabilityExecutionWorkReceiptSchema,
  capabilityExecutionDescriptorSchema,
  capabilityExecutionDispositionSchema,
  capabilityExecutionRawCompletionSchema,
  capabilityExecutionResolvedRetryInputSchema,
  capabilityExecutionOperationBindingSchema,
} from 'librechat-data-provider';
import type {
  CapabilityExecutionDescriptor,
  CapabilityExecutionIdentity,
  CapabilityExecutionDisposition,
  CapabilityExecutionScope,
  CapabilityExecutionWorkReceipt,
  CapabilityExecutionWorkScope,
  CapabilityExecutionOperationBinding,
} from 'librechat-data-provider';
import type { ClientSession, Collection } from 'mongodb';
import type {
  CapabilityWorkAttempt,
  CapabilityWorkAuthority,
  CapabilityWorkFailureCode,
  CapabilityOperationAuthority,
  CapabilityWorkExecutionAuthority,
} from './capabilityWork';
import {
  assertCapabilityWorkAuthorities,
  validateOutcomeProofBinding,
  validateRawProofBinding,
} from './capabilityWork';
import {
  getUserId,
  getTenantId,
  SYSTEM_TENANT_ID,
  getNativeDataScope,
} from '../config/tenantContext';

const id = capabilityExecutionWorkScopeSchema.shape.userId;
const digest = capabilityExecutionResolvedRetryInputSchema.shape.argumentsDigest;
const canonicalSchema = capabilityExecutionWorkScopeSchema.omit({ runId: true });
const emailReadWorkBaseScopeSchema = capabilityExecutionScopeSchema;
const emailReadWorkBaseScopeCanonicalSchema = capabilityExecutionScopeSchema.omit({ runId: true });
const counter = z.number().int().nonnegative().max(100_000);
const admissionSchema = z
  .object({
    operationId: id,
    requestId: id,
    toolCallId: id,
    argumentsDigest: digest,
  })
  .strict();
const reservationSchema = z
  .object({
    requestId: id,
    toolCallId: id,
    executingAgentId: id,
    descriptor: capabilityExecutionDescriptorSchema,
  })
  .strict();
const dispatchPermitInputSchema = z
  .object({ requestId: id, toolCallId: id, argumentsDigest: digest })
  .strict();
const emailReadEnrollmentDescriptorSchema = z
  .object({
    descriptor: capabilityExecutionIdentitySchema,
    registrationVersion: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  })
  .strict();
const emailReadEnrollmentSchema = z
  .object({
    kind: z.literal('email_read_agent_run'),
    runKey: z
      .string()
      .length(64)
      .regex(/^[a-f0-9]{64}$/),
    runId: id,
    conversationId: id,
    agentIds: z.array(id).min(1).max(128),
    descriptors: z.array(emailReadEnrollmentDescriptorSchema).length(2),
    enrolledAt: z.date(),
  })
  .strict();
const emailReadEnrollmentInputSchema = emailReadWorkBaseScopeSchema
  .extend({
    agentIds: z.array(id).min(1).max(128),
  })
  .strict();
type WhatsAppSendEnrollmentDescriptor = {
  descriptor: CapabilityExecutionIdentity;
  registrationVersion: number;
};
const whatsappSendEnrollmentDescriptorSchema: z.ZodType<WhatsAppSendEnrollmentDescriptor> = z
  .object({
    descriptor: capabilityExecutionIdentitySchema,
    registrationVersion: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  })
  .strict();
const whatsappSendEnrollmentSchema = z
  .object({
    kind: z.literal('whatsapp_send_agent_run'),
    runKey: z
      .string()
      .length(64)
      .regex(/^[a-f0-9]{64}$/),
    runId: id,
    conversationId: id,
    agentIds: z.array(id).min(1).max(128),
    descriptor: whatsappSendEnrollmentDescriptorSchema,
    enrolledAt: z.date(),
  })
  .strict();
const whatsappSendEnrollmentInputSchema = emailReadWorkBaseScopeSchema
  .extend({
    agentIds: z.array(id).min(1).max(128),
    descriptor: capabilityExecutionDescriptorSchema,
  })
  .strict();
type EmailSendEnrollmentDescriptor = {
  descriptor: CapabilityExecutionIdentity;
  registrationVersion: number;
};
const emailSendEnrollmentDescriptorSchema: z.ZodType<EmailSendEnrollmentDescriptor> = z
  .object({
    descriptor: capabilityExecutionIdentitySchema,
    registrationVersion: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  })
  .strict();
const emailSendEnrollmentSchema = z
  .object({
    kind: z.literal('email_send_agent_run'),
    runKey: z
      .string()
      .length(64)
      .regex(/^[a-f0-9]{64}$/),
    runId: id,
    conversationId: id,
    agentIds: z.array(id).min(1).max(128),
    descriptor: emailSendEnrollmentDescriptorSchema,
    enrolledAt: z.date(),
  })
  .strict();
const emailSendEnrollmentInputSchema = emailReadWorkBaseScopeSchema
  .extend({
    agentIds: z.array(id).min(1).max(128),
    descriptor: capabilityExecutionDescriptorSchema,
  })
  .strict();
const emailSendAclResolutionSchema = z
  .object({
    scope: emailReadWorkBaseScopeSchema,
    agentIds: z.array(id).min(1).max(128),
    descriptor: emailSendEnrollmentDescriptorSchema,
  })
  .strict();
const whatsappSendAclResolutionSchema = z
  .object({
    scope: emailReadWorkBaseScopeSchema,
    agentIds: z.array(id).min(1).max(128),
    descriptor: whatsappSendEnrollmentDescriptorSchema,
  })
  .strict();
const emailReadAclResolutionSchema = z
  .object({
    scope: emailReadWorkBaseScopeSchema,
    agentIds: z.array(id).min(1).max(128),
    descriptors: z.array(emailReadEnrollmentDescriptorSchema).length(2),
  })
  .strict();
const workSchema = z
  .object({
    _id: z.string().length(64),
    scope: canonicalSchema,
    authorityRef: id,
    fence: id,
    ledgerVersion: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    reservedVersions: counter,
    recoveryReserved: z.boolean(),
    cleanupReserve: counter.min(1).max(128),
    normalRuns: counter,
    recoveryRuns: counter,
    normalOperations: counter,
    recoveryOperations: counter,
    normalAttempts: counter,
    recoveryAttempts: counter,
    emailReadEnrollment: emailReadEnrollmentSchema.optional(),
    emailSendEnrollment: emailSendEnrollmentSchema.optional(),
    whatsappSendEnrollment: whatsappSendEnrollmentSchema.optional(),
  })
  .strict();
const runSchema = z
  .object({
    _id: z.string().length(64),
    workId: z.string().length(64),
    runId: id,
    revoked: z.boolean(),
    recoveryOperationId: id.optional(),
  })
  .strict();
const operationSchema = z
  .object({
    _id: z.string().length(64),
    workId: z.string().length(64),
    binding: capabilityExecutionOperationBindingSchema,
    authorityRef: id,
    enrollment: z
      .object({
        reservationKey: z
          .string()
          .length(64)
          .regex(/^[a-f0-9]+$/),
        runId: id,
        requestId: id,
        toolCallId: id,
        executingAgentId: id,
        registrationVersion: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      })
      .strict()
      .optional(),
  })
  .strict();
const attemptSchema = admissionSchema
  .extend({
    _id: id,
    workId: z.string().length(64),
    runId: id,
    invocationToken: id,
    leaseExpiresAt: z.date().optional(),
    registrationVersion: z.number().int().positive(),
    effect: z.enum(['read', 'write', 'session']),
    role: z.enum(['normal', 'cleanup', 'reconcile']),
    dispatched: z.boolean(),
    dispatchAuthorizationRef: id.optional(),
    rawCompletion: capabilityExecutionRawCompletionSchema,
    outcome: capabilityExecutionDispositionSchema.optional(),
    outcomeEvidenceRef: id.optional(),
    completionSource: z.enum(['native', 'hub_pre_dispatch_release']).optional(),
  })
  .strict()
  .superRefine((attempt, context) => {
    if ((attempt.invocationToken === undefined) !== (attempt.leaseExpiresAt === undefined))
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'Incomplete invocation lease' });
    if (
      attempt.completionSource === 'hub_pre_dispatch_release' &&
      (attempt.dispatched ||
        attempt.rawCompletion.state !== 'complete' ||
        attempt.outcome?.status !== 'rejected' ||
        attempt.outcome.effect !== 'none' ||
        attempt.outcome.retry !== 'after_correction' ||
        attempt.outcome.code !== 'CAPABILITY_PRE_DISPATCH_ABORTED' ||
        attempt.rawCompletion.evidenceRef !== attempt.outcomeEvidenceRef ||
        attempt.outcomeEvidenceRef !== `hub-pre-dispatch:${attempt._id}`)
    )
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Invalid Hub pre-dispatch release',
      });
  });
const receiptSchema = z
  .object({
    _id: id,
    workId: z.string().length(64),
    receipt: capabilityExecutionWorkReceiptSchema,
  })
  .strict();
const rawCompletionRecordSchema = z
  .object({
    _id: z
      .string()
      .length(64)
      .regex(/^[a-f0-9]+$/),
    workId: z.string().length(64),
    scope: capabilityExecutionWorkScopeSchema,
    operationId: id,
    attemptId: id,
    requestId: id,
    runId: id,
    toolCallId: id,
    argumentsDigest: digest,
    rawRef: id,
    evidenceRef: id,
    completedAt: z.date(),
    terminalState: z.literal('complete'),
  })
  .strict();
const dispatchProofSchema = z
  .object({
    scope: capabilityExecutionWorkScopeSchema,
    operation: capabilityExecutionOperationBindingSchema,
    attemptId: id,
    argumentsDigest: digest,
    authorityRef: id,
    authorizationRef: id,
  })
  .strict();
const PRE_DISPATCH_LEASE_MS = 15 * 60 * 1_000;
type Work = z.infer<typeof workSchema>;
type Run = z.infer<typeof runSchema>;
type Operation = z.infer<typeof operationSchema>;
type Attempt = z.infer<typeof attemptSchema>;
type Receipt = z.infer<typeof receiptSchema>;
type RawCompletionRecord = z.infer<typeof rawCompletionRecordSchema>;
type Scope = CapabilityExecutionWorkScope;
type EmailReadWorkBaseScope = Omit<CapabilityExecutionWorkScope, 'work'>;
type EmailReadEnrollment = z.infer<typeof emailReadEnrollmentSchema>;
type EmailReadEnrollmentDescriptor = z.infer<typeof emailReadEnrollmentDescriptorSchema>;
type WhatsAppSendEnrollment = z.infer<typeof whatsappSendEnrollmentSchema>;
type EmailSendEnrollment = z.infer<typeof emailSendEnrollmentSchema>;
type Failure = { ok: false; error: { code: CapabilityWorkFailureCode } };
type Result<T> = { ok: true; value: T } | Failure;
type Admission = {
  operationId: string;
  requestId: string;
  toolCallId: string;
  argumentsDigest: string;
};
export type CapabilityWorkDispatchPermitInput = {
  requestId: string;
  toolCallId: string;
  argumentsDigest: string;
};
/** Opaque, server-only permit read from the persistent attempt lease. */
export type CapabilityWorkDispatchPermit = {
  attemptId: string;
  invocationToken: string;
};
export type CapabilityWorkOperationReservationInput = {
  requestId: string;
  toolCallId: string;
  executingAgentId: string;
  descriptor: CapabilityExecutionDescriptor;
};
/** Persisted Hub-side proof that the native execute Promise returned for one exact attempt. */
export interface CapabilityWorkRawCompletionRecord {
  scope: CapabilityExecutionWorkScope;
  operationId: string;
  attemptId: string;
  requestId: string;
  runId: string;
  toolCallId: string;
  argumentsDigest: string;
  rawRef: string;
  evidenceRef: string;
  completedAt: Date;
  terminalState: 'complete';
}
class RejectedTransaction extends Error {
  constructor(readonly result: Failure) {
    super(result.error.code);
  }
}

export interface CapabilityWorkTransactionMethods {
  initializeIndexes(): Promise<void>;
  /** Server-only Email read enrollment; the returned work reference is generated by the store. */
  enrollEmailReadWork(
    input: CapabilityEmailReadWorkEnrollmentInput,
  ): Promise<
    | { ok: true; value: CapabilityExecutionWorkScope }
    | { ok: false; error: { code: CapabilityWorkFailureCode } }
  >;
  /** Server-only Email send enrollment; requires an enabled exact descriptor and fresh Email ACL. */
  enrollEmailSendWork(
    input: CapabilityEmailSendWorkEnrollmentInput,
  ): Promise<
    | { ok: true; value: CapabilityExecutionWorkScope }
    | { ok: false; error: { code: CapabilityWorkFailureCode } }
  >;
  /** Server-only WhatsApp send enrollment; the exact enabled descriptor must already exist. */
  enrollWhatsAppSendWork(
    input: CapabilityWhatsAppSendWorkEnrollmentInput,
  ): Promise<
    | { ok: true; value: CapabilityExecutionWorkScope }
    | { ok: false; error: { code: CapabilityWorkFailureCode } }
  >;
  begin(scope: Scope): Promise<Result<true>>;
  /** Hub-generated first operation enrollment. IDs are persisted before they are returned. */
  reserveOperation(
    scope: Scope,
    input: CapabilityWorkOperationReservationInput,
  ): Promise<Result<CapabilityExecutionOperationBinding>>;
  bindOperation(
    scope: Scope,
    operation: CapabilityExecutionOperationBinding,
  ): Promise<Result<true>>;
  beginRecovery(
    scope: Scope,
    operation: CapabilityExecutionOperationBinding,
  ): Promise<Result<true>>;
  admit(scope: Scope, input: Admission): Promise<Result<CapabilityWorkAttempt>>;
  /** Read the active lease token from the store; never persist or expose it to model output. */
  readDispatchPermit(
    scope: Scope,
    input: CapabilityWorkDispatchPermitInput,
  ): Promise<Result<CapabilityWorkDispatchPermit>>;
  markDispatched(
    scope: Scope,
    attemptId: string,
    invocationToken?: string,
  ): Promise<Result<{ authorizationRef: string }>>;
  complete(
    scope: Scope,
    attemptId: string,
    evidenceRef: string,
  ): Promise<Result<CapabilityExecutionWorkReceipt>>;
  completeRaw(scope: Scope, attemptId: string, rawRef: string): Promise<Result<true>>;
  /**
   * Hub-owned raw completion record. The source supplies only its opaque, attempt-unique persisted
   * rawRef; the store verifies that proof, creates a separate completion evidenceRef, and stores
   * no payload.
   */
  recordRawCompletion(
    scope: Scope,
    attemptId: string,
    rawRef: string,
  ): Promise<Result<CapabilityWorkRawCompletionRecord>>;
  /** Exact readback for a previously recorded Hub raw-completion marker. */
  readRawCompletion(
    scope: Scope,
    attemptId: string,
    evidenceRef: string,
  ): Promise<Result<CapabilityWorkRawCompletionRecord | null>>;
  /** Atomically records a no-effect terminal receipt only while the dispatch fence is absent. */
  releaseUndispatched(
    scope: Scope,
    attemptId: string,
    invocationToken?: string,
  ): Promise<Result<CapabilityExecutionWorkReceipt>>;
  readAttempt(scope: Scope, attemptId: string): Promise<Result<CapabilityWorkAttempt | null>>;
  readAttemptByCall(
    scope: Scope,
    requestId: string,
    toolCallId: string,
  ): Promise<Result<CapabilityWorkAttempt | null>>;
  readBarrier(
    scope: Scope,
  ): Promise<Result<{ status: 'open' } | { status: 'blocked'; code: CapabilityWorkFailureCode }>>;
  revokeRun(scope: Scope): Promise<Result<true>>;
}

/** Exact authenticated Agent run coordinates. No user-message text or model arguments are used. */
export type CapabilityEmailReadWorkEnrollmentInput = Pick<
  CapabilityExecutionScope,
  'tenantId' | 'userId' | 'nativeDataScope' | 'conversationId' | 'runId'
> & {
  /** IDs are copied from the server-resolved Agent graph, never tool arguments. */
  agentIds: readonly string[];
};

/** Server-resolved Agent-run scope and canonical source descriptor; no model field is accepted. */
export type CapabilityWhatsAppSendWorkEnrollmentInput = Pick<
  CapabilityExecutionScope,
  'tenantId' | 'userId' | 'nativeDataScope' | 'conversationId' | 'runId'
> & {
  agentIds: readonly string[];
  descriptor: CapabilityExecutionDescriptor;
};

/** Server-resolved Agent-run scope and canonical Email send descriptor; no model field is accepted. */
export type CapabilityEmailSendWorkEnrollmentInput = Pick<
  CapabilityExecutionScope,
  'tenantId' | 'userId' | 'nativeDataScope' | 'conversationId' | 'runId'
> & {
  agentIds: readonly string[];
  descriptor: CapabilityExecutionDescriptor;
};

export type CapabilityEmailReadAclDescriptor = {
  descriptor: CapabilityExecutionIdentity;
  registrationVersion: number;
};

export type CapabilityEmailReadAclResolutionInput = {
  scope: Readonly<EmailReadWorkBaseScope>;
  agentIds: readonly string[];
  descriptors: readonly CapabilityEmailReadAclDescriptor[];
};

export type CapabilityEmailReadAclResolution = {
  scope: EmailReadWorkBaseScope;
  agentIds: readonly string[];
  descriptors: CapabilityEmailReadAclDescriptor[];
};

/**
 * Email-owned, request-scoped ACL verifier. It reuses the already authenticated server scope and
 * checks only the current conversation/project/mailbox READ ACL. It must not perform a second
 * identity review or derive authority from message text, tool arguments, or a model-produced plan.
 */
export interface CapabilityEmailReadAclAuthority {
  resolve(
    input: Readonly<CapabilityEmailReadAclResolutionInput>,
  ): Promise<
    | { ok: true; value: CapabilityEmailReadAclResolution }
    | { ok: false; error: { code: CapabilityWorkFailureCode } }
  >;
}

export type CapabilityWhatsAppSendAclDescriptor = WhatsAppSendEnrollmentDescriptor;
export type CapabilityWhatsAppSendAclResolutionInput = {
  scope: Readonly<EmailReadWorkBaseScope>;
  agentIds: readonly string[];
  descriptor: CapabilityWhatsAppSendAclDescriptor;
};
export type CapabilityWhatsAppSendAclResolution = {
  scope: EmailReadWorkBaseScope;
  agentIds: string[];
  descriptor: CapabilityWhatsAppSendAclDescriptor;
};

/** Request-scoped source authority for Agent publication; group ACL remains per-operation. */
export interface CapabilityWhatsAppSendAclAuthority {
  resolve(
    input: Readonly<CapabilityWhatsAppSendAclResolutionInput>,
  ): Promise<
    | { ok: true; value: CapabilityWhatsAppSendAclResolution }
    | { ok: false; error: { code: CapabilityWorkFailureCode } }
  >;
}

export type CapabilityWhatsAppSendPublicationInput = {
  scope: Readonly<EmailReadWorkBaseScope>;
  agentIds: readonly string[];
  descriptor: Readonly<CapabilityExecutionDescriptor>;
};

/** Existing source permission check required before creating a missing enabled pilot row. */
export interface CapabilityWhatsAppSendPublicationAuthority {
  authorizePublication(
    input: Readonly<CapabilityWhatsAppSendPublicationInput>,
  ): Promise<{ ok: true; value: true } | { ok: false; error: { code: CapabilityWorkFailureCode } }>;
}

export type CapabilityEmailSendAclDescriptor = EmailSendEnrollmentDescriptor;
export type CapabilityEmailSendAclResolutionInput = {
  scope: Readonly<EmailReadWorkBaseScope>;
  agentIds: readonly string[];
  descriptor: CapabilityEmailSendAclDescriptor;
};
export type CapabilityEmailSendAclResolution = {
  scope: EmailReadWorkBaseScope;
  agentIds: string[];
  descriptor: CapabilityEmailSendAclDescriptor;
};

/** Request-scoped Email send publication authority; message content is never accepted here. */
export interface CapabilityEmailSendAclAuthority {
  resolve(
    input: Readonly<CapabilityEmailSendAclResolutionInput>,
  ): Promise<
    | { ok: true; value: CapabilityEmailSendAclResolution }
    | { ok: false; error: { code: CapabilityWorkFailureCode } }
  >;
}

/** Operational failures are intentionally distinct from a rejected admission or known absence. */
export class CapabilityWorkTransactionError extends Error {
  constructor(
    readonly code:
      | 'CAPABILITY_TRANSACTION_UNSUPPORTED'
      | 'CAPABILITY_TRANSACTION_UNCERTAIN'
      | 'CAPABILITY_TRANSACTION_CLEANUP_FAILED'
      | 'CAPABILITY_TRANSACTION_RECORD_INVALID',
    readonly cause?: unknown,
    readonly secondaryFailure?: unknown,
  ) {
    super(code);
    this.name = 'CapabilityWorkTransactionError';
  }
}
const failed = (code: CapabilityWorkFailureCode): Failure => ({ ok: false, error: { code } });
const hash = (values: readonly string[]): string =>
  createHash('sha256').update(JSON.stringify(values)).digest('hex');
const EMAIL_READ_WORK_SOURCE_REF = 'riverchat.email.read-work';
const EMAIL_READ_WORK_REVISION = '1';
const EMAIL_MODULE_SOURCE_KIND = 'local';
const EMAIL_MODULE_SOURCE_REF = 'private-email:local';
const EMAIL_MODULE_SOURCE_REVISION = 'email-capability-worksession-v2';
const WHATSAPP_SEND_WORK_SOURCE_REF = 'riverchat.whatsapp.send-work';
const WHATSAPP_SEND_WORK_REVISION = '1';
const WHATSAPP_MODULE_SOURCE_KIND = 'api';
const WHATSAPP_MODULE_SOURCE_REF = 'whatsapp_assigned_company_line';
const WHATSAPP_MODULE_SOURCE_REVISION = 'whatsapp-assigned-line-worksession-v2';
const WHATSAPP_SEND_CAPABILITY_ID = 'rc.whatsapp.message.send';
const WHATSAPP_SEND_CAPABILITY_REVISION = '1';
const WHATSAPP_SEND_OPERATION = 'send';
const WHATSAPP_SEND_TOOL_NAME = 'leaf_company_whatsapp_send';
const EMAIL_SEND_WORK_SOURCE_REF = 'riverchat.email.send-work';
const EMAIL_SEND_WORK_REVISION = '1';
const EMAIL_SEND_CAPABILITY_ID = 'rc.email.message.send';
const EMAIL_SEND_CAPABILITY_REVISION = '1';
const EMAIL_SEND_OPERATION = 'send';
const EMAIL_SEND_TOOL_NAME = 'leaf_private_email_send';
const EMAIL_READ_DESCRIPTOR_REQUIREMENTS = [
  {
    capabilityId: 'rc.email.message.search',
    revision: '4',
    operation: 'search',
    toolName: 'leaf_private_email_search',
  },
  {
    capabilityId: 'rc.email.message.read',
    revision: '3',
    operation: 'read',
    toolName: 'leaf_private_email_message_read',
  },
] as const;
export async function initializeCapabilityWorkTransactionIndexes(
  mongoose: typeof import('mongoose'),
): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) throw new Error('CAPABILITY_EXECUTION_DATABASE_UNAVAILABLE');
  await (async () => {
    const hello = await db.admin().command({ hello: 1 });
    if (typeof hello.setName !== 'string' && hello.msg !== 'isdbgrid')
      throw new CapabilityWorkTransactionError('CAPABILITY_TRANSACTION_UNSUPPORTED');
    await Promise.all([
      db.collection('capability_work_authorities').createIndex(
        { 'emailSendEnrollment.runKey': 1 },
        {
          unique: true,
          partialFilterExpression: { 'emailSendEnrollment.runKey': { $exists: true } },
        },
      ),
      db.collection('capability_work_authorities').createIndex(
        { 'emailReadEnrollment.runKey': 1 },
        {
          unique: true,
          partialFilterExpression: { 'emailReadEnrollment.runKey': { $exists: true } },
        },
      ),
      db.collection('capability_work_authorities').createIndex(
        { 'whatsappSendEnrollment.runKey': 1 },
        {
          unique: true,
          partialFilterExpression: { 'whatsappSendEnrollment.runKey': { $exists: true } },
        },
      ),
      db.collection('capability_work_authorities').createIndex(
        {
          'scope.tenantId': 1,
          'scope.userId': 1,
          'scope.work.reference.sourceRef': 1,
          'scope.work.reference.referenceId': 1,
        },
        { unique: true },
      ),
      db.collection('capability_work_runs').createIndex({ workId: 1, runId: 1 }, { unique: true }),
      db
        .collection('capability_work_operations')
        .createIndex({ workId: 1, 'binding.operationId': 1 }, { unique: true }),
      db
        .collection('capability_work_operations')
        .createIndex({ workId: 1, 'binding.stepReferenceId': 1 }, { unique: true }),
      db
        .collection('capability_work_operations')
        .createIndex({ workId: 1, authorityRef: 1 }, { unique: true }),
      db.collection('capability_work_operations').createIndex(
        { workId: 1, 'enrollment.reservationKey': 1 },
        {
          unique: true,
          partialFilterExpression: { 'enrollment.reservationKey': { $exists: true } },
        },
      ),
      db
        .collection('capability_work_attempts')
        .createIndex({ workId: 1, requestId: 1, toolCallId: 1 }, { unique: true }),
      db
        .collection('capability_work_attempts')
        .createIndex(
          { workId: 1, operationId: 1 },
          { unique: true, partialFilterExpression: { effect: { $in: ['write', 'session'] } } },
        ),
      db
        .collection('capability_work_receipts')
        .createIndex({ workId: 1, _id: 1 }, { unique: true }),
      db
        .collection('capability_work_raw_completions')
        .createIndex({ workId: 1, attemptId: 1 }, { unique: true }),
      db
        .collection('capability_work_raw_completions')
        .createIndex({ evidenceRef: 1 }, { unique: true }),
      db.collection('capability_work_raw_completions').createIndex({ rawRef: 1 }, { unique: true }),
    ]);
  })();
}

function workId(scope: Scope): string {
  return hash([
    scope.tenantId,
    scope.userId,
    scope.work.reference.sourceRef,
    scope.work.reference.referenceId,
  ]);
}
function assertContext(
  scope: Pick<CapabilityExecutionScope, 'tenantId' | 'userId' | 'nativeDataScope'>,
): void {
  if (
    scope.tenantId === SYSTEM_TENANT_ID ||
    getTenantId() !== scope.tenantId ||
    getUserId() !== scope.userId ||
    !isDeepStrictEqual(getNativeDataScope(), scope.nativeDataScope)
  )
    throw new Error('CAPABILITY_EXECUTION_SCOPE_INVALID');
}
function scopeOf(input: Scope): Scope {
  const scope = capabilityExecutionWorkScopeSchema.parse(input);
  assertContext(scope);
  return scope;
}
function invalid(): never {
  throw new CapabilityWorkTransactionError('CAPABILITY_TRANSACTION_RECORD_INVALID');
}
function hasLabel(error: unknown, label: string): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    'errorLabels' in error &&
    Array.isArray(error.errorLabels) &&
    error.errorLabels.includes(label)
  );
}

/**
 * Replica-set candidate only, deliberately not mounted or exported by the runtime barrel.
 * All growing histories are separate bounded records. Every mutation first writes the same work
 * fence in its transaction; registry dispatch also writes the canonical registration document.
 * Native verification and provider I/O never run inside a retriable transaction callback.
 */
export function createCapabilityWorkTransactionMethods(
  mongoose: typeof import('mongoose'),
  options: {
    maxRuns: number;
    maxOperations: number;
    maxAttempts: number;
    cleanupReserve: number;
    authority: CapabilityWorkAuthority;
    operationAuthority: CapabilityOperationAuthority;
    executionAuthority: CapabilityWorkExecutionAuthority;
    /** Optional by design; Email enrollment fails closed when the source ACL verifier is absent. */
    emailReadAclAuthority?: CapabilityEmailReadAclAuthority;
    /** Optional by design; Email send enrollment fails closed without the current source ACL. */
    emailSendAclAuthority?: CapabilityEmailSendAclAuthority;
    /** Optional by design; WhatsApp enrollment fails closed when its request ACL is absent. */
    whatsAppSendAclAuthority?: CapabilityWhatsAppSendAclAuthority;
    /** Startup-owned index initializer shared by request-scoped method sets. */
    ensureIndexes?: () => Promise<void>;
  },
): CapabilityWorkTransactionMethods {
  const limits = {
    maxRuns: options.maxRuns,
    maxOperations: options.maxOperations,
    maxAttempts: options.maxAttempts,
  };
  for (const limit of Object.values(limits))
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000)
      throw new Error('CAPABILITY_WORK_CONFIG_INVALID');
  if (
    !Number.isSafeInteger(options.cleanupReserve) ||
    options.cleanupReserve < 1 ||
    options.cleanupReserve > 128
  )
    throw new Error('CAPABILITY_WORK_CONFIG_INVALID');
  assertCapabilityWorkAuthorities(options);
  const reserve = options.cleanupReserve;
  const ensureIndexes =
    options.ensureIndexes ?? (() => initializeCapabilityWorkTransactionIndexes(mongoose));
  const resolveWork = options.authority.resolve.bind(options.authority);
  const resolveOperation = options.operationAuthority.resolve.bind(options.operationAuthority);
  const dispatch = options.executionAuthority.authorizeDispatch.bind(options.executionAuthority);
  const outcome = options.executionAuthority.resolveOutcome.bind(options.executionAuthority);
  const raw = options.executionAuthority.resolveRawCompletion.bind(options.executionAuthority);
  const database = () => {
    if (!mongoose.connection.db) throw new Error('CAPABILITY_EXECUTION_DATABASE_UNAVAILABLE');
    return mongoose.connection.db;
  };
  const works = (): Collection<Work> => database().collection('capability_work_authorities');
  const runs = (): Collection<Run> => database().collection('capability_work_runs');
  const operations = (): Collection<Operation> =>
    database().collection('capability_work_operations');
  const attempts = (): Collection<Attempt> => database().collection('capability_work_attempts');
  const receipts = (): Collection<Receipt> => database().collection('capability_work_receipts');
  const rawCompletions = (): Collection<RawCompletionRecord> =>
    database().collection('capability_work_raw_completions');
  const registrations = (): Collection<{
    _id: string;
    tenantId: string;
    descriptor: CapabilityExecutionDescriptor;
    enabled: boolean;
    version: number;
    dispatchFence?: number;
    policyFence?: number;
  }> => database().collection('capability_registrations');
  let ready = false;
  async function checked<T>(
    scope: Pick<CapabilityExecutionScope, 'tenantId' | 'userId' | 'nativeDataScope'>,
    promise: Promise<T>,
  ): Promise<T> {
    const result = await promise;
    assertContext(scope);
    return result;
  }
  async function emailReadDescriptors(
    scope: EmailReadWorkBaseScope,
  ): Promise<Result<EmailReadEnrollmentDescriptor[]>> {
    const descriptors: EmailReadEnrollmentDescriptor[] = [];
    for (const expected of EMAIL_READ_DESCRIPTOR_REQUIREMENTS) {
      const row = await checked(
        scope,
        registrations().findOne({
          _id: hash([scope.tenantId, expected.capabilityId, expected.operation]),
          tenantId: scope.tenantId,
          enabled: true,
        }),
      );
      if (!row) return failed('CAPABILITY_NOT_REGISTERED');
      const parsed = capabilityExecutionDescriptorSchema.parse(row.descriptor);
      const {
        description: _description,
        inputSchema: _inputSchema,
        outputSchema: _outputSchema,
        usage: _usage,
        ...identity
      } = parsed;
      const descriptor = capabilityExecutionIdentitySchema.parse(identity);
      if (
        descriptor.capabilityId !== expected.capabilityId ||
        descriptor.revision !== expected.revision ||
        descriptor.operation !== expected.operation ||
        descriptor.toolName !== expected.toolName ||
        descriptor.effect !== 'read' ||
        descriptor.executionRole !== 'normal' ||
        descriptor.sourceKind !== EMAIL_MODULE_SOURCE_KIND ||
        descriptor.sourceRef !== EMAIL_MODULE_SOURCE_REF ||
        descriptor.sourceRevision !== EMAIL_MODULE_SOURCE_REVISION
      )
        return failed('CAPABILITY_NOT_REGISTERED');
      descriptors.push({
        descriptor,
        registrationVersion: z
          .number()
          .int()
          .positive()
          .max(Number.MAX_SAFE_INTEGER)
          .parse(row.version),
      });
    }
    const [search, read] = descriptors;
    if (
      search.descriptor.sourceKind !== read.descriptor.sourceKind ||
      search.descriptor.sourceRef !== read.descriptor.sourceRef ||
      search.descriptor.sourceRevision !== read.descriptor.sourceRevision
    )
      return failed('CAPABILITY_NOT_REGISTERED');
    return { ok: true, value: descriptors };
  }
  function whatsappSendDescriptorIsCanonical(descriptor: CapabilityExecutionDescriptor): boolean {
    return (
      descriptor.capabilityId === WHATSAPP_SEND_CAPABILITY_ID &&
      descriptor.revision === WHATSAPP_SEND_CAPABILITY_REVISION &&
      descriptor.operation === WHATSAPP_SEND_OPERATION &&
      descriptor.effect === 'write' &&
      descriptor.executionRole === 'normal' &&
      descriptor.toolName === WHATSAPP_SEND_TOOL_NAME &&
      descriptor.sourceKind === WHATSAPP_MODULE_SOURCE_KIND &&
      descriptor.sourceRef === WHATSAPP_MODULE_SOURCE_REF &&
      descriptor.sourceRevision === WHATSAPP_MODULE_SOURCE_REVISION
    );
  }
  function emailSendDescriptorIsCanonical(descriptor: CapabilityExecutionDescriptor): boolean {
    return (
      descriptor.capabilityId === EMAIL_SEND_CAPABILITY_ID &&
      descriptor.revision === EMAIL_SEND_CAPABILITY_REVISION &&
      descriptor.operation === EMAIL_SEND_OPERATION &&
      descriptor.effect === 'write' &&
      descriptor.executionRole === 'normal' &&
      descriptor.toolName === EMAIL_SEND_TOOL_NAME &&
      descriptor.sourceKind === EMAIL_MODULE_SOURCE_KIND &&
      descriptor.sourceRef === EMAIL_MODULE_SOURCE_REF &&
      descriptor.sourceRevision === EMAIL_MODULE_SOURCE_REVISION
    );
  }
  async function emailSendDescriptor(
    scope: EmailReadWorkBaseScope,
    expected: CapabilityExecutionDescriptor,
    session?: ClientSession,
  ): Promise<Result<EmailSendEnrollmentDescriptor>> {
    const expectedDescriptor = capabilityExecutionDescriptorSchema.safeParse(expected);
    if (!expectedDescriptor.success || !emailSendDescriptorIsCanonical(expectedDescriptor.data))
      return failed('CAPABILITY_NOT_REGISTERED');
    const row = await checked(
      scope,
      registrations().findOne(
        {
          _id: hash([scope.tenantId, EMAIL_SEND_CAPABILITY_ID, EMAIL_SEND_OPERATION]),
          tenantId: scope.tenantId,
          enabled: true,
        },
        { session },
      ),
    );
    if (!row) return failed('CAPABILITY_NOT_REGISTERED');
    const parsed = capabilityExecutionDescriptorSchema.parse(row.descriptor);
    if (
      !emailSendDescriptorIsCanonical(parsed) ||
      !isDeepStrictEqual(expectedDescriptor.data, parsed)
    )
      return failed('CAPABILITY_NOT_REGISTERED');
    const {
      description: _description,
      inputSchema: _inputSchema,
      outputSchema: _outputSchema,
      usage: _usage,
      ...identityValue
    } = parsed;
    return {
      ok: true,
      value: {
        descriptor: capabilityExecutionIdentitySchema.parse(identityValue),
        registrationVersion: z
          .number()
          .int()
          .positive()
          .max(Number.MAX_SAFE_INTEGER)
          .parse(row.version),
      },
    };
  }
  async function emailSendRegistrationMatches(
    scope: EmailReadWorkBaseScope,
    expected: EmailSendEnrollmentDescriptor,
    session?: ClientSession,
  ): Promise<Result<true>> {
    const row = await checked(
      scope,
      registrations().findOne(
        {
          _id: hash([scope.tenantId, EMAIL_SEND_CAPABILITY_ID, EMAIL_SEND_OPERATION]),
          tenantId: scope.tenantId,
          enabled: true,
        },
        { session },
      ),
    );
    if (!row) return failed('CAPABILITY_NOT_REGISTERED');
    const descriptor = capabilityExecutionDescriptorSchema.parse(row.descriptor);
    if (!emailSendDescriptorIsCanonical(descriptor)) return failed('CAPABILITY_NOT_REGISTERED');
    const {
      description: _description,
      inputSchema: _inputSchema,
      outputSchema: _outputSchema,
      usage: _usage,
      ...identityValue
    } = descriptor;
    const identity = capabilityExecutionIdentitySchema.parse(identityValue);
    const registrationVersion = z
      .number()
      .int()
      .positive()
      .max(Number.MAX_SAFE_INTEGER)
      .parse(row.version);
    return registrationVersion === expected.registrationVersion &&
      isDeepStrictEqual(identity, expected.descriptor)
      ? { ok: true, value: true }
      : failed('CAPABILITY_NOT_REGISTERED');
  }
  async function whatsappSendDescriptor(
    scope: EmailReadWorkBaseScope,
    expected: CapabilityExecutionDescriptor,
    session?: ClientSession,
  ): Promise<Result<WhatsAppSendEnrollmentDescriptor>> {
    const expectedDescriptor = capabilityExecutionDescriptorSchema.safeParse(expected);
    if (!expectedDescriptor.success || !whatsappSendDescriptorIsCanonical(expectedDescriptor.data))
      return failed('CAPABILITY_NOT_REGISTERED');
    const row = await checked(
      scope,
      registrations().findOne(
        {
          _id: hash([scope.tenantId, WHATSAPP_SEND_CAPABILITY_ID, WHATSAPP_SEND_OPERATION]),
          tenantId: scope.tenantId,
          enabled: true,
        },
        { session },
      ),
    );
    if (!row) return failed('CAPABILITY_NOT_REGISTERED');
    const parsed = capabilityExecutionDescriptorSchema.parse(row.descriptor);
    if (!whatsappSendDescriptorIsCanonical(parsed)) return failed('CAPABILITY_NOT_REGISTERED');
    if (!isDeepStrictEqual(expectedDescriptor.data, parsed))
      return failed('CAPABILITY_NOT_REGISTERED');
    const {
      description: _description,
      inputSchema: _inputSchema,
      outputSchema: _outputSchema,
      usage: _usage,
      ...identityValue
    } = parsed;
    const descriptor = capabilityExecutionIdentitySchema.parse(identityValue);
    const registrationVersion = z
      .number()
      .int()
      .positive()
      .max(Number.MAX_SAFE_INTEGER)
      .parse(row.version);
    return { ok: true, value: { descriptor, registrationVersion } };
  }
  async function whatsappSendRegistrationMatches(
    scope: EmailReadWorkBaseScope,
    expected: WhatsAppSendEnrollmentDescriptor,
    session?: ClientSession,
  ): Promise<Result<true>> {
    const row = await checked(
      scope,
      registrations().findOne(
        {
          _id: hash([scope.tenantId, WHATSAPP_SEND_CAPABILITY_ID, WHATSAPP_SEND_OPERATION]),
          tenantId: scope.tenantId,
          enabled: true,
        },
        { session },
      ),
    );
    if (!row) return failed('CAPABILITY_NOT_REGISTERED');
    const descriptor = capabilityExecutionDescriptorSchema.parse(row.descriptor);
    if (!whatsappSendDescriptorIsCanonical(descriptor)) return failed('CAPABILITY_NOT_REGISTERED');
    const {
      description: _description,
      inputSchema: _inputSchema,
      outputSchema: _outputSchema,
      usage: _usage,
      ...identityValue
    } = descriptor;
    const identity = capabilityExecutionIdentitySchema.parse(identityValue);
    const registrationVersion = z
      .number()
      .int()
      .positive()
      .max(Number.MAX_SAFE_INTEGER)
      .parse(row.version);
    if (
      registrationVersion !== expected.registrationVersion ||
      !isDeepStrictEqual(identity, expected.descriptor)
    )
      return failed('CAPABILITY_NOT_REGISTERED');
    return { ok: true, value: true };
  }
  async function resolveWhatsAppSendAcl(
    scope: EmailReadWorkBaseScope,
    agentIds: readonly string[],
    descriptor: WhatsAppSendEnrollmentDescriptor,
  ): Promise<Result<CapabilityWhatsAppSendAclResolution>> {
    const authority = options.whatsAppSendAclAuthority;
    if (!authority) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
    const result = await checked(
      scope,
      authority.resolve(structuredClone({ scope, agentIds, descriptor })),
    );
    if (!result.ok) return result;
    const value = whatsappSendAclResolutionSchema.parse(result.value);
    if (
      !isDeepStrictEqual(value.scope, scope) ||
      !isDeepStrictEqual(value.agentIds, agentIds) ||
      !isDeepStrictEqual(value.descriptor, descriptor)
    )
      return failed('CAPABILITY_DISPATCH_DENIED');
    return { ok: true, value };
  }
  async function resolveEmailSendAcl(
    scope: EmailReadWorkBaseScope,
    agentIds: readonly string[],
    descriptor: EmailSendEnrollmentDescriptor,
  ): Promise<Result<CapabilityEmailSendAclResolution>> {
    const authority = options.emailSendAclAuthority;
    if (!authority) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
    const result = await checked(
      scope,
      authority.resolve(structuredClone({ scope, agentIds, descriptor })),
    );
    if (!result.ok) return result;
    const value = emailSendAclResolutionSchema.parse(result.value);
    if (
      !isDeepStrictEqual(value.scope, scope) ||
      !isDeepStrictEqual(value.agentIds, agentIds) ||
      !isDeepStrictEqual(value.descriptor, descriptor)
    )
      return failed('CAPABILITY_DISPATCH_DENIED');
    return { ok: true, value };
  }
  function whatsappSendRunKey(scope: EmailReadWorkBaseScope): string {
    return hash([
      'capability-whatsapp-send-work/v1',
      scope.tenantId,
      scope.userId,
      JSON.stringify(scope.nativeDataScope),
      scope.conversationId,
      scope.runId,
    ]);
  }
  async function readWhatsAppSendWork(scope: Scope): Promise<Result<Work | null>> {
    const row = await checked(scope, works().findOne({ _id: workId(scope) }));
    if (!row) return { ok: true, value: null };
    const work = workSchema.parse(row);
    if (!owned(work, scope)) return failed('CAPABILITY_WORK_SCOPE_CONFLICT');
    return { ok: true, value: work };
  }
  function whatsappSendOperationAllowed(
    enrollment: WhatsAppSendEnrollment,
    descriptor: CapabilityExecutionIdentity,
    executingAgentId: string | undefined,
    registrationVersion: number,
  ): boolean {
    return (
      !!executingAgentId &&
      enrollment.agentIds.includes(executingAgentId) &&
      enrollment.descriptor.registrationVersion === registrationVersion &&
      isDeepStrictEqual(enrollment.descriptor.descriptor, descriptor)
    );
  }
  async function whatsappSendWorkAuthority(
    scope: Scope,
  ): Promise<Result<{ work: Work; enrollment: WhatsAppSendEnrollment }>> {
    const result = await readWhatsAppSendWork(scope);
    if (!result.ok) return result;
    const work = result.value;
    if (!work) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
    const enrollment = work.whatsappSendEnrollment;
    const { work: workBinding, ...persistedBaseScope } = work.scope;
    const { runId: _runId, ...canonicalBaseScope } = emailReadBaseScope(scope);
    if (
      !enrollment ||
      !isDeepStrictEqual(
        persistedBaseScope,
        emailReadWorkBaseScopeCanonicalSchema.parse(canonicalBaseScope),
      ) ||
      workBinding.reference.sourceRef !== WHATSAPP_SEND_WORK_SOURCE_REF ||
      workBinding.revision !== WHATSAPP_SEND_WORK_REVISION ||
      enrollment.kind !== 'whatsapp_send_agent_run' ||
      enrollment.runKey !== whatsappSendRunKey(emailReadBaseScope(scope)) ||
      enrollment.runId !== scope.runId ||
      enrollment.conversationId !== scope.conversationId
    )
      return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
    const runRow = await checked(
      scope,
      runs().findOne({ _id: hash([work._id, scope.runId]), workId: work._id }),
    );
    if (!runRow) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
    const run = runSchema.parse(runRow);
    if (run.revoked) return failed('CAPABILITY_RUN_REVOKED');
    const registration = await whatsappSendRegistrationMatches(
      emailReadBaseScope(scope),
      enrollment.descriptor,
    );
    if (!registration.ok) return registration;
    const acl = await resolveWhatsAppSendAcl(
      emailReadBaseScope(scope),
      enrollment.agentIds,
      enrollment.descriptor,
    );
    if (!acl.ok) return acl;
    return { ok: true, value: { work, enrollment } };
  }
  async function reuseWhatsAppSendEnrollment(
    scope: EmailReadWorkBaseScope,
    agentIds: readonly string[],
    descriptor: WhatsAppSendEnrollmentDescriptor,
    rawWork: unknown,
  ): Promise<Result<CapabilityExecutionWorkScope>> {
    const work = workSchema.parse(rawWork);
    const enrollment = work.whatsappSendEnrollment;
    const { work: workBinding, ...persistedBaseScope } = work.scope;
    const { runId: _runId, ...canonicalBaseScope } = scope;
    if (
      !enrollment ||
      !isDeepStrictEqual(
        persistedBaseScope,
        emailReadWorkBaseScopeCanonicalSchema.parse(canonicalBaseScope),
      ) ||
      workBinding.reference.sourceRef !== WHATSAPP_SEND_WORK_SOURCE_REF ||
      workBinding.revision !== WHATSAPP_SEND_WORK_REVISION ||
      enrollment.kind !== 'whatsapp_send_agent_run' ||
      enrollment.runKey !== whatsappSendRunKey(scope) ||
      enrollment.runId !== scope.runId ||
      enrollment.conversationId !== scope.conversationId ||
      !isDeepStrictEqual(enrollment.agentIds, agentIds) ||
      !isDeepStrictEqual(enrollment.descriptor, descriptor)
    )
      return failed('CAPABILITY_OPERATION_BINDING_CONFLICT');
    const workScope = capabilityExecutionWorkScopeSchema.parse({ ...scope, work: workBinding });
    const verified = await whatsappSendWorkAuthority(workScope);
    if (!verified.ok) return verified;
    return { ok: true, value: workScope };
  }
  function emailSendRunKey(scope: EmailReadWorkBaseScope): string {
    return hash([
      'capability-email-send-work/v1',
      scope.tenantId,
      scope.userId,
      JSON.stringify(scope.nativeDataScope),
      scope.conversationId,
      scope.runId,
    ]);
  }
  async function readEmailSendWork(scope: Scope): Promise<Result<Work | null>> {
    const row = await checked(scope, works().findOne({ _id: workId(scope) }));
    if (!row) return { ok: true, value: null };
    const work = workSchema.parse(row);
    if (!owned(work, scope)) return failed('CAPABILITY_WORK_SCOPE_CONFLICT');
    return { ok: true, value: work };
  }
  function emailSendOperationAllowed(
    enrollment: EmailSendEnrollment,
    descriptor: CapabilityExecutionIdentity,
    executingAgentId: string | undefined,
    registrationVersion: number,
  ): boolean {
    return (
      !!executingAgentId &&
      enrollment.agentIds.includes(executingAgentId) &&
      enrollment.descriptor.registrationVersion === registrationVersion &&
      isDeepStrictEqual(enrollment.descriptor.descriptor, descriptor)
    );
  }
  async function emailSendWorkAuthority(
    scope: Scope,
  ): Promise<Result<{ work: Work; enrollment: EmailSendEnrollment }>> {
    const result = await readEmailSendWork(scope);
    if (!result.ok) return result;
    const work = result.value;
    if (!work) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
    const enrollment = work.emailSendEnrollment;
    const { work: workBinding, ...persistedBaseScope } = work.scope;
    const { runId: _runId, ...canonicalBaseScope } = emailReadBaseScope(scope);
    if (
      !enrollment ||
      !isDeepStrictEqual(
        persistedBaseScope,
        emailReadWorkBaseScopeCanonicalSchema.parse(canonicalBaseScope),
      ) ||
      workBinding.reference.sourceRef !== EMAIL_SEND_WORK_SOURCE_REF ||
      workBinding.revision !== EMAIL_SEND_WORK_REVISION ||
      enrollment.kind !== 'email_send_agent_run' ||
      enrollment.runKey !== emailSendRunKey(emailReadBaseScope(scope)) ||
      enrollment.runId !== scope.runId ||
      enrollment.conversationId !== scope.conversationId
    )
      return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
    const runRow = await checked(
      scope,
      runs().findOne({ _id: hash([work._id, scope.runId]), workId: work._id }),
    );
    if (!runRow) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
    const run = runSchema.parse(runRow);
    if (run.revoked) return failed('CAPABILITY_RUN_REVOKED');
    const registration = await emailSendRegistrationMatches(
      emailReadBaseScope(scope),
      enrollment.descriptor,
    );
    if (!registration.ok) return registration;
    const acl = await resolveEmailSendAcl(
      emailReadBaseScope(scope),
      enrollment.agentIds,
      enrollment.descriptor,
    );
    if (!acl.ok) return acl;
    return { ok: true, value: { work, enrollment } };
  }
  async function reuseEmailSendEnrollment(
    scope: EmailReadWorkBaseScope,
    agentIds: readonly string[],
    descriptor: EmailSendEnrollmentDescriptor,
    rawWork: unknown,
  ): Promise<Result<CapabilityExecutionWorkScope>> {
    const work = workSchema.parse(rawWork);
    const enrollment = work.emailSendEnrollment;
    const { work: workBinding, ...persistedBaseScope } = work.scope;
    const { runId: _runId, ...canonicalBaseScope } = scope;
    if (
      !enrollment ||
      !isDeepStrictEqual(
        persistedBaseScope,
        emailReadWorkBaseScopeCanonicalSchema.parse(canonicalBaseScope),
      ) ||
      workBinding.reference.sourceRef !== EMAIL_SEND_WORK_SOURCE_REF ||
      workBinding.revision !== EMAIL_SEND_WORK_REVISION ||
      enrollment.kind !== 'email_send_agent_run' ||
      enrollment.runKey !== emailSendRunKey(scope) ||
      enrollment.runId !== scope.runId ||
      enrollment.conversationId !== scope.conversationId ||
      !isDeepStrictEqual(enrollment.agentIds, agentIds) ||
      !isDeepStrictEqual(enrollment.descriptor, descriptor)
    )
      return failed('CAPABILITY_OPERATION_BINDING_CONFLICT');
    const workScope = capabilityExecutionWorkScopeSchema.parse({ ...scope, work: workBinding });
    const runRow = await checked(
      scope,
      runs().findOne({ _id: hash([work._id, scope.runId]), workId: work._id }),
    );
    if (!runRow) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
    if (runSchema.parse(runRow).revoked) return failed('CAPABILITY_RUN_REVOKED');
    const verified = await emailSendWorkAuthority(workScope);
    if (!verified.ok) return verified;
    return { ok: true, value: workScope };
  }
  function emailReadRunKey(scope: EmailReadWorkBaseScope): string {
    return hash([
      'capability-email-read-work/v1',
      scope.tenantId,
      scope.userId,
      JSON.stringify(scope.nativeDataScope),
      scope.conversationId,
      scope.runId,
    ]);
  }
  function emailReadBaseScope(scope: Scope): EmailReadWorkBaseScope {
    const { work: _work, ...baseScope } = scope;
    return emailReadWorkBaseScopeSchema.parse(baseScope);
  }
  async function resolveEmailReadAcl(
    scope: EmailReadWorkBaseScope,
    agentIds: readonly string[],
    descriptors: readonly EmailReadEnrollmentDescriptor[],
  ): Promise<Result<CapabilityEmailReadAclResolution>> {
    const authority = options.emailReadAclAuthority;
    if (!authority) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
    const result = await checked(
      scope,
      authority.resolve(structuredClone({ scope, agentIds, descriptors })),
    );
    if (!result.ok) return result;
    const value = emailReadAclResolutionSchema.parse(result.value);
    if (
      !isDeepStrictEqual(value.scope, scope) ||
      !isDeepStrictEqual(value.agentIds, agentIds) ||
      !isDeepStrictEqual(value.descriptors, descriptors)
    )
      return failed('CAPABILITY_DISPATCH_DENIED');
    return { ok: true, value };
  }
  async function readEmailReadWork(scope: Scope): Promise<Result<Work | null>> {
    const row = await checked(scope, works().findOne({ _id: workId(scope) }));
    if (!row) return { ok: true, value: null };
    const work = workSchema.parse(row);
    if (!owned(work, scope)) return failed('CAPABILITY_WORK_SCOPE_CONFLICT');
    return { ok: true, value: work };
  }
  function emailReadOperationAllowed(
    enrollment: EmailReadEnrollment,
    descriptor: CapabilityExecutionIdentity,
    executingAgentId: string | undefined,
    registrationVersion: number,
  ): boolean {
    if (!executingAgentId || !enrollment.agentIds.includes(executingAgentId)) return false;
    return enrollment.descriptors.some(
      (entry) =>
        entry.registrationVersion === registrationVersion &&
        isDeepStrictEqual(entry.descriptor, descriptor),
    );
  }
  async function reuseEmailReadEnrollment(
    scope: EmailReadWorkBaseScope,
    agentIds: readonly string[],
    descriptors: readonly EmailReadEnrollmentDescriptor[],
    rawWork: unknown,
  ): Promise<Result<CapabilityExecutionWorkScope>> {
    const work = workSchema.parse(rawWork);
    const enrollment = work.emailReadEnrollment;
    if (!enrollment) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
    const { work: workBinding, ...persistedBaseScope } = work.scope;
    const { runId: _runId, ...canonicalBaseScope } = scope;
    if (
      !isDeepStrictEqual(
        persistedBaseScope,
        emailReadWorkBaseScopeCanonicalSchema.parse(canonicalBaseScope),
      ) ||
      workBinding.reference.sourceRef !== EMAIL_READ_WORK_SOURCE_REF ||
      workBinding.revision !== EMAIL_READ_WORK_REVISION ||
      enrollment.kind !== 'email_read_agent_run' ||
      enrollment.runKey !== emailReadRunKey(scope) ||
      enrollment.runId !== scope.runId ||
      enrollment.conversationId !== scope.conversationId ||
      !isDeepStrictEqual(enrollment.agentIds, agentIds) ||
      !isDeepStrictEqual(enrollment.descriptors, descriptors)
    )
      return failed('CAPABILITY_OPERATION_BINDING_CONFLICT');
    const workScope = capabilityExecutionWorkScopeSchema.parse({ ...scope, work: workBinding });
    const run = await checked(
      scope,
      runs().findOne({ _id: hash([work._id, scope.runId]), workId: work._id }),
    );
    if (!run) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
    const runBinding = runSchema.parse(run);
    if (runBinding.runId !== scope.runId || runBinding.revoked)
      return failed('CAPABILITY_RUN_REVOKED');
    const acl = await resolveEmailReadAcl(scope, agentIds, descriptors);
    if (!acl.ok) return acl;
    return { ok: true, value: workScope };
  }
  async function authority(scope: Scope) {
    if (scope.work.reference.sourceRef === EMAIL_SEND_WORK_SOURCE_REF) {
      const resolved = await emailSendWorkAuthority(scope);
      if (!resolved.ok) return resolved;
      return {
        ok: true as const,
        value: {
          scope,
          authorityRef: resolved.value.work.authorityRef,
          lineage: 'existing' as const,
        },
      };
    }
    if (scope.work.reference.sourceRef === WHATSAPP_SEND_WORK_SOURCE_REF) {
      const resolved = await whatsappSendWorkAuthority(scope);
      if (!resolved.ok) return resolved;
      return {
        ok: true as const,
        value: {
          scope,
          authorityRef: resolved.value.work.authorityRef,
          lineage: 'existing' as const,
        },
      };
    }
    if (scope.work.reference.sourceRef === EMAIL_READ_WORK_SOURCE_REF) {
      const workResult = await readEmailReadWork(scope);
      if (!workResult.ok) return workResult;
      const work = workResult.value;
      const enrollment = work?.emailReadEnrollment;
      if (
        !work ||
        !enrollment ||
        enrollment.kind !== 'email_read_agent_run' ||
        enrollment.runId !== scope.runId ||
        enrollment.conversationId !== scope.conversationId
      )
        return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
      const run = await checked(
        scope,
        runs().findOne({ _id: hash([work._id, scope.runId]), workId: work._id }),
      );
      if (!run) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
      if (runSchema.parse(run).revoked) return failed('CAPABILITY_RUN_REVOKED');
      const currentDescriptors = await emailReadDescriptors(scope);
      if (!currentDescriptors.ok) return currentDescriptors;
      if (!isDeepStrictEqual(currentDescriptors.value, enrollment.descriptors))
        return failed('CAPABILITY_NOT_REGISTERED');
      const acl = await resolveEmailReadAcl(
        emailReadBaseScope(scope),
        enrollment.agentIds,
        enrollment.descriptors,
      );
      if (!acl.ok) return acl;
      return {
        ok: true as const,
        value: { scope, authorityRef: work.authorityRef, lineage: 'existing' as const },
      };
    }
    const result = await checked(scope, resolveWork(structuredClone(scope)));
    if (!result.ok) return result;
    const value = {
      scope: capabilityExecutionWorkScopeSchema.parse(result.value.scope),
      authorityRef: id.parse(result.value.authorityRef),
      lineage: result.value.lineage,
    };
    if (value.lineage !== 'new' && value.lineage !== 'existing') invalid();
    if (!isDeepStrictEqual(scope, value.scope)) return failed('CAPABILITY_WORK_SCOPE_CONFLICT');
    return { ok: true as const, value };
  }
  async function releaseAuthority(scope: Scope) {
    // Releasing an attempt is a Hub-owned no-effect transition. It must remain possible after
    // native authorization is revoked, while the persisted scope and invocation token still fence
    // the exact attempt below.
    const row = await checked(scope, works().findOne({ _id: workId(scope) }));
    if (!row) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
    const work = workSchema.parse(row);
    if (!owned(work, scope)) return failed('CAPABILITY_WORK_SCOPE_CONFLICT');
    return { ok: true as const, value: { authorityRef: work.authorityRef } };
  }
  async function nativeOperation(scope: Scope, binding: CapabilityExecutionOperationBinding) {
    if (scope.work.reference.sourceRef === EMAIL_SEND_WORK_SOURCE_REF) {
      const resolved = await emailSendWorkAuthority(scope);
      if (!resolved.ok) return resolved;
      const row = await checked(
        scope,
        operations().findOne({
          workId: resolved.value.work._id,
          'binding.operationId': binding.operationId,
        }),
      );
      if (!row) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
      const entry = operationSchema.parse(row);
      if (
        !entry.enrollment ||
        entry.enrollment.runId !== scope.runId ||
        !emailSendOperationAllowed(
          resolved.value.enrollment,
          binding.descriptor,
          entry.binding.executingAgentId,
          entry.enrollment.registrationVersion,
        ) ||
        !isDeepStrictEqual(entry.binding, binding)
      )
        return failed('CAPABILITY_OPERATION_BINDING_CONFLICT');
      return { ok: true as const, value: entry.authorityRef };
    }
    if (scope.work.reference.sourceRef === WHATSAPP_SEND_WORK_SOURCE_REF) {
      const resolved = await whatsappSendWorkAuthority(scope);
      if (!resolved.ok) return resolved;
      const row = await checked(
        scope,
        operations().findOne({
          workId: resolved.value.work._id,
          'binding.operationId': binding.operationId,
        }),
      );
      if (!row) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
      const entry = operationSchema.parse(row);
      const agentId = entry.binding.executingAgentId;
      const registrationVersion = entry.enrollment?.registrationVersion;
      if (
        !entry.enrollment ||
        entry.enrollment.runId !== scope.runId ||
        !registrationVersion ||
        !whatsappSendOperationAllowed(
          resolved.value.enrollment,
          binding.descriptor,
          agentId,
          registrationVersion,
        ) ||
        !isDeepStrictEqual(entry.binding, binding)
      )
        return failed('CAPABILITY_OPERATION_BINDING_CONFLICT');
      return { ok: true as const, value: entry.authorityRef };
    }
    if (scope.work.reference.sourceRef === EMAIL_READ_WORK_SOURCE_REF) {
      const row = await checked(
        scope,
        operations().findOne({
          workId: workId(scope),
          'binding.operationId': binding.operationId,
        }),
      );
      if (!row) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
      const entry = operationSchema.parse(row);
      const workResult = await readEmailReadWork(scope);
      if (!workResult.ok) return workResult;
      const enrollment = workResult.value?.emailReadEnrollment;
      const agentId = entry.binding.executingAgentId;
      const registrationVersion = entry.enrollment?.registrationVersion;
      if (
        !enrollment ||
        !registrationVersion ||
        !emailReadOperationAllowed(enrollment, binding.descriptor, agentId, registrationVersion) ||
        !isDeepStrictEqual(entry.binding, binding)
      )
        return failed('CAPABILITY_OPERATION_BINDING_CONFLICT');
      return { ok: true as const, value: entry.authorityRef };
    }
    const result = await checked(
      scope,
      resolveOperation(structuredClone({ scope, operation: binding })),
    );
    if (!result.ok) return result;
    const verified = capabilityExecutionOperationBindingSchema.parse(result.value.operation);
    if (
      !isDeepStrictEqual(capabilityExecutionWorkScopeSchema.parse(result.value.scope), scope) ||
      !isDeepStrictEqual(verified, binding)
    )
      return failed('CAPABILITY_OPERATION_BINDING_CONFLICT');
    return { ok: true as const, value: id.parse(result.value.authorityRef) };
  }
  function reservationKey(
    currentWorkId: string,
    runId: string,
    requestId: string,
    toolCallId: string,
  ): string {
    return hash(['hub-operation-reservation/v1', currentWorkId, runId, requestId, toolCallId]);
  }
  function validateOperationEntry(entry: Operation): void {
    if (entry._id !== hash([entry.workId, entry.binding.operationId])) invalid();
    if (!entry.enrollment) return;
    const enrollment = entry.enrollment;
    const expectedKey = reservationKey(
      entry.workId,
      enrollment.runId,
      enrollment.requestId,
      enrollment.toolCallId,
    );
    if (
      enrollment.reservationKey !== expectedKey ||
      entry.authorityRef !== hash(['hub-operation-enrollment-authority/v1', expectedKey]) ||
      entry.binding.executingAgentId !== enrollment.executingAgentId ||
      entry.binding.nativeRetry.kind !== 'unsupported' ||
      entry.binding.descriptor.executionRole !== 'normal'
    )
      invalid();
  }
  async function operationAuthorityFor(scope: Scope, entry: Operation) {
    validateOperationEntry(entry);
    if (scope.work.reference.sourceRef === EMAIL_SEND_WORK_SOURCE_REF) {
      const resolved = await emailSendWorkAuthority(scope);
      if (!resolved.ok) return resolved;
      if (
        !entry.enrollment ||
        entry.enrollment.runId !== scope.runId ||
        !emailSendOperationAllowed(
          resolved.value.enrollment,
          entry.binding.descriptor,
          entry.binding.executingAgentId,
          entry.enrollment.registrationVersion,
        )
      )
        return failed('CAPABILITY_OPERATION_BINDING_CONFLICT');
      const persisted = await checked(
        scope,
        operations().findOne({ _id: entry._id, workId: workId(scope) }),
      );
      if (!persisted || !isDeepStrictEqual(operationSchema.parse(persisted), entry))
        return failed('CAPABILITY_OPERATION_BINDING_CONFLICT');
      return { ok: true as const, value: entry.authorityRef };
    }
    if (scope.work.reference.sourceRef === WHATSAPP_SEND_WORK_SOURCE_REF) {
      const resolved = await whatsappSendWorkAuthority(scope);
      if (!resolved.ok) return resolved;
      if (
        !entry.enrollment ||
        entry.enrollment.runId !== scope.runId ||
        !whatsappSendOperationAllowed(
          resolved.value.enrollment,
          entry.binding.descriptor,
          entry.binding.executingAgentId,
          entry.enrollment.registrationVersion,
        )
      )
        return failed('CAPABILITY_OPERATION_BINDING_CONFLICT');
      const persisted = await checked(
        scope,
        operations().findOne({ _id: entry._id, workId: workId(scope) }),
      );
      if (!persisted || !isDeepStrictEqual(operationSchema.parse(persisted), entry))
        return failed('CAPABILITY_OPERATION_BINDING_CONFLICT');
      return { ok: true as const, value: entry.authorityRef };
    }
    if (scope.work.reference.sourceRef === EMAIL_READ_WORK_SOURCE_REF) {
      const workResult = await readEmailReadWork(scope);
      if (!workResult.ok) return workResult;
      const enrollment = workResult.value?.emailReadEnrollment;
      if (
        !enrollment ||
        !entry.enrollment ||
        entry.enrollment.runId !== scope.runId ||
        !emailReadOperationAllowed(
          enrollment,
          entry.binding.descriptor,
          entry.binding.executingAgentId,
          entry.enrollment.registrationVersion,
        )
      )
        return failed('CAPABILITY_OPERATION_BINDING_CONFLICT');
      const persisted = await checked(
        scope,
        operations().findOne({ _id: entry._id, workId: workId(scope) }),
      );
      if (!persisted || !isDeepStrictEqual(operationSchema.parse(persisted), entry))
        return failed('CAPABILITY_OPERATION_BINDING_CONFLICT');
      return { ok: true as const, value: entry.authorityRef };
    }
    if (entry.enrollment) {
      if (entry.enrollment.runId !== scope.runId)
        return failed('CAPABILITY_OPERATION_BINDING_CONFLICT');
      return { ok: true as const, value: entry.authorityRef };
    }
    return nativeOperation(scope, entry.binding);
  }
  async function transaction<T>(
    scope: Scope,
    execute: (session: ClientSession, fence: string) => Promise<Result<T>>,
  ): Promise<Result<T>> {
    if (!ready) throw new Error('CAPABILITY_WORK_NOT_INITIALIZED');
    assertContext(scope);
    const fence = randomUUID();
    const session = await mongoose.connection.startSession();
    let result: Result<T> | undefined;
    let failure: unknown;
    let didFail = false;
    try {
      result = await session.withTransaction(
        async () => {
          if (!ready) throw new Error('CAPABILITY_WORK_NOT_INITIALIZED');
          assertContext(scope);
          const value = await execute(session, fence);
          if (!ready) throw new Error('CAPABILITY_WORK_NOT_INITIALIZED');
          assertContext(scope);
          if (!value.ok) throw new RejectedTransaction(value);
          return value;
        },
        { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } },
      );
      assertContext(scope);
    } catch (error) {
      if (error instanceof RejectedTransaction) result = error.result;
      else {
        didFail = true;
        failure = error;
      }
    }
    let cleanupFailure: unknown;
    try {
      await session.endSession();
    } catch (error) {
      cleanupFailure = error;
    }
    if (didFail) {
      if (hasLabel(failure, 'UnknownTransactionCommitResult'))
        throw new CapabilityWorkTransactionError(
          'CAPABILITY_TRANSACTION_UNCERTAIN',
          failure,
          cleanupFailure,
        );
      if (cleanupFailure !== undefined)
        throw new CapabilityWorkTransactionError(
          'CAPABILITY_TRANSACTION_CLEANUP_FAILED',
          failure,
          cleanupFailure,
        );
      throw failure;
    }
    if (cleanupFailure !== undefined)
      throw new CapabilityWorkTransactionError(
        'CAPABILITY_TRANSACTION_CLEANUP_FAILED',
        cleanupFailure,
      );
    if (!ready) throw new Error('CAPABILITY_WORK_NOT_INITIALIZED');
    assertContext(scope);
    if (!result) invalid();
    return result;
  }
  function owned(work: Work, scope: Scope, authorityRef?: string): boolean {
    const { runId: _run, ...canonical } = scope;
    return (
      work._id === workId(scope) &&
      isDeepStrictEqual(work.scope, canonical) &&
      (authorityRef === undefined || work.authorityRef === authorityRef)
    );
  }
  async function lock(
    scope: Scope,
    session: ClientSession,
    fence: string,
    authorityRef?: string,
  ): Promise<Result<Work>> {
    const row = await checked(
      scope,
      works().findOneAndUpdate(
        { _id: workId(scope) },
        { $set: { fence } },
        { session, returnDocument: 'after' },
      ),
    );
    if (!row) return failed('CAPABILITY_WORK_LINEAGE_MIGRATION_REQUIRED');
    const work = workSchema.parse(row);
    if (!owned(work, scope, authorityRef)) return failed('CAPABILITY_WORK_SCOPE_CONFLICT');
    return { ok: true, value: work };
  }
  function advance(work: Work, credits = 0): Result<Work> {
    const reservedVersions = work.reservedVersions + credits;
    const ledgerVersion = work.ledgerVersion + 1;
    if (reservedVersions < 0) invalid();
    if (
      !Number.isSafeInteger(ledgerVersion) ||
      reservedVersions > Number.MAX_SAFE_INTEGER - ledgerVersion
    )
      return failed('CAPABILITY_WORK_CAPACITY_EXCEEDED');
    return { ok: true, value: { ...work, ledgerVersion, reservedVersions } };
  }
  async function save(scope: Scope, work: Work, session: ClientSession): Promise<void> {
    const parsed = workSchema.parse(work);
    assertContext(scope);
    const result = await checked(
      scope,
      works().replaceOne({ _id: work._id, fence: work.fence }, parsed, { session }),
    );
    if (result.matchedCount !== 1) invalid();
  }
  async function run(scope: Scope, session?: ClientSession): Promise<Run | null> {
    const row = await checked(
      scope,
      runs().findOne({ _id: hash([workId(scope), scope.runId]) }, { session }),
    );
    if (!row) return null;
    const value = runSchema.parse(row);
    if (value.workId !== workId(scope) || value.runId !== scope.runId) invalid();
    return value;
  }
  async function operation(
    scope: Scope,
    operationId: string,
    session?: ClientSession,
  ): Promise<Operation | null> {
    const row = await checked(
      scope,
      operations().findOne({ _id: hash([workId(scope), operationId]) }, { session }),
    );
    if (!row) return null;
    const value = operationSchema.parse(row);
    if (value.workId !== workId(scope) || value.binding.operationId !== operationId) invalid();
    validateOperationEntry(value);
    return value;
  }
  async function attempt(
    scope: Scope,
    attemptId: string,
    session?: ClientSession,
  ): Promise<Attempt | null> {
    const row = await checked(
      scope,
      attempts().findOne({ _id: attemptId, workId: workId(scope) }, { session }),
    );
    return row ? attemptSchema.parse(row) : null;
  }
  function validateAttempt(current: Attempt, entry: Operation): void {
    if (
      current.operationId !== entry.binding.operationId ||
      current.effect !== entry.binding.descriptor.effect ||
      current.role !== entry.binding.descriptor.executionRole ||
      current.dispatched !== (current.dispatchAuthorizationRef !== undefined) ||
      (current.outcome !== undefined) !== (current.outcomeEvidenceRef !== undefined) ||
      (current.completionSource === 'native' && !current.outcome)
    )
      invalid();
  }
  function checkedReceipt(
    current: Attempt,
    entry: Operation,
    work: Work,
    row: Receipt | null,
  ): CapabilityExecutionWorkReceipt | null {
    validateAttempt(current, entry);
    if (!row) {
      if (current.outcome) invalid();
      return null;
    }
    const terminal = receiptSchema.parse(row).receipt;
    if (
      !current.outcome ||
      terminal.attemptId !== current._id ||
      terminal.runId !== current.runId ||
      terminal.requestId !== current.requestId ||
      terminal.toolCallId !== current.toolCallId ||
      terminal.operationId !== current.operationId ||
      terminal.capabilityId !== entry.binding.descriptor.capabilityId ||
      terminal.capabilityRevision !== entry.binding.descriptor.revision ||
      terminal.operation !== entry.binding.descriptor.operation ||
      !isDeepStrictEqual(terminal.disposition, current.outcome) ||
      !isDeepStrictEqual(terminal.lineage.work, work.scope.work) ||
      !isDeepStrictEqual(terminal.lineage.operation, entry.binding) ||
      terminal.lineage.ledgerVersion > work.ledgerVersion ||
      (terminal.disposition.effect !== 'none' && (!current.dispatched || current.effect === 'read'))
    )
      invalid();
    return terminal;
  }
  async function receipt(
    scope: Scope,
    current: Attempt,
    entry: Operation,
    work: Work,
    session: ClientSession,
  ) {
    const row = await checked(
      scope,
      receipts().findOne({ _id: current._id, workId: work._id }, { session }),
    );
    return checkedReceipt(current, entry, work, row);
  }
  function snapshot(
    scope: Scope,
    attemptId: string,
    authorityRef?: string,
  ): Promise<
    Result<{
      current: Attempt;
      entry: Operation;
      terminal: CapabilityExecutionWorkReceipt | null;
    } | null>
  > {
    return transaction(scope, async (session) => {
      const row = await checked(scope, works().findOne({ _id: workId(scope) }, { session }));
      if (!row) return failed('CAPABILITY_WORK_SCOPE_CONFLICT');
      const work = workSchema.parse(row);
      if (!owned(work, scope, authorityRef)) return failed('CAPABILITY_WORK_SCOPE_CONFLICT');
      const current = await attempt(scope, attemptId, session);
      if (!current) {
        const orphan = await checked(
          scope,
          receipts().findOne({ _id: attemptId, workId: work._id }, { session }),
        );
        if (orphan) invalid();
        return { ok: true, value: null };
      }
      const entry = await operation(scope, current.operationId, session);
      if (!entry) invalid();
      return {
        ok: true,
        value: { current, entry, terminal: await receipt(scope, current, entry, work, session) },
      };
    });
  }
  function publicAttempt(
    value: Attempt,
    terminal?: CapabilityExecutionWorkReceipt | null,
  ): CapabilityWorkAttempt {
    return {
      operationId: value.operationId,
      requestId: value.requestId,
      toolCallId: value.toolCallId,
      argumentsDigest: value.argumentsDigest,
      attemptId: value._id,
      runId: value.runId,
      registrationVersion: value.registrationVersion,
      dispatched: value.dispatched,
      ...(value.dispatchAuthorizationRef && {
        dispatchAuthorizationRef: value.dispatchAuthorizationRef,
      }),
      rawCompletion: structuredClone(value.rawCompletion),
      ...(terminal && { receipt: terminal }),
      ...(value.outcomeEvidenceRef && { outcomeEvidenceRef: value.outcomeEvidenceRef }),
      ...(value.completionSource && { completionSource: value.completionSource }),
    };
  }
  function publicRawCompletion(value: RawCompletionRecord): CapabilityWorkRawCompletionRecord {
    return {
      scope: structuredClone(value.scope),
      operationId: value.operationId,
      attemptId: value.attemptId,
      requestId: value.requestId,
      runId: value.runId,
      toolCallId: value.toolCallId,
      argumentsDigest: value.argumentsDigest,
      rawRef: value.rawRef,
      evidenceRef: value.evidenceRef,
      completedAt: new Date(value.completedAt),
      terminalState: value.terminalState,
    };
  }
  function rawCompletionMatches(
    value: RawCompletionRecord,
    scope: Scope,
    work: Work,
    current: Attempt,
  ): boolean {
    const expectedId = hash(['capability-work-raw-completion/v1', work._id, current._id]);
    return (
      value._id === expectedId &&
      value.workId === work._id &&
      isDeepStrictEqual(value.scope, scope) &&
      value.operationId === current.operationId &&
      value.attemptId === current._id &&
      value.requestId === current.requestId &&
      value.runId === current.runId &&
      value.toolCallId === current.toolCallId &&
      value.argumentsDigest === current.argumentsDigest &&
      current.rawCompletion.state === 'complete' &&
      current.rawCompletion.evidenceRef === value.rawRef &&
      value.terminalState === 'complete' &&
      Number.isFinite(value.completedAt.getTime())
    );
  }
  async function registered(
    scope: Scope,
    binding: CapabilityExecutionOperationBinding,
    session?: ClientSession,
  ) {
    const row = await checked(
      scope,
      registrations().findOne(
        {
          _id: hash([
            scope.tenantId,
            binding.descriptor.capabilityId,
            binding.descriptor.operation,
          ]),
          tenantId: scope.tenantId,
          enabled: true,
        },
        { session },
      ),
    );
    if (!row) return null;
    const descriptor = capabilityExecutionDescriptorSchema.parse(row.descriptor);
    const {
      description: _description,
      inputSchema: _input,
      outputSchema: _output,
      usage: _usage,
      ...canonical
    } = descriptor;
    if (!isDeepStrictEqual(capabilityExecutionIdentitySchema.parse(canonical), binding.descriptor))
      return null;
    const version = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).parse(row.version);
    if (
      row.dispatchFence !== undefined &&
      (!Number.isSafeInteger(row.dispatchFence) || row.dispatchFence < 0)
    )
      invalid();
    if (
      row.policyFence !== undefined &&
      (!Number.isSafeInteger(row.policyFence) || row.policyFence < 0)
    )
      invalid();
    return { ...row, descriptor, version };
  }
  async function registeredDescriptor(
    scope: Scope,
    expected: CapabilityExecutionDescriptor,
    session?: ClientSession,
  ) {
    const row = await checked(
      scope,
      registrations().findOne(
        {
          _id: hash([scope.tenantId, expected.capabilityId, expected.operation]),
          tenantId: scope.tenantId,
          enabled: true,
        },
        { session },
      ),
    );
    if (!row) return null;
    const descriptor = capabilityExecutionDescriptorSchema.parse(row.descriptor);
    // Mongoose readback and mounted tool schemas can come from different JS realms.
    const canonicalExpected = capabilityExecutionDescriptorSchema.parse(expected);
    if (
      !isDeepStrictEqual(
        JSON.parse(JSON.stringify(descriptor)),
        JSON.parse(JSON.stringify(canonicalExpected)),
      )
    )
      return null;
    const version = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).parse(row.version);
    if (
      (row.dispatchFence !== undefined &&
        (!Number.isSafeInteger(row.dispatchFence) || row.dispatchFence < 0)) ||
      (row.policyFence !== undefined &&
        (!Number.isSafeInteger(row.policyFence) || row.policyFence < 0))
    )
      invalid();
    return { ...row, descriptor, version };
  }
  async function barrier(
    scope: Scope,
    session: ClientSession,
    excluding?: string,
  ): Promise<Failure | null> {
    const rows = await checked(
      scope,
      attempts()
        .find(
          {
            workId: workId(scope),
            effect: { $in: ['write', 'session'] },
            ...(excluding === undefined ? {} : { _id: { $ne: excluding } }),
          },
          { session },
        )
        .toArray(),
    );
    const prior = rows.map((row) => attemptSchema.parse(row));
    if (prior.length) {
      const workRow = await checked(scope, works().findOne({ _id: workId(scope) }, { session }));
      if (!workRow) invalid();
      const work = workSchema.parse(workRow);
      if (!owned(work, scope)) invalid();
      const operationRows = await checked(
        scope,
        operations()
          .find(
            {
              workId: work._id,
              'binding.operationId': { $in: prior.map((row) => row.operationId) },
            },
            { session },
          )
          .toArray(),
      );
      const receiptRows = await checked(
        scope,
        receipts()
          .find({ workId: work._id, _id: { $in: prior.map((row) => row._id) } }, { session })
          .toArray(),
      );
      const entries = new Map(
        operationRows.map((row) => {
          const entry = operationSchema.parse(row);
          if (entry._id !== hash([work._id, entry.binding.operationId])) invalid();
          return [entry.binding.operationId, entry] as const;
        }),
      );
      const terminal = new Map(receiptRows.map((row) => [row._id, row] as const));
      for (const current of prior) {
        const entry = entries.get(current.operationId);
        if (!entry) invalid();
        checkedReceipt(current, entry, work, terminal.get(current._id) ?? null);
      }
    }
    if (prior.some((row) => row.outcome?.effect === 'unknown'))
      return failed('CAPABILITY_RECONCILIATION_REQUIRED');
    if (prior.some((row) => !row.outcome || row.rawCompletion.state === 'pending'))
      return failed('CAPABILITY_OPERATION_IN_PROGRESS');
    if (prior.some((row) => row.outcome?.status === 'approval_required'))
      return failed('CAPABILITY_APPROVAL_REQUIRED');
    return null;
  }
  async function origin(input: Scope, inputId: string) {
    const scope = scopeOf(input);
    const attemptId = id.parse(inputId);
    const row = await checked(scope, works().findOne({ _id: workId(scope) }));
    if (!row || !owned(workSchema.parse(row), scope))
      return failed('CAPABILITY_WORK_SCOPE_CONFLICT');
    const current = await attempt(scope, attemptId);
    if (!current || current.runId !== scope.runId)
      return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
    const entry = await operation(scope, current.operationId);
    if (!entry) invalid();
    validateAttempt(current, entry);
    return { ok: true as const, value: { scope, current, entry } };
  }
  function nativeContext(scope: Scope, current: Attempt, entry: Operation) {
    return structuredClone({
      scope,
      operation: entry.binding,
      attempt: publicAttempt(current),
      authorityRef: entry.authorityRef,
    });
  }
  async function bind(
    input: Scope,
    requested?: CapabilityExecutionOperationBinding,
    recovery = false,
  ): Promise<Result<true>> {
    const scope = scopeOf(input);
    const binding =
      requested === undefined
        ? undefined
        : capabilityExecutionOperationBindingSchema.parse(requested);
    const verified = await authority(scope);
    if (!verified.ok) return verified;
    const verifiedOperation =
      binding === undefined ? undefined : await nativeOperation(scope, binding);
    if (verifiedOperation && !verifiedOperation.ok) return verifiedOperation;
    if (recovery && (!binding || binding.descriptor.executionRole === 'normal'))
      return failed('CAPABILITY_DISPATCH_DENIED');
    if (recovery && binding && !(await registered(scope, binding)))
      return failed('CAPABILITY_NOT_REGISTERED');
    return transaction(scope, async (session, fence) => {
      let found = await checked(scope, works().findOne({ _id: workId(scope) }, { session }));
      if (!found) {
        if (recovery || binding || verified.value.lineage !== 'new')
          return failed('CAPABILITY_WORK_LINEAGE_MIGRATION_REQUIRED');
        const { runId: _run, ...canonical } = scope;
        found = {
          _id: workId(scope),
          scope: canonical,
          authorityRef: verified.value.authorityRef,
          fence,
          ledgerVersion: 1,
          reservedVersions: 1,
          recoveryReserved: false,
          cleanupReserve: reserve,
          normalRuns: 1,
          recoveryRuns: 0,
          normalOperations: 0,
          recoveryOperations: 0,
          normalAttempts: 0,
          recoveryAttempts: 0,
        };
        await checked(scope, works().insertOne(found, { session }));
        await checked(
          scope,
          runs().insertOne(
            {
              _id: hash([found._id, scope.runId]),
              workId: found._id,
              runId: scope.runId,
              revoked: false,
            },
            { session },
          ),
        );
        return { ok: true, value: true };
      }
      const locked = await lock(scope, session, fence, verified.value.authorityRef);
      if (!locked.ok) return locked;
      let work = locked.value;
      const currentRun = await run(scope, session);
      if (
        recovery &&
        currentRun?.recoveryOperationId &&
        currentRun.recoveryOperationId !== binding?.operationId
      )
        return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
      if (binding) {
        if (!currentRun && !recovery) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
        if (!verifiedOperation?.ok) invalid();
        const existing = await checked(
          scope,
          operations().findOne(
            {
              workId: work._id,
              $or: [
                { 'binding.operationId': binding.operationId },
                { 'binding.stepReferenceId': binding.stepReferenceId },
                { authorityRef: verifiedOperation.value },
              ],
            },
            { session },
          ),
        );
        const entry: Operation = {
          _id: hash([work._id, binding.operationId]),
          workId: work._id,
          binding,
          authorityRef: verifiedOperation.value,
        };
        if (existing && !isDeepStrictEqual(operationSchema.parse(existing), entry))
          return failed('CAPABILITY_OPERATION_BINDING_CONFLICT');
        if (!existing) {
          const field =
            binding.descriptor.executionRole === 'normal'
              ? 'normalOperations'
              : 'recoveryOperations';
          if (
            work[field] >=
            (field === 'normalOperations' ? limits.maxOperations : work.cleanupReserve)
          )
            return failed('CAPABILITY_WORK_CAPACITY_EXCEEDED');
          const advanced = advance(work, recovery && work.recoveryReserved ? -1 : 0);
          if (!advanced.ok) return advanced;
          work = { ...advanced.value, [field]: work[field] + 1 };
          await checked(scope, operations().insertOne(entry, { session }));
        }
      }
      if (!currentRun) {
        const field = recovery ? 'recoveryRuns' : 'normalRuns';
        if (work[field] >= (recovery ? work.cleanupReserve : limits.maxRuns))
          return failed('CAPABILITY_WORK_CAPACITY_EXCEEDED');
        const advanced = advance(work, recovery && work.recoveryReserved ? -1 : 1);
        if (!advanced.ok) return advanced;
        work = { ...advanced.value, [field]: work[field] + 1 };
        await checked(
          scope,
          runs().insertOne(
            {
              _id: hash([work._id, scope.runId]),
              workId: work._id,
              runId: scope.runId,
              revoked: false,
              ...(recovery && binding && { recoveryOperationId: binding.operationId }),
            },
            { session },
          ),
        );
      }
      await save(scope, work, session);
      return { ok: true, value: true };
    });
  }
  async function persistRawCompletion(
    input: Scope,
    inputId: string,
    inputRawRef: string,
  ): Promise<Result<CapabilityWorkRawCompletionRecord>> {
    const original = await origin(input, inputId);
    if (!original.ok) return original;
    const { scope, current: originAttempt, entry: originEntry } = original.value;
    const attemptId = originAttempt._id;
    const rawRef = id.parse(inputRawRef);
    // Terminal evidence for an already dispatched attempt must remain recordable after logout
    // or revocation. `origin` binds this to the original persisted work/run; new dispatch still
    // requires current authority through readDispatchPermit/markDispatched.
    const loaded = await snapshot(scope, attemptId);
    if (!loaded.ok) return loaded;
    if (!loaded.value || loaded.value.current.runId !== scope.runId)
      return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
    const { current, entry, terminal } = loaded.value;
    if (current.operationId !== originAttempt.operationId || entry._id !== originEntry._id)
      return failed('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');
    if (current.rawCompletion.state === 'complete' && current.rawCompletion.evidenceRef !== rawRef)
      return failed('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');
    if (current.dispatched !== (current.dispatchAuthorizationRef !== undefined)) invalid();
    if (!current.dispatched && current.outcome?.effect !== 'none')
      return failed('CAPABILITY_EXECUTION_FENCE_LOST');
    if (!current.outcome || !current.outcomeEvidenceRef || !terminal)
      return failed('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');
    const native = nativeContext(scope, current, entry);
    const resolved = await checked(scope, raw({ ...native, evidenceRef: rawRef }));
    if (!resolved.ok) return resolved;
    if (!validateRawProofBinding(native, rawRef, resolved.value))
      return failed('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');

    const completionRef = `hub-work-raw-completion:v1:${randomUUID()}`;
    const completedAt = new Date();
    try {
      return await transaction(scope, async (session, fence) => {
        const locked = await lock(scope, session, fence);
        if (!locked.ok) return locked;
        const latest = await attempt(scope, attemptId, session);
        if (!latest || latest.runId !== scope.runId)
          return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
        const latestEntry = await operation(scope, latest.operationId, session);
        if (!latestEntry) invalid();
        validateAttempt(latest, latestEntry);
        if (
          latest.operationId !== current.operationId ||
          latest.requestId !== current.requestId ||
          latest.toolCallId !== current.toolCallId ||
          latest.argumentsDigest !== current.argumentsDigest ||
          latest.outcomeEvidenceRef !== current.outcomeEvidenceRef ||
          !isDeepStrictEqual(latest.outcome, current.outcome)
        )
          return failed('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');

        const existingRow = await checked(
          scope,
          rawCompletions().findOne(
            { workId: locked.value._id, attemptId: latest._id },
            { session },
          ),
        );
        if (existingRow) {
          const existing = rawCompletionRecordSchema.parse(existingRow);
          if (!rawCompletionMatches(existing, scope, locked.value, latest))
            return failed('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');
          return existing.rawRef === rawRef
            ? { ok: true, value: publicRawCompletion(existing) }
            : failed('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');
        }
        const reusedRef = await checked(scope, rawCompletions().findOne({ rawRef }, { session }));
        if (reusedRef) return failed('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');
        if (latest.rawCompletion.state === 'complete')
          return failed('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');
        if (latest.dispatched !== (latest.dispatchAuthorizationRef !== undefined)) invalid();
        if (!latest.dispatched && latest.outcome?.effect !== 'none')
          return failed('CAPABILITY_EXECUTION_FENCE_LOST');
        if (!latest.outcome || !latest.outcomeEvidenceRef)
          return failed('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');
        const persistedTerminal = await receipt(scope, latest, latestEntry, locked.value, session);
        if (!persistedTerminal) return failed('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');

        const record = rawCompletionRecordSchema.parse({
          _id: hash(['capability-work-raw-completion/v1', locked.value._id, latest._id]),
          workId: locked.value._id,
          scope,
          operationId: latest.operationId,
          attemptId: latest._id,
          requestId: latest.requestId,
          runId: latest.runId,
          toolCallId: latest.toolCallId,
          argumentsDigest: latest.argumentsDigest,
          rawRef,
          evidenceRef: completionRef,
          completedAt,
          terminalState: 'complete',
        });
        const advanced = advance(locked.value, -1);
        if (!advanced.ok) return advanced;
        await checked(scope, rawCompletions().insertOne(record, { session }));
        const changed = await checked(
          scope,
          attempts().updateOne(
            {
              _id: latest._id,
              workId: locked.value._id,
              dispatched: latest.dispatched,
              outcomeEvidenceRef: latest.outcomeEvidenceRef,
              'rawCompletion.state': 'pending',
            },
            { $set: { rawCompletion: { state: 'complete', evidenceRef: rawRef } } },
            { session },
          ),
        );
        if (changed.matchedCount !== 1 || changed.modifiedCount !== 1)
          return failed('CAPABILITY_EXECUTION_FENCE_LOST');
        await save(scope, advanced.value, session);
        return { ok: true, value: publicRawCompletion(record) };
      });
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000)
        return failed('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');
      throw error;
    }
  }
  return {
    async enrollEmailReadWork(rawInput) {
      if (!ready) throw new Error('CAPABILITY_WORK_NOT_INITIALIZED');
      const parsed = emailReadEnrollmentInputSchema.safeParse(rawInput);
      if (!parsed.success) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
      const { agentIds: rawAgentIds, ...rawScope } = parsed.data;
      const scope = emailReadWorkBaseScopeSchema.parse(rawScope);
      assertContext(scope);
      const agentIds = rawAgentIds
        .map((agentId) => id.parse(agentId))
        .sort((a, b) => {
          if (a < b) return -1;
          if (a > b) return 1;
          return 0;
        });
      if (new Set(agentIds).size !== agentIds.length)
        return failed('CAPABILITY_WORK_SCOPE_CONFLICT');
      const descriptors = await emailReadDescriptors(scope);
      if (!descriptors.ok) return descriptors;
      const runKey = emailReadRunKey(scope);
      const existing = await checked(
        scope,
        works().findOne({ 'emailReadEnrollment.runKey': runKey }),
      );
      if (existing) {
        return reuseEmailReadEnrollment(scope, agentIds, descriptors.value, existing);
      }
      const acl = await resolveEmailReadAcl(scope, agentIds, descriptors.value);
      if (!acl.ok) return acl;
      const workScope = capabilityExecutionWorkScopeSchema.parse({
        ...scope,
        work: {
          reference: {
            sourceRef: EMAIL_READ_WORK_SOURCE_REF,
            referenceId: randomUUID(),
          },
          revision: EMAIL_READ_WORK_REVISION,
        },
      });
      const currentWorkId = workId(workScope);
      const { runId: _runId, ...canonicalWorkScope } = workScope;
      const createdAt = new Date();
      const work = workSchema.parse({
        _id: currentWorkId,
        scope: canonicalSchema.parse(canonicalWorkScope),
        authorityRef: randomUUID(),
        fence: randomUUID(),
        ledgerVersion: 1,
        reservedVersions: 1,
        recoveryReserved: false,
        cleanupReserve: reserve,
        normalRuns: 1,
        recoveryRuns: 0,
        normalOperations: 0,
        recoveryOperations: 0,
        normalAttempts: 0,
        recoveryAttempts: 0,
        emailReadEnrollment: {
          kind: 'email_read_agent_run',
          runKey,
          runId: scope.runId,
          conversationId: scope.conversationId,
          agentIds,
          descriptors: descriptors.value,
          enrolledAt: createdAt,
        },
      });
      try {
        return await transaction(workScope, async (session, fence) => {
          const duplicate = await checked(
            workScope,
            works().findOne({ 'emailReadEnrollment.runKey': runKey }, { session }),
          );
          if (duplicate) return failed('CAPABILITY_WORK_SCOPE_CONFLICT');
          await checked(workScope, works().insertOne({ ...work, fence }, { session }));
          await checked(
            workScope,
            runs().insertOne(
              {
                _id: hash([currentWorkId, scope.runId]),
                workId: currentWorkId,
                runId: scope.runId,
                revoked: false,
              },
              { session },
            ),
          );
          return { ok: true, value: workScope };
        });
      } catch (error) {
        if (
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === 11000
        ) {
          const concurrent = await checked(
            scope,
            works().findOne({ 'emailReadEnrollment.runKey': runKey }),
          );
          if (concurrent)
            return reuseEmailReadEnrollment(scope, agentIds, descriptors.value, concurrent);
        }
        throw error;
      }
    },
    async enrollEmailSendWork(rawInput) {
      if (!ready) throw new Error('CAPABILITY_WORK_NOT_INITIALIZED');
      const parsed = emailSendEnrollmentInputSchema.safeParse(rawInput);
      if (!parsed.success) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
      const { agentIds: rawAgentIds, descriptor: rawDescriptor, ...rawScope } = parsed.data;
      const scope = emailReadWorkBaseScopeSchema.parse(rawScope);
      assertContext(scope);
      const agentIds = rawAgentIds
        .map((agentId) => id.parse(agentId))
        .sort((a, b) => {
          if (a < b) return -1;
          if (a > b) return 1;
          return 0;
        });
      if (new Set(agentIds).size !== agentIds.length)
        return failed('CAPABILITY_WORK_SCOPE_CONFLICT');
      const descriptor = await emailSendDescriptor(scope, rawDescriptor);
      if (!descriptor.ok) return descriptor;
      const runKey = emailSendRunKey(scope);
      const existing = await checked(
        scope,
        works().findOne({ 'emailSendEnrollment.runKey': runKey }),
      );
      if (existing) return reuseEmailSendEnrollment(scope, agentIds, descriptor.value, existing);
      const acl = await resolveEmailSendAcl(scope, agentIds, descriptor.value);
      if (!acl.ok) return acl;
      const workScope = capabilityExecutionWorkScopeSchema.parse({
        ...scope,
        work: {
          reference: {
            sourceRef: EMAIL_SEND_WORK_SOURCE_REF,
            referenceId: randomUUID(),
          },
          revision: EMAIL_SEND_WORK_REVISION,
        },
      });
      const currentWorkId = workId(workScope);
      const { runId: _runId, ...canonicalWorkScope } = workScope;
      const enrolledAt = new Date();
      const work = workSchema.parse({
        _id: currentWorkId,
        scope: canonicalSchema.parse(canonicalWorkScope),
        authorityRef: randomUUID(),
        fence: randomUUID(),
        ledgerVersion: 1,
        reservedVersions: 1,
        recoveryReserved: false,
        cleanupReserve: reserve,
        normalRuns: 1,
        recoveryRuns: 0,
        normalOperations: 0,
        recoveryOperations: 0,
        normalAttempts: 0,
        recoveryAttempts: 0,
        emailSendEnrollment: {
          kind: 'email_send_agent_run',
          runKey,
          runId: scope.runId,
          conversationId: scope.conversationId,
          agentIds,
          descriptor: descriptor.value,
          enrolledAt,
        },
      });
      try {
        return await transaction(workScope, async (session, fence) => {
          const duplicate = await checked(
            workScope,
            works().findOne({ 'emailSendEnrollment.runKey': runKey }, { session }),
          );
          if (duplicate) return failed('CAPABILITY_WORK_SCOPE_CONFLICT');
          const currentDescriptor = await emailSendDescriptor(scope, rawDescriptor, session);
          if (!currentDescriptor.ok) return currentDescriptor;
          if (!isDeepStrictEqual(currentDescriptor.value, descriptor.value))
            return failed('CAPABILITY_NOT_REGISTERED');
          await checked(workScope, works().insertOne({ ...work, fence }, { session }));
          await checked(
            workScope,
            runs().insertOne(
              {
                _id: hash([currentWorkId, scope.runId]),
                workId: currentWorkId,
                runId: scope.runId,
                revoked: false,
              },
              { session },
            ),
          );
          return { ok: true, value: workScope };
        });
      } catch (error) {
        if (
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === 11000
        ) {
          const concurrent = await checked(
            scope,
            works().findOne({ 'emailSendEnrollment.runKey': runKey }),
          );
          if (concurrent)
            return reuseEmailSendEnrollment(scope, agentIds, descriptor.value, concurrent);
        }
        throw error;
      }
    },
    async enrollWhatsAppSendWork(rawInput) {
      if (!ready) throw new Error('CAPABILITY_WORK_NOT_INITIALIZED');
      const parsed = whatsappSendEnrollmentInputSchema.safeParse(rawInput);
      if (!parsed.success) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
      const { agentIds: rawAgentIds, descriptor: rawDescriptor, ...rawScope } = parsed.data;
      const scope = emailReadWorkBaseScopeSchema.parse(rawScope);
      assertContext(scope);
      const agentIds = rawAgentIds
        .map((agentId) => id.parse(agentId))
        .sort((a, b) => {
          if (a < b) return -1;
          if (a > b) return 1;
          return 0;
        });
      if (new Set(agentIds).size !== agentIds.length)
        return failed('CAPABILITY_WORK_SCOPE_CONFLICT');
      const descriptor = await whatsappSendDescriptor(scope, rawDescriptor);
      if (!descriptor.ok) return descriptor;
      const runKey = whatsappSendRunKey(scope);
      const existing = await checked(
        scope,
        works().findOne({ 'whatsappSendEnrollment.runKey': runKey }),
      );
      if (existing) return reuseWhatsAppSendEnrollment(scope, agentIds, descriptor.value, existing);
      const acl = await resolveWhatsAppSendAcl(scope, agentIds, descriptor.value);
      if (!acl.ok) return acl;
      const workScope = capabilityExecutionWorkScopeSchema.parse({
        ...scope,
        work: {
          reference: {
            sourceRef: WHATSAPP_SEND_WORK_SOURCE_REF,
            referenceId: randomUUID(),
          },
          revision: WHATSAPP_SEND_WORK_REVISION,
        },
      });
      const currentWorkId = workId(workScope);
      const { runId: _runId, ...canonicalWorkScope } = workScope;
      const createdAt = new Date();
      const work = workSchema.parse({
        _id: currentWorkId,
        scope: canonicalSchema.parse(canonicalWorkScope),
        authorityRef: randomUUID(),
        fence: randomUUID(),
        ledgerVersion: 1,
        reservedVersions: 1,
        recoveryReserved: false,
        cleanupReserve: reserve,
        normalRuns: 1,
        recoveryRuns: 0,
        normalOperations: 0,
        recoveryOperations: 0,
        normalAttempts: 0,
        recoveryAttempts: 0,
        whatsappSendEnrollment: {
          kind: 'whatsapp_send_agent_run',
          runKey,
          runId: scope.runId,
          conversationId: scope.conversationId,
          agentIds,
          descriptor: descriptor.value,
          enrolledAt: createdAt,
        },
      });
      try {
        return await transaction(workScope, async (session, fence) => {
          const duplicate = await checked(
            workScope,
            works().findOne({ 'whatsappSendEnrollment.runKey': runKey }, { session }),
          );
          if (duplicate) return failed('CAPABILITY_WORK_SCOPE_CONFLICT');
          const registration = await whatsappSendDescriptor(scope, rawDescriptor, session);
          if (!registration.ok) return registration;
          if (!isDeepStrictEqual(registration.value, descriptor.value))
            return failed('CAPABILITY_NOT_REGISTERED');
          await checked(workScope, works().insertOne({ ...work, fence }, { session }));
          await checked(
            workScope,
            runs().insertOne(
              {
                _id: hash([currentWorkId, scope.runId]),
                workId: currentWorkId,
                runId: scope.runId,
                revoked: false,
              },
              { session },
            ),
          );
          return { ok: true, value: workScope };
        });
      } catch (error) {
        if (
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === 11000
        ) {
          const concurrent = await checked(
            scope,
            works().findOne({ 'whatsappSendEnrollment.runKey': runKey }),
          );
          if (concurrent)
            return reuseWhatsAppSendEnrollment(scope, agentIds, descriptor.value, concurrent);
        }
        throw error;
      }
    },
    async initializeIndexes() {
      ready = false;
      await ensureIndexes();
      ready = true;
    },
    begin: (scope) => bind(scope),
    async reserveOperation(input, requested) {
      const scope = scopeOf(input);
      const request = reservationSchema.parse(requested);
      if (request.descriptor.executionRole !== 'normal')
        return failed('CAPABILITY_DISPATCH_DENIED');
      const verified = await authority(scope);
      if (!verified.ok) return verified;
      const workKey = workId(scope);
      const key = reservationKey(workKey, scope.runId, request.requestId, request.toolCallId);
      const identity = (() => {
        const {
          description: _description,
          inputSchema: _inputSchema,
          outputSchema: _outputSchema,
          usage: _usage,
          ...value
        } = request.descriptor;
        return capabilityExecutionIdentitySchema.parse(value);
      })();
      const operationId = randomUUID();
      const stepReferenceId = randomUUID();
      const binding = capabilityExecutionOperationBindingSchema.parse({
        operationId,
        stepReferenceId,
        executingAgentId: request.executingAgentId,
        descriptor: identity,
        nativeRetry: { kind: 'unsupported' },
      });
      const authorityRef = hash(['hub-operation-enrollment-authority/v1', key]);
      return transaction(scope, async (session, fence) => {
        const locked = await lock(scope, session, fence, verified.value.authorityRef);
        if (!locked.ok) return locked;
        const currentRun = await run(scope, session);
        if (!currentRun) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
        if (currentRun.revoked) return failed('CAPABILITY_RUN_REVOKED');
        const currentRegistration = await registeredDescriptor(scope, request.descriptor, session);
        if (!currentRegistration) return failed('CAPABILITY_NOT_REGISTERED');
        if (scope.work.reference.sourceRef === EMAIL_READ_WORK_SOURCE_REF) {
          const enrollment = locked.value.emailReadEnrollment;
          const {
            description: _description,
            inputSchema: _inputSchema,
            outputSchema: _outputSchema,
            usage: _usage,
            ...canonical
          } = request.descriptor;
          const identity = capabilityExecutionIdentitySchema.parse(canonical);
          if (
            !enrollment ||
            !emailReadOperationAllowed(
              enrollment,
              identity,
              request.executingAgentId,
              currentRegistration.version,
            )
          )
            return failed('CAPABILITY_DISPATCH_DENIED');
        }
        if (scope.work.reference.sourceRef === EMAIL_SEND_WORK_SOURCE_REF) {
          const enrollment = locked.value.emailSendEnrollment;
          const {
            description: _description,
            inputSchema: _inputSchema,
            outputSchema: _outputSchema,
            usage: _usage,
            ...canonical
          } = request.descriptor;
          const identity = capabilityExecutionIdentitySchema.parse(canonical);
          if (
            !enrollment ||
            !emailSendOperationAllowed(
              enrollment,
              identity,
              request.executingAgentId,
              currentRegistration.version,
            )
          )
            return failed('CAPABILITY_DISPATCH_DENIED');
        }
        if (scope.work.reference.sourceRef === WHATSAPP_SEND_WORK_SOURCE_REF) {
          const enrollment = locked.value.whatsappSendEnrollment;
          const {
            description: _description,
            inputSchema: _inputSchema,
            outputSchema: _outputSchema,
            usage: _usage,
            ...canonical
          } = request.descriptor;
          const identity = capabilityExecutionIdentitySchema.parse(canonical);
          if (
            !enrollment ||
            !whatsappSendOperationAllowed(
              enrollment,
              identity,
              request.executingAgentId,
              currentRegistration.version,
            )
          )
            return failed('CAPABILITY_DISPATCH_DENIED');
        }
        const policyFilter =
          currentRegistration.policyFence === undefined
            ? { policyFence: { $exists: false } }
            : { policyFence: currentRegistration.policyFence };
        const fenced = await checked(
          scope,
          registrations().updateOne(
            {
              _id: currentRegistration._id,
              tenantId: scope.tenantId,
              enabled: true,
              version: currentRegistration.version,
              descriptor: request.descriptor,
              ...policyFilter,
            },
            { $inc: { policyFence: 1 } },
            { session },
          ),
        );
        if (fenced.matchedCount !== 1 || fenced.modifiedCount !== 1)
          return failed('CAPABILITY_EXECUTION_FENCE_LOST');
        const existing = await checked(
          scope,
          operations().findOne(
            { workId: locked.value._id, 'enrollment.reservationKey': key },
            { session },
          ),
        );
        if (existing) {
          const entry = operationSchema.parse(existing);
          validateOperationEntry(entry);
          if (
            entry.enrollment?.runId !== scope.runId ||
            entry.enrollment.requestId !== request.requestId ||
            entry.enrollment.toolCallId !== request.toolCallId ||
            entry.enrollment.executingAgentId !== request.executingAgentId ||
            entry.enrollment.registrationVersion !== currentRegistration.version ||
            !isDeepStrictEqual(entry.binding.descriptor, identity)
          )
            return failed('CAPABILITY_OPERATION_BINDING_CONFLICT');
          return { ok: true, value: entry.binding };
        }
        if (locked.value.normalOperations >= limits.maxOperations)
          return failed('CAPABILITY_WORK_CAPACITY_EXCEEDED');
        const advanced = advance(locked.value);
        if (!advanced.ok) return advanced;
        const enrollment = {
          reservationKey: key,
          runId: scope.runId,
          requestId: request.requestId,
          toolCallId: request.toolCallId,
          executingAgentId: request.executingAgentId,
          registrationVersion: currentRegistration.version,
        };
        const entry: Operation = {
          _id: hash([locked.value._id, binding.operationId]),
          workId: locked.value._id,
          binding,
          authorityRef,
          enrollment,
        };
        validateOperationEntry(entry);
        await checked(scope, operations().insertOne(entry, { session }));
        await save(
          scope,
          { ...advanced.value, normalOperations: advanced.value.normalOperations + 1 },
          session,
        );
        return { ok: true, value: binding };
      });
    },
    bindOperation: (scope, operation) => bind(scope, operation),
    beginRecovery: (scope, operation) => bind(scope, operation, true),
    async admit(input, requested) {
      const scope = scopeOf(input);
      const admission = admissionSchema.parse(requested);
      const verified = await authority(scope);
      if (!verified.ok) return verified;
      const entry = await operation(scope, admission.operationId);
      if (!entry) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
      const verifiedOperation = await operationAuthorityFor(scope, entry);
      if (!verifiedOperation.ok) return verifiedOperation;
      if (verifiedOperation.value !== entry.authorityRef)
        return failed('CAPABILITY_OPERATION_BINDING_CONFLICT');
      const attemptId = randomUUID();
      return transaction(scope, async (session, fence) => {
        const locked = await lock(scope, session, fence, verified.value.authorityRef);
        if (!locked.ok) return locked;
        let work = locked.value;
        const binding = await run(scope, session);
        if (!binding) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
        if (
          binding.recoveryOperationId &&
          binding.recoveryOperationId !== entry.binding.operationId
        )
          return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
        const registry = await registered(scope, entry.binding, session);
        if (!registry) return failed('CAPABILITY_NOT_REGISTERED');
        const existing = await checked(
          scope,
          attempts().findOne(
            { workId: work._id, requestId: admission.requestId, toolCallId: admission.toolCallId },
            { session },
          ),
        );
        if (existing) {
          const current = attemptSchema.parse(existing);
          if (
            current.operationId !== admission.operationId ||
            current.argumentsDigest !== admission.argumentsDigest ||
            current.runId !== scope.runId
          )
            return failed('CAPABILITY_WORK_ATTEMPT_CONFLICT');
          if (
            entry.enrollment &&
            (entry.enrollment.requestId !== admission.requestId ||
              entry.enrollment.toolCallId !== admission.toolCallId ||
              entry.enrollment.registrationVersion !== registry.version)
          )
            return failed('CAPABILITY_OPERATION_BINDING_CONFLICT');
          return {
            ok: true,
            value: publicAttempt(current, await receipt(scope, current, entry, work, session)),
          };
        }
        if (binding.revoked) return failed('CAPABILITY_RUN_REVOKED');
        if (
          entry.enrollment &&
          (entry.enrollment.runId !== scope.runId ||
            entry.enrollment.requestId !== admission.requestId ||
            entry.enrollment.toolCallId !== admission.toolCallId ||
            entry.enrollment.registrationVersion !== registry.version)
        )
          return failed('CAPABILITY_OPERATION_BINDING_CONFLICT');
        const descriptor = entry.binding.descriptor;
        if (descriptor.executionRole === 'normal' && descriptor.effect !== 'read') {
          if (binding.revoked) return failed('CAPABILITY_RUN_REVOKED');
          if (binding.recoveryOperationId) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
          const blocker = await barrier(scope, session);
          if (blocker) return blocker;
        }
        if (
          descriptor.effect !== 'read' &&
          (await checked(
            scope,
            attempts().findOne(
              { workId: work._id, operationId: admission.operationId },
              { session },
            ),
          ))
        )
          return failed('CAPABILITY_WORK_ATTEMPT_CONFLICT');
        const field = descriptor.executionRole === 'normal' ? 'normalAttempts' : 'recoveryAttempts';
        if (work[field] >= (field === 'normalAttempts' ? limits.maxAttempts : work.cleanupReserve))
          return failed('CAPABILITY_WORK_CAPACITY_EXCEEDED');
        const initializeRecovery = descriptor.effect !== 'read' && !work.recoveryReserved;
        const reserved = field === 'recoveryAttempts' && work.recoveryReserved ? -1 : 5;
        const advanced = advance(
          work,
          reserved + (initializeRecovery ? 9 * work.cleanupReserve : 0),
        );
        if (!advanced.ok) return advanced;
        work = {
          ...advanced.value,
          recoveryReserved: work.recoveryReserved || initializeRecovery,
          [field]: work[field] + 1,
        };
        const current: Attempt = {
          ...admission,
          _id: attemptId,
          workId: work._id,
          runId: scope.runId,
          invocationToken: randomUUID(),
          registrationVersion: registry.version,
          effect: descriptor.effect,
          role: descriptor.executionRole,
          dispatched: false,
          leaseExpiresAt: new Date(Date.now() + PRE_DISPATCH_LEASE_MS),
          rawCompletion: { state: 'pending' },
        };
        await checked(scope, attempts().insertOne(current, { session }));
        await save(scope, work, session);
        return { ok: true, value: publicAttempt(current) };
      });
    },
    async readDispatchPermit(input, requested) {
      const scope = scopeOf(input);
      const permitInput = dispatchPermitInputSchema.parse(requested);
      const verified = await authority(scope);
      if (!verified.ok) return verified;
      const row = await checked(
        scope,
        attempts().findOne({
          workId: workId(scope),
          requestId: permitInput.requestId,
          toolCallId: permitInput.toolCallId,
        }),
      );
      if (!row) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
      const current = attemptSchema.parse(row);
      if (current.runId !== scope.runId || current.argumentsDigest !== permitInput.argumentsDigest)
        return failed('CAPABILITY_WORK_ATTEMPT_CONFLICT');
      const loaded = await snapshot(scope, current._id, verified.value.authorityRef);
      if (!loaded.ok) return loaded;
      if (!loaded.value) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
      const { current: exactAttempt, entry, terminal } = loaded.value;
      if (
        exactAttempt._id !== current._id ||
        exactAttempt.runId !== scope.runId ||
        exactAttempt.requestId !== permitInput.requestId ||
        exactAttempt.toolCallId !== permitInput.toolCallId ||
        exactAttempt.argumentsDigest !== permitInput.argumentsDigest
      )
        return failed('CAPABILITY_WORK_ATTEMPT_CONFLICT');
      if (!entry.enrollment) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
      if (
        entry.enrollment.runId !== scope.runId ||
        entry.enrollment.requestId !== permitInput.requestId ||
        entry.enrollment.toolCallId !== permitInput.toolCallId ||
        entry.enrollment.registrationVersion !== exactAttempt.registrationVersion
      )
        return failed('CAPABILITY_OPERATION_BINDING_CONFLICT');
      const verifiedOperation = await operationAuthorityFor(scope, entry);
      if (!verifiedOperation.ok) return verifiedOperation;
      if (verifiedOperation.value !== entry.authorityRef)
        return failed('CAPABILITY_OPERATION_BINDING_CONFLICT');
      const runBinding = await run(scope);
      if (!runBinding) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
      if (runBinding.revoked) return failed('CAPABILITY_RUN_REVOKED');
      const registry = await registered(scope, entry.binding);
      if (!registry) return failed('CAPABILITY_NOT_REGISTERED');
      if (
        registry.version !== exactAttempt.registrationVersion ||
        registry.version !== entry.enrollment.registrationVersion
      )
        return failed('CAPABILITY_OPERATION_BINDING_CONFLICT');
      if (
        exactAttempt.dispatched ||
        exactAttempt.dispatchAuthorizationRef ||
        exactAttempt.outcome ||
        exactAttempt.outcomeEvidenceRef ||
        exactAttempt.rawCompletion.state === 'complete' ||
        terminal
      )
        return failed('CAPABILITY_EXECUTION_FENCE_LOST');
      if (!exactAttempt.invocationToken || !exactAttempt.leaseExpiresAt)
        return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
      if (exactAttempt.leaseExpiresAt.getTime() <= Date.now())
        return failed('CAPABILITY_EXECUTION_FENCE_LOST');
      return {
        ok: true,
        value: { attemptId: exactAttempt._id, invocationToken: exactAttempt.invocationToken },
      };
    },
    async markDispatched(input, inputId, inputInvocationToken) {
      const loaded = await origin(input, inputId);
      if (!loaded.ok) return loaded;
      const { scope, current, entry } = loaded.value;
      const verified = await authority(scope);
      if (!verified.ok) return verified;
      const verifiedOperation = await operationAuthorityFor(scope, entry);
      if (!verifiedOperation.ok) return verifiedOperation;
      if (verifiedOperation.value !== entry.authorityRef)
        return failed('CAPABILITY_OPERATION_BINDING_CONFLICT');
      if (
        entry.enrollment &&
        (!inputInvocationToken ||
          current.invocationToken !== inputInvocationToken ||
          !current.leaseExpiresAt ||
          current.leaseExpiresAt.getTime() <= Date.now())
      )
        return failed('CAPABILITY_EXECUTION_FENCE_LOST');
      const authorized = await checked(scope, dispatch(nativeContext(scope, current, entry)));
      if (!authorized.ok) return authorized;
      const proof = dispatchProofSchema.parse(authorized.value);
      if (
        !isDeepStrictEqual(proof.scope, scope) ||
        !isDeepStrictEqual(proof.operation, entry.binding) ||
        proof.attemptId !== current._id ||
        proof.argumentsDigest !== current.argumentsDigest ||
        proof.authorityRef !== entry.authorityRef
      )
        return failed('CAPABILITY_DISPATCH_DENIED');
      return transaction(scope, async (session, fence) => {
        const locked = await lock(scope, session, fence, verified.value.authorityRef);
        if (!locked.ok) return locked;
        const work = locked.value;
        const latest = await attempt(scope, current._id, session);
        if (
          !latest ||
          latest.dispatched ||
          latest.outcome ||
          latest.rawCompletion.state === 'complete'
        )
          return failed('CAPABILITY_EXECUTION_FENCE_LOST');
        if (
          entry.enrollment &&
          (latest.invocationToken !== inputInvocationToken ||
            !latest.leaseExpiresAt ||
            latest.leaseExpiresAt.getTime() <= Date.now())
        )
          return failed('CAPABILITY_EXECUTION_FENCE_LOST');
        validateAttempt(latest, entry);
        const binding = await run(scope, session);
        if (!binding) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
        if (
          binding.recoveryOperationId &&
          binding.recoveryOperationId !== entry.binding.operationId
        )
          return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
        if (binding.revoked) return failed('CAPABILITY_RUN_REVOKED');
        if (latest.role === 'normal' && latest.effect !== 'read' && binding.recoveryOperationId)
          return failed('CAPABILITY_RUN_REVOKED');
        if (latest.role === 'normal' && latest.effect !== 'read') {
          const blocker = await barrier(scope, session, latest._id);
          if (blocker) return blocker;
        }
        const registry = await registered(scope, entry.binding, session);
        if (!registry || registry.version !== latest.registrationVersion)
          return failed('CAPABILITY_NOT_REGISTERED');
        if (registry.dispatchFence === Number.MAX_SAFE_INTEGER)
          return failed('CAPABILITY_EXECUTION_FENCE_LOST');
        // Reading a snapshot is insufficient: the actual write conflicts with concurrent disable.
        const changed = await checked(
          scope,
          registrations().updateOne(
            {
              _id: registry._id,
              version: registry.version,
              enabled: true,
              descriptor: registry.descriptor,
              dispatchFence:
                registry.dispatchFence === undefined ? { $exists: false } : registry.dispatchFence,
            },
            { $inc: { dispatchFence: 1 } },
            { session },
          ),
        );
        if (changed.matchedCount !== 1 || changed.modifiedCount !== 1)
          return failed('CAPABILITY_EXECUTION_FENCE_LOST');
        const advanced = advance(work, -1);
        if (!advanced.ok) return advanced;
        await checked(
          scope,
          attempts().updateOne(
            { _id: latest._id, workId: work._id, dispatched: false },
            { $set: { dispatched: true, dispatchAuthorizationRef: proof.authorizationRef } },
            { session },
          ),
        );
        await save(scope, advanced.value, session);
        return { ok: true, value: { authorizationRef: proof.authorizationRef } };
      });
    },
    async complete(input, inputId, inputRef) {
      const scope = scopeOf(input);
      const attemptId = id.parse(inputId);
      const evidenceRef = id.parse(inputRef);
      const loaded = await snapshot(scope, attemptId);
      if (!loaded.ok) return loaded;
      if (!loaded.value || loaded.value.current.runId !== scope.runId)
        return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
      const { current, entry, terminal: existing } = loaded.value;
      if (existing) {
        if (current.outcomeEvidenceRef !== evidenceRef)
          return failed('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');
        const native = nativeContext(scope, current, entry);
        const replay = await checked(scope, outcome({ ...native, evidenceRef }));
        if (!replay.ok) return replay;
        const proof = validateOutcomeProofBinding(native, evidenceRef, replay.value);
        if (!proof || !isDeepStrictEqual(proof.disposition, current.outcome))
          return failed('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');
        return { ok: true, value: existing };
      }
      const resolved = await checked(
        scope,
        outcome({ ...nativeContext(scope, current, entry), evidenceRef }),
      );
      if (!resolved.ok) return resolved;
      const proof = validateOutcomeProofBinding(
        nativeContext(scope, current, entry),
        evidenceRef,
        resolved.value,
      );
      if (!proof) return failed('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');
      return transaction(scope, async (session, fence) => {
        const locked = await lock(scope, session, fence);
        if (!locked.ok) return locked;
        const latest = await attempt(scope, current._id, session);
        if (!latest) invalid();
        const prior = await receipt(scope, latest, entry, locked.value, session);
        if (prior)
          return latest.outcomeEvidenceRef === evidenceRef
            ? { ok: true, value: prior }
            : failed('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');
        if (proof.disposition.effect !== 'none' && (!latest.dispatched || latest.effect === 'read'))
          return failed('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');
        const advanced = advance(locked.value, -1);
        if (!advanced.ok) return advanced;
        const terminal = capabilityExecutionWorkReceiptSchema.parse({
          schemaVersion: 1,
          attemptId: latest._id,
          runId: latest.runId,
          requestId: latest.requestId,
          toolCallId: latest.toolCallId,
          operationId: latest.operationId,
          capabilityId: entry.binding.descriptor.capabilityId,
          capabilityRevision: entry.binding.descriptor.revision,
          operation: entry.binding.descriptor.operation,
          disposition: proof.disposition,
          lineage: {
            work: scope.work,
            operation: entry.binding,
            ledgerVersion: advanced.value.ledgerVersion,
          },
        });
        await checked(
          scope,
          receipts().insertOne(
            { _id: latest._id, workId: workId(scope), receipt: terminal },
            { session },
          ),
        );
        await checked(
          scope,
          attempts().updateOne(
            { _id: latest._id, workId: workId(scope) },
            {
              $set: {
                outcome: proof.disposition,
                outcomeEvidenceRef: evidenceRef,
                completionSource: 'native',
              },
            },
            { session },
          ),
        );
        await save(scope, advanced.value, session);
        return { ok: true, value: terminal };
      });
    },
    async releaseUndispatched(input, inputId, inputInvocationToken) {
      const scope = scopeOf(input);
      const attemptId = id.parse(inputId);
      const invocationToken =
        inputInvocationToken === undefined ? undefined : id.parse(inputInvocationToken);
      const verified = await releaseAuthority(scope);
      if (!verified.ok) return verified;
      const loaded = await snapshot(scope, attemptId, verified.value.authorityRef);
      if (!loaded.ok) return loaded;
      if (!loaded.value || loaded.value.current.runId !== scope.runId)
        return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
      const { current, entry, terminal: existing } = loaded.value;
      if (existing) {
        return current.completionSource === 'hub_pre_dispatch_release'
          ? { ok: true, value: existing }
          : failed('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');
      }
      if (!entry.enrollment || !current.invocationToken || !current.leaseExpiresAt)
        return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
      if (current.dispatched || current.outcome || current.rawCompletion.state === 'complete')
        return failed('CAPABILITY_EXECUTION_FENCE_LOST');
      if (
        invocationToken === undefined
          ? current.leaseExpiresAt.getTime() > Date.now()
          : invocationToken !== current.invocationToken
      )
        return failed('CAPABILITY_OPERATION_IN_PROGRESS');
      const evidenceRef = `hub-pre-dispatch:${current._id}`;
      const disposition: CapabilityExecutionDisposition = {
        status: 'rejected',
        effect: 'none',
        retry: 'after_correction',
        code: 'CAPABILITY_PRE_DISPATCH_ABORTED',
      };
      return transaction(scope, async (session, fence) => {
        const locked = await lock(scope, session, fence, verified.value.authorityRef);
        if (!locked.ok) return locked;
        const latest = await attempt(scope, current._id, session);
        if (!latest) invalid();
        const prior = await receipt(scope, latest, entry, locked.value, session);
        if (prior)
          return latest.completionSource === 'hub_pre_dispatch_release'
            ? { ok: true, value: prior }
            : failed('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');
        if (
          !entry.enrollment ||
          latest.dispatched ||
          latest.outcome ||
          latest.rawCompletion.state === 'complete' ||
          !latest.invocationToken ||
          !latest.leaseExpiresAt
        )
          return failed('CAPABILITY_EXECUTION_FENCE_LOST');
        if (
          invocationToken === undefined
            ? latest.leaseExpiresAt.getTime() > Date.now()
            : invocationToken !== latest.invocationToken
        )
          return failed('CAPABILITY_OPERATION_IN_PROGRESS');
        const advanced = advance(locked.value, -1);
        if (!advanced.ok) return advanced;
        const terminal = capabilityExecutionWorkReceiptSchema.parse({
          schemaVersion: 1,
          attemptId: latest._id,
          runId: latest.runId,
          requestId: latest.requestId,
          toolCallId: latest.toolCallId,
          operationId: latest.operationId,
          capabilityId: entry.binding.descriptor.capabilityId,
          capabilityRevision: entry.binding.descriptor.revision,
          operation: entry.binding.descriptor.operation,
          disposition,
          lineage: {
            work: scope.work,
            operation: entry.binding,
            ledgerVersion: advanced.value.ledgerVersion,
          },
        });
        await checked(
          scope,
          receipts().insertOne(
            { _id: latest._id, workId: workId(scope), receipt: terminal },
            { session },
          ),
        );
        const changed = await checked(
          scope,
          attempts().updateOne(
            {
              _id: latest._id,
              workId: workId(scope),
              dispatched: false,
              outcome: { $exists: false },
            },
            {
              $set: {
                outcome: disposition,
                outcomeEvidenceRef: evidenceRef,
                rawCompletion: { state: 'complete', evidenceRef },
                completionSource: 'hub_pre_dispatch_release',
              },
            },
            { session },
          ),
        );
        if (changed.matchedCount !== 1 || changed.modifiedCount !== 1)
          return failed('CAPABILITY_EXECUTION_FENCE_LOST');
        await save(scope, advanced.value, session);
        return { ok: true, value: terminal };
      });
    },
    async completeRaw(input, inputId, rawRef) {
      const recorded = await persistRawCompletion(input, inputId, rawRef);
      if (!recorded.ok) return recorded;
      return { ok: true, value: true };
    },
    recordRawCompletion: persistRawCompletion,
    async readRawCompletion(input, inputId, inputRef) {
      const scope = scopeOf(input);
      const attemptId = id.parse(inputId);
      const evidenceRef = id.parse(inputRef);
      return transaction(scope, async (session) => {
        const workRow = await checked(scope, works().findOne({ _id: workId(scope) }, { session }));
        if (!workRow) return failed('CAPABILITY_WORK_SCOPE_CONFLICT');
        const work = workSchema.parse(workRow);
        if (!owned(work, scope)) return failed('CAPABILITY_WORK_SCOPE_CONFLICT');
        const current = await attempt(scope, attemptId, session);
        if (!current || current.runId !== scope.runId) return { ok: true, value: null };
        const entry = await operation(scope, current.operationId, session);
        if (!entry) invalid();
        validateAttempt(current, entry);
        const terminal = await receipt(scope, current, entry, work, session);
        if (current.rawCompletion.state !== 'complete' || !terminal)
          return { ok: true, value: null };
        const rawRow = await checked(
          scope,
          rawCompletions().findOne(
            { workId: work._id, attemptId: current._id, evidenceRef },
            { session },
          ),
        );
        if (!rawRow) return { ok: true, value: null };
        const rawRecord = rawCompletionRecordSchema.parse(rawRow);
        if (
          !rawCompletionMatches(rawRecord, scope, work, current) ||
          rawRecord.evidenceRef !== evidenceRef
        )
          return failed('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');
        return { ok: true, value: publicRawCompletion(rawRecord) };
      });
    },
    async readAttempt(input, inputId) {
      const scope = scopeOf(input);
      const attemptId = id.parse(inputId);
      const verified = await authority(scope);
      if (!verified.ok) return verified;
      const loaded = await snapshot(scope, attemptId, verified.value.authorityRef);
      if (!loaded.ok) return loaded;
      return {
        ok: true,
        value: loaded.value ? publicAttempt(loaded.value.current, loaded.value.terminal) : null,
      };
    },
    async readAttemptByCall(input, inputRequestId, inputToolCallId) {
      const scope = scopeOf(input);
      const requestId = id.parse(inputRequestId);
      const toolCallId = id.parse(inputToolCallId);
      const verified = await authority(scope);
      if (!verified.ok) return verified;
      return transaction(scope, async (session) => {
        const row = await checked(scope, works().findOne({ _id: workId(scope) }, { session }));
        if (!row) return failed('CAPABILITY_WORK_SCOPE_CONFLICT');
        const work = workSchema.parse(row);
        if (!owned(work, scope, verified.value.authorityRef))
          return failed('CAPABILITY_WORK_SCOPE_CONFLICT');
        if (!(await run(scope, session))) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
        const found = await checked(
          scope,
          attempts().findOne({ workId: work._id, requestId, toolCallId }, { session }),
        );
        if (!found) return { ok: true, value: null };
        const current = attemptSchema.parse(found);
        if (current.runId !== scope.runId) return failed('CAPABILITY_WORK_ATTEMPT_CONFLICT');
        const entry = await operation(scope, current.operationId, session);
        if (!entry) invalid();
        return {
          ok: true,
          value: publicAttempt(current, await receipt(scope, current, entry, work, session)),
        };
      });
    },
    async readBarrier(input) {
      const scope = scopeOf(input);
      const verified = await authority(scope);
      if (!verified.ok) return verified;
      return transaction<
        { status: 'open' } | { status: 'blocked'; code: CapabilityWorkFailureCode }
      >(scope, async (session) => {
        const row = await checked(scope, works().findOne({ _id: workId(scope) }, { session }));
        if (!row) return failed('CAPABILITY_WORK_SCOPE_CONFLICT');
        const work = workSchema.parse(row);
        if (!owned(work, scope, verified.value.authorityRef))
          return failed('CAPABILITY_WORK_SCOPE_CONFLICT');
        const binding = await run(scope, session);
        if (!binding) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
        const blocker = await barrier(scope, session);
        if (blocker) return { ok: true, value: { status: 'blocked', code: blocker.error.code } };
        if (binding.revoked)
          return { ok: true, value: { status: 'blocked', code: 'CAPABILITY_RUN_REVOKED' } };
        return { ok: true, value: { status: 'open' } };
      });
    },
    async revokeRun(input) {
      const scope = scopeOf(input);
      const verified = await authority(scope);
      if (!verified.ok) return verified;
      return transaction(scope, async (session, fence) => {
        const locked = await lock(scope, session, fence, verified.value.authorityRef);
        if (!locked.ok) return locked;
        const binding = await run(scope, session);
        if (!binding) return failed('CAPABILITY_WORK_BINDING_UNAVAILABLE');
        if (binding.revoked) return { ok: true, value: true };
        const advanced = advance(locked.value, -1);
        if (!advanced.ok) return advanced;
        await checked(
          scope,
          runs().updateOne({ _id: binding._id }, { $set: { revoked: true } }, { session }),
        );
        await save(scope, advanced.value, session);
        return { ok: true, value: true };
      });
    },
  };
}
