import { z } from 'zod';
import type { RequestHandler } from 'express';
import type { HubResolverConfig, VerifyHubResolverToken } from './resolver';
import { hasValidExpiry } from './resolver';

const text = z
  .string()
  .min(1)
  .max(1024)
  .refine((value) => value.trim() === value);
const nullableText = text.nullable();
const projectScope = z.enum(['project', 'individual', 'unscoped']);
const organizationScope = z.enum(['organization', 'individual', 'unscoped']);

type AgentReceiptCapabilityBase = {
  capabilityId: string;
  messageId: string;
  kind: 'connector_persisted' | 'agent_ack';
  tenantId: string;
  recipient: string;
  projectId: string | null;
  projectScope: 'project' | 'individual' | 'unscoped';
  principalId: string;
  principalType: 'agent';
  organizationId: string | null;
  organizationScope: 'organization' | 'individual' | 'unscoped';
  actorType: 'connector' | 'agent';
  actorId: string;
};
export type AgentReceiptCapability =
  | (AgentReceiptCapabilityBase & { ownerId: string })
  | (AgentReceiptCapabilityBase & {
      mode: 'direct';
      agentInstanceId: string;
      agentDefinitionId: string;
      agentRevision: number;
      workloadId: string;
      executionId: string | null;
      executionMode?: 'continue';
      conversationId?: string;
      parentMessageId?: string;
      inputMessageId?: string;
      responseMessageId?: string;
      ownerId: null;
      projectId: null;
      projectScope: 'unscoped';
      organizationId: null;
      organizationScope: 'unscoped';
    });
export type AgentReceiptAuthorityEvidence = {
  schemaVersion: 1;
  source: 'riverchat.social.agent-receipt';
  message: { id: string };
  recipient: {
    tenantId: string;
    address: string;
    principalId: string;
    principalType: 'agent';
    ownerId: string | null;
    projectId: string | null;
    projectScope: 'project' | 'individual' | 'unscoped';
    organizationId: string | null;
    organizationScope: 'organization' | 'individual' | 'unscoped';
  };
  inbox: {
    source: 'social_agent_inbox' | 'agent_trigger_delivery';
    persisted: true;
    connectorReceiptState: 'pending' | 'sent';
  };
  agent: {
    instanceId: string;
    definitionId: string;
    principalId: string;
    ownerId: string | null;
    revision: number;
    state: 'active';
  };
  receiveAuthorization:
    | {
        delegationId: string;
        projectScope: 'project' | 'individual' | 'unscoped';
        projectId: string | null;
        decision: 'allow';
        checkedCurrent: true;
      }
    | {
        mode: 'direct';
        workloadId: string;
        projectScope: 'unscoped';
        projectId: null;
        decision: 'allow';
        checkedCurrent: true;
      };
  policyChecks: { project: true; message: true };
  acceptedFire: {
    status: 'succeeded';
    deliveryId: string;
    sourceId: string;
    agentId: string;
    messageId: string;
    ownerUserId: string | null;
    tenantId: string;
    executionId?: string;
  } | null;
  acceptedContinue?: {
    status: 'succeeded';
    deliveryId: string;
    sourceId: string;
    agentId: string;
    messageId: string;
    ownerUserId: null;
    tenantId: string;
    executionId: string;
    conversationId: string;
    parentMessageId: string;
    inputMessageId: string;
    responseMessageId: string;
  };
};

const capabilityBaseSchema = z
  .object({
    capabilityId: text,
    messageId: text,
    kind: z.enum(['connector_persisted', 'agent_ack']),
    tenantId: text,
    recipient: text,
    projectId: nullableText,
    projectScope,
    principalId: text,
    principalType: z.literal('agent'),
    organizationId: nullableText,
    organizationScope,
    actorType: z.enum(['connector', 'agent']),
    actorId: text,
  })
  .strict();
const legacyCapabilitySchema = capabilityBaseSchema.extend({ ownerId: text }).strict();
const directCapabilitySchema = capabilityBaseSchema
  .extend({
    mode: z.literal('direct'),
    agentInstanceId: text,
    agentDefinitionId: text,
    agentRevision: z.number().int().positive().safe(),
    workloadId: text,
    executionId: text.nullable(),
    executionMode: z.literal('continue').optional(),
    conversationId: text.optional(),
    parentMessageId: text.optional(),
    inputMessageId: text.optional(),
    responseMessageId: text.optional(),
    ownerId: z.null(),
    projectId: z.null(),
    projectScope: z.literal('unscoped'),
    organizationId: z.null(),
    organizationScope: z.literal('unscoped'),
  })
  .strict();
