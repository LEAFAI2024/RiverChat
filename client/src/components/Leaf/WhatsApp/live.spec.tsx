import axios from 'axios';
import { webcrypto } from 'node:crypto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { WhatsAppChat, WhatsAppMessage, WhatsAppPage } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import {
  useWhatsAppChats,
  useWhatsAppMessages,
  useWhatsAppTimeline,
} from '~/data-provider/Leaf/whatsapp';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });

const chatId = 'room/a@chat';
const message = (id: string): WhatsAppMessage => ({
  id,
  chatId,
  timestamp: '2026-10-06T01:00:00Z',
  fromMe: false,
  text: `Synthetic ${id}`,
});
const chat = (id: string): WhatsAppChat => ({
  id,
  lastMessageAt: '2026-10-06T01:00:00Z',
  mode: null,
});
const page = <T,>(items: T[], nextCursor: string | null = null): WhatsAppPage<T> => ({
  items,
  nextCursor,
});
const clients = new Set<QueryClient>();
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
async function tick(ms = 3000) {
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
function deferred<T>() {
  let finish: ((value: { data: T }) => void) | undefined;
  const promise = new Promise<{ data: T }>((resolve) => {
    finish = resolve;
  });
  return {
    promise,
    resolve: (data: T) => {
      if (!finish) throw new Error('TEST_REQUEST_NOT_STARTED');
      finish({ data });
    },
  };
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

test('verified live chats/messages refresh every 3s using only captured-data GETs', async () => {
  const get = jest.spyOn(axios, 'get').mockImplementation(async (url) => ({
    data: url.endsWith('/messages') ? page([message('m1')]) : page([chat('c1')]),
  }));
  const post = jest.spyOn(axios, 'post');
  const patch = jest.spyOn(axios, 'patch');
  const { wrapper } = setup();
  const startedAt = Date.now();
  const { result, unmount } = renderHook(
    () => ({
      chats: useWhatsAppChats('user-A', 'personal/a', true),
      messages: useWhatsAppMessages('user-A', 'personal/a', chatId, true),
    }),
    { wrapper },
  );
  await waitFor(() =>
    expect(result.current.messages.isSuccess && result.current.chats.isSuccess).toBe(true),
  );
  expect(get).toHaveBeenCalledTimes(2);
  await tick(2999 - (Date.now() - startedAt));
  expect(get).toHaveBeenCalledTimes(2);
  await tick(1);
  expect(get).toHaveBeenCalledTimes(4);
  await tick();
  expect(get).toHaveBeenCalledTimes(6);
  expect(get.mock.calls.every(([url]) => /\/(chats|messages)$/.test(url))).toBe(true);
  expect(post).not.toHaveBeenCalled();
  expect(patch).not.toHaveBeenCalled();
  unmount();
  await tick(12000);
  expect(get).toHaveBeenCalledTimes(6);
});

test('false preserves archive and manual reads but never polls until connection is verified', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: page([message('m1')]) });
  const { wrapper } = setup();
  const { result, rerender } = renderHook(
    ({ live }) => useWhatsAppMessages('user-A', 'personal/a', chatId, live),
    {
      wrapper,
      initialProps: { live: false },
    },
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  await tick(12000);
  expect(get).toHaveBeenCalledTimes(1);
  expect(result.current.data?.pages[0].items[0].id).toBe('m1');
  await act(async () => {
    await result.current.refetch();
  });
  expect(get).toHaveBeenCalledTimes(2);
  rerender({ live: true });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  const reads = get.mock.calls.length;
  await tick();
  expect(get).toHaveBeenCalledTimes(reads + 1);
  rerender({ live: false });
  expect(result.current.data?.pages[0].items[0].id).toBe('m1');
  await tick(12000);
  expect(get).toHaveBeenCalledTimes(reads + 1);
});

test('omitted live flag preserves historical reads without starting polling', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: page([]) });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppChats('user-A', 'personal/a'), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  await tick(18000);
  expect(get).toHaveBeenCalledTimes(1);
});

test('hidden page pauses polling and visibility resumes only read-only refresh', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: page([chat('c1')]) });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppChats('user-A', 'personal/a', true), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  visibility('hidden');
  await tick(18000);
  expect(get).toHaveBeenCalledTimes(1);
  visibility('visible');
  await tick();
  expect(get).toHaveBeenCalledTimes(2);
});

test.each(['', 'other-user'])('inactive user %s cannot read or poll', async (user) => {
  const get = jest.spyOn(axios, 'get');
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppMessages(user, 'personal/a', chatId, true), {
    wrapper,
  });
  await tick(12000);
  expect(get).not.toHaveBeenCalled();
  expect(result.current.data).toBeUndefined();
});

