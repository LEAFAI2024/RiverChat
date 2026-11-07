import axios from 'axios';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor, act, cleanup } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { parseContactChatLink, useContactChat, whatsappChatSourcePath } from './contactChat';
import { beginLeafSession, captureLeafSession, lockActiveLeafSession } from './session';

const clients: QueryClient[] = [];
function wrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.push(client);
  return function Provider({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}
beforeEach(() => beginLeafSession('owner-A'));
afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  clients.splice(0).forEach((client) => client.clear());
  jest.restoreAllMocks();
});
const contactId = '60123@s.whatsapp.net';
const descriptor = {
  id: contactId,
  title: 'Saved contact',
  lastMessageAt: '2026-10-07T01:00:00Z',
  mode: null,
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

test('parses exact encoded identifiers and rejects partial or duplicated links', () => {
  expect(parseContactChatLink('')).toBeUndefined();
  expect(parseContactChatLink('?accountId=account%2FA&chatId=60123%40s.whatsapp.net')).toEqual({
    accountId: 'account/A',
    chatId: contactId,
  });
  for (const input of [
    '?accountId=&chatId=',
    '?chatId=60123',
    '?accountId=A',
    '?accountId=A&accountId=B&chatId=x',
    '?accountId=A&chatId=x&chatId=y',
    '?accountId=A&chatId=%20group%40g.us',
    '?accountId=A&chatId=group%40g.us%00',
  ])
    expect(parseContactChatLink(input)).toBeNull();
});

test.each([
  ['', contactId],
  ['   ', contactId],
  ['account/A', undefined],
  ['account/A', '  '],
])(
  'does not request invalid account/target even on explicit refetch: %s / %s',
  async (account, contact) => {
    const get = jest.spyOn(axios, 'get');
    const { result } = renderHook(() => useContactChat('owner-A', account, contact), {
      wrapper: wrapper(),
    });
    await act(async () => {
      await expect(result.current.refetch()).rejects.toThrow(
        'WHATSAPP_CONTACT_CHAT_TARGET_INVALID',
      );
    });
    expect(get).not.toHaveBeenCalled();
    expect(result.current.data).toBeUndefined();
  },
);

test('retained refetch cannot request a retired target after an account switch', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: descriptor });
  const { result, rerender } = renderHook(
    ({ account }) => useContactChat('owner-A', account, contactId),
    { wrapper: wrapper(), initialProps: { account: 'account/A' } },
  );
  await waitFor(() => expect(result.current.data).toEqual(descriptor));
  const oldRefetch = result.current.refetch;
  rerender({ account: 'account/B' });
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  await act(async () => {
    await expect(oldRefetch()).rejects.toThrow('WHATSAPP_CONTACT_CHAT_TARGET_INVALID');
  });
  expect(get).toHaveBeenCalledTimes(2);
});
test('opens only the exact requested contact through the owned-account endpoint', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: descriptor });
  const { result } = renderHook(() => useContactChat('owner-A', 'account/A', contactId), {
    wrapper: wrapper(),
  });
  await waitFor(() => expect(result.current.data).toEqual(descriptor));
  expect(get.mock.calls[0][0]).toBe(
    '/api/auth/leaf/whatsapp/accounts/account%2FA/contacts/60123%40s.whatsapp.net/chat',
  );
});

test('company links use exact chat reads and never call the personal contact resolver', async () => {
  const first = { ...descriptor, id: 'first@g.us' };
  const second = { ...descriptor, id: 'second@g.us' };
  const get = jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (String(url).endsWith('/chats/first%40g.us')) return { data: first };
    if (String(url).endsWith('/chats/second%40g.us')) return { data: second };
    throw new Error(`UNEXPECTED_GET:${url}`);
  });
  const { result, rerender } = renderHook(
    ({ chatId }) => useContactChat('owner-A', 'company/A', chatId, 'company'),
    { wrapper: wrapper(), initialProps: { chatId: first.id } },
  );
  await waitFor(() => expect(result.current.data).toEqual(first));
  rerender({ chatId: second.id });
  await waitFor(() => expect(result.current.data).toEqual(second));
  expect(get.mock.calls.map(([url]) => url)).toEqual([
    '/api/auth/leaf/whatsapp/accounts/company%2FA/chats/first%40g.us',
    '/api/auth/leaf/whatsapp/accounts/company%2FA/chats/second%40g.us',
  ]);
});

test('a removed company chat stays absent and its read cannot be retried after session lock', async () => {
  const get = jest.spyOn(axios, 'get').mockRejectedValue(new Error('WHATSAPP_CHAT_NOT_FOUND'));
  const { result } = renderHook(
    () => useContactChat('owner-A', 'company/A', 'missing@g.us', 'company'),
    { wrapper: wrapper() },
  );
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  act(() => lockActiveLeafSession());
  await expect(result.current.refetch()).rejects.toThrow('LEAF_CACHE_LOCKED');
  expect(get).toHaveBeenCalledTimes(1);
});

