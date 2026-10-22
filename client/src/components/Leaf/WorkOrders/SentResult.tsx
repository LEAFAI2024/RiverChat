import { Button } from '@librechat/client';
import { useSentHandoffResult } from '../../../data-provider/Leaf/sentResult';
import useLocalize from '../../../hooks/useLocalize';

export default function SentResult({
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
  const result = useSentHandoffResult(accountId, groupId, workOrderId, handoffId);
  if (suspended)
    return (
      <section aria-label={localize('com_ui_wo_handoff_result_for', { id: handoffId })}>
        <p role="status">{localize('com_ui_loading')}</p>
        <Button type="button" variant="outline" onClick={onClose}>
          {localize('com_ui_close')}
        </Button>
      </section>
    );
  return (
    <section
      className="space-y-2"
      aria-label={localize('com_ui_wo_handoff_result_for', { id: handoffId })}
    >
      {result.isFetching && <p role="status">{localize('com_ui_loading')}</p>}
      {result.isError && (
        <div role="alert" className="space-x-2">
          <span>{localize('com_ui_wo_handoff_result_unavailable')}</span>
          <Button type="button" variant="outline" onClick={() => void result.refetch()}>
            {localize('com_ui_retry')}
          </Button>
        </div>
      )}
      {result.data && !result.isError && !result.isFetching && (
        <>
          <p>{localize('com_ui_wo_handoff_result_delivery_unverified')}</p>
          <p className="whitespace-pre-wrap">{result.data.content}</p>
          <p className="text-text-secondary text-sm">
            {new Date(result.data.createdAt).toLocaleString()}
          </p>
        </>
      )}
      <Button type="button" variant="outline" onClick={onClose}>
        {localize('com_ui_close')}
      </Button>
    </section>
  );
}
