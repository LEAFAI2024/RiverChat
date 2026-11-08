import { z } from 'zod';

const id = z.number().int().positive().safe();
const groupId = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine((value) => Number.isSafeInteger(Number(value)));
const targetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('task'), groupId, id }).strict(),
  z.object({ kind: z.literal('subtask'), groupId, id, taskId: id }).strict(),
  z.object({ kind: z.literal('work_order'), groupId, id }).strict(),
]);
const priority = z.enum(['high', 'medium', 'low']).optional();
const status = z.enum(['pending', 'inprogress', 'completed', 'failed']).optional();
const date = z.string().refine((value) => {
  if (value === '') return true;
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
});
const task = z
  .object({
    name: z.string().trim().min(1).max(500).optional(),
    description: z.string().max(10000).optional(),
    comment: z.string().max(10000).optional(),
    priority,
    status,
  })
  .strict();
const subtask = z
  .object({
    action: z.string().max(10000).optional(),
    comment: z.string().max(10000).optional(),
    priority,
    status: z.enum(['pending', 'inprogress', 'require_approval', 'completed', 'failed']).optional(),
    approval: z.enum(['review', 'approved', 'rejected']).optional(),
  })
  .strict();
const order = z
  .object({
    title: z.string().trim().min(1).max(2000).optional(),
    content: z.string().max(10000).optional(),
    comment: z.string().max(10000).optional(),
    date: date.optional(),
    due_date: date.optional(),
    priority: z.enum(['high', 'normal', 'low']).optional(),
    status: z
      .enum(['pending', 'inprogress', 'completed_awaiting_confirmation', 'completed'])
      .optional(),
  })
  .strict()
  .refine((fields) => !fields.date || !fields.due_date || fields.date <= fields.due_date);
function fieldsFor(kind: LeafWorkDraftTarget['kind']) {
  if (kind === 'task') return task;
  if (kind === 'subtask') return subtask;
  return order;
}

/** A proposal only. This contract never grants read/write access or confirms a PMS update. */
export const leafWorkDraftSchema = z
  .object({
    target: targetSchema,
    fields: z.record(z.string(), z.string()),
  })
  .strict()
  .superRefine((value, context) => {
    const fields = fieldsFor(value.target.kind).safeParse(value.fields);
    if (!fields.success || Object.keys(fields.data).length === 0) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['fields'],
        message: 'INVALID_WORK_DRAFT_FIELDS',
      });
    }
  });

export type LeafWorkDraftTarget = z.infer<typeof targetSchema>;
type TaskFields = Omit<z.infer<typeof task>, 'status'> & z.infer<typeof subtask>;
type OrderFields = z.infer<typeof order>;
export type LeafWorkDraftFields = Omit<TaskFields, 'status' | 'priority'> &
  Omit<OrderFields, 'status' | 'priority'> & {
    status?: TaskFields['status'] | OrderFields['status'];
    priority?: TaskFields['priority'] | OrderFields['priority'];
  };

export function parseLeafWorkDraft(
  value: unknown,
): { target: LeafWorkDraftTarget; fields: LeafWorkDraftFields } | null {
  const parsed = leafWorkDraftSchema.safeParse(value);
  if (!parsed.success) return null;
  const fields = fieldsFor(parsed.data.target.kind).safeParse(parsed.data.fields);
  return fields.success ? { target: parsed.data.target, fields: fields.data } : null;
}
