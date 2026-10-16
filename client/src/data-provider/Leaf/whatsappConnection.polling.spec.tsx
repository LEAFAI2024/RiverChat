import { webcrypto } from 'node:crypto';
import axios from 'axios';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { WhatsAppConnectionState, WhatsAppConnectionResponse } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { beginLeafSession, lockActiveLeafSession } from './session';
import { useWhatsAppChats, useWhatsAppMessages } from './whatsapp';
import { useWhatsAppConnection } from './whatsappConnection';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });

const userId = 'user-A';
const accountId = 'personal/a';
const chatId = 'room/a@chat';
const base = '/api/auth/leaf/whatsapp/accounts/personal%2Fa';
const stopped: WhatsAppConnectionState = {
  accountId,
  phase: 'stopped',
  desiredRunning: false,
  verifiedConnected: false,
};
const connected: WhatsAppConnectionState = {
  accountId,
  phase: 'connected',
  desiredRunning: true,
  verifiedConnected: true,
};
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

async function tick(ms = 2000) {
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

function deferred() {
  let finish: ((value: { data: WhatsAppConnectionResponse }) => void) | undefined;
  const promise = new Promise<{ data: WhatsAppConnectionResponse }>((resolve) => {
    finish = resolve;
  });
  return {
    promise,
    resolve: (connection: WhatsAppConnectionState) => {
      if (!finish) throw new Error('TEST_REQUEST_NOT_STARTED');
      finish({ data: { connection } });
    },
  };
}

function expectGetOnly() {
  expect(axios.post).not.toHaveBeenCalled();
  expect(axios.patch).not.toHaveBeenCalled();
  expect(axios.put).not.toHaveBeenCalled();
  expect(axios.delete).not.toHaveBeenCalled();
}

beforeEach(() => {
  jest.useFakeTimers();
  visibility('visible');
  beginLeafSession(userId);
  jest.spyOn(axios, 'get').mockRejectedValue(new Error('UNEXPECTED_GET'));
  jest.spyOn(axios, 'post').mockRejectedValue(new Error('UNEXPECTED_POST'));
  jest.spyOn(axios, 'patch').mockRejectedValue(new Error('UNEXPECTED_PATCH'));
  jest.spyOn(axios, 'put').mockRejectedValue(new Error('UNEXPECTED_PUT'));
  jest.spyOn(axios, 'delete').mockRejectedValue(new Error('UNEXPECTED_DELETE'));
});

afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  expectGetOnly();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test.each(['stopped', 'failed'] as const)(
  '%s sees external resume by GET and starts live archive polling only after provider verification',
  async (phase) => {
    let connection: WhatsAppConnectionState = { ...stopped, phase };
    const get = jest.spyOn(axios, 'get').mockImplementation(async (url) => {
      if (url === `${base}/connection`) return { data: { connection } };
      if (url === `${base}/chats` || url === `${base}/chats/room%2Fa%40chat/messages`)
        return { data: { items: [], nextCursor: null } };
      throw new Error(`UNEXPECTED_GET:${url}`);
    });
    const { wrapper } = setup();
    const { result } = renderHook(
      () => {
        const status = useWhatsAppConnection(userId, accountId);
        const live =
          status.active &&
          !status.isError &&
          status.data?.verifiedConnected === true &&
          status.data.desiredRunning === true;
        return {
          status,
          chats: useWhatsAppChats(userId, accountId, live),
          messages: useWhatsAppMessages(userId, accountId, chatId, live),
          live,
        };
      },
      { wrapper },
    );
    await waitFor(() => expect(result.current.status.data?.phase).toBe(phase));
    await waitFor(() => expect(result.current.messages.isSuccess).toBe(true));
    const archiveReads = () => get.mock.calls.filter(([url]) => !url.endsWith('/connection'));
    expect(archiveReads()).toHaveLength(2);
    await tick(6000);
    expect(get.mock.calls.filter(([url]) => url.endsWith('/connection')).length).toBeGreaterThan(1);
    expect(archiveReads()).toHaveLength(2);
    connection = { ...connected, verifiedConnected: false };
    await tick();
    expect(result.current.status.data?.desiredRunning).toBe(true);
    expect(result.current.live).toBe(false);
    expect(archiveReads()).toHaveLength(2);
    connection = connected;
    await tick();
    await waitFor(() => expect(result.current.live).toBe(true));
    await tick(3000);
    expect(archiveReads()).toHaveLength(4);
  },
);

test('hidden page pauses status GET polling and visible page resumes it', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: { connection: stopped } });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppConnection(userId, accountId), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  visibility('hidden');
  get.mockResolvedValue({ data: { connection: connected } });
  await tick(12000);
  expect(get).toHaveBeenCalledTimes(1);
  expect(result.current.data).toEqual(stopped);
  visibility('visible');
  await tick();
  expect(get).toHaveBeenCalledTimes(2);
  expect(result.current.data).toEqual(connected);
});

test.each([
  { user: '', account: accountId, enabled: true },
  { user: 'other-user', account: accountId, enabled: true },
  { user: userId, account: '', enabled: true },
  { user: userId, account: accountId, enabled: false },
])('inactive or disabled scope cannot GET or poll %#', async ({ user, account, enabled }) => {
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppConnection(user, account, enabled), { wrapper });
  await tick(12000);
  expect(axios.get).not.toHaveBeenCalled();
  expect(result.current.data).toBeUndefined();
});

