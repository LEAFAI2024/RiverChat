import type {
  WhatsAppCompanyPolicyClient,
  WhatsAppCompanyPolicyPool,
} from './whatsappCompanyPolicy';
import { WhatsAppRegistryStore } from './whatsappRegistry';

const tenantId = 'tenant-a';
const companyId = '12345678-1234-4234-8234-123456789abc';
const lineId = '22345678-1234-4234-8234-123456789abc';

function createRegistry() {
  const statements: Array<{ sql: string; values?: unknown[] }> = [];
  const client: WhatsAppCompanyPolicyClient = {
    async query<Row extends object = object>(sql: string, values?: unknown[]) {
      statements.push({ sql, values });
      const rows = sql.includes('SELECT 1 FROM leaf_whatsapp_company.companies') ||
        sql.includes('SELECT 1 FROM leaf_foundation.projects') ||
        sql.includes('SELECT 1 FROM leaf_whatsapp_company.lines')
        ? [{}]
        : [];
      return { rows: rows as Row[], rowCount: rows.length };
    },
    release: jest.fn(),
  };
  const pool: WhatsAppCompanyPolicyPool = { connect: async () => client };
  return { registry: new WhatsAppRegistryStore(pool), statements };
}

const audit = {
  tenantId,
  expectedRevision: 0,
  enabled: true,
  auditId: '32345678-1234-4234-8234-123456789abc',
  actorUserId: 'admin-a',
  reason: 'Configure relationship',
};

test('serializes initial Project Company relationships by tenant and LEAF Group ID', async () => {
  const { registry, statements } = createRegistry();

  await registry.setProjectCompany({ ...audit, groupId: 'group-a', companyId });

  const lock = statements.find(({ sql }) => sql.includes('pg_advisory_xact_lock'));
  const projectRead = statements.findIndex(({ sql }) => sql.includes('FROM leaf_foundation.projects'));
  const currentRead = statements.findIndex(({ sql }) => sql.includes('project_companies') && sql.includes('FOR UPDATE'));
  expect(lock?.values).toEqual([
    JSON.stringify(['leaf.whatsapp.registry-link', tenantId, 'project_company', 'group-a']),
  ]);
  expect(statements.findIndex(({ sql }) => sql.includes('pg_advisory_xact_lock'))).toBeLessThan(
    projectRead,
  );
  expect(projectRead).toBeLessThan(currentRead);
});

test('serializes initial Company Number relationships by tenant, Company, and Number', async () => {
  const { registry, statements } = createRegistry();

  await registry.setCompanyNumber({ ...audit, companyId, lineId });

  const lock = statements.find(({ sql }) => sql.includes('pg_advisory_xact_lock'));
  const currentRead = statements.findIndex(({ sql }) => sql.includes('company_numbers') && sql.includes('FOR UPDATE'));
  expect(lock?.values).toEqual([
    JSON.stringify([
      'leaf.whatsapp.registry-link',
      tenantId,
      'company_number',
      companyId,
      lineId,
    ]),
  ]);
  expect(statements.findIndex(({ sql }) => sql.includes('pg_advisory_xact_lock'))).toBeLessThan(
    currentRead,
  );
});
