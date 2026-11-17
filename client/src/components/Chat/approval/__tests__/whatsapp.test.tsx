import React from 'react';
import { RecoilRoot } from 'recoil';
import { Provider, createStore, useAtomValue } from 'jotai';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { activeGenerationCreatedAtByConvoId } from '@librechat/chat/react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { dataService, serializeWhatsAppOutboundPresentation } from 'librechat-data-provider';
import type { Agents } from 'librechat-data-provider';
import {
  isWhatsAppBatch,
  whatsappDraft,
  validWhatsAppDraftText,
  whatsappSurfaceKey,
} from '../whatsapp';
import { approvalPanelOpenFamily, pendingApprovalActionFamily } from '../state';
import { PendingToolApprovalPanel, PendingToolApprovalButton } from '../Review';
import ApprovalProvider from '../../Messages/Content/ApprovalContext';
import { InteractionHost } from '~/components/InteractionHost';
import ToolApproval from '../../Messages/Content/ToolApproval';
import InteractionPanel from '~/components/InteractionPanel';
import { ChatContext } from '~/Providers/ChatContext';

const mockSubmit = jest.fn();
const mockLocalize = (key: string, values?: Record<string, string | number>) => {
  const labels = jest.requireActual('~/locales/en/translation.json');
  return String(labels[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_: string, slot: string) =>
    String(values?.[slot] ?? ''),
  );
};
jest.mock('~/data-provider', () => ({
  useSubmitToolApprovalMutation: () => ({ mutate: mockSubmit }),
  useSubmitAskAnswerMutation: () => ({ mutate: jest.fn() }),
}));
jest.mock('~/store/agents', () => ({ useGetEphemeralAgent: () => () => undefined }));
jest.mock('~/hooks', () => ({
  useLocalize: () => mockLocalize,
  useAuthContext: () => ({ user: { id: 'user-1' } }),
}));
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => mockLocalize }));

const original = {
  groupId: '764',
  accountId: 'number-1',
  chatId: '123@g.us',
  text: 'Original draft',
  clientRequestId: '12345678-1234-4123-8123-123456789012',
  policyVersion: 7,
  source: { conversationId: 'original-conversation', instructionMessageId: 'human-1' },
};
function LiveApprovalProvider({
  conversationId,
  children,
}: {
  conversationId: string;
  children: React.ReactNode;
}) {
  const pending = useAtomValue(pendingApprovalActionFamily(conversationId));
  return <ApprovalProvider pendingAction={pending}>{children}</ApprovalProvider>;
}
function setup(
  args: Record<string, unknown> | string = original,
  name = 'leaf_company_whatsapp_send',
  allowed: Agents.ToolApprovalDecisionType[] = ['approve', 'reject', 'edit'],
  thread = false,
  options: {
    work?: boolean;
    conversationId?: string;
    store?: ReturnType<typeof createStore>;
    autoOpen?: boolean;
    description?: string;
    additional?: Agents.ToolApprovalInterruptPayload['action_requests'];
  } = {},
) {
  const conversationId = options.conversationId ?? 'conversation-1';
  const requests = [
    {
      name,
      tool_call_id: 'call-1',
      arguments: args,
      ...(options.description ? { description: options.description } : {}),
    },
    ...(options.additional ?? []),
  ];
  const pending: Agents.PendingAction = {
    actionId: 'action-1',
    conversationId,
    streamId: 'stream-1',
    createdAt: 1000,
    payload: {
      type: 'tool_approval',
      action_requests: requests,
      review_configs: requests.map((request) => ({
        action_name: request.name,
        tool_call_id: request.tool_call_id,
        allowed_decisions: allowed,
      })),
    },
  };
  const store = options.store ?? createStore();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  store.set(activeGenerationCreatedAtByConvoId(conversationId), 1000);
  store.set(pendingApprovalActionFamily(conversationId), pending);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RecoilRoot>
        <Provider store={store}>
          <ChatContext.Provider
            value={
              {
                conversation: {
                  conversationId,
                  endpoint: 'agents',
                  agent_id: 'agent-1',
                },
              } as React.ContextType<typeof ChatContext>
            }
          >
            <InteractionHost key={conversationId}>
              {options.work && (
                <>
                  <input aria-label="Chat composer" />
                  <InteractionPanel
                    title="Edit work"
                    target="WO #1201"
                    surfaceKey="work"
                    onClose={jest.fn()}
                  >
                    <input aria-label="Work draft" defaultValue="Unsaved repair" />
                    <input aria-label="Work evidence" type="file" />
                  </InteractionPanel>
                </>
              )}
              <LiveApprovalProvider conversationId={conversationId}>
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
                <PendingToolApprovalPanel conversationId={conversationId} />
                <PendingToolApprovalButton conversationId={conversationId} />
              </LiveApprovalProvider>
            </InteractionHost>
          </ChatContext.Provider>
        </Provider>
      </RecoilRoot>
    </QueryClientProvider>,
  );
  if (name === 'leaf_company_whatsapp_send' && options.autoOpen !== false)
    fireEvent.click(screen.getByTestId('pending-tool-approval-button'));
  return { store, pending, unmount: view.unmount };
}

