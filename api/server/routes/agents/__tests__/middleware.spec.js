const mockRemoteAgentAuth = jest.fn();
const mockAgentManagementAuth = jest.fn();

jest.mock('@librechat/api', () => ({
  generateCheckAccess: jest.fn(() => jest.fn()),
  preAuthTenantMiddleware: jest.fn(),
  createRequireApiKeyAuth: jest.fn(() => jest.fn()),
  createRemoteAgentAuth: jest.fn(() => mockRemoteAgentAuth),
  createAgentManagementAuth: jest.fn(() => mockAgentManagementAuth),
  createCheckAgentTriggerAccess: jest.fn(() => jest.fn()),
  createCheckRemoteAgentAccess: jest.fn(() => jest.fn()),
}));

jest.mock('~/server/services/PermissionService', () => ({
  getEffectivePermissions: jest.fn(),
}));

jest.mock('~/server/services/Config', () => ({
  getAppConfig: jest.fn(),
}));

jest.mock('~/models', () => ({
  validateAgentApiKey: jest.fn(),
  findUser: jest.fn(),
  findRolesByNames: jest.fn(),
  updateUser: jest.fn(),
  updateUsersRoleByIds: jest.fn(),
  getRoleByName: jest.fn(),
  getAgent: jest.fn(),
}));

describe('agent route auth middleware wiring', () => {
  it('provides the protected role mutator to Remote Agent OIDC auth', () => {
    const db = require('~/models');
    const { createRemoteAgentAuth } = require('@librechat/api');

    require('../middleware');

    expect(createRemoteAgentAuth).toHaveBeenCalledWith(
      expect.objectContaining({ updateUsersRoleByIds: db.updateUsersRoleByIds }),
    );
  });
});
