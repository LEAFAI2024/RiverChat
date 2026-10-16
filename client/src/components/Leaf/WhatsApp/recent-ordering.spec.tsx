import { webcrypto } from 'node:crypto';
import axios from 'axios';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { WhatsAppChat, WhatsAppPage } from 'librechat-data-provider';
import { useWhatsAppChats, useWhatsAppSync } from '~/data-provider/Leaf/whatsapp';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const base = '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats';
const clients = new Set<QueryClient>();
const chat = (id: string, hour: number, title = id): WhatsAppChat => ({
  id,
  title,
  lastMessageAt: new Date(Date.UTC(2026, 9, 6, hour)).toISOString(),
  mode: null,
});
const page = (
  items: WhatsAppChat[],
  nextCursor: string | null = null,
): WhatsAppPage<WhatsAppChat> => ({ items, nextCursor });
const ids = (data?: { pages: WhatsAppPage<WhatsAppChat>[] }) =>
  data?.pages.flatMap((part) => part.items.map((item) => item.id));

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
  let complete!: (response: { data: WhatsAppPage<WhatsAppChat> }) => void;
  const promise = new Promise<{ data: WhatsAppPage<WhatsAppChat> }>((resolve) => {
    complete = resolve;
  });
  return { promise, resolve: (data: WhatsAppPage<WhatsAppChat>) => complete({ data }) };
}

async function tick(ms = 3000) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  beginLeafSession('user-A');
  jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    throw new Error(`UNEXPECTED_TEST_GET:${url}`);
  });
  jest.spyOn(axios, 'post').mockImplementation(async (url) => {
    throw new Error(`UNEXPECTED_TEST_POST:${url}`);
  });
});
afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test.each(['poll', 'sync'] as const)(
  '%s puts updated existing and newly captured chats first across all loaded pages using fresh sequential cursors',
  async (trigger) => {
    const head = deferred();
    const middle = deferred();
    const get = jest
      .spyOn(axios, 'get')
      .mockResolvedValueOnce({
        data: page([chat('previous-head', 9), chat('reconciled-away', 8)], 'old-middle'),
      })
      .mockResolvedValueOnce({ data: page([chat('existing', 7), chat('older', 6)], 'old-tail') })
      .mockResolvedValueOnce({ data: page([chat('oldest', 5)], 'old-end') })
      .mockImplementationOnce(() => head.promise)
      .mockImplementationOnce(() => middle.promise)
      .mockResolvedValueOnce({ data: page([chat('older', 6), chat('oldest', 5)], 'new-end') });
    const syncResponse = {
      source: 'local_wacli_store',
      captured: 2,
      reconciled: 1,
      sourceCursor: 4,
    };
    const post = jest.spyOn(axios, 'post').mockResolvedValueOnce({ data: syncResponse });
    const { client, wrapper } = setup();
    const { result } = renderHook(
      () => ({
        chats: useWhatsAppChats('user-A', 'personal/a', trigger === 'poll', 'Group'),
        sync: useWhatsAppSync('user-A', 'personal/a'),
      }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.chats.hasNextPage).toBe(true));
    await act(async () => {
      await result.current.chats.fetchNextPage();
    });
    await waitFor(() => expect(result.current.chats.data?.pages).toHaveLength(2));
    await act(async () => {
      await result.current.chats.fetchNextPage();
    });
    await waitFor(() => expect(result.current.chats.data?.pages).toHaveLength(3));
    let sync: ReturnType<typeof result.current.sync.mutateAsync> | undefined;
    if (trigger === 'poll') await tick();
    else
      act(() => {
        sync = result.current.sync.mutateAsync();
      });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(4));
    expect(result.current.chats.isFetching).toBe(true);
    expect(ids(result.current.chats.data)).toEqual([
      'previous-head',
      'reconciled-away',
      'existing',
      'older',
      'oldest',
    ]);
    await act(async () => {
      head.resolve(
        page(
          [chat('existing', 12, 'Zulu Group'), chat('new-chat', 11, 'Alpha Group')],
          'new/+middle',
        ),
      );
    });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(5));
    expect(get.mock.calls[4][0]).toBe(`${base}?cursor=new%2F%2Bmiddle&search=Group`);
    await act(async () => {
      middle.resolve(page([chat('previous-head', 9)], 'new/+tail'));
      if (sync) await sync;
    });
    await waitFor(() =>
      expect(ids(result.current.chats.data)).toEqual([
        'existing',
        'new-chat',
        'previous-head',
        'older',
        'oldest',
      ]),
    );
    expect(
      result.current.chats.data?.pages.flatMap((part) =>
        part.items.map((item) => item.lastMessageAt),
      ),
    ).toEqual([12, 11, 9, 6, 5].map((hour) => chat('timestamp', hour).lastMessageAt));
    expect(result.current.chats.data?.pageParams).toEqual([undefined, 'new/+middle', 'new/+tail']);
    expect(get.mock.calls.map(([url]) => url)).toEqual([
      `${base}?search=Group`,
      `${base}?cursor=old-middle&search=Group`,
      `${base}?cursor=old-tail&search=Group`,
      `${base}?search=Group`,
      `${base}?cursor=new%2F%2Bmiddle&search=Group`,
      `${base}?cursor=new%2F%2Btail&search=Group`,
    ]);
    const cached = client.getQueryCache().findAll(['leaf-whatsapp', 'user-A']);
    expect(cached).toHaveLength(1);
    expect(cached[0].state.data).toEqual(result.current.chats.data);
    expect(JSON.stringify(cached[0].state.data)).not.toContain('reconciled-away');
    expect(get).toHaveBeenCalledTimes(6);
    if (trigger === 'sync') {
      expect(post).toHaveBeenCalledWith(
        '/api/auth/leaf/whatsapp/accounts/personal%2Fa/sync',
        '{}',
        expect.any(Object),
      );
      expect(result.current.sync.data).toEqual(syncResponse);
      expect(result.current.sync.isSuccess).toBe(true);
    } else expect(post).not.toHaveBeenCalled();
  },
);

