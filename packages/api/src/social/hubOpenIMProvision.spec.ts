import jwt from 'jsonwebtoken';
import { generateKeyPairSync } from 'node:crypto';
import { createHubOpenIMUserProvisionClient } from './hubOpenIMProvision';

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const env = {
  SOCIAL_HUB_OIDC_PRIVATE_KEY: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
};
const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

it('sends one saved Agent identity to the Hub under a 45-second scoped workload token', async () => {
  let sentUrl: URL | undefined;
  let sentInit: RequestInit | undefined;
  const provision = createHubOpenIMUserProvisionClient({
    baseUrl: 'http://127.0.0.1:3157',
    tenantId: 'tenant-a',
    env,
    timeoutMs: 3000,
    now: () => 1_800_000_000_000,
    fetch: async (input, init) => {
      sentUrl = new URL(input.toString());
      sentInit = init;
      return response({
        schemaVersion: 1,
        tenantId: 'tenant-a',
        agentId: 'agent-a',
        openIMUserId: 'agent-a',
        status: 'created',
      });
    },
  });
  await expect(
    provision({ tenantId: 'tenant-a', agentId: 'agent-a', nickname: 'Agent A' }),
  ).resolves.toBeUndefined();
  expect(sentUrl?.href).toBe('http://127.0.0.1:3157/api/social/v1/openim-user:ensure');
  expect(sentInit?.method).toBe('POST');
  expect(JSON.parse(String(sentInit?.body))).toEqual({
    schemaVersion: 1,
    tenantId: 'tenant-a',
    agentId: 'agent-a',
    nickname: 'Agent A',
  });
  const token = String((sentInit?.headers as Record<string, string>).authorization).slice(7);
  expect(
    jwt.verify(token, publicKey, {
      algorithms: ['RS256'],
      issuer: 'urn:leaf:riverchat-social',
      audience: 'leaf-messenger-hub-openim-user-provision',
      clockTimestamp: 1_800_000_000,
    }),
  ).toMatchObject({
    sub: 'riverchat-social-agent-provisioner',
    scope: 'riverchat.openim.user.provision',
    token_use: 'riverchat_openim_user_provision',
    tenant_id: 'tenant-a',
    agent_id: 'agent-a',
    exp: 1_800_000_045,
  });
});

it('rejects tenant, identity, response mismatches, and non-private HTTP endpoints', async () => {
  expect(() =>
    createHubOpenIMUserProvisionClient({
      baseUrl: 'http://hub.example.com',
      tenantId: 'tenant-a',
      env,
      timeoutMs: 1000,
    }),
  ).toThrow('INVALID_HUB_OPENIM_PROVISION_CONFIG');
  const provision = createHubOpenIMUserProvisionClient({
    baseUrl: 'http://127.0.0.1:3157',
    tenantId: 'tenant-a',
    env,
    timeoutMs: 1000,
    fetch: async () =>
      response({
        schemaVersion: 1,
        tenantId: 'tenant-a',
        agentId: 'another-agent',
        openIMUserId: 'another-agent',
        status: 'existing',
      }),
  });
  await expect(
    provision({ tenantId: 'tenant-b', agentId: 'agent-a', nickname: 'Agent A' }),
  ).rejects.toThrow('INVALID_HUB_OPENIM_PROVISION_SUBJECT');
  await expect(
    provision({ tenantId: 'tenant-a', agentId: 'agent-a', nickname: 'Agent A' }),
  ).rejects.toThrow('HUB_OPENIM_PROVISION_UNCONFIRMED');
});

it('fails closed when the Hub rejects or cannot confirm registration', async () => {
  const rejected = createHubOpenIMUserProvisionClient({
    baseUrl: 'http://localhost:3157',
    tenantId: 'tenant-a',
    env,
    timeoutMs: 1000,
    fetch: async () => response({}, 409),
  });
  await expect(
    rejected({ tenantId: 'tenant-a', agentId: 'agent-a', nickname: 'Agent A' }),
  ).rejects.toThrow('HUB_OPENIM_PROVISION_REJECTED');
  const noKey = createHubOpenIMUserProvisionClient({
    baseUrl: 'http://localhost:3157',
    tenantId: 'tenant-a',
    env: {},
    timeoutMs: 1000,
    fetch: async () => response({}),
  });
  await expect(
    noKey({ tenantId: 'tenant-a', agentId: 'agent-a', nickname: 'Agent A' }),
  ).rejects.toThrow('HUB_OPENIM_PROVISION_SIGNING_UNAVAILABLE');
});
