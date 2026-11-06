import { StrictMode } from 'react';
import { webcrypto } from 'node:crypto';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { WhatsAppChatPreferences } from '../../../../packages/data-provider/src/whatsapp';
import { beginLeafSession, captureLeafSession, lockActiveLeafSession } from './session';
import {
  compareReadPositions,
  useWhatsAppPreferences,
  useWhatsAppPreferredChats,
} from './whatsappPreferences';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const clients = new Set<QueryClient>();
const at = '2026-10-07T10:00:00.123456Z';
const prefs: WhatsAppChatPreferences = {
  chatId: 'chat/a',
  pinned: false,
  dailySummaryEnabled: false,
  readPosition: null,
  unreadCount: 8,
  unreadScope: 'captured_history',
};
const chat = (id = prefs.chatId) => ({
  id,
  title: 'Synthetic chat',
  lastMessageAt: at,
  mode: null,
  preferences: { ...prefs, chatId: id },
});
const page = { items: [chat()], nextCursor: null };
test.each([
  [
    { messageId: 'a', timestamp: at },
    { messageId: 'a', timestamp: '2026-10-07T18:00:00.123456+08:00' },
    0,
  ],
  [
    { messageId: 'a', timestamp: '2026-10-07T10:00:00.123457Z' },
    { messageId: 'z', timestamp: at },
    1,
  ],
  [{ messageId: 'a', timestamp: at }, { messageId: 'z', timestamp: at }, -1],
  [{ messageId: '\uE000', timestamp: at }, { messageId: '😀', timestamp: at }, -1],
])(
  'exports one exact position comparator for Conversation integration %#',
  (left, right, expected) => {
    if (typeof left === 'number' || typeof right === 'number' || typeof expected !== 'number')
      throw new Error('COMPARATOR_TEST_INVALID_CASE');
    expect(Math.sign(compareReadPositions(left, right))).toBe(expected);
  },
);
function setup(strict = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  const wrapper = ({ children }: { children: ReactNode }) => {
    const content = <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    return strict ? <StrictMode>{content}</StrictMode> : content;
  };
  return { client, wrapper };
}
beforeEach(() => beginLeafSession('user-A'));
afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
});

test('pin and exact viewed position preserve microseconds, encode identifiers and invalidate only scoped list/preferences', async () => {
  const patch = jest
    .spyOn(axios, 'patch')
    .mockResolvedValueOnce({ data: { ...prefs, pinned: true } })
    .mockResolvedValueOnce({
      data: {
        ...prefs,
        pinned: true,
        readPosition: { messageId: 'viewed/a', timestamp: at },
        unreadCount: 1,
      },
    })
    .mockResolvedValueOnce({
      data: {
        ...prefs,
        pinned: true,
        dailySummaryEnabled: true,
        readPosition: { messageId: 'viewed/a', timestamp: at },
        unreadCount: 1,
      },
    });
  const { client, wrapper } = setup(true);
  const { result } = renderHook(() => useWhatsAppPreferences('user-A', 'account/a', prefs.chatId), {
    wrapper,
  });
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  const generation = captureLeafSession('user-A').generation;
  const scopedKey = ['leaf-whatsapp', 'user-A', generation, 'account/a', 'chats'];
  const otherKey = ['leaf-whatsapp', 'different', generation, 'account/a', 'chats'];
  const messagesKey = ['leaf-whatsapp', 'user-A', generation, 'account/a', 'messages'];
  for (const key of [scopedKey, otherKey, messagesKey]) client.setQueryData(key, page);
  act(() => result.current.setPinned(true));
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  await act(async () => {
    await result.current.markReadAsync({ messageId: 'viewed/a', timestamp: at });
  });
  await act(async () => {
    await result.current.mutateAsync({ dailySummaryEnabled: true });
  });
  expect(patch.mock.calls.map(([url, body]) => [url, JSON.parse(body as string)])).toEqual([
    ['/api/auth/leaf/whatsapp/accounts/account%2Fa/chats/chat%2Fa/preferences', { pinned: true }],
    [
      '/api/auth/leaf/whatsapp/accounts/account%2Fa/chats/chat%2Fa/preferences',
      { readPosition: { messageId: 'viewed/a', timestamp: at } },
    ],
    [
      '/api/auth/leaf/whatsapp/accounts/account%2Fa/chats/chat%2Fa/preferences',
      { dailySummaryEnabled: true },
    ],
  ]);
  expect(invalidate).toHaveBeenCalledTimes(3);
  expect(client.getQueryState(scopedKey)?.isInvalidated).toBe(true);
  expect(client.getQueryState(otherKey)?.isInvalidated).toBe(false);
  expect(client.getQueryState(messagesKey)?.isInvalidated).toBe(false);
  await waitFor(() => expect(result.current.data?.unreadCount).toBe(1));
});

