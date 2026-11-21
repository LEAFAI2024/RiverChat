import { z } from 'zod';
import type { MembershipVerifiedIdentity, VerifiedIdentity } from '../foundation/types';
import { FoundationError } from '../foundation/types';

export interface AuthorityLogin {
  identity: VerifiedIdentity;
  proof: string;
  expiresAt: string;
}

export interface AuthorityDevice {
  id: string;
  createdAt: string;
  lastAttemptAt: string;
  expiresAt: string;
  channel: 'web';
  deploymentId: string;
}

export interface LeafLoginAuthorityPort {
  authenticate(
    email: string,
    password: string,
    options: { requestId: string; previousProof?: string },
  ): Promise<AuthorityLogin>;
  verify(proof: string): Promise<MembershipVerifiedIdentity>;
  check(proof: string): Promise<{ leafUserId: string; expiresAt: string }>;
  logout(proof: string): Promise<void>;
  getPolicy(): Promise<{ maxDevices: number }>;
  setPolicy(maxDevices: number): Promise<{ maxDevices: number }>;
  listSessions(leafUserId: string): Promise<{ sessions: AuthorityDevice[] }>;
  revoke(leafUserId: string, id: string): Promise<void>;
  migrate(input: {
    existingLeafToken: string;
    expectedLeafUserId: string;
    sessionHash: string;
  }): Promise<AuthorityLogin>;
}

const membership = z
  .object({ groupId: z.string().min(1), name: z.string(), roles: z.array(z.string()) })
  .strict();
const identity = z
  .object({
    leafUserId: z.string().min(1),
    email: z.string().email(),
    name: z.string(),
    displayName: z.string().optional(),
    memberships: z.array(membership).optional(),
  })
  .strict();
const login = z
  .object({ identity, proof: z.string().regex(/^[a-f0-9]{64}$/), expiresAt: z.string().datetime() })
  .strict();
const policy = z.object({ maxDevices: z.number().int().min(1).max(20) }).strict();
const device = z
  .object({
    id: z.string().uuid(),
    createdAt: z.string().datetime(),
    lastAttemptAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
    channel: z.literal('web'),
    deploymentId: z.string().min(1),
  })
  .strict();

/** Calls only the configured server authority. The bearer key is never browser-visible. */
export class HttpLeafLoginAuthorityClient implements LeafLoginAuthorityPort {
  private readonly base: URL;
  constructor(
    private readonly options: { baseUrl: string; serviceKey: string; fetchImpl?: typeof fetch },
  ) {
    this.base = new URL(options.baseUrl);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(this.base.hostname);
    if (
      this.base.username ||
      this.base.password ||
      this.base.search ||
      this.base.hash ||
      !this.base.pathname.endsWith('/') ||
      (this.base.protocol !== 'https:' && !(loopback && this.base.protocol === 'http:')) ||
      options.serviceKey.length < 32 ||
      /\s/.test(options.serviceKey)
    )
      throw new FoundationError('INVALID_AUTHORITY_CONFIGURATION');
  }

  private async call<T>(
    path: string,
    body: object,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  ): Promise<T> {
    let response: Response;
    try {
      response = await (this.options.fetchImpl ?? fetch)(new URL('v1/' + path, this.base), {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(20000),
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.options.serviceKey}`,
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw new FoundationError('AUTHORITY_UNAVAILABLE');
    }
    let value: unknown;
    try {
      value = await response.json();
    } catch {
      throw new FoundationError('AUTHORITY_UNAVAILABLE');
    }
    if (!response.ok) {
      const failure = z.object({ error_code: z.string() }).safeParse(value);
      const allowed = [
        'AUTH_REAUTH_REQUIRED',
        'DEVICE_LIMIT_REACHED',
        'AUTHORITY_ROTATION_RECOVERY_REQUIRED',
        'INVALID_AUTHORITY_REQUEST',
        'AUTHORITY_FORBIDDEN',
        'LEAF_AUTHORIZATION_FAILED',
        'LEAF_PROFILE_REFRESH_DENIED',
        'LEAF_GROUP_REFRESH_DENIED',
        'LOGIN_IDENTITY_MISMATCH',
        'LOGIN_TRANSPORT_FAILED',
        'LOGIN_HTTP_FAILED',
      ];
      throw new FoundationError(
        failure.success && allowed.includes(failure.data.error_code)
          ? failure.data.error_code
          : 'AUTHORITY_UNAVAILABLE',
      );
    }
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new FoundationError('AUTHORITY_UNAVAILABLE');
    return parsed.data;
  }

  authenticate(
    email: string,
    password: string,
    options: { requestId: string; previousProof?: string },
  ): Promise<AuthorityLogin> {
    return this.call('authenticate', { email, password, ...options }, login);
  }

  verify(proof: string): Promise<MembershipVerifiedIdentity> {
    return this.call('verify', { proof }, identity.extend({ memberships: z.array(membership) }));
  }

  check(proof: string): Promise<{ leafUserId: string; expiresAt: string }> {
    return this.call(
      'check',
      { proof },
      z.object({ leafUserId: z.string().min(1), expiresAt: z.string().datetime() }).strict(),
    );
  }

  async logout(proof: string): Promise<void> {
    await this.call('logout', { proof }, z.object({ success: z.literal(true) }).strict());
  }

  getPolicy(): Promise<{ maxDevices: number }> {
    return this.call('policy/get', {}, policy);
  }

  setPolicy(maxDevices: number): Promise<{ maxDevices: number }> {
    return this.call('policy/set', { maxDevices }, policy);
  }

  listSessions(leafUserId: string): Promise<{ sessions: AuthorityDevice[] }> {
    return this.call(
      'sessions/list',
      { leafUserId },
      z.object({ sessions: z.array(device) }).strict(),
    );
  }

  async revoke(leafUserId: string, id: string): Promise<void> {
    await this.call(
      'sessions/revoke',
      { leafUserId, id },
      z.object({ success: z.literal(true) }).strict(),
    );
  }

  migrate(input: {
    existingLeafToken: string;
    expectedLeafUserId: string;
    sessionHash: string;
  }): Promise<AuthorityLogin> {
    return this.call('migrate', input, login);
  }
}
