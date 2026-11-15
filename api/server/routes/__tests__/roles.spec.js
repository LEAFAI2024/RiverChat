const express = require('express');
const request = require('supertest');
const { SystemRoles, roleDefaults } = require('librechat-data-provider');

const mockGetRoleByName = jest.fn();
const mockUpdateRoleByName = jest.fn();
const mockRecordAuditEntry = jest.fn();
const mockHasCapability = jest.fn();
const mockReadRoleForRequest = jest.fn();

jest.mock('~/server/services/leaf', () => ({
  readRoleForRequest: (...args) => mockReadRoleForRequest(...args),
}));

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (_req, _res, next) => next(),
}));

jest.mock('~/server/middleware/roles/capabilities', () => ({
  hasCapability: (...args) => mockHasCapability(...args),
  requireCapability: () => (_req, _res, next) => next(),
}));

jest.mock('~/models', () => ({
  getRoleByName: (...args) => mockGetRoleByName(...args),
  updateRoleByName: (...args) => mockUpdateRoleByName(...args),
  recordAuditEntry: (...args) => mockRecordAuditEntry(...args),
}));

const rolesRouter = require('../roles');

function createApp(user) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = user;
    next();
  });
  app.use('/api/roles', rolesRouter);
  return app;
}

const staffRole = {
  name: 'STAFF',
  permissions: {
    PROMPTS: { USE: true, CREATE: false },
  },
};

const userRole = roleDefaults[SystemRoles.USER];
const adminRole = roleDefaults[SystemRoles.ADMIN];

beforeEach(() => {
  jest.clearAllMocks();
  mockHasCapability.mockResolvedValue(false);
  mockGetRoleByName.mockResolvedValue(null);
  mockReadRoleForRequest.mockImplementation((_req, ...args) => mockGetRoleByName(...args));
});

describe('GET /api/roles/:roleName — isOwnRole authorization', () => {
  it('passes the authenticated request to the role-scope reader', async () => {
    mockGetRoleByName.mockResolvedValue(userRole);
    const app = createApp({ id: 'u1', role: SystemRoles.USER, provider: 'leaf' });
    const res = await request(app).get(`/api/roles/${SystemRoles.USER}`);
    expect(res.status).toBe(200);
    expect(mockReadRoleForRequest).toHaveBeenCalledWith(
      expect.objectContaining({ user: expect.objectContaining({ id: 'u1', provider: 'leaf' }) }),
      SystemRoles.USER,
      '-_id -__v',
    );
  });

  it('does not return a role when the verified reader fails', async () => {
    mockReadRoleForRequest.mockRejectedValue(new Error('private-synthetic-detail'));
    const app = createApp({ id: 'u1', role: SystemRoles.USER, provider: 'leaf' });
    const res = await request(app).get(`/api/roles/${SystemRoles.USER}`);
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('private-synthetic-detail');
    expect(mockGetRoleByName).not.toHaveBeenCalled();
  });
  it('allows a custom role user to fetch their own role', async () => {
    mockGetRoleByName.mockResolvedValue(staffRole);
    const app = createApp({ id: 'u1', role: 'STAFF' });

    const res = await request(app).get('/api/roles/STAFF');

    expect(res.status).toBe(200);
    expect(res.body.name).toBe('STAFF');
    expect(mockGetRoleByName).toHaveBeenCalledWith('STAFF', '-_id -__v');
    expect(mockHasCapability).not.toHaveBeenCalled();
  });

  it('returns 403 when a custom role user requests a different custom role', async () => {
    const app = createApp({ id: 'u1', role: 'STAFF' });

    const res = await request(app).get('/api/roles/MANAGER');

    expect(res.status).toBe(403);
    expect(mockGetRoleByName).not.toHaveBeenCalled();
  });

  it('returns 403 when a custom role user requests ADMIN', async () => {
    const app = createApp({ id: 'u1', role: 'STAFF' });

    const res = await request(app).get('/api/roles/ADMIN');

    expect(res.status).toBe(403);
    expect(mockGetRoleByName).not.toHaveBeenCalled();
  });

  it('allows USER to fetch the USER role (roleDefaults key)', async () => {
    mockGetRoleByName.mockResolvedValue(userRole);
    const app = createApp({ id: 'u1', role: SystemRoles.USER });

    const res = await request(app).get(`/api/roles/${SystemRoles.USER}`);

    expect(res.status).toBe(200);
    expect(mockHasCapability).not.toHaveBeenCalled();
  });

  it('allows a custom role user to fetch a non-admin default role without a capability probe', async () => {
    mockGetRoleByName.mockResolvedValue(userRole);
    const app = createApp({ id: 'u1', role: 'STAFF' });

    const res = await request(app).get(`/api/roles/${SystemRoles.USER}`);

    expect(res.status).toBe(200);
    expect(mockHasCapability).not.toHaveBeenCalled();
  });

  it('returns 403 when USER requests the ADMIN role', async () => {
    const app = createApp({ id: 'u1', role: SystemRoles.USER });

    const res = await request(app).get(`/api/roles/${SystemRoles.ADMIN}`);

    expect(res.status).toBe(403);
  });

  it('allows ADMIN user to fetch their own ADMIN role via isOwnRole', async () => {
    mockHasCapability.mockResolvedValue(false);
    mockGetRoleByName.mockResolvedValue(adminRole);
    const app = createApp({ id: 'u1', role: SystemRoles.ADMIN });

    const res = await request(app).get(`/api/roles/${SystemRoles.ADMIN}`);

    expect(res.status).toBe(200);
    expect(mockHasCapability).not.toHaveBeenCalled();
  });

  it('allows any user with READ_ROLES capability to fetch any role', async () => {
    mockHasCapability.mockResolvedValue(true);
    mockGetRoleByName.mockResolvedValue(staffRole);
    const app = createApp({ id: 'u1', role: SystemRoles.USER });

    const res = await request(app).get('/api/roles/STAFF');

    expect(res.status).toBe(200);
    expect(res.body.name).toBe('STAFF');
  });

  it('probes READ_ROLES with a coerced CapabilityUser for non-own-role lookups', async () => {
    mockHasCapability.mockResolvedValue(true);
    mockGetRoleByName.mockResolvedValue(staffRole);
    const app = createApp({ id: 'u1', role: SystemRoles.USER });

    const res = await request(app).get('/api/roles/STAFF');

    expect(res.status).toBe(200);
    expect(mockHasCapability).toHaveBeenCalledTimes(1);
    expect(mockHasCapability).toHaveBeenCalledWith(
      { id: 'u1', role: SystemRoles.USER, tenantId: undefined, idOnTheSource: null },
      expect.any(String),
    );
  });

  it('returns 404 when the requested role does not exist', async () => {
    mockGetRoleByName.mockResolvedValue(null);
    const app = createApp({ id: 'u1', role: 'GHOST' });

    const res = await request(app).get('/api/roles/GHOST');

    expect(res.status).toBe(404);
  });

  it('returns 500 when getRoleByName throws', async () => {
    mockGetRoleByName.mockRejectedValue(new Error('db error'));
    const app = createApp({ id: 'u1', role: SystemRoles.USER });

    const res = await request(app).get(`/api/roles/${SystemRoles.USER}`);

    expect(res.status).toBe(500);
  });

  it('returns 403 for prototype property names like constructor (no prototype pollution)', async () => {
    const app = createApp({ id: 'u1', role: 'STAFF' });

    const res = await request(app).get('/api/roles/constructor');

    expect(res.status).toBe(403);
    expect(mockGetRoleByName).not.toHaveBeenCalled();
  });

  it('serves own role without probing even when hasCapability would fail', async () => {
    mockHasCapability.mockRejectedValue(new Error('capability check failed'));
    const app = createApp({ id: 'u1', role: 'STAFF' });
    mockGetRoleByName.mockResolvedValue(staffRole);

    const res = await request(app).get('/api/roles/STAFF');

    expect(res.status).toBe(200);
    expect(mockHasCapability).not.toHaveBeenCalled();
  });

  it('treats hasCapability failure as no capability for other roles (403, not 500)', async () => {
    mockHasCapability.mockRejectedValue(new Error('capability check failed'));
    const app = createApp({ id: 'u1', role: 'STAFF' });

    const res = await request(app).get('/api/roles/MANAGER');

    expect(res.status).toBe(403);
    expect(mockGetRoleByName).not.toHaveBeenCalled();
  });
});

