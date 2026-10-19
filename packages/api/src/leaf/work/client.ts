import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { ExactTaskCapture } from './store';
import {
  maxWorkCapturePayloadBytes,
  maxWorkResponseBytes,
  maxWorkTaskDetailDurationMs,
  maxWorkTaskDetailPages,
} from './limits';
import { preflightWorkJson, validateLosslessJsonNumbers } from './payload';
import { FoundationError } from '../foundation/types';

const rpcEnvelope = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.string(),
  error: z.unknown().optional(),
  result: z
    .object({
      isError: z.boolean().optional(),
      content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
    })
    .optional(),
});
const sourceTaskId = z.union([
  z.number().int().positive().safe(),
  z
    .string()
    .regex(/^[1-9]\d*$/)
    .refine((value) => Number.isSafeInteger(Number(value)))
    .transform(Number),
]);
const taskPage = z.object({
  items: z
    .array(
      z
        .object({
          ai_tasks_id: sourceTaskId,
          id_group: z.number().int().positive().safe(),
        })
        .passthrough(),
    )
    .max(200),
  next_cursor: z.string().trim().min(1).nullable(),
  has_more: z.boolean(),
  snapshot_at: z.string().trim().min(1).max(256),
  total: z.number().int().nonnegative().safe(),
});
const taskDetail = z.object({
  ai_tasks: z
    .object({
      ai_tasks_id: z.number().int().positive().safe(),
      id_group: z.number().int().positive().safe(),
      name: z.string(),
      status: z.string(),
    })
    .passthrough(),
  assigned_admin: z.unknown(),
  subtasks: z.object({
    items: z
      .array(
        z
          .object({
            ai_subtasks_id: z.number().int().positive().safe(),
            ai_tasks_id: z.number().int().positive().safe(),
          })
          .passthrough(),
      )
      .max(200),
    next_cursor: z.string().trim().min(1).nullable(),
    has_more: z.boolean(),
    total: z.number().int().nonnegative().safe(),
  }),
});

const positiveId = (value: string): boolean =>
  /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));

export interface WorkTaskIdPage {
  ids: number[];
  nextCursor: string | null;
  hasMore: boolean;
  total: number;
  snapshotAt: string;
}

/** Group-scoped Task and complete Subtask reads from the official LEAF Module MCP. */
export class LeafWorkClient {
  private readonly endpoint: URL;

  constructor(
    endpoint: string,
    private readonly fetchImpl: (
      input: string | URL | Request,
      init?: RequestInit,
    ) => Promise<Response> = fetch,
  ) {
    try {
      this.endpoint = new URL(endpoint);
    } catch {
      throw new FoundationError('INVALID_WORK_ENDPOINT');
    }
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(this.endpoint.hostname);
    if (
      (this.endpoint.protocol !== 'https:' && !(loopback && this.endpoint.protocol === 'http:')) ||
      this.endpoint.username ||
      this.endpoint.password ||
      this.endpoint.hash ||
      this.endpoint.search ||
      this.endpoint.pathname !== '/pms/mcp/ai-tools'
    )
      throw new FoundationError('INVALID_WORK_ENDPOINT');
  }

