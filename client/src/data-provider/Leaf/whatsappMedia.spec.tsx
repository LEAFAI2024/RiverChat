import { webcrypto } from 'node:crypto';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { setTokenHeader } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { InternalAxiosRequestConfig } from 'axios';
import type { ReactNode } from 'react';
import { beginLeafSession, lockActiveLeafSession } from './session';
import { useWhatsAppMedia } from './whatsappMedia';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const owner = {
  userId: 'user-A',
  accountId: 'personal/a +名',
  chatId: 'room/a@chat?x=1&y=2',
  messageId: 'message/+?#名',
};
const url =
  '/api/auth/leaf/whatsapp/accounts/personal%2Fa%20%2B%E5%90%8D/chats/room%2Fa%40chat%3Fx%3D1%26y%3D2/messages/message%2F%2B%3F%23%E5%90%8D/media';
const missing = {
  success: false,
  error_code: 'WHATSAPP_MEDIA_NOT_DOWNLOADED',
  write_allowed: false,
};
const clients = new Set<QueryClient>();
const blobText = Object.getOwnPropertyDescriptor(Blob.prototype, 'text');
const authorization = axios.defaults.headers.common.Authorization;
const adapter = axios.defaults.adapter;

beforeAll(() => {
  if (!blobText) {
    Object.defineProperty(Blob.prototype, 'text', {
      configurable: true,
      writable: true,
      value: function (this: Blob): Promise<string> {
        return new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result !== 'string') reject(new Error('BLOB_TEXT_READ_FAILED'));
            else resolve(reader.result);
          };
          reader.onerror = () => reject(reader.error);
          reader.readAsText(this);
        });
      },
    });
  }
});
afterAll(() => {
  if (blobText) Object.defineProperty(Blob.prototype, 'text', blobText);
  else Reflect.deleteProperty(Blob.prototype, 'text');
});
beforeEach(() => {
  beginLeafSession(owner.userId);
  jest.spyOn(axios, 'get').mockRejectedValue(new Error('UNEXPECTED_MEDIA_GET'));
  jest.spyOn(axios, 'post').mockRejectedValue(new Error('UNEXPECTED_MEDIA_POST'));
});
afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
  axios.defaults.adapter = adapter;
  if (authorization === undefined) delete axios.defaults.headers.common.Authorization;
  else axios.defaults.headers.common.Authorization = authorization;
});

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const view = renderHook(
    (props) => useWhatsAppMedia(props.userId, props.accountId, props.chatId, props.messageId),
    { wrapper, initialProps: owner },
  );
  return { ...view, client };
}

function binary(type = 'image/png') {
  return new Blob([new Uint8Array([0, 137, 80, 78, 71, 255])], { type });
}

function failure(raw = JSON.stringify(missing), status = 503, type = 'application/json') {
  const config = { headers: new AxiosHeaders(), url, responseType: 'blob' as const };
  return new AxiosError<Blob>('Request failed', 'ERR_BAD_RESPONSE', config, undefined, {
    data: new Blob([raw], { type }),
    status,
    statusText: 'Request failed',
    headers: new AxiosHeaders({ 'Content-Type': type }),
    config,
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });
  return { promise, resolve, reject };
}