test.each([
  { ...prefs, pinned: undefined },
  { ...prefs, chatId: 'wrong' },
  { ...prefs, unreadCount: -1 },
  { ...prefs, unreadCount: 1.5 },
  { ...prefs, unreadScope: 'phone' },
  { ...prefs, pinned: false },
])('mutation rejects missing/mismatched responses instead of claiming success %#', async (data) => {
  jest.spyOn(axios, 'patch').mockResolvedValue({ data });
  const { client, wrapper } = setup();
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  const { result } = renderHook(() => useWhatsAppPreferences('user-A', 'account', prefs.chatId), {
    wrapper,
  });
  act(() => result.current.setPinned(true));
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.isSuccess).toBe(false);
  expect(result.current.data).toBeUndefined();
  expect(invalidate).not.toHaveBeenCalled();
});

test('bad viewed input does not reach provider; read response with no position cannot succeed', async () => {
  const patch = jest.spyOn(axios, 'patch').mockResolvedValue({ data: prefs });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppPreferences('user-A', 'account', prefs.chatId), {
    wrapper,
  });
  await act(async () => {
    await expect(result.current.markReadAsync({ messageId: '', timestamp: at })).rejects.toThrow();
  });
  expect(patch).not.toHaveBeenCalled();
  await act(async () => {
    await expect(result.current.markReadAsync({ messageId: 'm', timestamp: at })).rejects.toThrow(
      'WHATSAPP_PREFERENCES_INVALID',
    );
  });
  expect(result.current.data).toBeUndefined();
});

test.each([
  { messageId: 'viewed/a', timestamp: '2026-10-07T10:00:00.123455Z' },
  { messageId: 'viewed/0', timestamp: at },
])('rejects a regressed read position response %#', async (readPosition) => {
  jest.spyOn(axios, 'patch').mockResolvedValue({ data: { ...prefs, readPosition } });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppPreferences('user-A', 'account', prefs.chatId), {
    wrapper,
  });
  await act(async () => {
    await expect(
      result.current.markReadAsync({ messageId: 'viewed/a', timestamp: at }),
    ).rejects.toThrow('WHATSAPP_PREFERENCES_INVALID');
  });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
});

test('accepts equivalent timezone position and newer database C-order ID; keeps markRead callbacks stable', async () => {
  const patch = jest.spyOn(axios, 'patch').mockResolvedValue({
    data: { ...prefs, readPosition: { messageId: '😀', timestamp: at }, unreadCount: 0 },
  });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppPreferences('user-A', 'account', prefs.chatId), {
    wrapper,
  });
  const before = result.current.markRead;
  const beforeAsync = result.current.markReadAsync;
  await act(async () => {
    await result.current.markReadAsync({
      messageId: '\uE000',
      timestamp: '2026-10-07T18:00:00.123456+08:00',
    });
  });
  await waitFor(() => expect(result.current.data?.unreadCount).toBe(0));
  expect(result.current.markRead).toBe(before);
  expect(result.current.markReadAsync).toBe(beforeAsync);
  expect(patch).toHaveBeenCalledTimes(1);
});

test.each(['account', 'chat', 'user'] as const)(
  'hides late provider error after %s change',
  async (retirement) => {
    let fail: (reason: Error) => void = () => {
      throw new Error('NOT_STARTED');
    };
    const patch = jest.spyOn(axios, 'patch').mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
    );
    const { client, wrapper } = setup();
    const { result, rerender } = renderHook(
      ({ userId, accountId, chatId }) => useWhatsAppPreferences(userId, accountId, chatId),
      {
        wrapper,
        initialProps: { userId: 'user-A', accountId: 'account', chatId: prefs.chatId },
      },
    );
    act(() => result.current.setPinned(true));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    if (retirement === 'user') act(() => beginLeafSession('user-B'));
    rerender({
      userId: retirement === 'user' ? 'user-B' : 'user-A',
      accountId: retirement === 'account' ? 'second' : 'account',
      chatId: retirement === 'chat' ? 'second' : prefs.chatId,
    });
    await act(async () => {
      fail(new Error('OLD_PRIVATE_PROVIDER_ERROR'));
    });
    await waitFor(() =>
      expect(
        client
          .getMutationCache()
          .getAll()
          .some((entry) => entry.state.status === 'error'),
      ).toBe(true),
    );
    expect(result.current.error).toBeNull();
    expect(result.current.isError).toBe(false);
    expect(result.current.status).toBe('idle');
    expect(result.current.data).toBeUndefined();
  },
);

