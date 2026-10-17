import { webcrypto } from 'node:crypto';
import axios from 'axios';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { beginLeafSession, lockActiveLeafSession } from './session';
import { useWhatsAppMessageSearch } from './whatsappSearch';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const clients = new Set<QueryClient>();
const message = {
  id: 'source-1',
  chatId: 'room/a@g.us',
  timestamp: '2026-10-07T01:00:00Z',
  fromMe: false,
  text: '報價',
  media: { type: 'document', filename: 'quotation.pdf' },
};
const page = { items: [message], nextCursor: 'next/page' };
function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  return {
    client,
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  };
}
beforeEach(() => beginLeafSession('user-A'));
afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
});

test('encodes literal search and scoped filters; pages only after an explicit action', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: page })
    .mockResolvedValueOnce({ data: { items: [], nextCursor: null } });
  const { wrapper } = setup();
  const { result } = renderHook(
    () =>
      useWhatsAppMessageSearch(
        'user-A',
        'personal/a',
        message.chatId,
        { search: '報價_% &', type: 'document', after: '2026-10-01T00:00:00Z' },
        true,
      ),
    { wrapper },
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data?.pages[0].items).toEqual([message]);
  expect(get).toHaveBeenCalledTimes(1);
  const url = new URL(String(get.mock.calls[0][0]), 'https://local.test');
  expect(url.pathname).toBe(
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats/room%2Fa%40g.us/messages',
  );
  expect(url.searchParams.get('search')).toBe('報價_% &');
  expect(url.searchParams.get('type')).toBe('document');
  expect(url.searchParams.get('after')).toBe('2026-10-01T00:00:00Z');
  await act(async () => {
    await result.current.fetchNextPage();
  });
  expect(get).toHaveBeenCalledTimes(2);
  expect(
    new URL(String(get.mock.calls[1][0]), 'https://local.test').searchParams.get('cursor'),
  ).toBe('next/page');
});

test.each([
  { items: [{ ...message, chatId: 'other@g.us' }], nextCursor: null },
  { items: [message, message], nextCursor: null },
  { items: [{ ...message, timestamp: 'yesterday' }], nextCursor: null },
  { items: [message], nextCursor: '' },
  { items: [message], nextCursor: null, extra: 'hidden' },
])('rejects malformed or cross-chat source results %#', async (data) => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data });
  const { wrapper } = setup();
  const { result } = renderHook(
    () => useWhatsAppMessageSearch('user-A', 'personal/a', message.chatId, {}, true),
    { wrapper },
  );
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
});

test('rejects a repeated cursor in a multi-page cycle', async () => {
  jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: { items: [message], nextCursor: 'cursor-a' } })
    .mockResolvedValueOnce({ data: { items: [], nextCursor: 'cursor-b' } })
    .mockResolvedValueOnce({ data: { items: [], nextCursor: 'cursor-a' } });
  const { wrapper } = setup();
  const { result } = renderHook(
    () => useWhatsAppMessageSearch('user-A', 'personal', message.chatId, {}, true),
    { wrapper },
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  await act(async () => {
    await result.current.fetchNextPage();
  });
  await act(async () => {
    await result.current.fetchNextPage();
  });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.error?.message).toBe('WHATSAPP_SEARCH_PAGE_INVALID');
  expect(result.current.data).toBeUndefined();
});

test('full refetch resets cursor tracking after a later-page failure', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: { items: [message], nextCursor: 'cursor-a' } })
    .mockResolvedValueOnce({ data: { items: [], nextCursor: 'cursor-b' } })
    .mockRejectedValueOnce(new Error('WHATSAPP_SOURCE_UNAVAILABLE'))
    .mockResolvedValueOnce({ data: { items: [message], nextCursor: 'cursor-a' } })
    .mockResolvedValueOnce({ data: { items: [], nextCursor: 'cursor-b' } });
  const { wrapper } = setup();
  const { result } = renderHook(
    () => useWhatsAppMessageSearch('user-A', 'personal', message.chatId, {}, true),
    { wrapper },
  );

  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  await act(async () => {
    await result.current.fetchNextPage();
  });
  await act(async () => {
    await result.current.fetchNextPage();
  });
  await waitFor(() => expect(result.current.isError).toBe(true));

  await act(async () => {
    await result.current.refetch();
  });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(get).toHaveBeenCalledTimes(5);
  expect(
    new URL(String(get.mock.calls[4][0]), 'https://local.test').searchParams.get('cursor'),
  ).toBe('cursor-a');
});

