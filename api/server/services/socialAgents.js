const mongoose = require('mongoose');
const { createHash, randomUUID } = require('node:crypto');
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
  createHubDirectAgentSender,
  createDirectAgentReceiptIssuer,
  sendAgentReceipt,
  createAgentTriggerEnvelope,
  getHubOidcKey,
  createHubOpenIMUserProvisionClient,
  createHubOpenIMUserSessionClient,
} = require('@librechat/api');
const db = require('~/models');
const {
  enqueueAgentTrigger,
  getAgentTriggerDelivery,
  getSocialModelResult,
} = require('~/server/services/Agents/triggers');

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

async function fetchHubMessageForSavedAgent(selector, pointer) {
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

async function runHubMessageForSavedAgent(selector, pointer) {
  if (selector.tenantId !== configuredTenantId) throw new Error('HUB_AGENT_RUN_UNAVAILABLE');
  const [message, target] = await Promise.all([
    fetchHubMessageForSavedAgent(selector, pointer),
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
      delivery.envelope?.mode !== 'fire' ||
      delivery.envelope?.deliveryId !== deliveryId ||
      delivery.envelope?.event?.id !== message.id ||
      delivery.envelope?.event?.type !== 'messenger_hub.message' ||
      delivery.envelope?.target?.agentId !== selector.agentId ||
      delivery.envelope?.principal?.userId !== executionUserId ||
      delivery.envelope?.principal?.tenantId !== selector.tenantId ||
      delivery.envelope?.event?.source?.type !== 'messenger_hub' ||
      delivery.envelope?.event?.source?.id !== sourceId
    )
      return null;
    let execution = null;
    if (kind === 'agent_ack') {
      execution = readDirectFireExecution(delivery, {
        deliveryId,
        deliveryKey: queued.deliveryKey,
        sourceId,
      });
      if (!execution) return null;
    }
    return {
      messageId,
      recipient: directRecipient(selector.tenantId, selector.agentId),
      agentInstanceId: currentTarget.principal.instanceId,
      agentDefinitionId: currentTarget.principal.definitionId,
      agentRevision: currentTarget.principal.revision,
      workloadId,
      persisted: true,
      acceptedExecutionId: execution?.executionId ?? null,
      ...(execution && { execution }),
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

  const delivery = await getAgentTriggerDelivery(queued.deliveryKey);
  const execution =
    delivery &&
    readDirectFireExecution(delivery, { deliveryId, deliveryKey: queued.deliveryKey, sourceId });
  if (!execution) return { message, deliveryId, status: 'pending', connectorReceipt };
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
    status: execution.status === 'failed' ? 'failed' : 'complete',
    connectorReceipt,
    agentAck: 'confirmed',
  };
}

function readDirectFireExecution(delivery, expected) {
  const result = delivery?.result;
  const handling = delivery?.handling;
  const settledAt = handling?.settledAt instanceof Date ? handling.settledAt.getTime() : NaN;
  const outcome = handling?.status;
  if (
    delivery?.deliveryKey !== expected.deliveryKey ||
    delivery.status !== 'succeeded' ||
    !Number.isSafeInteger(delivery.attempts) ||
    delivery.attempts < 1 ||
    result?.mode !== 'fire' ||
    !['started', 'resumed', 'replaced'].includes(result.status) ||
    !result.conversationId ||
    !result.streamId ||
    !Number.isSafeInteger(result.generationCreatedAt) ||
    !['applied', 'completed_no_action', 'failed', 'cancelled'].includes(outcome) ||
    handling.conversationId !== result.conversationId ||
    handling.streamId !== result.streamId ||
    handling.generationCreatedAt !== result.generationCreatedAt ||
    !Number.isSafeInteger(settledAt) ||
    settledAt < 1
  )
    return null;
  const status = outcome === 'failed' || outcome === 'cancelled' ? 'failed' : 'succeeded';
  return {
    mode: 'fire',
    executionId: `fire_${createHash('sha256')
      .update(
        JSON.stringify([expected.deliveryKey, expected.deliveryId, result.generationCreatedAt]),
      )
      .digest('hex')}`,
    status,
    outcome,
    deliveryId: expected.deliveryId,
    sourceId: expected.sourceId,
    deliveryStatus: 'succeeded',
    attempt: delivery.attempts,
    generationCreatedAt: result.generationCreatedAt,
    settledAt,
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
          executionId: input.requestId,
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
        executionId: input.requestId,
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
  runHubMessageForSavedAgent,
  sendHubMessageFromSavedAgent,
};
