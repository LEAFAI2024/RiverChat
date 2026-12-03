const mongoose = require('mongoose');
const { createHash, randomUUID } = require('node:crypto');
const { MongoServerError } = require('mongodb');
const { ZodError } = require('zod');
const { Constants } = require('librechat-data-provider');
const {
  runAsSystem,
  tenantStorage,
  createUserErasurePrincipalReader,
  createSocialAgentPrincipalMethods,
  createSocialReplyAttemptMethods,
  createAgentMessageFenceRecoveryMethods,
  createSocialChatMessageWriter,
  AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_OPENIM_V1,
  logger,
} = require('@librechat/data-schemas');
const resolveNativeScope = require('~/server/services/UserErasureAuthority');
const {
  createPlatformSocialAgentProvisioner,
  withSocialSendStage,
  createDirectAgentCapabilityAuthority,
  createDirectAgentReceiveAuthority,
  createDirectAgentReceiptAuthority,
  createHubDirectAgentMessageFetcher,
  createHubDirectAgentSender,
  createDirectAgentReceiptIssuer,
  sendAgentReceipt,
  canReceiveSocialForUser,
  createMasterChatReceiveHost,
  createSocialProofLoader,
  getSocialInboundMessageId,
  findSingleSocialChatHead,
  GenerationJobManager,
  getHubOidcKey,
  createHubOpenIMUserProvisionClient,
  createOpenIMClient,
  createDirectChatDelivery,
  toDirectPeer,
  createDirectRecipientAuthorizer,
  createOpenIMContinuation,
  parseAgentTriggerEnvelope,
  getAgentTriggerIdempotencyKey,
  OPENIM_CONTINUATION_SOURCE,
  createPrivateTextIngress,
  createMessageFilterPii,
  getPreinspectedPrivateText,
  savePrivateTextMessage,
  getAppConfigOptionsFromUser,
} = require('@librechat/api');
const db = require('~/models');
const {
  getAgentTriggerDelivery,
  getSocialModelResult,
  registerSocialContinuationHost,
  enqueueAgentTrigger,
} = require('~/server/services/Agents/triggers');

const configuredTenantId = process.env.SOCIAL_TENANT_ID || process.env.LEAF_TENANT_ID;
const readNativePrincipal = createUserErasurePrincipalReader(mongoose);
const hubTimeoutMs = Number(process.env.OPENIM_REQUEST_TIMEOUT_MS ?? '10000');
const directOpenIMConfig = (() => {
  const {
    OPENIM_API_URL,
    OPENIM_PUBLIC_API_URL,
    OPENIM_PUBLIC_WS_URL,
    OPENIM_ADMIN_USER_ID,
    OPENIM_SECRET,
  } = process.env;
  if (
    !OPENIM_API_URL ||
    !OPENIM_PUBLIC_API_URL ||
    !OPENIM_PUBLIC_WS_URL ||
    !OPENIM_ADMIN_USER_ID ||
    !OPENIM_SECRET ||
    !Number.isInteger(hubTimeoutMs) ||
    hubTimeoutMs < 1 ||
    hubTimeoutMs > 60_000
  )
    return null;
  return {
    apiUrl: OPENIM_API_URL,
    apiAddr: OPENIM_PUBLIC_API_URL,
    wsAddr: OPENIM_PUBLIC_WS_URL,
    adminUserId: OPENIM_ADMIN_USER_ID,
    secret: OPENIM_SECRET,
    timeoutMs: hubTimeoutMs,
  };
})();
const directOpenIM = directOpenIMConfig ? createOpenIMClient(directOpenIMConfig) : null;
const socialReceiveErrorCodes = new Set([
  'HUB_AGENT_RUN_UNAUTHORIZED',
  'HUB_DIRECT_RECEIPT_SIGNING_UNAVAILABLE',
  'SOCIAL_CHAT_BUSY',
  'SOCIAL_CHAT_CONVERSATION_UNAVAILABLE',
  'SOCIAL_CHAT_MESSAGE_CONFLICT',
  'SOCIAL_CONTINUATION_INVALID',
  'SOCIAL_REPLY_ATTEMPT_AMBIGUOUS',
  'SOCIAL_REPLY_ATTEMPT_CORRUPT',
  'SOCIAL_REPLY_FORBIDDEN',
  'SOCIAL_REPLY_PARENT_UNAVAILABLE',
]);

function logSocialReceiveStageFailure(stage, error) {
  const code =
    error instanceof Error && socialReceiveErrorCodes.has(error.message)
      ? error.message
      : 'UNCLASSIFIED';
  let failureType = 'OtherError';
  if (!(error instanceof Error)) {
    failureType = 'NonError';
  } else if (error instanceof ZodError) {
    failureType = 'ZodError';
  } else if (error instanceof MongoServerError) {
    failureType = 'MongoServerError';
  } else if (error instanceof mongoose.Error) {
    failureType = 'MongooseError';
  }
  logger.error(
    `[Social] OPENIM_AGENT_RECEIVE_STAGE_FAILED stage=${stage} failure_code=${code} failure_type=${failureType}`,
  );
}

// This user ID is only private AgentTrigger execution/idempotency context. The
// Hub and OpenIM principals and signed claims remain ownerless saved Agent IDs.
const replyAttempts = createSocialReplyAttemptMethods(mongoose, async () => true);
const provisionOpenIMUser =
  configuredTenantId && process.env.SOCIAL_HUB_API_BASE_URL && Number.isInteger(hubTimeoutMs)
    ? createHubOpenIMUserProvisionClient({
        baseUrl: process.env.SOCIAL_HUB_API_BASE_URL,
        tenantId: configuredTenantId,
        env: process.env,
        timeoutMs: hubTimeoutMs,
      })
    : null;
const principals = createSocialAgentPrincipalMethods(mongoose, {
  getAgent: async ({ tenantId, agentId }) => {
    const agent = await runAsSystem(() =>
      tenantStorage.run({ tenantId }, () => db.getSocialAgent({ tenantId, agentId })),
    );
    return agent ? { ...agent, id: agent.agentId } : null;
  },
  verifyOwner: async () => false,
  hasHumanIdentity: db.hasSocialIdentityByOpenIMUserId,
});

const directAgentReceiptAuthority = configuredTenantId
  ? createDirectAgentReceiptAuthority({
      tenantId: configuredTenantId,
      getAgent: async (tenantId, agentId) => {
        const current = await getPlatformAgent(tenantId, agentId);
        if (!current) return null;
        const author = String(current.savedAgent.author);
        if (!mongoose.isValidObjectId(author)) return null;
        return {
          ...current,
          savedAgent: { ...current.savedAgent, author },
        };
      },
      getDelivery: (deliveryKey) => getAgentTriggerDelivery(deliveryKey),
      getModelResult: (identity) => getSocialModelResult(identity),
      getHubReceiptStatus: async ({ tenantId, agentId, messageId }) => {
        const current = await fetchHubMessageForSavedAgent({ tenantId, agentId }, messageId);
        return current.status ?? null;
      },
    })
  : null;

const provision =
  configuredTenantId && provisionOpenIMUser
    ? createPlatformSocialAgentProvisioner({
        configuredTenantId,
        getSavedAgent: async ({ tenantId, agentId }) =>
          runAsSystem(() =>
            tenantStorage.run({ tenantId }, async () => {
              const agent = await db.getAgent({ id: agentId, tenantId });
              if (!agent?._id || agent.id !== agentId) return null;
              return { id: agent.id, tenantId, name: agent.name };
            }),
          ),
        principals,
        addresses: db,
        openIM: {
          ensureUser: ({ userID, nickname }) =>
            provisionOpenIMUser({
              tenantId: configuredTenantId,
              agentId: userID,
              nickname,
            }),
        },
      })
    : null;

const checkDirectAgentCapability = configuredTenantId
  ? createDirectAgentCapabilityAuthority({
      tenantId: configuredTenantId,
      getSavedAgent: async ({ tenantId, agentId }) =>
        runAsSystem(() =>
          tenantStorage.run({ tenantId }, async () => {
            const agent = await db.getAgent({ id: agentId, tenantId });
            return agent?._id && agent.id === agentId ? { id: agent.id, tenantId } : null;
          }),
        ),
      principals,
      addresses: db,
      getSocialPolicy: (tenantId) =>
        runAsSystem(() => tenantStorage.run({ tenantId }, () => db.getSocialPolicy(tenantId))),
    })
  : null;

