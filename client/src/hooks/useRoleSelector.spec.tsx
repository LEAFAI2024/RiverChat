import { act, renderHook } from '@testing-library/react';
import { PermissionTypes } from 'librechat-data-provider';
import { useRoleSelector } from './useRoleSelector';

const mockRoles = [
  { _id: 'base', name: 'USER', tenantId: null },
  { _id: 'leaf', name: 'USER', tenantId: 'leaf' },
];
const mockGetRoleById = jest.fn((id: string) => ({
  data: id
    ? {
        role: {
          ...mockRoles.find((r) => r._id === id),
          permissions: { NEXTCLOUD_EMAIL: { USE: id === 'leaf' } },
        },
      }
    : undefined,
  isLoading: false,
  isError: false,
  refetch: jest.fn(),
}));
jest.mock('~/data-provider', () => ({
  useListRoles: () => ({
    data: { roles: mockRoles },
    isLoading: false,
    isError: false,
    refetch: jest.fn(),
  }),
  useGetRole: () => ({ data: null, isLoading: false, isError: false, refetch: jest.fn() }),
  useGetAdminRoleById: (...args: [string]) => mockGetRoleById(...args),
}));
jest.mock('./useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));
jest.mock('./AuthContext', () => ({ useAuthContext: () => ({ user: { role: 'ADMIN' } }) }));

it('requires an explicit scope for same-name roles and reads the selected ID', () => {
  const { result } = renderHook(() => useRoleSelector(PermissionTypes.NEXTCLOUD_EMAIL, true));
  expect(result.current.isRoleReady).toBe(false);
  act(() => result.current.roleDropdownItems[1].onClick());
  expect(result.current.selectedRoleId).toBe('leaf');
  expect(result.current.isRoleReady).toBe(true);
  expect(result.current.defaultValues).toEqual({ USE: true });
  act(() => result.current.roleDropdownItems[0].onClick());
  expect(result.current.selectedRoleId).toBe('base');
  expect(result.current.defaultValues).toEqual({ USE: false });
});