test('Sync reconciliation removes missing cached head rows and moves a chat down when its newest message was removed', async () => {
  const refreshedHead = page([chat('kept', 10), chat('middle', 9)], 'fresh-tail');
  const refreshedTail = page(
    [chat('demoted', 4, 'Reconciled title'), chat('older', 3)],
    'fresh-end',
  );
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({
      data: page(
        [chat('demoted', 12, 'Obsolete title'), chat('deleted-head', 11), chat('kept', 10)],
        'old-tail',
      ),
    })
    .mockResolvedValueOnce({ data: page([chat('middle', 9), chat('older', 3)], 'old-end') })
    .mockResolvedValueOnce({ data: refreshedHead })
    .mockResolvedValueOnce({ data: refreshedTail })
    .mockResolvedValueOnce({ data: refreshedHead })
    .mockResolvedValueOnce({ data: refreshedTail });
  jest.spyOn(axios, 'post').mockResolvedValueOnce({
    data: { source: 'local_wacli_store', captured: 0, reconciled: 2, sourceCursor: 5 },
  });
  const { client, wrapper } = setup();
  const { result } = renderHook(
    () => ({
      chats: useWhatsAppChats('user-A', 'personal/a', true),
      sync: useWhatsAppSync('user-A', 'personal/a'),
    }),
    { wrapper },
  );
  await waitFor(() => expect(result.current.chats.hasNextPage).toBe(true));
  await act(async () => {
    await result.current.chats.fetchNextPage();
  });
  await waitFor(() => expect(result.current.chats.data?.pages).toHaveLength(2));
  await act(async () => {
    await result.current.sync.mutateAsync();
  });
  await waitFor(() =>
    expect(result.current.chats.data?.pages).toEqual([refreshedHead, refreshedTail]),
  );
  expect(ids(result.current.chats.data)).toEqual(['kept', 'middle', 'demoted', 'older']);
  expect(result.current.chats.data?.pageParams).toEqual([undefined, 'fresh-tail']);
  expect(
    JSON.stringify(
      client
        .getQueryCache()
        .getAll()
        .map((query) => query.state.data),
    ),
  ).not.toMatch(/deleted-head|Obsolete title/);
  await tick();
  expect(result.current.chats.data?.pages).toEqual([refreshedHead, refreshedTail]);
  expect(get.mock.calls.map(([url]) => url)).toEqual([
    base,
    `${base}?cursor=old-tail`,
    base,
    `${base}?cursor=fresh-tail`,
    base,
    `${base}?cursor=fresh-tail`,
  ]);
});

