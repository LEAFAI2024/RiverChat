import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@librechat/client';
import { useLeafWorkOrderReferences } from '~/data-provider/Leaf/work';
import useLocalize from '~/hooks/useLocalize';

export default function TaskLinks({
  accountId,
  groupId,
  workOrderId,
}: {
  accountId: string;
  groupId: string;
  workOrderId: number;
}) {
  const localize = useLocalize();
  const [offset, setOffset] = useState(0);
  const result = useLeafWorkOrderReferences(accountId, groupId, workOrderId, true, offset);
  if (result.isError)
    return (
      <div role="alert">
        <p>{localize('com_ui_wo_task_links_error')}</p>
        <Button variant="outline" size="sm" onClick={() => void result.refetch()}>
          {localize('com_ui_retry')}
        </Button>
      </div>
    );
  if (!result.data) return <p role="status">{localize('com_ui_loading')}</p>;
  const { tasks, page } = result.data;
  return (
    <div className="space-y-2 text-sm">
      {page.total === 0 && <p>{localize('com_ui_wo_task_links_empty')}</p>}
      {tasks.map((task) => (
        <div key={task.capture_id} className="space-y-1">
          <Link
            className="font-medium underline underline-offset-4"
            to={`/tasks/${encodeURIComponent(groupId)}/${task.task_id}`}
          >
            {localize('com_ui_leaf_work_task_id', { id: String(task.task_id) })}
            {task.name ? `: ${task.name}` : ''}
          </Link>
          <ul className="space-y-1">
            {task.subtasks
              .filter((subtask) => subtask.work_order_id === workOrderId)
              .map((subtask) => (
                <li key={subtask.subtask_id}>
                  <Link
                    className="underline underline-offset-4"
                    to={`/tasks/${encodeURIComponent(groupId)}/${task.task_id}?subtask=${subtask.subtask_id}`}
                  >
                    {localize('com_ui_leaf_work_subtask_id', { id: String(subtask.subtask_id) })}
                  </Link>
                </li>
              ))}
          </ul>
          {task.subtasks_may_be_truncated && (
            <p className="text-text-secondary">
              {localize('com_ui_leaf_work_order_links_partial')}
            </p>
          )}
        </div>
      ))}
      {(offset > 0 || page.hasMore) && (
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={offset === 0 || result.isFetching}
            onClick={() => setOffset(Math.max(0, offset - page.limit))}
          >
            {localize('com_ui_prev')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!page.hasMore || result.isFetching}
            onClick={() => setOffset(offset + page.limit)}
          >
            {localize('com_ui_next')}
          </Button>
        </div>
      )}
    </div>
  );
}
