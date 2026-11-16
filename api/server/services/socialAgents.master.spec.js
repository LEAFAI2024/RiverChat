const mockAttempts = {
  get: jest.fn(),
  begin: jest.fn(),
  markAccepted: jest.fn(),
  markNotSent: jest.fn(),
  findRoute: jest.fn(),
  pinReceiveParent: jest.fn(),
  clearReceiveParent: jest.fn(),
};
const mockPrincipal = { getActivePlatform: jest.fn() };
const mockDb = {
  getAgent: jest.fn(),
  getConvo: jest.fn(),
  getMessage: jest.fn(),
  getUniqueActiveSocialHubAddressByAddress: jest.fn(),
  getMessages: jest.fn(),
};
const mockJob = jest.fn();
const mockSubmit = jest.fn();
const mockSendEvidence = { value: null };
const mockGetTriggerDelivery = jest.fn();
const mockEnqueueTrigger = jest.fn();
const mockWaitForGenerationSettled = jest.fn();
const mockAuthorizeSocialContinuation = jest.fn(async () => true);
const mockSendAgentReceipt = jest.fn();
const mockReceiptError = { value: null };
const mockHubMessage = {};
const mockHubSource = {};

jest.mock('~/models', () => mockDb);
jest.mock('~/server/services/Agents/triggers', () => ({
  authorizeSocialReceive: jest.fn(async () => true),
  authorizeSocialContinuation: (...args) => mockAuthorizeSocialContinuation(...args),
  enqueueAgentTrigger: (...args) => mockEnqueueTrigger(...args),
  getAgentTriggerDelivery: (...args) => mockGetTriggerDelivery(...args),
  getSocialModelResult: jest.fn(),
  registerSocialAgentService: jest.fn(),
}));
jest.mock('~/server/middleware', () => ({ checkBan: jest.fn() }));
jest.mock('@librechat/data-schemas', () => ({
  AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1: 'social_agent_hub_v1',
  runAsSystem: (fn) => fn(),
  tenantStorage: { run: (_scope, fn) => fn() },
  createSocialReplyAttemptMethods: () => mockAttempts,
  createSocialAgentPrincipalMethods: () => mockPrincipal,
}));
jest.mock('@librechat/api', () => ({
  createSocialProofLoader: jest.requireActual('../../../packages/api/src/social/proof')
    .createSocialProofLoader,
  createMasterConversationSender: jest.requireActual('../../../packages/api/src/social/masterSend')
    .createMasterConversationSender,
  createSocialContinuation: jest.requireActual('../../../packages/api/src/social/continuation')
    .createSocialContinuation,
  createAgentTriggerEnvelope: jest.requireActual(
    '../../../packages/api/src/agents/triggers/envelope',
  ).createAgentTriggerEnvelope,
  withSocialSendStage: (_stage, fn) => fn(),
  getAgentTriggerIdempotencyKey: jest.requireActual(
    '../../../packages/api/src/agents/triggers/envelope',
  ).getAgentTriggerIdempotencyKey,
  parseAgentTriggerEnvelope: jest.requireActual(
    '../../../packages/api/src/agents/triggers/envelope',
  ).parseAgentTriggerEnvelope,
  findSingleSocialChatHead: (messages) => messages.at(-1)?.messageId,
  allowsVerifiedChatRoute: jest.fn(() => true),
  canReceiveSocialForUser: jest.fn(async () => true),
  createHubDirectAgentMessageFetcher:
    ({ onVerifiedSource }) =>
    async () => {
      onVerifiedSource?.(mockHubSource);
      return mockHubMessage;
    },
  GenerationJobManager: { getJob: (...args) => mockJob(...args) },
  waitForGenerationSettled: (...args) => mockWaitForGenerationSettled(...args),
  createDirectAgentCapabilityAuthority: () => async () => ({ decision: 'allow' }),
  createDirectAgentReceiveAuthority: () => jest.fn(),
  createDirectAgentReceiptAuthority: () => jest.fn(),
  createDirectAgentReceiptIssuer:
    ({ loadEvidence, authorize }) =>
    async (workloadId, messageId, kind) => {
      try {
        const evidence = await loadEvidence(workloadId, messageId);
        if (!evidence || !(await authorize(evidence)))
          throw new Error('DIRECT_RECEIPT_NOT_AUTHORIZED');
        return `${kind}:${messageId}`;
      } catch (error) {
        mockReceiptError.value = error;
        throw error;
      }
    },
  sendAgentReceipt: (...args) => mockSendAgentReceipt(...args),
  getHubOidcKey: () => ({ keyId: 'receipt-test-key' }),
  createHubOpenIMUserProvisionClient: () => jest.fn(),
  createHubOpenIMUserSessionClient: () => jest.fn(),
  createPlatformSocialAgentProvisioner: () => jest.fn(),
  createHubDirectAgentSender:
    ({ loadAuthorizedEvidence }) =>
    async (request) => {
      mockSendEvidence.value = await loadAuthorizedEvidence('riverchat-social-api', request);
      if (!mockSendEvidence.value) throw new Error('DENIED');
      return mockSubmit(request);
    },
}));

