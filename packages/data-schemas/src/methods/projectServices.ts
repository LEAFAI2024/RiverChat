export interface ProjectServicePool {
  connect(): Promise<ProjectServiceClient>;
}

export interface ProjectServiceClient {
  query<Row extends object = object>(
    sql: string,
    values?: unknown[],
  ): Promise<{ rows: Row[]; rowCount: number | null }>;
  release(): void;
}

export interface ProjectFilexSetting {
  groupId: string;
  enabled: boolean;
  updatedByUserId: string | null;
  updatedAt: string | null;
}

export class ProjectServicesError extends Error {
  constructor(
    readonly code:
      | 'PROJECT_SERVICE_IDENTIFIER_INVALID'
      | 'PROJECT_SERVICE_SETTING_INVALID'
      | 'PROJECT_SERVICE_PROJECT_NOT_FOUND'
      | 'PROJECT_SERVICE_RECORD_INVALID'
      | 'PROJECT_SERVICE_WRITE_FAILED',
  ) {
    super(code);
    this.name = 'ProjectServicesError';
  }
}

/** Stores project service switches independently from user roles and FileX identities. */
export class ProjectServicesStore {
  constructor(private readonly pool: ProjectServicePool) {}

  private assertIdentifier(value: string): void {
    if (
      typeof value !== 'string' ||
      value.length === 0 ||
      value.length > 256 ||
      value.trim() !== value ||
      value.includes('\0')
    ) {
      throw new ProjectServicesError('PROJECT_SERVICE_IDENTIFIER_INVALID');
    }
  }

  /**
   * Preserve access for projects already configured for FileX. The insert is idempotent
   * and never overwrites an administrator's explicit enabled/disabled choice.
   */
  async initializeFilexSettings(tenantId: string, groupIds: readonly string[]): Promise<void> {
    this.assertIdentifier(tenantId);
    if (!Array.isArray(groupIds)) throw new ProjectServicesError('PROJECT_SERVICE_SETTING_INVALID');
    const uniqueGroupIds = [...new Set(groupIds)];
    for (const groupId of uniqueGroupIds) this.assertIdentifier(groupId);
    if (uniqueGroupIds.length === 0) return;

    const client = await this.pool.connect();
    try {
      await client.query(
        `INSERT INTO leaf_foundation.project_services
           (tenant_id,group_id,service_key,enabled,updated_by_user_id,updated_at)
         SELECT $1, group_id, 'filex', true, NULL, clock_timestamp()
         FROM unnest($2::text[]) AS configured(group_id)
         ON CONFLICT (tenant_id,group_id,service_key) DO NOTHING`,
        [tenantId, uniqueGroupIds],
      );
    } finally {
      client.release();
    }
  }

  async listFilexSettings(tenantId: string): Promise<ProjectFilexSetting[]> {
    this.assertIdentifier(tenantId);
    const client = await this.pool.connect();
    try {
      const result = await client.query<{
        group_id: string;
        enabled: boolean;
        updated_by_user_id: string | null;
        updated_at: Date | string;
      }>(
        `SELECT group_id,enabled,updated_by_user_id,updated_at
         FROM leaf_foundation.project_services
         WHERE tenant_id=$1 AND service_key='filex' ORDER BY group_id`,
        [tenantId],
      );
      return result.rows.map((row) => ({
        groupId: row.group_id,
        enabled: row.enabled,
        updatedByUserId: row.updated_by_user_id,
        updatedAt:
          row.updated_at instanceof Date
            ? row.updated_at.toISOString()
            : new Date(row.updated_at).toISOString(),
      }));
    } finally {
      client.release();
    }
  }

  async isFilexEnabled(tenantId: string, groupId: string): Promise<boolean> {
    this.assertIdentifier(tenantId);
    this.assertIdentifier(groupId);
    const client = await this.pool.connect();
    try {
      const result = await client.query<{ enabled: boolean }>(
        `SELECT enabled FROM leaf_foundation.project_services
         WHERE tenant_id=$1 AND group_id=$2 AND service_key='filex'`,
        [tenantId, groupId],
      );
      if (result.rows.length > 1) throw new ProjectServicesError('PROJECT_SERVICE_RECORD_INVALID');
      return result.rows[0]?.enabled === true;
    } finally {
      client.release();
    }
  }

  async setFilexEnabled(input: {
    tenantId: string;
    groupId: string;
    enabled: boolean;
    actorUserId: string;
  }): Promise<ProjectFilexSetting> {
    this.assertIdentifier(input.tenantId);
    this.assertIdentifier(input.groupId);
    this.assertIdentifier(input.actorUserId);
    if (typeof input.enabled !== 'boolean')
      throw new ProjectServicesError('PROJECT_SERVICE_SETTING_INVALID');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const project = await client.query<{ present: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM leaf_foundation.projects WHERE tenant_id=$1 AND group_id=$2
           UNION ALL
           SELECT 1 FROM leaf_foundation.memberships
           WHERE tenant_id=$1 AND group_id=$2 AND revoked_at IS NULL
         ) AS present`,
        [input.tenantId, input.groupId],
      );
      if (project.rows[0]?.present !== true) {
        throw new ProjectServicesError('PROJECT_SERVICE_PROJECT_NOT_FOUND');
      }
      const result = await client.query<{
        group_id: string;
        enabled: boolean;
        updated_by_user_id: string;
        updated_at: Date | string;
      }>(
        `INSERT INTO leaf_foundation.project_services
           (tenant_id,group_id,service_key,enabled,updated_by_user_id,updated_at)
         VALUES ($1,$2,'filex',$3,$4,clock_timestamp())
         ON CONFLICT (tenant_id,group_id,service_key) DO UPDATE SET
           enabled=EXCLUDED.enabled,
           updated_by_user_id=EXCLUDED.updated_by_user_id,
           updated_at=EXCLUDED.updated_at
         RETURNING group_id,enabled,updated_by_user_id,updated_at`,
        [input.tenantId, input.groupId, input.enabled, input.actorUserId],
      );
      const row = result.rows[0];
      if (!row) throw new ProjectServicesError('PROJECT_SERVICE_WRITE_FAILED');
      const updatedAt = row.updated_at instanceof Date ? row.updated_at : new Date(row.updated_at);
      if (!Number.isFinite(updatedAt.valueOf()))
        throw new ProjectServicesError('PROJECT_SERVICE_RECORD_INVALID');
      await client.query('COMMIT');
      return {
        groupId: row.group_id,
        enabled: row.enabled,
        updatedByUserId: row.updated_by_user_id,
        updatedAt: updatedAt.toISOString(),
      };
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (_rollbackError) {
        throw new Error('PROJECT_SERVICE_TRANSACTION_FAILED');
      }
      throw error;
    } finally {
      client.release();
    }
  }
}
