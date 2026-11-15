import { createHash } from 'node:crypto';
import type { AgentReceiptCapability } from './agentReceiptAuthorization';
import { createDirectAgentReceiptAuthority } from './directAgentReceiptAuthority';
import { createAgentTriggerEnvelope } from '../agents/triggers/envelope';

const capability: AgentReceiptCapability = {
  capabilityId: 'receipt-1',
  messageId: 'hub-message-1',
  kind: 'agent_ack',
  tenantId: 'tenant-1',
  recipient: 'agent:agent-b',
  projectId: null,
  projectScope: 'unscoped',
  principalId: 'agent-b',
  principalType: 'agent',
  organizationId: null,
  organizationScope: 'unscoped',
  actorType: 'agent',
  actorId: 'agent-b',
  mode: 'direct',
  agentInstanceId: 'agent-b',
  agentDefinitionId: 'agent-b',
  agentRevision: 2,
  workloadId: 'riverchat-social-api',
  executionId: 'assistant-response-1',
  ownerId: null,
};

const deliveryId = `hub_${createHash('sha256')
  .update(JSON.stringify(['tenant-1', 'agent-b', 'hub-message-1']))
  .digest('hex')}`;
const envelope = createAgentTriggerEnvelope({
  mode: 'fire',
  requestId: 'request-1',
  deliveryId,
  receivedAt: 1,
  principal: { id: 'user-1', tenantId: 'tenant-1' },
  event: {
    id: 'hub-message-1',
    type: 'messenger_hub.message',
    occurredAt: 1,
    source: { id: 'hub-direct-agent', type: 'messenger_hub' },
  },
  target: { agentId: 'agent-b' },
  input: 'hello',
});
const agent = {
  savedAgent: { id: 'agent-b', author: 'user-1' },
  principal: {
    instanceId: 'agent-b',
    definitionId: 'agent-b',
    principalId: 'agent-b',
    ownerUserId: null,
    openIMUserId: 'agent-b',
    state: 'active' as const,
    revision: 2,
  },
  address: { status: 'active' as const, openIMUserId: 'agent-b' },
};

function createAuthority(
  overrides: {
    getAgent?: jest.Mock;
    getDelivery?: jest.Mock;
    getModelResult?: jest.Mock;
    getHubReceiptStatus?: jest.Mock;
    getContinuationEvidence?: jest.Mock;
  } = {},
) {
  const getAgent = overrides.getAgent ?? jest.fn(async () => agent);
  const getDelivery =
    overrides.getDelivery ??
    jest.fn(async (deliveryKey: string) => ({ deliveryKey, status: 'succeeded', envelope }));
  const getModelResult =
    overrides.getModelResult ??
    jest.fn(async () => ({ status: 'complete', responseMessageId: 'assistant-response-1' }));
  const getHubReceiptStatus =
    overrides.getHubReceiptStatus ?? jest.fn(async () => 'connector_persisted');
  return {
    authority: createDirectAgentReceiptAuthority({
      tenantId: 'tenant-1',
      getAgent,
      getDelivery,
      getModelResult,
      getHubReceiptStatus,
      getContinuationEvidence: overrides.getContinuationEvidence,
    }),
    getAgent,
    getDelivery,
    getModelResult,
    getHubReceiptStatus,
  };
}

it('authorizes direct ACK only from the exact persisted fire, Hub connector receipt, and completed Agent result', async () => {
  expect(envelope).not.toHaveProperty('metadata');
  const { authority, getDelivery, getModelResult, getHubReceiptStatus } = createAuthority();
  const evidence = await authority(capability);

  expect(evidence).toMatchObject({
    source: 'riverchat.social.agent-receipt',
    message: { id: 'hub-message-1' },
    inbox: {
      source: 'agent_trigger_delivery',
      persisted: true,
      connectorReceiptState: 'sent',
    },
    acceptedFire: {
      status: 'succeeded',
      deliveryId,
      sourceId: 'hub-direct-agent',
      agentId: 'agent-b',
      messageId: 'hub-message-1',
      ownerUserId: null,
      tenantId: 'tenant-1',
      executionId: 'assistant-response-1',
    },
  });
  expect(getDelivery).toHaveBeenCalledWith(expect.stringMatching(/^trigger_/));
  expect(getHubReceiptStatus).toHaveBeenCalledWith({
    tenantId: 'tenant-1',
    agentId: 'agent-b',
    messageId: 'hub-message-1',
  });
  expect(getModelResult).toHaveBeenCalledWith({
    tenantId: 'tenant-1',
    userId: 'user-1',
    deliveryKey: expect.any(String),
    deliveryId,
    sourceId: 'hub-direct-agent',
    messageId: 'hub-message-1',
    agentId: 'agent-b',
  });
});

