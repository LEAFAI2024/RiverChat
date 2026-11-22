const mongoose = require('mongoose');
const {
  createTodoWakeMethods,
  createTodoWakeAgentLookup,
  createWorkspaceMethods,
  ResourceCapabilityMap,
  logger,
} = require('@librechat/data-schemas');
const {
  createTodoWakeHost,
  createLeafNativeNamespaceAuthority,
  readLeafNativeNamespaceAuthorityFile,
  GenerationJobManager,
  registerShutdownTask,
} = require('@librechat/api');
const { ResourceType, PermissionBits } = require('librechat-data-provider');
const methods = require('~/models');
const { getAppConfig } = require('~/server/services/Config');
const { checkPermission } = require('~/server/services/PermissionService');
const { hasCapability } = require('~/server/middleware/roles/capabilities');

module.exports = createTodoWakeHost({
  store: createTodoWakeMethods(mongoose),
  workspaceStore: createWorkspaceMethods(mongoose),
  namespaceAuthority: createLeafNativeNamespaceAuthority({
    businessTenantId: process.env.LEAF_TENANT_ID,
    loadConfig: getAppConfig,
    readAuthority: readLeafNativeNamespaceAuthorityFile,
  }),
  getRoleByName: methods.getRoleByName,
  getAgentResourceId: createTodoWakeAgentLookup(mongoose),
  isPrincipalActive: methods.isAgentTriggerPrincipalActive,
  loadConfig: getAppConfig,
  // Match interactive Agent access: the host already checks USE and resolves
  // the Agent in the principal's tenant before this resource-policy check.
  canViewAgent: async (user, resourceId) =>
    (await hasCapability(user, ResourceCapabilityMap[ResourceType.AGENT])) ||
    (await checkPermission({
      userId: user.id,
      role: user.role,
      resourceType: ResourceType.AGENT,
      resourceId,
      requiredPermission: PermissionBits.VIEW,
    })),
  resolveLeafAuthority: (...args) => require('./leaf').resolveWorkspaceWakeAuthority(...args),
  queueDependencies: (_user, checkAgentAccess) => ({
    methods,
    lifecycle: {
      schedule: (...args) => require('./Agents/triggers').scheduleAgentQueuedTurn(...args),
      cancel: (...args) => require('./Agents/triggers').cancelAgentQueuedTurn(...args),
    },
    checkAgentAccess,
    isPrincipalActive: methods.isAgentTriggerPrincipalActive,
  }),
  getQueuedTurn: (todo) =>
    methods.getAgentQueuedTurnByClientRequestId({
      user: new mongoose.Types.ObjectId(todo.scope.userId),
      tenantId: todo.scope.tenantId,
      conversationId: todo.occurrence.conversationId,
      clientRequestId: todo.occurrence.clientRequestId,
    }),
  getGeneration: (id) => GenerationJobManager.getJob(id),
  onGenerationSettled: (listener) => GenerationJobManager.onGenerationSettled(listener),
  registerShutdown: (stop) =>
    registerShutdownTask('todo wake producer', stop, { phase: 'pre-drain', priority: 110 }),
  reportFailure: (metadata) => logger.error('[todo-wake] execution failed', metadata),
});
