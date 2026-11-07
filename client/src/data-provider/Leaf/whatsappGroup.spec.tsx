import axios from 'axios';
import { webcrypto } from 'node:crypto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import type {
  WhatsAppChatFilter,
  WhatsAppGroupInfo,
} from '../../../../packages/data-provider/src/whatsappGroup';
import {
  useWhatsAppGroupInfo,
  useWhatsAppQuotedMessage,
  whatsappMessageSchema,
} from './whatsappGroup';
import { beginLeafSession, lockActiveLeafSession } from './session';
import { useWhatsAppChats } from './whatsapp';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const clients = new Set<QueryClient>();
const group: WhatsAppGroupInfo = {
  id: 'room/a@g.us',
  name: 'Source group',
  updatedAt: '2026-10-07T01:00:00Z',
  source: 'local_wacli_store',
  participants: [{ id: 'person@s.whatsapp.net', name: 'Source name', role: 'admin' }],
};
const message = {
  id: 'quote/a',
  chatId: group.id,
  timestamp: group.updatedAt,
  fromMe: false,
  text: 'Original',
};
const base = '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats/room%2Fa%40g.us';
test('accepts both legacy messages and a separately provided reply body', () => {
  expect(whatsappMessageSchema.parse(message)).toEqual(message);
  const reply = { ...message, replyTo: { messageId: 'previous' }, replyText: 'Actual reply' };
  expect(whatsappMessageSchema.parse(reply)).toEqual(reply);
  expect(whatsappMessageSchema.parse({ ...reply, replyText: null })).toEqual({
    ...reply,
    replyText: null,
  });
});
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
beforeEach(() => beginLeafSession('user-A'));
afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
});

test('reads validated group source roles and exact quote without a broad messages lookup', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: group })
    .mockResolvedValueOnce({ data: message });
  const { wrapper } = setup();
  const { result } = renderHook(
    () => ({
      group: useWhatsAppGroupInfo('user-A', 'personal/a', group.id),
      quote: useWhatsAppQuotedMessage('user-A', 'personal/a', group.id, message.id),
    }),
    { wrapper },
  );
  await waitFor(() => expect(result.current.quote.isSuccess).toBe(true));
  expect(result.current.group.data).toEqual(group);
  expect(result.current.quote.data).toEqual(message);
  expect(get.mock.calls.map(([url]) => url)).toEqual([
    `${base}/group`,
    `${base}/messages/quote%2Fa`,
  ]);
});

test.each([
  { ...group, source: 'live' },
  { ...group, updatedAt: undefined },
  { ...group, id: 'other@g.us' },
  { ...group, participants: [{ id: 'person', role: 'owner' }] },
  { ...group, participants: [{ id: 'person', role: 'member', name: null }] },
  { ...group, participants: [{ id: '', role: 'member' }] },
  { ...group, participants: [...group.participants, ...group.participants] },
])('rejects invalid or mismatched snapshots without inventing source values %#', async (data) => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppGroupInfo('user-A', 'personal/a', group.id), {
    wrapper,
  });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
});

test.each([
  { ...message, chatId: 'other@g.us' },
  { ...message, id: 'other' },
  { ...message, replyTo: { messageId: '' } },
  { ...message, forwarded: 'true' },
  { ...message, senderName: '' },
])('rejects invalid exact-message identity or metadata %#', async (data) => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data });
  const { wrapper } = setup();
  const { result } = renderHook(
    () => useWhatsAppQuotedMessage('user-A', 'personal/a', group.id, message.id),
    { wrapper },
  );
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
});

test('missing quote remains an error and never substitutes a message list', async () => {
  const get = jest.spyOn(axios, 'get').mockRejectedValue(new Error('WHATSAPP_MESSAGE_NOT_FOUND'));
  const { wrapper } = setup();
  const { result } = renderHook(
    () => useWhatsAppQuotedMessage('user-A', 'personal/a', group.id, message.id),
    { wrapper },
  );
  await waitFor(() => expect(result.current.error?.message).toBe('WHATSAPP_MESSAGE_NOT_FOUND'));
  expect(result.current.data).toBeUndefined();
  expect(get).toHaveBeenCalledTimes(1);
  expect(get.mock.calls[0][0]).toBe(`${base}/messages/quote%2Fa`);
});

