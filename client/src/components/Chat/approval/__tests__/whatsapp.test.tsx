import React from 'react';
import { RecoilRoot } from 'recoil';
import { Provider, createStore } from 'jotai';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { activeGenerationCreatedAtByConvoId } from '@librechat/chat/react';
import type { Agents } from 'librechat-data-provider';
import { approvalPanelOpenFamily, pendingApprovalActionFamily } from '../state';
import ApprovalProvider from '../../Messages/Content/ApprovalContext';
import { whatsappDraft, validWhatsAppDraftText } from '../whatsapp';
import ToolApproval from '../../Messages/Content/ToolApproval';
import { ChatContext } from '~/Providers/ChatContext';
import { PendingToolApprovalPanel } from '../Review';

const mockSubmit = jest.fn();
jest.mock('~/data-provider', () => ({
  useSubmitToolApprovalMutation: () => ({ mutate: mockSubmit }),
  useSubmitAskAnswerMutation: () => ({ mutate: jest.fn() }),
}));
jest.mock('~/store/agents', () => ({ useGetEphemeralAgent: () => () => undefined }));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string | number>) => {
    const labels = jest.requireActual('~/locales/en/translation.json');
    return String(labels[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_: string, slot: string) =>
      String(values?.[slot] ?? ''),
    );
  },
}));

const original = {
  groupId: '764',
  accountId: 'number-1',
  chatId: '123@g.us',
  text: 'Original draft',
  clientRequestId: '12345678-1234-4123-8123-123456789012',
  policyVersion: 7,
  source: { conversationId: 'original-conversation', instructionMessageId: 'human-1' },
};
function setup(
  args: Record<string, unknown> | string = original,
  name = 'leaf_company_whatsapp_send',
  allowed: Agents.ToolApprovalDecisionType[] = ['approve', 'reject', 'edit'],
  thread = false,
) {
  const pending: Agents.PendingAction = {
    actionId: 'action-1',
    streamId: 'stream-1',
    createdAt: 1000,
    payload: {
      type: 'tool_approval',
      action_requests: [{ name, tool_call_id: 'call-1', arguments: args }],
      review_configs: [{ action_name: name, tool_call_id: 'call-1', allowed_decisions: allowed }],
    },
  };
  const store = createStore();
  store.set(activeGenerationCreatedAtByConvoId('conversation-1'), 1000);
  store.set(pendingApprovalActionFamily('conversation-1'), pending);
  render(
    <RecoilRoot>
      <Provider store={store}>
        <ChatContext.Provider
          value={
            {
              conversation: {
                conversationId: 'conversation-1',
                endpoint: 'agents',
                agent_id: 'agent-1',
              },
            } as React.ContextType<typeof ChatContext>
          }
        >
          <ApprovalProvider pendingAction={pending}>
            {thread && (
              <div data-testid="thread-approval">
                <ToolApproval
                  approval={{ actionId: pending.actionId, allowed_decisions: allowed }}
                  toolCallId="call-1"
                  toolName={name}
                  args={args}
                />
              </div>
            )}
            <PendingToolApprovalPanel conversationId="conversation-1" />
          </ApprovalProvider>
        </ChatContext.Provider>
      </Provider>
    </RecoilRoot>,
  );
  return { store, pending };
}

beforeEach(() => mockSubmit.mockClear());

test('friendly draft displays exact recipient and plain text, approval uses native owner/epoch resume', () => {
  setup();
  expect(screen.getByText('Recipient: 123@g.us')).toBeInTheDocument();
  expect(screen.getByText('Original draft')).toBeInTheDocument();
  expect(screen.queryByText(/"policyVersion"/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  expect(mockSubmit.mock.calls[0][0]).toMatchObject({
    conversationId: 'conversation-1',
    actionId: 'action-1',
    generationCreatedAt: 1000,
    decisions: [{ tool_call_id: 'call-1', decision: 'approve' }],
  });
});

test('human edit submits exact final text and preserves every original scope/recipient/policy field', () => {
  setup(JSON.stringify(original));
  fireEvent.click(screen.getByRole('button', { name: 'Edit message' }));
  const text = screen.getByRole('textbox', { name: 'Message text' });
  expect(text).toHaveValue(original.text);
  expect(text).not.toHaveClass('font-mono');
  const finalText = '  Human final draft\n{"chatId":"do not reinterpret as fields"}  ';
  fireEvent.change(text, { target: { value: finalText } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect(mockSubmit.mock.calls[0][0].decisions).toEqual([
    { tool_call_id: 'call-1', decision: 'edit', editedArguments: { ...original, text: finalText } },
  ]);
  expect(screen.getByRole('textbox', { name: 'Message text' })).toBeDisabled();
});

test.each(['', '   ', '\0bad', 'x'.repeat(65537)])(
  'invalid technical text cannot submit (%#)',
  (value) => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Edit message' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Message text' }), { target: { value } });
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Message text' })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(mockSubmit).not.toHaveBeenCalled();
  },
);

