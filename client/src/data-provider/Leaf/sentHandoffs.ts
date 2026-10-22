import { QueryKeys, dataService } from 'librechat-data-provider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LeafSentHandoffsPage } from 'librechat-data-provider';
import { handoffStatuses, useHandoffCacheRetirement } from './handoffs';
import { captureLeafSession, isLeafSessionCurrent } from './session';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const positiveId = /^[1-9]\d*$/;

export function useSentHandoffs(
  accountId: string,
  groupId: string,
  open: boolean,
  cursor?: string,
) {
  useHandoffCacheRetirement(accountId, QueryKeys.leafSentHandoffs);
  return useQuery<LeafSentHandoffsPage, Error>(
    [QueryKeys.leafSentHandoffs, accountId, groupId, cursor],
    async () => {
      const session = captureLeafSession(accountId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const result = await dataService.getLeafSentHandoffs(groupId, cursor);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      if (
        !result ||
        !Array.isArray(result.records) ||
        result.records.length > 50 ||
        !result.records.every(
          (record) =>
            uuid.test(record.id) &&
            Number.isSafeInteger(record.revision) &&
            record.revision >= 0 &&
            record.groupId === groupId &&
            positiveId.test(record.workOrderId) &&
            handoffStatuses.has(record.status) &&
            typeof record.updatedAt === 'string' &&
            Number.isFinite(Date.parse(record.updatedAt)),
        ) ||
        (result.nextCursor !== undefined && !/^[a-f\d]{24}$/.test(result.nextCursor))
      ) {
        throw new Error('WORK_HANDOFF_RESPONSE_INVALID');
      }
      return result;
    },
    {
      enabled:
        open &&
        !!accountId &&
        positiveId.test(groupId) &&
        isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      keepPreviousData: false,
      cacheTime: 0,
      refetchOnWindowFocus: true,
    },
  );
}

export function useCancelSentHandoff(accountId: string, groupId: string) {
  const queryClient = useQueryClient();
  return useMutation(
    async ({
      id,
      revision,
      workOrderId,
    }: {
      id: string;
      revision: number;
      workOrderId: string;
    }) => {
      const session = captureLeafSession(accountId);
      if (
        !isLeafSessionCurrent(session) ||
        !positiveId.test(groupId) ||
        !positiveId.test(workOrderId) ||
        !uuid.test(id) ||
        !Number.isSafeInteger(revision) ||
        revision < 0
      ) {
        throw new Error('WORK_HANDOFF_CANCELLATION_INVALID');
      }
      const result = await dataService.cancelLeafSentHandoff(id, revision);
      if (!isLeafSessionCurrent(session)) throw new Error('WORK_HANDOFF_CANCELLATION_UNCONFIRMED');
      if (
        result.status !== 'updated' ||
        result.record.id !== id ||
        result.record.senderUserId !== accountId ||
        result.record.groupId !== groupId ||
        result.record.workOrderId !== workOrderId ||
        result.record.revision !== revision + 1 ||
        !['cancelled', 'cancel_requested'].includes(result.record.status)
      ) {
        throw new Error('WORK_HANDOFF_CANCELLATION_UNCONFIRMED');
      }
      return result;
    },
    {
      retry: false,
      onSettled: () =>
        queryClient.invalidateQueries([QueryKeys.leafSentHandoffs, accountId, groupId]),
    },
  );
}

export function useSetSentHandoffPaused(accountId: string, groupId: string) {
  const queryClient = useQueryClient();
  return useMutation(
    async ({
      id,
      revision,
      workOrderId,
      action,
    }: {
      id: string;
      revision: number;
      workOrderId: string;
      action: 'pause' | 'resume';
    }) => {
      const session = captureLeafSession(accountId);
      if (
        !isLeafSessionCurrent(session) ||
        !positiveId.test(groupId) ||
        !positiveId.test(workOrderId) ||
        !uuid.test(id) ||
        !Number.isSafeInteger(revision) ||
        revision < 0
      ) {
        throw new Error('WORK_HANDOFF_TRANSITION_INVALID');
      }
      const result =
        action === 'pause'
          ? await dataService.pauseLeafSentHandoff(id, revision)
          : await dataService.resumeLeafSentHandoff(id, revision);
      if (
        !isLeafSessionCurrent(session) ||
        result.status !== 'updated' ||
        result.record.id !== id ||
        result.record.senderUserId !== accountId ||
        result.record.groupId !== groupId ||
        result.record.workOrderId !== workOrderId ||
        result.record.revision !== revision + 1 ||
        result.record.status !== (action === 'pause' ? 'paused' : 'pending')
      ) {
        throw new Error('WORK_HANDOFF_TRANSITION_UNCONFIRMED');
      }
      return result;
    },
    {
      retry: false,
      onSettled: () =>
        queryClient.invalidateQueries([QueryKeys.leafSentHandoffs, accountId, groupId]),
    },
  );
}
