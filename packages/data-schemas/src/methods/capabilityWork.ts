import { z } from 'zod';
import { BSON } from 'mongodb';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID, createHash } from 'node:crypto';
import {
  capabilityExecutionWorkScopeSchema,
  capabilityExecutionIdentitySchema,
  capabilityExecutionWorkReceiptSchema,
  capabilityExecutionDescriptorSchema,
  capabilityExecutionDispositionSchema,
  capabilityExecutionRawCompletionSchema,
  capabilityExecutionResolutionSchema,
  capabilityExecutionResolvedRetryInputSchema,
  capabilityExecutionResolvedRetryDecisionSchema,
  capabilityExecutionOperationBindingSchema,
} from 'librechat-data-provider';
import type {
  CapabilityExecutionOperationBinding,
  CapabilityExecutionRawCompletion,
  CapabilityExecutionDisposition,
  CapabilityExecutionWorkReceipt,
  CapabilityExecutionWorkScope,
} from 'librechat-data-provider';
import type { Collection, Filter } from 'mongodb';
import {
  getUserId,
  getTenantId,
  SYSTEM_TENANT_ID,
  getNativeDataScope,
} from '../config/tenantContext';

const identity = capabilityExecutionWorkScopeSchema.shape.userId;
const canonicalScopeSchema = capabilityExecutionWorkScopeSchema.omit({ runId: true });
type CanonicalScope = Omit<CapabilityExecutionWorkScope, 'runId'>;
const runBindingSchema = z
  .object({ runId: identity, recoveryOperationId: identity.optional() })
  .strict();
const digest = capabilityExecutionResolvedRetryInputSchema.shape.argumentsDigest;
const version = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const admissionSchema = z
  .object({
    operationId: identity,
    requestId: identity,
    toolCallId: identity,
    argumentsDigest: digest,
  })
  .strict();
const attemptSchema = admissionSchema
  .extend({
    attemptId: identity,
    runId: identity,
    registrationVersion: version,
    dispatched: z.boolean(),
    dispatchAuthorizationRef: identity.optional(),
    rawCompletion: capabilityExecutionRawCompletionSchema,
    receipt: capabilityExecutionWorkReceiptSchema.optional(),
    outcomeEvidenceRef: identity.optional(),
    completionSource: z.enum(['native', 'hub_pre_dispatch_release']).optional(),
  })
  .strict();
export interface CapabilityWorkAdmission {
  operationId: string;
  requestId: string;
  toolCallId: string;
  argumentsDigest: string;
}
export interface CapabilityWorkAttempt extends CapabilityWorkAdmission {
  attemptId: string;
  runId: string;
  registrationVersion: number;
  dispatched: boolean;
  dispatchAuthorizationRef?: string;
  rawCompletion: CapabilityExecutionRawCompletion;
  receipt?: CapabilityExecutionWorkReceipt;
  outcomeEvidenceRef?: string;
  /** Identifies whether the terminal evidence came from the native source or a Hub no-dispatch fence. */
  completionSource?: 'native' | 'hub_pre_dispatch_release';
}
type Attempt = CapabilityWorkAttempt;
const operationSchema = z
  .object({ binding: capabilityExecutionOperationBindingSchema, authorityRef: identity })
  .strict();
const recordSchema = z
  .object({
    _id: z
      .string()
      .length(64)
      .regex(/^[a-f0-9]+$/),
    recordKind: z.literal('work'),
    schemaVersion: z.literal(1),
    authorityAnchor: z
      .string()
      .length(64)
      .regex(/^[a-f0-9]+$/),
    authorityRef: identity,
    scope: canonicalScopeSchema,
    ledgerVersion: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    runs: z.array(runBindingSchema).min(1).max(1_128),
    /** Absence identifies the previous identity-only format and requires explicit migration. */
    operations: z.array(operationSchema).max(1_128).optional(),
    attempts: z.array(attemptSchema).max(1_128).optional(),
    revokedRunIds: z.array(identity).max(1_128).optional(),
    /** Admission-time ceiling survives a later reduction of the active configuration. */
    capacityLimitBytes: z.number().int().min(65_536).max(12_582_912).optional(),
    cleanupReservation: z.number().int().min(1).max(128).optional(),
  })
  .strict();
type WorkRecord = z.infer<typeof recordSchema>;

export type CapabilityWorkFailureCode =
  | 'CAPABILITY_WORK_BINDING_UNAVAILABLE'
  | 'CAPABILITY_WORK_SCOPE_CONFLICT'
  | 'CAPABILITY_WORK_LINEAGE_MIGRATION_REQUIRED'
  | 'CAPABILITY_WORK_VERSION_CONFLICT'
  | 'CAPABILITY_WORK_CAPACITY_EXCEEDED'
  | 'CAPABILITY_OPERATION_BINDING_CONFLICT'
  | 'CAPABILITY_WORK_ATTEMPT_CONFLICT'
  | 'CAPABILITY_NOT_REGISTERED'
  | 'CAPABILITY_OPERATION_IN_PROGRESS'
  | 'CAPABILITY_RECONCILIATION_REQUIRED'
  | 'CAPABILITY_APPROVAL_REQUIRED'
  | 'CAPABILITY_RUN_REVOKED'
  | 'CAPABILITY_DISPATCH_DENIED'
  | 'CAPABILITY_EXECUTION_FENCE_LOST'
  | 'CAPABILITY_EXECUTION_DISPOSITION_CONFLICT';
type Failure = { ok: false; error: { code: CapabilityWorkFailureCode } };
type Result<T> = { ok: true; value: T } | Failure;
type ExecutableWork = WorkRecord & {
  attempts: Attempt[];
  revokedRunIds: string[];
  capacityLimitBytes: number;
  cleanupReservation: number;
  operations: z.infer<typeof operationSchema>[];
};

interface NativeContext {
  scope: CapabilityExecutionWorkScope;
  operation: CapabilityExecutionOperationBinding;
  attempt: CapabilityWorkAttempt;
  authorityRef: string;
}
interface DispatchProof {
  scope: CapabilityExecutionWorkScope;
  operation: CapabilityExecutionOperationBinding;
  attemptId: string;
  argumentsDigest: string;
  authorityRef: string;
  authorizationRef: string;
}
interface OutcomeProof {
  scope: CapabilityExecutionWorkScope;
  operationId: string;
  attemptId: string;
  toolCallId: string;
  disposition: CapabilityExecutionDisposition;
  evidenceRef: string;
  argumentsDigest: string;
}
interface RawProof {
  scope: CapabilityExecutionWorkScope;
  operationId: string;
  attemptId: string;
  toolCallId: string;
  evidenceRef: string;
  argumentsDigest: string;
}
const dispatchProofSchema = z
  .object({
    scope: capabilityExecutionWorkScopeSchema,
    operation: capabilityExecutionOperationBindingSchema,
    attemptId: identity,
    argumentsDigest: digest,
    authorityRef: identity,
    authorizationRef: identity,
  })
  .strict();
const outcomeProofSchema = z
  .object({
    scope: capabilityExecutionWorkScopeSchema,
    operationId: identity,
    attemptId: identity,
    toolCallId: identity,
    disposition: capabilityExecutionDispositionSchema,
    evidenceRef: identity,
    argumentsDigest: digest,
  })
  .strict();
const rawProofSchema = z
  .object({
    scope: capabilityExecutionWorkScopeSchema,
    operationId: identity,
    attemptId: identity,
    toolCallId: identity,
    evidenceRef: identity,
    argumentsDigest: digest,
  })
  .strict();

/**
 * Checks only the Hub binding tuple. The injected source authority must still resolve the opaque
 * evidenceRef against durable native evidence; this helper never authenticates a reference.
 */
