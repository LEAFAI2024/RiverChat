import { z } from 'zod';

export const todoWakeInputSchema = z.discriminatedUnion('target', [
  z.object({ target: z.literal('master') }).strict(),
  z
    .object({
      target: z.literal('window'),
      conversationId: z.string().uuid(),
      descriptionRevision: z.number().int().nonnegative(),
    })
    .strict(),
]);

export const todoInputSchema = z
  .object({
    title: z.string().trim().min(1).max(256),
    purpose: z.string().trim().min(1).max(8000),
    nextWakeAt: z.string().datetime({ offset: true }),
    timezone: z.string().refine((value) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: value });
        return true;
      } catch {
        return false;
      }
    }),
    wake: todoWakeInputSchema.optional(),
  })
  .strict();

export const todoEditSchema = todoInputSchema
  .omit({ wake: true })
  .partial()
  .extend({
    revision: z.number().int().nonnegative(),
    status: z.enum(['pending', 'waiting', 'completed', 'cancelled']).optional(),
  })
  .strict()
  .refine(
    (edit) =>
      Object.entries(edit).some(([key, value]) => key !== 'revision' && value !== undefined),
    {
      message: 'A To-Do update requires at least one changed field',
    },
  );

const todoSourceSchema = z
  .object({
    kind: z.enum(['work', 'instruction', 'memory', 'meeting', 'agent']),
    reference: z.string().refine((reference) => reference.trim().length > 0),
    instruction: z
      .string()
      .max(16000)
      .refine((instruction) => instruction.trim().length > 0),
  })
  .strict();
const todoWorkSchema = z
  .object({
    groupId: z
      .string()
      .min(1)
      .refine((id) => !/\s/.test(id)),
    taskId: z
      .string()
      .min(1)
      .refine((id) => !/\s/.test(id))
      .optional(),
    subtaskId: z
      .string()
      .min(1)
      .refine((id) => !/\s/.test(id))
      .optional(),
    workOrderId: z
      .string()
      .min(1)
      .refine((id) => !/\s/.test(id))
      .optional(),
  })
  .strict()
  .superRefine((work, context) => {
    if (!work.taskId && !work.workOrderId) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Work requires a Task or Work Order ID',
      });
    }
    if (work.subtaskId && !work.taskId) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'A Subtask requires its parent Task ID',
      });
    }
  });
export const todoItemResponseSchema = z
  .object({
    wakeFailureCode: z
      .string()
      .regex(/^[A-Z0-9_]{1,96}$/)
      .optional(),
    id: z.string().min(1),
    revision: z.number().int().nonnegative(),
    title: z
      .string()
      .max(256)
      .refine((title) => title.trim().length > 0),
    purpose: z
      .string()
      .max(8000)
      .refine((purpose) => purpose.trim().length > 0),
    status: z.enum(['pending', 'waiting', 'running', 'needs_attention', 'completed', 'cancelled']),
    nextWakeAt: z.string().datetime({ offset: true }).optional(),
    timezone: todoInputSchema.shape.timezone,
    wake: todoWakeInputSchema.optional(),
    wakeState: z
      .object({
        phase: z.enum(['reserved', 'queued', 'admitted', 'waiting', 'completed', 'failed']),
        conversationId: z.string().min(1),
        failureCode: z
          .string()
          .regex(/^[A-Z0-9_]{1,96}$/)
          .optional(),
      })
      .strict()
      .optional(),
    source: todoSourceSchema,
    work: todoWorkSchema.optional(),
  })
  .strict()
  .superRefine((todo, context) => {
    if (todo.source.kind === 'work' && !todo.work) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['work'],
        message: 'Work-sourced To-Dos require official work references',
      });
    }
  });
export const todoPageSchema = z
  .object({ items: z.array(todoItemResponseSchema), nextCursor: z.string().min(1).optional() })
  .strict();

export type TodoInput = z.infer<typeof todoInputSchema>;
export type TodoEdit = z.infer<typeof todoEditSchema>;
export interface TodoItem {
  wakeFailureCode?: string;
  id: string;
  revision: number;
  title: string;
  purpose: string;
  status: 'pending' | 'waiting' | 'running' | 'needs_attention' | 'completed' | 'cancelled';
  nextWakeAt?: string;
  timezone: string;
  wake?: z.infer<typeof todoWakeInputSchema>;
  wakeState?: {
    phase: 'reserved' | 'queued' | 'admitted' | 'waiting' | 'completed' | 'failed';
    conversationId: string;
    failureCode?: string;
  };
  source: {
    kind: 'work' | 'instruction' | 'memory' | 'meeting' | 'agent';
    reference: string;
    instruction: string;
  };
  work?: { groupId: string; taskId?: string; subtaskId?: string; workOrderId?: string };
}
export interface TodoPage {
  items: TodoItem[];
  nextCursor?: string;
}
