const mockHost = {
  initializeTodoWake: jest.fn(),
  isTodoWakeReady: jest.fn(),
  recordTodoWakeTerminal: jest.fn(),
  withTodoWakeTerminal: jest.fn(),
};
const mockCreateHost = jest.fn(() => mockHost);
jest.mock('@librechat/api', () => ({
  createTodoWakeHost: (...args) => mockCreateHost(...args),
  createLeafNativeNamespaceAuthority: jest.fn(() => ({ resolve: jest.fn() })),
  readLeafNativeNamespaceAuthorityFile: jest.fn(),
  GenerationJobManager: { onGenerationSettled: jest.fn(), getJob: jest.fn() },
  registerShutdownTask: jest.fn(),
}));
jest.mock('@librechat/data-schemas', () => ({
  createTodoWakeMethods: jest.fn(() => ({})),
  createTodoWakeAgentLookup: jest.fn(() => jest.fn()),
  createWorkspaceMethods: jest.fn(() => ({})),
  ResourceCapabilityMap: { agent: 'manage:agents' },
  logger: { error: jest.fn() },
}));
jest.mock('~/models', () => ({
  getAgentQueuedTurnByClientRequestId: jest.fn(),
  isAgentTriggerPrincipalActive: jest.fn(),
}));
jest.mock('~/server/services/Config', () => ({ getAppConfig: jest.fn() }));
jest.mock('~/server/services/PermissionService', () => ({ checkPermission: jest.fn() }));
jest.mock('~/server/middleware/roles/capabilities', () => ({ hasCapability: jest.fn() }));

it('wires the TypeScript host to existing services and preserves shutdown priority', () => {
  const host = require('../TodoWake');
  const api = require('@librechat/api');
  const models = require('~/models');
  expect(host).toBe(mockHost);
  const deps = mockCreateHost.mock.calls[0][0];
  expect(deps.isPrincipalActive).toBe(models.isAgentTriggerPrincipalActive);
  const stop = jest.fn();
  deps.registerShutdown(stop);
  expect(api.registerShutdownTask).toHaveBeenCalledWith('todo wake producer', stop, {
    phase: 'pre-drain',
    priority: 110,
  });
  deps.getQueuedTurn({
    scope: { userId: '507f191e810c19729de860ea' },
    occurrence: { conversationId: 'room', clientRequestId: 'request' },
  });
  expect(models.getAgentQueuedTurnByClientRequestId).toHaveBeenCalledWith(
    expect.objectContaining({
      tenantId: undefined,
      conversationId: 'room',
      clientRequestId: 'request',
    }),
  );
});

it('uses the same capability-or-resource ACL policy as interactive Agent access', async () => {
  jest.resetModules();
  require('../TodoWake');
  const { hasCapability } = require('~/server/middleware/roles/capabilities');
  const { checkPermission } = require('~/server/services/PermissionService');
  const deps = mockCreateHost.mock.calls[0][0];
  const user = { id: 'owner', tenantId: 'identity', role: 'ADMIN' };
  hasCapability.mockResolvedValue(true);
  checkPermission.mockResolvedValue(false);
  expect(await deps.canViewAgent(user, 'resource')).toBe(true);
  expect(hasCapability).toHaveBeenCalledWith(user, 'manage:agents');
  expect(checkPermission).not.toHaveBeenCalled();

  hasCapability.mockResolvedValue(false);
  checkPermission.mockResolvedValue(true);
  expect(await deps.canViewAgent(user, 'resource')).toBe(true);
  expect(checkPermission).toHaveBeenCalledWith(
    expect.objectContaining({ userId: 'owner', role: 'ADMIN', resourceId: 'resource' }),
  );

  checkPermission.mockResolvedValue(false);
  expect(await deps.canViewAgent({ ...user, role: 'USER' }, 'resource')).toBe(false);
  hasCapability.mockRejectedValue(new Error('authority unavailable'));
  await expect(deps.canViewAgent(user, 'resource')).rejects.toThrow('authority unavailable');
});
