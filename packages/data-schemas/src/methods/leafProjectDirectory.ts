export interface LeafProjectDirectoryPool {
  connect(): Promise<LeafProjectDirectoryClient>;
}

export interface LeafProjectDirectoryClient {
  query<Row extends object = object>(
    sql: string,
    values?: unknown[],
  ): Promise<{ rows: Row[]; rowCount: number | null }>;
  release(): void;
}

export interface LeafProjectDirectoryEntry {
  groupId: string;
  name: string;
}

export interface LeafProjectDirectoryMember {
  userId: string;
  name: string;
  email: string;
}

export class LeafProjectDirectoryError extends Error {
  constructor(readonly code: 'LEAF_PROJECT_DIRECTORY_INVALID') {
    super(code);
    this.name = 'LeafProjectDirectoryError';
  }
}

function isValidText(value: string): boolean {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 256 &&
    value.trim() === value &&
    !value.includes('\0')
  );
}

/** Lists LEAF projects and memberships already synced by the login bridge. */
export class LeafProjectDirectoryStore {
  constructor(private readonly pool: LeafProjectDirectoryPool) {}

  async listProjects(tenantId: string): Promise<LeafProjectDirectoryEntry[]> {
    if (!isValidText(tenantId))
      throw new LeafProjectDirectoryError('LEAF_PROJECT_DIRECTORY_INVALID');
    const client = await this.pool.connect();
    try {
      const result = await client.query<{ group_id: string; name: string }>(
        `SELECT p.group_id, p.source_name AS name
         FROM leaf_foundation.projects p WHERE p.tenant_id=$1
         UNION ALL
         SELECT m.group_id, min(m.name) AS name
         FROM leaf_foundation.memberships m
         WHERE m.tenant_id=$1 AND m.revoked_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM leaf_foundation.projects p
             WHERE p.tenant_id=m.tenant_id AND p.group_id=m.group_id)
         GROUP BY m.group_id ORDER BY name,group_id`,
        [tenantId],
      );
      return result.rows.map((row) => ({ groupId: row.group_id, name: row.name }));
    } finally {
      client.release();
    }
  }

  async listMembers(tenantId: string, groupId: string): Promise<LeafProjectDirectoryMember[]> {
    if (!isValidText(tenantId) || !isValidText(groupId)) {
      throw new LeafProjectDirectoryError('LEAF_PROJECT_DIRECTORY_INVALID');
    }
    const client = await this.pool.connect();
    try {
      const result = await client.query<{ river_user_id: string; name: string; email: string }>(
        `SELECT i.river_user_id,i.name,i.email
         FROM leaf_foundation.memberships m
         JOIN leaf_foundation.identities i USING (tenant_id,river_user_id)
         WHERE m.tenant_id=$1 AND m.group_id=$2 AND m.revoked_at IS NULL
         ORDER BY i.name,i.river_user_id`,
        [tenantId, groupId],
      );
      return result.rows.map((row) => ({
        userId: row.river_user_id,
        name: row.name,
        email: row.email,
      }));
    } finally {
      client.release();
    }
  }
}
