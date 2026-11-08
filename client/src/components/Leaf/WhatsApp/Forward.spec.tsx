import { useState } from 'react';
import axios from 'axios';
import i18next from 'i18next';
import { webcrypto } from 'node:crypto';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { setTokenHeader } from 'librechat-data-provider';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ServerResponse } from 'node:http';
import type { ReactNode } from 'react';
import type {
  WhatsAppChat,
  WhatsAppMessage,
  WhatsAppPage,
} from '../../../../../packages/data-provider/src/whatsapp';
import type {
  WhatsAppSendRequest,
  WhatsAppSendStatus,
} from '../../../../../packages/data-provider/src/whatsappSend';
import type { HttpCall } from '~/data-provider/Leaf/whatsappUpload.fixture';
import {
  beginLeafSession,
  captureLeafSession,
  lockActiveLeafSession,
} from '~/data-provider/Leaf/session';
import { openWhatsAppHttp } from '~/data-provider/Leaf/whatsappUpload.fixture';
import translation from '~/locales/en/translation.json';
import Conversation from './Conversation';
import Forward from './Forward';

jest.unmock('react-i18next');

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const i18n = i18next.createInstance();
const userId = 'qc-forward-owner';
const accountId = 'qc-forward/account-a';
const otherAccountId = 'qc-forward/account-b';
const source: WhatsAppMessage = {
  id: 'qc-original/message-a',
  chatId: 'qc-original/source@g.us',
  senderId: 'qc-speaker@s.whatsapp.net',
  senderName: 'QC source speaker',
  timestamp: '2026-10-07T00:00:00Z',
  fromMe: false,
  text: 'QC original source preview; never a live send',
  media: { type: 'document', filename: 'qc-source.pdf', caption: 'QC original caption' },
};
const recipient = (id: string, title: string): WhatsAppChat => ({
  id,
  title,
  lastMessageAt: source.timestamp,
  mode: null,
});
const group = recipient('qc-recipient/group@g.us', 'QC captured group recipient');
const direct = recipient('qc-recipient/direct@s.whatsapp.net', 'QC captured direct recipient');
const other = recipient('qc-other-account/recipient@g.us', 'QC other account recipient');
const accountPath = (id: string) => `/api/auth/leaf/whatsapp/accounts/${encodeURIComponent(id)}`;
const originalAuthorization = axios.defaults.headers.common.Authorization;
let fixture: Awaited<ReturnType<typeof openWhatsAppHttp>>;
let manualSend = true;
let verifiedConnected = true;
let onChats: (call: HttpCall, response: ServerResponse, id: string) => void;
let onSend: (
  call: HttpCall,
  response: ServerResponse,
  input: WhatsAppSendRequest,
  id: string,
) => void;
let onStatus: (call: HttpCall, response: ServerResponse, id: string) => void;
const previewFingerprint = 'b'.repeat(64);
let onPreview: (call: HttpCall, response: ServerResponse, id: string) => void;
const sendInputs: WhatsAppSendRequest[] = [];
const unexpected: HttpCall[] = [];
const json = (response: ServerResponse, body: object) => response.end(JSON.stringify(body));
const writes = () => fixture.calls.filter((call) => call.method !== 'GET');
const sends = () =>
  fixture.calls.filter(
    (call) => call.method === 'POST' && call.path.split('?')[0].endsWith('/send'),
  );
const statusCalls = () =>
  fixture.calls.filter((call) => call.method === 'GET' && call.path.includes('/sends/'));
const accepted = (input: WhatsAppSendRequest, id = accountId): WhatsAppSendStatus => ({
  accountId: id,
  chatId: input.chatId,
  clientRequestId: input.clientRequestId,
  status: 'sent',
  providerMessageId: 'qc-provider-accepted-id',
  acknowledgedAt: source.timestamp,
  providerHistory: 'failed',
});

beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
});
beforeEach(async () => {
  localStorage.clear();
  beginLeafSession(userId);
  setTokenHeader('qc.forward.synthetic.jwt');
  manualSend = true;
  verifiedConnected = true;
  sendInputs.length = 0;
  unexpected.length = 0;
  onPreview = (call, response, id) => {
    const params = new URL(call.path, 'http://qc.invalid').searchParams;
    json(response, {
      accountId: id,
      message: { ...source, chatId: params.get('chatId'), id: params.get('messageId') },
      previewFingerprint,
    });
  };
  onChats = (_call, response, id) =>
    json(response, {
      items: id === accountId ? [group, direct] : [other],
      nextCursor: null,
    } satisfies WhatsAppPage<WhatsAppChat>);
  onSend = (_call, response, input, id) => json(response, accepted(input, id));
  onStatus = (_call, response, id) => {
    const input = sendInputs[sendInputs.length - 1];
    if (!input) throw new Error('QC_STATUS_REQUIRES_OBSERVED_ATTEMPT');
    json(response, {
      accountId: id,
      chatId: input.chatId,
      clientRequestId: input.clientRequestId,
      status: 'uncertain',
    } satisfies WhatsAppSendStatus);
  };
  fixture = await openWhatsAppHttp((call, response) => {
    const url = new URL(call.path, 'http://qc.invalid');
    if (call.method === 'GET' && url.pathname === '/api/auth/leaf/whatsapp/features') {
      json(response, { connections: true, manualSend, dailySummary: false });
      return;
    }
    const id = [accountId, otherAccountId].find((value) =>
      url.pathname.startsWith(`${accountPath(value)}/`),
    );
    if (id && call.method === 'GET' && url.pathname === `${accountPath(id)}/connection`) {
      json(response, {
        connection: {
          accountId: id,
          phase: verifiedConnected ? 'connected' : 'stopped',
          desiredRunning: verifiedConnected,
          verifiedConnected,
        },
      });
      return;
    }
    if (id && call.method === 'GET' && url.pathname === `${accountPath(id)}/chats`) {
      onChats(call, response, id);
      return;
    }
    if (id && call.method === 'GET' && url.pathname === `${accountPath(id)}/forward-preview`) {
      onPreview(call, response, id);
      return;
    }
    if (id && call.method === 'GET' && url.pathname === `${accountPath(id)}/failed-sends`) {
      json(response, { items: [] });
      return;
    }
    if (
      id &&
      call.method === 'GET' &&
      url.pathname === `${accountPath(id)}/chats/${encodeURIComponent(source.chatId)}/timeline`
    ) {
      json(response, { items: [{ kind: 'message', message: source }], nextCursor: null });
      return;
    }
    if (
      id &&
      call.method === 'GET' &&
      url.pathname ===
        `${accountPath(id)}/chats/${encodeURIComponent('qc-original/new-source@g.us')}/timeline`
    ) {
      json(response, { items: [], nextCursor: null });
      return;
    }
    if (
      id &&
      call.method === 'GET' &&
      url.pathname === `${accountPath(id)}/chats/${encodeURIComponent(source.chatId)}/messages`
    ) {
      json(response, { items: [source], nextCursor: null } satisfies WhatsAppPage<WhatsAppMessage>);
      return;
    }
    if (
      id &&
      call.method === 'GET' &&
      url.pathname ===
        `${accountPath(id)}/chats/${encodeURIComponent('qc-original/new-source@g.us')}/messages`
    ) {
      json(response, { items: [], nextCursor: null } satisfies WhatsAppPage<WhatsAppMessage>);
      return;
    }
    if (id && call.method === 'POST' && url.pathname === `${accountPath(id)}/send`) {
      const input: WhatsAppSendRequest = JSON.parse(call.body);
      sendInputs.push(input);
      onSend(call, response, input, id);
      return;
    }
    if (id && call.method === 'GET' && url.pathname.startsWith(`${accountPath(id)}/sends/`)) {
      onStatus(call, response, id);
      return;
    }
    unexpected.push(call);
    response.statusCode = 404;
    json(response, {
      success: false,
      error_code: 'QC_UNEXPECTED_HTTP_BOUNDARY',
      write_allowed: false,
    });
  });
});
afterEach(async () => {
  cleanup();
  lockActiveLeafSession();
  await fixture.close();
  localStorage.clear();
  if (originalAuthorization === undefined) delete axios.defaults.headers.common.Authorization;
  else axios.defaults.headers.common.Authorization = originalAuthorization;
  if (unexpected.length > 0)
    throw new Error(
      `QC_UNEXPECTED_HTTP_BOUNDARY: ${unexpected.map((call) => `${call.method} ${call.path}`).join(', ')}`,
    );
});

function Subject({
  account = accountId,
  owner = userId,
  message = source,
}: {
  account?: string;
  owner?: string;
  message?: WhatsAppMessage;
}) {
  const [open, setOpen] = useState(true);
  return open ? (
    <Forward userId={owner} accountId={account} source={message} close={() => setOpen(false)} />
  ) : null;
}
function Wrapper({ children }: { children: ReactNode }) {
  return (
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <fixture.wrapper>{children}</fixture.wrapper>
      </MemoryRouter>
    </I18nextProvider>
  );
}
function mount(props: Parameters<typeof Subject>[0] = {}) {
  return render(<Subject {...props} />, { wrapper: Wrapper });
}
function Caller({
  account = accountId,
  chatId = source.chatId,
}: {
  account?: string;
  chatId?: string;
}) {
  return (
    <Conversation
      userId={userId}
      accountId={account}
      chat={recipient(chatId, 'QC caller source')}
      back={() => undefined}
    />
  );
}
async function select(chat = group) {
  fireEvent.click(await screen.findByRole('button', { name: chat.title }));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Confirm forward' })).toBeEnabled(),
  );
}
async function confirm(chat = group) {
  await select(chat);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm forward' }));
  await waitFor(() => expect(sends()).toHaveLength(1));
  return sendInputs[0];
}
const frozen = () => {
  expect(screen.getByRole('button', { name: 'Confirm forward' })).toBeDisabled();
};

