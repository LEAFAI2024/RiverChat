import i18next from 'i18next';
import { webcrypto } from 'node:crypto';
import { I18nextProvider } from 'react-i18next';
import userEvent from '@testing-library/user-event';
import { QueryKeys } from 'librechat-data-provider';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import type { WhatsAppMessage } from '../../../../../packages/data-provider/src/whatsapp';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import translation from '~/locales/en/translation.json';
import Conversation from './Conversation';

const mockShowToast = jest.fn();
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useToastContext: () => ({ showToast: mockShowToast }),
}));

jest.unmock('react-i18next');

const userId = 'archive-warning-user';
const accountId = 'personal/archive-warning';
const chatId = 'archive-warning-chat@g.us';
const messagesPath = `/api/auth/leaf/whatsapp/accounts/${encodeURIComponent(accountId)}/chats/${encodeURIComponent(chatId)}/timeline`;
const stamp = Date.UTC(2026, 9, 8, 12, 0, 0);
const messages: WhatsAppMessage[] = [
  {
    id: 'prior-message',
    chatId,
    senderId: 'member/archive-warning',
    fromMe: false,
    timestamp: new Date(stamp).toISOString(),
    text: 'Existing message',
  },
];
const i18n = i18next.createInstance();
const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
const clients = new Set<QueryClient>();

beforeAll(async () => {
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto });
  await i18n.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
});

beforeEach(() => {
  beginLeafSession(userId);
});

afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
});

afterAll(() => {
  if (cryptoDescriptor) Object.defineProperty(globalThis, 'crypto', cryptoDescriptor);
  else Reflect.deleteProperty(globalThis, 'crypto');
});

test('incoming revoke disappears from the open conversation without a page refresh', async () => {
  const revoked = { ...messages[0], id: 'revoked-image', text: 'Synthetic incoming image' };
  let timelineReads = 0;
  jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    const path = String(url);
    if (path.endsWith('/features'))
      return { data: { connections: true, dailySummary: false, manualSend: true } };
    if (path.endsWith('/connection'))
      return {
        data: {
          connection: {
            accountId,
            phase: 'connected',
            desiredRunning: true,
            verifiedConnected: true,
          },
        },
      };
    if (path.includes('/failed-sends?')) return { data: { items: [], nextCursor: null } };
    if (path.endsWith(messagesPath)) {
      timelineReads += 1;
      return {
        data: {
          items: (timelineReads === 1 ? [revoked, messages[0]] : [messages[0]]).map((message) => ({
            kind: 'message',
            message,
          })),
          nextCursor: 'older',
        },
      };
    }
    throw new Error('UNEXPECTED_GET');
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <Conversation
          userId={userId}
          accountId={accountId}
          live
          chat={{ id: chatId, title: 'Chat', lastMessageAt: messages[0].timestamp, mode: null }}
          back={() => undefined}
        />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  expect(await screen.findByText('Synthetic incoming image')).toBeInTheDocument();
  await waitFor(
    () => expect(screen.queryByText('Synthetic incoming image')).not.toBeInTheDocument(),
    { timeout: 6500 },
  );
  expect(screen.getByText('Existing message')).toBeInTheDocument();
});

test.each([true, false])(
  'updates the selected message only when deletion is confirmed: %s',
  async (confirmed) => {
    const outgoing = { ...messages[0], id: 'outgoing-photo', fromMe: true, text: 'Photo' };
    jest.spyOn(axios, 'get').mockImplementation(async (url) => {
      const path = String(url);
      if (path.endsWith('/features'))
        return { data: { connections: true, dailySummary: false, manualSend: true } };
      if (path.endsWith('/connection'))
        return {
          data: {
            connection: {
              accountId,
              phase: 'connected',
              desiredRunning: true,
              verifiedConnected: true,
            },
          },
        };
      if (path.includes('/failed-sends?')) return { data: { items: [], nextCursor: null } };
      if (path.endsWith(messagesPath))
        return { data: { items: [{ kind: 'message', message: outgoing }], nextCursor: null } };
      throw new Error('UNEXPECTED_GET');
    });
    const post = jest.spyOn(axios, 'post');
    if (confirmed) post.mockResolvedValue({ data: { success: true } });
    else post.mockRejectedValue(new Error('provider failure'));
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      logger: { log: console.log, warn: console.warn, error: () => undefined },
    });
    clients.add(client);
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={client}>
          <Conversation
            userId={userId}
            accountId={accountId}
            chat={{ id: chatId, title: 'Chat', lastMessageAt: outgoing.timestamp, mode: null }}
            deleteEnabled
            back={() => undefined}
          />
        </QueryClientProvider>
      </I18nextProvider>,
    );
    expect(await screen.findByText('Photo')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Message actions' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(post).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(String(post.mock.calls[0][0])).toContain('/delete-message');
    expect(JSON.parse(String(post.mock.calls[0][1]))).toEqual({ chatId, messageId: outgoing.id });
    if (confirmed) await waitFor(() => expect(screen.queryByText('Photo')).not.toBeInTheDocument());
    else
      await waitFor(() =>
        expect(mockShowToast).toHaveBeenCalledWith(expect.objectContaining({ status: 'error' })),
      );
    if (!confirmed) expect(screen.getByText('Photo')).toBeInTheDocument();
  },
);

