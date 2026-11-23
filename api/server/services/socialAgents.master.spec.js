const mockAttempts = {
  get: jest.fn(),
  begin: jest.fn(),
  markAccepted: jest.fn(),
  markNotSent: jest.fn(),
  findRoute: jest.fn(),
  pinReceiveParent: jest.fn(),
  clearReceiveParent: jest.fn(),
};
const mockPrincipal = { getActivePlatform: jest.fn(), getActivePlatformByOpenIMUserId: jest.fn() };
const mockGetAppConfig = jest.fn();
const mockCheckDirectAgentCapability = jest.fn();
const mockDb = {
  findUser: jest.fn(),
  getAgent: jest.fn(),
  getConvo: jest.fn(),
  getMessage: jest.fn(),
  getUniqueActiveSocialHubAddressByAddress: jest.fn(),
  getMessages: jest.fn(),
  saveMessage: jest.fn(),
  appendConvoMessageReference: jest.fn(),
  saveConvo: jest.fn(),
};
const mockCheckBan = jest.fn((_req, _res, next) => next());
const mockAgentAccess = jest.fn(async () => true);
const mockAgentAccessFactory = jest.fn(() => mockAgentAccess);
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
const mockOpenIMClient = {
  issueUserToken: jest.fn(async () => ({ token: 'agent-session-token' })),
};

it('loads only the exact OpenIM route and rejects a changed body without calling Hub', async () => {
  const {
    createOpenIMContinuation,
    getSocialInboundMessageId,
  } = require('../../../packages/api/src/social/continuation');
  const {
    getAgentTriggerIdempotencyKey,
  } = require('../../../packages/api/src/agents/triggers/envelope');
  const { createHash } = require('node:crypto');
  const original = 'Email alice@example.com';
  const safeBody = 'Email [EMAIL_1_a0000000000000000000000000000000]';
  const sourceHash = createHash('sha256')
    .update(JSON.stringify(['master', 'staff', original]))
    .digest('hex');
  const envelope = createOpenIMContinuation({
    tenantId: 'tenant',
    ownerUserId: 'user',
    agentId: 'staff',
    senderAgentId: 'master',
    correlationId: 'client',
    sourceHash,
    conversationId: 'staff-chat',
    parentMessageId: 'parent',
    messageId: 'server',
    occurredAt: 1000,
    body: safeBody,
  });
  const deliveryKey = getAgentTriggerIdempotencyKey(envelope);
  mockGetTriggerDelivery.mockResolvedValue({
    deliveryKey,
    status: 'capability_leased',
    claimToken: 'claim',
    leaseUntil: new Date(2000),
    requiredWorkerCapability: 'social_openim_v1',
    envelope,
  });
  const route = {
    tenantId: 'tenant',
    ownerUserId: 'user',
    deliveryId: 'openim:client',
    state: 'accepted',
    messageId: 'server',
    receiveParentMessageId: 'parent',
    requestHash: sourceHash,
    route: {
      sourceConversationId: 'master-chat',
      senderAgentId: 'master',
      recipientAgentId: 'staff',
      targetConversationId: 'staff-chat',
      responseMessageId: 'client',
      leafSessionHash: 'a'.repeat(64),
    },
  };
  mockAttempts.findRoute.mockResolvedValue(route);
  mockDb.getAgent.mockResolvedValue({ _id: 'master', id: 'master', name: 'Master Agent' });
  mockPrincipal.getActivePlatform.mockResolvedValue({ instanceId: 'master' });
  mockDb.getMessage.mockResolvedValue({
    conversationId: 'staff-chat',
    parentMessageId: 'parent',
    text: safeBody,
    sender: 'User',
    isCreatedByUser: true,
    socialSource: { kind: 'openim', agentId: 'master', agentName: 'Master Agent' },
  });
  const { loadOpenIMAdmission } = require('./socialAgents');
  await expect(loadOpenIMAdmission('user', deliveryKey)).resolves.toMatchObject({
    canonicalBody: safeBody,
    kind: 'openim',
    senderAgentName: 'Master Agent',
  });
  const {
    createSocialSessionResolver,
  } = require('../../../packages/api/src/social/continuationSession');
  const { generateSocialContinuationToken } = require('../../../packages/api/src/crypto/jwt');
  const token = generateSocialContinuationToken('user', {
    agentId: 'staff',
    deliveryKey,
    claimToken: 'claim',
  });
  const req = {
    user: { id: 'user', tenantId: 'tenant' },
    headers: { 'x-lc-agent-trigger': '1', authorization: `Bearer ${token}` },
    body: {
      agent_id: 'staff',
      conversationId: 'staff-chat',
      clientRequestId: deliveryKey,
      text: safeBody,
      parentMessageId: 'parent',
      overrideUserMessageId: getSocialInboundMessageId('tenant', 'user', 'openim:server'),
    },
  };
  const resolveSession = createSocialSessionResolver({
    load: loadOpenIMAdmission,
    authorize: async () => true,
    resolveSession: async () => 'session',
    tenantId: () => 'tenant',
    now: () => 1000,
  });
  await expect(resolveSession(req)).resolves.toBe('session');
  expect(req._socialContinuationProof).toMatchObject({
    kind: 'openim',
    senderAgentId: 'master',
    senderAgentName: 'Master Agent',
  });
  mockAttempts.findRoute.mockResolvedValueOnce({ ...route, requestHash: 'changed' });
  await expect(loadOpenIMAdmission('user', deliveryKey)).resolves.toBeNull();
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(mockSendAgentReceipt).not.toHaveBeenCalled();
});

