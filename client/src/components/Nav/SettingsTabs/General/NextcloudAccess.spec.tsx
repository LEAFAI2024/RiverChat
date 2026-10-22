import React from 'react';
import { render, screen } from '@testing-library/react';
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

  it('provides separate role settings for Email and Files and discloses the enforcement boundary', () => {
    render(<NextcloudAccess />);

    expect(screen.getByRole('button', { name: 'com_ui_nextcloud_email' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'com_ui_nextcloud_files' })).toBeInTheDocument();
    expect(screen.getByText('com_ui_nextcloud_access_notice')).toBeInTheDocument();
    expect(screen.getByTestId('NEXTCLOUD_EMAIL')).toHaveAttribute(
      'data-permissions',
      'USE,READ,CREATE,UPDATE,DELETE',
    );
    expect(screen.getByTestId('NEXTCLOUD_FILES')).toHaveAttribute(
      'data-permissions',
      'USE,READ,CREATE,UPDATE,DELETE',
    );
    expect(mockMutationHook).toHaveBeenNthCalledWith(1, 'NEXTCLOUD_EMAIL', expect.any(Object));
    expect(mockMutationHook).toHaveBeenNthCalledWith(2, 'NEXTCLOUD_FILES', expect.any(Object));
  });
});