test('empty conversation waits for message and failed-send history before showing empty state', async () => {
  let resolveFailures!: (value: { data: { items: []; nextCursor: null } }) => void;
  const pendingFailures = new Promise<{ data: { items: []; nextCursor: null } }>((resolve) => {
    resolveFailures = resolve;
  });
  jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    const path = String(url);
    if (path.endsWith('/features'))
      return { data: { connections: true, dailySummary: false, manualSend: true } };
    if (path.endsWith('/connection'))
      return {
        data: {
          connection: {
            accountId,
            phase: 'connected',
            desiredRunning: true,
            verifiedConnected: true,
          },
        },
      };
    if (path.includes('/failed-sends?')) return pendingFailures;
    if (path.endsWith(messagesPath)) return { data: { items: [], nextCursor: null } };
    throw new Error(`UNEXPECTED_GET:${path}`);
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <Conversation
          userId={userId}
          accountId={accountId}
          chat={{
            id: chatId,
            title: 'Empty chat',
            lastMessageAt: messages[0].timestamp,
            mode: null,
          }}
          back={() => undefined}
        />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  await waitFor(() =>
    expect(axios.get).toHaveBeenCalledWith(
      expect.stringContaining('/failed-sends?'),
      expect.anything(),
    ),
  );
  expect(screen.queryByText(translation.com_ui_whatsapp_no_messages)).not.toBeInTheDocument();
  resolveFailures({ data: { items: [], nextCursor: null } });
  expect(await screen.findByText(translation.com_ui_whatsapp_no_messages)).toBeInTheDocument();
});

test('saved failed messages are retried and deleted individually after reload', async () => {
  const firstId = '32b02225-3420-49e5-bc71-191846926db4';
  const secondId = '42b02225-3420-49e5-bc71-191846926db4';
  let saved = [
    {
      clientRequestId: firstId,
      chatId,
      text: 'First failed',
      hasAttachment: false,
      retryPending: false,
      rejectedAt: new Date(stamp).toISOString(),
    },
    {
      clientRequestId: secondId,
      chatId,
      text: 'Second failed',
      hasAttachment: false,
      retryPending: false,
      rejectedAt: new Date(stamp + 1000).toISOString(),
    },
  ];
  jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    const path = String(url);
    if (path.endsWith('/features'))
      return { data: { connections: true, dailySummary: false, manualSend: true } };
    if (path.endsWith('/connection'))
      return {
        data: {
          connection: {
            accountId,
            phase: 'connected',
            desiredRunning: true,
            verifiedConnected: true,
          },
        },
      };
    if (path.includes('/failed-sends?')) return { data: { items: saved, nextCursor: null } };
    if (path.endsWith(messagesPath))
      return {
        data: {
          items: messages.map((message) => ({ kind: 'message', message })),
          nextCursor: null,
        },
      };
    throw new Error(`UNEXPECTED_GET:${path}`);
  });
  const post = jest.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    if (!String(url).includes('/send?')) throw new Error('UNEXPECTED_POST');
    const input = JSON.parse(String(body)) as {
      clientRequestId: string;
      retryOfRequestId: string;
      text: string;
    };
    expect(input.retryOfRequestId).toBe(firstId);
    expect(input.text).toBe('First failed');
    saved = saved.filter((item) => item.clientRequestId !== firstId);
    return {
      data: {
        accountId,
        chatId,
        clientRequestId: input.clientRequestId,
        status: 'sent',
        providerMessageId: 'retry-accepted',
        acknowledgedAt: new Date(stamp + 2000).toISOString(),
        providerHistory: 'failed',
      },
    };
  });
  jest.spyOn(axios, 'delete').mockImplementation(async (url) => {
    expect(String(url)).toContain(secondId);
    saved = saved.filter((item) => item.clientRequestId !== secondId);
    return { data: { success: true } };
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <Conversation
          userId={userId}
          accountId={accountId}
          chat={{
            id: chatId,
            title: 'Failed messages',
            lastMessageAt: messages[0].timestamp,
            mode: null,
          }}
          back={() => undefined}
        />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  expect(await screen.findByText('First failed')).toBeInTheDocument();
  expect(screen.getByText('Second failed')).toBeInTheDocument();
  const cards = screen.getAllByRole('group', { name: 'Message not sent' });
  await userEvent.click(within(cards[0]).getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(screen.getAllByRole('group', { name: 'Message not sent' })).toHaveLength(1),
  );
  expect(screen.getByText('Second failed')).toBeInTheDocument();
  await userEvent.click(
    within(screen.getByRole('group', { name: 'Message not sent' })).getByRole('button', {
      name: 'Delete',
    }),
  );
  await waitFor(() => expect(screen.queryByText('Second failed')).not.toBeInTheDocument());
});