export function validateOutcomeProofBinding(
  context: Readonly<NativeContext>,
  evidenceRef: string,
  candidate: unknown,
): OutcomeProof | undefined {
  const parsed = outcomeProofSchema.safeParse(candidate);
  const canonicalScope = capabilityExecutionWorkScopeSchema.safeParse(context.scope);
  if (!parsed.success || !canonicalScope.success) return undefined;
  const proof = parsed.data;
  if (
    !isDeepStrictEqual(proof.scope, canonicalScope.data) ||
    proof.operationId !== context.operation.operationId ||
    proof.attemptId !== context.attempt.attemptId ||
    proof.toolCallId !== context.attempt.toolCallId ||
    proof.evidenceRef !== evidenceRef ||
    proof.argumentsDigest !== context.attempt.argumentsDigest
  )
    return undefined;
  return proof;
}

/** Raw completion has its own reference but must bind to the same persisted attempt tuple. */
export function validateRawProofBinding(
  context: Readonly<NativeContext>,
  evidenceRef: string,
  candidate: unknown,
): RawProof | undefined {
  const parsed = rawProofSchema.safeParse(candidate);
  const canonicalScope = capabilityExecutionWorkScopeSchema.safeParse(context.scope);
  if (!parsed.success || !canonicalScope.success) return undefined;
  const proof = parsed.data;
  if (
    !isDeepStrictEqual(proof.scope, canonicalScope.data) ||
    proof.operationId !== context.operation.operationId ||
    proof.attemptId !== context.attempt.attemptId ||
    proof.toolCallId !== context.attempt.toolCallId ||
    proof.evidenceRef !== evidenceRef ||
    proof.argumentsDigest !== context.attempt.argumentsDigest
  )
    return undefined;
  return proof;
}

export interface CapabilityWorkExecutionAuthority {
  /** Fresh native verification of the exact immutable plan; must be idempotent, not consume a grant twice. */
  authorizeDispatch(input: Readonly<NativeContext>): Promise<Result<DispatchProof>>;
  /**
   * Resolve a source-owned durable record for this original attempt, not authorize new work.
   * The proof must bind scope/work, persisted operation, attemptId, toolCallId, digest and ref;
   * only this verifier supplies disposition. A caller-provided status or synthetic ref is not proof.
   */
  resolveOutcome(
    input: Readonly<NativeContext> & { evidenceRef: string },
  ): Promise<Result<OutcomeProof>>;
  /** The source's durable raw completion is verified against the same attempt binding. */
  resolveRawCompletion(
    input: Readonly<NativeContext> & { evidenceRef: string },
  ): Promise<Result<RawProof>>;
}

export interface CapabilityWorkAuthority {
  /**
   * Actual original-work lookup from server-verified tenant/user/run/conversation/native scope
   * and immutable work reference/revision; never a schema check or request-supplied boolean.
   */
  resolve(scope: Readonly<CapabilityExecutionWorkScope>): Promise<
    | {
        ok: true;
        value: {
          scope: CapabilityExecutionWorkScope;
          authorityRef: string;
          /** New is proved by original native work creation, never inferred from a missing Hub row. */
          lineage: 'new' | 'existing';
        };
      }
    | Failure
  >;
}

export interface CapabilityOperationAuthority {
  /**
   * Original persistent step/operation lookup, including the enrolled Agent and exact descriptor;
   * a parsed descriptor, tool-call ID, or argument digest alone is not step authority.
   */
  resolve(input: {
    scope: Readonly<CapabilityExecutionWorkScope>;
    operation: Readonly<CapabilityExecutionOperationBinding>;
  }): Promise<
    | {
        ok: true;
        value: {
          scope: CapabilityExecutionWorkScope;
          operation: CapabilityExecutionOperationBinding;
          authorityRef: string;
        };
      }
    | Failure
  >;
}

/** Runtime guard shared by both WorkSession store implementations. Presence is not evidence. */
export function assertCapabilityWorkAuthorities(input: {
  authority?: unknown;
  operationAuthority?: unknown;
  executionAuthority?: unknown;
}): void {
  const hasMethod = (value: unknown, method: string): boolean =>
    value !== null && typeof value === 'object' && typeof Reflect.get(value, method) === 'function';
  if (
    !hasMethod(input.authority, 'resolve') ||
    !hasMethod(input.operationAuthority, 'resolve') ||
    !hasMethod(input.executionAuthority, 'authorizeDispatch') ||
    !hasMethod(input.executionAuthority, 'resolveOutcome') ||
    !hasMethod(input.executionAuthority, 'resolveRawCompletion')
  )
    throw new Error('CAPABILITY_WORK_AUTHORITY_UNAVAILABLE');
}

export interface CapabilityWorkSnapshot {
  scope: CanonicalScope;
  ledgerVersion: number;
  runIds: string[];
}
export interface CapabilityWorkMethods {
  initializeIndexes(): Promise<void>;
  begin(
    scope: CapabilityExecutionWorkScope,
  ): Promise<{ ok: true; value: CapabilityWorkSnapshot } | Failure>;
  /** Null is successful absence only for a source-proved new native work. */
  read(
    scope: CapabilityExecutionWorkScope,
  ): Promise<{ ok: true; value: CapabilityWorkSnapshot | null } | Failure>;
  /** Canonical identity only. This never creates an attempt, approval or provider permit. */
  bindOperation(
    scope: CapabilityExecutionWorkScope,
    operation: CapabilityExecutionOperationBinding,
  ): Promise<
    | {
        ok: true;
        value: {
          operation: CapabilityExecutionOperationBinding;
          authorityRef: string;
          ledgerVersion: number;
        };
      }
    | Failure
  >;
  /** Bounded recovery binding is source/registry verified and cannot become a normal-effect run. */
  beginRecovery(
    scope: CapabilityExecutionWorkScope,
    operation: CapabilityExecutionOperationBinding,
  ): Promise<Result<CapabilityWorkSnapshot>>;
  admit(
    scope: CapabilityExecutionWorkScope,
    input: CapabilityWorkAdmission,
  ): Promise<Result<CapabilityWorkAttempt>>;
  /** A new permit is returned once only, after BOTH registration and work CAS acknowledgments. */
  markDispatched(
    scope: CapabilityExecutionWorkScope,
    attemptId: string,
  ): Promise<Result<{ attemptId: string; authorizationRef: string }>>;
  complete(
    scope: CapabilityExecutionWorkScope,
    attemptId: string,
    evidenceRef: string,
  ): Promise<Result<CapabilityExecutionWorkReceipt>>;
  completeRaw(
    scope: CapabilityExecutionWorkScope,
    attemptId: string,
    evidenceRef: string,
  ): Promise<Result<CapabilityExecutionRawCompletion>>;
  readAttempt(
    scope: CapabilityExecutionWorkScope,
    attemptId: string,
  ): Promise<Result<CapabilityWorkAttempt | null>>;
  readBarrier(
    scope: CapabilityExecutionWorkScope,
  ): Promise<Result<{ status: 'open' } | { status: 'blocked'; code: CapabilityWorkFailureCode }>>;
  revokeRun(scope: CapabilityExecutionWorkScope): Promise<Result<CapabilityWorkSnapshot>>;
}

const hash = (parts: readonly string[]): string =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex');
function keys(scope: CanonicalScope) {
  const origin = [
    scope.tenantId,
    scope.userId,
    scope.work.reference.sourceRef,
    scope.work.reference.referenceId,
  ];
  const native =
    scope.nativeDataScope.kind === 'absent'
      ? ['absent']
      : ['tenant', scope.nativeDataScope.tenantId];
  return {
    _id: hash(['work/v1', ...origin, ...native]),
    authorityAnchor: hash(['work-authority/v1', ...origin]),
  };
}
const failure = (code: CapabilityWorkFailureCode): Failure => ({ ok: false, error: { code } });

