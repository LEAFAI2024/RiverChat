import { z } from 'zod';
import { apiBaseUrl } from './api-endpoints';
import request from './request';

export const MATTER_SOURCE_PROJECTION_HEADER = 'X-Matter-Source-Projection';
export const MATTER_AUTHOR_PROJECTION = 'author-v1';

const sourceInstanceSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[\x20-\x7e]+$/u)
  .refine((value) => value.trim() === value);
const segmentKeySchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[\x20-\x7e]+$/u)
  .refine((value) => value.trim() === value);
const revisionSchema = z.string().regex(/^[a-f0-9]{64}$/u);
const canonicalIsoSchema = z
  .string()
  .datetime({ offset: true })
  .refine((value) => new Date(value).toISOString() === value);
const storedChatLocatorSchema = z
  .object({
    kind: z.literal('riverchat_message'),
    sourceInstance: sourceInstanceSchema,
    conversationId: sourceInstanceSchema,
    messageId: sourceInstanceSchema,
    responseMessageId: sourceInstanceSchema,
    sourceCreatedAt: canonicalIsoSchema,
    responseCreatedAt: canonicalIsoSchema,
    revision: revisionSchema,
    responseRevision: revisionSchema,
    segmentKey: segmentKeySchema,
  })
  .strict()
  .refine(
    (locator) => Date.parse(locator.responseCreatedAt) >= Date.parse(locator.sourceCreatedAt),
  );
const historyLocatorSchema = z
  .object({
    kind: z.enum([
      'riverchat_message',
      'diary_entry',
      'action_log',
      'email_message',
      'whatsapp_message',
      'filex_object',
    ]),
    sourceInstance: sourceInstanceSchema,
    reference: z
      .string()
      .min(1)
      .max(1024)
      .regex(/^[\x20-\x7e]+$/u)
      .refine((value) => value.trim() === value),
    revision: revisionSchema,
    occurredAt: canonicalIsoSchema,
  })
  .strict();
export const matterSourceLocatorSchema = z.union([storedChatLocatorSchema, historyLocatorSchema]);
export type MatterSourceLocator = z.infer<typeof matterSourceLocatorSchema>;
export const matterSourceAuthorSchema = z
  .object({
    kind: z.literal('user'),
    displayName: z
      .string()
      .trim()
      .min(1)
      .max(256)
      // eslint-disable-next-line no-control-regex -- Display labels must not carry controls.
      .regex(/^[^\x00-\x1f\x7f]+$/u),
  })
  .strict();
export const matterSourceEvidenceSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('available'),
      sourceText: z.string(),
      author: matterSourceAuthorSchema.optional(),
      conversationTarget: z
        .object({
          kind: z.literal('riverchat_conversation'),
          conversationId: sourceInstanceSchema,
          sourceMessageId: sourceInstanceSchema,
          responseMessageId: sourceInstanceSchema,
        })
        .strict(),
    })
    .strict(),
  z.object({ status: z.literal('unavailable') }).strict(),
]);
export type MatterSourceEvidence = z.infer<typeof matterSourceEvidenceSchema>;

const scopeSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('personal') }),
  z.object({ type: z.literal('community'), id: z.string().min(1) }),
]);
const itemSchema = z.object({
  id: z.string().min(1),
  displayNumber: z
    .string()
    .regex(/^M-[0-9]{6,}$/)
    .optional(),
  title: z.string(),
  status: z.string(),
  version: z.number().int().nonnegative(),
  createdAt: z.string().datetime({ offset: true }).optional(),
  updatedAt: z.string().datetime({ offset: true }).optional(),
  sourceOccurredAt: z.string().datetime({ offset: true }).nullable().optional(),
  sourceLocators: z.array(matterSourceLocatorSchema).optional(),
  importanceScore: z.number().int().min(1).max(5).nullable().optional(),
});
const listSchema = z.object({
  scope: scopeSchema,
  items: z.array(itemSchema),
  nextCursor: z.string().nullable(),
  total: z.number().int().nonnegative(),
  open: z.number().int().nonnegative(),
});
const detailSchema = z.object({
  scope: scopeSchema,
  item: itemSchema.extend({
    origin: z.enum(['ai', 'manual']).optional(),
    summary: z.string().nullable(),
    intentSummary: z.string().nullable(),
    sourceRef: z.string().nullable(),
    timeline: z.array(
      z.object({
        id: z.string().min(1),
        type: z.enum(['matter_created', 'observation_recorded']),
        sequence: z.number().int().positive(),
        occurredAt: z.string().min(1),
        intentSummary: z.string().nullable().optional(),
        metaScore: z.number().int().min(1).max(5).nullable().optional(),
        importanceScore: z.number().int().min(1).max(5).nullable().optional(),
        sourceKinds: z.array(z.string()).optional(),
        sourceOccurredAt: z.string().datetime({ offset: true }).nullable().optional(),
        sourceLocators: z.array(matterSourceLocatorSchema).optional(),
        sourceEvidence: z.array(matterSourceEvidenceSchema).optional(),
      }),
    ),
  }),
});
const createdSchema = z.object({
  scope: scopeSchema,
  matterId: z.string().min(1),
  version: z.number().int().nonnegative(),
});