test('recipient picker distinguishes an empty account from an empty search result', async () => {
  onChats = (_call, response) =>
    json(response, { items: [], nextCursor: null } satisfies WhatsAppPage<WhatsAppChat>);
  mount();

  await screen.findByText(translation.com_ui_whatsapp_no_chats);
  fireEvent.change(screen.getByRole('textbox', { name: 'Forward recipient' }), {
    target: { value: 'missing recipient' },
  });
  await screen.findByText(translation.com_ui_whatsapp_no_filtered_chats);
  expect(writes()).toEqual([]);
});

test('recipient picker waits for cursor pagination to finish before showing an empty state', async () => {
  let held!: ServerResponse;
  onChats = (call, response) => {
    const cursor = new URL(call.path, 'http://qc.invalid').searchParams.get('cursor');
    if (cursor === null) {
      json(response, { items: [], nextCursor: 'qc-empty-page-2' });
    } else if (cursor === 'qc-empty-page-2') {
      held = response;
    } else {
      expect(cursor).toBe('qc-empty-page-3');
      json(response, { items: [group], nextCursor: null });
    }
  };
  mount();

  const more = await screen.findByRole('button', { name: 'Load more chats' });
  expect(screen.queryByText(translation.com_ui_whatsapp_no_chats)).not.toBeInTheDocument();
  fireEvent.click(more);
  await waitFor(() => expect(held).toBeDefined());
  expect(more).toBeDisabled();
  expect(screen.queryByText(translation.com_ui_whatsapp_no_chats)).not.toBeInTheDocument();

  await act(async () =>
    json(held, { items: [], nextCursor: 'qc-empty-page-3' } satisfies WhatsAppPage<WhatsAppChat>),
  );
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Load more chats' })).toBeEnabled(),
  );
  expect(screen.queryByText(translation.com_ui_whatsapp_no_chats)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Load more chats' }));

  await screen.findByRole('button', { name: group.title });
  expect(screen.queryByText(translation.com_ui_whatsapp_no_chats)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Load more chats' })).not.toBeInTheDocument();
  expect(writes()).toEqual([]);
});

test('authoritative preview replaces cached A with server B and sends exact verified evidence', async () => {
  const authority = {
    ...source,
    text: 'SERVER B authoritative body',
    senderName: 'Server speaker',
  };
  onPreview = (_call, response, id) =>
    json(response, { accountId: id, message: authority, previewFingerprint });
  mount();
  expect(screen.queryByText(source.text!)).not.toBeInTheDocument();
  await screen.findByText(authority.text);
  expect(screen.queryByText(source.text!)).not.toBeInTheDocument();
  expect(screen.getByText('Server speaker', { exact: false })).toBeInTheDocument();
  expect(fixture.calls.filter((call) => call.path.includes('/forward-preview'))).toEqual([
    expect.objectContaining({
      method: 'GET',
      path: `${accountPath(accountId)}/forward-preview?chatId=${encodeURIComponent(source.chatId)}&messageId=${encodeURIComponent(source.id)}`,
    }),
  ]);
  const input = await confirm();
  expect(input.forward).toEqual({
    chatId: source.chatId,
    messageId: source.id,
    confirmed: true,
    previewFingerprint,
  });
});

test('shown preview stays immutable across same-ID props, query invalidation, focus and reconnect', async () => {
  const authority = { ...source, text: 'Immutable authority B' };
  onPreview = (_call, response, id) =>
    json(response, { accountId: id, message: authority, previewFingerprint });
  const view = mount();
  await screen.findByText(authority.text);
  view.rerender(
    <Subject message={{ ...source, text: 'Incoming C', senderName: 'Incoming speaker' }} />,
  );
  onPreview = (_call, response, id) =>
    json(response, {
      accountId: id,
      message: { ...source, text: 'Unrequested D' },
      previewFingerprint: 'd'.repeat(64),
    });
  await act(async () => {
    await fixture.client.invalidateQueries(['leaf-whatsapp', userId]);
    await fixture.client.refetchQueries(['leaf-whatsapp', userId], { type: 'active' });
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
  });
  expect(screen.getByText(authority.text)).toBeInTheDocument();
  expect(screen.queryByText('Incoming C')).not.toBeInTheDocument();
  expect(screen.queryByText('Unrequested D')).not.toBeInTheDocument();
  expect(fixture.calls.filter((call) => call.path.includes('/forward-preview'))).toHaveLength(1);
  const input = await confirm();
  expect(input.forward?.previewFingerprint).toBe(previewFingerprint);
  await screen.findByText(translation.com_ui_whatsapp_send_ack);
  expect(screen.getByText(authority.text)).toBeInTheDocument();
  expect(fixture.calls.filter((call) => call.path.includes('/forward-preview'))).toHaveLength(1);
});

test.each([
  { accountId: otherAccountId, message: source, previewFingerprint },
  { accountId, message: { ...source, id: 'wrong' }, previewFingerprint },
  { accountId, message: { ...source, chatId: 'wrong' }, previewFingerprint },
  { accountId, message: source, previewFingerprint: 'B'.repeat(64) },
  { accountId, message: source, previewFingerprint: 'b'.repeat(63) },
  { accountId, message: source },
  { accountId, message: { ...source, fromMe: null }, previewFingerprint },
  { accountId, message: { ...source, timestamp: 'invalid' }, previewFingerprint },
  { accountId, message: { ...source, inventedMetadata: true }, previewFingerprint },
  { accountId, message: source, previewFingerprint, extra: true },
])('invalid authority response %# blocks preview and confirmation without POST', async (body) => {
  onPreview = (_call, response) => json(response, body);
  mount();
  fireEvent.click(await screen.findByRole('button', { name: group.title }));
  await screen.findByRole('alert');
  expect(screen.queryByText(source.text!)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Confirm forward' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm forward' }));
  expect(writes()).toEqual([]);
});