test('a changed forward source is not shown or retried as the original', async () => {
  const sourceChatId = '60111222333@s.whatsapp.net';
  const sourceMessageId = 'source-message';
  const saved = [
    {
      clientRequestId: '52b02225-3420-49e5-bc71-191846926db4',
      chatId,
      text: '',
      hasAttachment: false,
      retryPending: false,
      rejectedAt: new Date(stamp).toISOString(),
      forward: {
        chatId: sourceChatId,
        messageId: sourceMessageId,
        confirmed: true,
        previewFingerprint: 'a'.repeat(64),
      },
    },
  ];
  jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    const path = String(url);
    if (path.endsWith('/features'))
      return { data: { connections: true, dailySummary: false, manualSend: true } };
    if (path.endsWith('/connection'))
      return {
        data: {
          connection: {
            accountId,
            phase: 'connected',
            desiredRunning: true,
            verifiedConnected: true,
          },
        },
      };
    if (path.includes('/failed-sends?')) return { data: { items: saved, nextCursor: null } };
    if (path.includes('/forward-preview?'))
      return {
        data: {
          accountId,
          message: {
            id: sourceMessageId,
            chatId: sourceChatId,
            fromMe: false,
            timestamp: new Date(stamp).toISOString(),
            text: 'Changed source text',
          },
          previewFingerprint: 'b'.repeat(64),
        },
      };
    if (path.endsWith(messagesPath))
      return {
        data: {
          items: messages.map((message) => ({ kind: 'message', message })),
          nextCursor: null,
        },
      };
    throw new Error(`UNEXPECTED_GET:${path}`);
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <Conversation
          userId={userId}
          accountId={accountId}
          chat={{
            id: chatId,
            title: 'Failed messages',
            lastMessageAt: messages[0].timestamp,
            mode: null,
          }}
          back={() => undefined}
        />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  expect(
    await screen.findByText(translation.com_ui_whatsapp_forward_original_changed),
  ).toBeInTheDocument();
  expect(screen.queryByText('Changed source text')).not.toBeInTheDocument();
  expect(
    within(screen.getByRole('group', { name: 'Message not sent' })).getByRole('button', {
      name: 'Retry',
    }),
  ).toBeDisabled();
});

