import { createHash } from 'node:crypto';
import type { RcConnection, RcPool } from './rcAccounts';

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
  /** Native LibreChat data owner at creation; this is not the current authenticated actor. */
  storageOwnerId: string | null;
  creationToken: string | null;
}

export interface RcConversationStorageBinding {
  conversationId: string;
  storageOwnerId: string;
}

const validId = (value: string): boolean =>
  typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value;

async function selectedProject(
  connection: RcConnection,
  actor: RcConversationActor,
  rcId: string,
  version: number,
): Promise<string | null> {
  const sessionHash = createHash('sha256').update(actor.sessionId).digest('hex');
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
  if (result.rows.length === 0) return null;
  const projectId = result.rows[0].project_id;
  if (!validId(projectId)) throw new Error('INVALID_RC_CONVERSATION_PROJECT');
  return projectId;
}

/**
 * Creates provenance only for a fresh server-generated conversation.
 * Call only from a trusted work-only handler after verifying the server session and live LEAF
 * access. This does not classify content, authorize access or replace later permission checks.
 */
export function createRcConversationStore(pool: RcPool) {
  return {
    /** Lists only bound conversations with a persisted native owner for a currently authorized RC. */
    async listStorageBindingsForActor(
      actorInput: RcConversationActor,
      rcId: string,
      version: number,
    ): Promise<RcConversationStorageBinding[] | null> {
      const actor = Object.freeze({ ...actorInput });
      if (
        ![actor.tenantId, actor.riverUserId, actor.leafUserId, rcId].every(validId) ||
        !/^[a-f0-9]{64}$/.test(actor.sessionId) ||
        !Number.isSafeInteger(version) ||
        version < 0
      )
        throw new Error('INVALID_RC_CONVERSATION_CONTEXT');
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        const projectId = await selectedProject(connection, actor, rcId, version);
        if (projectId === null) {
          await connection.query('ROLLBACK');
          return null;
        }
        const bindings = await connection.query<{
          conversation_id: string;
          storage_owner_id: string | null;
        }>(
          `SELECT conversation_id,storage_owner_id
           FROM leaf_foundation.rc_conversation_bindings
           WHERE tenant_id=$1 AND rc_id=$2 AND project_id=$3 AND storage_owner_id IS NOT NULL
           ORDER BY conversation_id`,
          [actor.tenantId, rcId, projectId],
        );
        await connection.query('COMMIT');
        return bindings.rows.map((row) => {
          const storageOwnerId = row.storage_owner_id;
          if (!validId(row.conversation_id) || !storageOwnerId || !validId(storageOwnerId))
            throw new Error('INVALID_RC_CONVERSATION_STORAGE_BINDING');
          return { conversationId: row.conversation_id, storageOwnerId };
        });
      } catch (error) {
        await connection.query('ROLLBACK');
        throw error;
      } finally {
        connection.release();
      }
    },
    /** Lists RC chats the actor may not include in ordinary native history. */
    async listInaccessibleIds(
      actorInput: RcConversationActor,
      nativeUserId: string,
    ): Promise<string[]> {
      const actor = Object.freeze({ ...actorInput });
      if (
        ![actor.tenantId, actor.riverUserId, actor.leafUserId, nativeUserId].every(validId) ||
        !/^[a-f0-9]{64}$/.test(actor.sessionId)
      )
        throw new Error('INVALID_RC_CONVERSATION_CONTEXT');
      const sessionHash = createHash('sha256').update(actor.sessionId).digest('hex');
      const connection = await pool.connect();
      try {
        const result = await connection.query<{
          conversation_id: string;
          storage_owner_id: string | null;
          actor_is_authorized: boolean;
        }>(
          `SELECT b.conversation_id,b.storage_owner_id,EXISTS (
             SELECT 1 FROM leaf_foundation.rc_accounts r
             JOIN leaf_foundation.identities i
               ON i.tenant_id=r.tenant_id AND i.river_user_id=r.holder_id
             JOIN leaf_foundation.memberships m
               ON m.tenant_id=i.tenant_id AND m.river_user_id=i.river_user_id AND m.group_id=r.project_id
             JOIN leaf_foundation.sessions s
               ON s.tenant_id=i.tenant_id AND s.river_user_id=i.river_user_id
             JOIN leaf_foundation.bridge_sessions bs
               ON bs.tenant_id=s.tenant_id AND bs.river_user_id=s.river_user_id AND bs.session_hash=s.session_hash
             WHERE r.tenant_id=b.tenant_id AND r.id=b.rc_id AND r.project_id=b.project_id
               AND r.holder_id=$2
               AND i.leaf_user_id=$3 AND bs.leaf_user_id=$3 AND s.session_hash=$4
               AND m.revoked_at IS NULL AND s.revoked_at IS NULL AND bs.revoked_at IS NULL
               AND s.expires_at>clock_timestamp() AND bs.expires_at>clock_timestamp()
               AND NOT EXISTS (SELECT 1 FROM leaf_foundation.identities other
                 WHERE other.leaf_user_id=i.leaf_user_id AND other.tenant_id<>i.tenant_id)
           ) AS actor_is_authorized
           FROM leaf_foundation.rc_conversation_bindings b
           WHERE b.tenant_id=$1 ORDER BY b.conversation_id`,
          [actor.tenantId, actor.riverUserId, actor.leafUserId, sessionHash],
        );
        return result.rows
          .filter(
            (row) => row.storage_owner_id !== nativeUserId || row.actor_is_authorized !== true,
          )
          .map((row) => row.conversation_id);
      } finally {
        connection.release();
      }
    },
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
          storage_owner_id: string | null;
          creation_token: string | null;
        }>(
          `SELECT b.tenant_id,b.conversation_id,b.rc_id,b.project_id,b.source_user_id,
                  b.storage_owner_id,b.creation_token
           FROM leaf_foundation.rc_conversation_bindings b
           WHERE b.tenant_id=$1 AND b.conversation_id=$2`,
          [tenantId, conversationId],
        );
        if (result.rows.length > 1) throw new Error('AMBIGUOUS_RC_CONVERSATION_BINDING');
        if (result.rows.length === 0) return null;
        const row = result.rows[0];
        if (
          row.tenant_id !== tenantId ||
          row.conversation_id !== conversationId ||
          ![row.rc_id, row.project_id, row.source_user_id].every(validId) ||
          (row.storage_owner_id !== null && !validId(row.storage_owner_id)) ||
          (row.creation_token !== null &&
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
              row.creation_token,
            ))
        )
          throw new Error('INVALID_RC_CONVERSATION_BINDING');
        return {
          tenantId,
          conversationId,
          rcId: row.rc_id,
          projectId: row.project_id,
          sourceUserId: row.source_user_id,
          storageOwnerId: row.storage_owner_id,
          creationToken: row.creation_token,
        };
      } finally {
        connection.release();
      }
    },
    async createNew(
      actorInput: RcConversationActor,
      rcId: string,
      version: number,
      conversationId: string,
      creationToken: string,
      storageOwnerId: string,
    ): Promise<RcConversationBinding | null> {
      const actor = Object.freeze({ ...actorInput });
      if (
        ![actor.tenantId, actor.riverUserId, actor.leafUserId, rcId].every(validId) ||
        !validId(storageOwnerId) ||
        !/^[a-f0-9]{64}$/.test(actor.sessionId) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
          conversationId,
        ) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
          creationToken,
        ) ||
        !Number.isSafeInteger(version) ||
        version < 0
      )
        throw new Error('INVALID_RC_CONVERSATION_CONTEXT');
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        const projectId = await selectedProject(connection, actor, rcId, version);
        if (projectId === null) {
          await connection.query('ROLLBACK');
          return null;
        }
        const definition = JSON.stringify({ type: 'single', groupIds: [projectId] });
        await connection.query(
          `INSERT INTO leaf_foundation.conversations (tenant_id,river_user_id,conversation_id,definition)
           VALUES ($1,$2,$3,$4::jsonb)`,
          [actor.tenantId, actor.riverUserId, conversationId, definition],
        );
        await connection.query(
          `INSERT INTO leaf_foundation.rc_conversation_bindings (tenant_id,conversation_id,rc_id,project_id,source_user_id,storage_owner_id,creation_token)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [
            actor.tenantId,
            conversationId,
            rcId,
            projectId,
            actor.riverUserId,
            storageOwnerId,
            creationToken,
          ],
        );
        await connection.query('COMMIT');
        return {
          tenantId: actor.tenantId,
          conversationId,
          rcId,
          projectId,
          sourceUserId: actor.riverUserId,
          storageOwnerId,
          creationToken,
        };
      } catch (error) {
        await connection.query('ROLLBACK');
        throw error;
      } finally {
        connection.release();
      }
    },
    /** Releases provenance and the Group scope only for a failed fresh native save. */
    async releaseNew(
      tenantId: string,
      riverUserId: string,
      conversationId: string,
      creationToken: string,
    ): Promise<boolean> {
      if (
        !validId(tenantId) ||
        !validId(riverUserId) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
          creationToken,
        ) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
          conversationId,
        )
      )
        throw new Error('INVALID_RC_CONVERSATION_LOOKUP');
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        const binding = await connection.query<{ source_user_id: string; creation_token: string }>(
          `SELECT source_user_id,creation_token FROM leaf_foundation.rc_conversation_bindings
           WHERE tenant_id=$1 AND conversation_id=$2 FOR UPDATE`,
          [tenantId, conversationId],
        );
        if (binding.rows.length === 0) {
          await connection.query('COMMIT');
          return true;
        }
        if (
          binding.rows[0].source_user_id !== riverUserId ||
          binding.rows[0].creation_token !== creationToken
        ) {
          await connection.query('ROLLBACK');
          return false;
        }
        await connection.query(
          `DELETE FROM leaf_foundation.rc_conversation_bindings
           WHERE tenant_id=$1 AND conversation_id=$2 AND source_user_id=$3 AND creation_token=$4`,
          [tenantId, conversationId, riverUserId, creationToken],
        );
        await connection.query(
          `DELETE FROM leaf_foundation.conversations
           WHERE tenant_id=$1 AND river_user_id=$2 AND conversation_id=$3`,
          [tenantId, riverUserId, conversationId],
        );
        await connection.query('COMMIT');
        return true;
      } catch (error) {
        await connection.query('ROLLBACK');
        throw error;
      } finally {
        connection.release();
      }
    },
    /** Releases an unbound legacy Group scope without racing a concurrent RC binding. */
    async releaseUnboundNew(
      tenantId: string,
      riverUserId: string,
      conversationId: string,
    ): Promise<boolean> {
      if (
        !validId(tenantId) ||
        !validId(riverUserId) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
          conversationId,
        )
      )
        throw new Error('INVALID_RC_CONVERSATION_LOOKUP');
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        const parent = await connection.query<{ conversation_id: string }>(
          `SELECT conversation_id FROM leaf_foundation.conversations
           WHERE tenant_id=$1 AND river_user_id=$2 AND conversation_id=$3 FOR UPDATE`,
          [tenantId, riverUserId, conversationId],
        );
        if (parent.rows.length === 0) {
          await connection.query('COMMIT');
          return true;
        }
        const binding = await connection.query<{ conversation_id: string }>(
          `SELECT conversation_id FROM leaf_foundation.rc_conversation_bindings
           WHERE tenant_id=$1 AND conversation_id=$2 FOR UPDATE`,
          [tenantId, conversationId],
        );
        if (binding.rows.length > 0) {
          await connection.query('ROLLBACK');
          return false;
        }
        await connection.query(
          `DELETE FROM leaf_foundation.conversations
           WHERE tenant_id=$1 AND river_user_id=$2 AND conversation_id=$3`,
          [tenantId, riverUserId, conversationId],
        );
        await connection.query('COMMIT');
        return true;
      } catch (error) {
        await connection.query('ROLLBACK');
        throw error;
      } finally {
        connection.release();
      }
    },
  };
}
