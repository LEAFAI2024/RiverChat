const express = require('express');
const mongoose = require('mongoose');
const {
  logger,
  tenantStorage,
  createAgentMessageFenceMethods,
  createAgentConversationDeletionMethods,
} = require('@librechat/data-schemas');
const {
  createMessageFilterPii,
  getPreinspectedPrivateText,
  reportLocatorTraversalFailure,
  generateCheckAccess,
  skipAgentCheck,
  applyResumeRequest,
  GenerationJobManager,
  getSafeErrorMetadata,
  hasManageAgentsCapability,
  createDirectMessageHandler,
  createAgentMessageHistoryMiddleware,
  prepareAgentMessageHistoryForRequest,
  savePrivateTextMessage,
  getConfiguredSocialTenantId,
} = require('@librechat/api');
const {
  PermissionTypes,
  Permissions,
  PermissionBits,
  ResourceType,
} = require('librechat-data-provider');
const {
  moderateText,
  // validateModel,
  validateConvoAccess,
  buildEndpointOption,
  canAccessAgentFromBody,
  canAccessAgentResource,
} = require('~/server/middleware');
const { initializeClient } = require('~/server/services/Endpoints/agents');
const guardSubagentThreadTurn = require('~/server/middleware/validate/subagentThreadTurn');
const AgentController = require('~/server/controllers/agents/request');
const ResumeController = require('~/server/controllers/agents/resume');
const addTitle = require('~/server/services/Endpoints/agents/title');
const workspace = require('~/server/controllers/workspace');
const {
  getFiles,
  getRoleByName,
  getAgents,
  getMessages,
  saveDirectMessageInput,
  saveDirectMessageDeliveryStatus,
  saveMessage,
  appendConvoMessageReference,
  prepareAgentMessageHistory,
  settleAgentMessageHistory,
  finalizeAgentMessageHistory,
  isAgentTriggerPrincipalActive,
} = require('~/models');
const socialAgents = require('~/server/services/socialAgents');
const { findAccessibleResources } = require('~/server/services/PermissionService');
const { hasCapability } = require('~/server/middleware/roles/capabilities');

const router = express.Router();
const leaf = process.env.LEAF_LOGIN_ENABLED === 'true' ? require('~/server/services/leaf') : null;

const checkAgentAccess = generateCheckAccess({
  permissionType: PermissionTypes.AGENTS,
  permissions: [Permissions.USE],
  skipCheck: skipAgentCheck,
  getRoleByName,
});
const checkAgentResourceAccess = canAccessAgentFromBody({
  requiredPermission: PermissionBits.VIEW,
});

