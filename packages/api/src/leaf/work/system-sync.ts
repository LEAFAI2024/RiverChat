import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { LeafWorkOrderMcpReader, parseSystemAssignees } from './work-order-mcp-reader';
import { FoundationError } from '../foundation/types';
import { isWorkCalendarDate } from './dates';
import { LeafWorkClient } from './client';

const groupIdSchema = z
  .string()
  .regex(/^[1-9][0-9]*$/)
  .refine((id) => Number.isSafeInteger(Number(id)));
const maxItems = 10_000;
const syncIntervalMs = 12 * 60 * 60 * 1000;
const retryIntervalMs = 5 * 60 * 1000;

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function sourceDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const parsed =
    /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|([+-])(\d{2}):(\d{2}))?)?$/.exec(
      value,
    );
  if (!parsed || !isWorkCalendarDate(parsed[1])) return null;
  if (
    parsed[2] !== undefined &&
    (Number(parsed[2]) > 23 || Number(parsed[3]) > 59 || Number(parsed[4]) > 59)
  )
    return null;
  if (
    parsed[6] !== undefined &&
    (Number(parsed[6]) > 14 ||
      Number(parsed[7]) > 59 ||
      (Number(parsed[6]) === 14 && Number(parsed[7]) !== 0))
  )
    return null;
  return parsed[1];
}

export interface SystemWorkSummary {
  scope: 'authorized_group_system_captures';
  sourceCompleteness: 'complete' | 'not_established';
  fromDate: string;
  throughDate: string;
  lastCompletedAt: string | null;
  tasks: {
    captured: number;
    createdInWindow: number;
    missingOrInvalidEntryDate: number;
  };
  workOrders: {
    captured: number;
    createdInWindow: number;
    missingOrInvalidEntryDate: number;
  };
}

export interface SystemWorkSyncStatus {
  lastAttemptStatus: 'running' | 'completed' | 'partial' | 'failed' | null;
  lastAttemptAt: string | null;
  lastCompletedAt: string | null;
}

export interface WorkSqlRow {
  source: 'tasks' | 'work_orders';
  id: number;
  groupId: string;
  entryDate: string | null;
  title: string;
  status: string;
  sourceReadAt: string;
  sourceJson: string;
  assignees?: { assignmentId: number; userId: number; name: string }[] | null;
  subtasksNormalized?: boolean;
  subtasks?: {
    id: number;
    taskId: number;
    workOrderId: number | null;
    groupId: string;
    status: string | null;
    sourceJson: string;
  }[];
}

/** Service-owned PMS ingestion. No user/session identity is synthesized or persisted here. */
export class LeafSystemWorkSync {
  private stopping = false;

  constructor(
    private readonly pool: Pool,
    private readonly tenantId: string,
    private readonly client: LeafWorkClient,
    private readonly orders: LeafWorkOrderMcpReader,
  ) {
    if (!tenantId.trim()) throw new FoundationError('INVALID_WORK_REQUEST');
  }

  stop(): void {
    this.stopping = true;
  }

  private assertRunning(): void {
    if (this.stopping) throw new FoundationError('SYSTEM_SYNC_STOPPED');
  }

