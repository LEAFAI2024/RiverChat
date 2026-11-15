const express = require('express');
const { PermissionTypes, Permissions, PermissionBits } = require('librechat-data-provider');
const { getTenantId, getUserId, logger } = require('@librechat/data-schemas');
const {
  createLeafRoomListAccess,
  createSocialHubRouter,
  SocialSendStageError,
  createHubOidcJwksRouter,
  generateCheckAccess,
  getBrowserOpenIMAddresses,
  getConfiguredSocialTenantId,
  createNativeBindingVerifier,
  createSocialRoomHandler,
  createSocialRoomsListHandler,
  createSocialSessionHandler,
  createSocialTenantContextGuard,
  createSocialMasterRecipientsHandler,
  getLeafRequestSessionId,
} = require('@librechat/api');
const {
  requireJwtAuth,
  checkBan,
  requireSameOrigin,
  canAccessAgentResource,
  configMiddleware,
} = require('~/server/middleware');
const db = require('~/models');

const router = express.Router();
const socialAgents = require('~/server/services/socialAgents');
const requireSocialTenantContext = createSocialTenantContextGuard({ getTenantId, getUserId });
const checkAgentUse = generateCheckAccess({
  permissionType: PermissionTypes.AGENTS,
  permissions: [Permissions.USE],
  getRoleByName: db.getRoleByName,
});
const agentRouter = express.Router();
const masterRouter = express.Router();
agentRouter.use(
  createSocialHubRouter({
    db,
    env: process.env,
    oidcRouter: createHubOidcJwksRouter({ env: process.env }),
    checkAgentReceiveSource: async (selector, proof) =>
      'mode' in selector ? socialAgents.authorizeDirectAgentReceive(selector, proof) : null,
    checkAgentReceiptAuthority: socialAgents.authorizeDirectAgentReceipt,
    checkDirectAgentCapability: socialAgents.authorizeDirectAgentCapability,
    provisionPlatformAgent: socialAgents.provisionPlatformSocialAgent,
    logError: (message) => logger.error(message),
  }),
);

const leaf = process.env.LEAF_LOGIN_ENABLED === 'true' ? require('~/server/services/leaf') : null;
const verifyBinding = createNativeBindingVerifier({
  getSecret: () => process.env.JWT_REFRESH_SECRET,
  findSession: db.findSession,
});
const resolveGroup =
  leaf &&
  (async (req, groupId) => {
    const scope = await leaf.resolveSocialGroupScope(req, groupId);
    if (!scope || !(await verifyBinding(req, scope.userId, scope.sessionId))) return null;
    return scope;
  });
const authorizeRooms =
  resolveGroup &&
  createLeafRoomListAccess({
    getUserId: (req) => req.user?.id,
    getTenantId,
    getUserTenantId: (req) => req.user?.tenantId,
    getSessionId: getLeafRequestSessionId,
    getRoom: db.getSocialRoom,
    getMember: db.getSocialRoomMember,
    getIdentity: db.getSocialIdentity,
    resolveGroup,
    verifyBinding,
  });
