import type { RcPool } from './rcAccounts';

export interface RcWriteIntent {
  tenantId: string;
  requestId: string;
  operation: 'create' | 'assign';
  accountId: string;
  projectId: string;
  actorId: string;
  fromUserId: string | null;
  toUserId: string | null;
  /** Server-verified LEAF identity, never a value supplied by the browser. */
  toLeafUserId: string | null;
  expectedVersion: number | null;
  reason: string;
}

export type RcWriteResult =
  | { ok: true; replayed: boolean; resultingVersion: number }
  | {
      ok: false;
      error:
        | 'REQUEST_CONFLICT'
        | 'STALE_ASSIGNMENT'
        | 'PROJECT_UNAVAILABLE'
        | 'RECIPIENT_UNAVAILABLE';
    };

export type RcWriteRequest = Omit<RcWriteIntent, 'toLeafUserId'>;
export type RcReceiptLookup = RcWriteResult | null;

interface Receipt {
  operation: string;
  account_id: string;
  project_id: string;
  actor_id: string;
  from_user_id: string | null;
  to_user_id: string | null;
  expected_version: number | null;
  resulting_version: number;
  reason: string;
}

const valid = (value: string): boolean =>
  typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value;

function receiptResult(row: Receipt, input: RcWriteRequest): RcWriteResult {
  if (!Number.isSafeInteger(row.resulting_version) || row.resulting_version < 0)
    throw new Error('INVALID_RC_RECEIPT');
  const matches =
    row.operation === input.operation &&
    row.account_id === input.accountId &&
    row.project_id === input.projectId &&
    row.actor_id === input.actorId &&
    row.from_user_id === input.fromUserId &&
    row.to_user_id === input.toUserId &&
    row.expected_version === input.expectedVersion &&
    row.reason === input.reason;
  return matches
    ? { ok: true, replayed: true, resultingVersion: row.resulting_version }
    : { ok: false, error: 'REQUEST_CONFLICT' };
}

