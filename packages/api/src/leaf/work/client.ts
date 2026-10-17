import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import { FoundationError } from '../foundation/types';
import type { ExactTaskCapture } from './store';
import {
  maxWorkCapturePayloadBytes,
  maxWorkPayloadProperties,
  maxWorkResponseBytes,
  maxWorkTaskDetailDurationMs,
  maxWorkTaskDetailPages,
} from './limits';
import { preflightWorkJson, validateLosslessJsonNumbers } from './payload';

const responseReadChunkBytes = 64 * 1024;

function countWorkJsonProperties(value: unknown, initialCount = 0): number {
  let propertyCount = initialCount;
  const pending = [value];
  while (pending.length > 0) {
    const current = pending.pop();
    if (Array.isArray(current)) {
      propertyCount += current.length;
      if (propertyCount > maxWorkPayloadProperties)
        throw new FoundationError('INVALID_WORK_RESPONSE');
      for (const item of current) pending.push(item);
    } else if (current !== null && typeof current === 'object') {
      const values = Object.values(current);
      propertyCount += values.length;
      if (propertyCount > maxWorkPayloadProperties)
        throw new FoundationError('INVALID_WORK_RESPONSE');
      for (const child of values) pending.push(child);
    }
  }
  return propertyCount;
}

async function cancelInvalidResponseBody(
  response: Response,
  reader?: ReadableStreamDefaultReader<Uint8Array>,
): Promise<never> {
  if (reader) {
    try {
      await reader.cancel();
    } catch {
      throw new FoundationError('INVALID_WORK_ENVELOPE');
    }
  } else if (response.body) {
    try {
      await response.body.cancel();
    } catch {
      throw new FoundationError('INVALID_WORK_ENVELOPE');
    }
  }
  throw new FoundationError('INVALID_WORK_ENVELOPE');
}

async function readBoundedEnvelopeText(response: Response): Promise<string> {
  const contentLength = response.headers.get('content-length');
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength)) return cancelInvalidResponseBody(response);
    const declaredBytes = Number(contentLength);
    if (!Number.isSafeInteger(declaredBytes)) return cancelInvalidResponseBody(response);
    if (declaredBytes > maxWorkResponseBytes) return cancelInvalidResponseBody(response);
  }

  if (!response.body) throw new FoundationError('INVALID_WORK_ENVELOPE');
  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try {
    reader = response.body.getReader();
  } catch {
    throw new FoundationError('INVALID_WORK_ENVELOPE');
  }

  const chunks: Buffer[] = [];
  let bytesRead = 0;
  let copiedBytes = 0;
  let currentChunk: Buffer | undefined;
  let currentOffset = 0;
  try {
    while (true) {
      let result: Awaited<ReturnType<typeof reader.read>>;
      try {
        result = await reader.read();
      } catch {
        throw new FoundationError('WORK_SOURCE_TRANSPORT_FAILED');
      }
      const { done, value } = result;
      if (done) break;
      if (value.byteLength === 0) continue;
      if (bytesRead + value.byteLength > maxWorkResponseBytes)
        return await cancelInvalidResponseBody(response, reader);
      bytesRead += value.byteLength;

      let sourceOffset = 0;
      while (sourceOffset < value.byteLength) {
        if (!currentChunk || currentOffset === currentChunk.length) {
          currentChunk = Buffer.allocUnsafe(
            Math.min(responseReadChunkBytes, maxWorkResponseBytes - copiedBytes),
          );
          chunks.push(currentChunk);
          currentOffset = 0;
        }
        const copiedLength = Math.min(
          currentChunk.length - currentOffset,
          value.byteLength - sourceOffset,
        );
        Buffer.from(value.buffer, value.byteOffset + sourceOffset, copiedLength).copy(
          currentChunk,
          currentOffset,
        );
        sourceOffset += copiedLength;
        currentOffset += copiedLength;
        copiedBytes += copiedLength;
      }
    }
  } catch (error) {
    if (error instanceof FoundationError) throw error;
    throw new FoundationError('INVALID_WORK_ENVELOPE');
  } finally {
    reader.releaseLock();
  }

  try {
    const body = Buffer.concat(chunks, bytesRead);
    return new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    throw new FoundationError('INVALID_WORK_ENVELOPE');
  }
}

const envelope = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.string(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
  result: z
    .object({
      isError: z.boolean().optional(),
      content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
    })
    .optional(),
});
const detail = z
  .object({
    ai_tasks: z.record(z.string(), z.unknown()),
    subtasks: z.object({
      items: z.array(z.record(z.string(), z.unknown())),
      next_cursor: z.string().max(4096).nullable(),
      has_more: z.boolean(),
      total: z.number().int().nonnegative().safe(),
    }),
  })
  .passthrough();
