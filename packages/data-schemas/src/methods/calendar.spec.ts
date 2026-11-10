import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { runAsSystem } from '~/config/tenantContext';
import { createCalendarMethods } from './calendar';

let server: MongoMemoryServer;
const methods = createCalendarMethods(mongoose);
const owner = { userId: new mongoose.Types.ObjectId().toString(), tenantId: 'tenant-a' };
const fields = {
  title: 'Inspection',
  start: new Date('2026-11-09T01:00:00Z'),
  end: new Date('2026-11-09T02:00:00Z'),
  timezone: 'Asia/Singapore',
  allDay: false,
};

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
}, 60_000);
afterAll(async () => {
  await mongoose.disconnect();
  await server?.stop();
}, 60_000);

it('isolates owners and tenants, selects overlapping events, and rejects stale changes', async () => {
  await runAsSystem(async () => {
    await methods.createCalendarEvent(owner, 'event-1', fields);
    const from = new Date('2026-11-09T01:30:00Z');
    const to = new Date('2026-11-09T03:00:00Z');
    expect((await methods.listCalendarEvents(owner, from, to)).events).toHaveLength(1);
    expect(
      (await methods.listCalendarEvents({ ...owner, tenantId: 'tenant-b' }, from, to)).events,
    ).toHaveLength(0);
    expect(
      (await methods.listCalendarEvents({ ...owner, tenantId: undefined }, from, to)).events,
    ).toHaveLength(0);
    expect(
      (
        await methods.listCalendarEvents(
          { ...owner, userId: new mongoose.Types.ObjectId().toString() },
          from,
          to,
        )
      ).events,
    ).toHaveLength(0);
    expect(
      (await methods.updateCalendarEvent(owner, 'event-1', 0, { ...fields, title: 'Updated' }))
        .status,
    ).toBe('updated');
    expect((await methods.removeCalendarEvent(owner, 'event-1', 0)).status).toBe('conflict');
    expect((await methods.removeCalendarEvent(owner, 'event-1', 1)).status).toBe('deleted');
    expect((await methods.removeCalendarEvent(owner, 'event-1', 1)).status).toBe('not_found');
  });
});

it('rejects invalid intervals and timezones without creating an event', async () => {
  await runAsSystem(async () => {
    await expect(
      methods.createCalendarEvent(owner, 'bad-interval', { ...fields, end: fields.start }),
    ).rejects.toThrow('INVALID_CALENDAR_INTERVAL');
    await expect(
      methods.createCalendarEvent(owner, 'bad-zone', { ...fields, timezone: 'Not/AZone' }),
    ).rejects.toThrow();
    expect(
      (await methods.listCalendarEvents(owner, new Date('2026-11-09'), new Date('2026-11-10')))
        .events,
    ).toHaveLength(0);
  });
});

it('bounds large results and reports that the list is incomplete', async () => {
  await runAsSystem(async () => {
    const scope = { userId: new mongoose.Types.ObjectId().toString(), tenantId: 'tenant-a' };
    await methods.createCalendarEvent(scope, randomUUID(), fields);
    await mongoose.models.LeafCalendarEvent.insertMany(
      Array.from({ length: 500 }, () => ({
        ...fields,
        id: randomUUID(),
        user: scope.userId,
        tenantId: scope.tenantId,
      })),
    );
    const result = await methods.listCalendarEvents(
      scope,
      new Date('2026-11-09'),
      new Date('2026-11-10'),
    );
    expect(result.events).toHaveLength(500);
    expect(result.nextCursor).toBeDefined();
    const next = await methods.listCalendarEvents(
      scope,
      new Date('2026-11-09'),
      new Date('2026-11-10'),
      result.nextCursor,
    );
    expect(next.events).toHaveLength(1);
    expect(result.events.map((event) => event.id)).not.toContain(next.events[0].id);
    expect(next.nextCursor).toBeUndefined();
  });
});