test('failed preview requires explicit Retry, retires recipient approval, and never POSTs automatically', async () => {
  onPreview = (_call, response) => {
    response.statusCode = 503;
    json(response, {
      success: false,
      write_allowed: false,
      error_code: 'WHATSAPP_SOURCE_READ_FAILED',
    });
  };
  mount();
  fireEvent.click(await screen.findByRole('button', { name: group.title }));
  await screen.findByRole('button', { name: 'Retry' });
  expect(screen.getByRole('button', { name: 'Confirm forward' })).toBeDisabled();
  onPreview = (_call, response, id) =>
    json(response, {
      accountId: id,
      message: { ...source, text: 'Retry authority' },
      previewFingerprint,
    });
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await screen.findByText('Retry authority');
  expect(screen.queryByRole('button', { name: 'Confirm forward' })).not.toBeInTheDocument();
  expect(writes()).toEqual([]);
  await select();
  expect(writes()).toEqual([]);
});

test('SOURCE_CHANGED freezes old version until explicit Retry and a new recipient confirmation', async () => {
  onSend = (_call, response) => {
    response.statusCode = 409;
    json(response, {
      success: false,
      write_allowed: false,
      retry_allowed: true,
      manual_review_required: false,
      error_code: 'WHATSAPP_FORWARD_SOURCE_CHANGED',
    });
  };
  mount();
  const original = await confirm();
  await screen.findByRole('button', { name: 'Retry' });
  expect(screen.getByRole('button', { name: 'Confirm forward' })).toBeDisabled();
  expect(fixture.calls.filter((call) => call.path.includes('/forward-preview'))).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Change recipient' }));
  fireEvent.click(await screen.findByRole('button', { name: direct.title }));
  expect(screen.getByRole('button', { name: 'Confirm forward' })).toBeDisabled();
  const nextFingerprint = 'c'.repeat(64);
  onPreview = (_call, response, id) =>
    json(response, {
      accountId: id,
      message: { ...source, text: 'Changed authority C' },
      previewFingerprint: nextFingerprint,
    });
  onSend = (_call, response, input, id) => json(response, accepted(input, id));
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(screen.queryByText(source.text!)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Confirm forward' })).not.toBeInTheDocument();
  await screen.findByText('Changed authority C');
  expect(sends()).toHaveLength(1);
  await select();
  expect(sends()).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm forward' }));
  await waitFor(() => expect(sends()).toHaveLength(2));
  expect(sendInputs[0].forward?.previewFingerprint).toBe(previewFingerprint);
  expect(sendInputs[1].forward?.previewFingerprint).toBe(nextFingerprint);
  expect(sendInputs[1].clientRequestId).not.toBe(original.clientRequestId);
});

test('legacy uncertain forward without fingerprint stays visible without a manual status control or resend', async () => {
  const forward = {
    chatId: source.chatId,
    messageId: source.id,
    confirmed: true as const,
    previewFingerprint,
  };
  Reflect.deleteProperty(forward, 'previewFingerprint');
  const input: WhatsAppSendRequest = {
    chatId: group.id,
    text: '',
    clientRequestId: webcrypto.randomUUID(),
    forward,
  };
  const key = [
    'leaf-whatsapp',
    userId,
    captureLeafSession(userId).generation,
    accountId,
    'manual-send',
    group.id,
  ];
  fixture.client.setQueryData(key, input);
  onStatus = (_call, response, id) =>
    json(response, {
      accountId: id,
      chatId: group.id,
      clientRequestId: input.clientRequestId,
      status: 'uncertain',
    });
  mount();
  await screen.findByText(source.text!);
  fireEvent.click(await screen.findByRole('button', { name: group.title }));
  frozen();
  expect(screen.queryByRole('button', { name: 'Check send status' })).not.toBeInTheDocument();
  expect(statusCalls()).toEqual([]);
  frozen();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm forward' }));
  expect(writes()).toEqual([]);
  expect(fixture.client.getQueryData(key)).toEqual(input);
});

test('an uncertain forward does not block a different source to the same recipient', async () => {
  const input: WhatsAppSendRequest = {
    chatId: group.id,
    text: '',
    clientRequestId: webcrypto.randomUUID(),
    forward: {
      chatId: source.chatId,
      messageId: 'another-message',
      confirmed: true,
      previewFingerprint,
    },
  };
  const key = [
    'leaf-whatsapp',
    userId,
    captureLeafSession(userId).generation,
    accountId,
    'manual-send',
    group.id,
  ];
  fixture.client.setQueryData(key, input);
  mount();
  await confirm();
  expect(sendInputs[0].forward?.messageId).toBe(source.id);
  expect(sendInputs[0].clientRequestId).not.toBe(input.clientRequestId);
});

test('SOURCE_CHANGED then explicit Retry of fresh same fingerprint A requires and permits a new human confirmation', async () => {
  onSend = (_call, response) => {
    response.statusCode = 409;
    json(response, {
      success: false,
      write_allowed: false,
      retry_allowed: true,
      manual_review_required: false,
      error_code: 'WHATSAPP_FORWARD_SOURCE_CHANGED',
    });
  };
  mount();
  const original = await confirm();
  await screen.findByRole('button', { name: 'Retry' });
  const oldConfirm = screen.getByRole('button', { name: 'Confirm forward' });
  expect(oldConfirm).toBeDisabled();
  let held!: ServerResponse;
  onPreview = (_call, response) => {
    held = response;
  };
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(held).toBeDefined());
  fireEvent.click(oldConfirm);
  expect(sends()).toHaveLength(1);
  await act(async () => json(held, { accountId, message: source, previewFingerprint }));
  await screen.findByText(source.text!);
  expect(screen.queryByRole('button', { name: 'Confirm forward' })).not.toBeInTheDocument();
  onSend = (_call, response, input, id) => json(response, accepted(input, id));
  await select();
  expect(sends()).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm forward' }));
  await waitFor(() => expect(sends()).toHaveLength(2));
  expect(sendInputs[1].forward?.previewFingerprint).toBe(previewFingerprint);
  expect(sendInputs[1].clientRequestId).not.toBe(original.clientRequestId);
});

