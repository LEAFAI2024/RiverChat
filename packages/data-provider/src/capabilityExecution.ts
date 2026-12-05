import { z } from 'zod';

const identity = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value.trim() === value && !/\p{Cc}/u.test(value));
const code = z
  .string()
  .max(128)
  .regex(/^[A-Z][A-Z0-9_]{0,127}$/)
  .refine((value) => !/\p{Cc}/u.test(value));

/** Registered server metadata, never a model-supplied execution policy. */
export const capabilityExecutionDescriptorSchema = z
  .object({
    capabilityId: identity,
    revision: identity,
    operation: identity,
    effect: z.enum(['read', 'write', 'session']),
    executionRole: z.enum(['normal', 'reconcile', 'cleanup']),
    sourceKind: z.enum(['mcp', 'api', 'local']),
    sourceRef: identity,
    sourceRevision: identity,
    toolName: identity,
    description: z.string().min(1).max(10_000),
    inputSchema: z.record(z.unknown()),
    outputSchema: z.record(z.unknown()).optional(),
    /** Present only when the source declares usage guidance; never synthesized from tool names. */
    usage: z
      .object({
        whenToUse: z.string().min(1).max(4_096),
        whenNotToUse: z.string().min(1).max(4_096),
      })
      .strict()
      .optional(),
  })
  .strict();

/** Accepted means provider acceptance, not recipient delivery or verified session cleanup. */
export const capabilityExecutionDispositionSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('succeeded'),
      effect: z.enum(['none', 'accepted']),
      retry: z.literal('never'),
    })
    .strict(),
  z
    .object({
      status: z.literal('rejected'),
      effect: z.literal('none'),
      retry: z.literal('after_correction'),
      code,
    })
    .strict(),
  z
    .object({
      status: z.literal('approval_required'),
      effect: z.literal('none'),
      retry: z.literal('after_approval'),
      code,
    })
    .strict(),
  z
    .object({
      status: z.literal('retryable'),
      effect: z.literal('none'),
      retry: z.literal('same_operation'),
      code,
    })
    .strict(),
  z
    .object({
      status: z.literal('failed'),
      effect: z.literal('none'),
      retry: z.literal('never'),
      code,
    })
    .strict(),
  z
    .object({
      status: z.literal('uncertain'),
      effect: z.literal('unknown'),
      retry: z.literal('reconcile_only'),
      code,
    })
    .strict(),
]);

export const capabilityExecutionReceiptSchema = z
  .object({
    attemptId: identity,
    runId: identity,
    requestId: identity,
    toolCallId: identity,
    operationId: identity,
    capabilityId: identity,
    capabilityRevision: identity,
    operation: identity,
    disposition: capabilityExecutionDispositionSchema,
  })
  .strict();

export const capabilityExecutionScopeSchema = z
  .object({
    tenantId: identity,
    userId: identity,
    runId: identity,
    conversationId: identity,
    /** Separately bound; an absent native namespace must not inherit the business tenant. */
    nativeDataScope: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('absent') }).strict(),
      z.object({ kind: z.literal('tenant'), tenantId: identity }).strict(),
    ]),
  })
  .strict();

export type CapabilityExecutionDescriptor = z.infer<typeof capabilityExecutionDescriptorSchema>;
export type CapabilityExecutionDisposition = z.infer<typeof capabilityExecutionDispositionSchema>;
export type CapabilityExecutionReceipt = z.infer<typeof capabilityExecutionReceiptSchema>;
export type CapabilityExecutionScope = z.infer<typeof capabilityExecutionScopeSchema>;

/** DB version is a policy CAS token, independent of capability and source revisions. */
export const capabilityRegistryEntrySchema = z
  .object({
    descriptor: capabilityExecutionDescriptorSchema,
    version: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    enabled: z.boolean(),
    policyChange: z
      .object({
        actorUserId: identity,
        requestId: identity,
        changedAt: z.string().datetime(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const capabilityRegistryKeySchema = z
  .object({ capabilityId: identity, operation: identity })
  .strict();

export const capabilityRegistryEnabledInputSchema = capabilityRegistryKeySchema
  .extend({
    enabled: z.boolean(),
    expectedVersion: z
      .number()
      .int()
      .positive()
      .max(Number.MAX_SAFE_INTEGER - 1),
  })
  .strict();

export const capabilityRegistryListSchema = z
  .object({
    limit: z.number().int().min(1).max(1_000),
    after: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    sourceRef: identity.optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

export const capabilityRegistryConfigSchema = z
  .object({ maxPageSize: z.number().int().min(1).max(1_000).default(50) })
  .strict()
  .default(() => ({ maxPageSize: 50 }));

export type CapabilityRegistryEntry = z.infer<typeof capabilityRegistryEntrySchema>;
export type CapabilityRegistryKey = z.infer<typeof capabilityRegistryKeySchema>;
export type CapabilityRegistryEnabledInput = z.infer<typeof capabilityRegistryEnabledInputSchema>;
export type CapabilityRegistryList = z.infer<typeof capabilityRegistryListSchema>;
export type CapabilityRegistryErrorCode =
  | 'CAPABILITY_REGISTRY_FORBIDDEN'
  | 'CAPABILITY_REGISTRY_INPUT_INVALID'
  | 'CAPABILITY_REGISTRY_NOT_FOUND'
  | 'CAPABILITY_REGISTRY_VERSION_CONFLICT'
  | 'CAPABILITY_REGISTRY_SOURCE_UNAVAILABLE'
  | 'CAPABILITY_REGISTRY_SOURCE_CHANGED';
export type CapabilityRegistryResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: { code: CapabilityRegistryErrorCode } };
export interface CapabilityRegistryPage {
  entries: CapabilityRegistryEntry[];
  /** Opaque ordering cursor; never an authorization or source identity. */
  next: string | null;
}