beforeEach(() => mockSubmit.mockClear());

test('shows that unavailable CRS and WhatsApp links require manual review', () => {
  const description = serializeWhatsAppOutboundPresentation({
    status: 'awaiting_approval',
    scoreAvailability: 'unavailable',
    thresholdAvailability: 'available',
    linkAvailability: 'unavailable',
    assessment: { decision: 'unscorable', reasonCode: 'CRS_SCORE_REQUIRED', threshold: 16 },
  });
  if (!description) throw new Error('Synthetic CRS review metadata was rejected');
  setup(original, 'leaf_company_whatsapp_send', ['approve', 'reject', 'edit'], false, {
    description,
  });

  expect(screen.getByText('CRS assessment')).toBeVisible();
  expect(screen.getByText('Score unavailable')).toBeVisible();
  expect(screen.getByText('Human review threshold: 16')).toBeVisible();
  expect(
    screen.getByText('This action could not be reliably scored; it will not send automatically.'),
  ).toBeVisible();
  expect(screen.getByText('No authorized WhatsApp conversation link is available.')).toBeVisible();
  expect(
    screen.queryByRole('link', { name: 'Open WhatsApp conversation' }),
  ).not.toBeInTheDocument();
});

async function reviewPhoto(container: HTMLElement = document.body) {
  fireEvent.click(within(container).getByRole('button', { name: 'View selected photo' }));
  const image = await within(container).findByRole('img', {
    name: 'WhatsApp photo selected for this message',
  });
  fireEvent.load(image);
  fireEvent.click(within(container).getByRole('button', { name: 'I reviewed this photo' }));
}

test('another conversation cannot inherit the open surface or human-edited decision', () => {
  const first = setup();
  fireEvent.click(screen.getByRole('button', { name: 'Edit message' }));
  const editor = screen.getByRole('textbox', { name: 'Message text' });
  fireEvent.change(editor, { target: { value: 'Private edit in the first conversation' } });
  first.unmount();
  setup(original, 'leaf_company_whatsapp_send', ['approve', 'reject', 'edit'], false, {
    conversationId: 'conversation-2',
    store: first.store,
    autoOpen: false,
  });
  expect(editor.isConnected).toBe(false);
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByTestId('pending-tool-approval-button'));
  fireEvent.click(screen.getByRole('button', { name: 'Edit message' }));
  expect(screen.getByRole('textbox', { name: 'Message text' })).toHaveValue(original.text);
  expect(mockSubmit).not.toHaveBeenCalled();
});

