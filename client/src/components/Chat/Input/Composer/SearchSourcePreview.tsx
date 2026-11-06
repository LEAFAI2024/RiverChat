import { ArrowLeft, ExternalLink } from 'lucide-react';
import { PermissionTypes } from 'librechat-data-provider';
import {
  Button,
  OGDialog as Dialog,
  OGDialogContent as DialogContent,
  OGDialogTitle as DialogTitle,
} from '@librechat/client';
import type { WorkReference } from '../../Selection/work';
import { useWorkOrderDetail } from '../../../../data-provider/Leaf/workorders';
import { useLeafSystemWorkTask } from '../../../../data-provider/Leaf/system';
import { useLeafWorkTask } from '../../../../data-provider/Leaf/work';
import { useAuthContext } from '../../../../hooks/AuthContext';
import { useFeatureAccess } from '../../../Leaf/FeatureAccess';
import { isSharedTaskReference } from '../../Selection/work';
import { WorkOrderForm } from '../../../Leaf/WorkOrders';
import useLocalize from '../../../../hooks/useLocalize';
import TaskDetail from '../../../Leaf/TaskDetail';

export default function SearchSourcePreview({
  reference,
  onClose,
  onOpenSource,
}: {
  reference: WorkReference;
  onClose: () => void;
  onOpenSource: () => void;
}) {
  const localize = useLocalize();
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        aria-describedby={undefined}
        showCloseButton={false}
        className="h-[min(90dvh,52rem)] max-h-[calc(100dvh-1rem)] w-[calc(100vw-1rem)] max-w-3xl overflow-hidden p-0 sm:max-h-[calc(100dvh-2rem)]"
      >
        <div className="bg-surface-dialog border-border-light high-contrast:border high-contrast:border-solid high-contrast:border-border-medium high-contrast:shadow-none rounded-theme-surface flex h-full w-full flex-col overflow-hidden border-(length:--theme-dialog-stroke) shadow-2xl">
          <header className="border-border-medium flex shrink-0 items-center justify-between gap-3 border-b p-3 sm:p-4">
            <div className="flex min-w-0 items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={localize('com_ui_back')}
                onClick={onClose}
                className="size-10 shrink-0"
              >
                <ArrowLeft className="size-4" aria-hidden="true" />
              </Button>
              <div className="min-w-0">
                <DialogTitle className="truncate">
                  {localize(
                    reference.kind === 'task'
                      ? 'com_ui_leaf_search_preview'
                      : 'com_ui_leaf_work_order_search_preview',
                  )}
                </DialogTitle>
                <p className="text-text-secondary truncate text-xs">
                  {reference.kind === 'task'
                    ? localize('com_ui_leaf_work_task_id', { id: String(reference.id) })
                    : `${localize('com_ui_leaf_work_type_work_order')} #${reference.id}`}
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onOpenSource}
              className="hidden shrink-0 sm:flex"
            >
              <ExternalLink className="size-4 sm:mr-2" aria-hidden="true" />
              <span className="hidden sm:inline">{localize('com_ui_leaf_search_open_source')}</span>
            </Button>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
            {reference.kind === 'task' ? (
              <TaskPreview reference={reference} />
            ) : (
              <OrderPreview reference={reference} />
            )}
          </div>
          <div className="border-border-light flex shrink-0 justify-end border-t p-3 sm:hidden">
            <Button type="button" variant="outline" size="sm" onClick={onOpenSource}>
              <ExternalLink className="mr-2 size-4" aria-hidden="true" />
              {localize('com_ui_leaf_search_open_source')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function TaskPreview({ reference }: { reference: WorkReference }) {
  const { user } = useAuthContext();
  const accountId = user?.id ?? '';
  const shared = isSharedTaskReference(reference);
  const captured = useLeafWorkTask(accountId, shared ? undefined : reference.groupId, reference.id);
  const system = useLeafSystemWorkTask(
    accountId,
    shared ? reference.groupId : undefined,
    reference.id,
  );
  const task = shared ? system : captured;
  const canReadWorkOrders = useFeatureAccess(PermissionTypes.LEAF_WORK_ORDERS, true);
  if (!task.isLoading && task.data && !task.isError)
    return <TaskDetail task={task.data} canReadWorkOrders={canReadWorkOrders} />;
  return (
    <PreviewStatus
      loading={task.isLoading}
      error={task.isError}
      onRetry={() => void task.refetch()}
    />
  );
}

function OrderPreview({ reference }: { reference: WorkReference }) {
  const { user } = useAuthContext();
  const accountId = user?.id ?? '';
  const order = useWorkOrderDetail(accountId, reference.groupId, reference.id);
  if (!order.isLoading && order.data && !order.isError)
    return (
      <WorkOrderForm
        accountId={accountId}
        groupId={reference.groupId}
        order={order.data.order}
        embedded
        readOnly
      />
    );
  return (
    <PreviewStatus
      loading={order.isLoading}
      error={order.isError}
      onRetry={() => void order.refetch()}
    />
  );
}

function PreviewStatus({
  loading,
  error,
  onRetry,
}: {
  loading: boolean;
  error: boolean;
  onRetry: () => void;
}) {
  const localize = useLocalize();
  if (loading)
    return (
      <p role="status" className="text-text-secondary py-6 text-sm">
        {localize('com_ui_loading')}
      </p>
    );
  if (error)
    return (
      <div role="alert" className="space-y-3 py-6">
        <p>{localize('com_ui_leaf_search_failed')}</p>
        <Button type="button" variant="outline" onClick={onRetry}>
          {localize('com_ui_retry')}
        </Button>
      </div>
    );
  return (
    <p role="status" className="text-text-secondary py-6 text-sm">
      {localize('com_ui_leaf_search_no_results')}
    </p>
  );
}
