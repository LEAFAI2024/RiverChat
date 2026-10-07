import { z } from 'zod';
import type { Pool } from 'pg';
import type { AuthContext } from '../foundation/types';
import type { LeafDraft } from 'librechat-data-provider';
import { FoundationError } from '../foundation/types';
import { LeafFoundation, hash } from '../foundation/service';

export const draftSchema: z.ZodType<LeafDraft> = z
  .object({
    id: z.string().uuid(),
    room: z
      .object({
        type: z.enum(['single', 'all-group']),
        groupIds: z.array(z.string().min(1).max(256)).min(1).max(500),
      })
      .strict(),
    text: z.string().min(1).max(100000),
    updatedAt: z.string().datetime(),
  })
  .strict();

/** Immutable account-owned drafts, not submissions to LEAF business records. */
export class LeafDraftStore {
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
      await connection.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.drafts (
        tenant_id text NOT NULL,river_user_id text NOT NULL,draft_id uuid NOT NULL,
        payload jsonb NOT NULL,payload_hash text NOT NULL,saved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (tenant_id,river_user_id,draft_id),
        FOREIGN KEY (tenant_id,river_user_id) REFERENCES leaf_foundation.identities
      )`);
      await connection.query('COMMIT');
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  }

  async save(context: AuthContext, draft: LeafDraft): Promise<LeafDraft> {
    const parsed = draftSchema.safeParse(draft);
    if (!parsed.success) throw new FoundationError('INVALID_DRAFT');
    const input = parsed.data;
    if (
      (input.room.type === 'single' && input.room.groupIds.length !== 1) ||
      new Set(input.room.groupIds).size !== input.room.groupIds.length
    )
      throw new FoundationError('INVALID_SCOPE');
    const groups = await this.foundation.listGroups(context);
    const available = new Set(
      groups
        .filter((group) => ['FRESH', 'CACHED'].includes(group.state))
        .map((group) => group.groupId),
    );
    if (input.room.groupIds.some((id) => !available.has(id)))
      throw new FoundationError('DRAFT_SCOPE_NOT_AUTHORIZED');
    const serialized = JSON.stringify(input);
    const payloadHash = hash(serialized);
    const connection = await this.pool.connect();
    try {
      await connection.query('BEGIN');
      await connection.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        JSON.stringify(['leaf-foundation', context.tenantId, context.riverUserId]),
      ]);
      const active = await connection.query(
        `SELECT 1 FROM leaf_foundation.sessions
        WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3 AND revoked_at IS NULL AND expires_at>clock_timestamp()
        FOR UPDATE`,
        [context.tenantId, context.riverUserId, hash(context.sessionId)],
      );
      if (active.rows.length !== 1) throw new FoundationError('SESSION_INVALID');
      const currentGroups = await connection.query<{ group_id: string; version: string }>(
        `SELECT m.group_id,s.version
        FROM leaf_foundation.memberships m JOIN leaf_foundation.snapshots s USING(tenant_id,river_user_id,group_id)
        WHERE m.tenant_id=$1 AND m.river_user_id=$2 AND m.group_id=ANY($3::text[])
        AND m.revoked_at IS NULL AND s.status='ready'`,
        [context.tenantId, context.riverUserId, input.room.groupIds],
      );
      const expected = new Map(groups.map((group) => [group.groupId, group.snapshot?.version]));
      if (
        currentGroups.rows.length !== input.room.groupIds.length ||
        currentGroups.rows.some((group) => expected.get(group.group_id) !== group.version)
      ) {
        throw new FoundationError('DRAFT_SCOPE_CHANGED');
      }
      const saved = await connection.query<{ payload_hash: string }>(
        `INSERT INTO leaf_foundation.drafts
        (tenant_id,river_user_id,draft_id,payload,payload_hash) VALUES ($1,$2,$3,$4::jsonb,$5)
        ON CONFLICT (tenant_id,river_user_id,draft_id) DO UPDATE SET draft_id=EXCLUDED.draft_id RETURNING payload_hash`,
        [context.tenantId, context.riverUserId, input.id, serialized, payloadHash],
      );
      if (saved.rows[0].payload_hash !== payloadHash)
        throw new FoundationError('IDEMPOTENCY_CONFLICT');
      await connection.query('COMMIT');
      return input;
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  }

  async list(context: AuthContext): Promise<LeafDraft[]> {
    const groups = await this.foundation.listGroupsForHistory(context);
    const visible = new Set(
      groups
        .filter((group) => ['FRESH', 'CACHED'].includes(group.state))
        .map((group) => group.groupId),
    );
    const rows = await this.pool.query<{ payload: LeafDraft }>(
      `SELECT payload FROM leaf_foundation.drafts
      WHERE tenant_id=$1 AND river_user_id=$2 ORDER BY saved_at,draft_id`,
      [context.tenantId, context.riverUserId],
    );
    return rows.rows
      .map((row) => draftSchema.parse(row.payload))
      .filter((draft) => draft.room.groupIds.every((id) => visible.has(id)));
  }
}
