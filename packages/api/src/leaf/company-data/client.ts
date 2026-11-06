import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import type {
  CompanyFormDefinition,
  CompanyFormCatalogEntry,
  CompanyFormKind,
  CompanyFormSnapshot,
  CompanyFormSubmission,
} from './types';
import { FoundationError } from '../foundation/types';

const responseLimit = 8 * 1024 * 1024;
const formLimit = 500;
const submissionLimit = 200;
const groupIdSchema = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine((value) => Number.isSafeInteger(Number(value)));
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
const objectSchema = z.record(z.string(), z.unknown());

function sourceGroupId(value: unknown): string | undefined {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 1) return undefined;
    return String(value);
  }
  return typeof value === 'string' && groupIdSchema.safeParse(value).success ? value : undefined;
}

function visibleToGroup(form: Record<string, unknown>, groupId: string): boolean {
  if (sourceGroupId(form.group_id) === groupId) return true;
  return (
    Array.isArray(form.shared_with_groups) &&
    form.shared_with_groups.some((sharedGroupId) => sourceGroupId(sharedGroupId) === groupId)
  );
}

function sourceId(value: unknown): string | undefined {
  if (typeof value === 'number')
    return Number.isSafeInteger(value) && value > 0 ? String(value) : undefined;
  return typeof value === 'string' && value.length > 0 && value.trim() === value
    ? value
    : undefined;
}

function requiredText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function formTitle(form: Record<string, unknown>): string | undefined {
  for (const key of ['title', 'form_title', 'form_name', 'name', 'label']) {
    const value = requiredText(form[key]);
    if (value) return value;
  }
  return undefined;
}

function submissionCount(value: unknown): number | undefined {
  if (typeof value === 'number')
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : undefined;
  }
  return undefined;
}

function parseRows(result: z.infer<typeof rpcEnvelope>['result']): Record<string, unknown>[] {
  if (!result || result.isError || result.content.length === 0)
    throw new FoundationError('WIKI_FORM_RESPONSE_INVALID');
  const output: Record<string, unknown>[] = [];
  for (const content of result.content) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(content.text) as unknown;
    } catch {
      throw new FoundationError('WIKI_FORM_RESPONSE_INVALID');
    }
    const values = Array.isArray(parsed) ? parsed : [parsed];
    for (const value of values) {
      const row = objectSchema.safeParse(value);
      if (!row.success) throw new FoundationError('WIKI_FORM_RESPONSE_INVALID');
      output.push(row.data);
    }
  }
  return output;
}

