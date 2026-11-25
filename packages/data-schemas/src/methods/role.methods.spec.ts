import mongoose from 'mongoose';
import { MongoMemoryReplSet, MongoMemoryServer } from 'mongodb-memory-server';
import {
  AUTH_USER_DOC_BY_ID_PREFIX,
  AUTH_USER_DOC_CACHE_GENERATION_KEY,
  PrincipalType,
  PrincipalModel,
  ResourceType,
  PermissionBits,
  SystemRoles,
  Permissions,
  roleDefaults,
  PermissionTypes,
  CacheKeys,
} from 'librechat-data-provider';
import type { IRole, IUser, RolePermissions } from '..';
import { scopedCacheKey, tenantStorage, runAsSystem } from '~/config/tenantContext';
import { _resetStrictCache } from '../models/plugins/tenantIsolation';
import { createRoleMethods, RoleConflictError } from './role';
import { SystemCapabilities } from '../admin/capabilities';
import { createSystemGrantMethods } from './systemGrant';
import { createAclEntryMethods } from './aclEntry';
import { createAuditLogMethods } from './auditLog';
import { createConfigMethods } from './config';
import { createModels } from '../models';

jest.mock('~/config/winston', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
}));

const mockLogger = jest.requireMock('~/config/winston') as { error: jest.Mock };

const mockCache = {
  get: jest.fn(),
  set: jest.fn(),
  delete: jest.fn(),
  clear: jest.fn(),
  throwOnErrors: false,
};

const mockGetCache = jest.fn().mockReturnValue(mockCache);

function useDistributedRoleCache(): void {
  mockGetCache.mockReturnValue({
    ...mockCache,
    crossProcess: true,
    acquireLock: jest.fn().mockResolvedValue('test-lock'),
    renewLock: jest.fn().mockResolvedValue(true),
    releaseLock: jest.fn().mockResolvedValue(true),
    staleEvictionDelayMs: 600_000,
  });
}

function expectGenerationAdvancedBeforeIndexRead(userId: string): void {
  const indexKey = `${AUTH_USER_DOC_BY_ID_PREFIX}:${userId}`;
  const generationCall = mockCache.set.mock.calls.findIndex(
    ([key]) => key === AUTH_USER_DOC_CACHE_GENERATION_KEY,
  );
  const indexReadCall = mockCache.get.mock.calls.findIndex(([key]) => key === indexKey);
  expect(generationCall).toBeGreaterThanOrEqual(0);
  expect(mockCache.set.mock.calls[generationCall]?.[1]).toEqual(expect.any(String));
  expect(indexReadCall).toBeGreaterThanOrEqual(0);
  expect(mockCache.set.mock.invocationCallOrder[generationCall]).toBeLessThan(
    mockCache.get.mock.invocationCallOrder[indexReadCall],
  );
}

let Role: mongoose.Model<IRole>;
let User: mongoose.Model<IUser>;
let getRoleByName: ReturnType<typeof createRoleMethods>['getRoleByName'];
let getBaseRoleByName: ReturnType<typeof createRoleMethods>['getBaseRoleByName'];
let findRolesByNames: ReturnType<typeof createRoleMethods>['findRolesByNames'];
let updateAccessPermissions: ReturnType<typeof createRoleMethods>['updateAccessPermissions'];
let migrateRoleSchema: ReturnType<typeof createRoleMethods>['migrateRoleSchema'];
let initializeRoles: ReturnType<typeof createRoleMethods>['initializeRoles'];
let createRoleByName: ReturnType<typeof createRoleMethods>['createRoleByName'];
let deleteRoleByName: ReturnType<typeof createRoleMethods>['deleteRoleByName'];
let updateUsersByRole: ReturnType<typeof createRoleMethods>['updateUsersByRole'];
let updateUsersRoleByIds: ReturnType<typeof createRoleMethods>['updateUsersRoleByIds'];
let listUsersByRole: ReturnType<typeof createRoleMethods>['listUsersByRole'];
let countUsersByRole: ReturnType<typeof createRoleMethods>['countUsersByRole'];
let updateRoleByName: ReturnType<typeof createRoleMethods>['updateRoleByName'];
let renameRoleByName: ReturnType<typeof createRoleMethods>['renameRoleByName'];
let renameRoleById: ReturnType<typeof createRoleMethods>['renameRoleById'];
let listRoles: ReturnType<typeof createRoleMethods>['listRoles'];
let countRoles: ReturnType<typeof createRoleMethods>['countRoles'];
let mongoServer: MongoMemoryReplSet;

jest.setTimeout(60000);

describe('RiverChat feature role persistence', () => {
  it('seeds missing feature blocks but preserves explicit revocation across restarts', async () => {
    await initializeRoles();
    const admin = await Role.findOne({ name: SystemRoles.ADMIN }).lean().exec();
    const user = await Role.findOne({ name: SystemRoles.USER }).lean().exec();
    expect(admin?.permissions.LEAF_TASKS?.USE).toBe(true);
    expect(user?.permissions.LEAF_TASKS?.USE).toBe(true);
    expect(admin?.permissions.LEAF_CALENDAR?.USE).toBe(false);
    await updateAccessPermissions(SystemRoles.ADMIN, { LEAF_TASKS: { USE: false, READ: false } });
    await initializeRoles();
    const restarted = await Role.findOne({ name: SystemRoles.ADMIN }).lean().exec();
    expect(restarted?.permissions.LEAF_TASKS?.USE).toBe(false);
    expect(restarted?.permissions.LEAF_TASKS?.READ).toBe(false);
  });

  it('persists a read-only Notebook block without granting other features', async () => {
    const permissions = { USE: true, READ: true, CREATE: false, UPDATE: false, DELETE: false };
    await createRoleByName({
      name: 'notebook-reader',
      permissions: { LEAF_NOTEBOOK: permissions },
    });
    const role = await Role.findOne({ name: 'notebook-reader' }).lean().exec();
    expect(role?.permissions.LEAF_NOTEBOOK).toEqual(permissions);
    expect(role?.permissions.LEAF_WORK_ORDERS?.USE).not.toBe(true);
    await updateAccessPermissions('notebook-reader', { LEAF_NOTEBOOK: { READ: false } });
    const changed = await Role.findOne({ name: 'notebook-reader' }).lean().exec();
    expect(changed?.permissions.LEAF_NOTEBOOK?.READ).toBe(false);
    expect(changed?.permissions.LEAF_NOTEBOOK?.CREATE).toBe(false);
  });
});

beforeAll(async () => {
  mongoServer = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const mongoUri = mongoServer.getUri();
  await mongoose.connect(mongoUri);
  createModels(mongoose);
  Role = mongoose.models.Role;
  User = mongoose.models.User as mongoose.Model<IUser>;
  const methods = createRoleMethods(mongoose, { getCache: mockGetCache });
  getRoleByName = methods.getRoleByName;
  getBaseRoleByName = methods.getBaseRoleByName;
  findRolesByNames = methods.findRolesByNames;
  updateAccessPermissions = methods.updateAccessPermissions;
  migrateRoleSchema = methods.migrateRoleSchema;
  initializeRoles = methods.initializeRoles;
  createRoleByName = methods.createRoleByName;
  deleteRoleByName = methods.deleteRoleByName;
  updateRoleByName = methods.updateRoleByName;
  renameRoleByName = methods.renameRoleByName;
  renameRoleById = methods.renameRoleById;
  updateUsersByRole = methods.updateUsersByRole;
  updateUsersRoleByIds = methods.updateUsersRoleByIds;
  listUsersByRole = methods.listUsersByRole;
  countUsersByRole = methods.countUsersByRole;
  listRoles = methods.listRoles;
  countRoles = methods.countRoles;
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

beforeEach(async () => {
  await Role.deleteMany({});
  await User.deleteMany({});
  mockGetCache.mockClear();
  mockGetCache.mockReturnValue(mockCache);
  mockCache.get.mockReset();
  mockCache.set.mockReset();
  mockCache.delete.mockReset();
  mockCache.clear.mockReset();
  mockCache.clear.mockResolvedValue(undefined);
  mockCache.set.mockResolvedValue(true);
  mockCache.delete.mockResolvedValue(true);
  mockLogger.error.mockClear();
  mockCache.throwOnErrors = false;
  delete process.env.AUTH_USER_CACHE_MODE;
});

describe('findRolesByNames', () => {
  it('queries storage without reading or writing the role cache', async () => {
    await Role.create([
      { name: 'STANDARD-USER', permissions: {} },
      { name: 'BASIC-USER', permissions: {} },
    ]);

    await expect(findRolesByNames(['STANDARD-USER', 'BASIC-USER'], 'name')).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'STANDARD-USER' }),
        expect.objectContaining({ name: 'BASIC-USER' }),
      ]),
    );
    expect(mockGetCache).not.toHaveBeenCalled();
    expect(mockCache.get).not.toHaveBeenCalled();
    expect(mockCache.set).not.toHaveBeenCalled();
  });

  it('matches role names case-insensitively without using pagination', async () => {
    const roles = Array.from({ length: 75 }, (_value, index) => ({
      name: `ROLE-${index}`,
      permissions: {},
    }));
    await Role.create([...roles, { name: 'STANDARD-USER', permissions: {} }]);

    await expect(findRolesByNames(['standard-user'], 'name')).resolves.toEqual([
      expect.objectContaining({ name: 'STANDARD-USER' }),
    ]);
  });

  it('uses the active tenant context for matching role names', async () => {
    await tenantStorage.run({ tenantId: 'tenant-a' }, async () => {
      await Role.create({ name: 'TENANT-ROLE', permissions: {} });
    });
    await tenantStorage.run({ tenantId: 'tenant-b' }, async () => {
      await Role.create({ name: 'TENANT-ROLE', permissions: {} });
    });

    const tenantARoles = await tenantStorage.run({ tenantId: 'tenant-a' }, async () =>
      findRolesByNames(['TENANT-ROLE'], 'name tenantId'),
    );
    const tenantBRoles = await tenantStorage.run({ tenantId: 'tenant-b' }, async () =>
      findRolesByNames(['TENANT-ROLE'], 'name tenantId'),
    );

    expect(tenantARoles).toEqual([
      expect.objectContaining({ name: 'TENANT-ROLE', tenantId: 'tenant-a' }),
    ]);
    expect(tenantBRoles).toEqual([
      expect.objectContaining({ name: 'TENANT-ROLE', tenantId: 'tenant-b' }),
    ]);
  });

  it('matches only base roles when no tenant context is active', async () => {
    await Role.create({ name: 'SCOPED-ROLE', permissions: {} });
    await tenantStorage.run({ tenantId: 'tenant-a' }, async () => {
      await Role.create({ name: 'TENANT-ONLY-ROLE', permissions: {} });
    });

    const baseMatches = await findRolesByNames(
      ['SCOPED-ROLE', 'TENANT-ONLY-ROLE'],
      'name tenantId',
    );

    expect(baseMatches).toEqual([expect.objectContaining({ name: 'SCOPED-ROLE' })]);
    expect(baseMatches).toHaveLength(1);
  });

  it('matches base roles without a tenant context even under strict isolation', async () => {
    await Role.create({ name: 'STRICT-BASE-ROLE', permissions: {} });
    process.env.TENANT_ISOLATION_STRICT = 'true';
    _resetStrictCache();

    try {
      await expect(findRolesByNames(['STRICT-BASE-ROLE'], 'name')).resolves.toEqual([
        expect.objectContaining({ name: 'STRICT-BASE-ROLE' }),
      ]);
    } finally {
      delete process.env.TENANT_ISOLATION_STRICT;
      _resetStrictCache();
    }
  });
});

describe('getRoleByName unscoped base isolation', () => {
  it.each([true, false])(
    'uses the base role regardless of insertion order: tenant first %s',
    async (tenantFirst) => {
      const base = { name: 'BASE-ORDER', permissions: {}, description: 'base' };
      const tenant = {
        name: 'BASE-ORDER',
        tenantId: 'tenant-a',
        permissions: {},
        description: 'tenant',
      };
      await Role.collection.insertMany(tenantFirst ? [tenant, base] : [base, tenant]);
      await expect(getRoleByName('BASE-ORDER')).resolves.toMatchObject({ description: 'base' });
    },
  );

  it('accepts a base role with an explicitly null tenant', async () => {
    await Role.collection.insertOne({ name: 'BASE-NULL', tenantId: null, permissions: {} });
    await expect(getRoleByName('BASE-NULL')).resolves.toMatchObject({ tenantId: null });
  });

  it('does not return a tenant role when the base custom role is absent', async () => {
    await Role.collection.insertOne({ name: 'TENANT-ONLY', tenantId: 'tenant-a', permissions: {} });
    await expect(getRoleByName('TENANT-ONLY')).resolves.toBeNull();
  });

  it('creates a base system role instead of returning a same-named tenant role', async () => {
    await Role.collection.insertOne({ name: 'USER', tenantId: 'tenant-a', permissions: {} });
    const result = await getRoleByName('USER');
    expect(result.tenantId).toBeNull();
    expect(await Role.collection.countDocuments({ name: 'USER' })).toBe(2);
  });

  it('does not reuse a tenant role from an unscoped shared cache key', async () => {
    await Role.collection.insertOne({ name: 'BASE-CACHE', permissions: {}, description: 'base' });
    useDistributedRoleCache();
    mockCache.get.mockResolvedValue({
      name: 'BASE-CACHE',
      tenantId: 'tenant-a',
      description: 'tenant',
    });
    await expect(getRoleByName('BASE-CACHE')).resolves.toMatchObject({ description: 'base' });
  });

  it('preserves strict isolation rejection without a tenant context', async () => {
    process.env.TENANT_ISOLATION_STRICT = 'true';
    _resetStrictCache();
    try {
      await expect(getRoleByName('BASE-STRICT')).rejects.toThrow();
    } finally {
      delete process.env.TENANT_ISOLATION_STRICT;
      _resetStrictCache();
    }
  });
});

describe('unscoped role writes isolate the base role', () => {
  it('updates the base role even when a same-name tenant role was inserted first', async () => {
    await Role.collection.insertMany([
      { name: 'EDIT-BASE', tenantId: 'tenant-a', description: 'tenant', permissions: {} },
      { name: 'EDIT-BASE', description: 'base', permissions: {} },
    ]);
    await updateRoleByName('EDIT-BASE', { description: 'changed' });
    const docs = await Role.collection.find({ name: 'EDIT-BASE' }).toArray();
    expect(docs.find((item) => item.tenantId === 'tenant-a')?.description).toBe('tenant');
    expect(docs.find((item) => item.tenantId == null)?.description).toBe('changed');
  });
  it('updates permissions on the base role when no snapshot is provided', async () => {
    await Role.collection.insertMany([
      { name: 'PERM-BASE', tenantId: 'tenant-a', permissions: { PROMPTS: { USE: false } } },
      { name: 'PERM-BASE', permissions: { PROMPTS: { USE: false } } },
    ]);
    await updateAccessPermissions('PERM-BASE', { PROMPTS: { USE: true } });
    const docs = await Role.collection.find({ name: 'PERM-BASE' }).toArray();
    expect(docs.find((item) => item.tenantId === 'tenant-a')?.permissions.PROMPTS.USE).toBe(false);
    expect(docs.find((item) => item.tenantId == null)?.permissions.PROMPTS.USE).toBe(true);
  });
  it('rename only affects base role and base members', async () => {
    await Role.collection.insertMany([
      { name: 'OLD-BASE', tenantId: 'tenant-a', permissions: {} },
      { name: 'OLD-BASE', permissions: {} },
    ]);
    await User.collection.insertMany([
      { role: 'OLD-BASE', tenantId: 'tenant-a' },
      { role: 'OLD-BASE' },
    ]);
    await renameRoleByName('OLD-BASE', 'NEW-BASE');
    expect(await Role.collection.countDocuments({ name: 'OLD-BASE', tenantId: 'tenant-a' })).toBe(
      1,
    );
    expect(await Role.collection.countDocuments({ name: 'NEW-BASE', tenantId: null })).toBe(1);
    expect(await User.collection.countDocuments({ role: 'OLD-BASE', tenantId: 'tenant-a' })).toBe(
      1,
    );
    expect(await User.collection.countDocuments({ role: 'NEW-BASE', tenantId: null })).toBe(1);
  });
  it('delete only affects base role and base members', async () => {
    await Role.collection.insertMany([
      { name: 'DELETE-BASE', tenantId: 'tenant-a', permissions: {} },
      { name: 'DELETE-BASE', permissions: {} },
    ]);
    await User.collection.insertMany([
      { role: 'DELETE-BASE', tenantId: 'tenant-a' },
      { role: 'DELETE-BASE' },
    ]);
    await deleteRoleByName('DELETE-BASE');
    expect(
      await Role.collection.countDocuments({ name: 'DELETE-BASE', tenantId: 'tenant-a' }),
    ).toBe(1);
    expect(await Role.collection.countDocuments({ name: 'DELETE-BASE', tenantId: null })).toBe(0);
    expect(
      await User.collection.countDocuments({ role: 'DELETE-BASE', tenantId: 'tenant-a' }),
    ).toBe(1);
    expect(await User.collection.countDocuments({ role: 'USER', tenantId: null })).toBe(1);
  });
  it('lists and moves only base members for an unscoped role name', async () => {
    await Role.collection.insertMany([
      { name: 'MEMBER-OLD', permissions: {} },
      { name: 'MEMBER-NEW', permissions: {} },
    ]);
    await User.collection.insertMany([
      { role: 'MEMBER-OLD', tenantId: 'tenant-a' },
      { role: 'MEMBER-OLD' },
    ]);
    expect(await countUsersByRole('MEMBER-OLD')).toBe(1);
    expect(await listUsersByRole('MEMBER-OLD')).toHaveLength(1);
    await updateUsersByRole('MEMBER-OLD', 'MEMBER-NEW');
    expect(await User.collection.countDocuments({ role: 'MEMBER-OLD', tenantId: 'tenant-a' })).toBe(
      1,
    );
    expect(await User.collection.countDocuments({ role: 'MEMBER-NEW', tenantId: null })).toBe(1);
  });

  it('allows a base role name independently of a tenant role', async () => {
    await Role.collection.insertOne({ name: 'CREATE-BASE', tenantId: 'tenant-a', permissions: {} });
    const role = await createRoleByName({ name: 'CREATE-BASE', permissions: {} });
    expect(role.tenantId).toBeUndefined();
    expect(await Role.collection.countDocuments({ name: 'CREATE-BASE' })).toBe(2);
  });
});

