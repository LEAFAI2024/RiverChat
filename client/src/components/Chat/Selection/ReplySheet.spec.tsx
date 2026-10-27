import { useState } from 'react';
import i18next from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { request } from 'librechat-data-provider';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { WhatsAppChatReference, WorkReference } from './work';
import {
  useWhatsAppConnection,
  useWhatsAppFeatures,
} from '~/data-provider/Leaf/whatsappConnection';
import { useWhatsAppSend } from '~/data-provider/Leaf/whatsappSend';
import { useFeatureAccess } from '~/components/Leaf/FeatureAccess';
import ReplySheet, { parseStoredApproval } from './ReplySheet';
import { InteractionHost } from '~/components/InteractionHost';
import InteractionPanel from '~/components/InteractionPanel';
import translation from '~/locales/en/translation.json';
import useHasAccess from '~/hooks/Roles/useHasAccess';

jest.unmock('react-i18next');
jest.mock('~/components/Leaf/FeatureAccess', () => ({ useFeatureAccess: jest.fn() }));
jest.mock('~/hooks/Roles/useHasAccess', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('~/data-provider/Leaf/whatsappConnection', () => ({
  useWhatsAppFeatures: jest.fn(),
  useWhatsAppConnection: jest.fn(),
  whatsappAccountUrl: (id: string) => `/api/leaf/whatsapp/accounts/${id}`,
}));
jest.mock('~/data-provider/Leaf/whatsappSend', () => ({ useWhatsAppSend: jest.fn() }));

const i18n = i18next.createInstance();
const accountId = '9f5036fd-0e12-4d36-8dce-8ef9a761e299';
const otherAccountId = '4bf4087d-5aae-44b2-971e-7d4e3169b690';
const first: WhatsAppChatReference = {
  kind: 'whatsapp_chat',
  accountId,
  chatId: 'first@s.whatsapp.net',
  label: 'Ari',
};
const second: WhatsAppChatReference = {
  kind: 'whatsapp_chat',
  accountId,
  chatId: 'second@s.whatsapp.net',
  label: 'Bo',
};
const work: WorkReference = {
  kind: 'task',
  groupId: '764',
  id: 2032,
  sourceId: 'capture-2032',
  label: 'Inspect pump',
};
const send = jest.fn();
const approvalId = '2f22be45-7f50-42fb-95de-4ab21b6398d1';
const defaultRequestId = 'a552d355-e5a4-494c-b15f-44333b5fe261';
type FakeApproval = {
  approvalId: string;
  conversationId: string;
  assistantMessageId: string;
  text: string;
  recipients: string[];
  references: WorkReference[];
  sends: { chatId: string; clientRequestId: string; status: 'dispatching' | 'sent' | 'rejected' }[];
};
const approvals = new Map<string, FakeApproval>();
let currentOwnerId = 'owner-1';
const approvalKey = (messageId: string) => `${currentOwnerId}:${messageId}`;
let lastSendOptions: unknown;
const recover = jest.fn();
let connected = true;
let allowed = true;
let canCreate = true;
let featuresLoading = false;
let featuresFailed = false;
let connectionLoading = false;
let connectionFailed = false;
let unresolved = false;
let unresolvedRequestId: string | undefined;
let loading = false;
let success = false;
let failed = false;
let observedRequestId = defaultRequestId;
let acknowledged:
  | {
      accountId: string;
      chatId: string;
      clientRequestId: string;
      status: 'sent';
      providerMessageId: string;
    }
  | undefined;
let acknowledgedText: string | undefined;
let acknowledgedInput: { chatId: string; clientRequestId: string } | undefined;

beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
});

