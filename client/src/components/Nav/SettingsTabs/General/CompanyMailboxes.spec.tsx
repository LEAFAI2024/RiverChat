import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type * as React from 'react';
import CompanyMailboxes from './CompanyMailboxes';

const mockListMailboxes = jest.fn();
const mockListGroups = jest.fn();
const mockCreateMailbox = jest.fn();
const mockUpdateMailbox = jest.fn();
const mockListMembers = jest.fn();

jest.mock('librechat-data-provider', () => ({
  QueryKeys: { adminCompanyMailboxes: 'adminCompanyMailboxes' },
  dataService: {
    listAdminCompanyMailboxes: (...args: unknown[]) => mockListMailboxes(...args),
    listAdminGroups: (...args: unknown[]) => mockListGroups(...args),
    createAdminCompanyMailbox: (...args: unknown[]) => mockCreateMailbox(...args),
    updateAdminCompanyMailbox: (...args: unknown[]) => mockUpdateMailbox(...args),
    listAdminGroupMembers: (...args: unknown[]) => mockListMembers(...args),
  },
}));

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('@librechat/client', () => {
  const React = jest.requireActual('react');
  return {
    Button: ({
      children,
      variant: _variant,
      size: _size,
      ...props
    }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) =>
      React.createElement('button', props, children),
    Checkbox: ({
      checked,
      onCheckedChange,
    }: {
      checked: boolean;
      onCheckedChange: (value: boolean) => void;
    }) =>
      React.createElement('input', {
        type: 'checkbox',
        checked,
        onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
          onCheckedChange(event.target.checked),
      }),
    Input: (props: React.InputHTMLAttributes<HTMLInputElement>) =>
      React.createElement('input', props),
    Label: (props: React.LabelHTMLAttributes<HTMLLabelElement>) =>
      React.createElement('label', props),
    useToastContext: () => ({ showToast: jest.fn() }),
  };
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <CompanyMailboxes />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockListMailboxes.mockResolvedValue({ mailboxes: [] });
  mockListGroups.mockResolvedValue({ groups: [] });
  mockCreateMailbox.mockResolvedValue({ mailbox: { id: 'mailbox-1' } });
  mockUpdateMailbox.mockResolvedValue({ mailbox: { id: 'mailbox-1' } });
});

it('shows the empty state and creates an admin-managed mailbox with audit reason', async () => {
  renderPage();

  expect(await screen.findByText('com_ui_company_mailbox_empty')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_company_mailbox_add' }));

  const values: Record<string, string> = {
    'company-mailbox-displayName': 'Community Services 1',
    'company-mailbox-emailAddress': 'community1@example.com',
    'company-mailbox-imapHost': 'imap.example.com',
    'company-mailbox-imapPort': '993',
    'company-mailbox-smtpHost': 'smtp.example.com',
    'company-mailbox-smtpPort': '465',
    'company-mailbox-authUsername': 'community1@example.com',
    'company-mailbox-authSecret': 'app-password',
    'company-mailbox-reason': 'Initial company mailbox registration',
  };
  for (const [id, value] of Object.entries(values)) {
    fireEvent.change(document.getElementById(id) as HTMLInputElement, { target: { value } });
  }
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));

  await waitFor(() => expect(mockCreateMailbox).toHaveBeenCalledTimes(1));
  expect(mockCreateMailbox).toHaveBeenCalledWith(
    expect.objectContaining({
      displayName: 'Community Services 1',
      emailAddress: 'community1@example.com',
      authSecret: 'app-password',
      reason: 'Initial company mailbox registration',
      grants: [],
    }),
  );
});

it('surfaces mailbox list failures with a retry action', async () => {
  mockListMailboxes.mockRejectedValueOnce(new Error('server details must not be rendered'));
  renderPage();

  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_company_mailbox_load_failed');
  expect(screen.getByRole('button', { name: 'com_ui_retry' })).toBeInTheDocument();
  expect(screen.queryByText('server details must not be rendered')).not.toBeInTheDocument();
});

it('preserves existing group users when an administrator reassigns a mailbox', async () => {
  mockListMailboxes.mockResolvedValue({
    mailboxes: [
      {
        id: 'mailbox-1',
        displayName: 'Community Services 1',
        emailAddress: 'community1@example.com',
        imapHost: 'imap.example.com',
        imapPort: 993,
        imapSecure: true,
        smtpHost: 'smtp.example.com',
        smtpPort: 465,
        smtpSecure: true,
        authUsername: 'community1@example.com',
        credentialPresent: true,
        grants: [{ groupId: 'group-1', userIds: ['user-1'] }],
        grantHistory: [],
        active: true,
        revision: 4,
      },
    ],
  });
  mockListGroups.mockResolvedValue({
    groups: [{ id: 'group-1', name: 'Hillcrest' }],
    total: 1,
    limit: 100,
    offset: 0,
  });
  mockListMembers.mockResolvedValue({
    members: [
      { userId: 'user-1', name: 'Existing User', email: 'existing@example.com' },
      { userId: 'user-2', name: 'New User', email: 'new@example.com' },
    ],
    total: 2,
    limit: 100,
    offset: 0,
  });
  renderPage();

  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_edit' }));
  fireEvent.change(screen.getByLabelText('com_ui_company_mailbox_assign_group'), {
    target: { value: 'group-1' },
  });
  const existingUser = await screen.findByLabelText('Existing User (existing@example.com)');
  expect(existingUser).toBeChecked();
  fireEvent.click(screen.getByLabelText('New User (new@example.com)'));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_company_mailbox_add_assignment' }));
  expect(screen.getByText('Hillcrest: 2')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('com_ui_company_mailbox_change_reason'), {
    target: { value: 'Staff handover' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));

  await waitFor(() => expect(mockUpdateMailbox).toHaveBeenCalledTimes(1));
  expect(mockUpdateMailbox).toHaveBeenCalledWith(
    'mailbox-1',
    expect.objectContaining({
      expectedRevision: 4,
      reason: 'Staff handover',
      grants: [{ groupId: 'group-1', userIds: ['user-1', 'user-2'] }],
    }),
  );
  expect(mockUpdateMailbox.mock.calls[0][1]).not.toHaveProperty('authSecret');
});
