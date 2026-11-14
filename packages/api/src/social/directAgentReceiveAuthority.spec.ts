import type { AgentReceiveBinding } from './agentReceiveAuthorization';
import type { AgentReceiveSource } from './agentReceiveSourceSchema';
import { createDirectAgentReceiveAuthority } from './directAgentReceiveAuthority';

const selector: Extract<AgentReceiveBinding, { mode: 'direct' }> = {
  agentDefinitionId: 'definition-b',
  agentInstanceId: 'agent-b',
  messageId: 'message-1',
  mode: 'direct',
  organizationId: null,
  organizationScope: 'unscoped',
  ownerUserId: null,
  principalId: 'hub_agent_b',
  principalType: 'agent',
  projectId: null,
  projectScope: 'unscoped',
  recipient: 'agent:im_agent_b',
  socialAgentRevision: 4,
  tenantId: 'tenant',
  workloadId: 'worker-b',
};

const source: AgentReceiveSource = {
  schemaVersion: 1,
  messageId: selector.messageId,
  recipientBinding: {
    messageId: selector.messageId,
    tenantId: selector.tenantId,
    address: selector.recipient,
    principalId: selector.principalId,
    principalType: 'agent',
    ownerUserId: null,
    projectId: null,
    projectScope: 'unscoped',
    organizationId: null,
    organizationScope: 'unscoped',
  },
  messageAuthorization: {
    schemaVersion: 1,
    messageId: selector.messageId,
    authorizationPolicyVersion: 'v1',
    sender: {
      tenantId: selector.tenantId,
      address: 'agent:im_agent_a',
      principalId: 'hub_agent_a',
      principalType: 'agent',
      subject: 'hub_agent_a',
      ownerUserId: null,
      projectId: null,
      projectScope: 'unscoped',
      organizationId: null,
      organizationScope: 'unscoped',
      agentAuthorization: {
        mode: 'direct',
        agentId: 'agent-a',
        definitionId: 'definition-a',
        agentRevision: 2,
        executionId: 'run-a-1',
        scope: 'send',
        projectScope: 'unscoped',
        projectId: null,
      },
    },
  },
};

const principal = (agentId: 'a' | 'b') => ({
  tenantId: selector.tenantId,
  definitionId: agentId === 'a' ? 'definition-a' : 'definition-b',
  instanceId: agentId === 'a' ? 'agent-a' : 'agent-b',
  ownerUserId: null,
  principalId: `hub_agent_${agentId}`,
  openIMUserId: `im_agent_${agentId}`,
  revision: agentId === 'a' ? 2 : 4,
  state: 'active' as const,
});

const address = (agentId: 'a' | 'b') => ({
  status: 'found' as const,
  record: {
    tenantId: selector.tenantId,
    hubAddress: `agent:im_agent_${agentId}`,
    openIMUserId: `im_agent_${agentId}`,
    status: 'active' as const,
    createdBy: 'platform',
  },
});

function createAuthority(
  overrides: {
    senderActive?: boolean;
    recipientActive?: boolean;
    workloadAllowed?: boolean;
    peerAllowed?: boolean;
  } = {},
) {
  return createDirectAgentReceiveAuthority({
    getPrincipal: async ({ principalId }) => {
      const found = principal(principalId === 'hub_agent_a' ? 'a' : 'b');
      return principalId === found.principalId &&
        (principalId === 'hub_agent_a'
          ? overrides.senderActive !== false
          : overrides.recipientActive !== false)
        ? found
        : null;
    },
    getSavedAgent: async ({ tenantId, agentId }) =>
      tenantId === selector.tenantId && ['agent-a', 'agent-b'].includes(agentId)
        ? { id: agentId, tenantId }
        : null,
    getAddressByName: async ({ hubAddress }) => address(hubAddress.endsWith('_a') ? 'a' : 'b'),
    getAddressByOpenIM: async ({ openIMUserId }) =>
      address(openIMUserId.endsWith('_a') ? 'a' : 'b'),
    authorizeWorkload: async () => overrides.workloadAllowed !== false,
    authorizePeer: async () => overrides.peerAllowed !== false,
  });
}

it('allows only an active same-tenant Agent pair with exact addresses and receiver workload', async () => {
  await expect(createAuthority()(selector, source)).resolves.toEqual(selector);
  await expect(createAuthority({ senderActive: false })(selector, source)).resolves.toBeNull();
  await expect(createAuthority({ recipientActive: false })(selector, source)).resolves.toBeNull();
  await expect(createAuthority({ workloadAllowed: false })(selector, source)).resolves.toBeNull();
  await expect(createAuthority({ peerAllowed: false })(selector, source)).resolves.toBeNull();
  await expect(
    createDirectAgentReceiveAuthority({
      getPrincipal: async ({ principalId }) => principal(principalId === 'hub_agent_a' ? 'a' : 'b'),
      getSavedAgent: async () => null,
      getAddressByName: async ({ hubAddress }) => address(hubAddress.endsWith('_a') ? 'a' : 'b'),
      getAddressByOpenIM: async ({ openIMUserId }) =>
        address(openIMUserId.endsWith('_a') ? 'a' : 'b'),
      authorizeWorkload: async () => true,
      authorizePeer: async () => true,
    })(selector, source),
  ).resolves.toBeNull();
  await expect(
    createAuthority()(selector, {
      ...source,
      recipientBinding: { ...source.recipientBinding, tenantId: 'other-tenant' },
    }),
  ).resolves.toBeNull();
});
