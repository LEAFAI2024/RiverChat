import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { LeafRoom } from 'librechat-data-provider';
import type { Pool, PoolClient } from 'pg';
import type { NativeDataScope, TenantContext } from '@librechat/data-schemas';
import type { AuthContext } from '../foundation/types';
import { LeafFoundation } from '../foundation/service';
import { FoundationError } from '../foundation/types';

const definition = z
  .object({
    type: z.enum(['single', 'all-group']),
    groupIds: z.array(z.string().min(1)).min(1),
  })
  .strict();

/** Both request and background callers must already carry the verified owner's DB scope. */
export function requireAgentBindingNativeScope(
  context: AuthContext,
  current?: TenantContext,
): NativeDataScope {
  if (
    !current?.nativeDataScope ||
    current.tenantId !== context.tenantId ||
    current.userId !== context.riverUserId
  )
    throw new FoundationError('NATIVE_SCOPE_UNREGISTERED');
  return current.nativeDataScope;
}

/** An immutable chat binding is distinct from the account's last-selected room preference. */
export class LeafConversationStore {
  constructor(
    private readonly pool: Pool,
    private readonly foundation: LeafFoundation,
    private readonly registeredNativeScope?: (context: AuthContext) => NativeDataScope,
  ) {}

  async bootstrap(): Promise<void> {
    const connection = await this.pool.connect();
    try {
      await connection.query('BEGIN');
      await connection.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('leaf-foundation-migration',0))",
      );
      await connection.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.conversations (
        tenant_id text NOT NULL,river_user_id text NOT NULL,conversation_id uuid NOT NULL,
        definition jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY(tenant_id,river_user_id,conversation_id),
        FOREIGN KEY(tenant_id,river_user_id) REFERENCES leaf_foundation.identities
      )`);
      await connection.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.personal_master_chats (
        tenant_id text NOT NULL, river_user_id text NOT NULL, scope_key text NOT NULL,
        conversation_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (tenant_id, river_user_id, scope_key),
        FOREIGN KEY (tenant_id, river_user_id, conversation_id)
          REFERENCES leaf_foundation.conversations (tenant_id, river_user_id, conversation_id)
          ON DELETE CASCADE
      )`);
      await connection.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.personal_agent_chats (
        tenant_id text NOT NULL, river_user_id text NOT NULL, agent_id text NOT NULL,
        scope_key text NOT NULL, conversation_id uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (tenant_id, river_user_id, agent_id, scope_key),
        UNIQUE (tenant_id, river_user_id, conversation_id),
        FOREIGN KEY (tenant_id, river_user_id, conversation_id)
          REFERENCES leaf_foundation.conversations (tenant_id, river_user_id, conversation_id)
          ON DELETE CASCADE
      )`);
      await connection.query('COMMIT');
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  }

  /** One user's Master can retain a separate conversation for each authorized Group scope. */
  private masterScope(value: unknown): { key: string; groupIds: string[] } {
    const parsed = definition.safeParse(value);
    if (!parsed.success) throw new FoundationError('INVALID_SCOPE');
    const room = parsed.data;
    if (
      new Set(room.groupIds).size !== room.groupIds.length ||
      (room.type === 'single' && room.groupIds.length !== 1)
    )
      throw new FoundationError('INVALID_SCOPE');
    const groupIds = [...room.groupIds].sort();
    const key = createHash('sha256')
      .update(JSON.stringify({ type: room.type, groupIds }))
      .digest('hex');
    return { key, groupIds };
  }

  /** Only the DB-bound native scope may identify this generation of agent bindings. */
  private agentScopePrefix(context: AuthContext): string {
    const scope = this.registeredNativeScope?.(context);
    if (
      !scope ||
      (scope.kind !== 'absent' &&
        (scope.kind !== 'tenant' ||
          !scope.tenantId ||
          scope.tenantId.trim() !== scope.tenantId ||
          scope.tenantId.includes('\0')))
    )
      throw new FoundationError('NATIVE_SCOPE_UNREGISTERED');
    const digest = createHash('sha256')
      .update(JSON.stringify(scope.kind === 'absent' ? ['absent'] : ['tenant', scope.tenantId]))
      .digest('hex');
    return `v2:${digest}:`;
  }

  private agentScope(context: AuthContext, room: unknown): { key: string; groupIds: string[] } {
    const scope = this.masterScope(room);
    return { ...scope, key: this.agentScopePrefix(context) + scope.key };
  }

  async masterConversation(context: AuthContext, requestedRoom: unknown): Promise<string | null> {
    const scope = this.masterScope(requestedRoom);
    const groups = await this.foundation.listGroupsForHistory(context);
    if (
      scope.groupIds.some((id) => {
        const group = groups.find((entry) => entry.groupId === id);
        return !group?.snapshot || !['FRESH', 'CACHED'].includes(group.state);
      })
    )
      throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
    const result = await this.pool.query<{ conversation_id: string }>(
      `SELECT conversation_id FROM leaf_foundation.personal_master_chats
       WHERE tenant_id=$1 AND river_user_id=$2 AND scope_key=$3`,
      [context.tenantId, context.riverUserId, scope.key],
    );
    const conversationId = result.rows[0]?.conversation_id;
    if (!conversationId) return null;
    const bound = await this.get(context, conversationId);
    if (
      !bound ||
      bound.state !== 'READY' ||
      this.masterScope({ type: bound.type, groupIds: bound.groupIds }).key !== scope.key
    )
      throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
    return conversationId;
  }

  /** Claim only a previously Group-bound conversation; a concurrent claim never replaces it. */
  async claimMasterConversation(
    context: AuthContext,
    conversationId: string,
    requestedRoom?: unknown,
  ): Promise<string> {
    const room = await this.get(context, conversationId);
    if (!room || room.state !== 'READY') throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
    const scope = this.masterScope({ type: room.type, groupIds: room.groupIds });
    if (requestedRoom !== undefined && this.masterScope(requestedRoom).key !== scope.key)
      throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
    await this.pool.query(
      `INSERT INTO leaf_foundation.personal_master_chats
         (tenant_id, river_user_id, scope_key, conversation_id)
       VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id, river_user_id, scope_key) DO NOTHING`,
      [context.tenantId, context.riverUserId, scope.key, conversationId],
    );
    const claimed = await this.masterConversation(context, {
      type: room.type,
      groupIds: room.groupIds,
    });
    if (!claimed) throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
    return claimed;
  }

  /** Remove only the exact owner- and scope-bound Master pointer already proven stale by the
   * caller. Preserve a binding still referenced by another Master scope or Agent. */
  async removeMissingMasterConversation(
    context: AuthContext,
    requestedRoom: unknown,
    conversationId: string,
  ): Promise<boolean> {
    const scope = this.masterScope(requestedRoom);
    const connection = await this.pool.connect();
    try {
      await connection.query('BEGIN');
      const released = await connection.query(
        `DELETE FROM leaf_foundation.personal_master_chats
         WHERE tenant_id=$1 AND river_user_id=$2 AND scope_key=$3 AND conversation_id=$4
         RETURNING conversation_id`,
        [context.tenantId, context.riverUserId, scope.key, conversationId],
      );
      if (released.rowCount !== 1) {
        await connection.query('COMMIT');
        return false;
      }
      await connection.query(
        `DELETE FROM leaf_foundation.conversations AS binding
         WHERE binding.tenant_id=$1 AND binding.river_user_id=$2 AND binding.conversation_id=$3
           AND NOT EXISTS (
             SELECT 1 FROM leaf_foundation.personal_master_chats
             WHERE tenant_id=$1 AND river_user_id=$2 AND conversation_id=$3
           )
           AND NOT EXISTS (
             SELECT 1 FROM leaf_foundation.personal_agent_chats
             WHERE tenant_id=$1 AND river_user_id=$2 AND conversation_id=$3
           )`,
        [context.tenantId, context.riverUserId, conversationId],
      );
      await connection.query('COMMIT');
      return true;
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  }

  /** Callers must authorize the agent before reading or claiming its conversation. */
  async agentConversation(
    context: AuthContext,
    agentId: string,
    requestedRoom: unknown,
  ): Promise<string | null> {
    if (!agentId.trim()) throw new FoundationError('INVALID_AGENT_ID');
    const scope = this.agentScope(context, requestedRoom);
    const groups = await this.foundation.listGroupsForHistory(context);
    if (
      scope.groupIds.some((id) => {
        const group = groups.find((entry) => entry.groupId === id);
        return !group?.snapshot || !['FRESH', 'CACHED'].includes(group.state);
      })
    )
      throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
    const result = await this.pool.query<{ conversation_id: string }>(
      `SELECT conversation_id FROM leaf_foundation.personal_agent_chats
       WHERE tenant_id=$1 AND river_user_id=$2 AND agent_id=$3 AND scope_key=$4`,
      [context.tenantId, context.riverUserId, agentId, scope.key],
    );
    const conversationId = result.rows[0]?.conversation_id;
    if (!conversationId) return null;
    const bound = await this.get(context, conversationId);
    if (
      !bound ||
      bound.state !== 'READY' ||
      this.agentScope(context, { type: bound.type, groupIds: bound.groupIds }).key !== scope.key
    )
      throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
    return conversationId;
  }

  /** The first authorized claim wins; a later claim cannot replace its history. */
  async claimAgentConversation(
    context: AuthContext,
    agentId: string,
    conversationId: string,
    requestedRoom: unknown,
    authorizeWrite: (connection: PoolClient) => Promise<void>,
  ): Promise<string> {
    if (!agentId.trim()) throw new FoundationError('INVALID_AGENT_ID');
    const room = await this.get(context, conversationId);
    if (!room || room.state !== 'READY') throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
    const scope = this.agentScope(context, { type: room.type, groupIds: room.groupIds });
    if (this.agentScope(context, requestedRoom).key !== scope.key)
      throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
    const connection = await this.pool.connect();
    try {
      await connection.query('BEGIN');
      await this.foundation.lockConversationScopeForWrite(connection, context, scope.groupIds, () =>
        authorizeWrite(connection),
      );
      if (this.agentScope(context, requestedRoom).key !== scope.key)
        throw new FoundationError('NATIVE_SCOPE_IDENTITY_MISMATCH');
      const target = await connection.query<{ definition: unknown }>(
        `SELECT definition FROM leaf_foundation.conversations
         WHERE tenant_id=$1 AND river_user_id=$2 AND conversation_id=$3 FOR SHARE`,
        [context.tenantId, context.riverUserId, conversationId],
      );
      if (
        target.rows.length !== 1 ||
        this.agentScope(context, target.rows[0].definition).key !== scope.key
      )
        throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
      const result = await connection.query<{ conversation_id: string }>(
        `INSERT INTO leaf_foundation.personal_agent_chats
          (tenant_id,river_user_id,agent_id,scope_key,conversation_id)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT (tenant_id,river_user_id,agent_id,scope_key)
         DO UPDATE SET conversation_id=personal_agent_chats.conversation_id
         RETURNING conversation_id`,
        [context.tenantId, context.riverUserId, agentId, scope.key, conversationId],
      );
      const claimed = result.rows[0]?.conversation_id;
      if (!claimed) throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
      await connection.query('COMMIT');
      return claimed;
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  }

  /** Resolve a persisted agent binding only within the request's admitted Group scope. */
  async resolveAgentBinding(
    context: AuthContext,
    conversationId: string,
    admittedRoom: unknown,
  ): Promise<string | null> {
    if (!z.string().uuid().safeParse(conversationId).success)
      throw new FoundationError('INVALID_CONVERSATION_ID');
    const scope = this.agentScope(context, admittedRoom);
    const result = await this.pool.query<{ agent_id: string; scope_key: string }>(
      `SELECT agent_id,scope_key FROM leaf_foundation.personal_agent_chats
       WHERE tenant_id=$1 AND river_user_id=$2 AND conversation_id=$3`,
      [context.tenantId, context.riverUserId, conversationId],
    );
    const row = result.rows[0];
    if (!row) return null;
    if (!row.agent_id || row.scope_key !== scope.key)
      throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
    return row.agent_id;
  }

  async get(context: AuthContext, conversationId: string): Promise<LeafRoom | null> {
    if (!z.string().uuid().safeParse(conversationId).success)
      throw new FoundationError('INVALID_CONVERSATION_ID');
    const groups = await this.foundation.listGroupsForHistory(context);
    const result = await this.pool.query<{
      definition: z.infer<typeof definition>;
      created_at: Date;
    }>(
      `
      SELECT definition,created_at FROM leaf_foundation.conversations
      WHERE tenant_id=$1 AND river_user_id=$2 AND conversation_id=$3`,
      [context.tenantId, context.riverUserId, conversationId],
    );
    if (result.rows.length === 0) return null;
    const row = result.rows[0];
    const room = definition.parse(row.definition);
    const selected = room.groupIds.map((id) => groups.find((group) => group.groupId === id));
    let state: LeafRoom['state'] = 'READY';
    if (selected.some((group) => !group || group.state === 'REVOKED')) state = 'REVOKED';
    else if (selected.some((group) => group?.state === 'STALE')) state = 'STALE';
    else if (
      selected.some((group) => !group?.snapshot || !['FRESH', 'CACHED'].includes(group.state))
    )
      state = 'SYNC_REQUIRED';
    return { ...room, state, updatedAt: row.created_at.toISOString() };
  }

  /** Fixed conversations remain accessible directly but are not ordinary combined-list chats. */
  async masterConversationIds(context: AuthContext): Promise<string[]> {
    const result = await this.pool.query<{ conversation_id: string }>(
      `SELECT conversation_id FROM leaf_foundation.personal_master_chats
       WHERE tenant_id=$1 AND river_user_id=$2`,
      [context.tenantId, context.riverUserId],
    );
    return result.rows.map((row) => row.conversation_id);
  }

  /** Identity for presentation only; authorization still uses admitted conversation scopes. */
  async fixedConversationIds(context: AuthContext): Promise<string[]> {
    const result = await this.pool.query<{ conversation_id: string }>(
      `SELECT conversation_id FROM leaf_foundation.personal_master_chats
       WHERE tenant_id=$1 AND river_user_id=$2
       UNION SELECT conversation_id FROM leaf_foundation.personal_agent_chats
       WHERE tenant_id=$1 AND river_user_id=$2 AND scope_key LIKE $3`,
      [context.tenantId, context.riverUserId, `${this.agentScopePrefix(context)}%`],
    );
    return result.rows.map((row) => row.conversation_id);
  }

  /** Resolve the Master binding against a scope already admitted for this request. */
  async resolveMasterBinding(
    context: AuthContext,
    conversationId: string,
    admittedRoom: unknown,
  ): Promise<{ isMaster: boolean; agentId: string | null }> {
    const { isMaster, agentId } = await this.resolveMasterContext(
      context,
      conversationId,
      admittedRoom,
    );
    return { isMaster, agentId };
  }

  /** Separate the current chat identity from its same-scope canonical Master recipient. */
  async resolveMasterContext(
    context: AuthContext,
    conversationId: string,
    admittedRoom: unknown,
  ): Promise<{ isMaster: boolean; agentId: string | null; recipientAgentId: string | null }> {
    if (!z.string().uuid().safeParse(conversationId).success)
      throw new FoundationError('INVALID_CONVERSATION_ID');
    const scope = this.masterScope(admittedRoom);
    const result = await this.pool.query<{ conversation_id: string; agent_id: string | null }>(
      `SELECT c.conversation_id,s.agent_id FROM leaf_foundation.personal_master_chats c
       LEFT JOIN leaf_foundation.master_settings s ON s.tenant_id=c.tenant_id
       WHERE c.tenant_id=$1 AND c.river_user_id=$2 AND c.scope_key=$3`,
      [context.tenantId, context.riverUserId, scope.key],
    );
    const row = result.rows[0];
    if (!row) return { isMaster: false, agentId: null, recipientAgentId: null };
    if (row.agent_id !== null && typeof row.agent_id !== 'string')
      throw new FoundationError('MASTER_SETTINGS_UNAVAILABLE');
    const isMaster = row.conversation_id === conversationId;
    return { isMaster, agentId: isMaster ? row.agent_id : null, recipientAgentId: row.agent_id };
  }

  /** Native history must constrain its database query before cursor pagination. */
  async readableIds(context: AuthContext, groupIds?: readonly string[]): Promise<string[]> {
    const groups = await this.foundation.listGroupsForHistory(context);
    const rows = await this.pool.query<{
      conversation_id: string;
      definition: z.infer<typeof definition>;
    }>(
      `SELECT conversation_id,definition FROM leaf_foundation.conversations
       WHERE tenant_id=$1 AND river_user_id=$2 ORDER BY conversation_id`,
      [context.tenantId, context.riverUserId],
    );
    const usable = new Set(
      groups
        .filter((group) => group.snapshot && ['FRESH', 'CACHED'].includes(group.state))
        .map((group) => group.groupId),
    );
    if (groupIds && (groupIds.length === 0 || groupIds.some((id) => !usable.has(id)))) {
      throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
    }
    const selected = groupIds ? new Set(groupIds) : undefined;
    return rows.rows.flatMap((row) => {
      const room = definition.parse(row.definition);
      if (
        new Set(room.groupIds).size !== room.groupIds.length ||
        (room.type === 'single' && room.groupIds.length !== 1)
      ) {
        throw new FoundationError('INVALID_CONVERSATION_SCOPE');
      }
      return room.groupIds.every((id) => usable.has(id)) &&
        (!selected || room.groupIds.some((id) => selected.has(id)))
        ? [row.conversation_id]
        : [];
    });
  }

  async capture(
    context: AuthContext,
    conversationId: string,
    isNew: boolean,
    requestedRoom?: unknown,
  ): Promise<LeafRoom> {
    const existing = await this.get(context, conversationId);
    if (existing) {
      if (existing.state !== 'READY') throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
      return existing;
    }
    if (!isNew) throw new FoundationError('CONVERSATION_SCOPE_REQUIRED');
    const parsed = definition.safeParse(requestedRoom);
    if (!parsed.success) throw new FoundationError('ROOM_SELECTION_REQUIRED');
    const selected = parsed.data;
    if (
      new Set(selected.groupIds).size !== selected.groupIds.length ||
      (selected.type === 'single' && selected.groupIds.length !== 1) ||
      selected.groupIds.length > 500
    )
      throw new FoundationError('INVALID_SCOPE');
    const groups = await this.foundation.listGroups(context);
    if (
      selected.groupIds.some((id) => {
        const group = groups.find((entry) => entry.groupId === id);
        return !group || !group.snapshot || !['FRESH', 'CACHED'].includes(group.state);
      })
    )
      throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
    await this.pool.query(
      `INSERT INTO leaf_foundation.conversations(tenant_id,river_user_id,conversation_id,definition)
      VALUES($1,$2,$3,$4::jsonb) ON CONFLICT(tenant_id,river_user_id,conversation_id) DO NOTHING`,
      [
        context.tenantId,
        context.riverUserId,
        conversationId,
        JSON.stringify({ type: selected.type, groupIds: selected.groupIds }),
      ],
    );
    const captured = await this.get(context, conversationId);
    if (!captured || captured.state !== 'READY')
      throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
    if (
      captured.type !== selected.type ||
      JSON.stringify(captured.groupIds) !== JSON.stringify(selected.groupIds)
    ) {
      throw new FoundationError('CONVERSATION_SCOPE_CONFLICT');
    }
    return captured;
  }

  /** Compensation only for a freshly generated ID whose native save failed. */
  async releaseNew(context: AuthContext, conversationId: string): Promise<void> {
    if (!z.string().uuid().safeParse(conversationId).success)
      throw new FoundationError('INVALID_CONVERSATION_ID');
    await this.pool.query(
      `DELETE FROM leaf_foundation.conversations
       WHERE tenant_id=$1 AND river_user_id=$2 AND conversation_id=$3`,
      [context.tenantId, context.riverUserId, conversationId],
    );
  }
}
