import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import type { WhatsAppConnectionState } from 'librechat-data-provider';
import type { Pool, PoolClient } from 'pg';
import type { WhatsAppBinding, WhatsAppOwner } from './types';
import { assertWhatsAppStorePath } from './connectionProcess';
import { FoundationError } from '../foundation/types';

export type ConnectionAuthorize = (client: PoolClient) => Promise<void>;

export interface ConnectionRecord {
  binding: WhatsAppBinding;
  registered: boolean;
  authenticated: boolean;
  state: WhatsAppConnectionState;
}

interface ConnectionRow {
  tenant_id: string;
  river_user_id: string;
  account_id: string;
  label: string;
  store_path: string;
  time_zone: string;
  registered: boolean;
  authenticated: boolean;
  desired_running: boolean;
  phase: WhatsAppConnectionState['phase'];
  lease_token: string | null;
  lease_active: boolean;
  qr_code: string | null;
  qr_expires_at: Date | null;
  last_connected_at: Date | null;
  error_code: string | null;
}

const columns = `*, lease_until > clock_timestamp() AS lease_active`;
export const connectionAuthorizationTimeoutMs = 10000;
const text = z
  .string()
  .min(1)
  .max(256)
  .refine((v) => v === v.trim() && !v.includes('\0'));
export const connectionCreateSchema = z
  .object({
    label: text,
    timeZone: text.refine((zone) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: zone });
        return true;
      } catch {
        return false;
      }
    }),
  })
  .strict();
const ownerSchema = z.object({ tenantId: text, riverUserId: text });

function scope(binding: WhatsAppBinding): string[] {
  if (
    !ownerSchema.safeParse(binding).success ||
    !z.string().uuid().safeParse(binding.accountId).success
  )
    throw new FoundationError('WHATSAPP_INVALID_OWNER');
  return [binding.tenantId, binding.riverUserId, binding.accountId];
}

function accountScope(binding: WhatsAppBinding): string[] {
  if (
    !ownerSchema.safeParse(binding).success ||
    !z.string().uuid().safeParse(binding.accountId).success
  )
    throw new FoundationError('WHATSAPP_INVALID_OWNER');
  return [binding.tenantId, binding.accountId];
}

function record(row: ConnectionRow): ConnectionRecord {
  let phase = row.phase;
  if (!row.lease_active && !['idle', 'stopped', 'expired', 'failed'].includes(phase))
    phase = 'stopped';
  if (!row.desired_running && row.lease_active) phase = 'stopping';
  const state: WhatsAppConnectionState = {
    accountId: row.account_id,
    desiredRunning: row.desired_running,
    phase,
    verifiedConnected:
      row.desired_running && row.lease_active === true && row.phase === 'connected',
  };
  if (
    row.lease_active &&
    row.phase === 'pairing' &&
    row.qr_code &&
    row.qr_expires_at &&
    row.qr_expires_at.getTime() > Date.now()
  ) {
    state.qrCode = row.qr_code;
    state.qrExpiresAt = row.qr_expires_at.toISOString();
  }
  if (row.last_connected_at) state.lastConnectedAt = row.last_connected_at.toISOString();
  if (row.error_code) state.errorCode = row.error_code;
  return {
    binding: {
      tenantId: row.tenant_id,
      riverUserId: row.river_user_id,
      accountId: row.account_id,
      label: row.label,
      storePath: row.store_path,
      timeZone: row.time_zone,
    },
    registered: row.registered,
    authenticated: row.authenticated,
    state,
  };
}

/** Separate additive registry. Never updates the existing accounts or source references. */
export class WhatsAppConnectionRegistry {
  private readonly discardedLeaseClients = new WeakSet<PoolClient>();

  constructor(
    private readonly pool: Pool,
    private readonly storeRoot: string,
    private readonly receiverPool: Pool,
  ) {
    if (!isAbsolute(storeRoot)) throw new FoundationError('WHATSAPP_CONNECTION_CONFIG_INVALID');
  }