const getOpenIMConfig = () => {
  const {
    OPENIM_API_URL: apiUrl,
    OPENIM_PUBLIC_API_URL: apiAddr,
    OPENIM_PUBLIC_WS_URL: wsAddr,
    OPENIM_ADMIN_USER_ID: adminUserId,
    OPENIM_SECRET: secret,
  } = process.env;
  const timeoutMs = Number(process.env.OPENIM_REQUEST_TIMEOUT_MS ?? '10000');
  if (
    !apiUrl ||
    !apiAddr ||
    !wsAddr ||
    !adminUserId ||
    !secret ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs <= 0
  )
    return undefined;
  return { apiUrl, apiAddr, wsAddr, adminUserId, secret, timeoutMs };
};
const logError = (message) => logger.error(message);
masterRouter.get(
  '/master/:conversationId/recipients',
  requireJwtAuth,
  checkBan,
  requireSocialTenantContext,
  checkAgentUse,
  configMiddleware,
  createSocialMasterRecipientsHandler({
    capture: (req, res, id) =>
      leaf
        ? leaf.captureConversation(req, res, id, false, 2)
        : Promise.reject(new Error('LEAF_UNAVAILABLE')),
    list: (req, res) => leaf.listSocialMasterTargets(req, res),
    userId: getUserId,
    tenantId: () => getConfiguredSocialTenantId(process.env),
    getConversation: (userId, id) => db.getConvo(userId, id),
    reportFailure: () => logger.error('[Social] SOCIAL_MASTER_RECIPIENTS_FAILED'),
  }),
);
masterRouter.post(
  '/master/:conversationId/send/:recipientAgentId',
  requireJwtAuth,
  checkBan,
  requireSocialTenantContext,
  requireSameOrigin,
  checkAgentUse,
  configMiddleware,
  canAccessAgentResource({
    requiredPermission: PermissionBits.VIEW,
    resourceIdParam: 'recipientAgentId',
  }),
  async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (
      !leaf ||
      !req.body ||
      Object.keys(req.body).join(',') !== 'responseMessageId' ||
      typeof req.body.responseMessageId !== 'string'
    )
      return res.status(400).json({ error: 'SOCIAL_MASTER_INVALID' });
    try {
      if (!(await leaf.captureConversation(req, res, req.params.conversationId, false, 2))) return;
      const result = await socialAgents.sendMasterConversation({
        tenantId: getConfiguredSocialTenantId(process.env),
        userId: getUserId(req.user),
        conversationId: req.params.conversationId,
        responseMessageId: req.body.responseMessageId,
        recipientAgentId: req.params.recipientAgentId,
        resolveBinding: () => leaf.resolveSocialMasterTarget(req, res, req.params.recipientAgentId),
      });
      return res.status(result.status === 'accepted' ? 200 : 202).json(result);
    } catch {
      logger.error('[Social] SOCIAL_MASTER_SEND_FAILED');
      return res.status(503).json({ error: 'SOCIAL_MASTER_SEND_UNAVAILABLE' });
    }
  },
);
agentRouter.post(
  '/agents/:agentId/openim-session',
  requireJwtAuth,
  checkBan,
  requireSocialTenantContext,
  requireSameOrigin,
  checkAgentUse,
  canAccessAgentResource({ requiredPermission: PermissionBits.EDIT, resourceIdParam: 'agentId' }),
  async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const browserAddresses = getBrowserOpenIMAddresses(process.env);
      if (!browserAddresses) {
        return res.status(503).json({ error: 'SOCIAL_AGENT_SESSION_UNAVAILABLE' });
      }
      const session = await socialAgents.createOpenIMSessionForSavedAgent(
        { tenantId: getTenantId(req.user), agentId: req.params.agentId },
        5,
      );
      res.status(200).json({ ...session, ...browserAddresses });
    } catch (error) {
      const code = error instanceof Error ? error.message : 'SOCIAL_AGENT_SESSION_UNAVAILABLE';
      if (code === 'SOCIAL_AGENT_SESSION_UNAUTHORIZED') {
        res.status(403).json({ error: 'SOCIAL_AGENT_SESSION_UNAUTHORIZED' });
        return;
      }
      const safeCode = [
        'SOCIAL_AGENT_SESSION_UNAVAILABLE',
        'HUB_OPENIM_SESSION_REJECTED',
        'HUB_OPENIM_SESSION_UNCONFIRMED',
        'HUB_OPENIM_SESSION_SIGNING_UNAVAILABLE',
      ].includes(code)
        ? code
        : 'SOCIAL_AGENT_SESSION_UNAVAILABLE';
      logger.error(`[Social] ${safeCode}`);
      res.status(503).json({ error: 'SOCIAL_AGENT_SESSION_UNAVAILABLE' });
    }
  },
);
agentRouter.post(
  '/agents/:agentId/hub-message',
  requireJwtAuth,
  checkBan,
  requireSocialTenantContext,
  requireSameOrigin,
  checkAgentUse,
  canAccessAgentResource({ requiredPermission: PermissionBits.EDIT, resourceIdParam: 'agentId' }),
  async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (
      !req.body ||
      typeof req.body !== 'object' ||
      Array.isArray(req.body) ||
      Object.keys(req.body).join(',') !== 'pointer'
    ) {
      res.status(400).json({ error: 'INVALID_HUB_POINTER' });
      return;
    }
    try {
      const message = await socialAgents.fetchHubMessageForSavedAgent(
        { tenantId: getTenantId(req.user), agentId: req.params.agentId },
        req.body.pointer,
      );
      res.status(200).json(message);
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'INVALID_HUB_V2_POINTER') {
        res.status(400).json({ error: 'INVALID_HUB_POINTER' });
        return;
      }
      if (code === 'HUB_DIRECT_AGENT_RECEIVE_UNAUTHORIZED') {
        res.status(403).json({ error: 'HUB_MESSAGE_UNAUTHORIZED' });
        return;
      }
      logger.error('[Social] HUB_DIRECT_AGENT_RECEIVE_FAILED');
      res.status(503).json({ error: 'HUB_MESSAGE_UNAVAILABLE' });
    }
  },
);
agentRouter.post(
  '/agents/:agentId/hub-message/process',
  requireJwtAuth,
  checkBan,
  requireSocialTenantContext,
  requireSameOrigin,
  checkAgentUse,
  canAccessAgentResource({ requiredPermission: PermissionBits.EDIT, resourceIdParam: 'agentId' }),
  async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (
      !req.body ||
      typeof req.body !== 'object' ||
      Array.isArray(req.body) ||
      Object.keys(req.body).join(',') !== 'pointer'
    ) {
      res.status(400).json({ error: 'INVALID_HUB_POINTER' });
      return;
    }
    try {
      const result = await socialAgents.runHubMessageForSavedAgent(
        { tenantId: getTenantId(req.user), agentId: req.params.agentId },
        req.body.pointer,
      );
      res.status(200).json(result);
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'INVALID_HUB_V2_POINTER') {
        res.status(400).json({ error: 'INVALID_HUB_POINTER' });
        return;
      }
      if (
        code === 'HUB_AGENT_RUN_UNAUTHORIZED' ||
        code === 'HUB_DIRECT_AGENT_RECEIVE_UNAUTHORIZED'
      ) {
        res.status(403).json({ error: 'HUB_MESSAGE_UNAUTHORIZED' });
        return;
      }
      logger.error('[Social] HUB_AGENT_RUN_FAILED');
      res.status(503).json({ error: 'HUB_AGENT_RUN_UNAVAILABLE' });
    }
  },
);
agentRouter.post(
  '/agents/:senderAgentId/hub-send/:recipientAgentId',
  requireJwtAuth,
  checkBan,
  requireSocialTenantContext,
  requireSameOrigin,
  checkAgentUse,
  canAccessAgentResource({
    requiredPermission: PermissionBits.EDIT,
    resourceIdParam: 'senderAgentId',
  }),
  canAccessAgentResource({
    requiredPermission: PermissionBits.VIEW,
    resourceIdParam: 'recipientAgentId',
  }),
  async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (
      !req.body ||
      typeof req.body !== 'object' ||
      Array.isArray(req.body) ||
      Object.keys(req.body).sort().join(',') !== 'requestId,requestedAt,text' ||
      typeof req.body.requestId !== 'string' ||
      typeof req.body.text !== 'string'
    ) {
      res.status(400).json({ error: 'INVALID_HUB_AGENT_SEND' });
      return;
    }
    try {
      const result = await socialAgents.sendHubMessageFromSavedAgent({
        tenantId: getConfiguredSocialTenantId(process.env),
        senderAgentId: req.params.senderAgentId,
        recipientAgentId: req.params.recipientAgentId,
        requestId: req.body.requestId,
        requestedAt: req.body.requestedAt,
        text: req.body.text,
      });
      res.status(200).json(result);
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (error?.name === 'AgentTriggerDeliveryConflictError') {
        res.status(409).json({ error: 'HUB_AGENT_SEND_CONFLICT' });
        return;
      }
      if (code === 'INVALID_HUB_AGENT_SEND') {
        res.status(400).json({ error: 'INVALID_HUB_AGENT_SEND' });
        return;
      }
      if (code === 'HUB_AGENT_SEND_UNAUTHORIZED') {
        res.status(403).json({ error: 'HUB_AGENT_SEND_UNAUTHORIZED' });
        return;
      }
      logger.error(
        `[Social] HUB_AGENT_SEND_FAILED stage=${error instanceof SocialSendStageError ? error.stage : 'other'}`,
      );
      res.status(503).json({ error: 'HUB_AGENT_SEND_UNAVAILABLE' });
    }
  },
);
router.use(masterRouter);
if (process.env.SOCIAL_OPENIM_AGENT_RECEIVERS_ENABLED === 'true') {
  router.use(agentRouter);
}

router.use(requireJwtAuth, checkBan, createSocialTenantContextGuard({ getTenantId, getUserId }));
router.post(
  '/im/session',
  requireSameOrigin,
  createSocialSessionHandler({
    db,
    getOpenIMConfig,
    isUserBanned: checkBan.isUserBanned,
    logError,
  }),
);
router.post(
  '/rooms',
  requireSameOrigin,
  createSocialRoomHandler({
    db,
    getConversation: db.getConvoTitleState,
    getOpenIMConfig,
    resolveLeafGroupScope: resolveGroup || undefined,
    verifySourceConversation: leaf?.verifySocialSourceConversation,
    logError,
  }),
);
router.get(
  '/rooms',
  createSocialRoomsListHandler({ db, authorizeRooms: authorizeRooms || undefined, logError }),
);
module.exports = router;