test.each(['cancel', 'unmount', 'logout', 'owner', 'session', 'account', 'source'] as const)(
  'delayed preview after %s cannot publish old content or authorize a POST',
  async (retire) => {
    let held!: ServerResponse;
    let reads = 0;
    onPreview = (call, response, id) => {
      if (reads++ === 0) held = response;
      else {
        const params = new URL(call.path, 'http://qc.invalid').searchParams;
        json(response, {
          accountId: id,
          message: {
            ...source,
            id: params.get('messageId'),
            chatId: params.get('chatId'),
            text: 'New scope authority',
          },
          previewFingerprint: 'c'.repeat(64),
        });
      }
    };
    const view = mount();
    await waitFor(() => expect(held).toBeDefined());
    fireEvent.click(await screen.findByRole('button', { name: group.title }));
    const oldConfirm = screen.getByRole('button', { name: 'Confirm forward' });
    expect(oldConfirm).toBeDisabled();
    if (retire === 'cancel') fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    else if (retire === 'unmount') view.unmount();
    else if (retire === 'logout') act(() => lockActiveLeafSession());
    else if (retire === 'owner') act(() => beginLeafSession('other-owner'));
    else if (retire === 'session') act(() => beginLeafSession(userId));
    else if (retire === 'account') view.rerender(<Subject account={otherAccountId} />);
    else view.rerender(<Subject message={{ ...source, id: 'new-source-id' }} />);
    await act(async () => {
      json(held, {
        accountId,
        message: { ...source, text: 'Retired authority' },
        previewFingerprint,
      });
    });
    if (['session', 'account', 'source'].includes(retire)) {
      // Scope changes start a fresh authority read; settle it before fixture teardown closes HTTP.
      expect(await screen.findByText('New scope authority')).toBeInTheDocument();
    }
    fireEvent.click(oldConfirm);
    expect(screen.queryByText('Retired authority')).not.toBeInTheDocument();
    expect(screen.queryByText(source.text!)).not.toBeInTheDocument();
    expect(writes()).toEqual([]);
  },
);

