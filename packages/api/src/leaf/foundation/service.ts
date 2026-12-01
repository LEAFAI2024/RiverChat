import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { RcConnection } from '@librechat/data-schemas';
import type {
  IdentityFence,
  AuthContext,
  Membership,
  RefreshReason,
  RoomRequest,
  PermissionRequest,
  ScopeRequest,
  SqlConnection,
  SqlPool,
  VerifiedIdentity,
} from './types';
import type { AccessPayload } from './permissions';
import type { AccessClient } from './client';
import { FoundationError, requireId, validateContext } from './types';
import { hasPermission, parseAccess } from './permissions';
import { bootstrapSQL } from './migration';

export const MAX_CACHE_AGE_MS: number = 72 * 60 * 60 * 1000;
export const FRESH_AGE_MS: number = 24 * 60 * 60 * 1000;
export const REFRESH_REASONS: readonly RefreshReason[] = [
  'login',
  'open',
  'foreground',
  'daily',
  'manual',
  'reconnect',
  'high-risk',
];

export interface Snapshot {
  payload: AccessPayload;
  payloadHash: string;
  version: string;
  capturedAt: string;
}
export interface GroupState extends Membership {
  state: 'SYNC_REQUIRED' | 'FRESH' | 'CACHED' | 'STALE' | 'REVOKED' | 'INVALID';
  snapshot?: Snapshot;
  lastError: string | null;
}
export interface RefreshResult {
  success: boolean;
  requestId: string;
  reason: RefreshReason;
  groups: {
    groupId: string;
    success: boolean;
    version?: string;
    errorCode?: string;
  }[];
}
export interface ScopeResult {
  scopeId: string;
  type: 'single' | 'all-group';
  groupIds: string[];
  snapshotVersions: { groupId: string; version: string }[];
  expiresAt: string;
}
export interface SavedRoom extends RoomRequest {
  updatedAt: string;
  state: 'READY' | 'SYNC_REQUIRED' | 'STALE' | 'REVOKED';
}
export interface ProjectIdentityCandidate {
  readonly riverUserId: string;
  readonly leafUserId: string;
  readonly displayName?: string;
  readonly email?: string;
  readonly ambiguousSource: boolean;
}
export interface ProjectIdentityPage {
  readonly items: ProjectIdentityCandidate[];
  readonly coverage: 'complete' | 'partial';
  readonly hasMore: boolean;
  readonly nextRiverUserId: string | null;
}
export type SocialRoomRevocation = {
  id: string;
  tenantId: string;
  riverUserId: string;
  groupId: string;
  revokedAt: Date;
  cursorRoomId: string | null;
  attempts: number;
};
interface GroupRow {
  group_id: string;
  name: string;
  roles: string[];
  membership_revoked_at: Date | null;
  payload: AccessPayload | null;
  payload_hash: string | null;
  version: string | null;
  captured_at: Date | null;
  status: string | null;
  last_error: string | null;
}

export function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** jsonb reorders object keys; canonical serialization keeps source hashes stable across reads. */
export function payloadHash(payload: AccessPayload): string {
  return hash(
    JSON.stringify(payload, function (_key, value: unknown): unknown {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        return Object.fromEntries(
          Object.entries(value).sort(([left], [right]) => {
            if (left < right) return -1;
            if (left > right) return 1;
            return 0;
          }),
        );
      }
      return value;
    }),
  );
}

/** Corruption denies only the affected group; no invalid payload is exposed to consumers. */
export function snapshotGroup(
  row: GroupRow,
  leafUserId: string,
  now: Date,
  cacheMaxAgeMs: number,
): GroupState {
  const group: GroupState = {
    groupId: row.group_id,
    name: row.name,
    roles: row.roles,
    state: 'SYNC_REQUIRED',
    lastError: row.last_error,
  };
  if (row.membership_revoked_at || row.status === 'revoked') return { ...group, state: 'REVOKED' };
  if (row.status === 'invalid') return { ...group, state: 'INVALID' };
  if (row.status !== 'ready') return group;
  if (!row.payload || !row.payload_hash || !row.version || !row.captured_at)
    return {
      ...group,
      state: 'INVALID',
      lastError: 'SNAPSHOT_INTEGRITY_FAILED',
    };

  let payload: AccessPayload;
  try {
    payload = parseAccess(row.payload, leafUserId, row.group_id);
  } catch (error) {
    if (!(error instanceof FoundationError)) throw error;
    return { ...group, state: 'INVALID', lastError: error.code };
  }
  if (payloadHash(payload) !== row.payload_hash)
    return {
      ...group,
      state: 'INVALID',
      lastError: 'SNAPSHOT_INTEGRITY_FAILED',
    };
  const capturedAt = row.captured_at.getTime();
  if (!Number.isFinite(capturedAt))
    return {
      ...group,
      state: 'INVALID',
      lastError: 'SNAPSHOT_INTEGRITY_FAILED',
    };
  const age = now.getTime() - capturedAt;
  let state: GroupState['state'] = age < FRESH_AGE_MS ? 'FRESH' : 'CACHED';
  if (age < 0 || age >= cacheMaxAgeMs) state = 'STALE';
  return {
    ...group,
    state,
    snapshot: {
      payload,
      payloadHash: row.payload_hash,
      version: row.version,
      capturedAt: row.captured_at.toISOString(),
    },
  };
}

/** Context must come from trusted RiverChat authentication, not client identity parameters. */
export class LeafFoundation {
  private readonly now: () => Date;
  private readonly cacheMaxAgeMs: number;
  constructor(
    private readonly options: {
      pool: SqlPool;
      accessClient: AccessClient;
      now?: () => Date;
      cacheMaxAgeMs?: number;
    },
  ) {
    this.now = options.now ?? (() => new Date());
    this.cacheMaxAgeMs = options.cacheMaxAgeMs ?? MAX_CACHE_AGE_MS;
    if (
      !Number.isInteger(this.cacheMaxAgeMs) ||
      this.cacheMaxAgeMs < 1 ||
      this.cacheMaxAgeMs > MAX_CACHE_AGE_MS
    ) {
      throw new FoundationError('INVALID_CACHE_POLICY');
    }
  }

  private owner(context: AuthContext): string[] {
    return [context.tenantId, context.riverUserId];
  }

  private async transaction<T>(run: (connection: SqlConnection) => Promise<T>): Promise<T> {
    const connection = await this.options.pool.connect();
    try {
      await connection.query('BEGIN');
      const result = await run(connection);
      await connection.query('COMMIT');
      return result;
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  }

  private async readOnlyTransaction<T>(run: (connection: SqlConnection) => Promise<T>): Promise<T> {
    const connection = await this.options.pool.connect();
    try {
      await connection.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const result = await run(connection);
      await connection.query('COMMIT');
      return result;
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  }

  private async lock(connection: SqlConnection, context: AuthContext): Promise<void> {
    validateContext(context);
    await connection.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      JSON.stringify(['leaf-foundation', context.tenantId, context.riverUserId]),
    ]);
  }

