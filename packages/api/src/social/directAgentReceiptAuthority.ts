import { createHash } from 'node:crypto';
import type {
  AgentReceiptAuthorityEvidence,
  AgentReceiptCapability,
} from './agentReceiptAuthorization';
import type { SocialModelResult, SocialResultIdentity } from '../agents/triggers/socialResult';
import { getAgentTriggerFireIdempotencyKey } from '../agents/triggers/fireKey';

type CurrentAgent = {
  savedAgent: { id: string; author: string };
  principal: {
    instanceId: string;
    definitionId: string;
    principalId: string;
    ownerUserId: null;
    openIMUserId: string;
    state: 'active';
    revision: number;
  };
  address: { status: 'active'; openIMUserId: string };
};

type TriggerDelivery = {
  deliveryKey: string;
  status: string;
  attempts: number;
  envelope: unknown;
  result?: {
    mode?: string;
    status?: string;
    conversationId?: string;
    streamId?: string;
    generationCreatedAt?: number;
  };
  handling?: {
    status: 'started' | 'applied' | 'completed_no_action' | 'failed' | 'cancelled';
    conversationId: string;
    streamId: string;
    generationCreatedAt: number;
    settledAt?: Date;
  };
};
type FireExecutionEvidence = {
  mode: 'fire';
  deliveryId: string;
  executionId: string;
  status: 'succeeded' | 'failed';
  outcome: 'applied' | 'completed_no_action' | 'failed' | 'cancelled';
  sourceId: string;
  deliveryStatus: 'succeeded';
  attempt: number;
  generationCreatedAt: number;
  settledAt: number;
};
type ContinuationReceiptEvidence =
  | { deliveryId: string; executionId: null }
  | {
      deliveryId: string;
      executionId: string;
      status: 'succeeded' | 'failed';
      outcome: 'applied' | 'completed_no_action' | 'failed' | 'cancelled';
      sourceId: string;
      deliveryStatus: 'succeeded';
      attempt: number;
      generationCreatedAt: number;
      settledAt: number;
      conversationId: string;
      parentMessageId: string;
      inputMessageId: string;
      responseMessageId?: string;
    };

function isMatchingFire(
  envelope: unknown,
  expected: {
    tenantId: string;
    userId: string;
    agentId: string;
    deliveryId: string;
    messageId: string;
  },
): boolean {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) return false;
  const value = envelope as Record<string, unknown>;
  const principal = value.principal as Record<string, unknown> | undefined;
  const event = value.event as Record<string, unknown> | undefined;
  const source = event?.source as Record<string, unknown> | undefined;
  const target = value.target as Record<string, unknown> | undefined;
  return (
    value.mode === 'fire' &&
    value.deliveryId === expected.deliveryId &&
    principal?.tenantId === expected.tenantId &&
    principal.userId === expected.userId &&
    event?.id === expected.messageId &&
    event.type === 'messenger_hub.message' &&
    source?.type === 'messenger_hub' &&
    source.id === 'hub-direct-agent' &&
    target?.agentId === expected.agentId
  );
}
const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.trim() === value;

