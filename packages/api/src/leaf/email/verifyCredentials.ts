import type { RoundcubeIdentity } from './identity';
import { createRoundcubeIdentityTransport } from './identityTransport';
import { createRoundcubeCookieJar } from './cookie';
import { readRoundcubeIdentity } from './identity';
import { loginRoundcube } from './login';

type Dependencies = {
  baseUrl: string;
  fetch: (url: URL, init: RequestInit) => Promise<Response>;
  maxBodyBytes: number;
  maxCookieHeaderBytes: number;
  maxIdentityAttempts: number;
};

export type RoundcubeCredentialVerification =
  | { ok: true; identity: RoundcubeIdentity }
  | { ok: false; code: 'EMAIL_CREDENTIAL_REJECTED' };

/** Verify a password and provider identity before either is saved to the mailbox. */
export function createRoundcubeCredentialVerifier(
  deps: Dependencies,
): (
  emailAddress: string,
  password: string,
  loginUsername?: string,
) => Promise<RoundcubeCredentialVerification> {
  const requestIdentity = createRoundcubeIdentityTransport(deps);
  return async (
    emailAddress: string,
    password: string,
    loginUsername = emailAddress,
  ): Promise<RoundcubeCredentialVerification> => {
    const jar = createRoundcubeCookieJar(deps.baseUrl);
    let identity: RoundcubeIdentity | undefined;
    if (
      typeof loginUsername !== 'string' ||
      loginUsername.length === 0 ||
      loginUsername.length > 1024 ||
      loginUsername.trim() !== loginUsername ||
      [...loginUsername].some((char) => {
        const code = char.codePointAt(0);
        return code === undefined || code < 32 || code === 127;
      })
    ) {
      throw new Error('EMAIL_LOGIN_USERNAME_INVALID');
    }
    try {
      await loginRoundcube(
        { username: loginUsername, secret: password },
        {
          ...deps,
          jar,
          verifyIdentity: async () => {
            const actual = await readRoundcubeIdentity({
              ...jar,
              requestIdentity,
              maxAttempts: deps.maxIdentityAttempts,
            });
            if (actual.username.toLowerCase() !== loginUsername.toLowerCase()) {
              throw new Error('EMAIL_IDENTITY_MISMATCH');
            }
            identity = actual;
          },
        },
      );
      if (!identity) throw new Error('EMAIL_IDENTITY_UNAVAILABLE');
      return { ok: true as const, identity };
    } catch (error) {
      if (error instanceof Error && error.message === 'EMAIL_LOGIN_REJECTED') {
        return { ok: false as const, code: 'EMAIL_CREDENTIAL_REJECTED' as const };
      }
      throw error;
    } finally {
      await jar.clearCookies();
    }
  };
}
