const express = require('express');
const { getTenantId, getUserId, logger } = require('@librechat/data-schemas');
const {
  createLeafRoomListAccess,
  createNativeBindingVerifier,
  createSocialRoomHandler,
  createSocialRoomsListHandler,
  createSocialSessionHandler,
  createSocialTenantContextGuard,
  getLeafRequestSessionId,
} = require('@librechat/api');
const { requireJwtAuth, checkBan, requireSameOrigin } = require('~/server/middleware');
const db = require('~/models');

const router = express.Router();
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