beforeEach(() => {
  window.sessionStorage.clear();
  approvals.clear();
  currentOwnerId = 'owner-1';
  jest.spyOn(request, 'get').mockImplementation(async (url: string) => {
    if (!url.includes('/approved-replies?')) throw new Error('UNEXPECTED_STATUS_READ');
    const messageId = new URL(url, 'http://localhost').searchParams.get('assistantMessageId');
    const stored = messageId ? approvals.get(approvalKey(messageId)) : undefined;
    if (!stored)
      throw Object.assign(new Error('WHATSAPP_APPROVAL_NOT_FOUND'), {
        response: { status: 404, data: { error_code: 'WHATSAPP_APPROVAL_NOT_FOUND' } },
      });
    return {
      ...stored,
      sends: stored.sends.map((item) =>
        acknowledged?.chatId === item.chatId &&
        acknowledged.clientRequestId === item.clientRequestId
          ? { ...item, status: 'sent' as const }
          : item,
      ),
    };
  });
  jest.spyOn(request, 'post').mockImplementation(async (url: string, body: unknown) => {
    if (!url.endsWith('/approved-replies')) throw new Error('UNEXPECTED_APPROVAL_WRITE');
    const input = body as {
      conversationId: string;
      assistantMessageId: string;
      text: string;
      recipients: string[];
      references: WorkReference[];
    };
    const value: FakeApproval = { approvalId, ...input, sends: [] };
    approvals.set(approvalKey(input.assistantMessageId), value);
    return value;
  });
  send.mockReset();
  lastSendOptions = undefined;
  send.mockReturnValue({ accepted: true, clientRequestId: defaultRequestId });
  recover.mockReset();
  connected = true;
  allowed = true;
  canCreate = true;
  featuresLoading = false;
  featuresFailed = false;
  connectionLoading = false;
  connectionFailed = false;
  unresolved = false;
  unresolvedRequestId = undefined;
  loading = false;
  success = false;
  failed = false;
  observedRequestId = defaultRequestId;
  acknowledged = undefined;
  acknowledgedText = undefined;
  acknowledgedInput = undefined;
  (useFeatureAccess as jest.Mock).mockImplementation(() => allowed);
  (useHasAccess as jest.Mock).mockImplementation(() => canCreate);
  (useWhatsAppFeatures as jest.Mock).mockImplementation(() => ({
    data: featuresLoading ? undefined : { connections: true, manualSend: true },
    isError: featuresFailed,
    isLoading: featuresLoading,
  }));
  (useWhatsAppConnection as jest.Mock).mockImplementation(() => ({
    data: connectionLoading ? undefined : { verifiedConnected: connected },
    isError: connectionFailed,
    isLoading: connectionLoading,
  }));
  (useWhatsAppSend as jest.Mock).mockImplementation(
    (_userId: string, targetAccount: string, chatId: string) => ({
      active: true,
      unresolved,
      unresolvedRequestId,
      isLoading: loading,
      isSuccess: success,
      isError: failed,
      variables: { kind: 'send', input: { clientRequestId: observedRequestId } },
      error: null,
      errorCode: undefined,
      data:
        acknowledged?.accountId === targetAccount && acknowledged.chatId === chatId
          ? acknowledged
          : undefined,
      acknowledgedText,
      acknowledgedInput: acknowledged?.chatId === chatId ? acknowledgedInput : undefined,
      send: (text: string, options: unknown) => {
        lastSendOptions = options;
        const decision = send(chatId, text);
        if (decision.accepted) {
          const stored = approvals.get(approvalKey('answer-1'));
          stored?.sends.push({
            chatId,
            clientRequestId: decision.clientRequestId,
            status: 'dispatching',
          });
        }
        return decision;
      },
      recover,
    }),
  );
});

afterEach(() => jest.restoreAllMocks());

function renderSheet(
  chats: WhatsAppChatReference[] = [first, second],
  messageId = 'answer-1',
  userId = 'owner-1',
  recoveredFromStorage = false,
  references: WorkReference[] = [work],
) {
  currentOwnerId = userId;
  const onDismiss = jest.fn();
  const view = render(
    <I18nextProvider i18n={i18n}>
      <ReplySheet
        userId={userId}
        conversationId="convo-1"
        messageId={messageId}
        draft="Original assistant draft"
        recoveredFromStorage={recoveredFromStorage}
        chats={chats}
        references={references}
        onDismiss={onDismiss}
      />
    </I18nextProvider>,
  );
  return { ...view, onDismiss };
}

async function approveSend() {
  const button = screen.getByRole('button', { name: 'Agree and send' });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Agree and send' })).toBeDisabled(),
  );
}

function recordKey(userId = 'owner-1', messageId = 'answer-1') {
  return `leaf-whatsapp-reply-v1:${JSON.stringify([userId, 'convo-1', messageId])}`;
}

test('reopening the same assistant message is read-only and never dispatches again', async () => {
  const firstOpen = renderSheet([first]);
  await approveSend();
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(lastSendOptions).toEqual({
    approvedReply: { approvalId, conversationId: 'convo-1', assistantMessageId: 'answer-1' },
  });
  expect(window.sessionStorage.getItem(recordKey())).toContain(defaultRequestId);
  firstOpen.unmount();
  renderSheet([first]);
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message' })).toBeDisabled());
  expect(screen.queryByRole('button', { name: 'Agree and send' })).not.toBeInTheDocument();
  expect(screen.getByText(defaultRequestId)).toBeInTheDocument();
  expect(screen.getByText(translation.com_ui_whatsapp_send_uncertain)).toBeInTheDocument();
  expect(send).toHaveBeenCalledTimes(1);
});

