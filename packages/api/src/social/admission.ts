import {
  AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1,
  AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_OPENIM_V1,
} from '@librechat/data-schemas';
import {
  getAgentTriggerIdempotencyKey,
  parseAgentTriggerEnvelope,
  SOCIAL_CONTINUATION_SOURCE,
  OPENIM_CONTINUATION_SOURCE,
} from '../agents/triggers/envelope';

type Delivery = {
  deliveryKey: string;
  status: string;
  claimToken?: string;
  leaseUntil?: Date;
  requiredWorkerCapability?: string;
  envelope: unknown;
};
type Route = {
  tenantId: string;
  ownerUserId: string;
  state: 'sending' | 'accepted';
  messageId?: string;
  receiveParentMessageId?: string;
  route?: {
    sourceConversationId: string;
    senderAgentId: string;
    targetConversationId: string;
    recipientAgentId: string;
    leafSessionHash: string;
  };
};

/** Validate a live durable worker lease against the accepted Hub route. The caller must
 * independently recheck current Leaf identity, conversation membership and Agent access. */
export function resolveSocialAdmission(input: {
  userId: string;
  tenantId: string;
  conversationId: string;
  agentId: string;
  deliveryKey: string;
  claimToken: string;
  canonicalBody: string;
  requestText: string;
  requestParentMessageId: string;
  delivery: Delivery | null;
  route: Route | null;
  now: number;
}): { sessionHash: string; hubMessageId: string } | null {
  const { delivery, route } = input;
  if (
    !delivery ||
    !route ||
    route.state !== 'accepted' ||
    !route.route ||
    !route.route.sourceConversationId ||
    !route.route.senderAgentId ||
    !route.messageId ||
    !route.receiveParentMessageId ||
    !Number.isSafeInteger(input.now)
  )
    return null;
  const token = delivery.claimToken;
  const until = delivery.leaseUntil;
  if (
    delivery.status !== 'capability_leased' ||
    ![
      AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1,
      AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_OPENIM_V1,
    ].includes(delivery.requiredWorkerCapability ?? '') ||
    !input.claimToken ||
    token !== input.claimToken ||
    !(until instanceof Date) ||
    !Number.isFinite(until.getTime()) ||
    until.getTime() <= input.now ||
    delivery.deliveryKey !== input.deliveryKey
  )
    return null;
  let envelope;
  try {
    envelope = parseAgentTriggerEnvelope(delivery.envelope);
  } catch {
    return null;
  }
  const openim = envelope.event.source.id === OPENIM_CONTINUATION_SOURCE;
  const sourceMatches = openim
    ? envelope.event.type === 'openim.direct_message' &&
      delivery.requiredWorkerCapability === AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_OPENIM_V1
    : envelope.event.source.id === SOCIAL_CONTINUATION_SOURCE &&
      envelope.event.type === 'messenger_hub.message' &&
      delivery.requiredWorkerCapability === AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1;
  if (
    envelope.mode !== 'continue' ||
    envelope.event.source.type !== 'internal' ||
    !sourceMatches ||
    typeof input.canonicalBody !== 'string' ||
    !input.canonicalBody.trim() ||
    envelope.input !== input.canonicalBody ||
    input.requestText !== input.canonicalBody ||
    input.requestParentMessageId !== envelope.target.parentMessageId ||
    envelope.event.id !== (openim ? `openim:${route.messageId}` : route.messageId) ||
    getAgentTriggerIdempotencyKey(envelope) !== input.deliveryKey ||
    envelope.principal.userId !== input.userId ||
    envelope.principal.tenantId !== input.tenantId ||
    route.ownerUserId !== input.userId ||
    route.tenantId !== input.tenantId ||
    envelope.target.agentId !== input.agentId ||
    route.route.recipientAgentId !== input.agentId ||
    envelope.target.conversationId !== input.conversationId ||
    route.route.targetConversationId !== input.conversationId ||
    envelope.target.parentMessageId !== route.receiveParentMessageId ||
    !/^[a-f0-9]{64}$/.test(route.route.leafSessionHash)
  )
    return null;
  return { sessionHash: route.route.leafSessionHash, hubMessageId: envelope.event.id };
}
