const express = require('express');
const request = require('supertest');

const mockNextMiddleware = (_req, _res, next) => next();
const mockLeaf = {
  captureConversation: jest.fn().mockResolvedValue(true),
  listSocialMasterTargets: jest.fn(),
  resolveSocialMasterTarget: jest.fn(),
};
const mockSendMasterConversation = jest.fn().mockResolvedValue({
  status: 'accepted',
  messageId: 'hub-message',
});

jest.mock('librechat-data-provider', () => ({
  PermissionTypes: { AGENTS: 'agents' },
  Permissions: { USE: 'use' },
  PermissionBits: { VIEW: 1, EDIT: 2 },
}));
jest.mock('@librechat/data-schemas', () => ({
  getTenantId: (user) => user.tenantId,
  getUserId: (user) => user.id,
  logger: { error: jest.fn() },
}));
jest.mock('@librechat/api', () => {
  const expressModule = require('express');
  const handler = (_req, res) => res.status(200).json({ agents: [{ agentId: 'staff' }] });
  return {
    createLeafRoomListAccess: () => jest.fn(),
    createSocialHubRouter: () => expressModule.Router(),
    SocialSendStageError: class SocialSendStageError extends Error {},
    createHubOidcJwksRouter: () => expressModule.Router(),
    generateCheckAccess: () => mockNextMiddleware,
    getBrowserOpenIMAddresses: () => null,
    getConfiguredSocialTenantId: () => 'tenant',
    createNativeBindingVerifier: () => jest.fn().mockResolvedValue(true),
    createSocialRoomHandler: () => handler,
    createSocialRoomsListHandler: () => handler,
    createSocialSessionHandler: () => handler,
    createSocialTenantContextGuard: () => mockNextMiddleware,
    createSocialMasterRecipientsHandler: () => handler,
    getLeafRequestSessionId: () => 'session',
  };
});
jest.mock('~/server/middleware', () => {
  const checkBan = mockNextMiddleware;
  checkBan.isUserBanned = jest.fn().mockResolvedValue(false);
  return {
    requireJwtAuth: mockNextMiddleware,
    checkBan,
    requireSameOrigin: mockNextMiddleware,
    canAccessAgentResource: () => mockNextMiddleware,
    configMiddleware: mockNextMiddleware,
  };
});
jest.mock('~/models', () => ({
  getRoleByName: jest.fn(),
  findSession: jest.fn(),
  getConvo: jest.fn(),
}));
jest.mock('~/server/services/socialAgents', () => ({
  authorizeDirectAgentReceive: jest.fn(),
  authorizeDirectAgentReceipt: jest.fn(),
  authorizeDirectAgentCapability: jest.fn(),
  provisionPlatformSocialAgent: jest.fn(),
  sendMasterConversation: (...args) => mockSendMasterConversation(...args),
}));
jest.mock('~/server/services/leaf', () => mockLeaf);

it('keeps the Master recipient API mounted when OpenIM background receivers are disabled', async () => {
  const priorReceiverFlag = process.env.SOCIAL_OPENIM_AGENT_RECEIVERS_ENABLED;
  const priorLeafFlag = process.env.LEAF_LOGIN_ENABLED;
  process.env.SOCIAL_OPENIM_AGENT_RECEIVERS_ENABLED = 'false';
  process.env.LEAF_LOGIN_ENABLED = 'true';
  try {
    let app;
    jest.isolateModules(() => {
      app = express();
      app.use(express.json());
      app.use('/api/social', require('./social'));
    });
    const response = await request(app)
      .get('/api/social/master/conversation/recipients')
      .expect(200);
    expect(response.body).toEqual({ agents: [{ agentId: 'staff' }] });
  } finally {
    if (priorReceiverFlag === undefined) delete process.env.SOCIAL_OPENIM_AGENT_RECEIVERS_ENABLED;
    else process.env.SOCIAL_OPENIM_AGENT_RECEIVERS_ENABLED = priorReceiverFlag;
    if (priorLeafFlag === undefined) delete process.env.LEAF_LOGIN_ENABLED;
    else process.env.LEAF_LOGIN_ENABLED = priorLeafFlag;
  }
});
