import {
  composerMutationSchema,
  composerMoveSchema,
  composerTargetSchema,
  composerStateSchema,
  canonicalComposerTarget,
  composerTargetKey,
  composerAcknowledgementSchema,
} from 'librechat-data-provider';
import type {
  LeafComposerTarget,
  LeafComposerState,
  LeafComposerRecord,
  LeafComposerAcknowledgement,
} from 'librechat-data-provider';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../foundation/types';
import { hash, snapshotGroup, MAX_CACHE_AGE_MS } from '../foundation/service';
import { FoundationError } from '../foundation/types';

export type ComposerFileLookup = (owner: string, ids: string[]) => Promise<string[]>;
const cleared: LeafComposerState = { text: '', files: { fileIds: [], pendingPastes: {} } };

/** Mutable personal composer records. Saved LeafDraft UUID/idempotency semantics stay unchanged. */
export class LeafComposerStore {
  constructor(
    private readonly pool: Pool,
    private readonly findOwnedFiles: ComposerFileLookup,
  ) {}

  async bootstrap(): Promise<void> {
    const connection = await this.pool.connect();
    try {
      await connection.query('BEGIN');
      await connection.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('leaf-foundation-migration',0))",
      );
      await connection.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.composer_records (
        tenant_id text NOT NULL, river_user_id text NOT NULL, target_key text NOT NULL,
        target jsonb NOT NULL, revision bigint NOT NULL CHECK(revision>0), state jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY(tenant_id,river_user_id,target_key),
        FOREIGN KEY(tenant_id,river_user_id) REFERENCES leaf_foundation.identities
      )`);
      await connection.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.composer_operations (
        tenant_id text NOT NULL, river_user_id text NOT NULL, operation_id uuid NOT NULL,
        payload_hash text NOT NULL, acknowledgement jsonb NOT NULL,
        PRIMARY KEY(tenant_id,river_user_id,operation_id),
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

  private async transaction<T>(
    context: AuthContext,
    run: (connection: PoolClient) => Promise<T>,
  ): Promise<T> {
    const connection = await this.pool.connect();
    try {
      await connection.query('BEGIN');
      await connection.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        JSON.stringify(['leaf-foundation', context.tenantId, context.riverUserId]),
      ]);
      const active = await connection.query(
        `SELECT 1 FROM leaf_foundation.sessions s
        JOIN leaf_foundation.identities i USING(tenant_id,river_user_id)
        WHERE s.tenant_id=$1 AND s.river_user_id=$2 AND s.session_hash=$3
        AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND i.leaf_user_id=$4 FOR UPDATE OF s`,
        [context.tenantId, context.riverUserId, hash(context.sessionId), context.leafUserId],
      );
      if (active.rows.length !== 1) throw new FoundationError('SESSION_INVALID');
      const result = await run(connection);
      // Native file lookup can await outside PostgreSQL. Admission is not a lease
      // to commit after that bridge session expires or is revoked.
      const current = await connection.query(
        `SELECT 1 FROM leaf_foundation.sessions s
        JOIN leaf_foundation.identities i USING(tenant_id,river_user_id)
        WHERE s.tenant_id=$1 AND s.river_user_id=$2 AND s.session_hash=$3
        AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND i.leaf_user_id=$4`,
        [context.tenantId, context.riverUserId, hash(context.sessionId), context.leafUserId],
      );
      if (current.rows.length !== 1) throw new FoundationError('SESSION_INVALID');
      await connection.query('COMMIT');
      return result;
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  }

  private async authorize(
    connection: PoolClient,
    owner: AuthContext,
    target: LeafComposerTarget,
  ): Promise<void> {
    const now = await connection.query<{ now: Date }>('SELECT clock_timestamp() AS now');
    const rows = await connection.query<Parameters<typeof snapshotGroup>[0]>(
      `SELECT m.group_id,m.name,m.roles,m.revoked_at AS membership_revoked_at,
      s.payload,s.payload_hash,s.version,s.captured_at,s.status,s.last_error
      FROM leaf_foundation.memberships m LEFT JOIN leaf_foundation.snapshots s USING(tenant_id,river_user_id,group_id)
      WHERE m.tenant_id=$1 AND m.river_user_id=$2 AND m.group_id=ANY($3::text[])`,
      [owner.tenantId, owner.riverUserId, target.room.groupIds],
    );
    const usable = rows.rows.map((row) =>
      snapshotGroup(row, owner.leafUserId, now.rows[0].now, MAX_CACHE_AGE_MS),
    );
    if (
      usable.length !== target.room.groupIds.length ||
      usable.some((group) => !group.snapshot || !['FRESH', 'CACHED'].includes(group.state))
    )
      throw new FoundationError('COMPOSER_SCOPE_NOT_AUTHORIZED');
    let conversationId: string | null = null;
    if (target.slot.kind === 'conversation') conversationId = target.slot.id;
    else if (target.slot.kind === 'ask-answer') conversationId = target.slot.conversationId;
    if (!conversationId) return;
    const binding = await connection.query<{ definition: unknown }>(
      `SELECT definition FROM leaf_foundation.conversations
      WHERE tenant_id=$1 AND river_user_id=$2 AND conversation_id=$3`,
      [owner.tenantId, owner.riverUserId, conversationId],
    );
    if (binding.rows.length !== 1) throw new FoundationError('CONVERSATION_UNSCOPED');
    const parsed = composerTargetSchema.shape.room.safeParse(binding.rows[0].definition);
    if (
      !parsed.success ||
      JSON.stringify(canonicalComposerTarget({ ...target, room: parsed.data }).room) !==
        JSON.stringify(target.room)
    )
      throw new FoundationError('CONVERSATION_SCOPE_CONFLICT');
  }

  private async validateFiles(owner: AuthContext, state: LeafComposerState): Promise<void> {
    const local = new Set([
      ...Object.keys(state.files.pendingPastes),
      ...(state.files.pendingUploadIds ?? []),
    ]);
    const durable = [...new Set(state.files.fileIds.filter((id) => !local.has(id)))];
    if (!durable.length) return;
    const owned = new Set(await this.findOwnedFiles(owner.riverUserId, durable));
    if (durable.some((id) => !owned.has(id))) throw new FoundationError('COMPOSER_FILE_NOT_OWNED');
  }

  private async read(
    connection: PoolClient,
    owner: AuthContext,
    target: LeafComposerTarget,
  ): Promise<LeafComposerRecord> {
    const recordTarget = canonicalComposerTarget(target);
    const rows = await connection.query<{ revision: string; state: unknown }>(
      `SELECT revision::text,state FROM leaf_foundation.composer_records
      WHERE tenant_id=$1 AND river_user_id=$2 AND target_key=$3 FOR UPDATE`,
      [owner.tenantId, owner.riverUserId, hash(composerTargetKey(target))],
    );
    if (!rows.rows.length) return { ...recordTarget, revision: 0, state: structuredClone(cleared) };
    const revision = Number(rows.rows[0].revision);
    if (!Number.isSafeInteger(revision) || revision < 1)
      throw new FoundationError('COMPOSER_RECORD_INVALID');
    return { ...recordTarget, revision, state: composerStateSchema.parse(rows.rows[0].state) };
  }

  private async write(
    connection: PoolClient,
    owner: AuthContext,
    record: LeafComposerRecord,
  ): Promise<void> {
    if (!Number.isSafeInteger(record.revision) || record.revision < 1)
      throw new FoundationError('COMPOSER_REVISION_INVALID');
    await connection.query(
      `INSERT INTO leaf_foundation.composer_records (tenant_id,river_user_id,target_key,target,revision,state)
      VALUES($1,$2,$3,$4::jsonb,$5,$6::jsonb) ON CONFLICT(tenant_id,river_user_id,target_key)
      DO UPDATE SET revision=EXCLUDED.revision,state=EXCLUDED.state,updated_at=clock_timestamp()`,
      [
        owner.tenantId,
        owner.riverUserId,
        hash(composerTargetKey(record)),
        JSON.stringify(canonicalComposerTarget(record)),
        record.revision,
        JSON.stringify(record.state),
      ],
    );
  }

  private async operation(
    context: AuthContext,
    operationId: string,
    payload: unknown,
    targets: LeafComposerTarget[],
    run: (connection: PoolClient) => Promise<LeafComposerRecord[]>,
  ): Promise<LeafComposerAcknowledgement> {
    return this.transaction(context, async (connection) => {
      for (const target of targets) await this.authorize(connection, context, target);
      const payloadHash = hash(JSON.stringify(payload));
      const prior = await connection.query<{
        payload_hash: string;
        acknowledgement: LeafComposerAcknowledgement;
      }>(
        `SELECT payload_hash,acknowledgement FROM leaf_foundation.composer_operations
        WHERE tenant_id=$1 AND river_user_id=$2 AND operation_id=$3`,
        [context.tenantId, context.riverUserId, operationId],
      );
      if (prior.rows.length) {
        if (prior.rows[0].payload_hash !== payloadHash)
          throw new FoundationError('IDEMPOTENCY_CONFLICT');
        const acknowledgement = composerAcknowledgementSchema.parse(prior.rows[0].acknowledgement);
        const allowed = new Set(targets.map(composerTargetKey));
        if (
          acknowledgement.operationId !== operationId ||
          acknowledgement.records.some((record) => !allowed.has(composerTargetKey(record)))
        )
          throw new FoundationError('COMPOSER_ACK_INVALID');
        return acknowledgement;
      }
      const records = await run(connection);
      for (const target of targets) await this.authorize(connection, context, target);
      const acknowledgement = { operationId, records };
      await connection.query(
        `INSERT INTO leaf_foundation.composer_operations(tenant_id,river_user_id,operation_id,payload_hash,acknowledgement)
        VALUES($1,$2,$3,$4,$5::jsonb)`,
        [
          context.tenantId,
          context.riverUserId,
          operationId,
          payloadHash,
          JSON.stringify(acknowledgement),
        ],
      );
      return acknowledgement;
    });
  }

  async save(context: AuthContext, value: unknown): Promise<LeafComposerAcknowledgement> {
    const parsed = composerMutationSchema.safeParse(value);
    if (!parsed.success) throw new FoundationError('COMPOSER_STATE_INVALID');
    const input = { ...parsed.data, ...canonicalComposerTarget(parsed.data) };
    return this.operation(context, input.operationId, input, [input], async (connection) => {
      await this.validateFiles(context, input.state);
      const prior = await this.read(connection, context, input);
      if (prior.revision !== input.expectedRevision)
        throw new FoundationError('COMPOSER_REVISION_CONFLICT');
      const record = {
        ...(input.clientId ? { clientId: input.clientId } : {}),
        room: input.room,
        slot: input.slot,
        revision: prior.revision + 1,
        state: input.state,
      };
      await this.write(connection, context, record);
      return [record];
    });
  }

  async move(context: AuthContext, value: unknown): Promise<LeafComposerAcknowledgement> {
    const parsed = composerMoveSchema.safeParse(value);
    if (!parsed.success) throw new FoundationError('COMPOSER_MOVE_INVALID');
    const input = {
      ...parsed.data,
      from: { ...parsed.data.from, ...canonicalComposerTarget(parsed.data.from) },
      to: { ...parsed.data.to, ...canonicalComposerTarget(parsed.data.to) },
    };
    if (
      composerTargetKey(input.from) === composerTargetKey(input.to) ||
      JSON.stringify(input.from.room) !== JSON.stringify(input.to.room)
    )
      throw new FoundationError('COMPOSER_MOVE_SCOPE_CONFLICT');
    return this.operation(
      context,
      input.operationId,
      input,
      [input.from, input.to],
      async (connection) => {
        const from = await this.read(connection, context, input.from);
        const to = await this.read(connection, context, input.to);
        if (
          from.revision !== input.from.expectedRevision ||
          to.revision !== input.to.expectedRevision
        )
          throw new FoundationError('COMPOSER_REVISION_CONFLICT');
        await this.validateFiles(context, from.state);
        const records = [
          { ...from, revision: from.revision + 1, state: structuredClone(cleared) },
          { ...to, revision: to.revision + 1, state: from.state },
        ];
        for (const record of records) await this.write(connection, context, record);
        return records;
      },
    );
  }

  async list(context: AuthContext): Promise<LeafComposerRecord[]> {
    return this.transaction(context, async (connection) => {
      const rows = await connection.query<{ target: unknown; revision: string; state: unknown }>(
        `SELECT target,revision::text,state FROM leaf_foundation.composer_records
        WHERE tenant_id=$1 AND river_user_id=$2 ORDER BY target_key`,
        [context.tenantId, context.riverUserId],
      );
      const records: LeafComposerRecord[] = [];
      for (const row of rows.rows) {
        const target = canonicalComposerTarget(composerTargetSchema.parse(row.target));
        try {
          await this.authorize(connection, context, target);
        } catch (error) {
          if (
            error instanceof FoundationError &&
            [
              'COMPOSER_SCOPE_NOT_AUTHORIZED',
              'CONVERSATION_UNSCOPED',
              'CONVERSATION_SCOPE_CONFLICT',
            ].includes(error.code)
          )
            continue;
          throw error;
        }
        const revision = Number(row.revision);
        if (!Number.isSafeInteger(revision) || revision < 1)
          throw new FoundationError('COMPOSER_RECORD_INVALID');
        const state = composerStateSchema.parse(row.state);
        await this.validateFiles(context, state);
        records.push({ ...target, revision, state });
      }
      return records;
    });
  }
}
