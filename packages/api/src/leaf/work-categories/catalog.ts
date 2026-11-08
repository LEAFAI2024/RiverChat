import { z } from 'zod';
import { createHash } from 'node:crypto';
import type {
  LeafWorkCategoryCatalogStore,
  LeafWorkCategoryJsonValue,
  LeafWorkCategoryRecord,
} from '@librechat/data-schemas';
import { validateLosslessJsonNumbers } from '../work/payload';
import { FoundationError } from '../foundation/types';

const groupIdSchema = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine((value) => Number.isSafeInteger(Number(value)));
const REFRESH_AFTER_MS = 24 * 60 * 60 * 1000;
const STALE_SOURCE_FAILURE_CODES = new Set(['MCP_TRANSPORT_FAILED']);
const sourceId = z.union([
  z.number().int().positive().safe(),
  z
    .string()
    .regex(/^[1-9]\d*$/)
    .refine((value) => Number.isSafeInteger(Number(value))),
]);
const sourceGroupId = z.union([
  z.number().int().nonnegative().safe(),
  z
    .string()
    .regex(/^(0|[1-9]\d*)$/)
    .refine((value) => Number.isSafeInteger(Number(value))),
]);
const revision = z.union([z.string().trim().min(1).max(128), z.number().int().safe()]).optional();
const obsolete = z.union([z.literal(0), z.literal(1), z.literal('0'), z.literal('1')]);
const subcategorySchema = z
  .object({
    id_sub_category: sourceId,
    id_main_category: sourceId,
    id_group: sourceGroupId,
    category_name: z.string().trim().min(1).max(512),
    is_obsolete: obsolete,
    revision_number: revision,
  })
  .passthrough();
const categorySchema = z
  .object({
    id_main_category: sourceId,
    id_group: sourceGroupId,
    category_name: z.string().trim().min(1).max(512),
    is_obsolete: obsolete,
    revision_number: revision,
    subcategories: z.array(subcategorySchema),
  })
  .passthrough();

type SourceCategory = z.infer<typeof categorySchema>;
type JsonValue = LeafWorkCategoryJsonValue;

function asJsonValue(value: unknown): JsonValue | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    const items: JsonValue[] = [];
    for (const item of value) {
      const json = asJsonValue(item);
      if (json === undefined) return undefined;
      items.push(json);
    }
    return items;
  }
  if (typeof value === 'object') {
    const object: { [key: string]: JsonValue } = {};
    for (const [key, item] of Object.entries(value)) {
      const json = asJsonValue(item);
      if (json === undefined) return undefined;
      object[key] = json;
    }
    return object;
  }
  return undefined;
}

function asJsonObject(value: unknown): Record<string, JsonValue> | undefined {
  const json = asJsonValue(value);
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return undefined;
  return json;
}

export interface PmsCategorySnapshot {
  sourceTool: 'get_main_category';
  groupId: string;
  observedAt: string;
  result: { isError?: boolean; content: Array<{ type: 'text'; text: string }> };
}

export interface WorkCategorySearchInput {
  groupId: string;
  query?: string;
  cursor?: string;
  pageSize?: number;
}

export interface WorkCategorySearchResult {
  groupId: string;
  query: string | null;
  pageSize: number;
  categories: Array<{
    kind: 'main' | 'subcategory';
    id: number;
    mainCategoryId: number;
    mainCategoryName: string;
    name: string;
    sourceGroupId: string;
    sourceScope: 'shared' | 'group';
    isObsolete: boolean;
    categoryCode?: JsonValue;
    baselineRui?: JsonValue;
    standardCompletionDuration?: JsonValue;
    criticalOverrideCondition?: JsonValue;
    defaultResponsibleTeam?: JsonValue;
    apiRevision?: string | number;
  }>;
  source: {
    status: 'fresh' | 'stale';
    readAt: string;
    sha256: string;
    apiRevisions: Array<string | number>;
    refreshErrorCode?: string;
  };
  nextCursor?: string;
}

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 50;
const cursorSchema = z.object({
  v: z.literal(1),
  groupId: groupIdSchema,
  query: z.string().max(256).nullable(),
  sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
  after: z.object({
    name: z.string().min(1).max(512),
    kind: z.enum(['main', 'subcategory']),
    id: z.string().regex(/^[1-9]\d*$/),
  }),
});

