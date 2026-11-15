import type { createPrivateDraftReadAuthority } from './draftReadAuthority';
import type { createPrivateEmailCredentialVault } from './credential';
import type { PrivateEmailActor, PrivateMailbox } from './private';
import { createRoundcubePrivateDraftSourceProvider } from './roundcubeProvider';
import { createRoundcubeDraftReadTransport } from './draftReadTransport';
import { createPrivateDraftSnapshotService } from './draftSnapshot';
import { openPrivateEmailBundle } from './credentialBundle';

type Issue = ReturnType<typeof createPrivateDraftReadAuthority>['issue'];
type Identity = Parameters<Issue>[1]['identity'];
type Owner = Pick<PrivateEmailActor, 'tenantId' | 'userId'>;

export function createPrivateEmailDraftSource(deps: {
  baseUrl: string;
  fetch: (url: URL, init: RequestInit) => Promise<Response>;
  maxBodyBytes: number;
  vault: ReturnType<typeof createPrivateEmailCredentialVault>;
  authorize: (actor: PrivateEmailActor, identity: Identity) => Promise<boolean>;
  findMailbox: (owner: Owner, id: string) => Promise<PrivateMailbox | null>;
  readCredential: (
    owner: Owner,
    id: string,
    revision: number,
  ) => Promise<{
    revision: number;
    emailAddress: string;
    authMode: 'password' | 'oauth2';
    sealedCredential: string;
  } | null>;
  issue: Issue;
}): ReturnType<typeof createPrivateDraftSnapshotService> {
  return createPrivateDraftSnapshotService({
    authorize: (actor, identity) => deps.authorize(actor, identity),
    readAuthorized: async (actor, identity) => {
      const authorize = () => deps.authorize(actor, identity);
      if (!(await authorize())) return null;
      const mailbox = await deps.findMailbox(actor, identity.mailboxId);
      if (
        !mailbox?.active ||
        mailbox.id !== identity.mailboxId ||
        mailbox.ownerUserId !== actor.userId ||
        mailbox.tenantId !== actor.tenantId ||
        mailbox.revision !== identity.mailboxRevision
      )
        return null;
      const credential = await deps.readCredential(actor, mailbox.id, mailbox.revision);
      if (
        !credential ||
        credential.authMode !== 'password' ||
        credential.revision !== mailbox.revision ||
        credential.emailAddress !== mailbox.emailAddress
      )
        return null;
      const bundle = openPrivateEmailBundle(
        deps.vault,
        {
          tenantId: actor.tenantId,
          userId: actor.userId,
          mailboxId: mailbox.id,
        },
        credential.sealedCredential,
      );
      if (bundle.emailAddress !== credential.emailAddress) return null;
      const roundcube = {
        baseUrl: deps.baseUrl,
        fetch: deps.fetch,
        maxBodyBytes: deps.maxBodyBytes,
        maxCookieHeaderBytes: 8192,
        maxIdentityAttempts: 3,
      };
      const read = createRoundcubeDraftReadTransport({
        ...roundcube,
        issueGrant: (input) => deps.issue(actor, input),
      });
      const provider = createRoundcubePrivateDraftSourceProvider({
        ...roundcube,
        authorize,
        readSession: (session) => read(session, identity),
      });
      const mime = await provider({
        emailAddress: bundle.emailAddress,
        authMode: 'password',
        secret: bundle.password,
        identity: bundle.identity,
      });
      return { mime, source: { ...identity, tenantId: actor.tenantId, ownerUserId: actor.userId } };
    },
  });
}
