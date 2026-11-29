import { Types } from 'mongoose';
import { PermissionTypes, PrincipalType, SystemRoles } from 'librechat-data-provider';
import type { IRole, ISystemGrant, IUser } from '@librechat/data-schemas';
import type { ClientSession } from 'mongoose';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import type { AdminRolesDeps } from './roles';
import { createAdminRolesHandlers, createRolePermissionsUpdateHandler } from './roles';

const { RoleConflictError } = jest.requireActual('@librechat/data-schemas');
const { logger } = jest.requireMock('@librechat/data-schemas');

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const validUserId = new Types.ObjectId().toString();
const mockTransactionSession = {} as ClientSession;

function mockRole(overrides: Partial<IRole> = {}): IRole {
  return {
    _id: new Types.ObjectId(),
    name: 'editor',
    description: 'Can edit content',
    permissions: {},
    ...overrides,
  } as IRole;
}

function mockUser(overrides: Partial<IUser> = {}): IUser {
  return {
    _id: new Types.ObjectId(validUserId),
    name: 'Test User',
    email: 'test@example.com',
    avatar: 'https://example.com/avatar.png',
    role: 'editor',
    ...overrides,
  } as IUser;
}

function mockGrant(overrides: Partial<ISystemGrant> = {}): ISystemGrant {
  return {
    _id: new Types.ObjectId(),
    principalType: PrincipalType.ROLE,
    principalId: 'editor',
    capability: 'manage:users',
    grantedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  } as ISystemGrant;
}

function createReqRes(
  overrides: {
    params?: Record<string, string>;
    query?: Record<string, string>;
    body?: Record<string, unknown>;
    user?: { _id: Types.ObjectId; role: string; tenantId?: string };
  } = {},
) {
  const req = {
    params: overrides.params ?? {},
    query: overrides.query ?? {},
    body: overrides.body ?? {},
    user: overrides.user,
  } as unknown as ServerRequest;

  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const res = { status, json } as unknown as Response;

  return { req, res, status, json };
}

