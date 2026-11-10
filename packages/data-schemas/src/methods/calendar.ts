import type { HydratedDocument, Model, Types } from 'mongoose';
import { applyTenantIsolation } from '~/models/plugins/tenantIsolation';
import calendarSchema from '~/schema/calendar';

export type CalendarScope = { userId: string; tenantId?: string };
export type CalendarFields = {
  title: string;
  start: Date;
  end: Date;
  timezone: string;
  allDay: boolean;
};
export type CalendarRecord = CalendarFields & { id: string; revision: number };
export type CalendarCursor = { start: Date; id: string };
export type CalendarMethods = {
  listCalendarEvents: (
    scope: CalendarScope,
    from: Date,
    to: Date,
    cursor?: CalendarCursor,
  ) => Promise<{ events: CalendarRecord[]; nextCursor?: CalendarCursor }>;
  createCalendarEvent: (
    scope: CalendarScope,
    id: string,
    fields: CalendarFields,
  ) => Promise<{ status: 'created' | 'replayed'; record: CalendarRecord } | { status: 'conflict' }>;
  updateCalendarEvent: (
    scope: CalendarScope,
    id: string,
    revision: number,
    fields: CalendarFields,
  ) => Promise<
    { status: 'updated'; record: CalendarRecord } | { status: 'conflict' | 'not_found' }
  >;
  removeCalendarEvent: (
    scope: CalendarScope,
    id: string,
    revision: number,
  ) => Promise<{ status: 'deleted' | 'conflict' | 'not_found' }>;
};
type CalendarDocument = CalendarFields & {
  id: string;
  user: Types.ObjectId;
  tenantId?: string;
  __v: number;
};

function record(row: HydratedDocument<CalendarDocument>): CalendarRecord {
  return {
    id: row.id,
    title: row.title,
    start: row.start,
    end: row.end,
    timezone: row.timezone,
    allDay: row.allDay,
    revision: row.__v,
  };
}

/** All operations require a server-derived user and tenant scope. */
export function createCalendarMethods(mongoose: typeof import('mongoose')): CalendarMethods {
  let indexesReady: Promise<unknown> | undefined;
  const model = (): Model<CalendarDocument> => {
    applyTenantIsolation(calendarSchema);
    return (
      (mongoose.models.LeafCalendarEvent as Model<CalendarDocument> | undefined) ??
      mongoose.model<CalendarDocument>('LeafCalendarEvent', calendarSchema)
    );
  };
  const owner = (scope: CalendarScope) => ({
    user: scope.userId,
    tenantId: scope.tenantId ?? { $exists: false },
  });
  const validate = (fields: CalendarFields) => {
    if (
      !(fields.start instanceof Date) ||
      !(fields.end instanceof Date) ||
      !Number.isFinite(fields.start.getTime()) ||
      !Number.isFinite(fields.end.getTime()) ||
      fields.start >= fields.end
    )
      throw new Error('INVALID_CALENDAR_INTERVAL');
  };

  return {
    async listCalendarEvents(
      scope: CalendarScope,
      from: Date,
      to: Date,
      cursor?: CalendarCursor,
    ): Promise<{ events: CalendarRecord[]; nextCursor?: CalendarCursor }> {
      if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime()) || from >= to)
        throw new Error('INVALID_CALENDAR_INTERVAL');
      const rows = await model()
        .find({
          ...owner(scope),
          start: { $lt: to },
          end: { $gt: from },
          ...(cursor && {
            $or: [
              { start: { $gt: cursor.start } },
              { start: cursor.start, id: { $gt: cursor.id } },
            ],
          }),
        })
        .sort({ start: 1, id: 1 })
        .limit(501)
        .exec();
      const events = rows.slice(0, 500).map(record);
      const last = events[events.length - 1];
      return {
        events,
        ...(rows.length > 500 && last ? { nextCursor: { start: last.start, id: last.id } } : {}),
      };
    },
    async createCalendarEvent(
      scope: CalendarScope,
      id: string,
      fields: CalendarFields,
    ): Promise<
      { status: 'created' | 'replayed'; record: CalendarRecord } | { status: 'conflict' }
    > {
      validate(fields);
      indexesReady ??= model()
        .createIndexes()
        .catch((error) => {
          indexesReady = undefined;
          throw error;
        });
      await indexesReady;
      try {
        const row = await model().create({
          ...fields,
          id,
          user: scope.userId,
          ...(scope.tenantId !== undefined && { tenantId: scope.tenantId }),
        });
        return { status: 'created', record: record(row) };
      } catch (error) {
        if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 11000)
          throw error;
        const existing = await model()
          .findOne({ ...owner(scope), id })
          .exec();
        if (!existing) throw error;
        const same =
          existing.title === fields.title &&
          existing.start.getTime() === fields.start.getTime() &&
          existing.end.getTime() === fields.end.getTime() &&
          existing.timezone === fields.timezone &&
          existing.allDay === fields.allDay;
        return same ? { status: 'replayed', record: record(existing) } : { status: 'conflict' };
      }
    },
    async updateCalendarEvent(
      scope: CalendarScope,
      id: string,
      revision: number,
      fields: CalendarFields,
    ): Promise<
      { status: 'updated'; record: CalendarRecord } | { status: 'conflict' | 'not_found' }
    > {
      validate(fields);
      const row = await model()
        .findOneAndUpdate(
          { ...owner(scope), id, __v: revision },
          { $set: fields, $inc: { __v: 1 } },
          { new: true, runValidators: true },
        )
        .exec();
      if (row) return { status: 'updated' as const, record: record(row) };
      const exists = await model().exists({ ...owner(scope), id });
      return { status: exists ? ('conflict' as const) : ('not_found' as const) };
    },
    async removeCalendarEvent(
      scope: CalendarScope,
      id: string,
      revision: number,
    ): Promise<{ status: 'deleted' | 'conflict' | 'not_found' }> {
      const result = await model()
        .deleteOne({ ...owner(scope), id, __v: revision })
        .exec();
      if (result.deletedCount) return { status: 'deleted' as const };
      const exists = await model().exists({ ...owner(scope), id });
      return { status: exists ? ('conflict' as const) : ('not_found' as const) };
    },
  };
}
