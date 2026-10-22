import { QueryKeys, dataService } from 'librechat-data-provider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LeafCreateHandoffInput, LeafEligibleRecipients } from 'librechat-data-provider';
import { handoffStatuses, useHandoffCacheRetirement } from './handoffs';
import { captureLeafSession, isLeafSessionCurrent } from './session';

const positiveId = (id: string) => /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id));
const agentId = (id: string) => !!id && id.length <= 256 && /^\S+$/.test(id);
const objectId = /^[a-f\d]{24}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function usePrecreateRecipients(
  accountId: string,
  groupId: string,
  workOrderId: string,
  recipientAgentId: string,
) {
  useHandoffCacheRetirement(accountId, QueryKeys.leafPrecreateRecipients);
  return useQuery<LeafEligibleRecipients, Error>(
    [QueryKeys.leafPrecreateRecipients, accountId, groupId, workOrderId, recipientAgentId],
    async () => {
      const session = captureLeafSession(accountId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const result = await dataService.getLeafPrecreateEligibleRecipients(
        groupId,
        workOrderId,
        recipientAgentId,
      );
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      if (
        !result ||
        result.groupId !== groupId ||
        result.workOrderId !== workOrderId ||
        result.recipientAgentId !== recipientAgentId ||
        result.completeness !== 'source_limited' ||
        result.limit !== 200 ||
        !Array.isArray(result.recipients) ||
        result.recipients.length > 200 ||
        !result.recipients.every(
          (candidate) =>
            objectId.test(candidate.userId) &&
            candidate.userId !== accountId &&
            positiveId(candidate.leafUserId) &&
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
        positiveId(groupId) &&
        positiveId(workOrderId) &&
        agentId(recipientAgentId) &&
        isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      cacheTime: 0,
      keepPreviousData: false,
      refetchOnWindowFocus: true,
    },
  );
}

export function useCreateHandoff(accountId: string, groupId: string, workOrderId: string) {
  const queryClient = useQueryClient();
  return useMutation(
    async (input: LeafCreateHandoffInput) => {
      const session = captureLeafSession(accountId);
      if (
        !isLeafSessionCurrent(session) ||
        !uuid.test(input.id) ||
        !positiveId(groupId) ||
        !positiveId(workOrderId) ||
        input.groupId !== groupId ||
        input.workOrderId !== workOrderId ||
        !agentId(input.senderAgentId) ||
        !agentId(input.recipientAgentId) ||
        !objectId.test(input.recipientUserId) ||
        input.recipientUserId === accountId ||
        !input.instruction.trim() ||
        input.instruction.length > 8000
      )
        throw new Error('WORK_HANDOFF_INPUT_INVALID');
      const result = await dataService.createLeafHandoff(input);
      if (
        !isLeafSessionCurrent(session) ||
        !result ||
        result.id !== input.id ||
        result.senderUserId !== accountId ||
        result.groupId !== groupId ||
        result.workOrderId !== workOrderId ||
        result.senderAgentId !== input.senderAgentId ||
        result.recipientAgentId !== input.recipientAgentId ||
        result.recipientUserId !== input.recipientUserId ||
        result.instruction !== input.instruction.trim() ||
        !handoffStatuses.has(result.status)
      )
        throw new Error('WORK_HANDOFF_CREATE_UNCONFIRMED');
      return result;
    },
    {
      retry: false,
      onSuccess: () => {
        void queryClient.invalidateQueries([QueryKeys.leafSentHandoffs, accountId, groupId]);
      },
    },
  );
}
