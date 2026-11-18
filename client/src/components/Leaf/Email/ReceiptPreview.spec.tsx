import { MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  formatPrivateEmailSentResult,
  getPrivateEmailDraftPreview,
  getManualEmailDraftReceipts,
  prepareManualEmailDraft,
  sendManualEmailDraft,
} from 'librechat-data-provider';
import { InteractionHost } from '~/components/InteractionHost';
import ReceiptPreview from './ReceiptPreview';
import SentEmailLink from './SentEmailLink';

jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  getPrivateEmailDraftPreview: jest.fn(),
  getManualEmailDraftReceipts: jest.fn(),
  prepareManualEmailDraft: jest.fn(),
  sendManualEmailDraft: jest.fn(),
}));
jest.mock('~/hooks', () => ({
  useAuthContext: () => ({ isAuthenticated: true, user: { id: 'owner', provider: 'leaf' } }),
  useLocalize: () => (key: string, values?: { score?: number; threshold?: number }) => {
    if (key === 'com_ui_email_crs_score') return `CRS score: ${values?.score}`;
    if (key === 'com_ui_email_crs_threshold') return `Approval threshold: ${values?.threshold}`;
    if (key === 'com_ui_email_crs_sent_after_approval') return 'Sent after approval';
    if (key === 'com_ui_email_crs_approval_required') return 'Approval required before sending';
    if (key === 'com_ui_email_crs_auto_sent') return 'Sent automatically';
    if (key === 'com_ui_email_crs_score_unavailable') return 'CRS score unavailable';
    if (key === 'com_ui_email_crs_threshold_unavailable') return 'Approval threshold unavailable';
    return key;
  },
}));
jest.mock('~/hooks/useLocalize', () => () => (key: string) => key);
jest.mock('~/components/Chat/Input/Composer/EmailPreview', () => () => null);
jest.mock('~/data-provider/Leaf/session', () => ({
  captureLeafSession: () => ({ generation: 1 }),
  subscribeLeafSession: () => () => {},
  isLeafSessionCurrent: () => true,
}));
jest.mock('~/data-provider/Leaf/privateEmail', () => ({
  usePrivateEmailMailboxes: () => ({
    data: { mailboxes: [{ id: 'a'.repeat(24), revision: 1, emailAddress: 'owner@example.test' }] },
  }),
}));

function ChatLocation() {
  return <output aria-label="route">{useLocation().pathname}</output>;
}

beforeEach(() => {
  jest.mocked(getManualEmailDraftReceipts).mockReset().mockResolvedValue([]);
  jest.mocked(prepareManualEmailDraft).mockReset().mockResolvedValue({ ticket: 'reviewed-ticket' });
  jest.mocked(sendManualEmailDraft).mockReset().mockResolvedValue({ status: 'accepted' });
});

it('shows saved sent email references in the chat after reopening', async () => {
  const preview = {
    folder: 'Drafts',
    mailboxId: 'a'.repeat(24),
    mailboxRevision: 1,
    projectId: null,
    conversationId: 'c1',
    uid: 57,
    uidValidity: 12,
  };
  jest.mocked(getManualEmailDraftReceipts).mockResolvedValue([
    {
      mailboxId: preview.mailboxId,
      mailboxRevision: 1,
      folder: 'Sent',
      uid: '9',
      uidValidity: '10',
    },
  ]);
  const renderChat = () => (
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient()}>
        <ReceiptPreview preview={{ kind: 'draft', value: preview }} />
      </QueryClientProvider>
    </MemoryRouter>
  );
  const view = render(renderChat());
  expect(await screen.findByRole('button', { name: 'com_ui_email_open_sent' })).toBeVisible();
  view.unmount();
  render(renderChat());
  expect(await screen.findByRole('button', { name: 'com_ui_email_open_sent' })).toBeVisible();
  expect(getManualEmailDraftReceipts).toHaveBeenCalledWith(preview);
});

