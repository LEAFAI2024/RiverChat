import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type * as React from 'react';
import RoleManagement from './RoleManagement';

const mockShowToast = jest.fn();
const mockUpdateRole = jest.fn();
const mockUpdatePermissions = jest.fn();
const mockAddMember = jest.fn();
const mockRemoveMember = jest.fn();

const role = {
  _id: 'role-user-1',
  name: 'STAFF',
  tenantId: 'tenant-1',
  description: 'Existing role description',
  permissions: { LEAF_WHATSAPP: { USE: true, READ: true } },
};
const member = { userId: 'user-1', name: 'Member One', email: 'member@example.com' };

let mockRoleListResult: Record<string, unknown>;
let mockRoleDetailResult: Record<string, unknown>;
let mockMemberListResult: Record<string, unknown>;
let mockSearchUsersResult: Record<string, unknown>;

jest.mock('~/data-provider', () => ({
  useListRoles: () => mockRoleListResult,
  useGetAdminRoleById: () => mockRoleDetailResult,
  useGetAdminRoleMembersById: () => mockMemberListResult,
  useSearchAdminUsers: (query: string) =>
    query.trim().length >= 2 ? mockSearchUsersResult : { isLoading: false, isError: false },
  useUpdateAdminRoleMutation: () => ({ mutateAsync: mockUpdateRole, isLoading: false }),
  useUpdateAdminRolePermissionsByIdMutation: () => ({
    mutateAsync: mockUpdatePermissions,
    isLoading: false,
  }),
  useAddAdminRoleMemberByIdMutation: () => ({ mutateAsync: mockAddMember, isLoading: false }),
  useRemoveAdminRoleMemberByIdMutation: () => ({
    mutateAsync: mockRemoveMember,
    isLoading: false,
  }),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) => {
    if (key === 'com_ui_role_permission_toggle') return `${values?.[0]}: ${values?.[1]}`;
    if (key === 'com_ui_role_permission_type_leaf_whatsapp') return 'WhatsApp';
    if (key === 'com_ui_role_permission_type_leaf_matter') return 'Matter Center';
    if (key === 'com_ui_role_permission_bit_use') return 'Use';
    if (key === 'com_ui_role_permission_bit_read') return 'Read';
    if (key === 'com_ui_role_add_member_named') return `Add ${values?.name} to this role`;
    if (key === 'com_ui_role_remove_member_named') return `Remove ${values?.name} from this role`;
    if (key === 'com_ui_role_remove_member_confirm_description') {
      return `Remove ${values?.name} from this role?`;
    }
    return key;
  },
}));

jest.mock('@librechat/client', () => {
  const React = jest.requireActual('react');
  const Dialog = ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? React.createElement('div', { role: 'dialog' }, children) : null;
  return {
    AlertDialog: Dialog,
    AlertDialogContent: ({ children }: { children: React.ReactNode }) =>
      React.createElement('div', null, children),
    AlertDialogDescription: ({ children }: { children: React.ReactNode }) =>
      React.createElement('p', null, children),
    AlertDialogFooter: ({ children }: { children: React.ReactNode }) =>
      React.createElement('div', null, children),
    AlertDialogTitle: ({ children }: { children: React.ReactNode }) =>
      React.createElement('h2', null, children),
    Button: ({
      children,
      variant: _variant,
      ...props
    }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string }) =>
      React.createElement('button', props, children),
    Checkbox: ({
      checked,
      onCheckedChange,
      ...props
    }: {
      checked: boolean;
      onCheckedChange: (checked: boolean) => void;
      'aria-label': string;
      disabled?: boolean;
    }) =>
      React.createElement('input', {
        ...props,
        type: 'checkbox',
        checked,
        onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
          onCheckedChange(event.target.checked),
      }),
    Input: (props: React.InputHTMLAttributes<HTMLInputElement>) =>
      React.createElement('input', props),
    Label: (props: React.LabelHTMLAttributes<HTMLLabelElement>) =>
      React.createElement('label', props),
    OGDialog: Dialog,
    OGDialogContent: ({ children }: { children: React.ReactNode }) =>
      React.createElement('div', null, children),
    OGDialogHeader: ({ children }: { children: React.ReactNode }) =>
      React.createElement('header', null, children),
    OGDialogTitle: ({ children }: { children: React.ReactNode }) =>
      React.createElement('h1', null, children),
    Spinner: () => React.createElement('span', { 'data-testid': 'spinner' }),
    useToastContext: () => ({ showToast: mockShowToast }),
  };
});

