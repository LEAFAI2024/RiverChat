import { QueryKeys, dataService } from 'librechat-data-provider';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { captureLeafSession, isLeafSessionCurrent } from './session';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const positiveId = /^[1-9]\d*$/;

/** Completion confirms a saved draft, never approval or delivery to a third party. */
export function useSubmitReceivedHandoffResult(
  accountId: string,
  groupId: string,
  onConfirmed?: (id: string) => void,
) {
  const queryClient = useQueryClient();
  return useMutation(
    async ({
      id,
      revision,
      workOrderId,
      content,
    }: {
      id: string;
      revision: number;
      workOrderId: string;
      content: string;
    }) => {
      const session = captureLeafSession(accountId);
      if (
        !isLeafSessionCurrent(session) ||
        !positiveId.test(groupId) ||
        !positiveId.test(workOrderId) ||
        !uuid.test(id) ||
        !Number.isSafeInteger(revision) ||
        revision < 0 ||
        !content.trim() ||
        content.length > 16000
      ) {
        throw new Error('WORK_HANDOFF_RESULT_INVALID');
      }
      const claim = await dataService.claimLeafReceivedHandoff(id, revision);
      if (
        !isLeafSessionCurrent(session) ||
        claim?.status !== 'updated' ||
        claim.record?.id !== id ||
        claim.record.recipientUserId !== accountId ||
        claim.record.groupId !== groupId ||
        claim.record.workOrderId !== workOrderId ||
        claim.record.revision !== revision + 1 ||
        claim.record.status !== 'running' ||
        !uuid.test(claim.claimToken)
      ) {
        throw new Error('WORK_HANDOFF_RESULT_UNCONFIRMED');
      }
      const draftId = crypto.randomUUID();
      const draft = await dataService.saveLeafReceivedHandoffDraft({
        id: draftId,
        handoffId: id,
        revision: claim.record.revision,
        claimToken: claim.claimToken,
        content,
      });
      if (
        !isLeafSessionCurrent(session) ||
        draft?.id !== draftId ||
        draft.handoffId !== id ||
        draft.recipientUserId !== accountId ||
        draft.groupId !== groupId ||
        draft.workOrderId !== workOrderId ||
        draft.content !== content ||
        draft.committed !== true
      ) {
        throw new Error('WORK_HANDOFF_RESULT_UNCONFIRMED');
      }
      const resultRef = `draft:${draftId}`;
      const completed = await dataService.completeLeafReceivedHandoff(
        id,
        claim.record.revision,
        claim.claimToken,
        resultRef,
      );
      if (
        !isLeafSessionCurrent(session) ||
        completed?.status !== 'updated' ||
        completed.record?.id !== id ||
        completed.record.recipientUserId !== accountId ||
        completed.record.groupId !== groupId ||
        completed.record.workOrderId !== workOrderId ||
        completed.record.revision !== claim.record.revision + 1 ||
        completed.record.status !== 'completed' ||
        completed.record.resultRef !== resultRef
      ) {
        throw new Error('WORK_HANDOFF_RESULT_UNCONFIRMED');
      }
      onConfirmed?.(id);
      return completed;
    },
    {
      retry: false,
      onSettled: () => {
        void queryClient.invalidateQueries([QueryKeys.leafReceivedHandoffs, accountId, groupId]);
        void queryClient.invalidateQueries([
          QueryKeys.leafReceivedHandoffDetail,
          accountId,
          groupId,
        ]);
      },
    },
  );
}
