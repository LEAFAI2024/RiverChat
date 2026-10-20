import { webcrypto } from 'node:crypto';
import axios from 'axios';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { WhatsAppAccountsResponse, WhatsAppMessage } from 'librechat-data-provider';
import {
  useWhatsAppAccounts,
  useWhatsAppChats,
  useWhatsAppMessages,
  useWhatsAppSettings,
  useWhatsAppSync,
} from '~/data-provider/Leaf/whatsapp';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });

const accounts: WhatsAppAccountsResponse = {
  accounts: [
    {
      id: 'personal/a',
      label: 'Personal account',
      kind: 'personal',
      revision: 3,
      settings: {
        mode: 'off',
        dailySummaryEnabled: false,
        voiceTranscriptionEnabled: false,
        summaryTime: '22:00',
        timeZone: 'Asia/Singapore',
      },
    },
  ],
  capabilities: { autoReply: false, dailySummary: false, mediaRetrieval: false, manualSend: false },
};
const message: WhatsAppMessage = {
  id: 'm1',
  chatId: 'room/a@chat',
  timestamp: '2026-10-06T01:00:00Z',
  fromMe: false,
  text: '<script>original</script>\n  exact text',
};

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

beforeEach(() => {
  jest.restoreAllMocks();
  beginLeafSession('user-A');
});
afterEach(() => {
  lockActiveLeafSession();
  jest.restoreAllMocks();
});

test('accounts use the shared HTTP request and distinguish empty bindings from failed reads', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: { ...accounts, accounts: [] } });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppAccounts('user-A'), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data?.accounts).toEqual([]);
  expect(get).toHaveBeenCalledWith('/api/auth/leaf/whatsapp/accounts', expect.any(Object));
  get.mockRejectedValueOnce(new Error('WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED'));
  await act(async () => {
    await result.current.refetch();
  });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.error?.message).toBe('WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED');
  get.mockResolvedValueOnce({ data: accounts });
  await act(async () => {
    await result.current.refetch();
  });
  await waitFor(() => expect(result.current.data).toEqual(accounts));
});

test('preserves a stored auto mode without claiming auto-reply capability', async () => {
  const storedAutoMode: WhatsAppAccountsResponse = {
    ...accounts,
    accounts: [
      {
        ...accounts.accounts[0],
        settings: { ...accounts.accounts[0].settings, mode: 'auto' },
      },
    ],
  };
  jest.spyOn(axios, 'get').mockResolvedValue({ data: storedAutoMode });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppAccounts('user-A'), { wrapper });

  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data?.accounts[0].settings.mode).toBe('auto');
  expect(result.current.data?.capabilities.autoReply).toBe(false);
});

test('accepts a verified company account and rejects an incomplete assignment', async () => {
  const company = {
    ...accounts.accounts[0],
    kind: 'company' as const,
    revision: 0 as const,
    phoneNumber: '+12025550123',
    assignedToCurrentUser: true,
  };
  const get = jest.spyOn(axios, 'get').mockResolvedValueOnce({
    data: { ...accounts, accounts: [company] },
  });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppAccounts('user-A'), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data?.accounts[0]).toMatchObject(company);

  get.mockResolvedValueOnce({
    data: { ...accounts, accounts: [{ ...company, assignedToCurrentUser: undefined }] },
  });
  await act(async () => {
    await result.current.refetch();
  });
  await waitFor(() => expect(result.current.isError).toBe(true));
});

test.each([
  { accounts: null, capabilities: accounts.capabilities },
  { ...accounts, accounts: [{ ...accounts.accounts[0], revision: undefined }] },
  {
    ...accounts,
    accounts: [
      { ...accounts.accounts[0], settings: { ...accounts.accounts[0].settings, timeZone: '' } },
    ],
  },
  { ...accounts, capabilities: { ...accounts.capabilities, autoReply: true } },
])('rejects missing required account fields and unsupported capabilities %#', async (data) => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppAccounts('user-A'), { wrapper });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
});

test('chat pagination follows an opaque nextCursor even with a short page and resets for another account', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({
      data: {
        items: [{ id: 'chat1', lastMessageAt: message.timestamp, mode: null }],
        nextCursor: 'next/+=cursor',
      },
    })
    .mockResolvedValueOnce({ data: { items: [], nextCursor: null } })
    .mockResolvedValueOnce({ data: { items: [], nextCursor: null } });
  const { wrapper } = setup();
  const { result, rerender } = renderHook(({ id }) => useWhatsAppChats('user-A', id), {
    wrapper,
    initialProps: { id: 'personal/a' },
  });
  await waitFor(() => expect(result.current.hasNextPage).toBe(true));
  await act(async () => {
    await result.current.fetchNextPage();
  });
  expect(get.mock.calls[1][0]).toBe(
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats?cursor=next%2F%2B%3Dcursor',
  );
  await waitFor(() => expect(result.current.hasNextPage).toBe(false));
  rerender({ id: 'personal-b' });
  expect(result.current.data).toBeUndefined();
  await waitFor(() => expect(get).toHaveBeenCalledTimes(3));
  expect(get.mock.calls[2][0]).toBe('/api/auth/leaf/whatsapp/accounts/personal-b/chats');
});