const directAgentReceiveAuthority = configuredTenantId
  ? createDirectAgentReceiveAuthority({
      getPrincipal: (selector) =>
        runAsSystem(() =>
          tenantStorage.run({ tenantId: selector.tenantId }, () =>
            principals.getActiveByPrincipal(selector),
          ),
        ),
      getSavedAgent: async ({ tenantId, agentId }) =>
        runAsSystem(() =>
          tenantStorage.run({ tenantId }, async () => {
            const agent = await db.getAgent({ id: agentId, tenantId });
            return agent?._id && agent.id === agentId ? { id: agent.id, tenantId } : null;
          }),
        ),
      getAddressByName: db.getUniqueActiveSocialHubAddressByAddress,
      getAddressByOpenIM: db.getUniqueActiveSocialHubAddress,
      authorizeWorkload: async (binding) => binding.workloadId === 'riverchat-social-api',
      authorizePeer: async (source) => {
        const sender = source.messageAuthorization.sender;
        const authorization = sender.agentAuthorization;
        if (!authorization || !('mode' in authorization) || authorization.mode !== 'direct')
          return false;
        const result = await authorizeDirectAgentCapability({
          schemaVersion: 1,
          requestId: require('node:crypto').randomUUID(),
          capabilityId: 'rc.messaging.formal-message.submit',
          actor: {
            address: sender.address,
            tenantId: sender.tenantId,
            subject: sender.subject,
            sessionRefHash: null,
            principal: {
              id: sender.principalId,
              type: 'agent',
              ownerId: null,
              organizationId: null,
              organizationScope: 'unscoped',
            },
            agentAuthorization: authorization,
          },
          operation: {
            action: 'message.create',
            stage: 'request',
            tenantId: sender.tenantId,
            projectId: null,
            projectScope: 'unscoped',
            recipient: {
              address: source.recipientBinding.address,
              tenantId: source.recipientBinding.tenantId,
              principalId: source.recipientBinding.principalId,
              projectId: null,
              projectScope: 'unscoped',
            },
          },
        });
        return result?.decision === 'allow';
      },
    })
  : null;

/** Hub service-token-only route; this does not depend on a human LEAF session. */
async function provisionPlatformSocialAgent(selector) {
  if (!provision) throw new Error('SOCIAL_AGENT_REGISTRATION_UNAVAILABLE');
  return runAsSystem(() =>
    tenantStorage.run({ tenantId: selector.tenantId }, () => provision(selector)),
  );
}

async function authorizeDirectAgentCapability(request) {
  if (!checkDirectAgentCapability) return null;
  return runAsSystem(() =>
    tenantStorage.run({ tenantId: request.actor.tenantId }, () =>
      checkDirectAgentCapability(request),
    ),
  );
}

/** Hub v2 authorization for the current ownerless Agent-to-Agent POC only. */
async function authorizeHubV2(request) {
  if (
    !request ||
    (request.action !== 'message.create' && request.action !== 'message.dispatch') ||
    request.tenantId !== configuredTenantId ||
    request.sessionRefHash !== null ||
    request.senderPrincipalType !== 'agent' ||
    request.senderOwnerId !== null ||
    request.senderOrganizationId !== null ||
    request.senderOrganizationScope !== 'unscoped' ||
    request.projectId !== null ||
    request.senderProjectScope !== 'unscoped' ||
    request.recipientTenantId !== configuredTenantId ||
    request.recipientProjectId !== null ||
    request.recipientProjectScope !== 'unscoped' ||
    request.subject !== request.senderPrincipalId ||
    request.hubAddress !== `agent:${request.senderPrincipalId}` ||
    request.targetAddress !== `agent:${request.recipientPrincipalId}`
  )
    return null;

  const authorization = request.senderAgentAuthorization;
  if (
    !authorization ||
    !('mode' in authorization) ||
    authorization.mode !== 'direct' ||
    authorization.agentId !== request.senderPrincipalId ||
    authorization.definitionId !== request.senderPrincipalId ||
    authorization.scope !== 'send' ||
    authorization.projectScope !== 'unscoped' ||
    authorization.projectId !== null ||
    (request.action === 'message.create' && request.messageId !== undefined) ||
    (request.action === 'message.dispatch' && !request.messageId)
  )
    return null;

  const [sender, recipient] = await Promise.all([
    getPlatformAgent(configuredTenantId, request.senderPrincipalId),
    getPlatformAgent(configuredTenantId, request.recipientPrincipalId),
  ]);
  if (
    !sender ||
    !recipient ||
    sender.principal.revision !== authorization.agentRevision ||
    sender.principal.definitionId !== authorization.definitionId
  )
    return null;

  const capability = await authorizeDirectAgentCapability(
    directCapabilityRequest({
      tenantId: configuredTenantId,
      agentId: authorization.agentId,
      revision: authorization.agentRevision,
      executionId: authorization.executionId,
      recipient: {
        address: request.targetAddress,
        principalId: request.recipientPrincipalId,
      },
      action: request.action,
      ...(request.messageId ? { messageId: request.messageId } : {}),
    }),
  );
  if (capability?.decision !== 'allow') return null;

  const binding = (current, agentId) => ({
    principalId: current.principal.principalId,
    principalType: 'agent',
    ownerId: null,
    hubAddress: `agent:${agentId}`,
    tenantId: configuredTenantId,
    organizationId: null,
    organizationScope: 'unscoped',
    projectId: null,
    projectScope: 'unscoped',
  });
  return {
    senderBinding: binding(sender, request.senderPrincipalId),
    recipientBinding: binding(recipient, request.recipientPrincipalId),
    policyVersion: capability.policyRevision,
    ...(request.action === 'message.dispatch'
      ? {
          senderOpenIMUserId: sender.principal.openIMUserId,
          recipientOpenIMUserId: recipient.principal.openIMUserId,
        }
      : {}),
  };
}

/** Hub current-authority callback. Only ownerless, same-tenant direct Agent messages are accepted. */
async function authorizeDirectAgentReceive(selector, messageAuthorization) {
  if (!directAgentReceiveAuthority || selector.tenantId !== configuredTenantId) return null;
  const source = {
    schemaVersion: 1,
    messageId: selector.messageId,
    recipientBinding: {
      messageId: selector.messageId,
      tenantId: selector.tenantId,
      address: selector.recipient,
      principalId: selector.principalId,
      principalType: 'agent',
      ownerUserId: null,
      projectId: null,
      projectScope: 'unscoped',
      organizationId: null,
      organizationScope: 'unscoped',
    },
    messageAuthorization,
  };
  return runAsSystem(() =>
    tenantStorage.run({ tenantId: selector.tenantId }, () =>
      directAgentReceiveAuthority(selector, source),
    ),
  );
}

/** Rechecks direct Agent receipt evidence against the current Agent and durable trigger/result records. */
async function authorizeDirectAgentReceipt(capability) {
  if (!directAgentReceiptAuthority || capability.tenantId !== configuredTenantId) return null;
  return runAsSystem(() =>
    tenantStorage.run({ tenantId: capability.tenantId }, () =>
      directAgentReceiptAuthority(capability),
    ),
  );
}