test('native WhatsApp editor reuses the work panel without submitting or discarding existing work', () => {
  setup(original, 'leaf_company_whatsapp_send', ['approve', 'reject', 'edit'], true, {
    work: true,
    autoOpen: false,
  });
  expect(screen.getByRole('dialog', { name: 'Edit work' })).toBeVisible();
  expect(screen.queryByRole('dialog', { name: 'WhatsApp draft' })).toBeNull();
  const workDraft = screen.getByLabelText('Work draft');
  const evidence = screen.getByLabelText('Work evidence') as HTMLInputElement;
  const composer = screen.getByLabelText('Chat composer');
  const file = new File(['test evidence'], 'evidence.txt', { type: 'text/plain' });
  fireEvent.change(workDraft, { target: { value: 'Keep edited repair' } });
  fireEvent.change(evidence, { target: { files: [file] } });
  fireEvent.change(composer, { target: { value: 'Continue chatting' } });
  fireEvent.click(screen.getByTestId('pending-tool-approval-button'));
  const whatsapp = screen.getByRole('dialog', { name: 'WhatsApp draft' });
  expect(whatsapp).toBeVisible();
  expect(whatsapp.querySelector('[data-channel="whatsapp"]')).toBeInTheDocument();
  expect(composer).toBeVisible();
  fireEvent.change(composer, { target: { value: 'Still chatting beside WhatsApp' } });
  fireEvent.click(within(whatsapp).getByRole('button', { name: 'Edit message' }));
  const editor = screen.getByRole('textbox', { name: 'Message text' });
  fireEvent.change(editor, { target: { value: '  Exact human draft\nPreserved  ' } });
  fireEvent.click(within(whatsapp).getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('dialog', { name: 'WhatsApp draft' })).toBeNull();
  expect(editor.isConnected).toBe(false);
  expect(workDraft).toBeVisible();
  expect(workDraft).toHaveValue('Keep edited repair');
  expect(evidence.files?.[0]).toBe(file);
  expect(composer).toHaveValue('Still chatting beside WhatsApp');
  fireEvent.click(
    within(screen.getByTestId('thread-approval')).getByRole('button', {
      name: /View WhatsApp draft/,
    }),
  );
  expect(screen.getByRole('textbox', { name: 'Message text' })).toHaveValue(
    '  Exact human draft\nPreserved  ',
  );
  expect(mockSubmit).not.toHaveBeenCalled();
  fireEvent.click(
    within(screen.getByRole('dialog', { name: 'WhatsApp draft' })).getByRole('button', {
      name: 'Close',
    }),
  );
  expect(workDraft).toBeVisible();
  expect(mockSubmit).not.toHaveBeenCalled();
});

test('multi-call drafts survive close and reopen and submit only complete native decisions once', () => {
  const second = { ...original, chatId: '60123456789@s.whatsapp.net', text: 'Second draft' };
  setup(original, 'leaf_company_whatsapp_send', ['approve', 'reject', 'edit'], false, {
    work: true,
    additional: [{ name: 'leaf_company_whatsapp_send', tool_call_id: 'call-2', arguments: second }],
  });
  const firstSection = screen.getByRole('heading', { name: '123@g.us' }).parentElement!;
  fireEvent.click(within(firstSection).getByRole('button', { name: 'Edit message' }));
  fireEvent.change(within(firstSection).getByRole('textbox', { name: 'Message text' }), {
    target: { value: 'First edited exactly' },
  });
  expect(
    screen.getByRole('button', { name: 'Approve and send all included messages' }),
  ).toBeEnabled();
  const panel = screen.getByRole('dialog', { name: 'WhatsApp draft' });
  fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
  fireEvent.click(screen.getByTestId('pending-tool-approval-button'));
  const reopenedFirst = screen.getByRole('heading', { name: '123@g.us' }).parentElement!;
  const reopenedSecond = screen.getByRole('heading', { name: '+60123456789' }).parentElement!;
  expect(within(reopenedFirst).getByRole('textbox', { name: 'Message text' })).toHaveValue(
    'First edited exactly',
  );
  fireEvent.click(
    within(reopenedSecond).getByRole('checkbox', { name: 'Exclude this message from sending' }),
  );
  expect(mockSubmit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Approve and send all included messages' }));
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  expect(mockSubmit.mock.calls[0][0].decisions).toEqual([
    {
      tool_call_id: 'call-1',
      decision: 'edit',
      editedArguments: { ...original, text: 'First edited exactly' },
    },
    { tool_call_id: 'call-2', decision: 'reject' },
  ]);
});

test('friendly draft displays exact recipient and plain text, approval uses native owner/epoch resume', () => {
  setup();
  expect(screen.getByText('123@g.us')).toBeInTheDocument();
  expect(screen.getByText('Original draft')).toBeInTheDocument();
  expect(screen.queryByText(/"policyVersion"/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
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
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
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
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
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
  expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();
});

test('server disallowing edit never offers a text editing capability', () => {
  setup(original, 'leaf_company_whatsapp_send', ['approve', 'reject']);
  expect(screen.queryByRole('button', { name: 'Edit message' })).not.toBeInTheDocument();
});

test('malformed WhatsApp draft fails closed instead of offering JSON edits or guessed identity', () => {
  setup({ text: 'draft without recipient' });
  expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Edit message' })).not.toBeInTheDocument();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel message' }));
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  expect(mockSubmit.mock.calls[0][0].decisions).toEqual([
    { tool_call_id: 'call-1', decision: 'reject' },
  ]);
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
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(screen.getByTestId('pending-tool-approval-button'));
  expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Edit message' }));
  expect(screen.getByRole('textbox', { name: 'Message text' })).toHaveValue(original.text);
});