test('a retained refetch handler cannot reset the active query cursor cycle', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: { items: [message], nextCursor: null } })
    .mockResolvedValueOnce({ data: { items: [message], nextCursor: 'cursor-a' } })
    .mockResolvedValueOnce({ data: { items: [], nextCursor: 'cursor-b' } })
    .mockResolvedValueOnce({ data: { items: [], nextCursor: 'cursor-c' } })
    .mockResolvedValueOnce({ data: { items: [], nextCursor: 'cursor-a' } });
  const { wrapper } = setup();
  const { result, rerender } = renderHook(
    ({ search }) =>
      useWhatsAppMessageSearch('user-A', 'personal', message.chatId, { search }, true),
    { wrapper, initialProps: { search: 'old' } },
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  const staleRefetch = result.current.refetch;

  rerender({ search: 'active' });
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  await act(async () => {
    await result.current.fetchNextPage();
    await result.current.fetchNextPage();
  });

  expect(() => staleRefetch()).toThrow('WHATSAPP_READ_RETIRED');
  await act(async () => {
    await result.current.fetchNextPage();
  });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.error?.message).toBe('WHATSAPP_SEARCH_PAGE_INVALID');
  expect(get).toHaveBeenCalledTimes(5);
});

test('filter change, close, logout and retained handlers cannot leak retired reads', async () => {
  const pending: Array<(value: { data: typeof page }) => void> = [];
  const get = jest
    .spyOn(axios, 'get')
    .mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
  const { wrapper, client } = setup();
  const { result, rerender } = renderHook(
    ({ search, open, account }) =>
      useWhatsAppMessageSearch('user-A', account, message.chatId, { search }, open),
    { wrapper, initialProps: { search: 'first', open: true, account: 'first' } },
  );
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
  const retiredMore = result.current.fetchNextPage;
  const signal = get.mock.calls[0][1]?.signal;
  rerender({ search: 'second', open: true, account: 'second' });
  expect(signal?.aborted).toBe(true);
  expect(() => retiredMore()).toThrow('WHATSAPP_READ_RETIRED');
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  rerender({ search: 'second', open: false, account: 'second' });
  expect(get.mock.calls[1][1]?.signal?.aborted).toBe(true);
  expect(result.current.data).toBeUndefined();
  rerender({ search: 'second', open: true, account: 'second' });
  await waitFor(() => expect(get).toHaveBeenCalledTimes(3));
  act(() => lockActiveLeafSession());
  expect(result.current.data).toBeUndefined();
  await act(async () => {
    for (const resolve of pending) resolve({ data: page });
  });
  expect(
    client
      .getQueryCache()
      .getAll()
      .some((query) => query.state.data !== undefined),
  ).toBe(false);
});

test('disabled dialog performs no read and errors are not presented as empty success', async () => {
  const get = jest.spyOn(axios, 'get').mockRejectedValue(new Error('WHATSAPP_SOURCE_UNAVAILABLE'));
  const { wrapper } = setup();
  const { result, rerender } = renderHook(
    ({ open }) => useWhatsAppMessageSearch('user-A', 'account', message.chatId, {}, open),
    { wrapper, initialProps: { open: false } },
  );
  expect(get).not.toHaveBeenCalled();
  rerender({ open: true });
  await waitFor(() => expect(result.current.error?.message).toBe('WHATSAPP_SOURCE_UNAVAILABLE'));
  expect(result.current.data).toBeUndefined();
  expect(get).toHaveBeenCalledTimes(1);
});

test('retained result and paging handlers are retired on unmount', async () => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data: page });
  const { wrapper } = setup();
  const { result, unmount } = renderHook(
    () => useWhatsAppMessageSearch('user-A', 'personal', message.chatId, {}, true),
    { wrapper },
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  const assertCurrent = result.current.assertCurrent;
  const more = result.current.fetchNextPage;
  unmount();
  expect(() => assertCurrent()).toThrow('WHATSAPP_READ_RETIRED');
  expect(() => more()).toThrow('WHATSAPP_READ_RETIRED');
});
