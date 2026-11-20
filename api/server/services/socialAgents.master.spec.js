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
const mockCheckDirectAgentCapability = jest.fn();
const mockDb = {
  getAgent: jest.fn(),
  getConvo: jest.fn(),
  getMessage: jest.fn(),
  getUniqueActiveSocialHubAddressByAddress: jest.fn(),
  getMessages: jest.fn(),
  saveMessage: jest.fn(),
  appendConvoMessageReference: jest.fn(),
  saveConvo: jest.fn(),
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
const mockLogger = { error: jest.fn() };
const mockProvisionSocialAgent = jest.fn();

jest.mock('~/models', () => mockDb);
jest.mock('~/server/services/Agents/triggers', () => ({
  authorizeSocialReceive: jest.fn(async () => true),
  authorizeSocialContinuation: (...args) => mockAuthorizeSocialContinuation(...args),
  enqueueAgentTrigger: (...args) => mockEnqueueTrigger(...args),
  getAgentTriggerDelivery: (...args) => mockGetTriggerDelivery(...args),
  getSocialModelResult: jest.fn(),
  registerSocialContinuationHost: jest.fn(),
  registerSocialAgentService: jest.fn(),
}));
jest.mock('~/server/middleware', () => ({ checkBan: jest.fn() }));
jest.mock('~/server/services/UserErasureAuthority', () =>
  jest.fn(async () => ({ kind: 'tenant', tenantId: 'tenant' })),
);
jest.mock('~/server/services/leaf', () => ({
  findNativeUser: jest.fn(async (id) => ({ _id: id, provider: 'leaf', tenantId: 'tenant' })),
  checkBan: jest.fn(),
  canUseSpecialAgent: jest.fn(async () => true),
  readRoleForRequest: jest.fn(),
  verifySocialPinnedChat: jest.fn(async () => true),
}));
jest.mock('@librechat/data-schemas', () => ({
  AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1: 'social_agent_hub_v1',
  logger: mockLogger,
  runAsSystem: (fn) => fn(),
  tenantStorage: new (require('node:async_hooks').AsyncLocalStorage)(),
  createUserErasurePrincipalReader: () => async (id) => ({ id, provider: 'leaf' }),
  createSocialReplyAttemptMethods: () => mockAttempts,
  createSocialChatMessageWriter: jest.requireActual(
    '../../../packages/data-schemas/src/methods/socialChatMessage',
  ).createSocialChatMessageWriter,
  createSocialAgentPrincipalMethods: () => mockPrincipal,
}));
jest.mock('@librechat/api', () => ({
  ...jest.requireActual('../../../packages/api/src/social/masterReceive'),
  createSocialProofLoader: jest.requireActual('../../../packages/api/src/social/proof')
    .createSocialProofLoader,
  createMasterConversationSender: jest.requireActual('../../../packages/api/src/social/masterSend')
    .createMasterConversationSender,
  createSocialContinuation: jest.requireActual('../../../packages/api/src/social/continuation')
    .createSocialContinuation,
  SOCIAL_CONTINUATION_SOURCE: jest.requireActual(
    '../../../packages/api/src/agents/triggers/envelope',
  ).SOCIAL_CONTINUATION_SOURCE,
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
  findSingleSocialChatHead: (messages) => messages.at(-1)?.messageId ?? null,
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
  createDirectAgentCapabilityAuthority:
    () =>
    (...args) =>
      mockCheckDirectAgentCapability(...args),
  createDirectAgentReceiveAuthority: () => jest.fn(),
  createDirectAgentReceiptAuthority: () => jest.fn(),
  readDirectFireReceiptExecution: jest.requireActual(
    '../../../packages/api/src/social/directAgentReceiptAuthority',
  ).readDirectFireReceiptExecution,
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
  createPlatformSocialAgentProvisioner: () => mockProvisionSocialAgent,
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
  mockDb.getAgent.mockImplementation(async ({ id, tenantId }) => ({ _id: id, id, tenantId }));
  mockDb.getMessages.mockResolvedValue([
    { messageId: 'staff-response', parentMessageId: 'hub-input' },
  ]);
  mockDb.saveMessage.mockImplementation(async (context, message) => ({
    ...message,
    _id: 'saved-social-message',
    user: context.userId,
  }));
  mockDb.appendConvoMessageReference.mockResolvedValue({ conversationId: 'staff-chat' });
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
    tenantId: 'tenant',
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
    record: { status: 'active', tenantId: 'tenant', openIMUserId: hubAddress.slice(6), hubAddress },
  }));
  mockCheckDirectAgentCapability.mockReset().mockResolvedValue({
    decision: 'allow',
    policyRevision: 'tenant:policy-1',
  });
  mockSubmit.mockResolvedValue({ status: 'accepted', messageId: 'hub' });
  mockGetTriggerDelivery.mockReset();
  mockEnqueueTrigger.mockReset();
  mockWaitForGenerationSettled.mockReset().mockResolvedValue(true);
  mockSendAgentReceipt.mockReset().mockResolvedValue(undefined);
  mockSendEvidence.value = null;
  mockReceiptError.value = null;
  mockProvisionSocialAgent.mockReset();
});

