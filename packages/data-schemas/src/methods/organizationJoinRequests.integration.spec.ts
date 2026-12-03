import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { OrganizationDirectoryStore } from './organizationDirectory';
import { OrganizationMembershipStore } from './organizationMembership';
import { OrganizationJoinRequestStore } from './organizationJoinRequests';

const tenantId = 'join-request-fixture';
const companyId = 'abcdefab-cdef-4abc-8def-abcdefabcdef';
const userId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const actorUserId = 'bbbbbbbbbbbbbbbbbbbbbbbb';
let pool: Pool;
let requests: OrganizationJoinRequestStore;
beforeAll(async () => {
  if (process.env.IDENTITY_TEST_POSTGRES_URI !== 'postgres://identity_fixture:identity-fixture-only@127.0.0.1:5432/identity_fixture' || process.env.IDENTITY_TEST_ISOLATED_NAMESPACE !== 'identity-organization-fixture') throw new Error('ISOLATED_ORGANIZATION_FIXTURE_REQUIRED');
  pool = new Pool({ connectionString: process.env.IDENTITY_TEST_POSTGRES_URI, max: 4 });
  const companies = new OrganizationDirectoryStore(pool);
  await companies.initialize();
  await new OrganizationMembershipStore(pool).initialize();
  requests = new OrganizationJoinRequestStore(pool);
  await requests.initialize();
  await companies.save({ tenantId, companyId, name: 'Join request fixture', expectedRevision: 0, actorUserId, authorizationRevision: 1, operationId: randomUUID(), reason: 'Fixture', profile: { kind: 'commercial', legalName: null, registrationNumber: null, address: null, contactNumber: null, contactEmail: null, latitude: null, longitude: null, chairpersonName: null } });
});
afterAll(async () => { await pool?.end(); });
it('creates only a pending request until a scoped administrator approves it', async () => {
  const requestId = randomUUID();
  await expect(requests.submit({ tenantId, companyId, userId, requestId })).resolves.toMatchObject({ status: 'pending' });
  expect(await requests.listForUser(tenantId, userId)).toMatchObject([{ requestId, status: 'pending' }]);
  expect(await requests.listForUser(tenantId, '999999999999999999999999')).toEqual([]);
  expect((await new OrganizationMembershipStore(pool).list(tenantId, companyId))).toEqual([]);
  expect(await requests.listPending(tenantId, companyId)).toHaveLength(1);
  await expect(requests.decide({ tenantId, companyId, userId, requestId, actorUserId, policyRevision: 1, decision: 'approved', operationId: randomUUID() })).resolves.toMatchObject({ status: 'approved' });
  expect(await new OrganizationMembershipStore(pool).list(tenantId, companyId)).toMatchObject([{ userId, relationship: 'affiliated', active: true }]);
  expect(await requests.listPending(tenantId, companyId)).toEqual([]);
  await expect(requests.decide({ tenantId, companyId, userId, requestId, actorUserId, policyRevision: 1, decision: 'approved', operationId: randomUUID() })).rejects.toMatchObject({ code: 'JOIN_REQUEST_CONFLICT' });
});
it('replays an identical submission without granting access or accepting another user', async () => {
  const requestId = randomUUID();
  const applicant = '777777777777777777777777';
  const first = await requests.submit({ tenantId, companyId, userId: applicant, requestId });
  expect(await requests.submit({ tenantId, companyId, userId: applicant, requestId })).toEqual(first);
  await expect(requests.submit({ tenantId, companyId, userId: 'eeeeeeeeeeeeeeeeeeeeeeee', requestId })).rejects.toMatchObject({ code: 'JOIN_REQUEST_CONFLICT' });
  expect((await new OrganizationMembershipStore(pool).list(tenantId, companyId)).some((entry) => entry.userId === applicant)).toBe(false);
});
it('rejecting an application does not create membership', async () => {
  const other = 'cccccccccccccccccccccccc';
  const requestId = randomUUID();
  await requests.submit({ tenantId, companyId, userId: other, requestId });
  await requests.decide({ tenantId, companyId, userId: other, requestId, actorUserId, policyRevision: 1, decision: 'rejected', operationId: randomUUID() });
  expect((await new OrganizationMembershipStore(pool).list(tenantId, companyId)).some((member) => member.userId === other)).toBe(false);
});
it('does not approve a request in another company or create duplicate pending applications', async () => {
  const other = 'dddddddddddddddddddddddd';
  const requestId = randomUUID();
  await requests.submit({ tenantId, companyId, userId: other, requestId });
  await expect(requests.submit({ tenantId, companyId, userId: other, requestId: randomUUID() })).rejects.toMatchObject({ code: 'JOIN_REQUEST_CONFLICT' });
  await expect(requests.decide({ tenantId, companyId: '11111111-1111-4111-8111-111111111111', userId: other, requestId, actorUserId, policyRevision: 1, decision: 'approved', operationId: randomUUID() })).rejects.toMatchObject({ code: 'JOIN_REQUEST_NOT_FOUND' });
  expect((await new OrganizationMembershipStore(pool).list(tenantId, companyId)).some((member) => member.userId === other)).toBe(false);
});
it('reactivates an inactive membership with its prior details and revision in the audit', async () => {
  const returning = 'eeeeeeeeeeeeeeeeeeeeeeee';
  await new OrganizationMembershipStore(pool).save({ tenantId, companyId, userId: returning, relationship: 'employee', title: 'Technician', active: false, expectedRevision: 0, actorUserId, authorizationRevision: 1, operationId: randomUUID(), reason: 'Fixture' });
  const requestId = randomUUID();
  await requests.submit({ tenantId, companyId, userId: returning, requestId });
  await requests.decide({ tenantId, companyId, userId: returning, requestId, actorUserId, policyRevision: 1, decision: 'approved', operationId: randomUUID() });
  const member = (await new OrganizationMembershipStore(pool).list(tenantId, companyId)).find((entry) => entry.userId === returning);
  expect(member).toMatchObject({ active: true, revision: 2, relationship: 'employee', title: 'Technician' });
  const event = await pool.query('SELECT previous_active,previous_relationship,expected_revision FROM leaf_directory.organization_membership_events WHERE tenant_id=$1 AND user_id=$2 AND revision=2', [tenantId, returning]);
  expect(event.rows[0]).toMatchObject({ previous_active: false, previous_relationship: 'employee', expected_revision: 1 });
});
it('does not allow one operation ID to decide two requests', async () => {
  const first = '111111111111111111111111';
  const second = '222222222222222222222222';
  const firstId = randomUUID(); const secondId = randomUUID(); const operationId = randomUUID();
  await requests.submit({ tenantId, companyId, userId: first, requestId: firstId });
  await requests.submit({ tenantId, companyId, userId: second, requestId: secondId });
  await requests.decide({ tenantId, companyId, userId: first, requestId: firstId, actorUserId, policyRevision: 1, decision: 'rejected', operationId });
  await expect(requests.decide({ tenantId, companyId, userId: second, requestId: secondId, actorUserId, policyRevision: 1, decision: 'approved', operationId })).rejects.toMatchObject({ code: 'JOIN_REQUEST_CONFLICT' });
  expect((await new OrganizationMembershipStore(pool).list(tenantId, companyId)).some((entry) => entry.userId === second)).toBe(false);
  expect((await requests.listPending(tenantId, companyId)).some((entry) => entry.requestId === secondId)).toBe(true);
});
it('allows only one of two concurrent decisions and commits membership consistently', async () => {
  const concurrentUser = 'ffffffffffffffffffffffff';
  const requestId = randomUUID();
  await requests.submit({ tenantId, companyId, userId: concurrentUser, requestId });
  const results = await Promise.allSettled(['approved', 'rejected'].map((decision) => requests.decide({
    tenantId, companyId, userId: concurrentUser, requestId, actorUserId, policyRevision: 1,
    decision: decision as 'approved' | 'rejected', operationId: randomUUID(),
  })));
  const succeeded = results.filter((entry) => entry.status === 'fulfilled');
  expect(succeeded).toHaveLength(1);
  expect(results.filter((entry) => entry.status === 'rejected')).toHaveLength(1);
  const outcome = succeeded[0];
  if (outcome.status !== 'fulfilled') throw new Error('EXPECTED_DECISION');
  const membership = (await new OrganizationMembershipStore(pool).list(tenantId, companyId)).find((entry) => entry.userId === concurrentUser);
  expect(Boolean(membership)).toBe(outcome.value.status === 'approved');
});
