const mockAttempts = { get: jest.fn(), begin: jest.fn(), markAccepted: jest.fn() };
const mockPrincipal = { getActivePlatform: jest.fn() };
const mockDb = {
  getAgent: jest.fn(),
  getConvo: jest.fn(),
  getMessage: jest.fn(),
  getUniqueActiveSocialHubAddressByAddress: jest.fn(),
};
const mockJob = jest.fn();
const mockSubmit = jest.fn();

jest.mock('~/models', () => mockDb);
jest.mock('~/server/services/Agents/triggers', () => ({}));
jest.mock('@librechat/data-schemas', () => ({
  runAsSystem: (fn) => fn(),
  tenantStorage: { run: (_scope, fn) => fn() },
  createSocialReplyAttemptMethods: () => mockAttempts,
  createSocialAgentPrincipalMethods: () => mockPrincipal,
}));
jest.mock('@librechat/api', () => ({
  createMasterConversationSender: jest.requireActual('../../../packages/api/src/social/masterSend')
    .createMasterConversationSender,
  GenerationJobManager: { getJob: (...args) => mockJob(...args) },
  createDirectAgentCapabilityAuthority: () => async () => ({ decision: 'allow' }),
  createDirectAgentReceiveAuthority: () => jest.fn(),
  createDirectAgentReceiptAuthority: () => jest.fn(),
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
  mockDb.getConvo.mockImplementation(async (_user, id) => ({
    user: 'user',
    tenantId: 'tenant',
    agent_id: id === 'master' ? 'master-agent' : 'staff',
  }));
  mockDb.getMessage.mockImplementation(async ({ messageId }) =>
    messageId === 'reply'
      ? {
          user: 'user',
          tenantId: 'tenant',
          conversationId: 'master',
          messageId,
          parentMessageId: 'question',
          isCreatedByUser: false,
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
  mockDb.getAgent.mockImplementation(async ({ id }) => ({ _id: id, id }));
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

it('does not submit a response belonging to a different generation', async () => {
  mockJob.mockResolvedValue({ status: 'complete', metadata: { userId: 'other' } });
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