test('auth lock aborts pending poll, clears data and discards late response across A/B/A', async () => {
  const pending = deferred<WhatsAppPage<WhatsAppMessage>>();
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: page([message('m1')]) })
    .mockImplementationOnce(() => pending.promise);
  const { wrapper, client } = setup();
  const { result } = renderHook(() => useWhatsAppMessages('user-A', 'personal/a', chatId, true), {
    wrapper,
  });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  await tick();
  expect(get).toHaveBeenCalledTimes(2);
  const signal = get.mock.calls[1][1]?.signal;
  act(() => lockActiveLeafSession());
  expect(signal?.aborted).toBe(true);
  expect(result.current.data).toBeUndefined();
  get.mockResolvedValue({ data: page([message('fresh-login')]) });
  act(() => {
    beginLeafSession('user-B');
    beginLeafSession('user-A');
  });
  await waitFor(() => expect(result.current.data?.pages[0].items[0].id).toBe('fresh-login'));
  await act(async () => {
    pending.resolve(page([message('retired-private-result')]));
  });
  expect(result.current.data?.pages[0].items[0].id).toBe('fresh-login');
  expect(
    JSON.stringify(
      client
        .getQueryCache()
        .getAll()
        .map((query) => query.state.data),
    ),
  ).not.toContain('retired-private-result');
});

test('account switch aborts old poll and never displays its late result in selected account', async () => {
  const pending = deferred<WhatsAppPage<WhatsAppMessage>>();
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: page([message('A')]) })
    .mockImplementationOnce(() => pending.promise)
    .mockResolvedValue({ data: page([message('B')]) });
  const { wrapper } = setup();
  const { result, rerender } = renderHook(
    ({ account }) => useWhatsAppMessages('user-A', account, chatId, true),
    {
      wrapper,
      initialProps: { account: 'personal/a' },
    },
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  await tick();
  const signal = get.mock.calls[1][1]?.signal;
  rerender({ account: 'personal-b' });
  expect(result.current.data).toBeUndefined();
  expect(signal?.aborted).toBe(true);
  await waitFor(() => expect(result.current.data?.pages[0].items[0].id).toBe('B'));
  await act(async () => {
    pending.resolve(page([message('retired-A')]));
  });
  await tick();
  expect(result.current.data?.pages[0].items[0].id).toBe('B');
  expect(get.mock.calls.slice(2).every(([url]) => url.includes('/personal-b/'))).toBe(true);
});

test('connection loss retains archive and aborts pending poll without auto looping', async () => {
  const pending = deferred<WhatsAppPage<WhatsAppMessage>>();
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: page([message('archive')]) })
    .mockImplementationOnce(() => pending.promise);
  const { wrapper } = setup();
  const { result, rerender } = renderHook(
    ({ live }) => useWhatsAppMessages('user-A', 'personal/a', chatId, live),
    {
      wrapper,
      initialProps: { live: true },
    },
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  await tick();
  const signal = get.mock.calls[1][1]?.signal;
  rerender({ live: false });
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    pending.resolve(page([message('late-disconnected')]));
  });
  await tick(12000);
  expect(result.current.data?.pages[0].items[0].id).toBe('archive');
  expect(get).toHaveBeenCalledTimes(2);
});

