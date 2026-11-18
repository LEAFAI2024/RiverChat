import { webcrypto } from 'node:crypto';
import axios, { AxiosError } from 'axios';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import type {
  CommunityContactsSnapshot,
  ContactProfileDocument,
} from '../../../../packages/data-provider/src/communitycontacts';
import {
  useCommunityContacts,
  useCommunityContactProfile,
  validateCommunityContactProfile,
} from './communityContacts';
import { beginLeafSession, lockActiveLeafSession } from './session';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
let mockPermissions: Partial<Record<Permissions, boolean>>;
const mockHasAccess = jest.fn(
  ({ permission }: { permission: Permissions; permissionType: PermissionTypes }) =>
    mockPermissions[permission] === true,
);
jest.mock('~/hooks/Roles/useHasAccess', () => ({
  __esModule: true,
  default: (input: { permission: Permissions; permissionType: PermissionTypes }) =>
    mockHasAccess(input),
}));
const snapshot: CommunityContactsSnapshot = {
  sourceTool: 'get_users_by_group',
  groupId: '764',
  sourceReadAt: '2026-10-08T01:00:00.000Z',
  sourceLimit: 100,
  coverage: 'bounded_source_response',
  items: [
    {
      source: 'pms',
      scope: 'community',
      groupId: '764',
      leafUserId: '7',
      legalName: 'Legal person',
      email: 'person@example.test',
      phone: '+60 12-345',
      roles: [{ roleId: '2', name: 'Committee' }],
    },
  ],
};
const profile: ContactProfileDocument = {
  reference: {
    source: 'wiki',
    scope: 'community',
    groupId: '764',
    leafUserId: '7',
    path: 'User_Profile/user-7.md',
    sourceReadAt: '2026-10-08T02:00:00.000Z',
    sha1: 'a'.repeat(40),
    byteLength: new TextEncoder().encode('# User Profile\nVerified fixture.').byteLength,
  },
  markdown: '# User Profile\nVerified fixture.',
};
const clients = new Set<QueryClient>();
function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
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
function deferred<T>() {
  let complete!: (value: T) => void;
  let fail!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    complete = resolve;
    fail = reject;
  });
  return { promise, complete, fail };
}
beforeEach(() => {
  mockPermissions = { USE: true, READ: true };
  mockHasAccess.mockClear();
  beginLeafSession('user-A');
});
afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
});

test('GET reads only the encoded local snapshot; only explicit sync POSTs an empty body and publishes its response', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: snapshot });
  const next = { ...snapshot, sourceReadAt: '2026-10-08T02:00:00.000Z', items: [] };
  const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: next });
  const { wrapper, client } = setup();
  const { result } = renderHook(() => useCommunityContacts('user-A', snapshot.groupId), {
    wrapper,
  });
  await waitFor(() => expect(result.current.data).toEqual(snapshot));
  expect(get.mock.calls[0][0]).toBe('/api/auth/leaf/contacts/groups/764');
  expect(post).not.toHaveBeenCalled();
  const options = client.getQueryCache().findAll(['leaf-community-contacts'])[0].options;
  expect(options).toMatchObject({
    retry: false,
    staleTime: 0,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
  await act(async () => {
    await result.current.sync();
  });
  expect(post.mock.calls[0][0]).toBe('/api/auth/leaf/contacts/groups/764/sync');
  expect(post.mock.calls[0][1]).toBe('{}');
  expect(post.mock.calls[0][2]?.signal?.aborted).toBe(false);
  await waitFor(() => expect(result.current.data).toEqual(next));
  expect(result.current.syncSucceeded).toBe(true);
  expect(get).toHaveBeenCalledTimes(1);
  expect(client.getMutationCache().getAll()).toHaveLength(1);
  act(() => lockActiveLeafSession());
  expect(client.getQueryCache().findAll(['leaf-community-contacts'])).toHaveLength(0);
  expect(client.getMutationCache().getAll()).toHaveLength(0);
});

