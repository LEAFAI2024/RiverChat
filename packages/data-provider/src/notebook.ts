import { z } from 'zod';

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
export const notebookDeleteSchema = z.object({ revision: z.number().int().nonnegative() }).strict();
export const notebookCategoriesSchema = z
  .object({ paths: z.array(notebookCategoryPathSchema) })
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
  .strict();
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
    timezone: z.string().min(1).max(128),
  })
  .strict();
export type NotebookDailyInput = z.infer<typeof notebookDailyInputSchema>;
const dailyDate = z.string().datetime({ offset: true });
const dailySource = z
  .object({ kind: z.enum(['manual', 'chat', 'activity']), reference: z.string().min(1) })
  .strict();
const dailyHash = z.string().regex(/^[a-f0-9]{64}$/);
export const notebookDailyProvenanceSchema = z
  .object({
    version: z.literal(1),
    producer: z.literal('notebook:daily'),
    day: notebookDailyInputSchema.shape.day,
    timezone: z.string().min(1),
    capturedAt: dailyDate,
    contentSha256: dailyHash,
    selection: z.string().min(1),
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
const dailyItemSchema = z
  .object({
    id: z.string().min(1),
    revision: z.number().int().nonnegative(),
    kind: z.literal('daily_log'),
    title: z.string().min(1).max(256),
    content: z.string().min(1).max(50000),
    source: z.object({ kind: z.literal('activity'), reference: z.string().min(1) }).strict(),
    archived: z.boolean(),
    createdAt: dailyDate,
    updatedAt: dailyDate,
  })
  .strict();
export const notebookDailyResultSchema = z.discriminatedUnion('status', [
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
      timezone: z.string().min(1),
      capturedAt: dailyDate,
    })
    .strict(),
]);
export type NotebookDailyResult = z.infer<typeof notebookDailyResultSchema>;
