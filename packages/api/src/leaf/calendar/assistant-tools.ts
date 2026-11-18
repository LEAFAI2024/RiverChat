import { createHash } from 'crypto';
import { tool } from '@librechat/agents/langchain/tools';
import { calendarInputSchema, PermissionTypes, Permissions } from 'librechat-data-provider';
import type { StructuredToolInterface } from '@librechat/agents/langchain/tools';
import type { CalendarMethods } from '@librechat/data-schemas';
import type { CalendarInput } from 'librechat-data-provider';
import type { LeafFeatureAuthorizer } from '../features/permissions';
import type { CapabilityResolver } from '../capabilities/catalog';
import { calendarAppointmentCapabilityId } from '../capabilities/catalog';
import { FoundationError } from '../foundation/types';

export type CalendarAppointmentPort = (input: CalendarInput, requestId: string) => Promise<unknown>;

function requestIdFromToolCall(toolCallId: string | undefined): string | undefined {
  if (!toolCallId) return undefined;
  const bytes = createHash('sha256').update(toolCallId).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function createCalendarAppointmentTool(
  invoke: CalendarAppointmentPort,
): StructuredToolInterface {
  return tool(
    async (input, config?: { toolCall?: { id?: string } }) => {
      try {
        const event = calendarInputSchema.parse(input);
        const requestId = requestIdFromToolCall(config?.toolCall?.id);
        if (!requestId) throw new FoundationError('CALENDAR_REQUEST_ID_REQUIRED');
        const result = await invoke(event, requestId);
        return JSON.stringify({ success: true, data: result });
      } catch (error) {
        return JSON.stringify({
          success: false,
          code: error instanceof FoundationError ? error.code : 'CALENDAR_APPOINTMENT_FAILED',
        });
      }
    },
    {
      name: 'leaf_calendar_set_appointment',
      description:
        'Create an appointment in the authenticated RiverChat user’s personal Calendar. Use only when the user asks to schedule or add an appointment. Supply an explicit start, end, IANA timezone, and title; never invent a date or time. This creates a personal calendar event, not a LEAF Task or Work Order.',
      schema: calendarInputSchema,
    },
  );
}

export function createCalendarAppointmentCapabilityResolver(
  getWorkSessionId: (groupId: string) => unknown,
  authorize: LeafFeatureAuthorizer,
): CapabilityResolver {
  return async (groupId) => {
    getWorkSessionId(groupId);
    await authorize(PermissionTypes.LEAF_CALENDAR, Permissions.CREATE);
    return {
      id: calendarAppointmentCapabilityId,
      revision: 1,
      source: 'riverchat_personal_calendar',
    };
  };
}

export function createCalendarAppointmentPort(
  methods: Pick<CalendarMethods, 'createCalendarEvent'>,
  scope: { userId: string; tenantId?: string },
  authorize: LeafFeatureAuthorizer,
  runStorage: <T>(fn: () => Promise<T>) => Promise<T>,
): CalendarAppointmentPort {
  return async (input, requestId) => {
    await authorize(PermissionTypes.LEAF_CALENDAR, Permissions.CREATE);
    const result = await runStorage(() =>
      methods.createCalendarEvent(scope, requestId, {
        title: input.title,
        start: new Date(input.start),
        end: new Date(input.end),
        timezone: input.timezone,
        allDay: input.allDay,
      }),
    );
    if (result.status === 'conflict') throw new FoundationError('CALENDAR_REQUEST_CONFLICT');
    return result.record;
  };
}
