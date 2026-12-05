const mongoose = require('mongoose');
const { getVoiceConversationIdentity, canUseBoundVoiceAgent } = require('./voiceConversation');
const reportWhatsAppStatus = require('../../utils/whatsappStatusLog');
const { bind: bindRegisteredLeafNamespaceResolver } = require('./leafNamespaceResolver');
const { Types } = mongoose;
const {
  logger,
  runAsSystem,
  tenantStorage,
  SystemCapabilities,
} = require('@librechat/data-schemas');
const {
  createActionGovernanceMethods,
  createOwnedNativeInstructionImageMethods,
  createOwnedNativeUserInstructionMethods,
  createWorkspaceMethods,
  createPrivateEmailSendJournal,
  createPrivateDraftJournal,
  createPrivateDraftReadGrantStore,
  createPrivateEmailApprovalStore,
  createPrivateDraftFileLookup,
  createMatterPendingMethods,
} = require('@librechat/data-schemas');
const {
  createLeafRuntime,
  createWhatsAppCompanyLineAdminAccess,
  createWhatsAppCompanyLineAdminUserResolvers,
  createWorkHandoffAuthority,
  invalidateCachedAuthUserDoc,
  GenerationJobManager,
  resolveNativeRequestTenantId,
  createWorkspaceSessionResolver,
  createSocialSessionResolver,
  createLeafFeatureAuthorizer,
  createNativeInstructionImageOpener,
  createPersonalContactCardPhotoResolver,
  createPrivateEmailHostOptions,
  createPrivateEmailOwnerRunner,
  createVoiceInputRepository,
  resolveStrictAppConfig,
  createManualDraftAgentResolver,
  getAppConfigOptionsFromUser,
} = require('@librechat/api');
const { getSocialContinuationHost } = require('~/server/services/Agents/triggers');
const {
  CacheKeys,
  SystemRoles,
  FileSources,
  EModelEndpoint,
  MAX_LEAF_PERSONAL_CONTACT_CARD_IMAGE_BYTES,
  checkOpenAIStorage,
  PermissionTypes,
  PermissionBits,
  Permissions,
  ResourceType,
} = require('librechat-data-provider');
const {
  findUser,
  createUser,
  updateUser,
  getFiles,
  getConvo,
  saveConvo,
  getMessages,
  saveVoiceInputMessage,
  getPrivateMessageTexts,
  deleteConvos,
  getAgent,
  getListAgentsByAccess,
  getUserKey,
  getUserKeyValues,
  getRoleByName,
  findRolesByNames,
  listVerifiedLeafTenantUsers,
  listTenantLeafDirectoryAccounts,
  findLeafNativeUserForTenant,
  findVerifiedLeafNativeUser,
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
  privateMailboxes,
  getPrivateEmailConversationSnapshot,
  hasPrivateEmailConversationShare,
  protectPrivateEmailConversation,
  createPrivateEmailConversation,
} = require('~/models');
const { hasCapability } = require('~/server/middleware/roles/capabilities');
const { checkAccess } = require('@librechat/api');
const { checkPermission } = require('~/server/services/PermissionService');
const { getModelsConfig } = require('~/server/controllers/ModelController');
const { getAppConfig } = require('~/server/services/Config');
const { createAgentAccessCheck } = require('~/server/controllers/agents/steer');
const {
  createAgentMessageActionAccess,
} = require('~/server/controllers/agents/agentMessageActionAccess');
const { loginController } = require('~/server/controllers/auth/LoginController');
const getLogStores = require('~/cache/getLogStores');
const middleware = require('~/server/middleware');
const { getStrategyFunctions } = require('~/server/services/Files/strategies');
const { Readable } = require('stream');
const { getOpenAIClient } = require('~/server/controllers/assistants/helpers');
const { resolveProjectAssistantPermissions } = require('./projectAssistantPermissions');

