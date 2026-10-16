import { webcrypto } from 'node:crypto';
import axios from 'axios';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type {
  ContactInteraction,
  ContactSourceLink,
  ContactInteractionsPage,
} from '../../../../packages/data-provider/src/contacts';
import { beginLeafSession, captureLeafSession, lockActiveLeafSession } from './session';
import { useContactReferences } from './contactReferences';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const clients = new Set<QueryClient>();
const link: ContactSourceLink = {
  contactId: '12345678-1234-4234-8234-123456789abc',
  accountId: 'personal/a',
  jid: '60123456789@s.whatsapp.net',
  source: 'whatsapp',
  scope: 'personal',
};
const interaction: ContactInteraction = {
  interactionId: '22345678-1234-4234-8234-123456789abc',
  contactId: link.contactId,
  accountId: link.accountId,
  chatId: link.jid,
  messageId: 'source/message+1',
  timestamp: '2026-10-07T01:00:00+08:00',
  source: 'whatsapp',
  scope: 'personal',
};
const page: ContactInteractionsPage = { items: [interaction], nextCursor: 'next/page+1' };
const initialProps = { userId: 'user-A', accountId: link.accountId, jid: link.jid, enabled: true };
function deferred<T>() {
  let complete!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    complete = resolve;
  });
  return { promise, complete };
}
function mount(props = initialProps) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return {
    client,
    ...renderHook(
      ({ userId, accountId, jid, enabled }) =>
        useContactReferences(userId, accountId, jid, enabled),
      { wrapper, initialProps: props },
    ),
  };
}
function serve(data = page) {
  const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: link });
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data });
  return { post, get };
}
beforeEach(() => beginLeafSession('user-A'));
afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
});

test('automatically resolves exact encoded source with body {}, gates GET and scopes its query to the session/contact UUID', async () => {
  const pending = deferred<{ data: ContactSourceLink }>();
  const { post, get } = serve();
  post.mockReturnValueOnce(pending.promise);
  const { result, client } = mount();
  expect(result.current.isLoading).toBe(true);
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  expect(post.mock.calls[0][0]).toBe(
    '/api/auth/leaf/contacts/accounts/personal%2Fa/contacts/60123456789%40s.whatsapp.net/resolve',
  );
  expect(post.mock.calls[0][1]).toBe('{}');
  expect(get).not.toHaveBeenCalled();
  await act(async () => pending.complete({ data: link }));
  await waitFor(() => expect(result.current.data?.pages[0]).toEqual(page));
  expect(get.mock.calls[0][0]).toBe(
    '/api/auth/leaf/contacts/accounts/personal%2Fa/contacts/60123456789%40s.whatsapp.net/interactions',
  );
  expect(
    client
      .getQueryCache()
      .findAll(['leaf-contact-references'])
      .map((query) => query.queryKey),
  ).toContainEqual([
    'leaf-contact-references',
    'user-A',
    captureLeafSession('user-A').generation,
    link.accountId,
    link.jid,
    'interactions',
    link.contactId,
  ]);
  expect(post).toHaveBeenCalledTimes(1);
});

test('explicit paging encodes cursor, preserves actual timestamps and stops at null', async () => {
  const { post, get } = serve();
  get.mockResolvedValueOnce({ data: page }).mockResolvedValueOnce({
    data: {
      items: [
        {
          ...interaction,
          interactionId: '32345678-1234-4234-8234-123456789abc',
          messageId: 'message-2',
        },
      ],
      nextCursor: null,
    },
  });
  const { result } = mount();
  await waitFor(() => expect(result.current.hasNextPage).toBe(true));
  expect(get).toHaveBeenCalledTimes(1);
  await act(async () => {
    await result.current.fetchNextPage();
  });
  await waitFor(() => expect(result.current.hasNextPage).toBe(false));
  expect(get.mock.calls[1][0]).toContain('?cursor=next%2Fpage%2B1');
  expect(result.current.data?.pages.flatMap((value) => value.items)).toHaveLength(2);
  expect(result.current.data?.pages[0].items[0].timestamp).toBe(interaction.timestamp);
  expect(post).toHaveBeenCalledTimes(1);
});

