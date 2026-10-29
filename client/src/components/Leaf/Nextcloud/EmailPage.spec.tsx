import { MemoryRouter } from 'react-router-dom';
import { render, screen } from '@testing-library/react';
import EmailPage from './EmailPage';

let mockAllowed = true;
jest.mock('~/hooks', () => ({
  useAuthContext: () => ({
    roles: { MANAGER: {} },
    user: { id: 'actor', role: 'MANAGER' },
    roleLoadFailed: false,
  }),
  useLocalize: () => (key: string) => key,
}));
jest.mock('./PersonalEmailPanel', () => ({
  __esModule: true,
  default: ({ userId }: { userId: string }) => <div>{`Private panel ${userId}`}</div>,
}));
jest.mock('~/hooks/Roles/useHasAccess', () => ({ __esModule: true, default: () => mockAllowed }));
jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({
    data: { interface: { nextcloud: { emailUrl: 'https://cloud.example.com/apps/email' } } },
    isLoading: false,
    isError: false,
  }),
}));
beforeEach(() => {
  mockAllowed = true;
});

it('composes only the Email native layout through the shared guarded shell', () => {
  render(
    <MemoryRouter initialEntries={['/nextcloud/email']}>
      <EmailPage />
    </MemoryRouter>,
  );
  expect(screen.getByRole('heading', { name: 'com_ui_nextcloud_email' })).toBeInTheDocument();
  expect(screen.getByText('Private panel actor')).toBeInTheDocument();
  expect(document.querySelector('iframe')).toBeNull();
});

it('does not render the Email layout when role access is denied', () => {
  mockAllowed = false;
  render(
    <MemoryRouter initialEntries={['/nextcloud/email']}>
      <EmailPage />
    </MemoryRouter>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_feature_denied');
  expect(screen.queryByText('com_ui_nextcloud_data_not_connected')).toBeNull();
});
