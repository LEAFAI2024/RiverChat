import { webcrypto } from 'node:crypto';
import { QueryKeys, dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import type {
  WorkOrderListResponse,
  WorkOrderCategoriesResponse,
} from '../../../../packages/data-provider/src/workorders';
import type { LeafContext, LeafDraft } from '../../../../packages/data-provider/src/leaf';
import {
  useWorkOrderAssign,
  useWorkOrderList,
  useWorkOrderCategories,
  useWorkOrderSubmit,
} from './workorders';
import * as session from './session';

jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('../../../../packages/data-provider/src/workorders'),
  ...jest.requireActual('../../../../packages/data-provider/src/auth-lifetime'),
  ...jest.requireActual('../../../../packages/data-provider/src/keys'),
  dataService: {
    getWorkOrders: jest.fn(),
    getWorkOrderCategories: jest.fn(),
    createWorkOrder: jest.fn(),
    updateWorkOrder: jest.fn(),
    assignWorkOrderAssignees: jest.fn(),
  },
}));

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });

const sourceReadAt = '2026-10-07T09:00:00Z';
const accountA = 'synthetic-owner-A';
const accountB = 'synthetic-owner-B';
const groupA = '764';
const groupB = '765';
const list = jest.mocked(dataService.getWorkOrders);
const categories = jest.mocked(dataService.getWorkOrderCategories);
const create = jest.mocked(dataService.createWorkOrder);
const update = jest.mocked(dataService.updateWorkOrder);
const assign = jest.mocked(dataService.assignWorkOrderAssignees);
const clients = new Set<QueryClient>();

function listResponse(groupId: string, title: string): WorkOrderListResponse {
  const response: WorkOrderListResponse = {
    groupId,
    sourceReadAt,
    completeness: 'source_limited',
    limit: 5000,
    returnedCount: 1,
    orders: [
      Object.freeze({
        id: 1164,
        groupId,
        title,
        status: 'pending',
        priority: 'medium',
        createdBy: 'Synthetic fixture author',
      }),
    ],
  };
  Object.freeze(response.orders);
  return Object.freeze(response);
}

const responseA = listResponse(groupA, 'Synthetic immutable order A');
const responseB = listResponse(groupB, 'Synthetic immutable order B');
const replacementResponse = listResponse(groupA, 'Synthetic immutable replacement');
const categoryResponse: WorkOrderCategoriesResponse = Object.freeze({
  groupId: groupA,
  sourceReadAt,
  categories: [],
});
Object.freeze(categoryResponse.categories);

function contextFixture(
  version = 'synthetic-authority-v1',
  state: LeafContext['groups'][number]['state'] = 'FRESH',
): LeafContext {
  return {
    accountId: accountA,
    groups: [
      {
        groupId: groupA,
        name: 'Synthetic group A',
        roles: ['synthetic-reader'],
        state,
        lastError: state === 'FRESH' ? null : 'SYNTHETIC_ACCESS_FAILURE',
        snapshot: {
          version,
          payloadHash: `synthetic-payload-${version}`,
          capturedAt: sourceReadAt,
          payload: '{}',
        },
      },
    ],
    room: null,
    cacheKey: 'synthetic-test-only-cache-key',
    cacheMaxAgeMs: 30_000,
    sessionExpiresAt: '2027-01-01T00:00:00Z',
    servedAt: sourceReadAt,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: jest.fn() },
  });
  clients.add(client);
  return {
    client,
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  };
}

function listKey(accountId = accountA, groupId = groupA) {
  return [
    QueryKeys.workOrders,
    accountId,
    groupId,
    'list',
    session.captureLeafSession(accountId).generation,
  ];
}

async function changeContext(client: QueryClient, change: 'version' | 'revoked' | 'failed') {
  const key = [QueryKeys.leafContext, accountA];
  if (change === 'failed') {
    const failure = new Error('SYNTHETIC_CONTEXT_REFRESH_FAILED');
    await expect(
      client.fetchQuery(key, async () => Promise.reject(failure), { retry: false, staleTime: 0 }),
    ).rejects.toBe(failure);
    return;
  }
  client.setQueryData(
    key,
    change === 'version'
      ? contextFixture('synthetic-authority-v2')
      : contextFixture('synthetic-authority-v1', 'REVOKED'),
  );
}

