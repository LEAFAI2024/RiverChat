import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import type {
  WhatsAppConnectionRecovery,
  WhatsAppConnectionState,
  WhatsAppOfflineSyncPreview,
} from 'librechat-data-provider';
import type { Pool, PoolClient } from 'pg';
import type { WhatsAppBinding, WhatsAppOwner } from './types';
import { assertWhatsAppStorePath } from './connectionProcess';
import { FoundationError } from '../foundation/types';

export type ConnectionAuthorize = (client: PoolClient) => Promise<void>;
export type WhatsAppCapturePhase = 'idle' | 'capturing' | 'draining' | 'drained' | 'failed';

export interface WhatsAppCaptureStatus {
  phase: WhatsAppCapturePhase;
  sourceCursor?: number;
  completedAt?: string;
  errorCode?: string;
}

export interface ConnectionRecord {
  binding: WhatsAppBinding;
  registered: boolean;
  authenticated: boolean;
  state: WhatsAppConnectionState & { capture?: WhatsAppCaptureStatus };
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
  recovery_state: unknown;
  capture_phase: WhatsAppCapturePhase;
  capture_source_cursor: string | null;
  capture_completed_at: Date | null;
  capture_error_code: string | null;
}

export type ConnectionRecoveryUpdate =
  | { type: 'gap_detected'; at: string }
  | { type: 'reconnected'; at: string; replayCompleted: boolean }
  | { type: 'replay_announced'; preview: WhatsAppOfflineSyncPreview }
  | { type: 'replay_received'; count: number; at: string }
  | {
      type: 'archive_captured';
      captured: number;
      reconciled: number;
      sourceCursor: number;
      at: string;
    }
  | { type: 'capture_failed'; errorCode: string };

const recoveryStatus = z.enum([
  'gap_detected',
  'replay_pending',
  'replay_announced',
  'replay_received',
  'archive_captured',
  'capture_failed',
]);
const recoverySchema = z
  .object({
    status: recoveryStatus,
    coverage: z.literal('unverified'),
    disconnectedAt: z.string().datetime(),
    reconnectedAt: z.string().datetime().optional(),
    offlineSyncPreview: z
      .object({
        total: z.number().int().nonnegative().safe(),
        messages: z.number().int().nonnegative().safe(),
        receipts: z.number().int().nonnegative().safe(),
        notifications: z.number().int().nonnegative().safe(),
        appDataChanges: z.number().int().nonnegative().safe(),
      })
      .optional(),
    offlineSyncCount: z.number().int().nonnegative().safe().optional(),
    offlineSyncCompletedAt: z.string().datetime().optional(),
    archiveCapture: z
      .object({
        captured: z.number().int().nonnegative().safe(),
        reconciled: z.number().int().nonnegative().safe(),
        sourceCursor: z.number().int().nonnegative().safe(),
        capturedAt: z.string().datetime(),
      })
      .optional(),
    errorCode: z
      .string()
      .regex(/^[A-Z0-9_]{1,96}$/)
      .optional(),
  })
  .strict();

const columns = `*, lease_until > clock_timestamp() AS lease_active`;
export const connectionAuthorizationTimeoutMs = 10000;
const text = z
  .string()
  .min(1)
  .max(256)
  .refine((v) => v === v.trim() && !v.includes('\0'));
