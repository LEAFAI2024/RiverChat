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
  const subtasks = new Map<string, { taskId: number; label: string }>();
  for (const item of snapshot) {
    if (item.groupId !== groupId) continue;
    if (item.source === 'tasks') {
      tasks.set(item.id, item);
      const payload = JSON.parse(item.sourceJson) as { ai_subtasks?: unknown };
      if (!Array.isArray(payload.ai_subtasks)) continue;
      for (const value of payload.ai_subtasks) {
        if (value === null || typeof value !== 'object' || Array.isArray(value)) continue;
        const row = value as Record<string, unknown>;
        if (
          Number.isSafeInteger(row.ai_subtasks_id) &&
          Number(row.ai_subtasks_id) > 0 &&
          row.ai_tasks_id === item.id
        ) {
          subtasks.set(`${item.id}:${Number(row.ai_subtasks_id)}`, {
            taskId: item.id,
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
  }
  return references;
}
