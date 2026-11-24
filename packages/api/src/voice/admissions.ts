import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../leaf/foundation/types';
import { FoundationError } from '../leaf/foundation/types';
import { hash } from '../leaf/foundation/service';

export interface VoiceAdmissionBinding {
  sessionId: string;
  requestId: string;
  conversationId: string;
  groupId: string;
  agentId: string | null;
  endpoint: string;
  model: string;
  expiresAt: string;
  closedAt: Date | null;
  cleanupPendingAt: Date | null;
}

export type VoiceCloseClaim =
  | { state: 'claimed'; token: string }
  | { state: 'busy' | 'engine_confirmed' | 'closed' };

export type VoiceAdmissionQueryExecutor = Pick<PoolClient, 'query'>;

class VoiceAdmissionTransactionError extends FoundationError {
  constructor(
    readonly operationError: unknown,
    readonly rollbackError: unknown,
  ) {
    super('VOICE_ADMISSION_EVENT_TRANSACTION_FAILED');
  }
}

interface VoiceAdmissionRow {
  session_id: string;
  request_id: string;
  conversation_id: string;
  group_id: string;
  agent_id: string | null;
  endpoint: string;
  model: string;
  expires_at: Date;
  closed_at: Date | null;
  cleanup_pending_at: Date | null;
}

export class VoiceAdmissionsStore {
  constructor(private readonly pool: Pool) {}

