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
  createNativeBindingAssessor,
  createSocialRoomHandler,
  createSocialRoomsListHandler,
  createSocialRoomProvisioningListHandler,
  createSocialRoomMembersHandler,
  createSocialSessionHandler,
  createSocialTenantContextGuard,
  getLeafRequestSessionId,
} = require('@librechat/api');
const {
  requireJwtAuth,
  checkBan,
  requireSameOrigin,
  canAccessAgentResource,
} = require('~/server/middleware');
const db = require('~/models');
const { getOpenIMConfig } = require('~/server/services/socialOpenIM');

const router = express.Router();
const socialAgents = require('~/server/services/socialAgents');
const requireSocialTenantContext = createSocialTenantContextGuard({ getTenantId, getUserId });
const checkAgentUse = generateCheckAccess({
  permissionType: PermissionTypes.AGENTS,
  permissions: [Permissions.USE],
  getRoleByName: db.getRoleByName,
});
const agentRouter = express.Router();
agentRouter.use(
  createSocialHubRouter({
    db,
    env: process.env,
    oidcRouter: createHubOidcJwksRouter({ env: process.env }),
    checkAgentReceiveSource: async (selector, proof) =>
      'mode' in selector ? socialAgents.authorizeDirectAgentReceive(selector, proof) : null,
    checkAgentReceiptAuthority: socialAgents.authorizeDirectAgentReceipt,
    checkDirectAgentCapability: socialAgents.authorizeDirectAgentCapability,
    checkHubV2Authorization: socialAgents.authorizeHubV2,
    provisionPlatformAgent: socialAgents.provisionPlatformSocialAgent,
    logError: (message) => logger.error(message),
  }),
);

const leaf = process.env.LEAF_LOGIN_ENABLED === 'true' ? require('~/server/services/leaf') : null;
const assessBinding = createNativeBindingAssessor({
  getSecret: () => process.env.JWT_REFRESH_SECRET,
  findSession: db.findSession,
});
const resolveGroupScope =
  leaf && (async (req, groupId) => await leaf.resolveSocialGroupScope(req, groupId));
const resolveGroup =
  leaf &&
  (async (req, groupId) => {
    let denialReason = 'scope_unclassified';
    const scope = await leaf.resolveSocialGroupScope(req, groupId, (reason) => {
      denialReason = reason;
    });
    if (!scope) {
      logger.warn('[Social] Group scope denied', { stage: 'project_scope', reason: denialReason });
      return null;
    }
    const binding = await assessBinding(req, scope.userId, scope.sessionId);
    if (!binding.valid) {
      logger.warn('[Social] Group scope denied', {
        stage: 'native_session_binding',
        reason: binding.reason,
      });
      return null;
    }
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
    resolveGroup: resolveGroupScope,
    assessBinding,
  });
const logError = (message) => logger.error(message);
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
if (process.env.SOCIAL_OPENIM_AGENT_RECEIVERS_ENABLED === 'true') {
  router.use(agentRouter);
}

router.use(requireJwtAuth, checkBan, createSocialTenantContextGuard({ getTenantId, getUserId }));
router.post(
  '/agents/:agentId/hub-message/open',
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
      const result = await socialAgents.receiveHubMessageIntoAgentChat(
        { tenantId: getTenantId(req.user), agentId: req.params.agentId },
        req.user.id,
        req.body.pointer,
      );
      res.status(200).json(result);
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
      if (code === 'HUB_AGENT_CHAT_MESSAGE_CONFLICT') {
        res.status(409).json({ error: 'HUB_MESSAGE_CONFLICT' });
        return;
      }
      logger.error('[Social] HUB_AGENT_CHAT_PERSISTENCE_FAILED');
      res.status(503).json({ error: 'HUB_MESSAGE_UNAVAILABLE' });
    }
  },
);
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
    ...(leaf?.socialRoomRevocationQueue?.withSocialGroupMembershipLock
      ? {
          withProjectMembershipLock(membership, operation) {
            return leaf.socialRoomRevocationQueue.withSocialGroupMembershipLock(
              {
                tenantId: membership.tenantId,
                riverUserId: membership.riverUserId,
                groupId: membership.groupId,
              },
              operation,
            );
          },
        }
      : {}),
    logError,
  }),
);
router.get(
  '/rooms/provisioning',
  createSocialRoomProvisioningListHandler({
    db,
    getTenantId: (req) => getTenantId(req.user),
    resolveLeafGroupScope: resolveGroup || undefined,
    logError,
  }),
);
router.get(
  '/rooms',
  createSocialRoomsListHandler({ db, authorizeRooms: authorizeRooms || undefined, logError }),
);
router.post(
  '/rooms/:roomId/members',
  requireSameOrigin,
  createSocialRoomMembersHandler({
    db,
    getOpenIMConfig,
    logError,
    async getUserProfile(req, userId, scope) {
      const tenantId = scope?.tenantId ?? getTenantId(req.user);
      const user =
        scope && leaf?.findLeafNativeUserForTenant
          ? await leaf.findLeafNativeUserForTenant({ tenantId, riverUserId: userId })
          : await db.findUser({ _id: userId, provider: 'leaf', tenantId }, 'name avatar');
      return user ? { name: user.name, avatar: user.avatar } : null;
    },
    async authorizeRoom(req, roomId, _action, expectedScope) {
      if (!authorizeRooms) return false;
      const room = await db.getSocialRoom(roomId);
      if (
        !room ||
        room.state !== 'active' ||
        room.scope?.kind !== 'leaf_group' ||
        room.scope.tenantId !== getTenantId(req.user) ||
        (expectedScope &&
          (room.scope.tenantId !== expectedScope.tenantId ||
            room.scope.groupId !== expectedScope.groupId ||
            room.openIMGroupId !== expectedScope.openIMGroupId))
      )
        return false;
      const actorMember = await db.getSocialRoomMember({ roomId, userId: req.user.id });
      if (
        !actorMember ||
        actorMember.state !== 'active' ||
        actorMember.sync != null ||
        (actorMember.role !== 'owner' && actorMember.role !== 'member')
      )
        return false;
      const result = await authorizeRooms(req, [roomId], [room]);
      if (Array.isArray(result)) return result.includes(roomId);
      return !!result && Array.isArray(result.allowedIds) && result.allowedIds.includes(roomId);
    },
    async authorizeInvitees(req, roomId, userIds, expectedScope) {
      if (!leaf?.verifySocialRoomInvitees) return false;
      const room = await db.getSocialRoom(roomId);
      if (
        !room ||
        room.state !== 'active' ||
        room.scope?.kind !== 'leaf_group' ||
        room.scope.tenantId !== getTenantId(req.user) ||
        room.scope.tenantId !== expectedScope.tenantId ||
        room.scope.groupId !== expectedScope.groupId ||
        room.openIMGroupId !== expectedScope.openIMGroupId
      )
        return false;
      return leaf.verifySocialRoomInvitees(req, expectedScope.groupId, userIds);
    },
    ...(leaf?.socialRoomRevocationQueue?.withSocialGroupMembershipLock
      ? {
          withProjectMembershipLock(userId, scope, operation) {
            return leaf.socialRoomRevocationQueue.withSocialGroupMembershipLock(
              { tenantId: scope.tenantId, riverUserId: userId, groupId: scope.groupId },
              operation,
            );
          },
        }
      : {}),
  }),
);
module.exports = router;
