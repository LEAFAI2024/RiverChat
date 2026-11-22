const express = require('express');
const { logger } = require('@librechat/data-schemas');
const {
  createMessageFilterPii,
  getPreinspectedPrivateText,
  reportLocatorTraversalFailure,
  generateCheckAccess,
  skipAgentCheck,
  applyResumeRequest,
  GenerationJobManager,
  getSafeErrorMetadata,
  createHubAgentChatSendPort,
  resolveHubAgentSenderId,
  createDirectMessageHandler,
  savePrivateTextMessage,
  getConfiguredSocialTenantId,
} = require('@librechat/api');
const { PermissionTypes, Permissions, PermissionBits } = require('librechat-data-provider');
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
} = require('~/models');
const socialAgents = require('~/server/services/socialAgents');

const router = express.Router();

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
    findAgentsByName: (name) =>
      getAgents(
        { name, tenantId: getConfiguredSocialTenantId(process.env) },
        { id: 1, name: 1, tenantId: 1 },
      ),
    getAgentTenantId: async (id) => {
      const [agent] = await getAgents(
        { id, tenantId: getConfiguredSocialTenantId(process.env) },
        { tenantId: 1 },
      );
      return agent?.tenantId;
    },
    authorize: (req, id, permission) =>
      authorizeAgentResource(
        req,
        id,
        permission === 'edit' ? PermissionBits.EDIT : PermissionBits.VIEW,
      ),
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
router.use(moderateText);
router.use(buildEndpointOption);
if (process.env.SOCIAL_OPENIM_AGENT_RECEIVERS_ENABLED === 'true') {
  router.use((req, res, next) => {
    const senderAgentId = resolveHubAgentSenderId({
      provider: req.user?.provider,
      isMasterConversation: res.locals?.leafMasterConversation === true,
      masterAgentId: res.locals?.leafMasterAgentId,
    });
    if (
      req._isSocialAgentTrigger !== true &&
      typeof senderAgentId === 'string' &&
      typeof req.body?.messageId === 'string' &&
      req.body.messageId.trim() !== ''
    ) {
      const tenantId = getConfiguredSocialTenantId(process.env);
      res.locals.leafMessengerHubSendPort = createHubAgentChatSendPort({
        tenantId,
        senderAgentId,
        turnId: req.body.messageId,
        isSocialAgentTrigger: req._isSocialAgentTrigger === true,
        findAgentsById: (id) => getAgents({ id, tenantId }, { id: 1, name: 1, tenantId: 1 }),
        findAgentsByName: (name) => getAgents({ name, tenantId }, { id: 1, name: 1, tenantId: 1 }),
        authorizeAgentResource: (agentId, permission) =>
          authorizeAgentResource(
            req,
            agentId,
            permission === 'edit' ? PermissionBits.EDIT : PermissionBits.VIEW,
          ),
        resolveChatBinding: async (recipientAgentId) => {
          const sourceConversationId = req.body?.conversationId;
          if (typeof sourceConversationId !== 'string') return null;
          const binding = await require('~/server/services/leaf').resolveSocialPinnedChat(req, {
            tenantId,
            sourceConversationId,
            senderAgentId,
            recipientAgentId,
          });
          return binding && { ...binding, sourceConversationId };
        },
        send: (input) => socialAgents.sendHubMessageFromSavedAgent(input),
      });
      res.locals.leafMessengerHubSendAgentId = senderAgentId;
    }
    next();
  });
}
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
router.post('/resume', resumeController);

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
