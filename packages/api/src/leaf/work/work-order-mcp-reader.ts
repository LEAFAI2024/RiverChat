import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import type { LeafWorkOrderReadPort } from './work-order-reader';
import type { AuthContext } from '../foundation/types';
import type { ExactWorkOrderCapture } from './store';
import { preflightWorkJson, validateLosslessJsonNumbers } from './payload';
import { FoundationError } from '../foundation/types';
import { maxWorkCapturePayloadBytes } from './limits';
import { maxWorkResponseBytes } from './limits';

const envelope = z.object({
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
const workOrderPageSchema = z.object({
  items: z
    .array(
      z.object({
        id_work_order: z.number().int().positive().safe(),
        id_group: z.number().int().positive().safe(),
        title: z.string().trim().min(1),
        status: z.string().trim().min(1),
        priority: z.string().trim().min(1),
        created_by_name: z.string().trim().min(1),
      }),
    )
    .max(5000),
  next_cursor: z.string().trim().min(1).max(4096).nullable(),
  has_more: z.boolean(),
  snapshot_at: z.string().trim().min(1).max(256),
  total: z.number().int().nonnegative().safe(),
});
const workOrderDetailText = z.string().refine((value) => value.trim().length > 0);
const workOrderDetailItemSchema = z
  .object({
    id_work_order: z.number().int().positive().safe(),
    id_group: z.number().int().positive().safe(),
    title: workOrderDetailText,
    status: workOrderDetailText,
    priority: workOrderDetailText,
    created_by_name: workOrderDetailText,
    content: z.string().nullable(),
    entry_date: workOrderDetailText,
    date: z.string().nullable().optional(),
    due_date: z.string().nullable().optional(),
    id_category: z
      .union([z.number().int().nonnegative().safe(), z.string().regex(/^\d+$/)])
      .optional(),
  })
  .passthrough();
const workOrderDetailSchema = z.object({ item: workOrderDetailItemSchema }).passthrough();

function hasDuplicateJsonObjectKeys(text: string): boolean {
  let index = 0;
  const skipWhitespace = () => {
    while (/\s/.test(text[index] ?? '')) index += 1;
  };
  const readString = (): string => {
    const start = index;
    index += 1;
    while (index < text.length) {
      if (text[index] === '\\') {
        index += 2;
        continue;
      }
      if (text[index] === '"') {
        index += 1;
        break;
      }
      index += 1;
    }
    return JSON.parse(text.slice(start, index)) as string;
  };
  const visitValue = (): boolean => {
    skipWhitespace();
    if (text[index] === '"') {
      readString();
      return false;
    }
    if (text[index] === '{') {
      index += 1;
      skipWhitespace();
      if (text[index] === '}') {
        index += 1;
        return false;
      }
      const keys = new Set<string>();
      while (index < text.length) {
        skipWhitespace();
        const key = readString();
        if (keys.has(key)) return true;
        keys.add(key);
        skipWhitespace();
        index += 1;
        if (visitValue()) return true;
        skipWhitespace();
        if (text[index] === ',') {
          index += 1;
          continue;
        }
        index += 1;
        return false;
      }
      return false;
    }
    if (text[index] === '[') {
      index += 1;
      skipWhitespace();
      if (text[index] === ']') {
        index += 1;
        return false;
      }
      while (index < text.length) {
        if (visitValue()) return true;
        skipWhitespace();
        if (text[index] === ',') {
          index += 1;
          continue;
        }
        index += 1;
        return false;
      }
      return false;
    }
    while (index < text.length && !/[\s,}\]]/.test(text[index] ?? '')) index += 1;
    return false;
  };
  return visitValue();
}

function positiveId(value: string): boolean {
  return /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
}

export function parseSystemAssignees(
  source: unknown,
  groupId: string,
  workOrderId: number,
): { assignmentId: number; userId: number; name: string }[] {
  const parsed = z
    .object({
      status: z.literal('success'),
      status_code: z.literal(200),
      data: z.object({
        id_work_order: z.literal(workOrderId),
        include_deleted: z.literal(false),
        assignees: z.array(
          z
            .object({
              id_feedback_assignee: z.number().int().positive().safe(),
              id_user: z.number().int().positive().safe(),
              name: z.string().trim().min(1),
              state: z.literal('active'),
              reassigned: z.union([z.literal(0), z.literal(false)]),
              // The official assignee source is keyed by exact Work Order ID and omits Group ID.
              // Keep validating the Group whenever the source supplies it; the sync caller has
              // already verified this Work Order's Group from its exact detail response.
              id_group: z.number().int().positive().safe().optional(),
            })
            .passthrough(),
        ),
      }),
    })
    .safeParse(source);
  if (!parsed.success) throw new FoundationError('INVALID_WORK_RESPONSE');
  if (
    parsed.data.data.assignees.some(
      (row) => row.id_group !== undefined && String(row.id_group) !== groupId,
    )
  )
    throw new FoundationError('WORK_SOURCE_MISMATCH');
  const ids = new Set(parsed.data.data.assignees.map((row) => row.id_feedback_assignee));
  if (ids.size !== parsed.data.data.assignees.length)
    throw new FoundationError('INVALID_WORK_RESPONSE');
  return parsed.data.data.assignees.map((row) => ({
    assignmentId: row.id_feedback_assignee,
    userId: row.id_user,
    name: row.name,
  }));
}

