import { sealPrivateEmailBundle, openPrivateEmailBundle } from './credentialBundle';
import { createPrivateEmailCredentialVault } from './credential';

const owner = { tenantId: 'tenant', userId: 'owner', mailboxId: 'mailbox' };
const identity = {
  username: 'owner@example.test',
  storageHost: 'mail.example.test',
  storagePort: 993,
  storageSecurity: 'ssl' as const,
};

it('protects the provider identity together with the secret under the owner binding', () => {
  const vault = createPrivateEmailCredentialVault(Buffer.alloc(32, 7));
  const sealed = sealPrivateEmailBundle(
    vault,
    owner,
    'owner@example.test',
    'synthetic-secret',
    identity,
  );
  expect(sealed).not.toContain(identity.storageHost);
  expect(sealed).not.toContain('synthetic-secret');
  expect(openPrivateEmailBundle(vault, owner, sealed)).toEqual({
    emailAddress: 'owner@example.test',
    password: 'synthetic-secret',
    identity,
  });
  expect(() => openPrivateEmailBundle(vault, { ...owner, userId: 'other' }, sealed)).toThrow(
    'EMAIL_CREDENTIAL_INVALID',
  );
});

it('rejects malformed bundles and insecure provider identity', () => {
  const vault = createPrivateEmailCredentialVault(Buffer.alloc(32, 7));
  expect(() => openPrivateEmailBundle(vault, owner, vault.seal(owner, 'synthetic-secret'))).toThrow(
    'EMAIL_CREDENTIAL_BUNDLE_INVALID',
  );
  expect(() =>
    sealPrivateEmailBundle(vault, owner, 'owner@example.test', 'secret', {
      ...identity,
      storageSecurity: 'none',
    } as never),
  ).toThrow('EMAIL_CREDENTIAL_BUNDLE_INVALID');
});
