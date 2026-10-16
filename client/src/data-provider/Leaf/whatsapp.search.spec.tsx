import { webcrypto } from 'node:crypto';
import axios from 'axios';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { WhatsAppChat, WhatsAppPage } from 'librechat-data-provider';
import { beginLeafSession, lockActiveLeafSession } from './session';
import { useWhatsAppChats } from './whatsapp';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const clients = new Set<QueryClient>();
const chat = (id: string): WhatsAppChat => ({
  id,
  lastMessageAt: '2026-10-06T01:00:00Z',
  mode: null,
});
const page = (
  items: WhatsAppChat[],
  nextCursor: string | null = null,
): WhatsAppPage<WhatsAppChat> => ({ items, nextCursor });

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}
function deferred() {
  let complete: (value: { data: WhatsAppPage<WhatsAppChat> }) => void = () => {
    throw new Error('TEST_REQUEST_NOT_STARTED');
  };
  const promise = new Promise<{ data: WhatsAppPage<WhatsAppChat> }>((resolve) => {
    complete = resolve;
  });
  return { promise, resolve: (data: WhatsAppPage<WhatsAppChat>) => complete({ data }) };
}
async function tick(ms = 250) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}
function visibility(value: DocumentVisibilityState) {
  act(() => {
    Object.defineProperty(document, 'visibilityState', { value, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
}
beforeEach(() => {
  jest.useFakeTimers();
  visibility('visible');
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

test('search identity uses trimmed encoded input, retains cursor contract and changes start at the head', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: page([chat('head')], 'old/+==') });
  get.mockResolvedValueOnce({ data: page([chat('tail')]) });
  get.mockResolvedValue({ data: page([chat('new')]) });
  const { client, wrapper } = setup();
  const { result, rerender } = renderHook(
    ({ search }) => useWhatsAppChats('user-A', 'personal/a', false, search),
    { wrapper, initialProps: { search: '  +6012 & group/名  ' } },
  );
  await waitFor(() => expect(result.current.hasNextPage).toBe(true));
  const key = client.getQueryCache().getAll()[0].queryKey;
  expect(key.slice(3)).toEqual(['personal/a', undefined, 'chats', '+6012 & group/名']);
  expect(get.mock.calls[0][0]).toBe(
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats?search=%2B6012%20%26%20group%2F%E5%90%8D',
  );
  rerender({ search: '+6012 & group/名 ' });
  expect(result.current.isSearchPending).toBe(false);
  await act(async () => {
    await result.current.fetchNextPage();
  });
  expect(get.mock.calls[1][0]).toBe(
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats?cursor=old%2F%2B%3D%3D&search=%2B6012%20%26%20group%2F%E5%90%8D',
  );
  rerender({ search: 'other' });
  expect(result.current.data).toBeUndefined();
  expect(result.current.isSearchPending).toBe(true);
  await tick(249);
  expect(get).toHaveBeenCalledTimes(2);
  await tick(1);
  await waitFor(() => expect(result.current.data?.pages[0].items[0].id).toBe('new'));
  expect(result.current.data?.pageParams).toEqual([undefined]);
  expect(get.mock.calls[2][0]).toBe(
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats?search=other',
  );
});

test('editing cancels pending pagination and rejects its late result without leaking across search keys', async () => {
  const pending = deferred();
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: page([chat('first')], 'tail') });
  get.mockImplementationOnce(() => pending.promise);
  get.mockResolvedValue({ data: page([chat('second')]) });
  const { client, wrapper } = setup();
  const { result, rerender } = renderHook(
    ({ search }) => useWhatsAppChats('user-A', 'personal/a', true, search),
    { wrapper, initialProps: { search: 'first' } },
  );
  await waitFor(() => expect(result.current.hasNextPage).toBe(true));
  let pagination: ReturnType<typeof result.current.fetchNextPage>;
  act(() => {
    pagination = result.current.fetchNextPage();
  });
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  const signal = get.mock.calls[1][1]?.signal;
  rerender({ search: 'second' });
  expect(signal?.aborted).toBe(true);
  expect(result.current.data).toBeUndefined();
  await tick();
  await waitFor(() => expect(result.current.data?.pages[0].items[0].id).toBe('second'));
  await act(async () => {
    pending.resolve(page([chat('retired-private')]));
    await pagination;
  });
  expect(result.current.data?.pages.flatMap((part) => part.items.map((item) => item.id))).toEqual([
    'second',
  ]);
  expect(
    JSON.stringify(
      client
        .getQueryCache()
        .getAll()
        .map((query) => query.state.data),
    ),
  ).not.toContain('retired-private');
});

test('filtered live polling refreshes loaded pages with new cursors while visibility gates polling', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: page([chat('head')], 'older') });
  get.mockResolvedValueOnce({ data: page([chat('tail')], 'end') });
  get.mockImplementation(async (url) => {
    if (url === '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats?search=group')
      return { data: page([chat('fresh'), chat('head')], 'shifted') };
    if (url === '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats?cursor=shifted&search=group')
      return { data: page([chat('tail')], 'end') };
    throw new Error(`UNEXPECTED_FILTERED_POLL_REQUEST:${url}`);
  });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppChats('user-A', 'personal/a', true, 'group'), {
    wrapper,
  });
  await waitFor(() => expect(result.current.hasNextPage).toBe(true));
  await act(async () => {
    await result.current.fetchNextPage();
  });
  await tick(3000);
  await waitFor(() => expect(result.current.data?.pages[0].items[0].id).toBe('fresh'));
  expect(result.current.data?.pages.flatMap((part) => part.items.map((item) => item.id))).toEqual([
    'fresh',
    'head',
    'tail',
  ]);
  expect(result.current.data?.pageParams).toEqual([undefined, 'shifted']);
  expect(result.current.data?.pages[1].nextCursor).toBe('end');
  expect(get.mock.calls.slice(2).map(([url]) => url)).toEqual([
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats?search=group',
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats?cursor=shifted&search=group',
  ]);
  expect(get.mock.calls.every(([url]) => url.endsWith('search=group'))).toBe(true);
  const calls = get.mock.calls.length;
  visibility('hidden');
  await tick(9000);
  expect(get).toHaveBeenCalledTimes(calls);
  visibility('visible');
  await tick(3000);
  expect(get).toHaveBeenCalledTimes(calls + 2);
});

