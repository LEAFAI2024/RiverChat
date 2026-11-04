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

it('shows a simple Roundcube mailbox form and creates an assigned company mailbox', async () => {
  renderPage();

  expect(await screen.findByText('com_ui_company_mailbox_empty')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_company_mailbox_add' }));

  const values: Record<string, string> = {
    'company-mailbox-displayName': 'Community Services 1',
    'company-mailbox-emailAddress': 'community1@example.com',
    'company-mailbox-authSecret': 'app-password',
    'company-mailbox-reason': 'Initial company mailbox registration',
  };
  for (const [id, value] of Object.entries(values)) {
    fireEvent.change(document.getElementById(id) as HTMLInputElement, { target: { value } });
  }
  expect([...document.querySelectorAll('input')].map((input) => input.id).sort()).toEqual([
    'company-mailbox-authSecret',
    'company-mailbox-authUsername',
    'company-mailbox-displayName',
    'company-mailbox-emailAddress',
    'company-mailbox-reason',
  ]);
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
  expect(mockCreateMailbox.mock.calls[0][0]).not.toHaveProperty('authUsername');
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
        authUsername: 'community1@example.com',
        credentialPresent: true,
        connectionVerified: true,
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
  await screen.findByRole('option', { name: 'Hillcrest' });
  fireEvent.change(screen.getByLabelText('com_ui_company_mailbox_assign_group'), {
    target: { value: 'group-1' },
  });
  expect(screen.getByLabelText('com_ui_company_mailbox_assign_group')).toHaveValue('group-1');
  await waitFor(() => expect(mockListMembers).toHaveBeenCalledWith('group-1', 100, 0));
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
