import { z } from 'zod';

export const actionLogActorSchema = z.enum(['human', 'ai', 'system']);
export const actionLogEventTypeSchema = z.enum([
  'instruction',
  'action_planned',
  'action_started',
  'action_retry',
  'action_cancelled',
  'action_blocked',
  'action_completed',
  'action_failed',
  'action_unconfirmed',
  'approval_recorded',
  'report_recorded',
]);
export const actionLogStatusSchema = z.enum([
  'received',
  'planned',
  'running',
  'retrying',
  'cancelled',
  'awaiting_approval',
  'blocked',
  'completed',
  'failed',
  'unconfirmed',
  'reported',
]);
export const actionPolicyScopeTypeSchema = z.enum(['group', 'role', 'project']);
export const actionLogItemSchema = z
  .object({
    eventId: z.string().min(1),
    actionId: z.string().min(1),
    instructionId: z.string().min(1),
    sourceKind: z.enum(['message', 'whatsapp_request']),
    contentOrigin: z.enum([
      'persisted_user_message',
      'manual_request',
      'human_edited_ai_draft',
      'ai_draft',
    ]),
    conversationId: z.string().min(1).optional(),
    instructionMessageId: z.string().min(1).optional(),
    accountId: z.string().min(1).optional(),
    clientRequestId: z.string().min(1).optional(),
    attempt: z.number().int().nonnegative(),
    reportedOutcome: z
      .enum(['completed', 'failed', 'blocked', 'cancelled', 'unconfirmed'])
      .optional(),
    eventType: actionLogEventTypeSchema,
    actor: actionLogActorSchema,
    actorId: z.string().min(1),
    content: z.string().optional(),
    toolName: z.string().max(256).optional(),
    sourceReference: z.string().min(1).max(512),
    groupId: z.string().min(1).max(256).optional(),
    roleId: z.string().min(1).max(128).optional(),
    roleIds: z.array(z.string().min(1).max(128)).max(64).optional(),
    projectId: z.string().min(1).max(256).optional(),
    relatedObject: z
      .object({ type: z.string().min(1).max(64), id: z.string().min(1).max(256) })
      .strict()
      .optional(),
    status: actionLogStatusSchema,
    crs: z
      .object({
        score: z.number().int().safe().optional(),
        threshold: z.number().int().safe().optional(),
        decision: z.enum(['auto_execute', 'requires_approval', 'blocked', 'unscorable']),
        reasonCode: z.string().min(1).max(128),
        policyVersions: z
          .array(
            z
              .object({
                scopeType: actionPolicyScopeTypeSchema,
                scopeId: z.string().min(1).max(256),
                version: z.number().int().positive(),
              })
              .strict(),
          )
          .max(64),
        breakdown: z
          .object({
            risk: z.number().int().safe(),
            urgency: z.number().int().safe(),
            importance: z.number().int().safe(),
            sensitivity: z.number().int().safe(),
            financialLevel: z.number().int().min(0).max(5),
            exposure: z.number().int().safe(),
            contact: z.number().int().safe(),
            amount: z.enum(['A0', 'A1', 'A2']),
            delayImpact: z.number().int().safe(),
            legalReputation: z.number().int().safe(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    approvalStatus: z.enum(['not_required', 'awaiting', 'approved', 'rejected']).optional(),
    executionEvidence: z.string().max(2000).optional(),
    reportingStatus: z.enum(['pending', 'reported', 'failed']).optional(),
    createdAt: z.string().datetime({ offset: true }),
  })
  .strict()
  .superRefine((event, context) => {
    const invalid = (path: string, message: string) =>
      context.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
    if (event.sourceKind === 'message') {
      if (
        !event.conversationId ||
        !event.instructionMessageId ||
        event.instructionId !== event.instructionMessageId
      )
        invalid(
          'instructionMessageId',
          'A message source requires its persisted conversation and instruction message IDs',
        );
      if (event.accountId !== undefined || event.clientRequestId !== undefined)
        invalid('sourceKind', 'Message and request source scopes cannot be mixed');
    } else {
      if (
        !event.accountId ||
        !event.clientRequestId ||
        event.instructionId !== event.clientRequestId
      )
        invalid(
          'clientRequestId',
          'A WhatsApp request requires its durable account and client request IDs',
        );
      if (
        event.conversationId !== undefined ||
        event.instructionMessageId !== undefined ||
        event.contentOrigin === 'persisted_user_message'
      )
        invalid('sourceKind', 'A manual request must not claim a persisted conversation source');
    }
    if (event.eventType === 'instruction') {
      if (!event.content || !event.content.trim())
        invalid('content', 'The exact instruction text is required');
      if (event.actor !== 'human' || event.attempt !== 0 || event.status !== 'received')
        invalid('eventType', 'An instruction records its authenticated requester before execution');
      if (event.sourceKind === 'message' && event.contentOrigin !== 'persisted_user_message')
        invalid('contentOrigin', 'A human instruction must come from its persisted user message');
    }
    const statuses = {
      action_planned: ['planned', 'awaiting_approval'],
      action_started: ['running'],
      action_retry: ['retrying'],
      action_completed: ['completed'],
      action_failed: ['failed'],
      action_blocked: ['blocked', 'awaiting_approval'],
      action_cancelled: ['cancelled'],
      action_unconfirmed: ['unconfirmed'],
      report_recorded: ['reported'],
    };
    if (
      event.eventType in statuses &&
      !statuses[event.eventType as keyof typeof statuses].includes(event.status)
    )
      invalid('status', 'The status must match the recorded event');
    if (event.eventType.startsWith('action_') && event.attempt < 1)
      invalid('attempt', 'An action requires its actual attempt number');
    if (event.eventType === 'action_retry' && event.attempt < 2)
      invalid('attempt', 'A retry must identify a later attempt');
    if (event.eventType === 'action_completed' && !event.executionEvidence?.trim())
      invalid('executionEvidence', 'A completed action requires execution evidence');
    if (
      event.eventType === 'report_recorded' &&
      (!event.reportedOutcome || !['reported', 'failed'].includes(event.reportingStatus ?? ''))
    )
      invalid(
        'reportingStatus',
        'Reporting must identify the terminal outcome independently of approval',
      );
  });

export const actionLogPageSchema = z
  .object({ items: z.array(actionLogItemSchema), nextCursor: z.string().min(1).optional() })
  .strict();

export const actionPolicyInputSchema = z
  .object({
    scopeType: actionPolicyScopeTypeSchema,
    scopeId: z.string().trim().min(1).max(256),
    automaticExecutionEnabled: z.boolean(),
    humanReviewThreshold: z.number().int().safe().nonnegative(),
    financialWeight: z.number().int().safe().nonnegative(),
    factorWeights: z
      .object({
        risk: z.number().int().safe().nonnegative(),
        urgency: z.number().int().safe().nonnegative(),
        importance: z.number().int().safe().nonnegative(),
        sensitivity: z.number().int().safe().nonnegative(),
        exposure: z.number().int().safe().nonnegative(),
        contact: z.number().int().safe().nonnegative(),
        delayImpact: z.number().int().safe().nonnegative(),
        legalReputation: z.number().int().safe().nonnegative(),
      })
      .strict(),
    amountPoints: z
      .object({
        A0: z.number().int().safe().nonnegative(),
        A1: z.number().int().safe().nonnegative(),
        A2: z.number().int().safe().nonnegative(),
      })
      .strict(),
    mandatoryApproval: z.boolean(),
    mandatoryReporting: z.literal(true),
  })
  .strict();

export const actionPolicySchema = actionPolicyInputSchema
  .extend({
    version: z.number().int().positive(),
    updatedBy: z.string().min(1),
    updatedAt: z.string().datetime({ offset: true }),
  })
  .strict();
export const actionPoliciesSchema = z.array(actionPolicySchema);

const outboundDecisionSchema = z.enum([
  'auto_execute',
  'requires_approval',
  'blocked',
  'unscorable',
]);
const outboundAvailabilitySchema = z.enum(['available', 'unavailable']);
const outboundAssessmentSchema = z
  .object({
    decision: outboundDecisionSchema,
    reasonCode: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[A-Z][A-Z0-9_]*$/),
    scopeTypes: z.array(actionPolicyScopeTypeSchema).max(3).optional(),
    score: z.number().int().nonnegative().safe().optional(),
    threshold: z.number().int().nonnegative().safe().optional(),
  })
  .strict();
const safeRelativeOutboundLinkSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine((value) => {
    if (
      !value.startsWith('/') ||
      value.startsWith('//') ||
      value.includes('\\') ||
      [...value].some(
        (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      )
    )
      return false;
    try {
      return new URL(value, 'https://local.invalid').origin === 'https://local.invalid';
    } catch {
      return false;
    }
  });

export const whatsappOutboundPresentationSchema = z
  .object({
    status: z.enum(['awaiting_approval', 'sent', 'uncertain', 'failed']),
    scoreAvailability: outboundAvailabilitySchema,
    thresholdAvailability: outboundAvailabilitySchema,
    linkAvailability: outboundAvailabilitySchema,
    assessment: outboundAssessmentSchema.optional(),
    draftLink: safeRelativeOutboundLinkSchema.optional(),
    sentLink: safeRelativeOutboundLinkSchema.optional(),
    uncertainLink: safeRelativeOutboundLinkSchema.optional(),
    code: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[A-Z][A-Z0-9_]*$/)
      .optional(),
  })
  .strict();
export type WhatsAppOutboundPresentation = z.infer<typeof whatsappOutboundPresentationSchema>;

const whatsappOutboundReviewPrefix = 'LEAF_WHATSAPP_CRS_V1:';

/** Carries only validated, server-authored CRS/status metadata through the native review reason. */
export function serializeWhatsAppOutboundPresentation(value: unknown): string | undefined {
  const parsed = whatsappOutboundPresentationSchema.safeParse(value);
  return parsed.success
    ? `${whatsappOutboundReviewPrefix}${JSON.stringify(parsed.data)}`
    : undefined;
}

/** Parses the server-authored metadata on a native WhatsApp approval request. */
export function parseWhatsAppOutboundPresentation(
  value: unknown,
): WhatsAppOutboundPresentation | undefined {
  if (
    typeof value !== 'string' ||
    !value.startsWith(whatsappOutboundReviewPrefix) ||
    value.length > 8192
  )
    return undefined;
  try {
    const parsed: unknown = JSON.parse(value.slice(whatsappOutboundReviewPrefix.length));
    const result = whatsappOutboundPresentationSchema.safeParse(parsed);
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

/** Validates the structured outbound status returned by the WhatsApp send tool. */
export function parseWhatsAppOutboundResult(
  value: unknown,
): WhatsAppOutboundPresentation | undefined {
  const parsed = whatsappOutboundPresentationSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export type ActionLogItem = z.infer<typeof actionLogItemSchema>;
export type ActionLogPage = z.infer<typeof actionLogPageSchema>;
export type ActionPolicyScopeType = z.infer<typeof actionPolicyScopeTypeSchema>;
export type ActionPolicyInput = z.infer<typeof actionPolicyInputSchema>;
export type ActionPolicy = z.infer<typeof actionPolicySchema>;

export interface ActionGovernanceScope {
  tenantId: string;
}
export interface ActionPolicyScope {
  scopeType: ActionPolicyScopeType;
  scopeId: string;
}
export interface ActionPolicyHistoryItem {
  previous: ActionPolicyInput | null;
  current: ActionPolicy;
}

/** The caller supplies a verified tenant/owner scope; never bind these from request body. */
export interface ActionGovernanceMethods {
  appendActionLogEvent(
    params: ActionGovernanceScope & { userId: string; event: ActionLogItem },
  ): Promise<ActionLogItem>;
  listActionLogEvents(
    params: ActionGovernanceScope & {
      userId: string;
      groupId?: string;
      projectId?: string;
      actionId?: string;
      cursor?: string;
      limit?: number;
      authorizedProjectIds?: readonly string[];
    },
  ): Promise<ActionLogPage>;
  listActionPolicies(params: ActionGovernanceScope): Promise<ActionPolicy[]>;
  getActionPoliciesForScopes(
    params: ActionGovernanceScope & { scopes: ActionPolicyScope[] },
  ): Promise<ActionPolicy[]>;
  saveActionPolicy(
    params: ActionGovernanceScope & {
      input: ActionPolicyInput;
      expectedVersion: number;
      updatedBy: string;
    },
  ): Promise<ActionPolicy>;
  listActionPolicyVersions(
    params: ActionGovernanceScope & ActionPolicyScope,
  ): Promise<ActionPolicyHistoryItem[]>;
}

export interface OwnedActionSourceInput {
  tenantId: string;
  userId: string;
  conversationId: string;
  assistantMessageId: string;
  maxChainLength: number;
}
export type OwnedActionSourceResult =
  | {
      ok: true;
      assistant: { messageId: string; text: string; parentMessageId: string; createdAt: string };
      instruction: { messageId: string; text: string; createdAt: string };
      chainMessageIds: string[];
    }
  | {
      ok: false;
      error: { code: 'SOURCE_NOT_FOUND' | 'SOURCE_INCOMPLETE' | 'SOURCE_CHAIN_INVALID' };
    };
export interface OwnedActionSourceReader {
  resolveOwnedActionSource(params: OwnedActionSourceInput): Promise<OwnedActionSourceResult>;
}

export interface OwnedUserInstructionInput {
  tenantId: string;
  userId: string;
  conversationId: string;
  instructionMessageId: string;
}
export type OwnedUserInstructionResult =
  | { ok: true; instruction: { messageId: string; text: string; createdAt: string } }
  | {
      ok: false;
      error: { code: 'SOURCE_NOT_FOUND' | 'SOURCE_INCOMPLETE' | 'SOURCE_CHAIN_INVALID' };
    };
export interface OwnedUserInstructionReader {
  resolveOwnedUserInstruction(
    params: OwnedUserInstructionInput,
  ): Promise<OwnedUserInstructionResult>;
}