describe('getRoleByName - cache failures', () => {
  it('does not consult a process-local cache for role reads', async () => {
    const stored = await Role.create({
      name: 'cache-read-failure',
      description: 'MongoDB value',
      permissions: {},
    });
    const role = await getRoleByName(stored.name);

    expect(role.description).toBe('MongoDB value');
    expect(mockCache.get).not.toHaveBeenCalled();
  });

  it('does not fill a process-local cache on role reads', async () => {
    const stored = await Role.create({
      name: 'cache-fill-failure',
      description: 'MongoDB value',
      permissions: {},
    });
    const role = await getRoleByName(stored.name);

    expect(role.description).toBe('MongoDB value');
    expect(mockCache.set).not.toHaveBeenCalled();
  });

  it('logs shared-cache read failures and returns the authoritative MongoDB role', async () =>
    runAsSystem(async () => {
      useDistributedRoleCache();
      const stored = await Role.create({
        name: 'shared-cache-read-failure',
        description: 'MongoDB value',
        permissions: {},
      });
      const failure = new Error('role cache read failed');
      mockCache.get.mockRejectedValueOnce(failure);

      const role = await getRoleByName(stored.name);

      expect(role.description).toBe('MongoDB value');
      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.stringContaining('Failed to read role cache'),
        failure,
      );
    }));

  it('logs shared-cache fill failures and still returns MongoDB data', async () =>
    runAsSystem(async () => {
      useDistributedRoleCache();
      const stored = await Role.create({
        name: 'shared-cache-fill-failure',
        description: 'MongoDB value',
        permissions: {},
      });
      const failure = new Error('role cache fill failed');
      mockCache.set.mockRejectedValueOnce(failure);

      const role = await getRoleByName(stored.name);

      expect(role.description).toBe('MongoDB value');
      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.stringContaining('Failed to fill role cache'),
        failure,
      );
    }));

  it('continues to reject when the MongoDB lookup fails', async () => {
    const failure = new Error('MongoDB unavailable');
    const findSpy = jest.spyOn(Role, 'findOne').mockImplementationOnce(() => {
      throw failure;
    });

    try {
      await expect(getRoleByName('mongo-read-failure')).rejects.toMatchObject({ cause: failure });
    } finally {
      findSpy.mockRestore();
    }
  });
});

describe('updateAccessPermissions', () => {
  it('should update permissions when changes are needed', async () => {
    await new Role({
      name: SystemRoles.USER,
      permissions: {
        [PermissionTypes.PROMPTS]: {
          CREATE: true,
          USE: true,
          SHARE: false,
        },
      },
    }).save();

    await updateAccessPermissions(SystemRoles.USER, {
      [PermissionTypes.PROMPTS]: {
        CREATE: true,
        USE: true,
        SHARE: true,
      },
    });

    const updatedRole = await getRoleByName(SystemRoles.USER);
    expect(updatedRole.permissions[PermissionTypes.PROMPTS]).toEqual({
      CREATE: true,
      USE: true,
      SHARE: true,
    });
  });

  it('should not update permissions when no changes are needed', async () => {
    await new Role({
      name: SystemRoles.USER,
      permissions: {
        [PermissionTypes.PROMPTS]: {
          CREATE: true,
          USE: true,
          SHARE: false,
        },
      },
    }).save();

    await updateAccessPermissions(SystemRoles.USER, {
      [PermissionTypes.PROMPTS]: {
        CREATE: true,
        USE: true,
        SHARE: false,
      },
    });

    const updatedRole = await getRoleByName(SystemRoles.USER);
    expect(updatedRole.permissions[PermissionTypes.PROMPTS]).toEqual({
      CREATE: true,
      USE: true,
      SHARE: false,
    });
  });

  it('should handle non-existent roles', async () => {
    await updateAccessPermissions('NON_EXISTENT_ROLE', {
      [PermissionTypes.PROMPTS]: { CREATE: true },
    });
    const role = await Role.findOne({ name: 'NON_EXISTENT_ROLE' });
    expect(role).toBeNull();
  });

  it('should reject when the role database update fails', async () => {
    const role = await Role.create({
      name: 'database-update-failure',
      permissions: { [PermissionTypes.PROMPTS]: { SHARE: false } },
    });
    const failure = new Error('role database update failed');
    const exec = jest.fn().mockRejectedValue(failure);
    const lean = jest.fn().mockReturnValue({ exec });
    const select = jest.fn().mockReturnValue({ lean });
    const updateSpy = jest.spyOn(Role, 'findOneAndUpdate').mockReturnValue({ select } as never);

    try {
      await expect(
        updateAccessPermissions(
          role.name,
          { [PermissionTypes.PROMPTS]: { SHARE: true } },
          role.toObject(),
        ),
      ).rejects.toBe(failure);
      expect(exec).toHaveBeenCalledTimes(1);
      expect(mockCache.set).not.toHaveBeenCalled();
    } finally {
      updateSpy.mockRestore();
    }
  });

  it('keeps an updated permission committed when cache publication fails', async () => {
    const role = await Role.create({
      name: 'cache-publication-failure',
      permissions: { [PermissionTypes.PROMPTS]: { SHARE: false } },
    });
    const failure = new Error('role cache publication failed');
    mockCache.set.mockRejectedValueOnce(failure);

    await updateAccessPermissions(
      role.name,
      { [PermissionTypes.PROMPTS]: { SHARE: true } },
      role.toObject(),
    );

    expect(mockCache.set).toHaveBeenCalledTimes(1);
    const persisted = await Role.findOne({ name: role.name }).lean().exec();
    expect(persisted?.permissions[PermissionTypes.PROMPTS]?.SHARE).toBe(true);
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.stringContaining('Role database mutation committed, but cache refill failed'),
      failure,
    );
  });

  it('should update only specified permissions', async () => {
    await new Role({
      name: SystemRoles.USER,
      permissions: {
        [PermissionTypes.PROMPTS]: {
          CREATE: true,
          USE: true,
          SHARE: false,
        },
      },
    }).save();

    await updateAccessPermissions(SystemRoles.USER, {
      [PermissionTypes.PROMPTS]: { SHARE: true },
    });

    const updatedRole = await getRoleByName(SystemRoles.USER);
    expect(updatedRole.permissions[PermissionTypes.PROMPTS]).toEqual({
      CREATE: true,
      USE: true,
      SHARE: true,
    });
  });

  it('should handle partial updates', async () => {
    await new Role({
      name: SystemRoles.USER,
      permissions: {
        [PermissionTypes.PROMPTS]: {
          CREATE: true,
          USE: true,
          SHARE: false,
        },
      },
    }).save();

    await updateAccessPermissions(SystemRoles.USER, {
      [PermissionTypes.PROMPTS]: { USE: false },
    });

    const updatedRole = await getRoleByName(SystemRoles.USER);
    expect(updatedRole.permissions[PermissionTypes.PROMPTS]).toEqual({
      CREATE: true,
      USE: false,
      SHARE: false,
    });
  });

  it('should update multiple permission types at once', async () => {
    await new Role({
      name: SystemRoles.USER,
      permissions: {
        [PermissionTypes.PROMPTS]: { CREATE: true, USE: true, SHARE: false },
        [PermissionTypes.BOOKMARKS]: { USE: true },
      },
    }).save();

    await updateAccessPermissions(SystemRoles.USER, {
      [PermissionTypes.PROMPTS]: { USE: false, SHARE: true },
      [PermissionTypes.BOOKMARKS]: { USE: false },
    });

    const updatedRole = await getRoleByName(SystemRoles.USER);
    expect(updatedRole.permissions[PermissionTypes.PROMPTS]).toEqual({
      CREATE: true,
      USE: false,
      SHARE: true,
    });
    expect(updatedRole.permissions[PermissionTypes.BOOKMARKS]).toEqual({ USE: false });
  });

  it('should handle updates for a single permission type', async () => {
    await new Role({
      name: SystemRoles.USER,
      permissions: {
        [PermissionTypes.PROMPTS]: { CREATE: true, USE: true, SHARE: false },
      },
    }).save();

    await updateAccessPermissions(SystemRoles.USER, {
      [PermissionTypes.PROMPTS]: { USE: false, SHARE: true },
    });

    const updatedRole = await getRoleByName(SystemRoles.USER);
    expect(updatedRole.permissions[PermissionTypes.PROMPTS]).toEqual({
      CREATE: true,
      USE: false,
      SHARE: true,
    });
  });

  it('should update MULTI_CONVO permissions', async () => {
    await new Role({
      name: SystemRoles.USER,
      permissions: {
        [PermissionTypes.MULTI_CONVO]: { USE: false },
      },
    }).save();

    await updateAccessPermissions(SystemRoles.USER, {
      [PermissionTypes.MULTI_CONVO]: { USE: true },
    });

    const updatedRole = await getRoleByName(SystemRoles.USER);
    expect(updatedRole.permissions[PermissionTypes.MULTI_CONVO]).toEqual({ USE: true });
  });

  it('should update MULTI_CONVO permissions along with other permission types', async () => {
    await new Role({
      name: SystemRoles.USER,
      permissions: {
        [PermissionTypes.PROMPTS]: { CREATE: true, USE: true, SHARE: false },
        [PermissionTypes.MULTI_CONVO]: { USE: false },
      },
    }).save();

    await updateAccessPermissions(SystemRoles.USER, {
      [PermissionTypes.PROMPTS]: { SHARE: true },
      [PermissionTypes.MULTI_CONVO]: { USE: true },
    });

    const updatedRole = await getRoleByName(SystemRoles.USER);
    expect(updatedRole.permissions[PermissionTypes.PROMPTS]).toEqual({
      CREATE: true,
      USE: true,
      SHARE: true,
    });
    expect(updatedRole.permissions[PermissionTypes.MULTI_CONVO]).toEqual({ USE: true });
  });

  it('should inherit SHARED_GLOBAL value into SHARE when SHARE is absent from both DB and update', async () => {
    // Simulates the startup backfill path: caller sends SHARE_PUBLIC but not SHARE;
    // migration should inherit SHARED_GLOBAL to preserve the deployment's sharing intent.
    await Role.collection.insertOne({
      name: SystemRoles.USER,
      permissions: {
        [PermissionTypes.PROMPTS]: { USE: true, CREATE: true, SHARED_GLOBAL: true },
        [PermissionTypes.AGENTS]: { USE: true, CREATE: true, SHARED_GLOBAL: false },
      },
    });

    await updateAccessPermissions(SystemRoles.USER, {
      // No explicit SHARE — migration should inherit from SHARED_GLOBAL
      [PermissionTypes.PROMPTS]: { SHARE_PUBLIC: false },
      [PermissionTypes.AGENTS]: { SHARE_PUBLIC: false },
    });

    const updatedRole = await getRoleByName(SystemRoles.USER);

    // SHARED_GLOBAL=true → SHARE=true (inherited)
    expect(updatedRole.permissions[PermissionTypes.PROMPTS]!.SHARE).toBe(true);
    // SHARED_GLOBAL=false → SHARE=false (inherited)
    expect(updatedRole.permissions[PermissionTypes.AGENTS]!.SHARE).toBe(false);
    // SHARED_GLOBAL cleaned up
    expect(updatedRole.permissions[PermissionTypes.PROMPTS]).not.toHaveProperty('SHARED_GLOBAL');
    expect(updatedRole.permissions[PermissionTypes.AGENTS]).not.toHaveProperty('SHARED_GLOBAL');
  });

  it('should respect explicit SHARE in update payload and not override it with SHARED_GLOBAL', async () => {
    // Caller explicitly passes SHARE: false even though SHARED_GLOBAL=true in DB.
    // The explicit intent must win; migration must not silently overwrite it.
    await Role.collection.insertOne({
      name: SystemRoles.USER,
      permissions: {
        [PermissionTypes.PROMPTS]: { USE: true, SHARED_GLOBAL: true },
      },
    });

    await updateAccessPermissions(SystemRoles.USER, {
      [PermissionTypes.PROMPTS]: { SHARE: false }, // explicit false — should be preserved
    });

    const updatedRole = await getRoleByName(SystemRoles.USER);

    expect(updatedRole.permissions[PermissionTypes.PROMPTS]!.SHARE).toBe(false);
    expect(updatedRole.permissions[PermissionTypes.PROMPTS]).not.toHaveProperty('SHARED_GLOBAL');
  });

  it('should migrate SHARED_GLOBAL to SHARE even when the permType is not in the update payload', async () => {
    // Bug #2 regression: cleanup block removes SHARED_GLOBAL but migration block only
    // runs when the permType is in the update payload. Without the fix, SHARE would be
    // lost when any other permType (e.g. MULTI_CONVO) is the only thing being updated.
    await Role.collection.insertOne({
      name: SystemRoles.USER,
      permissions: {
        [PermissionTypes.PROMPTS]: {
          USE: true,
          SHARED_GLOBAL: true, // legacy — NO SHARE present
        },
        [PermissionTypes.MULTI_CONVO]: { USE: false },
      },
    });

    // Only update MULTI_CONVO — PROMPTS is intentionally absent from the payload
    await updateAccessPermissions(SystemRoles.USER, {
      [PermissionTypes.MULTI_CONVO]: { USE: true },
    });

    const updatedRole = await getRoleByName(SystemRoles.USER);

    // SHARE should have been inherited from SHARED_GLOBAL, not silently dropped
    expect(updatedRole.permissions[PermissionTypes.PROMPTS]!.SHARE).toBe(true);
    // SHARED_GLOBAL should be removed
    expect(updatedRole.permissions[PermissionTypes.PROMPTS]).not.toHaveProperty('SHARED_GLOBAL');
    // Original USE should be untouched
    expect(updatedRole.permissions[PermissionTypes.PROMPTS]!.USE).toBe(true);
    // The actual update should have applied
    expect(updatedRole.permissions[PermissionTypes.MULTI_CONVO]!.USE).toBe(true);
  });

  it('should remove orphaned SHARED_GLOBAL when SHARE already exists and permType is not in update', async () => {
    // Safe cleanup case: SHARE already set, SHARED_GLOBAL is just orphaned noise.
    // SHARE must not be changed; SHARED_GLOBAL must be removed.
    await Role.collection.insertOne({
      name: SystemRoles.USER,
      permissions: {
        [PermissionTypes.PROMPTS]: {
          USE: true,
          SHARE: true, // already migrated
          SHARED_GLOBAL: true, // orphaned
        },
        [PermissionTypes.MULTI_CONVO]: { USE: false },
      },
    });

    await updateAccessPermissions(SystemRoles.USER, {
      [PermissionTypes.MULTI_CONVO]: { USE: true },
    });

    const updatedRole = await getRoleByName(SystemRoles.USER);

    expect(updatedRole.permissions[PermissionTypes.PROMPTS]).not.toHaveProperty('SHARED_GLOBAL');
    expect(updatedRole.permissions[PermissionTypes.PROMPTS]!.SHARE).toBe(true);
    expect(updatedRole.permissions[PermissionTypes.MULTI_CONVO]!.USE).toBe(true);
  });

  it('should not update MULTI_CONVO permissions when no changes are needed', async () => {
    await new Role({
      name: SystemRoles.USER,
      permissions: {
        [PermissionTypes.MULTI_CONVO]: { USE: true },
      },
    }).save();

    await updateAccessPermissions(SystemRoles.USER, {
      [PermissionTypes.MULTI_CONVO]: { USE: true },
    });

    const updatedRole = await getRoleByName(SystemRoles.USER);
    expect(updatedRole.permissions[PermissionTypes.MULTI_CONVO]).toEqual({ USE: true });
  });

  it('preserves concurrent updates to different permission blocks when callers pass stale role snapshots', async () => {
    const role = await Role.create({
      name: 'concurrent-permissions',
      permissions: {
        [PermissionTypes.PROMPTS]: { SHARE: false },
        [PermissionTypes.AGENTS]: { SHARE: false },
      },
    });
    const staleSnapshot = role.toObject() as IRole;

    await Promise.all([
      updateAccessPermissions(
        role.name,
        { [PermissionTypes.PROMPTS]: { SHARE: true } },
        staleSnapshot,
      ),
      updateAccessPermissions(
        role.name,
        { [PermissionTypes.AGENTS]: { SHARE: true } },
        staleSnapshot,
      ),
    ]);

    const persisted = await Role.findById(role._id).lean().exec();
    expect(persisted?.permissions[PermissionTypes.PROMPTS]?.SHARE).toBe(true);
    expect(persisted?.permissions[PermissionTypes.AGENTS]?.SHARE).toBe(true);
  });

  it('rejects a stale permission write if the stored role version changes before the update', async () => {
    const role = await Role.create({
      name: 'permission-version-conflict',
      permissions: { [PermissionTypes.PROMPTS]: { SHARE: false } },
    });
    const originalFindOneAndUpdate = Role.findOneAndUpdate.bind(Role);
    const updateSpy = jest.spyOn(Role, 'findOneAndUpdate').mockImplementationOnce(((
      filter: Parameters<typeof Role.findOneAndUpdate>[0],
      update: Parameters<typeof Role.findOneAndUpdate>[1],
      options: Parameters<typeof Role.findOneAndUpdate>[2],
    ) => ({
      select: () => ({
        lean: () => ({
          exec: async () => {
            await Role.collection.updateOne(
              { _id: role._id },
              {
                $set: { [`permissions.${PermissionTypes.PROMPTS}.CREATE`]: true },
                $inc: { __v: 1 },
              },
            );
            return originalFindOneAndUpdate(filter, update, options).select('-__v').lean().exec();
          },
        }),
      }),
    })) as never);

    try {
      await expect(
        updateAccessPermissions(role.name, {
          [PermissionTypes.PROMPTS]: { SHARE: true },
        }),
      ).rejects.toThrow('changed while updating permissions');
    } finally {
      updateSpy.mockRestore();
    }

    const persisted = await Role.findById(role._id).lean().exec();
    expect(persisted?.permissions[PermissionTypes.PROMPTS]).toEqual({
      SHARE: false,
      CREATE: true,
    });
  });
});

describe('system startup base role scope', () => {
  it.each(['missing', 'null'])(
    'keeps tenant roles intact with base tenantId %s',
    async (baseKind) => {
      const methods = createRoleMethods(mongoose, { getCache: mockGetCache });
      for (const name of [SystemRoles.ADMIN, SystemRoles.USER]) {
        await Role.collection.insertOne({
          name,
          tenantId: 'leaf',
          permissions: { PROMPTS: { SHARED_GLOBAL: true }, LEAF_NOTEBOOK: { USE: true } },
        });
        await Role.collection.insertOne({
          name,
          ...(baseKind === 'null' ? { tenantId: null } : {}),
          permissions: { PROMPTS: { SHARED_GLOBAL: false }, LEAF_NOTEBOOK: { USE: false } },
        });
      }
      const tenantBefore = await Role.collection.find({ tenantId: 'leaf' }).toArray();
      await runAsSystem(() => methods.initializeRoles());
      expect(await Role.collection.find({ tenantId: 'leaf' }).toArray()).toEqual(tenantBefore);
      const base = await runAsSystem(() => methods.getBaseRoleByName(SystemRoles.USER));
      expect(base.tenantId).toBeFalsy();
      await runAsSystem(() =>
        methods.updateBaseAccessPermissions(SystemRoles.USER, {
          LEAF_NOTEBOOK: { USE: true },
        }),
      );
      expect(
        (await Role.collection.findOne({ name: SystemRoles.USER, tenantId: null }))?.permissions
          .LEAF_NOTEBOOK.USE,
      ).toBe(true);
      expect(await Role.collection.find({ tenantId: 'leaf' }).toArray()).toEqual(tenantBefore);
      await runAsSystem(() => methods.initializeRoles());
      expect(await Role.collection.find({ tenantId: 'leaf' }).toArray()).toEqual(tenantBefore);
    },
  );

  it('creates base roles when only tenant roles exist', async () => {
    const methods = createRoleMethods(mongoose, { getCache: mockGetCache });
    await Role.collection.insertOne({ name: SystemRoles.USER, tenantId: 'leaf', permissions: {} });
    const before = await Role.collection.findOne({ name: SystemRoles.USER, tenantId: 'leaf' });
    await runAsSystem(() => methods.initializeRoles());
    expect(await Role.collection.findOne({ name: SystemRoles.USER, tenantId: null })).toBeTruthy();
    expect(await Role.collection.findOne({ name: SystemRoles.USER, tenantId: 'leaf' })).toEqual(
      before,
    );
  });

  it('does not let tenant context call base role methods', async () => {
    const methods = createRoleMethods(mongoose, { getCache: mockGetCache });
    await tenantStorage.run({ tenantId: 'leaf' }, async () => {
      await expect(methods.getBaseRoleByName(SystemRoles.USER)).rejects.toThrow();
      await expect(
        methods.updateBaseAccessPermissions(SystemRoles.USER, { LEAF_NOTEBOOK: { USE: true } }),
      ).rejects.toThrow();
    });
  });
});

