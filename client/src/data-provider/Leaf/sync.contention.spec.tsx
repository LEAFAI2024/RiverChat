import { StrictMode, useEffect } from 'react';
import { webcrypto } from 'node:crypto';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import type { WhatsAppSyncResponse } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { beginLeafSession, lockActiveLeafSession } from './session';
import { useWhatsAppSync } from './whatsapp';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });

const captured: WhatsAppSyncResponse = {
  source: 'local_wacli_store',
  captured: 7,
  reconciled: 2,
  sourceCursor: 19,
};
const clients = new Set<QueryClient>();
const delays = [500, 1000, 2000, 4000];
const url = '/api/auth/leaf/whatsapp/accounts/personal%2Fa/sync';
const feedbackText = { pending: 'Capturing', retry: 'Retry' };

function httpError(status = 409, data: object = { error_code: 'WHATSAPP_SYNC_RUNNING' }) {
  const config = { headers: new AxiosHeaders() };
  return new AxiosError('Capture rejected', 'ERR_BAD_RESPONSE', config, undefined, {
    status,
    statusText: 'Rejected',
    config,
    headers: new AxiosHeaders(),
    data,
  });
}

function setup(strict = false) {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: 8 }, queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      {strict ? <StrictMode>{children}</StrictMode> : children}
    </QueryClientProvider>
  );
  return { client, wrapper };
}

async function tick(ms = 0) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

async function start(sync: ReturnType<typeof useWhatsAppSync>) {
  act(() => sync.mutate());
  await tick(0);
  await tick(0);
}

function CaptureFeedback() {
  const sync = useWhatsAppSync('user-A', 'personal/a');
  const { mutate } = sync;
  useEffect(() => {
    let disposed = false;
    void Promise.resolve().then(() => {
      if (!disposed) mutate();
    });
    return () => {
      disposed = true;
    };
  }, [mutate]);
  return (
    <>
      {sync.isLoading && <p role="status">{feedbackText.pending}</p>}
      {sync.isError && (
        <div role="alert">
          {sync.error?.message}
          <button onClick={() => sync.mutate()}>{feedbackText.retry}</button>
        </div>
      )}
      {sync.data && <output>{JSON.stringify(sync.data)}</output>}
    </>
  );
}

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

test.each([false, true])(
  'busy capture stays pending then returns only the actual successful capture (StrictMode=%s)',
  async (strict) => {
    const busy = httpError();
    const post = jest.spyOn(axios, 'post').mockRejectedValueOnce(busy);
    post.mockResolvedValueOnce({ data: captured });
    const { client, wrapper } = setup(strict);
    client.setQueryData(['leaf-whatsapp', 'user-A', 0, 'archive'], { items: [] });
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useWhatsAppSync('user-A', 'personal/a'), { wrapper });
    await start(result.current);
    expect(post).toHaveBeenCalledTimes(1);
    expect(result.current.isLoading).toBe(true);
    expect(result.current.isError).toBe(false);
    expect(result.current.data).toBeUndefined();
    expect(invalidate).not.toHaveBeenCalled();
    await tick(499);
    expect(post).toHaveBeenCalledTimes(1);
    await tick(1);
    await tick(0);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenNthCalledWith(2, url, '{}', expect.any(Object));
    await tick(1);
    expect(result.current.isSuccess).toBe(true);
    expect(result.current.data).toEqual(captured);
    expect(invalidate).toHaveBeenCalledTimes(1);
  },
);

