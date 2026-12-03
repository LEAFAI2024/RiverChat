import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { OrganizationDirectoryStore, OrganizationMembershipStore, OrganizationJoinRequestStore, OrganizationFounderStore } from '@librechat/data-schemas';
import type { AdministrationAccess } from '@librechat/data-schemas';
import { createOrganizationMemberHandlers } from './organizationMembers';

const owner = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const target = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const administrator = 'cccccccccccccccccccccccc';
const companyId = randomUUID();
const tenantId = 'organization-member-http-fixture';
let pool: Pool;
let members: OrganizationMembershipStore;
let authority: AdministrationAccess;
const profiles = async (userIds: readonly string[]) =>
  userIds.map((userId) => ({
    userId,
    name: 'Existing fixture user',
    email: 'fixture-user@example.invalid',
  }));
const userRead = jest.fn(profiles);
const unavailable = jest.fn();
const input = () => ({
  relationship: 'affiliated',
  title: null,
  active: true,
  expectedRevision: 0,
  expectedPolicyRevision: 7,
  operationId: randomUUID(),
  reason: 'Explicit isolated fixture affiliation',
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
  await members.initialize();
  await new OrganizationJoinRequestStore(pool).initialize();
  await new OrganizationFounderStore(pool).initialize();
});
beforeEach(async () => {
  await pool.query(
    'TRUNCATE leaf_directory.organization_founder_intents,leaf_directory.organization_join_requests,leaf_directory.organization_membership_events,leaf_directory.organization_memberships,leaf_directory.organization_events,leaf_directory.organization_profiles,leaf_whatsapp_company.companies',
  );
  await new OrganizationDirectoryStore(pool).save({
    tenantId,
    companyId,
    name: 'Isolated HTTP Company',
    expectedRevision: 0,
    actorUserId: owner,
    authorizationRevision: 7,
    operationId: randomUUID(),
    reason: 'Isolated HTTP company fixture',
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
  authority = {
    userId: owner,
    ownerUserId: owner,
    policyRevision: 7,
    isOwner: true,
    assignments: [],
  };
  userRead.mockReset().mockImplementation(profiles);
  unavailable.mockClear();
});
afterAll(async () => {
  await pool?.end();
});

/** Authentication and Mongo User/Owner reads are independently tested external ports for this real HTTP/SQL boundary. */
function api(actor: string | null = owner) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (actor) Object.assign(req, { user: { id: actor, role: 'ADMIN' } });
    next();
  });
  const handlers = createOrganizationMemberHandlers({
    readAdministrationAccess: async () => authority,
    members,
    tenantId: () => tenantId,
    reportUnavailable: unavailable,
    scopeExists: async (scope) =>
      scope.tenantId === tenantId && scope.scopeType === 'company' && scope.scopeId === companyId,
    userExists: async (userId) => userId === target,
    readUsers: userRead,
  });
  app.get('/companies/:companyId/members', handlers.list);
  app.put('/companies/:companyId/members/:userId', handlers.update);
  return app;
}

it('confirms an existing User affiliation and joins only the exact member profiles', async () => {
  const app = api();
  await request(app).put(`/companies/${companyId}/members/${target}`).send(input()).expect(200);
  const read = await request(app).get(`/companies/${companyId}/members`).expect(200);
  expect(read.headers['cache-control']).toBe('no-store');
  expect(read.body).toMatchObject({
    companyId,
    members: [
      {
        userId: target,
        relationship: 'affiliated',
        revision: 1,
        user: { name: 'Existing fixture user', email: 'fixture-user@example.invalid' },
      },
    ],
  });
  expect(userRead).toHaveBeenCalledWith([target]);
});

it('allows exact Company Admin reads but reserves affiliation changes to Owner', async () => {
  await request(api()).put(`/companies/${companyId}/members/${target}`).send(input()).expect(200);
  authority = {
    ...authority,
    userId: administrator,
    isOwner: false,
    assignments: [
      { tenantId, scopeType: 'company', scopeId: companyId, active: true, revision: 1 },
    ],
  };
  await request(api(administrator)).get(`/companies/${companyId}/members`).expect(200);
  await request(api(administrator))
    .put(`/companies/${companyId}/members/${target}`)
    .send({ ...input(), expectedRevision: 1, active: false })
    .expect(403);
  expect(await members.listUserIds(tenantId, [companyId])).toEqual([target]);
});

