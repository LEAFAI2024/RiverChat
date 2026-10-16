import { render, screen } from '@testing-library/react';
import WorkDate from './WorkDate';

jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));

test.each(['2026-10-08 15:12:34', '2026-10-08T15:12:34+08:00', '2026-10-08T07:12:34.123456Z'])(
  'retains source timestamp and timezone without shifting it (%s)',
  (value) => {
    const { container } = render(<WorkDate value={value} />);
    expect(container.querySelector('time')).toHaveAttribute('datetime', value.replace(' ', 'T'));
    expect(container.querySelector('time')).toHaveTextContent(value.replace('T', ' '));
  },
);
test('date-only has no invented midnight', () => {
  const { container } = render(<WorkDate value="2026-10-08" />);
  expect(container.querySelector('time')).toHaveTextContent('2026-10-08');
  expect(screen.getByText('com_ui_work_time_missing')).toBeVisible();
  expect(container).not.toHaveTextContent('00:00');
});
test.each([undefined, null, ''])('missing date is explicit (%s)', (value) => {
  const { container } = render(<WorkDate value={value} />);
  expect(screen.getByText('com_ui_work_date_missing')).toBeVisible();
  expect(container.querySelector('time')).toBeNull();
});
test.each([
  '2026-02-30',
  '0000-00-00 00:00:00',
  '2026-10-08 25:00:00',
  '2026-10-08T12:00:00+25:00',
  'invalid',
  42,
  {},
])('invalid source value never becomes a current date (%s)', (value) => {
  const { container } = render(<WorkDate value={value} />);
  expect(screen.getByText('com_ui_work_date_invalid')).toBeVisible();
  expect(container.querySelector('time')).toBeNull();
});