  async bootstrap(): Promise<void> {
    await this.pool.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.voice_admissions (
      tenant_id text NOT NULL,
      river_user_id text NOT NULL,
      bridge_session_hash text NOT NULL,
      session_id uuid NOT NULL,
      request_id uuid NOT NULL,
      conversation_id uuid NOT NULL,
      group_id text NOT NULL,
      agent_id text,
      endpoint text NOT NULL,
      model text NOT NULL,
      expires_at timestamptz NOT NULL,
      closed_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY(tenant_id,session_id),
      UNIQUE(tenant_id,request_id)
    )`);
    await this.pool.query(
      'ALTER TABLE leaf_foundation.voice_admissions ALTER COLUMN agent_id DROP NOT NULL',
    );
    await this.pool.query(
      'ALTER TABLE leaf_foundation.voice_admissions ADD COLUMN IF NOT EXISTS cleanup_pending_at timestamptz',
    );
    await this.pool.query(
      'ALTER TABLE leaf_foundation.voice_admissions ADD COLUMN IF NOT EXISTS close_claim_token uuid',
    );
    await this.pool.query(
      'ALTER TABLE leaf_foundation.voice_admissions ADD COLUMN IF NOT EXISTS close_claimed_at timestamptz',
    );
    await this.pool.query(
      'ALTER TABLE leaf_foundation.voice_admissions ADD COLUMN IF NOT EXISTS reconciliation_checked_at timestamptz',
    );
    await this.pool.query(
      'ALTER TABLE leaf_foundation.voice_admissions ADD COLUMN IF NOT EXISTS close_engine_confirmed_at timestamptz',
    );
  }

  async save(
    owner: AuthContext,
    binding: Omit<VoiceAdmissionBinding, 'closedAt' | 'cleanupPendingAt'>,
  ): Promise<void> {
    const result = await this.pool.query(
      `INSERT INTO leaf_foundation.voice_admissions
       (tenant_id,river_user_id,bridge_session_hash,session_id,request_id,
        conversation_id,group_id,agent_id,endpoint,model,expires_at)
       SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::timestamptz
       WHERE EXISTS (SELECT 1 FROM leaf_foundation.voice_global_settings
                     WHERE tenant_id=$1 AND enabled=true FOR SHARE)
         AND EXISTS (SELECT 1 FROM leaf_foundation.voice_group_settings
                     WHERE tenant_id=$1 AND group_id=$7 AND enabled=true FOR SHARE)`,
      [
        owner.tenantId,
        owner.riverUserId,
        hash(owner.sessionId),
        binding.sessionId,
        binding.requestId,
        binding.conversationId,
        binding.groupId,
        binding.agentId,
        binding.endpoint,
        binding.model,
        binding.expiresAt,
      ],
    );
    if (result.rowCount !== 1) throw new FoundationError('VOICE_ADMISSION_BINDING_FAILED');
  }

  async saveForCleanup(
    owner: AuthContext,
    binding: Omit<VoiceAdmissionBinding, 'closedAt' | 'cleanupPendingAt'>,
  ): Promise<void> {
    const claimToken = randomUUID();
    await this.pool.query(
      `INSERT INTO leaf_foundation.voice_admissions
       (tenant_id,river_user_id,bridge_session_hash,session_id,request_id,
        conversation_id,group_id,agent_id,endpoint,model,expires_at,
        cleanup_pending_at,close_claim_token,close_claimed_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::timestamptz,
              clock_timestamp(),$12,clock_timestamp())
       ON CONFLICT(tenant_id,session_id) DO NOTHING`,
      [
        owner.tenantId,
        owner.riverUserId,
        hash(owner.sessionId),
        binding.sessionId,
        binding.requestId,
        binding.conversationId,
        binding.groupId,
        binding.agentId,
        binding.endpoint,
        binding.model,
        binding.expiresAt,
        claimToken,
      ],
    );
    const verified = await this.pool.query(
      `UPDATE leaf_foundation.voice_admissions
       SET cleanup_pending_at=COALESCE(cleanup_pending_at,clock_timestamp()),
           close_claim_token=COALESCE(close_claim_token,$12),
           close_claimed_at=COALESCE(close_claimed_at,clock_timestamp())
       WHERE tenant_id=$1 AND river_user_id=$2 AND bridge_session_hash=$3 AND session_id=$4
         AND request_id=$5 AND conversation_id=$6 AND group_id=$7
         AND agent_id IS NOT DISTINCT FROM $8 AND endpoint=$9 AND model=$10
         AND expires_at=$11::timestamptz AND closed_at IS NULL
         AND (close_claim_token IS NULL OR close_claim_token=$12)
       RETURNING session_id`,
      [
        owner.tenantId,
        owner.riverUserId,
        hash(owner.sessionId),
        binding.sessionId,
        binding.requestId,
        binding.conversationId,
        binding.groupId,
        binding.agentId,
        binding.endpoint,
        binding.model,
        binding.expiresAt,
        claimToken,
      ],
    );
    if (verified.rowCount !== 1) throw new FoundationError('VOICE_ADMISSION_CLEANUP_RECORD_FAILED');
  }

  async get(owner: AuthContext, sessionId: string): Promise<VoiceAdmissionBinding> {
    const result = await this.pool.query<VoiceAdmissionRow>(
      `SELECT session_id,request_id,conversation_id,group_id,agent_id,endpoint,model,expires_at,
              closed_at,cleanup_pending_at
       FROM leaf_foundation.voice_admissions
       WHERE tenant_id=$1 AND river_user_id=$2 AND bridge_session_hash=$3 AND session_id=$4`,
      [owner.tenantId, owner.riverUserId, hash(owner.sessionId), sessionId],
    );
    if (result.rows.length !== 1) throw new FoundationError('VOICE_ADMISSION_NOT_FOUND');
    const row = result.rows[0];
    return {
      sessionId: row.session_id,
      requestId: row.request_id,
      conversationId: row.conversation_id,
      groupId: row.group_id,
      agentId: row.agent_id,
      endpoint: row.endpoint,
      model: row.model,
      expiresAt: row.expires_at.toISOString(),
      closedAt: row.closed_at,
      cleanupPendingAt: row.cleanup_pending_at,
    };
  }

  async withOpenAdmission<T>(
    owner: AuthContext,
    sessionId: string,
    operation: (
      binding: VoiceAdmissionBinding,
      queryExecutor: VoiceAdmissionQueryExecutor,
    ) => Promise<T>,
  ): Promise<T> {
    return this.withAdmission(owner, sessionId, operation, false);
  }

  async withJournalAdmission<T>(
    owner: AuthContext,
    sessionId: string,
    operation: (
      binding: VoiceAdmissionBinding,
      queryExecutor: VoiceAdmissionQueryExecutor,
    ) => Promise<T>,
  ): Promise<T> {
    return this.withAdmission(owner, sessionId, operation, true);
  }

  private async withAdmission<T>(
    owner: AuthContext,
    sessionId: string,
    operation: (
      binding: VoiceAdmissionBinding,
      queryExecutor: VoiceAdmissionQueryExecutor,
    ) => Promise<T>,
    allowCloseClaim: boolean,
  ): Promise<T> {
    const client = await this.pool.connect();
    let transactionOpen = false;
    let destroyClient = false;
    try {
      await client.query('BEGIN');
      transactionOpen = true;
      const result = await client.query<VoiceAdmissionRow & { close_claim_token: string | null }>(
        `SELECT session_id,request_id,conversation_id,group_id,agent_id,endpoint,model,expires_at,
                closed_at,cleanup_pending_at,close_claim_token
         FROM leaf_foundation.voice_admissions
         WHERE tenant_id=$1 AND river_user_id=$2 AND bridge_session_hash=$3 AND session_id=$4
         FOR UPDATE`,
        [owner.tenantId, owner.riverUserId, hash(owner.sessionId), sessionId],
      );
      if (result.rows.length !== 1) throw new FoundationError('VOICE_ADMISSION_NOT_FOUND');
      const row = result.rows[0];
      if (row.closed_at) throw new FoundationError('VOICE_ADMISSION_CLOSED');
      if (row.cleanup_pending_at) throw new FoundationError('VOICE_ADMISSION_CLEANUP_PENDING');
      if (row.close_claim_token && !allowCloseClaim)
        throw new FoundationError('VOICE_ADMISSION_CLOSE_IN_PROGRESS');

      const value = await operation(
        {
          sessionId: row.session_id,
          requestId: row.request_id,
          conversationId: row.conversation_id,
          groupId: row.group_id,
          agentId: row.agent_id,
          endpoint: row.endpoint,
          model: row.model,
          expiresAt: row.expires_at.toISOString(),
          closedAt: row.closed_at,
          cleanupPendingAt: row.cleanup_pending_at,
        },
        client,
      );
      await client.query('COMMIT');
      transactionOpen = false;
      return value;
    } catch (error) {
      if (transactionOpen) {
        try {
          await client.query('ROLLBACK');
          transactionOpen = false;
        } catch (rollbackError) {
          destroyClient = true;
          throw new VoiceAdmissionTransactionError(error, rollbackError);
        }
      }
      throw error;
    } finally {
      client.release(destroyClient);
    }
  }

  async claimClose(owner: AuthContext, sessionId: string): Promise<VoiceCloseClaim> {
    const token = randomUUID();
    const result = await this.pool.query(
      `UPDATE leaf_foundation.voice_admissions SET
         close_claim_token=$5,close_claimed_at=clock_timestamp()
       WHERE tenant_id=$1 AND river_user_id=$2 AND bridge_session_hash=$3
         AND session_id=$4 AND closed_at IS NULL AND close_claim_token IS NULL
       RETURNING session_id`,
      [owner.tenantId, owner.riverUserId, hash(owner.sessionId), sessionId, token],
    );
    if (result.rowCount === 1) return { state: 'claimed', token };
    const current = await this.pool.query<{
      closed_at: Date | null;
      close_claim_token: string | null;
      close_engine_confirmed_at: Date | null;
    }>(
      `SELECT closed_at,close_claim_token,close_engine_confirmed_at
       FROM leaf_foundation.voice_admissions
       WHERE tenant_id=$1 AND river_user_id=$2 AND bridge_session_hash=$3 AND session_id=$4`,
      [owner.tenantId, owner.riverUserId, hash(owner.sessionId), sessionId],
    );
    if (current.rows.length !== 1) throw new FoundationError('VOICE_ADMISSION_NOT_FOUND');
    if (current.rows[0].closed_at) return { state: 'closed' };
    if (current.rows[0].close_engine_confirmed_at) return { state: 'engine_confirmed' };
    if (current.rows[0].close_claim_token) return { state: 'busy' };
    throw new FoundationError('VOICE_ADMISSION_CLOSE_FAILED');
  }

  async markEngineClosed(owner: AuthContext, sessionId: string, token: string): Promise<void> {
    const result = await this.pool.query(
      `UPDATE leaf_foundation.voice_admissions
       SET close_engine_confirmed_at=clock_timestamp()
       WHERE tenant_id=$1 AND river_user_id=$2 AND bridge_session_hash=$3
         AND session_id=$4 AND close_claim_token=$5 AND closed_at IS NULL`,
      [owner.tenantId, owner.riverUserId, hash(owner.sessionId), sessionId, token],
    );
    if (result.rowCount === 1) return;
    const current = await this.pool.query(
      `SELECT 1 FROM leaf_foundation.voice_admissions
       WHERE tenant_id=$1 AND river_user_id=$2 AND bridge_session_hash=$3
         AND session_id=$4 AND closed_at IS NOT NULL`,
      [owner.tenantId, owner.riverUserId, hash(owner.sessionId), sessionId],
    );
    if (current.rowCount !== 1) throw new FoundationError('VOICE_ADMISSION_CLOSE_FAILED');
  }

  async markClosed(owner: AuthContext, sessionId: string, token: string): Promise<void> {
    const result = await this.pool.query(
      `UPDATE leaf_foundation.voice_admissions
       SET closed_at=clock_timestamp(),cleanup_pending_at=NULL,
           close_claim_token=NULL,close_claimed_at=NULL,close_engine_confirmed_at=NULL
       WHERE tenant_id=$1 AND river_user_id=$2 AND bridge_session_hash=$3
         AND session_id=$4 AND close_claim_token=$5 AND close_engine_confirmed_at IS NOT NULL`,
      [owner.tenantId, owner.riverUserId, hash(owner.sessionId), sessionId, token],
    );
    if (result.rowCount === 1) return;
    const current = await this.pool.query(
      `SELECT 1 FROM leaf_foundation.voice_admissions
       WHERE tenant_id=$1 AND river_user_id=$2 AND bridge_session_hash=$3
         AND session_id=$4 AND closed_at IS NOT NULL`,
      [owner.tenantId, owner.riverUserId, hash(owner.sessionId), sessionId],
    );
    if (current.rowCount !== 1) throw new FoundationError('VOICE_ADMISSION_CLOSE_FAILED');
  }

  async listOpen(tenantId: string, groupId?: string): Promise<string[]> {
    const result = await this.pool.query<{ session_id: string }>(
      `SELECT session_id FROM leaf_foundation.voice_admissions
       WHERE tenant_id=$1 AND ($2::text IS NULL OR group_id=$2)
         AND closed_at IS NULL`,
      [tenantId, groupId ?? null],
    );
    return result.rows.map((row) => row.session_id);
  }

  /** Revisit failed compensation and abandoned explicit close attempts. */
  async listCleanupDue(tenantId: string): Promise<string[]> {
    const result = await this.pool.query<{ session_id: string }>(
      `WITH due AS (
         SELECT tenant_id,session_id FROM leaf_foundation.voice_admissions
         WHERE tenant_id=$1 AND closed_at IS NULL
           AND (cleanup_pending_at IS NOT NULL
             OR close_claimed_at < clock_timestamp()-interval '2 minutes')
           AND (close_claim_token IS NULL OR close_claimed_at < clock_timestamp()-interval '2 minutes')
         ORDER BY reconciliation_checked_at ASC NULLS FIRST,session_id
         LIMIT 50 FOR UPDATE SKIP LOCKED
       )
       UPDATE leaf_foundation.voice_admissions AS admission
       SET reconciliation_checked_at=clock_timestamp()
       FROM due WHERE admission.tenant_id=due.tenant_id AND admission.session_id=due.session_id
       RETURNING admission.session_id`,
      [tenantId],
    );
    return result.rows.map((row) => row.session_id);
  }

  /** Rotate expired candidates durably; expiration alone never establishes closure. */
  async listExpiredReconciliationCandidates(
    tenantId: string,
  ): Promise<Array<{ sessionId: string; requestId: string }>> {
    const result = await this.pool.query<{ session_id: string; request_id: string }>(
      `WITH due AS (
         SELECT tenant_id,session_id FROM leaf_foundation.voice_admissions
         WHERE tenant_id=$1 AND closed_at IS NULL AND expires_at <= clock_timestamp()
           AND cleanup_pending_at IS NULL
           AND (close_claim_token IS NULL OR close_claimed_at < clock_timestamp()-interval '2 minutes')
         ORDER BY reconciliation_checked_at ASC NULLS FIRST,session_id
         LIMIT 50 FOR UPDATE SKIP LOCKED
       )
       UPDATE leaf_foundation.voice_admissions AS admission
       SET reconciliation_checked_at=clock_timestamp()
       FROM due WHERE admission.tenant_id=due.tenant_id AND admission.session_id=due.session_id
       RETURNING admission.session_id,admission.request_id`,
      [tenantId],
    );
    return result.rows.map((row) => ({ sessionId: row.session_id, requestId: row.request_id }));
  }

  async claimExpiredReconciliation(
    tenantId: string,
    sessionId: string,
    requestId: string,
  ): Promise<VoiceCloseClaim> {
    const token = randomUUID();
    const result = await this.pool.query(
      `UPDATE leaf_foundation.voice_admissions
       SET close_claim_token=$4,close_claimed_at=clock_timestamp()
       WHERE tenant_id=$1 AND session_id=$2 AND request_id=$3 AND closed_at IS NULL
         AND expires_at <= clock_timestamp() AND cleanup_pending_at IS NULL
         AND (close_claim_token IS NULL OR close_claimed_at < clock_timestamp()-interval '2 minutes')
       RETURNING session_id`,
      [tenantId, sessionId, requestId, token],
    );
    return result.rowCount === 1 ? { state: 'claimed', token } : { state: 'busy' };
  }

  async releaseExpiredReconciliationClaim(
    tenantId: string,
    sessionId: string,
    token: string,
  ): Promise<void> {
    const result = await this.pool.query(
      `UPDATE leaf_foundation.voice_admissions
       SET close_claim_token=NULL,close_claimed_at=NULL
       WHERE tenant_id=$1 AND session_id=$2 AND close_claim_token=$3
         AND closed_at IS NULL AND close_engine_confirmed_at IS NULL`,
      [tenantId, sessionId, token],
    );
    if (result.rowCount !== 1) throw new Error('VOICE_CLEANUP_CLAIM_LOST');
  }

  async claimCleanup(tenantId: string, sessionId: string): Promise<VoiceCloseClaim> {
    const token = randomUUID();
    const result = await this.pool.query(
      `UPDATE leaf_foundation.voice_admissions
       SET close_claim_token=$3, close_claimed_at=clock_timestamp()
       WHERE tenant_id=$1 AND session_id=$2 AND closed_at IS NULL
         AND (cleanup_pending_at IS NOT NULL
           OR close_claimed_at < clock_timestamp()-interval '2 minutes')
         AND (close_claim_token IS NULL OR close_claimed_at < clock_timestamp()-interval '2 minutes')
       RETURNING session_id`,
      [tenantId, sessionId, token],
    );
    return result.rowCount === 1 ? { state: 'claimed', token } : { state: 'busy' };
  }

  async ownsCleanupClaim(tenantId: string, sessionId: string, token: string): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM leaf_foundation.voice_admissions
       WHERE tenant_id=$1 AND session_id=$2 AND close_claim_token=$3 AND closed_at IS NULL`,
      [tenantId, sessionId, token],
    );
    return result.rowCount === 1;
  }

  async deferAcceptedClose(tenantId: string, sessionId: string, token: string): Promise<void> {
    const result = await this.pool.query(
      `UPDATE leaf_foundation.voice_admissions
       SET cleanup_pending_at=COALESCE(cleanup_pending_at,clock_timestamp()),
           close_claim_token=NULL,close_claimed_at=NULL
       WHERE tenant_id=$1 AND session_id=$2 AND close_claim_token=$3 AND closed_at IS NULL
       RETURNING session_id`,
      [tenantId, sessionId, token],
    );
    if (result.rowCount !== 1) throw new Error('VOICE_CLEANUP_CLAIM_LOST');
  }

  async getClaimedRequestId(tenantId: string, sessionId: string, token: string): Promise<string> {
    const result = await this.pool.query<{ request_id: string }>(
      `SELECT request_id FROM leaf_foundation.voice_admissions
       WHERE tenant_id=$1 AND session_id=$2 AND close_claim_token=$3 AND closed_at IS NULL`,
      [tenantId, sessionId, token],
    );
    if (result.rows.length !== 1) throw new FoundationError('VOICE_ADMISSION_CLOSE_FAILED');
    return result.rows[0].request_id;
  }

  async claimCloseForTenant(tenantId: string, sessionId: string): Promise<VoiceCloseClaim> {
    const token = randomUUID();
    const result = await this.pool.query(
      `UPDATE leaf_foundation.voice_admissions SET
         close_claim_token=$3,close_claimed_at=clock_timestamp()
       WHERE tenant_id=$1 AND session_id=$2 AND closed_at IS NULL AND close_claim_token IS NULL
       RETURNING session_id`,
      [tenantId, sessionId, token],
    );
    if (result.rowCount === 1) return { state: 'claimed', token };
    const current = await this.pool.query<{
      closed_at: Date | null;
      close_claim_token: string | null;
      close_engine_confirmed_at: Date | null;
    }>(
      `SELECT closed_at,close_claim_token,close_engine_confirmed_at
       FROM leaf_foundation.voice_admissions WHERE tenant_id=$1 AND session_id=$2`,
      [tenantId, sessionId],
    );
    if (current.rows.length !== 1) throw new FoundationError('VOICE_ADMISSION_NOT_FOUND');
    if (current.rows[0].closed_at) return { state: 'closed' };
    if (current.rows[0].close_engine_confirmed_at) return { state: 'engine_confirmed' };
    if (current.rows[0].close_claim_token) return { state: 'busy' };
    throw new FoundationError('VOICE_ADMISSION_CLOSE_FAILED');
  }

  async markEngineClosedForTenant(
    tenantId: string,
    sessionId: string,
    token: string,
  ): Promise<void> {
    const result = await this.pool.query(
      `UPDATE leaf_foundation.voice_admissions
       SET close_engine_confirmed_at=clock_timestamp()
       WHERE tenant_id=$1 AND session_id=$2 AND close_claim_token=$3 AND closed_at IS NULL`,
      [tenantId, sessionId, token],
    );
    if (result.rowCount === 1) return;
    const current = await this.pool.query(
      `SELECT 1 FROM leaf_foundation.voice_admissions
       WHERE tenant_id=$1 AND session_id=$2 AND closed_at IS NOT NULL`,
      [tenantId, sessionId],
    );
    if (current.rowCount !== 1) throw new FoundationError('VOICE_ADMISSION_CLOSE_FAILED');
  }

  async markClosedForTenant(tenantId: string, sessionId: string, token: string): Promise<void> {
    const result = await this.pool.query(
      `UPDATE leaf_foundation.voice_admissions
       SET closed_at=clock_timestamp(),cleanup_pending_at=NULL,
           close_claim_token=NULL,close_claimed_at=NULL,close_engine_confirmed_at=NULL
       WHERE tenant_id=$1 AND session_id=$2 AND close_claim_token=$3
         AND close_engine_confirmed_at IS NOT NULL AND closed_at IS NULL`,
      [tenantId, sessionId, token],
    );
    if (result.rowCount === 1) return;
    const current = await this.pool.query(
      `SELECT 1 FROM leaf_foundation.voice_admissions
       WHERE tenant_id=$1 AND session_id=$2 AND closed_at IS NOT NULL`,
      [tenantId, sessionId],
    );
    if (current.rowCount !== 1) throw new FoundationError('VOICE_ADMISSION_CLOSE_FAILED');
  }
}