it('does not use ADMIN role or a Project assignment as company membership authority', async () => {
  authority = {
    ...authority,
    userId: administrator,
    isOwner: false,
    assignments: [
      { tenantId, scopeType: 'project', scopeId: companyId, active: true, revision: 1 },
    ],
  };
  await request(api(administrator)).get(`/companies/${companyId}/members`).expect(403);
  await request(api(administrator))
    .put(`/companies/${companyId}/members/${target}`)
    .send(input())
    .expect(403);
  expect(userRead).not.toHaveBeenCalled();
  expect(await members.list(tenantId, companyId)).toEqual([]);
});

it('rechecks a revoked assignment instead of serving cached member details', async () => {
  authority = {
    ...authority,
    userId: administrator,
    isOwner: false,
    assignments: [
      { tenantId, scopeType: 'company', scopeId: companyId, active: true, revision: 1 },
    ],
  };
  const app = api(administrator);
  await request(app).get(`/companies/${companyId}/members`).expect(200);
  authority = { ...authority, assignments: [] };
  await request(app).get(`/companies/${companyId}/members`).expect(403);
});

it('retains inactive affiliation history without exposing a former member current profile', async () => {
  const app = api();
  await request(app).put(`/companies/${companyId}/members/${target}`).send(input()).expect(200);
  await request(app).put(`/companies/${companyId}/members/${target}`)
    .send({ ...input(), expectedRevision: 1, active: false }).expect(200);
  authority = { ...authority, userId: administrator, isOwner: false,
    assignments: [{ tenantId, scopeType: 'company', scopeId: companyId, active: true, revision: 1 }] };
  userRead.mockResolvedValueOnce([{ userId: target, name: 'Changed after departure', email: 'new-private@example.invalid' }]);
  const read = await request(api(administrator)).get(`/companies/${companyId}/members`).expect(200);
  expect(read.body.members).toMatchObject([{ userId: target, active: false, user: null }]);
  expect(userRead).not.toHaveBeenCalled();
  expect(JSON.stringify(read.body)).not.toContain('new-private');
  authority = { userId: owner, ownerUserId: owner, policyRevision: 7, isOwner: true, assignments: [] };
  const ownerRead = await request(app).get(`/companies/${companyId}/members`).expect(200);
  expect(ownerRead.body.members[0].user.email).toBe('new-private@example.invalid');
});

it('rejects unknown accounts and stale policy without creating either a User or an affiliation', async () => {
  const app = api();
  await request(app)
    .put(`/companies/${companyId}/members/eeeeeeeeeeeeeeeeeeeeeeee`)
    .send(input())
    .expect(404);
  await request(app)
    .put(`/companies/${companyId}/members/${target}`)
    .send({ ...input(), expectedPolicyRevision: 6 })
    .expect(409);
  expect(await members.list(tenantId, companyId)).toEqual([]);
});

it('rejects actor spoofing, invalid IDs and unauthenticated requests before writes', async () => {
  await request(api())
    .put(`/companies/${companyId}/members/${target}`)
    .send({ ...input(), actorUserId: administrator })
    .expect(400);
  await request(api())
    .put(`/companies/${companyId}/members/whatsapp-user`)
    .send(input())
    .expect(400);
  await request(api(null)).get(`/companies/${companyId}/members`).expect(401);
  expect(await members.list(tenantId, companyId)).toEqual([]);
});

it('fails closed when an account profile port returns a different User ID', async () => {
  await request(api()).put(`/companies/${companyId}/members/${target}`).send(input()).expect(200);
  userRead.mockResolvedValueOnce([
    { userId: administrator, name: 'Out of scope private name', email: 'private@example.invalid' },
  ]);
  const read = await request(api()).get(`/companies/${companyId}/members`).expect(503);
  expect(JSON.stringify(read.body)).not.toContain('Out of scope');
  expect(unavailable).toHaveBeenCalledTimes(1);
});