test.each(['resolve', 'history'])(
  '%s failure never invents empty data or automatically retries; explicit retry succeeds',
  async (stage) => {
    const { post, get } = serve({ items: [], nextCursor: null });
    if (stage === 'resolve') post.mockRejectedValueOnce(new Error('RESOLVE_FAILED'));
    else get.mockRejectedValueOnce(new Error('HISTORY_FAILED'));
    const { result } = mount();
    await waitFor(() =>
      expect(result.current.error?.message).toBe(
        stage === 'resolve' ? 'RESOLVE_FAILED' : 'HISTORY_FAILED',
      ),
    );
    expect(result.current.data).toBeUndefined();
    expect(post).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(stage === 'resolve' ? 0 : 1);
    await act(async () => {
      await result.current.retry();
    });
    await waitFor(() => expect(result.current.data?.pages[0].items).toEqual([]));
    expect(post).toHaveBeenCalledTimes(stage === 'resolve' ? 2 : 1);
  },
);

test.each([
  null,
  {},
  { ...link, contactId: '' },
  { ...link, contactId: 'not-a-uuid' },
  { ...link, accountId: 'other' },
  { ...link, jid: 'other@lid' },
  { ...link, jid: '60123456789@lid' },
  { ...link, source: 'google' },
  { ...link, scope: 'community' },
  { ...link, extra: 'unverified' },
])('invalid source link %# blocks GET and reports failure', async (data) => {
  const { post, get } = serve();
  post.mockResolvedValue({ data });
  const { result } = mount();
  await waitFor(() => expect(result.current.error).toBeTruthy());
  expect(result.current.data).toBeUndefined();
  expect(result.current.link).toBeUndefined();
  expect(get).not.toHaveBeenCalled();
  expect(post).toHaveBeenCalledTimes(1);
});

test.each([
  null,
  {},
  { ...page, items: null },
  { ...page, nextCursor: undefined },
  { ...page, nextCursor: '' },
  { ...page, nextCursor: ' ' },
  { ...page, nextCursor: 1 },
  { ...page, extra: 'unverified' },
  ...[
    { interactionId: 'not-a-uuid' },
    { contactId: 'not-a-uuid' },
    { contactId: '42345678-1234-4234-8234-123456789abc' },
    { accountId: 'other' },
    { chatId: '60123456789@lid' },
    { messageId: '' },
    { messageId: ' ' },
    { messageId: 'bad\0id' },
    { timestamp: 'yesterday' },
    { timestamp: '2026-02-30T01:00:00Z' },
    { source: 'google' },
    { scope: 'community' },
    { extra: 'unverified' },
  ].map((fields) => ({ ...page, items: [{ ...interaction, ...fields }] })),
])('invalid interaction payload %# fails closed', async (data) => {
  const { get } = serve();
  get.mockResolvedValue({ data });
  const { result } = mount();
  await waitFor(() => expect(result.current.error).toBeTruthy());
  expect(result.current.data).toBeUndefined();
  expect(get).toHaveBeenCalledTimes(1);
});

test.each(['repeat', 'cycle', 'id', 'message', 'same-page'])(
  'rejects %s cursor/row duplication without presenting cached rows as success',
  async (kind) => {
    const { get } = serve();
    get.mockResolvedValueOnce({
      data: kind === 'same-page' ? { ...page, items: [interaction, interaction] } : page,
    });
    const more = {
      ...interaction,
      interactionId: '32345678-1234-4234-8234-123456789abc',
      messageId: 'message-2',
    };
    const { result } = mount();
    if (kind !== 'same-page') {
      await waitFor(() => expect(result.current.data).toBeDefined());
      const item = kind === 'id' ? { ...more, interactionId: interaction.interactionId } : more;
      if (kind === 'message') item.messageId = interaction.messageId;
      get.mockResolvedValueOnce({
        data: { items: [item], nextCursor: kind === 'repeat' ? page.nextCursor : 'third' },
      });
      await act(async () => {
        await result.current.fetchNextPage();
      });
      if (kind === 'cycle') {
        get.mockResolvedValueOnce({ data: { items: [], nextCursor: page.nextCursor } });
        await act(async () => {
          await result.current.fetchNextPage();
        });
      }
    }
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.data).toBeUndefined();
  },
);