test.each([
  {
    status: 409,
    body: { success: false, error_code: 'WHATSAPP_MEDIA_RECEIVER_RUNNING', write_allowed: false },
    expected: 'WHATSAPP_MEDIA_RECEIVER_RUNNING',
  },
  {
    status: 503,
    body: { success: false, error_code: 'WHATSAPP_MEDIA_PROVIDER_FAILED', write_allowed: false },
    expected: 'WHATSAPP_MEDIA_PROVIDER_FAILED',
  },
  {
    status: 503,
    body: { success: false, error_code: 'WHATSAPP_MEDIA_RECEIVER_RUNNING', write_allowed: false },
    expected: 'WHATSAPP_MEDIA_ERROR_RESPONSE_INVALID',
  },
  {
    status: 409,
    body: { success: true, error_code: 'WHATSAPP_MEDIA_RECEIVER_RUNNING', write_allowed: false },
    expected: 'WHATSAPP_MEDIA_ERROR_RESPONSE_INVALID',
  },
  {
    status: 409,
    body: { success: false, error_code: 'WHATSAPP_MEDIA_RECEIVER_RUNNING', write_allowed: true },
    expected: 'WHATSAPP_MEDIA_ERROR_RESPONSE_INVALID',
  },
])(
  'validates structured POST failure contract %# without claiming availability',
  async ({ status, body, expected }) => {
    jest.spyOn(axios, 'get').mockRejectedValue(failure());
    jest.spyOn(axios, 'post').mockRejectedValue(
      new AxiosError(
        `Request failed with status code ${status}`,
        'ERR_BAD_REQUEST',
        undefined,
        undefined,
        {
          data: body,
          status,
          statusText: 'Failed',
          headers: new AxiosHeaders(),
          config: { headers: new AxiosHeaders(), url, method: 'post' },
        },
      ),
    );
    const { result } = setup();
    await waitFor(() =>
      expect(result.current.error?.message).toBe('WHATSAPP_MEDIA_NOT_DOWNLOADED'),
    );
    act(() => result.current.download.mutate());
    await waitFor(() => expect(result.current.download.error?.message).toBe(expected));
    expect(result.current.download.isSuccess).toBe(false);
    expect(result.current.data).toBeUndefined();
    expect(axios.get).toHaveBeenCalledTimes(1);
  },
);

test('GET escapes each owner parameter and requests binary through the shared Axios boundary', async () => {
  const blob = binary();
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: blob });
  const { result, client } = setup();
  await waitFor(() => expect(result.current.data).toBe(blob));
  expect(get).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenCalledWith(url, {
    responseType: 'blob',
    timeout: 50_000,
    signal: expect.any(AbortSignal),
  });
  expect(client.getQueryCache().getAll()[0].queryKey).toEqual([
    'leaf-whatsapp',
    owner.userId,
    expect.any(Number),
    owner.accountId,
    'media',
    owner.chatId,
    owner.messageId,
    null,
    0,
  ]);
  expect(axios.post).not.toHaveBeenCalled();
});

test('real Axios retains the JWT header while the external adapter supplies only media bytes', async () => {
  jest.spyOn(axios, 'get').mockRestore();
  setTokenHeader('qc.media.jwt');
  const blob = binary();
  const send = jest.fn(async (config: InternalAxiosRequestConfig) => {
    if (config.url !== url || config.method !== 'get') throw new Error('UNEXPECTED_HTTP');
    return { data: blob, status: 200, statusText: 'OK', headers: new AxiosHeaders(), config };
  });
  axios.defaults.adapter = send;
  const { result } = setup();
  await waitFor(() => expect(result.current.data).toBe(blob));
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0].headers.get('Authorization')).toBe('Bearer qc.media.jwt');
  expect(send.mock.calls[0][0].responseType).toBe('blob');
  expect(axios.post).not.toHaveBeenCalled();
});

test.each([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'audio/ogg',
  'audio/mpeg',
  'audio/mp4',
  'audio/wav',
  'video/mp4',
  'video/webm',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain',
  'text/csv',
  'text/markdown',
  'audio/ogg; codecs=opus',
])('accepts a nonempty genuine %s Blob without rewriting MIME or bytes', async (type) => {
  const blob = binary(type);
  jest.spyOn(axios, 'get').mockResolvedValue({ data: blob });
  const { result } = setup();
  await waitFor(() => expect(result.current.data).toBe(blob));
  expect(result.current.data?.type).toBe(type);
  expect(result.current.data?.size).toBe(6);
});

test.each([
  { label: 'empty image', data: () => new Blob([], { type: 'image/png' }) },
  { label: 'untyped binary', data: () => binary('') },
  { label: 'SVG', data: () => binary('image/svg+xml') },
  { label: 'HTML', data: () => binary('text/html') },
  { label: 'JSON', data: () => binary('application/json') },
  { label: 'unknown image', data: () => binary('image/unknown') },
  { label: 'external URL', data: () => 'https://untrusted.invalid/private-image.png' },
  { label: 'Blob-shaped object', data: () => ({ type: 'image/png', size: 6 }) },
  { label: 'null', data: () => null },
])('rejects $label instead of inventing valid media', async ({ data }) => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data: data() });
  const { result } = setup();
  await waitFor(() =>
    expect(result.current.error?.message).toBe('WHATSAPP_MEDIA_RESPONSE_INVALID'),
  );
  expect(result.current.data).toBeUndefined();
  expect(axios.post).not.toHaveBeenCalled();
});

