const mongoose = require('mongoose');
const { createWorkspaceMethods, runAsSystem } = require('@librechat/data-schemas');
const { createWorkspaceHandlers, resolveNativeRequestTenantId } = require('@librechat/api');
const leaf = require('~/server/services/leaf');
const { createAgentAccessCheck } = require('./agents/steer');
const { getAgentQueuedTurnDependencies } = require('./agents/queuedTurns');

module.exports = createWorkspaceHandlers({
  isTodoWakeReady: () => require('~/server/services/TodoWake').isTodoWakeReady(),
  store: createWorkspaceMethods(mongoose),
  getConfig: (req) => req.config?.config?.workspace,
  getScope: (req) => ({ userId: req.user?.id, tenantId: resolveNativeRequestTenantId(req) }),
  readableIds: leaf.history.readableIds,
  canUseAgent: (req, agentId) => createAgentAccessCheck(req)({ agentId, endpoint: 'agents' }),
  queueDependencies: getAgentQueuedTurnDependencies,
  runQueueStorage: runAsSystem,
  captureConversation: leaf.captureConversation,
});
