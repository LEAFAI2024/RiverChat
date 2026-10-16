import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { QueryKeys, dataService } from 'librechat-data-provider';
import type { LeafRefreshReason, LeafRoom, LeafRoomRequest } from 'librechat-data-provider';
import type { CachedLeafContext } from './cache';
import { leafCache, leafOutbox } from './cache';
import { dailyDue, refreshAccount, RefreshFailure } from './lifecycle';
import { currentContext, validateLocalRoom, applyRefreshFailure } from './context';
import {
  captureLeafSession,
  isLeafSessionCurrent,
  lockActiveLeafSession,
  subscribeLeafSession,
} from './session';

export const leafContextKey = (accountId: string) => [QueryKeys.leafContext, accountId];
export type LeafViewContext = CachedLeafContext & { source: 'server' | 'cache' };
const heldConversationRoomRefreshes = new Map<string, number>();

const conversationRoomIdentity = (accountId: string, conversationId: string) =>
  JSON.stringify([accountId, conversationId]);

export function holdLeafConversationRoomRefresh(
  queryClient: QueryClient,
  accountId: string,
  conversationId: string,
): () => void {
  const identity = conversationRoomIdentity(accountId, conversationId);
  const queryKey = [QueryKeys.leafConversationRoom, accountId, conversationId];
  heldConversationRoomRefreshes.set(
    identity,
    (heldConversationRoomRefreshes.get(identity) ?? 0) + 1,
  );
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const holds = heldConversationRoomRefreshes.get(identity) ?? 0;
    if (holds > 1) {
      heldConversationRoomRefreshes.set(identity, holds - 1);
      return;
    }
    heldConversationRoomRefreshes.delete(identity);
    if (queryClient.getQueryState(queryKey)?.isInvalidated) {
      void queryClient.refetchQueries({ queryKey, type: 'active' });
    }
  };
}

function isConversationRoomRefreshHeld(queryKey: readonly unknown[]): boolean {
  if (queryKey[0] !== QueryKeys.leafConversationRoom) return false;
  const accountId = queryKey[1];
  const conversationId = queryKey[2];
  return (
    typeof accountId === 'string' &&
    typeof conversationId === 'string' &&
    heldConversationRoomRefreshes.has(conversationRoomIdentity(accountId, conversationId))
  );
}

const leafSessionRejectionCodes = new Set([
  'SESSION_INVALID',
  'LEAF_AUTHORIZATION_FAILED',
  'LOGIN_IDENTITY_MISMATCH',
]);

function isLeafSessionRejection(error: unknown): boolean {
  if (isAxiosError<{ error_code?: string }>(error) && error.response) {
    const errorCode = error.response.data?.error_code;
    if (errorCode === 'ACCESS_IDENTITY_MISMATCH') return false;
    return (
      error.response.status === 401 ||
      error.response.status === 403 ||
      (errorCode !== undefined && leafSessionRejectionCodes.has(errorCode))
    );
  }
  return (
    error instanceof RefreshFailure &&
    error.result.groups.some(
      (group) =>
        !group.success &&
        group.errorCode !== undefined &&
        leafSessionRejectionCodes.has(group.errorCode),
    )
  );
}