test('retained refetch cannot request after the contact screen unmounts', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: descriptor });
  const { result, unmount } = renderHook(() => useContactChat('owner-A', 'account/A', contactId), {
    wrapper: wrapper(),
  });
  await waitFor(() => expect(result.current.data).toEqual(descriptor));
  const retiredRefetch = result.current.refetch;
  const readsBeforeUnmount = get.mock.calls.length;
  unmount();
  await expect(retiredRefetch()).rejects.toThrow('WHATSAPP_CONTACT_CHAT_TARGET_INVALID');
  expect(get).toHaveBeenCalledTimes(readsBeforeUnmount);
});

test('a response arriving after unmount cannot repopulate the retired query cache', async () => {
  let finish!: (value: { data: typeof descriptor }) => void;
  let signal: AbortSignal | undefined;
  jest.spyOn(axios, 'get').mockImplementation((_url, config) => {
    signal = config?.signal as AbortSignal | undefined;
    return new Promise((done) => {
      finish = done;
    });
  });
  const { unmount } = renderHook(() => useContactChat('owner-A', 'account/A', contactId), {
    wrapper: wrapper(),
  });
  await waitFor(() => expect(finish).toBeDefined());
  unmount();
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    finish({ data: descriptor });
    await Promise.resolve();
  });
  expect(clients[0].getQueryCache().findAll(['leaf-contact-chat'])).toHaveLength(0);
});
test('does not query without a requested contact or in a locked session', async () => {
  const get = jest.spyOn(axios, 'get');
  act(() => lockActiveLeafSession());
  renderHook(() => useContactChat('owner-A', 'account/A', contactId), { wrapper: wrapper() });
  await act(async () => {
    await Promise.resolve();
  });
  expect(get).not.toHaveBeenCalled();
});
test('rejects a response for another contact', async () => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data: { ...descriptor, id: 'other@lid' } });
  const { result } = renderHook(() => useContactChat('owner-A', 'account/A', contactId), {
    wrapper: wrapper(),
  });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
});
test('a response arriving after logout cannot restore contact data', async () => {
  let resolve!: (value: { data: typeof descriptor }) => void;
  let signal: AbortSignal | undefined;
  jest.spyOn(axios, 'get').mockImplementation((_url, config) => {
    signal = config?.signal as AbortSignal | undefined;
    return new Promise((done) => {
      resolve = done;
    });
  });
  const { result } = renderHook(() => useContactChat('owner-A', 'account/A', contactId), {
    wrapper: wrapper(),
  });
  await waitFor(() => expect(resolve).toBeDefined());
  act(() => lockActiveLeafSession());
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    resolve({ data: descriptor });
    await Promise.resolve();
  });
  expect(result.current.active).toBe(false);
  expect(result.current.data).toBeUndefined();
});

test('aborts the previous generation and ignores its late response after a fresh session', async () => {
  const previous = deferred<{ data: typeof descriptor }>();
  const current = deferred<{ data: typeof descriptor }>();
  const signals: (AbortSignal | undefined)[] = [];
  let requestCount = 0;
  const get = jest.spyOn(axios, 'get').mockImplementation((_url, config) => {
    signals.push(config?.signal as AbortSignal | undefined);
    requestCount += 1;
    return requestCount === 1 ? previous.promise : current.promise;
  });
  const { result } = renderHook(() => useContactChat('owner-A', 'account/A', contactId), {
    wrapper: wrapper(),
  });
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1));

  act(() => beginLeafSession('owner-A'));
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  expect(signals[0]?.aborted).toBe(true);

  await act(async () => current.resolve({ data: { ...descriptor, title: 'Current session' } }));
  await waitFor(() => expect(result.current.data?.title).toBe('Current session'));
  await act(async () => previous.resolve({ data: descriptor }));

  expect(result.current.active).toBe(true);
  expect(result.current.data?.title).toBe('Current session');
  const currentGeneration = captureLeafSession('owner-A').generation;
  const queries = clients[0].getQueryCache().findAll(['leaf-contact-chat', 'owner-A']);
  expect(queries.map((query) => query.queryKey[2])).toEqual([currentGeneration]);
});

test('opens a captured personal group by chat identity instead of contact identity', async () => {
  const chat = { ...descriptor, id: '12-34@g.us' };
  const path = whatsappChatSourcePath('account/A', chat.id);
  expect(parseContactChatLink(path.split('?')[1])).toEqual({
    accountId: 'account/A',
    chatId: chat.id,
    capturedChat: true,
  });
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: chat });
  const { result } = renderHook(
    () => useContactChat('owner-A', 'account/A', chat.id, 'personal', true),
    {
      wrapper: wrapper(),
    },
  );
  await waitFor(() => expect(result.current.data).toEqual(chat));
  expect(get.mock.calls[0][0]).toBe(
    '/api/auth/leaf/whatsapp/accounts/account%2FA/chats/12-34%40g.us',
  );
});
