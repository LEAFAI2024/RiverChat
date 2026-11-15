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
  SOCIAL_CONTINUATION_SOURCE,
  findSingleSocialChatHead,
  GenerationJobManager,
} = require('@librechat/api');
const { Constants } = require('librechat-data-provider');
const methods = require('~/models');
const { createSocialModelResultReader } = require('./socialTrigger');
const { createSocialGenerationReader, readSocialModelResult } = require('@librechat/api');
const { runAsSystem, tenantStorage } = require('@librechat/data-schemas');
const socialRuntime = require('~/server/services/socialRuntime');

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
  getMessage: ({ user, messageId }) => runAsSystem(() => methods.getMessage({ user, messageId })),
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
const socialHubContinuationAdapter = createSocialContinueResolver({
  loadProof: async (envelope, context) => {
    const loaded = await socialRuntime.loadSocialSessionProof(
      envelope.principal.userId,
      context.idempotencyKey,
    );
    const route = loaded?.route;
    const target = route?.route;
    if (
      !loaded ||
      route?.state !== 'accepted' ||
      !route.messageId ||
      !route.receiveParentMessageId ||
      !target
    )
      return null;
    return {
      tenantId: route.tenantId,
      ownerUserId: route.ownerUserId,
      hubMessageId: route.messageId,
      agentId: target.recipientAgentId,
      conversationId: target.targetConversationId,
      parentMessageId: route.receiveParentMessageId,
      deliveryKey: context.idempotencyKey,
      body: loaded.canonicalBody,
      sourceConversationId: target.sourceConversationId,
      senderAgentId: target.senderAgentId,
      sessionHash: target.leafSessionHash,
    };
  },
  authorize: (proof) => socialRuntime.authorizeSocialContinuation(proof),
  currentHead: async (proof) => {
    const messages = await runAsSystem(() =>
      tenantStorage.run({ tenantId: proof.tenantId, userId: proof.ownerUserId }, () =>
        methods.getMessages(
          { user: proof.ownerUserId, conversationId: proof.conversationId },
          'messageId parentMessageId',
        ),
      ),
    );
    return findSingleSocialChatHead(messages) ?? Constants.NO_PARENT;
  },
  isBusy: async (conversationId) => {
    const job = await GenerationJobManager.getJob(conversationId);
    return !!(
      job &&
      (job.status === 'running' ||
        job.status === 'requires_action' ||
        job.metadata?.terminalPersistencePending)
    );
  },
});
let service;
const queuedTurnLifecycle = createAgentQueuedTurnLifecycle({
  methods,
  getGenerationJob: (conversationId) => GenerationJobManager.getJob(conversationId),
  getGenerationAdmissionEvidence,
  enqueue: (...args) => service.enqueue(...args),
  retireDelivery: (...args) => service.retire(...args),
  getDelivery: (...args) => service.getDelivery(...args),
});

service = createAgentTriggerService({
  methods,
  reclaimCheckpointDeletions: createCheckpointDeletionReclaimer((userId, tenantId) =>
    GenerationJobManager.getAccountCleanupJobIdsForUser(userId, tenantId),
  ),
  isPrincipalActive: methods.isAgentTriggerPrincipalActive,
  supportsDetachedActionCompletion: () => GenerationJobManager.supportsDetachedAgentEventActions,
  subscribeGenerationSettled: (listener) => GenerationJobManager.onGenerationSettled(listener),
  settleSourceBeforeDeadLetter: queuedTurnLifecycle.settleBeforeDeadLetter,
  prepareContinue: createAgentContinuationResolver({
    eventActor: eventActorAdapter,
    internalSources: new Map([
      [SUBAGENT_COMPLETION_SOURCE, subagentCompletionAdapter],
      [BACKGROUND_TOOL_COMPLETION_SOURCE, backgroundToolCompletionAdapter],
      [AGENT_QUEUED_TURN_SOURCE, queuedTurnLifecycle.prepareContinue],
      [SOCIAL_CONTINUATION_SOURCE, socialHubContinuationAdapter],
    ]),
  }),
});

socialRuntime.registerAgentTriggerService({
  enqueueAgentTrigger: service.enqueue,
  getAgentTriggerDelivery: service.getDelivery,
  getSocialModelResult,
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