test('parser accepts only exact send tool object and never invents missing fields', () => {
  expect(isWhatsAppBatch([])).toBe(false);
  expect(isWhatsAppBatch([{ name: 'leaf_company_whatsapp_send' }, { name: 'bash_tool' }])).toBe(
    false,
  );
  expect(whatsappDraft('leaf_company_whatsapp_send', '{')).toBeNull();
  expect(whatsappDraft('leaf_company_whatsapp_send', '[]')).toBeNull();
  expect(whatsappDraft('leaf_company_whatsapp_read', original)).toBeNull();
  expect(whatsappDraft('leaf_company_whatsapp_send', { chatId: ' ' })).toBeNull();
  expect(
    whatsappDraft('leaf_company_whatsapp_send', { ...original, imageFileId: null }),
  ).toBeNull();
  expect(validWhatsAppDraftText('  fine\n')).toBe(true);
  expect(validWhatsAppDraftText('', true)).toBe(true);
  expect(validWhatsAppDraftText('  ')).toBe(false);
});

test('photo review requires seeing the selected image and preserves it when the caption is edited', async () => {
  const photo = { ...original, imageFileId: 'current-photo-id' };
  jest
    .spyOn(dataService, 'getFileDownload')
    .mockResolvedValue({ data: new Blob(['photo']) } as never);
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: jest.fn(() => 'blob:photo'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: jest.fn() });
  setup(photo);
  expect(
    screen.getByText('Photo from this message (kept fixed while editing the caption)'),
  ).toBeVisible();
  const send = screen.getByRole('button', { name: 'Send message' });
  expect(send).toBeDisabled();
  await reviewPhoto();
  expect(send).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Edit message' }));
  const editor = screen.getByRole('textbox', { name: 'Message text' });
  fireEvent.change(editor, { target: { value: '' } });
  expect(editor).toHaveValue('');
  expect(send).toBeEnabled();
  fireEvent.click(send);
  expect(mockSubmit.mock.calls[0][0].decisions).toEqual([
    {
      tool_call_id: 'call-1',
      decision: 'edit',
      editedArguments: { ...photo, text: '' },
      photoReviewed: true,
    },
  ]);
});

test('approving a photo requires loading its exact preview before submitting the review attestation', async () => {
  const photo = { ...original, imageFileId: 'current-photo-id' };
  jest
    .spyOn(dataService, 'getFileDownload')
    .mockResolvedValue({ data: new Blob(['photo']) } as never);
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: jest.fn(() => 'blob:photo'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: jest.fn() });
  setup(photo);
  expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
  await reviewPhoto();
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  expect(mockSubmit.mock.calls[0][0].decisions).toEqual([
    {
      tool_call_id: 'call-1',
      decision: 'edit',
      editedArguments: { ...photo },
      photoReviewed: true,
    },
  ]);
});

test('each photo in a multi-message approval must be loaded before sending', async () => {
  const first = { ...original, imageFileId: 'photo-1' };
  const second = { ...original, chatId: '60123456789@s.whatsapp.net', imageFileId: 'photo-2' };
  jest
    .spyOn(dataService, 'getFileDownload')
    .mockResolvedValue({ data: new Blob(['photo']) } as never);
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: jest.fn(() => 'blob:photo'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: jest.fn() });
  setup(first, 'leaf_company_whatsapp_send', ['approve', 'reject', 'edit'], false, {
    additional: [{ name: 'leaf_company_whatsapp_send', tool_call_id: 'call-2', arguments: second }],
  });
  const send = screen.getByRole('button', { name: 'Approve and send all included messages' });
  expect(send).toBeDisabled();
  const firstSection = screen.getByRole('heading', { name: '123@g.us' }).parentElement!;
  const secondSection = screen.getByRole('heading', { name: '+60123456789' }).parentElement!;
  await reviewPhoto(firstSection);
  expect(send).toBeDisabled();
  await reviewPhoto(secondSection);
  expect(send).toBeEnabled();
});

