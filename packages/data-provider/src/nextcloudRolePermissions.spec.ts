import { updateNextcloudRolePermissions } from './data-service';
import { PermissionTypes } from './permissions';
import request from './request';

jest.mock('./request', () => ({
  __esModule: true,
  default: { patch: jest.fn() },
}));

const patch = jest.mocked(request.patch);

beforeEach(() => jest.resetAllMocks());

it('patches the selected Nextcloud role permission through the admin endpoint', async () => {
  patch.mockResolvedValue({ role: { name: 'Finance', permissions: {} } });

  const result = await updateNextcloudRolePermissions({
    roleName: 'Finance / AP',
    roleId: 'role/tenant?x=1',
    permissionType: PermissionTypes.NEXTCLOUD_FILES,
    updates: { READ: true },
  });

  expect(patch).toHaveBeenCalledWith('/api/admin/roles/by-id/role%2Ftenant%3Fx%3D1/permissions', {
    permissions: { NEXTCLOUD_FILES: { READ: true } },
  });
  expect(result.role.name).toBe('Finance');
});

it('propagates an admin role update failure instead of reporting a saved role', async () => {
  const failure = new Error('role update failed');
  patch.mockRejectedValue(failure);

  await expect(
    updateNextcloudRolePermissions({
      roleName: 'USER',
      roleId: 'role-1',
      permissionType: PermissionTypes.NEXTCLOUD_EMAIL,
      updates: { USE: true },
    }),
  ).rejects.toBe(failure);
});

it('refuses a write without a selected role ID', async () => {
  await expect(
    updateNextcloudRolePermissions({
      roleName: 'USER',
      permissionType: PermissionTypes.NEXTCLOUD_EMAIL,
      updates: { USE: true },
    }),
  ).rejects.toThrow();
  expect(patch).not.toHaveBeenCalled();
});
