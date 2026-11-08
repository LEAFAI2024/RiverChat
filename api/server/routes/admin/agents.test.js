const express = require('express');
const request = require('supertest');

jest.mock(
  '@librechat/data-schemas',
  () => ({
    logger: { error: jest.fn() },
    SystemCapabilities: {
      ACCESS_ADMIN: 'access:admin',
      READ_AGENTS: 'read:agents',
      MANAGE_AGENTS: 'manage:agents',
      READ_ROLES: 'read:roles',
    },
  }),
  { virtual: true },
);
jest.mock(
  'librechat-data-provider',
  () => ({
    PermissionTypes: { AGENTS: 'AGENTS' },
    Permissions: { USE: 'USE' },
    PermissionBits: { VIEW: 1 },
    ResourceType: { AGENT: 'agent' },
  }),
  { virtual: true },
);
jest.mock(
  '@librechat/api',
  () => ({
    createAgentManagementReadHandlers: () => ({
      get: (req, res) => res.json({ id: req.params.id, tenant: req.user.tenantId }),
    }),
    createAgentManagementCreateHandler: () => (req, res) =>
      res.status(201).json({ tenant: req.user.tenantId, configured: req.configured }),
    createAgentManagementUpdateHandler: () => (req, res) =>
      res.json({ id: req.params.id, tenant: req.user.tenantId, configured: req.configured }),
    createLeafAgentAdminScope: jest.fn(() => (_req, _res, next) => next()),
    createLeafAgentRolesHandler: () => (_req, res) => res.json({ roles: [], total: 0, offset: 0 }),
    createMasterAdminHandlers: jest.fn(() => ({
      read: (_req, res) => res.json({ agentId: 'agent_master' }),
      save: (_req, res) => res.json({ agentId: 'agent_master' }),
    })),
    generateCheckAccess:
      ({ permissionType, permissions }) =>
      (req, res, next) =>
        permissionType === 'AGENTS' && permissions.includes('USE') && req.get('x-use') === 'yes'
          ? next()
          : res.sendStatus(403),
    mapMarketplaceListError: (error) =>
      error.code === 'AGENT_SORT_CURSOR_INVALID'
        ? { status: 409, body: { error: 'cursor_ordering_mismatch' } }
        : undefined,
  }),
  { virtual: true },
);
jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, res, next) => {
    if (!req.get('x-test-user')) return res.sendStatus(401);
    req.user = { id: 'reader', role: 'USER', tenantId: 'tenant-a' };
    return next();
  },
  checkBan: (req, res, next) => (req.get('x-banned') ? res.sendStatus(403) : next()),
  requireTermsAcceptance: (req, res, next) =>
    req.get('x-terms-required') ? res.sendStatus(403) : next(),
  configMiddleware: (req, _res, next) => {
    req.configured = true;
    next();
  },
}));
jest.mock('~/server/services/PermissionService', () => ({
  checkPermission: jest.fn(),
  findAccessibleResources: jest.fn(),
}));
jest.mock('~/server/controllers/agents/v1', () => ({
  createAgent: jest.fn(),
  updateAgent: jest.fn(),
}));
jest.mock('~/server/services/leaf', () => ({
  readMasterAgentSetting: jest.fn(),
  saveMasterAgentSetting: jest.fn(),
  matchesMasterAgentTenant: jest.fn(),
  agentAdminDeploymentTenant: jest.fn(),
}));
jest.mock('~/server/middleware/roles/capabilities', () => ({
  hasCapability: jest.fn(),
  requireCapability: (capability) => (req, res, next) =>
    (req.get('x-test-capabilities') || '').split(',').includes(capability)
      ? next()
      : res.sendStatus(403),
}));
jest.mock('~/models', () => ({
  getRoleByName: jest.fn(),
  getUserPrincipals: jest.fn(),
  findAccessibleResources: jest.fn(),
  getListAgentsByAccess: jest.fn(),
  getAgentWithVersionCount: jest.fn(),
}));