export function useLeafContext(accountId: string) {
  const queryClient = useQueryClient();
  const current = useRef(accountId);
  current.current = accountId;
  const [locked, setLocked] = useState(() => !isLeafSessionCurrent(captureLeafSession(accountId)));
  const sessionLocked = useRef(locked);
  const mounted = useRef(true);
  const epoch = useRef(0);
  useEffect(() => {
    mounted.current = true;
    sessionLocked.current = !isLeafSessionCurrent(captureLeafSession(accountId));
    setLocked(sessionLocked.current);
    if (!leafCache.isUnlocked(accountId)) leafCache.lock();
    const changed = () => {
      sessionLocked.current = !isLeafSessionCurrent(captureLeafSession(accountId));
      epoch.current += 1;
      setLocked(sessionLocked.current);
      queryClient.removeQueries(leafContextKey(accountId));
      queryClient.removeQueries([QueryKeys.leafConversationRoom, accountId]);
    };
    const unsubscribe = subscribeLeafSession(changed);
    return () => {
      mounted.current = false;
      epoch.current += 1;
      queryClient.removeQueries(leafContextKey(accountId));
      if (current.current !== accountId) {
        queryClient.removeQueries([QueryKeys.leafConversationRoom, accountId]);
      }
      unsubscribe();
    };
  }, [accountId, queryClient]);
  const query = useQuery<LeafViewContext, Error>(
    leafContextKey(accountId),
    async () => {
      const generation = epoch.current;
      const session = captureLeafSession(accountId);
      const assertSession = () => {
        if (sessionLocked.current || !isLeafSessionCurrent(session))
          throw new Error('LEAF_CACHE_LOCKED');
        if (!mounted.current || epoch.current !== generation || current.current !== accountId)
          throw new Error('LEAF_ACCOUNT_MISMATCH');
      };
      assertSession();
      try {
        const context = await dataService.getLeafContext();
        assertSession();
        if (context.accountId !== accountId) throw new Error('LEAF_ACCOUNT_MISMATCH');
        const previous = queryClient.getQueryData<LeafViewContext>(leafContextKey(accountId));
        // Restore cloud preference only on initial load; other tabs cannot select this tab's room.
        let room = context.room;
        if (previous?.accountId === accountId) {
          room = previous.room;
          if (
            room &&
            context.room &&
            room.type === context.room.type &&
            room.groupIds.length === context.room.groupIds.length &&
            room.groupIds.every((id, index) => id === context.room?.groupIds[index])
          )
            room = { ...room, state: context.room.state, updatedAt: context.room.updatedAt };
        }
        assertSession();
        const snapshot = await leafCache.saveContext({ ...context, room });
        assertSession();
        return { ...currentContext(snapshot), source: 'server' };
      } catch (error) {
        if (
          !mounted.current ||
          epoch.current !== generation ||
          current.current !== accountId ||
          sessionLocked.current ||
          !isLeafSessionCurrent(session)
        )
          throw error;
        if (isAxiosError(error) && error.response) {
          if (isLeafSessionRejection(error)) lockActiveLeafSession();
          throw error;
        }
        if (!isAxiosError(error) || !leafCache.isUnlocked(accountId)) throw error;
        const context = await leafCache.read<CachedLeafContext>(accountId, 'context');
        assertSession();
        if (!context || context.accountId !== accountId) throw new Error('LEAF_CACHE_MISSING');
        return { ...currentContext(context), source: 'cache' };
      }
    },
    {
      enabled: !!accountId && !locked,
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      staleTime: Infinity,
      cacheTime: 0,
      networkMode: 'always',
    },
  );
  useEffect(() => {
    if (!query.data || locked) return;
    const deadline = Date.parse(query.data.sessionExpiresAt);
    const delay = Number.isFinite(deadline) ? Math.max(0, deadline - Date.now()) : 0;
    const session = captureLeafSession(accountId);
    const timer = window.setTimeout(() => {
      if (isLeafSessionCurrent(session)) lockActiveLeafSession();
    }, delay);
    return () => window.clearTimeout(timer);
  }, [accountId, query.data, locked]);
  return { ...query, data: locked ? undefined : query.data, locked };
}