export type MatterScope = z.infer<typeof scopeSchema>;
export type MatterList = z.infer<typeof listSchema>;
export type MatterDetailResponse = z.infer<typeof detailSchema>;
export type MatterSelection = { mode: 'project'; expectedProject: string } | { mode: 'personal' };
export type MatterListQuery = {
  searchBy: 'number' | 'name' | 'importance';
  search: string;
  sortBy: 'date' | 'number' | 'importance' | 'name';
};
export type MatterCreateInput = {
  title: string;
  summary?: string;
  intentSummary?: string;
  sourceRef?: string;
};

const matterUrl = (selection: MatterSelection) =>
  `${apiBaseUrl()}/api/auth/leaf/matters/${selection.mode}`;
const scopeHeaders = (selection: MatterSelection) =>
  selection.mode === 'project' ? { 'X-Matter-Expected-Project': selection.expectedProject } : {};
function checkScope(selection: MatterSelection, scope: MatterScope) {
  if (
    (selection.mode === 'personal' && scope.type !== 'personal') ||
    (selection.mode === 'project' &&
      (scope.type !== 'community' || scope.id !== selection.expectedProject))
  ) {
    throw new Error('MATTER_SCOPE_CHANGED');
  }
}

export async function getMatterList(
  selection: MatterSelection,
  cursor?: string,
  signal?: AbortSignal,
  query: MatterListQuery = { searchBy: 'name', search: '', sortBy: 'date' },
) {
  const params = new URLSearchParams();
  if (query.sortBy !== 'date') params.set('sortBy', query.sortBy);
  if (query.searchBy !== 'name') params.set('searchBy', query.searchBy);
  if (cursor) params.set('cursor', cursor);
  if (query.search.trim()) params.set('search', query.search.trim());
  const encoded = params.toString();
  const suffix = encoded ? `?${encoded}` : '';
  const result = listSchema.parse(
    await request.get(`${matterUrl(selection)}${suffix}`, {
      signal,
      headers: scopeHeaders(selection),
    }),
  );
  checkScope(selection, result.scope);
  return result;
}

export async function getMatterDetail(
  selection: MatterSelection,
  id: string,
  signal?: AbortSignal,
) {
  const result = detailSchema.parse(
    await request.get(`${matterUrl(selection)}/${encodeURIComponent(id)}`, {
      signal,
      headers: {
        ...scopeHeaders(selection),
        [MATTER_SOURCE_PROJECTION_HEADER]: MATTER_AUTHOR_PROJECTION,
      },
    }),
  );
  checkScope(selection, result.scope);
  return result;
}

export async function createMatter(
  selection: MatterSelection,
  input: MatterCreateInput,
  idempotencyKey: string,
) {
  const result = createdSchema.parse(
    await request.post(matterUrl(selection), input, {
      headers: { ...scopeHeaders(selection), 'Idempotency-Key': idempotencyKey },
    }),
  );
  checkScope(selection, result.scope);
  return result;
}

/** Read the authenticated status of one admitted capture; never retries delivery. */
export async function getMatterCaptureStatus(id: string, signal?: AbortSignal) {
  const result = await request.get(
    `${apiBaseUrl()}/api/auth/leaf/matter-capture/${encodeURIComponent(id)}`,
    { signal },
  );
  return z
    .object({
      status: z.enum(['pending', 'complete', 'signal_invalid', 'failed']),
      conversationId: z.string().min(1),
      target: z.enum(['personal', 'project']),
      projectId: z.string().nullable(),
    })
    .strict()
    .parse(result);
}
