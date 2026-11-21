const {
  createAgentTriggerService,
  createCheckpointDeletionReclaimer,
  createAgentContinuationResolver,
  createAgentEventContinueResolver,
  createSubagentCompletionWakeupResolver,
  SUBAGENT_COMPLETION_SOURCE,
  createBackgroundToolCompletionWakeupResolver,
  createBackgroundToolDeadClaimRecovery,
  BACKGROUND_TOOL_COMPLETION_SOURCE,
  createAgentQueuedTurnLifecycle,
  AGENT_QUEUED_TURN_SOURCE,
  createSocialContinueResolver,
  generateAgentTriggerToken,
  generateSocialContinuationToken,
  SOCIAL_CONTINUATION_SOURCE,
  OPENIM_CONTINUATION_SOURCE,
  GenerationJobManager,
} = require('@librechat/api');
const {
  AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1,
  AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_OPENIM_V1,
} = require('@librechat/data-schemas');
const methods = require('~/models');
const {
  createSocialModelResultReader,
  createSocialNativeMessageReader,
} = require('./socialTrigger');
const {
  createSocialGenerationReader,
  createSocialGenerationTenantAuthorizer,
  readSocialModelResult,
} = require('@librechat/api');
const {
  runAsSystem,
  tenantStorage,
  createUserErasurePrincipalReader,
} = require('@librechat/data-schemas');
const mongoose = require('mongoose');
const resolveNativeScope = require('~/server/services/UserErasureAuthority');
const readNativePrincipal = createUserErasurePrincipalReader(mongoose);

const getSocialModelResult = createSocialModelResultReader({
  createGenerationReader: createSocialGenerationReader,
  readModelResult: readSocialModelResult,
  getAdmission: (identity) =>
    runAsSystem(() =>
      tenantStorage.run({ tenantId: identity.tenantId, userId: identity.userId }, () =>
        methods.getSocialFireResult(identity),
      ),
    ),
  getGenerationJob: (streamId) => GenerationJobManager.getJob(streamId),
  authorizeGenerationTenant: createSocialGenerationTenantAuthorizer({
    readPrincipal: readNativePrincipal,
    resolveScope: resolveNativeScope,
  }),
  getMessage: createSocialNativeMessageReader({
    readPrincipal: readNativePrincipal,
    resolveScope: resolveNativeScope,
    runScoped: (scope, fn) => tenantStorage.run(scope, async () => fn()),
    getMessage: (selector) => methods.getMessage(selector),
  }),
});

const getGenerationAdmissionEvidence = (userId, clientRequestId, streamId, conversationId) =>
  GenerationJobManager.getGenerationAdmissionEvidence(
    userId,
    clientRequestId,
    streamId,
    conversationId,
  );

const subagentCompletionAdapter = createSubagentCompletionWakeupResolver({
  methods,
  getGenerationJob: (conversationId) => GenerationJobManager.getJob(conversationId),
  getScheduleMCPCompletionState: methods.getScheduleMCPCompletionState,
  getWaitMaxIntervalMs: () => service.getCompletionWaitMaxIntervalMs(),
});
const backgroundToolCompletionAdapter = createBackgroundToolCompletionWakeupResolver({
  methods,
  getGenerationJob: (conversationId) => GenerationJobManager.getJob(conversationId),
  getScheduleMCPCompletionState: methods.getScheduleMCPCompletionState,
  getResultBatchSize: () => service.getBackgroundCompletionResultBatchSize(),
  getGenerationAdmissionEvidence,
  recoverDeadClaim: createBackgroundToolDeadClaimRecovery(
    (...args) => service.retire(...args),
    methods.releaseBackgroundToolResultClaims,
    (conversationId) => GenerationJobManager.getJob(conversationId),
    ({ userId, conversationId, claimId }) =>
      GenerationJobManager.fenceGenerationClaimForRecovery(
        userId,
        claimId,
        conversationId,
        conversationId,
      ),
    methods.releaseAgentBackgroundToolResultClaims,
    methods,
    getGenerationAdmissionEvidence,
  ),
  getWaitMaxIntervalMs: () => service.getCompletionWaitMaxIntervalMs(),
});
const eventActorAdapter = createAgentEventContinueResolver({
  methods,
  getGenerationJob: (conversationId) => GenerationJobManager.getJob(conversationId),
});
let service;
let socialContinuationHost;
const registerSocialContinuationHost = (host) => {
  if (socialContinuationHost && socialContinuationHost !== host)
    throw new Error('SOCIAL_CONTINUATION_HOST_ALREADY_REGISTERED');
  socialContinuationHost = host;
};
const getSocialContinuationHost = () => {
  if (!socialContinuationHost) throw new Error('SOCIAL_CONTINUATION_HOST_UNAVAILABLE');
  return socialContinuationHost;
};
const queuedTurnLifecycle = createAgentQueuedTurnLifecycle({
  methods,
  getGenerationJob: (conversationId) => GenerationJobManager.getJob(conversationId),
  getGenerationAdmissionEvidence,
  enqueue: (...args) => service.enqueue(...args),
  retireDelivery: (...args) => service.retire(...args),
  getDelivery: (...args) => service.getDelivery(...args),
});
const socialContinuationAdapter = createSocialContinueResolver({
  loadProof: (envelope, context) => getSocialContinuationHost().loadProof(envelope, context),
  authorize: (proof) => getSocialContinuationHost().authorize(proof),
  currentHead: (proof) => getSocialContinuationHost().currentHead(proof),
  isBusy: (conversationId) =>
    GenerationJobManager.getJob(conversationId).then(
      (job) =>
        job?.status === 'running' ||
        job?.status === 'requires_action' ||
        job?.metadata?.terminalPersistencePending === true,
    ),
});
const openIMContinuationAdapter = createSocialContinueResolver({
  sourceId: OPENIM_CONTINUATION_SOURCE,
  loadProof: (envelope, context) => getSocialContinuationHost().loadProof(envelope, context),
  authorize: (proof) => getSocialContinuationHost().authorize(proof),
  currentHead: (proof) => getSocialContinuationHost().currentHead(proof),
  isBusy: (conversationId) =>
    GenerationJobManager.getJob(conversationId).then(
      (job) =>
        job?.status === 'running' ||
        job?.status === 'requires_action' ||
        job?.metadata?.terminalPersistencePending === true,
    ),
});