type WorkCategoryCursor = z.infer<typeof cursorSchema>;

export function getWorkCategorySourceScope(sourceGroupId: string): 'shared' | 'group' {
  return sourceGroupId === '0' ? 'shared' : 'group';
}

function readCursor(value: string, groupId: string, query: string | undefined): WorkCategoryCursor {
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  } catch {
    throw new FoundationError('WORK_CATEGORY_CURSOR_INVALID');
  }
  const parsed = cursorSchema.safeParse(decoded);
  if (!parsed.success || parsed.data.groupId !== groupId || parsed.data.query !== (query ?? null))
    throw new FoundationError('WORK_CATEGORY_CURSOR_INVALID');
  return parsed.data;
}

function writeCursor(value: WorkCategoryCursor): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

const snapshotEnvelope = z.object({
  sourceTool: z.literal('get_main_category'),
  groupId: groupIdSchema,
  observedAt: z.string().datetime(),
  result: z.object({
    isError: z.boolean().optional(),
    content: z.array(z.object({ type: z.literal('text'), text: z.string() })).min(1),
  }),
});

/** Narrow a raw remote-tool response before persisting it as a source snapshot. */
export function parsePmsCategorySnapshot(value: unknown): PmsCategorySnapshot {
  const parsed = snapshotEnvelope.safeParse(value);
  if (!parsed.success) throw new FoundationError('WORK_CATEGORY_SOURCE_INVALID');
  return parsed.data;
}

function failureCode(error: unknown): string {
  if (error instanceof FoundationError) return error.code;
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    /^[0-9A-Z]{5}$/.test(error.code)
  )
    return `CATEGORY_PG_${error.code}`;
  return 'CATEGORY_CATALOG_REFRESH_FAILED';
}

function isStaleEligibleSourceFailure(error: unknown): error is FoundationError {
  return error instanceof FoundationError && STALE_SOURCE_FAILURE_CODES.has(error.code);
}

function parseSnapshot(
  value: unknown,
  groupId: string,
): {
  categories: SourceCategory[];
  sourceText: string;
  observedAt: string;
} {
  const envelope = parsePmsCategorySnapshot(value);
  if (envelope.groupId !== groupId) throw new FoundationError('WORK_CATEGORY_SOURCE_INVALID');
  if (envelope.result.isError === true) throw new FoundationError('WORK_CATEGORY_SOURCE_FAILED');
  if (envelope.result.content.length !== 1)
    throw new FoundationError('WORK_CATEGORY_SOURCE_INVALID');
  const sourceText = envelope.result.content[0].text;
  validateLosslessJsonNumbers(sourceText, 'WORK_CATEGORY_SOURCE_INVALID');
  let parsed: unknown;
  try {
    parsed = JSON.parse(sourceText);
  } catch {
    throw new FoundationError('WORK_CATEGORY_SOURCE_INVALID');
  }
  const result = z.array(categorySchema).safeParse(parsed);
  if (!result.success) throw new FoundationError('WORK_CATEGORY_SOURCE_INVALID');
  const mainIds = new Set<string>();
  const childIds = new Set<string>();
  for (const category of result.data) {
    const mainId = String(category.id_main_category);
    if (mainIds.has(mainId)) throw new FoundationError('WORK_CATEGORY_SOURCE_INVALID');
    mainIds.add(mainId);
    if (![groupId, '0'].includes(String(category.id_group)))
      throw new FoundationError('WORK_CATEGORY_SOURCE_MISMATCH');
    for (const child of category.subcategories) {
      const childId = String(child.id_sub_category);
      if (
        childIds.has(childId) ||
        String(child.id_main_category) !== mainId ||
        ![groupId, '0'].includes(String(child.id_group))
      )
        throw new FoundationError('WORK_CATEGORY_SOURCE_MISMATCH');
      childIds.add(childId);
    }
  }
  return { categories: result.data, sourceText, observedAt: envelope.observedAt };
}

