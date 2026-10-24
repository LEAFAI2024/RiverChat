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
    permissionType: PermissionTypes.NEXTCLOUD_FILES,
    updates: { READ: true },
  });

  expect(patch).toHaveBeenCalledWith('/api/admin/roles/Finance%20%2F%20AP/permissions', {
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
      permissionType: PermissionTypes.NEXTCLOUD_EMAIL,
      updates: { USE: true },
    }),
  ).rejects.toBe(failure);
});
