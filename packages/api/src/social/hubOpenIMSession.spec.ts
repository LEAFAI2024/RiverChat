import jwt from 'jsonwebtoken';
import { generateKeyPairSync } from 'node:crypto';
import { createHubOpenIMUserSessionClient } from './hubOpenIMSession';

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const env = {
  SOCIAL_HUB_OIDC_PRIVATE_KEY: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
};
const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const session = {
  schemaVersion: 1,
  tenantId: 'tenant-a',
  agentId: 'agent-b',
  userID: 'agent-b',
  token: 'short-lived-openim-token',
  expireTimeSeconds: 1800,
  apiAddr: 'http://127.0.0.1:18002',
  wsAddr: 'ws://127.0.0.1:18008',
};

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

it('requests a browser-only OpenIM session bound to one Agent using a scoped 45-second Hub token', async () => {
  let sentUrl: URL | undefined;
  let sentInit: RequestInit | undefined;
  const createSession = createHubOpenIMUserSessionClient({
    baseUrl: 'http://127.0.0.1:3157',
    tenantId: 'tenant-a',
    env,
    timeoutMs: 3000,
    now: () => 1_800_000_000_000,
    fetch: async (input, init) => {
      sentUrl = new URL(input.toString());
      sentInit = init;
      return response(session);
    },
  });
  await expect(createSession({ tenantId: 'tenant-a', agentId: 'agent-b' })).resolves.toEqual(
    session,
  );
  expect(sentUrl?.href).toBe('http://127.0.0.1:3157/api/social/v1/openim-user:session');
  expect(sentInit?.method).toBe('POST');
  expect(JSON.parse(String(sentInit?.body))).toEqual({
    schemaVersion: 1,
    tenantId: 'tenant-a',
    agentId: 'agent-b',
    platformID: 7,
  });
  const token = String((sentInit?.headers as Record<string, string>).authorization).slice(7);
  expect(
    jwt.verify(token, publicKey, {
      algorithms: ['RS256'],
      issuer: 'urn:leaf:riverchat-social',
      audience: 'leaf-messenger-hub-openim-user-session',
      clockTimestamp: 1_800_000_000,
    }),
  ).toMatchObject({
    sub: 'riverchat-social-agent-session',
    scope: 'riverchat.openim.user.session',
    token_use: 'riverchat_openim_user_session',
    tenant_id: 'tenant-a',
    agent_id: 'agent-b',
    exp: 1_800_000_045,
  });
});

it('rejects a session whose returned user identity or address does not match the requested Agent', async () => {
  const createSession = createHubOpenIMUserSessionClient({
    baseUrl: 'http://127.0.0.1:3157',
    tenantId: 'tenant-a',
    env,
    timeoutMs: 1000,
    fetch: async () => response({ ...session, userID: 'agent-a' }),
  });
  await expect(createSession({ tenantId: 'tenant-b', agentId: 'agent-b' })).rejects.toThrow(
    'INVALID_HUB_OPENIM_SESSION_SUBJECT',
  );
  await expect(createSession({ tenantId: 'tenant-a', agentId: 'agent-b' })).rejects.toThrow(
    'HUB_OPENIM_SESSION_UNCONFIRMED',
  );
  expect(() =>
    createHubOpenIMUserSessionClient({
      baseUrl: 'http://hub.example.test',
      tenantId: 'tenant-a',
      env,
      timeoutMs: 1000,
    }),
  ).toThrow('INVALID_HUB_OPENIM_SESSION_CONFIG');
});

it('requests browser platform 5 separately from the default receiver platform 7', async () => {
  const fetchImpl = jest.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
    response(session),
  );
  const createSession = createHubOpenIMUserSessionClient({
    baseUrl: 'http://127.0.0.1:3157',
    tenantId: 'tenant-a',
    env,
    timeoutMs: 3000,
    fetch: fetchImpl,
  });
  await createSession({ tenantId: 'tenant-a', agentId: 'agent-b', platformID: 5 });
  expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body)).platformID).toBe(5);
});
