import axios from 'axios';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beginLeafSession, lockActiveLeafSession } from './session';
import { useWhatsAppFailedSends } from './whatsappFailures';

const userId = 'failure-history-user';
const accountId = 'account/a';
const chatId = '60123456789@s.whatsapp.net';
const id = '92b02225-3420-49e5-bc71-191846926db4';
const item = {
  clientRequestId: id,
  chatId,
  text: 'unsent',
  hasAttachment: false,
  retryPending: false,
  rejectedAt: '2026-11-07T01:00:00.000Z',
};

beforeEach(() => {
  beginLeafSession(userId);
  jest.spyOn(axios, 'get').mockResolvedValue({ data: { items: [item], nextCursor: null } });
  jest.spyOn(axios, 'delete').mockResolvedValue({ data: { success: true } });
});

afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  jest.restoreAllMocks();
});

function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return {
    client,
    ...renderHook(() => useWhatsAppFailedSends(userId, accountId, chatId), { wrapper }),
  };
}

test('reads the scoped failed message and dismisses only its own request', async () => {
  const hook = mount();
  await waitFor(() =>
    expect({
      status: hook.result.current.pages.status,
      error: hook.result.current.pages.error,
    }).toEqual({ status: 'success', error: null }),
  );
  await waitFor(() => expect(hook.result.current.pages.data?.pages[0].items).toEqual([item]));
  expect(axios.get).toHaveBeenCalledWith(
    expect.stringContaining(
      '/accounts/account%2Fa/failed-sends?chatId=60123456789%40s.whatsapp.net',
    ),
    expect.anything(),
  );
  jest.spyOn(axios, 'get').mockResolvedValue({ data: { items: [], nextCursor: null } });
  await act(async () => hook.result.current.dismiss.mutateAsync(id));
  expect(axios.delete).toHaveBeenCalledWith(
    expect.stringContaining(
      `/accounts/account%2Fa/failed-sends/${id}?chatId=60123456789%40s.whatsapp.net`,
    ),
  );
  await waitFor(() => expect(hook.result.current.pages.data?.pages[0].items).toEqual([]));
  hook.client.clear();
});

test('rejects a response containing a message from a different chat', async () => {
  jest
    .spyOn(axios, 'get')
    .mockResolvedValue({ data: { items: [{ ...item, chatId: 'other' }], nextCursor: null } });
  const hook = mount();
  await waitFor(() => expect(hook.result.current.pages.isError).toBe(true));
  expect(hook.result.current.pages.data).toBeUndefined();
  hook.client.clear();
});

test('retains the original forward reference and preview fingerprint', async () => {
  const forward = {
    chatId: '60111222333@s.whatsapp.net',
    messageId: 'original-message',
    confirmed: true as const,
    previewFingerprint: 'a'.repeat(64),
  };
  jest
    .spyOn(axios, 'get')
    .mockResolvedValue({ data: { items: [{ ...item, text: '', forward }], nextCursor: null } });
  const hook = mount();
  await waitFor(() =>
    expect(hook.result.current.pages.data?.pages[0].items[0].forward).toEqual(forward),
  );
  hook.client.clear();
});

test('keeps the failure visible when dismissal fails', async () => {
  jest.spyOn(axios, 'delete').mockRejectedValue(new Error('synthetic failure'));
  const hook = mount();
  await waitFor(() => expect(hook.result.current.pages.data?.pages[0].items).toEqual([item]));
  await act(async () => {
    await expect(hook.result.current.dismiss.mutateAsync(id)).rejects.toThrow('synthetic failure');
  });
  expect(hook.result.current.pages.data?.pages[0].items).toEqual([item]);
  hook.client.clear();
});

test('a retry pending on another device is refreshed after it resolves', async () => {
  jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: { items: [{ ...item, retryPending: true }], nextCursor: null } })
    .mockResolvedValue({ data: { items: [], nextCursor: null } });
  const hook = mount();
  await waitFor(() =>
    expect(hook.result.current.pages.data?.pages[0].items[0].retryPending).toBe(true),
  );
  await waitFor(() => expect(hook.result.current.pages.data?.pages[0].items).toEqual([]), {
    timeout: 8000,
  });
  hook.client.clear();
}, 12000);

test('removes cached history when the active session is locked', async () => {
  const hook = mount();
  await waitFor(() => expect(hook.result.current.pages.data?.pages[0].items).toEqual([item]));
  act(() => lockActiveLeafSession());
  await waitFor(() =>
    expect(
      hook.client
        .getQueryCache()
        .getAll()
        .every((query) => query.state.data === undefined),
    ).toBe(true),
  );
  hook.client.clear();
});