/** Creates a session only for the currently registered platform Agent identity. */
async function createOpenIMSessionForSavedAgent(selector) {
  const agentApiAddr = process.env.OPENIM_API_URL;
  const agentWsAddr = process.env.OPENIM_AGENT_WS_URL;
  let agentApiUrl;
  let agentWebSocketUrl;
  try {
    agentApiUrl = new URL(agentApiAddr);
    agentWebSocketUrl = new URL(agentWsAddr);
  } catch {
    throw new Error('OPENIM_AGENT_RECEIVER_CONFIG_INVALID');
  }
  if (
    !directOpenIM ||
    selector.tenantId !== configuredTenantId ||
    !['http:', 'https:'].includes(agentApiUrl.protocol) ||
    !['ws:', 'wss:'].includes(agentWebSocketUrl.protocol)
  ) {
    throw new Error('SOCIAL_AGENT_SESSION_UNAVAILABLE');
  }
  return runAsSystem(() =>
    tenantStorage.run({ tenantId: configuredTenantId }, async () => {
      const [savedAgent, principal] = await Promise.all([
        db.getAgent({ id: selector.agentId, tenantId: configuredTenantId }),
        principals.getActivePlatform({ tenantId: configuredTenantId, agentId: selector.agentId }),
      ]);
      if (
        !savedAgent?._id ||
        savedAgent.id !== selector.agentId ||
        !principal ||
        principal.state !== 'active' ||
        principal.ownerUserId !== null ||
        principal.instanceId !== selector.agentId ||
        principal.definitionId !== selector.agentId ||
        typeof principal.openIMUserId !== 'string' ||
        !principal.openIMUserId.trim()
      ) {
        throw new Error('SOCIAL_AGENT_SESSION_UNAUTHORIZED');
      }
      const session = await directOpenIM.issueUserToken(principal.openIMUserId, 7);
      return {
        tenantId: configuredTenantId,
        agentId: selector.agentId,
        userID: principal.openIMUserId,
        token: session.token,
        apiAddr: agentApiUrl.toString(),
        wsAddr: agentWebSocketUrl.toString(),
      };
    }),
  );
}

async function fetchHubMessageForSavedAgent(selector, pointer, onVerifiedSource) {
  if (selector.tenantId !== configuredTenantId || !process.env.SOCIAL_HUB_API_BASE_URL) {
    throw new Error('HUB_DIRECT_AGENT_RECEIVE_UNAVAILABLE');
  }
  const target = await getPlatformAgent(selector.tenantId, selector.agentId);
  if (!target) {
    throw new Error('HUB_DIRECT_AGENT_RECEIVE_UNAUTHORIZED');
  }

  const fetchMessage = createHubDirectAgentMessageFetcher({
    baseUrl: process.env.SOCIAL_HUB_API_BASE_URL,
    timeoutMs: hubTimeoutMs,
    env: process.env,
    tenantId: selector.tenantId,
    workloadId: 'riverchat-social-api',
    onVerifiedSource,
    resolveBinding: async (agentId, source) => {
      const expectedMessageId = typeof pointer === 'string' ? pointer : pointer.hubMessageId;
      if (agentId !== selector.agentId || source.recipientBinding.messageId !== expectedMessageId)
        return null;
      const current = await runAsSystem(() =>
        tenantStorage.run({ tenantId: selector.tenantId }, () =>
          principals.getActivePlatform({ tenantId: selector.tenantId, agentId }),
        ),
      );
      if (
        !current ||
        current.state !== 'active' ||
        current.ownerUserId !== null ||
        current.instanceId !== agentId ||
        current.definitionId !== agentId ||
        current.principalId !== agentId ||
        current.openIMUserId !== agentId
      )
        return null;
      return {
        agentDefinitionId: current.definitionId,
        agentInstanceId: current.instanceId,
        messageId: source.messageId,
        mode: 'direct',
        organizationId: null,
        organizationScope: 'unscoped',
        ownerUserId: null,
        principalId: current.principalId,
        principalType: 'agent',
        projectId: null,
        projectScope: 'unscoped',
        recipient: source.recipientBinding.address,
        socialAgentRevision: current.revision,
        tenantId: current.tenantId,
        workloadId: 'riverchat-social-api',
      };
    },
    authorize: (binding, source) =>
      authorizeDirectAgentReceive(binding, source.messageAuthorization),
  });
  return fetchMessage(selector.agentId, pointer);
}

async function receiveHubMessageIntoAgentChat(selector, userId, pointer) {
  if (!mongoose.isValidObjectId(userId)) throw new Error('HUB_AGENT_CHAT_UNAVAILABLE');
  const message = await fetchHubMessageForSavedAgent(selector, pointer);
  const expectedHubMessageId = typeof pointer === 'string' ? pointer : pointer.hubMessageId;
  if (
    message.id !== expectedHubMessageId ||
    message.recipientPrincipalType !== 'agent' ||
    message.recipientPrincipalId !== selector.agentId ||
    typeof message.body !== 'string'
  ) {
    throw new Error('HUB_DIRECT_AGENT_RECEIVE_UNAUTHORIZED');
  }

  const sourceHash = createHash('sha256')
    .update(JSON.stringify([selector.tenantId, selector.agentId, message.id]))
    .digest('hex');
  const toUuid = (suffix) => {
    const hex = createHash('sha256').update(`${sourceHash}:${suffix}`).digest('hex').slice(0, 32);
    const chars = hex.split('');
    chars[12] = '4';
    chars[16] = ((parseInt(chars[16], 16) & 0x3) | 0x8).toString(16);
    return `${chars.slice(0, 8).join('')}-${chars.slice(8, 12).join('')}-${chars
      .slice(12, 16)
      .join('')}-${chars.slice(16, 20).join('')}-${chars.slice(20).join('')}`;
  };
  const conversationId = toUuid('conversation');
  const messageId = toUuid('message');
  const ctx = { userId };
  const existing = await scoped(userId, selector.tenantId, () =>
    db.getMessage({ user: userId, messageId }),
  );
  if (
    existing &&
    (existing.conversationId !== conversationId ||
      existing.metadata?.hubMessageId !== message.id ||
      existing.metadata?.agentId !== selector.agentId)
  ) {
    throw new Error('HUB_AGENT_CHAT_MESSAGE_CONFLICT');
  }

  const savedMessage =
    existing ??
    (await scoped(userId, selector.tenantId, () =>
      db.saveMessage(
        ctx,
        {
          user: userId,
          endpoint: 'agents',
          messageId,
          conversationId,
          parentMessageId: Constants.NO_PARENT,
          sender: message.sender,
          text: message.body,
          isCreatedByUser: true,
          isUserSubmitted: true,
          metadata: {
            source: 'messenger_hub',
            hubMessageId: message.id,
            agentId: selector.agentId,
          },
        },
        { context: 'Social Hub message receive', insertOnly: true },
      ),
    ));
  if (
    !savedMessage ||
    savedMessage.messageId !== messageId ||
    savedMessage.conversationId !== conversationId ||
    savedMessage.metadata?.hubMessageId !== message.id ||
    savedMessage.metadata?.agentId !== selector.agentId
  ) {
    throw new Error('HUB_AGENT_CHAT_PERSISTENCE_FAILED');
  }

  const conversation = await scoped(userId, selector.tenantId, () =>
    db.saveConvo(
      ctx,
      {
        conversationId,
        endpoint: 'agents',
        agent_id: selector.agentId,
        title: 'Messenger Hub message',
      },
      {
        context: 'Social Hub message receive',
        appendMessageIds: [savedMessage._id],
        initialAgentId: selector.agentId,
      },
    ),
  );
  if (
    !conversation ||
    conversation.message ||
    conversation.conversationId !== conversationId ||
    conversation.agent_id !== selector.agentId
  ) {
    throw new Error('HUB_AGENT_CHAT_PERSISTENCE_FAILED');
  }
  return { conversationId, messageId, hubMessageId: message.id };
}

function scoped(userId, tenantId, fn) {
  return runAsSystem(() => tenantStorage.run({ tenantId, ...(userId ? { userId } : {}) }, fn));
}

/** Resolves a saved Agent and its separate OpenIM transport identity without Hub lookups. */
async function getOpenIMSavedAgent(tenantId, agentId) {
  const [savedAgent, principal] = await scoped(undefined, tenantId, () =>
    Promise.all([
      db.getAgent({ id: agentId, tenantId }),
      principals.getActivePlatform({ tenantId, agentId }),
    ]),
  );
  if (!savedAgent?._id || savedAgent.id !== agentId || !principal) return null;
  return { savedAgent, principal };
}

