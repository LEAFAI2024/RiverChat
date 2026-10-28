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
export function createRcAccountStore(pool: RcPool) {
  return {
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
