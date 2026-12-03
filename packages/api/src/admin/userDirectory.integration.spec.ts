import mongoose, { Types } from 'mongoose';
import express from 'express';
import request from 'supertest';
import { createModels, createMethods, tenantStorage } from '@librechat/data-schemas';
import type { AdminUsersDeps } from './users';
import type { ServerRequest } from '~/types/http';
import { createAdminUsersHandlers } from './users';
import { createUserDirectoryAccess } from './userDirectoryAccess';

const ids = {
  owner: new Types.ObjectId(),
  admin: new Types.ObjectId(),
  legacy: new Types.ObjectId(),
  cross: new Types.ObjectId(),
  unlisted: new Types.ObjectId(),
};
const database = `identity_users_fixture_${process.pid}`;
let methods: ReturnType<typeof createMethods>;

beforeAll(async () => {
  const uri = process.env.IDENTITY_TEST_MONGO_URI;
  if (
    !uri?.startsWith('mongodb://127.0.0.1:27017/') ||
    process.env.IDENTITY_TEST_ISOLATED_NAMESPACE !== 'identity-admin-fixture'
  )
    throw new Error('ISOLATED_IDENTITY_FIXTURE_REQUIRED');
  await mongoose.connect(uri, { dbName: database });
  createModels(mongoose);
  methods = createMethods(mongoose);
  await methods.prepareAdministrationIndexes();
  await Promise.all(Object.values(mongoose.models).map(async (model) => await model.init()));
});
beforeEach(async () => {
  await Promise.all([
    mongoose.models.User.collection.deleteMany({}),
    mongoose.models.SystemAdministration.collection.deleteMany({}),
    mongoose.models.AdministrationAssignment.collection.deleteMany({}),
    mongoose.models.AdministrationEvent.collection.deleteMany({}),
    mongoose.models.SystemGrant.collection.deleteMany({}),
  ]);
  await mongoose.models.User.collection.insertMany(
    Object.entries(ids).map(([name, id]) => ({
      _id: id,
      name,
      email: `${name}@fixture.invalid`,
      provider: 'local',
      emailVerified: true,
      role: name === 'owner' || name === 'admin' ? 'ADMIN' : 'USER',
      ...(name === 'legacy'
        ? {}
        : { tenantId: name === 'cross' ? 'other-identity' : 'identity-a' }),
    })),
  );
  await methods.initializeAdministration({
    actorUserId: ids.owner.toString(),
    targetUserId: ids.owner.toString(),
    operationId: 'directory-initialize',
    reason: 'Isolated directory fixture',
  });
  await methods.changeAdministrationAssignment({
    actorUserId: ids.owner.toString(),
    targetUserId: ids.admin.toString(),
    operationId: 'directory-grant-project',
    reason: 'Isolated Project administrator',
    expectedPolicyRevision: 1,
    tenantId: 'business-a',
    scopeType: 'project',
    scopeId: 'project-a',
    active: true,
    expectedAssignmentRevision: 0,
  });
});
afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

