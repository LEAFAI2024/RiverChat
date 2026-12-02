import { Pool } from 'pg';
import { OrganizationDirectoryStore } from '@librechat/data-schemas';
import type { OrganizationHandlersDeps } from './organizations';
import type { AdministrationHandlersDeps } from './administration';

/** Uses the existing business SQL database without requiring LEAF/PMS login or WhatsApp. */
export function createOrganizationDirectoryRuntime(options: {
  connectionString?: string;
  tenantId?: string;
  reportUnavailable: () => void;
}): {
  directory: OrganizationHandlersDeps['directory'];
  tenantId: () => string;
  close: () => Promise<void>;
  listScopes: AdministrationHandlersDeps['listScopes'];
  scopeExists: AdministrationHandlersDeps['scopeExists'];
} {
  let pool: Pool | undefined;
  let directory: OrganizationDirectoryStore | undefined;
  let ready: Promise<void> | undefined;
  const configuredTenant = () => {
    if (
      !options.connectionString ||
      !options.tenantId?.trim() ||
      options.tenantId.trim() !== options.tenantId
    )
      throw new Error('ORGANIZATION_DATABASE_NOT_CONFIGURED');
    return options.tenantId;
  };
  const load = async () => {
    configuredTenant();
    if (!pool) {
      pool = new Pool({
        connectionString: options.connectionString,
        max: 2,
        connectionTimeoutMillis: 5000,
        idleTimeoutMillis: 30000,
      });
      pool.on('error', options.reportUnavailable);
      directory = new OrganizationDirectoryStore(pool);
    }
    if (!directory) throw new Error('ORGANIZATION_DATABASE_UNAVAILABLE');
    if (!ready) ready = directory.initialize();
    const attempt = ready;
    try {
      await attempt;
    } catch (error) {
      if (ready === attempt) ready = undefined;
      throw error;
    }
    return directory;
  };
  return {
    tenantId: configuredTenant,
    directory: {
      list: async (tenantId) => (await load()).list(tenantId),
      save: async (input) => (await load()).save(input),
    },
    listScopes: async (scopeType) => {
      const store = await load();
      if (!pool) throw new Error('ORGANIZATION_DATABASE_UNAVAILABLE');
      const tenantId = configuredTenant();
      const [companies, projects] = await Promise.all([
        scopeType === 'project' ? Promise.resolve([]) : store.list(tenantId),
        scopeType === 'company'
          ? Promise.resolve({ rows: [] })
          : pool.query<{ group_id: string; source_name: string }>(
              'SELECT group_id,source_name FROM leaf_foundation.projects WHERE tenant_id=$1 ORDER BY source_name,group_id',
              [tenantId],
            ),
      ]);
      return [
        ...companies.map((company) => ({
          tenantId,
          scopeType: 'company' as const,
          scopeId: company.companyId,
          name: company.name,
        })),
        ...projects.rows.map((project) => ({
          tenantId,
          scopeType: 'project' as const,
          scopeId: project.group_id,
          name: project.source_name,
        })),
      ];
    },
    scopeExists: async (scope) => {
      if (scope.tenantId !== configuredTenant()) return false;
      await load();
      if (!pool) throw new Error('ORGANIZATION_DATABASE_UNAVAILABLE');
      const query =
        scope.scopeType === 'company'
          ? 'SELECT company_id::text AS id FROM leaf_whatsapp_company.companies WHERE tenant_id=$1 AND company_id::text=$2'
          : 'SELECT group_id AS id FROM leaf_foundation.projects WHERE tenant_id=$1 AND group_id=$2';
      return (
        (await pool.query<{ id: string }>(query, [scope.tenantId, scope.scopeId])).rows.length === 1
      );
    },
    close: async () => {
      await pool?.end();
    },
  };
}
