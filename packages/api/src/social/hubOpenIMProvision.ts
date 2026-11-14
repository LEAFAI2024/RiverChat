import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import { getHubOidcKey } from './oidc';

const ISSUER = 'urn:leaf:riverchat-social';
const AUDIENCE = 'leaf-messenger-hub-openim-user-provision';
const SUBJECT = 'riverchat-social-agent-provisioner';
const SCOPE = 'riverchat.openim.user.provision';
const TOKEN_USE = 'riverchat_openim_user_provision';
const PATH = '/api/social/v1/openim-user:ensure';
const TOKEN_TTL_SECONDS = 45;
type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const validText = (value: unknown, max = 255): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max && value.trim() === value;

function isPrivateHost(hostname: string): boolean {
  const value = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return (
    value === 'localhost' ||
    value.startsWith('127.') ||
    value === 'host.docker.internal' ||
    value === 'messenger-hub' ||
    value === 'leaf-hub' ||
    value === '::1' ||
    /^10\./.test(value) ||
    /^192\.168\./.test(value) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(value)
  );
}

/** Calls Hub's restricted OpenIM registration path. The admin credential remains in Hub. */
export function createHubOpenIMUserProvisionClient(input: {
  baseUrl: string;
  tenantId: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  fetch?: Fetch;
  now?: () => number;
}) {
  const base = new URL(input.baseUrl);
  if (
    !(base.protocol === 'https:' || (base.protocol === 'http:' && isPrivateHost(base.hostname))) ||
    base.username ||
    base.password ||
    base.pathname !== '/' ||
    base.search ||
    base.hash ||
    !validText(input.tenantId) ||
    !Number.isSafeInteger(input.timeoutMs) ||
    input.timeoutMs < 100 ||
    input.timeoutMs > 30_000
  ) {
    throw new Error('INVALID_HUB_OPENIM_PROVISION_CONFIG');
  }
  const endpoint = new URL(PATH, base);
  const fetchImpl = input.fetch ?? fetch;
  const now = input.now ?? Date.now;

  return async (agent: { tenantId: string; agentId: string; nickname: string }): Promise<void> => {
    if (
      agent.tenantId !== input.tenantId ||
      !validText(agent.agentId) ||
      !validText(agent.nickname, 128)
    )
      throw new Error('INVALID_HUB_OPENIM_PROVISION_SUBJECT');
    const key = getHubOidcKey(input.env);
    if (!key) throw new Error('HUB_OPENIM_PROVISION_SIGNING_UNAVAILABLE');
    const issuedAt = Math.floor(now() / 1000);
    const token = jwt.sign(
      {
        iat: issuedAt,
        tenant_id: agent.tenantId,
        agent_id: agent.agentId,
        token_use: TOKEN_USE,
        scope: SCOPE,
      },
      key.privateKey,
      {
        algorithm: 'RS256',
        audience: AUDIENCE,
        issuer: ISSUER,
        subject: SUBJECT,
        keyid: key.keyId,
        jwtid: randomUUID(),
        expiresIn: TOKEN_TTL_SECONDS,
      },
    );
    let response: Response;
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          schemaVersion: 1,
          tenantId: agent.tenantId,
          agentId: agent.agentId,
          nickname: agent.nickname,
        }),
        signal: AbortSignal.timeout(input.timeoutMs),
      });
    } catch {
      throw new Error('HUB_OPENIM_PROVISION_UNCONFIRMED');
    }
    if (!response.ok) throw new Error('HUB_OPENIM_PROVISION_REJECTED');
    let result: unknown;
    try {
      result = await response.json();
    } catch {
      throw new Error('HUB_OPENIM_PROVISION_UNCONFIRMED');
    }
    if (
      !result ||
      typeof result !== 'object' ||
      Array.isArray(result) ||
      (result as Record<string, unknown>).schemaVersion !== 1 ||
      (result as Record<string, unknown>).tenantId !== agent.tenantId ||
      (result as Record<string, unknown>).agentId !== agent.agentId ||
      (result as Record<string, unknown>).openIMUserId !== agent.agentId ||
      !['created', 'existing'].includes(String((result as Record<string, unknown>).status))
    )
      throw new Error('HUB_OPENIM_PROVISION_UNCONFIRMED');
  };
}
