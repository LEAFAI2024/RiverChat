import { webcrypto } from 'node:crypto';
import axios from 'axios';
import i18next from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type {
  WhatsAppPage,
  WhatsAppPreferredChat,
} from '../../../../../packages/data-provider/src/whatsapp';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import translation from '~/locales/en/translation.json';
import Chats from './Chats';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
jest.mock('~/utils', () => jest.requireActual('../../../../../packages/client/src/utils/utils'));
jest.mock('../../../../../packages/client/src/components/Field.css', () => ({}));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../../packages/client/src/components/Button'),
  ...jest.requireActual('../../../../../packages/client/src/components/Input'),
  ...jest.requireActual('../../../../../packages/client/src/components/Select'),
}));

const i18n = i18next.createInstance();
const clients = new Set<QueryClient>();
const chat = (id: string, title: string): WhatsAppPreferredChat => ({
  id,
  title,
  lastMessageAt: '2026-10-06T01:00:00Z',
  mode: null,
  preferences: {
    chatId: id,
    pinned: false,
    dailySummaryEnabled: false,
    readPosition: null,
    unreadCount: null,
    unreadScope: 'captured_history',
  },
});
const page = (
  items: WhatsAppPreferredChat[],
  nextCursor: string | null = null,
): WhatsAppPage<WhatsAppPreferredChat> => ({ items, nextCursor });
const searchInput = () => screen.getByRole('searchbox', { name: 'Search captured chats' });

function mount(accountId = 'personal/a', select = jest.fn()) {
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
  return render(<Chats key={accountId} userId="user-A" accountId={accountId} select={select} />, {
    wrapper,
  });
}

async function tick(ms = 250) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

beforeAll(async () => {
  await i18n.init({ lng: 'en', resources: { en: { translation } } });
});
beforeEach(() => {
  jest.useFakeTimers();
  beginLeafSession('user-A');
});
afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test('debounces server search over captured chats beyond the loaded page and hides old rows immediately', async () => {
  const loaded = chat('recent', 'Recent chat');
  const remote = chat('older-group', 'Maintenance group');
  const get = jest.spyOn(axios, 'get').mockResolvedValueOnce({ data: page([loaded], 'more') });
  get.mockResolvedValue({ data: page([remote]) });
  const select = jest.fn();
  mount('personal/a', select);
  await screen.findByRole('button', { name: /Recent chat/ });
  const input = searchInput();
  expect(input).toHaveAttribute('type', 'text');
  expect(input).toHaveAttribute('role', 'searchbox');
  expect(input).toHaveAttribute('placeholder', 'Search name, group or phone');
  expect(input).toHaveClass('h-8');
  expect(screen.getByRole('region', { name: 'Chats' })).toHaveClass('flex', 'h-full', 'flex-col');
  expect(input.closest('.overflow-y-auto')).toBeNull();
  expect(screen.getByRole('list').parentElement).toHaveClass(
    'min-h-0',
    'flex-1',
    'overflow-y-auto',
  );
  fireEvent.change(input, { target: { value: 'Mai' } });
  expect(screen.queryByRole('button', { name: /Recent chat/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Load more chats' })).not.toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('Loading');
  await tick(200);
  fireEvent.change(input, { target: { value: '  Maintenance  ' } });
  await tick(249);
  expect(get).toHaveBeenCalledTimes(1);
  await tick(1);
  const row = await screen.findByRole('button', { name: /Maintenance group/ });
  expect(get.mock.calls[1][0]).toBe(
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats/preferred?search=Maintenance',
  );
  fireEvent.click(row);
  expect(select).toHaveBeenCalledWith(remote);
  expect(screen.queryByText('Recent chat')).not.toBeInTheDocument();
});

test('clear is accessible, restores focus and reloads unfiltered chats without reusing old cursors', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: page([]) });
  mount();
  await screen.findByText('No chats have been captured for this account.');
  fireEvent.change(searchInput(), { target: { value: '+6012' } });
  await tick();
  await screen.findByText('No captured chats match your search.');
  fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
  expect(searchInput()).toHaveValue('');
  expect(searchInput()).toHaveFocus();
  expect(screen.queryByText('No captured chats match your search.')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Clear search' })).not.toBeInTheDocument();
  await tick();
  await screen.findByText('No chats have been captured for this account.');
  expect(get.mock.calls.map(([url]) => url)).toEqual([
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats/preferred',
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats/preferred?search=%2B6012',
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats/preferred',
  ]);
});

test('whitespace stays unfiltered and does not send another request', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: page([]) });
  mount();
  await screen.findByText('No chats have been captured for this account.');
  fireEvent.change(searchInput(), { target: { value: '   ' } });
  await tick(500);
  expect(get).toHaveBeenCalledTimes(1);
  expect(screen.getByText('No chats have been captured for this account.')).toBeInTheDocument();
  expect(screen.queryByText('No captured chats match your search.')).not.toBeInTheDocument();
});

