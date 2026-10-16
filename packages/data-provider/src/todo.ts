import { z } from 'zod';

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
  })
  .strict();

export const todoEditSchema = todoInputSchema
  .partial()
  .extend({
    revision: z.number().int().nonnegative(),
    status: z.enum(['pending', 'waiting', 'completed', 'cancelled']).optional(),
  })
  .strict();

export type TodoInput = z.infer<typeof todoInputSchema>;
export type TodoEdit = z.infer<typeof todoEditSchema>;
export interface TodoItem {
  id: string;
  revision: number;
  title: string;
  purpose: string;
  status: 'pending' | 'waiting' | 'running' | 'needs_attention' | 'completed' | 'cancelled';
  nextWakeAt?: string;
  timezone: string;
  source: { kind: string; reference: string; instruction: string };
  work?: { groupId: string; taskId?: string; subtaskId?: string; workOrderId?: string };
}
export interface TodoPage {
  items: TodoItem[];
  nextCursor?: string;
}
