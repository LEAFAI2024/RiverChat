const express = require('express');
const request = require('supertest');

const mockHandlers = {
  listUsers: jest.fn((req, res) => res.status(200).json({ route: 'list' })),
  searchUsers: jest.fn((req, res) => res.status(200).json({ route: 'search' })),
  getUserProjects: jest.fn((_req, res) => res.json({ projects: [] })),
  getUser: jest.fn((req, res) => res.status(200).json({ route: 'profile', id: req.params.id })),
  updateProfile: jest.fn((req, res) => res.status(200).json({ route: 'update' })),
  deleteUser: jest.fn((req, res) => res.status(200).json({ route: 'delete' })),
};

jest.mock('mongoose', () => ({}));
jest.mock('./organizationRuntime', () => ({
  listProjectMemberUserIds: jest.fn(),
  listCompanyMemberUserIds: jest.fn(),
}));
jest.mock('@librechat/data-schemas', () => ({
  SystemCapabilities: {
    ACCESS_ADMIN: 'ACCESS_ADMIN',
    READ_USERS: 'READ_USERS',
    MANAGE_USERS: 'MANAGE_USERS',
  },
}));
jest.mock('@librechat/api', () => ({
  GenerationJobManager: {},
  openCheckpointDeletion: jest.fn(),
  deleteAllSharedLinksWithCleanup: jest.fn(),
  createErasureResolver: jest.fn(() => jest.fn()),
  createAdminUsersHandlers: jest.fn(() => mockHandlers),
  createUserDirectoryAccess: jest.fn(() => jest.fn()),
  createUserProjectDirectoryAccess: jest.fn(() => jest.fn()),
  revokeUserCodeEnvironmentWorkers: jest.fn(),
}));
jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (_req, _res, next) => next(),
}));
jest.mock('~/server/middleware/roles/capabilities', () => ({
  requireCapability: (capability) => (req, res, next) => {
    if (!req.user?.capabilities?.includes(capability))
      return res.status(403).json({ error: 'forbidden' });
    return next();
  },
}));
jest.mock('~/server/services/UserErasureAuthority', () => jest.fn());
jest.mock('~/server/services/Agents/triggers', () => ({
  drainAgentTriggerDeliveriesForUser: jest.fn(),
  prepareAgentTriggerUserPurge: jest.fn(),
  cancelAgentTriggerUserPurge: jest.fn(),
  purgeAgentTriggerDeliveriesForUser: jest.fn(),
}));
jest.mock('~/server/services/Files/process', () => ({
  processDeleteRequest: jest.fn(),
}));
jest.mock('~/server/services/Config/getCachedTools', () => ({
  invalidateCachedTools: jest.fn(),
}));
jest.mock('~/config', () => ({
  getMCPManager: jest.fn(),
  getMCPServersRegistry: jest.fn(),
}));
jest.mock('~/server/services/MCP/oauthCleanup', () => ({
  maybeUninstallOAuthMCP: jest.fn(),
}));
jest.mock('~/server/services/Endpoints/agents/subagentThreadStore', () => ({
  cancelAndDrainForOwner: jest.fn(),
}));
jest.mock('~/server/services/Schedules', () => ({
  quiesceUserSchedules: jest.fn(),
  restoreUserSchedulesFromDeletion: jest.fn(),
}));
jest.mock('~/models', () => ({
  findUsers: jest.fn(),
  countUsers: jest.fn(),
  updateUser: jest.fn(),
  beginAgentTriggerUserDeletion: jest.fn(),
  cancelAgentTriggerUserDeletion: jest.fn(),
  deleteUserById: jest.fn(),
  deleteUserCodeEnvironments: jest.fn(),
  invalidateCodeEnvironmentConfigCache: jest.fn(),
  deleteConfig: jest.fn(),
  deleteAclEntries: jest.fn(),
  deletePasskeysByUser: jest.fn(),
  getUserPrincipals: jest.fn(),
  recordAuditEntry: jest.fn(),
}));
jest.mock('~/server/services/Config', () => ({
  getAppConfig: jest.fn(),
  invalidateCodeEnvironmentConfigCache: jest.fn(),
}));

let app;

beforeAll(() => {
  const router = require('./users');
  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = {
      id: 'admin-user',
      capabilities: (req.headers['x-capabilities'] ?? '').split(',').filter(Boolean),
    };
    next();
  });
  app.use('/api/admin/users', router);
});

beforeEach(() => {
  Object.values(mockHandlers).forEach((handler) => handler.mockClear());
});

test('exposes scoped profile reads behind ACCESS_ADMIN and keeps global writes behind MANAGE_USERS', async () => {
  const readable = 'ACCESS_ADMIN';
  const profile = await request(app)
    .get('/api/admin/users/aaaaaaaaaaaaaaaaaaaaaaaa')
    .set('x-capabilities', readable);
  expect(profile.status).toBe(200);
  expect(profile.body).toEqual({
    route: 'profile',
    id: 'aaaaaaaaaaaaaaaaaaaaaaaa',
  });
  expect(mockHandlers.getUser).toHaveBeenCalledTimes(1);

  const patch = await request(app)
    .patch('/api/admin/users/aaaaaaaaaaaaaaaaaaaaaaaa')
    .set('x-capabilities', readable)
    .send({ name: 'New Name' });
  const deletion = await request(app)
    .delete('/api/admin/users/aaaaaaaaaaaaaaaaaaaaaaaa')
    .set('x-capabilities', readable);
  expect(patch.status).toBe(403);
  expect(deletion.status).toBe(403);
  expect(mockHandlers.updateProfile).not.toHaveBeenCalled();
  expect(mockHandlers.deleteUser).not.toHaveBeenCalled();
});

test('routes name updates and account deletion only after MANAGE_USERS authorization', async () => {
  const response = await request(app)
    .patch('/api/admin/users/aaaaaaaaaaaaaaaaaaaaaaaa')
    .set('x-capabilities', 'ACCESS_ADMIN,MANAGE_USERS')
    .send({ name: 'New Name' });
  expect(response.status).toBe(200);
  expect(mockHandlers.updateProfile).toHaveBeenCalledTimes(1);

  const deletion = await request(app)
    .delete('/api/admin/users/aaaaaaaaaaaaaaaaaaaaaaaa')
    .set('x-capabilities', 'ACCESS_ADMIN,MANAGE_USERS');
  expect(deletion.status).toBe(200);
  expect(mockHandlers.deleteUser).toHaveBeenCalledTimes(1);
});