it('authorizes Hub direct Agent create and dispatch against current Agent mappings and policy', async () => {
  const { authorizeHubV2 } = require('./socialAgents');
  const request = {
    action: 'message.create',
    subject: 'agent-a',
    sessionRefHash: null,
    tenantId: 'tenant',
    hubAddress: 'agent:agent-a',
    targetAddress: 'agent:agent-b',
    projectId: null,
    senderPrincipalId: 'agent-a',
    senderPrincipalType: 'agent',
    senderOwnerId: null,
    senderOrganizationId: null,
    senderOrganizationScope: 'unscoped',
    senderProjectScope: 'unscoped',
    recipientTenantId: 'tenant',
    recipientPrincipalId: 'agent-b',
    recipientProjectId: null,
    recipientProjectScope: 'unscoped',
    senderAgentAuthorization: {
      mode: 'direct',
      agentId: 'agent-a',
      definitionId: 'agent-a',
      agentRevision: 1,
      executionId: 'execution-a-1',
      scope: 'send',
      projectScope: 'unscoped',
      projectId: null,
    },
  };
  const created = await authorizeHubV2(request);
  expect(created).toMatchObject({
    policyVersion: 'tenant:policy-1',
    senderBinding: { principalId: 'agent-a', ownerId: null, hubAddress: 'agent:agent-a' },
    recipientBinding: { principalId: 'agent-b', ownerId: null, hubAddress: 'agent:agent-b' },
  });
  expect(mockCheckDirectAgentCapability).toHaveBeenLastCalledWith(
    expect.objectContaining({
      actor: expect.objectContaining({
        principal: {
          id: 'agent-a',
          type: 'agent',
          ownerId: null,
          organizationId: null,
          organizationScope: 'unscoped',
        },
        agentAuthorization: expect.objectContaining({ executionId: 'execution-a-1' }),
      }),
      operation: expect.objectContaining({ action: 'message.create', stage: 'request' }),
    }),
  );

  const dispatch = await authorizeHubV2({
    ...request,
    action: 'message.dispatch',
    messageId: 'hub-message-a-1',
  });
  expect(dispatch).toMatchObject({
    senderOpenIMUserId: 'agent-a',
    recipientOpenIMUserId: 'agent-b',
  });
  expect(mockCheckDirectAgentCapability).toHaveBeenLastCalledWith(
    expect.objectContaining({
      operation: expect.objectContaining({
        action: 'message.dispatch',
        stage: 'dispatch',
        messageId: 'hub-message-a-1',
      }),
    }),
  );

  mockCheckDirectAgentCapability.mockResolvedValueOnce(null);
  await expect(authorizeHubV2(request)).resolves.toBeNull();
  await expect(authorizeHubV2({ ...request, targetAddress: 'agent:other' })).resolves.toBeNull();
});

