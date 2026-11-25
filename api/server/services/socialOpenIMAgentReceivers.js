const path = require('node:path');
const mongoose = require('mongoose');
const { spawn } = require('node:child_process');
const {
  logger,
  runAsSystem,
  tenantStorage,
  createAgentMessageFenceRecoveryMethods,
} = require('@librechat/data-schemas');
const {
  createOpenIMAgentReceiverSupervisor,
  createOpenIMRecoveryHost,
  toDirectPeer,
  registerShutdownTask,
} = require('@librechat/api');
const socialAgents = require('./socialAgents');

const parseAgentIds = (value) => {
  if (typeof value !== 'string' || value.length === 0) return [];
  return value.split(',').map((agentId) => agentId.trim());
};

async function startSocialOpenIMAgentReceivers(env = process.env, registerCleanup = true) {
  if (env.SOCIAL_OPENIM_AGENT_RECEIVERS_ENABLED !== 'true') return null;

  const tenantId = env.SOCIAL_TENANT_ID || env.LEAF_TENANT_ID;
  const agentIds = parseAgentIds(env.SOCIAL_OPENIM_AGENT_RECEIVER_IDS);
  if (
    !tenantId ||
    tenantId.trim() !== tenantId ||
    agentIds.length < 2 ||
    agentIds.some((agentId) => !agentId || agentId.trim() !== agentId) ||
    new Set(agentIds).size !== agentIds.length
  ) {
    throw new Error('SOCIAL_OPENIM_AGENT_RECEIVER_CONFIG_INVALID');
  }

  const supervisor = createOpenIMAgentReceiverSupervisor({
    tenantId,
    agentIds,
    binaryPath: env.SOCIAL_OPENIM_AGENT_RECEIVER_BINARY || '/usr/local/bin/openim-agent-receiver',
    dataDirectory:
      env.SOCIAL_OPENIM_AGENT_RECEIVER_DATA_DIR ||
      path.join(env.DATA_DIR || '/app/data', 'openim-agent-receivers'),
    getSession: socialAgents.createOpenIMSessionForSavedAgent,
    processPointer: socialAgents.receiveHubMessageForSavedAgent,
    processDirectMessage: socialAgents.processOpenIMDirectMessage,
    recovery: createOpenIMRecoveryHost({
      tenantId,
      agentIds,
      inTenantScope: (tenant, fn) => runAsSystem(() => tenantStorage.run({ tenantId: tenant }, fn)),
      getPeer: (tenant, id) => socialAgents.getOpenIMSavedAgent(tenant, id).then(toDirectPeer),
      createStore: (authorize) => createAgentMessageFenceRecoveryMethods(mongoose, authorize),
    }),
    spawn,
    onError: (code) => logger.error(`[Social] ${code}`),
  });

  await supervisor.start();
  if (registerCleanup) {
    registerShutdownTask('Social OpenIM Agent receivers', () => supervisor.stop(), {
      priority: 30,
    });
  }
  logger.info(`[Social] OpenIM Agent receivers ready for ${agentIds.length} saved Agents.`);
  return supervisor;
}

function startSocialOpenIMAgentReceiversAfterReadiness(env = process.env) {
  if (env.SOCIAL_OPENIM_AGENT_RECEIVERS_ENABLED !== 'true') return;
  let stopped = false;
  let retry;
  let starting;
  registerShutdownTask(
    'Social OpenIM Agent receiver startup',
    async () => {
      stopped = true;
      clearTimeout(retry);
      const supervisor = await starting;
      await supervisor?.stop();
    },
    { priority: 29 },
  );
  function start() {
    starting = startSocialOpenIMAgentReceivers(env, false).catch((error) => {
      const code =
        error instanceof Error && /^[A-Z][A-Z0-9_]{0,79}$/.test(error.message)
          ? error.message
          : 'OPENIM_AGENT_RECEIVER_START_FAILED';
      logger.error(`[Social] OpenIM Agent receiver startup failed. code=${code}`);
      if (!stopped) {
        retry = setTimeout(start, 5000);
        retry.unref();
      }
      return null;
    });
  }
  start();
}

module.exports = { startSocialOpenIMAgentReceivers, startSocialOpenIMAgentReceiversAfterReadiness };
