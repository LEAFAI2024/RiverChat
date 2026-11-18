import { Permissions, PermissionTypes } from 'librechat-data-provider';
import type { CalendarMethods } from '@librechat/data-schemas';
import {
  createCalendarAppointmentCapabilityResolver,
  createCalendarAppointmentPort,
  createCalendarAppointmentTool,
} from './assistant-tools';

const input = {
  title: 'Client appointment',
  start: '2026-11-20T03:00:00.000Z',
  end: '2026-11-20T04:00:00.000Z',
  timezone: 'Asia/Singapore',
  allDay: false,
};

describe('RiverChat calendar appointment tool port', () => {
  it('registers the create capability only after validating the Group and current permission', async () => {
    const getWorkSessionId = jest.fn((groupId: string) => `session-${groupId}`);
    const authorize = jest.fn().mockResolvedValue(undefined);
    const resolve = createCalendarAppointmentCapabilityResolver(getWorkSessionId, authorize);

    await expect(resolve('764')).resolves.toEqual({
      id: 'rc.calendar.personal.create',
      revision: 1,
      source: 'riverchat_personal_calendar',
    });
    expect(getWorkSessionId).toHaveBeenCalledWith('764');
    expect(authorize).toHaveBeenCalledWith(PermissionTypes.LEAF_CALENDAR, Permissions.CREATE);
  });

  it('creates an idempotent assistant tool using its server-provided tool call ID', async () => {
    const invoke = jest.fn().mockResolvedValue({ id: 'event-1', title: input.title });
    const appointmentTool = createCalendarAppointmentTool(invoke);
    const config = { toolCall: { id: 'appointment-call-1' } } as never;

    const first = await appointmentTool.invoke(input, config);
    const replay = await appointmentTool.invoke(input, config);

    expect(appointmentTool.name).toBe('leaf_calendar_set_appointment');
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[0][1]).toMatch(/^[0-9a-f-]{36}$/);
    expect(invoke.mock.calls[1][1]).toBe(invoke.mock.calls[0][1]);
    expect(JSON.parse(String(first.content))).toEqual({
      success: true,
      data: { id: 'event-1', title: input.title },
    });
    expect(JSON.parse(String(replay.content))).toEqual({
      success: true,
      data: { id: 'event-1', title: input.title },
    });
  });

  it('fails closed when a tool call has no trusted invocation ID', async () => {
    const invoke = jest.fn();
    const appointmentTool = createCalendarAppointmentTool(invoke);

    const result = await appointmentTool.invoke(input, {} as never);

    expect(JSON.parse(String(typeof result === 'string' ? result : result.content))).toEqual({
      success: false,
      code: 'CALENDAR_REQUEST_ID_REQUIRED',
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('reports invalid appointment input without invoking the write port', async () => {
    const invoke = jest.fn();
    const appointmentTool = createCalendarAppointmentTool(invoke);

    await expect(
      appointmentTool.invoke({ ...input, end: input.start }, {
        toolCall: { id: 'appointment-call-invalid' },
      } as never),
    ).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('rechecks create permission and writes to the authenticated personal scope', async () => {
    const record = { id: 'event-1', revision: 0, ...input };
    const createCalendarEvent = jest.fn().mockResolvedValue({ status: 'created', record });
    const methods = { createCalendarEvent } as unknown as CalendarMethods;
    const authorize = jest.fn().mockResolvedValue(undefined);
    const invoke = createCalendarAppointmentPort(
      methods,
      { userId: '65a000000000000000000001', tenantId: '65a000000000000000000002' },
      authorize,
      async (fn) => fn(),
    );

    await expect(invoke(input, '7b0e41a3-1ef6-55f1-9f45-b851eae42370')).resolves.toBe(record);

    expect(authorize).toHaveBeenCalledWith(PermissionTypes.LEAF_CALENDAR, Permissions.CREATE);
    expect(createCalendarEvent).toHaveBeenCalledWith(
      { userId: '65a000000000000000000001', tenantId: '65a000000000000000000002' },
      '7b0e41a3-1ef6-55f1-9f45-b851eae42370',
      {
        title: input.title,
        start: new Date(input.start),
        end: new Date(input.end),
        timezone: input.timezone,
        allDay: input.allDay,
      },
    );
  });

  it('does not write when current create permission is denied', async () => {
    const createCalendarEvent = jest.fn();
    const methods = { createCalendarEvent } as unknown as CalendarMethods;
    const authorize = jest.fn().mockRejectedValue(new Error('denied'));
    const invoke = createCalendarAppointmentPort(
      methods,
      { userId: 'owner' },
      authorize,
      async (fn) => fn(),
    );

    await expect(invoke(input, '7b0e41a3-1ef6-55f1-9f45-b851eae42370')).rejects.toThrow('denied');
    expect(createCalendarEvent).not.toHaveBeenCalled();
  });
});
