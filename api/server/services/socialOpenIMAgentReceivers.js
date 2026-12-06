const mongoose = require('mongoose');
const { spawn } = require('node:child_process');
const {
  logger,
  runAsSystem,
  tenantStorage,
  createAgentMessageFenceRecoveryMethods,
} = require('@librechat/data-schemas');
const { createAgentReceiverHost, toDirectPeer, registerShutdownTask } = require('@librechat/api');
const methods = require('~/models');
const { getAppConfig } = require('~/server/services/Config');
const socialAgents = require('./socialAgents');

module.exports = createAgentReceiverHost({
  env: process.env,
  getConfig: () => getAppConfig({ baseOnly: true }),
  listAgents: (tenantId) =>
    runAsSystem(() =>
      tenantStorage.run({ tenantId }, () =>
        methods.getAgents({ tenantId }, { id: 1, tenantId: 1 }),
      ),
    ),
  ensureIdentity: async (selector) => {
    await socialAgents.provisionPlatformSocialAgent(selector);
  },
  getAddress: (selector) =>
    runAsSystem(() =>
      tenantStorage.run({ tenantId: selector.tenantId }, () =>
        methods.getUniqueActiveSocialHubAddressByAddress(selector),
      ),
    ),
  getSession: socialAgents.createOpenIMSessionForSavedAgent,
  processPointer: socialAgents.receiveHubMessageForSavedAgent,
  processDirectMessage: socialAgents.processOpenIMDirectMessage,
  inTenantScope: (tenantId, run) => runAsSystem(() => tenantStorage.run({ tenantId }, run)),
  getPeer: (tenantId, agentId) =>
    socialAgents.getOpenIMSavedAgent(tenantId, agentId).then(toDirectPeer),
  createStore: (authorize) => createAgentMessageFenceRecoveryMethods(mongoose, authorize),
  spawn,
  registerCleanup: (name, cleanup, priority) => registerShutdownTask(name, cleanup, { priority }),
  onError: (code) => logger.error(`[Social] ${code}`),
  onStatus: (status) => logger.info('[Social] OpenIM Agent lifecycle', status),
});