test('four bounded delays exhaust as a visible genuine error without data; manual Retry starts fresh', async () => {
  const busy = httpError();
  const post = jest.spyOn(axios, 'post').mockRejectedValue(busy);
  const { client, wrapper } = setup();
  render(<CaptureFeedback />, { wrapper });
  await tick(0);
  await tick(0);
  expect(post).toHaveBeenCalledTimes(1);
  for (const [index, delay] of delays.entries()) {
    await tick(delay - 1);
    expect(post).toHaveBeenCalledTimes(index + 1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await tick(1);
    await tick(0);
    expect(post).toHaveBeenCalledTimes(index + 2);
  }
  await tick(1);
  expect(client.getMutationCache().getAll()[0].state.error).toBe(busy);
  expect(client.getMutationCache().getAll()[0].state.data).toBeUndefined();
  expect(screen.getByRole('alert')).toHaveTextContent('Capture rejected');
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(document.querySelector('output')).toBeNull();
  await tick(30000);
  expect(post).toHaveBeenCalledTimes(5);
  post.mockResolvedValueOnce({ data: captured });
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await tick(0);
  await tick(0);
  expect(post).toHaveBeenCalledTimes(6);
  expect(document.querySelector('output')).toHaveTextContent(JSON.stringify(captured));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test.each([
  ['generic 409', httpError(409, { error_code: 'WHATSAPP_REVISION_CONFLICT' })],
  ['suffix code', httpError(409, { error_code: 'WHATSAPP_SYNC_RUNNING_EXTRA' })],
  ['missing code', httpError(409, {})],
  ['wrong status', httpError(400)],
  ['unauthenticated', httpError(401)],
  ['forbidden', httpError(403)],
  ['message alone', new Error('WHATSAPP_SYNC_RUNNING')],
  ['retirement', new Error('WHATSAPP_SYNC_RETIRED')],
])('does not retry %s even when QueryClient defaults retry eight times', async (_label, error) => {
  const post = jest.spyOn(axios, 'post').mockRejectedValue(error);
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppSync('user-A', 'personal/a'), { wrapper });
  await start(result.current);
  await tick(30000);
  expect(post).toHaveBeenCalledTimes(1);
  expect(result.current.error).toBe(error);
  expect(result.current.isError).toBe(true);
  expect(result.current.isSuccess).toBe(false);
  expect(result.current.data).toBeUndefined();
});

test.each([
  ['network failure', new AxiosError('Network Error', 'ERR_NETWORK')],
  ['server failure', httpError(503, { error_code: 'WHATSAPP_REQUEST_FAILED' })],
])('retries transient %s once without user action', async (_label, failure) => {
  const post = jest.spyOn(axios, 'post').mockRejectedValueOnce(failure).mockResolvedValueOnce({
    data: captured,
  });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppSync('user-A', 'personal/a'), { wrapper });
  await start(result.current);
  expect(post).toHaveBeenCalledTimes(1);
  expect(result.current.isLoading).toBe(true);
  await tick(499);
  expect(post).toHaveBeenCalledTimes(1);
  await tick(1);
  await tick(0);
  expect(post).toHaveBeenCalledTimes(2);
  await tick(1);
  expect(result.current.isSuccess).toBe(true);
  expect(result.current.data).toEqual(captured);
});

test.each([
  {},
  { ...captured, captured: undefined },
  { ...captured, captured: -1 },
  { ...captured, source: 'other-store' },
])(
  'does not retry or invent counts for invalid successful HTTP acknowledgements %#',
  async (data) => {
    const post = jest.spyOn(axios, 'post').mockResolvedValue({ data });
    const { wrapper } = setup();
    const { result } = renderHook(() => useWhatsAppSync('user-A', 'personal/a'), { wrapper });
    await start(result.current);
    await tick(30000);
    expect(post).toHaveBeenCalledTimes(1);
    expect(result.current.error?.message).toBe('WHATSAPP_SYNC_INVALID');
    expect(result.current.isSuccess).toBe(false);
    expect(result.current.data).toBeUndefined();
  },
);

test('unmount during backoff stops future POSTs even while the authenticated session stays active', async () => {
  const post = jest.spyOn(axios, 'post').mockRejectedValue(httpError());
  const { client, wrapper } = setup();
  const { result, unmount } = renderHook(() => useWhatsAppSync('user-A', 'personal/a'), {
    wrapper,
  });
  await start(result.current);
  unmount();
  await tick(30000);
  expect(post).toHaveBeenCalledTimes(1);
  expect(client.getMutationCache().getAll()[0].state.data).toBeUndefined();
});

test.each(['account', 'account A/B/A', 'owner', 'logout', 'session A/B/A'])(
  '%s retirement during backoff stops old capture instead of dispatching with latest render scope',
  async (retirement) => {
    const post = jest.spyOn(axios, 'post').mockRejectedValue(httpError());
    const { client, wrapper } = setup();
    const { result, rerender } = renderHook(
      ({ userId, accountId }) => useWhatsAppSync(userId, accountId),
      { wrapper, initialProps: { userId: 'user-A', accountId: 'personal/a' } },
    );
    await start(result.current);
    if (retirement.startsWith('account')) {
      rerender({ userId: 'user-A', accountId: 'personal/b' });
      if (retirement === 'account A/B/A') rerender({ userId: 'user-A', accountId: 'personal/a' });
    } else if (retirement === 'owner') {
      rerender({ userId: 'user-B', accountId: 'personal/a' });
    } else {
      act(() => {
        lockActiveLeafSession();
        if (retirement === 'session A/B/A') {
          beginLeafSession('user-B');
          beginLeafSession('user-A');
        }
      });
    }
    await tick(30000);
    expect(post).toHaveBeenCalledTimes(1);
    expect(result.current.data).toBeUndefined();
    expect(result.current.isSuccess).toBe(false);
    expect(client.getMutationCache().getAll()[0].state.data).toBeUndefined();
  },
);

test.each(['unmount', 'account', 'session'])(
  'retirement by %s while a retry HTTP is in flight rejects late capture and never invalidates data',
  async (retirement) => {
    let finish: ((response: { data: WhatsAppSyncResponse }) => void) | undefined;
    const post = jest.spyOn(axios, 'post').mockRejectedValueOnce(httpError());
    post.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { client, wrapper } = setup();
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    const { result, unmount, rerender } = renderHook(
      ({ accountId }) => useWhatsAppSync('user-A', accountId),
      { wrapper, initialProps: { accountId: 'personal/a' } },
    );
    await start(result.current);
    await tick(500);
    expect(post).toHaveBeenCalledTimes(2);
    if (retirement === 'unmount') unmount();
    else if (retirement === 'account') rerender({ accountId: 'personal/b' });
    else act(() => lockActiveLeafSession());
    if (!finish) throw new Error('TEST_REQUEST_NOT_STARTED');
    await act(async () => finish?.({ data: captured }));
    await tick(30000);
    expect(post).toHaveBeenCalledTimes(2);
    expect(invalidate).not.toHaveBeenCalled();
    expect(client.getMutationCache().getAll()[0].state.data).toBeUndefined();
  },
);

test('an explicit capture for a new account cannot resume the old account retry', async () => {
  const post = jest.spyOn(axios, 'post').mockRejectedValueOnce(httpError());
  post.mockResolvedValue({ data: captured });
  const { wrapper } = setup();
  const { result, rerender } = renderHook(({ accountId }) => useWhatsAppSync('user-A', accountId), {
    wrapper,
    initialProps: { accountId: 'personal/a' },
  });
  await start(result.current);
  rerender({ accountId: 'personal/b' });
  await start(result.current);
  await tick(1);
  expect(result.current.data).toEqual(captured);
  expect(post).toHaveBeenNthCalledWith(
    2,
    '/api/auth/leaf/whatsapp/accounts/personal%2Fb/sync',
    '{}',
    expect.any(Object),
  );
  await tick(30000);
  expect(post).toHaveBeenCalledTimes(2);
  expect(result.current.data).toEqual(captured);
});

test('retired sessions cannot dispatch an initial capture or retry', async () => {
  lockActiveLeafSession();
  const post = jest.spyOn(axios, 'post');
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppSync('user-A', 'personal/a'), { wrapper });
  await start(result.current);
  await tick(30000);
  expect(post).not.toHaveBeenCalled();
  expect(result.current.error?.message).toBe('LEAF_CACHE_LOCKED');
  expect(result.current.data).toBeUndefined();
});

test('StrictMode automatic mount retries once and remount cannot revive the retired mutation', async () => {
  const post = jest.spyOn(axios, 'post').mockRejectedValueOnce(httpError());
  post.mockResolvedValue({ data: captured });
  const { wrapper } = setup(true);
  const first = render(<CaptureFeedback />, { wrapper });
  await tick(0);
  await tick(0);
  expect(post).toHaveBeenCalledTimes(1);
  first.unmount();
  render(<CaptureFeedback />, { wrapper });
  await tick(0);
  await tick(0);
  expect(post).toHaveBeenCalledTimes(2);
  await tick(30000);
  expect(post).toHaveBeenCalledTimes(2);
  expect(document.querySelector('output')).toHaveTextContent(JSON.stringify(captured));
});
