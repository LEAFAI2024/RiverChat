jest.mock(
  'librechat-data-provider',
  () => ({
    PermissionBits: { VIEW: 1 },
    Permissions: { USE: 'USE' },
    PermissionTypes: { AGENTS: 'AGENTS' },
    ResourceType: { AGENT: 'agent' },
  }),
  { virtual: true },
);
const {
  PermissionBits,
  Permissions,
  PermissionTypes,
  ResourceType,
} = require('librechat-data-provider');
const { resolveProjectAssistantPermissions } = require('./projectAssistantPermissions');

const input = {
  tenantId: 'tenant-a',
  riverUserId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
  leafUserId: 'leaf-user-a',
  assistantId: 'assistant-a',
};

function setup({ view = false, use = false, userRole = 'USER', nativeUser = undefined } = {}) {
  const user = nativeUser === null ? null : nativeUser ?? { role: userRole };
  const role = {
    permissions: { [PermissionTypes.AGENTS]: { [Permissions.USE]: use } },
  };
  const deps = {
    getAgent: jest
      .fn()
      .mockResolvedValue({
        _id: 'agent-object-id',
        id: input.assistantId,
        tenantId: input.tenantId,
      }),
    findVerifiedLeafNativeUser: jest.fn().mockResolvedValue(user),
    getUserPrincipals: jest.fn().mockResolvedValue([{ principalType: 'user' }]),
    hasPermission: jest.fn().mockResolvedValue(view),
    getRoleByName: jest.fn().mockResolvedValue(role),
  };
  return { deps };
}

describe('resolveProjectAssistantPermissions', () => {
  it.each([
    [false, false, false],
    [false, true, false],
    [true, false, false],
    [true, true, true],
  ])('combines Agent VIEW=%s and role AGENTS.USE=%s independently', async (view, use, allowed) => {
    const { deps } = setup({ view, use });

    const result = await resolveProjectAssistantPermissions(input, deps);

    expect(result).toEqual({
      view,
      use,
      assistantAvailable: true,
      identityResolved: true,
    });
    expect(deps.hasPermission).toHaveBeenCalledWith(
      [{ principalType: 'user' }],
      ResourceType.AGENT,
      'agent-object-id',
      PermissionBits.VIEW,
    );
    expect(deps.getRoleByName).toHaveBeenCalledWith('USER');
    expect(deps.getUserPrincipals).toHaveBeenCalledWith({
      userId: input.riverUserId,
      role: 'USER',
      idOnTheSource: input.leafUserId,
    });
    expect(result.view && result.use).toBe(allowed);
  });

  it.each(['USER', 'ADMIN'])(
    'uses the target %s role permissions, not the operator role',
    async (userRole) => {
      const { deps } = setup({ use: true, userRole });

      const result = await resolveProjectAssistantPermissions(input, deps);

      expect(deps.findVerifiedLeafNativeUser).toHaveBeenCalledWith({
        tenantId: input.tenantId,
        riverUserId: input.riverUserId,
        leafUserId: input.leafUserId,
      });
      expect(deps.getRoleByName).toHaveBeenCalledWith(userRole);
      expect(result.use).toBe(true);
    },
  );

  it('fails closed when the verified native identity is missing or does not match', async () => {
    const { deps } = setup({ nativeUser: null });

    const result = await resolveProjectAssistantPermissions(input, deps);

    expect(result).toEqual({
      view: false,
      use: false,
      assistantAvailable: true,
      identityResolved: false,
    });
    expect(deps.findVerifiedLeafNativeUser).toHaveBeenCalledWith({
      tenantId: input.tenantId,
      riverUserId: input.riverUserId,
      leafUserId: input.leafUserId,
    });
    expect(deps.getUserPrincipals).not.toHaveBeenCalled();
    expect(deps.hasPermission).not.toHaveBeenCalled();
    expect(deps.getRoleByName).not.toHaveBeenCalled();
  });

  it('propagates ambiguous verified identity resolution without falling back to ACL checks', async () => {
    const { deps } = setup();
    deps.findVerifiedLeafNativeUser.mockRejectedValue(
      new Error('PROJECT_ASSISTANT_IDENTITY_AMBIGUOUS'),
    );

    await expect(resolveProjectAssistantPermissions(input, deps)).rejects.toThrow(
      'PROJECT_ASSISTANT_IDENTITY_AMBIGUOUS',
    );
    expect(deps.getUserPrincipals).not.toHaveBeenCalled();
    expect(deps.hasPermission).not.toHaveBeenCalled();
    expect(deps.getRoleByName).not.toHaveBeenCalled();
  });

  it('fails closed when the Agent is missing or belongs to another tenant', async () => {
    const { deps } = setup();
    deps.getAgent.mockResolvedValue({ _id: 'agent-object-id', tenantId: 'tenant-b' });

    const result = await resolveProjectAssistantPermissions(input, deps);

    expect(result).toEqual({
      view: false,
      use: false,
      assistantAvailable: false,
      identityResolved: false,
    });
    expect(deps.findVerifiedLeafNativeUser).not.toHaveBeenCalled();
    expect(deps.hasPermission).not.toHaveBeenCalled();
    expect(deps.getRoleByName).not.toHaveBeenCalled();
  });
});
