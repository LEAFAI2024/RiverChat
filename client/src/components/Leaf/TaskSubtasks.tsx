import { Link, useSearchParams } from 'react-router-dom';
import type { LeafWorkTask } from 'librechat-data-provider';
import useLocalize from '~/hooks/useLocalize';
import { SourceFields } from './TaskDetail';
import TaskEditor from './TaskEditor';

function SubtaskWorkOrder({
  task,
  workOrderId,
}: {
  task: LeafWorkTask;
  workOrderId: number | null;
}) {
  const localize = useLocalize();
  if (workOrderId === null) {
    return (
      <p className="text-text-secondary text-sm">
        {localize('com_ui_leaf_tasks_subtask_no_work_order')}
      </p>
    );
  }
  if (!Number.isSafeInteger(workOrderId) || workOrderId <= 0) {
    return (
      <p className="text-text-secondary text-sm">
        {localize('com_ui_leaf_tasks_subtask_work_order_unresolved')}
      </p>
    );
  }
  return (
    <p className="text-sm">
      <Link
        className="font-medium underline"
        to={`/tasks/${encodeURIComponent(task.group_id)}/work-orders/${workOrderId}?task=${task.task_id}`}
      >
        {localize('com_ui_leaf_work_order_reference_link', { id: String(workOrderId) })}
      </Link>
    </p>
  );
}

export default function TaskSubtasks({
  task,
  canReadWorkOrders,
  canUpdateTasks = false,
  accountId = '',
}: {
  task: LeafWorkTask;
  canReadWorkOrders: boolean;
  canUpdateTasks?: boolean;
  accountId?: string;
}) {
  const localize = useLocalize();
  const [params] = useSearchParams();
  const base = `/tasks/${encodeURIComponent(task.group_id)}/${task.task_id}`;
  const url = (view?: string, subtask?: number) => {
    const next = new URLSearchParams(params);
    next.delete('view');
    next.delete('subtask');
    if (view) next.set('view', view);
    if (subtask !== undefined) next.set('subtask', String(subtask));
    const query = next.toString();
    return `${base}${query ? `?${query}` : ''}`;
  };
  const selectedId = params.get('subtask');
  const selected = task.subtasks.find((entry) => String(entry.subtask_id) === selectedId);
  return (
    <article className="min-w-0 space-y-4">
      <header className="space-y-2">
        <h2 className="min-w-0 text-xl font-semibold break-words">
          {localize('com_ui_leaf_work_task_id', { id: String(task.task_id) })}: {task.name}
        </h2>
        <p className="break-words">{task.status}</p>
        {task.task_payload.description !== undefined && (
          <SourceFields
            fields={{ description: task.task_payload.description }}
            canReadWorkOrders={canReadWorkOrders}
          />
        )}
        <Link className="underline" to={url('details')}>
          {localize('com_ui_leaf_tasks_open_details')}
        </Link>
        {canUpdateTasks && <TaskEditor task={task} accountId={accountId} />}
      </header>
      {selectedId !== null ? (
        <section className="space-y-3">
          <Link className="underline" to={url()}>
            {localize('com_ui_leaf_tasks_back_subtasks')}
          </Link>
          {!selected ? (
            <p role="alert">{localize('com_ui_leaf_tasks_subtask_unavailable')}</p>
          ) : (
            <>
              <h3 className="font-semibold">
                {localize('com_ui_leaf_work_subtask_id', { id: String(selected.subtask_id) })}
              </h3>
              {canUpdateTasks && (
                <TaskEditor task={task} accountId={accountId} subtaskId={selected.subtask_id} />
              )}
              <SourceFields fields={selected.payload} canReadWorkOrders={canReadWorkOrders} />
              {canReadWorkOrders && (
                <SubtaskWorkOrder task={task} workOrderId={selected.work_order_id} />
              )}
            </>
          )}
        </section>
      ) : (
        <section aria-label={localize('com_ui_leaf_tasks_subtasks')} className="space-y-3">
          <h3 className="font-semibold">{localize('com_ui_leaf_tasks_subtasks')}</h3>
          {task.subtasks_may_be_truncated && (
            <p role="status">{localize('com_ui_leaf_work_subtasks_partial')}</p>
          )}
          {task.subtasks.length === 0 && (
            <p>{localize('com_ui_leaf_tasks_no_captured_subtasks')}</p>
          )}
          <ul className="space-y-2">
            {task.subtasks.map((subtask) => (
              <li key={subtask.subtask_id} className="border-border-light rounded-lg border p-3">
                <Link className="font-medium underline" to={url(undefined, subtask.subtask_id)}>
                  {localize('com_ui_leaf_work_subtask_id', { id: String(subtask.subtask_id) })}
                </Link>
                {canUpdateTasks && (
                  <div className="mt-2">
                    <TaskEditor task={task} accountId={accountId} subtaskId={subtask.subtask_id} />
                  </div>
                )}
                <SourceFields
                  fields={Object.fromEntries(
                    Object.entries(subtask.payload).filter(([field]) =>
                      ['name', 'description', 'action', 'status'].includes(field),
                    ),
                  )}
                  canReadWorkOrders={canReadWorkOrders}
                />
                {canReadWorkOrders && (
                  <SubtaskWorkOrder task={task} workOrderId={subtask.work_order_id} />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </article>
  );
}
