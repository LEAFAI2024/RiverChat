import { Link } from 'react-router-dom';
import type {
  LeafTaskEditorValue,
  LeafWorkObject,
  LeafWorkTask,
  LeafWorkValue,
} from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks/useLocalize';
import { formatDisplayDateTime } from '~/utils/date';
import useLocalize from '~/hooks/useLocalize';

const TASK_OVERVIEW_GROUPS = [
  {
    id: 'core',
    label: 'com_ui_leaf_tasks_overview_core',
    fields: [
      'name',
      'description',
      'status',
      'priority',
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
] as const;

type OverviewGroupId = (typeof TASK_OVERVIEW_GROUPS)[number]['id'];

function getOverviewGroup(field: string): OverviewGroupId | undefined {
  return TASK_OVERVIEW_GROUPS.find((group) => group.fields.some((candidate) => candidate === field))
    ?.id;
}

function hasDisplayValue(value: LeafWorkValue): boolean {
  if (value === null || value === '') return false;
  if (Array.isArray(value)) return value.some(hasDisplayValue);
  if (typeof value === 'object') return Object.values(value).some(hasDisplayValue);
  return true;
}

function getFieldLabel(field: string): TranslationKeys {
  const labels: Record<string, TranslationKeys> = {
    assigned_admin: 'com_ui_leaf_tasks_field_assigned_to',
    assigned_users: 'com_ui_leaf_tasks_field_assigned_users',
    appointment_details: 'com_ui_leaf_tasks_field_appointment',
    complaint_category: 'com_ui_wo_category',
    complaint_count: 'com_ui_leaf_tasks_field_related_reports',
    complaint_location: 'com_ui_leaf_tasks_field_location',
    description: 'com_ui_wo_description',
    end_date: 'com_ui_wo_due',
    entry_date: 'com_ui_leaf_tasks_field_created',
    expected_completion: 'com_ui_leaf_tasks_field_expected_completion',
    first_response_due_at: 'com_ui_leaf_tasks_field_first_response_due',
    name: 'com_ui_wo_name',
    priority: 'com_ui_wo_priority',
    resolution_due_at: 'com_ui_leaf_tasks_field_resolution_due',
    status: 'com_ui_wo_status',
  };
  return labels[field] ?? 'com_ui_leaf_tasks_field_additional';
}

function getPrimaryValue(field: string, value: LeafWorkValue): LeafWorkValue | null {
  if (!hasDisplayValue(value)) return null;
  if (field === 'assigned_admin' && typeof value === 'number') return null;
  if (
    field === 'assigned_admin' &&
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value)
  ) {
    return typeof value.name === 'string' ? value.name : null;
  }
  return value;
}

function displayText(value: LeafWorkValue | undefined): string | null {
  if (typeof value === 'string' && value.trim()) return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return typeof value.name === 'string' && value.name.trim() ? value.name : null;
  }
  return null;
}

function additionalFields(fields: LeafWorkObject, primaryFields: string[]): LeafWorkObject {
  const primary = new Set(primaryFields);
  return Object.fromEntries(
    Object.entries(fields).filter(
      ([field, value]) => !primary.has(field) && hasDisplayValue(value),
    ),
  );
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
  return <span className="break-words whitespace-pre-wrap">{String(value)}</span>;
}

export function SourceFields({
  fields,
  canReadWorkOrders,
}: {
  fields: LeafWorkObject;
  canReadWorkOrders: boolean;
}) {
  return (
    <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {Object.entries(fields)
        .filter(([field]) => canReadWorkOrders || !isWorkOrderReferenceField(field))
        .map(([field, value]) => (
          <div
            key={field}
            className="bg-surface-secondary border-border-light min-w-0 rounded-md border p-3"
          >
            <dt className="text-text-secondary text-xs font-medium break-all">{field}</dt>
            <dd className="text-text-primary min-w-0 text-sm">
              <SourceValue value={value} canReadWorkOrders={canReadWorkOrders} />
            </dd>
          </div>
        ))}
    </dl>
  );
}

type TaskView = LeafWorkTask | LeafTaskEditorValue;

function taskWorkOrderId(subtask: TaskView['subtasks'][number]): number | null {
  if ('work_order_id' in subtask) return subtask.work_order_id ?? null;
  const raw = subtask.payload.id_work_order;
  return typeof raw === 'number' ? raw : null;
}

