import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { FoundationError } from '../leaf/foundation/types';
import { createFencedEngineClient } from './fencing';
import { createEngineClient } from './client';

function encryptionKey(): Buffer {
  const raw = process.env.CREDS_KEY;
  if (!raw || !/^[0-9a-fA-F]{64}$/.test(raw))
    throw new FoundationError('VOICE_SECRET_ENCRYPTION_UNAVAILABLE');
  return Buffer.from(raw, 'hex');
}

function seal(secret: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), nonce);
  const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return `gcm1:${nonce.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${encrypted.toString('hex')}`;
}

function unseal(value: string): string {
  const parts = value.split(':');
  if (
    parts.length !== 4 ||
    parts[0] !== 'gcm1' ||
    !/^[0-9a-f]{24}$/.test(parts[1]) ||
    !/^[0-9a-f]{32}$/.test(parts[2]) ||
    !/^[0-9a-f]+$/.test(parts[3])
  )
    throw new FoundationError('VOICE_SECRET_INVALID');
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(parts[1], 'hex'));
  decipher.setAuthTag(Buffer.from(parts[2], 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(parts[3], 'hex')), decipher.final()]).toString(
    'utf8',
  );
}

export class VoiceCredentialsStore {
  constructor(
    private readonly pool: Pool,
    private readonly timeoutMs: number,
  ) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000)
      throw new FoundationError('VOICE_ENGINE_TIMEOUT_INVALID');
  }

  async bootstrap(): Promise<void> {
    await this.pool.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.voice_engine_credentials (
      tenant_id text PRIMARY KEY,
      base_url text NOT NULL,
      sealed_key text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
    )`);
  }

  async save(tenantId: string, baseUrl: string, serviceKey: string): Promise<void> {
    if (!tenantId || !baseUrl || !serviceKey)
      throw new FoundationError('VOICE_ENGINE_CONFIGURATION_MISSING_OR_INVALID');
    try {
      createEngineClient({ baseUrl, serviceKey, timeoutMs: this.timeoutMs });
    } catch {
      throw new FoundationError('VOICE_ADMIN_REQUEST_INVALID');
    }
    const sealedKey = seal(serviceKey);
    await this.pool.query(
      `INSERT INTO leaf_foundation.voice_engine_credentials(tenant_id,base_url,sealed_key)
       VALUES($1,$2,$3) ON CONFLICT(tenant_id) DO UPDATE SET
       base_url=EXCLUDED.base_url,sealed_key=EXCLUDED.sealed_key,updated_at=clock_timestamp()`,
      [tenantId, baseUrl, sealedKey],
    );
  }

  async read(tenantId: string): Promise<{ baseUrl: string; serviceKey: string } | null> {
    if (!tenantId) throw new FoundationError('VOICE_TENANT_INVALID');
    const result = await this.pool.query<{ base_url: string; sealed_key: string }>(
      `SELECT base_url,sealed_key FROM leaf_foundation.voice_engine_credentials WHERE tenant_id=$1`,
      [tenantId],
    );
    if (result.rows.length === 0) return null;
    if (result.rows.length !== 1) throw new FoundationError('VOICE_ENGINE_CONFIGURATION_INVALID');
    const { base_url: baseUrl, sealed_key: sealedKey } = result.rows[0];
    const serviceKey = unseal(sealedKey);
    createEngineClient({ baseUrl, serviceKey, timeoutMs: this.timeoutMs });
    return { baseUrl, serviceKey };
  }

  async client(tenantId: string): Promise<ReturnType<typeof createEngineClient>> {
    const config = await this.read(tenantId);
    if (!config) throw new FoundationError('VOICE_ENGINE_CONFIGURATION_MISSING_OR_INVALID');
    return createEngineClient({ ...config, timeoutMs: this.timeoutMs });
  }

  async fencedClient(tenantId: string): Promise<ReturnType<typeof createFencedEngineClient>> {
    const config = await this.read(tenantId);
    if (!config) throw new FoundationError('VOICE_ENGINE_CONFIGURATION_MISSING_OR_INVALID');
    return createFencedEngineClient({ ...config, timeoutMs: this.timeoutMs });
  }

  async publicState(
    tenantId: string,
  ): Promise<{ configured: boolean; baseUrl?: string; keyPreview?: string }> {
    const config = await this.read(tenantId);
    if (!config) return { configured: false };
    return { configured: true, baseUrl: config.baseUrl, keyPreview: 'Configured' };
  }
}
