import i18next from 'i18next';
import { webcrypto } from 'node:crypto';
import { I18nextProvider } from 'react-i18next';
import userEvent from '@testing-library/user-event';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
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
const messagesPath = `/api/auth/leaf/whatsapp/accounts/${encodeURIComponent(accountId)}/chats/${encodeURIComponent(chatId)}/messages`;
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

test('Conversation allows the next send while acknowledged message history retries', async () => {
  const messageTexts = ['Already sent on WhatsApp', 'Next message during history retry'];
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
  let retrySyncPending = false;
  let finishRetrySync: (() => void) | undefined;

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
          ],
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
      if (syncAttempts === 2) {
        retrySyncPending = true;
        await new Promise<void>((resolve) => {
          finishRetrySync = resolve;
        });
        archivedIds.add('provider-ack-warning-1');
      } else archivedIds.add('provider-ack-warning-2');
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
  await screen.findByRole('button', { name: 'Refresh chat' });
  expect(mockShowToast).not.toHaveBeenCalled();
  expect(
    screen.queryByText(translation.com_ui_whatsapp_send_capture_failed),
  ).not.toBeInTheDocument();
  expect(sendCalls).toHaveLength(1);
  finishArchiveQuery?.();

  await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
  await userEvent.click(screen.getByRole('button', { name: 'Refresh chat' }));
  await waitFor(() => expect(syncAttempts).toBe(2));
  await waitFor(() => expect(retrySyncPending).toBe(true));

  await userEvent.type(input, messageTexts[1]);
  const sendButton = screen.getByRole('button', { name: 'Send' });
  await waitFor(() => expect(sendButton).toBeEnabled());
  await userEvent.click(sendButton);
  await waitFor(() => expect(syncAttempts).toBe(3));
  expect(mockShowToast).not.toHaveBeenCalled();
  expect(sendCalls.map(({ text }) => text)).toEqual(messageTexts);
  expect(await screen.findByText(messageTexts[1])).toBeInTheDocument();

  finishRetrySync?.();
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Refresh chat' })).not.toBeInTheDocument(),
  );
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
    if (path.endsWith(messagesPath)) return { data: { items: messages, nextCursor: null } };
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
  await screen.findByRole('button', { name: 'Refresh chat' });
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
