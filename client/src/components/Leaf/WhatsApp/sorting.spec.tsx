import { webcrypto } from 'node:crypto';
import axios from 'axios';
import i18next from 'i18next';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type {
  WhatsAppPage,
  WhatsAppPreferredChat,
} from '../../../../../packages/data-provider/src/whatsapp';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import * as whatsapp from '~/data-provider/Leaf/whatsappPreferences';
import translation from '~/locales/en/translation.json';
import Chats from './Chats';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const i18n = i18next.createInstance();
const clients = new Set<QueryClient>();
const recent: WhatsAppPreferredChat = {
  id: '601@g.us',
  title: 'Zulu recent',
  lastMessageAt: '2026-10-07T10:00:00Z',
  mode: null,
  preferences: {
    chatId: '601@g.us',
    pinned: false,
    dailySummaryEnabled: false,
    readPosition: null,
    unreadCount: null,
    unreadScope: 'captured_history',
  },
};
const older: WhatsAppPreferredChat = {
  id: '602@g.us',
  title: 'Alpha older',
  lastMessageAt: '2026-10-06T09:00:00Z',
  mode: null,
  preferences: {
    chatId: '602@g.us',
    pinned: false,
    dailySummaryEnabled: false,
    readPosition: null,
    unreadCount: null,
    unreadScope: 'captured_history',
  },
};
const page = (
  items: WhatsAppPreferredChat[],
  nextCursor: string | null = null,
): WhatsAppPage<WhatsAppPreferredChat> => ({ items, nextCursor });
const scrollDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');

function mount(live = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </I18nextProvider>
  );
  const view = render(
    <Chats userId="sorting-owner" accountId="personal/a" live={live} select={jest.fn()} />,
    { wrapper },
  );
  const region = screen.getByRole('region', { name: 'Chats' });
  const list = region.querySelector<HTMLDivElement>('.overflow-y-auto');
  if (!list) throw new Error('CHAT_LIST_VIEWPORT_MISSING');
  return { client, list, ...view };
}
async function chooseSort(label: 'Newest messages' | 'Oldest messages') {
  fireEvent.keyDown(screen.getByRole('combobox', { name: /^Sort chats:/ }), { key: 'ArrowDown' });
  await userEvent.click(await screen.findByRole('option', { name: label }));
}
const rowNames = () =>
  within(screen.getByRole('list'))
    .getAllByRole('listitem')
    .map((row) => row.querySelector('button .truncate')?.textContent);

beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
});
beforeEach(() => {
  beginLeafSession('sorting-owner');
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: jest.fn(),
  });
  jest.spyOn(axios, 'get').mockResolvedValue({ data: page([recent, older]) });
  jest.spyOn(axios, 'post').mockRejectedValue(new Error('UNAUTHORIZED_POST'));
});
afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
  if (scrollDescriptor)
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scrollDescriptor);
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

test('compact controls default to newest and offer only chronological sorting through real shared Select', async () => {
  const hook = jest.spyOn(whatsapp, 'useWhatsAppPreferredChats');
  mount();
  await screen.findByRole('button', { name: /Zulu recent/ });
  expect(hook).toHaveBeenLastCalledWith(
    'sorting-owner',
    'personal/a',
    false,
    '',
    'all',
    'newest',
    false,
  );
  expect(screen.queryByRole('heading', { name: 'Chats' })).not.toBeInTheDocument();
  expect(screen.getByRole('searchbox', { name: 'Search captured chats' })).toHaveClass('h-8');
  for (const name of ['All', 'Individuals', 'Groups'])
    expect(screen.getByRole('button', { name })).toHaveClass('h-7');
  const control = screen.getByRole('combobox', { name: 'Sort chats: Newest messages' });
  expect(control).toHaveClass('h-7');
  expect(rowNames()).toEqual([recent.title, older.title]);
  fireEvent.keyDown(control, { key: 'ArrowDown' });
  expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual([
    'Newest messages',
    'Oldest messages',
  ]);
  expect(jest.mocked(axios.post)).not.toHaveBeenCalled();
});

test('sort changes call the actual hook and preserve server chronology across pagination without alphabetic sorting', async () => {
  const hook = jest.spyOn(whatsapp, 'useWhatsAppPreferredChats');
  const get = jest.mocked(axios.get).mockImplementation(async (url) => {
    const params = new URL(url, 'http://localhost').searchParams;
    if (params.get('sort') !== 'oldest') return { data: page([recent, older]) };
    if (params.has('cursor')) return { data: page([recent]) };
    return { data: page([older], 'oldest/cursor') };
  });
  mount();
  await screen.findByRole('button', { name: /Zulu recent/ });
  await chooseSort('Oldest messages');
  expect(hook).toHaveBeenLastCalledWith(
    'sorting-owner',
    'personal/a',
    false,
    '',
    'all',
    'oldest',
    false,
  );
  await waitFor(() => expect(rowNames()).toEqual([older.title]));
  fireEvent.click(screen.getByRole('button', { name: 'Load more chats' }));
  await waitFor(() => expect(rowNames()).toEqual([older.title, recent.title]));
  const pagedUrl = get.mock.calls
    .map(([url]) => new URL(url, 'http://localhost'))
    .find((url) => url.searchParams.has('cursor'));
  expect(pagedUrl?.searchParams.get('cursor')).toBe('oldest/cursor');
  expect(pagedUrl?.searchParams.get('sort')).toBe('oldest');
  await chooseSort('Newest messages');
  await waitFor(() => expect(rowNames()).toEqual([recent.title, older.title]));
});

