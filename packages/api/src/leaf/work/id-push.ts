import { z } from 'zod';
import { Router } from 'express';
import { isDeepStrictEqual } from 'node:util';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import type { Pool } from 'pg';
import { LeafWorkOrderMcpReader } from './work-order-mcp-reader';
import { FoundationError } from '../foundation/types';
import { LeafWorkClient } from './client';
import { sourceDate } from './system-sync';

const groupIdSchema = z
  .union([z.number().int().positive().safe(), z.string().regex(/^[1-9][0-9]*$/)])
  .transform(String)
  .refine((id) => Number.isSafeInteger(Number(id)));
const idSchema = z
  .union([z.number().int().positive().safe(), z.string().regex(/^[1-9][0-9]*$/)])
  .transform((id) => Number(id))
  .refine((id) => Number.isSafeInteger(id));
const requestSchema = z
  .object({
    id_group: groupIdSchema,
    new_task_list: z.array(idSchema).max(200).optional(),
    new_wo_list: z.array(idSchema).max(200).optional(),
  })
  .strict()
  .refine(
    (body) => (body.new_task_list?.length ?? 0) + (body.new_wo_list?.length ?? 0) > 0,
    'At least one ID is required',
  )
  .refine(
    (body) => new Set(body.new_task_list ?? []).size + new Set(body.new_wo_list ?? []).size <= 200,
    'At most 200 unique IDs are allowed per request',
  );

export type LeafWorkPushItem = {
  kind: 'task' | 'work_order';
  id: number;
  status: 'updated' | 'failed';
  errorCode?: string;
};

export type LeafWorkPushResult = {
  runId: string;
  id_group: string;
  status: 'completed' | 'partial' | 'failed';
  items: LeafWorkPushItem[];
};

const sourceErrorCode = (error: unknown): string =>
  error instanceof FoundationError ? error.code : 'SOURCE_READ_FAILED';

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Refreshes only the source IDs supplied by PMS. This does not establish Group inventory completeness. */
export class LeafWorkIdPushService {
  constructor(
    private readonly pool: Pool,
    private readonly tenantId: string,
    private readonly tasks: LeafWorkClient,
    private readonly orders: LeafWorkOrderMcpReader,
  ) {
    if (!tenantId.trim()) throw new FoundationError('INVALID_WORK_REQUEST');
  }

