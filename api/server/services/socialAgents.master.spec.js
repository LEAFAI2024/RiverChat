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
const mockGetTriggerDelivery = jest.fn();
const mockEnqueueTrigger = jest.fn();
const mockAuthorizeSocialContinuation = jest.fn(async () => true);
const mockSendAgentReceipt = jest.fn();
const mockReceiptError = { value: null };
const mockHubMessage = {};
const mockHubSource = {};

jest.mock('~/models', () => mockDb);
jest.mock('~/server/services/socialRuntime', () => ({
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
      if (!(await loadAuthorizedEvidence('riverchat-social-api', request)))
        throw new Error('DENIED');
      return mockSubmit(request);
    },
}));

process.env.SOCIAL_TENANT_ID = 'tenant';
process.env.SOCIAL_HUB_API_BASE_URL = 'http://localhost';
const { sendMasterConversation } = require('./socialAgents');
const selection = {
  tenantId: 'tenant',
  userId: 'user',
  conversationId: 'master',
  responseMessageId: 'reply',
  recipientAgentId: 'staff',
};
const binding = {
  tenantId: 'tenant',
  senderAgentId: 'master-agent',
  targetConversationId: 'staff-chat',
  sessionHash: 'a'.repeat(64),
};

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
  mockSendAgentReceipt.mockReset().mockResolvedValue(undefined);
  mockReceiptError.value = null;
});

it('submits the persisted turn and journals its bound chats', async () => {
  await expect(
    sendMasterConversation({ ...selection, resolveBinding: async () => binding }),
  ).resolves.toEqual({ status: 'accepted', messageId: 'hub' });
  expect(mockSubmit).toHaveBeenCalledWith(expect.objectContaining({ body: 'saved reply' }));
  expect(mockAttempts.begin).toHaveBeenCalledWith(
    expect.objectContaining({
      route: expect.objectContaining({
        sourceConversationId: 'master',
        targetConversationId: 'staff-chat',
      }),
    }),
  );
});

it('submits a persisted completed reply after the transient generation job has expired', async () => {
  mockJob.mockResolvedValue(undefined);
  await expect(
    sendMasterConversation({ ...selection, resolveBinding: async () => binding }),
  ).resolves.toEqual({ status: 'accepted', messageId: 'hub' });
  expect(mockJob).toHaveBeenCalledWith('master');
  expect(mockSubmit).toHaveBeenCalledTimes(1);
});

it.each([
  { status: 'running', metadata: { responseMessageId: 'reply' } },
  {
    status: 'complete',
    metadata: { responseMessageId: 'reply', terminalPersistencePending: true },
  },
])('does not send a response while its generation is not durably settled: %j', async (job) => {
  mockJob.mockResolvedValue(job);
  await expect(
    sendMasterConversation({ ...selection, resolveBinding: async () => binding }),
  ).rejects.toThrow('SOCIAL_MASTER_EVIDENCE_INVALID');
  expect(mockAttempts.begin).not.toHaveBeenCalled();
  expect(mockSubmit).not.toHaveBeenCalled();
});

it.each([
  { error: true },
  { unfinished: true },
  { isUserSubmitted: true },
  { isUserSubmitted: undefined },
  { userSubmittedPaths: ['/text'] },
  { userSubmittedMessageFieldPaths: [{ path: '/content/0', field: 'answer' }] },
  { isCreatedByUser: true },
  { conversationId: 'other' },
])('refuses a non-model, edited, incomplete, or foreign persisted reply: %j', async (change) => {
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
          ...change,
        }
      : {
          user: 'user',
          tenantId: 'tenant',
          conversationId: 'master',
          messageId,
          isCreatedByUser: true,
        },
  );
  await expect(
    sendMasterConversation({ ...selection, resolveBinding: async () => binding }),
  ).rejects.toThrow('SOCIAL_MASTER_EVIDENCE_INVALID');
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(mockAttempts.begin).not.toHaveBeenCalled();
});