/** Stores one versioned assignment change and its receipt in the same transaction. */
export function createRcAssignmentWriter(pool: RcPool) {
  return {
    async getRecipientLeafId(
      tenantId: string,
      userId: string,
      projectId: string,
    ): Promise<string | null> {
      const connection = await pool.connect();
      try {
        const result = await connection.query<{ leaf_user_id: string }>(
          `SELECT i.leaf_user_id FROM leaf_foundation.identities i
           JOIN leaf_foundation.memberships m USING (tenant_id, river_user_id)
           WHERE i.tenant_id=$1 AND i.river_user_id=$2 AND m.group_id=$3 AND m.revoked_at IS NULL`,
          [tenantId, userId, projectId],
        );
        if (result.rows.length > 1) throw new Error('AMBIGUOUS_RC_RECIPIENT');
        return result.rows.length === 0 ? null : result.rows[0].leaf_user_id;
      } finally {
        connection.release();
      }
    },
    /** Returns a historical receipt only; this does not authorize resource access. */
    async findReceipt(input: RcWriteRequest): Promise<RcReceiptLookup> {
      const connection = await pool.connect();
      try {
        const result = await connection.query<Receipt>(
          `SELECT operation,account_id,project_id,actor_id,from_user_id,to_user_id,
                  expected_version,resulting_version,reason
           FROM leaf_foundation.rc_assignment_events WHERE tenant_id=$1 AND request_id=$2`,
          [input.tenantId, input.requestId],
        );
        if (result.rows.length > 1) throw new Error('DUPLICATE_RC_RECEIPT');
        return result.rows.length === 0 ? null : receiptResult(result.rows[0], input);
      } finally {
        connection.release();
      }
    },
    async write(input: RcWriteIntent): Promise<RcWriteResult> {
      input = Object.freeze({ ...input });
      if (
        ![
          input.tenantId,
          input.requestId,
          input.accountId,
          input.projectId,
          input.actorId,
          input.reason,
        ].every(valid) ||
        (input.operation !== 'create' && input.operation !== 'assign') ||
        (input.fromUserId !== null && !valid(input.fromUserId)) ||
        (input.toUserId !== null &&
          (!valid(input.toUserId) ||
            typeof input.toLeafUserId !== 'string' ||
            !valid(input.toLeafUserId))) ||
        (input.toUserId === null && input.toLeafUserId !== null) ||
        (input.operation === 'create' &&
          (input.fromUserId !== null || input.expectedVersion !== null)) ||
        (input.operation === 'assign' &&
          (input.toUserId === null ||
            input.toUserId === input.fromUserId ||
            !Number.isSafeInteger(input.expectedVersion) ||
            input.expectedVersion === null ||
            input.expectedVersion < 0 ||
            input.expectedVersion >= 2147483647))
      )
        throw new Error('INVALID_RC_WRITE');
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        await connection.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
          JSON.stringify([input.tenantId, input.requestId]),
        ]);
        const holders = [input.fromUserId, input.toUserId].filter(
          (id): id is string => id !== null,
        );
        for (const holder of [...new Set(holders)].sort()) {
          await connection.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
            JSON.stringify(['rc-auto', input.tenantId, input.projectId, holder]),
          ]);
        }
        const previous = await connection.query<Receipt>(
          `SELECT operation,account_id,project_id,actor_id,from_user_id,to_user_id,
                  expected_version,resulting_version,reason
           FROM leaf_foundation.rc_assignment_events WHERE tenant_id=$1 AND request_id=$2`,
          [input.tenantId, input.requestId],
        );
        if (previous.rows.length > 1) throw new Error('DUPLICATE_RC_RECEIPT');
        if (previous.rows.length === 1) {
          const result = receiptResult(previous.rows[0], input);
          await connection.query('COMMIT');
          return result;
        }
        const project = await connection.query<{ group_id: string }>(
          'SELECT group_id FROM leaf_foundation.projects WHERE tenant_id=$1 AND group_id=$2 FOR SHARE',
          [input.tenantId, input.projectId],
        );
        if (project.rows.length !== 1) {
          await connection.query('ROLLBACK');
          return { ok: false, error: 'PROJECT_UNAVAILABLE' };
        }
        if (input.toUserId !== null) {
          const recipient = await connection.query<{ leaf_user_id: string }>(
            `SELECT i.leaf_user_id FROM leaf_foundation.identities i
             JOIN leaf_foundation.memberships m USING (tenant_id, river_user_id)
             WHERE i.tenant_id=$1 AND i.river_user_id=$2 AND i.leaf_user_id=$3
               AND m.group_id=$4 AND m.revoked_at IS NULL FOR SHARE OF i,m`,
            [input.tenantId, input.toUserId, input.toLeafUserId, input.projectId],
          );
          if (recipient.rows.length !== 1) {
            await connection.query('ROLLBACK');
            return { ok: false, error: 'RECIPIENT_UNAVAILABLE' };
          }
        }
        const changed =
          input.operation === 'create'
            ? await connection.query<{ version: number }>(
                `INSERT INTO leaf_foundation.rc_accounts (tenant_id,id,project_id,holder_id,version)
               VALUES ($1,$2,$3,$4,0) ON CONFLICT (tenant_id,id) DO NOTHING RETURNING version`,
                [input.tenantId, input.accountId, input.projectId, input.toUserId],
              )
            : await connection.query<{ version: number }>(
                `UPDATE leaf_foundation.rc_accounts SET holder_id=$1,version=version+1
               WHERE tenant_id=$2 AND id=$3 AND project_id=$4 AND version=$5
                 AND holder_id IS NOT DISTINCT FROM $6 RETURNING version`,
                [
                  input.toUserId,
                  input.tenantId,
                  input.accountId,
                  input.projectId,
                  input.expectedVersion,
                  input.fromUserId,
                ],
              );
        if (changed.rows.length !== 1) {
          await connection.query('ROLLBACK');
          return { ok: false, error: 'STALE_ASSIGNMENT' };
        }
        const resultingVersion = changed.rows[0].version;
        await connection.query(
          `INSERT INTO leaf_foundation.rc_assignment_events
           (tenant_id,request_id,operation,account_id,project_id,actor_id,from_user_id,
            to_user_id,expected_version,resulting_version,reason)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            input.tenantId,
            input.requestId,
            input.operation,
            input.accountId,
            input.projectId,
            input.actorId,
            input.fromUserId,
            input.toUserId,
            input.expectedVersion,
            resultingVersion,
            input.reason,
          ],
        );
        await connection.query('COMMIT');
        return { ok: true, replayed: false, resultingVersion };
      } catch (error) {
        await connection.query('ROLLBACK');
        throw error;
      } finally {
        connection.release();
      }
    },
  };
}
