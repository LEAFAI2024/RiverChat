import { webcrypto } from 'node:crypto';
import axios from 'axios';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type {
  WhatsAppContact,
  WhatsAppContactsPage,
} from '../../../../packages/data-provider/src/contacts';
import { beginLeafSession, captureLeafSession, lockActiveLeafSession } from './session';
import { useWhatsAppContacts, whatsappContactPath } from './contacts';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const clients = new Set<QueryClient>();
const contact: WhatsAppContact = {
  id: '60123456789@s.whatsapp.net',
  accountId: 'personal/a',
  source: 'whatsapp',
  scope: 'personal',
  names: { full_name: 'Source person', push_name: 'Profile name' },
  displayName: 'Source person',
  nameSource: 'full_name',
  phone: '+60123456789',
  updatedAt: '2026-10-07T01:00:00Z',
};
const page: WhatsAppContactsPage = {
  items: [contact],
  nextCursor: 'next/page+1',
  sourceReadAt: '2026-10-07T02:00:00Z',
};
function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  return {
    client,
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  };
}
beforeEach(() => beginLeafSession('user-A'));
afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test('encodes account/query/cursor and explicitly traverses more than 100 contacts', async () => {
  const chunk = (start: number, nextCursor: string | null) => ({
    ...page,
    items: Array.from({ length: 60 }, (_, index) => ({
      ...contact,
      id: `${start + index}@s.whatsapp.net`,
    })),
    nextCursor,
  });
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: chunk(1000, 'next/page+1') })
    .mockResolvedValueOnce({ data: chunk(2000, 'third/page') })
    .mockResolvedValueOnce({ data: chunk(3000, null) });
  const { wrapper } = setup();
  const { result } = renderHook(
    () => useWhatsAppContacts('user-A', contact.accountId, '報價_% &'),
    { wrapper },
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  const url = new URL(String(get.mock.calls[0][0]), 'https://local.test');
  expect(url.pathname).toBe('/api/auth/leaf/whatsapp/accounts/personal%2Fa/contacts');
  expect(url.searchParams.get('query')).toBe('報價_% &');
  expect(url.searchParams.has('cursor')).toBe(false);
  expect(get).toHaveBeenCalledTimes(1);
  await act(async () => {
    await result.current.fetchNextPage();
  });
  expect(
    new URL(String(get.mock.calls[1][0]), 'https://local.test').searchParams.get('cursor'),
  ).toBe('next/page+1');
  expect(result.current.hasNextPage).toBe(true);
  await act(async () => {
    await result.current.fetchNextPage();
  });
  await waitFor(() => expect(result.current.hasNextPage).toBe(false));
  expect(result.current.data?.pages.flatMap((value) => value.items)).toHaveLength(180);
  expect(get).toHaveBeenCalledTimes(3);
});

test('immediately retires old search results, debounces server search for 200 ms and resets pagination', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: page });
  const { wrapper } = setup();
  const { result, rerender } = renderHook(
    ({ search }) => useWhatsAppContacts('user-A', contact.accountId, search),
    { wrapper, initialProps: { search: '' } },
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  const more = result.current.fetchNextPage;
  jest.useFakeTimers();
  rerender({ search: 'Ali' });
  expect(result.current.isSearchPending).toBe(true);
  expect(result.current.data).toBeUndefined();
  expect(() => more()).toThrow('WHATSAPP_CONTACTS_READ_RETIRED');
  act(() => jest.advanceTimersByTime(100));
  rerender({ search: 'Alice & 60' });
  act(() => jest.advanceTimersByTime(199));
  expect(get).toHaveBeenCalledTimes(1);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(1);
  });
  expect(get).toHaveBeenCalledTimes(2);
  const url = new URL(String(get.mock.calls[1][0]), 'https://local.test');
  expect(url.searchParams.get('query')).toBe('Alice & 60');
  expect(url.searchParams.has('cursor')).toBe(false);
  await waitFor(() => expect(result.current.data?.pages).toHaveLength(1));
  jest.useRealTimers();
});