test('exact strict JSON missing error survives the Blob boundary without triggering a POST', async () => {
  const get = jest.spyOn(axios, 'get').mockRejectedValue(failure());
  const { result } = setup();
  await waitFor(() => expect(result.current.error?.message).toBe(missing.error_code));
  expect(result.current.data).toBeUndefined();
  expect(result.current.download.isIdle).toBe(true);
  expect(get).toHaveBeenCalledTimes(1);
  expect(axios.post).not.toHaveBeenCalled();
});

test.each([
  { label: 'broken JSON', raw: '{broken' },
  { label: 'plain code', raw: missing.error_code },
  { label: 'empty body', raw: '' },
  {
    label: 'no success field',
    raw: JSON.stringify({ error_code: missing.error_code, write_allowed: false }),
  },
  { label: 'successful error', raw: JSON.stringify({ ...missing, success: true }) },
  { label: 'write permission', raw: JSON.stringify({ ...missing, write_allowed: true }) },
  {
    label: 'no write guard',
    raw: JSON.stringify({ success: false, error_code: missing.error_code }),
  },
  { label: 'extra field', raw: JSON.stringify({ ...missing, available: true }) },
  { label: 'empty code', raw: JSON.stringify({ ...missing, error_code: '' }) },
])('malformed missing error $label fails closed', async ({ raw }) => {
  jest.spyOn(axios, 'get').mockRejectedValue(failure(raw));
  const { result } = setup();
  await waitFor(() =>
    expect(result.current.error?.message).toBe('WHATSAPP_MEDIA_ERROR_RESPONSE_INVALID'),
  );
  expect(result.current.data).toBeUndefined();
  expect(axios.post).not.toHaveBeenCalled();
});

test.each([400, 401, 403, 404, 500])(
  'status %s cannot impersonate the exact 503 missing contract',
  async (status) => {
    jest.spyOn(axios, 'get').mockRejectedValue(failure(JSON.stringify(missing), status));
    const { result } = setup();
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.error?.message).not.toBe(missing.error_code);
    expect(result.current.data).toBeUndefined();
    expect(axios.post).not.toHaveBeenCalled();
  },
);

test.each(['text/html', 'text/plain', 'image/png', ''])(
  'non-JSON error MIME %s cannot impersonate missing media',
  async (type) => {
    jest.spyOn(axios, 'get').mockRejectedValue(failure(JSON.stringify(missing), 503, type));
    const { result } = setup();
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.error?.message).not.toBe(missing.error_code);
    expect(axios.post).not.toHaveBeenCalled();
  },
);

test.each(['WHATSAPP_MEDIA_SOURCE_UNAVAILABLE', 'WHATSAPP_MEDIA_FORBIDDEN'])(
  'retains source error %s without an automatic download',
  async (code) => {
    jest
      .spyOn(axios, 'get')
      .mockRejectedValue(failure(JSON.stringify({ ...missing, error_code: code })));
    const { result } = setup();
    await waitFor(() => expect(result.current.error?.message).toBe(code));
    expect(result.current.data).toBeUndefined();
    expect(axios.post).not.toHaveBeenCalled();
  },
);

test('keeps transport failure identity and retries only the binary GET on request', async () => {
  const error = new Error('MEDIA_NETWORK_FAILED');
  const blob = binary();
  const get = jest
    .spyOn(axios, 'get')
    .mockRejectedValueOnce(error)
    .mockResolvedValue({ data: blob });
  const { result } = setup();
  await waitFor(() => expect(result.current.error).toBe(error));
  expect(get).toHaveBeenCalledTimes(1);
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.data).toBe(blob));
  expect(get).toHaveBeenCalledTimes(2);
  expect(result.current.error).toBeNull();
  expect(axios.post).not.toHaveBeenCalled();
});

