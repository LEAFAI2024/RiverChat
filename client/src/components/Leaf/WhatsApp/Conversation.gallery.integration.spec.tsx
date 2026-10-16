import { webcrypto } from 'node:crypto';
import axios from 'axios';
import i18next from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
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