test.each(['account', 'contact', 'user'])(
  '%s switch rejects late resolve even after A to B to A and retires old controls',
  async (kind) => {
    const old = deferred<{ data: ContactSourceLink }>();
    const { post, get } = serve();
    post.mockReturnValueOnce(old.promise);
    const { result, rerender } = mount();
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    const retry = result.current.retry;
    const more = result.current.fetchNextPage;
    const next = { ...initialProps };
    if (kind === 'account') next.accountId = 'second/b';
    if (kind === 'contact') next.jid = '1098765432@lid';
    if (kind === 'user') {
      act(() => beginLeafSession('user-B'));
      next.userId = 'user-B';
    }
    post.mockImplementation(async (url) => ({
      data: {
        ...link,
        accountId: new URL(String(url), 'http://local').pathname.includes('second%2Fb')
          ? 'second/b'
          : link.accountId,
        jid: String(url).includes('1098765432') ? next.jid : link.jid,
      },
    }));
    get.mockImplementation(async (url) => ({
      data: {
        items: [
          {
            ...interaction,
            messageId: 'current',
            accountId: String(url).includes('second%2Fb') ? next.accountId : link.accountId,
            chatId: String(url).includes('1098765432') ? next.jid : link.jid,
          },
        ],
        nextCursor: null,
      },
    }));
    rerender(next);
    expect(result.current.data).toBeUndefined();
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    if (kind === 'user') act(() => beginLeafSession('user-A'));
    rerender(initialProps);
    await waitFor(() => expect(result.current.data?.pages[0].items[0].messageId).toBe('current'));
    await act(async () => old.complete({ data: link }));
    expect(result.current.data?.pages[0].items[0].messageId).toBe('current');
    expect(() => retry()).toThrow();
    expect(() => more()).toThrow();
    expect(post).toHaveBeenCalledTimes(3);
  },
);

test.each(['account', 'contact', 'disabled', 'logout', 'unmount'])(
  '%s retires pending history and clears rows from the retired cache',
  async (kind) => {
    const pending = deferred<{ data: ContactInteractionsPage }>();
    const { get } = serve();
    get.mockReturnValueOnce(pending.promise);
    const { result, rerender, unmount, client } = mount();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    const more = result.current.fetchNextPage;
    const retry = result.current.retry;
    if (kind === 'logout') act(() => lockActiveLeafSession());
    else if (kind === 'unmount') unmount();
    else {
      const next = { ...initialProps };
      if (kind === 'account') next.accountId = 'second/b';
      if (kind === 'contact') next.jid = '1098765432@lid';
      if (kind === 'disabled') next.enabled = false;
      rerender(next);
    }
    await act(async () => pending.complete({ data: page }));
    if (kind !== 'unmount') expect(result.current.data).toBeUndefined();
    expect(
      client
        .getQueryCache()
        .findAll([
          'leaf-contact-references',
          'user-A',
          captureLeafSession('user-A').generation,
          link.accountId,
          link.jid,
        ])
        .every((query) => query.state.data === undefined),
    ).toBe(true);
    expect(() => more()).toThrow();
    expect(() => retry()).toThrow();
    if (kind === 'logout' || kind === 'unmount' || kind === 'disabled')
      expect(client.getQueryCache().findAll(['leaf-contact-references'])).toHaveLength(0);
  },
);

