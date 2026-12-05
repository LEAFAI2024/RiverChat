import { z } from 'zod';
import {
  capabilityExecutionScopeSchema,
  capabilityExecutionReceiptSchema,
  capabilityExecutionDescriptorSchema,
} from './capabilityExecution';

const identity = capabilityExecutionScopeSchema.shape.tenantId;
const version = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const digest = z
  .string()
  .length(64)
  .regex(/^[a-f0-9]{64}$/);

/** Stable original instruction authority, not a tool alias, run ID or inferred argument digest. */
export const capabilityExecutionWorkBindingSchema = z
  .object({
    reference: z.object({ sourceRef: identity, referenceId: identity }).strict(),
    revision: identity,
  })
  .strict();

export const capabilityExecutionWorkScopeSchema = capabilityExecutionScopeSchema
  .extend({ work: capabilityExecutionWorkBindingSchema })
  .strict();

/** Only canonical execution metadata is retained in the work ledger. */
export const capabilityExecutionIdentitySchema = capabilityExecutionDescriptorSchema.omit({
  description: true,
  inputSchema: true,
  outputSchema: true,
  usage: true,
});

const nativeIdempotencySchema = z
  .object({ kind: z.literal('idempotent'), referenceId: identity })
  .strict();
export const capabilityExecutionNativeRetrySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('unsupported') }).strict(),
  nativeIdempotencySchema,
]);

export const capabilityExecutionOperationBindingSchema = z
  .object({
    operationId: identity,
    /** Persistent original-authority step; one work can have several operations of the same kind. */
    stepReferenceId: identity,
    /** The server-verified Agent bound to this step; omitted only for internal cleanup/reconcile. */
    executingAgentId: identity.optional(),
    descriptor: capabilityExecutionIdentitySchema,
    nativeRetry: capabilityExecutionNativeRetrySchema,
  })
  .strict();
/** WorkSession calls require an explicit Agent even though internal cleanup bindings may omit one. */
export const capabilityExecutionAgentOperationBindingSchema =
  capabilityExecutionOperationBindingSchema.extend({ executingAgentId: identity });

/** Provider acceptance and actual handler completion are separate facts. */
export const capabilityExecutionRawCompletionSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('pending') }).strict(),
  z.object({ state: z.literal('complete'), evidenceRef: identity }).strict(),
]);

export const capabilityExecutionResolutionInputSchema = z
  .object({
    operationId: identity,
    previousAttemptId: identity,
    expectedLedgerVersion: version,
    evidenceRef: identity,
  })
  .strict();

/** Shape of a server verifier's result. Parsing it does not authenticate the evidence. */
export const capabilityExecutionResolutionEvidenceSchema = z
  .object({
    operationId: identity,
    previousAttemptId: identity,
    outcome: z.enum(['verified_accepted', 'verified_no_effect', 'still_unknown']),
    nativeEvidenceRef: identity,
    rawCompletion: capabilityExecutionRawCompletionSchema,
  })
  .strict();

export const capabilityExecutionResolutionSchema = z
  .object({
    resolutionId: identity,
    work: capabilityExecutionWorkBindingSchema,
    operation: capabilityExecutionOperationBindingSchema,
    targetAttemptId: identity,
    ledgerVersion: version,
    evidence: capabilityExecutionResolutionEvidenceSchema,
  })
  .strict()
  .superRefine((record, context) => {
    if (record.evidence.operationId !== record.operation.operationId)
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['evidence', 'operationId'],
        message: 'Resolution operation does not match its target',
      });
    if (record.evidence.previousAttemptId !== record.targetAttemptId)
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['evidence', 'previousAttemptId'],
        message: 'Resolution attempt does not match its target',
      });
  });

/** Request for an explicitly authorized retry, never a caller's claimed no-effect disposition. */
export const capabilityExecutionResolvedRetryInputSchema = z
  .object({
    operationId: identity,
    previousAttemptId: identity,
    resolutionId: identity,
    expectedLedgerVersion: version,
    retryAuthorizationRef: identity,
    requestId: identity,
    toolCallId: identity,
    argumentsDigest: digest,
  })
  .strict();

/** Persist once. An acknowledgement replay refers to this decision without issuing a new permit. */
export const capabilityExecutionResolvedRetryDecisionSchema = z
  .object({
    scope: capabilityExecutionWorkScopeSchema,
    operation: capabilityExecutionOperationBindingSchema.extend({
      nativeRetry: nativeIdempotencySchema,
    }),
    previousAttemptId: identity,
    resolutionId: identity,
    retryAuthorizationRef: identity,
    argumentsDigest: digest,
    attemptId: identity,
    requestId: identity,
    toolCallId: identity,
    ledgerVersion: version,
  })
  .strict()
  .refine((decision) => decision.attemptId !== decision.previousAttemptId, {
    path: ['attemptId'],
    message: 'A retry decision must retain a distinct successor attempt',
  });

/** Original terminal receipt remains immutable; subsequent resolution is a separate record. */
export const capabilityExecutionWorkReceiptSchema = capabilityExecutionReceiptSchema
  .extend({
    schemaVersion: z.literal(1),
    lineage: z
      .object({
        work: capabilityExecutionWorkBindingSchema,
        operation: capabilityExecutionOperationBindingSchema,
        ledgerVersion: version,
      })
      .strict(),
  })
  .strict()
  .superRefine((receipt, context) => {
    const operation = receipt.lineage.operation;
    if (
      receipt.operationId !== operation.operationId ||
      receipt.capabilityId !== operation.descriptor.capabilityId ||
      receipt.capabilityRevision !== operation.descriptor.revision ||
      receipt.operation !== operation.descriptor.operation
    )
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['lineage', 'operation'],
        message: 'Receipt does not match its canonical operation',
      });
  });

export type CapabilityExecutionIdentity = z.infer<typeof capabilityExecutionIdentitySchema>;
export type CapabilityExecutionWorkBinding = z.infer<typeof capabilityExecutionWorkBindingSchema>;
export type CapabilityExecutionWorkScope = z.infer<typeof capabilityExecutionWorkScopeSchema>;
export type CapabilityExecutionNativeRetry = z.infer<typeof capabilityExecutionNativeRetrySchema>;
export type CapabilityExecutionOperationBinding = z.infer<
  typeof capabilityExecutionOperationBindingSchema
>;
export type CapabilityExecutionRawCompletion = z.infer<
  typeof capabilityExecutionRawCompletionSchema
>;
export type CapabilityExecutionResolutionInput = z.infer<
  typeof capabilityExecutionResolutionInputSchema
>;
export type CapabilityExecutionResolutionEvidence = z.infer<
  typeof capabilityExecutionResolutionEvidenceSchema
>;
export type CapabilityExecutionResolution = z.infer<typeof capabilityExecutionResolutionSchema>;
export type CapabilityExecutionResolvedRetryInput = z.infer<
  typeof capabilityExecutionResolvedRetryInputSchema
>;
export type CapabilityExecutionResolvedRetryDecision = z.infer<
  typeof capabilityExecutionResolvedRetryDecisionSchema
>;
export type CapabilityExecutionWorkReceipt = z.infer<typeof capabilityExecutionWorkReceiptSchema>;