/** Reads and validates Work Order details and assignees from the official PMS MCP source. */
export class LeafWorkOrderMcpReader implements LeafWorkOrderReadPort {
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

  private async call(
    name: 'get_work_orders' | 'get_work_order_assignees',
    args: object,
  ): Promise<{ source: unknown; text: string }> {
    const id = randomUUID();
    let response: Response;
    try {
      response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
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
    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    } catch {
      throw new FoundationError('INVALID_WORK_ENVELOPE');
    }
    const parsed = envelope.safeParse(payload);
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
    return { source, text };
  }

  async listIds(
    groupId: string,
    cursor: string | null,
  ): Promise<{
    ids: number[];
    nextCursor: string | null;
    hasMore: boolean;
    total: number;
    snapshotAt: string;
  }> {
    if (
      !positiveId(groupId) ||
      (cursor !== null &&
        (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > 4096))
    )
      throw new FoundationError('INVALID_WORK_ID');
    const { source } = await this.call('get_work_orders', {
      id_group: Number(groupId),
      status: 'all',
      priority: 'all',
      limit: 5000,
      ...(cursor === null ? {} : { cursor }),
    });
    const parsed = workOrderPageSchema.safeParse(source);
    if (!parsed.success) throw new FoundationError('INVALID_WORK_RESPONSE');
    const page = parsed.data;
    if (page.items.some((item) => String(item.id_group) !== groupId))
      throw new FoundationError('WORK_SOURCE_MISMATCH');
    if (
      page.items.length > page.total ||
      (page.total > 0 && page.items.length === 0) ||
      (page.has_more
        ? !page.next_cursor || page.next_cursor === cursor || page.items.length === 0
        : page.next_cursor !== null) ||
      (page.total === 0 && (page.items.length !== 0 || page.has_more))
    )
      throw new FoundationError('INVALID_WORK_RESPONSE');
    const ids = page.items.map((item) => item.id_work_order);
    if (new Set(ids).size !== ids.length) throw new FoundationError('INVALID_WORK_RESPONSE');
    return {
      ids,
      nextCursor: page.next_cursor,
      hasMore: page.has_more,
      total: page.total,
      snapshotAt: page.snapshot_at,
    };
  }

  async readExact(
    _context: AuthContext,
    groupId: string,
    workOrderId: number,
  ): Promise<ExactWorkOrderCapture> {
    return this.readExactForSystem(groupId, workOrderId);
  }

  /** The official source read does not depend on an end-user session. */
  async readExactForSystem(groupId: string, workOrderId: number): Promise<ExactWorkOrderCapture> {
    if (!positiveId(groupId) || !Number.isSafeInteger(workOrderId) || workOrderId < 1)
      throw new FoundationError('INVALID_WORK_ID');
    const { source, text } = await this.call('get_work_orders', {
      id_group: Number(groupId),
      work_order_id: workOrderId,
      limit: 1,
      include_total: false,
      detail_level: 'full',
    });
    if (hasDuplicateJsonObjectKeys(text)) throw new FoundationError('INVALID_WORK_RESPONSE');
    if (
      source === null ||
      typeof source !== 'object' ||
      Array.isArray(source) ||
      Object.prototype.hasOwnProperty.call(source, 'items')
    )
      throw new FoundationError('INVALID_WORK_RESPONSE');
    const parsed = workOrderDetailSchema.safeParse(source);
    if (!parsed.success) throw new FoundationError('INVALID_WORK_RESPONSE');
    const item = parsed.data.item;
    if (item.id_group !== Number(groupId) || item.id_work_order !== workOrderId)
      throw new FoundationError('WORK_SOURCE_MISMATCH');
    if (item.id_category !== undefined && !Number.isSafeInteger(Number(item.id_category)))
      throw new FoundationError('INVALID_WORK_RESPONSE');
    return {
      requestedGroupId: groupId,
      requestedWorkOrderId: String(workOrderId),
      sourceGroupId: item.id_group,
      sourceWorkOrderId: item.id_work_order,
      sourceIdentity: `pms:${groupId}:${workOrderId}`,
      sourceTool: 'get_work_orders',
      sourcePayload: text,
      sourceReadAt: new Date(),
    };
  }

  async readAssigneesForSystem(
    groupId: string,
    workOrderId: number,
  ): Promise<{
    assignees: { assignmentId: number; userId: number; name: string }[];
    sourcePayload: string;
    sourceReadAt: Date;
  }> {
    if (!positiveId(groupId) || !Number.isSafeInteger(workOrderId) || workOrderId < 1)
      throw new FoundationError('INVALID_WORK_ID');
    const { source, text } = await this.call('get_work_order_assignees', {
      id_work_order: workOrderId,
      include_deleted: false,
    });
    return {
      assignees: parseSystemAssignees(source, groupId, workOrderId),
      sourcePayload: text,
      sourceReadAt: new Date(),
    };
  }
}
