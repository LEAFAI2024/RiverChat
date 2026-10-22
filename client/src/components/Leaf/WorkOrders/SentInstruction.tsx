import { useEffect, useRef, useState } from 'react';
import { Button, Textarea } from '@librechat/client';
import type { TranslationKeys } from '../../../hooks/useLocalize';
import {
  useReviseSentHandoff,
  useSentHandoffDetail,
} from '../../../data-provider/Leaf/sentInstruction';
import {
  useReassignSentHandoff,
  useSentRecipients,
} from '../../../data-provider/Leaf/sentRecipients';
import useLocalize from '../../../hooks/useLocalize';

const waitingKeys: Record<string, TranslationKeys> = {
  data: 'com_ui_wo_handoff_waiting_data',
  approval: 'com_ui_wo_handoff_waiting_approval',
  external_receipt: 'com_ui_wo_handoff_waiting_receipt',
};

export default function SentInstruction({
  accountId,
  groupId,
  workOrderId,
  handoffId,
  readOnly = false,
  onClose,
  suspended = false,
}: {
  accountId: string;
  groupId: string;
  workOrderId: string;
  handoffId: string;
  readOnly?: boolean;
  onClose: () => void;
  suspended?: boolean;
}) {
  const localize = useLocalize();
  const detail = useSentHandoffDetail(accountId, groupId, workOrderId, handoffId);
  const revise = useReviseSentHandoff(accountId, groupId);
  const recipients = useSentRecipients(
    accountId,
    groupId,
    workOrderId,
    handoffId,
    detail.data?.status === 'pending',
  );
  const reassign = useReassignSentHandoff(accountId, groupId);
  const submittedRecipientUserId = useRef<string | null>(null);
  const [recipientUserId, setRecipientUserId] = useState('');
  const [instruction, setInstruction] = useState('');
  const [initialized, setInitialized] = useState(false);
  useEffect(() => {
    if (detail.data && !initialized) {
      setInstruction(detail.data.instruction);
      setInitialized(true);
    }
  }, [detail.data, initialized]);
  const pending = detail.data?.status === 'pending';
  const waiting = detail.data?.status === 'waiting';
  if (suspended) return <p role="status">{localize('com_ui_loading')}</p>;
  return (
    <section
      className="space-y-2"
      aria-label={localize(
        readOnly ? 'com_ui_wo_handoff_view_waiting_for' : 'com_ui_wo_handoff_edit_for',
        { id: handoffId },
      )}
    >
      {detail.isFetching && <p role="status">{localize('com_ui_loading')}</p>}
      {detail.isError && <p role="alert">{localize('com_ui_wo_handoff_detail_unavailable')}</p>}
      {revise.isError && <p role="alert">{localize('com_ui_wo_handoff_revision_unconfirmed')}</p>}
      {reassign.isError && <p role="alert">{localize('com_ui_wo_handoff_reassign_unconfirmed')}</p>}
      {reassign.isSuccess && <p role="status">{localize('com_ui_wo_handoff_reassigned')}</p>}
      {detail.data && !detail.isError && !detail.isFetching && (
        <>
          {pending && !readOnly && (
            <>
              <div className="space-y-2">
                <label htmlFor={`handoff-recipient-${handoffId}`}>
                  {localize('com_ui_wo_handoff_choose_recipient')}
                </label>
                {recipients.isFetching && <p role="status">{localize('com_ui_loading')}</p>}
                {recipients.isError && (
                  <div role="alert">
                    <span>{localize('com_ui_wo_handoff_recipients_unavailable')}</span>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => void recipients.refetch()}
                    >
                      {localize('com_ui_retry')}
                    </Button>
                  </div>
                )}
                {recipients.data && !recipients.isError && !recipients.isFetching && (
                  <>
                    <p className="text-text-secondary text-sm">
                      {localize('com_ui_wo_handoff_recipient_limit')}
                    </p>
                    {recipients.data.recipients.length === 0 ? (
                      <p role="status">{localize('com_ui_wo_handoff_no_recipients')}</p>
                    ) : (
                      <>
                        <select
                          id={`handoff-recipient-${handoffId}`}
                          className="border-border-medium bg-surface-primary text-text-primary rounded-md border p-2"
                          value={recipientUserId}
                          disabled={reassign.isLoading || reassign.isSuccess || reassign.isError}
                          onChange={(event) => setRecipientUserId(event.target.value)}
                        >
                          <option value="">{localize('com_ui_wo_handoff_select_recipient')}</option>
                          {recipients.data.recipients.map((candidate) => (
                            <option key={candidate.userId} value={candidate.userId}>
                              {localize('com_ui_wo_handoff_recipient_option', {
                                name: candidate.name,
                                id: candidate.leafUserId,
                              })}
                            </option>
                          ))}
                        </select>
                        <Button
                          type="button"
                          variant="outline"
                          disabled={
                            !recipientUserId ||
                            reassign.isLoading ||
                            reassign.isSuccess ||
                            reassign.isError ||
                            !recipients.data.recipients.some(
                              (candidate) => candidate.userId === recipientUserId,
                            )
                          }
                          onClick={() => {
                            submittedRecipientUserId.current = recipientUserId;
                            reassign.mutate({
                              id: handoffId,
                              revision: detail.data!.revision,
                              workOrderId,
                              recipientUserId,
                            });
                          }}
                        >
                          {localize('com_ui_wo_handoff_reassign')}
                        </Button>
                      </>
                    )}
                  </>
                )}
              </div>
              {instruction !== detail.data.instruction && (
                <p>
                  {localize('com_ui_wo_handoff_latest_instruction', {
                    instruction: detail.data.instruction,
                  })}
                </p>
              )}
              <label htmlFor={`handoff-instruction-${handoffId}`}>
                {localize('com_ui_wo_handoff_edit_instruction')}
              </label>
              <Textarea
                id={`handoff-instruction-${handoffId}`}
                value={instruction}
                maxLength={8000}
                onChange={(event) => setInstruction(event.target.value)}
              />
            </>
          )}
          {waiting && (
            <>
              <p role="status">
                {localize(
                  (detail.data.waitingReason && waitingKeys[detail.data.waitingReason]) ||
                    'com_ui_wo_handoff_waiting_unknown',
                )}
              </p>
              <p className="whitespace-pre-wrap">{detail.data.instruction}</p>
            </>
          )}
          {!pending && !waiting && (
            <p role="status">{localize('com_ui_wo_handoff_revision_too_late')}</p>
          )}
          {pending && !readOnly && !revise.isError && !revise.isSuccess && (
            <Button
              type="button"
              variant="outline"
              disabled={
                revise.isLoading ||
                !instruction.trim() ||
                instruction.trim() === detail.data.instruction
              }
              onClick={() => {
                revise.mutate({
                  id: handoffId,
                  revision: detail.data!.revision,
                  workOrderId,
                  instruction,
                });
              }}
            >
              {localize('com_ui_save')}
            </Button>
          )}
        </>
      )}
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={revise.isLoading || reassign.isLoading || detail.isFetching}
          onClick={async () => {
            revise.reset();
            const latest = await detail.refetch();
            if (
              reassign.isError &&
              submittedRecipientUserId.current &&
              latest.isSuccess &&
              latest.data?.recipientUserId === submittedRecipientUserId.current
            ) {
              reassign.reset();
              submittedRecipientUserId.current = null;
              setRecipientUserId('');
            }
          }}
        >
          {localize('com_ui_wo_handoffs_refresh')}
        </Button>
        <Button type="button" variant="outline" onClick={onClose}>
          {localize('com_ui_close')}
        </Button>
      </div>
    </section>
  );
}
