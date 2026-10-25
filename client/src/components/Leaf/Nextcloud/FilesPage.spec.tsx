import { MemoryRouter } from 'react-router-dom';
import { render, screen } from '@testing-library/react';
import FilesPage from './FilesPage';

let mockAllowed = true;
jest.mock('~/hooks', () => ({
  useAuthContext: () => ({
    roles: { MANAGER: {} },
    user: { role: 'MANAGER' },
    roleLoadFailed: false,
  }),
  useLocalize: () => (key: string) => key,
}));
jest.mock('~/hooks/Roles/useHasAccess', () => ({ __esModule: true, default: () => mockAllowed }));
jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({
    data: { interface: { nextcloud: { filesUrl: 'https://cloud.example.com/apps/files' } } },
    isLoading: false,
    isError: false,
  }),
}));
beforeEach(() => {
  mockAllowed = true;
});

it('composes only the Files native layout through the shared guarded shell', () => {
  render(
    <MemoryRouter initialEntries={['/nextcloud/files']}>
      <FilesPage />
    </MemoryRouter>,
  );
  expect(screen.getByRole('heading', { name: 'com_ui_nextcloud_files' })).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_nextcloud_native_api_unavailable');
  expect(document.querySelector('iframe')).toBeNull();
});

it('does not render the Files layout when role access is denied', () => {
  mockAllowed = false;
  render(
    <MemoryRouter initialEntries={['/nextcloud/files']}>
      <FilesPage />
    </MemoryRouter>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_feature_denied');
  expect(screen.queryByText('com_ui_nextcloud_data_not_connected')).toBeNull();
});
