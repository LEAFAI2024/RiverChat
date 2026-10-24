const { Types } = require('mongoose');
const { logger, runAsSystem, tenantStorage } = require('@librechat/data-schemas');
const {
  createLeafRuntime,
  createWhatsAppCompanyLineAdminAccess,
  createWorkHandoffAuthority,
  invalidateCachedAuthUserDoc,
} = require('@librechat/api');
const {
  CacheKeys,
  SystemRoles,
  PermissionTypes,
  Permissions,
  PermissionBits,
  ResourceType,
} = require('librechat-data-provider');
const {
  findUser,
  createUser,
  updateUser,
  getFiles,
  getConvo,
  getAgent,
  getRoleByName,
  findUsers,
  claimVerifiedLeafNativeUserTenant,
  createWorkHandoff,
  getReceivedWorkHandoff,
  listReceivedWorkHandoffs,
  listSentWorkHandoffs,
  listAdministrativeWorkHandoffs,
  getSentWorkHandoff,
  claimWorkHandoff,
  reassignPendingWorkHandoff,
  cancelWorkHandoff,
  updateWorkHandoff,
  saveWorkHandoffDraft,
  verifyWorkHandoffDraft,
  getUserPrincipals,
  hasPermission,
  recordAuditEntry,
} = require('~/models');
const { hasCapability } = require('~/server/middleware/roles/capabilities');
const { checkPermission } = require('~/server/services/PermissionService');
const { getModelsConfig } = require('~/server/controllers/ModelController');
const { getAppConfig } = require('~/server/services/Config');
const { loginController } = require('~/server/controllers/auth/LoginController');
const getLogStores = require('~/cache/getLogStores');
const middleware = require('~/server/middleware');

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

module.exports = createLeafRuntime({
  env: process.env,
  getRoleByName,
  handoff: {
    ...createWorkHandoffAuthority({
      tenantStorage,
      findUser,
      getAgent,
      getRoleByName,
      getUserPrincipals,
      hasPermission,
    }),
    store: {
      createWorkHandoff,
      getReceivedWorkHandoff,
      listReceivedWorkHandoffs,
      listSentWorkHandoffs,
      listAdministrativeWorkHandoffs,
      getSentWorkHandoff,
      claimWorkHandoff,
      reassignPendingWorkHandoff,
      cancelWorkHandoff,
      updateWorkHandoff,
    },
    drafts: { saveWorkHandoffDraft, verifyWorkHandoffDraft },
    loadConfig: getAppConfig,
  },
  handoffAdmin: {
    hasCapability,
    audit: { recordAuditEntry },
  },
  // Reuse the installed byte-based detector; uploaded browser MIME is not authority.
  detectWhatsAppUploadType: async (path) => (await import('file-type')).fileTypeFromFile(path),
  whatsappCompanyLineAdmin: {
    ...createWhatsAppCompanyLineAdminAccess({
      tenantId: process.env.LEAF_TENANT_ID,
      hasCapability: (request, capability, options) =>
        hasCapability(request.user, capability, options),
    }),
    isEligiblePlatformUser: async (context, platformUserId) => {
      if (!Types.ObjectId.isValid(platformUserId)) return false;
      const user = await findUser(
        { _id: new Types.ObjectId(platformUserId), tenantId: context.tenantId },
        '_id',
      );
      return user !== null;
    },
    listEligiblePlatformUsers: async (context, query) => {
      const criteria = { tenantId: context.tenantId };
      if (query.search !== null) {
        criteria.name = { $regex: escapeRegex(query.search), $options: 'i' };
      }
      const users = await findUsers(criteria, '_id name', {
        limit: query.limit,
        offset: query.offset,
        sort: { name: 1, _id: 1 },
      });
      return users.map((user) => {
        const platformUserId = user._id?.toString();
        if (
          typeof platformUserId !== 'string' ||
          platformUserId.length === 0 ||
          typeof user.name !== 'string' ||
          user.name.length === 0 ||
          user.name.trim() !== user.name
        ) {
          throw new Error('Platform user directory record is invalid');
        }
        return { platformUserId, displayName: user.name };
      });
    },
  },
  isLeafUser: (req) => req.user?.provider === 'leaf',
  getOwnedConversation: async (userId, conversationId) =>
    (await getConvo(userId, conversationId)) !== null,
  getVoiceConversation: async (userId, conversationId) => {
    const conversation = await getConvo(userId, conversationId);
    if (!conversation) return null;
    return {
      endpoint: conversation.endpoint,
      model: conversation.model,
      agentId: conversation.endpoint === 'agents' ? conversation.agent_id : null,
    };
  },
  canUseVoiceAgent: async (req, agentId) => {
    if (!req.user?.id || !req.user.role) return false;
    const role = await getRoleByName(req.user.role);
    if (role?.permissions?.[PermissionTypes.AGENTS]?.[Permissions.USE] !== true) return false;
    const agent = await getAgent({ id: agentId });
    if (!agent?._id) return false;
    return checkPermission({
      userId: req.user.id,
      role: req.user.role,
      resourceType: ResourceType.AGENT,
      resourceId: agent._id,
      requiredPermission: PermissionBits.VIEW,
    });
  },
  canUseOpenAIModel: async (req, model) => {
    if (!req.user?.id || typeof model !== 'string') return false;
    const configured = await getModelsConfig(req);
    return Array.isArray(configured?.openAI) && configured.openAI.includes(model);
  },
  requireAuth: middleware.requireJwtAuth,
  loginLimiter: middleware.loginLimiter,
  checkBan: middleware.checkBan,
  getNativeUserId: (req) => req.user?.id ?? req.user?._id?.toString(),
  findNativeUser: (id) => runAsSystem(async () => await findUser({ _id: id })),
  findOwnedComposerFiles: async (owner, ids) => {
    const files = await getFiles({ user: owner, file_id: { $in: ids } }, {}, 'file_id');
    return files.map((file) => file.file_id);
  },
  createNativeUser: async (id, identity, tenantId) => {
    await tenantStorage.run({ tenantId }, () =>
      createUser({
        _id: new Types.ObjectId(id),
        email: identity.email,
        name: identity.name,
        provider: 'leaf',
        idOnTheSource: identity.leafUserId,
        tenantId,
        role: SystemRoles.USER,
      }),
    );
  },
  claimNativeUserTenant: (id, identity, tenantId) =>
    claimVerifiedLeafNativeUserTenant({
      userId: id,
      leafUserId: identity.leafUserId,
      tenantId,
    }),
  updateNativeUser: async (id, identity) => {
    await updateUser(id, { email: identity.email, name: identity.name });
  },
  invalidateNativeUser: (id) =>
    invalidateCachedAuthUserDoc(getLogStores(CacheKeys.AUTH_USER_DOC), { userId: id }),
  issueNativeSession: async (req, res, id) => {
    const user = await runAsSystem(async () => await findUser({ _id: id }));
    const tenantId = process.env.LEAF_TENANT_ID;
    if (!tenantId || user?.tenantId !== tenantId) throw new Error('NATIVE_USER_TENANT_REQUIRED');
    req.user = user;
    await tenantStorage.run({ tenantId, userId: id }, async () => {
      await loginController(req, res);
    });
  },
  reportFailure: (code, diagnostic) => {
    const message = `[leaf-access] ${code}`;
    if (diagnostic) logger.error(message, diagnostic);
    else logger.error(message);
  },
});
