import { z } from 'zod';

export const NOTEBOOK_DAILY_SELECTION =
  'Current unarchived notes updated on the local day; completed text-bearing messages created on the local day in currently owned, non-temporary, unexpired conversations. Attachments, tools and structured-only messages are excluded.';

export const notebookCategoryPathSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .max(80)
      .refine((name) => !name.includes('/')),
  )
  .max(8);
const storedCategorySegmentSchema = z.string().refine((name) => {
  const normalized = name.trim();
  return normalized.length > 0 && normalized.length <= 80 && !normalized.includes('/');
});
export const notebookStoredCategoryPathSchema = z.array(storedCategorySegmentSchema).max(8);
export const notebookDeleteSchema = z.object({ revision: z.number().int().nonnegative() }).strict();
export const notebookCategoriesSchema = z
  .object({ paths: z.array(notebookStoredCategoryPathSchema) })
  .strict();
export interface NotebookFilters {
  state?: 'active' | 'archived';
  categoryPath?: string[];
}
export type NotebookCategories = z.infer<typeof notebookCategoriesSchema>;

export const notebookInputSchema = z
  .object({
    title: z.string().trim().min(1).max(256),
    content: z.string().trim().min(1).max(50000),
    categoryPath: notebookCategoryPathSchema.optional(),
  })
  .strict();
export const notebookEditSchema = notebookInputSchema
  .partial()
  .extend({
    revision: z.number().int().nonnegative(),
    archived: z.boolean().optional(),
  })
  .strict()
  .refine(
    (edit) =>
      Object.entries(edit).some(([key, value]) => key !== 'revision' && value !== undefined),
    {
      message: 'A note update requires at least one changed field',
    },
  );
export type NotebookInput = z.infer<typeof notebookInputSchema>;
export type NotebookEdit = z.infer<typeof notebookEditSchema>;
export interface NotebookItem {
  id: string;
  revision: number;
  kind: 'note' | 'daily_log';
  title: string;
  content: string;
  source: { kind: 'manual' | 'chat' | 'activity'; reference: string };
  archived: boolean;
  categoryPath?: string[];
  createdAt: string;
  updatedAt: string;
}
export interface NotebookPage {
  items: NotebookItem[];
  nextCursor?: string;
}

export const notebookDailyInputSchema = z
  .object({
    day: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .refine((day) => {
        const date = new Date(`${day}T00:00:00Z`);
        return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day;
      }),
    timezone: z
      .string()
      .min(1)
      .max(128)
      .refine((timezone) => {
        try {
          new Intl.DateTimeFormat('en', { timeZone: timezone });
          return true;
        } catch {
          return false;
        }
      }),
  })
  .strict();
export type NotebookDailyInput = z.infer<typeof notebookDailyInputSchema>;
const dailyDate = z.string().datetime({ offset: true });
const nonblankText = (value: string) => value.trim().length > 0;
const dailySource = z
  .object({
    kind: z.enum(['manual', 'chat', 'activity']),
    reference: z.string().refine(nonblankText),
  })
  .strict();
const dailyHash = z.string().regex(/^[a-f0-9]{64}$/);
export const notebookDailyProvenanceSchema = z
  .object({
    version: z.literal(1),
    producer: z.literal('notebook:daily'),
    day: notebookDailyInputSchema.shape.day,
    timezone: notebookDailyInputSchema.shape.timezone,
    capturedAt: dailyDate,
    contentSha256: dailyHash,
    selection: z.literal(NOTEBOOK_DAILY_SELECTION),
    sources: z
      .array(
        z.discriminatedUnion('kind', [
          z
            .object({
              kind: z.literal('note'),
              id: z.string().min(1),
              revision: z.number().int().nonnegative(),
              createdAt: dailyDate,
              updatedAt: dailyDate,
              source: dailySource,
              sha256: dailyHash,
            })
            .strict(),
          z
            .object({
              kind: z.literal('message'),
              conversationId: z.string().min(1),
              messageId: z.string().min(1),
              role: z.enum(['user', 'assistant']),
              createdAt: dailyDate,
              updatedAt: dailyDate,
              sha256: dailyHash,
            })
            .strict(),
        ]),
      )
      .min(1)
      .max(200),
  })
  .strict();