test('clears previous account cache, cancels delayed reads, and retires retained handlers', async () => {
  let finish: ((value: { data: WhatsAppContactsPage }) => void) | undefined;
  const get = jest
    .spyOn(axios, 'get')
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce({
      data: {
        ...page,
        items: [
          {
            ...contact,
            accountId: 'second/b',
            displayName: 'Other person',
            names: { full_name: 'Other person' },
          },
        ],
      },
    });
  const { client, wrapper } = setup();
  const { result, rerender } = renderHook(
    ({ accountId }) => useWhatsAppContacts('user-A', accountId),
    { wrapper, initialProps: { accountId: contact.accountId } },
  );
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
  const staleRefetch = result.current.refetch;
  const staleCheck = result.current.assertCurrent;
  const signal = get.mock.calls[0][1]?.signal;
  rerender({ accountId: 'second/b' });
  expect(signal?.aborted).toBe(true);
  expect(result.current.data).toBeUndefined();
  expect(() => staleRefetch()).toThrow('WHATSAPP_CONTACTS_READ_RETIRED');
  expect(() => staleCheck()).toThrow('WHATSAPP_CONTACTS_READ_RETIRED');
  await waitFor(() =>
    expect(result.current.data?.pages[0].items[0].displayName).toBe('Other person'),
  );
  await act(async () => {
    finish?.({ data: page });
  });
  expect(
    client
      .getQueryCache()
      .findAll([
        'leaf-contacts',
        'user-A',
        captureLeafSession('user-A').generation,
        contact.accountId,
      ]),
  ).toHaveLength(0);
  expect(result.current.data?.pages[0].items[0].accountId).toBe('second/b');
});

test('uses 30s freshness and 5min retention; logout clears even after the page unmounts', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: page });
  const { wrapper, client } = setup();
  const first = renderHook(() => useWhatsAppContacts('user-A', contact.accountId), { wrapper });
  await waitFor(() => expect(first.result.current.isSuccess).toBe(true));
  const cached = client.getQueryCache().findAll(['leaf-contacts'])[0];
  expect('staleTime' in cached.options && cached.options.staleTime).toBe(30_000);
  expect(cached.options.cacheTime).toBe(300_000);
  const check = first.result.current.assertCurrent;
  first.unmount();
  expect(() => check()).toThrow('WHATSAPP_CONTACTS_READ_RETIRED');
  const second = renderHook(() => useWhatsAppContacts('user-A', contact.accountId), { wrapper });
  expect(second.result.current.data?.pages[0].items).toEqual([contact]);
  expect(get).toHaveBeenCalledTimes(1);
  second.unmount();
  expect(client.getQueryCache().findAll(['leaf-contacts'])).toHaveLength(1);
  act(() => lockActiveLeafSession());
  expect(client.getQueryCache().findAll(['leaf-contacts'])).toHaveLength(0);
});

test('same-user relogin changes generation and different users cannot reuse scoped contacts', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: page });
  const { wrapper, client } = setup();
  const { result, rerender } = renderHook(
    ({ userId }) => useWhatsAppContacts(userId, contact.accountId),
    { wrapper, initialProps: { userId: 'user-A' } },
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  const firstGeneration = captureLeafSession('user-A').generation;
  const check = result.current.assertCurrent;
  act(() => lockActiveLeafSession());
  expect(result.current.data).toBeUndefined();
  expect(() => check()).toThrow('LEAF_CACHE_LOCKED');
  act(() => beginLeafSession('user-A'));
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  expect(captureLeafSession('user-A').generation).not.toBe(firstGeneration);
  act(() => beginLeafSession('user-B'));
  expect(result.current.data).toBeUndefined();
  rerender({ userId: 'user-B' });
  await waitFor(() => expect(get).toHaveBeenCalledTimes(3));
  expect(
    client
      .getQueryCache()
      .findAll(['leaf-contacts', 'user-A'])
      .every((query) => query.state.data === undefined),
  ).toBe(true);
});

