import { webcrypto } from 'node:crypto';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { WhatsAppConnectionState, WhatsAppConnectionResponse } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { useWhatsAppConnection, useWhatsAppFeatures } from './whatsappConnection';
import { beginLeafSession, lockActiveLeafSession } from './session';
import { useWhatsAppChats, useWhatsAppMessages } from './whatsapp';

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

function transientError(message: string) {
  return new AxiosError(message, 'ERR_NETWORK');
}

function clientError(status = 401) {
  const config = { headers: new AxiosHeaders() };
  return new AxiosError('Request rejected', 'ERR_BAD_REQUEST', config, undefined, {
    status,
    statusText: 'Request rejected',
    config,
    headers: new AxiosHeaders(),
    data: {},
  });
}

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

test('QR data is fetched only by the explicit includeQr query', async () => {
  const qrState: WhatsAppConnectionState = {
    ...stopped,
    phase: 'pairing',
    desiredRunning: true,
    qrCode: 'synthetic-test-qr',
    qrExpiresAt: '2099-01-01T00:00:00.000Z',
  };
  const get = jest.spyOn(axios, 'get').mockImplementation(async (url) => ({
    data: {
      connection: url.endsWith('?includeQr=true') ? qrState : stopped,
    },
  }));
  const { wrapper } = setup();
  const { result, rerender } = renderHook(
    ({ includeQr }) => useWhatsAppConnection(userId, accountId, true, includeQr),
    { wrapper, initialProps: { includeQr: false } },
  );

  await waitFor(() => expect(result.current.data).toEqual(stopped));
  expect(get).toHaveBeenCalledWith(`${base}/connection`, expect.anything());
  expect(result.current.data).not.toHaveProperty('qrCode');

  rerender({ includeQr: true });
  await waitFor(() => expect(result.current.data?.qrCode).toBe('synthetic-test-qr'));
  expect(get).toHaveBeenCalledWith(`${base}/connection?includeQr=true`, expect.anything());
});

test('connection status accepts the capture and recovery fields returned by the API', async () => {
  const apiConnection = {
    ...connected,
    lastConnectedAt: '2026-11-25T12:48:19.302Z',
    recovery: {
      status: 'archive_captured',
      coverage: 'unverified',
      disconnectedAt: '2026-11-25T12:48:16.307Z',
      reconnectedAt: '2026-11-25T12:48:19.303Z',
      offlineSyncCount: 0,
      offlineSyncCompletedAt: '2026-11-25T12:48:19.311Z',
      archiveCapture: {
        captured: 6842,
        reconciled: 74,
        sourceCursor: 8059,
        capturedAt: '2026-11-25T12:48:23.228Z',
      },
    },
    capture: {
      phase: 'idle',
      sourceCursor: 8064,
      completedAt: '2026-11-25T13:16:43.553Z',
    },
  };
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: { connection: apiConnection } });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppConnection(userId, accountId), { wrapper });

  await waitFor(() => expect(result.current.data?.capture?.sourceCursor).toBe(8064));
  expect(result.current.isError).toBe(false);
  expect(result.current.data?.recovery?.status).toBe('archive_captured');
  expect(get).toHaveBeenCalledWith(`${base}/connection`, expect.anything());
});

test('connection status keeps recovering after repeated transient errors', async () => {
  const failure = transientError('WHATSAPP_STATUS_SERVER_FAILED');
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: { connection: stopped } })
    .mockRejectedValueOnce(failure)
    .mockRejectedValueOnce(failure)
    .mockRejectedValueOnce(failure)
    .mockRejectedValueOnce(failure)
    .mockResolvedValue({ data: { connection: connected } });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppConnection(userId, accountId), { wrapper });
  await waitFor(() => expect(result.current.data).toEqual(stopped));
  await tick();
  await waitFor(() => expect(result.current.error).toBe(failure));
  await tick(6000);
  await waitFor(() => expect(result.current.error).toBe(failure));
  expect(get).toHaveBeenCalledTimes(5);
  await tick(5000);
  await waitFor(() => expect(result.current.data).toEqual(connected));
  expect(get).toHaveBeenCalledTimes(6);
  await tick();
  expect(get).toHaveBeenCalledTimes(7);
});