const capabilitySchema: z.ZodType<AgentReceiptCapability> = z
  .union([legacyCapabilitySchema, directCapabilitySchema])
  .refine((value) => {
    if ('mode' in value) {
      const continuationFields = [
        value.conversationId,
        value.parentMessageId,
        value.inputMessageId,
        value.responseMessageId,
      ];
      if (value.executionMode === 'continue') {
        if (value.kind !== 'agent_ack' || continuationFields.some((field) => !field)) return false;
      } else if (continuationFields.some((field) => field !== undefined)) return false;
      return value.executionId === null
        ? value.kind === 'connector_persisted' &&
            value.actorType === 'connector' &&
            value.actorId === value.workloadId
        : value.kind === 'agent_ack' &&
            value.actorType === 'agent' &&
            value.actorId === value.principalId;
    }
    return (
      (value.projectScope === 'project') === (value.projectId !== null) &&
      (value.organizationScope === 'organization') === (value.organizationId !== null) &&
      (value.kind === 'connector_persisted'
        ? value.actorType === 'connector'
        : value.actorType === 'agent' && value.actorId === value.principalId)
    );
  });

const evidenceSchema: z.ZodType<AgentReceiptAuthorityEvidence> = z
  .object({
    schemaVersion: z.literal(1),
    source: z.literal('riverchat.social.agent-receipt'),
    message: z.object({ id: text }).strict(),
    recipient: z
      .object({
        tenantId: text,
        address: text,
        principalId: text,
        principalType: z.literal('agent'),
        ownerId: nullableText,
        projectId: nullableText,
        projectScope,
        organizationId: nullableText,
        organizationScope,
      })
      .strict(),
    inbox: z
      .object({
        source: z.enum(['social_agent_inbox', 'agent_trigger_delivery']),
        persisted: z.literal(true),
        connectorReceiptState: z.enum(['pending', 'sent']),
      })
      .strict(),
    agent: z
      .object({
        instanceId: text,
        definitionId: text,
        principalId: text,
        ownerId: nullableText,
        revision: z.number().int().positive().safe(),
        state: z.literal('active'),
      })
      .strict(),
    receiveAuthorization: z.union([
      z
        .object({
          delegationId: text,
          projectScope,
          projectId: nullableText,
          decision: z.literal('allow'),
          checkedCurrent: z.literal(true),
        })
        .strict(),
      z
        .object({
          mode: z.literal('direct'),
          workloadId: text,
          projectScope: z.literal('unscoped'),
          projectId: z.null(),
          decision: z.literal('allow'),
          checkedCurrent: z.literal(true),
        })
        .strict(),
    ]),
    policyChecks: z.object({ project: z.literal(true), message: z.literal(true) }).strict(),
    acceptedFire: z.union([
      z
        .object({
          status: z.literal('succeeded'),
          deliveryId: text,
          sourceId: text,
          agentId: text,
          messageId: text,
          ownerUserId: text,
          tenantId: text,
        })
        .strict(),
      z
        .object({
          status: z.literal('succeeded'),
          deliveryId: text,
          sourceId: text,
          agentId: text,
          messageId: text,
          ownerUserId: z.null(),
          tenantId: text,
          executionId: text,
        })
        .strict(),
      z.null(),
    ]),
    acceptedContinue: z
      .object({
        status: z.literal('succeeded'),
        deliveryId: text,
        sourceId: text,
        agentId: text,
        messageId: text,
        ownerUserId: z.null(),
        tenantId: text,
        executionId: text,
        conversationId: text,
        parentMessageId: text,
        inputMessageId: text,
        responseMessageId: text,
      })
      .strict()
      .optional(),
  })
  .strict();

const requestSchema = z
  .object({
    schemaVersion: z.literal(1),
    requestId: z.string().uuid(),
    capability: capabilitySchema,
  })
  .strict();

function expectedBinding(capability: AgentReceiptCapability) {
  const shared = {
    messageId: capability.messageId,
    kind: capability.kind,
    tenantId: capability.tenantId,
    recipient: capability.recipient,
    projectId: capability.projectId,
    projectScope: capability.projectScope,
    principalId: capability.principalId,
    principalType: capability.principalType,
    ownerId: capability.ownerId,
    organizationId: capability.organizationId,
    organizationScope: capability.organizationScope,
    actorType: capability.actorType,
    actorId: capability.actorId,
    roomAssociation: null,
  };
  if (!('mode' in capability)) return shared;
  return {
    ...shared,
    mode: capability.mode,
    agentInstanceId: capability.agentInstanceId,
    agentDefinitionId: capability.agentDefinitionId,
    agentRevision: capability.agentRevision,
    workloadId: capability.workloadId,
    executionId: capability.executionId,
    ...(capability.executionMode === 'continue' && {
      executionMode: capability.executionMode,
      conversationId: capability.conversationId,
      parentMessageId: capability.parentMessageId,
      inputMessageId: capability.inputMessageId,
      responseMessageId: capability.responseMessageId,
    }),
  };
}