beforeEach(() => {
  jest.resetAllMocks();
  session.beginLeafSession(accountA);
  list.mockResolvedValue(responseA);
  categories.mockResolvedValue(categoryResponse);
  update.mockResolvedValue({ submitted: true, sourceMessage: '{"success":true}' });
  assign.mockResolvedValue({ submitted: true, sourceMessage: '{"success":true}' });
});

afterEach(() => {
  cleanup();
  session.lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test('unmounting a category hook preserves a mounted list and the whole Group cache', async () => {
  const options = setup();
  const owner = renderHook(() => useWorkOrderList(accountA, groupA), options);
  await waitFor(() => expect(owner.result.current.data).toEqual(responseA));
  const other = renderHook(() => useWorkOrderCategories(accountA, groupA), options);
  await waitFor(() => expect(other.result.current.data).toEqual(categoryResponse));
  other.unmount();
  expect(options.client.getQueryData(listKey())).toEqual(responseA);
  expect(
    options.client.getQueryCache().findAll([QueryKeys.workOrders, accountA, groupA]),
  ).toHaveLength(2);
  expect(owner.result.current.data).toEqual(responseA);
  expect(list).toHaveBeenCalledTimes(1);
});

test('work-order cache cleanup ignores nested LeafContext query data', async () => {
  const options = setup();
  const draftsKey = [QueryKeys.leafContext, accountA, 'drafts'];
  const savedDraft: LeafDraft = {
    id: 'draft-1',
    room: { type: 'single', groupIds: [groupA] },
    text: 'Check the reported issue.',
    updatedAt: sourceReadAt,
  };
  options.client.setQueryData(draftsKey, [savedDraft]);

  const hook = renderHook(() => useWorkOrderList(accountA, groupA), options);
  await waitFor(() => expect(hook.result.current.data).toEqual(responseA));

  const updatedDraft: LeafDraft = { ...savedDraft, text: 'Issue inspected.' };
  expect(() => {
    options.client.setQueryData(draftsKey, [updatedDraft]);
  }).not.toThrow();
  expect(options.client.getQueryData(draftsKey)).toEqual([updatedDraft]);
});

test('all hooks may unmount and remount in the same generation without fetching the fresh list twice', async () => {
  const options = setup();
  const generation = session.captureLeafSession(accountA).generation;
  const first = renderHook(() => useWorkOrderList(accountA, groupA), options);
  await waitFor(() => expect(first.result.current.data).toEqual(responseA));
  first.unmount();
  expect(options.client.getQueryData(listKey())).toEqual(responseA);
  const second = renderHook(() => useWorkOrderList(accountA, groupA), options);
  expect(second.result.current.data).toEqual(responseA);
  expect(session.captureLeafSession(accountA).generation).toBe(generation);
  expect(list).toHaveBeenCalledTimes(1);
});

test('last-query GC after 30 seconds releases both listeners and a remount subscribes and fetches anew', async () => {
  const options = setup();
  const sessionReleases: Array<jest.Mock<void, []>> = [];
  const cacheReleases: Array<jest.Mock<void, []>> = [];
  const subscribeSession = session.subscribeLeafSession;
  jest.spyOn(session, 'subscribeLeafSession').mockImplementation((listener) => {
    const release = jest.fn(subscribeSession(listener));
    sessionReleases.push(release);
    return release;
  });
  const cache = options.client.getQueryCache();
  const subscribeCache = cache.subscribe.bind(cache);
  jest.spyOn(cache, 'subscribe').mockImplementation((listener) => {
    const release = jest.fn(subscribeCache(listener));
    cacheReleases.push(release);
    return release;
  });
  const first = renderHook(() => useWorkOrderList(accountA, groupA), options);
  await waitFor(() => expect(first.result.current.data).toEqual(responseA));
  jest.useFakeTimers();
  first.unmount();
  const retainedSession = sessionReleases.filter((release) => release.mock.calls.length === 0);
  const retainedCache = cacheReleases.filter((release) => release.mock.calls.length === 0);
  expect(retainedSession).toHaveLength(1);
  expect(retainedCache).toHaveLength(1);
  act(() => jest.advanceTimersByTime(29_999));
  expect(options.client.getQueryData(listKey())).toEqual(responseA);
  expect(retainedSession[0]).not.toHaveBeenCalled();
  act(() => jest.advanceTimersByTime(1));
  expect(cache.findAll([QueryKeys.workOrders])).toHaveLength(0);
  expect(retainedSession[0]).toHaveBeenCalledTimes(1);
  expect(retainedCache[0]).toHaveBeenCalledTimes(1);
  jest.useRealTimers();
  const second = renderHook(() => useWorkOrderList(accountA, groupA), options);
  await waitFor(() => expect(second.result.current.data).toEqual(responseA));
  expect(list).toHaveBeenCalledTimes(2);
  second.unmount();
  act(() => session.lockActiveLeafSession());
  expect(cache.findAll([QueryKeys.workOrders])).toHaveLength(0);
});

test('logout clears mounted and unmounted Group queries and blocks further reads', async () => {
  list.mockImplementation(async (groupId) => (groupId === groupA ? responseA : responseB));
  const options = setup();
  const mounted = renderHook(() => useWorkOrderList(accountA, groupA), options);
  const retained = renderHook(() => useWorkOrderList(accountA, groupB), options);
  await waitFor(() => expect(mounted.result.current.data).toEqual(responseA));
  await waitFor(() => expect(retained.result.current.data).toEqual(responseB));
  const oldKeys = [listKey(), listKey(accountA, groupB)];
  retained.unmount();
  act(() => session.lockActiveLeafSession());
  for (const key of oldKeys) expect(options.client.getQueryState(key)).toBeUndefined();
  expect(
    options.client
      .getQueryCache()
      .findAll([QueryKeys.workOrders])
      .every((query) => query.state.data === undefined && query.isDisabled()),
  ).toBe(true);
  expect(mounted.result.current.data).toBeUndefined();
  expect(list).toHaveBeenCalledTimes(2);
});

test('logout still clears every retained query when all WO hooks have unmounted', async () => {
  const options = setup();
  const first = renderHook(() => useWorkOrderList(accountA, groupA), options);
  const second = renderHook(() => useWorkOrderCategories(accountA, groupA), options);
  await waitFor(() => expect(first.result.current.isSuccess).toBe(true));
  await waitFor(() => expect(second.result.current.isSuccess).toBe(true));
  first.unmount();
  second.unmount();
  expect(options.client.getQueryCache().findAll([QueryKeys.workOrders])).toHaveLength(2);
  act(() => session.lockActiveLeafSession());
  expect(options.client.getQueryCache().findAll([QueryKeys.workOrders])).toHaveLength(0);
});

test('same-account replacement changes generation and never renders the previous session data', async () => {
  const options = setup();
  const next = deferred<WorkOrderListResponse>();
  list.mockResolvedValueOnce(responseA).mockImplementationOnce(() => next.promise);
  const hook = renderHook(() => useWorkOrderList(accountA, groupA), options);
  await waitFor(() => expect(hook.result.current.data).toEqual(responseA));
  const oldKey = listKey();
  act(() => session.beginLeafSession(accountA));
  expect(listKey()).not.toEqual(oldKey);
  expect(options.client.getQueryData(oldKey)).toBeUndefined();
  expect(hook.result.current.data).toBeUndefined();
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  await act(async () => next.resolve(replacementResponse));
  await waitFor(() => expect(hook.result.current.data).toEqual(replacementResponse));
});

test.each(['account', 'group'] as const)(
  '%s changes cannot show the previous scope while the new request is pending',
  async (change) => {
    const options = setup();
    const next = deferred<WorkOrderListResponse>();
    list.mockResolvedValueOnce(responseA).mockImplementationOnce(() => next.promise);
    const hook = renderHook(({ accountId, groupId }) => useWorkOrderList(accountId, groupId), {
      ...options,
      initialProps: { accountId: accountA, groupId: groupA },
    });
    await waitFor(() => expect(hook.result.current.data).toEqual(responseA));
    if (change === 'account') act(() => session.beginLeafSession(accountB));
    hook.rerender({
      accountId: change === 'account' ? accountB : accountA,
      groupId: change === 'group' ? groupB : groupA,
    });
    expect(hook.result.current.data).toBeUndefined();
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    const expected = change === 'group' ? responseB : replacementResponse;
    await act(async () => next.resolve(expected));
    await waitFor(() => expect(hook.result.current.data).toEqual(expected));
    expect(hook.result.current.data?.groupId).toBe(change === 'group' ? groupB : groupA);
  },
);

test('source-limited order lists reject rows beyond the declared limit or inconsistent counts', async () => {
  const options = setup();
  const oversized = {
    ...responseA,
    orders: Array.from({ length: responseA.limit + 1 }, (_, index) => ({
      ...responseA.orders[0],
      id: index + 1,
    })),
    returnedCount: responseA.limit + 1,
  };
  list.mockResolvedValueOnce(oversized);
  const tooMany = renderHook(() => useWorkOrderList(accountA, groupA), options);
  await waitFor(() => expect(tooMany.result.current.isError).toBe(true));
  const oversizedError = tooMany.result.current.error;
  expect(oversizedError).toBeInstanceOf(Error);
  expect(oversizedError instanceof Error ? oversizedError.message : undefined).toBe(
    'WORK_ORDER_RESPONSE_INVALID',
  );

  list.mockResolvedValueOnce({ ...responseA, returnedCount: 2 });
  const inconsistent = renderHook(() => useWorkOrderList(accountA, groupB), options);
  await waitFor(() => expect(inconsistent.result.current.isError).toBe(true));
  const inconsistentError = inconsistent.result.current.error;
  expect(inconsistentError).toBeInstanceOf(Error);
  expect(inconsistentError instanceof Error ? inconsistentError.message : undefined).toBe(
    'WORK_ORDER_RESPONSE_INVALID',
  );
});

test('source-limited list may omit optional completeness counts without claiming a full result', async () => {
  const options = setup();
  const response = { ...responseA, returnedCount: undefined, total: undefined, hasMore: undefined };
  list.mockResolvedValueOnce(response);
  const hook = renderHook(() => useWorkOrderList(accountA, groupA), options);
  await waitFor(() => expect(hook.result.current.isSuccess).toBe(true));
  expect(hook.result.current.data?.completeness).toBe('source_limited');
});

test('create submissions use the required-title create contract', async () => {
  const options = setup();
  create.mockResolvedValueOnce({
    submitted: true,
    sourceMessage: 'Created',
    workOrderId: 1165,
  });
  const hook = renderHook(() => useWorkOrderSubmit(accountA, groupA), options);
  await expect(
    hook.result.current.mutateAsync({
      operation: 'create',
      input: { title: 'New inspection' },
    }),
  ).resolves.toMatchObject({ submitted: true, workOrderId: 1165 });
  expect(create).toHaveBeenCalledWith(groupA, { title: 'New inspection' });
  expect(update).not.toHaveBeenCalled();
});

test('update and assignment reject explicit success responses for a different Work Order ID', async () => {
  const options = setup();
  update.mockResolvedValueOnce({
    submitted: true,
    sourceMessage: '{"success":true}',
    workOrderId: 9999,
  });
  const updateHook = renderHook(() => useWorkOrderSubmit(accountA, groupA, 1164), options);
  await expect(
    updateHook.result.current.mutateAsync({
      operation: 'update',
      input: { title: 'Updated fixture' },
    }),
  ).rejects.toThrow('WORK_ORDER_SUBMISSION_UNCONFIRMED');
  expect(update).toHaveBeenCalledWith(groupA, 1164, { title: 'Updated fixture' });

  assign.mockResolvedValueOnce({
    submitted: true,
    sourceMessage: '{"success":true}',
    workOrderId: 9999,
  });
  const assignHook = renderHook(() => useWorkOrderAssign(accountA, groupA, 1164), options);
  await expect(
    assignHook.result.current.mutateAsync({ user_ids: [17], mode: 'replace' }),
  ).rejects.toThrow('WORK_ORDER_SUBMISSION_UNCONFIRMED');
  expect(assign).toHaveBeenCalledWith(groupA, 1164, { user_ids: [17], mode: 'replace' });
});

test('update accepts an omitted Work Order ID only under the current optional source contract', async () => {
  const options = setup();
  const hook = renderHook(() => useWorkOrderSubmit(accountA, groupA, 1164), options);
  await expect(
    hook.result.current.mutateAsync({
      operation: 'update',
      input: { title: 'Updated fixture' },
    }),
  ).resolves.toMatchObject({
    submitted: true,
  });
  expect(update).toHaveBeenCalledWith(groupA, 1164, { title: 'Updated fixture' });
});

test.each(['version', 'revoked', 'failed'] as const)(
  'a %s LeafContext retires retained queries after all WO hooks unmount',
  async (change) => {
    const options = setup();
    const contextKey = [QueryKeys.leafContext, accountA];
    options.client.setQueryData(contextKey, contextFixture());
    const first = renderHook(() => useWorkOrderList(accountA, groupA), options);
    const second = renderHook(() => useWorkOrderCategories(accountA, groupA), options);
    await waitFor(() => expect(first.result.current.isSuccess).toBe(true));
    await waitFor(() => expect(second.result.current.isSuccess).toBe(true));
    first.unmount();
    second.unmount();
    expect(options.client.getQueryCache().findAll([QueryKeys.workOrders])).toHaveLength(2);
    await act(async () => {
      await changeContext(options.client, change);
    });
    expect(options.client.getQueryCache().findAll([QueryKeys.workOrders])).toHaveLength(0);
  },
);

test.each(['version', 'revoked', 'failed'] as const)(
  'a %s LeafContext also retires loaded data exposed by a still-mounted WO hook',
  async (change) => {
    const options = setup();
    const fresh = deferred<WorkOrderListResponse>();
    list.mockResolvedValueOnce(responseA).mockImplementation(() => fresh.promise);
    options.client.setQueryData([QueryKeys.leafContext, accountA], contextFixture());
    const mounted = renderHook(() => useWorkOrderList(accountA, groupA), options);
    const retained = renderHook(() => useWorkOrderCategories(accountA, groupA), options);
    await waitFor(() => expect(mounted.result.current.data).toEqual(responseA));
    await waitFor(() => expect(retained.result.current.isSuccess).toBe(true));
    retained.unmount();
    await act(async () => {
      await changeContext(options.client, change);
    });
    expect(options.client.getQueryData(listKey())).toBeUndefined();
    await waitFor(() => expect(mounted.result.current.data).toBeUndefined());
  },
);

test('context retirement and remount recreate cleanup listeners for later context changes and logout', async () => {
  const options = setup();
  const contextKey = [QueryKeys.leafContext, accountA];
  options.client.setQueryData(contextKey, contextFixture());
  list
    .mockResolvedValueOnce(responseA)
    .mockResolvedValueOnce(replacementResponse)
    .mockResolvedValueOnce(responseA);
  const first = renderHook(() => useWorkOrderList(accountA, groupA), options);
  await waitFor(() => expect(first.result.current.data).toEqual(responseA));
  first.unmount();
  options.client.setQueryData(contextKey, contextFixture('synthetic-authority-v2'));
  expect(options.client.getQueryCache().findAll([QueryKeys.workOrders])).toHaveLength(0);
  const second = renderHook(() => useWorkOrderList(accountA, groupA), options);
  await waitFor(() => expect(second.result.current.data).toEqual(replacementResponse));
  second.unmount();
  options.client.setQueryData(contextKey, contextFixture('synthetic-authority-v3'));
  expect(options.client.getQueryCache().findAll([QueryKeys.workOrders])).toHaveLength(0);
  const third = renderHook(() => useWorkOrderList(accountA, groupA), options);
  await waitFor(() => expect(third.result.current.data).toEqual(responseA));
  third.unmount();
  act(() => session.lockActiveLeafSession());
  expect(options.client.getQueryCache().findAll([QueryKeys.workOrders])).toHaveLength(0);
  expect(list).toHaveBeenCalledTimes(3);
});

test('an unchanged LeafContext auth snapshot does not discard retained WO data', async () => {
  const options = setup();
  const contextKey = [QueryKeys.leafContext, accountA];
  options.client.setQueryData(contextKey, contextFixture());
  const hook = renderHook(() => useWorkOrderList(accountA, groupA), options);
  await waitFor(() => expect(hook.result.current.data).toEqual(responseA));
  hook.unmount();
  options.client.setQueryData(contextKey, {
    ...contextFixture(),
    servedAt: '2026-10-07T09:01:00Z',
  });
  expect(options.client.getQueryData(listKey())).toEqual(responseA);
});

test('list refresh failure blanks loaded data and remount fetches instead of restoring last success', async () => {
  const options = setup();
  const failure = new Error('SYNTHETIC_LIST_REFRESH_FAILED');
  const next = deferred<WorkOrderListResponse>();
  list
    .mockResolvedValueOnce(responseA)
    .mockRejectedValueOnce(failure)
    .mockImplementationOnce(() => next.promise);
  const first = renderHook(() => useWorkOrderList(accountA, groupA), options);
  await waitFor(() => expect(first.result.current.data).toEqual(responseA));
  await act(async () => {
    await expect(first.result.current.refetch({ throwOnError: true })).rejects.toBe(failure);
  });
  await waitFor(() => expect(first.result.current.isError).toBe(true));
  expect(first.result.current.error).toBe(failure);
  expect(first.result.current.data).toBeUndefined();
  expect(options.client.getQueryData(listKey())).toBeUndefined();
  expect(options.client.getQueryState(listKey())?.status).toBe('error');
  first.unmount();
  const second = renderHook(() => useWorkOrderList(accountA, groupA), options);
  expect(second.result.current.data).toBeUndefined();
  await waitFor(() => expect(list).toHaveBeenCalledTimes(3));
  await act(async () => next.resolve(replacementResponse));
  await waitFor(() => expect(second.result.current.data).toEqual(replacementResponse));
});

test.each(['logout', 'replacement', 'context'] as const)(
  'a late response after %s retirement cannot publish into the old query cache',
  async (retirement) => {
    const options = setup();
    const contextKey = [QueryKeys.leafContext, accountA];
    options.client.setQueryData(contextKey, contextFixture());
    const pending = deferred<WorkOrderListResponse>();
    const fresh = deferred<WorkOrderListResponse>();
    list.mockImplementationOnce(() => pending.promise).mockImplementationOnce(() => fresh.promise);
    const hook = renderHook(() => useWorkOrderList(accountA, groupA), options);
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
    const oldKey = listKey();
    act(() => {
      if (retirement === 'logout') session.lockActiveLeafSession();
      else if (retirement === 'replacement') session.beginLeafSession(accountA);
      else options.client.setQueryData(contextKey, contextFixture('synthetic-authority-v2'));
    });
    await act(async () => pending.resolve(responseA));
    expect(options.client.getQueryData(oldKey)).toBeUndefined();
    expect(hook.result.current.data).toBeUndefined();
    expect(
      options.client
        .getQueryCache()
        .findAll([QueryKeys.workOrders])
        .every((query) => query.state.data === undefined),
    ).toBe(true);
  },
);
