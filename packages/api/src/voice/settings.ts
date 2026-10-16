import type { Pool } from 'pg';
import type { VoiceAdmissionQueryExecutor } from './admissions';
import { FoundationError } from '../leaf/foundation/types';

const groupIdPattern = /^[1-9]\d*$/;

function requireScope(tenantId: string, groupId?: string): void {
  if (!tenantId || tenantId !== tenantId.trim() || tenantId.length > 128) {
    throw new FoundationError('VOICE_TENANT_INVALID');
  }
  if (groupId !== undefined && !groupIdPattern.test(groupId)) {
    throw new FoundationError('VOICE_GROUP_ID_INVALID');
  }
}

/** Explicit administrative opt-in; missing rows are intentionally disabled. */
export class VoiceSettingsStore {
  constructor(private readonly pool: Pool) {}

  async bootstrap(): Promise<void> {
    await this.pool.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.voice_global_settings (
      tenant_id text PRIMARY KEY,
      enabled boolean NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
    )`);
    await this.pool.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.voice_group_settings (
      tenant_id text NOT NULL,
      group_id text NOT NULL,
      enabled boolean NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (tenant_id, group_id)
    )`);
  }

  async isEnabled(
    tenantId: string,
    groupId: string,
    queryExecutor: VoiceAdmissionQueryExecutor = this.pool,
  ): Promise<boolean> {
    requireScope(tenantId, groupId);
    const result = await queryExecutor.query<{ enabled: boolean }>(
      `SELECT
        EXISTS(SELECT 1 FROM leaf_foundation.voice_global_settings
          WHERE tenant_id=$1 AND enabled=true)
        AND EXISTS(SELECT 1 FROM leaf_foundation.voice_group_settings
          WHERE tenant_id=$1 AND group_id=$2 AND enabled=true) AS enabled`,
      [tenantId, groupId],
    );
    if (result.rows.length !== 1 || typeof result.rows[0].enabled !== 'boolean') {
      throw new FoundationError('VOICE_SETTINGS_UNAVAILABLE');
    }
    return result.rows[0].enabled;
  }

  async readGlobal(tenantId: string): Promise<boolean> {
    requireScope(tenantId);
    const result = await this.pool.query<{ enabled: boolean }>(
      `SELECT enabled FROM leaf_foundation.voice_global_settings WHERE tenant_id=$1`,
      [tenantId],
    );
    if (result.rows.length === 0) return false;
    if (result.rows.length !== 1 || typeof result.rows[0].enabled !== 'boolean')
      throw new FoundationError('VOICE_SETTINGS_UNAVAILABLE');
    return result.rows[0].enabled;
  }

  async readGroup(tenantId: string, groupId: string): Promise<boolean> {
    requireScope(tenantId, groupId);
    const result = await this.pool.query<{ enabled: boolean }>(
      `SELECT enabled FROM leaf_foundation.voice_group_settings
       WHERE tenant_id=$1 AND group_id=$2`,
      [tenantId, groupId],
    );
    if (result.rows.length === 0) return false;
    if (result.rows.length !== 1 || typeof result.rows[0].enabled !== 'boolean')
      throw new FoundationError('VOICE_SETTINGS_UNAVAILABLE');
    return result.rows[0].enabled;
  }

  async setGlobal(tenantId: string, enabled: boolean): Promise<void> {
    requireScope(tenantId);
    if (typeof enabled !== 'boolean') throw new FoundationError('VOICE_SETTING_INVALID');
    await this.pool.query(
      `INSERT INTO leaf_foundation.voice_global_settings(tenant_id,enabled)
       VALUES($1,$2)
       ON CONFLICT (tenant_id) DO UPDATE SET
         enabled=EXCLUDED.enabled,updated_at=clock_timestamp()`,
      [tenantId, enabled],
    );
  }

  async setGroup(tenantId: string, groupId: string, enabled: boolean): Promise<void> {
    requireScope(tenantId, groupId);
    if (typeof enabled !== 'boolean') throw new FoundationError('VOICE_SETTING_INVALID');
    await this.pool.query(
      `INSERT INTO leaf_foundation.voice_group_settings(tenant_id,group_id,enabled)
       VALUES($1,$2,$3)
       ON CONFLICT (tenant_id,group_id) DO UPDATE SET
         enabled=EXCLUDED.enabled,updated_at=clock_timestamp()`,
      [tenantId, groupId, enabled],
    );
  }
}