test('messages encode chat IDs, preserve original text and direction, and reset the cursor on chat changes', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({
      data: { items: [message, { ...message, id: 'm2', fromMe: true }], nextCursor: 'older/1' },
    })
    .mockResolvedValueOnce({ data: { items: [], nextCursor: null } })
    .mockResolvedValueOnce({ data: { items: [], nextCursor: null } });
  const { wrapper } = setup();
  const { result, rerender } = renderHook(
    ({ chat }) => useWhatsAppMessages('user-A', 'personal/a', chat),
    { wrapper, initialProps: { chat: message.chatId } },
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data?.pages[0].items).toEqual([
    message,
    { ...message, id: 'm2', fromMe: true },
  ]);
  await act(async () => {
    await result.current.fetchNextPage();
  });
  expect(get.mock.calls[1][0]).toBe(
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats/room%2Fa%40chat/messages?cursor=older%2F1',
  );
  rerender({ chat: 'other-chat' });
  expect(result.current.data).toBeUndefined();
  await waitFor(() => expect(get).toHaveBeenCalledTimes(3));
  expect(get.mock.calls[2][0]).toBe(
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats/other-chat/messages',
  );
});

test.each([
  { items: [message], nextCursor: undefined },
  { items: [{ ...message, chatId: 'another-chat' }], nextCursor: null },
  { items: [{ ...message, fromMe: undefined }], nextCursor: null },
  { items: [{ ...message, timestamp: 'invalid' }], nextCursor: null },
])('rejects malformed or cross-chat messages %#', async (data) => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppMessages('user-A', 'personal/a', message.chatId), {
    wrapper,
  });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
});

test('rejects a repeating pagination cursor', async () => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data: { items: [], nextCursor: 'repeat' } });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppChats('user-A', 'personal/a'), { wrapper });
  await waitFor(() => expect(result.current.hasNextPage).toBe(true));
  await act(async () => {
    await result.current.fetchNextPage();
  });
  await waitFor(() => expect(result.current.error?.message).toBe('WHATSAPP_PAGE_INVALID'));
});

test('logout clears query data and retires late responses across A/B/A login', async () => {
  let complete: (response: { data: WhatsAppAccountsResponse }) => void = () => {
    throw new Error('request not started');
  };
  const get = jest.spyOn(axios, 'get').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const { wrapper, client } = setup();
  const { result, rerender } = renderHook(({ user }) => useWhatsAppAccounts(user), {
    wrapper,
    initialProps: { user: 'user-A' },
  });
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
  act(() => lockActiveLeafSession());
  expect(result.current.active).toBe(false);
  expect(result.current.data).toBeUndefined();
  expect(
    client
      .getQueryCache()
      .findAll(['leaf-whatsapp', 'user-A'])
      .every((query) => query.state.data === undefined),
  ).toBe(true);
  get.mockResolvedValue({ data: { ...accounts, accounts: [] } });
  act(() => beginLeafSession('user-B'));
  rerender({ user: 'user-B' });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  act(() => beginLeafSession('user-A'));
  rerender({ user: 'user-A' });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  await act(async () => {
    complete({ data: accounts });
  });
  expect(result.current.data?.accounts).toEqual([]);
});

test('settings send the exact server revision and reject Auto and daily summary writes', async () => {
  const patch = jest.spyOn(axios, 'patch').mockResolvedValue({
    data: {
      ...accounts.accounts[0],
      settings: { ...accounts.accounts[0].settings, mode: 'draft' },
      revision: 4,
    },
  });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppSettings('user-A', 'personal/a'), { wrapper });
  const input = {
    settings: { ...accounts.accounts[0].settings, mode: 'draft' as const },
    expectedRevision: 3,
  };
  await act(async () => {
    await result.current.mutateAsync(input);
  });
  expect(patch).toHaveBeenCalledWith(
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/settings',
    JSON.stringify(input),
    expect.any(Object),
  );
  await act(async () => {
    await expect(
      result.current.mutateAsync({ ...input, settings: { ...input.settings, mode: 'auto' } }),
    ).rejects.toThrow('WHATSAPP_SETTINGS_UNAVAILABLE');
    await expect(
      result.current.mutateAsync({
        ...input,
        settings: { ...input.settings, dailySummaryEnabled: true },
      }),
    ).rejects.toThrow('WHATSAPP_SETTINGS_UNAVAILABLE');
  });
  expect(patch).toHaveBeenCalledTimes(1);
});