test('provider errors remain errors without cache invalidation or optimistic pin', async () => {
  jest.spyOn(axios, 'patch').mockRejectedValue(new Error('SYNTHETIC_PROVIDER_DOWN'));
  const { client, wrapper } = setup();
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  const { result } = renderHook(() => useWhatsAppPreferences('user-A', 'account', prefs.chatId), {
    wrapper,
  });
  act(() => result.current.setPinned(true));
  await waitFor(() => expect(result.current.error?.message).toBe('SYNTHETIC_PROVIDER_DOWN'));
  expect(result.current.isSuccess).toBe(false);
  expect(invalidate).not.toHaveBeenCalled();
});

test.each(['account', 'chat', 'user', 'logout', 'unmount'] as const)(
  'retires late preference completion after %s without invalidating the new scope',
  async (retirement) => {
    let complete: (response: { data: WhatsAppChatPreferences }) => void = () => {
      throw new Error('NOT_STARTED');
    };
    const patch = jest.spyOn(axios, 'patch').mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const { client, wrapper } = setup();
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    const { result, rerender, unmount } = renderHook(
      ({ userId, account, chatId }) => useWhatsAppPreferences(userId, account, chatId),
      {
        wrapper,
        initialProps: { userId: 'user-A', account: 'first', chatId: prefs.chatId },
      },
    );
    act(() => result.current.setPinned(true));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    if (retirement === 'unmount') unmount();
    else if (retirement === 'logout') act(() => lockActiveLeafSession());
    else if (retirement === 'user') {
      act(() => beginLeafSession('user-B'));
      rerender({ userId: 'user-B', account: 'first', chatId: prefs.chatId });
    } else
      rerender({
        userId: 'user-A',
        account: retirement === 'account' ? 'second' : 'first',
        chatId: retirement === 'chat' ? 'second-chat' : prefs.chatId,
      });
    await act(async () => {
      complete({ data: { ...prefs, pinned: true } });
    });
    await waitFor(() =>
      expect(
        client
          .getMutationCache()
          .getAll()
          .every((entry) => entry.state.status !== 'loading'),
      ).toBe(true),
    );
    expect(invalidate).not.toHaveBeenCalled();
    expect(result.current.data).toBeUndefined();
    expect(result.current.error).toBeNull();
    expect(result.current.isSuccess).toBe(false);
    expect(
      client
        .getMutationCache()
        .getAll()
        .some((mutation) => mutation.state.status === 'success'),
    ).toBe(false);
  },
);

test('server unread/kind/search/sort params traverse pages; switching unread resets cursor and hides old rows', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: { ...page, nextCursor: 'cursor/a' } })
    .mockResolvedValueOnce({ data: { items: [chat('second')], nextCursor: null } })
    .mockResolvedValue({ data: page });
  const { wrapper } = setup();
  const { result, rerender } = renderHook(
    ({ unread }) =>
      useWhatsAppPreferredChats(
        'user-A',
        'account/a',
        false,
        'needle &',
        'group',
        'oldest',
        unread,
      ),
    {
      wrapper,
      initialProps: { unread: true },
    },
  );
  await waitFor(() => expect(result.current.hasNextPage).toBe(true));
  await act(async () => {
    await result.current.fetchNextPage();
  });
  await waitFor(() =>
    expect(
      result.current.data?.pages.flatMap((entry) => entry.items).map((entry) => entry.id),
    ).toEqual(['chat/a', 'second']),
  );
  rerender({ unread: false });
  await waitFor(() => expect(result.current.data?.pageParams).toEqual([undefined]));
  const queries = get.mock.calls.map(
    ([url]) => new URL(url as string, 'http://synthetic.invalid').searchParams,
  );
  expect(queries[0].get('unread')).toBe('true');
  expect(queries[0].get('search')).toBe('needle &');
  expect(queries[0].get('kind')).toBe('group');
  expect(queries[0].get('sort')).toBe('oldest');
  expect(queries[1].get('cursor')).toBe('cursor/a');
  expect(queries[1].get('unread')).toBe('true');
  expect(queries[2].has('cursor')).toBe(false);
  expect(queries[2].has('unread')).toBe(false);
});

