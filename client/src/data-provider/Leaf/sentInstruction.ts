import { QueryKeys, dataService } from 'librechat-data-provider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LeafSentHandoffDetail } from 'librechat-data-provider';
import { handoffStatuses, useHandoffCacheRetirement } from './handoffs';
import { captureLeafSession, isLeafSessionCurrent } from './session';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function useSentHandoffDetail(
  accountId: string,
  groupId: string,
  workOrderId: string,
  handoffId: string,
) {
  useHandoffCacheRetirement(accountId, QueryKeys.leafSentHandoffDetail);
  return useQuery<LeafSentHandoffDetail, Error>(
    [QueryKeys.leafSentHandoffDetail, accountId, groupId, handoffId],
    async () => {
      const session = captureLeafSession(accountId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const result = await dataService.getLeafSentHandoffDetail(handoffId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      if (
        result.id !== handoffId ||
        result.senderUserId !== accountId ||
        (result.recipientUserId !== undefined && !/^[a-f\d]{24}$/i.test(result.recipientUserId)) ||
        result.groupId !== groupId ||
        result.workOrderId !== workOrderId ||
        !handoffStatuses.has(result.status) ||
        !Number.isSafeInteger(result.revision) ||
        result.revision < 0 ||
        typeof result.instruction !== 'string' ||
        result.instruction.length > 8000 ||
        (result.waitingReason !== undefined &&
          !['data', 'approval', 'external_receipt'].includes(result.waitingReason))
      ) {
        throw new Error('WORK_HANDOFF_RESPONSE_INVALID');
      }
      return result;
    },
    {
      enabled:
        Boolean(accountId) &&
        uuid.test(handoffId) &&
        isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      cacheTime: 0,
      refetchOnWindowFocus: true,
    },
  );
}

export function useReviseSentHandoff(accountId: string, groupId: string) {
  const queryClient = useQueryClient();
  return useMutation(
    async ({
      id,
      revision,
      workOrderId,
      instruction,
    }: {
      id: string;
      revision: number;
      workOrderId: string;
      instruction: string;
    }) => {
      const session = captureLeafSession(accountId);
      const trimmed = instruction.trim();
      if (
        !isLeafSessionCurrent(session) ||
        !uuid.test(id) ||
        !/^[1-9]\d*$/.test(groupId) ||
        !/^[1-9]\d*$/.test(workOrderId) ||
        !Number.isSafeInteger(revision) ||
        revision < 0 ||
        !trimmed ||
        trimmed.length > 8000
      )
        throw new Error('WORK_HANDOFF_REVISION_INVALID');
      const result = await dataService.reviseLeafSentHandoff(id, revision, trimmed);
      if (!isLeafSessionCurrent(session)) throw new Error('WORK_HANDOFF_REVISION_UNCONFIRMED');
      if (
        result.status !== 'updated' ||
        result.record.id !== id ||
        result.record.senderUserId !== accountId ||
        result.record.groupId !== groupId ||
        result.record.workOrderId !== workOrderId ||
        result.record.revision !== revision + 1 ||
        result.record.status !== 'pending' ||
        result.record.instruction !== trimmed
      )
        throw new Error('WORK_HANDOFF_REVISION_UNCONFIRMED');
      return result;
    },
    {
      retry: false,
      onSettled: () => {
        void queryClient.invalidateQueries([QueryKeys.leafSentHandoffs, accountId, groupId]);
        void queryClient.invalidateQueries([QueryKeys.leafSentHandoffDetail, accountId, groupId]);
      },
    },
  );
}
