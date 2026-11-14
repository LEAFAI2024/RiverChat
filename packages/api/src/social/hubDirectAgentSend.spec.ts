import jwt from 'jsonwebtoken';
import { generateKeyPairSync } from 'node:crypto';
import { createHubDirectAgentSender } from './hubDirectAgentSend';

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const privateKey = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const env = { SOCIAL_HUB_OIDC_PRIVATE_KEY: privateKey };
const request = {
  projectId: null,
  senderProjectScope: 'unscoped' as const,
  recipient: {
    tenantId: 'tenant-1',
    address: 'agent:agent-b',
    principalId: 'agent-b',
    projectId: null,
    projectScope: 'unscoped' as const,
  },
  kind: 'request',
  body: 'Please check this deployment.',
  idempotencyKey: 'message-a-b-1',
};
const evidence = {
  tenantId: 'tenant-1',
  hubAddress: 'agent:agent-a',
  principalId: 'agent-a',
  agentInstanceId: 'agent-a',
  agentDefinitionId: 'agent-a',
  agentRevision: 3,
  executionId: 'persisted-assistant-message-id',
  recipient: request.recipient,
};

it('sends with the current ownerless Agent execution and validates Hub acceptance', async () => {
  let token = '';
  let sentUrl: URL | undefined;
  const send = createHubDirectAgentSender({
    baseUrl: 'http://host.docker.internal:3157',
    tenantId: 'tenant-1',
    timeoutMs: 1000,
    env,
    workloadId: 'riverchat-social-api',
    loadAuthorizedEvidence: async () => evidence,
    fetch: async (url, init) => {
      sentUrl = url;
      token = new Headers(init.headers).get('authorization') ?? '';
      return new Response(
        JSON.stringify({
          message: {
            id: 'hub-message-1',
            schemaVersion: 2,
            recipient: 'agent:agent-b',
            recipientTenantId: 'tenant-1',
            recipientPrincipalId: 'agent-b',
            recipientProjectId: null,
            recipientProjectScope: 'unscoped',
            projectId: null,
            senderProjectScope: 'unscoped',
            kind: 'request',
            body: request.body,
          },
        }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      );
    },
  });

  await expect(send(request)).resolves.toEqual({ status: 'accepted', messageId: 'hub-message-1' });
  expect(sentUrl?.href).toBe('http://host.docker.internal:3157/v2/messages');
  const claims = jwt.verify(token.slice(7), publicKey, {
    algorithms: ['RS256'],
    issuer: 'urn:leaf:riverchat-social',
    audience: 'leaf-messenger-hub-agent-send',
  }) as jwt.JwtPayload;
  expect(claims).toMatchObject({
    sub: 'agent-a',
    token_use: 'hub_direct_agent_send',
    hub_agent_execution_id: 'persisted-assistant-message-id',
    social_agent_instance_id: 'agent-a',
  });
  expect(claims).not.toHaveProperty('hub_owner_id');
  expect(claims).not.toHaveProperty('hub_delegation_id');
});

it('does not claim Hub accepted a message when the response is ambiguous', async () => {
  const send = createHubDirectAgentSender({
    baseUrl: 'http://127.0.0.1:3157',
    tenantId: 'tenant-1',
    timeoutMs: 1000,
    env,
    workloadId: 'riverchat-social-api',
    loadAuthorizedEvidence: async () => evidence,
    fetch: async () => new Response(null, { status: 201 }),
  });
  await expect(send(request)).resolves.toMatchObject({ status: 'unknown_delivery' });
});