it('sends the tool-provided text directly without starting another Agent run', async () => {
  const ownerUserId = '507f1f77bcf86cd799439011';
  const requestId = '8c3f2e19-4d4a-4f0d-a3b7-f85956b80588';
  const text = '  測試訊息！ A→B, ok?\n第二行  ';
  mockDb.getAgent.mockImplementation(async ({ id }) => ({
    _id: id,
    id,
    author: ownerUserId,
    tenantId: 'tenant',
  }));

  const { sendHubMessageFromSavedAgent } = require('./socialAgents');
  const sent = await sendHubMessageFromSavedAgent({
    tenantId: 'tenant',
    senderAgentId: 'agent-a',
    recipientAgentId: 'agent-b',
    requestId,
    requestedAt: Date.now(),
    text,
  });

  expect(sent).toMatchObject({ status: 'accepted', messageId: 'hub' });
  expect(mockEnqueueTrigger).not.toHaveBeenCalled();
  expect(mockWaitForGenerationSettled).not.toHaveBeenCalled();
  expect(mockSubmit).toHaveBeenCalledWith(
    expect.objectContaining({
      body: text,
      recipient: expect.objectContaining({ principalId: 'agent-b' }),
    }),
  );
  expect(mockSendEvidence.value).toMatchObject({
    principalId: 'agent-a',
    executionId: requestId,
  });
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
  mockDb.getAgent.mockImplementation(async ({ id }) => ({
    _id: id,
    id,
    author: ownerUserId,
    tenantId: 'tenant',
  }));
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
  };
  mockGetTriggerDelivery.mockResolvedValue(terminalDelivery);
  mockEnqueueTrigger.mockResolvedValue({ status: 'accepted', deliveryKey });
  const triggerService = require('~/server/services/Agents/triggers');
  triggerService.getSocialModelResult
    .mockResolvedValueOnce({ status: 'pending' })
    .mockResolvedValue({
      status: 'complete',
      conversationId: 'staff-chat',
      responseMessageId: 'staff-response',
      text: 'Saved Staff response',
      completedAt: 456,
    });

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
    expect(triggerService.getSocialModelResult).toHaveBeenCalledWith(
      expect.objectContaining({ deliveryKey, deliveryId, messageId: message.id, agentId: 'staff' }),
    );
    expect(mockSubmit).not.toHaveBeenCalled();
    expect(mockReceiptError.value).toBeNull();
  } finally {
    if (previousPrivateKey === undefined) delete process.env.SOCIAL_HUB_OIDC_PRIVATE_KEY;
    else process.env.SOCIAL_HUB_OIDC_PRIVATE_KEY = previousPrivateKey;
  }
});

it('authorizes legacy LEAF chats without stored tenant fields only in the configured tenant', async () => {
  const ownerUserId = '507f1f77bcf86cd799439011';
  const leaf = require('~/server/services/leaf');
  require('~/server/services/UserErasureAuthority').mockResolvedValueOnce({ kind: 'absent' });
  leaf.findNativeUser.mockResolvedValueOnce({ _id: ownerUserId, provider: 'leaf' });
  mockDb.getConvo.mockImplementation(async (user, conversationId) => ({
    user,
    conversationId,
    agent_id: conversationId === 'master-chat' ? 'master' : 'staff',
  }));

  const proof = {
    tenantId: 'tenant',
    ownerUserId,
    conversationId: 'staff-chat',
    sourceConversationId: 'master-chat',
    agentId: 'staff',
    senderAgentId: 'master',
    sessionHash: 'a'.repeat(64),
  };
  const { authorizeSocialContinuation } = require('./socialAgents');

  await expect(authorizeSocialContinuation(proof)).resolves.toBe(true);

  mockDb.getConvo.mockImplementation(async (user, conversationId) => ({
    user,
    conversationId,
    tenantId: 'another-tenant',
    agent_id: conversationId === 'master-chat' ? 'master' : 'staff',
  }));
  await expect(authorizeSocialContinuation(proof)).resolves.toBe(false);
});

