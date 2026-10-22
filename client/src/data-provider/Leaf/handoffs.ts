import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { QueryKeys, dataService } from 'librechat-data-provider';
import type { LeafReceivedHandoffsPage } from 'librechat-data-provider';
import { captureLeafSession, isLeafSessionCurrent, subscribeLeafSession } from './session';

export const handoffStatuses = new Set([
  'pending',
  'running',
  'waiting',
  'paused',
  'completed',
  'failed',
  'cancel_requested',
  'needs_attention',
  'cancelled',
]);

export function useHandoffCacheRetirement(accountId: string, rootKey: QueryKeys) {
  const queryClient = useQueryClient();
  useEffect(() => {
    const key = [rootKey, accountId];
    const clear = () => {
      for (const query of queryClient.getQueryCache().findAll(key)) {
        query.setState({
          data: undefined,
          dataUpdatedAt: 0,
          status: 'error',
          error: new Error('LEAF_ACCESS_REFRESH_REQUIRED'),
        });
      }
      queryClient.removeQueries(key);
    };
    const unsubscribe = subscribeLeafSession(clear);
    const unsubscribeContext = queryClient.getQueryCache().subscribe((event) => {
      if (event?.type === 'updated' && event.query.queryKey[0] === QueryKeys.leafContext) {
        clear();
      }
    });
    return () => {
      unsubscribe();
      unsubscribeContext();
      clear();
    };
  }, [accountId, queryClient, rootKey]);
}

export function useReceivedHandoffs(
  accountId: string,
  groupId: string,
  open: boolean,
  cursor?: string,
) {
  useHandoffCacheRetirement(accountId, QueryKeys.leafReceivedHandoffs);
  return useQuery<LeafReceivedHandoffsPage, Error>(
    [QueryKeys.leafReceivedHandoffs, accountId, groupId, cursor],
    async () => {
      const session = captureLeafSession(accountId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const result = await dataService.getLeafReceivedHandoffs(groupId, cursor);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      if (
        !result ||
        !Array.isArray(result.records) ||
        result.records.length > 50 ||
        !result.records.every((record) => record.groupId === groupId) ||
        (result.nextCursor !== undefined && !/^[a-f\d]{24}$/.test(result.nextCursor)) ||
        !result.records.every(
          (record) =>
            typeof record.id === 'string' &&
            typeof record.groupId === 'string' &&
            typeof record.workOrderId === 'string' &&
            handoffStatuses.has(record.status) &&
            typeof record.updatedAt === 'string' &&
            Number.isFinite(Date.parse(record.updatedAt)),
        )
      ) {
        throw new Error('WORK_HANDOFF_RESPONSE_INVALID');
      }
      return result;
    },
    {
      enabled:
        open &&
        !!accountId &&
        /^[1-9]\d*$/.test(groupId) &&
        isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      keepPreviousData: false,
      cacheTime: 0,
      refetchOnWindowFocus: true,
    },
  );
}
