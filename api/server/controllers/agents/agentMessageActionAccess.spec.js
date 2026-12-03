const { PermissionBits, ResourceType } = require('librechat-data-provider');
const { createAgentMessageActionAccess } = require('./agentMessageActionAccess');

const request = {
  user: { id: 'river-user-1', role: 'USER', provider: 'leaf' },
};
const input = { senderAgentId: 'agent_staff', tenantId: 'tenant-1' };
const readRole = jest.fn();

function createAccess(overrides = {}) {
  const deps = {
    checkUse: jest.fn(async () => true),
    getAgent: jest.fn(async () => ({
      _id: 'object-staff',
      id: 'agent_staff',
      tenantId: 'tenant-1',
    })),
    checkAgentView: jest.fn(async () => true),
    ...overrides,
  };
  return { authorize: createAgentMessageActionAccess(deps), deps };
}

describe('createAgentMessageActionAccess', () => {
  it('allows only a Leaf USER with current AGENTS.USE and sender VIEW in the verified tenant', async () => {
    const { authorize, deps } = createAccess();

    await expect(authorize(request, input, readRole)).resolves.toBe(true);
    expect(deps.checkUse).toHaveBeenCalledWith(request.user, readRole);
    expect(deps.getAgent).toHaveBeenCalledWith('agent_staff', 'tenant-1');
    expect(deps.checkAgentView).toHaveBeenCalledWith({
      user: request.user,
      agent: expect.objectContaining({ id: 'agent_staff', tenantId: 'tenant-1' }),
      requiredPermission: PermissionBits.VIEW,
      resourceType: ResourceType.AGENT,
    });
  });

  it('denies when AGENTS.USE is revoked and does not resolve the Agent', async () => {
    const { authorize, deps } = createAccess({ checkUse: jest.fn(async () => false) });

    await expect(authorize(request, input, readRole)).resolves.toBe(false);
    expect(deps.getAgent).not.toHaveBeenCalled();
    expect(deps.checkAgentView).not.toHaveBeenCalled();
  });

  it('denies a missing or cross-tenant Agent before checking VIEW', async () => {
    const { authorize, deps } = createAccess({
      getAgent: jest.fn(async () => ({
        _id: 'object-staff',
        id: 'agent_staff',
        tenantId: 'tenant-2',
      })),
    });

    await expect(authorize(request, input, readRole)).resolves.toBe(false);
    expect(deps.checkAgentView).not.toHaveBeenCalled();
    deps.getAgent.mockResolvedValue(null);
    await expect(authorize(request, input, readRole)).resolves.toBe(false);
  });

  it('denies revoked VIEW without substituting EDIT or capability bypass', async () => {
    const { authorize, deps } = createAccess({ checkAgentView: jest.fn(async () => false) });

    await expect(authorize(request, input, readRole)).resolves.toBe(false);
    expect(deps.checkAgentView).toHaveBeenCalledWith(
      expect.objectContaining({ requiredPermission: PermissionBits.VIEW }),
    );
  });

  it.each([
    [{ user: { ...request.user, provider: 'openai' } }, input],
    [request, { ...input, senderAgentId: ' agent_staff' }],
    [request, { ...input, tenantId: '' }],
  ])(
    'denies invalid principal or untrusted identity fields',
    async (candidateRequest, candidateInput) => {
      const { authorize, deps } = createAccess();

      await expect(authorize(candidateRequest, candidateInput, readRole)).resolves.toBe(false);
      expect(deps.checkUse).not.toHaveBeenCalled();
    },
  );

  it('rejects an unavailable permission dependency rather than allowing', () => {
    expect(() => createAgentMessageActionAccess({ checkUse: true })).toThrow(
      'AGENT_MESSAGE_ACTION_AUTHORITY_UNAVAILABLE',
    );
  });
});
