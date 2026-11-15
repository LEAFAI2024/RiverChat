import { AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1 } from '@librechat/data-schemas';
import type { AgentReceiveSource } from './agentReceiveSourceSchema';
import type { resolveSocialAdmission } from './admission';
import type { HubV2Message } from './v2';
import {
  getAgentTriggerIdempotencyKey,
  parseAgentTriggerEnvelope,
  SOCIAL_CONTINUATION_SOURCE,
} from '../agents/triggers/envelope';

type Admission = Parameters<typeof resolveSocialAdmission>[0];

/** Load proof solely through the durable delivery and authenticated Hub source. */
export function createSocialProofLoader(deps: {
  getDelivery: (key: string) => Promise<Admission['delivery']>;
  fetchMessage: (
    tenantId: string,
    agentId: string,
    messageId: string,
  ) => Promise<{ message: HubV2Message; source: AgentReceiveSource } | null>;
  findRoute: (
    selector: {
      tenantId: string;
      senderAgentId: string;
      recipientAgentId: string;
      responseMessageId: string;
    },
    source: AgentReceiveSource,
  ) => Promise<Admission['route']>;
}) {
  return async (
    userId: string,
    deliveryKey: string,
  ): Promise<{
    delivery: Admission['delivery'];
    route: Admission['route'];
    canonicalBody: string;
  } | null> => {
    const delivery = await deps.getDelivery(deliveryKey);
    if (
      !delivery ||
      delivery.deliveryKey !== deliveryKey ||
      delivery.status !== 'capability_leased' ||
      delivery.requiredWorkerCapability !== AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1
    )
      return null;
    let envelope;
    try {
      envelope = parseAgentTriggerEnvelope(delivery.envelope);
    } catch {
      return null;
    }
    if (
      envelope.mode !== 'continue' ||
      envelope.principal.userId !== userId ||
      !envelope.principal.tenantId ||
      envelope.event.source.type !== 'internal' ||
      envelope.event.source.id !== SOCIAL_CONTINUATION_SOURCE ||
      envelope.event.type !== 'messenger_hub.message' ||
      getAgentTriggerIdempotencyKey(envelope) !== deliveryKey
    )
      return null;
    const loaded = await deps.fetchMessage(
      envelope.principal.tenantId,
      envelope.target.agentId,
      envelope.event.id,
    );
    const sender = loaded?.source.messageAuthorization.sender;
    const auth = sender?.agentAuthorization;
    if (
      !loaded ||
      !sender ||
      !auth ||
      !('mode' in auth) ||
      auth.mode !== 'direct' ||
      !auth.executionId.startsWith('rc-chat:') ||
      loaded.message.id !== envelope.event.id ||
      loaded.message.body !== envelope.input ||
      loaded.message.senderPrincipalId !== sender.principalId ||
      loaded.message.recipientPrincipalId !== envelope.target.agentId
    )
      return null;
    const route = await deps.findRoute(
      {
        tenantId: envelope.principal.tenantId,
        senderAgentId: sender.principalId,
        recipientAgentId: envelope.target.agentId,
        responseMessageId: auth.executionId.slice('rc-chat:'.length),
      },
      loaded.source,
    );
    return route ? { delivery, route, canonicalBody: loaded.message.body } : null;
  };
}
