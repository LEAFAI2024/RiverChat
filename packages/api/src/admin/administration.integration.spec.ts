import express from 'express';
import request from 'supertest';
import mongoose, { Types } from 'mongoose';
import { createModels, createAdministrationMethods } from '@librechat/data-schemas';
import { createAdministrationHandlers } from './administration';

jest.mock('../../../data-schemas/src/config/winston', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
}));

const ids = {
  owner: new Types.ObjectId().toString(),
  next: new Types.ObjectId().toString(),
  admin: new Types.ObjectId().toString(),
};
const database = `identity_http_fixture_${process.pid}`;
const unavailable = jest.fn();
let methods: ReturnType<typeof createAdministrationMethods>;
let models: {
  SystemAdministration: mongoose.mongo.Collection;
  AdministrationAssignment: mongoose.mongo.Collection;
  AdministrationEvent: mongoose.mongo.Collection;
};

beforeAll(async () => {
  const uri = process.env.IDENTITY_TEST_MONGO_URI;
  if (
    !uri?.startsWith('mongodb://127.0.0.1:27017/') ||
    process.env.IDENTITY_TEST_ISOLATED_NAMESPACE !== 'identity-admin-fixture'
  )
    throw new Error('ISOLATED_IDENTITY_FIXTURE_REQUIRED');
  await mongoose.connect(uri, { dbName: database });
  const databaseModels = createModels(mongoose);
  await databaseModels.SystemGrant.init();
  methods = createAdministrationMethods(mongoose);
  await methods.prepareAdministrationIndexes();
  models = {
    SystemAdministration: mongoose.connection.collection('systemadministration'),
    AdministrationAssignment: mongoose.connection.collection('administrationassignments'),
    AdministrationEvent: mongoose.connection.collection('administrationevents'),
  };
});