/** Canonical work ledger. Native authorization and completion evidence are mandatory injected dependencies. */
export function createCapabilityWorkMethods(
  mongoose: typeof import('mongoose'),
  options: {
    maxRunBindings: number;
    maxOperations: number;
    maxDocumentBytes: number;
    maxAttempts: number;
    cleanupReserve: number;
    authority: CapabilityWorkAuthority;
    operationAuthority: CapabilityOperationAuthority;
    executionAuthority: CapabilityWorkExecutionAuthority;
  },
): CapabilityWorkMethods {
  if (
    !Number.isSafeInteger(options.maxRunBindings) ||
    options.maxRunBindings < 1 ||
    options.maxRunBindings > 1_000 ||
    !Number.isSafeInteger(options.maxOperations) ||
    options.maxOperations < 1 ||
    options.maxOperations > 1_000 ||
    !Number.isSafeInteger(options.maxDocumentBytes) ||
    options.maxDocumentBytes < 65_536 ||
    options.maxDocumentBytes > 12_582_912 ||
    !Number.isSafeInteger(options.maxAttempts) ||
    options.maxAttempts < 1 ||
    options.maxAttempts > 1_000 ||
    !Number.isSafeInteger(options.cleanupReserve) ||
    options.cleanupReserve < 1 ||
    options.cleanupReserve > 128
  )
    throw new Error('CAPABILITY_WORK_CONFIG_INVALID');
  assertCapabilityWorkAuthorities(options);
  const maxRunBindings = options.maxRunBindings;
  const maxOperations = options.maxOperations;
  const maxDocumentBytes = options.maxDocumentBytes;
  const maxAttempts = options.maxAttempts;
  const cleanupReserve = options.cleanupReserve;
  const resolveWork = options.authority.resolve.bind(options.authority);
  const resolveOperation = options.operationAuthority.resolve.bind(options.operationAuthority);
  const authorizeDispatch = options.executionAuthority.authorizeDispatch.bind(
    options.executionAuthority,
  );
  const resolveOutcome = options.executionAuthority.resolveOutcome.bind(options.executionAuthority);
  const resolveRawCompletion = options.executionAuthority.resolveRawCompletion.bind(
    options.executionAuthority,
  );
  let initialized = false;
  const collection = (): Collection<WorkRecord> => {
    if (!mongoose.connection.db) throw new Error('CAPABILITY_EXECUTION_DATABASE_UNAVAILABLE');
    return mongoose.connection.db.collection('capability_execution_runs');
  };
  function assertContext(scope: CanonicalScope): void {
    if (
      scope.tenantId === SYSTEM_TENANT_ID ||
      getTenantId() !== scope.tenantId ||
      getUserId() !== scope.userId ||
      !isDeepStrictEqual(getNativeDataScope(), scope.nativeDataScope)
    )
      throw new Error('CAPABILITY_EXECUTION_SCOPE_INVALID');
  }
  function inputScope(input: CapabilityExecutionWorkScope): CapabilityExecutionWorkScope {
    const scope = capabilityExecutionWorkScopeSchema.parse(input);
    assertContext(scope);
    return scope;
  }
  function assertWritable(scope: CanonicalScope): void {
    if (!initialized) throw new Error('CAPABILITY_WORK_NOT_INITIALIZED');
    assertContext(scope);
  }
  async function authorize(input: CapabilityExecutionWorkScope) {
    const scope = inputScope(input);
    const result = await resolveWork(structuredClone(scope));
    assertContext(scope);
    if (!result.ok) return result;
    const resolved = capabilityExecutionWorkScopeSchema.parse(result.value.scope);
    const authorityRef = identity.parse(result.value.authorityRef);
    if (result.value.lineage !== 'new' && result.value.lineage !== 'existing')
      throw new Error('CAPABILITY_WORK_AUTHORITY_INVALID');
    if (!isDeepStrictEqual(scope, resolved)) return failure('CAPABILITY_WORK_SCOPE_CONFLICT');
    const { runId, ...canonical } = scope;
    return {
      ok: true as const,
      value: { scope, runId, canonical, authorityRef, lineage: result.value.lineage },
    };
  }
  function validate(row: WorkRecord): WorkRecord {
    const record = recordSchema.parse(row);
    const expected = keys(record.scope);
    if (
      record._id !== expected._id ||
      record.authorityAnchor !== expected.authorityAnchor ||
      new Set(record.runs.map((run) => run.runId)).size !== record.runs.length ||
      (record.operations &&
        [
          record.operations.map((entry) => entry.binding.operationId),
          record.operations.map((entry) => entry.binding.stepReferenceId),
          record.operations.map((entry) => entry.authorityRef),
        ].some((values) => new Set(values).size !== values.length))
    )
      throw new Error('CAPABILITY_WORK_RECORD_INVALID');
    const fields = [
      record.attempts,
      record.revokedRunIds,
      record.capacityLimitBytes,
      record.cleanupReservation,
    ];
    if (fields.some((value) => value !== undefined) && fields.some((value) => value === undefined))
      throw new Error('CAPABILITY_WORK_RECORD_INVALID');
    if (
      record.revokedRunIds &&
      (new Set(record.revokedRunIds).size !== record.revokedRunIds.length ||
        record.revokedRunIds.some((id) => !record.runs.some((run) => run.runId === id)))
    )
      throw new Error('CAPABILITY_WORK_RECORD_INVALID');
    for (const run of record.runs) {
      if (
        run.recoveryOperationId &&
        !record.operations?.some(
          (entry) =>
            entry.binding.operationId === run.recoveryOperationId &&
            entry.binding.descriptor.executionRole !== 'normal',
        )
      )
        throw new Error('CAPABILITY_WORK_RECORD_INVALID');
    }
    if (record.attempts) {
      if (
        !record.operations ||
        new Set(record.attempts.map((entry) => entry.attemptId)).size !== record.attempts.length ||
        new Set(record.attempts.map((entry) => JSON.stringify([entry.requestId, entry.toolCallId])))
          .size !== record.attempts.length
      )
        throw new Error('CAPABILITY_WORK_RECORD_INVALID');
      for (const attempt of record.attempts) {
        const operation = record.operations.find(
          (entry) => entry.binding.operationId === attempt.operationId,
        )?.binding;
        if (
          !operation ||
          !record.runs.some((run) => run.runId === attempt.runId) ||
          attempt.dispatched !== (attempt.dispatchAuthorizationRef !== undefined) ||
          (attempt.receipt !== undefined) !== (attempt.outcomeEvidenceRef !== undefined)
        )
          throw new Error('CAPABILITY_WORK_RECORD_INVALID');
        if (attempt.receipt) {
          const receipt = attempt.receipt;
          if (
            receipt.attemptId !== attempt.attemptId ||
            receipt.runId !== attempt.runId ||
            receipt.requestId !== attempt.requestId ||
            receipt.toolCallId !== attempt.toolCallId ||
            !isDeepStrictEqual(receipt.lineage.work, record.scope.work) ||
            !isDeepStrictEqual(receipt.lineage.operation, operation) ||
            receipt.lineage.ledgerVersion > record.ledgerVersion ||
            (receipt.disposition.effect !== 'none' &&
              (!attempt.dispatched || operation.descriptor.effect === 'read'))
          )
            throw new Error('CAPABILITY_WORK_RECORD_INVALID');
        }
      }
      if (
        record.cleanupReservation === undefined ||
        record.runs.filter((run) => run.recoveryOperationId !== undefined).length >
          record.cleanupReservation ||
        record.operations.filter((entry) => entry.binding.descriptor.executionRole !== 'normal')
          .length > record.cleanupReservation ||
        record.attempts.filter((attempt) =>
          record.operations?.some(
            (entry) =>
              entry.binding.operationId === attempt.operationId &&
              entry.binding.descriptor.executionRole !== 'normal',
          ),
        ).length > record.cleanupReservation
      )
        throw new Error('CAPABILITY_WORK_RECORD_INVALID');
    }
    return record;
  }
  const snapshot = (record: WorkRecord): CapabilityWorkSnapshot => ({
    scope: record.scope,
    ledgerVersion: record.ledgerVersion,
    runIds: record.runs.map((run) => run.runId),
  });
  const sameWork = (record: WorkRecord, scope: CanonicalScope, authorityRef: string) =>
    record.authorityRef === authorityRef && isDeepStrictEqual(record.scope, scope);
  // Capacity material only: these maximum-width references are NEVER stored as evidence.
  const maximumReference = '界'.repeat(256);
  const maximumDisposition: CapabilityExecutionDisposition = {
    status: 'approval_required',
    effect: 'none',
    retry: 'after_approval',
    code: 'A'.repeat(128),
  };
  const cleanupOperation: CapabilityExecutionOperationBinding = {
    operationId: maximumReference,
    stepReferenceId: maximumReference,
    descriptor: {
      capabilityId: maximumReference,
      revision: maximumReference,
      operation: maximumReference,
      effect: 'session',
      executionRole: 'reconcile',
      sourceKind: 'local',
      sourceRef: maximumReference,
      sourceRevision: maximumReference,
      toolName: maximumReference,
    },
    nativeRetry: { kind: 'idempotent', referenceId: maximumReference },
  };
  function attemptBudget(
    record: WorkRecord,
    attempt: Attempt,
    operation: CapabilityExecutionOperationBinding,
  ) {
    const receipt = capabilityExecutionWorkReceiptSchema.parse({
      attemptId: attempt.attemptId,
      runId: attempt.runId,
      requestId: attempt.requestId,
      toolCallId: attempt.toolCallId,
      operationId: operation.operationId,
      capabilityId: operation.descriptor.capabilityId,
      capabilityRevision: operation.descriptor.revision,
      operation: operation.descriptor.operation,
      disposition: maximumDisposition,
      schemaVersion: 1,
      lineage: { work: record.scope.work, operation, ledgerVersion: Number.MAX_SAFE_INTEGER },
    });
    const rawCompletion: CapabilityExecutionRawCompletion = {
      state: 'complete',
      evidenceRef: maximumReference,
    };
    const resolution = capabilityExecutionResolutionSchema.parse({
      resolutionId: maximumReference,
      work: record.scope.work,
      operation,
      targetAttemptId: attempt.attemptId,
      ledgerVersion: Number.MAX_SAFE_INTEGER,
      evidence: {
        operationId: operation.operationId,
        previousAttemptId: attempt.attemptId,
        outcome: 'verified_no_effect',
        nativeEvidenceRef: maximumReference,
        rawCompletion,
      },
    });
    const retryDecision = capabilityExecutionResolvedRetryDecisionSchema.parse({
      scope: { ...record.scope, runId: maximumReference },
      operation: {
        ...operation,
        nativeRetry:
          operation.nativeRetry.kind === 'idempotent'
            ? operation.nativeRetry
            : { kind: 'idempotent', referenceId: maximumReference },
      },
      previousAttemptId: attempt.attemptId,
      resolutionId: maximumReference,
      retryAuthorizationRef: maximumReference,
      argumentsDigest: 'f'.repeat(64),
      attemptId: maximumReference === attempt.attemptId ? '語'.repeat(256) : maximumReference,
      requestId: maximumReference,
      toolCallId: maximumReference,
      ledgerVersion: Number.MAX_SAFE_INTEGER,
    });
    return {
      ...attempt,
      dispatched: true,
      dispatchAuthorizationRef: maximumReference,
      receipt,
      outcomeEvidenceRef: maximumReference,
      rawCompletion,
      resolution,
      resolutionEvidenceRef: maximumReference,
      retryDecision,
    };
  }
  function budgetSize(record: WorkRecord): number {
    const attempts = record.attempts?.map((attempt) => {
      const operation = record.operations?.find(
        (entry) => entry.binding.operationId === attempt.operationId,
      )?.binding;
      if (!operation) throw new Error('CAPABILITY_WORK_RECORD_INVALID');
      return attemptBudget(record, attempt, operation);
    });
    const operations = [...(record.operations ?? [])];
    const runs = [...record.runs];
    // A terminal receipt never releases future raw/resolution obligations or the recovery reserve.
    if (
      record.attempts?.some((attempt) =>
        record.operations?.some(
          (entry) =>
            entry.binding.operationId === attempt.operationId &&
            entry.binding.descriptor.effect !== 'read',
        ),
      )
    ) {
      const reservedCleanup = record.cleanupReservation ?? cleanupReserve;
      const missingOperations = Math.max(
        0,
        reservedCleanup -
          operations.filter((entry) => entry.binding.descriptor.executionRole !== 'normal').length,
      );
      const missingRuns = Math.max(
        0,
        reservedCleanup - runs.filter((run) => run.recoveryOperationId !== undefined).length,
      );
      const recoveryAttempts = record.attempts.filter((attempt) =>
        operations.some(
          (entry) =>
            entry.binding.operationId === attempt.operationId &&
            entry.binding.descriptor.executionRole !== 'normal',
        ),
      ).length;
      const missingAttempts = Math.max(0, reservedCleanup - recoveryAttempts);
      for (let index = 0; index < missingOperations; index++)
        operations.push({ binding: cleanupOperation, authorityRef: maximumReference });
      for (let index = 0; index < missingRuns; index++)
        runs.push({ runId: maximumReference, recoveryOperationId: maximumReference });
      for (let index = 0; index < missingAttempts; index++)
        attempts?.push(
          attemptBudget(
            record,
            {
              attemptId: maximumReference,
              runId: maximumReference,
              requestId: maximumReference,
              toolCallId: maximumReference,
              operationId: maximumReference,
              argumentsDigest: 'f'.repeat(64),
              registrationVersion: Number.MAX_SAFE_INTEGER,
              dispatched: false,
              rawCompletion: { state: 'pending' },
            },
            cleanupOperation,
          ),
        );
    }
    return BSON.calculateObjectSize({
      ...record,
      ledgerVersion: Number.MAX_SAFE_INTEGER,
      operations,
      runs,
      ...(attempts === undefined ? {} : { attempts, revokedRunIds: runs.map((run) => run.runId) }),
    });
  }
  function outstandingVersions(record: WorkRecord): number {
    let credits =
      record.revokedRunIds === undefined ? 0 : record.runs.length - record.revokedRunIds.length;
    for (const attempt of record.attempts ?? []) {
      // Receipt/raw persistence and final resolution/decision are distinct durable obligations.
      credits +=
        (attempt.receipt ? 0 : 1) + (attempt.rawCompletion.state === 'pending' ? 1 : 0) + 2;
      if (!attempt.dispatched && !attempt.receipt && attempt.rawCompletion.state === 'pending')
        credits++;
    }
    if (
      record.attempts?.some((attempt) =>
        record.operations?.some(
          (entry) =>
            entry.binding.operationId === attempt.operationId &&
            entry.binding.descriptor.effect !== 'read',
        ),
      )
    ) {
      const reserve = record.cleanupReservation ?? cleanupReserve;
      const missingOperations = Math.max(
        0,
        reserve -
          (record.operations ?? []).filter(
            (entry) => entry.binding.descriptor.executionRole !== 'normal',
          ).length,
      );
      const missingRuns = Math.max(
        0,
        reserve - record.runs.filter((run) => run.recoveryOperationId !== undefined).length,
      );
      const missingAttempts = Math.max(
        0,
        reserve -
          record.attempts.filter((attempt) =>
            record.operations?.some(
              (entry) =>
                entry.binding.operationId === attempt.operationId &&
                entry.binding.descriptor.executionRole !== 'normal',
            ),
          ).length,
      );
      // Two independent metadata bindings, revoke, admission, dispatch, receipt/raw, resolution/decision.
      credits += missingOperations + 2 * missingRuns + 6 * missingAttempts;
    }
    return credits;
  }
  const versionFits = (record: WorkRecord): boolean =>
    outstandingVersions(record) <= Number.MAX_SAFE_INTEGER - record.ledgerVersion;
  const raisedCleanup = (record: WorkRecord): number =>
    Math.max(record.cleanupReservation ?? cleanupReserve, cleanupReserve);
  const fits = (record: WorkRecord): boolean => {
    const next = {
      ...record,
      ...(record.cleanupReservation === undefined
        ? {}
        : { cleanupReservation: raisedCleanup(record) }),
    };
    return versionFits(next) && budgetSize(next) <= maxDocumentBytes;
  };
  const raisedCapacity = (record: WorkRecord): number =>
    Math.max(record.capacityLimitBytes ?? maxDocumentBytes, maxDocumentBytes);
  const executable = (record: WorkRecord): record is ExecutableWork =>
    record.operations !== undefined &&
    record.attempts !== undefined &&
    record.revokedRunIds !== undefined &&
    record.capacityLimitBytes !== undefined &&
    record.cleanupReservation !== undefined;
  async function find(scope: CanonicalScope) {
    assertContext(scope);
    const identity = keys(scope);
    const row = await collection().findOne(
      { $or: [{ authorityAnchor: identity.authorityAnchor }, { _id: identity._id }] },
      { readPreference: 'primary' },
    );
    assertContext(scope);
    return row ? validate(row) : null;
  }
  async function load(
    input: CapabilityExecutionWorkScope,
  ): Promise<Result<{ scope: CapabilityExecutionWorkScope; record: ExecutableWork }>> {
    const bound = await authorize(input);
    if (!bound.ok) return bound;
    const { scope, canonical, authorityRef } = bound.value;
    const record = await find(canonical);
    if (!record) return failure('CAPABILITY_WORK_LINEAGE_MIGRATION_REQUIRED');
    if (!sameWork(record, canonical, authorityRef))
      return failure('CAPABILITY_WORK_SCOPE_CONFLICT');
    if (!record.runs.some((run) => run.runId === scope.runId))
      return failure('CAPABILITY_WORK_BINDING_UNAVAILABLE');
    if (!executable(record)) return failure('CAPABILITY_WORK_LINEAGE_MIGRATION_REQUIRED');
    return { ok: true, value: { scope, record } };
  }
  async function verifyOperation(
    scope: CapabilityExecutionWorkScope,
    entry: z.infer<typeof operationSchema>,
  ): Promise<Result<true>> {
    const resolved = await resolveOperation(structuredClone({ scope, operation: entry.binding }));
    assertContext(scope);
    if (!resolved.ok) return resolved;
    if (
      !isDeepStrictEqual(capabilityExecutionWorkScopeSchema.parse(resolved.value.scope), scope) ||
      !isDeepStrictEqual(
        capabilityExecutionOperationBindingSchema.parse(resolved.value.operation),
        entry.binding,
      ) ||
      identity.parse(resolved.value.authorityRef) !== entry.authorityRef
    )
      return failure('CAPABILITY_OPERATION_BINDING_CONFLICT');
    return { ok: true, value: true };
  }
  const registrations = () => {
    if (!mongoose.connection.db) throw new Error('CAPABILITY_EXECUTION_DATABASE_UNAVAILABLE');
    return mongoose.connection.db.collection<{
      _id: string;
      tenantId: string;
      version: number;
      enabled: boolean;
      descriptor: z.infer<typeof capabilityExecutionDescriptorSchema>;
      dispatchFence?: number;
    }>('capability_registrations');
  };
  async function registration(
    scope: CapabilityExecutionWorkScope,
    operation: CapabilityExecutionOperationBinding,
  ) {
    assertContext(scope);
    const row = await registrations().findOne(
      {
        _id: hash([
          scope.tenantId,
          operation.descriptor.capabilityId,
          operation.descriptor.operation,
        ]),
        tenantId: scope.tenantId,
        enabled: true,
      },
      { readPreference: 'primary' },
    );
    assertContext(scope);
    if (!row) return null;
    const descriptor = capabilityExecutionDescriptorSchema.parse(row.descriptor);
    version.parse(row.version);
    if (row.dispatchFence !== undefined)
      z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).parse(row.dispatchFence);
    if (
      !isDeepStrictEqual(
        capabilityExecutionIdentitySchema.parse({
          capabilityId: descriptor.capabilityId,
          revision: descriptor.revision,
          operation: descriptor.operation,
          effect: descriptor.effect,
          executionRole: descriptor.executionRole,
          sourceKind: descriptor.sourceKind,
          sourceRef: descriptor.sourceRef,
          sourceRevision: descriptor.sourceRevision,
          toolName: descriptor.toolName,
        }),
        operation.descriptor,
      )
    )
      return null;
    return { ...row, descriptor };
  }
  function blocked(record: ExecutableWork, runId: string): CapabilityWorkFailureCode | null {
    if (record.attempts.some((attempt) => attempt.receipt?.disposition.effect === 'unknown'))
      return 'CAPABILITY_RECONCILIATION_REQUIRED';
    if (record.revokedRunIds.includes(runId)) return 'CAPABILITY_RUN_REVOKED';
    if (
      record.attempts.some(
        (attempt) =>
          record.operations.some(
            (entry) =>
              entry.binding.operationId === attempt.operationId &&
              entry.binding.descriptor.effect !== 'read',
          ) &&
          (!attempt.receipt || attempt.rawCompletion.state !== 'complete'),
      )
    )
      return 'CAPABILITY_OPERATION_IN_PROGRESS';
    if (
      record.attempts.some((attempt) => attempt.receipt?.disposition.status === 'approval_required')
    )
      return 'CAPABILITY_APPROVAL_REQUIRED';
    return null;
  }
  function contextFor(
    scope: CapabilityExecutionWorkScope,
    record: ExecutableWork,
    attempt: Attempt,
  ): NativeContext {
    const operation = record.operations.find(
      (entry) => entry.binding.operationId === attempt.operationId,
    );
    if (!operation) throw new Error('CAPABILITY_WORK_RECORD_INVALID');
    return structuredClone({
      scope,
      operation: operation.binding,
      attempt,
      authorityRef: operation.authorityRef,
    });
  }
  async function origin(
    input: CapabilityExecutionWorkScope,
    inputId: string,
  ): Promise<
    Result<{ scope: CapabilityExecutionWorkScope; record: ExecutableWork; attempt: Attempt }>
  > {
    const scope = inputScope(input);
    const attemptId = identity.parse(inputId);
    const { runId, ...canonical } = scope;
    const record = await find(canonical);
    if (!record || !isDeepStrictEqual(record.scope, canonical))
      return failure('CAPABILITY_WORK_SCOPE_CONFLICT');
    if (!executable(record)) return failure('CAPABILITY_WORK_LINEAGE_MIGRATION_REQUIRED');
    const attempt = record.attempts.find(
      (entry) => entry.attemptId === attemptId && entry.runId === runId,
    );
    if (!attempt) return failure('CAPABILITY_WORK_BINDING_UNAVAILABLE');
    return { ok: true, value: { scope, record, attempt } };
  }
  async function save(
    record: ExecutableWork,
    next: ExecutableWork,
    policy: {
      capacity: 'current' | 'reserved';
      origin: 'new' | 'completion';
      guard?: Filter<WorkRecord>;
    } = { capacity: 'current', origin: 'new' },
  ): Promise<Result<ExecutableWork>> {
    if (record.ledgerVersion >= Number.MAX_SAFE_INTEGER)
      return failure('CAPABILITY_WORK_CAPACITY_EXCEEDED');
    next = {
      ...next,
      ledgerVersion: record.ledgerVersion + 1,
      capacityLimitBytes:
        policy.capacity === 'reserved' ? record.capacityLimitBytes : raisedCapacity(record),
      cleanupReservation:
        policy.capacity === 'reserved' ? record.cleanupReservation : raisedCleanup(record),
    };
    if (
      !versionFits(next) ||
      budgetSize(next) >
        (policy.capacity === 'reserved' ? record.capacityLimitBytes : maxDocumentBytes)
    )
      return failure('CAPABILITY_WORK_CAPACITY_EXCEEDED');
    validate(next);
    if (policy.origin === 'completion') assertContext(record.scope);
    else assertWritable(record.scope);
    const updated = await collection().findOneAndReplace(
      {
        ...policy.guard,
        _id: record._id,
        authorityAnchor: record.authorityAnchor,
        ledgerVersion: record.ledgerVersion,
        recordKind: 'work',
      },
      next,
      { returnDocument: 'after', writeConcern: { w: 'majority' } },
    );
    assertContext(record.scope);
    if (!updated) return failure('CAPABILITY_WORK_VERSION_CONFLICT');
    const parsed = validate(updated);
    if (!executable(parsed)) throw new Error('CAPABILITY_WORK_RECORD_INVALID');
    return { ok: true, value: parsed };
  }
  return {
    async initializeIndexes() {
      initialized = false;
      const indexes = await collection()
        .listIndexes()
        .toArray()
        .catch((error) => {
          if (error && typeof error === 'object' && 'code' in error && error.code === 26) return [];
          throw error;
        });
      // A legacy run index may collapse work rows even if it has an unrelated partial filter.
      // Its replacement is an operator-owned migration, not a background drop by this constructor.
      if (
        indexes.some(
          (index) =>
            index.unique === true &&
            ['scope.tenantId', 'scope.userId', 'scope.runId'].every(
              (field) => index.key[field] === 1 || index.key[field] === -1,
            ) &&
            !isDeepStrictEqual(index.partialFilterExpression, { recordKind: 'run' }),
        )
      )
        throw new Error('CAPABILITY_WORK_INDEX_MIGRATION_REQUIRED');
      await collection().createIndex(
        { authorityAnchor: 1 },
        {
          unique: true,
          name: 'capability_work_authority_v1',
          partialFilterExpression: { recordKind: 'work' },
        },
      );
      initialized = true;
    },
    async read(input) {
      const bound = await authorize(input);
      if (!bound.ok) return bound;
      const { canonical, authorityRef, lineage } = bound.value;
      const record = await find(canonical);
      if (!record)
        return lineage === 'new'
          ? { ok: true, value: null }
          : failure('CAPABILITY_WORK_LINEAGE_MIGRATION_REQUIRED');
      if (!sameWork(record, canonical, authorityRef))
        return failure('CAPABILITY_WORK_SCOPE_CONFLICT');
      return { ok: true, value: snapshot(record) };
    },
    async begin(input) {
      if (!initialized) throw new Error('CAPABILITY_WORK_NOT_INITIALIZED');
      const bound = await authorize(input);
      if (!bound.ok) return bound;
      const { canonical, authorityRef, lineage, runId } = bound.value;
      let record = await find(canonical);
      if (!record) {
        if (lineage !== 'new') return failure('CAPABILITY_WORK_LINEAGE_MIGRATION_REQUIRED');
        record = {
          ...keys(canonical),
          recordKind: 'work',
          schemaVersion: 1,
          authorityRef,
          scope: canonical,
          ledgerVersion: 1,
          runs: [{ runId }],
          operations: [],
          attempts: [],
          revokedRunIds: [],
          capacityLimitBytes: maxDocumentBytes,
          cleanupReservation: cleanupReserve,
        };
        if (!fits(record)) return failure('CAPABILITY_WORK_CAPACITY_EXCEEDED');
        try {
          assertWritable(canonical);
          await collection().insertOne(record, { writeConcern: { w: 'majority' } });
          assertContext(canonical);
          return { ok: true, value: snapshot(record) };
        } catch (error) {
          if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 11000)
            throw error;
          record = await find(canonical);
          if (!record) throw error;
        }
      }
      if (!sameWork(record, canonical, authorityRef))
        return failure('CAPABILITY_WORK_SCOPE_CONFLICT');
      if (record.runs.some((run) => run.runId === runId))
        return { ok: true, value: snapshot(record) };
      if (
        record.runs.filter((run) => run.recoveryOperationId === undefined).length >=
          maxRunBindings ||
        record.runs.length >= 1_128
      )
        return failure('CAPABILITY_WORK_CAPACITY_EXCEEDED');
      if (record.ledgerVersion >= Number.MAX_SAFE_INTEGER)
        return failure('CAPABILITY_WORK_CAPACITY_EXCEEDED');
      if (
        !fits({
          ...record,
          runs: [...record.runs, { runId }],
          ledgerVersion: record.ledgerVersion + 1,
        })
      )
        return failure('CAPABILITY_WORK_CAPACITY_EXCEEDED');
      assertWritable(canonical);
      const updated = await collection().findOneAndUpdate(
        {
          _id: record._id,
          authorityAnchor: record.authorityAnchor,
          ledgerVersion: record.ledgerVersion,
          'runs.runId': { $ne: runId },
        },
        {
          $push: { runs: { runId } },
          $inc: { ledgerVersion: 1 },
          ...(record.capacityLimitBytes === undefined
            ? {}
            : {
                $set: {
                  capacityLimitBytes: raisedCapacity(record),
                  cleanupReservation: raisedCleanup(record),
                },
              }),
        },
        {
          returnDocument: 'after',
          writeConcern: { w: 'majority' },
        },
      );
      assertContext(canonical);
      if (updated) return { ok: true, value: snapshot(validate(updated)) };
      const current = await find(canonical);
      if (
        current &&
        sameWork(current, canonical, authorityRef) &&
        current.runs.some((run) => run.runId === runId)
      )
        return { ok: true, value: snapshot(current) };
      return failure('CAPABILITY_WORK_VERSION_CONFLICT');
    },
    async bindOperation(input, requestedOperation) {
      if (!initialized) throw new Error('CAPABILITY_WORK_NOT_INITIALIZED');
      const operation = capabilityExecutionOperationBindingSchema.parse(requestedOperation);
      const bound = await authorize(input);
      if (!bound.ok) return bound;
      const { scope, canonical, authorityRef, runId } = bound.value;
      const resolved = await resolveOperation(structuredClone({ scope, operation }));
      assertContext(canonical);
      if (!resolved.ok) return resolved;
      const verifiedScope = capabilityExecutionWorkScopeSchema.parse(resolved.value.scope);
      const verifiedOperation = capabilityExecutionOperationBindingSchema.parse(
        resolved.value.operation,
      );
      const operationAuthorityRef = identity.parse(resolved.value.authorityRef);
      if (
        !isDeepStrictEqual(scope, verifiedScope) ||
        !isDeepStrictEqual(operation, verifiedOperation)
      )
        return failure('CAPABILITY_OPERATION_BINDING_CONFLICT');
      const record = await find(canonical);
      if (!record) return failure('CAPABILITY_WORK_LINEAGE_MIGRATION_REQUIRED');
      if (!sameWork(record, canonical, authorityRef))
        return failure('CAPABILITY_WORK_SCOPE_CONFLICT');
      if (!record.runs.some((run) => run.runId === runId))
        return failure('CAPABILITY_WORK_BINDING_UNAVAILABLE');
      if (!record.operations) return failure('CAPABILITY_WORK_LINEAGE_MIGRATION_REQUIRED');
      const entry = { binding: operation, authorityRef: operationAuthorityRef };
      const existing = record.operations.find(
        (candidate) =>
          candidate.binding.operationId === operation.operationId ||
          candidate.binding.stepReferenceId === operation.stepReferenceId ||
          candidate.authorityRef === operationAuthorityRef,
      );
      if (existing)
        return isDeepStrictEqual(existing, entry)
          ? {
              ok: true,
              value: {
                operation,
                authorityRef: operationAuthorityRef,
                ledgerVersion: record.ledgerVersion,
              },
            }
          : failure('CAPABILITY_OPERATION_BINDING_CONFLICT');
      if (
        (operation.descriptor.executionRole !== 'normal' &&
          record.operations.filter((entry) => entry.binding.descriptor.executionRole !== 'normal')
            .length >= (record.cleanupReservation ?? cleanupReserve)) ||
        (operation.descriptor.executionRole === 'normal' &&
          record.operations.filter((entry) => entry.binding.descriptor.executionRole === 'normal')
            .length >= maxOperations) ||
        record.ledgerVersion >= Number.MAX_SAFE_INTEGER ||
        !fits({
          ...record,
          operations: [...record.operations, entry],
          ledgerVersion: record.ledgerVersion + 1,
        })
      )
        return failure('CAPABILITY_WORK_CAPACITY_EXCEEDED');
      assertWritable(canonical);
      const updated = await collection().findOneAndUpdate(
        {
          _id: record._id,
          authorityAnchor: record.authorityAnchor,
          ledgerVersion: record.ledgerVersion,
          'operations.binding.operationId': { $ne: operation.operationId },
          'operations.binding.stepReferenceId': { $ne: operation.stepReferenceId },
          'operations.authorityRef': { $ne: operationAuthorityRef },
        },
        {
          $push: { operations: entry },
          $inc: { ledgerVersion: 1 },
          ...(record.capacityLimitBytes === undefined
            ? {}
            : {
                $set: {
                  capacityLimitBytes: raisedCapacity(record),
                  cleanupReservation: raisedCleanup(record),
                },
              }),
        },
        { returnDocument: 'after', writeConcern: { w: 'majority' } },
      );
      assertContext(canonical);
      if (updated) {
        const saved = validate(updated);
        return {
          ok: true,
          value: {
            operation,
            authorityRef: operationAuthorityRef,
            ledgerVersion: saved.ledgerVersion,
          },
        };
      }
      const current = await find(canonical);
      if (current && sameWork(current, canonical, authorityRef)) {
        const saved = current.operations?.find((candidate) => isDeepStrictEqual(candidate, entry));
        if (saved)
          return {
            ok: true,
            value: {
              operation,
              authorityRef: operationAuthorityRef,
              ledgerVersion: current.ledgerVersion,
            },
          };
      }
      return failure('CAPABILITY_WORK_VERSION_CONFLICT');
    },
    async beginRecovery(input, requestedOperation) {
      const operation = capabilityExecutionOperationBindingSchema.parse(requestedOperation);
      const bound = await authorize(input);
      if (!bound.ok) return bound;
      const { scope, canonical, authorityRef } = bound.value;
      const record = await find(canonical);
      if (!record || !executable(record))
        return failure('CAPABILITY_WORK_LINEAGE_MIGRATION_REQUIRED');
      if (!sameWork(record, canonical, authorityRef))
        return failure('CAPABILITY_WORK_SCOPE_CONFLICT');
      if (operation.descriptor.executionRole === 'normal')
        return failure('CAPABILITY_DISPATCH_DENIED');
      const resolved = await resolveOperation(structuredClone({ scope, operation }));
      assertContext(scope);
      if (!resolved.ok) return resolved;
      const entry = {
        binding: capabilityExecutionOperationBindingSchema.parse(resolved.value.operation),
        authorityRef: identity.parse(resolved.value.authorityRef),
      };
      if (
        !isDeepStrictEqual(capabilityExecutionWorkScopeSchema.parse(resolved.value.scope), scope) ||
        !isDeepStrictEqual(entry.binding, operation)
      )
        return failure('CAPABILITY_OPERATION_BINDING_CONFLICT');
      if (!(await registration(scope, operation))) return failure('CAPABILITY_NOT_REGISTERED');
      const prior = record.operations.find(
        (candidate) =>
          candidate.binding.operationId === operation.operationId ||
          candidate.binding.stepReferenceId === operation.stepReferenceId ||
          candidate.authorityRef === entry.authorityRef,
      );
      if (prior && !isDeepStrictEqual(prior, entry))
        return failure('CAPABILITY_OPERATION_BINDING_CONFLICT');
      const existingRun = record.runs.some((run) => run.runId === scope.runId);
      if (prior && existingRun) return { ok: true, value: snapshot(record) };
      if (
        (!prior &&
          record.operations.filter((entry) => entry.binding.descriptor.executionRole !== 'normal')
            .length >= record.cleanupReservation) ||
        (!existingRun &&
          record.runs.filter((run) => run.recoveryOperationId !== undefined).length >=
            record.cleanupReservation)
      )
        return failure('CAPABILITY_WORK_CAPACITY_EXCEEDED');
      const saved = await save(
        record,
        {
          ...record,
          operations: prior ? record.operations : [...record.operations, entry],
          runs: existingRun
            ? record.runs
            : [...record.runs, { runId: scope.runId, recoveryOperationId: operation.operationId }],
        },
        { capacity: 'reserved', origin: 'new' },
      );
      return saved.ok ? { ok: true, value: snapshot(saved.value) } : saved;
    },
    async admit(input, requested) {
      const admission = admissionSchema.parse(requested);
      const loaded = await load(input);
      if (!loaded.ok) return loaded;
      const { scope, record } = loaded.value;
      assertWritable(scope);
      const operation = record.operations.find(
        (entry) => entry.binding.operationId === admission.operationId,
      );
      if (!operation) return failure('CAPABILITY_WORK_BINDING_UNAVAILABLE');
      const verified = await verifyOperation(scope, operation);
      if (!verified.ok) return verified;
      const current = await registration(scope, operation.binding);
      if (!current) return failure('CAPABILITY_NOT_REGISTERED');
      const existing = record.attempts.find(
        (entry) =>
          entry.requestId === admission.requestId && entry.toolCallId === admission.toolCallId,
      );
      if (existing)
        return existing.runId === scope.runId &&
          existing.operationId === admission.operationId &&
          existing.argumentsDigest === admission.argumentsDigest
          ? { ok: true, value: structuredClone(existing) }
          : failure('CAPABILITY_WORK_ATTEMPT_CONFLICT');
      const descriptor = operation.binding.descriptor;
      const normalEffect = descriptor.executionRole === 'normal' && descriptor.effect !== 'read';
      if (
        normalEffect &&
        record.runs.some(
          (run) => run.runId === scope.runId && run.recoveryOperationId !== undefined,
        )
      )
        return failure('CAPABILITY_WORK_BINDING_UNAVAILABLE');
      if (normalEffect) {
        const blocker = blocked(record, scope.runId);
        if (blocker) return failure(blocker);
      }
      if (
        descriptor.effect !== 'read' &&
        record.attempts.some((entry) => entry.operationId === admission.operationId)
      )
        return failure('CAPABILITY_WORK_ATTEMPT_CONFLICT');
      const normalCount = record.attempts.filter((attempt) =>
        record.operations.some(
          (entry) =>
            entry.binding.operationId === attempt.operationId &&
            entry.binding.descriptor.executionRole === 'normal',
        ),
      ).length;
      if (
        (descriptor.executionRole !== 'normal' &&
          record.attempts.length - normalCount >= record.cleanupReservation) ||
        (descriptor.executionRole === 'normal' && normalCount >= maxAttempts)
      )
        return failure('CAPABILITY_WORK_CAPACITY_EXCEEDED');
      const attempt: Attempt = {
        ...admission,
        attemptId: randomUUID(),
        runId: scope.runId,
        registrationVersion: current.version,
        dispatched: false,
        rawCompletion: { state: 'pending' },
      };
      const saved = await save(
        record,
        { ...record, attempts: [...record.attempts, attempt] },
        { capacity: descriptor.executionRole !== 'normal' ? 'reserved' : 'current', origin: 'new' },
      );
      return saved.ok ? { ok: true, value: structuredClone(attempt) } : saved;
    },
    async markDispatched(input, inputId) {
      const attemptId = identity.parse(inputId);
      const loaded = await load(input);
      if (!loaded.ok) return loaded;
      const { scope, record } = loaded.value;
      const attempt = record.attempts.find(
        (entry) => entry.attemptId === attemptId && entry.runId === scope.runId,
      );
      if (
        !attempt ||
        attempt.dispatched ||
        attempt.receipt ||
        attempt.rawCompletion.state === 'complete'
      )
        return failure('CAPABILITY_EXECUTION_FENCE_LOST');
      const context = contextFor(scope, record, attempt);
      const descriptor = context.operation.descriptor;
      if (descriptor.executionRole === 'normal' && descriptor.effect !== 'read') {
        const blocker = blocked(
          { ...record, attempts: record.attempts.filter((entry) => entry.attemptId !== attemptId) },
          scope.runId,
        );
        if (blocker) return failure(blocker);
        if (
          record.runs.some(
            (run) => run.runId === scope.runId && run.recoveryOperationId !== undefined,
          )
        )
          return failure('CAPABILITY_WORK_BINDING_UNAVAILABLE');
      }
      const current = await registration(scope, context.operation);
      if (!current || current.version !== attempt.registrationVersion)
        return failure('CAPABILITY_NOT_REGISTERED');
      const authorized = await authorizeDispatch(structuredClone(context));
      assertContext(scope);
      if (!authorized.ok) return authorized;
      const proof = dispatchProofSchema.parse(authorized.value);
      if (
        !isDeepStrictEqual(proof.scope, scope) ||
        !isDeepStrictEqual(proof.operation, context.operation) ||
        proof.attemptId !== attemptId ||
        proof.argumentsDigest !== attempt.argumentsDigest ||
        proof.authorityRef !== context.authorityRef
      )
        return failure('CAPABILITY_DISPATCH_DENIED');
      assertWritable(scope);
      // Same canonical registration CAS as the existing authority: disable/replacement before
      // this point wins. A later policy change cannot revoke this already-reserved dispatch.
      const reserved = await registrations().updateOne(
        {
          _id: current._id,
          tenantId: scope.tenantId,
          enabled: true,
          version: attempt.registrationVersion,
          descriptor: current.descriptor,
          $or: [
            { dispatchFence: { $exists: false } },
            { dispatchFence: { $lt: Number.MAX_SAFE_INTEGER } },
          ],
        },
        { $inc: { dispatchFence: 1 } },
        { writeConcern: { w: 'majority' } },
      );
      assertContext(scope);
      if (reserved.modifiedCount !== 1) return failure('CAPABILITY_EXECUTION_FENCE_LOST');
      const saved = await save(
        record,
        {
          ...record,
          attempts: record.attempts.map((entry) =>
            entry.attemptId === attemptId
              ? { ...entry, dispatched: true, dispatchAuthorizationRef: proof.authorizationRef }
              : entry,
          ),
        },
        {
          capacity: descriptor.executionRole !== 'normal' ? 'reserved' : 'current',
          origin: 'new',
          guard: {
            attempts: {
              $elemMatch: {
                attemptId,
                runId: attempt.runId,
                requestId: attempt.requestId,
                toolCallId: attempt.toolCallId,
                operationId: attempt.operationId,
                argumentsDigest: attempt.argumentsDigest,
                dispatched: false,
                receipt: { $exists: false },
                'rawCompletion.state': 'pending',
              },
            },
            ...(descriptor.executionRole === 'normal' && descriptor.effect !== 'read'
              ? { revokedRunIds: { $ne: scope.runId } }
              : {}),
          },
        },
      );
      // Never turn a readback of an acknowledged/lost-ack attempt into another provider permit.
      return saved.ok
        ? { ok: true, value: { attemptId, authorizationRef: proof.authorizationRef } }
        : saved;
    },
    async complete(input, inputId, inputRef) {
      const evidenceRef = identity.parse(inputRef);
      const loaded = await origin(input, inputId);
      if (!loaded.ok) return loaded;
      const { scope, record, attempt } = loaded.value;
      if (attempt.receipt)
        return attempt.outcomeEvidenceRef === evidenceRef
          ? { ok: true, value: structuredClone(attempt.receipt) }
          : failure('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');
      const context = contextFor(scope, record, attempt);
      const resolved = await resolveOutcome({ ...structuredClone(context), evidenceRef });
      assertContext(scope);
      if (!resolved.ok) return resolved;
      const proof = validateOutcomeProofBinding(context, evidenceRef, resolved.value);
      if (!proof) return failure('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');
      if (
        proof.disposition.effect !== 'none' &&
        (!attempt.dispatched || context.operation.descriptor.effect === 'read')
      )
        return failure('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');
      const receipt = capabilityExecutionWorkReceiptSchema.parse({
        schemaVersion: 1,
        attemptId: attempt.attemptId,
        runId: attempt.runId,
        requestId: attempt.requestId,
        toolCallId: attempt.toolCallId,
        operationId: attempt.operationId,
        capabilityId: context.operation.descriptor.capabilityId,
        capabilityRevision: context.operation.descriptor.revision,
        operation: context.operation.descriptor.operation,
        disposition: proof.disposition,
        lineage: {
          work: record.scope.work,
          operation: context.operation,
          ledgerVersion: record.ledgerVersion + 1,
        },
      });
      const saved = await save(
        record,
        {
          ...record,
          attempts: record.attempts.map((entry) =>
            entry.attemptId === attempt.attemptId
              ? { ...entry, receipt, outcomeEvidenceRef: evidenceRef }
              : entry,
          ),
        },
        { capacity: 'reserved', origin: 'completion' },
      );
      return saved.ok ? { ok: true, value: receipt } : saved;
    },
    async completeRaw(input, inputId, inputRef) {
      const evidenceRef = identity.parse(inputRef);
      const loaded = await origin(input, inputId);
      if (!loaded.ok) return loaded;
      const { scope, record, attempt } = loaded.value;
      if (attempt.rawCompletion.state === 'complete')
        return attempt.rawCompletion.evidenceRef === evidenceRef
          ? { ok: true, value: structuredClone(attempt.rawCompletion) }
          : failure('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');
      const context = contextFor(scope, record, attempt);
      const resolved = await resolveRawCompletion({ ...structuredClone(context), evidenceRef });
      assertContext(scope);
      if (!resolved.ok) return resolved;
      const proof = validateRawProofBinding(context, evidenceRef, resolved.value);
      if (!proof) return failure('CAPABILITY_EXECUTION_DISPOSITION_CONFLICT');
      const rawCompletion: CapabilityExecutionRawCompletion = { state: 'complete', evidenceRef };
      const saved = await save(
        record,
        {
          ...record,
          attempts: record.attempts.map((entry) =>
            entry.attemptId === attempt.attemptId ? { ...entry, rawCompletion } : entry,
          ),
        },
        { capacity: 'reserved', origin: 'completion' },
      );
      return saved.ok ? { ok: true, value: rawCompletion } : saved;
    },
    async readAttempt(input, inputId) {
      const attemptId = identity.parse(inputId);
      const loaded = await load(input);
      if (!loaded.ok) return loaded;
      const attempt = loaded.value.record.attempts.find((entry) => entry.attemptId === attemptId);
      return { ok: true, value: attempt ? structuredClone(attempt) : null };
    },
    async readBarrier(input) {
      const loaded = await load(input);
      if (!loaded.ok) return loaded;
      const code = blocked(loaded.value.record, loaded.value.scope.runId);
      return { ok: true, value: code ? { status: 'blocked', code } : { status: 'open' } };
    },
    async revokeRun(input) {
      const loaded = await load(input);
      if (!loaded.ok) return loaded;
      const { scope, record } = loaded.value;
      if (record.revokedRunIds.includes(scope.runId)) return { ok: true, value: snapshot(record) };
      const saved = await save(
        record,
        { ...record, revokedRunIds: [...record.revokedRunIds, scope.runId] },
        { capacity: 'reserved', origin: 'completion' },
      );
      return saved.ok ? { ok: true, value: snapshot(saved.value) } : saved;
    },
  };
}
