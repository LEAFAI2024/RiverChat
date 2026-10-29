import { dataService } from 'librechat-data-provider';
import { fireEvent, render, screen } from '@testing-library/react';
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
    connectPersonalEmail: jest.fn(),
    disconnectPersonalEmail: jest.fn(),
  },
}));

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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

it('explains the ownership gate and allows existing credentials to be disconnected', async () => {
  jest.mocked(dataService.listPersonalEmailMailboxes).mockRejectedValue({
    response: { data: { error_code: 'PERSONAL_EMAIL_OWNER_BINDING_UNAVAILABLE' } },
  });
  jest.mocked(dataService.disconnectPersonalEmail).mockResolvedValue({ connected: false });
  renderPanel();
  expect(
    await screen.findByText('com_ui_personal_email_owner_binding_unavailable'),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_personal_email_disconnect' }));
  expect(await screen.findByText('com_ui_personal_email_disconnected')).toBeInTheDocument();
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
  expect(screen.getByLabelText('com_ui_personal_email_app_password')).toBeInTheDocument();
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
