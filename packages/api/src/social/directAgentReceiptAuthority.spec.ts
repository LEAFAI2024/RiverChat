import { createHash } from 'node:crypto';
import type { AgentReceiptCapability } from './agentReceiptAuthorization';
import { createDirectAgentReceiptAuthority } from './directAgentReceiptAuthority';
import { getAgentTriggerFireIdempotencyKey } from '../agents/triggers/fireKey';
import { createAgentTriggerEnvelope } from '../agents/triggers/envelope';
import { readSocialModelResult } from '../agents/triggers/socialResult';

const deliveryId = `hub_${createHash('sha256')
  .update(JSON.stringify(['tenant-1', 'agent-b', 'hub-message-1']))
  .digest('hex')}`;
const deliveryKey = getAgentTriggerFireIdempotencyKey({
  tenantId: 'tenant-1',
  userId: 'user-1',
  sourceType: 'messenger_hub',
  sourceId: 'hub-direct-agent',
  eventType: 'messenger_hub.message',
  eventId: 'hub-message-1',
  deliveryId,
  agentId: 'agent-b',
});
const executionId = `fire_${createHash('sha256')
  .update(JSON.stringify([deliveryKey, deliveryId, 123]))
  .digest('hex')}`;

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
  executionId,
  executionMode: 'fire',
  executionStatus: 'succeeded',
  executionOutcome: 'applied',
  deliveryId,
  sourceId: 'hub-direct-agent',
  deliveryStatus: 'succeeded',
  attempt: 1,
  generationCreatedAt: 123,
  settledAt: 456,
  ownerId: null,
};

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
    jest.fn(async (deliveryKey: string) => ({
      deliveryKey,
      status: 'succeeded',
      attempts: 1,
      envelope,
      result: {
        mode: 'fire' as const,
        status: 'started' as const,
        conversationId: 'staff-chat',
        streamId: 'staff-stream',
        generationCreatedAt: 123,
      },
      handling: {
        status: 'applied' as const,
        conversationId: 'staff-chat',
        streamId: 'staff-stream',
        generationCreatedAt: 123,
        settledAt: new Date(456),
      },
    }));
  const getHubReceiptStatus =
    overrides.getHubReceiptStatus ?? jest.fn(async () => 'connector_persisted');
  return {
    authority: createDirectAgentReceiptAuthority({
      tenantId: 'tenant-1',
      getAgent,
      getDelivery,
      getHubReceiptStatus,
      getModelResult: overrides.getModelResult,
      getContinuationEvidence: overrides.getContinuationEvidence,
    }),
    getAgent,
    getDelivery,
    getHubReceiptStatus,
  };
}

it('authorizes direct ACK only from the exact persisted fire and terminal AgentTrigger handling', async () => {
  expect(envelope).not.toHaveProperty('metadata');
  const { authority, getDelivery, getHubReceiptStatus } = createAuthority();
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
      outcome: 'applied',
      deliveryId,
      sourceId: 'hub-direct-agent',
      deliveryStatus: 'succeeded',
      attempt: 1,
      generationCreatedAt: 123,
      settledAt: 456,
      agentId: 'agent-b',
      messageId: 'hub-message-1',
      ownerUserId: null,
      tenantId: 'tenant-1',
      executionId: expect.stringMatching(/^fire_[a-f0-9]{64}$/),
    },
  });
  expect(getDelivery).toHaveBeenCalledWith(expect.stringMatching(/^trigger_/));
  expect(getHubReceiptStatus).toHaveBeenCalledWith({
    tenantId: 'tenant-1',
    agentId: 'agent-b',
    messageId: 'hub-message-1',
  });
});