process.env.SOCIAL_TENANT_ID = 'tenant';
process.env.SOCIAL_HUB_API_BASE_URL = 'http://localhost';
beforeEach(() => {
  jest.clearAllMocks();
  let stored = null;
  mockAttempts.get.mockImplementation(async () => stored);
  mockAttempts.begin.mockImplementation(async (input) => {
    stored = { ...input, state: 'sending' };
    return 'started';
  });
  mockAttempts.markAccepted.mockImplementation(async ({ messageId }) => {
    stored = { ...stored, state: 'accepted', messageId };
    return 'accepted';
  });
  mockAttempts.markNotSent.mockImplementation(async () => {
    if (!stored || stored.state !== 'sending') return 'unknown';
    stored = { ...stored, state: 'not_sent' };
    return 'released';
  });
  mockDb.getConvo.mockImplementation(async (_user, id) => ({
    user: 'user',
    tenantId: 'tenant',
    endpoint: 'agents',
    agent_id: id === 'master' ? 'master-agent' : 'staff',
  }));
  mockDb.getAgent.mockImplementation(async ({ id }) => ({ _id: id, id }));
  mockDb.getMessages.mockResolvedValue([
    { messageId: 'staff-response', parentMessageId: 'hub-input' },
  ]);
  mockDb.getMessage.mockImplementation(async ({ messageId }) =>
    messageId === 'reply'
      ? {
          user: 'user',
          tenantId: 'tenant',
          conversationId: 'master',
          messageId,
          parentMessageId: 'question',
          isCreatedByUser: false,
          isUserSubmitted: false,
          error: false,
          unfinished: false,
          text: 'saved reply',
        }
      : {
          user: 'user',
          tenantId: 'tenant',
          conversationId: 'master',
          messageId,
          isCreatedByUser: true,
        },
  );
  mockJob.mockResolvedValue({
    status: 'complete',
    metadata: {
      userId: 'user',
      tenantId: 'tenant',
      conversationId: 'master',
      agent_id: 'master-agent',
      responseMessageId: 'reply',
    },
  });
  mockPrincipal.getActivePlatform.mockImplementation(async ({ agentId }) => ({
    state: 'active',
    ownerUserId: null,
    instanceId: agentId,
    definitionId: agentId,
    principalId: agentId,
    openIMUserId: agentId,
    revision: 1,
  }));
  mockDb.getUniqueActiveSocialHubAddressByAddress.mockImplementation(async ({ hubAddress }) => ({
    status: 'found',
    record: { status: 'active', openIMUserId: hubAddress.slice(6), hubAddress },
  }));
  mockSubmit.mockResolvedValue({ status: 'accepted', messageId: 'hub' });
  mockGetTriggerDelivery.mockReset();
  mockEnqueueTrigger.mockReset();
  mockWaitForGenerationSettled.mockReset().mockResolvedValue(true);
  mockSendAgentReceipt.mockReset().mockResolvedValue(undefined);
  mockSendEvidence.value = null;
  mockReceiptError.value = null;
});

it('waits for the queued Agent run before reading its saved model result', async () => {
  const identity = {
    tenantId: 'tenant',
    userId: 'user',
    deliveryKey: 'delivery-key',
    deliveryId: 'delivery-id',
    sourceId: 'source-id',
    messageId: 'message-id',
    agentId: 'agent-a',
  };
  const result = {
    status: 'complete',
    text: 'Message prepared by Agent A',
    responseMessageId: 'response-id',
    conversationId: 'conversation-id',
  };
  mockGetTriggerDelivery.mockResolvedValue({
    status: 'succeeded',
    result: {
      mode: 'fire',
      status: 'started',
      conversationId: 'conversation-id',
      generationCreatedAt: 123,
    },
  });
  const triggerService = require('~/server/services/Agents/triggers');
  triggerService.getSocialModelResult.mockResolvedValue(result);
  let finishGeneration;
  mockWaitForGenerationSettled.mockReturnValue(
    new Promise((resolve) => {
      finishGeneration = resolve;
    }),
  );

  const { waitForSocialModelResult } = require('./socialAgents');
  const pendingResult = waitForSocialModelResult(identity, 'delivery-key', 10_000);
  await Promise.resolve();
  await Promise.resolve();

  expect(mockWaitForGenerationSettled).toHaveBeenCalledWith(
    expect.anything(),
    'conversation-id',
    expect.objectContaining({
      generationCreatedAt: 123,
      recheckMs: 1000,
      maxWaitMs: expect.any(Number),
    }),
  );
  expect(triggerService.getSocialModelResult).not.toHaveBeenCalled();
  finishGeneration(true);
  await expect(pendingResult).resolves.toBe(result);
  expect(triggerService.getSocialModelResult).toHaveBeenCalledWith(identity);
});

