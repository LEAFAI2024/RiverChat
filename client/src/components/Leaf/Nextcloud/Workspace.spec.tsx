import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import NextcloudWorkspace from './Workspace';

const mockHasAccess = jest.fn();
const mockGetStartupConfig = jest.fn();

jest.mock('~/hooks', () => ({
  useAuthContext: () => ({
    roles: { MANAGER: { permissions: {} } },
    user: { role: 'MANAGER' },
    roleLoadFailed: false,
    retryRoles: jest.fn(),
  }),
  useLocalize: () => (key: string) => key,
}));
jest.mock('~/hooks/Roles/useHasAccess', () => ({
  __esModule: true,
  default: (...args: unknown[]) => mockHasAccess(...args),
}));
jest.mock('~/data-provider', () => ({
  useGetStartupConfig: (...args: unknown[]) => mockGetStartupConfig(...args),
}));

beforeEach(() => {
  mockHasAccess.mockReturnValue(true);
  mockGetStartupConfig.mockReturnValue({
    data: {
      interface: { nextcloud: { emailUrl: 'https://cloud.example.com/apps/mail' } },
    },
    isLoading: false,
    isError: false,
    refetch: jest.fn(),
  });
});

it('renders the configured Nextcloud Email app inside the RiverChat workspace', () => {
  render(
    <MemoryRouter initialEntries={['/nextcloud/email']}>
      <NextcloudWorkspace />
    </MemoryRouter>,
  );

  expect(screen.getByRole('heading', { name: 'com_ui_nextcloud_email' })).toBeInTheDocument();
  expect(screen.getByTitle('com_ui_nextcloud_email')).toHaveAttribute(
    'src',
    'https://cloud.example.com/apps/mail',
  );
});

it('does not load Nextcloud content without both role permissions', () => {
  mockHasAccess.mockReturnValueOnce(true).mockReturnValueOnce(false);

  render(
    <MemoryRouter initialEntries={['/nextcloud/email']}>
      <NextcloudWorkspace />
    </MemoryRouter>,
  );

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_feature_denied');
  expect(screen.queryByTitle('com_ui_nextcloud_email')).not.toBeInTheDocument();
});

it('does not embed an insecure or credential-bearing URL', () => {
  mockGetStartupConfig.mockReturnValue({
    data: { interface: { nextcloud: { emailUrl: 'http://cloud.example.com/apps/mail' } } },
    isLoading: false,
    isError: false,
    refetch: jest.fn(),
  });

  render(
    <MemoryRouter initialEntries={['/nextcloud/email']}>
      <NextcloudWorkspace />
    </MemoryRouter>,
  );

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_nextcloud_url_invalid');
  expect(screen.queryByTitle('com_ui_nextcloud_email')).not.toBeInTheDocument();
});

it('shows a retry action when the startup configuration request fails', () => {
  const refetch = jest.fn();
  mockGetStartupConfig.mockReturnValue({
    data: undefined,
    isLoading: false,
    isError: true,
    refetch,
  });

  render(
    <MemoryRouter initialEntries={['/nextcloud/email']}>
      <NextcloudWorkspace />
    </MemoryRouter>,
  );

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_nextcloud_config_load_failed');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(refetch).toHaveBeenCalledTimes(1);
});