function revisionValues(categories: SourceCategory[]): Array<string | number> {
  const values = new Set<string | number>();
  for (const category of categories) {
    if (category.revision_number !== undefined) values.add(category.revision_number);
    for (const child of category.subcategories)
      if (child.revision_number !== undefined) values.add(child.revision_number);
  }
  return [...values].sort((a, b) => String(a).localeCompare(String(b), 'en'));
}

/** Versioned, Group-scoped PMS category mirror used for fast, permission-checked AI lookup. */
export class LeafWorkCategoryCatalog {
  private bootstrapPromise: Promise<void> | undefined;

  constructor(
    private readonly store: LeafWorkCategoryCatalogStore,
    private readonly tenantId: string,
  ) {
    if (!tenantId.trim()) throw new FoundationError('INVALID_CATEGORY_TENANT');
  }

  async bootstrap(): Promise<void> {
    this.bootstrapPromise ??= this.store.bootstrap().catch((error: unknown) => {
      this.bootstrapPromise = undefined;
      throw error;
    });
    await this.bootstrapPromise;
  }

  async search(
    input: WorkCategorySearchInput,
    refresh: () => Promise<unknown>,
  ): Promise<WorkCategorySearchResult> {
    const groupId = groupIdSchema.safeParse(input.groupId);
    const query = typeof input.query === 'string' ? input.query.trim() : undefined;
    const pageSize = input.pageSize ?? DEFAULT_PAGE_SIZE;
    if (
      !groupId.success ||
      (query !== undefined && (query.length < 2 || query.length > 256)) ||
      !Number.isSafeInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > MAX_PAGE_SIZE ||
      (input.cursor !== undefined && (input.cursor.length < 1 || input.cursor.length > 4096))
    )
      throw new FoundationError('WORK_CATEGORY_INVALID_QUERY');

    const cursor = input.cursor ? readCursor(input.cursor, groupId.data, query) : undefined;

    await this.bootstrap();
    let state = await this.store.getState(this.tenantId, groupId.data);
    let refreshErrorCode: string | undefined;
    const isDue = !state || Date.now() - new Date(state.lastSyncAt).getTime() >= REFRESH_AFTER_MS;
    if (isDue) {
      let snapshot: unknown;
      try {
        snapshot = await refresh();
      } catch (error) {
        if (!state || !isStaleEligibleSourceFailure(error))
          throw new FoundationError(failureCode(error));
        refreshErrorCode = error.code;
      }
      if (refreshErrorCode === undefined) {
        await this.storeSnapshot(groupId.data, snapshot);
        state = await this.store.getState(this.tenantId, groupId.data);
        if (!state) throw new FoundationError('WORK_CATEGORY_CATALOG_STATE_MISSING');
      }
    }
    if (!state) throw new FoundationError('WORK_CATEGORY_CATALOG_EMPTY');

    const { records, source, hasMore } = await this.store.search(
      this.tenantId,
      groupId.data,
      query,
      { limit: pageSize, ...(cursor ? { after: cursor.after } : {}) },
    );
    if (!source) throw new FoundationError('WORK_CATEGORY_CATALOG_SNAPSHOT_MISSING');
    if (cursor && source.sourceSha256.trim() !== cursor.sourceSha256)
      throw new FoundationError('WORK_CATEGORY_CURSOR_STALE');
    const last = records[records.length - 1];
    const nextCursor =
      hasMore && last
        ? writeCursor({
            v: 1,
            groupId: groupId.data,
            query: query ?? null,
            sourceSha256: source.sourceSha256.trim(),
            after: { name: last.name, kind: last.kind, id: last.id },
          })
        : undefined;
    return {
      groupId: groupId.data,
      query: query ?? null,
      pageSize,
      categories: records.map((record) => {
        const payload = asJsonObject(record.sourcePayload);
        return {
          kind: record.kind,
          id: Number(record.id),
          mainCategoryId: Number(record.mainCategoryId),
          mainCategoryName: record.mainCategoryName,
          name: record.name,
          sourceGroupId: record.sourceGroupId,
          sourceScope: getWorkCategorySourceScope(record.sourceGroupId),
          isObsolete: record.isObsolete,
          ...(asJsonValue(payload?.category_code) !== undefined
            ? { categoryCode: asJsonValue(payload?.category_code) }
            : {}),
          ...(asJsonValue(payload?.baseline_rui) !== undefined
            ? { baselineRui: asJsonValue(payload?.baseline_rui) }
            : {}),
          ...(asJsonValue(payload?.standard_completion_duration) !== undefined
            ? { standardCompletionDuration: asJsonValue(payload?.standard_completion_duration) }
            : {}),
          ...(asJsonValue(payload?.critical_override_condition) !== undefined
            ? { criticalOverrideCondition: asJsonValue(payload?.critical_override_condition) }
            : {}),
          ...(asJsonValue(payload?.default_responsible_team) !== undefined
            ? { defaultResponsibleTeam: asJsonValue(payload?.default_responsible_team) }
            : {}),
          ...(record.revisionNumber !== null ? { apiRevision: record.revisionNumber } : {}),
        };
      }),
      source: {
        status: refreshErrorCode ? 'stale' : 'fresh',
        readAt: new Date(source.sourceReadAt).toISOString(),
        sha256: source.sourceSha256.trim(),
        apiRevisions: source.apiRevisions,
        ...(refreshErrorCode ? { refreshErrorCode } : {}),
      },
      ...(nextCursor ? { nextCursor } : {}),
    };
  }

