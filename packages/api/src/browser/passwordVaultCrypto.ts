import { createCipheriv, hkdfSync, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';

export interface BrowserPasswordContext {
  tenantId: string;
  userId: string;
  credentialId: string;
  origin: string;
}

export interface BrowserPasswordVaultCryptography {
  encrypt: (plaintext: string, context: BrowserPasswordContext) => string;
}

export function createBrowserPasswordVaultCryptography(
  keyHex: string,
): BrowserPasswordVaultCryptography {
  if (!/^[\da-f]{64}$/i.test(keyHex)) {
    throw new Error('BROWSER_PASSWORD_KEY_INVALID');
  }
  const key = Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(keyHex, 'hex'),
      '',
      'leaf-browser-password-vault-v1/aes-256-gcm',
      32,
    ),
  );

  function encrypt(plaintext: string, context: BrowserPasswordContext): string {
    if (
      !context.tenantId ||
      !context.userId ||
      !context.credentialId ||
      !context.origin ||
      !plaintext
    ) {
      throw new Error('BROWSER_PASSWORD_ENCRYPTION_INPUT_INVALID');
    }
    const nonce = randomBytes(12);
    const cipher = createCipheriv(ALGORITHM, key, nonce);
    cipher.setAAD(
      Buffer.from(
        JSON.stringify([
          'leaf-browser-password-vault-v1',
          context.tenantId,
          context.userId,
          context.credentialId,
          context.origin,
        ]),
        'utf8',
      ),
    );
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return `v1:${nonce.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${encrypted.toString('hex')}`;
  }

  return { encrypt };
}
