import { z } from 'zod';
import type { RoundcubeIdentity } from './identity';
import type { PrivateEmailActor } from './private';
import { createPrivateEmailCredentialVault } from './credential';
import { sealPrivateEmailBundle } from './credentialBundle';

type Owner = { tenantId: string; userId: string };
type Dependencies = {
  vault: ReturnType<typeof createPrivateEmailCredentialVault>;
  maxPasswordBytes: number;
  isSessionValid: (actor: PrivateEmailActor) => Promise<boolean>;
  canConnect: (actor: PrivateEmailActor) => Promise<boolean>;
  mailboxAddressForOwner?: (owner: Owner) => string | undefined;
  /** Confirm credentials against a trusted, TLS-verified provider and matching mailbox identity. */
  verifyCredentials: (
    emailAddress: string,
    password: string,
    loginUsername?: string,
  ) => Promise<
    { ok: true; identity: RoundcubeIdentity } | { ok: false; code: 'EMAIL_CREDENTIAL_REJECTED' }
  >;
  newMailboxId: () => string;
  createMailbox: (
    owner: Owner,
    input: { id: string; emailAddress: string; authMode: 'password'; sealedCredential: string },
  ) => Promise<{ id: string }>;
};

const inputSchema = z
  .object({
    emailAddress: z.string().trim().email().max(320),
    password: z.string().min(1),
    authUsername: z.string().trim().min(1).max(1024).optional(),
  })
  .strict();

/** Actor and provider configuration must be verified by the host, never supplied by the model. */
export function createPrivateMailboxConnector(deps: Dependencies) {
  if (!Number.isSafeInteger(deps.maxPasswordBytes) || deps.maxPasswordBytes <= 0) {
    throw new Error('EMAIL_CONNECT_CONFIGURATION_INVALID');
  }
  return async (actor: PrivateEmailActor, input: unknown): Promise<{ id: string }> => {
    const parsed = inputSchema.safeParse(input);
    if (
      !parsed.success ||
      Buffer.byteLength(parsed.data.password, 'utf8') > deps.maxPasswordBytes
    ) {
      throw new Error('EMAIL_CONNECT_REQUEST_INVALID');
    }
    if (
      !actor ||
      actor.surface !== 'human' ||
      typeof actor.userId !== 'string' ||
      !actor.userId ||
      actor.userId.trim() !== actor.userId ||
      typeof actor.tenantId !== 'string' ||
      !actor.tenantId ||
      actor.tenantId.trim() !== actor.tenantId ||
      typeof actor.sessionId !== 'string' ||
      !actor.sessionId ||
      actor.sessionId.trim() !== actor.sessionId
    ) {
      throw new Error('EMAIL_ACCESS_DENIED');
    }
    const identity = { ...actor };
    const authorized = async () => {
      const [sessionValid, canConnect] = await Promise.all([
        deps.isSessionValid(identity),
        deps.canConnect(identity),
      ]);
      return sessionValid === true && canConnect === true;
    };
    if (!(await authorized())) throw new Error('EMAIL_ACCESS_DENIED');
    const emailAddress = parsed.data.emailAddress.toLowerCase();
    const expectedAddress = deps.mailboxAddressForOwner?.({
      tenantId: identity.tenantId,
      userId: identity.userId,
    });
    if (
      expectedAddress &&
      (emailAddress !== expectedAddress ||
        (parsed.data.authUsername !== undefined &&
          parsed.data.authUsername.toLowerCase() !== expectedAddress))
    ) {
      throw new Error('EMAIL_ACCESS_DENIED');
    }
    const verified = await deps.verifyCredentials(
      emailAddress,
      parsed.data.password,
      parsed.data.authUsername,
    );
    if (!verified.ok) throw new Error('EMAIL_CONNECT_VERIFICATION_FAILED');
    if (!(await authorized())) throw new Error('EMAIL_ACCESS_DENIED');
    const mailboxId = deps.newMailboxId();
    if (typeof mailboxId !== 'string' || !/^[a-f0-9]{24}$/.test(mailboxId)) {
      throw new Error('EMAIL_CONNECT_CONFIGURATION_INVALID');
    }
    const owner = { tenantId: identity.tenantId, userId: identity.userId };
    const sealedCredential = sealPrivateEmailBundle(
      deps.vault,
      { ...owner, mailboxId },
      emailAddress,
      parsed.data.password,
      verified.identity,
    );
    const mailbox = await deps.createMailbox(owner, {
      id: mailboxId,
      emailAddress,
      authMode: 'password',
      sealedCredential,
    });
    if (!mailbox || mailbox.id !== mailboxId) throw new Error('EMAIL_CONNECT_STORE_INVALID');
    return { id: mailboxId };
  };
}