test('restores approval and request ID from the server after browser storage is cleared', async () => {
  const firstOpen = renderSheet([first]);
  await approveSend();
  firstOpen.unmount();
  window.sessionStorage.clear();
  renderSheet([first], 'answer-1', 'owner-1', true);
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message' })).toBeDisabled());
  expect(screen.getByText(defaultRequestId)).toBeInTheDocument();
  expect(screen.getByText('Inspect pump', { exact: false })).toBeInTheDocument();
  expect(send).toHaveBeenCalledTimes(1);
});

test('a stored selection cannot create a new approval without an existing server record', async () => {
  renderSheet([first], 'answer-1', 'owner-1', true);
  await waitFor(() =>
    expect(screen.getByText(translation.com_ui_whatsapp_error)).toBeInTheDocument(),
  );
  expect(screen.queryByText('WHATSAPP_APPROVAL_CHECK_FAILED')).not.toBeInTheDocument();
  expect(screen.queryByText('WHATSAPP_APPROVAL_NOT_FOUND')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Agree and send' })).toBeDisabled();
  expect(request.post).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test('blocks approval when the server approval lookup fails', async () => {
  jest.spyOn(request, 'get').mockRejectedValueOnce(new Error('APPROVAL_LOOKUP_DOWN'));
  renderSheet([first]);
  await waitFor(() =>
    expect(screen.getByText(translation.com_ui_whatsapp_error)).toBeInTheDocument(),
  );
  expect(screen.queryByText('WHATSAPP_APPROVAL_CHECK_FAILED')).not.toBeInTheDocument();
  expect(screen.queryByText('APPROVAL_LOOKUP_DOWN')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Agree and send' })).toBeDisabled();
  expect(send).not.toHaveBeenCalled();
});

test('does not send when server approval changes the selected recipient', async () => {
  jest.spyOn(request, 'post').mockResolvedValueOnce({
    approvalId,
    conversationId: 'convo-1',
    assistantMessageId: 'answer-1',
    text: 'Original assistant draft',
    recipients: [second.chatId],
    references: [work],
    sends: [],
  });
  renderSheet([first]);
  const button = screen.getByRole('button', { name: 'Agree and send' });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await waitFor(() => expect(button).toBeDisabled());
  expect(send).not.toHaveBeenCalled();
  expect(screen.getByText(translation.com_ui_whatsapp_error)).toBeInTheDocument();
  expect(screen.queryByText('WHATSAPP_APPROVAL_REGISTER_FAILED')).not.toBeInTheDocument();
});

test('blocks a reply sheet when selected work references cross Group boundaries', async () => {
  renderSheet([first], 'answer-1', 'owner-1', false, [
    work,
    { ...work, groupId: '765', id: 2033, sourceId: 'capture-2033' },
  ]);

  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Agree and send' })).toBeDisabled(),
  );
  expect(request.post).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test('rejects a server approval response containing work from multiple Groups', async () => {
  jest.spyOn(request, 'post').mockResolvedValueOnce({
    approvalId,
    conversationId: 'convo-1',
    assistantMessageId: 'answer-1',
    text: 'Original assistant draft',
    recipients: [first.chatId],
    references: [work, { ...work, groupId: '765', id: 2033, sourceId: 'capture-2033' }],
    sends: [],
  });
  renderSheet([first]);
  const button = screen.getByRole('button', { name: 'Agree and send' });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);

  await waitFor(() => expect(button).toBeDisabled());
  expect(send).not.toHaveBeenCalled();
});

test('does not send when the server approval changes selected work', async () => {
  jest.spyOn(request, 'post').mockResolvedValueOnce({
    approvalId,
    conversationId: 'convo-1',
    assistantMessageId: 'answer-1',
    text: 'Original assistant draft',
    recipients: [first.chatId],
    references: [{ ...work, id: 9999 }],
    sends: [],
  });
  renderSheet([first]);
  const button = screen.getByRole('button', { name: 'Agree and send' });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await waitFor(() => expect(button).toBeDisabled());
  expect(send).not.toHaveBeenCalled();
  expect(screen.getByText(translation.com_ui_whatsapp_error)).toBeInTheDocument();
  expect(screen.queryByText('WHATSAPP_APPROVAL_REGISTER_FAILED')).not.toBeInTheDocument();
});

test('a closed in-flight sheet can check its stored request without resending', async () => {
  const requestId = 'a552d355-e5a4-494c-b15f-44333b5fe261';
  send.mockReturnValue({ accepted: true, clientRequestId: requestId });
  const firstOpen = renderSheet([first]);
  await approveSend();
  firstOpen.unmount();
  renderSheet([first]);
  await waitFor(() => expect(screen.getByText(requestId)).toBeInTheDocument());
  const statusRead = jest.spyOn(request, 'get').mockResolvedValueOnce({
    accountId,
    chatId: first.chatId,
    clientRequestId: requestId,
    status: 'sent',
    providerMessageId: 'provider-ack-1',
    acknowledgedAt: new Date().toISOString(),
    providerHistory: 'stored',
  });
  fireEvent.click(screen.getByRole('button', { name: translation.com_ui_whatsapp_send_check }));
  await waitFor(() =>
    expect(screen.getByText(translation.com_ui_whatsapp_send_ack)).toBeInTheDocument(),
  );
  expect(statusRead).toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
  statusRead.mockRestore();
});

test('persists an exact provider acknowledgement across sheet remount without claiming delivery', async () => {
  const firstOpen = renderSheet([first]);
  await approveSend();
  acknowledged = {
    accountId,
    chatId: first.chatId,
    clientRequestId: defaultRequestId,
    status: 'sent',
    providerMessageId: 'provider-1',
  };
  acknowledgedText = 'Original assistant draft';
  acknowledgedInput = { chatId: first.chatId, clientRequestId: defaultRequestId };
  firstOpen.rerender(
    <I18nextProvider i18n={i18n}>
      <ReplySheet
        userId="owner-1"
        conversationId="convo-1"
        messageId="answer-1"
        draft="Changed draft"
        chats={[second]}
        references={[]}
        onDismiss={() => undefined}
      />
    </I18nextProvider>,
  );
  expect(screen.getByText(translation.com_ui_whatsapp_send_ack)).toBeInTheDocument();
  firstOpen.unmount();
  renderSheet([second]);
  await waitFor(() =>
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue(
      'Original assistant draft',
    ),
  );
  expect(screen.getAllByText(first.chatId, { exact: false }).length).toBeGreaterThan(0);
  expect(screen.getByText(translation.com_ui_whatsapp_send_ack)).toBeInTheDocument();
  expect(send).toHaveBeenCalledTimes(1);
});

test('a reserved snapshot after refresh blocks replay; another message ID is a new workflow', async () => {
  const firstOpen = renderSheet([first]);
  await approveSend();
  const stored = JSON.parse(window.sessionStorage.getItem(recordKey())!);
  stored.outcomes[0] = { chatKey: stored.outcomes[0].chatKey, status: 'reserved' };
  window.sessionStorage.setItem(recordKey(), JSON.stringify(stored));
  firstOpen.unmount();
  const reopened = renderSheet([first]);
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Agree and send' })).not.toBeInTheDocument(),
  );
  expect(screen.getByText(translation.com_ui_whatsapp_send_uncertain)).toBeInTheDocument();
  expect(send).toHaveBeenCalledTimes(1);
  reopened.unmount();
  renderSheet([first], 'answer-2');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Agree and send' })).toBeEnabled());
});

test('owner scope and corrupt browser records cannot authorize a replay or send', async () => {
  const firstOpen = renderSheet([first]);
  await approveSend();
  firstOpen.unmount();
  const otherOwner = renderSheet([first], 'answer-1', 'owner-2');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Agree and send' })).toBeEnabled());
  otherOwner.unmount();
  window.sessionStorage.setItem(recordKey(), '{bad json');
  const corrupted = renderSheet([first]);
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Agree and send' })).not.toBeInTheDocument(),
  );
  expect(send).toHaveBeenCalledTimes(1);
  corrupted.unmount();
  window.sessionStorage.removeItem(recordKey());
  const write = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('STORAGE_DENIED');
  });
  try {
    renderSheet([first]);
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Agree and send' })).not.toBeInTheDocument(),
    );
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    write.mockRestore();
  }
});