describe('initializeRoles', () => {
  beforeEach(async () => {
    await Role.deleteMany({});
  });

  function useRoleCache() {
    const roles = new Map<string, IRole>();
    mockCache.get.mockImplementation(async (key: string) => roles.get(key));
    mockCache.set.mockImplementation(async (key: string, role: IRole) => {
      roles.set(key, role);
    });
    mockCache.delete.mockImplementation(async (key: string) => roles.delete(key));
    return roles;
  }

  const legacyUserPermissions = {
    LEAF_TASKS: { USE: true, READ: true, CREATE: true, UPDATE: false, DELETE: true },
    LEAF_WORK_ORDERS: { USE: true, READ: true, CREATE: true, UPDATE: true, DELETE: false },
    LEAF_TODOS: { USE: true, READ: true, CREATE: true, UPDATE: true, DELETE: false },
    LEAF_NOTEBOOK: { USE: true, READ: true, CREATE: true, UPDATE: true, DELETE: true },
    LEAF_WHATSAPP: { USE: true, READ: true, CREATE: true, UPDATE: true, DELETE: true },
    LEAF_CONTACTS: { USE: true, READ: true, CREATE: true, UPDATE: true, DELETE: false },
    LEAF_VOICE: { USE: true, READ: true, CREATE: true, UPDATE: false, DELETE: false },
  };
  const closedPermissions = {
    USE: false,
    READ: false,
    CREATE: false,
    UPDATE: false,
    DELETE: false,
  };

  it('migrates saved Nextcloud file grants to FileX for every role and removes the old key', async () => {
    useRoleCache();
    await Role.collection.insertOne({
      name: 'filex-custom-role',
      permissions: { NEXTCLOUD_FILES: { USE: true, READ: true, CREATE: false } },
    });
    await Role.collection.insertOne({
      name: 'filex-overlap-role',
      permissions: {
        NEXTCLOUD_FILES: { USE: true, READ: true },
        FILEX_FILES: { USE: false },
      },
    });

    await initializeRoles();

    const migrated = await Role.collection.findOne({ name: 'filex-custom-role' });
    expect(migrated?.permissions.FILEX_FILES).toEqual({ USE: true, READ: true, CREATE: false });
    expect(migrated?.permissions.NEXTCLOUD_FILES).toBeUndefined();
    const overlap = await Role.collection.findOne({ name: 'filex-overlap-role' });
    expect(overlap?.permissions.FILEX_FILES).toEqual({ USE: false });
    expect(overlap?.permissions.NEXTCLOUD_FILES).toBeUndefined();
    await initializeRoles();
    const unchanged = await Role.collection.findOne({ name: 'filex-custom-role' });
    expect(unchanged?.permissions.FILEX_FILES).toEqual({ USE: true, READ: true, CREATE: false });
  });

  it('retains only supported operations for an existing USER whose raw feature blocks are missing', async () => {
    useRoleCache();
    await Role.collection.insertOne({ name: SystemRoles.USER, permissions: {} });
    await getRoleByName(SystemRoles.USER);

    await initializeRoles();

    const user = await getRoleByName(SystemRoles.USER);
    for (const [feature, permissions] of Object.entries(legacyUserPermissions)) {
      expect(user.permissions[feature as PermissionTypes]).toEqual(permissions);
    }
    expect(user.permissions.LEAF_CALENDAR).toEqual(closedPermissions);
    expect(user.permissions.LEAF_EMAIL).toEqual(closedPermissions);
    expect(user).toEqual(await Role.findOne({ name: SystemRoles.USER }).lean().exec());
  });

  it('fills missing USER actions from established defaults while preserving explicit denials', async () => {
    useRoleCache();
    await Role.collection.insertOne({
      name: SystemRoles.USER,
      permissions: {
        LEAF_TASKS: { USE: false, READ: true, CREATE: false },
        LEAF_NOTEBOOK: {},
        LEAF_WHATSAPP: { USE: true, READ: false, UPDATE: true },
        LEAF_VOICE: { USE: false, CREATE: true },
      },
    });

    await initializeRoles();

    const user = await getRoleByName(SystemRoles.USER);
    expect(user.permissions.LEAF_TASKS).toEqual({
      ...legacyUserPermissions.LEAF_TASKS,
      USE: false,
      CREATE: false,
    });
    expect(user.permissions.LEAF_NOTEBOOK).toEqual(legacyUserPermissions.LEAF_NOTEBOOK);
    expect(user.permissions.LEAF_VOICE).toEqual({
      ...legacyUserPermissions.LEAF_VOICE,
      USE: false,
    });
    expect(user.permissions.LEAF_WHATSAPP).toEqual({
      ...legacyUserPermissions.LEAF_WHATSAPP,
      READ: false,
    });
    expect(user.permissions.LEAF_WORK_ORDERS).toEqual(legacyUserPermissions.LEAF_WORK_ORDERS);
  });

  it('does not restore compatibility grants after an administrator explicitly revokes them', async () => {
    useRoleCache();
    await Role.collection.insertOne({ name: SystemRoles.USER, permissions: {} });
    await initializeRoles();
    expect((await getRoleByName(SystemRoles.USER)).permissions.LEAF_NOTEBOOK?.USE).toBe(true);
    await updateAccessPermissions(SystemRoles.USER, {
      LEAF_NOTEBOOK: { USE: false, READ: false, CREATE: false, UPDATE: false, DELETE: false },
      LEAF_TASKS: { READ: false },
      LEAF_VOICE: { USE: false, READ: false, CREATE: false, UPDATE: false, DELETE: false },
    });

    await initializeRoles();
    await initializeRoles();

    const user = await getRoleByName(SystemRoles.USER);
    expect(user.permissions.LEAF_NOTEBOOK).toEqual(closedPermissions);
    expect(user.permissions.LEAF_VOICE).toEqual(closedPermissions);
    expect(user.permissions.LEAF_TASKS).toEqual({
      ...legacyUserPermissions.LEAF_TASKS,
      READ: false,
    });
    expect(user).toEqual(await Role.findOne({ name: SystemRoles.USER }).lean().exec());
  });

  it('uses the matching tenant USER raw document without overriding its explicit denials', async () => {
    useRoleCache();
    await Role.collection.insertOne({ name: SystemRoles.USER, permissions: {} });
    const base = await Role.findOne({ name: SystemRoles.USER }).lean().exec();

    await tenantStorage.run({ tenantId: 'legacy-user-tenant' }, async () => {
      await Role.create({
        name: SystemRoles.USER,
        permissions: { LEAF_NOTEBOOK: { USE: false, READ: true } },
      });
      await getRoleByName(SystemRoles.USER);

      await initializeRoles();

      const user = await getRoleByName(SystemRoles.USER);
      expect(user.permissions.LEAF_NOTEBOOK).toEqual({
        ...legacyUserPermissions.LEAF_NOTEBOOK,
        USE: false,
      });
      expect(user.permissions.LEAF_TASKS).toEqual(legacyUserPermissions.LEAF_TASKS);
      expect(user).toEqual(await Role.findOne({ name: SystemRoles.USER }).lean().exec());
    });

    expect(await Role.findOne({ name: SystemRoles.USER }).lean().exec()).toEqual(base);
  });

  it('seeds new USER roles with the established per-feature LEAF operations', async () => {
    useRoleCache();
    await initializeRoles();
    await initializeRoles();

    const user = await getRoleByName(SystemRoles.USER);
    const expected = {
      [PermissionTypes.LEAF_TASKS]: legacyUserPermissions.LEAF_TASKS,
      [PermissionTypes.LEAF_WORK_ORDERS]: legacyUserPermissions.LEAF_WORK_ORDERS,
      [PermissionTypes.LEAF_TODOS]: legacyUserPermissions.LEAF_TODOS,
      [PermissionTypes.LEAF_NOTEBOOK]: legacyUserPermissions.LEAF_NOTEBOOK,
      [PermissionTypes.LEAF_WHATSAPP]: legacyUserPermissions.LEAF_WHATSAPP,
      [PermissionTypes.LEAF_CONTACTS]: legacyUserPermissions.LEAF_CONTACTS,
      [PermissionTypes.LEAF_VOICE]: legacyUserPermissions.LEAF_VOICE,
      [PermissionTypes.LEAF_CALENDAR]: closedPermissions,
      [PermissionTypes.LEAF_EMAIL]: closedPermissions,
      [PermissionTypes.LEAF_WIKI]: closedPermissions,
      [PermissionTypes.FILEX_FILES]: closedPermissions,
    };
    for (const [feature, permissions] of Object.entries(expected)) {
      expect(user.permissions[feature as PermissionTypes]).toEqual(permissions);
      expect(roleDefaults[SystemRoles.USER].permissions[feature as PermissionTypes]).toEqual(
        permissions,
      );
    }
  });

  it('does not migrate custom roles or their members', async () => {
    await Role.collection.insertOne({ name: 'custom-leaf-role', permissions: {} });
    const before = await Role.findOne({ name: 'custom-leaf-role' }).lean().exec();

    await initializeRoles();

    expect(await Role.findOne({ name: 'custom-leaf-role' }).lean().exec()).toEqual(before);
    expect(await User.countDocuments()).toBe(0);
  });

  it('replaces cached roles missing feature blocks with persisted seeded permissions', async () => {
    useRoleCache();
    await Role.create([
      { name: SystemRoles.ADMIN, permissions: {} },
      { name: SystemRoles.USER, permissions: {} },
    ]);
    for (const name of [SystemRoles.ADMIN, SystemRoles.USER]) {
      expect((await getRoleByName(name)).permissions?.LEAF_TASKS?.USE).toBeUndefined();
    }

    await initializeRoles();

    for (const name of [SystemRoles.ADMIN, SystemRoles.USER]) {
      const stored = await Role.findOne({ name }).lean().exec();
      expect(await getRoleByName(name)).toEqual(stored);
    }
    expect((await getRoleByName(SystemRoles.ADMIN)).permissions.LEAF_TASKS?.USE).toBe(true);
    expect((await getRoleByName(SystemRoles.USER)).permissions.LEAF_TASKS?.USE).toBe(true);
    expect(mockGetCache).toHaveBeenCalledWith(CacheKeys.ROLES);
    expect(mockGetCache).not.toHaveBeenCalledWith(CacheKeys.AUTH_USER_DOC);
  });

  it('replaces stale cached grants without undoing persisted explicit revocations', async () => {
    useRoleCache();
    await Role.create(roleDefaults[SystemRoles.ADMIN]);
    expect((await getRoleByName(SystemRoles.ADMIN)).permissions.LEAF_TASKS?.USE).toBe(true);
    await Role.updateOne(
      { name: SystemRoles.ADMIN },
      { $set: { 'permissions.LEAF_TASKS.USE': false, 'permissions.LEAF_TASKS.READ': false } },
    );

    await initializeRoles();
    await initializeRoles();

    const cached = await getRoleByName(SystemRoles.ADMIN);
    expect(cached.permissions.LEAF_TASKS?.USE).toBe(false);
    expect(cached.permissions.LEAF_TASKS?.READ).toBe(false);
    expect(cached).toEqual(await Role.findOne({ name: SystemRoles.ADMIN }).lean().exec());
  });

  it('refreshes only the active tenant-scoped keys', async () => {
    const roles = useRoleCache();
    await Role.create({ name: SystemRoles.ADMIN, permissions: {} });
    const stale = await getRoleByName(SystemRoles.ADMIN);
    roles.set(SystemRoles.ADMIN, stale);
    roles.set(`${SystemRoles.ADMIN}:other-tenant`, stale);

    await tenantStorage.run({ tenantId: 'role-cache-test' }, async () => {
      roles.set(scopedCacheKey(SystemRoles.ADMIN), stale);
      await initializeRoles();
      expect((await getRoleByName(SystemRoles.ADMIN)).permissions.LEAF_TASKS?.USE).toBe(true);
      expect(mockCache.set).toHaveBeenCalledWith(
        scopedCacheKey(SystemRoles.ADMIN),
        expect.objectContaining({ name: SystemRoles.ADMIN }),
      );
      expect(mockCache.set).toHaveBeenCalledWith(
        scopedCacheKey(SystemRoles.USER),
        expect.objectContaining({ name: SystemRoles.USER }),
      );
    });

    expect(roles.get(`${SystemRoles.ADMIN}:other-tenant`)).toBe(stale);
    expect(roles.get(SystemRoles.ADMIN)).toBe(stale);
  });

  it('seeds roles when no cache is injected', async () => {
    await createRoleMethods(mongoose).initializeRoles();
    expect(await Role.countDocuments()).toBe(2);
    expect(mockGetCache).not.toHaveBeenCalled();
  });

  it('creates a single default USER role when login and startup initialization race', async () => {
    const [role] = await Promise.all([getRoleByName(SystemRoles.USER), initializeRoles()]);

    expect(role.name).toBe(SystemRoles.USER);
    expect(await Role.countDocuments({ name: SystemRoles.USER })).toBe(1);
    expect(await Role.countDocuments({ name: SystemRoles.ADMIN })).toBe(1);
    expect((await getRoleByName(SystemRoles.USER)).permissions).toEqual(
      roleDefaults[SystemRoles.USER].permissions,
    );
  });

  it('continues seeding roles when cache publication fails after persistence', async () => {
    const failure = new Error('role cache write failed');
    mockCache.set.mockRejectedValueOnce(failure);

    await initializeRoles();

    const savedRoles = await Role.find({ name: { $in: [SystemRoles.ADMIN, SystemRoles.USER] } })
      .lean()
      .exec();
    expect(savedRoles).toHaveLength(2);
    expect(
      savedRoles.find(({ name }) => name === SystemRoles.ADMIN)?.permissions.LEAF_TASKS?.USE,
    ).toBe(true);
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.stringContaining('Role database mutation committed, but cache refill failed'),
      failure,
    );
  });

  it('does not modify a role when its cache key cannot be invalidated', async () => {
    const originalPermissions = { PROMPTS: { SHARED_GLOBAL: true } };
    await Role.collection.insertOne({ name: SystemRoles.ADMIN, permissions: originalPermissions });
    const failure = new Error('role cache invalidation failed');
    mockCache.delete.mockRejectedValueOnce(failure);

    await expect(initializeRoles()).rejects.toBe(failure);

    const stored = await Role.collection.findOne({ name: SystemRoles.ADMIN });
    expect(stored?.permissions).toEqual(originalPermissions);
    expect(await Role.findOne({ name: SystemRoles.USER }).lean().exec()).toBeNull();
    expect(mockCache.set).not.toHaveBeenCalled();
  });

  it('should create default roles if they do not exist', async () => {
    await initializeRoles();

    const adminRole = await getRoleByName(SystemRoles.ADMIN);
    const userRole = await getRoleByName(SystemRoles.USER);

    expect(adminRole).toBeTruthy();
    expect(userRole).toBeTruthy();

    // Check if all permission types exist in the permissions field
    Object.values(PermissionTypes).forEach((permType) => {
      expect(adminRole.permissions[permType]).toBeDefined();
      expect(userRole.permissions[permType]).toBeDefined();
    });

    // Example: Check default values for ADMIN role
    expect(adminRole.permissions[PermissionTypes.PROMPTS]?.SHARE).toBe(true);
    expect(adminRole.permissions[PermissionTypes.BOOKMARKS]?.USE).toBe(true);
    expect(adminRole.permissions[PermissionTypes.AGENTS]?.CREATE).toBe(true);
  });

  it('should not modify existing permissions for existing roles', async () => {
    const customUserRole = {
      name: SystemRoles.USER,
      permissions: {
        [PermissionTypes.PROMPTS]: {
          [Permissions.USE]: false,
          [Permissions.CREATE]: true,
          [Permissions.SHARE]: true,
          [Permissions.SHARE_PUBLIC]: false,
        },
        [PermissionTypes.BOOKMARKS]: { [Permissions.USE]: false },
      },
    };

    await new Role(customUserRole).save();
    await initializeRoles();

    const userRole = await getRoleByName(SystemRoles.USER);
    expect(userRole.permissions[PermissionTypes.PROMPTS]).toEqual(
      customUserRole.permissions[PermissionTypes.PROMPTS],
    );
    expect(userRole.permissions[PermissionTypes.BOOKMARKS]).toEqual(
      customUserRole.permissions[PermissionTypes.BOOKMARKS],
    );
    expect(userRole.permissions[PermissionTypes.AGENTS]).toBeDefined();
  });

  it('should add new permission types to existing roles', async () => {
    const partialUserRole = {
      name: SystemRoles.USER,
      permissions: {
        [PermissionTypes.PROMPTS]:
          roleDefaults[SystemRoles.USER].permissions[PermissionTypes.PROMPTS],
        [PermissionTypes.BOOKMARKS]:
          roleDefaults[SystemRoles.USER].permissions[PermissionTypes.BOOKMARKS],
      },
    };

    await new Role(partialUserRole).save();
    await initializeRoles();

    const userRole = await getRoleByName(SystemRoles.USER);
    expect(userRole.permissions[PermissionTypes.AGENTS]).toBeDefined();
    expect(userRole.permissions[PermissionTypes.AGENTS]?.CREATE).toBeDefined();
    expect(userRole.permissions[PermissionTypes.AGENTS]?.USE).toBeDefined();
    expect(userRole.permissions[PermissionTypes.AGENTS]?.SHARE).toBeDefined();
    expect(userRole.permissions[PermissionTypes.LEAF_MATTER]).toEqual(
      roleDefaults[SystemRoles.USER].permissions[PermissionTypes.LEAF_MATTER],
    );
  });

  it('should handle multiple runs without duplicating or modifying data', async () => {
    await initializeRoles();
    await initializeRoles();

    const adminRoles = await Role.find({ name: SystemRoles.ADMIN });
    const userRoles = await Role.find({ name: SystemRoles.USER });

    expect(adminRoles).toHaveLength(1);
    expect(userRoles).toHaveLength(1);

    const adminPerms = adminRoles[0].toObject().permissions as RolePermissions;
    const userPerms = userRoles[0].toObject().permissions as RolePermissions;
    Object.values(PermissionTypes).forEach((permType) => {
      expect(adminPerms[permType]).toBeDefined();
      expect(userPerms[permType]).toBeDefined();
    });
  });

  it('should update roles with missing permission types from roleDefaults', async () => {
    const partialAdminRole = {
      name: SystemRoles.ADMIN,
      permissions: {
        [PermissionTypes.PROMPTS]: {
          [Permissions.USE]: false,
          [Permissions.CREATE]: false,
          [Permissions.SHARE]: false,
          [Permissions.SHARE_PUBLIC]: false,
        },
        [PermissionTypes.BOOKMARKS]:
          roleDefaults[SystemRoles.ADMIN].permissions[PermissionTypes.BOOKMARKS],
      },
    };

    await new Role(partialAdminRole).save();
    await initializeRoles();

    const adminRole = await getRoleByName(SystemRoles.ADMIN);
    expect(adminRole.permissions[PermissionTypes.PROMPTS]).toEqual(
      partialAdminRole.permissions[PermissionTypes.PROMPTS],
    );
    expect(adminRole.permissions[PermissionTypes.AGENTS]).toBeDefined();
    expect(adminRole.permissions[PermissionTypes.AGENTS]?.CREATE).toBeDefined();
    expect(adminRole.permissions[PermissionTypes.AGENTS]?.USE).toBeDefined();
    expect(adminRole.permissions[PermissionTypes.AGENTS]?.SHARE).toBeDefined();
  });

  it('should include MULTI_CONVO permissions when creating default roles', async () => {
    await initializeRoles();

    const adminRole = await getRoleByName(SystemRoles.ADMIN);
    const userRole = await getRoleByName(SystemRoles.USER);

    expect(adminRole.permissions[PermissionTypes.MULTI_CONVO]).toBeDefined();
    expect(userRole.permissions[PermissionTypes.MULTI_CONVO]).toBeDefined();
    expect(adminRole.permissions[PermissionTypes.MULTI_CONVO]?.USE).toBe(
      roleDefaults[SystemRoles.ADMIN].permissions[PermissionTypes.MULTI_CONVO].USE,
    );
    expect(userRole.permissions[PermissionTypes.MULTI_CONVO]?.USE).toBe(
      roleDefaults[SystemRoles.USER].permissions[PermissionTypes.MULTI_CONVO].USE,
    );
  });

  it('should add MULTI_CONVO permissions to existing roles without them', async () => {
    const partialUserRole = {
      name: SystemRoles.USER,
      permissions: {
        [PermissionTypes.PROMPTS]:
          roleDefaults[SystemRoles.USER].permissions[PermissionTypes.PROMPTS],
        [PermissionTypes.BOOKMARKS]:
          roleDefaults[SystemRoles.USER].permissions[PermissionTypes.BOOKMARKS],
      },
    };

    await new Role(partialUserRole).save();
    await initializeRoles();

    const userRole = await getRoleByName(SystemRoles.USER);
    expect(userRole.permissions[PermissionTypes.MULTI_CONVO]).toBeDefined();
    expect(userRole.permissions[PermissionTypes.MULTI_CONVO]?.USE).toBeDefined();
  });
});

