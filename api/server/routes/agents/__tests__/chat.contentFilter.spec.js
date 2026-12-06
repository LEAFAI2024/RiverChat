const mockGetFiles = jest.fn();
const mockCreateAgentMessageFenceMethods = jest.fn();
const mockCreateMessageFilterPii = jest.fn(() => (_req, _res, next) => next());
const mockDirectMessageHandler = (_req, _res, next) => next();
const mockModerateText = (_req, _res, next) => next();
const mockBuildEndpointOption = (_req, _res, next) => next();
const mockGetSafeErrorMetadata = jest.fn((error) => ({
  type: error instanceof Error ? 'Error' : 'UnknownError',
  ...(Number.isInteger(error?.response?.status) && { status: error.response.status }),
}));
const mockLogger = {
  warn: jest.fn(),
};
const mockCaptureConversation = jest.fn();
const mockAuthorizeAgentMessageSender = jest.fn();
const mockReadRoleForRequest = jest.fn();
const mockCanAccessAgentResource = jest.fn(() => (_req, _res, next) => next());

jest.mock('@librechat/data-schemas', () => ({
  logger: mockLogger,
  createAgentMessageFenceMethods: mockCreateAgentMessageFenceMethods,
  createAgentConversationDeletionMethods: jest.fn(() => ({
    isAgentConversationDeletionPending: jest.fn().mockResolvedValue(false),
  })),
}));

jest.mock('@librechat/api', () => ({
  createMessageFilterPii: mockCreateMessageFilterPii,
  createDirectMessageHandler: jest.fn(() => mockDirectMessageHandler),
  createAgentMessageHistoryMiddleware: jest.fn(() => (_req, _res, next) => next()),
  getConfiguredSocialTenantId: jest.fn(() => 'tenant-1'),
  generateCheckAccess: jest.fn(() => (_req, _res, next) => next()),
  skipAgentCheck: jest.fn(),
  applyResumeRequest: jest.fn(),
  GenerationJobManager: {
    getJob: jest.fn(),
  },
  getSafeErrorMetadata: mockGetSafeErrorMetadata,
}));

jest.mock('~/server/middleware', () => ({
  moderateText: mockModerateText,
  validateConvoAccess: (_req, _res, next) => next(),
  buildEndpointOption: mockBuildEndpointOption,
  canAccessAgentFromBody: jest.fn(() => (_req, _res, next) => next()),
  canAccessAgentResource: mockCanAccessAgentResource,
}));

jest.mock('~/server/middleware/validate/subagentThreadTurn', () => (_req, _res, next) => next());
jest.mock('~/server/services/PermissionService', () => ({ findAccessibleResources: jest.fn() }));
jest.mock('~/server/middleware/roles/capabilities', () => ({ hasCapability: jest.fn() }));

jest.mock('~/server/controllers/workspace', () => ({
  installTools: (_req, _res, next) => next(),
}));

jest.mock('~/server/services/socialAgents', () => ({
  sendOpenIMChatMessage: jest.fn(),
  sendHubMessageFromSavedAgent: jest.fn(),
  withSocialOwnerNativeScope: jest.fn(),
}));

jest.mock('~/server/services/Endpoints/agents', () => ({
  initializeClient: jest.fn(),
}));
jest.mock('~/server/controllers/agents/request', () => jest.fn());
jest.mock('~/server/controllers/agents/resume', () => jest.fn());
jest.mock('~/server/services/Endpoints/agents/title', () => jest.fn());
jest.mock('~/server/services/leaf', () => ({
  captureConversation: (...args) => mockCaptureConversation(...args),
  authorizeAgentMessageSender: (...args) => mockAuthorizeAgentMessageSender(...args),
  readRoleForRequest: (...args) => mockReadRoleForRequest(...args),
}));
jest.mock('~/models', () => ({
  getFiles: mockGetFiles,
  getRoleByName: jest.fn(),
}));