test('a stored approval with valid fields but cross-Group references is rejected on restore', async () => {
  const storedApproval = {
    version: 1,
    approvalId,
    userId: 'owner-1',
    conversationId: 'convo-1',
    messageId: 'answer-1',
    text: 'Previously approved draft',
    recipients: [first],
    references: [work, { ...work, groupId: '765', id: 2033, sourceId: 'capture-2033' }],
    outcomes: [{ chatKey: `${accountId}:${first.chatId}`, status: 'reserved' }],
  } as const;
  expect(parseStoredApproval(storedApproval)).toBeUndefined();
  window.sessionStorage.setItem(recordKey(), JSON.stringify(storedApproval));

  renderSheet([first]);

  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Agree and send' })).toBeDisabled(),
  );
  expect(send).not.toHaveBeenCalled();
  expect(request.post).not.toHaveBeenCalled();
});

test('reviews exact recipients and work, edits draft, and sends only selected recipient after approval', async () => {
  renderSheet();
  expect(screen.getByRole('dialog')).toHaveAttribute('aria-modal', 'false');
  expect(screen.getByText('Inspect pump', { exact: false })).toBeInTheDocument();
  expect(screen.getAllByText(accountId, { exact: false }).length).toBeGreaterThanOrEqual(2);
  expect(screen.getAllByText('first@s.whatsapp.net', { exact: false }).length).toBeGreaterThan(0);
  expect(screen.getAllByText('second@s.whatsapp.net', { exact: false }).length).toBeGreaterThan(0);
  expect(screen.getByText('Recipients to send to')).toBeInTheDocument();
  expect(send).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
    target: { value: 'Reviewed reply' },
  });
  fireEvent.click(screen.getByRole('checkbox', { name: /Bo, Account/ }));
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Reviewed reply');
  expect(screen.getByText('Send to Ari')).toBeInTheDocument();
  await approveSend();
  await waitFor(() => expect(send).toHaveBeenCalledWith('first@s.whatsapp.net', 'Reviewed reply'));
  expect(send).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('textbox', { name: 'Message' })).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Agree and send' })).not.toBeInTheDocument();
  expect(screen.queryByText('Sent. Delivery has not been confirmed.')).not.toBeInTheDocument();
});