describe('initializeRoles - SHARE permission preservation', () => {
  beforeEach(async () => {
    await Role.deleteMany({});
  });

  it('preserves a fully-populated USER AGENTS block (SHARE stays true)', async () => {
    await new Role({
      name: SystemRoles.USER,
      permissions: {
        [PermissionTypes.AGENTS]: {
          [Permissions.USE]: true,
          [Permissions.CREATE]: true,
          [Permissions.SHARE]: true,
          [Permissions.SHARE_PUBLIC]: false,
        },
      },
    }).save();

    await initializeRoles();

    const userRole = await getRoleByName(SystemRoles.USER);
    expect(userRole.permissions[PermissionTypes.AGENTS]?.SHARE).toBe(true);
    expect(userRole.permissions[PermissionTypes.AGENTS]?.SHARE_PUBLIC).toBe(false);
    expect(userRole.permissions[PermissionTypes.AGENTS]?.USE).toBe(true);
    expect(userRole.permissions[PermissionTypes.AGENTS]?.CREATE).toBe(true);
  });

  it('fills missing fields without clobbering a present SHARE:true on USER AGENTS', async () => {
    await new Role({
      name: SystemRoles.USER,
      permissions: {
        [PermissionTypes.AGENTS]: {
          [Permissions.SHARE]: true,
        },
      },
    }).save();

    await initializeRoles();

    const userRole = await getRoleByName(SystemRoles.USER);
    // Present field preserved.
    expect(userRole.permissions[PermissionTypes.AGENTS]?.SHARE).toBe(true);
    // Genuinely-missing fields filled from the USER default.
    expect(userRole.permissions[PermissionTypes.AGENTS]?.USE).toBe(true);
    expect(userRole.permissions[PermissionTypes.AGENTS]?.CREATE).toBe(true);
    expect(userRole.permissions[PermissionTypes.AGENTS]?.SHARE_PUBLIC).toBe(false);
  });

  it('leaves an all-true ADMIN AGENTS block unchanged', async () => {
    await new Role({
      name: SystemRoles.ADMIN,
      permissions: {
        [PermissionTypes.AGENTS]: {
          [Permissions.USE]: true,
          [Permissions.CREATE]: true,
          [Permissions.SHARE]: true,
          [Permissions.SHARE_PUBLIC]: true,
        },
      },
    }).save();

    await initializeRoles();

    const adminRole = await getRoleByName(SystemRoles.ADMIN);
    expect(adminRole.permissions[PermissionTypes.AGENTS]).toEqual({
      USE: true,
      CREATE: true,
      SHARE: true,
      SHARE_PUBLIC: true,
    });
  });

  it('documents that hardening alone does not rescue a stripped (empty) block', async () => {
    // An empty block carries no SHARED_GLOBAL to migrate, so the per-field merge fills USER defaults (SHARE:false).
    await new Role({
      name: SystemRoles.USER,
      permissions: {
        [PermissionTypes.AGENTS]: {},
      },
    }).save();

    await initializeRoles();

    const userRole = await getRoleByName(SystemRoles.USER);
    expect(userRole.permissions[PermissionTypes.AGENTS]?.SHARE).toBe(false);
    expect(userRole.permissions[PermissionTypes.AGENTS]?.USE).toBe(true);
    expect(userRole.permissions[PermissionTypes.AGENTS]?.CREATE).toBe(true);
    expect(userRole.permissions[PermissionTypes.AGENTS]?.SHARE_PUBLIC).toBe(false);
  });

  it('migrates AGENTS.SHARED_GLOBAL:true to SHARE:true and removes SHARED_GLOBAL', async () => {
    // Raw insert keeps the off-schema SHARED_GLOBAL field that strict mode would strip.
    await Role.collection.insertOne({
      name: SystemRoles.USER,
      permissions: { AGENTS: { SHARED_GLOBAL: true } },
    });

    await initializeRoles();

    const doc = await Role.collection.findOne({ name: SystemRoles.USER });
    expect(doc?.permissions.AGENTS.SHARE).toBe(true);
    expect(doc?.permissions.AGENTS.SHARED_GLOBAL).toBeUndefined();
    // Migration maps SHARED_GLOBAL to SHARE only, never SHARE_PUBLIC.
    expect(doc?.permissions.AGENTS.SHARE_PUBLIC).toBe(false);
  });

  it('migrates AGENTS.SHARED_GLOBAL:false to SHARE:false and removes SHARED_GLOBAL', async () => {
    await Role.collection.insertOne({
      name: SystemRoles.USER,
      permissions: { AGENTS: { SHARED_GLOBAL: false } },
    });

    await initializeRoles();

    const doc = await Role.collection.findOne({ name: SystemRoles.USER });
    expect(doc?.permissions.AGENTS.SHARE).toBe(false);
    expect(doc?.permissions.AGENTS.SHARED_GLOBAL).toBeUndefined();
  });

  it('preserves an existing SHARE:false when SHARED_GLOBAL:true is also present', async () => {
    await Role.collection.insertOne({
      name: SystemRoles.USER,
      permissions: { AGENTS: { SHARE: false, SHARED_GLOBAL: true } },
    });

    await initializeRoles();

    const doc = await Role.collection.findOne({ name: SystemRoles.USER });
    expect(doc?.permissions.AGENTS.SHARE).toBe(false);
    expect(doc?.permissions.AGENTS.SHARED_GLOBAL).toBeUndefined();
  });

  it('migrates PROMPTS.SHARED_GLOBAL:true to PROMPTS.SHARE:true', async () => {
    await Role.collection.insertOne({
      name: SystemRoles.USER,
      permissions: { PROMPTS: { SHARED_GLOBAL: true } },
    });

    await initializeRoles();

    const doc = await Role.collection.findOne({ name: SystemRoles.USER });
    expect(doc?.permissions.PROMPTS.SHARE).toBe(true);
    expect(doc?.permissions.PROMPTS.SHARED_GLOBAL).toBeUndefined();
  });

  it('is a no-op on a clean DB with no legacy SHARED_GLOBAL', async () => {
    await initializeRoles();

    const userDoc = await Role.collection.findOne({ name: SystemRoles.USER });
    const adminDoc = await Role.collection.findOne({ name: SystemRoles.ADMIN });
    expect('SHARED_GLOBAL' in (userDoc?.permissions.AGENTS ?? {})).toBe(false);
    expect('SHARED_GLOBAL' in (userDoc?.permissions.PROMPTS ?? {})).toBe(false);
    expect('SHARED_GLOBAL' in (adminDoc?.permissions.AGENTS ?? {})).toBe(false);
    expect('SHARED_GLOBAL' in (adminDoc?.permissions.PROMPTS ?? {})).toBe(false);
  });

  it('keeps the migrated SHARE:true across a second initializeRoles run', async () => {
    await Role.collection.insertOne({
      name: SystemRoles.USER,
      permissions: { AGENTS: { SHARED_GLOBAL: true } },
    });

    await initializeRoles();
    await initializeRoles();

    const doc = await Role.collection.findOne({ name: SystemRoles.USER });
    expect(doc?.permissions.AGENTS.SHARE).toBe(true);
    expect(doc?.permissions.AGENTS.SHARED_GLOBAL).toBeUndefined();
  });
});

describe('migrateRoleSchema', () => {
  it('moves legacy top-level permission blocks into permissions and removes the old fields', async () => {
    await Role.collection.insertOne({
      name: 'legacy-role',
      permissions: { [PermissionTypes.PROMPTS]: { USE: false } },
      [PermissionTypes.PROMPTS]: { USE: true, CREATE: true },
    } as never);

    await expect(migrateRoleSchema('legacy-role')).resolves.toBe(1);

    const migrated = await Role.collection.findOne({ name: 'legacy-role' });
    expect(migrated?.permissions?.[PermissionTypes.PROMPTS]).toEqual({
      USE: true,
      CREATE: true,
    });
    expect(migrated).not.toHaveProperty(PermissionTypes.PROMPTS);
  });

  it('re-reads permissions after acquiring the cross-process role lock', async () => {
    const legacyRole = await Role.collection.insertOne({
      name: 'legacy-role-race',
      permissions: { [PermissionTypes.PROMPTS]: { USE: false } },
      [PermissionTypes.PROMPTS]: { CREATE: true },
    } as never);
    const lockableCache = mockCache as typeof mockCache & {
      crossProcess?: boolean;
      lockWaitMs?: number;
      lockTtlMs?: number;
      acquireLock?: (key: string) => Promise<string | null>;
      renewLock?: (key: string, token: string) => Promise<boolean>;
      releaseLock?: (key: string, token: string) => Promise<unknown>;
    };
    lockableCache.crossProcess = true;
    lockableCache.lockWaitMs = 1000;
    lockableCache.lockTtlMs = 30000;
    lockableCache.acquireLock = jest.fn(async () => {
      await Role.collection.updateOne(
        { _id: legacyRole.insertedId },
        { $set: { [`permissions.${PermissionTypes.PROMPTS}.USE`]: true } },
      );
      return 'role-lock-token';
    });
    lockableCache.renewLock = jest.fn().mockResolvedValue(true);
    lockableCache.releaseLock = jest.fn().mockResolvedValue(undefined);

    try {
      await expect(migrateRoleSchema('legacy-role-race')).resolves.toBe(1);
    } finally {
      delete lockableCache.crossProcess;
      delete lockableCache.lockWaitMs;
      delete lockableCache.lockTtlMs;
      delete lockableCache.acquireLock;
      delete lockableCache.renewLock;
      delete lockableCache.releaseLock;
    }

    const migrated = await Role.collection.findOne({ _id: legacyRole.insertedId });
    expect(migrated?.permissions?.[PermissionTypes.PROMPTS]).toEqual({
      USE: true,
      CREATE: true,
    });
    expect(migrated).not.toHaveProperty(PermissionTypes.PROMPTS);
  });

  it('fails the migration result when a role could not be migrated', async () => {
    await Role.collection.insertOne({
      name: 'legacy-role-lock-failure',
      permissions: { [PermissionTypes.PROMPTS]: { USE: false } },
      [PermissionTypes.PROMPTS]: { CREATE: true },
    } as never);
    const lockableCache = mockCache as typeof mockCache & {
      crossProcess?: boolean;
      lockWaitMs?: number;
      acquireLock?: (key: string) => Promise<string | null>;
      renewLock?: (key: string, token: string) => Promise<boolean>;
      releaseLock?: (key: string, token: string) => Promise<unknown>;
    };
    lockableCache.crossProcess = true;
    lockableCache.lockWaitMs = 0;
    lockableCache.acquireLock = jest.fn().mockRejectedValue(new Error('synthetic lock failure'));
    lockableCache.renewLock = jest.fn().mockResolvedValue(true);
    lockableCache.releaseLock = jest.fn().mockResolvedValue(undefined);

    try {
      await expect(migrateRoleSchema('legacy-role-lock-failure')).rejects.toMatchObject({
        code: 'ROLE_SCHEMA_MIGRATION_FAILED',
        migratedCount: 0,
        failedRoleNames: ['legacy-role-lock-failure'],
      });
    } finally {
      delete lockableCache.crossProcess;
      delete lockableCache.lockWaitMs;
      delete lockableCache.acquireLock;
      delete lockableCache.renewLock;
      delete lockableCache.releaseLock;
    }
  });

  it('renews the cross-process lock during a slow role cache publication', async () => {
    await Role.create({ name: 'long-role-update', description: 'Before' });
    const lockableCache = mockCache as typeof mockCache & {
      crossProcess?: boolean;
      lockTtlMs?: number;
      acquireLock?: (key: string) => Promise<string | null>;
      renewLock?: (key: string, token: string) => Promise<boolean>;
      releaseLock?: (key: string, token: string) => Promise<unknown>;
    };
    lockableCache.crossProcess = true;
    lockableCache.lockTtlMs = 30;
    lockableCache.acquireLock = jest.fn().mockResolvedValue('role-lock-token');
    lockableCache.renewLock = jest.fn().mockResolvedValue(true);
    lockableCache.releaseLock = jest.fn().mockResolvedValue(undefined);
    mockCache.set.mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => resolve(true), 80)),
    );

    try {
      await updateRoleByName('long-role-update', { description: 'After' });
      expect((lockableCache.renewLock as jest.Mock).mock.calls.length).toBeGreaterThan(1);
    } finally {
      delete lockableCache.crossProcess;
      delete lockableCache.lockTtlMs;
      delete lockableCache.acquireLock;
      delete lockableCache.renewLock;
      delete lockableCache.releaseLock;
    }
  });

  it('does not write when lease renewal confirms the process no longer owns the lock', async () => {
    await Role.create({ name: 'lost-role-lock', description: 'Before' });
    const lockableCache = mockCache as typeof mockCache & {
      crossProcess?: boolean;
      lockTtlMs?: number;
      acquireLock?: (key: string) => Promise<string | null>;
      renewLock?: (key: string, token: string) => Promise<boolean>;
      releaseLock?: (key: string, token: string) => Promise<unknown>;
    };
    lockableCache.crossProcess = true;
    lockableCache.lockTtlMs = 30000;
    lockableCache.acquireLock = jest.fn().mockResolvedValue('expired-token');
    lockableCache.renewLock = jest.fn().mockResolvedValue(false);
    lockableCache.releaseLock = jest.fn().mockResolvedValue(undefined);

    try {
      await expect(
        updateRoleByName('lost-role-lock', { description: 'Should not persist' }),
      ).rejects.toThrow('Role cache lock ownership was lost');
    } finally {
      delete lockableCache.crossProcess;
      delete lockableCache.lockTtlMs;
      delete lockableCache.acquireLock;
      delete lockableCache.renewLock;
      delete lockableCache.releaseLock;
    }

    const unchanged = await Role.findOne({ name: 'lost-role-lock' }).lean().exec();
    expect(unchanged?.description).toBe('Before');
  });

  it('evicts a role cache fill when the distributed lease is lost during publication', async () =>
    runAsSystem(async () => {
      await Role.create({ name: 'lost-cache-fill', description: 'Authoritative' });
      const lockableCache = mockCache as typeof mockCache & {
        crossProcess?: boolean;
        lockTtlMs?: number;
        acquireLock?: (key: string) => Promise<string | null>;
        renewLock?: (key: string, token: string) => Promise<boolean>;
        releaseLock?: (key: string, token: string) => Promise<unknown>;
      };
      lockableCache.crossProcess = true;
      lockableCache.lockTtlMs = 30000;
      lockableCache.acquireLock = jest.fn().mockResolvedValue('expired-token');
      lockableCache.renewLock = jest.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      lockableCache.releaseLock = jest.fn().mockResolvedValue(undefined);

      try {
        const role = await getRoleByName('lost-cache-fill');
        expect(role.description).toBe('Authoritative');
        expect(mockCache.set).toHaveBeenCalledWith('lost-cache-fill', expect.anything());
        expect(mockCache.delete).toHaveBeenCalledWith('lost-cache-fill');
      } finally {
        delete lockableCache.crossProcess;
        delete lockableCache.lockTtlMs;
        delete lockableCache.acquireLock;
        delete lockableCache.renewLock;
        delete lockableCache.releaseLock;
      }
    }));

  it('reports an uncertain committed mutation when lock ownership is lost after the database write', async () => {
    await Role.create({ name: 'lost-after-write', description: 'Before' });
    const lockableCache = mockCache as typeof mockCache & {
      crossProcess?: boolean;
      lockTtlMs?: number;
      acquireLock?: (key: string) => Promise<string | null>;
      renewLock?: (key: string, token: string) => Promise<boolean>;
      releaseLock?: (key: string, token: string) => Promise<unknown>;
    };
    lockableCache.crossProcess = true;
    lockableCache.lockTtlMs = 30000;
    lockableCache.acquireLock = jest.fn().mockResolvedValue('role-lock-token');
    lockableCache.renewLock = jest
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    lockableCache.releaseLock = jest.fn().mockResolvedValue(undefined);

    try {
      await expect(
        updateRoleByName('lost-after-write', { description: 'After' }),
      ).rejects.toMatchObject({
        code: 'ROLE_CACHE_MUTATION_STATE_UNCERTAIN',
        mutationMayHaveCommitted: true,
      });
    } finally {
      delete lockableCache.crossProcess;
      delete lockableCache.lockTtlMs;
      delete lockableCache.acquireLock;
      delete lockableCache.renewLock;
      delete lockableCache.releaseLock;
    }

    expect((await Role.findOne({ name: 'lost-after-write' }).lean().exec())?.description).toBe(
      'After',
    );
    expect(mockCache.delete).toHaveBeenCalledWith('lost-after-write');
  });
});