it('forwards only the completed sender Agent output with its persisted execution evidence', async () => {
  const ownerUserId = '507f1f77bcf86cd799439011';
  const requestId = '8c3f2e19-4d4a-4f0d-a3b7-f85956b80588';
  const result = {
    status: 'complete',
    text: 'Message prepared by Agent A',
    responseMessageId: 'persisted-response-id',
    conversationId: 'sender-conversation',
  };
  mockDb.getAgent.mockImplementation(async ({ id }) => ({
    _id: id,
    id,
    author: ownerUserId,
    tenantId: 'tenant',
  }));
  mockEnqueueTrigger.mockResolvedValue({ status: 'accepted', deliveryKey: 'delivery-key' });
  mockGetTriggerDelivery.mockResolvedValue({
    status: 'succeeded',
    result: {
      mode: 'fire',
      status: 'started',
      conversationId: result.conversationId,
      streamId: 'sender-stream',
      generationCreatedAt: 123,
    },
  });
  const triggerService = require('~/server/services/Agents/triggers');
  triggerService.getSocialModelResult.mockResolvedValue(result);

  const { sendHubMessageFromSavedAgent } = require('./socialAgents');
  const sent = await sendHubMessageFromSavedAgent({
    tenantId: 'tenant',
    senderAgentId: 'agent-a',
    recipientAgentId: 'agent-b',
    requestId,
    requestedAt: Date.now(),
    text: 'POC request text',
  });

  expect(sent).toMatchObject({ status: 'accepted', messageId: 'hub' });
  expect(mockEnqueueTrigger).toHaveBeenCalledWith(
    expect.objectContaining({
      input:
        'Return the message below as plain text, exactly as written. Do not use tools or add commentary.\n\nPOC request text',
      target: { agentId: 'agent-a' },
    }),
    expect.objectContaining({ requiredWorkerCapability: 'social_agent_hub_v1' }),
  );
  expect(mockWaitForGenerationSettled).toHaveBeenCalledWith(
    expect.anything(),
    'sender-conversation',
    expect.objectContaining({ generationCreatedAt: 123 }),
  );
  expect(mockSubmit).toHaveBeenCalledWith(
    expect.objectContaining({
      body: 'Message prepared by Agent A',
      recipient: expect.objectContaining({ principalId: 'agent-b' }),
    }),
  );
  expect(mockSendEvidence.value).toMatchObject({
    principalId: 'agent-a',
    executionId: 'persisted-response-id',
  });
});

it('returns unknown when the queued Agent run never starts before timeout', async () => {
  const identity = { tenantId: 'tenant', userId: 'user' };
  mockGetTriggerDelivery.mockResolvedValue({ status: 'pending' });
  const triggerService = require('~/server/services/Agents/triggers');
  const { waitForSocialModelResult } = require('./socialAgents');

  await expect(waitForSocialModelResult(identity, 'delivery-key', 0)).resolves.toEqual({
    status: 'unknown',
  });
  expect(triggerService.getSocialModelResult).not.toHaveBeenCalled();
  expect(mockWaitForGenerationSettled).not.toHaveBeenCalled();
});

it('keeps an unfinished result unconfirmed when generation settlement times out', async () => {
  const identity = { tenantId: 'tenant', userId: 'user' };
  const pending = { status: 'pending' };
  mockGetTriggerDelivery.mockResolvedValue({
    status: 'succeeded',
    result: {
      mode: 'fire',
      status: 'started',
      conversationId: 'conversation-id',
      generationCreatedAt: 123,
    },
  });
  mockWaitForGenerationSettled.mockResolvedValue(false);
  const triggerService = require('~/server/services/Agents/triggers');
  triggerService.getSocialModelResult.mockResolvedValue(pending);
  const { waitForSocialModelResult } = require('./socialAgents');

  await expect(waitForSocialModelResult(identity, 'delivery-key', 10_000)).resolves.toBe(pending);
  expect(triggerService.getSocialModelResult).toHaveBeenCalledWith(identity);
});