test('Wiki profile reads are on-demand, scoped to the exact Group and user, and cleared on session lock', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: profile });
  const { wrapper, client } = setup();
  const { result, rerender } = renderHook(
    ({ requested }: { requested: boolean }) =>
      useCommunityContactProfile('user-A', '764', '7', requested),
    { initialProps: { requested: false }, wrapper },
  );
  expect(get).not.toHaveBeenCalled();
  rerender({ requested: true });
  await waitFor(() => expect(result.current.data).toEqual(profile));
  expect(get).toHaveBeenCalledTimes(1);
  expect(String(get.mock.calls[0][0])).toBe('/api/auth/leaf/contacts/groups/764/profiles/7');
  expect(client.getQueryCache().findAll(['leaf-community-contact-profile'])).toHaveLength(1);
  act(() => lockActiveLeafSession());
  expect(result.current.data).toBeUndefined();
  expect(client.getQueryCache().findAll(['leaf-community-contact-profile'])).toHaveLength(0);
});

test('profile response validation rejects a different Group, user, path, or byte receipt', () => {
  expect(validateCommunityContactProfile(profile, '764', '7')).toEqual(profile);
  expect(() => validateCommunityContactProfile(profile, '765', '7')).toThrow(
    'WIKI_PROFILE_RESPONSE_INVALID',
  );
  expect(() => validateCommunityContactProfile(profile, '764', '8')).toThrow(
    'WIKI_PROFILE_RESPONSE_INVALID',
  );
  expect(() =>
    validateCommunityContactProfile(
      { ...profile, reference: { ...profile.reference, byteLength: 1 } },
      '764',
      '7',
    ),
  ).toThrow('WIKI_PROFILE_RESPONSE_INVALID');
});

test('missing GET is an explicit 404 and never invokes remote sync; explicit sync can create the snapshot', async () => {
  const missing = new AxiosError('No snapshot');
  missing.response = {
    status: 404,
    statusText: 'Not Found',
    data: { success: false, error_code: 'CONTACTS_COMMUNITY_NOT_FOUND' },
    headers: {},
    config: { headers: {} },
  } as AxiosError['response'];
  jest.spyOn(axios, 'get').mockRejectedValue(missing);
  const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: snapshot });
  const { wrapper } = setup();
  const { result } = renderHook(() => useCommunityContacts('user-A', snapshot.groupId), {
    wrapper,
  });
  await waitFor(() => expect(result.current.missing).toBe(true));
  expect(result.current.data).toBeUndefined();
  expect(post).not.toHaveBeenCalled();
  await act(async () => {
    await result.current.sync();
  });
  await waitFor(() => expect(result.current.data).toEqual(snapshot));
  expect(result.current.missing).toBe(false);
});

test('unmounted route 404 is an error, not a missing local snapshot', async () => {
  const failure = new AxiosError('Route not found');
  failure.response = {
    status: 404,
    statusText: 'Not Found',
    data: {},
    headers: {},
    config: { headers: {} },
  } as AxiosError['response'];
  jest.spyOn(axios, 'get').mockRejectedValue(failure);
  const post = jest.spyOn(axios, 'post');
  const { wrapper } = setup();
  const { result } = renderHook(() => useCommunityContacts('user-A', snapshot.groupId), {
    wrapper,
  });
  await waitFor(() => expect(result.current.error).toBe(failure));
  expect(result.current.missing).toBe(false);
  expect(post).not.toHaveBeenCalled();
});

test.each([401, 403])(
  'retains a same-scope snapshot during recheck and hides it after server permission denial %s',
  async (status) => {
    const pending = deferred<{ data: CommunityContactsSnapshot }>();
    const denied = new AxiosError(status === 401 ? 'Unauthorized' : 'Forbidden');
    denied.response = {
      status,
      statusText: status === 401 ? 'Unauthorized' : 'Forbidden',
      data: {},
      headers: {},
      config: { headers: {} },
    } as AxiosError['response'];
    const get = jest.spyOn(axios, 'get').mockResolvedValueOnce({ data: snapshot });
    const { wrapper } = setup();
    const { result } = renderHook(() => useCommunityContacts('user-A', snapshot.groupId), {
      wrapper,
    });
    await waitFor(() => expect(result.current.data).toEqual(snapshot));
    get.mockImplementationOnce(() => pending.promise);
    let recheck!: Promise<unknown>;
    act(() => {
      recheck = result.current.retry();
    });
    await waitFor(() => expect(result.current.isFetching).toBe(true));
    expect(result.current.isRechecking).toBe(true);
    expect(result.current.data).toEqual(snapshot);
    await act(async () => {
      pending.fail(denied);
      await recheck;
    });
    await waitFor(() => expect(result.current.error).toBe(denied));
    expect(result.current.isRechecking).toBe(false);
    expect(result.current.data).toBeUndefined();
  },
);

