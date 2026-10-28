import { createHash, randomUUID } from 'node:crypto';
import type { RcPool } from './rcAccounts';

export interface RcConversationActor {
  tenantId: string;
  riverUserId: string;
  leafUserId: string;
  sessionId: string;
}

export interface RcConversationBinding {
  tenantId: string;
  conversationId: string;
  rcId: string;
  projectId: string;
  sourceUserId: string;
}

const validId = (value: string): boolean =>
  typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value;

/**
 * Creates provenance only for a fresh server-generated conversation.
 * Call only from a trusted work-only handler after verifying the server session and live LEAF
 * access. This does not classify content, authorize access or replace later permission checks.
 */
export function createRcConversationStore(pool: RcPool) {
  return {
    /** Provenance only. The caller must authorize the current actor before exposing it. */
    async findBinding(
      tenantId: string,
      conversationId: string,
    ): Promise<RcConversationBinding | null> {
      if (
        !validId(tenantId) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
          conversationId,
        )
      )
        throw new Error('INVALID_RC_CONVERSATION_LOOKUP');
      const connection = await pool.connect();
      try {
        const result = await connection.query<{
          tenant_id: string;
          conversation_id: string;
          rc_id: string;
          project_id: string;
          source_user_id: string;
        }>(
          `SELECT tenant_id,conversation_id,rc_id,project_id,source_user_id
           FROM leaf_foundation.rc_conversation_bindings WHERE tenant_id=$1 AND conversation_id=$2`,
          [tenantId, conversationId],
        );
        if (result.rows.length > 1) throw new Error('AMBIGUOUS_RC_CONVERSATION_BINDING');
        if (result.rows.length === 0) return null;
        const row = result.rows[0];
        if (
          row.tenant_id !== tenantId ||
          row.conversation_id !== conversationId ||
          ![row.rc_id, row.project_id, row.source_user_id].every(validId)
        )
          throw new Error('INVALID_RC_CONVERSATION_BINDING');
        return {
          tenantId,
          conversationId,
          rcId: row.rc_id,
          projectId: row.project_id,
          sourceUserId: row.source_user_id,
        };
      } finally {
        connection.release();
      }
    },
    async createNew(
      actorInput: RcConversationActor,
      rcId: string,
      version: number,
    ): Promise<RcConversationBinding | null> {
      const actor = Object.freeze({ ...actorInput });
      if (
        ![actor.tenantId, actor.riverUserId, actor.leafUserId, rcId].every(validId) ||
        !/^[a-f0-9]{64}$/.test(actor.sessionId) ||
        !Number.isSafeInteger(version) ||
        version < 0
      )
        throw new Error('INVALID_RC_CONVERSATION_CONTEXT');
      const conversationId = randomUUID();
      const sessionHash = createHash('sha256').update(actor.sessionId).digest('hex');
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        const result = await connection.query<{ project_id: string }>(
          `SELECT r.project_id FROM leaf_foundation.rc_accounts r
           JOIN leaf_foundation.identities i ON i.tenant_id=r.tenant_id AND i.river_user_id=r.holder_id
           JOIN leaf_foundation.memberships m ON m.tenant_id=i.tenant_id AND m.river_user_id=i.river_user_id AND m.group_id=r.project_id
           JOIN leaf_foundation.sessions s ON s.tenant_id=i.tenant_id AND s.river_user_id=i.river_user_id
           JOIN leaf_foundation.bridge_sessions b ON b.tenant_id=s.tenant_id AND b.river_user_id=s.river_user_id AND b.session_hash=s.session_hash
           WHERE r.tenant_id=$1 AND r.id=$2 AND r.holder_id=$3 AND r.version=$4
             AND i.leaf_user_id=$5 AND b.leaf_user_id=$5 AND s.session_hash=$6
             AND m.revoked_at IS NULL AND s.revoked_at IS NULL AND b.revoked_at IS NULL
             AND s.expires_at>clock_timestamp() AND b.expires_at>clock_timestamp()
             AND NOT EXISTS (SELECT 1 FROM leaf_foundation.identities other
               WHERE other.leaf_user_id=i.leaf_user_id AND other.tenant_id<>i.tenant_id)
           FOR SHARE OF r,i,m,s,b`,
          [actor.tenantId, rcId, actor.riverUserId, version, actor.leafUserId, sessionHash],
        );
        if (result.rows.length > 1) throw new Error('AMBIGUOUS_RC_CONVERSATION_CONTEXT');
        if (result.rows.length === 0) {
          await connection.query('ROLLBACK');
          return null;
        }
        const projectId = result.rows[0].project_id;
        if (!validId(projectId)) throw new Error('INVALID_RC_CONVERSATION_PROJECT');
        const definition = JSON.stringify({ type: 'single', groupIds: [projectId] });
        await connection.query(
          `INSERT INTO leaf_foundation.conversations (tenant_id,river_user_id,conversation_id,definition)
           VALUES ($1,$2,$3,$4::jsonb)`,
          [actor.tenantId, actor.riverUserId, conversationId, definition],
        );
        await connection.query(
          `INSERT INTO leaf_foundation.rc_conversation_bindings (tenant_id,conversation_id,rc_id,project_id,source_user_id)
           VALUES ($1,$2,$3,$4,$5)`,
          [actor.tenantId, conversationId, rcId, projectId, actor.riverUserId],
        );
        await connection.query('COMMIT');
        return {
          tenantId: actor.tenantId,
          conversationId,
          rcId,
          projectId,
          sourceUserId: actor.riverUserId,
        };
      } catch (error) {
        await connection.query('ROLLBACK');
        throw error;
      } finally {
        connection.release();
      }
    },
  };
}
