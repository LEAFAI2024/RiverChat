import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { OrganizationDirectoryStore } from './organizationDirectory';
import { OrganizationMembershipStore } from './organizationMembership';
import type { OrganizationMembershipWrite } from './organizationMembership';

const tenantId = 'organization-member-fixture';
const companyId = 'abcdefab-cdef-4abc-8def-abcdefabcdef';
const userId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
let pool: Pool;
let members: OrganizationMembershipStore;
const write = (
  overrides: Partial<OrganizationMembershipWrite> = {},
): OrganizationMembershipWrite => ({
  tenantId,
  companyId,
  userId,
  relationship: 'affiliated',
  title: null,
  active: true,
  expectedRevision: 0,
  actorUserId: 'bbbbbbbbbbbbbbbbbbbbbbbb',
  authorizationRevision: 7,
  operationId: randomUUID(),
  reason: 'Explicit isolated business affiliation fixture',
  ...overrides,
});
beforeAll(async () => {
  if (
    process.env.IDENTITY_TEST_POSTGRES_URI !==
      'postgres://identity_fixture:identity-fixture-only@127.0.0.1:5432/identity_fixture' ||
    process.env.IDENTITY_TEST_ISOLATED_NAMESPACE !== 'identity-organization-fixture'
  )
    throw new Error('ISOLATED_ORGANIZATION_FIXTURE_REQUIRED');
  pool = new Pool({ connectionString: process.env.IDENTITY_TEST_POSTGRES_URI, max: 4 });
  await new OrganizationDirectoryStore(pool).initialize();
  members = new OrganizationMembershipStore(pool);
  await Promise.all([members.initialize(), members.initialize()]);
});
beforeEach(async () => {
  await pool.query(
    'TRUNCATE leaf_directory.organization_membership_events,leaf_directory.organization_memberships,leaf_directory.organization_events,leaf_directory.organization_profiles,leaf_whatsapp_company.companies',
  );
  await new OrganizationDirectoryStore(pool).save({
    tenantId,
    companyId,
    name: 'Isolated Company',
    expectedRevision: 0,
    actorUserId: userId,
    authorizationRevision: 1,
    operationId: randomUUID(),
    reason: 'Isolated company fixture',
    profile: {
      kind: 'commercial',
      legalName: null,
      registrationNumber: null,
      address: null,
      contactNumber: null,
      contactEmail: null,
      latitude: null,
      longitude: null,
      chairpersonName: null,
    },
  });
});
afterAll(async () => {
  await pool?.end();
});

it('records explicit affiliations without inventing an employment type or replacing user IDs', async () => {
  const first = await members.save(write());
  const second = await members.save(
    write({
      userId: 'cccccccccccccccccccccccc',
      relationship: 'employee',
      title: 'Building manager',
    }),
  );
  expect(first).toMatchObject({
    companyId,
    userId,
    relationship: 'affiliated',
    title: null,
    revision: 1,
  });
  expect(await members.list(tenantId, companyId)).toEqual([first, second]);
  expect(await members.listUserIds(tenantId, [companyId])).toEqual([userId, second.userId]);
});

it('serializes concurrent edits and retains exact previous state in the same transaction audit', async () => {
  await members.save(write());
  const result = await Promise.allSettled([
    members.save(write({ expectedRevision: 1, active: false })),
    members.save(write({ expectedRevision: 1, title: 'Explicit new title' })),
  ]);
  expect(result.filter((entry) => entry.status === 'fulfilled')).toHaveLength(1);
  expect(result.filter((entry) => entry.status === 'rejected')).toMatchObject([
    { reason: { code: 'ORGANIZATION_MEMBER_CONFLICT' } },
  ]);
  const events = await pool.query(
    'SELECT previous_relationship,previous_title,previous_active,expected_revision,revision,actor_user_id,authorization_revision FROM leaf_directory.organization_membership_events ORDER BY revision',
  );
  expect(events.rows).toEqual([
    {
      previous_relationship: null,
      previous_title: null,
      previous_active: null,
      expected_revision: 0,
      revision: 1,
      actor_user_id: 'bbbbbbbbbbbbbbbbbbbbbbbb',
      authorization_revision: '7',
    },
    {
      previous_relationship: 'affiliated',
      previous_title: null,
      previous_active: true,
      expected_revision: 1,
      revision: 2,
      actor_user_id: 'bbbbbbbbbbbbbbbbbbbbbbbb',
      authorization_revision: '7',
    },
  ]);
});

it('keeps retired membership history but excludes it from the active company directory', async () => {
  await members.save(write());
  await members.save(write({ expectedRevision: 1, active: false }));
  expect(await members.listUserIds(tenantId, [companyId])).toEqual([]);
  expect(await members.list(tenantId, companyId)).toMatchObject([
    { userId, active: false, revision: 2 },
  ]);
});

it('treats UUID case aliases as one relationship during concurrent first registration', async () => {
  const results = await Promise.allSettled([
    members.save(write({ title: 'First concurrent declaration' })),
    members.save(write({ companyId: companyId.toUpperCase(), title: 'Second concurrent declaration' })),
  ]);
  expect(results.filter((entry) => entry.status === 'fulfilled')).toHaveLength(1);
  expect(results.filter((entry) => entry.status === 'rejected')).toMatchObject([
    { reason: { code: 'ORGANIZATION_MEMBER_CONFLICT' } },
  ]);
  const records = await members.list(tenantId, companyId);
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({ companyId, userId, revision: 1 });
  const events = await pool.query('SELECT expected_revision,revision,title FROM leaf_directory.organization_membership_events');
  expect(events.rows).toEqual([{ expected_revision: 0, revision: 1, title: records[0].title }]);
});

it('rolls back membership changes when an operation ID collides with existing audit evidence', async () => {
  const change = write();
  await members.save(change);
  await expect(
    members.save({ ...change, userId: 'dddddddddddddddddddddddd' }),
  ).rejects.toMatchObject({ code: 'ORGANIZATION_MEMBER_CONFLICT' });
  expect(await members.list(tenantId, companyId)).toHaveLength(1);
  expect(
    (
      await pool.query(
        'SELECT count(*)::int AS n FROM leaf_directory.organization_membership_events',
      )
    ).rows[0].n,
  ).toBe(1);
});

it('rejects cross-tenant company writes and does not leak another tenant member IDs', async () => {
  await members.save(write());
  expect(await members.listUserIds('another-fixture-tenant', [companyId])).toEqual([]);
  await expect(members.save(write({ tenantId: 'another-fixture-tenant' }))).rejects.toMatchObject({
    code: 'ORGANIZATION_NOT_FOUND',
  });
});

it('rejects malformed account IDs before persisting a relationship', async () => {
  await expect(members.save(write({ userId: 'whatsapp:123' }))).rejects.toThrow();
  expect(await members.list(tenantId, companyId)).toEqual([]);
});
