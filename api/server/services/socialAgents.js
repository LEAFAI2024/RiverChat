const mongoose = require('mongoose');
const { createHash, randomUUID } = require('node:crypto');
const { Constants } = require('librechat-data-provider');
const {
  runAsSystem,
  tenantStorage,
  AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1,
  createSocialAgentPrincipalMethods,
  createSocialReplyAttemptMethods,
} = require('@librechat/data-schemas');
const {
  createPlatformSocialAgentProvisioner,
  withSocialSendStage,
  createDirectAgentCapabilityAuthority,
  createDirectAgentReceiveAuthority,
  createDirectAgentReceiptAuthority,
  createHubDirectAgentMessageFetcher,
  createSocialProofLoader,
  allowsVerifiedChatRoute,
  createSocialContinuation,
  findSingleSocialChatHead,
  canReceiveSocialForUser,
  createHubDirectAgentSender,
  createDirectAgentReceiptIssuer,
  sendAgentReceipt,
  createMasterConversationSender,
  GenerationJobManager,
  createAgentTriggerEnvelope,
  getAgentTriggerIdempotencyKey,
  parseAgentTriggerEnvelope,
  getHubOidcKey,
  createHubOpenIMUserProvisionClient,
  createHubOpenIMUserSessionClient,
} = require('@librechat/api');
const db = require('~/models');
const {
  authorizeSocialReceive: authorizeLeafSocialReceive,
  enqueueAgentTrigger,
  getAgentTriggerDelivery,
  getSocialModelResult,
  registerSocialAgentService,
} = require('~/server/services/socialRuntime');

const configuredTenantId = process.env.SOCIAL_TENANT_ID || process.env.LEAF_TENANT_ID;
const hubTimeoutMs = Number(process.env.OPENIM_REQUEST_TIMEOUT_MS ?? '10000');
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
const issueHubOpenIMUserSession =
  configuredTenantId && process.env.SOCIAL_HUB_API_BASE_URL && Number.isInteger(hubTimeoutMs)
    ? createHubOpenIMUserSessionClient({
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
      getContinuationEvidence: (value) => getDirectSocialContinuationEvidence(value),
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
async function createOpenIMSessionForSavedAgent(selector, platformID = 7) {
  if (!issueHubOpenIMUserSession || selector.tenantId !== configuredTenantId) {
    throw new Error('SOCIAL_AGENT_SESSION_UNAVAILABLE');
  }
  await provisionPlatformSocialAgent(selector);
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
        principal.principalId !== selector.agentId ||
        principal.openIMUserId !== selector.agentId
      ) {
        throw new Error('SOCIAL_AGENT_SESSION_UNAUTHORIZED');
      }
      const session = await issueHubOpenIMUserSession({
        tenantId: configuredTenantId,
        agentId: selector.agentId,
        platformID,
      });
      if (
        session.tenantId !== configuredTenantId ||
        session.agentId !== selector.agentId ||
        session.userID !== principal.openIMUserId
      ) {
        throw new Error('SOCIAL_AGENT_SESSION_UNCONFIRMED');
      }
      return session;
    }),
  );
}