export async function readDirectFireReceiptExecution(
  delivery: TriggerDelivery,
  identity: SocialResultIdentity,
  getModelResult?: (identity: SocialResultIdentity) => Promise<SocialModelResult>,
): Promise<FireExecutionEvidence | null> {
  const result = delivery.result;
  if (
    delivery.deliveryKey !== identity.deliveryKey ||
    delivery.status !== 'succeeded' ||
    !Number.isSafeInteger(delivery.attempts) ||
    delivery.attempts < 1 ||
    result?.mode !== 'fire' ||
    !['started', 'resumed', 'replaced'].includes(result.status ?? '') ||
    !text(result.conversationId) ||
    !text(result.streamId) ||
    typeof result.generationCreatedAt !== 'number' ||
    !Number.isSafeInteger(result.generationCreatedAt)
  )
    return null;

  const generationCreatedAt = result.generationCreatedAt;
  const handling = delivery.handling;
  let outcome: FireExecutionEvidence['outcome'];
  let settledAt: number;
  if (handling != null) {
    const completedAt = handling.settledAt?.getTime();
    if (
      handling.status === 'started' ||
      handling.conversationId !== result.conversationId ||
      handling.streamId !== result.streamId ||
      handling.generationCreatedAt !== generationCreatedAt ||
      typeof completedAt !== 'number'
    )
      return null;
    outcome = handling.status;
    settledAt = completedAt;
  } else {
    const model = await getModelResult?.(identity);
    if (
      model?.status !== 'complete' ||
      model.conversationId !== result.conversationId ||
      typeof model.completedAt !== 'number'
    )
      return null;
    outcome = 'applied';
    settledAt = model.completedAt;
  }
  if (!Number.isSafeInteger(settledAt) || settledAt < 1 || settledAt < generationCreatedAt)
    return null;

  return {
    mode: 'fire',
    executionId: `fire_${createHash('sha256')
      .update(JSON.stringify([identity.deliveryKey, identity.deliveryId, generationCreatedAt]))
      .digest('hex')}`,
    status: outcome === 'failed' || outcome === 'cancelled' ? 'failed' : 'succeeded',
    outcome,
    deliveryId: identity.deliveryId,
    sourceId: identity.sourceId,
    deliveryStatus: 'succeeded',
    attempt: delivery.attempts,
    generationCreatedAt,
    settledAt,
  };
}