test('pending search is loading, failed search shows the real error and explicit retry recovers', async () => {
  let rejectSearch: (error: Error) => void = () => {
    throw new Error('TEST_REQUEST_NOT_STARTED');
  };
  const get = jest.spyOn(axios, 'get').mockResolvedValueOnce({ data: page([]) });
  get.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        rejectSearch = reject;
      }),
  );
  mount();
  await screen.findByText('No chats have been captured for this account.');
  fireEvent.change(searchInput(), { target: { value: 'failure' } });
  await tick();
  expect(screen.getByRole('status')).toHaveTextContent('Loading');
  expect(screen.queryByText('No captured chats match your search.')).not.toBeInTheDocument();
  await act(async () => {
    rejectSearch(new Error('SEARCH_HTTP_FAILED'));
  });
  expect(await screen.findByRole('alert')).toHaveTextContent(translation.com_ui_whatsapp_error);
  expect(screen.queryByText('SEARCH_HTTP_FAILED')).not.toBeInTheDocument();
  expect(screen.queryByText('No captured chats match your search.')).not.toBeInTheDocument();
  get.mockResolvedValue({ data: page([chat('found', 'Recovered server result')]) });
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await screen.findByRole('button', { name: /Recovered server result/ });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(get).toHaveBeenCalledTimes(3);
});

test('editing after failure hides retired errors and a keyed account switch resets input and pending search', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValueOnce({ data: page([]) });
  get.mockRejectedValueOnce(new Error('OLD_SEARCH_FAILED'));
  const select = jest.fn();
  const view = mount('personal/a', select);
  await screen.findByText('No chats have been captured for this account.');
  fireEvent.change(searchInput(), { target: { value: 'old' } });
  await tick();
  await screen.findByRole('alert');
  fireEvent.change(searchInput(), { target: { value: 'unfinished' } });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  get.mockResolvedValue({ data: page([chat('second', 'Second account chat')]) });
  view.rerender(<Chats key="second" userId="user-A" accountId="second" select={select} />);
  expect(searchInput()).toHaveValue('');
  await screen.findByRole('button', { name: /Second account chat/ });
  await tick(500);
  expect(get).toHaveBeenCalledTimes(3);
  expect(get.mock.calls[2][0]).toBe('/api/auth/leaf/whatsapp/accounts/second/chats/preferred');
});

test('filtered pagination sends the same search with the opaque cursor', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValueOnce({ data: page([]) });
  get.mockResolvedValueOnce({ data: page([chat('one', 'Group one')], 'opaque/+==') });
  get.mockResolvedValueOnce({ data: page([chat('two', 'Group two')]) });
  mount();
  await screen.findByText('No chats have been captured for this account.');
  fireEvent.change(searchInput(), { target: { value: 'Group' } });
  await tick();
  fireEvent.click(await screen.findByRole('button', { name: 'Load more chats' }));
  await screen.findByRole('button', { name: /Group two/ });
  expect(screen.getByRole('button', { name: /Group one/ })).toBeInTheDocument();
  expect(get.mock.calls[2][0]).toBe(
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats/preferred?cursor=opaque%2F%2B%3D%3D&search=Group',
  );
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Load more chats' })).not.toBeInTheDocument(),
  );
});

test('a preferred response without required preferences fails instead of fabricating an unread snapshot', async () => {
  const { preferences: _preferences, ...baseChat } = chat('base-only', 'Missing preferences');
  jest.spyOn(axios, 'get').mockResolvedValue({ data: { items: [baseChat], nextCursor: null } });
  mount();
  expect(await screen.findByRole('alert')).toHaveTextContent(translation.com_ui_whatsapp_error);
  expect(screen.queryByRole('button', { name: /Missing preferences/ })).not.toBeInTheDocument();
  expect(
    screen.queryByText('No chats have been captured for this account.'),
  ).not.toBeInTheDocument();
});

test('preferred chat rows have no arbitrary client cap and retain the exact final source selection', async () => {
  const items = Array.from({ length: 201 }, (_, index) =>
    chat(`source-${index}`, `Source row ${index}`),
  );
  jest.spyOn(axios, 'get').mockResolvedValue({ data: page(items) });
  const select = jest.fn();
  mount('personal/a', select);
  const finalRow = await screen.findByRole('button', { name: /Source row 200/ });
  expect(screen.getAllByRole('listitem')).toHaveLength(items.length);
  fireEvent.click(finalRow);
  expect(select).toHaveBeenCalledWith(items[200]);
});

test('retired search requests are aborted and their late source results cannot replace the current query', async () => {
  let finishRetired: (response: { data: WhatsAppPage<WhatsAppPreferredChat> }) => void = () => {
    throw new Error('TEST_RETIRED_REQUEST_NOT_STARTED');
  };
  const get = jest.spyOn(axios, 'get').mockResolvedValueOnce({ data: page([]) });
  get.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishRetired = resolve;
      }),
  );
  const select = jest.fn();
  mount('personal/a', select);
  await screen.findByText('No chats have been captured for this account.');
  fireEvent.change(searchInput(), { target: { value: 'retired' } });
  await tick();
  expect(get).toHaveBeenCalledTimes(2);
  const retiredSignal = get.mock.calls[1][1]?.signal;
  expect(retiredSignal?.aborted).toBe(false);
  get.mockResolvedValue({ data: page([chat('current', 'Current source')]) });
  fireEvent.change(searchInput(), { target: { value: 'current' } });
  expect(retiredSignal?.aborted).toBe(true);
  await tick();
  await screen.findByRole('button', { name: /Current source/ });
  await act(async () => {
    finishRetired({ data: page([chat('retired', 'Retired private source')]) });
  });
  await tick(0);
  expect(screen.queryByRole('button', { name: /Retired private source/ })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Current source/ })).toBeInTheDocument();
  expect(get.mock.calls.map(([url]) => url)).toEqual([
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats/preferred',
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats/preferred?search=retired',
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats/preferred?search=current',
  ]);
  expect(select).not.toHaveBeenCalled();
});