it('persists a protected incoming turn before scheduling and retains it when scheduling fails', async () => {
  const { createHash } = require('node:crypto');
  const owner = '507f1f77bcf86cd799439011';
  const original = 'Email alice@example.com';
  const sourceHash = createHash('sha256')
    .update(JSON.stringify(['master', 'staff', original]))
    .digest('hex');
  const previousKey = process.env.CREDS_KEY;
  const leaf = require('~/server/services/leaf');
  const savedLeafMethods = [leaf.findNativeUser, leaf.checkBan, leaf.canUseSpecialAgent];
  process.env.CREDS_KEY = 'ab'.repeat(32);
  try {
    mockGetAppConfig.mockResolvedValue({
      filters: {
        messages: {
          pii: {
            action: 'redact',
            fields: ['text'],
            starterPatterns: [],
            customPatterns: [
              { id: 'email', label: 'Email', regex: '[a-z]+@[a-z]+\\.[a-z]+', category: 'email' },
            ],
          },
        },
      },
    });
    delete leaf.findNativeUser;
    delete leaf.checkBan;
    delete leaf.canUseSpecialAgent;
    mockPrincipal.getActivePlatformByOpenIMUserId.mockResolvedValue({
      instanceId: 'master',
      openIMUserId: 'im-master',
    });
    mockPrincipal.getActivePlatform.mockResolvedValue({
      instanceId: 'staff',
      openIMUserId: 'im-staff',
    });
    mockDb.getAgent.mockImplementation(async ({ id }) => ({
      _id: id,
      id,
      name: id === 'master' ? 'Master Agent' : 'Staff Agent',
    }));
    mockAttempts.findRoute.mockResolvedValue({
      tenantId: 'tenant',
      ownerUserId: owner,
      deliveryId: 'openim:client',
      state: 'accepted',
      messageId: 'server',
      requestHash: sourceHash,
      route: {
        sourceConversationId: 'master-chat',
        targetConversationId: 'staff-chat',
        senderAgentId: 'master',
        recipientAgentId: 'staff',
        responseMessageId: 'client',
        leafSessionHash: 'a'.repeat(64),
      },
    });
    mockAttempts.pinReceiveParent.mockResolvedValue('parent');
    mockDb.getConvo.mockResolvedValue({ user: owner, agent_id: 'staff', isArchived: false });
    mockDb.getMessages.mockResolvedValue([{ messageId: 'parent', parentMessageId: null }]);
    mockJob.mockResolvedValue(undefined);
    let stored;
    mockDb.saveMessage.mockImplementation(async (context, message, metadata) => {
      stored = {
        ...message,
        _id: 'saved-message-id',
        user: context.userId,
        privacyRevision: metadata.privateText?.revision,
      };
      expect(metadata.privateText?.envelope).toBeTruthy();
      return stored;
    });
    mockEnqueueTrigger.mockRejectedValueOnce(new Error('WORKER_UNAVAILABLE'));
    const { processOpenIMDirectMessage } = require('./socialAgents');
    await expect(
      processOpenIMDirectMessage(
        { tenantId: 'tenant', agentId: 'staff' },
        {
          senderOpenIMUserId: 'im-master',
          recipientOpenIMUserId: 'im-staff',
          messageId: 'server',
          clientMsgID: 'generated',
          correlationId: 'client',
          occurredAt: 1000,
          text: original,
        },
      ),
    ).rejects.toThrow('WORKER_UNAVAILABLE');
    expect(stored).toMatchObject({
      conversationId: 'staff-chat',
      parentMessageId: 'parent',
      socialSource: { kind: 'openim', agentId: 'master', agentName: 'Master Agent' },
    });
    expect(stored.text).not.toContain('alice@example.com');
    expect(mockDb.appendConvoMessageReference).toHaveBeenCalledWith(
      owner,
      'staff-chat',
      'saved-message-id',
    );
    expect(mockDb.saveMessage.mock.invocationCallOrder[0]).toBeLessThan(
      mockEnqueueTrigger.mock.invocationCallOrder[0],
    );
    expect(JSON.stringify(mockEnqueueTrigger.mock.calls[0][0])).not.toContain('alice@example.com');
    expect(mockEnqueueTrigger.mock.calls[0][0].event.payload.sourceHash).toBe(sourceHash);
    expect(mockCheckBan).toHaveBeenCalledTimes(1);
    expect(mockAgentAccess).toHaveBeenCalledWith({ agentId: 'staff', endpoint: 'agents' });
    expect(mockDb.findUser).toHaveBeenCalledWith({ _id: owner });
    mockCheckBan.mockImplementation((_req, res) => res.status(403).json({}));
    await expect(
      processOpenIMDirectMessage(
        { tenantId: 'tenant', agentId: 'staff' },
        {
          senderOpenIMUserId: 'im-master',
          recipientOpenIMUserId: 'im-staff',
          messageId: 'server',
          clientMsgID: 'generated',
          correlationId: 'client',
          occurredAt: 1000,
          text: original,
        },
      ),
    ).rejects.toThrow('OPENIM_AGENT_DIRECT_MESSAGE_UNAUTHORIZED');
    expect(mockDb.saveMessage).toHaveBeenCalledTimes(1);
  } finally {
    [leaf.findNativeUser, leaf.checkBan, leaf.canUseSpecialAgent] = savedLeafMethods;
    if (previousKey === undefined) delete process.env.CREDS_KEY;
    else process.env.CREDS_KEY = previousKey;
  }
});

