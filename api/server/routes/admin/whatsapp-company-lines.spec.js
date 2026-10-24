const jwtSecret = 'whatsapp-company-lines-route-test-secret';
const tenantId = 'whatsapp-company-lines-test-tenant';
const lineId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const users = new Map();
const capabilities = new Map();
let express;
let jwt;
let passport;
let request;
let SystemCapabilities;
let createWhatsAppCompanyLineAdminRouter;

const mockGetUserById = jest.fn(async (userId) => {
  const user = users.get(userId);
  if (!user) return null;
  return { ...user, _id: { toString: () => userId } };
});
const mockGetUserPrincipals = jest.fn(async ({ userId }) => [{ id: userId }]);
const mockHasCapabilityForPrincipals = jest.fn(async ({ principals, capability }) => {
  return capabilities.get(principals[0]?.id)?.has(capability) ?? false;
});
const mockRecordMutationIntent = jest.fn(async () => undefined);
const mockCreateLeafRuntime = jest.fn((options) => ({
  whatsappCompanyLineAdminRouter: createWhatsAppCompanyLineAdminRouter({
    ...options.whatsappCompanyLineAdmin,
    store: mockStore,
    policyStore: {
      get: async () => null,
      set: async () => {
        throw new Error('UNEXPECTED_POLICY_WRITE');
      },
    },
    registryStore: {
      listCompanies: async () => [],
      listCompanyNumbers: async () => [],
      listNumberUserAssignments: async () => [],
      listTenantPlatformIdentities: async () => [],
      listProjects: async () => [],
      listProjectCompanies: async () => [],
      createCompany: async () => {
        throw new Error('UNEXPECTED_COMPANY_WRITE');
      },
      renameCompany: async () => {
        throw new Error('UNEXPECTED_COMPANY_WRITE');
      },
      setCompanyNumber: async () => {
        throw new Error('UNEXPECTED_COMPANY_LINK_WRITE');
      },
      setProjectCompany: async () => {
        throw new Error('UNEXPECTED_PROJECT_COMPANY_WRITE');
      },
      assignNumberToUser: async () => {
        throw new Error('UNEXPECTED_NUMBER_ASSIGNMENT');
      },
    },
    accessStore: {
      listProjectLines: async () => [],
      configure: async () => {
        throw new Error('UNEXPECTED_GRANT_WRITE');
      },
    },
    listEnrollments: async () => [],
    enrollLine: async () => {
      throw new Error('UNEXPECTED_ENROLLMENT');
    },
    ensureReady: async () => undefined,
    isEligiblePlatformUser: async () => false,
    listEligiblePlatformUsers: async () => [],
    listProviderAccounts: async () => [],
    persistMigrationSnapshot: async () => {
      throw new Error('UNEXPECTED_MIGRATION_WRITE');
    },
    listMigrationLedger: async () => [],
    recordMutationIntent: mockRecordMutationIntent,
    resolveIdentityConfirmation: async () => {
      throw new Error('UNEXPECTED_IDENTITY_CONFIRMATION');
    },
  }),
}));
const mockStore = {
  listLines: jest.fn(async (requestedTenantId) => [
    {
      tenantId: requestedTenantId,
      lineId,
      lifecycle: 'pending_verification',
    },
  ]),
  inventoryLegacySources: jest.fn(async () => []),
  createLine: jest.fn(async () => undefined),
  getLine: jest.fn(async () => null),
  verifyIdentity: jest.fn(async () => undefined),
};

function addUser(userId, userTenantId, heldCapabilities) {
  users.set(userId, {
    tenantId: userTenantId,
    role: 'ADMIN',
    idOnTheSource: null,
  });
  capabilities.set(userId, new Set(heldCapabilities));
}

function bearer(userId) {
  return `Bearer ${jwt.sign({ id: userId }, jwtSecret, { expiresIn: '5m' })}`;
}

let app;
let originalJwtSecret;
let originalLeafTenantId;