export function useLeafRefresh(accountId: string, ready: boolean) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<Error | null>(null);
  const [isRefreshing, setRefreshing] = useState(false);
  const current = useRef(accountId);
  current.current = accountId;
  const mounted = useRef(false);
  const lifetime = useRef(0);
  useEffect(() => {
    mounted.current = true;
    lifetime.current += 1;
    setRefreshing(false);
    setError(null);
    const lock = () => {
      lifetime.current += 1;
      setRefreshing(false);
    };
    const unsubscribe = subscribeLeafSession(lock);
    return () => {
      mounted.current = false;
      lifetime.current += 1;
      unsubscribe();
    };
  }, [accountId]);
  const refresh = useCallback(
    async (reason: LeafRefreshReason) => {
      const operation = lifetime.current;
      const session = captureLeafSession(accountId);
      // saveContext intentionally rotates the crypto generation during ordinary refetch.
      // Only a lock, account transition or unmount ends this operation's session lifetime.
      const ownsLifetime = () =>
        mounted.current &&
        current.current === accountId &&
        lifetime.current === operation &&
        isLeafSessionCurrent(session);
      const isCurrent = () => ownsLifetime() && !!accountId && leafCache.isUnlocked(accountId);
      const assertCurrent = () => {
        if (!isCurrent()) throw new Error('LEAF_CACHE_LOCKED');
      };
      assertCurrent();
      setRefreshing(true);
      setError(null);
      try {
        let partialFailure: RefreshFailure | undefined;
        const result = await refreshAccount(accountId, reason, dataService.refreshLeafAccess).catch(
          (caught: unknown) => {
            if (
              caught instanceof RefreshFailure &&
              caught.result.groups.some((group) => group.success && group.version)
            ) {
              // Fetch authoritative independent successes, but retain aggregate
              // failure and never replay pending mutations after a failed sync.
              partialFailure = caught;
              return caught.result;
            }
            throw caught;
          },
        );
        assertCurrent();
        const pendingRoom = await leafCache.read<LeafRoomRequest>(accountId, 'pending-room');
        assertCurrent();
        await queryClient.refetchQueries(
          { queryKey: leafContextKey(accountId) },
          { throwOnError: true },
        );
        assertCurrent();
        void queryClient.cancelQueries([QueryKeys.leafConversationRoom, accountId]);
        void queryClient.invalidateQueries({
          queryKey: [QueryKeys.leafConversationRoom, accountId],
          refetchType: 'none',
        });
        // Revalidate each active conversation's immutable binding, never the tab's selected room.
        await queryClient.refetchQueries(
          {
            queryKey: [QueryKeys.leafConversationRoom, accountId],
            type: 'active',
            predicate: (query) => !isConversationRoomRefreshHeld(query.queryKey),
          },
          { throwOnError: true },
        );
        assertCurrent();
        if (partialFailure) throw partialFailure;
        if (pendingRoom) {
          const room = await dataService.selectLeafRoom(pendingRoom);
          assertCurrent();
          const context = queryClient.getQueryData<LeafViewContext>(leafContextKey(accountId));
          if (!context || context.accountId !== accountId) throw new Error('LEAF_CACHE_LOCKED');
          const next = { ...context, room };
          await leafCache.write(accountId, 'context', next);
          assertCurrent();
          leafCache.remove(accountId, 'pending-room');
          queryClient.setQueryData(leafContextKey(accountId), next);
        }
        assertCurrent();
        await leafOutbox.upload(accountId, async (entry) => {
          assertCurrent();
          const saved = await dataService.upsertLeafDraft(entry);
          // Stop a late ACK before LeafOutbox removes ciphertext or sends the next draft.
          assertCurrent();
          return saved;
        });
        assertCurrent();
        await queryClient.invalidateQueries([...leafContextKey(accountId), 'drafts']);
        assertCurrent();
        return result;
      } catch (caught) {
        const failure = caught instanceof Error ? caught : new Error('LEAF_REFRESH_FAILED');
        const refreshWasDeferred =
          failure.message === 'LEAF_REFRESH_COALESCED' ||
          failure.message === 'LEAF_REFRESH_COOLDOWN';
        if (isCurrent() && !refreshWasDeferred) {
          queryClient.removeQueries([QueryKeys.workOrders, accountId]);
          void queryClient.cancelQueries([QueryKeys.leafConversationRoom, accountId]);
          void queryClient.invalidateQueries({
            queryKey: [QueryKeys.leafConversationRoom, accountId],
            refetchType: 'none',
          });
        }
        if (isCurrent() && isLeafSessionRejection(caught)) {
          setError(failure);
          window.dispatchEvent(new Event('leaf:lock'));
          queryClient.removeQueries(leafContextKey(accountId));
          queryClient.removeQueries([QueryKeys.leafConversationRoom, accountId]);
        }
        if (caught instanceof RefreshFailure && isCurrent()) {
          const context = queryClient.getQueryData<LeafViewContext>(leafContextKey(accountId));
          if (context) {
            const next = { ...applyRefreshFailure(context, caught.result), source: context.source };
            await leafCache.write(accountId, 'context', next);
            assertCurrent();
            queryClient.setQueryData(leafContextKey(accountId), next);
          }
        }
        if (!refreshWasDeferred && ownsLifetime()) setError(failure);
        throw failure;
      } finally {
        if (ownsLifetime()) setRefreshing(false);
      }
    },
    [accountId, queryClient],
  );
  useEffect(() => {
    if (!ready) return;
    const run = (reason: LeafRefreshReason) => {
      if (!navigator.onLine) return;
      void refresh(reason).catch(() => {
        /* Failure is exposed through hook error state. */
      });
    };
    const foreground = () => {
      if (document.visibilityState === 'visible') run('foreground');
    };
    const reconnect = () => run('reconnect');
    run('open');
    const timer = window.setInterval(() => {
      if (dailyDue(accountId)) run('daily');
    }, 60000);
    document.addEventListener('visibilitychange', foreground);
    window.addEventListener('online', reconnect);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', foreground);
      window.removeEventListener('online', reconnect);
    };
  }, [accountId, ready, refresh]);
  return { refresh, error, isRefreshing };
}