test('logout clears loaded and unmounted history and a new session resolves again', async () => {
  const { post } = serve({ ...page, nextCursor: null });
  const { result, unmount, client } = mount();
  await waitFor(() => expect(result.current.data).toBeDefined());
  unmount();
  expect(client.getQueryCache().findAll(['leaf-contact-references'])).toHaveLength(0);
  act(() => lockActiveLeafSession());
  expect(client.getQueryCache().findAll(['leaf-contact-references'])).toHaveLength(0);
  act(() => beginLeafSession('user-A'));
  const fresh = mount();
  await waitFor(() => expect(fresh.result.current.data).toBeDefined());
  expect(post).toHaveBeenCalledTimes(2);
});

test('disable and re-enable retires the old resolve even with identical account/contact keys', async () => {
  const pending = deferred<{ data: ContactSourceLink }>();
  const { post, get } = serve();
  post.mockReturnValueOnce(pending.promise);
  const { result, rerender } = mount();
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  const retry = result.current.retry;
  rerender({ ...initialProps, enabled: false });
  rerender(initialProps);
  await waitFor(() => expect(result.current.data).toBeDefined());
  await act(async () =>
    pending.complete({ data: { ...link, contactId: '42345678-1234-4234-8234-123456789abc' } }),
  );
  expect(result.current.link?.contactId).toBe(link.contactId);
  expect(() => retry()).toThrow('CONTACT_REFERENCE_READ_RETIRED');
  expect(post).toHaveBeenCalledTimes(2);
  expect(get).toHaveBeenCalledTimes(1);
});

test('latest history request wins when an earlier refetch ignores its abort signal', async () => {
  const pending = deferred<{ data: ContactInteractionsPage }>();
  const { get } = serve({ ...page, nextCursor: null });
  const { result } = mount();
  await waitFor(() => expect(result.current.data).toBeDefined());
  get.mockReturnValueOnce(pending.promise);
  let previous: ReturnType<typeof result.current.retry> | undefined;
  act(() => {
    previous = result.current.retry();
  });
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  get.mockResolvedValueOnce({
    data: { items: [{ ...interaction, messageId: 'latest-message' }], nextCursor: null },
  });
  await act(async () => {
    await result.current.retry();
  });
  await waitFor(() =>
    expect(result.current.data?.pages[0].items[0].messageId).toBe('latest-message'),
  );
  await act(async () => {
    pending.complete({ data: page });
    await previous;
  });
  expect(result.current.data?.pages[0].items[0].messageId).toBe('latest-message');
  expect(result.current.error).toBeNull();
});

test.each(['logout', 'unmount'])(
  '%s retires a pending next page and removes all previously loaded rows',
  async (kind) => {
    const pending = deferred<{ data: ContactInteractionsPage }>();
    const { get } = serve();
    const { result, unmount, client } = mount();
    await waitFor(() => expect(result.current.data).toBeDefined());
    get.mockReturnValueOnce(pending.promise);
    let more: ReturnType<typeof result.current.fetchNextPage> | undefined;
    act(() => {
      more = result.current.fetchNextPage();
    });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    if (kind === 'logout') act(() => lockActiveLeafSession());
    else unmount();
    await act(async () => {
      pending.complete({
        data: {
          items: [
            {
              ...interaction,
              interactionId: '32345678-1234-4234-8234-123456789abc',
              messageId: 'retired-next-page',
            },
          ],
          nextCursor: null,
        },
      });
      await more;
    });
    expect(client.getQueryCache().findAll(['leaf-contact-references'])).toHaveLength(0);
    if (kind === 'logout') expect(result.current.data).toBeUndefined();
  },
);

test.each([
  { ...initialProps, enabled: false },
  { ...initialProps, accountId: '' },
  { ...initialProps, jid: 'group@g.us' },
  { ...initialProps, userId: 'wrong-user' },
])('invalid or disabled selection %# cannot resolve or read', async (props) => {
  const { post, get } = serve();
  const { result } = mount(props);
  await act(async () => {
    await Promise.resolve();
  });
  expect(post).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
  expect(result.current.data).toBeUndefined();
  expect(() => result.current.retry()).toThrow();
});
