import { randomBytes } from 'node:crypto';
import { createPrivateEmailCredentialVerifier } from './storageVerifier';
import { createPrivateEmailCredentialVault } from './credential';
import { sealPrivateEmailBundle } from './credentialBundle';

describe('private mailbox credential storage verifier', () => {
  const owner = { tenantId: 'tenant-a', userId: 'user-a', mailboxId: 'a'.repeat(24) };
  const identity = {
    username: 'owner@example.test',
    storageHost: 'mail.example.test',
    storagePort: 993,
    storageSecurity: 'ssl' as const,
  };

  it('fails closed when the deployment key is absent and rejects malformed configured keys', async () => {
    await expect(
      createPrivateEmailCredentialVerifier(undefined)(owner, owner.mailboxId, 'v1.a.b.c'),
    ).resolves.toBe(false);
    expect(() => createPrivateEmailCredentialVerifier('invalid')).toThrow(
      'EMAIL_CREDENTIAL_KEY_INVALID',
    );
  });

  it('verifies ciphertext against the tenant, owner and mailbox identity', async () => {
    const key = randomBytes(32);
    const encodedKey = key.toString('base64url');
    const vault = createPrivateEmailCredentialVault(key);
    const sealed = sealPrivateEmailBundle(
      vault,
      owner,
      'owner@example.test',
      'synthetic-password',
      identity,
    );
    const verify = createPrivateEmailCredentialVerifier(encodedKey);

    await expect(verify(owner, owner.mailboxId, sealed)).resolves.toBe(true);
    await expect(verify({ ...owner, userId: 'user-b' }, owner.mailboxId, sealed)).resolves.toBe(
      false,
    );
    await expect(verify(owner, 'b'.repeat(24), sealed)).resolves.toBe(false);
    await expect(verify(owner, owner.mailboxId, 'v1.invalid.invalid.invalid')).resolves.toBe(false);
  });
});
