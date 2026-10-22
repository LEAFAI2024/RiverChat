import { useEffect, useState } from 'react';
import { Button, Textarea } from '@librechat/client';
import {
  useReviseSentHandoff,
  useSentHandoffDetail,
} from '../../../data-provider/Leaf/sentInstruction';
import useLocalize from '../../../hooks/useLocalize';

export default function SentInstruction({
  accountId,
  groupId,
  workOrderId,
  handoffId,
  onClose,
  suspended = false,
}: {
  accountId: string;
  groupId: string;
  workOrderId: string;
  handoffId: string;
  onClose: () => void;
  suspended?: boolean;
}) {
  const localize = useLocalize();
  const detail = useSentHandoffDetail(accountId, groupId, workOrderId, handoffId);
  const revise = useReviseSentHandoff(accountId, groupId);
  const [instruction, setInstruction] = useState('');
  const [initialized, setInitialized] = useState(false);
  useEffect(() => {
    if (detail.data && !initialized) {
      setInstruction(detail.data.instruction);
      setInitialized(true);
    }
  }, [detail.data, initialized]);
  const pending = detail.data?.status === 'pending';
  if (suspended) return <p role="status">{localize('com_ui_loading')}</p>;
  return (
    <section
      className="space-y-2"
      aria-label={localize('com_ui_wo_handoff_edit_for', { id: handoffId })}
    >
      {detail.isFetching && <p role="status">{localize('com_ui_loading')}</p>}
      {detail.isError && <p role="alert">{localize('com_ui_wo_handoff_detail_unavailable')}</p>}
      {revise.isError && <p role="alert">{localize('com_ui_wo_handoff_revision_unconfirmed')}</p>}
      {detail.data && !detail.isError && !detail.isFetching && (
        <>
          {pending ? (
            <>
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
          ) : (
            <p role="status">{localize('com_ui_wo_handoff_revision_too_late')}</p>
          )}
          <div className="flex gap-2">
            {pending && !revise.isError && !revise.isSuccess && (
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
            <Button
              type="button"
              variant="outline"
              disabled={revise.isLoading}
              onClick={() => {
                revise.reset();
                void detail.refetch();
              }}
            >
              {localize('com_ui_wo_handoffs_refresh')}
            </Button>
            <Button type="button" variant="outline" onClick={onClose}>
              {localize('com_ui_close')}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