test('filter, raw search and sort reset scroll while live refresh and pagination keep the current position', async () => {
  const hook = jest.spyOn(whatsapp, 'useWhatsAppPreferredChats');
  let refreshed = false;
  const liveChat = {
    ...recent,
    id: '603@g.us',
    title: 'Zulu live update',
    lastMessageAt: '2026-10-08T10:00:00Z',
    preferences: { ...recent.preferences, chatId: '603@g.us' },
  };
  const tail = {
    ...recent,
    id: '604@g.us',
    title: 'Zulu paged tail',
    lastMessageAt: '2026-10-09T10:00:00Z',
    preferences: { ...recent.preferences, chatId: '604@g.us' },
  };
  const get = jest.mocked(axios.get).mockImplementation(async (url) => {
    if (new URL(url, 'http://localhost').searchParams.has('cursor')) return { data: page([tail]) };
    return { data: page(refreshed ? [recent, liveChat] : [recent], 'next/cursor') };
  });
  const { client, list } = mount(true);
  await screen.findByRole('button', { name: /Zulu recent/ });
  list.scrollTop = 160;
  fireEvent.click(screen.getByRole('button', { name: 'Groups' }));
  expect(list.scrollTop).toBe(0);
  await screen.findByRole('button', { name: /Zulu recent/ });
  list.scrollTop = 170;
  const input = screen.getByRole('searchbox', { name: 'Search captured chats' });
  fireEvent.change(input, { target: { value: ' Zulu ' } });
  expect(list.scrollTop).toBe(0);
  await waitFor(() =>
    expect(
      get.mock.calls.some(
        ([url]) => new URL(url, 'http://localhost').searchParams.get('search') === 'Zulu',
      ),
    ).toBe(true),
  );
  await screen.findByRole('button', { name: /Zulu recent/ });
  list.scrollTop = 180;
  await chooseSort('Oldest messages');
  expect(list.scrollTop).toBe(0);
  expect(hook).toHaveBeenLastCalledWith(
    'sorting-owner',
    'personal/a',
    true,
    ' Zulu ',
    'group',
    'oldest',
    false,
  );
  await screen.findByRole('button', { name: /Zulu recent/ });
  list.scrollTop = 190;
  refreshed = true;
  await act(async () => {
    await client.invalidateQueries(['leaf-whatsapp', 'sorting-owner']);
  });
  await screen.findByRole('button', { name: /Zulu live update/ });
  expect(list.scrollTop).toBe(190);
  fireEvent.click(screen.getByRole('button', { name: 'Load more chats' }));
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Load more chats' })).not.toBeInTheDocument(),
  );
  expect(screen.getByRole('button', { name: /Zulu paged tail/ })).toBeInTheDocument();
  expect(list.scrollTop).toBe(190);
  fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
  expect(list.scrollTop).toBe(0);
});

test('timestamps use the English app locale even when the browser language differs', async () => {
  jest.spyOn(window.navigator, 'language', 'get').mockReturnValue('zh-TW');
  const format = jest.spyOn(Date.prototype, 'toLocaleString');
  const { container } = mount();
  await screen.findByRole('button', { name: /Zulu recent/ });
  const time = container.querySelector('time');
  expect(time).toHaveAttribute('datetime', recent.lastMessageAt);
  expect(format).toHaveBeenCalledWith('en', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  expect(time?.textContent).toBe(
    new Date(recent.lastMessageAt).toLocaleString('en', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }),
  );
  expect(time?.textContent).not.toMatch(/\d+\/\d+\/\d+/);
});

test('a failed sorting request stays an error and does not reuse the newest rows as an oldest result', async () => {
  jest.mocked(axios.get).mockImplementation(async (url) => {
    if (new URL(url, 'http://localhost').searchParams.get('sort') === 'oldest')
      throw new Error('SORT_READ_FAILED');
    return { data: page([recent, older]) };
  });
  mount();
  await screen.findByRole('button', { name: /Zulu recent/ });
  await chooseSort('Oldest messages');
  expect(await screen.findByRole('alert')).toHaveTextContent('SORT_READ_FAILED');
  expect(screen.queryByRole('button', { name: /Zulu recent/ })).not.toBeInTheDocument();
  expect(
    screen.queryByText('No chats have been captured for this account.'),
  ).not.toBeInTheDocument();
});
