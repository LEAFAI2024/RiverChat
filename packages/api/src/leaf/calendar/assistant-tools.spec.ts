import { Permissions, PermissionTypes } from 'librechat-data-provider';
import type { CalendarMethods } from '@librechat/data-schemas';
import {
  calendarAppointmentCapabilityId,
  calendarDeleteCapabilityId,
  calendarListCapabilityId,
  calendarUpdateCapabilityId,
  createCalendarAppointmentDeletePort,
  createCalendarAppointmentPort,
  createCalendarAppointmentTool,
  createCalendarAppointmentUpdatePort,
  createCalendarAssistantTools,
  createCalendarCapabilityResolvers,
  createCalendarListPort,
  createCalendarListTool,
} from './assistant-tools';

const input = {
  title: 'Client appointment',
  start: '2026-11-20T03:00:00.000Z',
  end: '2026-11-20T04:00:00.000Z',
  timezone: 'Asia/Singapore',
  allDay: false,
};
const scope = { userId: '65a000000000000000000001', tenantId: '65a000000000000000000002' };
const range = { from: '2026-11-20T00:00:00.000Z', to: '2026-11-21T00:00:00.000Z' };
const record = { id: '8cb3cf21-aafb-4b02-82c3-8a834f1810bb', revision: 4, ...input };
const cursor = { start: input.start, id: record.id };

