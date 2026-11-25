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
  resource: ProjectFilexResource | null;
  updatedByUserId: string | null;
  updatedAt: string | null;
}

export interface ProjectRiverchatSetting {
  groupId: string;
  serviceKey: 'riverchat';
  enabled: boolean;
  updatedByUserId: string | null;
  updatedAt: string | null;
}

export interface ProjectBrowserSetting {
  groupId: string;
  serviceKey: 'browser';
  enabled: boolean;
  updatedByUserId: string | null;
  updatedAt: string;
}

export interface ProjectFilexResource {
  id: string;
  revision: number;
  tenantId: string;
  groupId: string;
  serverUrl: string;
  realm: string;
  rootPath: string;
  displayName: string;
}

export interface ProjectFilexResourceInput {
  serverUrl: string;
  realm: string;
  rootPath: string;
  displayName: string;
}

export class ProjectServicesError extends Error {
  constructor(
    readonly code:
      | 'PROJECT_SERVICE_IDENTIFIER_INVALID'
      | 'PROJECT_SERVICE_SETTING_INVALID'
      | 'PROJECT_SERVICE_PROJECT_NOT_FOUND'
      | 'PROJECT_SERVICE_RECORD_INVALID'
      | 'PROJECT_SERVICE_WRITE_FAILED'
      | 'PROJECT_SERVICE_RESOURCE_INVALID',
  ) {
    super(code);
    this.name = 'ProjectServicesError';
  }
}

function hasAsciiControlCharacters(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  });
}

