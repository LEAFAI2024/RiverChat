import jwt from 'jsonwebtoken';
import { generateKeyPairSync } from 'node:crypto';
import { AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1 } from '@librechat/data-schemas';
import type { AgentReceiveSource } from './agentReceiveSourceSchema';
import {
  canReceiveSocialForUser,
  findSingleSocialChatHead,
  createMasterChatReceiver,
  createMasterChatReceiveHost,
} from './masterReceive';
import { createHubDirectAgentMessageFetcher } from './hubDirectAgentMessage';
import { getAgentTriggerIdempotencyKey } from '../agents/triggers/envelope';
import { createSocialContinuation } from './continuation';
import { createSocialProofLoader } from './proof';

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
  schemaVersion: 2 as const,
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

it('loads a route only for the exact leased Hub source and canonical input', async () => {
  const signedSource = structuredClone(source);
  const auth = signedSource.messageAuthorization.sender.agentAuthorization;
  if (!auth || !('mode' in auth)) throw new Error('expected direct source');
  auth.executionId = 'rc-chat:response';
  const envelope = createSocialContinuation({
    tenantId: 'tenant-1',
    ownerUserId: 'owner',
    agentId: 'agent-b',
    conversationId: 'staff-chat',
    parentMessageId: 'parent',
    hubMessageId: 'message-1',
    createdAt: hubMessage.createdAt,
    body: hubMessage.body,
  });
  const deliveryKey = getAgentTriggerIdempotencyKey(envelope);
  const delivery = {
    deliveryKey,
    status: 'capability_leased',
    requiredWorkerCapability: AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1,
    claimToken: 'claim',
    leaseUntil: new Date(2000),
    envelope,
  };
  const route = {
    tenantId: 'tenant-1',
    ownerUserId: 'owner',
    state: 'accepted' as const,
    messageId: 'message-1',
    receiveParentMessageId: 'parent',
    route: {
      sourceConversationId: 'master-chat',
      senderAgentId: 'agent-a',
      targetConversationId: 'staff-chat',
      recipientAgentId: 'agent-b',
      leafSessionHash: 'a'.repeat(64),
    },
  };
  const findRoute = jest.fn(async () => route);
  const message = {
    ...hubMessage,
    senderProjectScope: 'unscoped' as const,
    recipientProjectScope: 'unscoped' as const,
    senderPrincipalType: 'agent' as const,
    recipientPrincipalType: 'agent' as const,
    senderOrganizationScope: 'unscoped' as const,
    recipientOrganizationScope: 'unscoped' as const,
  };
  const fetchMessage = jest.fn(async () => ({ message, source: signedSource }));
  const load = createSocialProofLoader({
    getDelivery: async () => delivery,
    fetchMessage,
    findRoute,
  });
  await expect(load('owner', deliveryKey)).resolves.toMatchObject({
    route,
    canonicalBody: hubMessage.body,
  });
  expect(findRoute).toHaveBeenCalledWith(
    {
      tenantId: 'tenant-1',
      senderAgentId: 'agent-a',
      recipientAgentId: 'agent-b',
      responseMessageId: 'response',
    },
    signedSource,
  );
  await expect(load('other', deliveryKey)).resolves.toBeNull();
  expect(fetchMessage).toHaveBeenCalledTimes(1);
});

it('uses a unique persisted chat head and refuses to guess between branches', () => {
  expect(findSingleSocialChatHead([])).toBeNull();
  expect(
    findSingleSocialChatHead([
      { messageId: 'a', parentMessageId: null },
      { messageId: 'b', parentMessageId: 'a' },
    ]),
  ).toBe('b');
  expect(() =>
    findSingleSocialChatHead([
      { messageId: 'a', parentMessageId: null },
      { messageId: 'b', parentMessageId: 'a' },
      { messageId: 'c', parentMessageId: 'a' },
    ]),
  ).toThrow('SOCIAL_CHAT_BUSY');
});