describe('createRoleByName', () => {
  it('creates a custom role and caches it', async () => {
    const role = await createRoleByName({ name: 'editor', description: 'Can edit' });

    expect(role.name).toBe('editor');
    expect(role.description).toBe('Can edit');
    expect(mockCache.set).toHaveBeenCalledWith(
      'editor',
      expect.objectContaining({ name: 'editor' }),
    );

    const persisted = await Role.findOne({ name: 'editor' }).lean();
    expect(persisted).toBeTruthy();
  });

  it('trims whitespace from role name', async () => {
    const role = await createRoleByName({ name: '  editor  ' });

    expect(role.name).toBe('editor');
  });

  it('throws when name is empty', async () => {
    await expect(createRoleByName({ name: '' })).rejects.toThrow('Role name is required');
  });

  it('throws when name is whitespace-only', async () => {
    await expect(createRoleByName({ name: '   ' })).rejects.toThrow('Role name is required');
  });

  it('throws when name is undefined', async () => {
    await expect(createRoleByName({})).rejects.toThrow('Role name is required');
  });

  it('throws for reserved system role names', async () => {
    await expect(createRoleByName({ name: SystemRoles.ADMIN })).rejects.toThrow(
      /reserved system name/,
    );
    await expect(createRoleByName({ name: SystemRoles.USER })).rejects.toThrow(
      /reserved system name/,
    );
  });

  it('throws when role already exists', async () => {
    await createRoleByName({ name: 'editor' });

    await expect(createRoleByName({ name: 'editor' })).rejects.toThrow(/already exists/);
  });
});