test('arbitrary human wording has no content restriction and max technical boundary is allowed', () => {
  setup();
  fireEvent.click(screen.getByRole('button', { name: 'Edit message' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Message text' }), {
    target: { value: 'x'.repeat(65536) },
  });
  expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
});

test('server disallowing edit never offers a text editing capability', () => {
  setup(original, 'leaf_company_whatsapp_send', ['approve', 'reject']);
  expect(screen.queryByRole('button', { name: 'Edit message' })).not.toBeInTheDocument();
});

test('malformed WhatsApp draft fails closed instead of offering JSON edits or guessed identity', () => {
  setup({ text: 'draft without recipient' });
  expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Edit message' })).toBeDisabled();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
  expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
});

test('non-WhatsApp retains existing JSON edit resolution', () => {
  setup({ path: 'old.ts' }, 'create_file');
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const text = screen.getByRole('textbox', { name: 'Edit' });
  expect(text).toHaveValue(JSON.stringify({ path: 'old.ts' }, null, 2));
  fireEvent.change(text, { target: { value: '{"path":"new.ts"}' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect(mockSubmit.mock.calls[0][0].decisions).toEqual([
    { tool_call_id: 'call-1', decision: 'edit', editedArguments: { path: 'new.ts' } },
  ]);
});

test('next action does not inherit a previous human edit', () => {
  const { store, pending } = setup();
  fireEvent.click(screen.getByRole('button', { name: 'Edit message' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Message text' }), {
    target: { value: 'old action text' },
  });
  act(() =>
    store.set(pendingApprovalActionFamily('conversation-1'), { ...pending, actionId: 'action-2' }),
  );
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Edit message' }));
  expect(screen.getByRole('textbox', { name: 'Message text' })).toHaveValue(original.text);
});

test('parser accepts only exact send tool object and never invents missing fields', () => {
  expect(whatsappDraft('leaf_company_whatsapp_send', '{')).toBeNull();
  expect(whatsappDraft('leaf_company_whatsapp_send', '[]')).toBeNull();
  expect(whatsappDraft('leaf_company_whatsapp_read', original)).toBeNull();
  expect(whatsappDraft('leaf_company_whatsapp_send', { chatId: ' ' })).toBeNull();
  expect(validWhatsAppDraftText('  fine\n')).toBe(true);
});

test('collapse and reopen preserves the human draft without changing the original preview', () => {
  const { store } = setup();
  fireEvent.click(screen.getByRole('button', { name: 'Edit message' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Message text' }), {
    target: { value: 'Final after reopen' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Collapse' }));
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  act(() => store.set(approvalPanelOpenFamily('conversation-1'), true));
  expect(screen.getByRole('textbox', { name: 'Message text' })).toHaveValue('Final after reopen');
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect(mockSubmit.mock.calls[0][0].decisions[0].editedArguments).toEqual({
    ...original,
    text: 'Final after reopen',
  });
});

test('WhatsApp shows the full draft beyond the generic JSON preview budget', () => {
  const text = 'full draft '.repeat(1200) + 'final visible ending';
  setup({ ...original, text });
  expect(screen.getByText(text)).toHaveTextContent('final visible ending');
  fireEvent.click(screen.getByRole('button', { name: 'Edit message' }));
  expect(screen.getByRole('textbox', { name: 'Message text' })).toHaveValue(text);
});

test('simultaneous thread and composer keep one plain-text decision while collapsing and reopening', () => {
  const { store } = setup(
    original,
    'leaf_company_whatsapp_send',
    ['approve', 'reject', 'edit'],
    true,
  );
  expect(screen.getAllByRole('button', { name: 'Edit message' })).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Edit message' }));
  const finalText = '  Human draft is plain text, not JSON.\nKeep my final wording.  ';
  fireEvent.change(screen.getByRole('textbox', { name: 'Message text' }), {
    target: { value: finalText },
  });
  expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Collapse' }));
  expect(screen.getByRole('textbox', { name: 'Message text' })).toHaveValue(finalText);
  expect(screen.queryByRole('textbox', { name: 'Edit' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Submit' })).toBeEnabled();
  act(() => store.set(approvalPanelOpenFamily('conversation-1'), true));
  expect(screen.getAllByRole('textbox', { name: 'Message text' })).toHaveLength(1);
  expect(screen.getByRole('textbox', { name: 'Message text' })).toHaveValue(finalText);
  expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  expect(mockSubmit.mock.calls[0][0].decisions).toEqual([
    { tool_call_id: 'call-1', decision: 'edit', editedArguments: { ...original, text: finalText } },
  ]);
});