it('fails closed when Hub has not persisted the connector receipt', async () => {
  const { authority, getModelResult } = createAuthority({
    getHubReceiptStatus: jest.fn(async () => 'pending'),
  });
  await expect(authority(capability)).resolves.toBeNull();
  expect(getModelResult).not.toHaveBeenCalled();
});

it('fails closed when the durable delivery or completed response does not match', async () => {
  const wrongDelivery = createAuthority({
    getDelivery: jest.fn(async (deliveryKey: string) => ({
      deliveryKey,
      status: 'succeeded',
      envelope: { ...envelope, deliveryId: 'other' },
    })),
  });
  await expect(wrongDelivery.authority(capability)).resolves.toBeNull();

  const wrongResponse = createAuthority({
    getModelResult: jest.fn(async () => ({ status: 'complete', responseMessageId: 'other' })),
  });
  await expect(wrongResponse.authority(capability)).resolves.toBeNull();
});

it('requires the currently active, ownerless Agent mapping', async () => {
  const { authority } = createAuthority({
    getAgent: jest.fn(async () => ({
      ...agent,
      principal: { ...agent.principal, state: 'disabled' as 'active' },
    })),
  });
  await expect(authority(capability)).resolves.toBeNull();
});

it('authorizes a one-way continuation receipt from the saved Agent chat', async () => {
  const continuation = {
    deliveryId,
    executionId: 'assistant-response-1',
    conversationId: 'staff-chat',
    parentMessageId: 'staff-parent',
    inputMessageId: 'hub-input-row',
    responseMessageId: 'assistant-response-1',
  };
  const getContinuationEvidence = jest.fn(async () => continuation);
  const { authority } = createAuthority({ getContinuationEvidence });
  const directAck = {
    ...capability,
    executionMode: 'continue' as const,
    conversationId: continuation.conversationId,
    parentMessageId: continuation.parentMessageId,
    inputMessageId: continuation.inputMessageId,
    responseMessageId: continuation.responseMessageId,
  };

  await expect(authority(directAck)).resolves.toMatchObject({
    inbox: { connectorReceiptState: 'sent' },
    acceptedFire: null,
    acceptedContinue: {
      status: 'succeeded',
      deliveryId,
      sourceId: 'social-hub-continue',
      messageId: 'hub-message-1',
      conversationId: 'staff-chat',
      parentMessageId: 'staff-parent',
      inputMessageId: 'hub-input-row',
      responseMessageId: 'assistant-response-1',
    },
  });
  expect(getContinuationEvidence).toHaveBeenCalledWith({
    capability: directAck,
    userId: 'user-1',
  });
});

it('authorizes the continuation connector receipt without requiring a chat reply', async () => {
  const getContinuationEvidence = jest.fn(async () => ({ deliveryId, executionId: null }));
  const { authority, getModelResult } = createAuthority({ getContinuationEvidence });
  const connectorCapability = {
    ...capability,
    kind: 'connector_persisted' as const,
    actorType: 'connector' as const,
    actorId: 'riverchat-social-api',
    executionId: null,
  };

  await expect(authority(connectorCapability)).resolves.toMatchObject({
    inbox: { connectorReceiptState: 'pending' },
    acceptedFire: null,
  });
  expect(getModelResult).not.toHaveBeenCalled();
});