it('rejects a different tenant binding before any send claim', async () => {
  await expect(
    sendMasterConversation({
      ...selection,
      resolveBinding: async () => ({ ...binding, tenantId: 'other' }),
    }),
  ).rejects.toThrow('SOCIAL_MASTER_EVIDENCE_INVALID');
  expect(mockAttempts.begin).not.toHaveBeenCalled();
  expect(mockSubmit).not.toHaveBeenCalled();
});

it('rejects a changed Staff binding before the send claim', async () => {
  let count = 0;
  const resolveBinding = async () =>
    ++count === 1 ? binding : { ...binding, targetConversationId: 'other' };
  await expect(sendMasterConversation({ ...selection, resolveBinding })).rejects.toThrow(
    'SOCIAL_MASTER_EVIDENCE_CHANGED',
  );
  expect(mockAttempts.begin).not.toHaveBeenCalled();
  expect(mockSubmit).not.toHaveBeenCalled();
});

it('releases the durable attempt when live authorization fails before Hub transport', async () => {
  mockDb.getAgent.mockResolvedValueOnce(null);
  await expect(
    sendMasterConversation({ ...selection, resolveBinding: async () => binding }),
  ).rejects.toThrow('SOCIAL_MASTER_SEND_NOT_SENT');
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(mockAttempts.markNotSent).toHaveBeenCalledWith(
    expect.objectContaining({
      tenantId: 'tenant',
      ownerUserId: 'user',
      requestHash: expect.any(String),
    }),
  );
});

it('returns the accepted ID without a second model job or Hub send', async () => {
  const input = { ...selection, resolveBinding: async () => binding };
  await sendMasterConversation(input);
  mockJob.mockClear();
  await expect(sendMasterConversation(input)).resolves.toEqual({
    status: 'accepted',
    messageId: 'hub',
  });
  expect(mockJob).not.toHaveBeenCalled();
  expect(mockSubmit).toHaveBeenCalledTimes(1);
});

it('does not pin a Hub continuation to a chat while its current generation is active', async () => {
  const ownerUserId = '507f1f77bcf86cd799439011';
  const message = {
    id: 'hub-message',
    body: 'continue this conversation',
    createdAt: '2026-11-15T00:00:00.000Z',
    senderPrincipalId: 'master-agent',
    senderPrincipalType: 'agent',
    senderOwnerId: null,
    senderProjectId: null,
    senderProjectScope: 'unscoped',
    senderOrganizationId: null,
    senderOrganizationScope: 'unscoped',
    sender: 'agent:master-agent',
    recipient: 'agent:staff',
    recipientPrincipalId: 'staff',
    recipientPrincipalType: 'agent',
  };
  Object.assign(mockHubMessage, message);
  Object.assign(mockHubSource, {
    messageAuthorization: {
      sender: {
        principalId: 'master-agent',
        agentAuthorization: { mode: 'direct', executionId: 'rc-chat:master-response' },
      },
    },
  });
  mockAttempts.findRoute.mockResolvedValue({
    tenantId: 'tenant',
    ownerUserId,
    deliveryId: 'attempt-1',
    state: 'accepted',
    messageId: message.id,
    route: {
      sourceConversationId: 'master-chat',
      senderAgentId: 'master-agent',
      targetConversationId: 'staff-chat',
      recipientAgentId: 'staff',
      leafSessionHash: 'a'.repeat(64),
    },
  });
  mockJob.mockResolvedValue({
    status: 'running',
    metadata: { responseMessageId: 'active-response' },
  });

  const { runHubMessageForSavedAgent } = require('./socialAgents');
  await expect(
    runHubMessageForSavedAgent({ tenantId: 'tenant', agentId: 'staff' }, message.id),
  ).resolves.toMatchObject({ deliveryId: 'attempt-1', status: 'pending' });
  expect(mockJob).toHaveBeenCalledWith('staff-chat');
  expect(mockAttempts.pinReceiveParent).not.toHaveBeenCalled();
  expect(mockEnqueueTrigger).not.toHaveBeenCalled();
  expect(mockSendAgentReceipt).not.toHaveBeenCalled();
});

