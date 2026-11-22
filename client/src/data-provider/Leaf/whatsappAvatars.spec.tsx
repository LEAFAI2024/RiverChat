import axios from 'axios';
import { webcrypto } from 'node:crypto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beginLeafSession, lockActiveLeafSession } from './session';
import { useWhatsAppAvatars } from './whatsappAvatars';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });

const dataUrl = 'data:image/png;base64,AAAA';
const avatar = (chatId: string) => ({ chatId, dataUrl });
const requestBody = (payload: unknown) => {
  const body = typeof payload === 'string' ? JSON.parse(payload) : payload;
  return body as { chatIds: string[] };
};
const deferred = <T,>() => {
  let complete!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    complete = resolve;
  });
  return { promise, complete };
};

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, cacheTime: 0 } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

beforeEach(() => beginLeafSession('user-A'));
afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  jest.restoreAllMocks();
});

test('retains successful avatar batches when another batch fails', async () => {
  const ids = Array.from({ length: 51 }, (_, index) => `${60000000000 + index}@s.whatsapp.net`);
  const post = jest.spyOn(axios, 'post').mockImplementation(async (_url, payload) => {
    const batch = requestBody(payload).chatIds;
    if (batch.length === 1) throw new Error('SECOND_AVATAR_BATCH_FAILED');
    return { data: { items: batch.map(avatar) } };
  });
  const { wrapper } = setup();
  const { result } = renderHook(
    () => useWhatsAppAvatars('user-A', 'account-A', ids),
    { wrapper },
  );

  await waitFor(() => expect(result.current.error).toBeInstanceOf(Error));
  expect(post).toHaveBeenCalledTimes(2);
  expect(result.current.data?.size).toBe(50);
  expect(result.current.data?.get(ids[0])).toBe(dataUrl);
  expect(result.current.data?.has(ids[50])).toBe(false);
});

test('does not publish a late avatar response after the active owner changes', async () => {
  const first = deferred<{ data: { items: ReturnType<typeof avatar>[] } }>();
  const idA = '60111111111@s.whatsapp.net';
  const idB = '60222222222@s.whatsapp.net';
  const post = jest.spyOn(axios, 'post').mockImplementation(async (_url, payload) => {
    const ids = requestBody(payload).chatIds;
    if (ids[0] === idA) return first.promise;
    return { data: { items: ids.map(avatar) } };
  });
  const { wrapper } = setup();
  const { result, rerender } = renderHook(
    ({ userId, chatId }: { userId: string; chatId: string }) =>
      useWhatsAppAvatars(userId, 'account-A', [chatId]),
    { wrapper, initialProps: { userId: 'user-A', chatId: idA } },
  );
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));

  act(() => {
    beginLeafSession('user-B');
    rerender({ userId: 'user-B', chatId: idB });
  });
  await waitFor(() => expect(result.current.data?.get(idB)).toBe(dataUrl));
  await act(async () => first.complete({ data: { items: [avatar(idA)] } }));

  expect(result.current.data).toEqual(new Map([[idB, dataUrl]]));
  expect(post).toHaveBeenCalledTimes(2);
});