test('sync posts strict {} and exposes unsupported source schema failures', async () => {
  const post = jest
    .spyOn(axios, 'post')
    .mockRejectedValueOnce(new Error('WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED'));
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppSync('user-A', 'personal/a'), { wrapper });
  await act(async () => {
    await expect(result.current.mutateAsync()).rejects.toThrow(
      'WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED',
    );
  });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
  expect(post).toHaveBeenCalledWith(
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/sync',
    '{}',
    expect.any(Object),
  );
  const response = { source: 'local_wacli_store', sourceCursor: 5, captured: 2, reconciled: 1 };
  post.mockResolvedValueOnce({ data: response });
  await act(async () => {
    await result.current.mutateAsync();
  });
  await waitFor(() => expect(result.current.data).toEqual(response));
  act(() => lockActiveLeafSession());
  expect(result.current.data).toBeUndefined();
});

test('late settings completion cannot report success after logout', async () => {
  let finishPatch: (response: { data: object }) => void = () => {
    throw new Error('request not started');
  };
  jest.spyOn(axios, 'patch').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishPatch = resolve;
      }),
  );
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppSettings('user-A', 'personal/a'), { wrapper });
  let pending: Promise<object>;
  await act(async () => {
    pending = result.current.mutateAsync({
      settings: accounts.accounts[0].settings,
      expectedRevision: 3,
    });
  });
  act(() => lockActiveLeafSession());
  await act(async () => {
    finishPatch({ data: accounts.accounts[0] });
    await expect(pending).rejects.toThrow('LEAF_CACHE_LOCKED');
  });
  expect(result.current.isSuccess).toBe(false);
});

test('rejects mismatched settings acknowledgements and never reports a saved preference', async () => {
  jest
    .spyOn(axios, 'patch')
    .mockResolvedValue({ data: { ...accounts.accounts[0], id: 'other-account', revision: 4 } });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppSettings('user-A', 'personal/a'), { wrapper });
  await act(async () => {
    await expect(
      result.current.mutateAsync({ settings: accounts.accounts[0].settings, expectedRevision: 3 }),
    ).rejects.toThrow('WHATSAPP_SETTINGS_RESPONSE_INVALID');
  });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.isSuccess).toBe(false);
});

test('late sync completion cannot repopulate data after A/B/A login', async () => {
  let finish: (response: { data: object }) => void = () => {
    throw new Error('request not started');
  };
  const post = jest.spyOn(axios, 'post').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppSync('user-A', 'personal/a'), { wrapper });
  const response = { source: 'local_wacli_store', captured: 1, reconciled: 0, sourceCursor: 1 };
  let pending: Promise<object>;
  await act(async () => {
    pending = result.current.mutateAsync();
  });
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  act(() => {
    lockActiveLeafSession();
    beginLeafSession('user-B');
    beginLeafSession('user-A');
  });
  await act(async () => {
    finish({ data: response });
    await expect(pending).rejects.toThrow('LEAF_CACHE_LOCKED');
  });
  expect(result.current.data).toBeUndefined();
});

test('locked sessions cannot issue reads, manual refetches, settings or sync requests', async () => {
  lockActiveLeafSession();
  const get = jest.spyOn(axios, 'get');
  const patch = jest.spyOn(axios, 'patch');
  const post = jest.spyOn(axios, 'post');
  const { wrapper } = setup();
  const { result } = renderHook(
    () => ({
      accounts: useWhatsAppAccounts('user-A'),
      settings: useWhatsAppSettings('user-A', 'personal/a'),
      sync: useWhatsAppSync('user-A', 'personal/a'),
    }),
    { wrapper },
  );
  await act(async () => {
    await result.current.accounts.refetch();
    await expect(
      result.current.settings.mutateAsync({
        settings: accounts.accounts[0].settings,
        expectedRevision: 3,
      }),
    ).rejects.toThrow('LEAF_CACHE_LOCKED');
    await expect(result.current.sync.mutateAsync()).rejects.toThrow('LEAF_CACHE_LOCKED');
  });
  expect(get).not.toHaveBeenCalled();
  expect(patch).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

test.each([
  { source: 'local_wacli_store', captured: undefined, reconciled: 0, sourceCursor: 1 },
  { source: 'local_wacli_store', captured: -1, reconciled: 0, sourceCursor: 1 },
  { source: 'other-store', captured: 1, reconciled: 0, sourceCursor: 1 },
])('rejects invalid sync counts and source instead of inventing zero values %#', async (data) => {
  jest.spyOn(axios, 'post').mockResolvedValue({ data });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppSync('user-A', 'personal/a'), { wrapper });
  await act(async () => {
    await expect(result.current.mutateAsync()).rejects.toThrow('WHATSAPP_SYNC_INVALID');
  });
  expect(result.current.data).toBeUndefined();
});
