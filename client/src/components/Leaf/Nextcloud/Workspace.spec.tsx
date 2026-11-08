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
      interface: {
        nextcloud: {
          calendarUrl: 'https://cloud.example.com/apps/calendar',
        },
      },
    },
    isLoading: false,
    isError: false,
    refetch: jest.fn(),
  });
});

it('renders the native Calendar page without embedding Nextcloud', () => {
  render(
    <MemoryRouter initialEntries={['/nextcloud/calendar']}>
      <NextcloudWorkspace />
    </MemoryRouter>,
  );

  expect(screen.getByRole('heading', { name: 'com_ui_nextcloud_calendar' })).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_nextcloud_native_api_unavailable');
  expect(document.querySelector('iframe')).not.toBeInTheDocument();
  expect(mockHasAccess).toHaveBeenCalledWith({
    permissionType: 'NEXTCLOUD_CALENDAR',
    permission: 'USE',
  });
});

it('shows a setup warning when the Calendar URL is missing', () => {
  mockGetStartupConfig.mockReturnValue({
    data: { interface: { nextcloud: {} } },
    isLoading: false,
    isError: false,
    refetch: jest.fn(),
  });
  render(
    <MemoryRouter initialEntries={['/nextcloud/calendar']}>
      <NextcloudWorkspace />
    </MemoryRouter>,
  );

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_nextcloud_url_missing');
});

it('rejects insecure Calendar URLs', () => {
  mockGetStartupConfig.mockReturnValue({
    data: { interface: { nextcloud: { calendarUrl: 'http://cloud.example.com/calendar' } } },
    isLoading: false,
    isError: false,
    refetch: jest.fn(),
  });
  render(
    <MemoryRouter initialEntries={['/nextcloud/calendar']}>
      <NextcloudWorkspace />
    </MemoryRouter>,
  );

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_nextcloud_url_invalid');
  expect(document.querySelector('iframe')).not.toBeInTheDocument();
});

it('offers retry when startup configuration fails', () => {
  const refetch = jest.fn();
  mockGetStartupConfig.mockReturnValue({
    data: undefined,
    isLoading: false,
    isError: true,
    refetch,
  });
  render(
    <MemoryRouter initialEntries={['/nextcloud/calendar']}>
      <NextcloudWorkspace />
    </MemoryRouter>,
  );

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_nextcloud_config_load_failed');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(refetch).toHaveBeenCalledTimes(1);
});
