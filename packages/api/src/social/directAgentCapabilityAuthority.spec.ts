import type { SocialPolicyRecord } from '@librechat/data-schemas';
import type { DirectAgentCapabilityRequest } from './directAgentCapabilityAuthorization';
import { createDirectAgentCapabilityAuthority } from './directAgentCapabilityAuthority';

const clearPolicy: SocialPolicyRecord = {
  tenantId: 'tenant-a',
  revision: 5,
  rules: [],
  updatedBy: 'admin',
  updatedAt: new Date(),
};

const request: DirectAgentCapabilityRequest = {
  schemaVersion: 1,
  requestId: 'request-1',
  capabilityId: 'rc.messaging.formal-message.submit',
  actor: {
    address: 'agent:agent-a',
    tenantId: 'tenant-a',
    subject: 'agent-a',
    sessionRefHash: null,
    principal: {
      id: 'agent-a',
      type: 'agent',
      ownerId: null,
      organizationId: null,
      organizationScope: 'unscoped',
    },
    agentAuthorization: {
      mode: 'direct',
      agentId: 'agent-a',
      definitionId: 'agent-a',
      agentRevision: 2,
      executionId: 'run-a-1',
      scope: 'send',
      projectScope: 'unscoped',
      projectId: null,
    },
  },
  operation: {
    action: 'message.create',
    stage: 'request',
    tenantId: 'tenant-a',
    projectId: null,
    projectScope: 'unscoped',
    recipient: {
      address: 'agent:agent-b',
      tenantId: 'tenant-a',
      principalId: 'agent-b',
      projectId: null,
      projectScope: 'unscoped',
    },
  },
};

function dependencies() {
  const principal = (agentId: string) => ({
    tenantId: 'tenant-a',
    definitionId: agentId,
    instanceId: agentId,
    ownerUserId: null,
    principalId: agentId,
    openIMUserId: agentId,
    revision: agentId === 'agent-a' ? 2 : 1,
    state: 'active' as const,
  });
  const address = (agentId: string) => ({
    status: 'found' as const,
    record: {
      tenantId: 'tenant-a',
      hubAddress: `agent:${agentId}`,
      openIMUserId: agentId,
      status: 'active' as const,
      createdBy: 'system:platform-agent',
    },
  });
  return {
    tenantId: 'tenant-a',
    getSavedAgent: jest.fn(async ({ agentId }: { tenantId: string; agentId: string }) => ({
      id: agentId,
      tenantId: 'tenant-a',
    })),
    principals: {
      getActivePlatform: jest.fn(async ({ agentId }: { tenantId: string; agentId: string }) =>
        principal(agentId),
      ),
    },
    addresses: {
      getUniqueActiveSocialHubAddressByAddress: jest.fn(
        async ({ hubAddress }: { tenantId: string; hubAddress: string }) =>
          address(hubAddress.slice('agent:'.length)),
      ),
    },
    getSocialPolicy: jest.fn(
      async (_tenantId: string): Promise<typeof clearPolicy | null> => clearPolicy,
    ),
  };
}

it('allows only an active same-tenant ownerless sender and recipient with current bindings', async () => {
  const deps = dependencies();
  const authorize = createDirectAgentCapabilityAuthority(deps);
  await expect(authorize(request)).resolves.toMatchObject({
    decision: 'allow',
    policyRevision: 'tenant-a:5',
    agentAuthorization: {
      agentId: 'agent-a',
      executionId: 'run-a-1',
      principalId: 'agent-a',
      tenantId: 'tenant-a',
      state: 'active',
    },
  });
  expect(deps.getSavedAgent).toHaveBeenCalledTimes(4);
});

it('uses the selected zero-deny default when no tenant policy has been created', async () => {
  const deps = dependencies();
  deps.getSocialPolicy.mockResolvedValue(null);
  await expect(createDirectAgentCapabilityAuthority(deps)(request)).resolves.toMatchObject({
    decision: 'allow',
    policyRevision: 'tenant-a:default-open',
  });
});

it('fails closed when reading policy storage fails', async () => {
  const deps = dependencies();
  deps.getSocialPolicy.mockRejectedValue(new Error('database unavailable'));
  await expect(createDirectAgentCapabilityAuthority(deps)(request)).rejects.toThrow(
    'database unavailable',
  );
});

it('denies stale sender revisions, wrong tenants, and explicit peer denies', async () => {
  const stale = dependencies();
  stale.principals.getActivePlatform.mockImplementation(async ({ agentId }) => ({
    tenantId: 'tenant-a',
    definitionId: agentId,
    instanceId: agentId,
    ownerUserId: null,
    principalId: agentId,
    openIMUserId: agentId,
    revision: 9,
    state: 'active',
  }));
  await expect(createDirectAgentCapabilityAuthority(stale)(request)).resolves.toBeNull();

  const wrongTenant = dependencies();
  await expect(
    createDirectAgentCapabilityAuthority(wrongTenant)({
      ...request,
      operation: {
        ...request.operation,
        recipient: { ...request.operation.recipient, tenantId: 'tenant-b' },
      },
    }),
  ).resolves.toBeNull();

  const denied = dependencies();
  const deniedPolicy: SocialPolicyRecord = {
    tenantId: 'tenant-a',
    revision: 6,
    rules: [
      {
        id: 'deny-agent-b',
        effect: 'deny',
        direction: 'outbound',
        subject: null,
        counterparty: { tenantId: 'tenant-a', kind: 'agent', id: 'agent-b' },
      },
    ],
    updatedBy: 'admin',
    updatedAt: new Date(),
  };
  denied.getSocialPolicy.mockResolvedValue(deniedPolicy);
  await expect(createDirectAgentCapabilityAuthority(denied)(request)).resolves.toBeNull();
});

it('fails closed for policy rules that require an unavailable Agent scope', async () => {
  const deps = dependencies();
  const scopedPolicy: SocialPolicyRecord = {
    tenantId: 'tenant-a',
    revision: 6,
    rules: [
      {
        id: 'project-deny',
        effect: 'deny',
        direction: 'outbound',
        subject: { kind: 'project', id: 'project-a' },
        counterparty: { tenantId: 'tenant-a', kind: 'tenant', id: 'tenant-a' },
      },
    ],
    updatedBy: 'admin',
    updatedAt: new Date(),
  };
  deps.getSocialPolicy.mockResolvedValue(scopedPolicy);
  await expect(createDirectAgentCapabilityAuthority(deps)(request)).resolves.toBeNull();
});
