import { MemoryRouter } from 'react-router-dom';
import { render, screen } from '@testing-library/react';
import CalendarPage from './CalendarPage';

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
    data: { interface: { nextcloud: { calendarUrl: 'https://cloud.example.com/apps/calendar' } } },
    isLoading: false,
    isError: false,
  }),
}));
beforeEach(() => {
  mockAllowed = true;
});

it('composes only the Calendar native layout through the shared guarded shell', () => {
  render(
    <MemoryRouter initialEntries={['/nextcloud/calendar']}>
      <CalendarPage />
    </MemoryRouter>,
  );
  expect(screen.getByRole('heading', { name: 'com_ui_nextcloud_calendar' })).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_nextcloud_native_api_unavailable');
  expect(document.querySelector('iframe')).toBeNull();
});

it('does not render the Calendar layout when role access is denied', () => {
  mockAllowed = false;
  render(
    <MemoryRouter initialEntries={['/nextcloud/calendar']}>
      <CalendarPage />
    </MemoryRouter>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_feature_denied');
  expect(screen.queryByText('com_ui_nextcloud_data_not_connected')).toBeNull();
});