export type NotebookDailyProvenance = z.infer<typeof notebookDailyProvenanceSchema>;

export async function verifyDailyLogContentHash(
  content: string,
  expectedHash: string,
): Promise<void> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('DAILY_LOG_HASH_UNAVAILABLE');
  const bytes = await subtle.digest('SHA-256', new TextEncoder().encode(content));
  const contentSha256 = Array.from(new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  if (contentSha256 !== expectedHash) throw new Error('DAILY_LOG_CONTENT_HASH_MISMATCH');
}

const notebookSourceSchema = z
  .object({
    kind: z.enum(['manual', 'chat', 'activity']),
    reference: z.string().refine((reference) => reference.trim().length > 0),
  })
  .strict();
const notebookItemSchema = z
  .object({
    id: z.string().min(1),
    revision: z.number().int().nonnegative(),
    kind: z.enum(['note', 'daily_log']),
    title: z.string().refine((title) => title.trim().length > 0),
    content: z.string().refine((content) => content.trim().length > 0),
    source: notebookSourceSchema,
    archived: z.boolean(),
    categoryPath: notebookStoredCategoryPathSchema.optional(),
    createdAt: z.string().datetime({ offset: true }),
    updatedAt: z.string().datetime({ offset: true }),
  })
  .strict()
  .superRefine((item, context) => {
    if (item.kind !== 'daily_log') return;
    if (item.source.kind !== 'activity') {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['source', 'kind'],
        message: 'DAILY_LOG_SOURCE_KIND_INVALID',
      });
      return;
    }
    let parsedSource: unknown;
    try {
      parsedSource = JSON.parse(item.source.reference);
    } catch {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['source', 'reference'],
        message: 'DAILY_LOG_PROVENANCE_INVALID',
      });
      return;
    }
    const provenance = notebookDailyProvenanceSchema.safeParse(parsedSource);
    if (!provenance.success || item.source.reference !== JSON.stringify(provenance.data)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['source', 'reference'],
        message: 'DAILY_LOG_PROVENANCE_INVALID',
      });
    }
  });
export const notebookPageSchema = z
  .object({ items: z.array(notebookItemSchema), nextCursor: z.string().min(1).optional() })
  .strict();
export const notebookItemResponseSchema = notebookItemSchema;

const dailyItemSchema = z
  .object({
    id: z.string().min(1),
    revision: z.number().int().nonnegative(),
    kind: z.literal('daily_log'),
    title: z.string().max(256).refine(nonblankText),
    content: z.string().max(50000).refine(nonblankText),
    source: z
      .object({ kind: z.literal('activity'), reference: z.string().refine(nonblankText) })
      .strict(),
    archived: z.boolean(),
    createdAt: dailyDate,
    updatedAt: dailyDate,
  })
  .strict();
const validateDailySourceReference = (
  result: {
    item: z.infer<typeof dailyItemSchema>;
    provenance: z.infer<typeof notebookDailyProvenanceSchema>;
  },
  context: z.RefinementCtx,
) => {
  if (result.item.source.reference !== JSON.stringify(result.provenance)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['item', 'source', 'reference'],
      message: 'DAILY_LOG_SOURCE_REFERENCE_MISMATCH',
    });
  }
};
export const notebookDailyResultSchema = z
  .discriminatedUnion('status', [
    z
      .object({
        status: z.literal('created'),
        item: dailyItemSchema,
        provenance: notebookDailyProvenanceSchema,
      })
      .strict(),
    z
      .object({
        status: z.literal('existing'),
        item: dailyItemSchema,
        provenance: notebookDailyProvenanceSchema,
      })
      .strict(),
    z
      .object({
        status: z.literal('empty'),
        day: notebookDailyInputSchema.shape.day,
        timezone: notebookDailyInputSchema.shape.timezone,
        capturedAt: dailyDate,
      })
      .strict(),
  ])
  .superRefine((result, context) => {
    if (result.status !== 'empty') validateDailySourceReference(result, context);
  });
export type NotebookDailyResult = z.infer<typeof notebookDailyResultSchema>;