function isSafeFilexRootPath(path: string): boolean {
  if (
    path.length > 1024 ||
    path.startsWith('/') ||
    path.startsWith('//') ||
    path.includes('//') ||
    path.includes('\\') ||
    hasAsciiControlCharacters(path)
  )
    return false;
  try {
    return path.split('/').every((segment) => {
      let decoded = segment;
      for (let depth = 0; depth < 5; depth++) {
        if (decoded === '.' || decoded === '..' || /[\\/]/.test(decoded)) return false;
        if (hasAsciiControlCharacters(decoded)) return false;
        if (!/%[\da-f]{2}/i.test(decoded)) return true;
        const next = decoded.replace(/(?:%[\da-f]{2})+/gi, (encoded) =>
          decodeURIComponent(encoded),
        );
        if (next === decoded) return true;
        decoded = next;
      }
      return false;
    });
  } catch {
    return false;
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
        service_config: ProjectFilexResource | null;
        updated_by_user_id: string | null;
        updated_at: Date | string;
      }>(
        `SELECT group_id,enabled,service_config,updated_by_user_id,updated_at
         FROM leaf_foundation.project_services
         WHERE tenant_id=$1 AND service_key='filex' ORDER BY group_id`,
        [tenantId],
      );
      return result.rows.map((row) => ({
        groupId: row.group_id,
        enabled: row.enabled,
        resource: row.service_config,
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

  async listRiverchatSettings(tenantId: string): Promise<ProjectRiverchatSetting[]> {
    this.assertIdentifier(tenantId);
    const client = await this.pool.connect();
    try {
      const result = await client.query<{
        group_id: string;
        service_key: string;
        enabled: boolean;
        updated_by_user_id: string | null;
        updated_at: Date | string;
      }>(
        `SELECT group_id,service_key,enabled,updated_by_user_id,updated_at
         FROM leaf_foundation.project_services
         WHERE tenant_id=$1 AND service_key='riverchat' ORDER BY group_id`,
        [tenantId],
      );
      return result.rows.map((row) => {
        const updatedAt =
          row.updated_at instanceof Date ? row.updated_at : new Date(row.updated_at);
        if (
          row.service_key !== 'riverchat' ||
          typeof row.group_id !== 'string' ||
          row.group_id.length === 0 ||
          typeof row.enabled !== 'boolean' ||
          (row.updated_by_user_id !== null && typeof row.updated_by_user_id !== 'string') ||
          !Number.isFinite(updatedAt.valueOf())
        ) {
          throw new ProjectServicesError('PROJECT_SERVICE_RECORD_INVALID');
        }
        return {
          groupId: row.group_id,
          serviceKey: row.service_key,
          enabled: row.enabled,
          updatedByUserId: row.updated_by_user_id,
          updatedAt: updatedAt.toISOString(),
        };
      });
    } finally {
      client.release();
    }
  }

  async setRiverchatEnabled(input: {
    tenantId: string;
    groupId: string;
    enabled: boolean;
    actorUserId: string;
  }): Promise<ProjectRiverchatSetting> {
    this.assertIdentifier(input.tenantId);
    this.assertIdentifier(input.groupId);
    this.assertIdentifier(input.actorUserId);
    if (typeof input.enabled !== 'boolean')
      throw new ProjectServicesError('PROJECT_SERVICE_SETTING_INVALID');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2, 0))`, [
        input.tenantId,
        input.groupId,
      ]);
      const project = await client.query<{ present: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM leaf_foundation.projects WHERE tenant_id=$1 AND group_id=$2
           UNION ALL SELECT 1 FROM leaf_foundation.memberships
           WHERE tenant_id=$1 AND group_id=$2 AND revoked_at IS NULL
         ) AS present`,
        [input.tenantId, input.groupId],
      );
      if (project.rows[0]?.present !== true)
        throw new ProjectServicesError('PROJECT_SERVICE_PROJECT_NOT_FOUND');

      const result = await client.query<{
        group_id: string;
        service_key: string;
        enabled: boolean;
        updated_by_user_id: string | null;
        updated_at: Date | string;
      }>(
        `INSERT INTO leaf_foundation.project_services
           (tenant_id,group_id,service_key,enabled,updated_by_user_id,service_config,updated_at)
         VALUES ($1,$2,'riverchat',$3,$4,NULL,clock_timestamp())
         ON CONFLICT (tenant_id,group_id,service_key) DO UPDATE SET
           enabled=EXCLUDED.enabled,
           updated_by_user_id=EXCLUDED.updated_by_user_id,
           updated_at=EXCLUDED.updated_at
         RETURNING group_id,service_key,enabled,updated_by_user_id,updated_at`,
        [input.tenantId, input.groupId, input.enabled, input.actorUserId],
      );
      const row = result.rows[0];
      if (!row) throw new ProjectServicesError('PROJECT_SERVICE_WRITE_FAILED');
      const updatedAt = row.updated_at instanceof Date ? row.updated_at : new Date(row.updated_at);
      if (
        row.group_id !== input.groupId ||
        row.service_key !== 'riverchat' ||
        row.enabled !== input.enabled ||
        row.updated_by_user_id !== input.actorUserId ||
        !Number.isFinite(updatedAt.valueOf())
      ) {
        throw new ProjectServicesError('PROJECT_SERVICE_RECORD_INVALID');
      }
      await client.query('COMMIT');
      return {
        groupId: row.group_id,
        serviceKey: 'riverchat',
        enabled: row.enabled,
        updatedByUserId: row.updated_by_user_id,
        updatedAt: updatedAt.toISOString(),
      };
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        throw new Error('PROJECT_SERVICE_TRANSACTION_FAILED');
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async listBrowserSettings(tenantId: string): Promise<ProjectBrowserSetting[]> {
    this.assertIdentifier(tenantId);
    const client = await this.pool.connect();
    try {
      const result = await client.query<{
        group_id: string;
        service_key: string;
        enabled: boolean;
        updated_by_user_id: string | null;
        updated_at: Date | string;
      }>(
        `SELECT group_id,service_key,enabled,updated_by_user_id,updated_at
         FROM leaf_foundation.project_services
         WHERE tenant_id=$1 AND service_key='browser' ORDER BY group_id`,
        [tenantId],
      );
      return result.rows.map((row) => {
        const updatedAt =
          row.updated_at instanceof Date ? row.updated_at : new Date(row.updated_at);
        if (
          row.service_key !== 'browser' ||
          typeof row.group_id !== 'string' ||
          row.group_id.length === 0 ||
          typeof row.enabled !== 'boolean' ||
          (row.updated_by_user_id !== null && typeof row.updated_by_user_id !== 'string') ||
          !Number.isFinite(updatedAt.valueOf())
        ) {
          throw new ProjectServicesError('PROJECT_SERVICE_RECORD_INVALID');
        }
        return {
          groupId: row.group_id,
          serviceKey: 'browser',
          enabled: row.enabled,
          updatedByUserId: row.updated_by_user_id,
          updatedAt: updatedAt.toISOString(),
        };
      });
    } finally {
      client.release();
    }
  }

  async setBrowserEnabled(input: {
    tenantId: string;
    groupId: string;
    enabled: boolean;
    actorUserId: string;
  }): Promise<ProjectBrowserSetting> {
    this.assertIdentifier(input.tenantId);
    this.assertIdentifier(input.groupId);
    this.assertIdentifier(input.actorUserId);
    if (typeof input.enabled !== 'boolean')
      throw new ProjectServicesError('PROJECT_SERVICE_SETTING_INVALID');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2, 0))`, [
        input.tenantId,
        input.groupId,
      ]);
      const project = await client.query<{ present: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM leaf_foundation.projects WHERE tenant_id=$1 AND group_id=$2
           UNION ALL SELECT 1 FROM leaf_foundation.memberships
           WHERE tenant_id=$1 AND group_id=$2 AND revoked_at IS NULL
         ) AS present`,
        [input.tenantId, input.groupId],
      );
      if (project.rows[0]?.present !== true)
        throw new ProjectServicesError('PROJECT_SERVICE_PROJECT_NOT_FOUND');
      const result = await client.query<{
        group_id: string;
        service_key: string;
        enabled: boolean;
        updated_by_user_id: string | null;
        updated_at: Date | string;
      }>(
        `INSERT INTO leaf_foundation.project_services
           (tenant_id,group_id,service_key,enabled,updated_by_user_id,service_config,updated_at)
         VALUES ($1,$2,'browser',$3,$4,NULL,clock_timestamp())
         ON CONFLICT (tenant_id,group_id,service_key) DO UPDATE SET
           enabled=EXCLUDED.enabled,
           updated_by_user_id=EXCLUDED.updated_by_user_id,
           updated_at=EXCLUDED.updated_at
         RETURNING group_id,service_key,enabled,updated_by_user_id,updated_at`,
        [input.tenantId, input.groupId, input.enabled, input.actorUserId],
      );
      const row = result.rows[0];
      const updatedAt =
        row?.updated_at instanceof Date ? row.updated_at : new Date(row?.updated_at ?? NaN);
      if (
        !row ||
        row.group_id !== input.groupId ||
        row.service_key !== 'browser' ||
        row.enabled !== input.enabled ||
        row.updated_by_user_id !== input.actorUserId ||
        !Number.isFinite(updatedAt.valueOf())
      ) {
        throw new ProjectServicesError('PROJECT_SERVICE_RECORD_INVALID');
      }
      await client.query('COMMIT');
      return {
        groupId: row.group_id,
        serviceKey: 'browser',
        enabled: row.enabled,
        updatedByUserId: row.updated_by_user_id,
        updatedAt: updatedAt.toISOString(),
      };
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        throw new Error('PROJECT_SERVICE_TRANSACTION_FAILED');
      }
      throw error;
    } finally {
      client.release();
    }
  }

  /** Reads only the project switch; authorization checks current PMS AccessRight separately. */
  async isBrowserEnabled(tenantId: string, groupId: string): Promise<boolean> {
    this.assertIdentifier(tenantId);
    this.assertIdentifier(groupId);
    const client = await this.pool.connect();
    try {
      const result = await client.query<{ enabled: boolean }>(
        `SELECT ps.enabled
         FROM leaf_foundation.project_services ps
         WHERE ps.tenant_id=$1 AND ps.group_id=$2 AND ps.service_key='browser'
        `,
        [tenantId, groupId],
      );
      if (result.rows.length > 1) throw new ProjectServicesError('PROJECT_SERVICE_RECORD_INVALID');
      return result.rows[0]?.enabled === true;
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
    if (!/^[1-9]\d{0,15}$/.test(input.groupId))
      throw new ProjectServicesError('PROJECT_SERVICE_IDENTIFIER_INVALID');
    if (typeof input.enabled !== 'boolean')
      throw new ProjectServicesError('PROJECT_SERVICE_SETTING_INVALID');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2, 0))`, [
        input.tenantId,
        input.groupId,
      ]);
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
        service_config: ProjectFilexResource | null;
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
         RETURNING group_id,enabled,service_config,updated_by_user_id,updated_at`,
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
        resource: row.service_config,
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

  async listFilexResources(tenantId: string): Promise<ProjectFilexResource[]> {
    return (await this.listFilexSettings(tenantId))
      .map((setting) => setting.resource)
      .filter((resource): resource is ProjectFilexResource => resource !== null);
  }

  async setFilexResource(input: {
    tenantId: string;
    groupId: string;
    resource: ProjectFilexResourceInput;
    actorUserId: string;
    validateEffectiveResources?: (resources: ProjectFilexResource[]) => void | Promise<void>;
  }): Promise<ProjectFilexSetting> {
    this.assertIdentifier(input.tenantId);
    this.assertIdentifier(input.groupId);
    this.assertIdentifier(input.actorUserId);
    const validateEffectiveResources = input.validateEffectiveResources;
    if (typeof validateEffectiveResources !== 'function')
      throw new ProjectServicesError('PROJECT_SERVICE_RESOURCE_INVALID');
    const { serverUrl, realm, rootPath, displayName } = input.resource;
    if (
      !/^[1-9]\d{0,15}$/.test(input.groupId) ||
      typeof serverUrl !== 'string' ||
      !URL.canParse(serverUrl) ||
      typeof realm !== 'string' ||
      realm.length === 0 ||
      realm.length > 256 ||
      realm.trim() !== realm ||
      typeof rootPath !== 'string' ||
      rootPath.length === 0 ||
      rootPath.length > 2048 ||
      rootPath.trim() !== rootPath ||
      typeof displayName !== 'string' ||
      displayName.length === 0 ||
      displayName.length > 200 ||
      displayName.trim() !== displayName
    )
      throw new ProjectServicesError('PROJECT_SERVICE_RESOURCE_INVALID');
    const parsedUrl = new URL(serverUrl);
    if (
      !['http:', 'https:'].includes(parsedUrl.protocol) ||
      parsedUrl.username ||
      parsedUrl.password ||
      parsedUrl.search ||
      parsedUrl.hash
    )
      throw new ProjectServicesError('PROJECT_SERVICE_RESOURCE_INVALID');
    const [storage, root, extra] = rootPath.split('://');
    if (
      storage === undefined ||
      !/^[^:/\\]+$/.test(storage) ||
      root === undefined ||
      extra !== undefined ||
      !isSafeFilexRootPath(root)
    )
      throw new ProjectServicesError('PROJECT_SERVICE_RESOURCE_INVALID');

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
        JSON.stringify(['leaf.project-services.filex-resource', input.tenantId]),
      ]);
      const project = await client.query<{ present: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM leaf_foundation.projects WHERE tenant_id=$1 AND group_id=$2
           UNION ALL SELECT 1 FROM leaf_foundation.memberships
           WHERE tenant_id=$1 AND group_id=$2 AND revoked_at IS NULL
         ) AS present`,
        [input.tenantId, input.groupId],
      );
      if (project.rows[0]?.present !== true)
        throw new ProjectServicesError('PROJECT_SERVICE_PROJECT_NOT_FOUND');

      const current = await client.query<{
        group_id: string;
        service_config: ProjectFilexResource | null;
      }>(
        `SELECT group_id,service_config FROM leaf_foundation.project_services
         WHERE tenant_id=$1 AND service_key='filex' FOR UPDATE`,
        [input.tenantId],
      );
      const previous =
        current.rows.find((row) => row.group_id === input.groupId)?.service_config ?? null;
      const revision = previous ? previous.revision + 1 : 1;
      if (!Number.isSafeInteger(revision) || revision < 1)
        throw new ProjectServicesError('PROJECT_SERVICE_RECORD_INVALID');
      const resource: ProjectFilexResource = {
        id: `project-${input.groupId}`,
        revision,
        tenantId: input.tenantId,
        groupId: input.groupId,
        serverUrl: parsedUrl.toString().replace(/\/$/, ''),
        realm,
        rootPath,
        displayName,
      };
      await validateEffectiveResources([
        ...current.rows.flatMap((row) =>
          row.group_id !== input.groupId && row.service_config !== null ? [row.service_config] : [],
        ),
        resource,
      ]);
      const result = await client.query<{
        enabled: boolean;
        updated_by_user_id: string;
        updated_at: Date | string;
      }>(
        `INSERT INTO leaf_foundation.project_services
           (tenant_id,group_id,service_key,enabled,updated_by_user_id,service_config,updated_at)
         VALUES ($1,$2,'filex',false,$3,$4::jsonb,clock_timestamp())
         ON CONFLICT (tenant_id,group_id,service_key) DO UPDATE SET
           service_config=EXCLUDED.service_config,
           updated_by_user_id=EXCLUDED.updated_by_user_id,
           updated_at=EXCLUDED.updated_at
         RETURNING enabled,updated_by_user_id,updated_at`,
        [input.tenantId, input.groupId, input.actorUserId, JSON.stringify(resource)],
      );
      const row = result.rows[0];
      if (!row) throw new ProjectServicesError('PROJECT_SERVICE_WRITE_FAILED');
      const updatedAt = row.updated_at instanceof Date ? row.updated_at : new Date(row.updated_at);
      if (!Number.isFinite(updatedAt.valueOf()))
        throw new ProjectServicesError('PROJECT_SERVICE_RECORD_INVALID');
      await client.query('COMMIT');
      return {
        groupId: input.groupId,
        enabled: row.enabled,
        resource,
        updatedByUserId: row.updated_by_user_id,
        updatedAt: updatedAt.toISOString(),
      };
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        throw new Error('PROJECT_SERVICE_TRANSACTION_FAILED');
      }
      throw error;
    } finally {
      client.release();
    }
  }
}