const openPersonalContactCardImageFile = createNativeInstructionImageOpener(getStrategyFunctions);
const resolvePersonalContactCardImage = createPersonalContactCardPhotoResolver({
  maxBytes: (req) =>
    req.config?.config?.leafContacts?.personalCardImageMaxBytes ??
    MAX_LEAF_PERSONAL_CONTACT_CARD_IMAGE_BYTES,
  findOwnedFiles: async (userId, tenantId, fileIds) =>
    (await getFiles({ user: userId, tenantId, file_id: { $in: fileIds } }, null, {
      file_id: 1,
      filepath: 1,
      storageKey: 1,
      storageRegion: 1,
      source: 1,
      type: 1,
      bytes: 1,
      model: 1,
      tenantId: 1,
    })) ?? [],
  openFile: async (req, file) => {
    if (checkOpenAIStorage(file.source)) {
      if (!file.model) return null;
      const requestBody = req.body;
      let result;
      try {
        req.body = { ...requestBody, model: file.model };
        const endpointMap = {
          [FileSources.openai]: EModelEndpoint.assistants,
          [FileSources.azure]: EModelEndpoint.azureAssistants,
        };
        const { openai } = await getOpenAIClient({
          req,
          res: req.res,
          overrideEndpoint: endpointMap[file.source],
        });
        result = await getStrategyFunctions(file.source).getDownloadStream(file.file_id, openai);
      } finally {
        req.body = requestBody;
      }
      const stream =
        result?.body && typeof result.body.getReader === 'function'
          ? Readable.fromWeb(result.body)
          : (result?.body ?? result);
      return stream && typeof stream[Symbol.asyncIterator] === 'function' ? stream : null;
    }
    return openPersonalContactCardImageFile(req, {
      source: file.source,
      filepath: file.filepath,
      storageKey: file.storageKey,
      storageRegion: file.storageRegion,
    });
  },
  detectMimeType: async (bytes) => {
    const { fileTypeFromBuffer } = await import('file-type');
    return (await fileTypeFromBuffer(Buffer.from(bytes)))?.mime;
  },
});

const privateEmail = createPrivateEmailHostOptions({
  roundcubeUrl: process.env.LEAF_EMAIL_ROUNDCUBE_URL,
  credentialKey: process.env.LEAF_EMAIL_CREDENTIAL_KEY,
  signInBridgeKey: process.env.LEAF_EMAIL_SIGNIN_BRIDGE_KEY,
  runAsOwner: createPrivateEmailOwnerRunner(tenantStorage),
  privateMailboxes,
  createConversation: createPrivateEmailConversation,
  getConversation: getPrivateEmailConversationSnapshot,
  hasConversationShare: hasPrivateEmailConversationShare,
  protectPrivateEmailConversation,
  // Bind the Email MCP scope only when sharing and Memory can enforce durable privacy.
  newMailboxId: () => new Types.ObjectId().toString(),
  requireCsrf: middleware.requireSameOrigin,
  reportConnectFailure: ({ stage, code }) =>
    logger.error('[leaf-email] private mailbox connection failed', { stage, code }),
});

const socialSessionResolver = createSocialSessionResolver({
  load: (userId, deliveryKey) =>
    getSocialContinuationHost().loadSessionAdmission(userId, deliveryKey),
  resolveSession: async () => {
    throw new Error('SOCIAL_SESSION_BRIDGE_UNAVAILABLE');
  },
  tenantId: (req) => {
    const socialTenantId = process.env.SOCIAL_TENANT_ID || process.env.LEAF_TENANT_ID;
    const userTenantId = req.user?.tenantId;
    return socialTenantId && (userTenantId == null || userTenantId === socialTenantId)
      ? socialTenantId
      : undefined;
  },
  authorize: (proof) => getSocialContinuationHost().authorizeSession(proof),
});