it('releases a parent pin if a generation starts before the continuation is dispatched', async () => {
  const ownerUserId = '507f1f77bcf86cd799439011';
  const message = {
    id: 'hub-message',
    body: 'continue this conversation',
    createdAt: '2026-11-15T00:00:00.000Z',
    senderPrincipalId: 'master-agent',
    senderPrincipalType: 'agent',
    senderOwnerId: null,
    senderProjectId: null,
    senderProjectScope: 'unscoped',
    senderOrganizationId: null,
    senderOrganizationScope: 'unscoped',
    sender: 'agent:master-agent',
    recipient: 'agent:staff',
    recipientPrincipalId: 'staff',
    recipientPrincipalType: 'agent',
  };
  Object.assign(mockHubMessage, message);
  Object.assign(mockHubSource, {
    messageAuthorization: {
      sender: {
        principalId: 'master-agent',
        agentAuthorization: { mode: 'direct', executionId: 'rc-chat:master-response' },
      },
    },
  });
  mockAttempts.findRoute.mockResolvedValue({
    tenantId: 'tenant',
    ownerUserId,
    deliveryId: 'attempt-1',
    state: 'accepted',
    messageId: message.id,
    route: {
      sourceConversationId: 'master-chat',
      senderAgentId: 'master-agent',
      targetConversationId: 'staff-chat',
      recipientAgentId: 'staff',
      leafSessionHash: 'a'.repeat(64),
    },
  });
  mockDb.getMessages.mockResolvedValue([{ messageId: 'staff-parent' }]);
  mockAttempts.pinReceiveParent.mockResolvedValue('staff-parent');
  mockAttempts.clearReceiveParent.mockResolvedValue(true);
  let jobReads = 0;
  mockJob.mockImplementation(async () => {
    jobReads += 1;
    return jobReads === 1 ? undefined : { status: 'running' };
  });

  const { runHubMessageForSavedAgent } = require('./socialAgents');
  const results = await Promise.all([
    runHubMessageForSavedAgent({ tenantId: 'tenant', agentId: 'staff' }, message.id),
    runHubMessageForSavedAgent({ tenantId: 'tenant', agentId: 'staff' }, message.id),
  ]);
  expect(results[0]).toMatchObject({ deliveryId: 'attempt-1', status: 'pending' });
  expect(results[1]).toEqual(results[0]);
  expect(mockAttempts.findRoute).toHaveBeenCalledTimes(1);
  expect(mockAttempts.pinReceiveParent).toHaveBeenCalledWith(
    expect.objectContaining({ parentMessageId: 'staff-parent' }),
  );
  expect(mockAttempts.pinReceiveParent).toHaveBeenCalledTimes(1);
  expect(mockAttempts.clearReceiveParent).toHaveBeenCalledWith(
    expect.objectContaining({
      messageId: message.id,
      parentMessageId: 'staff-parent',
    }),
  );
  expect(mockAttempts.clearReceiveParent).toHaveBeenCalledTimes(1);
  expect(mockEnqueueTrigger).not.toHaveBeenCalled();

  mockDb.getMessages.mockResolvedValue([{ messageId: 'settled-head' }]);
  mockAttempts.pinReceiveParent.mockResolvedValue('settled-head');
  mockJob.mockResolvedValue(undefined);
  mockEnqueueTrigger.mockResolvedValue({ status: 'accepted', deliveryKey: 'trigger-id' });
  await runHubMessageForSavedAgent({ tenantId: 'tenant', agentId: 'staff' }, message.id);
  expect(mockAttempts.pinReceiveParent).toHaveBeenLastCalledWith(
    expect.objectContaining({ parentMessageId: 'settled-head' }),
  );
  expect(mockEnqueueTrigger.mock.calls[0][0].target.parentMessageId).toBe('settled-head');
});

