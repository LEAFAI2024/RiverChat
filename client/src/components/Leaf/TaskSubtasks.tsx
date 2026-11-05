import { Link, useSearchParams } from 'react-router-dom';
import type { LeafTaskEditorValue } from 'librechat-data-provider';
import useLocalize from '~/hooks/useLocalize';
import { SourceFields } from './TaskDetail';
import TaskEditor from './TaskEditor';

function summaryText(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value;
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const name = (value as Record<string, unknown>).name;
    return typeof name === 'string' && name.trim() ? name : null;
  }
  return null;
}

function additionalSubtaskFields(payload: LeafTaskEditorValue['subtasks'][number]['payload']) {
  const primary = new Set(['action', 'status', 'priority', 'approval']);
  return Object.fromEntries(
    Object.entries(payload).filter(([key, value]) => {
      if (primary.has(key) || value === null || value === '') return false;
      if (Array.isArray(value)) return value.length > 0;
      if (typeof value === 'object') return Object.keys(value).length > 0;
      return true;
    }),
  );
}

const SUBTASK_FIELD_LABELS = {
  status: 'com_ui_leaf_tasks_column_status',
  priority: 'com_ui_leaf_tasks_column_priority',
  approval: 'com_ui_leaf_task_approval',
} as const;

function SubtaskWorkOrder({
  task,
  subtaskId,
  workOrderId,
}: {
  task: LeafTaskEditorValue;
  subtaskId: number;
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
        className="text-link focus-visible:ring-border-heavy rounded-sm font-medium underline underline-offset-4 focus-visible:ring-2 focus-visible:outline-none"
        to={`/work-orders/${encodeURIComponent(task.group_id)}/${workOrderId}?task=${task.task_id}&subtask=${subtaskId}`}
      >
        {localize('com_ui_leaf_work_order_reference_link', {
          id: String(workOrderId),
        })}
      </Link>
    </p>
  );
}

export default function TaskSubtasks({
  task,
  canReadWorkOrders,
  accountId = '',
}: {
  task: LeafTaskEditorValue;
  canReadWorkOrders: boolean;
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
  const workOrderId = (subtask: LeafTaskEditorValue['subtasks'][number]) => {
    if (typeof subtask.work_order_id === 'number') return subtask.work_order_id;
    const linkedId = subtask.payload.id_work_order;
    return typeof linkedId === 'number' ? linkedId : null;
  };
  return (
    <article className="min-w-0 space-y-4">
      <header className="space-y-2">
        <h2 className="min-w-0 text-xl font-semibold break-words">
          {localize('com_ui_leaf_work_task_id', { id: String(task.task_id) })}: {task.name}
        </h2>
        <p className="text-text-secondary inline-flex rounded-full border px-3 py-1 text-sm break-words">
          {task.status}
        </p>
        {task.task_payload.description !== undefined && (
          <SourceFields
            fields={{ description: task.task_payload.description }}
            canReadWorkOrders={canReadWorkOrders}
          />
        )}
        <Link
          className="text-link focus-visible:ring-border-heavy rounded-sm underline underline-offset-4 focus-visible:ring-2 focus-visible:outline-none"
          to={url('details')}
        >
          {localize('com_ui_leaf_tasks_open_details')}
        </Link>
        <TaskEditor task={task} accountId={accountId} />
      </header>
      {selectedId !== null ? (
        <section className="border-border-medium space-y-4 rounded-lg border p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
            <h3 className="font-semibold">
              {selected
                ? localize('com_ui_leaf_work_subtask_id', {
                    id: String(selected.subtask_id),
                  })
                : localize('com_ui_leaf_tasks_subtasks')}
            </h3>
            <Link
              className="text-link focus-visible:ring-border-heavy rounded-sm underline underline-offset-4 focus-visible:ring-2 focus-visible:outline-none"
              to={url()}
            >
              {localize('com_ui_leaf_tasks_back_subtasks')}
            </Link>
          </div>
          {!selected ? (
            <p role="alert">{localize('com_ui_leaf_tasks_subtask_unavailable')}</p>
          ) : (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {(['status', 'priority', 'approval'] as const).map((field) => {
                  const value = summaryText(selected.payload[field]);
                  if (!value) return null;
                  return (
                    <div
                      key={field}
                      className="bg-surface-secondary border-border-light rounded-md border p-3"
                    >
                      <p className="text-text-secondary text-xs font-medium">
                        {localize(SUBTASK_FIELD_LABELS[field])}
                      </p>
                      <p className="mt-1 font-medium">{value}</p>
                    </div>
                  );
                })}
              </div>
              {summaryText(selected.payload.action) && (
                <section className="border-border-light rounded-md border p-3">
                  <h4 className="text-text-secondary text-xs font-medium">
                    {localize('com_ui_leaf_task_action')}
                  </h4>
                  <p className="mt-1 break-words whitespace-pre-wrap">
                    {summaryText(selected.payload.action)}
                  </p>
                </section>
              )}
              <TaskEditor task={task} accountId={accountId} subtaskId={selected.subtask_id} />
              {Object.keys(additionalSubtaskFields(selected.payload)).length > 0 && (
                <details className="border-border-light rounded-md border px-3 py-2">
                  <summary className="text-text-secondary cursor-pointer text-sm font-medium">
                    {localize('com_ui_leaf_tasks_more_source_fields')}
                  </summary>
                  <div className="pt-3">
                    <SourceFields
                      fields={additionalSubtaskFields(selected.payload)}
                      canReadWorkOrders={canReadWorkOrders}
                    />
                  </div>
                </details>
              )}
              {canReadWorkOrders && (
                <SubtaskWorkOrder
                  task={task}
                  subtaskId={selected.subtask_id}
                  workOrderId={workOrderId(selected)}
                />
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
              <li
                key={subtask.subtask_id}
                className="border-border-medium space-y-3 rounded-lg border p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-2">
                    <Link
                      className="text-link focus-visible:ring-border-heavy rounded-sm font-semibold underline underline-offset-4 focus-visible:ring-2 focus-visible:outline-none"
                      to={url(undefined, subtask.subtask_id)}
                    >
                      {localize('com_ui_leaf_work_subtask_id', {
                        id: String(subtask.subtask_id),
                      })}
                    </Link>
                    {summaryText(subtask.payload.action) && (
                      <p className="text-text-secondary text-sm break-words whitespace-pre-wrap">
                        {summaryText(subtask.payload.action)}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {(['status', 'priority'] as const).map((field) => {
                      const value = summaryText(subtask.payload[field]);
                      return value ? (
                        <span
                          key={field}
                          className="bg-surface-secondary rounded-full border px-2.5 py-1 text-xs"
                        >
                          {value}
                        </span>
                      ) : null;
                    })}
                  </div>
                </div>
                <div className="mt-2">
                  <TaskEditor task={task} accountId={accountId} subtaskId={subtask.subtask_id} />
                </div>
                <SourceFields
                  fields={Object.fromEntries(
                    Object.entries(subtask.payload).filter(([field]) =>
                      ['name', 'description', 'action', 'status'].includes(field),
                    ),
                  )}
                  canReadWorkOrders={canReadWorkOrders}
                />
                {canReadWorkOrders && (
                  <SubtaskWorkOrder
                    task={task}
                    subtaskId={subtask.subtask_id}
                    workOrderId={workOrderId(subtask)}
                  />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </article>
  );
}