test.each([Permissions.USE, Permissions.READ])(
  'hides and removes a cached snapshot immediately when local %s permission is revoked',
  async (permission) => {
    const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: snapshot });
    const { wrapper, client } = setup();
    const { result, rerender } = renderHook(
      () => useCommunityContacts('user-A', snapshot.groupId),
      {
        wrapper,
      },
    );
    await waitFor(() => expect(result.current.data).toEqual(snapshot));
    mockPermissions[permission] = false;
    rerender();
    expect(result.current.readable).toBe(false);
    expect(result.current.data).toBeUndefined();
    expect(() => result.current.sync()).toThrow('COMMUNITY_CONTACTS_RETIRED');
    await waitFor(() =>
      expect(client.getQueryCache().findAll(['leaf-community-contacts'])).toHaveLength(0),
    );
    expect(get).toHaveBeenCalledTimes(1);
  },
);

test('hides a previously cached snapshot after an authoritative missing-snapshot response', async () => {
  const missing = new AxiosError('No snapshot');
  missing.response = {
    status: 404,
    statusText: 'Not Found',
    data: { success: false, error_code: 'CONTACTS_COMMUNITY_NOT_FOUND' },
    headers: {},
    config: { headers: {} },
  } as AxiosError['response'];
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: snapshot })
    .mockRejectedValueOnce(missing);
  const { wrapper } = setup();
  const { result } = renderHook(() => useCommunityContacts('user-A', snapshot.groupId), {
    wrapper,
  });
  await waitFor(() => expect(result.current.data).toEqual(snapshot));
  await act(async () => {
    await result.current.retry();
  });
  await waitFor(() => expect(result.current.missing).toBe(true));
  expect(result.current.data).toBeUndefined();
  expect(get).toHaveBeenCalledTimes(2);
});

test('retains the same-scope snapshot after a transient server error during recheck', async () => {
  const unavailable = new AxiosError('Service unavailable');
  unavailable.response = {
    status: 503,
    statusText: 'Service Unavailable',
    data: {},
    headers: {},
    config: { headers: {} },
  } as AxiosError['response'];
  const get = jest
    .spyOn(axios, 'get')
    .mockResolvedValueOnce({ data: snapshot })
    .mockRejectedValueOnce(unavailable)
    .mockRejectedValueOnce(new AxiosError('Network Error'));
  const { wrapper } = setup();
  const { result } = renderHook(() => useCommunityContacts('user-A', snapshot.groupId), {
    wrapper,
  });
  await waitFor(() => expect(result.current.data).toEqual(snapshot));
  await act(async () => {
    await result.current.retry();
  });
  await waitFor(() => expect(result.current.error).toBe(unavailable));
  expect(result.current.data).toEqual(snapshot);
  expect(result.current.isRechecking).toBe(false);
  await act(async () => {
    await result.current.retry();
  });
  await waitFor(() => expect(result.current.error?.message).toBe('Network Error'));
  expect(result.current.data).toEqual(snapshot);
  expect(get).toHaveBeenCalledTimes(3);
});

test('read and sync failures stay errors and explicit retry is local', async () => {
  const get = jest
    .spyOn(axios, 'get')
    .mockRejectedValueOnce(new Error('LOCAL_READ_FAILED'))
    .mockResolvedValue({ data: snapshot });
  jest.spyOn(axios, 'post').mockRejectedValue(new Error('SOURCE_FAILED'));
  const { wrapper } = setup();
  const { result } = renderHook(() => useCommunityContacts('user-A', snapshot.groupId), {
    wrapper,
  });
  await waitFor(() => expect(result.current.error?.message).toBe('LOCAL_READ_FAILED'));
  expect(result.current.missing).toBe(false);
  await act(async () => {
    await result.current.retry();
  });
  await waitFor(() => expect(result.current.data).toEqual(snapshot));
  await act(async () => {
    await expect(result.current.sync()).rejects.toThrow('SOURCE_FAILED');
  });
  await waitFor(() => expect(result.current.syncError?.message).toBe('SOURCE_FAILED'));
  expect(result.current.syncSucceeded).toBe(false);
  expect(result.current.data?.sourceReadAt).toBe(snapshot.sourceReadAt);
  expect(get).toHaveBeenCalledTimes(2);
});

