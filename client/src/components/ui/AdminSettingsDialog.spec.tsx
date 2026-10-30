import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query';
import '@testing-library/jest-dom/extend-expect';
import { Permissions, PermissionTypes, SystemRoles } from 'librechat-data-provider';
import AdminSettingsDialog from './AdminSettingsDialog';

const mockMutate = jest.fn();
const mockRetryRoleList = jest.fn();
const mockRetryRole = jest.fn();
const mockRoleState = {
  selectedRole: SystemRoles.USER,
  selectedRoleId: 'leaf-role-id',
  selectedRoleLabel: 'USER (leaf)',
  isSelectedCustomRole: false,
  isCustomRoleLoading: false,
  isCustomRoleError: false,
  isRoleListLoading: false,
  isRoleListError: false,
  isRoleLoading: false,
  isRoleError: false,
  isRoleReady: true,
  retryRoleList: mockRetryRoleList,
  retryRole: mockRetryRole,
  defaultValues: { [Permissions.USE]: false, [Permissions.READ]: false },
  roleDropdownItems: [{ label: SystemRoles.USER, onClick: jest.fn() }],
};

jest.mock('@ariakit/react', () => ({
  MenuButton: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useAuthContext: () => ({ user: { role: 'ADMIN' } }),
  useRoleSelector: () => mockRoleState,
}));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  DropdownPopup: ({ trigger }: { trigger: React.ReactNode }) => trigger,
}));

describe('AdminSettingsDialog role loading safeguards', () => {
  const mutation = { mutate: mockMutate, isLoading: false, isError: false };

  beforeEach(() => {
    mockMutate.mockReset();
    mutation.isError = false;
    mockRetryRoleList.mockReset();
    mockRetryRole.mockReset();
    Object.assign(mockRoleState, {
      isRoleListLoading: false,
      isRoleListError: false,
      isRoleLoading: false,
      isRoleError: false,
      isRoleReady: true,
    });
  });

  function renderDialog(selectRoleById = false) {
    return render(
      <AdminSettingsDialog
        permissionType={PermissionTypes.NEXTCLOUD_EMAIL}
        sectionKey="com_ui_nextcloud_email"
        permissions={[
          { permission: Permissions.USE, labelKey: 'com_ui_nextcloud_allow_use' },
          { permission: Permissions.READ, labelKey: 'com_ui_nextcloud_allow_read' },
        ]}
        menuId="nextcloud-role-dropdown"
        mutation={mutation}
        selectRoleById={selectRoleById}
      />,
    );
  }

  it('prevents saving while role data is loading', () => {
    mockRoleState.isRoleListLoading = true;
    mockRoleState.isRoleReady = false;
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_admin_settings' }));

    expect(screen.getByRole('button', { name: 'com_ui_save' })).toBeDisabled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows a retry action and prevents saving when role loading fails', () => {
    mockRoleState.isRoleError = true;
    mockRoleState.isRoleReady = false;
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_admin_settings' }));

    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_permissions_failed_load');
    expect(screen.getByRole('button', { name: 'com_ui_save' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
    expect(mockRetryRoleList).toHaveBeenCalledTimes(1);
    expect(mockRetryRole).toHaveBeenCalledTimes(1);
  });

  it('prevents saving when the role list fails and permits retrying the list', () => {
    mockRoleState.isRoleListError = true;
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_admin_settings' }));

    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_permissions_failed_load');
    expect(screen.getByRole('button', { name: 'com_ui_save' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
    expect(mockRetryRoleList).toHaveBeenCalledTimes(1);
  });
  it('submits the selected role ID for scoped permissions', async () => {
    renderDialog(true);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_admin_settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
    await waitFor(() =>
      expect(mockMutate).toHaveBeenCalledWith(expect.objectContaining({ roleId: 'leaf-role-id' })),
    );
  });
  it('shows a failed save and permits retrying', async () => {
    mutation.isError = true;
    renderDialog(true);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_admin_settings' }));
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_error_save_admin_settings');
    const save = screen.getByRole('button', { name: 'com_ui_save' });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() =>
      expect(mockMutate).toHaveBeenCalledWith(expect.objectContaining({ roleId: 'leaf-role-id' })),
    );
  });
  it('clears an actual mutation failure when closed and reopened', async () => {
    const save = jest
      .fn()
      .mockRejectedValueOnce(new Error('save failed'))
      .mockResolvedValueOnce({});
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    function DialogWithMutation() {
      const activeMutation = useMutation(save);
      return (
        <AdminSettingsDialog
          permissionType={PermissionTypes.NEXTCLOUD_EMAIL}
          sectionKey="com_ui_nextcloud_email"
          permissions={[{ permission: Permissions.USE, labelKey: 'com_ui_nextcloud_allow_use' }]}
          menuId="scope-role-dropdown"
          mutation={activeMutation}
          selectRoleById
        />
      );
    }
    render(
      <QueryClientProvider client={queryClient}>
        <DialogWithMutation />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_admin_settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_error_save_admin_settings');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_admin_settings' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[1][0]).toEqual(expect.objectContaining({ roleId: 'leaf-role-id' }));
  });
});