async function getOpenIMSavedAgentByOpenIMUserId(tenantId, openIMUserId) {
  const principal = await scoped(undefined, tenantId, () =>
    principals.getActivePlatformByOpenIMUserId({ tenantId, openIMUserId }),
  );
  if (!principal) return null;
  const savedAgent = await scoped(undefined, tenantId, () =>
    db.getAgent({ id: principal.instanceId, tenantId }),
  );
  if (!savedAgent?._id || savedAgent.id !== principal.instanceId) return null;
  return { savedAgent, principal };
}

/** One-way direct send; OpenIM acceptance is not evidence of recipient receipt. */
async function sendOpenIMDirectMessage(input) {
  if (
    !directOpenIM ||
    typeof directOpenIM.sendTextMessage !== 'function' ||
    input.tenantId !== configuredTenantId ||
    typeof input.senderAgentId !== 'string' ||
    !input.senderAgentId.trim() ||
    input.senderAgentId.trim() !== input.senderAgentId ||
    typeof input.recipientAgentId !== 'string' ||
    !input.recipientAgentId.trim() ||
    input.recipientAgentId.trim() !== input.recipientAgentId ||
    input.senderAgentId === input.recipientAgentId ||
    typeof input.clientMsgID !== 'string' ||
    !input.clientMsgID.trim() ||
    typeof input.text !== 'string' ||
    !input.text.trim() ||
    Buffer.byteLength(input.text, 'utf8') > 4096
  )
    throw new Error('SOCIAL_AGENT_DM_UNAUTHORIZED');

  const [sender, recipient] = await Promise.all([
    getOpenIMSavedAgent(input.tenantId, input.senderAgentId),
    getOpenIMSavedAgent(input.tenantId, input.recipientAgentId),
  ]);
  if (!sender || !recipient) throw new Error('SOCIAL_AGENT_DM_UNAUTHORIZED');
  const result = await directOpenIM.sendTextMessage({
    sendID: sender.principal.openIMUserId,
    recvID: recipient.principal.openIMUserId,
    clientMsgID: input.clientMsgID,
    text: input.text,
  });
  return { serverMsgID: result.serverMsgID, clientMsgID: result.clientMsgID };
}

const directAttempts = createSocialReplyAttemptMethods(
  mongoose,
  async () => true,
  async () => true,
  async () => true,
);
const directRecovery = createAgentMessageFenceRecoveryMethods(
  mongoose,
  async (selector) => selector.tenantId === configuredTenantId,
);

/** Bind OpenIM's background checks to the same server-owned user, ban and Agent ACL as chat. */
function getOpenIMLeafAdapter() {
  const leaf = require('~/server/services/leaf');
  const checkBan = require('~/server/middleware/checkBan');
  const { createAgentAccessCheck } = require('~/server/controllers/agents/steer');
  return {
    findNativeUser: (id) => db.findUser({ _id: id }),
    checkBan,
    canUseSpecialAgent: (req, agentId, readRole) =>
      createAgentAccessCheck(req, readRole)({ agentId, endpoint: 'agents' }),
    readRoleForRequest: (...args) => leaf.readRoleForRequest(...args),
    withSocialRecipientSession: (...args) => leaf.withSocialRecipientSession(...args),
    verifySocialPinnedChat: (...args) => leaf.verifySocialPinnedChat(...args),
  };
}

function runDirectIngress(middleware, request) {
  return new Promise((resolve, reject) => {
    const response = {
      status() {
        return this;
      },
      json() {
        reject(new Error('SOCIAL_CONTENT_FILTER_BLOCKED'));
      },
    };
    try {
      Promise.resolve(
        middleware(request, response, (error) => (error ? reject(error) : resolve())),
      ).catch(reject);
    } catch (error) {
      reject(error);
    }
  });
}

async function persistOpenIMInput(input, parentMessageId) {
  const native = await db.findUser({ _id: input.userId });
  if (!native || native.provider !== 'leaf') throw new Error('SOCIAL_AGENT_DM_UNAUTHORIZED');
  const user = { ...(native.toObject?.() ?? native), id: input.userId };
  const { getAppConfig } = require('~/server/services/Config');
  const config = await getAppConfig(getAppConfigOptionsFromUser(user));
  const messageId = getSocialInboundMessageId(
    input.tenantId,
    input.userId,
    `openim:${input.messageId}`,
  );
  const request = {
    path: '/',
    headers: {},
    user,
    config,
    body: { text: input.body, clientRequestId: `openim:${input.messageId}` },
  };
  await runDirectIngress(
    createPrivateTextIngress({
      getFilters: (req) => req.config?.filters,
      getLegacyPii: (req) => req.config?.messageFilter?.pii,
      getKey: () => process.env.CREDS_KEY ?? '',
    }),
    request,
  );
  await runDirectIngress(
    createMessageFilterPii({
      getConfig: (req) => req.config?.messageFilter?.pii,
      getFilters: (req) => req.config?.filters,
      getPreinspectedText: getPreinspectedPrivateText,
    }),
    request,
  );
  const nativeScope = tenantStorage.getStore()?.nativeDataScope;
  const saved = await savePrivateTextMessage(
    db.saveMessage,
    request,
    { userId: input.userId },
    {
      messageId,
      conversationId: input.conversationId,
      parentMessageId,
      ...(nativeScope?.kind === 'tenant' ? { tenantId: nativeScope.tenantId } : {}),
      sender: 'User',
      isCreatedByUser: true,
      isUserSubmitted: false,
      text: request.body.text,
      socialSource: {
        kind: 'openim',
        agentId: input.senderAgentId,
        agentName: input.senderAgentName,
      },
    },
    { insertOnly: true },
  );
  if (
    !saved?._id ||
    saved.messageId !== messageId ||
    saved.conversationId !== input.conversationId ||
    saved.text !== request.body.text ||
    saved.parentMessageId !== parentMessageId ||
    saved.socialSource?.agentId !== input.senderAgentId ||
    saved.socialSource?.agentName !== input.senderAgentName
  )
    throw new Error('SOCIAL_CHAT_MESSAGE_CONFLICT');
  if (
    !(await db.appendConvoMessageReference(input.userId, input.conversationId, String(saved._id)))
  )
    throw new Error('SOCIAL_CHAT_CONVERSATION_UNAVAILABLE');
  return saved.text;
}
const directChatDelivery = createDirectChatDelivery({
  tenantId: configuredTenantId,
  reportSendRejection: (reason) =>
    tenantStorage.run({}, () => logger.warn('[social] Agent message rejected', { reason })),
  inOwnerScope: withSocialOwnerNativeScope,
  inIdentityScope: (tenantId, fn) => scoped(null, tenantId, fn),
  attempts: directAttempts,
  resolve: (req, selection) =>
    require('~/server/services/leaf').resolveSocialPinnedChat(req, selection),
  verify: (selection) => require('~/server/services/leaf').verifySocialPinnedChat(selection),
  send: sendOpenIMDirectMessage,
  getPeer: (tenantId, id) => getOpenIMSavedAgent(tenantId, id).then(toDirectPeer),
  getSender: (tenantId, id) => getOpenIMSavedAgentByOpenIMUserId(tenantId, id).then(toDirectPeer),
  authorizeRecipient: createDirectRecipientAuthorizer(getOpenIMLeafAdapter),
  getConversation: db.getConvo,
  getMessages: db.getMessages,
  getJob: (conversationId) => GenerationJobManager.getJob(conversationId),
  bindRecovery: (input) =>
    directRecovery.bindReceived(
      { tenantId: input.tenantId, recipientAgentId: input.recipientAgentId },
      input.ownerUserId,
      input.senderAgentId,
      input.clientMsgID,
      input.sdkClientMsgID,
    ),
  schedule: async (input) => {
    const parentMessageId = await directAttempts.pinReceiveParent({
      tenantId: input.tenantId,
      ownerUserId: input.userId,
      deliveryId: `openim:${input.correlationId}`,
      messageId: input.messageId,
      parentMessageId: input.parentMessageId ?? Constants.NO_PARENT,
    });
    const safeBody = await persistOpenIMInput(input, parentMessageId);
    const envelope = createOpenIMContinuation({
      tenantId: input.tenantId,
      ownerUserId: input.userId,
      agentId: input.recipientAgentId,
      senderAgentId: input.senderAgentId,
      correlationId: input.correlationId,
      sourceHash: input.sourceHash,
      conversationId: input.conversationId,
      parentMessageId,
      messageId: input.messageId,
      occurredAt: input.occurredAt,
      body: safeBody,
    });
    await enqueueAgentTrigger(envelope, {
      requiredWorkerCapability: AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_OPENIM_V1,
    });
  },
});
const sendOpenIMChatMessage = directChatDelivery.send;
const processOpenIMDirectMessage = directChatDelivery.receive;