it('requires a persisted terminal model result when a fire delivery has no handling record', async () => {
  const getModelResult = jest
    .fn()
    .mockResolvedValueOnce({ status: 'pending' })
    .mockResolvedValueOnce({ status: 'complete', conversationId: 'other-chat', completedAt: 456 })
    .mockResolvedValueOnce({ status: 'complete', conversationId: 'staff-chat', completedAt: 456 });
  const { authority } = createAuthority({
    getModelResult,
    getDelivery: jest.fn(async (key) => ({
      deliveryKey: key,
      status: 'succeeded',
      attempts: 1,
      envelope,
      result: {
        mode: 'fire',
        status: 'started',
        conversationId: 'staff-chat',
        streamId: 'staff-stream',
        generationCreatedAt: 123,
      },
    })),
  });

  await expect(authority(capability)).resolves.toBeNull();
  await expect(authority(capability)).resolves.toBeNull();
  await expect(authority(capability)).resolves.toMatchObject({
    acceptedFire: { executionId, generationCreatedAt: 123, settledAt: 456 },
  });
  expect(getModelResult).toHaveBeenCalledWith(
    expect.objectContaining({ messageId: capability.messageId, agentId: 'agent-b', deliveryKey }),
  );
});

it('authorizes a completed one-way message with an explicitly empty assistant result', async () => {
  const getModelResult = jest.fn((identity) =>
    readSocialModelResult(
      {
        readAdmission: async () => ({
          conversationId: 'staff-chat',
          streamId: 'staff-stream',
          generationCreatedAt: 123,
        }),
        readGeneration: async () => ({
          userId: 'user-1',
          tenantId: 'tenant-1',
          agentId: 'agent-b',
          conversationId: 'staff-chat',
          createdAt: 123,
          completedAt: 456,
          status: 'complete',
          responseMessageId: 'answer',
        }),
        authorizeGenerationTenant: async (_identity, tenantId) => tenantId === 'tenant-1',
        readMessage: async () => ({
          user: 'user-1',
          conversationId: 'staff-chat',
          messageId: 'answer',
          isCreatedByUser: false,
          text: '',
          content: [{ type: 'text', text: '' }],
        }),
      },
      identity,
    ),
  );
  const { authority } = createAuthority({
    getModelResult,
    getDelivery: jest.fn(async (key) => ({
      deliveryKey: key,
      status: 'succeeded',
      attempts: 1,
      envelope,
      result: {
        mode: 'fire',
        status: 'started',
        conversationId: 'staff-chat',
        streamId: 'staff-stream',
        generationCreatedAt: 123,
      },
    })),
  });
  await expect(authority(capability)).resolves.toMatchObject({
    acceptedFire: { outcome: 'applied', settledAt: 456 },
  });
});

it('fails closed when Hub has not persisted the connector receipt', async () => {
  const { authority, getHubReceiptStatus } = createAuthority({
    getHubReceiptStatus: jest.fn(async () => 'pending'),
  });
  await expect(authority(capability)).resolves.toBeNull();
  expect(getHubReceiptStatus).toHaveBeenCalled();
});