  private async callTool(
    name: string,
    args: Record<string, unknown>,
    timeoutMs = 10_000,
  ): Promise<unknown> {
    const id = randomUUID();
    let response: Response;
    try {
      response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      });
    } catch {
      throw new FoundationError('WORK_SOURCE_TRANSPORT_FAILED');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new FoundationError('WORK_SOURCE_HTTP_FAILED');
    }
    const length = response.headers.get('content-length');
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxWorkResponseBytes)) {
      await response.body?.cancel().catch(() => undefined);
      throw new FoundationError('INVALID_WORK_ENVELOPE');
    }
    if (!response.body) throw new FoundationError('INVALID_WORK_ENVELOPE');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > maxWorkResponseBytes) {
          await reader.cancel();
          throw new FoundationError('INVALID_WORK_ENVELOPE');
        }
        chunks.push(part.value);
      }
    } catch (error) {
      if (error instanceof FoundationError) throw error;
      throw new FoundationError('WORK_SOURCE_TRANSPORT_FAILED');
    } finally {
      reader.releaseLock();
    }

    let envelope: unknown;
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
      validateLosslessJsonNumbers(text, 'INVALID_WORK_ENVELOPE');
      envelope = JSON.parse(text) as unknown;
    } catch {
      throw new FoundationError('INVALID_WORK_ENVELOPE');
    }
    const parsed = rpcEnvelope.safeParse(envelope);
    if (
      !parsed.success ||
      parsed.data.id !== id ||
      parsed.data.error ||
      !parsed.data.result ||
      parsed.data.result.isError ||
      parsed.data.result.content.length !== 1
    )
      throw new FoundationError('INVALID_WORK_ENVELOPE');

    const text = parsed.data.result.content[0].text;
    if (Buffer.byteLength(text, 'utf8') > maxWorkCapturePayloadBytes)
      throw new FoundationError('INVALID_WORK_RESPONSE');
    let source: unknown;
    try {
      validateLosslessJsonNumbers(text, 'INVALID_WORK_RESPONSE');
      source = JSON.parse(text) as unknown;
    } catch {
      throw new FoundationError('INVALID_WORK_RESPONSE');
    }
    preflightWorkJson(source, 'INVALID_WORK_RESPONSE');
    return source;
  }

  async listTaskIds(groupId: string, cursor: string | null): Promise<WorkTaskIdPage> {
    if (!positiveId(groupId) || (cursor !== null && cursor.length === 0))
      throw new FoundationError('INVALID_WORK_ID');
    const source = await this.callTool('get_ai_tasks', {
      id_group: Number(groupId),
      status: 'all',
      limit: 200,
      include_total: true,
      ...(cursor === null ? {} : { cursor }),
    });
    const parsed = taskPage.safeParse(source);
    if (!parsed.success) throw new FoundationError('INVALID_WORK_RESPONSE');
    const page = parsed.data;
    if (
      page.items.some((item) => String(item.id_group) !== groupId) ||
      page.items.length > page.total ||
      (page.total > 0 && page.items.length === 0) ||
      (page.has_more
        ? !page.next_cursor || page.next_cursor === cursor || page.items.length === 0
        : page.next_cursor !== null) ||
      (page.total === 0 && (page.items.length !== 0 || page.has_more)) ||
      new Set(page.items.map((item) => item.ai_tasks_id)).size !== page.items.length
    )
      throw new FoundationError('INVALID_WORK_RESPONSE');
    return {
      ids: page.items.map((item) => item.ai_tasks_id),
      nextCursor: page.next_cursor,
      hasMore: page.has_more,
      total: page.total,
      snapshotAt: page.snapshot_at,
    };
  }

  async getTask(groupId: string, taskId: number): Promise<ExactTaskCapture> {
    if (!positiveId(groupId) || !Number.isSafeInteger(taskId) || taskId < 1)
      throw new FoundationError('INVALID_WORK_ID');
    const startedAt = Date.now();
    const subtasks: z.infer<typeof taskDetail>['subtasks']['items'] = [];
    const cursors = new Set<string>();
    const pages: { page: number; count: number; total: number }[] = [];
    let cursor: string | null = null;
    let expectedTotal: number | null = null;
    let task: z.infer<typeof taskDetail>['ai_tasks'] | null = null;
    let assignedAdmin: unknown;

    for (let pageNumber = 0; pageNumber < maxWorkTaskDetailPages; pageNumber += 1) {
      const remainingMs = maxWorkTaskDetailDurationMs - (Date.now() - startedAt);
      if (remainingMs <= 0) throw new FoundationError('WORK_SOURCE_TIMEOUT');
      const source = await this.callTool(
        'get_ai_task_details',
        {
          id_group: Number(groupId),
          ai_tasks_id: String(taskId),
          include_subtasks: true,
          subtask_limit: 200,
          ...(cursor === null ? {} : { subtask_cursor: cursor }),
        },
        Math.min(10_000, remainingMs),
      );
      const parsed = taskDetail.safeParse(source);
      if (!parsed.success) throw new FoundationError('INVALID_WORK_RESPONSE');
      const page = parsed.data;
      if (page.ai_tasks.ai_tasks_id !== taskId || String(page.ai_tasks.id_group) !== groupId)
        throw new FoundationError('WORK_SOURCE_MISMATCH');
      if (task === null) {
        task = page.ai_tasks;
        assignedAdmin = page.assigned_admin;
      } else if (
        !isDeepStrictEqual(task, page.ai_tasks) ||
        !isDeepStrictEqual(assignedAdmin, page.assigned_admin)
      ) {
        throw new FoundationError('SOURCE_TOTAL_CHANGED');
      }
      if (expectedTotal !== null && expectedTotal !== page.subtasks.total)
        throw new FoundationError('SOURCE_TOTAL_CHANGED');
      expectedTotal = page.subtasks.total;
      if (
        page.subtasks.items.some((item) => item.ai_tasks_id !== taskId) ||
        page.subtasks.items.length > page.subtasks.total ||
        (page.subtasks.has_more
          ? !page.subtasks.next_cursor ||
            page.subtasks.next_cursor === cursor ||
            page.subtasks.items.length === 0
          : page.subtasks.next_cursor !== null)
      )
        throw new FoundationError('INVALID_WORK_RESPONSE');
      const priorIds = new Set(subtasks.map((item) => item.ai_subtasks_id));
      if (page.subtasks.items.some((item) => priorIds.has(item.ai_subtasks_id)))
        throw new FoundationError('INVALID_WORK_RESPONSE');
      subtasks.push(...page.subtasks.items);
      pages.push({
        page: pageNumber + 1,
        count: page.subtasks.items.length,
        total: page.subtasks.total,
      });
      if (!page.subtasks.has_more) {
        if (subtasks.length !== page.subtasks.total)
          throw new FoundationError('SOURCE_TOTAL_CHANGED');
        const sourcePayload = {
          ai_tasks: task,
          ai_subtasks: subtasks,
          assigned_admin: assignedAdmin,
          subtask_pages: pages,
        };
        preflightWorkJson(sourcePayload, 'INVALID_WORK_RESPONSE');
        return {
          sourcePayload,
          task,
          subtasks,
          subtasksComplete: true,
          sourceTool: 'get_ai_task_details',
          sourceReadAt: new Date(),
        };
      }
      cursor = page.subtasks.next_cursor;
      if (cursor === null || cursors.has(cursor))
        throw new FoundationError('INVALID_WORK_RESPONSE');
      cursors.add(cursor);
    }
    throw new FoundationError('SOURCE_TOTAL_CHANGED');
  }
}