test('real captured g.us/direct recipient picker previews exact source; selection, change and Cancel never POST', async () => {
  mount();
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  expect(await screen.findByText(source.text!)).toBeInTheDocument();
  expect(screen.getByText('QC source speaker', { exact: false })).toBeInTheDocument();
  expect(document.querySelector('time')).toHaveAttribute('datetime', source.timestamp);
  expect(screen.getByText('qc-source.pdf')).toBeInTheDocument();
  expect(await screen.findByRole('button', { name: direct.title })).toBeInTheDocument();
  await select();
  expect(screen.getByText(`Send to ${group.title}`)).toBeInTheDocument();
  expect(writes()).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Change recipient' }));
  await select(direct);
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(writes()).toEqual([]);
});

test.each([group, direct])(
  'final confirmation posts exact forward references and empty text to selected $id, with accepted acknowledgement not delivery',
  async (chat) => {
    mount();
    const input = await confirm(chat);
    expect(input).toEqual({
      chatId: chat.id,
      text: '',
      clientRequestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      forward: { chatId: source.chatId, messageId: source.id, confirmed: true, previewFingerprint },
    });
    expect(sends()[0].path).toBe(`${accountPath(accountId)}/send?sendRecovery=prior-request-id-v1`);
    await screen.findByText(translation.com_ui_whatsapp_send_ack);
    expect(screen.getByText(translation.com_ui_whatsapp_send_ack)).toHaveTextContent(
      'Sent to WhatsApp.',
    );
    frozen();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm forward' }));
    expect(sends()).toHaveLength(1);
    expect(statusCalls()).toEqual([]);
  },
);

