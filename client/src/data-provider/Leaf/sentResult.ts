import { useQuery } from '@tanstack/react-query';
import { QueryKeys, dataService } from 'librechat-data-provider';
import type { LeafSentHandoffResult } from 'librechat-data-provider';
import { captureLeafSession, isLeafSessionCurrent } from './session';
import { useHandoffCacheRetirement } from './handoffs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const positiveId = /^[1-9]\d*$/;

export function useSentHandoffResult(
  accountId: string,
  groupId: string,
  workOrderId: string,
  handoffId: string,
) {
  useHandoffCacheRetirement(accountId, QueryKeys.leafSentHandoffResult);
  return useQuery<LeafSentHandoffResult, Error>(
    [QueryKeys.leafSentHandoffResult, accountId, groupId, workOrderId, handoffId],
    async () => {
      const session = captureLeafSession(accountId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const result = await dataService.getLeafSentHandoffResult(handoffId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      if (
        !result ||
        result.handoffId !== handoffId ||
        result.groupId !== groupId ||
        result.workOrderId !== workOrderId ||
        !uuid.test(result.draftId) ||
        !result.content?.trim() ||
        !Number.isFinite(Date.parse(result.createdAt)) ||
        result.deliveryState !== 'unverified'
      )
        throw new Error('WORK_HANDOFF_RESULT_RESPONSE_INVALID');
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
      cacheTime: 0,
      refetchOnWindowFocus: true,
    },
  );
}