test('explicit valid empty-object POST reloads the same GET, whose Blob alone proves availability', async () => {
  const blob = binary('audio/ogg');
  const get = jest
    .spyOn(axios, 'get')
    .mockRejectedValueOnce(failure())
    .mockResolvedValue({ data: blob });
  const pending = deferred<{ data: { available: true } }>();
  const post = jest.spyOn(axios, 'post').mockImplementation(() => pending.promise);
  const { result } = setup();
  await waitFor(() => expect(result.current.error?.message).toBe(missing.error_code));
  expect(post).not.toHaveBeenCalled();
  act(() => result.current.download.mutate());
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  expect(post).toHaveBeenCalledWith(url, '{}', {
    headers: { 'Content-Type': 'application/json' },
    timeout: 50_000,
    signal: expect.any(AbortSignal),
  });
  expect(result.current.data).toBeUndefined();
  expect(get).toHaveBeenCalledTimes(1);
  await act(async () => pending.resolve({ data: { available: true } }));
  await waitFor(() => expect(result.current.data).toBe(blob));
  expect(result.current.download.isSuccess).toBe(true);
  expect(get).toHaveBeenCalledTimes(2);
  expect(get.mock.calls[1][0]).toBe(url);
});

test.each([
  {},
  { available: false },
  { available: 'true' },
  { available: null },
  { available: true, url: 'https://untrusted.invalid/media' },
  null,
])('invalid POST response %# cannot claim availability or reload GET', async (data) => {
  const get = jest.spyOn(axios, 'get').mockRejectedValue(failure());
  jest.spyOn(axios, 'post').mockResolvedValue({ data });
  const { result } = setup();
  await waitFor(() => expect(result.current.error?.message).toBe(missing.error_code));
  act(() => result.current.download.mutate());
  await waitFor(() => expect(result.current.download.isError).toBe(true));
  expect(result.current.download.isSuccess).toBe(false);
  expect(result.current.data).toBeUndefined();
  expect(get).toHaveBeenCalledTimes(1);
});

test('valid POST followed by failed GET does not fabricate cached availability', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockRejectedValueOnce(failure())
    .mockRejectedValue(new Error('MEDIA_RELOAD_FAILED'));
  jest.spyOn(axios, 'post').mockResolvedValue({ data: { available: true } });
  const { result } = setup();
  await waitFor(() => expect(result.current.error?.message).toBe(missing.error_code));
  act(() => result.current.download.mutate());
  await waitFor(() => expect(result.current.error?.message).toBe('MEDIA_RELOAD_FAILED'));
  expect(result.current.data).toBeUndefined();
  expect(get).toHaveBeenCalledTimes(2);
});

test.each(['accountId', 'chatId', 'messageId'] as const)(
  'changing %s aborts the old GET and discards its delayed Blob',
  async (field) => {
    const pending = deferred<{ data: Blob }>();
    const current = binary('video/webm');
    const retired = binary('image/png');
    const get = jest
      .spyOn(axios, 'get')
      .mockImplementationOnce(() => pending.promise)
      .mockResolvedValue({ data: current });
    const { result, rerender, client } = setup();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    const signal = get.mock.calls[0][1]?.signal;
    rerender({ ...owner, [field]: 'next/owner' });
    expect(result.current.data).toBeUndefined();
    await waitFor(() => expect(result.current.data).toBe(current));
    expect(signal?.aborted).toBe(true);
    await act(async () => pending.resolve({ data: retired }));
    expect(result.current.data).toBe(current);
    expect(
      client
        .getQueryCache()
        .getAll()
        .some((query) => query.state.data === retired),
    ).toBe(false);
    expect(axios.post).not.toHaveBeenCalled();
  },
);