export const connectionCreateSchema: z.ZodType<{ label: string; timeZone: string }> = z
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
  const state: ConnectionRecord['state'] = {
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
  if (row.recovery_state !== null && row.recovery_state !== undefined)
    state.recovery = recoverySchema.parse(row.recovery_state) as WhatsAppConnectionRecovery;
  if (row.error_code) state.errorCode = row.error_code;
  const capture: WhatsAppCaptureStatus = { phase: row.capture_phase };
  if (row.capture_source_cursor !== null) {
    const cursor = Number(row.capture_source_cursor);
    if (!Number.isSafeInteger(cursor) || cursor < 0)
      throw new FoundationError('WHATSAPP_CONNECTION_REGISTRY_INVALID');
    capture.sourceCursor = cursor;
  }
  if (row.capture_completed_at) capture.completedAt = row.capture_completed_at.toISOString();
  if (row.capture_error_code) capture.errorCode = row.capture_error_code;
  state.capture = capture;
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
        last_connected_at timestamptz, error_code text, recovery_state jsonb,
        capture_phase text NOT NULL DEFAULT 'idle'
          CHECK (capture_phase IN ('idle','capturing','draining','drained','failed')),
        capture_source_cursor bigint CHECK (capture_source_cursor >= 0),
        capture_completed_at timestamptz,
        capture_error_code text,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp()
      );
      ALTER TABLE leaf_whatsapp.connections
        ADD COLUMN IF NOT EXISTS recovery_state jsonb;
      ALTER TABLE leaf_whatsapp.connections
        ADD COLUMN IF NOT EXISTS capture_phase text NOT NULL DEFAULT 'idle';
      ALTER TABLE leaf_whatsapp.connections
        ADD COLUMN IF NOT EXISTS capture_source_cursor bigint;
      ALTER TABLE leaf_whatsapp.connections
        ADD COLUMN IF NOT EXISTS capture_completed_at timestamptz;
      ALTER TABLE leaf_whatsapp.connections
        ADD COLUMN IF NOT EXISTS capture_error_code text;
      DO $$ BEGIN
        ALTER TABLE leaf_whatsapp.connections ADD CONSTRAINT connection_capture_phase_check
          CHECK (capture_phase IN ('idle','capturing','draining','drained','failed'));
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$;
      DO $$ BEGIN
        ALTER TABLE leaf_whatsapp.connections ADD CONSTRAINT connection_capture_cursor_check
          CHECK (capture_source_cursor >= 0);
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$;`);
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

  async enableAuthenticated(
    binding: WhatsAppBinding,
    authorize: ConnectionAuthorize,
  ): Promise<ConnectionRecord> {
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

  async updateRecovery(
    binding: WhatsAppBinding,
    token: string,
    client: PoolClient,
    update: ConnectionRecoveryUpdate,
  ): Promise<void> {
    const at = (value: string) => {
      const date = new Date(value);
      if (!Number.isFinite(date.getTime()))
        throw new FoundationError('WHATSAPP_CONNECTION_RECOVERY_STATE_INVALID');
      return date.toISOString();
    };
    let reset = false;
    let clearError = false;
    let patch: Partial<WhatsAppConnectionRecovery>;
    switch (update.type) {
      case 'gap_detected':
        reset = true;
        patch = { status: 'gap_detected', coverage: 'unverified', disconnectedAt: at(update.at) };
        break;
      case 'reconnected':
        patch = {
          status: update.replayCompleted ? 'replay_received' : 'replay_pending',
          coverage: 'unverified',
          reconnectedAt: at(update.at),
        };
        break;
      case 'replay_announced':
        patch = {
          status: 'replay_announced',
          coverage: 'unverified',
          offlineSyncPreview: update.preview,
        };
        break;
      case 'replay_received':
        patch = {
          status: 'replay_received',
          coverage: 'unverified',
          offlineSyncCount: update.count,
          offlineSyncCompletedAt: at(update.at),
        };
        break;
      case 'archive_captured':
        clearError = true;
        patch = {
          status: 'archive_captured',
          coverage: 'unverified',
          archiveCapture: {
            captured: update.captured,
            reconciled: update.reconciled,
            sourceCursor: update.sourceCursor,
            capturedAt: at(update.at),
          },
        };
        break;
      case 'capture_failed':
        patch = { status: 'capture_failed', coverage: 'unverified', errorCode: update.errorCode };
        break;
    }
    const result = await client.query(
      `UPDATE leaf_whatsapp.connections
       SET recovery_state=CASE WHEN $4::boolean THEN $5::jsonb
         WHEN $6::boolean THEN (COALESCE(recovery_state,'{}'::jsonb) - 'errorCode') || $5::jsonb
         ELSE COALESCE(recovery_state,'{}'::jsonb) || $5::jsonb END
       WHERE tenant_id=$1 AND account_id=$2 AND lease_token=$3 AND desired_running=true`,
      [...accountScope(binding), token, reset, JSON.stringify(patch), clearError],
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

  async captureState(
    binding: WhatsAppBinding,
    token: string,
    client: PoolClient,
    phase: WhatsAppCapturePhase,
    sourceCursor?: number,
    errorCode?: string,
  ): Promise<void> {
    if (
      (sourceCursor !== undefined && (!Number.isSafeInteger(sourceCursor) || sourceCursor < 0)) ||
      (errorCode !== undefined && !/^[A-Z0-9_]{1,128}$/.test(errorCode))
    )
      throw new FoundationError('WHATSAPP_CONNECTION_REGISTRY_INVALID');
    const result = await client.query(
      `UPDATE leaf_whatsapp.connections SET capture_phase=$4,
        capture_source_cursor=CASE WHEN $5::bigint IS NULL THEN capture_source_cursor
          ELSE GREATEST(COALESCE(capture_source_cursor,-1),$5::bigint) END,
        capture_completed_at=CASE WHEN $4 IN ('idle','drained','failed')
          THEN clock_timestamp() ELSE capture_completed_at END,
        capture_error_code=$6
       WHERE tenant_id=$1 AND account_id=$2 AND lease_token=$3`,
      [...accountScope(binding), token, phase, sourceCursor ?? null, errorCode ?? null],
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
