import { Pool } from 'pg';
import { OrganizationDirectoryStore, OrganizationMembershipStore, OrganizationJoinRequestStore, OrganizationFounderStore, ProjectServicesStore } from '@librechat/data-schemas';
import type { OrganizationHandlersDeps } from './organizations';
import type { AdministrationScope } from '@librechat/data-schemas';
import type { AdministrationHandlersDeps } from './administration';
import { findOnboardingPmsSuggestions } from '../user/onboardingPmsSuggestions';
import type { OnboardingPmsSuggestion } from '../user/onboardingPmsSuggestions';

/** Uses the existing business SQL database without requiring LEAF/PMS login or WhatsApp. */
export function createOrganizationDirectoryRuntime(options: {
  connectionString?: string;
  tenantId?: string;
  reportUnavailable: () => void;
}): {
  directory: OrganizationHandlersDeps['directory'];
  searchCompanyNames: (query: string) => Promise<Array<{ companyId: string; name: string }>>;
  findPmsSuggestions: (profile: { name: string; email: string }) => Promise<OnboardingPmsSuggestion[]>;
  members: Pick<OrganizationMembershipStore, 'list' | 'save'>;
  joinRequests: Pick<OrganizationJoinRequestStore, 'submit' | 'listPending' | 'listForUser' | 'decide'>;
  founders: Pick<OrganizationFounderStore, 'create' | 'read' | 'complete'>;
  tenantId: () => string;
  close: () => Promise<void>;
  listScopes: AdministrationHandlersDeps['listScopes'];
  scopeExists: AdministrationHandlersDeps['scopeExists'];
  projectServices: {
    read: (groupId: string) => Promise<{ riverchat: boolean | null; browser: boolean | null }>;
    set: (input: { groupId: string; service: 'riverchat' | 'browser'; enabled: boolean; actorUserId: string; audit: { auditId: string; policyRevision: number; authority: 'owner' | 'project'; assignmentRevision: number | null } }) => Promise<void>;
  };
  listProjectMemberUserIds: (scopes: readonly AdministrationScope[]) => Promise<readonly string[]>;
  listCompanyMemberUserIds: (scopes: readonly AdministrationScope[]) => Promise<readonly string[]>;
  listUserProjects: (
    userId: string,
  ) => Promise<readonly (AdministrationScope & { name: string })[]>;
} {
  let pool: Pool | undefined;
  let directory: OrganizationDirectoryStore | undefined;
  let memberships: OrganizationMembershipStore | undefined;
  let joinRequests: OrganizationJoinRequestStore | undefined;
  let founders: OrganizationFounderStore | undefined;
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
      memberships = new OrganizationMembershipStore(pool);
      joinRequests = new OrganizationJoinRequestStore(pool);
      founders = new OrganizationFounderStore(pool);
    }
    if (!directory || !memberships || !joinRequests || !founders) throw new Error('ORGANIZATION_DATABASE_UNAVAILABLE');
    if (!ready) {
      const profiles = directory;
      const members = memberships;
      const requests = joinRequests;
      const founderStore = founders;
      ready = profiles.initialize().then(() => members.initialize()).then(() => requests.initialize()).then(() => founderStore.initialize());
    }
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
    searchCompanyNames: async (query) => (await load()).searchNames(configuredTenant(), query),
    findPmsSuggestions: async (profile) => {
      await load();
      if (!pool) throw new Error('ORGANIZATION_DATABASE_UNAVAILABLE');
      const database = pool;
      return findOnboardingPmsSuggestions({
        query: async <Row extends object>(sql: string, values: string[]) => {
          const result = await database.query(sql, values);
          return { rows: result.rows as Row[] };
        },
      }, configuredTenant(), profile);
    },
    founders: {
      create: async (input) => { await load(); if (!founders) throw new Error('ORGANIZATION_DATABASE_UNAVAILABLE'); return founders.create(input); },
      read: async (tenantId, companyId, userId, operationId) => { await load(); if (!founders) throw new Error('ORGANIZATION_DATABASE_UNAVAILABLE'); return founders.read(tenantId, companyId, userId, operationId); },
      complete: async (tenantId, companyId, userId, operationId, verifier) => { await load(); if (!founders) throw new Error('ORGANIZATION_DATABASE_UNAVAILABLE'); return founders.complete(tenantId, companyId, userId, operationId, verifier); },
    },
    joinRequests: {
      submit: async (input) => { await load(); if (!joinRequests) throw new Error('ORGANIZATION_DATABASE_UNAVAILABLE'); return joinRequests.submit(input); },
      listPending: async (tenantId, companyId) => { await load(); if (!joinRequests) throw new Error('ORGANIZATION_DATABASE_UNAVAILABLE'); return joinRequests.listPending(tenantId, companyId); },
      listForUser: async (tenantId, userId) => { await load(); if (!joinRequests) throw new Error('ORGANIZATION_DATABASE_UNAVAILABLE'); return joinRequests.listForUser(tenantId, userId); },
      decide: async (input) => { await load(); if (!joinRequests) throw new Error('ORGANIZATION_DATABASE_UNAVAILABLE'); return joinRequests.decide(input); },
    },
    directory: {
      list: async (tenantId) => (await load()).list(tenantId),
      save: async (input) => (await load()).save(input),
    },
    members: {
      list: async (tenantId, companyId) => {
        await load();
        if (!memberships) throw new Error('ORGANIZATION_DATABASE_UNAVAILABLE');
        return memberships.list(tenantId, companyId);
      },
      save: async (input) => {
        await load();
        if (!memberships) throw new Error('ORGANIZATION_DATABASE_UNAVAILABLE');
        return memberships.save(input);
      },
    },
    listCompanyMemberUserIds: async (scopes) => {
      const tenantId = configuredTenant();
      if (
        scopes.length === 0 ||
        scopes.some((scope) => scope.tenantId !== tenantId || scope.scopeType !== 'company')
      )
        throw new Error('COMPANY_USER_DIRECTORY_SCOPE_INVALID');
      await load();
      if (!memberships) throw new Error('ORGANIZATION_DATABASE_UNAVAILABLE');
      return memberships.listUserIds(
        tenantId,
        scopes.map((scope) => scope.scopeId),
      );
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
    projectServices: {
      read: async (groupId) => {
        await load();
        if (!pool) throw new Error('ORGANIZATION_DATABASE_UNAVAILABLE');
        const rows = await pool.query<{ service_key: string; enabled: boolean }>(
          `SELECT service_key, enabled FROM leaf_foundation.project_services
           WHERE tenant_id=$1 AND group_id=$2 AND service_key IN ('riverchat','browser')`,
          [configuredTenant(), groupId],
        );
        const value = (key: string) => rows.rows.find((row) => row.service_key === key)?.enabled ?? null;
        return { riverchat: value('riverchat'), browser: value('browser') };
      },
      set: async ({ groupId, service, enabled, actorUserId, audit }) => {
        await load();
        if (!pool) throw new Error('ORGANIZATION_DATABASE_UNAVAILABLE');
        const store = new ProjectServicesStore(pool);
        await store.initializeAudit();
        const input = { tenantId: configuredTenant(), groupId, enabled, actorUserId, audit };
        if (service === 'riverchat') await store.setRiverchatEnabled(input);
        else await store.setBrowserEnabled(input);
      },
    },
    listProjectMemberUserIds: async (scopes) => {
      const tenantId = configuredTenant();
      if (
        scopes.length === 0 ||
        scopes.some((scope) => scope.tenantId !== tenantId || scope.scopeType !== 'project')
      )
        throw new Error('PROJECT_USER_DIRECTORY_SCOPE_INVALID');
      await load();
      if (!pool) throw new Error('ORGANIZATION_DATABASE_UNAVAILABLE');
      const result = await pool.query<{ river_user_id: string }>(
        `SELECT DISTINCT i.river_user_id FROM leaf_foundation.memberships m
         JOIN leaf_foundation.identities i USING (tenant_id,river_user_id)
         WHERE m.tenant_id=$1 AND m.group_id=ANY($2::text[]) AND m.revoked_at IS NULL`,
        [tenantId, [...new Set(scopes.map((scope) => scope.scopeId))]],
      );
      return result.rows.map((row) => row.river_user_id);
    },
    listUserProjects: async (userId) => {
      if (!/^[a-f\d]{24}$/i.test(userId)) throw new Error('USER_DIRECTORY_ID_INVALID');
      const tenantId = configuredTenant();
      await load();
      if (!pool) throw new Error('ORGANIZATION_DATABASE_UNAVAILABLE');
      const result = await pool.query<{ group_id: string; source_name: string }>(
        `SELECT DISTINCT p.group_id,p.source_name FROM leaf_foundation.memberships m
         JOIN leaf_foundation.identities i USING (tenant_id,river_user_id)
         JOIN leaf_foundation.projects p ON p.tenant_id=m.tenant_id AND p.group_id=m.group_id
         WHERE m.tenant_id=$1 AND i.river_user_id=$2 AND m.revoked_at IS NULL ORDER BY p.source_name,p.group_id`,
        [tenantId, userId],
      );
      return result.rows.map((row) => ({
        tenantId,
        scopeType: 'project' as const,
        scopeId: row.group_id,
        name: row.source_name,
      }));
    },
    close: async () => {
      await pool?.end();
    },
  };
}