test('captures props at mount and does not send changed props after approval', async () => {
  function Host() {
    const [draft, setDraft] = useState('Original assistant draft');
    const [chats, setChats] = useState<WhatsAppChatReference[]>([first]);
    return (
      <I18nextProvider i18n={i18n}>
        <button
          type="button"
          data-testid="change-props"
          aria-label={i18n.t('com_ui_close')}
          onClick={() => {
            setDraft('Changed externally');
            setChats([second]);
          }}
        />
        <ReplySheet
          userId="owner-1"
          conversationId="convo-1"
          messageId="answer-1"
          draft={draft}
          chats={chats}
          references={[work]}
          onDismiss={() => undefined}
        />
      </I18nextProvider>
    );
  }
  render(<Host />);
  fireEvent.click(screen.getByTestId('change-props'));
  await approveSend();
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith('first@s.whatsapp.net', 'Original assistant draft'),
  );
  fireEvent.click(screen.getByTestId('change-props'));
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Original assistant draft');
  expect(send).toHaveBeenCalledTimes(1);
});

test('sends once to each selected recipient and reports acknowledgements independently', async () => {
  const view = renderSheet();
  await approveSend();
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(send).toHaveBeenCalledWith(first.chatId, 'Original assistant draft');
  expect(send).toHaveBeenCalledWith(second.chatId, 'Original assistant draft');
  acknowledged = {
    accountId,
    chatId: second.chatId,
    clientRequestId: defaultRequestId,
    status: 'sent',
    providerMessageId: 'provider-1',
  };
  acknowledgedText = 'Original assistant draft';
  acknowledgedInput = { chatId: second.chatId, clientRequestId: defaultRequestId };
  view.rerender(
    <I18nextProvider i18n={i18n}>
      <ReplySheet
        userId="owner-1"
        conversationId="convo-1"
        messageId="answer-1"
        draft="Original assistant draft"
        chats={[first, second]}
        references={[work]}
        onDismiss={() => undefined}
      />
    </I18nextProvider>,
  );
  expect(screen.getAllByText(translation.com_ui_whatsapp_send_ack)).toHaveLength(1);
  expect(send).toHaveBeenCalledTimes(2);
});

test('freezes a selected subset of five exact chats under one approval', async () => {
  const third = { ...first, chatId: 'third@s.whatsapp.net', label: 'Cy' };
  const fourth = { ...first, chatId: 'fourth@s.whatsapp.net', label: 'Di' };
  const fifth = { ...first, chatId: 'fifth@s.whatsapp.net', label: 'Em' };
  renderSheet([first, second, third, fourth, fifth]);
  expect(screen.getAllByRole('checkbox')).toHaveLength(5);
  fireEvent.click(screen.getByRole('checkbox', { name: /Di, Account/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: /Em, Account/ }));
  await approveSend();
  await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
  expect(send).toHaveBeenCalledWith(first.chatId, 'Original assistant draft');
  expect(send).toHaveBeenCalledWith(second.chatId, 'Original assistant draft');
  expect(send).toHaveBeenCalledWith(third.chatId, 'Original assistant draft');
  expect(send).not.toHaveBeenCalledWith(fourth.chatId, expect.any(String));
  expect(send).not.toHaveBeenCalledWith(fifth.chatId, expect.any(String));
  expect(screen.queryByRole('button', { name: 'Agree and send' })).not.toBeInTheDocument();
});