describe('agents chat content filtering', () => {
  const previousLeafLoginEnabled = process.env.LEAF_LOGIN_ENABLED;
  let directMessageConfig;

  beforeAll(() => {
    process.env.LEAF_LOGIN_ENABLED = 'true';
  });

  afterAll(() => {
    if (previousLeafLoginEnabled === undefined) {
      delete process.env.LEAF_LOGIN_ENABLED;
    } else {
      process.env.LEAF_LOGIN_ENABLED = previousLeafLoginEnabled;
    }
  });

  it('provides owner-scoped canonical file lookup to the message filter', () => {
    require('../chat');

    expect(mockCreateMessageFilterPii).toHaveBeenCalledTimes(1);
    expect(mockCreateMessageFilterPii.mock.calls[0][0]).toMatchObject({
      getFiles: mockGetFiles,
    });
    const { createDirectMessageHandler } = require('@librechat/api');
    const config = createDirectMessageHandler.mock.calls[0][0];
    directMessageConfig = config;
    const authorize = jest.fn();
    const authorizeRelease = jest.fn();
    config.createMessageFenceStore(authorize, authorizeRelease);
    expect(mockCreateAgentMessageFenceMethods).toHaveBeenCalledWith(
      require('mongoose'),
      authorize,
      authorizeRelease,
    );
    expect(config.inMessageFenceOwnerScope).toBe(
      require('~/server/services/socialAgents').withSocialOwnerNativeScope,
    );
  });

  it('passes the verified tenant and live role reader to the sender action authority', async () => {
    const req = { user: { id: 'user-1', provider: 'leaf' } };
    const context = { senderAgentId: 'agent-1', tenantId: 'tenant-1' };
    mockAuthorizeAgentMessageSender.mockResolvedValueOnce(true);
    mockReadRoleForRequest.mockResolvedValue({ name: 'USER' });

    await expect(directMessageConfig.authorizeSenderAction(req, context)).resolves.toBe(true);
    expect(mockAuthorizeAgentMessageSender).toHaveBeenCalledWith(
      req,
      { senderAgentId: context.senderAgentId, tenantId: context.tenantId },
      expect.any(Function),
    );
    await mockAuthorizeAgentMessageSender.mock.calls[0][2]('USER');
    expect(mockReadRoleForRequest).toHaveBeenCalledWith(req, 'USER');
  });

  it('retains Agent EDIT authorization for a non-LEAF user', async () => {
    const { PermissionBits } = require('librechat-data-provider');
    const req = { user: { id: 'user-1', provider: 'local' }, params: {} };

    await expect(
      directMessageConfig.authorizeSenderAction(req, {
        senderAgentId: 'agent-1',
        conversationId: 'convo-1',
      }),
    ).resolves.toBe(true);
    expect(mockCanAccessAgentResource).toHaveBeenCalledWith({
      requiredPermission: PermissionBits.EDIT,
      resourceIdParam: 'agentId',
    });
  });

  it('keeps OpenIM DM ahead of external moderation and normal model setup', () => {
    const router = require('../chat');
    const handlers = router.stack.map((layer) => layer.handle);

    expect(handlers.indexOf(mockDirectMessageHandler)).toBeGreaterThanOrEqual(0);
    expect(handlers.indexOf(mockDirectMessageHandler)).toBeLessThan(
      handlers.indexOf(mockModerateText),
    );
    expect(handlers.indexOf(mockModerateText)).toBeLessThan(
      handlers.indexOf(mockBuildEndpointOption),
    );
  });

  it('captures the server-owned LEAF conversation before invoking the resume controller', async () => {
    mockCaptureConversation.mockResolvedValueOnce(true);
    const router = require('../chat');
    const route = router.stack.find(
      (layer) => layer.route?.path === '/resume' && layer.route.methods.post,
    );
    const capture = route.route.stack[0].handle;
    const req = {
      body: { conversationId: 'claimed-conversation' },
      get: jest.fn(() => '2'),
    };
    const res = {};
    const next = jest.fn();

    await capture(req, res, next);

    expect(mockCaptureConversation).toHaveBeenCalledWith(
      req,
      res,
      'claimed-conversation',
      false,
      2,
    );
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('does not resume when LEAF rejects the requested conversation capture', async () => {
    mockCaptureConversation.mockResolvedValueOnce(false);
    const router = require('../chat');
    const route = router.stack.find(
      (layer) => layer.route?.path === '/resume' && layer.route.methods.post,
    );
    const capture = route.route.stack[0].handle;
    const next = jest.fn();

    await capture(
      { body: { conversationId: 'unavailable-conversation' }, get: jest.fn(() => undefined) },
      {},
      next,
    );

    expect(next).not.toHaveBeenCalled();
  });

  it('logs only bounded metadata when resume context restoration fails', async () => {
    const api = require('@librechat/api');
    const router = require('../chat');
    const restoreResumeContext = router.stack.find(
      (layer) => layer.handle?.name === 'restoreResumeContext',
    )?.handle;
    const rawValue = 'PRIVATE-RESUME-CONTEXT';
    const restoreError = Object.assign(new Error(rawValue), {
      response: { status: 503, data: rawValue },
    });
    api.GenerationJobManager.getJob.mockRejectedValueOnce(restoreError);
    const next = jest.fn();

    await restoreResumeContext(
      {
        path: '/resume',
        body: { conversationId: 'conversation-1' },
      },
      {},
      next,
    );

    expect(mockGetSafeErrorMetadata).toHaveBeenCalledWith(restoreError);
    expect(mockLogger.warn).toHaveBeenCalledWith('[agents/chat] Failed to restore resume context', {
      type: 'Error',
      status: 503,
    });
    expect(JSON.stringify(mockLogger.warn.mock.calls)).not.toContain(rawValue);
    expect(next).toHaveBeenCalledTimes(1);
  });
});