function createDeps(overrides: Partial<AdminUsersDeps> = {}): AdminUsersDeps {
  return {
    resolveReadableUserIds: jest.fn().mockResolvedValue(null),
    listReadableUserProjects: jest.fn().mockResolvedValue([]),
    findUsers: jest.fn().mockResolvedValue([]),
    countUsers: jest.fn().mockResolvedValue(0),
    updateUser: jest.fn().mockResolvedValue(null),
    beginAgentTriggerUserDeletion: jest.fn().mockResolvedValue('acquired'),
    cancelAgentTriggerUserDeletion: jest.fn().mockResolvedValue(true),
    drainAgentTriggerDeliveriesForUser: jest.fn().mockResolvedValue(undefined),
    prepareAgentTriggerUserPurge: jest.fn().mockResolvedValue(undefined),
    cancelAgentTriggerUserPurge: jest.fn().mockResolvedValue(true),
    purgeAgentTriggerDeliveriesForUser: jest.fn().mockResolvedValue(undefined),
    revokeUserCodeEnvironmentWorkers: jest.fn().mockResolvedValue(0),
    deleteUserById: jest.fn().mockResolvedValue({
      deletedCount: 1,
      message: 'User was deleted successfully.',
    }),
    deleteUserCodeEnvironments: jest.fn().mockResolvedValue(0),
    invalidateCodeEnvironmentConfigCache: jest.fn().mockResolvedValue(undefined),
    deleteConfig: jest.fn().mockResolvedValue(null),
    deleteAclEntries: jest.fn().mockResolvedValue(undefined),
    deletePasskeysByUser: jest.fn().mockResolvedValue(0),
    recordAuditEntry: jest.fn().mockResolvedValue(undefined),
    resolveErasure: jest.fn().mockResolvedValue({ deps: {}, nativeDataScope: { kind: 'absent' } }),
    cancelSubagentTasks: jest.fn().mockResolvedValue(undefined),
    quiesceUserSchedules: jest.fn().mockResolvedValue(true),
    restoreUserSchedulesFromDeletion: jest.fn().mockResolvedValue(undefined),
    generationJobs: {
      getAccountCleanupJobIdsForUser: jest.fn().mockResolvedValue([]),
      getCleanupJob: jest.fn().mockResolvedValue(undefined),
      abortJob: jest.fn().mockResolvedValue(null),
    },
    ...overrides,
  };
}

function api(actor: 'admin' | 'owner') {
  const app = express();
  app.use((req, _res, next) =>
    tenantStorage.run({ tenantId: 'identity-a', userId: ids[actor].toString() }, () => {
      Object.assign(req, {
        user: { id: ids[actor].toString(), role: 'ADMIN', tenantId: 'identity-a' },
      });
      next();
    }),
  );
  const handlers = createAdminUsersHandlers(
    createDeps({
      findUsers: methods.findUsers,
      countUsers: methods.countUsers,
      resolveReadableUserIds: createUserDirectoryAccess({
        readAdministrationAccess: methods.readAdministrationAccess,
        listProjectMemberUserIds: async () => [ids.legacy.toString(), ids.cross.toString()],
        listCompanyMemberUserIds: async () => [],
      }),
    }),
  );
  app.get('/users', async (req, res) => {
    await handlers.listUsers(req as ServerRequest, res);
  });
  app.get('/users/search', async (req, res) => {
    await handlers.searchUsers(req as ServerRequest, res);
  });
  app.get('/users/:id', async (req, res) => {
    await handlers.getUser(req as ServerRequest, res);
  });
  return request(app);
}

it('reads authorized missing-tenant and cross-identity members but not an unlisted same-tenant account', async () => {
  const result = await api('admin').get('/users').expect(200);
  expect(result.body.total).toBe(3);
  expect(result.body.users.map((user: { id: string }) => user.id).sort()).toEqual(
    [ids.admin, ids.legacy, ids.cross].map(String).sort(),
  );
  await api('admin').get(`/users/${ids.legacy}`).expect(200);
  await api('admin').get(`/users/${ids.cross}`).expect(200);
  await api('admin').get(`/users/${ids.unlisted}`).expect(404);
  const searched = await api('admin').get('/users/search?q=unlisted').expect(200);
  expect(searched.body.users).toEqual([]);
});
it('keeps the Owner directory global even when the authenticated Owner has an identity tenant', async () => {
  const result = await api('owner').get('/users').expect(200);
  expect(result.body.total).toBe(5);
  await api('owner').get(`/users/${ids.legacy}`).expect(200);
});
it('rechecks revocation for the next request rather than trusting the old session', async () => {
  await api('admin').get('/users').expect(200);
  await methods.changeAdministrationAssignment({
    actorUserId: ids.owner.toString(),
    targetUserId: ids.admin.toString(),
    operationId: 'directory-revoke-project',
    reason: 'Isolated revoke',
    expectedPolicyRevision: 2,
    tenantId: 'business-a',
    scopeType: 'project',
    scopeId: 'project-a',
    active: false,
    expectedAssignmentRevision: 1,
  });
  const revoked = await api('admin').get('/users').expect(403);
  expect(revoked.body).toEqual({ code: 'USER_DIRECTORY_SCOPE_REQUIRED' });
});