function createDeps(overrides: Partial<AdminRolesDeps> = {}): AdminRolesDeps {
  return {
    listRoles: jest.fn().mockResolvedValue([]),
    countRoles: jest.fn().mockResolvedValue(0),
    getRoleByName: jest.fn().mockResolvedValue(null),
    getRoleById: jest.fn().mockResolvedValue(null),
    createRoleByName: jest.fn().mockResolvedValue(mockRole()),
    updateRoleByName: jest.fn().mockResolvedValue(mockRole()),
    updateRoleById: jest.fn().mockResolvedValue(mockRole()),
    renameRoleById: jest.fn().mockResolvedValue(mockRole({ name: 'renamed' })),
    renameRoleByName: jest.fn().mockResolvedValue(mockRole({ name: 'renamed' })),
    updateAccessPermissions: jest.fn().mockResolvedValue(undefined),
    deleteRoleByName: jest.fn().mockImplementation(async (_name, _roleId, options) => {
      try {
        await options?.prepare?.();
        await options?.cascade?.(mockTransactionSession);
      } catch (cause) {
        throw Object.assign(new Error('Role deletion transaction was aborted', { cause }), {
          code: 'ROLE_DELETION_TRANSACTION_ABORTED',
          mutationMayHaveCommitted: false,
        });
      }
      return mockRole();
    }),
    findUser: jest.fn().mockResolvedValue(null),
    updateUsersRoleByIds: jest.fn().mockResolvedValue(undefined),
    findUserIdsByRole: jest.fn().mockResolvedValue([]),
    listUsersByRole: jest.fn().mockResolvedValue([]),
    countUsersByRole: jest.fn().mockResolvedValue(0),
    listUsersByRoleId: jest.fn().mockResolvedValue([]),
    countUsersByRoleId: jest.fn().mockResolvedValue(2),
    roleAllowsMemberScope: jest
      .fn()
      .mockImplementation(async (roleId, tenantId) => tenantId === 'tenant-2'),
    countRolesByNameInScope: jest.fn().mockResolvedValue(1),
    countUsersByRoleInScope: jest.fn().mockResolvedValue(2),
    deleteConfig: jest.fn().mockResolvedValue(null),
    deleteAclEntries: jest.fn().mockResolvedValue(undefined),
    deleteGrantsForPrincipal: jest.fn().mockResolvedValue([]),
    prepareAuditLogIndexes: jest.fn().mockResolvedValue(undefined),
    invalidatePromptGroupAccessContext: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe('createAdminRolesHandlers', () => {
  describe('listRoles', () => {
    it('returns paginated roles with 200', async () => {
      const roles = [mockRole()];
      const deps = createDeps({
        listRoles: jest.fn().mockResolvedValue(roles),
        countRoles: jest.fn().mockResolvedValue(1),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes();

      await handlers.listRoles(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({
        roles: [{ ...roles[0], scope: 'system' }],
        total: 1,
        limit: 50,
        offset: 0,
      });
      expect(deps.listRoles).toHaveBeenCalledWith({ limit: 50, offset: 0 });
    });

    it('labels tenant-scoped roles distinctly from system roles', async () => {
      const roles = [mockRole({ tenantId: 'tenant-2' }), mockRole()];
      const deps = createDeps({ listRoles: jest.fn().mockResolvedValue(roles) });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, json } = createReqRes();

      await handlers.listRoles(req, res);

      expect(json).toHaveBeenCalledWith({
        roles: [
          { ...roles[0], scope: 'tenant' },
          { ...roles[1], scope: 'system' },
        ],
        total: 0,
        limit: 50,
        offset: 0,
      });
    });

    it('passes custom limit and offset from query', async () => {
      const deps = createDeps({
        countRoles: jest.fn().mockResolvedValue(100),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        query: { limit: '25', offset: '50' },
      });

      await handlers.listRoles(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({ roles: [], total: 100, limit: 25, offset: 50 });
      expect(deps.listRoles).toHaveBeenCalledWith({ limit: 25, offset: 50 });
    });

    it('clamps limit to 200', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res } = createReqRes({ query: { limit: '999' } });

      await handlers.listRoles(req, res);

      expect(deps.listRoles).toHaveBeenCalledWith({ limit: 200, offset: 0 });
    });

    it('clamps negative offset to 0', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res } = createReqRes({ query: { offset: '-5' } });

      await handlers.listRoles(req, res);

      expect(deps.listRoles).toHaveBeenCalledWith({ limit: 50, offset: 0 });
    });

    it('treats non-numeric limit as default', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res } = createReqRes({ query: { limit: 'abc' } });

      await handlers.listRoles(req, res);

      expect(deps.listRoles).toHaveBeenCalledWith({ limit: 50, offset: 0 });
    });

    it('clamps limit=0 to 1', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res } = createReqRes({ query: { limit: '0' } });

      await handlers.listRoles(req, res);

      expect(deps.listRoles).toHaveBeenCalledWith({ limit: 1, offset: 0 });
    });

    it('truncates float offset to integer', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res } = createReqRes({ query: { offset: '1.7' } });

      await handlers.listRoles(req, res);

      expect(deps.listRoles).toHaveBeenCalledWith({ limit: 50, offset: 1 });
    });

    it('returns 500 on error', async () => {
      const deps = createDeps({ listRoles: jest.fn().mockRejectedValue(new Error('db down')) });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes();

      await handlers.listRoles(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({ error: 'Failed to list roles' });
    });
  });

  describe('getRole', () => {
    it('returns role with 200', async () => {
      const role = mockRole();
      const deps = createDeps({ getRoleByName: jest.fn().mockResolvedValue(role) });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { name: 'editor' } });

      await handlers.getRole(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({ role });
    });

    it('returns 404 when role not found', async () => {
      const deps = createDeps({ getRoleByName: jest.fn().mockResolvedValue(null) });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { name: 'nonexistent' } });

      await handlers.getRole(req, res);

      expect(status).toHaveBeenCalledWith(404);
      expect(json).toHaveBeenCalledWith({ error: 'Role not found' });
    });

    it('returns an actionable conflict when deletion partially completed and can be retried', async () => {
      const conflict = new RoleConflictError(
        'Role "editor" changed during deletion. Its users were moved to USER; retry deletion.',
      );
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        deleteRoleByName: jest.fn().mockRejectedValue(conflict),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { name: 'editor' } });

      await handlers.deleteRole(req, res);

      expect(status).toHaveBeenCalledWith(409);
      expect(json).toHaveBeenCalledWith({ error: conflict.message });
    });

    it('returns 500 on error', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockRejectedValue(new Error('db down')),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { name: 'editor' } });

      await handlers.getRole(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({ error: 'Failed to get role' });
    });
  });

  describe('getRoleById', () => {
    it('returns the requested role by stable id', async () => {
      const role = mockRole({ tenantId: 'tenant-2' });
      const deps = createDeps({ getRoleById: jest.fn().mockResolvedValue(role) });
      const handlers = createAdminRolesHandlers(deps);
      const roleId = role._id.toString();
      const { req, res, status, json } = createReqRes({ params: { roleId } });

      await handlers.getRoleById(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(deps.getRoleById).toHaveBeenCalledWith(roleId);
      expect(json).toHaveBeenCalledWith({ role });
    });

    it('rejects malformed role ids without querying by name', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { roleId: 'USER' } });

      await handlers.getRoleById(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(deps.getRoleById).not.toHaveBeenCalled();
      expect(deps.getRoleByName).not.toHaveBeenCalled();
      expect(json).toHaveBeenCalledWith({ error: 'Invalid role id' });
    });
  });

  describe('updateRoleById', () => {
    it('rejects a missing request body as a client error', async () => {
      const role = mockRole();
      const deps = createDeps({ getRoleById: jest.fn().mockResolvedValue(role) });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { roleId: role._id.toString() },
        body: [] as unknown as Record<string, unknown>,
      });

      await handlers.updateRoleById(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(deps.getRoleById).not.toHaveBeenCalled();
      expect(json).toHaveBeenCalledWith({ error: 'Role update object is required' });
    });

    it('renames the exact role and its members through the ID-scoped method', async () => {
      const role = mockRole({ tenantId: 'tenant-2' });
      const renamed = mockRole({ ...role, name: 'senior-editor', description: 'Updated' });
      const deps = createDeps({
        getRoleById: jest.fn().mockResolvedValueOnce(role),
        renameRoleById: jest.fn().mockResolvedValue(renamed),
      });
      const handlers = createAdminRolesHandlers(deps);
      const roleId = role._id.toString();
      const { req, res, status, json } = createReqRes({
        params: { roleId },
        body: { name: ' senior-editor ', description: 'Updated' },
      });

      await handlers.updateRoleById(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(deps.renameRoleById).toHaveBeenCalledWith(roleId, 'senior-editor', {
        description: 'Updated',
      });
      expect(deps.updateRoleById).not.toHaveBeenCalled();
      expect(json).toHaveBeenCalledWith({ role: renamed });
    });

    it('prevents renaming a system role through its ID', async () => {
      const role = mockRole({ name: SystemRoles.USER });
      const deps = createDeps({ getRoleById: jest.fn().mockResolvedValue(role) });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { roleId: role._id.toString() },
        body: { name: 'staff' },
      });

      await handlers.updateRoleById(req, res);

      expect(status).toHaveBeenCalledWith(403);
      expect(deps.renameRoleById).not.toHaveBeenCalled();
      expect(json).toHaveBeenCalledWith({ error: 'System role names cannot be changed' });
    });
  });

  describe('updateRolePermissionsById', () => {
    it('notifies Browser access only after the permission mutation commits', async () => {
      const role = mockRole({ permissions: { BROWSER: { USE: true } } } as Partial<IRole>);
      const updated = mockRole({
        ...role,
        permissions: { BROWSER: { USE: false } },
      } as Partial<IRole>);
      const onBrowserAccessMutation = jest.fn().mockResolvedValue(undefined);
      const deps = createDeps({
        getRoleById: jest.fn().mockResolvedValueOnce(role).mockResolvedValueOnce(updated),
        findUserIdsByRole: jest.fn().mockResolvedValue([validUserId]),
        onBrowserAccessMutation,
      });
      const { req, res, status } = createReqRes({
        params: { roleId: role._id.toString() },
        body: { permissions: { BROWSER: { USE: false } } },
      });
      await createAdminRolesHandlers(deps).updateRolePermissionsById(req, res);
      expect(status).toHaveBeenCalledWith(200);
      expect(onBrowserAccessMutation).toHaveBeenCalledWith(req, [validUserId], {
        roleName: role.name,
      });
      expect(jest.mocked(deps.updateAccessPermissions).mock.invocationCallOrder[0]).toBeLessThan(
        onBrowserAccessMutation.mock.invocationCallOrder[0],
      );
    });

    it('does not revoke Browser access when the permission write fails', async () => {
      const role = mockRole({ permissions: { BROWSER: { USE: true } } } as Partial<IRole>);
      const onBrowserAccessMutation = jest.fn();
      const deps = createDeps({
        getRoleById: jest.fn().mockResolvedValue(role),
        updateAccessPermissions: jest.fn().mockRejectedValue(new Error('write failed')),
        onBrowserAccessMutation,
      });
      const { req, res, status } = createReqRes({
        params: { roleId: role._id.toString() },
        body: { permissions: { BROWSER: { USE: false } } },
      });
      await createAdminRolesHandlers(deps).updateRolePermissionsById(req, res);
      expect(status).toHaveBeenCalledWith(500);
      expect(onBrowserAccessMutation).not.toHaveBeenCalled();
    });
    it.each([
      { LEAF_NOTEBOOK: { READ: 'true' } },
      { LEAF_NOTEBOOK: { OWNER_OVERRIDE: true } },
      { LEAF_EMAIL: { CREATE: true } },
      { LEAF_EMAIL: { UPDATE: true } },
      { LEAF_EMAIL: { DELETE: true } },
      { FILEX_FILES: { READ: 'true' } },
      { FILEX_FILES: { UNKNOWN_PERMISSION: true } },
    ])('rejects invalid permissions before writing: %j', async (permissions) => {
      const role = mockRole();
      const deps = createDeps({ getRoleById: jest.fn().mockResolvedValue(role) });
      const { req, res, status } = createReqRes({
        params: { roleId: role._id.toString() },
        body: { permissions },
      });
      await createAdminRolesHandlers(deps).updateRolePermissionsById(req, res);
      expect(status).toHaveBeenCalledWith(400);
      expect(deps.updateAccessPermissions).not.toHaveBeenCalled();
    });

    it('accepts email use and read permissions for the selected role', async () => {
      const role = mockRole({
        permissions: { LEAF_EMAIL: { USE: false, READ: false } },
      } as Partial<IRole>);
      const updatedRole = mockRole({
        ...role,
        permissions: { LEAF_EMAIL: { USE: true, READ: true } },
      } as Partial<IRole>);
      const deps = createDeps({
        getRoleById: jest.fn().mockResolvedValueOnce(role).mockResolvedValueOnce(updatedRole),
        recordAuditEntry: jest.fn().mockResolvedValue(undefined),
      });
      const { req, res, status } = createReqRes({
        params: { roleId: role._id.toString() },
        body: { permissions: { LEAF_EMAIL: { USE: true, READ: true } } },
      });
      await createAdminRolesHandlers(deps).updateRolePermissionsById(req, res);
      expect(status).toHaveBeenCalledWith(200);
      expect(deps.updateAccessPermissions).toHaveBeenCalledWith(
        role.name,
        { LEAF_EMAIL: { USE: true, READ: true } },
        role,
      );
    });

    it.each([PermissionTypes.LEAF_CALENDAR, PermissionTypes.LEAF_MATTER])(
      'allows an administrator to grant %s rights to the selected role',
      async (permissionType) => {
        const role = mockRole({
          permissions: { [permissionType]: { USE: false, READ: false } },
        } as Partial<IRole>);
        const updatedRole = mockRole({
          ...role,
          permissions: { [permissionType]: { USE: true, READ: true } },
        } as Partial<IRole>);
        const deps = createDeps({
          getRoleById: jest.fn().mockResolvedValueOnce(role).mockResolvedValueOnce(updatedRole),
          recordAuditEntry: jest.fn().mockResolvedValue(undefined),
        });
        const { req, res, status } = createReqRes({
          params: { roleId: role._id.toString() },
          body: { permissions: { [permissionType]: { USE: true, READ: true } } },
        });
        await createAdminRolesHandlers(deps).updateRolePermissionsById(req, res);
        expect(status).toHaveBeenCalledWith(200);
        expect(deps.updateAccessPermissions).toHaveBeenCalledWith(
          role.name,
          { [permissionType]: { USE: true, READ: true } },
          role,
        );
      },
    );

    it('allows an unchanged legacy email write bit without enabling a new one', async () => {
      const role = mockRole({
        permissions: { LEAF_EMAIL: { USE: false, READ: false, CREATE: true } },
      } as Partial<IRole>);
      const deps = createDeps({ getRoleById: jest.fn().mockResolvedValue(role) });
      const { req, res, status } = createReqRes({
        params: { roleId: role._id.toString() },
        body: { permissions: { LEAF_EMAIL: { USE: true, READ: true, CREATE: true } } },
      });
      await createAdminRolesHandlers(deps).updateRolePermissionsById(req, res);
      expect(status).toHaveBeenCalledWith(200);
      expect(deps.updateAccessPermissions).toHaveBeenCalledWith(
        role.name,
        { LEAF_EMAIL: { USE: true, READ: true } },
        role,
      );
    });

    it('passes revoked legacy email write bits to the role update', async () => {
      const role = mockRole({
        permissions: { LEAF_EMAIL: { CREATE: true, UPDATE: true, DELETE: true } },
      } as Partial<IRole>);
      const deps = createDeps({ getRoleById: jest.fn().mockResolvedValue(role) });
      const { req, res, status } = createReqRes({
        params: { roleId: role._id.toString() },
        body: { permissions: { LEAF_EMAIL: { CREATE: false, UPDATE: false, DELETE: false } } },
      });
      await createAdminRolesHandlers(deps).updateRolePermissionsById(req, res);
      expect(status).toHaveBeenCalledWith(200);
      expect(deps.updateAccessPermissions).toHaveBeenCalledWith(
        role.name,
        { LEAF_EMAIL: { CREATE: false, UPDATE: false, DELETE: false } },
        role,
      );
    });

    it('writes permissions against the exact role id snapshot', async () => {
      const role = mockRole({
        tenantId: 'tenant-2',
        permissions: { LEAF_NOTEBOOK: { READ: false } },
      } as Partial<IRole>);
      const updatedRole = mockRole({
        ...role,
        permissions: {
          LEAF_NOTEBOOK: { USE: false, READ: true, CREATE: false, UPDATE: false, DELETE: false },
        },
      });
      const deps = createDeps({
        getRoleById: jest.fn().mockResolvedValueOnce(role).mockResolvedValueOnce(updatedRole),
        recordAuditEntry: jest.fn().mockResolvedValue(undefined),
      });
      const handlers = createAdminRolesHandlers(deps);
      const roleId = role._id.toString();
      const { req, res, status, json } = createReqRes({
        params: { roleId },
        body: { permissions: { LEAF_NOTEBOOK: { READ: true } } },
        user: { _id: new Types.ObjectId(), role: SystemRoles.ADMIN },
      });

      await handlers.updateRolePermissionsById(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(deps.updateAccessPermissions).toHaveBeenCalledWith(
        role.name,
        { LEAF_NOTEBOOK: { READ: true } },
        role,
      );
      expect(deps.getRoleByName).not.toHaveBeenCalled();
      expect(deps.recordAuditEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'role.permissions_updated',
          metadata: expect.objectContaining({ roleId }),
        }),
      );
      expect(json).toHaveBeenCalledWith({ role: updatedRole });
    });

    it('rejects a missing request body as a client error', async () => {
      const role = mockRole();
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { roleId: role._id.toString() },
        body: [] as unknown as Record<string, unknown>,
      });

      await handlers.updateRolePermissionsById(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(deps.getRoleById).not.toHaveBeenCalled();
      expect(json).toHaveBeenCalledWith({ error: 'permissions object is required' });
    });
  });

  describe('createRole', () => {
    it('creates role and returns 201', async () => {
      const role = mockRole();
      const deps = createDeps({ createRoleByName: jest.fn().mockResolvedValue(role) });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        body: { name: 'editor', description: 'Can edit' },
      });

      await handlers.createRole(req, res);

      expect(status).toHaveBeenCalledWith(201);
      expect(json).toHaveBeenCalledWith({ role });
      expect(deps.createRoleByName).toHaveBeenCalledWith({
        name: 'editor',
        description: 'Can edit',
        permissions: {},
      });
    });

    it('passes provided permissions to createRoleByName', async () => {
      const perms = { chat: { read: true, write: false } } as unknown as IRole['permissions'];
      const role = mockRole({ permissions: perms });
      const deps = createDeps({ createRoleByName: jest.fn().mockResolvedValue(role) });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        body: { name: 'editor', permissions: perms },
      });

      await handlers.createRole(req, res);

      expect(status).toHaveBeenCalledWith(201);
      expect(json).toHaveBeenCalledWith({ role });
      expect(deps.createRoleByName).toHaveBeenCalledWith({
        name: 'editor',
        permissions: perms,
      });
    });

    it('returns 400 when name is missing', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({ body: {} });

      await handlers.createRole(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'name is required' });
      expect(deps.createRoleByName).not.toHaveBeenCalled();
    });

    it('returns 400 when name is whitespace-only', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({ body: { name: '   ' } });

      await handlers.createRole(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'name is required' });
    });

    it('returns 400 when name contains control characters', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({ body: { name: 'bad\x00name' } });

      await handlers.createRole(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'name contains invalid characters' });
      expect(deps.createRoleByName).not.toHaveBeenCalled();
    });

    it('returns 400 when name is a reserved path segment', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({ body: { name: 'members' } });

      await handlers.createRole(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'name is a reserved path segment' });
      expect(deps.createRoleByName).not.toHaveBeenCalled();
    });

    it('returns 400 when name exceeds max length', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        body: { name: 'a'.repeat(501) },
      });

      await handlers.createRole(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'name must not exceed 500 characters' });
      expect(deps.createRoleByName).not.toHaveBeenCalled();
    });

    it('returns 400 when description exceeds max length', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        body: { name: 'editor', description: 'a'.repeat(2001) },
      });

      await handlers.createRole(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({
        error: 'description must not exceed 2000 characters',
      });
      expect(deps.createRoleByName).not.toHaveBeenCalled();
    });

    it('returns 409 when role already exists', async () => {
      const deps = createDeps({
        createRoleByName: jest
          .fn()
          .mockRejectedValue(new RoleConflictError('Role "editor" already exists')),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({ body: { name: 'editor' } });

      await handlers.createRole(req, res);

      expect(status).toHaveBeenCalledWith(409);
      expect(json).toHaveBeenCalledWith({ error: 'Role "editor" already exists' });
    });

    it('returns 409 when name is reserved system role', async () => {
      const deps = createDeps({
        createRoleByName: jest
          .fn()
          .mockRejectedValue(
            new RoleConflictError('Cannot create role with reserved system name: ADMIN'),
          ),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({ body: { name: 'ADMIN' } });

      await handlers.createRole(req, res);

      expect(status).toHaveBeenCalledWith(409);
      expect(json).toHaveBeenCalledWith({
        error: 'Cannot create role with reserved system name: ADMIN',
      });
    });

    it('returns 500 on unexpected error', async () => {
      const deps = createDeps({
        createRoleByName: jest.fn().mockRejectedValue(new Error('db crash')),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({ body: { name: 'editor' } });

      await handlers.createRole(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({ error: 'Failed to create role' });
    });

    it('does not classify unrelated errors as 409', async () => {
      const deps = createDeps({
        createRoleByName: jest
          .fn()
          .mockRejectedValue(new Error('Disk space reserved for system use')),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status } = createReqRes({ body: { name: 'test' } });

      await handlers.createRole(req, res);

      expect(status).toHaveBeenCalledWith(500);
    });

    it('returns 400 when description is not a string', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        body: { name: 'editor', description: 123 },
      });

      await handlers.createRole(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'description must be a string' });
      expect(deps.createRoleByName).not.toHaveBeenCalled();
    });

    it('returns 400 when permissions is an array', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        body: { name: 'editor', permissions: [1, 2, 3] },
      });

      await handlers.createRole(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'permissions must be an object' });
      expect(deps.createRoleByName).not.toHaveBeenCalled();
    });
  });

  describe('updateRole', () => {
    it('updates role and returns 200', async () => {
      const role = mockRole({ name: 'senior-editor' });
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValueOnce(mockRole()).mockResolvedValueOnce(null),
        renameRoleByName: jest.fn().mockResolvedValue(role),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: { name: 'senior-editor' },
      });

      await handlers.updateRole(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({ role });
      expect(deps.renameRoleByName).toHaveBeenCalledWith('editor', 'senior-editor', undefined);
    });

    it('writes and audits nothing when the description already matches', async () => {
      const recordAuditEntry = jest.fn().mockResolvedValue(undefined);
      const deps = createDeps({
        recordAuditEntry,
        getRoleByName: jest.fn().mockResolvedValue(mockRole({ description: 'Can edit content' })),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status } = createReqRes({
        params: { name: 'editor' },
        body: { description: 'Can edit content' },
        user: { _id: new Types.ObjectId(), role: 'admin' },
      });

      await handlers.updateRole(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(deps.updateRoleByName).not.toHaveBeenCalled();
      expect(recordAuditEntry).not.toHaveBeenCalled();
    });

    it('trims name before storage', async () => {
      const role = mockRole({ name: 'trimmed' });
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValueOnce(mockRole()).mockResolvedValueOnce(null),
        renameRoleByName: jest.fn().mockResolvedValue(role),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res } = createReqRes({
        params: { name: 'editor' },
        body: { name: '  trimmed  ' },
      });

      await handlers.updateRole(req, res);

      expect(deps.renameRoleByName).toHaveBeenCalledWith('editor', 'trimmed', undefined);
    });

    it('uses the coordinated data method to rename the role and its members', async () => {
      const role = mockRole({ name: 'new-name' });
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValueOnce(mockRole()).mockResolvedValueOnce(null),
        renameRoleByName: jest.fn().mockResolvedValue(role),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status } = createReqRes({
        params: { name: 'editor' },
        body: { name: 'new-name' },
      });

      await handlers.updateRole(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(deps.renameRoleByName).toHaveBeenCalledWith('editor', 'new-name', undefined);
      expect(deps.updateUsersRoleByIds).not.toHaveBeenCalled();
    });

    it('returns a failure when coordinated rename fails', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValueOnce(mockRole()).mockResolvedValueOnce(null),
        renameRoleByName: jest.fn().mockRejectedValue(new Error('rename failed')),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status } = createReqRes({
        params: { name: 'editor' },
        body: { name: 'new-name' },
      });

      await handlers.updateRole(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(deps.updateRoleByName).not.toHaveBeenCalled();
      expect(deps.updateUsersRoleByIds).not.toHaveBeenCalled();
    });

    it('does not migrate users when name unchanged', async () => {
      const role = mockRole({ description: 'updated' });
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        updateRoleByName: jest.fn().mockResolvedValue(role),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res } = createReqRes({
        params: { name: 'editor' },
        body: { description: 'updated' },
      });

      await handlers.updateRole(req, res);

      expect(deps.renameRoleByName).not.toHaveBeenCalled();
    });

    it('renames and updates description in a single request', async () => {
      const role = mockRole({ name: 'senior-editor', description: 'Updated desc' });
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValueOnce(mockRole()).mockResolvedValueOnce(null),
        renameRoleByName: jest.fn().mockResolvedValue(role),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: { name: 'senior-editor', description: 'Updated desc' },
      });

      await handlers.updateRole(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({ role });
      expect(deps.renameRoleByName).toHaveBeenCalledWith('editor', 'senior-editor', {
        description: 'Updated desc',
      });
    });

    it('returns 403 when renaming a system role', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: SystemRoles.ADMIN },
        body: { name: 'custom-admin' },
      });

      await handlers.updateRole(req, res);

      expect(status).toHaveBeenCalledWith(403);
      expect(json).toHaveBeenCalledWith({ error: 'Cannot rename system role' });
      expect(deps.getRoleByName).not.toHaveBeenCalled();
    });

    it('returns 403 when renaming to a system role name', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: { name: SystemRoles.ADMIN },
      });

      await handlers.updateRole(req, res);

      expect(status).toHaveBeenCalledWith(403);
      expect(json).toHaveBeenCalledWith({ error: 'Cannot use a reserved system role name' });
    });

    it('returns 409 when target name already exists', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: { name: 'viewer' },
      });

      await handlers.updateRole(req, res);

      expect(status).toHaveBeenCalledWith(409);
      expect(json).toHaveBeenCalledWith({ error: 'Role "viewer" already exists' });
    });

    it('returns 400 when name is empty string', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: { name: '' },
      });

      await handlers.updateRole(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'name must be a non-empty string' });
      expect(deps.getRoleByName).not.toHaveBeenCalled();
    });

    it('returns 400 when name is whitespace-only', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: { name: '   ' },
      });

      await handlers.updateRole(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'name must be a non-empty string' });
    });

    it('returns 400 when name exceeds max length', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: { name: 'a'.repeat(501) },
      });

      await handlers.updateRole(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'name must not exceed 500 characters' });
      expect(deps.getRoleByName).not.toHaveBeenCalled();
    });

    it('returns 404 when role not found', async () => {
      const deps = createDeps({ getRoleByName: jest.fn().mockResolvedValue(null) });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'nonexistent' },
        body: { description: 'updated' },
      });

      await handlers.updateRole(req, res);

      expect(status).toHaveBeenCalledWith(404);
      expect(json).toHaveBeenCalledWith({ error: 'Role not found' });
    });

    it('returns 404 when updateRoleByName returns null', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        updateRoleByName: jest.fn().mockResolvedValue(null),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: { description: 'updated' },
      });

      await handlers.updateRole(req, res);

      expect(status).toHaveBeenCalledWith(404);
      expect(json).toHaveBeenCalledWith({ error: 'Role not found' });
    });

    it('returns 404 when coordinated rename cannot find the role', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValueOnce(mockRole()).mockResolvedValueOnce(null),
        renameRoleByName: jest.fn().mockResolvedValue(null),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: { name: 'new-name' },
      });

      await handlers.updateRole(req, res);

      expect(status).toHaveBeenCalledWith(404);
      expect(json).toHaveBeenCalledWith({ error: 'Role not found' });
    });

    it('returns 409 when coordinated rename detects a duplicate target', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValueOnce(mockRole()).mockResolvedValueOnce(null),
        renameRoleByName: jest
          .fn()
          .mockRejectedValue(new RoleConflictError('Role "new-name" already exists')),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status } = createReqRes({
        params: { name: 'editor' },
        body: { name: 'new-name' },
      });

      await handlers.updateRole(req, res);

      expect(status).toHaveBeenCalledWith(409);
    });

    it('returns 503 when rename state needs verification', async () => {
      const uncertainError = Object.assign(new Error('secret database diagnostic'), {
        code: 'ROLE_RENAME_STATE_UNCERTAIN',
      });
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValueOnce(mockRole()).mockResolvedValueOnce(null),
        renameRoleByName: jest.fn().mockRejectedValue(uncertainError),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: { name: 'new-name' },
      });

      await handlers.updateRole(req, res);

      expect(status).toHaveBeenCalledWith(503);
      expect(json).toHaveBeenCalledWith({
        error: 'Role rename state could not be confirmed; verify it before retrying',
      });
      expect(JSON.stringify(json.mock.calls)).not.toContain(uncertainError.message);
    });

    it('returns 400 when description exceeds max length', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: { description: 'a'.repeat(2001) },
      });

      await handlers.updateRole(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({
        error: 'description must not exceed 2000 characters',
      });
      expect(deps.getRoleByName).not.toHaveBeenCalled();
    });

    it('returns 500 on unexpected error', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        updateRoleByName: jest.fn().mockRejectedValue(new Error('db error')),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: { description: 'updated' },
      });

      await handlers.updateRole(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({ error: 'Failed to update role' });
    });

    it('returns existing role early when update body has no changes', async () => {
      const role = mockRole();
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(role),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: {},
      });

      await handlers.updateRole(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({ role });
      expect(deps.updateRoleByName).not.toHaveBeenCalled();
    });

    it('rejects invalid description before making DB calls', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: { description: 123 },
      });

      await handlers.updateRole(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'description must be a string' });
      expect(deps.getRoleByName).not.toHaveBeenCalled();
    });
  });

  describe('deleteRole', () => {
    const deleteDeps = (overrides: Partial<AdminRolesDeps> = {}) =>
      createDeps({ getRoleByName: jest.fn().mockResolvedValue(mockRole()), ...overrides });

    it('deletes role and returns 200', async () => {
      const deps = deleteDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { name: 'editor' } });

      await handlers.deleteRole(req, res);

      expect(deps.getRoleByName).toHaveBeenCalledWith('editor');
      expect(deps.deleteRoleByName).toHaveBeenCalledWith('editor', expect.any(Types.ObjectId), {
        prepare: expect.any(Function),
        cascade: expect.any(Function),
      });
      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({ success: true });
    });

    it('passes all related cleanup through the role transaction callback', async () => {
      let finishConfigCleanup!: () => void;
      let signalCleanupStarted!: () => void;
      let roleExists = true;
      const configCleanup = new Promise<void>((resolve) => {
        finishConfigCleanup = resolve;
      });
      const cleanupStarted = new Promise<void>((resolve) => {
        signalCleanupStarted = resolve;
      });
      const deps = createDeps({
        getRoleByName: jest.fn().mockImplementation(async () => (roleExists ? mockRole() : null)),
        createRoleByName: jest.fn().mockImplementation(async (roleData) => {
          if (roleExists) {
            throw new RoleConflictError('Role "editor" already exists');
          }
          roleExists = true;
          return mockRole(roleData);
        }),
        deleteRoleByName: jest.fn().mockImplementation(async (_name, _roleId, options) => {
          await options?.prepare?.();
          await options?.cascade?.(mockTransactionSession);
          if (!roleExists) return null;
          roleExists = false;
          return mockRole();
        }),
        deleteConfig: jest.fn(() => {
          signalCleanupStarted();
          return configCleanup.then(() => null);
        }),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { name: 'editor' } });

      const deletion = handlers.deleteRole(req, res);
      await cleanupStarted;

      expect(deps.deleteRoleByName).toHaveBeenCalledTimes(1);
      expect(deps.deleteConfig).toHaveBeenCalledWith(
        PrincipalType.ROLE,
        'editor',
        mockTransactionSession,
      );
      finishConfigCleanup();
      await deletion;

      expect(roleExists).toBe(false);
      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({ success: true });
      expect(deps.deleteRoleByName).toHaveBeenCalledWith('editor', expect.any(Types.ObjectId), {
        prepare: expect.any(Function),
        cascade: expect.any(Function),
      });
      expect(deps.deleteAclEntries).toHaveBeenCalledWith(
        {
          principalType: PrincipalType.ROLE,
          principalId: 'editor',
        },
        { session: mockTransactionSession },
      );
      expect(deps.deleteGrantsForPrincipal).toHaveBeenCalledWith(PrincipalType.ROLE, 'editor', {
        tenantId: undefined,
        session: mockTransactionSession,
      });
    });

    it('passes tenantId to grant cleanup', async () => {
      const deps = deleteDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status } = createReqRes({
        params: { name: 'editor' },
        user: { _id: new Types.ObjectId(), role: 'admin', tenantId: 'tenant-1' },
      });

      await handlers.deleteRole(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(deps.deleteGrantsForPrincipal).toHaveBeenCalledWith(PrincipalType.ROLE, 'editor', {
        tenantId: 'tenant-1',
        session: mockTransactionSession,
      });
    });

    it('passes the exact role identity read by the handler into the delete precondition', async () => {
      const role = mockRole();
      const deps = createDeps({ getRoleByName: jest.fn().mockResolvedValue(role) });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status } = createReqRes({ params: { name: 'editor' } });

      await handlers.deleteRole(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(deps.deleteRoleByName).toHaveBeenCalledWith('editor', role._id, {
        prepare: expect.any(Function),
        cascade: expect.any(Function),
      });
    });

    it('does not clean up when role not found', async () => {
      const deps = deleteDeps({ getRoleByName: jest.fn().mockResolvedValue(null) });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status } = createReqRes({ params: { name: 'nonexistent' } });

      await handlers.deleteRole(req, res);

      expect(status).toHaveBeenCalledWith(404);
      expect(deps.deleteRoleByName).not.toHaveBeenCalled();
      expect(deps.deleteConfig).not.toHaveBeenCalled();
      expect(deps.deleteAclEntries).not.toHaveBeenCalled();
      expect(deps.deleteGrantsForPrincipal).not.toHaveBeenCalled();
      expect(deps.deleteRoleByName).not.toHaveBeenCalled();
    });

    it('does not expose transaction abort diagnostics', async () => {
      const transactionError = Object.assign(new Error('secret transaction diagnostic'), {
        code: 'ROLE_DELETION_TRANSACTION_ABORTED',
      });
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        deleteRoleByName: jest.fn().mockRejectedValue(transactionError),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        user: { _id: new Types.ObjectId(), role: 'admin' },
      });

      await handlers.deleteRole(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({
        code: 'ROLE_DELETION_TRANSACTION_ABORTED',
        error: 'Role deletion transaction was aborted',
        success: false,
        role: { name: 'editor', state: 'present' },
      });
      expect(JSON.stringify(json.mock.calls)).not.toContain(transactionError.message);
    });

    it('reports a transaction abort when related grant deletion fails', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        deleteGrantsForPrincipal: jest.fn().mockRejectedValue(new Error('cleanup failed')),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        user: { _id: new Types.ObjectId(), role: 'admin' },
      });

      await handlers.deleteRole(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({
        code: 'ROLE_DELETION_TRANSACTION_ABORTED',
        error: 'Role deletion transaction was aborted',
        success: false,
        role: { name: 'editor', state: 'present' },
      });
      expect(deps.deleteRoleByName).toHaveBeenCalledTimes(1);
      expect(deps.deleteConfig).toHaveBeenCalledWith(
        PrincipalType.ROLE,
        'editor',
        mockTransactionSession,
      );
      expect(deps.deleteAclEntries).toHaveBeenCalledWith(
        { principalType: PrincipalType.ROLE, principalId: 'editor' },
        { session: mockTransactionSession },
      );
    });

    it('aborts the transaction when related ACL cleanup fails', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        deleteAclEntries: jest.fn().mockRejectedValue(new Error('acl cleanup failed')),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        user: { _id: new Types.ObjectId(), role: 'admin' },
      });

      await handlers.deleteRole(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({
        code: 'ROLE_DELETION_TRANSACTION_ABORTED',
        error: 'Role deletion transaction was aborted',
        success: false,
        role: { name: 'editor', state: 'present' },
      });
      expect(deps.deleteRoleByName).toHaveBeenCalledTimes(1);
      expect(deps.deleteConfig).toHaveBeenCalledWith(
        PrincipalType.ROLE,
        'editor',
        mockTransactionSession,
      );
      expect(deps.deleteAclEntries).toHaveBeenCalledTimes(1);
      expect(deps.deleteGrantsForPrincipal).not.toHaveBeenCalled();
    });

    it('does not write grant audits unless the audit writer returns a record', async () => {
      const grant = mockGrant({ tenantId: 'tenant-1' });
      const recordAuditEntry = jest.fn(async (entry) =>
        entry.action === 'grant.removed' ? null : { _id: new Types.ObjectId() },
      );
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        deleteGrantsForPrincipal: jest.fn().mockResolvedValue([grant]),
        recordAuditEntry,
      });
      const handlers = createAdminRolesHandlers(deps);
      const userId = new Types.ObjectId();
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        user: { _id: userId, role: 'admin', tenantId: 'tenant-1' },
      });

      await handlers.deleteRole(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith(
        expect.objectContaining({
          code: 'ROLE_DELETION_TRANSACTION_ABORTED',
          success: false,
          role: { name: 'editor', state: 'present' },
        }),
      );
      expect(recordAuditEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'grant.removed',
          target: expect.objectContaining({ id: 'editor' }),
        }),
        { failClosed: true, session: mockTransactionSession },
      );
    });

    it('emits a grant.removed audit entry for each grant removed by the cascade', async () => {
      const recordAuditEntry = jest.fn().mockResolvedValue({ _id: new Types.ObjectId() });
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        findUserIdsByRole: jest.fn().mockResolvedValue(['u1', 'u2']),
        deleteGrantsForPrincipal: jest
          .fn()
          .mockResolvedValue([
            mockGrant({ capability: 'manage:users', tenantId: 'tenant-1' }),
            mockGrant({ capability: 'read:users', tenantId: 'tenant-1' }),
          ]),
        recordAuditEntry,
      });
      const handlers = createAdminRolesHandlers(deps);
      const userId = new Types.ObjectId();
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        user: { _id: userId, role: 'admin', tenantId: 'tenant-1' },
      });

      await handlers.deleteRole(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({
        success: true,
        audit: { state: 'recorded', attemptedEntries: 2, failedEntries: 0 },
      });
      expect(recordAuditEntry).toHaveBeenCalledTimes(5);
      expect(recordAuditEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'grant.removed',
          actor: expect.objectContaining({ type: 'user', id: userId.toString() }),
          target: { type: PrincipalType.ROLE, id: 'editor', name: 'editor' },
          metadata: { capability: 'manage:users' },
          tenantId: 'tenant-1',
        }),
        { failClosed: true, session: mockTransactionSession },
      );
      expect(recordAuditEntry).toHaveBeenLastCalledWith(
        expect.objectContaining({
          action: 'role.deleted',
          outcome: 'success',
          target: { type: 'role', id: 'editor', name: 'editor' },
          metadata: { grantsRemoved: 2, membersReassigned: 2 },
          tenantId: 'tenant-1',
        }),
      );
    });

    it('aborts the transaction when a grant audit writer returns no record', async () => {
      const grant = mockGrant({ tenantId: 'tenant-1' });
      const recordAuditEntry = jest.fn(async (entry) =>
        entry.action === 'grant.removed' ? null : { _id: new Types.ObjectId() },
      );
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        deleteGrantsForPrincipal: jest.fn().mockResolvedValue([grant]),
        recordAuditEntry,
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        user: { _id: new Types.ObjectId(), role: 'admin', tenantId: 'tenant-1' },
      });

      await handlers.deleteRole(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith(
        expect.objectContaining({
          code: 'ROLE_DELETION_TRANSACTION_ABORTED',
          success: false,
          role: { name: 'editor', state: 'present' },
        }),
      );
      expect(recordAuditEntry).toHaveBeenCalledWith(expect.any(Object), {
        failClosed: true,
        session: mockTransactionSession,
      });
      expect(deps.deleteRoleByName).toHaveBeenCalledTimes(1);
    });

    it('does not retry automatically when the grant audit result is uncertain', async () => {
      const recordAuditEntry = jest.fn(async (entry) => {
        if (entry.action === 'grant.removed') {
          throw new Error('audit write outcome unknown');
        }
        return { _id: new Types.ObjectId() };
      });
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        deleteGrantsForPrincipal: jest
          .fn()
          .mockResolvedValue([mockGrant({ tenantId: 'tenant-1' })]),
        recordAuditEntry,
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        user: { _id: new Types.ObjectId(), role: 'admin', tenantId: 'tenant-1' },
      });

      await handlers.deleteRole(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith(
        expect.objectContaining({
          code: 'ROLE_DELETION_TRANSACTION_ABORTED',
          success: false,
          role: { name: 'editor', state: 'present' },
        }),
      );
      expect(
        recordAuditEntry.mock.calls.filter(([entry]) => entry.action === 'grant.removed'),
      ).toHaveLength(1);
      expect(deps.deleteRoleByName).toHaveBeenCalledTimes(1);
    });

    it('scopes each cascade audit entry to the removed grant’s own tenant', async () => {
      const recordAuditEntry = jest.fn().mockResolvedValue({ _id: new Types.ObjectId() });
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        // a platform admin (no tenantId) deletes a role holding both a
        // platform-level grant and a tenant-scoped one
        deleteGrantsForPrincipal: jest
          .fn()
          .mockResolvedValue([
            mockGrant({ capability: 'read:users' }),
            mockGrant({ capability: 'manage:users', tenantId: 'tenant-x' }),
          ]),
        recordAuditEntry,
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status } = createReqRes({
        params: { name: 'editor' },
        user: { _id: new Types.ObjectId(), role: 'admin' },
      });

      await handlers.deleteRole(req, res);

      expect(status).toHaveBeenCalledWith(200);
      // platform grant → platform chain (tenantId undefined)
      expect(recordAuditEntry).toHaveBeenCalledWith(
        expect.objectContaining({ metadata: { capability: 'read:users' }, tenantId: undefined }),
        { failClosed: true, session: mockTransactionSession },
      );
      // tenant grant → that tenant's chain, not the caller's (undefined) scope
      expect(recordAuditEntry).toHaveBeenCalledWith(
        expect.objectContaining({ metadata: { capability: 'manage:users' }, tenantId: 'tenant-x' }),
        { failClosed: true, session: mockTransactionSession },
      );
    });

    it('records each account reassigned by the deletion before the outcome', async () => {
      const recordAuditEntry = jest.fn().mockResolvedValue(undefined);
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        recordAuditEntry,
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status } = createReqRes({
        params: { name: 'editor' },
        user: { _id: new Types.ObjectId(), role: 'admin' },
      });

      await handlers.deleteRole(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(recordAuditEntry).toHaveBeenLastCalledWith(
        expect.objectContaining({ action: 'role.deleted', outcome: 'success' }),
      );
    });

    it('reports an aborted transaction when related config cleanup fails', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        deleteConfig: jest.fn().mockRejectedValue(new Error('config cleanup failed')),
        deleteAclEntries: jest.fn().mockRejectedValue(new Error('acl cleanup failed')),
        deleteGrantsForPrincipal: jest.fn().mockRejectedValue(new Error('grant cleanup failed')),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { name: 'editor' } });

      await handlers.deleteRole(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({
        code: 'ROLE_DELETION_TRANSACTION_ABORTED',
        error: 'Role deletion transaction was aborted',
        success: false,
        role: { name: 'editor', state: 'present' },
      });
      expect(deps.deleteRoleByName).toHaveBeenCalledTimes(1);
    });

    it('returns 403 for system role', async () => {
      const deps = deleteDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { name: SystemRoles.ADMIN } });

      await handlers.deleteRole(req, res);

      expect(status).toHaveBeenCalledWith(403);
      expect(json).toHaveBeenCalledWith({ error: 'Cannot delete system role' });
      expect(deps.deleteRoleByName).not.toHaveBeenCalled();
    });

    it('returns 404 when role not found', async () => {
      const deps = createDeps({ getRoleByName: jest.fn().mockResolvedValue(null) });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { name: 'nonexistent' } });

      await handlers.deleteRole(req, res);

      expect(status).toHaveBeenCalledWith(404);
      expect(json).toHaveBeenCalledWith({
        code: 'ROLE_NOT_FOUND',
        error: 'Role not found',
        role: { name: 'nonexistent', state: 'absent' },
        accessCache: { state: 'invalidated' },
      });
      expect(deps.invalidatePromptGroupAccessContext).toHaveBeenCalledTimes(1);
    });

    it('repairs the access cache when deletion is retried after commit', async () => {
      const cacheInvalidationFailure = Object.assign(
        new Error('Role "editor" was deleted, but its role cache could not be invalidated'),
        { code: 'ROLE_CACHE_MUTATION_STATE_UNCERTAIN', mutationMayHaveCommitted: true },
      );
      const deps = createDeps({
        getRoleByName: jest
          .fn()
          .mockResolvedValueOnce(mockRole({ name: 'editor' }))
          .mockResolvedValueOnce(null),
        deleteRoleByName: jest.fn().mockRejectedValue(cacheInvalidationFailure),
      });
      const handlers = createAdminRolesHandlers(deps);
      const first = createReqRes({ params: { name: 'editor' } });
      const retry = createReqRes({ params: { name: 'editor' } });

      await handlers.deleteRole(first.req, first.res);
      await handlers.deleteRole(retry.req, retry.res);

      expect(first.status).toHaveBeenCalledWith(503);
      expect(retry.status).toHaveBeenCalledWith(404);
      expect(retry.json).toHaveBeenCalledWith({
        code: 'ROLE_NOT_FOUND',
        error: 'Role not found',
        role: { name: 'editor', state: 'absent' },
        accessCache: { state: 'invalidated' },
      });
      expect(deps.invalidatePromptGroupAccessContext).toHaveBeenCalledTimes(1);
      expect(deps.deleteRoleByName).toHaveBeenCalledTimes(1);
    });

    it('reports prompt-group cache failure and repairs it on DELETE retry after commit', async () => {
      const deps = createDeps({
        getRoleByName: jest
          .fn()
          .mockResolvedValueOnce(mockRole({ name: 'editor' }))
          .mockResolvedValueOnce(null),
        deleteRoleByName: jest.fn().mockResolvedValue(mockRole({ name: 'editor' })),
        invalidatePromptGroupAccessContext: jest
          .fn()
          .mockRejectedValueOnce(new Error('prompt-group cache eviction failed'))
          .mockResolvedValueOnce(undefined),
      });
      const handlers = createAdminRolesHandlers(deps);
      const first = createReqRes({ params: { name: 'editor' } });
      const retry = createReqRes({ params: { name: 'editor' } });

      await handlers.deleteRole(first.req, first.res);
      await handlers.deleteRole(retry.req, retry.res);

      expect(first.status).toHaveBeenCalledWith(503);
      expect(first.json).toHaveBeenCalledWith(
        expect.objectContaining({
          code: 'ROLE_CACHE_INVALIDATION_FAILED',
          success: false,
          role: { name: 'editor', state: 'deleted' },
          accessCache: { state: 'uncertain', retryable: true },
        }),
      );
      expect(retry.status).toHaveBeenCalledWith(404);
      expect(retry.json).toHaveBeenCalledWith({
        code: 'ROLE_NOT_FOUND',
        error: 'Role not found',
        role: { name: 'editor', state: 'absent' },
        accessCache: { state: 'invalidated' },
      });
      expect(deps.invalidatePromptGroupAccessContext).toHaveBeenCalledTimes(2);
      expect(deps.deleteRoleByName).toHaveBeenCalledTimes(1);
    });

    it('returns 500 on error', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        deleteRoleByName: jest.fn().mockRejectedValue(new Error('db down')),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { name: 'editor' } });

      await handlers.deleteRole(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({ error: 'Failed to delete role' });
    });
  });

  describe('getRoleMembers', () => {
    it('returns paginated members with 200', async () => {
      const user = mockUser();
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        listUsersByRole: jest.fn().mockResolvedValue([user]),
        countUsersByRole: jest.fn().mockResolvedValue(1),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { name: 'editor' } });

      await handlers.getRoleMembers(req, res);

      expect(deps.listUsersByRole).toHaveBeenCalledWith('editor', { limit: 50, offset: 0 });
      expect(deps.countUsersByRole).toHaveBeenCalledWith('editor');
      expect(status).toHaveBeenCalledWith(200);
      const response = json.mock.calls[0][0];
      expect(response.members).toHaveLength(1);
      expect(response.members[0]).toEqual({
        userId: validUserId,
        name: 'Test User',
        email: 'test@example.com',
        avatarUrl: 'https://example.com/avatar.png',
      });
      expect(response.total).toBe(1);
      expect(response.limit).toBe(50);
      expect(response.offset).toBe(0);
    });

    it('passes pagination parameters from query', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        countUsersByRole: jest.fn().mockResolvedValue(0),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res } = createReqRes({
        params: { name: 'editor' },
        query: { limit: '10', offset: '20' },
      });

      await handlers.getRoleMembers(req, res);

      expect(deps.listUsersByRole).toHaveBeenCalledWith('editor', { limit: 10, offset: 20 });
    });

    it('clamps limit to 200', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        countUsersByRole: jest.fn().mockResolvedValue(0),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res } = createReqRes({
        params: { name: 'editor' },
        query: { limit: '999' },
      });

      await handlers.getRoleMembers(req, res);

      expect(deps.listUsersByRole).toHaveBeenCalledWith('editor', { limit: 200, offset: 0 });
    });

    it('does not include joinedAt in response', async () => {
      const user = mockUser();
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        listUsersByRole: jest.fn().mockResolvedValue([user]),
        countUsersByRole: jest.fn().mockResolvedValue(1),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, json } = createReqRes({ params: { name: 'editor' } });

      await handlers.getRoleMembers(req, res);

      const member = json.mock.calls[0][0].members[0];
      expect(member).not.toHaveProperty('joinedAt');
    });

    it('returns empty array when no members', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        countUsersByRole: jest.fn().mockResolvedValue(0),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { name: 'editor' } });

      await handlers.getRoleMembers(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({ members: [], total: 0, limit: 50, offset: 0 });
    });

    it('returns 404 when role not found', async () => {
      const deps = createDeps({ getRoleByName: jest.fn().mockResolvedValue(null) });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { name: 'nonexistent' } });

      await handlers.getRoleMembers(req, res);

      expect(status).toHaveBeenCalledWith(404);
      expect(json).toHaveBeenCalledWith({ error: 'Role not found' });
    });

    it('returns 500 on error', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        listUsersByRole: jest.fn().mockRejectedValue(new Error('db down')),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { name: 'editor' } });

      await handlers.getRoleMembers(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({ error: 'Failed to get role members' });
    });
  });

  describe('addRoleMember', () => {
    it('adds member and returns 200', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        findUser: jest.fn().mockResolvedValue(mockUser({ role: 'viewer' })),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: { userId: validUserId },
      });

      await handlers.addRoleMember(req, res);

      expect(deps.updateUsersRoleByIds).toHaveBeenCalledWith([validUserId], 'editor', {
        expectedCurrentRole: 'viewer',
      });
      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({ success: true });
    });

    it('records no membership entry when an overlapping request already moved the user', async () => {
      const recordAuditEntry = jest.fn().mockResolvedValue(undefined);
      const deps = createDeps({
        recordAuditEntry,
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        findUser: jest
          .fn()
          .mockResolvedValueOnce(mockUser({ role: 'viewer' }))
          .mockResolvedValue(mockUser({ role: 'editor' })),
        /** The conditional write detected that the other request won the race. */
        updateUsersRoleByIds: jest.fn().mockRejectedValue(new RoleConflictError('role changed')),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status } = createReqRes({
        params: { name: 'editor' },
        body: { userId: validUserId },
        user: { _id: new Types.ObjectId(), role: 'admin' },
      });

      await handlers.addRoleMember(req, res);

      expect(status).toHaveBeenCalledWith(409);
      expect(recordAuditEntry).not.toHaveBeenCalled();
    });

    it('skips DB write when user already has the target role', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        findUser: jest.fn().mockResolvedValue(mockUser({ role: 'editor' })),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: { userId: validUserId },
      });

      await handlers.addRoleMember(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({ success: true });
      expect(deps.updateUsersRoleByIds).not.toHaveBeenCalled();
    });

    it('returns 400 when userId is missing', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: {},
      });

      await handlers.addRoleMember(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'userId is required' });
    });

    it('returns 400 for invalid ObjectId', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: { userId: 'not-valid' },
      });

      await handlers.addRoleMember(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'Invalid user ID format' });
    });

    it('returns 404 when role not found', async () => {
      const deps = createDeps({ getRoleByName: jest.fn().mockResolvedValue(null) });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'nonexistent' },
        body: { userId: validUserId },
      });

      await handlers.addRoleMember(req, res);

      expect(status).toHaveBeenCalledWith(404);
      expect(json).toHaveBeenCalledWith({ error: 'Role not found' });
    });

    it('returns 404 when user not found', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        findUser: jest.fn().mockResolvedValue(null),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: { userId: validUserId },
      });

      await handlers.addRoleMember(req, res);

      expect(status).toHaveBeenCalledWith(404);
      expect(json).toHaveBeenCalledWith({ error: 'User not found' });
    });

    it('returns 400 when reassigning the last admin to another role', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole({ name: 'editor' })),
        findUser: jest.fn().mockResolvedValue(mockUser({ role: SystemRoles.ADMIN })),
        countUsersByRole: jest.fn().mockResolvedValue(1),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: { userId: validUserId },
      });

      await handlers.addRoleMember(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'Cannot remove the last admin user' });
      expect(deps.updateUsersRoleByIds).not.toHaveBeenCalled();
    });

    it('allows reassigning an admin when multiple admins exist', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole({ name: 'editor' })),
        findUser: jest.fn().mockResolvedValue(mockUser({ role: SystemRoles.ADMIN })),
        countUsersByRole: jest.fn().mockResolvedValue(3),
        updateUsersRoleByIds: jest.fn().mockResolvedValue(undefined),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status } = createReqRes({
        params: { name: 'editor' },
        body: { userId: validUserId },
      });

      await handlers.addRoleMember(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(deps.updateUsersRoleByIds).toHaveBeenCalledWith([validUserId], 'editor', {
        expectedCurrentRole: SystemRoles.ADMIN,
        minimumRemainingInRole: 1,
      });
    });

    it('returns a conflict if the last-admin guard changes before reassignment', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole({ name: 'editor' })),
        findUser: jest.fn().mockResolvedValue(mockUser({ role: SystemRoles.ADMIN })),
        countUsersByRole: jest.fn().mockResolvedValue(2),
        updateUsersRoleByIds: jest
          .fn()
          .mockRejectedValue(new RoleConflictError('Cannot move users; an admin must remain')),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: { userId: validUserId },
      });

      await handlers.addRoleMember(req, res);

      expect(deps.updateUsersRoleByIds).toHaveBeenCalledTimes(1);
      expect(deps.updateUsersRoleByIds).toHaveBeenCalledWith([validUserId], 'editor', {
        expectedCurrentRole: SystemRoles.ADMIN,
        minimumRemainingInRole: 1,
      });
      expect(status).toHaveBeenCalledWith(409);
      expect(json).toHaveBeenCalledWith({ error: 'Cannot move users; an admin must remain' });
    });

    it('returns a conflict if the user role changed after it was read', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole({ name: 'editor' })),
        findUser: jest.fn().mockResolvedValue(mockUser({ role: 'viewer' })),
        updateUsersRoleByIds: jest
          .fn()
          .mockRejectedValue(new RoleConflictError('User assignment changed before update')),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: { userId: validUserId },
      });

      await handlers.addRoleMember(req, res);

      expect(deps.updateUsersRoleByIds).toHaveBeenCalledWith([validUserId], 'editor', {
        expectedCurrentRole: 'viewer',
      });
      expect(status).toHaveBeenCalledWith(409);
      expect(json).toHaveBeenCalledWith({ error: 'User assignment changed before update' });
    });

    it('fails closed with 503 when protected ADMIN changes lack transaction support', async () => {
      const unavailable = Object.assign(new Error('secret MongoDB transaction diagnostic'), {
        code: 'ROLE_SAFETY_UNAVAILABLE',
      });
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole({ name: 'editor' })),
        findUser: jest.fn().mockResolvedValue(mockUser({ role: SystemRoles.ADMIN })),
        countUsersByRole: jest.fn().mockResolvedValue(2),
        updateUsersRoleByIds: jest.fn().mockRejectedValue(unavailable),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: { userId: validUserId },
      });

      await handlers.addRoleMember(req, res);

      expect(status).toHaveBeenCalledWith(503);
      expect(json).toHaveBeenCalledWith({ error: 'Role change could not be completed safely' });
      expect(JSON.stringify(json.mock.calls)).not.toContain(unavailable.message);
    });

    it('returns 403 when adding to a non-ADMIN system role', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: SystemRoles.USER },
        body: { userId: validUserId },
      });

      await handlers.addRoleMember(req, res);

      expect(status).toHaveBeenCalledWith(403);
      expect(json).toHaveBeenCalledWith({
        error: 'Cannot directly assign members to a system role',
      });
      expect(deps.updateUsersRoleByIds).not.toHaveBeenCalled();
    });

    it('allows promoting a non-admin user to the ADMIN role', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole({ name: SystemRoles.ADMIN })),
        findUser: jest.fn().mockResolvedValue(mockUser({ role: 'editor' })),
        updateUsersRoleByIds: jest.fn().mockResolvedValue(undefined),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: SystemRoles.ADMIN },
        body: { userId: validUserId },
      });

      await handlers.addRoleMember(req, res);

      expect(deps.updateUsersRoleByIds).toHaveBeenCalledWith([validUserId], SystemRoles.ADMIN, {
        expectedCurrentRole: 'editor',
      });
      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({ success: true });
    });

    it('returns 500 on unexpected error', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        findUser: jest.fn().mockResolvedValue(mockUser({ role: 'viewer' })),
        updateUsersRoleByIds: jest.fn().mockRejectedValue(new Error('timeout')),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: { userId: validUserId },
      });

      await handlers.addRoleMember(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({ error: 'Failed to add role member' });
    });

    it('returns a conflict when the target role disappears before assignment', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole({ name: 'editor' })),
        findUser: jest.fn().mockResolvedValue(mockUser({ role: 'viewer' })),
        updateUsersRoleByIds: jest
          .fn()
          .mockRejectedValue(new RoleConflictError('Cannot assign users to missing role "editor"')),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor' },
        body: { userId: validUserId },
      });

      await handlers.addRoleMember(req, res);

      expect(status).toHaveBeenCalledWith(409);
      expect(json).toHaveBeenCalledWith({
        error: 'Cannot assign users to missing role "editor"',
      });
    });
  });

  describe('removeRoleMember', () => {
    it('removes member and returns 200', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        findUser: jest.fn().mockResolvedValue(mockUser({ role: 'editor' })),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor', userId: validUserId },
      });

      await handlers.removeRoleMember(req, res);

      expect(deps.updateUsersRoleByIds).toHaveBeenCalledWith([validUserId], SystemRoles.USER, {
        expectedCurrentRole: 'editor',
      });
      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({ success: true });
    });

    it('records no entry when an overlapping request already removed the member', async () => {
      const recordAuditEntry = jest.fn().mockResolvedValue(undefined);
      const deps = createDeps({
        recordAuditEntry,
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        findUser: jest
          .fn()
          .mockResolvedValueOnce(mockUser({ role: 'editor' }))
          .mockResolvedValue(mockUser({ role: SystemRoles.USER })),
        updateUsersRoleByIds: jest.fn().mockRejectedValue(new RoleConflictError('role changed')),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status } = createReqRes({
        params: { name: 'editor', userId: validUserId },
        user: { _id: new Types.ObjectId(), role: 'admin' },
      });

      await handlers.removeRoleMember(req, res);

      expect(status).toHaveBeenCalledWith(409);
      expect(recordAuditEntry).not.toHaveBeenCalled();
    });

    it('returns 403 when removing from a non-ADMIN system role', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: SystemRoles.USER, userId: validUserId },
      });

      await handlers.removeRoleMember(req, res);

      expect(status).toHaveBeenCalledWith(403);
      expect(json).toHaveBeenCalledWith({ error: 'Cannot remove members from a system role' });
      expect(deps.getRoleByName).not.toHaveBeenCalled();
    });

    it('returns 400 for invalid ObjectId', async () => {
      const deps = createDeps();
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor', userId: 'bad' },
      });

      await handlers.removeRoleMember(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'Invalid user ID format' });
      expect(deps.findUser).not.toHaveBeenCalled();
    });

    it('returns 404 when role not found', async () => {
      const deps = createDeps({ getRoleByName: jest.fn().mockResolvedValue(null) });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'nonexistent', userId: validUserId },
      });

      await handlers.removeRoleMember(req, res);

      expect(status).toHaveBeenCalledWith(404);
      expect(json).toHaveBeenCalledWith({ error: 'Role not found' });
      expect(deps.findUser).not.toHaveBeenCalled();
    });

    it('returns 404 when user not found', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        findUser: jest.fn().mockResolvedValue(null),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor', userId: validUserId },
      });

      await handlers.removeRoleMember(req, res);

      expect(status).toHaveBeenCalledWith(404);
      expect(json).toHaveBeenCalledWith({ error: 'User not found' });
    });

    it('returns 400 when user is not a member of the role', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        findUser: jest.fn().mockResolvedValue(mockUser({ role: 'other-role' })),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor', userId: validUserId },
      });

      await handlers.removeRoleMember(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'User is not a member of this role' });
      expect(deps.updateUsersRoleByIds).not.toHaveBeenCalled();
    });

    it('returns 400 when removing the last admin user', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole({ name: SystemRoles.ADMIN })),
        findUser: jest.fn().mockResolvedValue(mockUser({ role: SystemRoles.ADMIN })),
        countUsersByRole: jest.fn().mockResolvedValue(1),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: SystemRoles.ADMIN, userId: validUserId },
      });

      await handlers.removeRoleMember(req, res);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'Cannot remove the last admin user' });
      expect(deps.updateUsersRoleByIds).not.toHaveBeenCalled();
    });

    it('allows removing an admin when multiple admins exist', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole({ name: SystemRoles.ADMIN })),
        findUser: jest.fn().mockResolvedValue(mockUser({ role: SystemRoles.ADMIN })),
        countUsersByRole: jest.fn().mockResolvedValue(3),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: SystemRoles.ADMIN, userId: validUserId },
      });

      await handlers.removeRoleMember(req, res);

      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({ success: true });
      expect(deps.updateUsersRoleByIds).toHaveBeenCalledWith([validUserId], SystemRoles.USER, {
        expectedCurrentRole: SystemRoles.ADMIN,
        minimumRemainingInRole: 1,
      });
    });

    it('returns a conflict if the last-admin guard changes before removal', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole({ name: SystemRoles.ADMIN })),
        findUser: jest.fn().mockResolvedValue(mockUser({ role: SystemRoles.ADMIN })),
        countUsersByRole: jest.fn().mockResolvedValue(2),
        updateUsersRoleByIds: jest
          .fn()
          .mockRejectedValue(new RoleConflictError('Cannot move users; an admin must remain')),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: SystemRoles.ADMIN, userId: validUserId },
      });

      await handlers.removeRoleMember(req, res);

      expect(status).toHaveBeenCalledWith(409);
      expect(json).toHaveBeenCalledWith({ error: 'Cannot move users; an admin must remain' });
      expect(deps.updateUsersRoleByIds).toHaveBeenCalledTimes(1);
      expect(deps.updateUsersRoleByIds).toHaveBeenCalledWith([validUserId], SystemRoles.USER, {
        expectedCurrentRole: SystemRoles.ADMIN,
        minimumRemainingInRole: 1,
      });
    });

    it('returns 500 on unexpected error', async () => {
      const deps = createDeps({
        getRoleByName: jest.fn().mockResolvedValue(mockRole()),
        findUser: jest.fn().mockResolvedValue(mockUser({ role: 'editor' })),
        updateUsersRoleByIds: jest.fn().mockRejectedValue(new Error('timeout')),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { name: 'editor', userId: validUserId },
      });

      await handlers.removeRoleMember(req, res);

      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({ error: 'Failed to remove role member' });
    });
  });

  describe('ID mutations use selected role scope', () => {
    const { tenantStorage, SYSTEM_TENANT_ID } = jest.requireActual('@librechat/data-schemas');

    it('updates permissions in the selected tenant even for a system caller', async () => {
      const role = mockRole({ tenantId: 'tenant-2' });
      const update = jest.fn(async () => {
        expect(tenantStorage.getStore()?.tenantId).toBe('tenant-2');
      });
      const deps = createDeps({
        getRoleById: jest.fn().mockResolvedValue(role),
        updateAccessPermissions: update,
      });
      const { req, res, status } = createReqRes({
        params: { roleId: role._id.toString() },
        body: { permissions: { PROMPTS: { USE: true } } },
      });
      await tenantStorage.run({ tenantId: SYSTEM_TENANT_ID }, async () =>
        createAdminRolesHandlers(deps).updateRolePermissionsById(req, res),
      );
      expect(update).toHaveBeenCalledTimes(1);
      expect(status).toHaveBeenCalledWith(200);
    });

    it('rejects permission changes for duplicate role names in the selected scope', async () => {
      const role = mockRole({ tenantId: 'tenant-2' });
      const update = jest.fn();
      const deps = createDeps({
        getRoleById: jest.fn().mockResolvedValue(role),
        countRolesByNameInScope: jest.fn(async (_name, tenantId) => {
          expect(tenantStorage.getStore()?.tenantId).toBe('tenant-2');
          expect(tenantId).toBe('tenant-2');
          return 2;
        }),
        updateAccessPermissions: update,
      });
      const { req, res, status, json } = createReqRes({
        params: { roleId: role._id.toString() },
        body: { permissions: { PROMPTS: { USE: true } } },
      });

      await tenantStorage.run({ tenantId: SYSTEM_TENANT_ID }, async () =>
        createAdminRolesHandlers(deps).updateRolePermissionsById(req, res),
      );

      expect(status).toHaveBeenCalledWith(409);
      expect(json).toHaveBeenCalledWith({
        code: 'ROLE_NAME_DUPLICATED_IN_SCOPE',
        error:
          'Role name is duplicated in this scope; reconcile duplicates before changing permissions',
      });
      expect(update).not.toHaveBeenCalled();
    });

    it.each([false, true])(
      'updates or renames in the selected tenant (rename=%s)',
      async (rename) => {
        const role = mockRole({ tenantId: 'tenant-2' });
        const update = jest.fn(async () => {
          expect(tenantStorage.getStore()?.tenantId).toBe('tenant-2');
          return role;
        });
        const deps = createDeps({
          getRoleById: jest.fn().mockResolvedValue(role),
          updateRoleById: update,
          renameRoleById: update,
        });
        const { req, res, status } = createReqRes({
          params: { roleId: role._id.toString() },
          body: rename ? { name: 'renamed' } : { description: 'new' },
        });
        await tenantStorage.run({ tenantId: SYSTEM_TENANT_ID }, async () =>
          createAdminRolesHandlers(deps).updateRoleById(req, res),
        );
        expect(update).toHaveBeenCalledTimes(1);
        expect(status).toHaveBeenCalledWith(200);
      },
    );

    it('resolves the USER role in the target tenant before removing a member', async () => {
      const role = mockRole({ tenantId: 'tenant-2' });
      const getRoleByName = jest.fn(async () => {
        expect(tenantStorage.getStore()?.tenantId).toBe('tenant-2');
        return mockRole({ name: 'USER', tenantId: 'tenant-2' });
      });
      const deps = createDeps({
        getRoleById: jest.fn().mockResolvedValue(role),
        getRoleByName,
        findUser: jest.fn().mockResolvedValue(mockUser({ tenantId: 'tenant-2' })),
      });
      const { req, res, status } = createReqRes({
        params: { roleId: role._id.toString(), userId: validUserId },
      });
      await tenantStorage.run({ tenantId: SYSTEM_TENANT_ID }, async () =>
        createAdminRolesHandlers(deps).removeRoleMemberById(req, res),
      );
      expect(status).toHaveBeenCalledWith(200);
      expect(deps.updateUsersRoleByIds).toHaveBeenCalledWith([validUserId], 'USER', {
        expectedCurrentRole: 'editor',
        expectedTenantId: 'tenant-2',
      });
    });

    it.each(['add', 'remove'])(
      'changes %s membership under the target tenant lock',
      async (operation) => {
        const role = mockRole({ tenantId: 'tenant-2' });
        const updateUsersRoleByIds = jest.fn(async () => {
          expect(tenantStorage.getStore()?.tenantId).toBe('tenant-2');
        });
        const deps = createDeps({
          getRoleById: jest.fn().mockResolvedValue(role),
          findUser: jest
            .fn()
            .mockResolvedValue(
              mockUser({ tenantId: 'tenant-2', role: operation === 'add' ? 'USER' : 'editor' }),
            ),
          getRoleByName: jest
            .fn()
            .mockResolvedValue(mockRole({ name: 'USER', tenantId: 'tenant-2' })),
          updateUsersRoleByIds,
        });
        const { req, res, status } = createReqRes({
          params: { roleId: role._id.toString(), userId: validUserId },
          body: { userId: validUserId },
        });
        const handlers = createAdminRolesHandlers(deps);
        await tenantStorage.run({ tenantId: SYSTEM_TENANT_ID }, async () =>
          operation === 'add'
            ? handlers.addRoleMemberById(req, res)
            : handlers.removeRoleMemberById(req, res),
        );
        expect(status).toHaveBeenCalledWith(200);
        expect(updateUsersRoleByIds).toHaveBeenCalledTimes(1);
      },
    );

    it.each(['wrong user tenant', 'wrong USER scope', 'USER creation failure', 'last admin'])(
      'does not mutate on %s',
      async (scenario) => {
        const role = mockRole({
          tenantId: 'tenant-2',
          ...(scenario === 'last admin' ? { name: 'ADMIN' } : {}),
        });
        const deps = createDeps({
          getRoleById: jest.fn().mockResolvedValue(role),
          findUser: jest.fn().mockResolvedValue(
            mockUser({
              tenantId: scenario === 'wrong user tenant' ? 'tenant-3' : 'tenant-2',
              role: role.name,
            }),
          ),
          getRoleByName:
            scenario === 'USER creation failure'
              ? jest.fn().mockRejectedValue(new Error('failed'))
              : jest.fn().mockResolvedValue(
                  mockRole({
                    name: 'USER',
                    tenantId: scenario === 'wrong USER scope' ? 'tenant-3' : 'tenant-2',
                  }),
                ),
          countUsersByRoleInScope: jest.fn().mockResolvedValue(scenario === 'last admin' ? 1 : 2),
          roleAllowsMemberScope: jest
            .fn()
            .mockImplementation(async (_id, scope) => scope === 'tenant-2')
            .mockResolvedValueOnce(scenario !== 'wrong user tenant')
            .mockResolvedValueOnce(scenario !== 'wrong USER scope'),
        });
        const { req, res, status } = createReqRes({
          params: { roleId: role._id.toString(), userId: validUserId },
        });
        await tenantStorage.run({ tenantId: SYSTEM_TENANT_ID }, async () =>
          createAdminRolesHandlers(deps).removeRoleMemberById(req, res),
        );
        const expectedStatus: Record<string, number> = {
          'wrong user tenant': 404,
          'wrong USER scope': 409,
          'last admin': 400,
          'USER creation failure': 500,
        };
        expect(status).toHaveBeenCalledWith(expectedStatus[scenario]);
        expect(deps.updateUsersRoleByIds).not.toHaveBeenCalled();
      },
    );
  });

  describe('role membership by stable ID', () => {
    it('reads only members of the selected role ID and tenant scope', async () => {
      const role = mockRole({ tenantId: 'tenant-2' });
      const deps = createDeps({
        getRoleById: jest.fn().mockResolvedValue(role),
        listUsersByRoleId: jest.fn().mockResolvedValue([mockUser({ tenantId: 'tenant-2' })]),
        countUsersByRoleId: jest.fn().mockResolvedValue(1),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { roleId: role._id.toString() } });

      await handlers.getRoleMembersById(req, res);

      expect(deps.listUsersByRoleId).toHaveBeenCalledWith(role._id.toString(), {
        limit: 50,
        offset: 0,
      });
      expect(deps.countUsersByRoleId).toHaveBeenCalledWith(role._id.toString());
      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({
        members: [expect.objectContaining({ userId: validUserId })],
        total: 1,
        limit: 50,
        offset: 0,
      });
    });

    it('rejects a member from a different tenant before mutating', async () => {
      const role = mockRole({ tenantId: 'tenant-2' });
      const deps = createDeps({
        getRoleById: jest.fn().mockResolvedValue(role),
        findUser: jest.fn().mockResolvedValue(mockUser({ tenantId: 'tenant-3' })),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { roleId: role._id.toString() },
        body: { userId: validUserId },
      });

      await handlers.addRoleMemberById(req, res);

      expect(status).toHaveBeenCalledWith(404);
      expect(json).toHaveBeenCalledWith({ error: 'User not found' });
      expect(deps.updateUsersRoleByIds).not.toHaveBeenCalled();
    });

    it('does not pretend duplicate same-scope role documents have distinct members', async () => {
      const role = mockRole({ tenantId: 'tenant-2' });
      const deps = createDeps({
        getRoleById: jest.fn().mockResolvedValue(role),
        countRolesByNameInScope: jest.fn().mockResolvedValue(2),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({ params: { roleId: role._id.toString() } });

      await handlers.getRoleMembersById(req, res);

      expect(deps.countRolesByNameInScope).toHaveBeenCalledWith('editor', 'tenant-2');
      expect(status).toHaveBeenCalledWith(409);
      expect(json).toHaveBeenCalledWith({
        error:
          'Role name is duplicated in this scope; reconcile duplicates before managing members',
      });
      expect(deps.listUsersByRoleId).not.toHaveBeenCalled();
    });

    it('does not assign a member to an ambiguous same-scope duplicate role', async () => {
      const role = mockRole({ tenantId: 'tenant-2' });
      const deps = createDeps({
        getRoleById: jest.fn().mockResolvedValue(role),
        countRolesByNameInScope: jest.fn().mockResolvedValue(2),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status, json } = createReqRes({
        params: { roleId: role._id.toString() },
        body: { userId: validUserId },
      });

      await handlers.addRoleMemberById(req, res);

      expect(status).toHaveBeenCalledWith(409);
      expect(json).toHaveBeenCalledWith({
        error:
          'Role name is duplicated in this scope; reconcile duplicates before managing members',
      });
      expect(deps.findUser).not.toHaveBeenCalled();
      expect(deps.updateUsersRoleByIds).not.toHaveBeenCalled();
    });

    it('writes membership with the exact selected tenant scope', async () => {
      const role = mockRole({ tenantId: 'tenant-2' });
      const deps = createDeps({
        getRoleById: jest.fn().mockResolvedValue(role),
        findUser: jest.fn().mockResolvedValue(mockUser({ tenantId: 'tenant-2', role: 'USER' })),
      });
      const handlers = createAdminRolesHandlers(deps);
      const { req, res, status } = createReqRes({
        params: { roleId: role._id.toString() },
        body: { userId: validUserId },
      });

      await handlers.addRoleMemberById(req, res);

      expect(deps.updateUsersRoleByIds).toHaveBeenCalledWith([validUserId], 'editor', {
        expectedCurrentRole: 'USER',
        expectedTenantId: 'tenant-2',
      });
      expect(status).toHaveBeenCalledWith(200);
    });
  });
});

describe('admin role audit entries', () => {
  const adminUser = () => ({ _id: new Types.ObjectId(), role: 'ADMIN', tenantId: 'tenant-1' });

  it('records role.created with the caller as actor', async () => {
    const recordAuditEntry = jest.fn().mockResolvedValue(undefined);
    const deps = createDeps({
      createRoleByName: jest
        .fn()
        .mockResolvedValue(mockRole({ permissions: { PROMPTS: { USE: true } } } as Partial<IRole>)),
      recordAuditEntry,
    });
    const handlers = createAdminRolesHandlers(deps);
    const user = adminUser();
    const { req, res, status } = createReqRes({ body: { name: 'editor' }, user });

    await handlers.createRole(req, res);

    expect(status).toHaveBeenCalledWith(201);
    expect(recordAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'role.created',
        actor: expect.objectContaining({ type: 'user', id: user._id.toString() }),
        target: { type: 'role', id: 'editor', name: 'editor' },
        metadata: { permissions: 'PROMPTS.USE=true' },
        tenantId: 'tenant-1',
      }),
    );
  });

  it('records role.updated with the previous name on rename', async () => {
    const recordAuditEntry = jest.fn().mockResolvedValue(undefined);
    const deps = createDeps({
      getRoleByName: jest.fn().mockResolvedValueOnce(mockRole()).mockResolvedValueOnce(null),
      updateRoleByName: jest.fn().mockResolvedValue(mockRole({ name: 'writer' })),
      recordAuditEntry,
    });
    const handlers = createAdminRolesHandlers(deps);
    const { req, res, status } = createReqRes({
      params: { name: 'editor' },
      body: { name: 'writer' },
      user: adminUser(),
    });

    await handlers.updateRole(req, res);

    expect(status).toHaveBeenCalledWith(200);
    expect(recordAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'role.updated',
        target: { type: 'role', id: 'writer', name: 'writer' },
        metadata: { previousName: 'editor', descriptionChanged: false },
      }),
    );
  });

  it('also records the removal from the previous role when a member is reassigned', async () => {
    const recordAuditEntry = jest.fn().mockResolvedValue(undefined);
    const deps = createDeps({
      getRoleByName: jest.fn().mockResolvedValue(mockRole()),
      findUser: jest.fn().mockResolvedValue(mockUser({ role: 'viewer' })),
      recordAuditEntry,
    });
    const handlers = createAdminRolesHandlers(deps);
    const { req, res } = createReqRes({
      params: { name: 'editor' },
      body: { userId: validUserId },
      user: adminUser(),
    });

    await handlers.addRoleMember(req, res);

    expect(recordAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'role.member_removed',
        target: { type: 'role', id: 'viewer', name: 'viewer' },
        metadata: { userId: validUserId, newRole: 'editor' },
      }),
    );
  });

  it('records role.member_added as critical when a user is promoted to ADMIN', async () => {
    const recordAuditEntry = jest.fn().mockResolvedValue(undefined);
    const deps = createDeps({
      getRoleByName: jest.fn().mockResolvedValue(mockRole({ name: SystemRoles.ADMIN })),
      findUser: jest.fn().mockResolvedValue(mockUser({ role: SystemRoles.USER })),
      recordAuditEntry,
    });
    const handlers = createAdminRolesHandlers(deps);
    const { req, res, status } = createReqRes({
      params: { name: SystemRoles.ADMIN },
      body: { userId: validUserId },
      user: adminUser(),
    });

    await handlers.addRoleMember(req, res);

    expect(status).toHaveBeenCalledWith(200);
    expect(recordAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'role.member_added',
        severity: 'critical',
        target: { type: 'role', id: SystemRoles.ADMIN, name: SystemRoles.ADMIN },
        metadata: { userId: validUserId, previousRole: SystemRoles.USER },
      }),
    );
  });

  it('does not record a membership change that was rolled back', async () => {
    const recordAuditEntry = jest.fn().mockResolvedValue(undefined);
    const deps = createDeps({
      getRoleByName: jest.fn().mockResolvedValue(mockRole()),
      findUser: jest.fn().mockResolvedValue(mockUser({ role: SystemRoles.ADMIN })),
      countUsersByRole: jest.fn().mockResolvedValueOnce(2).mockResolvedValueOnce(0),
      updateUsersRoleByIds: jest.fn().mockRejectedValue(new RoleConflictError('role changed')),
      recordAuditEntry,
    });
    const handlers = createAdminRolesHandlers(deps);
    const { req, res, status } = createReqRes({
      params: { name: 'editor' },
      body: { userId: validUserId },
      user: adminUser(),
    });

    await handlers.addRoleMember(req, res);

    expect(status).toHaveBeenCalledWith(409);
    expect(recordAuditEntry).not.toHaveBeenCalled();
  });

  it('records role.member_removed', async () => {
    const recordAuditEntry = jest.fn().mockResolvedValue(undefined);
    const deps = createDeps({
      getRoleByName: jest.fn().mockResolvedValue(mockRole()),
      findUser: jest.fn().mockResolvedValue(mockUser()),
      recordAuditEntry,
    });
    const handlers = createAdminRolesHandlers(deps);
    const { req, res, status } = createReqRes({
      params: { name: 'editor', userId: validUserId },
      user: adminUser(),
    });

    await handlers.removeRoleMember(req, res);

    expect(status).toHaveBeenCalledWith(200);
    expect(recordAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'role.member_removed',
        severity: 'warning',
        metadata: { userId: validUserId, newRole: SystemRoles.USER },
      }),
    );
  });

  it('keeps the mutation and logs when an audit write fails (fail-open)', async () => {
    const recordAuditEntry = jest.fn().mockRejectedValue(new Error('audit down: secret-dsn'));
    const deps = createDeps({ recordAuditEntry });
    const handlers = createAdminRolesHandlers(deps);
    const { req, res, status } = createReqRes({ body: { name: 'editor' }, user: adminUser() });

    await handlers.createRole(req, res);

    expect(status).toHaveBeenCalledWith(201);
    const logged = JSON.stringify(
      (logger.error as jest.Mock).mock.calls.filter(([message]) =>
        String(message).includes('audit write failed'),
      ),
    );
    expect(logged).toContain('audit write failed');
    expect(logged).not.toContain('secret-dsn');
  });

  it('surfaces an audit write failure as a 5xx when auditFailClosed is set', async () => {
    const recordAuditEntry = jest.fn().mockRejectedValue(new Error('audit down'));
    const deps = createDeps({ recordAuditEntry, auditFailClosed: true });
    const handlers = createAdminRolesHandlers(deps);
    const { req, res, status } = createReqRes({ body: { name: 'editor' }, user: adminUser() });

    await handlers.createRole(req, res);

    expect(recordAuditEntry).toHaveBeenCalledWith(expect.anything(), { failClosed: true });
    expect(status).toHaveBeenCalledWith(500);
  });
});