  async bootstrap(): Promise<void> {
    await this.pool.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.work_id_push_runs (
      run_id uuid PRIMARY KEY, tenant_id text NOT NULL, group_id text NOT NULL,
      status text NOT NULL CHECK (status IN ('running','completed','partial','failed')),
      item_total integer NOT NULL, item_updated integer NOT NULL DEFAULT 0,
      item_failed integer NOT NULL DEFAULT 0, started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      finished_at timestamptz
    )`);
    await this.pool.query(`CREATE TABLE IF NOT EXISTS leaf_foundation.work_id_push_items (
      run_id uuid NOT NULL REFERENCES leaf_foundation.work_id_push_runs(run_id),
      record_kind text NOT NULL CHECK (record_kind IN ('task','work_order')),
      source_id bigint NOT NULL, status text NOT NULL CHECK (status IN ('updated','failed')),
      error_code text, PRIMARY KEY (run_id,record_kind,source_id)
    )`);
  }

  async refresh(input: unknown): Promise<LeafWorkPushResult> {
    const parsed = requestSchema.safeParse(input);
    if (!parsed.success) throw new FoundationError('INVALID_WORK_PUSH_REQUEST');
    const { id_group: groupId } = parsed.data;
    const taskIds = [...new Set(parsed.data.new_task_list ?? [])];
    const orderIds = [...new Set(parsed.data.new_wo_list ?? [])];
    const total = taskIds.length + orderIds.length;
    const lock = await this.pool.connect();
    const lockKey = `${this.tenantId}:${groupId}`;
    let acquired = false;
    let lockReleased = false;
    let runId: string | null = null;
    let result: LeafWorkPushResult | null = null;
    let operationError: unknown;
    try {
      const lockResult = await lock.query<{ locked: boolean }>(
        `SELECT pg_try_advisory_lock(hashtext('leaf.work.system.sync'),hashtext($1)) AS locked`,
        [lockKey],
      );
      acquired = lockResult.rows[0]?.locked === true;
      if (!acquired) throw new FoundationError('WORK_SYNC_IN_PROGRESS');
      const membership = await lock.query(
        `SELECT 1 FROM leaf_foundation.memberships
         WHERE tenant_id=$1 AND group_id=$2 AND revoked_at IS NULL LIMIT 1`,
        [this.tenantId, groupId],
      );
      if (membership.rowCount !== 1) throw new FoundationError('GROUP_NOT_AUTHORIZED');

      runId = randomUUID();
      await this.pool.query(
        `INSERT INTO leaf_foundation.work_id_push_runs
         (run_id,tenant_id,group_id,status,item_total) VALUES ($1,$2,$3,'running',$4)`,
        [runId, this.tenantId, groupId, total],
      );
      const items: LeafWorkPushItem[] = [];
      for (const taskId of taskIds) {
        try {
          await this.captureTask(groupId, taskId);
          items.push({ kind: 'task', id: taskId, status: 'updated' });
        } catch (error) {
          if (!(error instanceof FoundationError)) throw error;
          items.push({
            kind: 'task',
            id: taskId,
            status: 'failed',
            errorCode: error.code,
          });
        }
      }
      for (const workOrderId of orderIds) {
        try {
          await this.captureWorkOrder(groupId, workOrderId);
          items.push({
            kind: 'work_order',
            id: workOrderId,
            status: 'updated',
          });
        } catch (error) {
          if (!(error instanceof FoundationError)) throw error;
          items.push({
            kind: 'work_order',
            id: workOrderId,
            status: 'failed',
            errorCode: error.code,
          });
        }
      }
      const updated = items.filter((item) => item.status === 'updated').length;
      const failed = total - updated;
      let status: LeafWorkPushResult['status'] = 'partial';
      if (failed === 0) status = 'completed';
      else if (updated === 0) status = 'failed';
      for (const item of items) {
        await this.pool.query(
          `INSERT INTO leaf_foundation.work_id_push_items
           (run_id,record_kind,source_id,status,error_code) VALUES ($1,$2,$3,$4,$5)`,
          [runId, item.kind, item.id, item.status, item.errorCode ?? null],
        );
      }
      await this.pool.query(
        `UPDATE leaf_foundation.work_id_push_runs
         SET status=$2,item_updated=$3,item_failed=$4,finished_at=clock_timestamp() WHERE run_id=$1`,
        [runId, status, updated, failed],
      );
      result = { runId, id_group: groupId, status, items };
    } catch (error) {
      operationError = error;
      if (runId !== null) {
        try {
          await this.pool.query(
            `UPDATE leaf_foundation.work_id_push_runs
             SET status='failed',item_failed=item_total-item_updated,finished_at=clock_timestamp() WHERE run_id=$1`,
            [runId],
          );
        } catch (ledgerError) {
          operationError = ledgerError;
        }
      }
    }

    if (acquired) {
      try {
        await lock.query(
          `SELECT pg_advisory_unlock(hashtext('leaf.work.system.sync'),hashtext($1))`,
          [lockKey],
        );
      } catch {
        lock.release(new Error('WORK_SYNC_LOCK_RELEASE_FAILED'));
        lockReleased = true;
        if (operationError === undefined) {
          operationError = new FoundationError('WORK_SYNC_LOCK_RELEASE_FAILED');
        }
      }
    }
    if (!lockReleased) lock.release();
    if (operationError !== undefined) throw operationError;
    if (result === null) throw new FoundationError('WORK_PUSH_RESULT_MISSING');
    return result;
  }

  private async captureTask(groupId: string, taskId: number): Promise<void> {
    const source = await this.tasks.getTask(groupId, taskId);
    const taskResult = z
      .object({
        ai_tasks_id: idSchema,
        id_group: idSchema,
        name: z.string(),
        status: z.string(),
        id_house: z.number().int().nullable().optional(),
        entry_date: z.string().nullable().optional(),
      })
      .passthrough()
      .safeParse(source.task);
    const subtasksResult = z
      .array(z.object({ ai_subtasks_id: idSchema, ai_tasks_id: idSchema }).passthrough())
      .safeParse(source.subtasks);
    if (!taskResult.success || !subtasksResult.success)
      throw new FoundationError('INVALID_WORK_RESPONSE');
    const task = taskResult.data;
    const subtasks = subtasksResult.data;
    const payload = JSON.stringify(source.sourcePayload);
    const envelope = z
      .object({ ai_tasks: z.unknown(), ai_subtasks: z.unknown() })
      .passthrough()
      .safeParse(source.sourcePayload);
    if (
      task.ai_tasks_id !== taskId ||
      String(task.id_group) !== groupId ||
      subtasks.some((item) => item.ai_tasks_id !== taskId) ||
      new Set(subtasks.map((item) => item.ai_subtasks_id)).size !== subtasks.length ||
      source.subtasksComplete !== true ||
      !payload ||
      !envelope.success ||
      !isDeepStrictEqual(envelope.data.ai_tasks, source.task) ||
      !isDeepStrictEqual(envelope.data.ai_subtasks, source.subtasks)
    )
      throw new FoundationError('WORK_SOURCE_MISMATCH');
    await this.pool.query(
      `INSERT INTO leaf_foundation.work_system_tasks
       (tenant_id,group_id,task_id,name,status,house_id,entry_date,source_json,source_hash,source_read_at,active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true)
       ON CONFLICT (tenant_id,group_id,task_id) DO UPDATE SET
       name=EXCLUDED.name,status=EXCLUDED.status,house_id=EXCLUDED.house_id,
       entry_date=EXCLUDED.entry_date,source_json=EXCLUDED.source_json,source_hash=EXCLUDED.source_hash,
       source_read_at=EXCLUDED.source_read_at,active=true`,
      [
        this.tenantId,
        groupId,
        taskId,
        task.name,
        task.status,
        task.id_house ?? null,
        sourceDate(task.entry_date),
        payload,
        hash(payload),
        source.sourceReadAt,
      ],
    );
  }

  private async captureWorkOrder(groupId: string, workOrderId: number): Promise<void> {
    const source = await this.orders.readExactForSystem(groupId, workOrderId);
    if (
      source.requestedGroupId !== groupId ||
      source.requestedWorkOrderId !== String(workOrderId) ||
      String(source.sourceGroupId) !== groupId ||
      String(source.sourceWorkOrderId) !== String(workOrderId) ||
      source.sourceTool !== 'get_work_orders' ||
      typeof source.sourcePayload !== 'string'
    )
      throw new FoundationError('WORK_SOURCE_MISMATCH');
    let parsedPayload: unknown;
    try {
      parsedPayload = JSON.parse(source.sourcePayload);
    } catch {
      throw new FoundationError('INVALID_WORK_RESPONSE');
    }
    const detailResult = z
      .object({
        item: z
          .object({
            id_group: idSchema,
            id_work_order: idSchema,
            title: z.string(),
            status: z.string(),
            content: z.string().nullable(),
            entry_date: z.string(),
          })
          .passthrough(),
      })
      .passthrough()
      .safeParse(parsedPayload);
    if (!detailResult.success) throw new FoundationError('INVALID_WORK_RESPONSE');
    const detail = detailResult.data;
    if (String(detail.item.id_group) !== groupId || detail.item.id_work_order !== workOrderId)
      throw new FoundationError('WORK_SOURCE_MISMATCH');
    const assignees = await this.orders.readAssigneesForSystem(groupId, workOrderId);
    if (typeof assignees.sourcePayload !== 'string' || !Array.isArray(assignees.assignees))
      throw new FoundationError('INVALID_WORK_RESPONSE');
    const payload = source.sourcePayload;
    await this.pool.query(
      `INSERT INTO leaf_foundation.work_system_orders
       (tenant_id,group_id,work_order_id,title,status,entry_date,source_json,source_hash,
        source_read_at,assignees_source_json,assignees_source_hash,active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true)
       ON CONFLICT (tenant_id,group_id,work_order_id) DO UPDATE SET
       title=EXCLUDED.title,status=EXCLUDED.status,entry_date=EXCLUDED.entry_date,
       source_json=EXCLUDED.source_json,source_hash=EXCLUDED.source_hash,source_read_at=EXCLUDED.source_read_at,
       assignees_source_json=EXCLUDED.assignees_source_json,
       assignees_source_hash=EXCLUDED.assignees_source_hash,active=true`,
      [
        this.tenantId,
        groupId,
        workOrderId,
        detail.item.title,
        detail.item.status,
        sourceDate(detail.item.entry_date),
        payload,
        hash(payload),
        source.sourceReadAt,
        assignees.sourcePayload,
        hash(assignees.sourcePayload),
      ],
    );
  }
}

export function isValidLeafWorkPushToken(
  received: string | undefined,
  expected: string | undefined,
): boolean {
  if (!received || !expected || received.length > 512 || expected.length > 512) return false;
  const left = Buffer.from(received);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function createLeafWorkIdPushRouter(options: {
  service: LeafWorkIdPushService;
  getToken: () => string | undefined;
  ready: Promise<void>;
}): ReturnType<typeof Router> {
  const router = Router();
  router.post('/', async (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');
    const auth = req.get('authorization');
    const token = auth?.startsWith('Bearer ') ? auth.slice(7) : undefined;
    if (!isValidLeafWorkPushToken(token, options.getToken())) {
      res.status(401).json({ success: false, code: 'INTEGRATION_UNAUTHORIZED' });
      return;
    }
    try {
      await options.ready;
      const result = await options.service.refresh(req.body);
      res
        .status(result.status === 'failed' ? 502 : 200)
        .json({ success: result.status === 'completed', ...result });
    } catch (error) {
      const code = sourceErrorCode(error);
      let status = 503;
      if (code === 'INVALID_WORK_PUSH_REQUEST') status = 400;
      else if (code === 'GROUP_NOT_AUTHORIZED') status = 403;
      else if (code === 'WORK_SYNC_IN_PROGRESS') status = 409;
      res.status(status).json({ success: false, code });
    }
  });
  return router;
}