async function withSocialOwnerNativeScope(userId, identityTenantId, fn) {
  const principal = await readNativePrincipal(userId);
  if (!principal || principal.id !== userId || principal.provider !== 'leaf')
    throw new Error('SOCIAL_NATIVE_PRINCIPAL_UNVERIFIED');
  const nativeDataScope = await resolveNativeScope(userId, principal.tenantId);
  return tenantStorage.run({ tenantId: identityTenantId, userId, nativeDataScope }, async () =>
    fn(nativeDataScope),
  );
}

function isConversationInSocialNativeScope(conversation, identityTenantId) {
  if (!conversation || tenantStorage.getStore()?.tenantId !== identityTenantId) return false;
  const scope = tenantStorage.getStore()?.nativeDataScope;
  if (scope?.kind === 'absent') return conversation.tenantId === undefined;
  return scope?.kind === 'tenant' && conversation.tenantId === scope.tenantId;
}

function belongsToConfiguredSocialTenant(record, tenantId) {
  return (
    tenantId === configuredTenantId &&
    record != null &&
    (record.tenantId === undefined || record.tenantId === tenantId)
  );
}

const socialProofLoader = createSocialProofLoader({
  getDelivery: (deliveryKey) => getAgentTriggerDelivery(deliveryKey),
  fetchMessage: async (tenantId, agentId, messageId) => {
    let source;
    const message = await fetchHubMessageForSavedAgent(
      { tenantId, agentId },
      messageId,
      (verified) => {
        source = verified;
      },
    );
    return source ? { message, source } : null;
  },
  findRoute: async (selector) => {
    const methods = createSocialReplyAttemptMethods(
      mongoose,
      async (key) => key.tenantId === selector.tenantId,
      async (candidate) => Object.keys(selector).every((key) => candidate[key] === selector[key]),
    );
    return scoped(null, selector.tenantId, () => methods.findRoute(selector));
  },
});

async function loadOpenIMAdmission(userId, deliveryKey) {
  const delivery = await getAgentTriggerDelivery(deliveryKey);
  if (
    !delivery ||
    delivery.deliveryKey !== deliveryKey ||
    delivery.status !== 'capability_leased' ||
    delivery.requiredWorkerCapability !== AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_OPENIM_V1
  )
    return null;
  let envelope;
  try {
    envelope = parseAgentTriggerEnvelope(delivery.envelope);
  } catch {
    return null;
  }
  const payload = envelope.event.payload;
  if (
    envelope.mode !== 'continue' ||
    envelope.event.source.type !== 'internal' ||
    envelope.event.source.id !== OPENIM_CONTINUATION_SOURCE ||
    envelope.event.type !== 'openim.direct_message' ||
    envelope.principal.userId !== userId ||
    !envelope.principal.tenantId ||
    !envelope.event.id.startsWith('openim:') ||
    getAgentTriggerIdempotencyKey(envelope) !== deliveryKey ||
    !payload ||
    typeof payload !== 'object' ||
    Array.isArray(payload) ||
    typeof payload.senderAgentId !== 'string' ||
    typeof payload.correlationId !== 'string' ||
    typeof payload.sourceHash !== 'string'
  )
    return null;
  const tenantId = envelope.principal.tenantId;
  const [route, sender] = await Promise.all([
    scoped(null, tenantId, () =>
      directAttempts.findRoute({
        tenantId,
        senderAgentId: payload.senderAgentId,
        recipientAgentId: envelope.target.agentId,
        responseMessageId: payload.correlationId,
      }),
    ),
    getOpenIMSavedAgent(tenantId, payload.senderAgentId),
  ]);
  const messageId = getSocialInboundMessageId(tenantId, userId, envelope.event.id);
  const saved = await withSocialOwnerNativeScope(userId, tenantId, () =>
    db.getMessage({ user: userId, messageId }),
  );
  if (
    !sender?.savedAgent.name ||
    !route ||
    route.ownerUserId !== userId ||
    route.tenantId !== tenantId ||
    route.state !== 'accepted' ||
    `openim:${route.messageId}` !== envelope.event.id ||
    route.deliveryId !== `openim:${payload.correlationId}` ||
    route.requestHash !== payload.sourceHash ||
    !route.route ||
    route.route.targetConversationId !== envelope.target.conversationId ||
    route.receiveParentMessageId !== envelope.target.parentMessageId ||
    !saved ||
    saved.conversationId !== envelope.target.conversationId ||
    saved.parentMessageId !== envelope.target.parentMessageId ||
    saved.text !== envelope.input ||
    saved.sender !== 'User' ||
    saved.isCreatedByUser !== true ||
    saved.socialSource?.kind !== 'openim' ||
    saved.socialSource.agentId !== payload.senderAgentId ||
    saved.socialSource.agentName !== sender.savedAgent.name
  )
    return null;
  return {
    delivery,
    route,
    canonicalBody: envelope.input,
    kind: 'openim',
    senderAgentName: sender.savedAgent.name,
  };
}

async function loadContinuationAdmission(userId, deliveryKey) {
  const delivery = await getAgentTriggerDelivery(deliveryKey);
  if (delivery?.requiredWorkerCapability === AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_OPENIM_V1)
    return loadOpenIMAdmission(userId, deliveryKey);
  return socialProofLoader(userId, deliveryKey);
}

async function loadSocialSessionAdmission(userId, deliveryKey) {
  return loadContinuationAdmission(userId, deliveryKey);
}

async function loadSocialContinuationProof(envelope, context) {
  const admission = await loadContinuationAdmission(
    envelope.principal.userId,
    context.idempotencyKey,
  );
  const route = admission?.route;
  if (
    !route?.route ||
    route.receiveParentMessageId !== envelope.target.parentMessageId ||
    route.route.targetConversationId !== envelope.target.conversationId ||
    route.route.recipientAgentId !== envelope.target.agentId
  )
    return null;
  return {
    ...(admission.kind === 'openim' ? { kind: 'openim' } : {}),
    tenantId: route.tenantId,
    ownerUserId: route.ownerUserId,
    hubMessageId: envelope.event.id,
    agentId: route.route.recipientAgentId,
    conversationId: route.route.targetConversationId,
    parentMessageId: route.receiveParentMessageId,
    deliveryKey: context.idempotencyKey,
    body: admission.canonicalBody,
    sourceConversationId: route.route.sourceConversationId,
    senderAgentId: route.route.senderAgentId,
    sessionHash: route.route.leafSessionHash,
    userMessageId: getSocialInboundMessageId(route.tenantId, route.ownerUserId, envelope.event.id),
  };
}

