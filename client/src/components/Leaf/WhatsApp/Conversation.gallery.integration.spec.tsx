import i18next from 'i18next';
import { webcrypto } from 'node:crypto';
import { I18nextProvider } from 'react-i18next';
import userEvent from '@testing-library/user-event';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { WhatsAppMessage } from '../../../../../packages/data-provider/src/whatsapp';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import translation from '~/locales/en/translation.json';
import Conversation from './Conversation';

jest.unmock('react-i18next');
jest.mock('./PhotoAlbum', () => ({
  __esModule: true,
  default: ({
    messages,
    userId,
    accountId,
  }: {
    messages: Array<{ id: string }>;
    userId: string;
    accountId: string;
  }) => (
    <div
      role="group"
      aria-label="Photo album integration probe"
      data-user-id={userId}
      data-account-id={accountId}
      data-source-ids={JSON.stringify(messages.map((message) => message.id))}
    />
  ),
}));

const userId = 'gallery-user';
const accountId = 'personal/gallery';
const chatId = 'gallery-group@g.us';
const messagesPath = `/api/auth/leaf/whatsapp/accounts/${encodeURIComponent(accountId)}/chats/${encodeURIComponent(chatId)}/messages`;
const i18n = i18next.createInstance();
const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
const clients = new Set<QueryClient>();
let requestedUrls: string[] = [];
const stamp = Date.UTC(2026, 9, 8, 12, 0, 0);

const photo = (id: string, seconds: number): WhatsAppMessage => ({
  id,
  chatId,
  senderId: 'member/gallery',
  fromMe: false,
  timestamp: new Date(stamp + seconds * 1000).toISOString(),
  text: `caption ${id}`,
  media: { type: 'image' },
});

const messages: WhatsAppMessage[] = [
  ...Array.from({ length: 6 }, (_, index) => photo(`photo-${index + 1}`, index)),
  {
    id: 'intervening-text',
    chatId,
    senderId: 'member/gallery',
    fromMe: false,
    timestamp: new Date(stamp + 10_000).toISOString(),
    text: 'Intervening ordinary message',
  },
  photo('photo-7', 15),
  photo('photo-8', 16),
];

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
  requestedUrls = [];
  jest.spyOn(axios, 'get').mockImplementation(async (url: string) => {
    requestedUrls.push(url);
    if (url.endsWith(messagesPath)) return { data: { items: messages, nextCursor: null } };
    if (url.endsWith('/features'))
      return { data: { connections: false, dailySummary: false, manualSend: false } };
    throw new Error(`UNEXPECTED_GALLERY_INTEGRATION_GET:${url}`);
  });
  jest.spyOn(axios, 'post').mockRejectedValue(new Error('UNEXPECTED_GALLERY_INTEGRATION_POST'));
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

test('Conversation routes each qualifying consecutive photo run to one owner-scoped album', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  const { container } = render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <Conversation
          userId={userId}
          accountId={accountId}
          chat={{
            id: chatId,
            title: 'Gallery test group',
            lastMessageAt: messages.at(-1)!.timestamp,
            mode: null,
          }}
          back={() => undefined}
          mediaEnabled
        />
      </QueryClientProvider>
    </I18nextProvider>,
  );

  await screen.findByText('Intervening ordinary message');
  const incomingBubble = screen.getByText('Intervening ordinary message').closest('article');
  expect(incomingBubble).toHaveAttribute('aria-label', i18n.t('com_ui_whatsapp_incoming'));
  expect(incomingBubble).toHaveClass('bg-surface-primary');
  expect(container.querySelector('ol')?.parentElement).toHaveClass('bg-surface-primary-alt');
  expect(requestedUrls.some((url) => url.endsWith(messagesPath))).toBe(true);
  expect(
    client
      .getQueryCache()
      .findAll()
      .some(({ queryKey }) =>
        [userId, accountId, chatId, 'messages'].every((part) => queryKey.includes(part)),
      ),
  ).toBe(true);
  await waitFor(() =>
    expect(screen.getAllByRole('group', { name: 'Photo album integration probe' })).toHaveLength(2),
  );

  const [firstAlbum, secondAlbum] = screen.getAllByRole('group', {
    name: 'Photo album integration probe',
  });
  expect(firstAlbum).toHaveAttribute('data-user-id', userId);
  expect(firstAlbum).toHaveAttribute('data-account-id', accountId);
  expect(JSON.parse(firstAlbum.getAttribute('data-source-ids')!)).toEqual(
    messages.slice(0, 6).map((message) => message.id),
  );
  expect(JSON.parse(secondAlbum.getAttribute('data-source-ids')!)).toEqual(
    messages.slice(7).map((message) => message.id),
  );

  const rows = Array.from(document.querySelectorAll('li[data-message-id]'));
  expect(rows).toHaveLength(3);
  expect(rows.map((row) => row.getAttribute('data-message-id'))).toEqual([
    'photo-1',
    'intervening-text',
    'photo-7',
  ]);
  expect(axios.post).not.toHaveBeenCalled();
});