test('an old attachment without a fingerprint offers deletion and a new message', async () => {
  jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    const path = String(url);
    if (path.endsWith('/features'))
      return { data: { connections: true, dailySummary: false, manualSend: true } };
    if (path.endsWith('/connection'))
      return {
        data: {
          connection: {
            accountId,
            phase: 'connected',
            desiredRunning: true,
            verifiedConnected: true,
          },
        },
      };
    if (path.includes('/failed-sends?'))
      return {
        data: {
          items: [
            {
              clientRequestId: '72b02225-3420-49e5-bc71-191846926db4',
              chatId,
              text: '',
              hasAttachment: true,
              attachmentRetryUnavailable: true,
              retryPending: false,
              rejectedAt: new Date(stamp).toISOString(),
            },
          ],
          nextCursor: null,
        },
      };
    if (path.endsWith(messagesPath))
      return {
        data: {
          items: messages.map((message) => ({ kind: 'message', message })),
          nextCursor: null,
        },
      };
    throw new Error(`UNEXPECTED_GET:${path}`);
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <Conversation
          userId={userId}
          accountId={accountId}
          chat={{
            id: chatId,
            title: 'Failed messages',
            lastMessageAt: messages[0].timestamp,
            mode: null,
          }}
          back={() => undefined}
        />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  expect(
    await screen.findByText(translation.com_ui_whatsapp_attachment_retry_unavailable),
  ).toBeInTheDocument();
  const card = screen.getByRole('group', { name: 'Message not sent' });
  expect(within(card).queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  expect(within(card).getByRole('button', { name: 'Delete' })).toBeEnabled();
  expect(screen.getByRole('textbox', { name: 'Message' })).toBeEnabled();
});

test('a saved failed attachment requires a new file before retrying', async () => {
  const rootId = '52b02225-3420-49e5-bc71-191846926db4';
  let saved = [
    {
      clientRequestId: rootId,
      chatId,
      text: 'Picture caption',
      hasAttachment: true,
      retryPending: false,
      rejectedAt: new Date(stamp).toISOString(),
    },
  ];
  jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    const path = String(url);
    if (path.endsWith('/features'))
      return { data: { connections: true, dailySummary: false, manualSend: true } };
    if (path.endsWith('/connection'))
      return {
        data: {
          connection: {
            accountId,
            phase: 'connected',
            desiredRunning: true,
            verifiedConnected: true,
          },
        },
      };
    if (path.includes('/failed-sends?')) return { data: { items: saved, nextCursor: null } };
    if (path.endsWith(messagesPath))
      return {
        data: {
          items: messages.map((message) => ({ kind: 'message', message })),
          nextCursor: null,
        },
      };
    throw new Error(`UNEXPECTED_GET:${path}`);
  });
  const uploadId = '62b02225-3420-49e5-bc71-191846926db4';
  const post = jest.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    const path = String(url);
    if (path.endsWith('/uploads'))
      return {
        data: {
          uploadId,
          chatId,
          filename: 'photo.png',
          mimeType: 'image/png',
          byteLength: 5,
          sha256: 'a'.repeat(64),
          expiresAt: '2099-01-01T00:00:00.000Z',
        },
      };
    if (!path.includes('/send?')) throw new Error(`UNEXPECTED_POST:${path}`);
    const input = JSON.parse(String(body)) as {
      clientRequestId: string;
      retryOfRequestId: string;
      attachment: { uploadId: string };
    };
    expect(input.retryOfRequestId).toBe(rootId);
    expect(input.attachment.uploadId).toBe(uploadId);
    saved = [];
    return {
      data: {
        accountId,
        chatId,
        clientRequestId: input.clientRequestId,
        status: 'sent',
        providerMessageId: 'retry-photo',
        acknowledgedAt: new Date(stamp + 2000).toISOString(),
        providerHistory: 'failed',
      },
    };
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <Conversation
          userId={userId}
          accountId={accountId}
          chat={{
            id: chatId,
            title: 'Failed photo',
            lastMessageAt: messages[0].timestamp,
            mode: null,
          }}
          back={() => undefined}
        />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  const card = await screen.findByRole('group', { name: 'Message not sent' });
  const retry = within(card).getByRole('button', { name: 'Retry' });
  expect(retry).toBeDisabled();
  await userEvent.upload(
    within(card).getByLabelText('Select the original attachment to retry'),
    new File(['image'], 'photo.png', { type: 'image/png' }),
  );
  expect(retry).toBeEnabled();
  await userEvent.click(retry);
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(screen.queryByRole('group', { name: 'Message not sent' })).not.toBeInTheDocument(),
  );
});

