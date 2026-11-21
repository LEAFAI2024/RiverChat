import { createHash, randomUUID } from 'node:crypto';
import type { AgentContinueTriggerEnvelope } from '../agents/triggers/envelope';
import type { AgentTriggerContinuePreparation } from '../agents/triggers/host';
import type { AgentTriggerDispatchContext } from '../agents/triggers/dispatch';
import {
  createAgentTriggerEnvelope,
  SOCIAL_CONTINUATION_SOURCE,
  OPENIM_CONTINUATION_SOURCE,
} from '../agents/triggers/envelope';
import { AgentTriggerExecutionError } from '../agents/triggers/host';

type SocialProof = {
  kind?: 'openim';
  tenantId: string;
  ownerUserId: string;
  hubMessageId: string;
  agentId: string;
  conversationId: string;
  parentMessageId: string;
  deliveryKey: string;
  body: string;
  sourceConversationId: string;
  senderAgentId: string;
  sessionHash: string;
  userMessageId: string;
};

export function getSocialInboundMessageId(
  tenantId: string,
  ownerUserId: string,
  hubMessageId: string,
) {
  const digest = createHash('sha256')
    .update(JSON.stringify([tenantId, ownerUserId, hubMessageId]))
    .digest('hex');
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`;
}

/** Rechecks durable route and the current target immediately before dispatch. */
export function createSocialContinueResolver(deps: {
  sourceId?: string;
  loadProof: (
    envelope: AgentContinueTriggerEnvelope,
    context: AgentTriggerDispatchContext,
  ) => Promise<SocialProof | null>;
  authorize: (proof: Readonly<SocialProof>) => Promise<boolean>;
  currentHead: (proof: Readonly<SocialProof>) => Promise<string>;
  isBusy: (conversationId: string) => Promise<boolean>;
}) {
  return async (
    envelope: AgentContinueTriggerEnvelope,
    context: AgentTriggerDispatchContext,
  ): Promise<AgentTriggerContinuePreparation | undefined> => {
    if (
      envelope.event.source.type !== 'internal' ||
      envelope.event.source.id !== (deps.sourceId ?? SOCIAL_CONTINUATION_SOURCE)
    )
      return;
    const proof = await deps.loadProof(envelope, context);
    if (
      !proof ||
      proof.deliveryKey !== context.idempotencyKey ||
      proof.tenantId !== envelope.principal.tenantId ||
      proof.ownerUserId !== envelope.principal.userId ||
      proof.hubMessageId !== envelope.event.id ||
      proof.agentId !== envelope.target.agentId ||
      proof.conversationId !== envelope.target.conversationId ||
      proof.parentMessageId !== envelope.target.parentMessageId ||
      proof.body !== envelope.input ||
      !proof.sourceConversationId ||
      !proof.senderAgentId ||
      !/^[a-f0-9]{64}$/.test(proof.sessionHash) ||
      proof.userMessageId !==
        getSocialInboundMessageId(proof.tenantId, proof.ownerUserId, proof.hubMessageId) ||
      !(await deps.authorize(Object.freeze({ ...proof })))
    ) {
      throw new AgentTriggerExecutionError('Social continuation is not authorized.', {
        mode: 'continue',
        certainty: 'definite',
        retryable: false,
        code: 'SOCIAL_CONTINUATION_UNAUTHORIZED',
      });
    }
    if (await deps.isBusy(proof.conversationId)) {
      throw new AgentTriggerExecutionError('The target conversation is active.', {
        mode: 'continue',
        certainty: 'definite',
        retryable: true,
        deferWithoutAttempt: true,
        code: 'SOCIAL_CONTINUATION_BUSY',
      });
    }
    const currentHead = await deps.currentHead(proof);
    if (currentHead !== proof.parentMessageId && currentHead !== proof.userMessageId) {
      throw new AgentTriggerExecutionError('The target branch changed.', {
        mode: 'continue',
        certainty: 'definite',
        retryable: false,
        code: 'SOCIAL_CONTINUATION_BRANCH_CHANGED',
      });
    }
    return {
      status: 'ready' as const,
      input: proof.body,
      parentMessageId: proof.parentMessageId,
      userMessageId: getSocialInboundMessageId(
        proof.tenantId,
        proof.ownerUserId,
        proof.hubMessageId,
      ),
    };
  };
}

export function createOpenIMContinuation(input: {
  tenantId: string;
  ownerUserId: string;
  agentId: string;
  senderAgentId: string;
  correlationId: string;
  sourceHash: string;
  conversationId: string;
  parentMessageId: string;
  messageId: string;
  occurredAt: number;
  body: string;
}): AgentContinueTriggerEnvelope {
  const envelope = createAgentTriggerEnvelope({
    mode: 'continue',
    requestId: randomUUID(),
    deliveryId: `openim_${createHash('sha256')
      .update(JSON.stringify([input.tenantId, input.agentId, input.messageId]))
      .digest('hex')}`,
    receivedAt: Date.now(),
    principal: { id: input.ownerUserId, tenantId: input.tenantId },
    event: {
      id: `openim:${input.messageId}`,
      type: 'openim.direct_message',
      occurredAt: input.occurredAt,
      source: { id: OPENIM_CONTINUATION_SOURCE, type: 'internal' },
      payload: {
        senderAgentId: input.senderAgentId,
        correlationId: input.correlationId,
        sourceHash: input.sourceHash,
      },
    },
    target: {
      agentId: input.agentId,
      conversationId: input.conversationId,
      parentMessageId: input.parentMessageId,
    },
    input: input.body,
  });
  if (envelope.mode !== 'continue') throw new Error('SOCIAL_CONTINUATION_INVALID');
  return envelope;
}

/** The parent and target must already be durably pinned and authorized for this Hub ID. */
export function createSocialContinuation(input: {
  tenantId: string;
  ownerUserId: string;
  agentId: string;
  conversationId: string;
  parentMessageId: string;
  hubMessageId: string;
  createdAt: string;
  body: string;
}): AgentContinueTriggerEnvelope {
  if (
    [
      input.tenantId,
      input.ownerUserId,
      input.agentId,
      input.conversationId,
      input.parentMessageId,
      input.hubMessageId,
    ].some((value) => typeof value !== 'string' || !value || value.trim() !== value) ||
    typeof input.body !== 'string' ||
    !input.body.trim()
  )
    throw new Error('SOCIAL_CONTINUATION_INVALID');
  const occurredAt = Date.parse(input.createdAt);
  if (!Number.isSafeInteger(occurredAt) || occurredAt < 0)
    throw new Error('SOCIAL_CONTINUATION_INVALID');
  const deliveryId = `hub_${createHash('sha256')
    .update(JSON.stringify([input.tenantId, input.agentId, input.hubMessageId]))
    .digest('hex')}`;
  const envelope = createAgentTriggerEnvelope({
    mode: 'continue',
    requestId: randomUUID(),
    deliveryId,
    receivedAt: Date.now(),
    principal: { id: input.ownerUserId, tenantId: input.tenantId },
    event: {
      id: input.hubMessageId,
      type: 'messenger_hub.message',
      occurredAt,
      source: { id: SOCIAL_CONTINUATION_SOURCE, type: 'internal' },
    },
    target: {
      agentId: input.agentId,
      conversationId: input.conversationId,
      parentMessageId: input.parentMessageId,
    },
    input: input.body,
  });
  if (envelope.mode !== 'continue') throw new Error('SOCIAL_CONTINUATION_INVALID');
  return envelope;
}