test('Conversation shows a provider-acknowledged send while archive refresh fails', async () => {
  const messageText = 'Already sent on WhatsApp';
  const syncConfig = { headers: new AxiosHeaders() };
  const syncFailure = new AxiosError('SYNC_FAILED', 'ERR_BAD_REQUEST', syncConfig, undefined, {
    data: { error_code: 'WHATSAPP_SYNC_FAILED' },
    status: 400,
    statusText: 'Bad Request',
    headers: new AxiosHeaders(),
    config: syncConfig,
  });
  let syncAttempts = 0;
  let archived = false;
  let holdNextArchiveQuery = false;
  let archiveQueryPending = false;
  let finishArchiveQuery: (() => void) | undefined;
  const sendCalls: Array<{ clientRequestId: string; text?: string }> = [];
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
    if (path.endsWith('/messages/provider-ack-ui'))
      return {
        data: {
          id: 'provider-ack-ui',
          chatId,
          timestamp: new Date(stamp + 60_000).toISOString(),
          fromMe: true,
          text: messageText,
        },
      };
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
          items: archived
            ? [
                ...messages,
                {
                  id: 'provider-ack-ui',
                  chatId,
                  timestamp: new Date(stamp + 60_000).toISOString(),
                  fromMe: true,
                  text: messageText,
                },
              ]
            : messages,
          nextCursor: null,
        },
      };
    }
    throw new Error(`UNEXPECTED_ACK_UI_GET:${path}`);
  });
  jest.spyOn(axios, 'post').mockImplementation(async (url, body?: unknown) => {
    const path = String(url);
    if (path.includes('/send?')) {
      const input = JSON.parse(String(body)) as { clientRequestId: string; text?: string };
      sendCalls.push(input);
      return {
        data: {
          accountId,
          chatId,
          clientRequestId: input.clientRequestId,
          status: 'sent',
          providerMessageId: 'provider-ack-ui',
          acknowledgedAt: new Date(stamp + 60_000).toISOString(),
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
      archived = true;
      return {
        data: { captured: 1, reconciled: 0, sourceCursor: 3, source: 'local_wacli_store' },
      };
    }
    throw new Error(`UNEXPECTED_ACK_UI_POST:${path}`);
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
            title: 'Send acknowledgement test',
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
  await userEvent.type(input, messageText);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
  await userEvent.click(screen.getByRole('button', { name: 'Send' }));

  const bubble = (await screen.findAllByText(messageText)).find((element) =>
    element.closest('article'),
  );
  if (!bubble) throw new Error('ACKNOWLEDGED_MESSAGE_NOT_RENDERED');
  expect(bubble.closest('article')).toHaveAttribute(
    'aria-label',
    i18n.t('com_ui_whatsapp_outgoing'),
  );
  await waitFor(() => expect(archiveQueryPending).toBe(true));
  await screen.findByRole('button', { name: translation.com_ui_whatsapp_retry_history });
  expect(
    screen.queryByText(translation.com_ui_whatsapp_send_capture_failed),
  ).not.toBeInTheDocument();
  expect(screen.queryByText(translation.com_ui_whatsapp_send_ack)).not.toBeInTheDocument();
  finishArchiveQuery?.();
  await userEvent.click(screen.getByRole('button', { name: 'Refresh chat' }));
  await waitFor(() =>
    expect(
      screen.queryByRole('button', { name: translation.com_ui_whatsapp_retry_history }),
    ).not.toBeInTheDocument(),
  );
  expect(syncAttempts).toBe(2);
  expect(sendCalls).toHaveLength(1);
  expect(sendCalls[0].text).toBe(messageText);
});

test('Conversation retains archive warnings across sends and retries each exact message without resending', async () => {
  const texts = ['First acknowledged send', 'Second acknowledged send', 'Third acknowledged send'];
  const syncConfig = { headers: new AxiosHeaders() };
  const syncFailure = new AxiosError('SYNC_FAILED', 'ERR_BAD_REQUEST', syncConfig, undefined, {
    data: { error_code: 'WHATSAPP_SYNC_FAILED' },
    status: 400,
    statusText: 'Bad Request',
    headers: new AxiosHeaders(),
    config: syncConfig,
  });
  const sendCalls: Array<{ clientRequestId: string; text?: string }> = [];
  const archiveChecks: string[] = [];
  const archiveStatusChecks: string[] = [];
  let syncAttempts = 0;
  let finishFirstRetry: (() => void) | undefined;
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
    const sentRequest = sendCalls.find(({ clientRequestId }) =>
      path.endsWith(`/sends/${clientRequestId}`),
    );
    if (sentRequest) {
      archiveStatusChecks.push(sentRequest.clientRequestId);
      const index = sendCalls.indexOf(sentRequest) + 1;
      return {
        data: {
          accountId,
          chatId,
          clientRequestId: sentRequest.clientRequestId,
          status: 'sent',
          providerMessageId: `provider-ack-sequential-${index}`,
          acknowledgedAt: new Date(stamp + 60_000 + index * 1000).toISOString(),
          providerHistory: 'stored',
        },
      };
    }
    const sentMessage = texts
      .map((text, index) => ({ id: `provider-ack-sequential-${index + 1}`, text }))
      .find(({ id }) => path.endsWith(`/messages/${id}`));
    if (sentMessage) {
      archiveChecks.push(sentMessage.id);
      return {
        data: {
          id: sentMessage.id,
          chatId,
          timestamp: new Date(stamp + 60_000).toISOString(),
          fromMe: true,
          text: sentMessage.text,
        },
      };
    }
    if (path.endsWith(messagesPath)) return { data: { items: messages, nextCursor: null } };
    throw new Error(`UNEXPECTED_SEQUENTIAL_ACK_GET:${path}`);
  });
  jest.spyOn(axios, 'post').mockImplementation(async (url, body?: unknown) => {
    const path = String(url);
    if (path.includes('/send?')) {
      const input = JSON.parse(String(body)) as { clientRequestId: string; text?: string };
      sendCalls.push(input);
      return {
        data: {
          accountId,
          chatId,
          clientRequestId: input.clientRequestId,
          status: 'sent',
          providerMessageId: `provider-ack-sequential-${sendCalls.length}`,
          acknowledgedAt: new Date(stamp + 60_000 + sendCalls.length * 1000).toISOString(),
          providerHistory: 'stored',
        },
      };
    }
    if (path.endsWith('/sync')) {
      syncAttempts += 1;
      if (syncAttempts <= 2) throw syncFailure;
      if (syncAttempts === 4)
        await new Promise<void>((resolve) => {
          finishFirstRetry = resolve;
        });
      return {
        data: { captured: 1, reconciled: 0, sourceCursor: 3, source: 'local_wacli_store' },
      };
    }
    throw new Error(`UNEXPECTED_SEQUENTIAL_ACK_POST:${path}`);
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  const createConversation = (queryClient: QueryClient) => (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <Conversation
          userId={userId}
          accountId={accountId}
          chat={{
            id: chatId,
            title: 'Sequential send status test',
            lastMessageAt: messages.at(-1)!.timestamp,
            mode: null,
          }}
          back={() => undefined}
          mediaEnabled
        />
      </QueryClientProvider>
    </I18nextProvider>
  );
  const view = render(createConversation(client));

  const input = await screen.findByRole('textbox', { name: 'Message' });
  fireEvent.change(input, { target: { value: texts[0] } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByText(texts[0]);
  await screen.findByRole('button', { name: translation.com_ui_whatsapp_retry_history });
  expect(
    screen.queryByText(translation.com_ui_whatsapp_send_capture_failed),
  ).not.toBeInTheDocument();

  fireEvent.change(input, { target: { value: texts[1] } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByText(texts[1]);
  expect(
    screen.getByRole('button', { name: translation.com_ui_whatsapp_retry_history }),
  ).toBeInTheDocument();

  fireEvent.change(input, { target: { value: texts[2] } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByText(texts[2]);
  expect(
    screen.getByRole('button', { name: translation.com_ui_whatsapp_retry_history }),
  ).toBeInTheDocument();

  view.unmount();
  const reloadedClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(reloadedClient);
  render(createConversation(reloadedClient));
  expect(
    await screen.findByRole('button', { name: translation.com_ui_whatsapp_retry_history }),
  ).toBeInTheDocument();

  await userEvent.click(screen.getByRole('button', { name: 'Refresh chat' }));
  await waitFor(() => expect(syncAttempts).toBe(4));
  const reopenedInput = screen.getByRole('textbox', { name: 'Message' });
  fireEvent.change(reopenedInput, { target: { value: 'Must wait until archive retry finishes' } });
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Refresh chat' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Refresh chat' })).toHaveAttribute('aria-busy', 'true');
  finishFirstRetry?.();
  await waitFor(() => expect(archiveChecks).toContain('provider-ack-sequential-1'));
  expect(
    screen.getByRole('button', { name: translation.com_ui_whatsapp_retry_history }),
  ).toBeInTheDocument();

  await userEvent.click(screen.getByRole('button', { name: 'Refresh chat' }));
  await waitFor(() => expect(syncAttempts).toBe(5));
  await waitFor(() =>
    expect(
      screen.queryByRole('button', { name: translation.com_ui_whatsapp_retry_history }),
    ).not.toBeInTheDocument(),
  );
  expect(sendCalls.map(({ text }) => text)).toEqual(texts);
  expect(archiveChecks).toEqual([
    'provider-ack-sequential-3',
    'provider-ack-sequential-1',
    'provider-ack-sequential-2',
  ]);
  expect(archiveStatusChecks).toEqual([sendCalls[0].clientRequestId, sendCalls[1].clientRequestId]);
});