  private async authenticate(
    connection: SqlConnection,
    context: AuthContext,
    holdSession = false,
  ): Promise<void> {
    const result = await connection.query<{ leaf_user_id: string }>(
      `
      SELECT i.leaf_user_id FROM leaf_foundation.identities i
      JOIN leaf_foundation.sessions s USING (tenant_id, river_user_id)
      WHERE i.tenant_id=$1 AND i.river_user_id=$2 AND i.leaf_user_id=$3
        AND s.session_hash=$4 AND s.revoked_at IS NULL AND s.expires_at>$5${holdSession ? ' FOR SHARE OF s' : ''}`,
      [...this.owner(context), context.leafUserId, hash(context.sessionId), this.now()],
    );
    if (result.rows.length !== 1) throw new FoundationError('SESSION_INVALID');
  }

  private async audit(
    connection: SqlConnection,
    context: AuthContext,
    event: string,
    groupId: string | null = null,
    errorCode: string | null = null,
  ): Promise<void> {
    await connection.query(
      `INSERT INTO leaf_foundation.audits
      (tenant_id,river_user_id,session_hash,event,group_id,error_code) VALUES ($1,$2,$3,$4,$5,$6)`,
      [...this.owner(context), hash(context.sessionId), event, groupId, errorCode],
    );
  }