const db = require('~/models');
const leaf = require('~/server/services/leaf');
const { createMasterAdminHandlers, createLeafAgentAdminScope } = require('@librechat/api');
const { hasCapability } = require('~/server/middleware/roles/capabilities');
const app = express();
app.use('/api/admin/agents', require('./agents'));
const masterAdminDeps = createMasterAdminHandlers.mock.calls[0][0];
const agentScopeDeps = createLeafAgentAdminScope.mock.calls[0][0];

const path = '/api/admin/agents';
const call = (method = 'get', target = path, capabilities = 'access:admin,read:agents') =>
  request(app)
    [method](target)
    .set('x-test-user', 'yes')
    .set('x-test-capabilities', capabilities)
    .set('x-use', 'yes');

it('requires both Agent management and role-read access for the role list', async () => {
  await call('get', `${path}/roles`, 'access:admin,manage:agents').expect(403);
  await call('get', `${path}/roles`, 'access:admin,read:roles').expect(403);
  const response = await call(
    'get',
    `${path}/roles`,
    'access:admin,manage:agents,read:roles',
  ).expect(200);
  expect(response.body).toEqual({ roles: [], total: 0, offset: 0 });
});

beforeEach(() => {
  jest.resetAllMocks();
  hasCapability.mockResolvedValue(false);
  db.getUserPrincipals.mockResolvedValue([{ principalType: 'user', principalId: 'reader' }]);
  db.findAccessibleResources.mockResolvedValue(['acl-agent']);
  db.getListAgentsByAccess.mockResolvedValue({
    data: [
      {
        id: 'public-id',
        _id: '507f1f77bcf86cd799439011',
        name: 'Visible agent',
        description: 'Summary',
        support_contact: 'hidden',
      },
    ],
    has_more: true,
    after: 'next',
  });
});