test('filtered account switch and session renewal abort retired requests and isolate results', async () => {
  const first = deferred();
  const second = deferred();
  const get = jest.spyOn(axios, 'get').mockImplementationOnce(() => first.promise);
  get.mockImplementationOnce(() => second.promise);
  get.mockResolvedValue({ data: page([chat('fresh-login')]) });
  const { client, wrapper } = setup();
  const { result, rerender } = renderHook(
    ({ account }) => useWhatsAppChats('user-A', account, true, 'private'),
    { wrapper, initialProps: { account: 'personal/a' } },
  );
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
  const firstSignal = get.mock.calls[0][1]?.signal;
  rerender({ account: 'second' });
  expect(firstSignal?.aborted).toBe(true);
  expect(result.current.data).toBeUndefined();
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  const secondSignal = get.mock.calls[1][1]?.signal;
  act(() => {
    lockActiveLeafSession();
  });
  expect(secondSignal?.aborted).toBe(true);
  expect(result.current.data).toBeUndefined();
  act(() => {
    beginLeafSession('user-A');
  });
  await waitFor(() => expect(result.current.data?.pages[0].items[0].id).toBe('fresh-login'));
  await act(async () => {
    first.resolve(page([chat('retired-account')]));
    second.resolve(page([chat('retired-session')]));
  });
  expect(
    JSON.stringify(
      client
        .getQueryCache()
        .getAll()
        .map((query) => query.state.data),
    ),
  ).not.toContain('retired-');
  expect(get.mock.calls[2][0]).toBe('/api/auth/leaf/whatsapp/accounts/second/chats?search=private');
});

test.each([
  new Error('SEARCH_SERVER_FAILED'),
  { items: [chat('valid')], nextCursor: undefined },
  { items: [{ ...chat('invalid'), lastMessageAt: 'invalid' }], nextCursor: null },
])('search failures remain errors and stop live polling %#', async (response) => {
  const get = jest.spyOn(axios, 'get');
  if (response instanceof Error) get.mockRejectedValue(response);
  else get.mockResolvedValue({ data: response });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppChats('user-A', 'personal/a', true, 'group'), {
    wrapper,
  });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  expect(result.current.error?.message).toBe(
    response instanceof Error ? 'SEARCH_SERVER_FAILED' : 'WHATSAPP_PAGE_INVALID',
  );
  await tick(9000);
  expect(get).toHaveBeenCalledTimes(1);
});
