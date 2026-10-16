import { parentPort, workerData } from 'node:worker_threads';
import { constants, DatabaseSync } from 'node:sqlite';
import type { WorkSqlRow } from './system-sync';

interface WorkSqlRequest {
  sql: string;
  sources: ('tasks' | 'work_orders')[];
  rows: WorkSqlRow[];
  currentUserId: string;
  assigneeReadAllowed: boolean;
}

const allowedFunctions = new Set([
  'abs',
  'avg',
  'coalesce',
  'count',
  'date',
  'datetime',
  'ifnull',
  'instr',
  'json_array_length',
  'json_each',
  'json_extract',
  'json_tree',
  'json_type',
  'length',
  'like',
  'lower',
  'ltrim',
  'max',
  'min',
  'nullif',
  'round',
  'rtrim',
  'strftime',
  'substr',
  'sum',
  'total',
  'trim',
  'upper',
]);

export function executeLocalWorkSql(request: WorkSqlRequest): {
  rows: object[];
  truncated: boolean;
  workOrderSubtaskLinks: { referenced: number; verified: number; unmatched: number } | null;
} {
  if (
    !/^0*[1-9][0-9]*$/.test(request.currentUserId) ||
    !Number.isSafeInteger(Number(request.currentUserId))
  )
    throw new Error('invalid session identity');
  const db = new DatabaseSync(':memory:', { allowExtension: false });
  try {
    db.enableDefensive(true);
    for (const source of request.sources) {
      if (source !== 'tasks' && source !== 'work_orders') throw new Error('invalid source');
      db.exec(`CREATE TABLE ${source} (
        id INTEGER NOT NULL, group_id TEXT NOT NULL, house_id INTEGER,
        subtask_id INTEGER, entry_date TEXT,
        title TEXT NOT NULL, status TEXT NOT NULL,
        source_read_at TEXT NOT NULL, source_json TEXT NOT NULL,
        assignment_complete INTEGER
      )`);
    }
    if (request.sources.includes('tasks'))
      db.exec(`CREATE TABLE subtasks (
        id INTEGER NOT NULL, task_id INTEGER NOT NULL, work_order_id INTEGER,
        group_id TEXT NOT NULL, status TEXT, source_json TEXT NOT NULL
      )`);
    if (request.sources.includes('work_orders') && request.assigneeReadAllowed)
      db.exec(`CREATE TABLE work_order_assignees (
        work_order_id INTEGER NOT NULL, group_id TEXT NOT NULL,
        name TEXT NOT NULL, is_current_user INTEGER NOT NULL
      )`);
    const inserts = new Map(
      request.sources.map((source) => [
        source,
        db.prepare(`INSERT INTO ${source}
          (id,group_id,house_id,subtask_id,entry_date,title,status,source_read_at,source_json,assignment_complete)
          VALUES (?,?,?,?,?,?,?,?,?,?)`),
      ]),
    );
    const insertAssignee =
      request.sources.includes('work_orders') && request.assigneeReadAllowed
        ? db.prepare(`INSERT INTO work_order_assignees
          (work_order_id,group_id,name,is_current_user) VALUES (?,?,?,?)`)
        : null;
    const insertSubtask = request.sources.includes('tasks')
      ? db.prepare(`INSERT INTO subtasks
          (id,task_id,work_order_id,group_id,status,source_json) VALUES (?,?,?,?,?,?)`)
      : null;
    for (const row of request.rows) {
      const insert = inserts.get(row.source);
      if (!insert) throw new Error('invalid snapshot');
      const payload = JSON.parse(row.sourceJson) as {
        ai_tasks?: { id_house?: number | null };
        item?: { id_house?: number | null; ai_subtasks_id?: number | null };
        ai_subtasks?: object[];
      };
      const source = row.source === 'tasks' ? payload.ai_tasks : payload.item;
      const houseId = source?.id_house;
      const subtaskId = row.source === 'work_orders' ? payload.item?.ai_subtasks_id : null;
      if (
        !source ||
        (houseId != null && (!Number.isSafeInteger(houseId) || houseId < 0)) ||
        (subtaskId != null && (!Number.isSafeInteger(subtaskId) || subtaskId < 0))
      )
        throw new Error('invalid snapshot');
      insert.run(
        row.id,
        row.groupId,
        houseId && houseId > 0 ? houseId : null,
        subtaskId && subtaskId > 0 ? subtaskId : null,
        row.entryDate,
        row.title,
        row.status,
        row.sourceReadAt,
        row.sourceJson,
        row.source === 'work_orders' ? Number(Array.isArray(row.assignees)) : null,
      );
      if (row.source === 'work_orders' && insertAssignee && Array.isArray(row.assignees)) {
        const ids = new Set<number>();
        for (const assignee of row.assignees) {
          if (
            !Number.isSafeInteger(assignee.assignmentId) ||
            assignee.assignmentId < 1 ||
            !Number.isSafeInteger(assignee.userId) ||
            assignee.userId < 1 ||
            !assignee.name.trim() ||
            ids.has(assignee.assignmentId)
          )
            throw new Error('invalid snapshot');
          ids.add(assignee.assignmentId);
          insertAssignee.run(
            row.id,
            row.groupId,
            assignee.name,
            Number(assignee.userId === Number(request.currentUserId)),
          );
        }
      }
      if (row.source !== 'tasks' || !insertSubtask) continue;
      if (!Array.isArray(payload.ai_subtasks)) throw new Error('invalid snapshot');
      for (const subtask of payload.ai_subtasks) {
        const item = subtask as {
          ai_subtasks_id?: number;
          ai_tasks_id?: number;
          id_work_order?: number | null;
          status?: string | null;
        };
        if (
          !Number.isSafeInteger(item.ai_subtasks_id) ||
          item.ai_tasks_id !== row.id ||
          (item.id_work_order != null &&
            (!Number.isSafeInteger(item.id_work_order) || item.id_work_order < 0))
        )
          throw new Error('invalid snapshot');
        insertSubtask.run(
          item.ai_subtasks_id!,
          row.id,
          item.id_work_order && item.id_work_order > 0 ? item.id_work_order : null,
          row.groupId,
          item.status ?? null,
          JSON.stringify(subtask),
        );
      }
    }
    const workOrderSubtaskLinks =
      request.sources.includes('tasks') && request.sources.includes('work_orders')
        ? (() => {
            const result = db
              .prepare(
                `SELECT COUNT(*) AS referenced,
            COUNT(*) FILTER (WHERE EXISTS (
              SELECT 1 FROM subtasks s
              WHERE s.id=w.subtask_id AND s.work_order_id=w.id
            )) AS verified
            FROM work_orders w WHERE w.subtask_id IS NOT NULL`,
              )
              .get() as {
              referenced: number;
              verified: number;
            };
            return {
              ...result,
              unmatched: result.referenced - result.verified,
            };
          })()
        : null;
    db.setAuthorizer((action, table, functionName, database) => {
      if (action === constants.SQLITE_SELECT) return constants.SQLITE_OK;
      if (action === constants.SQLITE_READ)
        if (
          database == null &&
          functionName === '' &&
          (table === 'json_each' || table === 'json_tree')
        )
          return constants.SQLITE_OK;
      if (action === constants.SQLITE_READ)
        return (database === 'main' || (database == null && functionName === '')) &&
          (request.sources.includes(table as 'tasks' | 'work_orders') ||
            (table === 'subtasks' && request.sources.includes('tasks')) ||
            (table === 'work_order_assignees' &&
              request.assigneeReadAllowed &&
              request.sources.includes('work_orders')))
          ? constants.SQLITE_OK
          : constants.SQLITE_DENY;
      if (action === constants.SQLITE_FUNCTION)
        return allowedFunctions.has((functionName ?? '').toLowerCase())
          ? constants.SQLITE_OK
          : constants.SQLITE_DENY;
      return constants.SQLITE_DENY;
    });
    const rows: object[] = [];
    let bytes = 0;
    let truncated = false;
    for (const row of db.prepare(`SELECT * FROM (${request.sql}) LIMIT 101`).iterate()) {
      if (rows.length === 100) {
        truncated = true;
        break;
      }
      bytes += Buffer.byteLength(JSON.stringify(row), 'utf8');
      if (bytes > 512 * 1024) throw new Error('result too large');
      rows.push(row);
    }
    return { rows, truncated, workOrderSubtaskLinks };
  } finally {
    db.close();
  }
}

if (parentPort) {
  try {
    const result = executeLocalWorkSql(workerData as WorkSqlRequest);
    parentPort.postMessage({ success: true, ...result });
  } catch (error) {
    let code = 'INVALID_WORK_SQL';
    if (error instanceof Error && error.message === 'result too large')
      code = 'WORK_SQL_RESULT_TOO_LARGE';
    else if (error instanceof Error && error.message === 'invalid snapshot')
      code = 'INVALID_STORED_WORK_PAYLOAD';
    parentPort.postMessage({
      success: false,
      code,
    });
  }
}
