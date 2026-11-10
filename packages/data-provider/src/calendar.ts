import { z } from 'zod';

const instant = z.string().datetime({ offset: true });
const timezone = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value });
      return true;
    } catch {
      return false;
    }
  });

export const calendarInputSchema = z
  .object({
    title: z.string().trim().min(1).max(256),
    start: instant,
    end: instant,
    timezone,
    allDay: z.boolean(),
  })
  .strict()
  .refine((value) => Date.parse(value.start) < Date.parse(value.end));

export const calendarEventSchema = z
  .object({
    id: z.string().uuid(),
    revision: z.number().int().nonnegative(),
    title: z.string().min(1).max(256),
    start: instant,
    end: instant,
    timezone,
    allDay: z.boolean(),
  })
  .strict()
  .refine((value) => Date.parse(value.start) < Date.parse(value.end));
export const calendarPageSchema = z
  .object({
    events: z.array(calendarEventSchema),
    nextCursor: z.object({ start: instant, id: z.string().uuid() }).strict().optional(),
  })
  .strict();
export type CalendarInput = z.infer<typeof calendarInputSchema>;
export type CalendarEventRecord = z.infer<typeof calendarEventSchema>;
export type CalendarPage = z.infer<typeof calendarPageSchema>;
