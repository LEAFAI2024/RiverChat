import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { OrganizationDirectoryStore, OrganizationMembershipStore, OrganizationJoinRequestStore, OrganizationFounderStore } from '@librechat/data-schemas';
import type { AdministrationAccess, OrganizationWrite } from '@librechat/data-schemas';
import { createOrganizationHandlers } from './organizations';
import { createOrganizationDirectoryRuntime } from './organizationRuntime';
import { bootstrapSQL } from '../leaf/foundation/migration';

const owner = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const admin = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const tenantId = 'organization-http-fixture';
let pool: Pool;
let directory: OrganizationDirectoryStore;
let assignments: AdministrationAccess['assignments'] = [];
const unavailable = jest.fn();
const profile: OrganizationWrite['profile'] = {
  kind: 'commercial',
  legalName: null,
  registrationNumber: null,
  address: null,
  contactNumber: null,
  contactEmail: null,
  latitude: null,
  longitude: null,
  chairpersonName: null,
};
const input = (overrides: object = {}) => ({
  name: 'Fixture Company',
  profile,
  expectedRevision: 0,
  expectedPolicyRevision: 7,
  operationId: randomUUID(),
  reason: 'Isolated HTTP fixture',
  ...overrides,
});

beforeAll(async () => {
  const connectionString = process.env.IDENTITY_TEST_POSTGRES_URI;
  if (
    connectionString !==
      'postgres://identity_fixture:identity-fixture-only@127.0.0.1:5432/identity_fixture' ||
    process.env.IDENTITY_TEST_ISOLATED_NAMESPACE !== 'identity-organization-fixture'
  )
    throw new Error('ISOLATED_ORGANIZATION_FIXTURE_REQUIRED');
  pool = new Pool({ connectionString, max: 4 });
  directory = new OrganizationDirectoryStore(pool);
  await directory.initialize();
  await new OrganizationMembershipStore(pool).initialize();
  await new OrganizationJoinRequestStore(pool).initialize();
  await new OrganizationFounderStore(pool).initialize();
});
beforeEach(async () => {
  await pool.query(
    'TRUNCATE leaf_directory.organization_founder_intents,leaf_directory.organization_join_requests,leaf_directory.organization_membership_events,leaf_directory.organization_memberships,leaf_directory.organization_events,leaf_directory.organization_profiles,leaf_whatsapp_company.companies',
  );
  assignments = [];
  unavailable.mockClear();
});
afterAll(async () => {
  await pool?.end();
});

/** JWT authentication and the independently tested Mongo authority are trusted external ports here. */
function api(actor?: string, fail = false) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (actor) Object.assign(req, { user: { id: actor, role: 'ADMIN' } });
    next();
  });
  const handlers = createOrganizationHandlers({
    directory: fail
      ? {
          list: async () => {
            throw new Error('private SQL connection details');
          },
          save: async () => {
            throw new Error('private SQL connection details');
          },
        }
      : directory,
    tenantId: () => tenantId,
    reportUnavailable: unavailable,
    readAdministrationAccess: async (userId) => ({
      userId,
      ownerUserId: owner,
      isOwner: userId === owner,
      policyRevision: 7,
      assignments: userId === admin ? assignments : [],
    }),
  });
  app.get('/', handlers.list);
  app.post('/', handlers.create);
  app.put('/:companyId', handlers.update);
  return request(app);
}

it('requires the authenticated account and actual administrative assignment', async () => {
  await api().get('/').expect(401);
  await api(admin).get('/').expect(403);
  await api(admin).post('/').send(input()).expect(403);
  expect(await directory.list(tenantId)).toEqual([]);
});

it('creates a formal company under a server-issued ID and records the authenticated actor', async () => {
  const response = await api(owner).post('/').send(input()).expect(200);
  const id = response.body.organization.companyId;
  expect(id).toMatch(/^[a-f\d-]{36}$/);
  expect((await directory.list(tenantId))[0]).toMatchObject({
    companyId: id,
    name: 'Fixture Company',
    profile: { kind: 'commercial' },
  });
  expect(
    (await pool.query('SELECT DISTINCT actor_user_id FROM leaf_directory.organization_events'))
      .rows,
  ).toEqual([{ actor_user_id: owner }]);
  expect((await api(owner).get('/').expect(200)).headers['cache-control']).toBe('no-store');
});

it('rejects caller-supplied actor or tenant data instead of rebinding the authority', async () => {
  await api(owner)
    .post('/')
    .send(input({ actorUserId: admin }))
    .expect(400);
  await api(owner)
    .post('/')
    .send(input({ tenantId: 'another-tenant' }))
    .expect(400);
  await api(owner).get('/?tenantId=another-tenant').expect(400);
  expect(await directory.list(tenantId)).toEqual([]);
});

it('limits a company Admin to its exact company and keeps project assignments separate', async () => {
  const first = (await api(owner).post('/').send(input()).expect(200)).body.organization.companyId;
  const second = (
    await api(owner)
      .post('/')
      .send(input({ name: 'Other Company' }))
      .expect(200)
  ).body.organization.companyId;
  assignments = [{ tenantId, scopeType: 'company', scopeId: first, active: true, revision: 1 }];
  const list = await api(admin).get('/').expect(200);
  expect(list.body.organizations.map((entry: { companyId: string }) => entry.companyId)).toEqual([
    first,
  ]);
  await api(admin)
    .put('/' + first)
    .send(input({ expectedRevision: 1, name: 'Managed Company' }))
    .expect(200);
  await api(admin)
    .put('/' + second)
    .send(input({ expectedRevision: 1, name: 'Forbidden' }))
    .expect(403);
  assignments = [{ tenantId, scopeType: 'project', scopeId: first, active: true, revision: 1 }];
  await api(admin).get('/').expect(403);
});

