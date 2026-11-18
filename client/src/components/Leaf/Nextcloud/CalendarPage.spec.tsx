import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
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

it('returns to the previous in-app page from the mobile header', () => {
  window.history.replaceState({ idx: 1 }, '');
  function CurrentPath() {
    return <p>{useLocation().pathname}</p>;
  }

  render(
    <MemoryRouter initialEntries={['/c/previous', '/nextcloud/calendar']} initialIndex={1}>
      <Routes>
        <Route path="/c/previous" element={<CurrentPath />} />
        <Route path="/c/new" element={<CurrentPath />} />
        <Route path="/nextcloud/calendar" element={<CalendarPage />} />
      </Routes>
    </MemoryRouter>,
  );

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_back' }));
  expect(screen.getByText('/c/previous')).toBeInTheDocument();
});

it('returns to chat when Calendar is opened without an in-app history entry', () => {
  window.history.replaceState({ idx: 0 }, '');
  function CurrentPath() {
    return <p>{useLocation().pathname}</p>;
  }

  render(
    <MemoryRouter initialEntries={['/nextcloud/calendar']}>
      <Routes>
        <Route path="/c/new" element={<CurrentPath />} />
        <Route path="/nextcloud/calendar" element={<CalendarPage />} />
      </Routes>
    </MemoryRouter>,
  );

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_back' }));
  expect(screen.getByText('/c/new')).toBeInTheDocument();
});