test.each([404, 500])(
  'HTTP %s stops the polling loop, exposes error and supports only explicit recovery',
  async (status) => {
    const failure = Object.assign(new Error(`HTTP_${status}`), { response: { status } });
    const get = jest
      .spyOn(axios, 'get')
      .mockResolvedValueOnce({ data: page([message('m1')]) })
      .mockRejectedValueOnce(failure);
    const { wrapper } = setup();
    const { result } = renderHook(() => useWhatsAppMessages('user-A', 'personal/a', chatId, true), {
      wrapper,
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    await tick();
    await waitFor(() => expect(result.current.error).toBe(failure));
    visibility('hidden');
    visibility('visible');
    await tick(18000);
    expect(get).toHaveBeenCalledTimes(2);
    expect(result.current.isError).toBe(true);
    get.mockResolvedValue({ data: page([message('m2'), message('m1')]) });
    await act(async () => {
      await result.current.refetch();
    });
    await waitFor(() => expect(result.current.error).toBeNull());
    await tick();
    expect(get).toHaveBeenCalledTimes(4);
  },
);

test('burst catch-up bridges fresh pages and refreshes loaded history using the new cursor', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: page([message('m4'), message('m3')], 'older-1') })
    .mockResolvedValueOnce({ data: page([message('m2'), message('m1')], 'older-2') })
    .mockResolvedValueOnce({ data: page([message('m8'), message('m7')], 'burst-1') })
    .mockResolvedValueOnce({ data: page([message('m6'), message('m5')], 'burst-2') })
    .mockResolvedValueOnce({
      data: page([message('m4'), message('m3'), message('m2')], 'shifted-cursor'),
    })
    .mockResolvedValueOnce({ data: page([message('m1')], 'older-2') })
    .mockResolvedValueOnce({ data: page([message('m0')]) });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppMessages('user-A', 'personal/a', chatId, true), {
    wrapper,
  });
  await waitFor(() => expect(result.current.hasNextPage).toBe(true));
  await act(async () => {
    await result.current.fetchNextPage();
  });
  await waitFor(() => expect(result.current.data?.pages).toHaveLength(2));
  await tick();
  expect(get).toHaveBeenCalledTimes(6);
  expect(result.current.data?.pages.flatMap((part) => part.items.map((item) => item.id))).toEqual([
    'm8',
    'm7',
    'm6',
    'm5',
    'm4',
    'm3',
    'm2',
    'm1',
  ]);
  expect(result.current.data?.pageParams).toEqual([undefined, 'shifted-cursor']);
  expect(result.current.data?.pages[1].nextCursor).toBe('older-2');
  await act(async () => {
    await result.current.fetchNextPage();
  });
  expect(get.mock.calls[6][0]).toContain('?cursor=older-2');
  await waitFor(() => expect(result.current.data?.pages).toHaveLength(3));
  expect(result.current.data?.pages.flatMap((part) => part.items.map((item) => item.id))).toEqual([
    'm8',
    'm7',
    'm6',
    'm5',
    'm4',
    'm3',
    'm2',
    'm1',
    'm0',
  ]);
  expect(result.current.hasNextPage).toBe(false);
});

test('updated chat moves to head once while loaded older chats refresh with the new server cursor', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: page([chat('a')], 'older') })
    .mockResolvedValueOnce({ data: page([chat('b'), chat('c')], 'tail') })
    .mockResolvedValueOnce({
      data: page([{ ...chat('b'), title: 'updated' }, chat('a')], 'new-cursor'),
    })
    .mockResolvedValueOnce({ data: page([chat('c')], 'new-tail') });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppChats('user-A', 'personal/a', true), { wrapper });
  await waitFor(() => expect(result.current.hasNextPage).toBe(true));
  await act(async () => {
    await result.current.fetchNextPage();
  });
  await tick();
  expect(result.current.data?.pages.flatMap((part) => part.items.map((item) => item.id))).toEqual([
    'b',
    'a',
    'c',
  ]);
  expect(result.current.data?.pages[0].items[0].title).toBe('updated');
  expect(result.current.data?.pageParams).toEqual([undefined, 'new-cursor']);
  expect(result.current.data?.pages[1].nextCursor).toBe('new-tail');
  expect(get.mock.calls[3][0]).toBe(
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats?cursor=new-cursor',
  );
  expect(get).toHaveBeenCalledTimes(4);
});

test('invalid catch-up cursor fails visibly, stops polling and keeps all loaded records', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: page([message('m1')], 'old') })
    .mockResolvedValueOnce({ data: page([message('m3')], 'repeat') })
    .mockResolvedValueOnce({ data: page([message('m2')], 'repeat') });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppMessages('user-A', 'personal/a', chatId, true), {
    wrapper,
  });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  await tick();
  await waitFor(() => expect(result.current.error?.message).toBe('WHATSAPP_PAGE_INVALID'));
  expect(result.current.data?.pages[0].items.map((item) => item.id)).toEqual(['m1']);
  await tick(18000);
  expect(get).toHaveBeenCalledTimes(3);
});

