import {
  adminRoleById,
  updateAdminRoleById,
  updateAdminRolePermissionsById,
} from './api-endpoints';

describe('admin role stable-ID endpoints', () => {
  it('addresses a role detail by encoded stable ID', () => {
    expect(adminRoleById('role/tenant?x=1')).toBe('/api/admin/roles/by-id/role%2Ftenant%3Fx%3D1');
  });

  it('uses the ID detail route for metadata and permission writes', () => {
    expect(updateAdminRoleById('role-123')).toBe('/api/admin/roles/by-id/role-123');
    expect(updateAdminRolePermissionsById('role-123')).toBe(
      '/api/admin/roles/by-id/role-123/permissions',
    );
  });
});