test('fails closed for mixed accounts, unavailable connection, and no recipients', () => {
  const mixed = renderSheet([first, { ...second, accountId: otherAccountId }]);
  expect(screen.getByRole('button', { name: 'Agree and send' })).toBeDisabled();
  expect(send).not.toHaveBeenCalled();
  mixed.unmount();
  connected = false;
  const offline = renderSheet();
  expect(screen.getByRole('button', { name: 'Agree and send' })).toBeDisabled();
  expect(
    screen.getByText(translation.com_ui_whatsapp_send_connection_required),
  ).toBeInTheDocument();
  expect(screen.queryByText(translation.com_ui_whatsapp_error)).not.toBeInTheDocument();
  offline.unmount();
  connected = true;
  const empty = renderSheet([]);
  expect(screen.getByRole('button', { name: 'Agree and send' })).toBeDisabled();
  empty.unmount();
  allowed = false;
  renderSheet();
  expect(screen.getByRole('button', { name: 'Agree and send' })).toBeDisabled();
  expect(screen.getByRole('alert')).toHaveTextContent(translation.com_ui_leaf_feature_denied);
  expect(
    screen.queryByText(translation.com_ui_whatsapp_send_connection_required),
  ).not.toBeInTheDocument();
  expect(send).not.toHaveBeenCalled();
});