test('disabling cancels pending status, hides data and stops polling', async () => {
  const pending = deferred();
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: { connection: stopped } })
    .mockImplementationOnce(() => pending.promise);
  const { wrapper } = setup();
  const { result, rerender } = renderHook(
    ({ enabled }) => useWhatsAppConnection(userId, accountId, enabled),
    { wrapper, initialProps: { enabled: true } },
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  await tick();
  const signal = get.mock.calls[1][1]?.signal;
  rerender({ enabled: false });
  expect(signal?.aborted).toBe(true);
  await act(async () => pending.resolve(connected));
  await tick(12000);
  expect(result.current.data).toBeUndefined();
  expect(get).toHaveBeenCalledTimes(2);
});

test('session lock cancels status and discards a late response across renewed login', async () => {
  const pending = deferred();
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: { connection: stopped } })
    .mockImplementationOnce(() => pending.promise);
  const { client, wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppConnection(userId, accountId), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  await tick();
  const signal = get.mock.calls[1][1]?.signal;
  act(() => lockActiveLeafSession());
  expect(signal?.aborted).toBe(true);
  expect(result.current.active).toBe(false);
  expect(result.current.data).toBeUndefined();
  await tick(12000);
  expect(get).toHaveBeenCalledTimes(2);
  get.mockResolvedValue({ data: { connection: stopped } });
  act(() => {
    beginLeafSession('user-B');
    beginLeafSession(userId);
  });
  await waitFor(() => expect(result.current.data).toEqual(stopped));
  await act(async () => pending.resolve({ ...connected, errorCode: 'retired-session' }));
  expect(result.current.data).toEqual(stopped);
  expect(
    JSON.stringify(
      client
        .getQueryCache()
        .getAll()
        .map((query) => query.state.data),
    ),
  ).not.toContain('retired-session');
});

test('account switch cancels old poll and excludes late response from UI and cache', async () => {
  const pending = deferred();
  const next = { ...stopped, accountId: 'personal-b' };
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: { connection: stopped } })
    .mockImplementationOnce(() => pending.promise)
    .mockResolvedValue({ data: { connection: next } });
  const { client, wrapper } = setup();
  const { result, rerender } = renderHook(({ account }) => useWhatsAppConnection(userId, account), {
    wrapper,
    initialProps: { account: accountId },
  });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  await tick();
  const signal = get.mock.calls[1][1]?.signal;
  rerender({ account: 'personal-b' });
  expect(signal?.aborted).toBe(true);
  expect(result.current.data).toBeUndefined();
  await waitFor(() => expect(result.current.data).toEqual(next));
  await act(async () => pending.resolve({ ...connected, errorCode: 'retired-account' }));
  await tick();
  expect(result.current.data).toEqual(next);
  expect(get.mock.calls.slice(2).every(([url]) => url.endsWith('/personal-b/connection'))).toBe(
    true,
  );
  expect(
    JSON.stringify(
      client
        .getQueryCache()
        .getAll()
        .map((query) => query.state.data),
    ),
  ).not.toContain('retired-account');
});

test('unmount cancels pending GET and removes its cache without further polling', async () => {
  const pending = deferred();
  const get = jest.spyOn(axios, 'get').mockImplementation(() => pending.promise);
  const { client, wrapper } = setup();
  const { unmount } = renderHook(() => useWhatsAppConnection(userId, accountId), { wrapper });
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
  const signal = get.mock.calls[0][1]?.signal;
  unmount();
  expect(signal?.aborted).toBe(true);
  await act(async () => pending.resolve(connected));
  await tick(12000);
  expect(get).toHaveBeenCalledTimes(1);
  expect(client.getQueryCache().getAll()).toHaveLength(0);
});

test.each([
  { connection: null },
  { connection: { ...connected, desiredRunning: undefined } },
  { connection: { ...connected, phase: 'unknown' } },
  { connection: { ...connected, verifiedConnected: 'true' } },
  { connection: { ...connected, desiredRunning: false } },
  { connection: { ...connected, accountId: 'another-account' } },
  { connection: { ...stopped, phase: 'pairing', qrCode: 'test-only-qr' } },
])(
  'malformed refresh stays an error, hides stale verified status and stops polling %#',
  async (data) => {
    const get = jest
      .spyOn(axios, 'get')
      .mockResolvedValueOnce({ data: { connection: connected } })
      .mockResolvedValue({ data });
    const { wrapper } = setup();
    const { result } = renderHook(() => useWhatsAppConnection(userId, accountId), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual(connected));
    await tick();
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBeInstanceOf(Error);
    expect(result.current.data).toBeUndefined();
    visibility('hidden');
    visibility('visible');
    await tick(12000);
    expect(get).toHaveBeenCalledTimes(2);
  },
);

test('HTTP failure remains exposed until explicit GET refetch succeeds', async () => {
  const failure = new Error('WHATSAPP_STATUS_SERVER_FAILED');
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: { connection: connected } })
    .mockRejectedValue(failure);
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppConnection(userId, accountId), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  await tick();
  await waitFor(() => expect(result.current.error).toBe(failure));
  expect(result.current.data).toBeUndefined();
  await tick(12000);
  expect(get).toHaveBeenCalledTimes(2);
  get.mockResolvedValue({ data: { connection: stopped } });
  await act(async () => {
    await result.current.refetch();
  });
  await waitFor(() => expect(result.current.error).toBeNull());
  expect(result.current.data).toEqual(stopped);
  await tick();
  expect(get).toHaveBeenCalledTimes(4);
});