function setReadyResults() {
  mockRoleListResult = {
    data: { roles: [role], total: 1, limit: 200, offset: 0 },
    isLoading: false,
    isError: false,
  };
  mockRoleDetailResult = { data: { role }, isLoading: false, isError: false };
  mockMemberListResult = {
    data: { members: [member], total: 1, limit: 50, offset: 0 },
    isLoading: false,
    isError: false,
  };
  mockSearchUsersResult = {
    data: {
      users: [{ id: 'user-2', name: 'New Member', email: 'new@example.com', role: 'USER' }],
      total: 1,
      capped: false,
    },
    isLoading: false,
    isError: false,
  };
}

function renderPanel() {
  return render(<RoleManagement />);
}

beforeEach(() => {
  jest.clearAllMocks();
  setReadyResults();
  mockUpdateRole.mockResolvedValue({ role });
  mockUpdatePermissions.mockResolvedValue({ role });
  mockAddMember.mockResolvedValue({ success: true });
  mockRemoveMember.mockResolvedValue({ success: true });
});

it('loads a role, edits its description and saves permission changes', async () => {
  renderPanel();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_role_management_open' }));

  expect(
    await screen.findByRole('heading', { name: 'com_ui_role_management_title' }),
  ).toBeVisible();
  const description = screen.getByLabelText('com_ui_role_description');
  fireEvent.change(description, { target: { value: 'Updated description' } });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
  await waitFor(() =>
    expect(mockUpdateRole).toHaveBeenCalledWith({
      roleId: 'role-user-1',
      description: 'Updated description',
    }),
  );

  const readPermission = screen.getByLabelText('WhatsApp: Read');
  expect(readPermission).toBeChecked();
  fireEvent.click(readPermission);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_role_save_permissions' }));
  await waitFor(() =>
    expect(mockUpdatePermissions).toHaveBeenCalledWith({
      roleId: 'role-user-1',
      permissions: { LEAF_WHATSAPP: { USE: true, READ: false } },
    }),
  );
});

it('shows Matter permissions disabled by default and lets admins grant them', async () => {
  renderPanel();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_role_management_open' }));

  const usePermission = await screen.findByLabelText('Matter Center: Use');
  const readPermission = screen.getByLabelText('Matter Center: Read');
  expect(usePermission).not.toBeChecked();
  expect(readPermission).not.toBeChecked();

  fireEvent.click(usePermission);
  fireEvent.click(readPermission);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_role_save_permissions' }));
  await waitFor(() =>
    expect(mockUpdatePermissions).toHaveBeenCalledWith({
      roleId: 'role-user-1',
      permissions: { LEAF_MATTER: { USE: true, READ: true } },
    }),
  );
});

it('blocks permission edits when the selected role name is duplicated in its scope', async () => {
  mockRoleListResult = {
    data: {
      roles: [role, { ...role, _id: 'role-user-duplicate' }],
      total: 2,
      limit: 200,
      offset: 0,
    },
    isLoading: false,
    isError: false,
  };
  renderPanel();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_role_management_open' }));

  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_role_duplicate_scope_notice');
  expect(screen.getByRole('button', { name: 'com_ui_role_save_permissions' })).toBeDisabled();
  expect(screen.getByLabelText('WhatsApp: Read')).toBeDisabled();
  expect(mockUpdatePermissions).not.toHaveBeenCalled();
});