describe('PUT /api/roles/:roleName/prompts', () => {
  it('merges the update and records the permission change', async () => {
    mockGetRoleByName.mockResolvedValue(staffRole);
    mockUpdateRoleByName.mockImplementation(async (name, updates) => ({ name, ...updates }));
    mockRecordAuditEntry.mockResolvedValue(null);
    const app = createApp({ id: 'u1', _id: 'u1', role: SystemRoles.ADMIN, name: 'Admin' });

    const res = await request(app).put('/api/roles/STAFF/prompts').send({ CREATE: true });

    expect(res.status).toBe(200);
    expect(mockUpdateRoleByName).toHaveBeenCalledWith('STAFF', {
      permissions: { PROMPTS: { USE: true, CREATE: true } },
    });
    expect(mockRecordAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'role.permissions_updated',
        target: { type: 'role', id: 'STAFF', name: 'STAFF' },
        metadata: { changes: 'PROMPTS.CREATE=true', changeCount: 1 },
      }),
    );
  });

  it('returns 400 for an invalid body without writing', async () => {
    const app = createApp({ id: 'u1', role: SystemRoles.ADMIN });

    const res = await request(app).put('/api/roles/STAFF/prompts').send({ CREATE: 'yes' });

    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Invalid prompt permissions.');
    expect(mockUpdateRoleByName).not.toHaveBeenCalled();
  });
});


describe('role read correlation', () => {
  it('provides a request ID for a failed role read without exposing the role name', async () => {
    const res = await request(createApp({ id: 'u1', role: 'MISSING' })).get('/api/roles/MISSING');
    expect(res.status).toBe(404);
    expect(res.headers['x-request-id']).toMatch(/^[a-f0-9-]{36}$/);
    expect(res.headers['x-request-id']).not.toContain('MISSING');
  });
  it('provides distinct request IDs on successful role reads', async () => {
    mockGetRoleByName.mockResolvedValue(userRole);
    const app = createApp({ id: 'u1', role: SystemRoles.USER });
    const first = await request(app).get(`/api/roles/${SystemRoles.USER}`);
    const second = await request(app).get(`/api/roles/${SystemRoles.USER}`);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.headers['x-request-id']).toMatch(/^[a-f0-9-]{36}$/);
    expect(first.headers['x-request-id']).not.toEqual(second.headers['x-request-id']);
  });
});