test('logout blocks a delayed response and fresh reads until a verified session exists', async () => {
  let finish: ((value: { data: WhatsAppContactsPage }) => void) | undefined;
  const get = jest.spyOn(axios, 'get').mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { wrapper, client } = setup();
  const { result } = renderHook(() => useWhatsAppContacts('user-A', contact.accountId), {
    wrapper,
  });
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
  act(() => lockActiveLeafSession());
  await act(async () => {
    finish?.({ data: page });
  });
  expect(result.current.data).toBeUndefined();
  expect(
    client
      .getQueryCache()
      .findAll(['leaf-contacts'])
      .every((query) => query.state.data === undefined),
  ).toBe(true);
  expect(() => result.current.refetch()).toThrow('LEAF_CACHE_LOCKED');
  expect(get).toHaveBeenCalledTimes(1);
});

test.each([
  null,
  {},
  { ...page, items: null },
  { ...page, items: [{ ...contact, id: '' }] },
  { ...page, items: [{ ...contact, id: 'room@g.us' }] },
  { ...page, items: [{ ...contact, accountId: 'other' }] },
  { ...page, items: [{ ...contact, source: 'google' }] },
  { ...page, items: [{ ...contact, scope: 'community' }] },
  { ...page, items: [{ ...contact, names: null }] },
  { ...page, items: [{ ...contact, names: { full_name: '' } }] },
  { ...page, items: [{ ...contact, names: { full_name: 'Source person', made_up: 'Name' } }] },
  { ...page, items: [{ ...contact, nameSource: 'invented' }] },
  { ...page, items: [{ ...contact, displayName: 'Other name' }] },
  { ...page, items: [{ ...contact, displayName: undefined }] },
  { ...page, items: [{ ...contact, names: { full_name: contact.id }, displayName: contact.id }] },
  { ...page, items: [{ ...contact, phone: null }] },
  { ...page, items: [{ ...contact, phone: ' ' }] },
  { ...page, items: [{ ...contact, updatedAt: 'yesterday' }] },
  { ...page, items: [{ ...contact, updatedAt: '2026-02-30T01:00:00Z' }] },
  { ...page, items: [{ ...contact, names: { full_name: 'bad\0name' } }] },
  { ...page, items: [{ ...contact, phone: 'bad\0phone' }] },
  { ...page, items: [contact, contact] },
  { ...page, nextCursor: '' },
  { ...page, nextCursor: ' ' },
  { ...page, nextCursor: 123 },
  { ...page, sourceReadAt: 'yesterday' },
  { ...page, nextCursor: undefined },
  { ...page, extra: 'unverified' },
])('fails closed for invalid payload %#', async (data) => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppContacts('user-A', contact.accountId), {
    wrapper,
  });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
});

test.each(['repeat', 'cycle', 'duplicate'])('fails closed on %s pagination', async (kind) => {
  const get = jest.spyOn(axios, 'get').mockResolvedValueOnce({ data: page });
  if (kind === 'repeat')
    get.mockResolvedValueOnce({ data: { ...page, items: [], nextCursor: page.nextCursor } });
  if (kind === 'duplicate') get.mockResolvedValueOnce({ data: { ...page, nextCursor: null } });
  if (kind === 'cycle') {
    get.mockResolvedValueOnce({ data: { ...page, items: [], nextCursor: 'third' } });
    get.mockResolvedValueOnce({ data: { ...page, items: [], nextCursor: page.nextCursor } });
  }
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppContacts('user-A', contact.accountId), {
    wrapper,
  });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  await act(async () => {
    await result.current.fetchNextPage();
  });
  if (kind === 'cycle')
    await act(async () => {
      await result.current.fetchNextPage();
    });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.data).toBeUndefined();
});

test('unselected account performs no read; source failures remain errors and allow explicit retry', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockRejectedValueOnce(new Error('SOURCE_UNAVAILABLE'))
    .mockResolvedValueOnce({ data: { ...page, items: [], nextCursor: null } });
  const { wrapper } = setup();
  const { result, rerender } = renderHook(
    ({ accountId }) => useWhatsAppContacts('user-A', accountId),
    { wrapper, initialProps: { accountId: '' } },
  );
  expect(get).not.toHaveBeenCalled();
  rerender({ accountId: contact.accountId });
  await waitFor(() => expect(result.current.error?.message).toBe('SOURCE_UNAVAILABLE'));
  expect(result.current.data).toBeUndefined();
  expect(get).toHaveBeenCalledTimes(1);
  await act(async () => {
    await result.current.refetch();
  });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data?.pages[0].items).toEqual([]);
});

