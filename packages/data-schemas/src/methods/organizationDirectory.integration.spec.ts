import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { OrganizationDirectoryStore } from './organizationDirectory';
import { OrganizationMembershipStore } from './organizationMembership';
import type { OrganizationWrite } from './organizationDirectory';

let pool: Pool;
let directory: OrganizationDirectoryStore;
const companyId = randomUUID();
const tenantId = 'organization-fixture';
const write = (overrides: Partial<OrganizationWrite> = {}): OrganizationWrite => ({
  tenantId,
  companyId,
  name: 'Fixture Community Organization',
  expectedRevision: 0,
  actorUserId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
  authorizationRevision: 1,
  operationId: randomUUID(),
  reason: 'Register isolated fixture',
  profile: {
    kind: 'nonprofit',
    legalName: null,
    registrationNumber: null,
    address: null,
    contactNumber: null,
    contactEmail: null,
    latitude: null,
    longitude: null,
    chairpersonName: null,
  },
  ...overrides,
});

beforeAll(async () => {
  const uri = process.env.IDENTITY_TEST_POSTGRES_URI;
  if (
    uri !== 'postgres://identity_fixture:identity-fixture-only@127.0.0.1:5432/identity_fixture' ||
    process.env.IDENTITY_TEST_ISOLATED_NAMESPACE !== 'identity-organization-fixture'
  ) {
    throw new Error('ISOLATED_ORGANIZATION_FIXTURE_REQUIRED');
  }
  pool = new Pool({ connectionString: uri, max: 4 });
  directory = new OrganizationDirectoryStore(pool);
  await Promise.all([directory.initialize(), directory.initialize()]);
  await new OrganizationMembershipStore(pool).initialize();
  await pool.query(
    'CREATE TABLE IF NOT EXISTS public.synchronized_project_guard (project_id text PRIMARY KEY, sop text NOT NULL)',
  );
  await pool.query(
    "INSERT INTO public.synchronized_project_guard VALUES ('native-project-764','Preserved synchronized SOP') ON CONFLICT (project_id) DO NOTHING",
  );
});
beforeEach(async () => {
  await pool.query(
    'TRUNCATE leaf_directory.organization_membership_events,leaf_directory.organization_memberships,leaf_directory.organization_events,leaf_directory.organization_profiles,leaf_whatsapp_company.companies',
  );
});
afterAll(async () => {
  await pool?.end();
});

it('registers one formal organization without any WhatsApp resource table', async () => {
  const result = await directory.save(write());
  expect(result).toMatchObject({ companyId, revision: 1, profile: { kind: 'nonprofit' } });
  expect(await directory.list(tenantId)).toEqual([result]);
  expect(
    (await pool.query("SELECT to_regclass('leaf_whatsapp_company.company_numbers') AS channels"))
      .rows[0].channels,
  ).toBeNull();
  const events = await pool.query(
    'SELECT phase,revision,actor_user_id,authorization_revision FROM leaf_directory.organization_events ORDER BY phase',
  );
  expect(events.rows).toEqual([
    {
      phase: 'after',
      revision: 1,
      actor_user_id: 'aaaaaaaaaaaaaaaaaaaaaaaa',
      authorization_revision: '1',
    },
    {
      phase: 'before',
      revision: 0,
      actor_user_id: 'aaaaaaaaaaaaaaaaaaaaaaaa',
      authorization_revision: '1',
    },
  ]);
});

it('extends the existing company ID and name authority without inventing a profile', async () => {
  await pool.query(
    `INSERT INTO leaf_whatsapp_company.companies (tenant_id,company_id,name,revision,created_by_user_id)
    VALUES ($1,$2,'Existing Company',4,'bbbbbbbbbbbbbbbbbbbbbbbb')`,
    [tenantId, companyId],
  );
  expect(await directory.list(tenantId)).toEqual([
    { companyId, name: 'Existing Company', revision: 4, profile: null },
  ]);
  await directory.save(write({ expectedRevision: 4, name: 'Existing Company' }));
  expect(
    (await pool.query('SELECT count(*) FROM leaf_whatsapp_company.companies')).rows[0].count,
  ).toBe('1');
  expect((await directory.list(tenantId))[0]).toMatchObject({ companyId, revision: 5 });
});

it('isolates identical organization IDs by their trusted tenant', async () => {
  await directory.save(write());
  expect(await directory.list('other-fixture-tenant')).toEqual([]);
  await directory.save(write({ tenantId: 'other-fixture-tenant', name: 'Other Organization' }));
  expect((await directory.list(tenantId))[0].name).toBe('Fixture Community Organization');
});

it('returns only matching company names in the trusted tenant without treating search text as a pattern', async () => {
  await directory.save(write());
  await directory.save(write({ tenantId: 'other-fixture-tenant', name: 'Fixture Other' }));
  expect(await directory.searchNames(tenantId, '  fixture  ')).toEqual([
    { companyId, name: 'Fixture Community Organization' },
  ]);
  expect(await directory.searchNames(tenantId, '%_')).toEqual([]);
  await expect(directory.searchNames(tenantId, 'x')).rejects.toThrow();
});

it('allows only one concurrent edit at the same company revision', async () => {
  await directory.save(write());
  const results = await Promise.allSettled([
    directory.save(write({ expectedRevision: 1, name: 'Candidate A' })),
    directory.save(write({ expectedRevision: 1, name: 'Candidate B' })),
  ]);
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
  expect((await directory.list(tenantId))[0].revision).toBe(2);
  expect(
    (await pool.query('SELECT count(*) FROM leaf_directory.organization_events')).rows[0].count,
  ).toBe('4');
});

it('rolls back the entire profile and company change if its audit operation already exists', async () => {
  const initial = write();
  await directory.save(initial);
  await expect(
    directory.save({ ...initial, expectedRevision: 1, name: 'Must roll back' }),
  ).rejects.toThrow();
  expect((await directory.list(tenantId))[0]).toMatchObject({ revision: 1, name: initial.name });
});

it('rejects an incomplete location before making any change', async () => {
  const initial = write();
  await expect(
    directory.save({ ...initial, profile: { ...initial.profile, latitude: 3.1 } }),
  ).rejects.toThrow();
  expect(await directory.list(tenantId)).toEqual([]);
  expect(
    (await pool.query('SELECT count(*) FROM leaf_directory.organization_events')).rows[0].count,
  ).toBe('0');
});

it('never changes the existing synchronized project and SOP records', async () => {
  await directory.initialize();
  await directory.save(write());
  expect((await pool.query('SELECT * FROM public.synchronized_project_guard')).rows).toEqual([
    { project_id: 'native-project-764', sop: 'Preserved synchronized SOP' },
  ]);
});
