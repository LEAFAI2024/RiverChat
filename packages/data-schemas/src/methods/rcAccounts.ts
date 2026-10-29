import { createHash, randomUUID } from 'node:crypto';

/** Plain interfaces keep database-specific types out of the API contract. */
export interface RcAccount {
  id: string;
  tenantId: string;
  projectId: string;
  holderId: string | null;
  version: number;
}

/** A null name means no matching identity was found in the same tenant. */
export interface RcManagementAccount extends RcAccount {
  holderName: string | null;
  projectName: string | null;
}

export interface RcSelectionPreference {
  rcId: string;
  version: number;
}

export interface RcConnection {
  query<T extends object>(
    sql: string,
    parameters?: readonly (string | number | null)[],
  ): Promise<{ rows: T[] }>;
  release(): void;
}

export interface RcPool {
  connect(): Promise<RcConnection>;
}

const validId = (value: string): boolean =>
  typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value;

class RcProvisionSelectionChanged extends Error {
  readonly code = 'RC_PROVISION_SELECTION_CHANGED';
  constructor() {
    super('RC_PROVISION_SELECTION_CHANGED');
  }
}

interface RcRow {
  id: string;
  tenant_id: string;
  project_id: string;
  holder_id: string | null;
  version: number;
}

const toAccount = (row: RcRow): RcAccount => ({
  id: row.id,
  tenantId: row.tenant_id,
  projectId: row.project_id,
  holderId: row.holder_id,
  version: row.version,
});