  async bootstrap(client?: PoolClient): Promise<void> {
    await (client ?? this.pool).query(`CREATE SCHEMA IF NOT EXISTS leaf_whatsapp;
      CREATE TABLE IF NOT EXISTS leaf_whatsapp.connections (
        account_id uuid PRIMARY KEY, tenant_id text NOT NULL, river_user_id text NOT NULL,
        label text NOT NULL, store_path text NOT NULL UNIQUE, time_zone text NOT NULL,
        registered boolean NOT NULL, authenticated boolean NOT NULL DEFAULT false,
        desired_running boolean NOT NULL DEFAULT false,
        phase text NOT NULL DEFAULT 'idle' CHECK (phase IN ('idle','pairing','connected','reconnecting','stopped','expired','failed')),
        lease_token uuid, lease_until timestamptz, qr_code text, qr_expires_at timestamptz,
        last_connected_at timestamptz, error_code text,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp()
      )`);
  }

  private async write<T>(
    authorize: ConnectionAuthorize,
    run: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      await authorize(client);
      const result = await run(client);
      await authorize(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discard = true;
        throw new FoundationError('WHATSAPP_CONNECTION_ROLLBACK_FAILED');
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }

  private async authorizeOutsideLease(authorize: ConnectionAuthorize): Promise<void> {
    let client: PoolClient | undefined;
    let timedOut = false;
    let released = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const authorization = this.pool.connect().then(async (connected) => {
      client = connected;
      if (timedOut) {
        released = true;
        connected.release(true);
        return;
      }
      try {
        await authorize(connected);
      } finally {
        if (!released) {
          released = true;
          connected.release(timedOut);
        }
      }
    });
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        if (client && !released) {
          released = true;
          client.release(true);
        }
        reject(new FoundationError('WHATSAPP_CONNECTION_AUTHORIZATION_TIMEOUT'));
      }, connectionAuthorizationTimeoutMs);
    });
    try {
      await Promise.race([authorization, deadline]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async create(
    owner: WhatsAppOwner,
    input: z.infer<typeof connectionCreateSchema>,
    authorize: ConnectionAuthorize,
  ): Promise<ConnectionRecord> {
    if (!ownerSchema.safeParse(owner).success || !connectionCreateSchema.safeParse(input).success)
      throw new FoundationError('WHATSAPP_CONNECTION_INPUT_INVALID');
    const id = randomUUID();
    const binding = {
      ...owner,
      accountId: id,
      ...input,
      storePath: join(this.storeRoot, id),
    };
    assertWhatsAppStorePath(binding.storePath);
    return this.write(authorize, async (client) => {
      const inserted = await client.query<ConnectionRow>(
        `INSERT INTO leaf_whatsapp.connections
        (tenant_id,river_user_id,account_id,label,store_path,time_zone,registered)
        VALUES ($1,$2,$3,$4,$5,$6,true) RETURNING ${columns}`,
        [...scope(binding), binding.label, binding.storePath, binding.timeZone],
      );
      return record(inserted.rows[0]);
    });
  }

  async bindings(client?: PoolClient): Promise<WhatsAppBinding[]> {
    const rows = await (client ?? this.pool).query<ConnectionRow>(
      `SELECT ${columns} FROM leaf_whatsapp.connections WHERE registered=true`,
    );
    return rows.rows.map((row) => record(row).binding);
  }

  async preferredAccount(owner: WhatsAppOwner): Promise<string | undefined> {
    const result = await this.pool.query<{ account_id: string; last_connected_at: Date }>(
      `SELECT account_id,last_connected_at FROM leaf_whatsapp.connections
       WHERE tenant_id=$1 AND river_user_id=$2 AND registered=true
         AND last_connected_at IS NOT NULL
       ORDER BY last_connected_at DESC LIMIT 2`,
      [owner.tenantId, owner.riverUserId],
    );
    const [first, second] = result.rows;
    if (!first || second?.last_connected_at.getTime() === first.last_connected_at.getTime())
      return undefined;
    return first.account_id;
  }

  async get(binding: WhatsAppBinding, client?: PoolClient): Promise<ConnectionRecord | undefined> {
    const result = await (client ?? this.pool).query<ConnectionRow>(
      `SELECT ${columns} FROM leaf_whatsapp.connections
      WHERE tenant_id=$1 AND account_id=$2`,
      accountScope(binding),
    );
    return result.rows[0] ? record(result.rows[0]) : undefined;
  }

  async enable(
    binding: WhatsAppBinding,
    authorize: ConnectionAuthorize,
    allowCompanyLineHandover = false,
  ): Promise<ConnectionRecord> {
    return this.write(authorize, async (client) => {
      const result = await client.query<ConnectionRow>(
        `INSERT INTO leaf_whatsapp.connections
        (tenant_id,river_user_id,account_id,label,store_path,time_zone,registered,desired_running)
        VALUES ($1,$2,$3,$4,$5,$6,false,true)
        ON CONFLICT(account_id) DO UPDATE SET desired_running=true
        WHERE connections.tenant_id=EXCLUDED.tenant_id
          AND (connections.river_user_id=EXCLUDED.river_user_id OR $7::boolean)
          AND connections.store_path=EXCLUDED.store_path
        RETURNING ${columns}`,
        [
          ...scope(binding),
          binding.label,
          binding.storePath,
          binding.timeZone,
          allowCompanyLineHandover,
        ],
      );
      if (!result.rows[0]) throw new FoundationError('WHATSAPP_BINDING_CONFLICT');
      return record(result.rows[0]);
    });
  }

  async enableAuthenticated(binding: WhatsAppBinding, authorize: ConnectionAuthorize): Promise<ConnectionRecord> {
    return this.write(authorize, async (client) => {
      const result = await client.query<ConnectionRow>(
        `UPDATE leaf_whatsapp.connections SET desired_running=true,qr_code=NULL,qr_expires_at=NULL,error_code=NULL
        WHERE tenant_id=$1 AND account_id=$2 AND registered=true AND authenticated=true
        RETURNING ${columns}`,
        accountScope(binding),
      );
      if (!result.rows[0]) throw new FoundationError('WHATSAPP_CONNECTION_AUTH_REQUIRED');
      return record(result.rows[0]);
    });
  }

  async disable(binding: WhatsAppBinding, authorize: ConnectionAuthorize): Promise<void> {
    await this.write(authorize, async (client) => {
      await client.query(
        `UPDATE leaf_whatsapp.connections SET desired_running=false,qr_code=NULL,qr_expires_at=NULL
        WHERE tenant_id=$1 AND account_id=$2`,
        accountScope(binding),
      );
    });
  }

  async cancelPairing(binding: WhatsAppBinding, authorize: ConnectionAuthorize): Promise<void> {
    await this.write(authorize, async (client) => {
      const result = await client.query(
        `UPDATE leaf_whatsapp.connections
         SET desired_running=false,phase='stopped',qr_code=NULL,qr_expires_at=NULL,error_code=NULL
         WHERE tenant_id=$1 AND account_id=$2 AND desired_running=true
           AND authenticated=false AND phase='pairing'`,
        accountScope(binding),
      );
      if (result.rowCount !== 1)
        throw new FoundationError('WHATSAPP_CONNECTION_PAIRING_NOT_CANCELLABLE');
    });
  }

  async recoverable(): Promise<ConnectionRecord[]> {
    const result = await this.pool
      .query<ConnectionRow>(`SELECT ${columns} FROM leaf_whatsapp.connections
      WHERE desired_running=true AND authenticated=true
        AND (lease_until IS NULL OR lease_until <= clock_timestamp())`);
    return result.rows.map(record);
  }

  /** Held PostgreSQL advisory lock plus CLI's exclusive file lock guards multiworker ownership. */
  async claim(
    binding: WhatsAppBinding,
    authorize: ConnectionAuthorize,
  ): Promise<{ client: PoolClient; token: string }> {
    let client: PoolClient;
    try {
      client = await this.receiverPool.connect();
    } catch {
      throw new FoundationError('WHATSAPP_CONNECTION_RECEIVER_POOL_UNAVAILABLE');
    }
    const token = randomUUID();
    try {
      const locked = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked',
        [this.lockKey(binding)],
      );
      if (locked.rows[0]?.locked !== true) throw new FoundationError('WHATSAPP_CONNECTION_RUNNING');
      await this.authorizeOutsideLease(authorize);
      const result = await client.query(
        `UPDATE leaf_whatsapp.connections SET lease_token=$3,lease_until=clock_timestamp()+interval '15 seconds',
        phase=CASE WHEN authenticated THEN 'reconnecting' ELSE 'pairing' END,
        error_code=NULL,qr_code=NULL,qr_expires_at=NULL
        WHERE tenant_id=$1 AND account_id=$2 AND desired_running=true`,
        [...accountScope(binding), token],
      );
      if (result.rowCount !== 1) throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
      await this.authorizeOutsideLease(authorize);
      return { client, token };
    } catch (error) {
      client.release(true);
      throw error;
    }
  }

  async heartbeat(binding: WhatsAppBinding, token: string, client: PoolClient): Promise<boolean> {
    const result = await client.query(
      `UPDATE leaf_whatsapp.connections SET lease_until=clock_timestamp()+interval '15 seconds'
      WHERE tenant_id=$1 AND account_id=$2 AND lease_token=$3 AND desired_running=true`,
      [...accountScope(binding), token],
    );
    return result.rowCount === 1;
  }

  async observe(
    binding: WhatsAppBinding,
    token: string,
    client: PoolClient,
    phase: WhatsAppConnectionState['phase'],
    qr?: { code: string; expiresAt: Date },
  ): Promise<void> {
    const result = await client.query(
      `UPDATE leaf_whatsapp.connections SET phase=$4,qr_code=$5,qr_expires_at=$6,
        authenticated=CASE WHEN $4='connected' THEN true ELSE authenticated END,
        last_connected_at=CASE WHEN $4='connected' THEN clock_timestamp() ELSE last_connected_at END
      WHERE tenant_id=$1 AND account_id=$2 AND lease_token=$3 AND desired_running=true`,
      [...accountScope(binding), token, phase, qr ? qr.code : null, qr ? qr.expiresAt : null],
    );
    if (result.rowCount !== 1) throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
  }

  async authenticated(binding: WhatsAppBinding, token: string, client: PoolClient): Promise<void> {
    const result = await client.query(
      `UPDATE leaf_whatsapp.connections SET authenticated=true,
      phase='reconnecting',qr_code=NULL,qr_expires_at=NULL,last_connected_at=clock_timestamp()
      WHERE tenant_id=$1 AND account_id=$2 AND lease_token=$3 AND desired_running=true`,
      [...accountScope(binding), token],
    );
    if (result.rowCount !== 1) throw new FoundationError('WHATSAPP_CONNECTION_STOPPED');
  }

  async finish(
    binding: WhatsAppBinding,
    token: string,
    client: PoolClient,
    phase: 'stopped' | 'expired' | 'failed',
    errorCode?: string,
  ): Promise<void> {
    // The lease connection is deliberately disposable. Dropping its PostgreSQL
    // session releases the advisory lock even when an earlier receiver query is
    // still queued on that session. The token condition fences late writes.
    if (!this.discardedLeaseClients.has(client)) {
      this.discardedLeaseClients.add(client);
      client.release(true);
    }
    await this.pool.query(
      `UPDATE leaf_whatsapp.connections SET phase=$4,lease_token=NULL,lease_until=NULL,
      qr_code=NULL,qr_expires_at=NULL,error_code=$5,
      desired_running=CASE WHEN $4 IN ('expired','failed') THEN false ELSE desired_running END
      WHERE tenant_id=$1 AND account_id=$2 AND lease_token=$3`,
      [...accountScope(binding), token, phase, errorCode ?? null],
    );
  }

  private lockKey(binding: WhatsAppBinding): string {
    const path = process.platform === 'win32' ? binding.storePath.toLowerCase() : binding.storePath;
    return JSON.stringify(['leaf_whatsapp.receiver', path]);
  }
}
