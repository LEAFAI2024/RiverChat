import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { OrganizationDirectoryStore } from './organizationDirectory';
import { OrganizationFounderStore } from './organizationFounder';
import { OrganizationMembershipStore } from './organizationMembership';

let pool: Pool; let founders: OrganizationFounderStore;
const tenantId = 'founder-fixture';
const userId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const profile = { kind: 'commercial' as const, legalName: null, registrationNumber: null, address: null, contactNumber: null, contactEmail: null, latitude: null, longitude: null, chairpersonName: null };
beforeAll(async () => {
  if (process.env.IDENTITY_TEST_POSTGRES_URI !== 'postgres://identity_fixture:identity-fixture-only@127.0.0.1:5432/identity_fixture' || process.env.IDENTITY_TEST_ISOLATED_NAMESPACE !== 'identity-organization-fixture') throw new Error('ISOLATED_ORGANIZATION_FIXTURE_REQUIRED');
  pool = new Pool({ connectionString: process.env.IDENTITY_TEST_POSTGRES_URI, max: 4 });
  await new OrganizationDirectoryStore(pool).initialize();
  await new OrganizationMembershipStore(pool).initialize();
  founders = new OrganizationFounderStore(pool); await founders.initialize();
});
afterAll(async () => { await pool?.end(); });
it('creates the company and a founder intent together without granting any role', async () => {
  const companyId = randomUUID(); const operationId = randomUUID();
  const result = await founders.create({ tenantId, companyId, userId, operationId, name: 'Founder fixture', profile, policyRevision: 1 });
  expect(result).toMatchObject({ tenantId, companyId, userId, operationId, status: 'pending' });
  expect(await founders.read(tenantId, companyId, userId, operationId)).toEqual(result);
  expect(await founders.create({ tenantId, companyId, userId, operationId, name: 'Founder fixture', profile, policyRevision: 2 })).toEqual(result);
  await expect(founders.create({ tenantId, companyId, userId, operationId, name: 'Different name', profile, policyRevision: 2 })).rejects.toMatchObject({ code: 'FOUNDER_CONFLICT' });
  expect(await founders.read(tenantId, companyId, 'bbbbbbbbbbbbbbbbbbbbbbbb', operationId)).toBeNull();
  await expect(founders.complete(tenantId, companyId, userId, operationId, async () => false)).rejects.toMatchObject({ code: 'FOUNDER_CONFLICT' });
  expect(await founders.read(tenantId, companyId, userId, operationId)).toMatchObject({ status: 'pending' });
  expect(await founders.complete(tenantId, companyId, userId, operationId, async () => true)).toMatchObject({ status: 'complete' });
  const company = await new OrganizationDirectoryStore(pool).list(tenantId);
  expect(company.some((item) => item.companyId === companyId)).toBe(true);
  expect(await new OrganizationMembershipStore(pool).list(tenantId, companyId)).toMatchObject([{ userId, active: true, relationship: 'affiliated' }]);
  const events = await pool.query('SELECT phase FROM leaf_directory.organization_events WHERE tenant_id=$1 AND operation_id=$2 ORDER BY phase', [tenantId, operationId]);
  expect(events.rows.map((row) => row.phase)).toEqual(['after', 'before']);
});
it('prevents concurrent duplicate names from creating another company or intent', async () => {
  const create = () => founders.create({ tenantId, companyId: randomUUID(), userId, operationId: randomUUID(), name: 'Concurrent fixture', profile, policyRevision: 1 });
  const results = await Promise.allSettled([create(), create()]);
  expect(results.filter((value) => value.status === 'fulfilled')).toHaveLength(1);
  expect(results.filter((value) => value.status === 'rejected')).toHaveLength(1);
  expect((await new OrganizationDirectoryStore(pool).list(tenantId)).filter((item) => item.name === 'Concurrent fixture')).toHaveLength(1);
});
it('serializes a company rename with a first-admin registration of the same name', async () => {
  const directory = new OrganizationDirectoryStore(pool);
  const companyId = randomUUID();
  await directory.save({ tenantId, companyId, name: 'Rename source', expectedRevision: 0, profile, actorUserId: userId, authorizationRevision: 1, operationId: randomUUID(), reason: 'Fixture' });
  const results = await Promise.allSettled([
    directory.save({ tenantId, companyId, name: 'Contended name', expectedRevision: 1, profile, actorUserId: userId, authorizationRevision: 1, operationId: randomUUID(), reason: 'Fixture' }),
    founders.create({ tenantId, companyId: randomUUID(), userId, operationId: randomUUID(), name: 'Contended name', profile, policyRevision: 1 }),
  ]);
  expect(results.filter((value) => value.status === 'fulfilled')).toHaveLength(1);
  expect((await directory.list(tenantId)).filter((item) => item.name === 'Contended name')).toHaveLength(1);
});
