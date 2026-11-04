import { createPrivateEmailCredentialVault } from './credential';

const owner = { tenantId: 'tenant', userId: 'owner', mailboxId: 'mailbox' };

it('seals credentials with a new nonce and opens them only for their owner', () => {
  const vault = createPrivateEmailCredentialVault(Buffer.alloc(32, 7));
  const first = vault.seal(owner, 'private-secret');
  const second = vault.seal(owner, 'private-secret');
  expect(first).not.toContain('private-secret');
  expect(first).not.toBe(second);
  expect(vault.open(owner, first)).toBe('private-secret');
});

it.each([
  { ...owner, tenantId: 'other' },
  { ...owner, userId: 'other' },
  { ...owner, mailboxId: 'other' },
])('does not open a credential under a different binding: %o', (other) => {
  const vault = createPrivateEmailCredentialVault(Buffer.alloc(32, 7));
  expect(() => vault.open(other, vault.seal(owner, 'secret'))).toThrow('EMAIL_CREDENTIAL_INVALID');
});

it('rejects altered ciphertext and keys without returning plaintext', () => {
  const vault = createPrivateEmailCredentialVault(Buffer.alloc(32, 7));
  const sealed = vault.seal(owner, 'secret');
  const parts = sealed.split('.');
  parts[3] = `${parts[3][0] === 'A' ? 'B' : 'A'}${parts[3].slice(1)}`;
  expect(() => vault.open(owner, parts.join('.'))).toThrow('EMAIL_CREDENTIAL_INVALID');
  expect(() => createPrivateEmailCredentialVault(Buffer.alloc(31))).toThrow(
    'EMAIL_CREDENTIAL_KEY_INVALID',
  );
  expect(() => createPrivateEmailCredentialVault(Buffer.alloc(32, 8)).open(owner, sealed)).toThrow(
    'EMAIL_CREDENTIAL_INVALID',
  );
});

it('rejects missing identities, malformed values, and empty secrets', () => {
  const vault = createPrivateEmailCredentialVault(Buffer.alloc(32, 7));
  expect(() => vault.seal({ ...owner, tenantId: '' }, 'secret')).toThrow(
    'EMAIL_CREDENTIAL_IDENTITY_INVALID',
  );
  expect(() => vault.seal(owner, '')).toThrow('EMAIL_CREDENTIAL_EMPTY');
  expect(() => vault.open(owner, 'not-an-encrypted-value')).toThrow('EMAIL_CREDENTIAL_INVALID');
});
