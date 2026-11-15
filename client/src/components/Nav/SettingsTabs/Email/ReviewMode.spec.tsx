import { fireEvent, render, screen } from '@testing-library/react';
import EmailReviewMode from './ReviewMode';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));

it('offers the same two review choices and only changes mode on user action', () => {
  const change = jest.fn();
  render(<EmailReviewMode mode="risk_policy" busy={false} error={false} onChange={change} />);
  expect(screen.getByRole('radio', { name: 'com_ui_whatsapp_review_mode_risk' })).toBeChecked();
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('radio', { name: 'com_ui_whatsapp_review_mode_manual' }));
  expect(change).toHaveBeenCalledWith('manual_review');
  expect(screen.getByText('com_ui_whatsapp_review_mode_description')).toBeVisible();
});

it('does not offer a writable choice when the actual mode is unavailable', () => {
  const change = jest.fn();
  render(<EmailReviewMode mode={null} busy={false} error onChange={change} />);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_whatsapp_review_mode_error');
  expect(screen.queryAllByRole('radio')).toHaveLength(0);
  expect(change).not.toHaveBeenCalled();
});