test.each(['uncertain', 'dispatching'] as const)(
  'unknown POST keeps its confirmation blocked but permits changing recipient; %s',
  async (status) => {
    onSend = (_call, response) => {
      response.statusCode = 503;
      json(response, { error_code: 'QC_ACK_UNKNOWN' });
    };
    onStatus = (_call, response, id) =>
      json(response, {
        accountId: id,
        chatId: sendInputs[0].chatId,
        clientRequestId: sendInputs[0].clientRequestId,
        status,
      } satisfies WhatsAppSendStatus);
    mount();
    await confirm();
    await screen.findByText(translation.com_ui_whatsapp_send_uncertain_compact);
    frozen();
    expect(statusCalls()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm forward' }));
    expect(screen.getByRole('button', { name: 'Change recipient' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Change recipient' }));
    expect(screen.queryByRole('button', { name: 'Check send status' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: direct.title }));
    expect(screen.getByRole('button', { name: 'Confirm forward' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Change recipient' }));
    fireEvent.click(screen.getByRole('button', { name: group.title }));
    frozen();
    expect(sends()).toHaveLength(1);
    expect(statusCalls()).toEqual([]);
    expect(screen.queryByText(translation.com_ui_whatsapp_send_ack)).not.toBeInTheDocument();
  },
);

test('unknown forward remains unconfirmed without status action or a second POST', async () => {
  onSend = (_call, response) => {
    response.statusCode = 503;
    json(response, { error_code: 'QC_ACK_UNKNOWN' });
  };
  mount();
  await confirm();
  await screen.findByText(translation.com_ui_whatsapp_send_uncertain_compact);
  expect(screen.queryByRole('button', { name: 'Check send status' })).not.toBeInTheDocument();
  frozen();
  expect(sends()).toHaveLength(1);
  expect(statusCalls()).toEqual([]);
});

test('an uncertain forward does not block forwarding to a different recipient', async () => {
  onSend = (_call, response, input, id) => {
    if (input.chatId === group.id) {
      response.statusCode = 503;
      json(response, { error_code: 'QC_ACK_UNKNOWN' });
      return;
    }
    json(response, accepted(input, id));
  };
  mount();
  await confirm();
  await screen.findByText(translation.com_ui_whatsapp_send_uncertain_compact);
  fireEvent.click(screen.getByRole('button', { name: 'Change recipient' }));
  fireEvent.click(screen.getByRole('button', { name: direct.title }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm forward' }));
  await screen.findByText(translation.com_ui_whatsapp_send_ack);
  expect(sendInputs.map((input) => input.chatId)).toEqual([group.id, direct.id]);
  expect(statusCalls()).toEqual([]);
});

test('an old forward error is not displayed for a different source', async () => {
  onSend = (_call, response) => {
    response.statusCode = 503;
    json(response, { error_code: 'QC_ACK_UNKNOWN' });
  };
  const view = mount();
  await confirm();
  await screen.findByText(translation.com_ui_whatsapp_send_uncertain_compact);

  view.rerender(<Subject message={{ ...source, id: 'another-source' }} />);
  await select();
  expect(
    screen.queryByText(translation.com_ui_whatsapp_send_uncertain_compact),
  ).not.toBeInTheDocument();
  expect(screen.queryByText(translation.com_ui_whatsapp_send_error)).not.toBeInTheDocument();
});

test.each(['account', 'chat', 'request'] as const)(
  'wrong %s acknowledgement is unresolved, never accepted or retried',
  async (field) => {
    onSend = (_call, response, input) =>
      json(response, {
        ...accepted(input),
        ...(field === 'account' ? { accountId: otherAccountId } : {}),
        ...(field === 'chat' ? { chatId: other.id } : {}),
        ...(field === 'request' ? { clientRequestId: '9a910000-1111-4111-8111-111111111111' } : {}),
      });
    mount();
    await confirm();
    await screen.findByText(translation.com_ui_whatsapp_send_uncertain_compact);
    frozen();
    expect(screen.queryByText(translation.com_ui_whatsapp_send_ack)).not.toBeInTheDocument();
    expect(sends()).toHaveLength(1);
  },
);

test.each(['permission', 'connection'] as const)(
  'recipient lookup does not authorize sending without %s',
  async (gate) => {
    manualSend = gate !== 'permission';
    verifiedConnected = gate !== 'connection';
    mount();
    fireEvent.click(await screen.findByRole('button', { name: group.title }));
    await screen.findByText(translation.com_ui_whatsapp_send_connection_required);
    expect(screen.getByRole('button', { name: 'Confirm forward' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm forward' }));
    expect(writes()).toEqual([]);
  },
);

test('authorized recipient cursor pages retain more than 100 actual rows and select the target from the next page without caps', async () => {
  const first = Array.from({ length: 121 }, (_, index) =>
    recipient(`qc-page/${index}@g.us`, `QC page recipient ${index}`),
  );
  onChats = (call, response, id) => {
    expect(id).toBe(accountId);
    const cursor = new URL(call.path, 'http://qc.invalid').searchParams.get('cursor');
    if (cursor === null) json(response, { items: first, nextCursor: 'qc-cursor/+next' });
    else {
      expect(cursor).toBe('qc-cursor/+next');
      json(response, { items: [group], nextCursor: null });
    }
  };
  mount();
  await screen.findByRole('button', { name: 'QC page recipient 120' });
  expect(within(screen.getByRole('list')).getAllByRole('button')).toHaveLength(121);
  fireEvent.click(screen.getByRole('button', { name: 'Load more chats' }));
  await screen.findByRole('button', { name: group.title });
  expect(within(screen.getByRole('list')).getAllByRole('button')).toHaveLength(122);
  expect(screen.queryByRole('button', { name: 'Load more chats' })).not.toBeInTheDocument();
  expect(writes()).toEqual([]);
  const input = await confirm();
  expect(input.chatId).toBe(group.id);
});

test('search fetches the encoded owner/account-scoped server query and retires old recipient rows without sending', async () => {
  const query = 'QC & group/工作';
  onChats = (call, response, id) => {
    expect(id).toBe(accountId);
    const search = new URL(call.path, 'http://qc.invalid').searchParams.get('search');
    json(response, { items: search === null ? [direct] : [group], nextCursor: null });
  };
  mount();
  await screen.findByRole('button', { name: direct.title });
  fireEvent.change(screen.getByRole('textbox', { name: 'Forward recipient' }), {
    target: { value: ` ${query} ` },
  });
  expect(screen.queryByRole('button', { name: direct.title })).not.toBeInTheDocument();
  await screen.findByRole('button', { name: group.title });
  expect(
    fixture.calls.some(
      (call) =>
        call.method === 'GET' &&
        call.path === `${accountPath(accountId)}/chats?search=${encodeURIComponent(query)}`,
    ),
  ).toBe(true);
  await select();
  expect(writes()).toEqual([]);
});

test.each(['logout', 'owner switch'] as const)(
  'unmount and %s retire saved DOM callbacks and prevent old recipient refetch or mutation',
  async (retire) => {
    const view = mount();
    await select();
    const confirmButton = screen.getByRole('button', { name: 'Confirm forward' });
    act(() => {
      if (retire === 'logout') lockActiveLeafSession();
      else beginLeafSession('qc-forward-other-owner');
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const before = fixture.calls.length;
    fireEvent.click(confirmButton);
    await act(async () => {
      await fixture.client.invalidateQueries(['leaf-whatsapp', userId]);
    });
    expect(fixture.calls).toHaveLength(before);
    expect(writes()).toEqual([]);
    view.unmount();
    fireEvent.click(confirmButton);
    expect(writes()).toEqual([]);
  },
);

test.each(['account', 'same-user session', 'source scope'] as const)(
  'standalone Forward %s rotation retires prior recipient approval before a new confirmation can run',
  async (scope) => {
    const view = mount();
    await select();
    expect(writes()).toEqual([]);
    if (scope === 'account') view.rerender(<Subject account={otherAccountId} />);
    else if (scope === 'same-user session') act(() => beginLeafSession(userId));
    else
      view.rerender(
        <Subject
          message={{
            ...source,
            id: 'qc-original/new-message',
            chatId: 'qc-original/new-source@g.us',
          }}
        />,
      );
    await act(async () => {
      await fixture.client.refetchQueries(['leaf-whatsapp', userId], { type: 'active' });
    });
    expect(screen.queryByRole('button', { name: 'Confirm forward' })).not.toBeInTheDocument();
    if (screen.queryByRole('dialog'))
      expect(screen.getByRole('textbox', { name: 'Forward recipient' })).toBeInTheDocument();
    expect(writes()).toEqual([]);
  },
);

test.each(['account', 'same-user session', 'source scope'] as const)(
  'actual Conversation caller retires the Forward dialog and old confirmation on %s rotation',
  async (scope) => {
    const view = render(<Caller />, { wrapper: Wrapper });
    fireEvent.click(await screen.findByRole('button', { name: 'Message actions' }));
    fireEvent.click(screen.getByRole('button', { name: 'Forward' }));
    await select();
    const oldConfirm = screen.getByRole('button', { name: 'Confirm forward' });
    if (scope === 'account') view.rerender(<Caller account={otherAccountId} />);
    else if (scope === 'same-user session') act(() => beginLeafSession(userId));
    else view.rerender(<Caller chatId="qc-original/new-source@g.us" />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(oldConfirm);
    await act(async () => {
      await fixture.client.refetchQueries(['leaf-whatsapp', userId], { type: 'active' });
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(writes()).toEqual([]);
  },
);

test('delayed previous-account recipient responses never publish or refetch into the new account', async () => {
  let held!: ServerResponse;
  onChats = (_call, response, id) => {
    if (id === accountId) held = response;
    else json(response, { items: [other], nextCursor: null });
  };
  const view = mount();
  await waitFor(() => expect(held).toBeDefined());
  view.rerender(<Subject account={otherAccountId} />);
  await screen.findByRole('button', { name: other.title });
  await act(async () => {
    json(held, { items: [group], nextCursor: 'qc-old-cursor' });
  });
  expect(screen.queryByRole('button', { name: group.title })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Load more chats' })).not.toBeInTheDocument();
  const oldReads = fixture.calls.filter((call) =>
    call.path.startsWith(`${accountPath(accountId)}/chats`),
  ).length;
  await act(async () => {
    await fixture.client.invalidateQueries(['leaf-whatsapp', userId]);
  });
  expect(
    fixture.calls.filter((call) => call.path.startsWith(`${accountPath(accountId)}/chats`)),
  ).toHaveLength(oldReads);
  expect(writes()).toEqual([]);
});

test.each(['unmount', 'logout', 'account'] as const)(
  'delayed accepted response after %s cannot publish prior-scope acknowledgement or send again',
  async (retire) => {
    let held!: ServerResponse;
    onSend = (_call, response) => {
      held = response;
    };
    const view = mount();
    const input = await confirm();
    await waitFor(() => expect(held).toBeDefined());
    if (retire === 'unmount') view.unmount();
    else if (retire === 'logout') act(() => lockActiveLeafSession());
    else view.rerender(<Subject account={otherAccountId} />);
    await act(async () => {
      json(held, accepted(input));
    });
    expect(screen.queryByText(translation.com_ui_whatsapp_send_ack)).not.toBeInTheDocument();
    expect(sends()).toHaveLength(1);
    expect(statusCalls()).toEqual([]);
  },
);