export function useSelectLeafRoom(accountId: string) {
  const queryClient = useQueryClient();
  return useMutation(
    async (request: LeafRoomRequest) => {
      const context = queryClient.getQueryData<LeafViewContext>(leafContextKey(accountId));
      if (!context || !leafCache.isUnlocked(accountId)) throw new Error('LEAF_CACHE_LOCKED');
      validateLocalRoom(context, request);
      const generation = leafCache.generation;
      const room = navigator.onLine
        ? await dataService.selectLeafRoom(request)
        : { ...request, state: 'READY' as const, updatedAt: new Date().toISOString() };
      if (!leafCache.isUnlocked(accountId) || leafCache.generation !== generation)
        throw new Error('LEAF_CACHE_LOCKED');
      const next = { ...context, room };
      await leafCache.write(accountId, 'context', next);
      if (!navigator.onLine) await leafCache.write(accountId, 'pending-room', request);
      queryClient.setQueryData(leafContextKey(accountId), next);
      return room;
    },
    { networkMode: 'always' },
  );
}

export function useLeafConversationRoom(
  accountId: string,
  conversationId: string | undefined,
  ready: boolean,
) {
  const existing = !!conversationId && conversationId !== 'new';
  return useQuery<LeafRoom | null, Error>(
    [QueryKeys.leafConversationRoom, accountId, conversationId],
    async () => {
      if (!conversationId || !leafCache.isUnlocked(accountId)) throw new Error('LEAF_CACHE_LOCKED');
      const generation = leafCache.generation;
      const assertCurrent = () => {
        if (!leafCache.isUnlocked(accountId) || leafCache.generation !== generation)
          throw new Error('LEAF_CACHE_LOCKED');
      };
      try {
        const room = await dataService.getLeafConversationRoom(conversationId);
        assertCurrent();
        await leafCache.write(accountId, `conversation:${conversationId}`, { room });
        assertCurrent();
        return room;
      } catch (error) {
        assertCurrent();
        if (!isAxiosError(error) || error.response) throw error;
        const cached = await leafCache.read<{ room: LeafRoom | null }>(
          accountId,
          `conversation:${conversationId}`,
        );
        assertCurrent();
        if (!cached) throw new Error('LEAF_CONVERSATION_NOT_CACHED');
        return cached.room;
      }
    },
    {
      enabled: existing && ready,
      retry: false,
      staleTime: Infinity,
      cacheTime: 5 * 60 * 1000,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      networkMode: 'always',
    },
  );
}
