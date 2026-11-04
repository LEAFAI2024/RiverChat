import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import PrivateInbox from './PrivateInbox';

const mockUsePrivateEmailRead = jest.fn();
const mockRefetchFolders = jest.fn();

jest.mock('~/data-provider/Leaf/privateEmail', () => ({
  usePrivateEmailRead: (...args: unknown[]) => mockUsePrivateEmailRead(...args),
}));

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));

const mailboxId = '0123456789abcdef01234567';
const otherMailboxId = 'abcdef0123456789abcdef01';
const mailboxes = [
  {
    id: mailboxId,
    emailAddress: 'owner@example.test',
    authMode: 'password' as const,
    active: true as const,
    revision: 1,
  },
  {
    id: otherMailboxId,
    emailAddress: 'second@example.test',
    authMode: 'password' as const,
    active: true as const,
    revision: 1,
  },
];
const header = {
  uid: '10',
  subject: 'Private subject',
  from: 'sender@example.test',
  to: 'owner@example.test',
  cc: '',
  date: '2026-11-04T12:00:00Z',
  size: 42,
  flags: [],
};

beforeEach(() => {
  jest.clearAllMocks();
  mockRefetchFolders.mockReset();
  mockUsePrivateEmailRead.mockImplementation(
    (_userId: string, _mailboxId: string, input: { operation?: string } | undefined) => {
      if (input?.operation === 'folders') {
        return { data: { data: { folders: ['INBOX', 'Sent'] } }, isLoading: false, isError: false };
      }
      if (input?.operation === 'list') {
        return {
          data: { data: { messages: [header], page: 1, limit: 50 } },
          isLoading: false,
          isError: false,
        };
      }
      if (input?.operation === 'read') {
        return {
          data: {
            data: {
              message: header,
              body: '<script>private body</script>',
              bodyTruncated: false,
              bodyUnavailable: false,
              attachments: [],
              attachmentsTruncated: false,
            },
          },
          isLoading: false,
          isError: false,
        };
      }
      return { isLoading: false, isError: false };
    },
  );
});

it('loads only the selected owner mailbox and renders message bodies as text', async () => {
  render(<PrivateInbox userId="owner-a" mailboxes={mailboxes.slice(0, 1)} />);

  const subject = await screen.findByRole('button', { name: /Private subject/ });
  expect(mockUsePrivateEmailRead).toHaveBeenCalledWith('owner-a', mailboxId, {
    operation: 'folders',
  });
  fireEvent.click(subject);

  await waitFor(() =>
    expect(screen.getByText('<script>private body</script>')).toBeInTheDocument(),
  );
  expect(document.querySelector('script')).not.toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Private subject' })).toBeInTheDocument();
});

it('shows a safe read failure and supports retrying folder loading', () => {
  mockUsePrivateEmailRead.mockImplementation((_user, _mailbox, input) =>
    input?.operation === 'folders'
      ? { isLoading: false, isError: true, refetch: mockRefetchFolders }
      : { isLoading: false, isError: false },
  );
  render(<PrivateInbox userId="owner-a" mailboxes={mailboxes.slice(0, 1)} />);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_read_failed');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_refresh' }));
  expect(mockRefetchFolders).toHaveBeenCalledTimes(1);
});

it('switches between the owner’s private mailboxes', async () => {
  render(<PrivateInbox userId="owner-a" mailboxes={mailboxes} />);
  const account = await screen.findByRole('combobox', { name: 'com_ui_email_account' });
  expect(account).toHaveValue(mailboxId);
  fireEvent.change(account, { target: { value: otherMailboxId } });
  await waitFor(() =>
    expect(mockUsePrivateEmailRead).toHaveBeenCalledWith('owner-a', otherMailboxId, {
      operation: 'folders',
    }),
  );
});