jest.mock('~/models', () => mockDb);
jest.mock('~/server/services/Config', () => ({
  getAppConfig: (...args) => mockGetAppConfig(...args),
}));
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
jest.mock('~/server/middleware/checkBan', () => mockCheckBan);
jest.mock('~/server/controllers/agents/steer', () => ({
  createAgentAccessCheck: (...args) => mockAgentAccessFactory(...args),
}));
jest.mock('~/server/services/UserErasureAuthority', () =>
  jest.fn(async () => ({ kind: 'tenant', tenantId: 'tenant' })),
);
jest.mock('~/server/services/leaf', () => ({
  findNativeUser: jest.fn(async (id) => ({ _id: id, provider: 'leaf', tenantId: 'tenant' })),
  checkBan: jest.fn(),
  canUseSpecialAgent: jest.fn(async () => true),
  readRoleForRequest: jest.fn(),
  verifySocialPinnedChat: jest.fn(async () => true),
  withSocialRecipientSession: jest.fn(async (_request, _user, _session, operation) => operation()),
}));
jest.mock('@librechat/data-schemas', () => ({
  AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_OPENIM_V1: 'social_openim_v1',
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
  ...jest.requireActual('../../../packages/api/src/social/directDelivery'),
  ...jest.requireActual('../../../packages/api/src/protection/private/submission'),
  createMessageFilterPii: jest.requireActual(
    '../../../packages/api/src/middleware/messageFilterPii',
  ).createMessageFilterPii,
  getAppConfigOptionsFromUser: (user) => ({ tenantId: user.tenantId }),
  getSocialInboundMessageId: jest.requireActual('../../../packages/api/src/social/continuation')
    .getSocialInboundMessageId,
  createOpenIMContinuation: jest.requireActual('../../../packages/api/src/social/continuation')
    .createOpenIMContinuation,
  OPENIM_CONTINUATION_SOURCE: jest.requireActual(
    '../../../packages/api/src/agents/triggers/envelope',
  ).OPENIM_CONTINUATION_SOURCE,
  ...jest.requireActual('../../../packages/api/src/social/masterReceive'),
  createSocialProofLoader: jest.requireActual('../../../packages/api/src/social/proof')
    .createSocialProofLoader,
  createMasterConversationSender: jest.requireActual('../../../packages/api/src/social/masterSend')
    .createMasterConversationSender,
  createSocialContinuation: jest.requireActual('../../../packages/api/src/social/continuation')
    .createSocialContinuation,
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
  createOpenIMClient: () => mockOpenIMClient,
  createHubOpenIMUserProvisionClient: () => jest.fn(),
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
process.env.OPENIM_API_URL = 'http://openim-server:10002';
process.env.OPENIM_PUBLIC_API_URL = 'http://127.0.0.1:18002';
process.env.OPENIM_PUBLIC_WS_URL = 'ws://127.0.0.1:18001';
process.env.OPENIM_AGENT_WS_URL = 'ws://openim-server:10001';
process.env.OPENIM_ADMIN_USER_ID = 'openim-admin';
process.env.OPENIM_SECRET = 'test-secret';
beforeEach(() => {
  jest.clearAllMocks();
  mockDb.findUser.mockImplementation(async ({ _id }) => ({
    _id,
    provider: 'leaf',
    tenantId: 'tenant',
    idOnTheSource: 'leaf-owner',
    role: 'USER',
  }));
  mockCheckBan.mockImplementation((_req, _res, next) => next());
  mockAgentAccess.mockResolvedValue(true);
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
  mockSendEvidence.value = null;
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

it('creates the recipient Agent session with container-reachable OpenIM addresses', async () => {
  const { createOpenIMSessionForSavedAgent } = require('./socialAgents');

  const session = await createOpenIMSessionForSavedAgent({ tenantId: 'tenant', agentId: 'staff' });

  expect(session).toMatchObject({
    userID: 'staff',
    token: 'agent-session-token',
    apiAddr: 'http://openim-server:10002/',
    wsAddr: 'ws://openim-server:10001/',
  });
  expect(session.apiAddr).not.toContain('127.0.0.1');
  expect(session.wsAddr).not.toContain('127.0.0.1');
  expect(mockOpenIMClient.issueUserToken).toHaveBeenCalledWith('staff', 7);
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

it('rechecks OpenIM recipient permission under the original owner session', async () => {
  const owner = '507f1f77bcf86cd799439011';
  const leaf = require('~/server/services/leaf');
  const savedLeafMethods = [leaf.findNativeUser, leaf.checkBan, leaf.canUseSpecialAgent];
  delete leaf.findNativeUser;
  delete leaf.checkBan;
  delete leaf.canUseSpecialAgent;
  mockDb.getConvo.mockImplementation(async (user, conversationId) => ({
    user,
    conversationId,
    tenantId: 'tenant',
    agent_id: conversationId === 'master-chat' ? 'master' : 'staff',
  }));
  const proof = {
    kind: 'openim',
    tenantId: 'tenant',
    ownerUserId: owner,
    conversationId: 'staff-chat',
    sourceConversationId: 'master-chat',
    agentId: 'staff',
    senderAgentId: 'master',
    sessionHash: 'a'.repeat(64),
  };
  try {
    const { authorizeSocialContinuation } = require('./socialAgents');
    await expect(authorizeSocialContinuation(proof)).resolves.toBe(true);
    expect(mockDb.findUser).toHaveBeenCalledWith({ _id: owner });
    expect(mockAgentAccess).toHaveBeenCalledWith({ agentId: 'staff', endpoint: 'agents' });
    const [request, readRole] = mockAgentAccessFactory.mock.calls[0];
    await readRole('USER');
    expect(leaf.readRoleForRequest).toHaveBeenCalledWith(request, 'USER');
    expect(leaf.withSocialRecipientSession).toHaveBeenCalledWith(
      expect.objectContaining({
        user: expect.objectContaining({
          id: owner,
          provider: 'leaf',
          idOnTheSource: 'leaf-owner',
          role: 'USER',
        }),
      }),
      owner,
      proof.sessionHash,
      expect.any(Function),
    );
    mockAgentAccess.mockResolvedValueOnce(false);
    await expect(authorizeSocialContinuation(proof)).resolves.toBe(false);
    leaf.withSocialRecipientSession.mockRejectedValueOnce(new Error('SESSION_INVALID'));
    await expect(authorizeSocialContinuation(proof)).rejects.toThrow('SESSION_INVALID');
  } finally {
    [leaf.findNativeUser, leaf.checkBan, leaf.canUseSpecialAgent] = savedLeafMethods;
  }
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
    const result = await require('./socialAgents').receiveHubMessageForSavedAgent(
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
    expect(mockEnqueueTrigger).not.toHaveBeenCalled();
    route.receiveParentMessageId = undefined;
    const headFailure = new Error('SOCIAL_CHAT_BUSY');
    mockDb.getMessages.mockRejectedValueOnce(headFailure);
    await expect(
      require('./socialAgents').receiveHubMessageForSavedAgent(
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
      require('./socialAgents').receiveHubMessageForSavedAgent(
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
      require('./socialAgents').receiveHubMessageForSavedAgent(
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
      require('./socialAgents').receiveHubMessageForSavedAgent(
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
      require('./socialAgents').receiveHubMessageForSavedAgent(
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
      require('./socialAgents').receiveHubMessageForSavedAgent(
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
      require('./socialAgents').receiveHubMessageForSavedAgent(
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
    await require('./socialAgents').receiveHubMessageForSavedAgent(
      { tenantId: 'tenant', agentId: 'staff' },
      message.id,
    );
    expect(mockEnqueueTrigger).not.toHaveBeenCalled();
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
    require('./socialAgents').receiveHubMessageForSavedAgent(
      { tenantId: 'tenant', agentId: 'staff' },
      message.id,
    ),
  ).rejects.toThrow('SOCIAL_MASTER_RECEIVE_UNAUTHORIZED');
  expect(mockDb.saveMessage).not.toHaveBeenCalled();
  expect(mockDb.appendConvoMessageReference).not.toHaveBeenCalled();
  expect(mockSendAgentReceipt).not.toHaveBeenCalled();
  expect(mockEnqueueTrigger).not.toHaveBeenCalled();
});

it('rejects an Agent pointer without a verified chat route without writing or running a model', async () => {
  Object.assign(mockHubMessage, {
    id: 'unrouted-message',
    body: 'must not be written',
    sender: 'agent:master',
    senderPrincipalId: 'master',
    senderPrincipalType: 'agent',
    senderOwnerId: null,
    senderProjectId: null,
    senderProjectScope: 'unscoped',
    senderOrganizationId: null,
    senderOrganizationScope: 'unscoped',
    recipientPrincipalId: 'staff',
    recipientPrincipalType: 'agent',
  });
  Object.assign(mockHubSource, {
    messageId: 'unrouted-message',
    messageAuthorization: {
      sender: { agentAuthorization: { mode: 'direct', executionId: 'other' } },
    },
  });
  await expect(
    require('./socialAgents').receiveHubMessageForSavedAgent(
      { tenantId: 'tenant', agentId: 'staff' },
      'unrouted-message',
    ),
  ).rejects.toThrow('HUB_AGENT_RUN_UNAUTHORIZED');
  expect(mockDb.saveMessage).not.toHaveBeenCalled();
  expect(mockEnqueueTrigger).not.toHaveBeenCalled();
  expect(mockSendAgentReceipt).not.toHaveBeenCalled();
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

  const { receiveHubMessageForSavedAgent } = require('./socialAgents');
  await expect(
    receiveHubMessageForSavedAgent({ tenantId: 'tenant', agentId: 'staff' }, 'hub-message-open-1'),
  ).rejects.toThrow('HUB_AGENT_RUN_UNAUTHORIZED');
  expect(mockDb.saveMessage).toHaveBeenCalledTimes(1);
  expect(mockEnqueueTrigger).not.toHaveBeenCalled();
  expect(require('~/server/services/Agents/triggers').getSocialModelResult).not.toHaveBeenCalled();
});