test.each([
  null,
  {},
  { ...snapshot, groupId: 'other' },
  { ...snapshot, sourceTool: 'other' },
  { ...snapshot, coverage: 'complete' },
  { ...snapshot, sourceReadAt: 'yesterday' },
  { ...snapshot, sourceLimit: 0 },
  { ...snapshot, sourceLimit: 0.5 },
  { ...snapshot, sourceLimit: 201 },
  { ...snapshot, sourceReadAt: '2026-10-08T01:00:00Z' },
  { ...snapshot, sourceReadAt: '2026-02-30T01:00:00.000Z' },
  { ...snapshot, items: [{ ...snapshot.items[0], leafUserId: 'user-A' }] },
  {
    ...snapshot,
    items: [{ ...snapshot.items[0], roles: [{ roleId: 'role-A', name: 'Committee' }] }],
  },
  {
    ...snapshot,
    sourceLimit: 1,
    items: [snapshot.items[0], { ...snapshot.items[0], leafUserId: 'second' }],
  },
  { ...snapshot, items: [snapshot.items[0], snapshot.items[0]] },
  { ...snapshot, items: [{ ...snapshot.items[0], groupId: 'other' }] },
  { ...snapshot, items: [{ ...snapshot.items[0], leafUserId: '' }] },
  { ...snapshot, items: [{ ...snapshot.items[0], legalName: null }] },
  { ...snapshot, items: [{ ...snapshot.items[0], email: ' ' }] },
  { ...snapshot, items: [{ ...snapshot.items[0], phone: 'bad\0phone' }] },
  { ...snapshot, items: [{ ...snapshot.items[0], roles: null }] },
  { ...snapshot, items: [{ ...snapshot.items[0], roles: [{ roleId: 'r', name: '' }] }] },
  {
    ...snapshot,
    items: [
      {
        ...snapshot.items[0],
        roles: [
          { roleId: 'r', name: 'A' },
          { roleId: 'r', name: 'B' },
        ],
      },
    ],
  },
  { ...snapshot, extra: 'unverified' },
])('rejects invalid local snapshot %# without inventing data', async (data) => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data });
  const { wrapper } = setup();
  const { result } = renderHook(() => useCommunityContacts('user-A', snapshot.groupId), {
    wrapper,
  });
  await waitFor(() => expect(result.current.error).toBeTruthy());
  expect(result.current.data).toBeUndefined();
});

test('sync validation cannot replace a valid local snapshot', async () => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data: snapshot });
  jest.spyOn(axios, 'post').mockResolvedValue({ data: { ...snapshot, groupId: 'wrong' } });
  const { wrapper } = setup();
  const { result } = renderHook(() => useCommunityContacts('user-A', snapshot.groupId), {
    wrapper,
  });
  await waitFor(() => expect(result.current.data).toEqual(snapshot));
  await act(async () => {
    await expect(result.current.sync()).rejects.toThrow();
  });
  expect(result.current.data).toEqual(snapshot);
});

test('changing group aborts an old read, rejects retained actions and removes old cache', async () => {
  const pending = deferred<{ data: CommunityContactsSnapshot }>();
  const get = jest
    .spyOn(axios, 'get')
    .mockImplementationOnce(() => pending.promise)
    .mockResolvedValue({ data: { ...snapshot, groupId: '765', items: [] } });
  const { wrapper, client } = setup();
  const { result, rerender } = renderHook(
    ({ groupId }) => useCommunityContacts('user-A', groupId),
    { wrapper, initialProps: { groupId: snapshot.groupId } },
  );
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
  const oldSync = result.current.sync;
  const oldRead = result.current.retry;
  const signal = get.mock.calls[0][1]?.signal;
  rerender({ groupId: '765' });
  expect(signal?.aborted).toBe(true);
  expect(() => oldSync()).toThrow('COMMUNITY_CONTACTS_RETIRED');
  expect(() => oldRead()).toThrow('COMMUNITY_CONTACTS_RETIRED');
  await act(async () => {
    pending.complete({ data: snapshot });
  });
  await waitFor(() => expect(result.current.data?.groupId).toBe('765'));
  expect(
    client
      .getQueryCache()
      .findAll(['leaf-community-contacts'])
      .some((entry) => entry.queryKey[3] === snapshot.groupId),
  ).toBe(false);
});

