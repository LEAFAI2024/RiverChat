import React from 'react';
import { RecoilRoot } from 'recoil';
import { Provider as JotaiProvider, createStore } from 'jotai';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { Agents } from 'librechat-data-provider';
import {
  pendingApprovalActionFamily,
  approvalPanelOpenFamily,
  whatsappReviewActionFamily,
} from '../state';
import ApprovalProvider, { useApprovalContext } from '../../Messages/Content/ApprovalContext';
import { PendingToolApprovalButton, PendingToolApprovalPanel } from '../Review';
import { composerOverlayCountFamily } from '~/components/Chat/Input/overlay';
import { InteractionHost } from '~/components/InteractionHost';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string | number, string | number>) => {
    const labels: Record<string, string> = {
      com_ui_review_action: 'Review 1 action',
      com_ui_review_actions: `Review ${values?.[0]} actions`,
      com_ui_review_run_command: 'Run command',
      com_ui_review_create_file: `Create ${values?.[0]}`,
      com_ui_review_create_file_generic: 'Create file',
      com_ui_review_edit_file: `Edit ${values?.[0]}`,
      com_ui_review_edit_file_generic: 'Edit file',
      com_ui_proposed_command: 'Proposed command',
      com_ui_proposed_contents: 'Proposed contents',
      com_ui_proposed_replacements: 'Proposed replacements',
      com_ui_proposed_arguments: 'Proposed arguments',
      com_ui_decisions_selected: `${values?.[0]} of ${values?.[1]} decisions selected`,
      com_ui_approve: 'Approve',
      com_ui_reject: 'Reject',
      com_ui_continue: 'Continue',
      com_ui_collapse: 'Collapse',
      com_ui_close: 'Close',
      com_ui_whatsapp_view_draft: 'View WhatsApp draft',
      com_ui_whatsapp_review_message: 'Review WhatsApp message',
      com_ui_whatsapp_approval_text: 'Message text',
      com_ui_whatsapp_recipient: `Recipient ${values?.[0]}`,
      com_ui_whatsapp_edit_message: 'Edit message',
      com_ui_whatsapp_send_message: 'Send message',
      com_ui_whatsapp_cancel_message: 'Cancel message',
      com_ui_whatsapp_send_all: 'Approve and send all included messages',
      com_ui_whatsapp_cancel_all: 'Cancel all messages',
      com_ui_whatsapp_exclude_draft: 'Exclude this message from sending',
      com_ui_email_view_draft: 'View email draft',
      com_ui_email_open_approval_draft: 'View email draft',
      com_ui_email_draft_ready: "I've prepared your email draft.",
      com_ui_email_awaiting_approval: 'Awaiting your approval',
      com_ui_email_review_unavailable: 'This email draft is no longer available.',
      com_ui_email_draft: 'Email draft',
      com_ui_email_crs_score: `CRS score: ${values?.score}`,
      com_ui_email_crs_original_score: `Original email CRS score: ${values?.score}`,
      com_ui_email_crs_score_unavailable: 'CRS score unavailable',
      com_ui_email_crs_threshold: `Approval threshold: ${values?.threshold}`,
      com_ui_email_crs_threshold_unavailable: 'Approval threshold unavailable',
      com_ui_email_draft_to: 'To',
      com_ui_email_draft_cc: 'Cc',
      com_ui_email_draft_bcc: 'Bcc',
      com_ui_email_draft_subject: 'Subject',
      com_ui_email_draft_body: 'Message',
      com_ui_email_edit_message: 'Edit message',
      com_ui_email_discard_edit: 'Discard edits',
      com_ui_email_cancel_message: 'Cancel message',
      com_ui_email_send_message: 'Send message',
      com_ui_email_draft_unavailable: "This email draft can't be displayed. Cancel the message.",
      com_ui_email_invalid_draft:
        'Check the email addresses, subject, and message, then try again.',
      com_ui_email_attachments_included: `${values?.[0]} attachment(s) are included and can't be reviewed here.`,
    };
    return labels[key] ?? key;
  },
}));

jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) => (key === 'com_ui_close' ? 'Close' : key),
}));

jest.mock('~/data-provider', () => ({
  useSubmitToolApprovalMutation: () => ({ mutate: jest.fn() }),
  useSubmitAskAnswerMutation: () => ({ mutate: jest.fn() }),
}));

jest.mock('~/store/agents', () => ({
  useGetEphemeralAgent: () => () => undefined,
}));

const pendingAction: Agents.PendingAction = {
  actionId: 'action-1',
  streamId: 'stream-1',
  conversationId: 'conversation-1',
  createdAt: 1000,
  payload: {
    type: 'tool_approval',
    action_requests: [
      {
        name: 'create_file',
        source: 'librechat_code',
        tool_call_id: 'call-1',
        arguments: { path: 'src/new.ts', content: 'export const value = 1;' },
      },
      {
        name: 'bash_tool',
        source: 'librechat_code',
        tool_call_id: 'call-2',
        arguments: { command: 'npm test -- new' },
      },
    ],
    review_configs: [
      {
        action_name: 'create_file',
        tool_call_id: 'call-1',
        allowed_decisions: ['approve', 'reject'],
      },
      {
        action_name: 'bash_tool',
        tool_call_id: 'call-2',
        allowed_decisions: ['approve', 'reject'],
      },
    ],
  },
};

function renderWhatsAppRequests(
  requests: Agents.ToolApprovalInterruptPayload['action_requests'],
  observer?: React.ReactNode,
) {
  const action: Agents.PendingAction = {
    ...pendingAction,
    payload: {
      type: 'tool_approval',
      action_requests: requests,
      review_configs: requests.map((request) => ({
        action_name: request.name,
        tool_call_id: request.tool_call_id,
        allowed_decisions: ['approve', 'reject', 'edit'],
      })),
    },
  };
  const store = createStore();
  store.set(pendingApprovalActionFamily('conversation-1'), action);
  render(
    <RecoilRoot>
      <JotaiProvider store={store}>
        <InteractionHost>
          <ApprovalProvider pendingAction={action}>
            <PendingToolApprovalPanel conversationId="conversation-1" />
            <PendingToolApprovalButton conversationId="conversation-1" />
            {observer}
          </ApprovalProvider>
        </InteractionHost>
      </JotaiProvider>
    </RecoilRoot>,
  );
  return { store, action };
}

function openWhatsAppFromThread(store: ReturnType<typeof createStore>, actionId: string) {
  act(() => {
    store.set(whatsappReviewActionFamily('conversation-1'), actionId);
    store.set(approvalPanelOpenFamily('conversation-1'), true);
  });
}

function DecisionObserver({ actionId, toolCallId }: { actionId: string; toolCallId: string }) {
  const { getDecision } = useApprovalContext();
  return (
    <output data-testid="email-decision">
      {JSON.stringify(getDecision(actionId, toolCallId))}
    </output>
  );
}

const whatsappRequest = {
  name: 'leaf_company_whatsapp_send',
  tool_call_id: 'call-wa',
  arguments: { chatId: '60164154938@s.whatsapp.net', text: 'Draft text' },
};