function TaskOverview({ task, canReadWorkOrders }: { task: TaskView; canReadWorkOrders: boolean }) {
  const localize = useLocalize();
  const overviewGroups = TASK_OVERVIEW_GROUPS.map((group) => ({
    ...group,
    entries: Object.entries(task.task_payload)
      .filter(([field]) => getOverviewGroup(field) === group.id)
      .flatMap(([field, value]) => {
        const displayValue = getPrimaryValue(field, value);
        return displayValue === null ? [] : [{ field, value: displayValue }];
      }),
  })).filter((group) => group.entries.length > 0);
  const primaryFields = new Set<string>(TASK_OVERVIEW_GROUPS.flatMap((group) => group.fields));
  const additionalFields = Object.fromEntries(
    Object.entries(task.task_payload).filter(
      ([field, value]) => !primaryFields.has(field) && hasDisplayValue(value),
    ),
  );

  return (
    <section
      aria-label={localize('com_ui_leaf_tasks_overview')}
      className="border-border-medium rounded-lg border px-4 py-3"
    >
      <h2 className="mb-1 font-medium">{localize('com_ui_leaf_tasks_overview')}</h2>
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
              <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {group.entries.map(({ field, value }) => (
                  <div
                    key={field}
                    className="bg-surface-secondary border-border-light min-w-0 rounded-md border p-3"
                  >
                    <dt className="text-text-secondary text-xs font-medium">
                      {localize(getFieldLabel(field))}
                    </dt>
                    <dd className="text-text-primary mt-1 min-w-0 text-sm break-words">
                      <SourceValue value={value} canReadWorkOrders={canReadWorkOrders} />
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      )}
      {Object.keys(additionalFields).length > 0 && (
        <details className="border-border-light rounded-md border px-3 py-2">
          <summary className="text-text-secondary cursor-pointer text-sm font-medium">
            {localize('com_ui_leaf_tasks_more_source_fields')}
          </summary>
          <div className="pt-3">
            <SourceFields fields={additionalFields} canReadWorkOrders={canReadWorkOrders} />
          </div>
        </details>
      )}
    </section>
  );
}

function WorkOrderReferenceLink({ task, workOrderId }: { task: TaskView; workOrderId: number }) {
  const localize = useLocalize();
  return (
    <Link
      className="text-link rounded-sm font-medium underline underline-offset-4 focus-visible:ring-2 focus-visible:outline-none"
      to={`/tasks/${encodeURIComponent(task.group_id)}/work-orders/${workOrderId}?task=${task.task_id}`}
    >
      {localize('com_ui_leaf_work_order_reference_link', {
        id: String(workOrderId),
      })}
    </Link>
  );
}

function isValidWorkOrderId(id: number | null): id is number {
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0;
}

function getWorkOrderRelationships(task: TaskView) {
  const subtaskIdsByWorkOrder = new Map<number, number[]>();

  for (const subtask of task.subtasks) {
    const workOrderId = taskWorkOrderId(subtask);
    if (!isValidWorkOrderId(workOrderId)) continue;
    const subtaskIds = subtaskIdsByWorkOrder.get(workOrderId) ?? [];
    subtaskIds.push(subtask.subtask_id);
    subtaskIdsByWorkOrder.set(workOrderId, subtaskIds);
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
  task: TaskView;
  canReadWorkOrders: boolean;
}) {
  const localize = useLocalize();
  const workOrderRelationships = getWorkOrderRelationships(task);
  const unresolvedWorkOrderSubtaskIds = task.subtasks
    .filter((subtask) => taskWorkOrderId(subtask) === 0)
    .map((subtask) => `#${subtask.subtask_id}`);
  const invalidWorkOrderSubtasks = task.subtasks.filter((subtask) => {
    const workOrderId = taskWorkOrderId(subtask);
    return workOrderId !== null && workOrderId !== 0 && !isValidWorkOrderId(workOrderId);
  });
  return (
    <article className="text-text-primary min-w-0 space-y-5">
      <header className="space-y-1">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold break-words">
              {task.name ||
                localize('com_ui_leaf_work_task_id', {
                  id: String(task.task_id),
                })}
            </h1>
            <p className="text-text-secondary mt-1 text-sm">
              {localize('com_ui_leaf_work_task_id', {
                id: String(task.task_id),
              })}
            </p>
          </div>
        </div>
      </header>
      <TaskOverview task={task} canReadWorkOrders={canReadWorkOrders} />
      <details className="border-border-medium rounded-lg border p-4">
        <summary className="cursor-pointer font-medium">
          {localize('com_ui_leaf_tasks_full_source')}
        </summary>
        <div className="space-y-4 pt-3">
          <section aria-label={localize('com_ui_leaf_tasks_capture_information')}>
            <h2 className="mb-2 font-medium">
              {localize('com_ui_leaf_tasks_capture_information')}
            </h2>
            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {'capture_id' in task ? (
                <>
                  <div className="border-border-light rounded-md border p-3">
                    <dt className="text-text-secondary text-xs font-medium">
                      {localize('com_ui_leaf_tasks_source')}
                    </dt>
                    <dd className="mt-1 text-sm break-words">
                      {localize('com_ui_leaf_work_source', {
                        tool: task.source_tool,
                        time: task.source_read_at
                          ? formatDisplayDateTime(new Date(task.source_read_at))
                          : localize('com_ui_unknown'),
                      })}
                    </dd>
                  </div>
                  <div className="border-border-light rounded-md border p-3">
                    <dt className="text-text-secondary text-xs font-medium">
                      {localize('com_ui_leaf_tasks_captured_at_label')}
                    </dt>
                    <dd className="mt-1 text-sm">
                      {formatDisplayDateTime(new Date(task.captured_at))}
                    </dd>
                  </div>
                  <div className="border-border-light rounded-md border p-3">
                    <dt className="text-text-secondary text-xs font-medium">
                      {localize('com_ui_leaf_tasks_capture_completeness')}
                    </dt>
                    <dd className="mt-1 text-sm">
                      {localize(
                        task.completeness === 'legacy_incomplete_source'
                          ? 'com_ui_leaf_work_legacy'
                          : 'com_ui_leaf_tasks_bounded_capture',
                      )}
                    </dd>
                  </div>
                  {task.payload_integrity && (
                    <div className="border-border-light rounded-md border p-3">
                      <dt className="text-text-secondary text-xs font-medium">
                        {localize('com_ui_leaf_tasks_payload_integrity')}
                      </dt>
                      <dd className="mt-1 text-sm">
                        {localize(
                          task.payload_integrity === 'verified'
                            ? 'com_ui_leaf_work_payload_integrity_verified'
                            : 'com_ui_leaf_work_payload_integrity_unverified_legacy',
                        )}
                      </dd>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="border-border-light rounded-md border p-3">
                    <dt className="text-text-secondary text-xs font-medium">
                      {localize('com_ui_leaf_tasks_source')}
                    </dt>
                    <dd className="mt-1 text-sm">
                      {localize('com_ui_leaf_group_snapshot_source', {
                        time: task.source_read_at
                          ? formatDisplayDateTime(new Date(task.source_read_at))
                          : localize('com_ui_unknown'),
                      })}
                    </dd>
                  </div>
                  <div className="border-border-light rounded-md border p-3">
                    <dt className="text-text-secondary text-xs font-medium">
                      {localize('com_ui_leaf_tasks_capture_completeness')}
                    </dt>
                    <dd className="mt-1 text-sm">
                      {localize(
                        task.source_completeness === 'complete'
                          ? 'com_ui_leaf_group_work_coverage_complete'
                          : 'com_ui_leaf_group_work_coverage_unverified',
                      )}
                    </dd>
                  </div>
                </>
              )}
            </dl>
          </section>
          <section aria-label={localize('com_ui_leaf_tasks_task_payload')}>
            <h2 className="mb-2 font-medium">{localize('com_ui_leaf_tasks_task_payload')}</h2>
            <SourceFields fields={task.task_payload} canReadWorkOrders={canReadWorkOrders} />
          </section>
          {'source_payload' in task && (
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
          )}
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
                    workOrderId: String(taskWorkOrderId(subtask)),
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
        {task.subtasks.map((subtask) => {
          const action = displayText(subtask.payload.action);
          const status = displayText(subtask.payload.status);
          const priority = displayText(subtask.payload.priority);
          const approval = displayText(subtask.payload.approval);
          const extraFields = additionalFields(subtask.payload, [
            'action',
            'status',
            'priority',
            'approval',
          ]);
          return (
            <section
              key={subtask.subtask_id}
              className="border-border-medium space-y-3 rounded-lg border p-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-3">
                <div className="min-w-0">
                  <h3 className="font-semibold">
                    {localize('com_ui_leaf_work_subtask_id', {
                      id: String(subtask.subtask_id),
                    })}
                  </h3>
                  {action && (
                    <p className="text-text-secondary mt-1 text-sm break-words whitespace-pre-wrap">
                      {action}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {[status, priority, approval].filter(Boolean).map((value, index) => (
                    <span
                      key={`${value}-${index}`}
                      className="bg-surface-secondary rounded-full border px-2.5 py-1 text-xs"
                    >
                      {value}
                    </span>
                  ))}
                </div>
              </div>
              {Object.keys(extraFields).length > 0 && (
                <details className="border-border-light rounded-md border px-3 py-2">
                  <summary className="text-text-secondary cursor-pointer text-sm font-medium">
                    {localize('com_ui_leaf_tasks_more_source_fields')}
                  </summary>
                  <div className="pt-3">
                    <SourceFields fields={extraFields} canReadWorkOrders={canReadWorkOrders} />
                  </div>
                </details>
              )}
              {canReadWorkOrders && isValidWorkOrderId(taskWorkOrderId(subtask)) && (
                <p className="text-text-secondary mt-2 text-sm">
                  <WorkOrderReferenceLink
                    task={task}
                    workOrderId={taskWorkOrderId(subtask) as number}
                  />
                </p>
              )}
            </section>
          );
        })}
      </section>
    </article>
  );
}
