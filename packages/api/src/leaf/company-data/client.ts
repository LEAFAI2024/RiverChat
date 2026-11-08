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

function isBlankGroup(value: unknown): boolean {
  return (
    value === undefined || value === null || (typeof value === 'string' && value.trim() === '')
  );
}

function matchesScopedGroup(value: unknown, groupId: string): boolean {
  return isBlankGroup(value) || sourceGroupId(value) === groupId;
}

function formOwnerGroup(value: unknown): string | null | undefined {
  return isBlankGroup(value) ? null : sourceGroupId(value);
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
  for (const key of ['label', 'title', 'form_title', 'form_name', 'name']) {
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

function sourceRows(value: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const output: Record<string, unknown>[] = [];
  for (const item of value) {
    const row = objectSchema.safeParse(item);
    if (!row.success) return undefined;
    output.push(row.data);
  }
  return output;
}

function validEnvelope(row: Record<string, unknown>, groupId: string): boolean {
  return row.ok === true && row.status === 200 && sourceGroupId(row.group_id) === groupId;
}

function visibleToGroup(form: Record<string, unknown>, groupId: string): boolean {
  if (sourceGroupId(form.group_id) === groupId) return true;
  if (!Array.isArray(form.shared_with_groups)) return false;
  return form.shared_with_groups.some((value) => {
    if (typeof value === 'string' || typeof value === 'number')
      return sourceGroupId(value) === groupId;
    const sharedGroup = objectSchema.safeParse(value);
    return sharedGroup.success && sourceGroupId(sharedGroup.data.id) === groupId;
  });
}

function kindForTitle(title: string): CompanyFormKind | undefined {
  const normalized = title.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  if (
    normalized === 'business operating hours form' ||
    normalized === 'company profile & operating details'
  )
    return 'business_operating_hours';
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
    private readonly canReadSourceRoles: (roleIds: string[]) => boolean = () => false,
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
    const listResponse = await this.call('sop_smartio_list_forms', {
      group_id: groupId,
      with_counts: true,
      limit: formLimit,
    });
    if (listResponse.length !== 1 || !validEnvelope(listResponse[0], groupId))
      throw new FoundationError('WIKI_FORM_INVENTORY_INCOMPLETE');
    const listEnvelope = listResponse[0];
    const listedForms = sourceRows(listEnvelope.forms);
    const listedCount = submissionCount(listEnvelope.count);
    if (
      !listedForms ||
      listedCount === undefined ||
      listedCount !== listedForms.length ||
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
      const formGroupId = formOwnerGroup(listed.group_id);
      const count = submissionCount(listed.submission_count);
      if (!title || !threadId || !formId || formGroupId === undefined || count === undefined)
        throw new FoundationError('WIKI_FORM_INVENTORY_INCOMPLETE');
      const kind = title ? kindForTitle(title) : undefined;
      // Wiki role IDs have no verified RiverChat mapping; deny by default. An empty
      // source list is not treated as public without a documented contract either.
      if (kind) {
        if (!Array.isArray(listed.visible_to_roles))
          throw new FoundationError('WIKI_FORM_ROLE_ACCESS_UNVERIFIED');
        const sourceRoleValues = listed.visible_to_roles.map(sourceId);
        if (sourceRoleValues.some((roleId) => roleId === undefined))
          throw new FoundationError('WIKI_FORM_ROLE_ACCESS_UNVERIFIED');
        const sourceRoleIds = sourceRoleValues.filter(
          (roleId): roleId is string => roleId !== undefined,
        );
        if (!this.canReadSourceRoles(sourceRoleIds))
          throw new FoundationError('WIKI_FORM_ROLE_ACCESS_UNVERIFIED');
      }
      const detailResponse = await this.call('sop_smartio_get_form', {
        thread_id: threadId,
        form_id: formId,
      });
      const detailRow = detailResponse.length === 1 ? detailResponse[0] : undefined;
      if (
        !detailRow ||
        detailRow.ok !== true ||
        detailRow.status !== 200 ||
        sourceId(detailRow.thread_id) !== threadId ||
        sourceId(detailRow.form_id) !== formId ||
        (detailRow.group_id !== undefined && formOwnerGroup(detailRow.group_id) !== formGroupId)
      )
        throw new FoundationError('WIKI_FORM_SCOPE_NOT_VERIFIED');
      const schemaJson = serialize(detailRow);
      catalog.push({
        groupId,
        formGroupId,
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
        formGroupId,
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
      const submissionResponse = await this.call('sop_smartio_list_submissions', {
        group_id: groupId,
        thread_id: form.threadId,
        form_id: form.formId,
        include_data: true,
        limit: submissionLimit,
      });
      if (
        submissionResponse.length !== 1 ||
        submissionResponse[0].ok !== true ||
        submissionResponse[0].status !== 200 ||
        (submissionResponse[0].group_id !== undefined &&
          !matchesScopedGroup(submissionResponse[0].group_id, groupId))
      )
        throw new FoundationError('WIKI_FORM_SCOPE_NOT_VERIFIED');
      const submissionEnvelope = submissionResponse[0];
      const rows = sourceRows(submissionEnvelope.submissions);
      const returnedCount = submissionCount(submissionEnvelope.count);
      const filters = objectSchema.safeParse(submissionEnvelope.filters);
      if (
        !rows ||
        returnedCount === undefined ||
        returnedCount !== rows.length ||
        !filters.success ||
        sourceGroupId(filters.data.group_id) !== groupId
      )
        throw new FoundationError('WIKI_FORM_SCOPE_NOT_VERIFIED');
      if (rows.length !== form.submissionCount || rows.length >= submissionLimit) complete = false;
      const seenIds = new Set<string>();
      for (const row of rows) {
        const submissionId = sourceId(row.id) ?? sourceId(row.submission_id);
        const submittedAt = requiredText(row.submitted_at);
        const data = objectSchema.safeParse(row.data);
        if (
          sourceGroupId(row.group_id) !== groupId ||
          (row.form_group_id !== undefined &&
            formOwnerGroup(row.form_group_id) !== form.formGroupId) ||
          (row.thread_id !== undefined && sourceId(row.thread_id) !== form.threadId) ||
          (row.form_id !== undefined && sourceId(row.form_id) !== form.formId) ||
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
        const sourceStatus = requiredText(row.status)?.normalize('NFKC').trim().toLowerCase();
        const archivedAt =
          row.archived_at === null || row.archived_at === undefined
            ? null
            : requiredText(row.archived_at);
        const isPreview = [source, platform].some(
          (value) => value?.normalize('NFKC').trim().toLowerCase() === 'form-preview',
        );
        if (
          (row.archived_at !== null && row.archived_at !== undefined && !archivedAt) ||
          (archivedAt !== null &&
            archivedAt !== undefined &&
            !Number.isFinite(Date.parse(archivedAt))) ||
          (sourceStatus === 'active' && archivedAt !== null)
        )
          throw new FoundationError('WIKI_FORM_SCOPE_NOT_VERIFIED');
        let recordStatus: CompanyFormSubmission['recordStatus'];
        if (sourceStatus === 'archived') recordStatus = 'archived';
        else if (isPreview) recordStatus = 'preview';
        else if (sourceStatus === 'active') recordStatus = 'submitted';
        else {
          recordStatus = 'unverified';
          complete = false;
        }
        submissions.push({
          groupId,
          formGroupId: form.formGroupId,
          threadId: form.threadId,
          formId: form.formId,
          submissionId,
          title: form.title,
          kind: form.kind,
          submittedAt,
          source,
          platform,
          recordStatus,
          archivedAt: archivedAt ?? null,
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