it('rejects stale authority or company revisions without changing the profile', async () => {
  const id = (await api(owner).post('/').send(input()).expect(200)).body.organization.companyId;
  await api(owner)
    .put('/' + id)
    .send(input({ expectedRevision: 1, expectedPolicyRevision: 6, name: 'Stale authority' }))
    .expect(409);
  await api(owner)
    .put('/' + id)
    .send(input({ expectedRevision: 2, name: 'Stale company' }))
    .expect(409);
  expect((await directory.list(tenantId))[0]).toMatchObject({
    name: 'Fixture Company',
    revision: 1,
  });
});

it('reports an unavailable source without exposing SQL details or inventing empty success', async () => {
  const response = await api(owner, true).get('/').expect(503);
  expect(response.body).toEqual({ code: 'ORGANIZATION_UNAVAILABLE' });
  expect(unavailable).toHaveBeenCalledTimes(1);
});

it('initializes company storage without a LEAF login or WhatsApp service', async () => {
  const runtime = createOrganizationDirectoryRuntime({
    connectionString: process.env.IDENTITY_TEST_POSTGRES_URI,
    tenantId,
    reportUnavailable: unavailable,
  });
  try {
    expect(await runtime.directory.list(tenantId)).toEqual([]);
    expect(await runtime.listScopes('company')).toEqual([]);
    await expect(runtime.listScopes('project')).rejects.toMatchObject({ code: '42P01' });
    await runtime.directory.save({
      tenantId,
      companyId: randomUUID(),
      name: 'Independent company',
      profile: input().profile,
      expectedRevision: 0,
      operationId: randomUUID(),
      reason: 'Company setup',
      actorUserId: owner,
      authorizationRevision: 7,
    });
    expect(await runtime.listScopes('company')).toEqual([
      expect.objectContaining({ scopeType: 'company', name: 'Independent company' }),
    ]);
    expect(
      await runtime.scopeExists({
        tenantId: 'another-tenant',
        scopeType: 'company',
        scopeId: randomUUID(),
      }),
    ).toBe(false);
    expect(
      (await pool.query("SELECT to_regclass('leaf_whatsapp_company.company_numbers') AS channels"))
        .rows[0].channels,
    ).toBeNull();
  } finally {
    await runtime.close();
  }
});

it('reads exact native member IDs and target Projects without identity-tenant or channel inference', async () => {
  await pool.query(bootstrapSQL);
  const other = 'cccccccccccccccccccccccc';
  for (const tenant of [tenantId, 'foreign-business']) {
    await pool.query(
      `INSERT INTO leaf_foundation.identities (tenant_id,river_user_id,leaf_user_id,email,name,verified_at)
      VALUES ($1,$2,$2,'member@fixture.invalid','Fixture member',clock_timestamp()),($1,$3,$3,'other@fixture.invalid','Other member',clock_timestamp())`,
      [tenant, admin, other],
    );
    await pool.query(
      `INSERT INTO leaf_foundation.projects (tenant_id,group_id,source_name) VALUES ($1,'project-a','Project A'),($1,'project-b','Project B')`,
      [tenant],
    );
    await pool.query(
      `INSERT INTO leaf_foundation.memberships (tenant_id,river_user_id,group_id,name,roles,verified_at,revoked_at)
      VALUES ($1,$2,'project-a','Fixture member','[]',clock_timestamp(),NULL),($1,$3,'project-a','Revoked member','[]',clock_timestamp(),clock_timestamp()),($1,$2,'project-b','Other Project','[]',clock_timestamp(),NULL)`,
      [tenant, admin, other],
    );
  }
  const runtime = createOrganizationDirectoryRuntime({
    connectionString: process.env.IDENTITY_TEST_POSTGRES_URI,
    tenantId,
    reportUnavailable: unavailable,
  });
  try {
    expect(
      await runtime.listProjectMemberUserIds([
        { tenantId, scopeType: 'project', scopeId: 'project-a' },
      ]),
    ).toEqual([admin]);
    expect(await runtime.listUserProjects(admin)).toEqual([
      { tenantId, scopeType: 'project', scopeId: 'project-a', name: 'Project A' },
      { tenantId, scopeType: 'project', scopeId: 'project-b', name: 'Project B' },
    ]);
    await expect(
      runtime.listProjectMemberUserIds([
        { tenantId: 'foreign-business', scopeType: 'project', scopeId: 'project-a' },
      ]),
    ).rejects.toThrow('PROJECT_USER_DIRECTORY_SCOPE_INVALID');
    await expect(
      runtime.listProjectMemberUserIds([{ tenantId, scopeType: 'company', scopeId: 'project-a' }]),
    ).rejects.toThrow('PROJECT_USER_DIRECTORY_SCOPE_INVALID');
  } finally {
    await runtime.close();
  }
});