it('continues only the explicitly stamped branch when older history has other leaves', () => {
  const messages = [
    { messageId: 'root', parentMessageId: null },
    { messageId: 'old-branch-a', parentMessageId: 'root' },
    { messageId: 'old-branch-b', parentMessageId: 'root' },
    { messageId: 'visible-reply', parentMessageId: 'root' },
  ];

  expect(findSingleSocialChatHead(messages, 'visible-reply')).toBe('visible-reply');
  expect(() => findSingleSocialChatHead(messages)).toThrow('SOCIAL_CHAT_BUSY');
});

it('fails closed if the stamped branch is missing or branches again', () => {
  expect(() =>
    findSingleSocialChatHead([{ messageId: 'root', parentMessageId: null }], 'missing'),
  ).toThrow('SOCIAL_CHAT_BUSY');
  expect(() =>
    findSingleSocialChatHead(
      [
        { messageId: 'root', parentMessageId: null },
        { messageId: 'reply', parentMessageId: 'root' },
        { messageId: 'incoming-a', parentMessageId: 'reply' },
        { messageId: 'incoming-b', parentMessageId: 'reply' },
      ],
      'reply',
    ),
  ).toThrow('SOCIAL_CHAT_BUSY');
});

it('runs the user ban guard for background receipt and fails closed', async () => {
  await expect(canReceiveSocialForUser((_req, _res, next) => next(), 'owner')).resolves.toBe(true);
  await expect(
    canReceiveSocialForUser((_req, res) => {
      res.status(403).json({});
    }, 'owner'),
  ).resolves.toBe(false);
  await expect(
    canReceiveSocialForUser((_req, _res, next) => next(new Error('unavailable')), 'owner'),
  ).rejects.toThrow('unavailable');
});

it('only saves an accepted matching chat route after current authority succeeds', async () => {
  const signedSource = structuredClone(source);
  const authorization = signedSource.messageAuthorization.sender.agentAuthorization;
  if (!authorization || !('mode' in authorization)) throw new Error('expected direct source');
  authorization.executionId = 'rc-chat:response';
  const record = {
    tenantId: 'tenant-1',
    ownerUserId: 'owner',
    state: 'accepted' as const,
    messageId: 'message-1',
    route: {
      sourceConversationId: 'master',
      targetConversationId: 'staff',
      responseMessageId: 'response',
      senderAgentId: 'agent-a',
      recipientAgentId: 'agent-b',
      leafSessionHash: 'hash',
    },
  };
  const persist = jest.fn(async () => {});
  const authorize = jest.fn(async () => true);
  const findRoute = jest.fn(async () => record);
  const receive = createMasterChatReceiver({ findRoute, authorize, persist });
  const input = {
    tenantId: 'tenant-1',
    recipientAgentId: 'agent-b',
    source: signedSource,
    message: {
      ...hubMessage,
      senderProjectScope: 'unscoped' as const,
      recipientProjectScope: 'unscoped' as const,
      senderPrincipalType: 'agent' as const,
      recipientPrincipalType: 'agent' as const,
      senderOrganizationScope: 'unscoped' as const,
      recipientOrganizationScope: 'unscoped' as const,
    },
  };
  await expect(receive(input)).resolves.toEqual({ status: 'complete' });
  expect(persist).toHaveBeenCalledTimes(1);
  authorize.mockResolvedValueOnce(false);
  await expect(receive(input)).rejects.toThrow('SOCIAL_MASTER_RECEIVE_UNAUTHORIZED');
  findRoute.mockResolvedValueOnce({ ...record, messageId: 'other' });
  await expect(receive(input)).rejects.toThrow('SOCIAL_MASTER_RECEIVE_UNAUTHORIZED');
  expect(persist).toHaveBeenCalledTimes(1);
});

it('defers an rc-chat route until Hub acceptance is saved', async () => {
  const signedSource = structuredClone(source);
  const auth = signedSource.messageAuthorization.sender.agentAuthorization;
  if (!auth || !('mode' in auth)) throw new Error('expected direct source');
  auth.executionId = 'rc-chat:response';
  const persist = jest.fn(async () => {});
  const receive = createMasterChatReceiver({
    findRoute: async () => null,
    authorize: async () => true,
    persist,
  });
  const input = {
    tenantId: 'tenant-1',
    recipientAgentId: 'agent-b',
    source: signedSource,
    message: {
      ...hubMessage,
      senderProjectScope: 'unscoped' as const,
      recipientProjectScope: 'unscoped' as const,
      senderPrincipalType: 'agent' as const,
      recipientPrincipalType: 'agent' as const,
      senderOrganizationScope: 'unscoped' as const,
      recipientOrganizationScope: 'unscoped' as const,
    },
  };
  await expect(receive(input)).resolves.toEqual({ status: 'pending' });
  expect(persist).not.toHaveBeenCalled();
  auth.executionId = 'other';
  await expect(receive(input)).resolves.toEqual({ status: 'unhandled' });
});

