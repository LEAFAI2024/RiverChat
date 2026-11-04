import { render, screen } from '@testing-library/react';
import EmailSettings from './EmailSettings';

let mockIsAdmin = false;

jest.mock('~/components/Nav/Settings/context', () => ({
  useSettingsContext: () => ({ isAdmin: mockIsAdmin }),
}));
jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('./PrivateAccount', () => () => <div data-testid="private-mailbox-connection" />);
jest.mock('./CompanyMailboxes', () => () => <div data-testid="company-mailbox-management" />);

describe('Email settings scopes', () => {
  it('shows a private mailbox to each role and keeps company mailboxes out of a staff view', () => {
    mockIsAdmin = false;
    render(<EmailSettings />);

    expect(screen.getByTestId('private-mailbox-connection')).toBeInTheDocument();
    expect(screen.queryByTestId('company-mailbox-management')).not.toBeInTheDocument();
    expect(
      screen.getByRole('region', { name: 'com_ui_email_private_scope_title' }),
    ).toBeInTheDocument();
  });

  it('shows separate private and company sections to an administrator', () => {
    mockIsAdmin = true;
    render(<EmailSettings />);

    expect(screen.getByTestId('private-mailbox-connection')).toBeInTheDocument();
    expect(screen.getByTestId('company-mailbox-management')).toBeInTheDocument();
    expect(
      screen.getByRole('region', { name: 'com_ui_email_private_scope_title' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('region', { name: 'com_ui_email_company_scope_title' }),
    ).toBeInTheDocument();
  });
});