async function authorizeSocialContinuation(proof) {
  const leaf = proof.kind === 'openim' ? getOpenIMLeafAdapter() : require('~/server/services/leaf');
  return withSocialOwnerNativeScope(proof.ownerUserId, proof.tenantId, async () => {
    const [user, target, source] = await Promise.all([
      leaf.findNativeUser(proof.ownerUserId),
      db.getConvo(proof.ownerUserId, proof.conversationId),
      db.getConvo(proof.ownerUserId, proof.sourceConversationId),
    ]);
    if (
      !user ||
      String(user._id ?? user.id) !== proof.ownerUserId ||
      user.provider !== 'leaf' ||
      !belongsToConfiguredSocialTenant(user, proof.tenantId) ||
      !(await canReceiveSocialForUser(leaf.checkBan, proof.ownerUserId)) ||
      !target ||
      !source ||
      String(target.user) !== proof.ownerUserId ||
      String(source.user) !== proof.ownerUserId ||
      !isConversationInSocialNativeScope(target, proof.tenantId) ||
      !isConversationInSocialNativeScope(source, proof.tenantId) ||
      target.isArchived ||
      source.isArchived ||
      target.agent_id !== proof.agentId ||
      source.agent_id !== proof.senderAgentId
    )
      return false;
    const nativeUser = proof.kind === 'openim' ? (user.toObject?.() ?? user) : user.toObject?.();
    const request = { user: { ...nativeUser, id: proof.ownerUserId } };
    const checkAgent = () =>
      leaf.canUseSpecialAgent(request, proof.agentId, (name) =>
        leaf.readRoleForRequest(request, name),
      );
    const allowed =
      proof.kind === 'openim'
        ? await leaf.withSocialRecipientSession(
            request,
            proof.ownerUserId,
            proof.sessionHash,
            checkAgent,
          )
        : await checkAgent();
    if (!allowed) return false;
    return leaf.verifySocialPinnedChat({
      tenantId: proof.tenantId,
      ownerUserId: proof.ownerUserId,
      userId: proof.ownerUserId,
      sourceConversationId: proof.sourceConversationId,
      senderAgentId: proof.senderAgentId,
      recipientAgentId: proof.agentId,
      conversationId: proof.conversationId,
      sessionHash: proof.sessionHash,
    });
  });
}

async function getSocialContinuationHead(proof) {
  return withSocialOwnerNativeScope(proof.ownerUserId, proof.tenantId, async (nativeDataScope) => {
    const [conversation, messages] = await Promise.all([
      db.getConvo(proof.ownerUserId, proof.conversationId),
      db.getMessages(
        { user: proof.ownerUserId, conversationId: proof.conversationId },
        'messageId parentMessageId',
      ),
    ]);
    if (!isConversationInSocialNativeScope(conversation, proof.tenantId))
      throw new Error('SOCIAL_CHAT_CONVERSATION_UNAVAILABLE');
    const authoritativeHeadId =
      conversation.lastResponseIsManual !== true ? conversation.lastResponseMessageId : undefined;
    const head = findSingleSocialChatHead(messages, authoritativeHeadId);
    if (head === proof.userMessageId) {
      const saved = await db.getMessage({
        user: proof.ownerUserId,
        messageId: proof.userMessageId,
      });
      if (
        !saved ||
        saved.conversationId !== proof.conversationId ||
        saved.parentMessageId !== proof.parentMessageId ||
        saved.text !== proof.body ||
        (proof.kind === 'openim'
          ? saved.socialSource?.kind !== 'openim' ||
            saved.socialSource?.agentId !== proof.senderAgentId
          : saved.sender !== `agent:${proof.senderAgentId}`) ||
        (nativeDataScope.kind === 'absent'
          ? saved.tenantId !== undefined
          : saved.tenantId !== nativeDataScope.tenantId)
      )
        throw new Error('SOCIAL_CHAT_MESSAGE_CONFLICT');
    }
    return head ?? Constants.NO_PARENT;
  });
}

registerSocialContinuationHost({
  loadProof: loadSocialContinuationProof,
  authorize: authorizeSocialContinuation,
  currentHead: getSocialContinuationHead,
  loadSessionAdmission: loadSocialSessionAdmission,
  authorizeSession: (proof) =>
    authorizeSocialContinuation({
      ...(proof.kind === 'openim' ? { kind: 'openim' } : {}),
      tenantId: proof.tenantId,
      ownerUserId: proof.userId,
      hubMessageId: proof.hubMessageId,
      agentId: proof.agentId,
      conversationId: proof.conversationId,
      sourceConversationId: proof.route.route.sourceConversationId,
      senderAgentId: proof.route.route.senderAgentId,
      sessionHash: proof.sessionHash,
    }),
});

function directCapabilityRequest({
  tenantId,
  agentId,
  revision,
  executionId,
  recipient,
  action = 'message.create',
  messageId,
}) {
  return {
    schemaVersion: 1,
    requestId: randomUUID(),
    capabilityId: 'rc.messaging.formal-message.submit',
    actor: {
      address: `agent:${agentId}`,
      tenantId,
      subject: agentId,
      sessionRefHash: null,
      principal: {
        id: agentId,
        type: 'agent',
        ownerId: null,
        organizationId: null,
        organizationScope: 'unscoped',
      },
      agentAuthorization: {
        mode: 'direct',
        agentId,
        definitionId: agentId,
        agentRevision: revision,
        executionId,
        scope: 'send',
        projectScope: 'unscoped',
        projectId: null,
      },
    },
    operation: {
      action,
      stage: action === 'message.dispatch' ? 'dispatch' : 'request',
      tenantId,
      projectId: null,
      projectScope: 'unscoped',
      recipient: {
        address: recipient.address,
        tenantId,
        principalId: recipient.principalId,
        projectId: null,
        projectScope: 'unscoped',
      },
      ...(messageId ? { messageId } : {}),
    },
  };
}

async function getPlatformAgent(tenantId, agentId) {
  const [savedAgent, principal, address] = await scoped(undefined, tenantId, () =>
    Promise.all([
      db.getAgent({ id: agentId, tenantId }),
      principals.getActivePlatform({ tenantId, agentId }),
      db.getUniqueActiveSocialHubAddressByAddress({
        tenantId,
        hubAddress: `agent:${agentId}`,
      }),
    ]),
  );
  if (
    !savedAgent?._id ||
    savedAgent.id !== agentId ||
    savedAgent.tenantId !== tenantId ||
    !principal ||
    principal.state !== 'active' ||
    principal.tenantId !== tenantId ||
    principal.ownerUserId !== null ||
    principal.instanceId !== agentId ||
    principal.definitionId !== agentId ||
    principal.principalId !== agentId ||
    principal.openIMUserId !== agentId ||
    address?.status !== 'found' ||
    address.record.status !== 'active' ||
    address.record.tenantId !== tenantId ||
    address.record.openIMUserId !== agentId
  )
    return null;
  return { savedAgent, principal, address: address.record };
}

function directRecipient(tenantId, agentId) {
  return {
    tenantId,
    address: `agent:${agentId}`,
    principalId: agentId,
    principalType: 'agent',
    ownerId: null,
    projectId: null,
    projectScope: 'unscoped',
    organizationId: null,
    organizationScope: 'unscoped',
  };
}

