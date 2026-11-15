import { isDeepStrictEqual } from 'node:util';
import { constants, DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';
import type {
  CompanyFormCatalogEntry,
  CompanyFormDefinition,
  CompanyFormSqlRow,
} from '../company-data/types';
import type { WorkSqlRow } from './system-sync';
import { createWorkSnapshotTableSql } from './catalog';

interface WorkSqlRequest {
  sql: string;
  sources: ('tasks' | 'work_orders' | 'company_data')[];
  rows: WorkSqlRow[];
  sourceCompleteness?: 'complete' | 'not_established';
  groupId?: string;
  companyForms?: CompanyFormDefinition[];
  companyRows?: CompanyFormSqlRow[];
  companyCatalog?: CompanyFormCatalogEntry[];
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

function isPreview(source: string | null, platform: string | null): boolean {
  return [source, platform].some(
    (value) => value?.normalize('NFKC').trim().toLowerCase() === 'form-preview',
  );
}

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
    const taskRows = request.rows.filter((row) => row.source === 'tasks');
    const taskSubtasksComplete =
      request.sourceCompleteness === 'complete' &&
      taskRows.every((row) => row.subtasksNormalized === true);
    for (const source of request.sources) {
      if (source === 'company_data') continue;
      if (source !== 'tasks' && source !== 'work_orders') throw new Error('invalid source');
      db.exec(createWorkSnapshotTableSql(source));
    }
    if (request.sources.includes('tasks'))
      db.exec(`CREATE TABLE subtasks (
        id INTEGER NOT NULL, task_id INTEGER NOT NULL, work_order_id INTEGER,
        group_id TEXT NOT NULL, status TEXT, source_json TEXT NOT NULL
      )`);
    if (request.sources.includes('work_orders') && request.assigneeReadAllowed)
      db.exec(createWorkSnapshotTableSql('work_order_assignees'));
    if (request.sources.includes('company_data')) {
      if (
        !request.groupId ||
        !/^[1-9]\d*$/.test(request.groupId) ||
        !Array.isArray(request.companyForms) ||
        !Array.isArray(request.companyRows) ||
        !Array.isArray(request.companyCatalog)
      )
        throw new Error('invalid company snapshot');
      db.exec(`CREATE TABLE application_form_definitions (
        group_id TEXT NOT NULL, thread_id TEXT NOT NULL, form_id TEXT NOT NULL,
        title TEXT NOT NULL, form_kind TEXT NOT NULL, submission_count INTEGER NOT NULL,
        source_read_at TEXT NOT NULL, schema_json TEXT NOT NULL
      )`);
      db.exec(`CREATE TABLE application_form_catalog (
        group_id TEXT NOT NULL, thread_id TEXT NOT NULL, form_id TEXT NOT NULL,
        title TEXT NOT NULL, submission_count INTEGER NOT NULL,
        source_read_at TEXT NOT NULL, schema_json TEXT NOT NULL
      )`);
      db.exec(`CREATE TABLE application_form_submissions (
        group_id TEXT NOT NULL, thread_id TEXT NOT NULL, form_id TEXT NOT NULL,
        submission_id TEXT NOT NULL, form_title TEXT NOT NULL, form_kind TEXT NOT NULL,
        submitted_at TEXT NOT NULL, source TEXT, platform TEXT,
        record_status TEXT NOT NULL, source_read_at TEXT NOT NULL, data_json TEXT NOT NULL
      )`);
      db.exec(`CREATE TABLE company_profiles (
        group_id TEXT NOT NULL, thread_id TEXT NOT NULL, form_id TEXT NOT NULL,
        submission_id TEXT NOT NULL, form_title TEXT NOT NULL,
        submitted_at TEXT NOT NULL, source TEXT, platform TEXT,
        source_read_at TEXT NOT NULL, profile_json TEXT NOT NULL
      )`);
      db.exec(`CREATE TABLE vendor_contacts (
        group_id TEXT NOT NULL, thread_id TEXT NOT NULL, form_id TEXT NOT NULL,
        submission_id TEXT NOT NULL, form_title TEXT NOT NULL,
        submitted_at TEXT NOT NULL, source TEXT, platform TEXT,
        source_read_at TEXT NOT NULL, contact_json TEXT NOT NULL
      )`);
    }
    const inserts = new Map(
      request.sources
        .filter((source) => source !== 'company_data')
        .map((source) => [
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
    const insertSubtask = request.sources.includes('tasks') && taskSubtasksComplete
      ? db.prepare(`INSERT INTO subtasks
          (id,task_id,work_order_id,group_id,status,source_json) VALUES (?,?,?,?,?,?)`)
      : null;
    if (request.sources.includes('company_data')) {
      const definitions = db.prepare(`INSERT INTO application_form_definitions
        (group_id,thread_id,form_id,title,form_kind,submission_count,source_read_at,schema_json)
        VALUES (?,?,?,?,?,?,?,?)`);
      const catalog = db.prepare(`INSERT INTO application_form_catalog
        (group_id,thread_id,form_id,title,submission_count,source_read_at,schema_json)
        VALUES (?,?,?,?,?,?,?)`);
      const submissions = db.prepare(`INSERT INTO application_form_submissions
        (group_id,thread_id,form_id,submission_id,form_title,form_kind,submitted_at,
         source,platform,record_status,source_read_at,data_json)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
      const profiles = db.prepare(`INSERT INTO company_profiles
        (group_id,thread_id,form_id,submission_id,form_title,submitted_at,source,platform,
         source_read_at,profile_json)
        VALUES (?,?,?,?,?,?,?,?,?,?)`);
      const contacts = db.prepare(`INSERT INTO vendor_contacts
        (group_id,thread_id,form_id,submission_id,form_title,submitted_at,source,platform,
         source_read_at,contact_json)
        VALUES (?,?,?,?,?,?,?,?,?,?)`);
      const formByKey = new Map<string, CompanyFormDefinition>();
      const catalogByKey = new Map<string, CompanyFormCatalogEntry>();
      for (const entry of request.companyCatalog ?? []) {
        const formKey = `${entry.threadId}\u0000${entry.formId}`;
        let schema: unknown;
        try {
          schema = JSON.parse(entry.schemaJson) as unknown;
        } catch {
          throw new Error('invalid company snapshot');
        }
        if (
          entry.groupId !== request.groupId ||
          !entry.threadId.trim() ||
          !entry.formId.trim() ||
          !entry.title.trim() ||
          !Number.isSafeInteger(entry.submissionCount) ||
          entry.submissionCount < 0 ||
          !Number.isFinite(Date.parse(entry.sourceReadAt)) ||
          schema === null ||
          typeof schema !== 'object' ||
          Array.isArray(schema) ||
          catalogByKey.has(formKey)
        )
          throw new Error('invalid company snapshot');
        catalogByKey.set(formKey, entry);
        catalog.run(
          entry.groupId,
          entry.threadId,
          entry.formId,
          entry.title,
          entry.submissionCount,
          entry.sourceReadAt,
          entry.schemaJson,
        );
      }
      for (const form of request.companyForms ?? []) {
        const formKey = `${form.threadId}\u0000${form.formId}`;
        const catalogEntry = catalogByKey.get(formKey);
        let schema: unknown;
        try {
          schema = JSON.parse(form.schemaJson) as unknown;
        } catch {
          throw new Error('invalid company snapshot');
        }
        if (
          form.groupId !== request.groupId ||
          !form.threadId.trim() ||
          !form.formId.trim() ||
          !form.title.trim() ||
          !['business_operating_hours', 'vendor_registration'].includes(form.kind) ||
          !catalogEntry ||
          catalogEntry.title !== form.title ||
          catalogEntry.submissionCount !== form.submissionCount ||
          catalogEntry.schemaJson !== form.schemaJson ||
          !Number.isSafeInteger(form.submissionCount) ||
          form.submissionCount < 0 ||
          !Number.isFinite(Date.parse(form.sourceReadAt)) ||
          schema === null ||
          typeof schema !== 'object' ||
          Array.isArray(schema) ||
          formByKey.has(formKey)
        )
          throw new Error('invalid company snapshot');
        formByKey.set(formKey, form);
        definitions.run(
          form.groupId,
          form.threadId,
          form.formId,
          form.title,
          form.kind,
          form.submissionCount,
          form.sourceReadAt,
          form.schemaJson,
        );
      }
      const submissionKeys = new Set<string>();
      for (const row of request.companyRows ?? []) {
        const formKey = `${row.threadId}\u0000${row.formId}`;
        const form = formByKey.get(formKey);
        const submissionKey = `${formKey}\u0000${row.submissionId}`;
        let data: unknown;
        try {
          data = JSON.parse(row.dataJson) as unknown;
        } catch {
          throw new Error('invalid company snapshot');
        }
        if (
          !form ||
          row.groupId !== request.groupId ||
          form.kind !== row.kind ||
          form.title !== row.title ||
          !row.submissionId.trim() ||
          !row.title.trim() ||
          !Number.isFinite(Date.parse(row.submittedAt)) ||
          !Number.isFinite(Date.parse(row.sourceReadAt)) ||
          !['submitted', 'preview'].includes(row.recordStatus) ||
          (row.source !== null && typeof row.source !== 'string') ||
          (row.platform !== null && typeof row.platform !== 'string') ||
          isPreview(row.source, row.platform) !== (row.recordStatus === 'preview') ||
          data === null ||
          typeof data !== 'object' ||
          Array.isArray(data) ||
          submissionKeys.has(submissionKey)
        )
          throw new Error('invalid company snapshot');
        submissionKeys.add(submissionKey);
        submissions.run(
          row.groupId,
          row.threadId,
          row.formId,
          row.submissionId,
          row.title,
          row.kind,
          row.submittedAt,
          row.source,
          row.platform,
          row.recordStatus,
          row.sourceReadAt,
          row.dataJson,
        );
        if (row.recordStatus === 'submitted') {
          const target = row.kind === 'business_operating_hours' ? profiles : contacts;
          target.run(
            row.groupId,
            row.threadId,
            row.formId,
            row.submissionId,
            row.title,
            row.submittedAt,
            row.source,
            row.platform,
            row.sourceReadAt,
            row.dataJson,
          );
        }
      }
    }
    for (const row of request.rows) {
      const insert = inserts.get(row.source);
      if (!insert) throw new Error('invalid snapshot');
      const payload = JSON.parse(row.sourceJson) as {
        ai_tasks?: { id_house?: number | null };
        item?: { id_house?: number | null; ai_subtasks_id?: number | null };
        ai_subtasks?: object[];
        sourcePayload?: unknown;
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
      const sqlPayload = { ...payload };
      delete sqlPayload.ai_subtasks;
      if (
        sqlPayload.sourcePayload !== null &&
        typeof sqlPayload.sourcePayload === 'object' &&
        !Array.isArray(sqlPayload.sourcePayload)
      ) {
        const sourcePayload = { ...sqlPayload.sourcePayload } as Record<string, unknown>;
        delete sourcePayload.ai_subtasks;
        sqlPayload.sourcePayload = sourcePayload;
      }
      insert.run(
        row.id,
        row.groupId,
        houseId && houseId > 0 ? houseId : null,
        subtaskId && subtaskId > 0 ? subtaskId : null,
        row.entryDate,
        row.title,
        row.status,
        row.sourceReadAt,
        JSON.stringify(sqlPayload),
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
      if (!Array.isArray(row.subtasks) || !Array.isArray(payload.ai_subtasks))
        throw new Error('invalid snapshot');
      const sourceSubtasksById = new Map<number, object>();
      for (const sourceSubtask of payload.ai_subtasks) {
        if (
          sourceSubtask === null ||
          typeof sourceSubtask !== 'object' ||
          !Number.isSafeInteger((sourceSubtask as { ai_subtasks_id?: number }).ai_subtasks_id)
        )
          throw new Error('invalid snapshot');
        const sourceSubtaskId = (sourceSubtask as { ai_subtasks_id: number }).ai_subtasks_id;
        if (sourceSubtasksById.has(sourceSubtaskId)) throw new Error('invalid snapshot');
        sourceSubtasksById.set(sourceSubtaskId, sourceSubtask);
      }
      if (
        row.subtasks.length !== payload.ai_subtasks.length ||
        row.subtasks.some((item) => {
          let normalized: unknown;
          try {
            normalized = JSON.parse(item.sourceJson) as unknown;
          } catch {
            return true;
          }
          return !isDeepStrictEqual(normalized, sourceSubtasksById.get(item.id));
        })
      )
        throw new Error('invalid snapshot');
      const ids = new Set<number>();
      for (const item of row.subtasks) {
        if (
          row.subtasksNormalized !== true ||
          item.taskId !== row.id ||
          item.groupId !== row.groupId ||
          !Number.isSafeInteger(item.id) ||
          item.id < 1 ||
          ids.has(item.id) ||
          (item.workOrderId !== null &&
            (!Number.isSafeInteger(item.workOrderId) || item.workOrderId < 1))
        )
          throw new Error('invalid snapshot');
        let subtask: Record<string, unknown>;
        try {
          subtask = JSON.parse(item.sourceJson) as Record<string, unknown>;
        } catch {
          throw new Error('invalid snapshot');
        }
        if (
          subtask.ai_subtasks_id !== item.id ||
          subtask.ai_tasks_id !== row.id ||
          (((subtask.id_work_order as number | null | undefined) ?? 0) > 0) !==
            (item.workOrderId !== null) ||
          (item.workOrderId !== null && subtask.id_work_order !== item.workOrderId)
        )
          throw new Error('invalid snapshot');
        ids.add(item.id);
        insertSubtask.run(
          item.id,
          row.id,
          item.workOrderId,
          row.groupId,
          item.status,
          item.sourceJson,
        );
      }
    }
    let deniedIncompleteSubtaskRead = false;
    const workOrderSubtaskLinks =
      taskSubtasksComplete &&
      request.sources.includes('tasks') &&
      request.sources.includes('work_orders')
        ? (() => {
            db.exec(
              'CREATE INDEX subtasks_relation_lookup ON subtasks(group_id, id, work_order_id)',
            );
            const result = db
              .prepare(
                `SELECT COUNT(*) AS referenced,
            COUNT(*) FILTER (WHERE 1 = (
              SELECT COUNT(*) FROM subtasks s
              WHERE s.group_id=w.group_id AND s.id=w.subtask_id
            ) AND EXISTS (
              SELECT 1 FROM subtasks s
              WHERE s.group_id=w.group_id AND s.id=w.subtask_id AND s.work_order_id=w.id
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
      if (
        action === constants.SQLITE_READ &&
        table === 'subtasks' &&
        request.sources.includes('tasks') &&
        !taskSubtasksComplete
      ) {
        deniedIncompleteSubtaskRead = true;
        return constants.SQLITE_DENY;
      }
      if (action === constants.SQLITE_READ)
        if (
          database == null &&
          functionName === '' &&
          (table === 'json_each' || table === 'json_tree')
        )
          return constants.SQLITE_OK;
      if (action === constants.SQLITE_READ)
        return (database === 'main' || (database == null && functionName === '')) &&
          ((table === 'tasks' && request.sources.includes('tasks')) ||
            (table === 'work_orders' && request.sources.includes('work_orders')) ||
            (table === 'subtasks' && request.sources.includes('tasks')) ||
            (table === 'work_order_assignees' &&
              request.assigneeReadAllowed &&
              request.sources.includes('work_orders')) ||
            (typeof table === 'string' &&
              [
                'application_form_catalog',
                'application_form_definitions',
                'application_form_submissions',
                'company_profiles',
                'vendor_contacts',
              ].includes(table) &&
              request.sources.includes('company_data')))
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
    const query = request.sql.trim().replace(/;$/, '');
    try {
      for (const row of db.prepare(`SELECT * FROM (${query}) LIMIT 101`).iterate()) {
        if (rows.length === 100) {
          truncated = true;
          break;
        }
        bytes += Buffer.byteLength(JSON.stringify(row), 'utf8');
        if (bytes > 512 * 1024) throw new Error('result too large');
        rows.push(row);
      }
    } catch (error) {
      if (deniedIncompleteSubtaskRead) throw new Error('incomplete subtask snapshot');
      if (error instanceof Error && error.message === 'result too large') throw error;
      throw error;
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
    else if (error instanceof Error && error.message === 'incomplete subtask snapshot')
      code = 'INCOMPLETE_SUBTASK_SNAPSHOT';
    parentPort.postMessage({
      success: false,
      code,
    });
  }
}
