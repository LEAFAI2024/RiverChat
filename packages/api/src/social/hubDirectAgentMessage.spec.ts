import jwt from 'jsonwebtoken';
import { generateKeyPairSync } from 'node:crypto';
import type { AgentReceiveSource } from './agentReceiveSourceSchema';
import { createHubDirectAgentMessageFetcher } from './hubDirectAgentMessage';

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const privateKey = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const env = { SOCIAL_HUB_OIDC_PRIVATE_KEY: privateKey };
const pointer = {
  schemaVersion: 2,
  hubConversationId: 'conversation-1',
  hubMessageId: 'message-1',
  senderTenantId: 'tenant-1',
  recipientTenantId: 'tenant-1',
  senderProjectId: null,
  senderProjectScope: 'unscoped' as const,
  recipientProjectId: null,
  recipientProjectScope: 'unscoped' as const,
  senderPrincipalId: 'agent-a',
  recipientPrincipalId: 'agent-b',
};
const source: AgentReceiveSource = {
  schemaVersion: 1,
  messageId: 'message-1',
  recipientBinding: {
    messageId: 'message-1',
    tenantId: 'tenant-1',
    address: 'agent:agent-b',
    principalId: 'agent-b',
    principalType: 'agent',
    ownerUserId: null,
    projectId: null,
    projectScope: 'unscoped',
    organizationId: null,
    organizationScope: 'unscoped',
  },
  messageAuthorization: {
    schemaVersion: 1,
    messageId: 'message-1',
    authorizationPolicyVersion: 'policy-1',
    sender: {
      tenantId: 'tenant-1',
      address: 'agent:agent-a',
      principalId: 'agent-a',
      principalType: 'agent',
      subject: 'agent-a',
      ownerUserId: null,
      projectId: null,
      projectScope: 'unscoped',
      organizationId: null,
      organizationScope: 'unscoped',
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
  },
};
const binding = {
  agentDefinitionId: 'agent-b',
  agentInstanceId: 'agent-b',
  messageId: 'message-1',
  mode: 'direct' as const,
  organizationId: null,
  organizationScope: 'unscoped' as const,
  ownerUserId: null,
  principalId: 'agent-b',
  principalType: 'agent' as const,
  projectId: null,
  projectScope: 'unscoped' as const,
  recipient: 'agent:agent-b',
  socialAgentRevision: 1,
  tenantId: 'tenant-1',
  workloadId: 'riverchat-social-api',
};
const hubMessage = {
  schemaVersion: 2,
  id: 'message-1',
  topicId: 'conversation-1',
  sender: 'agent:agent-a',
  recipient: 'agent:agent-b',
  tenantId: 'tenant-1',
  projectId: null,
  senderTenantId: 'tenant-1',
  recipientTenantId: 'tenant-1',
  senderProjectId: null,
  senderProjectScope: 'unscoped',
  recipientProjectId: null,
  recipientProjectScope: 'unscoped',
  senderPrincipalId: 'agent-a',
  senderPrincipalType: 'agent',
  senderOwnerId: null,
  senderOrganizationId: null,
  senderOrganizationScope: 'unscoped',
  recipientPrincipalId: 'agent-b',
  recipientPrincipalType: 'agent',
  recipientOwnerId: null,
  recipientOrganizationId: null,
  recipientOrganizationScope: 'unscoped',
  kind: 'request',
  status: 'connector_persisted',
  body: 'Please summarize the deployment status.',
  createdAt: '2026-11-13T00:00:00.000Z',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

it('fetches body only after a source-bound ownerless Agent receive capability is authorized', async () => {
  const calls: Array<{ url: URL; init: RequestInit }> = [];
  const fetcher = createHubDirectAgentMessageFetcher({
    baseUrl: 'http://host.docker.internal:3157',
    timeoutMs: 1000,
    env,
    tenantId: 'tenant-1',
    workloadId: 'riverchat-social-api',
    resolveBinding: async () => binding,
    authorize: async () => binding,
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (url.pathname.endsWith('/agent-receive-source')) return json(source);
      if (url.pathname === '/v2/messages/message-1') return json({ message: hubMessage });
      return json({ error: 'unexpected route' }, 404);
    },
  });

  await expect(fetcher('agent-b', pointer)).resolves.toMatchObject({
    id: 'message-1',
    body: 'Please summarize the deployment status.',
    recipientPrincipalId: 'agent-b',
  });
  const sourceRequests = calls.filter(({ url }) => url.pathname.endsWith('/agent-receive-source'));
  const messageRequest = calls.find(({ url }) => url.pathname === '/v2/messages/message-1');
  expect(sourceRequests.length).toBeGreaterThan(0);
  expect(messageRequest?.url.searchParams.get('projectScope')).toBe('unscoped');
  const sourceClaims = jwt.verify(
    String((sourceRequests[0].init.headers as Record<string, string>).authorization).slice(7),
    publicKey,
    { algorithms: ['RS256'], issuer: 'urn:leaf:riverchat-social', audience: 'hub-reply-authority' },
  ) as jwt.JwtPayload;
  expect(sourceClaims).toMatchObject({
    sub: 'riverchat-social-authority',
    token_use: 'hub_reply_authority',
    scope: 'hub.message.agent_receive_source',
    message_id: 'message-1',
  });
  const receiveClaims = jwt.verify(
    String(
      messageRequest?.init.headers && new Headers(messageRequest.init.headers).get('authorization'),
    ).slice(7),
    publicKey,
    {
      algorithms: ['RS256'],
      issuer: 'urn:leaf:riverchat-social',
      audience: 'leaf-messenger-hub-agent-receive',
    },
  ) as jwt.JwtPayload;
  expect(receiveClaims).toMatchObject({
    sub: 'agent-b',
    token_use: 'hub_direct_agent_receive',
    scope: 'hub.message.fetch',
    hub_message_id: 'message-1',
    hub_agent_workload_id: 'riverchat-social-api',
  });
  expect(receiveClaims).not.toHaveProperty('hub_recipient_owner_id');
  expect(receiveClaims).not.toHaveProperty('hub_delegation_id');
});

it('reads the canonical receipt status by signed message ID without changing the durable fire envelope', async () => {
  const calls: Array<{ url: URL; init: RequestInit }> = [];
  const fetcher = createHubDirectAgentMessageFetcher({
    baseUrl: 'http://host.docker.internal:3157',
    timeoutMs: 1000,
    env,
    tenantId: 'tenant-1',
    workloadId: 'riverchat-social-api',
    resolveBinding: async () => binding,
    authorize: async () => binding,
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (url.pathname.endsWith('/agent-receive-source')) return json(source);
      if (url.pathname === '/v2/messages/message-1') return json({ message: hubMessage });
      return json({ error: 'unexpected route' }, 404);
    },
  });

  await expect(fetcher('agent-b', 'message-1')).resolves.toMatchObject({
    id: 'message-1',
    status: 'connector_persisted',
  });
  expect(calls.some(({ url }) => url.pathname.endsWith('/agent-receive-source'))).toBe(true);
  expect(calls.some(({ url }) => url.pathname === '/v2/messages/message-1')).toBe(true);
});

