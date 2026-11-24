import { webcrypto } from 'node:crypto';
import { serialize, deserialize } from 'node:v8';
import { AxiosError, AxiosHeaders } from 'axios';
import { TextEncoder, TextDecoder } from 'node:util';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { LeafContext, LeafRoom, LeafDraft, LeafRoomRequest } from 'librechat-data-provider';
import type { WorkOrderListResponse } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import {
  leafContextKey,
  holdLeafConversationRoomRefresh,
  useLeafContext,
  useSelectLeafRoom,
  useLeafRefresh,
  useLeafConversationRoom,
} from './hooks';
import { beginLeafSession, captureLeafSession } from './session';
import { lockRefresh, RefreshFailure } from './lifecycle';
import { leafCache, leafOutbox } from './cache';
import { currentContext } from './context';

const mockGetContext = jest.fn();
const mockSelectRoom = jest.fn();
const mockRefreshAccess = jest.fn();
const mockGetConversationRoom = jest.fn();
const mockUpsertDraft = jest.fn();
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  QueryKeys: {
    leafContext: 'leafContext',
    leafConversationRoom: 'leafConversationRoom',
    workOrders: 'workOrders',
  },
  dataService: {
    getLeafContext: (signal?: AbortSignal) => mockGetContext(signal),
    selectLeafRoom: (room: object) => mockSelectRoom(room),
    refreshLeafAccess: (request: object) => mockRefreshAccess(request),
    getLeafConversationRoom: (id: string) => mockGetConversationRoom(id),
    upsertLeafDraft: (draft: LeafDraft) => mockUpsertDraft(draft),
  },
}));
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
Object.defineProperty(globalThis, 'TextEncoder', { value: TextEncoder });
Object.defineProperty(globalThis, 'TextDecoder', { value: TextDecoder });
// jsdom does not expose Node's structuredClone; these fixtures contain plain draft records.
Object.defineProperty(globalThis, 'structuredClone', {
  value: (value: unknown) => deserialize(serialize(value)),
  configurable: true,
});
function source(accountId = 'A'): LeafContext {
  return {
    accountId,
    cacheKey: Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64'),
    groups: [
      {
        groupId: '1',
        name: 'KL',
        roles: ['ROLE_MANAGER'],
        state: 'FRESH',
        lastError: null,
        snapshot: {
          version: 'AR-test',
          payloadHash: 'test',
          payload: '{}',
          capturedAt: new Date().toISOString(),
        },
      },
    ],
    room: null,
    cacheMaxAgeMs: 72 * 3600000,
    sessionExpiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
    servedAt: new Date().toISOString(),
  };
}
function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  return {
    client,
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}
function twoGroupSource(roomId = '2'): LeafContext {
  const initial = source();
  return {
    ...initial,
    groups: [...initial.groups, { ...initial.groups[0], groupId: '2' }],
    room: { type: 'single', groupIds: [roomId], state: 'READY', updatedAt: initial.servedAt },
  };
}
function pendingDraft(groupId = '2'): LeafDraft {
  return {
    id: crypto.randomUUID(),
    room: { type: 'single', groupIds: [groupId] },
    text: 'Synthetic account-owned pending draft',
    updatedAt: new Date().toISOString(),
  };
}
function seedWorkOrders(client: QueryClient, accountId: string, groupId = '1') {
  const key = ['workOrders', accountId, groupId, 'list', captureLeafSession(accountId).generation];
  const data: WorkOrderListResponse = {
    groupId,
    sourceReadAt: new Date().toISOString(),
    completeness: 'source_limited',
    limit: 5000,
    orders: [
      {
        id: 1,
        groupId,
        title: `Synthetic ${accountId} Group ${groupId} Work Order`,
        status: 'pending',
        priority: 'normal',
        createdBy: 'Synthetic fixture',
      },
    ],
  };
  client.setQueryData(key, data);
  return { key, data };
}
describe('real React Query cache lifecycle', () => {
  beforeEach(() => {
    lockRefresh('A');
    leafCache.lock();
    localStorage.clear();
    // Declared successful-login fixture; lifecycle transitions inside tests stay explicit.
    beginLeafSession('A');
    mockGetContext.mockReset();
    mockSelectRoom.mockReset();
    mockRefreshAccess.mockReset();
    mockGetConversationRoom.mockReset();
    mockUpsertDraft.mockReset();
    mockUpsertDraft.mockImplementation(async (draft: LeafDraft) => draft);
  });
  afterEach(() => {
    lockRefresh('A');
    leafCache.lock();
  });
  test('passes React Query cancellation to the LEAF context request', async () => {
    mockGetContext.mockResolvedValue(source());
    const { client, wrapper } = setup();
    const hook = renderHook(() => useLeafContext('A'), { wrapper });
    await waitFor(() => expect(hook.result.current.data?.accountId).toBe('A'));
    expect(mockGetContext).toHaveBeenCalledWith(expect.objectContaining({ aborted: false }));
    hook.unmount();
    client.clear();
  });
  test('a genuine session lock during key import still rejects pending context after another consumer mounts', async () => {
    const started = deferred<void>();
    const release = deferred<void>();
    const saving = jest.spyOn(leafCache, 'saveContext');
    const importKey = crypto.subtle.importKey.bind(crypto.subtle);
    const importing = jest
      .spyOn(crypto.subtle, 'importKey')
      .mockImplementationOnce(async (...args) => {
        started.resolve();
        await release.promise;
        return importKey(...args);
      });
    mockGetContext.mockResolvedValue(source());
    const { client, wrapper } = setup();
    const first = renderHook(() => useLeafContext('A'), { wrapper });
    await started.promise;
    const second = renderHook(() => useLeafContext('A'), { wrapper });
    try {
      await act(async () => {
        window.dispatchEvent(new Event('leaf:lock'));
        release.resolve();
      });
      await expect(saving.mock.results[0].value).rejects.toThrow('LEAF_CACHE_LOCKED');
      await waitFor(() => expect(first.result.current.locked).toBe(true));
      expect(second.result.current.locked).toBe(true);
      expect(leafCache.isUnlocked('A')).toBe(false);
      expect(client.getQueryData(leafContextKey('A'))).toBeUndefined();
      expect(first.result.current.data).toBeUndefined();
      expect(second.result.current.data).toBeUndefined();
    } finally {
      release.resolve();
      first.unmount();
      second.unmount();
      client.clear();
      importing.mockRestore();
      saving.mockRestore();
    }
  });
  test.each(['transport', 'refresh-response', 'rejected-call'] as const)(
    '%s access refresh failure removes only the current account Work Order cache',
    async (outcome) => {
      const { client, wrapper } = setup();
      const context = await leafCache.saveContext(source());
      client.setQueryData(leafContextKey('A'), { ...context, source: 'server' });
      const first = seedWorkOrders(client, 'A');
      const second = seedWorkOrders(client, 'A', '2');
      const other = seedWorkOrders(client, 'B');
      const failure =
        outcome === 'transport'
          ? new AxiosError('Network Error')
          : new Error('ACCESS_REFRESH_UNAVAILABLE');
      if (outcome === 'refresh-response') {
        mockRefreshAccess.mockResolvedValue({
          success: false,
          reason: 'manual',
          groups: [{ groupId: '1', success: false, errorCode: 'ACCESS_TRANSPORT_FAILED' }],
        });
      } else mockRefreshAccess.mockRejectedValue(failure);
      const hook = renderHook(() => useLeafRefresh('A', false), { wrapper });
      try {
        expect(client.getQueryData(first.key)).toEqual(first.data);
        expect(client.getQueryData(second.key)).toEqual(second.data);
        await act(async () => {
          const attempt = hook.result.current.refresh('manual');
          if (outcome === 'refresh-response')
            await expect(attempt).rejects.toBeInstanceOf(RefreshFailure);
          else await expect(attempt).rejects.toBe(failure);
        });
        expect(mockRefreshAccess).toHaveBeenCalledTimes(1);
        expect(client.getQueryState(first.key)).toBeUndefined();
        expect(client.getQueryState(second.key)).toBeUndefined();
        expect(client.getQueryData(other.key)).toEqual(other.data);
        expect(hook.result.current.error).toBeInstanceOf(Error);
      } finally {
        hook.unmount();
        client.clear();
      }
    },
  );
  test('cooldown access refresh leaves the current and other account Work Order caches intact', async () => {
    const { client, wrapper } = setup();
    await leafCache.saveContext(source());
    mockRefreshAccess.mockResolvedValue({ success: true, reason: 'manual', groups: [] });
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now());
    const hook = renderHook(() => useLeafRefresh('A', false), { wrapper });
    try {
      await act(async () => {
        await hook.result.current.refresh('manual');
      });
      const current = seedWorkOrders(client, 'A');
      const other = seedWorkOrders(client, 'B');
      await act(async () => {
        await expect(hook.result.current.refresh('foreground')).rejects.toThrow(
          'LEAF_REFRESH_COOLDOWN',
        );
      });
      expect(mockRefreshAccess).toHaveBeenCalledTimes(1);
      expect(client.getQueryData(current.key)).toEqual(current.data);
      expect(client.getQueryData(other.key)).toEqual(other.data);
      expect(hook.result.current.error).toBeNull();
    } finally {
      hook.unmount();
      client.clear();
      now.mockRestore();
    }
  });
  test.each(['B', 'A'])(
    'late rejected old A refresh cannot clear Work Orders in the new %s session',
    async (accountId) => {
      const { client, wrapper } = setup();
      await leafCache.saveContext(source());
      const gate = deferred<void>();
      const rejected = new AxiosError('Rejected');
      rejected.response = {
        status: 401,
        statusText: 'Rejected',
        data: { error_code: 'SESSION_INVALID' },
        headers: {},
        config: { headers: new AxiosHeaders() },
      };
      mockRefreshAccess.mockImplementation(async () => {
        await gate.promise;
        throw rejected;
      });
      const hook = renderHook(({ id }) => useLeafRefresh(id, false), {
        wrapper,
        initialProps: { id: 'A' },
      });
      try {
        let attempt!: Promise<Error>;
        act(() => {
          attempt = hook.result.current.refresh('manual').then(
            () => {
              throw new Error('EXPECTED_REFRESH_REJECTION');
            },
            (error: Error) => error,
          );
        });
        expect(mockRefreshAccess).toHaveBeenCalledTimes(1);
        await act(async () => {
          beginLeafSession('B');
          await leafCache.saveContext(source('B'));
          if (accountId === 'A') {
            beginLeafSession('A');
            await leafCache.saveContext(source());
          }
        });
        hook.rerender({ id: accountId });
        const current = seedWorkOrders(client, accountId);
        const other = seedWorkOrders(client, accountId === 'A' ? 'B' : 'A');
        await act(async () => {
          gate.resolve();
          await expect(attempt).resolves.toBe(rejected);
        });
        expect(client.getQueryData(current.key)).toEqual(current.data);
        expect(client.getQueryData(other.key)).toEqual(other.data);
        expect(leafCache.isUnlocked(accountId)).toBe(true);
        expect(hook.result.current.error).toBeNull();
      } finally {
        gate.resolve();
        lockRefresh('B');
        hook.unmount();
        client.clear();
      }
    },
  );
  test('feature context exit retains the shared binding and reentry does not read it again', async () => {
    const { client, wrapper } = setup();
    const initial = twoGroupSource('1');
    mockGetContext.mockResolvedValue(initial);
    mockGetConversationRoom.mockResolvedValue(initial.room);
    const owner = renderHook(() => useLeafContext('A'), { wrapper });
    await waitFor(() => expect(owner.result.current.isSuccess).toBe(true));
    const feature = renderHook(() => useLeafContext('A'), { wrapper });
    const first = renderHook(() => useLeafConversationRoom('A', 'existing', true), { wrapper });
    await waitFor(() => expect(first.result.current.isSuccess).toBe(true));
    first.unmount();
    feature.unmount();
    const second = renderHook(() => useLeafConversationRoom('A', 'existing', true), { wrapper });
    try {
      expect(second.result.current.data).toEqual(initial.room);
      expect(second.result.current.isFetching).toBe(false);
      await act(async () => {
        await Promise.resolve();
      });
      expect(mockGetConversationRoom).toHaveBeenCalledTimes(1);
      expect(mockGetContext).toHaveBeenCalledTimes(1);
      expect(
        client.getQueryCache().find(['leafConversationRoom', 'A', 'existing'])?.cacheTime,
      ).toBe(5 * 60 * 1000);
    } finally {
      second.unmount();
      owner.unmount();
      client.clear();
    }
  });
  test('leaving a feature retains the context used by the mounted session owner', async () => {
    const { client, wrapper } = setup();
    mockGetContext.mockResolvedValue(twoGroupSource('1'));
    const owner = renderHook(() => useLeafContext('A'), { wrapper });
    await waitFor(() => expect(owner.result.current.isSuccess).toBe(true));
    const feature = renderHook(() => useLeafContext('A'), { wrapper });
    try {
      feature.unmount();
      expect(client.getQueryData(['leafContext', 'A'])).toBeDefined();
      expect(owner.result.current.data?.accountId).toBe('A');
      expect(mockGetContext).toHaveBeenCalledTimes(1);
    } finally {
      owner.unmount();
      client.clear();
    }
  });

  test('a remaining consumer completes the shared request after its initiating consumer exits', async () => {
    const { client, wrapper } = setup();
    const pending = deferred<LeafContext>();
    mockGetContext.mockReturnValue(pending.promise);
    const first = renderHook(() => useLeafContext('A'), { wrapper });
    await waitFor(() => expect(mockGetContext).toHaveBeenCalledTimes(1));
    const second = renderHook(() => useLeafContext('A'), { wrapper });
    try {
      first.unmount();
      await act(async () => pending.resolve(twoGroupSource('1')));
      await waitFor(() => expect(second.result.current.isSuccess).toBe(true));
      expect(client.getQueryData<LeafContext>(leafContextKey('A'))?.accountId).toBe('A');
      expect(mockGetContext).toHaveBeenCalledTimes(1);
    } finally {
      pending.resolve(twoGroupSource('1'));
      second.unmount();
      client.clear();
    }
  });

  test('unused binding expires after five minutes of inactive retention', async () => {
    const { client, wrapper } = setup();
    const initial = twoGroupSource('1');
    await leafCache.saveContext(initial);
    mockGetConversationRoom.mockResolvedValue(initial.room);
    const binding = renderHook(() => useLeafConversationRoom('A', 'existing', true), { wrapper });
    await waitFor(() => expect(binding.result.current.isSuccess).toBe(true));
    jest.useFakeTimers();
    try {
      binding.unmount();
      act(() => jest.advanceTimersByTime(5 * 60 * 1000 - 1));
      expect(client.getQueryData(['leafConversationRoom', 'A', 'existing'])).toEqual(initial.room);
      act(() => jest.advanceTimersByTime(1));
      expect(client.getQueryState(['leafConversationRoom', 'A', 'existing'])).toBeUndefined();
    } finally {
      client.clear();
      jest.useRealTimers();
    }
  });
  test('slow background access check leaves binding ready until authoritative context refresh', async () => {
    const { client, wrapper } = setup();
    const initial = twoGroupSource('1');
    mockGetContext.mockResolvedValue(initial);
    mockGetConversationRoom.mockResolvedValue(initial.room);
    const gate = deferred<{ success: boolean; reason: 'manual'; groups: [] }>();
    mockRefreshAccess.mockReturnValue(gate.promise);
    const owner = renderHook(
      () => ({ context: useLeafContext('A'), refresh: useLeafRefresh('A', false) }),
      { wrapper },
    );
    await waitFor(() => expect(owner.result.current.context.isSuccess).toBe(true));
    const binding = renderHook(() => useLeafConversationRoom('A', 'existing', true), { wrapper });
    await waitFor(() => expect(binding.result.current.isSuccess).toBe(true));
    try {
      let attempt!: ReturnType<typeof owner.result.current.refresh.refresh>;
      act(() => {
        attempt = owner.result.current.refresh.refresh('manual');
      });
      await waitFor(() => expect(mockRefreshAccess).toHaveBeenCalledTimes(1));
      expect(binding.result.current.isFetching).toBe(false);
      expect(binding.result.current.isSuccess).toBe(true);
      expect(client.getQueryState(['leafConversationRoom', 'A', 'existing'])?.isInvalidated).toBe(
        false,
      );
      expect(mockGetConversationRoom).toHaveBeenCalledTimes(1);
      await act(async () => {
        gate.resolve({ success: true, reason: 'manual', groups: [] });
        await attempt;
      });
      expect(mockGetContext).toHaveBeenCalledTimes(2);
      expect(mockGetConversationRoom).toHaveBeenCalledTimes(2);
      expect(client.getQueryState(['leafConversationRoom', 'A', 'existing'])?.isInvalidated).toBe(
        false,
      );
    } finally {
      binding.unmount();
      owner.unmount();
      client.clear();
    }
  });
  test('a held voice binding skips background refetch and revalidates once after the call', async () => {
    const { client, wrapper } = setup();
    const initial = twoGroupSource('1');
    mockGetContext.mockResolvedValue(initial);
    mockGetConversationRoom.mockResolvedValue(initial.room);
    mockRefreshAccess.mockResolvedValue({ success: true, reason: 'manual', groups: [] });
    const owner = renderHook(
      () => ({ context: useLeafContext('A'), refresh: useLeafRefresh('A', false) }),
      { wrapper },
    );
    await waitFor(() => expect(owner.result.current.context.isSuccess).toBe(true));
    const binding = renderHook(() => useLeafConversationRoom('A', 'existing', true), { wrapper });
    await waitFor(() => expect(binding.result.current.isSuccess).toBe(true));
    const release = holdLeafConversationRoomRefresh(client, 'A', 'existing');
    try {
      await act(async () => owner.result.current.refresh.refresh('manual'));
      expect(mockGetConversationRoom).toHaveBeenCalledTimes(1);
      expect(client.getQueryState(['leafConversationRoom', 'A', 'existing'])?.isInvalidated).toBe(
        true,
      );
      release();
      await waitFor(() => expect(mockGetConversationRoom).toHaveBeenCalledTimes(2));
      expect(client.getQueryState(['leafConversationRoom', 'A', 'existing'])?.isInvalidated).toBe(
        false,
      );
    } finally {
      release();
      binding.unmount();
      owner.unmount();
      client.clear();
    }
  });
  test.each(['success', 'failure'] as const)(
    '%s access refresh invalidates inactive binding and reentry requires a fresh read',
    async (outcome) => {
      const { client, wrapper } = setup();
      const initial = twoGroupSource('1');
      mockGetContext.mockResolvedValue(initial);
      mockGetConversationRoom.mockResolvedValueOnce(initial.room);
      const failure = new Error('ACCESS_REFRESH_UNAVAILABLE');
      if (outcome === 'success') {
        mockRefreshAccess.mockResolvedValue({ success: true, reason: 'manual', groups: [] });
      } else {
        mockRefreshAccess.mockRejectedValue(failure);
      }
      const owner = renderHook(
        () => ({ context: useLeafContext('A'), refresh: useLeafRefresh('A', false) }),
        { wrapper },
      );
      await waitFor(() => expect(owner.result.current.context.isSuccess).toBe(true));
      const first = renderHook(() => useLeafConversationRoom('A', 'existing', true), { wrapper });
      await waitFor(() => expect(first.result.current.isSuccess).toBe(true));
      first.unmount();
      const fresh = deferred<LeafRoom>();
      mockGetConversationRoom.mockReturnValueOnce(fresh.promise);
      await act(async () => {
        const attempt = owner.result.current.refresh.refresh('manual');
        if (outcome === 'success') await attempt;
        else await expect(attempt).rejects.toBe(failure);
      });
      const key = ['leafConversationRoom', 'A', 'existing'];
      expect(client.getQueryState(key)?.isInvalidated).toBe(true);
      expect(mockGetConversationRoom).toHaveBeenCalledTimes(1);
      const second = renderHook(() => useLeafConversationRoom('A', 'existing', true), { wrapper });
      try {
        await waitFor(() => expect(mockGetConversationRoom).toHaveBeenCalledTimes(2));
        expect(second.result.current.isFetching).toBe(true);
        expect(client.getQueryState(key)?.isInvalidated).toBe(true);
        const revoked: LeafRoom = { ...initial.room!, state: 'REVOKED' };
        await act(async () => fresh.resolve(revoked));
        await waitFor(() => expect(second.result.current.isFetching).toBe(false));
        expect(second.result.current.data?.state).toBe('REVOKED');
        expect(
          currentContext({ ...owner.result.current.context.data!, room: revoked }).room?.state,
        ).toBe('REVOKED');
      } finally {
        second.unmount();
        owner.unmount();
        client.clear();
      }
    },
  );
  test('invalidated retained binding cannot become cached success after HTTP rejection', async () => {
    const { client, wrapper } = setup();
    const initial = twoGroupSource('1');
    mockGetContext.mockResolvedValue(initial);
    mockGetConversationRoom.mockResolvedValueOnce(initial.room);
    mockRefreshAccess.mockResolvedValue({ success: true, reason: 'manual', groups: [] });
    const owner = renderHook(
      () => ({ context: useLeafContext('A'), refresh: useLeafRefresh('A', false) }),
      { wrapper },
    );
    await waitFor(() => expect(owner.result.current.context.isSuccess).toBe(true));
    const first = renderHook(() => useLeafConversationRoom('A', 'existing', true), { wrapper });
    await waitFor(() => expect(first.result.current.isSuccess).toBe(true));
    first.unmount();
    const denied = new AxiosError('Denied');
    denied.response = {
      status: 403,
      statusText: 'Forbidden',
      data: { error_code: 'LEAF_AUTHORIZATION_FAILED' },
      headers: {},
      config: { headers: new AxiosHeaders() },
    };
    mockGetConversationRoom.mockRejectedValue(denied);
    await act(async () => {
      await owner.result.current.refresh.refresh('manual');
    });
    const second = renderHook(() => useLeafConversationRoom('A', 'existing', true), { wrapper });
    try {
      await waitFor(() => expect(second.result.current.isError).toBe(true));
      expect(second.result.current.error).toBe(denied);
      expect(second.result.current.isSuccess).toBe(false);
      expect(client.getQueryState(['leafConversationRoom', 'A', 'existing'])?.isInvalidated).toBe(
        true,
      );
      expect(mockGetConversationRoom).toHaveBeenCalledTimes(2);
    } finally {
      second.unmount();
      owner.unmount();
      client.clear();
    }
  });
  describe.each(['bound-room', 'pending-select', 'draft-upload'] as const)(
    'post-context-rotation %s rejection',
    (phase) => {
      test.each([
        [400, 'SESSION_INVALID', true],
        [401, 'SESSION_INVALID', true],
        [403, 'LEAF_AUTHORIZATION_FAILED', true],
        [400, 'ACCESS_SERVICE_AUTH_FAILED', false],
      ] as const)('HTTP %s %s locks session: %s', async (status, code, locks) => {
        const { client, wrapper } = setup();
        const initial = twoGroupSource();
        const rejected = new AxiosError('Synthetic post-refetch rejection');
        rejected.response = {
          status,
          statusText: 'Rejected',
          data: { error_code: code },
          headers: {},
          config: { headers: new AxiosHeaders() },
        };
        let generation = 0;
        const rejectAfterRotation = async () => {
          expect(mockGetContext).toHaveBeenCalledTimes(2);
          expect(leafCache.generation).not.toBe(generation);
          throw rejected;
        };
        // A late/replica context success must not undo the explicit client session lock.
        mockGetContext.mockResolvedValue(initial);
        mockRefreshAccess.mockResolvedValue({
          success: true,
          reason: 'manual',
          requestId: 'synthetic-post-refetch',
          groups: [],
        });
        mockGetConversationRoom.mockResolvedValueOnce(initial.room);
        if (phase === 'bound-room') mockGetConversationRoom.mockImplementation(rejectAfterRotation);
        if (phase === 'pending-select') mockSelectRoom.mockImplementation(rejectAfterRotation);
        if (phase === 'draft-upload') mockUpsertDraft.mockImplementation(rejectAfterRotation);
        const hook = renderHook(
          () => {
            const context = useLeafContext('A');
            return {
              context,
              bound: useLeafConversationRoom(
                'A',
                'existing',
                phase === 'bound-room' && !!context.data,
              ),
              refresh: useLeafRefresh('A', false),
            };
          },
          { wrapper },
        );
        try {
          await waitFor(() => expect(hook.result.current.context.data?.accountId).toBe('A'));
          if (phase === 'bound-room') {
            await waitFor(() => expect(hook.result.current.bound.data?.state).toBe('READY'));
          } else {
            client.setQueryData(['leafConversationRoom', 'A', 'cached'], initial.room);
          }
          if (phase === 'pending-select')
            await leafCache.write('A', 'pending-room', { type: 'single', groupIds: ['1'] });
          if (phase === 'draft-upload') await leafOutbox.enqueue('A', pendingDraft());
          generation = leafCache.generation;
          const snapshot = hook.result.current.context.data!.groups[0].snapshot;
          await act(async () => {
            await expect(hook.result.current.refresh.refresh('manual')).rejects.toBe(rejected);
          });
          expect(leafCache.generation).not.toBe(generation);
          expect(leafCache.isUnlocked('A')).toBe(!locks);
          expect(hook.result.current.context.locked).toBe(locks);
          expect(hook.result.current.refresh.error).toBe(rejected);
          if (locks) {
            expect(mockGetContext).toHaveBeenCalledTimes(2);
            expect(hook.result.current.context.data).toBeUndefined();
            expect(client.getQueryData(leafContextKey('A'))).toBeUndefined();
            expect(
              client
                .getQueriesData(['leafConversationRoom', 'A'])
                .every(([, data]) => data === undefined),
            ).toBe(true);
          } else {
            expect(hook.result.current.context.data?.groups[0].snapshot).toEqual(snapshot);
            expect(client.getQueryData(leafContextKey('A'))).toBeDefined();
            if (phase === 'pending-select')
              expect(await leafCache.read('A', 'pending-room')).toEqual({
                type: 'single',
                groupIds: ['1'],
              });
            if (phase === 'draft-upload') expect(await leafOutbox.pending('A')).toHaveLength(1);
          }
        } finally {
          hook.unmount();
          client.clear();
        }
      });
    },
  );
  test.each(['REVOKED', 'STALE', 'SYNC_REQUIRED'] as const)(
    'successful sync revalidates existing %s conversation without substituting selected room',
    async (state) => {
      const { client, wrapper } = setup();
      const initial = twoGroupSource();
      const bound: LeafRoom = { ...initial.room!, groupIds: ['1'], state };
      mockGetContext.mockResolvedValue(initial);
      mockGetConversationRoom
        .mockResolvedValueOnce(bound)
        .mockResolvedValue({ ...bound, state: 'READY' });
      mockRefreshAccess.mockResolvedValue({
        success: true,
        reason: 'manual',
        requestId: 'recovery',
        groups: [],
      });
      const hook = renderHook(
        () => {
          const context = useLeafContext('A');
          return {
            context,
            bound: useLeafConversationRoom('A', 'existing', !!context.data),
            refresh: useLeafRefresh('A', false),
          };
        },
        { wrapper },
      );
      try {
        await waitFor(() => expect(hook.result.current.context.data?.accountId).toBe('A'));
        await waitFor(() => expect(hook.result.current.bound.data?.state).toBe(state));
        const generation = leafCache.generation;
        await act(async () => {
          await hook.result.current.refresh.refresh('manual');
        });
        expect(leafCache.generation).not.toBe(generation);
        expect(mockGetConversationRoom.mock.calls).toEqual([['existing'], ['existing']]);
        await waitFor(() => expect(hook.result.current.bound.data?.state).toBe('READY'));
        expect(hook.result.current.bound.data?.groupIds).toEqual(['1']);
        expect(hook.result.current.context.data?.room?.groupIds).toEqual(['2']);
        expect(await leafCache.read('A', 'conversation:existing')).toEqual({
          room: { ...bound, state: 'READY' },
        });
      } finally {
        hook.unmount();
        client.clear();
      }
    },
  );
  test.each(['select', 'write', 'upload', 'unmount'] as const)(
    'refresh lifetime fences deferred %s across logout/account replacement or unmount',
    async (phase) => {
      const { client, wrapper } = setup();
      const initial = twoGroupSource();
      const selected = deferred<LeafRoom>();
      const uploaded = deferred<LeafDraft>();
      const publication = deferred<void>();
      let reachedWrite = false;
      mockGetContext.mockResolvedValue(initial);
      mockRefreshAccess.mockResolvedValue({
        success: true,
        reason: 'manual',
        requestId: 'old',
        groups: [],
      });
      mockSelectRoom.mockReturnValue(selected.promise);
      if (phase === 'upload') mockUpsertDraft.mockReturnValueOnce(uploaded.promise);
      const hook = renderHook(
        ({ accountId }) => ({
          context: useLeafContext(accountId),
          refresh: useLeafRefresh(accountId, false),
        }),
        { wrapper, initialProps: { accountId: 'A' } },
      );
      let spy: jest.SpyInstance | undefined;
      try {
        await waitFor(() => expect(hook.result.current.context.data?.accountId).toBe('A'));
        const pending: LeafRoomRequest = { type: 'single', groupIds: ['1'] };
        await leafCache.write('A', 'pending-room', pending);
        const oldDraft = pendingDraft('1');
        if (phase === 'upload') {
          await leafOutbox.enqueue('A', oldDraft);
          await leafOutbox.enqueue('A', pendingDraft('1'));
        }
        let attempt!: Promise<unknown>;
        act(() => {
          attempt = hook.result.current.refresh.refresh('manual').catch((error: Error) => error);
        });
        await waitFor(() => expect(mockSelectRoom).toHaveBeenCalledWith(pending));
        const oldRoom: LeafRoom = { ...initial.room!, groupIds: ['1'] };
        if (phase === 'write') {
          const write = leafCache.write.bind(leafCache);
          spy = jest
            .spyOn(leafCache, 'write')
            .mockImplementationOnce(async (accountId, name, value) => {
              await write(accountId, name, value);
              reachedWrite = true;
              await publication.promise;
            });
          await act(async () => {
            selected.resolve(oldRoom);
          });
          await waitFor(() => expect(reachedWrite).toBe(true));
        }
        if (phase === 'upload') {
          await act(async () => {
            selected.resolve(oldRoom);
          });
          await waitFor(() => expect(mockUpsertDraft).toHaveBeenCalledTimes(1));
        }
        if (phase === 'unmount') {
          hook.unmount();
          await leafCache.saveContext(source('B'));
          const snapshot = await leafCache.saveContext(initial);
          client.setQueryData(leafContextKey('A'), { ...snapshot, source: 'server' });
        } else {
          act(() => {
            window.dispatchEvent(new Event('leaf:lock'));
          });
          mockGetContext.mockResolvedValue(source('B'));
          act(() => beginLeafSession('B'));
          hook.rerender({ accountId: 'B' });
          await waitFor(() => expect(hook.result.current.context.data?.accountId).toBe('B'));
          mockGetContext.mockResolvedValue(initial);
          act(() => beginLeafSession('A'));
          hook.rerender({ accountId: 'A' });
          await waitFor(() =>
            expect(hook.result.current.context.data?.room?.groupIds).toEqual(['2']),
          );
        }
        const newPending: LeafRoomRequest = { type: 'single', groupIds: ['2'] };
        await leafCache.write('A', 'pending-room', newPending);
        const newDraft = pendingDraft();
        await leafOutbox.enqueue('A', newDraft);
        const ciphertext = localStorage.getItem('leaf:v1:A:context');
        const pendingCiphertext = localStorage.getItem('leaf:v1:A:pending-room');
        const oldDraftCiphertext = localStorage.getItem(`leaf:v1:A:draft:${oldDraft.id}`);
        let outcome: unknown;
        await act(async () => {
          if (phase === 'upload') uploaded.resolve(mockUpsertDraft.mock.calls[0][0]);
          else if (phase === 'write') publication.resolve();
          else selected.resolve(oldRoom);
          outcome = await attempt;
        });
        expect(outcome).toEqual(new Error('LEAF_CACHE_LOCKED'));
        expect(localStorage.getItem('leaf:v1:A:context')).toBe(ciphertext);
        expect(localStorage.getItem('leaf:v1:A:pending-room')).toBe(pendingCiphertext);
        expect(await leafCache.read('A', 'pending-room')).toEqual(newPending);
        expect(client.getQueryData<LeafContext>(leafContextKey('A'))?.room?.groupIds).toEqual([
          '2',
        ]);
        expect((await leafOutbox.pending('A')).map((entry) => entry.draft.id)).toContain(
          newDraft.id,
        );
        expect(mockUpsertDraft).toHaveBeenCalledTimes(phase === 'upload' ? 1 : 0);
        if (phase === 'upload')
          expect(localStorage.getItem(`leaf:v1:A:draft:${oldDraft.id}`)).toBe(oldDraftCiphertext);
        expect(leafCache.isUnlocked('A')).toBe(true);
        if (phase !== 'unmount') expect(hook.result.current.refresh.error).toBeNull();
      } finally {
        publication.resolve();
        spy?.mockRestore();
        hook.unmount();
        client.clear();
      }
    },
  );
  test('ordinary context key rotation permits current pending replay and exact draft acknowledgement', async () => {
    const { client, wrapper } = setup();
    const initial = twoGroupSource();
    mockGetContext.mockResolvedValue(initial);
    mockRefreshAccess.mockResolvedValue({
      success: true,
      reason: 'manual',
      requestId: 'current',
      groups: [],
    });
    const room: LeafRoom = { ...initial.room!, groupIds: ['1'] };
    mockSelectRoom.mockResolvedValue(room);
    const hook = renderHook(
      () => ({ context: useLeafContext('A'), refresh: useLeafRefresh('A', false) }),
      { wrapper },
    );
    try {
      await waitFor(() => expect(hook.result.current.context.data?.accountId).toBe('A'));
      await leafCache.write('A', 'pending-room', { type: 'single', groupIds: ['1'] });
      const draft = pendingDraft('1');
      await leafOutbox.enqueue('A', draft);
      const generation = leafCache.generation;
      let response: unknown;
      await act(async () => {
        response = await hook.result.current.refresh.refresh('manual');
      });
      expect(response).toMatchObject({ success: true });
      expect(leafCache.generation).not.toBe(generation);
      expect(await leafCache.read('A', 'pending-room')).toBeNull();
      expect(await leafOutbox.pending('A')).toEqual([]);
      expect(mockUpsertDraft).toHaveBeenCalledWith(draft);
      expect(client.getQueryData<LeafContext>(leafContextKey('A'))?.room).toEqual(room);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test('session deadline locks the in-memory account key and removes active context', async () => {
    jest.useFakeTimers();
    const { client, wrapper } = setup();
    try {
      const initial = source();
      initial.sessionExpiresAt = new Date(Date.now() + 3600000).toISOString();
      mockGetContext.mockResolvedValue(initial);
      const hook = renderHook(() => useLeafContext('A'), { wrapper });
      await waitFor(() => expect(hook.result.current.data?.accountId).toBe('A'));
      expect(leafCache.isUnlocked('A')).toBe(true);
      await act(async () => jest.advanceTimersByTime(3600000));
      expect(hook.result.current.locked).toBe(true);
      expect(hook.result.current.data).toBeUndefined();
      expect(leafCache.isUnlocked('A')).toBe(false);
      hook.unmount();
    } finally {
      client.clear();
      jest.useRealTimers();
    }
  });
  test('refetch preserves mounted tab room against other-tab global preference and revalidates fresh groups', async () => {
    const { client, wrapper } = setup();
    const initial = source();
    initial.room = {
      type: 'single',
      groupIds: ['1'],
      state: 'READY',
      updatedAt: new Date().toISOString(),
    };
    mockGetContext.mockResolvedValue(initial);
    const hook = renderHook(() => useLeafContext('A'), { wrapper });
    await waitFor(() => expect(hook.result.current.data?.room?.groupIds).toEqual(['1']));
    const refreshed = {
      ...initial,
      room: { ...initial.room, type: 'all-group' as const, groupIds: ['2'] },
      groups: [...initial.groups, { ...initial.groups[0], groupId: '2' }],
    };
    mockGetContext.mockResolvedValue(refreshed);
    await act(async () => {
      await hook.result.current.refetch();
    });
    expect(hook.result.current.data?.room?.groupIds).toEqual(['1']);
    expect(hook.result.current.data?.room?.type).toBe('single');
    await waitFor(() =>
      expect(hook.result.current.data?.groups.map((group) => group.groupId)).toEqual(['1', '2']),
    );
    mockGetContext.mockResolvedValue({ ...refreshed, groups: [refreshed.groups[1]] });
    await act(async () => {
      await hook.result.current.refetch();
    });
    expect(hook.result.current.data?.room?.groupIds).toEqual(['1']);
    await waitFor(() => expect(hook.result.current.data?.room?.state).toBe('REVOKED'));
    hook.unmount();
    client.clear();
  });
  test('mixed aggregate failure refreshes a recovered independent Group without unlocking invalid Groups', async () => {
    const { client, wrapper } = setup();
    const initial = twoGroupSource('1');
    initial.groups = initial.groups.map(({ snapshot: _snapshot, ...group }) => ({
      ...group,
      state: 'INVALID' as const,
    }));
    initial.room!.state = 'SYNC_REQUIRED';
    const recovered = twoGroupSource('1');
    const { snapshot: _snapshot, ...invalid } = recovered.groups[1];
    recovered.groups[1] = { ...invalid, state: 'INVALID', lastError: 'ACCESS_IDENTITY_MISMATCH' };
    mockGetContext.mockResolvedValueOnce(initial).mockResolvedValue(recovered);
    mockRefreshAccess.mockResolvedValue({
      success: false,
      reason: 'manual',
      requestId: 'mixed',
      groups: [
        { groupId: '1', success: true, version: 'AR-recovered' },
        { groupId: '2', success: false, errorCode: 'ACCESS_IDENTITY_MISMATCH' },
      ],
    });
    const hook = renderHook(
      () => ({ context: useLeafContext('A'), refresh: useLeafRefresh('A', false) }),
      { wrapper },
    );
    await waitFor(() => expect(hook.result.current.context.data?.groups[0].state).toBe('INVALID'));
    await act(async () => {
      await expect(hook.result.current.refresh.refresh('manual')).rejects.toThrow(
        'LEAF_REFRESH_FAILED',
      );
    });
    expect(hook.result.current.context.data?.groups[0].state).toBe('FRESH');
    expect(hook.result.current.context.data?.room?.state).toBe('READY');
    expect(hook.result.current.context.data?.groups[1].state).toBe('INVALID');
    expect(hook.result.current.context.data?.groups[1].snapshot).toBeUndefined();
    expect(leafCache.isUnlocked('A')).toBe(true);
    expect(hook.result.current.refresh.error?.message).toBe('LEAF_REFRESH_FAILED');
    expect(mockSelectRoom).not.toHaveBeenCalled();
    expect(mockUpsertDraft).not.toHaveBeenCalled();
    hook.unmount();
    client.clear();
  });
  test('mounted mixed-group open failure does not repeat all-group daily acquisition every minute', async () => {
    jest.useFakeTimers();
    const { client, wrapper } = setup();
    const view = twoGroupSource('1');
    const { snapshot: _snapshot, ...invalid } = view.groups[1];
    view.groups[1] = { ...invalid, state: 'INVALID', lastError: 'ACCESS_IDENTITY_MISMATCH' };
    mockGetContext.mockResolvedValue(view);
    mockRefreshAccess.mockImplementation(async (request) => ({
      ...request,
      success: false,
      groups: [
        { groupId: '1', success: true, version: 'AR-current' },
        { groupId: '2', success: false, errorCode: 'ACCESS_IDENTITY_MISMATCH' },
      ],
    }));
    const hook = renderHook(
      () => {
        const context = useLeafContext('A');
        return { context, refresh: useLeafRefresh('A', !!context.data && !context.locked) };
      },
      { wrapper },
    );
    try {
      await waitFor(() =>
        expect(hook.result.current.refresh.error?.message).toBe('LEAF_REFRESH_FAILED'),
      );
      expect(mockRefreshAccess).toHaveBeenCalledTimes(1);
      await act(async () => {
        jest.advanceTimersByTime(3 * 60000);
      });
      expect(mockRefreshAccess).toHaveBeenCalledTimes(1);
      expect(hook.result.current.context.data?.groups[0].state).toBe('FRESH');
      expect(hook.result.current.context.data?.groups[1].state).toBe('INVALID');
    } finally {
      hook.unmount();
      client.clear();
      jest.useRealTimers();
    }
  });
  test('manual partial refresh exposes failure and strips denied group cached allow', async () => {
    const { client, wrapper } = setup();
    const context = await leafCache.saveContext(source());
    client.setQueryData(leafContextKey('A'), { ...context, source: 'server' });
    mockRefreshAccess.mockResolvedValue({
      success: false,
      reason: 'manual',
      requestId: 'test',
      groups: [{ groupId: '1', success: false, errorCode: 'ACCESS_NO_GROUP_ACCESS' }],
    });
    const hook = renderHook(() => useLeafRefresh('A', false), { wrapper });
    await act(async () => {
      await expect(hook.result.current.refresh('manual')).rejects.toThrow('LEAF_REFRESH_FAILED');
      await new Promise((finish) => setTimeout(finish, 0));
    });
    expect(hook.result.current.error?.message).toBe('LEAF_REFRESH_FAILED');
    expect((await leafCache.read<LeafContext>('A', 'context'))?.groups[0].snapshot).toBeUndefined();
    expect(leafCache.isUnlocked('A')).toBe(true);
    hook.unmount();
    client.clear();
  });
  test.each(['SESSION_INVALID', 'LEAF_AUTHORIZATION_FAILED', 'LOGIN_IDENTITY_MISMATCH'])(
    'context HTTP 400 session rejection %s locks the account and clears retained queries',
    async (code) => {
      const rejected = new AxiosError('Session rejected');
      rejected.response = {
        status: 400,
        statusText: 'Rejected',
        data: { success: false, error_code: code },
        headers: {},
        config: { headers: new AxiosHeaders() },
      };
      const { client, wrapper } = setup();
      mockGetContext.mockResolvedValueOnce(source()).mockRejectedValueOnce(rejected);
      const hook = renderHook(() => useLeafContext('A'), { wrapper });
      try {
        await waitFor(() => expect(hook.result.current.data?.accountId).toBe('A'));
        client.setQueryData(['leafConversationRoom', 'A', 'conversation'], { private: 'A' });
        await act(async () => {
          await hook.result.current.refetch();
        });
        await waitFor(() => expect(hook.result.current.locked).toBe(true));
        expect(hook.result.current.data).toBeUndefined();
        expect(leafCache.isUnlocked('A')).toBe(false);
        expect(client.getQueryData(leafContextKey('A'))).toBeUndefined();
        expect(client.getQueryData(['leafConversationRoom', 'A', 'conversation'])).toBeUndefined();
      } finally {
        hook.unmount();
        client.clear();
      }
    },
  );
  test('context Group identity mismatch does not lock the account session', async () => {
    const rejected = new AxiosError('Group identity rejected');
    rejected.response = {
      status: 400,
      statusText: 'Rejected',
      data: { success: false, error_code: 'ACCESS_IDENTITY_MISMATCH' },
      headers: {},
      config: { headers: new AxiosHeaders() },
    };
    const { client, wrapper } = setup();
    mockGetContext.mockResolvedValueOnce(source()).mockRejectedValueOnce(rejected);
    const hook = renderHook(() => useLeafContext('A'), { wrapper });
    try {
      await waitFor(() => expect(hook.result.current.data?.accountId).toBe('A'));
      await act(async () => {
        await hook.result.current.refetch();
      });
      expect(hook.result.current.locked).toBe(false);
      expect(leafCache.isUnlocked('A')).toBe(true);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test.each([
    [400, 'SESSION_INVALID', true],
    [400, 'LEAF_AUTHORIZATION_FAILED', true],
    [400, 'LOGIN_IDENTITY_MISMATCH', true],
    [400, 'ACCESS_IDENTITY_MISMATCH', false],
    [403, 'ACCESS_IDENTITY_MISMATCH', false],
  ] as const)(
    'context refetch HTTP %s %s locks account and clears account queries: %s',
    async (status, code, locks) => {
      const rejected = new AxiosError('Rejected');
      rejected.response = {
        status,
        statusText: 'Rejected',
        data: { success: false, error_code: code },
        headers: {},
        config: { headers: new AxiosHeaders() },
      };
      const { client, wrapper } = setup();
      mockGetContext.mockResolvedValueOnce(source()).mockRejectedValueOnce(rejected);
      const hook = renderHook(() => useLeafContext('A'), { wrapper });
      try {
        await waitFor(() => expect(hook.result.current.data?.accountId).toBe('A'));
        client.setQueryData(['leafConversationRoom', 'A', 'conversation'], {
          private: 'A',
        });
        await act(async () => {
          await hook.result.current.refetch();
        });

        expect(hook.result.current.locked).toBe(locks);
        expect(leafCache.isUnlocked('A')).toBe(!locks);
        if (locks) {
          expect(hook.result.current.data).toBeUndefined();
          expect(client.getQueryData(leafContextKey('A'))).toBeUndefined();
          expect(
            client
              .getQueriesData(['leafConversationRoom', 'A'])
              .every(([, data]) => data === undefined),
          ).toBe(true);
        } else {
          expect(hook.result.current.data?.accountId).toBe('A');
          expect(client.getQueryData(leafContextKey('A'))).toBeDefined();
          expect(client.getQueryData(['leafConversationRoom', 'A', 'conversation'])).toEqual({
            private: 'A',
          });
        }
      } finally {
        hook.unmount();
        client.clear();
      }
    },
  );
  test.each([
    [400, 'LEAF_AUTHORIZATION_FAILED'],
    [400, 'LOGIN_IDENTITY_MISMATCH'],
    [401, 'SESSION_INVALID'],
    [403, 'SESSION_INVALID'],
  ])(
    'sync HTTP %s %s immediately locks account context and conversation queries',
    async (status, code) => {
      const rejected = new AxiosError('Rejected');
      rejected.response = {
        status: Number(status),
        statusText: 'Rejected',
        data: { success: false, error_code: code },
        headers: {},
        config: { headers: new AxiosHeaders() },
      };
      const { client, wrapper } = setup();
      mockGetContext.mockResolvedValue(source());
      mockRefreshAccess.mockRejectedValue(rejected);
      const hook = renderHook(
        () => ({
          context: useLeafContext('A'),
          refresh: useLeafRefresh('A', false),
        }),
        { wrapper },
      );
      try {
        await waitFor(() => expect(hook.result.current.context.data?.accountId).toBe('A'));
        client.setQueryData(['leafConversationRoom', 'A', 'conversation'], { private: 'A' });
        await act(async () => {
          await expect(hook.result.current.refresh.refresh('manual')).rejects.toBe(rejected);
        });
        expect(hook.result.current.context.locked).toBe(true);
        expect(hook.result.current.context.data).toBeUndefined();
        expect(leafCache.isUnlocked('A')).toBe(false);
        expect(client.getQueryData(leafContextKey('A'))).toBeUndefined();
        expect(client.getQueryData(['leafConversationRoom', 'A', 'conversation'])).toBeUndefined();
        expect(hook.result.current.refresh.error).toBe(rejected);
      } finally {
        hook.unmount();
        client.clear();
      }
    },
  );
  test.each(['SESSION_INVALID', 'LEAF_AUTHORIZATION_FAILED', 'LOGIN_IDENTITY_MISMATCH'])(
    'sync response rejection %s immediately locks account context and conversation queries',
    async (code) => {
      const { client, wrapper } = setup();
      mockGetContext.mockResolvedValue(source());
      mockRefreshAccess.mockResolvedValue({
        success: false,
        reason: 'manual',
        requestId: 'test',
        groups: [{ groupId: '1', success: false, errorCode: code }],
      });
      const hook = renderHook(
        () => ({
          context: useLeafContext('A'),
          refresh: useLeafRefresh('A', false),
        }),
        { wrapper },
      );
      try {
        await waitFor(() => expect(hook.result.current.context.data?.accountId).toBe('A'));
        client.setQueryData(['leafConversationRoom', 'A', 'conversation'], { private: 'A' });
        await act(async () => {
          await expect(hook.result.current.refresh.refresh('manual')).rejects.toThrow(
            'LEAF_REFRESH_FAILED',
          );
        });
        expect(hook.result.current.context.locked).toBe(true);
        expect(hook.result.current.context.data).toBeUndefined();
        expect(leafCache.isUnlocked('A')).toBe(false);
        expect(client.getQueryData(leafContextKey('A'))).toBeUndefined();
        expect(client.getQueryData(['leafConversationRoom', 'A', 'conversation'])).toBeUndefined();
        expect(hook.result.current.refresh.error?.message).toBe('LEAF_REFRESH_FAILED');
      } finally {
        hook.unmount();
        client.clear();
      }
    },
  );
  test.each([
    'network',
    'service-http',
    'ACCESS_TRANSPORT_FAILED',
    'ACCESS_SERVICE_AUTH_FAILED',
    'ACCESS_SECRET_UNAVAILABLE',
  ])('sync %s failure retains only dated bounded cache without reporting success', async (code) => {
    const { client, wrapper } = setup();
    const initial = source();
    initial.room = { type: 'single', groupIds: ['1'], state: 'READY', updatedAt: initial.servedAt };
    initial.groups[0].snapshot!.capturedAt = new Date(Date.now() - 25 * 3600000).toISOString();
    mockGetContext.mockResolvedValue(initial);
    if (code === 'network') mockRefreshAccess.mockRejectedValue(new AxiosError('Network Error'));
    else if (code === 'service-http') {
      const failed = new AxiosError('Service authentication failed');
      failed.response = {
        status: 400,
        statusText: 'Failed',
        data: { error_code: 'ACCESS_SERVICE_AUTH_FAILED' },
        headers: {},
        config: { headers: new AxiosHeaders() },
      };
      mockRefreshAccess.mockRejectedValue(failed);
    } else
      mockRefreshAccess.mockResolvedValue({
        success: false,
        reason: 'manual',
        requestId: 'transport',
        groups: [{ groupId: '1', success: false, errorCode: code }],
      });
    const hook = renderHook(
      () => ({
        context: useLeafContext('A'),
        refresh: useLeafRefresh('A', false),
      }),
      { wrapper },
    );
    try {
      await waitFor(() => expect(hook.result.current.context.data?.groups[0].state).toBe('CACHED'));
      const before = hook.result.current.context.data!;
      await act(async () => {
        await expect(hook.result.current.refresh.refresh('manual')).rejects.toThrow();
      });
      const after = hook.result.current.context.data!;
      expect(hook.result.current.refresh.error).toBeInstanceOf(Error);
      expect(hook.result.current.context.locked).toBe(false);
      expect(leafCache.isUnlocked('A')).toBe(true);
      expect(after.groups[0].snapshot).toEqual(before.groups[0].snapshot);
      expect(after.groups[0].state).toBe('CACHED');
      expect(after.room?.state).toBe('READY');
      const expires = Date.parse(initial.groups[0].snapshot!.capturedAt) + initial.cacheMaxAgeMs;
      expect(currentContext(after, expires).room?.state).toBe('STALE');
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test('late rejected A refresh cannot lock a newly authenticated A after A/B/A', async () => {
    const { client, wrapper } = setup();
    const initial = source();
    await leafCache.saveContext(initial);
    let reject!: (error: AxiosError) => void;
    mockRefreshAccess.mockReturnValue(
      new Promise((_resolve, fail) => {
        reject = fail;
      }),
    );
    const hook = renderHook(() => useLeafRefresh('A', false), { wrapper });
    try {
      const rejected = new AxiosError('Rejected');
      rejected.response = {
        status: 401,
        statusText: 'Rejected',
        data: { error_code: 'SESSION_INVALID' },
        headers: {},
        config: { headers: new AxiosHeaders() },
      };
      await act(async () => {
        const attempt = hook.result.current.refresh('manual');
        window.dispatchEvent(new Event('leaf:lock'));
        beginLeafSession('B');
        await leafCache.saveContext(source('B'));
        beginLeafSession('A');
        await leafCache.saveContext(initial);
        reject(rejected);
        await expect(attempt).rejects.toBe(rejected);
      });
      expect(leafCache.isUnlocked('A')).toBe(true);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test.each(['REVOKED', 'STALE', 'SYNC_REQUIRED'] as const)(
    'authoritative same-room refetch restricts READY to %s and can restore it',
    async (state) => {
      const { client, wrapper } = setup();
      const initial = source();
      initial.room = {
        type: 'single',
        groupIds: ['1'],
        state: 'READY',
        updatedAt: initial.servedAt,
      };
      mockGetContext.mockResolvedValue(initial);
      const hook = renderHook(() => useLeafContext('A'), { wrapper });
      try {
        await waitFor(() => expect(hook.result.current.data?.room?.state).toBe('READY'));
        mockGetContext.mockResolvedValue({ ...initial, room: { ...initial.room, state } });
        await act(async () => {
          await hook.result.current.refetch();
        });
        await waitFor(() => expect(hook.result.current.data?.room?.state).toBe(state));
        mockGetContext.mockResolvedValue(initial);
        await act(async () => {
          await hook.result.current.refetch();
        });
        await waitFor(() => expect(hook.result.current.data?.room?.state).toBe('READY'));
      } finally {
        hook.unmount();
        client.clear();
      }
    },
  );
  test('different cloud selection cannot restore this tab restrictive room', async () => {
    const { client, wrapper } = setup();
    const initial = source();
    initial.room = {
      type: 'single',
      groupIds: ['1'],
      state: 'REVOKED',
      updatedAt: initial.servedAt,
    };
    mockGetContext.mockResolvedValue(initial);
    const hook = renderHook(() => useLeafContext('A'), { wrapper });
    try {
      await waitFor(() => expect(hook.result.current.data?.accountId).toBe('A'));
      mockGetContext.mockResolvedValue({
        ...initial,
        groups: [...initial.groups, { ...initial.groups[0], groupId: '2' }],
        room: { ...initial.room, groupIds: ['2'], state: 'READY' },
      });
      await act(async () => {
        await hook.result.current.refetch();
      });
      expect(hook.result.current.data?.room?.groupIds).toEqual(['1']);
      expect(hook.result.current.data?.room?.state).toBe('REVOKED');
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test.each(['response', 'transport-error'])(
    'late conversation %s after A/B/A cannot overwrite ciphertext or publish cached room',
    async (outcome) => {
      const { client, wrapper } = setup();
      const initial = source();
      await leafCache.saveContext(initial);
      let resolve!: (room: LeafRoom) => void;
      let reject!: (error: AxiosError) => void;
      mockGetConversationRoom.mockReturnValue(
        new Promise((finish, fail) => {
          resolve = finish;
          reject = fail;
        }),
      );
      const hook = renderHook(() => useLeafConversationRoom('A', 'conversation', true), {
        wrapper,
      });
      try {
        await waitFor(() => expect(mockGetConversationRoom).toHaveBeenCalledTimes(1));
        await act(async () => {
          beginLeafSession('B');
          await leafCache.saveContext(source('B'));
          beginLeafSession('A');
          await leafCache.saveContext(initial);
        });
        const currentRoom: LeafRoom = {
          type: 'single',
          groupIds: ['2'],
          state: 'READY',
          updatedAt: initial.servedAt,
        };
        await leafCache.write('A', 'conversation:conversation', { room: currentRoom });
        const ciphertext = localStorage.getItem('leaf:v1:A:conversation:conversation');
        await act(async () => {
          if (outcome === 'response') resolve({ ...currentRoom, groupIds: ['1'] });
          else reject(new AxiosError('Network Error'));
        });
        await waitFor(() => expect(hook.result.current.isFetching).toBe(false));
        expect(localStorage.getItem('leaf:v1:A:conversation:conversation')).toBe(ciphertext);
        expect(hook.result.current.data).toBeUndefined();
        expect(hook.result.current.error?.message).toBe('LEAF_CACHE_LOCKED');
      } finally {
        hook.unmount();
        client.clear();
      }
    },
  );
  test('same-generation conversation transport failure restores encrypted room', async () => {
    const { client, wrapper } = setup();
    const initial = source();
    await leafCache.saveContext(initial);
    const room: LeafRoom = {
      type: 'single',
      groupIds: ['1'],
      state: 'READY',
      updatedAt: initial.servedAt,
    };
    await leafCache.write('A', 'conversation:conversation', { room });
    mockGetConversationRoom.mockRejectedValue(new AxiosError('Network Error'));
    const hook = renderHook(() => useLeafConversationRoom('A', 'conversation', true), { wrapper });
    try {
      await waitFor(() => expect(hook.result.current.isSuccess).toBe(true));
      expect(hook.result.current.data).toEqual(room);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test.each(['write', 'read'] as const)(
    'generation change after conversation cache %s completes prevents publication',
    async (phase) => {
      const { client, wrapper } = setup();
      const initial = source();
      await leafCache.saveContext(initial);
      const room: LeafRoom = {
        type: 'single',
        groupIds: ['1'],
        state: 'READY',
        updatedAt: initial.servedAt,
      };
      await leafCache.write('A', 'conversation:conversation', { room });
      let reached = false;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const write = leafCache.write.bind(leafCache);
      const read = leafCache.read.bind(leafCache);
      const spy =
        phase === 'write'
          ? jest
              .spyOn(leafCache, 'write')
              .mockImplementationOnce(async (accountId, name, value) => {
                await write(accountId, name, value);
                reached = true;
                await gate;
              })
          : jest
              .spyOn(leafCache, 'read')
              .mockImplementationOnce(
                async <T,>(accountId: string, name: string): Promise<T | null> => {
                  const value = await read<T>(accountId, name);
                  reached = true;
                  await gate;
                  return value;
                },
              );
      if (phase === 'write') mockGetConversationRoom.mockResolvedValue(room);
      else mockGetConversationRoom.mockRejectedValue(new AxiosError('Network Error'));
      const hook = renderHook(() => useLeafConversationRoom('A', 'conversation', true), {
        wrapper,
      });
      try {
        await waitFor(() => expect(reached).toBe(true));
        await act(async () => {
          beginLeafSession('B');
          await leafCache.saveContext(source('B'));
          beginLeafSession('A');
          await leafCache.saveContext(initial);
        });
        await leafCache.write('A', 'conversation:conversation', {
          room: { ...room, groupIds: ['2'] },
        });
        const ciphertext = localStorage.getItem('leaf:v1:A:conversation:conversation');
        await act(async () => {
          release();
        });
        await waitFor(() => expect(hook.result.current.isFetching).toBe(false));
        expect(hook.result.current.data).toBeUndefined();
        expect(hook.result.current.error?.message).toBe('LEAF_CACHE_LOCKED');
        expect(localStorage.getItem('leaf:v1:A:conversation:conversation')).toBe(ciphertext);
      } finally {
        release();
        spy.mockRestore();
        hook.unmount();
        client.clear();
      }
    },
  );
  test('server 403 never falls back to cached account context', async () => {
    const denied = new AxiosError('Denied');
    denied.response = {
      status: 403,
      statusText: 'Forbidden',
      data: {},
      headers: {},
      config: { headers: new AxiosHeaders() },
    };
    mockGetContext.mockResolvedValueOnce(source()).mockRejectedValueOnce(denied);
    const { client, wrapper } = setup();
    const hook = renderHook(() => useLeafContext('A'), { wrapper });
    await waitFor(() => expect(hook.result.current.data?.accountId).toBe('A'));
    await act(async () => {
      await hook.result.current.refetch();
    });
    await waitFor(() => expect(hook.result.current.locked).toBe(true));
    expect(hook.result.current.data).toBeUndefined();
    expect(leafCache.isUnlocked('A')).toBe(false);
    hook.unmount();
    client.clear();
  });
  test('query data strips key, leaf lock clears account query and cannot remount key', async () => {
    mockGetContext.mockResolvedValue(source());
    const { client, wrapper } = setup();
    const hook = renderHook(() => useLeafContext('A'), { wrapper });
    await waitFor(() => expect(hook.result.current.data?.accountId).toBe('A'));
    expect('cacheKey' in hook.result.current.data!).toBe(false);
    act(() => {
      window.dispatchEvent(new CustomEvent('leaf:lock'));
    });
    await waitFor(() => expect(hook.result.current.locked).toBe(true));
    expect(hook.result.current.data).toBeUndefined();
    expect(leafCache.isUnlocked('A')).toBe(false);
    expect(client.getQueryData(leafContextKey('A'))).toBeUndefined();
    hook.unmount();
    client.clear();
  });
  test('explicit refetch after lock cannot fetch or save a successful same-account context', async () => {
    const initial = source();
    mockGetContext.mockResolvedValue(initial);
    const { client, wrapper } = setup();
    const hook = renderHook(() => useLeafContext('A'), { wrapper });
    try {
      await waitFor(() => expect(hook.result.current.data?.accountId).toBe('A'));
      act(() => {
        window.dispatchEvent(new Event('leaf:lock'));
      });
      await act(async () => {
        await hook.result.current.refetch();
      });
      expect(mockGetContext).toHaveBeenCalledTimes(1);
      expect(hook.result.current.locked).toBe(true);
      expect(hook.result.current.data).toBeUndefined();
      expect(leafCache.isUnlocked('A')).toBe(false);
      expect(client.getQueryData(leafContextKey('A'))).toBeUndefined();
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test('locked A can transition to B and authenticate A anew without blocking ordinary refetch', async () => {
    const initial = source();
    const other = source('B');
    mockGetContext.mockResolvedValue(initial);
    const { client, wrapper } = setup();
    const hook = renderHook(({ accountId }) => useLeafContext(accountId), {
      wrapper,
      initialProps: { accountId: 'A' },
    });
    try {
      await waitFor(() => expect(hook.result.current.data?.accountId).toBe('A'));
      act(() => {
        window.dispatchEvent(new Event('leaf:lock'));
      });
      expect(leafCache.isUnlocked('A')).toBe(false);
      mockGetContext.mockResolvedValue(other);
      act(() => beginLeafSession('B'));
      hook.rerender({ accountId: 'B' });
      await waitFor(() => expect(hook.result.current.data?.accountId).toBe('B'));
      expect(hook.result.current.locked).toBe(false);
      expect(leafCache.isUnlocked('B')).toBe(true);
      mockGetContext.mockResolvedValue(initial);
      act(() => beginLeafSession('A'));
      hook.rerender({ accountId: 'A' });
      await waitFor(() => expect(hook.result.current.data?.accountId).toBe('A'));
      const generation = leafCache.generation;
      await act(async () => {
        await hook.result.current.refetch();
      });
      expect(leafCache.generation).not.toBe(generation);
      expect(hook.result.current.locked).toBe(false);
      expect(leafCache.isUnlocked('A')).toBe(true);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test('same-account remount after lock cannot restore context without fresh login', async () => {
    const initial = source();
    mockGetContext.mockResolvedValue(initial);
    const { client, wrapper } = setup();
    const first = renderHook(() => useLeafContext('A'), { wrapper });
    await waitFor(() => expect(first.result.current.data?.accountId).toBe('A'));
    act(() => {
      window.dispatchEvent(new Event('leaf:lock'));
    });
    first.unmount();
    const second = renderHook(() => useLeafContext('A'), { wrapper });
    try {
      await act(async () => {
        await second.result.current.refetch();
      });
      expect(second.result.current.locked).toBe(true);
      expect(second.result.current.data).toBeUndefined();
      expect(leafCache.isUnlocked('A')).toBe(false);
      expect(mockGetContext).toHaveBeenCalledTimes(1);
    } finally {
      second.unmount();
      client.clear();
    }
  });
  test('account-ID A/B/A changes alone cannot reopen a locked lifetime', async () => {
    mockGetContext.mockResolvedValue(source());
    const { client, wrapper } = setup();
    const hook = renderHook(({ accountId }) => useLeafContext(accountId), {
      wrapper,
      initialProps: { accountId: 'A' },
    });
    try {
      await waitFor(() => expect(hook.result.current.data?.accountId).toBe('A'));
      act(() => window.dispatchEvent(new Event('leaf:lock')));
      hook.rerender({ accountId: 'B' });
      await act(async () => {
        await hook.result.current.refetch();
      });
      hook.rerender({ accountId: 'A' });
      await act(async () => {
        await hook.result.current.refetch();
      });
      expect(hook.result.current.locked).toBe(true);
      expect(hook.result.current.data).toBeUndefined();
      expect(mockGetContext).toHaveBeenCalledTimes(1);
      expect(leafCache.isUnlocked('A')).toBe(false);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test('fresh same-account login permits remount and rejects the earlier session response', async () => {
    const old = deferred<LeafContext>();
    const initial = twoGroupSource('1');
    const fresh = twoGroupSource('2');
    mockGetContext.mockReturnValueOnce(old.promise).mockResolvedValue(fresh);
    const { client, wrapper } = setup();
    const first = renderHook(() => useLeafContext('A'), { wrapper });
    await waitFor(() => expect(mockGetContext).toHaveBeenCalledTimes(1));
    act(() => window.dispatchEvent(new Event('leaf:lock')));
    first.unmount();
    beginLeafSession('A');
    const second = renderHook(() => useLeafContext('A'), { wrapper });
    try {
      await waitFor(() => expect(second.result.current.data?.room?.groupIds).toEqual(['2']));
      const ciphertext = localStorage.getItem('leaf:v1:A:context');
      const generation = leafCache.generation;
      await act(async () => {
        old.resolve(initial);
        await old.promise;
      });
      expect(leafCache.generation).toBe(generation);
      expect(localStorage.getItem('leaf:v1:A:context')).toBe(ciphertext);
      expect((await leafCache.read<LeafContext>('A', 'context'))?.room?.groupIds).toEqual(['2']);
      expect(second.result.current.data?.room?.groupIds).toEqual(['2']);
      expect(second.result.current.locked).toBe(false);
      await act(async () => {
        await second.result.current.refetch();
      });
      expect(leafCache.generation).not.toBe(generation);
      expect(second.result.current.locked).toBe(false);
    } finally {
      second.unmount();
      client.clear();
    }
  });
  test('logout racing context response cannot unlock late A response', async () => {
    let resolve!: (value: LeafContext) => void;
    mockGetContext.mockReturnValue(
      new Promise((finish) => {
        resolve = finish;
      }),
    );
    const { client, wrapper } = setup();
    const hook = renderHook(() => useLeafContext('A'), { wrapper });
    await waitFor(() => expect(mockGetContext).toHaveBeenCalled());
    await act(async () => {
      window.dispatchEvent(new CustomEvent('leaf:lock'));
      resolve(source());
      await new Promise((finish) => setTimeout(finish, 0));
    });
    await waitFor(() => expect(hook.result.current.locked).toBe(true));
    expect(leafCache.isUnlocked('A')).toBe(false);
    hook.unmount();
    client.clear();
  });
  test('account switch B cannot display cached A context', async () => {
    mockGetContext.mockResolvedValueOnce(source('A')).mockResolvedValueOnce(source('B'));
    const { client, wrapper } = setup();
    const hook = renderHook(({ accountId }) => useLeafContext(accountId), {
      wrapper,
      initialProps: { accountId: 'A' },
    });
    await waitFor(() => expect(hook.result.current.data?.accountId).toBe('A'));
    act(() => beginLeafSession('B'));
    hook.rerender({ accountId: 'B' });
    await waitFor(() => expect(hook.result.current.data?.accountId).toBe('B'));
    expect(leafCache.isUnlocked('A')).toBe(false);
    hook.unmount();
    client.clear();
  });
  test('authenticated route remount can use encrypted cache on network failure', async () => {
    mockGetContext
      .mockResolvedValueOnce(source())
      .mockRejectedValueOnce(new AxiosError('Network Error'));
    const { client, wrapper } = setup();
    const first = renderHook(() => useLeafContext('A'), { wrapper });
    await waitFor(() => expect(first.result.current.data?.source).toBe('server'));
    first.unmount();
    const second = renderHook(() => useLeafContext('A'), { wrapper });
    await waitFor(() => expect(second.result.current.data?.source).toBe('cache'));
    second.unmount();
    client.clear();
  });
  test('offline room selection changes context without a network call', async () => {
    const originalOnline = navigator.onLine;
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    const { client, wrapper } = setup();
    const raw = source();
    const context = await leafCache.saveContext(raw);
    client.setQueryData(leafContextKey('A'), { ...context, source: 'cache' });
    const hook = renderHook(() => useSelectLeafRoom('A'), { wrapper });
    await act(async () => {
      await hook.result.current.mutateAsync({ type: 'single', groupIds: ['1'] });
      await new Promise((finish) => setTimeout(finish, 0));
    });
    expect(mockSelectRoom).not.toHaveBeenCalled();
    expect(await leafCache.read('A', 'pending-room')).toEqual({ type: 'single', groupIds: ['1'] });
    hook.unmount();
    client.clear();
    Object.defineProperty(navigator, 'onLine', { value: originalOnline, configurable: true });
  });
});