beforeEach(async () => {
  await Promise.all([
    mongoose.models.User.deleteMany({}),
    mongoose.models.SystemGrant.deleteMany({}),
    models.SystemAdministration.deleteMany({}),
    models.AdministrationAssignment.deleteMany({}),
    models.AdministrationEvent.deleteMany({}),
  ]);
  await mongoose.models.User.create(
    Object.entries(ids).map(([name, id]) => ({
      _id: id,
      name,
      email: `${name}@identity.invalid`,
      provider: 'local',
      emailVerified: true,
      role: 'ADMIN',
    })),
  );
  await methods.initializeAdministration({
    actorUserId: ids.owner,
    targetUserId: ids.owner,
    operationId: 'initialize-http',
    reason: 'Isolated HTTP fixture',
  });
  unavailable.mockClear();
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

function app(actor?: string, directoryUnavailable = false) {
  const server = express();
  server.use(express.json());
  server.use((req, _res, next) => {
    if (actor) Object.assign(req, { user: { id: actor, role: 'ADMIN' } });
    next();
  });
  const handlers = createAdministrationHandlers({
    ...methods,
    reportUnavailable: unavailable,
    listScopes: async () => [
      {
        tenantId: 'fixture-tenant',
        scopeType: 'project',
        scopeId: 'fixture-project',
        name: 'Fixture Project',
      },
    ],
    scopeExists: async (scope) => {
      if (directoryUnavailable)
        throw new Error('private database credentials must never be disclosed');
      return (
        scope.tenantId === 'fixture-tenant' &&
        scope.scopeType === 'project' &&
        scope.scopeId === 'fixture-project'
      );
    },
  });
  server.get('/me', handlers.me);
  server.get('/assignments', handlers.assignments);
  server.get('/events', handlers.events);
  server.get('/directory', handlers.directory);
  server.post('/owner', handlers.transferOwner);
  server.put('/assignments', handlers.changeAssignment);
  return request(server);
}

const assignment = () => ({
  operationId: 'assignment-http',
  targetUserId: ids.admin,
  expectedPolicyRevision: 1,
  reason: 'Fixture project admin',
  tenantId: 'fixture-tenant',
  scopeType: 'project',
  scopeId: 'fixture-project',
  active: true,
  expectedAssignmentRevision: 0,
});

it('requires the authenticated account, independently of channel membership', async () => {
  await app().get('/me').expect(401);
  const result = await app(ids.owner).get('/me').expect(200);
  expect(result.body.administration).toMatchObject({ userId: ids.owner, isOwner: true });
  expect(result.headers['cache-control']).toBe('no-store');
});

it('does not treat a second ADMIN account as Owner', async () => {
  await app(ids.admin).get('/events').expect(403, { code: 'OWNER_REQUIRED' });
  await app(ids.admin).put('/assignments').send(assignment()).expect(403);
  expect(await models.AdministrationAssignment.countDocuments()).toBe(0);
});

it('rejects client-supplied actor identities', async () => {
  await app(ids.owner)
    .put('/assignments')
    .send({ ...assignment(), actorUserId: ids.next })
    .expect(400);
  expect(await models.AdministrationAssignment.countDocuments()).toBe(0);
});

it('stores a scoped assignment and its original authenticated actor atomically', async () => {
  await app(ids.owner).put('/assignments').send(assignment()).expect(200);
  const result = await app(ids.owner).get('/events').expect(200);
  expect(
    result.body.events.find((event: { action: string }) => event.action === 'assignment_changed'),
  ).toMatchObject({
    actorUserId: ids.owner,
    targetUserId: ids.admin,
    scopeId: 'fixture-project',
    assignmentRevision: 1,
  });
  const status = await app(ids.admin).get('/me').expect(200);
  expect(status.body.administration.isOwner).toBe(false);
  expect(status.body.administration.assignments).toHaveLength(1);
});

it('returns only assigned native scopes to administrators and rejects query overrides', async () => {
  const empty = await app(ids.admin).get('/directory').expect(200);
  expect(empty.body.scopes).toEqual([]);
  await app(ids.owner).get('/directory?tenantId=client-claim').expect(400);
  const result = await app(ids.owner).get('/directory').expect(200);
  expect(result.body.scopes).toEqual([
    {
      tenantId: 'fixture-tenant',
      scopeType: 'project',
      scopeId: 'fixture-project',
      name: 'Fixture Project',
    },
  ]);
  expect(result.headers['cache-control']).toBe('no-store');
  expect(await models.AdministrationAssignment.countDocuments()).toBe(0);
});

it('rejects missing native scopes and version conflicts without changing authority', async () => {
  await app(ids.owner)
    .put('/assignments')
    .send({ ...assignment(), scopeId: 'not-a-project' })
    .expect(400);
  await app(ids.owner)
    .put('/assignments')
    .send({ ...assignment(), expectedPolicyRevision: 2 })
    .expect(409);
  expect(await models.AdministrationAssignment.countDocuments()).toBe(0);
});

it('does not expose database errors or report a successful assignment during an outage', async () => {
  const result = await app(ids.owner, true).put('/assignments').send(assignment()).expect(503);
  expect(result.body).toEqual({ code: 'ADMINISTRATION_UNAVAILABLE' });
  expect(unavailable).toHaveBeenCalledTimes(1);
  expect(await models.AdministrationAssignment.countDocuments()).toBe(0);
});

it('revokes a stale assignment without requiring the removed resource to exist', async () => {
  await app(ids.owner).put('/assignments').send(assignment()).expect(200);
  await app(ids.owner, true)
    .put('/assignments')
    .send({
      ...assignment(),
      operationId: 'revoke-assignment',
      expectedPolicyRevision: 2,
      expectedAssignmentRevision: 1,
      active: false,
    })
    .expect(200);
  expect((await methods.readAdministrationAccess(ids.admin)).assignments).toHaveLength(0);
});

it('keeps exactly one Owner after transfer and rejects the former Owner immediately', async () => {
  await app(ids.owner)
    .post('/owner')
    .send({
      operationId: 'owner-transfer-http',
      targetUserId: ids.next,
      expectedPolicyRevision: 1,
      reason: 'Verified fixture transfer',
    })
    .expect(200);
  await app(ids.owner).get('/events').expect(403);
  await app(ids.next).get('/events').expect(200);
  expect(await models.SystemAdministration.countDocuments()).toBe(1);
});

it('limits the project directory after grant and immediately after revocation', async () => {
  await app(ids.owner).put('/assignments').send(assignment()).expect(200);
  const granted = await app(ids.admin).get('/directory?scopeType=project').expect(200);
  expect(granted.body.scopes).toHaveLength(1);
  await app(ids.admin)
    .put('/assignments')
    .send({ ...assignment(), operationId: 'admin-self-grant', expectedPolicyRevision: 2 })
    .expect(403);
  await app(ids.owner)
    .put('/assignments')
    .send({
      ...assignment(),
      operationId: 'owner-revoke-http',
      expectedPolicyRevision: 2,
      expectedAssignmentRevision: 1,
      active: false,
    })
    .expect(200);
  expect((await app(ids.admin).get('/directory').expect(200)).body.scopes).toEqual([]);
});