describe('PendingToolApproval', () => {
  test('shows the supplied email icon and full email, keeps it editable, and sends only after approval', async () => {
    const body = Array.from(
      { length: 700 },
      (_, index) => `Full email paragraph ${index + 1}`,
    ).join('\n');
    const action: Agents.PendingAction = {
      ...pendingAction,
      payload: {
        type: 'tool_approval',
        action_requests: [
          {
            name: 'leaf_private_email_send',
            tool_call_id: 'call-email',
            description: 'CRS score 9 · review threshold 16 · CRS_SCORE_ABOVE_THRESHOLD',
            arguments: {
              action: 'send',
              to: ['recipient@example.test'],
              cc: [],
              bcc: [],
              subject: 'A long email',
              text: body,
              attachments: [],
            },
          },
        ],
        review_configs: [
          {
            action_name: 'leaf_private_email_send',
            tool_call_id: 'call-email',
            allowed_decisions: ['approve', 'reject', 'edit'],
          },
        ],
      },
    };
    const store = createStore();
    store.set(pendingApprovalActionFamily('conversation-1'), action);
    render(
      <RecoilRoot>
        <JotaiProvider store={store}>
          <InteractionHost>
            <ApprovalProvider pendingAction={action}>
              <PendingToolApprovalPanel conversationId="conversation-1" />
              <PendingToolApprovalButton conversationId="conversation-1" />
              <DecisionObserver actionId="action-1" toolCallId="call-email" />
            </ApprovalProvider>
          </InteractionHost>
        </JotaiProvider>
      </RecoilRoot>,
    );

    const panel = await screen.findByRole('dialog', { name: 'Email draft' });
    const entry = screen.getByRole('button', { name: /View email draft/ });
    expect(entry.querySelector('img')).toHaveAttribute('src', '/assets/email-approval-icon.png');
    expect(entry).toHaveClass('w-fit', 'text-link');
    expect(entry).not.toHaveClass('w-full', 'bg-button-primary');
    expect(entry).toHaveAttribute('aria-haspopup', 'dialog');
    expect(screen.getByText('Awaiting your approval')).toBeVisible();
    expect(within(panel).getAllByText('recipient@example.test')).toHaveLength(2);
    expect(within(panel).getByText('A long email')).toBeVisible();
    expect(within(panel).getByText('CRS score: 9')).toBeVisible();
    expect(
      within(panel).getByText('Full email paragraph 700', { exact: false }),
    ).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Cancel message' })).toBeEnabled();
    expect(within(panel).getByRole('button', { name: 'Send message' })).toBeEnabled();

    fireEvent.click(within(panel).getByRole('button', { name: 'Edit message' }));
    fireEvent.change(within(panel).getByRole('textbox', { name: 'To' }), {
      target: { value: 'final@example.test' },
    });
    expect(within(panel).getByText('Original email CRS score: 9')).toBeVisible();
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Subject' }), {
      target: { value: 'Final subject' },
    });
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Message' }), {
      target: { value: 'Final message' },
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'Send message' }));
    expect(screen.getByTestId('email-decision')).toHaveTextContent('"decision":"edit"');
    expect(screen.getByTestId('email-decision')).toHaveTextContent('"to":["final@example.test"]');
    expect(screen.getByTestId('email-decision')).toHaveTextContent('"subject":"Final subject"');
    expect(screen.getByTestId('email-decision')).toHaveTextContent('"text":"Final message"');
  });

  test('does not enable sending when the email draft cannot be parsed', async () => {
    const action: Agents.PendingAction = {
      ...pendingAction,
      payload: {
        type: 'tool_approval',
        action_requests: [
          {
            name: 'leaf_private_email_send',
            tool_call_id: 'call-email',
            arguments: {
              action: 'send',
              to: [],
              cc: [],
              bcc: [],
              subject: 'Missing recipient',
              text: '',
              attachments: [],
            },
          },
        ],
        review_configs: [
          {
            action_name: 'leaf_private_email_send',
            tool_call_id: 'call-email',
            allowed_decisions: ['approve', 'reject', 'edit'],
          },
        ],
      },
    };
    const store = createStore();
    store.set(pendingApprovalActionFamily('conversation-1'), action);
    render(
      <RecoilRoot>
        <JotaiProvider store={store}>
          <InteractionHost>
            <ApprovalProvider pendingAction={action}>
              <PendingToolApprovalPanel conversationId="conversation-1" />
              <PendingToolApprovalButton conversationId="conversation-1" />
            </ApprovalProvider>
          </InteractionHost>
        </JotaiProvider>
      </RecoilRoot>,
    );
    fireEvent.click(screen.getByRole('button', { name: /View email draft/ }));
    const panel = await screen.findByRole('dialog', { name: 'Email draft' });
    expect(within(panel).getByRole('alert')).toHaveTextContent(
      "This email draft can't be displayed.",
    );
    expect(within(panel).getByRole('button', { name: 'Send message' })).toBeDisabled();
    expect(within(panel).getByRole('button', { name: 'Cancel message' })).toBeEnabled();
  });

  test('allows rejection of unreadable WhatsApp arguments without enabling approval', () => {
    renderWhatsAppRequests([
      { ...whatsappRequest, arguments: { chatId: '60164154938@s.whatsapp.net' } },
    ]);
    fireEvent.click(screen.getByRole('button', { name: /View WhatsApp draft/ }));
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel message' })).toBeEnabled();
  });

  test('keeps multi-message approval closed and offers an explicit complete-batch send', () => {
    const { store, action } = renderWhatsAppRequests([
      whatsappRequest,
      {
        ...whatsappRequest,
        tool_call_id: 'call-wa-2',
        arguments: { chatId: '60123456789@s.whatsapp.net', text: 'Second draft' },
      },
    ]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    openWhatsAppFromThread(store, action.actionId);
    expect(screen.getByText('+60123456789')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Continue' })).not.toBeInTheDocument();
    expect(
      screen.getAllByRole('checkbox', { name: 'Exclude this message from sending' }),
    ).toHaveLength(2);
    expect(
      screen.getByRole('button', { name: 'Approve and send all included messages' }),
    ).toBeEnabled();
  });

  test('opens WhatsApp drafts from the thread and preserves exact edits across popup close', () => {
    const whatsappAction: Agents.PendingAction = {
      ...pendingAction,
      payload: {
        type: 'tool_approval',
        action_requests: [
          {
            name: 'leaf_company_whatsapp_send',
            tool_call_id: 'call-wa',
            arguments: {
              groupId: '764',
              accountId: 'dcd09574-da15-4bf0-a97c-2afe58b7ff09',
              chatId: '60164154938@s.whatsapp.net',
              text: 'Original draft',
            },
          },
        ],
        review_configs: [
          {
            action_name: 'leaf_company_whatsapp_send',
            tool_call_id: 'call-wa',
            allowed_decisions: ['approve', 'reject', 'edit'],
          },
        ],
      },
    };
    const store = createStore();
    store.set(pendingApprovalActionFamily('conversation-1'), whatsappAction);
    render(
      <RecoilRoot>
        <JotaiProvider store={store}>
          <InteractionHost>
            <ApprovalProvider pendingAction={whatsappAction}>
              <PendingToolApprovalPanel conversationId="conversation-1" />
              <PendingToolApprovalButton conversationId="conversation-1" />
            </ApprovalProvider>
          </InteractionHost>
        </JotaiProvider>
      </RecoilRoot>,
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(store.get(composerOverlayCountFamily('conversation-1'))).toBe(0);
    openWhatsAppFromThread(store, whatsappAction.actionId);
    expect(screen.getByRole('dialog', { name: 'Review WhatsApp message' })).toBeInTheDocument();
    expect(screen.getByText('+60164154938')).toBeInTheDocument();
    expect(
      screen.queryByText(/accountId|s\.whatsapp\.net|Proposed arguments/),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Edit message' }));
    const editor = screen.getByRole('textbox', { name: 'Message text' });
    fireEvent.change(editor, { target: { value: '' } });
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    fireEvent.change(editor, { target: { value: '  Human final text\nunchanged whitespace  ' } });
    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(store.get(pendingApprovalActionFamily('conversation-1'))).toEqual(whatsappAction);
    openWhatsAppFromThread(store, whatsappAction.actionId);
    expect(screen.getByRole('textbox', { name: 'Message text' })).toHaveValue(
      '  Human final text\nunchanged whitespace  ',
    );
  });
  test('shows message text without WhatsApp transport arguments in a mixed batch', async () => {
    const args = {
      ...whatsappRequest.arguments,
      accountId: 'private-account-id',
      groupId: '764',
    };
    const { store, action } = renderWhatsAppRequests([
      { ...whatsappRequest, arguments: args },
      {
        name: 'bash_tool',
        source: 'librechat_code',
        tool_call_id: 'call-bash',
        arguments: { command: 'npm test -- new' },
      },
    ]);

    expect(await screen.findByRole('region', { name: 'Review 2 actions' })).toBeVisible();
    expect(screen.getByText('Draft text')).toBeVisible();
    expect(screen.getByText('Recipient +60164154938')).toBeVisible();
    expect(screen.getByText('npm test -- new')).toBeVisible();
    expect(screen.getByText('Proposed command')).toBeVisible();
    expect(
      screen.queryByText(/accountId|private-account-id|s\.whatsapp\.net/),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(JSON.stringify(args))).not.toBeInTheDocument();
    expect(store.get(pendingApprovalActionFamily('conversation-1'))).toEqual(action);
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
  });
  test('reviews the authoritative batch beside the composer and can be collapsed', async () => {
    const jotaiStore = createStore();
    jotaiStore.set(pendingApprovalActionFamily('conversation-1'), pendingAction);
    render(
      <RecoilRoot>
        <JotaiProvider store={jotaiStore}>
          <ApprovalProvider pendingAction={pendingAction}>
            <PendingToolApprovalPanel conversationId="conversation-1" />
            <PendingToolApprovalButton conversationId="conversation-1" />
          </ApprovalProvider>
        </JotaiProvider>
      </RecoilRoot>,
    );

    expect(await screen.findByRole('region', { name: 'Review 2 actions' })).toBeInTheDocument();
    expect(jotaiStore.get(composerOverlayCountFamily('conversation-1'))).toBe(1);
    expect(screen.getByText(/Create src\/new\.ts/)).toBeInTheDocument();
    expect(screen.getByText('npm test -- new')).toBeInTheDocument();
    expect(screen.getByText('0 of 2 decisions selected')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();

    const approvals = screen.getAllByRole('button', { name: 'Approve' });
    fireEvent.click(approvals[0]);
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    fireEvent.click(approvals[1]);
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
    expect(screen.getByText('2 of 2 decisions selected')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Collapse' }));
    expect(screen.queryByRole('region', { name: 'Review 2 actions' })).not.toBeInTheDocument();
    expect(jotaiStore.get(composerOverlayCountFamily('conversation-1'))).toBe(0);
    expect(screen.getByTestId('pending-tool-approval-button')).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });
});

test('shows the actual risk status in a mixed email batch and disallows malformed approval', () => {
  renderWhatsAppRequests([
    {
      name: 'leaf_private_email_send',
      tool_call_id: 'email-valid',
      description: 'CRS could not score this email · CRS_POLICY_REQUIRED',
      arguments: JSON.stringify({
        to: ['customer@example.test'],
        cc: [],
        bcc: [],
        subject: 'Quotation',
        text: 'Exact body',
        attachments: [],
      }),
    },
    { name: 'leaf_private_email_send', tool_call_id: 'email-invalid', arguments: '{malformed' },
  ]);
  expect(screen.getByText('Exact body')).toBeVisible();
  expect(screen.getByText('com_ui_email_crs_unscorable')).toBeVisible();
  expect(screen.queryByText(/CRS_POLICY_REQUIRED/)).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_email_preview_failed');
  expect(screen.getAllByText('CRS score unavailable')).toHaveLength(2);
  expect(screen.getAllByText('Approval threshold unavailable')).toHaveLength(2);
  expect(screen.getAllByRole('button', { name: 'Approve' })).toHaveLength(1);
});

test('cancels an unscorable email with a rejection decision', () => {
  renderWhatsAppRequests(
    [
      {
        name: 'leaf_private_email_send',
        tool_call_id: 'email-cancel',
        description: 'CRS could not score this email · CRS_POLICY_REQUIRED',
        arguments: {
          action: 'send',
          to: ['customer@example.test'],
          cc: [],
          bcc: [],
          subject: 'Test',
          text: 'Test',
          attachments: [],
        },
      },
    ],
    <DecisionObserver actionId="action-1" toolCallId="email-cancel" />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Cancel message' }));
  expect(screen.getByTestId('email-decision')).toHaveTextContent('reject');
});
