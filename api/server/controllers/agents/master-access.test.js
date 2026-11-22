jest.mock('@librechat/api', () => ({ checkAccess: jest.fn() }));
jest.mock('~/models', () => ({ getAgent: jest.fn(), getRoleByName: jest.fn() }));
jest.mock('~/server/services/PermissionService', () => ({ checkPermission: jest.fn() }));
jest.mock('~/server/middleware/roles/capabilities', () => ({ hasCapability: jest.fn() }));

const { checkAccess } = require('@librechat/api');
const { PermissionBits, ResourceType } = require('librechat-data-provider');
const { checkPermission } = require('~/server/services/PermissionService');
const { hasCapability } = require('~/server/middleware/roles/capabilities');
const db = require('~/models');
const { createAgentAccessCheck } = require('./steer');

describe('saved Master Agent access', () => {
  const user = { id: 'user-1', role: 'USER' };
  const run = { agentId: 'agent_master', endpoint: 'agents' };
  beforeEach(() => {
    jest.resetAllMocks();
    checkAccess.mockResolvedValue(true);
    hasCapability.mockResolvedValue(false);
    db.getAgent.mockResolvedValue({ _id: 'master-resource' });
  });

  it('allows a normal user with role USE and Agent VIEW', async () => {
    checkPermission.mockResolvedValue(true);
    await expect(createAgentAccessCheck({ user })(run)).resolves.toBe(true);
    expect(checkPermission).toHaveBeenCalledWith({
      userId: user.id,
      role: user.role,
      resourceType: ResourceType.AGENT,
      resourceId: 'master-resource',
      requiredPermission: PermissionBits.VIEW,
    });
  });

  it('denies when VIEW is absent or revoked', async () => {
    checkPermission.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const authorize = createAgentAccessCheck({ user });
    await expect(authorize(run)).resolves.toBe(true);
    await expect(authorize(run)).resolves.toBe(false);
  });

  it('denies when the role lacks USE even if VIEW exists', async () => {
    checkAccess.mockResolvedValue(false);
    await expect(createAgentAccessCheck({ user })(run)).resolves.toBe(false);
    expect(checkPermission).not.toHaveBeenCalled();
  });

  it('allows an existing Agent management capability after the role gate', async () => {
    hasCapability.mockResolvedValue(true);
    await expect(createAgentAccessCheck({ user })(run)).resolves.toBe(true);
    expect(checkAccess).toHaveBeenCalled();
    expect(checkPermission).not.toHaveBeenCalled();
  });
});
