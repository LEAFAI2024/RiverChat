import { createHmac, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AuthContext } from '../foundation/types';
import { FoundationError } from '../foundation/types';
import { maxWorkResponseBytes } from './limits';
import { preflightWorkJson, validateLosslessJsonNumbers } from './payload';

const pageSize = 50;
const timeoutMs = 10_000;
const contextTtlSeconds = 45;
const taskPageSchema = z
  .object({
    items: z.array(z.record(z.string(), z.unknown())),
    total: z.number().int().nonnegative().safe(),
    limit: z.number().int().positive().safe(),
    offset: z.number().int().nonnegative().safe(),
    has_more: z.boolean(),
  })
  .passthrough();
const subtaskPageSchema = taskPageSchema;
const envelopeSchema = z.object({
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

export interface LeafTaskPage {
  items: Record<string, unknown>[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  sourceReadAt: Date;
}

export type LeafSubtaskPage = LeafTaskPage;

export interface LeafTaskQuery {
  groupId: string;
  statuses?: ('pending' | 'inprogress' | 'completed' | 'failed')[];
  dateField?: 'entry_date' | 'end_date';
  dateFrom?: string;
  dateTo?: string;
  offset: number;
}

export interface LeafSubtaskQuery {
  groupId: string;
  taskId: number;
  offset: number;
}

export interface WorkReadScope {
  groupId: string;
  snapshotVersion: string;
}

interface ReadContextClaims {
  iss: 'librechat';
  aud: 'leaf-work-read';
  tenant_id: string;
  river_user_id: string;
  leaf_user_id: string;
  group_id: string;
  permission: 'MODULE__PMS:read';
  snapshot_version: string;
  iat: number;
  exp: number;
  nonce: string;
}

function makeReadContext(
  context: AuthContext,
  scope: WorkReadScope,
  secret: string,
  now: number,
): string {
  const claims: ReadContextClaims = {
    iss: 'librechat',
    aud: 'leaf-work-read',
    tenant_id: context.tenantId,
    river_user_id: context.riverUserId,
    leaf_user_id: context.leafUserId,
    group_id: scope.groupId,
    permission: 'MODULE__PMS:read',
    snapshot_version: scope.snapshotVersion,
    iat: now,
    exp: now + contextTtlSeconds,
    nonce: randomUUID(),
  };
  const encoded = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const signature = createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${signature}`;
}

async function readMcpText(response: Response): Promise<string> {
  const contentLength = response.headers.get('content-length');
  if (
    contentLength !== null &&
    (!/^\d+$/.test(contentLength) || Number(contentLength) > maxWorkResponseBytes)
  )
    throw new FoundationError('INVALID_WORK_READ_ENVELOPE');
  if (!response.body) throw new FoundationError('INVALID_WORK_READ_ENVELOPE');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxWorkResponseBytes) {
        await reader.cancel();
        throw new FoundationError('WORK_READ_RESPONSE_TOO_LARGE');
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof FoundationError) throw error;
    throw new FoundationError('INVALID_WORK_READ_ENVELOPE');
  } finally {
    reader.releaseLock();
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw new FoundationError('INVALID_WORK_READ_ENVELOPE');
  }
}

export class LeafTaskReadClient {
  private readonly endpoint: URL;

  constructor(
    endpoint: string,
    private readonly contextSecret: string,
    private readonly fetchImpl: (
      input: string | URL | Request,
      init?: RequestInit,
    ) => Promise<Response> = fetch,
    private readonly now: () => number = () => Math.floor(Date.now() / 1000),
  ) {
    this.endpoint = new URL(endpoint);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(this.endpoint.hostname);
    if (
      Buffer.byteLength(contextSecret, 'utf8') < 32 ||
      (this.endpoint.protocol !== 'https:' && !(loopback && this.endpoint.protocol === 'http:')) ||
      this.endpoint.username ||
      this.endpoint.password ||
      this.endpoint.hash ||
      this.endpoint.search ||
      this.endpoint.pathname !== '/work-read/mcp'
    )
      throw new FoundationError('INVALID_WORK_READ_ENDPOINT');
  }

  async listTasks(
    context: AuthContext,
    scope: WorkReadScope,
    query: LeafTaskQuery,
  ): Promise<LeafTaskPage> {
    const result = await this.callTool(
      context,
      scope,
      'list_tasks',
      {
        id_group: Number(query.groupId),
        statuses: query.statuses,
        date_field: query.dateField ?? 'end_date',
        date_from: query.dateFrom,
        date_to: query.dateTo,
        sort_by: 'ai_tasks_id',
        sort_dir: 'asc',
        limit: pageSize,
        offset: query.offset,
      },
      taskPageSchema,
    );
    if (
      result.data.offset !== query.offset ||
      result.data.limit !== pageSize ||
      result.data.items.some((item) => item.id_group !== Number(query.groupId))
    )
      throw new FoundationError('WORK_READ_SCOPE_MISMATCH');
    this.assertPage(result.data);
    return { ...result.data, hasMore: result.data.has_more, sourceReadAt: result.sourceReadAt };
  }

  async listSubtasks(
    context: AuthContext,
    scope: WorkReadScope,
    query: LeafSubtaskQuery,
  ): Promise<LeafSubtaskPage> {
    const result = await this.callTool(
      context,
      scope,
      'list_subtasks',
      {
        id_group: Number(query.groupId),
        ai_tasks_id: query.taskId,
        sort_by: 'step_index',
        sort_dir: 'asc',
        limit: pageSize,
        offset: query.offset,
      },
      subtaskPageSchema,
    );
    if (
      result.data.offset !== query.offset ||
      result.data.limit !== pageSize ||
      result.data.items.some(
        (item) => item.id_group !== Number(query.groupId) || item.ai_tasks_id !== query.taskId,
      )
    )
      throw new FoundationError('WORK_READ_SCOPE_MISMATCH');
    this.assertPage(result.data);
    return { ...result.data, hasMore: result.data.has_more, sourceReadAt: result.sourceReadAt };
  }

  private assertPage(page: z.infer<typeof taskPageSchema>): void {
    if (
      page.items.length > page.limit ||
      page.offset + page.items.length > page.total ||
      (page.has_more && page.items.length !== page.limit)
    )
      throw new FoundationError('INVALID_WORK_READ_PAGE');
    if (page.has_more !== page.offset + page.items.length < page.total)
      throw new FoundationError('INVALID_WORK_READ_PAGE');
    preflightWorkJson({ items: page.items }, 'INVALID_WORK_READ_PAGE');
  }

  private async callTool<T extends z.ZodType<Record<string, unknown>>>(
    context: AuthContext,
    scope: WorkReadScope,
    name: 'list_tasks' | 'list_subtasks',
    args: Record<string, unknown>,
    schema: T,
  ): Promise<{ data: z.infer<T>; sourceReadAt: Date }> {
    if (!Number.isSafeInteger(Number(scope.groupId)) || Number(scope.groupId) < 1)
      throw new FoundationError('INVALID_WORK_ID');
    const id = randomUUID();
    let response: Response;
    try {
      response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-LEAF-Work-Context': makeReadContext(context, scope, this.contextSecret, this.now()),
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      });
    } catch {
      throw new FoundationError('WORK_READ_TRANSPORT_FAILED');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new FoundationError('WORK_READ_HTTP_FAILED');
    }
    let body: unknown;
    try {
      body = JSON.parse(await readMcpText(response)) as unknown;
    } catch (error) {
      if (error instanceof FoundationError) throw error;
      throw new FoundationError('INVALID_WORK_READ_ENVELOPE');
    }
    const envelope = envelopeSchema.safeParse(body);
    if (
      !envelope.success ||
      envelope.data.id !== id ||
      envelope.data.error ||
      !envelope.data.result ||
      envelope.data.result.isError ||
      envelope.data.result.content.length !== 1
    )
      throw new FoundationError('INVALID_WORK_READ_ENVELOPE');
    const resultText = envelope.data.result.content[0].text;
    let payload: unknown;
    try {
      validateLosslessJsonNumbers(resultText, 'INVALID_WORK_READ_RESPONSE');
      payload = JSON.parse(resultText) as unknown;
    } catch {
      throw new FoundationError('INVALID_WORK_READ_RESPONSE');
    }
    const parsed = schema.safeParse(payload);
    if (!parsed.success) throw new FoundationError('INVALID_WORK_READ_RESPONSE');
    return { data: parsed.data, sourceReadAt: new Date() };
  }
}