test('logout aborts a delayed local read and prevents it from restoring data', async () => {
  const pending = deferred<{ data: CommunityContactsSnapshot }>();
  const get = jest.spyOn(axios, 'get').mockImplementation(() => pending.promise);
  const { wrapper, client } = setup();
  const { result } = renderHook(() => useCommunityContacts('user-A', snapshot.groupId), {
    wrapper,
  });
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
  act(() => lockActiveLeafSession());
  expect(get.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await act(async () => {
    pending.complete({ data: snapshot });
  });
  expect(result.current.data).toBeUndefined();
  expect(result.current.active).toBe(false);
  expect(client.getQueryCache().findAll(['leaf-community-contacts'])).toHaveLength(0);
  expect(() => result.current.retry()).toThrow('LEAF_CACHE_LOCKED');
});

test.each(['logout', 'group', 'unmount'] as const)(
  'pending sync rejects after %s and cannot repopulate retired cache',
  async (action) => {
    jest.spyOn(axios, 'get').mockResolvedValue({ data: snapshot });
    const pending = deferred<{ data: CommunityContactsSnapshot }>();
    const post = jest.spyOn(axios, 'post').mockImplementation(() => pending.promise);
    const { wrapper, client } = setup();
    const { result, rerender, unmount } = renderHook(
      ({ groupId }) => useCommunityContacts('user-A', groupId),
      { wrapper, initialProps: { groupId: snapshot.groupId } },
    );
    await waitFor(() => expect(result.current.data).toEqual(snapshot));
    let syncing!: Promise<CommunityContactsSnapshot>;
    act(() => {
      syncing = result.current.sync();
    });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    if (action === 'logout') act(() => lockActiveLeafSession());
    if (action === 'group') rerender({ groupId: '' });
    if (action === 'unmount') unmount();
    expect(post.mock.calls[0][2]?.signal?.aborted).toBe(true);
    await act(async () => {
      pending.complete({ data: snapshot });
      await expect(syncing).rejects.toThrow(
        action === 'logout' ? 'LEAF_CACHE_LOCKED' : 'COMMUNITY_CONTACTS_RETIRED',
      );
    });
    expect(
      client
        .getQueryCache()
        .findAll(['leaf-community-contacts'])
        .every((entry) => entry.state.data === undefined),
    ).toBe(true);
    expect(client.getMutationCache().getAll()).toHaveLength(0);
  },
);

test('empty group, wrong user and locked sessions never read; relogin gets a new isolated generation', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: snapshot });
  const { wrapper, client } = setup();
  const { result, rerender, unmount } = renderHook(
    ({ userId, groupId }) => useCommunityContacts(userId, groupId),
    { wrapper, initialProps: { userId: 'user-A', groupId: '' } },
  );
  expect(get).not.toHaveBeenCalled();
  expect(() => result.current.sync()).toThrow('COMMUNITY_CONTACTS_RETIRED');
  rerender({ userId: 'user-B', groupId: snapshot.groupId });
  expect(get).not.toHaveBeenCalled();
  expect(() => result.current.sync()).toThrow('LEAF_CACHE_LOCKED');
  rerender({ userId: 'user-A', groupId: snapshot.groupId });
  await waitFor(() => expect(result.current.data).toEqual(snapshot));
  const generation = result.current.generation;
  act(() => beginLeafSession('user-A'));
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  expect(result.current.generation).not.toBe(generation);
  act(() => beginLeafSession('user-B'));
  expect(result.current.data).toBeUndefined();
  rerender({ userId: 'user-B', groupId: snapshot.groupId });
  await waitFor(() => expect(get).toHaveBeenCalledTimes(3));
  expect(client.getQueryCache().findAll(['leaf-community-contacts', 'user-A'])).toHaveLength(0);
  unmount();
  act(() => lockActiveLeafSession());
  expect(client.getQueryCache().findAll(['leaf-community-contacts'])).toHaveLength(0);
});
