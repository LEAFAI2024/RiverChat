import type { WorkSqlRow } from './system-sync';

export interface WorkSqlReference {
  kind: 'task' | 'subtask' | 'work_order';
  groupId: string;
  id: number;
  taskId?: number;
  sourceId: string;
  label: string;
}

/** Only explicit reference columns that resolve to the authorized snapshot are selectable. */
export function selectableWorkSqlReferences(
  resultRows: object[],
  snapshot: WorkSqlRow[],
  groupId: string,
): WorkSqlReference[] {
  const tasks = new Map<number, WorkSqlRow>();
  const orders = new Map<number, WorkSqlRow>();
  const subtasks = new Map<string, { taskId: number; label: string; workOrderId?: number }>();
  const ambiguousSubtasks = new Set<string>();
  const counts = new Map<string, number>();
  for (const item of snapshot) {
    if (item.groupId !== groupId) continue;
    const key = `${item.source}:${item.id}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const item of snapshot) {
    if (item.groupId !== groupId || counts.get(`${item.source}:${item.id}`) !== 1) continue;
    if (item.source === 'tasks') {
      tasks.set(item.id, item);
      let payload: { ai_subtasks?: unknown };
      try {
        payload = JSON.parse(item.sourceJson) as { ai_subtasks?: unknown };
      } catch {
        tasks.delete(item.id);
        continue;
      }
      if (!payload || typeof payload !== 'object') {
        tasks.delete(item.id);
        continue;
      }
      if (!Array.isArray(payload.ai_subtasks)) continue;
      for (const value of payload.ai_subtasks) {
        if (value === null || typeof value !== 'object' || Array.isArray(value)) continue;
        const row = value as Record<string, unknown>;
        if (
          Number.isSafeInteger(row.ai_subtasks_id) &&
          Number(row.ai_subtasks_id) > 0 &&
          row.ai_tasks_id === item.id
        ) {
          const key = `${item.id}:${Number(row.ai_subtasks_id)}`;
          if (ambiguousSubtasks.has(key)) continue;
          if (subtasks.has(key)) {
            subtasks.delete(key);
            ambiguousSubtasks.add(key);
            continue;
          }
          subtasks.set(key, {
            taskId: item.id,
            workOrderId:
              Number.isSafeInteger(row.id_work_order) && Number(row.id_work_order) > 0
                ? Number(row.id_work_order)
                : undefined,
            label:
              typeof row.action === 'string' && row.action.trim()
                ? row.action.trim().slice(0, 200)
                : `Subtask #${row.ai_subtasks_id}`,
          });
        }
      }
    } else orders.set(item.id, item);
  }
  const references: WorkSqlReference[] = [];
  const relatedOrders: WorkSqlReference[] = [];
  const seen = new Set<string>();
  for (const value of resultRows) {
    const row = value as Record<string, unknown>;
    const kind = row.leaf_ref_kind;
    const id = row.leaf_ref_id;
    if (!Number.isSafeInteger(id) || Number(id) < 1) continue;
    let reference: WorkSqlReference | undefined;
    if (kind === 'task') {
      const task = tasks.get(Number(id));
      if (task)
        reference = {
          kind,
          groupId,
          id: Number(id),
          sourceId: `system:task:${id}`,
          label: task.title.slice(0, 200),
        };
    } else if (kind === 'work_order') {
      const order = orders.get(Number(id));
      if (order)
        reference = {
          kind,
          groupId,
          id: Number(id),
          sourceId: `system:work_order:${id}`,
          label: order.title.slice(0, 200),
        };
    } else if (kind === 'subtask') {
      const taskId = row.leaf_ref_task_id;
      if (!Number.isSafeInteger(taskId) || Number(taskId) < 1) continue;
      const subtask = subtasks.get(`${Number(taskId)}:${Number(id)}`);
      if (subtask && row.leaf_ref_task_id === subtask.taskId)
        reference = {
          kind,
          groupId,
          id: Number(id),
          taskId: subtask.taskId,
          sourceId: `system:subtask:${subtask.taskId}:${id}`,
          label: subtask.label,
        };
    }
    if (reference && !seen.has(reference.sourceId)) {
      references.push(reference);
      seen.add(reference.sourceId);
    }
    if (reference?.kind !== 'subtask') continue;
    const linked = subtasks.get(`${reference.taskId}:${reference.id}`);
    const linkedId = row.work_order_id;
    if (!linked?.workOrderId || linkedId !== linked.workOrderId) continue;
    const order = orders.get(linked.workOrderId);
    if (!order) continue;
    let payload: { item?: { id_work_order?: unknown; ai_subtasks_id?: unknown } };
    try {
      payload = JSON.parse(order.sourceJson) as typeof payload;
    } catch {
      continue;
    }
    if (payload?.item?.id_work_order !== order.id || payload.item.ai_subtasks_id !== reference.id)
      continue;
    const sourceId = `system:work_order:${order.id}`;
    relatedOrders.push({
      kind: 'work_order',
      groupId,
      id: order.id,
      sourceId,
      label: order.title.slice(0, 200),
    });
  }
  for (const order of relatedOrders) {
    if (references.length >= 100) break;
    if (seen.has(order.sourceId)) continue;
    references.push(order);
    seen.add(order.sourceId);
  }
  return references;
}