it('reuses the pinned continuation when the saved Staff chat has already advanced', async () => {
  const ownerUserId = '507f1f77bcf86cd799439011';
  const message = {
    id: 'hub-message',
    body: 'continue this conversation',
    createdAt: '2026-11-15T00:00:00.000Z',
    senderPrincipalId: 'master-agent',
    senderPrincipalType: 'agent',
    senderOwnerId: null,
    senderProjectId: null,
    senderProjectScope: 'unscoped',
    senderOrganizationId: null,
    senderOrganizationScope: 'unscoped',
    sender: 'agent:master-agent',
    recipient: 'agent:staff',
    recipientPrincipalId: 'staff',
    recipientPrincipalType: 'agent',
  };
  const source = {
    messageAuthorization: {
      sender: {
        principalId: 'master-agent',
        agentAuthorization: { mode: 'direct', executionId: 'rc-chat:master-response' },
      },
    },
  };
  Object.assign(mockHubMessage, message);
  Object.assign(mockHubSource, source);
  mockAttempts.findRoute.mockResolvedValue({
    tenantId: 'tenant',
    ownerUserId,
    deliveryId: 'attempt-1',
    state: 'accepted',
    messageId: message.id,
    receiveParentMessageId: 'staff-parent',
    route: {
      sourceConversationId: 'master-chat',
      senderAgentId: 'master-agent',
      targetConversationId: 'staff-chat',
      recipientAgentId: 'staff',
      leafSessionHash: 'a'.repeat(64),
    },
  });
  const { createSocialContinuation } = jest.requireActual(
    '../../../packages/api/src/social/continuation',
  );
  const { getAgentTriggerIdempotencyKey } = jest.requireActual(
    '../../../packages/api/src/agents/triggers/envelope',
  );
  const envelope = createSocialContinuation({
    tenantId: 'tenant',
    ownerUserId,
    agentId: 'staff',
    conversationId: 'staff-chat',
    parentMessageId: 'staff-parent',
    hubMessageId: message.id,
    createdAt: message.createdAt,
    body: message.body,
  });
  const deliveryKey = getAgentTriggerIdempotencyKey(envelope);
  mockGetTriggerDelivery.mockResolvedValue({
    deliveryKey,
    status: 'succeeded',
    requiredWorkerCapability: 'social_agent_hub_v1',
    envelope,
  });

  const { runHubMessageForSavedAgent } = require('./socialAgents');
  await expect(
    runHubMessageForSavedAgent({ tenantId: 'tenant', agentId: 'staff' }, message.id),
  ).resolves.toMatchObject({ deliveryId: envelope.deliveryId, status: 'pending' });
  expect(mockGetTriggerDelivery).toHaveBeenCalledWith(deliveryKey);
  expect(mockEnqueueTrigger).not.toHaveBeenCalled();
  expect(mockAttempts.pinReceiveParent).not.toHaveBeenCalled();
});

