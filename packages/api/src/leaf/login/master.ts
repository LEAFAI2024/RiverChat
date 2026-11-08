import { z } from 'zod';
import type { Pool } from 'pg';
import { FoundationError } from '../foundation/types';

const tenantIdSchema = z.string().trim().min(1).max(128);
const agentIdSchema = z.string().trim().min(1).max(256);

/** Only the deployment's verified tenant can select its Master Agent. */
export function matchesMasterTenant(configuredTenant: string, userTenant: unknown): boolean {
  const configured = tenantIdSchema.safeParse(configuredTenant);
  const user = tenantIdSchema.safeParse(userTenant);
  return (
    configured.success &&
    user.success &&
    configured.data === configuredTenant &&
    user.data === userTenant &&
    configured.data === user.data
  );
}

/** Deployment settings reference an existing native Agent; user chats remain independently bound. */
export class LeafMasterSettingsStore {
  constructor(private readonly pool: Pool) {}

  async bootstrap(): Promise<void> {
    await this.pool.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.master_settings (
      tenant_id text PRIMARY KEY,
      agent_id text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
    )`);
  }

  async read(tenantId: string): Promise<string | null> {
    if (!tenantIdSchema.safeParse(tenantId).success)
      throw new FoundationError('MASTER_SETTINGS_INVALID');
    const result = await this.pool.query<{ agent_id: string }>(
      'SELECT agent_id FROM leaf_foundation.master_settings WHERE tenant_id=$1',
      [tenantId],
    );
    if (result.rows.length === 0) return null;
    const agentId = agentIdSchema.safeParse(result.rows[0]?.agent_id);
    if (result.rows.length !== 1 || !agentId.success)
      throw new FoundationError('MASTER_SETTINGS_UNAVAILABLE');
    return agentId.data;
  }

  /** The caller must authorize the administrator and validate the Agent before saving. */
  async set(tenantId: string, agentId: string): Promise<void> {
    const tenant = tenantIdSchema.safeParse(tenantId);
    const agent = agentIdSchema.safeParse(agentId);
    if (!tenant.success || !agent.success || tenant.data !== tenantId || agent.data !== agentId)
      throw new FoundationError('MASTER_SETTINGS_INVALID');
    await this.pool.query(
      `INSERT INTO leaf_foundation.master_settings(tenant_id,agent_id) VALUES($1,$2)
       ON CONFLICT(tenant_id) DO UPDATE SET agent_id=EXCLUDED.agent_id,updated_at=clock_timestamp()`,
      [tenant.data, agent.data],
    );
  }
}