describe('deleteRoleByName', () => {
  it('deletes a custom role and reassigns users to USER', async () => {
    await createRoleByName({ name: 'editor' });
    await User.create([
      { name: 'Alice', email: 'alice@test.com', role: 'editor', username: 'alice' },
      { name: 'Bob', email: 'bob@test.com', role: 'editor', username: 'bob' },
      { name: 'Carol', email: 'carol@test.com', role: SystemRoles.USER, username: 'carol' },
    ]);

    const deleted = await deleteRoleByName('editor');

    expect(deleted).toBeTruthy();
    expect(deleted!.name).toBe('editor');

    const alice = await User.findOne({ email: 'alice@test.com' }).lean();
    const bob = await User.findOne({ email: 'bob@test.com' }).lean();
    const carol = await User.findOne({ email: 'carol@test.com' }).lean();
    expect(alice!.role).toBe(SystemRoles.USER);
    expect(bob!.role).toBe(SystemRoles.USER);
    expect(carol!.role).toBe(SystemRoles.USER);
  });

  it('assigns the default role only while a user still has no role', async () => {
    await initializeRoles();
    const userId = new mongoose.Types.ObjectId();
    await User.collection.insertOne({
      _id: userId,
      name: 'Legacy user',
      email: 'legacy-user@example.com',
      username: 'legacy-user',
      role: null,
    });

    await updateUsersRoleByIds([userId.toString()], SystemRoles.USER, {
      expectedCurrentRole: null,
    });

    expect((await User.findById(userId).lean())?.role).toBe(SystemRoles.USER);
  });

  it('does not replace a role assigned before default-role repair', async () => {
    await initializeRoles();
    await createRoleByName({ name: 'editor' });
    const userId = new mongoose.Types.ObjectId();
    await User.collection.insertOne({
      _id: userId,
      name: 'Concurrently assigned user',
      email: 'concurrent-role@example.com',
      username: 'concurrent-role',
      role: 'editor',
    });

    await expect(
      updateUsersRoleByIds([userId.toString()], SystemRoles.USER, { expectedCurrentRole: null }),
    ).rejects.toMatchObject({ name: 'RoleConflictError' });
    expect((await User.findById(userId).lean())?.role).toBe('editor');
  });

  it('reports committed deletion when post-delete role-cache invalidation fails', async () => {
    process.env.AUTH_USER_CACHE_MODE = 'on';
    await createRoleByName({ name: 'editor' });
    const member = await User.create({
      name: 'Alice',
      email: 'alice@test.com',
      role: 'editor',
      username: 'alice',
    });
    const memberIndexKey = `${AUTH_USER_DOC_BY_ID_PREFIX}:${member._id.toString()}`;
    mockCache.get.mockImplementation(async (key: string) =>
      key === memberIndexKey ? ['auth-cache-alice'] : undefined,
    );
    mockCache.delete.mockClear();
    let roleCacheEvictions = 0;
    mockCache.delete.mockImplementation(async (key: string) => {
      if (key === 'editor' && roleCacheEvictions++ === 1) {
        throw new Error('post-delete cache eviction failed');
      }
      return true;
    });

    await expect(deleteRoleByName('editor')).rejects.toMatchObject({
      code: 'ROLE_CACHE_MUTATION_STATE_UNCERTAIN',
      mutationMayHaveCommitted: true,
    });
    expect(await Role.exists({ name: 'editor' })).toBeNull();
    expect((await User.findById(member._id).lean())?.role).toBe(SystemRoles.USER);
    expect(mockCache.delete).toHaveBeenCalledWith('auth-cache-alice');
    expect(mockCache.delete).toHaveBeenCalledWith(memberIndexKey);

    await expect(deleteRoleByName('editor')).resolves.toBeNull();
    expect(roleCacheEvictions).toBeGreaterThanOrEqual(3);
  });

  it('leaves a role recreated under the same name when the expected id no longer matches', async () => {
    const original = await createRoleByName({ name: 'editor' });
    await Role.deleteOne({ name: 'editor' });
    await createRoleByName({ name: 'editor' });
    await User.create({ name: 'Dana', email: 'dana@test.com', role: 'editor', username: 'dana' });

    const result = await deleteRoleByName('editor', { id: String(original._id) });

    expect(result).toBeNull();
    expect(await Role.exists({ name: 'editor' })).toBeTruthy();
    const dana = await User.findOne({ email: 'dana@test.com' }).lean();
    expect(dana!.role).toBe('editor');
  });

  it('deletes the role when the expected id matches', async () => {
    const created = await createRoleByName({ name: 'editor' });

    const result = await deleteRoleByName('editor', { id: String(created._id) });

    expect(result?.name).toBe('editor');
    expect(await Role.exists({ name: 'editor' })).toBeNull();
  });

  it('returns null when role does not exist', async () => {
    const result = await deleteRoleByName('nonexistent');
    expect(result).toBeNull();
  });

  it('does not delete a replacement role with the same name when the expected identity changed', async () => {
    const original = await createRoleByName({ name: 'editor' });
    await Role.deleteOne({ _id: original._id });
    const replacement = await createRoleByName({ name: 'editor' });

    const deleted = await deleteRoleByName('editor', original._id);

    expect(deleted).toBeNull();
    expect(await Role.findById(replacement._id).lean()).not.toBeNull();
  });

  it('rolls back role, config, ACL, grants, membership, and prior audit rows when grant audit fails', async () => {
    await Promise.all([
      mongoose.models.Config.deleteMany({}),
      mongoose.models.AclEntry.deleteMany({}),
      mongoose.models.SystemGrant.deleteMany({}),
      mongoose.models.AuditLog.collection.deleteMany({}),
    ]);
    const role = await createRoleByName({ name: 'editor' });
    const user = await User.create({
      name: 'Alice',
      email: 'alice@test.com',
      role: 'editor',
      username: 'alice',
    });
    const configMethods = createConfigMethods(mongoose);
    const aclMethods = createAclEntryMethods(mongoose);
    const grantMethods = createSystemGrantMethods(mongoose);
    const auditMethods = createAuditLogMethods(mongoose);
    await configMethods.upsertConfig(
      PrincipalType.ROLE,
      'editor',
      PrincipalModel.ROLE,
      { interface: { modelSelect: false } },
      10,
    );
    await (mongoose.models.AclEntry as mongoose.Model<Record<string, unknown>>).create({
      principalType: PrincipalType.ROLE,
      principalId: 'editor',
      principalModel: PrincipalModel.ROLE,
      resourceType: ResourceType.AGENT,
      resourceId: new mongoose.Types.ObjectId(),
      permBits: PermissionBits.VIEW,
    });
    await grantMethods.grantCapability({
      principalType: PrincipalType.ROLE,
      principalId: 'editor',
      capability: SystemCapabilities.READ_USERS,
      tenantId: 'tenant-1',
      grantedBy: user._id,
    });
    await grantMethods.grantCapability({
      principalType: PrincipalType.ROLE,
      principalId: 'editor',
      capability: SystemCapabilities.READ_ROLES,
      tenantId: 'tenant-1',
      grantedBy: user._id,
    });
    await auditMethods.prepareAuditLogIndexes();

    const writeAuditEntry = auditMethods.recordAuditEntry;
    let auditCalls = 0;
    const failure = new Error('second grant audit write failed');
    const recordAuditEntry: typeof auditMethods.recordAuditEntry = async (input, options) => {
      auditCalls += 1;
      if (auditCalls === 2) {
        throw failure;
      }
      return writeAuditEntry(input, options);
    };

    await expect(
      deleteRoleByName('editor', role._id, {
        prepare: auditMethods.prepareAuditLogIndexes,
        cascade: async (session) => {
          await configMethods.deleteConfig(PrincipalType.ROLE, 'editor', session);
          await aclMethods.deleteAclEntries(
            { principalType: PrincipalType.ROLE, principalId: 'editor' },
            { session },
          );
          const grants = await grantMethods.deleteGrantsForPrincipal(PrincipalType.ROLE, 'editor', {
            session,
          });
          for (const grant of grants) {
            await recordAuditEntry(
              {
                action: 'grant.removed',
                actor: { type: 'user', id: user._id, name: 'Alice' },
                target: { type: 'role', id: 'editor', name: 'editor' },
                metadata: { capability: grant.capability },
                tenantId: grant.tenantId,
              },
              { failClosed: true, session },
            );
          }
        },
      }),
    ).rejects.toMatchObject({
      code: 'ROLE_DELETION_TRANSACTION_ABORTED',
      cause: failure,
    });

    expect(await Role.findById(role._id).lean()).not.toBeNull();
    expect((await User.findById(user._id).lean())?.role).toBe('editor');
    expect(
      await mongoose.models.Config.countDocuments({
        principalType: PrincipalType.ROLE,
        principalId: 'editor',
      }),
    ).toBe(1);
    expect(
      await mongoose.models.AclEntry.countDocuments({
        principalType: PrincipalType.ROLE,
        principalId: 'editor',
      }),
    ).toBe(1);
    expect(
      await mongoose.models.SystemGrant.countDocuments({
        principalType: PrincipalType.ROLE,
        principalId: 'editor',
      }),
    ).toBe(2);
    expect(await mongoose.models.AuditLog.countDocuments({ action: 'grant.removed' })).toBe(0);
  });

  it('serializes concurrent same-name recreation and stale deletion cannot touch replacement data', async () => {
    await Promise.all([
      mongoose.models.Config.deleteMany({}),
      mongoose.models.AclEntry.deleteMany({}),
      mongoose.models.SystemGrant.deleteMany({}),
      mongoose.models.AuditLog.collection.deleteMany({}),
    ]);
    const original = await createRoleByName({ name: 'editor' });
    let releaseCascade!: () => void;
    let signalCascadeStarted!: () => void;
    const cascadeGate = new Promise<void>((resolve) => {
      releaseCascade = resolve;
    });
    const cascadeStarted = new Promise<void>((resolve) => {
      signalCascadeStarted = resolve;
    });
    const deletion = deleteRoleByName('editor', original._id, {
      cascade: async () => {
        signalCascadeStarted();
        await cascadeGate;
      },
    });
    await cascadeStarted;

    let replacementCreated = false;
    const replacementPromise = createRoleByName({ name: 'editor' }).then((replacement) => {
      replacementCreated = true;
      return replacement;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(replacementCreated).toBe(false);

    releaseCascade();
    await deletion;
    const replacement = await replacementPromise;

    const configMethods = createConfigMethods(mongoose);
    const grantMethods = createSystemGrantMethods(mongoose);
    const acl = mongoose.models.AclEntry as mongoose.Model<Record<string, unknown>>;
    await configMethods.upsertConfig(
      PrincipalType.ROLE,
      'editor',
      PrincipalModel.ROLE,
      { interface: { modelSelect: true } },
      10,
    );
    await acl.create({
      principalType: PrincipalType.ROLE,
      principalId: 'editor',
      principalModel: PrincipalModel.ROLE,
      resourceType: ResourceType.AGENT,
      resourceId: new mongoose.Types.ObjectId(),
      permBits: PermissionBits.VIEW,
    });
    await grantMethods.grantCapability({
      principalType: PrincipalType.ROLE,
      principalId: 'editor',
      capability: SystemCapabilities.READ_USERS,
    });

    const staleCascade = jest.fn();
    await expect(
      deleteRoleByName('editor', original._id, { cascade: staleCascade }),
    ).resolves.toBeNull();
    expect(staleCascade).not.toHaveBeenCalled();
    expect(await Role.findById(replacement._id).lean()).not.toBeNull();
    expect(
      await mongoose.models.Config.countDocuments({
        principalType: PrincipalType.ROLE,
        principalId: 'editor',
      }),
    ).toBe(1);
    expect(
      await mongoose.models.AclEntry.countDocuments({
        principalType: PrincipalType.ROLE,
        principalId: 'editor',
      }),
    ).toBe(1);
    expect(
      await mongoose.models.SystemGrant.countDocuments({
        principalType: PrincipalType.ROLE,
        principalId: 'editor',
      }),
    ).toBe(1);
  });

  it('rolls back role deletion and member reassignment when the member write fails', async () => {
    await createRoleByName({ name: 'editor' });
    const user = await User.create({
      name: 'Alice',
      email: 'alice@test.com',
      role: 'editor',
      username: 'alice',
    });
    const failure = new Error('member assignment failed');
    const updateMany = jest.spyOn(User, 'updateMany').mockReturnValueOnce({
      exec: () => Promise.reject(failure),
    } as never);

    try {
      await expect(deleteRoleByName('editor')).rejects.toMatchObject({
        code: 'ROLE_SAFETY_STATE_UNCERTAIN',
        cause: failure,
      });
    } finally {
      updateMany.mockRestore();
    }

    expect(await Role.exists({ name: 'editor' })).not.toBeNull();
    expect((await User.findById(user._id).lean())?.role).toBe('editor');
  });

  it('throws for system roles', async () => {
    await expect(deleteRoleByName(SystemRoles.ADMIN)).rejects.toThrow(/Cannot delete system role/);
    await expect(deleteRoleByName(SystemRoles.USER)).rejects.toThrow(/Cannot delete system role/);
  });

  it('invalidates the cached role after deletion', async () => {
    await createRoleByName({ name: 'editor' });
    mockCache.set.mockClear();

    await deleteRoleByName('editor');

    expect(mockCache.delete).toHaveBeenCalledWith('editor');
  });

  it('does not reassign users or delete a role when role-cache invalidation fails', async () => {
    await createRoleByName({ name: 'editor' });
    const user = await User.create({
      name: 'Alice',
      email: 'alice@test.com',
      role: 'editor',
      username: 'alice',
    });
    const failure = new Error('role cache invalidation failed');
    mockCache.delete.mockRejectedValueOnce(failure);

    await expect(deleteRoleByName('editor')).rejects.toBe(failure);

    expect(await Role.exists({ name: 'editor' })).not.toBeNull();
    expect((await User.findById(user._id).lean())?.role).toBe('editor');
  });

  it('returns null and invalidates cache when role does not exist', async () => {
    const result = await deleteRoleByName('nonexistent');

    expect(result).toBeNull();
    expect(mockCache.delete).toHaveBeenCalledWith('nonexistent');
  });

  it('invalidates cached auth user documents for reassigned users', async () => {
    process.env.AUTH_USER_CACHE_MODE = 'on';
    await createRoleByName({ name: 'editor' });
    const [alice, bob] = await User.create([
      { name: 'Alice', email: 'alice@test.com', role: 'editor', username: 'alice' },
      { name: 'Bob', email: 'bob@test.com', role: 'editor', username: 'bob' },
    ]);
    mockCache.get.mockImplementation((key: string) => {
      if (key === `${AUTH_USER_DOC_BY_ID_PREFIX}:${alice._id.toString()}`) {
        return Promise.resolve(['auth-cache-alice']);
      }
      if (key === `${AUTH_USER_DOC_BY_ID_PREFIX}:${bob._id.toString()}`) {
        return Promise.resolve(['auth-cache-bob']);
      }
      return Promise.resolve(undefined);
    });

    await deleteRoleByName('editor');

    expect(mockGetCache).toHaveBeenCalledWith(CacheKeys.AUTH_USER_DOC);
    expect(mockCache.delete).toHaveBeenCalledWith('auth-cache-alice');
    expect(mockCache.delete).toHaveBeenCalledWith(
      `${AUTH_USER_DOC_BY_ID_PREFIX}:${alice._id.toString()}`,
    );
    expect(mockCache.delete).toHaveBeenCalledWith('auth-cache-bob');
    expect(mockCache.delete).toHaveBeenCalledWith(
      `${AUTH_USER_DOC_BY_ID_PREFIX}:${bob._id.toString()}`,
    );
    expect(mockCache.throwOnErrors).toBe(true);
    expectGenerationAdvancedBeforeIndexRead(alice._id.toString());
    expectGenerationAdvancedBeforeIndexRead(bob._id.toString());
  });

  it('reports a committed role deletion when member auth-cache invalidation fails', async () => {
    process.env.AUTH_USER_CACHE_MODE = 'on';
    await createRoleByName({ name: 'editor' });
    const user = await User.create({
      name: 'Alice',
      email: 'alice@test.com',
      role: 'editor',
      username: 'alice',
    });
    mockCache.get.mockResolvedValue(['auth-cache-alice']);
    mockCache.delete.mockImplementation(async (key: string) => {
      if (key === 'auth-cache-alice') {
        throw new Error('cache backend unavailable');
      }
      return true;
    });

    await expect(deleteRoleByName('editor')).rejects.toMatchObject({
      code: 'AUTH_USER_DOC_CACHE_INVALIDATION_FAILED',
      userDocumentMutationCommitted: true,
    });
    expect((await User.findById(user._id).lean())?.role).toBe(SystemRoles.USER);
    expect(await Role.exists({ name: 'editor' })).toBeNull();
  });
});

describe('renameRoleByName', () => {
  it('renames the role and its assigned users together', async () => {
    await createRoleByName({ name: 'editor' });
    const user = await User.create({
      name: 'Alice',
      email: 'alice@test.com',
      role: 'editor',
      username: 'alice',
    });

    const renamed = await renameRoleByName('editor', 'senior-editor', {
      description: 'Senior editor',
    });

    expect(renamed).toMatchObject({ name: 'senior-editor', description: 'Senior editor' });
    expect(await Role.exists({ name: 'editor' })).toBeNull();
    expect(await Role.exists({ name: 'senior-editor' })).not.toBeNull();
    expect((await User.findById(user._id).lean())?.role).toBe('senior-editor');
    expect(mockCache.delete).toHaveBeenCalledWith('editor');
    expect(mockCache.delete).toHaveBeenCalledWith('senior-editor');
  });

  it('does not move users when the target role already exists', async () => {
    await createRoleByName({ name: 'editor' });
    await createRoleByName({ name: 'senior-editor' });
    const user = await User.create({
      name: 'Alice',
      email: 'alice@test.com',
      role: 'editor',
      username: 'alice',
    });

    await expect(renameRoleByName('editor', 'senior-editor')).rejects.toBeInstanceOf(
      RoleConflictError,
    );

    expect((await User.findById(user._id).lean())?.role).toBe('editor');
    expect(await Role.exists({ name: 'editor' })).not.toBeNull();
  });

  it('rolls back a rename when the member assignment fails', async () => {
    await createRoleByName({ name: 'editor' });
    const user = await User.create({
      name: 'Alice',
      email: 'alice@test.com',
      role: 'editor',
      username: 'alice',
    });
    const failure = new Error('member assignment failed');
    const updateMany = jest.spyOn(User, 'updateMany').mockReturnValueOnce({
      exec: () => Promise.reject(failure),
    } as never);

    try {
      await expect(renameRoleByName('editor', 'senior-editor')).rejects.toMatchObject({
        code: 'ROLE_SAFETY_STATE_UNCERTAIN',
        cause: failure,
      });
    } finally {
      updateMany.mockRestore();
    }

    expect(await Role.exists({ name: 'editor' })).not.toBeNull();
    expect(await Role.exists({ name: 'senior-editor' })).toBeNull();
    expect((await User.findById(user._id).lean())?.role).toBe('editor');
  });
});

describe('database fencing for membership mutations', () => {
  it('serializes reassignment against a role rename across independent method instances', async () => {
    await createRoleByName({ name: 'editor' });
    await createRoleByName({ name: 'reviewer' });
    const user = await User.create({
      name: 'Concurrent Rename Member',
      email: 'concurrent-rename-member@example.com',
      role: 'editor',
      username: 'concurrent-rename-member',
    });
    /** Separate method instances bypass the in-process lock map; only Mongo fencing
     * can serialize these writes. */
    const independentMethods = createRoleMethods(mongoose, { getCache: () => undefined });

    const results = await Promise.allSettled([
      updateUsersRoleByIds([user._id.toString()], 'reviewer', { expectedCurrentRole: 'editor' }),
      independentMethods.renameRoleByName('editor', 'senior-editor'),
    ]);

    const storedUser = await User.findById(user._id).lean();
    const oldRoleExists = await Role.exists({ name: 'editor' });
    const newRoleExists = await Role.exists({ name: 'senior-editor' });
    expect(newRoleExists).not.toBeNull();
    expect(storedUser?.role === 'editor').toBe(oldRoleExists !== null);
    expect(['editor', 'reviewer', 'senior-editor']).toContain(storedUser?.role);
    expect(results.some(({ status }) => status === 'fulfilled')).toBe(true);
  });

  it('serializes reassignment against role deletion without leaving orphaned members', async () => {
    await createRoleByName({ name: 'editor' });
    await createRoleByName({ name: 'reviewer' });
    const user = await User.create({
      name: 'Concurrent Delete Member',
      email: 'concurrent-delete-member@example.com',
      role: 'editor',
      username: 'concurrent-delete-member',
    });
    const independentMethods = createRoleMethods(mongoose, { getCache: () => undefined });

    const results = await Promise.allSettled([
      updateUsersRoleByIds([user._id.toString()], 'reviewer', { expectedCurrentRole: 'editor' }),
      independentMethods.deleteRoleByName('editor'),
    ]);

    const storedUser = await User.findById(user._id).lean();
    const oldRoleExists = await Role.exists({ name: 'editor' });
    expect(storedUser?.role === 'editor').toBe(oldRoleExists !== null);
    expect([SystemRoles.USER, 'reviewer', 'editor']).toContain(storedUser?.role);
    expect(results.some(({ status }) => status === 'fulfilled')).toBe(true);
  });

  it('fails closed when MongoDB transactions are unavailable for a membership change', async () => {
    await createRoleByName({ name: 'editor' });
    await createRoleByName({ name: 'reviewer' });
    const user = await User.create({
      name: 'Transaction Required Member',
      email: 'transaction-required-member@example.com',
      role: 'editor',
      username: 'transaction-required-member',
    });
    const sessionFailure = new Error('transactions are unsupported');
    const startSession = jest.spyOn(mongoose, 'startSession').mockResolvedValue({
      withTransaction: async () => {
        throw sessionFailure;
      },
      endSession: async () => undefined,
    } as never);

    try {
      await expect(
        updateUsersRoleByIds([user._id.toString()], 'reviewer', { expectedCurrentRole: 'editor' }),
      ).rejects.toMatchObject({ code: 'ROLE_SAFETY_UNAVAILABLE', mutationMayHaveCommitted: false });
    } finally {
      startSession.mockRestore();
    }

    expect((await User.findById(user._id).lean())?.role).toBe('editor');
    expect(await Role.exists({ name: 'editor' })).not.toBeNull();
    expect(await Role.exists({ name: 'reviewer' })).not.toBeNull();
  });
});

describe('updateRoleByName - cache on rename', () => {
  it('does not commit a role change when lenient cache operations hide eviction failure', async () => {
    const stored = await Role.create({
      name: 'cache-eviction-failure',
      description: 'Before',
      permissions: {},
    });
    const failure = new Error('redis unavailable');
    mockCache.delete.mockImplementation(async () => {
      if (mockCache.throwOnErrors) throw failure;
      return false;
    });
    mockCache.get.mockResolvedValue(undefined);

    await expect(
      updateRoleByName('cache-eviction-failure', { description: 'After' }),
    ).rejects.toThrow();

    expect(mockCache.throwOnErrors).toBe(true);
    expect((await Role.findById(stored._id).lean().exec())?.description).toBe('Before');

    mockCache.get.mockRejectedValue(new Error('redis unavailable'));
    await expect(getRoleByName(stored.name)).resolves.toMatchObject({ description: 'Before' });
  });

  it('requires the safe rename path when a role name changes', async () => {
    await createRoleByName({ name: 'editor', description: 'Can edit' });
    const user = await User.create({
      name: 'Alice',
      email: 'alice@test.com',
      role: 'editor',
      username: 'alice',
    });
    mockCache.delete.mockClear();
    mockCache.set.mockClear();

    await expect(updateRoleByName('editor', { name: 'senior-editor' })).rejects.toBeInstanceOf(
      RoleConflictError,
    );

    expect(await Role.exists({ name: 'editor' })).not.toBeNull();
    expect(await Role.exists({ name: 'senior-editor' })).toBeNull();
    expect((await User.findById(user._id).lean())?.role).toBe('editor');
    expect(mockCache.delete).not.toHaveBeenCalled();
    expect(mockCache.set).not.toHaveBeenCalled();
  });

  it('writes same key when name unchanged', async () => {
    await createRoleByName({ name: 'editor' });
    mockCache.set.mockClear();

    await updateRoleByName('editor', { description: 'Updated desc' });

    expect(mockCache.delete).toHaveBeenCalledWith('editor');
    expect(mockCache.set).toHaveBeenCalledWith(
      'editor',
      expect.objectContaining({ name: 'editor', description: 'Updated desc' }),
    );
    expect(mockCache.set).toHaveBeenCalledTimes(1);
  });

  it.each(['editor', 'senior-editor'])(
    'does not update the database when invalidating the %s cache key fails',
    async (failingKey) => {
      const stored = await Role.create({
        name: 'editor',
        description: 'Before',
        permissions: {},
      });
      const failure = new Error(`failed to invalidate ${failingKey}`);
      mockCache.delete.mockImplementation(async (key: string) => {
        if (key === failingKey) throw failure;
        return true;
      });
      const mutation = renameRoleByName('editor', 'senior-editor');

      await expect(mutation).rejects.toBe(failure);

      expect(await Role.findById(stored._id).lean().exec()).toMatchObject({
        name: 'editor',
        description: 'Before',
      });
      expect(await Role.exists({ name: 'senior-editor' })).toBeNull();
      expect(mockCache.set).not.toHaveBeenCalled();
    },
  );

  it('keeps a committed update readable from MongoDB when cache refill fails', async () =>
    runAsSystem(async () => {
      useDistributedRoleCache();
      const stored = await Role.create({
        name: 'editor',
        description: 'Before',
        permissions: {},
      });
      const roles = new Map<string, IRole>([['editor', stored.toObject() as IRole]]);
      mockCache.get.mockImplementation(async (key: string) => roles.get(key));
      mockCache.delete.mockImplementation(async (key: string) => roles.delete(key));
      mockCache.set.mockImplementation(async (key: string, role: IRole) => {
        roles.set(key, role);
      });
      const failure = new Error('role cache refill failed');
      mockCache.set.mockRejectedValueOnce(failure);

      await updateRoleByName('editor', { description: 'After' });
      expect(roles.has('editor')).toBe(false);
      expect((await Role.findById(stored._id).lean().exec())?.description).toBe('After');
      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.stringContaining('Role database mutation committed, but cache refill failed'),
        failure,
      );

      const roleReadBack = await getRoleByName('editor');
      expect(roleReadBack.description).toBe('After');
      expect(roles.get('editor')?.description).toBe('After');
    }));

  it('reads the committed role even if a process-local cache becomes stale', async () => {
    const stored = await Role.create({ name: 'editor', description: 'Before', permissions: {} });
    const roles = new Map<string, IRole>();
    mockCache.get.mockImplementation(async (key: string) => roles.get(key));
    mockCache.delete.mockImplementation(async (key: string) => roles.delete(key));
    mockCache.set.mockImplementation(async (key: string, role: IRole | null) => {
      if (role) {
        roles.set(key, role);
      }
    });

    await updateRoleByName('editor', { description: 'After' });
    roles.set(scopedCacheKey('editor'), stored.toObject() as IRole);
    const readsBefore = mockCache.get.mock.calls.length;
    expect((await getRoleByName('editor')).description).toBe('After');
    expect(mockCache.get).toHaveBeenCalledTimes(readsBefore);
  });

  it('does not let a pre-update shared-cache read overwrite the committed role', async () =>
    runAsSystem(async () => {
      useDistributedRoleCache();
      await Role.create({ name: 'editor', description: 'Before', permissions: {} });
      const roles = new Map<string, IRole>();
      let signalStaleWriteStarted!: () => void;
      let allowStaleWrite!: () => void;
      const staleWriteStarted = new Promise<void>((resolve) => {
        signalStaleWriteStarted = resolve;
      });
      const staleWriteGate = new Promise<void>((resolve) => {
        allowStaleWrite = resolve;
      });
      mockCache.get.mockImplementation(async (key: string) => roles.get(key));
      mockCache.delete.mockImplementation(async (key: string) => roles.delete(key));
      mockCache.set.mockImplementation(async (key: string, role: IRole | null) => {
        if (role?.description === 'Before') {
          signalStaleWriteStarted();
          await staleWriteGate;
        }
        if (role) {
          roles.set(key, role);
        }
      });

      const staleRead = getRoleByName('editor');
      await staleWriteStarted;
      const update = updateRoleByName('editor', { description: 'After' });
      allowStaleWrite();
      await Promise.all([staleRead, update]);

      expect(roles.get(scopedCacheKey('editor'))?.description).toBe('After');
    }));
});

describe('exact global USER role', () => {
  it('creates a missing global USER without selecting or caching an existing tenant USER', async () => {
    useDistributedRoleCache();
    const tenantId = 'global-role-other-tenant';
    const tenantRole = await tenantStorage.run({ tenantId }, async () =>
      Role.create({ name: 'USER', permissions: {} }),
    );
    const cache = new Map<string, IRole>();
    cache.set('USER', tenantRole);
    mockCache.get.mockImplementation(async (key: string) => cache.get(key));
    mockCache.set.mockImplementation(async (key: string, value: IRole) => {
      cache.set(key, value);
    });
    const role = await tenantStorage.run({ tenantId: '__SYSTEM__' }, async () =>
      getBaseRoleByName('USER'),
    );
    expect(role.tenantId).toBeNull();
    expect(role._id.toString()).not.toBe(tenantRole._id.toString());
    expect(cache.get('USER')?._id.toString()).toBe(tenantRole._id.toString());
    expect(await Role.collection.countDocuments({ name: 'USER', tenantId })).toBe(1);
    expect(await Role.collection.countDocuments({ name: 'USER', tenantId: null })).toBe(1);
  });
});

describe('same-name role cache isolation on ID mutations', () => {
  it.each(['permissions', 'rename'] as const)(
    '%s changes only the selected tenant role and cache',
    async (operation) => {
      useDistributedRoleCache();
      const cache = new Map<string, IRole>();
      mockCache.get.mockImplementation(async (key: string) => cache.get(key));
      mockCache.set.mockImplementation(async (key: string, value: IRole) => {
        cache.set(key, value);
      });
      mockCache.delete.mockImplementation(async (key: string) => cache.delete(key));
      const roleIds = [
        new mongoose.Types.ObjectId(),
        new mongoose.Types.ObjectId(),
        new mongoose.Types.ObjectId(),
      ];
      const docs = [
        {
          _id: roleIds[0],
          name: 'editor',
          permissions: { PROMPTS: { USE: false } },
          tenantId: 'isolation-a',
          __v: 0,
        },
        {
          _id: roleIds[1],
          name: 'editor',
          permissions: { PROMPTS: { USE: false } },
          tenantId: 'isolation-b',
          __v: 0,
        },
        {
          _id: roleIds[2],
          name: 'editor',
          permissions: { PROMPTS: { USE: false } },
          tenantId: null,
          __v: 0,
        },
      ];
      await Role.collection.insertMany(docs);
      const methods = createRoleMethods(mongoose, { getCache: mockGetCache });
      for (const tenantId of ['isolation-a', 'isolation-b']) {
        await tenantStorage.run({ tenantId }, async () => methods.getRoleByName('editor'));
      }
      // The global role cache is populated from its exact global database record.
      const globalRole = await Role.collection.findOne({ _id: roleIds[2] });
      cache.set('editor', globalRole as unknown as IRole);
      const globalBefore = cache.get('editor');
      const otherBefore = cache.get('editor:isolation-b');

      await tenantStorage.run({ tenantId: 'isolation-a' }, async () => {
        const target = await methods.getRoleById(roleIds[0]!.toString());
        expect(target).not.toBeNull();
        if (!target) throw new Error('Target role was not found');
        if (operation === 'permissions') {
          await methods.updateAccessPermissions('editor', { PROMPTS: { USE: true } }, target);
        } else {
          await methods.renameRoleById(target._id.toString(), 'senior-editor');
        }
      });

      const [targetAfter, otherAfter, globalAfter] = await Promise.all(
        roleIds.map((_id) => Role.collection.findOne({ _id })),
      );
      expect(otherAfter).toEqual(docs[1]);
      expect(globalAfter).toEqual(docs[2]);
      expect(cache.get('editor:isolation-b')).toBe(otherBefore);
      expect(cache.get('editor')).toBe(globalBefore);
      if (operation === 'permissions') {
        expect(targetAfter?.permissions.PROMPTS.USE).toBe(true);
        expect(cache.get('editor:isolation-a')?.permissions.PROMPTS?.USE).toBe(true);
      } else {
        expect(targetAfter?.name).toBe('senior-editor');
        expect(cache.has('editor:isolation-a')).toBe(false);
        expect(cache.get('senior-editor:isolation-a')?.name).toBe('senior-editor');
      }
    },
  );
});

describe('renameRoleById', () => {
  it('renames only the selected tenant role and invalidates that tenant member auth cache', async () => {
    process.env.AUTH_USER_CACHE_MODE = 'on';
    const roleIds: Record<string, mongoose.Types.ObjectId> = {};
    const memberIds: Record<string, mongoose.Types.ObjectId> = {};
    for (const tenantId of ['role-rename-a', 'role-rename-b']) {
      await tenantStorage.run({ tenantId }, async () => {
        const role = await Role.create({ name: 'editor', permissions: {} });
        const [member] = await User.create([
          {
            name: `Member ${tenantId}`,
            email: `${tenantId}@test.com`,
            role: 'editor',
            username: tenantId,
          },
        ]);
        roleIds[tenantId] = role._id;
        memberIds[tenantId] = member!._id;
      });
    }
    const otherTenantBefore = await Role.collection.findOne({ _id: roleIds['role-rename-b'] });
    const memberIndexKey = `${AUTH_USER_DOC_BY_ID_PREFIX}:${memberIds['role-rename-a']!.toString()}`;
    mockCache.get.mockImplementation(async (key: string) =>
      key === memberIndexKey ? ['role-rename-member-cache'] : undefined,
    );

    await tenantStorage.run({ tenantId: 'role-rename-a' }, async () => {
      await expect(
        renameRoleById(roleIds['role-rename-a']!.toString(), 'senior-editor'),
      ).resolves.toMatchObject({
        name: 'senior-editor',
        tenantId: 'role-rename-a',
      });
    });

    expect(await Role.collection.findOne({ _id: roleIds['role-rename-a'] })).toMatchObject({
      name: 'senior-editor',
      tenantId: 'role-rename-a',
    });
    expect(await Role.collection.findOne({ _id: roleIds['role-rename-b'] })).toEqual(
      otherTenantBefore,
    );
    expect(await User.collection.findOne({ _id: memberIds['role-rename-a'] })).toMatchObject({
      role: 'senior-editor',
    });
    expect(await User.collection.findOne({ _id: memberIds['role-rename-b'] })).toMatchObject({
      role: 'editor',
    });
    expect(mockCache.delete).toHaveBeenCalledWith('role-rename-member-cache');
  });

  it('rejects a same-scope duplicate source role without renaming either role or members', async () => {
    const roleIndex = (await Role.collection.indexes()).find(
      (index) => index.unique && index.key.name === 1 && index.key.tenantId === 1,
    );
    if (roleIndex) await Role.collection.dropIndex(roleIndex.name!);
    const firstId = new mongoose.Types.ObjectId();
    const duplicateId = new mongoose.Types.ObjectId();
    const memberId = new mongoose.Types.ObjectId();
    try {
      await Role.collection.insertMany([
        { _id: firstId, name: 'editor', tenantId: 'role-ambiguous', permissions: {}, __v: 0 },
        { _id: duplicateId, name: 'editor', tenantId: 'role-ambiguous', permissions: {}, __v: 0 },
      ]);
      await User.collection.insertOne({
        _id: memberId,
        name: 'Ambiguous member',
        email: 'ambiguous-role-member@test.com',
        username: 'ambiguous-role-member',
        role: 'editor',
        tenantId: 'role-ambiguous',
      });

      await tenantStorage.run({ tenantId: 'role-ambiguous' }, async () => {
        await expect(renameRoleById(firstId.toString(), 'senior-editor')).rejects.toMatchObject({
          name: 'RoleConflictError',
          message: expect.stringContaining('duplicated in this scope'),
        });
      });
      expect(await Role.collection.findOne({ _id: firstId })).toMatchObject({ name: 'editor' });
      expect(await Role.collection.findOne({ _id: duplicateId })).toMatchObject({ name: 'editor' });
      expect(await User.collection.findOne({ _id: memberId })).toMatchObject({ role: 'editor' });
    } finally {
      await Role.collection.deleteMany({ _id: { $in: [firstId, duplicateId] } });
      await User.collection.deleteOne({ _id: memberId });
      if (roleIndex) {
        await Role.collection.createIndex({ name: 1, tenantId: 1 }, { unique: true });
      }
    }
  });

  it('does not commit the role or member rename when member assignment fails', async () => {
    const role = await Role.create({
      name: 'editor',
      tenantId: 'role-rename-rollback',
      permissions: {},
    });
    const member = await User.create({
      name: 'Rollback member',
      email: 'role-rename-rollback@test.com',
      username: 'role-rename-rollback',
      role: 'editor',
      tenantId: 'role-rename-rollback',
    });
    const failure = new Error('member assignment failed');
    const updateMany = jest.spyOn(User, 'updateMany').mockReturnValueOnce({
      exec: () => Promise.reject(failure),
    } as never);
    try {
      await tenantStorage.run({ tenantId: 'role-rename-rollback' }, async () => {
        await expect(renameRoleById(role._id.toString(), 'senior-editor')).rejects.toMatchObject({
          code: 'ROLE_SAFETY_STATE_UNCERTAIN',
          cause: failure,
        });
      });
    } finally {
      updateMany.mockRestore();
    }
    expect(await Role.collection.findOne({ _id: role._id })).toMatchObject({ name: 'editor' });
    expect(await User.collection.findOne({ _id: member._id })).toMatchObject({ role: 'editor' });
  });

  it('rejects a target-name collision in the selected scope without changing members', async () => {
    const [source, collision] = await tenantStorage.run({ tenantId: 'role-rename-collision' }, () =>
      Role.create([
        { name: 'editor', permissions: {} },
        { name: 'senior-editor', permissions: {} },
      ]),
    );
    const member = await tenantStorage.run({ tenantId: 'role-rename-collision' }, () =>
      User.create({
        name: 'Collision member',
        email: 'role-rename-collision@test.com',
        username: 'role-rename-collision',
        role: 'editor',
      }),
    );

    await tenantStorage.run({ tenantId: 'role-rename-collision' }, async () => {
      await expect(renameRoleById(source!._id.toString(), 'senior-editor')).rejects.toMatchObject({
        name: 'RoleConflictError',
      });
    });
    expect(await Role.collection.findOne({ _id: source!._id })).toMatchObject({ name: 'editor' });
    expect(await Role.collection.findOne({ _id: collision!._id })).toMatchObject({
      name: 'senior-editor',
    });
    expect(await User.collection.findOne({ _id: member._id })).toMatchObject({ role: 'editor' });
  });
});

describe('listUsersByRole', () => {
  it('returns users matching the role', async () => {
    await User.create([
      { name: 'Alice', email: 'alice@test.com', role: 'editor', username: 'alice' },
      { name: 'Bob', email: 'bob@test.com', role: 'editor', username: 'bob' },
      { name: 'Carol', email: 'carol@test.com', role: SystemRoles.USER, username: 'carol' },
    ]);

    const users = await listUsersByRole('editor');

    expect(users).toHaveLength(2);
    const names = users.map((u) => u.name).sort();
    expect(names).toEqual(['Alice', 'Bob']);
  });

  it('returns empty array when no users have the role', async () => {
    const users = await listUsersByRole('nonexistent');
    expect(users).toEqual([]);
  });

  it('respects limit and offset for pagination', async () => {
    await User.create([
      { name: 'Alice', email: 'a@test.com', role: 'editor', username: 'a' },
      { name: 'Bob', email: 'b@test.com', role: 'editor', username: 'b' },
      { name: 'Carol', email: 'c@test.com', role: 'editor', username: 'c' },
      { name: 'Dave', email: 'd@test.com', role: 'editor', username: 'd' },
      { name: 'Eve', email: 'e@test.com', role: 'editor', username: 'e' },
    ]);

    const page1 = await listUsersByRole('editor', { limit: 2, offset: 0 });
    const page2 = await listUsersByRole('editor', { limit: 2, offset: 2 });
    const page3 = await listUsersByRole('editor', { limit: 2, offset: 4 });

    expect(page1).toHaveLength(2);
    expect(page2).toHaveLength(2);
    expect(page3).toHaveLength(1);

    const allIds = [...page1, ...page2, ...page3].map((u) => u._id!.toString());
    expect(new Set(allIds).size).toBe(5);
  });

  it('selects only expected fields', async () => {
    await User.create({
      name: 'Alice',
      email: 'alice@test.com',
      role: 'editor',
      username: 'alice',
      password: 'secret123',
    });

    const users = await listUsersByRole('editor');

    expect(users).toHaveLength(1);
    expect(users[0].name).toBe('Alice');
    expect(users[0].email).toBe('alice@test.com');
    expect(users[0]._id).toBeDefined();
    expect('password' in users[0]).toBe(false);
    expect('username' in users[0]).toBe(false);
  });
});

describe('updateUsersByRole', () => {
  it('migrates all users from one role to another', async () => {
    await Role.create({ name: 'senior-editor', permissions: {} });
    await User.create([
      { name: 'Alice', email: 'alice@test.com', role: 'editor', username: 'alice' },
      { name: 'Bob', email: 'bob@test.com', role: 'editor', username: 'bob' },
      { name: 'Carol', email: 'carol@test.com', role: SystemRoles.USER, username: 'carol' },
    ]);

    await updateUsersByRole('editor', 'senior-editor');

    const alice = await User.findOne({ email: 'alice@test.com' }).lean();
    const bob = await User.findOne({ email: 'bob@test.com' }).lean();
    const carol = await User.findOne({ email: 'carol@test.com' }).lean();
    expect(alice!.role).toBe('senior-editor');
    expect(bob!.role).toBe('senior-editor');
    expect(carol!.role).toBe(SystemRoles.USER);
  });

  it('is a no-op when no users have the source role', async () => {
    await User.create({
      name: 'Alice',
      email: 'alice@test.com',
      role: SystemRoles.USER,
      username: 'alice',
    });

    await updateUsersByRole('nonexistent', 'new-role');

    const alice = await User.findOne({ email: 'alice@test.com' }).lean();
    expect(alice!.role).toBe(SystemRoles.USER);
  });

  it('invalidates cached auth user documents for migrated users', async () => {
    process.env.AUTH_USER_CACHE_MODE = 'on';
    await Role.create({ name: 'senior-editor', permissions: {} });
    const [alice, bob] = await User.create([
      { name: 'Alice', email: 'alice@test.com', role: 'editor', username: 'alice' },
      { name: 'Bob', email: 'bob@test.com', role: 'editor', username: 'bob' },
    ]);
    mockCache.get.mockImplementation((key: string) => {
      if (key === `${AUTH_USER_DOC_BY_ID_PREFIX}:${alice._id.toString()}`) {
        return Promise.resolve(['auth-cache-alice']);
      }
      if (key === `${AUTH_USER_DOC_BY_ID_PREFIX}:${bob._id.toString()}`) {
        return Promise.resolve(['auth-cache-bob']);
      }
      return Promise.resolve(undefined);
    });

    await updateUsersByRole('editor', 'senior-editor');

    expect(mockGetCache).toHaveBeenCalledWith(CacheKeys.AUTH_USER_DOC);
    expect(mockCache.delete).toHaveBeenCalledWith('auth-cache-alice');
    expect(mockCache.delete).toHaveBeenCalledWith(
      `${AUTH_USER_DOC_BY_ID_PREFIX}:${alice._id.toString()}`,
    );
    expect(mockCache.delete).toHaveBeenCalledWith('auth-cache-bob');
    expect(mockCache.delete).toHaveBeenCalledWith(
      `${AUTH_USER_DOC_BY_ID_PREFIX}:${bob._id.toString()}`,
    );
    expectGenerationAdvancedBeforeIndexRead(alice._id.toString());
    expectGenerationAdvancedBeforeIndexRead(bob._id.toString());
  });
});

describe('updateUsersRoleByIds', () => {
  beforeEach(async () => {
    await Role.create({ name: 'admin-lite', description: 'Test role' });
  });

  it('refuses to assign users to a role that is no longer present', async () => {
    const user = await User.create({
      name: 'Alice',
      email: 'alice@test.com',
      role: 'editor',
      username: 'alice',
    });

    await expect(updateUsersRoleByIds([user._id.toString()], 'deleted-role')).rejects.toThrow(
      'Cannot assign users to missing role "deleted-role"',
    );
    expect((await User.findById(user._id).lean())?.role).toBe('editor');
  });

  it('preserves a minimum number of users in the expected source role', async () => {
    await Role.create({ name: SystemRoles.ADMIN, permissions: {} });
    const admin = await User.create({
      name: 'Alice',
      email: 'alice@test.com',
      role: SystemRoles.ADMIN,
      username: 'alice',
    });

    await expect(
      updateUsersRoleByIds([admin._id.toString()], 'admin-lite', {
        expectedCurrentRole: SystemRoles.ADMIN,
        minimumRemainingInRole: 1,
      }),
    ).rejects.toBeInstanceOf(RoleConflictError);

    expect((await User.findById(admin._id).lean())?.role).toBe(SystemRoles.ADMIN);
  });

  it('rejects a conditional reassignment when the user no longer has the expected role', async () => {
    const user = await User.create({
      name: 'Alice',
      email: 'alice@test.com',
      role: 'viewer',
      username: 'alice',
    });

    await expect(
      updateUsersRoleByIds([user._id.toString()], 'admin-lite', {
        expectedCurrentRole: 'editor',
      }),
    ).rejects.toBeInstanceOf(RoleConflictError);

    expect((await User.findById(user._id).lean())?.role).toBe('viewer');
  });

  it('keeps the expected source role in the atomic update filter', async () => {
    const user = await User.create({
      name: 'Alice',
      email: 'alice@test.com',
      role: 'editor',
      username: 'alice',
    });
    const originalUpdateMany = User.updateMany.bind(User);
    let assignmentFilter: Record<string, unknown> | undefined;
    const updateMany = jest
      .spyOn(User, 'updateMany')
      .mockImplementation((filter, update, options) => {
        assignmentFilter = filter as Record<string, unknown>;
        return originalUpdateMany(filter, update, options);
      });

    try {
      await updateUsersRoleByIds([user._id.toString()], 'admin-lite', {
        expectedCurrentRole: 'editor',
      });
    } finally {
      updateMany.mockRestore();
    }

    expect(assignmentFilter).toMatchObject({
      role: 'editor',
      agentTriggerDeletionStartedAt: { $exists: false },
    });
    expect((await User.findById(user._id).lean())?.role).toBe('admin-lite');
  });

  it('fences only same-named roles in the assigned users tenant scope', async () => {
    const names = ['editor', 'reviewer'];
    const roleIds: Record<string, mongoose.Types.ObjectId[]> = {};
    const userIds: Record<string, mongoose.Types.ObjectId> = {};
    for (const tenantId of ['membership-scope-a', 'membership-scope-b', null]) {
      const createInScope = async () => {
        const roles = await Role.create(names.map((name) => ({ name, permissions: {} })));
        const [user] = await User.create([
          {
            name: `Member ${tenantId ?? 'global'}`,
            email: `${tenantId ?? 'global'}@membership.test`,
            username: `membership-${tenantId ?? 'global'}`,
            role: 'editor',
          },
        ]);
        roleIds[tenantId ?? 'global'] = roles.map((role) => role._id);
        userIds[tenantId ?? 'global'] = user!._id;
      };
      if (tenantId) await tenantStorage.run({ tenantId }, createInScope);
      else await createInScope();
    }
    const otherTenantBefore = await Promise.all(
      roleIds['membership-scope-b']!.map((id) => Role.collection.findOne({ _id: id })),
    );
    const globalBefore = await Promise.all(
      roleIds.global!.map((id) => Role.collection.findOne({ _id: id })),
    );

    await tenantStorage.run({ tenantId: 'membership-scope-a' }, async () => {
      await updateUsersRoleByIds([userIds['membership-scope-a']!.toString()], 'reviewer', {
        expectedCurrentRole: 'editor',
        expectedTenantId: 'membership-scope-a',
      });
    });

    const localAfter = await Promise.all(
      roleIds['membership-scope-a']!.map((id) => Role.collection.findOne({ _id: id })),
    );
    expect(localAfter.map((role) => role?.__v)).toEqual([1, 1]);
    expect(
      await Promise.all(
        roleIds['membership-scope-b']!.map((id) => Role.collection.findOne({ _id: id })),
      ),
    ).toEqual(otherTenantBefore);
    expect(
      await Promise.all(roleIds.global!.map((id) => Role.collection.findOne({ _id: id }))),
    ).toEqual(globalBefore);
    expect(await User.collection.findOne({ _id: userIds['membership-scope-a'] })).toMatchObject({
      role: 'reviewer',
      tenantId: 'membership-scope-a',
    });
    expect(await User.collection.findOne({ _id: userIds['membership-scope-b'] })).toMatchObject({
      role: 'editor',
      tenantId: 'membership-scope-b',
    });
  });

  it('uses the tenant USER role for removal and never fences a global USER fallback', async () => {
    const globalUserRole = await Role.create({ name: SystemRoles.USER, permissions: {} });
    const globalBefore = await Role.collection.findOne({ _id: globalUserRole._id });
    const tenantData = await tenantStorage.run(
      { tenantId: 'membership-user-fallback' },
      async () => {
        const [tenantUserRole, sourceRole] = await Role.create([
          { name: SystemRoles.USER, permissions: {} },
          { name: 'tenant-editor', permissions: {} },
        ]);
        const member = await User.create({
          name: 'Tenant member',
          email: 'tenant-fallback@test.com',
          username: 'tenant-fallback',
          role: 'tenant-editor',
        });
        return { tenantUserRole: tenantUserRole!, sourceRole: sourceRole!, member };
      },
    );

    await tenantStorage.run({ tenantId: 'membership-user-fallback' }, async () => {
      await updateUsersRoleByIds([tenantData.member._id.toString()], SystemRoles.USER, {
        expectedCurrentRole: 'tenant-editor',
        expectedTenantId: 'membership-user-fallback',
      });
    });

    expect(await User.collection.findOne({ _id: tenantData.member._id })).toMatchObject({
      role: SystemRoles.USER,
      tenantId: 'membership-user-fallback',
    });
    expect(await Role.collection.findOne({ _id: tenantData.tenantUserRole._id })).toMatchObject({
      name: SystemRoles.USER,
      tenantId: 'membership-user-fallback',
      __v: 1,
    });
    expect(await Role.collection.findOne({ _id: globalUserRole._id })).toEqual(globalBefore);
    expect(await Role.collection.findOne({ _id: tenantData.sourceRole._id })).toMatchObject({
      name: 'tenant-editor',
      tenantId: 'membership-user-fallback',
      __v: 1,
    });
  });

  it('fails closed when a tenant has no tenant-scoped USER fallback', async () => {
    await Role.create({ name: SystemRoles.USER, permissions: {} });
    const tenantMember = await tenantStorage.run(
      { tenantId: 'membership-no-fallback' },
      async () => {
        await Role.create({ name: 'tenant-editor', permissions: {} });
        return await User.create({
          name: 'Member without fallback',
          email: 'no-fallback@test.com',
          username: 'no-fallback',
          role: 'tenant-editor',
        });
      },
    );

    await tenantStorage.run({ tenantId: 'membership-no-fallback' }, async () => {
      await expect(
        updateUsersRoleByIds([tenantMember._id.toString()], SystemRoles.USER, {
          expectedCurrentRole: 'tenant-editor',
          expectedTenantId: 'membership-no-fallback',
        }),
      ).rejects.toMatchObject({
        name: 'RoleConflictError',
        message: expect.stringContaining('missing role'),
      });
    });
    expect(await User.collection.findOne({ _id: tenantMember._id })).toMatchObject({
      role: 'tenant-editor',
      tenantId: 'membership-no-fallback',
    });
  });

  it('rejects an unscoped ADMIN reassignment across tenants without changing either member', async () => {
    const tenantUsers: mongoose.Types.ObjectId[] = [];
    for (const tenantId of ['membership-admin-a', 'membership-admin-b']) {
      await tenantStorage.run({ tenantId }, async () => {
        await Role.create([
          { name: SystemRoles.ADMIN, permissions: {} },
          { name: 'admin-lite', permissions: {} },
        ]);
        const [member] = await User.create([
          {
            name: `Admin ${tenantId}`,
            email: `${tenantId}@membership.test`,
            username: tenantId,
            role: SystemRoles.ADMIN,
          },
        ]);
        tenantUsers.push(member!._id);
      });
    }

    await expect(
      updateUsersRoleByIds(
        tenantUsers.map((id) => id.toString()),
        'admin-lite',
        { expectedCurrentRole: SystemRoles.ADMIN, minimumRemainingInRole: 1 },
      ),
    ).rejects.toMatchObject({
      name: 'RoleConflictError',
      message: expect.stringContaining('multiple tenant scopes'),
    });

    expect(
      await Promise.all(tenantUsers.map((id) => User.collection.findOne({ _id: id }))),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: SystemRoles.ADMIN, tenantId: 'membership-admin-a' }),
        expect.objectContaining({ role: SystemRoles.ADMIN, tenantId: 'membership-admin-b' }),
      ]),
    );
  });

  it('serializes admin reassignments across independent method instances', async () => {
    await Role.create([
      { name: SystemRoles.ADMIN, permissions: {} },
      { name: SystemRoles.USER, permissions: {} },
    ]);
    const [alice, bob] = await User.create([
      { name: 'Alice', email: 'alice@test.com', role: SystemRoles.ADMIN, username: 'alice' },
      { name: 'Bob', email: 'bob@test.com', role: SystemRoles.ADMIN, username: 'bob' },
    ]);

    const independentMongoose = new mongoose.Mongoose();
    try {
      await independentMongoose.connect(mongoServer.getUri());
      createModels(independentMongoose as typeof mongoose);
      const independentMethods = createRoleMethods(independentMongoose as typeof mongoose, {
        getCache: mockGetCache,
      });
      const results = await Promise.allSettled([
        updateUsersRoleByIds([alice._id.toString()], 'admin-lite', {
          expectedCurrentRole: SystemRoles.ADMIN,
          minimumRemainingInRole: 1,
        }),
        independentMethods.updateUsersRoleByIds([bob._id.toString()], SystemRoles.USER, {
          expectedCurrentRole: SystemRoles.ADMIN,
          minimumRemainingInRole: 1,
        }),
      ]);

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
      const rejected = results.find((result) => result.status === 'rejected');
      expect(rejected).toMatchObject({
        status: 'rejected',
        reason: expect.any(RoleConflictError),
      });
      expect(await User.countDocuments({ role: SystemRoles.ADMIN })).toBe(1);
    } finally {
      await independentMongoose.disconnect();
    }
  });

  it('fails closed on standalone MongoDB without changing the last-admin role', async () => {
    const standaloneServer = await MongoMemoryServer.create();
    const standaloneMongoose = new mongoose.Mongoose();
    try {
      await standaloneMongoose.connect(standaloneServer.getUri());
      createModels(standaloneMongoose as typeof mongoose);
      const standaloneRole = standaloneMongoose.models.Role;
      const standaloneUser = standaloneMongoose.models.User as mongoose.Model<IUser>;
      const standaloneMethods = createRoleMethods(standaloneMongoose as typeof mongoose);
      await standaloneRole.create([
        { name: SystemRoles.ADMIN, permissions: {} },
        { name: 'admin-lite', permissions: {} },
      ]);
      const admin = await standaloneUser.create({
        name: 'Standalone Admin',
        email: 'standalone-admin@test.com',
        role: SystemRoles.ADMIN,
        username: 'standalone-admin',
      });

      await expect(
        standaloneMethods.updateUsersRoleByIds([admin._id.toString()], 'admin-lite', {
          expectedCurrentRole: SystemRoles.ADMIN,
          minimumRemainingInRole: 1,
        }),
      ).rejects.toMatchObject({ code: 'ROLE_SAFETY_UNAVAILABLE', mutationMayHaveCommitted: false });
      expect((await standaloneUser.findById(admin._id).lean())?.role).toBe(SystemRoles.ADMIN);
    } finally {
      await standaloneMongoose.disconnect();
      await standaloneServer.stop();
    }
  });

  it('reports an uncertain protected reassignment when auth-cache invalidation fails after commit', async () => {
    process.env.AUTH_USER_CACHE_MODE = 'on';
    await Role.create({ name: SystemRoles.ADMIN, permissions: {} });
    const admins = await User.create([
      { name: 'Alice', email: 'alice@test.com', role: SystemRoles.ADMIN, username: 'alice' },
      { name: 'Bob', email: 'bob@test.com', role: SystemRoles.ADMIN, username: 'bob' },
    ]);
    mockCache.get.mockResolvedValue(undefined);
    mockCache.delete.mockRejectedValueOnce(new Error('auth cache unavailable'));

    await expect(
      updateUsersRoleByIds([admins[0]!._id.toString()], 'admin-lite', {
        expectedCurrentRole: SystemRoles.ADMIN,
        minimumRemainingInRole: 1,
      }),
    ).rejects.toMatchObject({
      code: 'ROLE_SAFETY_STATE_UNCERTAIN',
      mutationMayHaveCommitted: true,
    });

    expect((await User.findById(admins[0]!._id).lean())?.role).toBe('admin-lite');
    expect(await User.countDocuments({ role: SystemRoles.ADMIN })).toBe(1);
  });

  it('invalidates auth user documents when a protected admin write commits but its result is lost', async () => {
    process.env.AUTH_USER_CACHE_MODE = 'on';
    await Role.create({ name: SystemRoles.ADMIN, permissions: {} });
    const admins = await User.create([
      { name: 'Alice', email: 'alice@test.com', role: SystemRoles.ADMIN, username: 'alice' },
      { name: 'Bob', email: 'bob@test.com', role: SystemRoles.ADMIN, username: 'bob' },
    ]);
    const affectedUserId = admins[0]!._id.toString();
    const indexKey = `${AUTH_USER_DOC_BY_ID_PREFIX}:${affectedUserId}`;
    mockCache.get.mockImplementation(async (key: string) =>
      key === indexKey ? ['auth-cache-alice'] : undefined,
    );
    const originalStartSession = mongoose.startSession.bind(mongoose);
    const startSession = jest
      .spyOn(mongoose, 'startSession')
      .mockImplementation(async (...args: Parameters<typeof mongoose.startSession>) => {
        const session = await originalStartSession(...args);
        const originalWithTransaction = session.withTransaction.bind(session);
        jest.spyOn(session, 'withTransaction').mockImplementation(async (callback, options) => {
          await originalWithTransaction(callback, options);
          throw new Error('transaction response timed out after commit');
        });
        return session;
      });

    try {
      await expect(
        updateUsersRoleByIds([affectedUserId], 'admin-lite', {
          expectedCurrentRole: SystemRoles.ADMIN,
          minimumRemainingInRole: 1,
        }),
      ).rejects.toMatchObject({
        code: 'ROLE_SAFETY_STATE_UNCERTAIN',
        mutationMayHaveCommitted: true,
      });
    } finally {
      startSession.mockRestore();
    }

    expect(mockCache.delete).toHaveBeenCalledWith(indexKey);
    expect(mockCache.delete).toHaveBeenCalledWith('auth-cache-alice');
    expectGenerationAdvancedBeforeIndexRead(affectedUserId);
    expect((await User.findById(affectedUserId).lean())?.role).toBe('admin-lite');
    expect(await User.countDocuments({ role: SystemRoles.ADMIN })).toBe(1);
  });

  it('serializes user assignment with deletion of the target role', async () => {
    const user = await User.create({
      name: 'Alice',
      email: 'alice@test.com',
      role: SystemRoles.USER,
      username: 'alice',
    });

    const assignment = updateUsersRoleByIds([user._id.toString()], 'admin-lite');
    const deletion = deleteRoleByName('admin-lite');
    const [assignmentResult, deletionResult] = await Promise.allSettled([assignment, deletion]);

    expect(deletionResult.status).toBe('fulfilled');
    expect(await Role.exists({ name: 'admin-lite' })).toBeNull();
    expect((await User.findById(user._id).lean())?.role).toBe(SystemRoles.USER);
    if (assignmentResult.status === 'rejected') {
      expect(assignmentResult.reason).toBeInstanceOf(RoleConflictError);
    }
  });

  it('invalidates cached auth user documents for explicitly reassigned users', async () => {
    process.env.AUTH_USER_CACHE_MODE = 'on';
    const [alice, bob] = await User.create([
      { name: 'Alice', email: 'alice@test.com', role: 'editor', username: 'alice' },
      { name: 'Bob', email: 'bob@test.com', role: 'viewer', username: 'bob' },
    ]);
    mockCache.get.mockImplementation((key: string) => {
      if (key === `${AUTH_USER_DOC_BY_ID_PREFIX}:${alice._id.toString()}`) {
        return Promise.resolve(['auth-cache-alice']);
      }
      if (key === `${AUTH_USER_DOC_BY_ID_PREFIX}:${bob._id.toString()}`) {
        return Promise.resolve(['auth-cache-bob']);
      }
      return Promise.resolve(undefined);
    });

    await updateUsersRoleByIds([alice._id.toString(), bob._id.toString()], 'admin-lite');

    const updatedUsers = await User.find({ _id: { $in: [alice._id, bob._id] } }).lean();
    expect(updatedUsers.map((user) => user.role)).toEqual(['admin-lite', 'admin-lite']);
    expect(mockGetCache).toHaveBeenCalledWith(CacheKeys.AUTH_USER_DOC);
    expect(mockCache.delete).toHaveBeenCalledWith('auth-cache-alice');
    expect(mockCache.delete).toHaveBeenCalledWith(
      `${AUTH_USER_DOC_BY_ID_PREFIX}:${alice._id.toString()}`,
    );
    expect(mockCache.delete).toHaveBeenCalledWith('auth-cache-bob');
    expect(mockCache.delete).toHaveBeenCalledWith(
      `${AUTH_USER_DOC_BY_ID_PREFIX}:${bob._id.toString()}`,
    );
    expectGenerationAdvancedBeforeIndexRead(alice._id.toString());
    expectGenerationAdvancedBeforeIndexRead(bob._id.toString());
  });

  it('fails closed before reverse-index cleanup when auth-cache generation cannot advance', async () => {
    process.env.AUTH_USER_CACHE_MODE = 'on';
    const user = await User.create({
      name: 'Alice',
      email: 'alice@test.com',
      role: 'editor',
      username: 'alice',
    });
    const indexKey = `${AUTH_USER_DOC_BY_ID_PREFIX}:${user._id.toString()}`;
    mockCache.set.mockImplementation(async (key: string) =>
      key === AUTH_USER_DOC_CACHE_GENERATION_KEY ? false : true,
    );

    await expect(updateUsersRoleByIds([user._id.toString()], 'admin-lite')).rejects.toMatchObject({
      code: 'AUTH_USER_DOC_CACHE_INVALIDATION_FAILED',
      failedUserIds: [user._id.toString()],
      userDocumentMutationCommitted: true,
    });
    expect((await User.findById(user._id).lean())?.role).toBe('admin-lite');
    expect(mockCache.get).not.toHaveBeenCalledWith(indexKey);
    expect(mockCache.delete).toHaveBeenCalledWith(AUTH_USER_DOC_CACHE_GENERATION_KEY);
    expect(mockCache.delete).not.toHaveBeenCalledWith(indexKey);
    expect(process.env.AUTH_USER_CACHE_MODE).toBe('off');
  });

  it('fails explicitly when the auth user document cache is unavailable after reassignment', async () => {
    process.env.AUTH_USER_CACHE_MODE = 'on';
    const user = await User.create({
      name: 'Alice',
      email: 'alice@test.com',
      role: 'editor',
      username: 'alice',
    });
    mockGetCache.mockImplementation((key: string) =>
      key === CacheKeys.AUTH_USER_DOC ? undefined : mockCache,
    );

    await expect(updateUsersRoleByIds([user._id.toString()], 'admin-lite')).rejects.toMatchObject({
      code: 'AUTH_USER_DOC_CACHE_INVALIDATION_FAILED',
      userIds: [user._id.toString()],
      failedUserIds: [user._id.toString()],
      userDocumentMutationCommitted: true,
    });

    expect((await User.findById(user._id).lean())?.role).toBe('admin-lite');
  });

  it('invalidates auth user documents when a role write commits but its result is lost', async () => {
    process.env.AUTH_USER_CACHE_MODE = 'on';
    const user = await User.create({
      name: 'Alice',
      email: 'alice@test.com',
      role: 'editor',
      username: 'alice',
    });
    const indexKey = `${AUTH_USER_DOC_BY_ID_PREFIX}:${user._id.toString()}`;
    mockCache.get.mockImplementation(async (key: string) =>
      key === indexKey ? ['auth-cache-alice'] : undefined,
    );
    const originalStartSession = mongoose.startSession.bind(mongoose);
    const startSession = jest
      .spyOn(mongoose, 'startSession')
      .mockImplementation(async (...args: Parameters<typeof mongoose.startSession>) => {
        const session = await originalStartSession(...args);
        const originalWithTransaction = session.withTransaction.bind(session);
        jest.spyOn(session, 'withTransaction').mockImplementation(async (callback, options) => {
          await originalWithTransaction(callback, options);
          throw new Error('transaction response timed out after commit');
        });
        return session;
      });

    try {
      await expect(updateUsersRoleByIds([user._id.toString()], 'admin-lite')).rejects.toMatchObject(
        {
          code: 'ROLE_SAFETY_STATE_UNCERTAIN',
          mutationMayHaveCommitted: true,
        },
      );
    } finally {
      startSession.mockRestore();
    }
    expect(mockCache.delete).toHaveBeenCalledWith(indexKey);
    expect(mockCache.delete).toHaveBeenCalledWith('auth-cache-alice');
    expect((await User.findById(user._id).lean())?.role).toBe('admin-lite');
  });

  it.each([
    ['get', { get: undefined, delete: mockCache.delete, set: mockCache.set }],
    ['delete', { get: mockCache.get, delete: undefined, set: mockCache.set }],
    ['set', { get: mockCache.get, delete: mockCache.delete, set: undefined }],
  ])(
    'fails explicitly when the auth cache %s operation is unavailable',
    async (_operation, cache) => {
      process.env.AUTH_USER_CACHE_MODE = 'on';
      const user = await User.create({
        name: 'Alice',
        email: 'alice@test.com',
        role: 'editor',
        username: 'alice',
      });
      mockGetCache.mockImplementation((key: string) =>
        key === CacheKeys.AUTH_USER_DOC ? cache : mockCache,
      );

      await expect(updateUsersRoleByIds([user._id.toString()], 'admin-lite')).rejects.toMatchObject(
        {
          code: 'AUTH_USER_DOC_CACHE_INVALIDATION_FAILED',
          userDocumentMutationCommitted: true,
        },
      );
      expect(process.env.AUTH_USER_CACHE_MODE).toBe('off');
      if (_operation !== 'delete') {
        expect(mockCache.delete).toHaveBeenCalledWith(AUTH_USER_DOC_CACHE_GENERATION_KEY);
      }
      expect((await User.findById(user._id).lean())?.role).toBe('admin-lite');
    },
  );

  it('fails explicitly when cache deletion rejects after reassignment', async () => {
    process.env.AUTH_USER_CACHE_MODE = 'on';
    const user = await User.create({
      name: 'Alice',
      email: 'alice@test.com',
      role: 'editor',
      username: 'alice',
    });
    const indexKey = `${AUTH_USER_DOC_BY_ID_PREFIX}:${user._id.toString()}`;
    let cacheGeneration = 'before-role-update';
    mockCache.get.mockImplementation(async (key: string) => {
      if (key === indexKey) return ['auth-cache-alice'];
      if (key === AUTH_USER_DOC_CACHE_GENERATION_KEY) return cacheGeneration;
      return undefined;
    });
    mockCache.set.mockImplementation(async (key: string, value: unknown) => {
      if (key === AUTH_USER_DOC_CACHE_GENERATION_KEY) {
        cacheGeneration = value as string;
      }
      return true;
    });
    mockCache.delete.mockRejectedValueOnce(new Error('cache backend unavailable'));

    await expect(updateUsersRoleByIds([user._id.toString()], 'admin-lite')).rejects.toMatchObject({
      code: 'AUTH_USER_DOC_CACHE_INVALIDATION_FAILED',
      failedUserIds: [user._id.toString()],
      userDocumentMutationCommitted: true,
    });
    expect((await User.findById(user._id).lean())?.role).toBe('admin-lite');
    expect(mockCache.set).toHaveBeenCalledWith(
      AUTH_USER_DOC_CACHE_GENERATION_KEY,
      expect.any(String),
    );
    expect(cacheGeneration).not.toBe('before-role-update');
    expect(mockCache.delete).not.toHaveBeenCalledWith(AUTH_USER_DOC_CACHE_GENERATION_KEY);
    expect(process.env.AUTH_USER_CACHE_MODE).toBe('on');
  });

  it('fails explicitly when a cache entry remains after deletion reports false', async () => {
    process.env.AUTH_USER_CACHE_MODE = 'on';
    const user = await User.create({
      name: 'Alice',
      email: 'alice@test.com',
      role: 'editor',
      username: 'alice',
    });
    const indexKey = `${AUTH_USER_DOC_BY_ID_PREFIX}:${user._id.toString()}`;
    mockCache.get.mockImplementation(async (key: string) => {
      if (key === indexKey) return ['auth-cache-alice'];
      if (key === 'auth-cache-alice') return { userId: user._id.toString() };
      return undefined;
    });
    mockCache.delete.mockImplementation(async (key: string) =>
      key === 'auth-cache-alice' ? false : true,
    );

    await expect(updateUsersRoleByIds([user._id.toString()], 'admin-lite')).rejects.toMatchObject({
      code: 'AUTH_USER_DOC_CACHE_INVALIDATION_FAILED',
      failedUserIds: [user._id.toString()],
      userDocumentMutationCommitted: true,
    });
    expect((await User.findById(user._id).lean())?.role).toBe('admin-lite');
  });

  it('rejects an invalid reverse index instead of claiming cache invalidation succeeded', async () => {
    process.env.AUTH_USER_CACHE_MODE = 'on';
    const user = await User.create({
      name: 'Alice',
      email: 'alice@test.com',
      role: 'editor',
      username: 'alice',
    });
    mockCache.get.mockResolvedValueOnce([42]);

    await expect(updateUsersRoleByIds([user._id.toString()], 'admin-lite')).rejects.toMatchObject({
      code: 'AUTH_USER_DOC_CACHE_INVALIDATION_FAILED',
      failedUserIds: [user._id.toString()],
      userDocumentMutationCommitted: true,
    });
    expect((await User.findById(user._id).lean())?.role).toBe('admin-lite');
  });
});