  async bootstrap(): Promise<void> {
    await this.transaction(async (connection) => {
      await connection.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('leaf-foundation-migration',0))",
      );
      await connection.query(bootstrapSQL);
    });
  }

  private async enqueueSocialRoomRevocation(
    connection: SqlConnection,
    input: { tenantId: string; riverUserId: string; groupId: string; revokedAt: Date },
  ): Promise<void> {
    await connection.query(
      `INSERT INTO leaf_foundation.social_room_revocations
        (tenant_id,river_user_id,group_id,revoked_at)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (tenant_id,river_user_id,group_id,revoked_at) DO NOTHING`,
      [input.tenantId, input.riverUserId, input.groupId, input.revokedAt],
    );
  }

  /**
   * Atomically claims a bounded batch of permission revocations. Expired leases are
   * reclaimable by another API replica; the OpenIM side effect is idempotently observed.
   */
  async claimSocialRoomRevocations(input: {
    limit: number;
    leaseMs: number;
  }): Promise<SocialRoomRevocation[]> {
    if (
      !Number.isSafeInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > 100 ||
      !Number.isSafeInteger(input.leaseMs) ||
      input.leaseMs < 1_000 ||
      input.leaseMs > 600_000
    ) {
      throw new FoundationError('INVALID_SOCIAL_REVOCATION_CLAIM');
    }
    return this.transaction(async (connection) => {
      const result = await connection.query<{
        id: string;
        tenant_id: string;
        river_user_id: string;
        group_id: string;
        revoked_at: Date;
        cursor_room_id: string | null;
        attempts: number;
      }>(
        `WITH candidates AS (
           SELECT id FROM leaf_foundation.social_room_revocations
           WHERE status <> 'complete' AND available_at <= clock_timestamp()
             AND (lease_until IS NULL OR lease_until <= clock_timestamp())
           ORDER BY id FOR UPDATE SKIP LOCKED LIMIT $1
         )
         UPDATE leaf_foundation.social_room_revocations AS event
         SET status='processing', lease_until=clock_timestamp()+($2::text || ' milliseconds')::interval,
             attempts=event.attempts+1
         FROM candidates WHERE event.id=candidates.id
         RETURNING event.id::text,event.tenant_id,event.river_user_id,event.group_id,
           event.revoked_at,event.cursor_room_id,event.attempts`,
        [input.limit, input.leaseMs],
      );
      return result.rows.map((row) => ({
        id: row.id,
        tenantId: row.tenant_id,
        riverUserId: row.river_user_id,
        groupId: row.group_id,
        revokedAt: row.revoked_at,
        cursorRoomId: row.cursor_room_id,
        attempts: row.attempts,
      }));
    });
  }

  /** A successful LEAF login can restore access before an older removal event is handled. */
  async hasActiveSocialGroupMembership(input: {
    tenantId: string;
    riverUserId: string;
    groupId: string;
  }): Promise<boolean> {
    const result = await this.options.pool.connect();
    try {
      const rows = await result.query<{ active: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM leaf_foundation.memberships
           WHERE tenant_id=$1 AND river_user_id=$2 AND group_id=$3 AND revoked_at IS NULL
         ) AS active`,
        [input.tenantId, input.riverUserId, input.groupId],
      );
      return rows.rows[0]?.active === true;
    } finally {
      result.release();
    }
  }

  /** Serializes one room-membership side effect with LEAF membership revocation/restoration. */
  async withSocialGroupMembershipLock<T>(
    input: { tenantId: string; riverUserId: string; groupId: string },
    operation: (active: boolean) => Promise<T>,
  ): Promise<T> {
    requireId(input.tenantId);
    requireId(input.riverUserId);
    requireId(input.groupId);
    return this.transaction(async (connection) => {
      await connection.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        JSON.stringify(['leaf-foundation', input.tenantId, input.riverUserId]),
      ]);
      const result = await connection.query<{ revoked_at: Date | null }>(
        `SELECT revoked_at FROM leaf_foundation.memberships
         WHERE tenant_id=$1 AND river_user_id=$2 AND group_id=$3 FOR UPDATE`,
        [input.tenantId, input.riverUserId, input.groupId],
      );
      const active = result.rows.length === 1 && result.rows[0].revoked_at === null;
      return operation(active);
    });
  }

  async continueSocialRoomRevocation(input: {
    id: string;
    cursorRoomId: string | null;
  }): Promise<boolean> {
    const result = await this.options.pool.connect();
    try {
      const updated = await result.query(
        `UPDATE leaf_foundation.social_room_revocations
         SET status='pending',cursor_room_id=$2,available_at=clock_timestamp(),lease_until=NULL,
             last_error_code=NULL
         WHERE id=$1 AND status='processing'`,
        [input.id, input.cursorRoomId],
      );
      return updated.rowCount === 1;
    } finally {
      result.release();
    }
  }

  async retrySocialRoomRevocation(input: { id: string; errorCode: string }): Promise<boolean> {
    if (!/^[A-Z][A-Z0-9_]{0,95}$/.test(input.errorCode))
      throw new FoundationError('INVALID_SOCIAL_REVOCATION_ERROR_CODE');
    const result = await this.options.pool.connect();
    try {
      const updated = await result.query(
        `UPDATE leaf_foundation.social_room_revocations
         SET status='pending',available_at=clock_timestamp()+
             (LEAST(300000,1000*power(2,LEAST(attempts,8)))::text || ' milliseconds')::interval,
             lease_until=NULL,last_error_code=$2
         WHERE id=$1 AND status='processing'`,
        [input.id, input.errorCode],
      );
      return updated.rowCount === 1;
    } finally {
      result.release();
    }
  }

  async completeSocialRoomRevocation(id: string): Promise<boolean> {
    const result = await this.options.pool.connect();
    try {
      const updated = await result.query(
        `UPDATE leaf_foundation.social_room_revocations
         SET status='complete',completed_at=clock_timestamp(),lease_until=NULL,last_error_code=NULL
         WHERE id=$1 AND status='processing'`,
        [id],
      );
      return updated.rowCount === 1;
    } finally {
      result.release();
    }
  }

  private async persistGroupAccessRevocation(input: {
    tenantId: string;
    riverUserId: string;
    leafUserId: string;
    groupId: string;
  }): Promise<void> {
    await this.transaction(async (connection) => {
      await connection.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        JSON.stringify(['leaf-foundation', input.tenantId, input.riverUserId]),
      ]);
      const identity = await connection.query<{ leaf_user_id: string }>(
        'SELECT leaf_user_id FROM leaf_foundation.identities WHERE tenant_id=$1 AND river_user_id=$2',
        [input.tenantId, input.riverUserId],
      );
      if (identity.rows[0]?.leaf_user_id !== input.leafUserId) return;
      const now = this.now();
      const revoked = await connection.query<{ group_id: string; revoked_at: Date }>(
        `UPDATE leaf_foundation.memberships SET revoked_at=$4
         WHERE tenant_id=$1 AND river_user_id=$2 AND group_id=$3 AND revoked_at IS NULL
         RETURNING group_id,revoked_at`,
        [input.tenantId, input.riverUserId, input.groupId, now],
      );
      const prior =
        revoked.rows[0] ??
        (
          await connection.query<{ group_id: string; revoked_at: Date }>(
            `SELECT group_id,revoked_at FROM leaf_foundation.memberships
             WHERE tenant_id=$1 AND river_user_id=$2 AND group_id=$3 AND revoked_at IS NOT NULL`,
            [input.tenantId, input.riverUserId, input.groupId],
          )
        ).rows[0];
      if (!prior) return;
      if (revoked.rows.length) {
        await connection.query(
          `UPDATE leaf_foundation.snapshots
           SET status='revoked',payload=NULL,payload_hash=NULL,version=NULL,captured_at=NULL,
               last_error='MEMBERSHIP_REVOKED'
           WHERE tenant_id=$1 AND river_user_id=$2 AND group_id=$3`,
          [input.tenantId, input.riverUserId, input.groupId],
        );
      }
      await this.enqueueSocialRoomRevocation(connection, {
        tenantId: input.tenantId,
        riverUserId: input.riverUserId,
        groupId: input.groupId,
        revokedAt: prior.revoked_at,
      });
    });
  }

  /**
   * Bind an authenticated profile and session. If memberships are omitted, login did not
   * refresh them and existing membership/snapshot state is preserved. An explicit empty
   * membership list is authoritative and revokes all prior memberships.
   */
  async bindSession(
    context: AuthContext,
    identity: VerifiedIdentity,
    expiresAt: Date,
    fence?: IdentityFence,
  ): Promise<void> {
    validateContext(context);
    if (
      identity.leafUserId !== context.leafUserId ||
      !identity.email ||
      typeof identity.name !== 'string' ||
      !Number.isFinite(expiresAt.getTime()) ||
      expiresAt <= this.now() ||
      (identity.memberships !== undefined && !Array.isArray(identity.memberships))
    ) {
      throw new FoundationError('INVALID_IDENTITY_BINDING');
    }
    const ids = new Set<string>();
    for (const group of identity.memberships ?? []) {
      requireId(group.groupId);
      if (
        typeof group.name !== 'string' ||
        !Array.isArray(group.roles) ||
        group.roles.some((role) => typeof role !== 'string' || !role.trim()) ||
        ids.has(group.groupId)
      ) {
        throw new FoundationError('INVALID_MEMBERSHIP');
      }
      ids.add(group.groupId);
    }
    await this.transaction(async (connection) => {
      const membershipsVerified = identity.memberships !== undefined;
      if (membershipsVerified) await this.lock(connection, context);
      await this.assertFence(connection, context, fence);
      if (membershipsVerified) {
        const identityResult = await connection.query<{ leaf_user_id: string }>(
          `INSERT INTO leaf_foundation.identities AS current_identity
          (tenant_id,river_user_id,leaf_user_id,email,name,verified_at) VALUES ($1,$2,$3,$4,$5,$6)
          ON CONFLICT (tenant_id,river_user_id) DO UPDATE
          SET email=EXCLUDED.email,name=EXCLUDED.name,verified_at=EXCLUDED.verified_at
          WHERE current_identity.leaf_user_id=EXCLUDED.leaf_user_id
          RETURNING current_identity.leaf_user_id`,
          [...this.owner(context), context.leafUserId, identity.email, identity.name, this.now()],
        );
        if (identityResult.rows.length !== 1)
          throw new FoundationError('IDENTITY_REBIND_FORBIDDEN');
      } else {
        const inserted = await connection.query<{ leaf_user_id: string }>(
          `INSERT INTO leaf_foundation.identities
          (tenant_id,river_user_id,leaf_user_id,email,name,verified_at) VALUES ($1,$2,$3,$4,$5,$6)
          ON CONFLICT (tenant_id,river_user_id) DO NOTHING
          RETURNING leaf_user_id`,
          [...this.owner(context), context.leafUserId, identity.email, identity.name, this.now()],
        );
        const current =
          inserted.rows[0] ??
          (
            await connection.query<{ leaf_user_id: string }>(
              'SELECT leaf_user_id FROM leaf_foundation.identities WHERE tenant_id=$1 AND river_user_id=$2',
              this.owner(context),
            )
          ).rows[0];
        if (!current || current.leaf_user_id !== context.leafUserId)
          throw new FoundationError('IDENTITY_REBIND_FORBIDDEN');
      }
      if (membershipsVerified) {
        const revoked = await connection.query<{ group_id: string; revoked_at: Date }>(
          `UPDATE leaf_foundation.memberships SET revoked_at=$3
          WHERE tenant_id=$1 AND river_user_id=$2 AND revoked_at IS NULL
            AND NOT (group_id=ANY($4::text[]))
          RETURNING group_id,revoked_at`,
          [...this.owner(context), this.now(), [...ids]],
        );
        for (const membership of revoked.rows) {
          await this.enqueueSocialRoomRevocation(connection, {
            tenantId: context.tenantId,
            riverUserId: context.riverUserId,
            groupId: membership.group_id,
            revokedAt: membership.revoked_at,
          });
        }
        await connection.query(
          `UPDATE leaf_foundation.snapshots SET status='revoked',payload=NULL,payload_hash=NULL,version=NULL,captured_at=NULL,last_error='MEMBERSHIP_REVOKED'
          WHERE tenant_id=$1 AND river_user_id=$2 AND NOT (group_id=ANY($3::text[]))`,
          [...this.owner(context), [...ids]],
        );
      }
      for (const group of identity.memberships ?? []) {
        const previous = await connection.query<{
          roles: string[];
          revoked_at: Date | null;
        }>(
          'SELECT roles,revoked_at FROM leaf_foundation.memberships WHERE tenant_id=$1 AND river_user_id=$2 AND group_id=$3',
          [...this.owner(context), group.groupId],
        );
        if (
          previous.rows.length &&
          (previous.rows[0].revoked_at ||
            JSON.stringify([...previous.rows[0].roles].sort()) !==
              JSON.stringify([...group.roles].sort()))
        ) {
          await connection.query(
            `UPDATE leaf_foundation.snapshots SET status='invalid',payload=NULL,payload_hash=NULL,version=NULL,captured_at=NULL,last_error='MEMBERSHIP_CHANGED'
            WHERE tenant_id=$1 AND river_user_id=$2 AND group_id=$3`,
            [...this.owner(context), group.groupId],
          );
        }
        await connection.query(
          `INSERT INTO leaf_foundation.memberships
          (tenant_id,river_user_id,group_id,name,roles,verified_at) VALUES ($1,$2,$3,$4,$5::jsonb,$6)
          ON CONFLICT (tenant_id,river_user_id,group_id) DO UPDATE SET name=EXCLUDED.name,roles=EXCLUDED.roles,verified_at=EXCLUDED.verified_at,revoked_at=NULL`,
          [
            ...this.owner(context),
            group.groupId,
            group.name,
            JSON.stringify(group.roles),
            this.now(),
          ],
        );
      }
      if (membershipsVerified && identity.memberships && identity.memberships.length > 0) {
        await connection.query(
          `INSERT INTO leaf_foundation.projects AS current_project
            (tenant_id,group_id,source_name,source_scope,last_observed_at)
           SELECT $1, source.group_id, source.name, 'membership_observation', $4
           FROM unnest($2::text[],$3::text[]) AS source(group_id,name)
           ON CONFLICT (tenant_id,group_id) DO UPDATE SET
             source_name=EXCLUDED.source_name,
             source_scope=CASE WHEN current_project.source_scope='authoritative_directory'
               THEN current_project.source_scope ELSE EXCLUDED.source_scope END,
             last_observed_at=EXCLUDED.last_observed_at`,
          [
            context.tenantId,
            identity.memberships.map(({ groupId }) => groupId),
            identity.memberships.map(({ name }) => name),
            this.now(),
          ],
        );
      }
      const session = await connection.query<{ revoked_at: Date | null }>(
        'SELECT revoked_at FROM leaf_foundation.sessions WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3',
        [...this.owner(context), hash(context.sessionId)],
      );
      if (session.rows.length && session.rows[0].revoked_at)
        throw new FoundationError('REVOKED_SESSION_REUSE');
      await connection.query(
        `INSERT INTO leaf_foundation.sessions (tenant_id,river_user_id,session_hash,expires_at)
        VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id,river_user_id,session_hash) DO UPDATE SET expires_at=EXCLUDED.expires_at`,
        [...this.owner(context), hash(context.sessionId), expiresAt],
      );
      await this.audit(connection, context, 'login');
      fence?.assertActive();
    });
  }

  private async assertFence(
    connection: SqlConnection,
    context: AuthContext,
    fence?: IdentityFence,
  ): Promise<void> {
    if (!fence) return;
    fence.assertActive();
    const current = await connection.query<{ generation: string }>(
      `SELECT generation::text FROM leaf_foundation.identity_leases
      WHERE tenant_id=$1 AND leaf_user_id=$2 FOR UPDATE`,
      [context.tenantId, context.leafUserId],
    );
    if (current.rows.length !== 1 || current.rows[0].generation !== fence.generation)
      throw new FoundationError('IDENTITY_LEASE_SUPERSEDED');
    fence.assertActive();
  }

  private async readGroups(connection: SqlConnection, context: AuthContext): Promise<GroupState[]> {
    const rows = await connection.query<GroupRow>(
      `SELECT m.group_id,m.name,m.roles,m.revoked_at AS membership_revoked_at,
      s.payload,s.payload_hash,s.version,s.captured_at,s.status,s.last_error
      FROM leaf_foundation.memberships m LEFT JOIN leaf_foundation.snapshots s USING (tenant_id,river_user_id,group_id)
      WHERE m.tenant_id=$1 AND m.river_user_id=$2 ORDER BY m.group_id`,
      this.owner(context),
    );
    const now = this.now();
    return rows.rows.map((row) => snapshotGroup(row, context.leafUserId, now, this.cacheMaxAgeMs));
  }

  /** Caller must hold the foundation lock for this actor in the same transaction. */
  async selectedSnapshotUsable(
    connection: RcConnection,
    actor: { tenantId: string; riverUserId: string; leafUserId: string },
    projectId: string,
  ): Promise<boolean> {
    const result = await connection.query<GroupRow>(
      `SELECT m.group_id,m.name,m.roles,m.revoked_at AS membership_revoked_at,
       s.payload,s.payload_hash,s.version,s.captured_at,s.status,s.last_error
       FROM leaf_foundation.memberships m JOIN leaf_foundation.snapshots s
         USING (tenant_id,river_user_id,group_id)
       WHERE m.tenant_id=$1 AND m.river_user_id=$2 AND m.group_id=$3
       FOR SHARE OF m,s`,
      [actor.tenantId, actor.riverUserId, projectId],
    );
    if (result.rows.length !== 1) return false;
    const group = snapshotGroup(result.rows[0], actor.leafUserId, this.now(), this.cacheMaxAgeMs);
    return !!group.snapshot && ['FRESH', 'CACHED'].includes(group.state);
  }

  /** Verify an offline recipient's current Group read right without borrowing the sender's session. */
  async verifyUserGroupRead(
    recipient: { tenantId: string; userId: string },
    groupId: string,
    permission: PermissionRequest,
  ): Promise<boolean> {
    requireId(recipient.tenantId);
    requireId(recipient.userId);
    requireId(groupId);
    if (
      !permission ||
      permission.capability !== 'read' ||
      typeof permission.moduleCode !== 'string' ||
      !permission.moduleCode ||
      permission.moduleCode.trim() !== permission.moduleCode ||
      (permission.featureCode !== undefined &&
        (typeof permission.featureCode !== 'string' ||
          !permission.featureCode ||
          permission.featureCode.trim() !== permission.featureCode))
    ) {
      throw new FoundationError('INVALID_PERMISSION');
    }
    return this.verifyUserGroupAccess(recipient, groupId, permission);
  }

  /** Verifies site membership; a supplied LEAF identity must match the current binding. */
  async verifyUserGroupAccess(
    recipient: { tenantId: string; userId: string; leafUserId?: string },
    groupId: string,
    permission?: PermissionRequest,
  ): Promise<boolean> {
    const { tenantId, userId, leafUserId: expectedLeafUserId } = recipient;
    requireId(tenantId);
    requireId(userId);
    if (expectedLeafUserId !== undefined) requireId(expectedLeafUserId);
    requireId(groupId);
    const lookup = async (): Promise<string | null> =>
      this.readOnlyTransaction(async (connection) => {
        const result = await connection.query<{ leaf_user_id: string }>(
          `SELECT i.leaf_user_id FROM leaf_foundation.identities i
          JOIN leaf_foundation.memberships m USING (tenant_id,river_user_id)
          WHERE i.tenant_id=$1 AND i.river_user_id=$2 AND m.group_id=$3
            AND m.revoked_at IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM leaf_foundation.identities other
              WHERE other.leaf_user_id=i.leaf_user_id AND other.tenant_id<>i.tenant_id
            )`,
          [tenantId, userId, groupId],
        );
        if (result.rows.length > 1) throw new FoundationError('AMBIGUOUS_IDENTITY');
        return result.rows[0]?.leaf_user_id ?? null;
      });
    const leafUserId = await lookup();
    if (!leafUserId || (expectedLeafUserId !== undefined && leafUserId !== expectedLeafUserId))
      return false;
    let payload: AccessPayload;
    try {
      payload = parseAccess(
        await this.options.accessClient.getUserAccess(leafUserId, groupId),
        leafUserId,
        groupId,
      );
    } catch (error) {
      if (error instanceof FoundationError && error.code === 'ACCESS_NO_GROUP_ACCESS') {
        await this.persistGroupAccessRevocation({
          tenantId,
          riverUserId: userId,
          leafUserId,
          groupId,
        });
        return false;
      }
      throw error;
    }
    if (permission && !hasPermission(payload, permission)) return false;
    return (await lookup()) === leafUserId;
  }

  /** Read-only membership and AccessRight check for administrative assignment validation. */
  async verifyUserGroupAccessReadOnly(
    recipient: { tenantId: string; userId: string; leafUserId: string },
    groupId: string,
  ): Promise<boolean> {
    const { tenantId, userId, leafUserId: expectedLeafUserId } = recipient;
    requireId(tenantId);
    requireId(userId);
    requireId(expectedLeafUserId);
    requireId(groupId);
    const lookup = async (): Promise<string | null> =>
      this.readOnlyTransaction(async (connection) => {
        const result = await connection.query<{ leaf_user_id: string }>(
          `SELECT i.leaf_user_id FROM leaf_foundation.identities i
          JOIN leaf_foundation.memberships m USING (tenant_id,river_user_id)
          WHERE i.tenant_id=$1 AND i.river_user_id=$2 AND i.leaf_user_id=$3
            AND m.group_id=$4 AND m.revoked_at IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM leaf_foundation.identities other
              WHERE other.leaf_user_id=i.leaf_user_id AND other.tenant_id<>i.tenant_id
            )`,
          [tenantId, userId, expectedLeafUserId, groupId],
        );
        if (result.rows.length > 1) throw new FoundationError('AMBIGUOUS_IDENTITY');
        return result.rows[0]?.leaf_user_id ?? null;
      });
    const currentLeafUserId = await lookup();
    if (!currentLeafUserId) return false;
    try {
      parseAccess(
        await this.options.accessClient.getUserAccess(currentLeafUserId, groupId),
        currentLeafUserId,
        groupId,
      );
    } catch (error) {
      if (error instanceof FoundationError && error.code === 'ACCESS_NO_GROUP_ACCESS') return false;
      throw error;
    }
    return (await lookup()) === currentLeafUserId;
  }

  /** Lists verified tenant identities as candidates; current project access is checked separately. */
  async listProjectIdentityCandidates(input: {
    tenantId: string;
    afterRiverUserId: string | null;
    limit: number;
    search: string;
  }): Promise<ProjectIdentityPage> {
    const { tenantId, afterRiverUserId, limit, search } = input;
    requireId(tenantId);
    if (
      (afterRiverUserId !== null && !/^[a-f\d]{24}$/i.test(afterRiverUserId)) ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 200 ||
      typeof search !== 'string' ||
      search.length > 100 ||
      search.trim() !== search ||
      search !== search.toLowerCase()
    ) {
      throw new FoundationError('CONTACTS_DIRECTORY_QUERY_INVALID');
    }
    return this.readOnlyTransaction(async (connection) => {
      const result = await connection.query<{
        river_user_id: string;
        leaf_user_id: string;
        name: string | null;
        email: string | null;
        ambiguous_source: boolean;
      }>(
        `SELECT i.river_user_id,i.leaf_user_id,i.name,i.email,
           EXISTS (
             SELECT 1 FROM leaf_foundation.identities other
             WHERE (other.leaf_user_id=i.leaf_user_id
                    AND (other.tenant_id<>i.tenant_id OR other.river_user_id<>i.river_user_id))
                OR (other.river_user_id=i.river_user_id AND other.tenant_id<>i.tenant_id)
           ) AS ambiguous_source
         FROM leaf_foundation.identities i
         WHERE i.tenant_id=$1 AND i.verified_at IS NOT NULL
           AND ($2::text IS NULL OR (i.river_user_id COLLATE "C") > ($2::text COLLATE "C"))
           AND ($4::text = '' OR position($4::text in lower(coalesce(i.name,''))) > 0
                OR position($4::text in lower(coalesce(i.email,''))) > 0)
         ORDER BY i.river_user_id COLLATE "C"
         LIMIT $3`,
        [tenantId, afterRiverUserId, limit + 1, search],
      );
      const hasMore = result.rows.length > limit;
      const rows = hasMore ? result.rows.slice(0, limit) : result.rows;
      let incomplete = false;
      const items = rows.map((row) => {
        requireId(row.river_user_id);
        requireId(row.leaf_user_id);
        if (row.ambiguous_source) incomplete = true;
        return {
          riverUserId: row.river_user_id,
          leafUserId: row.leaf_user_id,
          ...(typeof row.name === 'string' && row.name.trim()
            ? { displayName: row.name.trim() }
            : {}),
          ...(typeof row.email === 'string' && row.email.trim() ? { email: row.email.trim() } : {}),
          ambiguousSource: row.ambiguous_source,
        };
      });
      return {
        items,
        coverage: incomplete ? 'partial' : 'complete',
        hasMore,
        nextRiverUserId: hasMore ? rows[rows.length - 1].river_user_id : null,
      };
    });
  }

  /** Checks a tenant identity against live AccessRight and rejects cross-tenant source collisions. */
  async verifyDirectoryProjectAccess(input: {
    tenantId: string;
    riverUserId: string;
    leafUserId: string;
    groupId: string;
    requireIdentity: boolean;
  }): Promise<boolean> {
    const { tenantId, riverUserId, leafUserId, groupId, requireIdentity } = input;
    requireId(tenantId);
    requireId(riverUserId);
    requireId(leafUserId);
    requireId(groupId);
    const readIdentityState = async () =>
      this.readOnlyTransaction(async (connection) => {
        const result = await connection.query<{
          tenant_id: string;
          river_user_id: string;
          leaf_user_id: string;
        }>(
          `SELECT tenant_id,river_user_id,leaf_user_id
           FROM leaf_foundation.identities
           WHERE river_user_id=$1 OR leaf_user_id=$2`,
          [riverUserId, leafUserId],
        );
        const rows = result.rows;
        const hasExact = rows.some(
          (row) =>
            row.tenant_id === tenantId &&
            row.river_user_id === riverUserId &&
            row.leaf_user_id === leafUserId,
        );
        const conflict = rows.some(
          (row) =>
            (row.river_user_id === riverUserId &&
              (row.tenant_id !== tenantId || row.leaf_user_id !== leafUserId)) ||
            (row.leaf_user_id === leafUserId &&
              (row.tenant_id !== tenantId || row.river_user_id !== riverUserId)),
        );
        if (conflict) throw new FoundationError('AMBIGUOUS_IDENTITY');
        return hasExact;
      });
    const initialIdentity = await readIdentityState();
    if (requireIdentity && !initialIdentity) throw new FoundationError('CONTACTS_IDENTITY_MISSING');
    let hasAccess = false;
    try {
      const payload = parseAccess(
        await this.options.accessClient.getUserAccess(leafUserId, groupId),
        leafUserId,
        groupId,
      );
      hasAccess = hasPermission(payload, { moduleCode: 'MODULE__PMS', capability: 'read' });
    } catch (error) {
      if (!(error instanceof FoundationError) || error.code !== 'ACCESS_NO_GROUP_ACCESS')
        throw error;
    }
    const currentIdentity = await readIdentityState();
    if (initialIdentity !== currentIdentity) throw new FoundationError('IDENTITY_CHANGED');
    return hasAccess;
  }

  /** Resolve only current members in this tenant; source IDs are never River user IDs. */
  async recipientBindings(
    tenantId: string,
    groupId: string,
    leafUserIds: string[],
  ): Promise<Array<{ leafUserId: string; riverUserId: string }>> {
    requireId(tenantId);
    requireId(groupId);
    if (leafUserIds.length > 200 || leafUserIds.some((id) => !/^[1-9]\d*$/.test(id))) {
      throw new FoundationError('INVALID_RECIPIENT_SCOPE');
    }
    if (leafUserIds.length === 0) return [];
    return this.readOnlyTransaction(async (connection) => {
      const result = await connection.query<{
        leaf_user_id: string;
        river_user_id: string;
      }>(
        `SELECT i.leaf_user_id, i.river_user_id FROM leaf_foundation.identities i
         JOIN leaf_foundation.memberships m USING (tenant_id, river_user_id)
         WHERE i.tenant_id=$1 AND m.group_id=$2 AND m.revoked_at IS NULL
           AND i.leaf_user_id = ANY($3::text[])
           AND NOT EXISTS (
             SELECT 1 FROM leaf_foundation.identities other
             WHERE other.leaf_user_id=i.leaf_user_id AND other.tenant_id<>i.tenant_id
           )`,
        [tenantId, groupId, leafUserIds],
      );
      return result.rows.map((row) => ({
        leafUserId: row.leaf_user_id,
        riverUserId: row.river_user_id,
      }));
    });
  }

  async listGroups(context: AuthContext): Promise<GroupState[]> {
    return this.transaction(async (connection) => {
      await this.lock(connection, context);
      await this.authenticate(connection, context);
      return (await this.readGroups(connection, context)).filter(
        (group) => group.state !== 'REVOKED',
      );
    });
  }

  /**
   * History reads a committed snapshot without waiting behind a refresh transaction's
   * advisory lock. Refresh keeps that lock while calling the remote Access API; that
   * network latency must not block read-only chat navigation. REPEATABLE READ keeps
   * session validation and snapshot rows on one committed database view.
   */
  async listGroupsForHistory(context: AuthContext): Promise<GroupState[]> {
    validateContext(context);
    return this.readOnlyTransaction(async (connection) => {
      await this.authenticate(connection, context);
      return (await this.readGroups(connection, context)).filter(
        (group) => group.state !== 'REVOKED',
      );
    });
  }

  /** Hold the verified actor and selected Group snapshots through fixed-binding publication. */
  async lockConversationScopeForWrite(
    connection: PoolClient,
    context: AuthContext,
    groupIds: readonly string[],
    authorizeIdentity: () => Promise<void>,
  ): Promise<void> {
    if (groupIds.length === 0 || new Set(groupIds).size !== groupIds.length)
      throw new FoundationError('INVALID_SCOPE');
    for (const id of groupIds) requireId(id);
    await this.lock(connection, context);
    await authorizeIdentity();
    await this.authenticate(connection, context, true);
    for (const id of [...groupIds].sort()) {
      if (!(await this.selectedSnapshotUsable(connection, context, id)))
        throw new FoundationError('CONVERSATION_SCOPE_NOT_USABLE');
    }
  }

  async readWorkspaceContext(
    context: AuthContext,
  ): Promise<{ groups: GroupState[]; room: SavedRoom | null }> {
    validateContext(context);
    return this.readOnlyTransaction(async (connection) => {
      await this.authenticate(connection, context);
      const groups = await this.readGroups(connection, context);
      const result = await connection.query<{
        definition: RoomRequest;
        updated_at: Date;
      }>(
        'SELECT definition,updated_at FROM leaf_foundation.rooms WHERE tenant_id=$1 AND river_user_id=$2',
        this.owner(context),
      );
      const saved = result.rows[0];
      return {
        groups: groups.filter((group) => group.state !== 'REVOKED'),
        room: saved
          ? {
              ...saved.definition,
              updatedAt: saved.updated_at.toISOString(),
              state: this.roomState(groups, saved.definition),
            }
          : null,
      };
    });
  }

  private roomState(groups: GroupState[], request: RoomRequest): SavedRoom['state'] {
    if (
      !['single', 'all-group'].includes(request.type) ||
      !Array.isArray(request.groupIds) ||
      request.groupIds.length === 0 ||
      new Set(request.groupIds).size !== request.groupIds.length ||
      (request.type === 'single' && request.groupIds.length !== 1)
    )
      throw new FoundationError('INVALID_ROOM');
    const selected = request.groupIds.map((id) => groups.find((group) => group.groupId === id));
    if (selected.some((group) => !group || group.state === 'REVOKED')) return 'REVOKED';
    if (selected.some((group) => group?.state === 'STALE')) return 'STALE';
    if (selected.some((group) => !group?.snapshot || !['FRESH', 'CACHED'].includes(group.state)))
      return 'SYNC_REQUIRED';
    return 'READY';
  }

  /** Selection is conversation context only; consumers must authorize every resource separately. */
  async selectRoom(context: AuthContext, request: RoomRequest): Promise<SavedRoom> {
    const outcome = await this.transaction(async (connection) => {
      await this.lock(connection, context);
      // Bridge logout updates this row without taking the foundation advisory lock.
      await this.authenticate(connection, context, true);
      const state = this.roomState(await this.readGroups(connection, context), request);
      if (state !== 'READY') {
        await this.audit(connection, context, 'room:denied', null, state);
        return { error: `ROOM_${state}` };
      }
      const room: SavedRoom = {
        type: request.type,
        groupIds: [...request.groupIds],
        updatedAt: this.now().toISOString(),
        state,
      };
      await connection.query(
        `INSERT INTO leaf_foundation.rooms (tenant_id,river_user_id,definition,updated_at)
        VALUES ($1,$2,$3::jsonb,$4) ON CONFLICT (tenant_id,river_user_id) DO UPDATE SET definition=EXCLUDED.definition,updated_at=EXCLUDED.updated_at`,
        [
          ...this.owner(context),
          JSON.stringify({ type: room.type, groupIds: room.groupIds }),
          this.now(),
        ],
      );
      await this.audit(connection, context, 'room:selected');
      return { room };
    });
    if (outcome.error !== undefined) throw new FoundationError(outcome.error);
    return outcome.room;
  }

  /** A saved room can be stale or incomplete after relogin and conveys no resource authorization. */
  async getSavedRoom(context: AuthContext): Promise<SavedRoom | null> {
    return this.transaction(async (connection) => {
      await this.lock(connection, context);
      await this.authenticate(connection, context);
      const result = await connection.query<{
        definition: RoomRequest;
        updated_at: Date;
      }>(
        'SELECT definition,updated_at FROM leaf_foundation.rooms WHERE tenant_id=$1 AND river_user_id=$2',
        this.owner(context),
      );
      if (result.rows.length === 0) return null;
      const saved = result.rows[0];
      const state = this.roomState(await this.readGroups(connection, context), saved.definition);
      return {
        ...saved.definition,
        updatedAt: saved.updated_at.toISOString(),
        state,
      };
    });
  }

  async refresh(
    context: AuthContext,
    reason: RefreshReason,
    options: { requestId: string; groupIds?: string[]; fence?: IdentityFence },
  ): Promise<RefreshResult> {
    requireId(options.requestId);
    if (!REFRESH_REASONS.includes(reason)) throw new FoundationError('INVALID_REFRESH_REASON');
    return this.transaction(async (connection) => {
      await this.lock(connection, context);
      await this.authenticate(connection, context);
      await this.assertFence(connection, context, options.fence);
      const memberships = await connection.query<{ group_id: string }>(
        'SELECT group_id FROM leaf_foundation.memberships WHERE tenant_id=$1 AND river_user_id=$2 AND revoked_at IS NULL ORDER BY group_id',
        this.owner(context),
      );
      const allowed = new Set(memberships.rows.map((row) => row.group_id));
      const ids = options.groupIds === undefined ? [...allowed] : options.groupIds;
      if (
        !Array.isArray(ids) ||
        (ids.length === 0 && options.groupIds !== undefined) ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => !allowed.has(id))
      ) {
        throw new FoundationError('INVALID_REFRESH_SCOPE');
      }
      const requestHash = hash(JSON.stringify([reason, [...ids].sort(), hash(context.sessionId)]));
      const existing = await connection.query<{
        request_hash: string;
        result: RefreshResult | null;
      }>(
        'SELECT request_hash,result FROM leaf_foundation.jobs WHERE tenant_id=$1 AND river_user_id=$2 AND job_id=$3',
        [...this.owner(context), options.requestId],
      );
      if (existing.rows.length) {
        if (existing.rows[0].request_hash !== requestHash)
          throw new FoundationError('IDEMPOTENCY_CONFLICT');
        if (reason === 'high-risk') throw new FoundationError('HIGH_RISK_RECHECK_REPLAY');
        if (!existing.rows[0].result) throw new FoundationError('INCOMPLETE_SYNC_JOB');
        return existing.rows[0].result;
      }
      await connection.query(
        `INSERT INTO leaf_foundation.jobs (tenant_id,river_user_id,job_id,request_hash,reason,started_at)
        VALUES ($1,$2,$3,$4,$5,$6)`,
        [...this.owner(context), options.requestId, requestHash, reason, this.now()],
      );
      const results = new Map<string, RefreshResult['groups'][number]>();
      const freshGroups = new Map<string, string>();
      if (reason === 'open') {
        const currentGroups = await this.readGroups(connection, context);
        for (const group of currentGroups) {
          if (group.state === 'FRESH' && group.snapshot)
            freshGroups.set(group.groupId, group.snapshot.version);
        }
      }
      const idsToFetch = ids.filter((groupId) => !freshGroups.has(groupId));
      for (const groupId of ids) {
        const version = freshGroups.get(groupId);
        if (!version) continue;
        results.set(groupId, { groupId, success: true, version });
        await this.audit(connection, context, `refresh:${reason}:cached`, groupId);
      }
      // Fetch independent group snapshots in small parallel batches. Writes remain ordered
      // under the identity fence, but network latency no longer accumulates per group.
      for (let start = 0; start < idsToFetch.length; start += 3) {
        const batch = idsToFetch.slice(start, start + 3);
        const fetched = await Promise.all(
          batch.map(async (groupId) => {
            try {
              return {
                raw: await this.options.accessClient.getUserAccess(context.leafUserId, groupId),
              };
            } catch (error) {
              return { error };
            }
          }),
        );
        for (let index = 0; index < batch.length; index += 1) {
          const groupId = batch[index];
          let payload: AccessPayload;
          try {
            if ('error' in fetched[index]) throw fetched[index].error;
            payload = parseAccess(fetched[index].raw, context.leafUserId, groupId);
          } catch (error) {
            const code = error instanceof FoundationError ? error.code : 'ACCESS_TRANSPORT_FAILED';
            const preserved = [
              'ACCESS_TRANSPORT_FAILED',
              'ACCESS_SERVICE_AUTH_FAILED',
              'ACCESS_SECRET_UNAVAILABLE',
            ].includes(code);
            if (!preserved) {
              await connection.query(
                `INSERT INTO leaf_foundation.snapshots
              (tenant_id,river_user_id,group_id,status,last_error,last_attempt_at) VALUES ($1,$2,$3,$4,$5,$6)
              ON CONFLICT (tenant_id,river_user_id,group_id) DO UPDATE SET status=EXCLUDED.status,payload=NULL,payload_hash=NULL,version=NULL,captured_at=NULL,last_error=EXCLUDED.last_error,last_attempt_at=EXCLUDED.last_attempt_at`,
                [
                  ...this.owner(context),
                  groupId,
                  code === 'ACCESS_REVOKED' ? 'revoked' : 'invalid',
                  code,
                  this.now(),
                ],
              );
            } else {
              await connection.query(
                `UPDATE leaf_foundation.snapshots SET last_error=$4,last_attempt_at=$5
              WHERE tenant_id=$1 AND river_user_id=$2 AND group_id=$3`,
                [...this.owner(context), groupId, code, this.now()],
              );
            }
            await this.audit(connection, context, `refresh:${reason}:failed`, groupId, code);
            results.set(groupId, { groupId, success: false, errorCode: code });
            continue;
          }
          const timestamp = this.now();
          const sourceHash = payloadHash(payload);
          const version = `AR-${timestamp.toISOString()}-${sourceHash.slice(0, 16)}`;
          await connection.query(
            `INSERT INTO leaf_foundation.snapshots
          (tenant_id,river_user_id,group_id,payload,payload_hash,version,captured_at,status,last_attempt_at)
          VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,'ready',$7)
          ON CONFLICT (tenant_id,river_user_id,group_id) DO UPDATE SET payload=EXCLUDED.payload,payload_hash=EXCLUDED.payload_hash,version=EXCLUDED.version,captured_at=EXCLUDED.captured_at,status='ready',last_error=NULL,last_attempt_at=EXCLUDED.last_attempt_at`,
            [
              ...this.owner(context),
              groupId,
              JSON.stringify(payload),
              sourceHash,
              version,
              timestamp,
            ],
          );
          await this.audit(connection, context, `refresh:${reason}:success`, groupId);
          results.set(groupId, { groupId, success: true, version });
        }
      }
      const groups = ids.flatMap((groupId) => {
        const group = results.get(groupId);
        return group ? [group] : [];
      });
      const result: RefreshResult = {
        success: groups.every((group) => group.success),
        requestId: options.requestId,
        reason,
        groups,
      };
      await this.authenticate(connection, context);
      if (groups.length === 0) await this.audit(connection, context, `refresh:${reason}:no-groups`);
      await connection.query(
        `UPDATE leaf_foundation.jobs SET completed_at=$4,result=$5::jsonb
        WHERE tenant_id=$1 AND river_user_id=$2 AND job_id=$3`,
        [...this.owner(context), options.requestId, this.now(), JSON.stringify(result)],
      );
      options.fence?.assertActive();
      return result;
    });
  }

  /** Resolves locally. Side-effect authorization belongs to an online action-specific adapter.
   * existingConnection must be inside a caller-owned transaction. Its scope/audit
   * writes, including denial audits, remain provisional until that caller commits.
   */
  async createScope(
    context: AuthContext,
    request: ScopeRequest,
    existingConnection?: SqlConnection,
  ): Promise<ScopeResult> {
    // A caller-owned transaction must not wait for a second pooled connection.
    const run = async (connection: SqlConnection) => {
      await this.lock(connection, context);
      await this.authenticate(connection, context);
      let failure: string | undefined;
      if (
        !['single', 'all-group'].includes(request.type) ||
        !Array.isArray(request.groupIds) ||
        request.groupIds.length === 0 ||
        new Set(request.groupIds).size !== request.groupIds.length ||
        (request.type === 'single' && request.groupIds.length !== 1)
      )
        failure = 'INVALID_SCOPE';
      else if (
        !request.permission ||
        !request.permission.moduleCode ||
        (request.permission.featureCode !== undefined && !request.permission.featureCode)
      )
        failure = 'INVALID_PERMISSION';
      else if (!['read', 'analyze', 'draft'].includes(request.permission.capability))
        failure = 'HIGH_RISK_ONLINE_REQUIRED';
      const groups = failure ? [] : await this.readGroups(connection, context);
      const selected = failure
        ? []
        : request.groupIds.map((id) => groups.find((group) => group.groupId === id));
      if (!failure && selected.some((group) => !group || group.state === 'REVOKED'))
        failure = 'GROUP_NOT_AUTHORIZED';
      if (
        !failure &&
        selected.some((group) => !group?.snapshot || !['FRESH', 'CACHED'].includes(group.state))
      )
        failure = 'SNAPSHOT_NOT_USABLE';
      if (
        !failure &&
        selected.some(
          (group) => !group?.snapshot || !hasPermission(group.snapshot.payload, request.permission),
        )
      )
        failure = 'PERMISSION_DENIED';
      if (failure) {
        await this.audit(connection, context, 'scope:denied', null, failure);
        return { error: failure };
      }
      const snapshots = selected.map((group) => {
        if (!group?.snapshot) throw new FoundationError('SNAPSHOT_NOT_USABLE');
        return {
          groupId: group.groupId,
          version: group.snapshot.version,
          capturedAt: group.snapshot.capturedAt,
        };
      });
      const expiry = Math.min(
        ...snapshots.map(
          (snapshot) => new Date(snapshot.capturedAt).getTime() + this.cacheMaxAgeMs,
        ),
      );
      const scope: ScopeResult = {
        scopeId: randomUUID(),
        type: request.type,
        groupIds: [...request.groupIds],
        snapshotVersions: snapshots.map(({ groupId, version }) => ({
          groupId,
          version,
        })),
        expiresAt: new Date(expiry).toISOString(),
      };
      await connection.query(
        `INSERT INTO leaf_foundation.scopes (tenant_id,river_user_id,scope_id,definition,created_at)
        VALUES ($1,$2,$3,$4::jsonb,$5)`,
        [...this.owner(context), scope.scopeId, JSON.stringify(scope), this.now()],
      );
      await this.audit(connection, context, 'scope:created');
      return { scope };
    };
    const outcome = existingConnection
      ? await run(existingConnection)
      : await this.transaction(run);
    if (outcome.error !== undefined) throw new FoundationError(outcome.error);
    return outcome.scope;
  }

  async logout(context: AuthContext): Promise<void> {
    await this.transaction(async (connection) => {
      await this.lock(connection, context);
      await this.authenticate(connection, context);
      await connection.query(
        `UPDATE leaf_foundation.sessions SET revoked_at=$4
        WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3`,
        [...this.owner(context), hash(context.sessionId), this.now()],
      );
      await this.audit(connection, context, 'logout');
    });
  }
}