function evidenceMatches(
  evidence: AgentReceiptAuthorityEvidence,
  capability: AgentReceiptCapability,
): boolean {
  const requiresFire = capability.kind === 'agent_ack';
  const directCapability = 'mode' in capability ? capability : undefined;
  const continuation = directCapability?.executionMode === 'continue';
  return (
    evidence.message.id === capability.messageId &&
    evidence.recipient.tenantId === capability.tenantId &&
    evidence.recipient.address === capability.recipient &&
    evidence.recipient.principalId === capability.principalId &&
    evidence.recipient.principalType === capability.principalType &&
    evidence.recipient.ownerId === capability.ownerId &&
    evidence.recipient.projectId === capability.projectId &&
    evidence.recipient.projectScope === capability.projectScope &&
    evidence.recipient.organizationId === capability.organizationId &&
    evidence.recipient.organizationScope === capability.organizationScope &&
    evidence.agent.principalId === capability.principalId &&
    evidence.agent.ownerId === capability.ownerId &&
    evidence.receiveAuthorization.projectScope === capability.projectScope &&
    evidence.receiveAuthorization.projectId === capability.projectId &&
    evidence.inbox.source ===
      (directCapability ? 'agent_trigger_delivery' : 'social_agent_inbox') &&
    (directCapability
      ? evidence.agent.instanceId === directCapability.agentInstanceId &&
        evidence.agent.definitionId === directCapability.agentDefinitionId &&
        evidence.agent.revision === directCapability.agentRevision &&
        'mode' in evidence.receiveAuthorization &&
        evidence.receiveAuthorization.mode === 'direct' &&
        evidence.receiveAuthorization.workloadId === directCapability.workloadId
      : 'delegationId' in evidence.receiveAuthorization) &&
    (continuation
      ? evidence.inbox.connectorReceiptState === 'sent' &&
        evidence.acceptedFire === null &&
        evidence.acceptedContinue?.agentId === evidence.agent.instanceId &&
        evidence.acceptedContinue.messageId === capability.messageId &&
        evidence.acceptedContinue.ownerUserId === capability.ownerId &&
        evidence.acceptedContinue.tenantId === capability.tenantId &&
        evidence.acceptedContinue.executionId === directCapability.executionId &&
        evidence.acceptedContinue.conversationId === directCapability.conversationId &&
        evidence.acceptedContinue.parentMessageId === directCapability.parentMessageId &&
        evidence.acceptedContinue.inputMessageId === directCapability.inputMessageId &&
        evidence.acceptedContinue.responseMessageId === directCapability.responseMessageId
      : evidence.acceptedContinue === undefined &&
        (requiresFire
          ? evidence.inbox.connectorReceiptState === 'sent' &&
            evidence.acceptedFire !== null &&
            evidence.acceptedFire.agentId === evidence.agent.instanceId &&
            evidence.acceptedFire.messageId === capability.messageId &&
            evidence.acceptedFire.ownerUserId === capability.ownerId &&
            evidence.acceptedFire.tenantId === capability.tenantId &&
            (directCapability
              ? directCapability.executionId !== null &&
                'executionId' in evidence.acceptedFire &&
                evidence.acceptedFire.executionId === directCapability.executionId
              : !('executionId' in evidence.acceptedFire))
          : evidence.acceptedFire === null))
  );
}

/** Verifies Hub's dedicated service assertion and returns only current, exact direct-message evidence. */
export function createAgentReceiptAuthorizationHandler(input: {
  getConfig: () => HubResolverConfig | undefined;
  verifyToken: VerifyHubResolverToken;
  checkCurrent?: (
    capability: AgentReceiptCapability,
  ) => Promise<AgentReceiptAuthorityEvidence | null>;
  now?: () => number;
}): RequestHandler {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const config = input.getConfig();
    if (!config) {
      res.status(503).json({ error: 'AUTHORIZATION_UNAVAILABLE' });
      return;
    }
    const match = req.get('authorization')?.match(/^Bearer\s+(\S+)$/i);
    if (!match) {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    let token;
    try {
      token = await input.verifyToken(match[1], config);
    } catch {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    const grantedScopes = typeof token.scope === 'string' ? token.scope.split(/\s+/) : [];
    const now = Math.floor((input.now?.() ?? Date.now()) / 1000);
    if (
      token.sub !== config.subject ||
      !hasValidExpiry(token, now) ||
      typeof token.jti !== 'string' ||
      token.jti.trim() !== token.jti ||
      !grantedScopes.includes('riverchat.receipt.authorize')
    ) {
      res.status(403).json({ decision: 'deny' });
      return;
    }
    const parsed = requestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'INVALID_REQUEST' });
      return;
    }
    if (typeof input.checkCurrent !== 'function') {
      res.status(503).json({ error: 'AUTHORIZATION_UNAVAILABLE' });
      return;
    }
    const { requestId, capability } = parsed.data;
    const echo = { schemaVersion: 1, requestId, capability };
    try {
      const rawEvidence = await input.checkCurrent(Object.freeze({ ...capability }));
      if (rawEvidence === null) {
        res.status(200).json({ ...echo, decision: 'deny' });
        return;
      }
      const evidence = evidenceSchema.safeParse(rawEvidence);
      if (!evidence.success || !evidenceMatches(evidence.data, capability)) {
        res.status(503).json({ error: 'AUTHORIZATION_UNAVAILABLE' });
        return;
      }
      res.status(200).json({
        ...echo,
        decision: 'allow',
        binding: expectedBinding(capability),
        checkedAt: new Date(input.now?.() ?? Date.now()).toISOString(),
        authorityEvidence: evidence.data,
      });
    } catch {
      res.status(503).json({ error: 'AUTHORIZATION_UNAVAILABLE' });
    }
  };
}