function authorizeAgentResource(req, agentId, requiredPermission) {
  return new Promise((resolve, reject) => {
    const scopedReq = Object.create(req);
    scopedReq.params = { ...req.params, agentId };
    const scopedRes = {
      status() {
        return this;
      },
      json() {
        resolve(false);
        return this;
      },
    };
    const next = (error) => (error ? reject(error) : resolve(true));
    Promise.resolve(
      canAccessAgentResource({ requiredPermission, resourceIdParam: 'agentId' })(
        scopedReq,
        scopedRes,
        next,
      ),
    ).catch(reject);
  });
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Replay the paused turn's graph-determining config onto a resume request BEFORE the
 * rest of the chain (PII filter, agent-access, buildEndpointOption) reads it. The client
 * can't reliably re-send the ephemeral-agent config after a reload/cross-session, so the
 * server restores it from the pending action — the resume then rebuilds the SAME
 * agent/graph the run paused on (and a crafted resume can't swap the tool set). No-op for
 * every non-resume route.
 */
const restoreResumeContext = async (req, res, next) => {
  if (req.path !== '/resume') {
    return next();
  }
  try {
    const streamId = req.body?.conversationId;
    if (streamId) {
      const job = await GenerationJobManager.getJob(streamId);
      applyResumeRequest(req, job?.metadata?.pendingAction?.resumeContext, {
        agent_id: job?.metadata?.agent_id,
        endpoint: job?.metadata?.endpoint,
      });
    }
  } catch (err) {
    logger.warn('[agents/chat] Failed to restore resume context', getSafeErrorMetadata(err));
  }
  next();
};

router.use(restoreResumeContext);
router.use(
  createMessageFilterPii({
    onTraversalFailure: reportLocatorTraversalFailure,
    getConfig: (req) => req.config?.messageFilter?.pii,
    getFilters: (req) => req.config?.filters,
    getPreinspectedText: getPreinspectedPrivateText,
    getFiles,
  }),
);
router.use(checkAgentAccess);
router.use(checkAgentResourceAccess);
router.use(validateConvoAccess);
router.use(guardSubagentThreadTurn);
router.use(
  createDirectMessageHandler({
    enabled: process.env.SOCIAL_OPENIM_AGENT_RECEIVERS_ENABLED === 'true',
    tenantId: getConfiguredSocialTenantId(process.env),
    reportAgentSendRejection: (reason, stage) =>
      tenantStorage.run({}, () =>
        logger.warn('[agents/chat] Agent message rejected', { reason, stage }),
      ),
    getAccessibleAgentIds: async (req) => {
      const canManageAgents = await hasManageAgentsCapability(req.user, { hasCapability });
      if (canManageAgents) return null;
      const accessibleAgentIds = await findAccessibleResources({
        userId: req.user.id,
        role: req.user.role,
        idOnTheSource: req.user.idOnTheSource,
        resourceType: ResourceType.AGENT,
        requiredPermissions: PermissionBits.VIEW,
      });
      return accessibleAgentIds.map(String);
    },
    listAgents: (accessibleAgentIds) =>
      getAgents(
        {
          tenantId: getConfiguredSocialTenantId(process.env),
          ...(accessibleAgentIds == null ? {} : { _id: { $in: accessibleAgentIds } }),
        },
        { id: 1, name: 1, tenantId: 1 },
      ),
    logCommunicationContextUnavailable: () =>
      logger.warn(
        '[agents/chat] Could not load authorized Agent colleague context; continuing without colleague names.',
      ),
    logSocialCommunicationBinding: (state) =>
      tenantStorage.run({}, () =>
        logger.info(`[agents/chat] Social communication binding ${JSON.stringify(state)}`),
      ),
    logAgentCommunicationAvailability: (state) =>
      tenantStorage.run({}, () =>
        logger.info(`[agents/chat] Agent communication availability ${JSON.stringify(state)}`),
      ),
    findAgentsByName: (name) =>
      getAgents(
        {
          name: new RegExp(`^${escapeRegExp(name)}$`, 'i'),
          tenantId: getConfiguredSocialTenantId(process.env),
        },
        { id: 1, name: 1, tenantId: 1 },
      ),
    getAgentTenantId: async (id) => {
      const [agent] = await getAgents(
        { id, tenantId: getConfiguredSocialTenantId(process.env) },
        { tenantId: 1 },
      );
      return agent?.tenantId;
    },
    getMessageFenceKey: () => process.env.CREDS_KEY ?? '',
    createMessageFenceStore: (authorize, authorizeRelease) =>
      createAgentMessageFenceMethods(mongoose, authorize, authorizeRelease),
    prepareMessageHistory: prepareAgentMessageHistoryForRequest,
    inMessageFenceOwnerScope: socialAgents.withSocialOwnerNativeScope,
    authorize: (req, id, permission) =>
      authorizeAgentResource(
        req,
        id,
        permission === 'edit' ? PermissionBits.EDIT : PermissionBits.VIEW,
      ),
    authorizeSenderAction:
      typeof leaf?.authorizeAgentMessageSender === 'function' &&
      typeof leaf?.readRoleForRequest === 'function'
        ? (req, context) =>
            req.user?.provider === 'leaf'
              ? leaf.authorizeAgentMessageSender(
                  req,
                  { senderAgentId: context.senderAgentId, tenantId: context.tenantId },
                  (name) => leaf.readRoleForRequest(req, name),
                )
              : authorizeAgentResource(req, context.senderAgentId, PermissionBits.EDIT)
        : undefined,
    send: socialAgents.sendOpenIMChatMessage,
    getMessages,
    saveStatus: (context, message) => saveDirectMessageDeliveryStatus(context, message),
    saveUserMessage: (req, message) =>
      savePrivateTextMessage(saveDirectMessageInput, req, { userId: req.user.id }, message, {
        insertOnly: true,
      }),
    claim: (userId, key, conversationId) =>
      GenerationJobManager.claimGeneration(userId, key, key, conversationId, 2),
  }),
);
// #DM is a terminal transport command. Keep moderation on normal model turns,
// but don't call an external moderation model before the one-way OpenIM send.
router.use(
  createAgentMessageHistoryMiddleware({
    store: { prepareAgentMessageHistory, settleAgentMessageHistory, finalizeAgentMessageHistory },
    getJob: (streamId) => GenerationJobManager.getJob(streamId),
    isPrincipalActive: isAgentTriggerPrincipalActive,
    isConversationDeleting:
      createAgentConversationDeletionMethods(mongoose).isAgentConversationDeletionPending,
    saveMessage,
    appendReference: appendConvoMessageReference,
  }),
);
router.use(moderateText);
router.use(buildEndpointOption);
router.use(workspace.installTools);

const controller = async (req, res, next) => {
  await AgentController(req, res, next, initializeClient, addTitle);
};

const resumeController = async (req, res, next) => {
  await ResumeController(req, res, next, initializeClient, addTitle);
};

/**
 * @route POST /resume
 * @desc Resume a generation paused for human-in-the-loop review (tool approval or
 *       ask-user answer). Shares this router's middleware so the agent/endpoint are
 *       reconstructed from the request exactly like a normal turn. Declared before
 *       `/:endpoint` so it is not captured as an ephemeral endpoint name.
 * @access Private
 * @returns {void}
 */
router.post(
  '/resume',
  ...(leaf
    ? [
        function captureLeafResumeConversation(req, res, next) {
          const conversationId = req.body?.conversationId;
          if (typeof conversationId !== 'string' || conversationId.length === 0) {
            return next();
          }
          return leaf
            .captureConversation(
              req,
              res,
              conversationId,
              false,
              req.get('X-LibreChat-Generation-Protocol') === '2' ? 2 : 1,
            )
            .then((captured) => {
              if (captured) next();
            })
            .catch(next);
        },
      ]
    : []),
  resumeController,
);

/**
 * @route POST / (regular endpoint)
 * @desc Chat with an assistant
 * @access Public
 * @param {express.Request} req - The request object, containing the request data.
 * @param {express.Response} res - The response object, used to send back a response.
 * @returns {void}
 */
router.post('/', controller);

/**
 * @route POST /:endpoint (ephemeral agents)
 * @desc Chat with an assistant
 * @access Public
 * @param {express.Request} req - The request object, containing the request data.
 * @param {express.Response} res - The response object, used to send back a response.
 * @returns {void}
 */
router.post('/:endpoint', controller);

module.exports = router;