test('group snapshot empty members remains source-empty; direct chat never requests group info', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValue({ data: { ...group, name: undefined, participants: [] } });
  const { wrapper } = setup();
  const { result, rerender } = renderHook(
    ({ chat }) => useWhatsAppGroupInfo('user-A', 'personal/a', chat),
    { wrapper, initialProps: { chat: group.id } },
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data?.participants).toEqual([]);
  expect(result.current.data?.name).toBeUndefined();
  rerender({ chat: 'person@s.whatsapp.net' });
  expect(result.current.data).toBeUndefined();
  expect(get).toHaveBeenCalledTimes(1);
});

test.each(['group', 'quote'] as const)(
  'retires %s reads on account switch, drawer close and logout; late data cannot enter a renewed owner cache',
  async (kind) => {
    const pending: Array<(response: { data: typeof group | typeof message }) => void> = [];
    const get = jest.spyOn(axios, 'get').mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push(resolve);
        }),
    );
    const { client, wrapper } = setup();
    const { result, rerender } = renderHook(
      ({ account, enabled }) =>
        kind === 'group'
          ? useWhatsAppGroupInfo('user-A', account, group.id, enabled)
          : useWhatsAppQuotedMessage('user-A', account, group.id, enabled ? message.id : undefined),
      { wrapper, initialProps: { account: 'first', enabled: true } },
    );
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    const firstSignal = get.mock.calls[0][1]?.signal;
    rerender({ account: 'second', enabled: true });
    expect(firstSignal?.aborted).toBe(true);
    expect(result.current.data).toBeUndefined();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    const secondSignal = get.mock.calls[1][1]?.signal;
    rerender({ account: 'second', enabled: false });
    expect(secondSignal?.aborted).toBe(true);
    rerender({ account: 'second', enabled: true });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(3));
    const logoutSignal = get.mock.calls[2][1]?.signal;
    act(() => lockActiveLeafSession());
    expect(logoutSignal?.aborted).toBe(true);
    expect(result.current.data).toBeUndefined();
    get.mockResolvedValue({ data: kind === 'group' ? group : message });
    act(() => beginLeafSession('user-A'));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    await act(async () => {
      for (const resolve of pending)
        resolve({
          data:
            kind === 'group'
              ? { ...group, name: 'Retired private name' }
              : { ...message, text: 'Retired private name' },
        });
    });
    expect(
      JSON.stringify(
        client
          .getQueryCache()
          .getAll()
          .map((query) => query.state.data),
      ),
    ).not.toContain('Retired private name');
  },
);

test('kind filters are server requests across pages, preserve search and reset cursor identity', async () => {
  const chat = (id: string) => ({ id, lastMessageAt: group.updatedAt, mode: null });
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: { items: [chat('a@g.us')], nextCursor: 'opaque/+' } })
    .mockResolvedValueOnce({ data: { items: [chat('b@g.us')], nextCursor: null } })
    .mockResolvedValueOnce({ data: { items: [chat('person@s.whatsapp.net')], nextCursor: null } })
    .mockResolvedValue({ data: { items: [chat('all')], nextCursor: null } });
  const { wrapper } = setup();
  const { result, rerender } = renderHook(
    ({ filter }: { filter: WhatsAppChatFilter }) =>
      useWhatsAppChats('user-A', 'personal/a', false, 'Source name', filter),
    { wrapper, initialProps: { filter: 'group' } },
  );
  await waitFor(() => expect(result.current.hasNextPage).toBe(true));
  await act(async () => {
    await result.current.fetchNextPage();
  });
  await waitFor(() => expect(result.current.data?.pages).toHaveLength(2));
  rerender({ filter: 'direct' });
  expect(result.current.data).toBeUndefined();
  await waitFor(() =>
    expect(result.current.data?.pages[0].items[0].id).toBe('person@s.whatsapp.net'),
  );
  expect(result.current.data?.pageParams).toEqual([undefined]);
  rerender({ filter: 'all' });
  await waitFor(() => expect(result.current.data?.pages[0].items[0].id).toBe('all'));
  expect(get.mock.calls.map(([url]) => url)).toEqual([
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats?search=Source%20name&kind=group',
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats?cursor=opaque%2F%2B&search=Source%20name&kind=group',
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats?search=Source%20name&kind=direct',
    '/api/auth/leaf/whatsapp/accounts/personal%2Fa/chats?search=Source%20name',
  ]);
});
