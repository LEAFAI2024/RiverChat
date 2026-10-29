import { dataService } from 'librechat-data-provider';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import PersonalEmailPanel from './PersonalEmailPanel';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  QueryKeys: {
    personalEmailMailboxes: 'personalEmailMailboxes',
    personalEmailMessages: 'personalEmailMessages',
    personalEmailMessage: 'personalEmailMessage',
  },
  dataService: {
    listPersonalEmailMailboxes: jest.fn(),
    listPersonalEmailMessages: jest.fn(),
    getPersonalEmailMessage: jest.fn(),
  },
}));

function renderPanel(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <QueryClientProvider client={client}>
      <PersonalEmailPanel userId="actor" />
    </QueryClientProvider>,
  );
}

beforeEach(() => jest.resetAllMocks());

it('shows connection errors without presenting an empty mailbox as success', async () => {
  jest.mocked(dataService.listPersonalEmailMailboxes).mockRejectedValue(new Error('offline'));
  renderPanel();
  expect(await screen.findByText('com_ui_personal_email_mailboxes_failed')).toBeInTheDocument();
  expect(screen.queryByText('com_ui_nextcloud_email_inbox_empty')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'com_ui_retry' })).toBeEnabled();
});

it('explains when an administrator has not assigned an owner', async () => {
  jest.mocked(dataService.listPersonalEmailMailboxes).mockRejectedValue({
    response: { data: { error_code: 'PERSONAL_EMAIL_NOT_CONNECTED' } },
  });
  renderPanel();
  expect(await screen.findByText('com_ui_personal_email_admin_required')).toBeInTheDocument();
});

it.each(['messages', 'body'])('clears previously viewed mail when the %s query reports disconnected and safely retries', async (source) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const disconnected = { response: { data: { error_code: 'PERSONAL_EMAIL_NOT_CONNECTED' } } };
  jest.mocked(dataService.listPersonalEmailMailboxes).mockResolvedValue({
    emailAddress: 'owner@example.com', mailboxes: [{ id: 31, name: 'INBOX' }],
  });
  jest.mocked(dataService.listPersonalEmailMessages).mockResolvedValue({
    messages: [{ id: 9, subject: 'Old message', from: [], sentAt: 1 }],
  });
  jest.mocked(dataService.getPersonalEmailMessage).mockResolvedValue({ html: '<p>Old body</p>' });
  renderPanel(client);
  fireEvent.click(await screen.findByRole('button', { name: /Old message/ }));
  expect(await screen.findByText('Old body')).toBeInTheDocument();

  const key = source === 'messages' ? 'personalEmailMessages' : 'personalEmailMessage';
  if (source === 'messages') {
    jest.mocked(dataService.listPersonalEmailMessages).mockRejectedValueOnce(disconnected);
  } else {
    jest.mocked(dataService.getPersonalEmailMessage).mockRejectedValueOnce(disconnected);
  }
  await act(async () => { await client.refetchQueries({ queryKey: [key, 'actor'] }); });
  expect(await screen.findByText('com_ui_personal_email_admin_required')).toBeInTheDocument();
  expect(screen.queryByText('Old message')).not.toBeInTheDocument();
  expect(screen.queryByText('Old body')).not.toBeInTheDocument();
  await waitFor(() => expect(client.getQueryData([key, 'actor', 31, ...(source === 'body' ? [9] : [])])).toBeUndefined());

  jest.mocked(dataService.listPersonalEmailMessages).mockResolvedValue({ messages: [] });
  jest.mocked(dataService.listPersonalEmailMailboxes).mockRejectedValueOnce(disconnected);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  await waitFor(() => {
    expect(dataService.listPersonalEmailMailboxes).toHaveBeenCalledTimes(2);
    expect(client.getQueryState(['personalEmailMailboxes', 'actor'])?.status).toBe('error');
    expect(screen.getByText('com_ui_personal_email_admin_required')).toBeInTheDocument();
  });
  expect(screen.queryByText('Old message')).not.toBeInTheDocument();
  expect(screen.queryByText('Old body')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(await screen.findByText('com_ui_nextcloud_email_inbox_empty')).toBeInTheDocument();
  expect(screen.queryByText('Old body')).not.toBeInTheDocument();
});

it('explains that multiple owned accounts are unsupported', async () => {
  jest.mocked(dataService.listPersonalEmailMailboxes).mockRejectedValue({ response: { data: { error_code: 'PERSONAL_EMAIL_ACCOUNT_SELECTION_REQUIRED' } } });
  renderPanel();
  expect(await screen.findByText('com_ui_personal_email_account_selection_required')).toBeInTheDocument();
});

it('retries a failed message list directly', async () => {
  jest.mocked(dataService.listPersonalEmailMailboxes).mockResolvedValue({ emailAddress: 'owner@example.com', mailboxes: [{ id: 31, name: 'INBOX' }] });
  jest.mocked(dataService.listPersonalEmailMessages).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ messages: [] });
  renderPanel();
  expect(await screen.findByText('com_ui_personal_email_messages_failed')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(await screen.findByText('com_ui_nextcloud_email_inbox_empty')).toBeInTheDocument();
});

it('retries a failed message body directly', async () => {
  jest.mocked(dataService.listPersonalEmailMailboxes).mockResolvedValue({ emailAddress: 'owner@example.com', mailboxes: [{ id: 31, name: 'INBOX' }] });
  jest.mocked(dataService.listPersonalEmailMessages).mockResolvedValue({ messages: [{ id: 9, subject: 'Message', from: [], sentAt: 1 }] });
  jest.mocked(dataService.getPersonalEmailMessage).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ html: '<p>Body</p>' });
  renderPanel();
  fireEvent.click(await screen.findByRole('button', { name: /Message/ }));
  expect(await screen.findByText('com_ui_personal_email_message_failed')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(await screen.findByText('Body')).toBeInTheDocument();
});

it('hides the message list and offers reconnect after authorization fails', async () => {
  jest.mocked(dataService.listPersonalEmailMailboxes).mockResolvedValue({
    emailAddress: 'owner@example.com',
    mailboxes: [{ id: 31, name: 'INBOX' }],
  });
  jest.mocked(dataService.listPersonalEmailMessages).mockRejectedValue({
    response: { data: { error_code: 'NEXTCLOUD_EMAIL_AUTH_FAILED' } },
  });
  renderPanel();
  expect(await screen.findByText('com_ui_personal_email_auth_failed')).toBeInTheDocument();
  expect(screen.queryByLabelText('com_ui_personal_email_app_password')).not.toBeInTheDocument();
  expect(
    screen.queryByRole('region', { name: 'com_ui_personal_email_messages' }),
  ).not.toBeInTheDocument();
});

it('sanitizes message HTML and removes tracking media', async () => {
  jest.mocked(dataService.listPersonalEmailMailboxes).mockResolvedValue({
    emailAddress: 'owner@example.com',
    mailboxes: [{ id: 31, name: 'INBOX' }],
  });
  jest.mocked(dataService.listPersonalEmailMessages).mockResolvedValue({
    messages: [{ id: 9, subject: 'Message', from: [], sentAt: 1 }],
  });
  jest.mocked(dataService.getPersonalEmailMessage).mockResolvedValue({
    html: '<p>Body</p><script>bad()</script><img src="https://tracker.example/pixel">',
  });
  renderPanel();
  fireEvent.click(await screen.findByRole('button', { name: /Message/ }));
  expect(await screen.findByText('Body')).toBeInTheDocument();
  expect(document.querySelector('script, img')).toBeNull();
});
