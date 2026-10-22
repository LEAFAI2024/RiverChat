import { QueryKeys, dataService } from 'librechat-data-provider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LeafEligibleRecipients } from 'librechat-data-provider';
import { captureLeafSession, isLeafSessionCurrent } from './session';
import { useHandoffCacheRetirement } from './handoffs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const objectId = /^[a-f\d]{24}$/;

export function useSentRecipients(
  accountId: string,
  groupId: string,
  workOrderId: string,
  handoffId: string,
  enabled: boolean,
) {
  useHandoffCacheRetirement(accountId, QueryKeys.leafEligibleRecipients);
  return useQuery<LeafEligibleRecipients, Error>(
    [QueryKeys.leafEligibleRecipients, accountId, groupId, workOrderId, handoffId],
    async () => {
      const session = captureLeafSession(accountId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const result = await dataService.getLeafEligibleRecipients(handoffId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      if (
        result.groupId !== groupId ||
        result.workOrderId !== workOrderId ||
        !result.recipientAgentId ||
        result.completeness !== 'source_limited' ||
        result.limit !== 200 ||
        !Array.isArray(result.recipients) ||
        result.recipients.length > 200 ||
        !result.recipients.every(
          (candidate) =>
            objectId.test(candidate.userId) &&
            candidate.userId !== accountId &&
            /^[1-9]\d*$/.test(candidate.leafUserId) &&
            typeof candidate.name === 'string' &&
            candidate.name.trim().length > 0,
        ) ||
        new Set(result.recipients.map((candidate) => candidate.userId)).size !==
          result.recipients.length
      )
        throw new Error('WORK_HANDOFF_RECIPIENT_RESPONSE_INVALID');
      return result;
    },
    {
      enabled:
        enabled &&
        !!accountId &&
        uuid.test(handoffId) &&
        isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      cacheTime: 0,
      refetchOnWindowFocus: true,
    },
  );
}

export function useReassignSentHandoff(accountId: string, groupId: string) {
  const queryClient = useQueryClient();
  return useMutation(
    async ({
      id,
      revision,
      workOrderId,
      recipientUserId,
    }: {
      id: string;
      revision: number;
      workOrderId: string;
      recipientUserId: string;
    }) => {
      const session = captureLeafSession(accountId);
      if (
        !isLeafSessionCurrent(session) ||
        !uuid.test(id) ||
        !objectId.test(recipientUserId) ||
        recipientUserId === accountId ||
        !Number.isSafeInteger(revision) ||
        revision < 0
      )
        throw new Error('WORK_HANDOFF_REASSIGNMENT_INVALID');
      const result = await dataService.reassignLeafSentHandoff(id, revision, recipientUserId);
      if (
        !isLeafSessionCurrent(session) ||
        result.status !== 'updated' ||
        result.record.id !== id ||
        result.record.revision !== revision + 1 ||
        result.record.senderUserId !== accountId ||
        result.record.recipientUserId !== recipientUserId ||
        result.record.groupId !== groupId ||
        result.record.workOrderId !== workOrderId ||
        result.record.status !== 'pending'
      )
        throw new Error('WORK_HANDOFF_REASSIGNMENT_UNCONFIRMED');
      return result;
    },
    {
      retry: false,
      onSettled: () => {
        void queryClient.invalidateQueries([QueryKeys.leafSentHandoffs, accountId, groupId]);
        void queryClient.invalidateQueries([QueryKeys.leafSentHandoffDetail, accountId, groupId]);
        void queryClient.invalidateQueries([QueryKeys.leafEligibleRecipients, accountId, groupId]);
      },
    },
  );
}