describe('admin Agent list', () => {
  it('requires both platform-level admin and Agent management grants for unscoped operators', async () => {
    const user = { id: 'platform-admin', role: 'ADMIN' };
    hasCapability.mockImplementation(async (_user, capability) => capability === 'access:admin');
    await expect(agentScopeDeps.hasPlatformAccess(user)).resolves.toBe(false);
    expect(hasCapability).toHaveBeenCalledWith(user, 'access:admin', { platformOnly: true });
    expect(hasCapability).toHaveBeenCalledWith(user, 'manage:agents', { platformOnly: true });
    hasCapability.mockResolvedValue(true);
    await expect(agentScopeDeps.hasPlatformAccess(user)).resolves.toBe(true);
  });
  it('only lets the deployment tenant designate its own Agent as Master', async () => {
    const { canConfigureAgent } = masterAdminDeps;
    leaf.matchesMasterAgentTenant.mockImplementation((tenant) => tenant === 'tenant-a');
    db.getAgentWithVersionCount.mockResolvedValue({ id: 'agent-1' });
    await expect(canConfigureAgent({ user: { tenantId: 'tenant-b' } }, 'agent-1')).resolves.toBe(
      false,
    );
    await expect(canConfigureAgent({ user: {} }, 'agent-1')).resolves.toBe(false);
    expect(db.getAgentWithVersionCount).not.toHaveBeenCalled();
    await expect(canConfigureAgent({ user: { tenantId: 'tenant-a' } }, 'agent-1')).resolves.toBe(
      true,
    );
    expect(db.getAgentWithVersionCount).toHaveBeenCalledWith({
      id: 'agent-1',
      tenantId: 'tenant-a',
    });
  });
  it('limits Master settings to authenticated Agent managers', async () => {
    await request(app)
      .get(path + '/master')
      .expect(401);
    await call('get', path + '/master', 'access:admin,read:agents').expect(403);
    await call('put', path + '/master', 'access:admin,read:agents').expect(403);
    await call('put', path + '/master', 'access:admin,manage:agents')
      .set('x-terms-required', 'yes')
      .expect(403);
    const response = await call('get', path + '/master', 'access:admin,manage:agents');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ agentId: 'agent_master' });
  });
  it('requires authentication, ban check, system capabilities and role use', async () => {
    await request(app).get(path).expect(401);
    await call().set('x-banned', 'yes').expect(403);
    await call('get', path, 'read:agents').expect(403);
    await call('get', path, 'access:admin').expect(403);
    await call().set('x-use', 'no').expect(403);
    expect(db.getListAgentsByAccess).not.toHaveBeenCalled();
  });

  it('reads only VIEW IDs in the authenticated tenant and returns only list fields', async () => {
    await call('get', path + '?limit=1&cursor=page%2B2&tenantId=other&requiredPermission=2')
      .expect('Cache-Control', 'private, no-store')
      .expect(200, {
        data: [
          {
            id: 'public-id',
            resourceId: '507f1f77bcf86cd799439011',
            name: 'Visible agent',
            description: 'Summary',
          },
        ],
        has_more: true,
        after: 'next',
      });
    expect(db.getUserPrincipals).toHaveBeenCalledWith({ userId: 'reader', role: 'USER' });
    expect(db.findAccessibleResources).toHaveBeenCalledWith(
      [{ principalType: 'user', principalId: 'reader' }],
      'agent',
      1,
    );
    expect(db.getListAgentsByAccess).toHaveBeenCalledWith({
      accessibleIds: ['acl-agent'],
      tenantId: 'tenant-a',
      otherParams: { tenantId: 'tenant-a' },
      limit: 1,
      after: 'page+2',
    });
  });

  it('keeps agent managers scoped to their authenticated tenant', async () => {
    hasCapability.mockResolvedValue(true);
    await call().expect(200);
    expect(db.findAccessibleResources).not.toHaveBeenCalled();
    expect(db.getListAgentsByAccess).toHaveBeenCalledWith(
      expect.objectContaining({
        accessibleIds: null,
        tenantId: 'tenant-a',
        otherParams: { tenantId: 'tenant-a' },
      }),
    );
  });

  it('fails closed on ACL errors without exposing internal details', async () => {
    db.findAccessibleResources.mockRejectedValueOnce(new Error('internal diagnostic'));
    await call().expect(500, { error: 'AGENT_LIST_UNAVAILABLE' });
    expect(db.getListAgentsByAccess).not.toHaveBeenCalled();
  });

  it('rejects invalid limits and exposes a safe cursor error', async () => {
    await call('get', path + '?limit=101').expect(400, { error: 'INVALID_AGENT_LIST_QUERY' });
    expect(db.getListAgentsByAccess).not.toHaveBeenCalled();
    db.getListAgentsByAccess.mockRejectedValueOnce(
      Object.assign(new Error('internal cursor'), {
        code: 'AGENT_SORT_CURSOR_INVALID',
      }),
    );
    await call('get', path + '?cursor=invalid').expect(409, { error: 'cursor_ordering_mismatch' });
  });

  it('requires manage access for all management routes and accepted terms for writes', async () => {
    await call('get', path + '/agent-1').expect(403);
    for (const [method, target] of [
      ['post', path],
      ['patch', path + '/agent-1'],
    ]) {
      await call(method, target).expect(403);
      await call(method, target, 'access:admin,manage:agents')
        .set('x-terms-required', 'yes')
        .expect(403);
    }
    expect(db.getListAgentsByAccess).not.toHaveBeenCalled();
  });

  it('routes management calls through the native handlers with the authenticated context', async () => {
    const caps = 'access:admin,manage:agents';
    await call('get', path + '/agent-1', caps)
      .expect('Cache-Control', 'private, no-store')
      .expect(200, { id: 'agent-1', tenant: 'tenant-a' });
    await call('post', path, caps).expect(201, { tenant: 'tenant-a', configured: true });
    await call('patch', path + '/agent-1', caps).expect(200, {
      id: 'agent-1',
      tenant: 'tenant-a',
      configured: true,
    });
    await call('get', path + '/agent-1/expanded', caps).expect(404);
    await call('delete', path + '/agent-1', caps).expect(404);
    expect(db.getListAgentsByAccess).not.toHaveBeenCalled();
  });
});
