import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@librechat/client';
import type { LeafWorkObject } from 'librechat-data-provider';
import { useLeafSystemWorkOrderTasks } from '~/data-provider/Leaf/work';
import useLocalize from '~/hooks/useLocalize';

function isRecord(value: unknown): value is LeafWorkObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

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
  const result = useLeafSystemWorkOrderTasks(accountId, groupId, workOrderId, true, offset);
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
  const { tasks, page, sourceCompleteness } = result.data;
  const linkedTasks = tasks.flatMap((task) => {
    const sourceSubtasks = task.sourcePayload.ai_subtasks;
    const children = Array.isArray(sourceSubtasks)
      ? sourceSubtasks.filter(
          (subtask): subtask is LeafWorkObject =>
            isRecord(subtask) &&
            subtask.ai_tasks_id === task.taskId &&
            subtask.id_work_order === workOrderId,
        )
      : [];
    const sourceTask = task.sourcePayload.ai_tasks;
    const taskName = isRecord(sourceTask) ? sourceTask.name : undefined;
    return children.length ? [{ task, children, taskName }] : [];
  });
  return (
    <div className="space-y-2 text-sm">
      {sourceCompleteness === 'not_established' && (
        <p className="text-text-secondary">{localize('com_ui_wo_task_links_incomplete')}</p>
      )}
      {page.total === 0 && sourceCompleteness === 'complete' && (
        <p>{localize('com_ui_wo_task_links_empty_complete')}</p>
      )}
      {linkedTasks.map(({ task, children, taskName }) => (
        <div key={task.taskId} className="space-y-1">
          <Link
            className="font-medium underline underline-offset-4"
            to={`/tasks/${encodeURIComponent(groupId)}/${task.taskId}`}
          >
            {localize('com_ui_leaf_work_task_id', { id: String(task.taskId) })}
            {typeof taskName === 'string' ? `: ${taskName}` : ''}
          </Link>
          <ul className="space-y-1">
            {children.map((subtask) => (
              <li key={String(subtask.ai_subtasks_id)}>
                <Link
                  className="underline underline-offset-4"
                  to={`/tasks/${encodeURIComponent(groupId)}/${task.taskId}?subtask=${subtask.ai_subtasks_id}`}
                >
                  {localize('com_ui_leaf_work_subtask_id', { id: String(subtask.ai_subtasks_id) })}
                </Link>
              </li>
            ))}
          </ul>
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