async function receiveHubMessageForSavedAgent(selector, pointer) {
  if (selector.tenantId !== configuredTenantId) throw new Error('HUB_AGENT_RUN_UNAVAILABLE');
  let verifiedSource;
  const [message, target] = await Promise.all([
    fetchHubMessageForSavedAgent(selector, pointer, (source) => {
      verifiedSource = source;
    }),
    getPlatformAgent(selector.tenantId, selector.agentId),
  ]);
  if (
    !target ||
    message.recipientPrincipalType !== 'agent' ||
    message.recipientPrincipalId !== selector.agentId ||
    message.senderPrincipalType !== 'agent' ||
    message.senderOwnerId !== null ||
    message.senderProjectId !== null ||
    message.senderProjectScope !== 'unscoped' ||
    message.senderOrganizationId !== null ||
    message.senderOrganizationScope !== 'unscoped' ||
    message.sender !== `agent:${message.senderPrincipalId}`
  )
    throw new Error('HUB_AGENT_RUN_UNAUTHORIZED');

  const sourceAuthorization = verifiedSource?.messageAuthorization?.sender?.agentAuthorization;
  if (
    sourceAuthorization?.mode === 'direct' &&
    sourceAuthorization.executionId?.startsWith('rc-chat:')
  ) {
    const sender = verifiedSource.messageAuthorization.sender;
    const routeId = sourceAuthorization.executionId.slice('rc-chat:'.length);
    if (
      !routeId ||
      sender.tenantId !== selector.tenantId ||
      sender.principalId !== sourceAuthorization.agentId ||
      message.senderPrincipalId !== sender.principalId ||
      message.id !== verifiedSource.messageId
    )
      throw new Error('HUB_AGENT_RUN_UNAUTHORIZED');
    const selectorForRoute = {
      tenantId: selector.tenantId,
      senderAgentId: sender.principalId,
      recipientAgentId: selector.agentId,
      responseMessageId: routeId,
    };
    let authorizedAttempts;
    authorizedAttempts = createSocialReplyAttemptMethods(
      mongoose,
      async (key) => key.tenantId === selector.tenantId,
      async (candidate) =>
        Object.keys(selectorForRoute).every((key) => candidate[key] === selectorForRoute[key]),
      async (key, messageId, parentMessageId) => {
        const current = await scoped(null, selector.tenantId, () =>
          authorizedAttempts.findRoute(selectorForRoute),
        );
        if (
          !current ||
          current.tenantId !== key.tenantId ||
          current.ownerUserId !== key.ownerUserId ||
          current.deliveryId !== key.deliveryId ||
          current.state !== 'accepted' ||
          current.messageId !== messageId ||
          !current.route
        )
          return false;
        const proof = {
          tenantId: current.tenantId,
          ownerUserId: current.ownerUserId,
          hubMessageId: messageId,
          agentId: current.route.recipientAgentId,
          conversationId: current.route.targetConversationId,
          sourceConversationId: current.route.sourceConversationId,
          senderAgentId: current.route.senderAgentId,
          sessionHash: current.route.leafSessionHash,
        };
        return (
          (await authorizeSocialContinuation(proof)) &&
          (await getSocialContinuationHead(proof)) === parentMessageId
        );
      },
    );
    const route = await scoped(null, selector.tenantId, () =>
      authorizedAttempts.findRoute(selectorForRoute),
    );
    if (!route) return { message, status: 'pending', connectorReceipt: 'unconfirmed' };
    if (route.messageId !== message.id) throw new Error('HUB_AGENT_RUN_UNAUTHORIZED');
    let receiveParentMessageId = route.receiveParentMessageId;
    if (receiveParentMessageId === undefined) {
      const proof = {
        tenantId: route.tenantId,
        ownerUserId: route.ownerUserId,
        hubMessageId: message.id,
        agentId: route.route.recipientAgentId,
        conversationId: route.route.targetConversationId,
        sourceConversationId: route.route.sourceConversationId,
        senderAgentId: route.route.senderAgentId,
        sessionHash: route.route.leafSessionHash,
      };
      let parentMessageId;
      try {
        parentMessageId = await getSocialContinuationHead(proof);
      } catch (error) {
        logSocialReceiveStageFailure('resolve_continuation_head', error);
        throw error;
      }
      try {
        receiveParentMessageId = await scoped(route.ownerUserId, selector.tenantId, () =>
          authorizedAttempts.pinReceiveParent({
            tenantId: route.tenantId,
            ownerUserId: route.ownerUserId,
            deliveryId: route.deliveryId,
            messageId: message.id,
            parentMessageId,
          }),
        );
      } catch (error) {
        logSocialReceiveStageFailure('pin_receive_parent', error);
        throw error;
      }
    }
    const leaf = require('~/server/services/leaf');
    const receive = createMasterChatReceiveHost({
      findRoute: async (candidate) => {
        const current = await scoped(null, selector.tenantId, () =>
          authorizedAttempts.findRoute(candidate),
        );
        if (!current) return null;
        return {
          tenantId: current.tenantId,
          ownerUserId: current.ownerUserId,
          state: current.state,
          messageId: current.messageId,
          route: current.route,
        };
      },
      inScope: (userId, tenantId, operation) =>
        userId
          ? withSocialOwnerNativeScope(userId, tenantId, operation)
          : scoped(null, tenantId, operation),
      getConversation: (userId, conversationId) => db.getConvo(userId, conversationId),
      isConversationInScope: isConversationInSocialNativeScope,
      isActive: async (userId) => {
        const user = await leaf.findNativeUser(userId);
        return !!(
          user &&
          String(user._id ?? user.id) === userId &&
          user.provider === 'leaf' &&
          belongsToConfiguredSocialTenant(user, selector.tenantId)
        );
      },
      notBanned: (userId) => canReceiveSocialForUser(leaf.checkBan, userId),
      authorizeBinding: async (binding) => {
        const user = await leaf.findNativeUser(binding.ownerUserId);
        if (
          !user ||
          user.provider !== 'leaf' ||
          !belongsToConfiguredSocialTenant(user, binding.tenantId)
        )
          return false;
        const request = { user: { ...user.toObject?.(), id: binding.ownerUserId } };
        if (
          !(await leaf.canUseSpecialAgent(request, binding.recipientAgentId, (name) =>
            leaf.readRoleForRequest(request, name),
          ))
        )
          return false;
        return leaf.verifySocialPinnedChat({
          tenantId: binding.tenantId,
          ownerUserId: binding.ownerUserId,
          userId: binding.ownerUserId,
          sourceConversationId: binding.sourceConversationId,
          senderAgentId: binding.senderAgentId,
          recipientAgentId: binding.recipientAgentId,
          conversationId: binding.targetConversationId,
          sessionHash: binding.sessionHash,
        });
      },
      getJob: (conversationId) => GenerationJobManager.getJob(conversationId),
      write: async (input) => {
        const writeMessage = createSocialChatMessageWriter({
          getMessage: db.getMessage,
          getParent: async () => receiveParentMessageId,
          saveMessage: db.saveMessage,
          appendReference: db.appendConvoMessageReference,
        });
        return writeMessage({
          ...input,
          nativeDataScope: tenantStorage.getStore()?.nativeDataScope,
        });
      },
    });
    let received;
    try {
      received = await receive({
        tenantId: selector.tenantId,
        recipientAgentId: selector.agentId,
        message,
        source: verifiedSource,
      });
    } catch (error) {
      logSocialReceiveStageFailure('receive_authorize_and_persist', error);
      throw error;
    }
    if (received.status !== 'complete')
      return { message, status: 'pending', connectorReceipt: 'unconfirmed' };

    const currentTarget = await getPlatformAgent(selector.tenantId, selector.agentId);
    if (!currentTarget) throw new Error('HUB_AGENT_RUN_UNAUTHORIZED');
    const persistedMessageId = createHash('sha256')
      .update(JSON.stringify([selector.tenantId, route.ownerUserId, message.id]))
      .digest('hex');
    const chatMessageId = `${persistedMessageId.slice(0, 8)}-${persistedMessageId.slice(8, 12)}-${persistedMessageId.slice(12, 16)}-${persistedMessageId.slice(16, 20)}-${persistedMessageId.slice(20, 32)}`;
    const stored = await withSocialOwnerNativeScope(route.ownerUserId, selector.tenantId, () =>
      db.getMessage({ user: route.ownerUserId, messageId: chatMessageId }),
    );
    if (
      !stored ||
      stored.conversationId !== route.route.targetConversationId ||
      stored.text !== message.body ||
      stored.sender !== `agent:${route.route.senderAgentId}`
    )
      throw new Error('SOCIAL_CHAT_MESSAGE_CONFLICT');
    const key = getHubOidcKey(process.env);
    if (!key || !process.env.SOCIAL_HUB_OIDC_PRIVATE_KEY)
      throw new Error('HUB_DIRECT_RECEIPT_SIGNING_UNAVAILABLE');
    const issue = createDirectAgentReceiptIssuer({
      issuer: 'urn:leaf:riverchat-social',
      audience: 'leaf-messenger-hub-receipt',
      accessAudience: 'leaf-messenger-hub',
      keyId: key.keyId,
      privateKey: process.env.SOCIAL_HUB_OIDC_PRIVATE_KEY.replace(/\\n/g, '\n'),
      ttlSeconds: 45,
      loadEvidence: async (workloadId, messageId) => {
        if (workloadId !== 'riverchat-social-api' || messageId !== message.id) return null;
        const [current, saved] = await Promise.all([
          getPlatformAgent(selector.tenantId, selector.agentId),
          withSocialOwnerNativeScope(route.ownerUserId, selector.tenantId, () =>
            db.getMessage({ user: route.ownerUserId, messageId: chatMessageId }),
          ),
        ]);
        if (
          !current ||
          !saved ||
          saved.conversationId !== route.route.targetConversationId ||
          saved.text !== message.body ||
          saved.sender !== `agent:${route.route.senderAgentId}`
        )
          return null;
        return {
          messageId,
          recipient: directRecipient(selector.tenantId, selector.agentId),
          agentInstanceId: current.principal.instanceId,
          agentDefinitionId: current.principal.definitionId,
          agentRevision: current.principal.revision,
          workloadId,
          persisted: true,
          acceptedExecutionId: null,
        };
      },
      authorize: async () => {
        const current = await fetchHubMessageForSavedAgent(selector, pointer);
        return current.id === message.id && current.recipientPrincipalId === selector.agentId;
      },
    });
    const capability = await issue('riverchat-social-api', message.id, 'connector_persisted');
    await sendAgentReceipt({
      baseUrl: process.env.SOCIAL_HUB_API_BASE_URL,
      messageId: message.id,
      recipient: directRecipient(selector.tenantId, selector.agentId),
      kind: 'connector_persisted',
      capability,
      timeoutMs: hubTimeoutMs,
      fetch: (url, init) => fetch(url, init),
    });
    return {
      message,
      status: 'received',
      connectorReceipt: 'confirmed',
    };
  }

  throw new Error('HUB_AGENT_RUN_UNAUTHORIZED');
}

