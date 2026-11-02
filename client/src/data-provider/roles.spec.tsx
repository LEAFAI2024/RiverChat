import { QueryKeys } from 'librechat-data-provider';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import {
  useAddAdminRoleMemberByIdMutation,
  useUpdateAdminRolePermissionsByIdMutation,
} from './roles';

const mockAddMember = jest.fn();
const mockUpdatePermissions = jest.fn();

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    dataService: {
      ...actual.dataService,
      addAdminRoleMemberById: (...args: unknown[]) => mockAddMember(...args),
      updateAdminRolePermissionsById: (...args: unknown[]) => mockUpdatePermissions(...args),
    },
  };
});

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

describe('admin role mutations', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAddMember.mockResolvedValue({ success: true });
    mockUpdatePermissions.mockResolvedValue({ role: { _id: 'role-1' } });
  });

  it('invalidates member, role-list and current-user data after membership changes', async () => {
    const { client, wrapper } = setup();
    const memberKey = [QueryKeys.adminRoleMembers, 'role-1', 50, 0] as const;
    const searchKey = [QueryKeys.adminUserSearch, 'New Member'] as const;
    client.setQueryData(memberKey, { members: [], total: 0, limit: 50, offset: 0 });
    client.setQueryData(searchKey, { users: [], total: 0, capped: false });
    client.setQueryData([QueryKeys.rolesList], { roles: [], total: 0, limit: 200 });
    client.setQueryData([QueryKeys.user], { id: 'admin-1' });

    const { result } = renderHook(() => useAddAdminRoleMemberByIdMutation(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ roleId: 'role-1', userId: 'user-2' });
    });

    expect(mockAddMember).toHaveBeenCalledWith('role-1', 'user-2');
    await waitFor(() => {
      expect(client.getQueryState(memberKey)?.isInvalidated).toBe(true);
      expect(client.getQueryState(searchKey)?.isInvalidated).toBe(true);
      expect(client.getQueryState([QueryKeys.rolesList])?.isInvalidated).toBe(true);
      expect(client.getQueryState([QueryKeys.user])?.isInvalidated).toBe(true);
    });
  });

  it('refreshes role permissions and current-user authorization after permission changes', async () => {
    const { client, wrapper } = setup();
    const detailKey = [QueryKeys.roles, 'by-id', 'role-1'] as const;
    const roleByNameKey = [QueryKeys.roles, 'STAFF'] as const;
    client.setQueryData(detailKey, { role: { _id: 'role-1' } });
    client.setQueryData(roleByNameKey, { name: 'STAFF' });
    client.setQueryData([QueryKeys.rolesList], { roles: [], total: 0, limit: 200 });
    client.setQueryData([QueryKeys.user], { id: 'user-2' });

    const { result } = renderHook(() => useUpdateAdminRolePermissionsByIdMutation(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({
        roleId: 'role-1',
        permissions: { LEAF_WHATSAPP: { READ: false } },
      });
    });

    expect(mockUpdatePermissions).toHaveBeenCalledWith('role-1', {
      LEAF_WHATSAPP: { READ: false },
    });
    await waitFor(() => {
      expect(client.getQueryState(detailKey)?.isInvalidated).toBe(true);
      expect(client.getQueryState(roleByNameKey)?.isInvalidated).toBe(true);
      expect(client.getQueryState([QueryKeys.rolesList])?.isInvalidated).toBe(true);
      expect(client.getQueryState([QueryKeys.user])?.isInvalidated).toBe(true);
    });
  });
});