  async bootstrap(): Promise<void> {
    await this.pool.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.work_system_tasks (
      tenant_id text NOT NULL, group_id text NOT NULL, task_id bigint NOT NULL,
      name text NOT NULL, status text NOT NULL, house_id bigint,
      entry_date date, source_json text NOT NULL, source_hash text NOT NULL,
      source_read_at timestamptz NOT NULL,
      active boolean NOT NULL DEFAULT true, last_seen_run uuid,
      subtasks_normalized boolean NOT NULL DEFAULT false,
      PRIMARY KEY (tenant_id,group_id,task_id)
    )`);
    await this.pool.query(`ALTER TABLE leaf_foundation.work_system_tasks
      ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS last_seen_run uuid,
      ADD COLUMN IF NOT EXISTS subtasks_normalized boolean NOT NULL DEFAULT false`);
    await this.pool.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.work_system_subtasks (
      tenant_id text NOT NULL, group_id text NOT NULL, task_id bigint NOT NULL,
      subtask_id bigint NOT NULL, work_order_id bigint, status text,
      source_json text NOT NULL, source_hash text NOT NULL,
      PRIMARY KEY (tenant_id,group_id,subtask_id),
      FOREIGN KEY (tenant_id,group_id,task_id)
        REFERENCES leaf_foundation.work_system_tasks(tenant_id,group_id,task_id) ON DELETE CASCADE
    )`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS work_system_subtasks_task_lookup
      ON leaf_foundation.work_system_subtasks (tenant_id,group_id,task_id,subtask_id)`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS work_system_subtasks_order_v2_lookup
      ON leaf_foundation.work_system_subtasks (tenant_id,group_id,work_order_id,task_id,subtask_id)
      WHERE work_order_id IS NOT NULL`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS work_system_tasks_date_lookup
      ON leaf_foundation.work_system_tasks (tenant_id,group_id,entry_date)`);
    await this.pool.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.work_system_orders (
      tenant_id text NOT NULL, group_id text NOT NULL, work_order_id bigint NOT NULL,
      title text NOT NULL, status text NOT NULL, entry_date date,
      source_json text NOT NULL, source_hash text NOT NULL,
      assignees_source_json text, assignees_source_hash text,
      source_read_at timestamptz NOT NULL,
      active boolean NOT NULL DEFAULT true, last_seen_run uuid,
      PRIMARY KEY (tenant_id,group_id,work_order_id)
    )`);
    await this.pool.query(`ALTER TABLE leaf_foundation.work_system_orders
      ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS last_seen_run uuid,
      ADD COLUMN IF NOT EXISTS assignees_source_json text,
      ADD COLUMN IF NOT EXISTS assignees_source_hash text`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS work_system_orders_date_lookup
      ON leaf_foundation.work_system_orders (tenant_id,group_id,entry_date)`);
    await this.pool.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.work_system_sync_runs (
      run_id uuid PRIMARY KEY, tenant_id text NOT NULL, group_id text NOT NULL,
      status text NOT NULL CHECK (status IN ('running','completed','partial','failed')),
      task_total integer, task_captured integer NOT NULL DEFAULT 0,
      task_failed integer NOT NULL DEFAULT 0, order_total integer,
      order_captured integer NOT NULL DEFAULT 0, order_failed integer NOT NULL DEFAULT 0,
      error_code text, started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      finished_at timestamptz
    )`);
    await this.pool.query(`CREATE INDEX IF NOT EXISTS work_system_sync_runs_due_lookup
      ON leaf_foundation.work_system_sync_runs (tenant_id,group_id,started_at DESC)`);
    await this.pool.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.work_system_sync_failures (
      run_id uuid NOT NULL REFERENCES leaf_foundation.work_system_sync_runs(run_id),
      record_kind text NOT NULL CHECK (record_kind IN ('task','work_order')),
      source_id bigint NOT NULL, error_code text NOT NULL,
      PRIMARY KEY (run_id,record_kind,source_id)
    )`);
  }

  /** Discover Groups from the authoritative, non-revoked membership cache, not from a user's session. */
  async dueGroups(): Promise<string[]> {
    const result = await this.pool.query<{ group_id: string }>(
      `SELECT group_id FROM (
         SELECT m.group_id,
           (SELECT MAX(r.started_at) FROM leaf_foundation.work_system_sync_runs r
            WHERE r.tenant_id=m.tenant_id AND r.group_id=m.group_id) AS latest_started_at
         FROM leaf_foundation.memberships m
         WHERE m.tenant_id=$1 AND m.revoked_at IS NULL
           AND m.group_id ~ '^[1-9][0-9]*$'
           AND NOT EXISTS (
             SELECT 1 FROM leaf_foundation.work_system_sync_runs r
             WHERE r.tenant_id=m.tenant_id AND r.group_id=m.group_id
               AND r.started_at>clock_timestamp()-($2::bigint * interval '1 millisecond')
           )
           AND NOT EXISTS (
             SELECT 1 FROM leaf_foundation.work_system_sync_runs r
             WHERE r.tenant_id=m.tenant_id AND r.group_id=m.group_id
               AND r.status='completed'
               AND r.finished_at>clock_timestamp()-($3::bigint * interval '1 millisecond')
           )
         GROUP BY m.tenant_id,m.group_id
       ) due_groups
       ORDER BY latest_started_at NULLS FIRST, group_id
       LIMIT 10`,
      [this.tenantId, retryIntervalMs, syncIntervalMs],
    );
    return result.rows.map((row) => row.group_id);
  }

  async syncDueGroups(): Promise<void> {
    let failed = false;
    for (const groupId of await this.dueGroups()) {
      if (this.stopping) break;
      try {
        const status = await this.syncGroup(groupId);
        if (status === 'partial' || status === 'failed') failed = true;
      } catch {
        failed = true;
      }
    }
    if (failed) throw new FoundationError('LEAF_SYSTEM_WORK_SYNC_FAILED');
  }

  private async recordFailure(
    runId: string,
    kind: 'task' | 'work_order',
    id: number,
    error: unknown,
  ): Promise<void> {
    const code = error instanceof FoundationError ? error.code : 'SOURCE_VALIDATION_FAILED';
    await this.pool.query(
      `INSERT INTO leaf_foundation.work_system_sync_failures
       (run_id,record_kind,source_id,error_code) VALUES ($1,$2,$3,$4)`,
      [runId, kind, id, code],
    );
  }

  async syncGroup(groupId: string): Promise<'completed' | 'partial' | 'failed' | 'skipped'> {
    if (!groupIdSchema.safeParse(groupId).success) throw new FoundationError('INVALID_WORK_ID');
    if (this.stopping) return 'skipped';
    const lock = await this.pool.connect();
    const lockKey = `${this.tenantId}:${groupId}`;
    let acquired = false;
    try {
      const result = await lock.query<{ locked: boolean }>(
        `SELECT pg_try_advisory_lock(hashtext('leaf.work.system.sync'),hashtext($1)) AS locked`,
        [lockKey],
      );
      acquired = result.rows[0]?.locked === true;
      if (!acquired) return 'skipped';
      this.assertRunning();
      const authorized = await lock.query(
        `SELECT 1 FROM leaf_foundation.memberships
         WHERE tenant_id=$1 AND group_id=$2 AND revoked_at IS NULL LIMIT 1`,
        [this.tenantId, groupId],
      );
      if (authorized.rowCount !== 1) throw new FoundationError('GROUP_NOT_AUTHORIZED');
      await this.pool.query(
        `UPDATE leaf_foundation.work_system_sync_runs
         SET status='failed',error_code='SYNC_RUN_ABANDONED',finished_at=clock_timestamp()
         WHERE tenant_id=$1 AND group_id=$2 AND status='running'`,
        [this.tenantId, groupId],
      );
      const runId = randomUUID();
      await this.pool.query(
        `INSERT INTO leaf_foundation.work_system_sync_runs(run_id,tenant_id,group_id,status)
         VALUES ($1,$2,$3,'running')`,
        [runId, this.tenantId, groupId],
      );
      let taskTotal: number | null = null;
      let orderTotal: number | null = null;
      let taskCaptured = 0;
      let taskFailed = 0;
      let orderCaptured = 0;
      let orderFailed = 0;
      let errorCode: string | null = null;
      try {
        const taskIds = await this.discover((cursor) => this.client.listTaskIds(groupId, cursor));
        taskTotal = taskIds.length;
        for (const taskId of taskIds) {
          this.assertRunning();
          try {
            const source = await this.client.getTask(groupId, taskId);
            const task = z
              .object({
                ai_tasks_id: z.number().int().positive(),
                id_group: z.number().int().positive(),
                name: z.string(),
                status: z.string(),
                id_house: z.number().int().nullable().optional(),
                entry_date: z.string().nullable().optional(),
              })
              .passthrough()
              .parse(source.task);
            const subtasks = z
              .array(
                z
                  .object({
                    ai_subtasks_id: z.number().int().positive(),
                    ai_tasks_id: z.number().int().positive(),
                    id_work_order: z.number().int().nonnegative().safe().nullable().optional(),
                    status: z.string().nullable().optional(),
                  })
                  .passthrough(),
              )
              .parse(source.subtasks);
            const envelope = z
              .object({
                ai_tasks: z.unknown(),
                ai_subtasks: z.unknown(),
                assigned_admin: z.unknown(),
              })
              .passthrough()
              .safeParse(source.sourcePayload);
            if (
              task.ai_tasks_id !== taskId ||
              String(task.id_group) !== groupId ||
              subtasks.some((item) => item.ai_tasks_id !== taskId) ||
              new Set(subtasks.map((item) => item.ai_subtasks_id)).size !== subtasks.length ||
              source.subtasksComplete !== true ||
              !envelope.success ||
              !isDeepStrictEqual(envelope.data.ai_tasks, source.task) ||
              !isDeepStrictEqual(envelope.data.ai_subtasks, source.subtasks)
            )
              throw new FoundationError('WORK_SOURCE_MISMATCH');
            const payload = JSON.stringify(source.sourcePayload);
            if (!payload) throw new FoundationError('INVALID_WORK_SOURCE');
            await lock.query('BEGIN');
            try {
              await lock.query(
              `INSERT INTO leaf_foundation.work_system_tasks
               (tenant_id,group_id,task_id,name,status,house_id,entry_date,source_json,source_hash,source_read_at,active,last_seen_run,subtasks_normalized)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true,$11,true)
               ON CONFLICT (tenant_id,group_id,task_id) DO UPDATE SET
                 name=EXCLUDED.name,status=EXCLUDED.status,house_id=EXCLUDED.house_id,
                 entry_date=EXCLUDED.entry_date,source_json=EXCLUDED.source_json,
                 source_hash=EXCLUDED.source_hash,source_read_at=EXCLUDED.source_read_at,
                 active=true,last_seen_run=EXCLUDED.last_seen_run,
                 subtasks_normalized=true`,
                [
                  this.tenantId,
                  groupId,
                  taskId,
                  task.name,
                  task.status,
                  task.id_house ?? null,
                  sourceDate(task.entry_date),
                  payload,
                  digest(payload),
                  source.sourceReadAt,
                  runId,
                ],
              );
              await lock.query(
                `DELETE FROM leaf_foundation.work_system_subtasks
                 WHERE tenant_id=$1 AND group_id=$2 AND task_id=$3`,
                [this.tenantId, groupId, taskId],
              );
              const normalizedSubtasks = subtasks.map((subtask) => {
                const subtaskPayload = JSON.stringify(subtask);
                if (!subtaskPayload) throw new FoundationError('INVALID_WORK_SOURCE');
                if (
                  subtask.id_work_order != null &&
                  (!Number.isSafeInteger(subtask.id_work_order) || subtask.id_work_order < 0)
                )
                  throw new FoundationError('WORK_SOURCE_MISMATCH');
                if (subtask.status != null && typeof subtask.status !== 'string')
                  throw new FoundationError('WORK_SOURCE_MISMATCH');
                return {
                  ai_subtasks_id: subtask.ai_subtasks_id,
                  id_work_order:
                    subtask.id_work_order && subtask.id_work_order > 0
                      ? subtask.id_work_order
                      : null,
                  status: subtask.status ?? null,
                  source_json: subtaskPayload,
                  source_hash: digest(subtaskPayload),
                };
              });
              await lock.query(
                `INSERT INTO leaf_foundation.work_system_subtasks
                 (tenant_id,group_id,task_id,subtask_id,work_order_id,status,source_json,source_hash)
                 SELECT $1,$2,$3,child.ai_subtasks_id,child.id_work_order,child.status,
                   child.source_json,child.source_hash
                 FROM jsonb_to_recordset($4::jsonb) AS child(
                   ai_subtasks_id bigint,id_work_order bigint,status text,
                   source_json text,source_hash text)`,
                [this.tenantId, groupId, taskId, JSON.stringify(normalizedSubtasks)],
              );
              await lock.query('COMMIT');
            } catch (error) {
              await lock.query('ROLLBACK');
              throw error;
            }
            taskCaptured += 1;
          } catch (error) {
            taskFailed += 1;
            if (error instanceof FoundationError && error.code === 'WORK_SOURCE_MISMATCH')
              await lock.query(
                `UPDATE leaf_foundation.work_system_tasks
                 SET active=false,subtasks_normalized=false
                 WHERE tenant_id=$1 AND group_id=$2 AND task_id=$3`,
                [this.tenantId, groupId, taskId],
              );
            await this.recordFailure(runId, 'task', taskId, error);
          }
        }
        const orderIds = await this.discover((cursor) => this.orders.listIds(groupId, cursor));
        orderTotal = orderIds.length;
        for (const orderId of orderIds) {
          this.assertRunning();
          try {
            const source = await this.orders.readExactForSystem(groupId, orderId);
            if (
              source.requestedGroupId !== groupId ||
              source.requestedWorkOrderId !== String(orderId) ||
              String(source.sourceGroupId) !== groupId ||
              String(source.sourceWorkOrderId) !== String(orderId) ||
              source.sourceTool !== 'get_work_orders' ||
              typeof source.sourcePayload !== 'string'
            )
              throw new FoundationError('WORK_SOURCE_MISMATCH');
            const payload = source.sourcePayload;
            const detail = z
              .object({
                item: z
                  .object({
                    id_group: z.number().int().positive(),
                    id_work_order: z.number().int().positive(),
                    title: z.string(),
                    status: z.string(),
                    content: z.string().nullable(),
                    entry_date: z.string(),
                  })
                  .passthrough(),
              })
              .passthrough()
              .parse(JSON.parse(payload));
            if (String(detail.item.id_group) !== groupId || detail.item.id_work_order !== orderId)
              throw new FoundationError('WORK_SOURCE_MISMATCH');
            const assignees = await this.orders.readAssigneesForSystem(groupId, orderId);
            const assigneesPayload = assignees.sourcePayload;
            if (!assigneesPayload || !Array.isArray(assignees.assignees))
              throw new FoundationError('INVALID_WORK_RESPONSE');
            await this.pool.query(
              `INSERT INTO leaf_foundation.work_system_orders
               (tenant_id,group_id,work_order_id,title,status,entry_date,source_json,source_hash,
                source_read_at,assignees_source_json,assignees_source_hash,active,last_seen_run)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true,$12)
               ON CONFLICT (tenant_id,group_id,work_order_id) DO UPDATE SET
                 title=EXCLUDED.title,status=EXCLUDED.status,entry_date=EXCLUDED.entry_date,
                 source_json=EXCLUDED.source_json,source_hash=EXCLUDED.source_hash,
                 source_read_at=EXCLUDED.source_read_at,
                 assignees_source_json=EXCLUDED.assignees_source_json,
                 assignees_source_hash=EXCLUDED.assignees_source_hash,
                 active=true,last_seen_run=EXCLUDED.last_seen_run`,
              [
                this.tenantId,
                groupId,
                orderId,
                detail.item.title,
                detail.item.status,
                sourceDate(detail.item.entry_date),
                payload,
                digest(payload),
                source.sourceReadAt,
                assigneesPayload,
                digest(assigneesPayload),
                runId,
              ],
            );
            orderCaptured += 1;
          } catch (error) {
            orderFailed += 1;
            if (error instanceof FoundationError && error.code === 'WORK_SOURCE_MISMATCH')
              await this.pool.query(
                `UPDATE leaf_foundation.work_system_orders SET active=false
                 WHERE tenant_id=$1 AND group_id=$2 AND work_order_id=$3`,
                [this.tenantId, groupId, orderId],
              );
            await this.recordFailure(runId, 'work_order', orderId, error);
          }
        }
        if (taskFailed === 0 && orderFailed === 0) {
          this.assertRunning();
          await this.pool.query(
            `UPDATE leaf_foundation.work_system_tasks SET active=false
             WHERE tenant_id=$1 AND group_id=$2 AND active=true
               AND last_seen_run IS DISTINCT FROM $3::uuid`,
            [this.tenantId, groupId, runId],
          );
          await this.pool.query(
            `UPDATE leaf_foundation.work_system_orders SET active=false
             WHERE tenant_id=$1 AND group_id=$2 AND active=true
               AND last_seen_run IS DISTINCT FROM $3::uuid`,
            [this.tenantId, groupId, runId],
          );
        }
      } catch (error) {
        errorCode = error instanceof FoundationError ? error.code : 'SYSTEM_SYNC_FAILED';
      }
      let status: 'completed' | 'partial' | 'failed' = 'completed';
      if (errorCode || (taskCaptured === 0 && orderCaptured === 0 && taskFailed + orderFailed > 0))
        status = 'failed';
      else if (taskFailed + orderFailed > 0) status = 'partial';
      await this.pool.query(
        `UPDATE leaf_foundation.work_system_sync_runs SET status=$2,task_total=$3,
         task_captured=$4,task_failed=$5,order_total=$6,order_captured=$7,order_failed=$8,
         error_code=$9,finished_at=clock_timestamp() WHERE run_id=$1`,
        [
          runId,
          status,
          taskTotal,
          taskCaptured,
          taskFailed,
          orderTotal,
          orderCaptured,
          orderFailed,
          errorCode,
        ],
      );
      return status;
    } finally {
      try {
        if (acquired)
          await lock.query(
            `SELECT pg_advisory_unlock(hashtext('leaf.work.system.sync'),hashtext($1))`,
            [lockKey],
          );
      } finally {
        lock.release();
      }
    }
  }

  private async discover(
    read: (cursor: string | null) => Promise<{
      ids: number[];
      nextCursor: string | null;
      hasMore: boolean;
      total: number;
      snapshotAt: string;
    }>,
  ): Promise<number[]> {
    const ids = new Set<number>();
    const cursors = new Set<string>();
    let cursor: string | null = null;
    let total: number | null = null;
    let snapshot: string | null = null;
    while (true) {
      this.assertRunning();
      const page = await read(cursor);
      if (
        page.total > maxItems ||
        (total !== null && total !== page.total) ||
        (snapshot !== null && snapshot !== page.snapshotAt) ||
        page.ids.some((id) => ids.has(id)) ||
        ids.size + page.ids.length > page.total
      )
        throw new FoundationError('SOURCE_TOTAL_CHANGED');
      total = page.total;
      snapshot = page.snapshotAt;
      for (const id of page.ids) ids.add(id);
      if (!page.hasMore) {
        if (ids.size !== total) throw new FoundationError('SOURCE_TOTAL_CHANGED');
        return [...ids];
      }
      if (!page.nextCursor || cursors.has(page.nextCursor))
        throw new FoundationError('SOURCE_PAGE_FAILED');
      cursors.add(page.nextCursor);
      cursor = page.nextCursor;
    }
  }

  private async checkedRecord(
    groupId: string,
    kind: 'task' | 'work_order',
    id: number,
    db: Pool | PoolClient = this.pool,
    stored?: { source_json: string; source_hash: string; source_read_at: Date },
  ): Promise<{ payload: Record<string, unknown>; readAt: string } | null> {
    if (!groupIdSchema.safeParse(groupId).success || !Number.isSafeInteger(id) || id < 1)
      throw new FoundationError('INVALID_WORK_ID');
    const table = kind === 'task' ? 'work_system_tasks' : 'work_system_orders';
    const column = kind === 'task' ? 'task_id' : 'work_order_id';
    const result = stored
      ? { rows: [stored] }
      : await db.query<{
          source_json: string;
          source_hash: string;
          source_read_at: Date;
        }>(
          `SELECT source_json,source_hash,source_read_at
           FROM leaf_foundation.${table} WHERE tenant_id=$1 AND group_id=$2 AND ${column}=$3
             AND active=true`,
          [this.tenantId, groupId, id],
        );
    const row = result.rows[0];
    if (!row) return null;
    if (digest(row.source_json) !== row.source_hash)
      throw new FoundationError('STORED_WORK_PAYLOAD_HASH_MISMATCH');
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.source_json);
    } catch {
      throw new FoundationError('INVALID_STORED_WORK_PAYLOAD');
    }
    const payload = z.record(z.string(), z.unknown()).safeParse(parsed);
    if (!payload.success) throw new FoundationError('INVALID_STORED_WORK_PAYLOAD');
    const source = kind === 'task' ? payload.data.ai_tasks : payload.data.item;
    const ids = z
      .object({
        id_group: z.number().int().positive().safe(),
        ai_tasks_id: z.number().int().positive().safe().optional(),
        id_work_order: z.number().int().positive().safe().optional(),
      })
      .safeParse(source);
    if (
      !ids.success ||
      String(ids.data.id_group) !== groupId ||
      (kind === 'task' ? ids.data.ai_tasks_id : ids.data.id_work_order) !== id
    )
      throw new FoundationError('STORED_WORK_REFERENCE_IDENTITY_MISMATCH');
    return { payload: payload.data, readAt: row.source_read_at.toISOString() };
  }

  async getTaskForTenant(
    tenantId: string,
    groupId: string,
    taskId: number,
    db: Pool | PoolClient = this.pool,
  ): Promise<object | null> {
    if (tenantId !== this.tenantId) throw new FoundationError('WORK_SCOPE_CHANGED');
    return this.getTask(groupId, taskId, db);
  }

  async getTask(
    groupId: string,
    taskId: number,
    db: Pool | PoolClient = this.pool,
    stored?: { source_json: string; source_hash: string; source_read_at: Date },
    sourceCompleteness?: 'complete' | 'not_established',
  ): Promise<object | null> {
    const record = await this.checkedRecord(groupId, 'task', taskId, db, stored);
    if (!record) return null;
    return {
      scope: 'authorized_group_system_captures',
      sourceCompleteness: sourceCompleteness ?? (await this.completeness(groupId, db)),
      groupId,
      taskId,
      sourceReadAt: record.readAt,
      sourcePayload: record.payload,
    };
  }

  async getWorkOrder(
    groupId: string,
    workOrderId: number,
    db: Pool | PoolClient = this.pool,
  ): Promise<object | null> {
    const record = await this.checkedRecord(groupId, 'work_order', workOrderId, db);
    if (!record) return null;
    return {
      scope: 'authorized_group_system_captures',
      sourceCompleteness: await this.completeness(groupId, db),
      groupId,
      workOrderId,
      sourceReadAt: record.readAt,
      sourcePayload: record.payload,
    };
  }

  async exportForSql(
    groupId: string,
    sources: readonly ('tasks' | 'work_orders')[],
    db: Pool | PoolClient = this.pool,
    includeAssignees = false,
    exactWorkOrderId?: number,
  ): Promise<{
    rows: WorkSqlRow[];
    sourceCompleteness: 'complete' | 'not_established';
  }> {
    if (!groupIdSchema.safeParse(groupId).success || sources.length < 1 || sources.length > 2)
      throw new FoundationError('INVALID_WORK_REQUEST');
    if (
      exactWorkOrderId !== undefined &&
      (!Number.isSafeInteger(exactWorkOrderId) ||
        exactWorkOrderId < 1 ||
        sources.length !== 1 ||
        sources[0] !== 'work_orders')
    )
      throw new FoundationError('INVALID_WORK_REQUEST');
    const rows: WorkSqlRow[] = [];
    let bytes = 0;
    for (const source of new Set(sources)) {
      const isTask = source === 'tasks';
      if (!isTask && source !== 'work_orders') throw new FoundationError('INVALID_WORK_REQUEST');
      const table = isTask ? 'work_system_tasks' : 'work_system_orders';
      const idColumn = isTask ? 'task_id' : 'work_order_id';
      const titleColumn = isTask ? 'name' : 'title';
      const result = await db.query<{
        id: string;
        entry_date: string | null;
        title: string;
        status: string;
        source_read_at: Date;
        source_json: string;
        source_hash: string;
        assignees_source_json: string | null;
        assignees_source_hash: string | null;
        subtasks_normalized: boolean;
      }>(
        `SELECT ${idColumn}::text AS id,entry_date::text AS entry_date,
           ${titleColumn} AS title,status,source_read_at,source_json,source_hash${isTask ? ',subtasks_normalized' : ''}${!isTask && includeAssignees ? ',assignees_source_json,assignees_source_hash' : ''}
         FROM leaf_foundation.${table}
         WHERE tenant_id=$1 AND group_id=$2 AND active=true${exactWorkOrderId === undefined ? '' : ` AND ${idColumn}=$3`}
         ORDER BY ${idColumn} LIMIT 10001`,
        exactWorkOrderId === undefined
          ? [this.tenantId, groupId]
          : [this.tenantId, groupId, exactWorkOrderId],
      );
      if (result.rows.length > 10000) throw new FoundationError('WORK_SQL_SNAPSHOT_TOO_LARGE');
      const taskIds = isTask ? result.rows.map((row) => Number(row.id)) : [];
      const subtasksByTask = new Map<number, WorkSqlRow['subtasks']>();
      if (isTask && taskIds.length > 0) {
        const normalized = await db.query<{
          task_id: string;
          subtask_id: string;
          work_order_id: string | null;
          status: string | null;
          source_json: string;
          source_hash: string;
        }>(
          `SELECT task_id::text AS task_id,subtask_id::text AS subtask_id,
             work_order_id::text AS work_order_id,status,source_json,source_hash
           FROM leaf_foundation.work_system_subtasks
           WHERE tenant_id=$1 AND group_id=$2 AND task_id=ANY($3::bigint[])
             AND EXISTS (
               SELECT 1 FROM leaf_foundation.work_system_tasks parent
               WHERE parent.tenant_id=work_system_subtasks.tenant_id
                 AND parent.group_id=work_system_subtasks.group_id
                 AND parent.task_id=work_system_subtasks.task_id
                 AND parent.active=true AND parent.subtasks_normalized=true
             )
           ORDER BY task_id,subtask_id`,
          [this.tenantId, groupId, taskIds],
        );
        for (const child of normalized.rows) {
          const taskId = Number(child.task_id);
          const id = Number(child.subtask_id);
          const workOrderId = child.work_order_id === null ? null : Number(child.work_order_id);
          if (
            !Number.isSafeInteger(taskId) ||
            !Number.isSafeInteger(id) ||
            (workOrderId !== null && !Number.isSafeInteger(workOrderId)) ||
            digest(child.source_json) !== child.source_hash
          )
            throw new FoundationError('STORED_WORK_PAYLOAD_HASH_MISMATCH');
          let parsed: unknown;
          try {
            parsed = JSON.parse(child.source_json);
          } catch {
            throw new FoundationError('INVALID_STORED_WORK_PAYLOAD');
          }
          const record = z
            .object({
              ai_subtasks_id: z.number().int().positive().safe(),
              ai_tasks_id: z.number().int().positive().safe(),
            })
            .passthrough()
            .safeParse(parsed);
          if (
            !record.success ||
            record.data.ai_subtasks_id !== id ||
            record.data.ai_tasks_id !== taskId ||
            (((record.data.id_work_order as number | null | undefined) ?? 0) > 0) !==
              (workOrderId !== null) ||
            (workOrderId !== null && record.data.id_work_order !== workOrderId) ||
            (record.data.status ?? null) !== child.status
          )
            throw new FoundationError('STORED_WORK_REFERENCE_IDENTITY_MISMATCH');
          const items = subtasksByTask.get(taskId) ?? [];
          items.push({
            id,
            taskId,
            workOrderId,
            groupId,
            status: child.status,
            sourceJson: child.source_json,
          });
          subtasksByTask.set(taskId, items);
        }
      }
      for (const row of result.rows) {
        bytes += Buffer.byteLength(row.source_json, 'utf8');
        if (bytes > 32 * 1024 * 1024) throw new FoundationError('WORK_SQL_SNAPSHOT_TOO_LARGE');
        if (digest(row.source_json) !== row.source_hash)
          throw new FoundationError('STORED_WORK_PAYLOAD_HASH_MISMATCH');
        let parsed: unknown;
        try {
          parsed = JSON.parse(row.source_json);
        } catch {
          throw new FoundationError('INVALID_STORED_WORK_PAYLOAD');
        }
        const payload = z.record(z.string(), z.unknown()).safeParse(parsed);
        if (!payload.success) throw new FoundationError('INVALID_STORED_WORK_PAYLOAD');
        const identity = z
          .object({
            id_group: z.number().int().positive().safe(),
            ai_tasks_id: z.number().int().positive().safe().optional(),
            id_work_order: z.number().int().positive().safe().optional(),
          })
          .safeParse(isTask ? payload.data.ai_tasks : payload.data.item);
        const id = Number(row.id);
        if (
          !Number.isSafeInteger(id) ||
          !identity.success ||
          String(identity.data.id_group) !== groupId ||
          (isTask ? identity.data.ai_tasks_id : identity.data.id_work_order) !== id
        )
          throw new FoundationError('STORED_WORK_REFERENCE_IDENTITY_MISMATCH');
        const subtasksNormalized = isTask && row.subtasks_normalized === true;
        const projectedSubtasks = subtasksByTask.get(id) ?? [];
        if (isTask) {
          const sourceSubtasks = z
            .array(z.record(z.string(), z.unknown()))
            .safeParse(payload.data.ai_subtasks);
          const projectedById = new Map(
            projectedSubtasks.map((item) => [item.id, item.sourceJson]),
          );
          if (
            subtasksNormalized &&
            (!sourceSubtasks.success ||
            sourceSubtasks.data.length !== projectedSubtasks.length ||
            new Set(sourceSubtasks.data.map((item) => item.ai_subtasks_id)).size !==
              sourceSubtasks.data.length ||
            sourceSubtasks.data.some((item) => {
              const normalizedJson = projectedById.get(item.ai_subtasks_id as number);
              if (normalizedJson === undefined) return true;
              const normalizedItem = JSON.parse(normalizedJson) as Record<string, unknown>;
              return !isDeepStrictEqual(item, normalizedItem);
            }))
          )
            throw new FoundationError('INVALID_STORED_WORK');
        }
        let assignees: WorkSqlRow['assignees'] = null;
        if (!isTask && includeAssignees && row.assignees_source_json !== null) {
          bytes += Buffer.byteLength(row.assignees_source_json, 'utf8');
          if (bytes > 32 * 1024 * 1024) throw new FoundationError('WORK_SQL_SNAPSHOT_TOO_LARGE');
          if (
            !row.assignees_source_hash ||
            digest(row.assignees_source_json) !== row.assignees_source_hash
          )
            throw new FoundationError('STORED_WORK_PAYLOAD_HASH_MISMATCH');
          let assigneeSource: unknown;
          try {
            assigneeSource = JSON.parse(row.assignees_source_json);
          } catch {
            throw new FoundationError('INVALID_STORED_WORK_PAYLOAD');
          }
          assignees = parseSystemAssignees(assigneeSource, groupId, id);
        }
        rows.push({
          source,
          id,
          groupId,
          entryDate: row.entry_date,
          title: row.title,
          status: row.status,
          sourceReadAt: row.source_read_at.toISOString(),
          sourceJson: row.source_json,
          ...(isTask ? {} : { assignees }),
          ...(isTask ? { subtasksNormalized, subtasks: projectedSubtasks } : {}),
        });
      }
    }
    return { rows, sourceCompleteness: await this.completeness(groupId, db) };
  }

  async syncStatus(
    groupId: string,
    db: Pool | PoolClient = this.pool,
  ): Promise<SystemWorkSyncStatus> {
    if (!groupIdSchema.safeParse(groupId).success) throw new FoundationError('INVALID_WORK_ID');
    const result = await db.query<{
      last_attempt_status: string | null;
      last_attempt_at: Date | null;
      last_completed_at: Date | null;
    }>(
      `SELECT
         (SELECT status FROM leaf_foundation.work_system_sync_runs
          WHERE tenant_id=$1 AND group_id=$2 ORDER BY started_at DESC LIMIT 1)
            AS last_attempt_status,
         (SELECT started_at FROM leaf_foundation.work_system_sync_runs
          WHERE tenant_id=$1 AND group_id=$2 ORDER BY started_at DESC LIMIT 1)
            AS last_attempt_at,
         (SELECT MAX(finished_at) FROM leaf_foundation.work_system_sync_runs
          WHERE tenant_id=$1 AND group_id=$2 AND status='completed')
            AS last_completed_at`,
      [this.tenantId, groupId],
    );
    const row = result.rows[0];
    if (!row) throw new FoundationError('INVALID_STORED_WORK');
    const status =
      row.last_attempt_status === null
        ? null
        : z.enum(['running', 'completed', 'partial', 'failed']).safeParse(row.last_attempt_status);
    if (status !== null && !status.success) throw new FoundationError('INVALID_STORED_WORK');
    const toIso = (value: Date | null): string | null => {
      if (value === null) return null;
      if (!(value instanceof Date) || !Number.isFinite(value.getTime()))
        throw new FoundationError('INVALID_STORED_WORK');
      return value.toISOString();
    };
    return {
      lastAttemptStatus: status === null ? null : status.data,
      lastAttemptAt: toIso(row.last_attempt_at),
      lastCompletedAt: toIso(row.last_completed_at),
    };
  }

  async searchTasks(
    groupId: string,
    input: {
      query?: string;
      status?: string;
      fromDate?: string;
      throughDate?: string;
      assignment?: 'mine' | 'all';
      leafUserId: string;
      limit: number;
      offset: number;
    },
    db: Pool | PoolClient = this.pool,
  ): Promise<object> {
    if (
      !groupIdSchema.safeParse(groupId).success ||
      (input.query !== undefined && input.query.length > 200) ||
      (input.status !== undefined && input.status.length > 200) ||
      (input.fromDate !== undefined && !isWorkCalendarDate(input.fromDate)) ||
      (input.throughDate !== undefined && !isWorkCalendarDate(input.throughDate)) ||
      (input.fromDate !== undefined &&
        input.throughDate !== undefined &&
        input.fromDate > input.throughDate) ||
      (input.assignment !== undefined && !['mine', 'all'].includes(input.assignment)) ||
      !/^[1-9]\d*$/.test(input.leafUserId) ||
      !Number.isSafeInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > 25 ||
      !Number.isSafeInteger(input.offset) ||
      input.offset < 0
    )
      throw new FoundationError('INVALID_WORK_SEARCH');
    const values = [
      this.tenantId,
      groupId,
      input.query?.trim() || null,
      input.fromDate ?? null,
      input.throughDate ?? null,
      input.status?.trim() || null,
      input.assignment ?? 'mine',
      input.leafUserId,
    ];
    const where = `tenant_id=$1 AND group_id=$2 AND active=true
      AND ($3::text IS NULL OR task_id::text=$3 OR house_id::text=$3 OR
        name ILIKE '%' || $3 || '%' OR source_json ILIKE '%' || $3 || '%')
      AND ($4::date IS NULL OR entry_date >= $4::date)
      AND ($5::date IS NULL OR entry_date <= $5::date)
      AND ($6::text IS NULL OR status ILIKE '%' || $6 || '%')
      AND ($7::text='all' OR (
        (lower(status) NOT IN ('completed','closed','cancelled','canceled','resolved','wontfix')
          AND (source_json::jsonb #>> '{assigned_admin,id_user}'=$8 OR
            source_json::jsonb->>'assigned_admin'=$8)) OR EXISTS (
          SELECT 1
          FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(source_json::jsonb->'ai_subtasks')='array'
              THEN source_json::jsonb->'ai_subtasks' ELSE '[]'::jsonb END
          ) AS assigned_subtask
          CROSS JOIN LATERAL jsonb_array_elements(
            CASE WHEN jsonb_typeof(assigned_subtask->'assigned_users')='array'
              THEN assigned_subtask->'assigned_users' ELSE '[]'::jsonb END
          ) AS assigned_user
          WHERE lower(coalesce(assigned_subtask->>'status','')) NOT IN
            ('completed','closed','cancelled','canceled','resolved','wontfix')
            AND assigned_user #>> '{ai_subtasks_users,id_user}'=$8
        )
      ))`;
    const count = await db.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM leaf_foundation.work_system_tasks WHERE ${where}`,
      values,
    );
    const rows = await db.query<{
      task_id: string;
      source_json: string;
      source_hash: string;
      source_read_at: Date;
    }>(
      `SELECT task_id::text AS task_id,source_json,source_hash,source_read_at
       FROM leaf_foundation.work_system_tasks WHERE ${where}
       ORDER BY source_read_at DESC,task_id DESC LIMIT $9 OFFSET $10`,
      [...values, input.limit, input.offset],
    );
    const sourceCompleteness = await this.completeness(groupId, db);
    const tasks = [];
    for (const row of rows.rows) {
      const task = await this.getTask(groupId, Number(row.task_id), db, row, sourceCompleteness);
      if (!task) throw new FoundationError('INVALID_STORED_WORK');
      tasks.push(task);
    }
    const total = Number(count.rows[0]?.total);
    if (!Number.isSafeInteger(total) || total < 0) throw new FoundationError('INVALID_STORED_WORK');
    return {
      scope: 'authorized_group_system_captures',
      sourceCompleteness,
      tasks,
      page: {
        unit: 'tasks',
        limit: input.limit,
        offset: input.offset,
        total,
        hasMore: input.offset + tasks.length < total,
      },
    };
  }

  async tasksForWorkOrder(
    groupId: string,
    workOrderId: number,
    limit: number,
    offset: number,
    db: Pool | PoolClient = this.pool,
  ): Promise<object> {
    if (
      !groupIdSchema.safeParse(groupId).success ||
      !Number.isSafeInteger(workOrderId) ||
      workOrderId < 1 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 25 ||
      !Number.isSafeInteger(offset) ||
      offset < 0
    )
      throw new FoundationError('INVALID_WORK_SEARCH');
    const where = `tenant_id=$1 AND group_id=$2 AND active=true AND subtasks_normalized=true
      AND EXISTS (
        SELECT 1 FROM leaf_foundation.work_system_subtasks subtask
        WHERE subtask.tenant_id=work_system_tasks.tenant_id
          AND subtask.group_id=work_system_tasks.group_id
          AND subtask.task_id=work_system_tasks.task_id
          AND subtask.work_order_id=$3)`;
    const values = [this.tenantId, groupId, String(workOrderId)];
    const count = await db.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM leaf_foundation.work_system_tasks WHERE ${where}`,
      values,
    );
    const matches = await db.query<{ task_id: string }>(
      `SELECT task_id FROM leaf_foundation.work_system_tasks WHERE ${where}
       ORDER BY source_read_at DESC,task_id DESC LIMIT $4 OFFSET $5`,
      [...values, limit, offset],
    );
    const tasks = [];
    for (const match of matches.rows) {
      const task = await this.getTask(groupId, Number(match.task_id), db);
      if (!task) throw new FoundationError('INVALID_STORED_WORK');
      tasks.push(task);
    }
    const total = Number(count.rows[0]?.total);
    if (!Number.isSafeInteger(total) || total < 0) throw new FoundationError('INVALID_STORED_WORK');
    return {
      scope: 'authorized_group_system_captures',
      sourceCompleteness: await this.completeness(groupId, db),
      groupId,
      workOrderId,
      tasks,
      page: { unit: 'tasks', limit, offset, total, hasMore: offset + tasks.length < total },
    };
  }

  private async completeness(
    groupId: string,
    db: Pool | PoolClient,
  ): Promise<'complete' | 'not_established'> {
    const result = await db.query<{
      status: string;
      task_total: number | null;
      order_total: number | null;
      task_captured: number;
      order_captured: number;
      stored_tasks: string;
      stored_tasks_with_normalized_subtasks: string;
      stored_orders: string;
      stored_orders_with_assignees: string;
    }>(
      `SELECT status,task_total,order_total,task_captured,order_captured,
         (SELECT COUNT(*)::text FROM leaf_foundation.work_system_tasks
          WHERE tenant_id=$1 AND group_id=$2 AND active=true) AS stored_tasks,
         (SELECT COUNT(*)::text FROM leaf_foundation.work_system_tasks
          WHERE tenant_id=$1 AND group_id=$2 AND active=true AND subtasks_normalized=true)
            AS stored_tasks_with_normalized_subtasks,
         (SELECT COUNT(*)::text FROM leaf_foundation.work_system_orders
          WHERE tenant_id=$1 AND group_id=$2 AND active=true) AS stored_orders,
         (SELECT COUNT(*)::text FROM leaf_foundation.work_system_orders
          WHERE tenant_id=$1 AND group_id=$2 AND active=true
            AND assignees_source_json IS NOT NULL AND assignees_source_hash IS NOT NULL)
            AS stored_orders_with_assignees
       FROM leaf_foundation.work_system_sync_runs WHERE tenant_id=$1 AND group_id=$2
       ORDER BY started_at DESC LIMIT 1`,
      [this.tenantId, groupId],
    );
    const run = result.rows[0];
    return run?.status === 'completed' &&
      run.task_total === run.task_captured &&
      run.order_total === run.order_captured &&
      run.task_total === Number(run.stored_tasks) &&
      run.task_total === Number(run.stored_tasks_with_normalized_subtasks) &&
      run.order_total === Number(run.stored_orders) &&
      run.order_total === Number(run.stored_orders_with_assignees)
      ? 'complete'
      : 'not_established';
  }

  async summary(
    groupId: string,
    fromDate: string,
    throughDate: string,
    db: Pool | PoolClient = this.pool,
  ): Promise<SystemWorkSummary> {
    if (
      !groupIdSchema.safeParse(groupId).success ||
      !isWorkCalendarDate(fromDate) ||
      !isWorkCalendarDate(throughDate) ||
      fromDate > throughDate
    )
      throw new FoundationError('INVALID_WORK_SEARCH');
    const groups = await db.query<{
      kind: string;
      captured: string;
      created: string;
      undated: string;
    }>(
      `SELECT 'task' AS kind,COUNT(*)::text AS captured,
         COUNT(*) FILTER (WHERE entry_date BETWEEN $3::date AND $4::date)::text AS created,
         COUNT(*) FILTER (WHERE entry_date IS NULL)::text AS undated
       FROM leaf_foundation.work_system_tasks WHERE tenant_id=$1 AND group_id=$2 AND active=true
       UNION ALL
       SELECT 'order',COUNT(*)::text,
         COUNT(*) FILTER (WHERE entry_date BETWEEN $3::date AND $4::date)::text,
         COUNT(*) FILTER (WHERE entry_date IS NULL)::text
       FROM leaf_foundation.work_system_orders WHERE tenant_id=$1 AND group_id=$2 AND active=true`,
      [this.tenantId, groupId, fromDate, throughDate],
    );
    const latest = await db.query<{
      status: string;
      finished_at: Date | null;
      task_total: number | null;
      order_total: number | null;
      task_captured: number;
      order_captured: number;
      stored_orders_with_assignees: string;
      stored_tasks_with_normalized_subtasks: string;
    }>(
      `SELECT status,finished_at,task_total,order_total,task_captured,order_captured,
         (SELECT COUNT(*)::text FROM leaf_foundation.work_system_tasks
          WHERE tenant_id=$1 AND group_id=$2 AND active=true AND subtasks_normalized=true)
            AS stored_tasks_with_normalized_subtasks,
         (SELECT COUNT(*)::text FROM leaf_foundation.work_system_orders
          WHERE tenant_id=$1 AND group_id=$2 AND active=true
            AND assignees_source_json IS NOT NULL AND assignees_source_hash IS NOT NULL)
            AS stored_orders_with_assignees
       FROM leaf_foundation.work_system_sync_runs WHERE tenant_id=$1 AND group_id=$2
       ORDER BY started_at DESC LIMIT 1`,
      [this.tenantId, groupId],
    );
    const counts = (kind: string) => {
      const row = groups.rows.find((item) => item.kind === kind);
      if (!row) throw new FoundationError('INVALID_STORED_WORK');
      return {
        captured: Number(row.captured),
        createdInWindow: Number(row.created),
        missingOrInvalidEntryDate: Number(row.undated),
      };
    };
    const tasks = counts('task');
    const workOrders = counts('order');
    const run = latest.rows[0];
    const complete =
      run?.status === 'completed' &&
      run.task_total === tasks.captured &&
      run.order_total === workOrders.captured &&
      run.task_captured === tasks.captured &&
      run.order_captured === workOrders.captured &&
      run.task_total === Number(run.stored_tasks_with_normalized_subtasks) &&
      run.order_total === Number(run.stored_orders_with_assignees);
    return {
      scope: 'authorized_group_system_captures',
      sourceCompleteness: complete ? 'complete' : 'not_established',
      fromDate,
      throughDate,
      lastCompletedAt: complete && run.finished_at ? run.finished_at.toISOString() : null,
      tasks,
      workOrders,
    };
  }
}