test('preserves formatted source phone and blank raw names without inventing a display name', async () => {
  const value: WhatsAppContact = {
    ...contact,
    names: { alias: '', full_name: '  ' },
    displayName: undefined,
    nameSource: undefined,
    phone: '+60 111-111-111',
  };
  jest.spyOn(axios, 'get').mockResolvedValue({ data: { ...page, items: [value] } });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppContacts('user-A', contact.accountId), {
    wrapper,
  });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data?.pages[0].items).toEqual([value]);
});

test.each([
  {
    ...contact,
    names: { alias: contact.id, full_name: 'Actual human name' },
    displayName: 'Actual human name',
    nameSource: 'full_name' as const,
  },
  {
    ...contact,
    names: { alias: contact.id, full_name: '1098765432@lid', push_name: '  ' },
    displayName: undefined,
    nameSource: undefined,
  },
])('roundtrips JID raw names with a lower human name or no display name %#', async (value) => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data: { ...page, items: [value] } });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppContacts('user-A', contact.accountId), {
    wrapper,
  });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  const loaded = result.current.data!.pages[0].items[0];
  expect(loaded).toEqual(value);
  expect(loaded.names.alias).toBe(contact.id);
  const path = new URL(whatsappContactPath(loaded, contact.accountId), 'https://local.test');
  expect(path.searchParams.get('accountId')).toBe(contact.accountId);
  expect(path.searchParams.get('chatId')).toBe(contact.id);
});

test('disabling account authorization clears cache; re-enabling still clears it on later logout', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: page });
  const { wrapper, client } = setup();
  const { result, rerender, unmount } = renderHook(
    ({ enabled }) => useWhatsAppContacts('user-A', contact.accountId, '', enabled),
    { wrapper, initialProps: { enabled: true } },
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  rerender({ enabled: false });
  expect(result.current.data).toBeUndefined();
  expect(client.getQueryCache().findAll(['leaf-contacts'])).toHaveLength(0);
  rerender({ enabled: true });
  await waitFor(() => expect(result.current.data?.pages[0].items).toEqual([contact]));
  expect(get).toHaveBeenCalledTimes(2);
  unmount();
  act(() => lockActiveLeafSession());
  expect(client.getQueryCache().findAll(['leaf-contacts'])).toHaveLength(0);
});

test.each([
  'alias',
  'system_name',
  'full_name',
  'push_name',
  'business_name',
  'first_name',
] as const)('accepts and preserves actual %s name provenance', async (source) => {
  const value: WhatsAppContact = {
    ...contact,
    names: { [source]: ' Raw source name ' },
    displayName: ' Raw source name ',
    nameSource: source,
  };
  jest.spyOn(axios, 'get').mockResolvedValue({ data: { ...page, items: [value] } });
  const { wrapper } = setup();
  const { result } = renderHook(() => useWhatsAppContacts('user-A', contact.accountId), {
    wrapper,
  });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data?.pages[0].items).toEqual([value]);
});

test.each([
  contact,
  {
    ...contact,
    id: '1029384756@lid',
    names: {},
    displayName: undefined,
    nameSource: undefined,
    phone: undefined,
  },
  { ...contact, names: {}, displayName: undefined, nameSource: undefined },
])('opens exact immutable JID for named, LID and telephone-only contacts %#', (value) => {
  const url = new URL(whatsappContactPath(value, contact.accountId), 'https://local.test');
  expect(url.pathname).toBe('/whatsapp');
  expect(url.searchParams.get('accountId')).toBe(contact.accountId);
  expect(url.searchParams.get('chatId')).toBe(value.id);
  expect(() => whatsappContactPath(value, 'other-account')).toThrow(
    'WHATSAPP_CONTACT_SCOPE_INVALID',
  );
});
