import { z } from 'zod';
import type { MembershipVerifiedIdentity, VerifiedIdentity } from '../foundation/types';
import { FoundationError } from '../foundation/types';

const identifier = z
  .union([z.string().regex(/^[1-9]\d*$/), z.number().int().positive().max(Number.MAX_SAFE_INTEGER)])
  .transform(String);
const user = z.object({
  id_user: identifier,
  user_email: z.string().email(),
  user_name: z.string(),
  user_fullname: z.string(),
});
const login = user.extend({ session_token: z.string().min(1).max(4096) });
/** common.php get_user_array emits exact '' role_code when isset. */
const roleCode = z.string().regex(/^\S*$/);
const roles = z.union([z.record(z.array(roleCode)), z.array(z.never()).length(0)]);
const view = user.extend({ user_role_codes: roles });
const groups = z.object({
  group: z.array(z.object({ id_group: identifier, group_name: z.string().min(1) })),
});
const envelope = z.object({ status_code: z.union([z.number(), z.string()]) }).passthrough();
const denialCodes = {
  'user/login': 'LEAF_AUTHORIZATION_FAILED',
  'user/view': 'LEAF_PROFILE_REFRESH_DENIED',
  'user/group': 'LEAF_GROUP_REFRESH_DENIED',
} as const;

export interface LeafLoginResult extends VerifiedIdentity {
  sessionToken: string;
}

export interface LeafLoginOptions {
  baseUrl: string;
  getAppSecret: () => string | Promise<string>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** LEAF opaque tokens remain server-side; the returned identity is never browser-authoritative. */
export class LeafLoginClient {
  private readonly baseUrl: URL;

  constructor(private readonly options: LeafLoginOptions) {
    this.baseUrl = new URL(options.baseUrl);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(this.baseUrl.hostname);
    if (
      this.baseUrl.username ||
      this.baseUrl.password ||
      this.baseUrl.search ||
      this.baseUrl.hash ||
      (this.baseUrl.protocol !== 'https:' && !(loopback && this.baseUrl.protocol === 'http:')) ||
      !this.baseUrl.pathname.endsWith('/')
    ) {
      throw new FoundationError('INVALID_LOGIN_ENDPOINT');
    }
    if (
      options.timeoutMs !== undefined &&
      (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 30000)
    ) {
      throw new FoundationError('INVALID_LOGIN_TIMEOUT');
    }
  }

  private async post(
    path: 'user/login' | 'user/view' | 'user/group',
    fields: { [key: string]: string },
  ) {
    const appSecret = await this.options.getAppSecret();
    if (!appSecret || appSecret.trim() !== appSecret || /[\r\n]/.test(appSecret)) {
      throw new FoundationError('LOGIN_SECRET_UNAVAILABLE');
    }
    let response: Response;
    try {
      response = await (this.options.fetchImpl ?? fetch)(new URL(path, this.baseUrl), {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 15000),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ ...fields, app_secret: appSecret }),
      });
    } catch {
      throw new FoundationError('LOGIN_TRANSPORT_FAILED');
    }
    if (!response.ok) {
      throw new FoundationError('LOGIN_HTTP_FAILED');
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new FoundationError('INVALID_LOGIN_RESPONSE');
    }
    const parsed = envelope.safeParse(payload);
    if (!parsed.success) {
      throw new FoundationError('INVALID_LOGIN_RESPONSE');
    }
    if (parsed.data.status_code === 0 || parsed.data.status_code === '0') {
      // This is a fixed operation name, never a credential, token, URL or source payload.
      // Keep the denied stage observable so login and later identity checks are distinguishable.
      console.warn('[leaf-login-upstream-denial]', path);
      throw new FoundationError(denialCodes[path]);
    }
    if (parsed.data.status_code !== 1 && parsed.data.status_code !== '1') {
      throw new FoundationError('LEAF_REQUEST_REJECTED');
    }
    return parsed.data;
  }

  async authenticate(email: string, password: string): Promise<LeafLoginResult> {
    if (!z.string().email().safeParse(email).success || !password || password.length > 4096) {
      throw new FoundationError('INVALID_LOGIN_CREDENTIALS');
    }
    const result = login.safeParse(
      await this.post('user/login', {
        user_email: email,
        user_password: password,
      }),
    );
    if (!result.success) {
      throw new FoundationError('INVALID_LOGIN_RESPONSE');
    }
    const identity: VerifiedIdentity = {
      leafUserId: result.data.id_user,
      email: result.data.user_email,
      name: result.data.user_name,
      ...(result.data.user_fullname.trim() || result.data.user_name.trim()
        ? { displayName: result.data.user_fullname.trim() || result.data.user_name.trim() }
        : {}),
    };
    return { ...identity, sessionToken: result.data.session_token };
  }

  async verify(sessionToken: string, expectedUserId: string): Promise<MembershipVerifiedIdentity> {
    if (
      !sessionToken ||
      sessionToken.length > 4096 ||
      !identifier.safeParse(expectedUserId).success
    ) {
      throw new FoundationError('INVALID_LOGIN_SESSION');
    }
    const [profilePayload, groupPayload] = await Promise.all([
      this.post('user/view', { session_token: sessionToken }),
      this.post('user/group', { session_token: sessionToken }),
    ]);
    const profile = view.safeParse(profilePayload);
    const membership = groups.safeParse(groupPayload);
    if (!profile.success || !membership.success) {
      throw new FoundationError('INVALID_LOGIN_RESPONSE');
    }
    if (profile.data.id_user !== expectedUserId) {
      throw new FoundationError('LOGIN_IDENTITY_MISMATCH');
    }
    const seen = new Set<string>();
    const codes = profile.data.user_role_codes;
    const memberships = membership.data.group.map((group) => {
      if (seen.has(group.id_group)) {
        throw new FoundationError('AMBIGUOUS_LOGIN_MEMBERSHIP');
      }
      seen.add(group.id_group);
      const groupRoles = Array.isArray(codes) ? [] : codes[group.id_group];
      return {
        groupId: group.id_group,
        name: group.group_name,
        roles: !groupRoles || groupRoles.includes('') ? [] : groupRoles,
      };
    });
    return {
      leafUserId: profile.data.id_user,
      email: profile.data.user_email,
      name: profile.data.user_name,
      ...(profile.data.user_fullname.trim() || profile.data.user_name.trim()
        ? { displayName: profile.data.user_fullname.trim() || profile.data.user_name.trim() }
        : {}),
      memberships,
    };
  }
}