it('rejects a message-ID readback when the canonical sender differs from the authorized Hub source', async () => {
  const fetcher = createHubDirectAgentMessageFetcher({
    baseUrl: 'http://host.docker.internal:3157',
    timeoutMs: 1000,
    env,
    tenantId: 'tenant-1',
    workloadId: 'riverchat-social-api',
    resolveBinding: async () => binding,
    authorize: async () => binding,
    fetch: async (url) => {
      if (url.pathname.endsWith('/agent-receive-source')) return json(source);
      if (url.pathname === '/v2/messages/message-1')
        return json({ message: { ...hubMessage, senderPrincipalId: 'agent-c' } });
      return json({ error: 'unexpected route' }, 404);
    },
  });

  await expect(fetcher('agent-b', 'message-1')).rejects.toThrow(
    'HUB_DIRECT_AGENT_RECEIVE_UNAUTHORIZED',
  );
});

it('rejects a pointer addressed to another Agent without requesting Hub source', async () => {
  const fetch = jest.fn(async () => json(source));
  const read = createHubDirectAgentMessageFetcher({
    baseUrl: 'http://127.0.0.1:3157',
    timeoutMs: 1000,
    env,
    tenantId: 'tenant-1',
    workloadId: 'riverchat-social-api',
    resolveBinding: async () => binding,
    authorize: async () => binding,
    fetch,
  });
  await expect(read('agent-b', { ...pointer, recipientPrincipalId: 'agent-c' })).rejects.toThrow(
    'HUB_DIRECT_AGENT_RECEIVE_UNAUTHORIZED',
  );
  expect(fetch).not.toHaveBeenCalled();
});

it('rejects when current recipient authority changes after the Hub source was read', async () => {
  const read = createHubDirectAgentMessageFetcher({
    baseUrl: 'http://127.0.0.1:3157',
    timeoutMs: 1000,
    env,
    tenantId: 'tenant-1',
    workloadId: 'riverchat-social-api',
    resolveBinding: async () => binding,
    authorize: async () => ({ ...binding, socialAgentRevision: 2 }),
    fetch: async (url) =>
      url.pathname.endsWith('/agent-receive-source') ? json(source) : json({ message: hubMessage }),
  });
  await expect(read('agent-b', pointer)).rejects.toThrow('HUB_DIRECT_AGENT_RECEIVE_UNAUTHORIZED');
});
