import { z } from 'zod';
import {
  getUserId,
  isValidObjectIdString,
  logger,
  SYSTEM_TENANT_ID,
} from '@librechat/data-schemas';
import type { CalendarMethods, CalendarScope } from '@librechat/data-schemas';
import type { Request, RequestHandler, Response } from 'express';
import { getSafeErrorMetadata } from '../utils/errors';

const instant = z
  .string()
  .datetime({ offset: true })
  .transform((value) => new Date(value));
const fields = z
  .object({
    title: z.string().trim().min(1).max(256),
    start: instant,
    end: instant,
    timezone: z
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
      }),
    allDay: z.boolean(),
  })
  .strict()
  .refine((value) => value.start < value.end);
const update = z.object({ revision: z.number().int().min(0), event: fields }).strict();
const id = z.string().uuid();
const range = z
  .object({ from: instant, to: instant, cursorStart: instant.optional(), cursorId: id.optional() })
  .strict()
  .refine(
    (value) =>
      value.from < value.to &&
      value.to.getTime() - value.from.getTime() <= 366 * 86400000 &&
      (value.cursorStart === undefined) === (value.cursorId === undefined),
  );
const createInput = z.object({ requestId: id, event: fields }).strict();

export function createCalendarHandlers(
  methods: CalendarMethods,
  deps: {
    getScope: (req: Request) => CalendarScope;
    runStorage: <T>(fn: () => Promise<T>) => Promise<T>;
  },
): {
  list: RequestHandler;
  create: RequestHandler;
  update: RequestHandler;
  remove: RequestHandler;
} {
  function scope(req: Request, res: Response): CalendarScope | undefined {
    const user = (req as Request & { user?: { id?: string } }).user?.id;
    if (!user || !isValidObjectIdString(user)) {
      res.status(401).json({ error: 'AUTH_REQUIRED' });
      return;
    }
    try {
      const value = deps.getScope(req);
      const contextUser = getUserId();
      if (
        value.userId.toLowerCase() !== user.toLowerCase() ||
        value.tenantId === SYSTEM_TENANT_ID ||
        (contextUser && contextUser.toLowerCase() !== user.toLowerCase())
      )
        throw new Error('scope');
      return value;
    } catch {
      res.status(403).json({ error: 'CALENDAR_SCOPE_UNAVAILABLE' });
      return;
    }
  }
  const fail = (res: Response, error: unknown) => {
    logger.error('[calendar] operation failed', getSafeErrorMetadata(error));
    res.status(500).json({ error: 'CALENDAR_OPERATION_FAILED' });
  };
  const list: RequestHandler = async (req, res) => {
    const owner = scope(req, res);
    if (!owner) return;
    const input = range.safeParse(req.query);
    if (!input.success) {
      res.status(400).json({ error: 'INVALID_CALENDAR_RANGE' });
      return;
    }
    try {
      const cursor =
        input.data.cursorStart && input.data.cursorId
          ? { start: input.data.cursorStart, id: input.data.cursorId }
          : undefined;
      res.json(
        await deps.runStorage(() =>
          methods.listCalendarEvents(owner, input.data.from, input.data.to, cursor),
        ),
      );
    } catch (error) {
      fail(res, error);
    }
  };
  const create: RequestHandler = async (req, res) => {
    const owner = scope(req, res);
    if (!owner) return;
    const input = createInput.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ error: 'INVALID_CALENDAR_EVENT' });
      return;
    }
    try {
      const result = await deps.runStorage(() =>
        methods.createCalendarEvent(owner, input.data.requestId, input.data.event),
      );
      if (result.status === 'conflict') {
        res.status(409).json({ error: 'CALENDAR_REQUEST_CONFLICT' });
        return;
      }
      res.status(result.status === 'created' ? 201 : 200).json(result.record);
    } catch (error) {
      fail(res, error);
    }
  };
  const change =
    (remove: boolean): RequestHandler =>
    async (req, res) => {
      const owner = scope(req, res);
      if (!owner) return;
      const eventId = id.safeParse(req.params.id);
      const input = remove
        ? z
            .object({ revision: z.number().int().min(0) })
            .strict()
            .safeParse(req.body)
        : update.safeParse(req.body);
      if (!eventId.success || !input.success) {
        res.status(400).json({ error: 'INVALID_CALENDAR_EVENT' });
        return;
      }
      try {
        const result = remove
          ? await deps.runStorage(() =>
              methods.removeCalendarEvent(owner, eventId.data, input.data.revision),
            )
          : await deps.runStorage(() =>
              methods.updateCalendarEvent(
                owner,
                eventId.data,
                input.data.revision,
                (input.data as z.infer<typeof update>).event,
              ),
            );
        if (result.status === 'not_found') {
          res.status(404).json({ error: 'CALENDAR_EVENT_NOT_FOUND' });
          return;
        }
        if (result.status === 'conflict') {
          res.status(409).json({ error: 'CALENDAR_EVENT_CONFLICT' });
          return;
        }
        res.json(result);
      } catch (error) {
        fail(res, error);
      }
    };
  return { list, create, update: change(false), remove: change(true) };
}