/** Reads RC assignment metadata scoped to the supplied tenant. */
export function createRcAccountStore(
  pool: RcPool,
  verifySelectedSnapshot?: (
    connection: RcConnection,
    actor: { tenantId: string; riverUserId: string; leafUserId: string },
    projectId: string,
  ) => Promise<boolean>,
) {
  return {
    /** Idempotently provisions one distinct RC for each eligible project membership. */
    async ensureForHolderProjects(
      tenantId: string,
      holderId: string,
      leafUserId: string,
      sessionId: string,
      projectIds: string[],
      selectedProjectId?: string,
    ): Promise<void> {
      if (
        ![tenantId, holderId, leafUserId, sessionId, ...projectIds].every(validId) ||
        new Set(projectIds).size !== projectIds.length ||
        (selectedProjectId !== undefined &&
          (!validId(selectedProjectId) ||
            projectIds.length !== 1 ||
            projectIds[0] !== selectedProjectId))
      )
        throw new Error('INVALID_RC_PROVISION_CONTEXT');
      if (projectIds.length > 0 && !verifySelectedSnapshot)
        throw new Error('RC_PROVISION_SNAPSHOT_NOT_USABLE');
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        if (selectedProjectId !== undefined || verifySelectedSnapshot) {
          // Synchronize with foundation selection and snapshot updates for this actor.
          await connection.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
            JSON.stringify(['leaf-foundation', tenantId, holderId]),
          ]);
        }
        if (selectedProjectId !== undefined) {
          const selected = await connection.query<{
            definition: { type?: unknown; groupIds?: unknown };
          }>(
            `SELECT definition FROM leaf_foundation.rooms
             WHERE tenant_id=$1 AND river_user_id=$2 FOR SHARE`,
            [tenantId, holderId],
          );
          const definition = selected.rows[0]?.definition;
          if (
            selected.rows.length !== 1 ||
            !definition ||
            definition.type !== 'single' ||
            !Array.isArray(definition.groupIds) ||
            definition.groupIds.length !== 1 ||
            definition.groupIds[0] !== selectedProjectId
          )
            throw new RcProvisionSelectionChanged();
        }
        const sessionHash = createHash('sha256').update(sessionId).digest('hex');
        const authorityParams = [tenantId, holderId, sessionHash];
        const bridgeSql = `SELECT leaf_user_id FROM leaf_foundation.bridge_sessions
          WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3
            AND revoked_at IS NULL AND expires_at>clock_timestamp() FOR SHARE`;
        const sessionSql = `SELECT session_hash FROM leaf_foundation.sessions
          WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3
            AND revoked_at IS NULL AND expires_at>clock_timestamp() FOR SHARE`;
        const checkAuthority = async () => {
          const bridge = await connection.query<{ leaf_user_id: string }>(
            bridgeSql,
            authorityParams,
          );
          if (bridge.rows.length !== 1 || bridge.rows[0].leaf_user_id !== leafUserId)
            throw new Error('RC_PROVISION_SESSION_INVALID');
          const session = await connection.query<{ session_hash: string }>(
            sessionSql,
            authorityParams,
          );
          if (session.rows.length !== 1) throw new Error('RC_PROVISION_SESSION_INVALID');
          if (selectedProjectId !== undefined && !verifySelectedSnapshot)
            throw new Error('RC_PROVISION_SNAPSHOT_NOT_USABLE');
          if (verifySelectedSnapshot) {
            for (const projectId of projectIds) {
              if (
                !(await verifySelectedSnapshot(
                  connection,
                  { tenantId, riverUserId: holderId, leafUserId },
                  projectId,
                ))
              )
                throw new Error('RC_PROVISION_SNAPSHOT_NOT_USABLE');
            }
          }
        };
        await checkAuthority();
        const identity = await connection.query<{ leaf_user_id: string }>(
          `SELECT leaf_user_id FROM leaf_foundation.identities
           WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3 FOR SHARE`,
          [tenantId, holderId, leafUserId],
        );
        if (identity.rows.length !== 1) throw new Error('RC_PROVISION_SESSION_INVALID');
        for (const projectId of [...projectIds].sort()) {
          await connection.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
            JSON.stringify(['rc-auto', tenantId, projectId, holderId]),
          ]);
          const ensured = await connection.query<{ id: string | null; ambiguous: boolean }>(
            `WITH eligible AS (
               SELECT 1
               FROM leaf_foundation.identities i
               JOIN leaf_foundation.memberships m USING (tenant_id,river_user_id)
               JOIN leaf_foundation.projects p ON p.tenant_id=m.tenant_id AND p.group_id=m.group_id
               WHERE i.tenant_id=$1 AND i.river_user_id=$4 AND m.group_id=$3
                 AND m.revoked_at IS NULL
               LIMIT 1 FOR SHARE OF i,m
             ), existing AS (
               SELECT rc.id FROM leaf_foundation.rc_auto_origins origin
               JOIN leaf_foundation.rc_accounts rc
                 ON rc.tenant_id=origin.tenant_id AND rc.id=origin.account_id
               WHERE origin.tenant_id=$1 AND origin.project_id=$3 AND origin.user_id=$4
                 AND rc.project_id=$3 AND rc.holder_id=$4 AND EXISTS (SELECT 1 FROM eligible)
               UNION
               SELECT rc.id FROM leaf_foundation.rc_accounts rc
               JOIN leaf_foundation.rc_assignment_events e
                 ON e.tenant_id=rc.tenant_id AND e.account_id=rc.id AND e.project_id=rc.project_id
               WHERE rc.tenant_id=$1 AND rc.project_id=$3 AND rc.holder_id=$4
                 AND rc.version=1 AND e.operation='assign' AND e.from_user_id IS NULL
                 AND e.to_user_id=$4 AND e.resulting_version=rc.version
                 AND EXISTS (SELECT 1 FROM eligible)
                 AND NOT EXISTS (
                   SELECT 1 FROM leaf_foundation.rc_auto_origins own
                   JOIN leaf_foundation.rc_accounts current_rc
                     ON current_rc.tenant_id=own.tenant_id AND current_rc.id=own.account_id
                   WHERE own.tenant_id=$1 AND own.project_id=$3 AND own.user_id=$4
                     AND current_rc.project_id=$3 AND current_rc.holder_id=$4
                 )
             ), ambiguous AS (
               SELECT 1 FROM leaf_foundation.rc_accounts rc
               WHERE rc.tenant_id=$1 AND rc.project_id=$3 AND rc.holder_id=$4
                 AND NOT EXISTS (SELECT 1 FROM existing)
                 AND NOT EXISTS (
                   SELECT 1 FROM leaf_foundation.rc_assignment_events e
                   JOIN leaf_foundation.rc_auto_origins prior
                     ON prior.tenant_id=e.tenant_id AND prior.account_id=e.account_id
                   WHERE e.tenant_id=rc.tenant_id AND e.account_id=rc.id
                     AND e.project_id=rc.project_id AND e.operation='assign'
                     AND e.to_user_id=$4 AND e.resulting_version=rc.version
                     AND e.from_user_id IS NOT NULL AND e.from_user_id<>$4
                     AND prior.user_id<>$4 AND prior.project_id=rc.project_id
                 )
             ), inserted AS (
               INSERT INTO leaf_foundation.rc_accounts (tenant_id,id,project_id,holder_id,version)
               SELECT $1,$2,$3,$4,0 WHERE EXISTS (SELECT 1 FROM eligible)
                 AND NOT EXISTS (SELECT 1 FROM existing) AND NOT EXISTS (SELECT 1 FROM ambiguous)
               RETURNING id
             ), recorded AS (
               INSERT INTO leaf_foundation.rc_auto_origins (tenant_id,project_id,user_id,account_id)
               SELECT $1,$3,$4,id FROM inserted
               RETURNING account_id AS id
             )
             SELECT id, false AS ambiguous FROM recorded
             UNION ALL
             SELECT id, false AS ambiguous FROM existing WHERE NOT EXISTS (SELECT 1 FROM inserted)
             UNION ALL
             SELECT NULL, true AS ambiguous FROM ambiguous LIMIT 1`,
            [tenantId, `RC-${randomUUID()}`, projectId, holderId],
          );
          if (ensured.rows.length === 1 && ensured.rows[0].ambiguous)
            throw new Error('RC_PROVISION_ORIGIN_UNKNOWN');
          if (
            ensured.rows.length !== 1 ||
            typeof ensured.rows[0].id !== 'string' ||
            !validId(ensured.rows[0].id)
          )
            throw new Error('RC_PROVISION_MEMBERSHIP_NOT_CONFIRMED');
        }
        await checkAuthority();
        await connection.query('COMMIT');
      } catch (error) {
        await connection.query('ROLLBACK');
        throw error;
      } finally {
        connection.release();
      }
    },
    /** Returns null only when the tenant-scoped assignment does not exist. */
    async getById(tenantId: string, rcId: string): Promise<RcAccount | null> {
      const connection = await pool.connect();
      try {
        const result = await connection.query<RcRow>(
          `SELECT id,tenant_id,project_id,holder_id,version
           FROM leaf_foundation.rc_accounts
           WHERE tenant_id=$1 AND id=$2`,
          [tenantId, rcId],
        );
        if (result.rows.length > 1) throw new Error('DUPLICATE_RC_ASSIGNMENT');
        return result.rows.length === 0 ? null : toAccount(result.rows[0]);
      } finally {
        connection.release();
      }
    },
    async getSelectionPreference(
      tenantId: string,
      holderId: string,
    ): Promise<RcSelectionPreference | null> {
      if (![tenantId, holderId].every(validId)) throw new Error('INVALID_RC_SELECTION_OWNER');
      const connection = await pool.connect();
      try {
        const result = await connection.query<{ rc_id: string; version: number }>(
          `SELECT rc_id,version FROM leaf_foundation.rc_selection_preferences
           WHERE tenant_id=$1 AND river_user_id=$2`,
          [tenantId, holderId],
        );
        if (result.rows.length > 1) throw new Error('DUPLICATE_RC_SELECTION_PREFERENCE');
        if (result.rows.length === 0) return null;
        const row = result.rows[0];
        if (!validId(row.rc_id) || !Number.isSafeInteger(row.version) || row.version < 0)
          throw new Error('INVALID_RC_SELECTION_PREFERENCE');
        return { rcId: row.rc_id, version: row.version };
      } finally {
        connection.release();
      }
    },
    async setSelectionPreference(
      tenantId: string,
      holderId: string,
      rcId: string,
      version: number,
    ): Promise<boolean> {
      if (
        ![tenantId, holderId, rcId].every(validId) ||
        !Number.isSafeInteger(version) ||
        version < 0
      )
        throw new Error('INVALID_RC_SELECTION_PREFERENCE');
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        const assignment = await connection.query<{ project_id: string }>(
          `SELECT project_id FROM leaf_foundation.rc_accounts
           WHERE tenant_id=$1 AND id=$2 AND holder_id=$3 AND version=$4 FOR SHARE`,
          [tenantId, rcId, holderId, version],
        );
        if (assignment.rows.length !== 1) {
          await connection.query('ROLLBACK');
          return false;
        }
        const saved = await connection.query<{ rc_id: string }>(
          `INSERT INTO leaf_foundation.rc_selection_preferences
             (tenant_id,river_user_id,rc_id,version,updated_at)
           VALUES ($1,$2,$3,$4,clock_timestamp())
           ON CONFLICT (tenant_id,river_user_id) DO UPDATE SET
             rc_id=EXCLUDED.rc_id,version=EXCLUDED.version,updated_at=EXCLUDED.updated_at
           RETURNING rc_id`,
          [tenantId, holderId, rcId, version],
        );
        if (saved.rows.length !== 1 || saved.rows[0].rc_id !== rcId)
          throw new Error('RC_SELECTION_PREFERENCE_NOT_SAVED');
        await connection.query('COMMIT');
        return true;
      } catch (error) {
        await connection.query('ROLLBACK');
        throw error;
      } finally {
        connection.release();
      }
    },
    async listForHolder(tenantId: string, holderId: string): Promise<RcManagementAccount[]> {
      const connection = await pool.connect();
      try {
        const result = await connection.query<RcRow & { project_name: string | null }>(
          `SELECT rc.id,rc.tenant_id,rc.project_id,rc.holder_id,rc.version,p.source_name AS project_name
           FROM leaf_foundation.rc_accounts rc
           LEFT JOIN leaf_foundation.projects p
             ON p.tenant_id=rc.tenant_id AND p.group_id=rc.project_id
           WHERE rc.tenant_id=$1 AND rc.holder_id=$2 ORDER BY rc.id`,
          [tenantId, holderId],
        );
        return result.rows.map((row) => ({
          ...toAccount(row),
          holderName: null,
          projectName: row.project_name,
        }));
      } finally {
        connection.release();
      }
    },
    async listForManagement(tenantId: string): Promise<RcManagementAccount[]> {
      const connection = await pool.connect();
      try {
        const result = await connection.query<
          RcRow & { holder_name: string | null; project_name: string | null }
        >(
          `SELECT rc.id,rc.tenant_id,rc.project_id,rc.holder_id,rc.version,
                  i.name AS holder_name,p.source_name AS project_name
           FROM leaf_foundation.rc_accounts rc
           LEFT JOIN leaf_foundation.identities i
             ON i.tenant_id=rc.tenant_id AND i.river_user_id=rc.holder_id
           LEFT JOIN leaf_foundation.projects p
             ON p.tenant_id=rc.tenant_id AND p.group_id=rc.project_id
           WHERE rc.tenant_id=$1 ORDER BY rc.id`,
          [tenantId],
        );
        return result.rows.map((row) => ({
          ...toAccount(row),
          holderName: row.holder_name,
          projectName: row.project_name,
        }));
      } finally {
        connection.release();
      }
    },
  };
}