test('a failure resolved on another device does not return as a local retry', async () => {
  let saved: Array<{
    clientRequestId: string;
    chatId: string;
    text: string;
    hasAttachment: boolean;
    retryPending: boolean;
    rejectedAt: string;
  }> = [];
  jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    const path = String(url);
    if (path.endsWith('/features'))
      return { data: { connections: true, dailySummary: false, manualSend: true } };
    if (path.endsWith('/connection'))
      return {
        data: {
          connection: {
            accountId,
            phase: 'connected',
            desiredRunning: true,
            verifiedConnected: true,
          },
        },
      };
    if (path.includes('/failed-sends?')) return { data: { items: saved, nextCursor: null } };
    if (path.endsWith(messagesPath))
      return {
        data: {
          items: messages.map((message) => ({ kind: 'message', message })),
          nextCursor: null,
        },
      };
    throw new Error(`UNEXPECTED_GET:${path}`);
  });
  jest.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    if (!String(url).includes('/send?')) throw new Error('UNEXPECTED_POST');
    const input = JSON.parse(String(body)) as { clientRequestId: string; text: string };
    saved = [
      {
        ...input,
        chatId,
        hasAttachment: false,
        retryPending: false,
        rejectedAt: new Date(stamp).toISOString(),
      },
    ];
    const config = { headers: new AxiosHeaders() };
    throw new AxiosError('NOT_SENT', 'ERR_BAD_REQUEST', config, undefined, {
      data: {
        success: false,
        write_allowed: false,
        retry_allowed: true,
        error_code: 'WHATSAPP_CONNECTION_NOT_READY',
        manual_review_required: false,
      },
      status: 409,
      statusText: 'Conflict',
      headers: new AxiosHeaders(),
      config,
    });
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <Conversation
          userId={userId}
          accountId={accountId}
          chat={{
            id: chatId,
            title: 'Multi-device',
            lastMessageAt: messages[0].timestamp,
            mode: null,
          }}
          back={() => undefined}
        />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  const input = await screen.findByRole('textbox', { name: 'Message' });
  await userEvent.type(input, 'Resolved elsewhere');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
  await userEvent.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByRole('group', { name: 'Message not sent' });
  await waitFor(() => expect(saved).toHaveLength(1));
  await waitFor(() => {
    const query = client
      .getQueryCache()
      .getAll()
      .find((entry) => entry.queryKey.at(-1) === QueryKeys.whatsappFailedSends);
    expect(JSON.stringify(query?.state.data)).toContain('Resolved elsewhere');
  });
  await waitFor(() =>
    expect(screen.getAllByRole('group', { name: 'Message not sent' })).toHaveLength(1),
  );
  saved = [];
  await client.invalidateQueries();
  await waitFor(() =>
    expect(screen.queryByRole('group', { name: 'Message not sent' })).not.toBeInTheDocument(),
  );
});

