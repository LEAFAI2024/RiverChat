import { z } from 'zod';
import type { Pool } from 'pg';
import type { AuthContext } from '../foundation/types';
import type { LeafRoom } from 'librechat-data-provider';
import { FoundationError } from '../foundation/types';
import { LeafFoundation } from '../foundation/service';

const definition = z
  .object({
    type: z.enum(['single', 'all-group']),
    groupIds: z.array(z.string().min(1)).min(1),
  })
  .strict();

/** An immutable chat binding is distinct from the account's last-selected room preference. */
export class LeafConversationStore {
  constructor(
    private readonly pool: Pool,
    private readonly foundation: LeafFoundation,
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
      await connection.query('COMMIT');
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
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

  /** Native history must constrain its database query before cursor pagination. */
  async readableIds(context: AuthContext): Promise<string[]> {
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
    return rows.rows.flatMap((row) => {
      const room = definition.parse(row.definition);
      if (
        new Set(room.groupIds).size !== room.groupIds.length ||
        (room.type === 'single' && room.groupIds.length !== 1)
      ) {
        throw new FoundationError('INVALID_CONVERSATION_SCOPE');
      }
      return room.groupIds.every((id) => usable.has(id)) ? [row.conversation_id] : [];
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
