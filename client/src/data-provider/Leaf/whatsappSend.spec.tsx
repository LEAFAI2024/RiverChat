import { webcrypto } from 'node:crypto';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { WhatsAppSendRequest } from 'librechat-data-provider';
import { beginLeafSession, captureLeafSession, lockActiveLeafSession } from './session';
import { useWhatsAppSend } from './whatsappSend';
import type { WhatsAppSendDecision } from './whatsappSend';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const owner = { userId: 'send-hook-owner', accountId: 'personal/a', chatId: 'chat/a@chat' };
const clients: QueryClient[] = [];

beforeEach(() => {
  jest.restoreAllMocks();
  beginLeafSession(owner.userId);
  jest.spyOn(axios, 'post').mockRejectedValue(new Error('UNKNOWN_NETWORK_RESULT'));
  jest.spyOn(axios, 'get').mockRejectedValue(new Error('STATUS_NETWORK_FAILURE'));
});
afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  clients.forEach((client) => client.clear());
  clients.length = 0;
  jest.restoreAllMocks();
});

function mount(
  props = owner,
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  }),
) {
  clients.push(client);
  const generation = captureLeafSession(props.userId).generation;
  const root = ['leaf-whatsapp', props.userId, generation, props.accountId];
  const attemptKey = [...root, 'manual-send', props.chatId];
  const historyKey = [...attemptKey, 'uncertain-history'];
  const featureKey = ['leaf-whatsapp', props.userId, generation, undefined, 'features'];
  const connectionKey = [...root, 'connection'];
  client.setQueryData(featureKey, { connections: true, manualSend: true, dailySummary: false });
  client.setQueryData(connectionKey, { accountId: props.accountId, verifiedConnected: true });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(
    ({ userId, accountId, chatId }) => useWhatsAppSend(userId, accountId, chatId),
    { initialProps: props, wrapper },
  );
  const pending = () => client.getQueryData<WhatsAppSendRequest>(attemptKey)!;
  const start = async () => {
    act(() => hook.result.current.send('OK\n'));
    await waitFor(() => expect(hook.result.current.isError).toBe(true));
    return pending();
  };
  const prove = async () => {
    const input = pending();
    jest.spyOn(axios, 'get').mockResolvedValue({
      data: {
        accountId: props.accountId,
        chatId: props.chatId,
        clientRequestId: input.clientRequestId,
        status: 'uncertain',
        errorCode: 'ACK_UNKNOWN',
      },
    });
    act(() => hook.result.current.recover());
    await waitFor(() => expect(hook.result.current.canSendNew('Different message')).toBe(true));
    return input;
  };
  return {
    ...hook,
    client,
    start,
    prove,
    pending,
    attemptKey,
    historyKey,
    featureKey,
    connectionKey,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('send returns the accepted request ID and explicitly refuses a second in-flight dispatch', async () => {
  const hook = mount();
  let accepted!: WhatsAppSendDecision;
  let refused!: WhatsAppSendDecision;
  act(() => {
    accepted = hook.result.current.send('Approved message');
    refused = hook.result.current.send('Approved message');
  });
  expect(accepted).toEqual({ accepted: true, clientRequestId: hook.pending().clientRequestId });
  expect(refused).toEqual({ accepted: false, reason: 'WHATSAPP_SEND_REFUSED' });
  await waitFor(() => expect(axios.post).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(hook.result.current.isError).toBe(true));
});

test('exact GET uncertain proof permits one explicit different-text POST with a fresh UUID and preserves the original', async () => {
  const hook = mount();
  const original = await hook.start();
  await hook.prove();
  const proof = hook.result.current.data;
  expect(axios.get).toHaveBeenCalledWith(
    `/api/auth/leaf/whatsapp/accounts/personal%2Fa/sends/${original.clientRequestId}`,
    expect.any(Object),
  );
  expect(axios.post).toHaveBeenCalledTimes(1);
  expect(hook.client.getQueryData(hook.attemptKey)).toEqual(original);
  expect(hook.client.getQueryData(hook.historyKey)).toBeUndefined();
  act(() => hook.result.current.send('Different message'));
  expect(axios.post).toHaveBeenCalledTimes(1);

  const sendNew = hook.result.current.sendNew;
  act(() => {
    sendNew('Different message');
    sendNew('Another click');
  });
  await waitFor(() => expect(axios.post).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(hook.result.current.isError).toBe(true));
  const next = hook.pending();
  expect(next).toEqual({
    chatId: owner.chatId,
    text: 'Different message',
    clientRequestId: expect.any(String),
  });
  expect(next.clientRequestId).toMatch(/^[0-9a-f-]{36}$/);
  expect(next.clientRequestId).not.toBe(original.clientRequestId);
  expect(axios.post).toHaveBeenLastCalledWith(
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/send',
    JSON.stringify(next),
    expect.any(Object),
  );
  expect(hook.result.current.data).toBeUndefined();
  expect(hook.result.current.unresolved).toBe(true);
  expect(hook.result.current.canSendNew('Another message')).toBe(false);
  expect(hook.client.getQueryData(hook.historyKey)).toEqual([{ input: original, result: proof }]);
  hook.unmount();
  const remount = mount(owner, hook.client);
  expect(remount.result.current.uncertainHistory).toEqual([{ input: original, result: proof }]);
  expect(remount.pending()).toEqual(next);
  expect(remount.result.current.canSendNew('Another message')).toBe(false);
  expect(axios.post).toHaveBeenCalledTimes(2);
});

test.each(['OK', 'OK\n', ' OK\n\n ', '', ' \n '])(
  'trim-equivalent or empty draft %j cannot replace a proven uncertain attempt',
  async (text) => {
    const hook = mount();
    const original = await hook.start();
    await hook.prove();
    expect(hook.result.current.canSendNew(text)).toBe(false);
    act(() => hook.result.current.sendNew(text));
    expect(hook.pending()).toEqual(original);
    expect(hook.client.getQueryData(hook.historyKey)).toBeUndefined();
    expect(axios.post).toHaveBeenCalledTimes(1);
  },
);

test('second uncertain attempt cannot replay any earlier uncertain body with a new UUID', async () => {
  const hook = mount();
  const original = await hook.start();
  await hook.prove();
  const firstProof = hook.result.current.data;
  act(() => hook.result.current.sendNew('Second uncertain message'));
  await waitFor(() => expect(hook.result.current.isError).toBe(true));
  const second = hook.pending();
  await hook.prove();
  for (const text of ['OK', ' OK\n ', 'Second uncertain message\n']) {
    expect(hook.result.current.canSendNew(text)).toBe(false);
    act(() => hook.result.current.sendNew(text));
  }
  expect(hook.pending()).toEqual(second);
  expect(hook.client.getQueryData(hook.historyKey)).toEqual([
    { input: original, result: firstProof },
  ]);
  expect(axios.post).toHaveBeenCalledTimes(2);
  expect(hook.result.current.canSendNew('Third different message')).toBe(true);
});

test('POST uncertain is not GET proof and does not auto-check or auto-retry', async () => {
  jest.spyOn(axios, 'post').mockImplementation(async (_url, body?: unknown) => {
    if (typeof body !== 'string') throw new Error('EXPECTED_SERIALIZED_REQUEST');
    const input = JSON.parse(body) as WhatsAppSendRequest;
    return {
      data: {
        accountId: owner.accountId,
        chatId: owner.chatId,
        clientRequestId: input.clientRequestId,
        status: 'uncertain',
      },
    };
  });
  const hook = mount();
  const original = await hook.start();
  expect(hook.result.current.canSendNew('Different message')).toBe(false);
  act(() => hook.result.current.sendNew('Different message'));
  expect(hook.pending()).toEqual(original);
  expect(axios.get).not.toHaveBeenCalled();
  expect(axios.post).toHaveBeenCalledTimes(1);
});

test.each(['dispatching', 'network', 'not-found', 'account', 'chat', 'request', 'shape'])(
  'GET %s cannot unlock and revokes earlier uncertain proof',
  async (failure) => {
    const hook = mount();
    const original = await hook.start();
    await hook.prove();
    const pending = deferred<{ data: object }>();
    const saved = hook.result.current;
    jest.spyOn(axios, 'get').mockImplementation(async () => pending.promise);
    act(() => hook.result.current.recover());
    expect(hook.result.current.canSendNew('Different message')).toBe(false);
    expect(saved.canSendNew('Different message')).toBe(false);
    act(() => hook.result.current.sendNew('Different message'));
    expect(hook.pending()).toEqual(original);
    const response = {
      accountId: failure === 'account' ? 'other' : owner.accountId,
      chatId: failure === 'chat' ? 'other' : owner.chatId,
      clientRequestId: failure === 'request' ? crypto.randomUUID() : original.clientRequestId,
      status: failure === 'dispatching' ? 'dispatching' : 'uncertain',
    };
    if (failure === 'network' || failure === 'not-found') {
      const config = { headers: new AxiosHeaders() };
      jest.spyOn(axios, 'get').mockRejectedValue(
        failure === 'network'
          ? new Error('STATUS_NETWORK_FAILURE')
          : new AxiosError('STATUS_NOT_FOUND', 'ERR_BAD_REQUEST', config, undefined, {
              data: {
                success: false,
                write_allowed: false,
                retry_allowed: true,
                error_code: 'WHATSAPP_SEND_NOT_FOUND',
              },
              status: 404,
              statusText: 'Not found',
              headers: new AxiosHeaders(),
              config,
            }),
      );
      await act(async () => pending.resolve({ data: response }));
      await waitFor(() => expect(hook.result.current.isSuccess).toBe(true));
      act(() => hook.result.current.recover());
      await waitFor(() => expect(hook.result.current.isError).toBe(true));
    } else {
      await act(async () =>
        pending.resolve({ data: failure === 'shape' ? { ...response, success: true } : response }),
      );
      await waitFor(() => expect(hook.result.current.isLoading).toBe(false));
    }
    expect(hook.result.current.canSendNew('Different message')).toBe(false);
    expect(saved.canSendNew('Different message')).toBe(false);
    act(() => saved.sendNew('Different message'));
    act(() => hook.result.current.sendNew('Different message'));
    expect(hook.pending()).toEqual(original);
    expect(hook.client.getQueryData(hook.historyKey)).toBeUndefined();
    expect(axios.post).toHaveBeenCalledTimes(1);
  },
);

test.each(['manualSend', 'connections', 'unlinked'])(
  'fresh-message action requires %s availability even with GET proof',
  async (condition) => {
    const hook = mount();
    const original = await hook.start();
    await hook.prove();
    act(() => {
      if (condition === 'unlinked')
        hook.client.setQueryData(hook.connectionKey, { verifiedConnected: false });
      else
        hook.client.setQueryData(hook.featureKey, {
          connections: condition !== 'connections',
          manualSend: condition !== 'manualSend',
        });
    });
    expect(hook.result.current.canSendNew('Different message')).toBe(false);
    act(() => hook.result.current.sendNew('Different message'));
    expect(hook.pending()).toEqual(original);
    expect(axios.post).toHaveBeenCalledTimes(1);
  },
);

test.each(['accountId', 'chatId', 'userId'] as const)(
  'changing %s retires saved actions and prevents cross-scope proof/history',
  async (field) => {
    const hook = mount();
    const original = await hook.start();
    await hook.prove();
    const saved = hook.result.current;
    hook.rerender({ ...owner, [field]: 'other' });
    expect(hook.result.current.data).toBeUndefined();
    expect(hook.result.current.canSendNew('Different message')).toBe(false);
    expect(hook.result.current.uncertainHistory).toEqual([]);
    expect(saved.canSendNew('Different message')).toBe(false);
    expect(() => saved.sendNew('Different message')).toThrow('WHATSAPP_SEND_RETIRED');
    expect(hook.pending()).toEqual(original);
    expect(axios.post).toHaveBeenCalledTimes(1);
  },
);

test.each(['chat', 'logout'])('late GET after %s cannot authorize a new send', async (change) => {
  const hook = mount();
  const original = await hook.start();
  const pending = deferred<{ data: object }>();
  jest.spyOn(axios, 'get').mockReturnValue(pending.promise);
  act(() => hook.result.current.recover());
  if (change === 'chat') hook.rerender({ ...owner, chatId: 'other' });
  else act(() => lockActiveLeafSession());
  await act(async () =>
    pending.resolve({
      data: {
        accountId: owner.accountId,
        chatId: owner.chatId,
        clientRequestId: original.clientRequestId,
        status: 'uncertain',
      },
    }),
  );
  await waitFor(() => expect(hook.result.current.isLoading).toBe(false));
  expect(hook.result.current.data).toBeUndefined();
  expect(hook.result.current.canSendNew('Different message')).toBe(false);
  expect(hook.result.current.uncertainHistory).toEqual([]);
  expect(axios.post).toHaveBeenCalledTimes(1);
});