function kindForTitle(title: string): CompanyFormKind | undefined {
  const normalized = title.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  if (normalized === 'business operating hours form') return 'business_operating_hours';
  if (normalized === 'vendor staff registration form') return 'vendor_registration';
  return undefined;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function serialize(value: unknown): string {
  try {
    const json = JSON.stringify(value);
    if (json === undefined || Buffer.byteLength(json, 'utf8') > 1024 * 1024)
      throw new Error('invalid payload size');
    return json;
  } catch {
    throw new FoundationError('WIKI_FORM_RESPONSE_INVALID');
  }
}

/** Read-only, Group-scoped mirror of Wiki form templates and approved company submissions. */
export class LeafCompanyFormClient {
  private readonly endpoint: URL;

  constructor(
    endpoint: string,
    private readonly token: () => string | undefined,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    try {
      this.endpoint = new URL(endpoint);
    } catch {
      throw new FoundationError('INVALID_WIKI_ENDPOINT');
    }
    if (
      this.endpoint.protocol !== 'https:' ||
      this.endpoint.pathname !== '/api/ai/sop/mcp' ||
      this.endpoint.username ||
      this.endpoint.password ||
      this.endpoint.search ||
      this.endpoint.hash
    )
      throw new FoundationError('INVALID_WIKI_ENDPOINT');
  }

  private async call(
    name: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>[]> {
    const token = this.token();
    if (!token?.trim()) throw new FoundationError('WIKI_MCP_TOKEN_NOT_CONFIGURED');
    const id = randomUUID();
    let response: Response;
    try {
      response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          token,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      });
    } catch {
      throw new FoundationError('WIKI_FORM_SOURCE_UNAVAILABLE');
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      throw new FoundationError(
        response.status === 401 ? 'WIKI_MCP_AUTH_FAILED' : 'WIKI_FORM_SOURCE_UNAVAILABLE',
      );
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > responseLimit) {
          await reader.cancel();
          throw new FoundationError('WIKI_FORM_RESPONSE_TOO_LARGE');
        }
        chunks.push(part.value);
      }
    } catch (error) {
      if (error instanceof FoundationError) throw error;
      throw new FoundationError('WIKI_FORM_SOURCE_UNAVAILABLE');
    } finally {
      reader.releaseLock();
    }
    let envelope: unknown;
    try {
      envelope = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
      );
    } catch {
      throw new FoundationError('WIKI_FORM_RESPONSE_INVALID');
    }
    const parsed = rpcEnvelope.safeParse(envelope);
    if (!parsed.success || parsed.data.id !== id || parsed.data.error)
      throw new FoundationError('WIKI_FORM_RESPONSE_INVALID');
    return parseRows(parsed.data.result);
  }

  async readGroup(groupId: string): Promise<CompanyFormSnapshot> {
    if (!groupIdSchema.safeParse(groupId).success) throw new FoundationError('INVALID_WIKI_GROUP');
    const observedAt = new Date().toISOString();
    const listedForms = await this.call('sop_smartio_list_forms', {
      group_id: groupId,
      with_counts: true,
      limit: formLimit,
    });
    if (
      listedForms.length >= formLimit ||
      !listedForms.every(
        (form) =>
          visibleToGroup(form, groupId) &&
          sourceId(form.thread_id) !== undefined &&
          sourceId(form.form_id) !== undefined,
      )
    )
      throw new FoundationError('WIKI_FORM_INVENTORY_INCOMPLETE');

    const catalog: CompanyFormCatalogEntry[] = [];
    const targetForms: CompanyFormDefinition[] = [];
    for (const listed of listedForms) {
      const title = formTitle(listed);
      const threadId = sourceId(listed.thread_id);
      const formId = sourceId(listed.form_id);
      const count = submissionCount(listed.submission_count);
      if (!title || !threadId || !formId || count === undefined)
        throw new FoundationError('WIKI_FORM_INVENTORY_INCOMPLETE');
      const kind = title ? kindForTitle(title) : undefined;
      const detail = await this.call('sop_smartio_get_form', {
        thread_id: threadId,
        form_id: formId,
      });
      if (
        detail.length !== 1 ||
        sourceId(detail[0].thread_id) !== threadId ||
        sourceId(detail[0].form_id) !== formId
      )
        throw new FoundationError('WIKI_FORM_SCOPE_NOT_VERIFIED');
      const schemaJson = serialize(detail[0]);
      catalog.push({
        groupId,
        threadId,
        formId,
        title,
        submissionCount: count,
        schemaJson,
        sourceReadAt: observedAt,
      });
      if (!kind) continue;
      targetForms.push({
        groupId,
        threadId,
        formId,
        title,
        kind,
        submissionCount: count,
        schemaJson,
        sourceReadAt: observedAt,
      });
    }
    if (
      new Set(catalog.map((form) => `${form.threadId}\u0000${form.formId}`)).size !== catalog.length
    )
      throw new FoundationError('WIKI_FORM_SCOPE_NOT_VERIFIED');

    const submissions: CompanyFormSubmission[] = [];
    let complete = true;
    for (const form of targetForms) {
      if (form.submissionCount > submissionLimit) {
        complete = false;
        continue;
      }
      const rows = await this.call('sop_smartio_list_submissions', {
        group_id: groupId,
        thread_id: form.threadId,
        form_id: form.formId,
        include_data: true,
        limit: submissionLimit,
      });
      if (rows.length !== form.submissionCount || rows.length >= submissionLimit) complete = false;
      const seenIds = new Set<string>();
      for (const row of rows) {
        const submissionId = sourceId(row.submission_id ?? row.id);
        const submittedAt = requiredText(row.submitted_at);
        const data = objectSchema.safeParse(row.data);
        if (
          sourceGroupId(row.group_id) !== groupId ||
          sourceId(row.thread_id) !== form.threadId ||
          sourceId(row.form_id) !== form.formId ||
          !submissionId ||
          !submittedAt ||
          !Number.isFinite(Date.parse(submittedAt)) ||
          !data.success ||
          seenIds.has(submissionId)
        )
          throw new FoundationError('WIKI_FORM_SCOPE_NOT_VERIFIED');
        seenIds.add(submissionId);
        const source = stringOrNull(row.source);
        const platform = stringOrNull(row.platform);
        const isPreview = [source, platform].some(
          (value) => value?.normalize('NFKC').trim().toLowerCase() === 'form-preview',
        );
        submissions.push({
          groupId,
          threadId: form.threadId,
          formId: form.formId,
          submissionId,
          title: form.title,
          kind: form.kind,
          submittedAt,
          source,
          platform,
          recordStatus: isPreview ? 'preview' : 'submitted',
          dataJson: serialize(data.data),
          sourceReadAt: observedAt,
        });
      }
    }
    return {
      groupId,
      catalog,
      forms: targetForms,
      submissions,
      sourceCompleteness: complete ? 'complete' : 'not_established',
      observedAt,
    };
  }
}