test('Conversation allows the next send after acknowledged message history refresh fails', async () => {
  const messageTexts = ['Already sent on WhatsApp', 'Next message after history refresh fails'];
  const syncConfig = { headers: new AxiosHeaders() };
  const syncFailure = new AxiosError('SYNC_FAILED', 'ERR_BAD_REQUEST', syncConfig, undefined, {
    data: { error_code: 'WHATSAPP_SYNC_FAILED' },
    status: 400,
    statusText: 'Bad Request',
    headers: new AxiosHeaders(),
    config: syncConfig,
  });
  const sendCalls: Array<{
    clientRequestId: string;
    text?: string;
    providerMessageId: string;
  }> = [];
  let syncAttempts = 0;
  const archivedIds = new Set<string>();
  let holdNextArchiveQuery = false;
  let archiveQueryPending = false;
  let finishArchiveQuery: (() => void) | undefined;

  jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    const path = String(url);
    if (path.endsWith('/features'))
      return { data: { connections: true, dailySummary: false, manualSend: true } };
    if (path.endsWith('/connection'))
      return {
        data: {
          connection: {
            accountId,
            phase: 'connected',
            desiredRunning: true,
            verifiedConnected: true,
          },
        },
      };
    if (/\/messages\/provider-ack-warning-\d+$/.test(path)) {
      const providerMessageId = path.slice(path.lastIndexOf('/') + 1);
      const index = sendCalls.findIndex((send) => send.providerMessageId === providerMessageId);
      if (index < 0) throw new Error(`UNKNOWN_ARCHIVE_WARNING_MESSAGE:${providerMessageId}`);
      return {
        data: {
          id: providerMessageId,
          chatId,
          timestamp: new Date(stamp + 60_000 + index * 1000).toISOString(),
          fromMe: true,
          text: sendCalls[index].text,
        },
      };
    }
    if (path.endsWith(messagesPath)) {
      if (holdNextArchiveQuery) {
        holdNextArchiveQuery = false;
        archiveQueryPending = true;
        await new Promise<void>((resolve) => {
          finishArchiveQuery = resolve;
        });
      }
      return {
        data: {
          items: [
            ...messages,
            ...sendCalls
              .filter(({ providerMessageId }) => archivedIds.has(providerMessageId))
              .map(({ providerMessageId, text }, index) => ({
                id: providerMessageId,
                chatId,
                timestamp: new Date(stamp + 60_000 + index * 1000).toISOString(),
                fromMe: true,
                text,
              })),
          ].map((message) => ({ kind: 'message', message })),
          nextCursor: null,
        },
      };
    }
    throw new Error(`UNEXPECTED_ARCHIVE_WARNING_GET:${path}`);
  });
  jest.spyOn(axios, 'post').mockImplementation(async (url, body?: unknown) => {
    const path = String(url);
    if (path.includes('/send?')) {
      const input = JSON.parse(String(body)) as { clientRequestId: string; text?: string };
      const providerMessageId = `provider-ack-warning-${sendCalls.length + 1}`;
      sendCalls.push({ ...input, providerMessageId });
      return {
        data: {
          accountId,
          chatId,
          clientRequestId: input.clientRequestId,
          status: 'sent',
          providerMessageId,
          acknowledgedAt: new Date(stamp + 60_000 + (sendCalls.length - 1) * 1000).toISOString(),
          providerHistory: 'stored',
        },
      };
    }
    if (path.endsWith('/sync')) {
      syncAttempts += 1;
      if (syncAttempts === 1) {
        holdNextArchiveQuery = true;
        throw syncFailure;
      }
      archivedIds.add('provider-ack-warning-2');
      return {
        data: { captured: 1, reconciled: 0, sourceCursor: 3, source: 'local_wacli_store' },
      };
    }
    throw new Error(`UNEXPECTED_ARCHIVE_WARNING_POST:${path}`);
  });

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  mockShowToast.mockClear();
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <Conversation
          userId={userId}
          accountId={accountId}
          chat={{
            id: chatId,
            title: 'Archive warning test',
            lastMessageAt: messages.at(-1)!.timestamp,
            mode: null,
          }}
          back={() => undefined}
          mediaEnabled
        />
      </QueryClientProvider>
    </I18nextProvider>,
  );

  const input = await screen.findByRole('textbox', { name: 'Message' });
  await userEvent.type(input, messageTexts[0]);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
  await userEvent.click(screen.getByRole('button', { name: 'Send' }));

  await waitFor(() => expect(archiveQueryPending).toBe(true));
  expect(screen.queryByRole('button', { name: 'Refresh chat' })).not.toBeInTheDocument();
  expect(mockShowToast).not.toHaveBeenCalled();
  expect(
    screen.queryByText(translation.com_ui_whatsapp_send_capture_failed),
  ).not.toBeInTheDocument();
  expect(sendCalls).toHaveLength(1);
  finishArchiveQuery?.();

  await waitFor(() => expect(input).toHaveValue(''));

  await userEvent.type(input, messageTexts[1]);
  const sendButton = screen.getByRole('button', { name: 'Send' });
  await waitFor(() => expect(sendButton).toBeEnabled());
  await userEvent.click(sendButton);
  await waitFor(() => expect(syncAttempts).toBe(2));
  expect(mockShowToast).not.toHaveBeenCalled();
  expect(sendCalls.map(({ text }) => text)).toEqual(messageTexts);
  expect(await screen.findByText(messageTexts[1])).toBeInTheDocument();

  expect(await screen.findByText(messageTexts[0])).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Refresh chat' })).not.toBeInTheDocument();
  expect(sendCalls).toHaveLength(2);
});