it('synthetic direct fire triggers the saved Agent and records internal ACK without messaging A', async () => {
  const ownerUserId = '507f1f77bcf86cd799439011';
  const message = {
    id: 'synthetic-hub-message',
    status: 'connector_persisted',
    body: 'run the saved Agent action',
    createdAt: '2026-11-15T00:00:00.000Z',
    senderPrincipalId: 'agent-a',
    senderPrincipalType: 'agent',
    senderOwnerId: null,
    senderProjectId: null,
    senderProjectScope: 'unscoped',
    senderOrganizationId: null,
    senderOrganizationScope: 'unscoped',
    sender: 'agent:agent-a',
    recipient: 'agent:staff',
    recipientPrincipalId: 'staff',
    recipientPrincipalType: 'agent',
  };
  Object.assign(mockHubMessage, message);
  Object.assign(mockHubSource, {
    messageAuthorization: {
      sender: {
        principalId: 'agent-a',
        agentAuthorization: { mode: 'direct', executionId: 'fire' },
      },
    },
  });
  mockDb.getAgent.mockImplementation(async ({ id }) => ({ _id: id, id, author: ownerUserId }));
  const { createAgentTriggerEnvelope, getAgentTriggerIdempotencyKey } = jest.requireActual(
    '../../../packages/api/src/agents/triggers/envelope',
  );
  const deliveryId = `hub_${require('node:crypto')
    .createHash('sha256')
    .update(JSON.stringify(['tenant', 'staff', message.id]))
    .digest('hex')}`;
  const envelope = createAgentTriggerEnvelope({
    mode: 'fire',
    requestId: 'd1cf9611-9911-4e3c-8da3-09a8e03618f0',
    deliveryId,
    receivedAt: Date.now(),
    principal: { id: ownerUserId, tenantId: 'tenant' },
    event: {
      id: message.id,
      type: 'messenger_hub.message',
      occurredAt: Date.parse(message.createdAt),
      source: { id: 'hub-direct-agent', type: 'messenger_hub' },
    },
    target: { agentId: 'staff' },
    input: message.body,
  });
  const deliveryKey = getAgentTriggerIdempotencyKey(envelope);
  const terminalDelivery = {
    deliveryKey,
    attempts: 1,
    status: 'succeeded',
    requiredWorkerCapability: 'social_agent_hub_v1',
    envelope,
    result: {
      mode: 'fire',
      status: 'started',
      conversationId: 'staff-chat',
      streamId: 'staff-stream',
      generationCreatedAt: 123,
    },
    handling: {
      status: 'applied',
      conversationId: 'staff-chat',
      streamId: 'staff-stream',
      generationCreatedAt: 123,
      settledAt: new Date(456),
    },
  };
  const pendingDelivery = {
    ...terminalDelivery,
    handling: {
      ...terminalDelivery.handling,
      status: 'started',
      settledAt: undefined,
    },
  };
  mockGetTriggerDelivery
    .mockResolvedValueOnce(pendingDelivery)
    .mockResolvedValueOnce(pendingDelivery)
    .mockResolvedValue(terminalDelivery);
  mockEnqueueTrigger.mockResolvedValue({ status: 'accepted', deliveryKey });
  const triggerService = require('~/server/services/Agents/triggers');
  triggerService.getSocialModelResult.mockResolvedValue({ status: 'unknown' });

  const previousPrivateKey = process.env.SOCIAL_HUB_OIDC_PRIVATE_KEY;
  process.env.SOCIAL_HUB_OIDC_PRIVATE_KEY = 'test-only-key';
  try {
    const { runHubMessageForSavedAgent } = require('./socialAgents');
    const selector = { tenantId: 'tenant', agentId: 'staff' };
    const firstAttempt = await runHubMessageForSavedAgent(selector, message.id);
    expect(firstAttempt).toMatchObject({ status: 'pending', connectorReceipt: 'confirmed' });
    expect(mockSendAgentReceipt.mock.calls.map(([input]) => input.kind)).toEqual([
      'connector_persisted',
    ]);
    const result = await runHubMessageForSavedAgent(selector, message.id);

    expect(mockEnqueueTrigger).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'fire', input: message.body, target: { agentId: 'staff' } }),
      expect.objectContaining({ requiredWorkerCapability: 'social_agent_hub_v1' }),
    );
    expect(result).toMatchObject({
      deliveryId,
      status: 'complete',
      connectorReceipt: 'confirmed',
      agentAck: 'confirmed',
    });
    expect(result).not.toHaveProperty('response');
    expect(result).not.toHaveProperty('reply');
    expect(result).not.toHaveProperty('replyStatus');
    expect(mockSendAgentReceipt.mock.calls.map(([input]) => input.kind)).toEqual([
      'connector_persisted',
      'connector_persisted',
      'agent_ack',
    ]);
    expect(triggerService.getSocialModelResult).not.toHaveBeenCalled();
    expect(mockSubmit).not.toHaveBeenCalled();
    expect(mockReceiptError.value).toBeNull();
  } finally {
    if (previousPrivateKey === undefined) delete process.env.SOCIAL_HUB_OIDC_PRIVATE_KEY;
    else process.env.SOCIAL_HUB_OIDC_PRIVATE_KEY = previousPrivateKey;
  }
});
