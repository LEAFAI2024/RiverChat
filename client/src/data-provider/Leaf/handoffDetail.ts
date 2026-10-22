import { useQuery } from '@tanstack/react-query';
import { QueryKeys, dataService } from 'librechat-data-provider';
import type { LeafReceivedHandoffDetail } from 'librechat-data-provider';
import { handoffStatuses, useHandoffCacheRetirement } from './handoffs';
import { captureLeafSession, isLeafSessionCurrent } from './session';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const positiveId = /^[1-9]\d*$/;
const waitingReasons = new Set(['data', 'approval', 'external_receipt']);

export function useReceivedHandoffDetail(
  accountId: string,
  groupId: string,
  workOrderId: string,
  handoffId: string,
) {
  useHandoffCacheRetirement(accountId, QueryKeys.leafReceivedHandoffDetail);
  return useQuery<LeafReceivedHandoffDetail, Error>(
    [QueryKeys.leafReceivedHandoffDetail, accountId, groupId, workOrderId, handoffId],
    async () => {
      const session = captureLeafSession(accountId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const result = await dataService.getLeafReceivedHandoffDetail(handoffId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      if (
        !result ||
        result.id !== handoffId ||
        result.recipientUserId !== accountId ||
        typeof result.senderUserId !== 'string' ||
        !result.senderUserId ||
        result.groupId !== groupId ||
        result.workOrderId !== workOrderId ||
        !Number.isSafeInteger(result.revision) ||
        result.revision < 0 ||
        typeof result.senderAgentId !== 'string' ||
        !result.senderAgentId ||
        typeof result.recipientAgentId !== 'string' ||
        !result.recipientAgentId ||
        typeof result.instruction !== 'string' ||
        !result.instruction.trim() ||
        result.instruction.length > 8000 ||
        !handoffStatuses.has(result.status) ||
        typeof result.createdAt !== 'string' ||
        !Number.isFinite(Date.parse(result.createdAt)) ||
        typeof result.updatedAt !== 'string' ||
        !Number.isFinite(Date.parse(result.updatedAt)) ||
        (result.waitingReason !== undefined && !waitingReasons.has(result.waitingReason))
      ) {
        throw new Error('WORK_HANDOFF_DETAIL_INVALID');
      }
      return result;
    },
    {
      enabled:
        !!accountId &&
        positiveId.test(groupId) &&
        positiveId.test(workOrderId) &&
        uuid.test(handoffId) &&
        isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      keepPreviousData: false,
      cacheTime: 0,
      refetchOnWindowFocus: true,
    },
  );
}
