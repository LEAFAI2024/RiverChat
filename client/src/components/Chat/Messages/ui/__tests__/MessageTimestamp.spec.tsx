import { render, screen } from '@testing-library/react';
import MessageTimestamp from '../MessageTimestamp';

jest.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'en-US' } }) }));
jest.mock('~/hooks/useClockFormat', () => ({ __esModule: true, default: () => false }));

it('displays a recent user timestamp as a visible local date and time', () => {
  const sentAt = new Date(Date.now() - 60_000).toISOString();
  const expected = new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
    hour12: false,
  }).format(new Date(sentAt));

  render(<MessageTimestamp value={sentAt} revealOnHover={false} />);

  const timestamp = screen.getByText(expected);
  expect(timestamp).toHaveAttribute('datetime', sentAt);
  expect(timestamp).not.toHaveClass('message-timestamp');
});
