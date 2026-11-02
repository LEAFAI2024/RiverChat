import {
  addAdminRoleMemberById,
  adminRoleMembersById,
  adminUserSearch,
  adminRoleById,
  removeAdminRoleMemberById,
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

  it('addresses member operations by stable role and user IDs', () => {
    expect(adminRoleMembersById('role-123', 100, 200)).toBe(
      '/api/admin/roles/by-id/role-123/members?limit=100&offset=200',
    );
    expect(addAdminRoleMemberById('role-123')).toBe('/api/admin/roles/by-id/role-123/members');
    expect(removeAdminRoleMemberById('role-123', 'user/456')).toBe(
      '/api/admin/roles/by-id/role-123/members/user%2F456',
    );
  });

  it('encodes user search text and preserves its length limit', () => {
    expect(adminUserSearch('A&B / C', 20)).toBe(
      '/api/admin/users/search?q=A%26B%20%2F%20C&limit=20',
    );
  });
});