test('a later connection error also gets one recovery read after the previous read recovered', async () => {
  const firstFailure = transientError('WHATSAPP_STATUS_SERVER_FAILED');
  const secondFailure = transientError('WHATSAPP_STATUS_SERVER_FAILED_AGAIN');
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: { connection: stopped } })
    .mockRejectedValueOnce(firstFailure)
    .mockRejectedValueOnce(firstFailure)
    .mockResolvedValueOnce({ data: { connection: connected } })
    .mockRejectedValueOnce(secondFailure)
    .mockRejectedValueOnce(secondFailure)
    .mockResolvedValueOnce({ data: { connection: stopped } })
    .mockResolvedValue({ data: { connection: stopped } });
  const { wrapper } = setup();
  const { result, unmount } = renderHook(() => useWhatsAppConnection(userId, accountId), {
    wrapper,
  });
  await waitFor(() => expect(result.current.data).toEqual(stopped));
  await tick();
  await waitFor(() => expect(result.current.error).toBe(firstFailure));
  await tick(6000);
  await waitFor(() => expect(result.current.data).toEqual(connected));
  await tick();
  await waitFor(() => expect(result.current.error).toBe(secondFailure));
  await tick(6000);
  await waitFor(() => expect(result.current.data).toEqual(stopped));
  expect(get.mock.calls.length).toBeGreaterThanOrEqual(5);
  unmount();
});

test('removing a failed connection query resets recovery for the next page visit', async () => {
  const initialFailure = transientError('WHATSAPP_STATUS_INITIAL_FAILURE');
  const recoveryFailure = transientError('WHATSAPP_STATUS_RECOVERY_FAILURE');
  const remountFailure = transientError('WHATSAPP_STATUS_REMOUNT_FAILURE');
  const get = jest
    .spyOn(axios, 'get')
    .mockRejectedValueOnce(initialFailure)
    .mockRejectedValueOnce(initialFailure)
    .mockRejectedValueOnce(recoveryFailure)
    .mockRejectedValueOnce(recoveryFailure)
    .mockRejectedValueOnce(remountFailure)
    .mockRejectedValueOnce(remountFailure)
    .mockResolvedValue({ data: { connection: stopped } });
  const { client, wrapper } = setup();
  const firstVisit = renderHook(() => useWhatsAppConnection(userId, accountId), { wrapper });

  await waitFor(() => expect(firstVisit.result.current.error).toBe(initialFailure));
  await tick(6000);
  await waitFor(() => expect(firstVisit.result.current.error).toBe(recoveryFailure));
  expect(get).toHaveBeenCalledTimes(4);

  firstVisit.unmount();
  const failedQuery = client
    .getQueryCache()
    .getAll()
    .find((query) => query.queryKey.includes('connection'));
  expect(failedQuery).toBeDefined();
  client.removeQueries({ queryKey: failedQuery!.queryKey, exact: true });

  const nextVisit = renderHook(() => useWhatsAppConnection(userId, accountId), { wrapper });
  await waitFor(() => expect(nextVisit.result.current.error).toBe(remountFailure));
  await tick(6000);
  await waitFor(() => expect(nextVisit.result.current.data).toEqual(stopped));
  expect(get).toHaveBeenCalledTimes(7);
});

test('feature status gets one delayed recovery read after a transient error', async () => {
  const failure = transientError('WHATSAPP_FEATURES_SERVER_FAILED');
  const features = { connections: true, dailySummary: false, manualSend: true };
  const get = jest
    .spyOn(axios, 'get')
    .mockRejectedValueOnce(failure)
    .mockRejectedValueOnce(failure)
    .mockResolvedValue({ data: features });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppFeatures(userId), { wrapper });
  await waitFor(() => expect(result.current.error).toBe(failure));
  await tick(10000);
  await waitFor(() => expect(result.current.data).toEqual({ ...features, aiReplyMode: 'legacy' }));
  expect(get).toHaveBeenCalledTimes(3);
});

