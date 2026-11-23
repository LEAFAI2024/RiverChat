import { createDecipheriv, hkdfSync } from 'node:crypto';
import { createBrowserPasswordVaultCryptography } from './passwordVaultCrypto';

const keyHex = 'a'.repeat(64);
const context = {
  tenantId: 'tenant-test',
  userId: '111111111111111111111111',
  credentialId: 'credential-test',
  origin: 'https://lib.example.com',
};
const password = 'synthetic-password-for-test-only';

function decryptForTest(payload: string, scope: typeof context): string {
  const [, nonceHex, tagHex, ciphertextHex] = payload.split(':');
  const key = Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(keyHex, 'hex'),
      '',
      'leaf-browser-password-vault-v1/aes-256-gcm',
      32,
    ),
  );
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(nonceHex!, 'hex'));
  decipher.setAAD(
    Buffer.from(
      JSON.stringify([
        'leaf-browser-password-vault-v1',
        scope.tenantId,
        scope.userId,
        scope.credentialId,
        scope.origin,
      ]),
      'utf8',
    ),
  );
  decipher.setAuthTag(Buffer.from(tagHex!, 'hex'));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextHex!, 'hex')),
    decipher.final(),
  ]).toString('utf8');
}

describe('Browser password vault cryptography', () => {
  it('uses AES-GCM with unique nonces and authenticates tenant/user/credential/site context', () => {
    const cryptography = createBrowserPasswordVaultCryptography(keyHex);
    const first = cryptography.encrypt(password, context);
    const second = cryptography.encrypt(password, context);

    expect(first).toMatch(/^v1:[\da-f]{24}:[\da-f]{32}:[\da-f]+$/);
    expect(second).not.toBe(first);
    expect(decryptForTest(first, context)).toBe(password);
    expect(() => decryptForTest(first, { ...context, userId: '222222222222222222222222' })).toThrow();
    expect(() => decryptForTest(first, { ...context, origin: 'https://other.example.com' })).toThrow();
  });

  it('rejects malformed encryption keys and empty plaintext/context', () => {
    expect(() => createBrowserPasswordVaultCryptography('not-a-key')).toThrow(
      'BROWSER_PASSWORD_KEY_INVALID',
    );
    const cryptography = createBrowserPasswordVaultCryptography(keyHex);
    expect(() => cryptography.encrypt('', context)).toThrow(
      'BROWSER_PASSWORD_ENCRYPTION_INPUT_INVALID',
    );
    expect(() => cryptography.encrypt(password, { ...context, tenantId: '' })).toThrow(
      'BROWSER_PASSWORD_ENCRYPTION_INPUT_INVALID',
    );
  });
});
