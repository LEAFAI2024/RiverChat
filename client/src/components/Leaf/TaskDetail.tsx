import { Link } from 'react-router-dom';
import type { LeafWorkObject, LeafWorkTask, LeafWorkValue } from 'librechat-data-provider';
import { formatDisplayDateTime } from '~/utils/date';
import useLocalize from '~/hooks/useLocalize';

const TASK_OVERVIEW_GROUPS = [
  {
    id: 'core',
    label: 'com_ui_leaf_tasks_overview_core',
    fields: [
      'ai_tasks_id',
      'id_group',
      'name',
      'description',
      'status',
      'priority',
      'source',
      'source_content',
      'id_house',
      'id_complaint',
      'complaint_category',
      'complaint_location',
      'complaint_count',
    ],
  },
  {
    id: 'assignment',
    label: 'com_ui_leaf_tasks_overview_assignment',
    fields: [
      'assigned_admin',
      'assigned_users',
      'entry_date',
      'end_date',
      'expected_completion',
      'first_response_due_at',
      'resolution_due_at',
      'appointment_details',
    ],
  },
  {
    id: 'workflow',
    label: 'com_ui_leaf_tasks_overview_workflow',
    fields: [
      'sop_reference',
      'sop_files',
      'error',
      'risk_score',
      'urgency_score',
      'importance_score',
      'risk',
      'complexity',
      'workflow',
      'step_index',
      'approval',
      'output',
      'action',
      'task_type',
      'remarks',
      'action_taken',
      'findings',
      'last_mo_update_at',
      'ai_editable',
      'ai_auto_apply_allowed',
    ],
  },
] as const;

type OverviewGroupId = (typeof TASK_OVERVIEW_GROUPS)[number]['id'];

function getOverviewGroup(field: string): OverviewGroupId | undefined {
  if (field.startsWith('rui_')) return 'workflow';
  return TASK_OVERVIEW_GROUPS.find((group) => group.fields.some((candidate) => candidate === field))
    ?.id;
}

function isWorkOrderReferenceField(field: string) {
  const normalized = field.replace(/[^a-z0-9]/gi, '').toLowerCase();
  return normalized === 'workorderid' || normalized === 'idworkorder';
}

function SourceValue({
  value,
  canReadWorkOrders,
}: {
  value: LeafWorkValue;
  canReadWorkOrders: boolean;
}) {
  const localize = useLocalize();
  if (value === null) return <span>{localize('com_ui_leaf_tasks_source_null')}</span>;
  if (Array.isArray(value)) {
    return (
      <ol className="list-decimal space-y-1 pl-5">
        {value.map((entry, index) => (
          <li key={index}>
            <SourceValue value={entry} canReadWorkOrders={canReadWorkOrders} />
          </li>
        ))}
      </ol>
    );
  }
  if (typeof value === 'object') {
    return <SourceFields fields={value} canReadWorkOrders={canReadWorkOrders} />;
  }
  return <span className="whitespace-pre-wrap break-words">{String(value)}</span>;
}

export function SourceFields({
  fields,
  canReadWorkOrders,
}: {
  fields: LeafWorkObject;
  canReadWorkOrders: boolean;
}) {
  return (
    <dl className="space-y-2">
      {Object.entries(fields)
        .filter(([field]) => canReadWorkOrders || !isWorkOrderReferenceField(field))
        .map(([field, value]) => (
          <div key={field} className="border-border-light min-w-0 border-b pb-2 last:border-b-0">
            <dt className="text-text-secondary break-all text-xs font-medium">{field}</dt>
            <dd className="text-text-primary min-w-0 text-sm">
              <SourceValue value={value} canReadWorkOrders={canReadWorkOrders} />
            </dd>
          </div>
        ))}
    </dl>
  );
}