test.each([{ remaining: [] }, { remaining: [chat('kept', 9)] }])(
  'complete Sync snapshot drops obsolete loaded pages and cannot resurrect their rows on a later partial head %#',
  async ({ remaining }) => {
    const snapshot = page(remaining);
    const get = jest
      .spyOn(axios, 'get')
      .mockResolvedValueOnce({
        data: page([chat('deleted-head', 10), chat('kept', 9)], 'old-tail'),
      })
      .mockResolvedValueOnce({ data: page([chat('deleted-tail', 8)], 'old-end') })
      .mockResolvedValueOnce({ data: snapshot })
      .mockResolvedValueOnce({ data: page([chat('new-head', 12)], 'new-tail') });
    jest.spyOn(axios, 'post').mockResolvedValueOnce({
      data: { source: 'local_wacli_store', captured: 0, reconciled: 2, sourceCursor: 6 },
    });
    const { client, wrapper } = setup();
    const { result } = renderHook(
      () => ({
        chats: useWhatsAppChats('user-A', 'personal/a', true),
        sync: useWhatsAppSync('user-A', 'personal/a'),
      }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.chats.hasNextPage).toBe(true));
    await act(async () => {
      await result.current.chats.fetchNextPage();
    });
    await waitFor(() => expect(result.current.chats.data?.pages).toHaveLength(2));
    await act(async () => {
      await result.current.sync.mutateAsync();
    });
    await waitFor(() => expect(result.current.chats.data?.pages).toEqual([snapshot]));
    expect(result.current.chats.data?.pageParams).toEqual([undefined]);
    expect(result.current.chats.hasNextPage).toBe(false);
    await tick();
    expect(result.current.chats.data?.pages).toEqual([page([chat('new-head', 12)], 'new-tail')]);
    expect(result.current.chats.hasNextPage).toBe(true);
    expect(
      JSON.stringify(
        client
          .getQueryCache()
          .getAll()
          .map((query) => query.state.data),
      ),
    ).not.toContain('deleted-');
    expect(get.mock.calls.map(([url]) => url)).toEqual([
      base,
      `${base}?cursor=old-tail`,
      base,
      base,
    ]);
  },
);

test('failed sequential refresh reports the tail error, keeps the previous complete snapshot and stops polling', async () => {
  const oldHead = page([chat('head', 9)], 'old-tail');
  const oldTail = page([chat('tail', 8)], 'old-end');
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: oldHead })
    .mockResolvedValueOnce({ data: oldTail })
    .mockResolvedValueOnce({ data: page([chat('newest', 12)], 'fresh-tail') })
    .mockRejectedValueOnce(new Error('RECENT_TAIL_REFRESH_FAILED'));
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppChats('user-A', 'personal/a', true), { wrapper });
  await waitFor(() => expect(result.current.hasNextPage).toBe(true));
  await act(async () => {
    await result.current.fetchNextPage();
  });
  await waitFor(() => expect(result.current.data?.pages).toHaveLength(2));
  await tick();
  await waitFor(() => expect(result.current.error?.message).toBe('RECENT_TAIL_REFRESH_FAILED'));
  expect(result.current.isError).toBe(true);
  expect(result.current.data?.pages).toEqual([oldHead, oldTail]);
  expect(result.current.data?.pageParams).toEqual([undefined, 'old-tail']);
  expect(get.mock.calls[3][0]).toBe(`${base}?cursor=fresh-tail`);
  await tick(9000);
  expect(get).toHaveBeenCalledTimes(4);
});