test.each([{ items: [] }, { items: [message('kept')] }])(
  'complete message snapshot removes obsolete head and tail from results and raw cache %#',
  async ({ items }) => {
    const get = jest
      .spyOn(axios, 'get')
      .mockResolvedValueOnce({ data: page([message('kept'), message('deleted-head')], 'older') })
      .mockResolvedValueOnce({ data: page([message('deleted-tail')], 'more') })
      .mockResolvedValueOnce({ data: page(items) });
    const { wrapper, client } = setup();
    const { result } = renderHook(() => useWhatsAppMessages('user-A', 'personal/a', chatId, true), {
      wrapper,
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    await act(async () => {
      await result.current.fetchNextPage();
    });
    await waitFor(() => expect(result.current.data?.pages).toHaveLength(2));
    await tick();
    expect(result.current.data?.pages).toEqual([page(items)]);
    expect(result.current.data?.pageParams).toEqual([undefined]);
    expect(result.current.hasNextPage).toBe(false);
    const cached = client.getQueryCache().findAll(['leaf-whatsapp', 'user-A']);
    expect(cached).toHaveLength(1);
    expect(cached[0].state.data).toEqual({ pages: [page(items)], pageParams: [undefined] });
    expect(JSON.stringify(cached[0].state.data)).not.toContain('deleted-');
    expect(get).toHaveBeenCalledTimes(3);
  },
);

test('live timeline removes revoked messages from the head and loaded older page', async () => {
  const entry = (id: string) => ({ kind: 'message', message: message(id) });
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: page([entry('head-kept'), entry('head-revoked')], 'older') })
    .mockResolvedValueOnce({ data: page([entry('tail-revoked'), entry('tail-kept')], 'more') })
    .mockResolvedValueOnce({ data: page([entry('head-kept')], 'new-older') })
    .mockResolvedValueOnce({ data: page([entry('tail-kept')], 'more') });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppTimeline('user-A', 'personal/a', chatId, true), {
    wrapper,
  });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  await act(async () => {
    await result.current.fetchNextPage();
  });
  await waitFor(() => expect(result.current.data?.pages).toHaveLength(2));
  await tick();
  expect(result.current.data?.pages.flatMap((value) => value.items.map((item) => item.id))).toEqual(
    ['message:head-kept', 'message:tail-kept'],
  );
  expect(get.mock.calls[3][0]).toContain('cursor=new-older');
});

test('new messages do not displace the oldest loaded message from the timeline', async () => {
  const entry = (id: string) => ({ kind: 'message', message: message(id) });
  jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: page([entry('m4'), entry('m3')], 'older') })
    .mockResolvedValueOnce({ data: page([entry('m2'), entry('m1')], 'more') })
    .mockResolvedValueOnce({ data: page([entry('m5'), entry('m4')], 'shifted') })
    .mockResolvedValueOnce({ data: page([entry('m3'), entry('m2')], 'shifted-more') })
    .mockResolvedValueOnce({ data: page([entry('m1'), entry('m0')]) });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppTimeline('user-A', 'personal/a', chatId, true), {
    wrapper,
  });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  await act(async () => {
    await result.current.fetchNextPage();
  });
  await tick();
  await waitFor(() =>
    expect(
      result.current.data?.pages.flatMap((value) => value.items.map((item) => item.id)),
    ).toContain('message:m1'),
  );
  expect(result.current.data?.pages.flatMap((value) => value.items.map((item) => item.id))).toEqual(
    ['message:m5', 'message:m4', 'message:m3', 'message:m2', 'message:m1', 'message:m0'],
  );
});

test('complete empty chat snapshot cannot resurrect an obsolete tail on later partial results', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: page([chat('old-head')], 'older') })
    .mockResolvedValueOnce({ data: page([chat('deleted-tail')], 'more') })
    .mockResolvedValueOnce({ data: page<WhatsAppChat>([]) })
    .mockResolvedValueOnce({ data: page([chat('new-head')], 'new-older') });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppChats('user-A', 'personal/a', true), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  await act(async () => {
    await result.current.fetchNextPage();
  });
  await waitFor(() => expect(result.current.data?.pages).toHaveLength(2));
  await tick();
  expect(result.current.data?.pages).toEqual([page([])]);
  expect(result.current.hasNextPage).toBe(false);
  await tick();
  expect(result.current.data?.pages).toEqual([page([chat('new-head')], 'new-older')]);
  expect(result.current.data?.pageParams).toEqual([undefined]);
  expect(result.current.hasNextPage).toBe(true);
  expect(get).toHaveBeenCalledTimes(4);
});

test('catch-up that reaches complete server end discards missing cached records and loaded tail', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: page([message('deleted-head')], 'older') })
    .mockResolvedValueOnce({ data: page([message('deleted-tail')], 'more') })
    .mockResolvedValueOnce({ data: page([message('new-2')], 'bridge') })
    .mockResolvedValueOnce({ data: page([message('new-1')]) });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppMessages('user-A', 'personal/a', chatId, true), {
    wrapper,
  });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  await act(async () => {
    await result.current.fetchNextPage();
  });
  await waitFor(() => expect(result.current.data?.pages).toHaveLength(2));
  await tick();
  expect(result.current.data?.pages).toEqual([page([message('new-2'), message('new-1')])]);
  expect(result.current.data?.pageParams).toEqual([undefined]);
  expect(result.current.hasNextPage).toBe(false);
  expect(get).toHaveBeenCalledTimes(4);
});