test('logout cancels an in-flight GET and blocks stale retry and download handles', async () => {
  const pending = deferred<{ data: Blob }>();
  const get = jest.spyOn(axios, 'get').mockImplementation(() => pending.promise);
  const { result, client } = setup();
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
  const retiredDownload = result.current.download.mutate;
  const retiredRetry = result.current.retry;
  const signal = get.mock.calls[0][1]?.signal;
  act(() => lockActiveLeafSession());
  expect(result.current.active).toBe(false);
  expect(result.current.data).toBeUndefined();
  expect(signal?.aborted).toBe(true);
  expect(retiredRetry).toThrow('LEAF_CACHE_LOCKED');
  expect(result.current.retry).toThrow('LEAF_CACHE_LOCKED');
  expect(retiredDownload).toThrow('LEAF_CACHE_LOCKED');
  await act(async () => {
    pending.resolve({ data: binary() });
  });
  expect(result.current.data).toBeUndefined();
  expect(
    client
      .getQueryCache()
      .getAll()
      .some((query) => query.state.data instanceof Blob),
  ).toBe(false);
  expect(get).toHaveBeenCalledTimes(1);
  expect(axios.post).not.toHaveBeenCalled();
});

test('unmount aborts the binary GET and does not retain a delayed Blob in the query cache', async () => {
  const pending = deferred<{ data: Blob }>();
  const get = jest.spyOn(axios, 'get').mockImplementation(() => pending.promise);
  const { unmount, client } = setup();
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
  const signal = get.mock.calls[0][1]?.signal;
  unmount();
  expect(signal?.aborted).toBe(true);
  await act(async () => pending.resolve({ data: binary() }));
  await waitFor(() => expect(client.getQueryCache().getAll()).toHaveLength(0));
  expect(axios.post).not.toHaveBeenCalled();
});

test.each(['same user', 'different user'])(
  'fresh %s session cannot reuse the preceding generation Blob',
  async (kind) => {
    const old = binary();
    const current = binary('audio/ogg');
    const get = jest
      .spyOn(axios, 'get')
      .mockResolvedValueOnce({ data: old })
      .mockResolvedValue({ data: current });
    const { result, rerender, client } = setup();
    await waitFor(() => expect(result.current.data).toBe(old));
    const userId = kind === 'same user' ? owner.userId : 'user-B';
    act(() => beginLeafSession(userId));
    expect(result.current.data).not.toBe(old);
    rerender({ ...owner, userId });
    await waitFor(() => expect(result.current.data).toBe(current));
    expect(
      client
        .getQueryCache()
        .getAll()
        .some((query) => query.state.data === old),
    ).toBe(false);
    expect(get).toHaveBeenCalledTimes(2);
  },
);

test('delayed POST after logout cannot reload media or publish success into the retired session', async () => {
  const pending = deferred<{ data: { available: true } }>();
  const get = jest.spyOn(axios, 'get').mockRejectedValue(failure());
  jest.spyOn(axios, 'post').mockImplementation(() => pending.promise);
  const { result } = setup();
  await waitFor(() => expect(result.current.error?.message).toBe(missing.error_code));
  act(() => result.current.download.mutate());
  await waitFor(() => expect(axios.post).toHaveBeenCalledTimes(1));
  act(() => lockActiveLeafSession());
  await act(async () => pending.resolve({ data: { available: true } }));
  await waitFor(() => expect(result.current.download.isLoading).toBe(false));
  expect(result.current.download.isSuccess).toBe(false);
  expect(result.current.data).toBeUndefined();
  expect(get).toHaveBeenCalledTimes(1);
});

test.each(['accountId', 'chatId', 'messageId'] as const)(
  'saved retry and download handles for changed %s fail before external HTTP',
  async (field) => {
    const get = jest.spyOn(axios, 'get').mockRejectedValue(failure());
    const { result, rerender } = setup();
    await waitFor(() => expect(result.current.error?.message).toBe(missing.error_code));
    const retiredRetry = result.current.retry;
    const retiredDownload = result.current.download.mutate;
    rerender({ ...owner, [field]: 'next/owner' });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.error?.message).toBe(missing.error_code));
    expect(retiredRetry).toThrow('LEAF_CACHE_LOCKED');
    expect(retiredDownload).toThrow('LEAF_CACHE_LOCKED');
    expect(get).toHaveBeenCalledTimes(2);
    expect(axios.post).not.toHaveBeenCalled();
  },
);

