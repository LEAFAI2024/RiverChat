import { createPrivateEmailCredentialVault } from './credential';
import { openPrivateEmailBundle } from './credentialBundle';

/**
 * Builds the data-store verifier from the deployment secret. Missing configuration disables
 * mailbox writes; a malformed configured key is an installation error and fails fast.
 */
export type PrivateEmailCredentialVerifier = (
  owner: { tenantId: string; userId: string },
  mailboxId: string,
  value: string,
) => Promise<boolean>;

export function createPrivateEmailCredentialVerifier(
  encodedKey: string | undefined,
): PrivateEmailCredentialVerifier {
  if (encodedKey === undefined || encodedKey === '') {
    return async (): Promise<boolean> => false;
  }
  const vault = createPrivateEmailCredentialVault(decodePrivateEmailCredentialKey(encodedKey));
  return async (
    owner: { tenantId: string; userId: string },
    mailboxId: string,
    value: string,
  ): Promise<boolean> => {
    try {
      openPrivateEmailBundle(vault, { ...owner, mailboxId }, value);
      return true;
    } catch {
      return false;
    }
  };
}

export function decodePrivateEmailCredentialKey(encodedKey: string): Buffer {
  if (typeof encodedKey !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(encodedKey)) {
    throw new Error('EMAIL_CREDENTIAL_KEY_INVALID');
  }
  const key = Buffer.from(encodedKey, 'base64url');
  if (key.length !== 32 || key.toString('base64url') !== encodedKey) {
    throw new Error('EMAIL_CREDENTIAL_KEY_INVALID');
  }
  return key;
}