beforeAll(() => {
  originalJwtSecret = process.env.JWT_SECRET;
  originalLeafTenantId = process.env.LEAF_TENANT_ID;
  process.env.JWT_SECRET = jwtSecret;
  process.env.LEAF_TENANT_ID = tenantId;
  jest.resetModules();

  jest.doMock('~/models', () => ({
    findUser: jest.fn(async () => null),
    createUser: jest.fn(),
    updateUser: jest.fn(async () => undefined),
    getUserById: (...args) => mockGetUserById(...args),
    getUserPrincipals: (...args) => mockGetUserPrincipals(...args),
    hasCapabilityForPrincipals: (...args) => mockHasCapabilityForPrincipals(...args),
    getHeldCapabilities: jest.fn(async () => new Set()),
    hasAnyConfigReadAccess: jest.fn(async () => false),
    getFiles: jest.fn(),
    getConvo: jest.fn(),
    getAgent: jest.fn(),
    getRoleByName: jest.fn(),
    findUsers: jest.fn(async () => []),
  }));
  jest.doMock('@librechat/api', () => {
    const actual = jest.requireActual('@librechat/api');
    return {
      ...actual,
      createLeafRuntime: mockCreateLeafRuntime,
    };
  });
  jest.doMock('~/server/middleware', () => ({
    requireJwtAuth: jest.requireActual('~/server/middleware/requireJwtAuth'),
  }));
  jest.doMock('~/server/services/Config', () => ({
    getAppConfig: jest.fn(),
  }));

  express = require('express');
  jwt = require('jsonwebtoken');
  passport = require('passport');
  request = require('supertest');
  createWhatsAppCompanyLineAdminRouter =
    require('../../../../packages/api/src/leaf/whatsapp-company-lines/admin').createWhatsAppCompanyLineAdminRouter;
  SystemCapabilities = require('@librechat/data-schemas').SystemCapabilities;
  jest.doMock('~/server/services/leaf', () =>
    mockCreateLeafRuntime({
      whatsappCompanyLineAdmin: {
        resolveTrustedContext: async (req) =>
          req.user?.tenantId === tenantId ? { tenantId, actorUserId: req.user.id } : null,
        authorize: async (_req, context, permission) =>
          mockHasCapabilityForPrincipals({
            principals: [{ id: context.actorUserId }],
            capability:
              permission === 'read'
                ? SystemCapabilities.READ_USERS
                : SystemCapabilities.MANAGE_USERS,
          }),
      },
    }),
  );
  const router = require('./whatsapp-company-lines');
  const jwtLogin = require('~/strategies/jwtStrategy');
  passport.use('jwt', jwtLogin());

  app = express();
  app.use(express.json());
  app.use('/admin/whatsapp-company-lines', router);
});

beforeEach(() => {
  users.clear();
  capabilities.clear();
  mockGetUserById.mockClear();
  mockGetUserPrincipals.mockClear();
  mockHasCapabilityForPrincipals.mockClear();
  mockRecordMutationIntent.mockClear();
  mockStore.listLines.mockClear();
  mockStore.createLine.mockClear();
  process.env.LEAF_TENANT_ID = tenantId;
});

afterAll(() => {
  passport.unuse('jwt');
  if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalJwtSecret;
  if (originalLeafTenantId === undefined) delete process.env.LEAF_TENANT_ID;
  else process.env.LEAF_TENANT_ID = originalLeafTenantId;
});

test('rejects requests without an authenticated JWT before reading company lines', async () => {
  const response = await request(app).get('/admin/whatsapp-company-lines/lines');

  expect(response.status).toBe(401);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(mockGetUserById).not.toHaveBeenCalled();
  expect(mockStore.listLines).not.toHaveBeenCalled();
});