it('reviews the edited content before an explicit send, and does not send twice', async () => {
  const preview = {
    folder: 'Drafts',
    mailboxId: 'a'.repeat(24),
    mailboxRevision: 1,
    projectId: null,
    conversationId: 'c1',
    uid: 57,
    uidValidity: 12,
  };
  jest.mocked(getPrivateEmailDraftPreview).mockResolvedValue({
    subject: 'Draft',
    to: 'recipient@example.test',
    cc: '',
    text: 'Original',
    revision: 'a'.repeat(64),
    attachments: [],
  });
  render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient()}>
        <ReceiptPreview preview={{ kind: 'draft', value: preview }} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_open_approval_draft' }));
  const panel = await screen.findByRole('dialog');
  const send = await within(panel).findByRole('button', { name: 'com_ui_email_send_message' });
  expect(send).toBeDisabled();
  await waitFor(() => expect(send).toBeEnabled(), { timeout: 3000 });
  expect(within(panel).queryByText('CRS score: 9')).not.toBeInTheDocument();
  expect(sendManualEmailDraft).not.toHaveBeenCalled();
  fireEvent.click(within(panel).getByRole('button', { name: 'com_ui_email_edit_message' }));
  fireEvent.change(within(panel).getByLabelText('com_ui_email_draft_body'), {
    target: { value: 'Revised' },
  });
  expect(send).toBeDisabled();
  await waitFor(
    () => expect(jest.mocked(prepareManualEmailDraft).mock.lastCall?.[0].edit.text).toBe('Revised'),
    { timeout: 3000 },
  );
  await waitFor(() => expect(send).toBeEnabled());
  fireEvent.click(send);
  fireEvent.click(send);
  await waitFor(() => expect(sendManualEmailDraft).toHaveBeenCalledTimes(1));
  expect(sendManualEmailDraft).toHaveBeenCalledWith('reviewed-ticket');
});

