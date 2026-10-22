import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const AAD = Buffer.from('librechat:company-mailbox:credentials:v1');

export type CompanyMailboxCryptography = {
  encrypt: (plaintext: string) => string;
  decrypt: (ciphertext: string) => string;
};

export function createCompanyMailboxCryptography(keyHex: string): CompanyMailboxCryptography {
  if (!/^[\da-f]{64}$/i.test(keyHex)) {
    throw new Error('Company mailbox encryption key must be a 32-byte hex value');
  }
  const key = Buffer.from(keyHex, 'hex');

  function encrypt(plaintext: string): string {
    const nonce = randomBytes(12);
    const cipher = createCipheriv(ALGORITHM, key, nonce);
    cipher.setAAD(AAD);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return `v1:${nonce.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${encrypted.toString('hex')}`;
  }

  function decrypt(ciphertext: string): string {
    const [version, nonceHex, tagHex, dataHex, ...extra] = ciphertext.split(':');
    if (
      version !== 'v1' ||
      !/^[\da-f]{24}$/i.test(nonceHex ?? '') ||
      !/^[\da-f]{32}$/i.test(tagHex ?? '') ||
      !/^(?:[\da-f]{2})+$/i.test(dataHex ?? '') ||
      extra.length > 0
    ) {
      throw new Error('Invalid company mailbox credential envelope');
    }
    const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(nonceHex, 'hex'));
    decipher.setAAD(AAD);
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString(
      'utf8',
    );
  }

  return { encrypt, decrypt };
}