/** Builds direct receipt evidence only from the saved Agent and durable fire/result records. */
export function createDirectAgentReceiptAuthority(input: {
  tenantId: string;
  getAgent: (tenantId: string, agentId: string) => Promise<CurrentAgent | null>;
  getDelivery: (deliveryKey: string) => Promise<TriggerDelivery | null>;
  getModelResult?: (identity: SocialResultIdentity) => Promise<SocialModelResult>;
  getHubReceiptStatus: (input: {
    tenantId: string;
    agentId: string;
    messageId: string;
  }) => Promise<string | null>;
  getContinuationEvidence?: (input: {
    capability: AgentReceiptCapability;
    userId: string;
  }) => Promise<ContinuationReceiptEvidence | null>;
}) {
  if (!text(input.tenantId)) throw new Error('INVALID_DIRECT_RECEIPT_AUTHORITY_CONFIG');

  return async (
    capability: AgentReceiptCapability,
  ): Promise<AgentReceiptAuthorityEvidence | null> => {
    if (
      !('mode' in capability) ||
      capability.tenantId !== input.tenantId ||
      capability.workloadId !== 'riverchat-social-api' ||
      capability.recipient !== `agent:${capability.principalId}` ||
      capability.principalId !== capability.agentInstanceId ||
      (capability.executionId !== null && capability.kind === 'connector_persisted') ||
      (capability.executionId === null && capability.kind === 'agent_ack')
    )
      return null;

    const currentAgent = await input.getAgent(capability.tenantId, capability.agentInstanceId);
    const principal = currentAgent?.principal;
    if (
      !currentAgent ||
      currentAgent.savedAgent.id !== capability.agentInstanceId ||
      !text(currentAgent.savedAgent.author) ||
      !principal ||
      principal.instanceId !== capability.agentInstanceId ||
      principal.definitionId !== capability.agentDefinitionId ||
      principal.principalId !== capability.principalId ||
      principal.ownerUserId !== null ||
      principal.openIMUserId !== capability.principalId ||
      principal.state !== 'active' ||
      principal.revision !== capability.agentRevision ||
      currentAgent.address.status !== 'active' ||
      currentAgent.address.openIMUserId !== capability.principalId
    )
      return null;

    const userId = currentAgent.savedAgent.author;
    const continuation = await input.getContinuationEvidence?.({ capability, userId });
    if (continuation) {
      if (capability.kind === 'connector_persisted') {
        if (
          !('mode' in capability) ||
          capability.executionMode !== undefined ||
          continuation.executionId !== null ||
          capability.executionId !== null
        )
          return null;
        return {
          schemaVersion: 1,
          source: 'riverchat.social.agent-receipt',
          message: { id: capability.messageId },
          recipient: {
            tenantId: capability.tenantId,
            address: capability.recipient,
            principalId: capability.principalId,
            principalType: 'agent',
            ownerId: null,
            projectId: null,
            projectScope: 'unscoped',
            organizationId: null,
            organizationScope: 'unscoped',
          },
          inbox: {
            source: 'agent_trigger_delivery',
            persisted: true,
            connectorReceiptState: 'pending',
          },
          agent: {
            instanceId: principal.instanceId,
            definitionId: principal.definitionId,
            principalId: principal.principalId,
            ownerId: null,
            revision: principal.revision,
            state: 'active',
          },
          receiveAuthorization: {
            mode: 'direct',
            workloadId: capability.workloadId,
            projectScope: 'unscoped',
            projectId: null,
            decision: 'allow',
            checkedCurrent: true,
          },
          policyChecks: { project: true, message: true },
          acceptedFire: null,
        };
      }

      if (
        !('mode' in capability) ||
        capability.kind !== 'agent_ack' ||
        capability.executionMode !== 'continue' ||
        continuation.executionId === null ||
        capability.executionId !== continuation.executionId ||
        capability.executionStatus !== continuation.status ||
        capability.executionOutcome !== continuation.outcome ||
        capability.deliveryId !== continuation.deliveryId ||
        capability.sourceId !== continuation.sourceId ||
        capability.deliveryStatus !== continuation.deliveryStatus ||
        capability.attempt !== continuation.attempt ||
        capability.generationCreatedAt !== continuation.generationCreatedAt ||
        capability.settledAt !== continuation.settledAt ||
        capability.conversationId !== continuation.conversationId ||
        capability.parentMessageId !== continuation.parentMessageId ||
        capability.inputMessageId !== continuation.inputMessageId ||
        capability.responseMessageId !== continuation.responseMessageId
      )
        return null;
      const hubStatus = await input.getHubReceiptStatus({
        tenantId: capability.tenantId,
        agentId: capability.agentInstanceId,
        messageId: capability.messageId,
      });
      if (hubStatus !== 'connector_persisted' && hubStatus !== 'agent_ack') return null;
      return {
        schemaVersion: 1,
        source: 'riverchat.social.agent-receipt',
        message: { id: capability.messageId },
        recipient: {
          tenantId: capability.tenantId,
          address: capability.recipient,
          principalId: capability.principalId,
          principalType: 'agent',
          ownerId: null,
          projectId: null,
          projectScope: 'unscoped',
          organizationId: null,
          organizationScope: 'unscoped',
        },
        inbox: {
          source: 'agent_trigger_delivery',
          persisted: true,
          connectorReceiptState: 'sent',
        },
        agent: {
          instanceId: principal.instanceId,
          definitionId: principal.definitionId,
          principalId: principal.principalId,
          ownerId: null,
          revision: principal.revision,
          state: 'active',
        },
        receiveAuthorization: {
          mode: 'direct',
          workloadId: capability.workloadId,
          projectScope: 'unscoped',
          projectId: null,
          decision: 'allow',
          checkedCurrent: true,
        },
        policyChecks: { project: true, message: true },
        acceptedFire: null,
        acceptedContinue: {
          status: continuation.status,
          outcome: continuation.outcome,
          deliveryId: continuation.deliveryId,
          sourceId: continuation.sourceId,
          deliveryStatus: continuation.deliveryStatus,
          attempt: continuation.attempt,
          generationCreatedAt: continuation.generationCreatedAt,
          settledAt: continuation.settledAt,
          agentId: capability.agentInstanceId,
          messageId: capability.messageId,
          ownerUserId: null,
          tenantId: capability.tenantId,
          executionId: continuation.executionId,
          conversationId: continuation.conversationId,
          parentMessageId: continuation.parentMessageId,
          inputMessageId: continuation.inputMessageId,
          ...(continuation.responseMessageId != null && {
            responseMessageId: continuation.responseMessageId,
          }),
        },
      };
    }
    if ('mode' in capability && capability.executionMode === 'continue') return null;
    const deliveryId = `hub_${createHash('sha256')
      .update(
        JSON.stringify([capability.tenantId, capability.agentInstanceId, capability.messageId]),
      )
      .digest('hex')}`;
    const sourceId = 'hub-direct-agent';
    const deliveryKey = getAgentTriggerFireIdempotencyKey({
      tenantId: capability.tenantId,
      userId,
      sourceType: 'messenger_hub',
      sourceId,
      eventType: 'messenger_hub.message',
      eventId: capability.messageId,
      deliveryId,
      agentId: capability.agentInstanceId,
    });
    const delivery = await input.getDelivery(deliveryKey);
    if (
      !delivery ||
      delivery.deliveryKey !== deliveryKey ||
      !isMatchingFire(delivery.envelope, {
        tenantId: capability.tenantId,
        userId,
        agentId: capability.agentInstanceId,
        deliveryId,
        messageId: capability.messageId,
      })
    )
      return null;

    let acceptedFire: AgentReceiptAuthorityEvidence['acceptedFire'] = null;
    if (capability.kind === 'agent_ack') {
      if (
        capability.executionMode !== 'fire' ||
        capability.executionId === null ||
        capability.deliveryId !== deliveryId ||
        capability.sourceId !== sourceId ||
        capability.deliveryStatus !== 'succeeded'
      )
        return null;
      const hubStatus = await input.getHubReceiptStatus({
        tenantId: capability.tenantId,
        agentId: capability.agentInstanceId,
        messageId: capability.messageId,
      });
      if (hubStatus !== 'connector_persisted' && hubStatus !== 'agent_ack') return null;
      const fireEvidence = await readDirectFireReceiptExecution(
        delivery,
        {
          deliveryKey,
          deliveryId,
          sourceId,
          tenantId: capability.tenantId,
          userId,
          messageId: capability.messageId,
          agentId: capability.agentInstanceId,
        },
        input.getModelResult,
      );
      if (!fireEvidence) return null;
      if (
        capability.executionId !== fireEvidence.executionId ||
        capability.executionStatus !== fireEvidence.status ||
        capability.executionOutcome !== fireEvidence.outcome ||
        capability.deliveryId !== fireEvidence.deliveryId ||
        capability.sourceId !== fireEvidence.sourceId ||
        capability.attempt !== fireEvidence.attempt ||
        capability.generationCreatedAt !== fireEvidence.generationCreatedAt ||
        capability.settledAt !== fireEvidence.settledAt
      )
        return null;
      acceptedFire = {
        status: fireEvidence.status,
        outcome: fireEvidence.outcome,
        deliveryId: fireEvidence.deliveryId,
        sourceId: fireEvidence.sourceId,
        deliveryStatus: fireEvidence.deliveryStatus,
        attempt: fireEvidence.attempt,
        generationCreatedAt: fireEvidence.generationCreatedAt,
        settledAt: fireEvidence.settledAt,
        agentId: capability.agentInstanceId,
        messageId: capability.messageId,
        ownerUserId: null,
        tenantId: capability.tenantId,
        executionId: fireEvidence.executionId,
      };
    }

    return {
      schemaVersion: 1,
      source: 'riverchat.social.agent-receipt',
      message: { id: capability.messageId },
      recipient: {
        tenantId: capability.tenantId,
        address: capability.recipient,
        principalId: capability.principalId,
        principalType: 'agent',
        ownerId: null,
        projectId: null,
        projectScope: 'unscoped',
        organizationId: null,
        organizationScope: 'unscoped',
      },
      inbox: {
        source: 'agent_trigger_delivery',
        persisted: true,
        connectorReceiptState: capability.kind === 'agent_ack' ? 'sent' : 'pending',
      },
      agent: {
        instanceId: principal.instanceId,
        definitionId: principal.definitionId,
        principalId: principal.principalId,
        ownerId: null,
        revision: principal.revision,
        state: 'active',
      },
      receiveAuthorization: {
        mode: 'direct',
        workloadId: capability.workloadId,
        projectScope: 'unscoped',
        projectId: null,
        decision: 'allow',
        checkedCurrent: true,
      },
      policyChecks: { project: true, message: true },
      acceptedFire,
    };
  };
}