service = createAgentTriggerService({
  methods,
  reclaimCheckpointDeletions: createCheckpointDeletionReclaimer((userId, tenantId) =>
    GenerationJobManager.getAccountCleanupJobIdsForUser(userId, tenantId),
  ),
  isPrincipalActive: methods.isAgentTriggerPrincipalActive,
  mintToken: (principal, envelope, context) => {
    if (
      envelope.mode === 'continue' &&
      envelope.event.source.type === 'internal' &&
      ((envelope.event.source.id === SOCIAL_CONTINUATION_SOURCE &&
        context.requiredWorkerCapability === AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1) ||
        (envelope.event.source.id === OPENIM_CONTINUATION_SOURCE &&
          context.requiredWorkerCapability === AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_OPENIM_V1)) &&
      context.deliveryClaimToken
    )
      return generateSocialContinuationToken(principal.userId, {
        agentId: envelope.target.agentId,
        deliveryKey: context.idempotencyKey,
        claimToken: context.deliveryClaimToken,
      });
    return generateAgentTriggerToken(
      principal.userId,
      '60s',
      context.requiredWorkerCapability === AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1 &&
        envelope.mode === 'fire'
        ? envelope.target.agentId
        : undefined,
    );
  },
  supportsDetachedActionCompletion: () => GenerationJobManager.supportsDetachedAgentEventActions,
  subscribeGenerationSettled: (listener) => GenerationJobManager.onGenerationSettled(listener),
  settleSourceBeforeDeadLetter: queuedTurnLifecycle.settleBeforeDeadLetter,
  prepareContinue: createAgentContinuationResolver({
    eventActor: eventActorAdapter,
    internalSources: new Map([
      [SUBAGENT_COMPLETION_SOURCE, subagentCompletionAdapter],
      [BACKGROUND_TOOL_COMPLETION_SOURCE, backgroundToolCompletionAdapter],
      [AGENT_QUEUED_TURN_SOURCE, queuedTurnLifecycle.prepareContinue],
      [SOCIAL_CONTINUATION_SOURCE, socialContinuationAdapter],
      [OPENIM_CONTINUATION_SOURCE, openIMContinuationAdapter],
    ]),
  }),
});

const initializeAgentTriggerService = async (options) => {
  await service.initialize(options);
  await queuedTurnLifecycle.initialize({
    maxIdleIntervalMs: options?.idlePolling?.queuedTurnMaxIntervalMs,
  });
};

const stopAgentTriggerService = async () => {
  await queuedTurnLifecycle.stop();
  await service.stop();
};

const purgeAgentTriggerDeliveriesForUser = async (userId) => {
  await service.purgeUser(userId);
};

module.exports = {
  initializeAgentTriggerService,
  registerSocialContinuationHost,
  getSocialContinuationHost,
  stopAgentTriggerService,
  dispatchAgentTrigger: service.dispatch,
  enqueueAgentTrigger: service.enqueue,
  getSocialModelResult,
  getAgentTriggerDelivery: service.getDelivery,
  getAgentTriggerDeliveryStatus: service.getDeliveryStatus,
  getAgentTriggerDeadLetters: service.getDeadLetters,
  requeueAgentTrigger: service.requeue,
  retireAgentTrigger: service.retire,
  renewAgentTriggerProducerLease: service.renewProducerLease,
  persistAgentBackgroundToolResult: service.persistBackgroundToolResult,
  expediteCompletionWakeups: service.expediteCompletionWakeups,
  getAgentBackgroundToolResultClaim: service.getBackgroundToolResultClaim,
  getBackgroundCompletionReceiptBatching: service.getBackgroundCompletionReceiptBatching,
  releaseAgentBackgroundToolResultClaims: service.releaseBackgroundToolResultClaims,
  drainAgentTriggerDeliveriesForUser: service.drainUser,
  prepareAgentTriggerUserPurge: service.prepareUserPurge,
  cancelAgentTriggerUserPurge: service.cancelUserPurge,
  purgeAgentTriggerDeliveriesForUser,
  scheduleAgentQueuedTurn: queuedTurnLifecycle.schedule,
  cancelAgentQueuedTurn: queuedTurnLifecycle.cancel,
  settleAgentQueuedTurnExecutionAdmission: queuedTurnLifecycle.recordExecutionAdmission,
  verifyAgentQueuedTurnExecutionAdmission: queuedTurnLifecycle.verifyExecutionAdmission,
};