async function fetchHubMessageForSavedAgent(selector, pointer, onVerifiedSource) {
  if (selector.tenantId !== configuredTenantId || !process.env.SOCIAL_HUB_API_BASE_URL) {
    throw new Error('HUB_DIRECT_AGENT_RECEIVE_UNAVAILABLE');
  }
  await provisionPlatformSocialAgent(selector);
  const [savedAgent, principal] = await runAsSystem(() =>
    tenantStorage.run({ tenantId: selector.tenantId }, () =>
      Promise.all([
        db.getAgent({ id: selector.agentId, tenantId: selector.tenantId }),
        principals.getActivePlatform({ tenantId: selector.tenantId, agentId: selector.agentId }),
      ]),
    ),
  );
  if (
    !savedAgent?._id ||
    savedAgent.id !== selector.agentId ||
    !principal ||
    principal.state !== 'active' ||
    principal.ownerUserId !== null ||
    principal.instanceId !== selector.agentId ||
    principal.principalId !== selector.agentId ||
    principal.openIMUserId !== selector.agentId
  )
    throw new Error('HUB_DIRECT_AGENT_RECEIVE_UNAUTHORIZED');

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

function scoped(userId, tenantId, fn) {
  return runAsSystem(() => tenantStorage.run({ tenantId, ...(userId ? { userId } : {}) }, fn));
}

async function authorizeSocialRoute(ownerUserId, route) {
  return authorizeSocialContinuation({
    tenantId: route.tenantId,
    ownerUserId,
    sourceConversationId: route.route.sourceConversationId,
    targetConversationId: route.route.targetConversationId,
    senderAgentId: route.route.senderAgentId,
    recipientAgentId: route.route.recipientAgentId,
    sessionHash: route.route.leafSessionHash,
  });
}

async function authorizeSocialContinuation(input) {
  const { checkBan } = require('~/server/middleware');
  const [routeAllowed, userAllowed] = await Promise.all([
    authorizeLeafSocialReceive(input),
    canReceiveSocialForUser(checkBan, input.ownerUserId),
  ]);
  return routeAllowed && userAllowed;
}

async function readSocialConversationHead(ownerUserId, tenantId, conversationId) {
  const messages = await scoped(ownerUserId, tenantId, () =>
    db.getMessages({ user: ownerUserId, conversationId }, 'messageId parentMessageId'),
  );
  return findSingleSocialChatHead(messages) ?? Constants.NO_PARENT;
}

async function findSocialContinuationContext(selector, message, source) {
  const auth = source?.messageAuthorization?.sender?.agentAuthorization;
  if (auth?.mode !== 'direct' || !auth.executionId.startsWith('rc-chat:')) return null;
  const attempt = await scoped(null, selector.tenantId, () =>
    createSocialReplyAttemptMethods(
      mongoose,
      async (key) => key.tenantId === selector.tenantId,
      async (candidate) =>
        allowsVerifiedChatRoute(candidate, {
          tenantId: selector.tenantId,
          recipientAgentId: selector.agentId,
          source,
        }),
    ).findRoute({
      tenantId: selector.tenantId,
      senderAgentId: source.messageAuthorization.sender.principalId,
      recipientAgentId: selector.agentId,
      responseMessageId: auth.executionId.slice('rc-chat:'.length),
    }),
  );
  if (
    !attempt ||
    attempt.state !== 'accepted' ||
    attempt.messageId !== message.id ||
    !attempt.receiveParentMessageId ||
    !attempt.route ||
    attempt.route.recipientAgentId !== selector.agentId ||
    !mongoose.isValidObjectId(attempt.ownerUserId) ||
    !(await authorizeSocialRoute(attempt.ownerUserId, attempt))
  )
    return null;
  const envelope = createSocialContinuation({
    tenantId: attempt.tenantId,
    ownerUserId: attempt.ownerUserId,
    agentId: selector.agentId,
    conversationId: attempt.route.targetConversationId,
    parentMessageId: attempt.receiveParentMessageId,
    hubMessageId: message.id,
    createdAt: message.createdAt,
    body: message.body,
  });
  const deliveryKey = getAgentTriggerIdempotencyKey(envelope);
  const delivery = await getAgentTriggerDelivery(deliveryKey);
  if (
    !delivery ||
    delivery.deliveryKey !== deliveryKey ||
    delivery.requiredWorkerCapability !== AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1
  )
    return null;
  let persistedEnvelope;
  try {
    persistedEnvelope = parseAgentTriggerEnvelope(delivery.envelope);
  } catch {
    return null;
  }
  if (
    persistedEnvelope.mode !== 'continue' ||
    persistedEnvelope.deliveryId !== envelope.deliveryId ||
    persistedEnvelope.principal.userId !== envelope.principal.userId ||
    persistedEnvelope.principal.tenantId !== envelope.principal.tenantId ||
    persistedEnvelope.event.id !== envelope.event.id ||
    persistedEnvelope.event.source.type !== 'internal' ||
    persistedEnvelope.event.source.id !== envelope.event.source.id ||
    persistedEnvelope.target.agentId !== envelope.target.agentId ||
    persistedEnvelope.target.conversationId !== envelope.target.conversationId ||
    persistedEnvelope.target.parentMessageId !== envelope.target.parentMessageId ||
    persistedEnvelope.input !== envelope.input
  )
    return null;
  return { attempt, envelope, deliveryKey, delivery };
}

async function readSocialContinuationExecution(context) {
  const { attempt, envelope, delivery } = context;
  if (delivery.status !== 'succeeded') return null;
  const start = delivery.result;
  if (
    !start ||
    typeof start !== 'object' ||
    start.mode !== 'continue' ||
    !['started', 'resumed', 'replaced'].includes(start.status) ||
    start.conversationId !== envelope.target.conversationId ||
    start.streamId !== envelope.target.conversationId ||
    !Number.isSafeInteger(start.generationCreatedAt) ||
    start.generationCreatedAt < 0 ||
    typeof start.inputMessageId !== 'string' ||
    !start.inputMessageId ||
    typeof start.responseMessageId !== 'string' ||
    !start.responseMessageId
  )
    return null;
  const handling = delivery.handling;
  if (
    !handling ||
    !['applied', 'completed_no_action'].includes(handling.status) ||
    handling.conversationId !== envelope.target.conversationId ||
    handling.streamId !== envelope.target.conversationId ||
    handling.generationCreatedAt !== start.generationCreatedAt
  )
    return null;
  const inputMessageId = start.inputMessageId;
  const responseMessageId = start.responseMessageId;
  const [inputRow, responseRow] = await Promise.all([
    scoped(attempt.ownerUserId, attempt.tenantId, () =>
      db.getMessage({ user: attempt.ownerUserId, messageId: inputMessageId }),
    ),
    scoped(attempt.ownerUserId, attempt.tenantId, () =>
      db.getMessage({ user: attempt.ownerUserId, messageId: responseMessageId }),
    ),
  ]);
  if (
    !inputRow ||
    String(inputRow.user) !== attempt.ownerUserId ||
    inputRow.tenantId !== attempt.tenantId ||
    inputRow.conversationId !== envelope.target.conversationId ||
    inputRow.messageId !== inputMessageId ||
    inputRow.parentMessageId !== envelope.target.parentMessageId ||
    inputRow.isCreatedByUser !== true ||
    inputRow.text !== envelope.input ||
    !responseRow ||
    String(responseRow.user) !== attempt.ownerUserId ||
    responseRow.tenantId !== attempt.tenantId ||
    responseRow.conversationId !== envelope.target.conversationId ||
    responseRow.messageId !== responseMessageId ||
    responseRow.parentMessageId !== inputMessageId ||
    responseRow.isCreatedByUser !== false ||
    responseRow.error !== false ||
    responseRow.unfinished !== false
  )
    return null;
  return {
    conversationId: envelope.target.conversationId,
    parentMessageId: envelope.target.parentMessageId,
    inputMessageId,
    responseMessageId,
  };
}

async function getDirectSocialContinuationEvidence({ capability, userId }) {
  if (!('mode' in capability)) return null;
  if (capability.kind === 'agent_ack' && capability.executionMode !== 'continue') return null;
  let source;
  const message = await fetchHubMessageForSavedAgent(
    { tenantId: capability.tenantId, agentId: capability.agentInstanceId },
    capability.messageId,
    (verified) => {
      source = verified;
    },
  );
  const context = await findSocialContinuationContext(
    { tenantId: capability.tenantId, agentId: capability.agentInstanceId },
    message,
    source,
  );
  if (!context || context.attempt.ownerUserId !== userId) return null;
  if (capability.kind === 'connector_persisted') {
    return context.delivery.status === 'dead'
      ? null
      : { deliveryId: context.envelope.deliveryId, executionId: null };
  }
  const executed = await readSocialContinuationExecution(context);
  if (
    !executed ||
    capability.conversationId !== executed.conversationId ||
    capability.parentMessageId !== executed.parentMessageId ||
    capability.inputMessageId !== executed.inputMessageId ||
    capability.responseMessageId !== executed.responseMessageId
  )
    return null;
  return {
    deliveryId: context.envelope.deliveryId,
    executionId: executed.responseMessageId,
    ...executed,
  };
}

async function issueSocialContinuationReceipts(selector, message, context) {
  const readReceiptEvidence = async (kind, workloadId, messageId) => {
    if (workloadId !== 'riverchat-social-api' || messageId !== message.id) return null;
    const currentAgent = await getPlatformAgent(selector.tenantId, selector.agentId);
    if (!currentAgent) return null;
    const continuation =
      kind === 'agent_ack' ? await readSocialContinuationExecution(context) : null;
    if (kind === 'agent_ack' && !continuation) return null;
    return {
      messageId,
      recipient: directRecipient(selector.tenantId, selector.agentId),
      agentInstanceId: currentAgent.principal.instanceId,
      agentDefinitionId: currentAgent.principal.definitionId,
      agentRevision: currentAgent.principal.revision,
      workloadId,
      persisted: true,
      acceptedExecutionId: continuation?.responseMessageId ?? null,
      ...(continuation && { continuation }),
    };
  };
  let connectorReceipt = 'unconfirmed';
  try {
    await issueDirectAgentReceipt(selector, message.id, 'connector_persisted', (workloadId, id) =>
      readReceiptEvidence('connector_persisted', workloadId, id),
    );
    connectorReceipt = 'confirmed';
  } catch {
    return { status: 'pending', connectorReceipt };
  }
  const execution = await readSocialContinuationExecution(context);
  if (!execution) return { status: 'pending', connectorReceipt };
  try {
    await issueDirectAgentReceipt(selector, message.id, 'agent_ack', (workloadId, id) =>
      readReceiptEvidence('agent_ack', workloadId, id),
    );
  } catch {
    return { status: 'pending', connectorReceipt, agentAck: 'unconfirmed' };
  }
  return { status: 'complete', connectorReceipt, agentAck: 'confirmed' };
}

async function issueDirectAgentReceipt(selector, pointer, kind, loadEvidence) {
  const key = getHubOidcKey(process.env);
  if (!key || !process.env.SOCIAL_HUB_OIDC_PRIVATE_KEY) {
    throw new Error('HUB_DIRECT_RECEIPT_SIGNING_UNAVAILABLE');
  }
  const issue = createDirectAgentReceiptIssuer({
    issuer: 'urn:leaf:riverchat-social',
    audience: 'leaf-messenger-hub-receipt',
    accessAudience: 'leaf-messenger-hub',
    keyId: key.keyId,
    privateKey: process.env.SOCIAL_HUB_OIDC_PRIVATE_KEY.replace(/\\n/g, '\n'),
    ttlSeconds: 45,
    loadEvidence,
    authorize: async (evidence) => {
      const current = await fetchHubMessageForSavedAgent(selector, pointer);
      return (
        current.id === evidence.messageId &&
        current.recipientPrincipalId === evidence.recipient.principalId &&
        current.recipient === evidence.recipient.address &&
        (kind !== 'agent_ack' || ['connector_persisted', 'agent_ack'].includes(current.status))
      );
    },
  });
  const messageId = typeof pointer === 'string' ? pointer : pointer.hubMessageId;
  const capability = await issue('riverchat-social-api', messageId, kind);
  await sendAgentReceipt({
    baseUrl: process.env.SOCIAL_HUB_API_BASE_URL,
    messageId,
    recipient: directRecipient(selector.tenantId, selector.agentId),
    kind,
    capability,
    timeoutMs: hubTimeoutMs,
    fetch: (url, init) => fetch(url, init),
  });
}

async function isSocialContinuationTargetBusy(conversationId) {
  const job = await GenerationJobManager.getJob(conversationId);
  return Boolean(
    job &&
      (job.status === 'running' ||
        job.status === 'requires_action' ||
        job.metadata?.terminalPersistencePending),
  );
}

const socialContinuationInFlight = new Map();

async function enqueueSocialChatContinuation(selector, message, source, executionId) {
  // The receiver and the guarded HTTP route can process the same pointer concurrently.
  const key = JSON.stringify([selector.tenantId, selector.agentId, message.id]);
  const active = socialContinuationInFlight.get(key);
  if (active) return active;
  const processing = enqueueSocialChatContinuationOnce(selector, message, source, executionId);
  socialContinuationInFlight.set(key, processing);
  try {
    return await processing;
  } finally {
    if (socialContinuationInFlight.get(key) === processing) socialContinuationInFlight.delete(key);
  }
}

async function enqueueSocialChatContinuationOnce(selector, message, source, executionId) {
  const responseMessageId = executionId.slice('rc-chat:'.length);
  const findRoute = () =>
    scoped(null, selector.tenantId, () =>
      createSocialReplyAttemptMethods(
        mongoose,
        async (key) => key.tenantId === selector.tenantId,
        async (candidate) =>
          allowsVerifiedChatRoute(candidate, {
            tenantId: selector.tenantId,
            recipientAgentId: selector.agentId,
            source,
          }),
      ).findRoute({
        tenantId: selector.tenantId,
        senderAgentId: source.messageAuthorization.sender.principalId,
        recipientAgentId: selector.agentId,
        responseMessageId,
      }),
    );
  const attempt = await findRoute();
  const route = attempt?.route;
  if (
    !attempt ||
    attempt.state !== 'accepted' ||
    !attempt.messageId ||
    attempt.messageId !== message.id ||
    !route ||
    route.recipientAgentId !== selector.agentId ||
    !mongoose.isValidObjectId(attempt.ownerUserId)
  )
    throw new Error('HUB_AGENT_RUN_UNAUTHORIZED');
  if (!(await authorizeSocialRoute(attempt.ownerUserId, attempt)))
    throw new Error('HUB_AGENT_RUN_UNAUTHORIZED');
  const key = {
    tenantId: attempt.tenantId,
    ownerUserId: attempt.ownerUserId,
    deliveryId: attempt.deliveryId,
  };
  const pinMethods = createSocialReplyAttemptMethods(
    mongoose,
    async (candidate) =>
      candidate.tenantId === attempt.tenantId && candidate.ownerUserId === attempt.ownerUserId,
    undefined,
    async (candidate, messageId, parentMessageId) => {
      if (candidate.tenantId !== attempt.tenantId || candidate.ownerUserId !== attempt.ownerUserId)
        return false;
      const current = await scoped(attempt.ownerUserId, attempt.tenantId, () =>
        replyAttempts.get(key),
      );
      if (
        !current ||
        current.state !== 'accepted' ||
        current.messageId !== messageId ||
        !current.route ||
        !allowsVerifiedChatRoute(
          {
            tenantId: current.tenantId,
            senderAgentId: current.route.senderAgentId,
            recipientAgentId: current.route.recipientAgentId,
            responseMessageId: current.route.responseMessageId,
          },
          {
            tenantId: selector.tenantId,
            recipientAgentId: selector.agentId,
            source,
          },
        ) ||
        !(await authorizeSocialRoute(attempt.ownerUserId, current))
      )
        return false;
      return (
        (await readSocialConversationHead(
          attempt.ownerUserId,
          attempt.tenantId,
          current.route.targetConversationId,
        )) === parentMessageId
      );
    },
  );
  let parentMessageId = attempt.receiveParentMessageId;
  if (!parentMessageId) {
    if (await isSocialContinuationTargetBusy(route.targetConversationId))
      return {
        message,
        deliveryId: attempt.deliveryId,
        status: 'pending',
      };
    const observedHead = await readSocialConversationHead(
      attempt.ownerUserId,
      attempt.tenantId,
      route.targetConversationId,
    );
    parentMessageId = await scoped(attempt.ownerUserId, attempt.tenantId, () =>
      pinMethods.pinReceiveParent({
        ...key,
        messageId: message.id,
        parentMessageId: observedHead,
      }),
    );
    const currentHead = await readSocialConversationHead(
      attempt.ownerUserId,
      attempt.tenantId,
      route.targetConversationId,
    );
    if (parentMessageId !== currentHead) throw new Error('SOCIAL_CHAT_BRANCH_CHANGED');
  }
  const envelope = createSocialContinuation({
    tenantId: attempt.tenantId,
    ownerUserId: attempt.ownerUserId,
    agentId: selector.agentId,
    conversationId: route.targetConversationId,
    parentMessageId,
    hubMessageId: message.id,
    createdAt: message.createdAt,
    body: message.body,
  });
  const deliveryKey = getAgentTriggerIdempotencyKey(envelope);
  const existing = await getAgentTriggerDelivery(deliveryKey);
  if (existing) {
    let priorEnvelope;
    try {
      priorEnvelope = parseAgentTriggerEnvelope(existing.envelope);
    } catch {
      throw new Error('SOCIAL_CHAT_DELIVERY_CONFLICT');
    }
    if (
      existing.deliveryKey !== deliveryKey ||
      existing.requiredWorkerCapability !== AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1 ||
      priorEnvelope.mode !== 'continue' ||
      priorEnvelope.deliveryId !== envelope.deliveryId ||
      priorEnvelope.principal.userId !== envelope.principal.userId ||
      priorEnvelope.principal.tenantId !== envelope.principal.tenantId ||
      priorEnvelope.event.id !== envelope.event.id ||
      priorEnvelope.event.source.type !== 'internal' ||
      priorEnvelope.event.source.id !== envelope.event.source.id ||
      priorEnvelope.target.agentId !== envelope.target.agentId ||
      priorEnvelope.target.conversationId !== envelope.target.conversationId ||
      priorEnvelope.target.parentMessageId !== envelope.target.parentMessageId ||
      priorEnvelope.input !== envelope.input
    )
      throw new Error('SOCIAL_CHAT_DELIVERY_CONFLICT');
    if (existing.status === 'dead') {
      return {
        message,
        deliveryId: envelope.deliveryId,
        status: 'failed',
      };
    }
    const receipts = await issueSocialContinuationReceipts(selector, message, {
      attempt,
      envelope,
      deliveryKey,
      delivery: existing,
    });
    return {
      message,
      deliveryId: envelope.deliveryId,
      ...receipts,
    };
  }
  if (await isSocialContinuationTargetBusy(route.targetConversationId)) {
    await scoped(attempt.ownerUserId, attempt.tenantId, () =>
      pinMethods.clearReceiveParent({
        ...key,
        messageId: message.id,
        parentMessageId,
      }),
    );
    return {
      message,
      deliveryId: attempt.deliveryId,
      status: 'pending',
    };
  }
  if (
    (await readSocialConversationHead(
      attempt.ownerUserId,
      attempt.tenantId,
      route.targetConversationId,
    )) !== parentMessageId
  )
    throw new Error('SOCIAL_CHAT_BRANCH_CHANGED');
  const queued = await enqueueAgentTrigger(envelope, {
    orderingKey: `social-agent:${selector.agentId}`,
    requiredWorkerCapability: AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1,
  });
  const delivery = await getAgentTriggerDelivery(queued.deliveryKey);
  const receipts = delivery
    ? await issueSocialContinuationReceipts(selector, message, {
        attempt,
        envelope,
        deliveryKey: queued.deliveryKey,
        delivery,
      })
    : { status: 'pending', connectorReceipt: 'unconfirmed' };
  return {
    message,
    deliveryId: envelope.deliveryId,
    ...(queued.status === 'dead' ? { status: 'failed' } : receipts),
  };
}

const loadSocialSessionProof = createSocialProofLoader({
  getDelivery: getAgentTriggerDelivery,
  fetchMessage: async (tenantId, agentId, messageId) => {
    let source;
    const message = await fetchHubMessageForSavedAgent(
      { tenantId, agentId },
      messageId,
      (value) => {
        source = value;
      },
    );
    return source ? { message, source } : null;
  },
  findRoute: (selector, source) =>
    scoped(null, selector.tenantId, () =>
      createSocialReplyAttemptMethods(
        mongoose,
        async (key) => key.tenantId === selector.tenantId,
        async (candidate) =>
          allowsVerifiedChatRoute(candidate, {
            tenantId: selector.tenantId,
            recipientAgentId: selector.recipientAgentId,
            source,
          }),
      ).findRoute(selector),
    ),
});

function directCapabilityRequest({ tenantId, agentId, revision, executionId, recipient }) {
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
      action: 'message.create',
      stage: 'request',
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
    !principal ||
    principal.state !== 'active' ||
    principal.ownerUserId !== null ||
    principal.instanceId !== agentId ||
    principal.definitionId !== agentId ||
    principal.principalId !== agentId ||
    principal.openIMUserId !== agentId ||
    address?.status !== 'found' ||
    address.record.status !== 'active' ||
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

async function runHubMessageForSavedAgent(selector, pointer) {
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

  if (!verifiedSource) throw new Error('HUB_AGENT_RUN_UNAUTHORIZED');
  const auth = verifiedSource.messageAuthorization.sender.agentAuthorization;
  if (auth?.mode === 'direct' && auth.executionId.startsWith('rc-chat:'))
    return enqueueSocialChatContinuation(selector, message, verifiedSource, auth.executionId);

  const executionUserId = String(target.savedAgent.author);
  if (!mongoose.isValidObjectId(executionUserId)) throw new Error('HUB_AGENT_RUN_UNAVAILABLE');
  const deliveryId = `hub_${createHash('sha256')
    .update(JSON.stringify([selector.tenantId, selector.agentId, message.id]))
    .digest('hex')}`;
  const sourceId = 'hub-direct-agent';
  const occurredAt = Date.parse(message.createdAt);
  if (!Number.isSafeInteger(occurredAt) || occurredAt < 0) {
    throw new Error('INVALID_HUB_MESSAGE_TIMESTAMP');
  }
  const envelope = createAgentTriggerEnvelope({
    mode: 'fire',
    requestId: randomUUID(),
    deliveryId,
    receivedAt: Date.now(),
    principal: { id: executionUserId, tenantId: selector.tenantId },
    event: {
      id: message.id,
      type: 'messenger_hub.message',
      occurredAt,
      source: { id: sourceId, type: 'messenger_hub' },
    },
    target: { agentId: selector.agentId },
    input: message.body,
  });
  const queued = await enqueueAgentTrigger(envelope, {
    orderingKey: `hub-agent:${selector.agentId}`,
    requiredWorkerCapability: AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1,
  });
  const identity = {
    tenantId: selector.tenantId,
    userId: executionUserId,
    deliveryKey: queued.deliveryKey,
    deliveryId,
    sourceId,
    messageId: message.id,
    agentId: selector.agentId,
  };

  const readReceiptEvidence = async (kind, workloadId, messageId) => {
    if (workloadId !== 'riverchat-social-api' || messageId !== message.id) return null;
    const [delivery, currentTarget] = await Promise.all([
      getAgentTriggerDelivery(queued.deliveryKey),
      getPlatformAgent(selector.tenantId, selector.agentId),
    ]);
    if (
      !delivery ||
      !currentTarget ||
      delivery.deliveryKey !== queued.deliveryKey ||
      delivery.envelope?.event?.id !== message.id ||
      delivery.envelope?.target?.agentId !== selector.agentId ||
      delivery.envelope?.principal?.userId !== executionUserId ||
      delivery.envelope?.event?.source?.id !== sourceId
    )
      return null;
    let acceptedExecutionId = null;
    if (kind === 'agent_ack') {
      const result = await getSocialModelResult(identity);
      if (result.status !== 'complete') return null;
      acceptedExecutionId = result.responseMessageId;
    }
    return {
      messageId,
      recipient: directRecipient(selector.tenantId, selector.agentId),
      agentInstanceId: currentTarget.principal.instanceId,
      agentDefinitionId: currentTarget.principal.definitionId,
      agentRevision: currentTarget.principal.revision,
      workloadId,
      persisted: true,
      acceptedExecutionId,
    };
  };

  const issueReceipt = async (kind) => {
    const key = getHubOidcKey(process.env);
    if (!key || !process.env.SOCIAL_HUB_OIDC_PRIVATE_KEY) {
      throw new Error('HUB_DIRECT_RECEIPT_SIGNING_UNAVAILABLE');
    }
    const issue = createDirectAgentReceiptIssuer({
      issuer: 'urn:leaf:riverchat-social',
      audience: 'leaf-messenger-hub-receipt',
      accessAudience: 'leaf-messenger-hub',
      keyId: key.keyId,
      privateKey: process.env.SOCIAL_HUB_OIDC_PRIVATE_KEY.replace(/\\n/g, '\n'),
      ttlSeconds: 45,
      loadEvidence: (workloadId, messageId) => readReceiptEvidence(kind, workloadId, messageId),
      authorize: async (evidence) => {
        const current = await fetchHubMessageForSavedAgent(selector, pointer);
        return (
          current.id === evidence.messageId &&
          current.recipientPrincipalId === evidence.recipient.principalId &&
          current.recipient === evidence.recipient.address &&
          (kind !== 'agent_ack' || ['connector_persisted', 'agent_ack'].includes(current.status))
        );
      },
    });
    const capability = await issue('riverchat-social-api', message.id, kind);
    await sendAgentReceipt({
      baseUrl: process.env.SOCIAL_HUB_API_BASE_URL,
      messageId: message.id,
      recipient: directRecipient(selector.tenantId, selector.agentId),
      kind,
      capability,
      timeoutMs: hubTimeoutMs,
      fetch: (url, init) => fetch(url, init),
    });
  };

  let connectorReceipt = 'confirmed';
  try {
    await issueReceipt('connector_persisted');
  } catch {
    connectorReceipt = 'unconfirmed';
  }

  const modelResult = await getSocialModelResult(identity);
  if (modelResult.status !== 'complete') {
    return { message, deliveryId, status: modelResult.status, connectorReceipt };
  }
  if (connectorReceipt !== 'confirmed') {
    return { message, deliveryId, status: 'pending', connectorReceipt };
  }
  try {
    await issueReceipt('agent_ack');
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'HUB_RECEIPT_UNCONFIRMED') throw error;
    return { message, deliveryId, status: 'pending', connectorReceipt, agentAck: 'unconfirmed' };
  }

  return {
    message,
    deliveryId,
    status: 'complete',
    response: modelResult.text,
    connectorReceipt,
    agentAck: 'confirmed',
    replyStatus: 'not_requested',
  };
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

  const executionUserId = String(sender.savedAgent.author);
  if (!mongoose.isValidObjectId(executionUserId)) throw new Error('HUB_AGENT_SEND_UNAVAILABLE');
  const sourceId = 'riverchat-social-agent-outbound';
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
  const envelope = createAgentTriggerEnvelope({
    mode: 'fire',
    requestId: randomUUID(),
    deliveryId,
    receivedAt: Date.now(),
    principal: { id: executionUserId, tenantId: input.tenantId },
    event: {
      id: input.requestId,
      type: 'messenger_hub.message',
      occurredAt: input.requestedAt,
      source: { id: sourceId, type: 'messenger_hub' },
    },
    target: { agentId: input.senderAgentId },
    input: `Send this message to Agent ${input.recipientAgentId}:\n\n${input.text.trim()}`,
  });
  const queued = await withSocialSendStage('enqueue', () =>
    enqueueAgentTrigger(envelope, {
      orderingKey: `hub-agent:${input.senderAgentId}`,
      requiredWorkerCapability: AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1,
    }),
  );
  const identity = {
    tenantId: input.tenantId,
    userId: executionUserId,
    deliveryKey: queued.deliveryKey,
    deliveryId,
    sourceId,
    messageId: input.requestId,
    agentId: input.senderAgentId,
  };
  const result = await withSocialSendStage('model', () => getSocialModelResult(identity));
  if (result.status !== 'complete') return { status: result.status, deliveryId };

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
    body: result.text,
    idempotencyKey: `hub_send_${createHash('sha256')
      .update(JSON.stringify([input.tenantId, deliveryId, result.responseMessageId]))
      .digest('hex')}`,
  };
  const requestHash = createHash('sha256')
    .update(
      JSON.stringify([
        input.senderAgentId,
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
    replyAttempts.begin({ ...attemptKey, requestHash }),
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
        request.idempotencyKey !== outbound.idempotencyKey ||
        request.recipient.address !== outbound.recipient.address ||
        request.recipient.principalId !== outbound.recipient.principalId
      )
        return null;
      const currentResult = await getSocialModelResult(identity);
      if (
        currentResult.status !== 'complete' ||
        currentResult.responseMessageId !== result.responseMessageId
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
          executionId: currentResult.responseMessageId,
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
        executionId: currentResult.responseMessageId,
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

/** Submit the completed turn only after the caller has admitted both bound chats. */
async function sendMasterConversation(input) {
  const { tenantId, userId, conversationId, responseMessageId, recipientAgentId } = input;
  if (tenantId !== configuredTenantId) throw new Error('SOCIAL_MASTER_SEND_UNAVAILABLE');
  const selection = { tenantId, userId, conversationId, responseMessageId, recipientAgentId };
  const deliveryId = `master_${createHash('sha256')
    .update(JSON.stringify([tenantId, userId, conversationId, responseMessageId, recipientAgentId]))
    .digest('hex')}`;
  const prior = await scoped(userId, tenantId, () =>
    replyAttempts.get({ tenantId, ownerUserId: userId, deliveryId }),
  );
  if (prior?.state === 'accepted') {
    const binding = await input.resolveBinding();
    const [source, target] = await Promise.all([
      db.getConvo(userId, conversationId),
      db.getConvo(userId, binding.targetConversationId),
    ]);
    if (
      binding.tenantId !== tenantId ||
      !source ||
      !target ||
      source.isArchived ||
      target.isArchived ||
      String(source.user) !== userId ||
      String(target.user) !== userId ||
      source.tenantId !== tenantId ||
      target.tenantId !== tenantId ||
      source.agent_id !== binding.senderAgentId ||
      target.agent_id !== recipientAgentId ||
      prior.route?.sourceConversationId !== conversationId ||
      prior.route?.targetConversationId !== binding.targetConversationId ||
      prior.route?.responseMessageId !== responseMessageId ||
      prior.route?.senderAgentId !== binding.senderAgentId ||
      prior.route?.recipientAgentId !== recipientAgentId ||
      prior.route?.leafSessionHash !== binding.sessionHash ||
      !prior.messageId
    )
      throw new Error('SOCIAL_MASTER_SEND_UNAUTHORIZED');
    return { status: 'accepted', messageId: prior.messageId };
  }
  const load = async () => {
    const binding = await input.resolveBinding();
    const [source, target, response, responseGeneration] = await Promise.all([
      db.getConvo(userId, conversationId),
      db.getConvo(userId, binding.targetConversationId),
      db.getMessage({ user: userId, messageId: responseMessageId }),
      GenerationJobManager.getJob(conversationId),
    ]);
    if (
      binding.tenantId !== tenantId ||
      !source ||
      !target ||
      !response ||
      source.isArchived ||
      target.isArchived ||
      String(source.user) !== userId ||
      String(target.user) !== userId ||
      source.tenantId !== tenantId ||
      target.tenantId !== tenantId ||
      source.endpoint !== 'agents' ||
      source.agent_id !== binding.senderAgentId ||
      target.agent_id !== recipientAgentId ||
      response.tenantId !== tenantId ||
      !response.parentMessageId
    )
      return null;
    const parent = await db.getMessage({ user: userId, messageId: response.parentMessageId });
    if (
      !parent ||
      parent.tenantId !== tenantId ||
      parent.conversationId !== conversationId ||
      parent.isCreatedByUser !== true
    )
      return null;
    if (
      responseGeneration?.metadata?.responseMessageId === responseMessageId &&
      (responseGeneration.status !== 'complete' ||
        responseGeneration.metadata?.terminalPersistencePending === true)
    )
      return null;
    if (
      String(response.user) !== userId ||
      response.conversationId !== conversationId ||
      response.messageId !== responseMessageId ||
      response.isCreatedByUser !== false ||
      response.isUserSubmitted !== false ||
      response.error !== false ||
      response.unfinished !== false ||
      (response.userSubmittedPaths !== undefined &&
        (!Array.isArray(response.userSubmittedPaths) || response.userSubmittedPaths.length > 0)) ||
      (response.userSubmittedMessageFieldPaths !== undefined &&
        (!Array.isArray(response.userSubmittedMessageFieldPaths) ||
          response.userSubmittedMessageFieldPaths.length > 0))
    )
      return null;
    let body = response.text;
    if (Array.isArray(response.content) && response.content.length > 0) {
      const parts = [];
      for (const part of response.content) {
        if (!part || typeof part !== 'object' || part.type !== 'text') continue;
        if (typeof part.text === 'string') parts.push(part.text);
        else if (part.text && typeof part.text.value === 'string') parts.push(part.text.value);
        else return null;
      }
      body = parts.join(' ');
    }
    if (typeof body !== 'string') return null;
    body = body.replace(/:::thinking[\s\S]*?:::/g, '').trim();
    if (!body || body.includes(':::thinking')) return null;
    return {
      ...selection,
      senderAgentId: binding.senderAgentId,
      recipientConversationId: binding.targetConversationId,
      parentMessageId: response.parentMessageId,
      generationStatus: 'complete',
      persistenceComplete: true,
      body,
    };
  };
  const sender = createMasterConversationSender({
    loadAuthorizedEvidence: load,
    begin: async (deliveryId, requestHash, evidence) => {
      const binding = await input.resolveBinding();
      if (
        binding.senderAgentId !== evidence.senderAgentId ||
        binding.targetConversationId !== evidence.recipientConversationId
      )
        return { status: 'conflict' };
      const key = { tenantId, ownerUserId: userId, deliveryId };
      const route = {
        sourceConversationId: conversationId,
        targetConversationId: binding.targetConversationId,
        responseMessageId,
        parentMessageId: evidence.parentMessageId,
        senderAgentId: binding.senderAgentId,
        recipientAgentId,
        leafSessionHash: binding.sessionHash,
      };
      const state = await scoped(userId, tenantId, () =>
        replyAttempts.begin({ ...key, requestHash, route }),
      );
      if (state !== 'existing') return { status: state };
      const record = await scoped(userId, tenantId, () => replyAttempts.get(key));
      return record?.state === 'accepted'
        ? { status: 'accepted', messageId: record.messageId }
        : { status: 'existing' };
    },
    markAccepted: (deliveryId, requestHash, messageId) =>
      scoped(userId, tenantId, async () =>
        (await replyAttempts.markAccepted({
          tenantId,
          ownerUserId: userId,
          deliveryId,
          requestHash,
          messageId,
        })) === 'accepted'
          ? 'accepted'
          : 'unknown',
      ),
    markNotSent: (deliveryId, requestHash) =>
      scoped(userId, tenantId, () =>
        replyAttempts.markNotSent({
          tenantId,
          ownerUserId: userId,
          deliveryId,
          requestHash,
        }),
      ),
    send: async (senderAgentId, request) => {
      const send = createHubDirectAgentSender({
        baseUrl: process.env.SOCIAL_HUB_API_BASE_URL,
        tenantId,
        timeoutMs: hubTimeoutMs,
        env: process.env,
        workloadId: 'riverchat-social-api',
        loadAuthorizedEvidence: async () => {
          const evidence = await load();
          const binding = await input.resolveBinding();
          const [sender, recipient, record] = await Promise.all([
            getPlatformAgent(tenantId, senderAgentId),
            getPlatformAgent(tenantId, recipientAgentId),
            scoped(userId, tenantId, () =>
              replyAttempts.get({
                tenantId,
                ownerUserId: userId,
                deliveryId: request.idempotencyKey,
              }),
            ),
          ]);
          if (
            !evidence ||
            evidence.senderAgentId !== senderAgentId ||
            evidence.body !== request.body ||
            record?.state !== 'sending' ||
            record.route?.sourceConversationId !== conversationId ||
            record.route?.targetConversationId !== evidence.recipientConversationId ||
            record.route?.responseMessageId !== responseMessageId ||
            record.route?.parentMessageId !== evidence.parentMessageId ||
            record.route?.senderAgentId !== senderAgentId ||
            record.route?.recipientAgentId !== recipientAgentId ||
            record.route?.leafSessionHash !== binding.sessionHash ||
            binding.targetConversationId !== evidence.recipientConversationId ||
            binding.senderAgentId !== senderAgentId ||
            !sender ||
            !recipient
          )
            return null;
          const capability = await authorizeDirectAgentCapability(
            directCapabilityRequest({
              tenantId,
              agentId: senderAgentId,
              revision: sender.principal.revision,
              executionId: `rc-chat:${responseMessageId}`,
              recipient: request.recipient,
            }),
          );
          if (capability?.decision !== 'allow') return null;
          return {
            tenantId,
            hubAddress: sender.address.hubAddress,
            principalId: senderAgentId,
            agentInstanceId: sender.principal.instanceId,
            agentDefinitionId: sender.principal.definitionId,
            agentRevision: sender.principal.revision,
            executionId: `rc-chat:${responseMessageId}`,
            recipient: request.recipient,
          };
        },
      });
      return send(request);
    },
  });
  return sender(selection);
}

module.exports = {
  provisionPlatformSocialAgent,
  authorizeDirectAgentCapability,
  authorizeDirectAgentReceive,
  authorizeDirectAgentReceipt,
  createOpenIMSessionForSavedAgent,
  fetchHubMessageForSavedAgent,
  loadSocialSessionProof,
  runHubMessageForSavedAgent,
  sendHubMessageFromSavedAgent,
  sendMasterConversation,
};

registerSocialAgentService({ loadSocialSessionProof, authorizeSocialContinuation });