test('rejects a valid JWT whose user tenant differs from the configured company tenant', async () => {
  const userId = 'tenant-mismatch-user';
  addUser(userId, 'another-tenant', [
    SystemCapabilities.ACCESS_ADMIN,
    SystemCapabilities.READ_USERS,
    SystemCapabilities.MANAGE_USERS,
  ]);

  const response = await request(app)
    .get('/admin/whatsapp-company-lines/lines')
    .set('Authorization', bearer(userId));

  expect(response.status).toBe(401);
  expect(response.body.error_code).toBe('WHATSAPP_COMPANY_LINE_ADMIN_UNAUTHENTICATED');
  expect(mockGetUserById).toHaveBeenCalledWith(
    userId,
    '-password -__v -totpSecret -backupCodes +agentTriggerDeletionStartedAt',
  );
  expect(mockStore.listLines).not.toHaveBeenCalled();
});

test.each([
  {
    missingCapability: 'ACCESS_ADMIN',
    heldCapabilities: ['READ_USERS', 'MANAGE_USERS'],
    method: 'get',
  },
  {
    missingCapability: 'READ_USERS',
    heldCapabilities: ['ACCESS_ADMIN', 'MANAGE_USERS'],
    method: 'get',
  },
  {
    missingCapability: 'MANAGE_USERS',
    heldCapabilities: ['ACCESS_ADMIN', 'READ_USERS'],
    method: 'post',
  },
])(
  'rejects a valid JWT without $missingCapability',
  async ({ missingCapability, heldCapabilities, method }) => {
    const userId = `missing-${missingCapability}`;
    addUser(
      userId,
      tenantId,
      heldCapabilities.map((capability) => SystemCapabilities[capability]),
    );
    let query = request(app)
      [method]('/admin/whatsapp-company-lines/lines')
      .set('Authorization', bearer(userId));
    if (method === 'post') query = query.send({ displayName: 'Synthetic line', reason: 'test' });

    const response = await query;

    expect(response.status).toBe(403);
    expect(mockStore.listLines).not.toHaveBeenCalled();
    expect(mockStore.createLine).not.toHaveBeenCalled();
  },
);

test('uses the authenticated tenant for a valid JWT and company-line read', async () => {
  const userId = 'valid-company-admin';
  addUser(userId, tenantId, [
    SystemCapabilities.ACCESS_ADMIN,
    SystemCapabilities.READ_USERS,
    SystemCapabilities.MANAGE_USERS,
  ]);

  const response = await request(app)
    .get('/admin/whatsapp-company-lines/lines')
    .set('Authorization', bearer(userId));

  expect(response.status).toBe(200);
  expect(response.body).toEqual([{ tenantId, lineId, lifecycle: 'pending_verification' }]);
  expect(mockStore.listLines).toHaveBeenCalledWith(tenantId);
});

test('rejects query tenant spoofing before reading company lines', async () => {
  const userId = 'query-spoof-admin';
  addUser(userId, tenantId, [SystemCapabilities.ACCESS_ADMIN, SystemCapabilities.READ_USERS]);

  const response = await request(app)
    .get('/admin/whatsapp-company-lines/lines?tenantId=attacker-tenant')
    .set('Authorization', bearer(userId));

  expect(response.status).toBe(400);
  expect(response.body.error_code).toBe('WHATSAPP_COMPANY_LINE_ADMIN_REQUEST_INVALID');
  expect(mockStore.listLines).not.toHaveBeenCalled();
});

test('rejects body tenant spoofing before audit or line creation', async () => {
  const userId = 'body-spoof-admin';
  addUser(userId, tenantId, [SystemCapabilities.ACCESS_ADMIN, SystemCapabilities.MANAGE_USERS]);

  const response = await request(app)
    .post('/admin/whatsapp-company-lines/lines')
    .set('Authorization', bearer(userId))
    .send({
      displayName: 'Synthetic line',
      reason: 'test',
      tenantId: 'attacker-tenant',
      userId: 'attacker-user',
    });

  expect(response.status).toBe(400);
  expect(response.body.error_code).toBe('WHATSAPP_COMPANY_LINE_ADMIN_REQUEST_INVALID');
  expect(mockRecordMutationIntent).not.toHaveBeenCalled();
  expect(mockStore.createLine).not.toHaveBeenCalled();
});