  private async storeSnapshot(groupId: string, input: unknown): Promise<void> {
    const parsed = parseSnapshot(input, groupId);
    const sourceSha256 = createHash('sha256').update(parsed.sourceText, 'utf8').digest('hex');
    const apiRevisions = revisionValues(parsed.categories);
    const records: LeafWorkCategoryRecord[] = [];
    for (const category of parsed.categories) {
      const mainId = Number(category.id_main_category);
      const mainPayload = asJsonValue(category);
      if (mainPayload === undefined) throw new FoundationError('WORK_CATEGORY_SOURCE_INVALID');
      records.push({
        kind: 'main',
        id: mainId,
        mainCategoryId: mainId,
        sourceGroupId: String(category.id_group),
        name: category.category_name,
        isObsolete: String(category.is_obsolete) === '1',
        ...(category.revision_number !== undefined
          ? { revisionNumber: String(category.revision_number) }
          : {}),
        sourcePayload: mainPayload,
      });
      for (const child of category.subcategories) {
        const childPayload = asJsonValue(child);
        if (childPayload === undefined) throw new FoundationError('WORK_CATEGORY_SOURCE_INVALID');
        records.push({
          kind: 'subcategory',
          id: Number(child.id_sub_category),
          mainCategoryId: mainId,
          sourceGroupId: String(child.id_group),
          name: child.category_name,
          isObsolete: String(child.is_obsolete) === '1',
          ...(child.revision_number !== undefined
            ? { revisionNumber: String(child.revision_number) }
            : {}),
          sourcePayload: childPayload,
        });
      }
    }
    await this.store.saveSnapshot({
      tenantId: this.tenantId,
      groupId,
      sourceSha256,
      sourceReadAt: parsed.observedAt,
      apiRevisions,
      records,
    });
  }
}
