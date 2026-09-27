import crypto from 'node:crypto';
import { FoundationError, requireString } from './contracts.mjs';

const ALGORITHM = 'aes-256-gcm';
const FORMAT = 'leaf-locker-v1';

function decodeKey(keyHex) {
  const value = requireString(keyHex, 'LEAF_TOKEN_LOCKER_KEY_HEX');
  if (!/^[0-9a-fA-F]{64}$/.test(value)) {
    throw new FoundationError('INVALID_LOCKER_KEY', 'LEAF_TOKEN_LOCKER_KEY_HEX must be 32 bytes of hex');
  }
  return Buffer.from(value, 'hex');
}

export function createLockerKeyFromRuntime(env = process.env) {
  return decodeKey(env.LEAF_TOKEN_LOCKER_KEY_HEX);
}

export function encryptToken(token, key) {
  requireString(token, 'session token');
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new FoundationError('INVALID_LOCKER_KEY', 'locker key must be 32 bytes');
  }
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key, nonce);
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [FORMAT, nonce.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join(':');
}

export function decryptToken(encryptedToken, key) {
  requireString(encryptedToken, 'encrypted session token');
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new FoundationError('INVALID_LOCKER_KEY', 'locker key must be 32 bytes');
  }
  const [format, nonceValue, tagValue, ciphertextValue] = encryptedToken.split(':');
  if (format !== FORMAT || !nonceValue || !tagValue || !ciphertextValue) {
    throw new FoundationError('INVALID_LOCKER_RECORD', 'encrypted session token format is invalid');
  }
  try {
    const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(nonceValue, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagValue, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertextValue, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    throw new FoundationError('TOKEN_DECRYPTION_FAILED', 'encrypted session token could not be decrypted');
  }
}

export class EncryptedTokenLocker {
  constructor({ key, keyVersion = 'leaf-locker-v1', now = () => new Date() }) {
    if (!Buffer.isBuffer(key) || key.length !== 32) {
      throw new FoundationError('INVALID_LOCKER_KEY', 'locker key must be 32 bytes');
    }
    this.key = key;
    this.keyVersion = requireString(keyVersion, 'keyVersion');
    this.now = now;
  }

  put(state, { tenantId, leafUserId, token, issuedAt, ttlMs }) {
    const issued = issuedAt instanceof Date ? issuedAt : new Date(issuedAt);
    const expiresAt = new Date(issued.getTime() + ttlMs);
    if (!Number.isFinite(ttlMs) || ttlMs <= 0 || Number.isNaN(expiresAt.getTime())) {
      throw new FoundationError('INVALID_SESSION_TTL', 'session ttl must be positive');
    }
    state.sessions[leafUserId] = {
      tenantId: requireString(tenantId, 'tenantId'),
      leafUserId: requireString(leafUserId, 'leafUserId'),
      encryptedSessionToken: encryptToken(token, this.key),
      tokenStatus: 'active',
      issuedAt: issued.toISOString(),
      expiresAt: expiresAt.toISOString(),
      lastValidatedAt: undefined,
      revokedAt: undefined,
      lockerKeyVersion: this.keyVersion,
    };
    return { ...state.sessions[leafUserId], encryptedSessionToken: undefined };
  }

  withToken(state, leafUserId, callback) {
    const session = state.sessions[leafUserId];
    if (!session || !session.encryptedSessionToken) {
      throw new FoundationError('SESSION_MISSING', 'LEAF session is not available');
    }
    const now = this.now();
    if (session.tokenStatus !== 'active') {
      throw new FoundationError('SESSION_NOT_ACTIVE', 'LEAF session is not active');
    }
    if (new Date(session.expiresAt) <= now) {
      session.tokenStatus = 'expired';
      session.revokedAt = now.toISOString();
      throw new FoundationError('TOKEN_EXPIRED', 'LEAF session has expired');
    }
    return callback(decryptToken(session.encryptedSessionToken, this.key));
  }

  invalidate(state, leafUserId, status = 'revoked') {
    const session = state.sessions[leafUserId];
    if (!session) {
      return;
    }
    session.encryptedSessionToken = undefined;
    session.tokenStatus = status;
    session.revokedAt = this.now().toISOString();
  }
}