test('Conversation never labels an acknowledged send failed when local ledger storage fails', async () => {
  const messageTexts = ['First accepted message', 'Second accepted message'];
  const config = { headers: new AxiosHeaders() };
  const syncFailure = new AxiosError('SYNC_FAILED', 'ERR_BAD_REQUEST', config, undefined, {
    data: { error_code: 'WHATSAPP_SYNC_FAILED' },
    status: 400,
    statusText: 'Bad Request',
    headers: new AxiosHeaders(),
    config,
  });
  const originalSetItem = Storage.prototype.setItem;
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    if (value === 'archive_pending') throw new DOMException('Quota exceeded', 'QuotaExceededError');
    return originalSetItem.call(this, key, value);
  });
  const sendCalls: Array<{ clientRequestId: string; text?: string; providerMessageId: string }> =
    [];
  jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    const path = String(url);
    if (path.endsWith('/features'))
      return { data: { connections: true, dailySummary: false, manualSend: true } };
    if (path.endsWith('/connection'))
      return {
        data: {
          connection: {
            accountId,
            phase: 'connected',
            desiredRunning: true,
            verifiedConnected: true,
          },
        },
      };
    if (path.endsWith(messagesPath))
      return {
        data: {
          items: messages.map((message) => ({ kind: 'message', message })),
          nextCursor: null,
        },
      };
    if (path.includes('/messages/provider-ack-ledger-')) {
      const providerMessageId = path.slice(path.lastIndexOf('/') + 1);
      const index = sendCalls.findIndex((send) => send.providerMessageId === providerMessageId);
      if (index < 0) throw new Error(`UNKNOWN_LEDGER_ACK_MESSAGE:${providerMessageId}`);
      return {
        data: {
          id: providerMessageId,
          chatId,
          timestamp: new Date(stamp + 60_000 + index * 1000).toISOString(),
          fromMe: true,
          text: sendCalls[index].text,
        },
      };
    }
    throw new Error(`UNEXPECTED_LEDGER_ACK_GET:${path}`);
  });
  jest.spyOn(axios, 'post').mockImplementation(async (url, body?: unknown) => {
    const path = String(url);
    if (path.includes('/send?')) {
      const input = JSON.parse(String(body)) as { clientRequestId: string; text?: string };
      const providerMessageId = `provider-ack-ledger-${sendCalls.length + 1}`;
      sendCalls.push({ ...input, providerMessageId });
      return {
        data: {
          accountId,
          chatId,
          clientRequestId: input.clientRequestId,
          status: 'sent',
          providerMessageId,
          acknowledgedAt: new Date(stamp + 60_000 + (sendCalls.length - 1) * 1000).toISOString(),
          providerHistory: 'stored',
        },
      };
    }
    if (path.endsWith('/sync')) throw syncFailure;
    throw new Error(`UNEXPECTED_LEDGER_ACK_POST:${path}`);
  });

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  mockShowToast.mockClear();
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <Conversation
          userId={userId}
          accountId={accountId}
          chat={{
            id: chatId,
            title: 'Ledger storage warning test',
            lastMessageAt: messages.at(-1)!.timestamp,
            mode: null,
          }}
          back={() => undefined}
          mediaEnabled
        />
      </QueryClientProvider>
    </I18nextProvider>,
  );

  const input = await screen.findByRole('textbox', { name: 'Message' });
  await userEvent.type(input, messageTexts[0]);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
  await userEvent.click(screen.getByRole('button', { name: 'Send' }));

  const bubble = (await screen.findAllByText(messageTexts[0])).find((element) =>
    element.closest('article'),
  );
  expect(bubble?.closest('article')).toHaveAttribute(
    'aria-label',
    i18n.t('com_ui_whatsapp_outgoing'),
  );
  await waitFor(() => expect(input).toHaveValue(''));
  expect(screen.queryByRole('button', { name: 'Refresh chat' })).not.toBeInTheDocument();
  expect(mockShowToast).not.toHaveBeenCalled();
  expect(
    screen.queryByText(translation.com_ui_whatsapp_send_capture_failed),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByText(translation.com_ui_whatsapp_send_ledger_failed),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(sendCalls).toHaveLength(1);

  await userEvent.type(input, messageTexts[1]);
  const sendButton = screen.getByRole('button', { name: 'Send' });
  await waitFor(() => expect(sendButton).toBeEnabled());
  await userEvent.click(sendButton);
  await waitFor(() => expect(sendCalls).toHaveLength(2));
  expect(sendCalls.map(({ text }) => text)).toEqual(messageTexts);
  expect(await screen.findByText(messageTexts[1])).toBeInTheDocument();
});