describe('RiverChat Calendar Capability Hub module tools', () => {
  it('registers the four distinct actions with API and local Agent implementations', async () => {
    const getWorkSessionId = jest.fn((groupId: string) => `session-${groupId}`);
    const authorize = jest.fn().mockResolvedValue(undefined);
    const resolvers = createCalendarCapabilityResolvers(getWorkSessionId, authorize);
    const cases = [
      ['list', calendarListCapabilityId, Permissions.READ, 'GET', '/api/calendar'],
      ['create', calendarAppointmentCapabilityId, Permissions.CREATE, 'POST', '/api/calendar'],
      ['update', calendarUpdateCapabilityId, Permissions.UPDATE, 'PATCH', '/api/calendar/:id'],
      ['delete', calendarDeleteCapabilityId, Permissions.DELETE, 'DELETE', '/api/calendar/:id'],
    ] as const;

    for (const [action, id, permission, method, path] of cases) {
      const descriptor = await resolvers[action]('764');
      expect(descriptor).toMatchObject({
        id,
        revision: 1,
        source: 'riverchat_personal_calendar',
        authorization: {
          feature: PermissionTypes.LEAF_CALENDAR,
          permissions: [Permissions.USE, permission],
        },
        implementations: [
          { sourceKind: 'api', method, path },
          { sourceKind: 'local', runtime: 'riverchat_agent' },
        ],
      });
      expect(descriptor).not.toHaveProperty('serverName');
      expect(getWorkSessionId).toHaveBeenCalledWith('764');
      expect(authorize).toHaveBeenCalledWith(PermissionTypes.LEAF_CALENDAR, permission);
    }
    expect(resolvers.list).not.toBe(resolvers.create);
    expect(resolvers.create).not.toBe(resolvers.update);
    expect(resolvers.update).not.toBe(resolvers.delete);
  });

  it('lists at most one 500-row page and passes an exact cursor through the owner scope', async () => {
    const result = { events: [record], nextCursor: { start: record.start, id: record.id } };
    const listCalendarEvents = jest.fn().mockResolvedValue(result);
    const authorize = jest.fn().mockResolvedValue(undefined);
    const authorizeCapability = jest.fn().mockResolvedValue(undefined);
    const port = createCalendarListPort(
      { listCalendarEvents } as unknown as CalendarMethods,
      scope,
      authorize,
      async (fn) => fn(),
      authorizeCapability,
    );

    await expect(port({ ...range, cursorStart: cursor.start, cursorId: cursor.id })).resolves.toBe(
      result,
    );
    expect(authorizeCapability).toHaveBeenCalledTimes(1);
    expect(authorize).toHaveBeenCalledWith(PermissionTypes.LEAF_CALENDAR, Permissions.READ);
    expect(listCalendarEvents).toHaveBeenCalledWith(scope, new Date(range.from), new Date(range.to), {
      start: new Date(cursor.start),
      id: cursor.id,
    });
  });

  it('exposes a paginated read tool without claiming that one page is complete', async () => {
    const list = jest.fn().mockResolvedValue({ events: [record], nextCursor: cursor });
    const listTool = createCalendarListTool(list);
    const result = await listTool.invoke(range as never);

    expect(listTool.name).toBe('leaf_calendar_list_appointments');
    expect(String(listTool.description)).toContain('at most 366 days');
    expect(String(listTool.description)).toContain('500 events');
    expect(JSON.parse(String(typeof result === 'string' ? result : result.content))).toEqual({
      success: true,
      data: { events: [record], nextCursor: cursor },
    });
  });

  it('rejects oversized ranges and half cursors before invoking the read port', async () => {
    const list = jest.fn();
    const listTool = createCalendarListTool(list);

    await expect(
      listTool.invoke({
        from: '2026-01-01T00:00:00.000Z',
        to: '2027-01-03T00:00:00.000Z',
      } as never),
    ).rejects.toThrow();
    await expect(
      listTool.invoke({ ...range, cursorStart: cursor.start } as never),
    ).rejects.toThrow();
    expect(list).not.toHaveBeenCalled();
  });

  it('keeps create idempotent with its trusted tool call ID and authorizes through Hub first', async () => {
    const createCalendarEvent = jest.fn().mockResolvedValue({ status: 'created', record });
    const authorizeCapability = jest.fn().mockResolvedValue(undefined);
    const authorize = jest.fn().mockResolvedValue(undefined);
    const tools = createCalendarAssistantTools({
      actions: ['create'],
      methods: { createCalendarEvent } as unknown as CalendarMethods,
      scope,
      authorize,
      authorizeCapability,
      runStorage: async (fn) => fn(),
    });
    const config = { toolCall: { id: 'appointment-call-1' } } as never;

    const appointmentTool = tools.create;
    expect(appointmentTool).toBeDefined();
    expect(Object.keys(tools)).toEqual(['create']);
    const first = await appointmentTool!.invoke(input, config);
    const replay = await appointmentTool!.invoke(input, config);

    expect(appointmentTool!.name).toBe('leaf_calendar_set_appointment');
    expect(authorizeCapability).toHaveBeenNthCalledWith(1, calendarAppointmentCapabilityId);
    expect(authorizeCapability).toHaveBeenNthCalledWith(2, calendarAppointmentCapabilityId);
    expect(authorize).toHaveBeenCalledWith(PermissionTypes.LEAF_CALENDAR, Permissions.CREATE);
    expect(createCalendarEvent).toHaveBeenCalledTimes(2);
    expect(createCalendarEvent.mock.calls[0][1]).toMatch(/^[0-9a-f-]{36}$/);
    expect(createCalendarEvent.mock.calls[1][1]).toBe(createCalendarEvent.mock.calls[0][1]);
    expect(JSON.parse(String(first.content))).toEqual({ success: true, data: record });
    expect(JSON.parse(String(replay.content))).toEqual({ success: true, data: record });
  });

  it('does not touch calendar storage when Hub or current module authorization denies a read', async () => {
    const listCalendarEvents = jest.fn();
    const authorizeCapability = jest.fn().mockRejectedValue(new Error('Hub denied'));
    const authorize = jest.fn();
    const port = createCalendarListPort(
      { listCalendarEvents } as unknown as CalendarMethods,
      scope,
      authorize,
      async (fn) => fn(),
      authorizeCapability,
    );

    await expect(port(range)).rejects.toThrow('Hub denied');
    expect(authorize).not.toHaveBeenCalled();
    expect(listCalendarEvents).not.toHaveBeenCalled();
  });

  it('updates only the exact owner event revision after both authorization gates', async () => {
    const updateCalendarEvent = jest.fn().mockResolvedValue({ status: 'updated', record });
    const order: string[] = [];
    const authorizeCapability = jest.fn(async () => void order.push('hub'));
    const authorize = jest.fn(async () => void order.push('role'));
    const port = createCalendarAppointmentUpdatePort(
      { updateCalendarEvent } as unknown as CalendarMethods,
      scope,
      authorize,
      async (fn) => fn(),
      authorizeCapability,
    );

    await expect(port(record.id, record.revision, input)).resolves.toBe(record);
    expect(order).toEqual(['hub', 'role']);
    expect(authorize).toHaveBeenCalledWith(PermissionTypes.LEAF_CALENDAR, Permissions.UPDATE);
    expect(updateCalendarEvent).toHaveBeenCalledWith(scope, record.id, record.revision, {
      ...input,
      start: new Date(input.start),
      end: new Date(input.end),
    });
  });

  it('returns stable conflict/not-found codes for revision-protected updates', async () => {
    const updateCalendarEvent = jest
      .fn()
      .mockResolvedValueOnce({ status: 'conflict' })
      .mockResolvedValueOnce({ status: 'not_found' });
    const port = createCalendarAppointmentUpdatePort(
      { updateCalendarEvent } as unknown as CalendarMethods,
      scope,
      jest.fn().mockResolvedValue(undefined),
      async (fn) => fn(),
      async () => undefined,
    );

    await expect(port(record.id, record.revision, input)).rejects.toMatchObject({
      code: 'CALENDAR_EVENT_CONFLICT',
    });
    await expect(port(record.id, record.revision, input)).rejects.toMatchObject({
      code: 'CALENDAR_EVENT_NOT_FOUND',
    });
  });

  it('deletes only the exact owner event revision after both authorization gates', async () => {
    const removeCalendarEvent = jest.fn().mockResolvedValue({ status: 'deleted' });
    const order: string[] = [];
    const authorizeCapability = jest.fn(async () => void order.push('hub'));
    const authorize = jest.fn(async () => void order.push('role'));
    const port = createCalendarAppointmentDeletePort(
      { removeCalendarEvent } as unknown as CalendarMethods,
      scope,
      authorize,
      async (fn) => fn(),
      authorizeCapability,
    );

    await expect(port(record.id, record.revision)).resolves.toEqual({ deleted: true });
    expect(order).toEqual(['hub', 'role']);
    expect(authorize).toHaveBeenCalledWith(PermissionTypes.LEAF_CALENDAR, Permissions.DELETE);
    expect(removeCalendarEvent).toHaveBeenCalledWith(scope, record.id, record.revision);
  });

  it('does not create an event when current create permission is denied', async () => {
    const createCalendarEvent = jest.fn();
    const authorize = jest.fn().mockRejectedValue(new Error('denied'));
    const port = createCalendarAppointmentPort(
      { createCalendarEvent } as unknown as CalendarMethods,
      scope,
      authorize,
      async (fn) => fn(),
      async () => undefined,
    );

    await expect(port(input, '7b0e41a3-1ef6-55f1-9f45-b851eae42370')).rejects.toThrow('denied');
    expect(createCalendarEvent).not.toHaveBeenCalled();
  });
});