it('fails closed when the durable delivery or terminal handling does not match', async () => {
  const wrongDelivery = createAuthority({
    getDelivery: jest.fn(async (deliveryKey: string) => ({
      deliveryKey,
      status: 'succeeded',
      attempts: 1,
      envelope: { ...envelope, deliveryId: 'other' },
    })),
  });
  await expect(wrongDelivery.authority(capability)).resolves.toBeNull();

  const unfinished = createAuthority({
    getDelivery: jest.fn(async (deliveryKey: string) => ({
      deliveryKey,
      status: 'succeeded',
      attempts: 1,
      envelope,
      result: {
        mode: 'fire' as const,
        status: 'started' as const,
        conversationId: 'staff-chat',
        streamId: 'staff-stream',
        generationCreatedAt: 123,
      },
      handling: {
        status: 'started' as const,
        conversationId: 'staff-chat',
        streamId: 'staff-stream',
        generationCreatedAt: 123,
      },
    })),
  });
  await expect(unfinished.authority(capability)).resolves.toBeNull();
  const mismatchedTerminal = createAuthority({
    getDelivery: jest.fn(async (deliveryKey: string) => ({
      deliveryKey,
      status: 'succeeded',
      attempts: 1,
      envelope,
      result: {
        mode: 'fire' as const,
        status: 'started' as const,
        conversationId: 'staff-chat',
        streamId: 'staff-stream',
        generationCreatedAt: 123,
      },
      handling: {
        status: 'failed' as const,
        conversationId: 'staff-chat',
        streamId: 'staff-stream',
        generationCreatedAt: 123,
        settledAt: new Date(456),
      },
    })),
  });
  await expect(mismatchedTerminal.authority(capability)).resolves.toBeNull();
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
    executionId: 'social-run-1',
    status: 'succeeded' as const,
    outcome: 'completed_no_action' as const,
    sourceId: 'social-hub-continue',
    deliveryStatus: 'succeeded' as const,
    attempt: 1,
    generationCreatedAt: 123,
    settledAt: 456,
    conversationId: 'staff-chat',
    parentMessageId: 'staff-parent',
    inputMessageId: 'hub-input-row',
  };
  const getContinuationEvidence = jest.fn(async () => continuation);
  const { authority } = createAuthority({ getContinuationEvidence });
  const directAck = {
    ...capability,
    executionId: continuation.executionId,
    executionMode: 'continue' as const,
    executionStatus: continuation.status,
    executionOutcome: continuation.outcome,
    deliveryId: continuation.deliveryId,
    sourceId: continuation.sourceId,
    deliveryStatus: continuation.deliveryStatus,
    attempt: continuation.attempt,
    generationCreatedAt: continuation.generationCreatedAt,
    settledAt: continuation.settledAt,
    conversationId: continuation.conversationId,
    parentMessageId: continuation.parentMessageId,
    inputMessageId: continuation.inputMessageId,
  };

  await expect(authority(directAck)).resolves.toMatchObject({
    inbox: { connectorReceiptState: 'sent' },
    acceptedFire: null,
    acceptedContinue: {
      status: 'succeeded',
      outcome: 'completed_no_action',
      deliveryId,
      sourceId: 'social-hub-continue',
      deliveryStatus: 'succeeded',
      attempt: 1,
      generationCreatedAt: 123,
      settledAt: 456,
      messageId: 'hub-message-1',
      conversationId: 'staff-chat',
      parentMessageId: 'staff-parent',
      inputMessageId: 'hub-input-row',
    },
  });
  expect(getContinuationEvidence).toHaveBeenCalledWith({
    capability: directAck,
    userId: 'user-1',
  });
});

it('records a failed Agent execution without requiring a local assistant message', async () => {
  const continuation = {
    deliveryId,
    executionId: 'social-run-failed',
    status: 'failed' as const,
    outcome: 'failed' as const,
    sourceId: 'social-hub-continue',
    deliveryStatus: 'succeeded' as const,
    attempt: 2,
    generationCreatedAt: 321,
    settledAt: 654,
    conversationId: 'staff-chat',
    parentMessageId: 'staff-parent',
    inputMessageId: 'hub-input-row',
  };
  const { authority } = createAuthority({
    getContinuationEvidence: jest.fn(async () => continuation),
  });
  const directAck = {
    ...capability,
    executionId: continuation.executionId,
    executionMode: 'continue' as const,
    executionStatus: continuation.status,
    executionOutcome: continuation.outcome,
    deliveryId: continuation.deliveryId,
    sourceId: continuation.sourceId,
    deliveryStatus: continuation.deliveryStatus,
    attempt: continuation.attempt,
    generationCreatedAt: continuation.generationCreatedAt,
    settledAt: continuation.settledAt,
    conversationId: continuation.conversationId,
    parentMessageId: continuation.parentMessageId,
    inputMessageId: continuation.inputMessageId,
  };
  await expect(authority(directAck)).resolves.toMatchObject({
    acceptedContinue: {
      status: 'failed',
      outcome: 'failed',
      executionId: 'social-run-failed',
    },
  });
});

it('authorizes the continuation connector receipt without requiring a chat reply', async () => {
  const getContinuationEvidence = jest.fn(async () => ({ deliveryId, executionId: null }));
  const { authority } = createAuthority({ getContinuationEvidence });
  const connectorCapability = {
    ...capability,
    kind: 'connector_persisted' as const,
    actorType: 'connector' as const,
    actorId: 'riverchat-social-api',
    executionId: null,
    executionMode: undefined,
    executionStatus: undefined,
    executionOutcome: undefined,
    deliveryId: undefined,
    sourceId: undefined,
    deliveryStatus: undefined,
    attempt: undefined,
    generationCreatedAt: undefined,
    settledAt: undefined,
  };

  await expect(authority(connectorCapability)).resolves.toMatchObject({
    inbox: { connectorReceiptState: 'pending' },
    acceptedFire: null,
  });
});