test('shows a loading status while WhatsApp feature readiness is pending', () => {
  featuresLoading = true;
  renderSheet([first]);
  expect(screen.getByRole('status')).toHaveTextContent(translation.com_ui_loading);
  expect(
    screen.queryByText(translation.com_ui_whatsapp_send_connection_required),
  ).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Agree and send' })).toBeDisabled();
  expect(request.post).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test('shows a loading status while the WhatsApp connection query is pending', () => {
  connectionLoading = true;
  renderSheet([first]);
  expect(screen.getByRole('status')).toHaveTextContent(translation.com_ui_loading);
  expect(
    screen.queryByText(translation.com_ui_whatsapp_send_connection_required),
  ).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Agree and send' })).toBeDisabled();
  expect(request.post).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test('shows a request error when the connection query fails instead of claiming it is disconnected', () => {
  connectionFailed = true;
  renderSheet([first]);
  expect(screen.getByRole('alert')).toHaveTextContent(translation.com_ui_whatsapp_error);
  expect(
    screen.queryByText(translation.com_ui_whatsapp_send_connection_required),
  ).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Agree and send' })).toBeDisabled();
  expect(request.post).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test('fails closed when a stored reply contains more than 20 WhatsApp recipients', () => {
  const tooManyRecipients = Array.from({ length: 21 }, (_, index) => ({
    kind: 'whatsapp_chat' as const,
    accountId,
    chatId: `recipient-${index + 1}@s.whatsapp.net`,
    label: `Recipient ${index + 1}`,
  }));
  renderSheet(tooManyRecipients);
  expect(screen.getByRole('button', { name: 'Agree and send' })).toBeDisabled();
  expect(send).not.toHaveBeenCalled();
  expect(request.post).not.toHaveBeenCalled();
});

test('read-only WhatsApp access cannot reserve or send an approved reply', () => {
  canCreate = false;
  renderSheet([first]);
  expect(screen.getByRole('button', { name: 'Agree and send' })).toBeDisabled();
  expect(screen.getByRole('alert')).toHaveTextContent(translation.com_ui_leaf_feature_denied);
  expect(
    screen.queryByText(translation.com_ui_whatsapp_send_connection_required),
  ).not.toBeInTheDocument();
  expect(send).not.toHaveBeenCalled();
  expect(window.sessionStorage.getItem(recordKey())).toBeNull();
});

test('does not retry a previous uncertain attempt and offers status recovery only', async () => {
  unresolved = true;
  unresolvedRequestId = 'a552d355-e5a4-494c-b15f-44333b5fe261';
  renderSheet([first]);
  expect(screen.getByRole('button', { name: 'Agree and send' })).toBeDisabled();
  expect(
    screen.getByText('Check the earlier WhatsApp send to Ari before approving this reply.'),
  ).toBeInTheDocument();
  expect(screen.getByText(unresolvedRequestId)).toBeInTheDocument();
  expect(send).not.toHaveBeenCalled();
  expect(window.sessionStorage.getItem(recordKey())).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: translation.com_ui_whatsapp_send_check }));
  expect(recover).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
});

test('allows approval only after the earlier send has a settled status', async () => {
  unresolved = true;
  const view = renderSheet([first]);
  expect(screen.getByRole('button', { name: 'Agree and send' })).toBeDisabled();
  unresolved = false;
  view.rerender(
    <I18nextProvider i18n={i18n}>
      <ReplySheet
        userId="owner-1"
        conversationId="convo-1"
        messageId="answer-1"
        draft="Original assistant draft"
        chats={[first]}
        references={[work]}
        onDismiss={() => undefined}
      />
    </I18nextProvider>,
  );
  await waitFor(() => expect(screen.getByRole('button', { name: 'Agree and send' })).toBeEnabled());
  expect(send).not.toHaveBeenCalled();
});

test('shows provider acknowledgement only for the newly approved exact attempt', async () => {
  const view = renderSheet([first]);
  await approveSend();
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  acknowledged = {
    accountId,
    chatId: first.chatId,
    clientRequestId: defaultRequestId,
    status: 'sent',
    providerMessageId: 'provider-1',
  };
  acknowledgedText = 'Different message';
  acknowledgedInput = { chatId: first.chatId, clientRequestId: defaultRequestId };
  view.rerender(
    <I18nextProvider i18n={i18n}>
      <ReplySheet
        userId="owner-1"
        conversationId="convo-1"
        messageId="answer-1"
        draft="Original assistant draft"
        chats={[first]}
        references={[work]}
        onDismiss={() => undefined}
      />
    </I18nextProvider>,
  );
  expect(screen.queryByText(translation.com_ui_whatsapp_send_ack)).not.toBeInTheDocument();
  acknowledgedText = 'Original assistant draft';
  view.rerender(
    <I18nextProvider i18n={i18n}>
      <ReplySheet
        userId="owner-1"
        conversationId="convo-1"
        messageId="answer-1"
        draft="Original assistant draft"
        chats={[first]}
        references={[work]}
        onDismiss={() => undefined}
      />
    </I18nextProvider>,
  );
  expect(screen.getByText(translation.com_ui_whatsapp_send_ack)).toBeInTheDocument();
  expect(send).toHaveBeenCalledTimes(1);
});

test('explicit send refusal is blocked without claiming an attempt or retrying', async () => {
  send.mockReturnValueOnce({ accepted: false, reason: 'WHATSAPP_SEND_REFUSED' });
  renderSheet([first]);
  await approveSend();
  expect(send).toHaveBeenCalledTimes(1);
  await waitFor(() =>
    expect(screen.getByText(translation.com_ui_whatsapp_send_unavailable)).toBeInTheDocument(),
  );
  expect(screen.queryByText(translation.com_ui_whatsapp_send_ack)).not.toBeInTheDocument();
});

test('does not treat a stale settled error as the approved request outcome', async () => {
  failed = true;
  observedRequestId = 'older-request';
  const view = renderSheet([first]);
  await approveSend();
  expect(screen.getByText(translation.com_ui_whatsapp_send_pending)).toBeInTheDocument();
  observedRequestId = defaultRequestId;
  view.rerender(
    <I18nextProvider i18n={i18n}>
      <ReplySheet
        userId="owner-1"
        conversationId="convo-1"
        messageId="answer-1"
        draft="Original assistant draft"
        chats={[first]}
        references={[work]}
        onDismiss={() => undefined}
      />
    </I18nextProvider>,
  );
  expect(screen.getByText(translation.com_ui_whatsapp_send_uncertain_compact)).toBeInTheDocument();
});

test('remains pending while in flight even after five seconds and becomes uncertain only on settlement', async () => {
  const view = renderSheet([first]);
  await approveSend();
  jest.useFakeTimers();
  try {
    loading = true;
    view.rerender(
      <I18nextProvider i18n={i18n}>
        <ReplySheet
          userId="owner-1"
          conversationId="convo-1"
          messageId="answer-1"
          draft="Original assistant draft"
          chats={[first]}
          references={[work]}
          onDismiss={() => undefined}
        />
      </I18nextProvider>,
    );
    act(() => jest.advanceTimersByTime(5000));
    expect(screen.getByText(translation.com_ui_whatsapp_send_pending)).toBeInTheDocument();
    expect(
      screen.queryByText(translation.com_ui_whatsapp_send_uncertain_compact),
    ).not.toBeInTheDocument();
    loading = false;
    failed = true;
    view.rerender(
      <I18nextProvider i18n={i18n}>
        <ReplySheet
          userId="owner-1"
          conversationId="convo-1"
          messageId="answer-1"
          draft="Original assistant draft"
          chats={[first]}
          references={[work]}
          onDismiss={() => undefined}
        />
      </I18nextProvider>,
    );
    expect(
      screen.getByText(translation.com_ui_whatsapp_send_uncertain_compact),
    ).toBeInTheDocument();
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});

test('native governed mode offers only the chat instruction and close, never legacy registration or send', async () => {
  (useWhatsAppFeatures as jest.Mock).mockReturnValue({
    data: { connections: true, manualSend: true, aiReplyMode: 'native' },
    isLoading: false,
    isError: false,
  });
  const view = renderSheet([first]);
  expect(
    screen.getByText(
      'Return to the AI chat to request sending. Approval follows the Project CRS policy.',
    ),
  ).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Agree and send' })).not.toBeInTheDocument();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  await act(async () => undefined);
  expect(request.get).not.toHaveBeenCalled();
  expect(request.post).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(view.onDismiss).toHaveBeenCalledTimes(1);
});

test('switching the actual reply sheet and work panel preserves edits without approving or sending', async () => {
  const closeWork = jest.fn();
  const dismissReply = jest.fn();
  render(
    <I18nextProvider i18n={i18n}>
      <InteractionHost>
        <input aria-label="Chat composer" />
        <InteractionPanel title="Work editor" target="WO #1201" onClose={closeWork}>
          <input aria-label="Work draft" defaultValue="Unchanged repair" />
        </InteractionPanel>
        <ReplySheet
          userId="owner-1"
          conversationId="convo-1"
          messageId="answer-1"
          draft="Original assistant draft"
          chats={[first, second]}
          references={[work]}
          onDismiss={dismissReply}
        />
      </InteractionHost>
    </I18nextProvider>,
  );
  const reply = screen.getByRole('dialog', { name: i18n.t('com_ui_whatsapp_reply') });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Agree and send' })).toBeEnabled());
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
    target: { value: 'Keep this exact edited reply' },
  });
  fireEvent.click(screen.getByRole('checkbox', { name: /Bo, Account/ }));
  fireEvent.click(within(reply).getByRole('button', { name: /WO #1201/ }));
  const workPanel = screen.getByRole('dialog', { name: 'Work editor' });
  fireEvent.change(screen.getByRole('textbox', { name: 'Work draft' }), {
    target: { value: 'Keep the work edit too' },
  });
  fireEvent.change(screen.getByRole('textbox', { name: 'Chat composer' }), {
    target: { value: 'Continue chatting' },
  });
  fireEvent.click(
    within(workPanel).getByRole('button', { name: new RegExp(i18n.t('com_ui_whatsapp_reply')) }),
  );
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue(
    'Keep this exact edited reply',
  );
  expect(screen.getByRole('checkbox', { name: /Bo, Account/ })).not.toBeChecked();
  expect(screen.getByLabelText('Work draft')).toHaveValue('Keep the work edit too');
  expect(screen.getByRole('textbox', { name: 'Chat composer' })).toHaveValue('Continue chatting');
  expect(closeWork).not.toHaveBeenCalled();
  expect(dismissReply).not.toHaveBeenCalled();
  expect(request.post).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test.each(['text', 'recipient'] as const)(
  'closing a reply with a %s edit asks before discarding and never approves or sends',
  async (edit) => {
    const view = renderSheet();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Agree and send' })).toBeEnabled(),
    );
    if (edit === 'text')
      fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
        target: { value: 'Unsaved message edit' },
      });
    else fireEvent.click(screen.getByRole('checkbox', { name: /Bo, Account/ }));

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(view.onDismiss).not.toHaveBeenCalled();
    expect(screen.getByText(i18n.t('com_ui_leaf_work_editor_unsaved_message'))).toBeVisible();
    fireEvent.click(
      screen.getByRole('button', { name: i18n.t('com_ui_leaf_work_editor_continue') }),
    );
    expect(view.onDismiss).not.toHaveBeenCalled();
    if (edit === 'text')
      expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Unsaved message edit');
    else expect(screen.getByRole('checkbox', { name: /Bo, Account/ })).not.toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(
      screen.getByRole('button', { name: i18n.t('com_ui_leaf_work_editor_discard') }),
    );
    expect(view.onDismiss).toHaveBeenCalledTimes(1);
    expect(request.post).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  },
);