describe('createRolePermissionsUpdateHandler', () => {
  const config = {
    schema: {
      partial: () => ({
        parse: (value: unknown) => {
          const body = value as Record<string, unknown>;
          if (Object.values(body).some((v) => typeof v !== 'boolean')) {
            throw Object.assign(new Error('invalid'), { errors: ['bad value'] });
          }
          return body as Record<string, boolean>;
        },
      }),
    },
    permissionType: 'PROMPTS',
    errorMessage: 'Invalid prompt permissions.',
  };

  function setup(role: IRole | null, recordAuditEntry = jest.fn().mockResolvedValue(undefined)) {
    const deps = {
      getRoleByName: jest.fn().mockResolvedValue(role),
      updateRoleByName: jest.fn().mockImplementation(async (_name, updates) => ({
        ...role,
        ...updates,
      })),
      recordAuditEntry,
    };
    return { deps, handler: createRolePermissionsUpdateHandler(deps, config) };
  }

  function createSendReqRes(body: unknown) {
    const req = {
      params: { roleName: 'USER' },
      body,
      headers: {},
      user: { _id: new Types.ObjectId(), role: SystemRoles.ADMIN },
    } as unknown as ServerRequest;
    const send = jest.fn();
    const status = jest.fn().mockReturnValue({ send });
    return { req, res: { status, send } as unknown as Response, status, send };
  }

  it('merges the update and records role.permissions_updated', async () => {
    const { deps, handler } = setup(
      mockRole({
        name: 'USER',
        permissions: { PROMPTS: { USE: true, CREATE: true } },
      } as Partial<IRole>),
    );
    const { req, res, status } = createSendReqRes({ CREATE: false });

    await handler(req, res);

    expect(status).toHaveBeenCalledWith(200);
    expect(deps.updateRoleByName).toHaveBeenCalledWith('USER', {
      permissions: { PROMPTS: { USE: true, CREATE: false } },
    });
    expect(deps.recordAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'role.permissions_updated',
        target: { type: 'role', id: 'USER', name: 'USER' },
        metadata: { changes: 'PROMPTS.CREATE=false', changeCount: 1 },
      }),
    );
  });

  it('skips the audit entry when nothing changed', async () => {
    const { deps, handler } = setup(
      mockRole({ name: 'USER', permissions: { PROMPTS: { USE: true } } } as Partial<IRole>),
    );
    const { req, res, status } = createSendReqRes({ USE: true });

    await handler(req, res);

    expect(status).toHaveBeenCalledWith(200);
    expect(deps.recordAuditEntry).not.toHaveBeenCalled();
  });

  it('returns 400 with the validation errors for an invalid body', async () => {
    const { deps, handler } = setup(mockRole());
    const { req, res, status, send } = createSendReqRes({ USE: 'yes' });

    await handler(req, res);

    expect(status).toHaveBeenCalledWith(400);
    expect(send).toHaveBeenCalledWith({
      message: 'Invalid prompt permissions.',
      error: ['bad value'],
    });
    expect(deps.updateRoleByName).not.toHaveBeenCalled();
  });

  it('returns 404 when the role does not exist', async () => {
    const { handler } = setup(null);
    const { req, res, status } = createSendReqRes({ USE: true });

    await handler(req, res);

    expect(status).toHaveBeenCalledWith(404);
  });
});