describe('countUsersByRole', () => {
  it('returns the count of users with the given role', async () => {
    await User.create([
      { name: 'Alice', email: 'alice@test.com', role: 'editor', username: 'alice' },
      { name: 'Bob', email: 'bob@test.com', role: 'editor', username: 'bob' },
      { name: 'Carol', email: 'carol@test.com', role: SystemRoles.USER, username: 'carol' },
    ]);

    expect(await countUsersByRole('editor')).toBe(2);
    expect(await countUsersByRole(SystemRoles.USER)).toBe(1);
  });

  it('returns 0 when no users have the role', async () => {
    expect(await countUsersByRole('nonexistent')).toBe(0);
  });
});

describe('listRoles', () => {
  beforeEach(async () => {
    await Role.deleteMany({});
  });

  it('returns roles sorted alphabetically by name', async () => {
    await Role.create([
      { name: 'zebra', permissions: {} },
      { name: 'alpha', permissions: {} },
      { name: 'middle', permissions: {} },
    ]);

    const roles = await listRoles();

    expect(roles.map((r) => r.name)).toEqual(['alpha', 'middle', 'zebra']);
  });

  it('respects limit and offset for pagination', async () => {
    await Role.create([
      { name: 'a-role', permissions: {} },
      { name: 'b-role', permissions: {} },
      { name: 'c-role', permissions: {} },
      { name: 'd-role', permissions: {} },
      { name: 'e-role', permissions: {} },
    ]);

    const page1 = await listRoles({ limit: 2, offset: 0 });
    const page2 = await listRoles({ limit: 2, offset: 2 });
    const page3 = await listRoles({ limit: 2, offset: 4 });

    expect(page1).toHaveLength(2);
    expect(page1.map((r) => r.name)).toEqual(['a-role', 'b-role']);
    expect(page2).toHaveLength(2);
    expect(page2.map((r) => r.name)).toEqual(['c-role', 'd-role']);
    expect(page3).toHaveLength(1);
    expect(page3.map((r) => r.name)).toEqual(['e-role']);
  });

  it('defaults to limit 50 and offset 0', async () => {
    await Role.create({ name: 'only-role', permissions: {} });

    const roles = await listRoles();

    expect(roles).toHaveLength(1);
    expect(roles[0].name).toBe('only-role');
  });

  it('returns only name and description fields', async () => {
    await Role.create({
      name: 'editor',
      description: 'Can edit',
      permissions: { PROMPTS: { USE: true } },
    });

    const roles = await listRoles();

    expect(roles).toHaveLength(1);
    expect(roles[0].name).toBe('editor');
    expect(roles[0].description).toBe('Can edit');
    expect(roles[0]._id).toBeDefined();
    expect(roles[0].tenantId).toBeUndefined();
    expect('permissions' in roles[0]).toBe(false);
  });

  it('includes the tenant scope needed to distinguish same-name roles', async () => {
    await Role.create({ name: 'scoped-reader', tenantId: 'tenant-a', permissions: {} });

    const roles = await listRoles();

    expect(roles).toHaveLength(1);
    expect(roles[0].tenantId).toBe('tenant-a');
    expect(roles[0]._id).toBeDefined();
  });

  it('returns empty array when no roles exist', async () => {
    const roles = await listRoles();
    expect(roles).toEqual([]);
  });

  it('returns undefined description for pre-existing roles without the field', async () => {
    await Role.collection.insertOne({ name: 'legacy', permissions: {} });

    const roles = await listRoles();

    expect(roles).toHaveLength(1);
    expect(roles[0].name).toBe('legacy');
    expect(roles[0].description).toBeUndefined();
  });
});

describe('countRoles', () => {
  beforeEach(async () => {
    await Role.deleteMany({});
  });

  it('returns the total number of roles', async () => {
    await Role.create([
      { name: 'a', permissions: {} },
      { name: 'b', permissions: {} },
      { name: 'c', permissions: {} },
    ]);

    expect(await countRoles()).toBe(3);
  });

  it('returns 0 when no roles exist', async () => {
    expect(await countRoles()).toBe(0);
  });
});

describe('createRoleByName - duplicate key race', () => {
  beforeEach(async () => {
    await Role.deleteMany({});
  });

  it('throws RoleConflictError on concurrent insert (11000)', async () => {
    await createRoleByName({ name: 'editor' });

    const insertSpy = jest.spyOn(Role.prototype, 'save').mockImplementationOnce(() => {
      const err = new Error('E11000 duplicate key error') as Error & { code: number };
      err.code = 11000;
      throw err;
    });

    await expect(createRoleByName({ name: 'editor2' })).rejects.toThrow(/already exists/);

    insertSpy.mockRestore();
  });
});