function TaskOverview({
  task,
  canReadWorkOrders,
}: {
  task: LeafWorkTask;
  canReadWorkOrders: boolean;
}) {
  const localize = useLocalize();
  const sources: { path: string; fields: LeafWorkObject }[] = [
    { path: 'task_payload', fields: task.task_payload },
  ];

  if (task.source_payload !== null) {
    const sourceTask = task.source_payload.ai_tasks;
    if (sourceTask !== null && typeof sourceTask === 'object' && !Array.isArray(sourceTask)) {
      const missingFromTaskPayload = Object.fromEntries(
        Object.entries(sourceTask).filter(
          ([field]) => !Object.prototype.hasOwnProperty.call(task.task_payload, field),
        ),
      );
      if (Object.keys(missingFromTaskPayload).length > 0) {
        sources.push({ path: 'source_payload.ai_tasks', fields: missingFromTaskPayload });
      }
    }

    const sourceRootFields = Object.fromEntries(
      Object.entries(task.source_payload).filter(
        ([field]) => field !== 'ai_tasks' && field !== 'ai_subtasks',
      ),
    );
    if (Object.keys(sourceRootFields).length > 0) {
      sources.push({ path: 'source_payload', fields: sourceRootFields });
    }
  }

  const overviewGroups = TASK_OVERVIEW_GROUPS.map((group) => ({
    ...group,
    entries: sources.flatMap(({ path, fields }) =>
      Object.entries(fields)
        .filter(([field]) => getOverviewGroup(field) === group.id)
        .map(([field, value]) => ({ path, field, value })),
    ),
  })).filter((group) => group.entries.length > 0);

  return (
    <section
      aria-label={localize('com_ui_leaf_tasks_source_fields')}
      className="border-border-medium rounded-lg border px-4 py-3"
    >
      <h2 className="mb-1 font-medium">{localize('com_ui_leaf_tasks_source_fields')}</h2>
      {overviewGroups.length === 0 ? (
        <p className="text-text-secondary text-sm">
          {localize('com_ui_leaf_tasks_overview_empty')}
        </p>
      ) : (
        <div>
          {overviewGroups.map((group) => (
            <section
              key={group.id}
              aria-label={localize(group.label)}
              className="border-border-light border-b py-3 first:pt-2 last:border-b-0 last:pb-0"
            >
              <h3 className="mb-2 text-sm font-medium">{localize(group.label)}</h3>
              <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
                {group.entries.map(({ path, field, value }) => (
                  <div key={`${path}.${field}`} className="min-w-0">
                    <dt className="text-text-secondary break-all text-xs font-medium">{field}</dt>
                    <dd className="text-text-primary min-w-0 break-words text-sm">
                      <SourceValue value={value} canReadWorkOrders={canReadWorkOrders} />
                    </dd>
                    <p className="text-text-secondary mt-1 break-all text-xs">
                      {localize('com_ui_leaf_tasks_source_path', { path: `${path}.${field}` })}
                    </p>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      )}
    </section>
  );
}

function WorkOrderReferenceLink({
  task,
  workOrderId,
}: {
  task: LeafWorkTask;
  workOrderId: number;
}) {
  const localize = useLocalize();
  return (
    <Link
      className="text-text-primary font-medium underline underline-offset-4"
      to={`/tasks/${encodeURIComponent(task.group_id)}/work-orders/${workOrderId}?task=${task.task_id}`}
    >
      {localize('com_ui_leaf_work_order_reference_link', { id: String(workOrderId) })}
    </Link>
  );
}

function isValidWorkOrderId(id: number | null): id is number {
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0;
}

function getWorkOrderRelationships(task: LeafWorkTask) {
  const subtaskIdsByWorkOrder = new Map<number, number[]>();

  for (const subtask of task.subtasks) {
    if (!isValidWorkOrderId(subtask.work_order_id)) continue;
    const subtaskIds = subtaskIdsByWorkOrder.get(subtask.work_order_id) ?? [];
    subtaskIds.push(subtask.subtask_id);
    subtaskIdsByWorkOrder.set(subtask.work_order_id, subtaskIds);
  }

  return Array.from(subtaskIdsByWorkOrder, ([workOrderId, subtaskIds]) => ({
    workOrderId,
    subtaskIds,
  }));
}

export default function TaskDetail({
  task,
  canReadWorkOrders,
}: {
  task: LeafWorkTask;
  canReadWorkOrders: boolean;
}) {
  const localize = useLocalize();
  const workOrderRelationships = getWorkOrderRelationships(task);
  const unresolvedWorkOrderSubtaskIds = task.subtasks
    .filter((subtask) => subtask.work_order_id === 0)
    .map((subtask) => `#${subtask.subtask_id}`);
  const invalidWorkOrderSubtasks = task.subtasks.filter(
    (subtask) =>
      subtask.work_order_id !== null &&
      subtask.work_order_id !== 0 &&
      !isValidWorkOrderId(subtask.work_order_id),
  );
  return (
    <article className="text-text-primary min-w-0 space-y-5">
      <header className="space-y-1">
        <h1 className="break-words text-xl font-semibold">
          {localize('com_ui_leaf_work_task_id', { id: String(task.task_id) })}
        </h1>
        <p className="text-text-secondary text-sm">{localize('com_ui_leaf_work_bounded')}</p>
        <p className="text-text-secondary text-sm">
          {localize('com_ui_leaf_work_source', {
            tool: task.source_tool,
            time: formatDisplayDateTime(new Date(task.source_read_at)),
          })}
        </p>
        <p className="text-text-secondary text-sm">
          {localize('com_ui_leaf_tasks_captured_at', {
            time: formatDisplayDateTime(new Date(task.captured_at)),
          })}
        </p>
        <p className="text-text-secondary text-sm">
          {localize(
            task.completeness === 'legacy_incomplete_source'
              ? 'com_ui_leaf_work_legacy'
              : 'com_ui_leaf_tasks_bounded_capture',
          )}
        </p>
        {task.payload_integrity && (
          <p className="text-text-secondary text-sm">
            {localize(
              task.payload_integrity === 'verified'
                ? 'com_ui_leaf_work_payload_integrity_verified'
                : 'com_ui_leaf_work_payload_integrity_unverified_legacy',
            )}
          </p>
        )}
      </header>
      <TaskOverview task={task} canReadWorkOrders={canReadWorkOrders} />
      <details className="border-border-medium rounded-lg border p-4">
        <summary className="cursor-pointer font-medium">
          {localize('com_ui_leaf_tasks_full_source')}
        </summary>
        <div className="space-y-4 pt-3">
          <section aria-label={localize('com_ui_leaf_tasks_task_payload')}>
            <h2 className="mb-2 font-medium">{localize('com_ui_leaf_tasks_task_payload')}</h2>
            <SourceFields fields={task.task_payload} canReadWorkOrders={canReadWorkOrders} />
          </section>
          <section aria-label={localize('com_ui_leaf_tasks_source_payload')}>
            <h2 className="mb-2 font-medium">{localize('com_ui_leaf_tasks_source_payload')}</h2>
            {task.source_payload === null ? (
              <p className="text-text-secondary text-sm">
                {localize('com_ui_leaf_tasks_source_payload_unavailable')}
              </p>
            ) : (
              <SourceFields fields={task.source_payload} canReadWorkOrders={canReadWorkOrders} />
            )}
          </section>
        </div>
      </details>
      {canReadWorkOrders && (
        <section
          aria-label={localize('com_ui_leaf_tasks_work_orders')}
          className="border-border-medium rounded-lg border p-4"
        >
          <h2 className="font-medium">{localize('com_ui_leaf_tasks_work_orders')}</h2>
          <p className="text-text-secondary mt-1 text-sm">
            {localize('com_ui_leaf_work_order_references_only')}
          </p>
          {task.subtasks_may_be_truncated && (
            <p className="text-text-secondary mt-1 text-sm">
              {localize('com_ui_leaf_work_order_links_partial')}
            </p>
          )}
          {unresolvedWorkOrderSubtaskIds.length > 0 && (
            <p className="text-text-secondary mt-3 text-sm">
              {localize('com_ui_leaf_work_order_zero_unresolved', {
                ids: unresolvedWorkOrderSubtaskIds.join(', '),
              })}
            </p>
          )}
          {invalidWorkOrderSubtasks.length > 0 && (
            <ul className="text-text-secondary mt-3 space-y-1 text-sm">
              {invalidWorkOrderSubtasks.map((subtask) => (
                <li key={subtask.subtask_id}>
                  {localize('com_ui_leaf_work_order_invalid_reference', {
                    subtaskId: String(subtask.subtask_id),
                    workOrderId: String(subtask.work_order_id),
                  })}
                </li>
              ))}
            </ul>
          )}
          {workOrderRelationships.length === 0 &&
            unresolvedWorkOrderSubtaskIds.length === 0 &&
            invalidWorkOrderSubtasks.length === 0 && (
              <p className="text-text-secondary mt-3 text-sm">
                {localize('com_ui_leaf_work_order_no_references')}
              </p>
            )}
          {workOrderRelationships.length > 0 && (
            <ul className="mt-3 space-y-2">
              {workOrderRelationships.map(({ workOrderId, subtaskIds }) => (
                <li key={workOrderId} className="border-border-light rounded-md border px-3 py-2">
                  <WorkOrderReferenceLink task={task} workOrderId={workOrderId} />
                  <p className="text-text-secondary text-sm">
                    {localize('com_ui_leaf_work_order_subtasks', {
                      count: subtaskIds.length,
                      ids: subtaskIds.map((id) => `#${id}`).join(', '),
                    })}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      <section aria-label={localize('com_ui_leaf_tasks_subtasks')} className="space-y-3">
        <h2 className="font-medium">{localize('com_ui_leaf_tasks_subtasks')}</h2>
        {task.subtasks_may_be_truncated && (
          <p className="text-text-secondary text-sm">
            {localize('com_ui_leaf_work_subtasks_partial')}
          </p>
        )}
        {task.subtasks.length === 0 && (
          <p className="text-text-secondary text-sm">
            {localize('com_ui_leaf_tasks_no_captured_subtasks')}
          </p>
        )}
        {task.subtasks.map((subtask) => (
          <section key={subtask.subtask_id} className="border-border-medium rounded-lg border p-4">
            <h3 className="mb-2 font-medium">
              {localize('com_ui_leaf_work_subtask_id', { id: String(subtask.subtask_id) })}
            </h3>
            <SourceFields fields={subtask.payload} canReadWorkOrders={canReadWorkOrders} />
            {canReadWorkOrders && isValidWorkOrderId(subtask.work_order_id) && (
              <p className="text-text-secondary mt-2 text-sm">
                <WorkOrderReferenceLink task={task} workOrderId={subtask.work_order_id} />
              </p>
            )}
          </section>
        ))}
      </section>
    </article>
  );
}