test('a later feature error also gets one recovery read after the previous read recovered', async () => {
  const firstFailure = transientError('WHATSAPP_FEATURES_SERVER_FAILED');
  const secondFailure = transientError('WHATSAPP_FEATURES_SERVER_FAILED_AGAIN');
  const features = { connections: true, dailySummary: false, manualSend: true };
  const get = jest
    .spyOn(axios, 'get')
    .mockRejectedValueOnce(firstFailure)
    .mockRejectedValueOnce(firstFailure)
    .mockResolvedValueOnce({ data: features })
    .mockRejectedValueOnce(secondFailure)
    .mockRejectedValueOnce(secondFailure)
    .mockResolvedValueOnce({ data: features });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppFeatures(userId), { wrapper });
  await waitFor(() => expect(result.current.error).toBe(firstFailure));
  await tick(6000);
  await waitFor(() => expect(result.current.data).toEqual({ ...features, aiReplyMode: 'legacy' }));
  await act(async () => {
    const refetch = result.current.refetch();
    await jest.advanceTimersByTimeAsync(250);
    await refetch;
  });
  await waitFor(() => expect(result.current.error).toBe(secondFailure));
  await tick(6000);
  await waitFor(() => expect(result.current.data).toEqual({ ...features, aiReplyMode: 'legacy' }));
  expect(get).toHaveBeenCalledTimes(6);
});

test('connection and feature recovery reads stay bounded across duplicate observers', async () => {
  const get = jest.spyOn(axios, 'get').mockRejectedValue(new Error('WHATSAPP_STATUS_UNAVAILABLE'));
  const { wrapper } = setup();
  const { result } = renderHook(
    () => ({
      featuresA: useWhatsAppFeatures(userId),
      featuresB: useWhatsAppFeatures(userId),
      connectionA: useWhatsAppConnection(userId, accountId),
      connectionB: useWhatsAppConnection(userId, accountId),
    }),
    { wrapper },
  );

  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  await waitFor(() => {
    expect(result.current.featuresA.isError).toBe(true);
    expect(result.current.featuresB.isError).toBe(true);
    expect(result.current.connectionA.isError).toBe(true);
    expect(result.current.connectionB.isError).toBe(true);
  });
  await tick(5000);
  expect(get).toHaveBeenCalledTimes(2);
  await tick(20000);
  expect(get).toHaveBeenCalledTimes(2);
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
  'malformed refresh stays an error and hides stale verified status until an explicit refetch %#',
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
    await tick(15000);
    expect(get).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(result.current.isError).toBe(true));
  },
);

test('a client error remains visible without automatic retries until explicit refetch succeeds', async () => {
  const failure = clientError();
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
  await tick(15000);
  expect(get).toHaveBeenCalledTimes(2);
  get.mockResolvedValue({ data: { connection: stopped } });
  await waitFor(() => expect(result.current.error).toBe(failure));
  await act(async () => {
    await result.current.refetch();
  });
  await waitFor(() => expect(result.current.error).toBeNull());
  expect(result.current.data).toEqual(stopped);
  await tick();
  expect(get).toHaveBeenCalledTimes(4);
});

test.each(['native', 'legacy', undefined] as const)(
  'features parse the explicit reply mode or legacy API absence: %s',
  async (aiReplyMode) => {
    const payload = {
      connections: true,
      dailySummary: false,
      manualSend: true,
      ...(aiReplyMode === undefined ? {} : { aiReplyMode }),
    };
    jest.spyOn(axios, 'get').mockResolvedValue({ data: payload });
    const { wrapper } = setup();
    const { result } = renderHook(() => useWhatsAppFeatures(userId), { wrapper });
    await waitFor(() =>
      expect(result.current.data).toEqual({ ...payload, aiReplyMode: aiReplyMode ?? 'legacy' }),
    );
  },
);

test('an invalid explicit reply mode is an error, never a legacy-mode fallback', async () => {
  jest.spyOn(axios, 'get').mockResolvedValue({
    data: { connections: true, dailySummary: false, manualSend: true, aiReplyMode: 'invalid' },
  });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppFeatures(userId), { wrapper });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
});
