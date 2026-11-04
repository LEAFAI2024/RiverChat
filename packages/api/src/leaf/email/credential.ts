import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';

export type PrivateEmailCredentialOwner = {
  tenantId: string;
  userId: string;
  mailboxId: string;
};

const version = 'v1';

function associatedData(owner: PrivateEmailCredentialOwner): Buffer {
  if (!owner || typeof owner !== 'object') throw new Error('EMAIL_CREDENTIAL_IDENTITY_INVALID');
  const ids = [owner.tenantId, owner.userId, owner.mailboxId];
  if (ids.some((id) => typeof id !== 'string' || id.length === 0 || id.trim() !== id)) {
    throw new Error('EMAIL_CREDENTIAL_IDENTITY_INVALID');
  }
  return Buffer.from(JSON.stringify([version, ...ids]), 'utf8');
}

function decode(value: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('EMAIL_CREDENTIAL_INVALID');
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.toString('base64url') !== value) throw new Error('EMAIL_CREDENTIAL_INVALID');
  return bytes;
}

/** The caller supplies a stable secret key; credential values never contain identity metadata. */
export function createPrivateEmailCredentialVault(key: Buffer) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('EMAIL_CREDENTIAL_KEY_INVALID');
  const keyCopy = Buffer.from(key);

  return {
    seal(owner: PrivateEmailCredentialOwner, secret: string): string {
      if (typeof secret !== 'string' || secret.length === 0) {
        throw new Error('EMAIL_CREDENTIAL_EMPTY');
      }
      const aad = associatedData(owner);
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', keyCopy, nonce);
      cipher.setAAD(aad);
      const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
      return [
        version,
        nonce.toString('base64url'),
        cipher.getAuthTag().toString('base64url'),
        ciphertext.toString('base64url'),
      ].join('.');
    },

    open(owner: PrivateEmailCredentialOwner, sealed: string): string {
      const aad = associatedData(owner);
      if (typeof sealed !== 'string') throw new Error('EMAIL_CREDENTIAL_INVALID');
      const parts = sealed.split('.');
      if (parts.length !== 4 || parts[0] !== version) throw new Error('EMAIL_CREDENTIAL_INVALID');
      const nonce = decode(parts[1]);
      const tag = decode(parts[2]);
      const ciphertext = decode(parts[3]);
      if (nonce.length !== 12 || tag.length !== 16) throw new Error('EMAIL_CREDENTIAL_INVALID');
      try {
        const cipher = createDecipheriv('aes-256-gcm', keyCopy, nonce);
        cipher.setAAD(aad);
        cipher.setAuthTag(tag);
        return Buffer.concat([cipher.update(ciphertext), cipher.final()]).toString('utf8');
      } catch {
        throw new Error('EMAIL_CREDENTIAL_INVALID');
      }
    },
  };
}