test('photo review does not carry over to a new pending action that reuses its tool call ID', async () => {
  const photo = { ...original, imageFileId: 'photo-1' };
  jest
    .spyOn(dataService, 'getFileDownload')
    .mockResolvedValue({ data: new Blob(['photo']) } as never);
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: jest.fn(() => 'blob:photo'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: jest.fn() });
  const { store, pending } = setup(photo);
  await reviewPhoto();
  expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();
  const toolPayload = pending.payload as Agents.ToolApprovalInterruptPayload;
  const request = toolPayload.action_requests[0];
  act(() =>
    store.set(pendingApprovalActionFamily('conversation-1'), {
      ...pending,
      actionId: 'action-2',
      payload: {
        ...toolPayload,
        action_requests: [{ ...request, arguments: { ...photo, imageFileId: 'photo-2' } }],
      },
    }),
  );
  fireEvent.click(screen.getByTestId('pending-tool-approval-button'));
  expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'View selected photo' })).toBeVisible();
});

test('collapse and reopen preserves the human draft without changing the original preview', () => {
  const { store } = setup();
  fireEvent.click(screen.getByRole('button', { name: 'Edit message' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Message text' }), {
    target: { value: 'Final after reopen' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  act(() => store.set(approvalPanelOpenFamily('conversation-1'), true));
  expect(screen.getByRole('textbox', { name: 'Message text' })).toHaveValue('Final after reopen');
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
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
  expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('textbox', { name: 'Message text' })).not.toBeInTheDocument();
  expect(screen.queryByRole('textbox', { name: 'Edit' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Submit' })).not.toBeInTheDocument();
  expect(mockSubmit).not.toHaveBeenCalled();
  act(() => store.set(approvalPanelOpenFamily('conversation-1'), true));
  expect(screen.getAllByRole('textbox', { name: 'Message text' })).toHaveLength(1);
  expect(screen.getByRole('textbox', { name: 'Message text' })).toHaveValue(finalText);
  expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  expect(mockSubmit.mock.calls[0][0].decisions).toEqual([
    { tool_call_id: 'call-1', decision: 'edit', editedArguments: { ...original, text: finalText } },
  ]);
});

test('full server identities produce distinct stable surface keys without truncation', () => {
  const actionId = 'full-action-id-' + 'a'.repeat(100);
  const requests = [{ tool_call_id: 'full-tool-call-1' }, { tool_call_id: 'full-tool-call-2' }];
  const key = whatsappSurfaceKey(actionId, requests);
  expect(JSON.parse(key)).toEqual([
    'whatsapp-draft',
    actionId,
    ...requests.map((r) => r.tool_call_id),
  ]);
  expect(key).not.toBe(whatsappSurfaceKey(actionId + 'x', requests));
  expect(key).not.toBe(whatsappSurfaceKey(actionId, [...requests, { tool_call_id: 'third' }]));
});

test('native WhatsApp editor shares work tabs and preserves drafts/files without implicit approval', () => {
  setup(original, 'leaf_company_whatsapp_send', ['approve', 'reject', 'edit'], true, {
    work: true,
    autoOpen: false,
  });
  expect(screen.getByRole('dialog', { name: 'Edit work' })).toBeVisible();
  expect(screen.queryByRole('dialog', { name: 'WhatsApp draft' })).toBeNull();
  const workDraft = screen.getByLabelText('Work draft');
  const evidence = screen.getByLabelText('Work evidence') as HTMLInputElement;
  const composer = screen.getByLabelText('Chat composer');
  const file = new File(['test evidence'], 'evidence.txt', { type: 'text/plain' });
  fireEvent.change(workDraft, { target: { value: 'Keep edited repair' } });
  fireEvent.change(evidence, { target: { files: [file] } });
  fireEvent.change(composer, { target: { value: 'Continue chatting' } });
  fireEvent.click(screen.getByTestId('pending-tool-approval-button'));
  const whatsapp = screen.getByRole('dialog', { name: 'WhatsApp draft' });
  expect(whatsapp).toBeVisible();
  expect(whatsapp.querySelector('[data-channel="whatsapp"]')).toBeInTheDocument();
  expect(composer).toBeVisible();
  fireEvent.change(composer, { target: { value: 'Still chatting beside WhatsApp' } });
  fireEvent.click(within(whatsapp).getByRole('button', { name: 'Edit message' }));
  const editor = screen.getByRole('textbox', { name: 'Message text' });
  fireEvent.change(editor, { target: { value: '  Exact human draft\nPreserved  ' } });
  fireEvent.click(within(whatsapp).getByRole('button', { name: /WO #1201/ }));
  expect(workDraft).toBeVisible();
  expect(editor).not.toBeVisible();
  expect(editor.isConnected).toBe(true);
  expect(workDraft).toHaveValue('Keep edited repair');
  expect(evidence.files?.[0]).toBe(file);
  expect(composer).toHaveValue('Still chatting beside WhatsApp');
  fireEvent.click(screen.getByTestId('pending-tool-approval-button'));
  expect(screen.getByRole('textbox', { name: 'Message text' })).toBe(editor);
  expect(editor).toHaveValue('  Exact human draft\nPreserved  ');
  fireEvent.click(within(whatsapp).getByRole('button', { name: /WO #1201/ }));
  fireEvent.click(
    within(screen.getByTestId('thread-approval')).getByRole('button', {
      name: /View WhatsApp draft/,
    }),
  );
  expect(screen.getByRole('textbox', { name: 'Message text' })).toBe(editor);
  expect(editor).toHaveValue('  Exact human draft\nPreserved  ');
  expect(mockSubmit).not.toHaveBeenCalled();
  fireEvent.click(within(whatsapp).getByRole('button', { name: 'Close' }));
  expect(workDraft).toBeVisible();
  expect(mockSubmit).not.toHaveBeenCalled();
});

test('multi-call drafts survive tab switching and submit only the complete native decisions once', () => {
  const second = { ...original, chatId: '60123456789@s.whatsapp.net', text: 'Second draft' };
  setup(original, 'leaf_company_whatsapp_send', ['approve', 'reject', 'edit'], false, {
    work: true,
    additional: [{ name: 'leaf_company_whatsapp_send', tool_call_id: 'call-2', arguments: second }],
  });
  const firstSection = screen.getByRole('heading', { name: '123@g.us' }).parentElement!;
  const secondSection = screen.getByRole('heading', { name: '+60123456789' }).parentElement!;
  fireEvent.click(within(firstSection).getByRole('button', { name: 'Edit message' }));
  fireEvent.change(within(firstSection).getByRole('textbox', { name: 'Message text' }), {
    target: { value: 'First edited exactly' },
  });
  expect(
    screen.getByRole('button', { name: 'Approve and send all included messages' }),
  ).toBeEnabled();
  const panel = screen.getByRole('dialog', { name: 'WhatsApp draft' });
  fireEvent.click(within(panel).getByRole('button', { name: /WO #1201/ }));
  fireEvent.click(screen.getByTestId('pending-tool-approval-button'));
  expect(within(firstSection).getByRole('textbox', { name: 'Message text' })).toHaveValue(
    'First edited exactly',
  );
  fireEvent.click(
    within(secondSection).getByRole('checkbox', { name: 'Exclude this message from sending' }),
  );
  expect(mockSubmit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Approve and send all included messages' }));
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  expect(mockSubmit.mock.calls[0][0].decisions).toEqual([
    {
      tool_call_id: 'call-1',
      decision: 'edit',
      editedArguments: { ...original, text: 'First edited exactly' },
    },
    { tool_call_id: 'call-2', decision: 'reject' },
  ]);
});

test('single send is one explicit click and a second click cannot submit again', () => {
  setup(original, 'leaf_company_whatsapp_send', ['approve', 'reject', 'edit', 'respond'], true);
  expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Respond' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Submit' })).not.toBeInTheDocument();
  const send = screen.getByRole('button', { name: 'Send message' });
  fireEvent.click(send);
  fireEvent.click(send);
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  expect(mockSubmit.mock.calls[0][0].decisions).toEqual([
    { tool_call_id: 'call-1', decision: 'approve' },
  ]);
});

test('single cancellation submits one rejection immediately without sending or a second Submit', () => {
  setup();
  const cancel = screen.getByRole('button', { name: 'Cancel message' });
  fireEvent.click(cancel);
  fireEvent.click(cancel);
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  expect(mockSubmit.mock.calls[0][0].decisions).toEqual([
    { tool_call_id: 'call-1', decision: 'reject' },
  ]);
});

test('close only folds the popout and leaves the bottom reminder and human draft available', () => {
  const { store, pending } = setup(
    original,
    'leaf_company_whatsapp_send',
    ['approve', 'reject', 'edit'],
    true,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Edit message' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Message text' }), {
    target: { value: 'Keep me until I decide' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByTestId('pending-tool-approval-button')).toBeVisible();
  expect(store.get(pendingApprovalActionFamily('conversation-1'))).toEqual(pending);
  expect(mockSubmit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('pending-tool-approval-button'));
  expect(screen.getByRole('textbox', { name: 'Message text' })).toHaveValue(
    'Keep me until I decide',
  );
});

test('cancel all sends the complete native rejection map once', () => {
  setup(original, 'leaf_company_whatsapp_send', ['approve', 'reject', 'edit'], false, {
    additional: [
      {
        name: 'leaf_company_whatsapp_send',
        tool_call_id: 'call-2',
        arguments: { ...original, text: 'Second draft' },
      },
    ],
  });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel all messages' }));
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  expect(mockSubmit.mock.calls[0][0].decisions).toEqual([
    { tool_call_id: 'call-1', decision: 'reject' },
    { tool_call_id: 'call-2', decision: 'reject' },
  ]);
});

test('a terminal pending-envelope removal preserves a read-only WhatsApp draft snapshot in the thread', () => {
  const { store } = setup(
    original,
    'leaf_company_whatsapp_send',
    ['approve', 'reject', 'edit', 'respond'],
    true,
  );
  act(() => store.set(pendingApprovalActionFamily('conversation-1'), null));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Respond' })).not.toBeInTheDocument();
  const staleLink = within(screen.getByTestId('thread-approval')).getByRole('button', {
    name: 'View WhatsApp draft',
  });
  expect(staleLink).toBeEnabled();
  fireEvent.click(staleLink);
  const snapshot = screen.getByRole('dialog', { name: 'WhatsApp draft' });
  expect(snapshot).toBeVisible();
  expect(snapshot).toHaveTextContent(original.text);
  expect(within(snapshot).queryByRole('textbox')).not.toBeInTheDocument();
  expect(within(snapshot).queryByRole('button', { name: 'Send message' })).not.toBeInTheDocument();
  expect(
    within(snapshot).queryByRole('button', { name: 'Cancel message' }),
  ).not.toBeInTheDocument();
  expect(mockSubmit).not.toHaveBeenCalled();
});

test('an expired envelope stays unsendable and its reminder can be dismissed without a false cancellation', () => {
  const { store, pending } = setup();
  act(() =>
    store.set(pendingApprovalActionFamily('conversation-1'), {
      ...pending,
      expiresAt: Date.now() - 1,
    }),
  );
  expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Cancel message' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss reminder' }));
  expect(screen.queryByTestId('pending-tool-approval-button')).not.toBeInTheDocument();
  expect(store.get(pendingApprovalActionFamily('conversation-1'))?.actionId).toBe(pending.actionId);
  expect(mockSubmit).not.toHaveBeenCalled();
});

test('a server-terminal response can be dismissed while its human wording stays in context history', () => {
  const { store, pending } = setup();
  fireEvent.click(screen.getByRole('button', { name: 'Edit message' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Message text' }), {
    target: { value: 'Retain this after the failure' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  act(() => mockSubmit.mock.calls[0][1].onError({ response: { status: 409 } }));
  expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss reminder' }));
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  expect(store.get(pendingApprovalActionFamily('conversation-1'))).toEqual(pending);
});

test('a transient submission failure still allows an explicit native cancellation', () => {
  setup();
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  act(() => mockSubmit.mock.calls[0][1].onError({ response: { status: 503 } }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel message' }));
  expect(mockSubmit).toHaveBeenCalledTimes(2);
  expect(mockSubmit.mock.calls[1][0].decisions).toEqual([
    { tool_call_id: 'call-1', decision: 'reject' },
  ]);
});

test('a server-owned 24-hour deadline keeps the reminder until expiry and never auto-sends', () => {
  jest.useFakeTimers();
  try {
    const { store, pending } = setup(
      original,
      'leaf_company_whatsapp_send',
      ['approve', 'reject', 'edit'],
      false,
      { autoOpen: false },
    );
    act(() =>
      store.set(pendingApprovalActionFamily('conversation-1'), {
        ...pending,
        expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      }),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    act(() => jest.advanceTimersByTime((24 * 60 - 1) * 60 * 1000));
    expect(screen.getByTestId('pending-tool-approval-button')).toBeVisible();
    fireEvent.click(screen.getByTestId('pending-tool-approval-button'));
    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();
    act(() => jest.advanceTimersByTime(60 * 1000));
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Dismiss reminder' })).toBeVisible();
    expect(mockSubmit).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});
