import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import NextcloudWorkspace from './Workspace';
import CalendarPage from './CalendarPage';
import EmailPage from './EmailPage';
import FilesPage from './FilesPage';

const mockHasAccess = jest.fn();
const mockGetStartupConfig = jest.fn();

it('keeps every route adapter behind the shared access gate', () => {
  mockHasAccess.mockReturnValue(false);
  for (const [Page, path] of [
    [EmailPage, '/nextcloud/email'],
    [FilesPage, '/nextcloud/files'],
    [CalendarPage, '/nextcloud/calendar'],
  ] as const) {
    render(
      <MemoryRouter initialEntries={[path]}>
        <Page />
      </MemoryRouter>,
    );
  }
  expect(screen.getAllByRole('alert')).toHaveLength(3);
  expect(screen.queryByText('com_ui_nextcloud_data_not_connected')).toBeNull();
});

it('passes the connection state to a module only after shared access checks', () => {
  const content = jest.fn(() => <p>{'Module content'}</p>);
  render(
    <MemoryRouter initialEntries={['/nextcloud/email']}>
      <NextcloudWorkspace>{content}</NextcloudWorkspace>
    </MemoryRouter>,
  );
  expect(screen.getByText('Module content')).toBeInTheDocument();
  expect(content).toHaveBeenCalledWith({
    connectionMessage: 'com_ui_nextcloud_native_api_unavailable',
    connectionVariant: 'warning',
  });
});

it('does not instantiate module content when shared access is denied', () => {
  mockHasAccess.mockReturnValue(false);
  const content = jest.fn(() => <p>{'Protected module'}</p>);
  render(
    <MemoryRouter initialEntries={['/nextcloud/email']}>
      <NextcloudWorkspace>{content}</NextcloudWorkspace>
    </MemoryRouter>,
  );
  expect(content).not.toHaveBeenCalled();
  expect(screen.queryByText('Protected module')).toBeNull();
});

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
jest.mock('./FilesWorkspace', () => () => <div>{'Files workspace'}</div>);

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

it('uses the compact header only for Email, preserving Files and Calendar headers', () => {
  const { unmount } = render(
    <MemoryRouter initialEntries={['/nextcloud/email']}>
      <NextcloudWorkspace />
    </MemoryRouter>,
  );
  expect(
    screen.getByRole('heading', { name: 'com_ui_nextcloud_email' }).closest('header'),
  ).toHaveClass('py-2');
  unmount();
  const calendar = render(
    <MemoryRouter initialEntries={['/nextcloud/calendar']}>
      <NextcloudWorkspace />
    </MemoryRouter>,
  );
  expect(
    screen.getByRole('heading', { name: 'com_ui_nextcloud_calendar' }).closest('header'),
  ).toHaveClass('py-4');
  calendar.unmount();
  render(
    <MemoryRouter initialEntries={['/nextcloud/files']}>
      <NextcloudWorkspace />
    </MemoryRouter>,
  );
  expect(
    screen.getByRole('heading', { name: 'com_ui_nextcloud_files' }).closest('header'),
  ).toHaveClass('py-4');
});

it.each([
  ['/nextcloud/email', 'NEXTCLOUD_EMAIL', 'com_ui_nextcloud_email'],
  ['/nextcloud/calendar', 'NEXTCLOUD_CALENDAR', 'com_ui_nextcloud_calendar'],
])('renders a native %s page and never frames Nextcloud', (path, permissionType, titleKey) => {
  mockGetStartupConfig.mockReturnValue({
    data: {
      interface: {
        nextcloud: {
          emailUrl: 'https://cloud.example.com/apps/mail',
          filesUrl: 'https://cloud.example.com/apps/files',
          calendarUrl: 'https://cloud.example.com/apps/calendar',
        },
      },
    },
    isLoading: false,
    isError: false,
    refetch: jest.fn(),
  });
  render(
    <MemoryRouter initialEntries={[path]}>
      <NextcloudWorkspace />
    </MemoryRouter>,
  );

  expect(screen.getByRole('heading', { name: titleKey })).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_nextcloud_native_api_unavailable');
  expect(document.querySelector('iframe')).not.toBeInTheDocument();
  expect(mockHasAccess).toHaveBeenCalledWith({ permissionType, permission: 'USE' });
  expect(mockHasAccess).toHaveBeenCalledWith({ permissionType, permission: 'READ' });
});

it('renders the files workspace on the files route after permission checks', () => {
  render(
    <MemoryRouter initialEntries={['/nextcloud/files']}>
      <NextcloudWorkspace />
    </MemoryRouter>,
  );

  expect(screen.getByText('Files workspace')).toBeInTheDocument();
  expect(mockHasAccess).toHaveBeenCalledWith({
    permissionType: 'NEXTCLOUD_FILES',
    permission: 'USE',
  });
  expect(mockHasAccess).toHaveBeenCalledWith({
    permissionType: 'NEXTCLOUD_FILES',
    permission: 'READ',
  });
});

it('does not render the files workspace without read permission', () => {
  mockHasAccess.mockReturnValueOnce(true).mockReturnValueOnce(false);
  render(
    <MemoryRouter initialEntries={['/nextcloud/files']}>
      <NextcloudWorkspace />
    </MemoryRouter>,
  );

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_feature_denied');
  expect(screen.queryByText('Files workspace')).not.toBeInTheDocument();
});

it('shows a setup warning in the native page when its app URL is missing', () => {
  mockGetStartupConfig.mockReturnValue({
    data: { interface: { nextcloud: {} } },
    isLoading: false,
    isError: false,
    refetch: jest.fn(),
  });
  render(
    <MemoryRouter initialEntries={['/nextcloud/email']}>
      <NextcloudWorkspace />
    </MemoryRouter>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_nextcloud_url_missing');
  expect(document.querySelector('iframe')).not.toBeInTheDocument();
});

it('keeps trailing-slash routes bound to their own app permissions', () => {
  render(
    <MemoryRouter initialEntries={['/nextcloud/email/']}>
      <NextcloudWorkspace />
    </MemoryRouter>,
  );

  expect(screen.getByRole('heading', { name: 'com_ui_nextcloud_email' })).toBeInTheDocument();
  expect(mockHasAccess).toHaveBeenCalledWith({
    permissionType: 'NEXTCLOUD_EMAIL',
    permission: 'USE',
  });
});

it('does not show native app content without both role permissions', () => {
  mockHasAccess.mockReturnValueOnce(true).mockReturnValueOnce(false);

  render(
    <MemoryRouter initialEntries={['/nextcloud/email']}>
      <NextcloudWorkspace />
    </MemoryRouter>,
  );

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_feature_denied');
  expect(screen.queryByRole('heading', { name: 'com_ui_nextcloud_email' })).not.toBeInTheDocument();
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
  expect(screen.getByRole('heading', { name: 'com_ui_nextcloud_email' })).toBeInTheDocument();
  expect(document.querySelector('iframe')).not.toBeInTheDocument();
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