const taskList = z.object({
  items: z.array(
    z
      .object({
        ai_tasks_id: z.union([
          z.number().int().positive().safe(),
          z
            .string()
            .regex(/^[1-9]\d*$/)
            .refine((value) => Number.isSafeInteger(Number(value))),
        ]),
        id_group: z.number().int().positive().safe(),
      })
      .passthrough(),
  ),
  next_cursor: z.string().max(4096).nullable(),
  has_more: z.boolean(),
  total: z.number().int().nonnegative().safe(),
  snapshot_at: z.string().min(1),
});

export interface WorkTaskIdPage {
  ids: number[];
  nextCursor: string | null;
  hasMore: boolean;
  total: number;
  snapshotAt: string;
}

/** Group-scoped PMS Task discovery and exact detail, including every Subtask page. */
export class LeafWorkClient {
  private readonly endpoint: URL;
  constructor(
    endpoint: string,
    private readonly fetchImpl: (
      input: string | URL | Request,
      init?: RequestInit,
    ) => Promise<Response> = fetch,
  ) {
    this.endpoint = new URL(endpoint);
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

  private async callTool(name: string, args: object, timeoutMs = 5000): Promise<unknown> {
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
          params: {
            name,
            arguments: args,
          },
        }),
      });
    } catch {
      throw new FoundationError('WORK_SOURCE_TRANSPORT_FAILED');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new FoundationError('WORK_SOURCE_HTTP_FAILED');
    }
    let body: unknown;
    try {
      body = JSON.parse(await readBoundedEnvelopeText(response)) as unknown;
    } catch (error) {
      if (error instanceof FoundationError) throw error;
      throw new FoundationError('INVALID_WORK_ENVELOPE');
    }
    const parsed = envelope.safeParse(body);
    if (
      !parsed.success ||
      parsed.data.id !== id ||
      parsed.data.error ||
      !parsed.data.result ||
      parsed.data.result.isError ||
      parsed.data.result.content.length !== 1
    )
      throw new FoundationError('INVALID_WORK_ENVELOPE');
    const payloadText = parsed.data.result.content[0].text;
    if (Buffer.byteLength(payloadText, 'utf8') > maxWorkCapturePayloadBytes)
      throw new FoundationError('INVALID_WORK_RESPONSE');
    let payload: unknown;
    try {
      validateLosslessJsonNumbers(payloadText, 'INVALID_WORK_RESPONSE');
      payload = JSON.parse(payloadText);
    } catch {
      throw new FoundationError('INVALID_WORK_RESPONSE');
    }
    preflightWorkJson(payload, 'INVALID_WORK_RESPONSE');
    return payload;
  }

  async listTaskIds(groupId: string, cursor: string | null): Promise<WorkTaskIdPage> {
    if (
      !/^[1-9]\d*$/.test(groupId) ||
      !Number.isSafeInteger(Number(groupId)) ||
      (cursor !== null && cursor.length === 0)
    )
      throw new FoundationError('INVALID_WORK_ID');
    const payload = await this.callTool('get_ai_tasks', {
      id_group: Number(groupId),
      limit: 200,
      include_total: true,
      ...(cursor === null ? {} : { cursor }),
    });
    const page = taskList.safeParse(payload);
    if (
      !page.success ||
      page.data.items.some((item) => String(item.id_group) !== groupId) ||
      page.data.items.length > 200 ||
      (page.data.has_more && page.data.items.length === 0) ||
      page.data.items.length > page.data.total ||
      (page.data.has_more
        ? !page.data.next_cursor || page.data.next_cursor === cursor
        : page.data.next_cursor !== null)
    )
      throw new FoundationError('INVALID_WORK_RESPONSE');
    const ids = page.data.items.map((item) => Number(item.ai_tasks_id));
    if (new Set(ids).size !== ids.length) throw new FoundationError('INVALID_WORK_RESPONSE');
    return {
      ids,
      nextCursor: page.data.next_cursor,
      hasMore: page.data.has_more,
      total: page.data.total,
      snapshotAt: page.data.snapshot_at,
    };
  }

  async getTask(groupId: string, taskId: number): Promise<ExactTaskCapture> {
    if (
      !/^[1-9]\d*$/.test(groupId) ||
      !Number.isSafeInteger(Number(groupId)) ||
      !Number.isSafeInteger(taskId) ||
      taskId < 1
    )
      throw new FoundationError('INVALID_WORK_ID');
    let cursor: string | null = null;
    let sourceTask: Record<string, unknown> | null = null;
    let assignedAdmin: unknown;
    let expectedTotal: number | null = null;
    let sourcePropertyCount = 0;
    let sourceCaptureBytes = 0;
    const subtasks: Record<string, unknown>[] = [];
    const seenCursors = new Set<string>();
    const seenSubtasks = new Set<number>();
    const startedAt = performance.now();
    let pageCount = 0;
    while (true) {
      const remainingMs = maxWorkTaskDetailDurationMs - (performance.now() - startedAt);
      if (remainingMs <= 0) throw new FoundationError('WORK_SOURCE_TRANSPORT_FAILED');
      if (pageCount >= maxWorkTaskDetailPages) throw new FoundationError('INVALID_WORK_RESPONSE');
      pageCount += 1;
      const payload = await this.callTool(
        'get_ai_task_details',
        {
          id_group: Number(groupId),
          ai_tasks_id: String(taskId),
          include_subtasks: true,
          subtask_limit: 200,
          ...(cursor === null ? {} : { subtask_cursor: cursor }),
        },
        Math.min(5000, remainingMs),
      );
      if (performance.now() - startedAt >= maxWorkTaskDetailDurationMs)
        throw new FoundationError('WORK_SOURCE_TRANSPORT_FAILED');
      const page = detail.safeParse(payload);
      if (
        !page.success ||
        !Object.prototype.hasOwnProperty.call(page.data, 'assigned_admin') ||
        page.data.ai_tasks.ai_tasks_id !== taskId ||
        String(page.data.ai_tasks.id_group) !== groupId ||
        (sourceTask !== null &&
          JSON.stringify(sourceTask) !== JSON.stringify(page.data.ai_tasks)) ||
        (expectedTotal !== null && expectedTotal !== page.data.subtasks.total) ||
        page.data.subtasks.items.length > 200 ||
        (page.data.subtasks.has_more && page.data.subtasks.items.length === 0)
      )
        throw new FoundationError('INVALID_WORK_RESPONSE');
      if (sourceTask === null) {
        sourceTask = page.data.ai_tasks;
        assignedAdmin = page.data.assigned_admin;
        expectedTotal = page.data.subtasks.total;
        sourcePropertyCount = countWorkJsonProperties(sourceTask, 3);
        sourcePropertyCount = countWorkJsonProperties(assignedAdmin, sourcePropertyCount);
        // Each Subtask needs one array slot and its two required ID properties.
        if (expectedTotal > Math.floor((maxWorkPayloadProperties - sourcePropertyCount) / 3))
          throw new FoundationError('INVALID_WORK_RESPONSE');
        const emptyCapture = {
          ai_tasks: sourceTask,
          ai_subtasks: [],
          assigned_admin: assignedAdmin,
        };
        sourceCaptureBytes = Buffer.byteLength(JSON.stringify(emptyCapture), 'utf8');
        if (sourceCaptureBytes > maxWorkCapturePayloadBytes)
          throw new FoundationError('INVALID_WORK_RESPONSE');
      } else if (JSON.stringify(assignedAdmin) !== JSON.stringify(page.data.assigned_admin))
        throw new FoundationError('INVALID_WORK_RESPONSE');
      for (const item of page.data.subtasks.items) {
        const id = item.ai_subtasks_id;
        if (
          !Number.isSafeInteger(id) ||
          typeof id !== 'number' ||
          id < 1 ||
          item.ai_tasks_id !== taskId ||
          seenSubtasks.has(id)
        )
          throw new FoundationError('INVALID_WORK_RESPONSE');
        sourcePropertyCount = countWorkJsonProperties(item, sourcePropertyCount + 1);
        const serializedItem = JSON.stringify(item);
        sourceCaptureBytes +=
          Buffer.byteLength(serializedItem, 'utf8') + (subtasks.length > 0 ? 1 : 0);
        if (sourceCaptureBytes > maxWorkCapturePayloadBytes)
          throw new FoundationError('INVALID_WORK_RESPONSE');
        seenSubtasks.add(id);
        subtasks.push(item);
      }
      const next = page.data.subtasks.next_cursor;
      if (!page.data.subtasks.has_more) {
        if (next !== null || subtasks.length !== expectedTotal)
          throw new FoundationError('INVALID_WORK_RESPONSE');
        break;
      }
      if (
        !next ||
        next === cursor ||
        seenCursors.has(next) ||
        subtasks.length >= page.data.subtasks.total
      )
        throw new FoundationError('INVALID_WORK_RESPONSE');
      seenCursors.add(next);
      cursor = next;
    }
    if (!sourceTask) throw new FoundationError('INVALID_WORK_RESPONSE');
    const sourcePayload = {
      ai_tasks: sourceTask,
      ai_subtasks: subtasks,
      assigned_admin: assignedAdmin,
    };
    preflightWorkJson(sourcePayload, 'INVALID_WORK_RESPONSE');
    if (Buffer.byteLength(JSON.stringify(sourcePayload), 'utf8') > maxWorkCapturePayloadBytes)
      throw new FoundationError('INVALID_WORK_RESPONSE');
    if (performance.now() - startedAt >= maxWorkTaskDetailDurationMs)
      throw new FoundationError('WORK_SOURCE_TRANSPORT_FAILED');
    return {
      sourcePayload,
      task: sourceTask,
      subtasks,
      subtasksComplete: true,
      sourceTool: 'get_ai_task_details',
      sourceReadAt: new Date(),
    };
  }
}