test.each(['accountId', 'chatId', 'messageId'] as const)(
  'delayed successful POST for changed %s cannot reload or mark the current owner available',
  async (field) => {
    const pending = deferred<{ data: { available: true } }>();
    const get = jest
      .spyOn(axios, 'get')
      .mockRejectedValueOnce(failure())
      .mockRejectedValue(new Error('CURRENT_OWNER_SOURCE_FAILED'));
    const post = jest.spyOn(axios, 'post').mockImplementation(() => pending.promise);
    const { result, rerender } = setup();
    await waitFor(() => expect(result.current.error?.message).toBe(missing.error_code));
    act(() => result.current.download.mutate());
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    rerender({ ...owner, [field]: 'next/owner' });
    expect(result.current.download.isLoading).toBe(false);
    expect(result.current.download.error).toBeNull();
    await waitFor(() => expect(result.current.error?.message).toBe('CURRENT_OWNER_SOURCE_FAILED'));
    await act(async () => pending.resolve({ data: { available: true } }));
    await waitFor(() => expect(result.current.download.status).toBe('error'));
    expect(result.current.download.error).toBeNull();
    expect(result.current.download.isSuccess).toBe(false);
    expect(result.current.data).toBeUndefined();
    expect(result.current.error?.message).toBe('CURRENT_OWNER_SOURCE_FAILED');
    expect(get).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0][0]).toBe(url);
  },
);

test('a fresh session retires saved retry and download callbacks before external HTTP', async () => {
  const get = jest.spyOn(axios, 'get').mockRejectedValue(failure());
  const { result } = setup();
  await waitFor(() => expect(result.current.error?.message).toBe(missing.error_code));
  const retiredRetry = result.current.retry;
  const retiredDownload = result.current.download.mutate;
  act(() => beginLeafSession(owner.userId));
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  expect(retiredRetry).toThrow('LEAF_CACHE_LOCKED');
  expect(retiredDownload).toThrow('LEAF_CACHE_LOCKED');
  expect(get).toHaveBeenCalledTimes(2);
  expect(axios.post).not.toHaveBeenCalled();
});

test('delayed error Blob parsing from a retired owner cannot replace the current GET error', async () => {
  const parsed = deferred<string>();
  const text = jest.spyOn(Blob.prototype, 'text').mockImplementationOnce(() => parsed.promise);
  const get = jest
    .spyOn(axios, 'get')
    .mockRejectedValueOnce(failure())
    .mockRejectedValue(new Error('CURRENT_OWNER_SOURCE_FAILED'));
  const { result, rerender, client } = setup();
  await waitFor(() => expect(text).toHaveBeenCalledTimes(1));
  rerender({ ...owner, accountId: 'second' });
  await waitFor(() => expect(result.current.error?.message).toBe('CURRENT_OWNER_SOURCE_FAILED'));
  await act(async () => parsed.resolve(JSON.stringify(missing)));
  expect(result.current.error?.message).toBe('CURRENT_OWNER_SOURCE_FAILED');
  expect(result.current.data).toBeUndefined();
  expect(get).toHaveBeenCalledTimes(2);
  expect(client.getQueryCache().getAll()).toHaveLength(1);
  expect(axios.post).not.toHaveBeenCalled();
});

test('switching away and back cannot reactivate saved callbacks from the retired account visit', async () => {
  const get = jest.spyOn(axios, 'get').mockRejectedValue(failure());
  const { result, rerender } = setup();
  await waitFor(() => expect(result.current.error?.message).toBe(missing.error_code));
  const retiredRetry = result.current.retry;
  const retiredDownload = result.current.download.mutate;
  rerender({ ...owner, accountId: 'second' });
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  rerender(owner);
  await waitFor(() => expect(get).toHaveBeenCalledTimes(3));
  await waitFor(() => expect(result.current.error?.message).toBe(missing.error_code));
  expect(retiredDownload).toThrow('LEAF_CACHE_LOCKED');
  expect(retiredRetry).toThrow('LEAF_CACHE_LOCKED');
  expect(get).toHaveBeenCalledTimes(3);
  expect(axios.post).not.toHaveBeenCalled();
});
