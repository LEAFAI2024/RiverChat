import { createHash } from 'node:crypto';
import type { PrivateEmailSendReservation } from '@librechat/data-schemas';
import type { createPrivateEmailSendGrantService } from './sendGrant';
import type { PrivateEmailSendContent } from './sendApproval';
import type { RoundcubeSendOutcome } from './sendTransport';
import type { RoundcubeIdentity } from './identity';
import { createRoundcubeIdentityTransport } from './identityTransport';
import { createRoundcubeEmailSendTransport } from './sendTransport';
import { verifyRoundcubeIdentity } from './identity';
import { createRoundcubeCookieJar } from './cookie';
import { loginRoundcube } from './login';

type Send = (
  envelope: { from: string; recipients: string[] },
  mime: Buffer,
  dispatch: {
    reservation: Readonly<PrivateEmailSendReservation>;
    content: Readonly<
      Pick<PrivateEmailSendContent, 'from' | 'envelopeFrom' | 'envelopeRecipients'>
    >;
    beforeDispatch: () => Promise<void>;
  },
  signal?: AbortSignal,
) => Promise<RoundcubeSendOutcome>;
type Connection = {
  emailAddress: string;
  authMode: 'password' | 'oauth2';
  secret: string;
  identity: RoundcubeIdentity;
};

/** Compose a fresh isolated SMTP session with the same authenticated grant consumer as the bridge. */
export function createPrivateEmailSendProvider(deps: {
  baseUrl: string;
  fetch: (url: URL, init: RequestInit) => Promise<Response>;
  maxBodyBytes: number;
  maxCookieHeaderBytes: number;
  maxIdentityAttempts: number;
  grant: Pick<ReturnType<typeof createPrivateEmailSendGrantService>, 'issue'>;
}) {
  return async (connection: Connection, ...args: Parameters<Send>): ReturnType<Send> => {
    const [envelope, mime, dispatch, signal] = args;
    if (
      connection.authMode !== 'password' ||
      connection.emailAddress !== envelope.from ||
      envelope.from !== dispatch.content.from ||
      dispatch.content.envelopeFrom !== envelope.from
    )
      throw new Error('EMAIL_SEND_ACCESS_DENIED');
    const jar = createRoundcubeCookieJar(deps.baseUrl);
    const fetch = (url: URL, init: RequestInit) =>
      deps.fetch(url, {
        ...init,
        signal:
          signal && init.signal ? AbortSignal.any([signal, init.signal]) : (signal ?? init.signal),
      });
    const requestIdentity = createRoundcubeIdentityTransport({ ...deps, fetch });
    const verifyIdentity = () =>
      verifyRoundcubeIdentity(connection.identity, {
        ...jar,
        requestIdentity,
        maxAttempts: deps.maxIdentityAttempts,
      });
    const transport = createRoundcubeEmailSendTransport({
      ...deps,
      fetch,
      issueGrant: ({ reservation, mime: message, cookie, envelope: boundEnvelope }) =>
        deps.grant.issue(reservation, {
          mimeHash: createHash('sha256').update(message).digest('hex'),
          sessionHash: createHash('sha256').update(cookie).digest('hex'),
          envelopeHash: createHash('sha256')
            .update(JSON.stringify([boundEnvelope.from, boundEnvelope.recipients]))
            .digest('hex'),
        }),
    });
    try {
      await loginRoundcube(
        { username: connection.identity.username, secret: connection.secret },
        {
          ...deps,
          fetch,
          jar,
          verifyIdentity,
          signal,
        },
      );
      return await transport(
        { ...jar, verifyIdentity },
        envelope,
        Buffer.from(mime),
        dispatch,
        signal,
      );
    } finally {
      await jar.clearCookies();
    }
  };
}