it('explains a duplicate-role conflict returned while saving permissions', async () => {
  mockUpdatePermissions.mockRejectedValue({
    isAxiosError: true,
    response: { data: { code: 'ROLE_NAME_DUPLICATED_IN_SCOPE' } },
  });
  renderPanel();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_role_management_open' }));
  fireEvent.click(await screen.findByLabelText('WhatsApp: Read'));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_role_save_permissions' }));

  await waitFor(() =>
    expect(mockShowToast).toHaveBeenCalledWith({
      status: 'error',
      message: 'com_ui_role_duplicate_scope_notice',
    }),
  );
});

it('searches and adds members, then confirms member removal', async () => {
  renderPanel();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_role_management_open' }));

  fireEvent.change(screen.getByLabelText('com_ui_role_search_members'), {
    target: { value: 'new' },
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Add New Member to this role' }));
  await waitFor(() =>
    expect(mockAddMember).toHaveBeenCalledWith({ roleId: 'role-user-1', userId: 'user-2' }),
  );

  fireEvent.click(screen.getByRole('button', { name: 'Remove Member One from this role' }));
  fireEvent.click(screen.getAllByRole('button', { name: 'com_ui_role_remove_member' }).at(-1)!);
  await waitFor(() =>
    expect(mockRemoveMember).toHaveBeenCalledWith({ roleId: 'role-user-1', userId: 'user-1' }),
  );
});

it('does not offer a redundant add action for users already in the selected role', async () => {
  mockSearchUsersResult = {
    data: {
      users: [{ id: 'user-1', name: 'Member One', email: 'member@example.com', role: 'STAFF' }],
      total: 1,
      capped: false,
    },
    isLoading: false,
    isError: false,
  };
  renderPanel();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_role_management_open' }));
  fireEvent.change(screen.getByLabelText('com_ui_role_search_members'), {
    target: { value: 'member' },
  });

  expect(await screen.findByText('com_ui_role_already_member')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'com_ui_role_add_member' })).not.toBeInTheDocument();
});

it('tells admins when a user search reached its result limit', async () => {
  mockSearchUsersResult = {
    data: { users: [], total: 20, capped: true },
    isLoading: false,
    isError: false,
  };
  renderPanel();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_role_management_open' }));
  fireEvent.change(screen.getByLabelText('com_ui_role_search_members'), {
    target: { value: 'member' },
  });

  expect(await screen.findByText('com_ui_role_search_capped')).toBeVisible();
});

it('moves back a page when removing the final member from the last page', async () => {
  mockMemberListResult = {
    data: { members: [member], total: 51, limit: 50, offset: 0 },
    isLoading: false,
    isError: false,
  };
  renderPanel();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_role_management_open' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_next' }));
  fireEvent.click(screen.getByRole('button', { name: 'Remove Member One from this role' }));
  fireEvent.click(screen.getAllByRole('button', { name: 'com_ui_role_remove_member' }).at(-1)!);

  await waitFor(() => expect(mockRemoveMember).toHaveBeenCalled());
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'com_ui_previous' })).toBeDisabled(),
  );
});

it('renders role lookup failure without exposing provider details', () => {
  mockRoleListResult = { data: undefined, isLoading: false, isError: true };
  renderPanel();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_role_management_open' }));

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_role_load_error');
  expect(screen.queryByText(/database|stack|token/i)).not.toBeInTheDocument();
});

it('reports a failed role update with actionable localized copy', async () => {
  mockUpdateRole.mockRejectedValue(new Error('server stack and database details'));
  renderPanel();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_role_management_open' }));
  fireEvent.change(screen.getByLabelText('com_ui_role_description'), {
    target: { value: 'Updated description' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));

  await waitFor(() =>
    expect(mockShowToast).toHaveBeenCalledWith({
      status: 'error',
      message: 'com_ui_role_save_error',
    }),
  );
});
