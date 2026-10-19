import { X } from 'lucide-react';
import { useNavigate, useParams } from 'react-router-dom';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import { Button, Dialog, DialogContent, DialogTitle, useMediaQuery } from '@librechat/client';
import {
  useLeafLifecycle,
  useLeafConversationRoom,
  useLeafRelatedWork,
  useLeafWorkRelation,
} from '~/data-provider/Leaf';
import { useFeatureAccess } from '~/components/Leaf/FeatureAccess';
import { currentContext } from '~/data-provider/Leaf/context';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import { useAuthContext } from '~/hooks/AuthContext';
import { formatDisplayDateTime } from '~/utils/date';
import useLocalize from '~/hooks/useLocalize';

function RelatedContent({
  accountId,
  canDeleteTasks,
  onClose,
}: {
  accountId: string;
  canDeleteTasks: boolean;
  onClose: () => void;
}) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const { conversationId } = useParams();
  const persisted = !!conversationId && conversationId !== 'new';
  const { context } = useLeafLifecycle(accountId);
  const bound = useLeafConversationRoom(
    accountId,
    conversationId,
    persisted && !!context.data && !context.locked,
  );
  const bindingPending =
    persisted &&
    !context.locked &&
    !context.error &&
    !bound.error &&
    (context.isLoading || bound.isLoading || bound.isFetching);
  const view =
    context.data && !context.locked && context.data.accountId === accountId
      ? currentContext({ ...context.data, room: bound.error ? null : (bound.data ?? null) })
      : null;
  const room = persisted && !bindingPending && view?.room?.state === 'READY' ? view.room : null;
  const related = useLeafRelatedWork(accountId, persisted ? conversationId : undefined, room);
  const relation = useLeafWorkRelation(accountId, persisted ? conversationId : undefined, room);
  const tasks = !related.isError ? related.data?.tasks : undefined;
  const openTask = (groupId: string, taskId: number) => {
    if (!conversationId) return;
    onClose();
    navigate(
      `/tasks/${encodeURIComponent(groupId)}/${taskId}?chat=${encodeURIComponent(conversationId)}`,
    );
  };
  const openIndex = () => {
    if (!conversationId) return;
    onClose();
    navigate(`/tasks?chat=${encodeURIComponent(conversationId)}`);
  };
  return (
    <div className="text-text-primary min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-sm">
      {!persisted && <p role="status">{localize('com_ui_leaf_related_saved_only')}</p>}
      {bindingPending && <p role="status">{localize('com_ui_loading')}</p>}
      {persisted && !bindingPending && bound.error && (
        <div role="alert">
          <p>{localize('com_ui_leaf_related_binding_error')}</p>
          <Button variant="outline" onClick={() => void bound.refetch()}>
            {localize('com_ui_leaf_retry')}
          </Button>
        </div>
      )}
      {persisted && !bindingPending && !bound.error && !room && (
        <p role="status">{localize('com_ui_leaf_related_scope_unavailable')}</p>
      )}
      {room && related.isLoading && <p role="status">{localize('com_ui_loading')}</p>}
      {room && related.isError && <p role="alert">{localize('com_ui_leaf_related_error')}</p>}
      {room && tasks?.length === 0 && <p role="status">{localize('com_ui_leaf_related_empty')}</p>}
      {room && tasks && (
        <>
          <p className="text-text-secondary text-xs">{localize('com_ui_leaf_work_bounded')}</p>
          <ul className="space-y-2">
            {tasks.map((task) => (
              <li
                key={`${task.group_id}:${task.task_id}`}
                className="border-border-medium min-w-0 rounded-lg border p-2"
              >
                <button
                  type="button"
                  className="break-words text-left font-medium underline focus-visible:outline focus-visible:outline-2"
                  onClick={() => openTask(task.group_id, task.task_id)}
                >
                  {localize('com_ui_leaf_work_task_id', { id: String(task.task_id) })}
                  {task.name ? ` · ${task.name}` : ''}
                </button>
                <p className="text-text-secondary text-xs">
                  {localize('com_ui_leaf_work_captured', {
                    time: formatDisplayDateTime(new Date(task.source_read_at)),
                  })}
                </p>
                {canDeleteTasks && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={relation.unlink.isLoading}
                    onClick={() =>
                      relation.unlink.mutate({ groupId: task.group_id, taskId: task.task_id })
                    }
                  >
                    {localize('com_ui_leaf_tasks_unlink_chat')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {relation.unlink.isError && (
        <p role="alert">{localize('com_ui_leaf_related_action_failed')}</p>
      )}
      {room && (
        <Button type="button" variant="outline" size="sm" onClick={openIndex}>
          {localize('com_ui_leaf_related_find_task')}
        </Button>
      )}
    </div>
  );
}

export default function WorkPanel({ onClose }: { onClose: () => void }) {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const mobile = useMediaQuery('(max-width: 1023px)');
  const canReadTasks = useFeatureAccess(PermissionTypes.LEAF_TASKS, true);
  const canDeleteTasks = useHasAccess({
    permissionType: PermissionTypes.LEAF_TASKS,
    permission: Permissions.DELETE,
  });
  if (user?.provider !== 'leaf' || !canReadTasks) return null;
  const header = (
    <div className="border-border-medium flex items-center justify-between border-b p-3">
      <h2 className="font-medium">{localize('com_ui_leaf_related_title')}</h2>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={localize('com_ui_leaf_work_collapse')}
        onClick={onClose}
      >
        <X className="size-4" aria-hidden="true" />
      </Button>
    </div>
  );
  if (mobile)
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent
          id="leaf-work-panel"
          showCloseButton={false}
          aria-describedby={undefined}
          className="inset-0 left-0 top-0 flex h-[100dvh] max-h-[100dvh] w-full max-w-none translate-x-0 translate-y-0 flex-col overflow-hidden p-0"
        >
          <DialogTitle className="sr-only">{localize('com_ui_leaf_related_title')}</DialogTitle>
          {header}
          <RelatedContent accountId={user.id} canDeleteTasks={canDeleteTasks} onClose={onClose} />
        </DialogContent>
      </Dialog>
    );
  return (
    <aside
      id="leaf-work-panel"
      aria-label={localize('com_ui_leaf_related_title')}
      className="border-border-medium bg-surface-primary flex min-h-0 w-80 shrink-0 flex-col border-l"
    >
      {header}
      <RelatedContent accountId={user.id} canDeleteTasks={canDeleteTasks} onClose={onClose} />
    </aside>
  );
}
