import React from 'react';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@testing-library/jest-dom/extend-expect';
import NextcloudAccess from './NextcloudAccess';

const mockMutationHook = jest.fn();

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useToastContext: () => ({ showToast: jest.fn() }),
}));
jest.mock('~/data-provider', () => ({
  useUpdateNextcloudRolePermissionsMutation: (...args: unknown[]) => mockMutationHook(...args),
}));
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  QueryKeys: { adminCompanyMailboxes: 'adminCompanyMailboxes' },
  dataService: {
    listAdminCompanyMailboxes: jest.fn().mockResolvedValue({ mailboxes: [] }),
    listAdminGroups: jest.fn().mockResolvedValue({ groups: [], total: 0, limit: 100, offset: 0 }),
    listAdminGroupMembers: jest.fn(),
  },
}));
jest.mock('~/components/ui', () => ({
  AdminSettingsDialog: ({
    sectionKey,
    permissionType,
    permissions,
    trigger,
  }: {
    sectionKey: string;
    permissionType: string;
    permissions: Array<{ permission: string }>;
    trigger: React.ReactNode;
  }) => (
    <div
      data-testid={permissionType}
      data-section={sectionKey}
      data-permissions={permissions.map((p) => p.permission).join(',')}
    >
      {trigger}
    </div>
  ),
}));

describe('NextcloudAccess', () => {
  beforeEach(() => {
    mockMutationHook.mockReset();
    mockMutationHook.mockReturnValue({ mutate: jest.fn(), isLoading: false });
  });

  const renderSettings = () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={queryClient}>
        <NextcloudAccess />
      </QueryClientProvider>,
    );
  };

  it('provides separate role settings for Email, Files, and Calendar and discloses the enforcement boundary', () => {
    renderSettings();

    expect(screen.getByRole('button', { name: 'com_ui_nextcloud_email' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'com_ui_nextcloud_files' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'com_ui_nextcloud_calendar' })).toBeInTheDocument();
    expect(screen.getByText('com_ui_nextcloud_access_notice')).toBeInTheDocument();
    expect(screen.getByTestId('NEXTCLOUD_EMAIL')).toHaveAttribute('data-permissions', 'USE,READ');
    expect(screen.getByTestId('NEXTCLOUD_FILES')).toHaveAttribute('data-permissions', 'USE,READ');
    expect(mockMutationHook).toHaveBeenNthCalledWith(1, 'NEXTCLOUD_EMAIL', expect.any(Object));
    expect(mockMutationHook).toHaveBeenNthCalledWith(2, 'NEXTCLOUD_FILES', expect.any(Object));
    expect(mockMutationHook).toHaveBeenNthCalledWith(3, 'NEXTCLOUD_CALENDAR', expect.any(Object));
    expect(screen.getByText('com_ui_company_mailboxes_title')).toBeInTheDocument();
    expect(screen.getByText('com_ui_personal_email_admin_title')).toBeInTheDocument();
  });
});
