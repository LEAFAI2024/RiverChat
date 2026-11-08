import type { PrivateEmailActor, PrivateEmailReadResult, PrivateMailbox } from './private';
import type { PrivateEmailProviderInput } from './input';
import type { RoundcubeIdentity } from './identity';
import { createPrivateEmailCredentialVault } from './credential';
import { openPrivateEmailBundle } from './credentialBundle';
import { createPrivateEmailReader } from './private';

type Owner = { tenantId: string; userId: string };
type StoredCredential = {
  emailAddress: string;
  authMode: 'password' | 'oauth2';
  sealedCredential: string;
  revision: number;
};

type Dependencies = {
  vault: ReturnType<typeof createPrivateEmailCredentialVault>;
  findMailbox: (owner: Owner, mailboxId: string) => Promise<PrivateMailbox | null>;
  readCredential: (
    owner: Owner,
    mailboxId: string,
    revision: number,
  ) => Promise<StoredCredential | null>;
  isSessionValid: (actor: PrivateEmailActor) => Promise<boolean>;
  canReadEmail: (actor: PrivateEmailActor) => Promise<boolean>;
  isProjectAllowed: (actor: PrivateEmailActor) => Promise<boolean>;
  isPrivateContext: (actor: PrivateEmailActor) => Promise<boolean>;
  /** Provider must use authenticated TLS, constrain targets, and bound response size. */
  readProvider: (
    connection: {
      emailAddress: string;
      authMode: 'password';
      secret: string;
      identity: RoundcubeIdentity;
    },
    input: PrivateEmailProviderInput,
  ) => Promise<unknown>;
};

/** The host owns verified session context, tenant scoping, key lifecycle and provider safety. */
export function createPrivateEmailService(
  deps: Dependencies,
): (
  actor: PrivateEmailActor,
  mailboxId: string,
  input: PrivateEmailProviderInput,
) => Promise<PrivateEmailReadResult<unknown>> {
  return createPrivateEmailReader<PrivateEmailProviderInput, unknown>({
    isSessionValid: deps.isSessionValid,
    canReadEmail: deps.canReadEmail,
    isProjectAllowed: deps.isProjectAllowed,
    isPrivateContext: deps.isPrivateContext,
    findMailbox: (actor, mailboxId) =>
      deps.findMailbox({ tenantId: actor.tenantId, userId: actor.userId }, mailboxId),
    readMailbox: async (mailbox, input) => {
      const owner = { tenantId: mailbox.tenantId, userId: mailbox.ownerUserId };
      const credential = await deps.readCredential(owner, mailbox.id, mailbox.revision);
      if (!credential || credential.revision !== mailbox.revision) {
        throw new Error('EMAIL_CREDENTIAL_UNAVAILABLE');
      }
      if (!mailbox.emailAddress || credential.emailAddress !== mailbox.emailAddress) {
        throw new Error('EMAIL_CREDENTIAL_BINDING_INVALID');
      }
      if (credential.authMode !== 'password') throw new Error('EMAIL_AUTH_MODE_UNSUPPORTED');
      const bundle = openPrivateEmailBundle(
        deps.vault,
        { tenantId: owner.tenantId, userId: owner.userId, mailboxId: mailbox.id },
        credential.sealedCredential,
      );
      if (bundle.emailAddress !== credential.emailAddress) {
        throw new Error('EMAIL_CREDENTIAL_BINDING_INVALID');
      }
      return deps.readProvider(
        {
          emailAddress: credential.emailAddress,
          authMode: credential.authMode,
          secret: bundle.password,
          identity: bundle.identity,
        },
        input,
      );
    },
  });
}