module.exports = createLeafRuntime({
  matterPending: createMatterPendingMethods(mongoose),
  listTenantLeafDirectoryAccounts,
  getNativeTenantId: resolveNativeRequestTenantId,
  resolveWorkspaceSession: createWorkspaceSessionResolver({
    store: createWorkspaceMethods(mongoose),
    getConversation: getConvo,
    canUseAgent: (req, agentId) =>
      createAgentAccessCheck(req, (name) => module.exports.readRoleForRequest(req, name))({
        agentId,
        endpoint: 'agents',
      }),
    getWorkspaceConfig: (req) => req.config?.config?.workspace,
    canRunTodo: async (req) => {
      await createLeafFeatureAuthorizer(req, {
        getRoleForRequest: (request, name) => module.exports.readRoleForRequest(request, name),
      })(PermissionTypes.LEAF_TODOS, 'CREATE');
      return true;
    },
  }),
  resolveSocialSession: (request, bridge) =>
    socialSessionResolver(request, (userId, sessionHash) =>
      bridge.resolveSessionReference(userId, sessionHash),
    ),
  actionGovernance: {
    store: createActionGovernanceMethods(mongoose),
    sources: createOwnedNativeUserInstructionMethods(mongoose),
    images: createOwnedNativeInstructionImageMethods(mongoose),
    openImage: createNativeInstructionImageOpener(getStrategyFunctions),
    detectImage: async (bytes) => {
      const { fileTypeFromBuffer } = await import('file-type');
      const detected = await fileTypeFromBuffer(bytes);
      return detected ? { mime: detected.mime } : undefined;
    },
    generation: GenerationJobManager,
    loadConfig: getAppConfig,
  },
  env: process.env,
  getWhatsAppRuntimeConfig: () => getAppConfig({ baseOnly: true }),
  getCompanyFormsRuntimeConfig: () => getAppConfig({ baseOnly: true }),
  getFilexRuntimeConfig: () => getAppConfig({ baseOnly: true }),
  privateEmail,
  emailSender: {
    baseUrl: process.env.LEAF_EMAIL_ROUNDCUBE_URL,
    fetch,
    journal: createPrivateEmailSendJournal(mongoose.connection),
    drafts: createPrivateDraftJournal(mongoose.connection),
    draftReadGrants: createPrivateDraftReadGrantStore(mongoose.connection),
    approvals: createPrivateEmailApprovalStore(mongoose.connection),
    policies: createActionGovernanceMethods(mongoose),
    generation: GenerationJobManager,
    sources: createOwnedNativeUserInstructionMethods(mongoose),
    fileLookup: createPrivateDraftFileLookup(mongoose.model('File')),
    loadConfig: getAppConfig,
    manualRisk: {
      resolveAuthorizedAgent: createManualDraftAgentResolver({
        getConversation: getConvo,
        getAgent: (id) => getAgent({ id }),
        getConfiguredAgent: (_id) => getAgent({ _id }),
        canUseAgent: (req, agentId) =>
          createAgentAccessCheck(req, (name) => module.exports.readRoleForRequest(req, name))({
            agentId,
            endpoint: 'agents',
          }),
      }),
      db: { getUserKey, getUserKeyValues },
      loadConfig: (user) => getAppConfig(getAppConfigOptionsFromUser(user)),
    },
    runAsOwner: (owner, operation) =>
      tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, operation),
  },
  resolvePersonalContactCardImage: async (req, owner) =>
    resolvePersonalContactCardImage(req, owner),
  getRoleByName,
  findRolesByNames,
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
    ...createWhatsAppCompanyLineAdminUserResolvers(listVerifiedLeafTenantUsers),
    authorizeProjectAssistantAssignments: async (request, context, permission) => {
      const access = createWhatsAppCompanyLineAdminAccess({
        tenantId: process.env.LEAF_TENANT_ID,
        hasCapability: (currentRequest, capability, options) =>
          hasCapability(currentRequest.user, capability, options),
      });
      if (!(await access.authorize(request, context, permission))) return false;
      const user = request.user;
      const platformOnly = user?.tenantId === undefined;
      return hasCapability(
        user,
        permission === 'read' ? SystemCapabilities.READ_AGENTS : SystemCapabilities.MANAGE_AGENTS,
        { platformOnly },
      );
    },
    listProjectAssistantCandidates: async (tenantId) => {
      const page = await getListAgentsByAccess({
        accessibleIds: null,
        tenantId,
        otherParams: { tenantId },
        limit: 1000,
        after: null,
      });
      if (page.has_more) throw new Error('PROJECT_ASSISTANT_CANDIDATES_LIMIT_EXCEEDED');
      return page.data.map((agent) => ({
        assistantId: agent.id,
        name: typeof agent.name === 'string' && agent.name.trim() ? agent.name : agent.id,
      }));
    },
    resolveProjectAssistant: async (tenantId, assistantId) => {
      const agent = await getAgent(
        { id: assistantId, tenantId },
        { id: 1, name: 1, tenantId: 1, _id: 1 },
      );
      if (!agent || agent.tenantId !== tenantId) return null;
      return {
        assistantId: agent.id,
        name: typeof agent.name === 'string' && agent.name.trim() ? agent.name : agent.id,
        resourceId: agent._id.toString(),
      };
    },
    getProjectAssistantPermissions: (input) =>
      tenantStorage.run({ tenantId: input.tenantId }, () =>
        resolveProjectAssistantPermissions(input, {
          getAgent,
          findVerifiedLeafNativeUser,
          getUserPrincipals,
          hasPermission,
          getRoleByName,
        }),
      ),
  },
  isLeafUser: (req) => req.user?.provider === 'leaf',
  getOwnedConversation: async (userId, conversationId) =>
    (await getConvo(userId, conversationId)) !== null,
  voiceInputRepository: (request, principal) =>
    createVoiceInputRepository(
      {
        getMessages,
        getPrivateMessageTexts,
        saveVoiceInputMessage,
        getConvo,
        saveConvo,
        getConfig: () => resolveStrictAppConfig(getAppConfig, request.user),
        getKey: () => process.env.CREDS_KEY ?? '',
      },
      principal,
    ),
  saveSpecialConversation: (req, conversation) =>
    saveConvo(
      { userId: req.user.id, isTemporary: false, interfaceConfig: req.config?.interfaceConfig },
      conversation,
    ),
  readOwnedNewSpecialConversation: (req, conversationId) => getConvo(req.user.id, conversationId),
  removeNewSpecialConversation: (req, conversationId) =>
    deleteConvos(req.user.id, { conversationId }),
  canUseSpecialAgent: (req, agentId, readRole) =>
    createAgentAccessCheck(req, readRole)({ agentId, endpoint: 'agents' }),
  authorizeAgentMessageSender: createAgentMessageActionAccess({
    checkUse: (user, readRole) =>
      checkAccess({
        user,
        permissionType: PermissionTypes.AGENTS,
        permissions: [Permissions.USE],
        getRoleByName: readRole,
      }),
    getAgent: (id, tenantId) => getAgent({ id, tenantId }),
    checkAgentView: ({ user, agent }) =>
      checkPermission({
        userId: user.id,
        role: user.role,
        resourceType: ResourceType.AGENT,
        resourceId: agent._id,
        requiredPermission: PermissionBits.VIEW,
      }),
  }),
  getSpecialPresetAgentModel: async (req, agentId) => {
    const tenantId = req.user?.tenantId;
    if (typeof tenantId !== 'string' || !tenantId) return null;
    const agent = await getAgent({ id: agentId, tenantId });
    return typeof agent?.model === 'string' && agent.model ? agent.model : null;
  },
  configureSpecialConversation: middleware.configMiddleware,
  getVoiceConversation: (userId, conversationId) =>
    getVoiceConversationIdentity(getConvo, getAgent, userId, conversationId),
  canUseVoiceAgent: (req, agentId) =>
    canUseBoundVoiceAgent(
      req,
      agentId,
      getAgent,
      createAgentAccessCheck(req, (name) => module.exports.readRoleForRequest(req, name)),
    ),
  canUseOpenAIModel: async (req, model) => {
    if (!req.user?.id || typeof model !== 'string') return false;
    const configured = await getModelsConfig(req);
    return Array.isArray(configured?.openAI) && configured.openAI.includes(model);
  },
  requireAuth: middleware.requireJwtAuth,
  loginLimiter: middleware.loginLimiter,
  checkBan: middleware.checkBan,
  getNativeUserId: (req) => req.user?.id ?? req.user?._id?.toString(),
  runAsSystem,
  tenantStorage,
  findNativeUser: (id) => findUser({ _id: id }),
  findLeafNativeUserForTenant,
  findVerifiedContactNativeUser: (id, identity) =>
    findVerifiedLeafNativeUser({
      tenantId: identity.tenantId,
      riverUserId: id,
      leafUserId: identity.leafUserId,
    }),
  findOwnedComposerFiles: async (owner, ids) => {
    const files = await getFiles({ user: owner, file_id: { $in: ids } }, {}, 'file_id');
    return files.map((file) => file.file_id);
  },
  createNativeUser: async (id, identity, tenantId, leafWorkspaceSetupStatus) => {
    await tenantStorage.run({ tenantId }, () =>
      createUser({
        _id: new Types.ObjectId(id),
        email: identity.email,
        name: identity.name,
        provider: 'leaf',
        idOnTheSource: identity.leafUserId,
        tenantId,
        role: SystemRoles.USER,
        leafWorkspaceSetupStatus,
        onboardingStatus: 'required',
      }),
    );
  },
  updateNativeUser: async (id, identity) => {
    await updateUser(id, { email: identity.email, name: identity.name });
  },
  bindNativeUserTenant: async (id, identity, tenantId) => {
    const bound = await runAsSystem(() =>
      updateUser(
        id,
        { tenantId },
        {
          provider: 'leaf',
          idOnTheSource: identity.leafUserId,
          $or: [{ tenantId }, { tenantId: { $exists: false } }],
        },
        { preserveExpiresAt: true },
      ),
    );
    if (
      !bound ||
      bound.provider !== 'leaf' ||
      bound.idOnTheSource !== identity.leafUserId ||
      bound.tenantId !== tenantId
    ) {
      throw new Error('NATIVE_TENANT_BINDING_NOT_APPLIED');
    }
  },
  invalidateNativeUser: (id) =>
    invalidateCachedAuthUserDoc(getLogStores(CacheKeys.AUTH_USER_DOC), { userId: id }),
  issueNativeSession: (req, res) => loginController(req, res),
  reportFailure: (code, diagnostic) => {
    const message = `[leaf-access] ${code}`;
    if (diagnostic) logger.error(message, diagnostic);
    else logger.error(message);
  },
  reportWhatsAppStatus,
});

bindRegisteredLeafNamespaceResolver(module.exports.resolveRegisteredNativeNamespace);