test.each([
  { items: [{ ...chat(), preferences: undefined }], nextCursor: null },
  { items: [{ ...chat(), preferences: { ...prefs, chatId: 'other' } }], nextCursor: null },
  { items: [{ ...chat(), preferences: { ...prefs, unreadCount: undefined } }], nextCursor: null },
])('list rejects unknown/missing required preference metadata %#', async (data) => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppPreferredChats('user-A', 'account'), { wrapper });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
});

test('list refetch failure hides prior rows and can explicitly retry', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: page });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppPreferredChats('user-A', 'account'), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  get.mockRejectedValueOnce(new Error('SYNTHETIC_READ_FAILED'));
  await act(async () => {
    await result.current.refetch();
  });
  await waitFor(() => expect(result.current.error?.message).toBe('SYNTHETIC_READ_FAILED'));
  expect(result.current.data).toBeUndefined();
  await act(async () => {
    await result.current.refetch();
  });
  await waitFor(() => expect(result.current.data?.pages[0]).toEqual(page));
});

test('a transient list refresh preserves validated rows, but an access failure hides them', async () => {
  const config = { headers: new AxiosHeaders() };
  const unavailable = new AxiosError(
    'QC_LIST_UNAVAILABLE',
    AxiosError.ERR_BAD_RESPONSE,
    config,
    undefined,
    {
      status: 503,
      statusText: 'Service unavailable',
      data: null,
      headers: {},
      config,
    },
  );
  const forbidden = new AxiosError(
    'QC_LIST_FORBIDDEN',
    AxiosError.ERR_BAD_REQUEST,
    config,
    undefined,
    {
      status: 403,
      statusText: 'Forbidden',
      data: null,
      headers: {},
      config,
    },
  );
  jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: page })
    .mockRejectedValueOnce(unavailable)
    .mockRejectedValueOnce(forbidden);
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppPreferredChats('user-A', 'account'), { wrapper });
  await waitFor(() => expect(result.current.data?.pages[0]).toEqual(page));

  await act(async () => {
    await result.current.refetch();
  });
  await waitFor(() => expect(result.current.error).toBe(unavailable));
  expect(result.current.data?.pages[0]).toEqual(page);

  await act(async () => {
    await result.current.refetch();
  });
  await waitFor(() => expect(result.current.error).toBe(forbidden));
  expect(result.current.data).toBeUndefined();
});

test('accepts full valid opaque cursor length rather than capping it at message ID length', async () => {
  const cursor = 'a'.repeat(1024);
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: { ...page, nextCursor: cursor } })
    .mockResolvedValue({ data: { items: [chat('tail')], nextCursor: null } });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppPreferredChats('user-A', 'account'), { wrapper });
  await waitFor(() => expect(result.current.hasNextPage).toBe(true));
  await act(async () => {
    await result.current.fetchNextPage();
  });
  await waitFor(() => expect(result.current.data?.pages).toHaveLength(2));
  expect(
    new URL(get.mock.calls[1][0] as string, 'http://synthetic.invalid').searchParams.get('cursor'),
  ).toBe(cursor);
});

test.each(['account', 'user', 'logout', 'unmount'] as const)(
  'list aborts %s and excludes late private rows from renewed cache',
  async (retirement) => {
    let complete: (response: { data: typeof page }) => void = () => {
      throw new Error('NOT_STARTED');
    };
    const get = jest.spyOn(axios, 'get').mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const { client, wrapper } = setup();
    const { result, rerender, unmount } = renderHook(
      ({ userId, account }) => useWhatsAppPreferredChats(userId, account),
      { wrapper, initialProps: { userId: 'user-A', account: 'first' } },
    );
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    const signal = get.mock.calls[0][1]?.signal;
    get.mockResolvedValue({ data: { items: [], nextCursor: null } });
    if (retirement === 'unmount') unmount();
    else if (retirement === 'logout') act(() => lockActiveLeafSession());
    else if (retirement === 'user') {
      act(() => beginLeafSession('user-B'));
      rerender({ userId: 'user-B', account: 'first' });
    } else rerender({ userId: 'user-A', account: 'second' });
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      complete({ data: { ...page, items: [chat('retired-private')] } });
    });
    if (retirement !== 'unmount')
      expect(
        result.current.data?.pages.some((entry) =>
          entry.items.some((item) => item.id === 'retired-private'),
        ) === true,
      ).toBe(false);
    expect(
      JSON.stringify(
        client
          .getQueryCache()
          .getAll()
          .map((query) => query.state.data),
      ),
    ).not.toContain('retired-private');
  },
);
