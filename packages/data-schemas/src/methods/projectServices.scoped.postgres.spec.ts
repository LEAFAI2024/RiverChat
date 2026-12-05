import { Pool } from 'pg';
import { ProjectServicesStore } from './projectServices';

const uri = process.env.IDENTITY_TEST_POSTGRES_URI;
if (uri !== 'postgres://identity_fixture:identity-fixture-only@127.0.0.1:5432/identity_fixture')
  throw new Error('ISOLATED_POSTGRES_REQUIRED');
const pool = new Pool({ connectionString: uri });
const store = new ProjectServicesStore(pool);
const audit = {
  auditId: '22222222-2222-4222-8222-222222222222',
  policyRevision: 2,
  authority: 'project' as const,
  assignmentRevision: 3,
};

beforeAll(async () => {
  await pool.query('CREATE SCHEMA leaf_foundation');
  await pool.query('CREATE TABLE leaf_foundation.projects (tenant_id text, group_id text)');
  await pool.query(
    'CREATE TABLE leaf_foundation.memberships (tenant_id text, group_id text, revoked_at timestamptz)',
  );
  await pool.query(
    'CREATE TABLE leaf_foundation.project_services (tenant_id text, group_id text, service_key text, enabled boolean, updated_by_user_id text, service_config jsonb, updated_at timestamptz, PRIMARY KEY (tenant_id,group_id,service_key))',
  );
  await Promise.all([store.initializeAudit(), store.initializeAudit()]);
  await pool.query("INSERT INTO leaf_foundation.projects VALUES ('tenant','project-a')");
  await pool.query("INSERT INTO leaf_foundation.projects VALUES ('tenant','801')");
  await pool.query("INSERT INTO leaf_foundation.memberships VALUES ('other-tenant','801',NULL)");
});
afterAll(async () => {
  await pool.end();
});

it('writes the project change and its before/after authority audit in one transaction', async () => {
  await store.setBrowserEnabled({
    tenantId: 'tenant',
    groupId: 'project-a',
    enabled: true,
    actorUserId: 'user-a',
    audit,
  });
  const result = await pool.query(
    'SELECT action, resource_id, changed_by_user_id, reason FROM leaf_whatsapp_company.admin_audit_events',
  );
  expect(result.rows).toHaveLength(1);
  expect(result.rows[0]).toMatchObject({
    action: 'project.browser_service',
    resource_id: 'project-a',
    changed_by_user_id: 'user-a',
  });
  expect(JSON.parse(result.rows[0].reason)).toEqual({
    previous: null,
    enabled: true,
    policyRevision: 2,
    authority: 'project',
    assignmentRevision: 3,
  });
  await expect(
    store.setBrowserEnabled({
      tenantId: 'tenant',
      groupId: 'project-a',
      enabled: false,
      actorUserId: 'user-a',
      audit,
    }),
  ).rejects.toThrow();
  const state = await pool.query(
    'SELECT enabled FROM leaf_foundation.project_services WHERE tenant_id=$1 AND group_id=$2 AND service_key=$3',
    ['tenant', 'project-a', 'browser'],
  );
  expect(state.rows).toEqual([{ enabled: true }]);
});

it('allows a canonical project and refuses a membership-only project in another tenant', async () => {
  const resource = {
    serverUrl: 'https://files.example.test',
    realm: 'tenant-realm',
    rootPath: 'Documents://801',
    displayName: 'Canonical project',
  };
  await expect(
    store.setFilexResource({
      tenantId: 'tenant',
      groupId: '801',
      resource,
      actorUserId: 'user-a',
      validateEffectiveResources: () => {},
    }),
  ).resolves.toMatchObject({ groupId: '801', resource: { rootPath: 'Documents://801' } });

  await expect(
    store.setFilexEnabled({
      tenantId: 'other-tenant',
      groupId: '801',
      enabled: true,
      actorUserId: 'user-a',
    }),
  ).rejects.toMatchObject({ code: 'PROJECT_SERVICE_PROJECT_NOT_FOUND' });
  await expect(
    store.setFilexResource({
      tenantId: 'other-tenant',
      groupId: '801',
      resource: { ...resource, rootPath: 'Documents://801' },
      actorUserId: 'user-a',
      validateEffectiveResources: () => {},
    }),
  ).rejects.toMatchObject({ code: 'PROJECT_SERVICE_PROJECT_NOT_FOUND' });

  const result = await pool.query(
    'SELECT group_id,enabled FROM leaf_foundation.project_services WHERE tenant_id=$1 AND service_key=$2 ORDER BY group_id',
    ['other-tenant', 'filex'],
  );
  expect(result.rows).toEqual([]);
});