it('opens a draft in the shared chat panel and only navigates when opening the original', async () => {
  const draft = {
    folder: 'Drafts',
    mailboxId: 'a'.repeat(24),
    mailboxRevision: 1,
    projectId: null,
    conversationId: 'c1',
    uid: 57,
    uidValidity: 12,
  };
  jest.mocked(getPrivateEmailDraftPreview).mockResolvedValue({
    subject: 'Saved draft',
    to: 'recipient@example.test',
    cc: '',
    text: 'Verified draft text',
    revision: 'a'.repeat(64),
    attachments: [],
  });
  render(
    <MemoryRouter initialEntries={['/c/c1']}>
      <QueryClientProvider client={new QueryClient()}>
        <ReceiptPreview preview={{ kind: 'draft', value: draft }} />
        <ChatLocation />
      </QueryClientProvider>
    </MemoryRouter>,
  );

  const trigger = screen.getByRole('button', { name: 'com_ui_email_open_approval_draft' });
  expect(trigger).toHaveClass('text-link', 'w-fit');
  expect(trigger).not.toHaveClass('w-full', 'bg-button-primary');
  expect(trigger.querySelector('img')).toHaveAttribute('src', '/assets/email-approval-icon.png');
  fireEvent.click(trigger);
  const panel = screen.getByRole('dialog', { name: 'com_ui_email_open_approval_draft' });
  expect(await within(panel).findByText('Verified draft text')).toBeInTheDocument();
  expect(getPrivateEmailDraftPreview).toHaveBeenCalledWith(draft);
  expect(screen.getByLabelText('route')).toHaveTextContent('/c/c1');

  fireEvent.click(within(panel).getByRole('button', { name: 'com_ui_close' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
  expect(screen.getByLabelText('route')).toHaveTextContent('/c/c1');

  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole('link', { name: 'com_ui_email_open_roundcube_source' }));
  expect(screen.getByLabelText('route')).toHaveTextContent('/email');
});

it('shows the verified CRS score beside a sent email and inside its preview', () => {
  const reference = {
    mailboxId: 'a'.repeat(24),
    mailboxRevision: 1,
    folder: 'Sent',
    uid: '42',
    uidValidity: '12',
  };
  const output = [
    'EMAIL_SEND_ACCEPTED',
    'CRS score 9 · review threshold 16 · CRS_SCORE_ABOVE_THRESHOLD',
    formatPrivateEmailSentResult(reference),
  ].join('\n');
  render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient()}>
        <SentEmailLink output={output} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  expect(screen.getByText('Sent after approval')).toBeVisible();
  expect(screen.getByText('CRS score: 9')).toBeVisible();
  expect(screen.getByText('Approval threshold: 16')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_open_sent' }));
  const panel = within(screen.getByRole('dialog'));
  expect(panel.getByText('Sent after approval')).toBeVisible();
  expect(panel.getByText('CRS score: 9')).toBeVisible();
  expect(panel.getByText('Approval threshold: 16')).toBeVisible();
});

it('shows the CRS score when a send is held for approval', () => {
  render(
    <MemoryRouter>
      <SentEmailLink
        output={[
          'EMAIL_SEND_APPROVAL_REQUIRED',
          'CRS result: approval required · score 20 · review threshold 16',
        ].join('\n')}
      />
    </MemoryRouter>,
  );
  expect(screen.getByText('CRS score: 20')).toBeVisible();
  expect(screen.getByText('Approval threshold: 16')).toBeVisible();
  expect(screen.getByText('Approval required before sending')).toBeVisible();
});

it('does not invent a CRS score when the sent result has no verified score', () => {
  const reference = {
    mailboxId: 'a'.repeat(24),
    mailboxRevision: 1,
    folder: 'Sent',
    uid: '42',
    uidValidity: '12',
  };
  const output = [
    'EMAIL_SEND_ACCEPTED',
    'Original CRS assessment could not be verified.',
    formatPrivateEmailSentResult(reference),
  ].join('\n');
  render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient()}>
        <SentEmailLink output={output} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  expect(screen.getByText('CRS score unavailable')).toBeVisible();
  expect(screen.getByText('Approval threshold unavailable')).toBeVisible();
});

it('keeps draft navigation visible while opening and switching two drafts in either order', async () => {
  const base = {
    folder: 'Drafts',
    mailboxId: 'a'.repeat(24),
    mailboxRevision: 1,
    projectId: null,
    conversationId: 'c1',
    uidValidity: 12,
  };
  jest.mocked(getPrivateEmailDraftPreview).mockImplementation(async (preview) => ({
    subject: preview.uid === 1 ? 'First draft' : 'Second draft',
    to: 'recipient@example.test',
    cc: '',
    text: 'Verified draft text',
    revision: 'a'.repeat(64),
    attachments: [],
  }));
  render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient()}>
        <InteractionHost>
          <ReceiptPreview preview={{ kind: 'draft', value: { ...base, uid: 1 } }} />
          <ReceiptPreview preview={{ kind: 'draft', value: { ...base, uid: 2 } }} />
        </InteractionHost>
      </QueryClientProvider>
    </MemoryRouter>,
  );
  const [first, second] = screen.getAllByRole('button', {
    name: 'com_ui_email_open_approval_draft',
  });
  fireEvent.click(second);
  expect(await screen.findByText('Second draft')).toBeVisible();
  expect(screen.getByRole('navigation', { name: 'com_ui_interaction_tabs' })).toHaveTextContent(
    'com_ui_interaction_count_one',
  );
  fireEvent.click(first);
  expect(await screen.findByText('First draft')).toBeVisible();
  expect(screen.getByRole('navigation', { name: 'com_ui_interaction_tabs' })).toHaveTextContent(
    'com_ui_interaction_count',
  );
  fireEvent.click(second);
  expect(screen.getByText('Second draft')).toBeVisible();
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'com_ui_close' }));
  expect(screen.getByText('First draft')).toBeVisible();
  expect(screen.getByRole('navigation', { name: 'com_ui_interaction_tabs' })).toHaveTextContent(
    'com_ui_interaction_count_one',
  );
});

it('shows attachment names from the verified draft', async () => {
  const draft = {
    folder: 'Drafts',
    mailboxId: 'a'.repeat(24),
    mailboxRevision: 1,
    projectId: null,
    conversationId: 'c1',
    uid: 58,
    uidValidity: 12,
  };
  jest.mocked(getPrivateEmailDraftPreview).mockResolvedValue({
    subject: 'Draft',
    to: 'recipient@example.test',
    cc: '',
    text: 'Text',
    revision: 'b'.repeat(64),
    attachments: [{ filename: 'quote.pdf', contentType: 'application/pdf', size: 18 }],
  });
  render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient()}>
        <ReceiptPreview preview={{ kind: 'draft', value: draft }} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_email_open_approval_draft' }));
  expect(await screen.findByText('quote.pdf')).toBeVisible();
});