async function sendHubMessageFromSavedAgent(input) {
  if (
    input.tenantId !== configuredTenantId ||
    typeof input.senderAgentId !== 'string' ||
    !input.senderAgentId ||
    input.senderAgentId.trim() !== input.senderAgentId ||
    typeof input.recipientAgentId !== 'string' ||
    !input.recipientAgentId ||
    input.recipientAgentId.trim() !== input.recipientAgentId ||
    typeof input.requestId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      input.requestId,
    ) ||
    !Number.isSafeInteger(input.requestedAt) ||
    input.requestedAt <= 0 ||
    typeof input.text !== 'string' ||
    !input.text.trim() ||
    Buffer.byteLength(input.text, 'utf8') > 4096
  )
    throw new Error('INVALID_HUB_AGENT_SEND');
  await withSocialSendStage('provision', () =>
    Promise.all([
      provisionPlatformSocialAgent({ tenantId: input.tenantId, agentId: input.senderAgentId }),
      provisionPlatformSocialAgent({ tenantId: input.tenantId, agentId: input.recipientAgentId }),
    ]),
  );
  const [sender, recipient] = await withSocialSendStage('identity', () =>
    Promise.all([
      getPlatformAgent(input.tenantId, input.senderAgentId),
      getPlatformAgent(input.tenantId, input.recipientAgentId),
    ]),
  );
  if (!sender || !recipient) throw new Error('HUB_AGENT_SEND_UNAUTHORIZED');

  const binding = input.chatBinding;
  const executionUserId = binding ? binding.userId : String(sender.savedAgent.author);
  if (!mongoose.isValidObjectId(executionUserId)) throw new Error('HUB_AGENT_SEND_UNAVAILABLE');
  if (
    binding &&
    (![binding.sourceConversationId, binding.conversationId].every(
      (value) => typeof value === 'string' && value.trim() === value && value.length > 0,
    ) ||
      typeof binding.sessionHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(binding.sessionHash))
  )
    throw new Error('INVALID_HUB_AGENT_SEND');
  const route = binding
    ? {
        sourceConversationId: binding.sourceConversationId,
        targetConversationId: binding.conversationId,
        responseMessageId: input.requestId,
        senderAgentId: input.senderAgentId,
        recipientAgentId: input.recipientAgentId,
        leafSessionHash: binding.sessionHash,
      }
    : undefined;
  const executionId = route ? 'rc-chat:' + input.requestId : input.requestId;
  const deliveryId = `hub_send_${createHash('sha256')
    .update(
      JSON.stringify([
        input.tenantId,
        input.senderAgentId,
        input.recipientAgentId,
        input.requestId,
      ]),
    )
    .digest('hex')}`;
  const outbound = {
    projectId: null,
    senderProjectScope: 'unscoped',
    recipient: {
      tenantId: input.tenantId,
      address: `agent:${input.recipientAgentId}`,
      principalId: input.recipientAgentId,
      projectId: null,
      projectScope: 'unscoped',
    },
    kind: 'request',
    body: input.text,
    idempotencyKey: `hub_send_${createHash('sha256')
      .update(JSON.stringify([input.tenantId, deliveryId, input.requestId]))
      .digest('hex')}`,
  };
  const requestHash = createHash('sha256')
    .update(
      JSON.stringify([
        input.senderAgentId,
        ...(route ? [route] : []),
        outbound.projectId,
        outbound.senderProjectScope,
        outbound.recipient.tenantId,
        outbound.recipient.address,
        outbound.recipient.principalId,
        outbound.kind,
        outbound.body,
        outbound.idempotencyKey,
      ]),
    )
    .digest('hex');
  const attemptKey = { tenantId: input.tenantId, ownerUserId: executionUserId, deliveryId };
  const attempt = await scoped(executionUserId, input.tenantId, () =>
    replyAttempts.begin({ ...attemptKey, requestHash, ...(route && { route }) }),
  );
  if (attempt === 'conflict') return { status: 'conflict', deliveryId };
  if (attempt !== 'started') {
    const saved = await scoped(executionUserId, input.tenantId, () =>
      replyAttempts.get(attemptKey),
    );
    if (saved?.state === 'accepted')
      return { status: 'accepted', deliveryId, messageId: saved.messageId };
    return { status: 'unknown_delivery', deliveryId };
  }

  const send = createHubDirectAgentSender({
    baseUrl: process.env.SOCIAL_HUB_API_BASE_URL,
    tenantId: input.tenantId,
    timeoutMs: hubTimeoutMs,
    env: process.env,
    workloadId: 'riverchat-social-api',
    loadAuthorizedEvidence: async (workloadId, request) => {
      if (
        workloadId !== 'riverchat-social-api' ||
        request.body !== outbound.body ||
        request.idempotencyKey !== outbound.idempotencyKey ||
        request.recipient.address !== outbound.recipient.address ||
        request.recipient.principalId !== outbound.recipient.principalId
      )
        return null;
      const [currentSender, currentRecipient] = await Promise.all([
        getPlatformAgent(input.tenantId, input.senderAgentId),
        getPlatformAgent(input.tenantId, input.recipientAgentId),
      ]);
      if (!currentSender || !currentRecipient) return null;
      const capability = await authorizeDirectAgentCapability(
        directCapabilityRequest({
          tenantId: input.tenantId,
          agentId: input.senderAgentId,
          revision: currentSender.principal.revision,
          executionId,
          recipient: outbound.recipient,
        }),
      );
      if (capability?.decision !== 'allow') return null;
      return {
        tenantId: input.tenantId,
        hubAddress: currentSender.address.hubAddress,
        principalId: input.senderAgentId,
        agentInstanceId: currentSender.principal.instanceId,
        agentDefinitionId: currentSender.principal.definitionId,
        agentRevision: currentSender.principal.revision,
        executionId,
        recipient: outbound.recipient,
      };
    },
  });
  const sent = await send(outbound);
  if (sent.status !== 'accepted') return { status: 'unknown_delivery', deliveryId };
  const saved = await scoped(executionUserId, input.tenantId, () =>
    replyAttempts.markAccepted({ ...attemptKey, requestHash, messageId: sent.messageId }),
  );
  if (saved !== 'accepted') return { status: 'unknown_delivery', deliveryId };
  return { status: 'accepted', deliveryId, messageId: sent.messageId };
}

module.exports = {
  provisionPlatformSocialAgent,
  authorizeDirectAgentCapability,
  authorizeHubV2,
  authorizeDirectAgentReceive,
  authorizeDirectAgentReceipt,
  createOpenIMSessionForSavedAgent,
  fetchHubMessageForSavedAgent,
  loadSocialSessionAdmission,
  loadOpenIMAdmission,
  loadSocialContinuationProof,
  authorizeSocialContinuation,
  getSocialContinuationHead,
  receiveHubMessageIntoAgentChat,
  receiveHubMessageForSavedAgent,
  sendHubMessageFromSavedAgent,
  sendOpenIMDirectMessage,
  sendOpenIMChatMessage,
  processOpenIMDirectMessage,
  withSocialOwnerNativeScope,
  getOpenIMSavedAgent,
};