it('defers a busy Staff chat and refuses a revoked owner before writing', async () => {
  const signedSource = structuredClone(source);
  const auth = signedSource.messageAuthorization.sender.agentAuthorization;
  if (!auth || !('mode' in auth)) throw new Error('expected direct source');
  auth.executionId = 'rc-chat:response';
  const record = {
    tenantId: 'tenant-1',
    ownerUserId: 'owner',
    state: 'accepted' as const,
    messageId: 'message-1',
    route: {
      sourceConversationId: 'master',
      targetConversationId: 'staff',
      responseMessageId: 'response',
      senderAgentId: 'agent-a',
      recipientAgentId: 'agent-b',
      leafSessionHash: 'hash',
    },
  };
  const write = jest.fn(async () => {});
  const getJob = jest.fn(
    async (): Promise<{ status: string } | undefined> => ({ status: 'running' }),
  );
  const notBanned = jest.fn(async () => true);
  const receive = createMasterChatReceiveHost({
    findRoute: async () => record,
    inScope: async (_userId, _tenantId, fn) => fn(),
    getConversation: async (_userId, id) => ({
      user: 'owner',
      tenantId: 'tenant-1',
      agent_id: id === 'master' ? 'agent-a' : 'agent-b',
    }),
    isActive: async () => true,
    notBanned,
    authorizeBinding: async () => true,
    getJob,
    write,
  });
  const input = {
    tenantId: 'tenant-1',
    recipientAgentId: 'agent-b',
    source: signedSource,
    message: {
      ...hubMessage,
      senderProjectScope: 'unscoped' as const,
      recipientProjectScope: 'unscoped' as const,
      senderPrincipalType: 'agent' as const,
      recipientPrincipalType: 'agent' as const,
      senderOrganizationScope: 'unscoped' as const,
      recipientOrganizationScope: 'unscoped' as const,
    },
  };
  await expect(receive(input)).resolves.toEqual({ status: 'pending' });
  expect(write).not.toHaveBeenCalled();
  getJob.mockResolvedValueOnce(undefined);
  await expect(receive(input)).resolves.toEqual({ status: 'complete' });
  expect(write).toHaveBeenCalledTimes(1);
  notBanned.mockResolvedValueOnce(false);
  await expect(receive(input)).rejects.toThrow('SOCIAL_MASTER_RECEIVE_UNAUTHORIZED');
  expect(write).toHaveBeenCalledTimes(1);
  getJob.mockRejectedValueOnce(new Error('temporary database failure'));
  await expect(receive(input)).rejects.toThrow('temporary database failure');
  expect(write).toHaveBeenCalledTimes(1);
});

it('fetches body only after a source-bound ownerless Agent receive capability is authorized', async () => {
  const calls: Array<{ url: URL; init: RequestInit }> = [];
  const onVerifiedSource = jest.fn();
  const fetcher = createHubDirectAgentMessageFetcher({
    baseUrl: 'http://host.docker.internal:3157',
    timeoutMs: 1000,
    env,
    tenantId: 'tenant-1',
    workloadId: 'riverchat-social-api',
    onVerifiedSource,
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
  expect(onVerifiedSource).toHaveBeenCalledTimes(1);
  expect(onVerifiedSource).toHaveBeenCalledWith(source);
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
  const onVerifiedSource = jest.fn();
  const fetcher = createHubDirectAgentMessageFetcher({
    baseUrl: 'http://host.docker.internal:3157',
    timeoutMs: 1000,
    env,
    tenantId: 'tenant-1',
    workloadId: 'riverchat-social-api',
    onVerifiedSource,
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
  expect(onVerifiedSource).not.toHaveBeenCalled();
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
