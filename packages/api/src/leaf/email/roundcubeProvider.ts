import type { RoundcubeReadSession } from './readTransport';
import type { PrivateEmailToolInput } from './input';
import type { RoundcubeIdentity } from './identity';
import { createRoundcubeIdentityTransport } from './identityTransport';
import { verifyRoundcubeIdentity } from './identity';
import { createRoundcubeCookieJar } from './cookie';
import { loginRoundcube } from './login';

type Connection = {
  emailAddress: string;
  authMode: 'password' | 'oauth2';
  secret: string;
  identity: RoundcubeIdentity;
};

type Dependencies = {
  baseUrl: string;
  fetch: (url: URL, init: RequestInit) => Promise<Response>;
  /** Must use only the configured Roundcube origin and enforce upstream size and time limits. */
  readSession: (
    session: RoundcubeReadSession,
    input: PrivateEmailToolInput,
  ) => Promise<{ value: unknown; setCookies: string[] }>;
  maxBodyBytes: number;
  maxCookieHeaderBytes: number;
  maxIdentityAttempts: number;
};

/** Creates a fresh isolated session per operation; the host must enforce account authorization. */
export function createRoundcubePrivateReadProvider(deps: Dependencies) {
  const requestIdentity = createRoundcubeIdentityTransport(deps);
  return async (connection: Connection, input: PrivateEmailToolInput): Promise<unknown> => {
    if (connection.authMode !== 'password') throw new Error('EMAIL_AUTH_MODE_UNSUPPORTED');
    const jar = createRoundcubeCookieJar(deps.baseUrl);
    try {
      const expected = connection.identity;
      const verifyIdentity = () =>
        verifyRoundcubeIdentity(expected, {
          ...jar,
          requestIdentity,
          maxAttempts: deps.maxIdentityAttempts,
        });
      await loginRoundcube(
        { username: expected.username, secret: connection.secret },
        { ...deps, jar, verifyIdentity },
      );
      const result = await deps.readSession({ ...jar, verifyIdentity }, input);
      jar.updateCookies(result.setCookies);
      await verifyIdentity();
      return result.value;
    } finally {
      await jar.clearCookies();
    }
  };
}