it('sends Hub receipts without returning the Agent chat reply to the sender', async () => {
  const ownerUserId = '507f1f77bcf86cd799439011';
  const message = {
    id: 'hub-message',
    body: 'continue this conversation',
    createdAt: '2026-11-15T00:00:00.000Z',
    status: 'connector_persisted',
    senderPrincipalId: 'master-agent',
    senderPrincipalType: 'agent',
    senderOwnerId: null,
    senderProjectId: null,
    senderProjectScope: 'unscoped',
    senderOrganizationId: null,
    senderOrganizationScope: 'unscoped',
    sender: 'agent:master-agent',
    recipient: 'agent:staff',
    recipientPrincipalId: 'staff',
    recipientPrincipalType: 'agent',
  };
  const source = {
    messageAuthorization: {
      sender: {
        principalId: 'master-agent',
        agentAuthorization: { mode: 'direct', executionId: 'rc-chat:master-response' },
      },
    },
  };
  Object.assign(mockHubMessage, message);
  Object.assign(mockHubSource, source);
  mockDb.getAgent.mockImplementation(async ({ id }) => ({ _id: id, id, author: ownerUserId }));
  mockAttempts.findRoute.mockResolvedValue({
    tenantId: 'tenant',
    ownerUserId,
    deliveryId: 'attempt-1',
    state: 'accepted',
    messageId: message.id,
    receiveParentMessageId: 'staff-parent',
    route: {
      sourceConversationId: 'master-chat',
      senderAgentId: 'master-agent',
      targetConversationId: 'staff-chat',
      recipientAgentId: 'staff',
      leafSessionHash: 'a'.repeat(64),
    },
  });
  mockDb.getMessages.mockResolvedValue([{ messageId: 'staff-parent', parentMessageId: 'older' }]);
  mockDb.getMessage.mockImplementation(async ({ messageId }) => {
    if (messageId === 'staff-input')
      return {
        user: ownerUserId,
        tenantId: 'tenant',
        conversationId: 'staff-chat',
        messageId,
        parentMessageId: 'staff-parent',
        isCreatedByUser: true,
        text: message.body,
      };
    if (messageId === 'staff-response')
      return {
        user: ownerUserId,
        tenantId: 'tenant',
        conversationId: 'staff-chat',
        messageId,
        parentMessageId: 'staff-input',
        isCreatedByUser: false,
        error: false,
        unfinished: false,
        text: 'private Agent response',
      };
    return null;
  });
  const { createSocialContinuation } = jest.requireActual(
    '../../../packages/api/src/social/continuation',
  );
  const { getAgentTriggerIdempotencyKey } = jest.requireActual(
    '../../../packages/api/src/agents/triggers/envelope',
  );
  const envelope = createSocialContinuation({
    tenantId: 'tenant',
    ownerUserId,
    agentId: 'staff',
    conversationId: 'staff-chat',
    parentMessageId: 'staff-parent',
    hubMessageId: message.id,
    createdAt: message.createdAt,
    body: message.body,
  });
  const deliveryKey = getAgentTriggerIdempotencyKey(envelope);
  const delivery = {
    deliveryKey,
    status: 'succeeded',
    requiredWorkerCapability: 'social_agent_hub_v1',
    envelope,
    result: {
      mode: 'continue',
      status: 'started',
      conversationId: 'staff-chat',
      streamId: 'staff-chat',
      generationCreatedAt: 123,
      inputMessageId: 'staff-input',
      responseMessageId: 'missing-response',
    },
    handling: {
      status: 'completed_no_action',
      conversationId: 'staff-chat',
      streamId: 'staff-chat',
      generationCreatedAt: 123,
    },
  };
  mockGetTriggerDelivery.mockResolvedValue(delivery);
  mockEnqueueTrigger.mockResolvedValue({ status: 'accepted', deliveryKey });
  mockJob.mockResolvedValue({
    createdAt: 124,
    status: 'running',
    metadata: { responseMessageId: 'next-turn-response' },
  });

  const previousPrivateKey = process.env.SOCIAL_HUB_OIDC_PRIVATE_KEY;
  process.env.SOCIAL_HUB_OIDC_PRIVATE_KEY = 'test-only-key';
  try {
    const { runHubMessageForSavedAgent } = require('./socialAgents');
    const pending = await runHubMessageForSavedAgent(
      { tenantId: 'tenant', agentId: 'staff' },
      message.id,
    );

    expect(pending).toMatchObject({
      deliveryId: envelope.deliveryId,
      status: 'pending',
      connectorReceipt: 'confirmed',
    });
    expect(mockSendAgentReceipt.mock.calls.map(([input]) => input.kind)).toEqual([
      'connector_persisted',
    ]);

    delivery.result.responseMessageId = 'staff-response';
    mockSendAgentReceipt.mockClear();
    const result = await runHubMessageForSavedAgent(
      { tenantId: 'tenant', agentId: 'staff' },
      message.id,
    );

    expect(mockReceiptError.value).toBeNull();
    expect(result).toMatchObject({
      deliveryId: envelope.deliveryId,
      status: 'complete',
      connectorReceipt: 'confirmed',
      agentAck: 'confirmed',
    });
    expect(result).not.toHaveProperty('response');
    expect(result).not.toHaveProperty('reply');
    expect(result).not.toHaveProperty('replyStatus');
    expect(mockSendAgentReceipt.mock.calls.map(([input]) => input.kind)).toEqual([
      'connector_persisted',
      'agent_ack',
    ]);
    expect(mockSendAgentReceipt.mock.calls[1][0].capability).toBe(`agent_ack:${message.id}`);
    expect(mockJob).not.toHaveBeenCalled();
    expect(mockEnqueueTrigger).not.toHaveBeenCalled();
  } finally {
    if (previousPrivateKey === undefined) delete process.env.SOCIAL_HUB_OIDC_PRIVATE_KEY;
    else process.env.SOCIAL_HUB_OIDC_PRIVATE_KEY = previousPrivateKey;
  }
});
