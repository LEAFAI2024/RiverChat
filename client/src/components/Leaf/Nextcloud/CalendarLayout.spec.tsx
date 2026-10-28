import { fireEvent, render, screen } from '@testing-library/react';
import CalendarLayout from './CalendarLayout';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));

beforeEach(() => jest.useFakeTimers().setSystemTime(new Date('2026-10-15T12:00:00Z')));
afterEach(() => jest.useRealTimers());

it('preserves month navigation and the Today action after extraction', () => {
  render(
    <CalendarLayout
      connectionMessage="com_ui_nextcloud_native_api_unavailable"
      connectionVariant="warning"
    />,
  );
  const label = (month: number) =>
    new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(
      new Date(2026, month, 1),
    );
  expect(screen.getByRole('heading', { name: label(9) })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_nextcloud_next_month' }));
  expect(screen.getByRole('heading', { name: label(10) })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_nextcloud_today' }));
  expect(screen.getByRole('heading', { name: label(9) })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_nextcloud_previous_month' }));
  expect(screen.getByRole('heading', { name: label(8) })).toBeInTheDocument();
});

it('does not fabricate connected calendar events or embed Nextcloud', () => {
  render(
    <CalendarLayout
      connectionMessage="com_ui_nextcloud_native_api_unavailable"
      connectionVariant="warning"
    />,
  );
  expect(screen.getAllByText(/^com_ui_nextcloud_weekday_/)).toHaveLength(7);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_nextcloud_data_not_connected');
  expect(
    screen
      .getByRole('alert')
      .compareDocumentPosition(screen.getByText('com_ui_nextcloud_weekday_mon')) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(screen.getByRole('alert').closest('.overflow-y-auto')).not.toBeNull();
  expect(document.querySelector('iframe')).toBeNull();
});