it('persists a routed Hub message in the recipient Agent chat before its connector receipt', async () => {
  const message = {
    id: 'routed-hub-message',
    status: 'accepted',
    body: 'one-way message to Staff',
    createdAt: '2026-11-15T00:00:00.000Z',
    senderPrincipalId: 'master',
    senderPrincipalType: 'agent',
    senderOwnerId: null,
    senderProjectId: null,
    senderProjectScope: 'unscoped',
    senderOrganizationId: null,
    senderOrganizationScope: 'unscoped',
    sender: 'agent:master',
    recipient: 'agent:staff',
    recipientPrincipalId: 'staff',
    recipientPrincipalType: 'agent',
  };
  const ownerUserId = '507f1f77bcf86cd799439011';
  const erasureAuthority = require('~/server/services/UserErasureAuthority');
  const leaf = require('~/server/services/leaf');
  const previousErasureImplementation = erasureAuthority.getMockImplementation();
  const previousNativeUserImplementation = leaf.findNativeUser.getMockImplementation();
  erasureAuthority.mockImplementation(async () => ({ kind: 'absent' }));
  leaf.findNativeUser.mockImplementation(async () => ({
    _id: ownerUserId,
    provider: 'leaf',
  }));
  const responseMessageId = 'c2dc889e-b29e-4e8d-99b2-73502ac9b381';
  const route = {
    tenantId: 'tenant',
    ownerUserId,
    deliveryId: 'reply-delivery-id',
    state: 'accepted',
    messageId: message.id,
    route: {
      sourceConversationId: 'master-chat',
      targetConversationId: 'staff-chat',
      responseMessageId,
      senderAgentId: 'master',
      recipientAgentId: 'staff',
      leafSessionHash: 'a'.repeat(64),
    },
  };
  mockAttempts.pinReceiveParent.mockImplementation(async ({ parentMessageId }) => {
    route.receiveParentMessageId = parentMessageId;
    return parentMessageId;
  });
  const source = {
    messageId: message.id,
    recipientBinding: { principalId: 'staff' },
    messageAuthorization: {
      sender: {
        tenantId: 'tenant',
        principalId: 'master',
        agentAuthorization: {
          mode: 'direct',
          agentId: 'master',
          executionId: `rc-chat:${responseMessageId}`,
        },
      },
    },
  };
  Object.assign(mockHubMessage, message);
  Object.assign(mockHubSource, source);
  mockAttempts.findRoute.mockResolvedValue(route);
  mockDb.getConvo.mockImplementation(async (user, conversationId) => ({
    user,
    agent_id: conversationId === 'master-chat' ? 'master' : 'staff',
  }));
  mockDb.getAgent.mockImplementation(async ({ id }) => ({
    _id: id,
    id,
    author: ownerUserId,
    tenantId: 'tenant',
  }));
  mockDb.getMessages.mockResolvedValue([]);
  mockEnqueueTrigger.mockResolvedValue({ status: 'pending', deliveryKey: 'social-delivery-key' });
  const digest = require('node:crypto')
    .createHash('sha256')
    .update(JSON.stringify(['tenant', ownerUserId, message.id]))
    .digest('hex');
  const chatMessageId = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`;
  let saved;
  mockDb.getMessage.mockImplementation(async ({ user, messageId }) => {
    const scope = require('@librechat/data-schemas').tenantStorage.getStore();
    if (
      user === ownerUserId &&
      messageId === chatMessageId &&
      scope?.nativeDataScope?.kind === 'absent'
    )
      return saved ?? null;
    return null;
  });
  mockDb.saveMessage.mockImplementation(async (context, input) => {
    saved = { ...input, _id: 'saved-social-message', user: context.userId };
    return saved;
  });
  const oldPrivateKey = process.env.SOCIAL_HUB_OIDC_PRIVATE_KEY;
  process.env.SOCIAL_HUB_OIDC_PRIVATE_KEY = 'test-only-key';
  try {
    const result = await require('./socialAgents').runHubMessageForSavedAgent(
      { tenantId: 'tenant', agentId: 'staff' },
      message.id,
    );
    expect(result).toMatchObject({ status: 'received', connectorReceipt: 'confirmed' });
    expect(saved).toMatchObject({
      conversationId: 'staff-chat',
      isCreatedByUser: false,
      sender: 'agent:master',
      text: message.body,
    });
    expect(saved).not.toHaveProperty('tenantId');
    expect(mockDb.appendConvoMessageReference).toHaveBeenCalledWith(
      ownerUserId,
      'staff-chat',
      'saved-social-message',
    );
    expect(require('~/server/services/leaf').verifySocialPinnedChat).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: ownerUserId,
        conversationId: 'staff-chat',
        senderAgentId: 'master',
        recipientAgentId: 'staff',
      }),
    );
    expect(mockSendAgentReceipt.mock.calls.map(([input]) => input.kind)).toEqual([
      'connector_persisted',
    ]);
    expect(mockAttempts.pinReceiveParent).toHaveBeenCalledWith({
      tenantId: 'tenant',
      ownerUserId,
      deliveryId: 'reply-delivery-id',
      messageId: message.id,
      parentMessageId: '00000000-0000-0000-0000-000000000000',
    });
    const firstContinuation = mockEnqueueTrigger.mock.calls[0][0];
    expect(firstContinuation).toMatchObject({
      mode: 'continue',
      input: message.body,
      target: {
        agentId: 'staff',
        conversationId: 'staff-chat',
        parentMessageId: '00000000-0000-0000-0000-000000000000',
      },
    });
    route.receiveParentMessageId = undefined;
    const headFailure = new Error('SOCIAL_CHAT_BUSY');
    mockDb.getMessages.mockRejectedValueOnce(headFailure);
    await expect(
      require('./socialAgents').runHubMessageForSavedAgent(
        { tenantId: 'tenant', agentId: 'staff' },
        message.id,
      ),
    ).rejects.toBe(headFailure);
    expect(mockLogger.error).toHaveBeenLastCalledWith(
      '[Social] OPENIM_AGENT_RECEIVE_STAGE_FAILED stage=resolve_continuation_head failure_code=SOCIAL_CHAT_BUSY failure_type=OtherError',
    );
    const privateFailure = new Error('private-message-body and private diagnostic');
    mockAttempts.pinReceiveParent.mockRejectedValueOnce(privateFailure);
    await expect(
      require('./socialAgents').runHubMessageForSavedAgent(
        { tenantId: 'tenant', agentId: 'staff' },
        message.id,
      ),
    ).rejects.toBe(privateFailure);
    expect(mockLogger.error).toHaveBeenCalledWith(
      '[Social] OPENIM_AGENT_RECEIVE_STAGE_FAILED stage=pin_receive_parent failure_code=UNCLASSIFIED failure_type=OtherError',
    );
    expect(JSON.stringify(mockLogger.error.mock.calls)).not.toContain('private-message-body');
    const { ZodError } = require('zod');
    const zodFailure = new ZodError([{ code: 'custom', path: [], message: 'private zod detail' }]);
    mockAttempts.pinReceiveParent.mockRejectedValueOnce(zodFailure);
    await expect(
      require('./socialAgents').runHubMessageForSavedAgent(
        { tenantId: 'tenant', agentId: 'staff' },
        message.id,
      ),
    ).rejects.toBe(zodFailure);
    expect(mockLogger.error).toHaveBeenLastCalledWith(
      '[Social] OPENIM_AGENT_RECEIVE_STAGE_FAILED stage=pin_receive_parent failure_code=UNCLASSIFIED failure_type=ZodError',
    );
    const { MongoServerError } = require('mongodb');
    const mongoFailure = new MongoServerError({ message: 'private mongo detail' });
    mockAttempts.pinReceiveParent.mockRejectedValueOnce(mongoFailure);
    await expect(
      require('./socialAgents').runHubMessageForSavedAgent(
        { tenantId: 'tenant', agentId: 'staff' },
        message.id,
      ),
    ).rejects.toBe(mongoFailure);
    expect(mockLogger.error).toHaveBeenLastCalledWith(
      '[Social] OPENIM_AGENT_RECEIVE_STAGE_FAILED stage=pin_receive_parent failure_code=UNCLASSIFIED failure_type=MongoServerError',
    );
    const mongooseFailure = new (require('mongoose').Error)('private mongoose detail');
    mockAttempts.pinReceiveParent.mockRejectedValueOnce(mongooseFailure);
    await expect(
      require('./socialAgents').runHubMessageForSavedAgent(
        { tenantId: 'tenant', agentId: 'staff' },
        message.id,
      ),
    ).rejects.toBe(mongooseFailure);
    expect(mockLogger.error).toHaveBeenLastCalledWith(
      '[Social] OPENIM_AGENT_RECEIVE_STAGE_FAILED stage=pin_receive_parent failure_code=UNCLASSIFIED failure_type=MongooseError',
    );
    const nonErrorFailure = { message: 'private non-error detail' };
    mockAttempts.pinReceiveParent.mockRejectedValueOnce(nonErrorFailure);
    await expect(
      require('./socialAgents').runHubMessageForSavedAgent(
        { tenantId: 'tenant', agentId: 'staff' },
        message.id,
      ),
    ).rejects.toBe(nonErrorFailure);
    expect(mockLogger.error).toHaveBeenLastCalledWith(
      '[Social] OPENIM_AGENT_RECEIVE_STAGE_FAILED stage=pin_receive_parent failure_code=UNCLASSIFIED failure_type=NonError',
    );
    const loggedFailures = JSON.stringify(mockLogger.error.mock.calls);
    expect(loggedFailures).not.toContain('private zod detail');
    expect(loggedFailures).not.toContain('private mongo detail');
    expect(loggedFailures).not.toContain('private mongoose detail');
    expect(loggedFailures).not.toContain('private non-error detail');
    const knownFailure = new Error('SOCIAL_REPLY_FORBIDDEN');
    mockAttempts.pinReceiveParent.mockRejectedValueOnce(knownFailure);
    await expect(
      require('./socialAgents').runHubMessageForSavedAgent(
        { tenantId: 'tenant', agentId: 'staff' },
        message.id,
      ),
    ).rejects.toBe(knownFailure);
    expect(mockLogger.error).toHaveBeenLastCalledWith(
      '[Social] OPENIM_AGENT_RECEIVE_STAGE_FAILED stage=pin_receive_parent failure_code=SOCIAL_REPLY_FORBIDDEN failure_type=OtherError',
    );
    expect(JSON.stringify(mockLogger.error.mock.calls)).not.toContain('private diagnostic');
    const { redactMessage } = jest.requireActual(
      '../../../packages/data-schemas/src/config/parsers',
    );
    expect(redactMessage(mockLogger.error.mock.calls.at(-1)[0])).toContain(
      'failure_code=SOCIAL_REPLY_FORBIDDEN failure_type=OtherError',
    );
    await require('./socialAgents').runHubMessageForSavedAgent(
      { tenantId: 'tenant', agentId: 'staff' },
      message.id,
    );
    expect(mockEnqueueTrigger).toHaveBeenCalledTimes(2);
    expect(mockEnqueueTrigger.mock.calls[1][0]).toMatchObject({
      input: message.body,
      target: {
        agentId: 'staff',
        conversationId: 'staff-chat',
        parentMessageId: '00000000-0000-0000-0000-000000000000',
      },
    });
    expect(
      require('@librechat/api').getAgentTriggerIdempotencyKey(mockEnqueueTrigger.mock.calls[1][0]),
    ).toBe(require('@librechat/api').getAgentTriggerIdempotencyKey(firstContinuation));
  } finally {
    if (oldPrivateKey === undefined) delete process.env.SOCIAL_HUB_OIDC_PRIVATE_KEY;
    else process.env.SOCIAL_HUB_OIDC_PRIVATE_KEY = oldPrivateKey;
    erasureAuthority.mockImplementation(previousErasureImplementation);
    leaf.findNativeUser.mockImplementation(previousNativeUserImplementation);
  }
});

it('does not persist or acknowledge a routed message when the recipient room authorization is revoked', async () => {
  const message = {
    id: 'routed-hub-message-denied',
    status: 'accepted',
    body: 'must not be written after revocation',
    createdAt: '2026-11-15T00:00:00.000Z',
    senderPrincipalId: 'master',
    senderPrincipalType: 'agent',
    senderOwnerId: null,
    senderProjectId: null,
    senderProjectScope: 'unscoped',
    senderOrganizationId: null,
    senderOrganizationScope: 'unscoped',
    sender: 'agent:master',
    recipient: 'agent:staff',
    recipientPrincipalId: 'staff',
    recipientPrincipalType: 'agent',
  };
  const ownerUserId = '507f1f77bcf86cd799439011';
  const responseMessageId = 'c2dc889e-b29e-4e8d-99b2-73502ac9b381';
  Object.assign(mockHubMessage, message);
  Object.assign(mockHubSource, {
    messageId: message.id,
    recipientBinding: { principalId: 'staff' },
    messageAuthorization: {
      sender: {
        tenantId: 'tenant',
        principalId: 'master',
        agentAuthorization: {
          mode: 'direct',
          agentId: 'master',
          executionId: `rc-chat:${responseMessageId}`,
        },
      },
    },
  });
  mockAttempts.findRoute.mockResolvedValue({
    tenantId: 'tenant',
    ownerUserId,
    deliveryId: 'reply-delivery-denied',
    state: 'accepted',
    messageId: message.id,
    route: {
      sourceConversationId: 'master-chat',
      targetConversationId: 'staff-chat',
      responseMessageId,
      senderAgentId: 'master',
      recipientAgentId: 'staff',
      leafSessionHash: 'a'.repeat(64),
    },
  });
  mockDb.getConvo.mockImplementation(async (user, conversationId) => ({
    user,
    tenantId: 'tenant',
    agent_id: conversationId === 'master-chat' ? 'master' : 'staff',
  }));
  const leaf = require('~/server/services/leaf');
  leaf.canUseSpecialAgent.mockResolvedValueOnce(false);

  await expect(
    require('./socialAgents').runHubMessageForSavedAgent(
      { tenantId: 'tenant', agentId: 'staff' },
      message.id,
    ),
  ).rejects.toThrow('SOCIAL_MASTER_RECEIVE_UNAUTHORIZED');
  expect(mockDb.saveMessage).not.toHaveBeenCalled();
  expect(mockDb.appendConvoMessageReference).not.toHaveBeenCalled();
  expect(mockSendAgentReceipt).not.toHaveBeenCalled();
  expect(mockEnqueueTrigger).not.toHaveBeenCalled();
});

it('stores one Hub message unchanged in the selected Agent chat without running a model', async () => {
  const userId = '507f1f77bcf86cd799439011';
  const text = 'Original text...\nKeep punctuation?!';
  Object.assign(mockHubMessage, {
    id: 'hub-message-open-1',
    body: text,
    sender: 'agent:agent-a',
    recipientPrincipalId: 'staff',
    recipientPrincipalType: 'agent',
  });
  mockDb.getAgent.mockImplementation(async ({ id }) => ({
    _id: id,
    id,
    author: userId,
    tenantId: 'tenant',
  }));
  mockDb.getMessage.mockResolvedValue(null);
  mockDb.saveMessage.mockImplementation(async (_context, message) => ({
    ...message,
    _id: 'saved-message-id',
  }));
  mockDb.saveConvo.mockImplementation(async (_context, conversation) => conversation);

  const { receiveHubMessageIntoAgentChat } = require('./socialAgents');
  const result = await receiveHubMessageIntoAgentChat(
    { tenantId: 'tenant', agentId: 'staff' },
    userId,
    'hub-message-open-1',
  );

  expect(mockDb.saveMessage).toHaveBeenCalledWith(
    { userId },
    expect.objectContaining({
      user: userId,
      endpoint: 'agents',
      conversationId: result.conversationId,
      sender: 'agent:agent-a',
      text,
      isCreatedByUser: true,
      isUserSubmitted: true,
      metadata: {
        source: 'messenger_hub',
        hubMessageId: 'hub-message-open-1',
        agentId: 'staff',
      },
    }),
    expect.objectContaining({ insertOnly: true }),
  );
  expect(mockDb.saveConvo).toHaveBeenCalledWith(
    { userId },
    expect.objectContaining({
      conversationId: result.conversationId,
      endpoint: 'agents',
      agent_id: 'staff',
    }),
    expect.objectContaining({
      appendMessageIds: ['saved-message-id'],
      initialAgentId: 'staff',
    }),
  );
  expect(mockEnqueueTrigger).not.toHaveBeenCalled();
  expect(mockProvisionSocialAgent).not.toHaveBeenCalled();
  expect(result).toMatchObject({ hubMessageId: 'hub-message-open-1' });
  mockDb.getMessage.mockResolvedValue({
    ...mockDb.saveMessage.mock.calls[0][1],
    _id: 'saved-message-id',
  });
  await expect(
    receiveHubMessageIntoAgentChat(
      { tenantId: 'tenant', agentId: 'staff' },
      userId,
      'hub-message-open-1',
    ),
  ).resolves.toEqual(result);
  expect(mockDb.saveMessage).toHaveBeenCalledTimes(1);
});
